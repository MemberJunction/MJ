import { WellKnownUserSource } from '@memberjunction/core';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { NormalizeCanonicalText } from '../crypto/inbox-crypto.js';
import type { InlineEntityLinkDraft } from '../registries/base-entity-resolver.js';
import type {
  ExtractedSemanticPhrase, SemanticExtractionInput, SemanticPhrase, SemanticSpanConfiguration,
  SemanticSpanExecutor, SemanticSpanIntent,
} from '../registries/semantic-span-types.js';
import { ResolveInboxRedactionPolicy, StripQuotedEmailContent } from '../search/inbox-semantic-search.js';

export interface SemanticExtractionRequest extends Pick<SemanticExtractionInput, 'Provider' | 'ContextUser'> {
  readonly CanonicalText: string;
  readonly ExistingLinks: readonly InlineEntityLinkDraft[];
  readonly Configuration: SemanticSpanConfiguration;
  readonly Executor: SemanticSpanExecutor;
  readonly CancellationToken?: AbortSignal;
}

const mask = (text: string) => '█'.repeat(text.length);
const word = /[\p{L}\p{M}\p{N}_]/u;
const maxPhraseLength = 255; // Bound a search phrase to the Inbox target display name width, excluding whole quoted paragraphs.
const intentCues: ReadonlyArray<[SemanticSpanIntent, RegExp]> = [
  ['Policy', /\b(?:policy|policies|regulation|guidelines?|standard|procedure|protocol)\b/i],
  ['Commitment', /\b(?:commitment|promise|agreement|agreed|promised|pledge|obligation)\b/i],
  ['SimilarIssue', /\b(?:issue|incident|ticket|outage|discrepancy|problem|complaint|case|defect)\b/i],
  ['Document', /\b(?:document|review|analysis|report|plan|deck|file|sheet|presentation|checklist|proposal|memo|invoice|briefing|manual)\b/i],
];

function inferIntent(text: string): SemanticSpanIntent {
  return intentCues.find(([, cue]) => cue.test(text))?.[0] ?? 'EntityRecord';
}

/** Remove quoted lines in place, then match kept lines in order to undo the stripper's whitespace compaction. */
function eligibleBody(text: string): string {
  const body = text.replace(/\r(?=\n)/g, ' ').replace(/\r/g, '\n')
    .replace(/^[^\S\n]*>.*$/gm, (match) => mask(match))
    .replace(/^[^\S\n]*(?:best(?: regards)?|kind regards|regards|sincerely|thanks|cheers|sent from my .+)[,!]?[^\S\n]*$[\s\S]*/im, (match) => mask(match));
  const kept = StripQuotedEmailContent(body).split('\n').map(line => line.trim()).filter(Boolean);
  let next = 0;
  return body.split('\n').map(line => {
    if (!line.trim()) return line;
    if (line.trim() !== kept[next]) return mask(line);
    next++;
    return line;
  }).join('\n').replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|(?:https?:\/\/|www\.|mailto:)[^\s]+|\[[^\]\n]+\]\([^)]*\)|<a\b[^>]*>[\s\S]*?<\/a>/gi, (match) => mask(match));
}

/** The PII engine reports UTF-16 source offsets. Mask whole spans, even for partial-display policies. */
export async function ScrubSemanticTexts(
  context: Pick<SemanticExtractionInput, 'Provider' | 'ContextUser'>, texts: readonly string[],
): Promise<string[]> {
  const policy = await ResolveInboxRedactionPolicy(context.Provider, context.ContextUser);
  const engine = new PIIProtectionEngine({ DefaultProfile: policy.Profile });
  const bodies = texts.map(eligibleBody);
  const results = await engine.DetectBatch(bodies, { Profile: policy.Profile });
  return bodies.map((body, index) => {
    const result = results[index];
    if (!result || result.Stage2Degraded) throw new Error('Incomplete Inbox PII detection');
    const chars = body.split('');
    for (const span of result.Spans) chars.fill('█', span.Start, span.End);
    return chars.join('');
  });
}

function matchingOffsets(message: string, exact: string): number[] {
  if (!exact || exact.length > maxPhraseLength || exact !== exact.trim() || !word.test(exact) || /[█\r\n]/.test(exact)) return [];
  const starts: number[] = [];
  for (let i = message.indexOf(exact); i >= 0; i = message.indexOf(exact, i + 1)) {
    // Slice two code units on either side so astral letters participate in boundary checks.
    if (!/[\p{L}\p{M}\p{N}_]$/u.test(message.slice(Math.max(0, i - 2), i)) &&
        !/^[\p{L}\p{M}\p{N}_]/u.test(message.slice(i + exact.length, i + exact.length + 2))) starts.push(i);
  }
  return starts;
}

