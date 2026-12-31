import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { WatermarkService } from '../watermark/WatermarkService';
import { RecordSetProcessor } from '../RecordSetProcessor';
import { ArraySource, IRecordProcessor, RecordRef, RecordResult } from '@memberjunction/record-set-processor-base';
import { NoOpTracker } from '../trackers/NoOpTracker';
import { EntitiesOnlyProvider } from '@memberjunction/unit-testing';
import { UserInfo, RunView, IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import type { MJRecordProcessWatermarkEntity } from '@memberjunction/core-entities';

// Mock RunView so we don't hit a real database in unit tests
vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class MockRunView {
        public static mockResults: unknown[] = [];
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public async RunView() {
            return {
                Success: true,
                Results: MockRunView.mockResults,
            };
        }
    }
    return {
        ...actual,
        RunView: MockRunView,
    };
});

describe('WatermarkService', () => {
    const mockUser = { ID: 'user-1', Email: 'test@example.com' } as unknown as UserInfo;
    const recordProcessID = 'rp-123';
    const entityID = 'entity-456';
    const provider = new EntitiesOnlyProvider([]);

    beforeEach(() => {
        (RunView as unknown as { mockResults: unknown[] }).mockResults = [];
    });

    it('returns ShouldSkip: false when SkipUnchanged is false or Strategy is None', async () => {
        const records: RecordRef[] = [
            { EntityID: entityID, RecordID: 'rec-1', Record: { Name: 'Alice' } },
            { EntityID: entityID, RecordID: 'rec-2', Record: { Name: 'Bob' } },
        ];

        const decisionsNone = await WatermarkService.Instance.CheckBatchWatermarks({
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            Records: records,
            Strategy: 'None',
            SkipUnchanged: true,
            ContextUser: mockUser,
            Provider: provider,
        });

        expect(decisionsNone.get('rec-1')?.ShouldSkip).toBe(false);
        expect(decisionsNone.get('rec-2')?.ShouldSkip).toBe(false);

        const decisionsDisabled = await WatermarkService.Instance.CheckBatchWatermarks({
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            Records: records,
            Strategy: 'Checksum',
            SkipUnchanged: false,
            ContextUser: mockUser,
            Provider: provider,
        });

        expect(decisionsDisabled.get('rec-1')?.ShouldSkip).toBe(false);
        expect(decisionsDisabled.get('rec-2')?.ShouldSkip).toBe(false);
    });

    it('evaluates UpdatedAt strategy correctly based on timestamp comparison', async () => {
        const lastRunAt = new Date('2026-09-20T12:00:00Z');
        const records: RecordRef[] = [
            // Older than lastRunAt -> should skip
            {
                EntityID: entityID,
                RecordID: 'rec-old',
                Record: { ID: 'rec-old', __mj_UpdatedAt: new Date('2026-09-20T10:00:00Z') },
            },
            // Equal to lastRunAt -> should NOT skip (conservative boundary so records stamped in same tick are not skipped)
            {
                EntityID: entityID,
                RecordID: 'rec-equal',
                Record: { ID: 'rec-equal', __mj_UpdatedAt: new Date('2026-09-20T12:00:00Z') },
            },
            // Newer than lastRunAt -> should NOT skip
            {
                EntityID: entityID,
                RecordID: 'rec-new',
                Record: { ID: 'rec-new', __mj_UpdatedAt: new Date('2026-09-20T14:00:00Z') },
            },
            // Missing timestamp -> should NOT skip
            {
                EntityID: entityID,
                RecordID: 'rec-no-time',
                Record: { ID: 'rec-no-time' },
            },
        ];

        const decisions = await WatermarkService.Instance.CheckBatchWatermarks({
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            Records: records,
            Strategy: 'UpdatedAt',
            SkipUnchanged: true,
            LastRunAt: lastRunAt,
            ContextUser: mockUser,
            Provider: provider,
        });

        expect(decisions.get('rec-old')?.ShouldSkip).toBe(true);
        expect(decisions.get('rec-equal')?.ShouldSkip).toBe(false);
        expect(decisions.get('rec-new')?.ShouldSkip).toBe(false);
        expect(decisions.get('rec-no-time')?.ShouldSkip).toBe(false);
    });

    it('evaluates Checksum strategy: skips unchanged row and processes changed row', async () => {
        const recordUnchanged: RecordRef = {
            EntityID: entityID,
            RecordID: 'rec-1',
            Record: { ID: 'rec-1', Title: 'Senior Software Engineer' },
        };
        const recordChanged: RecordRef = {
            EntityID: entityID,
            RecordID: 'rec-2',
            Record: { ID: 'rec-2', Title: 'Staff Engineer' },
        };

        // Compute what hash rec-1 and rec-2 produce
        const expectedHashRec1 = await WatermarkService.Instance.ComputeRecordBasisHash(
            recordUnchanged,
            undefined,
            { ContextUser: mockUser, Provider: {} as unknown as IMetadataProvider }
        );
        const expectedHashRec2 = await WatermarkService.Instance.ComputeRecordBasisHash(
            recordChanged,
            undefined,
            { ContextUser: mockUser, Provider: {} as unknown as IMetadataProvider }
        );
        expect(expectedHashRec1).toBeDefined();
        expect(expectedHashRec2).toBeDefined();
        expect(expectedHashRec2).not.toBe(expectedHashRec1);

        // Mock RunView returning existing watermark for rec-1 matching hash, and rec-2 with stale hash
        (RunView as unknown as { mockResults: unknown[] }).mockResults = [
            {
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-1',
                Hash: expectedHashRec1,
            },
            {
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-2',
                Hash: 'stale-hash-from-old-run',
            },
        ];

        const decisions = await WatermarkService.Instance.CheckBatchWatermarks({
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            Records: [recordUnchanged, recordChanged],
            Strategy: 'Checksum',
            SkipUnchanged: true,
            ContextUser: mockUser,
            Provider: provider,
        });

        expect(decisions.get('rec-1')?.ShouldSkip).toBe(true);
        expect(decisions.get('rec-1')?.BasisHash).toBe(expectedHashRec1);

        expect(decisions.get('rec-2')?.ShouldSkip).toBe(false);
        expect(decisions.get('rec-2')?.BasisHash).not.toBe('stale-hash-from-old-run');
    });

    it('finds a watermark the database returns with an upper-case UUID for a record scoped with a lower-case one', async () => {
        const scoped: RecordRef = { EntityID: entityID, RecordID: '5a5a0001-0000-4000-8000-000000000015', Record: { ID: '5a5a0001-0000-4000-8000-000000000015', Title: 'x' } };
        const hash = await WatermarkService.Instance.ComputeRecordBasisHash(scoped, undefined, { ContextUser: mockUser, Provider: new EntitiesOnlyProvider([]) });
        expect(hash).toBeTruthy();
        const row: Pick<MJRecordProcessWatermarkEntity, 'RecordProcessID' | 'EntityID' | 'RecordID' | 'Hash'> = {
            RecordProcessID: recordProcessID, EntityID: entityID, RecordID: '5A5A0001-0000-4000-8000-000000000015', Hash: hash || '',
        };
        const loaded: RunViewResult<Pick<MJRecordProcessWatermarkEntity, 'RecordProcessID' | 'EntityID' | 'RecordID' | 'Hash'>> = {
            Success: true, Results: [row], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '',
        };
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue(loaded);
        const decisions = await WatermarkService.Instance.CheckBatchWatermarks({
            RecordProcessID: recordProcessID, EntityID: entityID, Records: [scoped], Strategy: 'Checksum', SkipUnchanged: true, ContextUser: mockUser, Provider: provider,
        });
        expect(decisions.get(scoped.RecordID)?.ShouldSkip).toBe(true);
    });

    it('delegates basis hash computation to processor.ComputeBasisHash if supported', async () => {
        const customHash = 'custom-rendered-context-hash-12345';
        const mockProcessor = {
            ProcessRecord: vi.fn(),
            ComputeBasisHash: vi.fn().mockResolvedValue(customHash),
        };

        const record: RecordRef = {
            EntityID: entityID,
            RecordID: 'rec-1',
            Record: { Title: 'Nurse' },
        };

        (RunView as unknown as { mockResults: unknown[] }).mockResults = [
            {
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-1',
                Hash: customHash,
            },
        ];

        const decisions = await WatermarkService.Instance.CheckBatchWatermarks({
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            Records: [record],
            Strategy: 'Checksum',
            SkipUnchanged: true,
            Processor: mockProcessor,
            ContextUser: mockUser,
            Provider: provider,
        });

        expect(mockProcessor.ComputeBasisHash).toHaveBeenCalledWith(
            record,
            expect.objectContaining({ ContextUser: mockUser })
        );
        expect(decisions.get('rec-1')?.ShouldSkip).toBe(true);
        expect(decisions.get('rec-1')?.BasisHash).toBe(customHash);
    });

    it('hands the processor the run\'s pipeline and entity when it computes a basis hash', async () => {
        const mockProcessor = { ProcessRecord: vi.fn(), ComputeBasisHash: vi.fn().mockResolvedValue('h') };
        const record: RecordRef = { EntityID: entityID, RecordID: 'rec-1', Record: { Title: 'Nurse' } };
        const base = { RecordProcessID: recordProcessID, EntityID: entityID, Records: [record], Strategy: 'Checksum' as const, SkipUnchanged: true, Processor: mockProcessor, ContextUser: mockUser, Provider: provider };
        await WatermarkService.Instance.CheckBatchWatermarks(base);
        expect(mockProcessor.ComputeBasisHash.mock.calls[0][1]).toMatchObject({ RecordProcessID: recordProcessID, EntityID: entityID });
    });

    it('integrates with RecordSetProcessor: skips unchanged records without calling processor', async () => {
        const customHash = 'hash-match-123';
        const mockProcessor: IRecordProcessor = {
            ProcessRecord: vi.fn().mockResolvedValue({ Status: 'Succeeded', ResultPayload: { ok: true } } as RecordResult),
            ComputeBasisHash: vi
                .fn()
                .mockImplementation(async (r: RecordRef) => (r.RecordID === 'rec-skip' ? customHash : 'hash-new')),
        };

        (RunView as unknown as { mockResults: unknown[] }).mockResults = [
            {
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-skip',
                Hash: customHash,
                Save: vi.fn().mockResolvedValue(true),
            },
        ];

        const records: RecordRef[] = [
            { EntityID: entityID, RecordID: 'rec-skip', Record: { Name: 'Unchanged' } },
            { EntityID: entityID, RecordID: 'rec-run', Record: { Name: 'Changed' } },
        ];

        const source = new ArraySource(records, entityID);
        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: mockProcessor,
            Tracker: new NoOpTracker(),
            ContextUser: mockUser,
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            SkipUnchanged: true,
            WatermarkStrategy: 'Checksum',
        });

        expect(result.Status).toBe('Completed');
        expect(result.Processed).toBe(2);
        expect(result.Skipped).toBe(1);
        expect(result.Success).toBe(1);

        // ProcessRecord was called ONLY for rec-run, NEVER for rec-skip!
        expect(mockProcessor.ProcessRecord).toHaveBeenCalledTimes(1);
        expect(mockProcessor.ProcessRecord).toHaveBeenCalledWith(
            expect.objectContaining({ RecordID: 'rec-run' }),
            expect.anything()
        );
    });
});

