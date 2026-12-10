import { describe, it, expect } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    MJUserViewEntityServer,
    type SmartFilterTemplateOptions,
} from '../custom/MJUserViewEntityServer.server.js';

const HR_ROLE_ID = 'A1111111-1111-1111-1111-111111111111';
const INTERN_ROLE_ID = 'A2222222-2222-2222-2222-222222222222';
const ALL_ROLES = [HR_ROLE_ID, INTERN_ROLE_ID];

const ALLOW = FieldPermissionAccess.Allow;

const USER_VIEWS_ID = 'B1111111-1111-1111-1111-111111111111';
const EMPLOYEES_ID = 'B2222222-2222-2222-2222-222222222222';
const DEPARTMENTS_ID = 'B3333333-3333-3333-3333-333333333333';
const COMPENSATION_ID = 'B4444444-4444-4444-4444-444444444444';
const EXECUTIVE_NOTES_ID = 'B5555555-5555-5555-5555-555555555555';
const LISTS_ID = 'B6666666-6666-6666-6666-666666666666';
const LIST_DETAILS_ID = 'B7777777-7777-7777-7777-777777777777';

interface FieldPermissionInit {
    ID: string;
    EntityFieldID: string;
    RoleID: string;
    ReadAccess: FieldPermissionAccess;
    UpdateAccess: FieldPermissionAccess;
    CreateAccess: FieldPermissionAccess;
}

function allowFieldRoles(fieldId: string, roles: string[] = ALL_ROLES): FieldPermissionInit[] {
    return roles.map((roleId, idx) => ({
        ID: `${fieldId}-perm-${idx}`,
        EntityFieldID: fieldId,
        RoleID: roleId,
        ReadAccess: ALLOW,
        UpdateAccess: ALLOW,
        CreateAccess: ALLOW,
    }));
}

function makeUser(roleId: string, email: string): UserInfo {
    return new UserInfo(undefined, {
        ID: `user-${roleId}`,
        Email: email,
        Type: 'User',
        UserRoles: [{ UserID: `user-${roleId}`, RoleID: roleId }],
    });
}

class TestableUserViewServer extends MJUserViewEntityServer {
    public BuildTemplateDataForTest(entityInfo: EntityInfo, options?: SmartFilterTemplateOptions) {
        return this.BuildTemplateData(entityInfo, options);
    }

    public BuildRelatedViewsDescriptionForTest(entityInfo: EntityInfo, md: IMetadataProvider, processedViews: string[]) {
        return this.BuildRelatedViewsDescription(entityInfo, md, processedViews);
    }
}

