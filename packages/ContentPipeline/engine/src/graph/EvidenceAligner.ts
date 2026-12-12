/**
 * @fileoverview Deterministic, LLM-free check that an extraction's evidence quote really occurs in the section
 * text it was extracted from, and where.
 *
 * The extraction prompt asks the model for a short verbatim `evidenceQuote` per concept and per edge. This module
 * locates that quote in the section text in three tiers — exact, normalized, then a fuzzy in-order word match —
 * and returns the matching character range. A quote that cannot be located is a strong signal that the model
 * invented the extraction (or copied it from a prompt example), which is the hallucination check the judged
 * precision evaluator could previously only perform offline.
 *
 * The approach follows Google's LangExtract resolver (exact match, then a longest-common-subsequence fuzzy
 * fallback gated on coverage and density); this is an independent TypeScript implementation.
 *
 * @module @memberjunction/content-pipeline
 */

import type { EvidenceGroundingStatus, ExtractionEvidence } from '@memberjunction/content-pipeline-base';

/** Minimum fraction of the quote's words that must appear, in order, for a fuzzy match. Matches LangExtract's default. */
export const MIN_FUZZY_EVIDENCE_COVERAGE = 0.75; // LangExtract _FUZZY_ALIGNMENT_MIN_THRESHOLD

/** Minimum ratio of matched words to the words in the matched span, so a match cannot sprawl across a section. */
export const MIN_FUZZY_EVIDENCE_DENSITY = 1 / 3; // LangExtract _FUZZY_ALIGNMENT_MIN_DENSITY

/** Quotes shorter than this many words are only accepted by exact or normalized matching; a fuzzy match on fewer words is noise. */
export const MIN_FUZZY_EVIDENCE_TOKENS = 4; // Three-word partial matches occur by chance in ordinary prose

/** Longest quote, in words, that the fuzzy tier will try to align; a longer "quote" is a passage dump, not evidence. */
export const MAX_FUZZY_EVIDENCE_TOKENS = 200; // Bounds the O(n²) alignment window per quote

/** Upper bound on dynamic-programming cells evaluated for one fuzzy alignment, so one pathological quote cannot stall a section. */
const MAX_FUZZY_ALIGNMENT_CELLS = 5_000_000; // ~10ms of integer work; a typical 20-word quote in a 512-token chunk uses ~0.4M

/** Shortest quote (after trimming) accepted at all; a one-character "quote" matches almost any text. */
const MIN_EVIDENCE_QUOTE_CHARS = 2; // Allows acronyms such as "PK"; rejects single characters

/** Characters removed during normalization: markdown emphasis and code markers that a model drops when quoting rendered text. */
const NORMALIZATION_STRIPPED_CHARS = new Set(['*', '`', '_']);

/** Typographic characters folded to their plain-ASCII equivalents during normalization. */
const NORMALIZATION_CHAR_MAP: Readonly<Record<string, string>> = {
    '‘': "'",
    '’': "'",
    '‚': "'",
    '‛': "'",
    '“': '"',
    '”': '"',
    '„': '"',
    '–': '-',
    '—': '-',
    '−': '-',
    ' ': ' ',
};

/** A word token with its character range in the original text. */
interface TextToken {
    readonly Text: string;
    readonly Start: number;
    readonly End: number;
}

/** Text after normalization, with a map from each normalized character back to its original index. */
interface NormalizedText {
    readonly Text: string;
    readonly OriginalIndex: readonly number[];
}

/** A candidate fuzzy alignment between the quote and a span of source tokens. */
interface FuzzySpan {
    readonly StartToken: number;
    readonly EndToken: number;
    readonly Matched: number;
}

/**
 * Locates `quote` in `sourceText` and reports how it was found.
 *
 * @param quote The model's claimed verbatim evidence.
 * @param sourceText The section text the quote must come from.
 * @param offsetsAreChunkRelative `false` when `sourceText` is not one chunk's stored text (a combined timed-media
 *   transcript), in which case the passage is still returned but the offsets are left `null`.
 */
