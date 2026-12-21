/**
 * Counts and aggregates on an entity a scoped PostRunView read hook guards. These tests run the real
 * `InternalRunView` / `RunViewCore` over a fixture whose `ExecuteSQL` serves every row, counts every
 * row, and pages the data query, then run the read hooks the way `PostRunView` does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sql-formatter', () => ({ format: (sql: string) => sql }));
vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return { Config: vi.fn(), Encrypt: vi.fn(), IsEncrypted: vi.fn().mockReturnValue(false), GetKeyByID: vi.fn() };
        },
    },
}));

import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import { READABLE_COUNT_MAX_ROWS } from '../GenericDatabaseProvider';
import type { SaveCoercedValue, SaveCallBinding, SaveSQLFragment } from '../saveTypes.js';
import { SystemUserID } from '../systemUser.js';
import {
    ClearAllDataHooks,
    CompositeKey,
    LocalCacheManager,
    RegisterEntityScopedPostRunViewHook,
    UserInfo,
    type DatasetResultType,
    type DatasetStatusResultType,
    type DeleteSQLResult,
    type EntityInfo,
    type EntityRecordNameResult,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type PostRunViewHook,
    type PotentialDuplicateResponse,
    type ProviderType,
    type QueryExecutionSpec,
    type RecordMergeResult,
    type RunQueryResult,
    type RunViewParams,
    type RunViewResult,
    type SaveSQLResult,
    type TransactionGroupBase,
} from '@memberjunction/core';

const GUARDED = 'Guarded Rows';
const PLAIN = 'Plain Rows';

/** Five rows; the read hook keeps the three whose ID does not end in "-x". The kept rows come last. */
const ROWS = [{ ID: 'r1-x' }, { ID: 'r2-x' }, { ID: 'r3' }, { ID: 'r4' }, { ID: 'r5' }];

class CountTestProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    constructor(private readonly testEntities: EntityInfo[]) {
        super();
    }

    public override get PlatformKey(): 'sqlserver' { return 'sqlserver'; }
    public override get Entities(): EntityInfo[] { return this.testEntities; }

    /** Every SQL statement `ExecuteSQL` received, in order. */
    public readonly ExecutedSQL: string[] = [];

    /** The rows the entity holds. */
    public Rows: Array<{ ID: string }> = ROWS;

    /** Counts every row, answers aggregates, and pages the data query with OFFSET/FETCH. */
    public override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        if (/^\s*SELECT COUNT\(\*\) AS \[TotalRowCount\]/i.test(sql)) return [{ TotalRowCount: this.Rows.length }] as unknown as T[];
        if (/Agg_0/.test(sql)) return [{ Agg_0: this.Rows.length }] as unknown as T[];
        const page = /OFFSET (\d+) ROWS FETCH NEXT (\d+) ROWS ONLY/i.exec(sql);
        const rows = page ? this.Rows.slice(Number(page[1]), Number(page[1]) + Number(page[2])) : this.Rows;
        return rows.map((r) => ({ ...r })) as unknown as T[];
    }

    /** InternalRunView followed by the read hooks, as `ProviderBase.PostRunView` runs them. */
    public async RunViewAs(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        const raw = await this.InternalRunView(params, user);
        return this.RunPostRunViewHooks(params, raw, user);
    }

    /** Whether a run of `params` may use the server cache. */
    public CacheAllowed(params: RunViewParams): boolean {
        return this.IsServerCacheAllowedForEntity(params);
    }

    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected get UUIDFunctionPattern(): RegExp { return CountTestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return CountTestProvider._defaultPattern; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }
    protected CoerceSaveFieldValue(): SaveCoercedValue { throw new Error('Not supported in this test double'); }
    protected RenderSaveCallBinding(): SaveCallBinding { throw new Error('Not supported in this test double'); }
    protected WrapSaveCallForResult(): SaveSQLFragment { throw new Error('Not supported in this test double'); }
    protected WrapSaveCallWithRecordChange(): SaveSQLFragment { throw new Error('Not supported in this test double'); }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    protected get AllowRefresh(): boolean { return false; }
    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): object { return {}; }
    protected async InternalGetEntityRecordName(): Promise<string> { return ''; }
    protected async InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> { return []; }
    public async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public async SetRecordFavoriteStatus(): Promise<void> {}
    protected async InternalRunQuery(): Promise<RunQueryResult> { return { Success: true, Results: [] } as unknown as RunQueryResult; }
    protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, _user?: UserInfo): Promise<RunQueryResult> {
        throw new Error('Not supported');
    }
    protected async GetCurrentUser(): Promise<UserInfo> { return new UserInfo(null as unknown as IMetadataProvider, {}); }
    public async GetRecordDependencies(): Promise<{ EntityName: string; RelatedEntityName: string; FieldName: string; PrimaryKey: CompositeKey }[]> { return []; }
    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { return {} as PotentialDuplicateResponse; }
    public async MergeRecords(): Promise<RecordMergeResult> { return {} as RecordMergeResult; }
    public async GetDatasetByName(): Promise<DatasetResultType> { return {} as DatasetResultType; }
    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> { return {} as DatasetStatusResultType; }
    public get InstanceConnectionString(): string { return 'count-test'; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { return {} as TransactionGroupBase; }
    public get LocalStorageProvider(): ILocalStorageProvider {
        return { GetItem: async () => null, SetItem: async () => {}, Remove: async () => {} } as unknown as ILocalStorageProvider;
    }
    protected get Metadata(): IMetadataProvider { return this as unknown as IMetadataProvider; }
}

