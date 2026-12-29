import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import {
  ConvertIdentifiers, RemoveNPrefix, RemoveCollate, ConvertCastTypes,
  QuotePascalCaseIdentifiers, ConvertCommonFunctions, ConvertStringConcat,
  ConvertCharIndex, ConvertStuff, ConvertConvertFunction, ConvertIIF, ConvertTopToLimit,
  TransformCodeOnly, CastBooleanInsertValues, ConvertJsonFunctions,
  ConvertBooleanLiteralComparisons,
  EscapeRegExp, NeedsHandAuthoring, StripComments,
  AddRecursiveToSelfReferencingCtes, HasTryConvert,
} from './ExpressionHelpers.js';

/**
 * A table reference in a FROM / JOIN: `schema."Table"`, `"Table"` or a bare word. The schema may be
 * an unresolved Flyway placeholder (`${mjSchema}`, `${flyway:defaultSchema}`), which Open App
 * migrations use for core tables; without it the UPDATE-alias rewrite gave up and left T-SQL's
 * `UPDATE ta SET … FROM t ta JOIN …` in the output (issue #5799).
 */
const TABLE_REF = String.raw`(?:(?:\$\{[\w:]+\}|\w+)\.)?"[^"]+"|\w+`;
const QUALIFIED_TABLE_REF = String.raw`(?:\$\{[\w:]+\}|\w+)\."[^"]+"`;

/** Strip trailing comments (both line -- and block /* *‌/) from a SQL string.
 *  Returns the bare SQL and the stripped comment text separately. */
function stripTrailingComments(input: string): { sql: string; comments: string } {
  let s = input.trimEnd();
  const commentParts: string[] = [];

  // Iteratively strip trailing block comments then line comments
  let changed = true;
  while (changed) {
    changed = false;
    // Block comment at the end: /* ... */
    const blockMatch = s.match(/(\s*\/\*[\s\S]*?\*\/\s*)$/);
    if (blockMatch) {
      commentParts.unshift(blockMatch[1].trim());
      s = s.slice(0, -blockMatch[1].length).trimEnd();
      changed = true;
    }
    // Line comment(s) at the end: lines starting with --
    while (/\n--[^\n]*$/.test(s) || /^--[^\n]*$/.test(s)) {
      const lineMatch = s.match(/((?:\n--[^\n]*)+)$/);
      if (lineMatch) {
        commentParts.unshift(lineMatch[1].trim());
        s = s.slice(0, -lineMatch[1].length).trimEnd();
        changed = true;
      } else {
        break;
      }
    }
  }

  return { sql: s, comments: commentParts.join('\n') };
}

/** Words that can follow a FROM table where an alias would otherwise stand. */
const NOT_AN_ALIAS = new Set(['WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'ON', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'WITH']);

/** Offset of the `)` closing the `(` at `open`, skipping string literals; -1 when unbalanced. */
function matchingParen(sql: string, open: number): number {
  let depth = 0;
  let inString = false;
  for (let i = open; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inString && sql[i + 1] === "'") { i++; continue; }
      inString = !inString;
    } else if (!inString) {
      if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return i;
    }
  }
  return -1;
}

/** `text` with every parenthesised group and string literal blanked, so a scan sees only depth 0. */
function topLevelOnly(text: string): string {
  let out = '';
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'") {
      if (inString && text[i + 1] === "'") { out += '  '; i++; continue; }
      inString = !inString;
      out += ' ';
    } else if (inString) {
      out += ' ';
    } else if (ch === '(') {
      depth++;
      out += ' ';
    } else if (ch === ')') {
      depth--;
      out += ' ';
    } else {
      out += depth > 0 ? ' ' : ch;
    }
  }
  return out;
}

/**
 * T-SQL deletes base-table rows through a CTE (`WITH c AS (… ROW_NUMBER() …) DELETE FROM c WHERE
 * rn > 1`, the dedup idiom); PostgreSQL cannot DELETE FROM a CTE (issue #3166). When the CTE reads
 * one table, carry each row's `ctid` out of it and delete from that table by it:
 *   WITH c AS (SELECT ctid AS mj_ctid, … FROM t …) DELETE FROM t WHERE ctid IN (SELECT mj_ctid FROM c WHERE p)
 * A CTE whose rows do not map one-to-one onto one table (a join, several FROM tables, DISTINCT,
 * GROUP BY, a set operation, several CTEs) becomes a counted gap. Any other statement — including
 * a DELETE that only reads a CTE — is returned unchanged. Runs on T-SQL, before identifier
 * conversion.
 */
/** The run of whole lines at the start of `sql` that are blank or hold only a `--` comment. */
function leadingBlankAndCommentLines(sql: string): string {
  let end = 0;
  while (end < sql.length) {
    const newline = sql.indexOf('\n', end);
    if (newline < 0) break;
    const line = sql.slice(end, newline).replace(/^[ \t]+/, '');
    if (line !== '' && !line.startsWith('--')) break;
    end = newline + 1;
  }
  return sql.slice(0, end);
}

