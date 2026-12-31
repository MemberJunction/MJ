import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import {
    DatabaseProviderBase,
    SaveSQLResult,
    DeleteSQLResult,
    EntityInfo,
    EntityFieldInfo,
    UserInfo,
    BaseEntity,
    LocalCacheManager,
    RunViewParams,
} from '@memberjunction/core';

// Mock sql-formatter (used by SqlLoggingSessionImpl)
vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

/**
 * Concrete test subclass with mocked SQL execution for dataset caching tests.
 */
class TestProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return TestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return TestProvider._defaultPattern; }

    public QuoteIdentifier(name: string): string { return `"${name}"`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `LIMIT ${maxRows} OFFSET ${startRow}`;
    }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    // Track SQL calls
    public executeSQLCalls: Array<{ sql: string; params?: unknown[] }> = [];
    private executeSQLResults: Array<Record<string, unknown>[]> = [];
    private executeSQLCallIndex = 0;

    /**
     * Queue up results that will be returned by successive ExecuteSQL calls.
     */
    public setExecuteSQLResults(results: Array<Record<string, unknown>[]>): void {
        this.executeSQLResults = results;
        this.executeSQLCallIndex = 0;
    }

    override async ExecuteSQL<T>(sql?: string, params?: unknown[]): Promise<Array<T>> {
        this.executeSQLCalls.push({ sql: sql ?? '', params });
        const result = this.executeSQLResults[this.executeSQLCallIndex] ?? [];
        this.executeSQLCallIndex++;
        return result as unknown as Array<T>;
    }

    public resetState(): void {
        this.executeSQLCalls = [];
        this.executeSQLResults = [];
        this.executeSQLCallIndex = 0;
    }

    // Override TrustLocalCacheCompletely for testing
    private _trustCache = false;
    public setTrustLocalCache(trust: boolean): void { this._trustCache = trust; }
    override get TrustLocalCacheCompletely(): boolean { return this._trustCache; }
}

const mockUser: UserInfo = {
    ID: 'test-user-id',
    Name: 'Test User',
    Email: 'test@test.com',
} as UserInfo;

/**
 * Builds a mock dataset item metadata row as returned by the dataset items SQL query.
 */
function buildDatasetItemRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
    return {
        DatasetID: 'ds-001',
        Code: 'Entities',
        Entity: 'MJ: Entities',
        EntityID: 'ent-001',
        EntitySchemaName: '__mj',
        EntityBaseView: 'vwEntities',
        WhereClause: null,
        DateFieldToCheck: '__mj_UpdatedAt',
        DatasetItemUpdatedAt: '2026-01-01T00:00:00.000Z',
        DatasetUpdatedAt: '2026-01-01T00:00:00.000Z',
        Columns: null,
        ...overrides,
    };
}

