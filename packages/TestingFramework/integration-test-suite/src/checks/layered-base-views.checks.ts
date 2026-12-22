/**
 * layered-base-views.checks.ts — the 'layered-base-views' bundle (LBV1–LBV8).
 *
 * Proves the LAYERED base view arrangement against a live database, rather than against a
 * hand-built `EntityInfo`. When `Entity.GeneratedBaseViewName` is set, CodeGen writes its full
 * generated view under THAT name and the application owns `BaseView`, wrapping it as
 * `SELECT g.*, <extras> FROM <inner> g`.
 *
 * WHY THIS BUNDLE EXISTS. The unit tests assert what CodeGen *emits*; they cannot assert what
 * actually ends up in a database after migrate + codegen. The two failure modes that matter are
 * both invisible to emission-level tests:
 *
 *   · CodeGen overwriting the application's hand-written outer view — destroying SQL nobody
 *     re-reads until it is far too late.
 *   · The outer view failing to inherit a column the inner view generates, which is the exact
 *     silent staleness layering exists to eliminate: the column is ABSENT, not wrong, so nothing
 *     errors and no other test notices.
 *
 * ── TRANSPORT: SERVER (documented exception) ────────────────────────────────────────────────
 * Takes the same documented exception as `metadata-consistency`: `sys.objects` / `sys.columns` /
 * `sys.sql_modules` have no client surface, and "which physical columns does this view expose"
 * cannot be asked over the wire. LBV6 deliberately goes back through `RunView` so at least one
 * check proves the inherited column is reachable by ordinary client-facing data access, not just
 * present in the catalog.
 *
 * ── PLATFORM ────────────────────────────────────────────────────────────────────────────────
 * Catalog inspection (LBV2–LBV5) runs on BOTH platforms: `sys.columns` / `sys.sql_modules` via
 * `ctx.Pool` on SQL Server, `pg_catalog` via the provider's `ExecuteSQL` on PostgreSQL. They skip
 * only when neither seam is reachable. LBV1 and LBV6 are metadata + `RunView` and run everywhere.
 *
 * These checks previously skipped on PostgreSQL — and a skipped check still scores 1.0 and counts
 * as passed, so the bundle reported 6/6 / 100% while only two of six ran. LBV5 was among the
 * silent ones, which is the one that matters most here: PostgreSQL freezes `g.*` at CREATE VIEW,
 * so an outer view silently failing to inherit a new inner column is a PG-only failure mode.
 *
 * ── CHECKS ──────────────────────────────────────────────────────────────────────────────────
 *   LBV1 layering metadata is coherent (BaseViewGenerated=0, names differ, EntityInfo agrees)
 *   LBV2 both views physically exist, as distinct objects
 *   LBV3 the outer view actually selects FROM the inner one — i.e. it is a wrapper
 *   LBV4 CodeGen did not overwrite the outer view (it carries no generated banner)
 *   LBV5 every inner-view column is inherited by the outer view
 *   LBV6 a CodeGen-generated column that is NOT a base-table column reaches the public surface,
 *        is registered as a virtual EntityField, and is queryable through RunView
 *   LBV7 (PostgreSQL only) spRebindLayeredOuterView handles a quoted mixed-case inner view with a
 *        non-g alias, preserves reloptions on the normal path, and on 42P16 CASCADE restores a
 *        two-level dependent view chain, a dependent function, and non-PUBLIC grants without
 *        leaking PUBLIC EXECUTE
 *   LBV8 (PostgreSQL only) every registered layered outer view (Entity.BaseView over
 *        GeneratedBaseViewName) and registered alternate outer view (EntityAlternateBaseView)
 *        carries every reloption (e.g. security_invoker, security_barrier) its inner view carries
 */
