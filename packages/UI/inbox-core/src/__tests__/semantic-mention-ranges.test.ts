import { describe, expect, it } from 'vitest';
import { BeginInboxMentionFeedback, ResolveInboxMentionRanges, RollbackInboxMentionFeedback } from '../index.js';
import type { InboxEntityLinkModel } from '../index.js';

const link: InboxEntityLinkModel = {
  ID: 'doc', ThreadID: 'thread', MessageID: 'message', EntityID: 'docs', RecordID: 'policy',
  EntityName: 'MJ: Artifacts', DisplayName: 'Policy', MatchedText: 'plan', StartOffset: 8, EndOffset: 12,
  SourceOrigin: 'SemanticSpan', State: 'Active', IsAIMatched: true,
};

describe('semantic occurrence placement', () => {
  it('uses exact UTF-16 coordinates even for repeated text after an astral character', () => {
    expect(ResolveInboxMentionRanges('🌍 plan plan', [link])).toEqual([{ Start: 8, End: 12, Link: link }]);
    expect(ResolveInboxMentionRanges('plan', [link], 8)).toHaveLength(1);
  });

  it.each([null, -1, 3.5, 9, NaN, Infinity])('never searches for a stale or invalid anchor %s', start => {
    expect(ResolveInboxMentionRanges('🌍 plan plan', [{ ...link, StartOffset: start }])).toEqual([]);
  });

  it.each(['éplan', '中plan', 'planée', 'plan\u0301', '𐐀plan', 'plan٢'])('checks Unicode boundaries in %s', text => {
    const start = text.indexOf('plan');
    expect(ResolveInboxMentionRanges(text, [{ ...link, StartOffset: start, EndOffset: start + 4 }])).toEqual([]);
  });

  it('reserves T0 first even inside a longer confirmed semantic match', () => {
    const record = { ...link, SourceOrigin: 'DeterministicT0' as const, IsAIMatched: false, ID: 'record' };
    expect(ResolveInboxMentionRanges('🌍 plan plan', [
      { ...link, MatchedText: 'plan plan', StartOffset: 3, State: 'Confirmed' }, record,
    ]).map(hit => hit.Link.ID)).toEqual(['record']);
  });

  it('keeps the previous state immutable for rollback and ignores suppressed links', () => {
    const change = BeginInboxMentionFeedback(link, 'Dismiss');
    expect(ResolveInboxMentionRanges('🌍 plan plan', [change.Next])).toEqual([]);
    expect(RollbackInboxMentionFeedback(change)).toBe(link);
    expect(link.State).toBe('Active');
  });
});
