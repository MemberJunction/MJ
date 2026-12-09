import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RunViewResult, UserInfo } from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJIntegrationEntity,
    MJIntegrationObjectEntity,
    MJIntegrationObjectFieldEntity,
} from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import type {
    ICompanyIntegrationEntityMap,
    ICompanyIntegrationFieldMap,
    ICompanyIntegrationSyncWatermark,
} from '../entity-types.js';
import {
    BaseRESTIntegrationConnector,
    type PaginationState,
    type RESTAuthContext,
    type RESTResponse,
} from '../BaseRESTIntegrationConnector.js';
import type { WatermarkType } from '../types.js';
import { IntegrationEngine } from '../IntegrationEngine.js';

function makeRunViewResult<T>(results: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: results,
        UserViewGridState: null,
        ErrorMessage: '',
        ExecutionTime: 0,
        TotalRowCount: results.length,
        RowCount: results.length,
    };
}

function makeObject(overrides: Partial<MJIntegrationObjectEntity>): MJIntegrationObjectEntity {
    return {
        ID: 'io-1',
        Name: 'catalog',
        APIPath: '/catalog',
        SupportsPagination: false,
        PaginationType: 'None',
        DefaultPageSize: 100,
        ResponseDataKey: null,
        IncrementalWatermarkField: null,
        Configuration: null,
        ...overrides,
    } as unknown as MJIntegrationObjectEntity;
}

class StubRESTConnector extends BaseRESTIntegrationConnector {
    public RequestLog: Array<{ url: string; headers: Record<string, string> }> = [];

    constructor(
        private readonly obj: MJIntegrationObjectEntity,
        private readonly responder: (url: string, headers: Record<string, string>) => RESTResponse,
    ) {
        super();
    }

    public get IntegrationName(): string { return 'StubREST'; }
    public override get MonotonicWatermark(): boolean { return false; }
    protected GetCachedObject(): MJIntegrationObjectEntity { return this.obj; }
    protected GetCachedFields(): MJIntegrationObjectFieldEntity[] {
        return [{ Name: 'id', IsPrimaryKey: true } as unknown as MJIntegrationObjectFieldEntity];
    }
    protected async Authenticate(): Promise<RESTAuthContext> { return { Token: 'tok' } as RESTAuthContext; }
    protected BuildHeaders(): Record<string, string> { return { Accept: 'application/json' }; }
    protected GetBaseURL(): string { return 'https://api.example.test'; }
    protected async MakeHTTPRequest(
        _a: RESTAuthContext,
        url: string,
        _method: string,
        headers: Record<string, string>,
    ): Promise<RESTResponse> {
        this.RequestLog.push({ url, headers: { ...headers } });
        return this.responder(url, headers);
    }
    protected NormalizeResponse(body: unknown): Record<string, unknown>[] {
        return Array.isArray(body) ? body as Record<string, unknown>[] : [];
    }
    protected ExtractPaginationInfo(): PaginationState {
        return { HasMore: false };
    }
}

let mockRunViewFn: ReturnType<typeof vi.fn>;
let mockRunViewsFn: ReturnType<typeof vi.fn>;

interface SavedWatermarkState {
    WatermarkValue: string | null;
    WatermarkType: WatermarkType;
    RecordsSynced: number;
    LastSyncAt: Date;
}

let savedWatermark: SavedWatermarkState | null = null;
let deletedRecordIDs: string[] = [];

