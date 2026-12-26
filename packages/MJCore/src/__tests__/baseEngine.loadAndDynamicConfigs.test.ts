import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { BaseEngine, BaseEnginePropertyConfig, EngineDataChangeEvent } from '../generic/baseEngine';
import { BaseEngineRegistry } from '../generic/baseEngineRegistry';
import { EntityInfo } from '../generic/entityInfo';
import { IMetadataProvider, RunViewResult } from '../generic/interfaces';
import { CacheChangedEvent, LocalCacheManager } from '../generic/localCacheManager';
import { UserInfo } from '../generic/securityInfo';
import { RunView } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

function okResult(rows: unknown[]): RunViewResult {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
}

function failResult(msg = 'transient failure'): RunViewResult {
    return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: msg, UserViewRunID: '' };
}

class LifecycleTestEngine extends BaseEngine<LifecycleTestEngine> {
    public _a: Array<{ ID: string }> = [];
    public _b: Array<{ ID: string }> = [];
    public _dyn: Array<{ ID: string }> = [];
    public derivedA = '';
    public provider!: IMetadataProvider;
    public configsToLoad: Partial<BaseEnginePropertyConfig>[] = [];
    public additionalLoadingDelayMs = 0;
    public additionalLoadingHook: (() => Promise<void>) | null = null;

    public async Config(forceRefresh: boolean = false, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Load(this.configsToLoad, provider ?? this.provider, forceRefresh, contextUser);
    }

    public override get ProviderToUse(): IMetadataProvider {
        return this.provider;
    }

    public BatchLoad(configs: BaseEnginePropertyConfig[]): Promise<void> {
        return this.LoadMultipleEntityConfigs(configs, {} as UserInfo, false);
    }

    public SingleLoad(config: BaseEnginePropertyConfig): Promise<void> {
        return this.LoadSingleEntityConfig(config, {} as UserInfo, true);
    }

    protected override async AdditionalLoading(): Promise<void> {
        if (this.additionalLoadingHook) {
            await this.additionalLoadingHook();
            return;
        }
        if (this.additionalLoadingDelayMs > 0) {
            const snap = this._a[0]?.ID ?? '';
            await new Promise(r => setTimeout(r, this.additionalLoadingDelayMs));
            this.derivedA = snap;
        } else {
            this.derivedA = this._a[0]?.ID ?? '';
        }
    }
}

