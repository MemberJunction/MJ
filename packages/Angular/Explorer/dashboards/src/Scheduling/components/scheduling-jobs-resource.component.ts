import { Component, OnInit } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';

/**
 * Scheduling Jobs Resource — thin shim. The inner component owns its own
 * `<mj-page-layout>` + `<mj-page-header>` chrome (see scheduling-jobs.component.html).
 */
@RegisterClass(BaseResourceComponent, 'SchedulingJobsResource')
@Component({
  standalone: false,
  selector: 'mj-scheduling-jobs-resource',
  template: `<app-scheduling-jobs [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-scheduling-jobs>`
})
export class SchedulingJobsResourceComponent extends BaseResourceComponent implements OnInit {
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
    const typeFilter = typeof state['typeFilter'] === 'string' ? state['typeFilter'] : '';
    this.UpdateQueryParams({
      q: searchTerm || null,
      status: statusFilter || null,
      type: typeFilter || null,
    });
  }

  private applyQueryParams(params: Record<string, string>): void {
    const next: UserSettingObject = {};
    if ('q' in params) next['searchTerm'] = params['q'] ?? '';
    if ('status' in params) next['statusFilter'] = params['status'] ?? '';
    if ('type' in params) next['typeFilter'] = params['type'] ?? '';
    if (Object.keys(next).length > 0) {
      this.InitialChildState = next;
    }
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Jobs';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-calendar-check';
  }
}