describe('Dataset Caching in GetDatasetByName', () => {
    let provider: TestProvider;
    let cacheGetSpy: ReturnType<typeof vi.spyOn>;
    let cacheSetSpy: ReturnType<typeof vi.spyOn>;
    let cacheFingerprintSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        provider = new TestProvider();

        // Mock LocalCacheManager.Instance
        cacheGetSpy = vi.spyOn(LocalCacheManager.Instance, 'GetRunViewResult');
        cacheSetSpy = vi.spyOn(LocalCacheManager.Instance, 'SetRunViewResult').mockResolvedValue(undefined);
        cacheFingerprintSpy = vi.spyOn(LocalCacheManager.Instance, 'GenerateRunViewFingerprint')
            .mockImplementation((params: RunViewParams) => {
                const entity = params.EntityName?.trim() || 'Unknown';
                const filter = (typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '').trim();
                return `${entity}|${filter || '_'}|_|-1|0|_`;
            });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each(['driver', 'redis'])('evicts an equal-count %s slot after a newer update in the same second', async format => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        const invalidate = vi.spyOn(LocalCacheManager.Instance, 'InvalidateRunViewResult').mockResolvedValue(undefined);
        const before = new Date('2026-04-01T00:00:00.432Z');
        const after = new Date('2026-04-01T00:00:00.857Z');
        const item = buildDatasetItemRow();
        cacheGetSpy.mockResolvedValue({
            results: [{ ID: '1', Name: 'before', __mj_UpdatedAt: format === 'driver' ? before : before.toISOString() }],
            maxUpdatedAt: before.toISOString(), rowCount: 1,
        });
        const fresh = { ID: '1', Name: 'after', __mj_UpdatedAt: after };
        provider.setExecuteSQLResults([[item], [{ d: after, n: 1 }], [item], [fresh]]);
        await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        const data = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);
        expect(data.Results[0].LatestUpdateDate).toEqual(after);
        expect(data.Results[0].Results).toEqual([fresh]);
        expect(invalidate).toHaveBeenCalledTimes(1);
        expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    });

    it('falls back to SQL when cache is not available (TrustLocalCacheCompletely = false)', async () => {
        provider.setTrustLocalCache(false);

        // First call returns dataset item metadata, second returns entity data
        const itemRow = buildDatasetItemRow();
        const entityData = [{ ID: '1', Name: 'TestEntity', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' }];
        provider.setExecuteSQLResults([
            [itemRow],     // Dataset metadata query
            entityData,    // Batch query for the item
        ]);

        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(1);
        expect(result.Results[0].Code).toBe('Entities');
        expect(result.Results[0].Results).toEqual(entityData);
        // Should NOT have checked cache
        expect(cacheGetSpy).not.toHaveBeenCalled();
        // Should have made 2 SQL calls (metadata + batch)
        expect(provider.executeSQLCalls).toHaveLength(2);
    });

    it('uses cached data and skips SQL when cache hit occurs', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);

        const cachedRows = [
            { ID: '1', Name: 'Entity1', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' },
            { ID: '2', Name: 'Entity2', __mj_UpdatedAt: '2026-03-02T00:00:00.000Z' },
        ];
        cacheGetSpy.mockResolvedValue({
            results: cachedRows,
            maxUpdatedAt: '2026-03-02T00:00:00.000Z',
            rowCount: 2,
        });

        const itemRow = buildDatasetItemRow();
        provider.setExecuteSQLResults([
            [itemRow],     // Dataset metadata query (still needed to know what items exist)
            // NO second result needed — cache hit means no SQL batch
        ]);

        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(1);
        expect(result.Results[0].Results).toEqual(cachedRows);
        // Only 1 SQL call (metadata), no batch query
        expect(provider.executeSQLCalls).toHaveLength(1);
        // Cache was checked
        expect(cacheGetSpy).toHaveBeenCalledTimes(1);
        // No write-through needed (data was already cached)
        expect(cacheSetSpy).not.toHaveBeenCalled();
    });

    it('executes SQL for cache misses and writes through to cache', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);

        // Cache miss
        cacheGetSpy.mockResolvedValue(null);

        const itemRow = buildDatasetItemRow();
        const entityData = [{ ID: '1', Name: 'TestEntity', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' }];
        provider.setExecuteSQLResults([
            [itemRow],     // Dataset metadata
            entityData,    // SQL batch result
        ]);

        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        expect(result.Results[0].Results).toEqual(entityData);
        // 2 SQL calls: metadata + batch
        expect(provider.executeSQLCalls).toHaveLength(2);
        // Write-through to cache. toHaveBeenCalledWith is arity-strict: GenericDatabaseProvider
        // passes (fingerprint, params, results, maxUpdatedAt, aggregateResults?, totalRowCount?,
        // provider) and no options — MJ_Metadata rows are frozen like every other dataset's,
        // because the cache serves them to later readers (every client's metadata request).
        expect(cacheSetSpy).toHaveBeenCalledTimes(1);
        expect(cacheSetSpy).toHaveBeenCalledWith(
            expect.any(String),         // fingerprint
            expect.any(Object),         // synthetic params
            entityData,                 // results
            '2026-03-01T00:00:00.000Z', // maxUpdatedAt
            undefined,                  // aggregateResults
            undefined,                  // totalRowCount
            expect.anything(),          // provider (multi-provider migration: GenericDatabaseProvider passes `this`)
        );
    });

    it('does NOT mark a non-metadata dataset write as provider-internal scaffolding', async () => {
        // No dataset is provider-internal scaffolding. Every dataset is served to arbitrary consumers
        // (BaseEngine.Load hands `item.Results` — the live cached arrays — to every engine
        // subclass), so those slots must stay under the defensive deep-freeze or the original
        // corruption class stays open for the whole dataset path.
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheGetSpy.mockResolvedValue(null);

        const itemRow = buildDatasetItemRow();
        const entityData = [{ ID: '1', Name: 'ResourceType1', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' }];
        provider.setExecuteSQLResults([
            [itemRow],     // Dataset metadata
            entityData,    // SQL batch result
        ]);

        // No context user: this covers cache slot marking, not per-user scope (dataset-caller-scope.test.ts).
        const result = await provider.GetDatasetByName('ResourceTypes', undefined, undefined);

        expect(result.Success).toBe(true);
        expect(cacheSetSpy).toHaveBeenCalledTimes(1);
        // Assert on the effect, not the exact call shape: however the write is made, the
        // exemption flag must not be set for a dataset that is not MJ_Metadata.
        const optionsArg = cacheSetSpy.mock.calls[0]?.[8] as { ProviderInternalScaffolding?: boolean } | undefined;
        expect(optionsArg?.ProviderInternalScaffolding).toBeFalsy();
    });

    it('handles mixed cache hits and misses across multiple items', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);

        const entitiesRow = buildDatasetItemRow({ Code: 'Entities', Entity: 'MJ: Entities', EntityID: 'ent-001' });
        const rolesRow = buildDatasetItemRow({ Code: 'Roles', Entity: 'MJ: Roles', EntityID: 'ent-002', EntityBaseView: 'vwRoles' });

        // Entities = cache hit, Roles = cache miss
        const cachedEntities = [{ ID: '1', Name: 'Entity1', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' }];
        const batch = vi.spyOn(LocalCacheManager.Instance, 'GetRunViewResults').mockImplementation(async keys => {
            expect(keys).toHaveLength(2);
            return new Map([[keys[0], { results: cachedEntities, maxUpdatedAt: '2026-03-01T00:00:00.000Z', rowCount: 1 }]]);
        });

        const rolesData = [{ ID: 'r1', Name: 'Admin', __mj_UpdatedAt: '2026-02-15T00:00:00.000Z' }];
        provider.setExecuteSQLResults([
            [entitiesRow, rolesRow], // Dataset metadata
            rolesData,               // SQL batch for Roles only
        ]);

        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(2);

        expect(batch).toHaveBeenCalledTimes(1);
        expect(cacheGetSpy).not.toHaveBeenCalled();
        // Entities came from cache
        const entitiesResult = result.Results.find(r => r.Code === 'Entities');
        expect(entitiesResult?.Results).toEqual(cachedEntities);

        // Roles came from SQL
        const rolesResult = result.Results.find(r => r.Code === 'Roles');
        expect(rolesResult?.Results).toEqual(rolesData);

        // Only 2 SQL calls: metadata + 1 batch query (Roles only)
        expect(provider.executeSQLCalls).toHaveLength(2);
        // Write-through for Roles only
        expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    });

    it('bypasses ambiguous cache slots even if the request selects one of two codes on an entity', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheGetSpy.mockResolvedValue({ results: [{ ID: 'stale' }] });
        const fresh = [{ ID: 'new' }];
        provider.setExecuteSQLResults([
            [buildDatasetItemRow({ Code: 'First' }), buildDatasetItemRow({ Code: 'Second', EntityID: 'ENT-001' })],
            fresh,
        ]);
        const result = await provider.GetDatasetItemsByCode('MJ_Metadata', ['Second'], undefined, mockUser);
        expect(result.Results[0].Results).toEqual(fresh);
        expect(cacheGetSpy).not.toHaveBeenCalled();
        expect(cacheSetSpy).not.toHaveBeenCalled();
    });

    it('preserves original item order in results regardless of cache hit/miss order', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);

        const item1 = buildDatasetItemRow({ Code: 'Alpha', Entity: 'Alpha Entity', EntityID: 'a1', EntityBaseView: 'vwAlpha' });
        const item2 = buildDatasetItemRow({ Code: 'Beta', Entity: 'Beta Entity', EntityID: 'b1', EntityBaseView: 'vwBeta' });
        const item3 = buildDatasetItemRow({ Code: 'Gamma', Entity: 'Gamma Entity', EntityID: 'g1', EntityBaseView: 'vwGamma' });

        // Alpha = miss, Beta = hit, Gamma = miss
        const batch = vi.spyOn(LocalCacheManager.Instance, 'GetRunViewResults').mockImplementation(async keys => {
            expect(keys).toHaveLength(3);
            return new Map([[keys[1], { results: [{ ID: 'b' }], maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 1 }]]);
        });

        provider.setExecuteSQLResults([
            [item1, item2, item3], // metadata
            [{ ID: 'a' }],        // Alpha SQL
            [{ ID: 'g' }],        // Gamma SQL
        ]);

        // No context user: this covers result ordering, not per-user scope (dataset-caller-scope.test.ts).
        const result = await provider.GetDatasetByName('TestDataset', undefined, undefined);

        expect(result.Success).toBe(true);
        expect(batch).toHaveBeenCalledTimes(1);
        expect(cacheGetSpy).not.toHaveBeenCalled();
        expect(result.Results.map(item => item.Results[0].ID)).toEqual(['a', 'b', 'g']);
        // Order should match original items: Alpha, Beta, Gamma
        expect(result.Results[0].Code).toBe('Alpha');
        expect(result.Results[1].Code).toBe('Beta');
        expect(result.Results[2].Code).toBe('Gamma');
    });

    it('separates edits to either definition and projection while matching ISO and native dates', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheGetSpy.mockResolvedValue(null);
        const first = new Date('2026-04-01T00:00:00.432Z');
        const later = new Date('2026-04-01T00:00:00.857Z');
        for (const overrides of [
            { DatasetItemUpdatedAt: first },
            { DatasetItemUpdatedAt: first.toISOString() },
            { DatasetItemUpdatedAt: later },
            { DatasetItemUpdatedAt: first, DatasetUpdatedAt: later },
            { DatasetItemUpdatedAt: first, Columns: 'ID,Name' },
            { DatasetItemUpdatedAt: first, DateFieldToCheck: 'ModifiedOn' },
        ]) {
            provider.setExecuteSQLResults([[buildDatasetItemRow(overrides)], [{ ID: '1' }]]);
            await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);
        }
        const keys = cacheFingerprintSpy.mock.calls.map(call => call[3]);
        expect(keys).toHaveLength(6);
        expect(keys[0]).toBe(keys[1]);
        expect(new Set(keys).size).toBe(5);
    });

    it('refetches after a same-second projection edit instead of certifying the old columns', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheFingerprintSpy.mockRestore();
        const earlier = new Date('2026-04-01T00:00:00.432Z');
        const later = new Date('2026-04-01T00:00:00.857Z');
        const old = { ID: '1', __mj_UpdatedAt: earlier };
        const fresh = { ...old, Name: 'Fresh' };
        cacheGetSpy.mockResolvedValue(null);
        provider.setExecuteSQLResults([[buildDatasetItemRow({ DatasetItemUpdatedAt: earlier, Columns: 'ID,__mj_UpdatedAt' })], [old]]);
        await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);
        const firstKey = cacheSetSpy.mock.calls[0][0];
        cacheGetSpy.mockImplementation(async key => key === firstKey
            ? { results: [old], maxUpdatedAt: earlier.toISOString(), rowCount: 1 }
            : null);
        const changed = buildDatasetItemRow({ DatasetItemUpdatedAt: later, Columns: 'ID,Name,__mj_UpdatedAt' });
        provider.setExecuteSQLResults([[changed], [{ d: later, n: 1 }], [changed], [fresh]]);
        await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);
        expect(result.Results[0].Results).toEqual([fresh]);
        expect(result.Results[0].LatestUpdateDate).toEqual(later);
        expect(cacheSetSpy.mock.calls[1][0]).not.toBe(firstKey);
    });

    it('generates correct fingerprint with WhereClause + ItemFilter combined', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheGetSpy.mockResolvedValue(null);

        const itemRow = buildDatasetItemRow({
            Code: 'Entities',
            WhereClause: "SchemaName = '__mj'",
        });
        provider.setExecuteSQLResults([
            [itemRow],
            [{ ID: '1' }],
        ]);

        await provider.GetDatasetByName('MJ_Metadata', [{ ItemCode: 'Entities', Filter: "Status = 'Active'" }], mockUser);

        // Fingerprint should combine WhereClause AND ItemFilter
        expect(cacheFingerprintSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: Entities',
                ExtraFilter: "SchemaName = '__mj' AND (Status = 'Active')",
            }),
            // InstanceConnectionString is undefined in test context
            undefined,
            // No RLS clause is supplied on the dataset path...
            undefined,
            // ...but the dataset namespace segment is, so this item cannot share a cache slot
            // with a plain RunView of the same entity (PR #3425 review, finding M3).
            expect.stringMatching(/^MJ_Metadata\/Entities\//)
        );
    });

    it('namespaces the dataset slot so it cannot collide with a plain RunView key', async () => {
        // The collision this closes is exact: every shipped dataset item has a NULL WhereClause,
        // so without the segment the dataset write emits byte-for-byte the fingerprint of an
        // unfiltered `RunView` of the same entity — handing ordinary callers the deliberately
        // UNFROZEN scaffolding rows for MJ: Entities and friends.
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheGetSpy.mockResolvedValue(null);

        provider.setExecuteSQLResults([
            [buildDatasetItemRow({ Code: 'Entities' })],
            [{ ID: '1' }],
        ]);

        await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(cacheFingerprintSpy).toHaveBeenCalledWith(
            expect.objectContaining({ EntityName: 'MJ: Entities' }),
            undefined,
            undefined,
            expect.stringMatching(/^MJ_Metadata\/Entities\//)
        );
        // And every fingerprint call on this path carries a segment — read and write-through
        // alike, since a mismatch would mean dataset reads never find dataset writes.
        for (const call of cacheFingerprintSpy.mock.calls) {
            expect(call[3]).toMatch(/^MJ_Metadata\/Entities\//);
        }
    });
});

