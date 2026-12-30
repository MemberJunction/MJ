import type { InboxEntityLinkModel } from '../types/inbox-models.js';

export interface InboxMentionRange {
  Start: number;
  End: number;
  Link: InboxEntityLinkModel;
}

const endsWord = /[\p{L}\p{M}\p{N}_]$/u;
const startsWord = /^[\p{L}\p{M}\p{N}_]/u;

function wholeWords(text: string, start: number, end: number): boolean {
  const match = text.slice(start, end);
  return !(startsWord.test(match) && endsWord.test(text.slice(0, start))) &&
    !(endsWord.test(match) && startsWord.test(text.slice(end)));
}

/** UTF-16 half-open offsets, resolved only against this message's canonical text.
 * Legacy unanchored records may search eligible prose. Semantic matches never move. */
export function ResolveInboxMentionRanges(
  text: string, links: readonly InboxEntityLinkModel[], baseOffset = 0,
  eligible: (start: number, end: number) => boolean = () => true,
): InboxMentionRange[] {
  const accepted: InboxMentionRange[] = [];
  const seen = new Set<string>();
  const ordered = [...links].sort((a, b) =>
    Number(isSemantic(a)) - Number(isSemantic(b)) || b.MatchedText.length - a.MatchedText.length);
  for (const link of ordered) {
    const key = link.ID.toLowerCase();
    const needle = link.MatchedText;
    if (seen.has(key) || !needle.trim() || link.State === 'Dismissed' || link.State === 'Retracted') continue;
    const accept = (start: number, end: number): boolean => {
      if (!wholeWords(text, start, end) || !eligible(start, end) ||
          accepted.some(hit => hit.Start < end && start < hit.End)) return false;
      accepted.push({ Start: start, End: end, Link: link });
      seen.add(key);
      return true;
    };
    if (link.StartOffset != null && link.EndOffset != null) {
      const start = link.StartOffset - baseOffset;
      const end = link.EndOffset - baseOffset;
      if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start &&
          end <= text.length && text.slice(start, end) === needle) {
        accept(start, end);
        continue;
      }
    }
    if (isSemantic(link)) continue;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const match of text.matchAll(new RegExp(escaped, 'giu'))) {
      if (accept(match.index!, match.index! + match[0].length)) break;
    }
  }
  return accepted.sort((a, b) => a.Start - b.Start);
}

function isSemantic(link: InboxEntityLinkModel): boolean {
  return link.SourceOrigin === 'SemanticSpan' || Boolean(link.IsAIMatched);
}
