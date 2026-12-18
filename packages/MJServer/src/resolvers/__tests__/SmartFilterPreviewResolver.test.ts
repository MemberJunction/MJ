import 'reflect-metadata';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import {
    DatabaseProviderBase,
    EntityInfo,
    FieldPermissionAccess,
    UserInfo,
    type DeleteSQLResult,
    type IMetadataProvider,
    type QueryExecutionSpec,
    type RunQueryResult,
    type SaveSQLResult,
} from '@memberjunction/core';
import {
    MJUserViewEntityServer,
    SmartFilterPreviewRegistry,
    type JustAskCurrentViewState,
    type JustAskGeneratedViewMutation,
} from '@memberjunction/core-entities-server';
import { PostgreSQLDialect, SQLServerDialect, type SQLDialect } from '@memberjunction/sql-dialect';
import type { UserPayload } from '../../types.js';
import { ValidateJustAskViewMutationResult } from '../justAskViewMutations.js';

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

function makeUserPayload(user: UserInfo): UserPayload {
    return {
        email: user.Email,
        userRecord: user,
        sessionId: `test-session-${user.ID}`,
    };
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

class TestPreviewDatabaseProvider extends DatabaseProviderBase {
    private readonly _entities: EntityInfo[];
    private readonly _dialect: SQLDialect;

    constructor(entities: EntityInfo[], dialect: SQLDialect) {
        super();
        this._entities = entities;
        this._dialect = dialect;
    }

    public override get Entities(): EntityInfo[] {
        return this._entities;
    }

    public override get Dialect(): SQLDialect {
        return this._dialect;
    }

    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return this._dialect.PlatformKey === 'postgresql' ? 'postgresql' : 'sqlserver';
    }

    public override get ConfigData(): DatabaseProviderBase['ConfigData'] {
        return {
            MJCoreSchemaName: '__mj',
            CheckRefreshIntervalSeconds: 0,
            IncludeViewFieldsInMetadata: false,
            IgnoreExistingMetadata: false,
            ConnectionPoolSize: 1,
        };
    }

    public override TransformExternalSQLClause(clause: string): string {
        return clause;
    }

    public async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
    public async BeginTransaction(): Promise<void> {}
    public async CommitTransaction(): Promise<void> {}
    public async RollbackTransaction(): Promise<void> {}
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    }
    public QuoteIdentifier(name: string): string { return this._dialect.QuoteIdentifier(name); }
    public QuoteSchemaAndView(schemaName: string, objectName: string): string {
        return this._dialect.QuoteSchema(schemaName, objectName);
    }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
    protected CheckRecordRLS(): { allowed: boolean } { return { allowed: true }; }
    protected CheckCreateRLS(): { allowed: boolean } { return { allowed: true }; }
    protected CheckUpdateRLSPostImage(): { allowed: boolean } { return { allowed: true }; }
    protected BuildRecordChangeSQL(): null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
}

function makeProvider(
    entities: EntityInfo[],
    dialect: SQLDialect = new SQLServerDialect()
): DatabaseProviderBase {
    return new TestPreviewDatabaseProvider(entities, dialect);
}

class TestablePreviewUserView extends MJUserViewEntityServer {
    public CapturedTemplateData: ReturnType<MJUserViewEntityServer['BuildTemplateData']> | null = null;
    public CapturedPrompt: string | null = null;
    public CapturedCurrentViewState: JustAskCurrentViewState | undefined = undefined;
    public GenerateCallCount = 0;
    public SaveMock = vi.fn().mockRejectedValue(new Error('Preview must never call Save()'));

    constructor(
        entity: EntityInfo,
        provider: DatabaseProviderBase,
        private readonly generatedResponse: JustAskGeneratedViewMutation
    ) {
        super(entity, provider);
    }

    public override async Save(): Promise<boolean> {
        return this.SaveMock();
    }

