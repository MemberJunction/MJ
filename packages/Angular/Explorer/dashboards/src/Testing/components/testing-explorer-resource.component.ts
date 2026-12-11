import { Component, OnInit, OnDestroy } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';

/**
 * Testing Explorer Resource — thin shim that renders the inner component.
 * The inner owns its own <mj-page-layout> + <mj-page-header> when used standalone.
 */
@RegisterClass(BaseResourceComponent, 'TestingExplorerResource')
@Component({
  standalone: false,
  selector: 'mj-testing-explorer-resource',
  template: `<app-testing-explorer [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-testing-explorer>`,
  styles: [`:host { display: block; width: 100%; height: 100%; }`]
})
export class TestingExplorerResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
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
    const q = typeof state['searchTerm'] === 'string' ? state['searchTerm'].trim() : '';
    const view = state['viewMode'] === 'list' ? 'list' : null;
    const mode = (state['displayMode'] === 'suites' || state['displayMode'] === 'tests')
      ? String(state['displayMode'])
      : null;
    const suite = state['sidebarType'] === 'suite' && typeof state['sidebarId'] === 'string'
      ? state['sidebarId']
      : null;
    this.UpdateQueryParams({
      q: q || null,
      view,
      mode,
      suite,
    });
  }

  private applyQueryParams(params: Record<string, string>): void {
    const next: UserSettingObject = {};
    if ('q' in params) next['searchTerm'] = params['q'] ?? '';
    if (params['view'] === 'card' || params['view'] === 'list') next['viewMode'] = params['view'];
    if (params['mode'] === 'all' || params['mode'] === 'suites' || params['mode'] === 'tests') next['displayMode'] = params['mode'];
    if ('suite' in params) {
      next['sidebarType'] = params['suite'] ? 'suite' : 'all';
      next['sidebarId'] = params['suite'] || null;
    }
    if (Object.keys(next).length > 0) {
      this.InitialChildState = next;
    }
  }

  ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Explorer';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-compass';
  }
}