function createMockEntity(entityName: string, overrides: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...overrides };
    return {
        NewRecord: vi.fn(),
        Save: vi.fn().mockImplementation(async () => {
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                savedWatermark = {
                    WatermarkValue: (data['WatermarkValue'] as string | null) ?? null,
                    WatermarkType: (data['WatermarkType'] as WatermarkType) ?? 'Timestamp',
                    RecordsSynced: (data['RecordsSynced'] as number) ?? 0,
                    LastSyncAt: (data['LastSyncAt'] as Date) ?? new Date(),
                };
            }
            return true;
        }),
        Delete: vi.fn().mockImplementation(async () => {
            if (typeof data['ID'] === 'string') {
                deletedRecordIDs.push(data['ID']);
            }
            return true;
        }),
        InnerLoad: vi.fn().mockResolvedValue(true),
        Load: vi.fn().mockImplementation(async (id: string) => {
            data['ID'] = id;
            return true;
        }),
        Get: vi.fn((field: string) => data[field]),
        Set: vi.fn((field: string, value: unknown) => { data[field] = value; }),
        get ID() { return (data['ID'] as string) ?? `new-${entityName}-id`; },
        set ID(v: string) { data['ID'] = v; },
        get PrimaryKey() {
            return { KeyValuePairs: [{ FieldName: 'ID', Value: (data['ID'] as string) ?? `new-${entityName}-id` }] };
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
        set EntityMapID(v: string) { data['EntityMapID'] = v; },
        set Direction(v: string) { data['Direction'] = v; },
        get WatermarkValue() { return (data['WatermarkValue'] as string | null) ?? null; },
        set WatermarkValue(v: string | null) { data['WatermarkValue'] = v; },
        get WatermarkType() { return (data['WatermarkType'] as WatermarkType) ?? 'Timestamp'; },
        set WatermarkType(v: WatermarkType) { data['WatermarkType'] = v; },
        get LastSyncAt() { return (data['LastSyncAt'] as Date) ?? new Date(); },
        set LastSyncAt(v: Date) { data['LastSyncAt'] = v; },
        get RecordsSynced() { return (data['RecordsSynced'] as number) ?? 0; },
        set RecordsSynced(v: number) { data['RecordsSynced'] = v; },
        _data: data,
    };
}

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    const { createOwnershipProviderSurface } = await vi.importActual<
        typeof import('./helpers/ownershipProviderSurface.js')
    >('./helpers/ownershipProviderSurface.js');
    const defaultFields = [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'Name', IsPrimaryKey: false },
    ];
    const entities = [
        { Name: 'CatalogItems', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: defaultFields },
        { Name: 'Cvent Events', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: defaultFields },
        { Name: 'Cvent Sessions', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }], Fields: defaultFields },
    ];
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
                    Entities: typeof entities;
                    EntityByName: (name: string) => (typeof entities)[number] | undefined;
                    GetEntityObject: (...args: unknown[]) => Promise<unknown>;
                } & ReturnType<typeof createOwnershipProviderSurface>;
                get Entities() { return entities; }
                EntityByName(name: string) { return entities.find(e => e.Name === name); }
                async GetEntityObject(entityName: string) {
                    return createMockEntity(entityName);
                }
            }
            MockMetadata.Provider = {
                ...createOwnershipProviderSurface(),
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                Entities: entities,
                EntityByName(name: string) { return entities.find(e => e.Name === name); },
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

function makeCompanyIntegration(): MJCompanyIntegrationEntity {
    return {
        ID: 'ci-1',
        IntegrationID: 'int-1',
        Get: vi.fn((field: string) => {
            if (field === 'ID') return 'ci-1';
            if (field === 'IntegrationID') return 'int-1';
            if (field === 'Configuration') return '{}';
            return null;
        }),
    } as unknown as MJCompanyIntegrationEntity;
}

function makeWatermarkEntityFromState(state: SavedWatermarkState): ICompanyIntegrationSyncWatermark {
    const row = {
        ID: 'wm-1',
        EntityMapID: 'em-1',
        Direction: 'Pull' as const,
        WatermarkType: state.WatermarkType,
        WatermarkValue: state.WatermarkValue,
        LastSyncAt: state.LastSyncAt,
        RecordsSynced: state.RecordsSynced,
        Get: vi.fn(),
        Save: vi.fn().mockImplementation(async function (this: SavedWatermarkState) {
            savedWatermark = {
                WatermarkValue: this.WatermarkValue,
                WatermarkType: this.WatermarkType,
                RecordsSynced: this.RecordsSynced,
                LastSyncAt: this.LastSyncAt,
            };
            return true;
        }),
    };
    return row as unknown as ICompanyIntegrationSyncWatermark;
}

describe('IntegrationEngine × BaseRESTIntegrationConnector — end-to-end ETag & full-sync parent filter', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        savedWatermark = null;
        deletedRecordIDs = [];
        mockRunViewFn = vi.fn();
        mockRunViewsFn = vi.fn(async (params: Array<Record<string, unknown>>, user?: unknown) =>
            Promise.all(params.map(p => mockRunViewFn(p, user)))
        );
    });

    it('persists ETag as ChangeToken on full sync (MonotonicWatermark=false), validates it on next incremental run, and short-circuits on 304', async () => {
        const catalogObj = makeObject({
            ID: 'io-catalog',
            Name: 'catalog',
            APIPath: '/catalog',
            Configuration: JSON.stringify({ useETag: true }),
        });

        const connector = new StubRESTConnector(catalogObj, (_url, headers) => {
            if (headers['If-None-Match'] === '"etag-v1"') {
                return { Status: 304, Body: null, Headers: {} };
            }
            return {
                Status: 200,
                Body: [{ id: 'cat-1', name: 'Widget' }],
                Headers: { etag: '"etag-v1"' },
            };
        });

        const entityMap: ICompanyIntegrationEntityMap = {
            ID: 'em-1',
            CompanyIntegrationID: 'ci-1',
            ExternalObjectName: 'catalog',
            EntityID: 'ent-catalog',
            Entity: 'CatalogItems',
            SyncDirection: 'Pull',
            SyncEnabled: true,
            MatchStrategy: 'ExternalID',
            ConflictResolution: 'SourceWins',
            DeleteBehavior: 'DoNothing',
            Priority: 1,
            Status: 'Active',
        } as unknown as ICompanyIntegrationEntityMap;

        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
            const entityName = params['EntityName'] as string;
            if (entityName === 'MJ: Company Integrations') {
                return makeRunViewResult([makeCompanyIntegration()]);
            }
            if (entityName === 'MJ: Integrations') {
                return makeRunViewResult([{
                    ID: 'int-1',
                    Name: 'StubREST',
                    ClassName: 'StubRESTConnector',
                } as unknown as MJIntegrationEntity]);
            }
            if (entityName === 'MJ: Company Integration Entity Maps') {
                return makeRunViewResult([entityMap]);
            }
            if (entityName === 'MJ: Company Integration Field Maps') {
                return makeRunViewResult<ICompanyIntegrationFieldMap>([{
                    SourceFieldName: 'name',
                    DestinationFieldName: 'Name',
                    TransformPipeline: null,
                    IsKeyField: false,
                    Status: 'Active',
                    Priority: 0,
                } as unknown as ICompanyIntegrationFieldMap]);
            }
            if (entityName === 'MJ: Company Integration Sync Watermarks') {
                return makeRunViewResult(savedWatermark ? [makeWatermarkEntityFromState(savedWatermark)] : []);
            }
            return makeRunViewResult([]);
        });

        const engine = new IntegrationEngine();

        const { ConnectorFactory } = await import('../ConnectorFactory.js');
        const origResolve = ConnectorFactory.Resolve;
        ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);

        try {
            // Run 1: FullSync with MonotonicWatermark=false -> must save ETag as ChangeToken (NOT overwrite with ISO timestamp)
            const firstRun = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: true });
            expect(firstRun.Success).toBe(true);
            expect(firstRun.RecordsProcessed).toBe(1);
            expect(savedWatermark).not.toBeNull();
            expect(savedWatermark?.WatermarkValue).toBe('"etag-v1"');
            expect(savedWatermark?.WatermarkType).toBe('ChangeToken');
            expect(connector.RequestLog).toHaveLength(1);
            expect(connector.RequestLog[0].headers['If-None-Match']).toBeUndefined();

            // Run 2: Incremental -> loads ChangeToken, ValidateWatermark passes, sends If-None-Match -> 304 Not Modified
            const secondRun = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(secondRun.Success).toBe(true);
            expect(secondRun.RecordsProcessed).toBe(0);
            expect(connector.RequestLog).toHaveLength(2);
            expect(connector.RequestLog[1].headers['If-None-Match']).toBe('"etag-v1"');
            expect(savedWatermark?.WatermarkValue).toBe('"etag-v1"');
            expect(savedWatermark?.WatermarkType).toBe('ChangeToken');
        } finally {
            ConnectorFactory.Resolve = origResolve;
        }
    });

    it('skips parentExtraFilter during full sync so orphan sweep does not delete children of cold parents', async () => {
        const { connector, capturedParentFilters } = wireParentFilterScenario();
        // A prior run left a timestamp watermark, so this is a true incremental run.
        savedWatermark = { WatermarkValue: PRIOR_TIMESTAMP, WatermarkType: 'Timestamp', RecordsSynced: 2, LastSyncAt: new Date() };

        await withConnector(connector, async (engine) => {
            // Incremental sync: applies parentExtraFilter (only ev-hot queried)
            const incRun = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(incRun.Success).toBe(true);
            expect(capturedParentFilters).toEqual(["(Status = 'Active')"]);
            expect(connector.RequestLog.map(r => r.url)).toEqual(['https://api.example.test/events/ev-hot/sessions']);

            // Full sync with DeleteBehavior='HardDelete': skips parentExtraFilter -> queries BOTH ev-hot and ev-cold
            // so sess-cold is seen and NOT deleted by the full-sync orphan sweep.
            capturedParentFilters.length = 0;
            connector.RequestLog.length = 0;
            const fullRun = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: true });
            expect(fullRun.Success).toBe(true);
            expect(capturedParentFilters).toEqual([undefined]);
            expect(connector.RequestLog.map(r => r.url).sort()).toEqual([
                'https://api.example.test/events/ev-cold/sessions',
                'https://api.example.test/events/ev-hot/sessions',
            ]);
            expect(deletedRecordIDs).toEqual([]);
        });
    });

    it('skips parentExtraFilter on the first sync of a map, so children of cold parents are imported once', async () => {
        const { connector, capturedParentFilters } = wireParentFilterScenario();

        await withConnector(connector, async (engine) => {
            // No saved watermark: the scheduled (incremental) run is this map's first sync.
            const firstRun = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(firstRun.Success).toBe(true);
            expect(capturedParentFilters).toEqual([undefined]);
            expect(connector.RequestLog.map(r => r.url).sort()).toEqual([
                'https://api.example.test/events/ev-cold/sessions',
                'https://api.example.test/events/ev-hot/sessions',
            ]);
        });
    });

    it('skips parentExtraFilter on an incremental run of a partition-reconcile map, whose orphan sweep runs every run', async () => {
        const { connector, capturedParentFilters } = wireParentFilterScenario({
            Configuration: JSON.stringify({ partitionReconcile: true }),
        });
        savedWatermark = { WatermarkValue: PRIOR_TIMESTAMP, WatermarkType: 'Timestamp', RecordsSynced: 2, LastSyncAt: new Date() };

        await withConnector(connector, async (engine) => {
            const run = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(run.Success).toBe(true);
            expect(capturedParentFilters).toEqual([undefined]);
            expect(connector.RequestLog.map(r => r.url).sort()).toEqual([
                'https://api.example.test/events/ev-cold/sessions',
                'https://api.example.test/events/ev-hot/sessions',
            ]);
            expect(deletedRecordIDs).toEqual([]);
        });
    });

    it('saves a typeless batch watermark as Timestamp even when the stored row was a ChangeToken', async () => {
        const catalogObj = makeObject({ ID: 'io-catalog', Name: 'catalog', APIPath: '/catalog' });
        const connector = new StubRESTConnector(catalogObj, () => ({ Status: 200, Body: [], Headers: {} }));
        // The object used ETags before; useETag has since been turned off.
        savedWatermark = { WatermarkValue: '"etag-v1"', WatermarkType: 'ChangeToken', RecordsSynced: 1, LastSyncAt: new Date() };
        vi.spyOn(connector, 'FetchChanges').mockResolvedValue({
            Records: [],
            HasMore: false,
            NewWatermarkValue: '2026-12-01T00:00:00.000Z',
        });
        wireCatalogRunViews();

        await withConnector(connector, async (engine) => {
            const run = await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false });
            expect(run.Success).toBe(true);
            expect(savedWatermark?.WatermarkValue).toBe('2026-12-01T00:00:00.000Z');
            expect(savedWatermark?.WatermarkType).toBe('Timestamp');
        });
    });
});

