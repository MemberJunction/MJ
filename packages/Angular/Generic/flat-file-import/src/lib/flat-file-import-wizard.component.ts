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
import { type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ComputeEntityLoadOrder,
  ComputeLayoutFingerprint,
  FormatEscapedCompositeKey,
  HasStructuralValidationErrors,
  ParseFlatFileInput,
  ParseFlatFileInputAsync,
  ResolveSavedLayoutSheetAssignments,
  SplitAndLinkRows,
  SuggestColumnMappings,
  type FlatFileColumnSuggestion,
  type FlatFileDryRunReport,
  type FlatFileEntityDescriptor,
  type FlatFileEntityFieldDescriptor,
  type FlatFileImportExecutionOutcome,
  type FlatFileImportPlan,
  type FlatFileLoadOrderResult,
  type FlatFileParseInput,
  type FlatFileParsedSheet,
  type FlatFileRunActionRequest,
  type FlatFileSavedLayout,
  type FlatFileValidationIssue,
} from '@memberjunction/integration-engine-base';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
  MJAlertComponent,
  MJButtonDirective,
  MJDropdownComponent,
  MJEmptyStateComponent,
  MJFilterChipComponent,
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
  IsFlatFileIntegrationOption,
  IsRetryableFlatFileRunStatus,
  MergeAiSuggestionsIntoSlices,
  ReadSavedLayoutsFromConfig,
  SanitizeSliceDomId,
  type FlatFileEditableColumnMapping,
  type FlatFileEditableReferenceMapping,
  type FlatFileEditableSlice,
  type FlatFileImportExecutor,
  type FlatFileIntegrationOption,
  type FlatFilePreviewExecutor,
  type FlatFileRecentRunSummary,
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

/** Maximum number of Step 3 validation issue rows rendered simultaneously in the DOM. */
const MAX_DISPLAYED_VALIDATION_ISSUES = 200;

/** Upper bound on unique referenced parent keys before falling back to an entity-scoped record-map query. */
const MAX_SCOPED_PARENT_KEYS = 2000;

