import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJIntegrationEntity,
} from '@memberjunction/core-entities';
import type {
    ICompanyIntegrationEntityMap,
    ICompanyIntegrationFieldMap,
    ICompanyIntegrationSyncWatermark,
} from '../entity-types.js';
import type {
    BaseIntegrationConnector,
    FetchContext,
    FetchBatchResult,
} from '../BaseIntegrationConnector.js';
import type { ExternalRecord, WatermarkType } from '../types.js';
import { IntegrationEngine } from '../IntegrationEngine.js';

// ---------------------------------------------------------------------------
// §10 — watermark always advances; a failed RECORD is dead-lettered, never held.
//
// REVERSES the former "safe-floor-on-error" rule (audit bug #6). When an
// incremental pull has a CLEAN earlier batch followed by a LATER batch that
// errors a record, the persisted incremental watermark now ADVANCES to the max
// value seen (the errored batch's watermark) — it is NOT held back to the last
// clean batch. The errored record is dead-lettered: counted RecordsErrored and
// logged to result.Errors (queryable over GraphQL), and the sync moves on.
//
// Why the reversal: the old hold-back poison-pilled the stream when an EARLY
// record failed permanently — the whole window re-fetched + re-failed every run,
// the watermark frozen at the start, never advancing past 1 bad record even when
// the other 999,999 succeeded. Holding for a permanently-recurring error is pure
// waste. Transient save errors self-heal via the inline WithRetry in ApplyRecords;
// permanent ones are accepted, surfaced, and recovered by an operator full sync
// (fullSync ignores the watermark). The run still reports Status='Failed' on any
// errored record.
//
// Source under test (IntegrationEngine.ts):
//   - `currentWatermark = batch.NewWatermarkValue;` (max seen; no per-batch clamp)
//   - final selection: `const incrementalWatermark = currentWatermark;`
//   - dead-letter path in applyRecordsIndividually (count + log, no hold-back)
//
// This drives the REAL engine through its public RunSync() API. We hand the
// engine a PRE-EXISTING watermark row whose Save() captures whatever WatermarkValue
// the engine decides to persist — that captured value is the assertion subject.
// ---------------------------------------------------------------------------

// A valid ISO-timestamp watermark for batch 1 (the clean batch). Because the
// final-watermark selection holds the floor to lastCleanWatermark, THIS is the
// value that must survive when batch 2 errors.
const CLEAN_WATERMARK = '2024-06-15T10:00:00.000Z';
// Batch 2's watermark — the engine advances currentWatermark to this, but the
// safe floor must REFUSE to persist it because batch 2 errored a record.
const DIRTY_WATERMARK = '2024-06-15T11:00:00.000Z';
// The watermark the run starts from (a prior clean incremental). Valid timestamp
// so it passes ValidateWatermark and seeds the run as a normal incremental.
const PRIOR_WATERMARK = '2024-06-15T09:00:00.000Z';

let mockRunViewsFn: ReturnType<typeof vi.fn>;

/**
 * Default batched-read behaviour: fan a `RunViews` call out to the per-params `RunView` mock, so
 * the entity-aware routers each test installs answer batched legs too. A test that pins a specific
 * batched read with `mockResolvedValueOnce` still overrides this.
 */
const fanOutToRunView = async (params: Array<Record<string, unknown>>, contextUser?: unknown) =>
    Promise.all(params.map(p => mockRunViewFn(p, contextUser)));
let mockRunViewFn: ReturnType<typeof vi.fn>;
let mockEntityInstances: Map<string, ReturnType<typeof createMockEntity>>;