import type { EntityInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { Assert, AssertEqual, SkipCheck } from '@memberjunction/testing-integration';
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import { NamedCheck, IntegrationCheckContext } from '@memberjunction/testing-integration';
import { HasFullCatalogVisibility } from './catalog-visibility';

/** Every entity in live metadata that declares a layered base view. */
function layeredEntities(ctx: IntegrationCheckContext): EntityInfo[] {
    return ctx.Provider.Entities.filter(e => e.HasLayeredBaseView);
}

/**
 * The layered entities, asserting the set is non-empty.
 *
 * Anti-vacuity matters more than usual here: every check iterates this set, so an empty one would
 * make the whole bundle pass while proving nothing. MJ core ships layered entities as of v6.1, so
 * an empty set is a real failure on any platform.
 */
function requireLayered(ctx: IntegrationCheckContext): EntityInfo[] {
    const entities = layeredEntities(ctx);
    Assert(entities.length > 0,
        'no entities declare GeneratedBaseViewName — MJ core ships layered entities as of v6.1, so an empty set means metadata did not load or the layering metadata was lost');
    return entities;
}

/**
 * Structural view of the run provider's raw-SQL seam.
 *
 * `IMetadataProvider` does not declare either member — both concrete database providers do
 * (`ExecuteSQL` is the shared seam `UserCache` already relies on to serve SQL Server and
 * PostgreSQL from one code path). Declared narrowly here rather than widening the interface,
 * and rather than reaching for `any`.
 */
interface CatalogQueryProvider {
    PlatformKey?: string;
    ConfigData?: { MJCoreSchemaName?: string };
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

/** Which catalog dialect this run can interrogate, and how to reach it. */
type CatalogAccess =
    | { kind: 'sqlserver' }
    | { kind: 'postgresql'; coreSchema: string; run: <T>(query: string) => Promise<T[]> };

/**
 * How this run reaches the physical catalog, or null when it cannot.
 *
 * SQL Server keeps its original `ctx.Pool` + `sys.*` path untouched. PostgreSQL goes through the
 * provider's `ExecuteSQL` against `pg_catalog`, so LBV2-LBV5 assert on PG rather than skipping.
 *
 * That they skipped was not a cosmetic gap: a skipped check still scored 1.0 and counted as
 * passed, so IT69 reported 6/6 / 100% on PostgreSQL while only LBV1 and LBV6 ran - including
 * LBV5, which is precisely the silent-staleness failure PostgreSQL has and SQL Server does not.
 */
function catalogAccess(ctx: IntegrationCheckContext): CatalogAccess | null {
    if (ctx.Pool) {
        return { kind: 'sqlserver' };
    }
    const provider = ctx.Provider as unknown as CatalogQueryProvider;
    if (provider?.PlatformKey === 'postgresql' && typeof provider.ExecuteSQL === 'function') {
        const execute = provider.ExecuteSQL.bind(provider);
        const rawCore = provider.ConfigData?.MJCoreSchemaName || '__mj';
        const coreSchema = rawCore.replace(/[^A-Za-z0-9_]/g, '') || '__mj';
        return { kind: 'postgresql', coreSchema, run: execute };
    }
    return null;
}

/**
 * The layered entities; skips the running check when this run genuinely cannot reach any catalog.
 *
 * The skip reason names the provider so a skipped result is never mistaken for a real one.
 */
async function catalogOrSkip(ctx: IntegrationCheckContext): Promise<EntityInfo[]> {
    if (!catalogAccess(ctx)) {
        const providerName = ctx.Provider?.constructor?.name ?? 'unknown';
        SkipCheck(`no catalog access on this run path (provider '${providerName}'): needs an mssql pool or a PostgreSQL provider with ExecuteSQL`);
    }
    if (ctx.Pool && !(await HasFullCatalogVisibility(ctx.Pool))) {
        SkipCheck('the login lacks VIEW DEFINITION; sys.sql_modules definitions are hidden from least-privilege logins (needs a db_owner/sa connection)');
    }
    return requireLayered(ctx);
}

/** Single-quote escape for an identifier interpolated into a catalog query as a literal. */
function sqlLiteral(value: string): string {
    return value.replace(/'/g, "''");
}

/** Physical column names for a view, lowercased. Empty set when the object does not exist. */
async function viewColumns(ctx: IntegrationCheckContext, schema: string, view: string): Promise<Set<string>> {
    const access = catalogAccess(ctx);
    if (access?.kind === 'postgresql') {
        const rows = await access.run<{ name: string }>(
            `SELECT a.attname AS "name"
               FROM pg_attribute a
               JOIN pg_class c ON c.oid = a.attrelid
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = '${sqlLiteral(schema)}'
                AND c.relname = '${sqlLiteral(view)}'
                AND a.attnum > 0
                AND NOT a.attisdropped`
        );
        return new Set(rows.map(r => String(r.name).toLowerCase()));
    }
    const result = await ctx.Pool!.request().query(
        `SELECT c.name FROM sys.columns c
         WHERE c.object_id = OBJECT_ID('[${schema}].[${view}]')`
    );
    return new Set(result.recordset.map((r: { name: string }) => r.name.toLowerCase()));
}

/**
 * The SQL text of a view, or null when it does not exist.
 *
 * PostgreSQL uses `pg_get_viewdef`, not `information_schema.views`: the latter is portable but
 * SQL Server truncates `VIEW_DEFINITION` at 4000 characters, and the FROM clause LBV3 looks for
 * sits at the end of the definition - exactly what truncation would drop.
 */
async function viewDefinition(ctx: IntegrationCheckContext, schema: string, view: string): Promise<string | null> {
    const access = catalogAccess(ctx);
    if (access?.kind === 'postgresql') {
        const rows = await access.run<{ definition: string | null }>(
            `SELECT pg_get_viewdef(to_regclass('"${schema.replace(/"/g, '""')}"."${view.replace(/"/g, '""')}"'), true) AS "definition"`
        );
        const definition = rows.length > 0 ? rows[0].definition : null;
        return definition ? String(definition) : null;
    }
    const result = await ctx.Pool!.request().query(
        `SELECT m.definition FROM sys.sql_modules m
         WHERE m.object_id = OBJECT_ID('[${schema}].[${view}]')`
    );
    return result.recordset.length > 0 ? (result.recordset[0].definition as string) : null;
}

export const LayeredBaseViewChecks: NamedCheck[] = [
    {
        Id: 'layered-base-views.LBV1',
        Name: 'LBV1: layering metadata is coherent — BaseViewGenerated=0, distinct names, EntityInfo agrees',
        Fn: async (ctx): Promise<void> => {
            const entities = requireLayered(ctx);

            for (const e of entities) {
                // BaseViewGenerated=1 with an inner name is refused by a CHECK constraint, because
                // generation gates on `BaseViewGenerated || HasLayeredBaseView` while the outer
                // view's refresh and GRANTs gate on `!BaseViewGenerated` — the two would disagree
                // and leave the public surface ungranted and unrefreshed.
                AssertEqual(e.BaseViewGenerated, false,
                    `${e.Name}: BaseViewGenerated must be 0 when GeneratedBaseViewName is set`);
                Assert(!!e.BaseView && e.BaseView.trim().length > 0,
                    `${e.Name}: BaseView must be set — layering needs a public view to layer onto`);
                Assert(e.GeneratedViewName.toLowerCase() !== e.BaseView.toLowerCase(),
                    `${e.Name}: inner and outer view names must differ — a view cannot select from itself`);
                // GeneratedViewName is the single resolution of "which view does CodeGen write";
                // if it ever disagreed with the raw column the view would land somewhere nothing reads.
                AssertEqual(e.GeneratedViewName, e.GeneratedBaseViewName!.trim(),
                    `${e.Name}: GeneratedViewName must resolve to the declared inner view name`);
            }
            console.log(`      → ${entities.length} layered entit${entities.length === 1 ? 'y' : 'ies'}: ${entities.map(e => e.Name).join(', ')}`);
        }
    },
    {
        Id: 'layered-base-views.LBV2',
        Name: 'LBV2: both the inner and outer views physically exist as distinct objects',
        Fn: async (ctx): Promise<void> => {
            const entities = await catalogOrSkip(ctx);

            for (const e of entities) {
                const inner = await viewColumns(ctx, e.SchemaName, e.GeneratedViewName);
                const outer = await viewColumns(ctx, e.SchemaName, e.BaseView);
                Assert(inner.size > 0,
                    `${e.Name}: inner view [${e.SchemaName}].[${e.GeneratedViewName}] does not exist — CodeGen never wrote it, or its DDL never reached this environment`);
                Assert(outer.size > 0,
                    `${e.Name}: outer view [${e.SchemaName}].[${e.BaseView}] does not exist — the application-owned wrapper was never created`);
            }
            console.log(`      → inner + outer views present for all ${entities.length} layered entities`);
        }
    },
    {
        Id: 'layered-base-views.LBV3',
        Name: 'LBV3: the outer view selects FROM the inner view — it is genuinely a wrapper',
        Fn: async (ctx): Promise<void> => {
            const entities = await catalogOrSkip(ctx);

            for (const e of entities) {
                const def = await viewDefinition(ctx, e.SchemaName, e.BaseView);
                Assert(def !== null, `${e.Name}: no definition for [${e.SchemaName}].[${e.BaseView}]`);
                Assert(def!.toLowerCase().includes(e.GeneratedViewName.toLowerCase()),
                    `${e.Name}: outer view does not reference ${e.GeneratedViewName} — it is not wrapping the generated view, so nothing underneath it regenerates`);
            }
            console.log(`      → every outer view references its inner view`);
        }
    },
    {
        Id: 'layered-base-views.LBV4',
        Name: 'LBV4: CodeGen has not overwritten the application-owned outer view',
        Fn: async (ctx): Promise<void> => {
            const entities = await catalogOrSkip(ctx);

            for (const e of entities) {
                const outer = await viewDefinition(ctx, e.SchemaName, e.BaseView);
                const inner = await viewDefinition(ctx, e.SchemaName, e.GeneratedViewName);
                Assert(outer !== null && inner !== null, `${e.Name}: both view definitions must exist`);
                // The generated view selects from the BASE TABLE. If the outer view did too, CodeGen
                // has replaced the wrapper with a generated view under the public name — hand-written
                // SQL destroyed, and nothing would error until somebody looked.
                const outerSelectsBaseTable = new RegExp(`\\[${e.BaseTable}\\]|"${e.BaseTable}"|\\b${e.BaseTable}\\b\\s+AS\\b`, 'i').test(outer!);
                Assert(!outerSelectsBaseTable || outer!.toLowerCase().includes(e.GeneratedViewName.toLowerCase()),
                    `${e.Name}: outer view [${e.BaseView}] reads the base table directly and does not reference the inner view — it looks like CodeGen overwrote the application's wrapper`);
                Assert(inner!.toLowerCase().includes(e.BaseTable.toLowerCase()),
                    `${e.Name}: inner view should select from the base table ${e.BaseTable}`);
            }
            console.log(`      → no outer view shows signs of being overwritten by CodeGen`);
        }
    },
    {
        Id: 'layered-base-views.LBV5',
        Name: 'LBV5: every inner-view column is inherited by the outer view',
        Fn: async (ctx): Promise<void> => {
            const entities = await catalogOrSkip(ctx);

            for (const e of entities) {
                const inner = await viewColumns(ctx, e.SchemaName, e.GeneratedViewName);
                const outer = await viewColumns(ctx, e.SchemaName, e.BaseView);
                const missing = [...inner].filter(c => !outer.has(c));
                AssertEqual(missing.length, 0,
                    `${e.Name}: ${missing.length} column(s) generated by the inner view never reach BaseView (${missing.slice(0, 5).join(', ')}) — the wrapper is not doing SELECT g.*, so newly generated columns silently disappear`);
            }
            console.log(`      → every inner-view column reaches the public surface`);
        }
    },
    {
        Id: 'layered-base-views.LBV6',
        Name: 'LBV6: a CodeGen-generated column reaches the public surface and is queryable via RunView',
        Fn: async (ctx): Promise<void> => {
            const entities = requireLayered(ctx);

            // The whole promise of layering, stated as an assertion: a related-entity DISPLAY field
            // — a column only CodeGen produces, from a join the custom layer never wrote — is
            // visible through the application's wrapper and usable like any other field. On a fully
            // custom view, adding one meant hand-editing SQL, and when nobody did, the column was
            // simply absent forever.
            //
            // Derived from METADATA rather than sys.columns, deliberately: this is the check that
            // matters most, so it must not be the one that silently skips when a run path provides
            // no mssql pool. The identification follows CodeGen's own convention — foreign key
            // `XxxID` yields a virtual display field `Xxx`.
            let proven = 0;
            for (const e of entities) {
                const displayFields = e.Fields
                    .filter(f => f.RelatedEntityID && f.Name.length > 2 && f.Name.toUpperCase().endsWith('ID'))
                    .map(f => f.Name.slice(0, -2))
                    .filter(base => e.Fields.some(v => v.Name.toLowerCase() === base.toLowerCase() && v.IsVirtual));

                if (displayFields.length === 0) {
                    continue; // no FK-derived display field on this entity — nothing to prove here
                }

                for (const col of displayFields) {
                    const field = e.Fields.find(f => f.Name.toLowerCase() === col.toLowerCase())!;
                    Assert(field.IsVirtual,
                        `${e.Name}: '${col}' should be a virtual field — it comes from a join, not the base table`);
                }

                // Reachable by ordinary client-facing data access, not merely present in metadata.
                // RunView selects THROUGH BaseView, so success proves the generated column actually
                // survived the wrapper. Asserted on Success rather than on rows, since a freshly
                // installed database legitimately has none.
                const rv = new RunView();
                const result = await rv.RunView({
                    EntityName: e.Name,
                    Fields: ['ID', ...displayFields],
                    MaxRows: 1,
                    ResultType: 'simple',
                }, ctx.User);
                Assert(result.Success,
                    `${e.Name}: RunView failed selecting generated display column(s) ${displayFields.join(', ')} through BaseView — ${result.ErrorMessage}`);
                proven++;
                console.log(`      → ${e.Name}: inherits generated display column(s) ${displayFields.join(', ')}; RunView selects them through BaseView`);
            }

            Assert(proven > 0,
                'no layered entity exposes a CodeGen-generated related-entity display field — the arrangement is in place but nothing proves it delivers a column the custom layer did not write itself');
        }
    },
    {
        Id: 'layered-base-views.LBV7',
        Name: 'LBV7: PostgreSQL spRebindLayeredOuterView preserves quoted non-g alias, reloptions, transitive views, functions, and grants across 42P16',
        Fn: async (ctx): Promise<void> => {
            const access = catalogAccess(ctx);
            if (!access || access.kind !== 'postgresql') {
                SkipCheck('spRebindLayeredOuterView is PostgreSQL-only; SQL Server refreshes layered views via sp_refreshview.');
            }
            const privRows = await access!.run<{ can_create: boolean }>(
                `SELECT pg_catalog.has_database_privilege(current_database(), 'CREATE') AS can_create`
            );
            Assert(!!privRows[0]?.can_create,
                'PostgreSQL database login lacks CREATE privilege required to run the isolated LBV7 schema test.');
            const roleRows = await access!.run<{ rolname: string }>(
                `SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('cdp_Developer', 'cdp_UI', 'cdp_Integration') ORDER BY rolname`
            );
            Assert(roleRows.length >= 1,
                'No cdp_Developer / cdp_UI / cdp_Integration role present to verify non-PUBLIC grant preservation.');
            const grantRole = roleRows[0]!.rolname;
            const revokedRole = roleRows.length >= 2 ? roleRows[1]!.rolname : null;

            const testSchema = `lbv7_rebind_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
            const qCore = `"${access.coreSchema}"`;
            const qSchema = `"${testSchema}"`;
            const qRole = `"${grantRole.replace(/"/g, '""')}"`;
            const qRevokedRole = revokedRole ? `"${revokedRole.replace(/"/g, '""')}"` : null;

            try {
                await access!.run(`
                    CREATE SCHEMA ${qSchema};
                    CREATE TABLE ${qSchema}."LbvItem" ("ID" uuid PRIMARY KEY, "Name" text NOT NULL);
                    INSERT INTO ${qSchema}."LbvItem" VALUES ('11111111-1111-1111-1111-111111111111', 'Alice');

                    CREATE VIEW ${qSchema}."vwLbvItemGenerated" AS
                        SELECT i."ID", i."Name" FROM ${qSchema}."LbvItem" i;

                    -- Mixed-case quoted inner view name with a non-'g' alias ('f') and multiline clause
                    CREATE VIEW ${qSchema}."vwLbvItem" WITH (security_invoker = true, security_barrier = true) AS
                        SELECT f.*, upper(f."Name") AS "UpperName"
                        FROM ${qSchema}."vwLbvItemGenerated" AS f
                        WHERE f."Name" IS NOT NULL;

                    -- Default-ACL (proacl IS NULL) routine created BEFORE default privileges are enabled,
                    -- so it starts with implicit PUBLIC EXECUTE and no revokedRole grant.
                    CREATE FUNCTION ${qSchema}."fnLbvDefaultAcl"(p_id uuid)
                    RETURNS SETOF ${qSchema}."vwLbvItem"
                    LANGUAGE sql AS $fn_def$
                        SELECT * FROM ${qSchema}."vwLbvItem" WHERE "ID" = p_id;
                    $fn_def$;

                    ${qRevokedRole ? `
                    -- Lowercase tables/functions so PostgreSQLDataProvider auto-quoting keeps them as keywords.
                    ALTER DEFAULT PRIVILEGES IN SCHEMA ${qSchema} GRANT SELECT ON tables TO ${qRevokedRole};
                    ALTER DEFAULT PRIVILEGES IN SCHEMA ${qSchema} GRANT EXECUTE ON functions TO ${qRevokedRole};
                    ` : ''}
                    ${qRevokedRole ? `REVOKE ALL ON TABLE ${qSchema}."vwLbvItem" FROM ${qRevokedRole};` : ''}
                    GRANT SELECT ON ${qSchema}."vwLbvItem" TO ${qRole};

                    CREATE VIEW ${qSchema}."vwLbvDepth1" WITH (security_invoker = true) AS
                        SELECT o."ID", o."UpperName" FROM ${qSchema}."vwLbvItem" o;
                    ${qRevokedRole ? `REVOKE ALL ON TABLE ${qSchema}."vwLbvDepth1" FROM ${qRevokedRole};` : ''}
                    GRANT SELECT ON ${qSchema}."vwLbvDepth1" TO ${qRole};

                    CREATE VIEW ${qSchema}."vwLbvDepth2" AS
                        SELECT d1."ID", d1."UpperName" FROM ${qSchema}."vwLbvDepth1" d1;
                    ${qRevokedRole ? `REVOKE ALL ON TABLE ${qSchema}."vwLbvDepth2" FROM ${qRevokedRole};` : ''}
                    GRANT SELECT ON ${qSchema}."vwLbvDepth2" TO ${qRole};

                    CREATE MATERIALIZED VIEW ${qSchema}."mvLbvUnpop" AS
                        SELECT o."ID", o."UpperName" FROM ${qSchema}."vwLbvItem" o WITH NO DATA;
                    ${qRevokedRole ? `REVOKE ALL ON TABLE ${qSchema}."mvLbvUnpop" FROM ${qRevokedRole};` : ''}
                    GRANT SELECT ON ${qSchema}."mvLbvUnpop" TO ${qRole};

                    CREATE FUNCTION ${qSchema}."fnLbvDepth2"(p_id uuid)
                    RETURNS SETOF ${qSchema}."vwLbvDepth2"
                    LANGUAGE plpgsql AS $fn_lbv$
                    BEGIN
                        RETURN QUERY SELECT * FROM ${qSchema}."vwLbvDepth2" WHERE "ID" = p_id;
                    END;
                    $fn_lbv$;
                    REVOKE ALL ON FUNCTION ${qSchema}."fnLbvDepth2"(uuid) FROM public;
                    ${qRevokedRole ? `REVOKE ALL ON FUNCTION ${qSchema}."fnLbvDepth2"(uuid) FROM ${qRevokedRole};` : ''}
                    GRANT EXECUTE ON FUNCTION ${qSchema}."fnLbvDepth2"(uuid) TO ${qRole};

                    -- Rowtype-parameter routine (exercises the pg_type dependency capture branch)
                    CREATE FUNCTION ${qSchema}."fnLbvRowParam"(p_row ${qSchema}."vwLbvItem")
                    RETURNS text
                    LANGUAGE sql AS $fn_row$
                        SELECT p_row."UpperName";
                    $fn_row$;
                    REVOKE ALL ON FUNCTION ${qSchema}."fnLbvRowParam"(${qSchema}."vwLbvItem") FROM public;
                    ${qRevokedRole ? `REVOKE ALL ON FUNCTION ${qSchema}."fnLbvRowParam"(${qSchema}."vwLbvItem") FROM ${qRevokedRole};` : ''}
                    GRANT EXECUTE ON FUNCTION ${qSchema}."fnLbvRowParam"(${qSchema}."vwLbvItem") TO ${qRole};
                `);

                // 1. No-op path: OID unchanged and reloptions preserved
                const beforeNoop = await access!.run<{ oid: string }>(
                    `SELECT c.oid::text AS oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${testSchema}' AND c.relname = 'vwLbvItem'`
                );
                await access!.run(
                    `SELECT ${qCore}."spRebindLayeredOuterView"('${testSchema}', 'vwLbvItem', 'vwLbvItemGenerated')`
                );
                const afterNoop = await access!.run<{ oid: string; opts: string }>(
                    `SELECT c.oid::text AS oid, coalesce(array_to_string(c.reloptions, ','), '') AS opts FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${testSchema}' AND c.relname = 'vwLbvItem'`
                );
                AssertEqual(afterNoop[0]?.oid, beforeNoop[0]?.oid, 'no-op rebind unexpectedly dropped and recreated vwLbvItem');
                Assert(afterNoop[0]?.opts.includes('security_invoker=true') && afterNoop[0]?.opts.includes('security_barrier=true'),
                    `no-op rebind cleared vwLbvItem reloptions: got '${afterNoop[0]?.opts}'`);

                // 2. Force 42P16 by adding a column to the inner view (shifts UpperName from ordinal 3 to 4)
                await access!.run(`
                    ALTER TABLE ${qSchema}."LbvItem" ADD COLUMN "Extra" text;
                    CREATE OR REPLACE VIEW ${qSchema}."vwLbvItemGenerated" AS
                        SELECT i."ID", i."Name", i."Extra" FROM ${qSchema}."LbvItem" i;
                    SELECT ${qCore}."spRebindLayeredOuterView"('${testSchema}', 'vwLbvItem', 'vwLbvItemGenerated');
                `);

                const cols = await access!.run<{ cols: string }>(
                    `SELECT string_agg(a.attname, ',' ORDER BY a.attnum) AS cols FROM pg_catalog.pg_attribute a WHERE a.attrelid = '${qSchema}."vwLbvItem"'::regclass AND a.attnum > 0 AND NOT a.attisdropped`
                );
                AssertEqual(cols[0]?.cols, 'ID,Name,Extra,UpperName',
                    `expected vwLbvItem columns ID,Name,Extra,UpperName after rebind (quoted non-g alias), got '${cols[0]?.cols}'`);

                const checks = await access!.run<{
                    outer_opts: string;
                    d1_opts: string;
                    d2_exists: boolean;
                    mv_exists: boolean;
                    mv_pop: boolean;
                    fn_val: string;
                    row_fn_val: string;
                    outer_role: boolean;
                    d1_role: boolean;
                    d2_role: boolean;
                    mv_role: boolean;
                    fn_role: boolean;
                    fn_public: boolean;
                    row_fn_role: boolean;
                    row_fn_public: boolean;
                    def_fn_public: boolean;
                    revoked_widened: boolean;
                }>(`
                    SELECT
                        coalesce((SELECT array_to_string(reloptions, ',') FROM pg_catalog.pg_class WHERE oid = '${qSchema}."vwLbvItem"'::regclass), '') AS outer_opts,
                        coalesce((SELECT array_to_string(reloptions, ',') FROM pg_catalog.pg_class WHERE oid = '${qSchema}."vwLbvDepth1"'::regclass), '') AS d1_opts,
                        to_regclass('${qSchema}."vwLbvDepth2"') IS NOT NULL AS d2_exists,
                        to_regclass('${qSchema}."mvLbvUnpop"') IS NOT NULL AS mv_exists,
                        coalesce((SELECT relispopulated FROM pg_catalog.pg_class WHERE oid = '${qSchema}."mvLbvUnpop"'::regclass), true) AS mv_pop,
                        (SELECT "UpperName" FROM ${qSchema}."fnLbvDepth2"('11111111-1111-1111-1111-111111111111')) AS fn_val,
                        (SELECT ${qSchema}."fnLbvRowParam"(v) FROM ${qSchema}."vwLbvItem" v LIMIT 1) AS row_fn_val,
                        has_table_privilege('${sqlLiteral(grantRole)}', '${qSchema}."vwLbvItem"', 'SELECT') AS outer_role,
                        has_table_privilege('${sqlLiteral(grantRole)}', '${qSchema}."vwLbvDepth1"', 'SELECT') AS d1_role,
                        has_table_privilege('${sqlLiteral(grantRole)}', '${qSchema}."vwLbvDepth2"', 'SELECT') AS d2_role,
                        has_table_privilege('${sqlLiteral(grantRole)}', '${qSchema}."mvLbvUnpop"', 'SELECT') AS mv_role,
                        has_function_privilege('${sqlLiteral(grantRole)}', '${qSchema}."fnLbvDepth2"(uuid)', 'EXECUTE') AS fn_role,
                        has_function_privilege('public', '${qSchema}."fnLbvDepth2"(uuid)', 'EXECUTE') AS fn_public,
                        has_function_privilege('${sqlLiteral(grantRole)}', '${qSchema}."fnLbvRowParam"(${qSchema}."vwLbvItem")', 'EXECUTE') AS row_fn_role,
                        has_function_privilege('public', '${qSchema}."fnLbvRowParam"(${qSchema}."vwLbvItem")', 'EXECUTE') AS row_fn_public,
                        has_function_privilege('public', '${qSchema}."fnLbvDefaultAcl"(uuid)', 'EXECUTE') AS def_fn_public,
                        ${revokedRole ? `(
                            has_table_privilege('${sqlLiteral(revokedRole)}', '${qSchema}."vwLbvItem"', 'SELECT')
                            OR has_table_privilege('${sqlLiteral(revokedRole)}', '${qSchema}."vwLbvDepth1"', 'SELECT')
                            OR has_table_privilege('${sqlLiteral(revokedRole)}', '${qSchema}."mvLbvUnpop"', 'SELECT')
                            OR has_function_privilege('${sqlLiteral(revokedRole)}', '${qSchema}."fnLbvDepth2"(uuid)', 'EXECUTE')
                            OR has_function_privilege('${sqlLiteral(revokedRole)}', '${qSchema}."fnLbvRowParam"(${qSchema}."vwLbvItem")', 'EXECUTE')
                            OR EXISTS (
                                SELECT 1
                                FROM pg_catalog.pg_proc p
                                JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                                CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) g
                                WHERE n.nspname = '${testSchema}'
                                  AND p.proname = 'fnLbvDefaultAcl'
                                  AND g.grantee = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = '${sqlLiteral(revokedRole)}')
                            )
                        )` : 'false'} AS revoked_widened
                `);
                const r = checks[0];
                Assert(r.outer_opts.includes('security_invoker=true') && r.outer_opts.includes('security_barrier=true'), `outer reloptions lost: '${r.outer_opts}'`);
                Assert(r.d1_opts.includes('security_invoker=true'), `depth-1 reloptions lost: '${r.d1_opts}'`);
                Assert(r.d2_exists, 'depth-2 dependent view vwLbvDepth2 was not restored');
                Assert(r.mv_exists && !r.mv_pop, `unpopulated matview mvLbvUnpop was not restored WITH NO DATA (exists=${r.mv_exists}, pop=${r.mv_pop})`);
                AssertEqual(r.fn_val, 'ALICE', `dependent function fnLbvDepth2 returned unexpected value '${r.fn_val}'`);
                AssertEqual(r.row_fn_val, 'ALICE', `rowtype-parameter function fnLbvRowParam returned unexpected value '${r.row_fn_val}'`);
                Assert(r.outer_role && r.d1_role && r.d2_role && r.mv_role, `SELECT grant to ${grantRole} was not preserved on all views/matviews`);
                Assert(r.fn_role && r.row_fn_role, `EXECUTE grant to ${grantRole} was not preserved on dependent functions`);
                Assert(!r.fn_public && !r.row_fn_public, 'dependent function leaked EXECUTE privilege to PUBLIC after restore');
                Assert(r.def_fn_public, 'default-ACL (proacl IS NULL) routine fnLbvDefaultAcl lost PUBLIC EXECUTE after restore');
                Assert(!r.revoked_widened, `ALTER DEFAULT PRIVILEGES re-widened revoked grants to ${revokedRole} during 42P16 replay`);

                // Prepare another 42P16 shift to test pre-flight and post-replay fail-loud guards
                await access!.run(`
                    ALTER TABLE ${qSchema}."LbvItem" ADD COLUMN "Extra2" text;
                    CREATE OR REPLACE VIEW ${qSchema}."vwLbvItemGenerated" AS
                        SELECT i."ID", i."Name", i."Extra", i."Extra2" FROM ${qSchema}."LbvItem" i;
                `);

                // 3a. Pre-flight pg_depend guard: an index on a captured matview must raise before DROP
                await access!.run(`CREATE INDEX "idxLbvMvUnpop" ON ${qSchema}."mvLbvUnpop" ("ID");`);
                let idxErr = '';
                try {
                    await access!.run(`SELECT ${qCore}."spRebindLayeredOuterView"('${testSchema}', 'vwLbvItem', 'vwLbvItemGenerated')`);
                } catch (err) {
                    idxErr = err instanceof Error ? err.message : String(err);
                }
                Assert(/unsupported dependent object/i.test(idxErr), `expected pre-flight unsupported-dependent error for matview index, got: '${idxErr}'`);
                const idxSurvived = await access!.run<{ ok: boolean }>(`SELECT to_regclass('${qSchema}."idxLbvMvUnpop"') IS NOT NULL AS ok`);
                Assert(!!idxSurvived[0]?.ok, 'matview index idxLbvMvUnpop was dropped instead of rolled back');
                await access!.run(`DROP INDEX ${qSchema}."idxLbvMvUnpop";`);

                // 3b. Pre-flight column-ACL guard: a column-level grant on a dependent view must raise before DROP
                await access!.run(`GRANT SELECT ("ID") ON ${qSchema}."vwLbvDepth1" TO ${qRole};`);
                let colAclErr = '';
                try {
                    await access!.run(`SELECT ${qCore}."spRebindLayeredOuterView"('${testSchema}', 'vwLbvItem', 'vwLbvItemGenerated')`);
                } catch (err) {
                    colAclErr = err instanceof Error ? err.message : String(err);
                }
                Assert(/unsupported dependent object/i.test(colAclErr), `expected pre-flight unsupported-dependent error for column privilege, got: '${colAclErr}'`);
                await access!.run(`REVOKE ALL ("ID") ON ${qSchema}."vwLbvDepth1" FROM ${qRole};`);

                // 3c. Post-replay fail-loud guard: a captured view reading a captured function must raise and roll back cleanly
                await access!.run(`
                    CREATE VIEW ${qSchema}."vwLbvReadsFn" AS
                        SELECT "ID", "UpperName" FROM ${qSchema}."fnLbvDepth2"('11111111-1111-1111-1111-111111111111');
                `);
                let postReplayErr = '';
                try {
                    await access!.run(
                        `SELECT ${qCore}."spRebindLayeredOuterView"('${testSchema}', 'vwLbvItem', 'vwLbvItemGenerated')`
                    );
                } catch (err) {
                    postReplayErr = err instanceof Error ? err.message : String(err);
                }
                Assert(/failed to restore dependent object/i.test(postReplayErr), `expected post-replay failure error for vwLbvReadsFn, got: '${postReplayErr}'`);
                const survived = await access!.run<{ exists_fn_view: boolean }>(
                    `SELECT to_regclass('${qSchema}."vwLbvReadsFn"') IS NOT NULL AS exists_fn_view`
                );
                Assert(!!survived[0]?.exists_fn_view, 'dependent view vwLbvReadsFn was dropped instead of rolled back');

                console.log(`      → spRebindLayeredOuterView preserved quoted non-g alias, reloptions, 2-level views, unpopulated matview, rowtype-param & default-ACL fns, exact ACLs under default privs, and pre-flight/post-replay fail-loud rollback`);
            } finally {
                await access!.run(`DROP SCHEMA IF EXISTS ${qSchema} CASCADE`);
            }
        }
    },
    {
        Id: 'layered-base-views.LBV8',
        Name: 'LBV8: PostgreSQL registered layered and alternate views retain inner reloptions and harden views over RLS-protected tables',
        Fn: async (ctx): Promise<void> => {
            const access = catalogAccess(ctx);
            if (!access || access.kind !== 'postgresql') {
                SkipCheck('PostgreSQL view reloptions (security_invoker/security_barrier) do not exist on SQL Server.');
            }
            const qCore = `"${access!.coreSchema}"`;

            const layeredRows = await access!.run<LayeredReloptionSqlRow>(`
                SELECT DISTINCT
                    'layered' AS kind,
                    ov.oid::text AS outer_oid,
                    iv.oid::text AS inner_oid,
                    ns.nspname AS schema_name,
                    ov.relname AS outer_view,
                    iv.relname AS inner_view,
                    coalesce(array_to_string(ov.reloptions, ','), '') AS outer_opts,
                    coalesce(array_to_string(iv.reloptions, ','), '') AS inner_opts
                FROM ${qCore}."Entity" e
                JOIN pg_catalog.pg_namespace ns ON ns.nspname = e."SchemaName"
                JOIN pg_catalog.pg_class ov
                  ON ov.relnamespace = ns.oid
                 AND ov.relname = e."BaseView"
                 AND ov.relkind = 'v'
                JOIN pg_catalog.pg_class iv
                  ON iv.relnamespace = ns.oid
                 AND iv.relname = e."GeneratedBaseViewName"
                 AND iv.relkind = 'v'
                JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ov.oid
                JOIN pg_catalog.pg_depend d
                  ON d.classid = 'pg_catalog.pg_rewrite'::regclass
                 AND d.objid = rw.oid
                 AND d.refclassid = 'pg_catalog.pg_class'::regclass
                 AND d.deptype = 'n'
                 AND d.refobjid = iv.oid
                WHERE e."GeneratedBaseViewName" IS NOT NULL
                  AND btrim(e."GeneratedBaseViewName") <> ''
                  AND lower(e."GeneratedBaseViewName") <> lower(e."BaseView")
                ORDER BY 4, 5, 6
            `);

            Assert(
                layeredRows.length > 0,
                'No registered layered outer/inner view pairs found in pg_catalog — expected at least one core layered entity.'
            );

            const altExists = await access!.run<{ exists: boolean }>(
                `SELECT to_regclass('${qCore}."EntityAlternateBaseView"') IS NOT NULL AS exists`
            );
            const alternateRows: LayeredReloptionSqlRow[] = altExists[0]?.exists
                ? await access!.run<LayeredReloptionSqlRow>(`
                    SELECT DISTINCT
                        'alternate' AS kind,
                        av.oid::text AS outer_oid,
                        iv.oid::text AS inner_oid,
                        av_ns.nspname AS schema_name,
                        av.relname AS outer_view,
                        iv.relname AS inner_view,
                        coalesce(array_to_string(av.reloptions, ','), '') AS outer_opts,
                        coalesce(array_to_string(iv.reloptions, ','), '') AS inner_opts
                    FROM ${qCore}."EntityAlternateBaseView" abv
                    JOIN ${qCore}."Entity" e ON e."ID" = abv."EntityID"
                    LEFT JOIN ${qCore}."EntityAlternateBaseView" pabv ON pabv."ID" = abv."ParentID"
                    JOIN pg_catalog.pg_namespace av_ns ON av_ns.nspname = coalesce(abv."SchemaName", e."SchemaName")
                    JOIN pg_catalog.pg_class av
                      ON av.relnamespace = av_ns.oid
                     AND av.relname = abv."ViewName"
                     AND av.relkind = 'v'
                    JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = av.oid
                    JOIN pg_catalog.pg_depend d
                      ON d.classid = 'pg_catalog.pg_rewrite'::regclass
                     AND d.objid = rw.oid
                     AND d.refclassid = 'pg_catalog.pg_class'::regclass
                     AND d.deptype = 'n'
                     AND d.refobjid <> av.oid
                    JOIN pg_catalog.pg_class iv ON iv.oid = d.refobjid AND iv.relkind = 'v'
                    JOIN pg_catalog.pg_namespace iv_ns ON iv_ns.oid = iv.relnamespace
                    WHERE (iv_ns.nspname = e."SchemaName" AND iv.relname = e."BaseView")
                       OR (
                           e."GeneratedBaseViewName" IS NOT NULL
                           AND btrim(e."GeneratedBaseViewName") <> ''
                           AND iv_ns.nspname = e."SchemaName"
                           AND iv.relname = e."GeneratedBaseViewName"
                       )
                       OR (
                           pabv."ID" IS NOT NULL
                           AND iv_ns.nspname = coalesce(pabv."SchemaName", e."SchemaName")
                           AND iv.relname = pabv."ViewName"
                       )
                    ORDER BY 4, 5, 6
                `)
                : [];

            const allSqlRows = [...layeredRows, ...alternateRows];
            const allPairs: LayeredReloptionPair[] = allSqlRows.map((row) => ({
                Kind: row.kind,
                SchemaName: row.schema_name,
                OuterView: row.outer_view,
                InnerView: row.inner_view,
                OuterOpts: row.outer_opts,
                InnerOpts: row.inner_opts,
            }));
            const parityViolations = FindMissingInnerReloptions(allPairs);

            // Rule 2: every view in the pair set (both outer and inner) that transitively reads an
            // RLS-protected table with a non-PassThrough pol_rls_* SELECT policy (polcmd = 'r',
            // matching PostgreSQLCodeGenProvider.ts) must carry security_invoker=true and security_barrier=true.
            const kindByOid = new Map<string, string>();
            for (const row of allSqlRows) {
                if (/^\d+$/.test(row.outer_oid) && !kindByOid.has(row.outer_oid)) {
                    kindByOid.set(row.outer_oid, row.kind);
                }
                if (/^\d+$/.test(row.inner_oid) && !kindByOid.has(row.inner_oid)) {
                    kindByOid.set(row.inner_oid, `${row.kind}-inner`);
                }
            }
            const viewOids = Array.from(kindByOid.keys());
            const rlsRows: RLSLayeredViewSqlRow[] = viewOids.length > 0
                ? await access!.run<RLSLayeredViewSqlRow>(`
                    WITH RECURSIVE ref_objs(start_oid, obj_oid) AS (
                        SELECT DISTINCT vc.oid, d.refobjid
                        FROM pg_catalog.pg_class vc
                        JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
                        JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
                        WHERE vc.oid IN (${viewOids.join(', ')})
                          AND vc.relkind = 'v'
                          AND d.classid = 'pg_catalog.pg_rewrite'::regclass
                          AND d.refclassid = 'pg_catalog.pg_class'::regclass
                          AND d.deptype = 'n'
                          AND d.refobjid <> vc.oid
                        UNION
                        SELECT DISTINCT ro.start_oid, d.refobjid
                        FROM ref_objs ro
                        JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
                        JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
                        WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
                          AND d.refclassid = 'pg_catalog.pg_class'::regclass
                          AND d.deptype = 'n'
                          AND d.refobjid <> ro.obj_oid
                    )
                    SELECT DISTINCT
                        vc.oid::text AS view_oid,
                        vn.nspname AS view_schema,
                        vc.relname AS view_name,
                        coalesce(array_to_string(vc.reloptions, ','), '') AS view_opts,
                        tn.nspname AS rls_table_schema,
                        tc.relname AS rls_table_name
                    FROM ref_objs ro
                    JOIN pg_catalog.pg_class vc ON vc.oid = ro.start_oid
                    JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
                    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
                    JOIN pg_catalog.pg_namespace tn ON tn.oid = tc.relnamespace
                    WHERE tc.relkind IN ('r', 'p')
                      AND tc.relrowsecurity = TRUE
                      AND EXISTS (
                          SELECT 1
                          FROM pg_catalog.pg_policy p
                          WHERE p.polrelid = tc.oid
                            AND p.polname LIKE 'pol_rls_%'
                            AND p.polcmd = 'r'
                            AND coalesce(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
                      )
                    ORDER BY 2, 3, 5, 6
                `)
                : [];

            const rlsEntries: RLSLayeredViewEntry[] = rlsRows.map((row) => ({
                Kind: kindByOid.get(row.view_oid) ?? 'layered',
                ViewSchema: row.view_schema,
                ViewName: row.view_name,
                ViewOpts: row.view_opts,
                RLSTableSchema: row.rls_table_schema,
                RLSTableName: row.rls_table_name,
            }));
            const rlsViolations = FindUnprotectedRLSLayeredViews(rlsEntries);

            const violations = [...parityViolations, ...rlsViolations];
            AssertEqual(
                violations.length,
                0,
                `Found ${violations.length} PostgreSQL layered/alternate view reloption violation(s):\n  - ${violations.join('\n  - ')}`
            );

            console.log(`      → Verified reloption parity across ${layeredRows.length} layered and ${alternateRows.length} alternate PostgreSQL view pair(s), plus ${rlsRows.length} RLS-backed view dependency check(s)`);
        }
    }
];

