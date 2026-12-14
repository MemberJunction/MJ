import { DynamicNavItem, NavItem, WorkspaceTab } from '@memberjunction/ng-base-application';

/**
 * True when `item` is the nav item the given active tab belongs to. Shared by the stock app
 * nav and by AppShellNavState, so a custom region marks the same item current.
 */
export function IsNavItemActiveForTab(item: NavItem, activeTab: WorkspaceTab): boolean {
  // Check if nav item has a custom matching function (for dynamic items)
  const dynamicItem = item as DynamicNavItem;
  if (typeof dynamicItem.isActiveMatch === 'function') {
    return dynamicItem.isActiveMatch(activeTab);
  }

  const config = activeTab.configuration || {};

  // Match by DriverClass (most reliable for Custom resource types, always set correctly)
  if (item.DriverClass && (config['driverClass'] === item.DriverClass || config['resourceTypeDriverClass'] === item.DriverClass)) {
    return true;
  }

  // Match by navItemName from config (reliable, set when nav item opens)
  if (config['navItemName'] && config['navItemName'] === item.Label) {
    return true;
  }

  // Match by route (for route-based nav items)
  if (item.Route && config['route'] === item.Route) {
    return true;
  }

  // NOTE: We intentionally do NOT match by activeTab.title here.
  // Tab titles can be stale (updated asynchronously by DisplayNameChangedEvent
  // from cached components) and cause double-matches where two nav items
  // both appear active. DriverClass and navItemName are sufficient.
  return false;
}
