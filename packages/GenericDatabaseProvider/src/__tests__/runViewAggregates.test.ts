/**
 * `RunView` aggregates are spliced into `SELECT <expression> AS [Agg_N] FROM <view> WHERE …`.
 * These tests run the real `RunViewCore` over an entity fixture with `ExecuteSQL` recorded, and
 * pin that an expression which is not a single aggregate call over the entity's columns never
 * reaches the database. Refused expressions come back as per-aggregate errors; the rows and the
 * other aggregates are unaffected.
 *
 * The payloads are harmless (`SELECT 1`). Each one hides a second statement from the keyword
 * validator's literal stripper.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('sql-formatter', () => ({ format: (sql: string) => sql }));
vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return { Config: vi.fn(), Encrypt: vi.fn(), IsEncrypted: vi.fn().mockReturnValue(false), GetKeyByID: vi.fn() };
        },
    },
}));

import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import type { SaveCoercedValue, SaveCallBinding, SaveSQLFragment } from '../saveTypes.js';
import {
    CompositeKey,
    UserInfo,
    type DatasetResultType,
    type DatasetStatusResultType,
    type DeleteSQLResult,
    type EntityInfo,
    type EntityRecordNameResult,
    type ILocalStorageProvider,
    type IMetadataProvider,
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
import { LexSQL } from '@memberjunction/sql-parser';
import { SystemUserID } from '../systemUser.js';
import { PostgreSQLDialect, SQLServerDialect, type DatabasePlatform, type SQLParserDialect } from '@memberjunction/sql-dialect';

const ENTITY_NAME = 'Widgets';

/** SQL Server: a second statement the keyword validator's literal stripper does not see. */
const SQL_SERVER_STACKED = "COUNT(*) AS [a'] ; SELECT 1 AS [b'], COUNT(*)";

/** PostgreSQL: a second statement the keyword validator's literal stripper does not see. */
const POSTGRES_STACKED = "COUNT(*) + LENGTH(E'\\'') ; SELECT 1 AS x, COUNT(E'\\'')";

/**
 * The parser and the database engines read backslashes inside plain string literals differently.
 * These single-call expressions carry a harmless subquery.
 */
const SQL_SERVER_BACKSLASH_STRING = "MAX(LEN('\\' + (SELECT 1) + '--'\n))";
const POSTGRES_BACKSLASH_STRING = "MAX(LENGTH('\\' || (SELECT 1) || '--'\n))";

/**
 * Runs the real `InternalRunView` / `RunViewCore` / `RunViewsWithCacheCheck` over entity fixtures.
 * `ExecuteSQL` records every statement and answers an aggregate query with `Agg_N = 100 + N` for
 * each `Agg_N` the statement selects, and every other query with no rows.
 */
class AggregateTestProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    /** Every SQL statement `ExecuteSQL` received, in order. */
    public readonly ExecutedSQL: string[] = [];

    constructor(private readonly platform: DatabasePlatform, private readonly testEntities: EntityInfo[]) {
        super();
    }

    public override get PlatformKey(): DatabasePlatform { return this.platform; }
    public override get Entities(): EntityInfo[] { return this.testEntities; }

    public override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        const aliases = [...sql.matchAll(/Agg_(\d+)/g)].map((m) => Number(m[1]));
        if (aliases.length === 0) return [];
        const row: Record<string, number> = {};
        for (const n of aliases) row[`Agg_${n}`] = 100 + n;
        return [row] as unknown as T[];
    }

    public RunViewAs(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        return this.InternalRunView(params, user);
    }

    public QuoteIdentifier(name: string): string {
        return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`;
    }
    public QuoteSchemaAndView(schema: string, obj: string): string {
        return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(obj)}`;
    }

    protected get UUIDFunctionPattern(): RegExp { return AggregateTestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return AggregateTestProvider._defaultPattern; }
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
    public get InstanceConnectionString(): string { return 'aggregate-test'; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { return {} as TransactionGroupBase; }
    public get LocalStorageProvider(): ILocalStorageProvider {
        return { GetItem: async () => null, SetItem: async () => {}, Remove: async () => {} } as unknown as ILocalStorageProvider;
    }
    protected get Metadata(): IMetadataProvider { return this as unknown as IMetadataProvider; }
}

