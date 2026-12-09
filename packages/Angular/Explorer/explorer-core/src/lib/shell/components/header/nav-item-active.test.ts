import { describe, expect, it } from 'vitest';
import { DynamicNavItem, NavItem, WorkspaceTab } from '@memberjunction/ng-base-application';
import { IsNavItemActiveForTab } from './nav-item-active';

function makeTab(overrides: Partial<WorkspaceTab> = {}): WorkspaceTab {
  return {
    id: 'tab-1',
    applicationId: '00000000-0000-0000-0000-000000000010',
    title: 'Default Title',
    resourceTypeId: '',
    resourceRecordId: '',
    isPinned: false,
    sequence: 0,
    lastAccessedAt: '2026-01-01T00:00:00.000Z',
    configuration: {},
    ...overrides,
  };
}

describe('IsNavItemActiveForTab', () => {
  it('matches by DriverClass against driverClass or resourceTypeDriverClass', () => {
    const item: NavItem = { Label: 'Overview', DriverClass: 'OverviewDashboard' };

    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { driverClass: 'OverviewDashboard' } }))).toBe(true);
    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { resourceTypeDriverClass: 'OverviewDashboard' } }))).toBe(true);
    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { driverClass: 'OtherDashboard' } }))).toBe(false);
  });

  it('matches by navItemName against item.Label', () => {
    const item: NavItem = { Label: 'Catalog' };

    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { navItemName: 'Catalog' } }))).toBe(true);
    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { navItemName: 'Library' } }))).toBe(false);
  });

  it('matches by Route against configuration.route', () => {
    const item: NavItem = { Label: 'Courses', Route: '/courses' };

    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { route: '/courses' } }))).toBe(true);
    expect(IsNavItemActiveForTab(item, makeTab({ configuration: { route: '/other' } }))).toBe(false);
  });

  it('uses custom isActiveMatch when provided on a dynamic nav item', () => {
    const matchingItem: DynamicNavItem = {
      Label: 'Recent Record',
      isDynamic: true,
      isActiveMatch: (tab: unknown) => (tab as WorkspaceTab).resourceRecordId === 'rec-42',
    };

    expect(IsNavItemActiveForTab(matchingItem, makeTab({ resourceRecordId: 'rec-42' }))).toBe(true);
    expect(IsNavItemActiveForTab(matchingItem, makeTab({ resourceRecordId: 'rec-99', configuration: { navItemName: 'Recent Record' } }))).toBe(false);
  });

  it('does not match when only the tab title equals the nav item label', () => {
    const item: NavItem = { Label: 'Overview', DriverClass: 'OverviewDashboard' };
    const tab = makeTab({ title: 'Overview', configuration: {} });

    expect(IsNavItemActiveForTab(item, tab)).toBe(false);
  });
});
