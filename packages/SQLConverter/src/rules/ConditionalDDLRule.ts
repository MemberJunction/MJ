/**
 * Converts T-SQL conditional DDL patterns to PostgreSQL DO blocks.
 *
 * Handles:
 *   IF NOT EXISTS (SELECT ... FROM INFORMATION_SCHEMA.COLUMNS ...)
 *   BEGIN
 *       ALTER TABLE schema.[Table] ADD ColumnName TYPE ...;
 *   END
 *
 * Converts to PG anonymous DO block:
 *   DO $$
 *   BEGIN
 *       IF NOT EXISTS (SELECT ... FROM information_schema.columns ...) THEN
 *           ALTER TABLE schema."Table" ADD COLUMN "ColumnName" TYPE ...;
 *       END IF;
 *   END $$;
 */
import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import { ConvertDropIndex } from './CreateIndexRule.js';
import { ConvertIdentifiers, RemoveCollate, ConvertCommonFunctions, RemoveNPrefix, CastBooleanInsertValues, ConvertBooleanLiteralComparisons, StripComments, ConvertObjectIdCalls, UnquoteBuiltinFunctionCalls, IsKeywordNamedColumn, TransformCodeOnly } from './ExpressionHelpers.js';
import { FoldSchemaRegistrationLiterals, FoldSchemaNameLiteral } from './InsertRule.js';

/** One migration placeholder — `${mjSchema}`, `${flyway:defaultSchema}` — as it appears in source SQL. */
const PLACEHOLDER = /\$\{[\w:.-]+\}/;

/**
 * True when the identifier is made up only of migration placeholders and plain identifier
 * characters, and so is still a legal unquoted identifier once the placeholders are substituted
 * as plain text. It must contain at least one placeholder — a purely literal name is handled by
 * the simpler check at the call site.
 */
function isPlaceholderIdentifier(name: string): boolean {
  if (!PLACEHOLDER.test(name)) return false;
  const withoutPlaceholders = name.replace(new RegExp(PLACEHOLDER, 'g'), '');
  return /^\w*$/.test(withoutPlaceholders);
}

/**
 * Lowercases the literal parts of a placeholder identifier and leaves each `${...}` verbatim —
 * the placeholder's contents name a migration variable and are matched exactly at substitution
 * time, so folding them would break the lookup. The substituted value folds on its own once the
 * identifier is emitted unquoted.
 */
function lowerCaseOutsidePlaceholders(name: string): string {
  return name.replace(
    new RegExp(`(${PLACEHOLDER.source})|([^$]+)`, 'g'),
    (match, placeholder: string | undefined) => (placeholder ? placeholder : match.toLowerCase())
  );
}

export class ConditionalDDLRule implements IConversionRule {
  Name = 'ConditionalDDLRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['CONDITIONAL_DDL'];
  Priority = 55;
  BypassSqlglot = true;
  BypassJustification = 'T-SQL IF NOT EXISTS / IF OBJECT_ID guards around DDL (CREATE INDEX, CREATE TABLE, etc.) need conversion to PG IF NOT EXISTS clauses or DO $ BEGIN ... EXCEPTION blocks. sqlglot does not perform this structural transformation.';

  PostProcess(sql: string, _originalSQL: string, context: ConversionContext): string {
    let result = sql;

    // Convert identifiers: [schema].[table] → schema."table"
    result = ConvertIdentifiers(result);

    // Convert SQL Server types to PG types
    result = this.convertTypes(result);

    // Remove COLLATE clauses
    result = RemoveCollate(result);

    // Fix INFORMATION_SCHEMA casing (PG requires lowercase)
    result = this.fixInformationSchema(result);

    // Remove N prefix from string literals
    result = RemoveNPrefix(result);

    // Convert common SQL Server functions BEFORE PascalCase quoting
    // (prevents GETUTCDATE from being quoted as "GETUTCDATE" before conversion to NOW())
    result = ConvertCommonFunctions(result);

    // Try guarded constraint drop → PG-native DROP CONSTRAINT IF EXISTS
    const dropConstraintResult = this.tryConvertGuardedDropConstraint(result);
    if (dropConstraintResult) return dropConstraintResult + '\n';

    // Try guarded default constraint add (sys.default_constraints + ADD [CONSTRAINT ...] DEFAULT ... FOR ...)
    // → PG-native idempotent ALTER TABLE ... ALTER COLUMN ... SET DEFAULT ... (#5567 item 2)
    const defaultConstraintResult = this.tryConvertConditionalDefaultConstraint(result, context);
    if (defaultConstraintResult) return defaultConstraintResult + '\n';

    // Guarded index drop → DROP INDEX IF EXISTS (issue #3166)
    const dropIndexResult = this.tryConvertGuardedDropIndex(result);
    if (dropIndexResult) return dropIndexResult + '\n';

    // Try CREATE INDEX IF NOT EXISTS pattern first (no BEGIN/END wrapper)
    const indexResult = this.tryConvertConditionalIndex(result);
    if (indexResult) return indexResult + '\n';

    // Try CREATE ROLE conditional pattern (sys.database_principals → pg_roles)
    const roleResult = this.tryConvertConditionalRole(result);
    if (roleResult) return roleResult + '\n';

    // Try CREATE SCHEMA conditional pattern (sys.schemas + EXEC('CREATE SCHEMA ...')) →
    // PG-native CREATE SCHEMA IF NOT EXISTS "X"
    const schemaResult = this.tryConvertConditionalSchema(result);
    if (schemaResult) return schemaResult + '\n';

    // Try schema-level extended property pattern (sys.extended_properties + sp_addextendedproperty
    // with @level0type = SCHEMA, no level1) → PG-native COMMENT ON SCHEMA
    const extPropResult = this.tryConvertConditionalSchemaExtendedProperty(result);
    if (extPropResult) return extPropResult + '\n';

    // IF COL_LENGTH('s.T', 'C') IS NULL → IF NOT EXISTS (<pg_attribute probe>), so the generic
    // DO-block conversion below handles it like any other missing-column guard.
    result = ConditionalDDLRule.convertColLengthGuard(result);

    // Convert IF NOT EXISTS (...) BEGIN ... END → DO $$ BEGIN IF NOT EXISTS (...) THEN ... END IF; END $$;
    result = this.convertToDoBlock(result);

    // CodeGen wraps its metadata INSERTs in IF-NOT-EXISTS guards, so the INSERT
    // lands inside the DO block above and never passes through InsertRule. Cast
    // its BIT (0/1) literals to PG boolean here using the same shared helper.
    result = CastBooleanInsertValues(result, context.TableColumns);
    // Fold mixed-case Open App schema literals in Entity."SchemaName" / SchemaInfo."Name"
    // so metadata matches PostgreSQL's folded pg_namespace.nspname (issue #5567 item 6).
    result = FoldSchemaRegistrationLiterals(result);
    // Also fold any `"BoolCol" = 0/1` comparisons (e.g. inside the IF guard or an
    // UPDATE body) to FALSE/TRUE.
    result = ConvertBooleanLiteralComparisons(result, context.TableColumns);

    return result + '\n';
  }