function createMockEntity(overrides: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...overrides };
    return {
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
        Delete: vi.fn().mockResolvedValue(true),
        InnerLoad: vi.fn().mockResolvedValue(true),
        Get: vi.fn((field: string) => data[field]),
        Set: vi.fn((field: string, value: unknown) => { data[field] = value; }),
        get ID() { return data['ID'] ?? 'generated-id'; },
        set ID(v: string) { data['ID'] = v; },
        get PrimaryKey() {
            return { KeyValuePairs: [{ FieldName: 'ID', Value: data['ID'] ?? 'generated-id' }] };
        },
        set CompanyIntegrationID(v: string) { data['CompanyIntegrationID'] = v; },
        set RunByUserID(v: string) { data['RunByUserID'] = v; },
        set StartedAt(v: Date) { data['StartedAt'] = v; },
        set EndedAt(v: Date | undefined) { data['EndedAt'] = v; },
        set Status(v: string) { data['Status'] = v; },
        set TotalRecords(v: number) { data['TotalRecords'] = v; },
        set ConfigData(v: string) { data['ConfigData'] = v; },
        set ErrorLog(v: string | undefined) { data['ErrorLog'] = v; },
        set CompanyIntegrationRunID(v: string) { data['CompanyIntegrationRunID'] = v; },
        set EntityID(v: string) { data['EntityID'] = v; },
        set RecordID(v: string) { data['RecordID'] = v; },
        set Action(v: string) { data['Action'] = v; },
        set IsSuccess(v: boolean) { data['IsSuccess'] = v; },
        set ExternalSystemRecordID(v: string) { data['ExternalSystemRecordID'] = v; },
        set EntityRecordID(v: string) { data['EntityRecordID'] = v; },
        _data: data,
    };
}

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    // Durable runs (PR 1): every sync claims/heartbeats/fences its run row through the
    // provider, so the mock provider must answer those statements.
    const { createOwnershipProviderSurface } = await vi.importActual<
        typeof import('./helpers/ownershipProviderSurface.js')
    >('./helpers/ownershipProviderSurface.js');
    return {
        ...actual,
        RunView: class MockRunView {
            RunViews(...args: unknown[]) { return mockRunViewsFn(...args); }
            RunView(...args: unknown[]) { return mockRunViewFn(...args); }
        },
        Metadata: (() => {
            class MockMetadata {
                static Provider: {
                    BeginTransaction: ReturnType<typeof vi.fn>;
                    CommitTransaction: ReturnType<typeof vi.fn>;
                    RollbackTransaction: ReturnType<typeof vi.fn>;
                    Entities: { Name: string; FirstPrimaryKey: { Name: string } }[];
                    EntityByName: (name: string) => { Name: string; FirstPrimaryKey: { Name: string } } | undefined;
                    GetEntityObject: (...args: unknown[]) => Promise<unknown>;
                } & ReturnType<typeof createOwnershipProviderSurface>;
                get Entities() {
                    return [{ Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' } }];
                }
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name);
                }
                async GetEntityObject(entityName: string) {
                    const entity = createMockEntity({ ID: `new-${entityName}-id` });
                    mockEntityInstances.set(entityName, entity);
                    return entity;
                }
            }
            MockMetadata.Provider = {
                ...createOwnershipProviderSurface(),
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                Entities: [{ Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' } }],
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name);
                },
                GetEntityObject(...args: unknown[]) {
                    return MockMetadata.prototype.GetEntityObject.apply(new MockMetadata(), args as [string]);
                },
            };
            return MockMetadata;
        })(),
        CompositeKey: class MockCompositeKey {
            KeyValuePairs: Array<{ FieldName: string; Value: string }> = [];
        },
    };
});

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/global')>('@memberjunction/global');
    return {
        ...actual,
        MJGlobal: {
            Instance: {
                ClassFactory: {
                    GetRegistration: vi.fn().mockReturnValue({}),
                    CreateInstance: vi.fn(),
                },
            },
        },
    };
});

const contextUser = { ID: 'user-1' } as UserInfo;

function createMockCompanyIntegration(): MJCompanyIntegrationEntity {
    return {
        Get: vi.fn((field: string) => {
            if (field === 'ID') return 'ci-1';
            if (field === 'Configuration') return '{}';
            return null;
        }),
        IntegrationID: 'int-1',
    } as unknown as MJCompanyIntegrationEntity;
}

/**
 * A multi-batch connector for an incremental (timestamp-watermark) pull:
 *   batch 1 — two clean records, NewWatermarkValue=CLEAN_WATERMARK, HasMore=true
 *   batch 2 — one poison + one good record, NewWatermarkValue=DIRTY_WATERMARK, HasMore=false
 * Non-keyset (StableOrderingKey === null) so the timestamp safe-floor path runs.
 */
function createTwoBatchConnector(): { connector: BaseIntegrationConnector; fetchCalls: () => number } {
    let fetchCallCount = 0;
    const batch1: ExternalRecord[] = [
        { ExternalID: 'ext-1', ObjectType: 'Contact', Fields: { Name: 'Contact 1' }, IsDeleted: false },
        { ExternalID: 'ext-2', ObjectType: 'Contact', Fields: { Name: 'Contact 2' }, IsDeleted: false },
    ];
    const batch2: ExternalRecord[] = [
        // 'Contact POISON' fails Save() below → this batch errors one record.
        { ExternalID: 'ext-3', ObjectType: 'Contact', Fields: { Name: 'Contact POISON' }, IsDeleted: false },
        { ExternalID: 'ext-4', ObjectType: 'Contact', Fields: { Name: 'Contact 4' }, IsDeleted: false },
    ];
    const connector = {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (_ctx: FetchContext): Promise<FetchBatchResult> => {
            fetchCallCount++;
            if (fetchCallCount === 1) {
                return { Records: batch1, HasMore: true, NewWatermarkValue: CLEAN_WATERMARK };
            }
            return { Records: batch2, HasMore: false, NewWatermarkValue: DIRTY_WATERMARK };
        }),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,   // non-keyset → timestamp watermark path
    } as unknown as BaseIntegrationConnector;
    return { connector, fetchCalls: () => fetchCallCount };
}

