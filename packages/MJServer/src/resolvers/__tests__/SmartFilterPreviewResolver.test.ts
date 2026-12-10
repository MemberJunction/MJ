import 'reflect-metadata';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import {
    DatabaseProviderBase,
    EntityInfo,
    FieldPermissionAccess,
    UserInfo,
    type IMetadataProvider,
} from '@memberjunction/core';
import { MJUserViewEntityServer } from '@memberjunction/core-entities-server';
import { PostgreSQLDialect, SQLServerDialect, type SQLDialect } from '@memberjunction/sql-dialect';
import type { UserPayload } from '../../types.js';

vi.mock('../../config.js', () => ({
    configInfo: {
        viewingSystem: {
            enableSmartFilters: true,
        },
    },
}));

import { configInfo } from '../../config.js';
import { SmartFilterPreviewResolver } from '../SmartFilterPreviewResolver.js';

const HR_ROLE_ID = 'C1111111-1111-1111-1111-111111111111';
const INTERN_ROLE_ID = 'C2222222-2222-2222-2222-222222222222';
const ALL_ROLES = [HR_ROLE_ID, INTERN_ROLE_ID];
const ALLOW = FieldPermissionAccess.Allow;

const USER_VIEWS_ID = 'D1111111-1111-1111-1111-111111111111';
const EMPLOYEES_ID = 'D2222222-2222-2222-2222-222222222222';
const PAYROLL_ID = 'D3333333-3333-3333-3333-333333333333';

function allowFieldRoles(fieldId: string, roles: string[] = ALL_ROLES): Record<string, unknown>[] {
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
    return new UserInfo(null as unknown as IMetadataProvider, {
        ID: `user-${roleId}`,
        Email: email,
        Type: 'User',
        UserRoles: [{ UserID: `user-${roleId}`, RoleID: roleId }],
    });
}

function makeEntityCatalog(): {
    userViewsEntity: EntityInfo;
    employeesEntity: EntityInfo;
    payrollEntity: EntityInfo;
    entities: EntityInfo[];
} {
    const userViewsEntity = new EntityInfo({
        ID: USER_VIEWS_ID,
        Name: 'MJ: User Views',
        SchemaName: '__mj',
        BaseTable: 'UserView',
        BaseView: 'vwUserViews',
        Fields: [
            { ID: 'uv-id', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'uv-eid', EntityID: USER_VIEWS_ID, Sequence: 2, Name: 'EntityID', Entity: 'MJ: User Views', Type: 'uniqueidentifier' },
            { ID: 'uv-ds', EntityID: USER_VIEWS_ID, Sequence: 3, Name: 'DisplayState', Entity: 'MJ: User Views', Type: 'nvarchar' },
        ],
    });

    const payrollEntity = new EntityInfo({
        ID: PAYROLL_ID,
        Name: 'Payroll Runs',
        SchemaName: 'hr',
        BaseTable: 'PayrollRun',
        BaseView: 'vwPayrollRuns',
        Permissions: [
            { EntityID: PAYROLL_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: PAYROLL_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'p-id', EntityID: PAYROLL_ID, Sequence: 1, Name: 'ID', Entity: 'Payroll Runs', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'p-net', EntityID: PAYROLL_ID, Sequence: 2, Name: 'NetAmount', Entity: 'Payroll Runs', Type: 'money' },
        ],
    });

    const employeesEntity = new EntityInfo({
        ID: EMPLOYEES_ID,
        Name: 'Employees',
        SchemaName: 'hr',
        BaseTable: 'Employee',
        BaseView: 'vwEmployees',
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: EMPLOYEES_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: EMPLOYEES_ID, RoleID: INTERN_ROLE_ID, CanCreate: false, CanRead: true, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'e-id', EntityID: EMPLOYEES_ID, Sequence: 1, Name: 'ID', Entity: 'Employees', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowFieldRoles('e-id') },
            { ID: 'e-name', EntityID: EMPLOYEES_ID, Sequence: 2, Name: 'FullName', Entity: 'Employees', Type: 'nvarchar', EntityFieldPermissions: allowFieldRoles('e-name') },
            { ID: 'e-notes', EntityID: EMPLOYEES_ID, Sequence: 3, Name: 'Notes', Entity: 'Employees', Type: 'nvarchar', EntityFieldPermissions: allowFieldRoles('e-notes') },
            { ID: 'e-salary', EntityID: EMPLOYEES_ID, Sequence: 4, Name: 'Salary', Entity: 'Employees', Type: 'money', EntityFieldPermissions: allowFieldRoles('e-salary', [HR_ROLE_ID]) },
            {
                ID: 'e-payroll',
                EntityID: EMPLOYEES_ID,
                Sequence: 5,
                Name: 'LatestPayrollID',
                Entity: 'Employees',
                Type: 'uniqueidentifier',
                RelatedEntity: 'Payroll Runs',
                RelatedEntityBaseView: 'vwPayrollRuns',
                EntityFieldPermissions: allowFieldRoles('e-payroll', [HR_ROLE_ID]),
            },
        ],
        AlternateBaseViews: [
            {
                ID: 'ABV-ACTIVE',
                EntityID: EMPLOYEES_ID,
                Name: 'Active Employees',
                DisplayName: 'Active Employees',
                ViewName: 'vwEmployees_Active',
                Description: 'Only active staff',
                Status: 'Active',
            },
            {
                ID: 'ABV-DISABLED',
                EntityID: EMPLOYEES_ID,
                Name: 'Legacy Archived',
                DisplayName: 'Legacy Archived',
                ViewName: 'vwEmployees_Legacy',
                Description: 'Disabled alternate base view',
                Status: 'Disabled',
            },
        ],
    });

    return {
        userViewsEntity,
        employeesEntity,
        payrollEntity,
        entities: [userViewsEntity, employeesEntity, payrollEntity],
    };
}

