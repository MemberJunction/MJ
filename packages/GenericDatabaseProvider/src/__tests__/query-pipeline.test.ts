import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

// Mock sql-formatter (used by SqlLoggingSessionImpl)
vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    SaveSQLResult,
    DeleteSQLResult,
    UserInfo,
    RunQueryParams,
    RunQueryResult,
    RunViewParams,
    RunViewResult,
    EntityInfo,
    BaseEntity,
    EntitySaveOptions,
    EntityDeleteOptions,
    ExternalDataSourceReadRouter,
    LocalCacheManager,
} from '@memberjunction/core';
import {
    BaseCanonFingerprintRecorder,
    CanonFingerprintRecording,
    ComputeQueryFingerprintAsync,
    MarkFingerprintRecordedAfterApproval,
    MJQueryEntityExtended,
    MJQueryParameterEntity,
    MJUserViewEntityExtended,
    QueryEngine,
    type CanonFingerprintRecordRequest,
} from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { DescribeStatementFailure, DescribeStatementSuccess, type DescribeStatementResult } from '../describeStatement';
import { TypedQueryParameter } from '../typedQueryParameter';

/**
 * Test subclass exposing protected pipeline methods for testing.
 * Overrides resolveQuery to use injected mock queries instead of
 * requiring full provider Config().
 */
class TestPipelineProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return TestPipelineProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return TestPipelineProvider._defaultPattern; }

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

    // ---- Mock query resolution ----
    private _mockQueries: MJQueryEntityExtended[] = [];
    public setMockQueries(queries: MJQueryEntityExtended[]): void {
        this._mockQueries = queries;
    }

    /** Override to use injected mock queries instead of requiring Config() */
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        if (params.QueryID) {
            return this._mockQueries.find(q => q.ID === params.QueryID);
        }
        if (params.QueryName) {
            return this._mockQueries.find(q =>
                q.Name.toLowerCase() === params.QueryName!.toLowerCase()
            );
        }
        return undefined;
    }

    // ---- Track ExecuteSQL calls ----
    public executeSQLCalls: Array<{ sql: string; params?: unknown[] }> = [];
    public executeSQLResults: Array<Record<string, unknown>[]> = [];
    private executeSQLCallIndex = 0;

    override async ExecuteSQL<T>(sql?: string, params?: unknown[]): Promise<Array<T>> {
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

    // ---- Expose protected methods ----
    public testInternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, contextUser);
    }

    public testInternalRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        return this.InternalRunQueries(params, contextUser);
    }

    public testFindAndValidateQuery(params: RunQueryParams, contextUser?: UserInfo): MJQueryEntityExtended {
        return this.findAndValidateQuery(params, contextUser);
    }

    public testProcessQueryParameters(
        query: MJQueryEntityExtended,
        parameters?: Record<string, string>,
        contextUser?: UserInfo,
    ): { finalSQL: string; appliedParameters: Record<string, string> } {
        return this.processQueryParameters(query, parameters, contextUser);
    }

    public testApplyQueryPagination(
        results: Record<string, unknown>[],
        params: RunQueryParams,
    ): { paginatedResult: Record<string, unknown>[]; totalRowCount: number } {
        return this.applyQueryPagination(results, params);
    }

    public testGetEffectiveBaseView(entityInfo: EntityInfo, params: RunViewParams): string {
        return this.GetEffectiveBaseView(entityInfo, params);
    }

    public testAuditQueryExecution(
        query: MJQueryEntityExtended,
        params: RunQueryParams,
        finalSQL: string,
        rowCount: number,
        totalRowCount: number,
        executionTime: number,
        contextUser?: UserInfo,
    ): void {
        this.auditQueryExecution(query, params, finalSQL, rowCount, totalRowCount, executionTime, contextUser);
    }

    public testRunExternalQueryWithCache(
        query: MJQueryEntityExtended,
        finalSQL: string,
        params: RunQueryParams,
        router: ExternalDataSourceReadRouter,
        contextUser?: UserInfo,
        contextValues?: Record<string, string>,
    ): Promise<RunQueryResult> {
        return this.runExternalQueryWithCache(query, finalSQL, params, router, contextUser, contextValues);
    }

    public testWarnIfExternalQueryFieldsMissing(
        query: MJQueryEntityExtended,
        result: RunQueryResult,
    ): RunQueryResult {
        return this.warnIfExternalQueryFieldsMissing(query, result);
    }

    public testAssertExternalReadAllowedUnderRLS(entityInfo: EntityInfo, user: UserInfo): void {
        this.assertExternalReadAllowedUnderRLS(entityInfo, user);
    }

    public testAssertExternalRunViewParamsSupported(params: RunViewParams, entityName: string): void {
        this.assertExternalRunViewParamsSupported(params, entityName);
    }

    public testMergeExternalViewParams(params: RunViewParams, viewEntity: MJUserViewEntityExtended | null, user: UserInfo): Promise<RunViewParams> {
        return this.mergeExternalViewParams(params, viewEntity, user);
    }
}

// ---- Helpers ----

function makeQueryInfo(overrides: Partial<{
    ID: string;
    Name: string;
    SQL: string;
    Status: string;
    Reusable: boolean;
    CategoryPath: string;
    UsesTemplate: boolean;
    CacheEnabled: boolean;
    AuditQueryRuns: boolean;
}>): MJQueryEntityExtended {
    const status = overrides.Status ?? 'Approved';

    const q: Record<string, unknown> = {
        ID: overrides.ID ?? 'q-1',
        Name: overrides.Name ?? 'Test Query',
        SQL: overrides.SQL ?? 'SELECT 1',
        Status: status,
        Reusable: overrides.Reusable ?? false,
        UsesTemplate: overrides.UsesTemplate ?? false,
        CacheEnabled: overrides.CacheEnabled ?? false,
        AuditQueryRuns: overrides.AuditQueryRuns ?? false,
        UserCanRun: vi.fn().mockReturnValue({ canRun: true, deniedEntities: [] }),
        UserCanRunRenderedSQL: vi.fn().mockReturnValue({ canRun: true, deniedEntities: [] }),
        UserHasRunPermissions: vi.fn().mockReturnValue(true),
        GetPlatformSQL: vi.fn().mockReturnValue(overrides.SQL ?? 'SELECT 1'),
        QueryParameters: [],
    };

    const rawPath = overrides.CategoryPath ?? '/Test/';
    const normalizedPath = rawPath.replace(/^\/|\/$/g, '');
    Object.defineProperty(q, 'CategoryPath', {
        get: () => normalizedPath,
        configurable: true
    });

    Object.defineProperty(q, 'IsApproved', {
        get: () => status === 'Approved',
        configurable: true,
    });

    return q as unknown as MJQueryEntityExtended;
}

function mockQueryEngineQueries(queries: MJQueryEntityExtended[]): void {
    vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
        Queries: queries,
    } as unknown as QueryEngine);
}

const mockUser: UserInfo = {
    ID: 'test-user-id',
    Name: 'Test User',
    Email: 'test@test.com',
    UserRoles: [{ Role: 'Admin' }],
} as unknown as UserInfo;

// ---- Tests ----

