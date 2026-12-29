/**
 * Pure L0 identifier comparison helper — zero `@memberjunction/global` dependency.
 * Compares RFC-4122 UUIDs case-insensitively (SQL Server uppercase vs PostgreSQL lowercase)
 * while preserving exact case sensitivity on non-UUID string identifiers.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns `true` when two string identifiers represent the same logical key. */
export function IdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (UUID_PATTERN.test(a) && UUID_PATTERN.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return false;
}

/** Returns a canonical Map/Set lookup key (lowercased for UUIDs, exact for other strings). */
export function NormalizeIdKey(id: string): string {
  return UUID_PATTERN.test(id) ? id.toLowerCase() : id;
}

/** Returns `true` when `list` already contains an identifier matching `target`. */
export function HasId(list: readonly string[], target: string): boolean {
  return list.some((entry) => IdsEqual(entry, target));
}