function entity(name: string): EntityInfo {
    const fields = [
        { Name: 'ID', CodeName: 'ID' },
        { Name: 'Name', CodeName: 'Name' },
        { Name: 'OwnerID', CodeName: 'OwnerID', RelatedEntityID: 'ENT-Owners' },
    ];
    const id = fields[0];
    return {
        ID: `ENT-${name}`,
        Name: name,
        CodeName: name.replace(/\s/g, ''),
        SchemaName: '__mj',
        BaseView: `vw${name.replace(/\s/g, '')}`,
        Fields: fields,
        PrimaryKeys: [id],
        FirstPrimaryKey: id,
        FieldByName: (n: string) => fields.find((f) => f.Name.toLowerCase() === n.trim().toLowerCase()),
        DatetimeFields: [],
        ExternalDataSourceID: null,
        UserViewMaxRows: 0,
        EnableFieldLevelSecurity: false,
        GetDeniedReadFields: () => new Set<string>(),
        HasBinaryFields: false,
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => '',
    } as unknown as EntityInfo;
}

/** Keeps rows whose ID does not end in "-x", for everyone but the system user. */
const readHook: PostRunViewHook = (_params, res, contextUser) => {
    if (contextUser?.ID === SystemUserID) return res;
    const rows = (res.Results as Array<{ ID: string }>) ?? [];
    const kept = rows.filter((r) => !r.ID.endsWith('-x'));
    return kept.length === rows.length ? res : { ...res, Results: kept, RowCount: kept.length };
};

const namedUser = new UserInfo(null as unknown as IMetadataProvider, { ID: 'U1', Email: 'u1@example.com' });
const systemUser = new UserInfo(null as unknown as IMetadataProvider, { ID: SystemUserID, Email: 'system@example.com' });