describe('IntegrationEngine — watermark advances on record error, failed record dead-lettered (§10)', () => {
    let orchestrator: IntegrationEngine;

    beforeEach(() => {
        orchestrator = new IntegrationEngine();
        mockEntityInstances = new Map();
        mockRunViewFn = vi.fn();
        mockRunViewsFn = vi.fn(fanOutToRunView);
        (IntegrationEngine as Record<string, unknown>)['activeSyncs'] = new Map();
    });

    it('advances the persisted watermark to max-seen and dead-letters the failed record when a later batch errors', async () => {
        const { connector, fetchCalls } = createTwoBatchConnector();

        const companyIntegration = createMockCompanyIntegration();
        const integration = {
            ID: 'int-1',
            Get: vi.fn((f: string) => f === 'ID' ? 'int-1' : null),
            Name: 'Test',
            ClassName: 'TestConnector',
        } as unknown as MJIntegrationEntity;

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [companyIntegration] },
            {
                Success: true,
                Results: [{
                    Get: vi.fn((f: string) => f === 'ID' ? 'em-1' : null),
                    CompanyIntegrationID: 'ci-1',
                    EntityID: 'entity-1',
                    ConflictResolution: 'SourceWins',
                    DeleteBehavior: 'SoftDelete',
                    Entity: 'Contacts',
                    ExternalObjectName: 'contacts',
                } as unknown as ICompanyIntegrationEntityMap],
            },
            { Success: true, Results: [integration] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        // The PRE-EXISTING Pull watermark row. The engine loads it at the start of the pull
        // (seeding the incremental from PRIOR_WATERMARK) and writes the FINAL watermark back into
        // it via WatermarkService.Update → UpdateExistingWatermark → Save(). We capture exactly
        // what value the engine chose to persist — that is the safe-floor decision under test.
        let persistedWatermark: string | null | undefined;
        const existingWatermark = {
            ID: 'wm-1',
            EntityMapID: 'em-1',
            Direction: 'Pull' as const,
            WatermarkType: 'Timestamp' as const,
            WatermarkValue: PRIOR_WATERMARK as string | null,
            LastSyncAt: new Date('2024-06-15T09:00:00.000Z'),
            RecordsSynced: 0,
            Get: vi.fn(),
            Save: vi.fn().mockImplementation(async function (this: { WatermarkValue: string | null }) {
                persistedWatermark = this.WatermarkValue;
                return true;
            }),
        } as unknown as ICompanyIntegrationSyncWatermark;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entityName = params['EntityName'] as string;
            if (entityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{
                        SourceFieldName: 'Name',
                        DestinationFieldName: 'Name',
                        TransformPipeline: null,
                        IsKeyField: false,
                        Status: 'Active',
                        Priority: 0,
                    } as unknown as ICompanyIntegrationFieldMap],
                };
            }
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                // Every Load() of the Pull watermark returns the same row reference so the
                // engine's in-place Update is observable via its Save().
                return { Success: true, Results: [existingWatermark] };
            }
            // Record-map / key-match lookups — no matches (all creates).
            return { Success: true, Results: [] };
        });

        // Fail ONLY the record whose mapped Name is 'Contact POISON' (batch 2). Keying on the
        // record's own value (not call order) makes the per-record re-apply fail the SAME record
        // both times, so exactly one record in batch 2 errors and the floor must not advance.
        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
            const entity = createMockEntity({});
            if (entityName === 'Contacts') {
                entity.Save = vi.fn().mockImplementation(async () =>
                    (entity._data['Name'] as string) !== 'Contact POISON');
            }
            return entity;
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });

            // Sanity: this is genuinely the multi-batch, error-bearing incremental path we intended to
            // drive (a full sync would always advance the watermark to "now" and never test the floor).
            expect(fetchCalls()).toBe(2);                 // both batches were fetched
            expect(result.RecordsProcessed).toBe(4);      // 2 clean + (1 poison + 1 good)
            expect(result.RecordsCreated).toBe(3);        // Contact 1, 2, 4
            expect(result.RecordsErrored).toBe(1);        // only Contact POISON
            // The failed record is DEAD-LETTERED — counted + logged (queryable over GraphQL), not silently lost.
            expect(result.Errors[0].ExternalID).toBe('ext-3');

            // §10 ASSERTION (the value actually written to the watermark row): the watermark ADVANCES to the
            // max value seen (DIRTY_WATERMARK, batch 2) even though batch 2 errored a record. The failed record
            // is dead-lettered, NOT held against the watermark — so a permanently-bad record can never freeze the
            // stream. Recovery for the dead-lettered record is an operator-triggered full sync. (REVERSES bug #6.)
            expect(persistedWatermark).toBe(DIRTY_WATERMARK);
            expect(persistedWatermark).not.toBe(CLEAN_WATERMARK);
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });

    it('advances the watermark to the latest batch when ALL batches are clean', async () => {
        // Same two-batch shape, but NO poison record — a fully-clean run also advances to max-seen.
        // Together with the errored-run test above (which ALSO advances under §10), this proves the
        // watermark tracks max-seen regardless of per-record outcome — never held back.
        const { connector } = createTwoBatchConnector();

        const companyIntegration = createMockCompanyIntegration();
        const integration = {
            ID: 'int-1',
            Get: vi.fn((f: string) => f === 'ID' ? 'int-1' : null),
            Name: 'Test',
            ClassName: 'TestConnector',
        } as unknown as MJIntegrationEntity;

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [companyIntegration] },
            {
                Success: true,
                Results: [{
                    Get: vi.fn((f: string) => f === 'ID' ? 'em-1' : null),
                    CompanyIntegrationID: 'ci-1',
                    EntityID: 'entity-1',
                    ConflictResolution: 'SourceWins',
                    DeleteBehavior: 'SoftDelete',
                    Entity: 'Contacts',
                    ExternalObjectName: 'contacts',
                } as unknown as ICompanyIntegrationEntityMap],
            },
            { Success: true, Results: [integration] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        let persistedWatermark: string | null | undefined;
        const existingWatermark = {
            ID: 'wm-1',
            EntityMapID: 'em-1',
            Direction: 'Pull' as const,
            WatermarkType: 'Timestamp' as const,
            WatermarkValue: PRIOR_WATERMARK as string | null,
            LastSyncAt: new Date('2024-06-15T09:00:00.000Z'),
            RecordsSynced: 0,
            Get: vi.fn(),
            Save: vi.fn().mockImplementation(async function (this: { WatermarkValue: string | null }) {
                persistedWatermark = this.WatermarkValue;
                return true;
            }),
        } as unknown as ICompanyIntegrationSyncWatermark;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entityName = params['EntityName'] as string;
            if (entityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{
                        SourceFieldName: 'Name',
                        DestinationFieldName: 'Name',
                        TransformPipeline: null,
                        IsKeyField: false,
                        Status: 'Active',
                        Priority: 0,
                    } as unknown as ICompanyIntegrationFieldMap],
                };
            }
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                return { Success: true, Results: [existingWatermark] };
            }
            return { Success: true, Results: [] };
        });

        // No poison: every Contacts Save succeeds → both batches are fully clean.
        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });

            expect(result.RecordsErrored).toBe(0);
            // With zero errors, the floor never engages and the watermark advances to the latest
            // batch's value (here that is DIRTY_WATERMARK — "dirty" only by name; this run is clean).
            // This control proves the bug-#6 assertion above isolates the safe-floor behavior and isn't
            // just always persisting the earlier watermark.
            expect(persistedWatermark).toBe(DIRTY_WATERMARK);
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });
});