/** A readable entity with no row-level security, field-level security or external data source. */
function widgetsEntity(deniedFields: string[] = []): EntityInfo {
    // `Database` is a real column whose name the keyword validator also treats as a keyword.
    const fields = ['ID', 'Name', 'Sequence', 'Database', 'BankAccount', 'Μισθός'].map((name) => ({ Name: name, CodeName: name }));
    const id = fields[0];
    return {
        ID: 'ENT-Widgets',
        Name: ENTITY_NAME,
        CodeName: ENTITY_NAME,
        SchemaName: '__mj',
        BaseView: 'vwWidgets',
        Fields: fields,
        PrimaryKeys: [id],
        FirstPrimaryKey: id,
        FieldByName: (n: string) => fields.find((f) => f.Name.toLowerCase() === n.trim().toLowerCase()),
        DatetimeFields: [],
        ExternalDataSourceID: null,
        UserViewMaxRows: 0,
        EnableFieldLevelSecurity: deniedFields.length > 0,
        GetDeniedReadFields: () => new Set(deniedFields.map((f) => f.toLowerCase())),
        HasBinaryFields: false,
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => '',
    } as unknown as EntityInfo;
}

const user = new UserInfo(null as unknown as IMetadataProvider, { ID: 'U1', Email: 'u1@example.com' });

/** How many statement separators the dialect's lexer finds outside literals, identifiers and comments. */
function statementSeparators(sql: string, dialect: SQLParserDialect): number {
    return LexSQL(sql, dialect).filter((t) => t.Kind === 'semicolon').length;
}