interface LayeredReloptionSqlRow {
    kind: string;
    outer_oid: string;
    inner_oid: string;
    schema_name: string;
    outer_view: string;
    inner_view: string;
    outer_opts: string;
    inner_opts: string;
}

interface RLSLayeredViewSqlRow {
    view_oid: string;
    view_schema: string;
    view_name: string;
    view_opts: string;
    rls_table_schema: string;
    rls_table_name: string;
}

export interface LayeredReloptionPair {
    Kind: string;
    SchemaName: string;
    OuterView: string;
    InnerView: string;
    OuterOpts: string;
    InnerOpts: string;
}

export interface RLSLayeredViewEntry {
    Kind: string;
    ViewSchema: string;
    ViewName: string;
    ViewOpts: string;
    RLSTableSchema: string;
    RLSTableName: string;
}

export function ParsePGReloptionFlags(raw: string): Set<string> {
    const result = new Set<string>();
    for (const token of raw.split(',')) {
        const norm = token.trim().toLowerCase();
        if (!norm) {
            continue;
        }
        const eqIdx = norm.indexOf('=');
        if (eqIdx < 0) {
            result.add(norm);
            continue;
        }
        const key = norm.slice(0, eqIdx).trim();
        const val = norm.slice(eqIdx + 1).trim();
        if (val === 'on' || val === '1' || val === 'true') {
            result.add(`${key}=true`);
        } else if (val === 'off' || val === '0' || val === 'false') {
            result.add(`${key}=false`);
        } else {
            result.add(`${key}=${val}`);
        }
    }
    return result;
}