/** Maximum aggregate inline file size sent over JSON action payloads when UploadFileToStorageFn is unset (50 MiB). */
const MAX_INLINE_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Maximum compressed byte size accepted for a single `.xlsx` workbook (matches SpreadsheetEngine's 15 MiB ZIP cap). */
const MAX_XLSX_UPLOAD_BYTES = 15 * 1024 * 1024;

/** Allowed flat-file extensions validated on both file picker and drag-and-drop uploads. */
const ALLOWED_FLAT_FILE_EXTENSIONS = new Set<string>(['.csv', '.tsv', '.tab', '.txt', '.xlsx']);

/** Empty topological load order used prior to selecting target entities. */
const EMPTY_LOAD_ORDER: FlatFileLoadOrderResult = {
  Layers: [],
  OrderedEntityNames: [],
  HasCycles: false,
  CycleEntities: [],
  SelfReferencingEntities: [],
};

/** Shared empty field array returned when an entity descriptor cannot be resolved, avoiding per-CD allocations. */
const EMPTY_ENTITY_FIELDS: FlatFileEntityFieldDescriptor[] = [];

/** Ordered metadata describing the four visible wizard steps. */
export interface FlatFileStepDefinition {
  Step: FlatFileWizardStep;
  Label: string;
  Icon: string;
}

/** Label/value option item bound to `<mj-dropdown>` controls in the wizard. */
export interface FlatFileDropdownOption {
  Value: string;
  Label: string;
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
    MJDropdownComponent,
    MJEmptyStateComponent,
    MJFilterChipComponent,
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
export class FlatFileImportWizardWidgetComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private static readonly PREFS_SETTING = 'mj.integrations.flatFileImport.prefs.v1';

  /** Optional explicit Company Integration ID to pre-select (or lock when ShowIntegrationPicker is false). */
  @Input()
  set CompanyIntegrationID(value: string | null) {
    const normalized = value && value.trim().length > 0 ? value.trim() : null;
    const changed = !UUIDsEqual(this._companyIntegrationID, normalized);
    this._companyIntegrationID = normalized;
    if (!this.hasInitialized || !changed) {
      return;
    }
    if (this.IsImporting || this.IsLoading) {
      this.hasPendingCompanyIntegrationID = true;
      this.pendingCompanyIntegrationID = normalized;
      return;
    }
    this.applyCompanyIntegrationIDChange(normalized, true);
  }
  get CompanyIntegrationID(): string | null {
    return this._companyIntegrationID;
  }

  /** Controls whether the header connection dropdown is shown (set false when embedded for a fixed connection). */
  @Input() ShowIntegrationPicker = true;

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
  @Input() LoadIntegrationsFn: ((forceRefresh?: boolean) => Promise<FlatFileIntegrationOption[]>) | null = null;

  /** Optional loader overriding FlatFileImportClientService.LoadRecentRuns. */
  @Input() LoadRecentRunsFn:
    | ((limit: number, companyIntegrationID: string | null) => Promise<FlatFileRecentRunSummary[]>)
    | null = null;

  /** Optional loader returning existing parent external keys per entity name for pre-flight FK checks. */
  @Input() LoadExistingParentKeysFn:
    | ((companyIntegrationID: string, entityNameByID: ReadonlyMap<string, string>) => Promise<Map<string, Set<string>>>)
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
  public RetryBanner: string | null = null;
  /** Non-dismissed Step 3 warning displayed when browser parent-key verification was deferred to the server. */
  public DeferredParentValidationNotice: string | null = null;
  public readonly MaxDisplayedIssues = MAX_DISPLAYED_VALIDATION_ISSUES;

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
  public ActiveRetryIntegrationID: string | null = null;

  private static nextInstanceId = 1;
  /** Unique DOM ID prefix per widget instance so multiple wizards on one page never share duplicate HTML IDs. */
  public readonly InstanceIdPrefix = `ffi-${FlatFileImportWizardWidgetComponent.nextInstanceId++}-`;

  private _companyIntegrationID: string | null = null;
  private hasPendingCompanyIntegrationID = false;
  private pendingCompanyIntegrationID: string | null = null;
  private hasInitialized = false;
  private _entityDescriptorsOverride: FlatFileEntityDescriptor[] | null = null;
  private _targetEntityNames: string[] | null = null;
  private allEntityDescriptors: FlatFileEntityDescriptor[] = [];
  private sliceSequence = 1;
  private isDestroyed = false;
  private hasManualSliceEdits = false;
  private hasManualLayoutNameEdit = false;
  private deferMissingExternalParentsToServer = false;
  private uploadGeneration = 0;
  private aiSuggestionGeneration = 0;
  private parentKeysGeneration = 0;
  private historyGeneration = 0;
  private matchedSavedLayoutSheetKeys = new Set<string>();
  private existingParentKeysByEntity = new Map<string, Set<string>>();
  private existingParentKeysIntegrationID: string | null = null;
  private existingParentKeysSignature = '';
  private cachedAvailableIntegrations: FlatFileIntegrationOption[] = [];
  private cachedSheetOptions: FlatFileDropdownOption[] = [];
  private entityFieldsCache = new Map<string, FlatFileEntityFieldDescriptor[]>();
  private destinationFieldOptionsCache = new Map<string, FlatFileDropdownOption[]>();
  private referenceFieldOptionsCache = new Map<string, FlatFileEntityFieldDescriptor[]>();
  private availableParentEntitiesCache = new Map<string, string[]>();
  private readonly clientService = inject(FlatFileImportClientService);
  private readonly cdr = inject(ChangeDetectorRef);

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async ngOnInit(): Promise<void> {
    this.hasInitialized = true;
    const prefs = this.readPreferences();
    this.SaveLayoutForReuse = prefs.SaveLayoutForReuse ?? true;
    this.RejectOnValidationError = prefs.RejectOnValidationError ?? true;

    await this.LoadInitialData(this.CompanyIntegrationID ?? prefs.LastCompanyIntegrationID);
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this.uploadGeneration++;
    this.cancelInFlightAiSuggestions();
    void this.flushPreferences();
  }

  private safeDetectChanges(): void {
    if (!this.isDestroyed) {
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Data Loading & Integration Selection
  // ---------------------------------------------------------------------------

  async LoadInitialData(preferredIntegrationID?: string): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.loadAvailableEntities();
    this.safeDetectChanges();

    const runGen = ++this.historyGeneration;
    try {
      const explicitInputID = this.CompanyIntegrationID ?? null;
      // Defer fetching runs until after integration selection when:
      // 1) Picker is hidden and no explicit @Input() CompanyIntegrationID was given (avoid querying a stale persisted pref), OR
      // 2) Using default clientService.LoadRecentRuns (needs loaded flat-file connection IDs so custom connector runs are included).
      const shouldFetchRunsAfterSelection =
        (!this.ShowIntegrationPicker && !explicitInputID) || !this.LoadRecentRunsFn;
      const [summariesRes, recentRunsRes] = await Promise.allSettled([
        this.LoadIntegrationsFn
          ? this.LoadIntegrationsFn()
          : this.clientService.LoadIntegrations(this.effectiveProvider),
        shouldFetchRunsAfterSelection
          ? Promise.resolve<FlatFileRecentRunSummary[]>([])
          : this.LoadRecentRunsFn!(DEFAULT_HISTORY_LIMIT, this.ShowIntegrationPicker ? null : explicitInputID),
      ]);
      if (this.isDestroyed) {
        return;
      }

      const loadErrors: string[] = [];
      if (summariesRes.status === 'fulfilled') {
        this.Summaries = summariesRes.value;
        this.applyInitialIntegrationSelection(preferredIntegrationID ?? undefined);
      } else {
        const msg = summariesRes.reason instanceof Error ? summariesRes.reason.message : String(summariesRes.reason);
        loadErrors.push(`integrations (${msg})`);
      }

      if (shouldFetchRunsAfterSelection) {
        const postSelectRunGen = ++this.historyGeneration;
        try {
          const scopedId = this.ShowIntegrationPicker ? null : this.SelectedIntegrationID;
          if (!this.ShowIntegrationPicker && !scopedId) {
            if (postSelectRunGen === this.historyGeneration) {
              this.RecentRuns = [];
            }
          } else {
            const loadedRuns = this.LoadRecentRunsFn
              ? await this.LoadRecentRunsFn(DEFAULT_HISTORY_LIMIT, scopedId)
              : await this.clientService.LoadRecentRuns(
                  DEFAULT_HISTORY_LIMIT,
                  scopedId,
                  this.effectiveProvider,
                  this.getFlatFileIntegrationIDs()
                );
            if (this.isDestroyed) {
              return;
            }
            if (postSelectRunGen === this.historyGeneration) {
              this.RecentRuns = loadedRuns;
            }
          }
        } catch (runsErr) {
          if (this.isDestroyed) {
            return;
          }
          const msg = runsErr instanceof Error ? runsErr.message : String(runsErr);
          loadErrors.push(`import history (${msg})`);
        }
      } else if (recentRunsRes.status === 'fulfilled') {
        if (runGen === this.historyGeneration) {
          this.RecentRuns = recentRunsRes.value;
        }
      } else {
        const msg = recentRunsRes.reason instanceof Error ? recentRunsRes.reason.message : String(recentRunsRes.reason);
        loadErrors.push(`import history (${msg})`);
      }

      this.loadAvailableEntities();
      if (loadErrors.length > 0) {
        this.ErrorMessage = `Failed to load ${loadErrors.join(' and ')}.`;
      }
    } finally {
      this.IsLoading = false;
      if (this.hasPendingCompanyIntegrationID && !this.IsImporting) {
        const pendingID = this.pendingCompanyIntegrationID;
        this.hasPendingCompanyIntegrationID = false;
        this.pendingCompanyIntegrationID = null;
        if (!this.isDestroyed) {
          this.applyCompanyIntegrationIDChange(pendingID, false);
        }
      } else {
        this.safeDetectChanges();
        this.emitStateChanged();
      }
    }
  }

  async RefreshHistory(): Promise<void> {
    const reqGen = ++this.historyGeneration;
    try {
      const filterId = this.ShowIntegrationPicker ? null : this.SelectedIntegrationID;
      if (!this.ShowIntegrationPicker && !filterId) {
        this.RecentRuns = [];
        return;
      }
      const runs = this.LoadRecentRunsFn
        ? await this.LoadRecentRunsFn(DEFAULT_HISTORY_LIMIT, filterId)
        : await this.clientService.LoadRecentRuns(
            DEFAULT_HISTORY_LIMIT,
            filterId,
            this.effectiveProvider,
            this.getFlatFileIntegrationIDs()
          );
      if (this.isDestroyed || reqGen !== this.historyGeneration) {
        return;
      }
      this.RecentRuns = runs;
    } catch (err) {
      if (this.isDestroyed || reqGen !== this.historyGeneration) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not refresh import history: ${message}`;
    } finally {
      if (reqGen === this.historyGeneration) {
        this.safeDetectChanges();
        this.emitStateChanged();
      }
    }
  }

  public SelectIntegration(integrationID: string | null): void {
    if (this.IsImporting) return;
    const trimmed = integrationID && integrationID.trim().length > 0 ? integrationID.trim() : null;
    // Canonicalize casing against Summaries so <mj-dropdown> value matches exact option ID casing across SQL Server / PostgreSQL.
    const matched = trimmed ? this.Summaries.find(s => UUIDsEqual(s.ID, trimmed)) : undefined;
    const nextID = matched?.ID ?? trimmed;
    const changed = !UUIDsEqual(this.SelectedIntegrationID, nextID);
    this.SelectedIntegrationID = nextID;
    this.cancelInFlightAiSuggestions();
    this.invalidateExistingParentKeys();
    if (changed) {
      this.reconcileQueuedRetryForIntegration(nextID);
    }
    this.refreshSavedLayoutsForSelection();
    this.persistPreferences();
    if (this.ParsedSheets.length > 0) {
      // Switching connections re-applies the newly selected connection's saved layouts unless the user made explicit manual/AI edits.
      if (!this.hasExplicitUserEdits()) {
        this.recomputeSuggestionsAndSlices();
      } else {
        this.refreshMatchedSavedLayoutMetadataOnly();
      }
      if (this.CurrentStep === 3) {
        this.RunPreflightCheck();
        void this.loadExistingParentKeysAndRevalidate();
      } else {
        this.invalidateDryRunState();
      }
    }
    if (changed && !this.ShowIntegrationPicker) {
      void this.RefreshHistory();
    }
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  /** Active flat-file integration options rendered in the header connection dropdown. */
  public get AvailableIntegrations(): FlatFileIntegrationOption[] {
    const active = this.Summaries.filter(s => s.IsActive);
    const base = active.filter(s => IsFlatFileIntegrationOption(s, this.Summaries));
    let next = base;
    if (
      this.SelectedIntegrationID &&
      !base.some(s => UUIDsEqual(s.ID, this.SelectedIntegrationID))
    ) {
      const current = this.Summaries.find(s => UUIDsEqual(s.ID, this.SelectedIntegrationID));
      if (current) {
        const displayOption =
          current.IsActive === false && !current.Name.toLowerCase().includes('(inactive)')
            ? { ...current, Name: `${current.Name} (Inactive)` }
            : current;
        next = [displayOption, ...base];
      }
    }
    if (
      this.cachedAvailableIntegrations.length === next.length &&
      this.cachedAvailableIntegrations.every(
        (item, idx) =>
          UUIDsEqual(item.ID, next[idx].ID) &&
          item.ID.localeCompare(next[idx].ID) === 0 &&
          item.Name === next[idx].Name &&
          item.IsActive === next[idx].IsActive &&
          item.Configuration === next[idx].Configuration &&
          UUIDsEqual(item.IntegrationID ?? null, next[idx].IntegrationID ?? null) &&
          item.IntegrationClassName === next[idx].IntegrationClassName &&
          item.IntegrationTypeName === next[idx].IntegrationTypeName
      )
    ) {
      return this.cachedAvailableIntegrations;
    }
    this.cachedAvailableIntegrations = next;
    return next;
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
    if (this.IsImporting || !this.IsStepReachable(step)) return;
    if (step !== 2) {
      this.cancelInFlightAiSuggestions();
    }
    if (step === 3) {
      this.RunPreflightCheck();
      void this.loadExistingParentKeysAndRevalidate();
    }
    this.CurrentStep = step;
    this.safeDetectChanges();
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

  /** Reads browser File objects (UTF-8 text for CSV/TSV, raw bytes for XLSX) and parses all sheets once. */
  public async OnFilesSelected(files: readonly File[]): Promise<void> {
    const gen = ++this.uploadGeneration;
    this.ErrorMessage = null;
    // Deduplicate duplicate filenames up front (keeping the last file per name) so overwritten files are not orphaned in storage.
    const lastIndexByName = new Map<string, number>();
    for (let i = 0; i < files.length; i++) {
      lastIndexByName.set(files[i].name.toLowerCase(), i);
    }
    const uniqueFiles = files.filter((file, i) => lastIndexByName.get(file.name.toLowerCase()) === i);
    const parseInputs: FlatFileParseInput[] = [];
    const preParsedSheets: FlatFileParsedSheet[][] = [];
    const sizes: number[] = [];
    const storageUploads: Array<FlatFileStorageUploadResult | undefined> = [];

    try {
      const existingInlineBytes = this.UploadFileToStorageFn
        ? 0
        : this.UploadedFiles.filter(
            u => !u.StoragePath && !lastIndexByName.has(u.FileName.toLowerCase())
          ).reduce((sum, u) => sum + u.SizeBytes, 0);
      let pendingInlineBytes = existingInlineBytes;

      for (const file of uniqueFiles) {
        const ext = extractLowerFileExtension(file.name);
        if (!ALLOWED_FLAT_FILE_EXTENSIONS.has(ext)) {
          throw new Error(
            `Unsupported file type for '${file.name}'. Upload CSV, TSV, TAB, TXT, or XLSX files.`
          );
        }
        const format = DetectFlatFileFormat(file.name);
        if (format === 'xlsx' && file.size > MAX_XLSX_UPLOAD_BYTES) {
          throw new Error(
            `Workbook '${file.name}' (${FormatFileSize(file.size)}) exceeds the 15 MB maximum compressed XLSX limit.`
          );
        }
        if (!this.UploadFileToStorageFn) {
          pendingInlineBytes += file.size;
          if (pendingInlineBytes > MAX_INLINE_UPLOAD_BYTES) {
            throw new Error(
              `Selected files exceed the 50 MB inline upload limit (${FormatFileSize(pendingInlineBytes)}). Split the upload or configure MJ File Storage.`
            );
          }
        }
        sizes.push(file.size);
        let parseInput: FlatFileParseInput;
        if (format === 'xlsx') {
          const bytes = await readBrowserFileBytes(file);
          if (this.isDestroyed || gen !== this.uploadGeneration) return;
          parseInput = { FileName: file.name, Format: 'xlsx', ContentBytes: bytes };
        } else {
          const text = await readBrowserFileText(file);
          if (this.isDestroyed || gen !== this.uploadGeneration) return;
          parseInput = { FileName: file.name, Format: format, ContentText: text };
        }
        // Validate local parse asynchronously (deflates xl/workbook.xml so Excel-for-Mac 1904 dates match server
        // parsing) before uploading to MJ File Storage to avoid orphaned uploads on bad files.
        const parsedSheets = await ParseFlatFileInputAsync(parseInput);
        if (this.isDestroyed || gen !== this.uploadGeneration) return;
        preParsedSheets.push(parsedSheets);
        parseInputs.push(parseInput);
      }
      for (let i = 0; i < parseInputs.length; i++) {
        if (this.isDestroyed || gen !== this.uploadGeneration) return;
        const matchingFile = uniqueFiles[i];
        storageUploads.push(
          this.UploadFileToStorageFn && matchingFile
            ? await this.UploadFileToStorageFn(matchingFile)
            : undefined
        );
      }
      if (this.isDestroyed || gen !== this.uploadGeneration) return;
      this.ingestParsedFiles(parseInputs, sizes, storageUploads, preParsedSheets);
    } catch (err) {
      if (this.isDestroyed || gen !== this.uploadGeneration) return;
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not read selected file: ${message}`;
      this.safeDetectChanges();
    }
  }

  /** Parses raw flat-file inputs in the browser, profiles columns, and computes saved-layout/heuristic suggestions. */
  public HandleParsedFiles(
    inputs: readonly FlatFileParseInput[],
    rawSizes?: readonly number[],
    storageUploads?: readonly (FlatFileStorageUploadResult | undefined)[]
  ): void {
    this.ingestParsedFiles(inputs, rawSizes, storageUploads);
  }

  private ingestParsedFiles(
    inputs: readonly FlatFileParseInput[],
    rawSizes?: readonly number[],
    storageUploads?: readonly (FlatFileStorageUploadResult | undefined)[],
    preParsedSheets?: readonly FlatFileParsedSheet[][]
  ): void {
    this.ErrorMessage = null;
    this.cancelInFlightAiSuggestions();
    this.invalidateExistingParentKeys();
    try {
      for (let i = 0; i < inputs.length; i++) {
        const source = this.parseSingleUploadedSource(
          inputs[i],
          rawSizes?.[i],
          storageUploads?.[i],
          preParsedSheets?.[i]
        );
        this.upsertUploadedSource(source);
      }
      this.rebuildParsedSheets();
      this.mergeOrRecomputeSuggestionsAndSlices();
      this.invalidateDryRunState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Failed to parse uploaded file: ${message}`;
    } finally {
      this.safeDetectChanges();
      this.emitStateChanged();
    }
  }

  /**
   * Invokes the server-side `Preview Flat File Import` action (`Flat File Column Mapping` MJ: AI Prompt)
   * and merges AI-suggested column mappings into the editable Step 2 slices.
   */
  public async RequestAiSuggestions(): Promise<void> {
    if (this.ParsedSheets.length === 0 || this.IsSuggestingWithAi || this.IsImporting) {
      return;
    }
    const requestGen = ++this.aiSuggestionGeneration;
    const ciSnapshot = this.SelectedIntegrationID;
    const fileSnapshotKey = this.UploadedFiles.map(f => f.FileName.toLowerCase()).join('|');

    this.IsSuggestingWithAi = true;
    this.ErrorMessage = null;
    this.InfoBanner = null;
    this.safeDetectChanges();

    try {
      const previewExecutor: FlatFilePreviewExecutor =
        this.PreviewImportFn ??
        (req => this.clientService.PreviewFlatFileImport(req, this.effectiveProvider));
      // When a saved layout is already applied or the user manually edited mappings, omit CompanyIntegrationID
      // so the server actually invokes AI mapping instead of short-circuiting back to the existing saved layout.
      const preserveManualEdits = this.hasExplicitUserEdits();
      const sentCompanyIntegrationID =
        !(this.MatchedSavedLayout || preserveManualEdits) && Boolean(this.SelectedIntegrationID);
      const outcome = await previewExecutor({
        CompanyIntegrationID: sentCompanyIntegrationID
          ? (this.SelectedIntegrationID ?? undefined)
          : undefined,
        Files: BuildActionFilesPayload(this.UploadedFiles, { SampleRowsOnly: true }),
        TargetEntityNames: this._targetEntityNames ?? undefined,
        UseAiSuggestions: true,
      });

      const currentFilesKey = this.UploadedFiles.map(f => f.FileName.toLowerCase()).join('|');
      if (
        this.isDestroyed ||
        this.IsImporting ||
        this.CurrentStep !== 2 ||
        requestGen !== this.aiSuggestionGeneration ||
        !UUIDsEqual(ciSnapshot, this.SelectedIntegrationID) ||
        currentFilesKey !== fileSnapshotKey
      ) {
        return;
      }

      if (!outcome.Success) {
        this.ErrorMessage = outcome.Message || 'AI column mapping suggestions failed.';
        return;
      }

      if (outcome.MatchedSavedLayout && !this.hasExplicitUserEdits()) {
        const hydrated = this.buildSlicesWithSavedLayout(
          outcome.MatchedSavedLayout,
          this.ParsedSheets,
          outcome.Suggestions,
          this.hasUserCustomizedSlices()
        );
        if (hydrated.MatchedAnySlice) {
          this.MatchedSavedLayout = outcome.MatchedSavedLayout;
          this.refreshMatchedSavedLayoutSheetKeys();
          if (!this.hasManualLayoutNameEdit) {
            this.LayoutName = outcome.MatchedSavedLayout.Name;
          }
          this.EditableSlices = hydrated.Slices;
          this.InfoBanner = `Matched saved layout "${outcome.MatchedSavedLayout.Name}" from the server.`;
        } else {
          this.InfoBanner =
            'Matched saved layout targets entities outside the allowed scope; keeping current column mappings.';
        }
      } else if (outcome.Suggestions.length > 0) {
        // Only clear MatchedSavedLayout when we actually asked the server to check this connection's saved layouts.
        if (sentCompanyIntegrationID && !outcome.MatchedSavedLayout) {
          this.MatchedSavedLayout = null;
          this.matchedSavedLayoutSheetKeys.clear();
        }
        this.EditableSlices = MergeAiSuggestionsIntoSlices(
          this.EditableSlices,
          this.ParsedSheets,
          outcome.Suggestions,
          this.AvailableEntities,
          this.hasManualSliceEdits || this.hasExplicitUserEdits()
        );
        this.InfoBanner = `Applied ${outcome.Suggestions.length} AI-suggested column mapping(s) while preserving manual edits. Review before running pre-flight.`;
      } else {
        this.InfoBanner =
          'No additional AI column suggestions were returned; keeping current column mappings.';
      }

      this.invalidateExistingParentKeys();
      this.recomputeLoadOrder();
      this.invalidateDryRunState();
    } catch (err) {
      if (this.isDestroyed || requestGen !== this.aiSuggestionGeneration) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.ErrorMessage = `Could not generate AI column suggestions: ${message}`;
    } finally {
      if (requestGen === this.aiSuggestionGeneration) {
        this.IsSuggestingWithAi = false;
      }
      this.safeDetectChanges();
      this.emitStateChanged();
    }
  }

  public RemoveUploadedFile(fileName: string): void {
    this.cancelInFlightAiSuggestions();
    this.invalidateExistingParentKeys();
    this.UploadedFiles = this.UploadedFiles.filter(
      f => f.FileName.toLowerCase() !== fileName.toLowerCase()
    );
    this.rebuildParsedSheets();
    if (this.ParsedSheets.length === 0) {
      this.MatchedSavedLayout = null;
      this.matchedSavedLayoutSheetKeys.clear();
      this.EditableSlices = [];
      this.LoadOrder = EMPTY_LOAD_ORDER;
      this.LayoutName = '';
      this.hasManualSliceEdits = false;
      this.hasManualLayoutNameEdit = false;
      this.clearQueuedRetryState();
    } else {
      this.mergeOrRecomputeSuggestionsAndSlices();
    }
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public ClearAllFiles(): void {
    this.uploadGeneration++;
    this.cancelInFlightAiSuggestions();
    this.invalidateExistingParentKeys();
    this.UploadedFiles = [];
    this.ParsedSheets = [];
    this.MatchedSavedLayout = null;
    this.matchedSavedLayoutSheetKeys.clear();
    this.EditableSlices = [];
    this.LoadOrder = EMPTY_LOAD_ORDER;
    this.LayoutName = '';
    this.hasManualSliceEdits = false;
    this.hasManualLayoutNameEdit = false;
    this.clearQueuedRetryState();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public IsSheetMatchedBySavedLayout(sheet: FlatFileParsedSheet): boolean {
    if (!this.MatchedSavedLayout) return false;
    if (this.matchedSavedLayoutSheetKeys.has(BuildSheetKey(sheet.FileName, sheet.SheetName))) {
      return true;
    }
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
    const slice = CreateEmptyEditableSlice(this.allocateUniqueSliceId(), sheet, undefined);
    this.EditableSlices = [...this.EditableSlices, slice];
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public RemoveEntitySlice(sliceID: string): void {
    this.EditableSlices = this.EditableSlices.filter(s => s.SliceID !== sliceID);
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public OnSliceSheetChange(slice: FlatFileEditableSlice, sheetKey: string): void {
    const sheet = this.findSheetByKey(sheetKey);
    if (!sheet) return;
    slice.SourceFileName = sheet.FileName;
    slice.SourceSheetName = sheet.SheetName;
    const entity = this.findEntityByName(slice.TargetEntityName);
    const fresh = CreateEmptyEditableSlice(slice.SliceID, sheet, entity);
    slice.ColumnMappings = fresh.ColumnMappings;
    slice.AdditionalFieldMappings = undefined;
    slice.ReferenceMappings = [];
    slice.ExpansionEnabled = false;
    slice.QuantityColumn = '';
    slice.SplitAmountColumns = [];
    slice.SequenceFieldName = '';
    slice.MaxExpansionPerRow = undefined;
    slice.ExternalIdSuffixFormat = undefined;
    if (entity) {
      this.applySuggestionsForSingleSlice(slice, entity);
    }
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public OnSliceEntityChange(slice: FlatFileEditableSlice, entityName: string): void {
    const entity = this.findEntityByName(entityName);
    slice.TargetEntityName = entity?.Name ?? entityName;
    slice.TargetEntityID = entity?.ID;
    slice.AdditionalFieldMappings = undefined;
    slice.ReferenceMappings = [];
    slice.SequenceFieldName = '';
    this.applySuggestionsForSingleSlice(slice, entity);
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public OnColumnDestinationChange(
    slice: FlatFileEditableSlice,
    mapping: FlatFileEditableColumnMapping,
    fieldName: string
  ): void {
    const isMapped = fieldName.trim().length > 0;
    mapping.DestinationField = fieldName;
    mapping.BadgeKind = isMapped ? 'manual' : 'unmapped';
    mapping.ManuallyCleared = !isMapped;
    mapping.Confidence = undefined;
    mapping.Rationale = isMapped ? 'Manually mapped by user' : undefined;
    mapping.TransformPipelineJson = null;
    mapping.DefaultValue = null;
    if (slice.AdditionalFieldMappings && slice.AdditionalFieldMappings.length > 0) {
      const nextDestLower = fieldName.trim().toLowerCase();
      const srcLower = mapping.SourceColumn.trim().toLowerCase();
      const remaining = slice.AdditionalFieldMappings.filter(fm => {
        const fmDestLower = fm.DestinationField.trim().toLowerCase();
        const fmSrcLower = fm.SourceColumn.trim().toLowerCase();
        if (isMapped && fmDestLower === nextDestLower) {
          return false;
        }
        if (!isMapped && fmSrcLower.length > 0 && fmSrcLower === srcLower) {
          return false;
        }
        return true;
      });
      slice.AdditionalFieldMappings = remaining.length > 0 ? remaining : undefined;
    }
    this.hasManualSliceEdits = true;
    this.invalidateDryRunState();
    this.safeDetectChanges();
  }

  public ToggleExternalKey(_slice: FlatFileEditableSlice, mapping: FlatFileEditableColumnMapping): void {
    mapping.IsExternalKey = !mapping.IsExternalKey;
    this.hasManualSliceEdits = true;
    this.invalidateDryRunState();
    this.safeDetectChanges();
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
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public RemoveReferenceMapping(slice: FlatFileEditableSlice, index: number): void {
    slice.ReferenceMappings = slice.ReferenceMappings.filter((_, idx) => idx !== index);
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public OnReferenceFieldChange(
    slice: FlatFileEditableSlice,
    ref: FlatFileEditableReferenceMapping,
    fieldName: string
  ): void {
    ref.DestinationField = fieldName;
    const fk = this.GetReferenceFieldOptions(slice.TargetEntityName).find(
      f => f.Name.toLowerCase() === fieldName.trim().toLowerCase()
    );
    if (fk) {
      if (fk.RelatedEntityName) {
        ref.ParentEntityName = fk.RelatedEntityName;
      }
      ref.IsRequired = !fk.AllowsNull;
    }
    this.OnReferenceChanged();
  }

  public OnReferenceChanged(): void {
    this.hasManualSliceEdits = true;
    this.invalidateExistingParentKeys();
    this.recomputeLoadOrder();
    this.invalidateDryRunState();
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public OnReferenceParentEntityChange(ref: FlatFileEditableReferenceMapping, parentEntityName: string): void {
    ref.ParentEntityName = parentEntityName;
    this.OnReferenceChanged();
  }

  public OnReferenceSourceKeyColumnChange(ref: FlatFileEditableReferenceMapping, sourceColumn: string): void {
    ref.SourceParentKeyColumn = sourceColumn;
    this.OnReferenceChanged();
  }

  public OnSliceQuantityColumnChange(slice: FlatFileEditableSlice, quantityColumn: string): void {
    slice.QuantityColumn = quantityColumn;
    this.OnReferenceChanged();
  }

  public OnSliceSequenceFieldChange(slice: FlatFileEditableSlice, sequenceFieldName: string): void {
    slice.SequenceFieldName = sequenceFieldName;
    this.OnReferenceChanged();
  }

  public ToggleRowExpansion(slice: FlatFileEditableSlice, enabled: boolean): void {
    slice.ExpansionEnabled = enabled;
    if (!enabled) {
      slice.QuantityColumn = '';
      slice.SplitAmountColumns = [];
      slice.SequenceFieldName = '';
      slice.MaxExpansionPerRow = undefined;
      slice.ExternalIdSuffixFormat = undefined;
    }
    this.hasManualSliceEdits = true;
    this.invalidateDryRunState();
    this.safeDetectChanges();
  }

  public ToggleSplitAmountColumn(slice: FlatFileEditableSlice, columnName: string): void {
    const exists = slice.SplitAmountColumns.includes(columnName);
    slice.SplitAmountColumns = exists
      ? slice.SplitAmountColumns.filter(c => c !== columnName)
      : [...slice.SplitAmountColumns, columnName];
    this.hasManualSliceEdits = true;
    this.invalidateDryRunState();
    this.safeDetectChanges();
  }

  public OnSaveLayoutPreferenceChange(enabled: boolean): void {
    this.SaveLayoutForReuse = enabled;
    this.persistPreferences();
    this.safeDetectChanges();
  }

  public GetSliceSheetKey(slice: FlatFileEditableSlice): string {
    return BuildSheetKey(slice.SourceFileName, slice.SourceSheetName);
  }

  /** Returns a DOM-safe identifier fragment for HTML id/aria attributes without mutating persisted SliceID. */
  public GetSliceDomId(sliceID: string): string {
    return SanitizeSliceDomId(sliceID);
  }

  public GetSheetKey(sheet: FlatFileParsedSheet): string {
    return BuildSheetKey(sheet.FileName, sheet.SheetName);
  }

  /** Dropdown options for Step 2 source-sheet pickers. */
  public GetSheetOptions(): FlatFileDropdownOption[] {
    const next = this.ParsedSheets.map(sheet => ({
      Value: this.GetSheetKey(sheet),
      Label: `${sheet.FileName} / ${sheet.SheetName}`,
    }));
    if (
      this.cachedSheetOptions.length === next.length &&
      this.cachedSheetOptions.every((opt, idx) => opt.Value === next[idx].Value && opt.Label === next[idx].Label)
    ) {
      return this.cachedSheetOptions;
    }
    this.cachedSheetOptions = next;
    return next;
  }

  /** Dropdown options for Step 2 destination-field pickers (preserving required `*` markers). */
  public GetDestinationFieldOptions(entityName: string): FlatFileDropdownOption[] {
    const cacheKey = entityName.trim().toLowerCase();
    const cached = this.destinationFieldOptionsCache.get(cacheKey);
    if (cached) return cached;
    const options = this.GetEntityFields(entityName).map(field => ({
      Value: field.Name,
      Label: `${field.Name}${!field.AllowsNull && !field.HasDefault ? ' *' : ''}`,
    }));
    this.destinationFieldOptionsCache.set(cacheKey, options);
    return options;
  }

  public GetEntityFields(entityName: string): FlatFileEntityFieldDescriptor[] {
    const cacheKey = entityName.trim().toLowerCase();
    const cached = this.entityFieldsCache.get(cacheKey);
    if (cached) return cached;
    const entity = this.findEntityByName(entityName);
    if (!entity) return EMPTY_ENTITY_FIELDS;
    const fields = entity.Fields.filter(f => {
      if (f.IsReadOnly || f.Name.startsWith('__mj') || (f.IsVirtual === true && f.IsReadOnly === undefined)) {
        return false;
      }
      if (f.IsPrimaryKey) {
        const lowerType = f.Type.toLowerCase();
        const isFkPk = Boolean(f.RelatedEntityID || f.RelatedEntityName);
        if (
          f.AutoIncrement ||
          f.HasDefault ||
          ((lowerType === 'uniqueidentifier' || lowerType === 'uuid') && !isFkPk)
        ) {
          return false;
        }
      }
      return true;
    });
    this.entityFieldsCache.set(cacheKey, fields);
    return fields;
  }

  public GetReferenceFieldOptions(entityName: string): FlatFileEntityFieldDescriptor[] {
    const cacheKey = entityName.trim().toLowerCase();
    const cached = this.referenceFieldOptionsCache.get(cacheKey);
    if (cached) return cached;
    const entity = this.findEntityByName(entityName);
    if (!entity) return EMPTY_ENTITY_FIELDS;
    const fields = entity.Fields.filter(f => Boolean(f.RelatedEntityName));
    this.referenceFieldOptionsCache.set(cacheKey, fields);
    return fields;
  }

  public GetAvailableParentEntities(slice: FlatFileEditableSlice): string[] {
    const inScope = new Set<string>();
    const add = (name: string | null | undefined): void => {
      const trimmed = name?.trim();
      if (trimmed) inScope.add(trimmed);
    };
    // Always include declared FK targets (including self-referencing FKs and parent entities outside TargetEntityNames).
    for (const fk of this.GetReferenceFieldOptions(slice.TargetEntityName)) {
      add(fk.RelatedEntityName);
    }
    for (const ref of slice.ReferenceMappings) {
      add(ref.ParentEntityName);
    }
    for (const s of this.EditableSlices) {
      if (s.TargetEntityName && s.TargetEntityName.toLowerCase() !== slice.TargetEntityName.toLowerCase()) {
        add(s.TargetEntityName);
      }
    }
    for (const e of this.AvailableEntities) {
      if (e.Name.toLowerCase() !== slice.TargetEntityName.toLowerCase()) {
        add(e.Name);
      }
    }
    const next = Array.from(inScope);
    const prev = this.availableParentEntitiesCache.get(slice.SliceID);
    if (prev && prev.length === next.length && prev.every((item, idx) => item === next[idx])) {
      return prev;
    }
    this.availableParentEntitiesCache.set(slice.SliceID, next);
    return next;
  }

  public GetBadgeLabel(badgeKind: FlatFileEditableColumnMapping['BadgeKind']): string {
    if (badgeKind === 'saved-layout') return 'Saved Layout';
    if (badgeKind === 'ai') return 'AI Suggested';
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

  public RunPreflightCheck(triggerDetectChanges = true): FlatFileDryRunReport | null {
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
    const plan = SplitAndLinkRows(
      this.ParsedSheets,
      mappingSpec,
      this.getPreflightEntities(),
      this.existingParentKeysIntegrationID &&
        UUIDsEqual(this.existingParentKeysIntegrationID, this.SelectedIntegrationID)
        ? this.existingParentKeysByEntity
        : undefined,
      {
        DeferMissingExternalParents: this.deferMissingExternalParentsToServer,
      }
    );
    this.CurrentImportPlan = plan;
    this.DryRunReport = plan.DryRun;
    this.LoadOrder = plan.LoadOrder;
    if (triggerDetectChanges) {
      this.safeDetectChanges();
      this.emitStateChanged();
    } else if (!this.isDestroyed) {
      this.cdr.markForCheck();
    }
    return plan.DryRun;
  }

  public async RevalidatePreflight(): Promise<void> {
    if (this.IsImporting) return;
    this.RunPreflightCheck();
    await this.loadExistingParentKeysAndRevalidate();
  }

  private async loadExistingParentKeysAndRevalidate(): Promise<void> {
    const ciId = this.SelectedIntegrationID;
    if (!ciId || this.EditableSlices.length === 0) {
      return;
    }
    const { parentEntitiesByID, referencedKeysByEntity, signature } =
      this.collectParentLookupScope(ciId);
    if (parentEntitiesByID.size === 0) {
      const hadDeferred = this.deferMissingExternalParentsToServer || this.DeferredParentValidationNotice !== null;
      this.deferMissingExternalParentsToServer = false;
      this.DeferredParentValidationNotice = null;
      if (hadDeferred) {
        this.RunPreflightCheck();
      }
      return;
    }
    const totalReferencedKeys = Array.from(referencedKeysByEntity.values()).reduce(
      (sum, set) => sum + set.size,
      0
    );
    // When all parent references are blank or already satisfied in-batch, skip querying record maps
    // instead of falling back to an unbounded full-table scan or false deferral.
    if (totalReferencedKeys === 0) {
      const hadDeferred = this.deferMissingExternalParentsToServer || this.DeferredParentValidationNotice !== null;
      this.existingParentKeysByEntity = new Map();
      this.existingParentKeysIntegrationID = ciId;
      this.existingParentKeysSignature = signature;
      this.deferMissingExternalParentsToServer = false;
      this.DeferredParentValidationNotice = null;
      if (hadDeferred) {
        this.RunPreflightCheck();
      }
      return;
    }
    // Never fall back to an unbounded full-table record-map download in the browser when referenced keys
    // exceed MAX_SCOPED_PARENT_KEYS; defer external parent validation to the server pre-flight instead.
    if (totalReferencedKeys > MAX_SCOPED_PARENT_KEYS && !this.LoadExistingParentKeysFn) {
      this.existingParentKeysByEntity = new Map();
      this.existingParentKeysIntegrationID = ciId;
      this.existingParentKeysSignature = signature;
      this.deferMissingExternalParentsToServer = true;
      this.DeferredParentValidationNotice =
        `This upload references ${totalReferencedKeys.toLocaleString()} external parent keys (above the browser preview limit of ${MAX_SCOPED_PARENT_KEYS.toLocaleString()}); the server will validate all parent references before writing.`;
      this.RunPreflightCheck();
      return;
    }
    const reqGen = ++this.parentKeysGeneration;
    try {
      const loaded = this.LoadExistingParentKeysFn
        ? await this.LoadExistingParentKeysFn(ciId, parentEntitiesByID)
        : await this.clientService.LoadExistingParentKeys(
            ciId,
            parentEntitiesByID,
            this.effectiveProvider,
            referencedKeysByEntity
          );
      if (
        this.isDestroyed ||
        reqGen !== this.parentKeysGeneration ||
        !UUIDsEqual(this.SelectedIntegrationID, ciId)
      ) {
        return;
      }
      this.existingParentKeysByEntity = loaded;
      this.existingParentKeysIntegrationID = ciId;
      this.existingParentKeysSignature = signature;
      this.deferMissingExternalParentsToServer = false;
      this.DeferredParentValidationNotice = null;
      this.RunPreflightCheck();
    } catch {
      if (
        this.isDestroyed ||
        reqGen !== this.parentKeysGeneration ||
        !UUIDsEqual(this.SelectedIntegrationID, ciId)
      ) {
        return;
      }
      // Fail soft: downgrade out-of-batch parent references to warnings locally so the user can submit
      // to the server, which always validates every parent key strictly before writing.
      this.existingParentKeysIntegrationID = null;
      this.existingParentKeysSignature = '';
      this.deferMissingExternalParentsToServer = true;
      this.DeferredParentValidationNotice =
        'Could not load previously imported parent keys; the server will re-validate parent references before writing.';
      this.RunPreflightCheck();
    }
  }

  private collectParentLookupScope(ciId: string): {
    parentEntitiesByID: Map<string, string>;
    referencedKeysByEntity: Map<string, Set<string>>;
    signature: string;
  } {
    const parentEntitiesByID = new Map<string, string>();
    const referencedKeysByEntity = new Map<string, Set<string>>();
    const sheetByKey = new Map(
      this.ParsedSheets.map(s => [BuildSheetKey(s.FileName, s.SheetName), s])
    );

    // Pre-collect in-batch parent keys produced by non-expanded parent slices so large self-contained
    // multi-file uploads (>2,000 rows) only query external DB keys and do not falsely defer validation.
    const inBatchKeysByEntityLower = new Map<string, Set<string>>();
    for (const slice of this.EditableSlices) {
      const entityLower = slice.TargetEntityName.trim().toLowerCase();
      if (!entityLower || slice.ExpansionEnabled) continue;
      const keyCols = slice.ColumnMappings.filter(cm => cm.IsExternalKey).map(cm => cm.SourceColumn);
      if (keyCols.length === 0) continue;
      const sheet = sheetByKey.get(BuildSheetKey(slice.SourceFileName, slice.SourceSheetName));
      if (!sheet) continue;
      const produced = inBatchKeysByEntityLower.get(entityLower) ?? new Set<string>();
      for (const row of sheet.Rows) {
        const parts: string[] = [];
        let complete = true;
        for (const col of keyCols) {
          const raw = Object.prototype.hasOwnProperty.call(row, col) ? row[col] : undefined;
          const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
          if (!trimmed) {
            complete = false;
            break;
          }
          parts.push(trimmed);
        }
        if (complete && parts.length > 0) {
          produced.add(FormatEscapedCompositeKey(parts).toLowerCase());
        }
      }
      inBatchKeysByEntityLower.set(entityLower, produced);
    }

    for (const slice of this.EditableSlices) {
      const sliceEntityLower = slice.TargetEntityName.trim().toLowerCase();
      if (!sliceEntityLower) continue;
      const sheet = sheetByKey.get(BuildSheetKey(slice.SourceFileName, slice.SourceSheetName));
      for (const ref of slice.ReferenceMappings) {
        if (!ref.DestinationField.trim()) continue;
        // Resolve parent entities from the full unfiltered catalog so TargetEntityNames allowlists do not block pre-existing parent FK checks.
        const desc = this.findAnyEntityByName(ref.ParentEntityName);
        if (!desc?.ID) continue;
        parentEntitiesByID.set(desc.ID, desc.Name);
        if (!sheet || !ref.SourceParentKeyColumn) continue;
        // Never subtract in-batch keys for self-referencing entities so pre-existing ancestor keys
        // in CompanyIntegrationRecordMap remain available for self-reference cycle detection.
        const isSelfRef = desc.Name.toLowerCase() === sliceEntityLower;
        const inBatch = isSelfRef ? undefined : inBatchKeysByEntityLower.get(desc.Name.toLowerCase());
        const set = referencedKeysByEntity.get(desc.Name) ?? new Set<string>();
        for (const row of sheet.Rows) {
          if (!Object.prototype.hasOwnProperty.call(row, ref.SourceParentKeyColumn)) continue;
          const raw = row[ref.SourceParentKeyColumn];
          if (raw === null || raw === undefined) continue;
          const trimmed = String(raw).trim();
          if (!trimmed) continue;
          const escaped = FormatEscapedCompositeKey([trimmed]).toLowerCase();
          const rawLower = trimmed.toLowerCase();
          if (inBatch && inBatch.has(escaped)) {
            continue;
          }
          set.add(escaped);
          if (rawLower !== escaped) {
            set.add(rawLower);
          }
        }
        referencedKeysByEntity.set(desc.Name, set);
      }
    }

    const sigParts = [
      ciId.toLowerCase(),
      ...Array.from(parentEntitiesByID.keys())
        .map(id => id.toLowerCase())
        .sort(),
      ...Array.from(referencedKeysByEntity.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, keys]) => `${name}:${hashSortedStringSet(keys)}`),
    ];
    return {
      parentEntitiesByID,
      referencedKeysByEntity,
      signature: sigParts.join('|'),
    };
  }

  public OnRejectOnErrorChange(enabled: boolean): void {
    this.RejectOnValidationError = enabled;
    this.persistPreferences();
    if (this.CurrentStep === 3) {
      this.RunPreflightCheck();
    } else {
      this.safeDetectChanges();
    }
  }

  public SetValidationFilter(filter: FlatFileValidationFilter): void {
    this.ValidationFilter = filter;
    this.safeDetectChanges();
  }

  public get TotalDryRunIssueCount(): number {
    return this.DryRunReport
      ? this.DryRunReport.ErrorCount + this.DryRunReport.WarningCount
      : 0;
  }

  public GetMatchingFilterTotalCount(): number {
    if (!this.DryRunReport) return 0;
    if (this.ValidationFilter === 'error') return this.DryRunReport.ErrorCount;
    if (this.ValidationFilter === 'warning') return this.DryRunReport.WarningCount;
    return this.TotalDryRunIssueCount;
  }

  public GetFilteredIssues(): FlatFileValidationIssue[] {
    const issues = this.DryRunReport?.Issues ?? [];
    if (this.ValidationFilter === 'all') return issues;
    return issues.filter(issue => issue.Severity === this.ValidationFilter);
  }

  public GetVisibleIssues(): FlatFileValidationIssue[] {
    return this.GetFilteredIssues().slice(0, this.MaxDisplayedIssues);
  }

  /** Number of issues matching the current filter that were omitted by the pre-flight report's retention cap. */
  public GetOmittedFilterIssueCount(): number {
    return Math.max(0, this.GetMatchingFilterTotalCount() - this.GetFilteredIssues().length);
  }

  /** True when the currently selected Company Integration is known to be inactive. */
  public get IsSelectedIntegrationInactive(): boolean {
    if (!this.SelectedIntegrationID) return false;
    const summary = this.Summaries.find(s => UUIDsEqual(s.ID, this.SelectedIntegrationID));
    return summary?.IsActive === false;
  }

  /** True when pre-flight errors unconditionally block execution (structural errors or strict gate). */
  public get HasBlockingPreflightErrors(): boolean {
    if (!this.DryRunReport) return false;
    if (HasStructuralValidationErrors(this.DryRunReport)) return true;
    return this.RejectOnValidationError && !this.DryRunReport.IsValid;
  }

  public get CanExecuteImport(): boolean {
    if (this.IsImporting || this.IsLoading || !this.SelectedIntegrationID || this.IsSelectedIntegrationInactive) {
      return false;
    }
    if (this.UploadedFiles.length === 0 || !this.DryRunReport) return false;
    if (this.LoadOrder.HasCycles || this.HasBlockingPreflightErrors) return false;
    return this.EditableSlices.some(s => s.TargetEntityName.trim().length > 0);
  }

  // ---------------------------------------------------------------------------
  // Step 4: Execute Import & Past Imports Retry
  // ---------------------------------------------------------------------------

  public OnLayoutNameChanged(value: string): void {
    this.LayoutName = value;
    this.hasManualLayoutNameEdit = value.trim().length > 0;
  }

  public async RunImport(retryOfRunID?: string): Promise<FlatFileImportExecutionOutcome | null> {
    if (this.IsImporting || this.IsLoading) {
      return null;
    }
    if (!this.SelectedIntegrationID) {
      this.ErrorMessage = 'Select a Company Integration before running an import.';
      this.safeDetectChanges();
      return null;
    }
    if (this.IsSelectedIntegrationInactive) {
      this.ErrorMessage = 'The selected Company Integration is inactive. Choose an active connection before running an import.';
      this.safeDetectChanges();
      return null;
    }
    const effectiveRetryID = retryOfRunID ?? this.ActiveRetryRunID;
    if (
      effectiveRetryID &&
      this.ActiveRetryIntegrationID &&
      !UUIDsEqual(this.ActiveRetryIntegrationID, this.SelectedIntegrationID)
    ) {
      const targetName = this.getIntegrationDisplayName(this.ActiveRetryIntegrationID) ?? this.ActiveRetryIntegrationID;
      this.ErrorMessage =
        `Queued retry run ${effectiveRetryID} belongs to connection "${targetName}", not "${this.SelectedIntegrationName ?? this.SelectedIntegrationID}". ` +
        `Switch back to "${targetName}" or click "Cancel Retry" before running.`;
      this.safeDetectChanges();
      return null;
    }

    // Lock immediately before any async pre-flight lookup so rapid double-clicks cannot launch concurrent imports,
    // and invalidate any in-flight AI suggestion call so it cannot mutate mappings during execution.
    this.cancelInFlightAiSuggestions();
    this.IsImporting = true;
    this.ErrorMessage = null;
    this.safeDetectChanges();

    try {
      const scope = this.collectParentLookupScope(this.SelectedIntegrationID);
      if (
        scope.parentEntitiesByID.size > 0 &&
        (!this.existingParentKeysIntegrationID ||
          !UUIDsEqual(this.existingParentKeysIntegrationID, this.SelectedIntegrationID) ||
          this.existingParentKeysSignature !== scope.signature)
      ) {
        await this.loadExistingParentKeysAndRevalidate();
      }
      if (this.isDestroyed) {
        return null;
      }

      const dryRun = this.RunPreflightCheck();
      if (this.LoadOrder.HasCycles) {
        this.ErrorMessage = `Cannot run import while foreign-key cycles exist across: ${this.LoadOrder.CycleEntities.join(', ')}.`;
        return null;
      }
      if (!dryRun || HasStructuralValidationErrors(dryRun) || (this.RejectOnValidationError && !dryRun.IsValid)) {
        this.ErrorMessage =
          dryRun && HasStructuralValidationErrors(dryRun) && !this.RejectOnValidationError
            ? 'Resolve all structural pre-flight errors (missing keys, duplicates, dangling parents, or invalid schema mappings) before running the import.'
            : 'Resolve all pre-flight validation errors before running the import.';
        return null;
      }

      const request = this.buildRunActionRequest(retryOfRunID);
      return await this.executeImportRequest(request);
    } finally {
      this.IsImporting = false;
      if (this.hasPendingCompanyIntegrationID && !this.IsLoading) {
        const pendingID = this.pendingCompanyIntegrationID;
        this.hasPendingCompanyIntegrationID = false;
        this.pendingCompanyIntegrationID = null;
        if (!this.isDestroyed) {
          this.applyCompanyIntegrationIDChange(pendingID, false);
        }
      } else {
        this.safeDetectChanges();
        this.emitStateChanged();
      }
    }
  }

  /**
   * Queues an idempotent retry for a previous run (`RetryOfRunID`) and routes the user to confirm
   * the staged file and pre-flight check before writing — preventing accidental retries against an
   * unrelated currently-loaded spreadsheet.
   */
  public async RetryImport(runID: string): Promise<FlatFileImportExecutionOutcome | null> {
    if (this.IsImporting) {
      return null;
    }
    const targetRun = this.RecentRuns.find(r => UUIDsEqual(r.RunID, runID));
    if (targetRun && !this.IsRunRetryable(targetRun)) {
      this.ErrorMessage = `Run ${runID} is not eligible for flat-file retry.`;
      this.safeDetectChanges();
      return null;
    }
    this.ActiveRetryRunID = runID;
    this.ActiveRetryIntegrationID = targetRun?.CompanyIntegrationID ?? null;
    this.ErrorMessage = null;

    const isMismatchedConnection = Boolean(
      targetRun?.CompanyIntegrationID &&
      this.SelectedIntegrationID &&
      !UUIDsEqual(targetRun.CompanyIntegrationID, this.SelectedIntegrationID)
    );
    const runConnectionLabel = targetRun ? this.GetRunConnectionLabel(targetRun) : '';

    if (this.UploadedFiles.length === 0 || this.EditableSlices.length === 0) {
      this.RetryBanner = isMismatchedConnection
        ? `Retry queued for run ${runID} on connection "${runConnectionLabel}". Switch to "${runConnectionLabel}" and upload the original source file to re-run idempotently.`
        : `Retry queued for run ${runID}. Upload the original source file to re-run idempotently — already-synced unchanged rows will be skipped automatically.`;
      this.CurrentStep = 1;
      this.safeDetectChanges();
      this.emitStateChanged();
      return null;
    }

    if (!this.IsStepReachable(3)) {
      this.RetryBanner = isMismatchedConnection
        ? `Retry queued for run ${runID} on connection "${runConnectionLabel}". Switch to "${runConnectionLabel}" and select a target entity for your uploaded file(s) below.`
        : `Retry queued for run ${runID}. Select a target entity for your uploaded file(s) below, then run pre-flight validation.`;
      this.GoToStep(2);
      return null;
    }

    if (isMismatchedConnection) {
      this.RetryBanner =
        `Retry queued for run ${runID} (${runConnectionLabel}). Switch to "${runConnectionLabel}" (or cancel retry) and confirm the matching file below before clicking "Run Import".`;
    } else {
      this.RetryBanner =
        `Retry queued for run ${runID}. Confirm the staged file(s) and pre-flight summary below, then click "Run Import" to re-run idempotently.`;
    }
    this.GoToStep(3);
    return null;
  }

  public OnInfoBannerDismissed(): void {
    this.InfoBanner = null;
    this.safeDetectChanges();
  }

  public OnRetryBannerDismissed(): void {
    this.clearQueuedRetryState();
    this.safeDetectChanges();
  }

  public CancelQueuedRetry(): void {
    this.clearQueuedRetryState();
    this.safeDetectChanges();
  }

  private clearQueuedRetryState(): void {
    this.ActiveRetryRunID = null;
    this.ActiveRetryIntegrationID = null;
    this.RetryBanner = null;
  }

  public GetRunConnectionLabel(run: FlatFileRecentRunSummary): string {
    if (run.CompanyIntegrationID) {
      const resolved = this.getIntegrationDisplayName(run.CompanyIntegrationID);
      if (resolved) {
        return resolved;
      }
    }
    return run.IntegrationName;
  }

  private getIntegrationDisplayName(companyIntegrationID: string): string | null {
    const match = this.Summaries.find(s => UUIDsEqual(s.ID, companyIntegrationID));
    return match?.Name ?? null;
  }

  public IsRunRetryable(run: FlatFileRecentRunSummary): boolean {
    if (run.CompanyIntegrationID && this.Summaries.length > 0) {
      const summary = this.Summaries.find(s => UUIDsEqual(s.ID, run.CompanyIntegrationID));
      if (summary && !IsFlatFileIntegrationOption(summary, this.Summaries)) {
        return false;
      }
    }
    if (run.CanRetry !== undefined) {
      return run.CanRetry;
    }
    return IsRetryableFlatFileRunStatus(run.Status);
  }

  public ResetWizardForNewImport(): void {
    this.ClearAllFiles();
    this.LastImportResult = null;
    this.ActiveRetryRunID = null;
    this.ActiveRetryIntegrationID = null;
    this.RetryBanner = null;
    this.InfoBanner = null;
    this.DeferredParentValidationNotice = null;
    this.ErrorMessage = null;
    this.CurrentStep = 1;
    this.safeDetectChanges();
    this.emitStateChanged();
  }

  public GetRunStatusBadgeClass(color: FlatFileRunStatusColor): string {
    return `status-badge status-badge--${color}`;
  }

  // ---------------------------------------------------------------------------
  // Private Helpers
  // ---------------------------------------------------------------------------

  private get effectiveProvider(): IMetadataProvider | null {
    return this.ProviderToUse ?? null;
  }

  private loadAvailableEntities(): void {
    this.entityFieldsCache.clear();
    this.destinationFieldOptionsCache.clear();
    this.referenceFieldOptionsCache.clear();
    this.availableParentEntitiesCache.clear();
    const baseEntities = this._entityDescriptorsOverride
      ? [...this._entityDescriptorsOverride]
      : ExtractEntityDescriptorsFromMetadata(this.effectiveProvider);

    this.allEntityDescriptors = [...baseEntities].sort((a, b) => a.Name.localeCompare(b.Name));

    const allowed = this._targetEntityNames
      ? new Set(this._targetEntityNames.map(n => n.trim().toLowerCase()))
      : null;

    this.AvailableEntities = (
      allowed ? baseEntities.filter(e => allowed.has(e.Name.trim().toLowerCase())) : baseEntities
    ).sort((a, b) => a.Name.localeCompare(b.Name));
  }

  private applyInitialIntegrationSelection(preferredID?: string): void {
    const isExplicitInput = Boolean(this.CompanyIntegrationID);
    const candidateID = this.CompanyIntegrationID ?? preferredID;
    if (candidateID) {
      const matched = this.Summaries.find(s => UUIDsEqual(s.ID, candidateID));
      const isFlatFile = matched ? IsFlatFileIntegrationOption(matched, this.Summaries) : false;
      // Honor explicit @Input() CompanyIntegrationID unconditionally; for persisted preferences,
      // only auto-select when the connection is still active and configured as a flat-file integration.
      if (matched && (isExplicitInput || (matched.IsActive !== false && isFlatFile))) {
        this.SelectedIntegrationID = matched.ID;
        this.refreshSavedLayoutsForSelection();
        return;
      }
      if (isExplicitInput && !this.ShowIntegrationPicker) {
        this.SelectedIntegrationID = candidateID;
        this.refreshSavedLayoutsForSelection();
        return;
      }
    }
    const flatFileMatches = this.Summaries.filter(s => IsFlatFileIntegrationOption(s, this.Summaries));
    const firstActive = flatFileMatches.find(s => s.IsActive !== false) ?? flatFileMatches[0];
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
    storageUpload?: FlatFileStorageUploadResult,
    preParsedSheets?: FlatFileParsedSheet[]
  ): FlatFileUploadedSource {
    const format = input.Format ?? DetectFlatFileFormat(input.FileName);
    const sheets = preParsedSheets ?? ParseFlatFileInput(input);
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

  private getFlatFileIntegrationIDs(): string[] {
    return this.Summaries.filter(s => IsFlatFileIntegrationOption(s, this.Summaries)).map(s => s.ID);
  }

  private applyCompanyIntegrationIDChange(normalized: string | null, fromInputSetter: boolean): void {
    this.cancelInFlightAiSuggestions();
    if (normalized === null) {
      this.SelectedIntegrationID = null;
      this.refreshSavedLayoutsForSelection();
    } else {
      this.applyInitialIntegrationSelection(normalized);
    }
    this.reconcileQueuedRetryForIntegration(this.SelectedIntegrationID);
    this.invalidateExistingParentKeys();
    if (this.ParsedSheets.length > 0) {
      if (this.hasExplicitUserEdits()) {
        this.refreshMatchedSavedLayoutMetadataOnly();
      } else {
        this.recomputeSuggestionsAndSlices();
      }
      if (this.CurrentStep === 3) {
        this.RunPreflightCheck(!fromInputSetter);
        if (!fromInputSetter) {
          void this.loadExistingParentKeysAndRevalidate();
        }
      } else {
        this.invalidateDryRunState();
      }
    }
    if (!this.ShowIntegrationPicker) {
      void this.RefreshHistory();
    }
    if (fromInputSetter) {
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
      queueMicrotask(() => {
        if (!this.isDestroyed) {
          if (this.CurrentStep === 3 && this.ParsedSheets.length > 0) {
            void this.loadExistingParentKeysAndRevalidate();
          }
          this.emitStateChanged();
        }
      });
    } else {
      this.safeDetectChanges();
      this.emitStateChanged();
    }
  }

  private reconcileQueuedRetryForIntegration(nextIntegrationID: string | null): void {
    if (!this.ActiveRetryRunID) {
      return;
    }
    const targetRun = this.RecentRuns.find(r => UUIDsEqual(r.RunID, this.ActiveRetryRunID));
    const retryTargetCI = this.ActiveRetryIntegrationID ?? targetRun?.CompanyIntegrationID ?? null;
    if (!nextIntegrationID || (retryTargetCI && !UUIDsEqual(retryTargetCI, nextIntegrationID))) {
      this.clearQueuedRetryState();
      return;
    }
    if (retryTargetCI && UUIDsEqual(retryTargetCI, nextIntegrationID)) {
      const runID = this.ActiveRetryRunID;
      if (this.UploadedFiles.length === 0 || this.EditableSlices.length === 0) {
        this.RetryBanner = `Retry queued for run ${runID}. Upload the original source file to re-run idempotently — already-synced unchanged rows will be skipped automatically.`;
      } else if (!this.IsStepReachable(3)) {
        this.RetryBanner = `Retry queued for run ${runID}. Select a target entity for your uploaded file(s) below, then run pre-flight validation.`;
      } else {
        this.RetryBanner = `Retry queued for run ${runID}. Confirm the staged file(s) and pre-flight summary below, then click "Run Import" to re-run idempotently.`;
      }
    }
  }

  private allocateUniqueSliceId(existingIds?: ReadonlySet<string>): string {
    const usedLower = new Set<string>(
      Array.from(existingIds ?? this.EditableSlices.map(s => s.SliceID)).map(id => id.toLowerCase())
    );
    while (usedLower.has(`slice-${this.sliceSequence}`)) {
      this.sliceSequence++;
    }
    return `slice-${this.sliceSequence++}`;
  }

  private buildSlicesWithSavedLayout(
    layout: FlatFileSavedLayout,
    sheets: readonly FlatFileParsedSheet[],
    fallbackSuggestions: readonly FlatFileColumnSuggestion[],
    preserveExistingUncovered: boolean
  ): { Slices: FlatFileEditableSlice[]; MatchedAnySlice: boolean } {
    const hydratedSlices = BuildEditableSlicesFromSavedLayout(
      layout,
      sheets,
      this.AvailableEntities
    );
    if (hydratedSlices.length === 0) {
      return { Slices: [], MatchedAnySlice: false };
    }

    const usedIdsLower = new Set(hydratedSlices.map(s => s.SliceID.toLowerCase()));
    const layoutCoveredSheetKeys = new Set(
      hydratedSlices.map(s => BuildSheetKey(s.SourceFileName, s.SourceSheetName))
    );
    const coveredSheetKeys = new Set(layoutCoveredSheetKeys);
    const sheetByKey = new Map(
      sheets.map(s => [BuildSheetKey(s.FileName, s.SheetName), s])
    );

    const preservedUncovered: FlatFileEditableSlice[] = [];
    if (preserveExistingUncovered) {
      for (const existing of this.EditableSlices) {
        const key = BuildSheetKey(existing.SourceFileName, existing.SourceSheetName);
        // Check against layoutCoveredSheetKeys (not coveredSheetKeys) so multiple slices on the same uncovered sheet are all preserved.
        if (layoutCoveredSheetKeys.has(key)) continue;
        const sheet = sheetByKey.get(key);
        if (!sheet) continue;
        const existingCols = new Set(existing.ColumnMappings.map(cm => cm.SourceColumn));
        const headersMatch =
          sheet.Headers.length === existingCols.size &&
          sheet.Headers.every(h => existingCols.has(h));
        if (!headersMatch) continue;
        let nextId = existing.SliceID;
        if (usedIdsLower.has(nextId.toLowerCase())) {
          nextId = this.allocateUniqueSliceId(usedIdsLower);
        }
        usedIdsLower.add(nextId.toLowerCase());
        preservedUncovered.push({ ...existing, SliceID: nextId });
        coveredSheetKeys.add(key);
      }
    }

    const uncoveredSheets = sheets.filter(
      s => !coveredSheetKeys.has(BuildSheetKey(s.FileName, s.SheetName))
    );
    const addedSlices: FlatFileEditableSlice[] = [];
    if (uncoveredSheets.length > 0) {
      // Saved-layout matches return only layout suggestions; run heuristic suggestions for uncovered sheets.
      const uncoveredKeySet = new Set(
        uncoveredSheets.map(s => BuildSheetKey(s.FileName, s.SheetName))
      );
      const matchingFallback = fallbackSuggestions.filter(
        s =>
          Boolean(s.SourceFileName || s.SourceSheetName) &&
          uncoveredKeySet.has(BuildSheetKey(s.SourceFileName ?? '', s.SourceSheetName ?? ''))
      );
      const effectiveSuggestions =
        matchingFallback.length > 0
          ? matchingFallback
          : SuggestColumnMappings(uncoveredSheets, this.AvailableEntities, []).Suggestions;
      const existingOwnedEntities = new Set(
        [...hydratedSlices, ...preservedUncovered]
          .map(s => s.TargetEntityName.trim().toLowerCase())
          .filter(Boolean)
      );
      const generated = BuildEditableSlicesFromSuggestions(
        uncoveredSheets,
        effectiveSuggestions,
        this.AvailableEntities,
        existingOwnedEntities
      );
      for (const slice of generated) {
        const nextId = usedIdsLower.has(slice.SliceID.toLowerCase())
          ? this.allocateUniqueSliceId(usedIdsLower)
          : slice.SliceID;
        usedIdsLower.add(nextId.toLowerCase());
        addedSlices.push({ ...slice, SliceID: nextId });
      }
    }

    return {
      Slices: [...hydratedSlices, ...preservedUncovered, ...addedSlices],
      MatchedAnySlice: true,
    };
  }

  private mergeOrRecomputeSuggestionsAndSlices(): void {
    if (!this.hasUserCustomizedSlices()) {
      this.recomputeSuggestionsAndSlices();
      return;
    }

    const suggestionResult = SuggestColumnMappings(
      this.ParsedSheets,
      this.AvailableEntities,
      this.SavedLayouts
    );
    if (
      suggestionResult.MatchedSavedLayout &&
      !this.hasManualSliceEdits &&
      (!this.MatchedSavedLayout ||
        suggestionResult.MatchedSavedLayout.LayoutID !== this.MatchedSavedLayout.LayoutID)
    ) {
      const hydrated = this.buildSlicesWithSavedLayout(
        suggestionResult.MatchedSavedLayout,
        this.ParsedSheets,
        suggestionResult.Suggestions,
        true
      );
      if (hydrated.MatchedAnySlice) {
        this.MatchedSavedLayout = suggestionResult.MatchedSavedLayout;
        this.refreshMatchedSavedLayoutSheetKeys();
        if (!this.hasManualLayoutNameEdit) {
          this.LayoutName = this.MatchedSavedLayout.Name;
        }
        this.EditableSlices = hydrated.Slices;
        this.sliceSequence = Math.max(this.sliceSequence, this.EditableSlices.length + 1);
        this.recomputeLoadOrder();
        return;
      }
    }

    const sheetByKey = new Map(
      this.ParsedSheets.map(s => [BuildSheetKey(s.FileName, s.SheetName), s])
    );
    const preserved: FlatFileEditableSlice[] = [];
    const coveredSheetKeys = new Set<string>();
    const usedIdsLower = new Set<string>();
    for (const slice of this.EditableSlices) {
      const key = BuildSheetKey(slice.SourceFileName, slice.SourceSheetName);
      const sheet = sheetByKey.get(key);
      if (!sheet) continue;
      const existingCols = new Set(slice.ColumnMappings.map(cm => cm.SourceColumn));
      const headersMatch =
        sheet.Headers.length === existingCols.size &&
        sheet.Headers.every(h => existingCols.has(h));
      if (!headersMatch) continue;
      preserved.push(slice);
      usedIdsLower.add(slice.SliceID.toLowerCase());
      coveredSheetKeys.add(key);
    }

    const uncoveredSheets = this.ParsedSheets.filter(
      s => !coveredSheetKeys.has(BuildSheetKey(s.FileName, s.SheetName))
    );
    const addedSlices: FlatFileEditableSlice[] = [];
    if (uncoveredSheets.length > 0) {
      // When a saved layout matched the earlier sheets, suggestionResult.Suggestions only covers
      // the saved layout's sheets — compute fresh heuristic suggestions for newly added uncovered sheets.
      const uncoveredSuggestions = suggestionResult.MatchedSavedLayout
        ? SuggestColumnMappings(uncoveredSheets, this.AvailableEntities, []).Suggestions
        : suggestionResult.Suggestions;
      const preservedOwnedEntities = new Set(
        preserved.map(s => s.TargetEntityName.trim().toLowerCase()).filter(Boolean)
      );
      const generated = BuildEditableSlicesFromSuggestions(
        uncoveredSheets,
        uncoveredSuggestions,
        this.AvailableEntities,
        preservedOwnedEntities
      );
      for (const slice of generated) {
        const nextId = this.allocateUniqueSliceId(usedIdsLower);
        usedIdsLower.add(nextId.toLowerCase());
        addedSlices.push({ ...slice, SliceID: nextId });
      }
    }
    this.EditableSlices = [...preserved, ...addedSlices];
    if (
      !suggestionResult.MatchedSavedLayout ||
      !this.MatchedSavedLayout ||
      suggestionResult.MatchedSavedLayout.LayoutID !== this.MatchedSavedLayout.LayoutID
    ) {
      this.MatchedSavedLayout = null;
      this.matchedSavedLayoutSheetKeys.clear();
    } else {
      this.MatchedSavedLayout = suggestionResult.MatchedSavedLayout;
      this.refreshMatchedSavedLayoutSheetKeys();
    }
    this.recomputeLoadOrder();
  }

  private hasUserCustomizedSlices(): boolean {
    if (this.hasManualSliceEdits) return true;
    return this.EditableSlices.some(
      slice =>
        slice.ExpansionEnabled ||
        (slice.AdditionalFieldMappings?.length ?? 0) > 0 ||
        slice.ColumnMappings.some(
          cm =>
            cm.BadgeKind === 'manual' ||
            cm.BadgeKind === 'ai' ||
            cm.BadgeKind === 'saved-layout' ||
            cm.ManuallyCleared === true
        )
    );
  }

  private hasExplicitUserEdits(): boolean {
    if (this.hasManualSliceEdits) return true;
    return this.EditableSlices.some(slice =>
      slice.ColumnMappings.some(
        cm => cm.BadgeKind === 'manual' || cm.BadgeKind === 'ai' || cm.ManuallyCleared === true
      )
    );
  }

  private cancelInFlightAiSuggestions(): void {
    this.aiSuggestionGeneration++;
    this.IsSuggestingWithAi = false;
  }

  private invalidateExistingParentKeys(): void {
    this.parentKeysGeneration++;
    this.existingParentKeysByEntity = new Map();
    this.existingParentKeysIntegrationID = null;
    this.existingParentKeysSignature = '';
    this.deferMissingExternalParentsToServer = false;
    this.DeferredParentValidationNotice = null;
  }

  private refreshMatchedSavedLayoutMetadataOnly(): void {
    if (!this.MatchedSavedLayout) {
      this.matchedSavedLayoutSheetKeys.clear();
      return;
    }
    const stillOnConnection = this.SavedLayouts.find(
      l => l.LayoutID === this.MatchedSavedLayout!.LayoutID
    );
    if (!stillOnConnection) {
      this.MatchedSavedLayout = null;
      this.matchedSavedLayoutSheetKeys.clear();
      return;
    }
    const suggestionResult = SuggestColumnMappings(
      this.ParsedSheets,
      this.AvailableEntities,
      [stillOnConnection]
    );
    this.MatchedSavedLayout = suggestionResult.MatchedSavedLayout;
    this.refreshMatchedSavedLayoutSheetKeys();
  }

  private recomputeSuggestionsAndSlices(): void {
    const suggestionResult = SuggestColumnMappings(
      this.ParsedSheets,
      this.AvailableEntities,
      this.SavedLayouts
    );

    if (suggestionResult.MatchedSavedLayout) {
      const hydrated = this.buildSlicesWithSavedLayout(
        suggestionResult.MatchedSavedLayout,
        this.ParsedSheets,
        suggestionResult.Suggestions,
        false
      );
      if (hydrated.MatchedAnySlice) {
        this.MatchedSavedLayout = suggestionResult.MatchedSavedLayout;
        this.refreshMatchedSavedLayoutSheetKeys();
        if (!this.hasManualLayoutNameEdit) {
          this.LayoutName = this.MatchedSavedLayout.Name;
        }
        this.EditableSlices = hydrated.Slices;
        this.sliceSequence = Math.max(this.sliceSequence, this.EditableSlices.length + 1);
        this.recomputeLoadOrder();
        return;
      }
    }

    this.MatchedSavedLayout = null;
    this.matchedSavedLayoutSheetKeys.clear();
    if (!this.hasManualLayoutNameEdit && this.ParsedSheets[0]) {
      this.LayoutName = `${this.ParsedSheets[0].SheetName} Import`;
    }
    this.EditableSlices = BuildEditableSlicesFromSuggestions(
      this.ParsedSheets,
      suggestionResult.Suggestions,
      this.AvailableEntities
    );
    this.sliceSequence = Math.max(this.sliceSequence, this.EditableSlices.length + 1);
    this.recomputeLoadOrder();
  }

  private refreshMatchedSavedLayoutSheetKeys(): void {
    this.matchedSavedLayoutSheetKeys.clear();
    if (!this.MatchedSavedLayout) return;
    const assignments = ResolveSavedLayoutSheetAssignments(
      this.MatchedSavedLayout,
      this.ParsedSheets
    );
    if (!assignments) return;
    for (const assignedSheet of assignments.values()) {
      this.matchedSavedLayoutSheetKeys.add(
        BuildSheetKey(assignedSheet.FileName, assignedSheet.SheetName)
      );
    }
  }

  private applySuggestionsForSingleSlice(
    slice: FlatFileEditableSlice,
    entity: FlatFileEntityDescriptor | undefined
  ): void {
    if (!entity) {
      for (const mapping of slice.ColumnMappings) {
        mapping.DestinationField = '';
        mapping.Confidence = undefined;
        mapping.Rationale = undefined;
        mapping.TransformPipelineJson = null;
        mapping.DefaultValue = null;
        mapping.ManuallyCleared = false;
        mapping.BadgeKind = 'unmapped';
      }
      return;
    }
    const sheet = this.findSheetByKey(BuildSheetKey(slice.SourceFileName, slice.SourceSheetName));
    if (!sheet) return;
    const fkFieldNames = new Set(
      entity.Fields.filter(f => Boolean(f.RelatedEntityName)).map(f => f.Name.toLowerCase())
    );
    const result = SuggestColumnMappings([sheet], [entity], []);
    const colOrderByName = new Map(slice.ColumnMappings.map((cm, idx) => [cm.SourceColumn, idx]));
    const sorted = result.Suggestions
      .filter(s => !fkFieldNames.has(s.SuggestedFieldName.toLowerCase()))
      .sort((a, b) => {
        if (b.Confidence !== a.Confidence) return b.Confidence - a.Confidence;
        return (colOrderByName.get(a.SourceColumn) ?? Number.MAX_SAFE_INTEGER) -
          (colOrderByName.get(b.SourceColumn) ?? Number.MAX_SAFE_INTEGER);
      });
    const byCol = new Map<string, FlatFileColumnSuggestion>();
    const claimedDestLower = new Set<string>();
    for (const s of sorted) {
      const destLower = s.SuggestedFieldName.toLowerCase();
      if (byCol.has(s.SourceColumn) || claimedDestLower.has(destLower)) {
        continue;
      }
      byCol.set(s.SourceColumn, s);
      claimedDestLower.add(destLower);
    }
    for (const mapping of slice.ColumnMappings) {
      mapping.TransformPipelineJson = null;
      mapping.DefaultValue = null;
      mapping.ManuallyCleared = false;
      const hit = byCol.get(mapping.SourceColumn);
      if (hit) {
        mapping.DestinationField = hit.SuggestedFieldName;
        mapping.Confidence = hit.Confidence;
        mapping.Rationale = hit.Rationale;
        mapping.BadgeKind = hit.MatchedBy === 'exact' ? 'exact' : 'smart';
      } else {
        mapping.DestinationField = '';
        mapping.Confidence = undefined;
        mapping.Rationale = undefined;
        mapping.BadgeKind = 'unmapped';
      }
    }
  }

  private recomputeLoadOrder(): void {
    this.pruneAvailableParentEntitiesCache();
    const selected = this.collectSelectedEntityDescriptors();
    if (selected.length === 0) {
      this.LoadOrder = EMPTY_LOAD_ORDER;
      return;
    }
    this.LoadOrder = ComputeEntityLoadOrder(selected);
  }

  private pruneAvailableParentEntitiesCache(): void {
    if (this.availableParentEntitiesCache.size === 0) return;
    const liveIds = new Set(this.EditableSlices.map(s => s.SliceID));
    for (const key of Array.from(this.availableParentEntitiesCache.keys())) {
      if (!liveIds.has(key)) {
        this.availableParentEntitiesCache.delete(key);
      }
    }
  }

  private collectSelectedEntityDescriptors(): FlatFileEntityDescriptor[] {
    const byName = new Map<string, FlatFileEntityDescriptor>();
    for (const slice of this.EditableSlices) {
      const name = slice.TargetEntityName.trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      const existing = byName.get(lower);
      const base =
        existing ??
        this.findEntityByName(name) ?? {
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
      const existingIdx = fields.findIndex(
        f => f.Name.toLowerCase() === ref.DestinationField.toLowerCase()
      );
      if (existingIdx < 0) {
        fields.push({
          Name: ref.DestinationField,
          Type: 'uniqueidentifier',
          AllowsNull: !ref.IsRequired,
          HasDefault: false,
          IsPrimaryKey: false,
          RelatedEntityName: ref.ParentEntityName,
        });
      } else if (!fields[existingIdx].RelatedEntityName) {
        fields[existingIdx] = {
          ...fields[existingIdx],
          RelatedEntityName: ref.ParentEntityName,
        };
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
    this.ErrorMessage = null;
    this.InfoBanner = null;
    this.safeDetectChanges();

    try {
      const executor: FlatFileImportExecutor =
        this.ExecuteImportFn ??
        (req => this.clientService.RunFlatFileImport(req, this.effectiveProvider));
      const outcome = await executor(request);
      if (this.isDestroyed) {
        return outcome;
      }

      const runActuallyExecuted =
        outcome.Success ||
        Boolean(outcome.RunID) ||
        outcome.RecordsProcessed > 0 ||
        outcome.EntityResults.length > 0;
      const isTransportOrPreRunError =
        !outcome.Success && !outcome.RejectedByPreflight && !runActuallyExecuted && outcome.Errors.length === 0;

      if (isTransportOrPreRunError) {
        // Keep queued RetryOfRunID intact and stay on Step 3 when the action failed before starting a run
        // (e.g. GraphQL transport/auth/action-not-found errors resolved as { Success: false }).
        this.ErrorMessage = outcome.Message || 'Flat file import request failed before execution.';
        this.safeDetectChanges();
        return outcome;
      }

      this.LastImportResult = outcome;
      this.invalidateExistingParentKeys();
      // Only clear queued retry state when a run actually executed (keep intact on pre-flight rejection).
      if (runActuallyExecuted && !outcome.RejectedByPreflight) {
        this.clearQueuedRetryState();
      }
      this.CurrentStep = 4;
      if (outcome.LayoutSaved) {
        await this.refreshIntegrationsAfterLayoutSave();
        if (this.isDestroyed) return outcome;
      }
      await this.RefreshHistory();
      if (!this.isDestroyed) {
        this.ImportCompleted.emit(outcome);
      }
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
      if (!this.isDestroyed) {
        this.ImportCompleted.emit(failed);
      }
      return failed;
    }
  }

  private async refreshIntegrationsAfterLayoutSave(): Promise<void> {
    try {
      const summaries = this.LoadIntegrationsFn
        ? await this.LoadIntegrationsFn(true)
        : await this.clientService.LoadIntegrations(this.effectiveProvider);
      if (this.isDestroyed) return;
      this.Summaries = summaries;
      this.refreshSavedLayoutsForSelection();
    } catch {
      // Fail soft: import outcome and history remain visible even if layout cache refresh fails.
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

  private findAnyEntityByName(entityName: string): FlatFileEntityDescriptor | undefined {
    const lower = entityName.trim().toLowerCase();
    return (
      this.AvailableEntities.find(e => e.Name.toLowerCase() === lower) ??
      this.allEntityDescriptors.find(e => e.Name.toLowerCase() === lower)
    );
  }

  private getPreflightEntities(): FlatFileEntityDescriptor[] {
    if (this.allEntityDescriptors.length === this.AvailableEntities.length) {
      return this.AvailableEntities;
    }
    const seen = new Set(this.AvailableEntities.map(e => e.Name.toLowerCase()));
    const combined = [...this.AvailableEntities];
    for (const slice of this.EditableSlices) {
      for (const ref of slice.ReferenceMappings) {
        const lower = ref.ParentEntityName.trim().toLowerCase();
        if (!lower || seen.has(lower)) continue;
        const parent = this.allEntityDescriptors.find(e => e.Name.toLowerCase() === lower);
        if (parent) {
          seen.add(lower);
          combined.push(parent);
        }
      }
    }
    return combined;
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
    if (this.isDestroyed) return;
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

/** Deterministic 64-bit FNV-1a hex hash over a sorted set of string keys for cache-key invalidation. */
function hashSortedStringSet(keys: ReadonlySet<string>): string {
  const sorted = Array.from(keys).sort();
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < sorted.length; i++) {
    const str = sorted[i];
    for (let j = 0; j < str.length; j++) {
      hash ^= BigInt(str.charCodeAt(j));
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    hash ^= 0x1fn;
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${sorted.length}:${hash.toString(16)}`;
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

function extractLowerFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  return lastDot >= 0 ? trimmed.slice(lastDot) : '';
}