export function AlignEvidenceQuote(
    quote: string | null | undefined,
    sourceText: string | null | undefined,
    offsetsAreChunkRelative = true,
): ExtractionEvidence {
    const trimmedQuote = quote?.trim() ?? '';
    const suppliedQuote = trimmedQuote.length > 0 ? trimmedQuote : null;
    if (!sourceText || sourceText.trim().length === 0) {
        return unlocated('NotApplicable', suppliedQuote);
    }
    if (trimmedQuote.length < MIN_EVIDENCE_QUOTE_CHARS) {
        return unlocated('NotProvided', suppliedQuote);
    }
    const located = locateQuote(trimmedQuote, sourceText);
    if (!located) {
        return unlocated('NotFound', trimmedQuote);
    }
    return {
        Status: located.Status,
        Quote: trimmedQuote,
        SourceText: sourceText.slice(located.Start, located.End),
        StartOffset: offsetsAreChunkRelative ? located.Start : null,
        EndOffset: offsetsAreChunkRelative ? located.End : null,
        Coverage: located.Coverage,
    };
}

/** True when the evidence was located in the section text (`Exact`, `Normalized` or `Fuzzy`). */
export function IsEvidenceGrounded(evidence: Pick<ExtractionEvidence, 'Status'> | null | undefined): boolean {
    return evidence?.Status === 'Exact' || evidence?.Status === 'Normalized' || evidence?.Status === 'Fuzzy';
}

function unlocated(status: EvidenceGroundingStatus, quote: string | null): ExtractionEvidence {
    return { Status: status, Quote: quote, SourceText: null, StartOffset: null, EndOffset: null, Coverage: null };
}

interface LocatedQuote {
    readonly Status: 'Exact' | 'Normalized' | 'Fuzzy';
    readonly Start: number;
    readonly End: number;
    readonly Coverage: number;
}

function locateQuote(quote: string, sourceText: string): LocatedQuote | null {
    const exactIndex = sourceText.indexOf(quote);
    if (exactIndex >= 0) {
        return { Status: 'Exact', Start: exactIndex, End: exactIndex + quote.length, Coverage: 1 };
    }
    const normalized = locateNormalized(quote, sourceText);
    if (normalized) {
        return normalized;
    }
    return locateFuzzy(quote, sourceText);
}

/** Case-folds, folds typographic characters, strips markdown emphasis and collapses whitespace, keeping an index map. */
export function NormalizeForEvidenceMatch(text: string): NormalizedText {
    const chars: string[] = [];
    const originalIndex: number[] = [];
    let previousWasSpace = true;
    for (let i = 0; i < text.length; i++) {
        const raw = text[i];
        if (NORMALIZATION_STRIPPED_CHARS.has(raw)) {
            continue;
        }
        const mapped = (NORMALIZATION_CHAR_MAP[raw] ?? raw).toLowerCase();
        const isSpace = /\s/.test(mapped);
        if (isSpace) {
            if (previousWasSpace) {
                continue;
            }
            chars.push(' ');
            originalIndex.push(i);
            previousWasSpace = true;
            continue;
        }
        chars.push(mapped);
        originalIndex.push(i);
        previousWasSpace = false;
    }
    if (chars.length > 0 && chars[chars.length - 1] === ' ') {
        chars.pop();
        originalIndex.pop();
    }
    return { Text: chars.join(''), OriginalIndex: originalIndex };
}

function locateNormalized(quote: string, sourceText: string): LocatedQuote | null {
    const normalizedQuote = NormalizeForEvidenceMatch(quote).Text;
    if (normalizedQuote.length < MIN_EVIDENCE_QUOTE_CHARS) {
        return null;
    }
    const normalizedSource = NormalizeForEvidenceMatch(sourceText);
    const index = normalizedSource.Text.indexOf(normalizedQuote);
    if (index < 0) {
        return null;
    }
    const start = normalizedSource.OriginalIndex[index];
    const end = normalizedSource.OriginalIndex[index + normalizedQuote.length - 1] + 1;
    return { Status: 'Normalized', Start: start, End: end, Coverage: 1 };
}

