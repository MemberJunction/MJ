import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { BaseEngine, BaseEnginePropertyConfig, EngineDataChangeEvent } from '../generic/baseEngine';
import { BaseEntity, BaseEntityEvent } from '../generic/baseEntity';
import { CompositeKey, KeyValuePair } from '../generic/compositeKey';
import { CompositeFilter } from '../generic/filters/compositeFilter';
import { EntityInfo } from '../generic/entityInfo';
import { IMetadataProvider, RunViewResult } from '../generic/interfaces';
import { LocalCacheManager } from '../generic/localCacheManager';
import { UserInfo } from '../generic/securityInfo';
import { RunView } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

function makeEntityInfo(name: string): EntityInfo {
    return {
        Name: name,
        PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', IsUniqueIdentifier: false, NeedsQuotes: true }],
        FirstPrimaryKey: { Name: 'ID', CodeName: 'ID', IsUniqueIdentifier: false, NeedsQuotes: true },
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, IsUpdatedAtField: false },
            { Name: 'Name', IsPrimaryKey: false, IsUpdatedAtField: false },
            { Name: 'Status', IsPrimaryKey: false, IsUpdatedAtField: false },
            { Name: '__mj_UpdatedAt', IsPrimaryKey: false, IsUpdatedAtField: true },
        ],
        IsParentType: false,
    } as unknown as EntityInfo;
}

function makeMockEntity(
    entityName: string,
    initial: { ID: string; Name?: string; Status?: string; __mj_UpdatedAt?: string }
): BaseEntity & { _state: Record<string, unknown>; ID: string; Name?: string; Status?: string; __mj_UpdatedAt?: string; MutatePK(id: string): void } {
    const info = makeEntityInfo(entityName);
    const state: Record<string, unknown> = {
        ID: initial.ID,
        Name: initial.Name ?? '',
        Status: initial.Status ?? 'Active',
        __mj_UpdatedAt: initial.__mj_UpdatedAt ?? '2026-01-01T00:00:00.000Z',
    };
    const obj: Record<string, unknown> = {
        _state: state,
        EntityInfo: info,
        get ID() { return state.ID; },
        set ID(v: unknown) { state.ID = v; },
        get Name() { return state.Name; },
        set Name(v: unknown) { state.Name = v; },
        get Status() { return state.Status; },
        set Status(v: unknown) { state.Status = v; },
        get __mj_UpdatedAt() { return state.__mj_UpdatedAt; },
        set __mj_UpdatedAt(v: unknown) { state.__mj_UpdatedAt = v; },
        get PrimaryKey() {
            return CompositeKey.FromKeyValuePairs([new KeyValuePair('ID', state.ID)]);
        },
        Get: (field: string) => state[field],
        GetAll: () => ({ ...state }),
        HoldsEveryField: () => true,
        LoadFromData: async (data: Record<string, unknown>) => {
            Object.assign(state, data);
            return true;
        },
        MutatePK: (newId: string) => {
            state.ID = newId;
        },
    };
    return obj as unknown as BaseEntity & { _state: Record<string, unknown>; ID: string; Name?: string; Status?: string; __mj_UpdatedAt?: string; MutatePK(id: string): void };
}

class ImmediateMutationEngine extends BaseEngine<ImmediateMutationEngine> {
    public _items: BaseEntity[] = [];
    public _items2: BaseEntity[] = [];
    public _dataset: { Items: BaseEntity[] } = { Items: [] };
    public provider!: IMetadataProvider;
    public cloneGate: (() => Promise<void>) | null = null;
    public loadSingleCalls: string[] = [];
    public loadSingleImpl: ((config: BaseEnginePropertyConfig) => Promise<void>) | null = null;

    public async Config(): Promise<void> {}

    public override get ProviderToUse(): IMetadataProvider {
        return this.provider;
    }

