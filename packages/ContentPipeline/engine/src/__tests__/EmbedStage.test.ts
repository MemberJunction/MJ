/**
 * @fileoverview EmbedStage — the per-record step, and the decisions that are ours.
 *
 * Covered here is what the stage decides: which operation a record gets, whether there is anything
 * to embed, which id a vector gets, and what rides alongside it. Routing is in EmbedRouting.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { StageContext, WorkingRecord, WorkingRecordIdentity } from '@memberjunction/content-pipeline-base';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { FileStorageEngine } from '@memberjunction/storage';
import { AIEmbeddingRunner, type EmbeddingContent, type EmbeddingContentBlock } from '@memberjunction/ai-prompts';
import * as contentAutotagging from '@memberjunction/content-autotagging';
import { MAX_INLINE_MEDIA_BYTES } from '../ContentMediaLoader.js';
import { EmbedContentItemStage, EmbedStage } from '../stages/EmbedStage.js';
import type { VectorRoute } from '../VectorRouting.js';
// Importing the barrel fires every stage's @RegisterClass, which is what a host does via
// LoadContentPipelineStages().
import '../stages/index.js';
import { PipelineProcessor } from '../PipelineProcessor.js';
import type { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import type { WorkingRecordHydrator } from '../WorkingRecordHydrator.js';

function contextWith(configuration: Record<string, unknown> = {}): StageContext {
    return {
        ContextUser: {} as never,
        Provider: {} as never,
        Configuration: configuration,
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

function chunk(key: string, text: string | null, status?: string): WorkingRecord {
    const r = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `u/${key}`, key));
    if (text !== null) {
        r.Propose('Text', text, 6, 'Segment');
    }
    if (status) {
        r.SetExtension('Pipeline', 'embeddingStatus', status);
    }
    return r;
}

/** Reach the stage's private decisions without standing up a vector store. */
function internals(stage: EmbedStage) {
    return stage as unknown as {
        vectorIdFor(r: WorkingRecord, item: unknown): string;
        FormatEmbedText(r: WorkingRecord, itemTitle?: string | null): string;
        BuildVectorMetadata(r: WorkingRecord, route: unknown, tags: string[], context: StageContext): Record<string, unknown>;
        operationFor(r: WorkingRecord): string;
    };
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('EmbedStage — the per-record step is light', () => {
    it('completes without writing anything, leaving the work to the finalize', async () => {
        const outcome = await new EmbedStage().Run(chunk('c1', 'some text'), contextWith());
        expect(outcome.Status).toBe('Complete');
    });

    it('skips a record with no text', async () => {
        const outcome = await new EmbedStage().Run(chunk('c1', null), contextWith());
        expect(outcome.Status).toBe('Skipped');
    });

    it('SKIPS a non-text record with neither text nor media input, rather than embedding an empty string', async () => {
        const record = chunk('c1', null);
        record.Propose('Modality', 'image', 5, 'Extract');
        const outcome = await new EmbedStage().Run(record, contextWith());
        expect(outcome.Status).toBe('Skipped');
        expect(outcome.Message).toContain('no text or media input');
    });

    it('embeds a non-text record that DOES carry text, such as a caption', async () => {
        const record = chunk('c1', 'A bar chart of quarterly revenue');
        record.Propose('Modality', 'image', 5, 'Extract');
        expect((await new EmbedStage().Run(record, contextWith())).Status).toBe('Complete');
    });

    it('takes the operation from the HYDRATED status, never from a message', async () => {
        const stage = internals(new EmbedStage());
        const embedded = chunk('c1', 'text', 'MetadataOnly');
        embedded.SetExtension('Pipeline', 'vectorRecordID', 'v1');
        expect(stage.operationFor(embedded)).toBe('MetadataOnly');
        expect(stage.operationFor(chunk('c2', 'text', 'Pending'))).toBe('Full');
        expect(stage.operationFor(chunk('c3', 'text'))).toBe('Full');
    });

    it('turns a metadata refresh with no stored vector into a full embed — there is nothing to update', () => {
        expect(internals(new EmbedStage()).operationFor(chunk('c1', 'text', 'MetadataOnly'))).toBe('Full');
    });
});

describe('what Embed writes to the store', () => {
    const owner = { ID: 'I1', ContentSourceID: 'S1', ContentTypeID: 'CT1' };

    it('reuses the id this record was stored under, so a re-embed replaces its vector', () => {
        const record = chunk('c1', 'text');
        record.SetExtension('Pipeline', 'vectorRecordID', 'previously-stored-id');
        expect(internals(new EmbedStage()).vectorIdFor(record, owner)).toBe('previously-stored-id');
    });

    it('falls back to the record key when nothing was stored before', () => {
        expect(internals(new EmbedStage()).vectorIdFor(chunk('c1', 'text'), owner)).toBe('c1');
    });

    it("derives the autotagger's id under the 'hash' strategy, so both writers address the same vector", () => {
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ConfigurationObject: { VectorIDStrategy: 'hash' },
        } as never);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockReturnValue(undefined);
        const record = chunk('c1', 'text');
        record.SetExtension('Pipeline', 'sequence', 2);
        const expected = createHash('sha1').update('content-item-chunk_I1_2').digest('hex');
        expect(internals(new EmbedStage()).vectorIdFor(record, owner)).toBe(expected);
    });

    it('puts the decorator ahead of the text, so a chunk still reads in context', () => {
        const record = chunk('c1', 'the body');
        record.Propose('Decorator', 'From: Quarterly Report', 5, 'Segment');
        expect(internals(new EmbedStage()).FormatEmbedText(record)).toBe('From: Quarterly Report\n\nthe body');
    });

    it('prepends SegmentTitle and falls back to Transcript when a media chunk has empty Text', async () => {
        const record = chunk('c1', '');
        record.Propose('Modality', 'video', 5, 'Segment');
        record.Propose('Decorator', 'Source: Demo Video', 5, 'Segment');
        record.SetExtension('Pipeline', 'segmentTitle', 'Chapter 2');
        record.SetExtension('Pipeline', 'transcript', 'Host: Here is the configuration panel.');

        expect((await new EmbedStage().Run(record, contextWith())).Status).toBe('Complete');
        expect(internals(new EmbedStage()).FormatEmbedText(record)).toBe(
            'Source: Demo Video\n\nChapter 2\nHost: Here is the configuration panel.',
        );
    });

    const item = (fields: Record<string, unknown>) =>
        ({ ...fields, GetAll: () => fields }) as never;
    const metadataContext = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };

    it('writes the same metadata keys the autotagger does, tags included', () => {
        const record = chunk('c1', 'text');
        record.SetExtension('Pipeline', 'sequence', 3);
        const route = {
            Item: item({ ID: 'I1', ContentSourceID: 'S1', ContentSourceTypeID: 'T1', ContentTypeID: 'CT1', Name: 'Report', Description: null, URL: 'https://x/r' }),
        };
        expect(internals(new EmbedStage()).BuildVectorMetadata(record, route, ['finance', 'q3'], metadataContext)).toEqual({
            Entity: 'MJ: Content Item Chunks',
            RecordID: 'c1',
            ContentItemID: 'I1',
            Sequence: 3,
            ContentSourceID: 'S1',
            ContentSourceTypeID: 'T1',
            Title: 'Report',
            URL: 'https://x/r',
            Tags: ['finance', 'q3'],
        });
    });

    it("takes its shape from the source's VectorMetadata, not from code — truncation, tags, text", () => {
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ConfigurationObject: { VectorMetadata: { DefaultTruncationLimit: 4, IncludeTags: false, IncludeText: true } },
        } as never);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockReturnValue(undefined);
        const route = {
            Item: item({ ID: 'I1', ContentSourceID: 'S1', ContentSourceTypeID: 'T1', ContentTypeID: 'CT1', Name: 'Quarterly Report', URL: 'u' }),
        };
        const meta = internals(new EmbedStage()).BuildVectorMetadata(chunk('c1', 'the body'), route, ['finance'], metadataContext);
        expect(meta.Title).toBe('Quar');
        expect(meta.Text).toBe('the ');
        expect(meta.Tags).toBeUndefined();
    });
});

