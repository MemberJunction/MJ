import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { BaseEngine, BaseEnginePropertyConfig, EngineDataChangeEvent, RemoteInvalidatePayload } from '../generic/baseEngine';
import { BaseEntityEvent } from '../generic/baseEntity';
import { BaseEngineRegistry } from '../generic/baseEngineRegistry';
import { IMetadataProvider, RunViewResult } from '../generic/interfaces';
import { CacheChangedEvent, LocalCacheManager } from '../generic/localCacheManager';
import { UserInfo } from '../generic/securityInfo';
import { RunView, RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

interface Row {
    ID: string;
    Name: string;
    Version?: number;
}

function makeProvider(entityName = 'Items'): IMetadataProvider {
    const idField = { Name: 'ID', NeedsQuotes: true, IsUniqueIdentifier: false };
    return {
        InstanceConnectionString: 'mssql://conn-evict:1433/MJ',
        EntityByName: (name: string) =>
            name.toLowerCase() === entityName.toLowerCase()
                ? {
                      Name: entityName,
                      PrimaryKeys: [idField],
                      FirstPrimaryKey: idField,
                      Fields: [idField],
                      FieldByName: (f: string) => (f === 'ID' ? idField : undefined),
                  }
                : undefined,
        GetEntityObject: async () => ({
            data: {} as Record<string, unknown>,
            LoadFromData(d: Record<string, unknown>) { this.data = d; return true; },
            Save: async () => true,
        }),
    } as unknown as IMetadataProvider;
}

class ExternalDeltaEngine extends BaseEngine<ExternalDeltaEngine> {
    public _items: Row[] = [];
    public _dyn: Row[] = [];
    public provider: IMetadataProvider = makeProvider();
    public loadSingleCalls = 0;
    public loadSingleHook: ((config: BaseEnginePropertyConfig, bypassCache: boolean) => Promise<void>) | null = null;

    public async Config(): Promise<void> {}

    public override get ProviderToUse(): IMetadataProvider {
        return this.provider;
    }

    public SetConfigs(configs: BaseEnginePropertyConfig[]): void {
        (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = configs;
    }

    public Seed(config: BaseEnginePropertyConfig, rows: Row[]): void {
        (this as unknown as Record<string, unknown>)[config.PropertyName] = rows;
        (this as unknown as { _dataMap: Map<string, unknown> })._dataMap.set(config.PropertyName, {
            entityName: config.EntityName,
            data: rows,
            loadedSuccessfully: true,
        });
    }

    public HandleRemote(event: BaseEntityEvent): Promise<boolean> {
        return this.HandleRemoteInvalidateEvent(event);
    }

    public OnCacheChange(config: BaseEnginePropertyConfig, event: CacheChangedEvent): Promise<void> {
        return this.OnExternalCacheChange(config, event);
    }

    public RunSingleEntityLoad(config: BaseEnginePropertyConfig): Promise<void> {
        return this.LoadSingleEntityConfig(config, {} as UserInfo, true);
    }

    protected override AutoRefreshConfigsForEntity(entityName: string): BaseEnginePropertyConfig[] {
        const all = [
            ...(this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs,
            ...Array.from((this as unknown as { _dynamicConfigs: Map<string, BaseEnginePropertyConfig> })._dynamicConfigs.values()),
        ];
        return all.filter(c => c.EntityName?.toLowerCase() === entityName.toLowerCase());
    }

    protected override async LoadSingleConfig(config: BaseEnginePropertyConfig, contextUser: UserInfo, bypassCache: boolean = false, suppressEmit: boolean = false): Promise<void> {
        this.loadSingleCalls++;
        if (this.loadSingleHook) {
            return await this.loadSingleHook(config, bypassCache);
        }
        return super.LoadSingleConfig(config, contextUser, bypassCache, suppressEmit);
    }
}

function remoteKeyEvent(id: string): BaseEntityEvent {
    const payload: RemoteInvalidatePayload = {
        action: 'save',
        primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: id }]),
        sourceServerId: 'peer',
        timestamp: new Date().toISOString(),
    };
    return { type: 'remote-invalidate', entityName: 'Items', payload, baseEntity: null };
}