describe('GenericDatabaseProvider Query Pipeline', () => {
    let provider: TestPipelineProvider;

    beforeEach(() => {
        provider = new TestPipelineProvider();
        // Mock QueryEngine.Instance to prevent undefined access in pipeline methods
        // (e.g., composition accesses QueryEngine.Instance.Queries)
        mockQueryEngineQueries([]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        provider.resetExecuteSQLState();
    });

    // ================================================================
    // findAndValidateQuery
    // ================================================================
    describe('findAndValidateQuery', () => {
        it('should find query by ID', () => {
            const query = makeQueryInfo({ ID: 'abc-123', Name: 'My Query' });
            provider.setMockQueries([query]);

            const result = provider.testFindAndValidateQuery({ QueryID: 'abc-123' }, mockUser);
            expect(result.ID).toBe('abc-123');
            expect(result.Name).toBe('My Query');
        });

        it('should find query by name', () => {
            const query = makeQueryInfo({ ID: 'abc-123', Name: 'My Query' });
            provider.setMockQueries([query]);

            const result = provider.testFindAndValidateQuery({ QueryName: 'My Query' }, mockUser);
            expect(result.Name).toBe('My Query');
        });

        // The not-found and refused messages are worded identically, so neither confirms the query exists
        // (DISCUSSION Topic 3e item 1).
        it('should throw when query not found by ID', () => {
            provider.setMockQueries([]);

            expect(() => provider.testFindAndValidateQuery({ QueryID: 'nonexistent' }))
                .toThrow("Query 'nonexistent' does not exist or you do not have permission to run it.");
        });

        it('should throw when query not found by name', () => {
            provider.setMockQueries([]);

            expect(() => provider.testFindAndValidateQuery({ QueryName: 'Does Not Exist' }))
                .toThrow("Query 'Does Not Exist' does not exist or you do not have permission to run it.");
        });

        it('should echo the category path and name the caller supplied when not found', () => {
            provider.setMockQueries([]);

            expect(() => provider.testFindAndValidateQuery({
                QueryName: 'Missing',
                CategoryPath: '/Sales/'
            })).toThrow("Query 'Sales/Missing' does not exist or you do not have permission to run it.");
        });

        it('should throw when user lacks permission', () => {
            const query = makeQueryInfo({ ID: 'q-1' });
            query.UserCanRun = vi.fn().mockReturnValue({ canRun: false, deniedEntities: [] });
            provider.setMockQueries([query]);

            expect(() => provider.testFindAndValidateQuery({ QueryID: 'q-1' }, mockUser))
                .toThrow(/does not exist or you do not have permission to run it/);
        });
    });

    // ================================================================
    // applyQueryPagination
    // ================================================================
    describe('applyQueryPagination', () => {
        const testRows = Array.from({ length: 10 }, (_, i) => ({ id: i + 1 }));

        it('should return all rows when no pagination params', () => {
            const { paginatedResult, totalRowCount } = provider.testApplyQueryPagination(
                testRows, {}
            );
            expect(paginatedResult).toHaveLength(10);
            expect(totalRowCount).toBe(10);
        });

        it('should apply MaxRows limit', () => {
            const { paginatedResult, totalRowCount } = provider.testApplyQueryPagination(
                testRows, { MaxRows: 3 }
            );
            expect(paginatedResult).toHaveLength(3);
            expect(paginatedResult[0]).toEqual({ id: 1 });
            expect(totalRowCount).toBe(10);
        });

        it('should apply StartRow offset', () => {
            const { paginatedResult, totalRowCount } = provider.testApplyQueryPagination(
                testRows, { StartRow: 5 }
            );
            expect(paginatedResult).toHaveLength(5);
            expect(paginatedResult[0]).toEqual({ id: 6 });
            expect(totalRowCount).toBe(10);
        });

        it('should apply both StartRow and MaxRows', () => {
            const { paginatedResult, totalRowCount } = provider.testApplyQueryPagination(
                testRows, { StartRow: 2, MaxRows: 3 }
            );
            expect(paginatedResult).toHaveLength(3);
            expect(paginatedResult[0]).toEqual({ id: 3 });
            expect(paginatedResult[2]).toEqual({ id: 5 });
            expect(totalRowCount).toBe(10);
        });

        it('should handle StartRow beyond data length', () => {
            const { paginatedResult, totalRowCount } = provider.testApplyQueryPagination(
                testRows, { StartRow: 100 }
            );
            expect(paginatedResult).toHaveLength(0);
            expect(totalRowCount).toBe(10);
        });

        it('should handle empty results', () => {
            const { paginatedResult, totalRowCount } = provider.testApplyQueryPagination(
                [], { MaxRows: 10 }
            );
            expect(paginatedResult).toHaveLength(0);
            expect(totalRowCount).toBe(0);
        });
    });

    // ================================================================
    // processQueryParameters
    // ================================================================
    describe('processQueryParameters', () => {
        it('should return plain SQL for non-template queries', () => {
            const query = makeQueryInfo({ SQL: 'SELECT * FROM Users', UsesTemplate: false });

            const { finalSQL, appliedParameters } = provider.testProcessQueryParameters(query);
            expect(finalSQL).toBe('SELECT * FROM Users');
            expect(appliedParameters).toEqual({});
        });

        it('should invoke composition resolution for queries with {{query:"..."}} tokens', () => {
            const baseQuery = makeQueryInfo({
                ID: 'base-1',
                Name: 'Active Users',
                CategoryPath: '/Test/',
                SQL: 'SELECT ID FROM Users WHERE Active = 1',
                Reusable: true,
            });

            const composingQuery = makeQueryInfo({
                ID: 'comp-1',
                Name: 'Report',
                SQL: 'SELECT * FROM {{query:"Test/Active Users"}} au',
                UsesTemplate: false
            });
            composingQuery.GetPlatformSQL = vi.fn().mockReturnValue(composingQuery.SQL);

            // Composition resolution uses QueryEngine.Instance.Queries
            mockQueryEngineQueries([baseQuery]);

            const { finalSQL } = provider.testProcessQueryParameters(composingQuery, undefined, mockUser);

            // The composition should resolve the token into a CTE
            expect(finalSQL).toContain('WITH');
            expect(finalSQL).toContain('SELECT ID FROM Users WHERE Active = 1');
            expect(finalSQL).not.toContain('{{query:');
        });

        it('should resolve dependency Nunjucks templates when outer query has UsesTemplate=false', () => {
            // Dependency uses Nunjucks templates
            const depQuery = makeQueryInfo({
                ID: 'dep-1',
                Name: 'Membership Growth By Period',
                CategoryPath: '/Reports/',
                SQL: `SELECT YEAR(m.JoinDate) AS JoinYear, COUNT(*) AS MemberCount
FROM Members m
{% if StartDate %}
WHERE m.JoinDate >= {{ StartDate | sqlString }}
{% endif %}
GROUP BY YEAR(m.JoinDate)
ORDER BY JoinYear`,
                Reusable: true,
                UsesTemplate: true,
            });

            // Outer query does NOT use templates itself, only references the dependency
            const outerQuery = makeQueryInfo({
                ID: 'outer-1',
                Name: 'Growth Report',
                // Arguments are explicit (DISCUSSION §6, 2026-10-27): the outer value reaches the dependency only
                // because the composition passes it. Was an implicit same-name flow.
                SQL: 'WITH mg AS (SELECT * FROM {{query:"Reports/Membership Growth By Period(StartDate=StartDate)"}}) SELECT * FROM mg',
                UsesTemplate: false,
            });
            outerQuery.GetPlatformSQL = vi.fn().mockReturnValue(outerQuery.SQL);

            mockQueryEngineQueries([depQuery]);

            // Pass StartDate parameter — should be resolved in the dependency's Nunjucks templates
            const { finalSQL } = provider.testProcessQueryParameters(
                outerQuery,
                { StartDate: '2024-01-01' },
                mockUser
            );

            // Nunjucks {% if StartDate %} block should be resolved (not raw template syntax)
            expect(finalSQL).not.toContain('{%');
            expect(finalSQL).not.toContain('{{');
            expect(finalSQL).toContain("'2024-01-01'");
            // ORDER BY should be stripped from the CTE body
            expect(finalSQL).toContain('WITH');
            expect(finalSQL).toContain('MemberCount');
            expect(finalSQL).not.toMatch(/ORDER\s+BY/i);
        });

        it('should strip ORDER BY from dependency CTE body', () => {
            const depQuery = makeQueryInfo({
                ID: 'dep-order',
                Name: 'Sorted Members',
                CategoryPath: '/Reports/',
                SQL: `SELECT m.ID, m.Name FROM Members m ORDER BY m.Name ASC`,
                Reusable: true,
            });

            const outerQuery = makeQueryInfo({
                ID: 'outer-order',
                Name: 'Member Count',
                SQL: 'SELECT COUNT(*) AS Total FROM {{query:"Reports/Sorted Members"}}',
                UsesTemplate: false,
            });
            outerQuery.GetPlatformSQL = vi.fn().mockReturnValue(outerQuery.SQL);

            mockQueryEngineQueries([depQuery]);

            const { finalSQL } = provider.testProcessQueryParameters(outerQuery, undefined, mockUser);

            // CTE body must not contain ORDER BY (SQL Server disallows it)
            expect(finalSQL).toContain('WITH');
            // AST sqlify() adds [bracket] quoting — check semantic content
            expect(finalSQL).toMatch(/SELECT\s+\[?m\]?\.?\[?ID\]?,\s*\[?m\]?\.?\[?Name\]?\s+FROM\s+\[?Members\]?/i);
            expect(finalSQL).not.toMatch(/ORDER\s+BY/i);
        });

        it('should preserve ORDER BY in dependency CTE when TOP is present', () => {
            const depQuery = makeQueryInfo({
                ID: 'dep-top',
                Name: 'Top Members',
                CategoryPath: '/Reports/',
                SQL: `SELECT TOP 10 m.ID, m.Name FROM Members m ORDER BY m.Score DESC`,
                Reusable: true,
            });

            const outerQuery = makeQueryInfo({
                ID: 'outer-top',
                Name: 'Top Report',
                SQL: 'SELECT * FROM {{query:"Reports/Top Members"}}',
                UsesTemplate: false,
            });
            outerQuery.GetPlatformSQL = vi.fn().mockReturnValue(outerQuery.SQL);

            mockQueryEngineQueries([depQuery]);

            const { finalSQL } = provider.testProcessQueryParameters(outerQuery, undefined, mockUser);

            // ORDER BY is valid in CTE when TOP is present
            expect(finalSQL).toContain('WITH');
            expect(finalSQL).toMatch(/ORDER\s+BY/i);
            expect(finalSQL).toContain('TOP 10');
        });

        it('should process templates when both outer and dependency use templates', () => {
            const depQuery = makeQueryInfo({
                ID: 'dep-both',
                Name: 'Filtered Members',
                CategoryPath: '/Reports/',
                SQL: `SELECT m.ID, m.Name FROM Members m
{% if Region %}
WHERE m.Region = {{ Region | sqlString }}
{% endif %}`,
                Reusable: true,
                UsesTemplate: true,
            });

            const outerQuery = makeQueryInfo({
                ID: 'outer-both',
                Name: 'Member Summary',
                // Arguments are explicit (DISCUSSION §6, 2026-10-27); was an implicit same-name flow of Region.
                SQL: 'SELECT COUNT(*) AS Total FROM {{query:"Reports/Filtered Members(Region=Region)"}} {% if Limit %}LIMIT {{ Limit }}{% endif %}',
                UsesTemplate: true,
            });
            outerQuery.GetPlatformSQL = vi.fn().mockReturnValue(outerQuery.SQL);

            mockQueryEngineQueries([depQuery]);

            const { finalSQL } = provider.testProcessQueryParameters(
                outerQuery,
                { Region: 'West', Limit: '100' },
                mockUser
            );

            // Both dependency and outer templates should be resolved
            expect(finalSQL).not.toContain('{%');
            expect(finalSQL).not.toContain('{{');
            expect(finalSQL).toContain("'West'");
            expect(finalSQL).toContain('100');
        });

        it('should handle dependency templates with no parameters provided (falsy branch)', () => {
            const depQuery = makeQueryInfo({
                ID: 'dep-2',
                Name: 'All Members',
                CategoryPath: '/Reports/',
                SQL: `SELECT m.ID, m.Name
FROM Members m
{% if Region %}
WHERE m.Region = {{ Region | sqlString }}
{% endif %}`,
                Reusable: true,
                UsesTemplate: true,
            });

            const outerQuery = makeQueryInfo({
                ID: 'outer-2',
                Name: 'Member List',
                SQL: 'SELECT * FROM {{query:"Reports/All Members"}}',
                UsesTemplate: false,
            });
            outerQuery.GetPlatformSQL = vi.fn().mockReturnValue(outerQuery.SQL);

            mockQueryEngineQueries([depQuery]);

            // No parameters provided — {% if Region %} should evaluate to false
            const { finalSQL } = provider.testProcessQueryParameters(outerQuery, undefined, mockUser);

            expect(finalSQL).not.toContain('{%');
            expect(finalSQL).not.toContain('{{ Region }}');
            // The WHERE clause should NOT be present since Region is not provided
            expect(finalSQL).not.toContain('WHERE');
            expect(finalSQL).toContain('SELECT m.ID, m.Name');
        });
        it('should strip comments containing {{query:"..."}} before Nunjucks processes templates', () => {
            // A query with UsesTemplate=true has a {{query:"..."}} example in a SQL comment.
            // Comments are stripped before Nunjucks, so the {{ in the comment never
            // reaches the template evaluator. Template tokens in code resolve normally.
            const queryID = 'comment-strip-1';
            const query = makeQueryInfo({
                ID: queryID,
                Name: 'Tags For Entity Record',
                SQL: `-- Reusable composable query: Returns all active tags for a given entity record.
-- Compose via {{query:"MJ/Tags/Tags For Entity Record"}} and join on RecordID.
-- Parameters: entityName, recordID
SELECT t.ID AS TagID, t.Name AS TagName
FROM vwTaggedItems ti
INNER JOIN vwTags t ON ti.TagID = t.ID
WHERE ti.Entity = {{ entityName | sqlString }}
AND ti.RecordID = {{ recordID | sqlString }}`,
                UsesTemplate: true,
            });

            mockQueryEngineQueries([]);

            const { finalSQL } = provider.testProcessQueryParameters(
                query,
                { entityName: 'Members', recordID: '42' },
                mockUser
            );

            // Template tokens resolved
            expect(finalSQL).toContain("'Members'");
            expect(finalSQL).toContain("'42'");
            expect(finalSQL).not.toContain('{{ entityName');
            expect(finalSQL).not.toContain('{{ recordID');
            // Comments stripped — no comment text in output
            expect(finalSQL).not.toContain('Reusable composable query');
            expect(finalSQL).not.toContain('{{query:');
        });

        it('should strip block comments containing {{ }} before Nunjucks', () => {
            const queryID = 'comment-strip-2';
            const query = makeQueryInfo({
                ID: queryID,
                Name: 'Block Comment Query',
                SQL: `/* This query demonstrates {{query:"Category/Some Query"}} syntax */
SELECT * FROM Users WHERE Name = {{ userName | sqlString }}`,
                UsesTemplate: true,
            });

            mockQueryEngineQueries([]);

            const { finalSQL } = provider.testProcessQueryParameters(
                query,
                { userName: 'Alice' },
                mockUser
            );

            expect(finalSQL).toContain("'Alice'");
            // Block comment stripped entirely
            expect(finalSQL).not.toContain('demonstrates');
            expect(finalSQL).not.toMatch(/\{\{query:/);
        });

        it('should strip comments but preserve template tokens in code', () => {
            const queryID = 'comment-strip-3';
            const query = makeQueryInfo({
                ID: queryID,
                Name: 'Mixed Query',
                SQL: `-- Uses {{someParam}} in a comment
SELECT * FROM Users WHERE Status = {{ status | sqlString }} AND Name = {{ name | sqlString }}`,
                UsesTemplate: true,
            });

            mockQueryEngineQueries([]);

            const { finalSQL } = provider.testProcessQueryParameters(
                query,
                { status: 'Active', name: 'Bob' },
                mockUser
            );

            expect(finalSQL).toContain("'Active'");
            expect(finalSQL).toContain("'Bob'");
            // Comment stripped, not escaped
            expect(finalSQL).not.toContain('Uses {{someParam}}');
            expect(finalSQL).not.toContain('-- Uses');
        });
    });

    // ================================================================
    // InternalRunQuery
    // ================================================================
    describe('InternalRunQuery', () => {
        it('should execute a stored query end-to-end and return results', async () => {
            const query = makeQueryInfo({
                ID: 'q-1',
                Name: 'Simple Query',
                SQL: 'SELECT ID, Name FROM Users'
            });
            provider.setMockQueries([query]);
            provider.executeSQLResults = [[{ ID: '1', Name: 'Alice' }, { ID: '2', Name: 'Bob' }]];

            const result = await provider.testInternalRunQuery({ QueryID: 'q-1' }, mockUser);

            expect(result.Success).toBe(true);
            expect(result.QueryID).toBe('q-1');
            expect(result.QueryName).toBe('Simple Query');
            expect(result.Results).toHaveLength(2);
            expect(result.RowCount).toBe(2);
            expect(result.TotalRowCount).toBe(2);
            expect(result.ExecutionTime).toBeGreaterThanOrEqual(0);
        });

        it('should apply pagination to query results', async () => {
            const query = makeQueryInfo({ ID: 'q-1', Name: 'Paged Query', SQL: 'SELECT 1' });
            provider.setMockQueries([query]);

            // SQL-level paging: first call = data query (paged subset), second call = count query
            const pagedRows = [{ id: 6 }, { id: 7 }, { id: 8 }];
            const countResult = [{ TotalRowCount: 20 }];
            provider.executeSQLResults = [pagedRows, countResult];

            const result = await provider.testInternalRunQuery(
                { QueryID: 'q-1', StartRow: 5, MaxRows: 3 },
                mockUser
            );

            expect(result.Success).toBe(true);
            expect(result.RowCount).toBe(3);
            expect(result.TotalRowCount).toBe(20);
            expect(result.Results[0]).toEqual({ id: 6 });
        });

        it('should return error result when query not found', async () => {
            provider.setMockQueries([]);

            const result = await provider.testInternalRunQuery(
                { QueryID: 'nonexistent' },
                mockUser
            );

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('does not exist');
            expect(result.Results).toHaveLength(0);
        });

        it.each([
            new Error('Connection failed'),
            Object.assign(new Error('Connection failed'), { code: 'POOL_CLOSED' }),
            new Error("Parameter 'Region' is set by the server; a caller value for it is refused"),
        ])('redacts ExecuteSQL failures including errors resembling policy refusals (%#)', async error => {
            const query = makeQueryInfo({ ID: 'q-1', SQL: 'SELECT 1' });
            provider.setMockQueries([query]);

            // Override ExecuteSQL to throw
            vi.spyOn(provider, 'ExecuteSQL').mockRejectedValue(error);

            const result = await provider.testInternalRunQuery({ QueryID: 'q-1' }, mockUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toBe('The query failed. Details are in the server log.');
        });

        it('should produce valid SQL when composition CTEs have comments with apostrophes and paging is applied', async () => {
            // This reproduces the MSTA lapsed-members bug: a composed CTE with SQL
            // comments containing unmatched apostrophes (e.g. "member's") must be
            // handled correctly by the paging engine's CTE splitting.
            const bridgeQuery = makeQueryInfo({
                ID: 'bridge-1',
                Name: 'MSTA NAMS-DESE Member Bridge',
                CategoryPath: '/Golden-Queries/Membership/',
                SQL: `-- Bridge query: maps NAMS member accounts to DESE educator records
-- is in the same district as the member's Institution__c via co_dist_desc.
-- This eliminates false positives from common names (e.g., "Jennifer Smith")
SELECT DISTINCT
    a.Id AS AccountId,
    a.FirstName,
    a.LastName,
    e.edssn,
    e.co_dist_code
FROM nams.vwAccounts a
INNER JOIN dese.vwco_dist_descs d ON d.description = a.Institution__c
INNER JOIN dese.vweducators e
    ON UPPER(e.edfname) = UPPER(a.FirstName)
    AND UPPER(e.edlname) = UPPER(a.LastName)
    AND e.co_dist_code = d.co_dist_code
    AND e.year = {{ TargetYear | sqlString }}
WHERE a.IsPersonAccount = 1`,
                Reusable: true,
                UsesTemplate: true,
            });

            const outerQuery = makeQueryInfo({
                ID: 'outer-1',
                Name: 'Lapsed Members District Movers',
                SQL: `SELECT DISTINCT
    bridge.AccountId,
    bridge.FirstName,
    bridge.LastName,
    {{ PriorYear }} AS Prior_Year,
    {{ TargetYear }} AS New_Year
FROM {{query:"Golden-Queries/Membership/MSTA NAMS-DESE Member Bridge(TargetYear=PriorYear)"}} bridge
ORDER BY bridge.LastName, bridge.FirstName`,
                UsesTemplate: true,
            });
            outerQuery.GetPlatformSQL = vi.fn().mockReturnValue(outerQuery.SQL);

            mockQueryEngineQueries([bridgeQuery]);

            provider.setMockQueries([outerQuery]);

            // Paged execution: first call = data rows, second call = count
            provider.executeSQLResults = [
                [{ AccountId: '1', FirstName: 'Jane', LastName: 'Doe', Prior_Year: 2024, New_Year: 2025 }],
                [{ TotalRowCount: 1 }],
            ];

            const result = await provider.testInternalRunQuery(
                {
                    QueryID: 'outer-1',
                    Parameters: { PriorYear: '2024', TargetYear: '2025' },
                    MaxRows: 100,
                    StartRow: 0,
                },
                mockUser
            );

            expect(result.Success).toBe(true);

            // Verify the data SQL has paging appended directly (no __paged CTE wrapping)
            const dataSql = provider.executeSQLCalls[0]?.sql ?? '';
            expect(dataSql).not.toContain('__paged');
            expect(dataSql).toContain('OFFSET 0 ROWS FETCH NEXT 100 ROWS ONLY');
        });

        it('should handle ad-hoc SQL queries', async () => {
            provider.executeSQLResults = [[{ val: 42 }]];

            const result = await provider.testInternalRunQuery(
                { SQL: 'SELECT 42 AS val' },
                mockUser
            );

            expect(result.Success).toBe(true);
            expect(result.QueryName).toBe('Ad-Hoc Query');
            expect(result.Results).toEqual([{ val: 42 }]);
        });

        it('should reject ad-hoc mutation SQL', async () => {
            const result = await provider.testInternalRunQuery(
                { SQL: 'DELETE FROM Users WHERE 1=1' },
                mockUser
            );

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toBeTruthy();
        });
    });

    // ================================================================
    // InternalRunQueries (batch)
    // ================================================================
    describe('InternalRunQueries', () => {
        it('should execute multiple queries in parallel', async () => {
            const query1 = makeQueryInfo({ ID: 'q-1', Name: 'Query 1', SQL: 'SELECT 1' });
            const query2 = makeQueryInfo({ ID: 'q-2', Name: 'Query 2', SQL: 'SELECT 2' });
            provider.setMockQueries([query1, query2]);

            // Both execute in parallel — provide 2 result sets
            provider.executeSQLResults = [[{ val: 1 }], [{ val: 2 }]];

            const results = await provider.testInternalRunQueries(
                [{ QueryID: 'q-1' }, { QueryID: 'q-2' }],
                mockUser
            );

            expect(results).toHaveLength(2);
            expect(results[0].Success).toBe(true);
            expect(results[1].Success).toBe(true);
        });

        it('should handle mixed success and failure', async () => {
            const query1 = makeQueryInfo({ ID: 'q-1', SQL: 'SELECT 1' });
            provider.setMockQueries([query1]);

            provider.executeSQLResults = [[{ val: 1 }]];

            const results = await provider.testInternalRunQueries(
                [{ QueryID: 'q-1' }, { QueryID: 'nonexistent' }],
                mockUser
            );

            expect(results).toHaveLength(2);
            expect(results[0].Success).toBe(true);
            expect(results[1].Success).toBe(false);
            expect(results[1].ErrorMessage).toContain('does not exist');
        });
    });

    // ================================================================
    // auditQueryExecution
    // ================================================================
    describe('auditQueryExecution', () => {
        it('should not audit when AuditQueryRuns is false and ForceAuditLog is not set', () => {
            const query = makeQueryInfo({ AuditQueryRuns: false });
            const createAuditSpy = vi.spyOn(provider, 'CreateAuditLogRecord' as keyof TestPipelineProvider);

            provider.testAuditQueryExecution(query, {}, 'SELECT 1', 10, 10, 50, mockUser);

            expect(createAuditSpy).not.toHaveBeenCalled();
        });

        it('should audit when AuditQueryRuns is true', () => {
            const query = makeQueryInfo({ AuditQueryRuns: true });
            const createAuditSpy = vi.spyOn(provider, 'CreateAuditLogRecord' as keyof TestPipelineProvider)
                .mockResolvedValue(undefined);

            provider.testAuditQueryExecution(query, {}, 'SELECT 1', 10, 10, 50, mockUser);

            expect(createAuditSpy).toHaveBeenCalled();
        });

        it('should audit when ForceAuditLog is set', () => {
            const query = makeQueryInfo({ AuditQueryRuns: false });
            const createAuditSpy = vi.spyOn(provider, 'CreateAuditLogRecord' as keyof TestPipelineProvider)
                .mockResolvedValue(undefined);

            provider.testAuditQueryExecution(
                query,
                { ForceAuditLog: true },
                'SELECT 1', 10, 10, 50, mockUser
            );

            expect(createAuditSpy).toHaveBeenCalled();
        });
    });

    // ================================================================
    // warnIfExternalQueryFieldsMissing (external data source queries)
    // Drift detection is intentionally NON-FATAL per the EDS plan: warn, return rows.
    // ================================================================
    describe('warnIfExternalQueryFieldsMissing', () => {
        const makeExternalQuery = (name: string, fieldNames: string[]): MJQueryEntityExtended =>
            ({ Name: name, QueryFields: fieldNames.map(n => ({ Name: n })) } as unknown as MJQueryEntityExtended);

        const makeResult = (rows: Record<string, unknown>[]): RunQueryResult => ({
            Success: true,
            QueryID: 'q-ext',
            QueryName: 'Ext',
            Results: rows,
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
        });

        it('passes through when all declared fields are present', () => {
            const out = provider.testWarnIfExternalQueryFieldsMissing(
                makeExternalQuery('Sales', ['Region', 'Amount']),
                makeResult([{ Region: 'East', Amount: 100 }]),
            );
            expect(out.Success).toBe(true);
            expect(out.Results).toHaveLength(1);
        });

        it('matches declared fields case-insensitively (e.g. Snowflake uppercased columns)', () => {
            const out = provider.testWarnIfExternalQueryFieldsMissing(
                makeExternalQuery('Sales', ['Region', 'Amount']),
                makeResult([{ REGION: 'East', AMOUNT: 100 }]),
            );
            expect(out.Success).toBe(true);
        });

        it('allows extra columns beyond the declared set', () => {
            const out = provider.testWarnIfExternalQueryFieldsMissing(
                makeExternalQuery('Sales', ['Region']),
                makeResult([{ Region: 'East', Amount: 100, Extra: 'x' }]),
            );
            expect(out.Success).toBe(true);
        });

        it('is non-fatal when declared fields are missing — warns but returns the rows unchanged', () => {
            // Per the EDS plan, schema drift is logged as a warning, not failed. Rows pass through.
            const rows = [{ Region: 'East', Amount: 100 }];
            const out = provider.testWarnIfExternalQueryFieldsMissing(
                makeExternalQuery('Sales', ['Region', 'Amount', 'Margin']),
                makeResult(rows),
            );
            expect(out.Success).toBe(true);
            expect(out.Results).toEqual(rows);
            expect(out.RowCount).toBe(1);
            expect(out.ErrorMessage).toBe('');
        });

        it('no-ops when the query declares no fields', () => {
            const out = provider.testWarnIfExternalQueryFieldsMissing(
                makeExternalQuery('Sales', []),
                makeResult([{ Anything: 1 }]),
            );
            expect(out.Success).toBe(true);
        });

        it('no-ops when the result has no rows (columns cannot be inspected)', () => {
            const out = provider.testWarnIfExternalQueryFieldsMissing(
                makeExternalQuery('Sales', ['Region']),
                makeResult([]),
            );
            expect(out.Success).toBe(true);
        });

        it('passes an already-failed result through unchanged', () => {
            const failed: RunQueryResult = { ...makeResult([]), Success: false, ErrorMessage: 'driver exploded' };
            const out = provider.testWarnIfExternalQueryFieldsMissing(makeExternalQuery('Sales', ['Region']), failed);
            expect(out.Success).toBe(false);
            expect(out.ErrorMessage).toBe('driver exploded');
        });
    });

    // ================================================================
    // External read security guards: RLS refusal + Load PK filter escaping
    // ================================================================
    describe('assertExternalReadAllowedUnderRLS', () => {
        const entityWithRLS = (clause: string): EntityInfo =>
            ({ Name: 'Sales', GetEffectiveRowFilterWhereClause: () => clause } as unknown as EntityInfo);

        it('throws when RLS applies to the user (non-empty clause) — refuses, never silently bypasses', () => {
            expect(() => provider.testAssertExternalReadAllowedUnderRLS(entityWithRLS("UserID = 'u-1'"), mockUser))
                .toThrow(/Row-Level Security/);
        });

        it('does not throw when there is no RLS clause (empty) — e.g. no RLS configured, or exempt user', () => {
            expect(() => provider.testAssertExternalReadAllowedUnderRLS(entityWithRLS(''), mockUser)).not.toThrow();
        });
    });

    describe('assertExternalRunViewParamsSupported', () => {
        it('throws on AfterKey (keyset pagination) — prevents the silent same-page-forever loop', () => {
            expect(() => provider.testAssertExternalRunViewParamsSupported(
                { EntityName: 'Sales', AfterKey: { KeyValuePairs: [{ FieldName: 'ID', Value: '1' }] } } as unknown as RunViewParams,
                'Sales',
            )).toThrow(/Keyset pagination \(AfterKey\) is not supported/);
        });

        it('throws on Aggregates', () => {
            expect(() => provider.testAssertExternalRunViewParamsSupported(
                { EntityName: 'Sales', Aggregates: [{ Expression: 'COUNT(*)' }] } as unknown as RunViewParams,
                'Sales',
            )).toThrow(/Aggregates are not supported/);
        });

        it('throws on a non-empty UserSearchString', () => {
            expect(() => provider.testAssertExternalRunViewParamsSupported(
                { EntityName: 'Sales', UserSearchString: 'acme' } as RunViewParams,
                'Sales',
            )).toThrow(/UserSearchString is not supported/);
        });

        it('throws on an ExtraFilter containing forbidden SQL keywords', () => {
            expect(() => provider.testAssertExternalRunViewParamsSupported(
                { EntityName: 'Sales', ExtraFilter: "Region='NW'; DROP TABLE Sales" } as RunViewParams,
                'Sales',
            )).toThrow(/Invalid ExtraFilter clause/);
        });

        it('throws on an OrderBy containing forbidden SQL keywords', () => {
            expect(() => provider.testAssertExternalRunViewParamsSupported(
                { EntityName: 'Sales', OrderBy: 'Amount; DELETE FROM Sales' } as RunViewParams,
                'Sales',
            )).toThrow(/Invalid OrderBy clause/);
        });

        it('does not throw for supported params (filter/order/page/fields) or empty search', () => {
            expect(() => provider.testAssertExternalRunViewParamsSupported(
                { EntityName: 'Sales', ExtraFilter: "Region='NW'", OrderBy: 'Amount DESC', MaxRows: 50, StartRow: 100, Fields: ['ID'], UserSearchString: '  ' } as RunViewParams,
                'Sales',
            )).not.toThrow();
        });
    });

    describe('mergeExternalViewParams', () => {
        const user = { ID: 'u1' } as UserInfo;
        const view = (overrides: Partial<{ WhereClause: string; OrderByClause: string }>) =>
            ({ WhereClause: '', OrderByClause: '', ...overrides } as unknown as MJUserViewEntityExtended);

        it('returns params unchanged when there is no saved view', async () => {
            const params = { EntityName: 'Sales', ExtraFilter: "Region='NW'" } as RunViewParams;
            const merged = await provider.testMergeExternalViewParams(params, null, user);
            expect(merged).toBe(params);
        });

        it("ANDs the view's WhereClause with the caller's ExtraFilter", async () => {
            const params = { EntityName: 'Sales', ExtraFilter: "Region='NW'" } as RunViewParams;
            const merged = await provider.testMergeExternalViewParams(params, view({ WhereClause: "Status='Active'" }), user);
            expect(merged.ExtraFilter).toBe("(Region='NW') AND (Status='Active')");
        });

        it("uses the view's WhereClause alone when the caller supplied no ExtraFilter", async () => {
            const merged = await provider.testMergeExternalViewParams({ EntityName: 'Sales' } as RunViewParams, view({ WhereClause: "Status='Active'" }), user);
            expect(merged.ExtraFilter).toBe("Status='Active'");
        });

        it("applies the view's OrderByClause only when the caller supplied no OrderBy", async () => {
            const withCaller = await provider.testMergeExternalViewParams({ EntityName: 'Sales', OrderBy: 'Amount DESC' } as RunViewParams, view({ OrderByClause: 'Name ASC' }), user);
            expect(withCaller.OrderBy).toBe('Amount DESC');
            const noCaller = await provider.testMergeExternalViewParams({ EntityName: 'Sales' } as RunViewParams, view({ OrderByClause: 'Name ASC' }), user);
            expect(noCaller.OrderBy).toBe('Name ASC');
        });

        it("rejects a view WhereClause containing forbidden SQL keywords (validated post-merge)", async () => {
            await expect(provider.testMergeExternalViewParams(
                { EntityName: 'Sales' } as RunViewParams, view({ WhereClause: "Status='X'; DROP TABLE Sales" }), user,
            )).rejects.toThrow(/Invalid effective filter/);
        });

        it("rejects a view OrderByClause containing forbidden SQL keywords", async () => {
            await expect(provider.testMergeExternalViewParams(
                { EntityName: 'Sales' } as RunViewParams, view({ OrderByClause: 'Name; DELETE FROM Sales' }), user,
            )).rejects.toThrow(/Invalid effective OrderBy/);
        });
    });

    describe('provider read-only enforcement for external entities', () => {
        // Provider-layer backstop: Save/Delete must refuse an external-data-source entity even when
        // its generated class is NOT ReadOnlyExternalBaseEntity (e.g. an explicit custom subclass).
        const user = { ID: 'u1' } as UserInfo;
        const extEntity = {
            EntityInfo: { ExternalDataSourceID: 'ds-1', Name: 'Ext Sales' },
            RegisterTransactionPreprocessing: () => { /* no-op for the refusal path */ },
        } as unknown as BaseEntity;

        // Save (provider layer) rethrows; Delete returns false (MJ's Delete-is-boolean convention) —
        // each matches the existing AllowCreate/AllowDelete checks right beside the new guards.
        it('Save() refuses an external-data-source entity (throws read-only)', async () => {
            await expect(provider.Save(extEntity, user, undefined as unknown as EntitySaveOptions)).rejects.toThrow(/read-only/);
        });

        it('Delete() refuses an external-data-source entity (returns false)', async () => {
            await expect(provider.Delete(extEntity, undefined as unknown as EntityDeleteOptions, user)).resolves.toBe(false);
        });
    });
});

describe('GenericDatabaseProvider — DataSource (Live vs Materialized) read routing', () => {
    const provider = new TestPipelineProvider();
    // GetEffectiveBaseView only reads BaseView + CodeName off the entity.
    const entity = { BaseView: 'vwDemoCustomers', CodeName: 'DemoCustomers', SchemaName: '__mj' } as unknown as EntityInfo;

    it('defaults to the live base view when DataSource is omitted', () => {
        expect(provider.testGetEffectiveBaseView(entity, {} as RunViewParams)).toBe('vwDemoCustomers');
    });

    it("defaults to the live base view when DataSource is 'Live'", () => {
        expect(provider.testGetEffectiveBaseView(entity, { DataSource: 'Live' } as RunViewParams)).toBe('vwDemoCustomers');
    });

    it("routes to the materialized wrapper view (materialized_vw<CodeName>) when DataSource is 'Materialized'", () => {
        expect(provider.testGetEffectiveBaseView(entity, { DataSource: 'Materialized' } as RunViewParams)).toBe('materialized_vwDemoCustomers');
    });
});

/**
 * Plan-level tests for `tryBuildMaterializedQueryPlan` — the phase-2 read-redirect orchestration that the pure
 * `buildMaterializedReadQuery`/`queryHasTopLevelOrderBy` static tests do NOT cover. Subclasses the complete
 * TestPipelineProvider stub and adds two seams: a settable PlatformKey and a canned materialization row served
 * to BOTH reads the method performs via `new RunView(this).RunView(...)` — the "MJ: Materialized Result Queries"
 * join lookup (query→MR link) and the "MJ: Materialized Results" status row.
 * Locks: FIX #2 (ordering guard reads GetPlatformSQL, not base query.SQL), FIX #4 (bidirectional coverage), the
 * paramTypes → coercion threading, and the Active status gate.
 */
class TestMatPlanProvider extends TestPipelineProvider {
    private _pk: 'sqlserver' | 'postgresql' = 'sqlserver';
    public override get PlatformKey() { return this._pk; }
    public setPlatform(pk: 'sqlserver' | 'postgresql') { this._pk = pk; }

    private _matRow: Record<string, unknown> | null = null;
    public setMatRow(row: Record<string, unknown> | null) { this._matRow = row; }

    /**
     * Intercept the two reads `tryBuildMaterializedQueryPlan` performs (both proxy here via `new RunView(this)`):
     *   1) 'MJ: Materialized Result Queries' — the query<->MR join lookup (by QueryID). A row exists iff the query
     *      has a materialization; we key its presence off `_matRow` so setMatRow(null) models "not materialized".
     *   2) 'MJ: Materialized Results'        — the materialization status row (canned via setMatRow).
     */
    public override async RunView<T = unknown>(params: RunViewParams, _contextUser?: UserInfo): Promise<RunViewResult<T>> {
        if (params.EntityName === 'MJ: Materialized Result Queries') {
            const Results = (this._matRow ? [{ MaterializedResultID: 'm1' }] : []) as T[];
            return { Success: true, Results, RowCount: Results.length, TotalRowCount: Results.length, ErrorMessage: '' } as unknown as RunViewResult<T>;
        }
        if (params.EntityName === 'MJ: Materialized Results') {
            const Results = (this._matRow ? [this._matRow] : []) as T[];
            return { Success: true, Results, RowCount: Results.length, TotalRowCount: Results.length, ErrorMessage: '' } as unknown as RunViewResult<T>;
        }
        return { Success: false, Results: [] as T[], RowCount: 0, TotalRowCount: 0, ErrorMessage: 'unexpected entity' } as unknown as RunViewResult<T>;
    }

    /** The snapshot's column types, as `DescribeStatement` reports them for `SELECT * FROM <snapshot view>`. */
    public columnTypes: Record<string, string> | null = { ID: 'uniqueidentifier', X: 'varchar(50)', Amount: 'decimal(18,2)', ChapterID: 'int' };
    public readonly Described: string[] = [];
    public override async DescribeStatement(sql: string): Promise<DescribeStatementResult> {
        this.Described.push(sql);
        if (!this.columnTypes) return DescribeStatementFailure('Invalid object name');
        return DescribeStatementSuccess(Object.entries(this.columnTypes).map(([Name, SQLFullType], i) => ({
            Name, Ordinal: i + 1, SQLBaseType: SQLFullType.replace(/\(.*$/, ''), SQLFullType, IsNullable: true, IsComputed: false, Source: null,
        })));
    }

    public plan(query: MJQueryEntityExtended, params: RunQueryParams, user?: UserInfo, contextValues?: Record<string, string>, renderedSQL?: string) {
        return this.tryBuildMaterializedQueryPlan(query, params, user, contextValues, renderedSQL);
    }
}

const matQuery = (over: Record<string, unknown>): MJQueryEntityExtended => ({
    ID: 'q1', Name: 'Q', ExternalDataSourceID: null, MaterializedResultID: 'm1',
    SQL: 'SELECT ID FROM __mj.t', GetPlatformSQL: () => 'SELECT ID FROM __mj.t',
    QueryParameters: [], QueryFields: [{ Name: 'ID' }],
    ...over,
} as unknown as MJQueryEntityExtended);

const activeSpec = (spec: unknown) => ({ Status: 'Active', ParamMode: 'RowFilterBroad', ReadFilterSpec: JSON.stringify(spec), SchemaName: '__mj', ViewName: 'materialized_vwT' });

describe('GenericDatabaseProvider.tryBuildMaterializedQueryPlan (plan-level)', () => {
    const matParams = (Parameters: Record<string, unknown> = {}): RunQueryParams => ({ DataSource: 'Materialized', Parameters } as unknown as RunQueryParams);

    it('FIX #2 (guard present): a platform-variant ORDER BY forces live even with an otherwise-valid Active materialization', async () => {
        // Active row + matching param, so WITHOUT the ordering guard this would build a valid plan (non-null). The
        // null therefore attributes ONLY to the guard — catches full removal of the ordering check.
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const q = matQuery({ SQL: 'SELECT ID, X FROM __mj.t', GetPlatformSQL: () => 'SELECT ID, X FROM __mj.t ORDER BY x', QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }))).toBeNull();
    });

    it('FIX #2 (proof it is NOT reading base query.SQL): base SQL HAS ORDER BY but the platform variant does not → returns a plan', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const q = matQuery({ SQL: 'SELECT ID, X FROM __mj.t ORDER BY x', GetPlatformSQL: () => 'SELECT ID, X FROM __mj.t', QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }))).not.toBeNull();
    });

    it('a template query: the ordering check reads the rendered statement, not the template text', async () => {
        // The template text does not read completely as SQL (`{{ … }}`), so checked as written every template
        // query would count as ordered and never be served from its snapshot.
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const template = 'SELECT ID, X FROM __mj.t WHERE X = {{ x | sqlString }}';
        const q = matQuery({ SQL: template, GetPlatformSQL: () => template, UsesTemplate: true, QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }), undefined, {})).toBeNull();
        expect(await p.plan(q, matParams({ x: 'a' }), undefined, {}, "SELECT ID, X FROM __mj.t WHERE X = 'a'")).not.toBeNull();
        expect(await p.plan(q, matParams({ x: 'a' }), undefined, {}, "SELECT ID, X FROM __mj.t WHERE X = 'a' ORDER BY X")).toBeNull();
    });

    it('FIX #4: refuses (→ live) when the spec carries a param the query no longer has (over-filter guard)', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'ghost', kind: 'scalar' }]));
        // Supply a VALUE for the phantom spec param so buildMaterializedReadQuery would happily build a plan —
        // making the null attributable ONLY to the over-filter guard, not to a missing-value refusal.
        const q = matQuery({ QueryParameters: [] }); // spec references 'ghost', query declares no params
        expect(await p.plan(q, matParams({ ghost: 'x' }))).toBeNull();
    });

    it('FIX #4: refuses (→ live) when a query param is absent from the spec (under-filter guard)', async () => {
        // spec only covers 'x', but the query also declares 'extra' — materializing would filter on X only while
        // live filters on both, silently under-filtering. The guard must refuse.
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }, { Name: 'extra', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a', extra: 'b' }))).toBeNull();
    });

    it('FIX #4 control: query params exactly match the spec → returns a plan', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }))).not.toBeNull();
    });

    it('paramTypes from QueryParameters reach coercion: a number param binds as a JS number, not the raw string', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'Amount', operator: '=', paramName: 'amt', kind: 'scalar' }]));
        const q = matQuery({ QueryParameters: [{ Name: 'amt', Type: 'number' }], QueryFields: [{ Name: 'ID' }, { Name: 'Amount' }] });
        const r = await p.plan(q, matParams({ amt: '42' }));
        expect(r).not.toBeNull();
        expect(r!.parameters).toEqual([new TypedQueryParameter('mj_p0', 'decimal(18,2)', 42)]);
    });

    it('binds each value as a named parameter of the snapshot column\'s own type (varchar stays varchar)', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow({ ...activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]), LastRefreshedAt: 'named-typed' });
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        const r = await p.plan(q, matParams({ x: 'a' }));
        expect(r!.sql).toBe('SELECT [ID], [X] FROM [__mj].[materialized_vwT] WHERE [X] = @mj_p0 ORDER BY [__mj_MaterializedRowID]');
        expect(r!.parameters).toEqual([new TypedQueryParameter('mj_p0', 'varchar(50)', 'a')]);
        expect(p.Described).toEqual(['SELECT * FROM [__mj].[materialized_vwT]']);
    });

    it('casts each value to the snapshot column\'s type on PostgreSQL', async () => {
        const p = new TestMatPlanProvider();
        p.setPlatform('postgresql');
        p.columnTypes = { ID: 'uuid', X: 'character varying(50)' };
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        const r = await p.plan(q, matParams({ x: 'a' }));
        expect(r!.sql).toContain('WHERE "X" = $1::character varying(50)');
        expect(r!.parameters).toEqual([new TypedQueryParameter('$1', 'character varying(50)', 'a')]);
    });

    it('reads the snapshot\'s column types once per refresh, and again after the snapshot is refreshed', async () => {
        const p = new TestMatPlanProvider();
        const row = { ...activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]), LastRefreshedAt: '2026-10-27T01:00:00.000Z' };
        p.setMatRow(row);
        const q = matQuery({ ID: 'q-types-once', QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        await p.plan(q, matParams({ x: 'a' }));
        await p.plan(q, matParams({ x: 'b' }));
        expect(p.Described).toHaveLength(1);
        p.setMatRow({ ...row, LastRefreshedAt: '2026-10-27T02:00:00.000Z' });
        await p.plan(q, matParams({ x: 'c' }));
        expect(p.Described).toHaveLength(2);
    });

    it('serves live when the snapshot\'s column types cannot be read, or a filtered column has no type', async () => {
        const p = new TestMatPlanProvider();
        p.columnTypes = null;
        p.setMatRow({ ...activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]), LastRefreshedAt: 'never-described' });
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }))).toBeNull();
        p.columnTypes = { ID: 'int' };
        p.setMatRow({ ...activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]), LastRefreshedAt: 'no-x-column' });
        expect(await p.plan(q, matParams({ x: 'a' }))).toBeNull();
    });

    it('serves live when a value cannot be held by the column\'s type', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow({ ...activeSpec([{ column: 'ChapterID', operator: '=', paramName: 'c', kind: 'scalar' }]), LastRefreshedAt: 'int-column' });
        const q = matQuery({ QueryParameters: [{ Name: 'c', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'ChapterID' }] });
        expect(await p.plan(q, matParams({ c: 'not a number' }))).toBeNull();
    });

    it('a run whose template read Context is served live: the shared snapshot was not built for this user or day', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]));
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }), undefined, {})).not.toBeNull();
        expect(await p.plan(q, matParams({ x: 'a' }), undefined, { UserID: 'u-1' })).toBeNull();
    });

    it('status gate: a non-Active (DriftHold) materialization → null (serve live)', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow({ ...activeSpec([{ column: 'X', operator: '=', paramName: 'x', kind: 'scalar' }]), Status: 'DriftHold' });
        const q = matQuery({ QueryParameters: [{ Name: 'x', Type: 'string' }], QueryFields: [{ Name: 'ID' }, { Name: 'X' }] });
        expect(await p.plan(q, matParams({ x: 'a' }))).toBeNull();
    });
});

