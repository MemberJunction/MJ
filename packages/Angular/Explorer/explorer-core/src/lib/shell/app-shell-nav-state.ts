import { Subscription } from 'rxjs';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseApplication, NavItem, WorkspaceConfiguration, WorkspaceStateManager } from '@memberjunction/ng-base-application';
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
    this.NavItems = items.filter(item => !item.Status || item.Status === 'Active');
    this.ActiveNavItem = this.findActiveItem(config);
    this.onChanged();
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