export function RewriteDeleteFromCte(sql: string): string {
  // Two steps, not one regex: blank/comment lines, then `;? WITH name AS (`. A single pattern with
  // a repeated line group followed by `\s*` backtracks polynomially on long whitespace runs.
  const lead = leadingBlankAndCommentLines(sql);
  const head = sql.slice(lead.length).match(/^(\s*)(?:;\s*)?WITH\s+(\w+)\s+AS\s*\(/i);
  if (!head) return sql;
  const prefix = lead + head[1];
  const cteName = head[2];
  const open = lead.length + head[0].length - 1;
  const close = matchingParen(sql, open);
  if (close < 0) return sql;
  // The DELETE runs to the first top-level `;` (or the end of the batch); anything after it is
  // a later statement of the same batch and is kept as is.
  const afterCte = sql.slice(close + 1);
  const semicolon = topLevelOnly(afterCte).indexOf(';');
  const statementEnd = semicolon < 0 ? afterCte.length : semicolon + 1;
  const rest = afterCte.slice(statementEnd);
  const tail = afterCte.slice(0, statementEnd).match(/^\s*DELETE\s+(?:FROM\s+)?(\[?\w+\]?)\s*([\s\S]*?)\s*;?\s*$/i);
  if (!tail || tail[1].replace(/^\[|\]$/g, '').toLowerCase() !== cteName.toLowerCase()) return sql;

  const statement = sql.slice(0, close + 1 + statementEnd);
  const gap = (reason: string) => NeedsHandAuthoring('DELETE FROM CTE', reason, statement).trimEnd() + rest;
  const body = sql.slice(open + 1, close);
  const flat = topLevelOnly(body);
  if (/^\s*SELECT\s+(?:DISTINCT|TOP)\b/i.test(flat) || /\b(?:JOIN|GROUP\s+BY|UNION|INTERSECT|EXCEPT)\b/i.test(flat)) {
    return gap('the CTE does not read exactly one table row for row');
  }
  if (!/^\s*SELECT\s/i.test(flat)) return gap('the CTE is not a single SELECT');
  const from = flat.match(/\bFROM\s+((?:\[[^\]]+\]|"[^"]+"|[\w${}:]+)(?:\s*\.\s*(?:\[[^\]]+\]|"[^"]+"|[\w$]+))*)(?:\s+(?:AS\s+)?(\w+))?\s*(,)?/i);
  if (!from || from[3]) return gap('the CTE does not read exactly one table');
  const alias = from[2] && !NOT_AN_ALIAS.has(from[2].toUpperCase()) ? from[2] : null;

  const selectAt = body.search(/SELECT\s/i) + 'SELECT'.length;
  const newBody = `${body.slice(0, selectAt)} ${alias ? `${alias}.` : ''}ctid AS mj_ctid,${body.slice(selectAt)}`;
  const where = tail[2].replace(/^WHERE\s+/i, '').trim();
  const predicate = where ? ` WHERE ${where}` : '';
  return `${prefix}WITH ${cteName} AS (${newBody}) DELETE FROM ${from[1]} WHERE ctid IN (SELECT mj_ctid FROM ${cteName}${predicate});${rest}`;
}

/** PostgreSQL reserved keywords that must be double-quoted when used as a schema identifier. */
export const PG_RESERVED_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  'all', 'analyse', 'analyze', 'and', 'any', 'array', 'as', 'asc', 'asymmetric',
  'both', 'case', 'cast', 'check', 'collate', 'column', 'constraint', 'create',
  'current_catalog', 'current_date', 'current_role', 'current_time', 'current_timestamp',
  'current_user', 'default', 'deferrable', 'desc', 'distinct', 'do', 'else', 'end',
  'except', 'false', 'fetch', 'for', 'foreign', 'from', 'grant', 'group', 'having',
  'in', 'initially', 'intersect', 'into', 'lateral', 'leading', 'limit', 'localtime',
  'localtimestamp', 'not', 'null', 'offset', 'on', 'only', 'or', 'order', 'placing',
  'primary', 'references', 'returning', 'select', 'session_user', 'some', 'symmetric',
  'system_user', 'table', 'then', 'to', 'trailing', 'true', 'union', 'unique', 'user',
  'using', 'variadic', 'when', 'where', 'window', 'with',
]);

/**
 * Formats a schema name for PostgreSQL identifier position (`CREATE SCHEMA`, `SET search_path`,
 * `schema."Table"`). Preserves Flyway placeholders (`${...}`) and simple unquoted non-reserved
 * ASCII identifiers, while double-quoting non-simple names (hyphens, spaces, quotes, digits)
 * and PostgreSQL reserved keywords (`order`, `user`, `table`, …).
 */
