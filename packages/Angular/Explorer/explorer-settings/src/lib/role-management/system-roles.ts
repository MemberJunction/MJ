/**
 * The roles every MemberJunction database starts with — the same three names the server protects
 * in `SyncRolesUsersResolver.StandardRoles` (`@memberjunction/server`), and the ones CodeGen grants
 * default permissions to on each new entity. Keep the two lists in step.
 */
export const STANDARD_ROLE_NAMES: readonly string[] = ['Developer', 'Integration', 'UI'];

/**
 * The roles MemberJunction ships for one feature each, from `metadata/roles/.roles.json`. Server
 * and Explorer code finds `Magic Link Baseline`, `Support & Compliance` and `Widget Guest` by these
 * names, so a rename silently switches the security check off; `Feedback Reviewer` and `System` are
 * found by ID, so a delete does. Keep this list in step with that file.
 */
export const FEATURE_ROLE_NAMES: readonly string[] = [
  'Feedback Reviewer',
  'Magic Link Baseline',
  'Support & Compliance',
  'System',
  'Widget Guest',
];

/**
 * Every role MemberJunction ships. The Role table has no flag for them, so they are known by name.
 * By name and not by ID on purpose: a shipped role that was renamed before this lock existed stays
 * editable, which is how an Owner puts its name back.
 */
export const SYSTEM_ROLE_NAMES: readonly string[] = [...STANDARD_ROLE_NAMES, ...FEATURE_ROLE_NAMES];

/**
 * True when the name is one of the roles MemberJunction ships. Compared the way the server compares
 * it: ignoring case and surrounding whitespace.
 */
export function IsSystemRoleName(name: string | null | undefined): boolean {
  const normalized = name?.trim().toLowerCase();
  if (!normalized) return false;
  return SYSTEM_ROLE_NAMES.some(systemName => systemName.toLowerCase() === normalized);
}