export function FindMissingInnerReloptions(pairs: readonly LayeredReloptionPair[]): string[] {
    const violations: string[] = [];
    for (const pair of pairs) {
        if (
            pair.OuterView.toLowerCase().endsWith('_unfiltered') ||
            pair.InnerView.toLowerCase().endsWith('_unfiltered')
        ) {
            continue;
        }
        const innerOpts = ParsePGReloptionFlags(pair.InnerOpts);
        const outerOpts = ParsePGReloptionFlags(pair.OuterOpts);
        const missing = [...innerOpts].filter((opt) => !outerOpts.has(opt));
        if (missing.length > 0) {
            violations.push(
                `${pair.Kind} ${pair.SchemaName}.${pair.OuterView} (over ${pair.InnerView}) is missing [${missing.join(', ')}] (outer=[${pair.OuterOpts}], inner=[${pair.InnerOpts}])`
            );
        }
    }
    return violations;
}

export function FindUnprotectedRLSLayeredViews(entries: readonly RLSLayeredViewEntry[]): string[] {
    const violations: string[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
        if (entry.ViewName.toLowerCase().endsWith('_unfiltered')) {
            continue;
        }
        const dedupeKey = `${entry.ViewSchema}.${entry.ViewName}->${entry.RLSTableSchema}.${entry.RLSTableName}`;
        if (seen.has(dedupeKey)) {
            continue;
        }
        seen.add(dedupeKey);
        const opts = ParsePGReloptionFlags(entry.ViewOpts);
        const missing: string[] = [];
        if (!opts.has('security_invoker=true')) {
            missing.push('security_invoker=true');
        }
        if (!opts.has('security_barrier=true')) {
            missing.push('security_barrier=true');
        }
        if (missing.length > 0) {
            violations.push(
                `${entry.Kind} ${entry.ViewSchema}.${entry.ViewName} (reads RLS table ${entry.RLSTableSchema}.${entry.RLSTableName}) is missing [${missing.join(', ')}] (opts=[${entry.ViewOpts}])`
            );
        }
    }
    return violations;
}

for (const check of LayeredBaseViewChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