export function QuotePgSchemaIdent(schema: string): string {
  if (/^\$\{[A-Za-z0-9_.:-]+\}$/.test(schema)) {
    return schema;
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema) && !PG_RESERVED_SCHEMA_KEYWORDS.has(schema.toLowerCase())) {
    return schema;
  }
  return `"${schema.replace(/"/g, '""')}"`;
}

/**
 * Schemas created at runtime by application code with double-quoted, case-preserved names.
 * Must stay aligned with `ConditionalDDLRule.tryConvertConditionalSchema` so metadata rows
 * match `pg_namespace.nspname`.
 */
const RUNTIME_CREATED_SCHEMAS: ReadonlySet<string> = new Set(['__mj_UDT']);

/**
 * Canonical physical PostgreSQL schema name matching `pg_namespace.nspname` (M24):
 * - Preserves templating placeholders (`${...}`) and `RUNTIME_CREATED_SCHEMAS` (`__mj_UDT`).
 * - Unquoted simple non-reserved identifiers (`AppData`) fold to lowercase (`appdata`).
 * - Quoted identifiers (reserved keywords like `ORDER` or non-simple names like `Sales-West`)
 *   preserve their exact casing so metadata registration rows match the quoted physical schema.
 */
export function NormalizePgPhysicalSchemaName(raw: string): string {
  if (RUNTIME_CREATED_SCHEMAS.has(raw)) return raw;
  if (raw.includes('${')) return raw;
  if (QuotePgSchemaIdent(raw) === raw && /[A-Z]/.test(raw)) {
    return raw.toLowerCase();
  }
  return raw;
}

/**
 * Fold a schema name literal to its physical PostgreSQL `pg_namespace.nspname` spelling
 * (unquoted simple non-reserved identifiers fold to lowercase; quoted/reserved schemas preserve case).
 */
export function FoldSchemaNameLiteral(raw: string): string {
  return NormalizePgPhysicalSchemaName(raw);
}

/** Target column(s) holding a schema name, keyed by lowercased table name. */
const SCHEMA_REGISTRATION_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['entity', new Set(['schemaname'])],
  // `SchemaInfo` physically declares `[SchemaName]` (retaining `'name'` only as a fallback for
  // legacy test fixtures; `SchemaInfo` has no real `Name` column).
  ['schemainfo', new Set(['schemaname', 'name'])],
]);

/** Index just past the statement-terminating `;` at or after `from`, string-, comment- and paren-aware. */
function endOfInsertStatement(sql: string, from: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = from; i < sql.length; i++) {
    const c = sql[i];
    if (inStr) {
      if (c === "'") { if (sql[i + 1] === "'") i++; else inStr = false; }
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e === -1 ? sql.length : e + 1; continue; }
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); i = e === -1 ? sql.length : e; continue; }
    if (c === "'") inStr = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ';' && depth <= 0) return i + 1;
  }
  return sql.length;
}

/** Rewrite the single-quoted schema literal at `targetPos` in a comma-separated list of expressions. */
function foldSchemaExprAtPosition(listContent: string, targetPos: number): string {
  let out = '';
  let exprStart = 0;
  let depth = 0;
  let inStr = false;
  let pos = 0;

  const emitExpr = (end: number): void => {
    const seg = listContent.slice(exprStart, end);
    if (pos === targetPos) {
      out += seg.replace(/^(\s*)'([^']*)'(\s*)$/, (_m, pre: string, val: string, post: string) =>
        `${pre}'${FoldSchemaNameLiteral(val)}'${post}`
      );
    } else {
      out += seg;
    }
  };

  for (let i = 0; i < listContent.length; i++) {
    const c = listContent[i];
    if (inStr) {
      if (c === "'") { if (listContent[i + 1] === "'") i++; else inStr = false; }
      continue;
    }
    if (c === '/' && listContent[i + 1] === '*') {
      const e = listContent.indexOf('*/', i + 2);
      i = e === -1 ? listContent.length : e + 1;
      continue;
    }
    if (c === '-' && listContent[i + 1] === '-') {
      const e = listContent.indexOf('\n', i);
      i = e === -1 ? listContent.length : e;
      continue;
    }
    if (c === "'") inStr = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      emitExpr(i);
      out += ',';
      pos++;
      exprStart = i + 1;
    }
  }
  emitExpr(listContent.length);
  return out;
}

/** Walk VALUES tuples and fold the schema literal at `targetPos` in each tuple. */
function foldSchemaInValuesTuples(text: string, targetPos: number): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      const stop = e === -1 ? text.length : e + 2;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] === '-' && text[i + 1] === '-') {
      const e = text.indexOf('\n', i);
      const stop = e === -1 ? text.length : e + 1;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] !== '(') { out += text[i++]; continue; }
    let depth = 0;
    let inStr = false;
    let j = i;
    for (; j < text.length; j++) {
      const c = text[j];
      if (inStr) {
        if (c === "'") { if (text[j + 1] === "'") j++; else inStr = false; }
        continue;
      }
      if (c === '/' && text[j + 1] === '*') { const e = text.indexOf('*/', j + 2); j = e === -1 ? text.length : e + 1; continue; }
      if (c === '-' && text[j + 1] === '-') { const e = text.indexOf('\n', j); j = e === -1 ? text.length : e; continue; }
      if (c === "'") inStr = true;
      else if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { j++; break; } }
    }
    if (depth === 0) {
      const inner = text.slice(i + 1, j - 1);
      out += `(${foldSchemaExprAtPosition(inner, targetPos)})`;
    } else {
      out += text.slice(i, j);
    }
    i = j;
  }
  return out;
}

