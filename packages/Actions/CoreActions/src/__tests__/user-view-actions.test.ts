import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionType,
    EntityUserPermissionInfo,
    FieldPermissionAccess,
    IMetadataProvider,
    RunViewParams,
    UserInfo,
    UserRoleInfo,
} from '@memberjunction/core';
import {
    MJUserViewEntityExtended,
    MJUserViewEntity_IDisplayState,
    MJUserViewEntity_IFilterState,
    MJUserViewEntity_IGridState,
    MJUserViewEntity_ISortStateItem,
    MJViewTypeEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine, type OpenResourceCommand } from '@memberjunction/ai-core-plus';
import { CopyScalarsAndArrays, UUIDsEqual } from '@memberjunction/global';
import type { UserViewDraftSpec, UserViewListItemDTO, UserViewOutputParamValue } from '../custom/views/base-user-view.action';
import type { UserViewJsonValue } from '../custom/views/user-view-validation';

interface MockDryRunRow {
    ID: string;
    Name?: string;
}

interface MockRunViewResult {
    Success: boolean;
    Results?: Array<Partial<MJViewTypeEntity> | MockViewStub | MockDryRunRow>;
    TotalRowCount?: number;
    ErrorMessage?: string;
}

interface MockActionContext {
    AgentID?: string;
    ToolPolicy?: string;
}

interface MetadataSyncInfo {
    lastModified?: string;
    checksum?: string;
}

const { runViewMock } = vi.hoisted(() => ({
    runViewMock: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public RunView(params: RunViewParams, contextUser?: UserInfo): Promise<MockRunViewResult> {
            return runViewMock(params, contextUser);
        }
    }
    return {
        ...actual,
        LogError: vi.fn(),
        RunView: MockRunView,
    };
});

import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { CreateUserViewAction } from '../custom/views/create-user-view.action';
import { UpdateUserViewAction } from '../custom/views/update-user-view.action';
import { ListUserViewsAction } from '../custom/views/list-user-views.action';
import { GetViewTypeSchemaAction } from '../custom/views/get-view-type-schema.action';
import { CheckWhereClauseForDeniedFields, CollectDeniedReadFieldNames } from '../custom/views/user-view-validation';

const HR_ROLE_ID = 'A0000000-0000-0000-0000-000000000001';
const INTERN_ROLE_ID = 'A0000000-0000-0000-0000-000000000003';
const DENIED_ROLE_ID = 'A0000000-0000-0000-0000-000000000009';
const EMPLOYEES_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const USER_VIEWS_ENTITY_ID = 'E0000000-0000-0000-0000-000000000002';
const SECRET_ENTITY_ID = 'E0000000-0000-0000-0000-000000000003';
const GRID_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000001';
const CARDS_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000002';
const TIMELINE_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000003';
const KANBAN_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000004';
const CHART_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000005';
const PIVOT_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000006';
const MAP_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000007';
const CALENDAR_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000008';
const CLUSTER_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000009';
const TAGCLOUD_VIEW_TYPE_ID = 'VT000000-0000-0000-0000-000000000010';
const AGENT_ID = 'AG000000-0000-0000-0000-000000000001';

function buildUser(
    id: string,
    roleIds: string[],
    type: 'User' | 'Owner' = 'User'
): UserInfo {
    const user = new UserInfo(null, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: roleIds.map((RoleID) => ({ UserID: id, RoleID, Role: `Role-${RoleID}` })),
    });
    return user;
}

function buildEmployeesEntity(): EntityInfo {
    const both = [HR_ROLE_ID, INTERN_ROLE_ID];
    const permsFor = (fieldId: string, roles: string[]) =>
        roles.map((roleId, i) => ({
            ID: `${fieldId}-perm-${i}`,
            EntityFieldID: fieldId,
            RoleID: roleId,
            ReadAccess: FieldPermissionAccess.Allow,
            UpdateAccess: FieldPermissionAccess.Allow,
            CreateAccess: FieldPermissionAccess.Allow,
        }));

    const field = (id: string, seq: number, name: string, type: string, roles: string[], defaultInView = true) => ({
        ID: id,
        EntityID: EMPLOYEES_ENTITY_ID,
        Sequence: seq,
        Name: name,
        DisplayName: name,
        Entity: 'Employees',
        Type: type,
        AllowUpdateAPI: true,
        AllowsNull: true,
        DefaultInView: defaultInView,
        DefaultColumnWidth: 150,
        EntityFieldPermissions: permsFor(id, roles),
    });

    const entity = new EntityInfo({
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
            CanCreate: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: true,
        })),
        Fields: [
            { ...field('f-id', 1, 'ID', 'uniqueidentifier', both, false), IsPrimaryKey: true, AllowsNull: false },
            field('f-name', 2, 'Name', 'nvarchar', both, true),
            field('f-dept', 3, 'Department', 'nvarchar', both, true),
            field('f-salary', 4, 'Salary', 'money', [HR_ROLE_ID], true),
            field('f-hiredate', 5, 'HireDate', 'datetime', both, true),
        ],
    });
    return entity;
}

function buildSecretEntity(): EntityInfo {
    return new EntityInfo({
        ID: SECRET_ENTITY_ID,
        Name: 'MJ: Secret Audits',
        SchemaName: '__mj',
        BaseTable: 'SecretAudit',
        BaseView: 'vwSecretAudits',
        Permissions: [
            {
                EntityID: SECRET_ENTITY_ID,
                RoleID: HR_ROLE_ID,
                CanCreate: true,
                CanRead: true,
                CanUpdate: true,
                CanDelete: false,
            },
        ],
        Fields: [
            { ID: 'sf-1', EntityID: SECRET_ENTITY_ID, Sequence: 1, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
            { ID: 'sf-2', EntityID: SECRET_ENTITY_ID, Sequence: 2, Name: 'Summary', Type: 'nvarchar', DefaultInView: true },
        ],
    });
}

function buildUserViewsEntityInfo(): EntityInfo {
    const allowedRoles = [HR_ROLE_ID, INTERN_ROLE_ID];
    return new EntityInfo({
        ID: USER_VIEWS_ENTITY_ID,
        Name: 'MJ: User Views',
        SchemaName: '__mj',
        BaseTable: 'UserView',
        BaseView: 'vwUserViews',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Permissions: allowedRoles.map((RoleID) => ({
            EntityID: USER_VIEWS_ENTITY_ID,
            RoleID,
            CanCreate: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: true,
        })),
        Fields: [
            { ID: 'uv-id', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 1, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
            { ID: 'uv-user', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 2, Name: 'UserID', Type: 'uniqueidentifier' },
            { ID: 'uv-entity', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 3, Name: 'EntityID', Type: 'uniqueidentifier' },
            { ID: 'uv-name', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 4, Name: 'Name', Type: 'nvarchar' },
            { ID: 'uv-desc', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 5, Name: 'Description', Type: 'nvarchar' },
            { ID: 'uv-cat', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 6, Name: 'CategoryID', Type: 'uniqueidentifier' },
            { ID: 'uv-shared', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 7, Name: 'IsShared', Type: 'bit' },
            { ID: 'uv-default', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 8, Name: 'IsDefault', Type: 'bit' },
            { ID: 'uv-vt', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 9, Name: 'ViewTypeID', Type: 'uniqueidentifier' },
            { ID: 'uv-grid', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 10, Name: 'GridState', Type: 'nvarchar' },
            { ID: 'uv-filter', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 11, Name: 'FilterState', Type: 'nvarchar' },
            { ID: 'uv-sort', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 12, Name: 'SortState', Type: 'nvarchar' },
            { ID: 'uv-display', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 13, Name: 'DisplayState', Type: 'nvarchar' },
            { ID: 'uv-custom', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 14, Name: 'CustomWhereClause', Type: 'bit' },
            { ID: 'uv-where', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 15, Name: 'WhereClause', Type: 'nvarchar' },
            { ID: 'uv-smart-en', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 16, Name: 'SmartFilterEnabled', Type: 'bit' },
            { ID: 'uv-smart-pr', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 17, Name: 'SmartFilterPrompt', Type: 'nvarchar' },
            { ID: 'uv-smart-wh', EntityID: USER_VIEWS_ENTITY_ID, Sequence: 18, Name: 'SmartFilterWhereClause', Type: 'nvarchar' },
        ],
    });
}

interface MockViewStub {
    ID: string;
    UserID: string;
    EntityID: string;
    Name: string;
    Description: string | null;
    CategoryID: string | null;
    IsShared: boolean;
    IsDefault: boolean;
    ViewTypeID: string | null;
    GridState: string | null;
    FilterState: string | null;
    SortState: string | null;
    DisplayState: string | null;
    CustomWhereClause: boolean;
    WhereClause: string | null;
    SmartFilterEnabled: boolean;
    SmartFilterPrompt: string | null;
    SmartFilterWhereClause: string | null;
    GridStateObject: MJUserViewEntity_IGridState | null;
    FilterStateObject: MJUserViewEntity_IFilterState | null;
    SortStateObject: MJUserViewEntity_ISortStateItem[] | null;
    DisplayStateObject: MJUserViewEntity_IDisplayState | null;
    UserCanEdit: boolean;
    UserCanView: boolean;
    LatestResult: { CompleteMessage: string } | null;
    NewRecord: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
}

function makeMockViewEntity(initial: Partial<MockViewStub> = {}, saveResult = true): MockViewStub {
    const stub: MockViewStub = {
        ID: initial.ID ?? '11111111-1111-4111-8111-111111111111',
        UserID: initial.UserID ?? '',
        EntityID: initial.EntityID ?? '',
        Name: initial.Name ?? '',
        Description: initial.Description ?? null,
        CategoryID: initial.CategoryID ?? null,
        IsShared: initial.IsShared ?? false,
        IsDefault: initial.IsDefault ?? false,
        ViewTypeID: initial.ViewTypeID ?? null,
        GridState: initial.GridState ?? null,
        FilterState: initial.FilterState ?? null,
        SortState: initial.SortState ?? null,
        DisplayState: initial.DisplayState ?? null,
        CustomWhereClause: initial.CustomWhereClause ?? false,
        WhereClause: initial.WhereClause ?? null,
        SmartFilterEnabled: initial.SmartFilterEnabled ?? false,
        SmartFilterPrompt: initial.SmartFilterPrompt ?? null,
        SmartFilterWhereClause: initial.SmartFilterWhereClause ?? null,
        GridStateObject: null,
        FilterStateObject: null,
        SortStateObject: null,
        DisplayStateObject: null,
        UserCanEdit: initial.UserCanEdit ?? true,
        UserCanView: initial.UserCanView ?? true,
        LatestResult: null,
        NewRecord: vi.fn(),
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => {
            if (stub.GridStateObject) stub.GridState = JSON.stringify(stub.GridStateObject);
            if (stub.FilterStateObject) stub.FilterState = JSON.stringify(stub.FilterStateObject);
            if (stub.SortStateObject) stub.SortState = JSON.stringify(stub.SortStateObject);
            if (stub.DisplayStateObject) stub.DisplayState = JSON.stringify(stub.DisplayStateObject);
            return saveResult;
        }),
    };
    return stub;
}

function makeProvider(entities: EntityInfo[], viewStubFactory: () => MockViewStub): IMetadataProvider {
    const getEntityObject: IMetadataProvider['GetEntityObject'] = async <T>(_entityName: string) =>
        viewStubFactory() as never as T;
    const providerStub: Partial<IMetadataProvider> = {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.trim().toLowerCase() === name.trim().toLowerCase()),
        GetEntityObject: getEntityObject,
    };
    return providerStub as IMetadataProvider;
}

