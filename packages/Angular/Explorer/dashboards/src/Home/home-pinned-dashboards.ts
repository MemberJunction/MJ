/**
 * @fileoverview Pure helpers for the dashboards pinned to Home: the type of a pin, the dashboard a pin opens, the
 * names dashboard pins show, and the list, filter and lookup of the Dashboards switcher.
 */
import type { MJDashboardEntity } from '@memberjunction/core-entities';
import { IsEntityBoundDashboard } from '@memberjunction/dashboards-core';
import { UUIDsEqual, UUIDSet } from '@memberjunction/global';
import type { HomeAppPinnedItem } from '@memberjunction/ng-shared';
import { ResolveNamedRecord } from './home-agent-context';

/** A dashboard the Dashboards switcher lists: a Config dashboard the user can open in Home. */
export interface HomeSwitcherDashboard {
  ID: string;
  Name: string;
  /** Optional short description shown in rich icon-tile switcher cards. */
  Description?: string;
  /** Optional Font Awesome icon class (from pin metadata or inferred from layout mode). */
  Icon?: string;
  /** Optional layout engine mode inferred from `UIConfigDetails`. */
  LayoutMode?: 'card-grid' | 'golden-layout';
}

/** Infers whether a Config dashboard uses Card Grid or Golden Layout from its JSON config. */
export function InferDashboardLayoutMode(dashboard: Pick<MJDashboardEntity, 'UIConfigDetails'>): 'card-grid' | 'golden-layout' {
  const raw = dashboard.UIConfigDetails;
  if (!raw) return 'golden-layout';
  try {
    const parsed = JSON.parse(raw) as { layoutMode?: string };
    return parsed?.layoutMode === 'card-grid' ? 'card-grid' : 'golden-layout';
  } catch {
    return 'golden-layout';
  }
}

/** Default Font Awesome icon class for a dashboard based on its layout mode. */
export function DefaultDashboardIcon(layoutMode: 'card-grid' | 'golden-layout'): string {
  return layoutMode === 'card-grid' ? 'fa-solid fa-grip' : 'fa-solid fa-table-columns';
}

const KNOWN_PIN_TYPES = ['Dashboards', 'User Views', 'Queries', 'Reports', 'Records', 'Custom', 'Actions'];

/**
 * A pin's resource type: its stored ResourceType when that is a known type, else its configuration's resourceType,
 * else a type read from its configuration keys (legacy pins). Unknown pins keep what they stored.
 */
export function ResolvePinResourceType(pin: HomeAppPinnedItem): string {
  const config = pin.Configuration;
  if (KNOWN_PIN_TYPES.includes(pin.ResourceType)) return pin.ResourceType;
  const configType = config['resourceType'];
  if (typeof configType === 'string' && KNOWN_PIN_TYPES.includes(configType)) return configType;
  if (config['dashboardId']) return 'Dashboards';
  if (config['viewId']) return 'User Views';
  if (config['queryId']) return 'Queries';
  if (config['reportId']) return 'Reports';
  if ((config['Entity'] || config['entity']) && config['recordId']) return 'Records';
  if (config['actionId']) return 'Actions';
  if (config['navItemName']) return 'Custom';
  return pin.ResourceType;
}

/** The dashboard a Dashboards pin opens: its dashboardId, else its recordId (a pin of an app's default dashboard tab). Null for other pins. */
export function DashboardIdOfPin(pin: HomeAppPinnedItem): string | null {
  if (ResolvePinResourceType(pin) !== 'Dashboards') return null;
  const id = pin.Configuration['dashboardId'] ?? pin.Configuration['recordId'];
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/** The dashboard with this id (any letter case), or null. */
export function FindDashboard<T extends { ID: string }>(dashboards: readonly T[], dashboardId: string | null): T | null {
  return dashboardId ? dashboards.find(d => UUIDsEqual(d.ID, dashboardId)) ?? null : null;
}

/** True for a dashboard Home shows in its dashboard view: a Config dashboard. Code dashboards open in a tab. */
export function CanShowInHome(dashboard: Pick<MJDashboardEntity, 'Type'> & { UIConfigDetails?: string | null }): boolean {
  return dashboard.Type === 'Config' && !IsEntityBoundDashboard(dashboard);
}

/** The names dashboard pins show, by pin id. A pin whose dashboard is not in `dashboards` is left out and shows its stored name. */
export function BuildPinDashboardNames(pins: readonly HomeAppPinnedItem[], dashboards: readonly MJDashboardEntity[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const pin of pins) {
    const dashboard = FindDashboard(dashboards, DashboardIdOfPin(pin));
    if (dashboard) names.set(pin.Id, dashboard.Name);
  }
  return names;
}

/** The pinned Config dashboards in pin order, each once. Pins whose dashboard is not in `dashboards` are left out. */
export function BuildPinnedDashboards(pins: readonly HomeAppPinnedItem[], dashboards: readonly MJDashboardEntity[]): HomeSwitcherDashboard[] {
  const result: HomeSwitcherDashboard[] = [];
  for (const pin of pins) {
    const dashboard = FindDashboard(dashboards, DashboardIdOfPin(pin));
    if (dashboard && CanShowInHome(dashboard) && !FindDashboard(result, dashboard.ID)) {
      const layoutMode = InferDashboardLayoutMode(dashboard);
      const description = dashboard.Description?.trim() || pin.Description?.trim() || undefined;
      result.push({
        ID: dashboard.ID,
        Name: dashboard.Name,
        Description: description,
        Icon: pin.Icon?.trim() || DefaultDashboardIcon(layoutMode),
        LayoutMode: layoutMode,
      });
    }
  }
  return result;
}

/**
 * Other accessible Config dashboards the user can open in Home that are not already pinned (and not excluded, such as
 * Home's own internal Card Grid record), sorted alphabetically by name.
 */
export function BuildOtherAccessibleDashboards(
  pinnedDashboards: readonly HomeSwitcherDashboard[],
  dashboards: readonly MJDashboardEntity[],
  excludeIds: readonly string[] = []
): HomeSwitcherDashboard[] {
  const excluded = new UUIDSet([
    ...pinnedDashboards.map(d => d.ID),
    ...excludeIds,
  ]);
  const seen = new UUIDSet();
  const result: HomeSwitcherDashboard[] = [];
  for (const dashboard of dashboards) {
    if (!CanShowInHome(dashboard)) continue;
    if (excluded.Has(dashboard.ID) || seen.Has(dashboard.ID)) continue;
    seen.Add(dashboard.ID);
    const layoutMode = InferDashboardLayoutMode(dashboard);
    result.push({
      ID: dashboard.ID,
      Name: dashboard.Name,
      Description: dashboard.Description?.trim() || undefined,
      Icon: DefaultDashboardIcon(layoutMode),
      LayoutMode: layoutMode,
    });
  }
  return result.sort((a, b) => a.Name.localeCompare(b.Name));
}

/** The dashboards whose name contains `query` (case-insensitive). An empty query keeps them all. */
export function FilterSwitcherDashboards(dashboards: readonly HomeSwitcherDashboard[], query: string): HomeSwitcherDashboard[] {
  const needle = query.trim().toLowerCase();
  return needle ? dashboards.filter(d => d.Name.toLowerCase().includes(needle)) : [...dashboards];
}

/** A pinned dashboard by id (any letter case), else by name (exact, then partial). Null on a miss. */
export function ResolvePinnedDashboardReference(reference: string, dashboards: readonly HomeSwitcherDashboard[]): HomeSwitcherDashboard | null {
  return FindDashboard(dashboards, reference.trim()) ?? ResolveNamedRecord(reference, dashboards);
}