// ---------------------------------------------------------------------------
// #3 — skip-and-continue on an offset-page fetch error.
//
// A PERSISTENT fetch failure on ONE page of an offset/page-paged object must NOT
// abandon the whole object. The engine steps past the failed page (advancing the
// offset) and keeps paging, while HOLDING the watermark so the skipped window is
// re-fetched on the next run (idempotent upsert + content-hash skip reconcile it).
// Pre-#3 the loop `break`ed on the first fetch error and never paged past it.
//
// Source under test (IntegrationEngine.ts, ProcessPullSync fetch-error catch):
//   - canSkipPage = currentOffset != null || currentPage != null
//   - on skip: fetchGapCount++, hadFetchGap=true, fetchCompletedCleanly=false,
//     advance the offset/page, `continue` (vs `break`)
//   - finalize: a non-clean exit matches no watermark-save branch → watermark held
// ---------------------------------------------------------------------------

/**
 * An offset-paged connector whose page at offset 2 ALWAYS fails (even across retries,
 * since the throw keys on the offset, not the call count):
 *   offset undefined — two clean records, NextOffset=2, HasMore=true
 *   offset 2         — throws (the gap)
 *   offset > 2       — empty, HasMore=false (the engine skipped past the gap → ends)
 * Non-keyset (StableOrderingKey === null) so the offset path runs.
 */
