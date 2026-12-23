import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
    BaseEngine,
    BaseEnginePropertyConfig,
    BaseEntity,
    BaseEntityEvent,
    DatasetResultType,
    EntityInfo,
    IMetadataProvider,
    PermissionConstrainedError,
    ProviderType,
    RunViewDatabaseStatus,
    RunViewResult,
    UserInfo,
} from '../index';

const TEST_USER = { ID: 'u-eng-1', Email: 'reader@example.com' } as unknown as UserInfo;

function makeEntityInfo(name: string, opts?: { canRead?: boolean; trustServerCacheCompletely?: boolean; fields?: string[] }): EntityInfo {
    const canRead = opts?.canRead ?? true;
    const fields = (opts?.fields ?? ['ID', 'Name']).map((fName, idx) => ({
        Name: fName,
        CodeName: fName,
        IsPrimaryKey: idx === 0,
        IsUniqueIdentifier: idx === 0,
        IsUpdatedAtField: fName === '__mj_UpdatedAt',
    }));
    return {
        Name: name,
        PrimaryKeys: [fields[0]],
        FirstPrimaryKey: fields[0],
        Fields: fields,
        TrustServerCacheCompletely: opts?.trustServerCacheCompletely ?? false,
        GetUserPermisions: () => ({ CanRead: canRead }),
    } as unknown as EntityInfo;
}

function makeRowEntity(info: EntityInfo, data: Record<string, unknown>, complete = true): BaseEntity {
    const state = { ...data };
    const obj = {
        EntityInfo: info,
        PrimaryKey: {
            ToString: () => `ID=${state['ID']}`,
            Equals: (other: { Values?: () => string; KeyValuePairs?: Array<{ Value: unknown }> }) => {
                const otherVal = other.KeyValuePairs?.[0]?.Value ?? other.Values?.();
                return String(otherVal).toLowerCase() === String(state['ID']).toLowerCase();
            },
        },
        Get: (f: string) => state[f],
        GetAll: () => ({ ...state }),
        HoldsEveryField: () => complete,
        LoadFromData: async (d: Record<string, unknown>) => {
            Object.assign(state, d);
            Object.assign(obj, d);
            return true;
        },
        ...state,
    };
    return obj as unknown as BaseEntity;
}

class ConsistencyTestEngine extends BaseEngine<ConsistencyTestEngine> {
    public _alpha: BaseEntity[] = [];
    public _beta: BaseEntity[] = [];
    public _dsSingle: Record<string, BaseEntity[]> = {};
    public _dsIndiv_Items: unknown[] = [];
    public AdditionalLoadingCalls = 0;
    public OnAdditionalLoading?: () => Promise<void>;
    public TestConfigs: Partial<BaseEnginePropertyConfig>[] = [];
    public TestProvider!: IMetadataProvider;
    public ThrowInResolveUser = false;

    public override async Config(forceRefresh = false, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Load(this.TestConfigs, provider ?? this.TestProvider, forceRefresh, contextUser ?? TEST_USER);
    }

    protected override async ResolveContextUser(contextUser?: UserInfo): Promise<void> {
        if (this.ThrowInResolveUser) {
            throw new Error('simulated resolve failure');
        }
        await super.ResolveContextUser(contextUser);
    }

    protected override async AdditionalLoading(): Promise<void> {
        this.AdditionalLoadingCalls++;
        if (this.OnAdditionalLoading) {
            await this.OnAdditionalLoading();
        }
    }

    public ReadConfig(prop: string): unknown[] {
        return this.GetConfigData(prop);
    }

    public EntryFor(prop: string) {
        return (this as unknown as {
            _dataMap: Map<string, { loadedSuccessfully: boolean; readDenied?: boolean; permissionDenied?: boolean; data: unknown[] }>;
        })._dataMap.get(prop);
    }

    public DatasetMappingCount(entityName: string): number {
        const map = (this as unknown as { _datasetItemMappings: Map<string, unknown[]> })._datasetItemMappings;
        return (map.get(entityName.toLowerCase()) ?? []).length;
    }

    public async LoadSingleEntityForTest(config: BaseEnginePropertyConfig): Promise<void> {
        await this.LoadSingleEntityConfig(config, TEST_USER, false);
    }

    public async LoadSingleDatasetForTest(config: BaseEnginePropertyConfig): Promise<void> {
        await this.LoadSingleDatasetConfig(config, TEST_USER, false);
    }

    public async EmitEventForTest(event: BaseEntityEvent): Promise<boolean> {
        return this.HandleIndividualBaseEntityEvent(event);
    }