// Match the distinctive suffix first, then include only adjacent title words. A
// lower-case verb, line break, masked range or sentence boundary stops expansion.
function titleStart(message: string, end: number): number {
  const prefix = message.slice(Math.max(0, end - maxPhraseLength), end);
  const title = prefix.match(/(?<![\p{L}\p{N}\p{M}_])(?:(?:\p{Lu}[\p{L}\p{N}\p{M}'’_-]*|\d{4}|&)[ \t]+)+$/u)?.[0] ?? '';
  return end - title.replace(/^(?:Please|Ask|Check|See|Open|Read|Send|The)[ \t]+/, '').length;
}

type OfferPhrase = (exact: string, start: number, intent?: SemanticSpanIntent) => void;

function offerDocumentTitles(message: string, add: OfferPhrase): void {
  for (const file of message.matchAll(/(?<![\p{L}\p{M}\p{N}_])[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.(?:pdf|md|docx?|xlsx?|pptx?|csv|txt|rtf|html?|json|odt|ods|odp)\b/giu)) {
    const start = titleStart(message, file.index);
    add(message.slice(start, file.index + file[0].length), start, 'Document');
  }
  for (const cue of message.matchAll(/\b(?:Policy|Standard|Regulation|Procedure|Protocol|Guidelines?)\b/gu)) {
    const start = titleStart(message, cue.index);
    if (start === cue.index) continue;
    const baseEnd = cue.index + cue[0].length;
    const baseTitle = message.slice(start, baseEnd);
    let fullEnd = baseEnd;
    let cursor = baseEnd;
    while (cursor < message.length && (message[cursor] === ' ' || message[cursor] === '\t')) cursor++;
    if (cursor > baseEnd && message[cursor] === '(') {
      const close = message.indexOf(')', cursor + 1);
      if (close > cursor && close - start <= maxPhraseLength) {
        const inner = message.slice(cursor + 1, close);
        if (!/[(\n█]/u.test(inner) && /\d/.test(inner)) fullEnd = close + 1;
      }
    }
    if (fullEnd > baseEnd) add(message.slice(start, fullEnd), start, 'Policy');
    add(baseTitle, start, 'Policy');
  }
}

function offerContextualReferences(message: string, add: OfferPhrase): void {
  // Match within one search phrase of each cue, even for long punctuation-free input.
  const windowAt = (start: number) => message.slice(start, start + maxPhraseLength + 1);
  // Temporal qualifiers and an incident noun distinguish a past hold from "on hold".
  for (const cue of message.matchAll(/\b(?:last|previous|earlier|prior|recent|past)\b/giu)) {
    const issue = windowAt(cue.index).match(/^\w+(?:[ \t]+[\p{L}\p{N}\p{M}'’-]+)*?[ \t]+(?:issue|incident|hold|ticket|outage|discrepancy|problem|complaint|case|defect|delay)\b/iu);
    if (issue) add(issue[0], cue.index, 'SimilarIssue');
  }
  // Deadlines may include times. Stop at clause punctuation or a coordinating conjunction.
  for (const cue of message.matchAll(/\b(?:deliver|hold|submit|send|provide|share|complete|finish|review|return|release|file|ship|pay|publish|confirm|update|sign|approve|reschedule)\b/giu)) {
    const clause = windowAt(cue.index).match(/^\w+(?:[ \t]+(?!and\b|but\b)[\p{L}\p{N}\p{M}'’-]+)+?[ \t]+(?:by|until|before|after|once|when|no later than)(?:[ \t]+(?!and\b|but\b)[\p{L}\p{N}\p{M}'’-]+(?::\d\d)?)+/iu);
    if (clause) add(clause[0], cue.index, 'Commitment');
  }
}

function generateCandidates(message: string, budget: number): SemanticPhrase[] {
  const candidates: SemanticPhrase[] = [];
  const add: OfferPhrase = (exact, start, intent) => {
    const end = start + exact.length;
    if (candidates.length >= budget || candidates.some(c => c.StartOffset === start && end === c.EndOffset)) return;
    const occurrence = matchingOffsets(message, exact).indexOf(start);
    if (occurrence < 0) return;
    candidates.push({
      Exact: exact, Intent: intent ?? inferIntent(exact), StartOffset: start, EndOffset: end, Occurrence: occurrence,
      Confidence: 1, // Local candidates are exact. Model selection replaces this with its measured confidence.
    });
  };
  for (const hit of message.matchAll(/["“«]([^"“”«»\n█]+)["”»]/gu)) add(hit[1], hit.index + 1);
  offerDocumentTitles(message, add);
  offerContextualReferences(message, add);
  for (const hit of message.matchAll(/(?<![\p{L}\p{M}\p{N}_])[\p{L}]+(?:[-:][\p{L}\p{N}]+)+|(?<![\p{L}\p{M}\p{N}_])[A-Z]{2,}\d+/gu)) {
    if (/\d/.test(hit[0])) add(hit[0], hit.index);
  }
  const stop = /^(?:the|a|an|and|or|of|to|in|for|from|our|their|your|we|they|my|this|that|please|see|check|reviewed|open|read|send|on|about|is|was|as|like|with|at|follow|per|honor|by|regarding)$/i;
  const tokens = [...message.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu)];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (inferIntent(token[0]) === 'EntityRecord') continue;
    let first = i;
    // Keep cue-led phrases crisp, at most four modifiers plus the cue.
    while (first > 0 && i - first < 4) {
      const prior = tokens[first - 1];
      if (stop.test(prior[0]) || !/^[ \t]+$/.test(message.slice(prior.index + prior[0].length, tokens[first].index))) break;
      first--;
    }
    if (first < i) add(message.slice(tokens[first].index, token.index + token[0].length), tokens[first].index);
  }
  for (const hit of message.matchAll(/(?<![\p{L}\p{M}\p{N}_])\p{Lu}[\p{L}\p{M}'’-]+(?:[ \t]+(?:\p{Lu}[\p{L}\p{M}'’-]+|\d{4}))+/gu)) {
    const exact = hit[0].replace(/^(?:Please|Ask|Check|See|Open|Read|Send|The)\s+/, '');
    if (/\s/u.test(exact)) add(exact, hit.index + hit[0].length - exact.length);
  }
  return candidates.sort((a, b) => a.StartOffset - b.StartOffset);
}

function validateProposal(proposal: ExtractedSemanticPhrase, message: string, canonical: string): SemanticPhrase | null {
  const { Exact, Intent, Confidence, Occurrence } = proposal;
  if (typeof Exact !== 'string' || !Number.isFinite(Confidence) || Confidence <= 0 || Confidence > 1 ||
      !['EntityRecord', 'Document', 'Policy', 'SimilarIssue', 'Commitment'].includes(Intent)) return null;
  const offsets = matchingOffsets(message, Exact);
  if (Occurrence === undefined ? offsets.length !== 1 : !Number.isSafeInteger(Occurrence)) return null;
  const StartOffset = offsets[Occurrence ?? 0];
  const EndOffset = StartOffset + Exact.length;
  // A neighboring masked T0 span cannot manufacture a new word boundary in the original text.
  if (StartOffset == null || !matchingOffsets(canonical, Exact).includes(StartOffset)) return null;
  return { Exact, Intent, Confidence, StartOffset, EndOffset };
}

/** Resolve offsets locally. Neither the executor nor the model receives the original message. */
export async function ExtractSemanticSpans(request: SemanticExtractionRequest): Promise<{ Phrases: SemanticPhrase[]; Message: string }> {
  const { Provider, ContextUser, Configuration, Executor, CancellationToken } = request;
  const empty = { Phrases: [], Message: '' };
  if (CancellationToken?.aborted || !ContextUser?.ID || ContextUser.IsActive === false ||
      WellKnownUserSource.Instance.IsSystemUser(ContextUser)) return empty;
  const canonical = NormalizeCanonicalText(request.CanonicalText);
  const [scrubbed] = await ScrubSemanticTexts({ Provider, ContextUser }, [canonical]);
  const chars = scrubbed.split('');
  for (const { Anchor } of request.ExistingLinks) {
    if (Anchor) chars.fill('█', Anchor.StartOffset, Anchor.EndOffset);
  }
  const Message = chars.join('');
  const limit = Configuration.MaxPhrasesPerMessage;
  // Offer alternatives when the model rejects low-signal local proposals.
  const Candidates = generateCandidates(Message, limit * Configuration.MaxCandidatesPerPhrase);
  if (!Candidates.length || CancellationToken?.aborted) return empty;
  const proposals = await Executor.Extract({ Provider, ContextUser, Message, Candidates }, CancellationToken);
  const phrases = proposals.map(p => validateProposal(p, Message, canonical))
    .filter((p): p is SemanticPhrase => !!p)
    .sort((a, b) => b.Confidence - a.Confidence || b.Exact.length - a.Exact.length || a.StartOffset - b.StartOffset);
  // Different ends at the same start need independent recall and verification.
  const unique = new Map<string, SemanticPhrase>();
  for (const phrase of phrases) {
    const key = phrase.StartOffset + ':' + phrase.EndOffset;
    if (!unique.has(key)) unique.set(key, phrase);
    if (unique.size >= limit) break;
  }
  return { Phrases: [...unique.values()], Message };
}