describe('Dataset Caching in GetDatasetStatusByName', () => {
    let provider: TestProvider;
    let cacheGetSpy: ReturnType<typeof vi.spyOn>;
    let datasetFingerprintSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        provider = new TestProvider();
        cacheGetSpy = vi.spyOn(LocalCacheManager.Instance, 'GetRunViewResult');
        datasetFingerprintSpy = vi.spyOn(LocalCacheManager.Instance, 'GenerateRunViewFingerprint')
            .mockImplementation((params: RunViewParams) => {
                const entity = params.EntityName?.trim() || 'Unknown';
                const filter = (typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '').trim();
                return `${entity}|${filter || '_'}|_|-1|0|_`;
            });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('reports same-second edits after the cached value and keeps the definition timestamp precise', async () => {
        const definition = new Date('2026-04-01T00:00:00.123Z');
        const cached = new Date('2026-04-01T00:00:00.432Z');
        const edited = new Date('2026-04-01T00:00:00.857Z');
        const item = buildDatasetItemRow({ DatasetItemUpdatedAt: definition, DatasetUpdatedAt: new Date(0) });
        provider.setExecuteSQLResults([[item], [{ d: edited, n: 1 }]]);
        const status = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        expect(status.Success).toBe(true);
        expect(status.LatestUpdateDate.getTime()).toBeGreaterThan(cached.getTime());
        expect(status.EntityUpdateDates[0].UpdateDate).toEqual(edited);
        expect(provider.executeSQLCalls[1].sql).not.toContain(definition.toISOString());
    });

    it.each([null, new Date('2026-04-01T00:00:00.432Z'), '2026-04-01T00:00:00.432Z'])(
        'uses the live definition as a floor over aggregate %s', async d => {
            const definition = new Date('2026-04-01T00:00:00.857Z');
            provider.setExecuteSQLResults([[buildDatasetItemRow({ DatasetUpdatedAt: definition })], [{ d, n: d ? 1 : 0 }]]);
            const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
            expect(result.LatestUpdateDate).toEqual(definition);
            expect(result.EntityUpdateDates[0].UpdateDate).toEqual(definition);
            expect(provider.executeSQLCalls[1].sql).not.toContain('CASE');
        }
    );

    it.each([
        { n: 1 }, { d: null }, { d: null, n: null }, { d: null, n: -1 },
        { d: 'malformed', n: 1 }, { d: null, n: '' }, { d: null, n: '1.25' },
    ])('rejects invalid aggregate %j', async row => {
        provider.setExecuteSQLResults([[buildDatasetItemRow()], [row]]);
        const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        expect(result.Success).toBe(false);
        expect(result.EntityUpdateDates).toHaveLength(0);
    });

    it('refuses more than one aggregate row per item', async () => {
        provider.setExecuteSQLResults([[buildDatasetItemRow()], [{ d: null, n: 1 }, { d: null, n: 2 }]]);
        const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        expect(result.Success).toBe(false);
    });

    it('applies the live floor to coarser custom fields without rounding it in SQL', async () => {
        const definition = new Date('2026-04-01T00:00:00.999Z');
        const item = buildDatasetItemRow({ DateFieldToCheck: 'ChangedOn', DatasetUpdatedAt: definition });
        provider.setExecuteSQLResults([[item], [{ d: new Date('2026-04-01T00:00:00.000Z'), n: '2' }]]);
        const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        expect(result.LatestUpdateDate).toEqual(definition);
        expect(result.EntityUpdateDates[0].RowCount).toBe(2);
        expect(provider.executeSQLCalls[1].sql).not.toContain(definition.toISOString());
    });

    it('keeps database maxima for custom date fields', async () => {
        const item = buildDatasetItemRow({ DateFieldToCheck: 'ChangedOn' });
        provider.setExecuteSQLResults([[item], [{ d: '2026-04-01T00:00:00.432Z', n: 1 }]]);
        const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);
        expect(result.LatestUpdateDate).toEqual(new Date('2026-04-01T00:00:00.432Z'));
        expect(provider.executeSQLCalls[1].sql).toContain('MAX("ChangedOn")');
    });

    it('skips only exact empty filters while preserving item order, timestamps and row counts', async () => {
        const definition = new Date('2026-04-01T00:00:00.857Z');
        const items = ['First', 'Skip', 'Last'].map(Code =>
            buildDatasetItemRow({ Code, EntityID: Code, Entity: Code, DatasetItemUpdatedAt: definition }));
        const filters = [{ ItemCode: 'Skip', Filter: ' 1 = 0 ' }, { ItemCode: 'Last', Filter: '1=0 OR ID=1' }];
        provider.setExecuteSQLResults([items, [{ d: null, n: 0 }], [{ d: new Date(0), n: 3 }]]);
        const status = await provider.GetDatasetStatusByName('MJ_Metadata', filters, mockUser);
        expect(provider.executeSQLCalls).toHaveLength(3);
        expect(provider.executeSQLCalls[2].sql).toContain('1=0 OR ID=1');
        expect(status.EntityUpdateDates.map(e => [e.EntityName, e.RowCount, e.UpdateDate])).toEqual([
            ['First', 0, definition], ['Skip', 0, definition], ['Last', 3, definition],
        ]);
    });

    it('answers all-empty filters from live definitions without an aggregate batch', async () => {
        const batch = vi.spyOn(provider, 'ExecuteSQLBatch');
        provider.setExecuteSQLResults([[buildDatasetItemRow()]]);
        const result = await provider.GetDatasetStatusByName('MJ_Metadata', [{ ItemCode: 'Entities', Filter: '1=0' }], mockUser);
        expect(result.Success).toBe(true);
        expect(result.EntityUpdateDates[0].RowCount).toBe(0);
        expect(result.LatestUpdateDate).toEqual(new Date('2026-01-01T00:00:00.000Z'));
        expect(batch).not.toHaveBeenCalled();
    });

    it('does not let a skipped item mask a missing aggregate', async () => {
        provider.setExecuteSQLResults([[buildDatasetItemRow(), buildDatasetItemRow({ Code: 'Skip' })], []]);
        const result = await provider.GetDatasetStatusByName('MJ_Metadata', [{ ItemCode: 'Skip', Filter: '1=0' }], mockUser);
        expect(result.Success).toBe(false);
        expect(result.EntityUpdateDates).toHaveLength(0);
    });

    it('derives status from SQL even when every item is cached — the oracle never reads the cache it validates', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);

        // A populated cache slot that a stale-serving bug would happily answer from. Its
        // timestamps are OLDER than what SQL reports below — if status ever comes from here
        // again, the RowCount/UpdateDate assertions catch it.
        cacheGetSpy.mockResolvedValue({
            results: [
                { ID: '1', Name: 'Entity1', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' },
                { ID: '2', Name: 'Entity2', __mj_UpdatedAt: '2026-03-15T00:00:00.000Z' },
            ],
            maxUpdatedAt: '2026-03-15T00:00:00.000Z',
            rowCount: 2,
        });

        const itemRow = buildDatasetItemRow();
        const statusResult = [{ d: '2026-04-01T00:00:00.000Z', n: 7 }];
        provider.setExecuteSQLResults([
            [itemRow],    // Dataset metadata
            statusResult, // SQL status query — ALWAYS executed
        ]);

        const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        expect(result.EntityUpdateDates).toHaveLength(1);
        expect(result.EntityUpdateDates[0].EntityName).toBe('MJ: Entities');
        expect(provider.executeSQLCalls[1].sql).toContain('MAX("__mj_UpdatedAt") AS "d", COUNT(*) AS "n"');
        // Status is the SQL answer, not the cached slot's
        expect(result.EntityUpdateDates[0].RowCount).toBe(7);
        expect(new Date(result.EntityUpdateDates[0].UpdateDate).toISOString()).toBe('2026-04-01T00:00:00.000Z');
        // 2 SQL calls: metadata + status batch — the cache never short-circuits the status query.
        // GetDatasetStatusByName is the staleness ORACLE for RefreshIfNeeded; deriving its answer
        // from the cache under validation closed a loop where a slot the write path failed to
        // maintain reported itself current forever (the FLS over-the-wire leak).
        expect(provider.executeSQLCalls).toHaveLength(2);
        expect(cacheGetSpy).not.toHaveBeenCalled();
        expect(datasetFingerprintSpy).not.toHaveBeenCalled();
    });

    it('falls back to SQL for cache misses in status check', async () => {
        provider.setTrustLocalCache(true);
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        cacheGetSpy.mockResolvedValue(null); // Cache miss

        const itemRow = buildDatasetItemRow();
        const statusResult = [{ d: '2026-03-01T00:00:00.000Z', n: 5 }];
        provider.setExecuteSQLResults([
            [itemRow],      // Dataset metadata
            statusResult,   // SQL status query
        ]);

        const result = await provider.GetDatasetStatusByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        expect(result.EntityUpdateDates[0].RowCount).toBe(5);
        // 2 SQL calls: metadata + status batch
        expect(provider.executeSQLCalls).toHaveLength(2);
    });

    it('composes the stored item WhereClause with the runtime filter in the status query, matching the data read', async () => {
        const itemRow = buildDatasetItemRow({ WhereClause: "Status = 'Active'" });
        const statusResult = [{ d: '2026-03-01T00:00:00.000Z', n: 5 }];
        provider.setExecuteSQLResults([
            [itemRow],
            statusResult,
        ]);

        const result = await provider.GetDatasetStatusByName(
            'MJ_Metadata',
            [{ ItemCode: 'Entities', Filter: "Name LIKE 'MJ:%'" }],
            mockUser
        );

        expect(result.Success).toBe(true);
        // Status must describe the SAME row set GetDatasetByName reads — stored WhereClause
        // AND'd with the runtime filter — or timestamps/rowcounts compare across different sets.
        const statusSQL = provider.executeSQLCalls[1].sql;
        expect(statusSQL).toContain(`WHERE Status = 'Active' AND (Name LIKE 'MJ:%')`);
    });
});