/** Advance past a single-quoted SQL string literal starting at `openQuote` (returns index past closing `'`). */
function scanSingleQuotedString(sql: string, openQuote: number): number {
  let i = openQuote + 1;
  while (i < sql.length) {
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") {
        i += 2;
      } else {
        return i + 1;
      }
    } else {
      i++;
    }
  }
  return sql.length;
}

/** O(1) check for whether `(` at `openParen` starts a nested `SELECT` subquery. */
function isNestedSelectParen(sql: string, openParen: number): boolean {
  let k = openParen + 1;
  while (k < sql.length && (sql[k] === ' ' || sql[k] === '\t' || sql[k] === '\n' || sql[k] === '\r')) {
    k++;
  }
  return /^SELECT\b/i.test(sql.slice(k, k + 7));
}

/**
 * Fold schema-name equality comparisons (`"SchemaName" = 'AppData'`, `alias."SchemaName" <> 'AppData'`)
 * inside a `WHERE` / `IF [NOT] EXISTS` / `UPDATE` / `DELETE` clause targeting `SchemaInfo` or `Entity`.
 * Linear O(N) scan skipping comments, nested `SELECT` subqueries, and unrelated string literals.
 */
function foldSchemaComparisonsInClause(clause: string, tableLow: string, tableAlias: string | undefined): string {
  const colPattern = tableLow === 'schemainfo' ? '(?:SchemaName|Name)' : 'SchemaName';
  const escAlias = tableAlias ? tableAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const lhsSuffixRe = tableAlias
    ? new RegExp(`(?:(?:"${escAlias}"|\\b${escAlias})\\.)?"${colPattern}"\\s*(?:=|<>|!=)\\s*$`, 'i')
    : new RegExp(`(?:(?:"(?:Entity|SchemaInfo)"|\\b(?:Entity|SchemaInfo))\\.)?"${colPattern}"\\s*(?:=|<>|!=)\\s*$`, 'i');

  let out = '';
  let i = 0;
  let copyFrom = 0;

  while (i < clause.length) {
    const ch = clause[i];
    const next = i + 1 < clause.length ? clause[i + 1] : '';
    if (ch === '-' && next === '-') {
      const e = clause.indexOf('\n', i + 2);
      i = e === -1 ? clause.length : e + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const e = clause.indexOf('*/', i + 2);
      i = e === -1 ? clause.length : e + 2;
      continue;
    }
    if (ch === '(' && isNestedSelectParen(clause, i)) {
      let depth = 0;
      let j = i;
      while (j < clause.length) {
        const c = clause[j];
        if (c === "'") {
          j = scanSingleQuotedString(clause, j);
          continue;
        }
        if (c === '-' && clause[j + 1] === '-') {
          const e = clause.indexOf('\n', j + 2);
          j = e === -1 ? clause.length : e + 1;
          continue;
        }
        if (c === '/' && clause[j + 1] === '*') {
          const e = clause.indexOf('*/', j + 2);
          j = e === -1 ? clause.length : e + 2;
          continue;
        }
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
        j++;
      }
      i = j;
      continue;
    }
    if (ch === "'") {
      const strEnd = scanSingleQuotedString(clause, i);
      const rawVal = clause.slice(i + 1, strEnd - 1);
      // Bounded backward lookback (<= 128 chars) avoids O(N²) slicing on large clauses.
      const lookback = clause.slice(Math.max(copyFrom, i - 128), i);
      if (!rawVal.includes("''") && lhsSuffixRe.test(lookback)) {
        const folded = FoldSchemaNameLiteral(rawVal);
        if (folded !== rawVal) {
          out += clause.slice(copyFrom, i);
          out += `'${folded}'`;
          copyFrom = strEnd;
        }
      }
      i = strEnd;
      continue;
    }
    i++;
  }
  return copyFrom === 0 ? clause : out + clause.slice(copyFrom);
}

