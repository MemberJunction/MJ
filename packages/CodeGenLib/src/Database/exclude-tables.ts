/**
 * Normalize `excludeTables` config entries into `{ schema, table }` pairs.
 *
 * The historical shape is an object. Operators on large brownfield databases also
 * want a one-line string — `'Aptify.EntityRecordVersions'`, `'%.%History'`,
 * `'%Audit%'` — so a 49-million-row audit table can be skipped without hunting
 * through a JSON object. Both forms compile to the same LIKE/equals predicate
 * that `createExcludeTablesAndSchemasFilter` already emits.
 *
 * String grammar:
 * - `'schema.table'`     → exact (or wildcard) schema + table. The last `.` splits.
 * - `'%.%History'`       → any schema, table LIKE `%History`
 * - `'%Audit%'`          → any schema (`%`), table LIKE `%Audit%`
 * - `'EntityRecordVersions'` → any schema, that exact table name
 */

export type ExcludeTableEntry = {
  schema: string;
  table: string;
};

/**
 * Parse one `excludeTables` entry — object or `'schema.table'` / table-only string —
 * into the `{ schema, table }` pair the SQL filter already understands. Wildcards
 * (`%`) are preserved; they are not expanded here.
 */
export function ParseExcludeTableEntry(entry: string | ExcludeTableEntry): ExcludeTableEntry {
  if (typeof entry !== 'string') {
    return { schema: entry.schema, table: entry.table };
  }
  const trimmed = entry.trim();
  if (trimmed.length === 0) {
    throw new Error('excludeTables entry cannot be empty');
  }
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot > 0 && lastDot < trimmed.length - 1) {
    return {
      schema: trimmed.slice(0, lastDot).trim(),
      table: trimmed.slice(lastDot + 1).trim(),
    };
  }
  return { schema: '%', table: trimmed };
}

/** @deprecated Use {@link ParseExcludeTableEntry}. */
export function parseExcludeTableEntry(entry: string | ExcludeTableEntry): ExcludeTableEntry {
  return ParseExcludeTableEntry(entry);
}

function sqlLikePatternToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * Escapes literal LIKE/ILIKE metacharacters (`\`, `_`, and on SQL Server `[`) while
 * preserving `%` as the wildcard so SQL predicates emitted with `ESCAPE '\'` match the
 * exact semantics of {@link sqlLikePatternToRegExp} (`tmp_%` never matches `TMPX`).
 */
export function EscapeSQLLikePattern(pattern: string, isPostgres: boolean): string {
  // First escape the SQL LIKE escape char (`\`) and `_` (single-char wildcard); on SQL Server
  // also escape `[` which starts a character class in T-SQL LIKE patterns.
  let out = pattern.replace(/\\/g, '\\\\').replace(/_/g, '\\_');
  if (!isPostgres) {
    out = out.replace(/\[/g, '\\[');
  }
  return out;
}

/**
 * Returns `true` when `schemaName` matches any entry in `excludeSchemas` (case-insensitively,
 * supporting `%` wildcards with literal `_` and `[`, matching {@link IsTableExcludedByConfig}).
 */
export function IsSchemaExcludedByConfig(
  schemaName: string,
  excludeSchemas?: ReadonlyArray<string>,
): boolean {
  if (!excludeSchemas || excludeSchemas.length === 0) {
    return false;
  }
  const normalizedSchema = (schemaName ?? '').trim();
  for (const raw of excludeSchemas) {
    if (!raw || raw.trim().length === 0) continue;
    const pat = raw.trim();
    const matches = pat.includes('%')
      ? sqlLikePatternToRegExp(pat).test(normalizedSchema)
      : pat.toLowerCase() === normalizedSchema.toLowerCase();
    if (matches) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` when `(schemaName, tableName)` matches any entry in `excludeTables`
 * (supporting SQL `%` wildcards in both schema and table patterns, case-insensitively).
 */
export function IsTableExcludedByConfig(
  schemaName: string,
  tableName: string,
  excludeTables?: ReadonlyArray<string | ExcludeTableEntry>
): boolean {
  if (!excludeTables || excludeTables.length === 0) {
    return false;
  }
  const normalizedSchema = (schemaName ?? '').trim();
  const normalizedTable = (tableName ?? '').trim();
  for (const rawEntry of excludeTables) {
    const entry = ParseExcludeTableEntry(rawEntry);
    const schemaMatches = entry.schema.includes('%')
      ? sqlLikePatternToRegExp(entry.schema).test(normalizedSchema)
      : entry.schema.trim().toLowerCase() === normalizedSchema.toLowerCase();
    if (!schemaMatches) {
      continue;
    }
    const tableMatches = entry.table.includes('%')
      ? sqlLikePatternToRegExp(entry.table).test(normalizedTable)
      : entry.table.trim().toLowerCase() === normalizedTable.toLowerCase();
    if (tableMatches) {
      return true;
    }
  }
  return false;
}
