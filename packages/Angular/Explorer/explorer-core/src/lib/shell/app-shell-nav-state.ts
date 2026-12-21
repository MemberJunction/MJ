import { Subscription } from 'rxjs';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseApplication, DynamicNavItem, NavItem, WorkspaceConfiguration, WorkspaceStateManager } from '@memberjunction/ng-base-application';
import { SharedService } from '@memberjunction/ng-shared';
import { IsNavItemActiveForTab } from './components/header/nav-item-active';

/**
 * Keeps one application's nav items and active item current for a shell region. Created by
 * the shell only while a region is mounted, so stock Explorer pays nothing for it.
 */
export class AppShellNavState {
  public NavItems: NavItem[] = [];
  public ActiveNavItem: NavItem | null = null;

  private subscription: Subscription | null = null;
  /** Guards against a slow GetNavItems resolving after a newer one. */
  private generation = 0;
  private servicesInjected = false;

  constructor(
    private readonly app: BaseApplication,
    private readonly workspaceManager: WorkspaceStateManager,
    private readonly sharedService: SharedService | null,
    private readonly onChanged: () => void
  ) {}

  public Start(): void {
    this.subscription = this.workspaceManager.Configuration.subscribe(config => {
      void this.refresh(config);
    });
  }

  public Stop(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.generation++;
  }

  private async refresh(config: WorkspaceConfiguration | null): Promise<void> {
    const generation = ++this.generation;
    this.injectServicesOnce();
    const items = (await this.app.GetNavItems()) || [];
    if (generation !== this.generation) {
      return;
    }
    const nextItems = items.filter(item => !item.Status || item.Status === 'Active');
    const itemsChanged = !navItemsEqual(this.NavItems, nextItems);
    if (itemsChanged) {
      this.NavItems = nextItems;
    }
    const nextActive = this.findActiveItem(config);
    const activeChanged = nextActive !== this.ActiveNavItem;
    if (activeChanged) {
      this.ActiveNavItem = nextActive;
    }
    if (itemsChanged || activeChanged) {
      this.onChanged();
    }
  }

  private findActiveItem(config: WorkspaceConfiguration | null): NavItem | null {
    const activeTab = config?.tabs.find(tab => tab.id === config.activeTabId);
    if (!activeTab || !UUIDsEqual(activeTab.applicationId, this.app.ID)) {
      return null;
    }
    return this.NavItems.find(item => IsNavItemActiveForTab(item, activeTab)) ?? null;
  }

  private injectServicesOnce(): void {
    if (this.servicesInjected) {
      return;
    }
    // Same as AppNavComponent: some applications (Home) need these to build dynamic items.
    const appWithServices = this.app as BaseApplication & {
      SetWorkspaceManager?: (manager: WorkspaceStateManager) => void;
      SetSharedService?: (service: SharedService) => void;
    };
    if (typeof appWithServices.SetWorkspaceManager === 'function') {
      appWithServices.SetWorkspaceManager(this.workspaceManager);
    }
    if (this.sharedService && typeof appWithServices.SetSharedService === 'function') {
      appWithServices.SetSharedService(this.sharedService);
    }
    this.servicesInjected = true;
  }
}

/** Value equality for two active nav-item lists so unchanged refreshes keep the same array reference. */
function navItemsEqual(a: NavItem[], b: NavItem[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (!navItemEqual(a[i], b[i])) {
      return false;
    }
  }
  return true;
}

function isDynamicNavItem(item: NavItem): boolean {
  const dynamic = item as DynamicNavItem;
  return dynamic.isDynamic === true || typeof dynamic.isActiveMatch === 'function';
}

function navItemEqual(a: NavItem, b: NavItem): boolean {
  if (a === b) {
    return true;
  }
  // Dynamic items can carry closures (isActiveMatch) or ephemeral snapshots; never keep an old object.
  if (isDynamicNavItem(a) || isDynamicNavItem(b)) {
    return false;
  }
  return valuesEqual(a, b, new Set<unknown>());
}

function valuesEqual(a: unknown, b: unknown, seen: Set<unknown>): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  if (seen.has(a)) {
    return false;
  }
  seen.add(a);
  try {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (!valuesEqual(a[i], b[i], seen)) {
          return false;
        }
      }
      return true;
    }
    if (!isPlainObject(a) || !isPlainObject(b)) {
      return false;
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) {
      return false;
    }
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) {
        return false;
      }
      if (!valuesEqual(a[key], b[key], seen)) {
        return false;
      }
    }
    return true;
  } finally {
    seen.delete(a);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
