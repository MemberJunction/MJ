/**
 * Pure L0 case-insensitive identifier comparison helper (zero MJ runtime dependency).
 * Matches SQL Server uppercase UUIDs against PostgreSQL lowercase UUIDs cleanly.
 */
export function CalendarIdsEqual(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
