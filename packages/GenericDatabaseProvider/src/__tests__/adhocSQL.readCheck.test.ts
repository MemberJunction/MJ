import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    Metadata,
    QueryExecutionSpec,
    RunQueryParams,
    RunQueryResult,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { SystemUserID } from '../systemUser';

/**
 * The provider checks what caller-supplied SQL reads, on the statement it renders, for both the
 * ad-hoc path (`RunQuery({ SQL })`) and the spec path (`ExecuteQueryFromSpec`). Every table read
 * must be an entity base view the acting user may read in full. The system user is not limited to
 * entity views, and a run with no acting user is refused.
 */
class ReadCheckProvider extends GenericDatabaseProviderTestBase {
    override get PlatformKey(): DatabasePlatform { return 'sqlserver'; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    private readonly entities: EntityInfo[] = [projectsEntity()];
    public override get Entities(): EntityInfo[] { return this.entities; }
    /** As on a server: the provider's own user is the system user. */
    public override get CurrentUser(): UserInfo { return system; }

    public readonly Executed: string[] = [];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return [{ ID: 'p-1', TotalRowCount: 1 }] as unknown as Array<T>;
    }

    public RunSpec(spec: QueryExecutionSpec, user?: UserInfo): Promise<RunQueryResult> {
        return this.InternalExecuteQueryFromSpec(spec, user);
    }
    public RunAdhoc(params: RunQueryParams, user?: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, user);
    }
}

const PROJECTS_ID = 'E0000000-0000-0000-0000-0000000000B3';
const STAFF_ROLE = 'R0000000-0000-0000-0000-0000000000B2';
const OTHER_ROLE = 'R0000000-0000-0000-0000-0000000000B9';

function projectsEntity(): EntityInfo {
    return new EntityInfo({
        ID: PROJECTS_ID, Name: 'Projects', SchemaName: '__mj', BaseTable: 'Project', BaseView: 'vwProjects',
        Permissions: [{ EntityID: PROJECTS_ID, RoleID: STAFF_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
        Fields: [{ ID: 'jf-id', EntityID: PROJECTS_ID, Sequence: 1, Name: 'ID', Type: 'nvarchar', IsPrimaryKey: true }],
    });
}

function user(id: string, roleIds: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: id, Name: id, Email: `${id}@example.com`, IsActive: true,
        UserRoles: roleIds.map(roleId => ({ UserID: id, RoleID: roleId, Role: `Role-${roleId}` })),
    });
}

const staff = user('A0000000-0000-0000-0000-0000000000B2', [STAFF_ROLE]);
const outsider = user('A0000000-0000-0000-0000-0000000000B9', [OTHER_ROLE]);
const system = user(SystemUserID, [STAFF_ROLE]);

describe('ad-hoc SQL read check', () => {
    let provider: ReadCheckProvider;

    beforeEach(() => {
        provider = new ReadCheckProvider();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
    });
    afterEach(() => vi.restoreAllMocks());

    it('refuses SQL that reads a base table, without running it', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.Project' }, staff);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/entity base view/);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses a base table read inside a subquery', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.vwProjects WHERE ID IN (SELECT ID FROM __mj.Project)' }, staff);
        expect(result.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses a paged run over a base table', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.Project ORDER BY ID', MaxRows: 5 }, staff);
        expect(result.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses an entity view the user may not read', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.vwProjects' }, outsider);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/read permission/);
        expect(provider.Executed).toEqual([]);
    });

    it('runs SQL that reads only entity views the user may read', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.vwProjects' }, staff);
        expect(result.Success).toBe(true);
        expect(provider.Executed).toHaveLength(1);
    });

    it('runs a paged read of an entity view, checked before the paging wrap', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.vwProjects ORDER BY ID', MaxRows: 5 }, staff);
        expect(result.Success).toBe(true);
        expect(provider.Executed.length).toBeGreaterThan(0);
    });

    it('refuses a run with no acting user', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.vwProjects' });
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/no acting user/);
        expect(provider.Executed).toEqual([]);
    });

    it('lets the system user run its own SQL', async () => {
        const result = await provider.RunAdhoc({ SQL: 'SELECT ID FROM __mj.Project' }, system);
        expect(result.Success).toBe(true);
    });
});

describe('ExecuteQueryFromSpec read check', () => {
    let provider: ReadCheckProvider;

    beforeEach(() => {
        provider = new ReadCheckProvider();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
    });
    afterEach(() => vi.restoreAllMocks());

    it('refuses SQL that reads a base table, without running it', async () => {
        const result = await provider.RunSpec({ SQL: 'SELECT ID FROM __mj.Project', MaxRows: 10 }, staff);
        expect(result.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('checks the table a template renders', async () => {
        const spec: QueryExecutionSpec = { SQL: 'SELECT ID FROM __mj.{{ t | sqlIdentifier }}', UsesTemplate: true, Parameters: { t: 'Project' }, MaxRows: 10 };
        const result = await provider.RunSpec(spec, staff);
        expect(result.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('runs SQL that reads only entity views the user may read', async () => {
        const result = await provider.RunSpec({ SQL: 'SELECT ID FROM __mj.vwProjects', MaxRows: 10 }, staff);
        expect(result.Success).toBe(true);
        expect(provider.Executed).toHaveLength(1);
    });

    it('lets the system user run its own SQL', async () => {
        const result = await provider.RunSpec({ SQL: 'SELECT ID FROM __mj.Project', MaxRows: 10 }, system);
        expect(result.Success).toBe(true);
    });

    it('refuses a run with no acting user', async () => {
        const result = await provider.RunSpec({ SQL: 'SELECT ID FROM __mj.vwProjects', MaxRows: 10 });
        expect(result.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });
});