describe('GenericDatabaseProvider.RunViewCore — aggregate expressions', () => {
    it('SQL Server: an aggregate that carries a second statement never reaches the database', async () => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity()]);

        const result = await provider.RunViewAs({ EntityName: ENTITY_NAME, Aggregates: [{ expression: SQL_SERVER_STACKED }] }, user);

        expect(provider.ExecutedSQL.filter((sql) => statementSeparators(sql, new SQLServerDialect()) > 0)).toEqual([]);
        expect(result.Success).toBe(true);
        expect(result.AggregateResults?.[0].error).toMatch(/statement separator/);
    });

    it('PostgreSQL: an aggregate that carries a second statement never reaches the database', async () => {
        const provider = new AggregateTestProvider('postgresql', [widgetsEntity()]);

        const result = await provider.RunViewAs({ EntityName: ENTITY_NAME, Aggregates: [{ expression: POSTGRES_STACKED }] }, user);

        expect(provider.ExecutedSQL.filter((sql) => statementSeparators(sql, new PostgreSQLDialect()) > 0)).toEqual([]);
        expect(result.Success).toBe(true);
        expect(result.AggregateResults?.[0].error).toMatch(/statement separator/);
    });

    it('RunViewsWithCacheCheck: a stacked aggregate never reaches the database', async () => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity()]);

        // BypassCache sends the item straight to the database leg, which runs InternalRunView.
        const response = await provider.RunViewsWithCacheCheck(
            [{ params: { EntityName: ENTITY_NAME, BypassCache: true, Aggregates: [{ expression: SQL_SERVER_STACKED }] } }],
            user,
        );

        expect(provider.ExecutedSQL.filter((sql) => statementSeparators(sql, new SQLServerDialect()) > 0)).toEqual([]);
        expect(response.results[0].aggregateResults?.[0].error).toMatch(/statement separator/);
    });

    it.each([
        ['sqlserver', SQL_SERVER_BACKSLASH_STRING],
        ['postgresql', POSTGRES_BACKSLASH_STRING],
    ] as const)('%s: an aggregate whose quoted string the parser and the database read differently never reaches the database', async (platform, expression) => {
        const provider = new AggregateTestProvider(platform, [widgetsEntity()]);

        const result = await provider.RunViewAs({ EntityName: ENTITY_NAME, Aggregates: [{ expression }] }, user);

        expect(provider.ExecutedSQL.some((sql) => sql.includes('SELECT 1'))).toBe(false);
        // Refused by the provider's own check, not left to the keyword validator behind it.
        expect(result.AggregateResults?.[0].error).toMatch(/backslash/);
    });

    it.each([
        // U+212A KELVIN SIGN in place of "k".
        ['BankAccount', 'Ban\u212AAccount'],
        // σ in place of the final ς.
        ['Μισθός', 'Μισθόσ'],
    ])('an aggregate cannot read the field-security-denied column %s through a look-alike spelling of its name', async (column, lookAlike) => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity([column])]);
        const run = (expression: string) =>
            provider.RunViewsWithCacheCheck([{ params: { EntityName: ENTITY_NAME, BypassCache: true, Aggregates: [{ expression }] } }], user);

        // Control: the exact spelling is refused by the field-security gate before any SQL runs.
        const plain = await run(`MAX([${column}])`);
        expect(plain.results[0].status).toBe('error');
        expect(provider.ExecutedSQL).toEqual([]);

        // The gate does not see the look-alike spelling, so the rebuild must not resolve it to the column.
        const lookAlikeRun = await run(`MAX([${lookAlike}])`);
        expect(provider.ExecutedSQL.some((sql) => sql.includes(column))).toBe(false);
        expect(lookAlikeRun.results[0].aggregateResults?.[0].error).toMatch(/not a column/);
    });

    it('a refused aggregate does not shift the values of the aggregates beside it', async () => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity()]);

        const result = await provider.RunViewAs(
            {
                EntityName: ENTITY_NAME,
                Aggregates: [
                    { expression: 'COUNT(*)', alias: 'Total' },
                    { expression: 'SUM(Sequence) + 1', alias: 'NotOneCall' },
                    { expression: 'SUM(Sequence)', alias: 'SequenceSum' },
                ],
            },
            user,
        );

        expect(provider.ExecutedSQL).toContain('SELECT COUNT(*) AS [Agg_0], SUM([Sequence]) AS [Agg_1] FROM [__mj].[vwWidgets]');
        expect(result.AggregateResults?.map((a) => [a.alias, a.value])).toEqual([
            ['Total', 100],
            ['NotOneCall', null],
            ['SequenceSum', 101],
        ]);
        expect(result.AggregateResults?.[1].error).toMatch(/single aggregate function call/);
    });

    it('reports refused aggregates in request order when none of them can run', async () => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity()]);

        const result = await provider.RunViewAs(
            {
                EntityName: ENTITY_NAME,
                Aggregates: [
                    // One call over a real column, but the keyword validator refuses the name.
                    { expression: 'MAX(Database)', alias: 'KeywordRefused' },
                    { expression: 'SUM(Sequence) + 1', alias: 'ShapeRefused' },
                ],
            },
            user,
        );

        expect(provider.ExecutedSQL.some((sql) => sql.includes('Agg_'))).toBe(false);
        expect(result.AggregateResults?.map((a) => a.alias)).toEqual(['KeywordRefused', 'ShapeRefused']);
    });

    it('an aggregate the keyword validator refuses does not shift the values of the aggregates after it', async () => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity()]);

        const result = await provider.RunViewAs(
            {
                EntityName: ENTITY_NAME,
                Aggregates: [
                    { expression: 'MAX(Database)', alias: 'KeywordRefused' },
                    { expression: 'COUNT(*)', alias: 'Total' },
                ],
            },
            user,
        );

        expect(provider.ExecutedSQL).toContain('SELECT COUNT(*) AS [Agg_0] FROM [__mj].[vwWidgets]');
        expect(result.AggregateResults?.map((a) => [a.alias, a.value])).toEqual([
            ['KeywordRefused', null],
            ['Total', 100],
        ]);
        expect(result.AggregateResults?.[0].error).toMatch(/DATABASE/);
    });

    it('the database runs each aggregate as rebuilt from its checked parse tree', async () => {
        const provider = new AggregateTestProvider('sqlserver', [widgetsEntity()]);

        const result = await provider.RunViewAs(
            {
                EntityName: ENTITY_NAME,
                Aggregates: [{ expression: 'AVG(Sequence * 2)' }, { expression: "COUNT(CASE WHEN Name = 'x' THEN 1 END)" }],
            },
            user,
        );

        expect(provider.ExecutedSQL).toContain(
            "SELECT AVG([Sequence] * 2) AS [Agg_0], COUNT(CASE WHEN [Name] = 'x' THEN 1 END) AS [Agg_1] FROM [__mj].[vwWidgets]",
        );
        expect(result.AggregateResults?.map((a) => [a.value, a.error])).toEqual([
            [100, undefined],
            [101, undefined],
        ]);
    });
});