function createOffsetGapConnector(): {
    connector: BaseIntegrationConnector;
    offsetsSeen: () => Array<number | undefined>;
} {
    const offsets: Array<number | undefined> = [];
    const batch1: ExternalRecord[] = [
        { ExternalID: 'ext-1', ObjectType: 'Contact', Fields: { Name: 'Contact 1' }, IsDeleted: false },
        { ExternalID: 'ext-2', ObjectType: 'Contact', Fields: { Name: 'Contact 2' }, IsDeleted: false },
    ];
    const connector = {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (ctx: FetchContext): Promise<FetchBatchResult> => {
            offsets.push(ctx.CurrentOffset);
            if (ctx.CurrentOffset == null) {
                return { Records: batch1, HasMore: true, NextOffset: 2, NewWatermarkValue: CLEAN_WATERMARK };
            }
            if (ctx.CurrentOffset === 2) {
                throw new Error('simulated transient page fetch failure at offset 2');
            }
            return { Records: [], HasMore: false };   // paged past the skipped page → end cleanly
        }),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,
    } as unknown as BaseIntegrationConnector;
    return { connector, offsetsSeen: () => offsets };
}

describe('IntegrationEngine — skip-and-continue on an offset-page fetch error (#3 resilience)', () => {
    let orchestrator: IntegrationEngine;

    beforeEach(() => {
        orchestrator = new IntegrationEngine();
        mockEntityInstances = new Map();
        mockRunViewFn = vi.fn();
        mockRunViewsFn = vi.fn(fanOutToRunView);
        (IntegrationEngine as Record<string, unknown>)['activeSyncs'] = new Map();
    });

    it('steps past a persistently-failing page and continues, holding the watermark so the gap re-fetches next run', async () => {
        const { connector, offsetsSeen } = createOffsetGapConnector();
        const companyIntegration = createMockCompanyIntegration();
        const integration = {
            ID: 'int-1',
            Get: vi.fn((f: string) => f === 'ID' ? 'int-1' : null),
            Name: 'Test',
            ClassName: 'TestConnector',
        } as unknown as MJIntegrationEntity;

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [companyIntegration] },
            {
                Success: true,
                Results: [{
                    Get: vi.fn((f: string) => f === 'ID' ? 'em-1' : null),
                    CompanyIntegrationID: 'ci-1',
                    EntityID: 'entity-1',
                    ConflictResolution: 'SourceWins',
                    DeleteBehavior: 'SoftDelete',
                    Entity: 'Contacts',
                    ExternalObjectName: 'contacts',
                } as unknown as ICompanyIntegrationEntityMap],
            },
            { Success: true, Results: [integration] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        let persistedWatermark: string | null | undefined;
        const existingWatermark = {
            ID: 'wm-1',
            EntityMapID: 'em-1',
            Direction: 'Pull' as const,
            WatermarkType: 'Timestamp' as const,
            WatermarkValue: PRIOR_WATERMARK as string | null,
            LastSyncAt: new Date('2024-06-15T09:00:00.000Z'),
            RecordsSynced: 0,
            Get: vi.fn(),
            Save: vi.fn().mockImplementation(async function (this: { WatermarkValue: string | null }) {
                persistedWatermark = this.WatermarkValue;
                return true;
            }),
        } as unknown as ICompanyIntegrationSyncWatermark;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entityName = params['EntityName'] as string;
            if (entityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{
                        SourceFieldName: 'Name',
                        DestinationFieldName: 'Name',
                        TransformPipeline: null,
                        IsKeyField: false,
                        Status: 'Active',
                        Priority: 0,
                    } as unknown as ICompanyIntegrationFieldMap],
                };
            }
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                return { Success: true, Results: [existingWatermark] };
            }
            return { Success: true, Results: [] };
        });

        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });

            // PROGRESS: the reachable first page was written — skip-and-continue makes forward progress
            // instead of abandoning the whole object on one bad page.
            expect(result.RecordsCreated).toBe(2);
            // A fetch failure is NOT a record error — it must not inflate RecordsErrored.
            expect(result.RecordsErrored).toBe(0);

            // THE SKIP SIGNAL: after the page at offset 2 failed, the engine advanced the offset and
            // CALLED FETCH AGAIN at a higher offset. Pre-#3 it broke out and never paged past the gap;
            // a call with CurrentOffset > 2 proves it stepped over the failure and kept going.
            expect(offsetsSeen().some(o => o != null && o > 2)).toBe(true);

            // WATERMARK HELD: the incomplete set must NOT advance the persisted watermark to the fetched
            // page's value — it stays at/below the run-start value so the skipped window re-fetches next run.
            expect(persistedWatermark).not.toBe(CLEAN_WATERMARK);
            expect(persistedWatermark).not.toBe(DIRTY_WATERMARK);
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });
});

