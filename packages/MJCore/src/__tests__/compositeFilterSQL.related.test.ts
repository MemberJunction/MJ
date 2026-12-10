import { describe, expect, it } from 'vitest';
import { EntityFieldInfo, EntityInfo } from '../generic/entityInfo';
import { FieldSecurityError } from '../generic/fieldSecuritySQLGate';
import { CompositeFilter } from '../generic/filters/compositeFilter';
import {
    CanonicalCompositeFilterKey,
    CompositeFilterSQLCompiler,
} from '../generic/filters/compositeFilterSQL';
import { FilterOf } from '../generic/filters/filterBuilder';
import {
    ListFilterError,
    type CompositeFilterDescriptor,
    type FilterNode,
} from '../generic/filters/filter.types';
import { UserInfo } from '../generic/securityInfo';

function makeField(init: {
    Name: string;
    TSType: 'string' | 'number' | 'boolean' | 'Date';
    Type: string;
    AllowsNull?: boolean;
    IsPrimaryKey?: boolean;
    RelatedEntityID?: string | null;
    RelatedEntity?: string | null;
    RelatedEntityFieldName?: string | null;
    EntityIDFieldName?: string | null;
    IsSoftPK?: boolean;
}): EntityFieldInfo {
    const f = new EntityFieldInfo({
        ID: `field-${init.Name}`,
        Name: init.Name,
        Sequence: 1,
        Type: init.Type,
        AllowsNull: init.AllowsNull ?? true,
        IsPrimaryKey: init.IsPrimaryKey ?? false,
        RelatedEntityID: init.RelatedEntityID ?? null,
        RelatedEntity: init.RelatedEntity ?? null,
        RelatedEntityFieldName: init.RelatedEntityFieldName ?? null,
        EntityIDFieldName: init.EntityIDFieldName ?? null,
        IsSoftPK: init.IsSoftPK ?? false,
    });
    Object.defineProperty(f, 'TSType', { value: init.TSType, configurable: true });
    return f;
}

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: EntityFieldInfo[];
    CanRead?: boolean;
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
        SchemaName: init.SchemaName,
    });
    Object.defineProperty(entity, '_fields', { value: init.Fields, writable: true, configurable: true });
    Object.defineProperty(entity, 'GetUserPermisions', {
        value: () => ({ CanRead: init.CanRead ?? true }),
        configurable: true,
    });
    return entity;
}

