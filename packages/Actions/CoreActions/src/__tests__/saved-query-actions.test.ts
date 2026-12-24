import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    EntityInfo,
    FieldPermissionAccess,
    type IMetadataProvider,
    QueryInfo,
    type RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import type { MJQueryEntityExtended, MJViewTypeEntity } from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';

const { runViewMock, searchEntityMock, queryEngineMock } = vi.hoisted(() => ({
    runViewMock: vi.fn(),
    searchEntityMock: vi.fn(),
    queryEngineMock: {
        Config: vi.fn(async () => {}),
        Queries: [] as MJQueryEntityExtended[],
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public RunView(params: RunViewParams, contextUser?: UserInfo): Promise<unknown> {
            return runViewMock(params, contextUser);
        }
    }
    return {
        ...actual,
        LogError: vi.fn(),
        RunView: MockRunView,
    };
});

vi.mock('@memberjunction/core-entities-server', () => ({
    QueryEngineServer: {
        Instance: queryEngineMock,
    },
}));

import { CreateSavedQueryAction } from '../custom/queries/create-saved-query.action';
import { UpdateSavedQueryAction } from '../custom/queries/update-saved-query.action';
import { GetQueryDisplaySchemaAction } from '../custom/queries/get-query-display-schema.action';
import { SearchQueryCatalogAction } from '../custom/data/search-query-catalog.action';
import type { SavedQueryDraftSpec } from '../custom/queries/base-saved-query.action';

const HR_ROLE_ID = 'A0000000-0000-0000-0000-000000000001';
const INTERN_ROLE_ID = 'A0000000-0000-0000-0000-000000000003';
const DENIED_ROLE_ID = 'A0000000-0000-0000-0000-000000000009';
const QUERIES_ENTITY_ID = 'E0000000-0000-0000-0000-000000000010';
const EMPLOYEES_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const GRID_VT_ID = 'VT000000-0000-0000-0000-000000000001';
const GANTT_VT_ID = 'VT000000-0000-0000-0000-000000000002';
const GRAPH_VT_ID = 'VT000000-0000-0000-0000-000000000003';
const HIERARCHY_VT_ID = 'VT000000-0000-0000-0000-000000000004';
const CHART_VT_ID = 'VT000000-0000-0000-0000-000000000005';

function makeUser(id: string, roleIds: string[], type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: roleIds.map((RoleID) => ({ UserID: id, RoleID, Role: `Role-${RoleID}` })),
    });
}

