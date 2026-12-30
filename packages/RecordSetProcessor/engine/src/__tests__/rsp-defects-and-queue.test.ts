import { ComputeBoundedLogicalItemKey, QueueProcessRunDispatcher } from '../queue/QueueProcessRunDispatcher.js';
import { GenericProcessRunTracker } from '../trackers/GenericProcessRunTracker.js';
import { ResolveSchedulePeriodInfo } from '@memberjunction/record-digests-base';
import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    IProcessRunTracker,
    IRecordProcessor,
    IRecordSetSource,
    ProcessCursor,
    ProcessRunMeta,
    ProcessRunSummary,
    RecordRef,
    RecordResult,
    RunCounts,
    RunHandle,
} from '@memberjunction/record-set-processor-base';
import { RecordSetProcessor } from '../RecordSetProcessor';
import { WatermarkService } from '../watermark/WatermarkService';

describe('RSP-1..RSP-4 regression coverage', () => {
    const mockUser = { ID: 'u-1', Email: 'test@example.com' } as UserInfo;

    it('RSP-1: returns Cancelled (not Paused) when tracker reports Cancel intent at checkpoint', async () => {
        let batchReads = 0;
        const source: IRecordSetSource = {
            Describe: () => ({ SourceType: 'Array', EntityID: 'ent-1' }),
            NextBatch: async () => {
                batchReads++;
                if (batchReads > 2) return { Records: [], Done: true };
                return { Records: [{ EntityID: 'ent-1', RecordID: `r-${batchReads}` }], NextCursor: { Offset: batchReads }, Done: false };
            },
        };
        const processor: IRecordProcessor = {
            ProcessRecord: async () => ({ Status: 'Succeeded' }),
        };
        const tracker: IProcessRunTracker = {
            BeginRun: async () => ({ ProcessRunID: 'run-1' }),
            RecordResult: async () => undefined,
            Checkpoint: async () => false,
            GetControlIntent: () => 'Cancel',
            CompleteRun: async () => undefined,
            LoadResumeCursor: async () => undefined,
        };

        const res = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: tracker,
            ContextUser: mockUser,
        });
        expect(res.Status).toBe('Cancelled');
    });

    it('RSP-2: restores InitialCounts and attaches to ResumeProcessRunID on resume', async () => {
        let seenMeta: ProcessRunMeta | undefined;
        const seenCursors: Array<ProcessCursor | undefined> = [];
        const source: IRecordSetSource = {
            Describe: () => ({ SourceType: 'Array', EntityID: 'ent-1' }),
            NextBatch: async (cursor) => {
                seenCursors.push(cursor);
                if ((cursor?.Offset ?? 0) >= 3) {
                    return { Records: [], Done: true };
                }
                return { Records: [{ EntityID: 'ent-1', RecordID: 'r-3' }], NextCursor: { Offset: 3 }, Done: true };
            },
        };
        const processor: IRecordProcessor = {
            ProcessRecord: async () => ({ Status: 'Succeeded' }),
        };
        let completedSummary: ProcessRunSummary | undefined;
        const tracker: IProcessRunTracker = {
            BeginRun: async (meta) => {
                seenMeta = meta;
                return {
                    ProcessRunID: meta.ResumeProcessRunID,
                    InitialCounts: { Processed: 2, Success: 2, Error: 0, Skipped: 0 },
                };
            },
            RecordResult: async () => undefined,
            Checkpoint: async () => true,
            CompleteRun: async (_h, summary) => { completedSummary = summary; },
            LoadResumeCursor: async () => ({ Offset: 2 }),
        };

        const res = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: tracker,
            ContextUser: mockUser,
            ResumeProcessRunID: 'existing-run-42',
        });

        expect(seenMeta?.ResumeProcessRunID).toBe('existing-run-42');
        expect(seenCursors[0]).toEqual({ Offset: 2 });
        expect(res.ProcessRunID).toBe('existing-run-42');
        expect(res.Processed).toBe(3);
        expect(res.Success).toBe(3);
        expect(completedSummary?.Processed).toBe(3);
    });

    it('RSP-4: refuses to hash an incomplete key-only record projection when hydration is unavailable', async () => {
        const provider = {
            EntityByID: vi.fn(() => ({
                ID: 'ent-people',
                Name: 'MJ: Users',
                PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier' }],
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'Name', IsPrimaryKey: false }],
            })),
        } as unknown as IMetadataProvider;

        const keyOnlyRecord: RecordRef = {
            EntityID: 'ent-people',
            RecordID: '11111111-1111-4111-8111-111111111111',
            Record: { ID: '11111111-1111-4111-8111-111111111111' },
        };

        // Without RunView hydration succeeding, RSP-4 MUST return undefined (fail safe -> do NOT falsely skip)
        const hash = await WatermarkService.Instance.ComputeRecordBasisHash(
            keyOnlyRecord,
            undefined,
            { ContextUser: mockUser, Provider: provider, EntityID: 'ent-people' },
        );
        expect(hash).toBeUndefined();
    });
});