function buildCoreFixture() {
    const USERS_ID = '10000000-0000-0000-0000-000000000001';
    const ROLES_ID = '10000000-0000-0000-0000-000000000002';
    const USER_ROLES_ID = '10000000-0000-0000-0000-000000000003';
    const RECORD_CHANGES_ID = '10000000-0000-0000-0000-000000000004';
    const LISTS_ID = '10000000-0000-0000-0000-000000000005';
    const LIST_DETAILS_ID = '10000000-0000-0000-0000-000000000006';
    const COMPOSITE_ID = '10000000-0000-0000-0000-000000000007';

    const users = makeEntity({
        ID: USERS_ID,
        Name: 'MJ: Users',
        SchemaName: '__mj',
        BaseTable: 'User',
        BaseView: 'vwUsers',
        Fields: [
            makeField({ Name: 'ID', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'Name', TSType: 'string', Type: 'nvarchar' }),
            makeField({ Name: 'IsActive', TSType: 'boolean', Type: 'bit' }),
            makeField({ Name: 'ManagerID', TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: USERS_ID, RelatedEntity: 'MJ: Users', RelatedEntityFieldName: 'ID' }),
            makeField({ Name: '__mj_CreatedAt', TSType: 'Date', Type: 'datetimeoffset' }),
        ],
    });

    const roles = makeEntity({
        ID: ROLES_ID,
        Name: 'MJ: Roles',
        SchemaName: '__mj',
        BaseTable: 'Role',
        BaseView: 'vwRoles',
        Fields: [
            makeField({ Name: 'ID', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'Name', TSType: 'string', Type: 'nvarchar' }),
            makeField({ Name: 'SecretNote', TSType: 'string', Type: 'nvarchar' }),
        ],
    });

    const userRoles = makeEntity({
        ID: USER_ROLES_ID,
        Name: 'MJ: User Roles',
        SchemaName: '__mj',
        BaseTable: 'UserRole',
        BaseView: 'vwUserRoles',
        Fields: [
            makeField({ Name: 'ID', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'UserID', TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: USERS_ID, RelatedEntity: 'MJ: Users', RelatedEntityFieldName: 'ID' }),
            makeField({ Name: 'RoleID', TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: ROLES_ID, RelatedEntity: 'MJ: Roles', RelatedEntityFieldName: 'ID' }),
            makeField({ Name: 'Role', TSType: 'string', Type: 'nvarchar' }),
        ],
    });

    const recordChanges = makeEntity({
        ID: RECORD_CHANGES_ID,
        Name: 'MJ: Record Changes',
        SchemaName: '__mj',
        BaseTable: 'RecordChange',
        BaseView: 'vwRecordChanges',
        Fields: [
            makeField({ Name: 'ID', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'EntityID', TSType: 'string', Type: 'uniqueidentifier' }),
            makeField({ Name: 'RecordID', TSType: 'string', Type: 'nvarchar', EntityIDFieldName: 'EntityID' }),
            makeField({ Name: 'Type', TSType: 'string', Type: 'nvarchar' }),
            makeField({ Name: 'ChangedAt', TSType: 'Date', Type: 'datetimeoffset' }),
        ],
    });

    const lists = makeEntity({
        ID: LISTS_ID,
        Name: 'MJ: Lists',
        SchemaName: '__mj',
        BaseTable: 'List',
        BaseView: 'vwLists',
        Fields: [
            makeField({ Name: 'ID', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'EntityID', TSType: 'string', Type: 'uniqueidentifier' }),
            makeField({ Name: 'Name', TSType: 'string', Type: 'nvarchar' }),
        ],
    });

    const listDetails = makeEntity({
        ID: LIST_DETAILS_ID,
        Name: 'MJ: List Details',
        SchemaName: '__mj',
        BaseTable: 'ListDetail',
        BaseView: 'vwListDetails',
        Fields: [
            makeField({ Name: 'ID', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'ListID', TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: LISTS_ID, RelatedEntity: 'MJ: Lists', RelatedEntityFieldName: 'ID' }),
            makeField({ Name: 'RecordID', TSType: 'string', Type: 'nvarchar' }),
        ],
    });

    const compositePkEntity = makeEntity({
        ID: COMPOSITE_ID,
        Name: 'Composite Key Entity',
        SchemaName: '__mj',
        BaseTable: 'CompositeKey',
        BaseView: 'vwCompositeKeys',
        Fields: [
            makeField({ Name: 'KeyA', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            makeField({ Name: 'KeyB', TSType: 'string', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
        ],
    });

    return {
        users,
        roles,
        userRoles,
        recordChanges,
        lists,
        listDetails,
        compositePkEntity,
        entities: [users, roles, userRoles, recordChanges, lists, listDetails, compositePkEntity],
    };
}

describe('CompositeFilterSQLCompiler — RelatedFilterDescriptor (dual dialect)', () => {
    it('compiles reverse 1-hop and 2-hop related filters with outer unaliased view correlation on SQL Server and PostgreSQL', () => {
        const fx = buildCoreFixture();
        const filter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: 'Administrator' }],
                                },
                            },
                        ],
                    },
                },
            ],
        };

        const sqlServer = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'sqlserver',
            entities: fx.entities,
            outerRelation: { schemaName: '__mj', viewName: 'vwUsersActive' },
            resolveEntityHopSecurity: () => ({}),
        });
        expect(sqlServer.whereClause).toContain('EXISTS (SELECT 1 FROM [__mj].[vwUserRoles] AS [_mj_r0] WHERE [_mj_r0].[UserID] = [__mj].[vwUsersActive].[ID]');
        expect(sqlServer.whereClause).toContain('EXISTS (SELECT 1 FROM [__mj].[vwRoles] AS [_mj_r1] WHERE [_mj_r1].[ID] = [_mj_r0].[RoleID] AND (([_mj_r1].[Name] = @f0)))');
        expect(sqlServer.parameters).toEqual({ f0: 'Administrator' });

        const pg = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'postgresql',
            entities: fx.entities,
            outerRelation: { schemaName: '__mj', viewName: 'vwUsersActive' },
            resolveEntityHopSecurity: () => ({}),
        });
        expect(pg.whereClause).toContain('EXISTS (SELECT 1 FROM "__mj"."vwUserRoles" AS "_mj_r0" WHERE "_mj_r0"."UserID" = "__mj"."vwUsersActive"."ID"');
        expect(pg.whereClause).toContain('EXISTS (SELECT 1 FROM "__mj"."vwRoles" AS "_mj_r1" WHERE "_mj_r1"."ID" = "_mj_r0"."RoleID" AND (("_mj_r1"."Name" = @f0)))');
        expect(pg.parameters).toEqual({ f0: 'Administrator' });
    });

    it('compiles self-hop and NOT EXISTS (quantifier: none)', () => {
        const fx = buildCoreFixture();
        const filter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: { kind: 'forward', field: 'ManagerID', relatedEntity: 'MJ: Users' },
                    quantifier: 'none',
                    where: {
                        logic: 'and',
                        filters: [{ field: 'IsActive', operator: 'eq', value: false }],
                    },
                },
            ],
        };

        const compiled = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'sqlserver',
            entities: fx.entities,
            resolveEntityHopSecurity: () => ({}),
        });
        expect(compiled.whereClause).toContain('NOT EXISTS (SELECT 1 FROM [__mj].[vwUsers] AS [_mj_r0] WHERE [_mj_r0].[ID] = [__mj].[vwUsers].[ManagerID] AND (([_mj_r0].[IsActive] = @f0)))');
        expect(compiled.parameters).toEqual({ f0: false });
    });

    it('compiles polymorphic hops with dual encoding (bare UUID and ID|<uuid>) on both SQL Server and PostgreSQL', () => {
        const fx = buildCoreFixture();
        const filter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: {
                        kind: 'polymorphic',
                        relatedEntity: 'MJ: Record Changes',
                        entityIdField: 'EntityID',
                        recordIdField: 'RecordID',
                    },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [{ field: 'Type', operator: 'eq', value: 'Update' }],
                    },
                },
            ],
        };

        const ss = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'sqlserver',
            entities: fx.entities,
            resolveEntityHopSecurity: () => ({}),
        });
        expect(ss.whereClause).toContain('[_mj_r0].[EntityID] = @f0');
        expect(ss.whereClause).toContain('[_mj_r0].[RecordID] = CAST([__mj].[vwUsers].[ID] AS NVARCHAR(750))');
        expect(ss.whereClause).toContain(`[_mj_r0].[RecordID] = CONCAT(N'ID|', CAST([__mj].[vwUsers].[ID] AS NVARCHAR(750)))`);
        expect(ss.parameters.f0).toBe(fx.users.ID);
        expect(ss.parameters.f1).toBe('Update');

        const pg = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'postgresql',
            entities: fx.entities,
            resolveEntityHopSecurity: () => ({}),
        });
        expect(pg.whereClause).toContain('"_mj_r0"."EntityID" = @f0');
        expect(pg.whereClause).toContain('LOWER("_mj_r0"."RecordID") = LOWER(CAST("__mj"."vwUsers"."ID" AS TEXT))');
        expect(pg.whereClause).toContain(`LOWER('ID|' || CAST("__mj"."vwUsers"."ID" AS TEXT))`);
        expect(pg.parameters.f0).toBe(fx.users.ID);
        expect(pg.parameters.f1).toBe('Update');
    });

    it('enforces DefaultMaxRelatedDepth = 4 and HardMaxRelatedDepth = 8', () => {
        const fx = buildCoreFixture();
        const buildNested = (depth: number): CompositeFilterDescriptor => {
            let inner: CompositeFilterDescriptor = {
                logic: 'and',
                filters: [{ field: 'IsActive', operator: 'eq', value: true }],
            };
            for (let i = 0; i < depth; i++) {
                inner = {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'forward', field: 'ManagerID', relatedEntity: 'MJ: Users' },
                            quantifier: 'any',
                            where: inner,
                        },
                    ],
                };
            }
            return inner;
        };

        // Depth 4 succeeds by default
        expect(() =>
            CompositeFilterSQLCompiler.Compile(buildNested(4), fx.users, {
                entities: fx.entities,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).not.toThrow();

        // Depth 5 fails by default
        expect(() =>
            CompositeFilterSQLCompiler.Compile(buildNested(5), fx.users, {
                entities: fx.entities,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).toThrow(/depth.*4/i);

        // Depth 5 succeeds when maxRelatedDepth is raised to 6
        expect(() =>
            CompositeFilterSQLCompiler.Compile(buildNested(5), fx.users, {
                entities: fx.entities,
                maxRelatedDepth: 6,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).not.toThrow();

        // Depth > 8 is always refused even if caller passes maxRelatedDepth: 99
        expect(() =>
            CompositeFilterSQLCompiler.Compile(buildNested(9), fx.users, {
                entities: fx.entities,
                maxRelatedDepth: 99,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).toThrow(/depth.*8/i);
    });

    it('enforces per-hop security (RLS parameter rebinding without collision + FLS on target hop)', () => {
        const fx = buildCoreFixture();
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Reader', Email: 'r@example.com' });

        // Enable FLS denying SecretNote on Roles
        Object.defineProperty(fx.roles, 'FieldLevelSecurityApplies', { value: true, configurable: true });
        Object.defineProperty(fx.roles, 'GetDeniedReadFields', {
            value: () => new Set(['secretnote']),
            configurable: true,
        });

        const flsViolation: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'SecretNote', operator: 'eq', value: 'top-secret' }],
                                },
                            },
                        ],
                    },
                },
            ],
        };

        expect(() =>
            CompositeFilterSQLCompiler.Compile(flsViolation, fx.users, {
                user,
                entities: fx.entities,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).toThrow(FieldSecurityError);

        // Verify AssertFieldsAllowed also catches inner-hop FLS violation
        expect(() =>
            CompositeFilterSQLCompiler.AssertFieldsAllowed(flsViolation, fx.users, user, false, fx.entities),
        ).toThrow(FieldSecurityError);

        // P8: Verify legacy 3-argument AssertFieldsAllowed call works identically to BASE
        expect(() =>
            CompositeFilterSQLCompiler.AssertFieldsAllowed(
                { logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'UI' }] },
                fx.roles,
                user,
            ),
        ).not.toThrow();
        expect(() =>
            CompositeFilterSQLCompiler.AssertFieldsAllowed(
                { logic: 'and', filters: [{ field: 'SecretNote', operator: 'eq', value: 'x' }] },
                fx.roles,
                user,
            ),
        ).toThrow(FieldSecurityError);

        // S1: Compiling related or list hops without resolveEntityHopSecurity (and without allowUnsecuredValidationOnly)
        // MUST fail closed so no caller can accidentally emit unprotected EXISTS SQL.
        const simpleRelated: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [] },
                },
            ],
        };
        expect(() =>
            CompositeFilterSQLCompiler.Compile(simpleRelated, fx.users, { entities: fx.entities }),
        ).toThrow(/resolveEntityHopSecurity/i);

        // allowUnsecuredValidationOnly permits metadata/shape validation when explicitly opted in
        expect(() =>
            CompositeFilterSQLCompiler.Compile(simpleRelated, fx.users, {
                entities: fx.entities,
                allowUnsecuredValidationOnly: true,
            }),
        ).not.toThrow();

        // S1: allowUnsecuredValidationOnly STILL enforces user CanRead when user is supplied
        Object.defineProperty(fx.userRoles, 'GetUserPermisions', {
            value: () => ({ CanRead: false }),
            configurable: true,
        });
        expect(() =>
            CompositeFilterSQLCompiler.Compile(simpleRelated, fx.users, {
                user,
                entities: fx.entities,
                allowUnsecuredValidationOnly: true,
            }),
        ).toThrow(/Read permission/i);
        // Restore default permission for subsequent assertions
        Object.defineProperty(fx.userRoles, 'GetUserPermisions', {
            value: () => ({ CanRead: true }),
            configurable: true,
        });

        // S2: Reverse hop refuses non-declared entityKeyField values fail-closed
        const badReverseKey: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: {
                        kind: 'reverse',
                        relatedEntity: 'MJ: User Roles',
                        joinField: 'UserID',
                        entityKeyField: 'Name',
                    },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [] },
                },
            ],
        };
        expect(() =>
            CompositeFilterSQLCompiler.Compile(badReverseKey, fx.users, {
                entities: fx.entities,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).toThrow(/does not match the declared parent key/i);

        // S2: Reverse hop allows matching declared entityKeyField ('ID')
        const okReverseKey: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: {
                        kind: 'reverse',
                        relatedEntity: 'MJ: User Roles',
                        joinField: 'UserID',
                        entityKeyField: 'ID',
                    },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [] },
                },
            ],
        };
        expect(() =>
            CompositeFilterSQLCompiler.Compile(okReverseKey, fx.users, {
                entities: fx.entities,
                resolveEntityHopSecurity: () => ({}),
            }),
        ).not.toThrow();

        // Verify per-hop RLS injection + parameter rebinding with zero collision across two hops
        const multiHopOk: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: 'UI' }],
                                },
                            },
                        ],
                    },
                },
            ],
        };

        const compiled = CompositeFilterSQLCompiler.Compile(multiHopOk, fx.users, {
            platform: 'sqlserver',
            user,
            entities: fx.entities,
            resolveEntityHopSecurity: ({ entityInfo, alias }) => ({
                rlsWhereClause: `[${alias}].[TenantID] = @_hoprls_0`,
                parameters: { _hoprls_0: `tenant-for-${entityInfo.Name}` },
            }),
        });
        expect(compiled.whereClause).toContain('[_mj_r0].[TenantID] = @f0');
        expect(compiled.whereClause).toContain('[_mj_r1].[TenantID] = @f1');
        expect(compiled.parameters).toEqual({
            f0: 'tenant-for-MJ: User Roles',
            f1: 'tenant-for-MJ: Roles',
            f2: 'UI',
        });
    });
});