const PRIOR_TIMESTAMP = '2026-11-30T00:00:00.000Z';

/** Resolves the given connector for every RunSync inside `body`, then restores the factory. */
async function withConnector(
    connector: BaseRESTIntegrationConnector,
    body: (engine: IntegrationEngine) => Promise<void>,
): Promise<void> {
    const { ConnectorFactory } = await import('../ConnectorFactory.js');
    const origResolve = ConnectorFactory.Resolve;
    ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
    try {
        await body(new IntegrationEngine());
    } finally {
        ConnectorFactory.Resolve = origResolve;
    }
}

function catalogEntityMap(): ICompanyIntegrationEntityMap {
    return {
        ID: 'em-1',
        CompanyIntegrationID: 'ci-1',
        ExternalObjectName: 'catalog',
        EntityID: 'ent-catalog',
        Entity: 'CatalogItems',
        SyncDirection: 'Pull',
        SyncEnabled: true,
        MatchStrategy: 'ExternalID',
        ConflictResolution: 'SourceWins',
        DeleteBehavior: 'DoNothing',
        Priority: 1,
        Status: 'Active',
    } as unknown as ICompanyIntegrationEntityMap;
}

/** Run-config reads for the single flat `catalog` map, with the watermark row served from `savedWatermark`. */
function wireCatalogRunViews(): void {
    mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
        const shared = sharedRunConfigResult(params['EntityName'] as string);
        if (shared) return shared;
        if (params['EntityName'] === 'MJ: Company Integration Entity Maps') return makeRunViewResult([catalogEntityMap()]);
        return makeRunViewResult([]);
    });
}

