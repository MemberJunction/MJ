import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ComputeLayoutFingerprint,
  ParseDelimitedText,
  ParseFlatFileActionResult,
  ParseFlatFilePreviewActionResult,
  type FlatFileEntityDescriptor,
  type FlatFileImportExecutionOutcome,
  type FlatFilePreviewActionOutcome,
  type FlatFilePreviewActionRequest,
  type FlatFileRunActionRequest,
  type FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';
import {
  ClearOverlayContainers,
  Click,
  CreateFakeProvider,
  OverlayQueryAll,
  Query,
  QueryAll,
  RenderComponentFixture,
} from '@memberjunction/ng-test-utils';
import { FlatFileImportWizardWidgetComponent } from './flat-file-import-wizard.component';
import {
  BuildActionFilesPayload,
  BuildEditableSlicesFromSavedLayout,
  BuildEditableSlicesFromSuggestions,
  BuildMappingSpecFromEditableSlices,
  BuildSheetKey,
  FLAT_FILE_SAVED_LAYOUTS_KEY,
  FLAT_FILE_INTEGRATION_ID,
  IsRetryableFlatFileRunStatus,
  MergeAiSuggestionsIntoSlices,
  ReadSavedLayoutsFromConfig,
  SanitizeSliceDomId,
  type FlatFileIntegrationOption,
  type FlatFileRecentRunSummary,
  type FlatFileStorageUploadResult,
  type FlatFileUploadedSource,
} from './flat-file-import.helpers';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const WIZARD_CSS_PATH = join(TEST_DIR, 'flat-file-import-wizard.component.css');
const WIZARD_HTML_PATH = join(TEST_DIR, 'flat-file-import-wizard.component.html');
/** Maximum component CSS budget enforced for the flat-file import wizard stylesheet (MJExplorer 6 KB anyComponentStyle budget). */
const MAX_CSS_BYTES = 6144;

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

const DEFAULT_INTEGRATION_ID = 'CI-10000000-0000-4000-8000-000000000001';