describe('BaseEngine load, dynamic config, permission, and derived-state lifecycle fixes', () => {
    beforeEach(() => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        BaseEngineRegistry.Instance.Reset();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('ENG-LC-04: older succeeding refresh finishing after a newer transient failure preserves loadedSuccessfully=false', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const engine = new LifecycleTestEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_a', ResultType: 'simple' });
        let call = 0;
        engine.provider = {
            RunView: async () => {
                call++;
                // Generation 2: starts second, fails FIRST at 50ms
                await new Promise(r => setTimeout(r, 50));
                return failResult('connection reset');
            },
            RunViews: async () => {
                // Generation 1: starts first, succeeds SECOND at 200ms
                await new Promise(r => setTimeout(r, 200));
                return [okResult([{ ID: 'older-v1' }])];
            },
        } as unknown as IMetadataProvider;

        const older = engine.BatchLoad([cfg]);
        const newer = engine.SingleLoad(cfg);

        await vi.advanceTimersByTimeAsync(250);
        await Promise.all([older, newer]);

        // Rows from older refresh may be populated, but newer transient failure must NOT be erased
        expect(engine._a.map(r => r.ID)).toEqual(['older-v1']);
        expect(engine.PropertyLoadedSuccessfully('_a')).toBe(false);
        expect(call).toBe(1);
    });

    it('ENG-LC-05 / BE-S7-10 / TIMER-03: RefreshAllItems does not promote or duplicate _dynamicConfigs into _metadataConfigs, and dynamic configs register/unregister cache callbacks', async () => {
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);
        const registerSpy = vi.spyOn(LocalCacheManager.Instance, 'RegisterChangeCallback');

        const engine = new LifecycleTestEngine();
        const staticCfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'StaticItems', PropertyName: '_a', ResultType: 'simple' });
        const dynCfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'DynamicItems', PropertyName: '_dyn', ResultType: 'simple' });

        engine.configsToLoad = [staticCfg];
        engine.provider = {
            RunView: vi.fn(async () => okResult([{ ID: 'd1' }])),
            RunViews: vi.fn(async (params: unknown[]) => params.map(() => okResult([{ ID: 's1' }]))),
        } as unknown as IMetadataProvider;

        await engine.Config(false);
        expect(engine.ReadonlyConfigs).toHaveLength(1);

        registerSpy.mockClear();
        await engine.AddDynamicConfig(dynCfg);
        // BE-S7-10: AddDynamicConfig registers a cache change callback for the dynamic config
        expect(registerSpy).toHaveBeenCalledTimes(1);

        // Call RefreshAllItems twice — _metadataConfigs must remain length 1 (no promotion, no duplication)
        await engine.RefreshAllItems();
        await engine.RefreshAllItems();
        expect(engine.ReadonlyConfigs).toHaveLength(1);
        expect(engine.ReadonlyConfigs[0].PropertyName).toBe('_a');

        // Removing dynamic config actually removes it and subsequent RefreshAllItems does not reload it
        engine.RemoveDynamicConfig('_dyn');
        (engine.provider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView.mockClear();
        await engine.RefreshAllItems();
        expect((engine.provider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView).not.toHaveBeenCalled();
    });

    it('ENG-LC-07: Load(forceRefresh=true) transient failure on an already-loaded engine resets Loaded=false so EnsureLoaded() retries', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const engine = new LifecycleTestEngine();
        engine.configsToLoad = [{ Type: 'entity', EntityName: 'Items', PropertyName: '_a', ResultType: 'simple' }];

        let attempt = 0;
        engine.provider = {
            RunViews: vi.fn(async () => {
                attempt++;
                if (attempt === 2) return [failResult('db timeout')];
                return [okResult([{ ID: `v${attempt}` }])];
            }),
        } as unknown as IMetadataProvider;

        await engine.Config(false);
        expect(engine.Loaded).toBe(true);

        // Forced refresh fails transiently
        await engine.Config(true);
        expect(engine.PropertyLoadedSuccessfully('_a')).toBe(false);
        expect(engine.Loaded).toBe(false);

        // EnsureLoaded() MUST now retry and succeed!
        await engine.EnsureLoaded();
        expect(engine.Loaded).toBe(true);
        expect(engine._a[0]?.ID).toBe('v3');
    });

    it('ENG-LC-10: a failed dynamic config in _dataMap does not starve static Load() from setting Loaded=true', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const engine = new LifecycleTestEngine();
        engine.configsToLoad = [{ Type: 'entity', EntityName: 'StaticItems', PropertyName: '_a', ResultType: 'simple' }];
        engine.provider = {
            RunView: vi.fn(async () => failResult('dynamic failed')),
            RunViews: vi.fn(async () => [okResult([{ ID: 's1' }])]),
        } as unknown as IMetadataProvider;

        // Dynamic config fails before static Config() runs
        await engine.AddDynamicConfig(new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Dyn', PropertyName: '_dyn', ResultType: 'simple' }));
        expect(engine.PropertyLoadedSuccessfully('_dyn')).toBe(false);

        // Static Config() loads _a cleanly and MUST mark Loaded = true
        await engine.Config(false);
        expect(engine.PropertyLoadedSuccessfully('_a')).toBe(true);
        expect(engine.Loaded).toBe(true);
    });

    it('ENG-LC-11: RefreshAllItems clears _isPermissionConstrained and rebuilds derived state once permissions are granted', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        let canReadB = false;
        const user = { ID: 'u1', Email: 'u1@example.com' } as unknown as UserInfo;
        const makeInfo = (name: string) => ({
            Name: name,
            GetUserPermisions: () => ({ CanRead: name === 'A' ? true : canReadB }),
        }) as unknown as EntityInfo;

        const engine = new LifecycleTestEngine();
        engine.configsToLoad = [
            { Type: 'entity', EntityName: 'A', PropertyName: '_a', ResultType: 'simple' },
            { Type: 'entity', EntityName: 'B', PropertyName: '_b', ResultType: 'simple' },
        ];
        engine.provider = {
            Entities: [makeInfo('A'), makeInfo('B')],
            EntityByName: (name: string) => makeInfo(name),
            CurrentUser: user,
            RunViews: vi.fn(async () => [okResult([{ ID: 'a1' }]), okResult([{ ID: 'b1' }])]),
        } as unknown as IMetadataProvider;

        await engine.Config(false, user);
        expect(engine.IsPermissionConstrained).toBe(true);
        expect(engine.PermissionConstrainedEntities).toEqual(['B']);

        // Grant permission mid-session and call RefreshAllItems()
        canReadB = true;
        await engine.RefreshAllItems();

        expect(engine.IsPermissionConstrained).toBe(false);
        expect(engine.PermissionConstrainedEntities).toEqual([]);
        expect(engine._a).toEqual([{ ID: 'a1' }]);
        expect(engine._b).toEqual([{ ID: 'b1' }]);
        expect(engine.derivedA).toBe('a1');
    });

    it('ENG-LC-12: Load() serializes AdditionalLoading through RebuildDerivedState so concurrent RefreshItem cannot leave stale derived state', async () => {
        vi.useFakeTimers();
        const engine = new LifecycleTestEngine();
        engine.configsToLoad = [{ Type: 'entity', EntityName: 'A', PropertyName: '_a', ResultType: 'simple' }];

        let releaseFirstAdditional!: () => void;
        let markFirstStarted!: () => void;
        const firstStarted = new Promise<void>(r => { markFirstStarted = r; });
        let additionalCall = 0;
        engine.additionalLoadingHook = async () => {
            additionalCall++;
            const myCall = additionalCall;
            const snapshot = engine._a[0]?.ID ?? '';
            if (myCall === 1) {
                markFirstStarted();
                await new Promise<void>(r => { releaseFirstAdditional = r; });
            }
            engine.derivedA = snapshot;
        };

        engine.provider = {
            RunViews: vi.fn(async () => [okResult([{ ID: 'v1' }])]),
            RunView: vi.fn(async () => okResult([{ ID: 'v2' }])),
        } as unknown as IMetadataProvider;

        const loadPromise = engine.Config(false);
        await firstStarted;

        // While Load()'s AdditionalLoading is suspended reading v1, RefreshItem loads v2 and rebuilds derived state
        const refreshPromise = engine.RefreshItem('_a');
        // Runs every queued microtask, so an unserialized rebuild would finish here, before the first one is released.
        await vi.advanceTimersByTimeAsync(0);
        expect(engine._a[0]?.ID).toBe('v2');

        releaseFirstAdditional();
        await Promise.all([loadPromise, refreshPromise]);

        // Because AdditionalLoading is serialized, RefreshItem's rebuild runs AFTER Load()'s rebuild -> derivedA === 'v2'
        expect(engine._a[0]?.ID).toBe('v2');
        expect(engine.derivedA).toBe('v2');
    });

    it('ENG-LC-13: RefreshItem and OnExternalCacheChange defer DataChange$ (NotifyDataChange) until after RebuildDerivedState completes', async () => {
        const engine = new LifecycleTestEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'A', PropertyName: '_a', ResultType: 'simple' });
        engine.configsToLoad = [cfg];
        engine.provider = {
            RunViews: vi.fn(async () => [okResult([{ ID: 'v1' }])]),
            RunView: vi.fn(async () => okResult([{ ID: 'v2' }])),
        } as unknown as IMetadataProvider;

        await engine.Config(false);
        expect(engine.derivedA).toBe('v1');

        const observedOnDataChange: Array<{ rowId: string; derived: string }> = [];
        const sub = engine.DataChange$.subscribe((e: EngineDataChangeEvent) => {
            const first = (e.data[0] as { ID: string } | undefined)?.ID ?? '';
            observedOnDataChange.push({ rowId: first, derived: engine.derivedA });
        });

        engine.additionalLoadingDelayMs = 10;
        await engine.RefreshItem('_a');
        expect(observedOnDataChange).toEqual([{ rowId: 'v2', derived: 'v2' }]);

        observedOnDataChange.length = 0;
        const setEvent: CacheChangedEvent = {
            CacheKey: 'k',
            Category: 'RunViewCache',
            Action: 'set',
            Timestamp: Date.now(),
            Data: JSON.stringify({ results: [{ ID: 'v3' }], totalRowCount: 1 }),
        };
        await (engine as unknown as { OnExternalCacheChange(c: BaseEnginePropertyConfig, e: CacheChangedEvent): Promise<void> })
            .OnExternalCacheChange(engine.ReadonlyConfigs[0], setEvent);

        expect(observedOnDataChange).toEqual([{ rowId: 'v3', derived: 'v3' }]);
        sub.unsubscribe();
    });
});
