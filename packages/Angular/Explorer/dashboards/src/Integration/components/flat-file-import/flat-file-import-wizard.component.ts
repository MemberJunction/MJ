import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  Input,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ResourceData } from '@memberjunction/core-entities';
import {
  BaseResourceComponent,
  FlushPendingUserJsonSetting,
  ReadUserJsonSetting,
  WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import {
  ComputeEntityLoadOrder,
  ComputeLayoutFingerprint,
  ParseFlatFileInput,
  SplitAndLinkRows,
  SuggestColumnMappings,
  type FlatFileDryRunReport,
  type FlatFileEntityDescriptor,
  type FlatFileEntityFieldDescriptor,
  type FlatFileImportPlan,
  type FlatFileLoadOrderResult,
  type FlatFileParseInput,
  type FlatFileParsedSheet,
  type FlatFileSavedLayout,
  type FlatFileValidationIssue,
} from '@memberjunction/integration-engine-base';
import {
  IntegrationDataService,
  type ActivityFeedItem,
  type IntegrationSummary,
} from '../../services/integration-data.service';
import {
  BuildFlatFileImportAgentContext,
  NavLabelForSurface,
  ResolveIntegrationSurface,
} from '../../integration-agent-context';
import type { AgentToolResult } from '../../../shared/agent-tool-validation';
import {
  BuildActionFilesPayload,
  BuildEditableSlicesFromSavedLayout,
  BuildEditableSlicesFromSuggestions,
  BuildMappingSpecFromEditableSlices,
  BuildSheetKey,
  CreateEmptyEditableSlice,
  DetectFlatFileFormat,
  EncodeUint8ArrayToBase64,
  ExtractEntityDescriptorsFromMetadata,
  FormatFileSize,
  ReadSavedLayoutsFromConfig,
  type FlatFileEditableColumnMapping,
  type FlatFileEditableSlice,
  type FlatFileImportExecutionOutcome,
  type FlatFileImportExecutor,
  type FlatFileRunActionRequest,
  type FlatFileUploadedSource,
  type FlatFileValidationFilter,
  type FlatFileWizardPreferences,
  type FlatFileWizardStep,
} from './flat-file-import.helpers';

/** Maximum number of recent import runs loaded for the Past Imports table. */
const DEFAULT_HISTORY_LIMIT = 20;

/** Empty topological load order used prior to selecting target entities. */
const EMPTY_LOAD_ORDER: FlatFileLoadOrderResult = {
  Layers: [],
  OrderedEntityNames: [],
  HasCycles: false,
  CycleEntities: [],
  SelfReferencingEntities: [],
};

/** Ordered metadata describing the four visible wizard steps. */
export interface FlatFileStepDefinition {
  Step: FlatFileWizardStep;
  Label: string;
  Icon: string;
}

/**
 * End-user 4-step Flat File Import Wizard layered on top of MJ: Integrations.
 *
 * Parses CSV/TSV/XLSX files locally in the browser, matches saved layouts by header fingerprint,
 * proposes column mappings, previews topological FK load order, enforces pre-flight validation,
 * executes imports via the "Run Flat File Import" action, and tracks past runs with idempotent retry.
 */
@RegisterClass(BaseResourceComponent, 'IntegrationFlatFileImport')
@Component({
  standalone: false,
  selector: 'mj-flat-file-import-wizard',
  templateUrl: './flat-file-import-wizard.component.html',
  styleUrls: ['./flat-file-import-wizard.component.css'],
})
export class FlatFileImportWizardComponent
  extends BaseResourceComponent
  implements OnInit, OnDestroy, AfterViewInit
{
  private static readonly PREFS_SETTING = 'mj.integrations.flatFileImport.prefs.v1';

  /** Optional entity descriptors override (defaults to live ProviderToUse metadata). */
  @Input()
  set EntityDescriptors(value: FlatFileEntityDescriptor[] | null) {
    this._entityDescriptorsOverride = value;
    if (value) {
      this.AvailableEntities = [...value].sort((a, b) => a.Name.localeCompare(b.Name));
      this.recomputeLoadOrder();
    }
  }
  get EntityDescriptors(): FlatFileEntityDescriptor[] | null {
    return this._entityDescriptorsOverride;
  }

  /** Optional execution callback overriding IntegrationDataService.RunFlatFileImport (useful in tests). */
  @Input() ExecuteImportFn: FlatFileImportExecutor | null = null;

  public readonly Steps: readonly FlatFileStepDefinition[] = [
    { Step: 1, Label: '1. Upload Files', Icon: 'fa-solid fa-cloud-arrow-up' },
    { Step: 2, Label: '2. Review Mapping', Icon: 'fa-solid fa-table-columns' },
    { Step: 3, Label: '3. Pre-Flight Check', Icon: 'fa-solid fa-shield-check' },
    { Step: 4, Label: '4. Import & History', Icon: 'fa-solid fa-clock-rotate-left' },
  ];

  // Wizard step & loading state
  public CurrentStep: FlatFileWizardStep = 1;
  public IsLoading = false;
  public IsDragOver = false;
  public IsImporting = false;
  public ErrorMessage: string | null = null;
  public InfoBanner: string | null = null;

  // Integration & metadata state
  public Summaries: IntegrationSummary[] = [];
  public SelectedIntegrationID: string | null = null;
  public AvailableEntities: FlatFileEntityDescriptor[] = [];
  public SavedLayouts: FlatFileSavedLayout[] = [];
  public RecentRuns: ActivityFeedItem[] = [];

  // Step 1: Uploaded files & parsed sheets
  public UploadedFiles: FlatFileUploadedSource[] = [];
  public ParsedSheets: FlatFileParsedSheet[] = [];
  public MatchedSavedLayout: FlatFileSavedLayout | null = null;

  // Step 2: Editable slices, preferences, and FK load order
  public LayoutName = '';
  public SaveLayoutForReuse = true;
  public RejectOnValidationError = true;
  public EditableSlices: FlatFileEditableSlice[] = [];
  public LoadOrder: FlatFileLoadOrderResult = EMPTY_LOAD_ORDER;

  // Step 3: Pre-flight dry run
  public CurrentImportPlan: FlatFileImportPlan | null = null;
  public DryRunReport: FlatFileDryRunReport | null = null;
  public ValidationFilter: FlatFileValidationFilter = 'all';

  // Step 4: Execution & retry state
  public LastImportResult: FlatFileImportExecutionOutcome | null = null;
  public ActiveRetryRunID: string | null = null;

  private _entityDescriptorsOverride: FlatFileEntityDescriptor[] | null = null;
  private sliceSequence = 1;
  private readonly dataService = inject(IntegrationDataService);
  private readonly cdr = inject(ChangeDetectorRef);

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    const prefs = this.readPreferences();
    this.SaveLayoutForReuse = prefs.SaveLayoutForReuse ?? true;
    this.RejectOnValidationError = prefs.RejectOnValidationError ?? true;
    this.dataService.Provider = this.ProviderToUse;

    await this.LoadInitialData(prefs.LastCompanyIntegrationID);
    this.NotifyLoadComplete();
  }

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(FlatFileImportWizardComponent.PREFS_SETTING);
    super.ngOnDestroy();
  }

  // ---------------------------------------------------------------------------
  // Resource Overrides
  // ---------------------------------------------------------------------------

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Flat File Import';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-file-import';
  }

  // ---------------------------------------------------------------------------
  // Data Loading & Integration Selection
  // ---------------------------------------------------------------------------

  async LoadInitialData(preferredIntegrationID?: string): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.detectChanges();

    try {
      const provider = this.RunViewToUse;
      const [summaries, recentRuns] = await Promise.all([
        this.dataService.LoadIntegrationSummaries(provider),
        this.dataService.LoadRecentRuns(DEFAULT_HISTORY_LIMIT, provider),
      ]);
      this.Summaries = summaries;
      this.RecentRuns = recentRuns;
      this.loadAvailableEntities();
      this.applyInitialIntegrationSelection(preferredIntegrationID);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Failed to initialize flat-file import wizard: ${message}`;
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  async RefreshHistory(): Promise<void> {
    try {
      this.RecentRuns = await this.dataService.LoadRecentRuns(DEFAULT_HISTORY_LIMIT, this.RunViewToUse);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not refresh import history: ${message}`;
    } finally {
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  public SelectIntegration(integrationID: string | null): void {
    this.SelectedIntegrationID = integrationID && integrationID.trim().length > 0 ? integrationID : null;
    this.refreshSavedLayoutsForSelection();
    this.persistPreferences();
    if (this.ParsedSheets.length > 0) {
      this.recomputeSuggestionsAndSlices();
    }
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  public get SelectedIntegrationName(): string | null {
    if (!this.SelectedIntegrationID) return null;
    const match = this.Summaries.find(s => UUIDsEqual(s.Integration.ID, this.SelectedIntegrationID));
    return match?.Integration.Name ?? null;
  }

  // ---------------------------------------------------------------------------
  // Step Navigation
  // ---------------------------------------------------------------------------

  public CanAdvanceFromStep(step: FlatFileWizardStep): boolean {
    if (step === 1) return this.ParsedSheets.length > 0;
    if (step === 2) return this.EditableSlices.some(s => s.TargetEntityName.trim().length > 0);
    if (step === 3) return this.DryRunReport !== null;
    return true;
  }

  public IsStepReachable(step: FlatFileWizardStep): boolean {
    if (step === 1 || step === 4) return true;
    if (step === 2) return this.ParsedSheets.length > 0;
    return this.ParsedSheets.length > 0 && this.EditableSlices.some(s => s.TargetEntityName.trim().length > 0);
  }

  public GoToStep(step: FlatFileWizardStep): void {
    if (!this.IsStepReachable(step)) return;
    if (step === 3) {
      this.RunPreflightCheck();
    }
    this.CurrentStep = step;
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  public NextStep(): void {
    if (!this.CanAdvanceFromStep(this.CurrentStep)) return;
    if (this.CurrentStep === 1) this.GoToStep(2);
    else if (this.CurrentStep === 2) this.GoToStep(3);
    else if (this.CurrentStep === 3) this.GoToStep(4);
  }

  public PreviousStep(): void {
    if (this.CurrentStep === 2) this.GoToStep(1);
    else if (this.CurrentStep === 3) this.GoToStep(2);
    else if (this.CurrentStep === 4) this.GoToStep(3);
  }

  // ---------------------------------------------------------------------------
  // Step 1: Upload & Inspect
  // ---------------------------------------------------------------------------

  public OnDragOver(event: DragEvent): void {
    event.preventDefault();
    this.IsDragOver = true;
  }

  public OnDragLeave(): void {
    this.IsDragOver = false;
  }

  public async OnDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.IsDragOver = false;
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      await this.OnFilesSelected(Array.from(files));
    }
  }

  public async OnFileInputChange(event: Event): Promise<void> {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files || input.files.length === 0) {
      return;
    }
    const files = Array.from(input.files);
    input.value = '';
    await this.OnFilesSelected(files);
  }

  /** Reads browser File objects (UTF-8 text for CSV/TSV, raw bytes for XLSX) and parses all sheets. */
  public async OnFilesSelected(files: readonly File[]): Promise<void> {
    this.ErrorMessage = null;
    const parseInputs: FlatFileParseInput[] = [];
    const sizes: number[] = [];

    try {
      for (const file of files) {
        const format = DetectFlatFileFormat(file.name);
        sizes.push(file.size);
        if (format === 'xlsx') {
          const buffer = await file.arrayBuffer();
          parseInputs.push({ FileName: file.name, Format: 'xlsx', ContentBytes: new Uint8Array(buffer) });
        } else {
          const text = await file.text();
          parseInputs.push({ FileName: file.name, Format: format, ContentText: text });
        }
      }
      this.HandleParsedFiles(parseInputs, sizes);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not read selected file: ${message}`;
      this.cdr.detectChanges();
    }
  }

  /** Parses raw flat-file inputs in the browser, profiles columns, and computes saved-layout/heuristic suggestions. */
  public HandleParsedFiles(inputs: readonly FlatFileParseInput[], rawSizes?: readonly number[]): void {
    this.ErrorMessage = null;
    try {
      for (let i = 0; i < inputs.length; i++) {
        const source = this.parseSingleUploadedSource(inputs[i], rawSizes?.[i]);
        this.upsertUploadedSource(source);
      }
      this.rebuildParsedSheets();
      this.recomputeSuggestionsAndSlices();
      this.invalidateDryRunState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Failed to parse uploaded file: ${message}`;
    } finally {
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  public RemoveUploadedFile(fileName: string): void {
    this.UploadedFiles = this.UploadedFiles.filter(
      f => f.FileName.toLowerCase() !== fileName.toLowerCase()
    );
    this.rebuildParsedSheets();
    if (this.ParsedSheets.length === 0) {
      this.MatchedSavedLayout = null;
      this.EditableSlices = [];
      this.LoadOrder = EMPTY_LOAD_ORDER;
    } else {
      this.recomputeSuggestionsAndSlices();
    }
    this.invalidateDryRunState();
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  public ClearAllFiles(): void {
    this.UploadedFiles = [];
    this.ParsedSheets = [];
    this.MatchedSavedLayout = null;
    this.EditableSlices = [];
    this.LoadOrder = EMPTY_LOAD_ORDER;
    this.LayoutName = '';
    this.invalidateDryRunState();
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  public IsSheetMatchedBySavedLayout(sheet: FlatFileParsedSheet): boolean {
    if (!this.MatchedSavedLayout) return false;
    const hash = sheet.Fingerprint.Hash || ComputeLayoutFingerprint(sheet.Headers, sheet.SheetName).Hash;
    return hash === this.MatchedSavedLayout.FingerprintHash;
  }

  public FormatSize(bytes: number): string {
    return FormatFileSize(bytes);
  }

  public get TotalUploadedRows(): number {
    return this.ParsedSheets.reduce((sum, sheet) => sum + sheet.RowCount, 0);
  }

  // ---------------------------------------------------------------------------
  // Step 2: Review & Map Columns
  // ---------------------------------------------------------------------------

  public AddEntitySlice(sheetKey?: string): void {
    const sheet = this.findSheetByKey(sheetKey) ?? this.ParsedSheets[0];
    if (!sheet) return;
    const slice = CreateEmptyEditableSlice(`slice-${this.sliceSequence++}`, sheet, undefined);
    this.EditableSlices = [...this.EditableSlices, slice];
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public RemoveEntitySlice(sliceID: string): void {
    this.EditableSlices = this.EditableSlices.filter(s => s.SliceID !== sliceID);
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public OnSliceSheetChange(slice: FlatFileEditableSlice, sheetKey: string): void {
    const sheet = this.findSheetByKey(sheetKey);
    if (!sheet) return;
    slice.SourceFileName = sheet.FileName;
    slice.SourceSheetName = sheet.SheetName;
    const fresh = CreateEmptyEditableSlice(slice.SliceID, sheet, this.findEntityByName(slice.TargetEntityName));
    slice.ColumnMappings = fresh.ColumnMappings;
    slice.QuantityColumn = '';
    slice.SplitAmountColumns = [];
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public OnSliceEntityChange(slice: FlatFileEditableSlice, entityName: string): void {
    const entity = this.findEntityByName(entityName);
    slice.TargetEntityName = entity?.Name ?? entityName;
    slice.TargetEntityID = entity?.ID;
    this.applySuggestionsForSingleSlice(slice, entity);
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public OnColumnDestinationChange(
    _slice: FlatFileEditableSlice,
    mapping: FlatFileEditableColumnMapping,
    fieldName: string
  ): void {
    mapping.DestinationField = fieldName;
    mapping.BadgeKind = fieldName.trim().length > 0 ? 'manual' : 'unmapped';
    mapping.Rationale = fieldName.trim().length > 0 ? 'Manually mapped by user' : undefined;
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public ToggleExternalKey(_slice: FlatFileEditableSlice, mapping: FlatFileEditableColumnMapping): void {
    mapping.IsExternalKey = !mapping.IsExternalKey;
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public AddReferenceMapping(slice: FlatFileEditableSlice): void {
    const fkFields = this.GetReferenceFieldOptions(slice.TargetEntityName);
    const firstFk = fkFields[0];
    const parents = this.GetAvailableParentEntities(slice);
    slice.ReferenceMappings = [
      ...slice.ReferenceMappings,
      {
        DestinationField: firstFk?.Name ?? '',
        ParentEntityName: firstFk?.RelatedEntityName ?? parents[0] ?? '',
        SourceParentKeyColumn: slice.ColumnMappings[0]?.SourceColumn ?? '',
        IsRequired: firstFk ? !firstFk.AllowsNull : true,
      },
    ];
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public RemoveReferenceMapping(slice: FlatFileEditableSlice, index: number): void {
    slice.ReferenceMappings = slice.ReferenceMappings.filter((_, idx) => idx !== index);
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public OnReferenceChanged(): void {
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public ToggleRowExpansion(slice: FlatFileEditableSlice, enabled: boolean): void {
    slice.ExpansionEnabled = enabled;
    if (!enabled) {
      slice.QuantityColumn = '';
      slice.SplitAmountColumns = [];
      slice.SequenceFieldName = '';
    }
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public ToggleSplitAmountColumn(slice: FlatFileEditableSlice, columnName: string): void {
    const exists = slice.SplitAmountColumns.includes(columnName);
    slice.SplitAmountColumns = exists
      ? slice.SplitAmountColumns.filter(c => c !== columnName)
      : [...slice.SplitAmountColumns, columnName];
    this.invalidateDryRunState();
    this.cdr.detectChanges();
  }

  public OnSaveLayoutPreferenceChange(enabled: boolean): void {
    this.SaveLayoutForReuse = enabled;
    this.persistPreferences();
    this.cdr.detectChanges();
  }

  public GetSliceSheetKey(slice: FlatFileEditableSlice): string {
    return BuildSheetKey(slice.SourceFileName, slice.SourceSheetName);
  }

  public GetSheetKey(sheet: FlatFileParsedSheet): string {
    return BuildSheetKey(sheet.FileName, sheet.SheetName);
  }

  public GetEntityFields(entityName: string): FlatFileEntityFieldDescriptor[] {
    const entity = this.findEntityByName(entityName);
    if (!entity) return [];
    return entity.Fields.filter(f => !f.IsVirtual && !f.IsReadOnly && !f.Name.startsWith('__mj'));
  }

  public GetReferenceFieldOptions(entityName: string): FlatFileEntityFieldDescriptor[] {
    const entity = this.findEntityByName(entityName);
    if (!entity) return [];
    return entity.Fields.filter(f => Boolean(f.RelatedEntityName));
  }

  public GetAvailableParentEntities(slice: FlatFileEditableSlice): string[] {
    const inScope = new Set<string>();
    for (const s of this.EditableSlices) {
      if (s.TargetEntityName && s.TargetEntityName.toLowerCase() !== slice.TargetEntityName.toLowerCase()) {
        inScope.add(s.TargetEntityName);
      }
    }
    for (const e of this.AvailableEntities) {
      if (e.Name.toLowerCase() !== slice.TargetEntityName.toLowerCase()) {
        inScope.add(e.Name);
      }
    }
    return Array.from(inScope);
  }

  public GetBadgeLabel(badgeKind: FlatFileEditableColumnMapping['BadgeKind']): string {
    if (badgeKind === 'saved-layout') return 'Saved Layout';
    if (badgeKind === 'exact') return 'Exact';
    if (badgeKind === 'smart') return 'Smart Match';
    if (badgeKind === 'manual') return 'Manual';
    return 'Unmapped';
  }

  public GetUniqueLayerNumbers(): number[] {
    const seen = new Set<number>();
    for (const entry of this.LoadOrder.Layers) {
      seen.add(entry.Layer);
    }
    return Array.from(seen).sort((a, b) => a - b);
  }

  public GetLayerEntities(layerNumber: number): string[] {
    return this.LoadOrder.Layers.filter(l => l.Layer === layerNumber).map(l => l.EntityName);
  }

  // ---------------------------------------------------------------------------
  // Step 3: Pre-Flight Validation (Dry Run)
  // ---------------------------------------------------------------------------

  public RunPreflightCheck(): FlatFileDryRunReport | null {
    if (this.ParsedSheets.length === 0 || this.EditableSlices.length === 0) {
      this.CurrentImportPlan = null;
      this.DryRunReport = null;
      return null;
    }

    const mappingSpec = BuildMappingSpecFromEditableSlices(
      this.EditableSlices,
      this.ParsedSheets,
      this.LayoutName,
      this.RejectOnValidationError,
      this.SaveLayoutForReuse
    );
    const plan = SplitAndLinkRows(this.ParsedSheets, mappingSpec, this.AvailableEntities);
    this.CurrentImportPlan = plan;
    this.DryRunReport = plan.DryRun;
    this.LoadOrder = plan.LoadOrder;
    this.cdr.detectChanges();
    this.emitAgentContext();
    return plan.DryRun;
  }

  public OnRejectOnErrorChange(enabled: boolean): void {
    this.RejectOnValidationError = enabled;
    this.persistPreferences();
    if (this.CurrentStep === 3) {
      this.RunPreflightCheck();
    } else {
      this.cdr.detectChanges();
    }
  }

  public SetValidationFilter(filter: FlatFileValidationFilter): void {
    this.ValidationFilter = filter;
    this.cdr.detectChanges();
  }

  public GetFilteredIssues(): FlatFileValidationIssue[] {
    const issues = this.DryRunReport?.Issues ?? [];
    if (this.ValidationFilter === 'all') return issues;
    return issues.filter(issue => issue.Severity === this.ValidationFilter);
  }

  public get CanExecuteImport(): boolean {
    if (this.IsImporting || !this.SelectedIntegrationID) return false;
    if (this.UploadedFiles.length === 0 || !this.DryRunReport) return false;
    if (this.LoadOrder.HasCycles) return false;
    if (this.RejectOnValidationError && !this.DryRunReport.IsValid) return false;
    return this.EditableSlices.some(s => s.TargetEntityName.trim().length > 0);
  }

  // ---------------------------------------------------------------------------
  // Step 4: Execute Import & Past Imports Retry
  // ---------------------------------------------------------------------------

  public async RunImport(retryOfRunID?: string): Promise<FlatFileImportExecutionOutcome | null> {
    const dryRun = this.RunPreflightCheck();
    if (!this.SelectedIntegrationID) {
      this.ErrorMessage = 'Select a Company Integration before running an import.';
      this.cdr.detectChanges();
      return null;
    }
    if (!dryRun || (this.RejectOnValidationError && !dryRun.IsValid)) {
      this.ErrorMessage = 'Resolve all pre-flight validation errors before running the import.';
      this.cdr.detectChanges();
      return null;
    }

    const request = this.buildRunActionRequest(retryOfRunID);
    return this.executeImportRequest(request);
  }

  /** Retries a previous run idempotently by forwarding RetryOfRunID to Run Flat File Import. */
  public async RetryImport(runID: string): Promise<FlatFileImportExecutionOutcome | null> {
    this.ActiveRetryRunID = runID;
    this.ErrorMessage = null;

    if (this.UploadedFiles.length === 0 || this.EditableSlices.length === 0) {
      this.InfoBanner =
        `Retry queued for run ${runID}. Upload the source file to re-run idempotently — unchanged rows already synced will be skipped automatically.`;
      this.CurrentStep = 1;
      this.cdr.detectChanges();
      return null;
    }

    return this.RunImport(runID);
  }

  public ResetWizardForNewImport(): void {
    this.ClearAllFiles();
    this.LastImportResult = null;
    this.ActiveRetryRunID = null;
    this.InfoBanner = null;
    this.ErrorMessage = null;
    this.CurrentStep = 1;
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  public GetRunStatusBadgeClass(color: ActivityFeedItem['StatusColor']): string {
    return `status-badge status-badge--${color}`;
  }

  // ---------------------------------------------------------------------------
  // Private Helpers
  // ---------------------------------------------------------------------------

  private loadAvailableEntities(): void {
    if (this._entityDescriptorsOverride) {
      this.AvailableEntities = [...this._entityDescriptorsOverride].sort((a, b) =>
        a.Name.localeCompare(b.Name)
      );
      return;
    }
    this.AvailableEntities = ExtractEntityDescriptorsFromMetadata(this.ProviderToUse);
  }

  private applyInitialIntegrationSelection(preferredID?: string): void {
    if (preferredID) {
      const matched = this.Summaries.find(s => UUIDsEqual(s.Integration.ID, preferredID));
      if (matched) {
        this.SelectedIntegrationID = matched.Integration.ID;
        this.refreshSavedLayoutsForSelection();
        return;
      }
    }
    const firstActive = this.Summaries.find(s => s.Integration.IsActive) ?? this.Summaries[0];
    this.SelectedIntegrationID = firstActive?.Integration.ID ?? null;
    this.refreshSavedLayoutsForSelection();
  }

  private refreshSavedLayoutsForSelection(): void {
    if (!this.SelectedIntegrationID) {
      this.SavedLayouts = [];
      return;
    }
    const summary = this.Summaries.find(s => UUIDsEqual(s.Integration.ID, this.SelectedIntegrationID));
    this.SavedLayouts = ReadSavedLayoutsFromConfig(summary?.Integration.Configuration);
  }

  private parseSingleUploadedSource(
    input: FlatFileParseInput,
    rawSize?: number
  ): FlatFileUploadedSource {
    const format = input.Format ?? DetectFlatFileFormat(input.FileName);
    const sheets = ParseFlatFileInput(input);
    const contentBase64 =
      format === 'xlsx' && input.ContentBytes
        ? EncodeUint8ArrayToBase64(input.ContentBytes)
        : undefined;
    const sizeBytes = rawSize ?? input.ContentBytes?.byteLength ?? input.ContentText?.length ?? 0;

    return {
      FileName: input.FileName,
      Format: format,
      SizeBytes: sizeBytes,
      ContentText: format === 'xlsx' ? undefined : input.ContentText,
      ContentBase64: contentBase64,
      Sheets: sheets,
    };
  }

  private upsertUploadedSource(source: FlatFileUploadedSource): void {
    const idx = this.UploadedFiles.findIndex(
      f => f.FileName.toLowerCase() === source.FileName.toLowerCase()
    );
    if (idx >= 0) {
      this.UploadedFiles = this.UploadedFiles.map((item, i) => (i === idx ? source : item));
    } else {
      this.UploadedFiles = [...this.UploadedFiles, source];
    }
  }

  private rebuildParsedSheets(): void {
    const allSheets: FlatFileParsedSheet[] = [];
    for (const file of this.UploadedFiles) {
      allSheets.push(...file.Sheets);
    }
    this.ParsedSheets = allSheets;
  }

  private recomputeSuggestionsAndSlices(): void {
    const suggestionResult = SuggestColumnMappings(
      this.ParsedSheets,
      this.AvailableEntities,
      this.SavedLayouts
    );
    this.MatchedSavedLayout = suggestionResult.MatchedSavedLayout;

    if (this.MatchedSavedLayout) {
      this.LayoutName = this.MatchedSavedLayout.Name;
      this.EditableSlices = BuildEditableSlicesFromSavedLayout(
        this.MatchedSavedLayout,
        this.ParsedSheets,
        this.AvailableEntities
      );
    } else {
      if (!this.LayoutName && this.ParsedSheets[0]) {
        this.LayoutName = `${this.ParsedSheets[0].SheetName} Import`;
      }
      this.EditableSlices = BuildEditableSlicesFromSuggestions(
        this.ParsedSheets,
        suggestionResult.Suggestions,
        this.AvailableEntities
      );
    }
    this.sliceSequence = this.EditableSlices.length + 1;
    this.recomputeLoadOrder();
  }

  private applySuggestionsForSingleSlice(
    slice: FlatFileEditableSlice,
    entity: FlatFileEntityDescriptor | undefined
  ): void {
    if (!entity) return;
    const sheet = this.findSheetByKey(BuildSheetKey(slice.SourceFileName, slice.SourceSheetName));
    if (!sheet) return;
    const result = SuggestColumnMappings([sheet], [entity], []);
    const byCol = new Map(result.Suggestions.map(s => [s.SourceColumn, s]));
    for (const mapping of slice.ColumnMappings) {
      const hit = byCol.get(mapping.SourceColumn);
      if (hit) {
        mapping.DestinationField = hit.SuggestedFieldName;
        mapping.Confidence = hit.Confidence;
        mapping.Rationale = hit.Rationale;
        mapping.BadgeKind = hit.MatchedBy === 'exact' ? 'exact' : 'smart';
      } else {
        mapping.DestinationField = '';
        mapping.BadgeKind = 'unmapped';
      }
    }
  }

  private recomputeLoadOrder(): void {
    const selected = this.collectSelectedEntityDescriptors();
    if (selected.length === 0) {
      this.LoadOrder = EMPTY_LOAD_ORDER;
      return;
    }
    this.LoadOrder = ComputeEntityLoadOrder(selected);
  }

  private collectSelectedEntityDescriptors(): FlatFileEntityDescriptor[] {
    const byName = new Map<string, FlatFileEntityDescriptor>();
    for (const slice of this.EditableSlices) {
      const name = slice.TargetEntityName.trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      if (byName.has(lower)) continue;

      const base = this.findEntityByName(name) ?? {
        ID: slice.TargetEntityID ?? name,
        Name: name,
        Fields: [],
      };
      byName.set(lower, this.enrichDescriptorWithSliceRefs(base, slice));
    }
    return Array.from(byName.values());
  }

  private enrichDescriptorWithSliceRefs(
    base: FlatFileEntityDescriptor,
    slice: FlatFileEditableSlice
  ): FlatFileEntityDescriptor {
    if (slice.ReferenceMappings.length === 0) return base;
    const fields = [...base.Fields];
    for (const ref of slice.ReferenceMappings) {
      if (!ref.DestinationField || !ref.ParentEntityName) continue;
      const exists = fields.some(f => f.Name.toLowerCase() === ref.DestinationField.toLowerCase());
      if (!exists) {
        fields.push({
          Name: ref.DestinationField,
          Type: 'uniqueidentifier',
          AllowsNull: !ref.IsRequired,
          HasDefault: false,
          IsPrimaryKey: false,
          RelatedEntityName: ref.ParentEntityName,
        });
      }
    }
    return { ...base, Fields: fields };
  }

  private buildRunActionRequest(retryOfRunID?: string): FlatFileRunActionRequest {
    const mappingSpec = BuildMappingSpecFromEditableSlices(
      this.EditableSlices,
      this.ParsedSheets,
      this.LayoutName,
      this.RejectOnValidationError,
      this.SaveLayoutForReuse
    );
    return {
      CompanyIntegrationID: this.SelectedIntegrationID ?? '',
      Files: BuildActionFilesPayload(this.UploadedFiles),
      MappingSpec: mappingSpec,
      DryRunOnly: false,
      RetryOfRunID: retryOfRunID ?? this.ActiveRetryRunID ?? undefined,
      SaveLayoutForReuse: this.SaveLayoutForReuse,
    };
  }

  private async executeImportRequest(
    request: FlatFileRunActionRequest
  ): Promise<FlatFileImportExecutionOutcome> {
    this.IsImporting = true;
    this.ErrorMessage = null;
    this.InfoBanner = null;
    this.cdr.detectChanges();

    try {
      const executor: FlatFileImportExecutor =
        this.ExecuteImportFn ?? (req => this.dataService.RunFlatFileImport(req));
      const outcome = await executor(request);
      this.LastImportResult = outcome;
      this.ActiveRetryRunID = null;
      this.CurrentStep = 4;
      await this.RefreshHistory();
      return outcome;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Flat file import failed: ${message}`;
      const failed: FlatFileImportExecutionOutcome = {
        Success: false,
        Message: message,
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
      };
      this.LastImportResult = failed;
      return failed;
    } finally {
      this.IsImporting = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  private invalidateDryRunState(): void {
    this.CurrentImportPlan = null;
    this.DryRunReport = null;
  }

  private findSheetByKey(sheetKey?: string): FlatFileParsedSheet | undefined {
    if (!sheetKey) return undefined;
    return this.ParsedSheets.find(s => BuildSheetKey(s.FileName, s.SheetName) === sheetKey);
  }

  private findEntityByName(entityName: string): FlatFileEntityDescriptor | undefined {
    const lower = entityName.trim().toLowerCase();
    return this.AvailableEntities.find(e => e.Name.toLowerCase() === lower);
  }

  private readPreferences(): FlatFileWizardPreferences {
    return ReadUserJsonSetting<FlatFileWizardPreferences>(
      FlatFileImportWizardComponent.PREFS_SETTING,
      {},
      raw => ({
        LastCompanyIntegrationID:
          typeof raw['LastCompanyIntegrationID'] === 'string'
            ? raw['LastCompanyIntegrationID']
            : undefined,
        SaveLayoutForReuse:
          typeof raw['SaveLayoutForReuse'] === 'boolean' ? raw['SaveLayoutForReuse'] : undefined,
        RejectOnValidationError:
          typeof raw['RejectOnValidationError'] === 'boolean'
            ? raw['RejectOnValidationError']
            : undefined,
      })
    );
  }

  private persistPreferences(): void {
    WriteUserJsonSettingDebounced(FlatFileImportWizardComponent.PREFS_SETTING, {
      LastCompanyIntegrationID: this.SelectedIntegrationID ?? undefined,
      SaveLayoutForReuse: this.SaveLayoutForReuse,
      RejectOnValidationError: this.RejectOnValidationError,
    });
  }

  private emitAgentContext(): void {
    if (!this.navigationService) return;
    const context = BuildFlatFileImportAgentContext({
      IsLoading: this.IsLoading,
      CurrentStep: this.CurrentStep,
      SelectedIntegrationName: this.SelectedIntegrationName,
      UploadedFileNames: this.UploadedFiles.map(f => f.FileName),
      TargetEntityNames: this.LoadOrder.OrderedEntityNames,
      MatchedSavedLayoutName: this.MatchedSavedLayout?.Name ?? null,
      PlannedRecordCount: this.DryRunReport?.TotalPlannedRecords ?? 0,
      ValidationErrorCount: this.DryRunReport?.ErrorCount ?? 0,
      ValidationWarningCount: this.DryRunReport?.WarningCount ?? 0,
      RecentRunCount: this.RecentRuns.length,
    });
    this.navigationService.SetAgentContext(this, context);
  }

  /** Registers read-only navigation/refresh tools; live imports remain strictly user-driven. */
  private registerAgentTools(): void {
    if (!this.navigationService) return;
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchIntegrationSurface',
        Description:
          'Switch to a different Integration surface. Valid surfaces: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.',
        ParameterSchema: { type: 'object', properties: { surface: { type: 'string' } }, required: ['surface'] },
        Handler: async (params: Record<string, unknown>) => this.toolSwitchSurface(params),
      },
      {
        Name: 'RefreshImportHistory',
        Description: 'Reload the recent flat-file import run history.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.RefreshHistory();
          return { Success: true };
        },
      },
    ]);
  }

  private async toolSwitchSurface(params: Record<string, unknown>): Promise<AgentToolResult> {
    const surface = ResolveIntegrationSurface(params['surface']);
    if (!surface) {
      return {
        Success: false,
        ErrorMessage:
          'Invalid surface. Expected one of: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.',
      };
    }
    const tabId = await this.navigationService.OpenNavItemByName(NavLabelForSurface(surface));
    return tabId ? { Success: true } : { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
  }
}

/** Tree-shaking prevention loader for IntegrationFlatFileImport @RegisterClass registration. */
export function LoadFlatFileImportWizardComponent(): void {
  // Importing this module causes @RegisterClass(BaseResourceComponent, 'IntegrationFlatFileImport') to execute.
}