function makeProvider(
    entities: EntityInfo[],
    dialect: SQLDialect = new SQLServerDialect()
): DatabaseProviderBase {
    return {
        Entities: entities,
        Dialect: dialect,
        PlatformKey: dialect.PlatformKey,
        ConfigData: { MJCoreSchemaName: '__mj' },
        EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
        TransformExternalSQLClause: (clause: string) => clause,
    } as unknown as DatabaseProviderBase;
}

class TestablePreviewUserView extends MJUserViewEntityServer {
    public CapturedTemplateData: ReturnType<MJUserViewEntityServer['BuildTemplateData']> | null = null;
    public SaveMock = vi.fn().mockRejectedValue(new Error('Preview must never call Save()'));

    constructor(
        entity: EntityInfo,
        provider: DatabaseProviderBase,
        private readonly generatedResponse: { whereClause: string; userExplanation: string }
    ) {
        super(entity, provider);
    }

    public override async Save(): Promise<boolean> {
        return this.SaveMock();
    }

    public override async GenerateSmartFilterWhereClause(
        _prompt: string,
        entityInfo: EntityInfo
    ): Promise<{ whereClause: string; userExplanation: string }> {
        this.CapturedTemplateData = this.BuildTemplateData(entityInfo);
        return this.generatedResponse;
    }
}

class TestableSmartFilterPreviewResolver extends SmartFilterPreviewResolver {
    public LastTempView: TestablePreviewUserView | null = null;

    constructor(private readonly generatedResponse: { whereClause: string; userExplanation: string }) {
        super();
    }

    protected override async CreateTempUserView(
        provider: DatabaseProviderBase,
        user: UserInfo
    ): Promise<TestablePreviewUserView> {
        const uvEntity = provider.EntityByName('MJ: User Views');
        const tempView = new TestablePreviewUserView(uvEntity, provider, this.generatedResponse);
        tempView.ContextCurrentUser = user;
        this.LastTempView = tempView;
        return tempView;
    }
}

