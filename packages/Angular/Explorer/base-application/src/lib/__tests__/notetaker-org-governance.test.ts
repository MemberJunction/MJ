import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';

vi.mock('@angular/core', () => ({
  Injectable: () => (target: Function) => target,
}));

const defaultUserApps = [
  { ID: 'ua-home', ApplicationID: '11111111-1111-4111-8111-111111111111', Sequence: 1, IsActive: true },
  { ID: 'ua-nt', ApplicationID: '45869FB3-9BB8-475A-803B-E9F4510CF150', Sequence: 2, IsActive: true },
];

const userEngine = {
  IsPermissionConstrained: false,
  AllPropertiesLoadedSuccessfully: true,
  UserApplications: [...defaultUserApps],
  CreateDefaultApplications: vi.fn().mockResolvedValue([...defaultUserApps]),
  Config: vi.fn().mockResolvedValue(undefined),
  DataChange$: new Subject<{ config: { EntityName?: string } }>(),
  UserHasApplicationAccess: vi.fn().mockReturnValue(true),
  FindApplicationByPathOrName: vi.fn((path: string) =>
    path.toLowerCase() === 'notetaker'
      ? { ID: '45869FB3-9BB8-475A-803B-E9F4510CF150', Name: 'Notetaker', Status: 'Active' }
      : undefined
  ),
  IsApplicationInactive: vi.fn().mockReturnValue(false),
  CheckUserApplicationAccess: vi.fn().mockReturnValue('installed_active'),
  IsPropertyPermissionConstrained: vi.fn().mockReturnValue(false),
};

const instanceConfigFlags: Record<string, boolean> = {};
const instanceConfigDataChange$ = new Subject<{ config: { EntityName?: string } }>();
const instanceConfigEngine = {
  DataChange$: instanceConfigDataChange$,
  GetBoolean: vi.fn((key: string, defaultValue: boolean = true) =>
    key in instanceConfigFlags ? instanceConfigFlags[key] : defaultValue
  ),
};

vi.mock('@memberjunction/core', () => ({
  Metadata: class {},
  LogError: vi.fn(),
  LogStatus: vi.fn(),
  ApplicationInfo: class {},
  StartupManager: { Instance: { Startup: vi.fn() } },
}));

vi.mock('@memberjunction/core-entities', () => ({
  UserInfoEngine: { get Instance() { return userEngine; } },
  InstanceConfigEngine: {
    get Instance() { return instanceConfigEngine; },
    GetProviderInstance: () => instanceConfigEngine,
  },
  MJUserApplicationEntity: class {},
  MJWorkspaceEntity: class {},
}));

import {
  ApplicationManager,
  NOTETAKER_APPLICATION_ID,
  NOTETAKER_ENABLED_CONFIG_KEY,
} from '../application-manager';

type InternalAppManager = {
  loadApplications(): Promise<void>;
  subscribeToEngineChanges(): void;
};

function makeAppInfo(id: string, name: string) {
  return {
    ID: id,
    Name: name,
    Description: '',
    Icon: '',
    Color: '',
    DefaultNavItems: '[]',
    ClassName: '',
    DefaultSequence: 10,
    DefaultForNewUser: true,
    Status: 'Active',
    NavigationStyle: 'App Switcher',
    TopNavLocation: null,
    HideNavBarIconWhenActive: false,
    Path: name.toLowerCase(),
    AutoUpdatePath: false,
  };
}

