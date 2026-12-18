import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJCompanyIntegrationRunEntity,
    MJIntegrationEntity,
} from '@memberjunction/core-entities';
import type {
    BaseIntegrationConnector,
    FetchContext,
    FetchBatchResult,
} from '../BaseIntegrationConnector.js';
import type { ExternalRecord, SyncProgress, SyncProgressSnapshot } from '../types.js';
import { IntegrationEngine } from '../IntegrationEngine.js';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';

let mockRunViewFn: ReturnType<typeof vi.fn>;
let mockRunViewsFn: ReturnType<typeof vi.fn>;
let savedRuns: Array<Record<string, unknown>>;

function createMockEntity(overrides: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...overrides };
    const entity = {
        NewRecord: vi.fn(),
        Save: vi.fn(async () => {
            if (data['_entityName'] === 'MJ: Company Integration Runs') {
                savedRuns.push({ ...data });
            }
            return true;
        }),
        Delete: vi.fn().mockResolvedValue(true),
        Load: vi.fn().mockResolvedValue(true),
        InnerLoad: vi.fn().mockResolvedValue(true),
        Get: vi.fn((field: string) => data[field]),
        GetAll: vi.fn(() => ({ ID: data['ID'] ?? 'rec-1', Name: 'Pushed Value', ...data })),
        Set: vi.fn((field: string, value: unknown) => { data[field] = value; }),
        get ID() { return String(data['ID'] ?? 'run-1'); },
        set ID(v: string) { data['ID'] = v; },
        get PrimaryKey() {
            return { KeyValuePairs: [{ FieldName: 'ID', Value: data['ID'] ?? 'run-1' }] };
        },
        get CompanyIntegrationID() { return String(data['CompanyIntegrationID'] ?? 'ci-1'); },
        set CompanyIntegrationID(v: string) { data['CompanyIntegrationID'] = v; },
        set RunByUserID(v: string) { data['RunByUserID'] = v; },
        get StartedAt() { return (data['StartedAt'] as Date | null) ?? null; },
        set StartedAt(v: Date | null) { data['StartedAt'] = v; },
        get EndedAt() { return (data['EndedAt'] as Date | null) ?? null; },
        set EndedAt(v: Date | null) { data['EndedAt'] = v; },
        get Status() { return String(data['Status'] ?? 'In Progress'); },
        set Status(v: string) { data['Status'] = v; },
        get TotalRecords() { return Number(data['TotalRecords'] ?? 0); },
        set TotalRecords(v: number) { data['TotalRecords'] = v; },
        get ConfigData() { return (data['ConfigData'] as string | null) ?? null; },
        set ConfigData(v: string | null) { data['ConfigData'] = v; },
        get ErrorLog() { return (data['ErrorLog'] as string | null) ?? null; },
        set ErrorLog(v: string | null) { data['ErrorLog'] = v; },
        get ProgressJSON() { return (data['ProgressJSON'] as string | null) ?? null; },
        set ProgressJSON(v: string | null) { data['ProgressJSON'] = v; },
        get AnalyticsJSON() { return (data['AnalyticsJSON'] as string | null) ?? null; },
        set AnalyticsJSON(v: string | null) { data['AnalyticsJSON'] = v; },
        set OwnerToken(v: string | null) { data['OwnerToken'] = v; },
        set LeaseExpiresAt(v: Date | null) { data['LeaseExpiresAt'] = v; },
        set HeartbeatAt(v: Date | null) { data['HeartbeatAt'] = v; },
        set FenceToken(v: number) { data['FenceToken'] = v; },
        set CompanyIntegrationRunID(v: string) { data['CompanyIntegrationRunID'] = v; },
        set EntityID(v: string) { data['EntityID'] = v; },
        set RecordID(v: string) { data['RecordID'] = v; },
        set Action(v: string) { data['Action'] = v; },
        set IsSuccess(v: boolean) { data['IsSuccess'] = v; },
        set ExternalSystemRecordID(v: string) { data['ExternalSystemRecordID'] = v; },
        set EntityRecordID(v: string) { data['EntityRecordID'] = v; },
        get EntityInfo() {
            return { Name: 'MJ: Company Integration Runs', SchemaName: '__mj', BaseTable: 'CompanyIntegrationRun', PrimaryKeys: [{ Name: 'ID' }], FirstPrimaryKey: { Name: 'ID' } };
        },
        _data: data,
    };
    return entity;
}

const fanOutToRunView = async (params: Array<Record<string, unknown>>, contextUser?: unknown) =>
    Promise.all(params.map(p => mockRunViewFn(p, contextUser)));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    const { createOwnershipProviderSurface } = await vi.importActual<
        typeof import('./helpers/ownershipProviderSurface.js')
    >('./helpers/ownershipProviderSurface.js');
    return {
        ...actual,
        RunView: class MockRunView {
            RunView(...args: unknown[]) { return mockRunViewFn(...args); }
            RunViews(...args: unknown[]) { return mockRunViewsFn(...args); }
        },
        Metadata: (() => {
            class MockMetadata {
                static Provider: {
                    BeginTransaction: ReturnType<typeof vi.fn>;
                    CommitTransaction: ReturnType<typeof vi.fn>;
                    RollbackTransaction: ReturnType<typeof vi.fn>;
                    Entities: { Name: string; FirstPrimaryKey: { Name: string } }[];
                    EntityByName: (name: string) => { Name: string; FirstPrimaryKey: { Name: string } } | undefined;
                    GetEntityObject: (entityName: string) => Promise<unknown>;
                } & ReturnType<typeof createOwnershipProviderSurface>;
                get Entities() {
                    return [
                        { Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] },
                        { Name: 'Accounts', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] },
                        { Name: 'Deals', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] },
                    ];
                }
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name) ?? { Name: name, FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] };
                }
                async GetEntityObject(entityName: string) {
                    return createMockEntity({ ID: `id-${entityName}-${Math.random().toString(36).slice(2, 7)}`, _entityName: entityName });
                }
            }
            MockMetadata.Provider = {
                ...createOwnershipProviderSurface(),
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                Entities: [
                    { Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] },
                    { Name: 'Accounts', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] },
                    { Name: 'Deals', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] },
                ],
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name) ?? { Name: name, FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: [{ Name: 'ID', IsVirtual: false }, { Name: 'Name', IsVirtual: false }] };
                },
                GetEntityObject: (...args: unknown[]) =>
                    (MockMetadata.prototype.GetEntityObject as (...a: unknown[]) => Promise<unknown>).apply(
                        MockMetadata.prototype,
                        args
                    ),
            };
            return MockMetadata;
        })(),
    };
});

