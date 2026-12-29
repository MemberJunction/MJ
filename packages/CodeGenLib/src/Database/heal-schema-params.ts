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

import type { DatabasePlatform } from '@memberjunction/core';
import { DbPlatform } from '../Config/config';
import { IsSchemaExcludedByConfig } from './exclude-tables';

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
 * Expands `%`-wildcard patterns in `excludeSchemas` against `knownSchemas` using
 * {@link IsSchemaExcludedByConfig} semantics (case-insensitive, literal `_`, and T-SQL bracket
 * escapes `[_]`/`[%]`/`[[]`). Used on SQL Server before invoking metadata-heal stored procedures
 * whose `STRING_SPLIT(@ExcludedSchemaNames, ',')` join matches schema names by exact equality.
 *
 * Non-wildcard entries are preserved verbatim. A wildcard pattern that matches one or more
 * schemas in `knownSchemas` expands to those concrete schema names (deduplicated
 * case-insensitively); if no schema matches (or `knownSchemas` is empty), the original
 * pattern is retained.
 */
export function ExpandWildcardExcludeSchemas(
    excludeSchemas: ReadonlyArray<string>,
    knownSchemas: ReadonlyArray<string>,
): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (name: string): void => {
        const trimmed = name.trim();
        if (trimmed.length === 0) {
            return;
        }
        const key = trimmed.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            out.push(trimmed);
        }
    };

    const cleanKnown = knownSchemas.map((s) => s.trim()).filter((s) => s.length > 0);
    for (const raw of excludeSchemas) {
        const entry = raw.trim();
        if (entry.length === 0) {
            continue;
        }
        if (!entry.includes('%')) {
            pushUnique(entry);
            continue;
        }
        const matches = cleanKnown.filter((schema) => IsSchemaExcludedByConfig(schema, [entry]));
        if (matches.length > 0) {
            for (const match of matches) {
                pushUnique(match);
            }
        } else {
            pushUnique(entry);
        }
    }
    return out;
}

/**
 * Serializes a list of schema/field names as a SQL single-quoted string literal.
 * On PostgreSQL, when any entry contains a comma or starts with `[`, encodes as a lossless JSON
 * array that `fnParseRoutineListParam` / `spDeleteUnneededEntityFields` decode via `jsonb`.
 * On SQL Server, metadata-heal stored procedures parse parameters with `STRING_SPLIT(..., ',')`,
 * so plain escaped CSV is always emitted to avoid breaking every exclusion in the list.
 * Always escapes embedded single quotes (`'` -> `''`).
 */
function serializeRoutineListParam(items: readonly string[], platform: DatabasePlatform): string {
    const needsJsonArray =
        platform === 'postgresql' &&
        items.some((item) => item.includes(',') || item.startsWith('['));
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
    /**
     * Target database platform controlling list-parameter serialization (JSON array on PostgreSQL
     * when values contain commas/leading brackets; plain CSV on SQL Server). Defaults to
     * {@link DbPlatform}.
     */
    platform?: DatabasePlatform;
}): HealSchemaRoutineParams {
    const platform = options.platform ?? DbPlatform();
    const excludeItems = options.authoredExclude.map((s) => s.trim()).filter((s) => s.length > 0);
    const values: string[] = [serializeRoutineListParam(excludeItems, platform)];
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
        values.push(serializeRoutineListParam(include, platform));
        names.push('IncludedSchemaNames');
    }

    const protectedFields = (options.protectedFieldNames ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
    if (protectedFields.length > 0) {
        values.push(serializeRoutineListParam(protectedFields, platform));
        names.push('ProtectedFieldNames');
    }

    return { Values: values, Names: names };
}

/** @deprecated Use {@link BuildHealSchemaRoutineParams}. */
export function buildHealSchemaRoutineParams(options: {
    authoredExclude: string[];
    includeSchemas?: string[] | null;
    entityIDs?: string[];
    protectedFieldNames?: string[];
    platform?: DatabasePlatform;
}): HealSchemaRoutineParams {
    return BuildHealSchemaRoutineParams(options);
}