describe('WatermarkService: a run that overwrites human values', () => {
    const user = new UserInfo();
    const recordProcessID = 'rp-out';
    const entityID = 'entity-out';
    const provider = new EntitiesOnlyProvider([]);
    const kept: RecordRef = { EntityID: entityID, RecordID: 'rec-kept', Record: { Title: 'Nurse' } };
    const other: RecordRef = { EntityID: entityID, RecordID: 'rec-other', Record: { Title: 'Surgeon' } };
    /** The stored watermarks: both records match their hash. */
    const watermarks = (): Array<{ RecordID: string; Hash: string; Save: () => Promise<boolean> }> => [
        { RecordID: 'rec-kept', Hash: 'hash-rec-kept', Save: vi.fn(async () => true) },
        { RecordID: 'rec-other', Hash: 'hash-rec-other', Save: vi.fn(async () => true) },
    ];

    /** A processor whose basis hash is `hash-<RecordID>`. */
    function hashingProcessor() {
        return {
            ProcessRecord: vi.fn(async (_r: RecordRef): Promise<RecordResult> => ({ Status: 'Succeeded' })),
            ComputeBasisHash: vi.fn(async (r: RecordRef) => `hash-${r.RecordID}`),
        };
    }

    /** Serves the stored watermarks to the service's watermark read (the mocked RunView). */
    function serve(rows: ReturnType<typeof watermarks>): void {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({ Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' });
    }

    beforeEach(() => serve(watermarks()));
    afterEach(() => vi.restoreAllMocks());

    it('processes every unchanged record, keeping each hash so its watermark is refreshed', async () => {
        const processor = hashingProcessor();
        const params = { RecordProcessID: recordProcessID, EntityID: entityID, Records: [kept, other], Strategy: 'Checksum' as const, SkipUnchanged: true, Processor: processor, ContextUser: user, Provider: provider };
        expect((await WatermarkService.Instance.CheckBatchWatermarks(params)).get('rec-kept')?.ShouldSkip).toBe(true);
        const decisions = await WatermarkService.Instance.CheckBatchWatermarks({ ...params, OverwriteHumanValues: true });
        expect(decisions.get('rec-kept')).toMatchObject({ ShouldSkip: false, BasisHash: 'hash-rec-kept' });
        expect(decisions.get('rec-other')).toMatchObject({ ShouldSkip: false, BasisHash: 'hash-rec-other' });
    });

    it('integrates with RecordSetProcessor: the unchanged record is processed and its watermark refreshed', async () => {
        const stored = watermarks();
        serve(stored);
        const processor = hashingProcessor();
        const result = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource([kept], entityID), Processor: processor, Tracker: new NoOpTracker(), ContextUser: user,
            RecordProcessID: recordProcessID, EntityID: entityID, SkipUnchanged: true, WatermarkStrategy: 'Checksum', OverwriteHumanValues: true,
        });
        expect(result.Skipped).toBe(0);
        expect(result.Success).toBe(1);
        expect(processor.ProcessRecord).toHaveBeenCalledTimes(1);
        expect(stored[0].Save).toHaveBeenCalledTimes(1);
        expect(stored[0].Hash).toBe('hash-rec-kept');
    });
});

