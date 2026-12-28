import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    EntityInfo,
    FieldPermissionAccess,
    type EntitySearchResult,
    type IMetadataProvider,
    type RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import type { MJUserViewEntityExtended, MJViewTypeEntity } from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';

const { runViewMock, searchEntityMock } = vi.hoisted(() => ({
    runViewMock: vi.fn(),
    searchEntityMock: vi.fn(),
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

import { SearchUserViewsAction, type UserViewSearchResultDTO } from '../custom/views/search-user-views.action';

const HR_ROLE_ID = 'A0000000-0000-0000-0000-000000000001';
const INTERN_ROLE_ID = 'A0000000-0000-0000-0000-000000000003';
const DENIED_ROLE_ID = 'A0000000-0000-0000-0000-000000000009';
const EMPLOYEES_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const USER_VIEWS_ENTITY_ID = 'E0000000-0000-0000-0000-000000000002';
const SECRET_ENTITY_ID = 'E0000000-0000-0000-0000-000000000003';
const GRID_VT_ID = 'VT000000-0000-0000-0000-000000000001';
const GANTT_VT_ID = 'VT000000-0000-0000-0000-000000000002';
const GRAPH_VT_ID = 'VT000000-0000-0000-0000-000000000003';

function makeUser(id: string, roleIds: string[]): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: 'User',
        UserRoles: roleIds.map((RoleID) => ({ UserID: id, RoleID, Role: `Role-${RoleID}` })),
    });
}

function makeEmployeesEntity(): EntityInfo {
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
            { ID: 'f-id', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, DefaultInView: false, EntityFieldPermissions: perms('f-id', both) },
            { ID: 'f-name', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', DefaultInView: true, EntityFieldPermissions: perms('f-name', both) },
            { ID: 'f-salary', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 3, Name: 'Salary', Type: 'money', DefaultInView: true, EntityFieldPermissions: perms('f-salary', [HR_ROLE_ID]) },
            { ID: 'f-dept', EntityID: EMPLOYEES_ENTITY_ID, Sequence: 4, Name: 'Department', Type: 'nvarchar', DefaultInView: true, EntityFieldPermissions: perms('f-dept', both) },
        ],
    });
}