/** Find end of the clause/statement scope after a `FROM/UPDATE [schema.]"(Entity|SchemaInfo)"` match. */
function endOfSchemaGuardScope(sql: string, from: number): number {
  let depth = 0;
  let i = from;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'") {
      i = scanSingleQuotedString(sql, i);
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const e = sql.indexOf('*/', i + 2);
      i = e === -1 ? sql.length : e + 2;
      continue;
    }
    if (c === '-' && sql[i + 1] === '-') {
      const e = sql.indexOf('\n', i + 2);
      i = e === -1 ? sql.length : e + 1;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) return i;
      depth--;
    } else if (c === ';' && depth === 0) {
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

/**
 * Fold `"SchemaName" = 'AppData'` predicates scoped to code-level statements/guards referencing
 * `Entity` or `SchemaInfo`, skipping string literals and comments in a single linear O(N) pass.
 */
function foldSchemaRegistrationPredicates(sql: string): string {
  if (!/\b(?:Entity|SchemaInfo)\b/i.test(sql) || !/"(?:SchemaName|Name)"/i.test(sql)) {
    return sql;
  }
  const refRe =
    /\b(?:FROM|JOIN|UPDATE)\s+(?:ONLY\s+)?(?:(?:"[^"]+"|\$\{[\w:.-]+\}|\w+)\.)?"?(Entity|SchemaInfo)"?(?:\s+(?:AS\s+)?(?!"?(?:WHERE|SET|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|ON|ORDER|GROUP|HAVING|LIMIT|UNION|EXCEPT|INTERSECT|VALUES|SELECT|THEN|END)\b)(?:"([^"]+)"|([A-Za-z_]\w*)))?\b/gi;

  // Scan code-only spans (skipping single-quoted strings and comments) so prompt-template text
  // containing `FROM Entity` never triggers false matches or multi-megabyte scans.
  let out = '';
  let copyFrom = 0;
  let i = 0;
  let codeStart = 0;

  const processCodeSpan = (spanStart: number, spanEnd: number): void => {
    if (spanEnd <= spanStart) return;
    const span = sql.slice(spanStart, spanEnd);
    if (!/\b(?:Entity|SchemaInfo)\b/i.test(span)) return;
    refRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(span)) !== null) {
      const absMatchEnd = spanStart + m.index + m[0].length;
      if (absMatchEnd < copyFrom) continue;
      const scopeEnd = endOfSchemaGuardScope(sql, absMatchEnd);
      const tableLow = m[1].toLowerCase();
      const alias = m[2] ?? m[3];
      const originalClause = sql.slice(absMatchEnd, scopeEnd);
      const foldedClause = foldSchemaComparisonsInClause(originalClause, tableLow, alias);
      if (foldedClause !== originalClause) {
        out += sql.slice(copyFrom, absMatchEnd);
        out += foldedClause;
        copyFrom = scopeEnd;
      }
      if (scopeEnd > spanStart + refRe.lastIndex) {
        refRe.lastIndex = Math.min(span.length, scopeEnd - spanStart);
      }
    }
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';
    if (ch === "'") {
      processCodeSpan(codeStart, i);
      i = scanSingleQuotedString(sql, i);
      codeStart = i;
      continue;
    }
    if (ch === '-' && next === '-') {
      processCodeSpan(codeStart, i);
      const e = sql.indexOf('\n', i + 2);
      i = e === -1 ? sql.length : e + 1;
      codeStart = i;
      continue;
    }
    if (ch === '/' && next === '*') {
      processCodeSpan(codeStart, i);
      const e = sql.indexOf('*/', i + 2);
      i = e === -1 ? sql.length : e + 2;
      codeStart = i;
      continue;
    }
    i++;
  }
  processCodeSpan(codeStart, sql.length);

  return copyFrom === 0 ? sql : out + sql.slice(copyFrom);
}

/**
 * Fold mixed-case Open App schema literals in `INSERT INTO ... Entity ("SchemaName")`,
 * `INSERT INTO ... SchemaInfo ("SchemaName")`, and `WHERE` / `IF NOT EXISTS` guards probing
 * `Entity` or `SchemaInfo` so metadata aligns with PostgreSQL's unquoted schema folding (issue #5567 item 6).
 */