    public CheckCanRefetchByKey(config: BaseEnginePropertyConfig, id: string): boolean {
        const keys = new Map([['ID=' + id, { KeyValuePairs: [{ FieldName: 'ID', Value: id }] }]]);
        return (this as unknown as { canRefetchRowsByKey(c: BaseEnginePropertyConfig, k: Map<string, unknown>): boolean })
            .canRefetchRowsByKey(config, keys);
    }
}

/** Keeps a lookup map rebuilt from the raw config array. */
class DerivedLookupEngine extends ConsistencyTestEngine {
    public AlphaByID = new Map<string, unknown>();

    protected SourceRows(): unknown[] {
        return this._alpha;
    }

    protected override async AdditionalLoading(): Promise<void> {
        const rows = this.SourceRows() as Array<{ ID: string }>;
        this.AlphaByID.clear();
        rows.forEach(row => this.AlphaByID.set(row.ID, row));
    }
}

/** Reads its rows through the guarded accessor instead of the raw array. */
class GuardedDerivedLookupEngine extends DerivedLookupEngine {
    protected override SourceRows(): unknown[] {
        return this.GetConfigData('_alpha');
    }
}

/** A provider whose entities return one row each, or a read denial once their name is in `denied`. */
function makeReadableProvider(entityNames: string[], denied: Set<string>) {
    const runView = vi.fn().mockImplementation(async (params: { EntityName: string }) => denied.has(params.EntityName)
        ? { Success: false, Results: [], ErrorMessage: 'read denied' }
        : { Success: true, Results: [{ ID: `${params.EntityName}-1`, Name: 'Row' }] });
    const provider = {
        ProviderType: ProviderType.Network,
        CurrentUser: TEST_USER,
        Entities: entityNames.map(name => makeEntityInfo(name)),
        EntityByName: (name: string) => entityNames.includes(name) ? makeEntityInfo(name, { canRead: !denied.has(name) }) : undefined,
        RunView: runView,
        RunViews: async (params: Array<{ EntityName: string }>) => Promise.all(params.map(p => runView(p))),
        GetRunViewsDatabaseStatus: async (params: unknown[]) => params.map(() => ({ Success: true, RowCount: 5, MaxUpdatedAt: null })),
    } as unknown as IMetadataProvider;
    return { provider, runView };
}

const ALPHA_CONFIG: Partial<BaseEnginePropertyConfig> = { Type: 'entity', EntityName: 'Alpha', PropertyName: '_alpha' };
const BETA_CONFIG: Partial<BaseEnginePropertyConfig> = { Type: 'entity', EntityName: 'Beta', PropertyName: '_beta' };

