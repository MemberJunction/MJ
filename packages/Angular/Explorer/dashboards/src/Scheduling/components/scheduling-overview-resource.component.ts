import { Component, OnInit } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';

/**
 * Scheduling Dashboard Resource — thin shim. The inner component owns its own
 * `<mj-page-layout>` + `<mj-page-header>` chrome (see scheduling-overview.component.html).
 */
@RegisterClass(BaseResourceComponent, 'SchedulingDashboardResource')
@Component({
  standalone: false,
  selector: 'mj-scheduling-dashboard-resource',
  template: `<app-scheduling-overview [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-scheduling-overview>`
})
export class SchedulingOverviewResourceComponent extends BaseResourceComponent implements OnInit {
  public InitialChildState: UserSettingObject = {};

  ngOnInit(): void {
    super.ngOnInit();
    const params = this.GetQueryParams();
    if ('autoRefresh' in params) {
      this.InitialChildState = { autoRefreshEnabled: params['autoRefresh'] !== 'false' };
    }
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    if ('autoRefresh' in params) {
      this.InitialChildState = { autoRefreshEnabled: params['autoRefresh'] !== 'false' };
    }
  }

  public OnChildStateChange(state: UserSettingObject): void {
    const autoRefresh = state['autoRefreshEnabled'];
    this.UpdateQueryParams({
      autoRefresh: autoRefresh === false ? 'false' : null,
    });
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Dashboard';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-gauge-high';
  }
}
