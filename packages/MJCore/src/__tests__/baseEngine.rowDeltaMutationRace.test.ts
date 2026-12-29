import { describe, it, expect, vi } from 'vitest';
import { BaseEngine, BaseEnginePropertyConfig } from '../generic/baseEngine';
import { BaseEntity, BaseEntityEvent } from '../generic/baseEntity';
import { UserInfo } from '../generic/securityInfo';
import { IMetadataProvider } from '../generic/interfaces';
import { CacheChangedEvent, CacheRowDeltaPayload } from '../generic/localCacheManager';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

class MockEntity {
    public ID = '';
    public Value = '';
    public __mj_UpdatedAt = '';
    public PrimaryKeys = [{ Name: 'ID', Value: '' }];
    public EntityInfo = {
        Name: 'Widgets',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, IsUniqueIdentifier: false },
            { Name: 'Value', IsPrimaryKey: false, IsUniqueIdentifier: false },
            { Name: '__mj_UpdatedAt', IsPrimaryKey: false, IsUniqueIdentifier: false },
        ],
        PrimaryKeys: [{ Name: 'ID', IsUniqueIdentifier: false }],
        FieldByName: () => ({ IsUniqueIdentifier: false }),
    };

    constructor(data?: Record<string, unknown>) {
        if (data) {
            this.LoadFromData(data);
        }
    }

    public LoadFromData(data: Record<string, unknown>): boolean {
        this.ID = String(data.ID ?? '');
        this.Value = String(data.Value ?? '');
        this.__mj_UpdatedAt = String(data.__mj_UpdatedAt ?? '');
        this.PrimaryKeys = [{ Name: 'ID', Value: this.ID }];
        return true;
    }

    public Get(fieldName: string): unknown {
        if (fieldName === 'ID') return this.ID;
        if (fieldName === 'Value') return this.Value;
        if (fieldName === '__mj_UpdatedAt') return this.__mj_UpdatedAt;
        return undefined;
    }

    public GetAll(): Record<string, unknown> {
        return {
            ID: this.ID,
            Value: this.Value,
            __mj_UpdatedAt: this.__mj_UpdatedAt,
        };
    }

    public Save(): Promise<boolean> {
        return Promise.resolve(true);
    }
}

class RaceTestEngine extends BaseEngine<RaceTestEngine> {
    public _items: MockEntity[] = [];
    public loadSingleConfigCalls = 0;

    public async Config(_forceRefresh?: boolean, _contextUser?: UserInfo): Promise<void> {
        // no-op
    }

    public SetConfigsForTest(configs: BaseEnginePropertyConfig[]): void {
        (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = configs;
    }

    public SetProviderForTest(provider: IMetadataProvider): void {
        (this as unknown as { _provider: IMetadataProvider })._provider = provider;
    }

    public SeedItemsForTest(config: BaseEnginePropertyConfig, rows: MockEntity[]): void {
        this._items = rows;
        (this as unknown as { _dataMap: Map<string, unknown> })._dataMap.set(config.PropertyName, {
            entityName: config.EntityName,
            data: rows,
            loadedSuccessfully: true,
        });
    }

    protected override async LoadSingleConfig(_config: BaseEnginePropertyConfig, _contextUser: UserInfo): Promise<void> {
        this.loadSingleConfigCalls++;
    }

    public OnExternalCacheChangeForTest(config: BaseEnginePropertyConfig, event: CacheChangedEvent): Promise<void> {
        return (this as unknown as {
            OnExternalCacheChange: (c: BaseEnginePropertyConfig, e: CacheChangedEvent) => Promise<void>;
        }).OnExternalCacheChange(config, event);
    }

    public ApplyImmediateMutationForTest(config: BaseEnginePropertyConfig, event: BaseEntityEvent): Promise<void> {
        return this.applyImmediateMutation(config, event);
    }
}

describe('BaseEngine row_delta race with applyImmediateMutation', () => {
    it('does not regress a middle row updated by applyImmediateMutation while row_delta is materializing', async () => {
        const deltaMatStarted = deferred();
        const releaseDeltaMat = deferred();
        let pauseNextGetEntity = true;

        const provider = {
            EntityByName: () => ({
                Name: 'Widgets',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, IsUniqueIdentifier: false },
                    { Name: 'Value', IsPrimaryKey: false, IsUniqueIdentifier: false },
                    { Name: '__mj_UpdatedAt', IsPrimaryKey: false, IsUniqueIdentifier: false },
                ],
                PrimaryKeys: [{ Name: 'ID', IsUniqueIdentifier: false }],
                FieldByName: () => ({ IsUniqueIdentifier: false }),
            }),
            GetEntityObject: vi.fn(async () => {
                if (pauseNextGetEntity) {
                    pauseNextGetEntity = false;
                    deltaMatStarted.resolve();
                    await releaseDeltaMat.promise;
                }
                return new MockEntity();
            }),
        } as unknown as IMetadataProvider;

        const engine = new RaceTestEngine();
        engine.SetProviderForTest(provider);
        const config = new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Widgets',
            PropertyName: '_items',
        });
        engine.SetConfigsForTest([config]);