  /**
   * The SQL Server catalog views that identify a guard as a CONSTRAINT-existence probe.
   *
   * A guard naming one of these is asking "does this constraint exist" and nothing more, which
   * is precisely the question `DROP CONSTRAINT IF EXISTS` answers natively — so discarding it
   * loses nothing.
   */
  private static readonly CONSTRAINT_CATALOG_VIEW =
    /\bsys\.(check_constraints|key_constraints|foreign_keys|default_constraints)\b/i;

  /**
   * `sys.objects` is the GENERIC object catalog, so naming it proves nothing on its own.
   *
   * `IF EXISTS (SELECT 1 FROM sys.objects WHERE object_id = OBJECT_ID(N'[__mj].[Legacy]') AND
   * type in (N'U'))` is a TABLE-existence test — "if the legacy table is still here, drop the FK
   * that points at it" — and discarding it makes PostgreSQL drop unconditionally while SQL Server
   * does not. So a `sys.objects` guard only counts as a constraint probe when its predicate also
   * restricts to constraint object types (`C` check, `F` foreign key, `UQ` unique, `PK` primary
   * key, `D` default) or joins on `parent_object_id`, which only constraint rows carry meaningfully.
   */
  private static readonly OBJECTS_CONSTRAINT_PREDICATE =
    /\bparent_object_id\b|\btype\s*(?:=|\bIN\b)\s*\(?\s*N?'(?:C|F|UQ|PK|D)'/i;

  /** True when the guard is asking only "does this constraint exist". */
  private static isConstraintExistenceProbe(guard: string): boolean {
    if (ConditionalDDLRule.CONSTRAINT_CATALOG_VIEW.test(guard)) return true;
    return /\bsys\.objects\b/i.test(guard)
      && ConditionalDDLRule.OBJECTS_CONSTRAINT_PREDICATE.test(guard);
  }

  /**
   * Convert a guarded constraint drop to PG's native idempotent form:
   *
   *     IF EXISTS (SELECT 1 FROM sys.check_constraints cc JOIN ... WHERE cc.name = 'CK_X')
   *     BEGIN
   *         ALTER TABLE [s].[T] DROP CONSTRAINT [CK_X];
   *     END
   *
   * becomes
   *
   *     ALTER TABLE s."T" DROP CONSTRAINT IF EXISTS "CK_X";
   *
   * Only a guard that PROBES THE CATALOG for the constraint is discarded. That form exists
   * solely because SQL Server has no DROP CONSTRAINT IF EXISTS, so on PG it is redundant and
   * its joins (sys.schemas / sys.tables) have no pg_constraint analogue worth reconstructing.
   *
   * Any other predicate is a real condition and is NOT ours to throw away — a guard like
   * `IF EXISTS (SELECT 1 FROM [__mj].[Payment] WHERE [Status] = 'Legacy')` means the drop is
   * conditional on data, and discarding it makes PostgreSQL drop unconditionally while SQL
   * Server does not, diverging the two schemas with no error on either side. Gating on a
   * catalog reference mirrors what tryConvertConditionalIndex already does with `sys.indexes`.
   *
   * Returns null unless the guard is a catalog probe AND the guarded body consists solely of
   * DROP CONSTRAINT statements, so anything richer keeps falling through to the generic
   * DO-block conversion (which comments out what it cannot express).
   */
  private tryConvertGuardedDropConstraint(sql: string): string | null {
    const ifMatch = sql.match(/IF\s+EXISTS\s*\(/i);
    if (!ifMatch || ifMatch.index === undefined) return null;
    const openPos = sql.indexOf('(', ifMatch.index);
    const closePos = ConditionalDDLRule.findCloseParen(sql, openPos);
    if (closePos < 0) return null;

    const guard = sql.slice(openPos, closePos + 1);
    if (!ConditionalDDLRule.isConstraintExistenceProbe(guard)) return null;

    // Strip trailing comments first (matching tryConvertGuardedDropIndex) so a trailing
    // heading comment after `END` does not prevent matching the closing `END`.
    const body = StripComments(ConditionalDDLRule.stripTrailingComments(sql.slice(closePos + 1)))
      .replace(/^\s*BEGIN\b/i, '')
      .replace(/\bEND\s*;?\s*$/i, '');
    const statements = body.split(';').map(s => s.trim()).filter(Boolean);
    if (statements.length === 0) return null;

    const dropRe = /^ALTER\s+TABLE\s+(\S+)\s+DROP\s+CONSTRAINT\s+("?[\w]+"?)$/i;
    const converted: string[] = [];
    for (const statement of statements) {
      const m = statement.match(dropRe);
      if (!m) return null;
      const tableRef = ConditionalDDLRule.quoteTableRef(m[1]);
      const rawName = m[2].replace(/^"|"$/g, '');
      // Mixed-case constraint names get a dual-case idempotent drop so both quoted mixed-case
      // names and folded lowercase baseline constraints (`ck_*`) are cleanly removed (#6252 item 4).
      if (rawName !== rawName.toLowerCase()) {
        converted.push(
          `ALTER TABLE ${tableRef} DROP CONSTRAINT IF EXISTS "${rawName}", DROP CONSTRAINT IF EXISTS ${rawName.toLowerCase()};`
        );
      } else {
        converted.push(`ALTER TABLE ${tableRef} DROP CONSTRAINT IF EXISTS ${m[2]};`);
      }
    }
    return converted.join('\n');
  }

  /**
   * Convert a guarded default-constraint add (CodeGen's special date columns and hand-authored
   * `IF NOT EXISTS (SELECT 1 FROM sys.default_constraints ...) ALTER TABLE ... ADD [CONSTRAINT ...] DEFAULT ... FOR ...`)
   * into PG's native idempotent `ALTER TABLE s."T" ALTER COLUMN "<col>" SET DEFAULT <pg_expr>;`
   * (issue #5567 item 2). PostgreSQL has no named default constraints and `SET DEFAULT` is idempotent.
   */
  private tryConvertConditionalDefaultConstraint(sql: string, context: ConversionContext): string | null {
    const ifMatch = sql.match(/IF\s+NOT\s+EXISTS\s*\(/i);
    if (!ifMatch || ifMatch.index === undefined) return null;
    const openPos = sql.indexOf('(', ifMatch.index);
    const closePos = ConditionalDDLRule.findCloseParen(sql, openPos);
    if (closePos < 0) return null;

    const guard = sql.slice(openPos, closePos + 1);
    if (!/\bsys\.default_constraints\b/i.test(guard)) return null;

    const body = StripComments(ConditionalDDLRule.stripTrailingComments(sql.slice(closePos + 1)))
      .replace(/^\s*BEGIN\b/i, '')
      .replace(/\bEND\s*;?\s*$/i, '');
    const statements = body.split(';').map(s => s.trim()).filter(Boolean);
    if (statements.length === 0) return null;

    const addDefaultRe = /^ALTER\s+TABLE\s+(\S+)\s+ADD\s+(?:CONSTRAINT\s+"?[\w]+"?\s+)?DEFAULT\s+([\s\S]+?)\s+FOR\s+("?[\w]+"?)$/i;
    const converted: string[] = [];
    for (const statement of statements) {
      const m = statement.match(addDefaultRe);
      if (!m) return null;
      const tableRef = ConditionalDDLRule.quoteTableRef(m[1]);
      const colName = m[3].replace(/^"|"$/g, '');
      let expr = ConditionalDDLRule.stripBalancedOuterParens(m[2].trim());
      // Coerce SQL Server BIT default 0/1 to PG FALSE/TRUE when column is known BOOLEAN
      const tableName = tableRef.split('.').pop()?.replace(/^"|"$/g, '').toLowerCase() ?? '';
      const colType = context.TableColumns.get(tableName)?.get(colName.toLowerCase());
      if (colType?.toUpperCase() === 'BOOLEAN' && (expr === '0' || expr === '1')) {
        expr = expr === '1' ? 'TRUE' : 'FALSE';
      }
      converted.push(`ALTER TABLE ${tableRef} ALTER COLUMN "${colName}" SET DEFAULT ${expr};`);
    }
    return converted.join('\n');
  }

  /** Quote an unquoted PascalCase table name in a schema-qualified or bare table reference. */
  private static quoteTableRef(ref: string): string {
    const dotIdx = ref.lastIndexOf('.');
    if (dotIdx >= 0) {
      const schemaPart = ref.slice(0, dotIdx);
      const tablePart = ref.slice(dotIdx + 1);
      if (!tablePart.startsWith('"') && /^[A-Za-z_]\w*$/.test(tablePart) && /[A-Z]/.test(tablePart)) {
        return `${schemaPart}."${tablePart}"`;
      }
      return ref;
    }
    if (!ref.startsWith('"') && /^[A-Za-z_]\w*$/.test(ref) && /[A-Z]/.test(ref)) {
      return `"${ref}"`;
    }
    return ref;
  }

  /** Strip balanced outer wrapping parentheses, e.g. `((NOW()))` → `NOW()`. */
  private static stripBalancedOuterParens(expr: string): string {
    let s = expr.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
      const close = ConditionalDDLRule.findCloseParen(s, 0);
      if (close !== s.length - 1) break;
      s = s.slice(1, -1).trim();
    }
    return s;
  }

  /**
   * `IF EXISTS (SELECT … FROM sys.indexes …) [BEGIN] DROP INDEX x ON t [END]` →
   * `DROP INDEX IF EXISTS <schema>."x";`. The PostgreSQL form is already idempotent, so the guard
   * is dropped, whatever it probes. Null unless every body statement is an index drop.
   */
  private tryConvertGuardedDropIndex(sql: string): string | null {
    const ifMatch = sql.match(/^\s*IF\s+EXISTS\s*\(/i);
    if (!ifMatch || ifMatch.index === undefined) return null;
    const openPos = sql.indexOf('(', ifMatch.index);
    const closePos = ConditionalDDLRule.findCloseParen(sql, openPos);
    if (closePos < 0) return null;

    // Trailing comments first: a batch that runs on into the next statement's heading comment
    // (`END\n-- 2b. Drop …`) otherwise keeps its END, and the body no longer reads as drops.
    const body = ConditionalDDLRule.stripTrailingComments(sql.slice(closePos + 1))
      .replace(/^\s*BEGIN\b/i, '').replace(/\bEND\s*;?\s*$/i, '');
    const statements = body.split(';').map(s => s.trim()).filter(Boolean);
    if (statements.length === 0) return null;
    const converted = statements.map(s => ConvertDropIndex(s));
    if (converted.some(c => c === null)) return null;
    return converted.join('\n');
  }

  /** Convert IF NOT EXISTS (sys.indexes...) CREATE INDEX → CREATE INDEX IF NOT EXISTS */
  private tryConvertConditionalIndex(sql: string): string | null {
    if (!/sys\.indexes/i.test(sql)) return null;

    // Find the outer closing paren of IF NOT EXISTS (...) using depth counting
    const ifMatch = sql.match(/IF\s+NOT\s+EXISTS\s*\(/i);
    if (!ifMatch || ifMatch.index === undefined) return null;
    const openPos = sql.indexOf('(', ifMatch.index);
    const closePos = ConditionalDDLRule.findCloseParen(sql, openPos);
    if (closePos < 0) return null;

    // The text after the condition should contain CREATE INDEX
    // (with optional BEGIN...END wrapper)
    let rest = sql.slice(closePos + 1);
    rest = rest.replace(/^\s*\n\s*BEGIN\s*\n/i, '\n').replace(/\s*\bEND\b\s*;?\s*$/i, '');
    const createMatch = rest.match(
      /^\s*(CREATE\s+(?:UNIQUE\s+)?(?:NONCLUSTERED\s+)?INDEX)\s+(\S+)\s+ON\s+(\S+)\s*\(([^)]+)\)(\s+WHERE\s+[^;]+)?\s*;?/i
    );
    if (!createMatch) return null;

    const keyword = createMatch[1].replace(/\bNONCLUSTERED\s+/i, '');
    const indexName = createMatch[2].replace(/^\[|\]$/g, '').replace(/^"|"$/g, '');
    const tableName = createMatch[3];
    // Quote PascalCase column names in the column list
    const columns = createMatch[4].split(',').map(c => {
      const t = c.trim();
      if (t.startsWith('"') || !t) return c;
      if (/[A-Z]/.test(t) && /^[A-Za-z_]\w*$/.test(t)) return c.replace(t, `"${t}"`);
      return c;
    }).join(',');
    // Quote PascalCase identifiers in the WHERE clause
    const whereClause = createMatch[5]
      ? this.quotePascalCaseIdentifiers(createMatch[5].trim())
      : '';

    return `${keyword} IF NOT EXISTS "${indexName}" ON ${tableName} (${columns})${whereClause ? ' ' + whereClause : ''};`;
  }

  /** Find matching close paren at depth 0, respecting string literals and comments */
  private static findCloseParen(sql: string, openPos: number): number {
    let depth = 0;
    let inString = false;
    for (let i = openPos; i < sql.length; i++) {
      // Skip -- line comments (they may contain apostrophes like "we're")
      if (!inString && sql[i] === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
        const lineEnd = sql.indexOf('\n', i);
        if (lineEnd < 0) return -1; // comment runs to end of text
        i = lineEnd; // will be incremented by the loop
        continue;
      }
      // Skip /* block comments */
      if (!inString && sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
        const blockEnd = sql.indexOf('*/', i + 2);
        if (blockEnd < 0) return -1;
        i = blockEnd + 1; // skip past */
        continue;
      }
      if (sql[i] === "'") {
        if (inString) {
          if (i + 1 < sql.length && sql[i + 1] === "'") {
            i++; // skip escaped quote
            continue;
          }
          inString = false;
        } else {
          inString = true;
        }
        continue;
      }
      if (inString) continue;
      if (sql[i] === '(') depth++;
      else if (sql[i] === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  /** Convert CREATE ROLE (with or without IF NOT EXISTS wrapper) to PG-compatible DO block.
   *  Handles both:
   *   - Bare: CREATE ROLE role_name;
   *   - Wrapped: IF NOT EXISTS (... sys.database_principals ...) CREATE ROLE role_name; */
  private tryConvertConditionalRole(sql: string): string | null {
    // Strip comments before matching to avoid matching role keywords inside comments
    // (e.g., "Create Role and Grant Permissions" in a comment would match "and" as role name)
    const stripped = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
    // Accept [bracket], "quoted", or bare role names. SS emits the AUTHORIZATION
    // clause (e.g. CREATE ROLE [cdp_BI] AUTHORIZATION [db_securityadmin]) which PG
    // has no equivalent for — we capture only the name and drop the rest.
    const roleMatch = stripped.match(/CREATE\s+ROLE\s+(?:\[([^\]]+)\]|"([^"]+)"|(\w+))/i);
    if (!roleMatch) return null;
    const bareRoleName = roleMatch[1] || roleMatch[2] || roleMatch[3];
    const roleName = `"${bareRoleName}"`;
    return [
      'DO $$',
      'BEGIN',
      `    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${bareRoleName}') THEN`,
      `        CREATE ROLE ${roleName};`,
      '    END IF;',
      'END $$;',
    ].join('\n');
  }

  /** Convert IF NOT EXISTS (sys.schemas WHERE name = 'X') ... EXEC('CREATE SCHEMA [X]')
   *  to PG-native CREATE SCHEMA IF NOT EXISTS "X".
   *
   *  Source pattern (T-SQL):
   *      IF NOT EXISTS (SELECT * FROM sys.schemas WHERE name = '__mj_UDT')
   *      BEGIN
   *          EXEC('CREATE SCHEMA [__mj_UDT]')
   *      END
   *
   *  Target output (PG):
   *      CREATE SCHEMA IF NOT EXISTS "__mj_UDT";
   *
   *  Notes: ConditionalDDLRule's PostProcess runs convertIdentifiers() before this method,
   *  so by the time we see the SQL the [brackets] have already become double-quotes —
   *  we still strip both to be defensive against pattern variants.
   */
  private tryConvertConditionalSchema(sql: string): string | null {
    // Must reference sys.schemas in the IF NOT EXISTS condition AND have a CREATE SCHEMA inside
    if (!/sys\.schemas/i.test(sql)) return null;
    if (!/CREATE\s+SCHEMA\b/i.test(sql)) return null;

    // Extract the schema name from CREATE SCHEMA — handles both [X], "X", and bare X.
    // EXEC('CREATE SCHEMA [X]') after PostProcess identifier conversion may already be
    // EXEC('CREATE SCHEMA "X"'), so accept either bracket or quote forms.
    //
    // Match against the COMMENT-STRIPPED batch. A migration that explains itself above the
    // statement ("-- ... the guarded CREATE SCHEMA form ...") otherwise has its prose matched
    // first, and the rule emits a schema named after a word in the comment while the real
    // statement is dropped — creating a phantom schema and silently omitting the one every
    // table below it depends on.
    const schemaMatch = StripComments(sql).match(
      /CREATE\s+SCHEMA\s+(?:\[([^\]]+)\]|"([^"]+)"|(\w+))/i);
    if (!schemaMatch) return null;
    const schemaName = schemaMatch[1] || schemaMatch[2] || schemaMatch[3];
    if (!schemaName) return null;

    // Emit the name UNQUOTED so PostgreSQL folds it to lowercase.
    //
    // Every reference to this schema is emitted unquoted too — convertIdentifiers turns
    // `[Schema].[Name]` into `Schema."Name"`, leaving the schema bare — so a quoted CREATE here
    // produces a case-preserved schema that none of those references resolve to. In practice the
    // migration set then creates BOTH: `__mj_BizAppsSecureMessaging` from this line and
    // `__mj_bizappssecuremessaging` from an unquoted CREATE elsewhere, with the tables landing in
    // one and an arbitrary subset of references pointing at the other.
    //
    // Lowercase is the correct target: it is what MJ's PostgreSQL CodeGen emits and what a live
    // MJ PostgreSQL database holds. A name that is not a plain identifier still has to be quoted,
    // since it cannot survive unquoted at all.
    //
    // A name built from a migration placeholder — `[${mjSchema}_BizAppsCommon]`, how an open app
    // names a sibling app's schema — also has to come out unquoted: convertIdentifiers deliberately
    // leaves placeholder schema REFERENCES unquoted, so quoting the CREATE reproduces defect 6 for
    // exactly the case the placeholder exists to serve. The placeholder is substituted as plain
    // text at apply time, so `${mjSchema}_BizAppsCommon` becomes `__mj_BizAppsCommon` unquoted and
    // folds to `__mj_bizappscommon` — the same thing every reference to it folds to.
    //
    // A schema with a RUNTIME producer is EXEMPT from the fold, because folding it here puts the
    // two producers in disagreement and the runtime is the one a migration cannot correct.
    // `__mj_UDT` is the whole of that set: `UDT_SCHEMA_NAME` in `AI/DatabaseDesigner/core` is the
    // mixed-case literal, and every path that emits it quotes it — `CreateSchemaDDL`,
    // `QuoteSchema`, and the schema-builder's `QuotePostgres` — so a live database holds
    // `"__mj_UDT"` case-preserved and the Database Designer creates its tables there. Folding the
    // CREATE would leave the Designer writing into a schema no migration made, and CodeGen's
    // `vwSQLTablesAndEntities` joins `nspname = e."SchemaName"` case-sensitively, so metadata
    // saying `__mj_UDT` would stop matching a folded `__mj_udt` and orphan every UDT entity from
    // its table. Verified against the shipped corpus: `migrations-pg/` contains not one unquoted
    // `__mj_udt` reference — all 272 other occurrences of the name are prose or JSON string
    // content — so nothing in the migration set wants the folded spelling either.
    const RUNTIME_CREATED_SCHEMAS = new Set(['__mj_UDT']);
    if (RUNTIME_CREATED_SCHEMAS.has(schemaName)) {
      return `CREATE SCHEMA IF NOT EXISTS "${schemaName}";`;
    }
    const literalOnly = /^[A-Za-z_]\w*$/.test(schemaName);
    if (literalOnly) return `CREATE SCHEMA IF NOT EXISTS ${schemaName.toLowerCase()};`;
    if (isPlaceholderIdentifier(schemaName)) {
      return `CREATE SCHEMA IF NOT EXISTS ${lowerCaseOutsidePlaceholders(schemaName)};`;
    }
    // Anything else cannot survive unquoted at all, so it stays quoted.
    return `CREATE SCHEMA IF NOT EXISTS "${schemaName}";`;
  }

  /** Convert IF NOT EXISTS (sys.extended_properties ...) ... EXEC sp_addextendedproperty
   *  with @level0type = 'SCHEMA' (no level1) to PG-native COMMENT ON SCHEMA.
   *
   *  Source pattern (T-SQL):
   *      IF NOT EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 3 AND ...)
   *      BEGIN
   *          EXEC sp_addextendedproperty
   *              @name = N'MS_Description',
   *              @value = N'description text',
   *              @level0type = N'SCHEMA',
   *              @level0name = N'__mj_UDT'
   *      END
   *
   *  Target output (PG):
   *      COMMENT ON SCHEMA "__mj_UDT" IS 'description text';
   *
   *  Note: the existing ExtendedPropertyRule handles TABLE/VIEW/COLUMN-level properties
   *  but assumes a non-empty @level1type. Schema-level properties (level0 only) need
   *  their own conversion. We emit COMMENT ON SCHEMA which is idempotent in PG, so the
   *  IF NOT EXISTS guard is unnecessary on the target side.
   */
  private tryConvertConditionalSchemaExtendedProperty(sql: string): string | null {
    // Must reference sys.extended_properties AND sp_addextendedproperty
    if (!/sys\.extended_properties/i.test(sql)) return null;
    if (!/sp_addextendedproperty/i.test(sql)) return null;
    // Must be a schema-level property (level0 = SCHEMA, no level1)
    if (!/@level0type\s*=\s*N?'SCHEMA'/i.test(sql)) return null;
    if (/@level1type\s*=/i.test(sql)) return null; // not schema-level if level1 is set

    // Extract @value (handles N'...' and '...', with '' for escaped single-quote inside).
    // Use a greedy alternation so that '' pairs are consumed as escapes rather than
    // treated as the terminator. Lazy * here would stop at the first ' of an escape.
    const valueMatch = sql.match(/@value\s*=\s*N?'((?:''|[^'])*)'/i);
    if (!valueMatch) return null;
    const rawValue = valueMatch[1];

    // Extract @level0name — the schema name
    const schemaMatch = sql.match(/@level0name\s*=\s*N?'([^']+)'/i);
    if (!schemaMatch) return null;
    const schemaName = schemaMatch[1];

    // Convert SS-style escaped quotes ('') to single quotes, then re-escape for PG
    const value = rawValue.replace(/''/g, "'");
    const pgValue = value.replace(/'/g, "''");

    return `COMMENT ON SCHEMA "${schemaName}" IS '${pgValue}';`;
  }

  private convertToDoBlock(sql: string): string {
    // Find the IF NOT EXISTS opening paren using depth-counting
    const ifMatch = sql.match(/IF\s+NOT\s+EXISTS\s*\(/i);
    if (!ifMatch || ifMatch.index === undefined) {
      const commented = sql.split('\n').map(l => `-- ${l}`).join('\n');
      return `-- SKIPPED: conditional DDL (auto-conversion not supported)\n${commented}\n`;
    }

    const openPos = sql.indexOf('(', ifMatch.index);
    const closePos = ConditionalDDLRule.findCloseParen(sql, openPos);
    if (closePos < 0) {
      const commented = sql.split('\n').map(l => `-- ${l}`).join('\n');
      return `-- SKIPPED: conditional DDL (auto-conversion not supported)\n${commented}\n`;
    }

    // Extract condition (inside the outer parens)
    let condition = sql.substring(openPos + 1, closePos).trim();

    // Get text after the closing paren — look for BEGIN...END or single statement
    const rest = sql.slice(closePos + 1);

    // Find BEGIN (may be on same line or next line)
    const beginMatch = rest.match(/^\s*BEGIN\b/i);
    let body: string;

    if (beginMatch) {
      // Block form: IF NOT EXISTS (...) BEGIN ... END
      // Strip all trailing comments and whitespace before matching END
      const afterBegin = rest.slice(beginMatch[0].length);
      const stripped = ConditionalDDLRule.stripTrailingComments(afterBegin);
      const endMatch = stripped.match(/\bEND\b\s*;?\s*$/i);
      if (!endMatch || endMatch.index === undefined) {
        const commented = sql.split('\n').map(l => `-- ${l}`).join('\n');
        return `-- SKIPPED: conditional DDL (auto-conversion not supported)\n${commented}\n`;
      }
      body = stripped.slice(0, endMatch.index).trim().replace(/;\s*$/, '');
    } else {
      // Single-statement form: IF NOT EXISTS (...) <statement>;
      // Strip all trailing comments and whitespace before extracting body
      const stripped = ConditionalDDLRule.stripTrailingComments(rest);
      body = stripped.trim().replace(/;\s*$/, '');
      if (!body) {
        const commented = sql.split('\n').map(l => `-- ${l}`).join('\n');
        return `-- SKIPPED: conditional DDL (auto-conversion not supported)\n${commented}\n`;
      }
    }

    // Translate SQL Server constraint catalog views (sys.key_constraints,
    // sys.check_constraints, sys.foreign_keys) into PG's pg_constraint before
    // PascalCase quoting — these idempotency guards have no direct PG catalog
    // equivalent and would otherwise reference a non-existent relation.
    condition = this.convertConstraintCatalogCondition(condition);

    // A guarded block can itself hold guarded blocks (IF NOT EXISTS (...) BEGIN INSERT ... END;),
    // which are T-SQL control flow inside the PL/pgSQL body unless converted too.
    body = ConditionalDDLRule.convertNestedIfBlocks(body);

    // PostgreSQL has no named default constraints: strip inline `CONSTRAINT DF_...` before DEFAULT
    // and rewrite any `ALTER TABLE ... ADD [CONSTRAINT ...] DEFAULT <expr> FOR <col>` in the body
    // to `ALTER TABLE ... ALTER COLUMN "<col>" SET DEFAULT <expr>` (#5567 item 2).
    body = body.replace(/\bCONSTRAINT\s+"?[\w]+"?\s+(?=DEFAULT\b)/gi, '');
    body = body.replace(
      /\b(ALTER\s+TABLE\s+\S+)\s+ADD\s+(?:CONSTRAINT\s+"?[\w]+"?\s+)?DEFAULT\s+([\s\S]+?)\s+FOR\s+("?[\w]+"?)(?=\s*(?:;|$|\n))/gi,
      (_m, tableClause: string, expr: string, col: string) => {
        const cleanCol = col.replace(/^"|"$/g, '');
        const cleanExpr = ConditionalDDLRule.stripBalancedOuterParens(expr.trim());
        return `${tableClause} ALTER COLUMN "${cleanCol}" SET DEFAULT ${cleanExpr}`;
      }
    );

    // Quote PascalCase column names that aren't already quoted, then undo the quoting for
    // built-in function calls (UPPER, LTRIM, LEN, ...) the keyword list does not cover.
    condition = UnquoteBuiltinFunctionCalls(this.quoteColumnNames(condition));
    body = UnquoteBuiltinFunctionCalls(this.quoteColumnNames(body));

    // Align SchemaInfo."Name" / Entity."SchemaName" guard checks with folded registration INSERTs (#5567 item 6)
    condition = ConditionalDDLRule.foldSchemaGuardLiterals(condition);

    // Indent the condition lines
    const condLines = condition.split('\n').map(l => '        ' + l.trim()).join('\n');
    // Indent the body lines
    const bodyLines = body.split('\n').map(l => '        ' + l.trim()).join('\n');

    return [
      'DO $$',
      'BEGIN',
      '    IF NOT EXISTS (',
      condLines,
      '    ) THEN',
      bodyLines + ';',
      '    END IF;',
      'END $$;',
    ].join('\n');
  }

  /**
   * Convert nested T-SQL `IF [NOT] EXISTS (...) BEGIN ... END[;]` blocks in a DO-block body to
   * PL/pgSQL `IF [NOT] EXISTS (...) THEN ... END IF;`, innermost content included. A block whose
   * BEGIN/END cannot be matched is left as it was.
   */
  private static convertNestedIfBlocks(body: string): string {
    const ifRe = /\bIF\s+(?:NOT\s+)?EXISTS\s*\(/gi;
    let out = '';
    let pos = 0;
    for (let m = ifRe.exec(body); m; m = ifRe.exec(body)) {
      const close = ConditionalDDLRule.findCloseParen(body, m.index + m[0].length - 1);
      const begin = close < 0 ? null : body.slice(close + 1).match(/^\s*BEGIN\b/i);
      if (close < 0 || !begin) continue;
      const innerStart = close + 1 + begin[0].length;
      const endPos = ConditionalDDLRule.findMatchingEnd(body, innerStart);
      if (endPos < 0) continue;
      const inner = ConditionalDDLRule.convertNestedIfBlocks(body.slice(innerStart, endPos).trim()).replace(/;?\s*$/, ';');
      const afterEnd = body.slice(endPos + 3).match(/^\s*;?/)?.[0] ?? '';
      out += body.slice(pos, close + 1) + ' THEN\n' + inner + '\nEND IF;';
      pos = endPos + 3 + afterEnd.length;
      ifRe.lastIndex = pos;
    }
    return out + body.slice(pos);
  }

  /**
   * Position of the END closing a BEGIN whose body starts at `from`, counting nested BEGIN and CASE
   * (both closed by END) and skipping string literals and comments; -1 if unbalanced.
   */
  private static findMatchingEnd(sql: string, from: number): number {
    const code = sql.slice(from).replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (t) => ' '.repeat(t.length));
    let depth = 1;
    for (const m of code.matchAll(/\b(BEGIN|CASE|END)\b/gi)) {
      depth += m[1].toUpperCase() === 'END' ? -1 : 1;
      if (depth === 0) return from + (m.index ?? 0);
    }
    return -1;
  }

  /**
   * Rewrite SQL Server's missing-column probe to a PostgreSQL catalog check:
   *
   *     IF COL_LENGTH('schema.Table', 'Column') IS NULL
   *
   * becomes
   *
   *     IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('schema."Table"')
   *                    AND attname = 'Column' AND NOT attisdropped)
   *
   * `to_regclass` resolves the table the way the converted DDL names it (schema unquoted and folded,
   * table name case-sensitive), so the probe finds exactly the table the guarded ALTER targets.
   * `IS NOT NULL` (drop-if-present) becomes `IF NOT EXISTS (SELECT 1 WHERE NOT EXISTS (<probe>))`.
   */
  private static convertColLengthGuard(sql: string): string {
    return sql.replace(
      /\bIF\s+COL_LENGTH\s*\(\s*N?'([^']+)'\s*,\s*N?'([^']+)'\s*\)\s*IS\s+(NOT\s+)?NULL\b/i,
      (_m, table: string, column: string, not: string | undefined) => {
        const regclass = ConvertObjectIdCalls(`OBJECT_ID('${table}')`);
        const col = column.replace(/^\[(.*)\]$/, '$1').replace(/'/g, "''");
        const probe = `SELECT 1 FROM pg_attribute WHERE attrelid = ${regclass} AND attname = '${col}' AND NOT attisdropped`;
        // IS NOT NULL (the column exists) is spelled as a double negative so it takes the same
        // IF NOT EXISTS path as the add-if-missing form.
        return not ? `IF NOT EXISTS (SELECT 1 WHERE NOT EXISTS (${probe}))` : `IF NOT EXISTS (${probe})`;
      }
    );
  }

  /**
   * Repeatedly strip trailing block comments, line comments, and dashed
   * separator lines from the end of a SQL string until only code remains.
   */
  private static stripTrailingComments(sql: string): string {
    let s = sql;
    let prev = '';
    while (s !== prev) {
      prev = s;
      s = s.trimEnd();
      // Strip trailing line comments (-- ...)
      s = s.replace(/--[^\n]*$/g, '').trimEnd();
      // Strip trailing block comments (/* ... */)
      s = s.replace(/\/\*[\s\S]*?\*\/\s*$/g, '').trimEnd();
      // Strip trailing dashed separator lines (--------...)
      s = s.replace(/-{3,}\s*$/g, '').trimEnd();
    }
    return s;
  }

  /** SQL keywords that should NOT be quoted by quoteColumnNames */
  private static readonly SQL_KEYWORDS = new Set([
    'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'NULL', 'IN', 'IS',
    'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'ALTER', 'TABLE',
    'ADD', 'COLUMN', 'DEFAULT', 'CONSTRAINT', 'CHECK', 'PRIMARY', 'KEY',
    'FOREIGN', 'REFERENCES', 'UNIQUE', 'INDEX', 'ON', 'AS', 'BEGIN', 'END',
    'IF', 'THEN', 'ELSE', 'EXISTS', 'CREATE', 'DROP', 'TRUE', 'FALSE',
    'VARCHAR', 'TEXT', 'UUID', 'BOOLEAN', 'INTEGER', 'BIGINT', 'SMALLINT',
    'TIMESTAMPTZ', 'BYTEA', 'REAL', 'NUMERIC', 'DOUBLE', 'XML',
    'CHAR', 'LIKE', 'SIMILAR', 'TO', 'WITH', 'NOCHECK', 'DEFERRABLE',
    'INITIALLY', 'DEFERRED', 'CASCADE', 'RESTRICT', 'VALID', 'GRANT',
    'EXECUTE', 'FUNCTION', 'PROCEDURE', 'VIEW', 'TRIGGER', 'SCHEMA',
    'DO', 'DECLARE', 'RETURN', 'RETURNS', 'LANGUAGE', 'PLPGSQL',
    'COMMENT', 'RAISE', 'NOTICE', 'EXCEPTION', 'PERFORM', 'NEW', 'OLD',
    'FOR', 'EACH', 'ROW', 'AFTER', 'BEFORE', 'INSTEAD', 'OF',
    'GENERATED', 'BY', 'IDENTITY', 'SERIAL', 'REPLACE',
    'ASC', 'DESC', 'ORDER', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET',
    'INNER', 'LEFT', 'RIGHT', 'OUTER', 'JOIN', 'CROSS', 'FULL',
    'UNION', 'ALL', 'DISTINCT', 'BETWEEN', 'CASE', 'WHEN', 'COALESCE',
    'CAST', 'MAX', 'MIN', 'COUNT', 'SUM', 'AVG', 'NOW', 'CURRENT_USER',
    'LOWER', 'UPPER', 'INFORMATION_SCHEMA', 'NONCLUSTERED', 'CLUSTERED',
  ]);

  /**
   * Quote PascalCase identifiers that aren't SQL keywords or already quoted.
   * CRITICAL: Skips content inside single-quoted string literals to avoid
   * corrupting UUID hex segments (e.g. 'AF4C' in '...-AF4C-...').
   */
  private quoteColumnNames(sql: string): string {
    // Split SQL into alternating non-string / string-literal segments
    const segments: string[] = [];
    let current = '';
    let inString = false;

    for (let i = 0; i < sql.length; i++) {
      if (sql[i] === "'") {
        if (inString) {
          if (i + 1 < sql.length && sql[i + 1] === "'") {
            current += "''";
            i++;
            continue;
          }
          current += "'";
          segments.push(current);
          current = '';
          inString = false;
        } else {
          segments.push(current);
          current = "'";
          inString = true;
        }
      } else {
        current += sql[i];
      }
    }
    if (current) segments.push(current);

    // Apply quoting only to non-string segments
    return segments.map(seg => {
      if (seg.startsWith("'")) return seg; // String literal — don't touch
      return this.quotePascalCaseIdentifiers(seg);
    }).join('');
  }

  /** Quote standalone PascalCase words (and __mj_ special columns) that aren't SQL keywords and aren't already quoted */
  private quotePascalCaseIdentifiers(sql: string): string {
    let result = sql.replace(/(?<!")(?<!\w)([A-Z]\w*)(?!")(?!\w)/g, (match, word: string, offset: number, whole: string) => {
      if (ConditionalDDLRule.SQL_KEYWORDS.has(word.toUpperCase()) && !IsKeywordNamedColumn(word, whole, offset)) return match;
      return `"${word}"`;
    });
    // Quote unquoted __mj_ special column names (e.g. __mj_CreatedAt, __mj_UpdatedAt)
    // but NOT schema qualifiers followed by `.` (e.g. __mj_BizAppsCommon."Table").
    result = result.replace(/(?<!")\b(__mj_[A-Za-z]\w*)\b(?!")(?!\s*\.)/g, '"$1"');
    return result;
  }

  /**
   * Fold mixed-case Open App schema literals in `IF NOT EXISTS` guards probing `SchemaInfo` (`"Name"`)
   * or `Entity` (`"SchemaName"`) so the guard matches the folded INSERT (issue #5567 item 6).
   */
  private static foldSchemaGuardLiterals(condition: string): string {
    if (/\bFROM\s+(?:(?:"[^"]+"|\$\{[\w:.-]+\}|\w+)\.)?"?SchemaInfo"?\b/i.test(condition)) {
      return condition.replace(
        /("(?:SchemaName|Name)"\s*=\s*)'([^']*)'/gi,
        (_m, prefix: string, val: string) => `${prefix}'${FoldSchemaNameLiteral(val)}'`
      );
    }
    if (/\bFROM\s+(?:(?:"[^"]+"|\$\{[\w:.-]+\}|\w+)\.)?"?Entity"?\b/i.test(condition)) {
      return condition.replace(
        /("SchemaName"\s*=\s*)'([^']*)'/gi,
        (_m, prefix: string, val: string) => `${prefix}'${FoldSchemaNameLiteral(val)}'`
      );
    }
    return condition;
  }

  /**
   * Convert T-SQL constraint-catalog existence checks to PG's pg_constraint.
   *
   * SQL Server exposes constraints through several catalog views — sys.key_constraints
   * (PK/UNIQUE), sys.check_constraints (CHECK), and sys.foreign_keys (FK) — each keyed
   * by a `name` column. PostgreSQL stores all of them in a single pg_constraint catalog
   * keyed by `conname`. So an idempotency guard like:
   *
   *     SELECT 1 FROM sys.key_constraints WHERE name = 'UQ_Foo'
   *
   * becomes:
   *
   *     SELECT 1 FROM pg_constraint WHERE LOWER(conname) = LOWER('UQ_Foo')
   *
   * Comparisons use LOWER() so mixed-case lookups also match folded lowercase baseline
   * constraint names (issue #6252 item 4). Returns the condition unchanged if none of
   * the constraint catalogs are referenced.
   */
  private convertConstraintCatalogCondition(condition: string): string {
    if (!/\bsys\.(key_constraints|check_constraints|foreign_keys)\b/i.test(condition)) {
      return condition;
    }
    let result = condition.replace(
      /\bsys\.(key_constraints|check_constraints|foreign_keys)\b/gi,
      'pg_constraint'
    );
    // Map the SS catalog's `name` column to pg_constraint's `conname`. Only the
    // bare `name` identifier (not part of a larger word, not already prefixed)
    // is rewritten.
    result = result.replace(/(?<![\w.])name\b/gi, 'conname');
    // Case-insensitive comparison on conname so baseline lowercase names match (#6252 item 4)
    result = result.replace(
      /\b((?:\w+\.)?conname)\s*(=|LIKE)\s*'([^']*)'/gi,
      (_m, colExpr: string, op: string, val: string) => `LOWER(${colExpr}) ${op.toUpperCase()} LOWER('${val}')`
    );
    // `parent_object_id = OBJECT_ID('schema.Table')` scopes the probe to one table; pg_constraint
    // keys that as `conrelid`, which compares directly with the regclass `to_regclass` returns.
    result = result.replace(/(?<![\w.])parent_object_id\b/gi, 'conrelid');
    result = ConvertObjectIdCalls(result);
    return result;
  }

