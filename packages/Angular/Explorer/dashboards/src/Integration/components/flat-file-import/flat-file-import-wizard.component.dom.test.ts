import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of, Subject } from 'rxjs';
import { ResourceData } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import type {
  FlatFileEntityDescriptor,
  FlatFileImportExecutionOutcome,
  FlatFilePreviewActionOutcome,
  FlatFilePreviewActionRequest,
  FlatFileRunActionRequest,
} from '@memberjunction/integration-engine-base';
import { FlatFileImportWizardWidgetComponent } from '@memberjunction/ng-flat-file-import';
import {
  CreateFakeProvider,
  Query,
  RenderComponentFixture,
} from '@memberjunction/ng-test-utils';
import {
  IntegrationDataService,
  type ActivityFeedItem,
} from '../../services/integration-data.service';
import { FlatFileImportWizardComponent } from './flat-file-import-wizard.component';

const CUSTOMERS_ENTITY: FlatFileEntityDescriptor = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Customers',
  Fields: [
    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
    { Name: 'CustomerCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
    { Name: 'FullName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 150 },
  ],
};

const DEFAULT_RUNS: ActivityFeedItem[] = [
  {
    RunID: 'RUN-HOST-1',
    IntegrationType: 'Flat File Import',
    IntegrationName: 'CSV Flat File Connection',
    Status: 'Success',
    StatusColor: 'green',
    StartedAt: '2026-12-16T10:00:00Z',
    RelativeTime: '1h ago',
    TotalRecords: 10,
    RunByUser: 'Alex Rivera',
  },
];

function createFakeNavigation() {
  return {
    QueryParamChanged$: new Subject<never>(),
    ObserveTabQueryParams: () => of({}),
    UpdateTabQueryParams: vi.fn(),
    OpenNavItemByName: vi.fn(async () => 'tab-1'),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn(),
  };
}

interface FakeCompanyIntegrationRow {
  ID: string;
  Name: string;
  Integration: string;
  IntegrationID?: string | null;
  DriverClassName?: string | null;
  IsActive: boolean;
  Configuration: string | null;
}

function createFakeDataService() {
  return {
    Provider: null,
    LoadCompanyIntegrations: vi.fn<() => Promise<FakeCompanyIntegrationRow[]>>(async () => [
      {
        ID: '10000000-0000-4000-8000-000000000001',
        Name: 'CSV Flat File Connection',
        Integration: 'Flat File Import',
        IsActive: true,
        Configuration: null,
      },
    ]),
    LoadIntegrationSummaries: vi.fn(async () => []),
    LoadRecentRuns: vi.fn(async () => DEFAULT_RUNS),
    PreviewFlatFileImport: vi.fn(async (_req: FlatFilePreviewActionRequest): Promise<FlatFilePreviewActionOutcome> => ({
      Success: true,
      Message: 'Preview ok',
      MatchedSavedLayout: null,
      Suggestions: [],
    })),
    RunFlatFileImport: vi.fn(async (_req: FlatFileRunActionRequest): Promise<FlatFileImportExecutionOutcome> => ({
      Success: true,
      Message: 'Imported 1 record',
      RunID: 'RUN-HOST-2',
      RejectedByPreflight: false,
      DryRunOnly: false,
      RecordsProcessed: 1,
      RecordsCreated: 1,
      RecordsUpdated: 0,
      RecordsSkipped: 0,
      RecordsErrored: 0,
      LayoutSaved: true,
      EntityResults: [],
      Errors: [],
      DurationMs: 50,
    })),
  };
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('FlatFileImportWizardComponent (Explorer L3 Host DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mounts the reusable generic wizard, wires IntegrationDataService, and publishes Explorer agent context + tools', async () => {
    const navigation = createFakeNavigation();
    const dataService = createFakeDataService();
    const provider = CreateFakeProvider({ currentUser: { Type: 'Owner' }, runViewResults: [] });

    const fixture = RenderComponentFixture(FlatFileImportWizardComponent, {
      imports: [FlatFileImportWizardWidgetComponent],
      declarations: [FlatFileImportWizardComponent],
      providers: [
        { provide: NavigationService, useValue: navigation },
        { provide: IntegrationDataService, useValue: dataService },
      ],
      setup: instance => {
        instance.Provider = provider;
        instance.EntityDescriptors = [CUSTOMERS_ENTITY];
        instance.Data = new ResourceData({
          Configuration: {
            tabId: 'flat-file-import-tab',
            resourceType: 'Custom',
            driverClass: 'IntegrationFlatFileImport',
            navItemName: 'Flat File Import',
          },
        });
        instance.LoadCompleteEvent = vi.fn();
      },
    });

    await settle();
    fixture.detectChanges();

    const host = fixture.componentInstance;
    expect(Query(fixture, 'mj-flat-file-import-wizard')).not.toBeNull();
    expect(host.Widget).toBeDefined();
    expect(dataService.LoadCompanyIntegrations).toHaveBeenCalledTimes(1);
    expect(dataService.LoadCompanyIntegrations).toHaveBeenCalledWith(false, provider);
    expect(dataService.Provider).toBeNull();
    expect(dataService.LoadIntegrationSummaries).not.toHaveBeenCalled();
    expect(dataService.LoadRecentRuns).toHaveBeenCalledTimes(1);
    expect(navigation.SetAgentContext).toHaveBeenCalled();
    expect(navigation.SetAgentClientTools).toHaveBeenCalledTimes(1);

    // Triggering state inside the embedded generic widget updates Explorer agent context
    host.Widget?.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName\nCUST-1,Alice Smith',
      },
    ]);
    fixture.detectChanges();

    const lastContextCall = navigation.SetAgentContext.mock.calls.at(-1);
    expect(lastContextCall?.[1]).toMatchObject({
      Surface: 'FlatFileImport',
      UploadedFileNames: ['customers.csv'],
    });

    // Running import inside the embedded generic widget delegates through IntegrationDataService
    host.Widget?.GoToStep(3);
    fixture.detectChanges();
    await host.Widget?.RunImport();
    fixture.detectChanges();

    expect(dataService.RunFlatFileImport).toHaveBeenCalledTimes(1);
  });

  it('filters recent runs by CompanyIntegrationID via UUIDsEqual and hides Retry on non-flat-file runs', async () => {
    const navigation = createFakeNavigation();
    const dataService = createFakeDataService();
    dataService.LoadRecentRuns.mockResolvedValue([
      {
        RunID: 'RUN-FF-FAILED',
        CompanyIntegrationID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        IntegrationType: 'Flat File Import',
        IntegrationName: 'Shared Name',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:00:00Z',
        RelativeTime: '1h ago',
        TotalRecords: 5,
        RunByUser: 'Alex Rivera',
      },
      {
        RunID: 'RUN-SF-FAILED',
        CompanyIntegrationID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        IntegrationType: 'Salesforce',
        IntegrationName: 'Shared Name',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:05:00Z',
        RelativeTime: '55m ago',
        TotalRecords: 12,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const provider = CreateFakeProvider({ currentUser: { Type: 'Owner' }, runViewResults: [] });

    const fixture = RenderComponentFixture(FlatFileImportWizardComponent, {
      imports: [FlatFileImportWizardWidgetComponent],
      declarations: [FlatFileImportWizardComponent],
      providers: [
        { provide: NavigationService, useValue: navigation },
        { provide: IntegrationDataService, useValue: dataService },
      ],
      setup: instance => {
        instance.Provider = provider;
        instance.EntityDescriptors = [CUSTOMERS_ENTITY];
        instance.Data = new ResourceData({
          Configuration: {
            tabId: 'flat-file-import-tab-2',
            resourceType: 'Custom',
            driverClass: 'IntegrationFlatFileImport',
            navItemName: 'Flat File Import',
          },
        });
        instance.LoadCompleteEvent = vi.fn();
      },
    });
    await settle();
    fixture.detectChanges();

    const host = fixture.componentInstance;
    const allRuns = await host.LoadRecentRunsCallback(20, null);
    expect(dataService.LoadRecentRuns).toHaveBeenLastCalledWith(
      20,
      expect.anything(),
      null,
      'Flat File Import'
    );
    expect(allRuns.map(r => r.RunID)).toEqual(['RUN-FF-FAILED']);
    expect(allRuns[0]?.CanRetry).toBe(true);

    dataService.LoadIntegrationSummaries.mockClear();
    dataService.LoadRecentRuns.mockClear();
    const scoped = await host.LoadRecentRunsCallback(20, 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA');
    expect(scoped.map(r => r.RunID)).toEqual(['RUN-FF-FAILED']);
    expect(dataService.LoadRecentRuns).toHaveBeenCalledWith(
      20,
      expect.anything(),
      'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'
    );
    expect(dataService.LoadIntegrationSummaries).not.toHaveBeenCalled();

    // Pass 8: blank IntegrationType fails closed (CanRetry=false), In Progress maps to 'info', DriverClassName maps to IntegrationClassName, and ConnectorAnalytics passes { queryParams: { view: 'telemetry' } }
    const BUILTIN_UUID = '10000000-0000-4000-8000-000000000001';
    const CUSTOM_1_UUID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    dataService.LoadCompanyIntegrations.mockResolvedValueOnce([
      {
        ID: BUILTIN_UUID,
        Name: 'Built-in Flat File',
        Integration: 'Flat File Import',
        IsActive: true,
        Configuration: null,
      },
      {
        ID: CUSTOM_1_UUID,
        Name: 'Custom Flat File',
        Integration: 'Custom Label',
        DriverClassName: 'FlatFileIntegrationConnector',
        IsActive: true,
        Configuration: null,
      },
    ]);
    const options = await host.LoadIntegrationsCallback(false);
    expect(options[1].IntegrationClassName).toBe('FlatFileIntegrationConnector');

    dataService.LoadRecentRuns.mockResolvedValueOnce([
      {
        RunID: 'RUN-BLANK-TYPE',
        CompanyIntegrationID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        IntegrationType: '',
        IntegrationName: 'Unknown',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:10:00Z',
        RelativeTime: '50m ago',
        TotalRecords: 1,
        RunByUser: 'Alex Rivera',
      },
      {
        RunID: 'RUN-IN-PROGRESS',
        CompanyIntegrationID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        IntegrationType: 'Flat File Import',
        IntegrationName: 'Flat File Import',
        Status: 'In Progress',
        StatusColor: 'amber',
        StartedAt: '2026-12-16T10:12:00Z',
        RelativeTime: '48m ago',
        TotalRecords: 3,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const scopedMixed = await host.LoadRecentRunsCallback(20, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(scopedMixed.find(r => r.RunID === 'RUN-BLANK-TYPE')?.CanRetry).toBe(false);
    expect(scopedMixed.find(r => r.RunID === 'RUN-IN-PROGRESS')?.StatusColor).toBe('info');

    // Pass 9 & 11: custom DriverClassName='FlatFileIntegrationConnector' AND built-in 'Flat File Import' (without IntegrationID/DriverClassName) are BOTH included in SQL IN scoping
    dataService.LoadRecentRuns.mockResolvedValueOnce([
      {
        RunID: 'RUN-CUSTOM-FF-FAILED',
        CompanyIntegrationID: CUSTOM_1_UUID,
        IntegrationType: 'Custom Label',
        IntegrationName: 'Custom Flat File',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:15:00Z',
        RelativeTime: '45m ago',
        TotalRecords: 9,
        RunByUser: 'Alex Rivera',
      },
      {
        RunID: 'RUN-BUILTIN-FF-FAILED',
        CompanyIntegrationID: BUILTIN_UUID,
        IntegrationType: 'Flat File Import',
        IntegrationName: 'Built-in Flat File',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:15:30Z',
        RelativeTime: '44m ago',
        TotalRecords: 2,
        RunByUser: 'Alex Rivera',
      },
      {
        RunID: 'RUN-OTHER-SAAS',
        CompanyIntegrationID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        IntegrationType: 'HubSpot',
        IntegrationName: 'HubSpot Prod',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:16:00Z',
        RelativeTime: '44m ago',
        TotalRecords: 4,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const customRuns = await host.LoadRecentRunsCallback(20, null);
    expect(customRuns.map(r => r.RunID)).toEqual(['RUN-CUSTOM-FF-FAILED', 'RUN-BUILTIN-FF-FAILED']);
    expect(customRuns[0]?.CanRetry).toBe(true);
    expect(customRuns[1]?.CanRetry).toBe(true);
    // Pass 10 & 11: custom + built-in flat-file connections BOTH appear in SQL IN (validKnownFlatFileIds)
    expect(dataService.LoadRecentRuns).toHaveBeenLastCalledWith(
      20,
      expect.anything(),
      null,
      null,
      [BUILTIN_UUID, CUSTOM_1_UUID]
    );

    // Pass 10 & 11: concurrent mount race — LoadRecentRunsCallback awaits in-flight LoadIntegrationsCallback for BOTH unfiltered AND scoped queries
    const CUSTOM_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    let resolveIntegrationsGate!: (rows: FakeCompanyIntegrationRow[]) => void;
    dataService.LoadCompanyIntegrations.mockImplementationOnce(
      () =>
        new Promise<FakeCompanyIntegrationRow[]>(res => {
          resolveIntegrationsGate = res;
        })
    );
    dataService.LoadRecentRuns.mockResolvedValueOnce([
      {
        RunID: 'RUN-RACE-CUSTOM',
        CompanyIntegrationID: CUSTOM_UUID,
        IntegrationType: 'Custom CSV Label',
        IntegrationName: 'Custom CSV',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:20:00Z',
        RelativeTime: '40m ago',
        TotalRecords: 7,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const integrationsPromise = host.LoadIntegrationsCallback(false);
    const runsPromise = host.LoadRecentRunsCallback(20, null);
    resolveIntegrationsGate([
      {
        ID: CUSTOM_UUID,
        Name: 'Custom CSV',
        Integration: 'Custom CSV Label',
        DriverClassName: 'FlatFileIntegrationConnector',
        IsActive: true,
        Configuration: null,
      },
    ]);
    await integrationsPromise;
    const raceRuns = await runsPromise;
    expect(dataService.LoadRecentRuns).toHaveBeenLastCalledWith(
      20,
      expect.anything(),
      null,
      null,
      [CUSTOM_UUID]
    );
    expect(raceRuns.map(r => r.RunID)).toEqual(['RUN-RACE-CUSTOM']);
    expect(raceRuns[0]?.CanRetry).toBe(true);

    // Pass 11: scoped LoadRecentRunsCallback ALSO awaits in-flight LoadIntegrationsCallback so CanRetry is true for custom connectors
    const CUSTOM_SCOPED_UUID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    let resolveScopedGate!: (rows: FakeCompanyIntegrationRow[]) => void;
    dataService.LoadCompanyIntegrations.mockImplementationOnce(
      () =>
        new Promise<FakeCompanyIntegrationRow[]>(res => {
          resolveScopedGate = res;
        })
    );
    dataService.LoadRecentRuns.mockResolvedValueOnce([
      {
        RunID: 'RUN-SCOPED-CUSTOM',
        CompanyIntegrationID: CUSTOM_SCOPED_UUID,
        IntegrationType: 'Custom Scoped Label',
        IntegrationName: 'Custom Scoped CSV',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:22:00Z',
        RelativeTime: '38m ago',
        TotalRecords: 5,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const scopedIntegPromise = host.LoadIntegrationsCallback(false);
    const scopedRunsPromise = host.LoadRecentRunsCallback(20, CUSTOM_SCOPED_UUID);
    resolveScopedGate([
      {
        ID: CUSTOM_SCOPED_UUID,
        Name: 'Custom Scoped CSV',
        Integration: 'Custom Scoped Label',
        DriverClassName: 'FlatFileIntegrationConnector',
        IsActive: true,
        Configuration: null,
      },
    ]);
    await scopedIntegPromise;
    const scopedCustomRuns = await scopedRunsPromise;
    expect(scopedCustomRuns.map(r => r.RunID)).toEqual(['RUN-SCOPED-CUSTOM']);
    expect(scopedCustomRuns[0]?.CanRetry).toBe(true);

    // Pass 12: shared classifier rejects spoofed non-flat-file DriverClassName AND LoadRecentRunsCallback drains overlapping LoadIntegrationsCallback chains
    const OVERLAP_UUID_1 = 'f1111111-1111-4111-8111-111111111111';
    const OVERLAP_UUID_2 = 'f2222222-2222-4222-8222-222222222222';
    const SPOOF_UUID = 'f3333333-3333-4333-8333-333333333333';
    let resolveLoad1!: (rows: FakeCompanyIntegrationRow[]) => void;
    let resolveLoad2!: (rows: FakeCompanyIntegrationRow[]) => void;
    dataService.LoadCompanyIntegrations
      .mockImplementationOnce(() => new Promise<FakeCompanyIntegrationRow[]>(res => { resolveLoad1 = res; }))
      .mockImplementationOnce(() => new Promise<FakeCompanyIntegrationRow[]>(res => { resolveLoad2 = res; }));
    dataService.LoadRecentRuns.mockResolvedValueOnce([
      {
        RunID: 'RUN-OVERLAP-2',
        CompanyIntegrationID: OVERLAP_UUID_2,
        IntegrationType: 'Custom Label 2',
        IntegrationName: 'Custom 2',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:30:00Z',
        RelativeTime: '30m ago',
        TotalRecords: 3,
        RunByUser: 'Alex Rivera',
      },
      {
        RunID: 'RUN-SPOOF-DENIED',
        CompanyIntegrationID: SPOOF_UUID,
        IntegrationType: 'Flat File Import',
        IntegrationName: 'Spoofed',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:31:00Z',
        RelativeTime: '29m ago',
        TotalRecords: 3,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const p1 = host.LoadIntegrationsCallback(false);
    const p2 = host.LoadIntegrationsCallback(true);
    const overlapRunsPromise = host.LoadRecentRunsCallback(20, null);
    resolveLoad1([
      { ID: OVERLAP_UUID_1, Name: 'Old 1', Integration: 'Custom Label 1', DriverClassName: 'FlatFileIntegrationConnector', IsActive: true, Configuration: null },
    ]);
    await p1;
    // Load 2 is still in flight; LoadRecentRuns must NOT have fired yet with stale data
    resolveLoad2([
      { ID: OVERLAP_UUID_2, Name: 'Custom 2', Integration: 'Custom Label 2', DriverClassName: 'FlatFileIntegrationConnector', IsActive: true, Configuration: null },
      { ID: SPOOF_UUID, Name: 'Spoofed', Integration: 'Flat File Import', DriverClassName: 'SalesforceConnector', IsActive: true, Configuration: null },
    ]);
    await p2;
    const overlapRuns = await overlapRunsPromise;
    expect(dataService.LoadRecentRuns).toHaveBeenLastCalledWith(20, expect.anything(), null, null, [OVERLAP_UUID_2]);
    expect(overlapRuns.map(r => r.RunID)).toEqual(['RUN-OVERLAP-2']);
    expect(overlapRuns[0]?.CanRetry).toBe(true);

    // Scoped query against the spoofed non-flat-file connection returns the row with CanRetry=false
    dataService.LoadRecentRuns.mockResolvedValueOnce([
      {
        RunID: 'RUN-SPOOF-DENIED',
        CompanyIntegrationID: SPOOF_UUID,
        IntegrationType: 'Flat File Import',
        IntegrationName: 'Spoofed',
        Status: 'Failed',
        StatusColor: 'red',
        StartedAt: '2026-12-16T10:31:00Z',
        RelativeTime: '29m ago',
        TotalRecords: 3,
        RunByUser: 'Alex Rivera',
      },
    ]);
    const spoofScopedRuns = await host.LoadRecentRunsCallback(20, SPOOF_UUID);
    expect(spoofScopedRuns.map(r => r.RunID)).toEqual(['RUN-SPOOF-DENIED']);
    expect(spoofScopedRuns[0]?.CanRetry).toBe(false);

    const registeredTools = navigation.SetAgentClientTools.mock.calls.at(-1)?.[1] as Array<{
      Name: string;
      Handler: (p: Record<string, unknown>) => Promise<{ Success: boolean }>;
    }>;
    const switchTool = registeredTools.find(t => t.Name === 'SwitchIntegrationSurface');
    expect(switchTool).toBeDefined();
    await switchTool!.Handler({ surface: 'ConnectorAnalytics' });
    expect(navigation.OpenNavItemByName).toHaveBeenCalledWith('Activity', { queryParams: { view: 'telemetry' } });
  });
});