describe('ApplicationManager — Notetaker org governance (Notetaker.Enabled)', () => {
  beforeEach(() => {
    delete instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY];
    instanceConfigEngine.GetBoolean.mockClear();
    userEngine.UserApplications = [...defaultUserApps];
    userEngine.CreateDefaultApplications.mockReset();
    userEngine.CreateDefaultApplications.mockResolvedValue([...defaultUserApps]);
  });

  function createManager(): ApplicationManager {
    const manager = new ApplicationManager();
    manager.Provider = {
      CurrentUser: { ID: 'user-1', Name: 'Alice' },
      Applications: [
        makeAppInfo('11111111-1111-4111-8111-111111111111', 'Home'),
        makeAppInfo(NOTETAKER_APPLICATION_ID, 'Notetaker'),
      ],
    } as unknown as ApplicationManager['Provider'];
    return manager;
  }

  it('filters Notetaker out of AllApplications and Applications when Notetaker.Enabled is false at boot', async () => {
    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = false;
    const manager = createManager();
    await (manager as unknown as InternalAppManager).loadApplications();

    expect(manager.GetAllSystemApps().map(a => a.Name)).toEqual(['Home']);
    expect(manager.GetAllApps().map(a => a.Name)).toEqual(['Home']);
    expect(manager.AdoptSessionApplication(NOTETAKER_APPLICATION_ID)).toBe(false);

    const access = manager.CheckAppAccess('notetaker');
    expect(access.status).toBe('disabled');
    expect(access.canInstall).toBe(false);
  });

  it('handles InstanceConfigEngine load-order race by re-filtering when ApplyInstanceConfiguration runs or DataChange$ fires', async () => {
    // Initially InstanceConfigEngine has not loaded Notetaker.Enabled=false yet (default true)
    const manager = createManager();
    (manager as unknown as InternalAppManager).subscribeToEngineChanges();
    await (manager as unknown as InternalAppManager).loadApplications();

    expect(manager.GetAllSystemApps().map(a => a.Name)).toEqual(['Home', 'Notetaker']);
    expect(manager.GetAllApps().map(a => a.Name)).toEqual(['Home', 'Notetaker']);

    // InstanceConfigEngine finishes loading in ShellComponent with Notetaker.Enabled=false
    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = false;
    manager.ApplyInstanceConfiguration();

    expect(manager.GetAllSystemApps().map(a => a.Name)).toEqual(['Home']);
    expect(manager.GetAllApps().map(a => a.Name)).toEqual(['Home']);

    // Re-enabling via live DataChange$ restores Notetaker without reload
    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = true;
    instanceConfigDataChange$.next({ config: { EntityName: 'MJ: Instance Configurations' } });

    expect(manager.GetAllSystemApps().map(a => a.Name)).toEqual(['Home', 'Notetaker']);
    expect(manager.GetAllApps().map(a => a.Name)).toEqual(['Home', 'Notetaker']);
  });

  it('does not leak org-disabled Notetaker when ApplyInstanceConfiguration runs while createDefaultUserApplications is awaiting', async () => {
    userEngine.UserApplications = [];
    let resolveDefaults!: (rows: typeof defaultUserApps) => void;
    userEngine.CreateDefaultApplications.mockImplementationOnce(
      () => new Promise<typeof defaultUserApps>(resolve => { resolveDefaults = resolve; })
    );

    const manager = createManager();
    const loadPromise = (manager as unknown as InternalAppManager).loadApplications();
    await Promise.resolve();
    await Promise.resolve();

    // InstanceConfigEngine finishes loading Notetaker.Enabled=false while defaults are being created
    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = false;
    manager.ApplyInstanceConfiguration();

    resolveDefaults([...defaultUserApps]);
    await loadPromise;

    expect(manager.GetAllSystemApps().map(a => a.Name)).toEqual(['Home']);
    expect(manager.GetAllApps().map(a => a.Name)).toEqual(['Home']);
    expect(manager.GetUserAppConfigs().map(c => c.app.Name)).toEqual(['Home']);
  });

  it('guards SetActiveApp against concurrent switches and org-disable during async activation', async () => {
    const manager = createManager();
    await (manager as unknown as InternalAppManager).loadApplications();

    const homeApp = manager.GetAppById('11111111-1111-4111-8111-111111111111')!;
    const ntApp = manager.GetAppById(NOTETAKER_APPLICATION_ID)!;

    // 1. Org-disable during async OnActivate must prevent activating Notetaker
    let resolveNtActivate!: () => void;
    vi.spyOn(ntApp, 'OnActivate').mockImplementationOnce(
      () => new Promise<void>(resolve => { resolveNtActivate = resolve; })
    );
    const ntSwitch = manager.SetActiveApp(NOTETAKER_APPLICATION_ID);
    await Promise.resolve();

    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = false;
    manager.ApplyInstanceConfiguration();
    resolveNtActivate();
    await ntSwitch;
    expect(manager.GetActiveApp()).toBeNull();

    // Re-enable Notetaker for concurrent switch test
    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = true;
    manager.ApplyInstanceConfiguration();

    // 2. Newer SetActiveApp(Home) must not be overwritten by slower SetActiveApp(Notetaker)
    let resolveSlowActivate!: () => void;
    vi.spyOn(ntApp, 'OnActivate').mockImplementationOnce(
      () => new Promise<void>(resolve => { resolveSlowActivate = resolve; })
    );
    const slowSwitch = manager.SetActiveApp(NOTETAKER_APPLICATION_ID);
    await Promise.resolve();

    await manager.SetActiveApp(homeApp.ID);
    expect(manager.GetActiveApp()?.ID).toBe(homeApp.ID);

    resolveSlowActivate();
    await slowSwitch;
    expect(manager.GetActiveApp()?.ID).toBe(homeApp.ID);
  });

  it('selecting the active app again cancels a pending switch and activates that app again', async () => {
    const manager = createManager();
    await (manager as unknown as InternalAppManager).loadApplications();
    const home = manager.GetAppById('11111111-1111-4111-8111-111111111111')!;
    const other = manager.GetAppById(NOTETAKER_APPLICATION_ID)!;
    await manager.SetActiveApp(home.ID);
    let finish!: () => void;
    vi.spyOn(other, 'OnActivate').mockImplementationOnce(() => new Promise<void>(r => { finish = r; }));
    const slow = manager.SetActiveApp(other.ID);
    await Promise.resolve(); await Promise.resolve();
    const reactivated = vi.spyOn(home, 'OnActivate');
    await manager.SetActiveApp(home.ID);
    expect(reactivated).toHaveBeenCalledTimes(1);
    finish();
    await slow;
    expect(manager.GetActiveApp()?.ID).toBe(home.ID);
  });

  it('CancelPendingAppSwitch prevents a suspended OnActivate from committing a superseded app switch (R3 H1)', async () => {
    const manager = createManager();
    await (manager as unknown as InternalAppManager).loadApplications();
    const home = manager.GetAppById('11111111-1111-4111-8111-111111111111')!;
    const other = manager.GetAppById(NOTETAKER_APPLICATION_ID)!;
    await manager.SetActiveApp(home.ID);

    let resumeOtherActivate!: () => void;
    vi.spyOn(other, 'OnActivate').mockImplementationOnce(
      () => new Promise<void>(resolve => { resumeOtherActivate = resolve; })
    );
    const otherDeactivated = vi.spyOn(other, 'OnDeactivate');
    const homeReactivated = vi.spyOn(home, 'OnActivate');

    const pending = manager.SetActiveApp(other.ID);
    await Promise.resolve();
    await Promise.resolve();

    // Newer navigation in Home cancels the pending app switch while other.OnActivate() is suspended
    manager.CancelPendingAppSwitch();

    resumeOtherActivate();
    await pending;

    expect(manager.GetActiveApp()?.ID).toBe(home.ID);
    expect(otherDeactivated).toHaveBeenCalledTimes(1);
    expect(homeReactivated).toHaveBeenCalledTimes(1);
  });

  it('does not double-activate Home on reselect or deactivate a destination owned by a newer switch (R4 M1)', async () => {
    const manager = createManager();
    await (manager as unknown as InternalAppManager).loadApplications();
    const home = manager.GetAppById('11111111-1111-4111-8111-111111111111')!;
    const other = manager.GetAppById(NOTETAKER_APPLICATION_ID)!;
    await manager.SetActiveApp(home.ID);

    // Case 1: Reselecting Home while switch to other is suspended calls home.OnActivate() exactly ONCE
    let releaseFirst!: () => void;
    vi.spyOn(other, 'OnActivate').mockImplementationOnce(
      () => new Promise<void>(resolve => { releaseFirst = resolve; })
    );
    const homeActivate = vi.spyOn(home, 'OnActivate');
    const firstSwitch = manager.SetActiveApp(other.ID);
    await Promise.resolve();
    await Promise.resolve();
    await manager.SetActiveApp(home.ID);
    releaseFirst();
    await firstSwitch;
    expect(homeActivate).toHaveBeenCalledTimes(1);

    // Case 2: Second switch to the same destination must not be deactivated when the superseded switch unwinds
    let releaseSlow!: () => void;
    vi.spyOn(other, 'OnActivate').mockImplementationOnce(
      () => new Promise<void>(resolve => { releaseSlow = resolve; })
    );
    const otherDeactivate = vi.spyOn(other, 'OnDeactivate');
    const slowSwitch = manager.SetActiveApp(other.ID);
    await Promise.resolve();
    await Promise.resolve();
    await manager.SetActiveApp(other.ID);
    expect(manager.GetActiveApp()?.ID).toBe(other.ID);
    otherDeactivate.mockClear();
    releaseSlow();
    await slowSwitch;
    expect(otherDeactivate).not.toHaveBeenCalled();
    expect(manager.GetActiveApp()?.ID).toBe(other.ID);
  });

  it('persists adopted org-enabled session apps across ApplyInstanceConfiguration and syncFromEngine', async () => {
    const scopedAppId = '22222222-2222-4222-8222-222222222222';
    const manager = new ApplicationManager();
    manager.Provider = {
      CurrentUser: { ID: 'user-1', Name: 'Alice' },
      Applications: [
        makeAppInfo('11111111-1111-4111-8111-111111111111', 'Home'),
        makeAppInfo(NOTETAKER_APPLICATION_ID, 'Notetaker'),
        makeAppInfo(scopedAppId, 'ScopedApp'),
      ],
    } as unknown as ApplicationManager['Provider'];

    (manager as unknown as InternalAppManager).subscribeToEngineChanges();
    await (manager as unknown as InternalAppManager).loadApplications();

    expect(manager.AdoptSessionApplication(scopedAppId)).toBe(true);
    expect(manager.GetAppById(scopedAppId)?.Name).toBe('ScopedApp');

    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = false;
    manager.ApplyInstanceConfiguration();
    expect(manager.GetAppById(scopedAppId)?.Name).toBe('ScopedApp');
    expect(manager.GetAppById(NOTETAKER_APPLICATION_ID)).toBeUndefined();

    userEngine.DataChange$.next({ config: { EntityName: 'MJ: User Applications' } });
    expect(manager.GetAppById(scopedAppId)?.Name).toBe('ScopedApp');
  });

  it('deactivates an app that becomes org-disabled during its own suspended OnActivate and restores currentApp (R5 M1)', async () => {
    const manager = createManager();
    await (manager as unknown as InternalAppManager).loadApplications();
    const home = manager.GetAppById('11111111-1111-4111-8111-111111111111')!;
    const ntApp = manager.GetAppById(NOTETAKER_APPLICATION_ID)!;
    await manager.SetActiveApp(home.ID);

    let resolveNtActivate!: () => void;
    vi.spyOn(ntApp, 'OnActivate').mockImplementationOnce(
      () => new Promise<void>(resolve => { resolveNtActivate = resolve; })
    );
    const ntDeactivate = vi.spyOn(ntApp, 'OnDeactivate');
    const homeReactivate = vi.spyOn(home, 'OnActivate');

    const switchPromise = manager.SetActiveApp(NOTETAKER_APPLICATION_ID);
    await Promise.resolve();
    await Promise.resolve();

    // Org disables Notetaker while Notetaker.OnActivate() is still awaiting
    instanceConfigFlags[NOTETAKER_ENABLED_CONFIG_KEY] = false;
    manager.ApplyInstanceConfiguration();

    resolveNtActivate();
    await switchPromise;

    expect(ntDeactivate).toHaveBeenCalledTimes(1);
    expect(homeReactivate).toHaveBeenCalledTimes(1);
    expect(manager.GetActiveApp()?.ID).toBe(home.ID);
  });
});
