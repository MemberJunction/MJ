/**
 * The PostgreSQL base-view regeneration block's fallback path.
 *
 * When CREATE OR REPLACE VIEW cannot express a shape change (42P16), the block drops the view
 * with CASCADE and replays what the cascade removed. CASCADE removes dependents transitively —
 * views of views, and every function returning any of them — so the capture must be transitive
 * too. It used to capture only DIRECT dependents: regenerating vwTestSuiteRuns restored vwTestRuns
 * but left vwConversations and vwConversationDetails (which select from vwTestRuns), and their
 * CRUD functions, permanently missing on PostgreSQL.
 *
 * Exercised end to end against PostgreSQL during the v6.2.0-edge.2 build (a three-level chain is
 * fully restored); this pins the generated SQL so the transitive walk and the replay order cannot
 * silently regress.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { PostgreSQLCodeGenProvider } from '../PostgreSQLCodeGenProvider';
import type { BaseViewGenerationContext } from '../../../codeGenDatabaseProvider';

function block(): string {
    const entity = new EntityInfo({
        ID: 'e1', Name: 'Widgets', SchemaName: 's1', BaseTable: 'Widget', BaseTableCodeName: 'Widget',
        BaseView: 'vwWidgets', BaseViewGenerated: true, DeleteType: 'Hard',
        EntityFields: [
            { ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', Length: 16, IsPrimaryKey: true, AllowsNull: false,
              IsVirtual: false, AllowUpdateAPI: false, AutoIncrement: false, Sequence: 1 },
        ],
    });
    const context = {
        entity, relatedFieldsSelect: '', relatedFieldsJoins: '', parentFieldsSelect: '',
        parentJoins: '', rootFieldsSelect: '', rootJoins: '',
    } as BaseViewGenerationContext;
    return new PostgreSQLCodeGenProvider().generateBaseView(context);
}

describe('PostgreSQL view regeneration: dependents removed by DROP ... CASCADE', () => {
    it('walks view dependents transitively, keeping the longest depth per view', () => {
        const sql = block();
        expect(sql).toContain('WITH RECURSIVE deps(view_oid, depth)');
        expect(sql).toContain('JOIN pg_depend d ON d.refobjid = deps.view_oid');
        expect(sql).toContain('SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid');
    });

    it('captures functions of every dropped view, not only the target', () => {
        const sql = block();
        expect(sql).toContain('c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)');
        expect(sql).toContain('pp.prorettype = c.reltype');
    });

    it('replays dependent views shallowest first, then the functions', () => {
        const sql = block();
        const views = sql.indexOf('FROM _vw_regen_deps ORDER BY depth, view_name LOOP');
        const fns = sql.indexOf('FROM _vw_regen_fn_deps LOOP');
        expect(views).toBeGreaterThan(-1);
        expect(fns).toBeGreaterThan(views);
    });

    it('captures and re-asserts view reloptions and security_invoker/security_barrier when regenerating a view over an RLS-protected table', () => {
        const sql = block();
        expect(sql).toContain('v_target_reloptions TEXT[]');
        expect(sql).toContain('tc.relrowsecurity = TRUE');
        expect(sql).toContain("NOT LIKE '%| PassThrough (%'");
        expect(sql).toContain("rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!'");
        expect(sql).toContain('SET (security_invoker = true, security_barrier = true)');
        expect(sql).toContain('reloptions  TEXT[]');
    });

    it('captures and replays exact dependent view, matview, and routine ACLs using managed-PG-safe catalogs', () => {
        const sql = block();
        // Temp tables are dropped cleanly before creation so schema changes never collide in one transaction.
        const dropDepsIdx = sql.indexOf('DROP TABLE IF EXISTS pg_temp._vw_regen_deps;');
        const createDepsIdx = sql.indexOf('CREATE TEMP TABLE _vw_regen_deps (');
        const dropFnIdx = sql.indexOf('DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;');
        const createFnIdx = sql.indexOf('CREATE TEMP TABLE _vw_regen_fn_deps (');
        expect(dropDepsIdx).toBeGreaterThan(-1);
        expect(createDepsIdx).toBeGreaterThan(dropDepsIdx);
        expect(dropFnIdx).toBeGreaterThan(-1);
        expect(createFnIdx).toBeGreaterThan(dropFnIdx);
        expect(sql).toContain('relispop    BOOLEAN');
        expect(sql).toContain('grants_sql  TEXT[]');
        expect(sql).toContain('identity_args TEXT');
        expect(sql).toContain('prokind       CHAR(1)');
        expect(sql).toContain('grants_sql    TEXT[]');

        // Dependent view capture uses acldefault('r', ...) without a hardcoded privilege allowlist so all relation privileges (including MAINTAIN) and WITH GRANT OPTION survive.
        const viewCaptureStart = sql.indexOf('INSERT INTO _vw_regen_deps');
        const fnCaptureStart = sql.indexOf('INSERT INTO _vw_regen_fn_deps');
        const viewCapture = sql.slice(viewCaptureStart, fnCaptureStart);
        expect(viewCapture).toContain("pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner)))");
        expect(viewCapture).toContain('WHERE g.grantee <> dc.relowner');
        expect(viewCapture).toContain("CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END");
        expect(viewCapture).toContain('WITH GRANT OPTION');
        expect(viewCapture).toContain("rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \\t\\r\\n'), ';')");
        expect(viewCapture).not.toContain("WHERE g.privilege IN (");

        // Dependent routine capture uses acldefault('f', ...), captures both functions and procedures, and builds GRANT statements with identity arguments.
        const preflightStart = sql.indexOf('SELECT r.oid INTO v_current_user_oid');
        const fnCapture = sql.slice(fnCaptureStart, preflightStart);
        expect(fnCapture).toContain("pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner)))");
        expect(fnCapture).toContain('WHERE g.grantee <> pp.proowner');
        expect(fnCapture).toContain("WHERE pp.prokind IN ('f', 'p')");
        expect(fnCapture).toContain("CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END");
        expect(fnCapture).toContain("quote_ident(pn.nspname) || '.' || quote_ident(pp.proname)");
        expect(fnCapture).toContain("'(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')'");
        expect(fnCapture).toContain("CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END");
        expect(fnCapture).toContain('WITH GRANT OPTION');

        // Dependent view replay: owner-safe matview refresh (WITH NO DATA -> OWNER TO -> REFRESH), exact revoke loop (PUBLIC + roles), then GRANTs.
        const viewReplayIdx = sql.indexOf('FROM _vw_regen_deps ORDER BY depth, view_name LOOP');
        const fnReplayIdx = sql.indexOf('FROM _vw_regen_fn_deps LOOP');
        expect(viewReplayIdx).toBeGreaterThan(-1);
        expect(fnReplayIdx).toBeGreaterThan(viewReplayIdx);
        const viewReplay = sql.slice(viewReplayIdx, fnReplayIdx);
        const viewOwnerAlter = viewReplay.indexOf('ALTER %s %I.%I OWNER TO %I');
        const mvRefresh = viewReplay.indexOf('REFRESH MATERIALIZED VIEW %I.%I');
        const viewRevokePublic = viewReplay.indexOf('REVOKE ALL ON TABLE %I.%I FROM PUBLIC');
        const viewRevokeRole = viewReplay.indexOf('REVOKE ALL ON TABLE %I.%I FROM %I');
        const viewGrantExec = viewReplay.indexOf('EXECUTE v_grant_stmt;');
        expect(viewReplay).toContain("CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END");
        expect(viewOwnerAlter).toBeGreaterThan(-1);
        expect(mvRefresh).toBeGreaterThan(viewOwnerAlter);
        expect(viewRevokePublic).toBeGreaterThan(mvRefresh);
        expect(viewRevokeRole).toBeGreaterThan(viewRevokePublic);
        expect(viewGrantExec).toBeGreaterThan(viewRevokeRole);

        // Routine replay: CREATE -> OWNER TO -> exact revoke loop (PUBLIC + roles) -> GRANTs.
        const fnReplay = sql.slice(fnReplayIdx);
        const defExec = fnReplay.indexOf('EXECUTE rec.definition;');
        const fnOwnerAlter = fnReplay.indexOf('ALTER %s %I.%I(%s) OWNER TO %I');
        const revokePublic = fnReplay.indexOf('REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC');
        const revokeRole = fnReplay.indexOf('REVOKE ALL ON %s %I.%I(%s) FROM %I');
        const grantExec = fnReplay.indexOf('EXECUTE v_grant_stmt;');
        expect(defExec).toBeGreaterThan(-1);
        expect(fnOwnerAlter).toBeGreaterThan(defExec);
        expect(revokePublic).toBeGreaterThan(fnOwnerAlter);
        expect(revokeRole).toBeGreaterThan(revokePublic);
        expect(grantExec).toBeGreaterThan(revokeRole);
        expect(fnReplay).toContain("CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END");

        // Managed PostgreSQL (RDS/Azure/Cloud SQL) restricts pg_authid; ::regrole double-quotes mixed-case names.
        const depsSection = sql.slice(viewCaptureStart);
        expect(depsSection).not.toContain('pg_authid');
        expect(depsSection).not.toContain('::regrole');
    });

    it('captures the grants and comment of the view itself before anything is tried, and replays them after it is created again', () => {
        const sql = block();
        const captured = sql.indexOf('INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants');
        const replayed = sql.indexOf('FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP');
        expect(captured).toBeGreaterThan(-1);
        expect(captured).toBeLessThan(sql.indexOf('EXECUTE vsql;'));
        expect(replayed).toBeGreaterThan(sql.indexOf('DROP VIEW IF EXISTS'));
        expect(sql).toContain("EXECUTE format('COMMENT ON VIEW %I.%I IS %L', 's1', 'vwWidgets', v_target_comment);");
    });

    it('guards against non-inheriting or unrelated owners with USAGE before DROP CASCADE, restores target/dependent owners, and safely formats % in names', () => {
        const sql = block();
        const targetOwnerCheck = sql.indexOf("NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')");
        const viewOwnerCheck = sql.indexOf("NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')");
        const fnOwnerCheck = sql.indexOf("NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')");
        const raiseIdx = sql.indexOf("RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %'");
        const dropIdx = sql.indexOf('DROP VIEW IF EXISTS');
        const targetOwnerRestore = sql.indexOf("ALTER VIEW %I.%I OWNER TO %I', 's1', 'vwWidgets', v_target_owner_name");

        expect(targetOwnerCheck).toBeGreaterThan(-1);
        expect(viewOwnerCheck).toBeGreaterThan(targetOwnerCheck);
        expect(fnOwnerCheck).toBeGreaterThan(viewOwnerCheck);
        expect(raiseIdx).toBeGreaterThan(fnOwnerCheck);
        expect(dropIdx).toBeGreaterThan(raiseIdx);
        expect(targetOwnerRestore).toBeGreaterThan(dropIdx);
        expect(sql).not.toContain("'MEMBER'");
    });
});