function makeRunParams(
    actionName: string,
    contextUser: UserInfo | null | undefined,
    inputParams: ActionParam[],
    provider?: IMetadataProvider,
    context?: MockActionContext
): RunActionParams {
    const params: RunActionParams = {
        Action: { ID: 'act-1', Name: actionName } as RunActionParams['Action'],
        ContextUser: contextUser as UserInfo,
        Filters: [],
        Params: inputParams,
        ...(context ? { Context: context } : {}),
    };
    if (provider) {
        (params as { Provider?: IMetadataProvider }).Provider = provider;
    }
    return params;
}

function getOutput(params: RunActionParams, name: string): UserViewOutputParamValue | undefined {
    return params.Params.find((p) => p.Name.toLowerCase() === name.toLowerCase())?.Value as
        | UserViewOutputParamValue
        | undefined;
}

function setupDefaultRunView(dryRunOverride?: (p: RunViewParams) => MockRunViewResult, seededViews: MockViewStub[] = []): void {
    const viewTypes: Partial<MJViewTypeEntity>[] = [
        { ID: GRID_VIEW_TYPE_ID, Name: 'Grid', DisplayName: 'Grid', DriverClass: 'GridViewType', IsActive: true },
        { ID: CARDS_VIEW_TYPE_ID, Name: 'Cards', DisplayName: 'Cards', DriverClass: 'CardsViewType', IsActive: true },
        { ID: TIMELINE_VIEW_TYPE_ID, Name: 'Timeline', DisplayName: 'Timeline', DriverClass: 'TimelineViewType', IsActive: true },
        { ID: KANBAN_VIEW_TYPE_ID, Name: 'Kanban', DisplayName: 'Kanban', DriverClass: 'KanbanViewType', IsActive: true },
        { ID: CHART_VIEW_TYPE_ID, Name: 'Chart', DisplayName: 'Chart', DriverClass: 'ChartViewType', IsActive: true },
        { ID: PIVOT_VIEW_TYPE_ID, Name: 'Pivot', DisplayName: 'Pivot', DriverClass: 'PivotViewType', IsActive: true },
        { ID: MAP_VIEW_TYPE_ID, Name: 'Map', DisplayName: 'Map', DriverClass: 'MapViewType', IsActive: true },
        { ID: CALENDAR_VIEW_TYPE_ID, Name: 'Calendar', DisplayName: 'Calendar', DriverClass: 'CalendarViewType', IsActive: true },
        { ID: CLUSTER_VIEW_TYPE_ID, Name: 'Cluster', DisplayName: 'Cluster', DriverClass: 'ClusterViewType', IsActive: true },
        { ID: TAGCLOUD_VIEW_TYPE_ID, Name: 'TagCloud', DisplayName: 'Tag Cloud', DriverClass: 'TagCloudViewType', IsActive: true },
    ];
    runViewMock.mockImplementation(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: View Types') {
            return { Success: true, Results: viewTypes, TotalRowCount: viewTypes.length };
        }
        if (params.EntityName === 'MJ: User Views') {
            return { Success: true, Results: seededViews, TotalRowCount: seededViews.length };
        }
        if (dryRunOverride) {
            return dryRunOverride(params);
        }
        return { Success: true, Results: [{ ID: 'row-1', Name: 'Ada' }], TotalRowCount: 42 };
    });
}

