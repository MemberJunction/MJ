/** A nav item that moved to another application (or from a retired application). */
export interface MovedNavItem {
  FromApplication: string;
  FromNavItem: string;
  ToApplication: string;
  ToNavItem: string;
  /** True when `FromApplication` was retired (`Status: 'Deprecated'`) and excluded from active apps. */
  FromApplicationRetired?: boolean;
  /** Optional legacy URL path slug for `FromApplication` (defaults to kebab-case of `FromApplication`). */
  FromApplicationPath?: string;
  /** Optional legacy `section` query param on `FromNavItem` for section-specific redirects. */
  FromSection?: string;
  /** Optional default query parameters to append at the destination (overridden by incoming query params). */
  ToQueryParams?: Record<string, string>;
}

/** Nav items that moved or belong to consolidated/retired apps. Requests and Home pins redirect cleanly. */
export const MOVED_NAV_ITEMS: readonly MovedNavItem[] = [
  { FromApplication: 'Data Explorer', FromNavItem: 'Dashboards', ToApplication: 'Dashboards', ToNavItem: 'Library' },
  { FromApplication: 'Chat', FromNavItem: 'Tasks', ToApplication: 'Chat', ToNavItem: 'Agent Activity' },
  { FromApplication: 'Chat', FromNavItem: 'Collections', ToApplication: 'Chat', ToNavItem: 'Library' },
  // Declarative application consolidations (Status: 'Deprecated' sources or renamed host apps)
  { FromApplication: 'Agent Feedback', FromApplicationPath: 'agent-feedback', FromNavItem: 'All Feedback', ToApplication: 'AI', ToNavItem: 'Observe', FromApplicationRetired: true, ToQueryParams: { section: 'feedback' } },
  { FromApplication: 'File Browser', FromApplicationPath: 'file-browser', FromNavItem: 'Browse Files', ToApplication: 'Library', ToNavItem: 'File Browser', FromApplicationRetired: true },
  { FromApplication: 'Realtime Recordings', FromApplicationPath: 'realtime-recordings', FromNavItem: 'Recordings', ToApplication: 'Notetaker', ToNavItem: 'Recordings', FromApplicationRetired: true },
  { FromApplication: 'Theme Studio', FromApplicationPath: 'theme-studio', FromNavItem: 'Theme Studio', ToApplication: 'Appearance Studio', ToNavItem: 'Theme Studio', FromApplicationRetired: true },
  { FromApplication: 'Theme Studio', FromApplicationPath: 'theme-studio', FromNavItem: 'Manage Themes', ToApplication: 'Appearance Studio', ToNavItem: 'Manage Themes', FromApplicationRetired: true },
  { FromApplication: 'Login Studio', FromApplicationPath: 'login-studio', FromNavItem: 'Sign-in Page', ToApplication: 'Appearance Studio', ToNavItem: 'Sign-in Page', FromApplicationRetired: true },
  { FromApplication: 'Permissions', FromApplicationPath: 'permissions', FromNavItem: 'User Access', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'user-access' } },
  { FromApplication: 'Permissions', FromApplicationPath: 'permissions', FromNavItem: 'Resource Access', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'resource-access' } },
  { FromApplication: 'Permissions', FromApplicationPath: 'permissions', FromNavItem: 'Audit Log', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'permission-audit' } },
  { FromApplication: 'Credentials', FromApplicationPath: 'credentials', FromNavItem: 'Overview', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'credentials' } },
  { FromApplication: 'Credentials', FromApplicationPath: 'credentials', FromNavItem: 'Credentials', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'credentials-list' } },
  { FromApplication: 'Credentials', FromApplicationPath: 'credentials', FromNavItem: 'Types', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'credentials-types' } },
  { FromApplication: 'Credentials', FromApplicationPath: 'credentials', FromNavItem: 'Categories', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'credentials-categories' } },
  { FromApplication: 'Credentials', FromApplicationPath: 'credentials', FromNavItem: 'Audit Log', ToApplication: 'Admin', ToNavItem: 'Identity & Access', FromApplicationRetired: true, ToQueryParams: { section: 'credentials-audit' } },
  // Admin redesign consolidations (6 tabs -> 4 tabs, ERD moved to Data Explorer)
  { FromApplication: 'Admin', FromNavItem: 'Data & Schema', FromSection: 'database-designer', ToApplication: 'Admin', ToNavItem: 'System & Dev', ToQueryParams: { section: 'database-designer' } },
  { FromApplication: 'Admin', FromNavItem: 'Data & Schema', FromSection: 'query-browser', ToApplication: 'Data Explorer', ToNavItem: 'Queries' },
  { FromApplication: 'Admin', FromNavItem: 'Data & Schema', FromSection: 'queries', ToApplication: 'Data Explorer', ToNavItem: 'Queries' },
  { FromApplication: 'Admin', FromNavItem: 'Data & Schema', ToApplication: 'Data Explorer', ToNavItem: 'ERD' },
  { FromApplication: 'Admin', FromNavItem: 'Monitoring', ToApplication: 'Admin', ToNavItem: 'System & Dev', ToQueryParams: { section: 'observatory' } },
  { FromApplication: 'Admin', FromNavItem: 'Developer Tools', ToApplication: 'Admin', ToNavItem: 'System & Dev', ToQueryParams: { section: 'graphql' } },
  { FromApplication: 'Admin', FromNavItem: 'Execution Limits', ToApplication: 'Admin', ToNavItem: 'System & Dev', ToQueryParams: { section: 'execution-limits' } },
  { FromApplication: 'Admin', FromNavItem: 'Metadata Overrides', ToApplication: 'Admin', ToNavItem: 'System & Dev', ToQueryParams: { section: 'metadata-overrides' } },
  // Integrations redesign consolidation (5 tabs -> 4 tabs, Connector analytics consolidated into Activity)
  { FromApplication: 'Integrations', FromNavItem: 'Connector analytics', ToApplication: 'Integrations', ToNavItem: 'Activity', ToQueryParams: { view: 'telemetry' } },
  // AI App v2 5-group consolidation (9 flat tabs -> Operate / Govern / Infra / Build / Observe)
  { FromApplication: 'AI', FromNavItem: 'Overview', ToApplication: 'AI', ToNavItem: 'Operate', ToQueryParams: { section: 'overview' } },
  { FromApplication: 'AI', FromNavItem: 'Agent Requests', ToApplication: 'AI', ToNavItem: 'Operate', ToQueryParams: { section: 'agent-requests' } },
  { FromApplication: 'AI', FromNavItem: 'Agents', ToApplication: 'AI', ToNavItem: 'Build', ToQueryParams: { section: 'agents' } },
  { FromApplication: 'AI', FromNavItem: 'Prompts', ToApplication: 'AI', ToNavItem: 'Build', ToQueryParams: { section: 'prompts' } },
  { FromApplication: 'AI', FromNavItem: 'MCP', ToApplication: 'AI', ToNavItem: 'Build', ToQueryParams: { section: 'mcp' } },
  { FromApplication: 'AI', FromNavItem: 'Models', ToApplication: 'AI', ToNavItem: 'Infra', ToQueryParams: { section: 'models' } },
  { FromApplication: 'AI', FromNavItem: 'Configuration', ToApplication: 'AI', ToNavItem: 'Infra', ToQueryParams: { section: 'configurations' } },
  { FromApplication: 'AI', FromNavItem: 'Analytics', ToApplication: 'AI', ToNavItem: 'Observe', ToQueryParams: { section: 'executive-summary' } },
  { FromApplication: 'AI', FromNavItem: 'Feedback', ToApplication: 'AI', ToNavItem: 'Observe', ToQueryParams: { section: 'feedback' } },
];

