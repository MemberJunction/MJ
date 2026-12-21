/**
 * Tests for base-application package:
 * - WorkspaceConfiguration defaults
 * - WorkspaceStateManager (tab management)
 * - BaseApplication.CreateDefaultTab (isDefault nav-item resolution)
 * - BaseApplication.GetNavItems (NavItem.* application settings)
 * - ApplicationManager.GetDefaultLandingApp (declared-default landing pick)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import type { TabRequest } from '../interfaces/tab-request.interface';

/** Rows the mocked ApplicationSettingEngine returns; tests replace it. */
const appSettings = vi.hoisted(() => ({
  rows: [] as { ApplicationID: string | null; Name: string; Value: string }[],
  /** When set, reading settings throws it (a failed or permission-denied read). */
  readError: null as Error | null,
}));

/** Stand-ins for core exports that both the mock and the tests need to reference. */
const coreMocks = vi.hoisted(() => ({
  PermissionConstrainedError: class PermissionConstrainedError extends Error {},
  LogError: vi.fn(),
}));

// Mock Angular
vi.mock('@angular/core', () => ({
  Injectable: () => (target: Function) => target,
  Component: () => (target: Function) => target,
  Directive: () => (target: Function) => target,
  Input: () => () => {},
  Output: () => () => {},
  EventEmitter: class { emit() {} },
}));

vi.mock('@memberjunction/core', () => ({
  Metadata: class {
    static Provider = { CurrentUser: { ID: 'user-123', Name: 'Test User' } };
    CurrentUser = { ID: 'user-123', Name: 'Test User' };
    Applications = [];
  },
  LogError: coreMocks.LogError,
  LogStatus: vi.fn(),
  PermissionConstrainedError: coreMocks.PermissionConstrainedError,
  ApplicationInfo: class {},
  StartupManager: { Instance: { Startup: vi.fn() } },
}));

vi.mock('@memberjunction/core-entities', () => ({
  UserInfoEngine: {
    Instance: {
      Workspaces: [],
      UserApplications: [],
      CreateDefaultApplications: vi.fn().mockResolvedValue([]),
      DataChange$: { subscribe: vi.fn() },
      GetSetting: vi.fn(),
      SetSetting: vi.fn(),
      FindApplicationByPathOrName: vi.fn(),
      IsApplicationInactive: vi.fn(),
      CheckUserApplicationAccess: vi.fn(),
      InstallApplication: vi.fn(),
      EnableApplication: vi.fn(),
      DisableApplication: vi.fn(),
      UninstallApplication: vi.fn(),
    }
  },
  ApplicationSettingEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      GetAllForApplication: (applicationId?: string) => {
        if (appSettings.readError) {
          throw appSettings.readError;
        }
        return appSettings.rows.filter((r) => r.ApplicationID === (applicationId ?? null));
      },
    },
    GetProviderInstance: vi.fn(),
  },
  MJWorkspaceEntity: class {},
  MJUserApplicationEntity: class {},
  MJDashboardUserPreferenceEntity: class {},
  DashboardEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      DashboardUserPreferences: [],
    }
  },
}));

vi.mock('@memberjunction/global', () => ({
  MJGlobal: {
    Instance: {
      GetEventListener: vi.fn(() => ({ subscribe: vi.fn() })),
      ClassFactory: {
        CreateInstance: vi.fn(),
      },
    }
  },
  MJEventType: { LoggedIn: 'LoggedIn' },
  RegisterClass: () => (target: Function) => target,
  UUIDsEqual: (a?: string, b?: string) => a?.toLowerCase() === b?.toLowerCase(),
}));

vi.mock('rxjs', async () => {
  const actual = await vi.importActual<typeof import('rxjs')>('rxjs');
  return actual;
});

// ======================= createDefaultWorkspaceConfiguration =======================
describe('createDefaultWorkspaceConfiguration', () => {
  it('should return a valid default configuration', async () => {
    const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
    const config = CreateDefaultWorkspaceConfiguration();

    expect(config.version).toBe(1);
    expect(config.activeTabId).toBeNull();
    expect(config.theme).toBe('light');
    expect(config.tabs).toEqual([]);
    expect(config.preferences.tabPosition).toBe('top');
    expect(config.preferences.showTabIcons).toBe(true);
    expect(config.preferences.autoSaveInterval).toBe(5000);
    expect(config.layout).toBeDefined();
    expect(config.layout!.root.type).toBe('row');
    expect(config.layout!.root.content).toEqual([]);
  });
});