export function FoldSchemaRegistrationLiterals(sql: string): string {
  const re = /INSERT\s+INTO\s+(?:(?:"[^"]+"|\$\{[\w:.-]+\}|\w+)\.)?"?(Entity|SchemaInfo)"?\s*\(([^)]*)\)\s*(VALUES|SELECT)\b/gi;
  let out = '';
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(sql)) !== null) {
    const headEnd = m.index + m[0].length;
    const stmtEnd = endOfInsertStatement(sql, headEnd);
    out += sql.slice(cursor, headEnd);

    const targetCols = SCHEMA_REGISTRATION_COLUMNS.get(m[1].toLowerCase());
    const colIndex = targetCols
      ? m[2].split(',').findIndex((c) => targetCols.has(c.trim().replace(/^"|"$/g, '').toLowerCase()))
      : -1;

    const body = sql.slice(headEnd, stmtEnd);
    if (colIndex < 0) {
      out += body;
    } else if (m[3].toUpperCase() === 'VALUES') {
      out += foldSchemaInValuesTuples(body, colIndex);
    } else {
      // SELECT list runs up to the first top-level FROM / WHERE / ;
      const flat = topLevelOnly(body);
      const stopMatch = flat.match(/\b(?:FROM|WHERE|UNION|ORDER|GROUP|LIMIT)\b|;/i);
      const listEnd = stopMatch && stopMatch.index !== undefined ? stopMatch.index : body.length;
      out += foldSchemaExprAtPosition(body.slice(0, listEnd), colIndex) + body.slice(listEnd);
    }

    cursor = stmtEnd;
    re.lastIndex = stmtEnd;
  }

  let result = cursor === 0 ? sql : out + sql.slice(cursor);
  // Fold `"SchemaName" = 'AppData'` equality comparisons in WHERE / IF NOT EXISTS guards
  // targeting `SchemaInfo` or `Entity` so guard checks align with folded registration rows.
  result = foldSchemaRegistrationPredicates(result);
  // Also normalize SchemaName assignments inside inline metadata-sync DO blocks targeting
  // spCreateEntity/spUpdateEntity/spCreateSchemaInfo/spUpdateSchemaInfo.
  if (/\bsp(?:Create|Update)(?:Entity|SchemaInfo)\b/i.test(result)) {
    result = result.replace(
      /(\bp_SchemaName(?:_[A-Za-z0-9_]+)?\s*(?::=|=>)\s*)'([^']*)'/gi,
      (_match, prefix: string, val: string) => `${prefix}'${NormalizePgPhysicalSchemaName(val)}'`,
    );
  }
  return result;
}

export class InsertRule implements IConversionRule {
  Name = 'InsertRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['INSERT', 'UPDATE', 'DELETE'];
  Priority = 50;
  BypassSqlglot = true;
  BypassJustification = 'INSERT INTO with N\'string\' literals, GETUTCDATE() defaults, IDENTITY_INSERT, [bracket] identifiers, and SQL Server BIT (0/1) for BOOLEAN columns. The rule strips N prefixes, converts date functions, and quotes identifiers — work sqlglot does partially but with quirks for MJ\'s CodeGen-emitted INSERTs.';

