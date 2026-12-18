import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { of, Subject } from 'rxjs';
import { ResourceData } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import {
  MJAlertComponent,
  MJButtonDirective,
  MJEmptyStateComponent,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJRefreshButtonComponent,
  MJStatBadgeComponent,
  MJSwitchComponent,
} from '@memberjunction/ng-ui-components';
import {
  ComputeLayoutFingerprint,
  type FlatFileEntityDescriptor,
  type FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';
import {
  Click,
  CreateFakeProvider,
  Query,
  QueryAll,
  RenderComponentFixture,
} from '@memberjunction/ng-test-utils';
import {
  IntegrationDataService,
  type ActivityFeedItem,
} from '../../services/integration-data.service';
import { FlatFileImportWizardComponent } from './flat-file-import-wizard.component';
import {
  FLAT_FILE_SAVED_LAYOUTS_KEY,
  type FlatFileImportExecutionOutcome,
  type FlatFileRunActionRequest,
} from './flat-file-import.helpers';

@Component({ standalone: true, selector: 'mj-loading', template: '' })
class LoadingStub {
  @Input() text = '';
  @Input() size = '';
}

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const WIZARD_CSS_PATH = join(TEST_DIR, 'flat-file-import-wizard.component.css');
/** Maximum component CSS budget enforced for the flat-file import wizard stylesheet (8 KB). */
const MAX_CSS_BYTES = 8192;

const CUSTOMERS_ENTITY: FlatFileEntityDescriptor = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Customers',
  Fields: [
    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
    { Name: 'CustomerCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
    { Name: 'FullName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 150 },
    { Name: 'Email', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, MaxLength: 200 },
  ],
};

const ORDERS_ENTITY: FlatFileEntityDescriptor = {
  ID: '22222222-2222-4222-8222-222222222222',
  Name: 'Orders',
  Fields: [
    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
    { Name: 'OrderNumber', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
    {
      Name: 'CustomerID',
      Type: 'uniqueidentifier',
      AllowsNull: false,
      HasDefault: false,
      IsPrimaryKey: false,
      RelatedEntityID: CUSTOMERS_ENTITY.ID,
      RelatedEntityName: 'Customers',
      RelatedEntityFieldName: 'ID',
    },
    { Name: 'TotalAmount', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
  ],
};

const ORDER_LINES_ENTITY: FlatFileEntityDescriptor = {
  ID: '33333333-3333-4333-8333-333333333333',
  Name: 'Order Lines',
  Fields: [
    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
    {
      Name: 'OrderID',
      Type: 'uniqueidentifier',
      AllowsNull: false,
      HasDefault: false,
      IsPrimaryKey: false,
      RelatedEntityID: ORDERS_ENTITY.ID,
      RelatedEntityName: 'Orders',
      RelatedEntityFieldName: 'ID',
    },
    { Name: 'SKU', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
    { Name: 'LineAmount', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
    { Name: 'LineSequence', Type: 'int', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
  ],
};

const DEFAULT_ENTITIES: FlatFileEntityDescriptor[] = [
  CUSTOMERS_ENTITY,
  ORDERS_ENTITY,
  ORDER_LINES_ENTITY,
];

const DEFAULT_RUNS: ActivityFeedItem[] = [
  {
    RunID: 'RUN-0001-FAILED',
    IntegrationName: 'CSV Flat File Connection',
    Status: 'Failed',
    StatusColor: 'red',
    StartedAt: '2026-12-16T10:00:00Z',
    RelativeTime: '2h ago',
    TotalRecords: 120,
    RunByUser: 'Alex Rivera',
  },
];

function createSavedCustomerLayout(): FlatFileSavedLayout {
  const headers = ['CustomerCode', 'FullName', 'Email'];
  const fp = ComputeLayoutFingerprint(headers, 'customers');
  return {
    LayoutID: 'LAYOUT-CUST-1',
    Name: 'Standard Customers CSV',
    CompanyIntegrationID: 'CI-10000000-0000-4000-8000-000000000001',
    FingerprintHash: fp.Hash,
    NormalizedHeaders: fp.NormalizedHeaders,
    UpdatedAt: '2026-12-10T00:00:00Z',
    UsageCount: 4,
    MappingSpec: {
      Version: '1.0',
      LayoutFingerprintHash: fp.Hash,
      Name: 'Standard Customers CSV',
      RejectOnValidationError: true,
      SaveLayoutForReuse: true,
      EntitySlices: [
        {
          SliceID: 'slice-saved-cust',
          SourceFileName: 'jan_customers.csv',
          SourceSheetName: 'jan_customers',
          TargetEntityName: 'Customers',
          TargetEntityID: CUSTOMERS_ENTITY.ID,
          ExternalKeyColumns: ['CustomerCode'],
          FieldMappings: [
            { SourceColumn: 'CustomerCode', DestinationField: 'CustomerCode', IsKeyField: true, Source: 'saved-layout' },
            { SourceColumn: 'FullName', DestinationField: 'FullName', Source: 'saved-layout' },
            { SourceColumn: 'Email', DestinationField: 'Email', Source: 'saved-layout' },
          ],
        },
      ],
    },
  };
}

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

function createFakeDataService(options?: {
  savedLayouts?: FlatFileSavedLayout[];
  runs?: ActivityFeedItem[];
  runImportResult?: FlatFileImportExecutionOutcome;
}) {
  const configJson = options?.savedLayouts
    ? JSON.stringify({ [FLAT_FILE_SAVED_LAYOUTS_KEY]: options.savedLayouts })
    : null;
  const summaries = [
    {
      Integration: {
        ID: 'CI-10000000-0000-4000-8000-000000000001',
        Name: 'CSV Flat File Connection',
        IsActive: true,
        Configuration: configJson,
      },
      SourceType: null,
      Icon: null,
      LatestRun: null,
      RecentRuns: [],
      StatusColor: 'green',
      RelativeTime: '1h ago',
      TotalRecordsSyncedToday: 0,
      TotalErrors: 0,
      DurationMs: null,
    },
  ];

  const defaultOutcome: FlatFileImportExecutionOutcome = options?.runImportResult ?? {
    Success: true,
    Message: 'Processed: 2, Created: 2, Updated: 0, Skipped: 0, Errors: 0',
    RunID: 'RUN-0002-OK',
    RejectedByPreflight: false,
    DryRunOnly: false,
    RecordsProcessed: 2,
    RecordsCreated: 2,
    RecordsUpdated: 0,
    RecordsSkipped: 0,
    RecordsErrored: 0,
    LayoutSaved: true,
    EntityResults: [
      {
        EntityName: 'Customers',
        Layer: 0,
        RecordsProcessed: 2,
        RecordsCreated: 2,
        RecordsUpdated: 0,
        RecordsSkipped: 0,
        RecordsErrored: 0,
        Success: true,
      },
    ],
    Errors: [],
    DurationMs: 145,
  };

  return {
    Provider: null,
    LoadIntegrationSummaries: vi.fn(async () => summaries),
    LoadRecentRuns: vi.fn(async () => options?.runs ?? DEFAULT_RUNS),
    RunFlatFileImport: vi.fn(async (req: FlatFileRunActionRequest) => ({
      ...defaultOutcome,
      RetryOfRunID: req.RetryOfRunID,
    })),
  };
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function renderWizard(options?: {
  savedLayouts?: FlatFileSavedLayout[];
  runs?: ActivityFeedItem[];
  executeImportFn?: (req: FlatFileRunActionRequest) => Promise<FlatFileImportExecutionOutcome>;
}) {
  const dataService = createFakeDataService({
    savedLayouts: options?.savedLayouts,
    runs: options?.runs,
  });
  const provider = CreateFakeProvider({ currentUser: { Type: 'Owner' }, runViewResults: [] });

  const fixture = RenderComponentFixture(FlatFileImportWizardComponent, {
    imports: [
      CommonModule,
      FormsModule,
      MJAlertComponent,
      MJButtonDirective,
      MJEmptyStateComponent,
      MJPageBodyComponent,
      MJPageHeaderComponent,
      MJPageLayoutComponent,
      MJRefreshButtonComponent,
      MJStatBadgeComponent,
      MJSwitchComponent,
      LoadingStub,
    ],
    declarations: [FlatFileImportWizardComponent],
    providers: [
      { provide: NavigationService, useValue: createFakeNavigation() },
      { provide: IntegrationDataService, useValue: dataService },
    ],
    setup: instance => {
      instance.Provider = provider;
      instance.EntityDescriptors = DEFAULT_ENTITIES;
      if (options?.executeImportFn) {
        instance.ExecuteImportFn = options.executeImportFn;
      }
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
  return { fixture, instance: fixture.componentInstance, dataService };
}

describe('FlatFileImportWizardComponent (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ingests multiple CSV files and renders parsed sheet cards with profiled column types', async () => {
    const { fixture, instance } = await renderWizard();

    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-1,Alice Smith,alice@example.com\nCUST-2,Bob Jones,bob@example.com',
      },
      {
        FileName: 'orders.csv',
        ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-100,CUST-1,$125.50\nORD-101,CUST-2,$49.00',
      },
    ]);
    fixture.detectChanges();

    const cards = QueryAll(fixture, '[data-card="parsed-sheet"]');
    expect(cards).toHaveLength(2);
    expect(instance.ParsedSheets).toHaveLength(2);
    expect(instance.TotalUploadedRows).toBe(4);
    expect(fixture.nativeElement.textContent).toContain('customers.csv');
    expect(fixture.nativeElement.textContent).toContain('orders.csv');
    expect(fixture.nativeElement.textContent).toContain('email');
    expect(fixture.nativeElement.textContent).toContain('currency');
  });

  it('auto-matches a saved layout by header fingerprint and pre-fills mappings', async () => {
    const savedLayout = createSavedCustomerLayout();
    const { fixture, instance } = await renderWizard({ savedLayouts: [savedLayout] });

    // Upload a new file with a different filename but identical normalized column headers
    instance.HandleParsedFiles([
      {
        FileName: 'feb_customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-10,Dana Lee,dana@example.com',
      },
    ]);
    fixture.detectChanges();

    expect(instance.MatchedSavedLayout?.LayoutID).toBe('LAYOUT-CUST-1');
    expect(Query(fixture, '[data-banner="saved-layout-match"]')).not.toBeNull();
    expect(Query(fixture, '[data-badge="saved-layout"]')).not.toBeNull();

    // Advance to Step 2 and verify saved mappings are hydrated and rebound to feb_customers.csv
    Click(fixture, '[data-action="continue-to-mapping"]');
    fixture.detectChanges();

    expect(instance.CurrentStep).toBe(2);
    expect(instance.EditableSlices).toHaveLength(1);
    expect(instance.EditableSlices[0].SourceFileName).toBe('feb_customers.csv');
    expect(instance.EditableSlices[0].TargetEntityName).toBe('Customers');
    const codeMap = instance.EditableSlices[0].ColumnMappings.find(c => c.SourceColumn === 'CustomerCode');
    expect(codeMap?.DestinationField).toBe('CustomerCode');
    expect(codeMap?.IsExternalKey).toBe(true);
    expect(codeMap?.BadgeKind).toBe('saved-layout');
  });

  it('computes multi-entity FK topological load order preview (Layer 1 -> Layer 2)', async () => {
    const { fixture, instance } = await renderWizard();

    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-1,Alice Smith,alice@example.com',
      },
      {
        FileName: 'orders.csv',
        ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-100,CUST-1,99.95',
      },
    ]);
    instance.GoToStep(2);
    fixture.detectChanges();

    const loadOrderEl = Query(fixture, '[data-section="load-order-preview"]');
    expect(loadOrderEl).not.toBeNull();
    expect(instance.LoadOrder.HasCycles).toBe(false);
    expect(instance.LoadOrder.OrderedEntityNames).toEqual(['Customers', 'Orders']);
    expect(Query(fixture, '[data-layer="1"]')?.textContent).toContain('Customers');
    expect(Query(fixture, '[data-layer="2"]')?.textContent).toContain('Orders');
  });

  it('blocks import during pre-flight when required fields or parent keys are missing and unblocks once fixed', async () => {
    const { fixture, instance } = await renderWizard();

    // Row 2 has missing FullName and orders row points to unknown parent CUST-999
    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-1,Alice Smith,alice@example.com\nCUST-2,,missing@example.com',
      },
      {
        FileName: 'orders.csv',
        ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,CUST-999,45.00',
      },
    ]);

    instance.GoToStep(3);
    fixture.detectChanges();

    expect(instance.DryRunReport?.IsValid).toBe(false);
    expect((instance.DryRunReport?.ErrorCount ?? 0)).toBeGreaterThanOrEqual(2);
    expect(instance.CanExecuteImport).toBe(false);
    expect(Query(fixture, '[data-banner="preflight-blocked"]')).not.toBeNull();
    const runBtn = Query(fixture, '[data-action="run-import"]') as HTMLButtonElement | null;
    expect(runBtn?.disabled).toBe(true);

    // Fix the uploaded CSVs and re-run pre-flight
    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-1,Alice Smith,alice@example.com\nCUST-2,Bob Jones,bob@example.com',
      },
      {
        FileName: 'orders.csv',
        ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,CUST-1,45.00',
      },
    ]);
    instance.RunPreflightCheck();
    fixture.detectChanges();

    expect(instance.DryRunReport?.IsValid).toBe(true);
    expect(instance.DryRunReport?.ErrorCount).toBe(0);
    expect(instance.CanExecuteImport).toBe(true);
    expect(Query(fixture, '[data-banner="preflight-blocked"]')).toBeNull();
    expect((Query(fixture, '[data-action="run-import"]') as HTMLButtonElement | null)?.disabled).toBe(false);
  });

  it('reflects grouped-row expansion counts in pre-flight dry-run planned records', async () => {
    const { fixture, instance } = await renderWizard();

    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName\nCUST-1,Alice Smith',
      },
      {
        FileName: 'orders.csv',
        ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,CUST-1,100.00',
      },
      {
        FileName: 'order_lines.csv',
        ContentText: 'LineKey,OrderNumber,SKU,Quantity,LineAmount\nLN-1,ORD-1,WIDGET-A,3,100.00',
      },
    ]);

    // Configure slice for Order Lines with grouped-row expansion
    const lineSlice = instance.EditableSlices.find(s => s.SourceFileName === 'order_lines.csv');
    expect(lineSlice).toBeDefined();
    if (lineSlice) {
      instance.OnSliceEntityChange(lineSlice, 'Order Lines');
      lineSlice.ColumnMappings.forEach(col => {
        col.IsExternalKey = col.SourceColumn === 'LineKey';
        if (col.SourceColumn === 'SKU') col.DestinationField = 'SKU';
        if (col.SourceColumn === 'LineAmount') col.DestinationField = 'LineAmount';
      });
      lineSlice.ReferenceMappings = [
        {
          DestinationField: 'OrderID',
          ParentEntityName: 'Orders',
          SourceParentKeyColumn: 'OrderNumber',
          IsRequired: true,
        },
      ];
      instance.ToggleRowExpansion(lineSlice, true);
      lineSlice.QuantityColumn = 'Quantity';
      lineSlice.SplitAmountColumns = ['LineAmount'];
      lineSlice.SequenceFieldName = 'LineSequence';
    }

    instance.GoToStep(3);
    fixture.detectChanges();

    expect(instance.DryRunReport?.IsValid).toBe(true);
    // 1 input row with Quantity = 3 generates 2 additional expanded rows -> 1 Customer + 1 Order + 3 Order Lines = 5 planned records
    expect(instance.DryRunReport?.ExpandedRecordCount).toBe(2);
    expect(instance.DryRunReport?.TotalPlannedRecords).toBe(5);
    expect(Query(fixture, '[data-kpi="expanded-rows"]')?.textContent?.trim()).toBe('2');
    expect(Query(fixture, '[data-kpi="planned-records"]')?.textContent?.trim()).toBe('5');
  });

  it('executes RunImport and supports idempotent RetryImport passing RetryOfRunID', async () => {
    const capturedRequests: FlatFileRunActionRequest[] = [];
    const customExecutor = vi.fn(async (req: FlatFileRunActionRequest): Promise<FlatFileImportExecutionOutcome> => {
      capturedRequests.push(req);
      const isRetry = Boolean(req.RetryOfRunID);
      return {
        Success: true,
        Message: isRetry
          ? 'Processed: 2, Created: 0, Updated: 0, Skipped: 2, Errors: 0'
          : 'Processed: 2, Created: 2, Updated: 0, Skipped: 0, Errors: 0',
        RunID: isRetry ? 'RUN-0003-RETRY' : 'RUN-0002-OK',
        RetryOfRunID: req.RetryOfRunID,
        RejectedByPreflight: false,
        DryRunOnly: false,
        RecordsProcessed: 2,
        RecordsCreated: isRetry ? 0 : 2,
        RecordsUpdated: 0,
        RecordsSkipped: isRetry ? 2 : 0,
        RecordsErrored: 0,
        LayoutSaved: true,
        EntityResults: [
          {
            EntityName: 'Customers',
            Layer: 0,
            RecordsProcessed: 2,
            RecordsCreated: isRetry ? 0 : 2,
            RecordsUpdated: 0,
            RecordsSkipped: isRetry ? 2 : 0,
            RecordsErrored: 0,
            Success: true,
          },
        ],
        Errors: [],
        DurationMs: 80,
      };
    });

    const { fixture, instance, dataService } = await renderWizard({ executeImportFn: customExecutor });

    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-1,Alice Smith,alice@example.com\nCUST-2,Bob Jones,bob@example.com',
      },
    ]);
    instance.GoToStep(3);
    fixture.detectChanges();

    // Execute initial import
    await instance.RunImport();
    fixture.detectChanges();

    expect(customExecutor).toHaveBeenCalledTimes(1);
    expect(capturedRequests[0].CompanyIntegrationID).toBe('CI-10000000-0000-4000-8000-000000000001');
    expect(capturedRequests[0].RetryOfRunID).toBeUndefined();
    expect(instance.CurrentStep).toBe(4);
    expect(Query(fixture, '[data-outcome="created"]')?.textContent?.trim()).toBe('2');

    // Click Retry Import on the failed historical run row
    Click(fixture, '[data-run-id="RUN-0001-FAILED"] [data-action="retry-import"]');
    await settle();
    fixture.detectChanges();

    expect(customExecutor).toHaveBeenCalledTimes(2);
    expect(capturedRequests[1].RetryOfRunID).toBe('RUN-0001-FAILED');
    expect(Query(fixture, '[data-outcome="skipped"]')?.textContent?.trim()).toBe('2');
    expect(dataService.LoadRecentRuns).toHaveBeenCalled();
  });

  it('uses only semantic design tokens with zero hardcoded colors, primitives, or .mj-btn overrides', () => {
    const css = readFileSync(WIZARD_CSS_PATH, 'utf8');
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(MAX_CSS_BYTES);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\bhsla?\(/i);
    expect(css).not.toMatch(/--mj-color-/);
    expect(css).not.toMatch(/\.mj-btn(?![a-zA-Z0-9_-])/);
    expect(css).toContain('var(--mj-bg-surface)');
    expect(css).toContain('var(--mj-brand-primary)');
  });
});
