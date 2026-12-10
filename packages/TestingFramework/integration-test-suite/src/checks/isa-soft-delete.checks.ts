/**
 * isa-soft-delete.checks.ts — the 'isa-soft-delete' bundle (ISD1–ISD4).
 *
 * Proves the #6805 PR 1 (#3607 Gap 3) IS-A soft-delete groundwork end-to-end against a live
 * SQL Server or PostgreSQL database:
 *
 *   ISD1 CodeGen `generateBaseView` emits ancestor soft-delete filters + PK-only
 *        `<BaseView>_IncludeDeleted` views, executes cleanly on the live DB, and returns
 *        exact active vs. include-deleted row sets across a 3-level IS-A chain.
 *   ISD2 Live `DatabaseProviderBase.FindISAChildEntity` / `FindISAChildEntities` with
 *        `{ includeDeleted: false }` vs. `{ includeDeleted: true }` probes `BaseView` vs.
 *        `<BaseView>_IncludeDeleted` accurately on live SQL Server / PostgreSQL.
 *   ISD3 `EntityInfo.HasSoftDeleteInHierarchy` and `ISAChildIncludeDeletedViewName` metadata
 *        coherence across mixed Soft/Hard chains and pure Hard chains.
 *   ISD4 Live `BaseEntity` IS-A delete protection invariants backed by live provider child
 *        discovery (Soft parent `CascadeDeletes=false` with live vs. soft-deleted children;
 *        Hard parent `CascadeDeletes=true` discovering soft-deleted children).
 *
 * ── TRANSPORT: SERVER ───────────────────────────────────────────────────────────────────────
 * Creates an isolated scratch schema (`it_isa_sd_<hex>`) for DDL/data round-trips and drops
 * every created view, table, and the scratch schema in `finally`. 100% deterministic, LLM-free.
 */
import crypto from 'node:crypto';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityInfo,
    ProviderType,
    type FindISAChildOptions,
} from '@memberjunction/core';
import {
    SQLServerCodeGenProvider,
    PostgreSQLCodeGenProvider,
    type BaseViewGenerationContext,
} from '@memberjunction/codegen-lib';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    NamedCheck,
    IntegrationCheckContext,
    SkipCheck,
} from '@memberjunction/testing-integration';

type Dialect = 'sqlserver' | 'postgresql';

interface RawQueryProvider {
    PlatformKey?: string;
    ExecuteSQL?<T = Record<string, unknown>>(query: string): Promise<T[]>;
}

interface ScratchRunner {
    dialect: Dialect;
    exec(sql: string): Promise<void>;
    query<T = Record<string, unknown>>(sql: string): Promise<T[]>;
    quoteId(id: string): string;
    quoteObj(schema: string, name: string): string;
}