function createUser(): UserInfo {
    return { ID: 'user-1', Name: 'Tester', Email: 'test@example.com' } as unknown as UserInfo;
}

function makeRecords(prefix: string, count: number): ExternalRecord[] {
    return Array.from({ length: count }, (_, i) => ({
        ExternalID: `${prefix}-${i + 1}`,
        ObjectType: prefix,
        Fields: { Name: `${prefix} ${i + 1}` },
        ModifiedAt: new Date('2026-06-01T00:00:00Z'),
    }));
}

function makeMap(id: string, externalName: string, entityName: string, overrides: Record<string, unknown> = {}) {
    return {
        ID: id,
        Get: vi.fn((f: string) => (f === 'ID' ? id : overrides[f] ?? null)),
        CompanyIntegrationID: 'ci-1',
        EntityID: `entity-${id}`,
        ExternalObjectName: externalName,
        Entity: entityName,
        SyncDirection: (overrides['SyncDirection'] as string) ?? 'Pull',
        SyncEnabled: true,
        Status: 'Active',
        ConflictResolution: 'SourceWins',
        DeleteBehavior: 'SoftDelete',
        Priority: (overrides['Priority'] as number) ?? 1,
        Configuration: (overrides['Configuration'] as string | null) ?? null,
    };
}

function makeCompanyIntegration(configObj: Record<string, unknown> = {}): MJCompanyIntegrationEntity {
    return {
        ID: 'ci-1',
        CompanyID: 'co-1',
        IntegrationID: 'int-1',
        IsActive: true,
        Integration: 'TestApp',
        Configuration: JSON.stringify(configObj),
        Get: vi.fn((f: string) => (f === 'ID' ? 'ci-1' : null)),
        Save: vi.fn().mockResolvedValue(true),
    } as unknown as MJCompanyIntegrationEntity;
}

function makeIntegration(): MJIntegrationEntity {
    return {
        ID: 'int-1',
        Name: 'TestApp',
        ClassName: 'TestConnector',
        Get: vi.fn((f: string) => (f === 'ID' ? 'int-1' : null)),
    } as unknown as MJIntegrationEntity;
}

function makeConnector(fetchFn: (ctx: FetchContext) => Promise<FetchBatchResult>, overrides: Record<string, unknown> = {}): BaseIntegrationConnector {
    return {
        SupportsCreate: true,
        SupportsUpdate: true,
        SupportsDelete: true,
        SupportsListing: false,
        SupportsGet: false,
        SupportsSearch: false,
        MonotonicWatermark: false,
        StableOrderingKey: vi.fn().mockReturnValue(null),
        ExtractRetryAfterMs: vi.fn().mockReturnValue(undefined),
        PostProcessRecord: vi.fn((r: ExternalRecord) => r),
        TestConnection: vi.fn().mockResolvedValue({ Success: true, Message: 'OK' }),
        DiscoverObjects: vi.fn().mockResolvedValue([]),
        DiscoverFields: vi.fn().mockResolvedValue([]),
        FetchChanges: vi.fn(fetchFn),
        CreateRecord: vi.fn().mockResolvedValue({ Success: true, ExternalID: 'ext-new' }),
        UpdateRecord: vi.fn().mockResolvedValue({ Success: true, ExternalID: 'ext-upd' }),
        DeleteRecord: vi.fn().mockResolvedValue({ Success: true }),
        ...overrides,
    } as unknown as BaseIntegrationConnector;
}

