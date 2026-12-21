import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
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
import { FlatFileImportWizardWidgetComponent } from './flat-file-import-wizard.component';
import {
  BuildActionFilesPayload,
  BuildEditableSlicesFromSavedLayout,
  BuildMappingSpecFromEditableSlices,
  BuildSheetKey,
  FLAT_FILE_SAVED_LAYOUTS_KEY,
  ReadSavedLayoutsFromConfig,
  type FlatFileImportExecutionOutcome,
  type FlatFileIntegrationOption,
  type FlatFilePreviewActionOutcome,
  type FlatFilePreviewActionRequest,
  type FlatFileRecentRunSummary,
  type FlatFileRunActionRequest,
  type FlatFileStorageUploadResult,
  type FlatFileUploadedSource,
} from './flat-file-import.helpers';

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
  const integrations: FlatFileIntegrationOption[] = [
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

    Click(fixture, '[data-run-id="RUN-0001-FAILED"] [data-action="retry-import"]');
    await settle();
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
    expect(Query(fixture, '.integration-picker')).toBeNull();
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
    instance.OnInfoBannerDismissed();
    expect(instance.ActiveRetryRunID).toBeNull();
    expect(instance.InfoBanner).toBeNull();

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
});
