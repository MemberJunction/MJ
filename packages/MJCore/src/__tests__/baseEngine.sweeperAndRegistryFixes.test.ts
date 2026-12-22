import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { BaseEngine, BaseEnginePropertyConfig, EngineSweepResult } from '../generic/baseEngine';
import { BaseEntity, BaseEntityEvent } from '../generic/baseEntity';
import { BaseEngineRegistry } from '../generic/baseEngineRegistry';
import { BaseEngineSweeper } from '../generic/baseEngineSweeper';
import { CompositeKey, KeyValuePair } from '../generic/compositeKey';
import { IMetadataProvider, RunViewDatabaseStatus, RunViewResult } from '../generic/interfaces';
import { LocalCacheManager } from '../generic/localCacheManager';
import { UserInfo } from '../generic/securityInfo';
import { RunView } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

function makeDriftEntityInfo(name = 'Widgets') {
    return {
        Name: name,
        AllowCaching: true,
        TrustServerCacheCompletely: false,
        PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', IsUniqueIdentifier: false, NeedsQuotes: true }],
        FirstPrimaryKey: { Name: 'ID', CodeName: 'ID', IsUniqueIdentifier: false, NeedsQuotes: true },
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, IsUpdatedAtField: false },
            { Name: 'Name', IsPrimaryKey: false, IsUpdatedAtField: false },
            { Name: '__mj_UpdatedAt', IsPrimaryKey: false, IsUpdatedAtField: true },
        ],
        IsParentType: false,
    };
}

function makeMockEntity(initial: { ID: string; Name: string; __mj_UpdatedAt: string }): BaseEntity {
    const info = makeDriftEntityInfo();
    const state: Record<string, unknown> = { ...initial };
    return {
        EntityInfo: info,
        get ID() { return state.ID; },
        get Name() { return state.Name; },
        get __mj_UpdatedAt() { return state.__mj_UpdatedAt; },
        get PrimaryKey() { return CompositeKey.FromKeyValuePairs([new KeyValuePair('ID', state.ID)]); },
        Get: (f: string) => state[f],
        GetAll: () => ({ ...state }),
        HoldsEveryField: () => true,
        LoadFromData: async (d: Record<string, unknown>) => { Object.assign(state, d); return true; },
    } as unknown as BaseEntity;
}

class SweepRaceEngine extends BaseEngine<SweepRaceEngine> {
    public _items: Array<Record<string, unknown> | BaseEntity> = [];
    public provider!: IMetadataProvider;

    public async Config(): Promise<void> {}

    public override get ProviderToUse(): IMetadataProvider {
        return this.provider;
    }

