import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import type { SearchResultItem } from '@memberjunction/search-engine';
import {
    FormatOutlineAdvisoryMessage,
    ResolveDocumentOutlineHints,
    type DocumentOutlineHint,
} from '../custom/search/document-outline-hint.helper';

const ITEM_LONG = '11111111-1111-4111-8111-111111111111';
const ITEM_SHORT = '22222222-2222-4222-8222-222222222222';
const ITEM_PAGED = '33333333-3333-4333-8333-333333333333';
const ITEM_CHUNKY = '44444444-4444-4444-8444-444444444444';
const CHUNK_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const CHUNK_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const CHUNK_C = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const CHUNK_D = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const CHUNK_E = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
const caller = { ID: 'user-1', Name: 'Reader' } as unknown as UserInfo;

function mkHit(overrides: Partial<SearchResultItem>): SearchResultItem {
    return {
        ID: overrides.RecordID ?? ITEM_LONG,
        EntityName: 'MJ: Content Items',
        RecordID: ITEM_LONG,
        SourceType: 'vector',
        ResultType: 'content-item',
        Title: 'Volunteer Handbook',
        Snippet: 'Bite response protocol...',
        Score: 0.9,
        ScoreBreakdown: { Vector: 0.9 },
        Tags: [],
        MatchedAt: new Date('2026-01-01T00:00:00Z'),
        ...overrides,
    };
}

function mkProvider(entities: Record<string, Partial<EntityInfo>> = {}): IMetadataProvider {
    const byName = new Map<string, EntityInfo>();
    const byID = new Map<string, EntityInfo>();
    for (const [name, partial] of Object.entries(entities)) {
        const info = { ID: partial.ID ?? name, Name: partial.Name ?? name, ...partial } as EntityInfo;
        byName.set(info.Name.toLowerCase(), info);
        byID.set(info.ID.toLowerCase(), info);
    }
    return {
        EntityByName: (name: string) => byName.get(name.trim().toLowerCase()),
        EntityByID: (id: string) => byID.get(id.trim().toLowerCase()),
    } as unknown as IMetadataProvider;
}

function mkAggResult(chunkCount: number, titledSectionCount: number, maxPage: number | null, titledChunkCount = titledSectionCount > 0 ? chunkCount : 0) {
    return {
        Success: true,
        Results: [],
        TotalRowCount: chunkCount,
        AggregateResults: [
            { expression: 'COUNT(*)', alias: 'ChunkCount', value: chunkCount },
            { expression: 'COUNT(SegmentTitle)', alias: 'TitledChunkCount', value: titledChunkCount },
            { expression: 'COUNT(DISTINCT SegmentTitle)', alias: 'TitledSectionCount', value: titledSectionCount },
            { expression: 'MAX(PageNumber)', alias: 'MaxPage', value: maxPage },
        ],
    };
}