/** True when two names are the same without regard to case or outer spaces. */
function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Normalizes an application name or path segment to lowercase kebab-case for slug comparison. */
function normalizeSlug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** True when `appNameOrPath` matches a move's `FromApplication` by name or URL slug. */
function matchesFromApplication(move: MovedNavItem, appNameOrPath: string): boolean {
  if (sameName(move.FromApplication, appNameOrPath)) {
    return true;
  }
  const slug = normalizeSlug(appNameOrPath);
  if (!slug) {
    return false;
  }
  if (move.FromApplicationPath && normalizeSlug(move.FromApplicationPath) === slug) {
    return true;
  }
  return normalizeSlug(move.FromApplication) === slug;
}

/** The move of a nav item, or null. Matches `FromApplication` by name or path slug without regard to case. */
export function FindMovedNavItem(
  applicationName: string,
  navItemName: string,
  moves: readonly MovedNavItem[] = MOVED_NAV_ITEMS,
  section?: string
): MovedNavItem | null {
  if (section) {
    const sectionMatch = moves.find(
      m => matchesFromApplication(m, applicationName) && sameName(m.FromNavItem, navItemName) && m.FromSection && sameName(m.FromSection, section)
    );
    if (sectionMatch) {
      return sectionMatch;
    }
  }
  return moves.find(m => !m.FromSection && matchesFromApplication(m, applicationName) && sameName(m.FromNavItem, navItemName)) ?? null;
}

