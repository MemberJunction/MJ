/**
 * Unit tests for #6805 PR 1 (IS-A parent-view join, custom-view fallback, one-delete-type
 * warning, delete-permission superset validation, RequireResolvedSubtype validation,
 * drift warnings, and mixed Hard-parent -> Soft-child delete cleanup) on SQL Server & PostgreSQL.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';

const warnings: string[] = [];
const errors: string[] = [];

vi.mock('mssql', () => ({}));
vi.mock('../Config/config', () => ({
    configInfo: {},
    currentWorkingDirectory: '/tmp',
    GetSettingValue: vi.fn(),
    get getSettingValue() { return this.GetSettingValue; },
    MjCoreSchema: () => '__mj',
    get mj_core_schema() { return this.MjCoreSchema; },
    DbPlatform: () => 'sqlserver',
    get dbPlatform() { return this.DbPlatform; },
    OutputDir: '/tmp',
    get outputDir() { return this.OutputDir; },
}));
vi.mock('../Misc/status_logging', () => ({
    logError: (msg: string) => { errors.push(String(msg)); },
    LogWarning: (msg: string) => { warnings.push(String(msg)); },
    LogMessage: vi.fn(),
    get logMessage() { return this.LogMessage; },
    logStatus: vi.fn(),
    StartSpinner: vi.fn(),
    SucceedSpinner: vi.fn(),
    FailSpinner: vi.fn(),
}));
vi.mock('../Misc/sql_logging', () => ({
    SQLLogging: { LogSQLAndExecute: vi.fn(async () => undefined) },
}));

import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { SQLCodeGenBase, InheritedParentColumns } from '../Database/sql_codegen';
import { BuildISAParentJoinPlan } from '../Database/codeGenDatabaseProvider';
import { ValidateISAHierarchyRules } from '../Database/isa-validation';

class TestSQLCodeGen extends SQLCodeGenBase {
    public BuildParentJoins(entity: EntityInfo): string {
        const alias = entity.BaseTableCodeName.charAt(0).toLowerCase();
        return this.generateParentEntityJoins(entity, alias);
    }
    public BuildParentSelects(entity: EntityInfo, reserved?: ReadonlySet<string>): string {
        return this.generateParentEntityFieldSelects(entity, reserved);
    }
    public BuildFullBaseView(entity: EntityInfo, reserved?: ReadonlySet<string>): string {
        const parentJoins = this.BuildParentJoins(entity);
        const parentFieldsSelect = this.BuildParentSelects(entity, reserved);
        return this._dbProvider.generateBaseView({
            entity,
            relatedFieldsSelect: '',
            relatedFieldsJoins: '',
            parentFieldsSelect,
            parentJoins,
            rootFieldsSelect: '',
            rootJoins: '',
        });
    }
}

interface MockFieldSpec {
    Name: string;
    IsPrimaryKey?: boolean;
    IsVirtual?: boolean;
    IsComputed?: boolean;
    SQLFullType?: string;
}

interface MockPermSpec {
    RoleID: string;
    Role?: string;
    Type?: 'Allow' | 'Deny';
    CanRead?: boolean;
    CanDelete?: boolean;
    DeleteRLSFilterID?: string | null;
}

interface MockEntitySpec {
    id?: string;
    name: string;
    schema?: string;
    baseTable: string;
    baseView: string;
    baseViewGenerated?: boolean;
    deleteType?: 'Hard' | 'Soft';
    allowDeleteAPI?: boolean;
    allowMultipleSubtypes?: boolean;
    subtypeSelector?: string | null;
    fields?: MockFieldSpec[];
    permissions?: MockPermSpec[];
    parentChain?: MockEntitySpec[];
    childEntities?: EntityInfo[];
}

function makeEntity(spec: MockEntitySpec): EntityInfo {
    const parentChain = (spec.parentChain ?? []).map(p => makeEntity(p));
    const isChild = parentChain.length > 0;
    const fields = (spec.fields ?? [{ Name: 'ID', IsPrimaryKey: true }]).map((f, i) => ({
        ID: `f-${spec.baseTable}-${i}`,
        Name: f.Name,
        CodeName: f.Name,
        Sequence: i + 1,
        Type: 'uniqueidentifier',
        SQLFullType: f.SQLFullType ?? 'uniqueidentifier',
        IsPrimaryKey: !!f.IsPrimaryKey,
        IsVirtual: !!f.IsVirtual,
        IsComputed: !!f.IsComputed,
        AllowsNull: !f.IsPrimaryKey,
        AllowUpdateAPI: !f.IsVirtual && !f.IsPrimaryKey,
        AutoIncrement: false,
        DefaultValue: '',
    }));

    const permissions = (spec.permissions ?? [{ RoleID: 'role-ui', Role: 'UI', CanRead: true, CanDelete: true }]).map((p, idx) => ({
        ID: `perm-${spec.baseTable}-${idx}`,
        EntityID: spec.id ?? `ent-${spec.baseTable}`,
        RoleID: p.RoleID,
        Role: p.Role ?? p.RoleID,
        RoleSQLName: 'cdp_UI',
        Type: p.Type ?? 'Allow',
        CanRead: p.CanRead ?? true,
        CanDelete: p.CanDelete ?? false,
        DeleteRLSFilterID: p.DeleteRLSFilterID ?? null,
    }));

    const info = new EntityInfo({
        ID: spec.id ?? `ent-${spec.baseTable}`,
        Name: spec.name,
        SchemaName: spec.schema ?? 'crm',
        BaseTable: spec.baseTable,
        BaseTableCodeName: spec.baseTable,
        BaseView: spec.baseView,
        BaseViewGenerated: spec.baseViewGenerated ?? true,
        DeleteType: spec.deleteType ?? 'Soft',
        AllowDeleteAPI: spec.allowDeleteAPI ?? true,
        AllowMultipleSubtypes: spec.allowMultipleSubtypes ?? false,
        SubtypeSelector: spec.subtypeSelector ?? null,
        IncludeInAPI: true,
        EntityFields: fields,
        EntityPermissions: permissions,
    });

    Object.defineProperty(info, 'IsChildType', { get: () => isChild, configurable: true });
    Object.defineProperty(info, 'ParentChain', { get: () => parentChain, configurable: true });
    Object.defineProperty(info, 'ParentEntityInfo', { get: () => parentChain[0] ?? null, configurable: true });
    if (spec.childEntities) {
        Object.defineProperty(info, 'ChildEntities', { get: () => spec.childEntities, configurable: true });
        Object.defineProperty(info, 'IsParentType', { get: () => spec.childEntities!.length > 0, configurable: true });
    }
    return info;
}

describe('IS-A parent-view join & custom-view fallback (#6805 PR 1)', () => {
    const ss = new SQLServerCodeGenProvider();
    const pg = new PostgreSQLCodeGenProvider();

    beforeEach(() => {
        warnings.length = 0;
        errors.length = 0;
    });

    it('joins parent CodeGen-generated view (not base table), inherits parent virtual fields, omits redundant ancestor WHERE, and emits no _IncludeDeleted view', () => {
        const gen = new TestSQLCodeGen();
        const child = makeEntity({
            name: 'Comments',
            baseTable: 'Comment',
            baseView: 'vwComments',
            deleteType: 'Soft',
            fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'CommentTypeID' },
            ],
            parentChain: [
                {
                    name: 'Conversations',
                    baseTable: 'Conversation',
                    baseView: 'vwConversations',
                    baseViewGenerated: true,
                    deleteType: 'Soft',
                    fields: [
                        { Name: 'ID', IsPrimaryKey: true },
                        { Name: 'UserID' },
                        { Name: 'User', IsVirtual: true },
                        { Name: 'DisplayName', IsVirtual: true, IsComputed: true },
                        { Name: '__mj_DeletedAt' },
                    ],
                },
            ],
        });

        // SQL Server
        gen.DBProvider = ss;
        const ssSQL = gen.BuildFullBaseView(child);
        expect(ssSQL).toContain('INNER JOIN\n    [crm].[vwConversations] AS __mj_isa_p1');
        expect(ssSQL).not.toContain('[crm].[Conversation] AS __mj_isa_p1');
        expect(ssSQL).toContain('__mj_isa_p1.[UserID]');
        expect(ssSQL).toContain('__mj_isa_p1.[User]');
        expect(ssSQL).toContain('__mj_isa_p1.[DisplayName]');
        expect(ssSQL).toContain('WHERE\n    c.[__mj_DeletedAt] IS NULL\n');
        expect(ssSQL).not.toContain('__mj_isa_p1.[__mj_DeletedAt]');
        expect(ssSQL).not.toContain('_IncludeDeleted');
        expect(warnings).toHaveLength(0);

        // PostgreSQL
        gen.DBProvider = pg;
        const pgSQL = gen.BuildFullBaseView(child);
        expect(pgSQL).toContain('INNER JOIN\n    "crm"."vwConversations" AS __mj_isa_p1');
        expect(pgSQL).not.toContain('"crm"."Conversation" AS __mj_isa_p1');
        expect(pgSQL).toContain('__mj_isa_p1."User"');
        expect(pgSQL).toContain('WHERE\n    c."__mj_DeletedAt" IS NULL\n');
        expect(pgSQL).not.toContain('__mj_isa_p1."__mj_DeletedAt"');
        expect(pgSQL).not.toContain('_IncludeDeleted');
        expect(ss.generateViewPermissions(child)).not.toContain('_IncludeDeleted');
        expect(pg.generateViewPermissions(child)).not.toContain('_IncludeDeleted');
    });

    it('3-level generated chain stops at immediate parent view (no duplicate grandparent join) while projecting grandparent fields through __mj_isa_p1', () => {
        const gen = new TestSQLCodeGen();
        gen.DBProvider = ss;

        const leaf = makeEntity({
            name: 'Field Suggestions',
            baseTable: 'FieldSuggestion',
            baseView: 'vwFieldSuggestions',
            deleteType: 'Soft',
            fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'SuggestedValue' },
            ],
            parentChain: [
                {
                    name: 'Comments',
                    baseTable: 'Comment',
                    baseView: 'vwComments',
                    baseViewGenerated: true,
                    deleteType: 'Soft',
                    fields: [
                        { Name: 'ID', IsPrimaryKey: true },
                        { Name: 'CommentTypeID' },
                        { Name: 'CommentType', IsVirtual: true },
                        { Name: 'User', IsVirtual: true }, // mirrored from Conversation
                    ],
                },
                {
                    name: 'Conversations',
                    baseTable: 'Conversation',
                    baseView: 'vwConversations',
                    baseViewGenerated: true,
                    deleteType: 'Soft',
                    fields: [
                        { Name: 'ID', IsPrimaryKey: true },
                        { Name: 'Name' },
                        { Name: 'User', IsVirtual: true },
                    ],
                },
            ],
        });

        const plan = BuildISAParentJoinPlan(leaf);
        expect(plan).toHaveLength(1);
        expect(plan[0]).toMatchObject({ Alias: '__mj_isa_p1', TargetKind: 'view', TargetObject: 'vwComments' });

        const cols = InheritedParentColumns(leaf);
        expect(cols.map(c => `${c.Alias}.${c.Parent.Name}.${c.Field.Name}`)).toEqual([
            '__mj_isa_p1.Comments.CommentTypeID',
            '__mj_isa_p1.Comments.CommentType',
            '__mj_isa_p1.Conversations.Name',
            '__mj_isa_p1.Conversations.User',
        ]);

        const sql = gen.BuildFullBaseView(leaf);
        expect(sql).toContain('INNER JOIN\n    [crm].[vwComments] AS __mj_isa_p1');
        expect(sql).not.toContain('__mj_isa_p2');
        expect(sql).not.toContain('vwConversations');
    });

    it('skips inherited parent virtual fields that collide with child own reserved column names', () => {
        const child = makeEntity({
            name: 'Orders',
            baseTable: 'Order',
            baseView: 'vwOrders',
            fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'Status' }],
            parentChain: [
                {
                    name: 'Documents',
                    baseTable: 'Document',
                    baseView: 'vwDocuments',
                    baseViewGenerated: true,
                    fields: [
                        { Name: 'ID', IsPrimaryKey: true },
                        { Name: 'Title' },
                        { Name: 'Status', IsVirtual: true },
                    ],
                },
            ],
        });

        const cols = InheritedParentColumns(child, new Set(['id', 'status']));
        expect(cols.map(c => c.Field.Name)).toEqual(['Title']);
    });

    it('falls back to base table join + ancestor soft-delete filter + warning when parent has BaseViewGenerated = false', () => {
        const gen = new TestSQLCodeGen();
        gen.DBProvider = ss;

        const child = makeEntity({
            name: 'Sales Contacts',
            baseTable: 'SalesContact',
            baseView: 'vwSalesContacts',
            deleteType: 'Soft',
            fields: [{ Name: 'ID', IsPrimaryKey: true }],
            parentChain: [
                {
                    name: 'People',
                    baseTable: 'Person',
                    baseView: 'vwPeopleCustom',
                    baseViewGenerated: false,
                    deleteType: 'Soft',
                    fields: [
                        { Name: 'ID', IsPrimaryKey: true },
                        { Name: 'FullName', IsVirtual: true, IsComputed: true },
                        { Name: 'CustomViewOnlyCol', IsVirtual: true, IsComputed: false },
                    ],
                },
            ],
        });

        const sql = gen.BuildFullBaseView(child);
        expect(sql).toContain('INNER JOIN\n    [crm].[Person] AS __mj_isa_p1');
        expect(sql).not.toContain('vwPeopleCustom');
        expect(sql).toContain('__mj_isa_p1.[FullName]');
        expect(sql).not.toContain('CustomViewOnlyCol');
        expect(sql).toContain('WHERE\n    s.[__mj_DeletedAt] IS NULL\n    AND __mj_isa_p1.[__mj_DeletedAt] IS NULL\n');
        expect(warnings.some(w => w.includes('People') && w.includes('BaseViewGenerated = 0'))).toBe(true);
    });

    it('drift check flags a Soft custom child view that filters only its own __mj_DeletedAt and ignores a view joining the parent generated view', async () => {
        const parent = makeEntity({
            name: 'Conversations',
            schema: 'core',
            baseTable: 'Conversation',
            baseView: 'vwConversations',
            baseViewGenerated: true,
            deleteType: 'Soft',
        });
        const badChild = makeEntity({
            name: 'Legacy Comments',
            schema: 'core',
            baseTable: 'LegacyComment',
            baseView: 'vwLegacyComments',
            baseViewGenerated: false,
            deleteType: 'Soft',
            parentChain: [
                {
                    name: 'Conversations',
                    schema: 'core',
                    baseTable: 'Conversation',
                    baseView: 'vwConversations',
                    baseViewGenerated: true,
                    deleteType: 'Soft',
                },
            ],
        });
        const goodChild = makeEntity({
            name: 'Modern Comments',
            schema: 'core',
            baseTable: 'ModernComment',
            baseView: 'vwModernComments',
            baseViewGenerated: false,
            deleteType: 'Soft',
            parentChain: [
                {
                    name: 'Conversations',
                    schema: 'core',
                    baseTable: 'Conversation',
                    baseView: 'vwConversations',
                    baseViewGenerated: true,
                    deleteType: 'Soft',
                },
            ],
        });

        const pool = {
            query: async (): Promise<CodeGenQueryResult> => ({
                recordset: [
                    {
                        TableSchema: 'core',
                        TableName: 'vwLegacyComments',
                        ViewDefinition: 'CREATE VIEW core.vwLegacyComments AS SELECT c.* FROM core.LegacyComment c INNER JOIN core.Conversation p ON c.ID = p.ID WHERE c.__mj_DeletedAt IS NULL',
                    },
                    {
                        TableSchema: 'core',
                        TableName: 'vwModernComments',
                        ViewDefinition: 'CREATE VIEW core.vwModernComments AS SELECT c.* FROM core.ModernComment c INNER JOIN core.vwConversations p ON c.ID = p.ID WHERE c.__mj_DeletedAt IS NULL',
                    },
                ],
            }) as CodeGenQueryResult,
        } as unknown as CodeGenConnection;

        const gen = new TestSQLCodeGen();
        gen.DBProvider = ss;
        await gen.WarnOnOutOfScopeISAChildDrift(pool, [parent, badChild, goodChild], []);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('Legacy Comments');
        expect(warnings[0]).not.toContain('Modern Comments');
    });

    it('Hard parent in mixed family emits bottom-up purge of soft-deleted Soft IS-A children in spDelete (SQL Server & PostgreSQL)', () => {
        const softLeaf = makeEntity({
            id: 'e-leaf',
            name: 'Soft Leaf',
            baseTable: 'SoftLeaf',
            baseView: 'vwSoftLeaves',
            deleteType: 'Soft',
            childEntities: [],
        });
        const softMid = makeEntity({
            id: 'e-mid',
            name: 'Soft Mid',
            baseTable: 'SoftMid',
            baseView: 'vwSoftMids',
            deleteType: 'Soft',
            childEntities: [softLeaf],
        });
        const hardRoot = makeEntity({
            id: 'e-root',
            name: 'Hard Root',
            baseTable: 'HardRoot',
            baseView: 'vwHardRoots',
            deleteType: 'Hard',
            childEntities: [softMid],
        });
        const pureHard = makeEntity({
            id: 'e-pure',
            name: 'Pure Hard',
            baseTable: 'PureHard',
            baseView: 'vwPureHards',
            deleteType: 'Hard',
            childEntities: [],
        });

        const ssMixed = ss.generateCRUDDelete(hardRoot, '');
        expect(ssMixed).toContain('DELETE FROM\n        [crm].[SoftLeaf]');
        expect(ssMixed).toContain('DELETE FROM\n        [crm].[SoftMid]');
        expect(ssMixed.indexOf('[SoftLeaf]')).toBeLessThan(ssMixed.indexOf('[SoftMid]'));
        expect(ssMixed.indexOf('[SoftMid]')).toBeLessThan(ssMixed.indexOf('[HardRoot]'));
        expect(ssMixed).toContain('[__mj_DeletedAt] IS NOT NULL');

        const pgMixed = pg.generateCRUDDelete(hardRoot, '');
        expect(pgMixed).toContain('DELETE FROM "crm"."SoftLeaf"');
        expect(pgMixed).toContain('DELETE FROM "crm"."SoftMid"');
        expect(pgMixed.indexOf('"SoftLeaf"')).toBeLessThan(pgMixed.indexOf('"SoftMid"'));
        expect(pgMixed.indexOf('"SoftMid"')).toBeLessThan(pgMixed.indexOf('"HardRoot"'));
        expect(pgMixed).toContain('"__mj_DeletedAt" IS NOT NULL');

        // Pure Hard entity with no Soft descendants gets zero extra cleanup statements
        expect(ss.generateCRUDDelete(pureHard, '')).not.toContain('__mj_DeletedAt');
        expect(pg.generateCRUDDelete(pureHard, '')).not.toContain('__mj_DeletedAt');
    });
});

describe('ValidateISAHierarchyRules (#6805 PR 1)', () => {
    it('warns on mixed Hard/Soft delete types within an IS-A family and stays clean on matching delete types', () => {
        const softParent = makeEntity({ id: 'p1', name: 'Conversations', baseTable: 'Conversation', baseView: 'vwConversations', deleteType: 'Soft' });
        const hardChild = makeEntity({ id: 'c1', name: 'Comments', baseTable: 'Comment', baseView: 'vwComments', deleteType: 'Hard', parentChain: [{ id: 'p1', name: 'Conversations', baseTable: 'Conversation', baseView: 'vwConversations', deleteType: 'Soft' }] });
        const softChild = makeEntity({ id: 'c2', name: 'Agent Channels', baseTable: 'AgentChannel', baseView: 'vwAgentChannels', deleteType: 'Soft', parentChain: [{ id: 'p1', name: 'Conversations', baseTable: 'Conversation', baseView: 'vwConversations', deleteType: 'Soft' }] });

        const issues = ValidateISAHierarchyRules([softParent, hardChild, softChild]);
        const mixed = issues.filter(i => i.Code === 'mixed-delete-type');
        expect(mixed).toHaveLength(1);
        expect(mixed[0].Severity).toBe('warning');
        expect(mixed[0].EntityName).toBe('Comments');
        expect(mixed[0].RelatedEntityName).toBe('Conversations');
    });

    it('warns when child delete permissions are not a superset of parent delete permissions (missing role, Deny row, or narrower DeleteRLSFilterID)', () => {
        const parentSpec: MockEntitySpec = {
            id: 'p-perm',
            name: 'People',
            baseTable: 'Person',
            baseView: 'vwPeople',
            deleteType: 'Soft',
            permissions: [
                { RoleID: 'role-admin', Role: 'Admin', CanDelete: true, DeleteRLSFilterID: null },
                { RoleID: 'role-staff', Role: 'Staff', CanDelete: true, DeleteRLSFilterID: 'rls-org-1' },
            ],
        };
        const childMissingAndNarrow = makeEntity({
            id: 'c-perm',
            name: 'Members',
            baseTable: 'Member',
            baseView: 'vwMembers',
            deleteType: 'Soft',
            parentChain: [parentSpec],
            permissions: [
                // Admin has narrower RLS filter than parent's unrestricted grant
                { RoleID: 'role-admin', Role: 'Admin', CanDelete: true, DeleteRLSFilterID: 'rls-narrow' },
                // Staff is missing CanDelete altogether
                { RoleID: 'role-staff', Role: 'Staff', CanDelete: false },
            ],
        });
        const childSuperset = makeEntity({
            id: 'c-ok',
            name: 'Volunteers',
            baseTable: 'Volunteer',
            baseView: 'vwVolunteers',
            deleteType: 'Soft',
            parentChain: [parentSpec],
            permissions: [
                { RoleID: 'role-admin', Role: 'Admin', CanDelete: true, DeleteRLSFilterID: null },
                { RoleID: 'role-staff', Role: 'Staff', CanDelete: true, DeleteRLSFilterID: null }, // unrestricted is superset of rls-org-1
            ],
        });

        const issues = ValidateISAHierarchyRules([makeEntity(parentSpec), childMissingAndNarrow, childSuperset]);
        const permIssues = issues.filter(i => i.Code === 'delete-permission-superset');
        expect(permIssues).toHaveLength(2);
        expect(permIssues.every(i => i.EntityName === 'Members')).toBe(true);
        expect(permIssues.some(i => i.Message.includes('narrower DeleteRLSFilter'))).toBe(true);
        expect(permIssues.some(i => i.Message.includes("lacks CanDelete"))).toBe(true);
    });

    it('validates RequireResolvedSubtype requires a non-empty Path and a disjoint parent', () => {
        const childDummy = makeEntity({ id: 'ch-1', name: 'Meeting', baseTable: 'Meeting', baseView: 'vwMeetings' });
        const validDisjointParent = makeEntity({
            id: 'p-valid',
            name: 'Products',
            baseTable: 'Product',
            baseView: 'vwProducts',
            allowMultipleSubtypes: false,
            subtypeSelector: JSON.stringify({ Path: 'TypeID.ExtensionEntity', RequireResolvedSubtype: true }),
            childEntities: [childDummy],
        });
        const overlappingParent = makeEntity({
            id: 'p-overlap',
            name: 'People',
            baseTable: 'Person',
            baseView: 'vwPeople',
            allowMultipleSubtypes: true,
            subtypeSelector: JSON.stringify({ Path: 'TypeID.ExtensionEntity', RequireResolvedSubtype: true }),
            childEntities: [childDummy],
        });
        const missingPathParent = makeEntity({
            id: 'p-nopath',
            name: 'Broken',
            baseTable: 'Broken',
            baseView: 'vwBroken',
            allowMultipleSubtypes: false,
            subtypeSelector: JSON.stringify({ RequireResolvedSubtype: true }),
            childEntities: [childDummy],
        });
        const nonParentLeaf = makeEntity({
            id: 'p-leaf',
            name: 'Leaf',
            baseTable: 'Leaf',
            baseView: 'vwLeaf',
            allowMultipleSubtypes: false,
            subtypeSelector: JSON.stringify({ Path: 'TypeID.ExtensionEntity', RequireResolvedSubtype: true }),
            childEntities: [],
        });

        const issues = ValidateISAHierarchyRules([validDisjointParent, overlappingParent, missingPathParent, nonParentLeaf]);
        const reqIssues = issues.filter(i => i.Code === 'invalid-require-resolved-subtype');
        expect(reqIssues).toHaveLength(3);
        expect(reqIssues.every(i => i.Severity === 'error')).toBe(true);
        expect(reqIssues.map(i => i.EntityName).sort()).toEqual(['Broken', 'Leaf', 'People']);
    });
});
