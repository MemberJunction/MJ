/**
 * CREATE VIEW conversion rule: T-SQL → PostgreSQL.
 * Ported from Python convert_create_view() function.
 *
 * Handles: OUTER APPLY → LEFT JOIN LATERAL, ISNULL → COALESCE,
 * TOP → LIMIT, PascalCase column quoting, schema normalization, etc.
 */
import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import {
  ConvertIdentifiers, ConvertDateFunctions, ConvertCharIndex, ConvertStuff,
  ConvertStringConcat, ConvertTopToLimit, ConvertCastTypes, ConvertIIF,
  ConvertConvertFunction, RemoveNPrefix, RemoveCollate, ConvertCommonFunctions,
  ConvertBooleanLiteralComparisons,
  EscapeRegExp, AddLateralOnTrue,
} from './ExpressionHelpers.js';

/** SQL keywords that should NOT be quoted as column references */
const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'EXISTS', 'BETWEEN',
  'LIKE', 'IS', 'NULL', 'AS', 'ON', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER',
  'CROSS', 'FULL', 'UNION', 'ALL', 'EXCEPT', 'INTERSECT', 'ORDER', 'BY', 'GROUP',
  'HAVING', 'LIMIT', 'OFFSET', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'CAST',
  'COALESCE', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'DISTINCT', 'TOP', 'INTO',
  'VALUES', 'SET', 'UPDATE', 'DELETE', 'INSERT', 'CREATE', 'ALTER', 'DROP',
  'TABLE', 'VIEW', 'INDEX', 'TRIGGER', 'FUNCTION', 'PROCEDURE', 'IF', 'BEGIN',
  'DECLARE', 'RETURN', 'WITH', 'RECURSIVE', 'TRUE', 'FALSE', 'BOOLEAN',
  'INT', 'INTEGER', 'TEXT', 'VARCHAR', 'UUID', 'TIMESTAMPTZ', 'DATE', 'TIME',
  'TIMESTAMP', 'NUMERIC', 'FLOAT', 'DOUBLE', 'PRECISION', 'SMALLINT', 'BIGINT',
  'SERIAL', 'BYTEA', 'CHAR', 'NVARCHAR', 'LATERAL', 'OVER', 'PARTITION',
  'ROW', 'ROWS', 'RANGE', 'UNBOUNDED', 'PRECEDING', 'FOLLOWING', 'CURRENT',
  'EXTRACT', 'YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'NOW',
  'LENGTH', 'POSITION', 'SUBSTRING', 'TRIM', 'LOWER', 'UPPER', 'REPLACE',
  'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'FOR', 'EACH', 'AFTER', 'BEFORE',
  'INSTEAD', 'OF', 'EXECUTE', 'PERFORM', 'RAISE', 'NOTICE', 'EXCEPTION',
  'SCHEMA', 'CONSTRAINT', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'CHECK',
  'UNIQUE', 'DEFAULT', 'IDENTITY', 'GENERATED', 'ALWAYS', 'INTERVAL',
  'ENUM', 'ARRAY', 'RECORD', 'SETOF', 'RETURNS', 'DECIMAL',
]);

export class ViewRule implements IConversionRule {
  Name = 'ViewRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['CREATE_VIEW'];
  Priority = 20;
  BypassSqlglot = true;
  BypassJustification = 'CREATE VIEW handling needs DROP VIEW IF EXISTS CASCADE before CREATE OR REPLACE when DDL has changed (column lists may differ), topological sort of view dependencies, and WITH CHECK OPTION handling. sqlglot does not perform DDL-aware DROP+CREATE or dependency ordering.';