/** Default move for a retired/consolidated application referenced only by app name or path slug. */
export function FindRetiredApplicationMove(appNameOrPath: string, moves: readonly MovedNavItem[] = MOVED_NAV_ITEMS): MovedNavItem | null {
  return moves.find(m => m.FromApplicationRetired === true && matchesFromApplication(m, appNameOrPath)) ?? null;
}

/** The app in `apps` that the nav item moved to, or undefined when the list does not have it. Names compare as in {@link FindMovedNavItem}. */
export function FindMovedNavItemApp<T extends { Name: string }>(moved: MovedNavItem, apps: readonly T[]): T | undefined {
  return apps.find(app => sameName(app.Name, moved.ToApplication));
}

/** The parts of an application that {@link ResolveMovedNavItem} reads. */
export interface MovedNavItemApp {
  Name: string;
  Path?: string;
  GetNavItems(): Promise<{ Label: string }[]>;
}

/** A move that applies to a request, with the app the nav item moved to. */
export interface ResolvedMovedNavItem<T> {
  Move: MovedNavItem;
  App: T;
}

/**
 * Where a request for a nav item of the app named `applicationName` goes when the nav item moved: the move and the
 * app in `apps` that it moved to. Null when the nav item did not move, `apps` lacks the old app (unless
 * `FromApplicationRetired` is true) or the old app still has the nav item, or `apps` lacks the new app.
 */
export async function ResolveMovedNavItem<T extends MovedNavItemApp>(
  applicationName: string,
  navItemName: string,
  apps: readonly T[],
  moves: readonly MovedNavItem[] = MOVED_NAV_ITEMS,
  section?: string
): Promise<ResolvedMovedNavItem<T> | null> {
  const moved = FindMovedNavItem(applicationName, navItemName, moves, section);
  if (!moved) {
    return null;
  }
  const oldApp = apps.find(app => matchesFromApplication(moved, app.Name));
  if (!moved.FromApplicationRetired) {
    if (!oldApp || (await oldApp.GetNavItems()).some(item => sameName(item.Label, navItemName))) {
      return null;
    }
  } else if (oldApp && (await oldApp.GetNavItems()).some(item => sameName(item.Label, navItemName))) {
    return null;
  }
  const newApp = FindMovedNavItemApp(moved, apps);
  return newApp ? { Move: moved, App: newApp } : null;
}

/**
 * Resolves a retired-application route (`/app/<retired-app>`) or app-level Home pin without a nav item name
 * to its consolidated target app and default nav item.
 */
export function ResolveRetiredApplication<T extends { Name: string }>(
  appNameOrPath: string,
  apps: readonly T[],
  moves: readonly MovedNavItem[] = MOVED_NAV_ITEMS
): ResolvedMovedNavItem<T> | null {
  const moved = FindRetiredApplicationMove(appNameOrPath, moves);
  if (!moved) {
    return null;
  }
  const stillActive = apps.some(app => matchesFromApplication(moved, app.Name));
  if (stillActive) {
    return null;
  }
  const newApp = FindMovedNavItemApp(moved, apps);
  return newApp ? { Move: moved, App: newApp } : null;
}
