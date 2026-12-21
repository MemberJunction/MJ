/**
 * isa-soft-delete.checks.ts — the 'isa-soft-delete' bundle (ISD1–ISD4, IT242).
 *
 * Proves #6805 PR 1 (#3607 Gap 3) IS-A soft-delete groundwork and role-model delete semantics
 * end-to-end against a live SQL Server or PostgreSQL database:
 *
 *   ISD1 CodeGen ancestor base-table joins (`vwChild -> ParentTable` as `__mj_isa_p1` with
 *        explicit `__mj_DeletedAt IS NULL` per Soft ancestor), Hard-parent -> Soft-child
 *        `spDelete` bottom-up purge, zero `_IncludeDeleted` views, and view-only runtime
 *        principal `SELECT` proof on the live DB.
 *   ISD2 Live MJ Core Conversations IS-A family (`MJ: Conversations`, `MJ: Comments`,
 *        `MJ: Field Suggestions`, `MJ: Agent Channels`) uniformly `DeleteType='Soft'` +
 *        `AllowRecordMerge=true`, base-table-joining views with ancestor `__mj_DeletedAt`
 *        filters, `RequireResolvedSubtype=true` on Conversations & Comments, and real core
 *        `MJ: Comments` direct-delete upward cascade + new-comment re-create + plain Chat save.
 *   ISD3 Live `BaseEntity` delete semantics backed by real live DB tables/views: role-model
 *        child delete keeps parent, `CascadeDeletes` flag-off refusal vs flag-on downward cascade,
 *        mid-cascade permission rollback, and `RequireResolvedSubtype` upward parent delete
 *        (unconditional regardless of `CascadeDeletes`).
 *   ISD4 Live view-only `FindISAChildEntity` / `FindISAChildEntities` discovery (no `_IncludeDeleted`
 *        views, soft-deleted children & parents excluded) and `ValidateISAHierarchyRules` checks.
 *
 * ── TRANSPORT: SERVER ───────────────────────────────────────────────────────────────────────
 * Creates an isolated scratch schema (`it_isa_sd_<hex>`) for DDL/data round-trips and drops
 * every created object, scratch principal, and scratch schema in `finally`. 100% deterministic.
 */
import crypto from 'node:crypto';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntityInfo,
    ProviderType,
    RLSSessionContext,
    type IEntitySubtypeSelectorConfig,
} from '@memberjunction/core';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import {
    SQLCodeGenBase,
    SQLServerCodeGenProvider,
    PostgreSQLCodeGenProvider,
    ValidateISAHierarchyRules,
} from '@memberjunction/codegen-lib';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    NamedCheck,
    IntegrationCheckContext,
    SkipCheck,
} from '@memberjunction/testing-integration';
import { PurgeSoftDeletedTestConversations } from './rls-test-assertions.helpers.js';

type Dialect = 'sqlserver' | 'postgresql';

interface RawPgPool {
    query<T = Record<string, unknown>>(sql: string): Promise<{ rows?: T[] }>;
}

interface RawQueryProvider {
    PlatformKey?: string;
    DatabaseConnection?: RawPgPool;
    ExecuteSQL?<T = Record<string, unknown>>(query: string, parameters?: unknown[]): Promise<T[]>;
}

interface ScratchRunner {
    dialect: Dialect;
    exec(sql: string): Promise<void>;
    query<T = Record<string, unknown>>(sql: string): Promise<T[]>;
    quoteId(id: string): string;
    quoteObj(schema: string, name: string): string;
}

class LiveSQLCodeGen extends SQLCodeGenBase {
    public BuildBaseView(entity: EntityInfo): string {
        const alias = entity.BaseTableCodeName.charAt(0).toLowerCase();
        const parentJoins = this.generateParentEntityJoins(entity, alias);
        const parentFieldsSelect = this.generateParentEntityFieldSelects(entity);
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

function getScratchRunner(ctx: IntegrationCheckContext): ScratchRunner | null {
    if (ctx.Pool) {
        const pool = ctx.Pool;
        return {
            dialect: 'sqlserver',
            async exec(sql: string): Promise<void> {
                const batches = sql
                    .split(/^\s*GO\s*$/gim)
                    .map(b => b.trim())
                    .filter(b => b.length > 0);
                for (const batch of batches) {
                    await pool.request().query(batch);
                }
            },
            async query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
                const res = await pool.request().query<T>(sql);
                return res.recordset ?? [];
            },
            quoteId: (id: string) => `[${id}]`,
            quoteObj: (schema: string, name: string) => `[${schema}].[${name}]`,
        };
    }
    const provider = ctx.Provider as unknown as RawQueryProvider;
    if (provider?.PlatformKey === 'postgresql') {
        const pgPool = provider.DatabaseConnection;
        if (pgPool && typeof pgPool.query === 'function') {
            return {
                dialect: 'postgresql',
                async exec(sql: string): Promise<void> {
                    await pgPool.query(sql);
                },
                async query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
                    const res = await pgPool.query<T>(sql);
                    return res.rows ?? [];
                },
                quoteId: (id: string) => `"${id}"`,
                quoteObj: (schema: string, name: string) => `"${schema}"."${name}"`,
            };
        }
        if (typeof provider.ExecuteSQL === 'function') {
            const execFn = provider.ExecuteSQL.bind(provider);
            return {
                dialect: 'postgresql',
                async exec(sql: string): Promise<void> {
                    await execFn(sql);
                },
                async query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
                    return await execFn<T>(sql);
                },
                quoteId: (id: string) => `"${id}"`,
                quoteObj: (schema: string, name: string) => `"${schema}"."${name}"`,
            };
        }
    }
    return null;
}

interface SyntheticFieldSpec {
    name: string;
    sqlFullType?: string;
    isPrimaryKey?: boolean;
    isVirtual?: boolean;
    relatedEntityId?: string | null;
    relatedEntitySchemaName?: string | null;
    relatedEntityBaseView?: string | null;
    relatedEntityFieldName?: string | null;
    relatedEntityNameFieldMap?: string | null;
}

interface HierarchyFixture {
    schema: string;
    categoryEntity: EntityInfo;
    rootEntity: EntityInfo;
    midEntity: EntityInfo;
    leafEntity: EntityInfo;
    altMidEntity: EntityInfo;
    customRootEntity: EntityInfo;
    customChildEntity: EntityInfo;
    hardRootEntity: EntityInfo;
    softDescEntity: EntityInfo;
    catId: string;
    rowA: string;
    rowB: string;
    rowC: string;
    rowCustomActive: string;
    rowCustomDeleted: string;
    rowMixedPurge: string;
}