// ---------------------------------------------------------------------------
// §8a — mid-run watermark DURABILITY FLOOR (the watermark twin of the keyset
// checkpoint). Before it, a watermark-based connector had no durable position
// at all until the run ended: a SIGKILL / OOM / container recycle mid-object
// threw away hours of applied batches, and the next run re-fetched the whole
// window from the last completed run's watermark. The floor persists the max
// watermark seen at the 25-batch checkpoint cadence — and is RETRACTED the
// moment a page-skip gap appears, because a skipped page can hold records
// BEHIND the max watermark seen (fetch order is not watermark order on every
// source), i.e. a hole behind the floor.
//
// Source under test (IntegrationEngine.ts):
//   - checkpoint block: `watermarkService.Update(entityMapID, floor, ...)` at
//     batchCount % 25 === 0, gated !isKeysetConnector && !partitionReconcile &&
//     !hadFetchGap
//   - gap site: `watermarkService.RestoreValue(entityMapID, preRunWatermarkValue, ...)`
//     when a floor was already written
// ---------------------------------------------------------------------------

/** WM for the n-th batch: strictly increasing, valid ISO timestamps. */
const wmAt = (n: number) => `2024-06-15T10:${String(n).padStart(2, '0')}:00.000Z`;

/**
 * A 30-batch offset-paged connector, one clean record per batch, each batch advancing the
 * watermark to wmAt(batchNumber). Non-keyset so the timestamp-watermark path runs.
 */
function createThirtyBatchConnector(): BaseIntegrationConnector {
    let call = 0;
    return {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (): Promise<FetchBatchResult> => {
            call++;
            return {
                Records: [{ ExternalID: `ext-${call}`, ObjectType: 'Contact', Fields: { Name: `Contact ${call}` }, IsDeleted: false }],
                HasMore: call < 30,
                NextOffset: call,
                NewWatermarkValue: wmAt(call),
            };
        }),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,
    } as unknown as BaseIntegrationConnector;
}

/**
 * 25 clean batches (so the checkpoint floor fires once), then the page at offset 25 fails
 * persistently (the gap); any later offset ends cleanly-empty so the run finishes fast.
 */
function createFloorThenGapConnector(watermarkType?: WatermarkType): BaseIntegrationConnector {
    let call = 0;
    return {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (ctx: FetchContext): Promise<FetchBatchResult> => {
            const offset = (ctx.CurrentOffset as number | undefined) ?? 0;
            if (offset > 25) return { Records: [], HasMore: false };
            if (offset === 25) throw new Error('simulated persistent page fetch failure at offset 25');
            call++;
            return {
                Records: [{ ExternalID: `ext-${call}`, ObjectType: 'Contact', Fields: { Name: `Contact ${call}` }, IsDeleted: false }],
                HasMore: true,
                NextOffset: call === 25 ? 25 : call,
                NewWatermarkValue: wmAt(call),
                ...(watermarkType ? { NewWatermarkType: watermarkType } : {}),
            };
        }),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,
    } as unknown as BaseIntegrationConnector;
}