// ════════════════════════════════════════════════════════════════════
// #4789 A17 — server-set parameters, the Context object, and approvals
// ════════════════════════════════════════════════════════════════════

/** A parameter row as the QueryEngine holds it. */
function paramRow(over: Record<string, unknown>): MJQueryParameterEntity {
    return { Name: 'p', Type: 'string', IsRequired: false, ValidationFilters: null, IsServerSet: false, ...over } as unknown as MJQueryParameterEntity;
}

const CHAPTER_ID = paramRow({ Name: 'ChapterID', Type: 'number', IsRequired: true, IsServerSet: true });

/** A templated saved query; its SQL is what GetPlatformSQL returns, so a test can edit it. */
function templatedQuery(over: Parameters<typeof makeQueryInfo>[0], params: MJQueryParameterEntity[]): MJQueryEntityExtended {
    const q = makeQueryInfo({ UsesTemplate: true, ...over }) as unknown as Record<string, unknown>;
    q.QueryParameters = params;
    q.ExternalDataSourceID = null;
    q.GetPlatformSQL = vi.fn(() => q.SQL);
    return q as unknown as MJQueryEntityExtended;
}

/** The QueryEngine as the approval and composition code read it. */
function mockEngine(queries: MJQueryEntityExtended[]): void {
    vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
        Queries: queries,
        QuerySQLs: [],
        Dependencies: [],
        GetQueryParameters: (id: string) => queries.find(q => q.ID === id)?.QueryParameters ?? [],
    } as unknown as QueryEngine);
}

