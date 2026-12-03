import { describe, it, expect, vi } from 'vitest';
import { BaseEngine, BaseEnginePropertyConfig } from '../generic/baseEngine';
import { UserInfo } from '../generic/securityInfo';
import { DatasetResultType, IMetadataProvider, ProviderType } from '../generic/interfaces';

/**
 * A dataset config that declares its constituent `Entities` goes through the same all-or-nothing
 * read check as entity configs: when the user cannot read one of them, no config is loaded.
 */
const USER = { ID: 'u1', Email: 'user@example.com' } as unknown as UserInfo;

class TestEngine extends BaseEngine<TestEngine> {
    public _datasetMeta: Record<string, unknown[]> | undefined;

    public async Config(): Promise<void> {
        // configs are passed to LoadConfigsForTest directly
    }

    public UseProviderForTest(provider: IMetadataProvider): void {
        (this as unknown as { _provider: IMetadataProvider })._provider = provider;
    }

    public async LoadConfigsForTest(configs: Partial<BaseEnginePropertyConfig>[]): Promise<void> {
        await this.LoadConfigs(configs, USER);
    }

    public async LoadDatasetForTest(config: Partial<BaseEnginePropertyConfig>): Promise<void> {
        await this.LoadSingleDatasetConfig(new BaseEnginePropertyConfig(config), USER, false);
    }

    public EntryFor(propertyName: string) {
        return (this as unknown as { _dataMap: Map<string, { loadedSuccessfully: boolean }> })._dataMap.get(propertyName);
    }
}

function datasetConfig(): Partial<BaseEnginePropertyConfig> {
    return {
        Type: 'dataset',
        DatasetName: 'Template_Metadata',
        DatasetResultHandling: 'single_property',
        PropertyName: '_datasetMeta',
        Entities: ['MJ: Templates', 'MJ: Template Contents'],
    };
}

function okDataset(): DatasetResultType {
    return {
        DatasetID: 'D1',
        DatasetName: 'Template_Metadata',
        Success: true,
        Status: '',
        LatestUpdateDate: new Date('2026-06-01T00:00:00.000Z'),
        Results: [],
    };
}

function failedDataset(status: string): DatasetResultType {
    return { ...okDataset(), DatasetID: '', Success: false, Status: status, LatestUpdateDate: null as unknown as Date };
}

function makeProvider(unreadable: string[], providerType?: ProviderType, dataset: DatasetResultType = okDataset()) {
    const getAndCache = vi.fn().mockResolvedValue(dataset);
    const provider = {
        ProviderType: providerType,
        CurrentUser: USER,
        EntityByName: (name: string) => ({
            Name: name,
            GetUserPermisions: () => ({ CanRead: !unreadable.includes(name) }),
        }),
        GetAndCacheDatasetByName: getAndCache,
    } as unknown as IMetadataProvider;
    return { provider, getAndCache };
}

describe('BaseEngine dataset permission gate', () => {
    it('skips a dataset config whose declared entity the user cannot read', async () => {
        const engine = new TestEngine();
        const { provider, getAndCache } = makeProvider(['MJ: Template Contents']);
        engine.UseProviderForTest(provider);

        await engine.LoadConfigsForTest([datasetConfig()]);

        expect(getAndCache).not.toHaveBeenCalled();
        expect(engine.IsPermissionConstrained).toBe(true);
        expect(engine.IsPropertyPermissionConstrained('_datasetMeta')).toBe(true);
        expect(engine._datasetMeta).toEqual({});
    });

    it('keeps a subclass default for a skipped single_property dataset', async () => {
        const engine = new TestEngine();
        engine._datasetMeta = { Templates: [] };
        const { provider } = makeProvider(['MJ: Templates']);
        engine.UseProviderForTest(provider);

        await engine.LoadConfigsForTest([datasetConfig()]);

        expect(engine._datasetMeta).toEqual({ Templates: [] });
    });

    it('loads the dataset when the user can read every declared entity', async () => {
        const engine = new TestEngine();
        const { provider, getAndCache } = makeProvider([]);
        engine.UseProviderForTest(provider);

        await engine.LoadConfigsForTest([datasetConfig()]);

        expect(getAndCache).toHaveBeenCalledTimes(1);
        expect(engine.IsPermissionConstrained).toBe(false);
    });

    it('skips the dataset config too when an entity config on the same engine is unreadable', async () => {
        const engine = new TestEngine();
        const { provider, getAndCache } = makeProvider(['MJ: Other']);
        engine.UseProviderForTest(provider);

        await engine.LoadConfigsForTest([
            datasetConfig(),
            { Type: 'entity', EntityName: 'MJ: Other', PropertyName: '_other' },
        ]);

        expect(getAndCache).not.toHaveBeenCalled();
        expect(engine.IsPermissionConstrained).toBe(true);
    });

    it('does not gate a dataset config on a database provider by the request user', async () => {
        const engine = new TestEngine();
        const { provider, getAndCache } = makeProvider(['MJ: Templates', 'MJ: Template Contents'], ProviderType.Database);
        engine.UseProviderForTest(provider);

        await engine.LoadConfigsForTest([datasetConfig()]);

        expect(getAndCache).toHaveBeenCalledTimes(1);
        expect(engine.IsPermissionConstrained).toBe(false);
        expect(engine.IsPropertyPermissionConstrained('_datasetMeta')).toBe(false);
    });

    it('still gates entity configs on a database provider', async () => {
        const engine = new TestEngine();
        const { provider, getAndCache } = makeProvider(['MJ: Other'], ProviderType.Database);
        engine.UseProviderForTest(provider);

        await engine.LoadConfigsForTest([
            datasetConfig(),
            { Type: 'entity', EntityName: 'MJ: Other', PropertyName: '_other' },
        ]);

        expect(getAndCache).not.toHaveBeenCalled();
        expect(engine.IsPermissionConstrained).toBe(true);
    });

    it('loads a failed dataset empty when the user cannot read a declared entity', async () => {
        const engine = new TestEngine();
        const { provider } = makeProvider(['MJ: Templates'], ProviderType.Network, failedDataset('Network connection reset'));
        engine.UseProviderForTest(provider);

        await engine.LoadDatasetForTest(datasetConfig());

        expect(engine.EntryFor('_datasetMeta')?.loadedSuccessfully).toBe(true);
        expect(engine._datasetMeta).toEqual({});
    });

    it('loads a failed dataset empty when the server status reports a read refusal', async () => {
        const engine = new TestEngine();
        const status = 'User user@example.com does not have read permissions on MJ: Template Contents';
        const { provider } = makeProvider([], ProviderType.Network, failedDataset(status));
        engine.UseProviderForTest(provider);
        const { Entities: _ignored, ...noEntities } = datasetConfig();

        await engine.LoadDatasetForTest(noEntities);

        expect(engine.EntryFor('_datasetMeta')?.loadedSuccessfully).toBe(true);
    });

    it('leaves a transient dataset failure unloaded so it is retried', async () => {
        const engine = new TestEngine();
        const { provider } = makeProvider([], ProviderType.Network, failedDataset('Network connection reset'));
        engine.UseProviderForTest(provider);

        await engine.LoadDatasetForTest(datasetConfig());

        expect(engine.EntryFor('_datasetMeta')?.loadedSuccessfully).toBe(false);
    });
});
