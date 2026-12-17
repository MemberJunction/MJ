import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';

vi.mock('@angular/core', () => ({
  Injectable: () => (target: Function) => target,
}));

const userEngine = {
  IsPermissionConstrained: false,
  AllPropertiesLoadedSuccessfully: true,
  UserApplications: [
    { ID: 'ua-home', ApplicationID: '11111111-1111-4111-8111-111111111111', Sequence: 1, IsActive: true },
    { ID: 'ua-nt', ApplicationID: '45869FB3-9BB8-475A-803B-E9F4510CF150', Sequence: 2, IsActive: true },
  ],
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
});
