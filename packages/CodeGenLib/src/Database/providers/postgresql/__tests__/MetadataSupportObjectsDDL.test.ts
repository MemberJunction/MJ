/**
 * THE POSTGRESQL METADATA SUPPORT OBJECTS — the DDL CodeGen ships itself.
 *
 * These routines are CodeGen's own machinery, emitted and applied on every run rather than shipped
 * through migrations, so their SQL is source in this repo and can be asserted like source. The whole
 * DDL was also installed and exercised against live PostgreSQL 16 while this was written; these
 * assertions are the regression net for the three things that were changed.
 *
 * 1. spUpdateExistingEntitiesFromSchema joined the catalog-introspection view DIRECTLY. That view is
 *    a function-based scan over pg_catalog, so the planner has no statistics for it, estimates every
 *    join against it at rows=1, and nested-loops a re-scan of the catalog per Entity row. Two sibling
 *    routines in this same file were already fixed the same way (materialise once, ANALYZE); this one
 *    was the straggler, and its `_ues_filtered` temp table was never ANALYZEd either.
 *
 * 2. spDeleteUnneededEntityFields gained a protected-field list. Its orphan test is "does this
 *    EntityField have a column in vwSQLColumnsAndEntityFields?", and that view resolves columns
 *    VIEW-FIRST — so deliberately excluding a physical column from a base view makes its EntityField
 *    row look orphaned and it gets DELETED. Verified live on PG 16: deleted without the list,
 *    survives with it, case- and whitespace-insensitively.
 *
 * 3. spRecompileAllViews now exists on PostgreSQL. It cannot do what the SQL Server proc does — PG
 *    freezes a view's targetlist at creation, CREATE OR REPLACE VIEW may only append columns, and
 *    pg_get_viewdef returns the already-expanded definition, so there is no in-place refresh and no
 *    original source to replay. What it closes is the SILENCE: a stale view says nothing until
 *    something reads it and fails with `column "X" does not exist`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BuildMetadataSupportObjectsSQL } from '../metadataSupportObjects';

const ddl = BuildMetadataSupportObjectsSQL('__mj');

/** The body of one routine/section, so an assertion cannot be satisfied by a different routine. */
function section(header: string): string {
    const start = ddl.indexOf(header);
    expect(start, `section not found: ${header}`).toBeGreaterThan(-1);
    // Sections are delimited by the numbered banner comments.
    const next = ddl.indexOf('\n-- ----------------------------------------------------------------------------\n-- ', start + header.length);
    return next === -1 ? ddl.slice(start) : ddl.slice(start, next);
}

describe('spUpdateExistingEntitiesFromSchema — planner statistics for its own working tables', () => {
    const body = section('-- 4. spUpdateExistingEntitiesFromSchema');

    it('materialises vwSQLTablesAndEntities into an ANALYZEd temp table', () => {
        // Created once per session and refilled (see the temp-table lifecycle note in the DDL).
        expect(body).toContain('CREATE TEMP TABLE IF NOT EXISTS _ues_tables AS SELECT * FROM __mj."vwSQLTablesAndEntities" WITH NO DATA');
        expect(body).toContain('INSERT INTO _ues_tables SELECT * FROM __mj."vwSQLTablesAndEntities";');
        expect(body).toContain('ANALYZE _ues_tables;');
    });

    it('no longer joins the introspection view directly', () => {
        expect(body).not.toContain('INNER JOIN __mj."vwSQLTablesAndEntities"');
        expect(body).toContain('INNER JOIN _ues_tables sq');
    });

    it('ANALYZEs _ues_filtered before the UPDATE ... FROM that reads it', () => {
        expect(body).toContain('ANALYZE _ues_filtered;');
        expect(body.indexOf('ANALYZE _ues_filtered;')).toBeLessThan(body.indexOf('UPDATE __mj."Entity" tgt SET'));
    });

    it('empties every temp table it uses, and never drops one (a dropped table strands the cached plan)', () => {
        for (const t of ['_ues_filtered', '_ues_tables', '_ues_included']) {
            expect(body).toContain(`TRUNCATE ${t};`);
            expect(body).not.toContain(`DROP TABLE IF EXISTS ${t};`);
        }
    });
});