describe('CompositeFilterSQLCompiler — ListFilterDescriptor & RelativeDateValue', () => {
    it('compiles ListFilterDescriptor (any & none) with INNER JOIN vwLists and dual RecordID encoding on both dialects', () => {
        const fx = buildCoreFixture();
        const listId = '22222222-3333-4444-5555-666666666666';
        const filter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                { list: { listId }, quantifier: 'any' },
                { list: { listId: '33333333-4444-5555-6666-777777777777' }, quantifier: 'none' },
            ],
        };

        // Missing validateListReference fails closed
        expect(() =>
            CompositeFilterSQLCompiler.Compile(filter, fx.users, { entities: fx.entities }),
        ).toThrow(ListFilterError);

        // Validator refusal propagates for BOTH any and none
        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                { logic: 'and', filters: [{ list: { listId }, quantifier: 'none' }] },
                fx.users,
                {
                    entities: fx.entities,
                    validateListReference: () => {
                        throw new ListFilterError('LIST_NOT_FOUND', listId, 'deleted list');
                    },
                },
            ),
        ).toThrow(ListFilterError);

        // Missing resolveEntityHopSecurity fails closed on list nodes too (S1)
        expect(() =>
            CompositeFilterSQLCompiler.Compile(filter, fx.users, {
                entities: fx.entities,
                validateListReference: () => undefined,
            }),
        ).toThrow(/resolveEntityHopSecurity/i);

        const ss = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'sqlserver',
            entities: fx.entities,
            validateListReference: () => undefined,
            resolveEntityHopSecurity: () => ({}),
        });
        expect(ss.whereClause).toContain('EXISTS (SELECT 1 FROM [__mj].[vwListDetails] AS [_mj_l0] INNER JOIN [__mj].[vwLists] AS [_mj_lh0] ON [_mj_lh0].[ID] = [_mj_l0].[ListID]');
        expect(ss.whereClause).toContain('[_mj_lh0].[EntityID] = @f1');
        expect(ss.whereClause).toContain('NOT EXISTS (SELECT 1 FROM [__mj].[vwListDetails] AS [_mj_l1]');
        expect(ss.parameters).toEqual({
            f0: listId,
            f1: fx.users.ID,
            f2: '33333333-4444-5555-6666-777777777777',
            f3: fx.users.ID,
        });

        const pg = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'postgresql',
            entities: fx.entities,
            validateListReference: () => undefined,
            resolveEntityHopSecurity: () => ({}),
        });
        expect(pg.whereClause).toContain('EXISTS (SELECT 1 FROM "__mj"."vwListDetails" AS "_mj_l0" INNER JOIN "__mj"."vwLists" AS "_mj_lh0" ON "_mj_lh0"."ID" = "_mj_l0"."ListID"');
        expect(pg.whereClause).toContain(`LOWER('ID|' || CAST("__mj"."vwUsers"."ID" AS TEXT))`);

        // Composite PK entity refused fail-closed
        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                { logic: 'and', filters: [{ list: { listId }, quantifier: 'any' }] },
                fx.compositePkEntity,
                { entities: fx.entities, validateListReference: () => undefined, resolveEntityHopSecurity: () => ({}) },
            ),
        ).toThrow(/single-column primary key/i);
    });

    it('compiles RelativeDateValue using explicit UTC now and refuses CompileLiteral fail-closed', () => {
        const fx = buildCoreFixture();
        const now = new Date('2026-10-15T18:45:00.000Z');
        const filter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    field: '__mj_CreatedAt',
                    operator: 'between',
                    value: [
                        { relative: 'last', amount: 30, unit: 'days' },
                        { relative: 'next', amount: 7, unit: 'days' },
                    ],
                },
            ],
        };

        const compiled = CompositeFilterSQLCompiler.Compile(filter, fx.users, {
            platform: 'sqlserver',
            now,
        });
        expect(compiled.whereClause).toBe('([__mj_CreatedAt] BETWEEN @f0 AND @f1)');
        expect(compiled.parameters.f0).toBeInstanceOf(Date);
        expect((compiled.parameters.f0 as Date).toISOString()).toBe('2026-09-15T00:00:00.000Z');
        expect((compiled.parameters.f1 as Date).toISOString()).toBe('2026-10-22T00:00:00.000Z');

        // CompileLiteral refuses rolling dates, related hops, and list nodes fail-closed
        expect(() => CompositeFilterSQLCompiler.CompileLiteral(filter, fx.users)).toThrow(/literal SQL/i);
        expect(() =>
            CompositeFilterSQLCompiler.CompileLiteral(
                {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                            quantifier: 'any',
                            where: { logic: 'and', filters: [] },
                        },
                    ],
                },
                fx.users,
                { entities: fx.entities },
            ),
        ).toThrow(/literal SQL/i);
        expect(() =>
            CompositeFilterSQLCompiler.CompileLiteral(
                {
                    logic: 'and',
                    filters: [{ list: { listId: '22222222-3333-4444-5555-666666666666' }, quantifier: 'any' }],
                },
                fx.users,
                { entities: fx.entities },
            ),
        ).toThrow(/literal SQL/i);
    });

    it('rejects top-level unknown nodes and malformed non-composite objects fail-closed in SQL compiler (F1)', () => {
        const fx = buildCoreFixture();
        const unknownTop = { unknownKind: 'v99', x: 1 } as unknown as FilterNode;

        expect(() => CompositeFilterSQLCompiler.Compile(unknownTop, fx.users)).toThrow(/Invalid filter descriptor/i);
        expect(() => CompositeFilterSQLCompiler.CompileLiteral(unknownTop, fx.users)).toThrow(/Invalid filter descriptor/i);
        expect(() =>
            CompositeFilterSQLCompiler.Compile([{ field: 'Name', operator: 'eq', value: 'A' }] as unknown as FilterNode, fx.users),
        ).toThrow(/Invalid filter descriptor/i);
        expect(() => CompositeFilterSQLCompiler.Compile({} as unknown as FilterNode, fx.users)).toThrow(/Invalid filter descriptor/i);
        expect(() => CompositeFilterSQLCompiler.Compile([] as unknown as FilterNode, fx.users)).toThrow(/Invalid filter descriptor/i);
        expect(() => CompositeFilterSQLCompiler.Compile({ logic: 'and' } as unknown as FilterNode, fx.users)).toThrow(/Invalid filter descriptor/i);
        expect(() => CompositeFilterSQLCompiler.Compile({ filters: [] } as unknown as FilterNode, fx.users)).toThrow(/Invalid filter descriptor/i);
        // Wrapped via CompositeFilter, legacy empty/malformed shapes match BASE normalization (no rules -> empty WHERE)
        expect(CompositeFilterSQLCompiler.Compile(CompositeFilter.FromJSON('{}'), fx.users).whereClause).toBe('');
        expect(CompositeFilterSQLCompiler.Compile(CompositeFilter.FromJSON('[]'), fx.users).whereClause).toBe('');
        expect(CompositeFilterSQLCompiler.Compile(CompositeFilter.FromJSON('{"logic":"and"}'), fx.users).whereClause).toBe('');
        expect(CompositeFilterSQLCompiler.Compile(CompositeFilter.FromJSON('{"filters":[]}'), fx.users).whereClause).toBe('');
        expect(
            CompositeFilterSQLCompiler.Compile(
                CompositeFilter.FromJSON(JSON.stringify({ filters: [{ field: 'Name', operator: 'eq', value: 'Alice' }] })),
                fx.users,
            ).whereClause,
        ).toBe('');
        expect(CompositeFilterSQLCompiler.Compile(CompositeFilter.FromDescriptor(unknownTop), fx.users).whereClause).toBe('');
    });

    it('builds typed related, list, and rolling-date filters via FilterOf<T>() and computes stable canonical keys', () => {
        interface UserRow {
            ID: string;
            Name: string;
            __mj_CreatedAt: Date;
        }
        const listId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
        const f = FilterOf<UserRow>();
        const f1 = f.And(
            f.Gte('__mj_CreatedAt', f.LastDays(30)),
            f.InList(listId),
            f.Related(
                { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                'any',
                { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Admin' }] },
            ),
        );

        const f2 = f.And(
            f.Gte('__mj_CreatedAt', f.LastDays(30)),
            f.NotInList(listId),
        );

        expect(f1.filters).toHaveLength(3);
        expect(CanonicalCompositeFilterKey(f1)).toBe(CanonicalCompositeFilterKey(CompositeFilter.FromDescriptor(f1)));
        expect(CanonicalCompositeFilterKey(f1)).not.toBe(CanonicalCompositeFilterKey(f2));
    });

    it('rejects reverse hops whose joinField is not a declared relationship or FK back to the parent entity', () => {
        const fx = buildCoreFixture();
        const owner = new UserInfo(null, { ID: 'u-owner', Name: 'Owner', Email: 'owner@example.com' });
        const compileOpts = {
            entities: fx.entities,
            user: owner,
            resolveEntityHopSecurity: () => ({}),
        };

        // 1. Plain non-FK column on the target entity
        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'reverse', relatedEntity: 'MJ: Roles', joinField: 'Name' },
                            quantifier: 'any',
                            where: { logic: 'and', filters: [] },
                        },
                    ],
                },
                fx.users,
                compileOpts,
            ),
        ).toThrow(/No declared relationship or foreign key/i);

        // 2. FK column pointing to a DIFFERENT entity (RoleID -> MJ: Roles, not MJ: Users)
        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'RoleID' },
                            quantifier: 'any',
                            where: { logic: 'and', filters: [] },
                        },
                    ],
                },
                fx.users,
                compileOpts,
            ),
        ).toThrow(/No declared relationship or foreign key/i);
    });

    it('enforces FLS on the polymorphic EntityID discriminator column when RecordID is readable', () => {
        const fx = buildCoreFixture();
        const restrictedUser = new UserInfo(null, { ID: 'u-fls', Name: 'FLS User', Email: 'fls@example.com' });
        Object.defineProperty(fx.recordChanges, 'FieldLevelSecurityApplies', { value: true, configurable: true });
        Object.defineProperty(fx.recordChanges, 'GetDeniedReadFields', {
            value: () => new Set(['entityid']),
            configurable: true,
        });

        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'polymorphic', relatedEntity: 'MJ: Record Changes', recordIdField: 'RecordID' },
                            quantifier: 'any',
                            where: { logic: 'and', filters: [] },
                        },
                    ],
                },
                fx.users,
                {
                    entities: fx.entities,
                    user: restrictedUser,
                    resolveEntityHopSecurity: () => ({}),
                },
            ),
        ).toThrow(FieldSecurityError);
    });

    it('enforces FLS on the root primary key when compiling ListFilterDescriptor', () => {
        const fx = buildCoreFixture();
        const restrictedUser = new UserInfo(null, { ID: 'u-fls-pk', Name: 'FLS PK User', Email: 'fls-pk@example.com' });
        Object.defineProperty(fx.users, 'FieldLevelSecurityApplies', { value: true, configurable: true });
        Object.defineProperty(fx.users, 'GetDeniedReadFields', {
            value: () => new Set(['id']),
            configurable: true,
        });

        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                {
                    logic: 'and',
                    filters: [{ list: { listId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }, quantifier: 'any' }],
                },
                fx.users,
                {
                    entities: fx.entities,
                    user: restrictedUser,
                    resolveEntityHopSecurity: () => ({}),
                    validateListReference: () => undefined,
                },
            ),
        ).toThrow(FieldSecurityError);
    });

    it('rejects a forward hop when ref.relatedEntity disagrees with the FK field target entity', () => {
        const fx = buildCoreFixture();
        const owner = new UserInfo(null, { ID: 'u-owner', Name: 'Owner', Email: 'owner@example.com' });

        expect(() =>
            CompositeFilterSQLCompiler.Compile(
                {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'forward', field: 'ManagerID', relatedEntity: 'MJ: Roles' },
                            quantifier: 'any',
                            where: { logic: 'and', filters: [] },
                        },
                    ],
                },
                fx.users,
                {
                    entities: fx.entities,
                    user: owner,
                    resolveEntityHopSecurity: () => ({}),
                },
            ),
        ).toThrow(/references 'MJ: Users', not 'MJ: Roles'/i);
    });
});