function makeUserViewsEntity(): EntityInfo {
    return new EntityInfo({
        ID: USER_VIEWS_ENTITY_ID,
        Name: 'MJ: User Views',
        SchemaName: '__mj',
        BaseTable: 'UserView',
        BaseView: 'vwUserViews',
        Permissions: [
            { EntityID: USER_VIEWS_ENTITY_ID, RoleID: HR_ROLE_ID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            { EntityID: USER_VIEWS_ENTITY_ID, RoleID: INTERN_ROLE_ID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            { EntityID: USER_VIEWS_ENTITY_ID, RoleID: DENIED_ROLE_ID, CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        ],
        Fields: [],
    });
}

function makeSecretEntity(): EntityInfo {
    return new EntityInfo({
        ID: SECRET_ENTITY_ID,
        Name: 'Secrets',
        SchemaName: 'dbo',
        BaseTable: 'Secret',
        BaseView: 'vwSecrets',
        Permissions: [
            { EntityID: SECRET_ENTITY_ID, RoleID: HR_ROLE_ID, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            { EntityID: SECRET_ENTITY_ID, RoleID: INTERN_ROLE_ID, CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        ],
        Fields: [],
    });
}

function makeMockView(overrides: Partial<MJUserViewEntityExtended> & { ThrowOnUserCanView?: boolean }): MJUserViewEntityExtended {
    const view: Record<string, unknown> = {
        ID: 'V-1',
        Name: 'Default View',
        Description: 'Employee directory view',
        EntityID: EMPLOYEES_ENTITY_ID,
        Entity: 'Employees',
        UserID: 'owner-user',
        ViewTypeID: GRID_VT_ID,
        IsShared: false,
        IsDefault: false,
        SmartFilterPrompt: null,
        GridState: null,
        GridStateObject: null,
        SortState: null,
        SortStateObject: null,
        FilterState: null,
        FilterStateObject: null,
        DisplayState: null,
        DisplayStateObject: null,
        ContextCurrentUser: null,
        ...overrides,
    };
    if (overrides.ThrowOnUserCanView) {
        Object.defineProperty(view, 'UserCanView', {
            get() {
                throw new Error('ResourcePermissionEngine not initialized');
            },
        });
    } else if (!('UserCanView' in overrides)) {
        view['UserCanView'] = false;
    }
    return view as unknown as MJUserViewEntityExtended;
}

function makeProvider(entities: EntityInfo[]): IMetadataProvider {
    return {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
        SearchEntity: searchEntityMock,
    } as unknown as IMetadataProvider;
}

function makeParams(
    user: UserInfo | undefined,
    params: ActionParam[],
    provider: IMetadataProvider
): RunActionParams {
    return {
        Action: { Name: 'Search User Views' },
        ContextUser: user,
        Params: params,
        Filters: [],
        Provider: provider,
    } as unknown as RunActionParams;
}

describe('SearchUserViewsAction', () => {
    const intern = makeUser('intern-1', [INTERN_ROLE_ID]);
    const deniedUser = makeUser('denied-1', [DENIED_ROLE_ID]);
    const hr = makeUser('hr-1', [HR_ROLE_ID]);
    const viewTypes: Partial<MJViewTypeEntity>[] = [
        { ID: GRID_VT_ID, Name: 'Grid' },
        { ID: GANTT_VT_ID, Name: 'Gantt' },
        { ID: GRAPH_VT_ID, Name: 'Graph' },
    ];

    beforeEach(() => {
        runViewMock.mockReset();
        searchEntityMock.mockReset();
        vi.spyOn(AgentUserPolicyEngine.Instance, 'IsActiveExecutingAgentReadOnly').mockReturnValue(false);
    });

    it('rejects missing ContextUser, missing SearchText, and denied MJ: User Views CanRead', async () => {
        const provider = makeProvider([makeEmployeesEntity(), makeUserViewsEntity()]);
        const action = new SearchUserViewsAction();

        const noUserRes = await action.Run(makeParams(undefined, [{ Name: 'SearchText', Type: 'Input', Value: 'employees' }], provider));
        expect(noUserRes.Success).toBe(false);
        expect(noUserRes.ResultCode).toBe('MISSING_CONTEXT_USER');

        const noTextRes = await action.Run(makeParams(intern, [], provider));
        expect(noTextRes.Success).toBe(false);
        expect(noTextRes.ResultCode).toBe('MISSING_PARAMETER');

        const deniedRes = await action.Run(makeParams(deniedUser, [{ Name: 'SearchText', Type: 'Input', Value: 'employees' }], provider));
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.ResultCode).toBe('PERMISSION_DENIED');
    });

    it('enforces owner, ResourcePermission (fail-closed on throw), and target entity CanRead in hybrid search', async () => {
        const views = [
            makeMockView({ ID: 'v-owned', Name: 'My Employee Board', UserID: intern.ID, IsShared: false, UserCanView: false }),
            makeMockView({ ID: 'v-shared-ok', Name: 'Team Employee Gantt', UserID: hr.ID, ViewTypeID: GANTT_VT_ID, IsShared: true, UserCanView: true }),
            makeMockView({ ID: 'v-shared-denied', Name: 'Executive Employee Comp', UserID: hr.ID, IsShared: true, UserCanView: false }),
            makeMockView({ ID: 'v-shared-throw', Name: 'Broken Perm Employee View', UserID: hr.ID, IsShared: true, ThrowOnUserCanView: true }),
            makeMockView({ ID: 'v-private-other', Name: 'Private HR Employee View', UserID: hr.ID, IsShared: false, UserCanView: true }),
            makeMockView({ ID: 'v-secret-entity', Name: 'Secret Employee Link', EntityID: SECRET_ENTITY_ID, UserID: intern.ID, IsShared: true, UserCanView: true }),
        ];

        runViewMock.mockImplementation(async (p: RunViewParams) => {
            if (p.EntityName === 'MJ: View Types') return { Success: true, Results: viewTypes };
            return { Success: true, Results: views };
        });

        const hits: EntitySearchResult[] = views.map((v, i) => ({
            recordId: v.ID,
            primaryKeyValues: { ID: v.ID },
            score: 0.95 - i * 0.05,
            components: { semantic: 0.9, lexical: 0.1 },
        })) as unknown as EntitySearchResult[];
        searchEntityMock.mockResolvedValue(hits);

        const provider = makeProvider([makeEmployeesEntity(), makeUserViewsEntity(), makeSecretEntity()]);
        const params = makeParams(intern, [{ Name: 'SearchText', Type: 'Input', Value: 'employee' }], provider);
        const res = await new SearchUserViewsAction().Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        const results = params.Params.find((p) => p.Name === 'Results')?.Value as UserViewSearchResultDTO[];
        expect(results.map((r) => r.ViewID)).toEqual(['v-owned', 'v-shared-ok']);
        expect(results[0].MatchSource).toBe('hybrid');
        expect(results[1].ViewTypeName).toBe('Gantt');
    });

    it('scrubs FLS-denied Salary from Columns, SortState, FilterState, and DisplayState (incl. Graph/Gantt/Hierarchy)', async () => {
        const sensitiveView = makeMockView({
            ID: 'v-fls',
            Name: 'Employee Org Chart',
            UserID: intern.ID,
            ViewTypeID: GRAPH_VT_ID,
            GridStateObject: {
                columnSettings: [
                    { ID: 'f-name', Name: 'Name', DisplayName: 'Name', hidden: false, orderIndex: 0 },
                    { ID: 'f-salary', Name: 'Salary', DisplayName: 'Salary', hidden: false, orderIndex: 1 },
                ],
            },
            SortStateObject: [{ field: 'Salary', direction: 'desc' }],
            FilterStateObject: { logic: 'and', filters: [{ field: 'Salary', operator: 'gt', value: 100000 }] },
            DisplayStateObject: {
                defaultMode: 'graph',
                viewTypeConfigs: [{ viewTypeId: GRAPH_VT_ID, config: { nodeWeightField: 'Salary', sourceField: 'Name', targetField: 'Department' } }],
            } as unknown as MJUserViewEntityExtended['DisplayStateObject'],
        });

        runViewMock.mockImplementation(async (p: RunViewParams) => {
            if (p.EntityName === 'MJ: View Types') return { Success: true, Results: viewTypes };
            return { Success: true, Results: [sensitiveView] };
        });
        searchEntityMock.mockResolvedValue([
            { recordId: 'v-fls', primaryKeyValues: { ID: 'v-fls' }, score: 0.88, components: { semantic: 0.88 } },
        ]);

        const provider = makeProvider([makeEmployeesEntity(), makeUserViewsEntity()]);
        const params = makeParams(intern, [{ Name: 'SearchText', Type: 'Input', Value: 'org chart' }], provider);
        const res = await new SearchUserViewsAction().Run(params);

        expect(res.Success).toBe(true);
        const serialized = JSON.stringify(params.Params.find((p) => p.Name === 'Results')?.Value);
        expect(serialized).not.toContain('Salary');
        const results = params.Params.find((p) => p.Name === 'Results')?.Value as UserViewSearchResultDTO[];
        expect(results[0].Columns?.map((c) => c.Name)).toEqual(['Name']);
        expect(results[0].SortState).toBeUndefined();
        expect(results[0].FilterState).toBeUndefined();
        expect(results[0].DisplayState).toBeUndefined();
    });

    it('falls back to lexical ranking when SearchEntity throws and supports ViewTypeName and Scope filters', async () => {
        const views = [
            makeMockView({ ID: 'v-mine-grid', Name: 'Roadmap Grid', UserID: intern.ID, ViewTypeID: GRID_VT_ID, IsShared: false }),
            makeMockView({ ID: 'v-shared-gantt', Name: 'Roadmap Gantt Schedule', UserID: hr.ID, ViewTypeID: GANTT_VT_ID, IsShared: true, UserCanView: true }),
        ];
        runViewMock.mockImplementation(async (p: RunViewParams) => {
            if (p.EntityName === 'MJ: View Types') return { Success: true, Results: viewTypes };
            return { Success: true, Results: views };
        });
        searchEntityMock.mockRejectedValue(new Error('vector index offline'));

        const provider = makeProvider([makeEmployeesEntity(), makeUserViewsEntity()]);
        const params = makeParams(
            intern,
            [
                { Name: 'SearchText', Type: 'Input', Value: 'roadmap' },
                { Name: 'ViewTypeName', Type: 'Input', Value: 'Gantt' },
                { Name: 'Scope', Type: 'Input', Value: 'shared' },
            ],
            provider
        );
        const res = await new SearchUserViewsAction().Run(params);

        expect(res.Success).toBe(true);
        expect(params.Params.find((p) => p.Name === 'SearchMethod')?.Value).toBe('lexical-fallback');
        const results = params.Params.find((p) => p.Name === 'Results')?.Value as UserViewSearchResultDTO[];
        expect(results.map((r) => r.ViewID)).toEqual(['v-shared-gantt']);
    });
});
