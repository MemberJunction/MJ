import { IsUuidString } from '@memberjunction/record-preview-core';

/** Case-insensitive ID equality helper for L0/L1 (zero MJ runtime dependency). */
export function InboxIdsEqual(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Record keys are case-sensitive for entities with natural keys. Only UUIDs can be case-folded. */
export function NormalizeInboxRecordKey(value: string): string {
  const key = value.trim();
  return IsUuidString(key) ? key.toLowerCase() : key;
}