describe('BaseEngine constrained config and dataset state consistency', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        for (const engineClass of ['ConsistencyTestEngine', 'DerivedLookupEngine', 'GuardedDerivedLookupEngine']) {
            delete (GetGlobalObjectStore() as Record<string, unknown>)[`___SINGLETON__${engineClass}`];
        }
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('skips expiration timers and RefreshItem for constrained or read-denied configs', async () => {
        const alphaInfo = makeEntityInfo('Alpha', { canRead: true });
        const betaInfo = makeEntityInfo('Beta', { canRead: false });
        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'a1', Name: 'A1' }] });
        const runViewsSpy = vi.fn().mockResolvedValue([]);

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [alphaInfo, betaInfo],
            EntityByName: (name: string) => [alphaInfo, betaInfo].find(e => e.Name === name),
            RunView: runViewSpy,
            RunViews: runViewsSpy,
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [
            { Type: 'entity', EntityName: 'Alpha', PropertyName: '_alpha', Expiration: 1000 },
            { Type: 'entity', EntityName: 'Beta', PropertyName: '_beta', Expiration: 1000 },
        ];

        await engine.Config(true, TEST_USER, provider);

        expect(engine.IsPermissionConstrained).toBe(true);
        expect(vi.getTimerCount()).toBe(0);

        await engine.RefreshItem('_beta');
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(engine.EntryFor('_beta')?.permissionDenied).toBe(true);

        // Missing optional schema skips all with readDenied=true and must also arm zero timers
        delete (GetGlobalObjectStore() as Record<string, unknown>)['___SINGLETON__ConsistencyTestEngine'];
        const installedOnlyProvider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [alphaInfo],
            EntityByName: (name: string) => (name === 'Alpha' ? alphaInfo : undefined),
            RunView: runViewSpy,
            RunViews: runViewsSpy,
        } as unknown as IMetadataProvider;
        const missingSchemaEngine = new ConsistencyTestEngine();
        missingSchemaEngine.TestProvider = installedOnlyProvider;
        missingSchemaEngine.TestConfigs = [
            { Type: 'entity', EntityName: 'Alpha', PropertyName: '_alpha', Expiration: 1000 },
            { Type: 'entity', EntityName: 'MissingEntity', PropertyName: '_beta', Expiration: 1000 },
        ];

        await missingSchemaEngine.Config(true, TEST_USER, installedOnlyProvider);
        expect(vi.getTimerCount()).toBe(0);
        await missingSchemaEngine.RefreshItem('_beta');
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(missingSchemaEngine.EntryFor('_beta')?.readDenied).toBe(true);
    });

    it('clears previously loaded dataset properties and item mappings when dataset access is restricted', async () => {
        const tplInfo = makeEntityInfo('Templates', { canRead: true });
        let canReadTemplates = true;

        const datasetFetcher = vi.fn().mockImplementation(async (): Promise<DatasetResultType> => {
            if (!canReadTemplates) {
                return {
                    DatasetID: 'ds-1',
                    DatasetName: 'Templates_DS',
                    Success: false,
                    Status: 'User reader@example.com does not have read permissions on Templates',
                    LatestUpdateDate: new Date(),
                    Results: [],
                };
            }
            return {
                DatasetID: 'ds-1',
                DatasetName: 'Templates_DS',
                Success: true,
                Status: 'Success',
                LatestUpdateDate: new Date(),
                Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: 'Welcome' }] }],
            } as unknown as DatasetResultType;
        });

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [tplInfo],
            EntityByName: (name: string) => (name === 'Templates' ? makeEntityInfo('Templates', { canRead: canReadTemplates }) : undefined),
            GetAndCacheDatasetByName: datasetFetcher,
            GetDatasetByName: datasetFetcher,
            CacheDataset: vi.fn().mockResolvedValue(undefined),
            GetEntityObject: async () => makeRowEntity(tplInfo, { ID: '' }),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [
            {
                Type: 'dataset',
                DatasetName: 'Templates_DS',
                DatasetResultHandling: 'single_property',
                PropertyName: '_dsSingle',
                Entities: ['Templates'],
                AutoRefresh: true,
            },
            {
                Type: 'dataset',
                DatasetName: 'Templates_DS',
                DatasetResultHandling: 'individual_properties',
                PropertyName: '_dsIndiv',
                Entities: ['Templates'],
            },
        ];

        await engine.Config(true, TEST_USER, provider);
        expect(engine._dsSingle['Items']).toHaveLength(1);
        expect(engine._dsIndiv_Items).toHaveLength(1);
        expect(engine.DatasetMappingCount('Templates')).toBe(1);

        // Revoke read permission and reload -> both properties and mappings must be cleared
        canReadTemplates = false;
        await engine.Config(true, TEST_USER, provider);

        expect(engine._dsSingle['Items'] ?? []).toHaveLength(0);
        expect(engine._dsIndiv_Items).toEqual([]);
        expect(engine.DatasetMappingCount('Templates')).toBe(0);
    });

    it('advances committed generation on empty-loaded config updates so older refreshes do not overwrite them', async () => {
        let canReadAlpha = true;
        let resolveFirst!: (val: RunViewResult) => void;
        let callCount = 0;

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [makeEntityInfo('Alpha', { canRead: true })],
            EntityByName: () => makeEntityInfo('Alpha', { canRead: canReadAlpha }),
            RunView: vi.fn().mockImplementation(() => {
                callCount++;
                if (callCount === 1) {
                    return new Promise<RunViewResult>(resolve => {
                        resolveFirst = resolve;
                    });
                }
                return Promise.resolve({
                    Success: false,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: 'read denied',
                    UserViewRunID: '',
                });
            }),
        } as unknown as IMetadataProvider;

        const alphaConfig = new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Alpha',
            PropertyName: '_alpha',
        });

        const engine = new ConsistencyTestEngine();
        (engine as unknown as { _provider: IMetadataProvider; _contextUser: UserInfo; _metadataConfigs: BaseEnginePropertyConfig[] })._provider = provider;
        (engine as unknown as { _contextUser: UserInfo })._contextUser = TEST_USER;
        (engine as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = [alphaConfig];

        const olderRefresh = engine.LoadSingleEntityForTest(alphaConfig);

        // Newer refresh runs after read access becomes false and commits empty-loaded state
        canReadAlpha = false;
        await engine.LoadSingleEntityForTest(alphaConfig);
        expect(engine.EntryFor('_alpha')?.readDenied).toBe(true);
        expect(engine._alpha).toEqual([]);

        // Older refresh resolves later with pre-change rows -> must be dropped
        resolveFirst({
            Success: true,
            Results: [{ ID: 'stale-1', Name: 'Stale' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
        await olderRefresh;

        expect(engine._alpha).toEqual([]);
        expect(engine.EntryFor('_alpha')?.readDenied).toBe(true);
    });

    it('keeps IsPermissionConstrained consistent with _dataMap on failed reloads and runs AdditionalLoading when constrained', async () => {
        const alphaInfo = makeEntityInfo('Alpha', { canRead: false });
        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [alphaInfo],
            EntityByName: () => alphaInfo,
            RunViews: vi.fn().mockResolvedValue([]),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [{ Type: 'entity', EntityName: 'Alpha', PropertyName: '_alpha' }];

        await engine.Config(true, TEST_USER, provider);
        expect(engine.IsPermissionConstrained).toBe(true);
        expect(engine.AdditionalLoadingCalls).toBe(1);
        expect(() => engine.ReadConfig('_alpha')).toThrow(PermissionConstrainedError);

        // Next forced reload throws before CheckPermissionsOrSkipAll -> constrained state must remain intact
        engine.ThrowInResolveUser = true;
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await engine.Config(true, TEST_USER, provider);

        expect(engine.IsPermissionConstrained).toBe(true);
        expect(engine.PermissionConstrainedEntities).toEqual(['Alpha']);
        expect(() => engine.ReadConfig('_alpha')).toThrow(PermissionConstrainedError);
    });

    it('guards dataset loads against hydration blind spots, duplicate mappings, concurrent stale overwrites, and incomplete saved rows', async () => {
        const tplInfo = makeEntityInfo('Templates', { canRead: true, fields: ['ID', 'Name', 'SecretCol'] });
        let datasetVersion = 1;
        let releaseHydration1!: () => void;
        let hydration1Blocked = false;
        let datasetFetchCount = 0;

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [tplInfo],
            EntityByName: () => tplInfo,
            GetAndCacheDatasetByName: vi.fn().mockImplementation(async () => {
                datasetFetchCount++;
                const ver = datasetVersion;
                return {
                    DatasetID: 'ds-1',
                    DatasetName: 'Templates_DS',
                    Success: true,
                    Status: 'Success',
                    LatestUpdateDate: new Date(),
                    Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: `V${ver}`, SecretCol: `S${ver}` }] }],
                };
            }),
            GetDatasetByName: vi.fn().mockImplementation(async () => {
                datasetFetchCount++;
                const ver = datasetVersion;
                return {
                    DatasetID: 'ds-1',
                    DatasetName: 'Templates_DS',
                    Success: true,
                    Status: 'Success',
                    LatestUpdateDate: new Date(),
                    Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: `V${ver}`, SecretCol: `S${ver}` }] }],
                };
            }),
            CacheDataset: vi.fn().mockResolvedValue(undefined),
            GetEntityObject: vi.fn().mockImplementation(async () => {
                if (hydration1Blocked) {
                    hydration1Blocked = false;
                    await new Promise<void>(resolve => {
                        releaseHydration1 = resolve;
                    });
                }
                return makeRowEntity(tplInfo, { ID: '' });
            }),
        } as unknown as IMetadataProvider;

        const dsConfig = new BaseEnginePropertyConfig({
            Type: 'dataset',
            DatasetName: 'Templates_DS',
            DatasetResultHandling: 'single_property',
            PropertyName: '_dsSingle',
            AutoRefresh: true,
        });

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [dsConfig];
        await engine.Config(true, TEST_USER, provider);
        expect(engine.DatasetMappingCount('Templates')).toBe(1);

        // Start a slow reload (V1) and pause mid-hydration: mappings must remain present (no blind spot)
        hydration1Blocked = true;
        const slowReload = engine.LoadSingleDatasetForTest(dsConfig);
        await Promise.resolve();
        await Promise.resolve();
        expect(engine.DatasetMappingCount('Templates')).toBe(1);

        // Newer reload (V2) completes while V1 is paused
        datasetVersion = 2;
        await engine.LoadSingleDatasetForTest(dsConfig);
        expect(engine._dsSingle['Items'][0].Get('Name')).toBe('V2');
        expect(engine.DatasetMappingCount('Templates')).toBe(1);

        // Older slow reload (V1) finishes -> must not overwrite V2 or duplicate mappings
        releaseHydration1();
        await slowReload;
        expect(engine._dsSingle['Items'][0].Get('Name')).toBe('V2');
        expect(engine.DatasetMappingCount('Templates')).toBe(1);

        // Incomplete saved row (HoldsEveryField() === false) must reload dataset rather than caching partial row in place
        const fetchesBeforeIncomplete = datasetFetchCount;
        datasetVersion = 3;
        const incompleteEntity = makeRowEntity(tplInfo, { ID: 't1', Name: 'PartialOnly' }, false);
        await engine.EmitEventForTest({
            baseEntity: incompleteEntity,
            type: 'save',
            payload: null,
        } as BaseEntityEvent);

        expect(datasetFetchCount).toBeGreaterThan(fetchesBeforeIncomplete);
        expect(engine._dsSingle['Items'][0].Get('Name')).toBe('V3');
        expect(engine._dsSingle['Items'][0].Get('SecretCol')).toBe('S3');
    });

    it('preserves readDenied marker during remote invalidation and prevents partial table promotion', async () => {
        const alphaInfo = makeEntityInfo('Alpha', { canRead: true });
        const runViewSpy = vi.fn().mockResolvedValue({
            Success: true,
            Results: [makeRowEntity(alphaInfo, { ID: 'a1', Name: 'Row 1' })],
        });

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [alphaInfo],
            EntityByName: (name: string) => (name === 'Alpha' ? alphaInfo : undefined),
            RunView: runViewSpy,
            RunViews: vi.fn().mockResolvedValue([]),
            GetEntityObject: async () => makeRowEntity(alphaInfo, { ID: '' }),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [
            { Type: 'entity', EntityName: 'Alpha', PropertyName: '_alpha', AutoRefresh: true },
            { Type: 'entity', EntityName: 'UninstalledEntity', PropertyName: '_beta', AutoRefresh: true },
        ];

        await engine.Config(true, TEST_USER, provider);
        expect(engine.IsPermissionConstrained).toBe(false);
        expect(engine.EntryFor('_alpha')?.readDenied).toBe(true);
        expect(engine.IsPropertyLoaded('_alpha')).toBe(false);

        const alphaConfig = engine.ReadonlyConfigs[0];
        expect(engine.CheckCanRefetchByKey(alphaConfig, 'a1')).toBe(false);

        // Remote invalidate without record data must not refetch or clear readDenied
        await engine.EmitEventForTest({
            type: 'remote-invalidate',
            entityName: 'Alpha',
            payload: {
                action: 'save',
                primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'a1' }]),
            },
        } as unknown as BaseEntityEvent);

        expect(runViewSpy).not.toHaveBeenCalled();
        expect(engine.EntryFor('_alpha')?.readDenied).toBe(true);
        expect(engine.IsPropertyLoaded('_alpha')).toBe(false);
    });

    it('does not reload or overwrite constrained configs during an in-flight SweepAgainstDatabase', async () => {
        let canReadBeta = true;
        let resolveStatus!: (statuses: RunViewDatabaseStatus[]) => void;
        const runViewSpy = vi.fn().mockResolvedValue({
            Success: true,
            Results: [{ ID: 'a1', Name: 'Reloaded' }],
        });

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [
                makeEntityInfo('Alpha', { canRead: true, trustServerCacheCompletely: false }),
                makeEntityInfo('Beta', { canRead: true, trustServerCacheCompletely: false }),
            ],
            EntityByName: (name: string) => {
                if (name === 'Alpha') return makeEntityInfo('Alpha', { canRead: true, trustServerCacheCompletely: false });
                if (name === 'Beta') return makeEntityInfo('Beta', { canRead: canReadBeta, trustServerCacheCompletely: false });
                return undefined;
            },
            RunView: runViewSpy,
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [{ ID: 'a1', Name: 'A1' }] },
                { Success: true, Results: [{ ID: 'b1', Name: 'B1' }] },
            ]),
            GetRunViewsDatabaseStatus: vi.fn().mockImplementation(
                () => new Promise<RunViewDatabaseStatus[]>(resolve => {
                    resolveStatus = resolve;
                })
            ),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [
            { Type: 'entity', EntityName: 'Alpha', PropertyName: '_alpha' },
            { Type: 'entity', EntityName: 'Beta', PropertyName: '_beta' },
        ];

        await engine.Config(true, TEST_USER, provider);
        expect(engine.Loaded).toBe(true);
        expect(engine.IsPermissionConstrained).toBe(false);

        // Start sweep; pause at GetRunViewsDatabaseStatus
        const sweepPromise = engine.SweepAgainstDatabase();
        await Promise.resolve();

        // Mid-sweep: Beta becomes unreadable and Config(true) marks engine constrained
        canReadBeta = false;
        await engine.Config(true, TEST_USER, provider);
        expect(engine.IsPermissionConstrained).toBe(true);
        expect(engine.EntryFor('_alpha')?.permissionDenied).toBe(true);

        // Status resolves reporting row counts that differ from empty []
        resolveStatus([
            { Success: true, RowCount: 5, MaxUpdatedAt: null },
            { Success: true, RowCount: 5, MaxUpdatedAt: null },
        ]);
        const sweepResult = await sweepPromise;

        expect(sweepResult.Reloaded).toEqual([]);
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(engine.IsPermissionConstrained).toBe(true);
        expect(engine.EntryFor('_alpha')?.permissionDenied).toBe(true);
        expect(engine._alpha).toEqual([]);
    });

    it('serializes applyDatasetItemMutations so an earlier save hydration cannot resurrect a subsequent delete', async () => {
        const tplInfo = makeEntityInfo('Templates', { canRead: true, fields: ['ID', 'Name'] });
        let releaseSaveHydration!: () => void;
        let pauseNextHydration = false;

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [tplInfo],
            EntityByName: () => tplInfo,
            GetAndCacheDatasetByName: vi.fn().mockResolvedValue({
                DatasetID: 'ds-1',
                DatasetName: 'Templates_DS',
                Success: true,
                Status: 'Success',
                LatestUpdateDate: new Date(),
                Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: 'Initial' }] }],
            }),
            GetDatasetByName: vi.fn().mockResolvedValue({
                DatasetID: 'ds-1',
                DatasetName: 'Templates_DS',
                Success: true,
                Status: 'Success',
                LatestUpdateDate: new Date(),
                Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: 'Initial' }] }],
            }),
            CacheDataset: vi.fn().mockResolvedValue(undefined),
            GetEntityObject: vi.fn().mockImplementation(async () => {
                if (pauseNextHydration) {
                    pauseNextHydration = false;
                    await new Promise<void>(resolve => {
                        releaseSaveHydration = resolve;
                    });
                }
                return makeRowEntity(tplInfo, { ID: '' });
            }),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [
            {
                Type: 'dataset',
                DatasetName: 'Templates_DS',
                DatasetResultHandling: 'single_property',
                PropertyName: '_dsSingle',
                AutoRefresh: true,
            },
        ];
        await engine.Config(true, TEST_USER, provider);
        expect(engine._dsSingle['Items']).toHaveLength(1);

        // Start a save event whose hydration awaits, then immediately fire a delete event for the same PK
        pauseNextHydration = true;
        const savedRow = makeRowEntity(tplInfo, { ID: 't1', Name: 'UpdatedBeforeDelete' }, true);
        const saveEventPromise = engine.EmitEventForTest({
            baseEntity: savedRow,
            type: 'save',
            payload: null,
        } as BaseEntityEvent);
        await Promise.resolve();

        const deleteEventPromise = engine.EmitEventForTest({
            baseEntity: savedRow,
            type: 'delete',
            payload: { OldValues: { ID: 't1', Name: 'UpdatedBeforeDelete' } },
        } as BaseEntityEvent);

        releaseSaveHydration();
        await Promise.all([saveEventPromise, deleteEventPromise]);

        // Delete happened after save, so the row must NOT be resurrected
        expect(engine._dsSingle['Items']).toHaveLength(0);
    });

    it.each([
        ['raw arrays', DerivedLookupEngine],
        ['GetConfigData', GuardedDerivedLookupEngine],
    ])('empties derived lookups built from %s when a forced reload finds access revoked', async (_source, EngineClass) => {
        const denied = new Set<string>();
        const { provider } = makeReadableProvider(['Alpha'], denied);
        const engine = new EngineClass();
        engine.TestProvider = provider;
        engine.TestConfigs = [ALPHA_CONFIG];
        await engine.Config(true);
        expect([...engine.AlphaByID.keys()]).toEqual(['Alpha-1']);

        denied.add('Alpha');
        await engine.Config(true);

        expect(engine.IsPermissionConstrained).toBe(true);
        expect([...engine.AlphaByID.keys()]).toEqual([]);
        expect(() => engine.ReadConfig('_alpha')).toThrow(PermissionConstrainedError);
    });

    it.each([
        ['RefreshAllItems', (engine: DerivedLookupEngine): Promise<unknown> => engine.RefreshAllItems()],
        ['SweepAgainstDatabase', (engine: DerivedLookupEngine): Promise<unknown> => engine.SweepAgainstDatabase()],
    ])('empties derived lookups when %s finds access revoked', async (_path, reload) => {
        const denied = new Set<string>();
        const { provider } = makeReadableProvider(['Alpha'], denied);
        const engine = new DerivedLookupEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [ALPHA_CONFIG];
        await engine.Config(true);
        expect([...engine.AlphaByID.keys()]).toEqual(['Alpha-1']);

        denied.add('Alpha');
        await reload(engine);

        expect(engine._alpha).toEqual([]);
        expect([...engine.AlphaByID.keys()]).toEqual([]);
    });

    it.each([
        ['is denied', ['Alpha', 'Beta']],
        ['is not installed', ['Alpha']],
    ])('RefreshItem loads a readable property when the entity of another property %s', async (_state, installed) => {
        const { provider, runView } = makeReadableProvider(installed, new Set(['Beta']));
        const engine = new GuardedDerivedLookupEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [{ ...ALPHA_CONFIG, Expiration: 1000 }, BETA_CONFIG];
        await engine.Config(true);
        const observed: number[] = [];
        engine.ObserveProperty('_alpha').subscribe(rows => observed.push(rows.length));

        await engine.RefreshItem('_beta');
        expect(runView).not.toHaveBeenCalled();

        await engine.RefreshItem('_alpha');
        expect(engine.ReadConfig('_alpha')).toHaveLength(1);
        expect([...engine.AlphaByID.keys()]).toEqual(['Alpha-1']);
        expect(observed).toEqual([0, 1]);

        // The refreshed property keeps its timed refresh; the denied one is never read.
        await vi.advanceTimersByTimeAsync(1000);
        expect(runView.mock.calls.map(([params]) => params.EntityName)).toEqual(['Alpha', 'Alpha']);
    });

    it('serializes AdditionalLoading during reloadDatasetConfigsForEvent so an older rebuild cannot leave derived state stale', async () => {
        const tplInfo = makeEntityInfo('Templates', { canRead: true, fields: ['ID', 'Name', 'SecretCol'] });
        let datasetVersion = 'V1';
        let notifyV2Fetched!: () => void;
        const v2Fetched = new Promise<void>(resolve => {
            notifyV2Fetched = resolve;
        });

        const buildDatasetResult = (): DatasetResultType => ({
            DatasetID: 'ds-1',
            DatasetName: 'Templates_DS',
            Success: true,
            Status: 'Success',
            LatestUpdateDate: new Date(),
            Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: datasetVersion, SecretCol: `S-${datasetVersion}` }] }],
        } as unknown as DatasetResultType);

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [tplInfo],
            EntityByName: () => tplInfo,
            GetAndCacheDatasetByName: vi.fn().mockImplementation(async () => buildDatasetResult()),
            GetDatasetByName: vi.fn().mockImplementation(async () => {
                const res = buildDatasetResult();
                if (datasetVersion === 'V2-newer') {
                    notifyV2Fetched();
                }
                return res;
            }),
            CacheDataset: vi.fn().mockResolvedValue(undefined),
            GetEntityObject: vi.fn().mockImplementation(async () => makeRowEntity(tplInfo, { ID: '' })),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [
            {
                Type: 'dataset',
                DatasetName: 'Templates_DS',
                DatasetResultHandling: 'single_property',
                PropertyName: '_dsSingle',
                AutoRefresh: true,
            },
        ];

        let derivedName = '';
        let activeAdditionalLoading = 0;
        let maxConcurrentAdditionalLoading = 0;
        let pauseNextRebuild = false;
        let olderRebuildStarted!: () => void;
        const olderRebuildStartedPromise = new Promise<void>(resolve => {
            olderRebuildStarted = resolve;
        });
        let releaseOlderRebuild!: () => void;

        engine.OnAdditionalLoading = async () => {
            activeAdditionalLoading++;
            maxConcurrentAdditionalLoading = Math.max(maxConcurrentAdditionalLoading, activeAdditionalLoading);
            try {
                const snapshot = String(engine._dsSingle['Items']?.[0]?.Get('Name') ?? '');
                if (pauseNextRebuild) {
                    pauseNextRebuild = false;
                    olderRebuildStarted();
                    await new Promise<void>(resolve => {
                        releaseOlderRebuild = resolve;
                    });
                }
                derivedName = snapshot;
            } finally {
                activeAdditionalLoading--;
            }
        };

        await engine.Config(true, TEST_USER, provider);
        expect(derivedName).toBe('V1');
        expect(maxConcurrentAdditionalLoading).toBe(1);

        // Trigger an in-flight derived-state rebuild via a complete save event and pause inside AdditionalLoading
        pauseNextRebuild = true;
        const completeSave = makeRowEntity(tplInfo, { ID: 't1', Name: 'V1-older', SecretCol: 'S-V1' }, true);
        const olderEventPromise = engine.EmitEventForTest({
            baseEntity: completeSave,
            type: 'save',
            payload: null,
        } as BaseEntityEvent);
        await olderRebuildStartedPromise;

        // While the older rebuild is still running, fire an incomplete save event that triggers reloadDatasetConfigsForEvent
        datasetVersion = 'V2-newer';
        const incompleteSave = makeRowEntity(tplInfo, { ID: 't1', Name: 'PartialOnly' }, false);
        const reloadEventPromise = engine.EmitEventForTest({
            baseEntity: incompleteSave,
            type: 'save',
            payload: null,
        } as BaseEntityEvent);

        await v2Fetched;
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }

        releaseOlderRebuild();
        await Promise.all([olderEventPromise, reloadEventPromise]);

        expect(maxConcurrentAdditionalLoading).toBe(1);
        expect(engine._dsSingle['Items'][0].Get('Name')).toBe('V2-newer');
        expect(derivedName).toBe('V2-newer');
    });

    it('skips dynamically removed dataset configs during reloadDatasetConfigsForEvent', async () => {
        const tplInfo = makeEntityInfo('Templates', { canRead: true, fields: ['ID', 'Name', 'SecretCol'] });
        let releaseReloadFetch!: (res: DatasetResultType) => void;
        let reloadFetchStarted!: () => void;
        const reloadFetchStartedPromise = new Promise<void>(resolve => {
            reloadFetchStarted = resolve;
        });

        const initialResult: DatasetResultType = {
            DatasetID: 'ds-dyn',
            DatasetName: 'Templates_DS',
            Success: true,
            Status: 'Success',
            LatestUpdateDate: new Date(),
            Results: [{ Code: 'Items', EntityName: 'Templates', Results: [{ ID: 't1', Name: 'V1', SecretCol: 'S1' }] }],
        } as unknown as DatasetResultType;

        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: TEST_USER,
            Entities: [tplInfo],
            EntityByName: () => tplInfo,
            GetAndCacheDatasetByName: vi.fn().mockResolvedValue(initialResult),
            GetDatasetByName: vi.fn().mockImplementation(
                () => new Promise<DatasetResultType>(resolve => {
                    releaseReloadFetch = resolve;
                    reloadFetchStarted();
                })
            ),
            CacheDataset: vi.fn().mockResolvedValue(undefined),
            GetEntityObject: vi.fn().mockImplementation(async () => makeRowEntity(tplInfo, { ID: '' })),
        } as unknown as IMetadataProvider;

        const engine = new ConsistencyTestEngine();
        engine.TestProvider = provider;
        engine.TestConfigs = [];
        await engine.Config(true, TEST_USER, provider);

        await engine.AddDynamicConfig(
            new BaseEnginePropertyConfig({
                Type: 'dataset',
                DatasetName: 'Templates_DS',
                DatasetResultHandling: 'single_property',
                PropertyName: '_dsDynamic',
                AutoRefresh: true,
            }),
            TEST_USER
        );

        const emissions: unknown[] = [];
        engine.ObserveProperty('_dsDynamic').subscribe(val => emissions.push(val));
        const callsBeforeReload = engine.AdditionalLoadingCalls;
        const emissionsBeforeReload = emissions.length;

        const incompleteSave = makeRowEntity(tplInfo, { ID: 't1', Name: 'PartialOnly' }, false);
        const reloadPromise = engine.EmitEventForTest({
            baseEntity: incompleteSave,
            type: 'save',
            payload: null,
        } as BaseEntityEvent);

        await reloadFetchStartedPromise;
        engine.RemoveDynamicConfig('_dsDynamic');
        releaseReloadFetch(initialResult);
        await reloadPromise;

        expect(engine.AdditionalLoadingCalls).toBe(callsBeforeReload);
        expect(emissions.length).toBe(emissionsBeforeReload);
    });
});