describe('RecordSetProcessor: a real run that does not skip refreshes its watermarks', () => {
    const user = new UserInfo();
    const recordProcessID = 'rp-refresh';
    const entityID = 'entity-refresh';
    const matched: RecordRef = { EntityID: entityID, RecordID: 'rec-matched', Record: { Title: 'Nurse' } };
    const stale: RecordRef = { EntityID: entityID, RecordID: 'rec-stale', Record: { Title: 'Surgeon' } };
    const fresh: RecordRef = { EntityID: entityID, RecordID: 'rec-fresh', Record: { Title: 'Porter' } };
    const failing: RecordRef = { EntityID: entityID, RecordID: 'rec-failing', Record: { Title: 'Clerk' } };
    const records = [matched, stale, fresh, failing];

    /** A stored watermark row, as the service's batch read returns it. */
    type StoredWatermark = { RecordID: string; Hash: string };
    /** The watermark store both runs share: read by the mocked RunView, written by the spied UpdateWatermark. */
    let store: Map<string, StoredWatermark>;
    let reads: MockInstance<RunView['RunView']>;
    let writes: MockInstance<WatermarkService['UpdateWatermark']>;
    /** The record IDs the run handed to its processor, by either path. */
    let handed: string[];

    /** Succeeds every record but the failing one (one `ProcessBatch` call, or one `ProcessRecord` call per record). */
    function outcome(r: RecordRef): RecordResult {
        handed.push(r.RecordID);
        return r.RecordID === failing.RecordID ? { Status: 'Failed', ErrorMessage: 'model refused' } : { Status: 'Succeeded' };
    }
    function batchProcessor() {
        return {
            ProcessRecord: vi.fn(async (r: RecordRef): Promise<RecordResult> => outcome(r)),
            ProcessBatch: vi.fn(async (rs: RecordRef[]): Promise<Map<string, RecordResult>> => new Map(rs.map((r) => [r.RecordID, outcome(r)]))),
            ComputeBasisHash: vi.fn(async (r: RecordRef): Promise<string | undefined> => `hash-${r.RecordID}`),
        };
    }
    function recordProcessor() {
        return {
            ProcessRecord: vi.fn(async (r: RecordRef): Promise<RecordResult> => outcome(r)),
            ComputeBasisHash: vi.fn(async (r: RecordRef): Promise<string | undefined> => `hash-${r.RecordID}`),
        };
    }

    function run(processor: IRecordProcessor, extra: { skipUnchanged?: boolean; dryRun?: boolean; watermarkStrategy?: 'Checksum' | 'UpdatedAt' } = {}) {
        return RecordSetProcessor.Instance.Process({
            Source: new ArraySource(records, entityID), Processor: processor, Tracker: new NoOpTracker(), ContextUser: user,
            RecordProcessID: recordProcessID, EntityID: entityID, SkipUnchanged: extra.skipUnchanged === true, DryRun: extra.dryRun,
            WatermarkStrategy: extra.watermarkStrategy || 'Checksum',
        });
    }

    /** The record IDs whose watermark was written, with the hash each was written with. */
    function written(): Array<[string, string]> {
        return writes.mock.calls.map(([p]): [string, string] => [p.RecordID, p.BasisHash]);
    }

    beforeEach(() => {
        handed = [];
        store = new Map([
            ['rec-matched', { RecordID: 'rec-matched', Hash: 'hash-rec-matched' }],
            ['rec-stale', { RecordID: 'rec-stale', Hash: 'hash-from-the-previous-version' }],
        ]);
        reads = vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            const rows = [...store.values()].map((r) => ({ ...r }));
            return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
        });
        writes = vi.spyOn(WatermarkService.Instance, 'UpdateWatermark').mockImplementation(async (p) => {
            store.set(p.RecordID, { RecordID: p.RecordID, Hash: p.BasisHash });
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ['ProcessBatch', batchProcessor],
        ['ProcessRecord', recordProcessor],
    ])('writes the watermark of every succeeded record with its basis hash, through one batch read (%s)', async (_path, make) => {
        const processor = make();
        const result = await run(processor);
        expect(result.Skipped).toBe(0);
        expect(result.Success).toBe(3);
        expect(handed.sort()).toEqual(['rec-failing', 'rec-fresh', 'rec-matched', 'rec-stale']);
        expect(written().sort()).toEqual([
            ['rec-fresh', 'hash-rec-fresh'], ['rec-matched', 'hash-rec-matched'], ['rec-stale', 'hash-rec-stale'],
        ]);
        expect(reads).toHaveBeenCalledTimes(1);
        const stored = writes.mock.calls.find(([p]) => p.RecordID === 'rec-stale');
        expect(stored?.[0].ExistingWatermark).toMatchObject({ RecordID: 'rec-stale' });
    });

    it('still processes a record whose watermark matches: only a SkipUnchanged run decides to skip', async () => {
        await run(batchProcessor());
        expect(handed).toContain('rec-matched');
    });

    it('writes no watermark for a failed record', async () => {
        await run(batchProcessor());
        expect(written().map(([id]) => id)).not.toContain('rec-failing');
    });

    it('writes no watermark on a dry run, and computes no basis hash for it', async () => {
        const processor = batchProcessor();
        await run(processor, { dryRun: true });
        expect(writes).not.toHaveBeenCalled();
        expect(processor.ComputeBasisHash).not.toHaveBeenCalled();
        expect(reads).not.toHaveBeenCalled();
    });

    it('writes no watermark for a processor without a basis hash, not even a record-content one', async () => {
        const { ComputeBasisHash: _none, ...withoutHash } = batchProcessor();
        await run(withoutHash);
        expect(writes).not.toHaveBeenCalled();
        expect(reads).not.toHaveBeenCalled();
    });

    it('lets the following SkipUnchanged run skip every record it wrote', async () => {
        await run(batchProcessor());
        handed = [];
        const result = await run(batchProcessor(), { skipUnchanged: true });
        expect(result.Skipped).toBe(3);
        expect(handed).toEqual(['rec-failing']);
    });
});

