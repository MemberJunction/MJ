import { Component, inject } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { BaseDashboard } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';

/** Admin app, nav item and section that now hold entity permissions. */
const SECURITY_CENTER_APP = 'Admin';
const SECURITY_CENTER_NAV_ITEM = 'Identity & Access';
const SECURITY_CENTER_SECTION = 'security';

/**
 * Stands in for the retired Entity Permissions dashboard. Entity, field and row-level access are
 * edited in the Security Center (Admin → Identity & Access); this page says so and opens it.
 * The `EntityPermissions` registration is kept so existing `MJ: Dashboards` rows that name this
 * driver class still render something useful.
 */
@Component({
  standalone: false,
  selector: 'mj-entity-permissions',
  template: `
    <mj-empty-state
      Icon="fa-solid fa-shield-halved"
      Title="Entity permissions have moved"
      Message="Entity, field and row-level access are now managed in the Security Center, under Admin → Identity & Access."
      ActionText="Open Security Center"
      ActionIcon="fa-solid fa-arrow-right"
      (Action)="OpenSecurityCenter()">
    </mj-empty-state>
  `,
})
@RegisterClass(BaseDashboard, 'EntityPermissions')
export class EntityPermissionsComponent extends BaseDashboard {
  private readonly appManager = inject(ApplicationManager, { optional: true });

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Permissions';
  }

  /** Opens Admin → Identity & Access on the Security Center section. */
  public OpenSecurityCenter(): void {
    const adminApp = this.appManager?.GetAppByName(SECURITY_CENTER_APP);
    if (!adminApp) {
      return;
    }
    void this.navigationService.OpenNavItemByName(
      SECURITY_CENTER_NAV_ITEM,
      { queryParams: { section: SECURITY_CENTER_SECTION } },
      adminApp.ID,
    );
  }

  protected initDashboard(): void {
    /* nothing to set up */
  }

  protected loadData(): void {
    /* nothing to load */
  }
}