describe('ResolveDocumentOutlineHints', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('runs zero RunView queries for non-content entity hits or empty results', async () => {
        const spy = vi.spyOn(RunView, 'FromMetadataProvider');
        const provider = mkProvider({
            'MJ: Users': { ID: 'e-users', Name: 'MJ: Users', ParentID: null },
        });

        expect((await ResolveDocumentOutlineHints([], caller, provider)).size).toBe(0);
        expect(
            (await ResolveDocumentOutlineHints([mkHit({ EntityName: 'MJ: Users', RecordID: ITEM_LONG })], caller, provider)).size,
        ).toBe(0);
        expect(spy).not.toHaveBeenCalled();
    });

    it('attaches an outline hint for a multi-section MJ: Content Items hit using count_only Aggregates (zero chunk rows loaded)', async () => {
        const runViews = vi.fn(async () => [mkAggResult(3, 3, 5)]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as never);

        const hints = await ResolveDocumentOutlineHints([mkHit({ EntityName: 'MJ: Content Items', RecordID: ITEM_LONG })], caller, mkProvider());

        expect(runViews).toHaveBeenCalledTimes(1);
        const [rvRequests, rvUser] = runViews.mock.calls[0] as unknown as [
            Array<{ EntityName: string; ExtraFilter: string; ResultType: string; Aggregates: Array<{ expression: string; alias: string }> }>,
            UserInfo,
        ];
        expect(rvUser).toBe(caller);
        expect(rvRequests).toHaveLength(1);
        expect(rvRequests[0].EntityName).toBe('MJ: Content Item Chunks');
        expect(rvRequests[0].ResultType).toBe('count_only');
        expect(rvRequests[0].ExtraFilter).toContain('DeleteStatus');
        expect(rvRequests[0].ExtraFilter).toContain(ITEM_LONG);
        expect(rvRequests[0].Aggregates.map((a) => a.alias)).toEqual(['ChunkCount', 'TitledChunkCount', 'TitledSectionCount', 'MaxPage']);

        const hint = hints.get(0);
        expect(hint).toEqual({
            ContentItemID: ITEM_LONG,
            SectionCount: 3,
            PageCount: 5,
            HasHeadings: true,
            Hint: expect.stringContaining('3 sections, 5 pages'),
        });
        expect(hint?.Hint).toContain('Get Document Outline');
        expect(hint?.Hint).toContain('Read Document Section');
        expect(hint?.Hint).toContain(ITEM_LONG);
    });

    it('resolves MJ: Content Item Chunks hits with RawMetadata.ContentItemID in a single RunViews batch (no parent lookup)', async () => {
        const runView = vi.fn();
        const runViews = vi.fn(async () => [mkAggResult(2, 2, null)]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView, RunViews: runViews } as never);

        const hit = mkHit({
            EntityName: 'MJ: Content Item Chunks',
            RecordID: CHUNK_A,
            RawMetadata: JSON.stringify({ ContentItemID: ITEM_LONG }),
        });
        const hints = await ResolveDocumentOutlineHints([hit], caller, mkProvider());

        expect(runView).not.toHaveBeenCalled();
        expect(runViews).toHaveBeenCalledTimes(1);
        expect(hints.get(0)).toMatchObject({
            ContentItemID: ITEM_LONG,
            SectionCount: 2,
            PageCount: null,
            HasHeadings: true,
        });
    });

    it('matches IS-A subtypes of MJ: Content Items (e.g. Betty "Content Items") via EntityInfo parent chain', async () => {
        const baseItem = { ID: 'e-mj-items', Name: 'MJ: Content Items', ParentID: null } as EntityInfo;
        const bettyItem = { ID: 'e-betty-items', Name: 'Content Items', ParentID: 'e-mj-items', ParentEntityInfo: baseItem } as EntityInfo;
        const provider = mkProvider({
            'MJ: Content Items': baseItem,
            'Content Items': bettyItem,
        });

        const runViews = vi.fn(async () => [mkAggResult(2, 2, 2)]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as never);

        const hints = await ResolveDocumentOutlineHints([mkHit({ EntityName: 'Content Items', RecordID: ITEM_LONG })], caller, provider);

        expect(runViews).toHaveBeenCalledTimes(1);
        expect(hints.get(0)?.ContentItemID).toBe(ITEM_LONG);
        expect(hints.get(0)?.SectionCount).toBe(2);
    });

    it('resolves chunk hits without RawMetadata.ContentItemID (Betty explicit vector metadata) via one batched parent lookup', async () => {
        const runView = vi.fn(async () => ({
            Success: true,
            Results: [{ ID: CHUNK_B, ContentItemID: ITEM_LONG }],
        }));
        const runViews = vi.fn(async () => [mkAggResult(2, 2, 4)]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView, RunViews: runViews } as never);

        const pineconeHit = mkHit({
            EntityName: 'MJ: Content Item Chunks',
            RecordID: CHUNK_B,
            RawMetadata: JSON.stringify({ ContentSourceID: 'source-1', ContentDate: '2026-01-01' }),
        });
        const hints = await ResolveDocumentOutlineHints([pineconeHit], caller, mkProvider());

        expect(runView).toHaveBeenCalledTimes(1);
        expect(runViews).toHaveBeenCalledTimes(1);
        const firstCall = runView.mock.calls[0][0] as { ExtraFilter: string; Fields: string[] };
        expect(firstCall.Fields).toEqual(['ID', 'ContentItemID']);
        expect(firstCall.ExtraFilter).toContain(CHUNK_B);
        expect(firstCall.ExtraFilter).toContain('DeleteStatus');

        expect(hints.get(0)).toMatchObject({
            ContentItemID: ITEM_LONG,
            SectionCount: 2,
            PageCount: 4,
            HasHeadings: true,
        });
    });

    it('skips short single-chunk and single-section documents (no noisy hints)', async () => {
        const runViews = vi.fn(async () => [
            // Short single-chunk doc
            mkAggResult(1, 1, 1),
            // Two chunks under the SAME heading -> 1 distinct SegmentTitle, 1 page, 2 chunks
            mkAggResult(2, 1, 1),
        ]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as never);

        const hints = await ResolveDocumentOutlineHints(
            [
                mkHit({ EntityName: 'MJ: Content Items', RecordID: ITEM_SHORT }),
                mkHit({ EntityName: 'MJ: Content Items', RecordID: ITEM_LONG }),
            ],
            caller,
            mkProvider(),
        );

        expect(hints.size).toBe(0);
    });

    it('offers hints for unheaded multi-page (3+ pages) and unheaded multi-chunk (4+ chunks) documents', async () => {
        const runViews = vi.fn(async () => [
            // 3 pages, no headings
            mkAggResult(2, 0, 3),
            // 4 chunks, no headings, no pages
            mkAggResult(4, 0, null),
        ]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as never);

        const hints = await ResolveDocumentOutlineHints(
            [
                mkHit({ EntityName: 'MJ: Content Items', RecordID: ITEM_PAGED }),
                mkHit({ EntityName: 'MJ: Content Items', RecordID: ITEM_CHUNKY }),
            ],
            caller,
            mkProvider(),
        );

        expect(hints.get(0)).toMatchObject({
            ContentItemID: ITEM_PAGED,
            SectionCount: 1,
            PageCount: 3,
            HasHeadings: false,
        });
        expect(hints.get(0)?.Hint).toContain('StartPage/EndPage');

        expect(hints.get(1)).toMatchObject({
            ContentItemID: ITEM_CHUNKY,
            SectionCount: 1,
            PageCount: null,
            HasHeadings: false,
        });
        expect(hints.get(1)?.Hint).toContain('4 chunks');
    });

    it('fails soft when RunViews returns an error or throws', async () => {
        const failingRunViews = vi.fn(async () => [{ Success: false, ErrorMessage: 'DB timeout', Results: [] }]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: failingRunViews } as never);

        const res1 = await ResolveDocumentOutlineHints([mkHit({ RecordID: ITEM_LONG })], caller, mkProvider());
        expect(res1.size).toBe(0);

        const throwingRunViews = vi.fn(async () => {
            throw new Error('network lost');
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: throwingRunViews } as never);

        const res2 = await ResolveDocumentOutlineHints([mkHit({ RecordID: ITEM_LONG })], caller, mkProvider());
        expect(res2.size).toBe(0);
    });

    it('deduplicates case-variant ContentItemIDs across mixed hits and resolves multi-hop IS-A chunk subtypes safely', async () => {
        const baseChunk = { ID: 'e-mj-chunks', Name: 'MJ: Content Item Chunks', ParentID: null } as EntityInfo;
        const customChunk = { ID: 'e-custom-chunks', Name: 'Custom Chunks', ParentID: 'e-mj-chunks' } as EntityInfo;
        const cyclicA = { ID: 'e-cyc-a', Name: 'CyclicA', ParentID: 'e-cyc-b' } as EntityInfo;
        const cyclicB = { ID: 'e-cyc-b', Name: 'CyclicB', ParentID: 'e-cyc-a' } as EntityInfo;
        const provider = mkProvider({
            'MJ: Content Item Chunks': baseChunk,
            'Custom Chunks': customChunk,
            CyclicA: cyclicA,
            CyclicB: cyclicB,
        });

        const runView = vi.fn(async () => ({
            Success: true,
            Results: [{ ID: CHUNK_B, ContentItemID: ITEM_LONG.toUpperCase() }],
        }));
        const runViews = vi.fn(async () => [mkAggResult(2, 2, 2)]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView, RunViews: runViews } as never);

        const hints = await ResolveDocumentOutlineHints(
            [
                mkHit({ EntityName: 'MJ: Content Items', RecordID: ITEM_LONG.toLowerCase() }),
                // Malformed RawMetadata on a custom IS-A chunk subtype -> falls back to chunk parent lookup
                mkHit({ EntityName: 'Custom Chunks', RecordID: CHUNK_B, RawMetadata: '{not-json' }),
                // Cyclic non-content entity -> must terminate cleanly with no match
                mkHit({ EntityName: 'CyclicA', RecordID: ITEM_SHORT }),
            ],
            caller,
            provider,
        );

        expect(runView).toHaveBeenCalledTimes(1);
        expect(runViews).toHaveBeenCalledTimes(1);
        // Deduplicated: only 1 aggregate request for ITEM_LONG
        const aggReqs = runViews.mock.calls[0][0] as Array<{ ExtraFilter: string }>;
        expect(aggReqs).toHaveLength(1);
        expect(hints.get(0)?.SectionCount).toBe(2);
        expect(hints.get(1)?.SectionCount).toBe(2);
        expect(hints.has(2)).toBe(false);
    });
});

describe('FormatOutlineAdvisoryMessage', () => {
    const mkHint = (id: string): DocumentOutlineHint => ({
        ContentItemID: id,
        SectionCount: 5,
        PageCount: 10,
        HasHeadings: true,
        Hint: 'Long document',
    });

    it('returns empty string when there are no hints', () => {
        expect(FormatOutlineAdvisoryMessage(new Map())).toBe('');
    });

    it('deduplicates document count case-insensitively across multiple hits in the same document', () => {
        const map = new Map<number, DocumentOutlineHint>([
            [0, mkHint(ITEM_LONG.toLowerCase())],
            [1, mkHint(ITEM_LONG.toUpperCase())],
        ]);
        const msg = FormatOutlineAdvisoryMessage(map);
        expect(msg).toContain('2 hits are from 1 long document');
        expect(msg).toContain('Get Document Outline');
        expect(msg).toContain('Read Document Section');
    });

    it('counts distinct long documents accurately', () => {
        const map = new Map<number, DocumentOutlineHint>([
            [0, mkHint(ITEM_LONG)],
            [2, mkHint(ITEM_PAGED)],
        ]);
        expect(FormatOutlineAdvisoryMessage(map)).toContain('2 hits are from 2 long documents');
    });
});
