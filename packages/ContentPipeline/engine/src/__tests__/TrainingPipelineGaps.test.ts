import { describe, expect, it, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BasePipelineStage, Outcome, StageContext, StageOutcome, WorkingRecord, WorkingRecordEntity, WorkingRecordIdentity } from '@memberjunction/content-pipeline-base';
import { RegisterClass } from '@memberjunction/global';
import { SegmentStage } from '../stages/SegmentStage.js';
import { DiscoverStage } from '../stages/DiscoverStage.js';
import { PipelineProcessor, StorageFactories } from '../PipelineProcessor.js';
import { PipelineProcessRunTracker } from '../PipelineProcessRunTracker.js';
import { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import { PresentationExtractor, WordExtractor } from '../extractors/DocumentExtractor.js';
import { FfmpegMediaClipProcessor, SafeMediaClipDurationMs, SupportsMediaModality, SupportsMimeType } from '../MediaClipHelper.js';
import { ContentMediaLoader, ContentMediaLoadError } from '../ContentMediaLoader.js';
import { FileStorageEngine } from '@memberjunction/storage';
import { Readable } from 'node:stream';
import type { FileCapabilities } from '@memberjunction/ai';
import type { RecordProcessorContext } from '@memberjunction/record-set-processor-base';

const FAKE_USER = { ID: 'u-1', Name: 'Tester' } as unknown as UserInfo;
const FAKE_PROVIDER = { EntityByName: () => undefined } as unknown as IMetadataProvider;

function makeStageContext(config: Record<string, unknown> = {}): StageContext {
    return {
        ContextUser: FAKE_USER,
        Provider: FAKE_PROVIDER,
        Configuration: config,
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => ({ Kind: 'none', Headers: {} }),
    };
}

/** Test-only batch stage that produces children during `Finalize` to prove `finalizeBatch` commits them (#10). */
@RegisterClass(BasePipelineStage, 'TestBatchChildProducer')
class TestBatchChildProducerStage extends BasePipelineStage {
    public readonly Name = 'TestBatchChildProducer';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'SegmentationStatus';

    public async Run(): Promise<StageOutcome> {
        return Outcome.Complete();
    }

    public override async Finalize(records: readonly WorkingRecord[], context: StageContext) {
        context.ReportProgress('batch finalize running');
        return records.map((rec) => {
            const child = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `${rec.Identity.EphemeralID}#segment-0`));
            child.Propose('Text', 'chunk from batch finalize', 8, this.Name);
            rec.AddChild(child);
            return { Key: rec.Identity.Key, Outcome: Outcome.Complete('produced 1 chunk') };
        });
    }
}

/** Test-only stage that returns Retry or Fatal based on config to prove S1 FailureKind & final-attempt commit. */
@RegisterClass(BasePipelineStage, 'TestOutcomeStage')
class TestOutcomeStage extends BasePipelineStage {
    public readonly Name = 'TestOutcomeStage';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'ExtractionStatus';

    public async Run(_record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        context.ReportProgress('working on record');
        if (context.Configuration.Mode === 'Fatal') {
            return Outcome.Fatal('corrupt file');
        }
        return Outcome.Retry('upstream 429');
    }
}