describe('WatermarkService.UpdateWatermark — concurrent insert collision recovery', () => {
    const user = new UserInfo();
    const recordProcessID = 'rp-race';
    const entityID = 'entity-race';

    afterEach(() => vi.restoreAllMocks());

    it('recovers from UQ insert collision by re-querying and updating with the newer hash', async () => {
        // Shared backing table keyed by RecordProcessID|EntityID|RecordID enforcing uniqueness
        const dbRow: { exists: boolean; Hash: string; LastProcessedAt: Date | null } = {
            exists: false,
            Hash: '',
            LastProcessedAt: null,
        };

        let w1Queried!: () => void;
        let w2Queried!: () => void;
        const bothQueried = Promise.all([
            new Promise<void>((r) => { w1Queried = r; }),
            new Promise<void>((r) => { w2Queried = r; }),
        ]);
        let initialQueryCount = 0;

        let w1Inserted!: () => void;
        const w1InsertDone = new Promise<void>((r) => { w1Inserted = r; });

        const makeRowEntity = (isExisting: boolean, label: 'w1' | 'w2' | 'retry') => {
            const entity = {
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-1',
                Hash: isExisting ? dbRow.Hash : '',
                LastProcessedAt: isExisting ? dbRow.LastProcessedAt : null,
                LatestResult: { CompleteMessage: '' },
                NewRecord: vi.fn(),
                Save: vi.fn(async () => {
                    if (!isExisting) {
                        if (label === 'w2') {
                            await w1InsertDone;
                        }
                        if (dbRow.exists) {
                            entity.LatestResult = { CompleteMessage: 'Violation of UNIQUE KEY constraint UQ_RecordProcessWatermark_Record' };
                            return false;
                        }
                        dbRow.exists = true;
                        dbRow.Hash = entity.Hash;
                        dbRow.LastProcessedAt = entity.LastProcessedAt;
                        if (label === 'w1') {
                            w1Inserted();
                        }
                        return true;
                    }
                    dbRow.Hash = entity.Hash;
                    dbRow.LastProcessedAt = entity.LastProcessedAt;
                    return true;
                }),
            };
            return entity;
        };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            if (!dbRow.exists) {
                initialQueryCount++;
                if (initialQueryCount === 1) w1Queried();
                if (initialQueryCount === 2) w2Queried();
                await bothQueried;
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
            }
            return {
                Success: true,
                Results: [makeRowEntity(true, 'retry')],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
            };
        });

        let created = 0;
        const provider = {
            GetEntityObject: vi.fn(async () => {
                created++;
                return makeRowEntity(false, created === 1 ? 'w1' : 'w2');
            }),
        } as unknown as IMetadataProvider;

        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        await Promise.all([
            WatermarkService.Instance.UpdateWatermark({
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-1',
                BasisHash: 'hash-1',
                ContextUser: user,
                Provider: provider,
            }),
            WatermarkService.Instance.UpdateWatermark({
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-1',
                BasisHash: 'hash-2',
                ContextUser: user,
                Provider: provider,
            }),
        ]);

        expect(dbRow.exists).toBe(true);
        expect(dbRow.Hash).toBe('hash-2');
        expect(consoleError).not.toHaveBeenCalled();
    });

    it('recovers when a colliding new-record Save throws a unique-constraint error', async () => {
        const dbRow = { exists: false, Hash: 'hash-existing' };
        let retrySaved = false;

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            if (!dbRow.exists) {
                // Another writer inserts the row right after our initial lookup
                dbRow.exists = true;
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
            }
            const existing = {
                RecordProcessID: recordProcessID,
                EntityID: entityID,
                RecordID: 'rec-throw',
                Hash: dbRow.Hash,
                LastProcessedAt: null as Date | null,
                Save: vi.fn(async () => {
                    dbRow.Hash = existing.Hash;
                    retrySaved = true;
                    return true;
                }),
            };
            return { Success: true, Results: [existing], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
        });

        const provider = {
            GetEntityObject: vi.fn(async () => ({
                NewRecord: vi.fn(),
                Save: vi.fn(async () => {
                    throw new Error('duplicate key value violates unique constraint "UQ_RecordProcessWatermark_Record"');
                }),
            })),
        } as unknown as IMetadataProvider;

        await WatermarkService.Instance.UpdateWatermark({
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            RecordID: 'rec-throw',
            BasisHash: 'hash-newer',
            ContextUser: user,
            Provider: provider,
        });

        expect(retrySaved).toBe(true);
        expect(dbRow.Hash).toBe('hash-newer');
    });

    it('reads the colliding row from the database, not from the cache', async () => {
        const saved: string[] = [];
        const result = (rows: object[]) => ({ Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' });
        const existing = { Hash: 'hash-other', LastProcessedAt: null as Date | null, Save: async () => { saved.push(existing.Hash); return true; } };
        // The cache holds the empty result from before another process inserted the row
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => result(params.BypassCache ? [existing] : []));
        const provider = {
            GetEntityObject: async () => ({ NewRecord: vi.fn(), Save: async () => false, LatestResult: { CompleteMessage: 'UQ_RecordProcessWatermark_Record' } }),
        } as unknown as IMetadataProvider;

        await WatermarkService.Instance.UpdateWatermark({
            RecordProcessID: recordProcessID, EntityID: entityID, RecordID: 'rec-cached', BasisHash: 'hash-newer', ContextUser: user, Provider: provider,
        });
        expect(saved).toEqual(['hash-newer']);
    });

    it('deduplicates concurrent watermark writes for duplicate RecordIDs in the same batch', async () => {
        const updatedKeys: string[] = [];
        const uuidLower = '5a5a0001-0000-4000-8000-000000000099';
        const uuidUpper = '5A5A0001-0000-4000-8000-000000000099';

        vi.spyOn(WatermarkService.Instance, 'CheckBatchWatermarks').mockResolvedValue(
            new Map([
                [uuidLower, { ShouldSkip: false, BasisHash: 'hash-a' }],
                [uuidUpper, { ShouldSkip: false, BasisHash: 'hash-b' }],
            ]),
        );
        vi.spyOn(WatermarkService.Instance, 'UpdateWatermark').mockImplementation(async (p) => {
            updatedKeys.push(`${p.RecordID}:${p.BasisHash}`);
        });

        const processor: IRecordProcessor = {
            ProcessRecord: async () => ({ Status: 'Succeeded' }),
            ProcessBatch: async (records: RecordRef[]) =>
                new Map(records.map((r) => [r.DeliveryID ?? r.RecordID, { Status: 'Succeeded' as const }])),
        };

        await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(
                [
                    { EntityID: entityID, RecordID: uuidLower, DeliveryID: 'del-1' },
                    { EntityID: entityID, RecordID: uuidUpper, DeliveryID: 'del-2' },
                ],
                entityID,
            ),
            Processor: processor,
            Tracker: new NoOpTracker(),
            ContextUser: user,
            Provider: new EntitiesOnlyProvider([]),
            RecordProcessID: recordProcessID,
            EntityID: entityID,
            BatchSize: 10,
        });

        expect(updatedKeys).toHaveLength(1);
        expect(updatedKeys[0]).toBe(`${uuidUpper}:hash-b`);
    });
});