describe('GenericDatabaseProvider — counts and aggregates on an entity a read hook guards', () => {
    let provider: CountTestProvider;

    beforeEach(() => {
        ClearAllDataHooks();
        RegisterEntityScopedPostRunViewHook(readHook, [GUARDED]);
        provider = new CountTestProvider([entity(GUARDED), entity(PLAIN)]);
    });

    afterEach(() => {
        ClearAllDataHooks();
        vi.restoreAllMocks();
    });

    it('a count_only run counts only the rows the read hook keeps', async () => {
        const result = await provider.RunViewAs({ EntityName: GUARDED, ResultType: 'count_only' }, namedUser);

        expect(result.Success).toBe(true);
        expect(result.TotalRowCount).toBe(3);
        expect(result.RowCount).toBe(3);
        // The rows are counted from their key columns, not read whole.
        expect(provider.ExecutedSQL.some((sql) => /^SELECT \[ID\],\s*\[OwnerID\] FROM/.test(sql))).toBe(true);
    });

    it('a paged run reports the total of the rows the read hook keeps', async () => {
        // The first page holds two rows the hook removes, the second page none.
        const secondPage = await provider.RunViewAs({ EntityName: GUARDED, StartRow: 2, MaxRows: 2 }, namedUser);

        expect(secondPage.Results.map((r) => (r as { ID: string }).ID)).toEqual(['r3', 'r4']);
        expect(secondPage.TotalRowCount).toBe(3);
    });

    it('refuses aggregates for a named user', async () => {
        const result = await provider.RunViewAs({ EntityName: GUARDED, Aggregates: [{ expression: 'COUNT(*)' }] }, namedUser);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/aggregates are not available/);
    });

    it('leaves the system user unaffected', async () => {
        const count = await provider.RunViewAs({ EntityName: GUARDED, ResultType: 'count_only' }, systemUser);
        const page = await provider.RunViewAs({ EntityName: GUARDED, StartRow: 2, MaxRows: 2 }, systemUser);
        const aggregate = await provider.RunViewAs({ EntityName: GUARDED, Aggregates: [{ expression: 'COUNT(*)' }] }, systemUser);

        expect(count.TotalRowCount).toBe(5);
        expect(page.TotalRowCount).toBe(5);
        expect(aggregate.Success).toBe(true);
        expect(aggregate.AggregateResults?.[0].value).toBe(5);
    });

    it('leaves counts and aggregates on other entities unchanged', async () => {
        const count = await provider.RunViewAs({ EntityName: PLAIN, ResultType: 'count_only' }, namedUser);
        const aggregate = await provider.RunViewAs({ EntityName: PLAIN, Aggregates: [{ expression: 'COUNT(*)' }] }, namedUser);

        expect(count.TotalRowCount).toBe(5);
        expect(aggregate.Success).toBe(true);
    });

    it('RunViews: a batch counts only the rows the read hook keeps', async () => {
        const [count, page] = await provider.RunViews(
            [
                { EntityName: GUARDED, ResultType: 'count_only' },
                { EntityName: GUARDED, StartRow: 2, MaxRows: 2 },
            ],
            namedUser,
        );

        expect(count.TotalRowCount).toBe(3);
        expect(page.TotalRowCount).toBe(3);
    });

    it('keeps the guarded entity out of the server cache', () => {
        vi.spyOn(LocalCacheManager.Instance, 'IsCachingEnabledForEntity').mockReturnValue(true);

        expect(provider.CacheAllowed({ EntityName: PLAIN })).toBe(true);
        expect(provider.CacheAllowed({ EntityName: GUARDED })).toBe(false);
    });

    it('the count writes no view run and no audit entry of its own', async () => {
        const audit = vi.spyOn(provider, 'CreateAuditLogRecord').mockResolvedValue(null);
        const viewRunLog = vi
            .spyOn(provider as unknown as { executeSQLForUserViewRunLogging(): Promise<null> }, 'executeSQLForUserViewRunLogging')
            .mockResolvedValue(null);
        const fields: Record<string, string> = { ID: '42', Name: 'Guarded view', EntityID: `ENT-${GUARDED}`, WhereClause: '' };
        const view = { ...fields, Get: (name: string) => fields[name] };

        const result = await provider.RunViewAs(
            { ViewEntity: view as unknown as RunViewParams['ViewEntity'], ResultType: 'count_only', SaveViewResults: true, ForceAuditLog: true, AuditLogDescription: 'outer' },
            namedUser,
        );

        expect(result.TotalRowCount).toBe(3);
        expect(audit).toHaveBeenCalledTimes(1);
        expect(viewRunLog).toHaveBeenCalledTimes(1);
    });

    it('skips the second read for a user the read hook does not filter', async () => {
        const developer = new UserInfo(null as unknown as IMetadataProvider, { ID: 'U2', Email: 'dev@example.com', UserRoles: [{ Role: 'Developer' }] });

        await provider.RunViewAs({ EntityName: GUARDED, ResultType: 'count_only' }, developer);

        expect(provider.ExecutedSQL.some((sql) => /^SELECT \[ID\],\s*\[OwnerID\] FROM/.test(sql))).toBe(false);
    });

    it('refuses a count_only run that matches more rows than the cap', async () => {
        provider.Rows = Array.from({ length: READABLE_COUNT_MAX_ROWS + 1 }, (_v, i) => ({ ID: `n${i}` }));

        const result = await provider.RunViewAs({ EntityName: GUARDED, ResultType: 'count_only' }, namedUser);

        expect(result.Success).toBe(false);
        expect(result.TotalRowCount).toBe(0);
        expect(result.ErrorMessage).toMatch(/more than/);
        expect(provider.ExecutedSQL.some((sql) => /^SELECT \[ID\],\s*\[OwnerID\] FROM/.test(sql))).toBe(false);
    });

    it('a paged run over the cap keeps its checked rows and totals them', async () => {
        provider.Rows = Array.from({ length: READABLE_COUNT_MAX_ROWS + 1 }, (_v, i) => ({ ID: i === 0 ? 'n0-x' : `n${i}` }));

        const result = await provider.RunViewAs({ EntityName: GUARDED, StartRow: 0, MaxRows: 2 }, namedUser);

        expect(result.Success).toBe(true);
        expect(result.ErrorMessage ?? '').toBe('');
        expect(result.Results.map((r) => (r as { ID: string }).ID)).toEqual(['n1']);
        expect(result.TotalRowCount).toBe(1);
        expect(provider.ExecutedSQL.some((sql) => /^SELECT \[ID\],\s*\[OwnerID\] FROM/.test(sql))).toBe(false);
    });

    it('RunViewsWithCacheCheck: reports a count that cannot be taken as an error', async () => {
        provider.Rows = Array.from({ length: READABLE_COUNT_MAX_ROWS + 1 }, (_v, i) => ({ ID: `n${i}` }));

        const response = await provider.RunViewsWithCacheCheck([{ params: { EntityName: GUARDED, ResultType: 'count_only', BypassCache: true } }], namedUser);

        expect(response.results[0].status).toBe('error');
        expect(response.results[0].errorMessage).toMatch(/more than/);
    });

    it('RunViewsWithCacheCheck: reports the kept total and refuses aggregates for a named user', async () => {
        const response = await provider.RunViewsWithCacheCheck(
            [
                { params: { EntityName: GUARDED, StartRow: 2, MaxRows: 2, BypassCache: true } },
                { params: { EntityName: GUARDED, Aggregates: [{ expression: 'COUNT(*)' }] } },
            ],
            namedUser,
        );

        expect(response.results[0].rowCount).toBe(3);
        expect(response.results[1].status).toBe('error');
        expect(response.results[1].errorMessage).toMatch(/aggregates are not available/);
    });
});