  PostProcess(sql: string, _originalSQL: string, context: ConversionContext): string {
    let result = sql;
    const schema = context.Schema;

    // Skip views that reference sys.* (SQL Server system views)
    if (/\bsys\.\w+/i.test(result)) {
      return `-- SKIPPED: View references SQL Server system tables\n-- ${result.slice(0, 200).replace(/\n/g, '\n-- ')}...\n`;
    }

    // Skip views referencing flyway
    if (/flyway/i.test(result)) {
      return `-- SKIPPED: View references Flyway\n-- ${result.slice(0, 200).replace(/\n/g, '\n-- ')}...\n`;
    }

    // Identifier conversion
    result = ConvertIdentifiers(result);

    // Schema normalization: "schema".Name → schema."Name"
    // Function replacements throughout: `schema` is a configured identifier that
    // may legally contain `$`, and a string replacement would expand it (and any
    // `$&`/`` $` ``/`$'`) while emitting SQL. Capture groups are carried through
    // as named callback parameters instead of `$1`/`$2`. See issue #3171.
    const quotedSchemaPattern = new RegExp(`"${EscapeRegExp(schema)}"\\.(?!")`, 'g');
    result = result.replace(quotedSchemaPattern, () => `${schema}.`);
    // Quote unquoted table references after schema.
    const bareSchemaPattern = new RegExp(`\\b${EscapeRegExp(schema)}\\.(?!")((?:vw)?[A-Za-z]\\w+)\\b`, 'g');
    result = result.replace(bareSchemaPattern, (_match, table: string) => `${schema}."${table}"`);
    // Add schema to bare view references: FROM vwXxx → FROM schema."vwXxx"
    result = result.replace(
        /(\bFROM\s+)(vw\w+)\b/gi,
        (_match, keyword: string, view: string) => `${keyword}${schema}."${view}"`,
    );
    result = result.replace(
        /(\bJOIN\s+)(vw\w+)\b/gi,
        (_match, keyword: string, view: string) => `${keyword}${schema}."${view}"`,
    );

    // PascalCase column and alias quoting
    result = this.quoteColumnRefs(result);
    result = this.quoteBareColumnAliases(result);
    result = this.quoteAsAliases(result);
    result = this.quoteBareIdentifiers(result);

    // Expression conversions
    result = RemoveNPrefix(result);
    result = ConvertCommonFunctions(result);
    result = ConvertCastTypes(result);
    result = ConvertStringConcat(result, context.TableColumns);
    result = ConvertTopToLimit(result);
    result = RemoveCollate(result);
    result = ConvertDateFunctions(result);

    // SS BIT comparisons (`bool_col = 1`) → PG boolean literals (`= TRUE`).
    // Required for views: the boolean=integer mismatch errors at CREATE time.
    result = ConvertBooleanLiteralComparisons(result, context.TableColumns);

    // Fix DATEDIFF TIME column casts — TIME columns can't be cast to TIMESTAMPTZ.
    // Remove ::TIMESTAMPTZ from references to columns known to be TIME type.
    for (const [, cols] of context.TableColumns) {
      for (const [colName, colType] of cols) {
        if (colType === 'TIME') {
          const pattern = new RegExp(`("${colName}")::TIMESTAMPTZ`, 'gi');
          result = result.replace(pattern, '$1');
        }
      }
    }

    result = ConvertCharIndex(result);
    result = ConvertStuff(result);
    result = ConvertIIF(result);
    result = ConvertConvertFunction(result);

    // STRING_AGG WITHIN GROUP rewriting
    result = result.replace(
      /STRING_AGG\s*\(([^)]+)\)\s*WITHIN\s+GROUP\s*\(\s*ORDER\s+BY\s+([^)]+)\)/gi,
      'STRING_AGG($1 ORDER BY $2)'
    );

    // CROSS APPLY → CROSS JOIN LATERAL
    result = result.replace(/\bCROSS\s+APPLY\b/gi, 'CROSS JOIN LATERAL');
    // OUTER APPLY → LEFT JOIN LATERAL
    result = result.replace(/\bOUTER\s+APPLY\b/gi, 'LEFT JOIN LATERAL');

    // Wrap LATERAL function calls: func(args) AS alias -> (SELECT * FROM func(args)) AS alias
    const lateralFuncPattern = new RegExp(
      `(LATERAL)\\s+(${EscapeRegExp(schema)}\\."?\\w+"?\\s*\\([^)]*\\))\\s+(AS\\s+"?\\w+"?)`,
      'gi',
    );
    result = result.replace(lateralFuncPattern, '$1 (SELECT * FROM $2) $3');

    // Add ON TRUE for LEFT JOIN LATERAL that lacks ON clause
    result = AddLateralOnTrue(result);

    // Quote LATERAL alias references: root_xxx."Col" → "root_xxx"."Col"
    result = result.replace(/\bAS\s+(root_\w+)\s+ON\s+TRUE/gi, 'AS "$1" ON TRUE');
    result = result.replace(/\b(root_\w+)\."(\w+)"/g, '"$1"."$2"');

    // CREATE [OR ALTER] VIEW → CREATE OR REPLACE VIEW
    // This is the PostgreSQL equivalent of T-SQL's CREATE OR ALTER VIEW.
    result = result.replace(/\bCREATE\s+OR\s+ALTER\s+VIEW\b/gi, 'CREATE OR REPLACE VIEW');
    // Also handle bare CREATE VIEW (e.g. in baseline) — make idempotent
    result = result.replace(/\bCREATE\s+VIEW\b(?!\s+OR)/gi, 'CREATE OR REPLACE VIEW');

    // Strip interior semicolons (only final semicolon should remain)
    const viewBodyMatch = result.match(/(CREATE\s+OR\s+REPLACE\s+VIEW\s+.+?\s+AS\s+)([\s\S]+)/i);
    if (viewBodyMatch) {
      const header = viewBodyMatch[1];
      const body = viewBodyMatch[2].replace(/;(?![\s]*$)/g, '');
      result = header + body;
    }

    result = result.trimEnd();
    if (!result.endsWith(';')) result += ';';

    // Wrap in a DO block that tries CREATE OR REPLACE first. If that fails
    // because the column list changed (PG error 42P16 invalid_table_definition),
    // we need to DROP CASCADE then CREATE. Plain CASCADE would also wipe out
    // dependent baseline views (e.g., vwAIModels JOINs vwAIModelVendors — a
    // v5.15 CASCADE-drop of vwAIModelVendors took down vwAIModels too, then
    // later CREATE FUNCTION RETURNS SETOF vwAIModels crashed the migration).
    //
    // The solution: capture dependent-view definitions from pg_catalog BEFORE
    // the cascade, run the cascade + recreate, then restore dependents in
    // dependency order (shallowest first). pg_get_viewdef returns the SELECT
    // body, which we wrap back in CREATE VIEW. Transitive dependents are
    // captured via a recursive CTE over pg_depend → pg_rewrite → pg_class.
    const viewNameMatch = result.match(/\bCREATE\s+OR\s+REPLACE\s+VIEW\s+([\w.]+\."?\w+"?)/i);
    if (viewNameMatch) {
      const viewName = viewNameMatch[1]; // e.g. __mj."vwAIModelVendors"
      const { schema, name } = parseSchemaQualifiedName(viewName);
      const viewSQL = result.replace(/;\s*$/, '');
      result = buildViewDoBlock(schema, name, viewSQL);
    }

    return result + '\n';
  }

  /**
   * Alias names whose DEFINITION is case-preserved, so their references must be quoted to match.
   *
   * Only an `AS <alias>` definition gets quoted — by quoteAsAliases, or by convertIdentifiers when
   * the source bracketed it. An alias introduced WITHOUT `AS` (`FROM __mj."vwEntities" relatedEntity`,
   * the form MJ's baseline views use) stays unquoted and folds to lowercase. Deciding on the alias's
   * spelling alone cannot tell the two apart, and getting it wrong in either direction breaks the
   * view: quote only the reference and it resolves to nothing, quote only the definition and every
   * reference misses it. Gating on the definitions actually present keeps both sides on the same
   * side of folding by construction.
   */
  private quotedAliasNames(sql: string): Set<string> {
    const names = new Set<string>();
    for (const m of sql.matchAll(/\bAS\s+(?:"(\w+)"|([A-Za-z][a-zA-Z]\w*))\b/gi)) {
      const name = m[1] ?? m[2];
      if (name && /[A-Z]/.test(name) && !SQL_KEYWORDS.has(name.toUpperCase())) names.add(name);
    }
    return names;
  }

  /** Quote PascalCase column references: alias.PascalCol → alias."PascalCol" */
  private quoteColumnRefs(sql: string): string {
    // Aliases this pass is allowed to quote — those with a case-preserved definition.
    const quotedAliases = this.quotedAliasNames(sql);

    // alias.PascalColumn (unquoted alias)
    sql = sql.replace(/\b(\w+)\.(?!")([A-Z]\w*)\b/g, (match, alias: string, col: string) => {
      if (SQL_KEYWORDS.has(col.toUpperCase()) || SQL_KEYWORDS.has(alias.toUpperCase())) return match;
      const quotedAlias = quotedAliases.has(alias) ? `"${alias}"` : alias;
      return `${quotedAlias}."${col}"`;
    });
    // "alias".PascalColumn (quoted alias, unquoted column)
    sql = sql.replace(/"(\w+)"\.(?!")([A-Z]\w*)\b/g, (_match, alias: string, col: string) => {
      if (SQL_KEYWORDS.has(col.toUpperCase())) return `"${alias}".${col}`;
      return `"${alias}"."${col}"`;
    });
    // UnquotedAlias."QuotedColumn" (unquoted alias, already-quoted column)
    // Handles cases where convertIdentifiers already quoted [Col] → "Col". Same gate as above:
    // quote the reference only when the alias's own definition is case-preserved.
    sql = sql.replace(/\b([A-Za-z]\w*)\."(\w+)"/g, (match, alias: string) => {
      // `alias` is captured by `([A-Za-z]\w*)` above, so it is word characters
      // only and can never contain `$` — the replacement has no `$` for
      // expansion to act on. Marked because the #3171 gate cannot see that
      // constraint, and would otherwise fail the next PR to touch this line.
      // safe-replace: alias is \w-only by construction, so the replacement is $-free
      return quotedAliases.has(alias) ? match.replace(`${alias}.`, `"${alias}".`) : match;
    });
    return sql;
  }

  /** Quote bare column aliases: ) PascalAlias, → ) "PascalAlias", */
  private quoteBareColumnAliases(sql: string): string {
    const lines = sql.split('\n');
    const result = lines.map(line => {
      // After close paren: ) PascalAlias,
      line = line.replace(/(\))\s+([A-Z][a-zA-Z]\w*)\s*(,?)$/, (_m, paren: string, alias: string, comma: string) => {
        if (SQL_KEYWORDS.has(alias.toUpperCase())) return `${paren} ${alias}${comma}`;
        return `${paren} "${alias}"${comma}`;
      });
      return line;
    });
    return result.join('\n');
  }

  /** Quote AS aliases: AS PascalAlias → AS "PascalAlias" (case-insensitive on the AS keyword) */
  private quoteAsAliases(sql: string): string {
    return sql.replace(/\b(AS)\s+(?!")([A-Z][a-zA-Z]\w*)\b/gi, (_match, asKw: string, alias: string) => {
      if (SQL_KEYWORDS.has(alias.toUpperCase())) return `${asKw} ${alias}`;
      return `${asKw} "${alias}"`;
    });
  }

  /** Quote bare PascalCase identifiers that appear as column references without table alias prefix */
  private quoteBareIdentifiers(sql: string): string {
    // Quote PascalCase word after ORDER BY / GROUP BY:
    // ORDER BY StartedAt → ORDER BY "StartedAt"
    // GROUP BY PatronID  → GROUP BY "PatronID"
    // The trailing lookahead keeps it off a QUALIFIER. Without it, `ORDER BY cirInner."StartedAt"`
    // (the `i` flag lets `[A-Z][a-z]` match a camelCase alias) became `"cirInner"."StartedAt"`, while
    // the FROM clause's `cirInner` stayed unquoted and folded to `cirinner` — so the reference matched
    // nothing (V202611110216). Every other pattern below ends in a required terminator, so only this
    // one could swallow a qualifier.
    sql = sql.replace(
      /(\b(?:ORDER|GROUP)\s+BY\s+)([A-Z][a-z]\w+)(?![\w.])/gi,
      (match, prefix: string, ident: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${prefix}"${ident}"`;
      }
    );
    // Quote PascalCase word after CASE keyword: CASE PascalName WHEN → CASE "PascalName" WHEN
    sql = sql.replace(
      /(\bCASE\s+)([A-Z][a-z]\w+)(\s+WHEN\b)/gi,
      (match, prefix: string, ident: string, suffix: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${prefix}"${ident}"${suffix}`;
      }
    );
    // Quote bare PascalCase after WHERE, AND, OR, WHEN, HAVING, ON:
    // WHERE IsReturned = → WHERE "IsReturned" =
    // AND DueDate < → AND "DueDate" <
    sql = sql.replace(
      /(\b(?:WHERE|AND|OR|WHEN|HAVING|ON)\s+)([A-Z][a-z]\w+)(\s*[=<>!]|\s+(?:IN|IS|BETWEEN|LIKE|NOT)\b)/gi,
      (match, prefix: string, ident: string, suffix: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${prefix}"${ident}"${suffix}`;
      }
    );
    // Quote bare PascalCase inside aggregate/function args: SUM(Amount), COUNT(PatronID)
    sql = sql.replace(
      /(\b(?:SUM|AVG|MIN|MAX|COUNT|COALESCE|ISNULL|ABS|ROUND|CEILING|FLOOR)\s*\(\s*)([A-Z][a-z]\w+)(\s*[),])/gi,
      (match, prefix: string, ident: string, suffix: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${prefix}"${ident}"${suffix}`;
      }
    );
    // Quote bare PascalCase after THEN / ELSE: THEN Amount → THEN "Amount"
    sql = sql.replace(
      /(\b(?:THEN|ELSE)\s+)([A-Z][a-z]\w+)(\s)/gi,
      (match, prefix: string, ident: string, suffix: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${prefix}"${ident}"${suffix}`;
      }
    );
    // Quote bare PascalCase after SELECT (in subqueries without aliases):
    // SELECT PatronID, → SELECT "PatronID",
    sql = sql.replace(
      /(\bSELECT\s+)([A-Z][a-z]\w+)(\s*,)/gi,
      (match, prefix: string, ident: string, suffix: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${prefix}"${ident}"${suffix}`;
      }
    );
    // Quote bare PascalCase at start of expression (after tab/spaces at line start, or after comma):
    // matches patterns like "    AutoRunInterval * (" where PascalCase starts a column expression
    sql = sql.replace(
      /^(\s+)([A-Z][a-z]\w+)(\s*[*+\-/])/gm,
      (match, ws: string, ident: string, op: string) => {
        if (SQL_KEYWORDS.has(ident.toUpperCase())) return match;
        return `${ws}"${ident}"${op}`;
      }
    );
    // Quote bare PascalCase in bare column aliases after a quoted column: "Col" PascalAlias,
    sql = sql.replace(
      /("[\w]+"\s+)([A-Z][a-z]\w+)([\s,])/g,
      (match, prefix: string, alias: string, suffix: string) => {
        if (SQL_KEYWORDS.has(alias.toUpperCase())) return match;
        // Don't quote if it's followed by ( — it's a function call
        if (suffix === '(') return match;
        return `${prefix}"${alias}"${suffix}`;
      }
    );
    return sql;
  }
}