describe('spDeleteUnneededEntityFields — the base-view exclusion interlock', () => {
    const body = section('-- 5. spDeleteUnneededEntityFields');

    it('declares p_ProtectedFieldNames as an optional trailing parameter, so existing 1-3 arg calls still bind', () => {
        expect(body).toContain('p_ProtectedFieldNames TEXT DEFAULT NULL');
        expect(body).toContain('DROP FUNCTION IF EXISTS __mj."spDeleteUnneededEntityFields"(TEXT, TEXT, TEXT);');
        expect(body).toContain('DROP FUNCTION IF EXISTS __mj."spDeleteUnneededEntityFields"(TEXT, TEXT, TEXT, TEXT);');
    });

    it('splits the list case-insensitively and trims each entry', () => {
        expect(body).toContain('INSERT INTO _del_protected (field_name)');
        expect(body).toContain('SELECT LOWER(TRIM(s))');
        expect(body).toContain("unnest(string_to_array(COALESCE(p_ProtectedFieldNames, ''), ','))");
    });

    it('excludes protected names from the candidate set, so they can never reach the DELETE', () => {
        expect(body).toContain('NOT IN (SELECT pr.field_name FROM _del_protected pr)');
        // The filter belongs on the CANDIDATE build (_del_ef), not on the delete — anything that
        // reaches _del_deleted is also returned to the caller as "deleted".
        const candidateBuild = body.slice(body.indexOf('INSERT INTO _del_ef ('), body.indexOf('ANALYZE _del_ef;'));
        expect(candidateBuild).toContain('_del_protected');
    });

    it('H12: protects physical base-table columns via pg_catalog even when p_ProtectedFieldNames IS NULL (repeatable path)', () => {
        // When R__RefreshMetadata.pg-only.sql runs spDeleteUnneededEntityFields('sys,staging') with no
        // p_ProtectedFieldNames, base-table physical columns excluded from BaseView still exist on
        // pg_catalog.pg_class (relkind IN ('r', 'p')) + pg_attribute and MUST NOT be pruned.
        const actualBuild = body.slice(body.indexOf('INSERT INTO _del_actual ('), body.indexOf('ANALYZE _del_actual;'));
        expect(actualBuild).toContain('pg_catalog.pg_namespace');
        expect(actualBuild).toContain('pg_catalog.pg_class');
        expect(actualBuild).toMatch(/relkind\s+IN\s*\(\s*'r'\s*,\s*'p'\s*\)/i);
        expect(actualBuild).toContain('pg_catalog.pg_attribute');
        expect(actualBuild).toContain('attnum > 0');
        expect(actualBuild).toContain('NOT bt_a.attisdropped');
        // Virtual non-computed columns removed from BaseView must still be pruned even if a base-table check exists:
        const deletedBuild = body.slice(body.indexOf('INSERT INTO _del_deleted ('), body.indexOf('UPDATE __mj."Entity"'));
        expect(deletedBuild).toMatch(/ef\.is_virtual\s*=\s*FALSE/i);
        expect(deletedBuild).toMatch(/ef\.is_computed\s*=\s*TRUE/i);
    });

    it('High #3: limits catalog-backed base-table column protection to CodeGen-generated views (BaseViewGenerated = TRUE) so app-owned custom views prune omitted columns', () => {
        const actualBuild = body.slice(body.indexOf('INSERT INTO _del_actual ('), body.indexOf('ANALYZE _del_actual;'));
        const unionIdx = actualBuild.indexOf('UNION ALL');
        expect(unionIdx).toBeGreaterThan(-1);
        const baseTableBranch = actualBuild.slice(unionIdx);
        // Strip SQL line comments so prose cannot satisfy the DDL pin.
        const baseTableCodeOnly = baseTableBranch.replace(/--[^\n]*/g, '');
        expect(baseTableCodeOnly).toMatch(/COALESCE\s*\(\s*e\."BaseViewGenerated"\s*,\s*FALSE\s*\)\s*=\s*TRUE/i);
    });
});

describe('M10/M9 — PG support routines parse JSON/CSV schema lists losslessly and match wildcards everywhere', () => {
    it('defines fnParseRoutineListParam supporting JSON array transport with CSV fallback', () => {
        expect(ddl).toContain('CREATE OR REPLACE FUNCTION __mj."fnParseRoutineListParam"(p_list TEXT)');
        expect(ddl).toContain('jsonb_array_elements_text(p_list::jsonb)');
        expect(ddl).toContain("string_to_array(p_list, ',')");
    });

    it.each([
        '-- 3. spUpdateExistingEntityFieldsFromSchema',
        '-- 4. spUpdateExistingEntitiesFromSchema',
        '-- 5. spDeleteUnneededEntityFields',
        '-- 6. spSetDefaultColumnWidthWhereNeeded',
        '-- 7. spUpdateSchemaInfoFromDatabase',
        '-- 9. spRecompileAllViews',
    ])('%s parses schema lists via fnParseRoutineListParam and applies wildcard/case-insensitive exclusion', (header) => {
        const body = section(header);
        expect(body).toContain('__mj."fnParseRoutineListParam"(p_ExcludedSchemaNames)');
        expect(body).toContain('__mj."fnParseRoutineListParam"(p_IncludedSchemaNames)');
        expect(body).toContain("POSITION('%' IN");
        expect(body).toContain("ESCAPE E'\\\\'");
    });

    it('spUpdateSchemaInfoFromDatabase RETURN QUERY does not regress to literal NOT IN on _usi_excluded', () => {
        const body = section('-- 7. spUpdateSchemaInfoFromDatabase');
        const returnQuery = body.slice(body.indexOf('RETURN QUERY'));
        expect(returnQuery).not.toContain('ss."SchemaName" NOT IN (SELECT x.schema_name FROM _usi_excluded x)');
        expect(returnQuery).toContain("POSITION('%' IN x.schema_name) > 0");
    });
});