describe('BaseEngine external delta, coalesced reloads, and dynamic config removal fixes', () => {
    const SHIPPED_DELAY = BaseEngine.ExternalChangeFollowUpDelayMs;

    beforeEach(async () => {
        BaseEngine.ExternalChangeFollowUpDelayMs = 0;
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        BaseEngineRegistry.Instance.Reset();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        BaseEngine.ExternalChangeFollowUpDelayMs = SHIPPED_DELAY;
    });

    it('BE-S7-01: runExternalChangeReloads preserves failed round keys and bypassCache when reload.Again is set', async () => {
        const engine = new ExternalDeltaEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true, ResultType: 'simple' });
        engine.SetConfigs([cfg]);
        engine.Seed(cfg, [
            { ID: 'k1', Name: 'v1' },
            { ID: 'k2', Name: 'v1' },
        ]);

        const seenFilters: string[] = [];
        let call = 0;
        let releaseFirst!: () => void;
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams): Promise<RunViewResult> => {
            call++;
            seenFilters.push(params.ExtraFilter ?? '');
            if (call === 1) {
                await new Promise<void>(r => { releaseFirst = r; });
                // Keyed refetch fails -> triggers LoadSingleConfig fallback
                return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'transient', UserViewRunID: '' };
            }
            if (call === 2) {
                // Fallback full reload for round 1 throws!
                throw new Error('db connection dropped');
            }
            // Round 2 should include k1 AND k2 (or run a full reload covering both)
            return {
                Success: true,
                Results: [
                    { ID: 'k1', Name: 'v2' },
                    { ID: 'k2', Name: 'v2' },
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });

        const p1 = engine.HandleRemote(remoteKeyEvent('k1'));
        await Promise.resolve();
        await Promise.resolve();

        // While round 1 is in flight, k2 arrives
        const p2 = engine.HandleRemote(remoteKeyEvent('k2'));
        releaseFirst();
        await Promise.all([p1, p2]);

        // Round 2 must NOT have dropped k1!
        const lastFilter = seenFilters[seenFilters.length - 1];
        expect(lastFilter.includes("'k1'") || lastFilter === '').toBe(true);
        expect(engine._items.find(r => r.ID === 'k1')?.Name).toBe('v2');
        expect(engine._items.find(r => r.ID === 'k2')?.Name).toBe('v2');
    });

    it('BE-S7-02: row_delta falls back to reload instead of silently dropping when concurrent full refresh starts during materialization and throws', async () => {
        const engine = new ExternalDeltaEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);

        let releaseMat!: () => void;
        let blockFirst = true;
        engine.provider = {
            ...makeProvider(),
            GetEntityObject: async () => {
                if (blockFirst) {
                    blockFirst = false;
                    await new Promise<void>(r => { releaseMat = r; });
                }
                return {
                    data: {} as Record<string, unknown>,
                    LoadFromData(d: Record<string, unknown>) { this.data = d; return true; },
                    Save: async () => true,
                };
            },
        } as unknown as IMetadataProvider;

        engine.Seed(cfg, [{ ID: '1', Name: 'v1' }]);

        let releaseRefresh!: () => void;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            await new Promise<void>(r => { releaseRefresh = r; });
            throw new Error('concurrent refresh exploded');
        });

        const deltaEvent: CacheChangedEvent = {
            CacheKey: 'k',
            Category: 'RunViewCache',
            Action: 'row_delta',
            Timestamp: Date.now(),
            Data: JSON.stringify({
                primaryKeyFields: ['ID'],
                upsertedRows: [{ ID: '1', Name: 'v2' }],
                deletedPrimaryKeys: [],
                rowCount: 1,
                maxUpdatedAt: '2026-01-02T00:00:00.000Z',
            }),
        };

        const deltaPromise = engine.OnCacheChange(cfg, deltaEvent);
        await Promise.resolve();
        await Promise.resolve();

        // Concurrent full refresh starts and throws
        const refreshPromise = engine.RunSingleEntityLoad(cfg).catch(() => undefined);
        await Promise.resolve();
        releaseRefresh();
        await refreshPromise;

        // Now delta finishes materializing; it must trigger fallback reload instead of silent 'superseded'
        let fallbackCalled = false;
        engine.loadSingleHook = async () => { fallbackCalled = true; };
        releaseMat();
        await deltaPromise;

        expect(fallbackCalled).toBe(true);
    });

    it('BE-S7-05 / ENG-LC-06 / TIMER-02: RemoveDynamicConfig is never resurrected by racing RefetchConfigRowsByKey or LoadSingleEntityConfig', async () => {
        vi.useFakeTimers();
        const engine = new ExternalDeltaEngine();
        const dynCfg = new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Items',
            PropertyName: '_dyn',
            AutoRefresh: true,
            ResultType: 'simple',
            Expiration: 5000,
        });

        let releaseInFlight!: () => void;
        let call = 0;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            call++;
            if (call === 1) {
                // Initial AddDynamicConfig load
                return { Success: true, Results: [{ ID: '1', Name: 'v1' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            // Racing keyed refetch / reload
            await new Promise<void>(r => { releaseInFlight = r; });
            return { Success: true, Results: [{ ID: '1', Name: 'v2' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        });

        await engine.AddDynamicConfig(dynCfg);
        expect(engine.DataMapEntries.has('_dyn')).toBe(true);

        const refetchPromise = engine.HandleRemote(remoteKeyEvent('1'));
        await Promise.resolve();
        await Promise.resolve();

        // Remove dynamic config while refetch is in flight
        engine.RemoveDynamicConfig('_dyn');

        releaseInFlight();
        await refetchPromise;

        // Must stay removed: not in _dataMap, no resurrected expiration timer
        expect(engine.DataMapEntries.has('_dyn')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('BE-S7-06: OnExternalCacheChange catches reloadAfterExternalChange rejections instead of producing unhandled promise rejections', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const engine = new ExternalDeltaEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);

        engine.loadSingleHook = async () => {
            throw new Error('db offline');
        };

        // Must resolve cleanly (no rejection) even when reload throws
        await expect(
            engine.OnCacheChange(cfg, { CacheKey: 'k', Category: 'RunViewCache', Action: 'removed', Timestamp: Date.now() })
        ).resolves.toBeUndefined();
    });

    it('BE-S7-07: RefetchConfigRowsByKey commits this[prop] and _dataMap BEFORE emitting NotifyDataChange', async () => {
        const engine = new ExternalDeltaEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true, ResultType: 'simple' });
        engine.SetConfigs([cfg]);
        engine.Seed(cfg, [{ ID: '1', Name: 'v1' }]);

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [{ ID: '1', Name: 'v2' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });

        let propVersionSeenDuringNotify: string | undefined;
        let dataMapVersionSeenDuringNotify: string | undefined;
        const sub = engine.DataChange$.subscribe((_e: EngineDataChangeEvent) => {
            propVersionSeenDuringNotify = engine._items[0]?.Name;
            dataMapVersionSeenDuringNotify = (engine.DataMapEntries.get('_items')?.data[0] as Row | undefined)?.Name;
        });

        await engine.HandleRemote(remoteKeyEvent('1'));
        sub.unsubscribe();

        expect(propVersionSeenDuringNotify).toBe('v2');
        expect(dataMapVersionSeenDuringNotify).toBe('v2');
    });

    it('BE-S7-09: OnExternalCacheChange("set") commits materialized rows when a superseding full refresh throws before committing', async () => {
        const engine = new ExternalDeltaEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true, ResultType: 'simple' });
        engine.SetConfigs([cfg]);
        engine.Seed(cfg, [{ ID: '1', Name: 'v1' }]);

        let releaseConcurrentRefresh!: () => void;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            await new Promise<void>(r => { releaseConcurrentRefresh = r; });
            throw new Error('concurrent refresh failed');
        });

        const setEvent: CacheChangedEvent = {
            CacheKey: 'k',
            Category: 'RunViewCache',
            Action: 'set',
            Timestamp: Date.now(),
            Data: JSON.stringify({ results: [{ ID: '1', Name: 'v2' }], totalRowCount: 1 }),
        };

        const setPromise = engine.OnCacheChange(cfg, setEvent);
        // Start a superseding full refresh before setEvent finishes yielding/materializing
        const refreshPromise = engine.RunSingleEntityLoad(cfg).catch(() => undefined);
        await Promise.resolve();
        releaseConcurrentRefresh();
        await Promise.all([refreshPromise, setPromise]);

        // Because the superseding refresh threw without committing, setEvent's valid v2 payload must commit
        expect(engine._items[0]?.Name).toBe('v2');
    });

    it('BE-S7-11: RemoveConnectionInstances unsubscribes LocalCacheManager change callbacks, clears timers, and unregisters evicted engine', async () => {
        vi.useFakeTimers();
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);

        class EvictableEngine extends BaseEngine<EvictableEngine> {
            public _items: Row[] = [];
            public externalChangeCalls = 0;
            public async Config(): Promise<void> {}
            public InitForTest(provider: IMetadataProvider): void {
                this.SetProvider(provider);
                const cfg = new BaseEnginePropertyConfig({
                    Type: 'entity',
                    EntityName: 'Items',
                    PropertyName: '_items',
                    Expiration: 5000,
                });
                (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = [cfg];
                this.HandleSingleViewResult(cfg, { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' });
                this.RegisterCacheChangeCallbacks([cfg]);
                BaseEngineRegistry.Instance.RegisterEngine(this);
            }
            protected override async OnExternalCacheChange(): Promise<void> {
                this.externalChangeCalls++;
            }
        }

        delete GetGlobalObjectStore()['___SINGLETON__EvictableEngine'];
        const connKey = 'mssql://evict-only:1433/MJ';
        const provider = { ...makeProvider(), InstanceConnectionString: connKey } as unknown as IMetadataProvider;
        const engine = BaseEngine.GetProviderInstance(provider, EvictableEngine) as EvictableEngine;
        const timersBefore = vi.getTimerCount();
        engine.InitForTest(provider);

        expect(vi.getTimerCount()).toBe(timersBefore + 1);
        expect(BaseEngineRegistry.Instance.GetAllEngines()).toContain(engine);

        BaseEngine.RemoveConnectionInstances(connKey);

        // Expiration timers cleared, unregistered from registry, and cache callbacks unsubscribed
        expect(vi.getTimerCount()).toBe(timersBefore);
        expect(BaseEngineRegistry.Instance.GetAllEngines()).not.toContain(engine);

        const fp = (engine as unknown as { configFingerprint(c: BaseEnginePropertyConfig): string })
            .configFingerprint(engine.ReadonlyConfigs[0]);
        await LocalCacheManager.Instance.SetRunViewResult(fp, { EntityName: 'Items' }, [{ ID: '1' }], '2026-01-01T00:00:00.000Z');
        expect(engine.externalChangeCalls).toBe(0);
    });
});