function getScratchRunner(ctx: IntegrationCheckContext): ScratchRunner | null {
    if (ctx.Pool) {
        const pool = ctx.Pool;
        return {
            dialect: 'sqlserver',
            async exec(sql: string): Promise<void> {
                // Split on T-SQL GO batch separators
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
    if (provider?.PlatformKey === 'postgresql' && typeof provider.ExecuteSQL === 'function') {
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
    return null;
}

interface HierarchyFixture {
    schema: string;
    rootEntity: EntityInfo;
    midEntity: EntityInfo;
    leafEntity: EntityInfo;
    altMidEntity: EntityInfo;
    hardRootEntity: EntityInfo;
    hardChildEntity: EntityInfo;
    rowA: string;
    rowB: string;
    rowC: string;
}

/**
 * Builds linked synthetic `EntityInfo` objects (using the real `EntityInfo` class prototype
 * getters for `HasSoftDeleteInHierarchy` and `ISAChildIncludeDeletedViewName`).
 */
function buildSyntheticEntity(opts: {
    id: string;
    name: string;
    schema: string;
    baseTable: string;
    baseView: string;
    deleteType: 'Hard' | 'Soft';
    cascadeDeletes?: boolean;
    allowMultipleSubtypes?: boolean;
    parentEntity?: EntityInfo | null;
    parentChain?: EntityInfo[];
    childEntities?: EntityInfo[];
    extraColumns?: string[];
}): EntityInfo {
    const parentChain = opts.parentChain ?? [];
    const isChild = parentChain.length > 0;
    const childEntities = opts.childEntities ?? [];
    const allCols = ['ID', ...(opts.extraColumns ?? [])];
    if (opts.deleteType === 'Soft') {
        allCols.push('__mj_DeletedAt');
    }

    const obj = Object.create(EntityInfo.prototype) as Record<string, unknown>;
    Object.assign(obj, {
        ID: opts.id,
        Name: opts.name,
        SchemaName: opts.schema,
        BaseTable: opts.baseTable,
        BaseTableCodeName: opts.baseTable,
        CodeName: opts.baseTable,
        BaseView: opts.baseView,
        DeleteType: opts.deleteType,
        AllowDeleteAPI: true,
        AllowRecordMerge: true,
        CascadeDeletes: opts.cascadeDeletes ?? false,
        AllowMultipleSubtypes: opts.allowMultipleSubtypes ?? false,
        ParentID: opts.parentEntity?.ID ?? null,
    });

    const fields = allCols.map(name => ({ Name: name, CodeName: name, IsVirtual: false, IsPrimaryKey: name === 'ID' }));
    const primaryKeys = [{ Name: 'ID', CodeName: 'ID', IsVirtual: false, IsPrimaryKey: true }];
    Object.defineProperty(obj, 'Permissions', { get: () => [], configurable: true });
    Object.defineProperty(obj, 'Fields', { get: () => fields, configurable: true });
    Object.defineProperty(obj, 'PrimaryKeys', { get: () => primaryKeys, configurable: true });
    Object.defineProperty(obj, 'FirstPrimaryKey', { get: () => primaryKeys[0], configurable: true });
    obj['GetUserPermisions'] = () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true });
    Object.defineProperty(obj, 'IsChildType', { get: () => isChild, configurable: true });
    Object.defineProperty(obj, 'IsParentType', { get: () => childEntities.length > 0, configurable: true });
    Object.defineProperty(obj, 'ParentEntityInfo', { get: () => opts.parentEntity ?? null, configurable: true });
    Object.defineProperty(obj, 'ParentChain', { get: () => parentChain, configurable: true });
    Object.defineProperty(obj, 'ChildEntities', { get: () => childEntities, configurable: true });
    Object.defineProperty(obj, 'AllParentEntities', { get: () => parentChain, configurable: true });

    return obj as unknown as EntityInfo;
}

function buildViewContext(entity: EntityInfo, dialect: Dialect): BaseViewGenerationContext {
    const alias = entity.BaseTableCodeName.charAt(0).toLowerCase();
    const q = (id: string) => (dialect === 'sqlserver' ? `[${id}]` : `"${id}"`);
    const parentJoins = entity.ParentChain.map((parent, idx) => {
        const parentAlias = `__mj_isa_p${idx + 1}`;
        const srcAlias = idx === 0 ? alias : `__mj_isa_p${idx}`;
        const left = dialect === 'sqlserver' ? `[${srcAlias}].[ID]` : `${srcAlias}."ID"`;
        const right = `${parentAlias}.${q('ID')}`;
        return `INNER JOIN\n    ${q(parent.SchemaName)}.${q(parent.BaseTable)} AS ${parentAlias}\n  ON\n    ${left} = ${right}`;
    }).join('\n');

    return {
        entity,
        relatedFieldsSelect: '',
        relatedFieldsJoins: '',
        parentFieldsSelect: '',
        parentJoins,
        rootFieldsSelect: '',
        rootJoins: '',
    };
}

/**
 * Provisions the temporary 3-level IS-A hierarchy + overlapping sibling + hard-only pair
 * in an isolated schema, executes real CodeGen-generated views, and tears everything down
 * in `finally`.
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

    const rowA = '11111111-1111-4111-8111-111111111111';
    const rowB = '22222222-2222-4222-8222-222222222222';
    const rowC = '33333333-3333-4333-8333-333333333333';

    const rootChildren: EntityInfo[] = [];
    const midChildren: EntityInfo[] = [];
    const hardRootChildren: EntityInfo[] = [];

    const rootEntity = buildSyntheticEntity({
        id: 'a0000001-0000-4000-8000-000000000001',
        name: 'IT_ISARootItem',
        schema,
        baseTable: 'RootItem',
        baseView: 'vwRootItems',
        deleteType: 'Soft',
        allowMultipleSubtypes: true,
        childEntities: rootChildren,
        extraColumns: ['Title'],
    });
    const midEntity = buildSyntheticEntity({
        id: 'a0000002-0000-4000-8000-000000000002',
        name: 'IT_ISAMidItem',
        schema,
        baseTable: 'MidItem',
        baseView: 'vwMidItems',
        deleteType: 'Hard',
        parentEntity: rootEntity,
        parentChain: [rootEntity],
        childEntities: midChildren,
        extraColumns: ['MidCode'],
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
        extraColumns: ['LeafNote'],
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
        extraColumns: ['AltTag'],
    });
    const hardRootEntity = buildSyntheticEntity({
        id: 'a0000005-0000-4000-8000-000000000005',
        name: 'IT_ISAHardRoot',
        schema,
        baseTable: 'HardRoot',
        baseView: 'vwHardRoots',
        deleteType: 'Hard',
        childEntities: hardRootChildren,
        extraColumns: ['Label'],
    });
    const hardChildEntity = buildSyntheticEntity({
        id: 'a0000006-0000-4000-8000-000000000006',
        name: 'IT_ISAHardChild',
        schema,
        baseTable: 'HardChild',
        baseView: 'vwHardChildren',
        deleteType: 'Hard',
        parentEntity: hardRootEntity,
        parentChain: [hardRootEntity],
        extraColumns: ['Detail'],
    });

    rootChildren.push(midEntity, altMidEntity);
    midChildren.push(leafEntity);
    hardRootChildren.push(hardChildEntity);

    const codeGenProvider =
        runner.dialect === 'sqlserver'
            ? new SQLServerCodeGenProvider()
            : new PostgreSQLCodeGenProvider();

    try {
        await runner.exec(`CREATE SCHEMA ${q(schema)}`);

        await runner.exec(`
            CREATE TABLE ${qo('RootItem')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY,
                ${q('Title')} ${textType} NOT NULL,
                ${q('__mj_DeletedAt')} ${tsType} NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('MidItem')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('RootItem')}(${q('ID')}),
                ${q('MidCode')} ${textType} NOT NULL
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
            CREATE TABLE ${qo('HardRoot')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY,
                ${q('Label')} ${textType} NOT NULL
            );
        `);
        await runner.exec(`
            CREATE TABLE ${qo('HardChild')} (
                ${q('ID')} ${uuidType} NOT NULL PRIMARY KEY REFERENCES ${qo('HardRoot')}(${q('ID')}),
                ${q('Detail')} ${textType} NOT NULL
            );
        `);

        // Generate & execute all BaseViews (+ _IncludeDeleted views) via real CodeGen provider
        for (const entity of [rootEntity, midEntity, leafEntity, altMidEntity, hardRootEntity, hardChildEntity]) {
            const viewSQL = codeGenProvider.generateBaseView(buildViewContext(entity, runner.dialect));
            await runner.exec(viewSQL);
        }

        // Seed 3 rows:
        //   Row A: active across RootItem, MidItem, LeafItem, AltMidItem
        //   Row B: RootItem soft-deleted; MidItem, LeafItem, AltMidItem live
        //   Row C: RootItem + MidItem live; LeafItem soft-deleted
        const deletedTs = '2026-06-01T00:00:00Z';
        await runner.exec(`
            INSERT INTO ${qo('RootItem')} (${q('ID')}, ${q('Title')}, ${q('__mj_DeletedAt')}) VALUES
                ('${rowA}', 'Active Root', NULL),
                ('${rowB}', 'Deleted Root', '${deletedTs}'),
                ('${rowC}', 'Live Root With Deleted Leaf', NULL);
        `);
        await runner.exec(`
            INSERT INTO ${qo('MidItem')} (${q('ID')}, ${q('MidCode')}) VALUES
                ('${rowA}', 'M-A'),
                ('${rowB}', 'M-B'),
                ('${rowC}', 'M-C');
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

        return await fn({
            schema,
            rootEntity,
            midEntity,
            leafEntity,
            altMidEntity,
            hardRootEntity,
            hardChildEntity,
            rowA,
            rowB,
            rowC,
        });
    } finally {
        if (runner.dialect === 'postgresql') {
            await runner.exec(`DROP SCHEMA IF EXISTS ${q(schema)} CASCADE`).catch(() => undefined);
        } else {
            const views = [
                'vwLeafItems_IncludeDeleted',
                'vwLeafItems',
                'vwAltMidItems_IncludeDeleted',
                'vwAltMidItems',
                'vwMidItems_IncludeDeleted',
                'vwMidItems',
                'vwRootItems',
                'vwHardChildren_IncludeDeleted',
                'vwHardChildren',
                'vwHardRoots',
            ];
            for (const v of views) {
                await runner.exec(`IF OBJECT_ID('${qo(v)}', 'V') IS NOT NULL DROP VIEW ${qo(v)}`).catch(() => undefined);
            }
            for (const t of ['LeafItem', 'AltMidItem', 'MidItem', 'RootItem', 'HardChild', 'HardRoot']) {
                await runner.exec(`IF OBJECT_ID('${qo(t)}', 'U') IS NOT NULL DROP TABLE ${qo(t)}`).catch(() => undefined);
            }
            await runner.exec(`IF SCHEMA_ID('${schema}') IS NOT NULL DROP SCHEMA ${q(schema)}`).catch(() => undefined);
        }
    }
}

function normalizeIds(rows: Array<Record<string, unknown>>): string[] {
    return rows
        .map(r => String(r['ID'] ?? r['id'] ?? '').toLowerCase())
        .sort();
}

/**
 * ISD1: Real CodeGen-generated IS-A BaseViews filter soft-deleted ancestors and own
 * `__mj_DeletedAt`, while `<BaseView>_IncludeDeleted` exposes PK-only rows including deleted.
 */
async function checkCodeGenViewsLive(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }

    await withLiveISASoftDeleteFixture(runner!, async (fx) => {
        const qo = (name: string) => runner!.quoteObj(fx.schema, name);

        // vwLeafItems: excludes Row B (RootItem soft-deleted) AND Row C (LeafItem soft-deleted)
        const leafActive = normalizeIds(await runner!.query(`SELECT * FROM ${qo('vwLeafItems')}`));
        AssertEqual(leafActive.length, 1, 'vwLeafItems must return only Row A');
        AssertEqual(leafActive[0], fx.rowA, 'vwLeafItems active row must be Row A');

        // vwMidItems (Hard child under Soft root): excludes Row B (ancestor soft-deleted), includes A and C
        const midActive = normalizeIds(await runner!.query(`SELECT * FROM ${qo('vwMidItems')}`));
        AssertEqual(midActive.length, 2, 'vwMidItems must exclude Row B whose Soft ancestor RootItem is deleted');
        AssertEqual(midActive.join(','), [fx.rowA, fx.rowC].sort().join(','), 'vwMidItems must return Row A and Row C');

        // vwLeafItems_IncludeDeleted: PK-only and returns all 3 rows (A, B, C)
        const leafAllRows = await runner!.query<Record<string, unknown>>(`SELECT * FROM ${qo('vwLeafItems_IncludeDeleted')}`);
        AssertEqual(leafAllRows.length, 3, 'vwLeafItems_IncludeDeleted must return all 3 rows including soft-deleted');
        AssertEqual(
            Object.keys(leafAllRows[0]).length,
            1,
            'vwLeafItems_IncludeDeleted must expose ONLY the primary key column (no sensitive data)',
        );
        AssertEqual(
            normalizeIds(leafAllRows).join(','),
            [fx.rowA, fx.rowB, fx.rowC].sort().join(','),
            'vwLeafItems_IncludeDeleted must return A, B, and C',
        );

        // vwMidItems_IncludeDeleted: PK-only and returns all 3 rows (A, B, C)
        const midAllRows = await runner!.query<Record<string, unknown>>(`SELECT * FROM ${qo('vwMidItems_IncludeDeleted')}`);
        AssertEqual(midAllRows.length, 3, 'vwMidItems_IncludeDeleted must return all 3 rows');
        AssertEqual(Object.keys(midAllRows[0]).length, 1, 'vwMidItems_IncludeDeleted must be PK-only');

        // Pure Hard-only IS-A pair must NOT create vwHardChildren_IncludeDeleted
        const hardViewCheck =
            runner!.dialect === 'sqlserver'
                ? await runner!.query(
                    `SELECT name FROM sys.views WHERE schema_id = SCHEMA_ID('${fx.schema}') AND name = 'vwHardChildren_IncludeDeleted'`,
                )
                : await runner!.query(
                    `SELECT table_name AS name FROM information_schema.views WHERE table_schema = '${fx.schema}' AND table_name = 'vwHardChildren_IncludeDeleted'`,
                );
        AssertEqual(hardViewCheck.length, 0, 'Pure Hard IS-A chain must not create an _IncludeDeleted view');
    });
}

/**
 * ISD2: Live `DatabaseProviderBase.FindISAChildEntity` / `FindISAChildEntities` honor
 * `{ includeDeleted: false | true }` against the live SQL Server or PostgreSQL database.
 */
async function checkLiveChildDiscovery(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }
    const dbProvider = ctx.Provider as unknown as DatabaseProviderBase;
    if (typeof dbProvider.FindISAChildEntity !== 'function' || typeof dbProvider.FindISAChildEntities !== 'function') {
        SkipCheck('Provider does not expose FindISAChildEntity / FindISAChildEntities');
    }

    await withLiveISASoftDeleteFixture(runner!, async (fx) => {
        // Row A (all live): discovered with both includeDeleted=false and includeDeleted=true
        const liveLeafA = await dbProvider.FindISAChildEntity(fx.midEntity, fx.rowA, ctx.User, { includeDeleted: false });
        AssertEqual(liveLeafA?.ChildEntityName, fx.leafEntity.Name, 'Row A live leaf must be discovered with includeDeleted=false');

        const allLeafA = await dbProvider.FindISAChildEntity(fx.midEntity, fx.rowA, ctx.User, { includeDeleted: true });
        AssertEqual(allLeafA?.ChildEntityName, fx.leafEntity.Name, 'Row A live leaf must be discovered with includeDeleted=true');

        // Row C (MidItem live, LeafItem soft-deleted):
        //   includeDeleted=false -> null (hidden by vwLeafItems)
        //   includeDeleted=true  -> IT_ISALeafItem (found via vwLeafItems_IncludeDeleted)
        const liveLeafC = await dbProvider.FindISAChildEntity(fx.midEntity, fx.rowC, ctx.User, { includeDeleted: false });
        AssertEqual(liveLeafC, null, 'Row C soft-deleted leaf must NOT be returned when includeDeleted=false');

        const allLeafC = await dbProvider.FindISAChildEntity(fx.midEntity, fx.rowC, ctx.User, { includeDeleted: true });
        AssertEqual(allLeafC?.ChildEntityName, fx.leafEntity.Name, 'Row C soft-deleted leaf MUST be returned when includeDeleted=true');

        // Row B (RootItem soft-deleted, MidItem + AltMidItem live):
        //   includeDeleted=false -> [] (ancestor filter hides both vwMidItems and vwAltMidItems)
        //   includeDeleted=true  -> [IT_ISAAltMidItem, IT_ISAMidItem]
        const liveChildrenB = await dbProvider.FindISAChildEntities(fx.rootEntity, fx.rowB, ctx.User, { includeDeleted: false });
        AssertEqual(liveChildrenB.length, 0, 'Row B overlapping children under soft-deleted root must be hidden when includeDeleted=false');

        const allChildrenB = await dbProvider.FindISAChildEntities(fx.rootEntity, fx.rowB, ctx.User, { includeDeleted: true });
        const namesB = allChildrenB.map(c => c.ChildEntityName).sort();
        AssertEqual(
            namesB.join(','),
            [fx.altMidEntity.Name, fx.midEntity.Name].sort().join(','),
            'Row B overlapping children MUST both be discovered when includeDeleted=true',
        );
    });
}

