import { describe, expect, it, vi } from 'vitest';
import type { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { AuthorizationInfo, AuthorizationRoleInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { ResourceResolver } from '../../app-routing.module';
import { DashboardResource } from '../resource-wrappers/dashboard-resource.component';

const ADMIN_APP_ID = 'DBCB423E-F36B-1410-8DAC-00021F8B792E';
const DATA_EXPLORER_ID = '867CB743-50F2-4239-AEE1-97F147C77B8F';
const ERD_DASHBOARD_ID = 'F4C9433E-F36B-1410-8DAB-00021F8B792E';
const ADMIN_OVERVIEW_DASHBOARD_ID = '7F453C7A-121C-4EF8-9E42-8DD9A69D9CCE';
const DEV_ROLE_ID = 'R0000000-0000-4000-8000-000000000001';
const AUTH_ROOT_ID = 'C0711BA4-2682-4BA0-8579-1EA6F1CF7281';

const ADMIN_DEFAULT_NAV_ITEMS = JSON.stringify([
  { Label: 'Overview', ResourceType: 'Custom', DriverClass: 'AdminOverviewResource', AuthorizationName: 'Admin: Overview', isDefault: true },
  { Label: 'Analytics & Audit', ResourceType: 'Custom', DriverClass: 'AdminAnalyticsAudit', AuthorizationName: 'Admin: Analytics' },
  { Label: 'Identity & Access', ResourceType: 'Custom', DriverClass: 'AdminIdentityAccess', AuthorizationName: 'Admin: Identity & Access' },
  { Label: 'System & Dev', ResourceType: 'Custom', DriverClass: 'AdminSystemDev', AuthorizationName: 'Admin: System & Dev' },
]);

const DATA_EXPLORER_DEFAULT_NAV_ITEMS = JSON.stringify([
  { Label: 'Data', ResourceType: 'Custom', DriverClass: 'DataExplorerResource', isDefault: true },
  { Label: 'Queries', ResourceType: 'Custom', DriverClass: 'QueryBrowserResource' },
  { Label: 'ERD', ResourceType: 'Dashboards', RecordID: ERD_DASHBOARD_ID, AuthorizationName: 'Data Explorer: ERD' },
]);

function buildAuthProvider(grantDevRole: boolean): IMetadataProvider {
  const erdAuthId = '85C33D4A-A985-4434-A05E-52EB377A6621';
  const currentUser = {
    ID: 'u-non-owner',
    Name: 'Standard User',
    Type: 'User',
    IsOwner: false,
    UserRoles: grantDevRole ? [{ RoleID: DEV_ROLE_ID, Role: 'Developer' }] : [],
  } as unknown as UserInfo;

  const provider = {
    CurrentUser: currentUser,
    Authorizations: [] as AuthorizationInfo[],
    AuthorizationRoles: grantDevRole
      ? [
          new AuthorizationRoleInfo({ ID: 'ar-root', AuthorizationID: AUTH_ROOT_ID, RoleID: DEV_ROLE_ID, Type: 'Allow' }),
          new AuthorizationRoleInfo({ ID: 'ar-erd', AuthorizationID: erdAuthId, RoleID: DEV_ROLE_ID, Type: 'Allow' }),
        ]
      : [],
    Applications: [
      { ID: ADMIN_APP_ID, Name: 'Admin', Path: 'admin', DefaultNavItems: ADMIN_DEFAULT_NAV_ITEMS },
      { ID: DATA_EXPLORER_ID, Name: 'Data Explorer', Path: 'data-explorer', DefaultNavItems: DATA_EXPLORER_DEFAULT_NAV_ITEMS },
    ],
  } as unknown as IMetadataProvider;

  provider.Authorizations.push(
    new AuthorizationInfo({ ID: AUTH_ROOT_ID, Name: 'Admin: Access', ParentID: null, IsActive: true }, provider),
    new AuthorizationInfo({ ID: 'AD97DAE0-C606-46B6-9CB1-9C6F1BFBCF29', Name: 'Admin: Overview', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
    new AuthorizationInfo({ ID: '9AC6FEE0-D204-495C-AD8E-8A17235B7C2A', Name: 'Admin: Analytics', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
    new AuthorizationInfo({ ID: '6A3326AB-9083-4C2B-9152-7F76F4820AE5', Name: 'Admin: Identity & Access', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
    new AuthorizationInfo({ ID: 'AA4186BF-B55D-4B53-8780-7AA0478DAA48', Name: 'Admin: System & Dev', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
    new AuthorizationInfo({ ID: erdAuthId, Name: 'Data Explorer: ERD', ParentID: null, IsActive: true }, provider),
  );

  return provider;
}

function createResolver(grantDevRole: boolean): {
  resolver: ResourceResolver;
  openTab: ReturnType<typeof vi.fn>;
  notify: ReturnType<typeof vi.fn>;
} {
  const resolver = Object.create(ResourceResolver.prototype) as ResourceResolver;
  const openTab = vi.fn();
  const notify = vi.fn();
  const internals = resolver as unknown as Record<string, unknown>;
  internals['processedUrls'] = new Map<string, number>();
  internals['URL_DEBOUNCE_MS'] = 100;
  internals['loggedInPromise'] = Promise.resolve();
  internals['sharedService'] = {
    CreateSimpleNotification: notify,
  };
  internals['appManager'] = {
    CheckAppAccess: vi.fn(() => ({ status: 'accessible' })),
    GetAppByPath: vi.fn((name: string) =>
      name.toLowerCase() === 'admin'
        ? { ID: ADMIN_APP_ID, Name: 'Admin' }
        : name.toLowerCase() === 'data-explorer'
          ? { ID: DATA_EXPLORER_ID, Name: 'Data Explorer' }
          : undefined,
    ),
    GetAppByName: vi.fn((name: string) =>
      name.toLowerCase() === 'admin'
        ? { ID: ADMIN_APP_ID, Name: 'Admin' }
        : name.toLowerCase() === 'data explorer'
          ? { ID: DATA_EXPLORER_ID, Name: 'Data Explorer' }
          : undefined,
    ),
    WhenReady: vi.fn(async () => undefined),
  };
  internals['tabService'] = {
    ShouldSuppressResolve: vi.fn(() => false),
    ClearSuppressFlag: vi.fn(),
    OpenTab: openTab,
  };

  resolver.Provider = buildAuthProvider(grantDevRole);

  return { resolver, openTab, notify };
}

function routeFor(appName: string, navItemName: string, queryParams: Record<string, string> = {}): {
  route: ActivatedRouteSnapshot;
  state: RouterStateSnapshot;
} {
  return {
    route: {
      params: { appName, navItemName },
      queryParams,
      data: {},
    } as unknown as ActivatedRouteSnapshot,
    state: {
      url: `/app/${encodeURIComponent(appName)}/${encodeURIComponent(navItemName)}`,
    } as unknown as RouterStateSnapshot,
  };
}

describe('ResourceResolver nav item authorization (DOM)', () => {
  it.each([
    ['admin', 'Overview'],
    ['admin', 'Identity & Access'],
    ['admin', 'System & Dev'],
    ['admin', 'Monitoring'],
    ['data-explorer', 'ERD'],
  ])('does not open a tab for /app/%s/%s when the user lacks the nav item authorization', async (appSlug, navLabel) => {
    const { resolver, openTab, notify } = createResolver(false);
    const { route, state } = routeFor(appSlug, navLabel);

    await resolver.Resolve(route, state);

    expect(openTab).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("You don't have access to this area.", 'warning', 4000);
  });

  it('opens both direct and moved nav items when the user holds the required authorization', async () => {
    const { resolver, openTab, notify } = createResolver(true);

    const overview = routeFor('admin', 'Overview');
    await resolver.Resolve(overview.route, overview.state);
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({
      ApplicationId: ADMIN_APP_ID,
      Title: 'Overview',
      Configuration: expect.objectContaining({ driverClass: 'AdminOverviewResource' }),
    }));
    expect(notify).not.toHaveBeenCalled();

    openTab.mockClear();
    const monitoring = routeFor('admin', 'Monitoring');
    await resolver.Resolve(monitoring.route, monitoring.state);
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({
      ApplicationId: ADMIN_APP_ID,
      Title: 'System & Dev',
      Configuration: expect.objectContaining({
        driverClass: 'AdminSystemDev',
        queryParams: expect.objectContaining({ section: 'observatory' }),
      }),
    }));

    openTab.mockClear();
    const erd = routeFor('data-explorer', 'ERD');
    await resolver.Resolve(erd.route, erd.state);
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({
      ApplicationId: DATA_EXPLORER_ID,
      Title: 'ERD',
      Configuration: expect.objectContaining({ resourceType: 'Dashboards', recordId: ERD_DASHBOARD_ID }),
    }));
  });

  it.each([
    ['app-scoped Admin Overview', { appName: 'admin', resourceType: 'dashboard', param1: ADMIN_OVERVIEW_DASHBOARD_ID }, `/app/admin/dashboard/${ADMIN_OVERVIEW_DASHBOARD_ID}`],
    ['app-scoped ERD', { appName: 'data-explorer', resourceType: 'dashboard', param1: ERD_DASHBOARD_ID }, `/app/data-explorer/dashboard/${ERD_DASHBOARD_ID}`],
    ['resource Admin Overview', { dashboardId: ADMIN_OVERVIEW_DASHBOARD_ID }, `/resource/dashboard/${ADMIN_OVERVIEW_DASHBOARD_ID}`],
    ['resource ERD', { dashboardId: ERD_DASHBOARD_ID }, `/resource/dashboard/${ERD_DASHBOARD_ID}`],
  ])('blocks direct %s dashboard URL when the user lacks authorization', async (_label, params, url) => {
    const { resolver, openTab, notify } = createResolver(false);
    const route = { params, queryParams: {}, data: {}, url: [] } as unknown as ActivatedRouteSnapshot;
    const state = { url } as unknown as RouterStateSnapshot;

    await resolver.Resolve(route, state);

    expect(openTab).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("You don't have access to this area.", 'warning', 4000);
  });

  it('opens direct Admin Overview and ERD dashboard URLs when the user holds the required authorization', async () => {
    const { resolver, openTab, notify } = createResolver(true);

    await resolver.Resolve(
      { params: { appName: 'admin', resourceType: 'dashboard', param1: ADMIN_OVERVIEW_DASHBOARD_ID }, queryParams: {}, data: {}, url: [] } as unknown as ActivatedRouteSnapshot,
      { url: `/app/admin/dashboard/${ADMIN_OVERVIEW_DASHBOARD_ID}` } as unknown as RouterStateSnapshot,
    );
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({
      ApplicationId: ADMIN_APP_ID,
      ResourceRecordId: ADMIN_OVERVIEW_DASHBOARD_ID,
    }));

    openTab.mockClear();
    await resolver.Resolve(
      { params: { appName: 'data-explorer', resourceType: 'dashboard', param1: ERD_DASHBOARD_ID }, queryParams: {}, data: {}, url: [] } as unknown as ActivatedRouteSnapshot,
      { url: `/app/data-explorer/dashboard/${ERD_DASHBOARD_ID}` } as unknown as RouterStateSnapshot,
    );
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({
      ApplicationId: DATA_EXPLORER_ID,
      ResourceRecordId: ERD_DASHBOARD_ID,
    }));
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ['Admin Overview', ADMIN_OVERVIEW_DASHBOARD_ID],
    ['ERD', ERD_DASHBOARD_ID],
  ])('blocks DashboardResource from loading %s when the user lacks authorization', async (_label, dashboardId) => {
    const resource = Object.create(DashboardResource.prototype) as DashboardResource;
    const internals = resource as unknown as Record<string, unknown>;
    const notifyStarted = vi.fn();
    const notifyComplete = vi.fn();
    internals['NotifyLoadStarted'] = notifyStarted;
    internals['NotifyLoadComplete'] = notifyComplete;
    internals['cdr'] = { detectChanges: vi.fn(), markForCheck: vi.fn() };
    resource.Provider = buildAuthProvider(false);

    resource.Data = new ResourceData({
      ResourceRecordID: dashboardId,
      Configuration: { resourceType: 'Dashboards', dashboardId, recordId: dashboardId },
    });
    await Promise.resolve();

    expect(resource.errorMessage).toContain('permission');
    expect(resource.ConfigDashboardId).toBeNull();
    expect(notifyComplete).toHaveBeenCalled();
  });
});