// ======================= WorkspaceStateManager =======================
describe('WorkspaceStateManager', () => {
  let manager: InstanceType<typeof import('../workspace-state-manager').WorkspaceStateManager>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../workspace-state-manager');
    manager = new mod.WorkspaceStateManager();
  });

  describe('initial state', () => {
    it('should have null initial configuration', () => {
      expect(manager.GetConfiguration()).toBeNull();
    });

    it('should return null for active tab ID when not initialized', () => {
      expect(manager.GetActiveTabId()).toBeNull();
    });
  });

  describe('UpdateConfiguration', () => {
    it('should update configuration', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      const config = CreateDefaultWorkspaceConfiguration();
      manager.UpdateConfiguration(config);
      expect(manager.GetConfiguration()).toEqual(config);
    });
  });

  describe('OpenTab', () => {
    it('should create a new tab when config is initialized', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tabId = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Test Tab', Configuration: { resourceType: 'Records', Entity: 'MJ: Users' } },
        '#ff0000'
      );

      expect(tabId).toBeDefined();
      const config = manager.GetConfiguration();
      expect(config!.tabs.length).toBe(1);
      expect(config!.tabs[0].title).toBe('Test Tab');
      expect(config!.activeTabId).toBe(tabId);
    });

    it('should return existing tab ID if matching tab exists', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tabId1 = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Test', ResourceRecordId: 'rec-1', Configuration: { resourceType: 'Records', Entity: 'MJ: Users' } },
        '#ff0000'
      );
      const tabId2 = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Test', ResourceRecordId: 'rec-1', Configuration: { resourceType: 'Records', Entity: 'MJ: Users' } },
        '#ff0000'
      );

      expect(tabId1).toBe(tabId2);
      expect(manager.GetConfiguration()!.tabs.length).toBe(1);
    });

    it('should replace temporary (unpinned) tab', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 1', Configuration: { resourceType: 'Records', Entity: 'MJ: Users' }, ResourceRecordId: '1' },
        '#ff0000'
      );

      // Open a different resource - should replace the unpinned tab
      manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 2', Configuration: { resourceType: 'Records', Entity: 'Contacts' }, ResourceRecordId: '2' },
        '#ff0000'
      );

      expect(manager.GetConfiguration()!.tabs.length).toBe(1);
      expect(manager.GetConfiguration()!.tabs[0].title).toBe('Tab 2');
    });

    it('should throw if configuration is not initialized', () => {
      expect(() => manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Test', Configuration: {} },
        '#ff0000'
      )).toThrow('Configuration not initialized');
    });
  });

  describe('CloseTab', () => {
    it('should remove a tab when multiple tabs exist', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tab1Id = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 1', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'MJ: Users' }, ResourceRecordId: '1' },
        '#ff0000'
      );
      const tab2Id = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 2', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'Contacts' }, ResourceRecordId: '2' },
        '#ff0000'
      );

      manager.CloseTab(tab1Id);

      expect(manager.GetConfiguration()!.tabs.length).toBe(1);
      expect(manager.GetConfiguration()!.tabs[0].id).toBe(tab2Id);
    });

    it('should keep last tab but mark as unpinned', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tabId = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Only Tab', IsPinned: true, Configuration: { resourceType: 'Records' }, ResourceRecordId: '1' },
        '#ff0000'
      );

      manager.CloseTab(tabId);

      // Tab should still exist but be unpinned
      expect(manager.GetConfiguration()!.tabs.length).toBe(1);
      expect(manager.GetConfiguration()!.tabs[0].isPinned).toBe(false);
    });
  });

  describe('TogglePin', () => {
    it('should toggle pin state of a tab', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      // OpenTab creates unpinned (temporary) tabs by default
      const tabId = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 1', Configuration: { resourceType: 'Records' }, ResourceRecordId: '1' },
        '#ff0000'
      );

      expect(manager.GetTab(tabId)!.isPinned).toBe(false);

      manager.TogglePin(tabId);
      expect(manager.GetTab(tabId)!.isPinned).toBe(true);

      manager.TogglePin(tabId);
      expect(manager.GetTab(tabId)!.isPinned).toBe(false);
    });
  });

  describe('SetActiveTab', () => {
    it('should set the active tab', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tab1Id = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 1', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'A' }, ResourceRecordId: '1' },
        '#ff0000'
      );
      const tab2Id = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 2', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'B' }, ResourceRecordId: '2' },
        '#ff0000'
      );

      manager.SetActiveTab(tab1Id);
      expect(manager.GetActiveTabId()).toBe(tab1Id);
    });
  });

  describe('GetAppTabs', () => {
    it('should return tabs for a specific application', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      // Use OpenTabForced to create separate pinned tabs (OpenTab replaces temp tabs)
      manager.OpenTabForced(
        { ApplicationId: 'app-1', Title: 'App1 Tab', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'A' }, ResourceRecordId: '1' },
        '#ff0000'
      );
      manager.OpenTabForced(
        { ApplicationId: 'app-2', Title: 'App2 Tab', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'B' }, ResourceRecordId: '2' },
        '#0000ff'
      );

      expect(manager.GetAppTabs('app-1').length).toBe(1);
      expect(manager.GetAppTabs('app-2').length).toBe(1);
      expect(manager.GetAppTabs('app-3').length).toBe(0);
    });
  });

  describe('UpdateTabTitle', () => {
    it('should update the title of a tab', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tabId = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Original', IsPinned: true, Configuration: { resourceType: 'Records' }, ResourceRecordId: '1' },
        '#ff0000'
      );

      manager.UpdateTabTitle(tabId, 'Updated Title');
      expect(manager.GetTab(tabId)!.title).toBe('Updated Title');
    });

    it('should not emit a configuration change when the title is unchanged or tab is missing', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      const tabId = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Same Title', IsPinned: true, Configuration: { resourceType: 'Records' }, ResourceRecordId: '1' },
        '#ff0000'
      );

      let emissions = 0;
      const sub = manager.Configuration.subscribe(() => { emissions++; });
      emissions = 0; // ignore BehaviorSubject replay

      manager.UpdateTabTitle(tabId, 'Same Title');
      manager.UpdateTabTitle('non-existent-tab', 'Anything');
      expect(emissions).toBe(0);

      manager.UpdateTabTitle(tabId, 'Actually Changed');
      expect(emissions).toBe(1);
      sub.unsubscribe();
    });
  });

  describe('UpdateTabResourceRecordId', () => {
    it('should re-key a new-record tab to its saved record id', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      // Simulate "Create New Record" — empty resourceRecordId, isNew flag in configuration
      const tabId = manager.OpenTab(
        {
          ApplicationId: 'app-1',
          Title: 'New Entities',
          IsPinned: true,
          Configuration: { resourceType: 'Records', Entity: 'Entities', recordId: '', isNew: true },
          ResourceRecordId: ''
        },
        '#ff0000'
      );

      const newId = 'abc-123-uuid';
      manager.UpdateTabResourceRecordId(tabId, newId);

      const tab = manager.GetTab(tabId)!;
      expect(tab.resourceRecordId).toBe(newId);
      expect(tab.configuration.recordId).toBe(newId);
      expect(tab.configuration.isNew).toBeUndefined();
    });

    it('should be a no-op when configuration is not initialized', () => {
      // No throw, no crash — just silently does nothing.
      expect(() => manager.UpdateTabResourceRecordId('nonexistent', 'xyz')).not.toThrow();
    });

    it('should leave OTHER tabs untouched when re-keying one tab', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      // Use OpenTabForced to create separate pinned tabs (OpenTab replaces temp tabs)
      const newRecordTabId = manager.OpenTabForced(
        { ApplicationId: 'app-1', Title: 'New', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'Foo' }, ResourceRecordId: '' },
        '#ff0000'
      );
      const otherTabId = manager.OpenTabForced(
        { ApplicationId: 'app-1', Title: 'Other', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'Bar' }, ResourceRecordId: 'bar-id' },
        '#ff0000'
      );

      manager.UpdateTabResourceRecordId(newRecordTabId, 'foo-saved');

      expect(manager.GetTab(newRecordTabId)!.resourceRecordId).toBe('foo-saved');
      expect(manager.GetTab(otherTabId)!.resourceRecordId).toBe('bar-id');
    });
  });

  describe('CloseOtherTabs', () => {
    it('should close all tabs except specified one', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());

      manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 1', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'A' }, ResourceRecordId: '1' },
        '#ff0000'
      );
      const tab2Id = manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 2', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'B' }, ResourceRecordId: '2' },
        '#ff0000'
      );
      manager.OpenTab(
        { ApplicationId: 'app-1', Title: 'Tab 3', IsPinned: true, Configuration: { resourceType: 'Records', Entity: 'C' }, ResourceRecordId: '3' },
        '#ff0000'
      );

      manager.CloseOtherTabs(tab2Id);

      expect(manager.GetConfiguration()!.tabs.length).toBe(1);
      expect(manager.GetConfiguration()!.tabs[0].id).toBe(tab2Id);
    });
  });

  describe('ClearLayout', () => {
    it('should clear the layout', async () => {
      const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
      const config = CreateDefaultWorkspaceConfiguration();
      manager.UpdateConfiguration(config);

      manager.ClearLayout();
      expect(manager.GetConfiguration()!.layout).toBeUndefined();
    });
  });
});