describe('Embed runs over items as well as chunks', () => {
    it('ships a Content Item variant, because segmenting is not a precondition of embedding', () => {
        // MJ embeds content items directly elsewhere; requiring a chunk per item would mean
        // manufacturing a one-chunk row for every short document.
        expect(new EmbedContentItemStage().Entity).toBe('Content Item');
        expect(new EmbedStage().Entity).toBe('Content Item Chunk');
        expect(new EmbedContentItemStage().StatusField).toBe('EmbeddingStatus');
    });
});

describe('the batch hook', () => {
    const processor = (stages: string[]) =>
        new PipelineProcessor(
            { Stages: stages, IsTest: true, Configuration: {} },
            {
                Hydrator: () => ({}) as WorkingRecordHydrator,
                Committer: () => ({}) as WorkingRecordCommitter,
            },
        );

    it('is present when the LAST stage implements a finalize', () => {
        expect(typeof processor(['Embed']).ProcessBatch).toBe('function');
    });

    it('is ABSENT when the last stage does not, so the run stays per-record', () => {
        expect(processor(['Tag']).ProcessBatch).toBeUndefined();
    });
});

describe('multimodal EmbedStage hooks and mixed-batch routing', () => {
    it('allows a textless video/image chunk through Run when Pipeline.embedContent carries media blocks', async () => {
        const record = chunk('vid-1', null);
        record.Propose('Modality', 'video', 6, 'Segment');
        const mediaBlocks: EmbeddingContentBlock[] = [
            { type: 'video_url', content: 'AAAA', mimeType: 'video/mp4' },
        ];
        record.SetExtension('Pipeline', 'embedContent', mediaBlocks);

        const outcome = await new EmbedStage().Run(record, contextWith());
        expect(outcome.Status).toBe('Complete');
    });

    it('partitions a mixed page into batched Texts and multimodal Contents and upserts both vectors', async () => {
        const textChunk = chunk('txt-1', 'Quarterly membership policy summary.');
        const videoChunk = chunk('vid-1', 'Walkthrough of the renewal dashboard');
        videoChunk.Propose('Modality', 'video', 6, 'Segment');
        videoChunk.SetExtension('Pipeline', 'embedContent', [
            { type: 'video_url', content: 'AAAA', mimeType: 'video/mp4' },
        ]);
        const imageChunk = chunk('img-1', null);
        imageChunk.Propose('Modality', 'image', 6, 'Segment');
        imageChunk.SetExtension('Pipeline', 'embedContent', [
            { type: 'image_url', content: 'BBBB', mimeType: 'image/png' },
        ]);

        const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
            if (params.Texts) {
                return {
                    Success: true,
                    Vectors: params.Texts.map(() => [0.1, 0.2]),
                    PromptRunID: null,
                    TokensUsed: 5,
                    Cost: 0,
                    ErrorMessage: null,
                    ExecutionTimeMs: 1,
                    ModelID: 'M1',
                };
            }
            return {
                Success: true,
                Vectors: (params.Contents ?? []).map((_, idx) => [0.8 + idx * 0.1, 0.9]),
                PromptRunID: null,
                TokensUsed: 20,
                Cost: 0,
                ErrorMessage: null,
                ExecutionTimeMs: 2,
                ModelID: 'M1',
            };
        });
        const upsertSpy = vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);

        const stage = new EmbedStage();
        const item = {
            ID: 'I1',
            ContentSourceID: 'S1',
            ContentSourceTypeID: 'T1',
            ContentTypeID: 'CT1',
            Name: 'Media Item',
            Description: null,
            URL: 'https://example.test/video',
            GetAll: () => ({ ID: 'I1', Name: 'Media Item' }),
        };
        const route: VectorRoute = {
            GroupKey: 'M1::idx',
            Item: item as never,
            Infrastructure: {
                embeddingModelID: 'M1',
                dimensions: 2,
                indexName: 'idx',
                vectorDB: { IsReadOnly: false } as never,
                providerConfig: {} as never,
            } as never,
        };
        const ctx = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };

        const embedAndStore = (
            stage as unknown as {
                embedAndStore(
                    group: Array<{ Record: WorkingRecord; Route: VectorRoute }>,
                    tags: ReadonlyMap<string, string[]>,
                    context: StageContext,
                ): Promise<Array<{ Key: string; Outcome: { Status: string } }>>;
            }
        ).embedAndStore.bind(stage);

        const results = await embedAndStore(
            [
                { Record: textChunk, Route: route },
                { Record: videoChunk, Route: route },
                { Record: imageChunk, Route: route },
            ],
            new Map(),
            ctx,
        );

        expect(results.every((r) => r.Outcome.Status === 'Complete')).toBe(true);
        expect(runEmbeddingSpy).toHaveBeenCalledTimes(2);
        // W3: owning item title ('Media Item') is prepended once when not already in decorator/segmentTitle/body
        expect(runEmbeddingSpy.mock.calls[0][0].Texts).toEqual(['Media Item\nQuarterly membership policy summary.']);
        const sentContents = runEmbeddingSpy.mock.calls[1][0].Contents as EmbeddingContent[];
        expect(sentContents).toHaveLength(2);
        // Video chunk fuses text (with owning item title) + video_url; textless image chunk sends pure image_url block
        expect(sentContents[0]).toEqual([
            { type: 'text', content: 'Media Item\nWalkthrough of the renewal dashboard' },
            { type: 'video_url', content: 'AAAA', mimeType: 'video/mp4' },
        ]);
        expect(sentContents[1]).toEqual([
            { type: 'image_url', content: 'BBBB', mimeType: 'image/png' },
        ]);
        expect(upsertSpy).toHaveBeenCalledTimes(1);
        expect(upsertSpy.mock.calls[0][0]).toHaveLength(3);
    });

    it('retries without upserting when either text or multimodal RunEmbedding returns fewer vectors than records', async () => {
        const makeRoute = (): VectorRoute => ({
            GroupKey: 'M1::idx',
            Item: {
                ID: 'I1', ContentSourceID: 'S1', ContentSourceTypeID: 'T1', ContentTypeID: 'CT1',
                Name: 'Item', Description: null, URL: 'https://example.test/doc',
                GetAll: () => ({ ID: 'I1', Name: 'Item' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'M1', dimensions: 2, indexName: 'idx',
                vectorDB: { IsReadOnly: false } as never, providerConfig: {} as never,
            } as never,
        });
        const ctx = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };
        const upsertSpy = vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);

        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: true,
            Vectors: [[0.1, 0.2]], // 1 vector for 2 records
            PromptRunID: null, TokensUsed: 5, Cost: 0, ErrorMessage: null, ExecutionTimeMs: 1, ModelID: 'M1',
        });

        const stage = new EmbedStage();
        const embedAndStore = (stage as unknown as {
            embedAndStore(
                group: Array<{ Record: WorkingRecord; Route: VectorRoute }>,
                tags: ReadonlyMap<string, string[]>,
                context: StageContext,
            ): Promise<Array<{ Key: string; Outcome: { Status: string } }>>;
        }).embedAndStore.bind(stage);

        const textResults = await embedAndStore(
            [
                { Record: chunk('t1', 'one'), Route: makeRoute() },
                { Record: chunk('t2', 'two'), Route: makeRoute() },
            ],
            new Map(),
            ctx,
        );
        expect(textResults.map((r) => r.Outcome.Status)).toEqual(['Retry', 'Retry']);

        const mm1 = chunk('m1', null);
        mm1.SetExtension('Pipeline', 'embedContent', [{ type: 'image_url', content: 'AA', mimeType: 'image/png' }]);
        const mm2 = chunk('m2', null);
        mm2.SetExtension('Pipeline', 'embedContent', [{ type: 'image_url', content: 'BB', mimeType: 'image/png' }]);
        const mmResults = await embedAndStore(
            [
                { Record: mm1, Route: makeRoute() },
                { Record: mm2, Route: makeRoute() },
            ],
            new Map(),
            ctx,
        );
        expect(mmResults.map((r) => r.Outcome.Status)).toEqual(['Retry', 'Retry']);
        expect(upsertSpy).not.toHaveBeenCalled();
    });

    it('stamps per-record EmbeddingModelID, isolates text failures from multimodal upserts, marks unsupported media Fatal, and retries ResolveEmbedContent errors', async () => {
        const makeRoute = (): VectorRoute => ({
            GroupKey: 'M1::idx',
            Item: {
                ID: 'I1', ContentSourceID: 'S1', ContentSourceTypeID: 'T1', ContentTypeID: 'CT1',
                Name: 'Item', Description: null, URL: 'https://example.test/doc',
                GetAll: () => ({ ID: 'I1', Name: 'Item' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'M1', dimensions: 2, indexName: 'idx',
                vectorDB: { IsReadOnly: false } as never, providerConfig: {} as never,
            } as never,
        });
        const ctx = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };
        const upsertSpy = vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);

        // 1. Per-record ModelID across text and multimodal calls
        const txt = chunk('txt-1', 'Plain text');
        const mm = chunk('mm-1', null);
        mm.SetExtension('Pipeline', 'embedContent', [{ type: 'image_url', content: 'AA', mimeType: 'image/png' }]);
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? params.Contents ?? []).map(() => [0.5, 0.6]),
            PromptRunID: null, TokensUsed: 1, Cost: 0, ErrorMessage: null, ExecutionTimeMs: 1,
            ModelID: params.Texts ? 'MODEL-TEXT' : 'MODEL-MM',
        }));

        const stage = new EmbedStage();
        const invoke = (s: EmbedStage, g: Array<{ Record: WorkingRecord; Route: VectorRoute }>) =>
            (s as unknown as {
                embedAndStore(
                    group: Array<{ Record: WorkingRecord; Route: VectorRoute }>,
                    tags: ReadonlyMap<string, string[]>,
                    context: StageContext,
                ): Promise<Array<{ Key: string; Outcome: { Status: string } }>>;
            }).embedAndStore(g, new Map(), ctx);

        const mixedRes = await invoke(stage, [
            { Record: txt, Route: makeRoute() },
            { Record: mm, Route: makeRoute() },
        ]);
        expect(mixedRes.every((r) => r.Outcome.Status === 'Complete')).toBe(true);
        expect(txt.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.EmbeddingModelID).toBe('MODEL-TEXT');
        expect(mm.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.EmbeddingModelID).toBe('MODEL-MM');

        // 2. Text failure does not block multimodal upsert
        upsertSpy.mockClear();
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
            if (params.Texts) {
                return { Success: false, Vectors: [], PromptRunID: null, TokensUsed: 0, Cost: 0, ErrorMessage: 'text 503', ExecutionTimeMs: 1 };
            }
            return { Success: true, Vectors: [[0.9, 0.1]], PromptRunID: null, TokensUsed: 1, Cost: 0, ErrorMessage: null, ExecutionTimeMs: 1, ModelID: 'MODEL-MM' };
        });
        const txt2 = chunk('txt-2', 'Failing text');
        const mm2 = chunk('mm-2', null);
        mm2.SetExtension('Pipeline', 'embedContent', [{ type: 'image_url', content: 'BB', mimeType: 'image/png' }]);
        const partialRes = await invoke(stage, [
            { Record: txt2, Route: makeRoute() },
            { Record: mm2, Route: makeRoute() },
        ]);
        expect(partialRes.find((r) => r.Key === 'txt-2')?.Outcome.Status).toBe('Retry');
        expect(partialRes.find((r) => r.Key === 'mm-2')?.Outcome.Status).toBe('Complete');
        expect(upsertSpy).toHaveBeenCalledTimes(1);
        expect(upsertSpy.mock.calls[0][0]).toHaveLength(1);

        // 3. Unsupported media error maps to Outcome.Fatal (Status = 'Failed'), not infinite Retry
        upsertSpy.mockClear();
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: false,
            Vectors: [],
            PromptRunID: null,
            TokensUsed: 0,
            Cost: 0,
            ErrorMessage: "OpenAIEmbedding cannot embed content of type 'video/mp4'. Supported: text only.",
            ErrorInfo: { errorType: 'VendorValidationError', severity: 'Fatal', canFailover: true },
            ExecutionTimeMs: 1,
        });
        const mmFatal = chunk('mm-fatal', null);
        mmFatal.SetExtension('Pipeline', 'embedContent', [{ type: 'video_url', content: 'CC', mimeType: 'video/mp4' }]);
        const fatalRes = await invoke(stage, [{ Record: mmFatal, Route: makeRoute() }]);
        expect(fatalRes[0].Outcome.Status).toBe('Failed');

        // 3b. Cancelled / stage-budget expiry carries severity: 'Fatal' on ErrorInfo,
        // but must map to Outcome.Retry so a slow media batch retries on the next run.
        upsertSpy.mockClear();
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: false,
            Vectors: [],
            PromptRunID: null,
            TokensUsed: 0,
            Cost: 0,
            ErrorMessage: 'The Embeddings call was cancelled',
            ErrorInfo: { errorType: 'Cancelled', severity: 'Fatal', canFailover: false },
            ExecutionTimeMs: 1,
        });
        const mmCancelled = chunk('mm-cancelled', null);
        mmCancelled.SetExtension('Pipeline', 'embedContent', [{ type: 'video_url', content: 'DD', mimeType: 'video/mp4' }]);
        const cancelledRes = await invoke(stage, [{ Record: mmCancelled, Route: makeRoute() }]);
        expect(cancelledRes[0].Outcome.Status).toBe('Retry');

        // 4. Throwing ResolveEmbedContent fails that record with Retry without aborting sibling text records
        upsertSpy.mockClear();
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: true, Vectors: [[0.2, 0.3]], PromptRunID: null, TokensUsed: 1, Cost: 0, ErrorMessage: null, ExecutionTimeMs: 1, ModelID: 'M1',
        });
        class ThrowingMediaEmbedStage extends EmbedStage {
            protected override async ResolveEmbedContent(record: WorkingRecord): Promise<EmbeddingContent | null> {
                if (record.Identity.Key === 'bad-media') {
                    throw new Error('blob timeout');
                }
                return null;
            }
        }
        const errRes = await invoke(new ThrowingMediaEmbedStage(), [
            { Record: chunk('bad-media', 'ignored'), Route: makeRoute() },
            { Record: chunk('good-text', 'still embeds'), Route: makeRoute() },
        ]);
        expect(errRes.find((r) => r.Key === 'bad-media')?.Outcome.Status).toBe('Retry');
        expect(errRes.find((r) => r.Key === 'good-text')?.Outcome.Status).toBe('Complete');
        expect(upsertSpy).toHaveBeenCalledTimes(1);
    });

    it('allows a hydrated textless image chunk through Run and resolves route.Item.FileID via ContentMediaLoader for AIEmbeddingRunner', async () => {
        const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
        const fileID = '11111111-1111-4111-8111-111111111111';
        const hydratedChunk = chunk('img-hydrated-1', '');
        hydratedChunk.Propose('Modality', 'image', 6, 'Segment');
        hydratedChunk.SetExtension('Pipeline', 'contentItemID', 'ITEM-IMG-1');

        // Run permits hydrated non-text chunk through to Finalize so route.Item.FileID can be resolved lazily
        const runOutcome = await new EmbedStage().Run(hydratedChunk, contextWith());
        expect(runOutcome.Status).toBe('Complete');

        vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
            Account: {} as never,
            ObjectKey: 'canon/diagram.png',
            Driver: {
                GetObject: async () => Buffer.from(pngBytes),
            } as never,
        });
        const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: true,
            Vectors: [[0.42, 0.58]],
            PromptRunID: null,
            TokensUsed: 12,
            Cost: 0,
            ErrorMessage: null,
            ExecutionTimeMs: 2,
            ModelID: 'MODEL-GEMINI-EMBED-2',
        });
        const upsertSpy = vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async () => ({
                ID: fileID,
                Name: 'diagram.png',
                ContentType: 'image/png',
                ProviderID: 'PROV-1',
                ProviderKey: 'canon/diagram.png',
                InnerLoad: async () => true,
            }),
        };
        const route: VectorRoute = {
            GroupKey: 'M1::idx',
            Directives: undefined,
            Item: {
                ID: 'ITEM-IMG-1',
                FileID: fileID,
                ContentSourceID: 'S1',
                ContentSourceTypeID: 'T1',
                ContentTypeID: 'CT1',
                Name: 'Escalation Diagram',
                Description: null,
                URL: 'https://example.test/diagram.png',
                GetAll: () => ({ ID: 'ITEM-IMG-1', Name: 'Escalation Diagram' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'MODEL-GEMINI-EMBED-2',
                dimensions: 2,
                indexName: 'canon-idx',
                vectorDB: { IsReadOnly: false } as never,
                providerConfig: {} as never,
            } as never,
        };
        const ctx = { ...contextWith(), Provider: provider as never };
        const stage = new EmbedStage();
        const embedAndStore = (
            stage as unknown as {
                embedAndStore(
                    group: Array<{ Record: WorkingRecord; Route: VectorRoute }>,
                    tags: ReadonlyMap<string, string[]>,
                    context: StageContext,
                ): Promise<Array<{ Key: string; Outcome: { Status: string } }>>;
            }
        ).embedAndStore.bind(stage);

        const results = await embedAndStore([{ Record: hydratedChunk, Route: route }], new Map(), ctx);
        expect(results).toEqual([{ Key: 'img-hydrated-1', Outcome: expect.objectContaining({ Status: 'Complete' }) }]);
        expect(runEmbeddingSpy).toHaveBeenCalledTimes(1);
        expect(runEmbeddingSpy.mock.calls[0][0].Contents).toEqual([
            [
                {
                    type: 'image_url',
                    content: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`,
                    mimeType: 'image/png',
                    fileName: 'diagram.png',
                    fileSize: pngBytes.byteLength,
                },
            ],
        ]);
        expect(upsertSpy).toHaveBeenCalledTimes(1);
    });

    it('marks an oversized media FileID (> 20 MiB) as Fatal in EmbedStage without calling AIEmbeddingRunner', async () => {
        const fileID = '22222222-2222-4222-8222-222222222222';
        const oversizedChunk = chunk('img-oversized-1', '');
        oversizedChunk.Propose('Modality', 'image', 6, 'Segment');
        oversizedChunk.SetExtension('Pipeline', 'contentItemID', 'ITEM-BIG-1');

        vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
            Account: {} as never,
            ObjectKey: 'canon/huge.png',
            Driver: {
                GetObject: async () => Buffer.alloc(MAX_INLINE_MEDIA_BYTES + 1),
            } as never,
        });
        const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding');

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async () => ({
                ID: fileID,
                Name: 'huge.png',
                ContentType: 'image/png',
                ProviderID: 'PROV-1',
                ProviderKey: 'canon/huge.png',
                InnerLoad: async () => true,
            }),
        };
        const route: VectorRoute = {
            GroupKey: 'M1::idx',
            Directives: undefined,
            Item: {
                ID: 'ITEM-BIG-1',
                FileID: fileID,
                ContentSourceID: 'S1',
                ContentSourceTypeID: 'T1',
                ContentTypeID: 'CT1',
                Name: 'Huge Image',
                Description: null,
                URL: 'https://example.test/huge.png',
                GetAll: () => ({ ID: 'ITEM-BIG-1', Name: 'Huge Image' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'M1',
                dimensions: 2,
                indexName: 'canon-idx',
                vectorDB: { IsReadOnly: false } as never,
                providerConfig: {} as never,
            } as never,
        };
        const ctx = { ...contextWith(), Provider: provider as never };
        const stage = new EmbedStage();
        const embedAndStore = (
            stage as unknown as {
                embedAndStore(
                    group: Array<{ Record: WorkingRecord; Route: VectorRoute }>,
                    tags: ReadonlyMap<string, string[]>,
                    context: StageContext,
                ): Promise<Array<{ Key: string; Outcome: { Status: string; Message?: string } }>>;
            }
        ).embedAndStore.bind(stage);

        const results = await embedAndStore([{ Record: oversizedChunk, Route: route }], new Map(), ctx);
        expect(results[0].Outcome.Status).toBe('Failed');
        expect(results[0].Outcome.Message).toContain('exceeds maximum inline media size');
        expect(runEmbeddingSpy).not.toHaveBeenCalled();
    });

    it('W3: deduplicates whole-phrase titles without suppressing short titles inside unrelated words', async () => {
        const chunkWithDecor = chunk('c-decor', 'Body paragraph.');
        chunkWithDecor.Propose('Decorator', 'Annual Report 2025 | Finance', 8, 'Extract');
        const chunkWithSegTitle = chunk('c-seg', 'Body paragraph.');
        chunkWithSegTitle.SetExtension('Pipeline', 'segmentTitle', 'Annual Report 2025 — Section 1');
        const shortTitleChunk = chunk('c-short', 'Model details.');
        shortTitleChunk.Propose('Decorator', 'Email Digest', 8, 'Extract');

        const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: true,
            Vectors: [[0.1, 0.2], [0.3, 0.4]],
            PromptRunID: null,
            TokensUsed: 10,
            Cost: 0,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
            ModelID: 'M1',
        });
        vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);

        const stage = new EmbedStage();
        const route: VectorRoute = {
            GroupKey: 'M1::idx',
            Directives: undefined,
            Item: {
                ID: 'I-TITLE',
                ContentSourceID: 'S1',
                ContentSourceTypeID: 'T1',
                ContentTypeID: 'CT1',
                Name: 'Annual Report 2025',
                Description: null,
                URL: 'https://example.test/report',
                GetAll: () => ({ ID: 'I-TITLE', Name: 'Annual Report 2025' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'M1',
                dimensions: 2,
                indexName: 'idx',
                vectorDB: { IsReadOnly: false } as never,
                providerConfig: {} as never,
            } as never,
        };
        const ctx = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };
        const embedAndStore = (
            stage as unknown as {
                embedAndStore(
                    group: Array<{ Record: WorkingRecord; Route: VectorRoute }>,
                    tags: ReadonlyMap<string, string[]>,
                    context: StageContext,
                ): Promise<Array<{ Key: string; Outcome: { Status: string } }>>;
            }
        ).embedAndStore.bind(stage);

        await embedAndStore(
            [
                { Record: chunkWithDecor, Route: route },
                { Record: chunkWithSegTitle, Route: route },
            ],
            new Map(),
            ctx,
        );

        expect(runEmbeddingSpy.mock.calls[0][0].Texts).toEqual([
            'Annual Report 2025 | Finance\n\nBody paragraph.',
            'Annual Report 2025 — Section 1\nBody paragraph.',
        ]);

        // Short title "AI" must NOT be suppressed just because Decorator contains "Email"
        const formatted = (
            stage as unknown as { FormatEmbedText(rec: WorkingRecord, itemTitle?: string | null): string }
        ).FormatEmbedText(shortTitleChunk, 'AI');
        expect(formatted).toBe('Email Digest\n\nAI\nModel details.');
    });

    it('W1: slices timed video chunks from a single temp file, clamps inline cap to 20 MiB, cleans up temp files, and falls back to text on text-only models', async () => {
        const videoChunk1 = chunk('vid-1', 'Opening minute');
        videoChunk1.Propose('Modality', 'video', 8, 'Segment');
        videoChunk1.SetExtension('Pipeline', 'contentItemID', 'ITEM-VID');
        videoChunk1.SetExtension('Pipeline', 'startMs', 0);
        videoChunk1.SetExtension('Pipeline', 'endMs', 60_000);

        const videoChunk2 = chunk('vid-2', 'Second minute');
        videoChunk2.Propose('Modality', 'video', 8, 'Segment');
        videoChunk2.SetExtension('Pipeline', 'contentItemID', 'ITEM-VID');
        videoChunk2.SetExtension('Pipeline', 'startMs', 60_000);
        videoChunk2.SetExtension('Pipeline', 'endMs', 120_000);

        let cleanedUp = 0;
        let downloadCalls = 0;
        const sliceCalls: Array<{ FilePath: string; StartMs: number; EndMs: number; MaxBytes: number }> = [];
        let allowVideo = true;

        class TestClipEmbedStage extends EmbedStage {
            protected override async ResolveModelCapabilities() {
                return {
                    SupportedMimeTypes: allowVideo ? ['video/mp4', 'audio/mpeg'] : [],
                    MaxFileSize: 100 * 1024 * 1024, // 100 MiB driver metadata with HasFileAPI: false -> must clamp to 20 MiB
                    MaxFilesPerRequest: 1,
                    HasFileAPI: false,
                    MaxVideoDurationSeconds: 120,
                };
            }
            protected override async DownloadMediaTempFile() {
                downloadCalls++;
                return {
                    FilePath: '/tmp/fake-demo.mp4',
                    MimeType: 'video/mp4',
                    FileName: 'demo.mp4',
                    Cleanup: async () => {
                        cleanedUp++;
                    },
                };
            }
            protected override async SliceMediaFile(filePath: string, startMs: number, endMs: number, _mimeType: string, maxBytes: number) {
                sliceCalls.push({ FilePath: filePath, StartMs: startMs, EndMs: endMs, MaxBytes: maxBytes });
                return { Bytes: new Uint8Array([9, 8, 7]), MimeType: 'video/mp4' };
            }
        }

        const route: VectorRoute = {
            GroupKey: 'M1::idx',
            Directives: undefined,
            Item: {
                ID: 'ITEM-VID',
                FileID: 'FILE-VID-1',
                ContentSourceID: 'S1',
                ContentSourceTypeID: 'T1',
                ContentTypeID: 'CT1',
                Name: 'Product Demo',
                Description: null,
                URL: 'https://example.test/demo.mp4',
                GetAll: () => ({ ID: 'ITEM-VID', Name: 'Product Demo' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'M1',
                dimensions: 2,
                indexName: 'idx',
                vectorDB: { IsReadOnly: false } as never,
                providerConfig: {} as never,
            } as never,
        };
        const ctx = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };

        const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? params.Contents ?? []).map(() => [0.5, 0.5]),
            PromptRunID: null,
            TokensUsed: 10,
            Cost: 0,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
            ModelID: 'M1',
        }));
        vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);
        vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());

        const stage = new TestClipEmbedStage();
        vi.spyOn(stage as unknown as { RouteRecords: () => Promise<Map<string, VectorRoute>> }, 'RouteRecords').mockResolvedValue(
            new Map([
                [videoChunk1.Identity.Key, route],
                [videoChunk2.Identity.Key, route],
            ]),
        );

        // Case 1: multimodal model -> slices both clips from on-disk path with 20 MiB inline clamp
        const multimodalOutcomes = await stage.Finalize([videoChunk1, videoChunk2], ctx);
        expect(multimodalOutcomes.every((o) => o.Outcome.Status === 'Complete')).toBe(true);
        expect(sliceCalls).toEqual([
            { FilePath: '/tmp/fake-demo.mp4', StartMs: 0, EndMs: 60_000, MaxBytes: 20 * 1024 * 1024 },
            { FilePath: '/tmp/fake-demo.mp4', StartMs: 60_000, EndMs: 120_000, MaxBytes: 20 * 1024 * 1024 },
        ]);
        expect(runEmbeddingSpy.mock.calls[0][0].Contents).toHaveLength(2);

        // Case 2: text-only model -> falls back cleanly to Texts even for explicit embedContent blocks
        allowVideo = false;
        runEmbeddingSpy.mockClear();
        const explicitVideoChunk = chunk('vid-explicit', 'Explicit video transcript');
        explicitVideoChunk.Propose('Modality', 'video', 8, 'Segment');
        explicitVideoChunk.SetExtension('Pipeline', 'embedContent', [
            { type: 'video_url', content: 'AAAA', mimeType: 'video/mp4' },
        ]);
        vi.spyOn(stage as unknown as { RouteRecords: () => Promise<Map<string, VectorRoute>> }, 'RouteRecords').mockResolvedValue(
            new Map([[explicitVideoChunk.Identity.Key, route]]),
        );
        const fallbackOutcomes = await stage.Finalize([explicitVideoChunk], ctx);
        expect(fallbackOutcomes[0].Outcome.Status).toBe('Complete');
        expect(runEmbeddingSpy.mock.calls[0][0].Texts).toEqual(['Product Demo\nExplicit video transcript']);
        expect(runEmbeddingSpy.mock.calls[0][0].Contents).toBeUndefined();
        expect(downloadCalls).toBe(1);
        expect(cleanedUp).toBe(1); // base EmbedStage caches and cleans up temp files even when subclass overrides DownloadMediaTempFile
    });

    it('gates explicit embedContent/mediaBlocks on text-only models even when Modality is text or unset, and caches ResolveModelCapabilities per Finalize', async () => {
        let capsCalls = 0;
        class TextOnlyEmbedStage extends EmbedStage {
            protected override async ResolveModelCapabilities() {
                capsCalls++;
                return {
                    SupportedMimeTypes: [],
                    MaxFileSize: 0,
                    MaxFilesPerRequest: 1,
                    HasFileAPI: false,
                };
            }
        }

        const route: VectorRoute = {
            GroupKey: 'M-TXT::idx',
            Directives: undefined,
            Item: {
                ID: 'I-TXT',
                ContentSourceID: 'S1',
                ContentSourceTypeID: 'T1',
                ContentTypeID: 'CT1',
                Name: 'Report',
                Description: null,
                URL: 'https://example.test/report',
                GetAll: () => ({ ID: 'I-TXT', Name: 'Report' }),
            } as never,
            Infrastructure: {
                embeddingModelID: 'M-TXT',
                dimensions: 2,
                indexName: 'idx',
                vectorDB: { IsReadOnly: false } as never,
                providerConfig: {} as never,
            } as never,
        };
        const ctx = { ...contextWith(), Provider: { EntityByName: () => undefined } as never };

        const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? params.Contents ?? []).map(() => [0.2, 0.8]),
            PromptRunID: null,
            TokensUsed: 5,
            Cost: 0,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
            ModelID: 'M-TXT',
        }));
        vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);
        vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());

        // Chunk 1: Modality is 'text' (or unset), but has explicit image embedContent + fallback text
        const textWithImage = chunk('c-mixed', 'Caption text');
        textWithImage.Propose('Modality', 'text', 8, 'Segment');
        textWithImage.SetExtension('Pipeline', 'embedContent', [
            { type: 'image_url', content: 'AAAA', mimeType: 'image/png' },
        ]);

        // Chunk 2: Modality unset (null), has mediaBlocks and NO text -> skipped cleanly on text-only model without sending unsupported blocks
        const textlessImage = chunk('c-textless', '');
        textlessImage.SetExtension('Pipeline', 'mediaBlocks', [
            { Kind: 'image', MimeType: 'image/png', Bytes: new Uint8Array([1, 2, 3]) },
        ]);

        const stage = new TextOnlyEmbedStage();
        vi.spyOn(stage as unknown as { RouteRecords: () => Promise<Map<string, VectorRoute>> }, 'RouteRecords').mockResolvedValue(
            new Map([
                [textWithImage.Identity.Key, route],
                [textlessImage.Identity.Key, route],
            ]),
        );

        const outcomes = await stage.Finalize([textWithImage, textlessImage], ctx);
        expect(outcomes.find((o) => o.Key === 'c-mixed')?.Outcome.Status).toBe('Complete');
        expect(outcomes.find((o) => o.Key === 'c-textless')?.Outcome.Status).toBe('Skipped');
        expect(runEmbeddingSpy).toHaveBeenCalledTimes(1);
        expect(runEmbeddingSpy.mock.calls[0][0].Texts).toEqual(['Report\nCaption text']);
        expect(runEmbeddingSpy.mock.calls[0][0].Contents).toBeUndefined();
        // Per-Finalize model capability cache: resolved only once for both chunks on M-TXT
        expect(capsCalls).toBe(1);
    });
});