    public SetConfigs(configs: BaseEnginePropertyConfig[]): void {
        (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = configs;
    }

    public SeedProperty(config: BaseEnginePropertyConfig, rows: BaseEntity[]): void {
        (this as unknown as Record<string, unknown>)[config.PropertyName] = rows;
        (this as unknown as { _dataMap: Map<string, unknown> })._dataMap.set(config.PropertyName, {
            entityName: config.EntityName,
            data: rows,
            loadedSuccessfully: true,
        });
    }

    public GetDataMapArray(prop: string): unknown[] | undefined {
        return (this as unknown as { _dataMap: Map<string, { data: unknown[] }> })._dataMap.get(prop)?.data;
    }

    public async RunImmediate(config: BaseEnginePropertyConfig, event: BaseEntityEvent): Promise<void> {
        await this.applyImmediateMutation(config, event);
    }

    public async RunSingleEntityLoad(config: BaseEnginePropertyConfig): Promise<void> {
        await this.LoadSingleEntityConfig(config, {} as UserInfo, true);
    }

    public async RunProcessEvents(events: BaseEntityEvent[]): Promise<void> {
        await this.ProcessEntityEvents(events);
    }

    public Classify(config: BaseEnginePropertyConfig, event: BaseEntityEvent) {
        return this.classifyEventForConfig(config, event);
    }

    public async RunDatasetMutation(
        mappings: Array<{ config: BaseEnginePropertyConfig; itemCode: string; entityName: string }>,
        event: BaseEntityEvent
    ): Promise<void> {
        await this.applyDatasetItemMutations(mappings, event);
    }

    protected override async cloneEntityForCache(source: BaseEntity, config: BaseEnginePropertyConfig, snapshot?: Record<string, unknown>): Promise<BaseEntity | null> {
        if (this.cloneGate) {
            const gate = this.cloneGate;
            this.cloneGate = null;
            await gate();
        }
        return super.cloneEntityForCache(source, config, snapshot);
    }

    protected override async LoadSingleConfig(config: BaseEnginePropertyConfig, contextUser: UserInfo, bypassCache: boolean = false, suppressEmit: boolean = false): Promise<void> {
        this.loadSingleCalls.push(config.PropertyName);
        if (this.loadSingleImpl) {
            return await this.loadSingleImpl(config);
        }
        return super.LoadSingleConfig(config, contextUser, bypassCache, suppressEmit);
    }
}

class RemoteMutationEngine extends BaseEngine<RemoteMutationEngine> {
    public _items: BaseEntity[] = [];
    public provider!: IMetadataProvider;
    public derivedVersion = 0;
    public observedDuringEmit: Array<{ propLen: number; derivedVersion: number }> = [];
    public additionalGate: (() => Promise<void>) | null = null;

    public async Config(): Promise<void> {}

    public override get ProviderToUse(): IMetadataProvider {
        return this.provider;
    }