    public Prepare(config: BaseEnginePropertyConfig, rows: Array<Record<string, unknown> | BaseEntity>): void {
        const self = this as unknown as {
            _metadataConfigs: BaseEnginePropertyConfig[];
            _loaded: boolean;
        };
        self._metadataConfigs = [config];
        self._loaded = true;
        this.HandleSingleViewResult(config, {
            Success: true,
            Results: rows,
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
    }

    public async ApplyLocalSave(config: BaseEnginePropertyConfig, entity: BaseEntity): Promise<void> {
        await this.applyImmediateMutation(config, { type: 'save', saveSubType: 'update', baseEntity: entity } as BaseEntityEvent);
    }

    public StartRefresh(config: BaseEnginePropertyConfig): Promise<void> {
        return this.LoadSingleEntityConfig(config, {} as UserInfo, true);
    }

    public LoadStaticConfigs(configs: Partial<BaseEnginePropertyConfig>[]): Promise<void> {
        return this.LoadConfigs(configs, {} as UserInfo);
    }
}

describe('BaseEngine sweep, timer, sweeper, and registry concurrency fixes', () => {
    const SHIPPED_DELAY = BaseEngine.ExternalChangeFollowUpDelayMs;

    beforeEach(async () => {
        BaseEngine.ExternalChangeFollowUpDelayMs = 0;
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        delete GetGlobalObjectStore()['___SINGLETON__BaseEngineSweeper'];
        BaseEngineRegistry.Instance.Reset();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        BaseEngine.ExternalChangeFollowUpDelayMs = SHIPPED_DELAY;
    });

    it('SWEEP-01: sweep reload does not overwrite a concurrent local save in engine memory or clobber a newer LocalCacheManager slot', async () => {
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);

        const engine = new SweepRaceEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Widgets', PropertyName: '_items', AutoRefresh: true });

        const info = makeDriftEntityInfo();
        let releaseSweepRead!: () => void;
        let runViewCall = 0;
        const v2Row = makeMockEntity({ ID: '1', Name: 'v2-out-of-band', __mj_UpdatedAt: '2026-09-02T00:00:00.000Z' });
        const v3Row = makeMockEntity({ ID: '1', Name: 'v3-local-save', __mj_UpdatedAt: '2026-09-03T00:00:00.000Z' });

        engine.provider = {
            EntityByName: () => info,
            GetEntityObject: async () => makeMockEntity({ ID: '', Name: '', __mj_UpdatedAt: '' }),
            GetEntityObjectWithOptions: async () => makeMockEntity({ ID: '', Name: '', __mj_UpdatedAt: '' }),
            GetRunViewsDatabaseStatus: async (): Promise<RunViewDatabaseStatus[]> => [
                { Success: true, RowCount: 1, MaxUpdatedAt: '2026-09-02T00:00:00.000Z' },
            ],
            RunView: async (): Promise<RunViewResult> => {
                runViewCall++;
                if (runViewCall === 1) {
                    await new Promise<void>(r => { releaseSweepRead = r; });
                    return { Success: true, Results: [v2Row], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [v3Row], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
        } as unknown as IMetadataProvider;

        engine.Prepare(cfg, [makeMockEntity({ ID: '1', Name: 'v1', __mj_UpdatedAt: '2026-09-01T00:00:00.000Z' })]);

        // Seed shared cache with v3 from local save
        const fp = (engine as unknown as { configFingerprint(c: BaseEnginePropertyConfig): string }).configFingerprint(cfg);

        const sweepPromise = engine.SweepAgainstDatabase();
        await Promise.resolve();
        await Promise.resolve();

        // Concurrent local save writes v3 while sweep RunView is reading v2
        await LocalCacheManager.Instance.SetRunViewResult(fp, { EntityName: 'Widgets' }, [v3Row.GetAll()], '2026-09-03T00:00:00.000Z', undefined, 1);
        const savePromise = engine.ApplyLocalSave(cfg, v3Row);
        await Promise.resolve();

        releaseSweepRead();
        await Promise.all([sweepPromise, savePromise]);
        await new Promise(r => setTimeout(r, 20));

        // Engine memory must NOT be rolled back to stale v2, and cache slot must keep v3
        expect((engine._items[0] as unknown as { Name: string }).Name).toBe('v3-local-save');
        const cached = await LocalCacheManager.Instance.GetRunViewResult(fp);
        expect(cached?.maxUpdatedAt).toBe('2026-09-03T00:00:00.000Z');
    });

    it('SWEEP-02: reloadStaleConfigs does not write stale rows or report Reloaded when sweep RunView fails while superseded', async () => {
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);
        const setItemSpy = vi.spyOn(storage, 'SetItem');

        const engine = new SweepRaceEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Widgets', PropertyName: '_items', ResultType: 'simple' });
        const info = makeDriftEntityInfo();

        let releaseSweepRead!: () => void;
        let releaseConcurrentRefresh!: () => void;
        let call = 0;

        engine.provider = {
            EntityByName: () => info,
            GetRunViewsDatabaseStatus: async (): Promise<RunViewDatabaseStatus[]> => [
                { Success: true, RowCount: 2, MaxUpdatedAt: '2026-09-09T00:00:00.000Z' },
            ],
            RunView: async (): Promise<RunViewResult> => {
                call++;
                if (call === 1) {
                    // Sweep's reload fails after concurrent refresh starts
                    await new Promise<void>(r => { releaseSweepRead = r; });
                    return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'timeout', UserViewRunID: '' };
                }
                await new Promise<void>(r => { releaseConcurrentRefresh = r; });
                return { Success: true, Results: [{ ID: '1' }, { ID: '2' }], RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
        } as unknown as IMetadataProvider;

        engine.Prepare(cfg, [{ ID: '1', __mj_UpdatedAt: '2026-09-01T00:00:00.000Z' }]);

        const sweepPromise = engine.SweepAgainstDatabase();
        await Promise.resolve();
        await Promise.resolve();

        // Concurrent refresh starts and claims generation 2
        const concurrent = engine.StartRefresh(cfg);
        await Promise.resolve();

        // Sweep's generation 1 fails while superseded
        releaseSweepRead();
        const sweepResult = await sweepPromise;

        // Sweep MUST NOT claim Reloaded and MUST NOT write stale v1 rows to LocalCacheManager
        expect(sweepResult.Reloaded).toEqual([]);
        const cacheWrites = setItemSpy.mock.calls.filter(c => c[2] === 'RunViewCache');
        expect(cacheWrites).toHaveLength(0);

        releaseConcurrentRefresh();
        await concurrent;
    });

    it('SWEEP-04: heldRowsMatchDatabase detects out-of-band updates 500ms after heldMax (tightened tolerance)', async () => {
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);

        const engine = new SweepRaceEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Widgets', PropertyName: '_items', ResultType: 'simple' });
        const info = makeDriftEntityInfo();
        const freshRows = [{ ID: '1', Name: 'updated-within-500ms', __mj_UpdatedAt: '2026-09-02T00:00:00.500Z' }];

        engine.provider = {
            EntityByName: () => info,
            GetRunViewsDatabaseStatus: async (): Promise<RunViewDatabaseStatus[]> => [
                { Success: true, RowCount: 1, MaxUpdatedAt: '2026-09-02T00:00:00.500Z' },
            ],
            RunView: async (): Promise<RunViewResult> => ({
                Success: true, Results: freshRows, RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '',
            }),
        } as unknown as IMetadataProvider;

        engine.Prepare(cfg, [{ ID: '1', Name: 'old', __mj_UpdatedAt: '2026-09-02T00:00:00.000Z' }]);
        const res = await engine.SweepAgainstDatabase();
        expect(res.Reloaded).toEqual(['_items']);
    });

    it('SWEEPER-01: BaseEngineSweeper disambiguates lease keys for colliding/minified engine class names so second engine is never starved', async () => {
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);

        const heldLeases = new Set<string>();
        vi.spyOn(LocalCacheManager.Instance, 'TryAcquireSharedLease').mockImplementation(async (key: string) => {
            if (heldLeases.has(key)) return false;
            heldLeases.add(key);
            return true;
        });

        const swept: string[] = [];
        const makeMinifiedEngine = (label: string) => {
            const Ctor = class {
                public Loaded = true;
                public HasSweepableConfigs() { return true; }
                public async SweepAgainstDatabase(): Promise<EngineSweepResult> {
                    swept.push(label);
                    return { EngineClass: label, Checked: 1, Reloaded: [], Errors: [] };
                }
            };
            Object.defineProperty(Ctor, 'name', { value: 'e' });
            return new Ctor();
        };

        const e1 = makeMinifiedEngine('E1');
        const e2 = makeMinifiedEngine('E2');
        BaseEngineRegistry.Instance.RegisterEngine(e1);
        BaseEngineRegistry.Instance.RegisterEngine(e2);

        await BaseEngineSweeper.Instance.SweepOnce(10_000);

        expect(swept).toEqual(['E1', 'E2']);
        expect(Array.from(heldLeases).sort()).toEqual(['engine-sweep:e', 'engine-sweep:e#2']);
    });

    it('SWEEPER-02: BaseEngineSweeper renews its lease periodically during a slow sweep', async () => {
        vi.useFakeTimers();
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);

        vi.spyOn(LocalCacheManager.Instance, 'TryAcquireSharedLease').mockResolvedValue(true);
        const renewSpy = vi.spyOn(LocalCacheManager.Instance, 'RenewSharedLease').mockResolvedValue(true);

        let releaseSweep!: () => void;
        const slowEngine = {
            Loaded: true,
            HasSweepableConfigs: () => true,
            SweepAgainstDatabase: async (): Promise<EngineSweepResult> => {
                await new Promise<void>(r => { releaseSweep = r; });
                return { EngineClass: 'SlowEngine', Checked: 1, Reloaded: [], Errors: [] };
            },
        };
        BaseEngineRegistry.Instance.RegisterEngine(slowEngine, 'SlowEngine');

        const sweepPromise = BaseEngineSweeper.Instance.SweepOnce(1000);
        await vi.advanceTimersByTimeAsync(1600);

        expect(renewSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(renewSpy).toHaveBeenCalledWith('engine-sweep:SlowEngine', 1000);

        releaseSweep();
        await sweepPromise;

        // Renewal stops after sweep finishes
        const countAfter = renewSpy.mock.calls.length;
        await vi.advanceTimersByTimeAsync(2000);
        expect(renewSpy.mock.calls.length).toBe(countAfter);
    });

    it('SWEEPER-03: Stop() cancels an in-flight SweepOnce before next engine, and concurrent SweepOnce() calls share single-flight execution', async () => {
        const swept: string[] = [];
        const releasesE1: Array<() => void> = [];
        const e1 = {
            Loaded: true,
            HasSweepableConfigs: () => true,
            SweepAgainstDatabase: async (): Promise<EngineSweepResult> => {
                swept.push('E1');
                await new Promise<void>(r => { releasesE1.push(r); });
                return { EngineClass: 'E1', Checked: 1, Reloaded: [], Errors: [] };
            },
        };
        const e2 = {
            Loaded: true,
            HasSweepableConfigs: () => true,
            SweepAgainstDatabase: async (): Promise<EngineSweepResult> => {
                swept.push('E2');
                return { EngineClass: 'E2', Checked: 1, Reloaded: [], Errors: [] };
            },
        };
        BaseEngineRegistry.Instance.RegisterEngine(e1, 'E1');
        BaseEngineRegistry.Instance.RegisterEngine(e2, 'E2');

        // Start sweep and invoke a concurrent SweepOnce() — must coalesce (not run E1 twice)
        const p1 = BaseEngineSweeper.Instance.SweepOnce();
        await Promise.resolve();
        const p2 = BaseEngineSweeper.Instance.SweepOnce();
        await Promise.resolve();

        // Calling Stop() mid-sweep must prevent E2 from starting
        BaseEngineSweeper.Instance.Stop();
        for (const rel of releasesE1) rel();
        await Promise.all([p1, p2]);

        expect(swept).toEqual(['E1']);
    });

    it('TIMER-04: reconcileExpirationTimers prunes orphaned metadata timers and AddDynamicConfig arms timer even if initial load fails', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const engine = new SweepRaceEngine();
        engine.provider = {
            EntityByName: () => undefined,
            RunViews: vi.fn(async () => [
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            ]),
            RunView: vi.fn(async () => (
                { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'initial fail', UserViewRunID: '' }
            )),
        } as unknown as IMetadataProvider;

        // 1. Load metadata config with Expiration, then reload without it -> orphan timer must be pruned
        await engine.LoadStaticConfigs([{ Type: 'entity', EntityName: 'A', PropertyName: '_a', Expiration: 1000 }]);
        expect(vi.getTimerCount()).toBe(1);

        await engine.LoadStaticConfigs([{ Type: 'entity', EntityName: 'B', PropertyName: '_b' }]);
        expect(vi.getTimerCount()).toBe(0);

        // 2. AddDynamicConfig with Expiration whose initial load fails must STILL arm its retry timer
        await engine.AddDynamicConfig(new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Dyn',
            PropertyName: '_dyn',
            Expiration: 1000,
        }));
        expect(vi.getTimerCount()).toBe(1);
    });