describe('M13 + L3 — vwSQLColumnsAndEntityFields resolves recursive PG domain chains and signed 11-bit numeric scale', () => {
    const view = ddl.slice(
        ddl.indexOf('CREATE VIEW __mj."vwSQLColumnsAndEntityFields" AS'),
        ddl.indexOf('-- 3. spUpdateExistingEntityFieldsFromSchema'),
    );

    it('uses WITH RECURSIVE over pg_catalog.pg_type to unwind domain-over-domain chains and carry eff_typmod', () => {
        expect(view).toContain('WITH RECURSIVE');
        expect(view).toContain("typtype = 'd'");
        expect(view).toContain('typbasetype');
        expect(view).toContain('COALESCE(NULLIF(');
        expect(view).toContain('eff_typmod');
        // Precision/Scale/Length must read effective typmod, never bare a.atttypmod
        expect(view).not.toContain('((a.atttypmod - 4) >> 16)');
        expect(view).not.toContain('(a.atttypmod - 4) & 65535');
    });

    it('decodes signed 11-bit numeric scale so negative scales like numeric(3,-2) do not become 2046', () => {
        expect(view).toContain('& 2047');
        expect(view).toContain('>= 1024');
        expect(view).toContain('- 2048');
        expect(view).not.toContain('(tm.eff_typmod - 4) & 65535');
    });
});

describe('spRecompileAllViews — PostgreSQL has one now, and it is honest about what it does', () => {
    const body = section('-- 9. spRecompileAllViews');

    it('is created with the same parameter contract as the other R__RefreshMetadata routines', () => {
        expect(body).toContain('CREATE OR REPLACE FUNCTION __mj."spRecompileAllViews"(');
        expect(body).toContain('p_ExcludedSchemaNames TEXT DEFAULT');
        expect(body).toContain('p_IncludedSchemaNames TEXT DEFAULT NULL');
    });

    it('reports drift per view and RAISEs a WARNING, so a migrate log carries it', () => {
        expect(body).toContain('RAISE WARNING');
        expect(body).toContain('is missing base-table column(s)');
        expect(body).toContain('RETURNS TABLE(');
        expect(body).toContain('"MissingColumns" TEXT');
    });

    it('names the repair, because PG cannot perform it here', () => {
        expect(body).toContain('mj codegen');
    });

    it('skips virtual entities and entities with no base view — neither has a view to compare', () => {
        expect(body).toContain('e."VirtualEntity" = FALSE');
        expect(body).toContain('COALESCE(e."BaseView", \'\') <> \'\'');
    });

    it('does NOT pretend to refresh anything: no CREATE OR REPLACE VIEW, no DROP VIEW', () => {
        const afterHeader = body.slice(body.indexOf('$rav$'));
        expect(afterHeader).not.toContain('CREATE OR REPLACE VIEW');
        expect(afterHeader).not.toContain('DROP VIEW');
    });
});

describe('vwSQLColumnsAndEntityFields — generated columns report no default (#6511)', () => {
    const view = ddl.slice(ddl.indexOf('CREATE VIEW __mj."vwSQLColumnsAndEntityFields"'));
    const defaultExpr = view.slice(0, view.indexOf('AS "DefaultValue"'));
    const lastCase = defaultExpr.lastIndexOf('CASE WHEN');

    it('returns NULL as DefaultValue when the base-table column is generated', () => {
        expect(lastCase).toBeGreaterThan(-1);
        const expr = defaultExpr.slice(lastCase);
        expect(expr).toContain("CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN NULL");
        expect(expr).toContain('ELSE __mj."fnMapPGDefaultToMJ"(__mj."fnSafePGGetExpr"(ad.adbin, ad.adrelid)) END');
    });

    it('keeps the generation expression in ComputedColumnDefinition', () => {
        expect(view).toContain(`CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN __mj."fnSafePGGetExpr"(ad.adbin, ad.adrelid) ELSE NULL END AS "ComputedColumnDefinition"`);
    });
});

