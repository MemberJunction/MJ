/**
 * Tests for metadata-driven MJ: Authorizations gating on NavItem / BaseApplication.GetNavItems().
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { NavItem } from '../interfaces/nav-item.interface';

const appSettings = vi.hoisted(() => ({
  rows: [] as { ApplicationID: string | null; Name: string; Value: string }[],
}));

vi.mock('@angular/core', () => ({
  Injectable: () => (target: Function) => target,
  Component: () => (target: Function) => target,
  Directive: () => (target: Function) => target,
  Input: () => () => {},
  Output: () => () => {},
  EventEmitter: class { emit() {} },
}));

vi.mock('@memberjunction/core-entities', () => ({
  ApplicationSettingEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      GetAllForApplication: (applicationId?: string) =>
        appSettings.rows.filter((r) => r.ApplicationID === (applicationId ?? null)),
    },
  },
  DashboardEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      DashboardUserPreferences: [],
    },
  },
  MJDashboardUserPreferenceEntity: class {},
}));

const DEV_ROLE_ID = '11111111-1111-1111-1111-111111111111';
const FINANCE_ROLE_ID = '22222222-2222-2222-2222-222222222222';
const VIEWER_ROLE_ID = '33333333-3333-3333-3333-333333333333';

const ROOT_AUTH_ID = 'aaaa0000-0000-0000-0000-000000000001';
const ANALYTICS_AUTH_ID = 'aaaa0000-0000-0000-0000-000000000002';
const AUDIT_AUTH_ID = 'aaaa0000-0000-0000-0000-000000000003';
const ERD_AUTH_ID = 'aaaa0000-0000-0000-0000-000000000004';
const INACTIVE_AUTH_ID = 'aaaa0000-0000-0000-0000-000000000005';

function makeProvider(
  user: UserInfo | null,
  specs: Array<{
    id: string;
    name: string;
    parentId: string | null;
    roles: Array<{ roleId: string; type: 'Allow' | 'Deny' }>;
    isActive?: boolean;
  }>,
): IMetadataProvider {
  const authRoles: AuthorizationRoleInfo[] = [];
  const provider = {
    CurrentUser: user,
    Authorizations: [] as AuthorizationInfo[],
    AuthorizationRoles: authRoles,
  } as unknown as IMetadataProvider;

  provider.Authorizations.push(
    ...specs.map((spec) => {
      for (let idx = 0; idx < spec.roles.length; idx++) {
        const r = spec.roles[idx];
        authRoles.push(
          new AuthorizationRoleInfo({
            ID: `${spec.id.slice(0, 34)}${String(idx).padStart(2, '0')}`,
            AuthorizationID: spec.id,
            RoleID: r.roleId,
            Type: r.type,
          }),
        );
      }
      return new AuthorizationInfo(
        {
          ID: spec.id,
          Name: spec.name,
          ParentID: spec.parentId,
          IsActive: spec.isActive ?? true,
          UseAuditLog: false,
        },
        provider,
      );
    }),
  );

  return provider;
}

function makeUser(roleIds: string[], type: 'User' | 'Owner' = 'User'): UserInfo {
  return {
    ID: 'user-1',
    Name: 'Test User',
    Type: type,
    UserRoles: roleIds.map((RoleID) => ({ RoleID })),
  } as unknown as UserInfo;
}

describe('NavItem AuthorizationName gating', () => {
  const authSpecs = [
    { id: ROOT_AUTH_ID, name: 'Admin: Access', parentId: null, roles: [{ roleId: DEV_ROLE_ID, type: 'Allow' as const }] },
    { id: ANALYTICS_AUTH_ID, name: 'Admin: Analytics', parentId: ROOT_AUTH_ID, roles: [{ roleId: FINANCE_ROLE_ID, type: 'Allow' as const }] },
    {
      id: AUDIT_AUTH_ID,
      name: 'Admin: Analytics: Audit Log',
      parentId: ANALYTICS_AUTH_ID,
      roles: [{ roleId: FINANCE_ROLE_ID, type: 'Deny' as const }],
    },
    { id: ERD_AUTH_ID, name: 'Data Explorer: ERD', parentId: null, roles: [{ roleId: DEV_ROLE_ID, type: 'Allow' as const }] },
    {
      id: INACTIVE_AUTH_ID,
      name: 'Admin: Inactive Gate',
      parentId: null,
      roles: [{ roleId: DEV_ROLE_ID, type: 'Allow' as const }],
      isActive: false,
    },
  ];

  beforeEach(() => {
    appSettings.rows = [];
  });

  it('allows ungated items and filters gated items by direct and inherited authorizations', async () => {
    const { BaseApplication } = await import('../base-application');
    const navItems: NavItem[] = [
      { Label: 'Public', ResourceType: 'Custom', DriverClass: 'PublicRes', isDefault: true },
      { Label: 'Analytics', ResourceType: 'Custom', DriverClass: 'AnalyticsRes', AuthorizationName: 'Admin: Analytics' },
      { Label: 'Audit', ResourceType: 'Custom', DriverClass: 'AuditRes', AuthorizationName: 'Admin: Analytics: Audit Log' },
      { Label: 'ERD', ResourceType: 'Custom', DriverClass: 'ERDRes', AuthorizationName: 'Data Explorer: ERD' },
      { Label: 'Inactive', ResourceType: 'Custom', DriverClass: 'InactiveRes', AuthorizationName: 'Admin: Inactive Gate' },
      { Label: 'Missing', ResourceType: 'Custom', DriverClass: 'MissingRes', AuthorizationName: 'Nonexistent: Gate' },
    ];

    // Developer has Admin: Access (parent of Analytics and Audit) and Data Explorer: ERD
    const devApp = new BaseApplication({ ID: 'app-1', Name: 'Admin', DefaultNavItems: JSON.stringify(navItems) });
    devApp.Provider = makeProvider(makeUser([DEV_ROLE_ID]), authSpecs);
    expect((await devApp.GetNavItems()).map((i) => i.Label)).toEqual(['Public', 'Analytics', 'Audit', 'ERD']);

    // Finance has Allow on Admin: Analytics, explicit Deny on Admin: Analytics: Audit Log, and no ERD
    const finApp = new BaseApplication({ ID: 'app-1', Name: 'Admin', DefaultNavItems: JSON.stringify(navItems) });
    finApp.Provider = makeProvider(makeUser([FINANCE_ROLE_ID]), authSpecs);
    expect((await finApp.GetNavItems()).map((i) => i.Label)).toEqual(['Public', 'Analytics']);

    // Viewer has no Admin authorizations — only ungated items appear
    const viewerApp = new BaseApplication({ ID: 'app-1', Name: 'Admin', DefaultNavItems: JSON.stringify(navItems) });
    viewerApp.Provider = makeProvider(makeUser([VIEWER_ROLE_ID]), authSpecs);
    expect((await viewerApp.GetNavItems()).map((i) => i.Label)).toEqual(['Public']);
  });

  it('allows Owner-type users to see all active gated nav items', async () => {
    const { BaseApplication } = await import('../base-application');
    const navItems: NavItem[] = [
      { Label: 'ERD', ResourceType: 'Custom', DriverClass: 'ERDRes', AuthorizationName: 'Data Explorer: ERD' },
    ];
    const app = new BaseApplication({ ID: 'app-1', Name: 'Data Explorer', DefaultNavItems: JSON.stringify(navItems) });
    app.Provider = makeProvider(makeUser([VIEWER_ROLE_ID], 'Owner'), authSpecs);
    expect((await app.GetNavItems()).map((i) => i.Label)).toEqual(['ERD']);
  });

  it('applies AuthorizationName gating to NavItem.* extension settings too', async () => {
    appSettings.rows = [
      {
        ApplicationID: 'app-1',
        Name: 'NavItem.ext.erd',
        Value: JSON.stringify({
          Label: 'Ext ERD',
          ResourceType: 'Custom',
          DriverClass: 'ExtERD',
          AuthorizationName: 'Data Explorer: ERD',
        }),
      },
    ];
    const { BaseApplication } = await import('../base-application');
    const app = new BaseApplication({
      ID: 'app-1',
      Name: 'Data Explorer',
      DefaultNavItems: JSON.stringify([{ Label: 'Data', ResourceType: 'Custom', DriverClass: 'DataRes', isDefault: true }]),
    });
    app.Provider = makeProvider(makeUser([VIEWER_ROLE_ID]), authSpecs);
    expect((await app.GetNavItems()).map((i) => i.Label)).toEqual(['Data']);

    app.Provider = makeProvider(makeUser([DEV_ROLE_ID]), authSpecs);
    expect((await app.GetNavItems()).map((i) => i.Label)).toEqual(['Data', 'Ext ERD']);
  });

  it('returns null from CreateDefaultTab when all configured DefaultNavItems are filtered out by authorizations', async () => {
    const { BaseApplication } = await import('../base-application');
    const navItems: NavItem[] = [
      { Label: 'Overview', ResourceType: 'Custom', DriverClass: 'AdminOverview', AuthorizationName: 'Admin: Access', isDefault: true },
      { Label: 'Analytics', ResourceType: 'Custom', DriverClass: 'AdminAnalytics', AuthorizationName: 'Admin: Analytics' },
    ];
    const app = new BaseApplication({
      ID: 'app-1',
      Name: 'Admin',
      DefaultNavItems: JSON.stringify(navItems),
    });
    app.Provider = makeProvider(makeUser([VIEWER_ROLE_ID]), authSpecs);

    expect(await app.GetNavItems()).toEqual([]);
    expect(await app.CreateDefaultTab()).toBeNull();
  });
});
