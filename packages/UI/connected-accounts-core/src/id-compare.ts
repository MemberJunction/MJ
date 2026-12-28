/**
 * Pure L0 identifier comparison utilities — zero external or `@memberjunction/global` dependencies.
 * Compares RFC-4122 UUIDs case-insensitively (SQL Server uppercase vs PostgreSQL lowercase)
 * while preserving exact case sensitivity for non-UUID identifiers.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns `true` when two identifiers represent the same logical entity/record ID. */
export function IdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  const cleanA = a.trim();
  const cleanB = b.trim();
  if (cleanA === cleanB) {
    return true;
  }
  if (UUID_PATTERN.test(cleanA) && UUID_PATTERN.test(cleanB)) {
    return cleanA.toLowerCase() === cleanB.toLowerCase();
  }
  return false;
}

/** Returns a canonical Map/Set lookup key (lowercased for UUIDs, trimmed exact string otherwise). */
export function NormalizeIdKey(id: string): string {
  const clean = id.trim();
  return UUID_PATTERN.test(clean) ? clean.toLowerCase() : clean;
}

/** Returns a canonical compound key for single-account `(kind, targetId)` lookup maps. */
export function BuildTargetBindingKey(kind: string, id: string): string {
  return `${kind}:${NormalizeIdKey(id)}`;
}

/**
 * Returns a globally scoped compound key `(accountId, kind, targetId)` so batcher entries
 * never collide across account switches or agent switches.
 */
export function BuildScopedBindingKey(accountId: string, kind: string, targetId: string): string {
  return `${NormalizeIdKey(accountId)}|${kind}:${NormalizeIdKey(targetId)}`;
}
