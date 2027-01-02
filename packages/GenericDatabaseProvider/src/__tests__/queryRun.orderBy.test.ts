import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    FieldPermissionAccess,
    RunQueryParams,
    RunQueryResult,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { SQLServerDialect, PostgreSQLDialect } from '@memberjunction/sql-dialect';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import { DescribeStatementFailure, DescribeStatementSuccess, type DescribeStatementResult } from '../describeStatement';

class QueryOrderByTestProvider extends GenericDatabaseProviderTestBase {
    public Platform: DatabasePlatform = 'sqlserver';
    override get PlatformKey(): DatabasePlatform { return this.Platform; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return this.Platform === 'postgresql' ? `"${name}"` : `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return this.Platform === 'postgresql' ? `"${schema}"."${obj}"` : `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return this.Platform === 'postgresql'
            ? `LIMIT ${maxRows} OFFSET ${startRow}`
            : `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    private entities: EntityInfo[] = [];
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }

    private queries: MJQueryEntityExtended[] = [];
    public SeedQueries(queries: MJQueryEntityExtended[]): void { this.queries = queries; }
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find(q => q.ID === params.QueryID || q.Name === params.QueryName);
    }

    public readonly Executed: string[] = [];
    public Rows: Record<string, unknown>[] = [{ ID: '1', Name: 'Alpha' }];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        if (sql.includes('TotalRowCount')) {
            return [{ TotalRowCount: this.Rows.length }] as unknown as Array<T>;
        }
        return this.Rows as unknown as Array<T>;
    }

    public Description: Array<[string, string | null]> | null = null;
    public readonly Described: string[] = [];
    public override async DescribeStatement(sql: string): Promise<DescribeStatementResult> {
        this.Described.push(sql);
        if (!this.Description) return DescribeStatementFailure('Unable to describe');
        return DescribeStatementSuccess(this.Description.map(([Name, column], i) => ({
            Name,
            Ordinal: i + 1,
            SQLBaseType: 'nvarchar',
            SQLFullType: 'nvarchar(100)',
            IsNullable: true,
            IsComputed: column === null,
            Source: column === null ? null : { Schema: '__mj', Object: column.split('.')[0], Column: column.split('.')[1] },
        })));
    }

    public CacheEnabled = false;
    protected override get isQueryResultCacheEnabled(): boolean { return this.CacheEnabled; }
    public readonly CacheKeysChecked: string[] = [];
    public readonly PagedCacheKeysChecked: string[] = [];
    protected override async checkQueryCache(
        _query: MJQueryEntityExtended,
        _params: RunQueryParams,
        _appliedParameters: Record<string, string>,
        slotKey: string,
    ): Promise<RunQueryResult | null> {
        this.CacheKeysChecked.push(slotKey);
        return null;
    }
    protected override async checkPagedQueryCache(
        _query: MJQueryEntityExtended,
        _params: RunQueryParams,
        _appliedParameters: Record<string, string>,
        slotKey: string,
    ): Promise<RunQueryResult | null> {
        this.PagedCacheKeysChecked.push(slotKey);
        return null;
    }

    public Run(params: RunQueryParams, user: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, user);
    }
}

function makeUser(roleID = 'role-user', email = 'user@example.com'): UserInfo {
    return new UserInfo(null, {
        ID: 'user-1',
        Name: 'Test User',
        Email: email,
        Type: 'User',
        UserRoles: [{ RoleID: roleID, Role: 'Standard' }],
    });
}

function makeEntity(opts: {
    id: string;
    name: string;
    baseView: string;
    fields: Array<{ name: string; deniedToRole?: string }>;
    roleID?: string;
}): EntityInfo {
    const roleID = opts.roleID ?? 'role-user';
    const hasFls = opts.fields.some(f => Boolean(f.deniedToRole));
    return new EntityInfo({
        ID: opts.id,
        Name: opts.name,
        SchemaName: '__mj',
        BaseTable: opts.baseView.replace(/^vw/, ''),
        BaseView: opts.baseView,
        EnableFieldLevelSecurity: hasFls,
        Permissions: [{ EntityID: opts.id, RoleID: roleID, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
        Fields: opts.fields.map((f, idx) => ({
            ID: `${opts.id}-f-${idx}`,
            EntityID: opts.id,
            Name: f.name,
            Sequence: idx + 1,
            Type: 'nvarchar',
            IsPrimaryKey: f.name === 'ID',
            EntityFieldPermissions: hasFls && f.name !== 'ID'
                ? (f.deniedToRole
                    ? [{
                        ID: `${opts.id}-fp-${idx}`,
                        EntityFieldID: `${opts.id}-f-${idx}`,
                        RoleID: 'role-admin-only',
                        ReadAccess: FieldPermissionAccess.Allow,
                        UpdateAccess: FieldPermissionAccess.Allow,
                        CreateAccess: FieldPermissionAccess.Allow,
                    }]
                    : [{
                        ID: `${opts.id}-fp-${idx}`,
                        EntityFieldID: `${opts.id}-f-${idx}`,
                        RoleID: roleID,
                        ReadAccess: FieldPermissionAccess.Allow,
                        UpdateAccess: FieldPermissionAccess.Allow,
                        CreateAccess: FieldPermissionAccess.Allow,
                    }])
                : [],
        })),
    });
}

function makeQuery(id: string, name: string, sql: string, overrides: Record<string, unknown> = {}): MJQueryEntityExtended {
    const q = {
        ID: id,
        Name: name,
        SQL: sql,
        Status: 'Approved',
        UsesTemplate: false,
        CategoryPath: '/Reports',
        QueryEntities: [],
        QueryFields: [],
        QueryParameters: [],
        QueryPermissions: [],
        GetPlatformSQL: () => sql,
        UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
        UserCanRunRenderedSQL: () => ({ canRun: true, deniedEntities: [] }),
        ...overrides,
    };
    return q as unknown as MJQueryEntityExtended;
}

describe('GenericDatabaseProvider — RunQuery OrderBy validation, FLS parity, caching, and materialization (MJ#8310)', () => {
    let provider: QueryOrderByTestProvider;
    let user: UserInfo;

    beforeEach(() => {
        provider = new QueryOrderByTestProvider();
        user = makeUser();
        // Clear static DescribeStatement memo between tests so assertions count calls cleanly
        (GenericDatabaseProvider as unknown as { describedStatementMemo: { entries: Map<string, unknown> } }).describedStatementMemo.entries.clear();
    });

    it('validates output columns via DescribeStatement, resolves canonical PG casing, and wraps in derived table', async () => {
        provider.Platform = 'postgresql';
        provider.SeedEntities([
            makeEntity({ id: 'e-1', name: 'People', baseView: 'vwPeople', fields: [{ name: 'ID' }, { name: 'DisplayName' }] }),
        ]);
        provider.SeedQueries([
            makeQuery('q-1', 'People List', 'SELECT "ID", "DisplayName" FROM "__mj"."vwPeople" ORDER BY "ID"'),
        ]);
        provider.Description = [
            ['ID', 'vwPeople.ID'],
            ['DisplayName', 'vwPeople.DisplayName'],
        ];

        // Caller sends lowercase 'displayname' -> resolves to canonical 'DisplayName' from DescribeStatement
        const res = await provider.Run(
            {
                QueryID: 'q-1',
                OrderBy: [{ Field: 'displayname', Direction: 'DESC' }],
                StartRow: 0,
                MaxRows: 25,
            },
            user,
        );

        expect(res.Success).toBe(true);
        expect(provider.Executed[0]).toContain(') AS "__mj_sorted"\nORDER BY "DisplayName" DESC\nLIMIT 25 OFFSET 0');
        expect(provider.Described.length).toBe(1);
    });

    it('enforces uniform oracle-free refusal for missing vs FLS-withheld columns and describes statement once', async () => {
        provider.SeedEntities([
            makeEntity({
                id: 'e-people',
                name: 'People',
                baseView: 'vwPeople',
                fields: [
                    { name: 'ID' },
                    { name: 'Name' },
                    { name: 'Salary', deniedToRole: 'role-user' },
                ],
            }),
        ]);
        provider.SeedQueries([
            makeQuery('q-fls', 'People Star', 'SELECT * FROM __mj.vwPeople', {
                UserCanRunRenderedSQL: () => ({ canRun: true, deniedEntities: [], needsColumnFiltering: true }),
            }),
        ]);
        provider.Description = [
            ['ID', 'vwPeople.ID'],
            ['Name', 'vwPeople.Name'],
            ['Salary', 'vwPeople.Salary'],
        ];

        const withheldRes = await provider.Run(
            { QueryID: 'q-fls', OrderBy: [{ Field: 'Salary', Direction: 'DESC' }] },
            user,
        );
        const missingRes = await provider.Run(
            { QueryID: 'q-fls', OrderBy: [{ Field: 'NoSuchCol', Direction: 'DESC' }] },
            user,
        );

        expect(withheldRes.Success).toBe(false);
        expect(missingRes.Success).toBe(false);
        // Same message template for withheld vs non-existent — zero oracle, never lists valid columns
        expect(withheldRes.ErrorMessage).toBe("OrderBy field 'Salary' is not a valid output column for this query.");
        expect(missingRes.ErrorMessage).toBe("OrderBy field 'NoSuchCol' is not a valid output column for this query.");
        expect(withheldRes.ErrorMessage).not.toMatch(/denied|permission|security|\bID\b|\bName\b/i);
        // Described once and reused from memo across both runs (and shared between FLS + OrderBy)
        expect(provider.Described.length).toBe(1);

        // Sorting by a visible column succeeds even when Salary is withheld, and drops Salary from rows
        provider.Rows = [{ ID: '1', Name: 'Alice', Salary: 200000 }];
        const okRes = await provider.Run(
            { QueryID: 'q-fls', OrderBy: [{ Field: 'Name', Direction: 'ASC' }], StartRow: 0, MaxRows: 10 },
            user,
        );
        expect(okRes.Success).toBe(true);
        expect(okRes.Results[0]).toEqual({ ID: '1', Name: 'Alice' });
    });

    it('rejects unnamed or duplicate output columns cleanly without disclosing withheld column names', async () => {
        provider.SeedEntities([
            makeEntity({ id: 'e-1', name: 'People', baseView: 'vwPeople', fields: [{ name: 'ID' }, { name: 'Name' }] }),
        ]);
        provider.SeedQueries([
            makeQuery('q-unnamed', 'Unnamed', 'SELECT ID, COUNT(*) FROM __mj.vwPeople GROUP BY ID'),
            makeQuery('q-dup', 'Dup', 'SELECT a.ID, b.ID FROM __mj.vwPeople a JOIN __mj.vwPeople b ON a.ID = b.ID'),
        ]);

        provider.Description = [['ID', 'vwPeople.ID'], ['', null]];
        const unnamedRes = await provider.Run({ QueryID: 'q-unnamed', OrderBy: [{ Field: 'ID', Direction: 'ASC' }] }, user);
        expect(unnamedRes.Success).toBe(false);
        expect(unnamedRes.ErrorMessage).toContain('unnamed output column');

        provider.Description = [['ID', 'vwPeople.ID'], ['id', 'vwPeople.ID']];
        const dupRes = await provider.Run({ QueryID: 'q-dup', OrderBy: [{ Field: 'ID', Direction: 'ASC' }] }, user);
        expect(dupRes.Success).toBe(false);
        expect(dupRes.ErrorMessage).toContain('duplicate output column names');
    });

    it('partitions server-side unpaged and paged query cache keys by OrderBy while keeping unsorted keys unchanged', async () => {
        provider.CacheEnabled = true;
        provider.SeedEntities([
            makeEntity({ id: 'e-1', name: 'People', baseView: 'vwPeople', fields: [{ name: 'ID' }, { name: 'Name' }] }),
        ]);
        provider.SeedQueries([
            makeQuery('q-cache', 'People', 'SELECT ID, Name FROM __mj.vwPeople'),
        ]);
        provider.Description = [['ID', 'vwPeople.ID'], ['Name', 'vwPeople.Name']];

        await provider.Run({ QueryID: 'q-cache' }, user);
        await provider.Run({ QueryID: 'q-cache', OrderBy: [{ Field: 'Name', Direction: 'ASC' }] }, user);
        await provider.Run({ QueryID: 'q-cache', OrderBy: [{ Field: 'Name', Direction: 'DESC' }] }, user);

        expect(provider.CacheKeysChecked.length).toBe(3);
        expect(provider.CacheKeysChecked[0]).not.toContain('|ord:');
        expect(provider.CacheKeysChecked[1]).toContain('|ord:Name:ASC');
        expect(provider.CacheKeysChecked[2]).toContain('|ord:Name:DESC');
        expect(new Set(provider.CacheKeysChecked).size).toBe(3);

        await provider.Run({ QueryID: 'q-cache', StartRow: 0, MaxRows: 10 }, user);
        await provider.Run({ QueryID: 'q-cache', StartRow: 0, MaxRows: 10, OrderBy: [{ Field: 'Name', Direction: 'ASC' }] }, user);
        await provider.Run({ QueryID: 'q-cache', StartRow: 0, MaxRows: 10, OrderBy: [{ Field: 'Name', Direction: 'DESC' }] }, user);
        expect(new Set(provider.PagedCacheKeysChecked).size).toBe(3);
    });

    it('emits OrderBy ahead of __mj_MaterializedRowID in buildMaterializedReadQuery on SQL Server and PostgreSQL', () => {
        const baseOpts = {
            outputColumns: ['ID', 'Status', 'Total'],
            schemaName: '__mj_mat',
            viewName: 'vwMat_Orders',
            spec: [{ column: 'Status', operator: '=', paramName: 'status', kind: 'scalar' as const }],
            paramValues: { status: 'Open' },
            paramTypes: { status: 'string' },
            orderBy: [{ Field: 'total', Direction: 'DESC' as const }],
        };

        const ss = GenericDatabaseProvider.buildMaterializedReadQuery({ ...baseOpts, dialect: new SQLServerDialect() });
        expect(ss?.sql).toContain('ORDER BY [Total] DESC, [__mj_MaterializedRowID]');

        const pg = GenericDatabaseProvider.buildMaterializedReadQuery({ ...baseOpts, dialect: new PostgreSQLDialect() });
        expect(pg?.sql).toContain('ORDER BY "Total" DESC, "__mj_MaterializedRowID"');

        // Unknown OrderBy field returns null so caller falls back to live
        const fallback = GenericDatabaseProvider.buildMaterializedReadQuery({
            ...baseOpts,
            dialect: new SQLServerDialect(),
            orderBy: [{ Field: 'Missing', Direction: 'ASC' }],
        });
        expect(fallback).toBeNull();
    });

    it('supports OrderBy on ad-hoc SQL queries (both unpaged and paged)', async () => {
        provider.SeedEntities([
            makeEntity({ id: 'e-1', name: 'People', baseView: 'vwPeople', fields: [{ name: 'ID' }, { name: 'Name' }] }),
        ]);
        provider.Description = [['ID', 'vwPeople.ID'], ['Name', 'vwPeople.Name']];

        const unpaged = await provider.Run(
            { SQL: 'SELECT ID, Name FROM __mj.vwPeople', OrderBy: [{ Field: 'Name', Direction: 'DESC' }] },
            user,
        );
        expect(unpaged.Success).toBe(true);
        expect(provider.Executed[0]).toContain(') AS [__mj_sorted]\nORDER BY [Name] DESC');

        provider.Executed.length = 0;
        const paged = await provider.Run(
            { SQL: 'SELECT ID, Name FROM __mj.vwPeople', OrderBy: [{ Field: 'Name', Direction: 'ASC' }], StartRow: 5, MaxRows: 10 },
            user,
        );
        expect(paged.Success).toBe(true);
        expect(provider.Executed[0]).toContain(') AS [__mj_sorted]\nORDER BY [Name] ASC\nOFFSET 5 ROWS FETCH NEXT 10 ROWS ONLY');
    });

    it('deduplicates repeated OrderBy fields (case-insensitively) so SQL Server never fails on duplicate columns', async () => {
        provider.SeedEntities([
            makeEntity({ id: 'e-1', name: 'Items', baseView: 'vwItems', fields: [{ name: 'Cat' }, { name: 'Name' }] }),
        ]);
        provider.SeedQueries([
            makeQuery('q-dup-ord', 'Items', 'SELECT Cat, Name FROM __mj.vwItems'),
        ]);
        provider.Description = [['Cat', 'vwItems.Cat'], ['Name', 'vwItems.Name']];

        const res = await provider.Run(
            {
                QueryID: 'q-dup-ord',
                OrderBy: [
                    { Field: 'Cat', Direction: 'ASC' },
                    { Field: 'cat', Direction: 'DESC' },
                    { Field: 'Name', Direction: 'DESC' },
                ],
            },
            user,
        );
        expect(res.Success).toBe(true);
        expect(provider.Executed[0]).toContain('ORDER BY [Cat] ASC, [Name] DESC');
        expect(provider.Executed[0]).not.toContain('[Cat] DESC');

        // An invalid second entry must still be refused even when the first entry is valid
        const badRes = await provider.Run(
            {
                QueryID: 'q-dup-ord',
                OrderBy: [
                    { Field: 'Cat', Direction: 'ASC' },
                    { Field: 'NoSuchCol', Direction: 'ASC' },
                ],
            },
            user,
        );
        expect(badRes.Success).toBe(false);
        expect(badRes.ErrorMessage).toContain("OrderBy field 'NoSuchCol'");
    });

    it('returns the clear FOR JSON refusal before output-column validation', async () => {
        provider.SeedQueries([
            makeQuery('q-json', 'JsonDocs', 'SELECT ID FROM __mj.vwItems FOR JSON PATH'),
        ]);
        provider.Description = [['JSON_F52E2B61-18A1-11d1-B105-00805F49916B', null]];

        const res = await provider.Run(
            { QueryID: 'q-json', OrderBy: [{ Field: 'ID', Direction: 'ASC' }] },
            user,
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/FOR JSON.*cannot be sorted with OrderBy/i);
        expect(provider.Described.length).toBe(0);
    });

    it('sorts external-source numeric strings numerically (including 64-bit ints) with DESC honored and nulls always last', () => {
        const sortExternal = (GenericDatabaseProvider as unknown as {
            sortExternalQueryRows: (
                rows: Record<string, unknown>[],
                query: MJQueryEntityExtended,
                orderBy: ReadonlyArray<{ Field: string; Direction: 'ASC' | 'DESC' }>,
            ) => Record<string, unknown>[];
        }).sortExternalQueryRows;

        const query = makeQuery('q-ext', 'ExtAmounts', 'SELECT Amount, BigID, Code FROM ext_sales', {
            QueryFields: [
                { Name: 'Amount', SQLBaseType: 'numeric' },
                { Name: 'BigID', SQLBaseType: 'bigint' },
                { Name: 'Code', SQLBaseType: 'varchar' },
            ],
        });

        const rows = [
            { Amount: '9.50', BigID: '9007199254740992', Code: '9' },
            { Amount: null, BigID: '9007199254740995', Code: '49' },
            { Amount: '49.50', BigID: '9007199254740993', Code: '100' },
            { Amount: '-2.50', BigID: '9007199254740991', Code: '2' },
            { Amount: '8.50', BigID: '9007199254740994', Code: null },
        ];

        // DESC: largest numeric first, null LAST (not first!)
        const desc = sortExternal(rows, query, [{ Field: 'Amount', Direction: 'DESC' }]);
        expect(desc.map(r => r['Amount'])).toEqual(['49.50', '9.50', '8.50', '-2.50', null]);

        // ASC: smallest numeric first, null LAST
        const asc = sortExternal(rows, query, [{ Field: 'Amount', Direction: 'ASC' }]);
        expect(asc.map(r => r['Amount'])).toEqual(['-2.50', '8.50', '9.50', '49.50', null]);

        // 64-bit integer precision past Number.MAX_SAFE_INTEGER (9007199254740992 vs 9007199254740993)
        const bigDesc = sortExternal(rows, query, [{ Field: 'BigID', Direction: 'DESC' }]);
        expect(bigDesc.map(r => r['BigID'])).toEqual([
            '9007199254740995',
            '9007199254740994',
            '9007199254740993',
            '9007199254740992',
            '9007199254740991',
        ]);

        // Explicit varchar column keeps text ordering (nulls still last)
        const codeAsc = sortExternal(rows, query, [{ Field: 'Code', Direction: 'ASC' }]);
        expect(codeAsc.map(r => r['Code'])).toEqual(['100', '2', '49', '9', null]);

        // Undeclared QueryFields (Snowflake / PG raw native query) still sorts numeric strings numerically
        const rawQuery = makeQuery('q-ext-raw', 'ExtRaw', 'SELECT Amount FROM ext_sales');
        const rawDesc = sortExternal(
            [{ Amount: '9.50' }, { Amount: '49.50' }, { Amount: '8.50' }],
            rawQuery,
            [{ Field: 'Amount', Direction: 'DESC' }],
        );
        expect(rawDesc.map(r => r['Amount'])).toEqual(['49.50', '9.50', '8.50']);

        // Negative numbers and differing decimal scales sort in exact numeric order
        const negScaleRows = [
            { Amount: '1.2' },
            { Amount: '-2.5' },
            { Amount: '1.05' },
            { Amount: '-100' },
            { Amount: '0' },
            { Amount: '-2.05' },
            { Amount: '1.10' },
            { Amount: '-20' },
            { Amount: '10' },
        ];
        const negScaleAsc = sortExternal(negScaleRows, rawQuery, [{ Field: 'Amount', Direction: 'ASC' }]);
        expect(negScaleAsc.map(r => r['Amount'])).toEqual([
            '-100',
            '-20',
            '-2.5',
            '-2.05',
            '0',
            '1.05',
            '1.10',
            '1.2',
            '10',
        ]);

        // Mixed numeric + alphanumeric text column sorts consistently (strict total order) regardless
        // of driver row order — both with no declared type and with PostgreSQL `character varying`
        const mixedValues = ['2', '7', '9', '10', '25', '30', '100', '12A', '1A', '3B'];
        const forwardRows = mixedValues.map(Code => ({ Code }));
        const reverseRows = [...mixedValues].reverse().map(Code => ({ Code }));
        const expectedTextOrder = ['10', '100', '12A', '1A', '2', '25', '30', '3B', '7', '9'];

        const undeclaredQuery = makeQuery('q-ext-mixed', 'ExtMixed', 'SELECT Code FROM ext_items');
        expect(sortExternal(forwardRows, undeclaredQuery, [{ Field: 'Code', Direction: 'ASC' }]).map(r => r['Code'])).toEqual(expectedTextOrder);
        expect(sortExternal(reverseRows, undeclaredQuery, [{ Field: 'Code', Direction: 'ASC' }]).map(r => r['Code'])).toEqual(expectedTextOrder);

        const pgCharVaryingQuery = makeQuery('q-ext-pg-cv', 'ExtPgCV', 'SELECT Code FROM ext_items', {
            QueryFields: [{ Name: 'Code', SQLBaseType: 'character varying' }],
        });
        expect(sortExternal(forwardRows, pgCharVaryingQuery, [{ Field: 'Code', Direction: 'ASC' }]).map(r => r['Code'])).toEqual(expectedTextOrder);
        expect(sortExternal(reverseRows, pgCharVaryingQuery, [{ Field: 'Code', Direction: 'ASC' }]).map(r => r['Code'])).toEqual(expectedTextOrder);

        // PostgreSQL float8 NaN / ±Infinity and timestamp ±infinity sort with a strict total order
        // matching PostgreSQL (-Infinity < finite < +Infinity < NaN; nulls last) regardless of row order
        const pgFloatQuery = makeQuery('q-ext-pg-f8', 'ExtPgFloat', 'SELECT Score FROM ext_scores', {
            QueryFields: [{ Name: 'Score', SQLBaseType: 'float8' }],
        });
        const floatInputs = [3, Number.NaN, -1, Number.POSITIVE_INFINITY, 1, 2, Number.NaN, Number.NEGATIVE_INFINITY, 0, 5, null];
        const floatAsc = sortExternal(
            floatInputs.map(Score => ({ Score })),
            pgFloatQuery,
            [{ Field: 'Score', Direction: 'ASC' }],
        ).map(r => r['Score']);
        const floatAscRev = sortExternal(
            [...floatInputs].reverse().map(Score => ({ Score })),
            pgFloatQuery,
            [{ Field: 'Score', Direction: 'ASC' }],
        ).map(r => r['Score']);
        expect(floatAsc).toEqual([Number.NEGATIVE_INFINITY, -1, 0, 1, 2, 3, 5, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN, null]);
        expect(floatAscRev).toEqual(floatAsc);

        const pgTimestampQuery = makeQuery('q-ext-pg-ts', 'ExtPgTS', 'SELECT CreatedAt FROM ext_events', {
            QueryFields: [{ Name: 'CreatedAt', SQLBaseType: 'timestamp' }],
        });
        const d1 = new Date('2025-01-01T00:00:00Z');
        const d2 = new Date('2026-06-15T12:00:00Z');
        const tsInputs = [d2, Number.POSITIVE_INFINITY, d1, Number.NEGATIVE_INFINITY, 'infinity', '-infinity', null];
        const tsAsc = sortExternal(
            tsInputs.map(CreatedAt => ({ CreatedAt })),
            pgTimestampQuery,
            [{ Field: 'CreatedAt', Direction: 'ASC' }],
        ).map(r => r['CreatedAt']);
        const tsDesc = sortExternal(
            tsInputs.map(CreatedAt => ({ CreatedAt })),
            pgTimestampQuery,
            [{ Field: 'CreatedAt', Direction: 'DESC' }],
        ).map(r => r['CreatedAt']);
        // -Infinity / '-infinity' first, then d1, d2, then +Infinity / 'infinity', then null last
        expect(tsAsc.slice(2, 4)).toEqual([d1, d2]);
        expect(tsAsc[6]).toBeNull();
        expect(tsDesc.slice(2, 4)).toEqual([d2, d1]);
        expect(tsDesc[6]).toBeNull();
    });
});
