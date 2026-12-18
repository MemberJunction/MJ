import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Metadata, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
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
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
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
import { FlatFileImportClientService } from './flat-file-import-client.service';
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
  type FlatFileIntegrationOption,
  type FlatFilePreviewExecutor,
  type FlatFileRecentRunSummary,
  type FlatFileRunActionRequest,
  type FlatFileRunStatusColor,
  type FlatFileStorageUploadResult,
  type FlatFileStorageUploader,
  type FlatFileUploadedSource,
  type FlatFileValidationFilter,
  type FlatFileWizardPreferences,
  type FlatFileWizardStateSnapshot,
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
 * Reusable L2 end-user 4-step Flat File Import Wizard powered by MemberJunction Integrations,
 * MJ AI Prompts (`Flat File Column Mapping`), and optional MJ File Storage uploads.
 *
 * Embeddable inside any MemberJunction dashboard, card, or standalone Angular application with
 * zero dependency on Angular Router or MJ Explorer host services.
 */
@Component({
  standalone: true,
  selector: 'mj-flat-file-import-wizard',
  imports: [
    CommonModule,
    FormsModule,
    SharedGenericModule,
    MJAlertComponent,
    MJButtonDirective,
    MJEmptyStateComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
    MJSwitchComponent,
  ],
  templateUrl: './flat-file-import-wizard.component.html',
  styleUrls: ['./flat-file-import-wizard.component.css'],
})
export class FlatFileImportWizardWidgetComponent implements OnInit, OnDestroy {
  private static readonly PREFS_SETTING = 'mj.integrations.flatFileImport.prefs.v1';

  /** Optional explicit Company Integration ID to pre-select (or lock when ShowIntegrationPicker is false). */
  @Input() CompanyIntegrationID: string | null = null;

  /** Controls whether the header connection dropdown is shown (set false when embedded for a fixed connection). */
  @Input() ShowIntegrationPicker = true;

  /** Optional metadata provider override (defaults to global Metadata.Provider). */
  @Input() Provider: IMetadataProvider | null = null;

  /** Optional list of allowed target MJ entity names constraining suggestions and entity pickers. */
  @Input()
  set TargetEntityNames(value: string[] | null) {
    this._targetEntityNames = value && value.length > 0 ? [...value] : null;
    this.loadAvailableEntities();
  }
  get TargetEntityNames(): string[] | null {
    return this._targetEntityNames;
  }

  /** Optional entity descriptors override (defaults to live Provider metadata). */
  @Input()
  set EntityDescriptors(value: FlatFileEntityDescriptor[] | null) {
    this._entityDescriptorsOverride = value;
    this.loadAvailableEntities();
    if (value) {
      this.recomputeLoadOrder();
    }
  }
  get EntityDescriptors(): FlatFileEntityDescriptor[] | null {
    return this._entityDescriptorsOverride;
  }

  /** Optional host callback uploading browser Files to MJ File Storage so imports send StoragePath instead of inline bytes. */
  @Input() UploadFileToStorageFn: FlatFileStorageUploader | null = null;

  /** Optional preview callback overriding FlatFileImportClientService.PreviewFlatFileImport (AI mapping). */
  @Input() PreviewImportFn: FlatFilePreviewExecutor | null = null;

  /** Optional execution callback overriding FlatFileImportClientService.RunFlatFileImport. */
  @Input() ExecuteImportFn: FlatFileImportExecutor | null = null;

  /** Optional loader overriding FlatFileImportClientService.LoadIntegrations. */
  @Input() LoadIntegrationsFn: (() => Promise<FlatFileIntegrationOption[]>) | null = null;

  /** Optional loader overriding FlatFileImportClientService.LoadRecentRuns. */
  @Input() LoadRecentRunsFn:
    | ((limit: number, companyIntegrationID: string | null) => Promise<FlatFileRecentRunSummary[]>)
    | null = null;

  /** Emitted after every import run completes (succeeded, rejected by pre-flight, or errored). */
  @Output() ImportCompleted = new EventEmitter<FlatFileImportExecutionOutcome>();