    it('REG-01 / REG-02: BaseEngineRegistry prevents duplicate entries after colliding class unregisters and isolates distinct instances of the same class', () => {
        const reg = BaseEngineRegistry.Instance;
        const makeClass = (name: string) => {
            const C = class { public Loaded = false; };
            Object.defineProperty(C, 'name', { value: name });
            return C;
        };

        const ClassA = makeClass('e');
        const ClassB = makeClass('e');
        const a1 = new ClassA();
        const a2 = new ClassA();
        const b1 = new ClassB();

        // REG-01: unregistering earlier colliding class must not cause B1 to get a second slot on reload
        reg.RegisterEngine(a1); // 'e'
        reg.RegisterEngine(b1); // 'e#2'
        reg.UnregisterEngine(a1);
        reg.NotifyEngineLoaded(b1);
        expect(reg.GetAllEngines()).toEqual([b1]);
        expect(reg.GetEngineNames()).toEqual(['e#2']);

        // REG-02: registering a second instance of ClassA must NOT overwrite a1, and unregistering a1 must NOT remove a2
        reg.Reset();
        reg.RegisterEngine(a1);
        reg.RegisterEngine(a2);
        expect(reg.GetAllEngines()).toEqual([a1, a2]);

        reg.RegisterEngine(a2, 'ClassA:conn2');
        reg.UnregisterEngine(a1);
        expect(reg.GetAllEngines()).toContain(a2);
        expect(reg.GetAllEngines()).not.toContain(a1);
    });