/**
 * Splits a view reference like `__mj."vwAIModelVendors"` or `"__mj"."X"` or `schema.View`
 * into its schema and name parts.
 */
function parseSchemaQualifiedName(fullName: string): { schema: string; name: string } {
  const cleaned = fullName.trim();
  // Match `schema`.`name` variants — bracketed/double-quoted schema + quoted/unquoted name
  const m = cleaned.match(/^"?([^".]+)"?\.(?:"([^"]+)"|(\w+))$/);
  if (!m) {
    // fallback — treat the whole thing as name and use __mj
    return { schema: '__mj', name: cleaned.replace(/"/g, '') };
  }
  return { schema: m[1], name: m[2] ?? m[3] };
}

/**
 * Builds a DO block that tries CREATE OR REPLACE VIEW first. On
 * invalid_table_definition (PG error 42P16 — column list incompatible), it:
 *   1. Captures explicit ACLs/grants on the target view itself (`relacl` via `aclexplode`).
 *   2. Captures definitions and explicit grants of every view that depends on this one
 *      (direct or transitive, depth-ordered via recursive CTE with `d.deptype = 'n'` on both
 *      terms) via `pg_depend` / `pg_rewrite` / `pg_catalog.pg_get_viewdef`.
 *   3. Captures definitions and explicit grants of every function/procedure (`pg_catalog.pg_proc`)
 *      depending on the target view's `reltype` or any captured dependent view's `reltype`
 *      (`RETURNS SETOF vwX`, `RETURNS vwX`, view-typed parameters) via
 *      `pg_catalog.pg_get_functiondef` and `pg_catalog.pg_get_function_identity_arguments`.
 *   4. Runs `DROP VIEW IF EXISTS ... CASCADE`, then executes the new `CREATE OR REPLACE VIEW`.
 *   5. Restores captured dependent views (shallowest first), dependent functions/procedures,
 *      and captured grants, emitting a `RAISE WARNING` naming object kind, schema, name, and
 *      `SQLERRM` on any restoration failure (#5835).
 */
function buildViewDoBlock(schema: string, name: string, viewSQL: string): string {
  // Escape the SQL-literal for $vsql$ — the view def itself may contain $
  // sequences but $vsql$ is unusual enough to collide only rarely.
  return [
    'DO $do$',
    'DECLARE',
    `  v_target_schema CONSTANT TEXT := ${sqlLiteral(schema)};`,
    `  v_target_name CONSTANT TEXT := ${sqlLiteral(name)};`,
    `  vsql CONSTANT TEXT := $vsql$${viewSQL}$vsql$;`,
    '  v_target_oid OID;',
    '  v_target_reltype OID;',
    '  v_target_acl ACLITEM[];',
    '  v_dep RECORD;',
    '  v_fn RECORD;',
    '  v_grant RECORD;',
    '  v_captured JSONB[] := ARRAY[]::JSONB[];',
    '  v_captured_funcs JSONB[] := ARRAY[]::JSONB[];',
    '  v_captured_grants JSONB[] := ARRAY[]::JSONB[];',
    '  v_view_reltypes OID[] := ARRAY[]::OID[];',
    '  v_n INTEGER;',
    'BEGIN',
    '  EXECUTE vsql;',
    'EXCEPTION WHEN invalid_table_definition THEN',
    '  -- Column list changed; need CASCADE. Preserve dependent views, functions, and grants first (#5835).',
    '  SELECT c.oid, c.reltype, c.relacl INTO v_target_oid, v_target_reltype, v_target_acl',
    '  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid',
    '  WHERE n.nspname = v_target_schema AND c.relname = v_target_name AND c.relkind = \'v\';',
    '  IF v_target_oid IS NOT NULL THEN',
    '    v_view_reltypes := ARRAY[v_target_reltype];',
    '    IF v_target_acl IS NOT NULL THEN',
    '      FOR v_grant IN',
    '        SELECT a.privilege_type, a.is_grantable,',
    '               CASE WHEN a.grantee = 0 THEN \'PUBLIC\' ELSE quote_ident(r.rolname) END AS grantee_sql',
    '        FROM aclexplode(v_target_acl) a',
    '        LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee',
    '        WHERE a.grantee = 0 OR r.oid IS NOT NULL',
    '      LOOP',
    '        v_captured_grants := v_captured_grants || jsonb_build_object(',
    '          \'kind\', \'view\',',
    '          \'schema\', v_target_schema,',
    '          \'name\', v_target_name,',
    '          \'sql\', format(\'GRANT %s ON TABLE %I.%I TO %s%s\',',
    '            v_grant.privilege_type, v_target_schema, v_target_name, v_grant.grantee_sql,',
    '            CASE WHEN v_grant.is_grantable THEN \' WITH GRANT OPTION\' ELSE \'\' END));',
    '      END LOOP;',
    '    END IF;',
    '    FOR v_dep IN',
    '      WITH RECURSIVE deps AS (',
    '        SELECT c.oid, 1 AS depth',
    '        FROM pg_catalog.pg_rewrite r',
    '        JOIN pg_catalog.pg_depend d ON d.objid = r.oid',
    '        JOIN pg_catalog.pg_class c ON c.oid = r.ev_class',
    '        WHERE d.refobjid = v_target_oid AND d.deptype = \'n\'',
    '          AND c.oid <> v_target_oid AND c.relkind = \'v\'',
    '        UNION',
    '        SELECT c.oid, p.depth + 1',
    '        FROM deps p',
    '        JOIN pg_catalog.pg_rewrite r ON TRUE',
    '        JOIN pg_catalog.pg_depend d ON d.objid = r.oid AND d.refobjid = p.oid AND d.deptype = \'n\'',
    '        JOIN pg_catalog.pg_class c ON c.oid = r.ev_class',
    '        WHERE c.relkind = \'v\' AND c.oid <> p.oid',
    '      ),',
    '      ordered_deps AS (',
    '        SELECT oid, MAX(depth) AS max_depth FROM deps GROUP BY oid',
    '      )',
    '      SELECT c.oid, c.reltype, c.relacl, c.relname AS name, n.nspname AS schema,',
    '             od.max_depth, pg_catalog.pg_get_viewdef(c.oid, true) AS viewdef',
    '      FROM ordered_deps od',
    '      JOIN pg_catalog.pg_class c ON c.oid = od.oid',
    '      JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid',
    '      ORDER BY od.max_depth ASC',
    '    LOOP',
    '      v_view_reltypes := array_append(v_view_reltypes, v_dep.reltype);',
    '      v_captured := v_captured || jsonb_build_object(',
    '        \'schema\', v_dep.schema, \'name\', v_dep.name, \'def\', v_dep.viewdef);',
    '      IF v_dep.relacl IS NOT NULL THEN',
    '        FOR v_grant IN',
    '          SELECT a.privilege_type, a.is_grantable,',
    '                 CASE WHEN a.grantee = 0 THEN \'PUBLIC\' ELSE quote_ident(r.rolname) END AS grantee_sql',
    '          FROM aclexplode(v_dep.relacl) a',
    '          LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee',
    '          WHERE a.grantee = 0 OR r.oid IS NOT NULL',
    '        LOOP',
    '          v_captured_grants := v_captured_grants || jsonb_build_object(',
    '            \'kind\', \'view\',',
    '            \'schema\', v_dep.schema,',
    '            \'name\', v_dep.name,',
    '            \'sql\', format(\'GRANT %s ON TABLE %I.%I TO %s%s\',',
    '              v_grant.privilege_type, v_dep.schema, v_dep.name, v_grant.grantee_sql,',
    '              CASE WHEN v_grant.is_grantable THEN \' WITH GRANT OPTION\' ELSE \'\' END));',
    '        END LOOP;',
    '      END IF;',
    '    END LOOP;',
    '    FOR v_fn IN',
    '      SELECT p.oid, n.nspname AS schema, p.proname AS name, p.prokind AS kind, p.proacl AS proacl,',
    '             pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_args,',
    '             pg_catalog.pg_get_functiondef(p.oid) AS funcdef',
    '      FROM (',
    '        SELECT DISTINCT d.objid AS proc_oid',
    '        FROM pg_catalog.pg_depend d',
    '        JOIN pg_catalog.pg_type t ON t.oid = d.refobjid',
    '        WHERE d.classid = \'pg_catalog.pg_proc\'::regclass',
    '          AND d.deptype = \'n\'',
    '          AND (t.oid = ANY(v_view_reltypes) OR t.typelem = ANY(v_view_reltypes))',
    '      ) dep_procs',
    '      JOIN pg_catalog.pg_proc p ON p.oid = dep_procs.proc_oid',
    '      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace',
    '      WHERE p.prokind IN (\'f\', \'p\')',
    '    LOOP',
    '      v_captured_funcs := v_captured_funcs || jsonb_build_object(',
    '        \'schema\', v_fn.schema,',
    '        \'name\', v_fn.name,',
    '        \'kind\', CASE WHEN v_fn.kind = \'p\' THEN \'PROCEDURE\' ELSE \'FUNCTION\' END,',
    '        \'args\', v_fn.identity_args,',
    '        \'def\', v_fn.funcdef);',
    '      IF v_fn.proacl IS NOT NULL THEN',
    '        v_captured_grants := v_captured_grants || jsonb_build_object(',
    '          \'kind\', CASE WHEN v_fn.kind = \'p\' THEN \'procedure\' ELSE \'function\' END,',
    '          \'schema\', v_fn.schema,',
    '          \'name\', v_fn.name,',
    '          \'sql\', format(\'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC\',',
    '            CASE WHEN v_fn.kind = \'p\' THEN \'PROCEDURE\' ELSE \'FUNCTION\' END,',
    '            v_fn.schema, v_fn.name, v_fn.identity_args));',
    '        FOR v_grant IN',
    '          SELECT a.privilege_type, a.is_grantable,',
    '                 CASE WHEN a.grantee = 0 THEN \'PUBLIC\' ELSE quote_ident(r.rolname) END AS grantee_sql',
    '          FROM aclexplode(v_fn.proacl) a',
    '          LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee',
    '          WHERE a.grantee = 0 OR r.oid IS NOT NULL',
    '        LOOP',
    '          v_captured_grants := v_captured_grants || jsonb_build_object(',
    '            \'kind\', CASE WHEN v_fn.kind = \'p\' THEN \'procedure\' ELSE \'function\' END,',
    '            \'schema\', v_fn.schema,',
    '            \'name\', v_fn.name,',
    '            \'sql\', format(\'GRANT %s ON %s %I.%I(%s) TO %s%s\',',
    '              v_grant.privilege_type,',
    '              CASE WHEN v_fn.kind = \'p\' THEN \'PROCEDURE\' ELSE \'FUNCTION\' END,',
    '              v_fn.schema, v_fn.name, v_fn.identity_args, v_grant.grantee_sql,',
    '              CASE WHEN v_grant.is_grantable THEN \' WITH GRANT OPTION\' ELSE \'\' END));',
    '        END LOOP;',
    '      END IF;',
    '    END LOOP;',
    '  END IF;',
    '  EXECUTE format(\'DROP VIEW IF EXISTS %I.%I CASCADE\', v_target_schema, v_target_name);',
    '  EXECUTE vsql;',
    '  IF v_captured IS NOT NULL AND array_length(v_captured, 1) > 0 THEN',
    '    FOR v_n IN 1..array_length(v_captured, 1) LOOP',
    '      BEGIN',
    '        EXECUTE format(\'CREATE OR REPLACE VIEW %I.%I AS %s\',',
    '          v_captured[v_n]->>\'schema\', v_captured[v_n]->>\'name\', v_captured[v_n]->>\'def\');',
    '      EXCEPTION WHEN others THEN',
    '        RAISE WARNING \'Could not restore dependent view %.%: %\',',
    '          v_captured[v_n]->>\'schema\', v_captured[v_n]->>\'name\', SQLERRM;',
    '      END;',
    '    END LOOP;',
    '  END IF;',
    '  IF v_captured_funcs IS NOT NULL AND array_length(v_captured_funcs, 1) > 0 THEN',
    '    FOR v_n IN 1..array_length(v_captured_funcs, 1) LOOP',
    '      BEGIN',
    '        EXECUTE v_captured_funcs[v_n]->>\'def\';',
    '      EXCEPTION WHEN others THEN',
    '        RAISE WARNING \'Could not restore dependent % %.%(%): %\',',
    '          lower(v_captured_funcs[v_n]->>\'kind\'),',
    '          v_captured_funcs[v_n]->>\'schema\',',
    '          v_captured_funcs[v_n]->>\'name\',',
    '          v_captured_funcs[v_n]->>\'args\',',
    '          SQLERRM;',
    '      END;',
    '    END LOOP;',
    '  END IF;',
    '  IF v_captured_grants IS NOT NULL AND array_length(v_captured_grants, 1) > 0 THEN',
    '    FOR v_n IN 1..array_length(v_captured_grants, 1) LOOP',
    '      BEGIN',
    '        EXECUTE v_captured_grants[v_n]->>\'sql\';',
    '      EXCEPTION WHEN others THEN',
    '        RAISE WARNING \'Could not restore grant on % %.%: %\',',
    '          v_captured_grants[v_n]->>\'kind\',',
    '          v_captured_grants[v_n]->>\'schema\',',
    '          v_captured_grants[v_n]->>\'name\',',
    '          SQLERRM;',
    '      END;',
    '    END LOOP;',
    '  END IF;',
    'END;',
    '$do$;',
  ].join('\n');
}

/** Escape a string as a PG SQL literal (single-quoted, doubled quotes). */
function sqlLiteral(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}