  /** Emitted whenever wizard step, uploaded files, load order, or validation state changes. */
  @Output() StateChanged = new EventEmitter<FlatFileWizardStateSnapshot>();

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
  public IsSuggestingWithAi = false;
  public ErrorMessage: string | null = null;
  public InfoBanner: string | null = null;

  // Integration & metadata state
  public Summaries: FlatFileIntegrationOption[] = [];
  public SelectedIntegrationID: string | null = null;
  public AvailableEntities: FlatFileEntityDescriptor[] = [];
  public SavedLayouts: FlatFileSavedLayout[] = [];
  public RecentRuns: FlatFileRecentRunSummary[] = [];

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
  private _targetEntityNames: string[] | null = null;
  private sliceSequence = 1;
  private readonly clientService = inject(FlatFileImportClientService);
  private readonly cdr = inject(ChangeDetectorRef);

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async ngOnInit(): Promise<void> {
    const prefs = this.readPreferences();
    this.SaveLayoutForReuse = prefs.SaveLayoutForReuse ?? true;
    this.RejectOnValidationError = prefs.RejectOnValidationError ?? true;

    await this.LoadInitialData(this.CompanyIntegrationID ?? prefs.LastCompanyIntegrationID);
  }

  ngOnDestroy(): void {
    void this.flushPreferences();
  }

  // ---------------------------------------------------------------------------
  // Data Loading & Integration Selection
  // ---------------------------------------------------------------------------

  async LoadInitialData(preferredIntegrationID?: string): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.detectChanges();

