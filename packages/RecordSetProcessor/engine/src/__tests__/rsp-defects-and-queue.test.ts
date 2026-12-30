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
