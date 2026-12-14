/**
 * The roles every MemberJunction database ships with. The Role table has no flag for them, so they
 * are known by name — the same three names the server protects in
 * `SyncRolesUsersResolver.StandardRoles` (`@memberjunction/server`). Keep the two lists in step.
 */
export const SYSTEM_ROLE_NAMES: readonly string[] = ['Developer', 'Integration', 'UI'];

/**
 * True when the name is one of the roles MemberJunction ships. Compared the way the server compares
 * it: ignoring case and surrounding whitespace.
 */
export function IsSystemRoleName(name: string | null | undefined): boolean {
  const normalized = name?.trim().toLowerCase();
  if (!normalized) return false;
  return SYSTEM_ROLE_NAMES.some(systemName => systemName.toLowerCase() === normalized);
}