// ======================= BaseApplication.CreateDefaultTab =======================
describe('BaseApplication.CreateDefaultTab', () => {
  it('uses the nav item flagged isDefault, not the first item', async () => {
    const { BaseApplication } = await import('../base-application');
    const app = new BaseApplication({
      ID: 'app-1',
      Name: 'Test App',
      DefaultNavItems: JSON.stringify([
        { Label: 'First', ResourceType: 'Custom', DriverClass: 'FirstDashboard' },
        { Label: 'Preferred', ResourceType: 'Custom', DriverClass: 'PreferredDashboard', isDefault: true },
      ]),
    });

    const tab = await app.CreateDefaultTab();

    expect(tab).not.toBeNull();
    expect(tab!.Title).toBe('Preferred');
    expect(tab!.Configuration!.driverClass).toBe('PreferredDashboard');
  });

  it('falls back to the first nav item when none is flagged isDefault', async () => {
    const { BaseApplication } = await import('../base-application');
    const app = new BaseApplication({
      ID: 'app-1',
      Name: 'Test App',
      DefaultNavItems: JSON.stringify([
        { Label: 'First', ResourceType: 'Custom', DriverClass: 'FirstDashboard' },
        { Label: 'Second', ResourceType: 'Custom', DriverClass: 'SecondDashboard' },
      ]),
    });

    const tab = await app.CreateDefaultTab();

    expect(tab).not.toBeNull();
    expect(tab!.Title).toBe('First');
  });
});

describe('BaseApplication.GetNavItems', () => {
  beforeEach(() => {
    appSettings.rows = [];
  });

  const ownItems = JSON.stringify([
    { Label: 'Overview', ResourceType: 'Custom', DriverClass: 'OverviewResource', isDefault: true },
    { Label: 'Settings', ResourceType: 'Custom', DriverClass: 'SettingsResource' },
  ]);

  it('returns the application items when no setting adds one', async () => {
    const { BaseApplication } = await import('../base-application');
    const app = new BaseApplication({ ID: 'app-1', Name: 'Test App', DefaultNavItems: ownItems });

    const items = await app.GetNavItems();

    expect(items.map((i) => i.Label)).toEqual(['Overview', 'Settings']);
  });

  it('adds the items from this application\'s NavItem.* settings in Sequence order', async () => {
    appSettings.rows = [
      { ApplicationID: 'app-1', Name: 'NavItem.other-app.tasks', Value: JSON.stringify({ Label: 'Tasks', ResourceType: 'Custom', DriverClass: 'TasksResource', Sequence: 15 }) },
      { ApplicationID: 'app-1', Name: 'unrelated.setting', Value: 'true' },
      { ApplicationID: 'app-2', Name: 'NavItem.other-app.elsewhere', Value: JSON.stringify({ Label: 'Elsewhere', ResourceType: 'Custom' }) },
      { ApplicationID: null, Name: 'NavItem.global', Value: JSON.stringify({ Label: 'Global', ResourceType: 'Custom' }) },
    ];
    const { BaseApplication } = await import('../base-application');
    const app = new BaseApplication({ ID: 'app-1', Name: 'Test App', DefaultNavItems: ownItems });

    const items = await app.GetNavItems();

    expect(items.map((i) => i.Label)).toEqual(['Overview', 'Tasks', 'Settings']);
  });

  it('keeps the application default tab when an extension claims isDefault', async () => {
    appSettings.rows = [
      { ApplicationID: 'app-1', Name: 'NavItem.other-app.tasks', Value: JSON.stringify({ Label: 'Tasks', ResourceType: 'Custom', DriverClass: 'TasksResource', Sequence: 1, isDefault: true }) },
    ];
    const { BaseApplication } = await import('../base-application');
    const app = new BaseApplication({ ID: 'app-1', Name: 'Test App', DefaultNavItems: ownItems });

    const tab = await app.CreateDefaultTab();

    expect(tab!.Title).toBe('Overview');
  });
});