  private convertTypes(sql: string): string {
    // Code-only so SQL Server type names inside string literals ('nvarchar', 'bit',
    // 'uniqueidentifier', 'datetime', etc.) survive byte-for-byte (#5567 item 3).
    return TransformCodeOnly(sql, (code) => {
      code = code.replace(/\bNVARCHAR\s*\(\s*MAX\s*\)/gi, 'TEXT');
      code = code.replace(/\bNVARCHAR\s*\(\s*(\d+)\s*\)/gi, 'VARCHAR($1)');
      code = code.replace(/\bVARCHAR\s*\(\s*MAX\s*\)/gi, 'TEXT');
      code = code.replace(/\bUNIQUEIDENTIFIER\b/gi, 'UUID');
      code = code.replace(/(?<![\w"])BIT(?![\w"])/gi, 'BOOLEAN');
      code = code.replace(/\bDATETIMEOFFSET\b(?:\s*\(\s*\d+\s*\))?/gi, 'TIMESTAMPTZ');
      code = code.replace(/\bDATETIME2?\b(?:\s*\(\s*\d+\s*\))?/gi, 'TIMESTAMPTZ');
      code = code.replace(/\bTINYINT\b/gi, 'SMALLINT');
      code = code.replace(/\bIMAGE\b/gi, 'BYTEA');
      return code;
    });
  }

  private fixInformationSchema(sql: string): string {
    sql = sql.replace(/"?INFORMATION_SCHEMA"?\./gi, 'information_schema.');
    sql = sql.replace(/information_schema\."COLUMNS"/gi, 'information_schema.columns');
    sql = sql.replace(/information_schema\."TABLES"/gi, 'information_schema.tables');
    sql = sql.replace(/"TABLE_SCHEMA"/g, 'table_schema');
    sql = sql.replace(/"TABLE_NAME"/g, 'table_name');
    sql = sql.replace(/"COLUMN_NAME"/g, 'column_name');
    sql = sql.replace(/"TABLE_CATALOG"/g, 'table_catalog');
    sql = sql.replace(/"DATA_TYPE"/g, 'data_type');
    return sql;
  }
}
