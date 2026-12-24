import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { PlatformSQL } from '@memberjunction/core';
import { NavigationService, type BeforeNavigateEvent } from '../navigation.service';

vi.mock(import('@angular/core'), async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Directive: () => <T>(target: T) => target,
    Injectable: () => <T>(target: T) => target,
    inject: vi.fn(),
  };
});
vi.mock('@angular/router', () => ({}));
vi.mock('golden-layout', () => ({ VirtualLayout: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({ BaseAngularComponent: class {} }));
vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: {
    Provider: {
      EntityByName: () => ({ DisplayName: 'Orders', Name: 'Orders' }),
      GetCachedRecordNameOnlyIfCached: () => null,
    },
  },
  CompositeKey: class {
    KeyValuePairs: Array<{ FieldName: string; Value: string }> = [];
    ToURLSegment(): string {
      return 'rec-1';
    }
  },
  StartupManager: { Instance: {} },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  UserInfoEngine: { Instance: {} },
  DashboardEngine: { Instance: {} },
}));
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
    !!a && !!b && a.toLowerCase() === b.toLowerCase(),
  NormalizeUUID: (id: string) => id.toLowerCase(),
  GetGlobalObjectStore: () => ({}),
  MJGlobal: { Instance: {} },
  MJEventType: {},
}));

function buildService() {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const openTabForcedSpy = vi.spyOn(manager, 'OpenTabForced');
  const openTabSpy = vi.spyOn(manager, 'OpenTab');
  const homeApp = {
    ID: 'A0000000-0000-4000-8000-00000000000A',
    Name: 'Home',
    GetColor: () => 'var(--mj-brand-primary)',
    GetNavItems: async () => [],
  };
  const svc = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(svc, {
    dashboardEditModeRequests: new Subject<string>(),
    beforeNavigate$: new Subject<BeforeNavigateEvent>(),
    queryParamChanged$: new Subject(),
    workspaceManager: manager,
    appManager: {
      GetAppByName: (name: string) => (name === 'Home' ? homeApp : undefined),
      GetAppById: (id: string) => (id.toLowerCase() === homeApp.ID.toLowerCase() ? homeApp : undefined),
      GetAllApps: () => [homeApp],
      GetActiveApp: () => homeApp,
      SetActiveApp: vi.fn(async () => {}),
    },
    shiftKeyPressed: false,
    ShiftClickOpensNewTab: true,
  });
  return { svc, openTabForcedSpy, openTabSpy };
}

describe('NavigationService.OpenDrilldownTarget (H2)', () => {
  it('preserves full cross-platform PlatformSQL (including PostgreSQL) on dynamic view drill-downs', () => {
    const { svc, openTabSpy, openTabForcedSpy } = buildService();
    const filter: PlatformSQL = {
      default: "[OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01'",
      sqlserver: "[OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01'",
      postgresql: '"OrderDate" >= \'2025-10-01\' AND "OrderDate" < \'2025-11-01\'',
    };

    svc.OpenDrilldownTarget({
      TargetKind: 'view',
      Options: {
        EntityName: 'Orders',
        ExtraFilter: filter,
      },
    });

    const call = openTabSpy.mock.calls[0]?.[0] ?? openTabForcedSpy.mock.calls[0]?.[0];
    expect(call).toBeDefined();
    expect(call!.Configuration.Entity).toBe('Orders');
    expect(call!.Configuration.ExtraFilter).toEqual(filter);
  });

  it('preserves both SavedViewID and PlatformSQL ExtraFilter when opening a filtered saved view', () => {
    const { svc, openTabForcedSpy } = buildService();
    const filter: PlatformSQL = {
      default: "[CustomerID] = 'cust-42'",
      sqlserver: "[CustomerID] = 'cust-42'",
      postgresql: '"CustomerID" = \'cust-42\'',
    };

    svc.OpenDrilldownTarget({
      TargetKind: 'view',
      Options: {
        EntityName: 'Orders',
        SavedViewID: 'view-orders-1',
        ExtraFilter: filter,
        Label: 'Open Orders',
      },
    });

    expect(openTabForcedSpy).toHaveBeenCalledTimes(1);
    const req = openTabForcedSpy.mock.calls[0]![0];
    expect(req.Configuration.viewId).toBe('view-orders-1');
    expect(req.Configuration.ExtraFilter).toEqual(filter);
    expect(req.Title).toContain('(Filtered)');
  });

  it('preserves bound Parameters when opening a drill-down Query in a full tab', () => {
    const { svc, openTabForcedSpy } = buildService();

    svc.OpenDrilldownTarget({
      TargetKind: 'query',
      Options: {
        QueryID: 'q-cohort-1',
        QueryName: 'Cohort Breakdown',
        Parameters: { CohortYear: 2025, Region: 'Midwest' },
      },
    });

    expect(openTabForcedSpy).toHaveBeenCalledTimes(1);
    const req = openTabForcedSpy.mock.calls[0]![0];
    expect(req.Configuration.queryId).toBe('q-cohort-1');
    expect(req.Configuration.parameters).toEqual({ CohortYear: 2025, Region: 'Midwest' });
  });

  it('M-1: clears stale drill-down ExtraFilter when subsequently opening the same saved view normally', () => {
    const { svc, openTabSpy } = buildService();
    const filter: PlatformSQL = {
      default: "[CustomerID] = 'cust-42'",
      sqlserver: "[CustomerID] = 'cust-42'",
      postgresql: '"CustomerID" = \'cust-42\'',
    };

    svc.OpenDrilldownTarget({
      TargetKind: 'view',
      Options: { EntityName: 'Orders', SavedViewID: 'view-orders-1', ExtraFilter: filter, Label: 'Open Orders' },
    });

    // Normal unfiltered open of the same saved view
    svc.OpenView('view-orders-1', 'Open Orders');
    const normalReq = openTabSpy.mock.calls.at(-1)![0];
    expect('ExtraFilter' in normalReq.Configuration).toBe(true);
    expect(normalReq.Configuration.ExtraFilter).toBeUndefined();
    expect(normalReq.Title).toBe('Open Orders');

    // Verify WorkspaceStateManager tab configuration no longer retains stale ExtraFilter
    const tabs = (svc as unknown as { workspaceManager: { GetConfiguration: () => { tabs: Array<{ configuration: Record<string, unknown> }> } } }).workspaceManager.GetConfiguration().tabs;
    const matched = tabs.find((t) => t.configuration['viewId'] === 'view-orders-1');
    expect(matched?.configuration['ExtraFilter']).toBeUndefined();
  });

  it('M-1: clears stale drill-down Parameters when subsequently opening the same query normally', () => {
    const { svc, openTabSpy } = buildService();

    svc.OpenDrilldownTarget({
      TargetKind: 'query',
      Options: { QueryID: 'q-cohort-1', QueryName: 'Cohort Breakdown', Parameters: { CohortYear: 2025 } },
    });

    // Normal unparameterized open of the same query
    svc.OpenQuery('q-cohort-1', 'Cohort Breakdown');
    const normalReq = openTabSpy.mock.calls.at(-1)![0];
    expect('parameters' in normalReq.Configuration).toBe(true);
    expect(normalReq.Configuration.parameters).toBeUndefined();

    const tabs = (svc as unknown as { workspaceManager: { GetConfiguration: () => { tabs: Array<{ configuration: Record<string, unknown> }> } } }).workspaceManager.GetConfiguration().tabs;
    const matched = tabs.find((t) => t.configuration['queryId'] === 'q-cohort-1');
    expect(matched?.configuration['parameters']).toBeUndefined();
  });
});
