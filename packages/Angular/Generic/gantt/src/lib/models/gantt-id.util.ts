/**
 * Pure L1A identifier comparison helpers — zero `@memberjunction/global` dependency.
 * Compares RFC-4122 UUIDs case-insensitively (SQL Server uppercase vs PostgreSQL lowercase)
 * while preserving exact case sensitivity on non-UUID string identifiers.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns `true` when two string identifiers represent the same logical key. */
export function GanttIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    if (UUID_PATTERN.test(a) && UUID_PATTERN.test(b)) {
        return a.toLowerCase() === b.toLowerCase();
    }
    return false;
}

/** Returns a canonical Map/Set lookup key (lowercased for UUIDs, exact for non-UUID strings). */
export function GanttNormalizeIdKey(id: string): string {
    return UUID_PATTERN.test(id) ? id.toLowerCase() : id;
}

/** Returns `true` when `values` contains a matching identifier under {@link GanttIdsEqual}. */
export function GanttHasId(values: ReadonlyArray<string>, target: string): boolean {
    return values.some((entry) => GanttIdsEqual(entry, target));
}