describe('IntegrationEngine — mid-run watermark durability floor (§8a)', () => {
    let orchestrator: IntegrationEngine;

    beforeEach(() => {
        orchestrator = new IntegrationEngine();
        mockEntityInstances = new Map();
        mockRunViewFn = vi.fn();
        mockRunViewsFn = vi.fn(fanOutToRunView);
        (IntegrationEngine as Record<string, unknown>)['activeSyncs'] = new Map();
    });

    /** Shared wiring: run-config reads, a captured watermark row, all-create record path. */
    function wireRun(connector: BaseIntegrationConnector) {
        const companyIntegration = createMockCompanyIntegration();
        const integration = {
            ID: 'int-1',
            Get: vi.fn((f: string) => f === 'ID' ? 'int-1' : null),
            Name: 'Test',
            ClassName: 'TestConnector',
        } as unknown as MJIntegrationEntity;

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [companyIntegration] },
            {
                Success: true,
                Results: [{
                    Get: vi.fn((f: string) => f === 'ID' ? 'em-1' : null),
                    CompanyIntegrationID: 'ci-1',
                    EntityID: 'entity-1',
                    ConflictResolution: 'SourceWins',
                    DeleteBehavior: 'SoftDelete',
                    Entity: 'Contacts',
                    ExternalObjectName: 'contacts',
                } as unknown as ICompanyIntegrationEntityMap],
            },
            { Success: true, Results: [integration] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        // EVERY value this run persists to the watermark row, in order. UpdateProgress saves
        // interleave (they re-save the row without changing the value), so assertions read the
        // sequence, not a single final capture.
        const persistedValues: Array<string | null> = [];
        const existingWatermark = {
            ID: 'wm-1',
            EntityMapID: 'em-1',
            Direction: 'Pull' as const,
            WatermarkType: 'Timestamp' as const,
            WatermarkValue: PRIOR_WATERMARK as string | null,
            LastSyncAt: new Date('2024-06-15T09:00:00.000Z'),
            RecordsSynced: 0,
            Get: vi.fn(),
            Save: vi.fn().mockImplementation(async function (this: { WatermarkValue: string | null }) {
                persistedValues.push(this.WatermarkValue);
                return true;
            }),
        } as unknown as ICompanyIntegrationSyncWatermark;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entityName = params['EntityName'] as string;
            if (entityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{
                        SourceFieldName: 'Name',
                        DestinationFieldName: 'Name',
                        TransformPipeline: null,
                        IsKeyField: false,
                        Status: 'Active',
                        Priority: 0,
                    } as unknown as ICompanyIntegrationFieldMap],
                };
            }
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                return { Success: true, Results: [existingWatermark] };
            }
            return { Success: true, Results: [] };
        });

        return { persistedValues, existingWatermark };
    }

    it('persists the max watermark seen at the 25-batch checkpoint, then the final value at the end', async () => {
        const connector = createThirtyBatchConnector();
        const { persistedValues } = wireRun(connector);

        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(result.RecordsCreated).toBe(30);

            // THE FLOOR: batch 25's watermark was durably written MID-RUN. Only the §8a checkpoint
            // writes this value — the final save below writes wmAt(30) — so its presence proves a
            // SIGKILL after batch 25 would resume from here, not from the last completed run.
            expect(persistedValues).toContain(wmAt(25));
            // Cadence, not per-batch: no other batch's watermark was floored.
            for (const n of [1, 5, 24, 26, 29]) expect(persistedValues).not.toContain(wmAt(n));
            // The run's final save still lands last, exactly as before the floor existed.
            expect(persistedValues[persistedValues.length - 1]).toBe(wmAt(30));
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });

    it('retracts the floor to the pre-run value when a page-skip gap appears after it', async () => {
        const connector = createFloorThenGapConnector();
        const { persistedValues, existingWatermark } = wireRun(connector);

        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(result.RecordsCreated).toBe(25);

            // The floor WAS written at batch 25 — this is the value a gap makes unsafe.
            expect(persistedValues).toContain(wmAt(25));
            // THE RETRACTION: the gap put the row back to the pre-run value, and nothing wrote a
            // watermark after it (the post-loop save is gated on !hadFetchGap). A crash after the
            // gap resumes from PRIOR_WATERMARK and re-covers the skipped window.
            expect(persistedValues[persistedValues.length - 1]).toBe(PRIOR_WATERMARK);
            expect((existingWatermark as unknown as { WatermarkValue: string | null }).WatermarkValue).toBe(PRIOR_WATERMARK);
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });

    it('restores the pre-run watermark TYPE as well as the value when it retracts a floor', async () => {
        // The floor is saved with the type the batches declared; the retraction must undo both,
        // or the restored timestamp is read back next run under ChangeToken rules.
        const connector = createFloorThenGapConnector('ChangeToken');
        const { persistedValues, existingWatermark } = wireRun(connector);

        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });

            expect(persistedValues).toContain(wmAt(25));
            const row = existingWatermark as unknown as { WatermarkValue: string | null; WatermarkType: WatermarkType };
            expect(row.WatermarkValue).toBe(PRIOR_WATERMARK);
            expect(row.WatermarkType).toBe('Timestamp');
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });
});

/**
 * A connector whose object this account cannot serve: FetchChanges raises the duck-typed
 * OBJECT_UNAVAILABLE signal (a connector may set the code without importing the class).
 */
function createUnavailableObjectConnector(): { connector: BaseIntegrationConnector; fetchCalls: () => number } {
    let fetchCallCount = 0;
    const connector = {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (_ctx: FetchContext): Promise<FetchBatchResult> => {
            fetchCallCount++;
            const err = new Error("Record 'contacts' was not found") as Error & { code: string };
            err.code = 'OBJECT_UNAVAILABLE';
            throw err;
        }),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,   // non-keyset → timestamp watermark path
    } as unknown as BaseIntegrationConnector;
    return { connector, fetchCalls: () => fetchCallCount };
}

