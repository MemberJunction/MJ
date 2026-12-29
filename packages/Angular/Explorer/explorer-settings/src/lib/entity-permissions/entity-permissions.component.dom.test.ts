import { describe, it, expect, vi } from 'vitest';
import { EMPTY } from 'rxjs';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { EntityPermissionsComponent } from './entity-permissions.component';

/**
 * The retired Entity Permissions dashboard is now a pointer: existing dashboard records that name
 * the `EntityPermissions` driver class open this page, and its one action opens the Security Center.
 */
function render(adminAppId: string | null) {
  const openNavItemByName = vi.fn();
  const fixture = renderComponentFixture(EntityPermissionsComponent, {
    imports: [MJEmptyStateComponent],
    declarations: [EntityPermissionsComponent],
    providers: [
      { provide: NavigationService, useValue: { OpenNavItemByName: openNavItemByName, QueryParamChanged$: EMPTY, ObserveTabQueryParams: () => EMPTY, ResourceReattached$: EMPTY } },
      { provide: ApplicationManager, useValue: { GetAppByName: (name: string) => (name === 'Admin' && adminAppId ? { ID: adminAppId } : undefined) } },
    ],
  });
  return { fixture, openNavItemByName };
}

describe('EntityPermissionsComponent (retired page)', () => {
  it('says entity permissions moved and opens the Security Center section of Identity & Access', () => {
    const { fixture, openNavItemByName } = render('admin-app');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Entity permissions have moved');

    (query(fixture, 'mj-empty-state button') as HTMLButtonElement).click();

    expect(openNavItemByName).toHaveBeenCalledWith('Identity & Access', { queryParams: { section: 'security' } }, 'admin-app');
  });

  it('does nothing when the Admin app is not available to the user', () => {
    const { fixture, openNavItemByName } = render(null);
    fixture.componentInstance.OpenSecurityCenter();
    expect(openNavItemByName).not.toHaveBeenCalled();
  });
});