describe('IntegrationEngine live progress reporting (P1–P5 & A1–A10)', () => {
    let engine: IntegrationEngine;
    const user = createUser();

    beforeEach(() => {
        vi.clearAllMocks();
        savedRuns = [];
        mockRunViewFn = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        mockRunViewsFn = vi.fn().mockImplementation(fanOutToRunView);
        engine = new IntegrationEngine();
        vi.spyOn(IntegrationEngineBase.Instance, 'RefreshCatalog').mockResolvedValue(undefined);
        vi.spyOn(IntegrationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'GetIntegrationObjectsByIntegrationID').mockReturnValue([]);
    });

    it('P1 + P5 + A10a + A3: updates created counts mid-batch, populates CurrentEntity at map start, and preserves ProgressJSON on finalizeRun', async () => {
        const maps = [makeMap('em-1', 'contacts', 'Contacts')];
        let snapOnBatch1Fetch: SyncProgressSnapshot | undefined;
        let snapOnBatch2Fetch: SyncProgressSnapshot | undefined;
        let call = 0;

        const connector = makeConnector(async () => {
            call++;
            if (call === 1) {
                snapOnBatch1Fetch = structuredClone(
                    await IntegrationEngine.GetSyncProgressAsync('ci-1', user)
                );
                return { Records: makeRecords('c', 2), HasMore: true, NextPage: 2, SourceTotalRecords: 4 };
            }
            snapOnBatch2Fetch = structuredClone(
                await IntegrationEngine.GetSyncProgressAsync('ci-1', user)
            );
            return { Records: makeRecords('c2', 2), HasMore: false, SourceTotalRecords: 4 };
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const res = await engine.RunSync('ci-1', user, 'Manual');
            expect(res.Success).toBe(true);
            expect(res.RecordsCreated).toBe(4);
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        // A10a + P5: CurrentEntity must already be populated before batch 1 even finishes
        expect(snapOnBatch1Fetch?.CurrentEntity).toBe('contacts');
        expect(snapOnBatch1Fetch?.EntityMapsTotal).toBe(1);
        expect(snapOnBatch1Fetch?.EntityMapsCompleted).toBe(0);

        // P1: Mid-run (before batch 2 finishes), batch 1's 2 created records must be live
        expect(snapOnBatch2Fetch?.RecordsCreated).toBe(2);
        expect(snapOnBatch2Fetch?.RecordsProcessed).toBe(2);
        expect(snapOnBatch2Fetch?.EntityMapsCompleted).toBe(0);
        expect(snapOnBatch2Fetch?.CurrentEntity).toBe('contacts');

        // A3: Final run.Save() must preserve ProgressJSON instead of clobbering it to null
        const finalRunSave = savedRuns[savedRuns.length - 1];
        expect(finalRunSave?.['ProgressJSON']).toBeTruthy();
        const finalSnap = JSON.parse(String(finalRunSave?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(finalSnap.EntityMapsCompleted).toBe(1);
        expect(finalSnap.RecordsCreated).toBe(4);
        expect(finalSnap.CurrentEntity).toBe('');
    });

    it('P2 + P3 + P5: sums RecordsProcessed across concurrent maps, never ratchets EntityMapsCompleted on map start, and formats multiple active entities', async () => {
        const maps = [
            makeMap('em-0', 'table_0', 'Contacts'),
            makeMap('em-1', 'table_1', 'Accounts'),
            makeMap('em-2', 'table_2', 'Deals'),
            makeMap('em-3', 'table_3', 'Contacts'),
        ];

        // Synchronize all 4 maps at batch 2 so all 4 have completed batch 1 (2 rows each = 8 rows total)
        // and NONE of the 4 have finished yet!
        const batchCounts = new Map<string, number>();
        let arrivedAtBatch2 = 0;
        let releaseBatch2!: () => void;
        const allAtBatch2 = new Promise<void>(r => { releaseBatch2 = r; });
        let midRunSnapshot: SyncProgressSnapshot | undefined;

        const connector = makeConnector(async (ctx) => {
            const obj = ctx.ObjectName;
            const n = (batchCounts.get(obj) ?? 0) + 1;
            batchCounts.set(obj, n);
            if (n === 1) {
                return { Records: makeRecords(`${obj}-b1`, 2), HasMore: true, NextPage: 2 };
            }
            arrivedAtBatch2++;
            if (arrivedAtBatch2 === 4) {
                midRunSnapshot = structuredClone(
                    await IntegrationEngine.GetSyncProgressAsync('ci-1', user)
                );
                releaseBatch2();
            } else {
                await allAtBatch2;
            }
            return { Records: makeRecords(`${obj}-b2`, 2), HasMore: false };
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration({ syncConcurrency: 4 })] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const res = await engine.RunSync('ci-1', user, 'Manual');
            expect(res.Success).toBe(true);
            expect(res.RecordsProcessed).toBe(16);
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        // P2: 0 maps have finished even though index 3 started!
        expect(midRunSnapshot?.EntityMapsTotal).toBe(4);
        expect(midRunSnapshot?.EntityMapsCompleted).toBe(0);
        // P3: 4 concurrent maps × 2 rows = 8 total (NOT max = 2!)
        expect(midRunSnapshot?.RecordsProcessed).toBe(8);
        expect(midRunSnapshot?.RecordsCreated).toBe(8);
        // P5: 4 active tables formatted cleanly with (+2 more)
        expect(midRunSnapshot?.CurrentEntity).toContain('(+2 more)');
    });

    it('P3 (bidirectional): keeps other maps intact and sums pull + push without Math.max loss', async () => {
        const maps = [
            makeMap('em-1', 'contacts', 'Contacts', { SyncDirection: 'Bidirectional' }),
            makeMap('em-2', 'accounts', 'Accounts', { SyncDirection: 'Pull' }),
        ];

        let snapAfterBiDirPush: SyncProgressSnapshot | undefined;
        const connector = makeConnector(async (ctx) => {
            if (ctx.ObjectName === 'contacts') {
                return { Records: makeRecords('c', 3), HasMore: false };
            }
            return { Records: makeRecords('a', 4), HasMore: false };
        }, {
            CreateRecord: vi.fn(async () => {
                snapAfterBiDirPush = structuredClone(
                    await IntegrationEngine.GetSyncProgressAsync('ci-1', user)
                );
                return { Success: true, ExternalID: 'pushed-1' };
            }),
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration({ syncConcurrency: 1 })] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            if (params['EntityName'] === 'MJ: Record Changes') {
                return {
                    Success: true,
                    Results: [{
                        RecordID: 'ID|mj-rec-1',
                        Type: 'Create',
                        ChangedAt: '2026-06-02T00:00:00Z',
                        Source: 'Internal',
                        FullRecordJSON: JSON.stringify({ ID: 'mj-rec-1', Name: 'Pushed Contact' }),
                    }],
                };
            }
            return { Success: true, Results: [] };
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const res = await engine.RunSync('ci-1', user, 'Manual');
            expect(res.Success).toBe(true);
            // 3 pulled contacts + 1 pushed contact + 4 pulled accounts = 8
            expect(res.RecordsProcessed).toBe(8);
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        // During push of contacts (1 record), the 3 pulled contacts must not be clobbered
        expect(snapAfterBiDirPush?.RecordsProcessed).toBeGreaterThanOrEqual(3);
        // Final persisted snapshot must reflect all 8 processed records (3 pull + 1 push + 4 accounts)
        const finalRunSave = savedRuns[savedRuns.length - 1];
        const finalSnap = JSON.parse(String(finalRunSave?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(finalSnap.RecordsProcessed).toBe(8);
        expect(finalSnap.RecordsCreated).toBe(8);
        expect(finalSnap.EntityMapsCompleted).toBe(2);
    });

    it('P4 + A1 + A2: resumed run seeds exact non-double-counted prior progress, preserves StartedAt & TotalRecords, emits logger events, and handles Cancelled status', async () => {
        const EM1_ID = '11111111-1111-4111-8111-111111111111';
        const EM2_ID = '22222222-2222-4222-8222-222222222222';
        const originalStartedAt = new Date('2026-05-01T12:00:00Z');
        const preCrashProgress: SyncProgressSnapshot = {
            StartedAt: originalStartedAt,
            CurrentEntity: 'accounts',
            EntityMapsTotal: 2,
            EntityMapsCompleted: 1,
            RecordsProcessed: 15, // 10 from completed em-1 + 5 from interrupted em-2
            RecordsCreated: 12,
            RecordsUpdated: 3,
            RecordsErrored: 0,
            RecordsSkipped: 0,
            TriggerType: 'Manual',
            RunID: 'run-orphan-1',
            Maps: [
                { EntityMapID: EM1_ID, EntityName: 'contacts', Processed: 10, Created: 7, Updated: 3, Deleted: 0, Skipped: 0, Errored: 0, Completed: true },
                { EntityMapID: EM2_ID, EntityName: 'accounts', Processed: 5, Created: 5, Updated: 0, Deleted: 0, Skipped: 0, Errored: 0, Completed: false },
            ],
        };

        const orphanedRun = createMockEntity({
            ID: 'run-orphan-1',
            _entityName: 'MJ: Company Integration Runs',
            CompanyIntegrationID: 'ci-1',
            Status: 'In Progress',
            StartedAt: originalStartedAt,
            ConfigData: JSON.stringify({ triggerType: 'Manual', options: null }),
            ProgressJSON: JSON.stringify(preCrashProgress),
        }) as unknown as MJCompanyIntegrationRunEntity;

        let midResumeSnap: SyncProgressSnapshot | undefined;
        let call = 0;
        const connector = makeConnector(async () => {
            call++;
            if (call === 1) {
                return { Records: makeRecords('acc', 2), HasMore: true, NextPage: 2 };
            }
            midResumeSnap = structuredClone(
                await IntegrationEngine.GetSyncProgressAsync('ci-1', user)
            );
            return { Records: makeRecords('acc2', 2), HasMore: false };
        });

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entity = params['EntityName'] as string;
            if (entity === 'MJ: Company Integration Runs') {
                // First call in ResumeOrphanedSyncs returns orphanedRun;
                // mid-resume GetSyncProgressAsync returns no row (falls back to liveProgress)
                if (String(params['ExtraFilter'] ?? '').includes("LeaseExpiresAt")) {
                    return { Success: true, Results: [orphanedRun] };
                }
                return { Success: true, Results: [] };
            }
            if (entity === 'MJ: Company Integration Run Details') {
                return {
                    Success: true,
                    Results: [{ RecordID: `EntityMap:${EM1_ID}|Processed:10`, IsSuccess: true }],
                };
            }
            if (entity === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: [makeMap(EM1_ID, 'contacts', 'Contacts'), makeMap(EM2_ID, 'accounts', 'Accounts')] },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        const createEmitterSpy = vi.spyOn(
            engine as unknown as { createSyncProgressEmitter: (...a: unknown[]) => unknown },
            'createSyncProgressEmitter'
        );

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            await engine.ResumeOrphanedSyncs(user);
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        // P4: Live mid-resume snapshot must show seeded prior completed map (10 processed, 7 created, 3 updated)
        // + batch 1 of resumed em-2 (2 created) = 12 processed, 9 created, 3 updated — NOT 0, and NOT double-counting interrupted 5!
        expect(midResumeSnap?.EntityMapsTotal).toBe(2);
        expect(midResumeSnap?.EntityMapsCompleted).toBe(1);
        expect(midResumeSnap?.RecordsProcessed).toBe(12);
        expect(midResumeSnap?.RecordsCreated).toBe(9);
        expect(midResumeSnap?.RecordsUpdated).toBe(3);
        expect(midResumeSnap?.CurrentEntity).toBe('accounts');
        // A1: StartedAt must match the original run start, not restart time
        expect(midResumeSnap?.StartedAt.toISOString()).toBe(originalStartedAt.toISOString());

        // A1: Final TotalRecords must include prior 10 + resumed 4 = 14 (NOT 4!)
        const finalSave = savedRuns[savedRuns.length - 1];
        expect(finalSave?.['TotalRecords']).toBe(14);
        // A2: Resumed run must construct progress emitter for artifacts/subscriptions
        expect(createEmitterSpy).toHaveBeenCalled();
    });

    it('A5: GetSyncProgressAsync returns a live snapshot for Queued runs', async () => {
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [{
                ID: 'run-queued-1',
                Status: 'Queued',
                ProgressJSON: null,
                LeaseExpiresAt: null,
                StartedAt: '2026-06-01T10:00:00Z',
                ConfigData: JSON.stringify({ triggerType: 'Scheduled', options: null }),
            }],
        });

        const snap = await IntegrationEngine.GetSyncProgressAsync('ci-queued', user);
        expect(snap).toBeDefined();
        expect(snap?.RunID).toBe('run-queued-1');
        expect(snap?.Status).toBe('Queued');
        expect(snap?.TriggerType).toBe('Scheduled');
    });

    it('A6: PercentComplete uses SourceTotalRecords and does not report 100% on batch 1 with HasMore=true', async () => {
        const maps = [makeMap('em-1', 'contacts', 'Contacts')];
        let call = 0;
        const connector = makeConnector(async () => {
            call++;
            if (call === 1) {
                return { Records: makeRecords('c1', 2), HasMore: true, NextCursor: 'c2', SourceTotalRecords: 20 };
            }
            return { Records: makeRecords('c2', 2), HasMore: false, SourceTotalRecords: 20 };
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        const updates: SyncProgress[] = [];
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            await engine.RunSync('ci-1', user, 'Manual', p => updates.push({ ...p }));
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        expect(updates.length).toBeGreaterThanOrEqual(2);
        // Batch 1: 2 of 20 records -> TotalRecordsInCurrentMap = 20, PercentComplete = 10 (NOT 100!)
        expect(updates[0].TotalRecordsInCurrentMap).toBe(20);
        expect(updates[0].PercentComplete).toBe(10);
    });

    it('A1 (resumed cancel): cancelling a resumed run finalizes Status as Cancelled rather than Success', async () => {
        const orphanedRun = createMockEntity({
            ID: 'run-orphan-cancel',
            _entityName: 'MJ: Company Integration Runs',
            CompanyIntegrationID: 'ci-1',
            Status: 'In Progress',
            StartedAt: new Date('2026-05-01T12:00:00Z'),
            ConfigData: JSON.stringify({ triggerType: 'Manual', options: null }),
        }) as unknown as MJCompanyIntegrationRunEntity;

        const { Metadata } = await import('@memberjunction/core');
        const prov = Metadata.Provider as unknown as { ExecuteSQL: ReturnType<typeof vi.fn> };
        const origExec = prov.ExecuteSQL;
        // Boundary check reports CancelRequestedAt != null on the very first batch!
        prov.ExecuteSQL = vi.fn(async (sql: string, ...rest: unknown[]) => {
            if (typeof sql === 'string' && sql.includes('CancelRequestedAt') && sql.includes('SELECT')) {
                return [{ OwnerToken: (rest[0] as unknown[] | undefined) ? undefined : undefined, FenceToken: 1, CancelRequestedAt: new Date().toISOString() }];
            }
            return origExec(sql, ...rest);
        });

        const connector = makeConnector(async () => ({ Records: makeRecords('c', 2), HasMore: true, NextCursor: 'c2' }));

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Runs' && String(params['ExtraFilter'] ?? '').includes('LeaseExpiresAt')) {
                return { Success: true, Results: [orphanedRun] };
            }
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });
        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: [makeMap('em-1', 'contacts', 'Contacts')] },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        // Also stub assertOwnershipAtBoundary to trigger cancel cleanly like a real boundary check
        vi.spyOn(
            engine as unknown as { assertOwnershipAtBoundary: () => Promise<void> },
            'assertOwnershipAtBoundary'
        ).mockImplementation(async () => {
            const ctx = (engine as unknown as { currentRunContext?: { cancelRequested: boolean; abortController: AbortController } }).currentRunContext;
            if (ctx) {
                ctx.cancelRequested = true;
                ctx.abortController.abort();
            }
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const origResolve = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            await engine.ResumeOrphanedSyncs(user);
        } finally {
            ConnectorFactory.Resolve = origResolve;
            prov.ExecuteSQL = origExec;
        }

        const finalSave = savedRuns[savedRuns.length - 1];
        expect(finalSave?.['Status']).toBe('Cancelled');
    });

    it('A9: processPushSync emits live batch progress and applyRecordFilter keeps RecordsProcessed consistent with skipped records', async () => {
        const maps = [
            makeMap('em-push', 'contacts', 'Contacts', { SyncDirection: 'Push' }),
            makeMap('em-filter', 'accounts', 'Accounts', {
                SyncDirection: 'Pull',
                Configuration: JSON.stringify({ recordFilter: [{ field: 'Name', in: ['accounts 1'] }] }),
            }),
        ];

        const connector = makeConnector(async () => ({ Records: makeRecords('accounts', 3), HasMore: false }));

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            if (params['EntityName'] === 'MJ: Record Changes') {
                return {
                    Success: true,
                    Results: [
                        { RecordID: 'ID|p1', Type: 'Create', ChangedAt: '2026-06-02T00:00:00Z', Source: 'Internal', FullRecordJSON: JSON.stringify({ ID: 'p1', Name: 'P1' }) },
                        { RecordID: 'ID|p2', Type: 'Create', ChangedAt: '2026-06-02T00:00:01Z', Source: 'Internal', FullRecordJSON: JSON.stringify({ ID: 'p2', Name: 'P2' }) },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const updates: SyncProgress[] = [];
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const res = await engine.RunSync('ci-1', user, 'Manual', p => updates.push({ ...p }));
            expect(res.Success).toBe(true);
            // Filtered map had 3 source records: 1 created + 2 skipped by recordFilter -> RecordsProcessed must be >= 3 (total >= 5 with 2 pushed)
            expect(res.RecordsProcessed).toBe(5);
            expect(res.RecordsSkipped).toBe(2);
            expect(res.RecordsCreated).toBe(3);
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        // Push map must emit live progress ticks with Phase === 'Push'
        expect(updates.some(u => u.EntityMapID === 'em-push' && u.Phase === 'Push' && u.RecordsCreatedInCurrentMap === 2)).toBe(true);
    });

    it('EnqueueSync writes an initial Status=Queued ProgressJSON snapshot before Save', async () => {
        const runId = await engine.EnqueueSync('ci-enqueue', user, 'Scheduled');
        expect(runId).toBeTruthy();
        const saved = savedRuns[savedRuns.length - 1];
        expect(saved?.['Status']).toBe('Queued');
        expect(typeof saved?.['ProgressJSON']).toBe('string');
        const snap = JSON.parse(String(saved?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(snap.Status).toBe('Queued');
        expect(snap.CurrentEntity).toBe('Queued');
        expect(snap.TriggerType).toBe('Scheduled');
    });

    it('GetSyncProgressAsync still returns Queued progress even if a queued row has an expired claim lease', async () => {
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [{
                ID: 'run-queued-lapsed',
                Status: 'Queued',
                ProgressJSON: JSON.stringify({
                    StartedAt: '2026-06-01T10:00:00Z',
                    CurrentEntity: 'Queued',
                    EntityMapsTotal: 0,
                    EntityMapsCompleted: 0,
                    RecordsProcessed: 0,
                    RecordsCreated: 0,
                    RecordsUpdated: 0,
                    RecordsErrored: 0,
                    RecordsSkipped: 0,
                    TriggerType: 'Manual',
                    Status: 'Queued',
                }),
                LeaseExpiresAt: '2020-01-01T00:00:00Z',
                StartedAt: '2026-06-01T10:00:00Z',
                ConfigData: JSON.stringify({ triggerType: 'Manual', options: null }),
            }],
        });

        const snap = await IntegrationEngine.GetSyncProgressAsync('ci-queued', user);
        expect(snap).toBeDefined();
        expect(snap?.RunID).toBe('run-queued-lapsed');
        expect(snap?.Status).toBe('Queued');
    });

    it('worker claim promotion syncs ProgressJSON onto existingRun before Save', async () => {
        const maps = [makeMap('em-1', 'contacts', 'Contacts'), makeMap('em-2', 'accounts', 'Accounts')];
        const connector = makeConnector(async () => ({ Records: makeRecords('c', 1), HasMore: false }));

        const queuedRun = createMockEntity({
            ID: 'run-worker-1',
            _entityName: 'MJ: Company Integration Runs',
            CompanyIntegrationID: 'ci-1',
            Status: 'Queued',
            StartedAt: new Date('2026-06-01T09:00:00Z'),
            ConfigData: JSON.stringify({ triggerType: 'Manual', options: null }),
            ProgressJSON: null,
        });

        const { Metadata } = await import('@memberjunction/core');
        const origGetEntity = Metadata.Provider.GetEntityObject;
        let firstRunReturned = false;
        vi.spyOn(Metadata.Provider, 'GetEntityObject').mockImplementation(async (entityName: string, ctxUser?: UserInfo) => {
            if (entityName === 'MJ: Company Integration Runs' && !firstRunReturned) {
                firstRunReturned = true;
                return queuedRun as unknown as never;
            }
            return origGetEntity.call(Metadata.Provider, entityName, ctxUser);
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const res = await engine.ExecuteQueuedRun('run-worker-1', user);
            expect(res.Success).toBe(true);
        } finally {
            ConnectorFactory.Resolve = orig;
            vi.restoreAllMocks();
        }

        // First save is the worker claim promotion (Queued -> In Progress); it MUST carry synced ProgressJSON
        const promotionSave = savedRuns[0];
        expect(promotionSave?.['Status']).toBe('In Progress');
        expect(typeof promotionSave?.['ProgressJSON']).toBe('string');
        const promoSnap = JSON.parse(String(promotionSave?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(promoSnap.Status).toBe('In Progress');
        expect(promoSnap.EntityMapsTotal).toBe(2);
        expect(promoSnap.RunID).toBe('run-worker-1');
    });

    it('failRun flushes in-flight progress and syncs ProgressJSON onto run before Save', async () => {
        const maps = [makeMap('em-1', 'contacts', 'Contacts')];
        const connector = makeConnector(async () => ({ Records: makeRecords('c', 1), HasMore: false }));

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });

        // Force executeEntityMaps to throw after progress has started so failRun handles the failure
        vi.spyOn(
            engine as unknown as { executeEntityMaps: () => Promise<unknown> },
            'executeEntityMaps'
        ).mockRejectedValueOnce(new Error('catastrophic-sync-crash'));

        const events: string[] = [];
        const { Metadata } = await import('@memberjunction/core');
        const prov = Metadata.Provider as unknown as { ExecuteSQL: ReturnType<typeof vi.fn> };
        const origExec = prov.ExecuteSQL;
        let resolveProgressWrite: (() => void) | null = null;
        prov.ExecuteSQL = vi.fn(async (sql: string, ...rest: unknown[]) => {
            if (typeof sql === 'string' && sql.includes('ProgressJSON')) {
                events.push('progress-write-start');
                await new Promise<void>(resolve => {
                    resolveProgressWrite = resolve;
                    setTimeout(() => {
                        events.push('progress-write-end');
                        resolve();
                    }, 30);
                });
                return [];
            }
            return origExec(sql, ...rest);
        });

        const origGetEntity = Metadata.Provider.GetEntityObject;
        vi.spyOn(Metadata.Provider, 'GetEntityObject').mockImplementation(async (entityName: string, ctxUser?: UserInfo) => {
            const ent = await origGetEntity.call(Metadata.Provider, entityName, ctxUser) as unknown as ReturnType<typeof createMockEntity>;
            if (entityName === 'MJ: Company Integration Runs') {
                const origSave = ent.Save;
                ent.Save = vi.fn(async () => {
                    if (ent.Status === 'Failed') {
                        events.push('fail-run-save');
                    }
                    return origSave();
                });
            }
            return ent as unknown as never;
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const origResolve = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            await expect(engine.RunSync('ci-1', user, 'Manual')).rejects.toThrow('catastrophic-sync-crash');
        } finally {
            resolveProgressWrite?.();
            ConnectorFactory.Resolve = origResolve;
            prov.ExecuteSQL = origExec;
            vi.restoreAllMocks();
        }

        // FlushProgress must wait for the in-flight progress write to finish BEFORE failRun's Save runs
        const endIdx = events.indexOf('progress-write-end');
        const saveIdx = events.indexOf('fail-run-save');
        expect(endIdx).toBeGreaterThanOrEqual(0);
        expect(saveIdx).toBeGreaterThan(endIdx);

        const failedSave = savedRuns[savedRuns.length - 1];
        expect(failedSave?.['Status']).toBe('Failed');
        expect(typeof failedSave?.['ProgressJSON']).toBe('string');
        const failedSnap = JSON.parse(String(failedSave?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(failedSnap.EntityMapsTotal).toBe(1);
    });

    it('finalizeRun flushes in-flight progress writes before full-row run.Save()', async () => {
        const maps = [makeMap('em-1', 'contacts', 'Contacts')];
        const connector = makeConnector(async () => ({ Records: makeRecords('c', 2), HasMore: false }));

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        const events: string[] = [];
        const { Metadata } = await import('@memberjunction/core');
        const prov = Metadata.Provider as unknown as { ExecuteSQL: ReturnType<typeof vi.fn> };
        const origExec = prov.ExecuteSQL;
        prov.ExecuteSQL = vi.fn(async (sql: string, ...rest: unknown[]) => {
            if (typeof sql === 'string' && sql.includes('ProgressJSON')) {
                events.push('progress-write-start');
                await new Promise<void>(resolve => setTimeout(() => {
                    events.push('progress-write-end');
                    resolve();
                }, 25));
                return [];
            }
            return origExec(sql, ...rest);
        });

        const origGetEntity = Metadata.Provider.GetEntityObject;
        vi.spyOn(Metadata.Provider, 'GetEntityObject').mockImplementation(async (entityName: string, ctxUser?: UserInfo) => {
            const ent = await origGetEntity.call(Metadata.Provider, entityName, ctxUser) as unknown as ReturnType<typeof createMockEntity>;
            if (entityName === 'MJ: Company Integration Runs') {
                const origSave = ent.Save;
                ent.Save = vi.fn(async () => {
                    if (ent.Status === 'Success') {
                        events.push('finalize-run-save');
                    }
                    return origSave();
                });
            }
            return ent as unknown as never;
        });

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const origResolve = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            const res = await engine.RunSync('ci-1', user, 'Manual');
            expect(res.Success).toBe(true);
        } finally {
            ConnectorFactory.Resolve = origResolve;
            prov.ExecuteSQL = origExec;
            vi.restoreAllMocks();
        }

        const saveIdx = events.indexOf('finalize-run-save');
        const lastWriteEnd = events.lastIndexOf('progress-write-end');
        expect(lastWriteEnd).toBeGreaterThanOrEqual(0);
        expect(saveIdx).toBeGreaterThan(lastWriteEnd);
    });

    it('resume all-maps-already-complete branch sets run.TotalRecords and ProgressJSON from prior completed maps', async () => {
        const EM1_ID = '33333333-3333-4333-8333-333333333333';
        const originalStartedAt = new Date('2026-05-01T12:00:00Z');
        const orphanedRun = createMockEntity({
            ID: 'run-orphan-all-done',
            _entityName: 'MJ: Company Integration Runs',
            CompanyIntegrationID: 'ci-1',
            Status: 'In Progress',
            StartedAt: originalStartedAt,
            TotalRecords: 0,
            ConfigData: JSON.stringify({ triggerType: 'Manual', options: null }),
            ProgressJSON: JSON.stringify({
                StartedAt: originalStartedAt,
                CurrentEntity: 'contacts',
                EntityMapsTotal: 1,
                EntityMapsCompleted: 1,
                RecordsProcessed: 42,
                RecordsCreated: 40,
                RecordsUpdated: 2,
                RecordsErrored: 0,
                RecordsSkipped: 0,
                TriggerType: 'Manual',
                Maps: [{ EntityMapID: EM1_ID, EntityName: 'contacts', Processed: 42, Created: 40, Updated: 2, Deleted: 0, Skipped: 0, Errored: 0, Completed: true }],
            }),
        }) as unknown as MJCompanyIntegrationRunEntity;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Runs' && String(params['ExtraFilter'] ?? '').includes('LeaseExpiresAt')) {
                return { Success: true, Results: [orphanedRun] };
            }
            if (params['EntityName'] === 'MJ: Company Integration Run Details') {
                return { Success: true, Results: [{ RecordID: `EntityMap:${EM1_ID}|Processed:42`, IsSuccess: true }] };
            }
            return { Success: true, Results: [] };
        });
        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: [makeMap(EM1_ID, 'contacts', 'Contacts')] },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(makeConnector(async () => ({ Records: [], HasMore: false })));
        try {
            await engine.ResumeOrphanedSyncs(user);
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        const finalSave = savedRuns[savedRuns.length - 1];
        expect(finalSave?.['Status']).toBe('Success');
        expect(finalSave?.['TotalRecords']).toBe(42);
        const snap = JSON.parse(String(finalSave?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(snap.RecordsProcessed).toBe(42);
        expect(snap.EntityMapsCompleted).toBe(1);
    });

    it('resume failure flushes in-flight progress and persists latest live snapshot in ProgressJSON before Save', async () => {
        const EM1_ID = '44444444-4444-4444-8444-444444444444';
        const EM2_ID = '55555555-5555-4555-8555-555555555555';
        const orphanedRun = createMockEntity({
            ID: 'run-orphan-fail',
            _entityName: 'MJ: Company Integration Runs',
            CompanyIntegrationID: 'ci-1',
            Status: 'In Progress',
            StartedAt: new Date('2026-05-01T12:00:00Z'),
            ConfigData: JSON.stringify({ triggerType: 'Manual', options: null }),
            ProgressJSON: JSON.stringify({
                StartedAt: '2026-05-01T12:00:00Z',
                CurrentEntity: 'contacts',
                EntityMapsTotal: 2,
                EntityMapsCompleted: 1,
                RecordsProcessed: 15,
                RecordsCreated: 15,
                RecordsUpdated: 0,
                RecordsErrored: 0,
                RecordsSkipped: 0,
                TriggerType: 'Manual',
                Maps: [{ EntityMapID: EM1_ID, EntityName: 'contacts', Processed: 15, Created: 15, Updated: 0, Deleted: 0, Skipped: 0, Errored: 0, Completed: true }],
            }),
        }) as unknown as MJCompanyIntegrationRunEntity;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Runs' && String(params['ExtraFilter'] ?? '').includes('LeaseExpiresAt')) {
                return { Success: true, Results: [orphanedRun] };
            }
            if (params['EntityName'] === 'MJ: Company Integration Run Details') {
                return { Success: true, Results: [{ RecordID: `EntityMap:${EM1_ID}|Processed:15`, IsSuccess: true }] };
            }
            return { Success: true, Results: [] };
        });
        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: [makeMap(EM1_ID, 'contacts', 'Contacts'), makeMap(EM2_ID, 'accounts', 'Accounts')] },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);

        vi.spyOn(
            engine as unknown as { executeEntityMaps: () => Promise<unknown> },
            'executeEntityMaps'
        ).mockRejectedValueOnce(new Error('resume-boom'));

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(makeConnector(async () => ({ Records: [], HasMore: false })));
        try {
            await engine.ResumeOrphanedSyncs(user);
        } finally {
            ConnectorFactory.Resolve = orig;
            vi.restoreAllMocks();
        }

        const failedSave = savedRuns[savedRuns.length - 1];
        expect(failedSave?.['Status']).toBe('Failed');
        const snap = JSON.parse(String(failedSave?.['ProgressJSON'])) as SyncProgressSnapshot;
        expect(snap.RecordsProcessed).toBe(15);
        expect(snap.EntityMapsTotal).toBe(2);
        expect(snap.EntityMapsCompleted).toBe(1);
    });

    it('A6 (no SourceTotalRecords): HasMore=true reports TotalRecordsInCurrentMap=0 on page 1 and final count on last page', async () => {
        const maps = [makeMap('em-1', 'contacts', 'Contacts')];
        let call = 0;
        const connector = makeConnector(async () => {
            call++;
            if (call === 1) {
                return { Records: makeRecords('c1', 3), HasMore: true, NextPage: 2 };
            }
            return { Records: makeRecords('c2', 2), HasMore: false };
        });

        mockRunViewsFn.mockResolvedValueOnce([
            { Success: true, Results: [makeCompanyIntegration()] },
            { Success: true, Results: maps },
            { Success: true, Results: [makeIntegration()] },
            { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
        ]);
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            if (params['EntityName'] === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{ SourceFieldName: 'Name', DestinationFieldName: 'Name', Direction: 'Both', Status: 'Active', Priority: 0 }],
                };
            }
            return { Success: true, Results: [] };
        });

        const updates: SyncProgress[] = [];
        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const orig = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
        try {
            await engine.RunSync('ci-1', user, 'Manual', p => updates.push({ ...p }));
        } finally {
            ConnectorFactory.Resolve = orig;
        }

        expect(updates.length).toBeGreaterThanOrEqual(2);
        // Page 1 has HasMore=true and no SourceTotalRecords -> TotalRecordsInCurrentMap must be 0 (unknown), NOT 3 (100%)
        expect(updates[0].RecordsProcessedInCurrentMap).toBe(3);
        expect(updates[0].TotalRecordsInCurrentMap).toBe(0);
        // Final page has HasMore=false -> TotalRecordsInCurrentMap equals total processed (5)
        expect(updates[1].RecordsProcessedInCurrentMap).toBe(5);
        expect(updates[1].TotalRecordsInCurrentMap).toBe(5);
    });
});