describe('Query Builder MJ: User Views CoreActions', () => {
    const hrUser = buildUser('user-hr-1', [HR_ROLE_ID]);
    const internUser = buildUser('user-intern-1', [INTERN_ROLE_ID]);
    const ownerUser = buildUser('user-owner-1', [HR_ROLE_ID], 'Owner');
    const deniedUser = buildUser('user-denied-1', [DENIED_ROLE_ID]);

    beforeEach(() => {
        runViewMock.mockReset();
        AgentUserPolicyEngine.Instance.ClearCache();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        AgentUserPolicyEngine.Instance.ClearCache();
    });

    it('declares AuthorizesCaller = true directly on all 3 User View actions', () => {
        expect(Object.getOwnPropertyDescriptor(CreateUserViewAction, 'AuthorizesCaller')?.value).toBe(true);
        expect(Object.getOwnPropertyDescriptor(UpdateUserViewAction, 'AuthorizesCaller')?.value).toBe(true);
        expect(Object.getOwnPropertyDescriptor(ListUserViewsAction, 'AuthorizesCaller')?.value).toBe(true);
        expect(BaseAction.AuthorizesCaller).toBe(false);
    });

    it('fails closed with MISSING_CONTEXT_USER when ContextUser is absent', async () => {
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => makeMockViewEntity());
        const createRes = await new CreateUserViewAction().Run(
            makeRunParams('Create User View', null, [{ Name: 'Name', Type: 'Input', Value: 'V1' }], provider)
        );
        const updateRes = await new UpdateUserViewAction().Run(
            makeRunParams('Update User View', undefined, [{ Name: 'ViewID', Type: 'Input', Value: 'v-1' }], provider)
        );
        const listRes = await new ListUserViewsAction().Run(
            makeRunParams('List User Views', null, [], provider)
        );

        expect(createRes.ResultCode).toBe('MISSING_CONTEXT_USER');
        expect(updateRes.ResultCode).toBe('MISSING_CONTEXT_USER');
        expect(listRes.ResultCode).toBe('MISSING_CONTEXT_USER');
        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('enforces target entity CanRead and MJ: User Views entity permissions via threaded params.Provider', async () => {
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        const deniedCreate = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                deniedUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Denied View' },
                ],
                provider
            )
        );
        expect(deniedCreate.Success).toBe(false);
        expect(deniedCreate.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // User has MJ: User Views Create, but lacks CanRead on MJ: Secret Audits
        const secretProvider = makeProvider(
            [buildSecretEntity(), buildUserViewsEntityInfo()],
            () => viewStub
        );
        const deniedEntityRead = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                internUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'MJ: Secret Audits' },
                    { Name: 'Name', Type: 'Input', Value: 'Secret View' },
                ],
                secretProvider
            )
        );
        expect(deniedEntityRead.Success).toBe(false);
        expect(deniedEntityRead.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();
    });

    it('enforces UI: Own Rows by UserID on Update User View even for shared views', async () => {
        const existingOtherView = makeMockViewEntity({
            ID: 'V-OTHER-1',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'HR Shared View',
            IsShared: true,
        });
        const provider = makeProvider(
            [buildEmployeesEntity(), buildUserViewsEntityInfo()],
            () => existingOtherView
        );
        setupDefaultRunView();

        const params = makeRunParams(
            'Update User View',
            internUser,
            [
                { Name: 'ViewID', Type: 'Input', Value: 'V-OTHER-1' },
                { Name: 'Name', Type: 'Input', Value: 'Hijacked View' },
            ],
            provider
        );
        const res = await new UpdateUserViewAction().Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('PERMISSION_DENIED');
        expect(res.Message).toContain('Own Rows by UserID');
        expect(existingOtherView.Save).not.toHaveBeenCalled();
    });

    it('enforces owner-only CustomWhereClause and blocks raw WhereClause for non-Owner users', async () => {
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        const nonOwnerCustom = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Custom SQL View' },
                    { Name: 'CustomWhereClause', Type: 'Input', Value: true },
                    { Name: 'WhereClause', Type: 'Input', Value: "Department = 'Engineering'" },
                ],
                provider
            )
        );
        expect(nonOwnerCustom.Success).toBe(false);
        expect(nonOwnerCustom.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        const nonOwnerRawWhere = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Raw SQL View' },
                    { Name: 'WhereClause', Type: 'Input', Value: "Department = 'Engineering'" },
                ],
                provider
            )
        );
        expect(nonOwnerRawWhere.Success).toBe(false);
        expect(nonOwnerRawWhere.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        const ownerRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                ownerUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Owner Custom SQL View' },
                    { Name: 'CustomWhereClause', Type: 'Input', Value: true },
                    { Name: 'WhereClause', Type: 'Input', Value: "Department = 'Engineering'" },
                ],
                provider
            )
        );
        expect(ownerRes.Success).toBe(true);
        expect(viewStub.CustomWhereClause).toBe(true);
        expect(viewStub.WhereClause).toBe("Department = 'Engineering'");
        expect(viewStub.Save).toHaveBeenCalledTimes(1);
    });

    it('blocks FLS GetDeniedReadFields across Columns, SortBy, FilterStateJson, and DisplayStateJson, and scrubs defaults', async () => {
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        // 1. Denied field in Columns
        const colDenied = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                internUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Leak Columns' },
                    { Name: 'Columns', Type: 'Input', Value: ['Name', 'Salary'] },
                ],
                provider
            )
        );
        expect(colDenied.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // 2. Denied field in SortBy
        const sortDenied = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                internUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Leak Sort' },
                    { Name: 'SortBy', Type: 'Input', Value: [{ field: 'Salary', direction: 'desc' }] },
                ],
                provider
            )
        );
        expect(sortDenied.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // 3. Denied field in FilterStateJson (nested)
        const filterDenied = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                internUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Leak Filter' },
                    {
                        Name: 'FilterStateJson',
                        Type: 'Input',
                        Value: JSON.stringify({
                            logic: 'and',
                            filters: [
                                {
                                    logic: 'or',
                                    filters: [{ field: 'Salary', operator: 'gt', value: 100000 }],
                                },
                            ],
                        }),
                    },
                ],
                provider
            )
        );
        expect(filterDenied.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // 4. Denied field in DisplayStateJson
        const displayDenied = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                internUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Leak Display' },
                    {
                        Name: 'DisplayStateJson',
                        Type: 'Input',
                        Value: {
                            defaultMode: 'timeline',
                            timeline: { dateFieldName: 'HireDate' },
                            viewTypeConfigs: [{ viewTypeId: TIMELINE_VIEW_TYPE_ID, config: { colorField: 'Salary' } }],
                        },
                    },
                ],
                provider
            )
        );
        expect(displayDenied.ResultCode).toBe('PERMISSION_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // 5. Omitting Columns scrubs Salary from DefaultInView columns for internUser
        const scrubbedRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                internUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Safe Default View' },
                ],
                provider
            )
        );
        expect(scrubbedRes.Success).toBe(true);
        const colNames = (viewStub.GridStateObject?.columnSettings as Array<{ Name: string }>).map((c) => c.Name);
        expect(colNames).toContain('Name');
        expect(colNames).toContain('Department');
        expect(colNames).not.toContain('Salary');
    });

    it('runs mandatory dry-run RunView (MaxRows: 1) before .Save() and aborts with INVALID_FILTER on failure', async () => {
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);

        // Dry-run fails -> must abort .Save() and return INVALID_FILTER
        setupDefaultRunView(() => ({
            Success: false,
            ErrorMessage: 'Incorrect syntax near filter predicate',
        }));

        const failedParams = makeRunParams(
            'Create User View',
            hrUser,
            [
                { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                { Name: 'Name', Type: 'Input', Value: 'Broken Filter View' },
                {
                    Name: 'FilterStateJson',
                    Type: 'Input',
                    Value: { logic: 'and', filters: [{ field: 'Department', operator: 'eq', value: 'R&D' }] },
                },
                { Name: 'SortBy', Type: 'Input', Value: 'Name DESC' },
            ],
            provider
        );
        const failedRes = await new CreateUserViewAction().Run(failedParams);
        expect(failedRes.Success).toBe(false);
        expect(failedRes.ResultCode).toBe('INVALID_FILTER');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // Verify dry-run RunView probe arguments (MaxRows: 1, ExtraFilter, OrderBy)
        const dryRunCall = runViewMock.mock.calls.find(([rvParams]) => rvParams.EntityName === 'Employees')?.[0] as RunViewParams;
        expect(dryRunCall.MaxRows).toBe(1);
        expect(dryRunCall.OrderBy).toBe('Name DESC');
        expect(dryRunCall.ExtraFilter).toContain('Department');

        // Also test dry-run failure on Update User View aborts .Save()
        const existingView = makeMockViewEntity({
            ID: 'V-EXIST-1',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Existing View',
        });
        const updateProvider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => existingView);
        const updateFailRes = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                hrUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-EXIST-1' },
                    {
                        Name: 'FilterStateJson',
                        Type: 'Input',
                        Value: { logic: 'and', filters: [{ field: 'Name', operator: 'startswith', value: 'A' }] },
                    },
                ],
                updateProvider
            )
        );
        expect(updateFailRes.Success).toBe(false);
        expect(updateFailRes.ResultCode).toBe('INVALID_FILTER');
        expect(existingView.Save).not.toHaveBeenCalled();
    });

    it('enforces read-only agent policy ceiling, refuses .Save(), emits DraftViewSpec, and allows List User Views', async () => {
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);
        const ownedView = makeMockViewEntity({
            ID: 'V-OWNED-1',
            UserID: internUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Intern View',
            ViewTypeID: CARDS_VIEW_TYPE_ID,
            GridState: JSON.stringify({
                columnSettings: [{ Name: 'Name' }, { Name: 'Salary' }],
            }),
        });
        setupDefaultRunView(undefined, [ownedView]);

        // 1. Read-only ToolPolicy on params.Context
        const createReadOnlyParams = makeRunParams(
            'Create User View',
            internUser,
            [
                { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                { Name: 'Name', Type: 'Input', Value: 'Draft View' },
                { Name: 'ViewTypeName', Type: 'Input', Value: 'Cards' },
            ],
            provider,
            { AgentID: AGENT_ID, ToolPolicy: 'read-only' }
        );
        const createBlocked = await new CreateUserViewAction().Run(createReadOnlyParams);
        expect(createBlocked.Success).toBe(false);
        expect(createBlocked.ResultCode).toBe('POLICY_DENIED');
        expect(viewStub.Save).not.toHaveBeenCalled();
        const draftSpec = getOutput(createReadOnlyParams, 'DraftViewSpec') as UserViewDraftSpec;
        expect(draftSpec).toBeDefined();
        expect(draftSpec.EntityName).toBe('Employees');
        expect(draftSpec.Name).toBe('Draft View');
        expect((draftSpec.Columns ?? []).map((c) => c.Name)).not.toContain('Salary');

        // 2. Async-local executing agent read-only ceiling
        const updateReadOnlyParams = makeRunParams(
            'Update User View',
            internUser,
            [
                { Name: 'ViewID', Type: 'Input', Value: 'V-OWNED-1' },
                { Name: 'Name', Type: 'Input', Value: 'Renamed Draft' },
            ],
            makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => ownedView),
            { AgentID: AGENT_ID }
        );
        const updateBlocked = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext<ActionResultSimple>(
            AGENT_ID,
            () => new UpdateUserViewAction().Run(updateReadOnlyParams),
            undefined,
            'read-only'
        );
        expect(updateBlocked.Success).toBe(false);
        expect(updateBlocked.ResultCode).toBe('POLICY_DENIED');
        expect(ownedView.Save).not.toHaveBeenCalled();
        expect(getOutput(updateReadOnlyParams, 'DraftViewSpec')).toBeDefined();

        // 3. List User Views remains permitted under read-only ceiling and scrubs Salary
        const listParams = makeRunParams(
            'List User Views',
            internUser,
            [{ Name: 'EntityName', Type: 'Input', Value: 'Employees' }],
            provider,
            { AgentID: AGENT_ID, ToolPolicy: 'read-only' }
        );
        const listRes = await new ListUserViewsAction().Run(listParams);
        expect(listRes.Success).toBe(true);
        const views = getOutput(listParams, 'Views') as UserViewListItemDTO[];
        expect(views).toHaveLength(1);
        expect(views[0].ViewID).toBe('V-OWNED-1');
        expect(views[0].ViewTypeName).toBe('Cards');
        expect(views[0].Columns?.map((c) => c.Name)).toEqual(['Name']);
        expect(views[0].DeepLinkUrl).toBe('/app/data-explorer?entity=Employees&viewId=V-OWNED-1');
        expect(views[0].DirectViewUrl).toBe('/resource/view/V-OWNED-1');
    });

    it('emits DeepLinkUrl, DirectViewUrl, OpenResourceCommand, ViewTypeName, and SampleTotalRowCount cleanly', async () => {
        const viewStub = makeMockViewEntity({ ID: 'AA11BB22-CC33-4DD4-8EE5-FF6677889900' });
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        const createParams = makeRunParams(
            'Create User View',
            hrUser,
            [
                { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                { Name: 'Name', Type: 'Input', Value: 'Engineering Roster' },
                { Name: 'ViewTypeName', Type: 'Input', Value: 'Cards' },
                { Name: 'Columns', Type: 'Input', Value: ['Name', 'Department', 'Salary'] },
            ],
            provider
        );
        const res = await new CreateUserViewAction().Run(createParams);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(getOutput(createParams, 'ViewID')).toBe('AA11BB22-CC33-4DD4-8EE5-FF6677889900');
        expect(getOutput(createParams, 'ViewName')).toBe('Engineering Roster');
        expect(getOutput(createParams, 'EntityName')).toBe('Employees');
        expect(getOutput(createParams, 'ViewTypeName')).toBe('Cards');
        expect(getOutput(createParams, 'SampleTotalRowCount')).toBe(42);
        expect(getOutput(createParams, 'DeepLinkUrl')).toBe(
            '/app/data-explorer?entity=Employees&viewId=AA11BB22-CC33-4DD4-8EE5-FF6677889900'
        );
        expect(getOutput(createParams, 'DirectViewUrl')).toBe(
            '/resource/view/AA11BB22-CC33-4DD4-8EE5-FF6677889900'
        );

        const cmd = getOutput(createParams, 'OpenResourceCommand') as OpenResourceCommand;
        expect(cmd).toEqual({
            type: 'open:resource',
            label: 'Open "Engineering Roster" View',
            icon: 'fa-solid fa-table-columns',
            resourceType: 'View',
            entityName: 'Employees',
            resourceId: 'AA11BB22-CC33-4DD4-8EE5-FF6677889900',
            mode: 'view',
            parameters: {
                entity: 'Employees',
                viewId: 'AA11BB22-CC33-4DD4-8EE5-FF6677889900',
                deepLinkUrl: '/app/data-explorer?entity=Employees&viewId=AA11BB22-CC33-4DD4-8EE5-FF6677889900',
                directViewUrl: '/resource/view/AA11BB22-CC33-4DD4-8EE5-FF6677889900',
            },
        });

        // Verify GraphQL CopyScalarsAndArrays serialization parity (plain objects required)
        for (const p of createParams.Params) {
            expect(p.constructor).toBe(Object);
        }
        const serialized = JSON.parse(JSON.stringify(CopyScalarsAndArrays(createParams.Params))) as Record<
            string,
            { Name: string; Value: UserViewJsonValue; Type: string }
        >;
        const serializedList = Object.values(serialized);
        expect(serializedList.some((p) => p.Name === 'DeepLinkUrl')).toBe(true);
        expect(serializedList.some((p) => p.Name === 'OpenResourceCommand')).toBe(true);

        // Unknown ViewTypeName fails cleanly
        const badTypeRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Bad Type' },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Hologram3D' },
                ],
                provider
            )
        );
        expect(badTypeRes.Success).toBe(false);
        expect(badTypeRes.ResultCode).toBe('VIEW_TYPE_NOT_FOUND');
    });

    it('validates declarative metadata files, explicit UUIDs, Query Builder wiring, and prompt decision matrix', () => {
        const repoRoot = path.resolve(__dirname, '../../../../..');
        const actionsPath = path.join(repoRoot, 'metadata/actions/.user-views-actions.json');
        const agentPath = path.join(repoRoot, 'metadata/agents/.query-builder-agent.json');
        const sysPromptPath = path.join(repoRoot, 'metadata/prompts/templates/query-builder/system-prompt.md');
        const stratPromptPath = path.join(repoRoot, 'metadata/prompts/templates/query-builder/query-strategist-prompt.md');

        const actionsJson = JSON.parse(fs.readFileSync(actionsPath, 'utf8')) as Array<{
            fields: { Name: string; DriverClass: string; Config?: { sideEffectLevel?: string } };
            primaryKey?: { ID?: string };
            sync?: MetadataSyncInfo;
            relatedEntities?: {
                'MJ: Action Params'?: Array<{ fields: { Name: string; Type: string }; primaryKey?: { ID?: string }; sync?: MetadataSyncInfo }>;
                'MJ: Action Result Codes'?: Array<{ fields: { ResultCode: string }; primaryKey?: { ID?: string }; sync?: MetadataSyncInfo }>;
            };
        }>;
        expect(actionsJson.map((a) => a.fields.Name)).toEqual([
            'Create User View',
            'Update User View',
            'List User Views',
            'Get View Type Schema',
            'Search User Views',
        ]);
        const uuidRegex = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
        for (const action of actionsJson) {
            expect(action.primaryKey?.ID).toMatch(uuidRegex);
            if (action.sync !== undefined) {
                expect(typeof action.sync.lastModified).toBe('string');
                expect(typeof action.sync.checksum).toBe('string');
            }
            expect(action.fields.DriverClass).toBe(action.fields.Name);
            const expectedLevel =
                action.fields.Name === 'List User Views' ||
                action.fields.Name === 'Get View Type Schema' ||
                action.fields.Name === 'Search User Views'
                    ? 'read'
                    : 'write-recoverable';
            expect(action.fields.Config?.sideEffectLevel).toBe(expectedLevel);
            const paramNames = (action.relatedEntities?.['MJ: Action Params'] ?? []).map((p) => p.fields.Name);
            expect(new Set(paramNames).size).toBe(paramNames.length);
            const codeNames = (action.relatedEntities?.['MJ: Action Result Codes'] ?? []).map((c) => c.fields.ResultCode);
            expect(new Set(codeNames).size).toBe(codeNames.length);
            for (const relList of Object.values(action.relatedEntities ?? {})) {
                for (const child of relList ?? []) {
                    expect(child.primaryKey?.ID).toMatch(uuidRegex);
                    if (child.sync !== undefined) {
                        expect(typeof child.sync.lastModified).toBe('string');
                        expect(typeof child.sync.checksum).toBe('string');
                    }
                }
            }
        }
        const listResultCodes = actionsJson[2].relatedEntities?.['MJ: Action Result Codes']?.map((r) => r.fields.ResultCode);
        expect(listResultCodes).toContain('LIST_FAILED');
        expect(
            actionsJson[0].relatedEntities?.['MJ: Action Params']?.find((p) => p.fields.Name === 'EntityName')?.fields.Type
        ).toBe('Both');
        expect(
            actionsJson[0].relatedEntities?.['MJ: Action Params']?.find((p) => p.fields.Name === 'ViewTypeName')?.fields.Type
        ).toBe('Both');
        expect(
            actionsJson[1].relatedEntities?.['MJ: Action Params']?.find((p) => p.fields.Name === 'ViewID')?.fields.Type
        ).toBe('Both');
        expect(
            actionsJson[0].relatedEntities?.['MJ: Action Params']?.find((p) => p.fields.Name === 'ViewTypeConfigJson')?.fields.Type
        ).toBe('Input');
        expect(
            actionsJson[1].relatedEntities?.['MJ: Action Params']?.find((p) => p.fields.Name === 'ViewTypeConfigJson')?.fields.Type
        ).toBe('Input');
        expect(
            actionsJson[1].relatedEntities?.['MJ: Action Params']?.find((p) => p.fields.Name === 'ViewTypeName')?.fields.Type
        ).toBe('Both');

        const agentJson = JSON.parse(fs.readFileSync(agentPath, 'utf8')) as Array<{
            fields: { TypeConfiguration: { realtime: { directActions: { actionNames: string[] } } } };
            relatedEntities: {
                'MJ: AI Agent Actions': Array<{ fields: { ActionID: string }; primaryKey: { ID: string } }>;
                'MJ: AI Agents': Array<{
                    relatedEntities: {
                        'MJ: AI Agent Actions': Array<{ fields: { ActionID: string }; primaryKey: { ID: string } }>;
                    };
                }>;
            };
        }>;
        const qb = agentJson[0];
        const directNames = qb.fields.TypeConfiguration.realtime.directActions.actionNames;
        expect(directNames).toEqual(
            expect.arrayContaining(['Create User View', 'Update User View', 'List User Views'])
        );
        const qbActionLookups = qb.relatedEntities['MJ: AI Agent Actions'].map((a) => a.fields.ActionID);
        expect(qbActionLookups).toEqual(
            expect.arrayContaining([
                '@lookup:MJ: Actions.Name=Create User View',
                '@lookup:MJ: Actions.Name=Update User View',
                '@lookup:MJ: Actions.Name=List User Views',
            ])
        );
        const strategistActions = qb.relatedEntities['MJ: AI Agents'][0].relatedEntities['MJ: AI Agent Actions'].map(
            (a) => a.fields.ActionID
        );
        expect(strategistActions).toContain('@lookup:MJ: Actions.Name=List User Views');

        const sysPrompt = fs.readFileSync(sysPromptPath, 'utf8');
        const stratPrompt = fs.readFileSync(stratPromptPath, 'utf8');
        expect(sysPrompt).toContain('Create User View');
        expect(sysPrompt).toContain('Update User View');
        expect(sysPrompt).toContain('List User Views');
        expect(sysPrompt).toContain('OpenResourceCommand');
        expect(sysPrompt).toContain('DraftViewSpec');
        expect(stratPrompt).toContain('MJ: User View');
        expect(stratPrompt).toContain('MJ: Query');
        expect(stratPrompt).toContain('List User Views');
    });

    it('normalizes mixed-case DisplayStateJson.defaultMode before saving', async () => {
        const viewStub = makeMockViewEntity({ ID: 'BB11CC22-DD33-4EE4-8FF5-001122334455' });
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        const res = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Cards View' },
                    { Name: 'DisplayStateJson', Type: 'Input', Value: { defaultMode: 'Cards' } },
                ],
                provider
            )
        );
        expect(res.Success).toBe(true);
        expect(viewStub.DisplayStateObject?.defaultMode).toBe('cards');
    });

    it('returns LIST_FAILED when List User Views RunView query fails', async () => {
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => makeMockViewEntity());
        runViewMock.mockImplementation(async () => ({
            Success: false,
            ErrorMessage: 'Simulated query failure',
        }));
        const res = await new ListUserViewsAction().Run(
            makeRunParams('List User Views', hrUser, [], provider)
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('LIST_FAILED');
    });

    it('enforces List User Views RLS isolation, entity CanRead filtering, SearchText, IncludeShared, and FLS FilterState/SortState redaction', async () => {
        const ownedByIntern = makeMockViewEntity({
            ID: 'V-LIST-1',
            UserID: internUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Intern Roster',
            Description: 'Active staff overview',
            IsShared: false,
            ViewTypeID: GRID_VIEW_TYPE_ID,
            GridState: JSON.stringify({ columnSettings: [{ Name: 'Name' }, { Name: 'Department' }] }),
        });
        const sharedWithSalary = makeMockViewEntity({
            ID: 'V-LIST-2',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Compensation Roster',
            Description: 'Includes salary bands',
            IsShared: true,
            ViewTypeID: GRID_VIEW_TYPE_ID,
            GridState: JSON.stringify({ columnSettings: [{ Name: 'Name' }, { Name: 'Salary' }] }),
            SortState: JSON.stringify([{ field: 'Salary', direction: 'desc' }]),
            FilterState: JSON.stringify({ logic: 'and', filters: [{ field: 'Salary', operator: 'gt', value: 50000 }] }),
        });
        const privateOther = makeMockViewEntity({
            ID: 'V-LIST-3',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'HR Private Draft',
            IsShared: false,
            ViewTypeID: GRID_VIEW_TYPE_ID,
        });
        const sharedSecretEntity = makeMockViewEntity({
            ID: 'V-LIST-4',
            UserID: hrUser.ID,
            EntityID: SECRET_ENTITY_ID,
            Name: 'Secret Audit Log',
            IsShared: true,
            ViewTypeID: GRID_VIEW_TYPE_ID,
        });

        setupDefaultRunView(undefined, [ownedByIntern, sharedWithSalary, privateOther, sharedSecretEntity]);
        const provider = makeProvider(
            [buildEmployeesEntity(), buildSecretEntity(), buildUserViewsEntityInfo()],
            () => makeMockViewEntity()
        );

        // Intern sees own view + shared Employees view (with Salary scrubbed from Columns/SortState/FilterState),
        // and does NOT see HR private view or shared Secret Audits view.
        const internParams = makeRunParams('List User Views', internUser, [], provider);
        const internRes = await new ListUserViewsAction().Run(internParams);
        expect(internRes.Success).toBe(true);
        const internViews = getOutput(internParams, 'Views') as UserViewListItemDTO[];
        expect(internViews.map((v) => v.ViewID)).toEqual(['V-LIST-1', 'V-LIST-2']);
        const sharedDtoForIntern = internViews[1];
        expect(sharedDtoForIntern.Columns?.map((c) => c.Name)).toEqual(['Name']);
        expect(sharedDtoForIntern.SortState).toBeUndefined();
        expect(sharedDtoForIntern.FilterState).toBeUndefined();

        // HR user sees shared Compensation Roster with Salary intact in Columns, SortState, and FilterState
        const hrParams = makeRunParams(
            'List User Views',
            hrUser,
            [{ Name: 'SearchText', Type: 'Input', Value: 'compensation' }],
            provider
        );
        const hrRes = await new ListUserViewsAction().Run(hrParams);
        expect(hrRes.Success).toBe(true);
        const hrViews = getOutput(hrParams, 'Views') as UserViewListItemDTO[];
        expect(hrViews.map((v) => v.ViewID)).toEqual(['V-LIST-2']);
        expect(hrViews[0].Columns?.map((c) => c.Name)).toEqual(['Name', 'Salary']);
        expect(hrViews[0].SortState).toEqual([{ field: 'Salary', direction: 'desc' }]);
        expect(hrViews[0].FilterState?.filters).toHaveLength(1);

        // IncludeShared=false restricts ExtraFilter to caller UserID and excludes shared views owned by others
        const ownOnlyParams = makeRunParams(
            'List User Views',
            internUser,
            [{ Name: 'IncludeShared', Type: 'Input', Value: false }],
            provider
        );
        const ownOnlyRes = await new ListUserViewsAction().Run(ownOnlyParams);
        expect(ownOnlyRes.Success).toBe(true);
        const ownOnlyViews = getOutput(ownOnlyParams, 'Views') as UserViewListItemDTO[];
        expect(ownOnlyViews.map((v) => v.ViewID)).toEqual(['V-LIST-1']);
    });

    it('enforces FLS scrubbing, owner CustomWhereClause gate, and VIEW_NOT_FOUND on Update User View', async () => {
        const ownedView = makeMockViewEntity({
            ID: 'V-UPD-1',
            UserID: internUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Original Name',
            ViewTypeID: GRID_VIEW_TYPE_ID,
            GridState: JSON.stringify({
                columnSettings: [{ Name: 'Name' }, { Name: 'Salary' }],
            }),
        });
        const provider = makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => ownedView);
        setupDefaultRunView();

        // 1. Non-owner cannot enable CustomWhereClause on Update User View
        const customSqlBlocked = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                internUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-UPD-1' },
                    { Name: 'CustomWhereClause', Type: 'Input', Value: true },
                    { Name: 'WhereClause', Type: 'Input', Value: "Department = 'Sales'" },
                ],
                provider
            )
        );
        expect(customSqlBlocked.Success).toBe(false);
        expect(customSqlBlocked.ResultCode).toBe('PERMISSION_DENIED');
        expect(ownedView.Save).not.toHaveBeenCalled();

        // 2. FLS-denied field in Update Columns is rejected before .Save()
        const colDenied = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                internUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-UPD-1' },
                    { Name: 'Columns', Type: 'Input', Value: ['Name', 'Salary'] },
                ],
                provider
            )
        );
        expect(colDenied.Success).toBe(false);
        expect(colDenied.ResultCode).toBe('PERMISSION_DENIED');
        expect(ownedView.Save).not.toHaveBeenCalled();

        // 3. Updating Name without Columns scrubs pre-existing denied Salary column from GridState
        const safeUpdate = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                internUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-UPD-1' },
                    { Name: 'Name', Type: 'Input', Value: 'Sanitized Name' },
                ],
                provider
            )
        );
        expect(safeUpdate.Success).toBe(true);
        expect(ownedView.Save).toHaveBeenCalledTimes(1);
        expect((ownedView.GridStateObject?.columnSettings ?? []).map((c) => c.Name)).toEqual(['Name']);

        // 4. Missing view returns VIEW_NOT_FOUND
        const missingView = makeMockViewEntity();
        missingView.Load.mockResolvedValue(false);
        const missingRes = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                internUser,
                [{ Name: 'ViewID', Type: 'Input', Value: 'V-DOES-NOT-EXIST' }],
                makeProvider([buildEmployeesEntity(), buildUserViewsEntityInfo()], () => missingView)
            )
        );
        expect(missingRes.Success).toBe(false);
        expect(missingRes.ResultCode).toBe('VIEW_NOT_FOUND');
    });

    it('validates DisplayStateJson.alternateBaseView usability, WhereClause agent FLS patterns, and SmartFilterPrompt requirement', async () => {
        const employees = buildEmployeesEntity();
        const stubGetAlt = vi.fn((name: string) => {
            if (name === 'ActiveEmployees') {
                return { Name: 'ActiveEmployees', IsUsable: true } as ReturnType<EntityInfo['GetAlternateBaseView']>;
            }
            if (name === 'DisabledEmployees') {
                return { Name: 'DisabledEmployees', IsUsable: false } as ReturnType<EntityInfo['GetAlternateBaseView']>;
            }
            return undefined;
        });
        employees.GetAlternateBaseView = stubGetAlt;

        const viewStub = makeMockViewEntity();
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        // 1. Unusable alternateBaseView fails before .Save()
        const badAltRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Bad Alt Base View' },
                    { Name: 'DisplayStateJson', Type: 'Input', Value: { defaultMode: 'grid', alternateBaseView: 'DisabledEmployees' } },
                ],
                provider
            )
        );
        expect(badAltRes.Success).toBe(false);
        expect(badAltRes.ResultCode).toBe('INVALID_FILTER');
        expect(viewStub.Save).not.toHaveBeenCalled();

        // 2. Usable alternateBaseView is forwarded to dry-run RunView
        const goodAltRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Active Alt Base View' },
                    { Name: 'DisplayStateJson', Type: 'Input', Value: { defaultMode: 'grid', alternateBaseView: 'ActiveEmployees' } },
                ],
                provider
            )
        );
        expect(goodAltRes.Success).toBe(true);
        const altDryRun = runViewMock.mock.calls.find(([rvParams]) => rvParams.AlternateBaseView === 'ActiveEmployees')?.[0] as
            | RunViewParams
            | undefined;
        expect(altDryRun?.AlternateBaseView).toBe('ActiveEmployees');

        // 3. SmartFilterEnabled without SmartFilterPrompt fails with MISSING_PARAMETER
        const smartMissing = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Missing Smart Prompt' },
                    { Name: 'SmartFilterEnabled', Type: 'Input', Value: true },
                ],
                provider
            )
        );
        expect(smartMissing.Success).toBe(false);
        expect(smartMissing.ResultCode).toBe('MISSING_PARAMETER');

        // 4. Owner user cannot smuggle a field into WhereClause when denied by role FLS (internUser) or agent policy
        const internCustomWhereBlocked = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                ownerUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Owner Denied Field SQL' },
                    { Name: 'CustomWhereClause', Type: 'Input', Value: true },
                    { Name: 'WhereClause', Type: 'Input', Value: 'Salary > 150000' },
                ],
                makeProvider([employees, buildUserViewsEntityInfo()], () => viewStub)
            )
        );
        expect(internCustomWhereBlocked.Success).toBe(true);

        // Verify intern-owned WhereClause FLS check via Validate/CheckWhereClauseForDeniedFields when role lacks Salary
        const deniedForIntern = CollectDeniedReadFieldNames(employees, internUser);
        const flsBlockedWhere = CheckWhereClauseForDeniedFields(
            'e.Salary > 150000',
            employees,
            deniedForIntern,
            [],
            ClientClauseScreen.DialectFor(provider),
            makeRunParams('Create User View', internUser, [], provider)
        );
        expect(flsBlockedWhere?.ResultCode).toBe('PERMISSION_DENIED');

        // String literal mentioning 'Salary' must NOT falsely trigger FLS block
        const stringLiteralOk = CheckWhereClauseForDeniedFields(
            "Department = 'Salary'",
            employees,
            deniedForIntern,
            [],
            ClientClauseScreen.DialectFor(provider),
            makeRunParams('Create User View', internUser, [], provider)
        );
        expect(stringLiteralOk).toBeNull();
    });

    it('blocks FLS-denied fields in Chart/Pivot/Kanban DisplayStateJson and preserves active defaultMode keys (F7)', async () => {
        const employees = buildEmployeesEntity();
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        // 1. Denied fields in Chart (seriesField), Pivot (rowFields/columnFields/values/metricFields), Kanban (sortByField/badgeField/cardFields)
        const forbiddenDisplayPayloads: Array<{ label: string; displayState: Record<string, unknown> }> = [
            { label: 'Chart seriesField', displayState: { defaultMode: 'chart', viewTypeConfigs: [{ viewTypeId: 'vt-c', config: { categoryField: 'Department', seriesField: 'Salary' } }] } },
            { label: 'Pivot rowFields', displayState: { defaultMode: 'pivot', viewTypeConfigs: [{ viewTypeId: 'vt-p', config: { rowFields: ['Department', 'Salary'] } }] } },
            { label: 'Pivot columnFields', displayState: { defaultMode: 'pivot', viewTypeConfigs: [{ viewTypeId: 'vt-p', config: { columnFields: ['Salary'] } }] } },
            { label: 'Pivot values', displayState: { defaultMode: 'pivot', viewTypeConfigs: [{ viewTypeId: 'vt-p', config: { values: [{ field: 'Salary', op: 'sum' }] } }] } },
            { label: 'Pivot metricFields', displayState: { defaultMode: 'pivot', viewTypeConfigs: [{ viewTypeId: 'vt-p', config: { metricFields: ['Salary'] } }] } },
            { label: 'Kanban sortByField', displayState: { defaultMode: 'kanban', viewTypeConfigs: [{ viewTypeId: 'vt-k', config: { groupByField: 'Department', sortByField: 'Salary' } }] } },
            { label: 'Kanban badgeField', displayState: { defaultMode: 'kanban', viewTypeConfigs: [{ viewTypeId: 'vt-k', config: { groupByField: 'Department', badgeField: 'Salary' } }] } },
            { label: 'Kanban cardFields', displayState: { defaultMode: 'kanban', viewTypeConfigs: [{ viewTypeId: 'vt-k', config: { groupByField: 'Department', cardFields: ['Name', 'Salary'] } }] } },
        ];

        for (const testCase of forbiddenDisplayPayloads) {
            const res = await new CreateUserViewAction().Run(
                makeRunParams(
                    'Create User View',
                    internUser,
                    [
                        { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                        { Name: 'Name', Type: 'Input', Value: `Leak ${testCase.label}` },
                        { Name: 'DisplayStateJson', Type: 'Input', Value: testCase.displayState },
                    ],
                    provider
                )
            );
            expect(res.Success, `${testCase.label} must fail FLS`).toBe(false);
            expect(res.ResultCode, `${testCase.label} resultCode`).toBe('PERMISSION_DENIED');
        }
        expect(viewStub.Save).not.toHaveBeenCalled();

        // 2. Preserves chart/pivot/kanban/calendar/map defaultMode instead of clobbering to 'grid'
        for (const mode of ['chart', 'pivot', 'kanban', 'calendar', 'map']) {
            const stub = makeMockViewEntity();
            const modeProvider = makeProvider([employees, buildUserViewsEntityInfo()], () => stub);
            const res = await new CreateUserViewAction().Run(
                makeRunParams(
                    'Create User View',
                    hrUser,
                    [
                        { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                        { Name: 'Name', Type: 'Input', Value: `Mode ${mode}` },
                        { Name: 'DisplayStateJson', Type: 'Input', Value: { defaultMode: mode } },
                    ],
                    modeProvider
                )
            );
            expect(res.Success).toBe(true);
            const persisted = JSON.parse(stub.DisplayState ?? '{}') as { defaultMode?: string };
            expect(persisted.defaultMode).toBe(mode);
        }
    });

    it('accepts PR #7481 related and list FilterStateJson nodes and dry-runs regenerated SmartFilterWhereClause on create/update (F7)', async () => {
        const employees = buildEmployeesEntity();
        const departments = new EntityInfo({
            ID: 'E-DEPT-1',
            Name: 'Departments',
            BaseTable: 'Department',
            BaseView: 'vwDepartments',
            Fields: [
                { ID: 'df1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'df2', Name: 'Name', Type: 'nvarchar' },
            ],
            Permissions: [{ EntityID: 'E-DEPT-1', RoleID: HR_ROLE_ID, CanRead: true }],
        });
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([employees, departments, buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        // 1. Valid related + list filter AST nodes pass validation and dry-run via Filter object
        const relListFilter = {
            logic: 'and',
            filters: [
                { list: { listId: '11111111-1111-4111-8111-111111111111' }, quantifier: 'any' },
                {
                    related: { kind: 'reverse', relatedEntity: 'Departments', joinField: 'Name' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Engineering' }] },
                },
            ],
        };
        const relRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Related & List Filter View' },
                    { Name: 'FilterStateJson', Type: 'Input', Value: relListFilter },
                ],
                provider
            )
        );
        expect(relRes.Success).toBe(true);
        const relDryRun = runViewMock.mock.calls.find(([rvParams]) => rvParams.EntityName === 'Employees' && rvParams.Filter)?.[0] as
            | RunViewParams
            | undefined;
        expect(relDryRun?.Filter).toEqual(relListFilter);

        // 2. UpdateUserViewAction generates & probes the NEW SmartFilterWhereClause when SmartFilterPrompt changes (not stale SQL)
        const existingView = makeMockViewEntity({
            ID: 'V-SMART-1',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Smart View',
            SmartFilterEnabled: true,
            SmartFilterPrompt: 'Old prompt',
            SmartFilterWhereClause: "Department = 'Legacy'",
        });
        const generatedSmartTempView = makeMockViewEntity();
        generatedSmartTempView.GenerateSmartFilterWhereClause = vi.fn(async () => ({
            whereClause: "Department = 'Engineering'",
            userExplanation: 'Filtered to Engineering',
        }));

        let getCount = 0;
        const smartUpdateProvider = makeProvider([employees, buildUserViewsEntityInfo()], () => {
            getCount++;
            return getCount === 1 ? existingView : generatedSmartTempView;
        });
        runViewMock.mockClear();
        setupDefaultRunView();

        const smartUpdateRes = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                hrUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-SMART-1' },
                    { Name: 'SmartFilterEnabled', Type: 'Input', Value: true },
                    { Name: 'SmartFilterPrompt', Type: 'Input', Value: 'Engineering employees only' },
                ],
                smartUpdateProvider
            )
        );
        expect(smartUpdateRes.Success).toBe(true);
        expect(generatedSmartTempView.GenerateSmartFilterWhereClause).toHaveBeenCalledWith('Engineering employees only', employees);
        const smartDryRun = runViewMock.mock.calls.find(([rvParams]) => rvParams.EntityName === 'Employees')?.[0] as RunViewParams;
        expect(smartDryRun.ExtraFilter).toBe("Department = 'Engineering'");
        expect(existingView.SmartFilterWhereClause).toBe("Department = 'Engineering'");
    });

    it('creates strongly-typed User Views with ViewTypeConfigJson across all 10 built-in ViewTypes', async () => {
        const employees = buildEmployeesEntity();
        setupDefaultRunView();

        const cases: Array<{ viewTypeName: string; expectedId: string; config: Record<string, unknown> }> = [
            {
                viewTypeName: 'Grid',
                expectedId: GRID_VIEW_TYPE_ID,
                config: {
                    density: 'compact',
                    showTotalsFooter: true,
                    enableQuickAddRow: true,
                    pinnedLeftFields: ['Name'],
                    conditionalFormatRules: [{ id: 'r1', field: 'Department', style: 'badge', op: 'eq', value: 'Engineering', tone: 'brand' }],
                },
            },
            {
                viewTypeName: 'Cards',
                expectedId: CARDS_VIEW_TYPE_ID,
                config: {
                    layout: 'magazine',
                    titleField: 'Name',
                    subtitleField: 'Department',
                    metricField: 'Salary',
                    metricFormat: 'currency',
                    footerFields: ['HireDate'],
                    enableMultiSelect: true,
                },
            },
            {
                viewTypeName: 'Kanban',
                expectedId: KANBAN_VIEW_TYPE_ID,
                config: {
                    groupByField: 'Department',
                    summaryField: 'Salary',
                    summaryOp: 'sum',
                    summaryFormat: 'currency',
                    titleField: 'Name',
                    dueDateField: 'HireDate',
                    wipLimits: { Engineering: 5, Sales: 3 },
                    enableQuickAdd: true,
                },
            },
            {
                viewTypeName: 'Chart',
                expectedId: CHART_VIEW_TYPE_ID,
                config: {
                    chartType: 'combo',
                    categoryField: 'Department',
                    valueField: 'Salary',
                    op: 'sum',
                    secondaryValueField: 'Salary',
                    secondaryOp: 'avg',
                    sortBy: 'value_desc',
                    topN: 10,
                    groupOther: true,
                    showDataLabels: true,
                    valueFormat: 'currency',
                },
            },
            {
                viewTypeName: 'Pivot',
                expectedId: PIVOT_VIEW_TYPE_ID,
                config: {
                    rowFields: ['Department'],
                    columnFields: ['HireDate'],
                    values: [{ field: 'Salary', op: 'sum', showAs: 'percent_of_row', format: 'currency' }],
                    showGrandTotals: true,
                    showSubtotals: true,
                    cellVisualization: 'heatmap',
                    dateBuckets: { HireDate: 'quarter' },
                },
            },
            {
                viewTypeName: 'Timeline',
                expectedId: TIMELINE_VIEW_TYPE_ID,
                config: {
                    layoutMode: 'gantt',
                    dateFieldName: 'HireDate',
                    swimlaneField: 'Department',
                    colorByField: 'Department',
                    zoomLevel: 'month',
                    showTodayMarker: true,
                },
            },
            {
                viewTypeName: 'Map',
                expectedId: MAP_VIEW_TYPE_ID,
                config: {
                    renderMode: 'point',
                    colorByField: 'Department',
                    labelField: 'Name',
                    metricField: 'Salary',
                    showUnmappedIndicator: true,
                },
            },
            {
                viewTypeName: 'Calendar',
                expectedId: CALENDAR_VIEW_TYPE_ID,
                config: {
                    startFieldName: 'HireDate',
                    mode: 'agenda',
                    colorByField: 'Department',
                    titleField: 'Name',
                    showMiniMonth: true,
                    enableQuickCreate: true,
                },
            },
            {
                viewTypeName: 'Cluster',
                expectedId: CLUSTER_VIEW_TYPE_ID,
                config: {
                    algorithm: 'kmeans',
                    k: 4,
                    dimensions: 2,
                    colorBy: 'cluster',
                    showConvexHulls: true,
                    showSemanticLabels: true,
                },
            },
            {
                viewTypeName: 'TagCloud',
                expectedId: TAGCLOUD_VIEW_TYPE_ID,
                config: {
                    sourceMode: 'field',
                    fieldName: 'Department',
                    weightField: 'Salary',
                    weightOp: 'sum',
                    maxTags: 50,
                    minFrequency: 1,
                    colorScheme: 'categorical',
                },
            },
        ];

        for (const testCase of cases) {
            const viewStub = makeMockViewEntity();
            const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => viewStub);
            const params = makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: `Typed ${testCase.viewTypeName}` },
                    { Name: 'ViewTypeName', Type: 'Input', Value: testCase.viewTypeName },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: testCase.config },
                ],
                provider
            );

            const res = await new CreateUserViewAction().Run(params);
            expect(res.Success, `${testCase.viewTypeName} failed: ${res.Message}`).toBe(true);
            expect(viewStub.ViewTypeID).toBe(testCase.expectedId);
            const persisted = JSON.parse(viewStub.DisplayState ?? '{}') as {
                defaultMode?: string;
                viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
            };
            expect(persisted.defaultMode).toBe(testCase.viewTypeName.toLowerCase());
            const entry = persisted.viewTypeConfigs?.find((c) => UUIDsEqual(c.viewTypeId, testCase.expectedId));
            expect(entry, `${testCase.viewTypeName} config missing`).toBeDefined();
            expect(entry?.config).toMatchObject(testCase.config);
        }
    });

    it('merges partial ViewTypeConfigJson updates on Update User View without clobbering existing keys', async () => {
        const employees = buildEmployeesEntity();
        const existingView = makeMockViewEntity({
            ID: 'V-KANBAN-UPD',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Engineering Board',
            ViewTypeID: KANBAN_VIEW_TYPE_ID,
            DisplayState: JSON.stringify({
                defaultMode: 'kanban',
                viewTypeConfigs: [
                    {
                        viewTypeId: KANBAN_VIEW_TYPE_ID,
                        config: { groupByField: 'Department', titleField: 'Name' },
                    },
                ],
            }),
        });
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => existingView);
        setupDefaultRunView();

        const res = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                hrUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-KANBAN-UPD' },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { wipLimits: { Engineering: 3 }, enableQuickAdd: true } },
                ],
                provider
            )
        );
        expect(res.Success).toBe(true);
        const persisted = JSON.parse(existingView.DisplayState ?? '{}') as {
            viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
        };
        const entry = persisted.viewTypeConfigs?.find((c) => UUIDsEqual(c.viewTypeId, KANBAN_VIEW_TYPE_ID));
        expect(entry?.config).toEqual({
            groupByField: 'Department',
            titleField: 'Name',
            wipLimits: { Engineering: 3 },
            enableQuickAdd: true,
        });
    });

    it('rejects invalid enums, unknown fields, negative WIP limits, and FLS-denied fields in ViewTypeConfigJson', async () => {
        const employees = buildEmployeesEntity();
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        // 1. Invalid enum value in Chart.chartType
        const badEnum = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Bad Chart' },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Chart' },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { chartType: 'radar', categoryField: 'Department' } },
                ],
                provider
            )
        );
        expect(badEnum.Success).toBe(false);
        expect(badEnum.ResultCode).toBe('INVALID_FILTER');
        expect(badEnum.Message).toContain('Chart.chartType');
        expect(badEnum.ErrorRecovery?.RecoverySuggestion).toContain('Valid Chart keys');

        // 2. Unknown field in Kanban.swimlaneField
        const unknownField = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Unknown Field' },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Kanban' },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { groupByField: 'Department', swimlaneField: 'GhostField' } },
                ],
                provider
            )
        );
        expect(unknownField.Success).toBe(false);
        expect(unknownField.ResultCode).toBe('INVALID_FILTER');
        expect(unknownField.Message).toContain('GhostField');

        // 3. Negative WIP limit in Kanban.wipLimits
        const badWip = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Negative WIP' },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Kanban' },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { groupByField: 'Department', wipLimits: { Engineering: -2 } } },
                ],
                provider
            )
        );
        expect(badWip.Success).toBe(false);
        expect(badWip.ResultCode).toBe('INVALID_FILTER');
        expect(badWip.Message).toContain('wipLimits');

        // 4. FLS-denied field (Salary) for internUser across multiple ViewTypes
        const flsPayloads: Array<{ viewTypeName: string; config: Record<string, unknown> }> = [
            { viewTypeName: 'Kanban', config: { groupByField: 'Department', summaryField: 'Salary', summaryOp: 'sum' } },
            { viewTypeName: 'Chart', config: { chartType: 'combo', categoryField: 'Department', valueField: 'Salary', op: 'sum' } },
            { viewTypeName: 'Pivot', config: { rowFields: ['Department'], values: [{ field: 'Salary', op: 'avg' }] } },
            { viewTypeName: 'Cards', config: { layout: 'magazine', titleField: 'Name', metricField: 'Salary' } },
            { viewTypeName: 'TagCloud', config: { sourceMode: 'field', fieldName: 'Department', weightField: 'Salary', weightOp: 'sum' } },
            { viewTypeName: 'Grid', config: { pinnedLeftFields: ['Salary'] } },
        ];
        for (const payload of flsPayloads) {
            const flsRes = await new CreateUserViewAction().Run(
                makeRunParams(
                    'Create User View',
                    internUser,
                    [
                        { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                        { Name: 'Name', Type: 'Input', Value: `FLS ${payload.viewTypeName}` },
                        { Name: 'ViewTypeName', Type: 'Input', Value: payload.viewTypeName },
                        { Name: 'ViewTypeConfigJson', Type: 'Input', Value: payload.config },
                    ],
                    provider
                )
            );
            expect(flsRes.Success, `FLS ${payload.viewTypeName} must fail`).toBe(false);
            expect(flsRes.ResultCode, `FLS ${payload.viewTypeName} code`).toBe('PERMISSION_DENIED');
        }
        expect(viewStub.Save).not.toHaveBeenCalled();
    });

    it('returns all 13 ViewType schemas and FLS-safe smart defaults via GetViewTypeSchemaAction', async () => {
        const employees = buildEmployeesEntity();
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => makeMockViewEntity());

        // 1. All 13 schemas
        const allParams = makeRunParams('Get View Type Schema', hrUser, [], provider);
        const allRes = await new GetViewTypeSchemaAction().Run(allParams);
        expect(allRes.Success).toBe(true);
        const names = getOutput(allParams, 'ViewTypeNames') as string[];
        expect(names).toHaveLength(13);
        expect(names).toEqual([
            'Grid',
            'Cards',
            'Kanban',
            'Chart',
            'Pivot',
            'Timeline',
            'Gantt',
            'Calendar',
            'Map',
            'Cluster',
            'TagCloud',
            'Graph',
            'Hierarchy',
        ]);

        // 2. Single schema + FLS-safe entity defaults for internUser (Salary omitted)
        const singleParams = makeRunParams(
            'Get View Type Schema',
            internUser,
            [
                { Name: 'ViewTypeName', Type: 'Input', Value: 'Pivot' },
                { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
            ],
            provider
        );
        const singleRes = await new GetViewTypeSchemaAction().Run(singleParams);
        expect(singleRes.Success).toBe(true);
        const defaults = getOutput(singleParams, 'RecommendedDefaults') as Record<string, string | null>;
        expect(defaults.ChartMeasureField).not.toBe('Salary');
        expect(defaults.PivotMeasureField).not.toBe('Salary');
    });

    it('P1 #9 & P2 #17: rejects null non-nullable fields, string Pivot.values, invalid currencyCode "$", and normalizes legacy heatmapMode', async () => {
        const employees = buildEmployeesEntity();
        const viewStub = makeMockViewEntity();
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => viewStub);
        setupDefaultRunView();

        const invalidPayloads: Array<{ name: string; config: Record<string, unknown> }> = [
            { name: 'NullRowFields', config: { rowFields: null } },
            { name: 'StringValues', config: { values: 'Salary' } },
            {
                name: 'BadCurrency',
                config: { rowFields: ['Department'], values: [{ field: 'Salary', op: 'sum', format: 'currency', currencyCode: '$' }] },
            },
        ];

        for (const payload of invalidPayloads) {
            const res = await new CreateUserViewAction().Run(
                makeRunParams(
                    'Create User View',
                    hrUser,
                    [
                        { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                        { Name: 'Name', Type: 'Input', Value: payload.name },
                        { Name: 'ViewTypeName', Type: 'Input', Value: 'Pivot' },
                        { Name: 'ViewTypeConfigJson', Type: 'Input', Value: payload.config },
                    ],
                    provider
                )
            );
            expect(res.Success, `${payload.name} should fail`).toBe(false);
            expect(res.ResultCode, `${payload.name} result code`).toBe('INVALID_FILTER');
        }
        expect(viewStub.Save).not.toHaveBeenCalled();

        // Legacy Pivot heatmapMode: 'data_bars' normalizes cleanly to canonical cellVisualization: 'databars'
        const legacyRes = await new CreateUserViewAction().Run(
            makeRunParams(
                'Create User View',
                hrUser,
                [
                    { Name: 'EntityName', Type: 'Input', Value: 'Employees' },
                    { Name: 'Name', Type: 'Input', Value: 'Legacy Pivot Viz' },
                    { Name: 'ViewTypeName', Type: 'Input', Value: 'Pivot' },
                    {
                        Name: 'ViewTypeConfigJson',
                        Type: 'Input',
                        Value: { rowFields: ['Department'], heatmapMode: 'data_bars' },
                    },
                ],
                provider
            )
        );
        expect(legacyRes.Success).toBe(true);
        const persisted = JSON.parse(viewStub.DisplayState ?? '{}') as {
            viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
        };
        const pivotEntry = persisted.viewTypeConfigs?.find((c) => UUIDsEqual(c.viewTypeId, PIVOT_VIEW_TYPE_ID));
        expect(pivotEntry?.config['cellVisualization']).toBe('databars');
    });

    it('P1 #10: UpdateUserViewAction preserves all existing keyed-object viewTypeConfigs instead of wiping them', async () => {
        const employees = buildEmployeesEntity();
        const existingView = makeMockViewEntity({
            ID: 'V-KEYED-CFG',
            UserID: hrUser.ID,
            EntityID: EMPLOYEES_ENTITY_ID,
            Name: 'Multi-Mode Legacy View',
            ViewTypeID: KANBAN_VIEW_TYPE_ID,
            DisplayState: JSON.stringify({
                defaultMode: 'kanban',
                viewTypeConfigs: {
                    [CHART_VIEW_TYPE_ID]: { chartType: 'bar', categoryField: 'Department' },
                    Kanban: { groupByField: 'Department', titleField: 'Name' },
                },
            }),
        });
        const provider = makeProvider([employees, buildUserViewsEntityInfo()], () => existingView);
        setupDefaultRunView();

        const res = await new UpdateUserViewAction().Run(
            makeRunParams(
                'Update User View',
                hrUser,
                [
                    { Name: 'ViewID', Type: 'Input', Value: 'V-KEYED-CFG' },
                    { Name: 'ViewTypeConfigJson', Type: 'Input', Value: { wipLimits: { Engineering: 4 } } },
                ],
                provider
            )
        );
        expect(res.Success).toBe(true);
        const persisted = JSON.parse(existingView.DisplayState ?? '{}') as {
            viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
        };
        expect(Array.isArray(persisted.viewTypeConfigs)).toBe(true);
        expect(persisted.viewTypeConfigs).toHaveLength(2);

        const chartEntry = persisted.viewTypeConfigs?.find((c) => UUIDsEqual(c.viewTypeId, CHART_VIEW_TYPE_ID));
        expect(chartEntry?.config).toEqual({ chartType: 'bar', categoryField: 'Department' });

        const kanbanEntry = persisted.viewTypeConfigs?.find((c) => UUIDsEqual(c.viewTypeId, KANBAN_VIEW_TYPE_ID));
        expect(kanbanEntry?.config).toEqual({
            groupByField: 'Department',
            titleField: 'Name',
            wipLimits: { Engineering: 4 },
        });
    });
});