const DEFAULT_RUNS: FlatFileRecentRunSummary[] = [
  {
    RunID: 'RUN-0001-FAILED',
    IntegrationName: 'CSV Flat File Connection',
    Status: 'Failed',
    StatusColor: 'error',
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
    CompanyIntegrationID: DEFAULT_INTEGRATION_ID,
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

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function renderWidget(options?: {
  integrations?: FlatFileIntegrationOption[];
  savedLayouts?: FlatFileSavedLayout[];
  runs?: FlatFileRecentRunSummary[];
  companyIntegrationID?: string | null;
  showIntegrationPicker?: boolean;
  targetEntityNames?: string[] | null;
  uploadFileToStorageFn?: (file: File) => Promise<FlatFileStorageUploadResult>;
  previewImportFn?: (req: FlatFilePreviewActionRequest) => Promise<FlatFilePreviewActionOutcome>;
  executeImportFn?: (req: FlatFileRunActionRequest) => Promise<FlatFileImportExecutionOutcome>;
}) {
  const configJson = options?.savedLayouts
    ? JSON.stringify({ [FLAT_FILE_SAVED_LAYOUTS_KEY]: options.savedLayouts })
    : null;
  const integrations: FlatFileIntegrationOption[] = options?.integrations ?? [
    {
      ID: DEFAULT_INTEGRATION_ID,
      Name: 'CSV Flat File Connection',
      IsActive: true,
      Configuration: configJson,
    },
  ];
  const loadIntegrations = vi.fn(async () => integrations);
  const loadRecentRuns = vi.fn(async () => options?.runs ?? DEFAULT_RUNS);
  const provider = CreateFakeProvider({ currentUser: { Type: 'Owner' }, runViewResults: [] });

  const fixture = RenderComponentFixture(FlatFileImportWizardWidgetComponent, {
    imports: [FlatFileImportWizardWidgetComponent],
    setup: instance => {
      instance.Provider = provider;
      instance.EntityDescriptors = DEFAULT_ENTITIES;
      instance.LoadIntegrationsFn = loadIntegrations;
      instance.LoadRecentRunsFn = loadRecentRuns;
      if (options?.companyIntegrationID !== undefined) {
        instance.CompanyIntegrationID = options.companyIntegrationID;
      }
      if (options?.showIntegrationPicker !== undefined) {
        instance.ShowIntegrationPicker = options.showIntegrationPicker;
      }
      if (options?.targetEntityNames !== undefined) {
        instance.TargetEntityNames = options.targetEntityNames;
      }
      if (options?.uploadFileToStorageFn) {
        instance.UploadFileToStorageFn = options.uploadFileToStorageFn;
      }
      if (options?.previewImportFn) {
        instance.PreviewImportFn = options.previewImportFn;
      }
      if (options?.executeImportFn) {
        instance.ExecuteImportFn = options.executeImportFn;
      }
    },
  });

  await settle();
  fixture.detectChanges();
  return { fixture, instance: fixture.componentInstance, loadIntegrations, loadRecentRuns };
}

describe('FlatFileImportWizardWidgetComponent (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    ClearOverlayContainers();
  });

  it('ingests multiple CSV files and renders parsed sheet cards with profiled column types', async () => {
    const { fixture, instance } = await renderWidget();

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
    const { fixture, instance } = await renderWidget({ savedLayouts: [savedLayout] });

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
    const { fixture, instance } = await renderWidget();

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
    const { fixture, instance } = await renderWidget();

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
    expect(instance.DryRunReport?.ErrorCount ?? 0).toBeGreaterThanOrEqual(2);
    expect(instance.CanExecuteImport).toBe(false);
    expect(Query(fixture, '[data-banner="preflight-blocked"]')).not.toBeNull();
    const runBtn = Query(fixture, '[data-action="run-import"]') as HTMLButtonElement | null;
    expect(runBtn?.disabled).toBe(true);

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
    const { fixture, instance } = await renderWidget();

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
    expect(instance.DryRunReport?.ExpandedRecordCount).toBe(2);
    expect(instance.DryRunReport?.TotalPlannedRecords).toBe(5);
    expect(Query(fixture, '[data-kpi="expanded-rows"]')?.textContent?.trim()).toBe('2');
    expect(Query(fixture, '[data-kpi="planned-records"]')?.textContent?.trim()).toBe('5');
  });

  it('executes RunImport, emits ImportCompleted, and supports idempotent RetryImport passing RetryOfRunID', async () => {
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

    const { fixture, instance, loadRecentRuns } = await renderWidget({ executeImportFn: customExecutor });
    const completedSpy = vi.fn();
    instance.ImportCompleted.subscribe(completedSpy);

    instance.HandleParsedFiles([
      {
        FileName: 'customers.csv',
        ContentText: 'CustomerCode,FullName,Email\nCUST-1,Alice Smith,alice@example.com\nCUST-2,Bob Jones,bob@example.com',
      },
    ]);
    instance.GoToStep(3);
    fixture.detectChanges();

    await instance.RunImport();
    fixture.detectChanges();

    expect(customExecutor).toHaveBeenCalledTimes(1);
    expect(capturedRequests[0].CompanyIntegrationID).toBe(DEFAULT_INTEGRATION_ID);
    expect(capturedRequests[0].RetryOfRunID).toBeUndefined();
    expect(completedSpy).toHaveBeenCalledTimes(1);
    expect(instance.CurrentStep).toBe(4);
    expect(Query(fixture, '[data-outcome="created"]')?.textContent?.trim()).toBe('2');

    // Clicking Retry queues the retry safely and routes to Step 3 for confirmation before executing
    Click(fixture, '[data-run-id="RUN-0001-FAILED"] [data-action="retry-import"]');
    await settle();
    fixture.detectChanges();

    expect(customExecutor).toHaveBeenCalledTimes(1);
    expect(instance.ActiveRetryRunID).toBe('RUN-0001-FAILED');
    expect(instance.RetryBanner).toContain('RUN-0001-FAILED');
    expect(instance.CurrentStep).toBe(3);
    expect(instance.DryRunReport?.IsValid).toBe(true);

    // Confirming Run Import executes idempotently with RetryOfRunID forwarded
    await instance.RunImport();
    fixture.detectChanges();

    expect(customExecutor).toHaveBeenCalledTimes(2);
    expect(capturedRequests[1].RetryOfRunID).toBe('RUN-0001-FAILED');
    expect(Query(fixture, '[data-outcome="skipped"]')?.textContent?.trim()).toBe('2');
    expect(loadRecentRuns).toHaveBeenCalled();
  });

  it('constrains AvailableEntities when TargetEntityNames is provided and hides picker when ShowIntegrationPicker is false', async () => {
    const { fixture, instance } = await renderWidget({
      companyIntegrationID: DEFAULT_INTEGRATION_ID,
      showIntegrationPicker: false,
      targetEntityNames: ['Customers'],
    });

    expect(instance.SelectedIntegrationID).toBe(DEFAULT_INTEGRATION_ID);
    expect(instance.AvailableEntities.map(e => e.Name)).toEqual(['Customers']);
    expect(Query(fixture, `#${instance.InstanceIdPrefix}integration-select`)).toBeNull();
  });

  it('uploads files via UploadFileToStorageFn and sends StoragePath instead of inline bytes to RunImport', async () => {
    const capturedRequests: FlatFileRunActionRequest[] = [];
    const uploadFn = vi.fn(async (file: File): Promise<FlatFileStorageUploadResult> => ({
      StoragePath: `flat-file-imports/tenant-a/${file.name}`,
      StorageAccountID: 'ACC-1111-2222-3333-444444444444',
    }));
    const executor = vi.fn(async (req: FlatFileRunActionRequest): Promise<FlatFileImportExecutionOutcome> => {
      capturedRequests.push(req);
      return {
        Success: true,
        Message: 'ok',
        RunID: 'RUN-STORAGE-1',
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
        DurationMs: 40,
      };
    });

    const { fixture, instance } = await renderWidget({
      uploadFileToStorageFn: uploadFn,
      executeImportFn: executor,
    });

    const csvFile = new File(
      ['CustomerCode,FullName,Email\nCUST-7,Grace Hopper,grace@example.com'],
      'customers.csv',
      { type: 'text/csv' }
    );
    await instance.OnFilesSelected([csvFile]);
    instance.GoToStep(3);
    fixture.detectChanges();

    await instance.RunImport();
    fixture.detectChanges();

    expect(uploadFn).toHaveBeenCalledTimes(1);
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0].Files[0].StoragePath).toBe('flat-file-imports/tenant-a/customers.csv');
    expect(capturedRequests[0].Files[0].StorageAccountID).toBe('ACC-1111-2222-3333-444444444444');
    expect(capturedRequests[0].Files[0].ContentText).toBeUndefined();
    expect(capturedRequests[0].Files[0].ContentBase64).toBeUndefined();
  });

  it('requests server AI column suggestions via PreviewImportFn and applies them in Step 2', async () => {
    const capturedPreviewRequests: FlatFilePreviewActionRequest[] = [];
    const previewFn = vi.fn(async (req: FlatFilePreviewActionRequest): Promise<FlatFilePreviewActionOutcome> => {
      capturedPreviewRequests.push(req);
      return {
        Success: true,
        Message: 'Suggested 3 columns via AI',
        MatchedSavedLayout: null,
        Suggestions: [
          {
            SourceFileName: 'opaque_export.csv',
            SourceSheetName: 'opaque_export',
            SourceColumn: 'col_a',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'CustomerCode',
            Confidence: 0.94,
            MatchedBy: 'ai',
            Rationale: 'Identifier pattern matches CustomerCode',
          },
          {
            SourceFileName: 'opaque_export.csv',
            SourceSheetName: 'opaque_export',
            SourceColumn: 'col_b',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'FullName',
            Confidence: 0.91,
            MatchedBy: 'ai',
            Rationale: 'Person names match FullName',
          },
          {
            SourceFileName: 'opaque_export.csv',
            SourceSheetName: 'opaque_export',
            SourceColumn: 'col_c',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'Email',
            Confidence: 0.98,
            MatchedBy: 'ai',
            Rationale: 'Email values match Email',
          },
        ],
      };
    });

    const { fixture, instance } = await renderWidget({ previewImportFn: previewFn });
    instance.HandleParsedFiles([
      {
        FileName: 'opaque_export.csv',
        ContentText: 'col_a,col_b,col_c\nCUST-50,Ada Lovelace,ada@example.com',
      },
    ]);
    instance.GoToStep(2);
    fixture.detectChanges();

    Click(fixture, '[data-action="suggest-with-ai"]');
    await settle();
    fixture.detectChanges();

    expect(previewFn).toHaveBeenCalledTimes(1);
    expect(capturedPreviewRequests[0].UseAiSuggestions).toBe(true);
    expect(instance.EditableSlices).toHaveLength(1);
    expect(instance.EditableSlices[0].TargetEntityName).toBe('Customers');
    const colAMap = instance.EditableSlices[0].ColumnMappings.find(c => c.SourceColumn === 'col_a');
    expect(colAMap?.DestinationField).toBe('CustomerCode');
    expect(colAMap?.BadgeKind).toBe('ai');
    expect(instance.GetBadgeLabel('ai')).toBe('AI Suggested');
    expect(colAMap?.Rationale).toContain('CustomerCode');
  });

  it('preserves TransformPipelineJson, clears stale slice refs on entity change, renders Step 4 errors, hides Retry on Success, and checks rgba()', async () => {
    const saved = createSavedCustomerLayout();
    saved.MappingSpec.EntitySlices[0].FieldMappings[1].TransformPipelineJson = JSON.stringify([
      { Type: 'trim', Config: {}, OnError: 'Fail' },
    ]);
    const roundTripped = ReadSavedLayoutsFromConfig(
      JSON.stringify({ [FLAT_FILE_SAVED_LAYOUTS_KEY]: [saved] })
    );
    expect(roundTripped[0].MappingSpec.EntitySlices[0].FieldMappings[1].TransformPipelineJson).toContain('trim');

    const { fixture, instance } = await renderWidget({
      runs: [
        {
          RunID: 'RUN-OK',
          IntegrationName: 'CSV Flat File Connection',
          Status: 'Success',
          StatusColor: 'success',
          RelativeTime: '1h ago',
          TotalRecords: 5,
          RunByUser: 'Tester',
        },
        ...DEFAULT_RUNS,
      ],
    });
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount\nO1,C1,10.00' },
    ]);
    const slice = instance.EditableSlices[0];
    slice.ReferenceMappings = [
      { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustomerCode', IsRequired: true },
    ];
    slice.SequenceFieldName = 'LineSequence';
    instance.OnSliceEntityChange(slice, 'Customers');
    expect(slice.ReferenceMappings).toEqual([]);
    expect(slice.SequenceFieldName).toBe('');

    instance.LastImportResult = {
      Success: false,
      Message: '1 error',
      RejectedByPreflight: false,
      DryRunOnly: false,
      RecordsProcessed: 2,
      RecordsCreated: 1,
      RecordsUpdated: 0,
      RecordsSkipped: 0,
      RecordsErrored: 1,
      LayoutSaved: false,
      EntityResults: [],
      Errors: [
        { EntityName: 'Customers', ExternalID: 'C2', SourceRowNumber: 3, ErrorCode: 'WRITE_ERROR', ErrorMessage: 'Duplicate email' },
      ],
      DurationMs: 10,
    };
    instance.GoToStep(4);
    fixture.detectChanges();

    expect(Query(fixture, '[data-list="import-errors"]')?.textContent).toContain('Duplicate email');
    expect(Query(fixture, '[data-run-id="RUN-OK"] [data-action="retry-import"]')).toBeNull();
    expect(Query(fixture, '[data-run-id="RUN-0001-FAILED"] [data-action="retry-import"]')).not.toBeNull();
  });

  it('uses only semantic design tokens with zero hardcoded colors, primitives, or .mj-btn overrides', () => {
    const css = readFileSync(WIZARD_CSS_PATH, 'utf8');
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(MAX_CSS_BYTES);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\(/i);
    expect(css).not.toMatch(/\bhsla?\(/i);
    expect(css).not.toMatch(/--mj-color-/);
    expect(css).not.toMatch(/\.mj-btn(?![a-zA-Z0-9_-])/);
    expect(css).toContain('var(--mj-bg-surface)');
    expect(css).toContain('var(--mj-brand-primary)');
    expect(css).toContain('var(--mj-shadow-sm)');
    for (const color of ['success', 'error', 'warning', 'info', 'muted']) {
      expect(css).toContain(`.status-badge--${color}`);
    }
  });

  it('clears queued retry on alert dismiss or ClearAllFiles, appends new AI entity slices, and zips duplicate file names by index', async () => {
    const uploadedRefs: File[] = [];
    const { instance } = await renderWidget({
      uploadFileToStorageFn: async file => {
        uploadedRefs.push(file);
        return { StoragePath: `imports/${uploadedRefs.length}-${file.name}` };
      },
    });

    await instance.RetryImport('RUN-0001-FAILED');
    expect(instance.ActiveRetryRunID).toBe('RUN-0001-FAILED');
    expect(instance.RetryBanner).toContain('RUN-0001-FAILED');
    instance.OnRetryBannerDismissed();
    expect(instance.ActiveRetryRunID).toBeNull();
    expect(instance.RetryBanner).toBeNull();

    await instance.RetryImport('RUN-0001-FAILED');
    instance.ClearAllFiles();
    expect(instance.ActiveRetryRunID).toBeNull();

    // Duplicate file names deduplicate BEFORE storage upload (keeping last, zero orphan), while distinct files upload by index
    const file1 = new File(['CustomerCode,FullName\nC1,Alice'], 'dup.csv', { type: 'text/csv' });
    const file2 = new File(['CustomerCode,FullName\nC2,Bob'], 'dup.csv', { type: 'text/csv' });
    await instance.OnFilesSelected([file1, file2]);
    expect(uploadedRefs).toHaveLength(1);
    expect(uploadedRefs[0]).toBe(file2);

    uploadedRefs.length = 0;
    const fileA = new File(['CustomerCode,FullName\nC1,Alice'], 'a.csv', { type: 'text/csv' });
    const fileB = new File(['CustomerCode,FullName\nC2,Bob'], 'b.csv', { type: 'text/csv' });
    await instance.OnFilesSelected([fileA, fileB]);
    expect(uploadedRefs).toHaveLength(2);
    expect(uploadedRefs[0]).toBe(fileA);
    expect(uploadedRefs[1]).toBe(fileB);

    // MergeAiSuggestionsIntoSlices keeps user customization AND adds AI slices for new entities
    instance.HandleParsedFiles([
      { FileName: 'combo.csv', ContentText: 'CustomerCode,FullName,OrderNumber\nC1,Alice,O1' },
    ]);
    instance.EditableSlices[0].ColumnMappings[0].BadgeKind = 'manual';
    instance.PreviewImportFn = async () => ({
      Success: true,
      Message: 'ok',
      MatchedSavedLayout: null,
      Suggestions: [
        {
          SourceFileName: 'combo.csv',
          SourceSheetName: 'combo',
          SourceColumn: 'OrderNumber',
          SuggestedEntityName: 'Orders',
          SuggestedFieldName: 'OrderNumber',
          Confidence: 0.9,
          Rationale: 'New child entity',
          MatchedBy: 'ai',
        },
      ],
    });
    await instance.RequestAiSuggestions();
    expect(instance.EditableSlices.some(s => s.TargetEntityName === 'Orders')).toBe(true);
    expect(instance.EditableSlices[0].ColumnMappings[0].BadgeKind).toBe('manual');
  });

  it('rebinds renamed multi-file saved layouts, preserves slice options & Step 2 edits, cleans stale slice state, merges multi-slice refs, and samples large inline AI previews', async () => {
    const custFp = ComputeLayoutFingerprint(['CustomerCode', 'FullName', 'Email'], 'jan_customers');
    const multiSavedLayout: FlatFileSavedLayout = {
      LayoutID: 'LAYOUT-MULTI-MONTHLY',
      Name: 'Monthly Customers & Orders',
      CompanyIntegrationID: DEFAULT_INTEGRATION_ID,
      FingerprintHash: custFp.Hash,
      NormalizedHeaders: custFp.NormalizedHeaders,
      UpdatedAt: '2026-01-31T00:00:00Z',
      UsageCount: 3,
      MappingSpec: {
        Version: '1.0',
        LayoutFingerprintHash: custFp.Hash,
        Name: 'Monthly Customers & Orders',
        RejectOnValidationError: true,
        EntitySlices: [
          {
            SliceID: 's-cust',
            SourceFileName: 'jan_customers.csv',
            SourceSheetName: 'jan_customers',
            TargetEntityName: 'Customers',
            ExternalKeyColumns: ['CustomerCode'],
            FieldMappings: [
              { SourceColumn: 'CustomerCode', DestinationField: 'CustomerCode', DefaultValue: 'UNKNOWN' },
              { SourceColumn: 'FullName', DestinationField: 'FullName' },
              { SourceColumn: 'Email', DestinationField: 'Email' },
            ],
          },
          {
            SliceID: 's-ord',
            SourceFileName: 'jan_orders.csv',
            SourceSheetName: 'jan_orders',
            TargetEntityName: 'Orders',
            ExternalKeyColumns: ['OrderNumber'],
            FieldMappings: [
              { SourceColumn: 'OrderNumber', DestinationField: 'OrderNumber' },
              { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
            ],
            ReferenceMappings: [
              { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustomerCode', IsRequired: true },
            ],
            RowExpansion: {
              QuantityColumn: 'Qty',
              SplitAmountColumns: ['TotalAmount'],
              MaxExpansionPerRow: 50,
              ExternalIdSuffixFormat: '-item-{n}',
            },
          },
        ],
      },
    };

    const { instance } = await renderWidget({
      savedLayouts: [multiSavedLayout],
    });

    // 1. Renamed multi-file uploads rebind BOTH slices and pass pre-flight cleanly
    instance.HandleParsedFiles([
      { FileName: 'feb_customers.csv', ContentText: 'CustomerCode,FullName,Email\nC1,Alice,alice@example.com' },
      { FileName: 'feb_orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount,Qty\nO1,C1,100.00,2' },
    ]);
    expect(instance.MatchedSavedLayout?.LayoutID).toBe('LAYOUT-MULTI-MONTHLY');
    expect(instance.EditableSlices.map(s => s.SourceFileName)).toEqual(['feb_customers.csv', 'feb_orders.csv']);
    expect(instance.ParsedSheets.every(s => instance.IsSheetMatchedBySavedLayout(s))).toBe(true);

    // 2. Round-trip preserves DefaultValue, MaxExpansionPerRow, and ExternalIdSuffixFormat
    const builtSlices = BuildEditableSlicesFromSavedLayout(
      multiSavedLayout,
      instance.ParsedSheets,
      DEFAULT_ENTITIES
    );
    const rebuiltSpec = BuildMappingSpecFromEditableSlices(builtSlices, instance.ParsedSheets, 'Monthly', true, true);
    expect(rebuiltSpec.EntitySlices[0].FieldMappings[0].DefaultValue).toBe('UNKNOWN');
    expect(rebuiltSpec.EntitySlices[1].RowExpansion?.MaxExpansionPerRow).toBe(50);
    expect(rebuiltSpec.EntitySlices[1].RowExpansion?.ExternalIdSuffixFormat).toBe('-item-{n}');

    const dryRun = instance.RunPreflightCheck();
    expect(dryRun?.IsValid).toBe(true);
    expect(dryRun?.Issues.some(i => i.Code === 'MISSING_SOURCE_SHEET')).toBe(false);

    // 3. Adding a new file preserves customized Step 2 slices from existing files
    instance.ClearAllFiles();
    instance.HandleParsedFiles([
      { FileName: 'custom_customers.csv', ContentText: 'CustA,NameA\nC1,Alice' },
    ]);
    instance.OnColumnDestinationChange(
      instance.EditableSlices[0],
      instance.EditableSlices[0].ColumnMappings[0],
      'CustomerCode'
    );
    instance.HandleParsedFiles([
      { FileName: 'extra_orders.csv', ContentText: 'OrderNumber,TotalAmount\nO1,25.00' },
    ]);
    const custSlice = instance.EditableSlices.find(s => s.SourceFileName === 'custom_customers.csv');
    expect(custSlice?.ColumnMappings[0].DestinationField).toBe('CustomerCode');
    expect(custSlice?.ColumnMappings[0].BadgeKind).toBe('manual');
    expect(instance.EditableSlices.some(s => s.SourceFileName === 'extra_orders.csv')).toBe(true);

    // 4. OnSliceSheetChange clears ReferenceMappings; OnSliceEntityChange clears stale Rationale/Confidence & excludes FK fields
    const ordSlice = instance.EditableSlices.find(s => s.SourceFileName === 'extra_orders.csv')!;
    ordSlice.ReferenceMappings = [
      { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'OrderNumber', IsRequired: true },
    ];
    instance.OnSliceSheetChange(ordSlice, BuildSheetKey('custom_customers.csv', 'custom_customers'));
    expect(ordSlice.ReferenceMappings).toEqual([]);

    instance.HandleParsedFiles([
      { FileName: 'fk_test.csv', ContentText: 'CustomerID,MysteryCol,OrderNumber\nC1,abc,O1' },
    ]);
    const fkSlice = instance.EditableSlices.find(s => s.SourceFileName === 'fk_test.csv')!;
    fkSlice.ColumnMappings[1].Confidence = 0.88;
    fkSlice.ColumnMappings[1].Rationale = 'Old rationale';
    instance.OnSliceEntityChange(fkSlice, 'Orders');
    // CustomerID is an FK field -> must NOT be auto-mapped as a plain FieldMapping
    expect(fkSlice.ColumnMappings.find(m => m.SourceColumn === 'CustomerID')?.DestinationField).toBe('');
    // MysteryCol is unmapped -> stale Confidence & Rationale cleared
    expect(fkSlice.ColumnMappings.find(m => m.SourceColumn === 'MysteryCol')?.Confidence).toBeUndefined();
    expect(fkSlice.ColumnMappings.find(m => m.SourceColumn === 'MysteryCol')?.Rationale).toBeUndefined();

    // 5. Multiple slices targeting the same entity merge ReferenceMappings into LoadOrder
    instance.ClearAllFiles();
    instance.HandleParsedFiles([
      { FileName: 'customers.csv', ContentText: 'CustomerCode,FullName\nC1,Alice' },
      { FileName: 'lines_a.csv', ContentText: 'SKU,LineAmount\nSKU1,10' },
      { FileName: 'lines_b.csv', ContentText: 'SKU,CustomerCode\nSKU2,C1' },
    ]);
    instance.EditableSlices[0].TargetEntityName = 'Customers';
    instance.EditableSlices[1].TargetEntityName = 'Order Lines';
    instance.EditableSlices[1].ReferenceMappings = [];
    instance.EditableSlices[2].TargetEntityName = 'Order Lines';
    instance.EditableSlices[2].ReferenceMappings = [
      { DestinationField: 'DirectCustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustomerCode', IsRequired: false },
    ];
    instance.OnReferenceChanged();
    const custOrderIdx = instance.LoadOrder.OrderedEntityNames.indexOf('Customers');
    const linesOrderIdx = instance.LoadOrder.OrderedEntityNames.indexOf('Order Lines');
    expect(custOrderIdx).toBeGreaterThanOrEqual(0);
    expect(linesOrderIdx).toBeGreaterThan(custOrderIdx);

    // 6. BuildActionFilesPayload with SampleRowsOnly downsamples >16 KB inline CSV to <=25 data rows
    const manyRows = ['CustomerCode,FullName,Email'];
    for (let i = 1; i <= 400; i++) {
      manyRows.push(`CUST-${i},Customer Number ${i} With Extra Padding,customer${i}@example.com`);
    }
    const bigCsv = manyRows.join('\n');
    expect(bigCsv.length).toBeGreaterThan(16_384);
    instance.ClearAllFiles();
    instance.HandleParsedFiles([{ FileName: 'big.csv', ContentText: bigCsv }]);
    const uploadedBig: FlatFileUploadedSource[] = instance.UploadedFiles;
    const sampled = BuildActionFilesPayload(uploadedBig, { SampleRowsOnly: true });
    const full = BuildActionFilesPayload(uploadedBig);
    expect(sampled[0].ContentText!.split('\n')).toHaveLength(26); // 1 header + 25 sample rows
    expect(full[0].ContentText!.length).toBe(bigCsv.length);
  });

  it('handles GraphQL CopyScalarsAndArrays output wire format, preserves Step 2 edits across integration selection, keeps partial saved-layout sheets, caps DOM issues, and protects retry/AI isolation', async () => {
    // 1. Live GraphQL wire contract: ActionResolver emits numeric-keyed plain objects via CopyScalarsAndArrays
    const previewWirePayload = {
      '0': {
        Name: 'SuggestionsJSON',
        Type: 'Output',
        Value: JSON.stringify({
          MatchedSavedLayout: null,
          Suggestions: [
            {
              SourceFileName: 'a.csv',
              SourceSheetName: 'a',
              SourceColumn: 'EmailAddr',
              SuggestedEntityName: 'Customers',
              SuggestedFieldName: 'Email',
              Confidence: 0.92,
              MatchedBy: 'ai',
              Rationale: 'Email field',
            },
          ],
        }),
      },
    };
    const parsedPreview = ParseFlatFilePreviewActionResult(true, 'ok', previewWirePayload);
    expect(parsedPreview.Suggestions).toHaveLength(1);
    expect(parsedPreview.Suggestions[0].SuggestedFieldName).toBe('Email');

    const runWirePayload = {
      '0': { Name: 'RecordsCreated', Type: 'Output', Value: 7 },
      '1': {
        Name: 'ImportResultJSON',
        Type: 'Output',
        Value: JSON.stringify({
          Success: true,
          RunID: 'RUN-WIRE-1',
          RecordsProcessed: 7,
          RecordsCreated: 7,
          RecordsUpdated: 0,
          RecordsSkipped: 0,
          RecordsErrored: 0,
          LayoutSaved: true,
          EntityResults: [],
          Errors: [],
          DurationMs: 25,
        }),
      },
    };
    const parsedRun = ParseFlatFileActionResult(true, 'done', runWirePayload);
    expect(parsedRun.RunID).toBe('RUN-WIRE-1');
    expect(parsedRun.RecordsCreated).toBe(7);
    expect(parsedRun.LayoutSaved).toBe(true);

    // 2. "Completed with Errors" is retryable; "Success" is not
    expect(IsRetryableFlatFileRunStatus('Completed with Errors')).toBe(true);
    expect(IsRetryableFlatFileRunStatus('Failed')).toBe(true);
    expect(IsRetryableFlatFileRunStatus('Success')).toBe(false);

    // 3. Large XLSX SampleRowsOnly emits per-sheet 25-row CSV samples instead of multi-MB base64
    const largeXlsxSource: FlatFileUploadedSource = {
      FileName: 'big.xlsx',
      Format: 'xlsx',
      SizeBytes: 500_000,
      ContentBase64: 'A'.repeat(20_000),
      Sheets: [
        {
          FileName: 'big.xlsx',
          SheetName: 'Customers',
          Format: 'xlsx',
          Headers: ['CustomerCode', 'FullName'],
          Rows: Array.from({ length: 60 }, (_, idx) => ({ CustomerCode: `C${idx}`, FullName: `Name ${idx}` })),
          Columns: [],
          RowCount: 60,
          Fingerprint: ComputeLayoutFingerprint(['CustomerCode', 'FullName'], 'Customers'),
        },
        {
          FileName: 'big.xlsx',
          SheetName: 'Orders',
          Format: 'xlsx',
          Headers: ['OrderNumber', 'TotalAmount'],
          Rows: [{ OrderNumber: 'O1', TotalAmount: 10 }],
          Columns: [],
          RowCount: 1,
          Fingerprint: ComputeLayoutFingerprint(['OrderNumber', 'TotalAmount'], 'Orders'),
        },
      ],
    };
    const sampledXlsx = BuildActionFilesPayload([largeXlsxSource], { SampleRowsOnly: true });
    expect(sampledXlsx).toHaveLength(2);
    expect(sampledXlsx[0].Format).toBe('csv');
    expect(sampledXlsx[0].SheetName).toBe('Customers');
    expect(sampledXlsx[0].ContentBase64).toBeUndefined();
    expect(sampledXlsx[0].ContentText?.split('\n')).toHaveLength(26);
    expect(sampledXlsx[1].SheetName).toBe('Orders');

    // 4. Partial saved-layout match retains uncovered sheets + allocates unique SliceIDs
    const custOnlyLayout = createSavedCustomerLayout();
    custOnlyLayout.MappingSpec.EntitySlices[0].SliceID = 'slice-1';
    const { fixture, instance, loadIntegrations } = await renderWidget({
      savedLayouts: [custOnlyLayout],
      previewImportFn: async () => ({
        Success: true,
        Message: 'ok',
        MatchedSavedLayout: null,
        Suggestions: [
          {
            SourceColumn: 'CustomerID',
            SuggestedEntityName: 'Orders',
            SuggestedFieldName: 'CustomerID', // FK field must be ignored by MergeAiSuggestionsIntoSlices
            Confidence: 0.99,
            MatchedBy: 'ai',
            Rationale: 'FK',
          },
          {
            SourceColumn: 'OrderNumber',
            SuggestedEntityName: 'Orders',
            SuggestedFieldName: 'OrderNumber',
            Confidence: 0.95,
            MatchedBy: 'ai',
            Rationale: 'Order key',
          },
        ],
      }),
    });

    instance.HandleParsedFiles([
      { FileName: 'feb_customers.csv', ContentText: 'CustomerCode,FullName,Email\nC1,Alice,alice@example.com' },
      { FileName: 'feb_orders.csv', ContentText: 'OrderNumber,CustomerID,TotalAmount\nO1,C1,55.00' },
    ]);
    expect(instance.EditableSlices.map(s => s.SourceFileName).sort()).toEqual([
      'feb_customers.csv',
      'feb_orders.csv',
    ]);
    instance.AddEntitySlice();
    const sliceIds = instance.EditableSlices.map(s => s.SliceID);
    expect(new Set(sliceIds).size).toBe(sliceIds.length);

    // 5. MergeAiSuggestionsIntoSlices ignores FK field suggestions and handles unscoped suggestions
    const orderSlice = instance.EditableSlices.find(s => s.SourceFileName === 'feb_orders.csv')!;
    const merged = MergeAiSuggestionsIntoSlices(
      [orderSlice],
      instance.ParsedSheets,
      [
        {
          SourceColumn: 'CustomerID',
          SuggestedEntityName: 'Orders',
          SuggestedFieldName: 'CustomerID',
          Confidence: 0.99,
          MatchedBy: 'ai',
          Rationale: 'FK',
        },
        {
          SourceColumn: 'TotalAmount',
          SuggestedEntityName: 'Orders',
          SuggestedFieldName: 'TotalAmount',
          Confidence: 0.95,
          MatchedBy: 'ai',
          Rationale: 'Amount',
        },
      ],
      DEFAULT_ENTITIES,
      true
    );
    expect(merged[0].ColumnMappings.find(c => c.SourceColumn === 'CustomerID')?.DestinationField).toBe('');
    expect(merged[0].ColumnMappings.find(c => c.SourceColumn === 'TotalAmount')?.DestinationField).toBe('TotalAmount');

    // 6. SelectIntegration preserves customized Step 2 mappings when leaving Preview-Only Mode on Step 3
    instance.ClearAllFiles();
    instance.SelectIntegration(null);
    instance.HandleParsedFiles([{ FileName: 'custom.csv', ContentText: 'Col1,Col2\nC1,Alice' }]);
    const customSlice = instance.EditableSlices[0];
    instance.OnSliceEntityChange(customSlice, 'Customers');
    instance.OnColumnDestinationChange(customSlice, customSlice.ColumnMappings[0], 'CustomerCode');
    instance.OnColumnDestinationChange(customSlice, customSlice.ColumnMappings[1], 'FullName');
    instance.GoToStep(3);
    instance.SelectIntegration(DEFAULT_INTEGRATION_ID);
    expect(instance.EditableSlices[0].ColumnMappings[0].DestinationField).toBe('CustomerCode');
    expect(instance.EditableSlices[0].ColumnMappings[0].BadgeKind).toBe('manual');

    // 7. AI suggestion banner does not clobber RetryBanner or invisibly latch ActiveRetryRunID
    await instance.RetryImport('RUN-0001-FAILED');
    await instance.RequestAiSuggestions();
    expect(instance.RetryBanner).toContain('RUN-0001-FAILED');
    expect(instance.ActiveRetryRunID).toBe('RUN-0001-FAILED');
    instance.OnInfoBannerDismissed();
    expect(instance.ActiveRetryRunID).toBe('RUN-0001-FAILED');
    instance.CancelQueuedRetry();
    expect(instance.ActiveRetryRunID).toBeNull();
    expect(instance.RetryBanner).toBeNull();

    // 8. AvailableIntegrations filters out SaaS / inactive connections
    instance.Summaries = [
      { ID: 'saas-1', Name: 'HubSpot Prod', IntegrationTypeName: 'HubSpot', IsActive: true, Configuration: null },
      { ID: 'ff-inactive', Name: 'Old CSV', IntegrationTypeName: 'Flat File Import', IsActive: false, Configuration: null },
      { ID: DEFAULT_INTEGRATION_ID, Name: 'Active CSV', IntegrationTypeName: 'Flat File Import', IsActive: true, Configuration: null },
    ];
    expect(instance.AvailableIntegrations.map(i => i.ID)).toEqual([DEFAULT_INTEGRATION_ID]);

    // 9. Step 3 caps DOM-rendered validation issues at MaxDisplayedIssues (200)
    const badRows = ['CustomerCode,FullName'];
    for (let i = 0; i < 230; i++) {
      badRows.push(`C-${i},`);
    }
    instance.ClearAllFiles();
    instance.HandleParsedFiles([{ FileName: 'many_errors.csv', ContentText: badRows.join('\n') }]);
    instance.GoToStep(3);
    fixture.detectChanges();
    expect(instance.GetFilteredIssues().length).toBeGreaterThan(200);
    expect(instance.GetVisibleIssues()).toHaveLength(200);
    expect(QueryAll(fixture, '[data-list="validation-issues"] .issue-row')).toHaveLength(200);
    expect(Query(fixture, '[data-notice="issues-truncated"]')).not.toBeNull();

    // 10. LayoutSaved: true triggers forced integration/layout refresh
    instance.ClearAllFiles();
    instance.HandleParsedFiles([{ FileName: 'ok.csv', ContentText: 'CustomerCode,FullName\nC1,Alice' }]);
    instance.GoToStep(3);
    loadIntegrations.mockClear();
    instance.ExecuteImportFn = async () => ({
      Success: true,
      Message: 'ok',
      RunID: 'RUN-SAVED',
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
      DurationMs: 10,
    });
    await instance.RunImport();
    expect(loadIntegrations).toHaveBeenCalledWith(true);
  });

  it('covers Pass 5 fixes (part 1): CSS :host/6KB budget, picker DOM visibility, AI deadlock reset, and LoadInitialData resilience', async () => {
    const css = readFileSync(WIZARD_CSS_PATH, 'utf8');
    expect(css).toContain(':host{display:block;height:100%}');
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThanOrEqual(6144);

    let resolveAi!: (outcome: FlatFilePreviewActionOutcome) => void;
    const hangingAi = vi.fn(
      () =>
        new Promise<FlatFilePreviewActionOutcome>(res => {
          resolveAi = res;
        })
    );
    const { fixture, instance } = await renderWidget({ showIntegrationPicker: true, previewImportFn: hangingAi });
    expect(Query(fixture, `#${instance.InstanceIdPrefix}integration-select`)).not.toBeNull();

    // Mid-flight SelectIntegration resets IsSuggestingWithAi (no permanent deadlock)
    instance.HandleParsedFiles([{ FileName: 'customers.csv', ContentText: 'CustomerCode,FullName\nC1,Alice' }]);
    const aiPromise = instance.RequestAiSuggestions();
    expect(instance.IsSuggestingWithAi).toBe(true);
    instance.SelectIntegration(null);
    expect(instance.IsSuggestingWithAi).toBe(false);
    resolveAi({ Success: true, Message: 'late', MatchedSavedLayout: null, Suggestions: [] });
    await aiPromise;
    expect(instance.IsSuggestingWithAi).toBe(false);

    // LoadInitialData preserves AvailableEntities and Summaries when LoadRecentRunsFn fails
    instance.LoadRecentRunsFn = vi.fn(async () => {
      throw new Error('history timeout');
    });
    await instance.LoadInitialData();
    expect(instance.AvailableEntities.length).toBeGreaterThan(0);
    expect(instance.Summaries.length).toBeGreaterThan(0);
    expect(instance.ErrorMessage).toContain('history timeout');
  });

  it('covers Pass 5 fixes (part 2): TargetEntityNames parent/self-ref lookups, OnReferenceFieldChange, and 0-key record-map skip', async () => {
    const selfCategoryEntity: FlatFileEntityDescriptor = {
      ID: '44444444-4444-4444-8444-444444444444',
      Name: 'Categories',
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
        { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
        { Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, RelatedEntityID: '44444444-4444-4444-8444-444444444444', RelatedEntityName: 'Categories' },
      ],
    };
    const parentLookupSpy = vi.fn(async () => new Map([['Customers', new Set(['cust-99'])]]));
    const { instance } = await renderWidget({ targetEntityNames: ['Orders'] });
    instance.EntityDescriptors = [...DEFAULT_ENTITIES, selfCategoryEntity];
    instance.TargetEntityNames = ['Orders'];
    instance.LoadExistingParentKeysFn = parentLookupSpy;
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,CUST-99,50.00' },
    ]);
    const orderSlice = instance.EditableSlices[0];
    expect(instance.GetAvailableParentEntities(orderSlice)).toContain('Customers');
    instance.AddReferenceMapping(orderSlice);
    orderSlice.ReferenceMappings[0].SourceParentKeyColumn = 'CustomerCode';
    await instance.RevalidatePreflight();
    expect(parentLookupSpy).toHaveBeenCalledTimes(1);
    expect(instance.DryRunReport?.IsValid).toBe(true);

    // Self-ref entity appears in GetAvailableParentEntities and OnReferenceFieldChange syncs ParentEntityName & IsRequired
    instance.TargetEntityNames = ['Categories', 'Orders'];
    instance.ClearAllFiles();
    instance.HandleParsedFiles([{ FileName: 'cats.csv', ContentText: 'Code,ParentCode\nA,\n' }]);
    const catSlice = instance.EditableSlices[0];
    instance.OnSliceEntityChange(catSlice, 'Categories');
    expect(instance.GetAvailableParentEntities(catSlice)).toContain('Categories');
    instance.AddReferenceMapping(catSlice);
    catSlice.ReferenceMappings[0].ParentEntityName = '';
    catSlice.ReferenceMappings[0].IsRequired = true;
    instance.OnReferenceFieldChange(catSlice, catSlice.ReferenceMappings[0], 'ParentID');
    expect(catSlice.ReferenceMappings[0].ParentEntityName).toBe('Categories');
    expect(catSlice.ReferenceMappings[0].IsRequired).toBe(false);

    // All-blank optional parent reference column skips remote record-map query (totalReferencedKeys === 0)
    parentLookupSpy.mockClear();
    catSlice.ReferenceMappings[0].SourceParentKeyColumn = 'ParentCode';
    await instance.RevalidatePreflight();
    expect(parentLookupSpy).not.toHaveBeenCalled();
  });

  it('covers Pass 5 fixes (part 3): SelectIntegration layout switching, uncovered heuristics, RetryImport Step 2 routing, and partial MergeAiSuggestionsIntoSlices', async () => {
    const layoutB = createSavedCustomerLayout();
    layoutB.LayoutID = 'LAYOUT-B';
    layoutB.Name = 'Integration B Customers';
    const { instance } = await renderWidget({ savedLayouts: [] });
    instance.Summaries = [
      { ID: DEFAULT_INTEGRATION_ID, Name: 'CSV A', IntegrationTypeName: 'Flat File Import', IsActive: true, Configuration: null },
      { ID: 'CI-20000000-0000-4000-8000-000000000002', Name: 'CSV B', IntegrationTypeName: 'Flat File Import', IsActive: true, Configuration: JSON.stringify({ [FLAT_FILE_SAVED_LAYOUTS_KEY]: [layoutB] }) },
    ];
    instance.HandleParsedFiles([
      { FileName: 'customers.csv', ContentText: 'CustomerCode,FullName,Email\nC1,Alice,a@example.com' },
    ]);
    expect(instance.MatchedSavedLayout).toBeNull();
    instance.SelectIntegration('CI-20000000-0000-4000-8000-000000000002');
    expect(instance.MatchedSavedLayout?.LayoutID).toBe('LAYOUT-B');

    // Adding a 2nd file after saved layout matched still computes heuristic mappings for the uncovered Orders sheet
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,TotalAmount\nORD-1,99.00' },
    ]);
    const ordersSlice = instance.EditableSlices.find(s => s.SourceFileName === 'orders.csv');
    expect(ordersSlice?.TargetEntityName).toBe('Orders');

    // MergeAiSuggestionsIntoSlices matches partial sheet-scoped suggestions and replaces unmapped placeholder slices
    const unmappedSheet = instance.ParsedSheets.find(s => s.FileName === 'orders.csv')!;
    const mergedPartial = MergeAiSuggestionsIntoSlices(
      [
        {
          SliceID: 's-empty',
          SourceFileName: 'orders.csv',
          SourceSheetName: 'orders',
          TargetEntityName: '',
          ColumnMappings: unmappedSheet.Columns.map(c => ({
            SourceColumn: c.Name,
            InferredType: c.InferredType,
            SampleValue: '',
            DestinationField: '',
            IsExternalKey: false,
            BadgeKind: 'unmapped',
          })),
          ReferenceMappings: [],
          ExpansionEnabled: false,
          QuantityColumn: '',
          SplitAmountColumns: [],
          SequenceFieldName: '',
        },
      ],
      [unmappedSheet],
      [
        {
          SourceFileName: 'orders.csv',
          SourceColumn: 'OrderNumber',
          SuggestedEntityName: 'Orders',
          SuggestedFieldName: 'OrderNumber',
          Confidence: 0.92,
          Rationale: 'AI match',
          MatchedBy: 'ai',
        },
      ],
      DEFAULT_ENTITIES,
      true
    );
    expect(mergedPartial).toHaveLength(1);
    expect(mergedPartial[0].TargetEntityName).toBe('Orders');

    // RetryImport routes to Step 2 when uploaded file has unmapped slice, and preserves ActiveRetryRunID on RejectedByPreflight
    instance.ClearAllFiles();
    instance.HandleParsedFiles([{ FileName: 'unknown.csv', ContentText: 'Foo,Bar\n1,2' }]);
    instance.EditableSlices[0].TargetEntityName = '';
    await instance.RetryImport('RUN-0001-FAILED');
    expect(instance.CurrentStep).toBe(2);
    expect(instance.ActiveRetryRunID).toBe('RUN-0001-FAILED');

    instance.ClearAllFiles();
    instance.HandleParsedFiles([{ FileName: 'customers.csv', ContentText: 'CustomerCode,FullName\nC1,Alice' }]);
    await instance.RetryImport('RUN-0001-FAILED');
    instance.ExecuteImportFn = async () => ({
      Success: false,
      Message: 'Server preflight failed',
      RejectedByPreflight: true,
      DryRunOnly: false,
      RecordsProcessed: 0,
      RecordsCreated: 0,
      RecordsUpdated: 0,
      RecordsSkipped: 0,
      RecordsErrored: 0,
      LayoutSaved: false,
      EntityResults: [],
      Errors: [],
      DurationMs: 1,
    });
    await instance.RunImport();
    expect(instance.ActiveRetryRunID).toBe('RUN-0001-FAILED');
  });

  it('covers Pass 6 fixes (part 1): partial saved-layout FK wiring, AI bypass & edit preservation, MergeAiSuggestionsIntoSlices blank guard, and file extension allowlist', async () => {
    const custLayout = createSavedCustomerLayout();
    const previewRequests: FlatFilePreviewActionRequest[] = [];
    const { instance } = await renderWidget({
      savedLayouts: [custLayout],
      previewImportFn: async req => {
        previewRequests.push(req);
        return {
          Success: true,
          Message: 'ok',
          MatchedSavedLayout: custLayout,
          Suggestions: [
            {
              SourceFileName: 'feb_orders.csv',
              SourceSheetName: 'feb_orders',
              SourceColumn: 'TotalAmount',
              SuggestedEntityName: 'Orders',
              SuggestedFieldName: 'TotalAmount',
              Confidence: 0.93,
              Rationale: 'AI total amount',
              MatchedBy: 'ai',
            },
          ],
        };
      },
    });

    // 1. Partial saved layout (Customers) + uncovered child file (Orders with CustomerCode) must NOT
    // spawn a duplicate Customers slice on feb_orders.csv and MUST auto-wire Orders.CustomerID -> Customers
    instance.HandleParsedFiles([
      { FileName: 'feb_customers.csv', ContentText: 'CustomerCode,FullName,Email\nC1,Alice,a@example.com' },
      { FileName: 'feb_orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,C1,42.50' },
    ]);
    const ordersSlices = instance.EditableSlices.filter(s => s.SourceFileName === 'feb_orders.csv');
    expect(ordersSlices).toHaveLength(1);
    expect(ordersSlices[0].TargetEntityName).toBe('Orders');
    expect(ordersSlices[0].ReferenceMappings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          DestinationField: 'CustomerID',
          ParentEntityName: 'Customers',
          SourceParentKeyColumn: 'CustomerCode',
        }),
      ])
    );
    expect(instance.LoadOrder.OrderedEntityNames).toEqual(['Customers', 'Orders']);

    // 2. RequestAiSuggestions omits CompanyIntegrationID when a saved layout is already active
    // and preserves manual Step 2 edits + custom LayoutName even if the server returns MatchedSavedLayout
    instance.OnLayoutNameChanged('My Custom Monthly Layout');
    instance.OnColumnDestinationChange(
      ordersSlices[0],
      ordersSlices[0].ColumnMappings.find(m => m.SourceColumn === 'OrderNumber')!,
      'OrderNumber'
    );
    await instance.RequestAiSuggestions();
    expect(previewRequests).toHaveLength(1);
    expect(previewRequests[0].CompanyIntegrationID).toBeUndefined();
    expect(instance.LayoutName).toBe('My Custom Monthly Layout');
    expect(
      instance.EditableSlices.find(s => s.SourceFileName === 'feb_orders.csv')
        ?.ColumnMappings.find(m => m.SourceColumn === 'OrderNumber')?.BadgeKind
    ).toBe('manual');

    // 3. MergeAiSuggestionsIntoSlices skips blank placeholder slices on partial AI append and auto-wires FKs
    const existingCustSlice = instance.EditableSlices.find(s => s.TargetEntityName === 'Customers')!;
    const mergedWithNewOrder = MergeAiSuggestionsIntoSlices(
      [existingCustSlice],
      instance.ParsedSheets,
      [
        {
          SourceFileName: 'feb_orders.csv',
          SourceSheetName: 'feb_orders',
          SourceColumn: 'OrderNumber',
          SuggestedEntityName: 'Orders',
          SuggestedFieldName: 'OrderNumber',
          Confidence: 0.94,
          Rationale: 'AI order key',
          MatchedBy: 'ai',
        },
      ],
      DEFAULT_ENTITIES,
      true
    );
    expect(mergedWithNewOrder.every(s => s.TargetEntityName.trim().length > 0)).toBe(true);
    const appendedOrder = mergedWithNewOrder.find(s => s.TargetEntityName === 'Orders');
    expect(appendedOrder).toBeDefined();
    expect(appendedOrder?.ReferenceMappings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ DestinationField: 'CustomerID', ParentEntityName: 'Customers' }),
      ])
    );

    // 4. OnFilesSelected rejects unsupported file extensions cleanly
    const pdfFile = new File(['%PDF-1.7'], 'invoice.pdf', { type: 'application/pdf' });
    await instance.OnFilesSelected([pdfFile]);
    expect(instance.ErrorMessage).toContain('Unsupported file type');
  });

  it('covers Pass 6 fixes (part 2): Cancelled retry, cross-connection retry guard, transport failure Step 3 retention, Step 4 Back-to-Mapping fallback, and CSS hover specificity', async () => {
    expect(IsRetryableFlatFileRunStatus('Cancelled')).toBe(true);
    expect(IsRetryableFlatFileRunStatus('Canceled')).toBe(true);

    const css = readFileSync(WIZARD_CSS_PATH, 'utf8');
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThanOrEqual(MAX_CSS_BYTES);
    expect(css).toContain('.stepper-item.stepper-item--active:hover:not(:disabled)');
    expect(css).not.toContain('.filter-pill');

    const OTHER_INTEGRATION_ID = 'CI-20000000-0000-4000-8000-000000000002';
    const executeSpy = vi.fn(
      async (): Promise<FlatFileImportExecutionOutcome> => ({
        Success: false,
        Message: 'Gateway timeout before run creation',
        RejectedByPreflight: false,
        DryRunOnly: false,
        RecordsProcessed: 0,
        RecordsCreated: 0,
        RecordsUpdated: 0,
        RecordsSkipped: 0,
        RecordsErrored: 0,
        LayoutSaved: false,
        EntityResults: [],
        Errors: [],
        DurationMs: 0,
      })
    );

    const runs: FlatFileRecentRunSummary[] = [
      {
        RunID: 'RUN-OTHER-CONN',
        CompanyIntegrationID: OTHER_INTEGRATION_ID,
        IntegrationName: 'Flat File Import',
        Status: 'Cancelled',
        StatusColor: 'warning',
        RelativeTime: '10m ago',
        TotalRecords: 5,
        RunByUser: 'Alex Rivera',
      },
      {
        RunID: 'RUN-SAME-CONN',
        CompanyIntegrationID: DEFAULT_INTEGRATION_ID,
        IntegrationName: 'Flat File Import',
        Status: 'Failed',
        StatusColor: 'error',
        RelativeTime: '1h ago',
        TotalRecords: 3,
        RunByUser: 'Alex Rivera',
      },
    ];

    const { fixture, instance } = await renderWidget({
      runs,
      executeImportFn: executeSpy,
    });
    instance.Summaries = [
      { ID: DEFAULT_INTEGRATION_ID, Name: 'CSV Alpha', IntegrationTypeName: 'Flat File Import', IsActive: true, Configuration: null },
      { ID: OTHER_INTEGRATION_ID, Name: 'CSV Beta', IntegrationTypeName: 'Flat File Import', IsActive: true, Configuration: null },
    ];
    expect(instance.GetRunConnectionLabel(runs[0])).toBe('CSV Beta');

    // 1. Mismatched-connection retry warns even with 0 uploaded files and blocks RunImport until switched or cancelled
    await instance.RetryImport('RUN-OTHER-CONN');
    expect(instance.ActiveRetryRunID).toBe('RUN-OTHER-CONN');
    expect(instance.ActiveRetryIntegrationID).toBe(OTHER_INTEGRATION_ID);
    expect(instance.RetryBanner).toContain('CSV Beta');

    instance.HandleParsedFiles([{ FileName: 'customers.csv', ContentText: 'CustomerCode,FullName\nC1,Alice' }]);
    instance.GoToStep(3);
    const blocked = await instance.RunImport();
    expect(blocked).toBeNull();
    expect(executeSpy).not.toHaveBeenCalled();
    expect(instance.ErrorMessage).toContain('CSV Beta');

    // 2. Transport/pre-run failure (Success: false, no RunID, 0 writes) stays on Step 3 and retains ActiveRetryRunID
    await instance.RetryImport('RUN-SAME-CONN');
    expect(instance.CurrentStep).toBe(3);
    await instance.RunImport();
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(instance.CurrentStep).toBe(3);
    expect(instance.ActiveRetryRunID).toBe('RUN-SAME-CONN');
    expect(instance.ErrorMessage).toContain('Gateway timeout');

    // 3. Step 4 renders "Back to Mapping" when Step 3 is not reachable
    instance.EditableSlices[0].TargetEntityName = '';
    instance.CurrentStep = 4;
    fixture.detectChanges();
    expect(instance.IsStepReachable(3)).toBe(false);
    expect(instance.IsStepReachable(2)).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Back to Mapping');
  });

  it('never allows retry on In Progress runs and preserves explicitly cleared columns across Suggest with AI', async () => {
    expect(IsRetryableFlatFileRunStatus('In Progress')).toBe(false);
    expect(IsRetryableFlatFileRunStatus('Queued')).toBe(false);
    expect(IsRetryableFlatFileRunStatus('Pending')).toBe(false);

    const { instance } = await renderWidget({
      previewImportFn: async () => ({
        Success: true,
        Message: 'ok',
        MatchedSavedLayout: null,
        Suggestions: [
          {
            SourceFileName: 'customers.csv',
            SourceSheetName: 'customers',
            SourceColumn: 'Email',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'Email',
            Confidence: 0.96,
            Rationale: 'Email address',
            MatchedBy: 'ai',
          },
          {
            SourceFileName: 'customers.csv',
            SourceSheetName: 'customers',
            SourceColumn: 'FullName',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'FullName',
            Confidence: 0.95,
            Rationale: 'Full name',
            MatchedBy: 'ai',
          },
        ],
      }),
    });

    instance.HandleParsedFiles([
      { FileName: 'customers.csv', ContentText: 'CustomerCode,FullName,Email\nC1,Alice,a@example.com' },
    ]);
    const slice = instance.EditableSlices[0];
    const emailMap = slice.ColumnMappings.find(m => m.SourceColumn === 'Email')!;
    // User explicitly clears Email mapping — Suggest with AI must respect that opt-out
    instance.OnColumnDestinationChange(slice, emailMap, '');
    expect(emailMap.ManuallyCleared).toBe(true);

    await instance.RequestAiSuggestions();
    const afterAiEmail = instance.EditableSlices[0].ColumnMappings.find(m => m.SourceColumn === 'Email')!;
    expect(afterAiEmail.DestinationField).toBe('');
    expect(afterAiEmail.ManuallyCleared).toBe(true);
  });

  it('defers out-of-batch parent reference checks on lookup failure so CanExecuteImport stays unblocked and reacts to post-init CompanyIntegrationID changes', async () => {
    const OTHER_CI = 'CI-20000000-0000-4000-8000-000000000002';
    const { instance } = await renderWidget({ targetEntityNames: ['Orders'] });
    instance.Summaries = [
      { ID: DEFAULT_INTEGRATION_ID, Name: 'CSV One', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
      { ID: OTHER_CI, Name: 'CSV Two', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
      { ID: 'CI-SAAS-SPOOF', Name: 'Flat File Import (HubSpot)', IntegrationID: '99999999-9999-4999-8999-999999999999', IsActive: true, Configuration: null },
    ];
    // Strict IntegrationID/ClassName filtering excludes spoofed display names
    expect(instance.AvailableIntegrations.map(i => i.ID)).toEqual([DEFAULT_INTEGRATION_ID, OTHER_CI]);

    // Changing @Input() CompanyIntegrationID after ngOnInit updates SelectedIntegrationID
    instance.CompanyIntegrationID = OTHER_CI;
    expect(instance.SelectedIntegrationID).toBe(OTHER_CI);

    // When LoadExistingParentKeysFn rejects, fail-soft downgrades out-of-batch parent checks to warnings
    // so CanExecuteImport stays true and server validates strictly before writing
    instance.EntityDescriptors = DEFAULT_ENTITIES;
    instance.TargetEntityNames = ['Orders'];
    instance.LoadExistingParentKeysFn = vi.fn(async () => {
      throw new Error('network blip');
    });
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,CUST-EXISTING,45.00' },
    ]);
    const ordSlice = instance.EditableSlices[0];
    instance.AddReferenceMapping(ordSlice);
    ordSlice.ReferenceMappings[0].SourceParentKeyColumn = 'CustomerCode';

    await instance.RevalidatePreflight();
    expect(instance.DryRunReport?.IsValid).toBe(true);
    expect(instance.DryRunReport?.Issues.some(i => i.Code === 'DEFERRED_PARENT_REFERENCE_CHECK' && i.Severity === 'warning')).toBe(true);
    expect(instance.CanExecuteImport).toBe(true);
  });

  it('extends BaseAngularComponent and uses mj-dropdown and mj-filter-chip with zero raw <select> elements', async () => {
    const html = readFileSync(WIZARD_HTML_PATH, 'utf8');
    expect(html).not.toMatch(/<select\b/i);
    expect((html.match(/<mj-dropdown\b/g) ?? []).length).toBe(9);
    expect((html.match(/<mj-filter-chip\b/g) ?? []).length).toBe(3);

    const SECOND_CI = 'CI-20000000-0000-4000-8000-000000000002';
    const { fixture, instance } = await renderWidget({
      integrations: [
        { ID: DEFAULT_INTEGRATION_ID, Name: 'CSV One', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
        { ID: SECOND_CI, Name: 'CSV Two', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
      ],
    });

    // Inherits @Input() Provider and ProviderToUse from BaseAngularComponent
    expect(instance).toBeInstanceOf(BaseAngularComponent);
    expect(instance.ProviderToUse).toBe(instance.Provider);

    // Header Connection picker renders as <mj-dropdown> and updates SelectedIntegrationID via overlay selection
    const connectionTrigger = Query(fixture, `#${instance.InstanceIdPrefix}integration-select`) as HTMLElement | null;
    expect(connectionTrigger).not.toBeNull();
    expect(connectionTrigger?.getAttribute('role')).toBe('combobox');
    connectionTrigger!.click();
    fixture.detectChanges();
    const options = OverlayQueryAll('.mj-dropdown-option');
    const secondOption = options.find(el => el.textContent?.trim() === 'CSV Two') as HTMLElement | undefined;
    expect(secondOption).toBeDefined();
    secondOption!.click();
    fixture.detectChanges();
    expect(instance.SelectedIntegrationID).toBe(SECOND_CI);

    // Step 2 renders <mj-dropdown> controls for sheet, entity, columns, parent refs, and expansion with zero <select>s
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount,Qty\nORD-1,C1,45.00,2' },
    ]);
    const slice = instance.EditableSlices[0];
    instance.AddReferenceMapping(slice);
    instance.ToggleRowExpansion(slice, true);
    instance.GoToStep(2);
    fixture.detectChanges();
    expect(QueryAll(fixture, 'select').length).toBe(0);
    const expectedDropdownCount =
      1 +
      instance.EditableSlices.reduce(
        (sum, s) =>
          sum + 2 + s.ColumnMappings.length + s.ReferenceMappings.length * 3 + (s.ExpansionEnabled ? 2 : 0),
        0
      );
    expect(QueryAll(fixture, 'mj-dropdown').length).toBe(expectedDropdownCount);

    // Step 3 renders 3 <mj-filter-chip> controls and clicking them updates ValidationFilter
    instance.GoToStep(3);
    fixture.detectChanges();
    const chipButtons = QueryAll(fixture, 'mj-filter-chip button.mj-filter-chip') as HTMLElement[];
    expect(chipButtons.length).toBe(3);
    chipButtons[1].click(); // Errors
    fixture.detectChanges();
    expect(instance.ValidationFilter).toBe('error');
    chipButtons[2].click(); // Warnings
    fixture.detectChanges();
    expect(instance.ValidationFilter).toBe('warning');
    chipButtons[0].click(); // All
    fixture.detectChanges();
    expect(instance.ValidationFilter).toBe('all');
  });

  it('covers Pass 8 UI fixes: exact chip counts & truncation notices, dedicated DeferredParentValidationNotice, ManuallyCleared reset on entity switch, null/Step-3 CompanyIntegrationID reactivity, canonical UUID selection, SliceID dedup/sanitization, and non-flat-file run cross-check', async () => {
    const CI_UPPER = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const CI_OTHER = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
    const CI_NON_FF = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';
    const { fixture, instance } = await renderWidget({
      integrations: [
        { ID: CI_UPPER, Name: 'CSV One', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
        { ID: CI_OTHER, Name: 'CSV Two', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
        { ID: CI_NON_FF, Name: 'Salesforce Prod', IntegrationID: '99999999-9999-4999-8999-999999999999', IsActive: true, Configuration: null },
      ],
    });
    instance.LoadExistingParentKeysFn = async () => {
      throw new Error('simulated parent lookup outage');
    };

    // 1. SelectIntegration canonicalizes lowercase UUID to match option casing in Summaries
    instance.SelectIntegration(CI_UPPER.toLowerCase());
    expect(instance.SelectedIntegrationID).toBe(CI_UPPER);

    // 2. IsRunRetryable rejects non-flat-file connection runs even if CanRetry was omitted
    expect(
      instance.IsRunRetryable({
        RunID: 'RUN-SF-1',
        CompanyIntegrationID: CI_NON_FF,
        IntegrationName: 'Salesforce Prod',
        Status: 'Failed',
        StatusColor: 'error',
        TotalRecords: 5,
        RelativeTime: '1m ago',
        RunByUser: 'Admin',
      })
    ).toBe(false);

    // 3. OnSliceEntityChange clears ManuallyCleared on column mappings
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,CustomerCode,TotalAmount\nORD-1,C1,10.00' },
    ]);
    const slice = instance.EditableSlices[0];
    instance.OnColumnDestinationChange(slice, slice.ColumnMappings[0], '');
    expect(slice.ColumnMappings[0].ManuallyCleared).toBe(true);
    instance.OnSliceEntityChange(slice, 'Customers');
    expect(slice.ColumnMappings[0].ManuallyCleared).toBe(false);

    // 4. Dedicated DeferredParentValidationNotice renders in Step 3 even when InfoBanner is already occupied
    instance.OnSliceEntityChange(slice, 'Orders');
    slice.ReferenceMappings = [
      { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustomerCode', IsRequired: true },
    ];
    instance.InfoBanner = 'Existing AI suggestion notice';
    instance.GoToStep(3);
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(instance.DeferredParentValidationNotice).toMatch(/server will re-validate/i);
    expect(Query(fixture, '[data-banner="deferred-parent-validation"]')).not.toBeNull();
    expect(instance.InfoBanner).toBe('Existing AI suggestion notice');

    // 5. Exact All chip count & truncation notice when TruncatedIssueCount > 0 (including empty filtered bucket)
    instance.DryRunReport = {
      IsValid: false,
      TotalInputRows: 500,
      TotalPlannedRecords: 500,
      ExpandedRecordCount: 0,
      DeduplicatedCount: 0,
      ErrorCount: 120,
      WarningCount: 40,
      TruncatedIssueCount: 159,
      LoadOrder: instance.LoadOrder,
      PerEntityCounts: [{ EntityName: 'Orders', Layer: 0, RecordCount: 500, ErrorCount: 120 }],
      Issues: [
        {
          Severity: 'error',
          Code: 'MISSING_REQUIRED_FIELD',
          Message: 'Missing field',
          FileName: 'orders.csv',
          SheetName: 'orders',
          RowNumber: 2,
          EntityName: 'Orders',
        },
      ],
    };
    instance.SetValidationFilter('all');
    fixture.detectChanges();
    expect(instance.TotalDryRunIssueCount).toBe(160);
    const allChipCount = Query(fixture, 'mj-filter-chip .mj-filter-chip-count')?.textContent?.trim();
    expect(allChipCount).toContain('160');
    expect(Query(fixture, '[data-notice="issues-truncated"]')?.textContent).toContain('159 omitted');

    instance.SetValidationFilter('warning');
    fixture.detectChanges();
    expect(Query(fixture, '[data-notice="issues-truncated"]')?.textContent).toContain('40 matching issue(s) were omitted');

    // 6. Reactive @Input() CompanyIntegrationID on Step 3 re-runs preflight instead of blanking Step 3, and setting null clears SelectedIntegrationID
    instance.CompanyIntegrationID = CI_OTHER;
    fixture.detectChanges();
    expect(instance.SelectedIntegrationID).toBe(CI_OTHER);
    expect(instance.DryRunReport).not.toBeNull();

    instance.CompanyIntegrationID = null;
    fixture.detectChanges();
    expect(instance.SelectedIntegrationID).toBeNull();

    // 7. BuildEditableSlicesFromSavedLayout preserves persisted SliceIDs verbatim (case-insensitive dedup) while GetSliceDomId produces DOM-safe IDs
    const dupSlices = BuildEditableSlicesFromSavedLayout(
      {
        LayoutID: 'lay-dup',
        Name: 'Dup SliceIDs',
        FingerprintHash: 'fp-1',
        NormalizedHeaders: ['ordernumber'],
        UpdatedAt: '2026-01-01T00:00:00Z',
        UsageCount: 1,
        MappingSpec: {
          Version: '1.0',
          LayoutFingerprintHash: 'fp-1',
          Name: 'Dup SliceIDs',
          RejectOnValidationError: true,
          EntitySlices: [
            { SliceID: 'Bill To', SourceFileName: 'orders.csv', SourceSheetName: 'orders', TargetEntityName: 'Orders', ExternalKeyColumns: ['OrderNumber'], FieldMappings: [] },
            { SliceID: 'bill to', SourceFileName: 'orders.csv', SourceSheetName: 'orders', TargetEntityName: 'Orders', ExternalKeyColumns: ['OrderNumber'], FieldMappings: [] },
          ],
        },
      },
      instance.ParsedSheets,
      instance.AvailableEntities
    );
    expect(dupSlices).toHaveLength(2);
    expect(dupSlices[0].SliceID).toBe('Bill To');
    expect(dupSlices[1].SliceID).toBe('bill to-2');
    expect(instance.GetSliceDomId('Bill To')).toBe('Bill-To');
  });

  it('covers Pass 9 UI fixes: per-filter truncation notices, structural/inactive Step 3 gates, in-batch parent key subtraction, queued mid-import CompanyIntegrationID, off-Step-3 dry-run invalidation, and .txt accept', async () => {
    const CI_ACTIVE = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const CI_INACTIVE = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
    let resolveImport!: (outcome: FlatFileImportExecutionOutcome) => void;
    const { fixture, instance } = await renderWidget({
      integrations: [
        { ID: CI_ACTIVE, Name: 'CSV Active', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
        { ID: CI_INACTIVE, Name: 'CSV Inactive', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: false, Configuration: null },
      ],
      executeImportFn: () =>
        new Promise<FlatFileImportExecutionOutcome>(res => {
          resolveImport = res;
        }),
    });

    // 1. File picker input accept attribute includes .txt matching ALLOWED_FLAT_FILE_EXTENSIONS
    const fileInput = Query(fixture, 'input[type="file"]') as HTMLInputElement | null;
    expect(fileInput?.getAttribute('accept')).toContain('.txt');

    // 2. Per-filter truncation notice hides on Errors when all errors are retained, and shows exact count on Warnings
    instance.HandleParsedFiles([
      { FileName: 'orders.csv', ContentText: 'OrderNumber,TotalAmount\nORD-1,10.00' },
    ]);
    instance.GoToStep(3);
    instance.DryRunReport = {
      IsValid: false,
      TotalInputRows: 200,
      TotalPlannedRecords: 200,
      ExpandedRecordCount: 0,
      DeduplicatedCount: 0,
      ErrorCount: 2,
      WarningCount: 100,
      TruncatedIssueCount: 100,
      LoadOrder: instance.LoadOrder,
      PerEntityCounts: [{ EntityName: 'Orders', Layer: 0, RecordCount: 200, ErrorCount: 2 }],
      Issues: [
        { Severity: 'error', Code: 'INVALID_FIELD_TYPE', Message: 'Bad num 1', FileName: 'orders.csv', SheetName: 'orders', RowNumber: 2, EntityName: 'Orders' },
        { Severity: 'error', Code: 'INVALID_FIELD_TYPE', Message: 'Bad num 2', FileName: 'orders.csv', SheetName: 'orders', RowNumber: 3, EntityName: 'Orders' },
      ],
    };
    instance.SetValidationFilter('error');
    fixture.detectChanges();
    expect(instance.GetOmittedFilterIssueCount()).toBe(0);
    expect(Query(fixture, '[data-notice="issues-truncated"]')).toBeNull();

    instance.SetValidationFilter('warning');
    fixture.detectChanges();
    expect(instance.GetOmittedFilterIssueCount()).toBe(100);
    expect(Query(fixture, '[data-notice="issues-truncated"]')?.textContent).toContain('100 matching issue(s) were omitted');

    // 3. Structural validation errors block CanExecuteImport even when RejectOnValidationError is false
    instance.OnRejectOnErrorChange(false);
    instance.DryRunReport = {
      ...instance.DryRunReport,
      Issues: [
        { Severity: 'error', Code: 'DUPLICATE_EXTERNAL_KEY', Message: 'Dup key', FileName: 'orders.csv', SheetName: 'orders', RowNumber: 2, EntityName: 'Orders' },
      ],
      ErrorCount: 1,
      WarningCount: 0,
      TruncatedIssueCount: 0,
    };
    instance.SetValidationFilter('all');
    fixture.detectChanges();
    expect(instance.HasBlockingPreflightErrors).toBe(true);
    expect(instance.CanExecuteImport).toBe(false);
    expect(Query(fixture, '[data-banner="preflight-blocked"]')).not.toBeNull();

    // 4. Inactive selected connection blocks CanExecuteImport and renders inactive alert
    instance.OnRejectOnErrorChange(true);
    instance.RunPreflightCheck();
    instance.SelectIntegration(CI_INACTIVE);
    fixture.detectChanges();
    expect(instance.IsSelectedIntegrationInactive).toBe(true);
    expect(instance.CanExecuteImport).toBe(false);
    expect(Query(fixture, '[data-banner="inactive-integration"]')).not.toBeNull();

    // 5. SelectIntegration while off Step 3 invalidates stale DryRunReport
    instance.GoToStep(2);
    expect(instance.DryRunReport).not.toBeNull();
    instance.SelectIntegration(CI_ACTIVE);
    expect(instance.DryRunReport).toBeNull();

    // 6. Self-contained >2,000-row Customers + Orders upload subtracts in-batch parent keys and does not falsely defer
    const custLines = ['CustomerCode,FullName'];
    const ordLines = ['OrderNumber,CustomerCode,TotalAmount'];
    for (let i = 1; i <= 2050; i++) {
      custLines.push(`C-${i},Customer ${i}`);
      ordLines.push(`O-${i},C-${i},10.00`);
    }
    instance.ClearAllFiles();
    instance.HandleParsedFiles([
      { FileName: 'customers.csv', ContentText: custLines.join('\n') },
      { FileName: 'orders.csv', ContentText: ordLines.join('\n') },
    ]);
    const ordSlice = instance.EditableSlices.find(s => s.TargetEntityName === 'Orders')!;
    if (ordSlice.ReferenceMappings.length === 0) {
      ordSlice.ReferenceMappings = [
        { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustomerCode', IsRequired: true },
      ];
    }
    await instance.RevalidatePreflight();
    expect(instance.DeferredParentValidationNotice).toBeNull();

    // 7. CompanyIntegrationID changed while IsImporting is queued and applied after RunImport completes
    instance.ClearAllFiles();
    instance.HandleParsedFiles([
      { FileName: 'customers.csv', ContentText: 'CustomerCode,FullName\nC1,Alice' },
    ]);
    instance.GoToStep(3);
    const runPromise = instance.RunImport();
    expect(instance.IsImporting).toBe(true);
    instance.CompanyIntegrationID = CI_INACTIVE;
    // Still active until import finishes
    expect(instance.SelectedIntegrationID).toBe(CI_ACTIVE);
    resolveImport({
      Success: true,
      Message: 'done',
      RunID: 'RUN-P9-QUEUE',
      RejectedByPreflight: false,
      DryRunOnly: false,
      RecordsProcessed: 1,
      RecordsCreated: 1,
      RecordsUpdated: 0,
      RecordsSkipped: 0,
      RecordsErrored: 0,
      LayoutSaved: false,
      EntityResults: [],
      Errors: [],
      DurationMs: 5,
    });
    await runPromise;
    expect(instance.IsImporting).toBe(false);
    expect(instance.SelectedIntegrationID).toBe(CI_INACTIVE);
  });

  it('covers Pass 10 UI fixes: saved-layout synthetic & fan-out round-trip, mapped-sheet primary fingerprint, pipe-delimited & self-ref parent lookup scope, collision-free indexed slice DOM IDs, LoadInitialData race & input queueing, and AI suggestion MatchedSavedLayout preservation', async () => {
    const CI_A = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const CI_B = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';

    // 1. Saved-layout synthetic (SourceColumn='') & fan-out mappings round-trip cleanly without dropping
    const synthFp = ComputeLayoutFingerprint(['CustomerCode', 'FullName']);
    const savedLayoutWithExtras: FlatFileSavedLayout = {
      LayoutID: 'lay-synth',
      Name: 'Synthetic + Fanout',
      FingerprintHash: synthFp.Hash,
      NormalizedHeaders: synthFp.NormalizedHeaders,
      UpdatedAt: '2026-12-01T00:00:00Z',
      UsageCount: 1,
      MappingSpec: {
        Version: '1.0',
        LayoutFingerprintHash: synthFp.Hash,
        Name: 'Synthetic + Fanout',
        RejectOnValidationError: true,
        EntitySlices: [{
          SliceID: 's-cust',
          SourceFileName: 'old_customers.csv',
          SourceSheetName: 'old_customers',
          TargetEntityName: 'Customers',
          ExternalKeyColumns: ['CustomerCode'],
          FieldMappings: [
            { SourceColumn: 'CustomerCode', DestinationField: 'CustomerCode' },
            { SourceColumn: 'FullName', DestinationField: 'FullName' },
            { SourceColumn: 'FullName', DestinationField: 'DisplayName' },
            { SourceColumn: '', DestinationField: 'SourceChannel', DefaultValue: 'CSV' },
          ],
        }],
      },
    };
    const { fixture, instance } = await renderWidget({
      integrations: [
        { ID: CI_A, Name: 'CSV A', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: JSON.stringify({ flatFileLayouts: [savedLayoutWithExtras] }) },
        { ID: CI_B, Name: 'CSV B', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
      ],
      previewImportFn: async req => ({
        Success: true,
        Message: 'ok',
        MatchedSavedLayout: req.CompanyIntegrationID ? savedLayoutWithExtras : null,
        Suggestions: [
          {
            SourceColumn: 'FullName',
            SourceFileName: 'feb_customers.csv',
            SourceSheetName: 'feb_customers',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'FullName',
            Confidence: 0.95,
            Rationale: 'AI match',
            MatchedBy: 'ai',
          },
        ],
      }),
    });

    instance.HandleParsedFiles([
      { FileName: 'feb_customers.csv', ContentText: 'CustomerCode,FullName\nC1,Alice Smith\n' },
    ]);
    expect(instance.MatchedSavedLayout?.LayoutID).toBe('lay-synth');
    const roundTrippedSpec = BuildMappingSpecFromEditableSlices(
      instance.EditableSlices,
      instance.ParsedSheets,
      instance.LayoutName,
      true,
      true
    );
    const roundTrippedMappings = roundTrippedSpec.EntitySlices[0]?.FieldMappings ?? [];
    expect(roundTrippedMappings.some(m => m.SourceColumn === '' && m.DestinationField === 'SourceChannel' && m.DefaultValue === 'CSV')).toBe(true);
    expect(roundTrippedMappings.some(m => m.SourceColumn === 'FullName' && m.DestinationField === 'DisplayName')).toBe(true);

    // 2. RequestAiSuggestions preserves MatchedSavedLayout when it intentionally omitted CompanyIntegrationID
    await instance.RequestAiSuggestions();
    expect(instance.MatchedSavedLayout?.LayoutID).toBe('lay-synth');

    // 3. BuildMappingSpecFromEditableSlices anchors fingerprint & default name on first mapped slice's sheet (ignoring unmapped cover sheet at sheets[0])
    instance.ClearAllFiles();
    instance.HandleParsedFiles([
      { FileName: 'cover.csv', ContentText: 'Notes\nRead me first\n' },
      { FileName: 'orders.csv', ContentText: 'OrderNumber,TotalAmount\nORD-1,10.00\n' },
    ]);
    const ordersSheet = instance.ParsedSheets.find(s => s.FileName === 'orders.csv')!;
    const mappedOnlySlices = instance.EditableSlices.map(s =>
      s.SourceFileName === 'cover.csv' ? { ...s, TargetEntityName: '', TargetEntityID: undefined } : s
    );
    const anchoredSpec = BuildMappingSpecFromEditableSlices(mappedOnlySlices, instance.ParsedSheets, '', true, true);
    expect(anchoredSpec.LayoutFingerprintHash).toBe(ordersSheet.Fingerprint.Hash);
    expect(anchoredSpec.Name).toBe(`${ordersSheet.SheetName} Import`);

    // 4. Indexed slice DOM IDs keep 'Bill To' and 'Bill-To' completely unique in the rendered DOM
    instance.EditableSlices = [
      { ...instance.EditableSlices[0], SliceID: 'Bill To' },
      { ...instance.EditableSlices[0], SliceID: 'Bill-To' },
    ];
    instance.GoToStep(2);
    fixture.detectChanges();
    const sheetLabels = Array.from(
      fixture.nativeElement.querySelectorAll(`[id^="${instance.InstanceIdPrefix}sheet-label-"]`)
    ).map(el => (el as HTMLElement).id);
    expect(new Set(sheetLabels).size).toBe(sheetLabels.length);
    expect(sheetLabels).toContain(`${instance.InstanceIdPrefix}sheet-label-0-Bill-To`);
    expect(sheetLabels).toContain(`${instance.InstanceIdPrefix}sheet-label-1-Bill-To`);

    // 5. CompanyIntegrationID changed while IsLoading is queued and applied once LoadInitialData completes
    let resolveDelayedIntegrations!: (opts: FlatFileIntegrationOption[]) => void;
    instance.LoadIntegrationsFn = () =>
      new Promise<FlatFileIntegrationOption[]>(res => {
        resolveDelayedIntegrations = res;
      });
    const loadPromise = instance.LoadInitialData(CI_A);
    expect(instance.IsLoading).toBe(true);
    instance.CompanyIntegrationID = CI_B;
    resolveDelayedIntegrations([
      { ID: CI_A, Name: 'CSV A', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
      { ID: CI_B, Name: 'CSV B', IntegrationID: FLAT_FILE_INTEGRATION_ID, IsActive: true, Configuration: null },
    ]);
    await loadPromise;
    expect(instance.IsLoading).toBe(false);
    expect(instance.SelectedIntegrationID).toBe(CI_B);
  });

  it('covers Pass 11 fixes: linear SanitizeSliceDomId, AdditionalFieldMappings conflict cleanup & AI merge, exact saved header matching, RunImport/IsLoading mutual guard, unique multi-instance DOM IDs, ARIA controls, and IsVirtual filtering', async () => {
    // 1. Linear SanitizeSliceDomId (CodeQL #1372): handles normal IDs + 50k repeated dashes in <50ms
    expect(SanitizeSliceDomId('Bill To')).toBe('Bill-To');
    expect(SanitizeSliceDomId('---abc_123---')).toBe('abc_123');
    expect(SanitizeSliceDomId('---')).toBe('slice');
    const t0 = Date.now();
    expect(SanitizeSliceDomId('-'.repeat(50_000))).toBe('slice');
    expect(Date.now() - t0).toBeLessThan(100);

    // 2. Saved layout exact header matching ('First-Name' vs 'First_Name') + punctuation header '#' + unmatched preservation
    const collidedSheet = ParseDelimitedText('First-Name,First_Name,#\nAlice,Marie,1\n', {
      FileName: 'people.csv',
      SheetName: 'people',
    });
    const personEntity: FlatFileEntityDescriptor = {
      ID: '11111111-1111-4111-8111-111111111199',
      Name: 'People',
      Fields: [
        { Name: 'FirstName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
        { Name: 'MiddleName', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
        { Name: 'ExtraNote', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
        { Name: 'ComputedVirtual', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, IsVirtual: true },
        { Name: 'IsaParentWritable', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, IsVirtual: true, IsReadOnly: false },
      ],
    };
    const savedLayout: FlatFileSavedLayout = {
      LayoutID: 'lay-collide',
      Name: 'People Layout',
      FingerprintHash: collidedSheet.Fingerprint.Hash,
      NormalizedHeaders: collidedSheet.Fingerprint.NormalizedHeaders,
      UpdatedAt: '2026-01-01T00:00:00Z',
      UsageCount: 1,
      MappingSpec: {
        Version: '1.0',
        LayoutFingerprintHash: collidedSheet.Fingerprint.Hash,
        Name: 'People Layout',
        RejectOnValidationError: true,
        EntitySlices: [
          {
            SliceID: 's-people',
            SourceFileName: 'people.csv',
            SourceSheetName: 'people',
            TargetEntityName: 'People',
            ExternalKeyColumns: ['First-Name'],
            FieldMappings: [
              { SourceColumn: 'First-Name', DestinationField: 'FirstName' },
              { SourceColumn: 'First_Name', DestinationField: 'MiddleName' },
              { SourceColumn: 'First-Name', DestinationField: 'ExtraNote' }, // fan-out from First-Name
              { SourceColumn: 'MissingLegacyCol', DestinationField: 'IsaParentWritable', DefaultValue: 'fallback' }, // unmatched header with default preserved
              { SourceColumn: 'DroppedBareLegacyCol', DestinationField: 'ExtraNote' }, // bare absent column dropped (Pass 12)
              { SourceColumn: '', DestinationField: 'ComputedVirtual', DefaultValue: 'const' }, // synthetic
            ],
          },
        ],
      },
    };
    const hydrated = BuildEditableSlicesFromSavedLayout(savedLayout, [collidedSheet], [personEntity]);
    expect(hydrated).toHaveLength(1);
    const colBySrc = new Map(hydrated[0].ColumnMappings.map(c => [c.SourceColumn, c]));
    expect(colBySrc.get('First-Name')?.DestinationField).toBe('FirstName');
    expect(colBySrc.get('First-Name')?.IsExternalKey).toBe(true);
    expect(colBySrc.get('First_Name')?.DestinationField).toBe('MiddleName');
    expect(colBySrc.get('First_Name')?.IsExternalKey).toBe(false);
    expect(colBySrc.get('#')?.DestinationField).toBe('');
    expect(hydrated[0].AdditionalFieldMappings?.some(m => m.SourceColumn === 'MissingLegacyCol')).toBe(true);
    expect(hydrated[0].AdditionalFieldMappings?.some(m => m.SourceColumn === 'DroppedBareLegacyCol')).toBe(false);

    // 3. MergeAiSuggestionsIntoSlices respects AdditionalFieldMappings as customization and skips claimed destinations
    const mergedAi = MergeAiSuggestionsIntoSlices(
      hydrated,
      [collidedSheet],
      [
        {
          SourceColumn: '#',
          SourceFileName: 'people.csv',
          SourceSheetName: 'people',
          SuggestedEntityName: 'People',
          SuggestedFieldName: 'ExtraNote', // already claimed in AdditionalFieldMappings!
          Confidence: 0.95,
          Rationale: 'AI',
          MatchedBy: 'ai',
        },
      ],
      [personEntity]
    );
    expect(mergedAi[0].ColumnMappings.find(c => c.SourceColumn === '#')?.DestinationField).toBe('');
    expect(mergedAi[0].AdditionalFieldMappings?.length).toBe(hydrated[0].AdditionalFieldMappings?.length);

    // 4. OnColumnDestinationChange prunes colliding AdditionalFieldMappings (on map) and fan-out entries (on clear)
    const { fixture, instance } = await renderWidget({
      showIntegrationPicker: true,
    });
    instance.EntityDescriptors = [personEntity];
    fixture.detectChanges();
    // GetEntityFields excludes virtual fields without IsReadOnly:false while keeping IS-A writable virtual fields
    const selectableFields = instance.GetEntityFields('People').map(f => f.Name);
    expect(selectableFields).not.toContain('ComputedVirtual');
    expect(selectableFields).toContain('IsaParentWritable');

    const slice = hydrated[0];
    const hashCol = slice.ColumnMappings.find(c => c.SourceColumn === '#')!;
    instance.OnColumnDestinationChange(slice, hashCol, 'ExtraNote');
    expect(slice.AdditionalFieldMappings?.some(m => m.DestinationField === 'ExtraNote')).toBe(false);

    // Add a fresh fan-out on First-Name, then clear First-Name -> fan-out must be pruned
    slice.AdditionalFieldMappings = [
      ...(slice.AdditionalFieldMappings ?? []),
      { SourceColumn: 'First-Name', DestinationField: 'ExtraNote' },
    ];
    const firstCol = slice.ColumnMappings.find(c => c.SourceColumn === 'First-Name')!;
    instance.OnColumnDestinationChange(slice, firstCol, '');
    expect(slice.AdditionalFieldMappings?.some(m => m.SourceColumn === 'First-Name')).toBe(false);

    // 5. Stepper ARIA controls only set on active tab + file input has tabindex="-1" + unique InstanceIdPrefix across widgets
    const tabButtons = Array.from(fixture.nativeElement.querySelectorAll('button[role="tab"]')) as HTMLElement[];
    const activeTab = tabButtons.find(b => b.getAttribute('aria-selected') === 'true');
    const inactiveTabs = tabButtons.filter(b => b.getAttribute('aria-selected') === 'false');
    expect(activeTab?.getAttribute('aria-controls')).toBe(`${instance.InstanceIdPrefix}step-panel-1`);
    expect(inactiveTabs.every(b => b.getAttribute('aria-controls') === null)).toBe(true);
    const fileInput = fixture.nativeElement.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(fileInput?.getAttribute('tabindex')).toBe('-1');

    // 6. RunImport returns null while IsLoading is true
    instance.IsLoading = true;
    const blocked = await instance.RunImport();
    expect(blocked).toBeNull();
    instance.IsLoading = false;
  });

  it('covers Pass 12 UI fixes: single-column ExternalKey matching, normalized sibling fan-out avoidance, Step 2->3 AI cancellation race, AI duplicate destination dedup, shared flat-file classifier, locked-mode null history skip, and tab ARIA polish', async () => {
    // 1. Normalized fallback matches two sibling columns sharing NormalizedName without colliding onto column 0
    const siblingSheet = ParseDelimitedText('First-Name,First_Name\nAlice,Marie\n', {
      FileName: 'sib.csv',
      SheetName: 'sib',
    });
    const sibEntity: FlatFileEntityDescriptor = {
      ID: '11111111-1111-4111-8111-111111111177',
      Name: 'People',
      Fields: [
        { Name: 'FirstName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
        { Name: 'MiddleName', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
      ],
    };
    const sibLayout: FlatFileSavedLayout = {
      LayoutID: 'lay-sib-norm',
      Name: 'Sibling Norm',
      FingerprintHash: siblingSheet.Fingerprint.Hash,
      NormalizedHeaders: siblingSheet.Fingerprint.NormalizedHeaders,
      UpdatedAt: '2026-01-01T00:00:00Z',
      UsageCount: 1,
      MappingSpec: {
        Version: '1.0',
        LayoutFingerprintHash: siblingSheet.Fingerprint.Hash,
        Name: 'Sibling Norm',
        RejectOnValidationError: true,
        EntitySlices: [
          {
            SliceID: 's1',
            SourceFileName: 'sib.csv',
            SourceSheetName: 'sib',
            TargetEntityName: 'People',
            ExternalKeyColumns: ['First Name'],
            FieldMappings: [
              { SourceColumn: 'First Name', DestinationField: 'FirstName' },
              { SourceColumn: 'First.Name', DestinationField: 'MiddleName' },
            ],
          },
        ],
      },
    };
    const sibSlices = BuildEditableSlicesFromSavedLayout(sibLayout, [siblingSheet], [sibEntity]);
    expect(sibSlices[0].ColumnMappings[0].DestinationField).toBe('FirstName');
    expect(sibSlices[0].ColumnMappings[1].DestinationField).toBe('MiddleName');
    expect(sibSlices[0].ColumnMappings.filter(c => c.IsExternalKey).map(c => c.SourceColumn)).toEqual(['First-Name']);

    // 2. AI suggestion deduplication: MergeAiSuggestionsIntoSlices & BuildEditableSlicesFromSuggestions never map two columns to the same DestinationField
    const dupSheet = ParseDelimitedText('EmailPrimary,EmailSecondary\na@x.com,b@x.com\n', {
      FileName: 'dup.csv',
      SheetName: 'dup',
    });
    const dupEntity: FlatFileEntityDescriptor = {
      ID: '11111111-1111-4111-8111-111111111188',
      Name: 'Contacts',
      Fields: [
        { Name: 'Email', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
      ],
    };
    const collidingSuggestions = [
      {
        SourceColumn: 'EmailPrimary',
        SourceFileName: 'dup.csv',
        SourceSheetName: 'dup',
        SuggestedEntityName: 'Contacts',
        SuggestedFieldName: 'Email',
        Confidence: 0.72,
        Rationale: 'lower',
        MatchedBy: 'ai' as const,
      },
      {
        SourceColumn: 'EmailSecondary',
        SourceFileName: 'dup.csv',
        SourceSheetName: 'dup',
        SuggestedEntityName: 'Contacts',
        SuggestedFieldName: 'Email',
        Confidence: 0.96,
        Rationale: 'higher',
        MatchedBy: 'ai' as const,
      },
    ];
    const suggestedSlices = BuildEditableSlicesFromSuggestions([dupSheet], collidingSuggestions, [dupEntity]);
    expect(suggestedSlices[0].ColumnMappings.find(c => c.SourceColumn === 'EmailSecondary')?.DestinationField).toBe('Email');
    expect(suggestedSlices[0].ColumnMappings.find(c => c.SourceColumn === 'EmailPrimary')?.DestinationField).toBe('');

    const emptyBaseSlice = BuildEditableSlicesFromSuggestions([dupSheet], [], [dupEntity]);
    emptyBaseSlice[0].TargetEntityName = 'Contacts';
    const mergedDedup = MergeAiSuggestionsIntoSlices(emptyBaseSlice, [dupSheet], collidingSuggestions, [dupEntity]);
    expect(mergedDedup[0].ColumnMappings.find(c => c.SourceColumn === 'EmailSecondary')?.DestinationField).toBe('Email');
    expect(mergedDedup[0].ColumnMappings.find(c => c.SourceColumn === 'EmailPrimary')?.DestinationField).toBe('');

    // 3. Shared classifier: built-in 'Flat File Import' row without ID/ClassName is NOT hidden by a sibling Salesforce row,
    //    and a non-flat-file IntegrationClassName cannot spoof 'Flat File Import' by label
    const BUILTIN_CI = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const SPOOF_CI = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const SF_CI = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    const mixedSummaries: FlatFileIntegrationOption[] = [
      { ID: BUILTIN_CI, Name: 'Built-in CSV', IntegrationTypeName: 'Flat File Import', IsActive: true, Configuration: null },
      { ID: SPOOF_CI, Name: 'Spoofed', IntegrationTypeName: 'Flat File Import', IntegrationClassName: 'SalesforceConnector', IsActive: true, Configuration: null },
      { ID: SF_CI, Name: 'Salesforce', IntegrationTypeName: 'Salesforce', IntegrationClassName: 'SalesforceConnector', IsActive: true, Configuration: null },
    ];
    const { fixture, instance } = await renderWidget({
      showIntegrationPicker: true,
      integrations: mixedSummaries,
      runs: [
        {
          RunID: 'RUN-BUILTIN',
          CompanyIntegrationID: BUILTIN_CI,
          IntegrationName: 'Built-in CSV',
          Status: 'Failed',
          StatusColor: 'error',
          RelativeTime: '1m ago',
          TotalRecords: 5,
          RunByUser: 'Tester',
          CanRetry: true,
        },
        {
          RunID: 'RUN-SPOOF',
          CompanyIntegrationID: SPOOF_CI,
          IntegrationName: 'Spoofed',
          Status: 'Failed',
          StatusColor: 'error',
          RelativeTime: '1m ago',
          TotalRecords: 5,
          RunByUser: 'Tester',
          CanRetry: true,
        },
      ],
    });
    expect(instance.AvailableIntegrations.map(i => i.ID)).toEqual([BUILTIN_CI]);
    expect(instance.IsRunRetryable(instance.RecentRuns[0])).toBe(true);
    expect(instance.IsRunRetryable(instance.RecentRuns[1])).toBe(false);

    // 4. RequestAiSuggestions in-flight is cancelled when navigating Step 2 -> Step 3 (cannot mutate slices or clear DryRunReport)
    let resolveAi!: (outcome: { Success: boolean; Message: string; MatchedSavedLayout: null; Suggestions: typeof collidingSuggestions }) => void;
    instance.EntityDescriptors = [dupEntity];
    instance.PreviewImportFn = () =>
      new Promise(res => {
        resolveAi = res;
      });
    instance.HandleParsedFiles([{ FileName: 'dup.csv', ContentText: 'EmailPrimary,EmailSecondary\na@x.com,b@x.com\n' }]);
    instance.GoToStep(2);
    const aiPromise = instance.RequestAiSuggestions();
    expect(instance.IsSuggestingWithAi).toBe(true);
    instance.GoToStep(3);
    expect(instance.IsSuggestingWithAi).toBe(false);
    expect(instance.DryRunReport).not.toBeNull();
    resolveAi({ Success: true, Message: 'late', MatchedSavedLayout: null, Suggestions: collidingSuggestions });
    await aiPromise;
    expect(instance.CurrentStep).toBe(3);
    expect(instance.DryRunReport).not.toBeNull();

    // 5. Tab ARIA polish: active tab has id + aria-controls matching panel's aria-labelledby, and omits aria-controls while IsLoading
    fixture.detectChanges();
    const activePanel = fixture.nativeElement.querySelector('section[role="tabpanel"]') as HTMLElement | null;
    expect(activePanel?.getAttribute('aria-labelledby')).toBe(`${instance.InstanceIdPrefix}step-tab-3`);
    let resolveReload!: (opts: FlatFileIntegrationOption[]) => void;
    instance.LoadIntegrationsFn = () =>
      new Promise<FlatFileIntegrationOption[]>(res => {
        resolveReload = res;
      });
    const reloadPromise = instance.LoadInitialData();
    const tabsWhileLoading = Array.from(fixture.nativeElement.querySelectorAll('button[role="tab"]')) as HTMLElement[];
    expect(instance.IsLoading).toBe(true);
    expect(tabsWhileLoading.every(t => t.getAttribute('aria-controls') === null)).toBe(true);
    resolveReload(mixedSummaries);
    await reloadPromise;
    expect(instance.IsLoading).toBe(false);
  });

  it('skips unscoped history query in locked single-connection mode when no flat-file connection matches (Pass 12)', async () => {
    const SF_CI = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    const locked = await renderWidget({
      showIntegrationPicker: false,
      integrations: [{ ID: SF_CI, Name: 'Salesforce', IntegrationTypeName: 'Salesforce', IntegrationClassName: 'SalesforceConnector', IsActive: true, Configuration: null }],
      runs: [
        {
          RunID: 'RUN-LEAK',
          CompanyIntegrationID: SF_CI,
          IntegrationName: 'Other',
          Status: 'Success',
          StatusColor: 'success',
          RelativeTime: '1m ago',
          TotalRecords: 1,
          RunByUser: 'Tester',
        },
      ],
    });
    expect(locked.instance.SelectedIntegrationID).toBeNull();
    expect(locked.instance.RecentRuns).toEqual([]);
    expect(locked.loadRecentRuns).not.toHaveBeenCalled();
    await locked.instance.RefreshHistory();
    expect(locked.instance.RecentRuns).toEqual([]);
    expect(locked.loadRecentRuns).not.toHaveBeenCalled();
  });
});
