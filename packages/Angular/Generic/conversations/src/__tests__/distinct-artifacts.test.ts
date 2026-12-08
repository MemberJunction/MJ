import { describe, it, expect } from 'vitest';
import {
  DeduplicateRepeatedArtifactVersionsAcrossMessages,
  SelectDistinctLatestArtifacts,
} from '../lib/utils/distinct-artifacts';

/**
 * Regression guard for the bug where a message carrying TWO distinct artifacts
 * (e.g. a research report + a standalone generated infographic) only ever showed
 * ONE of them — the message list previously displayed `artifactList[length - 1]`,
 * silently hiding the report behind the image. The fix surfaces every distinct
 * artifact (latest version each); these tests lock that behavior in.
 */
describe('selectDistinctLatestArtifacts', () => {
  const make = (artifactId: string, versionNumber: number, tag = '') =>
    ({ artifactId, versionNumber, tag });

  it('returns an empty array for empty input', () => {
    expect(SelectDistinctLatestArtifacts([])).toEqual([]);
  });

  it('keeps BOTH distinct artifacts (the report-hidden-behind-image bug)', () => {
    const report = make('report-id', 1, 'report');
    const image = make('image-id', 1, 'image');
    const result = SelectDistinctLatestArtifacts([report, image]);

    expect(result).toHaveLength(2);
    expect(result.map(r => r.artifactId)).toEqual(['report-id', 'image-id']);
  });

  it('collapses multiple versions of the SAME artifact to the latest', () => {
    const v1 = make('a', 1, 'v1');
    const v2 = make('a', 2, 'v2');
    const v3 = make('a', 3, 'v3');
    const result = SelectDistinctLatestArtifacts([v1, v3, v2]);

    expect(result).toHaveLength(1);
    expect(result[0].versionNumber).toBe(3);
    expect(result[0].tag).toBe('v3');
  });

  it('handles a mix: distinct artifacts each collapsed to their latest version', () => {
    const reportV1 = make('report', 1, 'r1');
    const reportV2 = make('report', 2, 'r2');
    const image = make('image', 1, 'img');
    const result = SelectDistinctLatestArtifacts([reportV1, image, reportV2]);

    expect(result).toHaveLength(2);
    const byId = Object.fromEntries(result.map(r => [r.artifactId, r]));
    expect(byId['report'].versionNumber).toBe(2);
    expect(byId['report'].tag).toBe('r2');
    expect(byId['image'].versionNumber).toBe(1);
  });

  it('preserves first-seen ordering of distinct artifacts', () => {
    const image = make('image', 1);
    const report = make('report', 1);
    // image seen first → image stays first even though report has a later update
    const result = SelectDistinctLatestArtifacts([image, report, make('report', 2)]);
    expect(result.map(r => r.artifactId)).toEqual(['image', 'report']);
  });

  it('does not mutate the input array', () => {
    const input = [make('a', 1), make('a', 2), make('b', 1)];
    const copy = [...input];
    SelectDistinctLatestArtifacts(input);
    expect(input).toEqual(copy);
  });

  it('groups ids as UUIDs, so casing alone never splits one artifact into two cards', () => {
    // SQL Server hands UUIDs back upper-case and PostgreSQL lower-case, so one message's list can
    // carry both spellings of the same id.
    const result = SelectDistinctLatestArtifacts([
      make('7A1B2C3D-4E5F-4A7B-8C9D-0E1F2A3B4C5D', 1),
      make('7a1b2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d', 2),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].versionNumber).toBe(2);
  });

  it('orders distinct artifacts chronologically by versionCreatedAt ascending so final deliverables appear last', () => {
    const finalReport = {
      artifactId: 'research-report-id',
      versionNumber: 1,
      versionCreatedAt: new Date('2026-10-19T18:35:00Z'),
    };
    const step1Query = {
      artifactId: 'step-1-query-id',
      versionNumber: 1,
      versionCreatedAt: new Date('2026-10-19T18:30:00Z'),
    };
    const step2Query = {
      artifactId: 'step-2-query-id',
      versionNumber: 1,
      versionCreatedAt: new Date('2026-10-19T18:31:30Z'),
    };

    // Even if the view returned the final report first, chronological sort puts it last
    const result = SelectDistinctLatestArtifacts([finalReport, step2Query, step1Query]);
    expect(result.map((r) => r.artifactId)).toEqual([
      'step-1-query-id',
      'step-2-query-id',
      'research-report-id',
    ]);
  });
});