describe('spUpdateExistingEntityFieldsFromSchema — generated columns keep syncing type and nullability', () => {
    const body = section('-- 3. spUpdateExistingEntityFieldsFromSchema');

    it('detects type/length/precision/scale/nullability changes for generated columns (not frozen with view-only virtual fields)', () => {
        expect(body).toContain('OR ((sq."IsVirtual" = 0 OR sq."IsComputed" <> 0) AND (');
        expect(body).toContain(`CASE WHEN ((sq."IsVirtual" = 0 OR sq."IsComputed" <> 0) AND (ef."Type" <> sq."Type"`);
        expect(body).toContain(`CASE WHEN ((sq."IsVirtual" = 0 OR sq."IsComputed" <> 0) AND ef."AllowsNull" <> sq."AllowsNull") THEN 'AllowsNull' END`);
    });

    it('updates Type/Length/Precision/Scale/AllowsNull for generated columns while keeping view-only virtual fields frozen', () => {
        expect(body).toContain('"Type"          = CASE WHEN fr.new_is_virtual AND NOT fr.new_is_computed THEN tgt."Type"       ELSE fr.new_type       END');
        expect(body).toContain('"Length"        = CASE WHEN fr.new_is_virtual AND NOT fr.new_is_computed THEN tgt."Length"     ELSE fr.new_length     END');
        expect(body).toContain('"Precision"     = CASE WHEN fr.new_is_virtual AND NOT fr.new_is_computed THEN tgt."Precision"  ELSE fr.new_precision  END');
        expect(body).toContain('"Scale"         = CASE WHEN fr.new_is_virtual AND NOT fr.new_is_computed THEN tgt."Scale"      ELSE fr.new_scale      END');
        expect(body).toContain('"AllowsNull"    = CASE WHEN fr.new_is_virtual AND NOT fr.new_is_computed THEN tgt."AllowsNull" ELSE fr.new_allows_null END');
    });
});

describe('the DDL is a valid TypeScript template literal and a valid schema substitution', () => {
    it('contains no backtick, which would terminate the String.raw template', () => {
        expect(ddl).not.toContain('`');
    });

    it('substitutes the core schema everywhere', () => {
        const custom = BuildMetadataSupportObjectsSQL('mj_core');
        expect(custom).not.toContain('__mj."spRecompileAllViews"');
        expect(custom).toContain('mj_core."spRecompileAllViews"');
    });
});

describe('R__RefreshMetadata.pg-only.sql calls the new routine', () => {
    const repeatable = readFileSync(
        join(__dirname, '../../../../../../../migrations-pg/v5/R__RefreshMetadata.pg-only.sql'),
        'utf8'
    );

    it('invokes spRecompileAllViews', () => {
        expect(repeatable).toContain('"spRecompileAllViews"');
    });

    it('no longer claims the routine has no PostgreSQL equivalent', () => {
        expect(repeatable).not.toContain('spRecompileAllViews has no PostgreSQL equivalent');
    });

    it('still invokes the field prune it already had', () => {
        expect(repeatable).toContain('"spDeleteUnneededEntityFields"');
    });
});

/**
 * R__RefreshMetadata.pg-only.sql carries a generated copy of this DDL, so a migrate-only install
 * gets the same routines a CodeGen'd one does (#6570). scripts/sync-pg-metadata-support-objects.mjs
 * writes it and its `--check` runs in the PostgreSQL migrations workflow, which is not a required
 * check; this test is. It runs whenever CodeGenLib is affected — the PR shape that drifts the copy,
 * an edit to metadataSupportObjects.ts — and the full suite on every push to next is the backstop
 * for a PR that edits only the R__ file. The markers and the trailing newline match the script.
 */
describe('R__RefreshMetadata.pg-only.sql generated section matches BuildMetadataSupportObjectsSQL', () => {
    const BEGIN_MARKER = '-- >>> BEGIN GENERATED: CodeGen metadata support objects (scripts/sync-pg-metadata-support-objects.mjs) — do not edit by hand';
    const END_MARKER = '-- <<< END GENERATED: CodeGen metadata support objects';
    const repeatable = readFileSync(
        join(__dirname, '../../../../../../../migrations-pg/v5/R__RefreshMetadata.pg-only.sql'),
        'utf8'
    );

    it('holds exactly the current DDL for __mj; run node scripts/sync-pg-metadata-support-objects.mjs to fix', () => {
        const start = repeatable.indexOf(BEGIN_MARKER);
        const end = repeatable.indexOf(END_MARKER);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        const section = repeatable.slice(start + BEGIN_MARKER.length + 1, end);
        expect(section).toBe(`${BuildMetadataSupportObjectsSQL('__mj').trim()}\n`);
    });
});