describe('IntegrationEngine — an object the account cannot serve leaves no trace', () => {
    let orchestrator: IntegrationEngine;

    beforeEach(() => {
        orchestrator = new IntegrationEngine();
        mockEntityInstances = new Map();
        mockRunViewFn = vi.fn();
        mockRunViewsFn = vi.fn(fanOutToRunView);
        (IntegrationEngine as Record<string, unknown>)['activeSyncs'] = new Map();
    });

    /** Same wiring as the floor suite: run-config reads plus a captured watermark row. */
    function wireUnavailableRun() {
        const companyIntegration = createMockCompanyIntegration();
        const integration = {
            ID: 'int-1',
            Get: vi.fn((f: string) => f === 'ID' ? 'int-1' : null),
            Name: 'Test',
            ClassName: 'TestConnector',
        } as unknown as MJIntegrationEntity;

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [companyIntegration] },
            {
                Success: true,
                Results: [{
                    Get: vi.fn((f: string) => f === 'ID' ? 'em-1' : null),
                    CompanyIntegrationID: 'ci-1',
                    EntityID: 'entity-1',
                    ConflictResolution: 'SourceWins',
                    DeleteBehavior: 'SoftDelete',
                    Entity: 'Contacts',
                    ExternalObjectName: 'contacts',
                } as unknown as ICompanyIntegrationEntityMap],
            },
            { Success: true, Results: [integration] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        const persistedValues: Array<string | null> = [];
        const existingWatermark = {
            ID: 'wm-1',
            EntityMapID: 'em-1',
            Direction: 'Pull' as const,
            WatermarkType: 'Timestamp' as const,
            WatermarkValue: PRIOR_WATERMARK as string | null,
            LastSyncAt: new Date('2024-06-15T09:00:00.000Z'),
            RecordsSynced: 0,
            Get: vi.fn(),
            Save: vi.fn().mockImplementation(async function (this: { WatermarkValue: string | null }) {
                persistedValues.push(this.WatermarkValue);
                return true;
            }),
        } as unknown as ICompanyIntegrationSyncWatermark;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entityName = params['EntityName'] as string;
            if (entityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{
                        SourceFieldName: 'Name', DestinationFieldName: 'Name', TransformPipeline: null,
                        IsKeyField: false, Status: 'Active', Priority: 0,
                    } as unknown as ICompanyIntegrationFieldMap],
                };
            }
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                return { Success: true, Results: [existingWatermark] };
            }
            return { Success: true, Results: [] };
        });

        return { persistedValues, existingWatermark };
    }

    async function runUnavailable(fullSync: boolean) {
        const { connector, fetchCalls } = createUnavailableObjectConnector();
        const wired = wireUnavailableRun();
        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: fullSync });
            return { result, fetchCalls, ...wired };
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    }

    it('never advances the watermark past the value it had before the run', async () => {
        // THE BUG: the unavailable branch broke out of the fetch loop leaving fetchCompletedCleanly
        // true, so control fell into the clean-fetch branch and minted a wall-clock Timestamp for an
        // object that returned ZERO records. When the account later enables the object, the next
        // incremental filters `modified > <that stamp>` and permanently misses every pre-existing
        // record — destroying the self-healing this path exists to provide.
        const { persistedValues, existingWatermark, fetchCalls } = await runUnavailable(false);
        // Prove the run REACHED the connector first. Without this the assertions below are vacuous
        // ("every element of an empty array") and pass even when the run never ran — which is
        // precisely how the duplicate-record defect survived its own test suite.
        expect(fetchCalls()).toBe(1);
        expect((existingWatermark as unknown as { WatermarkValue: string | null }).WatermarkValue).toBe(PRIOR_WATERMARK);
        for (const v of persistedValues) expect(v).toBe(PRIOR_WATERMARK);
    });

    it('does not mint a watermark on a FULL sync either', async () => {
        // The full-sync arm is the one that advances to wall-clock "now", so it is the worse half
        // of the same defect: it would stamp the moment of the failed fetch.
        const { persistedValues, existingWatermark, fetchCalls } = await runUnavailable(true);
        expect(fetchCalls()).toBe(1);
        expect((existingWatermark as unknown as { WatermarkValue: string | null }).WatermarkValue).toBe(PRIOR_WATERMARK);
        for (const v of persistedValues) expect(v).toBe(PRIOR_WATERMARK);
    });

    it('still ends the map successfully — one warning, no retry ladder, no fetch storm', async () => {
        // Withholding the watermark must not turn a quiet skip back into a failure. The whole point
        // of the classification is that the map ends cleanly and asks again next run.
        const { connector, fetchCalls } = createUnavailableObjectConnector();
        wireUnavailableRun();
        const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
        const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
        MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async () => createMockEntity({}));
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const resolveOrig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const result = await orchestrator.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(result.RecordsErrored).toBe(0);
            expect(result.RecordsCreated).toBe(0);
            expect(fetchCalls()).toBe(1);   // asked once, did not climb a retry ladder
        } finally {
            ConnectorFactory.Resolve = resolveOrig;
            MockMetadataClass.prototype.GetEntityObject = origGetEntity;
        }
    });
});