// ======================= ApplicationManager.GetDefaultLandingApp =======================
describe('ApplicationManager.GetDefaultLandingApp', () => {
  async function makeManagerWithApps(appDefs: { ID: string; Name: string; DefaultSequence: number }[]) {
    const { ApplicationManager } = await import('../application-manager');
    const { BaseApplication } = await import('../base-application');
    const manager = new ApplicationManager();
    const apps = appDefs.map(def => new BaseApplication(def));
    const applications$ = Reflect.get(manager, 'applications$') as BehaviorSubject<InstanceType<typeof BaseApplication>[]>;
    applications$.next(apps);
    return manager;
  }

  it('returns the app with the lowest DefaultSequence regardless of user Sequence order', async () => {
    // User has dragged Accounting above Home (list order = user Sequence order);
    // the landing pick must still be Home (DefaultSequence -1).
    const manager = await makeManagerWithApps([
      { ID: 'app-acc', Name: 'Accounting', DefaultSequence: 100 },
      { ID: 'app-home', Name: 'Home', DefaultSequence: -1 },
    ]);

    expect(manager.GetDefaultLandingApp()!.Name).toBe('Home');
  });

  it('keeps the earlier app in Sequence order when DefaultSequence ties (degrades to first app)', async () => {
    // applications$ is fed [Bravo, Alpha] directly to probe reduce stability on a tie.
    // In production this list arrives comparator-sorted (Sequence → DefaultSequence →
    // name), so the same data would surface as [Alpha, Bravo] and land on Alpha — the
    // assertion is about tie stability (first-in-list wins), not production ordering.
    const manager = await makeManagerWithApps([
      { ID: 'app-b', Name: 'Bravo', DefaultSequence: 100 },
      { ID: 'app-a', Name: 'Alpha', DefaultSequence: 100 },
    ]);

    expect(manager.GetDefaultLandingApp()!.Name).toBe('Bravo');
  });

  beforeEach(() => {
    appSettings.rows = [];
    appSettings.readError = null;
    coreMocks.LogError.mockClear();
  });

  it('returns null when the user has no apps', async () => {
    const manager = await makeManagerWithApps([]);

    expect(manager.GetDefaultLandingApp()).toBeNull();
  });

  it('lands on the app whose app-scoped LandingHostnames setting matches the hostname (exact or wildcard)', async () => {
    const { APPLICATION_LANDING_HOSTNAMES_SETTING } = await import('../landing-hostnames');
    appSettings.rows = [
      {
        ApplicationID: 'app-portal',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: JSON.stringify(['portal.example.com', '*.portal.example.com']),
      },
    ];
    const manager = await makeManagerWithApps([
      { ID: 'app-home', Name: 'Home', DefaultSequence: -1 },
      { ID: 'app-portal', Name: 'Portal', DefaultSequence: 100 },
    ]);

    expect(manager.GetDefaultLandingApp('portal.example.com')!.Name).toBe('Portal');
    expect(manager.GetDefaultLandingApp('dev.portal.example.com')!.Name).toBe('Portal');
    expect(manager.GetDefaultLandingApp('a.b.portal.example.com')!.Name).toBe('Portal');
    expect(manager.GetDefaultLandingApp('intranet.example.test')!.Name).toBe('Home');
    expect(manager.GetDefaultLandingApp('notportal.example.com')!.Name).toBe('Home');
  });

  it('supports comma-separated LandingHostnames values and ignores global (null ApplicationID) rows', async () => {
    const { APPLICATION_LANDING_HOSTNAMES_SETTING } = await import('../landing-hostnames');
    appSettings.rows = [
      {
        ApplicationID: null,
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: 'intranet.example.test',
      },
      {
        ApplicationID: 'app-portal',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: 'portal.example.com, *.portal.example.com',
      },
    ];
    const manager = await makeManagerWithApps([
      { ID: 'app-home', Name: 'Home', DefaultSequence: -1 },
      { ID: 'app-portal', Name: 'Portal', DefaultSequence: 100 },
    ]);

    expect(manager.GetDefaultLandingApp('dev.portal.example.com')!.Name).toBe('Portal');
    expect(manager.GetDefaultLandingApp('intranet.example.test')!.Name).toBe('Home');
  });

  it('prefers an exact hostname match over a wildcard match regardless of DefaultSequence', async () => {
    const { APPLICATION_LANDING_HOSTNAMES_SETTING } = await import('../landing-hostnames');
    appSettings.rows = [
      {
        ApplicationID: 'app-wild',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: '*.example.com',
      },
      {
        ApplicationID: 'app-exact',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: 'portal.example.com',
      },
    ];
    const manager = await makeManagerWithApps([
      { ID: 'app-wild', Name: 'WildcardApp', DefaultSequence: 10 },
      { ID: 'app-exact', Name: 'ExactApp', DefaultSequence: 100 },
    ]);

    expect(manager.GetDefaultLandingApp('portal.example.com')!.Name).toBe('ExactApp');
    expect(manager.GetDefaultLandingApp('other.example.com')!.Name).toBe('WildcardApp');
  });

  it('breaks ties between equal-specificity hostname matches by lowest DefaultSequence', async () => {
    const { APPLICATION_LANDING_HOSTNAMES_SETTING } = await import('../landing-hostnames');
    appSettings.rows = [
      {
        ApplicationID: 'app-late',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: '*.example.com',
      },
      {
        ApplicationID: 'app-early',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: '*.example.com',
      },
    ];
    const manager = await makeManagerWithApps([
      { ID: 'app-late', Name: 'LaterSeq', DefaultSequence: 50 },
      { ID: 'app-early', Name: 'EarlierSeq', DefaultSequence: 10 },
    ]);

    expect(manager.GetDefaultLandingApp('sub.example.com')!.Name).toBe('EarlierSeq');
  });

  const homeAndPortal = [
    { ID: 'app-home', Name: 'Home', DefaultSequence: -1 },
    { ID: 'app-portal', Name: 'Portal', DefaultSequence: 100 },
  ];

  it('falls back to the declared default, without logging, when the session may not read application settings', async () => {
    appSettings.readError = new coreMocks.PermissionConstrainedError('denied');
    const manager = await makeManagerWithApps(homeAndPortal);

    expect(manager.GetDefaultLandingApp('portal.example.com')!.Name).toBe('Home');
    expect(coreMocks.LogError).not.toHaveBeenCalled();
  });

  it('falls back to the declared default and logs when reading application settings fails', async () => {
    appSettings.readError = new Error('cache unavailable');
    const manager = await makeManagerWithApps(homeAndPortal);

    expect(manager.GetDefaultLandingApp('portal.example.com')!.Name).toBe('Home');
    expect(coreMocks.LogError).toHaveBeenCalledTimes(1);
  });

  it('falls back to the declared default when no application settings are loaded', async () => {
    const manager = await makeManagerWithApps(homeAndPortal);

    expect(manager.GetDefaultLandingApp('portal.example.com')!.Name).toBe('Home');
  });

  it('reads window.location.hostname when no explicit hostname argument is passed', async () => {
    const { APPLICATION_LANDING_HOSTNAMES_SETTING } = await import('../landing-hostnames');
    appSettings.rows = [
      {
        ApplicationID: 'app-portal',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: 'portal.example.com',
      },
    ];
    vi.stubGlobal('window', { location: { hostname: 'portal.example.com' } });
    try {
      const manager = await makeManagerWithApps(homeAndPortal);
      expect(manager.GetDefaultLandingApp()!.Name).toBe('Portal');
      expect(manager.GetHostnameLandingMatch()?.App.Name).toBe('Portal');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('exposes OverrideWorkspace on GetHostnameLandingMatch (defaults true, respects explicit false)', async () => {
    const {
      APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING,
      APPLICATION_LANDING_HOSTNAMES_SETTING,
    } = await import('../landing-hostnames');
    appSettings.rows = [
      {
        ApplicationID: 'app-portal',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: 'portal.example.com',
      },
      {
        ApplicationID: 'app-home',
        Name: APPLICATION_LANDING_HOSTNAMES_SETTING,
        Value: 'intranet-a.example.test, intranet-b.example.test',
      },
      {
        ApplicationID: 'app-home',
        Name: APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING,
        Value: 'false',
      },
    ];
    const manager = await makeManagerWithApps(homeAndPortal);

    expect(manager.GetHostnameLandingMatch('portal.example.com')).toMatchObject({
      MatchKind: 'exact',
      OverrideWorkspace: true,
    });
    expect(manager.GetHostnameLandingMatch('intranet-a.example.test')).toMatchObject({
      MatchKind: 'exact',
      OverrideWorkspace: false,
    });
    expect(manager.GetHostnameLandingMatch('unmatched.example.test')).toBeNull();
  });

  it('reads settings from the provider-scoped engine when a provider was set', async () => {
    const { ApplicationSettingEngine } = await import('@memberjunction/core-entities');
    const { APPLICATION_LANDING_HOSTNAMES_SETTING } = await import('../landing-hostnames');
    const provider = { CurrentUser: { ID: 'user-123' } };
    const providerEngine = {
      GetAllForApplication: (applicationId?: string) =>
        applicationId === 'app-portal'
          ? [{ ApplicationID: 'app-portal', Name: APPLICATION_LANDING_HOSTNAMES_SETTING, Value: 'portal.example.com' }]
          : [],
    };
    const getProviderInstance = vi.mocked(ApplicationSettingEngine.GetProviderInstance);
    getProviderInstance.mockReturnValue(providerEngine as never);
    const manager = await makeManagerWithApps(homeAndPortal);
    manager.Provider = provider as never;

    expect(manager.GetDefaultLandingApp('portal.example.com')!.Name).toBe('Portal');
    expect(getProviderInstance).toHaveBeenCalledWith(provider, ApplicationSettingEngine);
  });
});

// ======================= landing-hostnames helpers =======================
describe('landing-hostnames helpers', () => {
  it('parses JSON arrays, filters non-strings, handles malformed JSON, and splits list formats', async () => {
    const { ParseLandingHostnamePatterns } = await import('../landing-hostnames');

    expect(ParseLandingHostnamePatterns(null)).toEqual([]);
    expect(ParseLandingHostnamePatterns('   ')).toEqual([]);
    expect(ParseLandingHostnamePatterns('["portal.example.com", " *.example.com ", 42, null, ["nested"], ""]')).toEqual([
      'portal.example.com',
      '*.example.com',
    ]);
    expect(ParseLandingHostnamePatterns('[portal.example.com]')).toEqual([]);
    expect(ParseLandingHostnamePatterns('portal.example.com, *.example.com\tintranet.example.test\napp.example.org')).toEqual([
      'portal.example.com',
      '*.example.com',
      'intranet.example.test',
      'app.example.org',
    ]);
  });

  it('matches exact and wildcard hostnames case-insensitively while rejecting apex and spoofed suffixes', async () => {
    const { BestLandingHostnameMatch, MatchLandingHostname } = await import('../landing-hostnames');

    expect(MatchLandingHostname('PORTAL.EXAMPLE.COM.', 'portal.example.com')).toBe('exact');
    expect(MatchLandingHostname('portal.example.com', 'PORTAL.EXAMPLE.COM.')).toBe('exact');
    expect(MatchLandingHostname('a.example.com', '*.example.com')).toBe('wildcard');
    expect(MatchLandingHostname('a.b.example.com', '*.example.com')).toBe('wildcard');
    expect(MatchLandingHostname('example.com', '*.example.com')).toBeNull();
    expect(MatchLandingHostname('notexample.com', '*.example.com')).toBeNull();
    expect(MatchLandingHostname('a.example.com.evil.test', '*.example.com')).toBeNull();
    expect(MatchLandingHostname('portal.example.com', '*')).toBeNull();
    expect(MatchLandingHostname('portal.example.com', '*.')).toBeNull();

    expect(BestLandingHostnameMatch('portal.example.com', ['*.example.com', 'portal.example.com'])).toBe('exact');
    expect(BestLandingHostnameMatch('sub.example.com', ['*.example.com', 'portal.example.com'])).toBe('wildcard');
    expect(BestLandingHostnameMatch('example.com', ['*.example.com'])).toBeNull();
  });

  it('parses LandingHostnamesOverrideWorkspace boolean values with true default', async () => {
    const { ParseLandingHostnameOverrideWorkspace } = await import('../landing-hostnames');

    expect(ParseLandingHostnameOverrideWorkspace(undefined)).toBe(true);
    expect(ParseLandingHostnameOverrideWorkspace(null)).toBe(true);
    expect(ParseLandingHostnameOverrideWorkspace('')).toBe(true);
    expect(ParseLandingHostnameOverrideWorkspace('true')).toBe(true);
    expect(ParseLandingHostnameOverrideWorkspace('1')).toBe(true);
    expect(ParseLandingHostnameOverrideWorkspace('false')).toBe(false);
    expect(ParseLandingHostnameOverrideWorkspace(' FALSE ')).toBe(false);
    expect(ParseLandingHostnameOverrideWorkspace('0')).toBe(false);
    expect(ParseLandingHostnameOverrideWorkspace('no')).toBe(false);
    expect(ParseLandingHostnameOverrideWorkspace('off')).toBe(false);
  });
});

// ======================= ApplicationManager application-settings load =======================
describe('ApplicationManager application-settings load', () => {
  async function loadSettings() {
    const { ApplicationManager } = await import('../application-manager');
    const { ApplicationSettingEngine } = await import('@memberjunction/core-entities');
    const manager = new ApplicationManager();
    const load = Reflect.get(manager, 'loadApplicationSettings') as () => Promise<void>;
    return { config: vi.mocked(ApplicationSettingEngine.Instance.Config), run: () => load.call(manager), manager };
  }

  beforeEach(() => {
    coreMocks.LogError.mockClear();
  });

  it('configures the engine with the manager provider and its current user', async () => {
    const { config, run, manager } = await loadSettings();
    config.mockClear();

    await run();

    expect(config).toHaveBeenCalledWith(false, manager.Provider.CurrentUser, manager.Provider);
  });

  it('logs and resolves when the engine fails to load, so app loading is not blocked', async () => {
    const { config, run } = await loadSettings();
    config.mockRejectedValueOnce(new Error('network down'));

    await expect(run()).resolves.toBeUndefined();
    expect(coreMocks.LogError).toHaveBeenCalledTimes(1);
  });
});

// ======================= Records-style layout filters =======================
// The shell (explorer-core) sets these predicates under the records style;
// inline lambdas here mirror its exact expressions without importing
// ng-shared (base-application sits BELOW it — that layering is why the
// filters are settable predicates in the first place).
describe('WorkspaceStateManager records-style filters (docked records)', () => {
  let manager: InstanceType<typeof import('../workspace-state-manager').WorkspaceStateManager>;

  const isRecord = (tab: { configuration?: Record<string, unknown> }) =>
    tab.configuration?.['resourceType'] === 'Records';
  const isRegionRecord = (tab: { configuration?: Record<string, unknown> }) =>
    isRecord(tab) && tab.configuration?.['recordDockedToWorkspace'] !== true;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../workspace-state-manager');
    manager = new mod.WorkspaceStateManager();
    // The shell's records-style assignments:
    manager.MainLayoutTabFilter = (tab) => !isRegionRecord(tab);
    manager.TempTabConsumptionFilter = (tab) => !isRecord(tab);
    const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
    manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  });

  function openNav(title: string) {
    return manager.OpenTab(
      { ApplicationId: 'app-1', Title: title, Configuration: { resourceType: 'Dashboards', navItemName: title } },
      '#ff0000');
  }
  // PreservePinState is the LEGACY records-style request shape (the blunt
  // opt-out from the pin cascade). Record opens now use TempScope: 'records'
  // instead — see the records temp-tab pool suite below. Kept here because
  // these cases are about region membership, not the pool.
  function openDockedRecord(title: string, recordId: string) {
    return manager.OpenTabForced(
      { ApplicationId: 'app-1', Title: title, ResourceRecordId: recordId, PreservePinState: true,
        Configuration: { resourceType: 'Records', Entity: 'Widgets', recordId, recordDockedToWorkspace: true } },
      '#ff0000');
  }
  function openRegionRecord(title: string, recordId: string) {
    return manager.OpenTabForced(
      { ApplicationId: 'app-1', Title: title, ResourceRecordId: recordId, PreservePinState: true,
        Configuration: { resourceType: 'Records', Entity: 'Widgets', recordId } },
      '#ff0000');
  }

  describe('temp-tab protection', () => {
    it('never consumes an unpinned DOCKED record as the replaceable temp tab', () => {
      const dockedId = openDockedRecord('Docked Widget', 'r1');
      openNav('Queries');
      const config = manager.GetConfiguration()!;
      expect(config.tabs.some(t => t.id === dockedId)).toBe(true); // docked record survived
      expect(config.tabs.length).toBe(2); // nav opened as a NEW tab
    });

    it('still replaces an ordinary unpinned nav temp tab', () => {
      openNav('Data');
      openNav('Queries');
      const config = manager.GetConfiguration()!;
      expect(config.tabs.length).toBe(1);
      expect(config.tabs[0].title).toBe('Queries');
    });
  });

  describe('main tab bar visibility (shouldShowTabs via MainLayoutTabFilter)', () => {
    it('a docked record counts toward the bar: nav + docked = visible', () => {
      let visible = false;
      const sub = manager.TabBarVisible.subscribe(v => visible = v);
      openNav('Data');
      openDockedRecord('Docked Widget', 'r1');
      expect(visible).toBe(true);
      sub.unsubscribe();
    });

    it('a REGION record does not: nav + region record = hidden', () => {
      let visible = true;
      const sub = manager.TabBarVisible.subscribe(v => visible = v);
      openNav('Data');
      openRegionRecord('Region Widget', 'r2');
      expect(visible).toBe(false);
      sub.unsubscribe();
    });
  });

  describe('CloseTab keep-alive', () => {
    it('retains (unpins) a sole remaining DOCKED record instead of closing it', () => {
      const dockedId = openDockedRecord('Docked Widget', 'r1');
      manager.CloseTab(dockedId);
      const config = manager.GetConfiguration()!;
      expect(config.tabs.length).toBe(1);
      expect(config.tabs[0].id).toBe(dockedId);
      expect(config.tabs[0].isPinned).toBe(false);
    });

    it('closes a sole remaining REGION record outright', () => {
      const regionId = openRegionRecord('Region Widget', 'r2');
      manager.CloseTab(regionId);
      expect(manager.GetConfiguration()!.tabs.length).toBe(0);
    });
  });
});


// ===================== Records temp-tab pool (preview tabs) =====================
// TempScope: 'records' gives the records region its own single-temporary-tab
// pool. The two pools must stay disjoint in BOTH directions: a nav click may
// never consume an open record (the pre-existing protection), and a record
// open may never consume the nav tab (which is what makes the main tab bar
// appear on every nav page thereafter).
describe('WorkspaceStateManager records temp-tab pool (TempScope)', () => {
  let manager: InstanceType<typeof import('../workspace-state-manager').WorkspaceStateManager>;

  const isRecord = (tab: { configuration?: Record<string, unknown> }) =>
    tab.configuration?.['resourceType'] === 'Records';
  const isRegionRecord = (tab: { configuration?: Record<string, unknown> }) =>
    isRecord(tab) && tab.configuration?.['recordDockedToWorkspace'] !== true;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../workspace-state-manager');
    manager = new mod.WorkspaceStateManager();
    // The shell's records-style assignments, all three of them.
    manager.MainLayoutTabFilter = (tab) => !isRegionRecord(tab);
    manager.TempTabConsumptionFilter = (tab) => !isRecord(tab);
    manager.RecordsRegionTabFilter = (tab) => isRegionRecord(tab);
    const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
    manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  });

  function openNav(title: string) {
    return manager.OpenTab(
      { ApplicationId: 'app-1', Title: title, Configuration: { resourceType: 'Dashboards', navItemName: title } },
      '#ff0000');
  }
  /** A plain (no-modifier) record click. */
  function openRecord(recordId: string, entity = 'Widgets') {
    return manager.OpenTab(
      { ApplicationId: 'app-1', Title: `${entity} - ${recordId}`, ResourceRecordId: recordId, TempScope: 'records',
        Configuration: { resourceType: 'Records', Entity: entity, recordId } },
      '#ff0000');
  }
  /** A shift-click / explicit "open in new tab" record open. */
  function openRecordForced(recordId: string, entity = 'Widgets') {
    return manager.OpenTabForced(
      { ApplicationId: 'app-1', Title: `${entity} - ${recordId}`, ResourceRecordId: recordId, TempScope: 'records',
        Configuration: { resourceType: 'Records', Entity: entity, recordId } },
      '#ff0000');
  }
  function openDockedRecord(recordId: string) {
    return manager.OpenTabForced(
      { ApplicationId: 'app-1', Title: `Docked ${recordId}`, ResourceRecordId: recordId, PreservePinState: true,
        Configuration: { resourceType: 'Records', Entity: 'Widgets', recordId, recordDockedToWorkspace: true } },
      '#ff0000');
  }
  const tabs = () => manager.GetConfiguration()!.tabs;

  describe('consumption', () => {
    it('a plain record open consumes the region temp IN PLACE, reusing the tab id', () => {
      const first = openRecord('r1');
      const second = openRecord('r2');
      // Id reuse is load-bearing: it is what keeps the saved split layout
      // covering the exact tab set, so panes survive a replacement.
      expect(second).toBe(first);
      expect(tabs().length).toBe(1);
      expect(tabs()[0].resourceRecordId).toBe('r2');
      expect(tabs()[0].isPinned).toBe(false);
    });

    it('leaves the nav temp tab alone (records opens never touch the main pool)', () => {
      const navId = openNav('Data');
      openRecord('r1');
      expect(tabs().length).toBe(2);
      const nav = tabs().find(t => t.id === navId)!;
      expect(nav.title).toBe('Data');
      // Still temporary: a pinned nav tab forces the main tab bar visible on
      // every nav page from then on, which is the bug PreservePinState existed
      // to avoid and the scoped cascade now avoids by construction.
      expect(nav.isPinned).toBe(false);
    });

    it('a nav open still never consumes an open record (protection intact)', () => {
      const recordId = openRecord('r1');
      openNav('Queries');
      expect(tabs().some(t => t.id === recordId)).toBe(true);
      expect(tabs().length).toBe(2);
    });

    it('never consumes a DOCKED record — it is in neither pool', () => {
      const dockedId = openDockedRecord('r1');
      openRecord('r2');
      expect(tabs().some(t => t.id === dockedId)).toBe(true);
      expect(tabs().length).toBe(2);
    });

    it('never replaces a PINNED (promoted) record', () => {
      const pinnedId = openRecord('r1');
      manager.TogglePin(pinnedId);
      expect(tabs().find(t => t.id === pinnedId)!.isPinned).toBe(true);
      const nextId = openRecord('r2');
      expect(nextId).not.toBe(pinnedId);
      expect(tabs().length).toBe(2);
    });

    it('consumes nothing when no records region is active (classic style)', () => {
      manager.RecordsRegionTabFilter = null;
      openRecord('r1');
      openRecord('r2');
      // Empty pool, so each open creates its own tab rather than falling
      // through to "consume anything unpinned".
      expect(tabs().length).toBe(2);
    });
  });

  describe('PinTab (promote-on-edit)', () => {
    it('pins an unpinned region record', () => {
      const id = openRecord('r1');
      manager.PinTab(id);
      expect(tabs().find(t => t.id === id)!.isPinned).toBe(true);
    });

    it('is a no-op for an already-pinned tab: no configuration emission', () => {
      const id = openRecord('r1');
      manager.PinTab(id);
      const spy = vi.spyOn(manager, 'UpdateConfiguration');
      manager.PinTab(id);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('is a no-op for an unknown tab id', () => {
      openRecord('r1');
      const spy = vi.spyOn(manager, 'UpdateConfiguration');
      manager.PinTab('no-such-tab');
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('a promoted record survives the next plain open, and survives after the edit ends', () => {
      // The issue's repro: edit (promote), save (edit mode ends), click the next row.
      const editedId = openRecord('r1');
      manager.PinTab(editedId);
      // Nothing unpins on save — promotion is sticky. The next plain open must
      // land in its own tab rather than replacing r1.
      const nextId = openRecord('r2');
      expect(nextId).not.toBe(editedId);
      expect(tabs().length).toBe(2);
      expect(tabs().find(t => t.id === editedId)!.resourceRecordId).toBe('r1');
      expect(tabs().find(t => t.id === editedId)!.isPinned).toBe(true);
    });
  });

  describe('dedup beats consumption', () => {
    // These pin the already-open tab first. Consumption also reuses a tab id,
    // so against an unpinned tab both mechanisms look identical from the
    // outside and the assertion would prove nothing about dedup.
    it('re-opening a record already open focuses THAT tab, leaving the temp alone', () => {
      const firstId = openRecord('r1');
      manager.TogglePin(firstId);
      const tempId = openRecord('r2');
      const again = openRecord('r1');
      expect(again).toBe(firstId);
      expect(tabs().length).toBe(2);
      // Dedup ran BEFORE consumption — the temp still holds r2 rather than
      // having been overwritten with a second copy of r1.
      expect(tabs().find(t => t.id === tempId)!.resourceRecordId).toBe('r2');
    });

    it('does NOT treat the same record id in a DIFFERENT entity as a match', () => {
      const widget = openRecordForced('r1', 'Widgets');
      manager.TogglePin(widget);
      const order = openRecord('r1', 'Orders');
      expect(order).not.toBe(widget);
      expect(tabs().length).toBe(2);
    });
  });

  describe('scoped pin cascade on forced (shift-click) opens', () => {
    it('promotes the previous region temp and leaves the new one temporary', () => {
      const firstId = openRecord('r1');
      const secondId = openRecordForced('r2');
      expect(tabs().length).toBe(2);
      expect(tabs().find(t => t.id === firstId)!.isPinned).toBe(true);
      expect(tabs().find(t => t.id === secondId)!.isPinned).toBe(false);
    });

    it('does not pin the nav temp tab on the way past', () => {
      const navId = openNav('Data');
      openRecord('r1');
      openRecordForced('r2');
      expect(tabs().find(t => t.id === navId)!.isPinned).toBe(false);
    });

    it('a MAIN-scoped forced open still pins everything (classic cascade)', () => {
      const navId = openNav('Data');
      // A DIFFERENT resourceType on purpose: standard resource types dedup on
      // resourceType + recordId alone, so a second 'Dashboards' tab with no
      // record id would be focused rather than created and no cascade runs.
      manager.OpenTabForced(
        { ApplicationId: 'app-1', Title: 'Users', Configuration: { resourceType: 'UserViews', navItemName: 'Users' } },
        '#ff0000');
      expect(tabs().length).toBe(2);
      expect(tabs().find(t => t.id === navId)!.isPinned).toBe(true);
    });
  });
});

// A dashboard tab belongs to one application. Open tabs are matched per application, so the same
// dashboard can have a tab in Home and one in the Dashboards app, and each open (the application
// NavigationService.OpenDashboard asks for) focuses the tab of its own application.
describe('WorkspaceStateManager dashboard tabs per application', () => {
  let manager: InstanceType<typeof import('../workspace-state-manager').WorkspaceStateManager>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../workspace-state-manager');
    manager = new mod.WorkspaceStateManager();
    const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
    manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  });

  /** The request OpenDashboard sends for a Shift-click open, which takes OpenTabForced. */
  function openDashboard(applicationId: string, dashboardId: string): string {
    return manager.OpenTabForced(
      {
        ApplicationId: applicationId,
        Title: 'Revenue',
        ResourceRecordId: dashboardId,
        IsPinned: false,
        Configuration: { resourceType: 'Dashboards', dashboardId, recordId: dashboardId },
      },
      '#000000',
    );
  }
  const tabs = () => manager.GetConfiguration()!.tabs;

  it('opens a new tab for a dashboard that is open in another application, and leaves that tab as it was', () => {
    const homeTab = openDashboard('app-home', 'dash-1');
    const homeBefore = { ...tabs().find((t) => t.id === homeTab)! };

    const dashboardsTab = openDashboard('app-dashboards', 'dash-1');

    expect(dashboardsTab).not.toBe(homeTab);
    expect(tabs().map((t) => t.applicationId)).toEqual(['app-home', 'app-dashboards']);
    expect(manager.GetActiveTabId()).toBe(dashboardsTab);
    const homeAfter = tabs().find((t) => t.id === homeTab)!;
    expect(homeAfter.applicationId).toBe(homeBefore.applicationId);
    expect(homeAfter.resourceRecordId).toBe(homeBefore.resourceRecordId);
    expect(homeAfter.configuration).toEqual(homeBefore.configuration);
  });

  it('focuses the tab of the application the open asks for', () => {
    const homeTab = openDashboard('app-home', 'dash-1');
    const dashboardsTab = openDashboard('app-dashboards', 'dash-1');

    expect(openDashboard('app-dashboards', 'dash-1')).toBe(dashboardsTab);
    expect(manager.GetActiveTabId()).toBe(dashboardsTab);
    expect(openDashboard('app-home', 'dash-1')).toBe(homeTab);
    expect(manager.GetActiveTabId()).toBe(homeTab);
    expect(tabs().length).toBe(2);
  });
});

// A plain dashboard open (NavigationService.OpenDashboard without a Shift-click) takes OpenTab, so it
// replaces the preview tab in place. Back and Forward reopen the URL's page through OpenTab as well
// (the ResourceResolver's TabService request, or the shell's handleMissingTabForUrl), so the same tab
// goes back to Home and forward to the dashboard, and nothing is pinned.
describe('WorkspaceStateManager: a dashboard replaces the Home preview tab, then Back and Forward', () => {
  let manager: InstanceType<typeof import('../workspace-state-manager').WorkspaceStateManager>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../workspace-state-manager');
    manager = new mod.WorkspaceStateManager();
    const { CreateDefaultWorkspaceConfiguration } = await import('../interfaces/workspace-configuration.interface');
    manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  });

  /** The request NavigationService.OpenNavItem sends for Home's nav item (Home's page, and Back to it). */
  const homeRequest = (): TabRequest => ({
    ApplicationId: 'app-home',
    Title: 'Home',
    ResourceRecordId: '',
    Configuration: { resourceType: 'Custom', driverClass: 'HomeDashboard', appName: 'Home', appId: 'app-home', navItemName: 'Home' },
    IsPinned: false,
  });
  /** The request NavigationService.OpenDashboard sends for a dashboard opened from Home (and Forward to it). */
  const dashboardRequest = (): TabRequest => ({
    ApplicationId: 'app-home',
    Title: 'Revenue',
    ResourceRecordId: 'dash-1',
    Configuration: { resourceType: 'Dashboards', dashboardId: 'dash-1', recordId: 'dash-1' },
    IsPinned: false,
  });
  const tabs = () => manager.GetConfiguration()!.tabs;

  it('puts the dashboard in the Home tab and pins nothing', () => {
    const homeTab = manager.OpenTab(homeRequest(), '#000000');

    expect(manager.OpenTab(dashboardRequest(), '#000000')).toBe(homeTab);

    expect(tabs()).toHaveLength(1);
    expect(tabs()[0].configuration['dashboardId']).toBe('dash-1');
    expect(tabs()[0].isPinned).toBe(false);
  });

  it('Back puts Home back in that tab, unpinned, and Forward puts the dashboard back in it', () => {
    const homeTab = manager.OpenTab(homeRequest(), '#000000');
    manager.OpenTab(dashboardRequest(), '#000000');

    expect(manager.OpenTab(homeRequest(), '#000000')).toBe(homeTab);
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0].configuration['navItemName']).toBe('Home');
    expect(tabs()[0].isPinned).toBe(false);
    expect(manager.GetActiveTabId()).toBe(homeTab);

    expect(manager.OpenTab(dashboardRequest(), '#000000')).toBe(homeTab);
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0].configuration['dashboardId']).toBe('dash-1');
    expect(tabs()[0].isPinned).toBe(false);
  });

  it('pins Home and adds a tab only on the Shift-click path (OpenTabForced)', () => {
    const homeTab = manager.OpenTab(homeRequest(), '#000000');

    const dashboardTab = manager.OpenTabForced(dashboardRequest(), '#000000');

    expect(dashboardTab).not.toBe(homeTab);
    expect(tabs()).toHaveLength(2);
    expect(tabs().find((t) => t.id === homeTab)?.isPinned).toBe(true);
  });
});