    it('REG-03: FindCachedEntity never serves a previously-filtered subset as unfiltered while LoadConfigs is switching filters or after RunViews throws', async () => {
        const engine = new SweepRaceEngine();
        let shouldThrow = false;
        let releaseUnfiltered!: () => void;
        let blockUnfiltered = false;

        engine.provider = {
            EntityByName: () => undefined,
            RunViews: vi.fn(async () => {
                if (blockUnfiltered) {
                    await new Promise<void>(r => { releaseUnfiltered = r; });
                }
                if (shouldThrow) {
                    throw new Error('network error');
                }
                return [{ Success: true, Results: [{ ID: 'active-only' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }];
            }),
        } as unknown as IMetadataProvider;

        // First load with Filter='Active = 1'
        await engine.LoadStaticConfigs([{ Type: 'entity', EntityName: 'Widgets', PropertyName: '_items', Filter: 'Active = 1', ResultType: 'simple' }]);
        BaseEngineRegistry.Instance.RegisterEngine(engine, 'SweepRaceEngine');
        expect(BaseEngineRegistry.Instance.FindCachedEntity('Widgets', { unfilteredOnly: true })).toHaveLength(0);

        // Now start switching to unfiltered config while RunViews is in flight (and will throw)
        blockUnfiltered = true;
        shouldThrow = true;
        const switchPromise = engine.LoadStaticConfigs([{ Type: 'entity', EntityName: 'Widgets', PropertyName: '_items', ResultType: 'simple' }]).catch(() => undefined);
        await Promise.resolve();

        // Mid-flight: MUST NOT serve the stale filtered subset as unfiltered!
        expect(BaseEngineRegistry.Instance.FindCachedEntity('Widgets', { unfilteredOnly: true })).toHaveLength(0);

        releaseUnfiltered();
        await switchPromise;

        // After throw: STILL must NOT serve the stale filtered subset as unfiltered!
        expect(BaseEngineRegistry.Instance.FindCachedEntity('Widgets', { unfilteredOnly: true })).toHaveLength(0);
    });

    it('REG-04: RefreshAllEngines snapshots _engines so unregister+re-register mid-run does not double-refresh, and Reset/ClearEntityLoadTracking reset _recordedEngineInstances', async () => {
        const reg = BaseEngineRegistry.Instance;
        let refreshCount = 0;
        const engine = {
            Loaded: true,
            async RefreshAllItems(): Promise<void> {
                refreshCount++;
                // Unregister and re-register self once during RefreshAllItems
                if (refreshCount === 1) {
                    reg.UnregisterEngine(engine);
                    reg.RegisterEngine(engine, 'DynamicEng');
                }
            },
        };
        reg.RegisterEngine(engine, 'DynamicEng');

        const count = await reg.RefreshAllEngines();
        expect(count).toBe(1);
        expect(refreshCount).toBe(1);

        // ClearEntityLoadTracking and Reset must allow the same instance to record entity loads again
        reg.RecordEntityLoads(engine, ['Widgets']);
        expect(reg.GetEnginesLoadingEntity('Widgets')).toHaveLength(1);

        reg.ClearEntityLoadTracking();
        expect(reg.GetEnginesLoadingEntity('Widgets')).toHaveLength(0);
        reg.RecordEntityLoads(engine, ['Widgets']);
        expect(reg.GetEnginesLoadingEntity('Widgets')).toHaveLength(1);

        reg.Reset();
        expect(reg.GetEnginesLoadingEntity('Widgets')).toHaveLength(0);
        reg.RecordEntityLoads(engine, ['Widgets']);
        expect(reg.GetEnginesLoadingEntity('Widgets')).toHaveLength(1);
    });
});