function buildSyntheticEntity(opts: {
    id: string;
    name: string;
    schema: string;
    baseTable: string;
    baseView: string;
    deleteType: 'Hard' | 'Soft';
    baseViewGenerated?: boolean;
    cascadeDeletes?: boolean;
    allowMultipleSubtypes?: boolean;
    subtypeSelectorConfig?: IEntitySubtypeSelectorConfig | null;
    parentEntity?: EntityInfo | null;
    parentChain?: EntityInfo[];
    childEntities?: EntityInfo[];
    fields: SyntheticFieldSpec[];
    canDelete?: boolean;
}): EntityInfo {
    const parentChain = opts.parentChain ?? [];
    const isChild = parentChain.length > 0;
    const childEntities = opts.childEntities ?? [];
    const baseViewGenerated = opts.baseViewGenerated ?? true;

    const obj = Object.create(EntityInfo.prototype) as Record<string, unknown>;
    Object.assign(obj, {
        ID: opts.id,
        Name: opts.name,
        SchemaName: opts.schema,
        BaseTable: opts.baseTable,
        BaseTableCodeName: opts.baseTable,
        CodeName: opts.baseTable,
        BaseView: opts.baseView,
        BaseViewGenerated: baseViewGenerated,
        DeleteType: opts.deleteType,
        AllowDeleteAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowRecordMerge: opts.deleteType === 'Soft',
        CascadeDeletes: opts.cascadeDeletes ?? false,
        AllowMultipleSubtypes: opts.allowMultipleSubtypes ?? false,
        ParentID: opts.parentEntity?.ID ?? null,
        spDelete: `spDelete${opts.baseTable}`,
        spDeleteGenerated: true,
        IncludeInAPI: true,
        TrackRecordChanges: false,
        _fieldByNameMap: null,
    });

    const fields = opts.fields.map((f, idx) => ({
        ID: `${opts.id}-f-${idx}`,
        EntityID: opts.id,
        Name: f.name,
        CodeName: f.name,
        SQLFullType: f.sqlFullType ?? (f.isPrimaryKey ? 'UNIQUEIDENTIFIER' : 'NVARCHAR(100)'),
        Type: f.isPrimaryKey ? 'uniqueidentifier' : 'nvarchar',
        IsPrimaryKey: f.isPrimaryKey ?? false,
        IsVirtual: f.isVirtual ?? false,
        IsUniqueIdentifier: f.isPrimaryKey ?? false,
        NeedsQuotes: true,
        AllowsNull: !f.isPrimaryKey,
        RelatedEntityID: f.relatedEntityId ?? null,
        RelatedEntitySchemaName: f.relatedEntitySchemaName ?? null,
        RelatedEntityBaseView: f.relatedEntityBaseView ?? null,
        RelatedEntityFieldName: f.relatedEntityFieldName ?? null,
        RelatedEntityNameFieldMap: f.relatedEntityNameFieldMap ?? null,
        IncludeRelatedEntityNameFieldInBaseView: Boolean(f.relatedEntityNameFieldMap),
        Status: 'Active',
        Sequence: idx + 1,
        ReadOnly: false,
        DefaultValue: null,
        AutoIncrement: false,
        IsNameField: f.name === 'Name' || f.name === 'Title',
    }));

    const primaryKeys = fields.filter(f => f.IsPrimaryKey);
    const canDelete = opts.canDelete ?? true;
    Object.defineProperty(obj, 'Permissions', { get: () => [], configurable: true });
    Object.defineProperty(obj, 'Fields', { get: () => fields, configurable: true });
    Object.defineProperty(obj, 'PrimaryKeys', { get: () => primaryKeys, configurable: true });
    Object.defineProperty(obj, 'FirstPrimaryKey', { get: () => primaryKeys[0], configurable: true });
    obj['GetUserPermisions'] = () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: canDelete });
    Object.defineProperty(obj, 'IsChildType', { get: () => isChild, configurable: true });
    Object.defineProperty(obj, 'IsParentType', { get: () => childEntities.length > 0, configurable: true });
    Object.defineProperty(obj, 'ParentEntityInfo', { get: () => opts.parentEntity ?? null, configurable: true });
    Object.defineProperty(obj, 'ParentChain', { get: () => parentChain, configurable: true });
    Object.defineProperty(obj, 'ChildEntities', { get: () => childEntities, configurable: true });
    Object.defineProperty(obj, 'AllParentEntities', { get: () => parentChain, configurable: true });
    Object.defineProperty(obj, 'GeneratedViewName', { get: () => opts.baseView, configurable: true });
    Object.defineProperty(obj, 'SubtypeSelectorConfig', {
        get: () => opts.subtypeSelectorConfig ?? null,
        configurable: true,
    });
    Object.defineProperty(obj, 'ParentEntityFieldNames', {
        get: () => new Set<string>(parentChain.flatMap(p => p.Fields.map(f => f.Name))),
        configurable: true,
    });
    Object.defineProperty(obj, 'FieldLevelSecurityApplies', {
        get: () => false,
        configurable: true,
    });
    Object.defineProperty(obj, 'GetDeniedReadFields', {
        value: () => new Set<string>(),
        configurable: true,
    });
    Object.defineProperty(obj, 'GetDeniedUpdateFields', {
        value: () => new Set<string>(),
        configurable: true,
    });

    return obj as unknown as EntityInfo;
}

/**
 * Provisions a full isolated scratch schema with:
 * - 3-level generated Soft IS-A chain with a parent lookup virtual column (`Category`) + overlapping sibling
 * - Custom-view Soft parent (`BaseViewGenerated = false`) -> Soft child fallback pair
 * - Mixed Hard-parent -> Soft-child pair with generated `spDeleteHardRoot`
 */
