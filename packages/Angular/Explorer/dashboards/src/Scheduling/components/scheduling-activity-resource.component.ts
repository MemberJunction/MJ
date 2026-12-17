import { Component, OnInit } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';

/**
 * Scheduling Activity Resource — thin shim. The inner component owns its own
 * `<mj-page-layout>` + `<mj-page-header>` chrome (see scheduling-activity.component.html).
 */
@RegisterClass(BaseResourceComponent, 'SchedulingActivityResource')
@Component({
  standalone: false,
  selector: 'mj-scheduling-activity-resource',
  template: `<app-scheduling-activity [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-scheduling-activity>`
})
export class SchedulingActivityResourceComponent extends BaseResourceComponent implements OnInit {
  public InitialChildState: UserSettingObject = {};

  ngOnInit(): void {
    super.ngOnInit();
    this.applyQueryParams(this.GetQueryParams());
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
  }

  public OnChildStateChange(state: UserSettingObject): void {
    const searchTerm = typeof state['searchTerm'] === 'string' ? state['searchTerm'].trim() : '';
    const statusFilter = typeof state['statusFilter'] === 'string' ? state['statusFilter'] : '';
    const jobNameFilter = typeof state['jobNameFilter'] === 'string' ? state['jobNameFilter'] : '';
    const timeRange = typeof state['timeRange'] === 'string' ? state['timeRange'] : '';
    this.UpdateQueryParams({
      q: searchTerm || null,
      status: statusFilter || null,
      job: jobNameFilter || null,
      range: timeRange && timeRange !== '7d' ? timeRange : null,
    });
  }

  private applyQueryParams(params: Record<string, string>): void {
    const next: UserSettingObject = {};
    if ('q' in params) next['searchTerm'] = params['q'] ?? '';
    if ('status' in params) next['statusFilter'] = params['status'] ?? '';
    if ('job' in params) next['jobNameFilter'] = params['job'] ?? '';
    if ('range' in params) next['timeRange'] = params['range'] ?? '';
    if (Object.keys(next).length > 0) {
      this.InitialChildState = next;
    }
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Activity';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-clock-rotate-left';
  }
}