/** Company integration, integration, field maps and watermark rows every scenario reads the same way. */
function sharedRunConfigResult(entityName: string): RunViewResult<unknown> | null {
    if (entityName === 'MJ: Company Integrations') {
        return makeRunViewResult([makeCompanyIntegration()]);
    }
    if (entityName === 'MJ: Integrations') {
        return makeRunViewResult([{ ID: 'int-1', Name: 'StubREST', ClassName: 'StubRESTConnector' } as unknown as MJIntegrationEntity]);
    }
    if (entityName === 'MJ: Company Integration Field Maps') {
        return makeRunViewResult<ICompanyIntegrationFieldMap>([{
            SourceFieldName: 'name',
            DestinationFieldName: 'Name',
            TransformPipeline: null,
            IsKeyField: false,
            Status: 'Active',
            Priority: 0,
        } as unknown as ICompanyIntegrationFieldMap]);
    }
    if (entityName === 'MJ: Company Integration Sync Watermarks') {
        return makeRunViewResult(savedWatermark ? [makeWatermarkEntityFromState(savedWatermark)] : []);
    }
    return null;
}

/**
 * Events (hot + cold) → Sessions, with `parentExtraFilter: Status = 'Active'` on Sessions and record
 * maps for BOTH sessions already in MJ. The Events RunView returns only ev-hot when the filter is applied.
 */