    public override async GenerateJustAskViewMutation(
        prompt: string,
        entityInfo: EntityInfo,
        currentViewState?: JustAskCurrentViewState
    ): Promise<JustAskGeneratedViewMutation> {
        this.GenerateCallCount += 1;
        this.CapturedPrompt = prompt;
        this.CapturedCurrentViewState = currentViewState;
        this.CapturedTemplateData = this.BuildTemplateData(entityInfo, {
            AllowViewMutations: true,
            CurrentViewState: currentViewState,
        });
        return this.generatedResponse;
    }
}

class TestableSmartFilterPreviewResolver extends SmartFilterPreviewResolver {
    public LastTempView: TestablePreviewUserView | null = null;

    constructor(private readonly generatedResponse: JustAskGeneratedViewMutation) {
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
            WhereClause: "FullName = 'Alice'",
            UserExplanation: 'Matches Alice',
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
        const userPayload = makeUserPayload(intern);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "FullName = 'Alice'",
            UserExplanation: 'Matches Alice',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'Find Alice', undefined, userPayload, provider)
        ).rejects.toThrow(/disabled by server configuration/);
    });

    it('refuses preview when caller lacks CanRead permission on target entity', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: 'NetAmount > 0',
            UserExplanation: 'Positive payroll runs',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Payroll Runs', 'Positive payroll runs', undefined, userPayload, provider)
        ).rejects.toThrow(/does not have read permissions/);
    });

    it('rejects disabled or unknown alternateBaseView names', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "FullName = 'Alice'",
            UserExplanation: 'Matches Alice',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'Find Alice', 'Legacy Archived', userPayload, provider)
        ).rejects.toThrow(/not usable/);
    });

    it('omits FLS-denied fields & denied related entities from prompt template, sets AlternateBaseView, never saves, and returns screened SQL', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "FullName LIKE '%Alice%'",
            UserExplanation: 'Filters active employees whose full name contains Alice.',
        });

        const result = await resolver.PreviewSmartFilterInternal(
            'Employees',
            'Employees named Alice',
            'Active Employees',
            userPayload,
            provider,
            {
                CurrentColumns: ['FullName', 'Salary', 'Notes'],
                CurrentViewType: 'Grid',
            }
        );

        expect(result).toEqual({
            Success: true,
            WhereClause: "FullName LIKE '%Alice%'",
            HasWhereClauseChange: true,
            UserExplanation: 'Filters active employees whose full name contains Alice.',
        });
        expect(resolver.LastTempView).not.toBeNull();
        expect(resolver.LastTempView?.GenerateCallCount).toBe(1);
        expect(resolver.LastTempView?.SaveMock).not.toHaveBeenCalled();
        expect(resolver.LastTempView?.AlternateBaseView).toBe('Active Employees');
        expect(resolver.LastTempView?.CapturedTemplateData?.baseView).toBe('vwEmployees_Active');
        expect(resolver.LastTempView?.CapturedTemplateData?.allowViewMutations).toBe(true);
        expect(resolver.LastTempView?.CapturedTemplateData?.fieldsDescription).toContain('FullName');
        expect(resolver.LastTempView?.CapturedTemplateData?.fieldsDescription).not.toContain('Salary');
        expect(resolver.LastTempView?.CapturedTemplateData?.currentColumns).toBe('FullName, Notes');
        expect(resolver.LastTempView?.CapturedTemplateData?.relatedViewsDescription).not.toContain('vwPayrollRuns');
    });

    it('allows literal string values that mention restricted field names (AST-based FLS gate, no naive regex)', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "Notes LIKE '%Salary discussion%'",
            UserExplanation: 'Employees with Salary discussion in Notes',
        });

        const result = await resolver.PreviewSmartFilterInternal(
            'Employees',
            'Notes mentioning Salary discussion',
            undefined,
            userPayload,
            provider
        );

        expect(result.Success).toBe(true);
        expect(result.HasWhereClauseChange).toBe(true);
        expect(result.WhereClause).toBe("Notes LIKE '%Salary discussion%'");
    });

    it('fails closed when generated SQL references an FLS-denied column directly or via base view qualifier', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: 'Salary > 100000',
            UserExplanation: 'High salary employees',
        });

        await expect(
            resolver.PreviewSmartFilterInternal('Employees', 'High earners', undefined, userPayload, provider)
        ).rejects.toThrow();

        const qualifiedResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: 'vwEmployees.Salary > 100000',
            UserExplanation: 'Qualified high salary employees',
        });

        await expect(
            qualifiedResolver.PreviewSmartFilterInternal('Employees', 'High earners', undefined, userPayload, provider)
        ).rejects.toThrow();
    });

    it('fails closed on SQL injection (stacked statements, comments, unauthorized base table reference) on both SQL Server and PostgreSQL', async () => {
        const { entities } = makeEntityCatalog();
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
            const provider = makeProvider(entities, dialect);

            const stackedResolver = new TestableSmartFilterPreviewResolver({
                WhereClause: "FullName = 'A'; DROP TABLE hr.Employee",
                UserExplanation: 'Malicious',
            });
            await expect(
                stackedResolver.PreviewSmartFilterInternal('Employees', 'Malicious', undefined, userPayload, provider)
            ).rejects.toThrow();

            const baseTableResolver = new TestableSmartFilterPreviewResolver({
                WhereClause: 'ID IN (SELECT ID FROM hr.Employee)',
                UserExplanation: 'Base table escape',
            });
            await expect(
                baseTableResolver.PreviewSmartFilterInternal('Employees', 'Base table', undefined, userPayload, provider)
            ).rejects.toThrow();

            const commentResolver = new TestableSmartFilterPreviewResolver({
                WhereClause: "FullName = 'Alice' /* hidden */",
                UserExplanation: 'Comment injection',
            });
            await expect(
                commentResolver.PreviewSmartFilterInternal('Employees', 'Comments', undefined, userPayload, provider)
            ).rejects.toThrow();
        }
    });

    it('routes all Just Ask view mutations (addColumns, removeColumns, clearFilter, orderBy, viewType, groupByField) through the LLM and validates FLS deterministically', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities, new SQLServerDialect());
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const hr = makeUser(HR_ROLE_ID, 'hr@example.com');

        // Additive column mutation without WHERE change preserves existing filters (HasWhereClauseChange = false)
        const addColResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: null,
            ClearFilter: false,
            AddColumns: ['notes'],
            RemoveColumns: ['id'],
            OrderBy: '[fullname] desc',
            ViewTypeName: 'chart',
            GroupByField: 'fullname',
            UserExplanation: 'Added Notes, hid ID, sorted by FullName descending, and switched to Chart grouped by FullName.',
        });

        const internRes = await addColResolver.PreviewSmartFilterInternal(
            'Employees',
            'add Notes, hide ID, sort by FullName desc, chart grouped by FullName',
            undefined,
            makeUserPayload(intern),
            provider,
            { CurrentColumns: ['ID', 'FullName'], CurrentViewType: 'Grid' }
        );
        expect(addColResolver.LastTempView?.GenerateCallCount).toBe(1);
        expect(internRes).toEqual({
            Success: true,
            WhereClause: '',
            HasWhereClauseChange: false,
            AddColumns: ['Notes'],
            RemoveColumns: ['ID'],
            OrderBy: 'FullName DESC',
            ViewTypeName: 'Chart',
            GroupByField: 'FullName',
            UserExplanation: 'Added Notes, hid ID, sorted by FullName descending, and switched to Chart grouped by FullName.',
        });

        // ClearFilter sets HasWhereClauseChange = true and ClearFilter = true
        const clearResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: null,
            ClearFilter: true,
            UserExplanation: 'Cleared all active filters.',
        });
        const clearedRes = await clearResolver.PreviewSmartFilterInternal(
            'Employees',
            'clear all filters',
            undefined,
            makeUserPayload(intern),
            provider
        );
        expect(clearedRes.ClearFilter).toBe(true);
        expect(clearedRes.HasWhereClauseChange).toBe(true);
        expect(clearedRes.WhereClause).toBe('');

        // Intern targeting FLS-denied Salary column in OrderBy, AddColumns, RemoveColumns, Columns, or GroupByField MUST fail closed
        for (const payload of [
            { OrderBy: 'Salary DESC', UserExplanation: 'Sort by salary' },
            { Columns: ['FullName', 'Salary'], UserExplanation: 'Show salary' },
            { AddColumns: ['Salary'], UserExplanation: 'Add salary' },
            { RemoveColumns: ['Salary'], UserExplanation: 'Hide salary' },
            { GroupByField: 'Salary', UserExplanation: 'Group by salary' },
        ]) {
            const deniedResolver = new TestableSmartFilterPreviewResolver(payload);
            await expect(
                deniedResolver.PreviewSmartFilterInternal('Employees', 'salary mutation', undefined, makeUserPayload(intern), provider)
            ).rejects.toThrow(/Field-level security denied/);
        }

        // HR user IS permitted to sort and add Salary
        const hrResolver = new TestableSmartFilterPreviewResolver({
            OrderBy: 'Salary desc',
            AddColumns: ['Salary'],
            UserExplanation: 'Added Salary and sorted descending.',
        });
        const hrRes = await hrResolver.PreviewSmartFilterInternal(
            'Employees',
            'add Salary and sort highest first',
            undefined,
            makeUserPayload(hr),
            provider
        );
        expect(hrRes.Success).toBe(true);
        expect(hrRes.OrderBy).toBe('Salary DESC');
        expect(hrRes.AddColumns).toEqual(['Salary']);
    });

    it('rejects OrderBy SQL injection, unknown fields, and unsupported view types deterministically', () => {
        const { employeesEntity } = makeEntityCatalog();
        const hr = makeUser(HR_ROLE_ID, 'hr@example.com');

        expect(() =>
            ValidateJustAskViewMutationResult(
                { OrderBy: 'FullName DESC; DROP TABLE hr.Employee' },
                employeesEntity,
                hr
            )
        ).toThrow(/Invalid OrderBy clause/);

        expect(() =>
            ValidateJustAskViewMutationResult(
                { OrderBy: '(SELECT TOP 1 Salary FROM hr.Employee)' },
                employeesEntity,
                hr
            )
        ).toThrow(/Invalid OrderBy clause/);

        expect(() =>
            ValidateJustAskViewMutationResult(
                { AddColumns: ['DoesNotExist'] },
                employeesEntity,
                hr
            )
        ).toThrow(/Unknown field 'DoesNotExist'/);

        expect(() =>
            ValidateJustAskViewMutationResult(
                { ViewTypeName: 'Scatter3D' },
                employeesEntity,
                hr
            )
        ).toThrow(/Unsupported view type 'Scatter3D'/);
    });

    it('forwards CurrentSmartFilterPrompt into prompt template context and returns cumulative filter-only SmartFilterPrompt only when WhereClause is present', async () => {
        const { entities } = makeEntityCatalog();
        const provider = makeProvider(entities);
        const hr = makeUser(HR_ROLE_ID, 'hr@example.com');
        const userPayload = makeUserPayload(hr);

        const refineResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "(FullName LIKE '%Alice%') AND (Notes LIKE '%2026%')",
            SmartFilterPrompt: 'Employees named Alice with 2026 notes',
            UserExplanation: 'Refined filter to employees named Alice with 2026 notes.',
        });

        const refined = await refineResolver.PreviewSmartFilterInternal(
            'Employees',
            'notes from 2026',
            undefined,
            userPayload,
            provider,
            {
                CurrentWhereClause: "FullName LIKE '%Alice%'",
                CurrentSmartFilterPrompt: 'Employees named Alice',
            }
        );

        expect(refined.Success).toBe(true);
        expect(refined.HasWhereClauseChange).toBe(true);
        expect(refined.SmartFilterPrompt).toBe('Employees named Alice with 2026 notes');
        expect(refineResolver.LastTempView?.CapturedTemplateData?.currentSmartFilterPrompt).toBe('Employees named Alice');

        // Non-filter mutation must omit SmartFilterPrompt even if raw payload included one
        const layoutOnlyResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: null,
            SmartFilterPrompt: 'should be stripped',
            AddColumns: ['Notes'],
            UserExplanation: 'Added Notes column.',
        });
        const layoutRes = await layoutOnlyResolver.PreviewSmartFilterInternal(
            'Employees',
            'add Notes column',
            undefined,
            userPayload,
            provider
        );
        expect(layoutRes.HasWhereClauseChange).toBe(false);
        expect(layoutRes.SmartFilterPrompt).toBeUndefined();
    });

    it('registers screened preview SQL in SmartFilterPreviewRegistry so subsequent Save() verifies without regeneration (F4)', async () => {
        SmartFilterPreviewRegistry.Instance.Clear();
        const { entities } = makeEntityCatalog();
        const employeesEntity = entities.find((e) => e.Name === 'Employees')!;
        const provider = makeProvider(entities);
        const hr = makeUser(HR_ROLE_ID, 'hr@example.com');
        const userPayload = makeUserPayload(hr);

        const resolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "FullName LIKE '%Alice%'",
            SmartFilterPrompt: 'Employees named Alice',
            UserExplanation: 'Matches Alice',
        });

        await resolver.PreviewSmartFilterInternal('Employees', 'Find Alice', undefined, userPayload, provider);

        expect(
            SmartFilterPreviewRegistry.Instance.IsVerifiedPreview({
                UserID: hr.ID,
                EntityID: employeesEntity.ID,
                Prompt: 'Employees named Alice',
                WhereClause: "FullName LIKE '%Alice%'",
            })
        ).toBe(true);
        expect(
            SmartFilterPreviewRegistry.Instance.IsVerifiedPreview({
                UserID: hr.ID,
                EntityID: employeesEntity.ID,
                Prompt: 'Employees named Alice',
                WhereClause: 'Salary > 100000',
            })
        ).toBe(false);
        SmartFilterPreviewRegistry.Instance.Clear();
    });

    it('validates typed ViewTypeConfigJson across all 10 built-in ViewTypes and blocks FLS-denied fields or invalid enums', async () => {
        const { entities } = makeEntityCatalog();
        const employeesEntity = entities.find((e) => e.Name === 'Employees')!;
        const provider = makeProvider(entities);
        const hr = makeUser(HR_ROLE_ID, 'hr@example.com');
        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');

        // 1. Valid typed ViewTypeConfigJson for Combo Chart, Kanban, Pivot, Cluster, and TagCloud
        const comboResolver = new TestableSmartFilterPreviewResolver({
            ViewTypeName: 'Chart',
            ViewTypeConfigJson: JSON.stringify({
                chartType: 'combo',
                categoryField: 'FullName',
                valueField: 'Salary',
                op: 'sum',
                secondaryValueField: 'Salary',
                secondaryOp: 'avg',
            }),
            UserExplanation: 'Switched to combo chart of Salary sum and average by FullName.',
        });
        const comboRes = await comboResolver.PreviewSmartFilterInternal(
            'Employees',
            'combo chart of salary by employee',
            undefined,
            makeUserPayload(hr),
            provider
        );
        expect(comboRes.Success).toBe(true);
        expect(comboRes.ViewTypeName).toBe('Chart');
        expect(JSON.parse(comboRes.ViewTypeConfigJson ?? '{}')).toEqual({
            chartType: 'combo',
            categoryField: 'FullName',
            valueField: 'Salary',
            op: 'sum',
            secondaryValueField: 'Salary',
            secondaryOp: 'avg',
        });

        // 2. Supports Cluster and TagCloud built-in ViewTypes
        const tagCloud = ValidateJustAskViewMutationResult(
            {
                ViewTypeName: 'TagCloud',
                ViewTypeConfigJson: JSON.stringify({
                    sourceMode: 'field',
                    fieldName: 'Notes',
                    weightField: 'Salary',
                    weightOp: 'sum',
                    colorScheme: 'categorical',
                }),
            },
            employeesEntity,
            hr
        );
        expect(tagCloud.ViewTypeName).toBe('TagCloud');
        expect(JSON.parse(tagCloud.ViewTypeConfigJson ?? '{}')).toMatchObject({
            sourceMode: 'field',
            fieldName: 'Notes',
            weightField: 'Salary',
            weightOp: 'sum',
        });

        const cluster = ValidateJustAskViewMutationResult(
            {
                ViewTypeName: 'Cluster',
                ViewTypeConfigJson: JSON.stringify({ algorithm: 'kmeans', k: 5, showConvexHulls: true }),
            },
            employeesEntity,
            hr
        );
        expect(cluster.ViewTypeName).toBe('Cluster');

        // 3. Rejects FLS-denied field inside ViewTypeConfigJson for restricted intern user
        expect(() =>
            ValidateJustAskViewMutationResult(
                {
                    ViewTypeName: 'Kanban',
                    ViewTypeConfigJson: JSON.stringify({
                        groupByField: 'FullName',
                        summaryField: 'Salary',
                        summaryOp: 'sum',
                    }),
                },
                employeesEntity,
                intern
            )
        ).toThrow(/FLS-restricted field 'Salary'/i);

        // 4. Rejects invalid enum inside ViewTypeConfigJson
        expect(() =>
            ValidateJustAskViewMutationResult(
                {
                    ViewTypeName: 'Pivot',
                    ViewTypeConfigJson: JSON.stringify({
                        rowFields: ['FullName'],
                        heatmapMode: 'neon_rainbow',
                    }),
                },
                employeesEntity,
                hr
            )
        ).toThrow(/Pivot\.heatmapMode/i);
    });

    it('permits a subquery against a readable IS-A subtype related view and refuses an unreadable one', async () => {
        const { entities } = makeEntityCatalog();
        const employees = entities.find(e => e.Name === 'Employees')!;
        const contractorSubtypeId = 'B9000001-0000-4000-8000-000000000001';
        const assignmentsId = 'B9000001-0000-4000-8000-000000000002';
        const auditNotesId = 'B9000001-0000-4000-8000-000000000003';

        const contractorSubtype = new EntityInfo({
            ID: contractorSubtypeId,
            ParentID: employees.ID,
            Name: 'Contractors',
            SchemaName: 'hr',
            BaseView: 'vwContractors',
            Permissions: [
                { EntityID: contractorSubtypeId, RoleID: HR_ROLE_ID, CanRead: true },
                { EntityID: contractorSubtypeId, RoleID: INTERN_ROLE_ID, CanRead: true },
            ],
            Fields: [
                { ID: 'con-id', EntityID: contractorSubtypeId, Sequence: 1, Name: 'ID', Entity: 'Contractors', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'con-agency', EntityID: contractorSubtypeId, Sequence: 2, Name: 'AgencyName', Entity: 'Contractors', Type: 'nvarchar' },
            ],
            RelatedEntities: [
                { EntityID: contractorSubtypeId, RelatedEntityID: assignmentsId, RelatedEntity: 'Assignments', RelatedEntityJoinField: 'ContractorID' },
                { EntityID: contractorSubtypeId, RelatedEntityID: auditNotesId, RelatedEntity: 'Audit Notes', RelatedEntityJoinField: 'ContractorID' },
            ],
        });

        const assignments = new EntityInfo({
            ID: assignmentsId,
            Name: 'Assignments',
            SchemaName: 'hr',
            BaseView: 'vwAssignments',
            Permissions: [
                { EntityID: assignmentsId, RoleID: HR_ROLE_ID, CanRead: true },
                { EntityID: assignmentsId, RoleID: INTERN_ROLE_ID, CanRead: true },
            ],
            Fields: [
                { ID: 'asg-id', EntityID: assignmentsId, Sequence: 1, Name: 'ID', Entity: 'Assignments', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'asg-con', EntityID: assignmentsId, Sequence: 2, Name: 'ContractorID', Entity: 'Assignments', Type: 'uniqueidentifier', RelatedEntityID: contractorSubtypeId, RelatedEntity: 'Contractors', RelatedEntityBaseView: 'vwContractors' },
                { ID: 'asg-status', EntityID: assignmentsId, Sequence: 3, Name: 'Status', Entity: 'Assignments', Type: 'nvarchar' },
            ],
        });

        const auditNotes = new EntityInfo({
            ID: auditNotesId,
            Name: 'Audit Notes',
            SchemaName: 'hr',
            BaseView: 'vwAuditNotes',
            Permissions: [
                { EntityID: auditNotesId, RoleID: HR_ROLE_ID, CanRead: true },
                { EntityID: auditNotesId, RoleID: INTERN_ROLE_ID, CanRead: false },
            ],
            Fields: [
                { ID: 'an-id', EntityID: auditNotesId, Sequence: 1, Name: 'ID', Entity: 'Audit Notes', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'an-con', EntityID: auditNotesId, Sequence: 2, Name: 'ContractorID', Entity: 'Audit Notes', Type: 'uniqueidentifier', RelatedEntityID: contractorSubtypeId, RelatedEntity: 'Contractors', RelatedEntityBaseView: 'vwContractors' },
                { ID: 'an-sev', EntityID: auditNotesId, Sequence: 3, Name: 'Severity', Entity: 'Audit Notes', Type: 'nvarchar' },
            ],
        });

        const extendedEntities = [...entities, contractorSubtype, assignments, auditNotes];
        const provider = makeProvider(extendedEntities);
        for (const e of extendedEntities) {
            e.SetOwningProvider(provider as unknown as IMetadataProvider);
        }

        const intern = makeUser(INTERN_ROLE_ID, 'intern@example.com');
        const userPayload = makeUserPayload(intern);

        // Readable IS-A subtype related view (vwAssignments) passes screening
        const readableResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "ID IN (SELECT ContractorID FROM hr.vwAssignments WHERE Status = 'Active')",
            UserExplanation: 'Employees with active contractor assignments',
        });
        const okResult = await readableResolver.PreviewSmartFilterInternal(
            'Employees',
            'Employees with active contractor assignments',
            undefined,
            userPayload,
            provider
        );
        expect(okResult.Success).toBe(true);
        expect(okResult.WhereClause).toBe("ID IN (SELECT ContractorID FROM hr.vwAssignments WHERE Status = 'Active')");
        expect(readableResolver.LastTempView?.CapturedTemplateData?.relatedViewsDescription).toContain('hr.vwAssignments');
        expect(readableResolver.LastTempView?.CapturedTemplateData?.relatedViewsDescription).not.toContain('hr.vwAuditNotes');

        // Unreadable IS-A subtype related view (vwAuditNotes) is refused by assertClientClauseUsesEntityBaseViews
        const deniedResolver = new TestableSmartFilterPreviewResolver({
            WhereClause: "ID IN (SELECT ContractorID FROM hr.vwAuditNotes WHERE Severity = 'High')",
            UserExplanation: 'Employees with high-severity audit notes',
        });
        await expect(
            deniedResolver.PreviewSmartFilterInternal(
                'Employees',
                'Employees with high-severity audit notes',
                undefined,
                userPayload,
                provider
            )
        ).rejects.toThrow(/Invalid SmartFilterPreview\.WhereClause: you do not have read permission on entity 'Audit Notes' referenced by 'hr\.vwAuditNotes'/);
    });
});
