/**
 * @fileoverview Graph extraction gets each chunk's full heading path ("Policies > Retention"), not only
 * its nearest heading, whether the chunks were just made by Segment (in memory) or read back from storage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import { ContentChunkSeedInput, StageContext, WorkingRecord, WorkingRecordIdentity } from '@memberjunction/content-pipeline-base';
import { ApplyFullHeadingPaths, LoadChunksForGraphRecord } from '../graph/GraphStageSectionLoader.js';

const TIER = { Name: 'Reference', ID: null };

function context(): StageContext {
    return {
        ContextUser: {} as never,
        Provider: {} as never,
        Configuration: {},
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

function seed(id: string, heading: string | null): ContentChunkSeedInput {
    return { ChunkID: id, ContentItemID: 'ITEM', ContentSourceID: 'SRC', ContentItemTitle: 'Handbook', Text: 'text', HeadingPath: heading, Sequence: 0, Tags: [] };
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('ApplyFullHeadingPaths', () => {
    it('joins headings from the top of the tree down', () => {
        const out = ApplyFullHeadingPaths(
            [seed('C1', 'Policies'), seed('C2', 'Retention'), seed('C3', 'Appeals')],
            [
                { ID: 'C1', Sequence: 1, SegmentTitle: 'Policies', ParentChunkID: null, PageNumber: 1, Description: null },
                { ID: 'C2', Sequence: 2, SegmentTitle: 'Retention', ParentChunkID: 'C1', PageNumber: 2, Description: null },
                { ID: 'C3', Sequence: 3, SegmentTitle: 'Appeals', ParentChunkID: 'C2', PageNumber: 3, Description: null },
            ],
        );
        expect(out.map((c) => c.HeadingPath)).toEqual(['Policies', 'Policies > Retention', 'Policies > Retention > Appeals']);
    });

    it('leaves a flat heading list, and a chunk under no heading, as they were', () => {
        const chunks = [seed('C1', 'Handbook'), seed('C2', 'Scope')];
        const flat = ApplyFullHeadingPaths(chunks, [
            { ID: 'C1', Sequence: 1, SegmentTitle: null, ParentChunkID: null, PageNumber: null, Description: null },
            { ID: 'C2', Sequence: 2, SegmentTitle: 'Scope', ParentChunkID: null, PageNumber: null, Description: null },
        ]);
        expect(flat).toBe(chunks);
    });
});

describe('LoadChunksForGraphRecord', () => {
    it('gives chunks Segment just made their full path, resolving parents by sequence', async () => {
        const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'u/item', 'ITEM'));
        item.Propose('Title', 'Handbook', 6, 'Extract');
        const titles = ['Policies', 'Retention'];
        titles.forEach((title, i) => {
            const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `u/item#segment-${i}`, null));
            chunk.Propose('Text', `${title} text`, 6, 'Segment');
            chunk.SetExtension('Pipeline', 'columns', { Sequence: i, SegmentTitle: title });
            if (i > 0) {
                chunk.SetExtension('Pipeline', 'parentSequence', 0);
            }
            item.AddChild(chunk);
        });

        const chunks = await LoadChunksForGraphRecord(item, 'SRC', [], TIER, null, context());
        expect(chunks.map((c) => c.HeadingPath)).toEqual(['Policies', 'Policies > Retention']);
    });

    it('gives stored chunks their full path', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: 'C1', ContentItemID: 'ITEM', Sequence: 1, SegmentTitle: 'Policies', ParentChunkID: null, PageNumber: 1, Text: 'Policies text' },
                    { ID: 'C2', ContentItemID: 'ITEM', Sequence: 2, SegmentTitle: 'Retention', ParentChunkID: 'C1', PageNumber: 2, Text: 'Retention text' },
                ],
            }),
        } as never);
        const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'u/item', 'ITEM'));

        const chunks = await LoadChunksForGraphRecord(item, 'SRC', [], TIER, null, context());
        expect(chunks.map((c) => c.HeadingPath)).toEqual(['Policies', 'Policies > Retention']);
        expect(chunks.map((c) => c.PageNumber)).toEqual([1, 2]);
    });
});
