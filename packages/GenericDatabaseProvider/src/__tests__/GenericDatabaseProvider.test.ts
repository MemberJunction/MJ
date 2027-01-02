import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProvider, DoomedTransactionError } from '../GenericDatabaseProvider';
import { NamedQueryParameter, TypedQueryParameter } from '../typedQueryParameter';
import type { RowFilterParameterBinder } from '@memberjunction/core';
import { SqlLoggingSessionImpl } from '../SqlLogger';
import { SQLServerDialect, PostgreSQLDialect } from '@memberjunction/sql-dialect';

// Mock sql-formatter (used by SqlLoggingSessionImpl)
vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql, // passthrough for tests
}));

// Mock encryption engine for EncryptFieldValuesForSave tests
const mockEncryptionEngine = {
    Config: vi.fn(),
    Encrypt: vi.fn(),
    IsEncrypted: vi.fn().mockReturnValue(false),
    GetKeyByID: vi.fn().mockReturnValue({ Marker: '$ENC$' }),
};

vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() { return mockEncryptionEngine; }
    }
}));
import {
    DatabaseProviderBase,
    SaveSQLResult,
    DeleteSQLResult,
    ExecuteSQLOptions,
    EntityInfo,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityPermissionType,
    UserInfo,
    BaseEntity,
    CompositeKey,
    EntitySaveOptions,
    EntityDeleteOptions,
    QueryInfo,
    QueryCategoryInfo,
    Metadata,
    ProviderBase,
    ProviderConfigDataBase,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    LimitsConfigResolver,
    IsClientSafeRefusal,
    SQLMaxLength,
    QueryResultEnricherBase,
    RunView,
} from '@memberjunction/core';
import type { PostCommitToken, QueryExecutionSpec, RunQueryParams, RunViewParams } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { MJEntityAIActionEntity, MJQueryCategoryEntity, MJQueryEntityExtended } from '@memberjunction/core-entities';
import { QueryEngine } from '@memberjunction/core-entities';
import { EntityActionDispatchGuard, EntityActionEngineServer } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import { SimpleVectorServiceProvider } from '@memberjunction/ai-vectors-memory';
import { TransactionFrameTracker } from '../TransactionFrameTracker';
import { GetOrCreateReadLimits, ReadLimits, RunWithReadLimitsBudget } from '../ReadLimits.js';
import { SystemUserID } from '../systemUser';
import type { ExecuteSQLBatchOptions } from '../GenericDatabaseProvider';
import type { SaveCoercedValue, SaveCallBinding, SaveSQLFragment } from '../saveTypes.js';

/**
 * Concrete test subclass that provides minimal implementations of all abstract methods.
 * This allows us to test GenericDatabaseProvider's concrete methods in isolation.
 */
class TestGenericProvider extends GenericDatabaseProvider {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return TestGenericProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return TestGenericProvider._defaultPattern; }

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

    protected override get HasPhysicalTransaction(): boolean {
        return this.physicalOpen;
    }
    protected physicalOpen = false;
    protected override async BeginPhysicalTransaction(): Promise<void> {
        this.physicalOpen = true;
    }
    protected override async CommitPhysicalTransaction(): Promise<void> {
        this.physicalOpen = false;
    }
    protected override async RollbackPhysicalTransaction(): Promise<void> {
        this.physicalOpen = false;
    }

    // Expose protected virtual methods for testing
    public testBuildTopClause(maxRows: number): string { return this.BuildTopClause(maxRows); }
    public testBuildPaginationSQL(maxRows: number, startRow: number): string { return this.BuildPaginationSQL(maxRows, startRow); }
    public testBuildNonPaginatedLimitSQL(maxRows: number): string { return this.BuildNonPaginatedLimitSQL(maxRows); }
    public testTransformExternalSQLClause(clause: string, entityInfo: EntityInfo): string { return this.TransformExternalSQLClause(clause, entityInfo); }
    public testBuildTotalRowCountSQL(entityInfo: EntityInfo, usingPagination: boolean, maxRowsForQuery: number): string | null {
        return this.BuildTotalRowCountSQL(entityInfo, usingPagination, maxRowsForQuery);
    }
    public testGetEffectiveBaseView(entityInfo: EntityInfo, params: { DataSource?: 'Live' | 'Materialized'; AlternateBaseView?: string }): string {
        return this.GetEffectiveBaseView(entityInfo, params as unknown as RunViewParams);
    }
    public async testResolveEffectiveBaseViewTarget(
        entityInfo: EntityInfo,
        params: RunViewParams,
        user?: UserInfo
    ): Promise<{ schemaName: string; viewName: string }> {
        return this.resolveEffectiveBaseViewTarget(entityInfo, params, user);
    }
    public testAssertExternalRunViewParamsSupported(params: RunViewParams, entityName: string): void {
        this.assertExternalRunViewParamsSupported(params, entityName);
    }

    // Expose protected methods for testing
    public testEnqueueAfterSaveAIAction(params: { entityAIActionId: string; entityRecord: BaseEntity; actionId: string; modelId: string }, user: UserInfo): void {
        this.EnqueueAfterSaveAIAction(params, user);
    }

    public async testPostProcessRows(rows: Record<string, unknown>[], entityInfo: EntityInfo, user: UserInfo): Promise<Record<string, unknown>[]> {
        return this.PostProcessRows(rows, entityInfo, user);
    }

    public async testAdjustDatetimeFields(rows: Record<string, unknown>[], datetimeFields: EntityFieldInfo[], entityInfo: EntityInfo): Promise<Record<string, unknown>[]> {
        return this.AdjustDatetimeFields(rows, datetimeFields, entityInfo);
    }

    public async testRenderViewWhereClause(viewEntity: { WhereClause: string | null }, user: UserInfo, stack?: string[]): Promise<string> {
        // Cast to match expected type for testing
        return (this as GenericDatabaseProvider & { RenderViewWhereClause: (v: { WhereClause: string | null }, u: UserInfo, s?: string[]) => Promise<string> }).RenderViewWhereClause(viewEntity as Parameters<typeof this.testRenderViewWhereClause>[0], user, stack);
    }

    // Expose new protected methods for testing
    public testIsCacheCurrent(
        clientStatus: { maxUpdatedAt: string; rowCount: number },
        serverStatus: { maxUpdatedAt?: string; rowCount?: number },
    ): boolean {
        return this.isCacheCurrent(clientStatus, serverStatus);
    }

    public testBuildParameterPlaceholder(index: number): string {
        return this.BuildParameterPlaceholder(index);
    }

    public testResolveCategoryPath(categoryPath: string): string | null {
        return this.resolveCategoryPath(categoryPath);
    }

    public testEnrichQueryResults(rows: Record<string, unknown>[], params: RunQueryParams, query: MJQueryEntityExtended): Promise<Record<string, unknown>[]> {
        return this.enrichQueryResults(rows, params, query);
    }

    public testGetColumnsForDatasetItem(item: Record<string, unknown>, datasetName: string): string | null {
        return this.getColumnsForDatasetItem(item, datasetName);
    }

    // Allow tests to override QueryCategories getter
    private _testQueryCategories: QueryCategoryInfo[] | null = null;
    public setQueryCategories(cats: QueryCategoryInfo[]): void {
        this._testQueryCategories = cats;
        // Override the getter using Object.defineProperty on the instance
        Object.defineProperty(this, 'QueryCategories', {
            get: () => this._testQueryCategories ?? [],
            configurable: true,
        });
    }

    // Expose EncryptFieldValuesForSave for security testing
    public async testEncryptFieldValuesForSave(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        contextUser?: UserInfo,
        isNew?: boolean
    ): Promise<void> {
        return this.EncryptFieldValuesForSave(entity, fieldValues, contextUser, isNew);
    }

    // Track ExecuteSQL calls for Load testing
    public executeSQLCalls: Array<{ sql: string; params?: unknown[] }> = [];
    public executeSQLResults: Array<Record<string, unknown>[]> = [];
    private executeSQLCallIndex = 0;

    override async ExecuteSQL<T>(sql?: string, params?: unknown[], options?: { connectionSource?: unknown }): Promise<Array<T>> {
        if (!options?.connectionSource) {
            this.AssertAmbientTransactionUsable();
        }
        this.executeSQLCalls.push({ sql: sql ?? '', params });
        const result = this.executeSQLResults[this.executeSQLCallIndex] ?? [];
        this.executeSQLCallIndex++;
        return result as unknown as Array<T>;
    }

    public resetExecuteSQLState(): void {
        this.executeSQLCalls = [];
        this.executeSQLResults = [];
        this.executeSQLCallIndex = 0;
    }

    // These four are the dialect-specific save-call composition hooks
    // `GenerateSaveSQL` normally delegates to — but this test double's own
    // `GenerateSaveSQL` override above short-circuits with `{ fullSQL: '' }`
    // and never reaches them. Never exercised; stubbed only to satisfy
    // TypeScript's abstract-completeness check.
    protected CoerceSaveFieldValue(): SaveCoercedValue {
        throw new Error('Not supported in test double — GenerateSaveSQL is stubbed and never delegates here.');
    }
    protected RenderSaveCallBinding(): SaveCallBinding {
        throw new Error('Not supported in test double — GenerateSaveSQL is stubbed and never delegates here.');
    }
    protected WrapSaveCallForResult(): SaveSQLFragment {
        throw new Error('Not supported in test double — GenerateSaveSQL is stubbed and never delegates here.');
    }
    protected ProjectSaveCallToDatestamps(): SaveSQLFragment {
        throw new Error('Not supported in test double — GenerateSaveSQL is stubbed and never delegates here.');
    }
    protected WrapSaveCallWithRecordChange(): SaveSQLFragment {
        throw new Error('Not supported in test double — GenerateSaveSQL is stubbed and never delegates here.');
    }

    public AllocateSaveCallSuffixForPk(
        group: object | null,
        schemaName: string,
        baseTable: string,
        pkValues: unknown[],
    ): string {
        return this.allocateSaveCallSuffixForPk(group, schemaName, baseTable, pkValues);
    }
}

// Minimal mock user
const mockUser: UserInfo = {
    ID: 'test-user-id',
    Name: 'Test User',
    Email: 'test@test.com',
} as UserInfo;