  PostProcess(sql: string, _originalSQL: string, context: ConversionContext): string {
    // A CTE-targeted DELETE that cannot be rewritten comes back commented out under a gap
    // marker; when nothing else is left in the batch, there is no code to convert.
    const deleteSql = RewriteDeleteFromCte(sql);
    if (StripComments(deleteSql).trim() === '') return deleteSql + '\n';
    let result = ConvertIdentifiers(deleteSql);
    result = RemoveNPrefix(result);
    result = RemoveCollate(result);
    // Function conversions BEFORE quoting (prevents "LEN", "SUBSTRING" etc. from being quoted).
    // Code only: a stored query or description that mentions ISNULL / LEN / GETDATE() is data
    // and must reach PostgreSQL byte for byte (issue #5838).
    result = TransformCodeOnly(result, ConvertCommonFunctions);
    result = ConvertStringConcat(result, context.TableColumns);
    result = ConvertCharIndex(result);
    result = ConvertStuff(result);
    result = ConvertConvertFunction(result);
    // TRY_CONVERT to a type without a guarded-cast form has no PostgreSQL spelling: report it.
    if (HasTryConvert(result)) {
      return NeedsHandAuthoring('TRY_CONVERT', 'only uniqueidentifier and integer targets convert', sql);
    }
    result = ConvertIIF(result);
    // Convert SS JSON functions (JSON_VALUE / ISJSON) BEFORE PascalCase quoting,
    // so the function names aren't quoted as identifiers.
    result = ConvertJsonFunctions(result);
    result = ConvertCastTypes(result);
    // Convert SELECT TOP N subqueries to SELECT ... LIMIT N
    result = ConvertTopToLimit(result);
    // Quote bare schema.Name references (e.g. __mj.vwFoo → __mj."vwFoo")
    const schema = context.Schema;
    if (schema) {
      // Both sides treat `schema` as DATA. Escaped on the search side so a `$`
      // in it cannot act as an end-anchor (which would make the pattern match
      // nothing), and carried through a replacement function on the other so a
      // `$` cannot be expanded. The capture group stays intentional, passed as a
      // named callback parameter instead of `$1`. The sibling ViewRule was
      // converted by the #3171 sweep; this twin was missed. See issue #3171.
      const bareSchemaRef = new RegExp(`\\b${EscapeRegExp(schema)}\\.(?!")((?:vw)?[A-Za-z]\\w+)\\b`, 'g');
      // Code only: `__mj.User` in a description literal is text, not a reference (issue #5838).
      result = TransformCodeOnly(result, (code) =>
        code.replace(bareSchemaRef, (_match, table: string) => `${schema}."${table}"`));
    }
    // Quote column names in INSERT INTO table (col1, col2, ...) — these are always column
    // names even if they collide with SQL keywords (e.g. Language, Condition, Action)
    result = this.quoteInsertColumnList(result);
    // Quote __mj_ prefixed columns (e.g. __mj_UpdatedAt, __mj_CreatedAt) — these start
    // with underscores so quotePascalCaseIdentifiers (which requires [A-Z] start) misses them.
    // Uses transformCodeOnly to skip string literals — otherwise values like '__mj_CreatedAt'
    // inside INSERT VALUES would get incorrectly quoted to '"__mj_CreatedAt"'.
    // A name followed by `.` is a schema qualifier, not a column: Open App schemas follow the
    // same `__mj_<App>` convention, and quoting `__mj_BizAppsAccounting.` preserved its case,
    // naming a schema that does not exist (the real one folded to lowercase when it was
    // created unquoted) — issue #5364.
    result = TransformCodeOnly(result, (code) =>
      code.replace(/(?<!")\b(__mj_[A-Za-z]\w*)\b(?!")(?!\s*\.)/g, '"$1"')
    );
    // Quote bare PascalCase identifiers (column names in INSERT/UPDATE/DELETE)
    result = QuotePascalCaseIdentifiers(result);
    // PostgreSQL needs RECURSIVE for a CTE that reads itself; T-SQL has no keyword (issue #5799).
    // After quoting, which would otherwise quote the keyword as an identifier.
    result = AddRecursiveToSelfReferencingCtes(result);
    // Cast SS BIT literals (0/1) → PG boolean (FALSE/TRUE) at boolean-column
    // positions in INSERT VALUES. PG rejects integer literals for boolean columns.
    result = CastBooleanInsertValues(result, context.TableColumns);
    // Fold mixed-case Open App schema literals in Entity."SchemaName" / SchemaInfo."Name"
    // so metadata matches PostgreSQL's folded pg_namespace.nspname (issue #5567 item 6).
    result = FoldSchemaRegistrationLiterals(result);
    // Convert `"BoolCol" = 0/1` comparisons/assignments (UPDATE SET, WHERE) to
    // FALSE/TRUE. INSERT VALUES is positional (handled above); this covers the
    // `"col" = N` form that appears in UPDATE/DELETE statements.
    result = ConvertBooleanLiteralComparisons(result, context.TableColumns);
    // Convert T-SQL UPDATE alias FROM pattern to PG syntax
    result = this.convertUpdateFromAlias(result);
    // Ensure semicolon after the actual SQL statement (not after trailing comments).
    // T-SQL batches may include trailing block comments and/or line comments that
    // contain semicolons (e.g. -- ${flyway:timestamp};). Strip ALL trailing comments
    // to find the real end of the SQL statement, add semicolon there, then re-append.
    result = result.trimEnd();
    const { sql: sqlPart, comments: trailingComments } = stripTrailingComments(result);
    if (!sqlPart.endsWith(';')) {
      result = sqlPart + ';';
      if (trailingComments) result += '\n' + trailingComments;
    }
    return result + '\n';
  }