    try {
      const targetID = preferredIntegrationID ?? this.CompanyIntegrationID ?? null;
      const [summaries, recentRuns] = await Promise.all([
        this.LoadIntegrationsFn
          ? this.LoadIntegrationsFn()
          : this.clientService.LoadIntegrations(this.effectiveProvider),
        this.LoadRecentRunsFn
          ? this.LoadRecentRunsFn(DEFAULT_HISTORY_LIMIT, targetID)
          : this.clientService.LoadRecentRuns(DEFAULT_HISTORY_LIMIT, this.ShowIntegrationPicker ? null : targetID, this.effectiveProvider),
      ]);
      this.Summaries = summaries;
      this.RecentRuns = recentRuns;
      this.loadAvailableEntities();
      this.applyInitialIntegrationSelection(preferredIntegrationID ?? undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Failed to initialize flat-file import wizard: ${message}`;
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
      this.emitStateChanged();
    }
  }

  async RefreshHistory(): Promise<void> {
    try {
      const filterId = this.ShowIntegrationPicker ? null : this.SelectedIntegrationID;
      this.RecentRuns = this.LoadRecentRunsFn
        ? await this.LoadRecentRunsFn(DEFAULT_HISTORY_LIMIT, filterId)
        : await this.clientService.LoadRecentRuns(DEFAULT_HISTORY_LIMIT, filterId, this.effectiveProvider);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not refresh import history: ${message}`;
    } finally {
      this.cdr.detectChanges();
      this.emitStateChanged();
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
    this.emitStateChanged();
  }

  public get SelectedIntegrationName(): string | null {
    if (!this.SelectedIntegrationID) return null;
    const match = this.Summaries.find(s => UUIDsEqual(s.ID, this.SelectedIntegrationID));
    return match?.Name ?? null;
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
    this.emitStateChanged();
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
    const storageUploads: Array<FlatFileStorageUploadResult | undefined> = [];

    try {
      for (const file of files) {
        const format = DetectFlatFileFormat(file.name);
        sizes.push(file.size);
        if (format === 'xlsx') {
          const bytes = await readBrowserFileBytes(file);
          parseInputs.push({ FileName: file.name, Format: 'xlsx', ContentBytes: bytes });
        } else {
          const text = await readBrowserFileText(file);
          parseInputs.push({ FileName: file.name, Format: format, ContentText: text });
        }
        storageUploads.push(this.UploadFileToStorageFn ? await this.UploadFileToStorageFn(file) : undefined);
      }
      this.HandleParsedFiles(parseInputs, sizes, storageUploads);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not read selected file: ${message}`;
      this.cdr.detectChanges();
    }
  }

  /** Parses raw flat-file inputs in the browser, profiles columns, and computes saved-layout/heuristic suggestions. */
  public HandleParsedFiles(
    inputs: readonly FlatFileParseInput[],
    rawSizes?: readonly number[],
    storageUploads?: readonly (FlatFileStorageUploadResult | undefined)[]
  ): void {
    this.ErrorMessage = null;
    try {
      for (let i = 0; i < inputs.length; i++) {
        const source = this.parseSingleUploadedSource(inputs[i], rawSizes?.[i], storageUploads?.[i]);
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
      this.emitStateChanged();
    }
  }

  /**
   * Invokes the server-side `Preview Flat File Import` action (`Flat File Column Mapping` MJ: AI Prompt)
   * and merges AI-suggested column mappings into the editable Step 2 slices.
   */
  public async RequestAiSuggestions(): Promise<void> {
    if (this.ParsedSheets.length === 0 || this.IsSuggestingWithAi) {
      return;
    }
    this.IsSuggestingWithAi = true;
    this.ErrorMessage = null;
    this.InfoBanner = null;
    this.cdr.detectChanges();

    try {
      const previewExecutor: FlatFilePreviewExecutor =
        this.PreviewImportFn ??
        (req => this.clientService.PreviewFlatFileImport(req, this.effectiveProvider));
      const outcome = await previewExecutor({
        CompanyIntegrationID: this.SelectedIntegrationID ?? undefined,
        Files: BuildActionFilesPayload(this.UploadedFiles),
        TargetEntityNames: this._targetEntityNames ?? undefined,
        UseAiSuggestions: true,
      });

      if (!outcome.Success) {
        this.ErrorMessage = outcome.Message || 'AI column mapping suggestions failed.';
        return;
      }

      if (outcome.MatchedSavedLayout) {
        this.MatchedSavedLayout = outcome.MatchedSavedLayout;
        this.LayoutName = outcome.MatchedSavedLayout.Name;
        this.EditableSlices = BuildEditableSlicesFromSavedLayout(
          outcome.MatchedSavedLayout,
          this.ParsedSheets,
          this.AvailableEntities
        );
        this.InfoBanner = `Matched saved layout "${outcome.MatchedSavedLayout.Name}" from the server.`;
      } else if (outcome.Suggestions.length > 0) {
        this.MatchedSavedLayout = null;
        this.EditableSlices = BuildEditableSlicesFromSuggestions(
          this.ParsedSheets,
          outcome.Suggestions,
          this.AvailableEntities
        );
        this.InfoBanner = `Applied ${outcome.Suggestions.length} AI-suggested column mapping(s). Review before running pre-flight.`;
      } else {
        this.InfoBanner =
          'No additional AI column suggestions were returned; keeping current column mappings.';
      }

      this.recomputeLoadOrder();
      this.invalidateDryRunState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not generate AI column suggestions: ${message}`;
    } finally {
      this.IsSuggestingWithAi = false;
      this.cdr.detectChanges();
      this.emitStateChanged();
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
    this.emitStateChanged();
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
    this.emitStateChanged();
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
    this.emitStateChanged();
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
    this.emitStateChanged();
  }

  public GetRunStatusBadgeClass(color: FlatFileRunStatusColor): string {
    return `status-badge status-badge--${color}`;
  }

  // ---------------------------------------------------------------------------
  // Private Helpers
  // ---------------------------------------------------------------------------

  private get effectiveProvider(): IMetadataProvider | null {
    return this.Provider ?? Metadata.Provider;
  }

  private loadAvailableEntities(): void {
    const baseEntities = this._entityDescriptorsOverride
      ? [...this._entityDescriptorsOverride]
      : ExtractEntityDescriptorsFromMetadata(this.effectiveProvider);

    const allowed = this._targetEntityNames
      ? new Set(this._targetEntityNames.map(n => n.trim().toLowerCase()))
      : null;

    this.AvailableEntities = (
      allowed ? baseEntities.filter(e => allowed.has(e.Name.trim().toLowerCase())) : baseEntities
    ).sort((a, b) => a.Name.localeCompare(b.Name));
  }

  private applyInitialIntegrationSelection(preferredID?: string): void {
    const candidateID = this.CompanyIntegrationID ?? preferredID;
    if (candidateID) {
      const matched = this.Summaries.find(s => UUIDsEqual(s.ID, candidateID));
      if (matched) {
        this.SelectedIntegrationID = matched.ID;
        this.refreshSavedLayoutsForSelection();
        return;
      }
      if (!this.ShowIntegrationPicker) {
        this.SelectedIntegrationID = candidateID;
        this.refreshSavedLayoutsForSelection();
        return;
      }
    }
    const firstActive = this.Summaries.find(s => s.IsActive) ?? this.Summaries[0];
    this.SelectedIntegrationID = firstActive?.ID ?? null;
    this.refreshSavedLayoutsForSelection();
  }

  private refreshSavedLayoutsForSelection(): void {
    if (!this.SelectedIntegrationID) {
      this.SavedLayouts = [];
      return;
    }
    const summary = this.Summaries.find(s => UUIDsEqual(s.ID, this.SelectedIntegrationID));
    this.SavedLayouts = ReadSavedLayoutsFromConfig(summary?.Configuration);
  }

  private parseSingleUploadedSource(
    input: FlatFileParseInput,
    rawSize?: number,
    storageUpload?: FlatFileStorageUploadResult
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
      StoragePath: storageUpload?.StoragePath,
      StorageAccountID: storageUpload?.StorageAccountID,
      StorageAccountName: storageUpload?.StorageAccountName,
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
        this.ExecuteImportFn ??
        (req => this.clientService.RunFlatFileImport(req, this.effectiveProvider));
      const outcome = await executor(request);
      this.LastImportResult = outcome;
      this.ActiveRetryRunID = null;
      this.CurrentStep = 4;
      await this.RefreshHistory();
      this.ImportCompleted.emit(outcome);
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
      this.ImportCompleted.emit(failed);
      return failed;
    } finally {
      this.IsImporting = false;
      this.cdr.detectChanges();
      this.emitStateChanged();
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
    try {
      const rawText = UserInfoEngine.Instance.GetSetting(FlatFileImportWizardWidgetComponent.PREFS_SETTING);
      if (!rawText) {
        return {};
      }
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const raw = parsed as Record<string, unknown>;
      return {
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
      };
    } catch {
      return {};
    }
  }

  private persistPreferences(): void {
    try {
      const payload: FlatFileWizardPreferences = {
        LastCompanyIntegrationID: this.SelectedIntegrationID ?? undefined,
        SaveLayoutForReuse: this.SaveLayoutForReuse,
        RejectOnValidationError: this.RejectOnValidationError,
      };
      UserInfoEngine.Instance.SetSettingDebounced(
        FlatFileImportWizardWidgetComponent.PREFS_SETTING,
        JSON.stringify(payload)
      );
    } catch {
      // Ignore preference write failures when UserInfoEngine is uninitialized in isolated hosts/tests.
    }
  }

  private async flushPreferences(): Promise<void> {
    try {
      if (UserInfoEngine.Instance.HasPendingSettings) {
        await UserInfoEngine.Instance.FlushPendingSettings();
      }
    } catch {
      // Ignore flush failures in isolated hosts/tests.
    }
  }

  private emitStateChanged(): void {
    this.StateChanged.emit({
      IsLoading: this.IsLoading,
      CurrentStep: this.CurrentStep,
      SelectedIntegrationID: this.SelectedIntegrationID,
      SelectedIntegrationName: this.SelectedIntegrationName,
      UploadedFileNames: this.UploadedFiles.map(f => f.FileName),
      TargetEntityNames: this.LoadOrder.OrderedEntityNames,
      MatchedSavedLayoutName: this.MatchedSavedLayout?.Name ?? null,
      PlannedRecordCount: this.DryRunReport?.TotalPlannedRecords ?? 0,
      ValidationErrorCount: this.DryRunReport?.ErrorCount ?? 0,
      ValidationWarningCount: this.DryRunReport?.WarningCount ?? 0,
      RecentRunCount: this.RecentRuns.length,
    });
  }
}

async function readBrowserFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read '${file.name}' as text.`));
    reader.readAsText(file);
  });
}

async function readBrowserFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        resolve(new Uint8Array());
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read '${file.name}' as bytes.`));
    reader.readAsArrayBuffer(file);
  });
}