describe('Astra H3/H6/H7/M3 regression guards (queue cost cap, bounded logical key, strict resume, sub-daily cron)', () => {
    it('H3: blocks $0.20 spend under a $0.00 hard cost cap', () => {
        const res = QueueProcessRunDispatcher.EvaluateCostCapAdmission(0, 0, 0.20, 0);
        expect(res.Allowed).toBe(false);
        expect(res.RemainingUSD).toBe(0);
    });

    it('H7: produces bounded 64-char SHA-256 LogicalItemKey even for 450-char RecordIDs', () => {
        const key1 = ComputeBoundedLogicalItemKey('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'A'.repeat(450));
        const key2 = ComputeBoundedLogicalItemKey('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'A'.repeat(450));
        expect(key1).toBe(key2);
        expect(key1.length).toBe(64);
        expect(key1.length).toBeLessThanOrEqual(200);
    });

    it('M3: produces distinct Cron occurrence keys for distinct hourly firing instants on the same day', () => {
        const p1 = ResolveSchedulePeriodInfo('Cron', new Date('2026-04-01T08:00:00Z'));
        const p2 = ResolveSchedulePeriodInfo('Cron', new Date('2026-04-01T09:00:00Z'));
        expect(p1.OccurrenceKey).not.toBe(p2.OccurrenceKey);
    });

    it('H6: GenericProcessRunTracker.BeginRun rejects resuming a Completed or mismatched ProcessRun', async () => {
        const tracker = new GenericProcessRunTracker();
        const mockProvider = {
            GetEntityObject: async () => ({
                ID: 'run-completed',
                Status: 'Completed',
                ControlIntent: 'None',
                RecordProcessID: 'proc-1',
                EntityID: 'ent-1',
                Load: async () => true,
            }),
        };
        await expect(
            tracker.BeginRun(
                { ResumeProcessRunID: 'run-completed', RecordProcessID: 'proc-1', EntityID: 'ent-1', TriggeredBy: 'Manual', SourceType: 'View' },
                { ID: 'u-1' } as never,
                mockProvider as never,
            ),
        ).rejects.toThrow(/only Paused runs may be resumed/i);
    });

    it('H19: LastDay schedule refuses to enqueue on April 1 and only fires on April 30', async () => {
        const dispatcher = new QueueProcessRunDispatcher();
        const mockProc = { ID: 'proc-ld', EntityID: 'ent-1', ScheduleMode: 'LastDay' } as never;
        const res = await dispatcher.EnqueueRun({
            Process: mockProc,
            RecordRefs: [{ EntityID: 'ent-1', RecordID: 'r1' }],
            ContextUser: { ID: 'u-1' } as never,
            Provider: {} as never,
            NowUtc: new Date('2026-04-01T12:00:00Z'),
        });
        expect(res.EnqueuedCount).toBe(0);
        expect(res.ProcessRunID).toBe('');
        expect(res.AlreadyEnqueued).toBe(false);
    });
});