function wireParentFilterScenario(mapOverrides: Partial<ICompanyIntegrationEntityMap> = {}): {
    connector: StubRESTConnector;
    capturedParentFilters: Array<string | undefined>;
} {
    const parentObj = makeObject({ ID: 'io-events', Name: 'Events', APIPath: '/events' });
    const childObj = makeObject({
        ID: 'io-sessions',
        Name: 'Sessions',
        APIPath: '/events/{EventID}/sessions',
        Configuration: JSON.stringify({
            parentObjectName: 'Events',
            parentExtraFilter: "Status = 'Active'",
        }),
    });
    vi.spyOn(IntegrationEngineBase.Instance, 'GetActiveIntegrationObjects').mockReturnValue([parentObj, childObj]);
    vi.spyOn(IntegrationEngineBase.Instance, 'GetIntegrationObjectByID').mockImplementation((id: string) =>
        id === 'io-events' ? parentObj : childObj
    );

    const connector = new StubRESTConnector(childObj, (url) => {
        if (url.includes('/events/ev-hot/sessions')) {
            return { Status: 200, Body: [{ id: 'sess-hot', name: 'Hot Session' }], Headers: {} };
        }
        if (url.includes('/events/ev-cold/sessions')) {
            return { Status: 200, Body: [{ id: 'sess-cold', name: 'Cold Session' }], Headers: {} };
        }
        return { Status: 200, Body: [], Headers: {} };
    });

    const sessionsMap = {
        ID: 'em-sessions',
        CompanyIntegrationID: 'ci-1',
        ExternalObjectName: 'Sessions',
        EntityID: 'ent-sessions',
        Entity: 'Cvent Sessions',
        SyncDirection: 'Pull',
        SyncEnabled: true,
        MatchStrategy: 'ExternalID',
        ConflictResolution: 'SourceWins',
        DeleteBehavior: 'HardDelete',
        Priority: 2,
        Status: 'Active',
        ...mapOverrides,
    } as unknown as ICompanyIntegrationEntityMap;

    const capturedParentFilters: Array<string | undefined> = [];
    mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
        const entityName = params['EntityName'] as string;
        const extraFilter = (params['ExtraFilter'] as string | undefined) ?? '';
        const shared = sharedRunConfigResult(entityName);
        if (shared) return shared;
        if (entityName === 'MJ: Company Integration Entity Maps') {
            if (extraFilter.includes("ExternalObjectName='Events'")) {
                return makeRunViewResult([{ EntityID: 'ent-events', Entity: 'Cvent Events' }]);
            }
            return makeRunViewResult([sessionsMap]);
        }
        if (entityName === 'Cvent Events') {
            const filter = params['ExtraFilter'] as string | undefined;
            capturedParentFilters.push(filter);
            // When filtered to Active only, return only ev-hot; when unfiltered, return both hot & cold
            if (filter && filter.includes("Status = 'Active'")) {
                return makeRunViewResult([{ id: 'ev-hot' }]);
            }
            return makeRunViewResult([{ id: 'ev-hot' }, { id: 'ev-cold' }]);
        }
        if (entityName === 'MJ: Company Integration Record Maps') {
            // Existing synced record maps for BOTH hot and cold sessions
            return makeRunViewResult([
                { ID: 'rm-hot', ExternalSystemRecordID: 'sess-hot', EntityRecordID: 'mj-sess-hot', Status: 'Active' },
                { ID: 'rm-cold', ExternalSystemRecordID: 'sess-cold', EntityRecordID: 'mj-sess-cold', Status: 'Active' },
            ]);
        }
        return makeRunViewResult([]);
    });
    return { connector, capturedParentFilters };
}