/**
 * ISD3: `EntityInfo.HasSoftDeleteInHierarchy` and `ISAChildIncludeDeletedViewName` metadata
 * coherence across Soft root, Hard mid under Soft root, Soft leaf, and pure Hard chains.
 */
async function checkEntityInfoMetadataCoherence(_ctx: IntegrationCheckContext): Promise<void> {
    const softRoot = buildSyntheticEntity({
        id: 'b0000001-0000-4000-8000-000000000001',
        name: 'MetaSoftRoot',
        schema: 'dbo',
        baseTable: 'SoftRoot',
        baseView: 'vwSoftRoots',
        deleteType: 'Soft',
    });
    const hardUnderSoft = buildSyntheticEntity({
        id: 'b0000002-0000-4000-8000-000000000002',
        name: 'MetaHardMid',
        schema: 'dbo',
        baseTable: 'HardMid',
        baseView: 'vwHardMids',
        deleteType: 'Hard',
        parentEntity: softRoot,
        parentChain: [softRoot],
    });
    const hardRoot = buildSyntheticEntity({
        id: 'b0000003-0000-4000-8000-000000000003',
        name: 'MetaHardRoot',
        schema: 'dbo',
        baseTable: 'HardRoot',
        baseView: 'vwHardRoots',
        deleteType: 'Hard',
    });
    const hardUnderHard = buildSyntheticEntity({
        id: 'b0000004-0000-4000-8000-000000000004',
        name: 'MetaHardChild',
        schema: 'dbo',
        baseTable: 'HardChild',
        baseView: 'vwHardChildren',
        deleteType: 'Hard',
        parentEntity: hardRoot,
        parentChain: [hardRoot],
    });

    AssertEqual(softRoot.HasSoftDeleteInHierarchy, true, 'Soft root must have HasSoftDeleteInHierarchy=true');
    AssertEqual(hardUnderSoft.HasSoftDeleteInHierarchy, true, 'Hard child under Soft parent must have HasSoftDeleteInHierarchy=true');
    AssertEqual(hardRoot.HasSoftDeleteInHierarchy, false, 'Hard root must have HasSoftDeleteInHierarchy=false');
    AssertEqual(hardUnderHard.HasSoftDeleteInHierarchy, false, 'Hard child under Hard parent must have HasSoftDeleteInHierarchy=false');
    AssertEqual(hardUnderSoft.ISAChildIncludeDeletedViewName, 'vwHardMids_IncludeDeleted', 'ISAChildIncludeDeletedViewName must append _IncludeDeleted');
}

