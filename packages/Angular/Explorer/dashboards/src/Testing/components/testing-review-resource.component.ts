import { Component, OnInit, OnDestroy } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';

/**
 * Testing Review Resource — thin shim that renders the inner component.
 * The inner component owns its own <mj-page-layout> + <mj-page-header>
 * when used standalone, and hides its chrome via [HideToolbar]="true"
 * when embedded inside the parent dashboard.
 */
@RegisterClass(BaseResourceComponent, 'TestingReviewResource')
@Component({
  standalone: false,
  selector: 'mj-testing-review-resource',
  template: `<app-testing-review [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-testing-review>`,
  styles: [`:host { display: block; width: 100%; height: 100%; }`]
})
export class TestingReviewResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  public InitialChildState: UserSettingObject | null = null;

  ngOnInit(): void {
    super.ngOnInit();
    const params = this.GetQueryParams();
    if (params['view']) {
      this.InitialChildState = { viewMode: params['view'] };
    }
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    if (params['view']) {
      this.InitialChildState = { viewMode: params['view'] };
    }
  }

  public OnChildStateChange(state: UserSettingObject): void {
    const view = typeof state['viewMode'] === 'string' && state['viewMode'] !== 'pending' ? state['viewMode'] : null;
    this.UpdateQueryParams({ view });
  }

  ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Review & Judges';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-scale-balanced';
  }
}
