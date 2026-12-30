/**
 * Pure schema-scope predicates used by CodeGen SQL generation.
 * Kept out of sql_codegen.ts so unit tests do not load the full generator.
 */
import { EscapeSQLLikePattern, IsSchemaExcludedByConfig } from './exclude-tables';

function escapeSqlStringLiteral(value: string): string {
    return value.replace(/'/g, "''");
}

/**
 * Builds a dialect-aware `AND ...` schema exclusion clause supporting case-insensitive matches
 * and `%` wildcards (with literal `\`, `_`, and SQL Server `[` escaped via `ESCAPE '\'`).
 * Returns `''` when `excludeSchemas` has no non-empty entries.
 */
export function BuildExcludeSchemasSQLPredicate(
    schemaCol: string,
    excludeSchemas: ReadonlyArray<string> | undefined | null,
    isPostgres: boolean,
): string {
    const excluded = (excludeSchemas ?? []).map((sc) => (sc ?? '').trim()).filter((sc) => sc.length > 0);
    if (excluded.length === 0) {
        return '';
    }
    const literals = excluded.filter((p) => !p.includes('%'));
    const wildcards = excluded.filter((p) => p.includes('%'));
    const clauses: string[] = [];
    if (literals.length > 0) {
        if (isPostgres) {
            if (literals.length === 1) {
                clauses.push(`LOWER(${schemaCol}) <> LOWER('${escapeSqlStringLiteral(literals[0])}')`);
            } else {
                clauses.push(`LOWER(${schemaCol}) NOT IN (${literals.map((p) => `LOWER('${escapeSqlStringLiteral(p)}')`).join(',')})`);
            }
        } else {
            clauses.push(`${schemaCol} NOT IN (${literals.map((p) => `'${escapeSqlStringLiteral(p)}'`).join(',')})`);
        }
    }
    for (const pattern of wildcards) {
        const escapedLike = escapeSqlStringLiteral(EscapeSQLLikePattern(pattern, isPostgres));
        clauses.push(
            isPostgres
                ? `${schemaCol} NOT ILIKE '${escapedLike}' ESCAPE '\\'`
                : `${schemaCol} NOT LIKE '${escapedLike}' ESCAPE '\\'`,
        );
    }
    return clauses.length === 1 ? ` AND ${clauses[0]}` : ` AND (${clauses.join(' AND ')})`;
}

/** Case-insensitive, trimmed membership in a schema-name list. */
export function SchemaNameInList(schema: string, list: string[] | undefined | null): boolean {
    if (!list || list.length === 0) {
        return false;
    }
    const key = schema.trim().toLowerCase();
    return list.some((s) => s.trim().toLowerCase() === key);
}

/** @deprecated Use {@link SchemaNameInList}. */
export function schemaNameInList(schema: string, list: string[] | undefined | null): boolean {
    return SchemaNameInList(schema, list);
}

/**
 * Entities whose SchemaName is not in excludeSchemas (case-insensitive, with `%` wildcards).
 * This is the CodeGen run's in-scope set: SQL objects and GRANTs are
 * generated and executed only for these. excludeSchemas means "not this run".
 */
export function EntitiesNotInExcludedSchemas<T extends { SchemaName: string }>(
    entities: readonly T[],
    excludeSchemas: readonly string[],
): T[] {
    return entities.filter((e) => !IsSchemaExcludedByConfig(e.SchemaName, excludeSchemas));
}

/**
 * Cascade SQL for a related entity whose FK points at `parentSchema`.
 * Default is intra-schema only. `allowCrossSchemaCascadeDeletes` restores the
 * historical walk across every schema in metadata — that is a dangerous
 * escape hatch and must stay off for Open Apps.
 */
export function ShouldEmitCascadeForRelatedEntity(
    parentSchema: string,
    relatedSchema: string,
    allowCrossSchemaCascadeDeletes: boolean,
): boolean {
    if (allowCrossSchemaCascadeDeletes) {
        return true;
    }
    return parentSchema.trim().toLowerCase() === relatedSchema.trim().toLowerCase();
}

/** @deprecated Use {@link ShouldEmitCascadeForRelatedEntity}. */
export function shouldEmitCascadeForRelatedEntity(
    parentSchema: string,
    relatedSchema: string,
    allowCrossSchemaCascadeDeletes: boolean,
): boolean {
    return ShouldEmitCascadeForRelatedEntity(parentSchema, relatedSchema, allowCrossSchemaCascadeDeletes);
}

/**
 * Whether a custom/layered base view for `schemaName` may be `sp_refreshview`'d
 * into the migration log (STEP 4.5).
 *
 * Always drop `excludeSchemas`. When `includeSchemas` is non-empty, keep only
 * that positive list. When it is empty/unset, keep current "all modified
 * custom views" behavior minus excludes.
 */
export function EntityInCustomBaseViewRefreshScope(
    schemaName: string,
    excludeSchemas: string[],
    includeSchemas?: string[] | null,
): boolean {
    if (IsSchemaExcludedByConfig(schemaName, excludeSchemas)) {
        return false;
    }
    if (includeSchemas && includeSchemas.length > 0) {
        return SchemaNameInList(schemaName, includeSchemas);
    }
    return true;
}

/** @deprecated Use {@link EntityInCustomBaseViewRefreshScope}. */
export function entityInCustomBaseViewRefreshScope(
    schemaName: string,
    excludeSchemas: string[],
    includeSchemas?: string[] | null,
): boolean {
    return EntityInCustomBaseViewRefreshScope(schemaName, excludeSchemas, includeSchemas);
}