/** Splits text into lower-cased letter/number word tokens with their original character ranges. */
export function TokenizeForEvidenceMatch(text: string): TextToken[] {
    const tokens: TextToken[] = [];
    const pattern = /[\p{L}\p{N}]+/gu;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        tokens.push({ Text: match[0].toLowerCase(), Start: match.index, End: match.index + match[0].length });
    }
    return tokens;
}

function locateFuzzy(quote: string, sourceText: string): LocatedQuote | null {
    const quoteTokens = TokenizeForEvidenceMatch(quote).map((t) => t.Text);
    if (quoteTokens.length < MIN_FUZZY_EVIDENCE_TOKENS || quoteTokens.length > MAX_FUZZY_EVIDENCE_TOKENS) {
        return null;
    }
    const sourceTokens = TokenizeForEvidenceMatch(sourceText);
    const best = findBestFuzzySpan(quoteTokens, sourceTokens);
    if (!best) {
        return null;
    }
    return {
        Status: 'Fuzzy',
        Start: sourceTokens[best.StartToken].Start,
        End: sourceTokens[best.EndToken].End,
        Coverage: best.Matched / quoteTokens.length,
    };
}

/**
 * Tries every source position holding one of the quote's words as a span start, computes the longest common
 * subsequence of the quote against a window of twice the quote's length, and keeps the span with the highest
 * coverage (ties: the shorter, then the earlier span). A span is accepted only above the coverage and density floors.
 */
function findBestFuzzySpan(quoteTokens: readonly string[], sourceTokens: readonly TextToken[]): FuzzySpan | null {
    const quoteWords = new Set(quoteTokens);
    const windowLength = quoteTokens.length * 2;
    const minMatched = Math.ceil(quoteTokens.length * MIN_FUZZY_EVIDENCE_COVERAGE);
    let best: FuzzySpan | null = null;
    let cellsUsed = 0;
    for (let start = 0; start < sourceTokens.length; start++) {
        if (!quoteWords.has(sourceTokens[start].Text)) {
            continue;
        }
        const windowEnd = Math.min(sourceTokens.length, start + windowLength);
        cellsUsed += (windowEnd - start) * quoteTokens.length;
        if (cellsUsed > MAX_FUZZY_ALIGNMENT_CELLS) {
            break;
        }
        const candidate = alignWindow(quoteTokens, sourceTokens, start, windowEnd);
        if (candidate.Matched < minMatched) {
            continue;
        }
        const spanLength = candidate.EndToken - candidate.StartToken + 1;
        if (candidate.Matched / spanLength < MIN_FUZZY_EVIDENCE_DENSITY) {
            continue;
        }
        if (isBetterSpan(candidate, best)) {
            best = candidate;
        }
    }
    return best;
}

function isBetterSpan(candidate: FuzzySpan, current: FuzzySpan | null): boolean {
    if (!current) {
        return true;
    }
    if (candidate.Matched !== current.Matched) {
        return candidate.Matched > current.Matched;
    }
    return candidate.EndToken - candidate.StartToken < current.EndToken - current.StartToken;
}

/**
 * Longest common subsequence of `quoteTokens` against `sourceTokens[start, windowEnd)`, using two rolling rows.
 * Returns the LCS length and the earliest window position at which that length is first reached, so the span
 * ends at the last matched word rather than at the end of the window.
 */
function alignWindow(
    quoteTokens: readonly string[],
    sourceTokens: readonly TextToken[],
    start: number,
    windowEnd: number,
): FuzzySpan {
    const n = quoteTokens.length;
    let previous = new Array<number>(n + 1).fill(0);
    let current = new Array<number>(n + 1).fill(0);
    let bestMatched = 0;
    let bestEnd = start;
    for (let j = start; j < windowEnd; j++) {
        current[0] = 0;
        const word = sourceTokens[j].Text;
        for (let i = 1; i <= n; i++) {
            current[i] = quoteTokens[i - 1] === word ? previous[i - 1] + 1 : Math.max(previous[i], current[i - 1]);
        }
        if (current[n] > bestMatched) {
            bestMatched = current[n];
            bestEnd = j;
        }
        [previous, current] = [current, previous];
    }
    return { StartToken: start, EndToken: bestEnd, Matched: bestMatched };
}