        const row0 = new MockEntity({ ID: 'r0', Value: 'V1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' });
        const row1 = new MockEntity({ ID: 'r1', Value: 'V1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' });
        const row2 = new MockEntity({ ID: 'r2', Value: 'V1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' });
        engine.SeedItemsForTest(config, [row0, row1, row2]);

        const deltaPayload: CacheRowDeltaPayload = {
            upsertedRows: [{ ID: 'r1', Value: 'V2', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' }],
            deletedPrimaryKeys: [],
            primaryKeyFields: ['ID'],
            maxUpdatedAt: '2026-01-02T00:00:00.000Z',
            rowCount: 3,
            totalRowCount: 3,
        };
        const deltaEvent = {
            Action: 'row_delta',
            Data: JSON.stringify(deltaPayload),
        } as unknown as CacheChangedEvent;

        const deltaPromise = engine.OnExternalCacheChangeForTest(config, deltaEvent);
        await deltaMatStarted.promise;

        // Local save updates middle row r1 to V3 via applyImmediateMutation while delta V2 is materializing.
        const savedV3 = new MockEntity({ ID: 'r1', Value: 'V3', __mj_UpdatedAt: '2026-01-03T00:00:00.000Z' });
        await engine.ApplyImmediateMutationForTest(config, {
            type: 'save',
            saveSubType: 'update',
            baseEntity: savedV3 as unknown as BaseEntity,
            payload: null,
        });

        expect(engine._items[1].Value).toBe('V3');

        // Release the older V2 row_delta materialization.
        releaseDeltaMat.resolve();
        await deltaPromise;

        // The older V2 delta must NOT overwrite V3; it should fall back to reload instead.
        expect(engine._items[1].Value).toBe('V3');
        expect(engine.loadSingleConfigCalls).toBe(1);
    });

    it('does not regress an in-place (existsByRef) update from applyImmediateMutation while row_delta is materializing', async () => {
        const deltaMatStarted = deferred();
        const releaseDeltaMat = deferred();

        const provider = {
            EntityByName: () => ({
                Name: 'Widgets',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, IsUniqueIdentifier: false },
                    { Name: 'Value', IsPrimaryKey: false, IsUniqueIdentifier: false },
                    { Name: '__mj_UpdatedAt', IsPrimaryKey: false, IsUniqueIdentifier: false },
                ],
                PrimaryKeys: [{ Name: 'ID', IsUniqueIdentifier: false }],
                FieldByName: () => ({ IsUniqueIdentifier: false }),
            }),
            GetEntityObject: vi.fn(async () => {
                deltaMatStarted.resolve();
                await releaseDeltaMat.promise;
                return new MockEntity();
            }),
        } as unknown as IMetadataProvider;

        const engine = new RaceTestEngine();
        engine.SetProviderForTest(provider);
        const config = new BaseEnginePropertyConfig({
            Type: 'entity',
            EntityName: 'Widgets',
            PropertyName: '_items',
        });
        engine.SetConfigsForTest([config]);

        const row0 = new MockEntity({ ID: 'r0', Value: 'V1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' });
        const row1 = new MockEntity({ ID: 'r1', Value: 'V1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' });
        const row2 = new MockEntity({ ID: 'r2', Value: 'V1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' });
        engine.SeedItemsForTest(config, [row0, row1, row2]);

        const deltaPayload: CacheRowDeltaPayload = {
            upsertedRows: [{ ID: 'r1', Value: 'V2', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' }],
            deletedPrimaryKeys: [],
            primaryKeyFields: ['ID'],
            maxUpdatedAt: '2026-01-02T00:00:00.000Z',
            rowCount: 3,
            totalRowCount: 3,
        };
        const deltaEvent = {
            Action: 'row_delta',
            Data: JSON.stringify(deltaPayload),
        } as unknown as CacheChangedEvent;

        const deltaPromise = engine.OnExternalCacheChangeForTest(config, deltaEvent);
        await deltaMatStarted.promise;

        // Mutate the cached instance in place and raise save for the same reference.
        row1.Value = 'V3';
        row1.__mj_UpdatedAt = '2026-01-03T00:00:00.000Z';
        await engine.ApplyImmediateMutationForTest(config, {
            type: 'save',
            saveSubType: 'update',
            baseEntity: row1 as unknown as BaseEntity,
            payload: null,
        });

        releaseDeltaMat.resolve();
        await deltaPromise;

        expect(engine._items[1].Value).toBe('V3');
        expect(engine.loadSingleConfigCalls).toBe(1);
    });
});