function createFixture(options?: { listsReadableByIntern?: boolean }) {
    const listsReadableByIntern = options?.listsReadableByIntern ?? false;

    const userViewsEntity = new EntityInfo({
        ID: USER_VIEWS_ID,
        Name: 'MJ: User Views',
        SchemaName: '__mj',
        BaseView: 'vwUserViews',
        Fields: [
            { ID: 'uv-id', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'uv-name', EntityID: USER_VIEWS_ID, Sequence: 2, Name: 'Name', Entity: 'MJ: User Views', Type: 'nvarchar' },
            { ID: 'uv-ds', EntityID: USER_VIEWS_ID, Sequence: 3, Name: 'DisplayState', Entity: 'MJ: User Views', Type: 'nvarchar' },
        ],
    });

    const departmentsEntity = new EntityInfo({
        ID: DEPARTMENTS_ID,
        Name: 'Departments',
        SchemaName: 'hr',
        BaseView: 'vwDepartments',
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: DEPARTMENTS_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: DEPARTMENTS_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: true, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'd-id', EntityID: DEPARTMENTS_ID, Sequence: 1, Name: 'ID', Entity: 'Departments', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowFieldRoles('d-id') },
            { ID: 'd-name', EntityID: DEPARTMENTS_ID, Sequence: 2, Name: 'Name', Entity: 'Departments', Type: 'nvarchar', EntityFieldPermissions: allowFieldRoles('d-name') },
            { ID: 'd-budget', EntityID: DEPARTMENTS_ID, Sequence: 3, Name: 'Budget', Entity: 'Departments', Type: 'money', EntityFieldPermissions: allowFieldRoles('d-budget', [HR_ROLE_ID]) },
        ],
    });

    const compensationEntity = new EntityInfo({
        ID: COMPENSATION_ID,
        Name: 'Compensation',
        SchemaName: 'hr',
        BaseView: 'vwCompensation',
        EnableFieldLevelSecurity: false,
        Permissions: [
            { EntityID: COMPENSATION_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: COMPENSATION_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'c-id', EntityID: COMPENSATION_ID, Sequence: 1, Name: 'ID', Entity: 'Compensation', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'c-grade', EntityID: COMPENSATION_ID, Sequence: 2, Name: 'PayGrade', Entity: 'Compensation', Type: 'nvarchar' },
        ],
    });

    const executiveNotesEntity = new EntityInfo({
        ID: EXECUTIVE_NOTES_ID,
        Name: 'Executive Notes',
        SchemaName: 'hr',
        BaseView: 'vwExecutiveNotes',
        Permissions: [
            { EntityID: EXECUTIVE_NOTES_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: EXECUTIVE_NOTES_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'en-id', EntityID: EXECUTIVE_NOTES_ID, Sequence: 1, Name: 'ID', Entity: 'Executive Notes', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'en-emp', EntityID: EXECUTIVE_NOTES_ID, Sequence: 2, Name: 'EmployeeID', Entity: 'Executive Notes', Type: 'uniqueidentifier' },
            { ID: 'en-body', EntityID: EXECUTIVE_NOTES_ID, Sequence: 3, Name: 'ConfidentialMemo', Entity: 'Executive Notes', Type: 'nvarchar' },
        ],
    });

    const listsEntity = new EntityInfo({
        ID: LISTS_ID,
        Name: 'MJ: Lists',
        SchemaName: '__mj',
        BaseView: 'vwLists',
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: LISTS_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: LISTS_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: listsReadableByIntern, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'l-id', EntityID: LISTS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: Lists', Type: 'uniqueidentifier', Length: 16, IsPrimaryKey: true, EntityFieldPermissions: allowFieldRoles('l-id') },
            { ID: 'l-name', EntityID: LISTS_ID, Sequence: 2, Name: 'Name', Entity: 'MJ: Lists', Type: 'nvarchar', Length: 400, EntityFieldPermissions: allowFieldRoles('l-name') },
            { ID: 'l-secret', EntityID: LISTS_ID, Sequence: 3, Name: 'SecretListTag', Entity: 'MJ: Lists', Type: 'nvarchar', Length: 200, EntityFieldPermissions: allowFieldRoles('l-secret', [HR_ROLE_ID]) },
        ],
    });

    const listDetailsEntity = new EntityInfo({
        ID: LIST_DETAILS_ID,
        Name: 'MJ: List Details',
        SchemaName: '__mj',
        BaseView: 'vwListDetails',
        Permissions: [
            { EntityID: LIST_DETAILS_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: LIST_DETAILS_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: listsReadableByIntern, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'ld-id', EntityID: LIST_DETAILS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: List Details', Type: 'uniqueidentifier', Length: 16, IsPrimaryKey: true },
            { ID: 'ld-rec', EntityID: LIST_DETAILS_ID, Sequence: 2, Name: 'RecordID', Entity: 'MJ: List Details', Type: 'nvarchar', Length: 510 },
        ],
    });

    const employeesEntity = new EntityInfo({
        ID: EMPLOYEES_ID,
        Name: 'Employees',
        SchemaName: 'hr',
        BaseView: 'vwEmployees',
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: EMPLOYEES_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: EMPLOYEES_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: true, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'e-id', EntityID: EMPLOYEES_ID, Sequence: 1, Name: 'ID', Entity: 'Employees', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowFieldRoles('e-id') },
            { ID: 'e-name', EntityID: EMPLOYEES_ID, Sequence: 2, Name: 'FullName', Entity: 'Employees', Type: 'nvarchar', EntityFieldPermissions: allowFieldRoles('e-name') },
            { ID: 'e-salary', EntityID: EMPLOYEES_ID, Sequence: 3, Name: 'Salary', Entity: 'Employees', Type: 'money', EntityFieldPermissions: allowFieldRoles('e-salary', [HR_ROLE_ID]) },
            {
                ID: 'e-dept',
                EntityID: EMPLOYEES_ID,
                Sequence: 4,
                Name: 'DepartmentID',
                Entity: 'Employees',
                Type: 'uniqueidentifier',
                RelatedEntity: 'Departments',
                RelatedEntityBaseView: 'vwDepartments',
                EntityFieldPermissions: allowFieldRoles('e-dept'),
            },
            {
                ID: 'e-comp',
                EntityID: EMPLOYEES_ID,
                Sequence: 5,
                Name: 'CompensationID',
                Entity: 'Employees',
                Type: 'uniqueidentifier',
                RelatedEntity: 'Compensation',
                RelatedEntityBaseView: 'vwCompensation',
                EntityFieldPermissions: allowFieldRoles('e-comp', [HR_ROLE_ID]),
            },
        ],
        RelatedEntities: [
            {
                EntityID: EMPLOYEES_ID,
                RelatedEntityID: EXECUTIVE_NOTES_ID,
                RelatedEntity: 'Executive Notes',
                RelatedEntityJoinField: 'EmployeeID',
            },
            {
                EntityID: EMPLOYEES_ID,
                RelatedEntityID: DEPARTMENTS_ID,
                RelatedEntity: 'Departments',
                RelatedEntityJoinField: 'ID',
            },
        ],
        AlternateBaseViews: [
            {
                ID: 'ABV-1',
                EntityID: EMPLOYEES_ID,
                Name: 'Active Directory Scope',
                DisplayName: 'Active Directory Scope',
                ViewName: 'vwEmployees_Active',
                Description: 'Excludes terminated employee rows',
                Status: 'Active',
                IsApproved: true,
                IsDefaultForNewViews: false,
            },
        ],
    });

    const entities = [
        userViewsEntity,
        employeesEntity,
        departmentsEntity,
        compensationEntity,
        executiveNotesEntity,
        listsEntity,
        listDetailsEntity,
    ];

    const provider: Partial<IMetadataProvider> = {
        Entities: entities,
        EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
    };

    return {
        userViewsEntity,
        employeesEntity,
        provider: provider as IMetadataProvider,
    };
}