describe('DeduplicateRepeatedArtifactVersionsAcrossMessages', () => {
  const ART_PAYLOAD = '11111111-1111-4111-8111-111111111111';
  const ART_REPORT = '22222222-2222-4222-8222-222222222222';
  const VER_1 = 'aaaa1111-1111-4111-8111-111111111111';
  const VER_2 = 'aaaa2222-2222-4222-8222-222222222222';
  const VER_REPORT = 'bbbb1111-1111-4111-8111-111111111111';

  it('shows v1 on Turn 1, suppresses repeated legacy v1 on Turn 2, shows new v2 on Turn 3, and suppresses repeated v2 on Turn 4', () => {
    const map = new Map([
      ['msg-1', [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_1, versionNumber: 1 }]],
      ['msg-2', [{ artifactId: ART_PAYLOAD.toUpperCase(), artifactVersionId: VER_1.toUpperCase(), versionNumber: 1 }]],
      ['msg-3', [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_2, versionNumber: 2 }]],
      ['msg-4', [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_2, versionNumber: 2 }]],
    ]);

    const deduped = DeduplicateRepeatedArtifactVersionsAcrossMessages(
      ['msg-1', 'msg-2', 'msg-3', 'msg-4'],
      map
    );

    expect(deduped.Get('msg-1')?.map((a) => a.versionNumber)).toEqual([1]);
    expect(deduped.Get('msg-2')).toBeUndefined();
    expect(deduped.Get('msg-3')?.map((a) => a.versionNumber)).toEqual([2]);
    expect(deduped.Get('msg-4')).toBeUndefined();
  });

  it('preserves a distinct sibling artifact on Turn 2 while suppressing only the repeated unchanged payload version', () => {
    const map = new Map([
      ['msg-1', [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_1, versionNumber: 1 }]],
      [
        'msg-2',
        [
          { artifactId: ART_PAYLOAD, artifactVersionId: VER_1, versionNumber: 1 },
          { artifactId: ART_REPORT, artifactVersionId: VER_REPORT, versionNumber: 1 },
        ],
      ],
    ]);

    const deduped = DeduplicateRepeatedArtifactVersionsAcrossMessages(['msg-1', 'msg-2'], map);

    expect(deduped.Get('msg-1')?.map((a) => a.artifactId)).toEqual([ART_PAYLOAD]);
    expect(deduped.Get('msg-2')?.map((a) => a.artifactId)).toEqual([ART_REPORT]);
  });

  it('falls back to versionNumber when artifactVersionId is absent and handles mixed UUID casing on message IDs', () => {
    const detail1 = 'dddd1111-1111-4111-8111-111111111111';
    const detail2 = 'dddd2222-2222-4222-8222-222222222222';
    const map = new Map([
      [detail1.toUpperCase(), [{ artifactId: ART_PAYLOAD, versionNumber: 4 }]],
      [detail2.toUpperCase(), [{ artifactId: ART_PAYLOAD, versionNumber: 4 }]],
    ]);

    const deduped = DeduplicateRepeatedArtifactVersionsAcrossMessages([detail1, detail2], map);

    expect(deduped.Get(detail1)?.map((a) => a.versionNumber)).toEqual([4]);
    expect(deduped.Get(detail2)).toBeUndefined();
  });

  it('handles nullish artifactsByMessageId safely without throwing', () => {
    expect(DeduplicateRepeatedArtifactVersionsAcrossMessages(['msg-1'], null).Size).toBe(0);
    expect(DeduplicateRepeatedArtifactVersionsAcrossMessages(['msg-1'], undefined).Size).toBe(0);
  });

  it('does not let a collapsed session row omitted from orderedMessageIds suppress the first visible message card', () => {
    const collapsedSessionRowId = 'eeee1111-1111-4111-8111-111111111111';
    const visibleReplyId = 'eeee2222-2222-4222-8222-222222222222';
    const followUpReplyId = 'eeee3333-3333-4333-8333-333333333333';
    const map = new Map([
      [collapsedSessionRowId, [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_1, versionNumber: 1 }]],
      [visibleReplyId, [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_1, versionNumber: 1 }]],
      [followUpReplyId, [{ artifactId: ART_PAYLOAD, artifactVersionId: VER_1, versionNumber: 1 }]],
    ]);

    // Caller passes ONLY visible non-session message IDs (as MessageListComponent now does)
    const deduped = DeduplicateRepeatedArtifactVersionsAcrossMessages(
      [visibleReplyId, followUpReplyId],
      map
    );

    expect(deduped.Get(visibleReplyId)?.map((a) => a.versionNumber)).toEqual([1]);
    expect(deduped.Get(followUpReplyId)).toBeUndefined();
  });
});