  /** Quote all bare PascalCase column names in the INSERT INTO ... (...) column list.
   *  Column names in this position are always identifiers, never SQL keywords. */
  private quoteInsertColumnList(sql: string): string {
    return sql.replace(
      /(INSERT\s+INTO\s+\S+\s*\()([^)]+)(\))/gi,
      (_match, prefix: string, cols: string, suffix: string) => {
        const quoted = cols.split(',').map(col => {
          const trimmed = col.trim();
          // Already quoted
          if (trimmed.startsWith('"')) return col;
          // Has uppercase and is a valid identifier — quote it
          if (/^[A-Za-z_]\w*$/.test(trimmed) && /[A-Z]/.test(trimmed)) {
            return col.replace(trimmed, `"${trimmed}"`);
          }
          return col;
        }).join(',');
        return `${prefix}${quoted}${suffix}`;
      }
    );
  }

  /** Convert T-SQL UPDATE alias FROM pattern to PostgreSQL syntax.
   *  T-SQL: UPDATE alias SET alias.Col = val FROM schema.table alias JOIN ... WHERE ...
   *  PG:    UPDATE schema.table AS alias SET Col = val FROM other_tables WHERE ... */
  private convertUpdateFromAlias(fullSql: string): string {
    // Detect UPDATE <bareWord> SET (bareWord with no dots/quotes = alias, not table)
    const aliasMatch = fullSql.match(/\bUPDATE\s+(\w+)\s+SET\b/i);
    if (!aliasMatch || aliasMatch.index === undefined) return fullSql;
    const alias = aliasMatch[1];

    // Isolate any leading comment block from the statement itself. Comments can
    // contain the word "from" (e.g. "...backfill X from the legacy Y..."), which
    // would otherwise be matched by the \bFROM\b searches below and corrupt the
    // rewrite. We process only the SQL from UPDATE onward, then re-prepend the head.
    const head = fullSql.slice(0, aliasMatch.index);
    const sql = fullSql.slice(aliasMatch.index);
    return head + this.rewriteUpdateFromAlias(sql, alias);
  }

  /** Core UPDATE-alias-FROM rewrite, operating on the statement text (no leading comments). */
  private rewriteUpdateFromAlias(sql: string, alias: string): string {

    // Verify the alias appears in a FROM clause as: <schema>."<table>" [AS] <alias>
    const tableMatch = sql.match(
      new RegExp(`\\bFROM\\b[\\s\\S]*?(${QUALIFIED_TABLE_REF})\\s+(?:AS\\s+)?${alias}\\b`, 'i')
    );
    if (!tableMatch) return sql;
    const tableName = tableMatch[1];

    let result = sql;

    // (1) UPDATE <alias> → UPDATE <table> AS <alias>
    result = result.replace(
      new RegExp(`(\\bUPDATE\\s+)${alias}(?=\\s+SET\\b)`, 'i'),
      (_m, update: string) => `${update}${tableName} AS ${alias}`
    );

    // (2) Strip alias. prefix from SET columns (between SET and FROM only)
    result = result.replace(
      /(\bSET\b)([\s\S]*?)(\bFROM\b)/i,
      (_m, s: string, body: string, f: string) =>
        s + body.replace(new RegExp(`\\b${alias}\\.`, 'g'), '') + f
    );

    // (3) Parse FROM block and optional WHERE clause
    const hasWhere = /\bWHERE\b/i.test(result.substring(result.search(/\bFROM\b/i)));
    let fromBlock: string;
    let origWhere: string;

    if (hasWhere) {
      const m = result.match(/\bFROM\b([\s\S]*?)\bWHERE\b\s*([\s\S]*)$/i);
      if (!m) return result;
      fromBlock = m[1];
      origWhere = m[2].replace(/^\s+/, '');
    } else {
      const m = result.match(/\bFROM\b([\s\S]*)$/i);
      if (!m) return result;
      fromBlock = m[1];
      origWhere = '';
    }

    // Split FROM block by JOIN keywords to extract individual table entries
    const joinRe = /\b(?:INNER\s+|LEFT\s+(?:OUTER\s+)?|RIGHT\s+(?:OUTER\s+)?|FULL\s+(?:OUTER\s+)?|CROSS\s+)?JOIN\b/gi;
    const fragments: string[] = [];
    let lastIdx = 0;
    let jm: RegExpExecArray | null;
    while ((jm = joinRe.exec(fromBlock)) !== null) {
      fragments.push(fromBlock.substring(lastIdx, jm.index));
      lastIdx = jm.index + jm[0].length;
    }
    fragments.push(fromBlock.substring(lastIdx));
    // fragments[0] = target table entry (to be removed)
    // fragments[1..n] = table + ON condition after each JOIN keyword

    const otherTables: string[] = [];
    const onConditions: string[] = [];
    for (let i = 1; i < fragments.length; i++) {
      const body = fragments[i].trim();
      // A join target is either a schema-qualified quoted table (__mj."Table"), a bare
      // quoted table ("Table"), or a bare word (a CTE name or unqualified table, e.g.
      // `JOIN numbered ON ...`). The alias is optional — CTE joins commonly omit it —
      // so a negative lookahead keeps ON from being swallowed as an alias.
      const parsed = body.match(
        new RegExp(`^(${TABLE_REF})(?:\\s+(?:AS\\s+)?(?!ON\\b)(\\w+))?\\s+ON\\s+([\\s\\S]+)$`, 'i')
      );
      if (parsed) {
        const aliasPart = parsed[2] ? ` ${parsed[2]}` : '';
        otherTables.push(`${parsed[1]}${aliasPart}`.trim());
        onConditions.push(parsed[3].trim());
      } else {
        // Unparseable join fragment: rewriting anyway would silently drop it and corrupt
        // the statement's semantics (it would strip the FROM clause but leave references
        // to the dropped table dangling). Emit the statement unchanged so the failure is
        // loud at apply time instead of a silent data bug.
        return sql;
      }
    }

    // Build new FROM and WHERE
    const condParts = [...onConditions];
    if (origWhere) condParts.push(origWhere);

    if (otherTables.length === 0) {
      // No JOINs — remove FROM clause (target table is already in UPDATE)
      if (origWhere) {
        result = result.replace(/\bFROM\b[\s\S]*?\bWHERE\b/i, 'WHERE');
      } else {
        result = result.replace(/\bFROM\b[\s\S]*$/i, '');
      }
    } else {
      const newFrom = `FROM\n\t${otherTables.join(',\n\t')}`;
      const allConds = condParts.join('\n\tAND ');
      // A replacement function, not a string: the conditions are SQL and may hold `$'` (the end
      // of a regex literal such as TRY_CONVERT's UUID pattern), which a replacement string expands.
      result = result.replace(/\bFROM\b[\s\S]*$/i, () => `${newFrom}\nWHERE\n\t${allConds}`);
    }

    return result;
  }
}
