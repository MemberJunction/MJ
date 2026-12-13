/**
 * Tests for BaseApplication.GetShellLayout().
 */
import { describe, it, expect, vi } from 'vitest';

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
  LogError: vi.fn(),
  LogStatus: vi.fn(),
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
    }
  },
  ApplicationSettingEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      GetAllForApplication: () => [],
    }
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

import { BaseApplication } from '../base-application';

describe('BaseApplication.GetShellLayout', () => {
  it('resolves to null by default', async () => {
    const app = new BaseApplication({ ID: 'app-1', Name: 'Default App' });
    expect(await app.GetShellLayout()).toBeNull();
  });
});