describe('GenericDatabaseProvider — server-set parameters and Context (#4789 A17)', () => {
    let provider: TestPipelineProvider;
    const CHAPTER_SQL = 'SELECT * FROM Members WHERE ChapterID = {{ ChapterID | sqlNumber }}';

    beforeEach(() => {
        provider = new TestPipelineProvider();
        const query = templatedQuery({ ID: 'q-chapter', Name: 'Chapter Members', SQL: CHAPTER_SQL }, [CHAPTER_ID]);
        provider.setMockQueries([query]);
        mockEngine([query]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('refuses a caller value for a server-set parameter, naming it, and runs nothing', async () => {
        const result = await provider.testInternalRunQuery({ QueryID: 'q-chapter', Parameters: { ChapterID: 7 }, ServerParameters: { ChapterID: 3 } }, mockUser);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("Parameter 'ChapterID' is set by the server; a caller value for it is refused");
        expect(provider.executeSQLCalls).toHaveLength(0);
    });

    it('applies the value server code sets, and does not hand it back as an applied parameter', async () => {
        const result = await provider.testInternalRunQuery({ QueryID: 'q-chapter', ServerParameters: { ChapterID: 3 } }, mockUser);
        expect(result.Success).toBe(true);
        expect(provider.executeSQLCalls[0].sql).toBe('SELECT TOP 10001 * FROM Members WHERE ChapterID = 3');
        expect(result.AppliedParameters).toEqual({});
    });

    it('refuses a run with no server value for a required server-set parameter', async () => {
        const result = await provider.testInternalRunQuery({ QueryID: 'q-chapter' }, mockUser);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("Required parameter 'ChapterID' is set by the server, and no server value was given");
    });

    it("renders Context from the context user and the run's time zone, and refuses a caller's Context", async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-14T23:30:00.000Z'));
        const query = templatedQuery({ ID: 'q-mine', Name: 'Mine', SQL: "SELECT * FROM T WHERE OwnerID = {{ Context.UserID | sqlString }} AND Day = {{ Context.Today | sqlString }}" }, []);
        provider.setMockQueries([query]);

        const tokyo = await provider.testInternalRunQuery({ QueryID: 'q-mine', TimeZone: 'Asia/Tokyo' }, mockUser);
        expect(tokyo.RenderedSQL).toBe("SELECT * FROM T WHERE OwnerID = 'test-user-id' AND Day = '2026-10-15'");
        const utc = await provider.testInternalRunQuery({ QueryID: 'q-mine' }, mockUser);
        expect(utc.RenderedSQL).toContain("Day = '2026-10-14'");

        const forged = await provider.testInternalRunQuery({ QueryID: 'q-mine', Parameters: { Context: { UserID: 'someone-else' } } }, mockUser);
        expect(forged.Success).toBe(false);
        expect(forged.ErrorMessage).toContain("Parameter 'Context' is reserved");
    });

    it('runs a query with neither exactly as before', async () => {
        const plain = templatedQuery({ ID: 'q-plain', Name: 'Plain', SQL: "SELECT * FROM T WHERE Region = {{ Region | sqlString }}" }, [paramRow({ Name: 'Region', IsRequired: true })]);
        provider.setMockQueries([plain]);
        const result = await provider.testInternalRunQuery({ QueryID: 'q-plain', Parameters: { Region: 'West' } }, mockUser);
        expect(result.Success).toBe(true);
        expect(result.RenderedSQL).toBe("SELECT * FROM T WHERE Region = 'West'");
        expect(result.AppliedParameters).toEqual({ Region: 'West' });
    });

    it("refuses a caller value that reaches a composed query's server-set parameter, and takes the server's", async () => {
        const dep = templatedQuery({ ID: 'q-dep', Name: 'Chapter Members', CategoryPath: '/Reports/', SQL: CHAPTER_SQL, Reusable: true }, [CHAPTER_ID]);
        const outer = templatedQuery({ ID: 'q-outer', Name: 'Outer', SQL: 'SELECT COUNT(*) AS N FROM {{query:"Reports/Chapter Members"}} m', UsesTemplate: false }, []);
        provider.setMockQueries([outer]);
        mockEngine([dep, outer]);

        const forged = await provider.testInternalRunQuery({ QueryID: 'q-outer', Parameters: { ChapterID: 7 } }, mockUser);
        expect(forged.Success).toBe(false);
        expect(forged.ErrorMessage).toContain("Parameter 'ChapterID' is set by the server");

        const server = await provider.testInternalRunQuery({ QueryID: 'q-outer', ServerParameters: { ChapterID: 3 } }, mockUser);
        expect(server.Success).toBe(true);
        expect(server.RenderedSQL).toContain('WHERE ChapterID = 3');
    });

    it('binds server-set values in a materialized read, so the row filter cannot be skipped', async () => {
        const p = new TestMatPlanProvider();
        p.setMatRow(activeSpec([{ column: 'ChapterID', operator: '=', paramName: 'ChapterID', kind: 'scalar' }]));
        const q = matQuery({ QueryParameters: [{ Name: 'ChapterID', Type: 'number' }], QueryFields: [{ Name: 'ID' }, { Name: 'ChapterID' }] });
        const plan = await p.plan(q, { DataSource: 'Materialized', Parameters: {}, ServerParameters: { ChapterID: 3 } } as RunQueryParams);
        expect(plan!.parameters).toEqual([new TypedQueryParameter('mj_p0', 'int', 3)]);
    });
});

describe('GenericDatabaseProvider — RequireApproved (#4789 A17)', () => {
    const D1 = 'SELECT * FROM Members WHERE ChapterID = {{ ChapterID | sqlNumber }}';
    const D2 = 'SELECT * FROM Members WHERE ChapterID = {{ ChapterID | sqlNumber }} OR 1 = 1';
    let provider: TestPipelineProvider;
    let query: MJQueryEntityExtended & { SQL: string; ApprovedFingerprint: string | null };

    beforeEach(async () => {
        provider = new TestPipelineProvider();
        query = templatedQuery({ ID: 'q-approved', Name: 'Chapter Members', SQL: D1 }, [CHAPTER_ID]) as typeof query;
        query.ApprovedFingerprint = await ComputeQueryFingerprintAsync({ SQL: D1, UsesTemplate: true, ExternalDataSourceID: null }, { SQLs: [], Parameters: [CHAPTER_ID] });
        provider.setMockQueries([query]);
        mockEngine([query]);
    });

    afterEach(() => vi.restoreAllMocks());

    const run = (requireApproved: boolean) =>
        provider.testInternalRunQuery({ QueryID: 'q-approved', ServerParameters: { ChapterID: 3 }, RequireApproved: requireApproved }, mockUser);

    it('approve D1 → runs; edit to D2 → refused; restore D1 exactly → runs again', async () => {
        expect((await run(true)).Success).toBe(true);

        query.SQL = D2;
        const refused = await run(true);
        expect(refused.Success).toBe(false);
        expect(refused.ErrorMessage).toContain("Query 'Chapter Members' (ID: q-approved) is not approved in its current form");
        expect((await run(false)).Success).toBe(true); // without the flag: today's warning only

        query.SQL = D1;
        expect((await run(true)).Success).toBe(true);
    });

    /** The stored approval the run gate re-reads after recording a missing fingerprint. */
    const storedApprovalRead = (row: { Status: string; ApprovedFingerprint: string | null } | null) =>
        vi.spyOn(provider, 'RunView').mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Queries' && row) {
                return { Success: true, Results: [row], ErrorMessage: '', UserNotification: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 0 };
            }
            return { Success: false, Results: [], ErrorMessage: 'connection lost', UserNotification: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0 };
        });

    it('refuses an approval that predates fingerprints, and a status that is not Approved', async () => {
        query.ApprovedFingerprint = null;
        storedApprovalRead({ Status: 'Approved', ApprovedFingerprint: null }); // nothing recorded it
        expect((await run(true)).ErrorMessage).toContain('approved before approvals were fingerprinted');
        (query as unknown as { Status: string }).Status = 'Pending';
        expect((await run(true)).ErrorMessage).toContain("its status is 'Pending'");
    });

    it('refuses with its own reason when the stored approval cannot be re-read after recording (Finding 70, non-blocking)', async () => {
        query.ApprovedFingerprint = null;
        storedApprovalRead(null);
        const refused = await run(true);
        expect(refused.Success).toBe(false);
        expect(refused.ErrorMessage).toContain("The approval of query 'Chapter Members' (ID: q-approved) cannot be verified");
        expect(refused.ErrorMessage).not.toContain('connection lost');
        expect(refused.ErrorMessage).not.toContain('definition changed');
    });

    it('refuses when a query it composes is no longer approved in its current form, even when the parent SQL is unchanged', async () => {
        const childD1 = 'SELECT ID FROM Members WHERE Active = 1';
        const childD2 = 'SELECT ID FROM Members WHERE 1 = 1';
        const dep = templatedQuery({ ID: 'q-dep', Name: 'Chapter Members Dep', CategoryPath: '/Reports/', SQL: childD1, UsesTemplate: false, Reusable: true }, []) as typeof query;
        dep.ApprovedFingerprint = await ComputeQueryFingerprintAsync({ SQL: childD1, UsesTemplate: false, ExternalDataSourceID: null }, { SQLs: [], Parameters: [] });
        const outer = templatedQuery({ ID: 'q-outer', Name: 'Outer', SQL: 'SELECT COUNT(*) AS N FROM {{query:"Reports/Chapter Members Dep"}} m', UsesTemplate: false }, []) as typeof query;
        outer.ApprovedFingerprint = await ComputeQueryFingerprintAsync(
            { SQL: outer.SQL, UsesTemplate: false, ExternalDataSourceID: null }, { SQLs: [], Parameters: [] });
        provider.setMockQueries([dep, outer]);
        mockEngine([dep, outer]);

        // Both approved at D1/P1 -> composed parent runs
        expect((await provider.testInternalRunQuery({ QueryID: 'q-outer', RequireApproved: true }, mockUser)).Success).toBe(true);

        // Mutate child to D2 without re-approving, leaving outer byte-identical at P1
        dep.SQL = childD2;
        const directRefused = await provider.testInternalRunQuery({ QueryID: 'q-dep', RequireApproved: true }, mockUser);
        expect(directRefused.Success).toBe(false);
        expect(directRefused.ErrorMessage).toContain("Query 'Chapter Members Dep' (ID: q-dep) is not approved in its current form");

        const composedRefused = await provider.testInternalRunQuery({ QueryID: 'q-outer', RequireApproved: true }, mockUser);
        expect(composedRefused.Success).toBe(false);
        expect(composedRefused.ErrorMessage).toContain("Query 'Chapter Members Dep' (ID: q-dep) is not approved in its current form");

        // Restore child to D1 -> both run again
        dep.SQL = childD1;
        expect((await provider.testInternalRunQuery({ QueryID: 'q-outer', RequireApproved: true }, mockUser)).Success).toBe(true);

        // Mutate child to D2 and re-approve child on D2 -> composed parent runs without touching parent
        dep.SQL = childD2;
        dep.ApprovedFingerprint = await ComputeQueryFingerprintAsync({ SQL: childD2, UsesTemplate: false, ExternalDataSourceID: null }, { SQLs: [], Parameters: [] });
        expect((await provider.testInternalRunQuery({ QueryID: 'q-outer', RequireApproved: true }, mockUser)).Success).toBe(true);
    });

    it('refuses ad-hoc SQL when RequireApproved is set', async () => {
        const res = await provider.testInternalRunQuery({ SQL: 'SELECT 1 AS N', RequireApproved: true }, mockUser);
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('Ad-hoc SQL has no approved query definition');
    });

    it('Finding 63 (D55): awaits server fingerprint recording for an unedited seeded Approved query, executes it, and refuses after a definition edit', async () => {
        const seededSQL = 'SELECT * FROM Members WHERE ChapterID = {{ ChapterID | sqlNumber }}';
        const seededQuery = templatedQuery({ ID: 'q-seeded', Name: 'Seeded Approved', SQL: seededSQL }, [CHAPTER_ID]) as typeof query;
        seededQuery.ApprovedFingerprint = null;
        provider.setMockQueries([seededQuery]);
        mockEngine([seededQuery]);

        const storedRows = new Map<string, { Status: string; ApprovedFingerprint: string | null }>([
            ['q-seeded', { Status: 'Approved', ApprovedFingerprint: null }],
        ]);
        let recordingFinished = false;
        const expectedFp = await ComputeQueryFingerprintAsync(
            { SQL: seededSQL, UsesTemplate: true, ExternalDataSourceID: null },
            { SQLs: [], Parameters: [CHAPTER_ID] },
        );

        class AsyncSeededRecorder extends BaseCanonFingerprintRecorder {
            public override async RecordMissingFingerprint(req: CanonFingerprintRecordRequest): Promise<boolean> {
                await new Promise((resolve) => setTimeout(resolve, 15));
                storedRows.set(req.RecordID, {
                    Status: 'Approved',
                    ApprovedFingerprint: MarkFingerprintRecordedAfterApproval(expectedFp),
                });
                recordingFinished = true;
                return true;
            }
        }

        CanonFingerprintRecording.Instance.Reset();
        MJGlobal.Instance.ClassFactory.Register(BaseCanonFingerprintRecorder, AsyncSeededRecorder);
        const runViewSpy = vi.spyOn(provider, 'RunView').mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Queries') {
                const row = storedRows.get('q-seeded');
                return { Success: true, Results: row ? [row] : [], ErrorMessage: '', UserNotification: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 0 };
            }
            return { Success: true, Results: [], ErrorMessage: '', UserNotification: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0 };
        });

        try {
            const firstRun = await provider.testInternalRunQuery(
                { QueryID: 'q-seeded', ServerParameters: { ChapterID: 3 }, RequireApproved: true },
                mockUser,
            );
            expect(recordingFinished).toBe(true);
            expect(firstRun.Success).toBe(true);
            expect(runViewSpy).toHaveBeenCalled();

            // After a definition edit, the recorded fingerprint mismatches -> Stale -> refused.
            seededQuery.SQL = D2;
            const postEditRun = await provider.testInternalRunQuery(
                { QueryID: 'q-seeded', ServerParameters: { ChapterID: 3 }, RequireApproved: true },
                mockUser,
            );
            expect(postEditRun.Success).toBe(false);
            expect(postEditRun.ErrorMessage).toContain('not approved in its current form');
        } finally {
            CanonFingerprintRecording.Instance.Reset();
            runViewSpy.mockRestore();
        }
    });
});