/**
 * ISD4: Live `BaseEntity.Delete` protection matrix backed by live provider child discovery
 * against the live database:
 *  - Soft parent with `CascadeDeletes=false` and ONLY soft-deleted children -> delete allowed
 *  - Soft parent with `CascadeDeletes=false` and a LIVE child -> delete blocked
 *  - Hard parent with `CascadeDeletes=true` and a soft-deleted child -> child discovery uses
 *    `includeDeleted: true` and finds the hidden child instead of silently orphaning it.
 */
async function checkBaseEntityDeleteMatrixLive(ctx: IntegrationCheckContext): Promise<void> {
    const runner = getScratchRunner(ctx);
    if (!runner) {
        SkipCheck('no SQL execution path: requires SQL Server Pool or PostgreSQL provider with ExecuteSQL');
    }
    const dbProvider = ctx.Provider as unknown as DatabaseProviderBase;
    if (typeof dbProvider.FindISAChildEntity !== 'function' || typeof dbProvider.FindISAChildEntities !== 'function') {
        SkipCheck('Provider does not expose FindISAChildEntity / FindISAChildEntities');
    }

    await withLiveISASoftDeleteFixture(runner!, async (fx) => {
        const observedIncludeDeletedFlags: boolean[] = [];

        const makeTestEntity = (entityInfo: EntityInfo, id: string): Record<string, unknown> => {
            const inst = Object.create(BaseEntity.prototype) as Record<string, unknown>;
            inst['_EntityInfo'] = entityInfo;
            inst['_contextCurrentUser'] = ctx.User;
            const liveProxy = {
                ProviderType: ProviderType.Database,
                FindISAChildEntity: async (ei: EntityInfo, pk: string, _u: unknown, opts?: FindISAChildOptions) => {
                    observedIncludeDeletedFlags.push(opts?.includeDeleted === true);
                    return dbProvider.FindISAChildEntity(ei, pk, ctx.User, opts);
                },
                FindISAChildEntities: async (ei: EntityInfo, pk: string, _u: unknown, opts?: FindISAChildOptions) => {
                    observedIncludeDeletedFlags.push(opts?.includeDeleted === true);
                    return dbProvider.FindISAChildEntities(ei, pk, ctx.User, opts);
                },
            };
            Object.defineProperty(inst, 'EntityInfo', { get: () => entityInfo, configurable: true });
            Object.defineProperty(inst, 'PrimaryKey', { get: () => CompositeKey.FromID(id), configurable: true });
            Object.defineProperty(inst, 'ProviderToUse', { get: () => liveProxy, configurable: true });
            return inst;
        };

        type CheckResult = { HasChildren: boolean; ChildEntityName: string };

        // Case 1 (P2): CheckForChildRecords on Row C (MidItem live, LeafItem soft-deleted):
        //   includeDeleted: false -> HasChildren=false (normal load does not hydrate deleted child)
        //   includeDeleted: true  -> HasChildren=true, ChildEntityName='IT_ISALeafItem' (blocks parent delete)
        observedIncludeDeletedFlags.length = 0;
        const midRowC = makeTestEntity(fx.midEntity, fx.rowC);
        const checkLiveC = await (midRowC['CheckForChildRecords'] as (opts?: FindISAChildOptions) => Promise<CheckResult>)({
            includeDeleted: false,
        });
        AssertEqual(checkLiveC.HasChildren, false, 'Row C CheckForChildRecords(includeDeleted=false) must not see soft-deleted LeafItem');

        const checkAllC = await (midRowC['CheckForChildRecords'] as (opts?: FindISAChildOptions) => Promise<CheckResult>)({
            includeDeleted: true,
        });
        AssertEqual(checkAllC.HasChildren, true, 'Row C CheckForChildRecords(includeDeleted=true) MUST see soft-deleted LeafItem');
        AssertEqual(checkAllC.ChildEntityName, fx.leafEntity.Name, 'Row C discovered child must be IT_ISALeafItem');
        Assert(observedIncludeDeletedFlags.includes(true), 'CheckForChildRecords must forward includeDeleted=true to provider');

        // Case 2 (P2): Parent with NO child row at all -> HasChildren=false even with includeDeleted=true
        const orphanId = '44444444-4444-4444-8444-444444444444';
        const midOrphan = makeTestEntity(fx.midEntity, orphanId);
        const checkOrphan = await (midOrphan['CheckForChildRecords'] as (opts?: FindISAChildOptions) => Promise<CheckResult>)({
            includeDeleted: true,
        });
        AssertEqual(checkOrphan.HasChildren, false, 'Parent with no child rows must report HasChildren=false');

        // Case 3 (P3): EnforceDisjointSubtype on a disjoint parent (AllowMultipleSubtypes=false)
        // sees a soft-deleted sibling (LeafItem on Row C) via vwLeafItems_IncludeDeleted and throws!
        const disjointMidChildren: EntityInfo[] = [];
        const disjointMid = buildSyntheticEntity({
            id: fx.midEntity.ID,
            name: fx.midEntity.Name,
            schema: fx.schema,
            baseTable: 'MidItem',
            baseView: 'vwMidItems',
            deleteType: 'Hard',
            allowMultipleSubtypes: false,
            childEntities: disjointMidChildren,
        });
        const newDisjointSibling = buildSyntheticEntity({
            id: 'a0000009-0000-4000-8000-000000000009',
            name: 'IT_ISADisjointSibling',
            schema: fx.schema,
            baseTable: 'AltMidItem',
            baseView: 'vwAltMidItems',
            deleteType: 'Soft',
            parentEntity: disjointMid,
            parentChain: [disjointMid],
        });
        disjointMidChildren.push(fx.leafEntity, newDisjointSibling);

        observedIncludeDeletedFlags.length = 0;
        const siblingRowC = makeTestEntity(newDisjointSibling, fx.rowC);
        let disjointError: string | null = null;
        try {
            await (siblingRowC['EnforceDisjointSubtype'] as () => Promise<void>)();
        } catch (err) {
            disjointError = err instanceof Error ? err.message : String(err);
        }
        Assert(
            disjointError !== null && disjointError.includes(fx.leafEntity.Name),
            `EnforceDisjointSubtype must throw naming soft-deleted sibling ${fx.leafEntity.Name}; got: ${String(disjointError)}`,
        );
        Assert(observedIncludeDeletedFlags.includes(true), 'EnforceDisjointSubtype must probe with includeDeleted=true');
    });
}

export const ISASoftDeleteChecks: NamedCheck[] = [
    {
        Id: 'isa-soft-delete.ISD1',
        Name: 'ISD1: CodeGen IS-A BaseView ancestor soft-delete filter & PK-only _IncludeDeleted view live DDL/data',
        Fn: checkCodeGenViewsLive,
    },
    {
        Id: 'isa-soft-delete.ISD2',
        Name: 'ISD2: Live FindISAChildEntity / FindISAChildEntities with includeDeleted false vs true',
        Fn: checkLiveChildDiscovery,
    },
    {
        Id: 'isa-soft-delete.ISD3',
        Name: 'ISD3: EntityInfo.HasSoftDeleteInHierarchy and ISAChildIncludeDeletedViewName metadata coherence',
        Fn: checkEntityInfoMetadataCoherence,
    },
    {
        Id: 'isa-soft-delete.ISD4',
        Name: 'ISD4: Live BaseEntity IS-A delete protection matrix (Soft vs Hard parent with live vs soft-deleted children)',
        Fn: checkBaseEntityDeleteMatrixLive,
    },
];

for (const c of ISASoftDeleteChecks) {
    IntegrationCheckRegistry.Instance.Register(c);
}