describe('computeLatestUpdateDate helper', () => {
    let provider: TestProvider;

    beforeEach(() => {
        provider = new TestProvider();
    });

    it('returns dataset max date when rows have no date field', () => {
        const item = buildDatasetItemRow({
            DatasetItemUpdatedAt: '2026-02-01T00:00:00.000Z',
            DatasetUpdatedAt: '2026-03-01T00:00:00.000Z',
        });
        const rows = [{ ID: '1', Name: 'test' }]; // No __mj_UpdatedAt

        const result = (provider as unknown as { computeLatestUpdateDate: (rows: unknown[], field: string, item: Record<string, unknown>) => Date })
            .computeLatestUpdateDate(rows, '__mj_UpdatedAt', item);

        expect(result.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    });

    it('returns row date when it is newer than dataset dates', () => {
        const item = buildDatasetItemRow({
            DatasetItemUpdatedAt: '2026-01-01T00:00:00.000Z',
            DatasetUpdatedAt: '2026-01-01T00:00:00.000Z',
        });
        const rows = [
            { ID: '1', __mj_UpdatedAt: '2026-06-01T00:00:00.000Z' },
            { ID: '2', __mj_UpdatedAt: '2026-03-01T00:00:00.000Z' },
        ];

        const result = (provider as unknown as { computeLatestUpdateDate: (rows: unknown[], field: string, item: Record<string, unknown>) => Date })
            .computeLatestUpdateDate(rows, '__mj_UpdatedAt', item);

        expect(result.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    });

    it('handles empty rows gracefully', () => {
        const item = buildDatasetItemRow({
            DatasetItemUpdatedAt: '2026-05-01T00:00:00.000Z',
            DatasetUpdatedAt: '2026-04-01T00:00:00.000Z',
        });

        const result = (provider as unknown as { computeLatestUpdateDate: (rows: unknown[], field: string, item: Record<string, unknown>) => Date })
            .computeLatestUpdateDate([], '__mj_UpdatedAt', item);

        expect(result.toISOString()).toBe('2026-05-01T00:00:00.000Z');
    });
});