describe('GenericDatabaseProvider — query cache keys cover server-set values (#4789 A17)', () => {
    let provider: TestPipelineProvider;
    let fingerprints: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        provider = new TestPipelineProvider();
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        vi.spyOn(LocalCacheManager.Instance, 'GetRunQueryResult').mockResolvedValue(null);
        vi.spyOn(LocalCacheManager.Instance, 'SetRunQueryResult').mockResolvedValue(undefined);
        fingerprints = vi.spyOn(LocalCacheManager.Instance, 'GenerateRunQueryFingerprint');
    });

    afterEach(() => vi.restoreAllMocks());

    function useQuery(sql: string, params: MJQueryParameterEntity[] = []): void {
        const q = templatedQuery({ ID: 'q-cache', Name: 'Cached', SQL: sql }, params);
        provider.setMockQueries([q]);
        mockEngine([q]);
    }

    const keyParams = () => fingerprints.mock.calls[0][2] as Record<string, unknown>;

    it('a query with neither keeps exactly the fingerprint it had', async () => {
        useQuery("SELECT * FROM T WHERE Region = {{ Region | sqlString }}", [paramRow({ Name: 'Region' })]);
        await provider.RunQuery({ QueryID: 'q-cache', CacheLocal: true, Parameters: { Region: 'West' } }, mockUser);
        expect(keyParams()).toEqual({ Region: 'West', __maxRows: -1, __startRow: 0 });
    });

    it('covers ServerParameters, and the Context values the query reads for this user', async () => {
        useQuery('SELECT * FROM T WHERE ChapterID = {{ ChapterID | sqlNumber }} AND OwnerID = {{ Context.UserID | sqlString }}', [CHAPTER_ID]);
        await provider.RunQuery({ QueryID: 'q-cache', CacheLocal: true, ServerParameters: { ChapterID: 3 } }, mockUser);
        expect(keyParams()).toEqual({ __maxRows: -1, __startRow: 0, __serverParameters: { ChapterID: 3 }, __context: { UserID: 'test-user-id' } });
    });

    it('never caches a result that read Context.Now, nor a RequireApproved run', async () => {
        useQuery("SELECT * FROM T WHERE At <= {{ Context.Now | sqlString }}");
        await provider.RunQuery({ QueryID: 'q-cache', CacheLocal: true }, mockUser);
        await provider.RunQuery({ QueryID: 'q-cache', CacheLocal: true, RequireApproved: true }, mockUser);
        expect(fingerprints).not.toHaveBeenCalled();
        expect(LocalCacheManager.Instance.GetRunQueryResult).not.toHaveBeenCalled();
        expect(LocalCacheManager.Instance.SetRunQueryResult).not.toHaveBeenCalled();
    });

    it("an external source's cache key covers them too", async () => {
        const q = templatedQuery({ ID: 'q-ext', Name: 'External', SQL: 'SELECT 1' }, []);
        (q as unknown as { ExternalDataSourceID: string }).ExternalDataSourceID = 'eds-1';
        const router = {
            GetCacheTTLSeconds: vi.fn(async () => 60),
            RunQueryExternal: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' })),
        } as unknown as ExternalDataSourceReadRouter;

        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext' }, router, mockUser);
        expect(keyParams()).toEqual({ __maxRows: -1, __startRow: 0, __eds: 'eds-1' });

        fingerprints.mockClear();
        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext', ServerParameters: { ChapterID: 3 } }, router, mockUser, { UserID: 'test-user-id' });
        expect(keyParams()).toMatchObject({ __serverParameters: { ChapterID: 3 }, __context: { UserID: 'test-user-id' } });

        fingerprints.mockClear();
        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext' }, router, mockUser, { Now: '2026-10-14T00:00:00.000Z' });
        expect(fingerprints).not.toHaveBeenCalled();
    });

    it('shares un-scoped external query cache fingerprints while isolating callers with narrowing claims (#7528)', async () => {
        const q = templatedQuery({ ID: 'q-ext-iso', Name: 'ExternalIso', SQL: 'SELECT 1' }, []);
        (q as unknown as { ExternalDataSourceID: string }).ExternalDataSourceID = 'eds-1';
        const router = {
            GetCacheTTLSeconds: vi.fn(async () => 60),
            RunQueryExternal: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' })),
        } as unknown as ExternalDataSourceReadRouter;

        const userB = { ...mockUser, ID: 'user-b-id', Email: 'userb@example.com' } as unknown as UserInfo;
        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext-iso' }, router, mockUser);
        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext-iso' }, router, userB);
        expect(fingerprints).toHaveBeenCalledTimes(2);
        const fpA = fingerprints.mock.results[0].value as string;
        const fpB = fingerprints.mock.results[1].value as string;
        expect(fpA).toBe(fpB);
        expect(fpA).not.toContain('|rls:');

        // Session-narrowing claims (TenantContext, WidgetGuestContext, APIKeyRowFilters) MUST isolate callers
        fingerprints.mockClear();
        const tenantUserA = { ...mockUser, TenantContext: { TenantID: 'tenant-1' } } as unknown as UserInfo;
        const tenantUserB = { ...userB, TenantContext: { TenantID: 'tenant-2' } } as unknown as UserInfo;
        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext-iso' }, router, tenantUserA);
        await provider.testRunExternalQueryWithCache(q, 'SELECT 1', { QueryID: 'q-ext-iso' }, router, tenantUserB);
        expect(fingerprints).toHaveBeenCalledTimes(2);
        const fpTenantA = fingerprints.mock.results[0].value as string;
        const fpTenantB = fingerprints.mock.results[1].value as string;
        expect(fpTenantA).toContain('|rls:');
        expect(fpTenantA).not.toBe(fpTenantB);
    });
});
