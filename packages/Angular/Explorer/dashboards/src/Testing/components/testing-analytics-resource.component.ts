import { Component, OnInit, OnDestroy } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';

/**
 * Testing Analytics Resource — thin shim that renders the inner component.
 * The inner owns its own <mj-page-layout> + <mj-page-header> when used standalone.
 */
@RegisterClass(BaseResourceComponent, 'TestingAnalyticsResource')
@Component({
  standalone: false,
  selector: 'mj-testing-analytics-resource',
  template: `<app-testing-analytics [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-testing-analytics>`,
  styles: [`:host { display: block; width: 100%; height: 100%; }`]
})
export class TestingAnalyticsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  public InitialChildState: UserSettingObject | null = null;

  ngOnInit(): void {
    super.ngOnInit();
    this.applyQueryParams(this.GetQueryParams());
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
  }

  public OnChildStateChange(state: UserSettingObject): void {
    const days = typeof state['selectedDays'] === 'number' ? state['selectedDays'] : null;
    this.UpdateQueryParams({
      days: days && days !== 30 ? String(days) : null,
    });
  }

  private applyQueryParams(params: Record<string, string>): void {
    const days = Number(params['days']);
    if (Number.isFinite(days) && days > 0) {
      this.InitialChildState = { selectedDays: days };
    }
  }

  ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Analytics';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-chart-bar';
  }
}