describe('MJUserViewEntityServer SmartFilter FLS & CanRead gating', () => {
    it('omits FLS-denied root fields and denied FK/related entities in strict mode without mutating EntityInfo.Fields', () => {
        const { userViewsEntity, employeesEntity, provider } = createFixture({ listsReadableByIntern: false });
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');

        const serverView = new TestableUserViewServer(userViewsEntity, provider as never);
        serverView.ContextCurrentUser = intern;

        const templateData = serverView.BuildTemplateDataForTest(employeesEntity);

        // Root fields keep readable columns + readable FK, omit Salary & CompensationID
        expect(templateData.fieldsDescription).toContain('FullName (nvarchar)');
        expect(templateData.fieldsDescription).toContain('DepartmentID (uniqueidentifier) (fkey to vwDepartments)');
        expect(templateData.fieldsDescription).not.toContain('Salary');
        expect(templateData.fieldsDescription).not.toContain('CompensationID');
        expect(templateData.fieldsDescription).not.toContain('vwCompensation');

        // Related views include Departments (without FLS-denied Budget) and exclude Compensation & Executive Notes
        expect(templateData.relatedViewsDescription).toContain('hr.vwDepartments');
        expect(templateData.relatedViewsDescription).toContain('Name (nvarchar)');
        expect(templateData.relatedViewsDescription).not.toContain('Budget');
        expect(templateData.relatedViewsDescription).not.toContain('vwCompensation');
        expect(templateData.relatedViewsDescription).not.toContain('vwExecutiveNotes');
        expect(templateData.relatedViewsDescription).not.toContain('ConfidentialMemo');

        // Lists entities are denied when user lacks Read permission on MJ: Lists / MJ: List Details
        expect(templateData.listsFields).toBe('');
        expect(templateData.listDetailsFields).toBe('');
        expect(templateData.listsSchema).toBe('');

        // Original EntityInfo.Fields getter must remain intact and complete
        expect(employeesEntity.Fields.map(f => f.Name)).toContain('Salary');
    });

    it('includes full root fields, related views, and FLS-filtered MJ: Lists fields for privileged user', () => {
        const { userViewsEntity, employeesEntity, provider } = createFixture({ listsReadableByIntern: true });
        const hrUser = makeUser(HR_ROLE_ID, 'hr@example.com');

        const serverView = new TestableUserViewServer(userViewsEntity, provider as never);
        serverView.ContextCurrentUser = hrUser;

        const templateData = serverView.BuildTemplateDataForTest(employeesEntity);

        expect(templateData.fieldsDescription).toContain('Salary (money)');
        expect(templateData.fieldsDescription).toContain('CompensationID (uniqueidentifier) (fkey to vwCompensation)');
        expect(templateData.relatedViewsDescription).toContain('hr.vwDepartments');
        expect(templateData.relatedViewsDescription).toContain('Budget (money)');
        expect(templateData.relatedViewsDescription).toContain('hr.vwCompensation');
        expect(templateData.relatedViewsDescription).toContain('hr.vwExecutiveNotes');
        expect(templateData.listsSchema).toBe('__mj');
        expect(templateData.listsFields).toContain('SecretListTag (nvarchar(100))');
        expect(templateData.listDetailsFields).toContain('RecordID (nvarchar(255))');
    });

    it('omits FLS-denied fields inside MJ: Lists even when MJ: Lists CanRead is granted to intern', () => {
        const { userViewsEntity, employeesEntity, provider } = createFixture({ listsReadableByIntern: true });
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');

        const serverView = new TestableUserViewServer(userViewsEntity, provider as never);
        serverView.ContextCurrentUser = intern;

        const templateData = serverView.BuildTemplateDataForTest(employeesEntity);

        expect(templateData.listsSchema).toBe('__mj');
        expect(templateData.listsFields).toContain('Name (nvarchar(200))');
        expect(templateData.listsFields).not.toContain('SecretListTag');
        expect(templateData.listDetailsFields).toContain('RecordID (nvarchar(255))');
    });

    it('includes AlternateBaseView context when tempView.AlternateBaseView is usable while preserving FLS filtering', () => {
        const { userViewsEntity, employeesEntity, provider } = createFixture();
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');

        const serverView = new TestableUserViewServer(userViewsEntity, provider as never);
        serverView.ContextCurrentUser = intern;
        serverView.AlternateBaseView = 'Active Directory Scope';

        const templateData = serverView.BuildTemplateDataForTest(employeesEntity);

        expect(templateData.baseView).toBe('vwEmployees_Active');
        expect(templateData.alternateBaseViewName).toBe('Active Directory Scope');
        expect(templateData.alternateBaseViewDescription).toBe('Excludes terminated employee rows');
        expect(templateData.fieldsDescription).toContain('vwEmployees_Active');
        expect(templateData.fieldsDescription).not.toContain('Salary');
    });

    it('attaches allowViewMutations and FLS-filters currentColumns in Just Ask mode', () => {
        const { userViewsEntity, employeesEntity, provider } = createFixture();
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');

        const serverView = new TestableUserViewServer(userViewsEntity, provider as never);
        serverView.ContextCurrentUser = intern;

        const templateData = serverView.BuildTemplateDataForTest(employeesEntity, {
            AllowViewMutations: true,
            CurrentViewState: {
                CurrentColumns: ['ID', 'FullName', 'Salary', 'CompensationID'],
                CurrentOrderBy: 'FullName ASC',
                CurrentViewType: 'Grid',
                CurrentWhereClause: "FullName LIKE 'A%'",
            },
        });

        expect(templateData.allowViewMutations).toBe(true);
        expect(templateData.currentColumns).toBe('ID, FullName');
        expect(templateData.currentOrderBy).toBe('FullName ASC');
        expect(templateData.currentViewType).toBe('Grid');
        expect(templateData.currentWhereClause).toBe("FullName LIKE 'A%'");
        expect(templateData.fieldsDescription).not.toContain('Salary');
    });
});