    public SetConfigs(configs: BaseEnginePropertyConfig[]): void {
        (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = configs;
    }

    public SeedProperty(config: BaseEnginePropertyConfig, rows: BaseEntity[]): void {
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

    public RunRefetch(config: BaseEnginePropertyConfig, keys: CompositeKey[]): Promise<boolean> {
        return this.RefetchConfigRowsByKey(config, keys);
    }

    protected override async AdditionalLoading(): Promise<void> {
        if (this.additionalGate) {
            const gate = this.additionalGate;
            this.additionalGate = null;
            await gate();
        }
        this.derivedVersion = this._items.length;
    }
}

function makeProvider(entityName: string, onGetEntity?: () => Promise<void>): IMetadataProvider {
    const info = makeEntityInfo(entityName);
    return {
        EntityByName: (name: string) => (name.toLowerCase() === entityName.toLowerCase() ? info : undefined),
        GetEntityObject: async (name: string) => {
            if (onGetEntity) await onGetEntity();
            return makeMockEntity(name, { ID: '' });
        },
        GetEntityObjectWithOptions: async (name: string) => {
            if (onGetEntity) await onGetEntity();
            return makeMockEntity(name, { ID: '' });
        },
    } as unknown as IMetadataProvider;
}

describe('BaseEngine immediate, debounced, and remote mutation fixes', () => {
    const SHIPPED_DELAY = BaseEngine.ExternalChangeFollowUpDelayMs;

    beforeEach(async () => {
        BaseEngine.ExternalChangeFollowUpDelayMs = 0;
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        BaseEngine.ExternalChangeFollowUpDelayMs = SHIPPED_DELAY;
    });

    it('BE-S6-01 / BE-S7-03: applyImmediateMutation never splits this[prop] from _dataMap when a full refresh lands during cloneEntityForCache', async () => {
        const engine = new ImmediateMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);
        engine.provider = makeProvider('Items');

        const initial = [makeMockEntity('Items', { ID: '1', Name: 'v0' })];
        engine.SeedProperty(cfg, initial);

        let releaseRefresh!: () => void;
        let releaseClone!: () => void;
        let refreshCalls = 0;
        const freshRowV1 = makeMockEntity('Items', { ID: '1', Name: 'v1' });
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            refreshCalls++;
            if (refreshCalls === 1) {
                await new Promise<void>(r => { releaseRefresh = r; });
                return { Success: true, Results: [makeMockEntity('Items', { ID: '1', Name: 'v0' })], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            return { Success: true, Results: [freshRowV1], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        });

        engine.cloneGate = () => new Promise<void>(r => { releaseClone = r; });

        const refreshPromise = engine.RunSingleEntityLoad(cfg);
        const saveEntity = makeMockEntity('Items', { ID: '1', Name: 'v1' });
        const savePromise = engine.RunImmediate(cfg, { type: 'save', saveSubType: 'update', baseEntity: saveEntity } as BaseEntityEvent);

        await Promise.resolve();
        await Promise.resolve();

        // Full refresh finishes while applyImmediateMutation is suspended
        releaseRefresh();
        await refreshPromise;

        releaseClone?.();
        await savePromise;

        // Wait for any coalesced follow-up reload
        await new Promise(r => setTimeout(r, 20));

        // Invariant: this._items and _dataMap must reference the SAME array (no split-brain)
        expect(engine.GetDataMapArray('_items')).toBe(engine._items);
        expect((engine._items[0] as unknown as { Name: string }).Name).toBe('v1');
    });

    it('BE-S6-02: concurrent delete arriving while save is cloning never gets resurrected by stale save', async () => {
        const engine = new ImmediateMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);
        engine.provider = makeProvider('Items');
        engine.SeedProperty(cfg, []);

        let releaseClone!: () => void;
        engine.cloneGate = () => new Promise<void>(r => { releaseClone = r; });

        const saved = makeMockEntity('Items', { ID: '1', Name: 'v1' });
        const savePromise = engine.RunImmediate(cfg, { type: 'save', saveSubType: 'create', baseEntity: saved } as BaseEntityEvent);

        await Promise.resolve();
        await Promise.resolve();

        // Delete arrives while Save V1 is awaiting cloneEntityForCache
        const deleted = makeMockEntity('Items', { ID: 'regenerated-id' });
        const deletePromise = engine.RunImmediate(cfg, {
            type: 'delete',
            baseEntity: deleted,
            payload: { OldValues: { ID: '1' } },
        } as BaseEntityEvent);

        releaseClone();
        await Promise.all([savePromise, deletePromise]);

        // Row must NOT be resurrected
        expect(engine._items).toHaveLength(0);
    });

    it('BE-S6-03: caller mutating entity PK via NewRecord() during clone await does not insert duplicate PK', async () => {
        const engine = new ImmediateMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);

        let releaseInstantiate!: () => void;
        let blocked = false;
        engine.provider = makeProvider('Items', async () => {
            if (!blocked) {
                blocked = true;
                await new Promise<void>(r => { releaseInstantiate = r; });
            }
        });

        engine.SeedProperty(cfg, [makeMockEntity('Items', { ID: 'pk-1', Name: 'old' })]);

        const liveEntity = makeMockEntity('Items', { ID: 'pk-1', Name: 'updated' });
        const savePromise = engine.RunImmediate(cfg, { type: 'save', saveSubType: 'update', baseEntity: liveEntity } as BaseEntityEvent);

        await Promise.resolve();
        await Promise.resolve();

        // Caller calls NewRecord() right after Save() returns, changing liveEntity's PK and clearing Name
        liveEntity.MutatePK('pk-new-blank');
        liveEntity.Name = '';

        releaseInstantiate();
        await savePromise;

        // Must replace existing pk-1 in place (length 1, updated Name), NOT append a duplicate
        expect(engine._items).toHaveLength(1);
        expect((engine._items[0] as unknown as { ID: string }).ID).toBe('pk-1');
        expect((engine._items[0] as unknown as { Name: string }).Name).toBe('updated');
    });

    it('BE-S6-04 / BE-S7-04: applyRemoteDelete bumps _configMutationGeneration so in-flight RefetchConfigRowsByKey cannot resurrect deleted row', async () => {
        const engine = new RemoteMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);
        engine.provider = makeProvider('Items');

        const row1 = makeMockEntity('Items', { ID: '1', Name: 'v1' });
        engine.SeedProperty(cfg, [row1]);

        let releaseRefetch!: () => void;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
            await new Promise<void>(r => { releaseRefetch = r; });
            // Stale DB snapshot taken before remote delete
            return { Success: true, Results: [makeMockEntity('Items', { ID: '1', Name: 'v1' })], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        });

        const refetchPromise = engine.RunRefetch(cfg, [CompositeKey.FromKeyValuePairs([new KeyValuePair('ID', '1')])]);
        await Promise.resolve();

        // Remote delete removes PK=1 while refetch is in flight
        await engine.HandleRemote({
            type: 'remote-invalidate',
            entityName: 'Items',
            baseEntity: null,
            payload: {
                action: 'delete',
                primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: '1' }]),
                sourceServerId: 'peer',
                timestamp: new Date().toISOString(),
            },
        });
        expect(engine._items).toHaveLength(0);

        releaseRefetch();
        const applied = await refetchPromise;

        // Refetch MUST abort (return false) instead of resurrecting deleted row
        expect(applied).toBe(false);
        expect(engine._items).toHaveLength(0);
    });

    it('BE-S6-05: applyRemoteRecordData and applyRemoteDelete rebuild derived state BEFORE emitting ObserveProperty', async () => {
        const engine = new RemoteMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);
        engine.provider = makeProvider('Items');
        engine.SeedProperty(cfg, [makeMockEntity('Items', { ID: '1', Name: 'one' })]);
        engine.derivedVersion = 1;

        const seen: Array<{ len: number; derived: number }> = [];
        const sub = engine.ObserveProperty<BaseEntity>('_items').subscribe(arr => {
            seen.push({ len: arr.length, derived: engine.derivedVersion });
        });
        seen.length = 0; // discard initial BehaviorSubject replay

        engine.additionalGate = () => new Promise<void>(r => setTimeout(r, 5));
        await engine.HandleRemote({
            type: 'remote-invalidate',
            entityName: 'Items',
            baseEntity: null,
            payload: {
                action: 'save',
                primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: '2' }]),
                recordData: JSON.stringify({ ID: '2', Name: 'two', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' }),
                sourceServerId: 'peer',
                timestamp: new Date().toISOString(),
            },
        });

        expect(seen).toEqual([{ len: 2, derived: 2 }]);

        seen.length = 0;
        engine.additionalGate = () => new Promise<void>(r => setTimeout(r, 5));
        await engine.HandleRemote({
            type: 'remote-invalidate',
            entityName: 'Items',
            baseEntity: null,
            payload: {
                action: 'delete',
                primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: '2' }]),
                sourceServerId: 'peer',
                timestamp: new Date().toISOString(),
            },
        });

        expect(seen).toEqual([{ len: 1, derived: 1 }]);
        sub.unsubscribe();
    });

    it('BE-S6-06: ProcessEntityEvents does not leave a ghost row when Create and Delete arrive in the same debounced batch', async () => {
        const engine = new ImmediateMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
        engine.SetConfigs([cfg]);
        engine.provider = makeProvider('Items');
        engine.SeedProperty(cfg, []);

        const created = makeMockEntity('Items', { ID: 'ghost-1', Name: 'temp' });
        const deleted = makeMockEntity('Items', { ID: 'regenerated-id' });

        await engine.RunProcessEvents([
            { type: 'save', saveSubType: 'create', baseEntity: created } as BaseEntityEvent,
            { type: 'delete', baseEntity: deleted, payload: { OldValues: { ID: 'ghost-1' } } } as BaseEntityEvent,
        ]);

        expect(engine._items).toHaveLength(0);
    });

    it('BE-S6-07: classifyEventForConfig requests refresh when in-place save violates structured Filter, modifies SQL Filter column, or config has OrderBy', () => {
        const engine = new ImmediateMutationEngine();
        const entity = makeMockEntity('Items', { ID: '1', Name: 'a', Status: 'Inactive' });

        // 1. OrderBy config
        const orderedCfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', OrderBy: 'Name ASC' });
        engine.SeedProperty(orderedCfg, [entity]);
        expect(engine.Classify(orderedCfg, { type: 'save', saveSubType: 'update', baseEntity: entity } as BaseEntityEvent).action).toBe('refresh');

        // 2. Structured filter that no longer matches
        const structuredCfg = new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Items',
            PropertyName: '_items',
            Filter: CompositeFilter.FromDescriptor({
                logic: 'and',
                filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
            }),
        });
        engine.SeedProperty(structuredCfg, [entity]);
        expect(engine.Classify(structuredCfg, { type: 'save', saveSubType: 'update', baseEntity: entity } as BaseEntityEvent).action).toBe('refresh');

        // 3. SQL string filter where ChangedFieldNames includes the filtered column
        const sqlCfg = new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Items',
            PropertyName: '_items',
            Filter: "Status = 'Active'",
        });
        engine.SeedProperty(sqlCfg, [entity]);
        expect(engine.Classify(sqlCfg, {
            type: 'save',
            saveSubType: 'update',
            baseEntity: entity,
            ChangedFieldNames: ['Status'],
        } as BaseEntityEvent).action).toBe('refresh');
    });

    it('BE-S6-08: thrown LoadSingleConfig error schedules retry, continues sibling configs, retries on throw, and cancels timer on recovery', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const engine = new ImmediateMutationEngine();
        const cfg1 = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', Filter: "Status='Active'", AutoRefresh: true });
        const cfg2 = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items2', Filter: "Status='Pending'", AutoRefresh: true });
        engine.SetConfigs([cfg1, cfg2]);
        engine.provider = makeProvider('Items');

        let cfg1Calls = 0;
        engine.loadSingleImpl = async (config) => {
            if (config.PropertyName === '_items') {
                cfg1Calls++;
                if (cfg1Calls <= 2) {
                    throw new Error('network down');
                }
                engine.HandleSingleViewResult(config, { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' });
            } else {
                engine.HandleSingleViewResult(config, { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' });
            }
        };

        const ev = { type: 'save', saveSubType: 'update', baseEntity: makeMockEntity('Items', { ID: '1' }) } as BaseEntityEvent;
        await engine.RunProcessEvents([ev]);

        // Sibling config _items2 MUST still have refreshed despite _items throwing!
        expect(engine.loadSingleCalls).toEqual(['_items', '_items2']);

        // Retry 1 fires at 2000ms and ALSO throws -> must schedule Retry 2!
        await vi.advanceTimersByTimeAsync(2000);
        expect(cfg1Calls).toBe(2);

        // Retry 2 fires at +4000ms and succeeds!
        await vi.advanceTimersByTimeAsync(4000);
        expect(cfg1Calls).toBe(3);

        // Verify pending retry timer is cancelled if a direct recovery succeeds before timer fires
        cfg1Calls = 0;
        engine.loadSingleImpl = async (config) => {
            if (config.PropertyName === '_items') {
                cfg1Calls++;
                if (cfg1Calls === 1) throw new Error('transient');
                engine.HandleSingleViewResult(config, { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' });
            }
        };
        await engine.RunProcessEvents([ev]);
        expect(cfg1Calls).toBe(1);
        // Manual recovery succeeds before 2000ms timer fires
        engine.HandleSingleViewResult(cfg1, { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' });
        await vi.advanceTimersByTimeAsync(10000);
        // Retry timer must have been cancelled, so no redundant load ran
        expect(cfg1Calls).toBe(1);
    });

    it('BE-S6-10: applyDatasetItemMutations drops PrimaryKeyIndex on existsByRef create so subsequent updates do not insert duplicates', async () => {
        const engine = new ImmediateMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'dataset', DatasetName: 'DS', DatasetResultHandling: 'single_property', PropertyName: '_dataset', AutoRefresh: true });
        engine.provider = makeProvider('Items');

        const manuallyPushed = makeMockEntity('Items', { ID: 'pre-save-temp', Name: 'v1' });
        engine._dataset = { Items: [manuallyPushed] };

        // Trigger PrimaryKeyIndex build before save assigns server PK
        (engine as unknown as { findEntityIndexByPrimaryKeys(a: BaseEntity[], e: BaseEntity): number })
            .findEntityIndexByPrimaryKeys(engine._dataset.Items, makeMockEntity('Items', { ID: 'missing' }));

        // Save assigns server PK = 'server-42' on the manually-pushed ref
        manuallyPushed.MutatePK('server-42');
        await engine.RunDatasetMutation(
            [{ config: cfg, itemCode: 'Items', entityName: 'Items' }],
            { type: 'save', saveSubType: 'create', baseEntity: manuallyPushed } as BaseEntityEvent
        );

        // Now an update arrives from a different instance with PK = 'server-42'
        const updatedInstance = makeMockEntity('Items', { ID: 'server-42', Name: 'v2' });
        await engine.RunDatasetMutation(
            [{ config: cfg, itemCode: 'Items', entityName: 'Items' }],
            { type: 'save', saveSubType: 'update', baseEntity: updatedInstance } as BaseEntityEvent
        );

        expect(engine._dataset.Items).toHaveLength(1);
        expect((engine._dataset.Items[0] as unknown as { Name: string }).Name).toBe('v2');
    });

    it('BE-S6-11: syncLocalCacheForConfig removes deleted row using OldValues PK and upserts saved row using immutable clone', async () => {
        const storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);
        const removeSpy = vi.spyOn(LocalCacheManager.Instance, 'RemoveSingleEntity').mockResolvedValue(true);
        const upsertSpy = vi.spyOn(LocalCacheManager.Instance, 'UpsertSingleEntity').mockResolvedValue(true);
        vi.spyOn(LocalCacheManager.Instance, 'CanUpsertRowIntoSlot').mockReturnValue(true);

        const engine = new ImmediateMutationEngine();
        const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', CacheLocal: true, AutoRefresh: true });
        engine.SetConfigs([cfg]);
        engine.provider = makeProvider('Items');

        const existing = makeMockEntity('Items', { ID: 'row-1', Name: 'orig' });
        engine.SeedProperty(cfg, [existing]);

        // Deferred delete: NewRecord() already changed live entity PK to 'regenerated-2'
        const deletingEntity = makeMockEntity('Items', { ID: 'regenerated-2', Name: '' });
        await engine.RunImmediate(cfg, {
            type: 'delete',
            baseEntity: deletingEntity,
            payload: { OldValues: { ID: 'row-1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' } },
        } as BaseEntityEvent);
        await new Promise(r => setTimeout(r, 10));

        expect(removeSpy).toHaveBeenCalledTimes(1);
        const removedKey = removeSpy.mock.calls[0][1] as CompositeKey;
        expect(removedKey.GetValueByFieldName('ID')).toBe('row-1');

        // Save where caller mutates live entity during clone await
        let releaseClone!: () => void;
        engine.cloneGate = () => new Promise<void>(r => { releaseClone = r; });
        const savingEntity = makeMockEntity('Items', { ID: 'row-2', Name: 'saved-name' });
        const savePromise = engine.RunImmediate(cfg, { type: 'save', saveSubType: 'create', baseEntity: savingEntity } as BaseEntityEvent);
        await Promise.resolve();
        await Promise.resolve();
        savingEntity.MutatePK('mutated-after-save');
        savingEntity.Name = 'corrupted';
        releaseClone();
        await savePromise;
        await new Promise(r => setTimeout(r, 10));

        expect(upsertSpy).toHaveBeenCalledTimes(1);
        const upsertedData = upsertSpy.mock.calls[0][1] as Record<string, unknown>;
        const upsertedKey = upsertSpy.mock.calls[0][2] as CompositeKey;
        expect(upsertedKey.GetValueByFieldName('ID')).toBe('row-2');
        expect(upsertedData.Name).toBe('saved-name');
    });
});

/** An engine whose reads snapshot `Db` when they start and finish when the test says so. */
class RefreshRaceEngine extends ImmediateMutationEngine {
    public Db: Array<{ ID: string; Name: string; Status?: string; __mj_UpdatedAt: string }> = [];
    public Reads = 0;
    public PendingReads: Array<{ Finish(): void; Fail(): void; Throw(): void }> = [];

    public Setup(config: BaseEnginePropertyConfig): void {
        this.SetConfigs([config]);
        this.provider = makeProvider('Items');
        this.SeedProperty(config, this.snapshot());
        const read = (): Promise<RunViewResult> => {
            this.Reads++;
            const rows = this.snapshot();
            return new Promise<RunViewResult>((resolve, reject) => {
                const result = { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                this.PendingReads.push({
                    Finish: () => resolve(result),
                    Fail: () => resolve({ ...result, Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: 'timeout' }),
                    Throw: () => reject(new Error('connection dropped')),
                });
            });
        };
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(read);
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(params => Promise.all(params.map(read)));
    }

    public get Rows(): Record<string, string> {
        return Object.fromEntries((this._items as Array<BaseEntity & { ID: string; Name: string }>).map(r => [r.ID, r.Name]));
    }

    public BatchLoad(config: BaseEnginePropertyConfig): Promise<void> {
        return this.LoadMultipleEntityConfigs([config], {} as UserInfo, true);
    }

    public Raise(event: Partial<BaseEntityEvent>): Promise<boolean> {
        return this.HandleIndividualBaseEntityEvent(event as BaseEntityEvent);
    }

    public Save(row: { ID: string; Name: string; Status?: string; __mj_UpdatedAt: string }): Promise<boolean> {
        return this.Raise({ type: 'save', saveSubType: 'update', baseEntity: makeMockEntity('Items', row) });
    }

    public Delete(id: string): Promise<boolean> {
        return this.Raise({ type: 'delete', baseEntity: makeMockEntity('Items', { ID: 'regenerated' }), payload: { OldValues: { ID: id } } });
    }

    private snapshot(): BaseEntity[] {
        return this.Db.map(row => makeMockEntity('Items', row));
    }
}

describe('BaseEngine saves and deletes that arrive while a refresh is reading', () => {
    const T1 = '2026-01-01T00:00:00.000Z';
    const T2 = '2026-01-02T00:00:00.000Z';
    const T3 = '2026-01-03T00:00:00.000Z';
    const LONGER_THAN_ALL_RETRIES_MS = 30_000;
    const cfg = new BaseEnginePropertyConfig({ Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true });
    let engine: RefreshRaceEngine;

    const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        engine = new RefreshRaceEngine();
        engine.Db = [{ ID: '1', Name: 'v0', __mj_UpdatedAt: T1 }];
        engine.Setup(cfg);
        // Written by direct SQL: only a refresh can bring it in.
        engine.Db.push({ ID: 'oob', Name: 'direct', __mj_UpdatedAt: T2 });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('completes a refresh in one read under a steady stream of saves', async () => {
        const readMs = 80;
        const saveGapMs = 20;
        const streamMs = 4000;
        const refresh = engine.RefreshItem('_items', true);
        const finisher = setInterval(() => engine.PendingReads.shift()?.Finish(), readMs);
        let visibleAt = -1;
        let last = '';
        for (let elapsed = 0; elapsed < streamMs; elapsed += saveGapMs) {
            last = `v${elapsed}`;
            const row = { ID: '1', Name: last, __mj_UpdatedAt: new Date(Date.parse(T3) + elapsed).toISOString() };
            engine.Db[0] = row;
            void engine.Save(row);
            await vi.advanceTimersByTimeAsync(saveGapMs);
            if (visibleAt < 0 && 'oob' in engine.Rows) visibleAt = elapsed + saveGapMs;
        }
        clearInterval(finisher);
        await refresh;

        expect(visibleAt).toBe(readMs);
        expect(engine.Rows).toEqual({ '1': last, oob: 'direct' });
        expect(engine.Reads).toBe(1);
    });

    it('shows a saved row at once and keeps it when the older read commits', async () => {
        const refresh = engine.RefreshItem('_items', true);
        await engine.Save({ ID: '1', Name: 'edited', __mj_UpdatedAt: T3 });
        await engine.Save({ ID: '2', Name: 'created', __mj_UpdatedAt: T3 });
        expect(engine.Rows).toEqual({ '1': 'edited', '2': 'created' });

        engine.PendingReads[0].Finish();
        await refresh;
        expect(engine.Rows).toEqual({ '1': 'edited', '2': 'created', oob: 'direct' });
        expect(engine.GetDataMapArray('_items')).toBe(engine._items);
        expect(engine.Reads).toBe(1);
    });

    it('removes a deleted row at once and does not bring it back from the older read', async () => {
        engine.Db.push({ ID: 'unheld', Name: 'also deleted', __mj_UpdatedAt: T2 });
        const refresh = engine.RefreshItem('_items', true);
        await engine.Delete('1');
        await engine.Delete('unheld');
        expect(engine.Rows).toEqual({});

        engine.PendingReads[0].Finish();
        await refresh;
        expect(engine.Rows).toEqual({ oob: 'direct' });
        expect(engine.Reads).toBe(1);
    });

    it('keeps a save made during a batched full load', async () => {
        const load = engine.BatchLoad(cfg);
        await engine.Save({ ID: '1', Name: 'edited', __mj_UpdatedAt: T3 });
        engine.PendingReads[0].Finish();
        await load;
        expect(engine.Rows).toEqual({ '1': 'edited', oob: 'direct' });
    });

    it('keeps the row that was read when it is newer than the save', async () => {
        engine.Db[0] = { ID: '1', Name: 'newer elsewhere', __mj_UpdatedAt: T3 };
        const refresh = engine.RefreshItem('_items', true);
        await engine.Save({ ID: '1', Name: 'older local', __mj_UpdatedAt: T2 });
        engine.PendingReads[0].Finish();
        await refresh;
        expect(engine.Rows).toEqual({ '1': 'newer elsewhere', oob: 'direct' });
    });

    it('applies a save and then a delete of the engine\'s own row object', async () => {
        const held = engine._items[0] as ReturnType<typeof makeMockEntity>;
        const refresh = engine.RefreshItem('_items', true);
        held.Name = 'edited in place';
        await engine.Raise({ type: 'save', saveSubType: 'update', baseEntity: held });
        held.MutatePK('regenerated');
        await engine.Raise({ type: 'delete', baseEntity: held, payload: { OldValues: { ID: '1' } } });
        engine.PendingReads[0].Finish();
        await refresh;
        expect(engine.Rows).toEqual({ oob: 'direct' });
    });

    it('drops a row that a save moved out of a structured filter', async () => {
        const filtered = new BaseEnginePropertyConfig({
            Type: 'entity', EntityName: 'Items', PropertyName: '_items', AutoRefresh: true,
            Filter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Active' }] },
        });
        engine.SetConfigs([filtered]);
        const refresh = engine.RefreshItem('_items', true);
        await engine.Save({ ID: '1', Name: 'v0', Status: 'Disabled', __mj_UpdatedAt: T3 });
        engine.PendingReads[0].Finish();
        await refresh;
        expect(engine.Rows).toEqual({ oob: 'direct' });
    });

    it('applies remote saves and deletes that arrive during the read', async () => {
        engine.Db.push({ ID: 'gone', Name: 'deleted remotely', __mj_UpdatedAt: T2 });
        const refresh = engine.RefreshItem('_items', true);
        const remote = (payload: Record<string, unknown>): Promise<boolean> =>
            engine.Raise({ type: 'remote-invalidate', entityName: 'Items', baseEntity: null, payload });
        await remote({ action: 'save', recordData: JSON.stringify({ ID: '1', Name: 'edited remotely', __mj_UpdatedAt: T3 }) });
        await remote({ action: 'delete', primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'gone' }]) });
        expect(engine.Rows).toEqual({ '1': 'edited remotely' });

        engine.PendingReads[0].Finish();
        await refresh;
        expect(engine.Rows).toEqual({ '1': 'edited remotely', oob: 'direct' });
        expect(engine.Reads).toBe(1);
    });

    for (const outcome of ['Fail', 'Throw'] as const) {
        it(`keeps a save made during a refresh that ends in ${outcome}, and reloads later`, async () => {
            const refresh = engine.RefreshItem('_items', true).catch(() => undefined);
            const row = { ID: '2', Name: 'created', __mj_UpdatedAt: T3 };
            engine.Db.push(row);
            await engine.Save(row);
            engine.PendingReads[0][outcome]();
            await refresh;
            expect(engine.Rows).toEqual({ '1': 'v0', '2': 'created' });
            expect(engine.Reads).toBe(1);

            await vi.advanceTimersByTimeAsync(LONGER_THAN_ALL_RETRIES_MS);
            expect(engine.Reads).toBe(2);
            engine.PendingReads[1].Finish();
            await settle();
            expect(engine.Rows).toEqual({ '1': 'v0', '2': 'created', oob: 'direct' });
        });
    }

    it('stops retrying after a bounded number of reads when saves continue and every read fails', async () => {
        const refresh = engine.RefreshItem('_items', true);
        const saveGapMs = 100;
        const readMs = 250;
        const finisher = setInterval(() => engine.PendingReads.shift()?.Fail(), readMs);
        for (let elapsed = 0; elapsed < LONGER_THAN_ALL_RETRIES_MS; elapsed += saveGapMs) {
            void engine.Save({ ID: '2', Name: `v${elapsed}`, __mj_UpdatedAt: new Date(Date.parse(T3) + elapsed).toISOString() });
            await vi.advanceTimersByTimeAsync(saveGapMs);
        }
        clearInterval(finisher);
        await refresh;
        const firstReadAndTwoRetries = 3;
        expect(engine.Reads).toBe(firstReadAndTwoRetries);
        expect(engine.Rows['2']).toBe(`v${LONGER_THAN_ALL_RETRIES_MS - saveGapMs}`);
    });
});