function makeQueriesEntityInfo(flsRestrictSqlForIntern: boolean = false): EntityInfo {
    const both = [HR_ROLE_ID, INTERN_ROLE_ID];
    const perms = (fieldId: string, roles: string[]) =>
        roles.map((roleId, i) => ({
            ID: `${fieldId}-p-${i}`,
            EntityFieldID: fieldId,
            RoleID: roleId,
            ReadAccess: FieldPermissionAccess.Allow,
            UpdateAccess: FieldPermissionAccess.Allow,
            CreateAccess: FieldPermissionAccess.Allow,
        }));
    return new EntityInfo({
        ID: QUERIES_ENTITY_ID,
        Name: 'MJ: Queries',
        SchemaName: '__mj',
        BaseTable: 'Query',
        BaseView: 'vwQueries',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EnableFieldLevelSecurity: flsRestrictSqlForIntern,
        Permissions: [
            { EntityID: QUERIES_ENTITY_ID, RoleID: HR_ROLE_ID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            { EntityID: QUERIES_ENTITY_ID, RoleID: INTERN_ROLE_ID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
            { EntityID: QUERIES_ENTITY_ID, RoleID: DENIED_ROLE_ID, CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'q-id', EntityID: QUERIES_ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: perms('q-id', both) },
            { ID: 'q-name', EntityID: QUERIES_ENTITY_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', EntityFieldPermissions: perms('q-name', both) },
            { ID: 'q-sql', EntityID: QUERIES_ENTITY_ID, Sequence: 3, Name: 'SQL', Type: 'nvarchar', EntityFieldPermissions: perms('q-sql', flsRestrictSqlForIntern ? [HR_ROLE_ID] : both) },
            { ID: 'q-desc', EntityID: QUERIES_ENTITY_ID, Sequence: 4, Name: 'Description', Type: 'nvarchar', EntityFieldPermissions: perms('q-desc', both) },
            { ID: 'q-cat', EntityID: QUERIES_ENTITY_ID, Sequence: 5, Name: 'Category', Type: 'nvarchar', EntityFieldPermissions: perms('q-cat', both) },
            { ID: 'q-status', EntityID: QUERIES_ENTITY_ID, Sequence: 6, Name: 'Status', Type: 'nvarchar', EntityFieldPermissions: perms('q-status', both) },
            { ID: 'q-reusable', EntityID: QUERIES_ENTITY_ID, Sequence: 7, Name: 'Reusable', Type: 'bit', EntityFieldPermissions: perms('q-reusable', both) },
            { ID: 'q-uq', EntityID: QUERIES_ENTITY_ID, Sequence: 8, Name: 'UserQuestion', Type: 'nvarchar', EntityFieldPermissions: perms('q-uq', both) },
            { ID: 'q-vtid', EntityID: QUERIES_ENTITY_ID, Sequence: 9, Name: 'ViewTypeID', Type: 'uniqueidentifier', EntityFieldPermissions: perms('q-vtid', both) },
            { ID: 'q-vt', EntityID: QUERIES_ENTITY_ID, Sequence: 10, Name: 'ViewType', Type: 'nvarchar', EntityFieldPermissions: perms('q-vt', both) },
            { ID: 'q-ds', EntityID: QUERIES_ENTITY_ID, Sequence: 11, Name: 'DisplayState', Type: 'nvarchar', EntityFieldPermissions: perms('q-ds', both) },
        ],
    });
}

function makeEmployeesEntityInfo(): EntityInfo {
    const both = [HR_ROLE_ID, INTERN_ROLE_ID];
    const perms = (fieldId: string, roles: string[]) =>
        roles.map((roleId, i) => ({
            ID: `${fieldId}-p-${i}`,
            EntityFieldID: fieldId,
            RoleID: roleId,
            ReadAccess: FieldPermissionAccess.Allow,
            UpdateAccess: FieldPermissionAccess.Allow,
            CreateAccess: FieldPermissionAccess.Allow,
        }));
    return new EntityInfo({
        ID: EMPLOYEES_ENTITY_ID,
        Name: 'Employees',
        SchemaName: 'dbo',
        BaseTable: 'Employee',
        BaseView: 'vwEmployees',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EnableFieldLevelSecurity: true,
        Permissions: both.map((RoleID) => ({
            EntityID: EMPLOYEES_ENTITY_ID,
            RoleID,
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: true,
        })),
        Fields: [
            { ID: 'e-id', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: perms('e-id', both) },
            { ID: 'e-name', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', EntityFieldPermissions: perms('e-name', both) },
            { ID: 'e-salary', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 3, Name: 'Salary', Type: 'money', EntityFieldPermissions: perms('e-salary', [HR_ROLE_ID]) },
            { ID: 'e-dept', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 4, Name: 'Department', Type: 'nvarchar', EntityFieldPermissions: perms('e-dept', both) },
        ],
    });
}

function makeMockQueryEntity(overrides: Record<string, unknown> = {}): MJQueryEntityExtended & { Save: ReturnType<typeof vi.fn>; Load: ReturnType<typeof vi.fn>; NewRecord: ReturnType<typeof vi.fn> } {
    const stub = {
        ID: 'Q-100',
        Name: 'Revenue Query',
        SQL: 'SELECT Name, Department FROM dbo.vwEmployees',
        Description: 'Employee summary',
        CategoryID: null,
        Category: 'HR',
        UserQuestion: 'List employees',
        Reusable: false,
        Status: 'Pending',
        OwnerUserID: 'intern-1',
        ViewTypeID: GRID_VT_ID,
        ViewType: 'Grid',
        DisplayState: null as string | null,
        CacheEnabled: false,
        CacheTTLMinutes: null as number | null,
        LatestResult: { CompleteMessage: '' },
        NewRecord: vi.fn(function () {
            return true;
        }),
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        UserHasRunPermissions: vi.fn(() => true),
        UserCanRun: vi.fn(() => ({ canRun: true, deniedEntities: [] })),
        ...overrides,
    };
    return stub as unknown as MJQueryEntityExtended & { Save: ReturnType<typeof vi.fn>; Load: ReturnType<typeof vi.fn>; NewRecord: ReturnType<typeof vi.fn> };
}

function makeProvider(
    entities: EntityInfo[],
    queryFactory: () => ReturnType<typeof makeMockQueryEntity>,
    queryInfos: QueryInfo[] = []
): IMetadataProvider {
    return {
        Entities: entities,
        Queries: queryInfos,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
        GetEntityObject: vi.fn(async () => queryFactory()),
        SearchEntity: searchEntityMock,
    } as unknown as IMetadataProvider;
}

function makeParams(
    actionName: string,
    user: UserInfo | undefined,
    params: ActionParam[],
    provider: IMetadataProvider,
    context?: Record<string, unknown>
): RunActionParams {
    return {
        Action: { Name: actionName },
        ContextUser: user,
        Params: params,
        Filters: [],
        Provider: provider,
        ...(context ? { Context: context } : {}),
    } as unknown as RunActionParams;
}

const VIEW_TYPES: Partial<MJViewTypeEntity>[] = [
    { ID: GRID_VT_ID, Name: 'Grid' },
    { ID: GANTT_VT_ID, Name: 'Gantt' },
    { ID: GRAPH_VT_ID, Name: 'Graph' },
    { ID: HIERARCHY_VT_ID, Name: 'Hierarchy' },
    { ID: CHART_VT_ID, Name: 'Chart' },
];

describe('Symmetric Saved Query Actions & Hardened Search Query Catalog', () => {
    const owner = makeUser('owner-1', [HR_ROLE_ID], 'Owner');
    const hr = makeUser('hr-1', [HR_ROLE_ID], 'User');
    const intern = makeUser('intern-1', [INTERN_ROLE_ID], 'User');
    const denied = makeUser('denied-1', [DENIED_ROLE_ID], 'User');

    beforeEach(() => {
        runViewMock.mockReset();
        searchEntityMock.mockReset();
        queryEngineMock.Config.mockClear();
        queryEngineMock.Queries = [];
        runViewMock.mockImplementation(async (p: RunViewParams) => {
            if (p.EntityName === 'MJ: View Types') return { Success: true, Results: VIEW_TYPES };
            return { Success: true, Results: [] };
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'IsActiveExecutingAgentReadOnly').mockReturnValue(false);
    });

    describe('CreateSavedQueryAction', () => {
        it('creates a query with canonical camelCase DisplayState and ViewTypeName=Gantt', async () => {
            const stub = makeMockQueryEntity();
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => stub);
            const params = makeParams(
                'Create Saved Query',
                intern,
                [
                    { Name: 'Name', Type: 'Input', Value: 'Project Schedule' },
                    { Name: 'SQL', Type: 'Input', Value: 'SELECT ID, Name, Department FROM dbo.vwEmployees' },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Gantt' },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { showCriticalPath: true, zoomLevel: 'week' } },
                ],
                provider
            );
            const res = await new CreateSavedQueryAction().Run(params);

            expect(res.Success).toBe(true);
            expect(stub.Save).toHaveBeenCalledTimes(1);
            expect(stub.Status).toBe('Pending');
            expect(stub.ViewTypeID).toBe(GANTT_VT_ID);
            const persisted = JSON.parse(stub.DisplayState!);
            expect(persisted.enabledViewTypeIds).toEqual([GANTT_VT_ID]);
            expect(persisted.viewTypeConfigs).toEqual([
                { viewTypeId: GANTT_VT_ID, config: { showCriticalPath: true, zoomLevel: 'week' } },
            ]);
            expect(params.Params.find((p) => p.Name === 'OpenResourceCommand')?.Value).toBeDefined();
        });

        it('rejects missing ContextUser, CanCreate denial, non-Owner Approved status, and DML SQL', async () => {
            const stub = makeMockQueryEntity();
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => stub);
            const action = new CreateSavedQueryAction();

            expect((await action.Run(makeParams('Create Saved Query', undefined, [], provider))).ResultCode).toBe('MISSING_CONTEXT_USER');
            expect((await action.Run(makeParams('Create Saved Query', denied, [{ Name: 'Name', Type: 'Input', Value: 'X' }, { Name: 'SQL', Type: 'Input', Value: 'SELECT 1' }], provider))).ResultCode).toBe('PERMISSION_DENIED');
            expect((await action.Run(makeParams('Create Saved Query', intern, [{ Name: 'Name', Type: 'Input', Value: 'X' }, { Name: 'SQL', Type: 'Input', Value: 'SELECT ID FROM dbo.vwEmployees' }, { Name: 'Status', Type: 'Input', Value: 'Approved' }], provider))).ResultCode).toBe('PERMISSION_DENIED');
            expect((await action.Run(makeParams('Create Saved Query', owner, [{ Name: 'Name', Type: 'Input', Value: 'X' }, { Name: 'SQL', Type: 'Input', Value: 'DELETE FROM dbo.Employee' }], provider))).ResultCode).toBe('DANGEROUS_QUERY');
            expect(stub.Save).not.toHaveBeenCalled();
        });

        it('rejects FLS-denied Salary in SQL, invalid DisplayState keys, and non-array viewTypeConfigs', async () => {
            const stub = makeMockQueryEntity();
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => stub);
            const action = new CreateSavedQueryAction();

            const flsSql = await action.Run(
                makeParams('Create Saved Query', intern, [{ Name: 'Name', Type: 'Input', Value: 'Comp' }, { Name: 'SQL', Type: 'Input', Value: 'SELECT Name, Salary FROM dbo.vwEmployees' }], provider)
            );
            expect(flsSql.Success).toBe(false);
            expect(flsSql.ResultCode).toBe('PERMISSION_DENIED');

            const badKey = await action.Run(
                makeParams(
                    'Create Saved Query',
                    hr,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Bad DS' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees' },
                        { Name: 'DisplayStateJson', Type: 'Input', Value: { EnabledViewTypeIds: [CHART_VT_ID] } },
                    ],
                    provider
                )
            );
            expect(badKey.Success).toBe(false);
            expect(badKey.ResultCode).toBe('INVALID_DISPLAY_STATE');

            const badArray = await action.Run(
                makeParams(
                    'Create Saved Query',
                    hr,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Bad Arr' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees' },
                        { Name: 'DisplayStateJson', Type: 'Input', Value: { viewTypeConfigs: { Chart: {} } } },
                    ],
                    provider
                )
            );
            expect(badArray.Success).toBe(false);
            expect(badArray.ResultCode).toBe('INVALID_DISPLAY_STATE');
            expect(stub.Save).not.toHaveBeenCalled();
        });

        it('does not skip FLS screening when SQL contains "{{" in a comment, string literal, or template expression (F-1)', async () => {
            const stub = makeMockQueryEntity();
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => stub);
            const action = new CreateSavedQueryAction();

            // Comment smuggling form
            const commentBypass = await action.Run(
                makeParams(
                    'Create Saved Query',
                    intern,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Comment Bypass' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name, Salary FROM dbo.vwEmployees -- {{' },
                    ],
                    provider
                )
            );
            expect(commentBypass.Success).toBe(false);
            expect(commentBypass.ResultCode).toBe('PERMISSION_DENIED');

            // String-literal smuggling form
            const literalBypass = await action.Run(
                makeParams(
                    'Create Saved Query',
                    intern,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Literal Bypass' },
                        { Name: 'SQL', Type: 'Input', Value: "SELECT Name, Salary, '{{' AS Tag FROM dbo.vwEmployees" },
                    ],
                    provider
                )
            );
            expect(literalBypass.Success).toBe(false);
            expect(literalBypass.ResultCode).toBe('PERMISSION_DENIED');

            // Real templated query (unparseable Nunjucks expression) fails closed for restricted users
            const templatedDenied = await action.Run(
                makeParams(
                    'Create Saved Query',
                    intern,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Templated Query' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees WHERE Department = {{dept}}' },
                    ],
                    provider
                )
            );
            expect(templatedDenied.Success).toBe(false);
            expect(templatedDenied.ResultCode).toBe('PERMISSION_DENIED');

            // Quoted Nunjucks expression and block tag also fail closed for restricted users
            const quotedTemplateDenied = await action.Run(
                makeParams(
                    'Create Saved Query',
                    intern,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Quoted Templated Query' },
                        { Name: 'SQL', Type: 'Input', Value: "SELECT Name FROM dbo.vwEmployees WHERE Department = '{{dept}}'" },
                    ],
                    provider
                )
            );
            expect(quotedTemplateDenied.Success).toBe(false);
            expect(quotedTemplateDenied.ResultCode).toBe('PERMISSION_DENIED');

            const blockTagDenied = await action.Run(
                makeParams(
                    'Create Saved Query',
                    intern,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Block Tag Query' },
                        { Name: 'SQL', Type: 'Input', Value: "SELECT Name FROM dbo.vwEmployees WHERE 1 = 1 {% if dept %}AND Department = 'HR'{% endif %}" },
                    ],
                    provider
                )
            );
            expect(blockTagDenied.Success).toBe(false);
            expect(blockTagDenied.ResultCode).toBe('PERMISSION_DENIED');

            // Real templated query inside string literal referencing only allowed fields is permitted
            const safeLiteralRes = await action.Run(
                makeParams(
                    'Create Saved Query',
                    intern,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'Safe Literal Query' },
                        { Name: 'SQL', Type: 'Input', Value: "SELECT Name, '{{' AS Tag FROM dbo.vwEmployees" },
                    ],
                    provider
                )
            );
            expect(safeLiteralRes.Success).toBe(true);

            // Unrestricted user (HR) can still save a real templated query
            const hrTemplatedRes = await action.Run(
                makeParams(
                    'Create Saved Query',
                    hr,
                    [
                        { Name: 'Name', Type: 'Input', Value: 'HR Templated Query' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees WHERE Department = {{dept}}' },
                    ],
                    provider
                )
            );
            expect(hrTemplatedRes.Success).toBe(true);
            expect(stub.Save).toHaveBeenCalledTimes(2);
        });

        it('blocks save and emits DraftQuerySpec under read-only ToolPolicy', async () => {
            const stub = makeMockQueryEntity();
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => stub);
            const params = makeParams(
                'Create Saved Query',
                intern,
                [
                    { Name: 'Name', Type: 'Input', Value: 'Draft Query' },
                    { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees' },
                ],
                provider,
                { ToolPolicy: 'read-only' }
            );
            const res = await new CreateSavedQueryAction().Run(params);

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('POLICY_DENIED');
            expect(stub.Save).not.toHaveBeenCalled();
            const draft = params.Params.find((p) => p.Name === 'DraftQuerySpec')?.Value as SavedQueryDraftSpec;
            expect(draft.Name).toBe('Draft Query');
        });
    });

    describe('UpdateSavedQueryAction', () => {
        it('denies cross-user updates and non-Owner self-approval, while allowing Owner', async () => {
            const ownedByHr = makeMockQueryEntity({ ID: 'Q-HR', OwnerUserID: hr.ID, Status: 'Pending' });
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => ownedByHr);
            const action = new UpdateSavedQueryAction();

            const crossUserRes = await action.Run(
                makeParams('Update Saved Query', intern, [{ Name: 'QueryID', Type: 'Input', Value: 'Q-HR' }, { Name: 'Name', Type: 'Input', Value: 'Hijack' }], provider)
            );
            expect(crossUserRes.Success).toBe(false);
            expect(crossUserRes.ResultCode).toBe('PERMISSION_DENIED');

            const selfApprove = await action.Run(
                makeParams('Update Saved Query', hr, [{ Name: 'QueryID', Type: 'Input', Value: 'Q-HR' }, { Name: 'Status', Type: 'Input', Value: 'Approved' }], provider)
            );
            expect(selfApprove.Success).toBe(false);
            expect(selfApprove.ResultCode).toBe('PERMISSION_DENIED');

            const ownerOk = await action.Run(
                makeParams(
                    'Update Saved Query',
                    owner,
                    [
                        { Name: 'QueryID', Type: 'Input', Value: 'Q-HR' },
                        { Name: 'Status', Type: 'Input', Value: 'Approved' },
                        { Name: 'ViewTypeName', Type: 'Input', Value: 'Hierarchy' },
                        { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { orientation: 'left-to-right' } },
                    ],
                    provider
                )
            );
            expect(ownerOk.Success).toBe(true);
            expect(ownedByHr.Status).toBe('Approved');
            expect(ownedByHr.ViewTypeID).toBe(HIERARCHY_VT_ID);
        });

        it('does not skip FLS screening on SQL update when SQL contains "{{" in a comment, string literal, or template expression (F-1)', async () => {
            const ownedByIntern = makeMockQueryEntity({ ID: 'Q-INTERN', OwnerUserID: intern.ID, Status: 'Pending' });
            const provider = makeProvider([makeQueriesEntityInfo(), makeEmployeesEntityInfo()], () => ownedByIntern);
            const action = new UpdateSavedQueryAction();

            // Comment smuggling form
            const commentBypass = await action.Run(
                makeParams(
                    'Update Saved Query',
                    intern,
                    [
                        { Name: 'QueryID', Type: 'Input', Value: 'Q-INTERN' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name, Salary FROM dbo.vwEmployees -- {{' },
                    ],
                    provider
                )
            );
            expect(commentBypass.Success).toBe(false);
            expect(commentBypass.ResultCode).toBe('PERMISSION_DENIED');

            // String-literal smuggling form
            const literalBypass = await action.Run(
                makeParams(
                    'Update Saved Query',
                    intern,
                    [
                        { Name: 'QueryID', Type: 'Input', Value: 'Q-INTERN' },
                        { Name: 'SQL', Type: 'Input', Value: "SELECT Name, Salary, '{{' AS Tag FROM dbo.vwEmployees" },
                    ],
                    provider
                )
            );
            expect(literalBypass.Success).toBe(false);
            expect(literalBypass.ResultCode).toBe('PERMISSION_DENIED');

            // Real templated query fails closed for restricted users
            const templatedDenied = await action.Run(
                makeParams(
                    'Update Saved Query',
                    intern,
                    [
                        { Name: 'QueryID', Type: 'Input', Value: 'Q-INTERN' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees WHERE Department = {{dept}}' },
                    ],
                    provider
                )
            );
            expect(templatedDenied.Success).toBe(false);
            expect(templatedDenied.ResultCode).toBe('PERMISSION_DENIED');

            const quotedTemplateDenied = await action.Run(
                makeParams(
                    'Update Saved Query',
                    intern,
                    [
                        { Name: 'QueryID', Type: 'Input', Value: 'Q-INTERN' },
                        { Name: 'SQL', Type: 'Input', Value: "SELECT Name FROM dbo.vwEmployees WHERE Department = '{{dept}}'" },
                    ],
                    provider
                )
            );
            expect(quotedTemplateDenied.Success).toBe(false);
            expect(quotedTemplateDenied.ResultCode).toBe('PERMISSION_DENIED');
            expect(ownedByIntern.Save).not.toHaveBeenCalled();

            // Owner/unrestricted user can still update with a real templated query
            const ownerTemplatedOk = await action.Run(
                makeParams(
                    'Update Saved Query',
                    owner,
                    [
                        { Name: 'QueryID', Type: 'Input', Value: 'Q-INTERN' },
                        { Name: 'SQL', Type: 'Input', Value: 'SELECT Name FROM dbo.vwEmployees WHERE Department = {{dept}}' },
                    ],
                    provider
                )
            );
            expect(ownerTemplatedOk.Success).toBe(true);
            expect(ownedByIntern.Save).toHaveBeenCalledTimes(1);
        });
    });

    describe('GetQueryDisplaySchemaAction', () => {
        it('returns all 13 schemas, enforces UserCanRun/UserHasRunPermissions, and filters FLS-denied source fields', async () => {
            const employees = makeEmployeesEntityInfo();
            const restrictedQuery = makeMockQueryEntity({
                ID: 'Q-RESTRICTED',
                Name: 'Restricted Query',
                UserHasRunPermissions: vi.fn(() => false),
                UserCanRun: vi.fn(() => ({ canRun: false, deniedEntities: ['Employees'] })),
            });
            const runnableQuery = makeMockQueryEntity({
                ID: 'Q-EMP',
                Name: 'Employees Query',
                DisplayState: JSON.stringify({
                    enabledViewTypeIds: [CHART_VT_ID],
                    viewTypeConfigs: [{ viewTypeId: CHART_VT_ID, config: { categoryField: 'Department', valueField: 'Salary' } }],
                }),
            });

            const queryInfo = new QueryInfo({
                ID: 'Q-EMP',
                Name: 'Employees Query',
                Fields: [
                    { ID: 'qf-1', QueryID: 'Q-EMP', Name: 'Name', Sequence: 1, SQLBaseType: 'nvarchar', SourceEntityID: EMPLOYEES_ENTITY_ID, SourceFieldName: 'Name' },
                    { ID: 'qf-2', QueryID: 'Q-EMP', Name: 'Department', Sequence: 2, SQLBaseType: 'nvarchar', SourceEntityID: EMPLOYEES_ENTITY_ID, SourceFieldName: 'Department' },
                    { ID: 'qf-3', QueryID: 'Q-EMP', Name: 'Salary', Sequence: 3, SQLBaseType: 'money', SourceEntityID: EMPLOYEES_ENTITY_ID, SourceFieldName: 'Salary' },
                ],
            });

            const provider = makeProvider([makeQueriesEntityInfo(), employees], () => runnableQuery, [queryInfo]);
            const action = new GetQueryDisplaySchemaAction();

            // 1. All 13 schemas without QueryID
            const allParams = makeParams('Get Query Display Schema', intern, [], provider);
            expect((await action.Run(allParams)).Success).toBe(true);
            const names = allParams.Params.find((p) => p.Name === 'ViewTypeNames')?.Value as string[];
            expect(names).toHaveLength(13);

            // 2. Denied query
            const deniedProvider = makeProvider([makeQueriesEntityInfo(), employees], () => restrictedQuery, [queryInfo]);
            const deniedRes = await action.Run(
                makeParams('Get Query Display Schema', intern, [{ Name: 'QueryID', Type: 'Input', Value: 'Q-RESTRICTED' }], deniedProvider)
            );
            expect(deniedRes.Success).toBe(false);
            expect(deniedRes.ResultCode).toBe('PERMISSION_DENIED');

            // 3. Runnable query: Salary MUST be absent from DatasetSchema and CurrentDisplayState (scrubbed)
            const empParams = makeParams('Get Query Display Schema', intern, [{ Name: 'QueryID', Type: 'Input', Value: 'Q-EMP' }], provider);
            const empRes = await action.Run(empParams);
            expect(empRes.Success).toBe(true);
            const datasetSchema = empParams.Params.find((p) => p.Name === 'DatasetSchema')?.Value as { Fields: Array<{ Name: string }> };
            expect(datasetSchema.Fields.map((f) => f.Name)).toEqual(['Name', 'Department']);
            expect(empParams.Params.find((p) => p.Name === 'CurrentDisplayState')?.Value).toBeNull();
        });
    });

    describe('SearchQueryCatalogAction (hardened)', () => {
        it('filters out unauthorized queries and strips FLS-denied SQL and DisplayState', async () => {
            const qAllowed = makeMockQueryEntity({
                ID: 'Q-OPEN',
                Name: 'Open Department Chart',
                Status: 'Approved',
                Reusable: true,
                ViewTypeID: CHART_VT_ID,
                ViewType: 'Chart',
                SQL: 'SELECT Department, COUNT(*) AS Cnt FROM dbo.vwEmployees GROUP BY Department',
                DisplayState: JSON.stringify({
                    enabledViewTypeIds: [CHART_VT_ID],
                    viewTypeConfigs: [{ viewTypeId: CHART_VT_ID, config: { categoryField: 'Department', chartType: 'bar' } }],
                }),
            });
            const qDenied = makeMockQueryEntity({
                ID: 'Q-SECRET',
                Name: 'Secret Payroll Query',
                Status: 'Approved',
                Reusable: true,
                ViewTypeID: CHART_VT_ID,
                ViewType: 'Chart',
                SQL: 'SELECT Salary FROM dbo.vwEmployees',
                UserHasRunPermissions: vi.fn(() => false),
                UserCanRun: vi.fn(() => ({ canRun: false, deniedEntities: ['Employees'] })),
            });
            queryEngineMock.Queries = [qAllowed, qDenied];
            searchEntityMock.mockResolvedValue([
                { recordId: 'Q-SECRET', primaryKeyValues: { ID: 'Q-SECRET' }, score: 0.99 },
                { recordId: 'Q-OPEN', primaryKeyValues: { ID: 'Q-OPEN' }, score: 0.85 },
            ]);

            const provider = makeProvider([makeQueriesEntityInfo(true), makeEmployeesEntityInfo()], () => qAllowed);
            const params = makeParams(
                'Search Query Catalog',
                intern,
                [
                    { Name: 'SearchText', Type: 'Input', Value: 'department chart' },
                    { Name: 'IncludeSQL', Type: 'Input', Value: true },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Chart' },
                ],
                provider
            );
            const res = await new SearchQueryCatalogAction().Run(params);

            expect(res.Success).toBe(true);
            const results = params.Params.find((p) => p.Name === 'Results')?.Value as Array<Record<string, unknown>>;
            expect(results).toHaveLength(1);
            expect(results[0]['QueryID']).toBe('Q-OPEN');
            expect(results[0]['ViewType']).toBe('Chart');
            expect(results[0]['SQL']).toBeUndefined(); // FLS-restricted on MJ: Queries for intern
            expect(JSON.stringify(results)).not.toContain('Secret Payroll');
            expect(JSON.stringify(results)).not.toContain('Salary');
        });
    });
});