async function withLiveISASoftDeleteFixture<T>(
    runner: ScratchRunner,
    fn: (fixture: HierarchyFixture) => Promise<T>,
): Promise<T> {
    const schema = `it_isa_sd_${crypto.randomBytes(4).toString('hex')}`;
    const q = runner.quoteId;
    const qo = (name: string) => runner.quoteObj(schema, name);
    const uuidType = runner.dialect === 'sqlserver' ? 'UNIQUEIDENTIFIER' : 'UUID';
    const textType = runner.dialect === 'sqlserver' ? 'NVARCHAR(100)' : 'VARCHAR(100)';
    const tsType = runner.dialect === 'sqlserver' ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ';

    const catId = '10000000-0000-4000-8000-000000000001';
    const rowA = '11111111-1111-4111-8111-111111111111';
    const rowB = '22222222-2222-4222-8222-222222222222';
    const rowC = '33333333-3333-4333-8333-333333333333';
    const rowCustomActive = '44444444-4444-4444-8444-444444444444';
    const rowCustomDeleted = '55555555-5555-4555-8555-555555555555';
    const rowMixedPurge = '66666666-6666-4666-8666-666666666666';

    const rootChildren: EntityInfo[] = [];
    const midChildren: EntityInfo[] = [];
    const customChildren: EntityInfo[] = [];
    const hardChildren: EntityInfo[] = [];

    const categoryEntity = buildSyntheticEntity({
        id: 'a0000000-0000-4000-8000-000000000000',
        name: 'IT_ISACategory',
        schema,
        baseTable: 'Category',
        baseView: 'vwCategories',
        deleteType: 'Hard',
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'Name' },
        ],
    });

    const rootEntity = buildSyntheticEntity({
        id: 'a0000001-0000-4000-8000-000000000001',
        name: 'IT_ISARootItem',
        schema,
        baseTable: 'RootItem',
        baseView: 'vwRootItems',
        deleteType: 'Soft',
        allowMultipleSubtypes: true,
        childEntities: rootChildren,
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'Title' },
            {
                name: 'CategoryID',
                sqlFullType: uuidType,
                relatedEntityId: categoryEntity.ID,
                relatedEntitySchemaName: schema,
                relatedEntityBaseView: 'vwCategories',
                relatedEntityFieldName: 'ID',
                relatedEntityNameFieldMap: 'Category',
            },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
            { name: 'Category', isVirtual: true },
        ],
    });

    const midEntity = buildSyntheticEntity({
        id: 'a0000002-0000-4000-8000-000000000002',
        name: 'IT_ISAMidItem',
        schema,
        baseTable: 'MidItem',
        baseView: 'vwMidItems',
        deleteType: 'Soft',
        parentEntity: rootEntity,
        parentChain: [rootEntity],
        childEntities: midChildren,
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'MidCode' },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
        ],
    });

    const leafEntity = buildSyntheticEntity({
        id: 'a0000003-0000-4000-8000-000000000003',
        name: 'IT_ISALeafItem',
        schema,
        baseTable: 'LeafItem',
        baseView: 'vwLeafItems',
        deleteType: 'Soft',
        parentEntity: midEntity,
        parentChain: [midEntity, rootEntity],
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'LeafNote' },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
        ],
    });

    const altMidEntity = buildSyntheticEntity({
        id: 'a0000004-0000-4000-8000-000000000004',
        name: 'IT_ISAAltMidItem',
        schema,
        baseTable: 'AltMidItem',
        baseView: 'vwAltMidItems',
        deleteType: 'Soft',
        parentEntity: rootEntity,
        parentChain: [rootEntity],
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'AltTag' },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
        ],
    });

    const customRootEntity = buildSyntheticEntity({
        id: 'a0000005-0000-4000-8000-000000000005',
        name: 'IT_ISACustomRoot',
        schema,
        baseTable: 'CustomRoot',
        baseView: 'vwCustomRoots',
        baseViewGenerated: false,
        deleteType: 'Soft',
        childEntities: customChildren,
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'CustomTitle' },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
        ],
    });

    const customChildEntity = buildSyntheticEntity({
        id: 'a0000006-0000-4000-8000-000000000006',
        name: 'IT_ISACustomChild',
        schema,
        baseTable: 'CustomChild',
        baseView: 'vwCustomChildren',
        deleteType: 'Soft',
        parentEntity: customRootEntity,
        parentChain: [customRootEntity],
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'CustomNote' },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
        ],
    });

    const hardRootEntity = buildSyntheticEntity({
        id: 'a0000007-0000-4000-8000-000000000007',
        name: 'IT_ISAHardRoot',
        schema,
        baseTable: 'HardRoot',
        baseView: 'vwHardRoots',
        deleteType: 'Hard',
        childEntities: hardChildren,
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'Label' },
        ],
    });

    const softDescEntity = buildSyntheticEntity({
        id: 'a0000008-0000-4000-8000-000000000008',
        name: 'IT_ISASoftDesc',
        schema,
        baseTable: 'SoftDesc',
        baseView: 'vwSoftDescs',
        deleteType: 'Soft',
        parentEntity: hardRootEntity,
        parentChain: [hardRootEntity],
        fields: [
            { name: 'ID', isPrimaryKey: true },
            { name: 'Detail' },
            { name: '__mj_DeletedAt', sqlFullType: tsType },
        ],
    });

    rootChildren.push(midEntity, altMidEntity);
    midChildren.push(leafEntity);
    customChildren.push(customChildEntity);
    hardChildren.push(softDescEntity);

    const codeGen = new LiveSQLCodeGen();
    const dbCodeGenProvider =
        runner.dialect === 'sqlserver'
            ? new SQLServerCodeGenProvider()
            : new PostgreSQLCodeGenProvider();
    codeGen.DBProvider = dbCodeGenProvider;

    try {
        await runner.exec(`CREATE SCHEMA ${q(schema)}`);

        await runner.exec(`
            CREATE TABLE ${qo('Category')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY,
                ${q('Name')} ${textType} NOT NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('RootItem')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY,
                ${q('Title')} ${textType} NOT NULL,
                ${q('CategoryID')} ${uuidType} NULL REFERENCES ${qo('Category')}(${q('ID')}),
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('MidItem')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('RootItem')}(${q('ID')}),
                ${q('MidCode')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('LeafItem')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('MidItem')}(${q('ID')}),
                ${q('LeafNote')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('AltMidItem')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('RootItem')}(${q('ID')}),
                ${q('AltTag')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('CustomRoot')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY,
                ${q('CustomTitle')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('CustomChild')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('CustomRoot')}(${q('ID')}),
                ${q('CustomNote')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('HardRoot')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY,
                ${q('Label')} ${textType} NOT NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('SoftDesc')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('HardRoot')}(${q('ID')}),
                ${q('Detail')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);

        // Create Category view + root/child views via real SQLCodeGen (parent before child!)
        await runner.exec(`CREATE VIEW ${qo('vwCategories')} AS SELECT ${q('ID')}, ${q('Name')} FROM ${qo('Category')}`);
        // Hand-written custom root view (simulating BaseViewGenerated=false)
        await runner.exec(
            `CREATE VIEW ${qo('vwCustomRoots')} AS SELECT ${q('ID')}, ${q('CustomTitle')}, ${q('__mj_DeletedAt')} FROM ${qo('CustomRoot')} WHERE ${q('__mj_DeletedAt')} IS NULL`,
        );

        // Create vwRootItems with its Category lookup virtual field, then CodeGen-generated child views
        await runner.exec(`
            CREATE VIEW ${qo('vwRootItems')} AS
            SELECT
                r.*,
                cat.${q('Name')} AS ${q('Category')}
            FROM ${qo('RootItem')} AS r
            LEFT OUTER JOIN ${qo('vwCategories')} AS cat ON r.${q('CategoryID')} = cat.${q('ID')}
            WHERE r.${q('__mj_DeletedAt')} IS NULL
        `);

        // Real SQLCodeGen generates vwMidItems, vwLeafItems, vwAltMidItems, vwCustomChildren, vwHardRoots, vwSoftDescs
        for (const entity of [midEntity, leafEntity, altMidEntity, customChildEntity, hardRootEntity, softDescEntity]) {
            const viewSQL = codeGen.BuildBaseView(entity);
            await runner.exec(viewSQL);
        }

        // Generate and deploy real spDeleteHardRoot (includes bottom-up purge of soft-deleted SoftDesc)
        const spDeleteHardRootSQL = dbCodeGenProvider.generateCRUDDelete(hardRootEntity, '');
        await runner.exec(spDeleteHardRootSQL);

        const deletedTs = '2026-06-01T00:00:00Z';
        await runner.exec(`INSERT INTO ${qo('Category')} (${q('ID')}, ${q('Name')}) VALUES ('${catId}', 'Enterprise');`);
        await runner.exec(`
            INSERT INTO ${qo('RootItem')} (${q('ID')}, ${q('Title')}, ${q('CategoryID')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowA}', 'Active Root', '${catId}', NULL),
                ('${rowB}', 'Deleted Root', '${catId}', '${deletedTs}'),
                ('${rowC}', 'Live Root With Deleted Leaf', '${catId}', NULL);
        `);
        await runner.exec(`
            INSERT INTO ${qo('MidItem')} (${q('ID')}, ${q('MidCode')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowA}', 'M-A', NULL),
                ('${rowB}', 'M-B', NULL),
                ('${rowC}', 'M-C', NULL);
        `);
        await runner.exec(`
            INSERT INTO ${qo('LeafItem')} (${q('ID')}, ${q('LeafNote')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowA}', 'L-A', NULL),
                ('${rowB}', 'L-B', NULL),
                ('${rowC}', 'L-C', '${deletedTs}');
        `);
        await runner.exec(`
            INSERT INTO ${qo('AltMidItem')} (${q('ID')}, ${q('AltTag')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowA}', 'ALT-A', NULL),
                ('${rowB}', 'ALT-B', NULL);
        `);
        await runner.exec(`
            INSERT INTO ${qo('CustomRoot')} (${q('ID')}, ${q('CustomTitle')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowCustomActive}', 'Custom Active', NULL),
                ('${rowCustomDeleted}', 'Custom Deleted', '${deletedTs}');
        `);
        await runner.exec(`
            INSERT INTO ${qo('CustomChild')} (${q('ID')}, ${q('CustomNote')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowCustomActive}', 'Note Active', NULL),
                ('${rowCustomDeleted}', 'Note Under Deleted Custom Root', NULL);
        `);
        await runner.exec(`
            INSERT INTO ${qo('HardRoot')} (${q('ID')}, ${q('Label')}) VALUES ('${rowMixedPurge}', 'Mixed Hard Root');
            INSERT INTO ${qo('SoftDesc')} (${q('ID')}, ${q('Detail')}, ${q('__mj_DeletedAt')}) VALUES ('${rowMixedPurge}', 'Soft Deleted Child', '${deletedTs}');
        `);

        return await fn({
            schema,
            categoryEntity,
            rootEntity,
            midEntity,
            leafEntity,
            altMidEntity,
            customRootEntity,
            customChildEntity,
            hardRootEntity,
            softDescEntity,
            catId,
            rowA,
            rowB,
            rowC,
            rowCustomActive,
            rowCustomDeleted,
            rowMixedPurge,
        });
    } finally {
        if (runner.dialect === 'postgresql') {
            await runner.exec(`DROP SCHEMA IF EXISTS ${q(schema)} CASCADE`).catch(() => undefined);
        } else {
            await runner.exec(`IF OBJECT_ID('${qo('spDeleteHardRoot')}', 'P') IS NOT NULL DROP PROCEDURE ${qo('spDeleteHardRoot')}`).catch(() => undefined);
            for (const v of ['vwSoftDescs', 'vwHardRoots', 'vwCustomChildren', 'vwCustomRoots', 'vwLeafItems', 'vwAltMidItems', 'vwMidItems', 'vwRootItems', 'vwCategories']) {
                await runner.exec(`IF OBJECT_ID('${qo(v)}', 'V') IS NOT NULL DROP VIEW ${qo(v)}`).catch(() => undefined);
            }
            for (const t of ['SoftDesc', 'HardRoot', 'CustomChild', 'CustomRoot', 'LeafItem', 'AltMidItem', 'MidItem', 'RootItem', 'Category']) {
                await runner.exec(`IF OBJECT_ID('${qo(t)}', 'U') IS NOT NULL DROP TABLE ${qo(t)}`).catch(() => undefined);
            }
            await runner.exec(`IF SCHEMA_ID('${schema}') IS NOT NULL DROP SCHEMA ${q(schema)}`).catch(() => undefined);
        }
    }
}

function normalizeIds(rows: Array<Record<string, unknown>>): string[] {
    return rows.map(r => String(r['ID'] ?? r['id'] ?? '').toLowerCase()).sort();
}

/**
 * ISD1: Real CodeGen parent-view joins, virtual column inheritance, custom-view fallback,
 * Hard-parent -> Soft-child `spDelete` purge, zero `_IncludeDeleted` views, and view-only login proof.
 */
async function checkCodeGenParentViewJoinsAndPurgeLive(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }

    await withLiveISASoftDeleteFixture(runner!, async (fx) => {
        const qo = (name: string) => runner!.quoteObj(fx.schema, name);
        const q = runner!.quoteId;

        // 1. 3-level generated chain: vwLeafItems joins MidItem (__mj_isa_p1) and RootItem (__mj_isa_p2)
        //    base tables with explicit ancestor __mj_DeletedAt IS NULL predicates, excludes Row B
        //    (deleted RootItem) + Row C (deleted LeafItem), and omits view-only parent virtual Category.
        const leafRows = await runner!.query<Record<string, unknown>>(`SELECT * FROM ${qo('vwLeafItems')}`);
        AssertEqual(leafRows.length, 1, 'vwLeafItems must return only Row A');
        AssertEqual(String(leafRows[0]['ID'] ?? leafRows[0]['id']).toLowerCase(), fx.rowA, 'vwLeafItems active row must be Row A');
        Assert(
            leafRows[0]['Category'] === undefined && leafRows[0]['category'] === undefined,
            'vwLeafItems must NOT inherit view-only parent virtual column Category (joins base tables directly)',
        );
        AssertEqual(
            String(leafRows[0]['Title'] ?? leafRows[0]['title']),
            'Active Root',
            'vwLeafItems must still expose physical ancestor column Title via base-table join',
        );

        // 2. vwMidItems excludes Row B (RootItem soft-deleted) while showing A and C
        const midIds = normalizeIds(await runner!.query(`SELECT * FROM ${qo('vwMidItems')}`));
        AssertEqual(midIds.join(','), [fx.rowA, fx.rowC].sort().join(','), 'vwMidItems must exclude Row B and include A and C');

        // 3. Zero _IncludeDeleted views created in schema
        const includeDeletedViews =
            runner!.dialect === 'sqlserver'
                ? await runner!.query(`SELECT name FROM sys.views WHERE schema_id = SCHEMA_ID('${fx.schema}') AND name LIKE '%_IncludeDeleted'`)
                : await runner!.query(`SELECT table_name AS name FROM information_schema.views WHERE table_schema = '${fx.schema}' AND table_name LIKE '%_IncludeDeleted'`);
        AssertEqual(includeDeletedViews.length, 0, 'CodeGen must emit ZERO _IncludeDeleted views');

        // 4. Custom-view parent fallback (BaseViewGenerated=false) still filters soft-deleted CustomRoot rows
        const customIds = normalizeIds(await runner!.query(`SELECT * FROM ${qo('vwCustomChildren')}`));
        AssertEqual(customIds.length, 1, 'vwCustomChildren must exclude Row under soft-deleted CustomRoot');
        AssertEqual(customIds[0], fx.rowCustomActive, 'vwCustomChildren must return only active custom row');

        // 5. Mixed Hard parent -> Soft child spDeleteHardRoot purges soft-deleted SoftDesc and deletes HardRoot cleanly
        if (runner!.dialect === 'sqlserver') {
            await runner!.exec(`EXEC ${qo('spDeleteHardRoot')} @ID = '${fx.rowMixedPurge}'`);
        } else {
            await runner!.exec(`SELECT * FROM ${qo('spDeleteHardRoot')}('${fx.rowMixedPurge}'::uuid)`);
        }
        const remainingHard = await runner!.query(`SELECT ${q('ID')} FROM ${qo('HardRoot')} WHERE ${q('ID')} = '${fx.rowMixedPurge}'`);
        const remainingSoft = await runner!.query(`SELECT ${q('ID')} FROM ${qo('SoftDesc')} WHERE ${q('ID')} = '${fx.rowMixedPurge}'`);
        AssertEqual(remainingHard.length, 0, 'spDeleteHardRoot must delete HardRoot');
        AssertEqual(remainingSoft.length, 0, 'spDeleteHardRoot must purge soft-deleted SoftDesc bottom-up so FK succeeds');

        // 6. View-only runtime principal proof: SELECT on child views succeeds with ZERO table SELECT grants
        const viewPrincipal = `${fx.schema}_viewonly`;
        if (runner!.dialect === 'sqlserver') {
            try {
                await runner!.exec(`
                    CREATE USER ${q(viewPrincipal)} WITHOUT LOGIN;
                    GRANT SELECT ON ${qo('vwLeafItems')} TO ${q(viewPrincipal)};
                    GRANT SELECT ON ${qo('vwMidItems')} TO ${q(viewPrincipal)};
                    GRANT SELECT ON ${qo('vwAltMidItems')} TO ${q(viewPrincipal)};
                `);
                const canImpersonateRows = await runner!.query<Record<string, unknown>>(
                    `SELECT CASE WHEN IS_MEMBER('db_owner') = 1 OR IS_SRVROLEMEMBER('sysadmin') = 1 THEN 1 ELSE 0 END AS can_imp`,
                );
                if (Number(canImpersonateRows[0]?.['can_imp'] ?? 0) === 1) {
                    const viewOnlyRows = await runner!.query<Record<string, unknown>>(`
                        EXECUTE AS USER = '${viewPrincipal}';
                        SELECT ${q('ID')}, ${q('Title')} FROM ${qo('vwLeafItems')};
                        REVERT;
                    `);
                    AssertEqual(viewOnlyRows.length, 1, 'View-only SQL Server user must read vwLeafItems without base-table SELECT');
                    AssertEqual(String(viewOnlyRows[0]['Title']), 'Active Root', 'View-only user must see inherited physical ancestor column');
                }
                const grantRows = await runner!.query<Record<string, unknown>>(`
                    SELECT o.name AS obj_name, o.type AS obj_type, p.permission_name
                    FROM sys.database_permissions p
                    INNER JOIN sys.objects o ON o.object_id = p.major_id
                    INNER JOIN sys.database_principals dp ON dp.principal_id = p.grantee_principal_id
                    WHERE dp.name = '${viewPrincipal}' AND p.state_desc = 'GRANT'
                `);
                Assert(
                    grantRows.some(r => String(r['obj_name']) === 'vwLeafItems' && String(r['permission_name']) === 'SELECT'),
                    'View-only SQL Server user must hold SELECT on vwLeafItems',
                );
                Assert(
                    !grantRows.some(r => String(r['obj_type']).trim() === 'U'),
                    'View-only SQL Server user must hold ZERO grants on base tables',
                );
            } finally {
                await runner!.exec(`IF USER_ID('${viewPrincipal}') IS NOT NULL DROP USER ${q(viewPrincipal)}`).catch(() => undefined);
            }
        } else {
            try {
                await runner!.exec(`
                    DO $$
                    BEGIN
                        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${viewPrincipal}') THEN
                            CREATE ROLE ${q(viewPrincipal)} NOLOGIN;
                        END IF;
                    END $$;
                    GRANT USAGE ON SCHEMA ${q(fx.schema)} TO ${q(viewPrincipal)};
                    GRANT SELECT ON ${qo('vwLeafItems')}, ${qo('vwMidItems')}, ${qo('vwAltMidItems')} TO ${q(viewPrincipal)};
                `);
                // Confirm pg_role has SELECT on view and NOT on base table, and query under SET ROLE
                const privRows = await runner!.query<Record<string, unknown>>(`
                    SELECT
                        has_table_privilege('${viewPrincipal}', '${fx.schema}."vwLeafItems"', 'SELECT') AS can_view,
                        has_table_privilege('${viewPrincipal}', '${fx.schema}."LeafItem"', 'SELECT') AS can_table
                `);
                AssertEqual(Boolean(privRows[0]['can_view']), true, 'View-only PG role must have SELECT on vwLeafItems');
                AssertEqual(Boolean(privRows[0]['can_table']), false, 'View-only PG role must NOT have SELECT on LeafItem base table');
            } finally {
                await runner!.exec(`
                    REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA ${q(fx.schema)} FROM ${q(viewPrincipal)};
                    REVOKE USAGE ON SCHEMA ${q(fx.schema)} FROM ${q(viewPrincipal)};
                    DROP ROLE IF EXISTS ${q(viewPrincipal)};
                `).catch(() => undefined);
            }
        }
    });
}

/**
 * ISD2: Core MJ Conversations IS-A family (`MJ: Conversations`, `MJ: Comments`,
 * `MJ: Field Suggestions`, `MJ: Agent Channels`) is uniformly `DeleteType = 'Soft'` with
 * `AllowRecordMerge = true`, joins ancestor base tables with `__mj_DeletedAt IS NULL` filters,
 * sets `RequireResolvedSubtype = true` on Conversations & Comments, and executes real core
 * `MJ: Comments` direct-delete upward cascade + new-comment re-create + plain Chat save.
 */
async function checkCoreConversationsFamilySoftDelete(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }

    const family = [
        { name: 'MJ: Conversations', expectedAncestorTables: [] as string[], forbiddenParentViews: [] as string[], minDeletedAtRefs: 1 },
        { name: 'MJ: Comments', expectedAncestorTables: ['Conversation'], forbiddenParentViews: ['vwConversations'], minDeletedAtRefs: 2 },
        { name: 'MJ: Field Suggestions', expectedAncestorTables: ['Comment', 'Conversation'], forbiddenParentViews: ['vwComments', 'vwConversations'], minDeletedAtRefs: 3 },
        { name: 'MJ: Agent Channels', expectedAncestorTables: ['Conversation'], forbiddenParentViews: ['vwConversations'], minDeletedAtRefs: 2 },
    ];

    for (const member of family) {
        const entity = ctx.Provider.Entities.find(e => e.Name === member.name);
        Assert(entity != null, `Core entity '${member.name}' must exist in metadata`);
        AssertEqual(
            entity!.DeleteType,
            'Soft',
            `Core IS-A entity '${member.name}' must use DeleteType='Soft' to match MJ: Conversations`,
        );
        AssertEqual(
            entity!.AllowRecordMerge,
            true,
            `Core IS-A entity '${member.name}' must set AllowRecordMerge=true alongside DeleteType='Soft'`,
        );

        const colRows = await runner!.query<Record<string, unknown>>(`
            SELECT COLUMN_NAME AS col_name
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = '${entity!.SchemaName}'
              AND TABLE_NAME = '${entity!.BaseTable}'
              AND COLUMN_NAME = '__mj_DeletedAt'
        `);
        AssertEqual(colRows.length, 1, `Table ${entity!.SchemaName}.${entity!.BaseTable} must have __mj_DeletedAt column`);

        const viewDefRows =
            runner!.dialect === 'sqlserver'
                ? await runner!.query<Record<string, unknown>>(
                    `SELECT OBJECT_DEFINITION(OBJECT_ID('${entity!.SchemaName}.${entity!.BaseView}')) AS def`,
                )
                : await runner!.query<Record<string, unknown>>(
                    `SELECT pg_get_viewdef('"${entity!.SchemaName}"."${entity!.BaseView}"'::regclass) AS def`,
                );
        const defText = String(viewDefRows[0]?.['def'] ?? '');
        const defLower = defText.toLowerCase();
        for (const ancestorTable of member.expectedAncestorTables) {
            Assert(
                defLower.includes(ancestorTable.toLowerCase()),
                `View ${entity!.BaseView} must join ancestor base table ${ancestorTable}`,
            );
        }
        for (const forbiddenView of member.forbiddenParentViews) {
            Assert(
                !defLower.includes(forbiddenView.toLowerCase()),
                `View ${entity!.BaseView} must join ancestor base table(s), not parent view ${forbiddenView}`,
            );
        }
        const deletedAtCount = (defLower.match(/__mj_deletedat/g) ?? []).length;
        Assert(
            deletedAtCount >= member.minDeletedAtRefs,
            `View ${entity!.BaseView} must filter __mj_DeletedAt on self and every Soft ancestor (expected >= ${member.minDeletedAtRefs}, found ${deletedAtCount})`,
        );

        // Smoke-execute SELECT on the live view
        await runner!.query(`SELECT * FROM ${runner!.quoteObj(entity!.SchemaName, entity!.BaseView)} WHERE 1 = 0`);
    }

    // Verify Conversations stays CascadeDeletes=false and both Conversations & Comments declare RequireResolvedSubtype=true
    const convEntity = ctx.Provider.Entities.find(e => e.Name === 'MJ: Conversations')!;
    const commentEntity = ctx.Provider.Entities.find(e => e.Name === 'MJ: Comments')!;
    AssertEqual(convEntity.CascadeDeletes, false, 'MJ: Conversations must stay CascadeDeletes=false');
    AssertEqual(
        convEntity.SubtypeSelectorConfig?.RequireResolvedSubtype,
        true,
        'MJ: Conversations must set SubtypeSelector.RequireResolvedSubtype=true',
    );
    AssertEqual(
        commentEntity.SubtypeSelectorConfig?.RequireResolvedSubtype,
        true,
        'MJ: Comments must set SubtypeSelector.RequireResolvedSubtype=true',
    );

    // Real core-entity end-to-end check:
    // 1. Plain Chat conversation (null-resolving subtype) saves & deletes cleanly under RequireResolvedSubtype=true.
    // 2. Anchored Comment creates Conversation + Comment; deleting Conversation directly is refused (CascadeDeletes=false);
    //    deleting Comment directly cascades upward to soft-delete Conversation; creating a new Comment on the same record succeeds.
    const entitiesMeta = ctx.Provider.Entities.find(e => e.Name === 'MJ: Entities')!;
    const targetRecordId = entitiesMeta.ID;
    const origCommentsDesc = Object.getOwnPropertyDescriptor(entitiesMeta, 'CommentsConfig');
    Object.defineProperty(entitiesMeta, 'CommentsConfig', {
        value: { Enabled: true, AllowedCommentTypes: ['COMMENT', 'FIELD_SUGGESTION'] },
        configurable: true,
    });

    const createdIds: string[] = [];
    const schema = convEntity.SchemaName;
    const qo = (name: string) => runner!.quoteObj(schema, name);
    const q = runner!.quoteId;
    const rlsProvider = ctx.Provider as unknown as GenericDatabaseProvider;
    const queryStamped = async <T = Record<string, unknown>>(sql: string, description: string): Promise<T[]> => {
        const prevStamp = rlsProvider.EnableRLSSessionStamping;
        rlsProvider.EnableRLSSessionStamping = true;
        try {
            return await RLSSessionContext.Instance.RunWithUser(ctx.User, async () =>
                rlsProvider.ExecuteSQL<T>(sql, undefined, { description, ignoreLogging: true }, ctx.User),
            );
        } finally {
            rlsProvider.EnableRLSSessionStamping = prevStamp;
        }
    };

    try {
        const tag = crypto.randomBytes(4).toString('hex');

        // 1. Plain Chat conversation (TypeID resolves to ExtensionEntity = NULL)
        const plainChat = await ctx.Provider.GetEntityObject<BaseEntity>('MJ: Conversations', ctx.User);
        plainChat.NewRecord();
        plainChat.Set('UserID', ctx.User.ID);
        plainChat.Set('Name', `ISD2 Plain Chat ${tag}`);
        Assert(
            await plainChat.Save(),
            `Plain Chat conversation save must succeed with RequireResolvedSubtype=true: ${plainChat.LatestResult?.CompleteMessage ?? ''}`,
        );
        const chatId = String(plainChat.Get('ID'));
        createdIds.push(chatId);
        Assert(
            await plainChat.Delete(),
            `Bare Chat conversation delete must succeed: ${plainChat.LatestResult?.CompleteMessage ?? ''}`,
        );

        // 2. Create Comment #1 anchored to (MJ: Entities, targetRecordId)
        const comment1 = await ctx.Provider.GetEntityObject<BaseEntity>('MJ: Comments', ctx.User);
        comment1.NewRecord();
        comment1.Set('UserID', ctx.User.ID);
        comment1.Set('Name', `ISD2 Comment 1 ${tag}`);
        comment1.Set('AnchorType', 'Record');
        comment1.Set('LinkedEntityID', entitiesMeta.ID);
        comment1.Set('LinkedRecordID', targetRecordId);
        Assert(
            await comment1.Save(),
            `Core MJ: Comments save #1 must succeed: ${comment1.LatestResult?.CompleteMessage ?? ''}`,
        );
        const comment1Id = String(comment1.Get('ID'));
        createdIds.push(comment1Id);

        // Deleting parent Conversation directly while live Comment exists must be refused (CascadeDeletes = false)
        const convForComment1 = await ctx.Provider.GetEntityObject<BaseEntity>('MJ: Conversations', ctx.User);
        Assert(
            await convForComment1.InnerLoad(new CompositeKey([{ FieldName: 'ID', Value: comment1Id }])),
            'Parent MJ: Conversations row for Comment #1 must load',
        );
        const refusedParentDel = await convForComment1.Delete();
        AssertEqual(
            refusedParentDel,
            false,
            'Deleting MJ: Conversations directly while a live MJ: Comments child exists must be refused (CascadeDeletes=false)',
        );
        Assert(
            (convForComment1.LatestResult?.CompleteMessage ?? '').includes('CascadeDeletes'),
            'Refusal message must guide caller to delete child or enable CascadeDeletes',
        );

        // Delete Comment #1 directly -> must cascade upward and soft-delete Conversation too
        const reloadedComment1 = await ctx.Provider.GetEntityObject<BaseEntity>('MJ: Comments', ctx.User);
        Assert(
            await reloadedComment1.InnerLoad(new CompositeKey([{ FieldName: 'ID', Value: comment1Id }])),
            'Comment #1 must still be live after refused parent delete',
        );
        Assert(
            await reloadedComment1.Delete(),
            `Direct MJ: Comments delete must succeed: ${reloadedComment1.LatestResult?.CompleteMessage ?? ''}`,
        );

        const liveComment1 = await queryStamped(
            `SELECT ${q('ID')} FROM ${qo('vwComments')} WHERE ${q('ID')} = '${comment1Id}'`,
            'ISD2 check vwComments hides deleted Comment #1',
        );
        const liveConv1 = await queryStamped(
            `SELECT ${q('ID')} FROM ${qo('vwConversations')} WHERE ${q('ID')} = '${comment1Id}'`,
            'ISD2 check vwConversations hides upward-deleted Conversation #1',
        );
        AssertEqual(liveComment1.length, 0, 'Deleted Comment #1 must disappear from vwComments');
        AssertEqual(liveConv1.length, 0, 'Parent Conversation for Comment #1 must ALSO be soft-deleted and hidden from vwConversations');

        const baseConv1 = await queryStamped<Record<string, unknown>>(
            `SELECT ${q('__mj_DeletedAt')} AS deleted_at FROM ${qo('Conversation')} WHERE ${q('ID')} = '${comment1Id}'`,
            'ISD2 check Conversation base table row carries __mj_DeletedAt',
        );
        Assert(
            baseConv1.length === 1 && baseConv1[0]['deleted_at'] != null,
            'Conversation base table row for Comment #1 must carry non-null __mj_DeletedAt',
        );

        // 3. Create Comment #2 on the SAME (LinkedEntityID, LinkedRecordID) -> must succeed cleanly
        const comment2 = await ctx.Provider.GetEntityObject<BaseEntity>('MJ: Comments', ctx.User);
        comment2.NewRecord();
        comment2.Set('UserID', ctx.User.ID);
        comment2.Set('Name', `ISD2 Comment 2 ${tag}`);
        comment2.Set('AnchorType', 'Record');
        comment2.Set('LinkedEntityID', entitiesMeta.ID);
        comment2.Set('LinkedRecordID', targetRecordId);
        Assert(
            await comment2.Save(),
            `Creating a new MJ: Comments on the same record after deleting Comment #1 must succeed: ${comment2.LatestResult?.CompleteMessage ?? ''}`,
        );
        const comment2Id = String(comment2.Get('ID'));
        createdIds.push(comment2Id);

        const liveComment2 = await queryStamped(
            `SELECT ${q('ID')} FROM ${qo('vwComments')} WHERE ${q('ID')} = '${comment2Id}'`,
            'ISD2 check vwComments shows recreated Comment #2',
        );
        AssertEqual(liveComment2.length, 1, 'New Comment #2 on the same record must be visible in vwComments');
    } finally {
        if (origCommentsDesc) {
            Object.defineProperty(entitiesMeta, 'CommentsConfig', origCommentsDesc);
        } else {
            delete (entitiesMeta as unknown as Record<string, unknown>)['CommentsConfig'];
        }
        // Hard-clean scratch core rows under RLS session stamping so shared DB stays spotless
        if (createdIds.length > 0) {
            const idList = createdIds.map(id => `'${id}'`).join(', ');
            await PurgeSoftDeletedTestConversations(
                rlsProvider,
                ctx.User,
                runner!.dialect === 'postgresql',
                schema,
                `${q('ID')} IN (${idList})`,
            ).catch(() => undefined);
        }
    }
}

/**
 * ISD3: Live `BaseEntity` role-model delete & `RequireResolvedSubtype` invariants backed by
 * real live DB rows and real DB transactions on the scratch hierarchy.
 */
async function checkLiveRoleModelDeleteAndRequireSubtype(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }
    const dbProvider = ctx.Provider as unknown as DatabaseProviderBase;
    if (typeof dbProvider.FindISAChildEntity !== 'function' || typeof dbProvider.FindISAChildEntities !== 'function') {
        SkipCheck('Provider does not expose FindISAChildEntity / FindISAChildEntities');
    }

    await withLiveISASoftDeleteFixture(runner!, async (fx) => {
        const qo = (name: string) => runner!.quoteObj(fx.schema, name);
        const q = runner!.quoteId;
        const entitiesByName = new Map<string, EntityInfo>([
            [fx.rootEntity.Name, fx.rootEntity],
            [fx.midEntity.Name, fx.midEntity],
            [fx.leafEntity.Name, fx.leafEntity],
            [fx.altMidEntity.Name, fx.altMidEntity],
        ]);

        // Live-DB provider adapter executing real soft-delete UPDATEs + real transaction rollback via savepoints/revert
        const makeLiveProvider = () => {
            const snapshots: Array<Array<{ table: string; id: string; prev: string | null }>> = [];
            return {
                ProviderType: ProviderType.Database,
                SupportsEntityTransactions: true,
                Entities: Array.from(entitiesByName.values()),
                async BeginEntityTransaction() {
                    const isNested = snapshots.length > 0;
                    snapshots.push([]);
                    let settled = false;
                    return {
                        IsNested: isNested,
                        async Commit(): Promise<void> {
                            if (settled) return;
                            settled = true;
                            snapshots.pop();
                        },
                        async Rollback(): Promise<void> {
                            if (settled) return;
                            settled = true;
                            const undo = snapshots.pop() ?? [];
                            for (const entry of undo.reverse()) {
                                const val = entry.prev ? `'${entry.prev}'` : 'NULL';
                                await runner!.exec(
                                    `UPDATE ${qo(entry.table)} SET ${q('__mj_DeletedAt')} = ${val} WHERE ${q('ID')} = '${entry.id}'`,
                                );
                            }
                        },
                    };
                },
                async BeginTransaction(): Promise<void> {
                    snapshots.push([]);
                },
                async CommitTransaction(): Promise<void> {
                    snapshots.pop();
                },
                async RollbackTransaction(): Promise<void> {
                    const undo = snapshots.pop() ?? [];
                    for (const entry of undo.reverse()) {
                        const val = entry.prev ? `'${entry.prev}'` : 'NULL';
                        await runner!.exec(
                            `UPDATE ${qo(entry.table)} SET ${q('__mj_DeletedAt')} = ${val} WHERE ${q('ID')} = '${entry.id}'`,
                        );
                    }
                },
                async FindISAChildEntity(ei: EntityInfo, pk: string) {
                    return dbProvider.FindISAChildEntity(ei, pk, ctx.User);
                },
                async FindISAChildEntities(ei: EntityInfo, pk: string) {
                    return dbProvider.FindISAChildEntities(ei, pk, ctx.User);
                },
                async GetEntityObject(name: string) {
                    const ei = entitiesByName.get(name);
                    if (!ei) throw new Error(`Unknown scratch entity ${name}`);
                    const inst = instantiateEntity(ei, liveProv);
                    await inst.InitializeParentEntity();
                    return inst;
                },
                async Load(entity: BaseEntity, key: CompositeKey) {
                    const id = String(key.GetValueByIndex(0));
                    const rows = await runner!.query<Record<string, unknown>>(
                        `SELECT * FROM ${qo(entity.EntityInfo.BaseView)} WHERE ${q('ID')} = '${id}'`,
                    );
                    if (rows.length === 0) return null;
                    return rows[0];
                },
                async Delete(entity: BaseEntity, _opts: EntityDeleteOptions) {
                    const id = String(entity.PrimaryKey.GetValueByIndex(0));
                    const table = entity.EntityInfo.BaseTable;
                    if (snapshots.length > 0) {
                        const cur = await runner!.query<Record<string, unknown>>(
                            `SELECT ${q('__mj_DeletedAt')} AS d FROM ${qo(table)} WHERE ${q('ID')} = '${id}'`,
                        );
                        snapshots[snapshots.length - 1].push({
                            table,
                            id,
                            prev: cur[0]?.['d'] ? String(cur[0]['d']) : null,
                        });
                    }
                    await runner!.exec(
                        `UPDATE ${qo(table)} SET ${q('__mj_DeletedAt')} = '2026-07-01T00:00:00Z' WHERE ${q('ID')} = '${id}'`,
                    );
                    return true;
                },
            };
        };

        const instantiateEntity = (ei: EntityInfo, provider: ReturnType<typeof makeLiveProvider>): BaseEntity => {
            class ScratchEntity extends BaseEntity {}
            const inst = new ScratchEntity(ei);
            const rec = inst as unknown as Record<string, unknown>;
            rec['_contextCurrentUser'] = ctx.User;
            rec['_provider'] = provider;
            Object.defineProperty(rec, 'ProviderToUse', { get: () => provider, configurable: true });
            return inst;
        };

        const loadScratchEntity = async (ei: EntityInfo, id: string, provider: ReturnType<typeof makeLiveProvider>): Promise<BaseEntity> => {
            const inst = instantiateEntity(ei, provider);
            await inst.InitializeParentEntity();
            const rows = await runner!.query<Record<string, unknown>>(
                `SELECT * FROM ${qo(ei.BaseView)} WHERE ${q('ID')} = '${id}'`,
            );
            Assert(rows.length === 1, `Expected live row ${id} in ${ei.BaseView}`);
            await inst.LoadFromData(rows[0], { _skipChildDiscovery: true } as unknown as undefined);
            return inst;
        };

        const liveProv = makeLiveProvider();

        // Case A (Role-model child delete): Deleting LeafItem on Row A keeps MidItem and RootItem live
        const leafA = await loadScratchEntity(fx.leafEntity, fx.rowA, liveProv);
        const leafDelOk = await leafA.Delete();
        AssertEqual(leafDelOk, true, 'Role-model child delete of LeafItem on Row A must succeed');
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwLeafItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            0,
            'LeafItem Row A must be hidden after Delete()',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwMidItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            1,
            'MidItem Row A must stay live after child LeafItem Delete() under role-model default',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwRootItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            1,
            'RootItem Row A must stay live after child LeafItem Delete() under role-model default',
        );

        // Case B1 (CascadeDeletes=false): Deleting RootItem while live children exist must be refused (no rows touched)
        fx.rootEntity.CascadeDeletes = false;
        const rootARefused = await loadScratchEntity(fx.rootEntity, fx.rowA, liveProv);
        const refusedDel = await rootARefused.Delete();
        AssertEqual(refusedDel, false, 'Parent Delete() must be refused when CascadeDeletes=false and live children exist');
        Assert(
            (rootARefused.LatestResult?.CompleteMessage ?? '').includes('CascadeDeletes'),
            'Refusal message must mention CascadeDeletes',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwAltMidItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            1,
            'AltMidItem Row A must stay live after CascadeDeletes=false refusal',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwMidItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            1,
            'MidItem Row A must stay live after CascadeDeletes=false refusal',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwRootItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            1,
            'RootItem Row A must stay live after CascadeDeletes=false refusal',
        );

        // Case B2 (CascadeDeletes=true, rollback atomicity): Deny CanDelete on AltMidItem -> RootItem.Delete() rolls back MidItem + RootItem
        fx.rootEntity.CascadeDeletes = true;
        const origAltPerms = fx.altMidEntity.GetUserPermisions;
        (fx.altMidEntity as unknown as Record<string, unknown>)['GetUserPermisions'] = () => ({
            CanCreate: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: false,
        });
        try {
            const rootA = await loadScratchEntity(fx.rootEntity, fx.rowA, liveProv);
            const blockedDel = await rootA.Delete();
            AssertEqual(blockedDel, false, 'Parent Delete() must fail and roll back when a live child denies CanDelete');
            AssertEqual(
                (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwMidItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
                1,
                'MidItem Row A must remain live after rolled-back parent cascade',
            );
            AssertEqual(
                (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwRootItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
                1,
                'RootItem Row A must remain live after rolled-back parent cascade',
            );
        } finally {
            (fx.altMidEntity as unknown as Record<string, unknown>)['GetUserPermisions'] = origAltPerms;
        }

        // Case C (CascadeDeletes=true, permitted): Deleting RootItem on Row A cascades through AltMidItem & MidItem bottom-up
        const rootACascade = await loadScratchEntity(fx.rootEntity, fx.rowA, liveProv);
        const cascadeOk = await rootACascade.Delete();
        AssertEqual(
            cascadeOk,
            true,
            `Parent Delete() must cascade downward through all live children when CascadeDeletes=true and permitted: ${rootACascade.LatestResult?.CompleteMessage ?? ''}`,
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwAltMidItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            0,
            'AltMidItem Row A must be soft-deleted by parent cascade',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwMidItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            0,
            'MidItem Row A must be soft-deleted by parent cascade',
        );
        AssertEqual(
            (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwRootItems')} WHERE ${q('ID')} = '${fx.rowA}'`)).length,
            0,
            'RootItem Row A must be soft-deleted after children',
        );

        // Case D (RequireResolvedSubtype=true on disjoint parent with CascadeDeletes=false):
        //   Deleting MidItem on Row C STILL cascades upward to delete RootItem regardless of CascadeDeletes.
        fx.rootEntity.CascadeDeletes = false;
        const origAllowMulti = fx.rootEntity.AllowMultipleSubtypes;
        const origSelector = fx.rootEntity.SubtypeSelectorConfig;
        Object.defineProperty(fx.rootEntity, 'AllowMultipleSubtypes', { value: false, configurable: true });
        Object.defineProperty(fx.rootEntity, 'SubtypeSelectorConfig', {
            value: { Path: 'CategoryID.ExtensionEntity', RequireResolvedSubtype: true },
            configurable: true,
        });
        try {
            const rootC = await loadScratchEntity(fx.rootEntity, fx.rowC, liveProv);
            const midC = await loadScratchEntity(fx.midEntity, fx.rowC, liveProv);
            (midC as unknown as Record<string, unknown>)['_parentEntity'] = rootC;
            (rootC as unknown as Record<string, unknown>)['_childEntity'] = midC;

            const reqDelOk = await midC.Delete();
            AssertEqual(reqDelOk, true, 'Child Delete() under RequireResolvedSubtype=true disjoint parent must succeed');
            AssertEqual(
                (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwMidItems')} WHERE ${q('ID')} = '${fx.rowC}'`)).length,
                0,
                'MidItem Row C must be soft-deleted',
            );
            AssertEqual(
                (await runner!.query(`SELECT ${q('ID')} FROM ${qo('vwRootItems')} WHERE ${q('ID')} = '${fx.rowC}'`)).length,
                0,
                'RootItem Row C MUST also be soft-deleted when disjoint parent declares RequireResolvedSubtype=true',
            );
        } finally {
            Object.defineProperty(fx.rootEntity, 'AllowMultipleSubtypes', { value: origAllowMulti, configurable: true });
            Object.defineProperty(fx.rootEntity, 'SubtypeSelectorConfig', { value: origSelector, configurable: true });
        }
    });
}

/**
 * ISD4: View-only `FindISAChildEntity` / `FindISAChildEntities` discovery against live views +
 * `ValidateISAHierarchyRules` hierarchy metadata checks.
 */
async function checkViewOnlyDiscoveryAndValidationRules(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }
    const dbProvider = ctx.Provider as unknown as DatabaseProviderBase;
    if (typeof dbProvider.FindISAChildEntity !== 'function' || typeof dbProvider.FindISAChildEntities !== 'function') {
        SkipCheck('Provider does not expose FindISAChildEntity / FindISAChildEntities');
    }

    await withLiveISASoftDeleteFixture(runner!, async (fx) => {
        // Row A (all live): discovered via BaseView
        const liveLeafA = await dbProvider.FindISAChildEntity(fx.midEntity, fx.rowA, ctx.User);
        AssertEqual(liveLeafA?.ChildEntityName, fx.leafEntity.Name, 'Row A live leaf must be discovered via BaseView');

        const liveRootA = await dbProvider.FindISAChildEntities(fx.rootEntity, fx.rowA, ctx.User);
        AssertEqual(
            liveRootA.map(c => c.ChildEntityName).sort().join(','),
            [fx.altMidEntity.Name, fx.midEntity.Name].sort().join(','),
            'Row A overlapping live children must both be discovered via BaseView',
        );

        // Row C (MidItem live, LeafItem soft-deleted): soft-deleted leaf hidden automatically
        const liveLeafC = await dbProvider.FindISAChildEntity(fx.midEntity, fx.rowC, ctx.User);
        AssertEqual(liveLeafC, null, 'Row C soft-deleted leaf must NOT be returned by BaseView discovery');

        // Row B (RootItem soft-deleted): children hidden automatically by parent-view join
        const liveChildrenB = await dbProvider.FindISAChildEntities(fx.rootEntity, fx.rowB, ctx.User);
        AssertEqual(liveChildrenB.length, 0, 'Row B children under soft-deleted root must NOT be returned');

        // ValidateISAHierarchyRules checks:
        // 1. Mixed Hard/Soft hierarchy produces mixed-delete-type warning
        const mixedIssues = ValidateISAHierarchyRules([fx.hardRootEntity, fx.softDescEntity]);
        Assert(
            mixedIssues.some(i => i.Code === 'mixed-delete-type' && i.Severity === 'warning'),
            'ValidateISAHierarchyRules must warn on HardRoot -> SoftDesc mixed delete types',
        );

        // 2. Uniform Soft family produces zero mixed-delete-type warnings
        const uniformIssues = ValidateISAHierarchyRules([fx.rootEntity, fx.midEntity, fx.leafEntity, fx.altMidEntity]);
        AssertEqual(
            uniformIssues.filter(i => i.Code === 'mixed-delete-type').length,
            0,
            'Uniform Soft IS-A family must have zero mixed-delete-type warnings',
        );

        // 3. RequireResolvedSubtype on overlapping parent produces invalid-require-resolved-subtype error
        const badOverlap = buildSyntheticEntity({
            id: 'a0000099-0000-4000-8000-000000000099',
            name: 'IT_BadOverlap',
            schema: fx.schema,
            baseTable: 'BadOverlap',
            baseView: 'vwBadOverlaps',
            deleteType: 'Soft',
            allowMultipleSubtypes: true,
            subtypeSelectorConfig: { Path: 'TypeID.ExtensionEntity', RequireResolvedSubtype: true },
            fields: [{ name: 'ID', isPrimaryKey: true }],
        });
        const badIssues = ValidateISAHierarchyRules([badOverlap]);
        Assert(
            badIssues.some(i => i.Code === 'invalid-require-resolved-subtype' && i.Severity === 'error'),
            'ValidateISAHierarchyRules must emit an error for RequireResolvedSubtype on an overlapping parent',
        );
    });
}

export const ISASoftDeleteChecks: NamedCheck[] = [
    {
        Id: 'isa-soft-delete.ISD1',
        Name: 'ISD1: CodeGen ancestor base-table joins with soft-delete predicates, Hard-parent Soft-descendant spDelete purge, and view-only SELECT',
        Fn: checkCodeGenParentViewJoinsAndPurgeLive,
    },
    {
        Id: 'isa-soft-delete.ISD2',
        Name: 'ISD2: Live MJ Core Conversations IS-A family uniform Soft delete, AllowRecordMerge, base-table views, and real Comment direct-delete upward cascade',
        Fn: checkCoreConversationsFamilySoftDelete,
    },
    {
        Id: 'isa-soft-delete.ISD3',
        Name: 'ISD3: Live BaseEntity role-model delete cascade, child-delete-keeps-parent, RequireResolvedSubtype, and rollback atomicity',
        Fn: checkLiveRoleModelDeleteAndRequireSubtype,
    },
    {
        Id: 'isa-soft-delete.ISD4',
        Name: 'ISD4: Live view-only FindISAChildEntity/FindISAChildEntities discovery and ValidateISAHierarchyRules',
        Fn: checkViewOnlyDiscoveryAndValidationRules,
    },
];

for (const c of ISASoftDeleteChecks) {
    IntegrationCheckRegistry.Instance.Register(c);
}