describe('Training pipeline MJ-side gap fixes', () => {
    it('W1: SafeMediaClipDurationMs and SupportsMediaModality respect driver FileCapabilities', () => {
        const geminiCaps: FileCapabilities = {
            SupportedMimeTypes: ['image/*', 'audio/mpeg', 'video/mp4'],
            MaxFileSize: 20 * 1024 * 1024,
            MaxFilesPerRequest: 1,
            HasFileAPI: false,
            MaxVideoDurationSeconds: 120,
            MaxAudioDurationSeconds: 80,
        };
        expect(SafeMediaClipDurationMs('video', geminiCaps)).toBe(115_000);
        expect(SafeMediaClipDurationMs('audio', geminiCaps)).toBe(75_000);
        expect(SupportsMediaModality('video', geminiCaps)).toBe(true);
        expect(SupportsMediaModality('audio', geminiCaps)).toBe(true);

        const textOnlyCaps: FileCapabilities = {
            SupportedMimeTypes: ['text/plain'],
            MaxFileSize: 1024,
            MaxFilesPerRequest: 1,
            HasFileAPI: false,
        };
        expect(SupportsMediaModality('video', textOnlyCaps)).toBe(false);
        expect(SafeMediaClipDurationMs('video', textOnlyCaps)).toBeNull();
    });

    it('W1: SegmentStage windows textless video via FixedWindowSegmenter clamped to model clip cap', async () => {
        class TestMediaSegmentStage extends SegmentStage {
            protected override async ProbeMediaDuration(): Promise<number | null> {
                return 300_000; // 5 minutes
            }
            protected override async ResolveMediaClipCapMs(): Promise<number | null> {
                return 115_000; // Gemini 120s - 5s safety margin
            }
        }

        const stage = new TestMediaSegmentStage();
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/lecture.mp4', 'item-1'));
        record.Propose('Modality', 'video', 8, 'Extract');
        record.SetExtension('Pipeline', 'fileID', 'file-video-1');

        const outcome = await stage.Run(record, makeStageContext());
        expect(outcome.Status).toBe('Complete');
        expect(record.Children).toHaveLength(3); // 0..115s, 115..230s, 230..300s
        expect(record.Children[0].GetExtension('Pipeline', 'startMs')).toBe(0);
        expect(record.Children[0].GetExtension('Pipeline', 'endMs')).toBe(115_000);
        expect(record.Children[2].GetExtension('Pipeline', 'startMs')).toBe(230_000);
        expect(record.Children[2].GetExtension('Pipeline', 'endMs')).toBe(300_000);
        expect(record.Children[0].GetExtension('Pipeline', 'fileID')).toBe('file-video-1');
    });

    it('W1: SegmentStage clamps TranscriptSegmenter MaxChapterMs to embedding model clip cap', async () => {
        class TestAudioTranscriptSegmentStage extends SegmentStage {
            protected override async ResolveMediaClipCapMs(): Promise<number | null> {
                return 75_000; // Gemini 80s - 5s margin
            }
        }

        const stage = new TestAudioTranscriptSegmentStage();
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/pod.mp3', 'item-2'));
        record.Propose('Modality', 'audio', 8, 'Extract');
        record.SetExtension('Pipeline', 'cues', [
            { StartMs: 0, EndMs: 40_000, Text: 'Opening segment.' },
            { StartMs: 40_000, EndMs: 70_000, Text: 'Still inside first 75s cap.' },
            { StartMs: 70_000, EndMs: 110_000, Text: 'Crosses 75s cap so starts chapter 2.' },
        ]);

        const outcome = await stage.Run(record, makeStageContext());
        expect(outcome.Status).toBe('Complete');
        expect(record.Children.length).toBeGreaterThanOrEqual(2);
        for (const child of record.Children) {
            const start = child.GetExtension<number>('Pipeline', 'startMs') ?? 0;
            const end = child.GetExtension<number>('Pipeline', 'endMs') ?? 0;
            expect(end - start).toBeLessThanOrEqual(75_000);
        }
    });

    it('S1 + #10: PipelineProcessor propagates FailureKind, commits Failed on final attempt, forwards progress, and commits batch Finalize children', async () => {
        // Keep stage classes referenced so decorators register
        expect(TestBatchChildProducerStage).toBeDefined();
        expect(TestOutcomeStage).toBeDefined();

        const committedStatuses: Array<{ Status: string | null; HasRetry: boolean }> = [];
        const committedChildren: string[] = [];
        const makeStorage = (): StorageFactories => ({
            Hydrator: () =>
                ({
                    Hydrate: async (_entity: WorkingRecordEntity, id: string) =>
                        new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://example.test/${id}`, id)),
                }) as never,
            Committer: () =>
                ({
                    Commit: async (_rec: WorkingRecord, _field: string | null, status: string | null, _ok: boolean, retry?: unknown) => {
                        committedStatuses.push({ Status: status, HasRetry: retry !== undefined });
                        return { RecordID: 'r1', ColumnsWritten: status ? ['ExtractionStatus'] : [], Created: false };
                    },
                    CommitChild: async (child: WorkingRecord) => {
                        committedChildren.push(child.Identity.EphemeralID);
                        child.Identity.RecordID = 'chunk-1';
                        return { RecordID: 'chunk-1', ColumnsWritten: ['Text'], Created: true };
                    },
                }) as never,
        });

        const progressMessages: string[] = [];
        const baseCtx: RecordProcessorContext = {
            Provider: FAKE_PROVIDER,
            ContextUser: FAKE_USER,
            Attempt: 1,
            MaxAttempts: 3,
            ReportProgress: (p) => {
                if (p.Message) progressMessages.push(p.Message);
            },
        };

        // 1. Transient failure on non-final attempt -> FailureKind: 'Transient', status null + local retry schedule
        const retryProc = new PipelineProcessor({ Stages: ['TestOutcomeStage'], IsTest: false, Configuration: {} }, makeStorage());
        const retryRes = await retryProc.ProcessRecord({ EntityName: 'MJ: Content Items', RecordID: 'rec-1' }, baseCtx);
        expect(retryRes.Status).toBe('Failed');
        expect(retryRes.FailureKind).toBe('Transient');
        expect(committedStatuses[0]).toEqual({ Status: null, HasRetry: true });
        expect(progressMessages).toContain('working on record');

        // 2. Transient failure on final attempt (Attempt === MaxAttempts) -> commits 'Failed' status
        const finalRes = await retryProc.ProcessRecord(
            { EntityName: 'MJ: Content Items', RecordID: 'rec-1' },
            { ...baseCtx, Attempt: 3, MaxAttempts: 3 },
        );
        expect(finalRes.FailureKind).toBe('Transient');
        expect(committedStatuses[1]).toEqual({ Status: 'Failed', HasRetry: false });

        // 3. Fatal failure -> FailureKind: 'Fatal', commits 'Failed'
        const fatalProc = new PipelineProcessor(
            { Stages: ['TestOutcomeStage'], IsTest: false, Configuration: { Mode: 'Fatal' } },
            makeStorage(),
        );
        const fatalRes = await fatalProc.ProcessRecord({ EntityName: 'MJ: Content Items', RecordID: 'rec-2' }, baseCtx);
        expect(fatalRes.FailureKind).toBe('Fatal');

        // 4. #10: finalizeBatch commits children produced during Finalize
        const batchProc = new PipelineProcessor(
            { Stages: ['TestBatchChildProducer'], IsTest: false, Configuration: {} },
            makeStorage(),
        );
        expect(batchProc.ProcessBatch).toBeDefined();
        const batchResults = await batchProc.ProcessBatch!(
            [{ EntityName: 'MJ: Content Items', RecordID: 'rec-batch-1' }],
            baseCtx,
        );
        expect(batchResults.get('rec-batch-1')?.Status).toBe('Succeeded');
        expect(committedChildren).toEqual(['https://example.test/rec-batch-1#segment-0']);
    });

    it('#9: DiscoverStage exposes protected ResolveWalkSource override point', async () => {
        const resolveSpy = vi.fn(async () => ({
            resolved: { DriverClass: 'PushDriver' } as never,
            driver: { IsPushOnly: true } as never,
            isPushOnly: true,
        }));

        class CustomDiscoverStage extends DiscoverStage {
            protected override async ResolveWalkSource() {
                return resolveSpy();
            }
        }

        const stage = new CustomDiscoverStage();
        const sourceRecord = new WorkingRecord(new WorkingRecordIdentity('Content Source', 'source-1', 'source-1'));
        const outcome = await stage.Run(sourceRecord, makeStageContext());
        expect(resolveSpy).toHaveBeenCalledTimes(1);
        expect(outcome.Status).toBe('Skipped');
    });

    it('#11: WorkingRecordCommitter resets downstream statuses to Pending on first extraction when SegmentationStatus is null, but preserves legacy already-segmented items', async () => {
        const makeFakeEntity = (initial: Record<string, unknown>) =>
            Object.assign(
                {
                    Fields: Object.keys(initial).map((Name) => ({ Name })),
                    InnerLoad: vi.fn(async () => true),
                    Save: vi.fn(async () => true),
                },
                initial,
            ) as Record<string, unknown>;

        const runExtractCommit = async (initial: Record<string, unknown>) => {
            const entity = makeFakeEntity(initial);
            const provider = {
                GetEntityObject: vi.fn(async () => entity),
            } as unknown as IMetadataProvider;
            const committer = new WorkingRecordCommitter(provider, FAKE_USER);
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/a', 'item-1'));
            rec.Propose('Text', 'Extracted body', 8, 'Extract');
            rec.SetExtension('Pipeline', 'checksum', 'a'.repeat(64));
            await committer.Commit(rec, 'ExtractionStatus', 'Complete', true);
            return entity;
        };

        // Case A: brand new item (Checksum = null, SegmentationStatus = null) -> sets downstream Pending
        const newItem = await runExtractCommit({
            ID: 'item-1',
            Checksum: null,
            ExtractionStatus: 'Pending',
            TaggingStatus: null,
            SegmentationStatus: null,
            EmbeddingStatus: null,
            RetryCount: 0,
            RetryAfter: null,
            FieldConfidence: null,
            Text: null,
        });
        expect(newItem.SegmentationStatus).toBe('Pending');
        expect(newItem.TaggingStatus).toBe('Pending');
        expect(newItem.EmbeddingStatus).toBe('Pending');

        // Case B: legacy already-segmented item (non-SHA256 checksum, SegmentationStatus = 'Complete') -> does NOT reset
        const legacyItem = await runExtractCommit({
            ID: 'item-1',
            Checksum: 'legacy-md5-hash',
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Complete',
            EmbeddingStatus: 'Complete',
            RetryCount: 0,
            RetryAfter: null,
            FieldConfidence: null,
            Text: 'Extracted body',
        });
        expect(legacyItem.SegmentationStatus).toBe('Complete');
        expect(legacyItem.EmbeddingStatus).toBe('Complete');

        // Case C: item-level-embedded row (Checksum = null, SegmentationStatus = null, EmbeddingStatus = 'Complete') -> does NOT wipe EmbeddingStatus
        const itemLevelEmbedded = await runExtractCommit({
            ID: 'item-1',
            Checksum: null,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: null,
            EmbeddingStatus: 'Complete',
            RetryCount: 0,
            RetryAfter: null,
            FieldConfidence: null,
            Text: 'Extracted body',
        });
        expect(itemLevelEmbedded.EmbeddingStatus).toBe('Complete');
        expect(itemLevelEmbedded.TaggingStatus).toBe('Complete');

        // Case D: SQL Server fresh insert defaults (TaggingStatus='Pending', EmbeddingStatus='Pending', SegmentationStatus=null) -> sets SegmentationStatus='Pending'
        const sqlDefaultNewItem = await runExtractCommit({
            ID: 'item-1',
            Checksum: null,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: null,
            EmbeddingStatus: 'Pending',
            RetryCount: 0,
            RetryAfter: null,
            FieldConfidence: null,
            Text: null,
        });
        expect(sqlDefaultNewItem.SegmentationStatus).toBe('Pending');
        expect(sqlDefaultNewItem.TaggingStatus).toBe('Pending');
        expect(sqlDefaultNewItem.EmbeddingStatus).toBe('Pending');
    });

    it('ProcessBatch forwards per-record Attempt/MaxAttempts, Signal, and ReportProgress through finalizeBatch', async () => {
        @RegisterClass(BasePipelineStage, 'TestBatchRetryStage')
        class TestBatchRetryStage extends BasePipelineStage {
            public readonly Name = 'TestBatchRetryStage';
            public readonly Entity: WorkingRecordEntity = 'Content Item';
            public readonly StatusField = 'EmbeddingStatus';
            public async Run(): Promise<StageOutcome> { return Outcome.Complete(); }
            public override async Finalize(records: readonly WorkingRecord[], context: StageContext) {
                context.ReportProgress('embedding batch');
                return records.map((r) => ({ Key: r.Identity.Key, Outcome: Outcome.Retry('transient 503') }));
            }
        }
        expect(TestBatchRetryStage).toBeDefined();

        const committed: Array<{ ID: string; Status: string | null }> = [];
        const storage: StorageFactories = {
            Hydrator: () => ({
                Hydrate: async (_entity: WorkingRecordEntity, id: string) =>
                    new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://example.test/${id}`, id)),
            }) as never,
            Committer: () => ({
                Commit: async (rec: WorkingRecord, _field: string | null, status: string | null) => {
                    committed.push({ ID: rec.Identity.RecordID!, Status: status });
                    return { RecordID: rec.Identity.RecordID!, ColumnsWritten: status ? ['EmbeddingStatus'] : [], Created: false };
                },
            }) as never,
        };

        const progressSeen: string[] = [];
        const proc = new PipelineProcessor({ Stages: ['TestBatchRetryStage'], IsTest: false, Configuration: {} }, storage);
        await proc.ProcessBatch!(
            [
                {
                    EntityID: 'ent-1',
                    RecordID: 'rec-attempt-1',
                    Attempt: 1,
                    MaxAttempts: 3,
                    ReportProgress: (p) => { if (p.Message) progressSeen.push(`r1:${p.Message}`); },
                },
                {
                    EntityID: 'ent-1',
                    RecordID: 'rec-final-attempt',
                    Attempt: 3,
                    MaxAttempts: 3,
                    ReportProgress: (p) => { if (p.Message) progressSeen.push(`r2:${p.Message}`); },
                },
            ],
            { Provider: FAKE_PROVIDER, ContextUser: FAKE_USER },
        );

        expect(committed).toEqual([
            { ID: 'rec-attempt-1', Status: null },
            { ID: 'rec-final-attempt', Status: 'Failed' },
        ]);
        expect(progressSeen).toEqual(['r1:embedding batch', 'r2:embedding batch']);
    });

    it('N5: WordExtractor supports .doc and PresentationExtractor supports .pptx/.ppt', async () => {
        expect(new WordExtractor().SupportedFileTypes).toEqual(['docx', 'doc']);
        const pres = new PresentationExtractor();
        expect(pres.SupportedFileTypes).toEqual(['pptx', 'ppt']);

        // Minimal valid .pptx ZIP
        const slideXml = '<p:sld><a:p><a:r><a:t>Presentation Content</a:t></a:r></a:p></p:sld>';
        const nameBuf = Buffer.from('ppt/slides/slide1.xml', 'utf8');
        const rawBuf = Buffer.from(slideXml, 'utf8');
        const deflated = deflateRawSync(rawBuf);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(deflated.length, 18);
        lh.writeUInt32LE(rawBuf.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);
        ch.writeUInt16LE(20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(8, 10);
        ch.writeUInt32LE(deflated.length, 20);
        ch.writeUInt32LE(rawBuf.length, 24);
        ch.writeUInt16LE(nameBuf.length, 28);
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(1, 8);
        eocd.writeUInt16LE(1, 10);
        eocd.writeUInt32LE(ch.length + nameBuf.length, 12);
        eocd.writeUInt32LE(lh.length + nameBuf.length + deflated.length, 16);
        const pptxBytes = new Uint8Array(Buffer.concat([lh, nameBuf, deflated, ch, nameBuf, eocd]));

        const result = await pres.Extract({
            Content: pptxBytes,
            FileType: 'pptx',
            URL: 'https://example.test/deck.pptx',
            Parameters: {},
            Signal: new AbortController().signal,
            ReportProgress: () => {},
        });
        expect(result.Blocks).toHaveLength(1);
        expect(result.Blocks[0].Text).toContain('Presentation Content');
    });

    it('suppresses DB persistence on queue lease loss in both ProcessRecord and ProcessBatch, and isolates duplicate RecordID deliveries', async () => {
        const leaseController = new AbortController();
        @RegisterClass(BasePipelineStage, 'TestLeaseLossStage')
        class TestLeaseLossStage extends BasePipelineStage {
            public readonly Name = 'TestLeaseLossStage';
            public readonly Entity: WorkingRecordEntity = 'Content Item';
            public readonly StatusField = 'ExtractionStatus';
            public async Run(rec: WorkingRecord): Promise<StageOutcome> {
                if (rec.Identity.RecordID === 'rec-lease-lost') {
                    leaseController.abort('LeaseLost');
                }
                rec.Propose('Text', 'completed work', 8, this.Name);
                return Outcome.Complete();
            }
            public override async Finalize(records: readonly WorkingRecord[]) {
                return records.map((r) => ({ Key: r.Identity.Key, Outcome: Outcome.Complete() }));
            }
        }
        expect(TestLeaseLossStage).toBeDefined();

        const commits: string[] = [];
        const storage: StorageFactories = {
            Hydrator: () => ({
                Hydrate: async (_entity: WorkingRecordEntity, id: string) =>
                    new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://example.test/${id}`, id)),
            }) as never,
            Committer: () => ({
                Commit: async (rec: WorkingRecord) => {
                    commits.push(rec.Identity.RecordID!);
                    return { RecordID: rec.Identity.RecordID!, ColumnsWritten: ['ExtractionStatus'], Created: false };
                },
            }) as never,
        };

        const proc = new PipelineProcessor({ Stages: ['TestLeaseLossStage'], IsTest: false, Configuration: {} }, storage);

        // 1. Single-record lease loss must suppress persist()
        const singleRes = await proc.ProcessRecord(
            { EntityID: 'ent-1', RecordID: 'rec-lease-lost', DeliveryID: 'del-lost' },
            { Provider: FAKE_PROVIDER, ContextUser: FAKE_USER, DeliveryID: 'del-lost', Signal: leaseController.signal },
        );
        expect(singleRes.Status).toBe('Failed');
        expect(commits).toEqual([]);

        // 2. Duplicate RecordID deliveries in one ProcessBatch must run in separate waves and key results by DeliveryID
        const batchResults = await proc.ProcessBatch!(
            [
                { EntityID: 'ent-1', RecordID: 'rec-dup', DeliveryID: 'del-1' },
                { EntityID: 'ent-1', RecordID: 'rec-dup', DeliveryID: 'del-2' },
            ],
            { Provider: FAKE_PROVIDER, ContextUser: FAKE_USER },
        );
        expect(batchResults.get('del-1')?.Status).toBe('Succeeded');
        expect(batchResults.get('del-2')?.Status).toBe('Succeeded');
        expect(commits).toEqual(['rec-dup', 'rec-dup']);
    });

    it('PipelineProcessRunTracker preserves DeliveryID in ResultPayload when OpenRecord was called', async () => {
        const savedDetail: Record<string, unknown> = {};
        const provider = {
            EntityByName: () => ({ ID: 'ent-1' }),
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Process Runs') {
                    return { ID: 'run-1', NewRecord: vi.fn(), Save: vi.fn(async () => true) };
                }
                return Object.assign(savedDetail, {
                    ID: 'det-1',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => true),
                });
            }),
        } as unknown as IMetadataProvider;

        const tracker = new PipelineProcessRunTracker();
        const handle = await tracker.BeginRun(
            { SourceType: 'Queue', TriggeredBy: 'Manual', EntityID: 'ent-1', BatchSize: 1 },
            FAKE_USER,
            provider,
        );
        await tracker.OpenRecord('rec-open', 'Extract');
        await tracker.RecordResult(
            handle,
            { EntityID: 'ent-1', RecordID: 'rec-open', DeliveryID: 'del-open-42' },
            { Status: 'Succeeded', AttemptCount: 1, DeliveryID: 'del-open-42', ResultPayload: { Stage: 'Extract' } },
            FAKE_USER,
            provider,
        );

        expect(JSON.parse(savedDetail.ResultPayload as string)).toEqual({
            Stage: 'Extract',
            Progress: [],
            DeliveryID: 'del-open-42',
        });
    });

    it('FfmpegMediaClipProcessor transcodes unsupported containers and falls back to transcode on stream-copy duration overshoot', async () => {
        expect(SupportsMimeType('video/quicktime', ['video/mp4', 'audio/*'])).toBe(false);
        expect(SupportsMimeType('video/mp4; codecs="avc1"', ['video/mp4'])).toBe(true);
        expect(SupportsMimeType('audio/ogg', ['audio/*'])).toBe(true);
        expect(SupportsMimeType('video/webm', ['*/*'])).toBe(true);

        const calls: string[] = [];
        let probedCopyDurationMs = 125_000;
        class FakeFfmpegProcessor extends FfmpegMediaClipProcessor {
            protected override async TryStreamCopy() {
                calls.push('copy');
                return new Uint8Array([1, 2, 3]);
            }
            public override async ProbeFileDurationMs() {
                calls.push('probe');
                return probedCopyDurationMs;
            }
            protected override async TranscodeClip() {
                calls.push('transcode');
                return new Uint8Array([4, 5, 6]);
            }
        }

        const processor = new FakeFfmpegProcessor();
        // 1. Unsupported container (video/quicktime when model only accepts video/mp4) skips TryStreamCopy and transcodes directly
        const unsupportedRes = await processor.SliceFileClip('/tmp/in.mov', 0, 60_000, 'video/quicktime', 1024, {
            SupportedMimeTypes: ['video/mp4'],
            MaxDurationMs: 115_000,
        });
        expect(calls).toEqual(['transcode']);
        expect(unsupportedRes.MimeType).toBe('video/mp4');

        // 2. Stream-copied clip whose probed duration overshoots MaxDurationMs (long-GOP snap) falls back to TranscodeClip
        calls.length = 0;
        probedCopyDurationMs = 130_000;
        const overshootRes = await processor.SliceFileClip('/tmp/in.mp4', 0, 115_000, 'video/mp4', 1024, {
            SupportedMimeTypes: ['video/mp4'],
            MaxDurationMs: 115_000,
        });
        expect(calls).toEqual(['copy', 'probe', 'transcode']);
        expect(overshootRes.Bytes).toEqual(new Uint8Array([4, 5, 6]));

        // 3. Stream-copied clip within MaxDurationMs returns copied bytes directly
        calls.length = 0;
        probedCopyDurationMs = 114_500;
        const okRes = await processor.SliceFileClip('/tmp/in.mp4', 0, 115_000, 'video/mp4', 1024, {
            SupportedMimeTypes: ['video/mp4'],
            MaxDurationMs: 115_000,
        });
        expect(calls).toEqual(['copy', 'probe']);
        expect(okRes.Bytes).toEqual(new Uint8Array([1, 2, 3]));
    });

    it('SegmentStage omits un-sliced parent mediaBlocks/embedContent on fixed-window timed chunks when fileID is present', async () => {
        class TestWindowSegmentStage extends SegmentStage {
            protected override async ProbeMediaDuration(): Promise<number | null> {
                return 200_000;
            }
            protected override async ResolveMediaClipCapMs(): Promise<number | null> {
                return 100_000;
            }
        }

        const stage = new TestWindowSegmentStage();
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/vid.mp4', 'item-win'));
        record.Propose('Modality', 'video', 8, 'Extract');
        record.SetExtension('Pipeline', 'fileID', 'file-vid-win');
        record.SetExtension('Pipeline', 'mediaBlocks', [{ Kind: 'video', MimeType: 'video/mp4', Bytes: new Uint8Array([1, 2]) }]);
        record.SetExtension('Pipeline', 'embedContent', [{ type: 'video_url', content: 'AAAA', mimeType: 'video/mp4' }]);

        const outcome = await stage.Run(record, makeStageContext());
        expect(outcome.Status).toBe('Complete');
        expect(record.Children).toHaveLength(2);
        for (const child of record.Children) {
            expect(child.GetExtension('Pipeline', 'fileID')).toBe('file-vid-win');
            expect(child.GetExtension('Pipeline', 'mediaBlocks')).toBeUndefined();
            expect(child.GetExtension('Pipeline', 'embedContent')).toBeUndefined();
        }
    });

    it('ContentMediaLoader.DownloadFileToTempFile enforces maxBytes ceiling via metadata and streaming count', async () => {
        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async () => ({
                ID: 'file-big',
                Name: 'big.mp4',
                ContentType: 'video/mp4',
                ProviderID: 'prov-1',
                ProviderKey: 'videos/big.mp4',
                InnerLoad: async () => true,
            }),
        } as unknown as IMetadataProvider;

        // 1. Metadata exceeds maxBytes -> rejects before downloading
        const resolveSpy = vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValueOnce({
            Account: {} as never,
            ObjectKey: 'videos/big.mp4',
            Driver: {
                GetObjectMetadata: async () => ({ size: 500 }),
                GetObjectStream: vi.fn(),
                GetObject: vi.fn(),
            } as never,
        });
        const loader = new ContentMediaLoader();
        await expect(
            loader.DownloadFileToTempFile('file-big', provider, FAKE_USER, 100),
        ).rejects.toThrow(ContentMediaLoadError);

        // 2. Streaming payload exceeds maxBytes when metadata omits size -> aborts stream and cleans up
        resolveSpy.mockResolvedValueOnce({
            Account: {} as never,
            ObjectKey: 'videos/big.mp4',
            Driver: {
                SupportsStreaming: true,
                GetObjectMetadata: async () => ({}),
                GetObjectStream: async () => ({ Stream: Readable.from([Buffer.alloc(60), Buffer.alloc(60)]) }),
            } as never,
        });
        await expect(
            loader.DownloadFileToTempFile('file-big', provider, FAKE_USER, 100),
        ).rejects.toThrow(/exceeds temp disk limit/);

        // 3. Non-streaming GetObject payload exceeds maxBytes -> rejects and cleans up
        resolveSpy.mockResolvedValueOnce({
            Account: {} as never,
            ObjectKey: 'videos/big.mp4',
            Driver: {
                SupportsStreaming: false,
                GetObjectMetadata: async () => ({}),
                GetObject: async () => Buffer.alloc(120),
            } as never,
        });
        await expect(
            loader.DownloadFileToTempFile('file-big', provider, FAKE_USER, 100),
        ).rejects.toThrow(/exceeds temp disk limit/);
        resolveSpy.mockRestore();
    });
});