/** `MJ: Record Changes` with its payload columns, readable with no row filter or denied field. */
function recordChangesEntity(): EntityInfo {
    const fields = ['ID', 'EntityID', 'RecordID', 'ChangesJSON', 'ChangesDescription', 'FullRecordJSON'].map((name) => ({ Name: name, CodeName: name }));
    const id = fields[0];
    return {
        ...widgetsEntity(),
        ID: 'ENT-RecordChanges',
        Name: 'MJ: Record Changes',
        CodeName: 'RecordChanges',
        BaseView: 'vwRecordChanges',
        Fields: fields,
        PrimaryKeys: [id],
        FirstPrimaryKey: id,
        FieldByName: (n: string) => fields.find((f) => f.Name.toLowerCase() === n.trim().toLowerCase()),
        EnableFieldLevelSecurity: false,
    } as unknown as EntityInfo;
}

describe('GenericDatabaseProvider — aggregates on Record Changes', () => {
    const systemUser = new UserInfo(null as unknown as IMetadataProvider, { ID: SystemUserID, Email: 'system@example.com' });
    const aggregates = [{ expression: 'MAX(FullRecordJSON)', alias: 'Latest' }];

    it('refuses aggregates on Record Changes for non-system users', async () => {
        const provider = new AggregateTestProvider('sqlserver', [recordChangesEntity()]);

        const result = await provider.RunViewAs({ EntityName: 'MJ: Record Changes', Aggregates: aggregates }, user);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/aggregates are not available on entity 'MJ: Record Changes'/);
        expect(provider.ExecutedSQL).toEqual([]);
    });

    it('refuses aggregates on Record Changes for non-system users through RunViewsWithCacheCheck', async () => {
        const provider = new AggregateTestProvider('sqlserver', [recordChangesEntity()]);

        const response = await provider.RunViewsWithCacheCheck(
            [
                { params: { EntityName: 'MJ: Record Changes', BypassCache: true, Aggregates: aggregates } },
                { params: { EntityName: 'MJ: Record Changes', Aggregates: aggregates }, cacheStatus: { maxUpdatedAt: '2020-01-01T00:00:00Z', rowCount: 0 } },
            ],
            user,
        );

        expect(response.results.map((r) => r.status)).toEqual(['error', 'error']);
        expect(provider.ExecutedSQL.some((sql) => sql.includes('Agg_'))).toBe(false);
    });

    it('allows aggregates on Record Changes for the system user', async () => {
        const provider = new AggregateTestProvider('sqlserver', [recordChangesEntity()]);

        const result = await provider.RunViewAs({ EntityName: 'MJ: Record Changes', Aggregates: aggregates }, systemUser);

        expect(result.Success).toBe(true);
        expect(result.AggregateResults?.map((a) => [a.alias, a.value])).toEqual([['Latest', 100]]);
    });

    it('still runs a plain RunView of Record Changes for non-system users', async () => {
        const provider = new AggregateTestProvider('sqlserver', [recordChangesEntity()]);

        const result = await provider.RunViewAs({ EntityName: 'MJ: Record Changes' }, user);

        expect(result.Success).toBe(true);
        expect(provider.ExecutedSQL.some((sql) => sql.includes('vwRecordChanges'))).toBe(true);
    });
});
