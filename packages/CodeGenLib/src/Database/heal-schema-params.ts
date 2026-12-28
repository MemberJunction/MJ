/**
 * Parameters for CodeGen's metadata-heal stored procedures
 * (`spUpdateExistingEntitiesFromSchema`, `spUpdateExistingEntityFieldsFromSchema`,
 * `spSetDefaultColumnWidthWhereNeeded`, `spUpdateSchemaInfoFromDatabase`,
 * `spDeleteUnneededEntityFields`).
 *
 * `includeSchemas` is compiled into `excludeSchemas` in memory so this CodeGen
 * *run* does not generate other apps. That expanded list is a photograph of
 * whoever is installed on the publisher database and MUST NOT be serialized
 * into a migration. Heal EXEC statements use:
 *   - authored `excludeSchemas` from mj.config.cjs (`sys`, `staging`, …)
 *   - `includeSchemas` as `@IncludedSchemaNames` when set
 */

export interface HealSchemaRoutineParams {
    Values: string[];
    Names: string[];
}

let authoredExcludeSchemas: string[] | null = null;

/** Capture the config exclude list before `applyIncludeSchemaScope` mutates it. Idempotent. */
export function SnapshotAuthoredExcludeSchemas(excludeSchemas: string[] | undefined): void {
    if (authoredExcludeSchemas === null) {
        authoredExcludeSchemas = [...(excludeSchemas ?? [])];
    }
}

/** @deprecated Use {@link SnapshotAuthoredExcludeSchemas}. */
export function snapshotAuthoredExcludeSchemas(excludeSchemas: string[] | undefined): void {
    return SnapshotAuthoredExcludeSchemas(excludeSchemas);
}

/** Test-only: reset the snapshot between cases. */
export function ResetAuthoredExcludeSnapshot(): void {
    authoredExcludeSchemas = null;
}

/** @deprecated Use {@link ResetAuthoredExcludeSnapshot}. */
export function resetAuthoredExcludeSnapshot(): void {
    return ResetAuthoredExcludeSnapshot();
}

export function GetAuthoredExcludeSchemas(fallback?: string[]): string[] {
    if (authoredExcludeSchemas !== null) {
        return authoredExcludeSchemas;
    }
    return [...(fallback ?? [])];
}

/** @deprecated Use {@link GetAuthoredExcludeSchemas}. */
export function getAuthoredExcludeSchemas(fallback?: string[]): string[] {
    return GetAuthoredExcludeSchemas(fallback);
}

/**
 * Serializes a list of schema/field names as a SQL single-quoted string literal.
 * Plain names use comma-delimited transport for backward compatibility with SQL Server
 * and legacy callers; when any entry contains a comma or starts with `[`, encodes as a
 * lossless JSON array so downstream routines never split names containing commas.
 * Always escapes embedded single quotes (`'` -> `''`).
 */
function serializeRoutineListParam(items: readonly string[]): string {
    const needsJsonArray = items.some((item) => item.includes(',') || item.startsWith('['));
    const serialized = needsJsonArray ? JSON.stringify(items) : items.join(',');
    return `'${serialized.replace(/'/g, "''")}'`;
}

/**
 * Named-parameter lists for a heal SP call.
 * `@IncludedSchemaNames` is omitted when `includeSchemas` is empty so classic
 * MJ (no include list) keeps the historical EXEC shape.
 */
export function BuildHealSchemaRoutineParams(options: {
    authoredExclude: string[];
    includeSchemas?: string[] | null;
    entityIDs?: string[];
    /**
     * Field names the prune must never delete. Only meaningful for
     * `spDeleteUnneededEntityFields`, and only passed when that routine is known to accept
     * `@ProtectedFieldNames` — see `ManageMetadataBase.pruneSupportsProtectedFieldNames`.
     * Named `ProtectedFieldNames` on both dialects (PostgreSQL prefixes `p_`).
     */
    protectedFieldNames?: string[];
}): HealSchemaRoutineParams {
    const excludeItems = options.authoredExclude.map((s) => s.trim()).filter((s) => s.length > 0);
    const values: string[] = [serializeRoutineListParam(excludeItems)];
    const names: string[] = ['ExcludedSchemaNames'];

    if (options.entityIDs !== undefined && options.entityIDs.length > 0) {
        const cleanEntityIds = options.entityIDs.map((id) => id.trim()).filter((id) => id.length > 0);
        if (cleanEntityIds.length > 0) {
            values.push(`'${cleanEntityIds.join(',').replace(/'/g, "''")}'`);
            names.push('EntityIDs');
        }
    }

    const include = (options.includeSchemas ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
    if (include.length > 0) {
        values.push(serializeRoutineListParam(include));
        names.push('IncludedSchemaNames');
    }

    const protectedFields = (options.protectedFieldNames ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
    if (protectedFields.length > 0) {
        values.push(serializeRoutineListParam(protectedFields));
        names.push('ProtectedFieldNames');
    }

    return { Values: values, Names: names };
}

/** @deprecated Use {@link BuildHealSchemaRoutineParams}. */
export function buildHealSchemaRoutineParams(options: {
    authoredExclude: string[];
    includeSchemas?: string[] | null;
    entityIDs?: string[];
}): HealSchemaRoutineParams {
    return BuildHealSchemaRoutineParams(options);
}