describe('SmartFilterPreviewResolver', () => {
    beforeEach(() => {
        if (!configInfo.viewingSystem) {
            configInfo.viewingSystem = { enableSmartFilters: true };
        } else {
            configInfo.viewingSystem.enableSmartFilters = true;
        }
    });

    it('rejects unauthenticated callers when userPayload is null', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: "FullName = 'Alice'",
            userExplanation: 'Matches Alice',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'Find Alice', undefined, null, provider)
        ).rejects.toThrow(/Authentication is required/);
    });

    it('refuses preview when viewingSystem.enableSmartFilters is false', async () => {
        configInfo.viewingSystem = { enableSmartFilters: false };
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: "FullName = 'Alice'",
            userExplanation: 'Matches Alice',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'Find Alice', undefined, userPayload, provider)
        ).rejects.toThrow(/disabled by server configuration/);
    });

    it('refuses preview when caller lacks CanRead permission on target entity', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: 'NetAmount > 0',
            userExplanation: 'Positive payroll runs',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Payroll Runs', 'Positive payroll runs', undefined, userPayload, provider)
        ).rejects.toThrow(/does not have read permissions/);
    });

    it('rejects disabled or unknown alternateBaseView names', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: "FullName = 'Alice'",
            userExplanation: 'Matches Alice',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'Find Alice', 'Legacy Archived', userPayload, provider)
        ).rejects.toThrow(/not usable/);
    });

    it('omits FLS-denied fields & denied related entities from prompt template, sets AlternateBaseView, never saves, and returns screened SQL', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: "FullName LIKE '%Alice%'",
            userExplanation: 'Filters active employees whose full name contains Alice.',
        });

        const result = await resolver.PreviewSmartFilterInternal(
            'Employees',
            'Employees named Alice',
            'Active Employees',
            userPayload,
            provider
        );

        expect(result).toEqual({
            Success: true,
            WhereClause: "FullName LIKE '%Alice%'",
            UserExplanation: 'Filters active employees whose full name contains Alice.',
        });
        expect(resolver.LastTempView).not.toBeNull();
        expect(resolver.LastTempView?.SaveMock).not.toHaveBeenCalled();
        expect(resolver.LastTempView?.AlternateBaseView).toBe('Active Employees');
        expect(resolver.LastTempView?.CapturedTemplateData?.baseView).toBe('vwEmployees_Active');
        expect(resolver.LastTempView?.CapturedTemplateData?.fieldsDescription).toContain('FullName');
        expect(resolver.LastTempView?.CapturedTemplateData?.fieldsDescription).not.toContain('Salary');
        expect(resolver.LastTempView?.CapturedTemplateData?.relatedViewsDescription).not.toContain('vwPayrollRuns');
    });

    it('allows literal string values that mention restricted field names (AST-based FLS gate, no naive regex)', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: "Notes LIKE '%Salary discussion%'",
            userExplanation: 'Employees with Salary discussion in Notes',
        });

        const result = await resolver.PreviewSmartFilterInternal(
            'Employees',
            'Notes mentioning Salary discussion',
            undefined,
            userPayload,
            provider
        );

        expect(result.Success).toBe(true);
        expect(result.WhereClause).toBe("Notes LIKE '%Salary discussion%'");
    });

    it('fails closed when generated SQL references an FLS-denied column directly or via base view qualifier', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        const resolver = new TestableSmartFilterPreviewResolver({
            whereClause: 'Salary > 100000',
            userExplanation: 'High salary employees',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'High earners', undefined, userPayload, provider)
        ).rejects.toThrow();

        const qualifiedResolver = new TestableSmartFilterPreviewResolver({
            whereClause: 'vwEmployees.Salary > 100000',
            userExplanation: 'Qualified high salary employees',
        });

        await expect(
            qualifiedResolver.PreviewSmartFilterInternal('Employees', 'High earners', undefined, userPayload, provider)
        ).rejects.toThrow();
    });

    it('fails closed on SQL injection (stacked statements, comments, unauthorized base table reference) on both SQL Server and PostgreSQL', async () => {
        const { entities } = makeEntityCatalog();
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = { email: intern.Email, userRecord: intern } as unknown as UserPayload;

        for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
            const provider = makeProvider(entities, dialect);

            const stackedResolver = new TestableSmartFilterPreviewResolver({
                whereClause: "FullName = 'A'; DROP TABLE hr.Employee",
                userExplanation: 'Malicious',
            });
            await expect(
                stackedResolver.PreviewSmartFilterInternal('Employees', 'Malicious', undefined, userPayload, provider)
            ).rejects.toThrow();

            const baseTableResolver = new TestableSmartFilterPreviewResolver({
                whereClause: 'ID IN (SELECT ID FROM hr.Employee)',
                userExplanation: 'Base table escape',
            });
            await expect(
                baseTableResolver.PreviewSmartFilterInternal('Employees', 'Base table', undefined, userPayload, provider)
            ).rejects.toThrow();

            const commentResolver = new TestableSmartFilterPreviewResolver({
                whereClause: "FullName = 'Alice' /* hidden */",
                userExplanation: 'Comment injection',
            });
            await expect(
                commentResolver.PreviewSmartFilterInternal('Employees', 'Comments', undefined, userPayload, provider)
            ).rejects.toThrow();
        }
    });
});