describe('GenericDatabaseProvider', () => {
    let provider: TestGenericProvider;

    beforeEach(() => {
        provider = new TestGenericProvider();
    });

    describe('semantic search for specialist discovery', () => {
        const model = { ID: 'aaaabbbb-2222-4333-8444-111111111111' } as AIEngine['Models'][number];
        const doc = 'aaaabbbb-2222-4333-8444-222222222222';
        const vector = { vector: [1, 0] } as NonNullable<Awaited<ReturnType<AIEngine['EmbedText']>>>;

        class SearchProvider extends TestGenericProvider {
            public Search(modelID = model.ID) {
                return this.searchEntitiesSemanticPass(doc, 'invoice', 1, modelID, mockUser);
            }
        }

        beforeEach(() => {
            vi.useFakeTimers();
            vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([model]);
            vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(undefined);
        });

        afterEach(() => {
            SimpleVectorServiceProvider.InvalidateIndex(doc);
            vi.restoreAllMocks();
            vi.useRealTimers();
        });

        it.each([[890, 87], [656, 121], [20, 100]])('overlaps a %i ms embedding and a %i ms index load, then ranks once', async (embedMS, loadMS) => {
            const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
            const embed = vi.spyOn(AIEngine.Instance, 'EmbedText').mockImplementation(async () => {
                await wait(embedMS);
                return vector;
            });
            const read = vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
                await wait(loadMS);
                return {
                    Success: true, RowCount: 2, TotalRowCount: 2, ExecutionTime: loadMS, ErrorMessage: '',
                    Results: [
                        { ID: 'doc-other', RecordID: 'other', VectorJSON: '[0,1]' },
                        { ID: 'doc-billing', RecordID: 'billing', VectorJSON: '[1,0]' },
                    ],
                };
            });
            const rank = vi.spyOn(SimpleVectorServiceProvider.prototype, 'QueryIndex');
            const pending = new SearchProvider().Search();
            await vi.advanceTimersByTimeAsync(Math.max(embedMS, loadMS) - 1);
            expect(read).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'MJ: Entity Record Documents' }), mockUser);
            expect(embed).toHaveBeenCalledWith(model, 'invoice', undefined, { inputType: 'query' });
            expect(rank).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(rank).toHaveBeenCalledTimes(1);
            expect(await pending).toEqual([{ ID: 'billing', Score: 1, Metadata: { entityRecordDocumentId: 'doc-billing' } }]);
            expect(read).toHaveBeenCalledTimes(1);
            expect(embed).toHaveBeenCalledTimes(1);
        });

        it('does no work when the declared index model is missing', async () => {
            const embed = vi.spyOn(AIEngine.Instance, 'EmbedText');
            const prepare = vi.spyOn(SimpleVectorServiceProvider.prototype, 'PrepareIndex');
            expect(await new SearchProvider().Search('missing')).toEqual([]);
            expect(embed).not.toHaveBeenCalled();
            expect(prepare).not.toHaveBeenCalled();
        });

        it('retains lexical fallback on either failure, including a later rejection of the other operation', async () => {
            const embed = vi.spyOn(AIEngine.Instance, 'EmbedText');
            const prepare = vi.spyOn(SimpleVectorServiceProvider.prototype, 'PrepareIndex');
            const rank = vi.spyOn(SimpleVectorServiceProvider.prototype, 'QueryIndex');
            const db = new SearchProvider();
            embed.mockResolvedValueOnce(vector);
            prepare.mockResolvedValueOnce(false);
            expect(await db.Search()).toEqual([]);
            embed.mockRejectedValueOnce(new Error('embedding unavailable'));
            prepare.mockImplementationOnce(() => new Promise((_, reject) => setTimeout(() => reject(new Error('read failed')), 1)));
            expect(await db.Search()).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(rank).not.toHaveBeenCalled();
        });
    });

    describe('Config with a storage provider', () => {
        it('installs the configured storage before the base configuration runs', async () => {
            const shared = new InMemoryLocalStorageProvider();
            let seenDuringConfig: unknown;
            const baseConfig = vi.spyOn(ProviderBase.prototype, 'Config').mockImplementation(async function (this: ProviderBase) {
                seenDuringConfig = this.LocalStorageProvider;
                return true;
            });
            try {
                const data = new ProviderConfigDataBase({});
                data.LocalStorageProvider = shared;
                expect(await provider.Config(data)).toBe(true);
                expect(seenDuringConfig).toBe(shared);
                expect(provider.LocalStorageProvider).toBe(shared);
            } finally {
                baseConfig.mockRestore();
            }
        });

        it('keeps the default in-memory storage when none is configured', async () => {
            const baseConfig = vi.spyOn(ProviderBase.prototype, 'Config').mockResolvedValue(true);
            try {
                await provider.Config(new ProviderConfigDataBase({}));
                expect(provider.LocalStorageProvider).toBeInstanceOf(InMemoryLocalStorageProvider);
            } finally {
                baseConfig.mockRestore();
            }
        });
    });

    describe('Inheritance', () => {
        it('extends DatabaseProviderBase', () => {
            expect(provider).toBeInstanceOf(DatabaseProviderBase);
        });

        it('extends GenericDatabaseProvider', () => {
            expect(provider).toBeInstanceOf(GenericDatabaseProvider);
        });
    });

    describe('EnqueueAfterSaveAIAction', () => {
        it('method exists on the provider', () => {
            // Verify the protected method is accessible via our test wrapper
            expect(typeof provider.testEnqueueAfterSaveAIAction).toBe('function');
        });
    });

    describe('PostProcessRows', () => {
        it('returns empty array for empty input', async () => {
            const entityInfo = { Fields: [], DatetimeFields: [], BinaryFields: [] } as unknown as EntityInfo;
            const result = await provider.testPostProcessRows([], entityInfo, mockUser);
            expect(result).toEqual([]);
        });

        it('returns rows unchanged when no encrypted fields', async () => {
            const entityInfo = {
                Fields: [
                    { Name: 'ID', Encrypt: false, EncryptionKeyID: null },
                    { Name: 'Name', Encrypt: false, EncryptionKeyID: null },
                ],
                DatetimeFields: [],
                BinaryFields: [],
            } as unknown as EntityInfo;
            const rows = [{ ID: '1', Name: 'Test' }];
            const result = await provider.testPostProcessRows(rows, entityInfo, mockUser);
            expect(result).toEqual([{ ID: '1', Name: 'Test' }]);
        });

        it('returns null input unchanged', async () => {
            const entityInfo = { Fields: [], DatetimeFields: [], BinaryFields: [] } as unknown as EntityInfo;
            const result = await provider.testPostProcessRows(null as unknown as Record<string, unknown>[], entityInfo, mockUser);
            expect(result).toBeNull();
        });
    });

    describe('QuoteIdentifier / QuoteSchemaAndView (inherited)', () => {
        it('uses double quotes', () => {
            expect(provider.QuoteIdentifier('MyColumn')).toBe('"MyColumn"');
            expect(provider.QuoteSchemaAndView('__mj', 'vwUsers')).toBe('"__mj"."vwUsers"');
        });
    });

    describe('InternalRunView virtual hooks', () => {
        it('BuildTopClause returns empty by default', () => {
            expect(provider.testBuildTopClause(100)).toBe('');
        });

        it('BuildPaginationSQL returns LIMIT/OFFSET (test subclass)', () => {
            expect(provider.testBuildPaginationSQL(50, 10)).toBe('LIMIT 50 OFFSET 10');
        });

        it('BuildNonPaginatedLimitSQL returns empty by default', () => {
            expect(provider.testBuildNonPaginatedLimitSQL(100)).toBe('');
        });

        it('TransformExternalSQLClause returns clause unchanged by default', () => {
            const entityInfo = { Fields: [], DatetimeFields: [], BinaryFields: [] } as unknown as EntityInfo;
            expect(provider.testTransformExternalSQLClause('Status = 1', entityInfo)).toBe('Status = 1');
        });

        it('TransformExternalSQLClause passes empty string through', () => {
            const entityInfo = { Fields: [], DatetimeFields: [], BinaryFields: [] } as unknown as EntityInfo;
            expect(provider.testTransformExternalSQLClause('', entityInfo)).toBe('');
        });
    });

    describe('BuildTotalRowCountSQL', () => {
        // Minimal EntityInfo for SQL-shape assertions. Real methods on EntityInfo aren't needed here —
        // BuildTotalRowCountSQL only reads SchemaName + BaseView and passes them through QuoteSchemaAndView.
        const entityInfo = {
            SchemaName: '__mj',
            BaseView: 'vwEntities',
        } as unknown as EntityInfo;

        it('returns null when rows are NOT limited (no pagination, no MaxRows)', () => {
            // When the caller isn't limiting rows, there's no need for a count query —
            // retData.length IS the full row count. Returning null signals "don't run a count."
            expect(provider.testBuildTotalRowCountSQL(entityInfo, false, 0)).toBeNull();
        });

        it('returns count SQL when pagination IS being used', () => {
            const sql = provider.testBuildTotalRowCountSQL(entityInfo, true, 100);
            expect(sql).not.toBeNull();
            expect(sql).toContain('SELECT COUNT(*)');
            expect(sql).toContain('FROM "__mj"."vwEntities"');
        });

        // Regression for the "Explorer shows 100 of 100 on PG" bug:
        // Before this fix, countSQL was only emitted when `topSQL.length > 0`. PG's BuildTopClause
        // returns empty (PG uses LIMIT, not TOP), so non-paginated MaxRows queries never produced
        // a count — Explorer fell back to retData.length (the page size) and hid pagination controls.
        it('returns count SQL even WITHOUT pagination when MaxRows is set (PG fallback case)', () => {
            const sql = provider.testBuildTotalRowCountSQL(entityInfo, false, 100);
            expect(sql).not.toBeNull();
            expect(sql).toContain('SELECT COUNT(*)');
        });

        // Regression for the "PG case-folds the alias" bug:
        // PG folds unquoted identifiers to lowercase, so `AS TotalRowCount` returns a row keyed
        // `totalrowcount`. The consumer reads `countResult[0].TotalRowCount` and gets undefined.
        // Using `QuoteIdentifier` yields `"TotalRowCount"` on PG and `[TotalRowCount]` on SQL Server
        // — both preserve case.
        it('aliases the count via QuoteIdentifier (preserves case on PG)', () => {
            const sql = provider.testBuildTotalRowCountSQL(entityInfo, true, 100);
            // Test subclass's QuoteIdentifier uses double-quotes — verifies we're NOT emitting the
            // raw unquoted `AS TotalRowCount` that caused the PG bug.
            expect(sql).toContain('AS "TotalRowCount"');
            expect(sql).not.toMatch(/AS\s+TotalRowCount\s/);
        });
    });

    describe('GetEffectiveBaseView (DataSource routing)', () => {
        const baseViewEntity = { SchemaName: '__mj', BaseView: 'vwCustomers', CodeName: 'Customers' } as unknown as EntityInfo;
        // A query materialization's minted entity: its BaseView ALREADY is the materialized wrapper view.
        const queryMatEntity = { SchemaName: '__mj', BaseView: 'materialized_vwE2E_Sales_By_Region', CodeName: 'MJE2ESalesByRegion' } as unknown as EntityInfo;

        it('default (Live) returns the entity base view', () => {
            expect(provider.testGetEffectiveBaseView(baseViewEntity, {})).toBe('vwCustomers');
            expect(provider.testGetEffectiveBaseView(baseViewEntity, { DataSource: 'Live' })).toBe('vwCustomers');
        });
        it('base-view materialization: Materialized swaps the live view for materialized_vw<CodeName>', () => {
            expect(provider.testGetEffectiveBaseView(baseViewEntity, { DataSource: 'Materialized' })).toBe('materialized_vwCustomers');
        });
        it('query materialization: Materialized is a no-op (entity base view IS already the materialized view)', () => {
            // Regression: previously derived materialized_vw<CodeName> (= materialized_vwMJE2ESalesByRegion),
            // which does not exist — the minted CodeName differs from the query-derived view name.
            expect(provider.testGetEffectiveBaseView(queryMatEntity, { DataSource: 'Materialized' })).toBe('materialized_vwE2E_Sales_By_Region');
        });

        it('AlternateBaseView routes to the registered alternate view (including custom schema) and rejects Disabled/Materialized', async () => {
            const abvEntity = new EntityInfo({
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Customers',
                SchemaName: '__mj',
                BaseTable: 'Customer',
                BaseView: 'vwCustomers',
                EntityAlternateBaseViews: [
                    {
                        ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                        EntityID: '11111111-1111-4111-8111-111111111111',
                        Name: 'Active',
                        ViewName: 'vwActiveCustomers',
                        SchemaName: 'crm_ext',
                        Description: 'Active customers only',
                        Status: 'Active',
                        CachePolicy: 'Default',
                        Sequence: 1,
                    },
                    {
                        ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                        EntityID: '11111111-1111-4111-8111-111111111111',
                        Name: 'Legacy',
                        ViewName: 'vwLegacyCustomers',
                        SchemaName: null,
                        Description: 'Disabled legacy view',
                        Status: 'Disabled',
                        CachePolicy: 'Default',
                        Sequence: 2,
                    },
                ],
            });

            expect(provider.testGetEffectiveBaseView(abvEntity, { AlternateBaseView: 'Active' })).toBe('vwActiveCustomers');

            const target = await provider.testResolveEffectiveBaseViewTarget(abvEntity, {
                EntityName: 'Customers',
                AlternateBaseView: 'active',
            });
            expect(target).toEqual({ schemaName: 'crm_ext', viewName: 'vwActiveCustomers' });

            // Disabled fails loudly
            expect(() => provider.testGetEffectiveBaseView(abvEntity, { AlternateBaseView: 'Legacy' })).toThrow(/disabled/i);

            // Materialized + AlternateBaseView fails loudly
            expect(() =>
                provider.testGetEffectiveBaseView(abvEntity, { AlternateBaseView: 'Active', DataSource: 'Materialized' })
            ).toThrow(/Materialized/);

            // External data source rejects AlternateBaseView
            expect(() =>
                provider.testAssertExternalRunViewParamsSupported(
                    { EntityName: 'Customers', AlternateBaseView: 'Active' },
                    'Customers'
                )
            ).toThrow(/AlternateBaseView is not supported for external-data-source/);
        });
    });

    describe('UUID / Default function patterns (inherited)', () => {
        it('matches gen_random_uuid()', () => {
            expect(provider.IsUUIDGenerationFunction('gen_random_uuid()')).toBe(true);
        });

        it('matches uuid_generate_v4()', () => {
            expect(provider.IsUUIDGenerationFunction('uuid_generate_v4()')).toBe(true);
        });

        it('does NOT match NEWID()', () => {
            expect(provider.IsUUIDGenerationFunction('NEWID()')).toBe(false);
        });

        it('matches now()', () => {
            expect(provider.IsNonUUIDDatabaseFunction('now()')).toBe(true);
        });

        it('matches CURRENT_TIMESTAMP()', () => {
            expect(provider.IsNonUUIDDatabaseFunction('CURRENT_TIMESTAMP()')).toBe(true);
        });
    });

    describe('isCacheCurrent', () => {
        it('returns true when maxUpdatedAt and rowCount match', () => {
            const timestamp = '2024-01-15T10:00:00.000Z';
            expect(provider.testIsCacheCurrent(
                { maxUpdatedAt: timestamp, rowCount: 42 },
                { maxUpdatedAt: timestamp, rowCount: 42 },
            )).toBe(true);
        });

        it('returns false when rowCount differs', () => {
            const timestamp = '2024-01-15T10:00:00.000Z';
            expect(provider.testIsCacheCurrent(
                { maxUpdatedAt: timestamp, rowCount: 42 },
                { maxUpdatedAt: timestamp, rowCount: 43 },
            )).toBe(false);
        });

        it('returns false when maxUpdatedAt differs', () => {
            expect(provider.testIsCacheCurrent(
                { maxUpdatedAt: '2024-01-15T10:00:00.000Z', rowCount: 42 },
                { maxUpdatedAt: '2024-01-15T11:00:00.000Z', rowCount: 42 },
            )).toBe(false);
        });

        it('returns true when server maxUpdatedAt is undefined but rowCount is 0 (empty table)', () => {
            expect(provider.testIsCacheCurrent(
                { maxUpdatedAt: '2024-01-15T10:00:00.000Z', rowCount: 0 },
                { maxUpdatedAt: undefined, rowCount: 0 },
            )).toBe(true);
        });

        it('returns false when server maxUpdatedAt is undefined but client has rows', () => {
            expect(provider.testIsCacheCurrent(
                { maxUpdatedAt: '2024-01-15T10:00:00.000Z', rowCount: 5 },
                { maxUpdatedAt: undefined, rowCount: 5 },
            )).toBe(false);
        });
    });

    describe('BuildParameterPlaceholder', () => {
        it('returns PG-style $N by default', () => {
            expect(provider.testBuildParameterPlaceholder(0)).toBe('$1');
            expect(provider.testBuildParameterPlaceholder(1)).toBe('$2');
            expect(provider.testBuildParameterPlaceholder(9)).toBe('$10');
        });
    });

    describe('resolveCategoryPath', () => {
        beforeEach(() => {
            // The categories are in QueryEngine; the provider's deprecated getter is empty, as it is
            // unless the provider loads query metadata.
            provider.setQueryCategories([]);
            vi.spyOn(QueryEngine.Instance, 'QueryCategories', 'get').mockReturnValue([
                { ID: 'cat-1', Name: 'MJ', ParentID: null } as MJQueryCategoryEntity,
                { ID: 'cat-2', Name: 'AI', ParentID: 'cat-1' } as MJQueryCategoryEntity,
                { ID: 'cat-3', Name: 'Agents', ParentID: 'cat-2' } as MJQueryCategoryEntity,
            ]);
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('resolves a valid hierarchical path', () => {
            expect(provider.testResolveCategoryPath('/MJ/AI/Agents/')).toBe('cat-3');
        });

        it('resolves a path without leading/trailing slashes', () => {
            expect(provider.testResolveCategoryPath('MJ/AI')).toBe('cat-2');
        });

        it('returns null for non-existent path', () => {
            expect(provider.testResolveCategoryPath('/MJ/Unknown/')).toBeNull();
        });

        it('returns null for empty path', () => {
            expect(provider.testResolveCategoryPath('')).toBeNull();
        });

        it('returns null for path with only slashes', () => {
            expect(provider.testResolveCategoryPath('///')).toBeNull();
        });

        it('resolves case-insensitively', () => {
            expect(provider.testResolveCategoryPath('/mj/ai/agents/')).toBe('cat-3');
        });
    });

    describe('enrichQueryResults', () => {
        type EnrichOptions = Parameters<QueryResultEnricherBase['EnrichResults']>[0];
        const seen: EnrichOptions[] = [];

        class CapturingEnricher extends QueryResultEnricherBase {
            public async EnrichResults(opts: EnrichOptions): Promise<Record<string, unknown>[]> {
                seen.push(opts);
                return opts.rows;
            }
        }

        beforeEach(() => {
            seen.length = 0;
            MJGlobal.Instance.ClassFactory.Register(QueryResultEnricherBase, CapturingEnricher, 'GDPTestCapturingEnricher');
        });

        it('hands the enricher the query ID, and no QueryInfo when the provider does not load query metadata', async () => {
            const rows = [{ Total: 1 }];
            const params = { QueryID: 'q-1', Enrichment: { EnricherKey: 'GDPTestCapturingEnricher' } } as RunQueryParams;

            const result = await provider.testEnrichQueryResults(rows, params, { ID: 'q-1' } as MJQueryEntityExtended);

            expect(result).toBe(rows);
            expect(seen).toHaveLength(1);
            expect(seen[0].queryID).toBe('q-1');
            expect(seen[0].query).toBeUndefined();
        });
    });

    describe('getColumnsForDatasetItem', () => {
        it('returns * when no Columns specified', () => {
            const result = provider.testGetColumnsForDatasetItem({ Columns: null }, 'TestDataset');
            expect(result).toBe('*');
        });

        it('returns * for empty string Columns', () => {
            const result = provider.testGetColumnsForDatasetItem({ Columns: '' }, 'TestDataset');
            expect(result).toBe('*');
        });

        it('quotes specified column names', () => {
            const result = provider.testGetColumnsForDatasetItem(
                { Columns: 'ID,Name,Email' },
                'TestDataset',
            );
            // TestGenericProvider uses double-quote style
            expect(result).toBe('"ID","Name","Email"');
        });

        it('trims whitespace from column names', () => {
            const result = provider.testGetColumnsForDatasetItem(
                { Columns: ' ID , Name , Email ' },
                'TestDataset',
            );
            expect(result).toBe('"ID","Name","Email"');
        });
    });

    describe('Load', () => {
        it('builds correct SELECT SQL with QuoteIdentifier', async () => {
            const entityInfo = {
                Name: 'TestEntity',
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                PrimaryKeys: [
                    { Name: 'ID', CodeName: 'ID', NeedsQuotes: true },
                ],
                Fields: [],
                DatetimeFields: [],
                BinaryFields: [],
                RelatedEntities: [],
                UserExemptFromRowLevelSecurity: () => true,
                GetEffectiveRowFilterWhereClause: () => '',
            } as unknown as EntityInfo;

            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;

            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'abc-123' }],
            } as CompositeKey;

            provider.executeSQLResults = [
                [{ ID: 'abc-123', Name: 'Test Record' }],
            ];

            const result = await provider.Load(entity, compositeKey, null, mockUser);

            expect(result).toEqual({ ID: 'abc-123', Name: 'Test Record' });
            expect(provider.executeSQLCalls.length).toBeGreaterThanOrEqual(1);
            const sql = provider.executeSQLCalls[0].sql;
            expect(sql).toContain('"dbo"."vwTestEntities"');
            expect(sql).toContain('"ID"');
        });

        it('returns null when no record found', async () => {
            const entityInfo = {
                Name: 'TestEntity',
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                PrimaryKeys: [
                    { Name: 'ID', CodeName: 'ID', NeedsQuotes: true },
                ],
                Fields: [],
                DatetimeFields: [],
                BinaryFields: [],
                RelatedEntities: [],
                UserExemptFromRowLevelSecurity: () => true,
                GetEffectiveRowFilterWhereClause: () => '',
            } as unknown as EntityInfo;

            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;

            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'not-found' }],
            } as CompositeKey;

            provider.executeSQLResults = [[]]; // Empty result

            const result = await provider.Load(entity, compositeKey, null, mockUser);
            expect(result).toBeNull();
        });

        it('trims char fields', async () => {
            const entityInfo = {
                Name: 'TestEntity',
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                PrimaryKeys: [
                    { Name: 'ID', CodeName: 'ID', NeedsQuotes: false },
                ],
                Fields: [
                    { Name: 'Code', TSType: EntityFieldTSType.String, Type: 'char' },
                    { Name: 'Name', TSType: EntityFieldTSType.String, Type: 'varchar' },
                ],
                DatetimeFields: [],
                BinaryFields: [],
                RelatedEntities: [],
                UserExemptFromRowLevelSecurity: () => true,
                GetEffectiveRowFilterWhereClause: () => '',
            } as unknown as EntityInfo;

            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;

            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: '1' }],
            } as CompositeKey;

            provider.executeSQLResults = [
                [{ ID: 1, Code: 'ABC   ', Name: 'Test   ' }],
            ];

            const result = await provider.Load(entity, compositeKey, null, mockUser) as Record<string, unknown>;
            expect(result.Code).toBe('ABC'); // trimmed
            expect(result.Name).toBe('Test   '); // varchar not trimmed
        });
    });

    describe('Load — RLS exemption', () => {
        function makeEntityInfoWithRLS(opts: {
            exempt: boolean;
            rlsClause: string;
        }): EntityInfo {
            return {
                Name: 'TestEntity',
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                PrimaryKeys: [
                    { Name: 'ID', CodeName: 'ID', NeedsQuotes: true },
                ],
                Fields: [],
                DatetimeFields: [],
                BinaryFields: [],
                RelatedEntities: [],
                UserExemptFromRowLevelSecurity: () => opts.exempt,
                GetEffectiveRowFilterWhereClause: () => opts.exempt ? '' : opts.rlsClause,
            } as unknown as EntityInfo;
        }

        it('does NOT append RLS filter when user is exempt', async () => {
            const entityInfo = makeEntityInfoWithRLS({ exempt: true, rlsClause: 'OwnerID = 42' });
            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;
            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'abc-123' }],
            } as CompositeKey;

            provider.executeSQLResults = [
                [{ ID: 'abc-123', Name: 'Test' }],
            ];

            await provider.Load(entity, compositeKey, null, mockUser);

            const sql = provider.executeSQLCalls[0].sql;
            expect(sql).not.toContain('OwnerID');
            expect(sql).toContain('"ID"=');
        });

        it('appends RLS filter when user is NOT exempt', async () => {
            const entityInfo = makeEntityInfoWithRLS({ exempt: false, rlsClause: "OwnerID = '42'" });
            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;
            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'abc-123' }],
            } as CompositeKey;

            provider.executeSQLResults = [
                [{ ID: 'abc-123', Name: 'Test' }],
            ];

            await provider.Load(entity, compositeKey, null, mockUser);

            const sql = provider.executeSQLCalls[0].sql;
            expect(sql).toContain("OwnerID = '42'");
            expect(sql).toContain('"ID"=');
        });

        it('returns null when RLS filter excludes the record', async () => {
            const entityInfo = makeEntityInfoWithRLS({ exempt: false, rlsClause: "OwnerID = '42'" });
            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;
            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'abc-123' }],
            } as CompositeKey;

            provider.executeSQLResults = [[]]; // Empty — RLS filtered it out

            const result = await provider.Load(entity, compositeKey, null, mockUser);

            expect(result).toBeNull();
        });

        it('skips RLS entirely when user is null', async () => {
            const entityInfo = makeEntityInfoWithRLS({ exempt: false, rlsClause: "OwnerID = '42'" });
            const entity = {
                EntityInfo: entityInfo,
                FirstPrimaryKey: entityInfo.PrimaryKeys[0],
            } as unknown as BaseEntity;
            const compositeKey = {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'abc-123' }],
            } as CompositeKey;

            provider.executeSQLResults = [
                [{ ID: 'abc-123', Name: 'Test' }],
            ];

            await provider.Load(entity, compositeKey, null, null as unknown as UserInfo);

            const sql = provider.executeSQLCalls[0].sql;
            expect(sql).not.toContain('OwnerID');
        });
    });

    describe('CheckRecordRLS — exemption via centralized clause', () => {
        it('returns true when GetEffectiveRowFilterWhereClause returns empty (exempt user)', async () => {
            const entityInfo = {
                UserExemptFromRowLevelSecurity: () => true,
                GetEffectiveRowFilterWhereClause: () => '',
            } as unknown as EntityInfo;
            const entity = { EntityInfo: entityInfo } as unknown as BaseEntity;

            // CheckRecordRLS is protected, so we test through the public Save path indirectly.
            // For unit isolation, we directly test that empty clause means the method returns true.
            // The GenericDatabaseProvider.CheckRecordRLS now relies on the centralized clause.
            // We verify the contract: empty clause → no SQL executed → returns true.
            const result = await (provider as unknown as {
                CheckRecordRLS: (e: BaseEntity, u: UserInfo, t: string) => Promise<boolean>;
            }).CheckRecordRLS(entity, mockUser, 'Read');
            expect(result).toBe(true);
        });

        it('escapes embedded single quotes in the primary key value instead of splicing them into the WHERE clause', async () => {
            const entityInfo = {
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                UserExemptFromRowLevelSecurity: () => false,
                GetEffectiveRowFilterWhereClause: () => "OwnerID = '42'",
                FieldByName: () => ({ NeedsQuotes: true }) as unknown as ReturnType<EntityInfo['FieldByName']>,
            } as unknown as EntityInfo;
            const entity = {
                EntityInfo: entityInfo,
                PrimaryKeys: [{ Name: 'ID', Value: "abc' OR '1'='1", NeedsQuotes: true }],
            } as unknown as BaseEntity;

            provider.executeSQLResults = [[{ cnt: 0 }]];

            await (provider as unknown as {
                CheckRecordRLS: (e: BaseEntity, u: UserInfo, t: string) => Promise<boolean>;
            }).CheckRecordRLS(entity, mockUser, 'Read');

            const sql = provider.executeSQLCalls[0].sql;
            // The apostrophe must be doubled (SQL-escaped), not left to close the string early —
            // structure check: the OR clause must NOT be a bare, un-quoted SQL predicate.
            expect(sql).toContain("'abc'' OR ''1''=''1'");
            expect(sql).not.toContain("='abc' OR '1'='1'");
        });

        it('does not alter query structure for PK values containing --, quotes, or OR 1=1', async () => {
            const entityInfo = {
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                UserExemptFromRowLevelSecurity: () => false,
                GetEffectiveRowFilterWhereClause: () => "OwnerID = '42'",
                FieldByName: () => ({ NeedsQuotes: true }) as unknown as ReturnType<EntityInfo['FieldByName']>,
            } as unknown as EntityInfo;
            const entity = {
                EntityInfo: entityInfo,
                PrimaryKeys: [{ Name: 'ID', Value: "x'; --", NeedsQuotes: true }],
            } as unknown as BaseEntity;

            provider.executeSQLResults = [[{ cnt: 1 }]];

            await (provider as unknown as {
                CheckRecordRLS: (e: BaseEntity, u: UserInfo, t: string) => Promise<boolean>;
            }).CheckRecordRLS(entity, mockUser, 'Read');

            const sql = provider.executeSQLCalls[0].sql;
            // Single WHERE ... AND (...) structure must be preserved — no comment-truncated clause.
            expect(sql).toMatch(/WHERE "ID"='x''; --' AND \(OwnerID = '42'\)$/);
        });
    });

    describe('Row-Level Security — escaping, post-image checks, and projections', () => {
        /**
         * Typed access to the protected RLS members under test. Mirrors the narrowing-cast
         * pattern used elsewhere in this file for protected methods.
         */
        interface RLSAccess {
            CheckRecordRLS: (e: BaseEntity, u: UserInfo, t: EntityPermissionType) => Promise<boolean>;
            CheckCreateRLS: (e: BaseEntity, u: UserInfo) => Promise<boolean>;
            CheckUpdateRLSPostImage: (e: BaseEntity, u: UserInfo) => Promise<boolean>;
            TryExtractSimpleFilterColumns: (clause: string) => string[] | null;
            BuildRLSSyntheticRowProjections: (e: BaseEntity, ei: EntityInfo) => string;
        }
        const RLS = (): RLSAccess => provider as unknown as RLSAccess;

        /** Spec for one mocked entity field used by the RLS fixtures. */
        interface MockRLSFieldSpec {
            Name: string;
            Dirty?: boolean;
            IsVirtual?: boolean;
            NeedsQuotes?: boolean;
            SQLFullType?: string;
            /** BASE type + SYSTEM (byte) length — what `sys.columns` reports and the code maps from. */
            Type?: string;
            Length?: number;
            Precision?: number;
            Scale?: number;
            MaxLength?: number;
            Value?: unknown;
        }

        /**
         * Builds a fake BaseEntity + EntityInfo pair sufficient for the RLS check paths:
         * EntityInfo.Fields / FieldByName / GetEffectiveRowFilterWhereClause, and the
         * entity's PrimaryKeys / Fields (Dirty) / Get(fieldName).
         */
        function MakeRLSEntity(opts: {
            rlsClause: string;
            fields: MockRLSFieldSpec[];
            primaryKeys?: Array<{ Name: string; Value: unknown }>;
        }): { entity: BaseEntity; entityInfo: EntityInfo } {
            const infoFields = opts.fields.map(f => ({
                Name: f.Name,
                IsVirtual: f.IsVirtual ?? false,
                NeedsQuotes: f.NeedsQuotes ?? true,
                SQLFullType: f.SQLFullType,
                Type: f.Type,
                Length: f.Length ?? 0,
                Precision: f.Precision ?? 0,
                Scale: f.Scale ?? 0,
                // The helper EntityFieldInfo.MaxLength calls, so the fixture cannot drift from it.
                MaxLength: f.MaxLength ?? SQLMaxLength(f.Type ?? '', f.Length ?? 0),
            }));
            const entityInfo = {
                Name: 'TestEntity',
                SchemaName: 'dbo',
                BaseView: 'vwTestEntities',
                Fields: infoFields,
                FieldByName: (name: string) => infoFields.find(f => f.Name.trim().toLowerCase() === name.trim().toLowerCase()),
                GetEffectiveRowFilterWhereClause: () => opts.rlsClause,
            } as unknown as EntityInfo;

            const valueMap = new Map<string, unknown>(opts.fields.map(f => [f.Name, f.Value]));
            const entity = {
                EntityInfo: entityInfo,
                PrimaryKeys: opts.primaryKeys ?? [],
                Fields: opts.fields.map(f => ({ Name: f.Name, Dirty: f.Dirty ?? false })),
                Get: (name: string) => valueMap.get(name),
            } as unknown as BaseEntity;

            return { entity, entityInfo };
        }

        describe('CheckRecordRLS — PK value escaping', () => {
            it('escapes embedded single quotes in client-supplied PK values (no injection into WHERE)', async () => {
                const { entity } = MakeRLSEntity({
                    rlsClause: "OwnerID = 'me'",
                    fields: [{ Name: 'ID', NeedsQuotes: true }],
                    primaryKeys: [{ Name: 'ID', Value: "x' OR '1'='1" }],
                });
                provider.executeSQLResults = [[{ cnt: 1 }]];

                const result = await RLS().CheckRecordRLS(entity, mockUser, EntityPermissionType.Read);

                expect(result).toBe(true);
                expect(provider.executeSQLCalls).toHaveLength(1);
                const sql = provider.executeSQLCalls[0].sql;
                // The escaped form must be present...
                expect(sql).toContain("\"ID\"='x'' OR ''1''=''1'");
                // ...and the raw, unescaped injection sequence must never appear anywhere.
                expect(sql).not.toContain("' OR '1'='1");
            });
        });

        describe('CheckUpdateRLSPostImage — skip optimization and fail-closed behavior', () => {
            it('returns true WITHOUT executing SQL when the simple filter references only non-dirty columns', async () => {
                const { entity } = MakeRLSEntity({
                    rlsClause: "OrganizationID = 'abc'",
                    fields: [
                        { Name: 'OrganizationID', Dirty: false, Value: 'abc' },
                        { Name: 'Name', Dirty: true, Value: 'New Name' },
                    ],
                });

                const result = await RLS().CheckUpdateRLSPostImage(entity, mockUser);

                expect(result).toBe(true);
                expect(provider.executeSQLCalls).toHaveLength(0); // skip optimization — no query
            });

            it('executes SQL when a filter-referenced column IS dirty; pass=1 → true', async () => {
                const { entity } = MakeRLSEntity({
                    rlsClause: "OrganizationID = 'abc'",
                    fields: [{ Name: 'OrganizationID', Dirty: true, Value: 'abc', SQLFullType: 'nvarchar(50)' }],
                });
                provider.executeSQLResults = [[{ pass: 1 }]];

                const result = await RLS().CheckUpdateRLSPostImage(entity, mockUser);

                expect(result).toBe(true);
                expect(provider.executeSQLCalls).toHaveLength(1);
                expect(provider.executeSQLCalls[0].sql).toContain("OrganizationID = 'abc'");
            });

            it('executes SQL when a filter-referenced column IS dirty; pass=0 → false', async () => {
                const { entity } = MakeRLSEntity({
                    rlsClause: "OrganizationID = 'abc'",
                    fields: [{ Name: 'OrganizationID', Dirty: true, Value: 'other-org', SQLFullType: 'nvarchar(50)' }],
                });
                provider.executeSQLResults = [[{ pass: 0 }]];

                const result = await RLS().CheckUpdateRLSPostImage(entity, mockUser);

                expect(result).toBe(false);
                expect(provider.executeSQLCalls).toHaveLength(1);
            });

            const nonDecomposableFilters: Array<{ label: string; clause: string }> = [
                { label: 'function call', clause: "UPPER(OrganizationID) = 'ABC'" },
                { label: 'OR disjunction', clause: "A = 'x' OR B = 'y'" },
                { label: 'EXISTS subquery', clause: "EXISTS (SELECT 1 FROM dbo.OrgMembers WHERE UserID = 'u1')" },
            ];

            for (const { label, clause } of nonDecomposableFilters) {
                it(`fail-closed: still executes SQL for non-decomposable filter (${label}) even when NOTHING is dirty`, async () => {
                    const { entity } = MakeRLSEntity({
                        rlsClause: clause,
                        fields: [
                            { Name: 'OrganizationID', Dirty: false, Value: 'abc', SQLFullType: 'nvarchar(50)' },
                            { Name: 'A', Dirty: false, Value: 'x', SQLFullType: 'nvarchar(50)' },
                            { Name: 'B', Dirty: false, Value: 'y', SQLFullType: 'nvarchar(50)' },
                        ],
                    });
                    provider.executeSQLResults = [[{ pass: 1 }]];

                    const result = await RLS().CheckUpdateRLSPostImage(entity, mockUser);

                    expect(result).toBe(true);
                    expect(provider.executeSQLCalls).toHaveLength(1); // no skip — the check must run
                });
            }
        });

        describe('TryExtractSimpleFilterColumns', () => {
            it('is not confused by string literals containing " AND "', () => {
                const cols = RLS().TryExtractSimpleFilterColumns("Name = 'Tom AND Jerry' AND OrgID = 'a'");
                expect(cols).toEqual(['name', 'orgid']);
            });

            it('extracts bracketed, double-quoted, and bare column names from a simple conjunction', () => {
                const cols = RLS().TryExtractSimpleFilterColumns('[Col1] = \'a\' AND "Col2" <> \'b\' AND Col3 IS NOT NULL');
                expect(cols).toEqual(['col1', 'col2', 'col3']);
            });

            it('returns null for OR', () => {
                expect(RLS().TryExtractSimpleFilterColumns("A = 'x' OR B = 'y'")).toBeNull();
            });

            it('returns null for parenthesized groups', () => {
                expect(RLS().TryExtractSimpleFilterColumns("(A = 'x' AND B = 'y') AND C = 'z'")).toBeNull();
            });

            it('returns null for function calls', () => {
                expect(RLS().TryExtractSimpleFilterColumns("UPPER(OrgID) = 'ABC'")).toBeNull();
            });

            it('returns null for subqueries', () => {
                expect(RLS().TryExtractSimpleFilterColumns('OrgID IN (SELECT ID FROM Orgs)')).toBeNull();
            });

            it('returns null for CASE expressions', () => {
                expect(RLS().TryExtractSimpleFilterColumns("CASE WHEN A = 'x' THEN 1 ELSE 0 END = 1")).toBeNull();
            });

            it('returns null for arithmetic', () => {
                expect(RLS().TryExtractSimpleFilterColumns('Amount + 1 = 2')).toBeNull();
            });

            it('returns null for an empty string', () => {
                expect(RLS().TryExtractSimpleFilterColumns('')).toBeNull();
            });

            it('accepts string, number and NULL literals on the right side', () => {
                expect(RLS().TryExtractSimpleFilterColumns("A = N'x' AND B >= -2.5 AND C <> 0 AND D LIKE 'a%' AND E = NULL")).toEqual(['a', 'b', 'c', 'd', 'e']);
            });

            it('returns null when the right side is a column', () => {
                expect(RLS().TryExtractSimpleFilterColumns('OwnerID = ManagerID')).toBeNull();
                expect(RLS().TryExtractSimpleFilterColumns("OrgID = 'a' AND [TeamID] = [ParentTeamID]")).toBeNull();
            });

            it('returns null for subtraction or modulo on the right side', () => {
                expect(RLS().TryExtractSimpleFilterColumns('Score = Base - 5')).toBeNull();
                expect(RLS().TryExtractSimpleFilterColumns('Score = 7 % 2')).toBeNull();
            });
        });

        describe('synthetic row parameter declarations', () => {
            class ProjectionProvider extends TestGenericProvider {
                constructor(private readonly projectionDialect: SQLServerDialect | PostgreSQLDialect) { super(); }
                protected override getDialect() { return this.projectionDialect; }
                public override CheckCreateRLS(entity: BaseEntity, user: UserInfo) {
                    return super.CheckCreateRLS(entity, user);
                }
                public override CheckUpdateRLSPostImage(entity: BaseEntity, user: UserInfo) {
                    return super.CheckUpdateRLSPostImage(entity, user);
                }
            }

            function makeRow(message: string | null): BaseEntity {
                return MakeRLSEntity({
                    rlsClause: "Owner = 'me'",
                    fields: [
                        { Name: 'Owner', Type: 'nvarchar', Length: 100, Value: 'me', Dirty: true },
                        { Name: 'Message', Type: 'nvarchar', Length: -1, Value: message },
                        { Name: 'LegacyText', Type: 'varchar', Length: -1, Value: 'abc' },
                    ],
                }).entity;
            }

            it('keeps the same SQL Server declaration across message lengths and create/update outcomes', async () => {
                const db = new ProjectionProvider(new SQLServerDialect());
                const messages = ['', "🦊 你好 '?", 'x'.repeat(4000), 'y'.repeat(4001), '🦊'.repeat(8000)];
                for (const message of messages) {
                    const row = makeRow(message);
                    db.executeSQLResults.push([{ pass: 1 }], [{ pass: 0 }]);
                    expect(await db.CheckCreateRLS(row, mockUser)).toBe(true);
                    expect(await db.CheckUpdateRLSPostImage(row, mockUser)).toBe(false);
                    for (const call of db.executeSQLCalls.slice(-2)) {
                        expect(call.sql).toContain('CAST(@p1 AS NVARCHAR(MAX)) AS "Message"');
                        expect(call.params).toStrictEqual([
                            new NamedQueryParameter('p0', 'me'),
                            new TypedQueryParameter('p1', 'NVARCHAR(MAX)', message),
                            new NamedQueryParameter('p2', 'abc'),
                        ]);
                    }
                }
                expect(new Set(db.executeSQLCalls.map(call => call.sql)).size).toBe(1);
            });

            it('projects a typed NULL without allocating a parameter', async () => {
                const db = new ProjectionProvider(new SQLServerDialect());
                db.executeSQLResults = [[{ pass: 0 }]];
                expect(await db.CheckCreateRLS(makeRow(null), mockUser)).toBe(false);
                expect(db.executeSQLCalls[0].sql).toContain('CAST(NULL AS NVARCHAR(MAX)) AS "Message"');
                expect(db.executeSQLCalls[0].params).toStrictEqual([
                    new NamedQueryParameter('p0', 'me'), new NamedQueryParameter('p1', 'abc'),
                ]);
            });

            it('keeps PostgreSQL positional parameters and the dialect-mapped TEXT cast', async () => {
                const db = new ProjectionProvider(new PostgreSQLDialect());
                db.executeSQLResults = [[{ pass: 1 }]];
                expect(await db.CheckCreateRLS(makeRow('🦊'), mockUser)).toBe(true);
                expect(db.executeSQLCalls[0].sql).toContain('CAST($2 AS TEXT) AS "Message"');
                expect(db.executeSQLCalls[0].params).toStrictEqual([
                    new NamedQueryParameter('$1', 'me'),
                    new NamedQueryParameter('$2', '🦊'),
                    new NamedQueryParameter('$3', 'abc'),
                ]);
            });
        });

        describe('BuildRLSSyntheticRowProjections', () => {
            it('emits a typed CAST(NULL AS <type>) for null fields', () => {
                // No dialect on this test provider (`getDialect()` returns null), so the code takes
                // its documented fallback and emits `SQLFullType` verbatim — the exact string it
                // emitted before dialect mapping existed.
                const { entity, entityInfo } = MakeRLSEntity({
                    rlsClause: '',
                    fields: [{ Name: 'Notes', NeedsQuotes: true, Type: 'nvarchar', Length: 200, SQLFullType: 'nvarchar(100)', Value: null }],
                });

                const projections = RLS().BuildRLSSyntheticRowProjections(entity, entityInfo);

                expect(projections).toBe('CAST(NULL AS nvarchar(100)) AS "Notes"');
            });

            it('maps the type through the dialect, in CHARACTERS not bytes', () => {
                // `Length` is the system (byte) length; `MapDataTypeToString` takes a character
                // count. Passing bytes doubles every n-type — and SQL Server caps NVARCHAR at 4000,
                // so a stock 8000-byte column becomes an ILLEGAL cast and the RLS post-image gate
                // throws on the primary platform. The widest shipped case is pinned here.
                for (const [dialect, expected] of [
                    [new SQLServerDialect(), 'CAST(NULL AS NVARCHAR(4000)) AS "FileName"'],
                    [new PostgreSQLDialect(), 'CAST(NULL AS VARCHAR(4000)) AS "FileName"'],
                ] as const) {
                    const { entity, entityInfo } = MakeRLSEntity({
                        rlsClause: '',
                        fields: [{ Name: 'FileName', NeedsQuotes: true, Type: 'nvarchar', Length: 8000, SQLFullType: 'nvarchar(4000)', Value: null }],
                    });
                    const provider = RLS();
                    (provider as unknown as { getDialect(): unknown }).getDialect = () => dialect;

                    expect(
                        provider.BuildRLSSyntheticRowProjections(entity, entityInfo),
                        `${dialect.constructor.name}: byte length must be halved to characters`,
                    ).toBe(expected);
                }
            });

            it('keeps the byte length of a fixed binary column (VARBINARY(16), never VARBINARY(0))', () => {
                // `MaxLength` is a character count and is 0 for the binary types; SQL Server rejects a
                // zero length, so a NULL varbinary(n) used to fail the save.
                for (const Type of ['varbinary', 'binary']) {
                    const { entity, entityInfo } = MakeRLSEntity({
                        rlsClause: '',
                        fields: [{ Name: 'Hash', NeedsQuotes: true, Type, Length: 16, SQLFullType: `${Type}(16)`, Value: null }],
                    });
                    const provider = RLS();
                    (provider as unknown as { getDialect(): unknown }).getDialect = () => new SQLServerDialect();

                    expect(provider.BuildRLSSyntheticRowProjections(entity, entityInfo))
                        .toBe(`CAST(NULL AS ${Type.toUpperCase()}(16)) AS "Hash"`);
                }
            });

            it('preserves the MAX sentinel rather than flattening it to 0', () => {
                const { entity, entityInfo } = MakeRLSEntity({
                    rlsClause: '',
                    fields: [{ Name: 'Body', NeedsQuotes: true, Type: 'nvarchar', Length: -1, SQLFullType: 'nvarchar(MAX)', Value: null }],
                });
                const provider = RLS();
                (provider as unknown as { getDialect(): unknown }).getDialect = () => new SQLServerDialect();

                expect(provider.BuildRLSSyntheticRowProjections(entity, entityInfo))
                    .toBe('CAST(NULL AS NVARCHAR(MAX)) AS "Body"');
            });

            it('throws for a null field with no resolvable SQLFullType', () => {
                const { entity, entityInfo } = MakeRLSEntity({
                    rlsClause: '',
                    fields: [{ Name: 'Notes', NeedsQuotes: true, SQLFullType: '', Value: null }],
                });

                expect(() => RLS().BuildRLSSyntheticRowProjections(entity, entityInfo))
                    .toThrow(/no resolvable SQL type/i);
            });

            it('CheckCreateRLS projects a null field as a typed NULL, so a filter on it evaluates instead of failing to bind', async () => {
                // A shared folder leaves OwnerUserID NULL. Skipping the column made any create filter
                // that mentions it fail with `Invalid column name` instead of evaluating.
                const { entity } = MakeRLSEntity({
                    rlsClause: "OwnerUserID IS NULL OR OwnerUserID = 'u1'",
                    fields: [
                        { Name: 'Name', NeedsQuotes: true, Value: 'Shared folder' },
                        { Name: 'OwnerUserID', NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Value: null },
                    ],
                });
                provider.executeSQLResults = [[{ pass: 1 }]];

                const result = await RLS().CheckCreateRLS(entity, mockUser);

                expect(result).toBe(true);
                expect(provider.executeSQLCalls[0].sql).toContain('CAST(NULL AS uniqueidentifier) AS "OwnerUserID"');
            });

            it('throws for a non-numeric string in a numeric (NeedsQuotes=false) field instead of interpolating it', () => {
                const { entity, entityInfo } = MakeRLSEntity({
                    rlsClause: '',
                    fields: [{ Name: 'Amount', NeedsQuotes: false, Value: 'abc' }],
                });

                expect(() => RLS().BuildRLSSyntheticRowProjections(entity, entityInfo))
                    .toThrow(/does not parse as a number/i);
            });

            it('emits numeric 42 as-is, boolean true as 1, and escapes embedded quotes in strings', () => {
                const { entity, entityInfo } = MakeRLSEntity({
                    rlsClause: '',
                    fields: [
                        { Name: 'Amount', NeedsQuotes: false, Value: 42 },
                        { Name: 'IsActive', NeedsQuotes: false, Value: true },
                        { Name: 'LastName', NeedsQuotes: true, Value: "O'Brien" },
                    ],
                });

                const projections = RLS().BuildRLSSyntheticRowProjections(entity, entityInfo);

                expect(projections).toContain('42 AS "Amount"');
                expect(projections).toContain('1 AS "IsActive"');
                expect(projections).toContain('\'O\'\'Brien\' AS "LastName"');
            });

            it('skips virtual fields', () => {
                const { entity, entityInfo } = MakeRLSEntity({
                    rlsClause: '',
                    fields: [
                        { Name: 'Organization', IsVirtual: true, NeedsQuotes: true, Value: 'Denorm Name' },
                        { Name: 'OrganizationID', NeedsQuotes: true, Value: 'abc' },
                    ],
                });

                const projections = RLS().BuildRLSSyntheticRowProjections(entity, entityInfo);

                expect(projections).toBe('\'abc\' AS "OrganizationID"');
            });
        });

        describe('end-to-end via Save() — a before-save hook mutation is seen by the post-hook RLS gate', () => {
            /**
             * `OnBeforeSaveExecute` is the real hook seam (entity actions, AI actions) that sits
             * between the pre-hook and post-hook RLS checks in `DatabaseProviderBase.Save()`.
             * This subclass mutates a filter-referenced field there, exactly like a real entity
             * action would — proving (through the REAL, non-mocked `Save()` orchestration and the
             * REAL `CheckCreateRLS`/`BuildRLSSyntheticRowProjections`) that the second, post-hook
             * call observes the post-hook value, not the value that was current when the first
             * call ran. This is the create-path analog of the update-path post-image check, and
             * it is the scenario the additive second `CheckCreateRLS` call exists to close.
             */
            class MutatingHookProvider extends TestGenericProvider {
                protected override async OnBeforeSaveExecute(entity: BaseEntity): Promise<void> {
                    entity.Set('OrganizationID', 'org-B-not-mine');
                }
            }
            class NonMutatingHookProvider extends TestGenericProvider {
                protected override async OnBeforeSaveExecute(): Promise<void> {
                    // no-op — simulates a hook that only touches unrelated fields
                }
            }

            function makeCreateEntity() {
                const entityInfoFields = [
                    { Name: 'ID', IsVirtual: false, NeedsQuotes: true, SQLFullType: 'uniqueidentifier' },
                    { Name: 'OrganizationID', IsVirtual: false, NeedsQuotes: true, SQLFullType: 'uniqueidentifier' },
                ] as unknown as EntityFieldInfo[];

                const entityInfo = {
                    Name: 'TestEntity',
                    SchemaName: 'dbo',
                    BaseView: 'vwTestEntities',
                    AllowCreateAPI: true,
                    TrackRecordChanges: false,
                    Fields: entityInfoFields,
                    BinaryFields: [],
                    FieldByName: (name: string) => entityInfoFields.find(f => f.Name === name),
                    GetEffectiveRowFilterWhereClause: () => "OrganizationID = 'org-A'",
                } as unknown as EntityInfo;

                // Stateful — Get()/Set() share this bag, so the hook's mutation is actually
                // observable on a later Get(), the same as a real EntityField would behave.
                const state: Record<string, unknown> = { ID: 'rec-1', OrganizationID: 'org-A' };

                const entity = {
                    EntityInfo: entityInfo,
                    IsSaved: false,
                    Dirty: true,
                    Fields: entityInfoFields.map(f => ({ Name: f.Name, Dirty: false, get Value() { return state[f.Name]; } })),
                    ResultHistory: [],
                    RegisterResultHistoryEntry: vi.fn(),
                    PrimaryKeys: [{ Name: 'ID', Value: 'rec-1' }],
                    TransactionGroup: null,
                    RegisterTransactionPreprocessing: vi.fn(),
                    RaiseReadyForTransaction: vi.fn(),
                    GetAll: () => ({ ...state }),
                    Get: (name: string) => state[name] ?? null,
                    Set: (name: string, value: unknown) => { state[name] = value; },
                } as unknown as BaseEntity;

                return entity;
            }

            it('rejects the save when the hook moves a new record out of the Create RLS filter', async () => {
                const hookProvider = new MutatingHookProvider();
                const entity = makeCreateEntity();
                // Call 1: pre-hook CheckCreateRLS — the pre-hook synthetic row (org-A) passes.
                // Call 2: post-hook CheckCreateRLS — the (now-mutated) synthetic row is rejected.
                hookProvider.executeSQLResults = [[{ pass: 1 }], [{ pass: 0 }]];

                await expect(
                    hookProvider.Save(entity, mockUser, new EntitySaveOptions())
                ).rejects.toThrow('a before-save hook produced field values that no longer pass row-level security');

                expect(hookProvider.executeSQLCalls.length).toBe(2);
                // The post-hook synthetic row reflects the HOOK'S value, not the original — this
                // is the assertion that matters: the mutation was actually seen by the SECOND call.
                const call1Params = (hookProvider.executeSQLCalls[1].params as NamedQueryParameter[] | undefined) ?? [];
                expect(call1Params.some(p => p.Value === 'org-B-not-mine')).toBe(true);
                expect(call1Params.some(p => p.Value === 'org-A')).toBe(false);
            });

            it('allows the save when the hook leaves a new record inside the Create RLS filter', async () => {
                const hookProvider = new NonMutatingHookProvider();
                const entity = makeCreateEntity();
                hookProvider.executeSQLResults = [[{ pass: 1 }], []];

                // No RLS rejection — Save() proceeds past RLS gate to the actual (stubbed,
                // empty-SQL) insert attempt and fails there instead. Since no hook mutated fields,
                // the redundant second CheckCreateRLS is skipped, resulting in 2 SQL calls (RLS check + insert attempt).
                await expect(
                    hookProvider.Save(entity, mockUser, new EntitySaveOptions())
                ).rejects.toThrow();

                expect(hookProvider.executeSQLCalls.length).toBe(2);
                const call0Params = (hookProvider.executeSQLCalls[0].params as NamedQueryParameter[] | undefined) ?? [];
                expect(call0Params.some(p => p.Value === 'org-A')).toBe(true);
            });
        });

        describe('Outer table-qualified self-anchored RLS predicates across view and newrow paths', () => {
            function makeSelfAnchoredFixtures() {
                const artifactFields = [
                    { Name: 'ID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Value: 'art-1', Dirty: false },
                    { Name: 'UserID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Value: 'u1', Dirty: false },
                    { Name: 'DelegateEntityID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Value: 'ent-1', Dirty: true },
                    { Name: 'DelegateRecordUUID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Value: 'rec-1', Dirty: true },
                ];
                const artifactClause =
                    `([UserID] = 'u1' OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
                    `WHERE [rag].[EntityID] = [Artifact].[DelegateEntityID] AND [rag].[RecordUUID] = [Artifact].[DelegateRecordUUID] AND [rag].[CanRead] = 1))`;
                const artifactEntityInfo = {
                    ID: 'ent-artifact',
                    Name: 'MJ: Artifacts',
                    SchemaName: '__mj',
                    BaseTable: 'Artifact',
                    BaseView: 'vwArtifacts',
                    Fields: artifactFields.map(f => ({
                        Name: f.Name,
                        IsVirtual: f.IsVirtual,
                        NeedsQuotes: f.NeedsQuotes,
                        Type: f.Type,
                        SQLFullType: f.SQLFullType,
                        Length: 0,
                        Precision: 0,
                        Scale: 0,
                        MaxLength: 0,
                    })),
                    FieldByName: (name: string) =>
                        artifactEntityInfo.Fields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                    GetEffectiveRowFilterWhereClause: () => artifactClause,
                } as unknown as EntityInfo;
                const artifactValues = new Map(artifactFields.map(f => [f.Name, f.Value]));
                const artifactEntity = {
                    EntityInfo: artifactEntityInfo,
                    PrimaryKeys: [{ Name: 'ID', Value: 'art-1' }],
                    Fields: artifactFields.map(f => ({ Name: f.Name, Dirty: f.Dirty })),
                    Get: (name: string) => artifactValues.get(name),
                } as unknown as BaseEntity;

                const conversationParentInfo = {
                    ID: 'ent-conv',
                    Name: 'MJ: Conversations',
                    SchemaName: '__mj',
                    BaseTable: 'Conversation',
                    BaseView: 'vwConversations',
                    FirstPrimaryKey: { Name: 'ID', NeedsQuotes: true },
                    PrimaryKeys: [{ Name: 'ID', NameLower: 'id', NeedsQuotes: true }],
                    Fields: [
                        { Name: 'ID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier' },
                        { Name: 'UserID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier' },
                        { Name: 'LinkedEntityID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier' },
                        { Name: 'LinkedRecordUUID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier' },
                    ],
                } as unknown as EntityInfo;
                const commentClause =
                    `([UserID] = 'u1' OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
                    `WHERE [rag].[EntityID] = [Conversation].[LinkedEntityID] AND [rag].[RecordUUID] = [Conversation].[LinkedRecordUUID]))`;
                const commentEntityInfo = {
                    ID: 'ent-comment',
                    Name: 'MJ: Comments',
                    SchemaName: '__mj',
                    BaseTable: 'Comment',
                    BaseView: 'vwComments',
                    ParentID: 'ent-conv',
                    ParentEntityInfo: conversationParentInfo,
                    Fields: [
                        { Name: 'ID', IsVirtual: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 0, Precision: 0, Scale: 0, MaxLength: 0 },
                        { Name: 'UserID', IsVirtual: true, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 0, Precision: 0, Scale: 0, MaxLength: 0 },
                        { Name: 'LinkedEntityID', IsVirtual: true, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 0, Precision: 0, Scale: 0, MaxLength: 0 },
                        { Name: 'LinkedRecordUUID', IsVirtual: true, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 0, Precision: 0, Scale: 0, MaxLength: 0 },
                    ],
                    ParentEntityFieldNames: new Set(['UserID', 'LinkedEntityID', 'LinkedRecordUUID']),
                    FieldByName: (name: string) =>
                        commentEntityInfo.Fields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                    GetEffectiveRowFilterWhereClause: () => commentClause,
                } as unknown as EntityInfo;
                const commentEntity = {
                    EntityInfo: commentEntityInfo,
                    PrimaryKeys: [{ Name: 'ID', Value: 'cmt-1' }],
                    Fields: [
                        { Name: 'ID', Dirty: false },
                        { Name: 'LinkedEntityID', Dirty: true },
                        { Name: 'LinkedRecordUUID', Dirty: true },
                    ],
                    Get: (name: string) => (name === 'ID' ? 'cmt-1' : 'val-1'),
                } as unknown as BaseEntity;

                return { artifactEntity, artifactEntityInfo, commentEntity, commentEntityInfo };
            }

            it('rewrites [Artifact].* to newrow in CheckCreateRLS and CheckUpdateRLSPostImage (preserving qualification)', async () => {
                const { artifactEntity } = makeSelfAnchoredFixtures();
                provider.executeSQLResults = [[{ pass: 1 }], [{ pass: 1 }]];

                await RLS().CheckCreateRLS(artifactEntity, mockUser);
                await RLS().CheckUpdateRLSPostImage(artifactEntity, mockUser);

                const createSql = provider.executeSQLCalls[0].sql;
                const updateSql = provider.executeSQLCalls[1].sql;
                for (const sql of [createSql, updateSql]) {
                    expect(sql).toContain('"newrow"."DelegateEntityID"');
                    expect(sql).toContain('"newrow"."DelegateRecordUUID"');
                    expect(sql).not.toContain('[Artifact].[DelegateEntityID]');
                    expect(sql).not.toContain('[Artifact].[DelegateRecordUUID]');
                }
            });

            it('rewrites parent [Conversation].* to newrow on IS-A child Comment in CheckCreateRLS and vwComments in CheckRecordRLS', async () => {
                const { commentEntity } = makeSelfAnchoredFixtures();
                provider.executeSQLResults = [[{ pass: 1 }], [{ cnt: 1 }]];

                await RLS().CheckCreateRLS(commentEntity, mockUser);
                await RLS().CheckRecordRLS(commentEntity, mockUser, EntityPermissionType.Read);

                const createSql = provider.executeSQLCalls[0].sql;
                const recordSql = provider.executeSQLCalls[1].sql;
                expect(createSql).toContain('"newrow"."LinkedEntityID"');
                expect(createSql).toContain('"newrow"."LinkedRecordUUID"');
                expect(createSql).not.toContain('[Conversation].');
                expect(recordSql).toContain('"vwComments"."LinkedEntityID"');
                expect(recordSql).toContain('"vwComments"."LinkedRecordUUID"');
                expect(recordSql).not.toContain('[Conversation].');
            });

            it('probes past the deployment ceiling when a complete view bypasses its entity cap', async () => {
                const { commentEntityInfo } = makeSelfAnchoredFixtures();
                Object.assign(commentEntityInfo, {
                    GetUserPermisions: () => ({ CanRead: true }),
                    PrimaryKeys: [{ Name: 'ID', NeedsQuotes: true }],
                    RelatedEntities: [], FieldLevelSecurityApplies: false, UserViewMaxRows: 2,
                    RowLevelSecurityFilters: [], Permissions: [], EncryptedFields: [],
                    BinaryFields: [], DatetimeFields: [],
                });
                vi.spyOn(provider, 'EntityByName').mockReturnValue(commentEntityInfo);
                const probe = vi.spyOn(ReadLimits, 'FetchRows');
                try {
                    const ceiling = LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows;
                    provider.executeSQLResults = [Array.from({ length: ceiling + 1 }, (_, ID) => ({ ID }))];
                    const result = await RunWithReadLimitsBudget(() =>
                        provider.RunView({ EntityName: commentEntityInfo.Name, IgnoreMaxRows: true }, mockUser)
                    );
                    expect(probe).toHaveReturnedWith(ceiling + 1);
                    expect(result).toMatchObject({ Success: false, Results: [], ErrorMessage: 'Read limit exceeded: view result exceeded the 100,000-row limit (MaxViewRows). Request a smaller page.' });

                    // Outside a client read budget (internal server reads), IgnoreMaxRows is not capped at MaxViewRows.
                    provider.resetExecuteSQLState();
                    provider.executeSQLResults = [Array.from({ length: ceiling + 1 }, (_, ID) => ({ ID }))];
                    const serverResult = await provider.RunView({ EntityName: commentEntityInfo.Name, IgnoreMaxRows: true }, mockUser);
                    expect(serverResult).toMatchObject({ Success: true });
                    expect(serverResult.Results).toHaveLength(ceiling + 1);
                } finally {
                    probe.mockRestore();
                }
            });

            it('marks a result cut short by the entity cap with RowLimitApplied', async () => {
                const { commentEntityInfo } = makeSelfAnchoredFixtures();
                Object.assign(commentEntityInfo, {
                    GetUserPermisions: () => ({ CanRead: true }),
                    PrimaryKeys: [{ Name: 'ID', NeedsQuotes: true }],
                    RelatedEntities: [], FieldLevelSecurityApplies: false, UserViewMaxRows: 2,
                    RowLevelSecurityFilters: [], Permissions: [], EncryptedFields: [],
                    BinaryFields: [], DatetimeFields: [],
                });
                vi.spyOn(provider, 'EntityByName').mockReturnValue(commentEntityInfo);
                const run = async (params: RunViewParams, rows: number, total: number) => {
                    provider.resetExecuteSQLState();
                    provider.executeSQLResults = [Array.from({ length: rows }, (_, ID) => ({ ID })), [{ TotalRowCount: total }]];
                    return RunWithReadLimitsBudget(() => provider.RunView({ EntityName: commentEntityInfo.Name, ...params }, mockUser));
                };

                const capped = await run({}, 2, 5);
                expect(capped).toMatchObject({ Success: true, RowCount: 2, TotalRowCount: 5, RowLimitApplied: true });

                const complete = await run({}, 2, 2);
                expect(complete.Success).toBe(true);
                expect(complete.RowLimitApplied).toBeUndefined();

                const requestedPage = await run({ MaxRows: 2 }, 2, 5);
                expect(requestedPage.Success).toBe(true);
                expect(requestedPage.RowLimitApplied).toBeUndefined();
            });

            it('rewrites parent [Conversation].* to vwComments in InternalRunView and BuildRelatedRowsLoadSQL', async () => {
                const { commentEntityInfo } = makeSelfAnchoredFixtures();
                (provider as unknown as {
                    EntityByName: (name: string) => EntityInfo | undefined;
                    EntityByID: (id: string) => EntityInfo | undefined;
                }).EntityByName = (name: string) => (name === 'MJ: Comments' ? commentEntityInfo : undefined);
                (commentEntityInfo as unknown as { GetUserPermisions: () => { CanRead: boolean } }).GetUserPermisions = () => ({ CanRead: true });
                Object.assign(commentEntityInfo, {
                    PrimaryKeys: [{ Name: 'ID', NeedsQuotes: true }],
                    RelatedEntities: [],
                    FieldLevelSecurityApplies: false,
                    UserViewMaxRows: 0,
                    RowLevelSecurityFilters: [],
                    Permissions: [],
                    Fields: commentEntityInfo.Fields,
                });

                provider.executeSQLResults = [[]];
                await provider.RunView({ EntityName: 'MJ: Comments' }, mockUser);

                const runViewSql = provider.executeSQLCalls[0].sql;
                expect(runViewSql).toContain('"vwComments"."LinkedEntityID"');
                expect(runViewSql).toContain('"vwComments"."LinkedRecordUUID"');
                expect(runViewSql).not.toContain('[Conversation].');

                const relSql = (provider as unknown as {
                    BuildRelatedRowsLoadSQL: (
                        relInfo: unknown,
                        relEntityInfo: EntityInfo,
                        pkValue: unknown,
                        pkNeedsQuotes: boolean,
                        user: UserInfo | undefined
                    ) => string | null;
                }).BuildRelatedRowsLoadSQL(
                    {
                        Type: 'One To Many',
                        RelatedEntityJoinField: 'ParentID',
                        RelatedEntityBaseView: 'vwComments',
                    },
                    commentEntityInfo,
                    'parent-1',
                    true,
                    mockUser
                );
                expect(relSql).toContain('"vwComments"."LinkedRecordUUID"');
                expect(relSql).not.toContain('[Conversation].');
            });

            it('includes IsVirtual+IsComputed *RecordUUID fields in newrow and computes canonical UUIDs from raw/ID| sibling *RecordID values', async () => {
                const rawUuid = '11111111-2222-4333-8444-555555555555';
                const updatedUuid = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
                const convFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'UserID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedEntityID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedRecordID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(500)', Length: 1000, Precision: 0, Scale: 0, MaxLength: 500 },
                    { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: true, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'JoinedDisplayName', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(255)', Length: 510, Precision: 0, Scale: 0, MaxLength: 255 },
                ];
                const convClause = `([UserID] = 'u1' OR [Conversation].[LinkedRecordUUID] IS NOT NULL)`;
                const convEntityInfo = {
                    ID: 'ent-conv',
                    Name: 'MJ: Conversations',
                    SchemaName: '__mj',
                    BaseTable: 'Conversation',
                    BaseView: 'vwConversations',
                    Fields: convFields,
                    FieldByName: (name: string) => convFields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                    GetEffectiveRowFilterWhereClause: () => convClause,
                } as unknown as EntityInfo;

                // 1. New Conversation with LinkedRecordID='ID|<uuid>' and LinkedRecordUUID=null in memory -> computes canonical UUID!
                const newValues = new Map<string, unknown>([
                    ['ID', 'conv-1'],
                    ['UserID', 'u1'],
                    ['LinkedEntityID', 'ent-target'],
                    ['LinkedRecordID', `ID|${rawUuid}`],
                    ['LinkedRecordUUID', null],
                    ['JoinedDisplayName', 'ShouldStayExcluded'],
                ]);
                const newConv = {
                    EntityInfo: convEntityInfo,
                    PrimaryKeys: [{ Name: 'ID', Value: 'conv-1' }],
                    Fields: [
                        { Name: 'LinkedRecordID', Dirty: true },
                    ],
                    Get: (name: string) => newValues.get(name),
                } as unknown as BaseEntity;

                provider.executeSQLResults = [[{ pass: 1 }], [{ pass: 1 }], [{ pass: 1 }]];
                const createPass = await RLS().CheckCreateRLS(newConv, mockUser);
                expect(createPass).toBe(true);
                const createCall = provider.executeSQLCalls[0];
                expect(createCall.sql).toContain('AS "LinkedRecordUUID"');
                expect(createCall.sql).toContain('"newrow"."LinkedRecordUUID"');
                expect(createCall.sql).not.toContain('JoinedDisplayName');
                expect(createCall.params?.some(p => p.Value === rawUuid)).toBe(true);

                // 2. Dirty Update where stale LinkedRecordUUID still holds old UUID, while LinkedRecordID moved to updatedUuid -> uses updatedUuid!
                newValues.set('LinkedRecordID', updatedUuid);
                newValues.set('LinkedRecordUUID', rawUuid);
                await RLS().CheckUpdateRLSPostImage(newConv, mockUser);
                const updateCall = provider.executeSQLCalls[1];
                expect(updateCall.params?.some(p => p.Value === updatedUuid.toLowerCase())).toBe(true);
                expect(updateCall.params?.some(p => p.Value === rawUuid)).toBe(false);

                // 3. EvaluateSyntheticRowWhereClause allows IsComputed field (LinkedRecordUUID) and rejects non-computed view field (JoinedDisplayName)
                const evalComputedPass = await provider.EvaluateSyntheticRowWhereClause(
                    newConv,
                    '([LinkedRecordUUID] IS NOT NULL)',
                    mockUser
                );
                expect(evalComputedPass).toBe(true);
                const evalVirtualRejected = await provider.EvaluateSyntheticRowWhereClause(
                    newConv,
                    '([JoinedDisplayName] IS NOT NULL)',
                    mockUser
                );
                expect(evalVirtualRejected).toBe(false);

                // 4. Composite non-UUID key projects typed NULL for LinkedRecordUUID without crashing
                newValues.set('LinkedRecordID', 'OrderID|42|Line|9');
                provider.executeSQLResults = [[{ pass: 1 }]];
                await RLS().CheckCreateRLS(newConv, mockUser);
                const compCall = provider.executeSQLCalls[3];
                expect(compCall.sql).toContain('AS "LinkedRecordUUID"');
                expect(compCall.sql).toContain('CAST(NULL AS uniqueidentifier) AS "LinkedRecordUUID"');
            });

            it('computes IS-A parent IsComputed LinkedRecordUUID from child FieldSuggestion.LinkedRecordID in CheckCreateRLS', async () => {
                const targetUuid = '99999999-8888-4777-8666-555555555555';
                const convFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedRecordID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(500)', Length: 1000, Precision: 0, Scale: 0, MaxLength: 500 },
                    { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: true, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                ];
                const convInfo = {
                    ID: 'ent-conv',
                    Name: 'MJ: Conversations',
                    SchemaName: '__mj',
                    BaseTable: 'Conversation',
                    BaseView: 'vwConversations',
                    Fields: convFields,
                    FieldByName: (name: string) => convFields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                } as unknown as EntityInfo;

                const suggFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedRecordID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(500)', Length: 1000, Precision: 0, Scale: 0, MaxLength: 500 },
                    { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                ];
                const suggInfo = {
                    ID: 'ent-sugg',
                    Name: 'MJ: Field Suggestions',
                    SchemaName: '__mj',
                    BaseTable: 'FieldSuggestion',
                    BaseView: 'vwFieldSuggestions',
                    ParentEntityInfo: convInfo,
                    // Mirrors real EntityInfo.ParentEntityFieldNames, which excludes virtual/computed parent columns
                    ParentEntityFieldNames: new Set(['LinkedRecordID']),
                    Fields: suggFields,
                    FieldByName: (name: string) => suggFields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                    GetEffectiveRowFilterWhereClause: () => `([Conversation].[LinkedRecordUUID] IS NOT NULL)`,
                } as unknown as EntityInfo;

                const values = new Map<string, unknown>([
                    ['ID', 'fs-1'],
                    ['LinkedRecordID', `id|${targetUuid}`],
                    ['LinkedRecordUUID', null],
                ]);
                const suggEntity = {
                    EntityInfo: suggInfo,
                    PrimaryKeys: [{ Name: 'ID', Value: 'fs-1' }],
                    Fields: [{ Name: 'LinkedRecordID', Dirty: true }],
                    Get: (name: string) => values.get(name),
                } as unknown as BaseEntity;

                provider.executeSQLResults = [[{ pass: 1 }]];
                const ok = await RLS().CheckCreateRLS(suggEntity, mockUser);
                expect(ok).toBe(true);
                expect(provider.executeSQLCalls[0].sql).toContain('AS "LinkedRecordUUID"');
                expect(provider.executeSQLCalls[0].params?.some(p => p.Value === targetUuid)).toBe(true);
            });

            it('projects ancestor IsComputed LinkedRecordUUID on 2-level IS-A child (Field Suggestions -> Comments -> Conversations) when ParentEntityFieldNames omits computed columns, across SQL Server and PostgreSQL', async () => {
                const targetUuid = '12345678-90AB-4CDE-8F01-234567890ABC';
                const convFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'UserID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedEntityID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedRecordID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(500)', Length: 1000, Precision: 0, Scale: 0, MaxLength: 500 },
                    { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: true, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                ];
                const convInfo = {
                    ID: 'ent-conv',
                    Name: 'MJ: Conversations',
                    SchemaName: '__mj',
                    BaseTable: 'Conversation',
                    BaseView: 'vwConversations',
                    Fields: convFields,
                    FieldByName: (name: string) => convFields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                } as unknown as EntityInfo;

                const commentFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'AnchorType', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(50)', Length: 100, Precision: 0, Scale: 0, MaxLength: 50 },
                    { Name: 'UserID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedEntityID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedRecordID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(500)', Length: 1000, Precision: 0, Scale: 0, MaxLength: 500 },
                    { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                ];
                const commentInfo = {
                    ID: 'ent-comment',
                    Name: 'MJ: Comments',
                    SchemaName: '__mj',
                    BaseTable: 'Comment',
                    BaseView: 'vwComments',
                    ParentID: 'ent-conv',
                    ParentEntityInfo: convInfo,
                    ParentEntityFieldNames: new Set(['ID', 'UserID', 'LinkedEntityID', 'LinkedRecordID']),
                    Fields: commentFields,
                    FieldByName: (name: string) => commentFields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                } as unknown as EntityInfo;

                const fsFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'Outcome', IsVirtual: false, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(50)', Length: 100, Precision: 0, Scale: 0, MaxLength: 50 },
                    { Name: 'AnchorType', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(50)', Length: 100, Precision: 0, Scale: 0, MaxLength: 50 },
                    { Name: 'UserID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedEntityID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                    { Name: 'LinkedRecordID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'nvarchar', SQLFullType: 'nvarchar(500)', Length: 1000, Precision: 0, Scale: 0, MaxLength: 500 },
                    // Real metadata on MJ: Field Suggestions: IsVirtual=true, IsComputed=false, NOT in ParentEntityFieldNames
                    { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: false, NeedsQuotes: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, MaxLength: 16 },
                ];
                const updateClause =
                    `([AnchorType] = N'Field' AND [Conversation].[LinkedEntityID] IS NOT NULL AND ` +
                    `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[RecordUUID] = [Conversation].[LinkedRecordUUID]))`;
                const fsInfo = {
                    ID: 'ent-fs',
                    Name: 'MJ: Field Suggestions',
                    SchemaName: '__mj',
                    BaseTable: 'FieldSuggestion',
                    BaseView: 'vwFieldSuggestions',
                    ParentID: 'ent-comment',
                    ParentEntityInfo: commentInfo,
                    ParentEntityFieldNames: new Set(['ID', 'AnchorType', 'UserID', 'LinkedEntityID', 'LinkedRecordID']),
                    Fields: fsFields,
                    FieldByName: (name: string) => fsFields.find(f => f.Name.toLowerCase() === name.toLowerCase()),
                    GetEffectiveRowFilterWhereClause: () => updateClause,
                } as unknown as EntityInfo;

                const makeFsEntity = (linkedRecordId: string | null) => {
                    const vals = new Map<string, unknown>([
                        ['ID', 'fs-1'],
                        ['Outcome', 'Accepted'],
                        ['AnchorType', 'Field'],
                        ['UserID', 'u-1'],
                        ['LinkedEntityID', 'ent-lists'],
                        ['LinkedRecordID', linkedRecordId],
                        ['LinkedRecordUUID', null],
                    ]);
                    return {
                        EntityInfo: fsInfo,
                        PrimaryKeys: [{ Name: 'ID', Value: 'fs-1' }],
                        Fields: [{ Name: 'Outcome', Dirty: true }],
                        Get: (name: string) => vals.get(name),
                    } as unknown as BaseEntity;
                };

                // SQL Server dialect: valid UUID + non-UUID + null + EvaluateSyntheticRowWhereClause
                class SqlServerTestProvider extends TestGenericProvider {
                    public override get PlatformKey(): 'sqlserver' | 'postgresql' { return 'sqlserver'; }
                    public override QuoteIdentifier(name: string): string { return `[${name}]`; }
                    public override QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
                    protected override getDialect() { return new SQLServerDialect(); }
                }
                const ssProvider = new SqlServerTestProvider();
                const ssRls = ssProvider as unknown as {
                    CheckCreateRLS(entity: BaseEntity, user: UserInfo): Promise<boolean>;
                    CheckUpdateRLSPostImage(entity: BaseEntity, user: UserInfo): Promise<boolean>;
                };
                ssProvider.executeSQLResults = [[{ pass: 1 }], [{ pass: 1 }], [{ pass: 1 }], [{ pass: 1 }]];

                expect(await ssRls.CheckUpdateRLSPostImage(makeFsEntity(targetUuid), mockUser)).toBe(true);
                expect(ssProvider.executeSQLCalls[0].sql).toContain('[newrow].[LinkedRecordUUID]');
                expect(ssProvider.executeSQLCalls[0].sql).toMatch(/CAST\(@p\d+ AS UNIQUEIDENTIFIER\) AS \[LinkedRecordUUID\]/i);
                expect(ssProvider.executeSQLCalls[0].params?.some(p => p.Value === targetUuid.toLowerCase())).toBe(true);

                // Non-UUID composite LinkedRecordID projects typed NULL on SQL Server
                expect(await ssRls.CheckCreateRLS(makeFsEntity('OrderID|42|Line|9'), mockUser)).toBe(true);
                expect(ssProvider.executeSQLCalls[1].sql).toMatch(/CAST\(NULL AS UNIQUEIDENTIFIER\) AS \[LinkedRecordUUID\]/i);

                // Null LinkedRecordID projects typed NULL on SQL Server
                expect(await ssRls.CheckCreateRLS(makeFsEntity(null), mockUser)).toBe(true);
                expect(ssProvider.executeSQLCalls[2].sql).toMatch(/CAST\(NULL AS UNIQUEIDENTIFIER\) AS \[LinkedRecordUUID\]/i);

                // EvaluateSyntheticRowWhereClause accepts IS-A inherited computed LinkedRecordUUID
                expect(await ssProvider.EvaluateSyntheticRowWhereClause(makeFsEntity(targetUuid), '([LinkedRecordUUID] IS NOT NULL)', mockUser)).toBe(true);

                // PostgreSQL dialect parity
                class PgTestProvider extends TestGenericProvider {
                    public override get PlatformKey(): 'sqlserver' | 'postgresql' { return 'postgresql'; }
                    protected override getDialect() { return new PostgreSQLDialect(); }
                }
                const pgProvider = new PgTestProvider();
                const pgRls = pgProvider as unknown as {
                    CheckCreateRLS(entity: BaseEntity, user: UserInfo): Promise<boolean>;
                    CheckUpdateRLSPostImage(entity: BaseEntity, user: UserInfo): Promise<boolean>;
                };
                pgProvider.executeSQLResults = [[{ pass: 1 }], [{ pass: 1 }]];

                const pgClause = `("AnchorType" = 'Field' AND "Conversation"."LinkedRecordUUID" IS NOT NULL)`;
                const pgFsInfo = {
                    ...fsInfo,
                    // Even if child view Fields omit LinkedRecordUUID completely, ancestor persisted computed column is still projected
                    Fields: fsFields.filter(f => f.Name !== 'LinkedRecordUUID'),
                    FieldByName: (name: string) => fsFields.filter(f => f.Name !== 'LinkedRecordUUID').find(f => f.Name.toLowerCase() === name.toLowerCase()),
                    GetEffectiveRowFilterWhereClause: () => pgClause,
                } as unknown as EntityInfo;
                const pgFsEntity = {
                    ...makeFsEntity(targetUuid),
                    EntityInfo: pgFsInfo,
                } as unknown as BaseEntity;

                expect(await pgRls.CheckUpdateRLSPostImage(pgFsEntity, mockUser)).toBe(true);
                expect(pgProvider.executeSQLCalls[0].sql).toContain('"newrow"."LinkedRecordUUID"');
                expect(pgProvider.executeSQLCalls[0].sql).toMatch(/CAST\(\$\d+ AS UUID\) AS "LinkedRecordUUID"/i);
                expect(pgProvider.executeSQLCalls[0].params?.some(p => p.Value === targetUuid.toLowerCase())).toBe(true);

                const pgNullEntity = {
                    ...makeFsEntity('Composite|123'),
                    EntityInfo: pgFsInfo,
                } as unknown as BaseEntity;
                expect(await pgRls.CheckCreateRLS(pgNullEntity, mockUser)).toBe(true);
                expect(pgProvider.executeSQLCalls[1].sql).toMatch(/CAST\(NULL AS UUID\) AS "LinkedRecordUUID"/i);
            });

            it('RewriteRowFilterForTargetRelation rewrites [Artifact].Delegate* to [vwArtifacts].Delegate* on SQL Server and "Artifact".Delegate* to "vwArtifacts".Delegate* on PostgreSQL', () => {
                const artFields = [
                    { Name: 'ID', IsVirtual: false, IsComputed: false, Type: 'uniqueidentifier' },
                    { Name: 'DelegateEntityID', IsVirtual: false, IsComputed: false, Type: 'uniqueidentifier' },
                    { Name: 'DelegateRecordID', IsVirtual: false, IsComputed: false, Type: 'nvarchar' },
                    { Name: 'DelegateRecordUUID', IsVirtual: true, IsComputed: true, Type: 'uniqueidentifier' },
                ];
                const artEntity = {
                    ID: 'ent-art',
                    Name: 'MJ: Artifacts',
                    SchemaName: '__mj',
                    BaseTable: 'Artifact',
                    BaseView: 'vwArtifacts',
                    Fields: artFields,
                } as unknown as EntityInfo;

                class SqlServerRewriteProvider extends TestGenericProvider {
                    public override get PlatformKey(): 'sqlserver' | 'postgresql' { return 'sqlserver'; }
                    public override QuoteIdentifier(name: string): string { return `[${name}]`; }
                    public override QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
                }
                const ssProvider = new SqlServerRewriteProvider();
                const ssRaw =
                    `([Artifact].[DelegateEntityID] IS NOT NULL AND EXISTS (` +
                    `SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
                    `WHERE [rag].[EntityID] = [Artifact].[DelegateEntityID] ` +
                    `AND ([rag].[RecordUUID] = [Artifact].[DelegateRecordUUID] OR [rag].[RecordKey] = [Artifact].[DelegateRecordID])))`;
                const ssRewritten = ssProvider.RewriteRowFilterForTargetRelation(ssRaw, artEntity, 'vwArtifacts', '__mj', mockUser);
                expect(ssRewritten).toContain('[vwArtifacts].[DelegateEntityID]');
                expect(ssRewritten).toContain('[vwArtifacts].[DelegateRecordUUID]');
                expect(ssRewritten).toContain('[vwArtifacts].[DelegateRecordID]');
                expect(ssRewritten).not.toContain('[Artifact].');

                class PgRewriteProvider extends TestGenericProvider {
                    public override get PlatformKey(): 'sqlserver' | 'postgresql' { return 'postgresql'; }
                }
                const pgProvider = new PgRewriteProvider();
                const pgRaw =
                    `("Artifact"."DelegateEntityID" IS NOT NULL AND EXISTS (` +
                    `SELECT 1 FROM "__mj"."RecordAccessGrant" AS "rag" ` +
                    `WHERE "rag"."EntityID" = "Artifact"."DelegateEntityID" ` +
                    `AND ("rag"."RecordUUID" = "Artifact"."DelegateRecordUUID" OR "rag"."RecordKey" = "Artifact"."DelegateRecordID")))`;
                const pgRewritten = pgProvider.RewriteRowFilterForTargetRelation(pgRaw, artEntity, 'vwArtifacts', '__mj', mockUser);
                expect(pgRewritten).toContain('"vwArtifacts"."DelegateEntityID"');
                expect(pgRewritten).toContain('"vwArtifacts"."DelegateRecordUUID"');
                expect(pgRewritten).toContain('"vwArtifacts"."DelegateRecordID"');
                expect(pgRewritten).not.toContain('"Artifact".');
            });
        });
    });

    describe('AdjustDatetimeFields (default no-op)', () => {
        it('returns rows unchanged by default', async () => {
            const now = new Date();
            const rows = [{ ID: '1', CreatedAt: now, Name: 'Test' }];
            const datetimeFields = [
                { Name: 'CreatedAt', TSType: EntityFieldTSType.Date, Type: 'timestamp' },
            ] as EntityFieldInfo[];
            const entityInfo = { Fields: datetimeFields } as unknown as EntityInfo;

            const result = await provider.testAdjustDatetimeFields(rows, datetimeFields, entityInfo);
            expect(result).toBe(rows); // Same reference — no-op returns unchanged
            expect(result[0].CreatedAt).toBe(now); // Exact same Date object
        });

        it('returns empty array unchanged', async () => {
            const result = await provider.testAdjustDatetimeFields([], [], {} as EntityInfo);
            expect(result).toEqual([]);
        });
    });

    describe('ExecuteSQLBatch', () => {
        it('executes multiple queries in parallel via ExecuteSQL', async () => {
            provider.executeSQLResults = [
                [{ ID: '1', Name: 'Alice' }],
                [{ ID: '2', Name: 'Bob' }],
                [{ ID: '3', Name: 'Charlie' }],
            ];

            const results = await provider.ExecuteSQLBatch(
                ['SELECT * FROM Users', 'SELECT * FROM Orders', 'SELECT * FROM Items'],
                undefined,
                undefined,
                mockUser,
            );

            expect(results).toHaveLength(3);
            expect(results[0]).toEqual([{ ID: '1', Name: 'Alice' }]);
            expect(results[1]).toEqual([{ ID: '2', Name: 'Bob' }]);
            expect(results[2]).toEqual([{ ID: '3', Name: 'Charlie' }]);
            expect(provider.executeSQLCalls).toHaveLength(3);
            expect(provider.executeSQLCalls[0].sql).toBe('SELECT * FROM Users');
            expect(provider.executeSQLCalls[1].sql).toBe('SELECT * FROM Orders');
            expect(provider.executeSQLCalls[2].sql).toBe('SELECT * FROM Items');
        });

        it('returns empty array for empty queries', async () => {
            const results = await provider.ExecuteSQLBatch([], undefined, undefined, mockUser);
            expect(results).toEqual([]);
            expect(provider.executeSQLCalls).toHaveLength(0);
        });

        it('passes parameters per query', async () => {
            provider.executeSQLResults = [
                [{ Count: 5 }],
                [{ Count: 10 }],
            ];

            const results = await provider.ExecuteSQLBatch(
                ['SELECT COUNT(*) AS Count FROM Users WHERE Status = $1', 'SELECT COUNT(*) AS Count FROM Orders WHERE Total > $1'],
                [['active'], [100]],
                undefined,
                mockUser,
            );

            expect(results).toHaveLength(2);
            expect(provider.executeSQLCalls[0].params).toEqual(['active']);
            expect(provider.executeSQLCalls[1].params).toEqual([100]);
        });

        it('passes options to individual ExecuteSQL calls', async () => {
            // Spy on ExecuteSQL to verify options are forwarded
            const execSpy = vi.spyOn(provider, 'ExecuteSQL');
            provider.executeSQLResults = [
                [{ ID: '1' }],
            ];

            await provider.ExecuteSQLBatch(
                ['SELECT 1'],
                undefined,
                { description: 'test batch', ignoreLogging: true, isMutation: false },
                mockUser,
            );

            expect(execSpy).toHaveBeenCalledWith(
                'SELECT 1',
                undefined,
                { description: 'test batch', ignoreLogging: true, isMutation: false },
                mockUser,
            );
        });

        it('handles single query batch', async () => {
            provider.executeSQLResults = [
                [{ ID: '1', Name: 'Only' }],
            ];

            const results = await provider.ExecuteSQLBatch(
                ['SELECT * FROM Users WHERE ID = 1'],
                undefined,
                undefined,
                mockUser,
            );

            expect(results).toHaveLength(1);
            expect(results[0]).toEqual([{ ID: '1', Name: 'Only' }]);
        });
    });

    describe('EncryptFieldValuesForSave - masked placeholder values', () => {
        const maskedField = {
            Name: 'ClientSecret',
            Encrypt: true,
            EncryptionKeyID: 'key-id',
        } as unknown as EntityFieldInfo;
        const entity = { EntityInfo: { Name: 'Registrations' } } as unknown as BaseEntity;

        beforeEach(() => {
            mockEncryptionEngine.Encrypt.mockReset();
            mockEncryptionEngine.Encrypt.mockResolvedValue('$ENC$ciphertext');
            mockEncryptionEngine.GetKeyByID.mockReturnValue({ Marker: '$ENC$' });
            mockEncryptionEngine.IsEncrypted.mockImplementation(
                (value: unknown, marker?: string) =>
                    typeof value === 'string' && (value === '[!ENCRYPTED$]' || value.startsWith(marker ?? '$ENC$'))
            );
        });

        afterEach(() => {
            mockEncryptionEngine.IsEncrypted.mockReset();
            mockEncryptionEngine.IsEncrypted.mockReturnValue(false);
        });

        it('leaves the stored value in place when an update carries the masked placeholder', async () => {
            const fieldValues = new Map<EntityFieldInfo, unknown>([[maskedField, '[!ENCRYPTED$]']]);

            await provider.testEncryptFieldValuesForSave(entity, fieldValues, mockUser, false);

            expect(fieldValues.has(maskedField)).toBe(false);
        });

        it('stores null when a create carries the masked placeholder', async () => {
            const fieldValues = new Map<EntityFieldInfo, unknown>([[maskedField, '[!ENCRYPTED$]']]);

            await provider.testEncryptFieldValuesForSave(entity, fieldValues, mockUser, true);

            expect(fieldValues.get(maskedField)).toBeNull();
        });
    });

    describe('EncryptFieldValuesForSave - error sanitization (security)', () => {
        it('should NOT leak detailed encryption error messages to caller', async () => {
            // Simulate an encryption failure with infrastructure details
            const detailedError = new Error(
                'Encryption key not found in environment variable: "MJ_ENCRYPTION_KEY_PII". ' +
                'Ensure the environment variable is set with a base64-encoded key value.'
            );
            mockEncryptionEngine.Encrypt.mockRejectedValue(detailedError);
            mockEncryptionEngine.IsEncrypted.mockReturnValue(false);
            mockEncryptionEngine.GetKeyByID.mockReturnValue({ Marker: '$ENC$' });

            const encryptedField = {
                Name: 'SSN',
                Encrypt: true,
                EncryptionKeyID: 'some-key-id',
            } as unknown as EntityFieldInfo;

            const entity = {
                EntityInfo: { Name: 'Employees' },
            } as unknown as BaseEntity;

            const fieldValues = new Map<EntityFieldInfo, unknown>();
            fieldValues.set(encryptedField, 'sensitive-ssn-value');

            try {
                await provider.testEncryptFieldValuesForSave(entity, fieldValues, mockUser);
                expect.fail('Expected an error to be thrown');
            } catch (err) {
                const message = (err as Error).message;

                // The thrown error should NOT contain infrastructure details
                expect(message).not.toContain('MJ_ENCRYPTION_KEY_PII');
                expect(message).not.toContain('environment variable');
                expect(message).not.toContain('base64-encoded');

                // It SHOULD contain a generic message pointing to server logs
                expect(message).toContain('Check server logs for details');
                expect(message).toContain('SSN');
                expect(message).toContain('Employees');
            }
        });

        it('should NOT leak config file paths in encryption error messages', async () => {
            const detailedError = new Error(
                'Configuration file not loaded. Ensure /opt/app/mj.config.cjs exists with an "encryptionKeys" section.'
            );
            mockEncryptionEngine.Encrypt.mockRejectedValue(detailedError);
            mockEncryptionEngine.IsEncrypted.mockReturnValue(false);
            mockEncryptionEngine.GetKeyByID.mockReturnValue({ Marker: '$ENC$' });

            const encryptedField = {
                Name: 'APIKey',
                Encrypt: true,
                EncryptionKeyID: 'key-id',
            } as unknown as EntityFieldInfo;

            const entity = {
                EntityInfo: { Name: 'API Keys' },
            } as unknown as BaseEntity;

            const fieldValues = new Map<EntityFieldInfo, unknown>();
            fieldValues.set(encryptedField, 'sk-live-abc123');

            try {
                await provider.testEncryptFieldValuesForSave(entity, fieldValues, mockUser);
                expect.fail('Expected an error to be thrown');
            } catch (err) {
                const message = (err as Error).message;

                // Should NOT contain file paths or config structure details
                expect(message).not.toContain('mj.config.cjs');
                expect(message).not.toContain('encryptionKeys');
                expect(message).not.toContain('/opt/app');

                // Should contain generic guidance
                expect(message).toContain('Check server logs');
            }
        });

        it('should NOT leak vault URLs in encryption error messages', async () => {
            const detailedError = new Error(
                'Azure Key Vault access denied for: https://prod-vault.vault.azure.net/secrets/master-key. ' +
                'Ensure the application has Secret Get permission.'
            );
            mockEncryptionEngine.Encrypt.mockRejectedValue(detailedError);
            mockEncryptionEngine.IsEncrypted.mockReturnValue(false);
            mockEncryptionEngine.GetKeyByID.mockReturnValue({ Marker: '$ENC$' });

            const encryptedField = {
                Name: 'Token',
                Encrypt: true,
                EncryptionKeyID: 'key-id',
            } as unknown as EntityFieldInfo;

            const entity = {
                EntityInfo: { Name: 'Tokens' },
            } as unknown as BaseEntity;

            const fieldValues = new Map<EntityFieldInfo, unknown>();
            fieldValues.set(encryptedField, 'token-value');

            try {
                await provider.testEncryptFieldValuesForSave(entity, fieldValues, mockUser);
                expect.fail('Expected an error to be thrown');
            } catch (err) {
                const message = (err as Error).message;

                // Should NOT contain vault URLs or permission details
                expect(message).not.toContain('vault.azure.net');
                expect(message).not.toContain('Secret Get permission');
                expect(message).not.toContain('prod-vault');

                // Should contain generic guidance
                expect(message).toContain('Check server logs');
            }
        });
    });
});

// =====================================================================
// Tests for SqlLoggingSessionImpl (pure logic methods)
// =====================================================================
describe('SqlLoggingSessionImpl', () => {
    describe('constructor and properties', () => {
        it('should initialize with correct properties', () => {
            const session = new SqlLoggingSessionImpl('test-id', '/tmp/test.sql', {
                description: 'Test session',
            });
            expect(session.id).toBe('test-id');
            expect(session.filePath).toBe('/tmp/test.sql');
            expect(session.statementCount).toBe(0);
            expect(session.options.description).toBe('Test session');
            expect(session.startTime).toBeInstanceOf(Date);
        });
    });

    describe('_escapeFlywaySyntaxInStrings', () => {
        // Access private method for testing via prototype.
        // The escape form is delegated to the configured SQLDialect; the helper
        // accepts a dialect so each test can pin its platform explicitly.
        // Defaults to SQLServerDialect to match the historical (and most-used)
        // call site.
        const escapeFlyway = (
            sql: string,
            dialect: SQLServerDialect | PostgreSQLDialect = new SQLServerDialect()
        ) => {
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql', {}, dialect);
            return (session as Record<string, CallableFunction>)._escapeFlywaySyntaxInStrings(sql);
        };

        it('should escape ${...} patterns in SQL strings', () => {
            const input = "INSERT INTO T VALUES (N'${someVar}')";
            const result = escapeFlyway(input);
            expect(result).not.toContain('${someVar}');
            // The escape interleaves an NVARCHAR(MAX) cast between the split halves to force
            // NVARCHAR(MAX) precedence on the running T-SQL concat — without it, the chain
            // caps at NVARCHAR(4000) and silently truncates large literals.
            expect(result).toContain("$'+CAST(N'' AS NVARCHAR(MAX))+N'{someVar}");
        });

        it('should handle multiple ${...} occurrences', () => {
            const input = "N'${a} and ${b}'";
            const result = escapeFlyway(input);
            expect(result).toContain("$'+CAST(N'' AS NVARCHAR(MAX))+N'{a}");
            expect(result).toContain("$'+CAST(N'' AS NVARCHAR(MAX))+N'{b}");
        });

        it('should return unchanged SQL when no ${...} patterns exist', () => {
            const input = "SELECT * FROM Users WHERE Name = 'John'";
            const result = escapeFlyway(input);
            expect(result).toBe(input);
        });

        // Regression test for silent NVARCHAR(4000) truncation. The escape
        // splits each ${...} via N'…$' + N'{…}', but T-SQL string concatenation
        // of NVARCHAR(N) literals caps the running result at NVARCHAR(4000)
        // and silently drops content past that boundary unless one operand
        // is explicitly NVARCHAR(MAX). Each split must therefore interleave
        // a CAST(N'' AS NVARCHAR(MAX)) so the concat chain inherits MAX
        // precedence — otherwise large Specifications (e.g. components with
        // 20+ ${...} expressions, ~65 KB encoded) get truncated to ~57 KB on
        // Flyway apply with no error.
        it('forces NVARCHAR(MAX) precedence at every split so multi-chunk concat does not silently truncate at 4000 chars', () => {
            const input = "SET @x = N'`Hello ${name}, you have ${count} items`'";
            const result = escapeFlyway(input);

            // Each ${ in the source must produce a corresponding NVARCHAR(MAX)
            // cast in the escape. Without it, NVARCHAR + NVARCHAR concat caps
            // at NVARCHAR(4000) and silently truncates.
            const castMatches = result.match(/CAST\(N'' AS NVARCHAR\(MAX\)\)/g) || [];
            expect(castMatches.length).toBe(2);

            // The cast must appear between the closing $' and the opening N'{
            // — otherwise it doesn't actually break the NVARCHAR-only chain.
            expect(result).toContain("$'+CAST(N'' AS NVARCHAR(MAX))+N'{name}");
            expect(result).toContain("$'+CAST(N'' AS NVARCHAR(MAX))+N'{count}");

            // And the original ${...} must still be defeated for Flyway —
            // i.e. no adjacent `${` should remain in the output.
            expect(result).not.toMatch(/\$\{/);
        });

        // Cross-dialect coverage. Proves the escape is plumbed through the
        // SQLDialect abstraction and that swapping dialects yields the
        // platform-correct form (no NVARCHAR/CAST/N-prefix bleed-through into
        // the PostgreSQL output). This guards against future regressions
        // where someone hard-codes SQL Server syntax in the shared session
        // implementation.
        it('uses PostgreSQL single escape-string literal (E\'...\\x24{...\') and no NVARCHAR(MAX) cast when the dialect is PostgreSQL', () => {
            const result = escapeFlyway(
                "INSERT INTO t VALUES ('${someVar}')",
                new PostgreSQLDialect()
            );

            // PostgreSQL escape-string literal keeps the expression as a single Sconst
            // (preserving DO '...' / JSONB / contextual typing) while defeating Flyway's `${`.
            expect(result).toContain("E'\\x24{someVar}'");

            // No SQL Server-only constructs should appear in PG output.
            expect(result).not.toContain("CAST(N'' AS NVARCHAR(MAX))");
            expect(result).not.toContain("+N'{");

            // And the original ${...} must still be defeated for Flyway.
            expect(result).not.toMatch(/\$\{/);
        });
    });

    describe('schema replacement (formatAsMigration)', () => {
        /**
         * Helper that exercises the schema replacement logic from logSqlStatement
         * by directly calling the private methods in the same order.
         */
        const replaceSchema = (sql: string, schemaName: string = '__mj') => {
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql', {
                formatAsMigration: true,
                defaultSchemaName: schemaName,
            });
            // Replicate the schema replacement logic from logSqlStatement
            const schemaRegex = new RegExp(`(\\[?)${schemaName}(\\]?)\\.`, 'g');
            return sql.replace(schemaRegex, (_match, openBracket: string, closeBracket: string) => {
                return `${openBracket}\${flyway:defaultSchema}${closeBracket}.`;
            });
        };

        it('should preserve brackets when original uses [schema].', () => {
            const input = 'SELECT * FROM [__mj].[Users]';
            const result = replaceSchema(input);
            expect(result).toBe('SELECT * FROM [${flyway:defaultSchema}].[Users]');
        });

        it('should NOT add brackets when original uses bare schema.', () => {
            const input = 'SELECT * FROM __mj.Users';
            const result = replaceSchema(input);
            expect(result).toBe('SELECT * FROM ${flyway:defaultSchema}.Users');
        });

        it('should handle mixed bracketed and unbracketed references', () => {
            const input = 'SELECT * FROM [__mj].[Users] u JOIN __mj.Roles r ON u.RoleID = r.ID';
            const result = replaceSchema(input);
            expect(result).toBe(
                'SELECT * FROM [${flyway:defaultSchema}].[Users] u JOIN ${flyway:defaultSchema}.Roles r ON u.RoleID = r.ID'
            );
        });

        it('should handle multiple occurrences of the same style', () => {
            const input = '__mj.TableA JOIN __mj.TableB ON __mj.TableA.ID = __mj.TableB.AID';
            const result = replaceSchema(input);
            expect(result).not.toContain('__mj.');
            expect(result).not.toContain('[${flyway:defaultSchema}]');
            expect(result).toContain('${flyway:defaultSchema}.TableA');
            expect(result).toContain('${flyway:defaultSchema}.TableB');
        });

        it('should not modify schema name that appears without a dot', () => {
            const input = "WHERE SchemaName = '__mj' AND Table = [__mj].[Users]";
            const result = replaceSchema(input);
            // '__mj' without dot should be left alone
            expect(result).toContain("'__mj'");
            // [__mj]. with dot should be replaced
            expect(result).toContain('[${flyway:defaultSchema}].[Users]');
        });
    });

    describe('_postProcessBeginEnd', () => {
        const postProcess = (sql: string) => {
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql');
            return (session as Record<string, CallableFunction>)._postProcessBeginEnd(sql);
        };

        it('should put BEGIN on its own line', () => {
            const input = 'IF 1=1 BEGIN SELECT 1 END';
            const result = postProcess(input);
            expect(result).toContain('1=1\nBEGIN');
        });

        it('should put END on its own line', () => {
            const input = 'SELECT 1 END';
            const result = postProcess(input);
            expect(result).toContain('1\nEND');
        });

        it('should put EXEC on its own line', () => {
            const input = 'DECLARE @x INT EXEC spFoo';
            const result = postProcess(input);
            expect(result).toContain('INT\nEXEC');
        });

        it('should handle empty or null input', () => {
            expect(postProcess('')).toBe('');
        });

        it('should NOT modify END inside string literals', () => {
            const input = "SET @sql = N'CASE WHEN x = 1 THEN 1 ELSE 0 END as MyCol'";
            const result = postProcess(input);
            expect(result).toContain('ELSE 0 END as MyCol');
        });

        it('should NOT modify BEGIN inside string literals', () => {
            const input = "SET @sql = N'IF 1=1 BEGIN SELECT 1 END'";
            const result = postProcess(input);
            expect(result).toContain('1=1 BEGIN SELECT');
            expect(result).toContain('1 END');
        });

        it('should NOT modify EXEC inside string literals', () => {
            const input = "SET @val = N'Use EXEC spFoo to run it'";
            const result = postProcess(input);
            expect(result).toContain('EXEC spFoo');
        });

        it('should still modify keywords outside string literals while preserving content inside', () => {
            const input = "SET @sql = N'ELSE 0 END as Col'\nDECLARE @x INT EXEC spUpdateQuery @SQL = @sql";
            const result = postProcess(input);
            // Inside the string literal - unchanged
            expect(result).toContain('ELSE 0 END as Col');
            // Outside the string literal - EXEC on its own line
            expect(result).toContain('INT\nEXEC');
        });

        it('should handle escaped quotes inside string literals', () => {
            const input = "SET @sql = N'WHERE Status = ''Complete'' END as Col'";
            const result = postProcess(input);
            expect(result).toContain("''Complete'' END as Col");
        });
    });

    describe('_countVariableDeclarations', () => {
        const countVars = (sql: string) => {
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql');
            return (session as Record<string, CallableFunction>)._countVariableDeclarations(sql);
        };

        it('should count a single DECLARE @var TYPE', () => {
            expect(countVars('DECLARE @MyVar NVARCHAR(255)')).toBe(1);
        });

        it('should count multiple variables in a comma-separated DECLARE block', () => {
            const sql = 'DECLARE @ID UNIQUEIDENTIFIER,\n@Name NVARCHAR(255),\n@Status NVARCHAR(50)';
            expect(countVars(sql)).toBe(3);
        });

        it('should count variables across multiple DECLARE statements', () => {
            const sql = 'DECLARE @A INT\nDECLARE @B BIT\nDECLARE @C DATETIME';
            expect(countVars(sql)).toBe(3);
        });

        it('should NOT count SET assignments (no type keyword after var name)', () => {
            const sql = "SET @MyVar = 'value'\nSET @Count = 0";
            expect(countVars(sql)).toBe(0);
        });

        it('should NOT count EXEC parameter references', () => {
            const sql = 'EXEC spUpdate @ID = @ID_abc, @Name = @Name_abc';
            expect(countVars(sql)).toBe(0);
        });

        it('should return 0 for empty string', () => {
            expect(countVars('')).toBe(0);
        });

        it('should return 0 for SQL with no variable declarations', () => {
            expect(countVars('SELECT * FROM Users WHERE Status = N\'Active\'')).toBe(0);
        });
    });

    describe('variableBatchThreshold', () => {
        /**
         * Minimal helper: invoke the threshold logic without hitting the file system.
         * We test the _countVariableDeclarations helper and the threshold branching logic
         * independently since logSqlStatement requires an open file handle.
         */
        it('should use threshold logic when variableBatchThreshold > 0 and batchSeparator is set', () => {
            // Verify the option is accepted without error
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql', {
                batchSeparator: 'GO',
                variableBatchThreshold: 200,
            });
            expect(session.options.variableBatchThreshold).toBe(200);
            expect(session.options.batchSeparator).toBe('GO');
        });

        it('should fall back to legacy mode when variableBatchThreshold is 0', () => {
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql', {
                batchSeparator: 'GO',
                variableBatchThreshold: 0,
            });
            expect(session.options.variableBatchThreshold).toBe(0);
        });

        it('should default to no threshold when variableBatchThreshold is undefined', () => {
            const session = new SqlLoggingSessionImpl('t', '/tmp/t.sql', {
                batchSeparator: 'GO',
            });
            expect(session.options.variableBatchThreshold).toBeUndefined();
        });
    });
});

// ════════════════════════════════════════════════════════════════════
// RenderedSQL — verify the executed SQL flows through RunQueryResult
// ════════════════════════════════════════════════════════════════════

describe('RenderedSQL in ExecuteQueryFromSpec', () => {
    let provider: TestGenericProvider;
    // These tests cover rendering, over views that are not seeded entities, so they run as the
    // system user; what a caller may read through this path is covered in adhocSQL.executedRender.test.ts.
    const specRunner = { ...mockUser, ID: SystemUserID } as UserInfo;

    beforeEach(() => {
        provider = new TestGenericProvider();
        // Stub Metadata.Provider so RenderPipeline's composition step doesn't throw
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            Queries: [],
            QueryDependencies: [],
        } as unknown as typeof Metadata.Provider);
    });

    it('probes for one extra row and refuses an incomplete unpaged result', async () => {
        const policy = LimitsConfigResolver.Instance.ReadPolicy;
        const limit = vi.spyOn(LimitsConfigResolver.Instance, 'ReadPolicy', 'get').mockReturnValue({ ...policy, MaxQueryRows: 1 });
        try {
            provider.executeSQLResults = [[{ ID: 1 }, { ID: 2 }]];
            const execute = vi.spyOn(provider, 'ExecuteSQL');
            const result = await provider.ExecuteQueryFromSpec({ SQL: 'SELECT 1 AS ID' }, mockUser);
            expect(execute.mock.calls[0][0]).toMatch(/\bTOP\s+2\b/i);
            expect(result).toMatchObject({
                Success: false,
                Results: [],
                ErrorMessage: 'Read limit exceeded: query result exceeded the 1-row limit (MaxQueryRows). Request a smaller page.',
            });
            expect(IsClientSafeRefusal(result)).toBe(true);
        } finally {
            limit.mockRestore();
        }
    });

    it('returns failure results for single reads after exhausting the operation budget', async () => {
        const execute = vi.spyOn(provider, 'ExecuteSQL');
        await RunWithReadLimitsBudget(async () => {
            const limits = GetOrCreateReadLimits();
            limits.ChargeBatchItems(limits.Policy.MaxBatchItems);
            const failure = { Success: false, Results: [], ErrorMessage: 'Read limit exceeded: batch exceeded the 100-item limit (MaxBatchItems). Split the request into smaller batches.' };
            expect(await provider.RunQuery({ QueryName: 'Example' }, mockUser)).toMatchObject({ ...failure, QueryName: 'Example' });
            expect(await provider.RunView({ EntityName: 'MJ: Users' }, mockUser)).toMatchObject(failure);
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it('rejects an oversized batch before scheduling database work', async () => {
        const size = LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems + 1;
        const execute = vi.spyOn(provider, 'ExecuteSQL');
        const queries = await RunWithReadLimitsBudget(() =>
            provider.RunQueries(Array.from({ length: size }, () => ({ QueryName: 'Example' })), mockUser)
        );
        const views = await RunWithReadLimitsBudget(() =>
            provider.RunViews(Array.from({ length: size }, () => ({ EntityName: 'MJ: Users' })), mockUser)
        );
        for (const results of [queries, views]) {
            expect(results).toHaveLength(size);
            for (const result of results) {
                expect(result).toMatchObject({ Success: false, ErrorMessage: 'Read limit exceeded: batch exceeded the 100-item limit (MaxBatchItems). Split the request into smaller batches.' });
            }
        }
        expect(execute).not.toHaveBeenCalled();
    });

    it('returns RenderedSQL on success — plain SQL without templates', async () => {
        provider.executeSQLResults = [[{ ID: 1 }]];

        const spec: QueryExecutionSpec = {
            SQL: 'SELECT ID FROM [dbo].[vwMembers]',
            MaxRows: 10,
        };
        const result = await provider.ExecuteQueryFromSpec(spec, specRunner);

        expect(result.Success).toBe(true);
        expect(result.RenderedSQL).toBeDefined();
        expect(result.RenderedSQL).toMatch(/\bTOP\s+10\b/i);
        expect(result.RenderedSQL).toContain('vwMembers');
    });

    it('returns RenderedSQL on success — with Nunjucks template resolution', async () => {
        provider.executeSQLResults = [[{ ID: 1, Status: 'Active' }]];

        const spec: QueryExecutionSpec = {
            SQL: `SELECT ID FROM [dbo].[vwMembers] WHERE [Status] = {{ Status | sqlString }}`,
            UsesTemplate: true,
            Parameters: { Status: 'Active' },
            MaxRows: 10,
        };
        const result = await provider.ExecuteQueryFromSpec(spec, specRunner);

        expect(result.Success).toBe(true);
        expect(result.RenderedSQL).toBeDefined();
        // Nunjucks should be resolved
        expect(result.RenderedSQL).not.toContain('{{');
        expect(result.RenderedSQL).toContain("'Active'");
        // MaxRows should be applied
        expect(result.RenderedSQL).toMatch(/\bTOP\s+10\b/i);
    });

    it('returns invalid boolean refusals only from rendering, never from execution', async () => {
        const execute = vi.spyOn(provider, 'ExecuteSQL');
        const rendered = await provider.ExecuteQueryFromSpec({
            SQL: 'SELECT {{ Active | sqlBoolean }} AS Flag', UsesTemplate: true, Parameters: { Active: 'yes' },
        }, specRunner);
        expect(rendered.ErrorMessage).toContain('Invalid boolean: yes');
        expect(IsClientSafeRefusal(rendered)).toBe(true);
        expect(execute).not.toHaveBeenCalled();
        execute.mockRejectedValueOnce(new Error(rendered.ErrorMessage));
        const executed = await provider.ExecuteQueryFromSpec({ SQL: 'SELECT 1 AS Flag' }, specRunner);
        expect(executed.ErrorMessage).toBe('The query failed. Details are in the server log.');
        expect(IsClientSafeRefusal(executed)).toBe(false);
    });

    it('keeps execution diagnostics and resolved parameters out of failed results', async () => {
        // Simulate a DB execution failure by making ExecuteSQL throw
        vi.spyOn(provider, 'ExecuteSQL').mockRejectedValueOnce(
            new Error('The ORDER BY clause is invalid in views, inline functions, derived tables')
        );

        const spec: QueryExecutionSpec = {
            SQL: `SELECT ID FROM [dbo].[vwMembers] WHERE [Status] = {{ Status | sqlString }}`,
            UsesTemplate: true,
            Parameters: { Status: 'Active' },
            MaxRows: 10,
        };
        const result = await provider.ExecuteQueryFromSpec(spec, specRunner);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe('The query failed. Details are in the server log.');
        expect(result.RenderedSQL).toBeUndefined();
        expect(result.AppliedParameters).toBeUndefined();
    });

    it('keeps complex SQL and date parameters out of failed results', async () => {
        // Simulate a DB execution failure
        vi.spyOn(provider, 'ExecuteSQL').mockRejectedValueOnce(
            new Error('The ORDER BY clause is invalid')
        );

        const spec: QueryExecutionSpec = {
            SQL: `SELECT t.ID, COUNT(DISTINCT mel.ID) AS Cnt
FROM [document].[vwMemberEngagementLogs] mel
INNER JOIN [__mj].[vwTaggedItems] ti ON mel.ID = TRY_CAST(ti.RecordID AS INT)
INNER JOIN [__mj].[vwTags] t ON ti.TagID = t.ID
WHERE mel.IsMemberInitiated = 1
  AND mel.[Date] >= {{ StartDate | sqlDate }}
GROUP BY t.ID
ORDER BY Cnt DESC`,
            UsesTemplate: true,
            Parameters: { StartDate: '2024-01-01' },
            MaxRows: 10,
        };
        const result = await provider.ExecuteQueryFromSpec(spec, specRunner);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe('The query failed. Details are in the server log.');
        expect(result.RenderedSQL).toBeUndefined();
        expect(result.AppliedParameters).toBeUndefined();
    });

    it('RenderedSQL is undefined when rendering itself throws (before SQL is produced)', async () => {
        // Make RenderPipeline.Run() throw by providing SQL with a composition
        // token that triggers a Metadata.Provider access on a broken mock
        vi.spyOn(Metadata, 'Provider', 'get').mockImplementation(() => {
            throw new Error('Metadata not available');
        });

        const spec: QueryExecutionSpec = {
            SQL: `SELECT * FROM {{query:"NonExistent/Query"}}`,
            MaxRows: 10,
        };
        const result = await provider.ExecuteQueryFromSpec(spec, specRunner);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('Referenced query not found');
        expect(IsClientSafeRefusal(result)).toBe(true);
        // RenderedSQL is undefined because the rendering step itself failed
        expect(result.RenderedSQL).toBeUndefined();
    });
});

class RecordingProvider extends TestGenericProvider {
    public beginCount = 0;

    protected override async BeginPhysicalTransaction(): Promise<void> {
        this.beginCount++;
        this.physicalOpen = true;
    }
}

describe('GenericDatabaseProvider nested transactions', () => {
    it('outermost begin starts a physical transaction and issues no savepoint SQL', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        expect(p.beginCount).toBe(1);
        expect(p.TransactionDepth).toBe(1);
        expect(p.executeSQLCalls).toEqual([]);
    });

    it('nested begin with a live physical TX issues a dialect savepoint', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.BeginTransaction();
        expect(p.beginCount).toBe(1);
        expect(p.TransactionDepth).toBe(2);
        expect(p.executeSQLCalls.map((c) => c.sql)).toEqual(['SAVE TRANSACTION SavePoint_1']);
    });

    it('nested begin with leaked depth and no physical TX is corruption, not a new TX', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        expect(p.TransactionDepth).toBe(1);
        p.physicalOpen = false;
        await expect(p.BeginTransaction()).rejects.toThrow(/Transaction state corrupted/);
        expect(p.beginCount).toBe(1);
        expect(p.TransactionDepth).toBe(0);
        expect(p.physicalOpen).toBe(false);
        expect(p.executeSQLCalls).toEqual([]);
    });

    it('ENOTBEGUN on a published handle is a doomed TX, not a recovery-begin', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.resetExecuteSQLState();
        p.beginCount = 0;
        p.ExecuteSQL = async () => {
            throw Object.assign(new Error('Transaction has not begun. Call begin() first.'), { code: 'ENOTBEGUN' });
        };
        await expect(p.BeginTransaction()).rejects.toThrow(/rolled back by the server/);
        expect(p.beginCount).toBe(0);
        expect(p.TransactionDepth).toBe(2);
        expect(p.physicalOpen).toBe(false);
        await p.CommitTransaction();
        await expect(p.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.TransactionDepth).toBe(0);
    });

    it('ResetTransactionState drops a leaked handle so the next begin is outermost', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        p.physicalOpen = false;
        await p.ResetTransactionState();
        expect(p.TransactionDepth).toBe(0);
        await p.BeginTransaction();
        expect(p.TransactionDepth).toBe(1);
        expect(p.beginCount).toBe(2);
        expect(p.executeSQLCalls).toEqual([]);
    });

    it('exposes deprecated camelCase savepointStack alias for one release', () => {
        const p = new RecordingProvider();
        expect(p.savepointStack).toEqual(p.SavepointStack);
        expect(p.TransactionDepth).toBe(0);
    });

    it('nested commit is a no-op SQL on SQL Server (no RELEASE) and decrements depth', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.resetExecuteSQLState();
        await p.CommitTransaction();
        expect(p.TransactionDepth).toBe(1);
        expect(p.executeSQLCalls).toEqual([]);
        expect(p.physicalOpen).toBe(true);
        await p.CommitTransaction();
        expect(p.TransactionDepth).toBe(0);
        expect(p.physicalOpen).toBe(false);
    });

    it('two concurrent BeginTransactions serialize to one physical begin and one savepoint', async () => {
        const p = new RecordingProvider();
        await Promise.all([p.BeginTransaction(), p.BeginTransaction()]);
        expect(p.beginCount).toBe(1);
        expect(p.TransactionDepth).toBe(2);
        expect(p.executeSQLCalls.map((c) => c.sql)).toEqual(['SAVE TRANSACTION SavePoint_1']);
    });

    it('nested rollback issues ROLLBACK TO the savepoint and keeps the outer TX', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.resetExecuteSQLState();
        await p.RollbackTransaction();
        expect(p.TransactionDepth).toBe(1);
        expect(p.physicalOpen).toBe(true);
        expect(p.executeSQLCalls.map((c) => c.sql)).toEqual(['ROLLBACK TRANSACTION SavePoint_1']);
    });

    it('AfterPhysicalCommit runs after the lock is released so it can begin again', async () => {
        class AfterCommitProvider extends RecordingProvider {
            public afterCalls = 0;
            protected override async AfterPhysicalCommit(): Promise<void> {
                this.afterCalls++;
                if (this.afterCalls > 1) return;
                await this.BeginTransaction();
                await this.CommitTransaction();
            }
        }
        const p = new AfterCommitProvider();
        await p.BeginTransaction();
        await p.CommitTransaction();
        expect(p.afterCalls).toBe(2);
        expect(p.TransactionDepth).toBe(0);
        expect(p.physicalOpen).toBe(false);
    });

    it('begin failing at depth 1 restores depth 0 so the next begin is outermost (A1)', async () => {
        class FailingBegin extends RecordingProvider {
            public onBeginFailed = 0;
            public failNext = true;
            protected override async BeginPhysicalTransaction(): Promise<void> {
                if (this.failNext) {
                    this.failNext = false;
                    throw new Error('pool exhausted');
                }
                this.beginCount++;
                this.physicalOpen = true;
            }
            protected override async OnBeginFailedAtDepthZero(): Promise<void> {
                this.onBeginFailed++;
                this.physicalOpen = false;
            }
        }
        const p = new FailingBegin();
        await expect(p.BeginTransaction()).rejects.toThrow(/pool exhausted/);
        expect(p.TransactionDepth).toBe(0);
        expect(p.onBeginFailed).toBe(1);
        await p.BeginTransaction();
        expect(p.TransactionDepth).toBe(1);
        expect(p.physicalOpen).toBe(true);
    });

    it('nested rollback that fails the savepoint handler keeps the outer frame doomed (A8/H5)', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.ExecuteSQL = async () => {
            p.physicalOpen = false;
            throw new Error('savepoint missing');
        };
        await p.RollbackTransaction();
        expect(p.TransactionDepth).toBe(1);
        expect(p.physicalOpen).toBe(false);
        await p.RollbackTransaction();
        expect(p.TransactionDepth).toBe(0);
    });

    it('outermost commit failure still ends at depth 0 even if rollback also fails (A10)', async () => {
        class FailBoth extends RecordingProvider {
            protected override async CommitPhysicalTransaction(): Promise<void> {
                throw new Error('commit rejected');
            }
            protected override async RollbackPhysicalTransaction(): Promise<void> {
                this.physicalOpen = false;
                throw new Error('rollback rejected');
            }
        }
        const p = new FailBoth();
        await p.BeginTransaction();
        await expect(p.CommitTransaction()).rejects.toThrow(/commit rejected/);
        expect(p.TransactionDepth).toBe(0);
        expect(p.physicalOpen).toBe(false);
    });

    it('three concurrent BeginTransactions serialize to one physical begin and two savepoints (A12)', async () => {
        const p = new RecordingProvider();
        await Promise.all([p.BeginTransaction(), p.BeginTransaction(), p.BeginTransaction()]);
        expect(p.beginCount).toBe(1);
        expect(p.TransactionDepth).toBe(3);
        expect(p.SavepointStack).toEqual(['SavePoint_1', 'SavePoint_2']);
    });

    it('DoomedTransactionError is thrown when ENOTBEGUN hits a published handle', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.ExecuteSQL = async () => {
            throw Object.assign(new Error('wrapped'), { code: 'ENOTBEGUN' });
        };
        await expect(p.BeginTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.TransactionDepth).toBe(2);
        expect(p.physicalOpen).toBe(false);
        await p.CommitTransaction();
        await expect(p.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.TransactionDepth).toBe(0);
    });

    it('queued nested begin after doom cannot open a second physical TX (H5)', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        let firstSave = true;
        const orig = p.ExecuteSQL.bind(p);
        p.ExecuteSQL = async (sql?: string, params?: unknown[]) => {
            if (typeof sql === 'string' && sql.includes('SAVE TRANSACTION') && firstSave) {
                firstSave = false;
                throw Object.assign(new Error('Transaction has not begun'), { code: 'ENOTBEGUN' });
            }
            return orig(sql, params);
        };
        const results = await Promise.allSettled([p.BeginTransaction(), p.BeginTransaction()]);
        expect(results.every((r) => r.status === 'rejected')).toBe(true);
        expect(p.beginCount).toBe(1);
        expect(p.TransactionDepth).toBe(1);
        await expect(p.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.TransactionDepth).toBe(0);
        expect(p.physicalOpen).toBe(false);
    });

    it('ExecuteSQL without connectionSource throws while doomed (H6)', async () => {
        const p = new RecordingProvider();
        await p.BeginTransaction();
        let firstSave = true;
        const orig = p.ExecuteSQL.bind(p);
        p.ExecuteSQL = async (sql?: string, params?: unknown[], options?: { connectionSource?: unknown }) => {
            if (typeof sql === 'string' && sql.includes('SAVE TRANSACTION') && firstSave) {
                firstSave = false;
                throw Object.assign(new Error('Transaction has not begun'), { code: 'ENOTBEGUN' });
            }
            return orig(sql, params, options);
        };
        await expect(p.BeginTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        p.resetExecuteSQLState();
        await expect(p.ExecuteSQL('UPDATE Orders SET Status=Confirmed')).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.executeSQLCalls.map((c) => c.sql)).not.toContain('UPDATE Orders SET Status=Confirmed');
        await p.ExecuteSQL('SELECT 1', undefined, { connectionSource: {} });
        expect(p.executeSQLCalls.map((c) => c.sql)).toContain('SELECT 1');
    });
});

/** Records, for every statement, whether the issuing scope was part of the ambient transaction. */
class AffinityProvider extends RecordingProvider {
    public memberAtSQL: boolean[] = [];

    public get CallerIsMember(): boolean {
        return this.IsCallerInAmbientTransaction();
    }

    public get CallerDedupScope(): string {
        return this.RunViewDedupScope;
    }

    override async ExecuteSQL<T>(sql?: string, params?: unknown[], options?: { connectionSource?: unknown }): Promise<Array<T>> {
        this.memberAtSQL.push(this.IsCallerInAmbientTransaction());
        return super.ExecuteSQL<T>(sql, params, options);
    }
}

describe('GenericDatabaseProvider transaction scope affinity (#4786)', () => {
    const tick = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 1));
    /** A promise opened on demand — code awaiting it was scheduled before whatever runs before `open()`. */
    function gate(): { wait: Promise<void>; open: () => void } {
        let open!: () => void;
        const wait = new Promise<void>((resolve) => { open = resolve; });
        return { wait, open };
    }
    const reports4786 = (spy: { mock: { calls: unknown[][] } }): string[] =>
        spy.mock.calls.flat().map((m) => String(m)).filter((m) => m.includes('#4786'));

    it('the caller that began is a member; an unrelated caller on the same instance is not', async () => {
        const p = new AffinityProvider();
        const g = gate();
        const unrelated = (async () => { await g.wait; return p.CallerIsMember; })();
        await p.BeginTransaction();
        g.open();
        expect(p.CallerIsMember).toBe(true);
        expect(await unrelated).toBe(false);
        await p.RollbackTransaction();
    });

    it('work spawned inside the transaction scope is a member; after commit nobody is', async () => {
        const p = new AffinityProvider();
        await p.BeginTransaction();
        expect(await (async () => { await tick(); return p.CallerIsMember; })()).toBe(true);
        await p.CommitTransaction();
        expect(p.CallerIsMember).toBe(false);
    });

    it('a nested begin from the member scope creates a savepoint and does not report a foreign join', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new AffinityProvider();
            await p.BeginTransaction();
            await p.BeginTransaction();
            expect(p.TransactionDepth).toBe(2);
            expect(reports4786(errorSpy)).toEqual([]);
            await p.CommitTransaction();
            await p.CommitTransaction();
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('an unrelated caller that begins while a transaction is open joins it and it is reported once', async () => {
        // LogError writes through console.error.
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new AffinityProvider();
            const g = gate();
            const unrelated = (async () => {
                await g.wait;
                await p.BeginTransaction();
                const depth = p.TransactionDepth;
                const member = p.CallerIsMember;
                await p.BeginTransaction(); // a second nested begin in the same foreign scope
                await p.CommitTransaction();
                await p.CommitTransaction();
                return { depth, member };
            })();
            await p.BeginTransaction();
            g.open();
            expect(await unrelated).toEqual({ depth: 2, member: true });
            expect(reports4786(errorSpy)).toHaveLength(1);
            await p.CommitTransaction();
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('savepoint SQL runs as a member even when the frame is settled from an unrelated scope', async () => {
        const p = new AffinityProvider();
        const g = gate();
        const settler = (async () => {
            await g.wait;
            expect(p.CallerIsMember).toBe(false);
            await p.RollbackTransaction();
        })();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.memberAtSQL = [];
        g.open();
        await settler;
        expect(p.TransactionDepth).toBe(1);
        expect(p.memberAtSQL.length).toBeGreaterThan(0);
        expect(p.memberAtSQL.every(Boolean)).toBe(true);
        await p.CommitTransaction();
    });

    it('post-commit work registered by an unrelated caller is not dropped when the open transaction rolls back', async () => {
        const p = new AffinityProvider();
        const ran: string[] = [];
        const g = gate();
        const unrelated = (async () => {
            await g.wait;
            const token = p.CapturePostCommitToken();
            p.RunAfterCommit(async () => { ran.push('with-token'); }, 'unrelated with token', token);
            p.RunAfterCommit(async () => { ran.push('no-token'); }, 'unrelated without token');
        })();
        await p.BeginTransaction();
        g.open();
        await unrelated;
        await p.RollbackTransaction();
        await tick();
        expect(ran.sort()).toEqual(['no-token', 'with-token']);
    });

    it('post-commit work registered by the member is still dropped when its transaction rolls back', async () => {
        const p = new AffinityProvider();
        const ran: string[] = [];
        await p.BeginTransaction();
        p.RunAfterCommit(async () => { ran.push('member'); }, 'member task');
        await p.RollbackTransaction();
        await tick();
        expect(ran).toEqual([]);
    });

    it('a non-member\'s post-commit task starts now, as a non-member, and the owner\'s commit does not await it', async () => {
        const p = new AffinityProvider();
        const registered = gate();
        const taskMayFinish = gate();
        let memberInsideTask: boolean | undefined;
        let finished = false;
        const unrelated = (async () => {
            await registered.wait;
            p.RunAfterCommit(async () => {
                memberInsideTask = p.CallerIsMember;
                await taskMayFinish.wait;
                finished = true;
            }, 'unrelated task');
        })();
        await p.BeginTransaction();
        registered.open();
        await unrelated;
        await tick();
        expect(p.TransactionDepth).toBe(1); // the owner's transaction is still open...
        expect(memberInsideTask).toBe(false); // ...and the task already started, outside it
        await p.CommitTransaction(); // resolves while the task is still blocked
        expect(finished).toBe(false);
        taskMayFinish.open();
        await tick();
        expect(finished).toBe(true);
    });

    it('a non-member\'s post-commit task is not stranded by the open transaction\'s failed commit', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new (class extends AffinityProvider {
                protected override async CommitPhysicalTransaction(): Promise<void> {
                    throw new Error('commit failed');
                }
            })();
            const ran: string[] = [];
            const registered = gate();
            const unrelated = (async () => {
                await registered.wait;
                p.RunAfterCommit(async () => { ran.push('unrelated'); }, 'unrelated task');
            })();
            await p.BeginTransaction();
            registered.open();
            await unrelated;
            await expect(p.CommitTransaction()).rejects.toThrow('commit failed');
            await tick();
            expect(ran).toEqual(['unrelated']);
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('a post-commit task that begins in its synchronous prefix does not make the registering caller a member', async () => {
        const p = new AffinityProvider();
        const taskMayCommit = gate();
        const taskDone = gate();
        p.RunAfterCommit(async () => {
            await p.BeginTransaction(); // claims before its first await — inside the task's own scope
            await taskMayCommit.wait;
            await p.CommitTransaction();
            taskDone.open();
        }, 'self-transacting task');
        await tick();
        expect(p.TransactionDepth).toBe(1); // the task's transaction is open...
        expect(p.CallerIsMember).toBe(false); // ...and the caller that registered it is not in it
        taskMayCommit.open();
        await taskDone.wait;
    });

    it('reports a foreign join once per transaction, however many foreign scopes join it', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new AffinityProvider();
            /** A scope created before the owner begins: it begins on `start`, commits its frame on `end`. */
            function foreignScope(): { start: () => void; end: () => void; done: Promise<void> } {
                const start = gate();
                const end = gate();
                const done = (async () => {
                    await start.wait;
                    await p.BeginTransaction();
                    await end.wait;
                    await p.CommitTransaction();
                })();
                return { start: start.open, end: end.open, done };
            }
            const a = foreignScope();
            const b = foreignScope();
            await p.BeginTransaction();
            a.start();
            await tick();
            b.start();
            await tick();
            expect(p.TransactionDepth).toBe(3);
            expect(reports4786(errorSpy)).toHaveLength(1);
            b.end(); // LIFO: the innermost frame settles first
            await b.done;
            a.end();
            await a.done;
            await p.CommitTransaction();
            expect(p.TransactionDepth).toBe(0);

            // A new transaction is a new epoch: its first foreign join is reported again.
            const c = foreignScope();
            await p.BeginTransaction();
            c.start();
            await tick();
            expect(p.TransactionDepth).toBe(2);
            expect(reports4786(errorSpy)).toHaveLength(2);
            c.end();
            await c.done;
            await p.CommitTransaction();
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('a failed begin leaves no reusable claim: work forked after it is not a member of the next transaction', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new (class extends AffinityProvider {
                public failNextBegin = true;
                protected override async BeginPhysicalTransaction(): Promise<void> {
                    if (this.failNextBegin) {
                        this.failNextBegin = false;
                        throw new Error('begin failed');
                    }
                    await super.BeginPhysicalTransaction();
                }
            })();
            await expect(p.BeginTransaction()).rejects.toThrow('begin failed');
            const forkedMayCheck = gate();
            const forked = (async () => { await forkedMayCheck.wait; return p.CallerIsMember; })(); // e.g. a poller
            await p.BeginTransaction();
            expect(p.CallerIsMember).toBe(true);
            forkedMayCheck.open();
            expect(await forked).toBe(false);
            await p.RollbackTransaction();
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('a member whose nested begin fails stays a member of its transaction', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new AffinityProvider();
            await p.BeginTransaction();
            const orig = p.ExecuteSQL.bind(p);
            p.ExecuteSQL = async <T,>(sql?: string, params?: unknown[], options?: { connectionSource?: unknown }): Promise<Array<T>> => {
                if (typeof sql === 'string' && sql.includes('SAVE TRANSACTION')) {
                    throw new Error('savepoint failed');
                }
                return orig<T>(sql, params, options);
            };
            await expect(p.BeginTransaction()).rejects.toThrow('savepoint failed');
            expect(p.TransactionDepth).toBe(1);
            expect(p.CallerIsMember).toBe(true);
            p.ExecuteSQL = orig;
            await p.RollbackTransaction();
        } finally {
            errorSpy.mockRestore();
        }
    });
});

describe('GenericDatabaseProvider save-call variable suffix (loom #12 WP3)', () => {
    const HEX12 = /^_[0-9a-f]{12}$/;

    it('hashes schema.table|pk deterministically to 12 lowercase hex', () => {
        expect(GenericDatabaseProvider.SaveCallVariableHashLength).toBe(12);
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['w-0001'])).toBe('6679d1fd77d5');
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['w-0001'])).toBe(
            GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['w-0001']),
        );
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['a'])).not.toBe(
            GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['b']),
        );
        // These pairs collided on the first 8 hex (031e1622 / 37ccdac1); 12 hex tells them apart.
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['id-42236'])).toBe('031e16225f91');
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['id-64356'])).toBe('031e16223663');
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['id-101514'])).toBe('37ccdac16ab3');
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['id-104669'])).toBe('37ccdac1057e');
    });

    it('normalizes key values before hashing: UUID case, Date, null/undefined', () => {
        const lower = GenericDatabaseProvider.SaveCallVariableHash('__mj', 'Entity', ['a1000000-0000-0000-0000-000000000001']);
        expect(GenericDatabaseProvider.SaveCallVariableHash('__mj', 'Entity', ['A1000000-0000-0000-0000-000000000001'])).toBe(lower);
        expect(GenericDatabaseProvider.SaveCallVariableHash('__mj', 'Entity', [' A1000000-0000-0000-0000-000000000001 '])).toBe(lower);
        expect(lower).toBe('774f612ccbb5');
        // A non-UUID string keeps its case: it is the record's actual key text.
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['ABC'])).not.toBe(
            GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['abc']),
        );
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'T', [new Date('2026-01-01T00:00:00Z')])).toBe('892c6aa6d2c3');
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'T', [new Date('2026-01-01T00:00:00Z')])).toBe(
            GenericDatabaseProvider.SaveCallVariableHash('dbo', 'T', ['2026-01-01T00:00:00.000Z']),
        );
        const empty = GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', [null]);
        expect(empty).toBe('b7d71d1c9508');
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', [undefined])).toBe(empty);
        expect(GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', [])).toBe(empty);
    });

    it('same PK twice in one group → _hash then _hash_2; no ordinal outside a group', () => {
        const p = new TestGenericProvider();
        const group = {};
        const a = p.AllocateSaveCallSuffixForPk(group, 'dbo', 'Widget', ['w-0001']);
        const b = p.AllocateSaveCallSuffixForPk(group, 'dbo', 'Widget', ['w-0001']);
        expect(a).toMatch(HEX12);
        expect(b).toBe(`${a}_2`);
        expect(p.AllocateSaveCallSuffixForPk(null, 'dbo', 'Widget', ['w-0001'])).toBe(a);
        expect(p.AllocateSaveCallSuffixForPk(null, 'dbo', 'Widget', ['w-0001'])).toBe(a);
    });

    it('PK-less inserts in one group share the per-table hash and are told apart by the ordinal', () => {
        const p = new TestGenericProvider();
        const group = {};
        const first = p.AllocateSaveCallSuffixForPk(group, 'dbo', 'Widget', [null]);
        expect(first).toBe('_b7d71d1c9508');
        expect(p.AllocateSaveCallSuffixForPk(group, 'dbo', 'Widget', [undefined])).toBe('_b7d71d1c9508_2');
        expect(p.AllocateSaveCallSuffixForPk(group, 'dbo', 'Widget', [])).toBe('_b7d71d1c9508_3');
        // A different group starts counting again.
        expect(p.AllocateSaveCallSuffixForPk({}, 'dbo', 'Widget', [null])).toBe('_b7d71d1c9508');
    });

    it('120_000 unique PKs in one group: 120_000 distinct bare suffixes, no sha1[:12] collisions', () => {
        const p = new TestGenericProvider();
        const group = {};
        const suffixes: string[] = [];
        for (let i = 0; i < 120_000; i++) {
            suffixes.push(p.AllocateSaveCallSuffixForPk(group, 'dbo', 'Widget', [`id-${i}`]));
        }
        expect(new Set(suffixes).size).toBe(120_000);
        expect(suffixes.every((s) => HEX12.test(s))).toBe(true);
    });
});

describe('GenericDatabaseProvider RunAfterCommit (post-commit queue)', () => {
    /** Records each task's label when it runs. */
    function recorder(): { ran: string[]; task: (label: string) => () => Promise<void> } {
        const ran: string[] = [];
        return { ran, task: (label: string) => async () => { ran.push(label); } };
    }

    class FailingCommitProvider extends RecordingProvider {
        protected override async CommitPhysicalTransaction(): Promise<void> {
            throw new Error('commit failed');
        }
    }

    it('starts the task immediately when there is no ambient transaction', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        p.RunAfterCommit(r.task('now'), 'now');
        await Promise.resolve();
        expect(r.ran).toEqual(['now']);
        expect(p.PendingPostCommitTaskCount).toBe(0);
    });

    it('queues inside a transaction and runs each task exactly once, in order, after the outermost commit', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('a'), 'a');
        p.RunAfterCommit(r.task('b'), 'b');
        expect(r.ran).toEqual([]);
        await p.CommitTransaction();
        expect(r.ran).toEqual(['a', 'b']);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await p.BeginTransaction();
        await p.CommitTransaction();
        expect(r.ran).toEqual(['a', 'b']);
    });

    it('a savepoint release neither drains nor clears; the outer commit runs the task', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('inner'), 'inner');
        await p.CommitTransaction();
        expect(r.ran).toEqual([]);
        expect(p.PendingPostCommitTaskCount).toBe(1);
        // A later savepoint at the same depth that rolls back must not take the released task with it.
        await p.BeginTransaction();
        await p.RollbackTransaction();
        expect(p.PendingPostCommitTaskCount).toBe(1);
        await p.CommitTransaction();
        expect(r.ran).toEqual(['inner']);
    });

    it('a savepoint rollback keeps outer tasks and drops only the tasks registered inside it', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('outer'), 'outer');
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('rolled-back'), 'rolled-back');
        await p.RollbackTransaction();
        expect(r.ran).toEqual([]);
        expect(p.PendingPostCommitTaskCount).toBe(1);
        await p.CommitTransaction();
        expect(r.ran).toEqual(['outer']);
    });

    it('never runs a task after an outermost rollback', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('x'), 'x');
        await p.CommitTransaction();
        await p.RollbackTransaction();
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await p.BeginTransaction();
        await p.CommitTransaction();
        expect(r.ran).toEqual([]);
    });

    it('never runs a task after a failed commit', async () => {
        const p = new FailingCommitProvider();
        const r = recorder();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('x'), 'x');
        await expect(p.CommitTransaction()).rejects.toThrow('commit failed');
        await p.RollbackTransaction();
        expect(p.PendingPostCommitTaskCount).toBe(0);
        expect(r.ran).toEqual([]);
    });

    it('never runs a task queued on a doomed transaction', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('before-doom'), 'before-doom');
        p.ExecuteSQL = async () => {
            throw Object.assign(new Error('Transaction has not begun.'), { code: 'ENOTBEGUN' });
        };
        await expect(p.BeginTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        // Still inside the doomed frame: a new registration queues and is discarded on settle.
        p.RunAfterCommit(r.task('while-doomed'), 'while-doomed');
        await expect(p.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        expect(r.ran).toEqual([]);
    });

    it('never runs a task after ResetTransactionState', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('x'), 'x');
        await p.ResetTransactionState();
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await p.BeginTransaction();
        await p.CommitTransaction();
        expect(r.ran).toEqual([]);
    });

    it('a failing task is logged and neither stops later tasks nor rejects the commit', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new RecordingProvider();
            const r = recorder();
            await p.BeginTransaction();
            p.RunAfterCommit(async () => { throw new Error('task exploded'); }, 'bad task');
            p.RunAfterCommit(r.task('after'), 'after');
            await expect(p.CommitTransaction()).resolves.toBeUndefined();
            expect(r.ran).toEqual(['after']);
            const logged = errorSpy.mock.calls.map((c) => String(c[0]));
            expect(logged.some((m) => m.includes("'bad task'") && m.includes('task exploded'))).toBe(true);
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('an immediate task that fails is logged, not thrown into the caller', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const p = new RecordingProvider();
            expect(() => p.RunAfterCommit(async () => { throw new Error('boom now'); }, 'immediate')).not.toThrow();
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('boom now'))).toBe(true);
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('a task can open and commit its own transaction, and its own queued work runs on that commit', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        p.RunAfterCommit(async () => {
            r.ran.push('outer-task');
            await p.BeginTransaction();
            p.RunAfterCommit(r.task('queued-by-task'), 'queued-by-task');
            await p.CommitTransaction();
        }, 'outer-task');
        await p.CommitTransaction();
        expect(r.ran).toEqual(['outer-task', 'queued-by-task']);
        expect(p.TransactionDepth).toBe(0);
        expect(p.beginCount).toBe(2);
    });
});

describe('GenericDatabaseProvider RunAfterCommit with a PostCommitToken (late registration)', () => {
    function recorder(): { ran: string[]; task: (label: string) => () => Promise<void> } {
        const ran: string[] = [];
        return { ran, task: (label: string) => async () => { ran.push(label); } };
    }
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

    it('returns a null-epoch token outside a transaction and one naming every open frame inside', async () => {
        const p = new RecordingProvider();
        // Not `undefined`: "no transaction was open" is information the late registration needs.
        expect(p.CapturePostCommitToken()).toEqual({ Epoch: null, FrameIds: [] });
        await p.BeginTransaction();
        const outer = p.CapturePostCommitToken();
        await p.BeginTransaction();
        const inner = p.CapturePostCommitToken();
        expect(outer?.FrameIds).toHaveLength(1);
        expect(inner?.Epoch).toBe(outer?.Epoch);
        expect(inner?.FrameIds.slice(0, 1)).toEqual(outer?.FrameIds);
        expect(inner?.FrameIds).toHaveLength(2);
        await p.CommitTransaction();
        await p.CommitTransaction();
        expect(p.CapturePostCommitToken()).toEqual({ Epoch: null, FrameIds: [] });
    });

    it('registered after the outermost ROLLBACK: never runs', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.RollbackTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        await settle();
        expect(r.ran).toEqual([]);
        expect(p.PendingPostCommitTaskCount).toBe(0);
    });

    it('registered after the outermost COMMIT: runs once, immediately', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.CommitTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        await settle();
        expect(r.ran).toEqual(['late']);
        await p.BeginTransaction();
        await p.CommitTransaction();
        expect(r.ran).toEqual(['late']);
    });

    it('captured in a savepoint that was then released: queued, runs after the outermost commit', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.CommitTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        expect(p.PendingPostCommitTaskCount).toBe(1);
        // A later savepoint rolling back at the depth the token was captured at must not drop it.
        await p.BeginTransaction();
        await p.RollbackTransaction();
        await settle();
        expect(r.ran).toEqual([]);
        await p.CommitTransaction();
        expect(r.ran).toEqual(['late']);
    });

    it('captured in a savepoint that rolled back, registered AFTER the outer commit: still dropped', async () => {
        // The outer transaction committing says nothing about a savepoint that was rolled back
        // inside it. Registration lands after both, which is the common fire-and-forget shape.
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();          // outer
        await p.BeginTransaction();          // savepoint
        const token = p.CapturePostCommitToken();
        await p.RollbackTransaction();       // savepoint rolled back — its work is gone
        await p.CommitTransaction();         // outer commits
        p.RunAfterCommit(r.task('late'), 'late', token);
        await settle();
        expect(r.ran).toEqual([]);
    });

    it('captured in a savepoint that was RELEASED, registered after the outer commit: runs', async () => {
        // The control for the case above: same shape, released instead of rolled back.
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.CommitTransaction();
        await p.CommitTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        await settle();
        expect(r.ran).toEqual(['late']);
    });

    it('captured with NO transaction open: runs even if an unrelated transaction is open by then', async () => {
        // Work caused outside a transaction is already durable; it must not be attached to — and
        // lost with — a transaction that merely happens to be open when it registers.
        const p = new RecordingProvider();
        const r = recorder();
        const token = p.CapturePostCommitToken();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('unrelated-open'), 'unrelated-open', token);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await settle();
        expect(r.ran).toEqual(['unrelated-open']); // before the open transaction settles
        await p.RollbackTransaction();
        expect(r.ran).toEqual(['unrelated-open']);
    });

    it('a task whose own transaction committed runs now, outside the transaction open when it registers', async () => {
        // Detached, so its writes run on the pool and cannot be rolled back with that transaction (#4786).
        const p = new AffinityProvider();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.CommitTransaction();

        await p.BeginTransaction();                       // another transaction opens
        let memberInsideTask: boolean | undefined;
        p.RunAfterCommit(async () => { memberInsideTask = p.CallerIsMember; }, 'late', token);
        await settle();
        expect(p.TransactionDepth).toBe(1);               // still open...
        expect(memberInsideTask).toBe(false);             // ...and the task already ran, not in it
        expect(p.PendingIdlePostCommitTaskCount).toBe(0); // deprecated: there is no idle queue any more
        await p.RollbackTransaction();
    });

    it('captured in a savepoint that was then rolled back: dropped even though the outer commits', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.RollbackTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await p.CommitTransaction();
        await settle();
        expect(r.ran).toEqual([]);
    });

    it('captured in a savepoint whose PARENT savepoint later rolls back: dropped', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        await p.BeginTransaction();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.CommitTransaction();
        await p.RollbackTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        await p.CommitTransaction();
        await settle();
        expect(r.ran).toEqual([]);
    });

    it('follows the token epoch, not a NEW transaction: old epoch committed -> owed, and runs even if the new one rolls back', async () => {
        // The task is owed because ITS transaction committed. It is not queued on the new one,
        // whose rollback would otherwise drop it.
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.CommitTransaction();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await p.RollbackTransaction();
        await settle();
        expect(r.ran).toEqual(['late']);
    });

    it('follows the token epoch, not a NEW transaction: old epoch rolled back -> dropped even if the new one commits', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.RollbackTransaction();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        expect(p.PendingPostCommitTaskCount).toBe(0);
        await p.CommitTransaction();
        await settle();
        expect(r.ran).toEqual([]);
    });

    it('registered while its own transaction is still open: queued at its frame, like an untokened task', async () => {
        const p = new RecordingProvider();
        const r = recorder();
        await p.BeginTransaction();
        const token = p.CapturePostCommitToken();
        await p.BeginTransaction();
        p.RunAfterCommit(r.task('late'), 'late', token);
        // Queued at depth 1 (the token's frame), so rolling back the unrelated savepoint keeps it.
        await p.RollbackTransaction();
        expect(p.PendingPostCommitTaskCount).toBe(1);
        await p.CommitTransaction();
        expect(r.ran).toEqual(['late']);
    });

    it('drops a token from a failed commit, a doomed transaction, or ResetTransactionState', async () => {
        const r = recorder();
        const failing = new (class extends RecordingProvider {
            protected override async CommitPhysicalTransaction(): Promise<void> { throw new Error('commit failed'); }
        })();
        await failing.BeginTransaction();
        const failedToken = failing.CapturePostCommitToken();
        await expect(failing.CommitTransaction()).rejects.toThrow('commit failed');
        failing.RunAfterCommit(r.task('failed'), 'failed', failedToken);

        const reset = new RecordingProvider();
        await reset.BeginTransaction();
        const resetToken = reset.CapturePostCommitToken();
        await reset.ResetTransactionState();
        reset.RunAfterCommit(r.task('reset'), 'reset', resetToken);

        const doomed = new RecordingProvider();
        await doomed.BeginTransaction();
        const doomedToken = doomed.CapturePostCommitToken();
        doomed.ExecuteSQL = async () => {
            throw Object.assign(new Error('Transaction has not begun.'), { code: 'ENOTBEGUN' });
        };
        await expect(doomed.BeginTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        doomed.RunAfterCommit(r.task('doomed-open'), 'doomed-open', doomedToken);
        expect(doomed.PendingPostCommitTaskCount).toBe(0);
        await expect(doomed.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
        doomed.RunAfterCommit(r.task('doomed-settled'), 'doomed-settled', doomedToken);

        await settle();
        expect(r.ran).toEqual([]);
    });

    it('drops a token this provider does not know (another instance, or never issued)', async () => {
        const a = new RecordingProvider();
        const b = new RecordingProvider();
        const r = recorder();
        await a.BeginTransaction();
        const tokenFromA = a.CapturePostCommitToken();
        await a.CommitTransaction();
        await b.BeginTransaction();
        b.RunAfterCommit(r.task('foreign'), 'foreign', tokenFromA);
        b.RunAfterCommit(r.task('future'), 'future', { Epoch: Number.MAX_SAFE_INTEGER, FrameIds: [1] });
        await b.CommitTransaction();
        await settle();
        expect(r.ran).toEqual([]);
    });
});

describe('GenericDatabaseProvider after-save dispatch captures the token before its first await', () => {
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    const afterCreate = { ID: 'it-after-create', Name: 'AfterCreate' };
    const entity = {
        IsSaved: false,
        Fields: [],
        EntityInfo: { ID: 'ent-1', Name: 'Widgets' },
        PrimaryKey: { ToString: () => 'ID=1' },
    } as unknown as BaseEntity;

    class DispatchProvider extends RecordingProvider {
        public aiTokens: Array<PostCommitToken | undefined> = [];
        public DispatchAfterSave(): Promise<unknown> {
            return this.HandleEntityActions(entity, 'save', false, {} as UserInfo);
        }
        public DispatchAfterSaveAI(): Promise<void> {
            return this.HandleEntityAIActions(entity, 'save', false, {} as UserInfo);
        }
        protected override GetEntityAIActions(): MJEntityAIActionEntity[] {
            return [{ ID: 'ai-1', TriggerEvent: 'after save', AIActionID: 'a', AIModelID: 'm' } as unknown as MJEntityAIActionEntity];
        }
        protected override EnqueueAfterSaveAIAction(_p: unknown, _u: UserInfo, token?: PostCommitToken): void {
            this.aiTokens.push(token);
        }
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('entity actions: the token reaches RunEntityAction even when the transaction rolled back first', async () => {
        const engine = EntityActionEngineServer.Instance;
        let releaseConfig!: () => void;
        vi.spyOn(engine, 'Config').mockImplementation(() => new Promise<void>((resolve) => { releaseConfig = resolve; }));
        vi.spyOn(engine, 'InvocationTypes', 'get').mockReturnValue([afterCreate] as never);
        vi.spyOn(engine, 'GetActionsByEntityNameAndInvocationType').mockReturnValue([{ ID: 'ea-1' }] as never);
        vi.spyOn(EntityActionDispatchGuard.Instance, 'Dispatch').mockImplementation(async (_key, run) => {
            await run();
            return 'Ran';
        });
        const p = new DispatchProvider();
        const r: string[] = [];
        const run = vi.spyOn(engine, 'RunEntityAction').mockImplementation(async (params) => {
            p.RunAfterCommit(async () => { r.push('ran'); }, 'durable', params.PostCommitToken);
            return null;
        });

        await p.BeginTransaction();
        const expected = p.CapturePostCommitToken();
        const dispatched = p.DispatchAfterSave();
        await p.RollbackTransaction();
        releaseConfig();
        await dispatched;
        await settle();

        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0][0].PostCommitToken).toEqual(expected);
        expect(r).toEqual([]);
    });

    it('AI actions: the token captured at dispatch reaches EnqueueAfterSaveAIAction', async () => {
        let releaseConfig!: () => void;
        vi.spyOn(AIEngine.Instance, 'Config').mockImplementation(() => new Promise<void>((resolve) => { releaseConfig = resolve; }));
        const p = new DispatchProvider();
        await p.BeginTransaction();
        const expected = p.CapturePostCommitToken();
        const dispatched = p.DispatchAfterSaveAI();
        await p.CommitTransaction();
        releaseConfig();
        await dispatched;
        expect(p.aiTokens).toEqual([expected]);
    });

    it('entity actions when Loaded is true: runs Active actions without calling Config, and short-circuits when only Disabled actions exist', async () => {
        const engine = EntityActionEngineServer.Instance;
        const configSpy = vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(engine, 'InvocationTypes', 'get').mockReturnValue([afterCreate] as never);
        const byNameSpy = vi
            .spyOn(engine, 'GetActionsByEntityName')
            .mockImplementation((_name: string, status?: string) =>
                status === 'Active' ? ([{ ID: 'ea-1', Status: 'Active' }] as never) : ([] as never),
            );
        vi.spyOn(engine, 'GetActionsByEntityNameAndInvocationType').mockReturnValue([{ ID: 'ea-1' }] as never);
        vi.spyOn(EntityActionDispatchGuard.Instance, 'Dispatch').mockImplementation(async (_key, run) => {
            await run();
            return 'Ran';
        });
        const runSpy = vi.spyOn(engine, 'RunEntityAction').mockResolvedValue({ Success: true } as never);

        const p = new DispatchProvider();
        const results = await p.DispatchAfterSave();
        expect(configSpy).not.toHaveBeenCalled();
        expect(byNameSpy).toHaveBeenCalledWith('Widgets', 'Active');
        expect(runSpy).toHaveBeenCalledTimes(1);
        expect(results).toHaveLength(1);

        runSpy.mockClear();
        byNameSpy.mockImplementation((_name: string, status?: string) =>
            status === 'Disabled' ? ([{ ID: 'ea-disabled', Status: 'Disabled' }] as never) : ([] as never),
        );
        const emptyResults = await p.DispatchAfterSave();
        expect(emptyResults).toEqual([]);
        expect(runSpy).not.toHaveBeenCalled();
    });
});

describe('TransactionFrameTracker', () => {
    it(`remembers only the last ${TransactionFrameTracker.SettledEpochLimit} settled epochs`, () => {
        const t = new TransactionFrameTracker();
        t.PushFrame();
        const first = t.Capture()!;
        t.EndEpoch('committed');
        expect(t.Resolve(first, false)).toEqual({ Kind: 'run' });
        for (let i = 0; i < TransactionFrameTracker.SettledEpochLimit; i++) {
            t.PushFrame();
            t.EndEpoch('committed');
        }
        expect(t.Resolve(first, false).Kind).toBe('drop');
    });
});

describe('GenericDatabaseProvider entity-event batch levels follow the begin outcome (#4786 merge)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function spyBatch() {
        const cache = LocalCacheManager.Instance;
        return {
            begin: vi.spyOn(cache, 'BeginEntityEventBatch').mockImplementation(() => undefined),
            end: vi.spyOn(cache, 'EndEntityEventBatch').mockResolvedValue(undefined),
            abandon: vi.spyOn(cache, 'AbandonEntityEventBatch').mockResolvedValue(undefined),
        };
    }

    it('opens a level only after the begin succeeds, and closes it on commit as a success', async () => {
        const spies = spyBatch();
        const p = new RecordingProvider();
        await p.BeginTransaction();
        expect(spies.begin).toHaveBeenCalledTimes(1);
        await p.CommitTransaction();
        expect(spies.end).toHaveBeenCalledTimes(1);
        expect(spies.end).toHaveBeenCalledWith(p, true);
    });

    it('a begin that throws opens no level, so the caller\'s rollback closes none', async () => {
        const spies = spyBatch();
        class FailingBegin extends RecordingProvider {
            protected override async BeginPhysicalTransaction(): Promise<void> {
                throw new Error('pool exhausted');
            }
        }
        const p = new FailingBegin();
        await expect(p.BeginTransaction()).rejects.toThrow(/pool exhausted/);
        expect(spies.begin).not.toHaveBeenCalled();
        await p.RollbackTransaction().catch(() => undefined);
        expect(spies.end).not.toHaveBeenCalled();
    });

    it('a nested begin whose savepoint fails adds no level; the outer settle closes exactly one', async () => {
        const spies = spyBatch();
        const p = new RecordingProvider();
        await p.BeginTransaction();
        const realExecute = p.ExecuteSQL.bind(p);
        p.ExecuteSQL = async <T,>(sql?: string, params?: unknown[], options?: { connectionSource?: unknown }): Promise<Array<T>> => {
            if (sql?.startsWith('SAVE TRANSACTION')) throw new Error('savepoint refused');
            return realExecute<T>(sql, params, options);
        };
        await expect(p.BeginTransaction()).rejects.toThrow(/savepoint refused/);
        expect(spies.begin).toHaveBeenCalledTimes(1);
        await p.CommitTransaction();
        expect(spies.end).toHaveBeenCalledTimes(1);
        expect(spies.end).toHaveBeenCalledWith(p, true);
    });

    it('rollback closes the level as a failure; reset abandons the batch', async () => {
        const spies = spyBatch();
        const p = new RecordingProvider();
        await p.BeginTransaction();
        await p.RollbackTransaction();
        expect(spies.end).toHaveBeenCalledWith(p, false);
        await p.BeginTransaction();
        await p.ResetTransactionState();
        expect(spies.abandon).toHaveBeenCalledWith(p);
    });
});

describe('GenericDatabaseProvider RunView dedup scope follows transaction membership (#4786)', () => {
    it('a member is scoped to its transaction, a non-member is not, and the scope ends with the transaction', async () => {
        const p = new AffinityProvider();
        let outsiderScope: string | null = null;
        let release!: () => void;
        const opened = new Promise<void>((resolve) => { release = resolve; });
        const outsider = (async () => { await opened; outsiderScope = p.CallerDedupScope; })();
        expect(p.CallerDedupScope).toBe('');
        await p.BeginTransaction();
        const memberScope = p.CallerDedupScope;
        release();
        await outsider;
        expect(memberScope).not.toBe('');
        expect(outsiderScope).toBe('');
        await p.CommitTransaction();
        expect(p.CallerDedupScope).toBe('');
        await p.BeginTransaction();
        expect(p.CallerDedupScope).not.toBe(memberScope);
        await p.RollbackTransaction();
    });
});

describe('GenericDatabaseProvider SaveReturnContext & ProjectSaveCallToDatestamps abstraction', () => {
    function makeMockEntity(saveReturnMode: 'full' | 'datestamps_only'): BaseEntity {
        const datestampFields = [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: '__mj_CreatedAt', IsPrimaryKey: false },
            { Name: '__mj_UpdatedAt', IsPrimaryKey: false },
        ] as unknown as EntityFieldInfo[];
        return {
            EntityInfo: {
                Name: 'Widgets',
                SchemaName: '__mj',
                BaseTable: 'Widget',
                SaveReturnMode: saveReturnMode,
                DatestampReturnFields: datestampFields,
                PrimaryKeys: [datestampFields[0]],
                Fields: [],
            },
        } as unknown as BaseEntity;
    }

    it('GetDatestampSelectColumnsSQL quotes identifiers using the provider QuoteIdentifier implementation', () => {
        const pgLike = new TestGenericProvider(); // QuoteIdentifier -> "col"
        const entity = makeMockEntity('full');
        const cols = (pgLike as unknown as { GetDatestampSelectColumnsSQL: (info: EntityInfo) => string }).GetDatestampSelectColumnsSQL(entity.EntityInfo);
        expect(cols).toBe('"ID", "__mj_CreatedAt", "__mj_UpdatedAt"');
    });

    it('ResolveSaveReturnContext sets needsDatestampProjection only when compiled SP is full and runtime option is datestamps_only', () => {
        const p = new TestGenericProvider();
        const resolve = (e: BaseEntity, opts?: EntitySaveOptions) =>
            (p as unknown as { ResolveSaveReturnContext: (ent: BaseEntity, o?: EntitySaveOptions) => Record<string, unknown> }).ResolveSaveReturnContext(e, opts);

        const fullDefault = resolve(makeMockEntity('full'));
        expect(fullDefault).toMatchObject({
            spReturnMode: 'full',
            effectiveReturnMode: 'full',
            spReturnsDatestampsOnly: false,
            needsDatestampProjection: false,
            routineSelectColumnsSQL: '*',
            finalSelectColumnsSQL: '*',
        });

        const runtimeProjected = resolve(makeMockEntity('full'), { SaveReturnMode: 'datestamps_only' } as EntitySaveOptions);
        expect(runtimeProjected).toMatchObject({
            spReturnMode: 'full',
            effectiveReturnMode: 'datestamps_only',
            spReturnsDatestampsOnly: false,
            needsDatestampProjection: true,
            routineSelectColumnsSQL: '"ID", "__mj_CreatedAt", "__mj_UpdatedAt"',
            finalSelectColumnsSQL: '"ID", "__mj_CreatedAt", "__mj_UpdatedAt"',
        });

        const compiledDatestamps = resolve(makeMockEntity('datestamps_only'));
        expect(compiledDatestamps).toMatchObject({
            spReturnMode: 'datestamps_only',
            effectiveReturnMode: 'datestamps_only',
            spReturnsDatestampsOnly: true,
            needsDatestampProjection: false,
            routineSelectColumnsSQL: '*',
            finalSelectColumnsSQL: '"ID", "__mj_CreatedAt", "__mj_UpdatedAt"',
        });
    });
});

describe('GenericDatabaseProvider RunViewCore single-batch execution (MJ-CORE-6)', () => {
    it('batches [viewSQL, countSQL] into a single ExecuteSQLBatch call when pagination is used, and uses ExecuteSQL for a single query', async () => {
        const p = new TestGenericProvider();
        const entityInfo = {
            ID: 'entity-1',
            Name: 'Widgets',
            SchemaName: '__mj',
            BaseView: 'vwWidgets',
            BaseTable: 'Widget',
            AllowAllRowsAPI: true,
            TrackRecordChanges: false,
            PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', NeedsQuotes: true }],
            Fields: [{ Name: 'ID', CodeName: 'ID', NeedsQuotes: true, AllowInView: true, DefaultInView: true, IsBinaryFieldType: false }],
            DatetimeFields: [],
            BinaryFields: [],
            RelatedEntities: [],
            UserExemptFromRowLevelSecurity: () => true,
            GetEffectiveRowFilterWhereClause: () => '',
            CanUserRead: () => true,
            CheckPermissions: () => true,
        } as unknown as EntityInfo;

        Object.defineProperty(p, 'Entities', {
            get: () => [entityInfo],
            configurable: true,
        });
        vi.spyOn(p, 'EntityByName').mockReturnValue(entityInfo);
        vi.spyOn(p, 'CheckUserReadPermissions').mockImplementation(() => undefined);

        const batchSpy = vi.spyOn(p, 'ExecuteSQLBatch').mockResolvedValue([
            [{ ID: 'row-1' }, { ID: 'row-2' }],
            [{ TotalRowCount: 42 }],
        ]);
        const singleSpy = vi.spyOn(p, 'ExecuteSQL').mockResolvedValue([{ ID: 'row-1' }]);

        const runViewCore = (params: RunViewParams) =>
            (p as unknown as { RunViewCore: (prm: RunViewParams, u?: UserInfo) => Promise<{ Success: boolean; Results: unknown[]; TotalRowCount: number }> }).RunViewCore(params, mockUser);

        // Paginated RunView -> generates [viewSQL, countSQL] -> must call ExecuteSQLBatch once
        const paginatedResult = await runViewCore({
            EntityName: 'Widgets',
            StartRow: 0,
            MaxRows: 2,
            ResultType: 'simple',
        });
        expect(paginatedResult.Success).toBe(true);
        expect(paginatedResult.Results).toHaveLength(2);
        expect(paginatedResult.TotalRowCount).toBe(42);
        expect(batchSpy).toHaveBeenCalledTimes(1);
        expect(batchSpy.mock.calls[0][0]).toHaveLength(2);
        expect(singleSpy).not.toHaveBeenCalled();

        batchSpy.mockClear();
        singleSpy.mockClear();

        // Non-paginated unbounded RunView -> generates [viewSQL] -> must call ExecuteSQL directly
        const singleResult = await runViewCore({
            EntityName: 'Widgets',
            ResultType: 'simple',
        });
        expect(singleResult.Success).toBe(true);
        expect(singleResult.Results).toHaveLength(1);
        expect(singleSpy).toHaveBeenCalledTimes(1);
        expect(batchSpy).not.toHaveBeenCalled();
    });
});

describe('GenericDatabaseProvider AlternateBaseView resolution and ClientClauseScreen collisions', () => {
    it('resolves AlternateBaseView target, honors "" BaseView override over ViewEntity pin, and rejects Materialized + AlternateBaseView', async () => {
        const p = new TestGenericProvider();
        const entityInfo = new EntityInfo({
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Widgets',
            CodeName: 'Widgets',
            SchemaName: '__mj',
            BaseView: 'vwWidgets',
            BaseTable: 'Widget',
            Status: 'Active',
            EntityAlternateBaseViews: [
                {
                    ID: '22222222-2222-4222-8222-222222222222',
                    EntityID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Active',
                    ViewName: 'vwWidgetsActive',
                    SchemaName: 'analytics',
                    CachePolicy: 'Default',
                    Status: 'Active',
                    Sequence: 10,
                },
                {
                    ID: '33333333-3333-4333-8333-333333333333',
                    EntityID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Archived',
                    ViewName: 'vwWidgetsArchived',
                    SchemaName: null,
                    CachePolicy: 'Default',
                    Status: 'Disabled',
                    Sequence: 20,
                },
            ],
        });

        const resolveTarget = (params: RunViewParams) =>
            (
                p as unknown as {
                    resolveEffectiveBaseViewTarget: (
                        e: EntityInfo,
                        prm: RunViewParams,
                        u?: UserInfo,
                    ) => Promise<{ schemaName: string; viewName: string }>;
                }
            ).resolveEffectiveBaseViewTarget(entityInfo, params, mockUser);

        // 1. Explicit AlternateBaseView with custom SchemaName
        await expect(resolveTarget({ EntityName: 'Widgets', AlternateBaseView: 'Active' })).resolves.toEqual({
            schemaName: 'analytics',
            viewName: 'vwWidgetsActive',
        });

        // 2. Pinned ViewEntity DisplayState vs explicit "" override back to BaseView
        const pinnedViewEntity = {
            AlternateBaseView: 'Active',
            Get: (f: string) => (f === 'DisplayState' ? JSON.stringify({ alternateBaseView: 'Active' }) : null),
        } as unknown as RunViewParams['ViewEntity'];

        await expect(resolveTarget({ EntityName: 'Widgets', ViewEntity: pinnedViewEntity })).resolves.toEqual({
            schemaName: 'analytics',
            viewName: 'vwWidgetsActive',
        });
        await expect(
            resolveTarget({ EntityName: 'Widgets', ViewEntity: pinnedViewEntity, AlternateBaseView: '' }),
        ).resolves.toEqual({
            schemaName: '__mj',
            viewName: 'vwWidgets',
        });

        // 3. Disabled or Materialized + AlternateBaseView throws
        await expect(resolveTarget({ EntityName: 'Widgets', AlternateBaseView: 'Archived' })).rejects.toThrow(
            /is disabled and cannot be used/,
        );
        await expect(
            resolveTarget({ EntityName: 'Widgets', AlternateBaseView: 'Active', DataSource: 'Materialized' }),
        ).rejects.toThrow(/cannot be combined with DataSource: 'Materialized'/);
    });
});

describe('GenericDatabaseProvider PK and FK parameterization', () => {
    it('parameterizes Load() PKs on SQL Server with declared column types (uniqueidentifier, varchar, int, composite) and offsets after RLS parameters', async () => {
        const provider = new TestGenericProvider();
        let activeDialect: SQLServerDialect | PostgreSQLDialect = new SQLServerDialect();
        (provider as unknown as { getDialect(): SQLServerDialect | PostgreSQLDialect }).getDialect = () => activeDialect;
        const execSpy = vi.spyOn(provider, 'ExecuteSQL').mockResolvedValue([]);
        vi.spyOn(provider as unknown as { PostProcessRows: (rows: unknown[]) => Promise<unknown[]> }, 'PostProcessRows').mockImplementation(
            async (rows) => rows
        );

        const makeVarcharEntity = () => {
            const pk = {
                Name: 'Code',
                CodeName: 'Code',
                NeedsQuotes: true,
                Type: 'varchar',
                Length: 50,
                MaxLength: 50,
                Precision: 0,
                Scale: 0,
                IsPrimaryKey: true,
                IsVirtual: false,
            } as unknown as EntityFieldInfo;
            return {
                ID: 'ent-varchar',
                Name: 'LookupCodes',
                SchemaName: 'dbo',
                BaseView: 'vwLookupCodes',
                PrimaryKeys: [pk],
                FirstPrimaryKey: pk,
                Fields: [pk],
                RelatedEntities: [],
                FieldLevelSecurityApplies: false,
                FieldByName: (n: string) => (n === 'Code' ? pk : undefined),
                GetEffectiveRowFilterWhereClause: (_u: UserInfo, _t: EntityPermissionType, _p: string, binder?: RowFilterParameterBinder) => {
                    const placeholder = binder?.Bind('TenantID', 't-1') ?? "'t-1'";
                    return `TenantID = ${placeholder}`;
                },
            } as unknown as EntityInfo;
        };

        const varcharInfo = makeVarcharEntity();
        const varcharKey = new CompositeKey([{ FieldName: 'Code', Value: 'ALPHA' }]);
        await provider.Load({ EntityInfo: varcharInfo } as unknown as BaseEntity, varcharKey, null, mockUser);

        expect(execSpy).toHaveBeenCalledTimes(1);
        const [ssSql, ssParams] = execSpy.mock.calls[0] as [string, unknown[]];
        expect(ssSql).toContain('WHERE "Code"=@mj_p1 AND (TenantID = @p0)');
        expect(ssParams).toHaveLength(2);
        expect(ssParams[0]).toBeInstanceOf(NamedQueryParameter);
        expect(ssParams[1]).toBeInstanceOf(TypedQueryParameter);
        expect((ssParams[1] as TypedQueryParameter).SQLType).toBe('VARCHAR(50)');
        expect((ssParams[1] as TypedQueryParameter).Value).toBe('ALPHA');

        // Switch to PostgreSQL dialect and verify positional non-collision ($1 RLS + $2::UUID PK)
        execSpy.mockClear();
        activeDialect = new PostgreSQLDialect();
        const uuidPk = {
            Name: 'ID',
            CodeName: 'ID',
            NeedsQuotes: true,
            Type: 'uniqueidentifier',
            Length: 16,
            MaxLength: 16,
            Precision: 0,
            Scale: 0,
            IsPrimaryKey: true,
            IsVirtual: false,
        } as unknown as EntityFieldInfo;
        const uuidInfo = {
            ID: 'ent-uuid',
            Name: 'Items',
            SchemaName: '__mj',
            BaseView: 'vwItems',
            PrimaryKeys: [uuidPk],
            FirstPrimaryKey: uuidPk,
            Fields: [uuidPk],
            RelatedEntities: [],
            FieldLevelSecurityApplies: false,
            FieldByName: (n: string) => (n === 'ID' ? uuidPk : undefined),
            GetEffectiveRowFilterWhereClause: (_u: UserInfo, _t: EntityPermissionType, _p: string, binder?: RowFilterParameterBinder) => {
                const placeholder = binder?.Bind('OwnerID', 'u-1') ?? "'u-1'";
                return `OwnerID = ${placeholder}`;
            },
        } as unknown as EntityInfo;
        const uuidVal = '11111111-2222-4333-8444-555555555555';
        await provider.Load(
            { EntityInfo: uuidInfo } as unknown as BaseEntity,
            CompositeKey.FromID(uuidVal),
            null,
            mockUser
        );

        const [pgSql, pgParams] = execSpy.mock.calls[0] as [string, unknown[]];
        expect(pgSql).toContain('WHERE "ID"=$2::UUID AND (OwnerID = $1)');
        expect(pgParams).toHaveLength(2);
        expect((pgParams[0] as NamedQueryParameter).Name).toBe('$1');
        expect((pgParams[1] as TypedQueryParameter).Name).toBe('$2');
        expect((pgParams[1] as TypedQueryParameter).SQLType).toBe('UUID');
        expect((pgParams[1] as TypedQueryParameter).Value).toBe(uuidVal);
    });

    it('parameterizes CheckRecordRLS and related-row One-To-Many / Many-To-Many FK lookups with numeric validation & bigint safety', async () => {
        const provider = new TestGenericProvider();
        (provider as unknown as { getDialect(): SQLServerDialect }).getDialect = () => new SQLServerDialect();
        const execSpy = vi.spyOn(provider, 'ExecuteSQL');

        const intPk = {
            Name: 'OrderID',
            CodeName: 'OrderID',
            NeedsQuotes: false,
            Type: 'int',
            Length: 4,
            MaxLength: 4,
            Precision: 10,
            Scale: 0,
            IsPrimaryKey: true,
            IsVirtual: false,
        } as unknown as EntityFieldInfo;
        const linePk = {
            Name: 'LineNo',
            CodeName: 'LineNo',
            NeedsQuotes: false,
            Type: 'int',
            Length: 4,
            MaxLength: 4,
            Precision: 10,
            Scale: 0,
            IsPrimaryKey: true,
            IsVirtual: false,
        } as unknown as EntityFieldInfo;
        const orderLinesInfo = {
            ID: 'ent-ol',
            Name: 'Order Lines',
            SchemaName: 'sales',
            BaseView: 'vwOrderLines',
            PrimaryKeys: [intPk, linePk],
            FirstPrimaryKey: intPk,
            Fields: [intPk, linePk],
            RelatedEntities: [],
            FieldLevelSecurityApplies: false,
            FieldByName: (n: string) => (n === 'OrderID' ? intPk : n === 'LineNo' ? linePk : undefined),
            GetEffectiveRowFilterWhereClause: () => 'IsActive = 1',
        } as unknown as EntityInfo;

        const orderLineEntity = {
            EntityInfo: orderLinesInfo,
            PrimaryKeys: [
                { Name: 'OrderID', Value: '101' },
                { Name: 'LineNo', Value: 3 },
            ],
        } as unknown as BaseEntity;

        execSpy.mockResolvedValueOnce([{ cnt: 1 }]);
        const checkRls = (
            provider as unknown as {
                CheckRecordRLS: (e: BaseEntity, u: UserInfo, t: EntityPermissionType) => Promise<boolean>;
            }
        ).CheckRecordRLS.bind(provider);
        expect(await checkRls(orderLineEntity, mockUser, EntityPermissionType.Read)).toBe(true);
        const [rlsSql, rlsParams] = execSpy.mock.calls[0] as [string, unknown[]];
        expect(rlsSql).toContain('WHERE "OrderID"=@mj_p0 AND "LineNo"=@mj_p1 AND (IsActive = 1)');
        expect(rlsParams).toHaveLength(2);
        expect((rlsParams[0] as TypedQueryParameter).SQLType).toBe('INT');
        expect((rlsParams[0] as TypedQueryParameter).Value).toBe(101);
        expect((rlsParams[1] as TypedQueryParameter).Value).toBe(3);

        // Non-numeric rejection for NeedsQuotes=false
        const badEntity = {
            EntityInfo: orderLinesInfo,
            PrimaryKeys: [
                { Name: 'OrderID', Value: '101 OR 1=1' },
                { Name: 'LineNo', Value: 3 },
            ],
        } as unknown as BaseEntity;
        await expect(checkRls(badEntity, mockUser, EntityPermissionType.Read)).rejects.toThrow(
            /Invalid non-numeric value/
        );

        // Oversized bigint (> MAX_SAFE_INTEGER) preserves exact string via NamedQueryParameter fallback
        const bigField = {
            Name: 'BigID',
            CodeName: 'BigID',
            NeedsQuotes: false,
            Type: 'bigint',
            Length: 8,
            MaxLength: 8,
            Precision: 19,
            Scale: 0,
            IsPrimaryKey: true,
        } as unknown as EntityFieldInfo;
        const bigBound = (
            provider as unknown as {
                BindTypedOrNamedKeyParameter: (
                    d: SQLServerDialect,
                    f: EntityFieldInfo,
                    v: unknown,
                    nq: boolean,
                    fn: string,
                    en: string,
                    idx: number,
                ) => { placeholder: string; parameter: unknown };
            }
        ).BindTypedOrNamedKeyParameter(new SQLServerDialect(), bigField, '9007199254740993', false, 'BigID', 'BigTable', 0);
        expect(bigBound.placeholder).toBe('@p0');
        expect(bigBound.parameter).toBeInstanceOf(NamedQueryParameter);
        expect((bigBound.parameter as NamedQueryParameter).Value).toBe('9007199254740993');

        // BuildParameterizedRelatedRowsLoadSQL parameterizes FK + RLS for One-To-Many & Many-To-Many
        const relBuilder = (
            provider as unknown as {
                BuildParameterizedRelatedRowsLoadSQL: (
                    rel: unknown,
                    relInfo: EntityInfo,
                    pkVal: unknown,
                    nq: boolean,
                    u: UserInfo,
                    pkField?: EntityFieldInfo,
                ) => { sql: string; parameters: unknown[] } | null;
            }
        ).BuildParameterizedRelatedRowsLoadSQL.bind(provider);
        const childEntityInfo = {
            ID: 'ent-child',
            Name: 'Order Notes',
            SchemaName: 'sales',
            PrimaryKeys: [intPk],
            Fields: [intPk],
            FieldLevelSecurityApplies: false,
            GetUserPermisions: () => ({ CanRead: true }),
            GetEffectiveRowFilterWhereClause: (_u: UserInfo, _t: EntityPermissionType, _p: string, binder?: RowFilterParameterBinder) => {
                const ph = binder?.Bind('UserID', 'u-99') ?? "'u-99'";
                return `AuthorID = ${ph}`;
            },
        } as unknown as EntityInfo;

        const oneToMany = relBuilder(
            {
                Type: 'One To Many',
                RelatedEntityBaseView: 'vwOrderNotes',
                RelatedEntityJoinField: 'OrderID',
            },
            childEntityInfo,
            101,
            false,
            mockUser,
            intPk,
        );
        expect(oneToMany?.sql).toContain('WHERE "OrderID" = @mj_p1 AND (AuthorID = @p0)');
        expect(oneToMany?.parameters).toHaveLength(2);
        expect((oneToMany?.parameters[1] as TypedQueryParameter).Value).toBe(101);

        const manyToMany = relBuilder(
            {
                Type: 'Many To Many',
                RelatedEntityBaseView: 'vwOrderTags',
                RelatedEntityJoinField: 'TagID',
                JoinView: 'vwOrderTagLinks',
                JoinEntityJoinField: 'OrderID',
                JoinEntityInverseJoinField: 'TagID',
            },
            childEntityInfo,
            101,
            false,
            mockUser,
            intPk,
        );
        expect(manyToMany?.sql).toContain('WHERE _jv."OrderID" = @mj_p1');
        expect(manyToMany?.sql).toContain('WHERE (AuthorID = @p0)');
        expect(manyToMany?.parameters).toHaveLength(2);
    });
});
