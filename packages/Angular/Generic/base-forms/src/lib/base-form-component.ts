import {
  AfterViewInit, OnInit, OnDestroy, Directive,
  ViewChildren, QueryList, ElementRef, ChangeDetectorRef,
  Output, EventEmitter, inject
} from '@angular/core';

import { Subject, Subscription, debounceTime } from 'rxjs';
import {
  EntityInfo, ValidationResult, BaseEntity, EntityPermissionType,
  EntityRelationshipInfo, EntityOrganicKeyInfo, EntityOrganicKeyRelatedEntityInfo,
  Metadata, RunViewParams, LogError,
  RecordDependency, BaseEntityEvent, CompositeKey, RunView, RunViewResult
} from '@memberjunction/core';
import { DeserializeValidationErrors, MJEventType, MJGlobal, StampClassName, ValidationErrorInfo } from '@memberjunction/global';
import { FormEditingCompleteEvent, PendingRecordItem, BaseFormComponentEventCodes } from '@memberjunction/ng-base-types';
import { MJListEntity } from '@memberjunction/core-entities';
import { GraphQLAIClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import type { DuplicateEntryCandidate, DuplicateEntryCheckResult } from '@memberjunction/graphql-dataprovider';

import { BaseRecordComponent } from './base-record-component';
import type { BaseFormPanel } from './panel-slot/base-form-panel';
import type { IFormPanelHost } from './panel-slot/form-panel-host.interface';
import { MergePanelValidation } from './panel-slot/merge-panel-validation';
import type { FormCompositionSnapshot } from './chrome/form-composition-snapshot';
import type { FormChromeSuppression } from './chrome/form-chrome-coordinator.service';
import { BaseFormSectionInfo } from './base-form-section-info';
import { MjCollapsiblePanelComponent } from './panel/collapsible-panel.component';
import { FormNavigationEvent } from './types/navigation-events';
import {
  FormContext,
  FormModeSwitch,
  FormNotificationEvent,
  FormWidthMode,
  RecordSavedEvent,
  RecordRefreshedEvent,
  RecordDeletedEvent,
  RecordSaveFailedEvent,
  RecordDeleteFailedEvent,
  ValidationFailedEvent
} from './types/form-types';
import { FormStateService } from './form-state.service';
import { EntityFormConfig } from './types/entity-form-config';
import { FormToolbarItemConfig, FormToolbarItemKey, FormToolbarItemClickEventArgs } from './types/form-toolbar-item';
import { CollectFormContributionRegistrations } from './panel-slot/collect-form-contribution-registrations';
import type { FormContributionRegistration } from './panel-slot/form-contribution';
import { FORM_PLACEMENT_PREVIEW } from './panel-slot/placement-preview';
import { FormContextsEqual } from './base-form-component-internals';
import { ContributionClaimedFieldNames, ContributionHiddenSectionKeys, RegistrationsForRecordState } from './panel-slot/form-contribution';
import { DuplicateEntryCheckController, type DuplicateEntryCheckValue } from './duplicate-entry-check/duplicate-entry-check';

/** Options for {@link BaseFormComponent.RefreshRecord}. */
export interface RefreshRecordOptions {
  /** Show the "Record refreshed" notification after a successful reload. Default true. */
  ShowSuccessNotification?: boolean;
}

/**
 * Abstract base class for all entity record forms in MemberJunction.
 *
 * Generated forms (via CodeGen) and custom forms extend this class.
 * It provides core form logic — section management, validation, pending records,
 * permissions, favorites, related entity helpers — with ZERO Explorer dependencies.
 *
 * Instead of calling Explorer services directly, events are emitted via @Output:
 * - **Navigate**: Form navigation requests (record links, new records, external links)
 * - **Notification**: User-facing notifications (save success, validation errors, etc.)
 * - **RecordSaved**: Emitted after a successful save
 * - **RecordDeleted**: Emitted after a successful delete
 *
 * The host application (e.g. SingleRecordComponent in Explorer) subscribes to
 * these events and maps them to its own services (NavigationService, SharedService, etc.).
 */
@Directive()
export abstract class BaseFormComponent extends BaseRecordComponent implements AfterViewInit, OnInit, OnDestroy, IFormPanelHost {
  public EditMode: boolean = false;
  public IsRefreshing: boolean = false;
  public FavoriteInitDone: boolean = false;

  /**
   * Per-instance presentation config (toolbar visibility, related-entity
   * sections, collapsibility, width, in-form navigation). Set by the form host
   * (`MjEntityFormHostComponent`) or any consumer that instantiates the form
   * directly. Read back by `MjRecordFormContainerComponent` and the collapsible
   * panels through the `FormComponent` reference, so it takes effect WITHOUT
   * regenerating the CodeGen-produced template. Null means "use the container's
   * own defaults" (the classic full-page tab behavior).
   */
  public Config: EntityFormConfig | null = null;

  /**
   * Variants applicable to the current (entity, user) tuple, supplied by the
   * Explorer-level form resolver. When more than one entry is present, the
   * record-form-container shows a picker that lets the user switch between
   * variants. Empty / single-entry arrays hide the picker.
   *
   * The container reads this via its `EffectiveVariants` accessor — generated
   * form templates do NOT need to bind it explicitly.
   */
  public Variants: { ID: string; Label: string; Scope: 'User' | 'Role' | 'Global'; Status: 'Active' | 'Pending' | 'Inactive' }[] = [];

  /**
   * ID of the currently-rendered variant (null when no override is active and
   * the form is the CodeGen / @RegisterClass default).
   */
  public CurrentVariantID: string | null = null;

  /**
   * Hook called when the user picks a different variant from the picker.
   * Default is a no-op; the Explorer-level single-record component replaces
   * this on the form instance to wire `FormResolverService.SetSelectedVariant`
   * and reload the record. Kept as a method (not an EventEmitter) so the host
   * doesn't need to subscribe — assignment is enough.
   */
  public OnVariantChanged: (variantID: string | null) => void = (_id) => {
    // host installs the real handler post-construction
  };

  /**
   * Callback supplied by `MjEntityFormHostComponent` when the entity has both a
   * custom form and a CodeGen standard form, allowing the toolbar's phone View
   * sheet to switch between them.
   */
  public FormModeSwitch: FormModeSwitch | null = null;
  public isHistoryDialogOpen: boolean = false;
  public IsTagsPanelOpen: boolean = false;
  public TagCount: number = 0;
  public showDeleteDialog: boolean = false;
  public showCreateDialog: boolean = false;

  /**
   * Height of the top area when a splitter layout is used.
   * Referenced by CodeGen-generated templates for entities with "top area" sections.
   */
  public TopAreaHeight: string = '300px';

  /**
   * Size of the top area as a percentage (0-100) for angular-split.
   * Used by CodeGen-generated templates with as-split.
   */
  public TopAreaSize: number = 40;

  /**
   * Size of the bottom area as a percentage (0-100) for angular-split.
   * Used by CodeGen-generated templates with as-split.
   */
  public BottomAreaSize: number = 60;

  /**
   * Called when the splitter layout changes (for entities with "top area" sections).
   * No-op in the generic version; override in host application if splitter resizing is needed.
   */
  public splitterLayoutChange(): void {
    // No-op — host application can override
  }

  private _pendingRecords: PendingRecordItem[] = [];
  private _registeredToolbarItems = new Map<string, FormToolbarItemConfig>();
  private _toolbarItemOverrides = new Map<string, Partial<FormToolbarItemConfig>>();

  /**
   * Registers a dynamic toolbar action item / button.
   * Can be called during ngOnInit or at runtime.
   */
  public RegisterToolbarItem(item: FormToolbarItemConfig): void {
    this._registeredToolbarItems.set(item.Key, { ...item });
    this.cdr?.markForCheck();
  }

  /**
   * Unregisters a previously registered dynamic toolbar item by key.
   */
  public UnregisterToolbarItem(key: string): void {
    if (this._registeredToolbarItems.delete(key)) {
      this.cdr?.markForCheck();
    }
  }

  /**
   * Configures overrides for any toolbar item (standard built-in items like 'edit',
   * 'delete', 'favorite', 'history', etc., or custom items).
   * Allows dynamically changing visibility, disabled state, tooltips, order, icon, etc.
   */
  public ConfigureToolbarItem(key: FormToolbarItemKey, overrides: Partial<FormToolbarItemConfig>): void {
    const existing = this._toolbarItemOverrides.get(key) || {};
    this._toolbarItemOverrides.set(key, { ...existing, ...overrides });
    this.cdr?.markForCheck();
  }

  /**
   * Dynamically hides a toolbar item by key.
   */
  public HideToolbarItem(key: FormToolbarItemKey): void {
    this.ConfigureToolbarItem(key, { Visible: false });
  }

  /**
   * Dynamically shows a toolbar item by key.
   */
  public ShowToolbarItem(key: FormToolbarItemKey): void {
    this.ConfigureToolbarItem(key, { Visible: true });
  }

  /**
   * Dynamically disables a toolbar item by key, with an optional reason string for the tooltip.
   */
  public DisableToolbarItem(key: FormToolbarItemKey, reason?: string): void {
    this.ConfigureToolbarItem(key, { Disabled: reason ?? true });
  }

  /**
   * Dynamically enables a toolbar item by key.
   */
  public EnableToolbarItem(key: FormToolbarItemKey): void {
    this.ConfigureToolbarItem(key, { Disabled: false });
  }

  /**
   * Sets the numeric display order for a toolbar item (lower numbers appear earlier).
   */
  public SetToolbarItemOrder(key: FormToolbarItemKey, order: number): void {
    this.ConfigureToolbarItem(key, { Order: order });
  }

  /**
   * Returns all dynamically registered toolbar items.
   */
  public get RegisteredToolbarItems(): FormToolbarItemConfig[] {
    return Array.from(this._registeredToolbarItems.values());
  }

  /**
   * Returns the map of toolbar item overrides.
   */
  public get ToolbarItemOverrides(): ReadonlyMap<string, Partial<FormToolbarItemConfig>> {
    return this._toolbarItemOverrides;
  }

  /**
   * Hook invoked when a custom or dynamic toolbar item is clicked.
   * Subclasses can override this method to handle custom button clicks.
   */
  public OnCustomToolbarButtonClick(event: FormToolbarItemClickEventArgs): void {
    // Subclasses can override
  }

  // #region Injected Dependencies (no constructor params)

  protected elementRef = inject(ElementRef);
  public cdr = inject(ChangeDetectorRef);
  protected formStateService = inject(FormStateService);
  /** The placement dialog's unsaved panel, when this form is the dialog's preview. */
  protected placementPreview = inject(FORM_PLACEMENT_PREVIEW, { optional: true });

  // #endregion

  // #region @Output Events

  /** Emitted when navigation is requested (record link, external link, email, new record, etc.) */
  @Output() Navigate = new EventEmitter<FormNavigationEvent>();

  /** Emitted when a user-facing notification should be shown */
  @Output() Notification = new EventEmitter<FormNotificationEvent>();

  /** Emitted after a record is saved successfully */
  @Output() RecordSaved = new EventEmitter<RecordSavedEvent>();

  /** Emitted after a record is refreshed from the database successfully */
  @Output() RecordRefreshed = new EventEmitter<RecordRefreshedEvent>();

  /** Emitted after a record is deleted successfully */
  @Output() RecordDeleted = new EventEmitter<RecordDeletedEvent>();

  /** Emitted when a record save fails */
  @Output() RecordSaveFailed = new EventEmitter<RecordSaveFailedEvent>();

  /** Emitted when a record delete fails */
  @Output() RecordDeleteFailed = new EventEmitter<RecordDeleteFailedEvent>();

  /** Emitted when validation fails before save */
  @Output() ValidationFailed = new EventEmitter<ValidationFailedEvent>();

  /**
   * Emitted once after ngOnInit completes and the record is fully initialized
   * (favorites loaded, form state initialized). This is the safe point for
   * the container to start loading badge counts and other record-dependent data.
   */
  @Output() RecordReady = new EventEmitter<BaseEntity>();

  /**
   * Emitted whenever edit mode starts (`true`) or ends (`false`). The Explorer
   * shell uses the `true` edge to PROMOTE a records preview tab — pin it — the
   * moment the user starts editing (VS Code's promote-on-modify), so a record
   * being edited is neither replaceable by the next plain open nor italic.
   * Fires on every call, not only on transitions: a new record's ngOnInit
   * re-asserts edit mode and the shell's pin is idempotent.
   */
  @Output() EditModeChanged = new EventEmitter<boolean>();

  /** Layout the container resolved for this form. Set by `<mj-record-form-container>`; read by panel hosts. */
  public ChromeLayout: 'accordion' | 'left-nav' = 'accordion';

  /**
   * Whether this form renders its own body in full.
   *
   * A form that returns true accepts nothing the container would otherwise compose into
   * it: no `BaseFormPanel` mounts, no contribution claims a section, and no stock grid is
   * filled in for a `DisplayInForm` relationship. The composition snapshot reports none of
   * them either. Container chrome that belongs to the *record* rather than to the body —
   * the toolbar, Save/Delete, History, Record Changes — is unaffected.
   *
   * The fill-in reads an unbaked relationship as stale CodeGen and supplies the missing
   * grid. A form that replaced the body bakes nothing by design, so without this flag
   * every relationship reads as missing and the container composes a form the author
   * never asked for.
   */
  public get OwnsEntireFormBody(): boolean { return false; }

  /**
   * Opt in to populated-first related sections on a left-nav form. Once every related
   * section's row count is known, related sections with no rows leave their places on the
   * rail and are gathered into one "No records" item at the end of the first-class items, so
   * the sections with data come first. Each gathered section still shows its grid, so a first
   * record can be added. The rail is reordered once per record and does not move again as
   * counts change. Off by default: some forms rely on a deliberate section order. Override in
   * a form subclass to turn it on.
   */
  public get PopulatedRelatedSectionsFirst(): boolean { return false; }

  /**
   * Last composition snapshot the container published — what is actually on this form:
   * sections, related grids, contributions and slots. Consumers: agent context (so Skip
   * can target a real slot and section key) and Form Studio.
   */
  public CompositionSnapshot: FormCompositionSnapshot | null = null;
  @Output() CompositionChanged = new EventEmitter<FormCompositionSnapshot>();

  /**
   * Emitted when the user clicks the "Ask AI" action in the form toolbar to open the
   * AI chat overlay with this record's live context.
   */
  @Output() AskAIRequested = new EventEmitter<void>();

  private readonly _formPanels = new Set<BaseFormPanel>();
  private readonly _subtypeValidators = new Set<{
    Validate(): ValidationResult | Promise<ValidationResult>;
    LastKnownValidation(): ValidationResult;
  }>();

  /** Slot hosts register every mounted panel so validation can include panel-owned checks. */
  public RegisterFormPanel(panel: BaseFormPanel): void {
    this._formPanels.add(panel);
  }

  public UnregisterFormPanel(panel: BaseFormPanel): void {
    this._formPanels.delete(panel);
  }

  /** Folded subtype sections register custom UIDriver validators so SaveRecord awaits them. */
  public RegisterSubtypeValidator(validator: {
    Validate(): ValidationResult | Promise<ValidationResult>;
    LastKnownValidation(): ValidationResult;
  }): void {
    this._subtypeValidators.add(validator);
  }

  public UnregisterSubtypeValidator(validator: {
    Validate(): ValidationResult | Promise<ValidationResult>;
    LastKnownValidation(): ValidationResult;
  }): void {
    this._subtypeValidators.delete(validator);
  }

  /**
   * Fires when a section's known row count changes — from the container's batched
   * count prefetch, a related grid load (including a manual grid refresh), or a
   * contribution reporting its own count. The container re-resolves empty-section
   * chrome (`whenEmpty`) when a count crosses zero.
   */
  @Output() SectionRowCountChanged = new EventEmitter<{ SectionKey: string; RowCount: number; Previous: number | undefined }>();

  // #endregion

  /** Subscription to form state changes */
  private formStateSubscription?: Subscription;

  @ViewChildren(MjCollapsiblePanelComponent)
  collapsiblePanels!: QueryList<MjCollapsiblePanelComponent>;

  async ngOnInit() {
    if (this.record) {
      if (!this.record.IsSaved) {
        this.StartEditMode();
      }
      const md = this.ProviderToUse;
      // Bind FormStateService to the same provider this form is using.
      this.formStateService.Provider = md;
      this._isFavorite = await md.GetRecordFavoriteStatus(md.CurrentUser.ID, this.record.EntityInfo.Name, this.record.PrimaryKey);
      this.FavoriteInitDone = true;

      // Initialize form state from User Settings
      const entityName = this.getEntityName();
      if (entityName) {
        await this.formStateService.initializeState(entityName);
        this.formStateSubscription = this.formStateService.getState$(entityName).subscribe(state => {
          this.showEmptyFields = state.showEmptyFields;
          this.cdr.markForCheck();
        });
      }
    }

    // Signal that the record is fully initialized and ready for dependent operations
    if (this.record) {
      this.RecordReady.emit(this.record);
    }

    // Set up debounced filter subscription
    this.filterSubscription = this.filterSubject
      .pipe(debounceTime(100))
      .subscribe(searchTerm => {
        this.searchFilter = searchTerm;
        // After change detection propagates FormContext to panels and they update
        // their IsVisible state, expand any visible (matching) sections that are collapsed
        if (searchTerm) {
          Promise.resolve().then(() => this.expandMatchingSections());
        }
      });
  }

  ngAfterViewInit(): void {
    // Subclasses can override for post-view-init logic
  }

  ngOnDestroy(): void {
    if (this.filterSubscription) {
      this.filterSubscription.unsubscribe();
    }
    if (this.formStateSubscription) {
      this.formStateSubscription.unsubscribe();
    }
    this._duplicateEntryCheck?.Dispose();
  }

  // #region Pending Records

  protected get PendingRecords(): PendingRecordItem[] {
    return this._pendingRecords;
  }

  /**
   * Unsaved changes a form holds OUTSIDE its record's fields and pending records.
   *
   * A form whose sections own editors — a flow canvas, a designer, a grid — accumulates edits that
   * neither `record.Dirty` nor `PendingRecordsDirty()` can see, because nothing on the entity
   * changed. Without this the toolbar reports "no changes" while the user is looking at their own
   * work, and the navigate-away guard lets them lose it silently.
   *
   * Default `false`, so no existing form changes behaviour. Override to consult whatever holds the
   * extra state.
   */
  public get HasAdditionalUnsavedChanges(): boolean {
    return false;
  }

  /**
   * Whether the form holds unsaved work that its record's own fields don't show: pending related
   * records (a child grid's edits or deletes) or {@link HasAdditionalUnsavedChanges}. Hosts consult
   * it before tearing the form down (e.g. the standard-form switch); combine with `record.Dirty`
   * for the full picture.
   *
   * A pure read, unlike {@link PendingRecordsDirty}: that path raises EDITING_COMPLETE (child grids
   * commit in-progress cell edits on it) and rebuilds `_pendingRecords`, which the save pipeline
   * owns. Here descendants only report their pending changes into a throwaway event, so asking
   * changes nothing. An edit still open in a grid cell (not yet committed to its entity) is not seen.
   *
   * Entries the form itself already holds in `PendingRecords` count too, but only while editing:
   * some forms add related-record changes there directly instead of reporting them on the event
   * (the AI Agent form's "Remove action", added actions and prompts), and `CancelEdit` reverts
   * saves but leaves delete entries in the list, so outside edit mode they are stale.
   */
  /**
   * True when `SubtypeSelector.FoldIntoForm` is enabled and any folded `ISAChild` record
   * holds dirty own-field edits.
   */
  public get IsFoldedSubtypeDirty(): boolean {
    return this.FoldedSubtypeDirtyFieldNames.length > 0;
  }

  /**
   * Dirty own-field names across any folded `ISAChild` chain when `FoldIntoForm` is enabled.
   */
  public get FoldedSubtypeDirtyFieldNames(): string[] {
    if (!this.record || this.record.EntityInfo?.SubtypeSelectorConfig?.FoldIntoForm !== true) {
      return [];
    }
    const dirtyNames: string[] = [];
    let current = this.record.ISAChild;
    while (current) {
      const parentNames = current.EntityInfo.ParentEntityFieldNames;
      for (const f of current.Fields) {
        if (!f.EntityFieldInfo.IsPrimaryKey && !parentNames.has(f.Name) && f.Dirty) {
          dirtyNames.push(f.Name);
        }
      }
      current = current.EntityInfo.SubtypeSelectorConfig?.FoldIntoForm ? current.ISAChild : null;
    }
    return dirtyNames;
  }

  public get HasUnsavedChangesBeyondRecord(): boolean {
    if (this.HasAdditionalUnsavedChanges) return true;
    if (this.IsFoldedSubtypeDirty) return true;
    const isUnsaved = (p: PendingRecordItem): boolean => p.action === 'delete' || p.entityObject.Dirty;
    if (this.EditMode && this._pendingRecords.some(isUnsaved)) return true;
    const reported = this.RaiseEvent(BaseFormComponentEventCodes.POPULATE_PENDING_RECORDS).pendingChanges;
    return reported.some(isUnsaved);
  }

  protected PendingRecordsDirty(): boolean {
    this.PopulatePendingRecords();
    const pendingRecords = this.PendingRecords;
    if (pendingRecords && pendingRecords.length > 0) {
      for (const p of pendingRecords) {
        if (p.action === 'delete')
          return true;
        else if (p.entityObject.Dirty)
          return true;
      }
    }
    return false;
  }

  protected PopulatePendingRecords() {
    this._pendingRecords = [];
    this.RaiseEvent(BaseFormComponentEventCodes.EDITING_COMPLETE);
    const result = this.RaiseEvent(BaseFormComponentEventCodes.POPULATE_PENDING_RECORDS);
    if (result && result.pendingChanges) {
      for (const p of result.pendingChanges)
        this.PendingRecords.push(p);
    }
  }

  protected ValidatePendingRecords(): ValidationResult[] {
    const results: ValidationResult[] = [];
    for (let i = 0; i < this._pendingRecords.length; i++) {
      const pendingRecord = this._pendingRecords[i];
      results.push(pendingRecord.entityObject.Validate());
    }
    return results;
  }

  // #endregion

  // #region Edit Mode

  public StartEditMode(): void {
    this.EditMode = true;
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setEditMode(entityName, true);
    }
    this.EditModeChanged.emit(true);
  }

  public EndEditMode(): void {
    this.EditMode = false;
    this.clearValidationState();
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setEditMode(entityName, false);
    }
    this.EditModeChanged.emit(false);
  }

  public handleHistoryDialog(): void {
    this.isHistoryDialogOpen = !this.isHistoryDialogOpen;
  }

  public HandleTagsPanel(): void {
    this.IsTagsPanelOpen = !this.IsTagsPanelOpen;
  }

  // #endregion

  // #region Core Form Operations

  /**
   * Record + pending-record validation, merged with whatever panel validity is
   * already known.
   *
   * Synchronous, and therefore blind to a panel validator that has not reported yet —
   * any path that gates a save must use {@link ValidateAsync}. The signature stays
   * synchronous because this is published API with external callers.
   */
  public Validate(): ValidationResult {
    const valResults = this.validateRecordAndPending();
    if (this._omitLastKnownPanelValidation) {
      return valResults;
    }
    return MergePanelValidation(valResults, [
      ...[...this._formPanels].map((panel) => panel.LastKnownValidation()),
      ...[...this._subtypeValidators].map((v) => v.LastKnownValidation()),
    ]);
  }

  /** True only while {@link ValidateAsync} calls {@link Validate}: the awaited panel results take the place of the last-known ones. */
  private _omitLastKnownPanelValidation = false;

  /**
   * {@link Validate}, merged with every mounted panel's validator, awaited. This is what
   * `SaveRecord()` calls.
   *
   * It starts from `Validate()`, so a subclass that overrides `Validate()` still gates the
   * save; the panels' last-known state is left out of that call, because their awaited
   * results replace it.
   *
   * A panel's `Validate()` may be async — anything checking server state will be — and
   * reading such a result synchronously yields a Promise, which tests as "no opinion"
   * and lets an invalid record save with no error and no log.
   */
  public async ValidateAsync(): Promise<ValidationResult> {
    let base: ValidationResult;
    this._omitLastKnownPanelValidation = true;
    try {
      base = this.Validate();
    } finally {
      this._omitLastKnownPanelValidation = false;
    }
    const panelResults = await Promise.all([
      ...[...this._formPanels].map((panel) => panel.Validate()),
      ...[...this._subtypeValidators].map((v) => v.Validate()),
    ]);
    return MergePanelValidation(base, panelResults);
  }

  private validateRecordAndPending(): ValidationResult {
    const targetRecord = this.foldedValidationTarget(<BaseEntity>this.record);
    const valResults = targetRecord.Validate();
    const pendingValResults = this.ValidatePendingRecords();
    for (let i = 0; i < pendingValResults.length; i++) {
      const pendingValResult = pendingValResults[i];
      if (!pendingValResult.Success) {
        valResults.Success = false;
        valResults.Errors.push(...pendingValResult.Errors);
      }
    }
    return valResults;
  }

  private foldedValidationTarget(record: BaseEntity): BaseEntity {
    let current = record;
    while (current.EntityInfo?.SubtypeSelectorConfig?.FoldIntoForm === true && current.ISAChild) {
      current = current.ISAChild;
    }
    return current;
  }

  protected RaiseEvent(eventCode: BaseFormComponentEventCodes) {
    const event = new FormEditingCompleteEvent();
    event.elementRef = this.elementRef;
    event.subEventCode = eventCode;

    MJGlobal.Instance.RaiseEvent({
      event: MJEventType.ComponentEvent,
      component: this,
      eventCode: BaseFormComponentEventCodes.BASE_CODE,
      args: event
    });

    return event;
  }

  private _beforeSaveInterceptor: (() => boolean) | null = null;

  /**
   * Registers a synchronous pre-save gate invoked inside {@link SaveRecord} after validation
   * succeeds and before {@link InternalSaveRecord}. Returning `true` pauses the save (for
   * example, while `<mj-record-form-container>` prompts for Decision 3 Metadata Override confirmation)
   * so overlays (`MjFormDialogComponent`, `MjFormWindowComponent`, `MjFormSlideInComponent`)
   * and full-page forms enforce the exact same guard.
   */
  public RegisterBeforeSaveInterceptor(interceptor: () => boolean): void {
    this._beforeSaveInterceptor = interceptor;
  }

  /** Clears a previously registered pre-save gate if it is still the active interceptor. */
  public ClearBeforeSaveInterceptor(interceptor: () => boolean): void {
    if (this._beforeSaveInterceptor === interceptor) {
      this._beforeSaveInterceptor = null;
    }
  }

  public async SaveRecord(StopEditModeAfterSave: boolean): Promise<boolean> {
    try {
      try {
        (document.activeElement as HTMLElement).blur();
        this.RaiseEvent(BaseFormComponentEventCodes.EDITING_COMPLETE);
      } catch (_e) {
        // ignore blur errors
      }

      if (!this.record) {
        // The only failure this method cannot show the user: with no record there is nothing to
        // validate, toast about or paint. Every other refusal below is already reported through
        // the toast and the fields, so it is NOT logged again here — a second, generic line
        // ("Record not found") on a create that failed validation sent readers hunting for an
        // ID or routing fault that did not exist.
        LogError('Could not save record: the form has no record bound to it');
        return false;
      }

      this.PopulatePendingRecords();
      const valResults = await this.ValidateAsync();
      if (!valResults.Success) {
        this.publishValidationFailure(valResults.Errors);
        return false;
      }

      if (this._beforeSaveInterceptor && this._beforeSaveInterceptor()) {
        return false;
      }

      const result = await this.InternalSaveRecord();
      if (result) {
        this._pendingRecords = [];
        this.clearValidationState();
        this._duplicateEntryCheck?.RecordSaved();
        if (StopEditModeAfterSave)
          this.EndEditMode();

        this.Notification.emit({ Message: 'Record saved successfully', Type: 'success', Duration: 2500 });
        this.RecordSaved.emit({
          EntityName: this.record.EntityInfo.Name,
          RecordId: this.record.PrimaryKey.ToString(),
          Result: { Success: true }
        });
        return true;
      }

      const serverMsg = this.latestResultMessage();
      const errorMsg = serverMsg ? `Save failed: ${serverMsg}` : 'Error saving record';
      // A server-side Validate()/ValidateAsync() refusal comes back with its field-named
      // reasons in LatestResult.Errors (rehydrated by the provider). When any of them names a
      // field on this record, publish them through the SAME path the local Validate() branch
      // uses above, so the field paints red with its message instead of the user getting a
      // toast and a form with nothing marked. Errors with no field source stay toast-only.
      const serverErrors = this.fieldSourcedServerErrors();
      if (serverErrors.length > 0) {
        this.publishValidationFailure(serverErrors);
      } else {
        this.Notification.emit({ Message: errorMsg, Type: 'error', Duration: 5000 });
      }
      this.RecordSaveFailed.emit({ EntityName: this.record.EntityInfo.Name, ErrorMessage: errorMsg });
      return false;
    } catch (e) {
      const errorMsg = 'Error saving record: ' + e;
      this.Notification.emit({ Message: errorMsg, Type: 'error', Duration: 5000 });
      if (this.record) {
        this.RecordSaveFailed.emit({ EntityName: this.record.EntityInfo.Name, ErrorMessage: errorMsg });
      }
      return false;
    }
  }

  public CancelEdit() {
    if (this.record) {
      const r = <BaseEntity>this.record;
      // Capture BEFORE any mutation — Revert() can clear the "new" flag on some
      // entities. We need to know whether this record was ever persisted so we
      // can tell the host to dismiss the form (there's nothing to view).
      const wasNeverSaved = !r.IsSaved;

      if (r.Dirty || this.IsFoldedSubtypeDirty || this.PendingRecordsDirty()) {
        // Revert is safe here — the toolbar's discard dialog already confirmed with the user
        const leaf = this.foldedValidationTarget(r);
        leaf.Revert();
        if (r.EntityInfo?.SubtypeSelectorConfig?.FoldIntoForm === true) {
          void r.ReconcileISAChild();
        }

        const pendingRecords = this.PendingRecords;
        if (pendingRecords && pendingRecords.length > 0) {
          pendingRecords.forEach(p => {
            if (p.action === 'save')
              p.entityObject.Revert();
          });
        }
        this.RaiseEvent(BaseFormComponentEventCodes.REVERT_PENDING_CHANGES);
      }
      this.EndEditMode();

      // For never-saved records, ask the host to dismiss the form — leaving it
      // in view mode shows an empty record (there IS no record) and any
      // subsequent "Create New" click for the same entity would silently
      // reuse this abandoned form. Hosts that don't have a meaningful close
      // semantic can ignore this event.
      if (wasNeverSaved) {
        this.Navigate.emit({ Kind: 'dismiss', Reason: 'new-record-discarded' });
      }
    }
  }

  /**
   * Re-fetches the current record from the database, updating field values
   * in-place and resetting dirty flags. No-op in edit mode or on an unsaved
   * record. Related-entity grids are notified via the form container's
   * {@link FormRecordRefreshCoordinator} after this emits {@link RecordRefreshed}.
   *
   * @param options `ShowSuccessNotification: false` skips the "Record refreshed" notification;
   *   failure notifications still show.
   * @returns true if the record was reloaded from the database.
   */
  public async RefreshRecord(options?: RefreshRecordOptions): Promise<boolean> {
    if (!this.canRefreshRecord()) {
      return false;
    }

    this.IsRefreshing = true;
    this.cdr.markForCheck();

    try {
      return await this.executeRecordRefresh(options?.ShowSuccessNotification ?? true);
    } finally {
      this.IsRefreshing = false;
      this.cdr.markForCheck();
    }
  }

  private canRefreshRecord(): boolean {
    return !!this.record && this.record.IsSaved && !this.EditMode;
  }

  private async executeRecordRefresh(showSuccessNotification: boolean): Promise<boolean> {
    const record = this.record;
    if (!record) {
      return false;
    }

    try {
      const ok = await record.Refresh();
      if (!ok) {
        this.Notification.emit({
          Message: 'Failed to refresh record from database',
          Type: 'error',
          Duration: 5000,
        });
        return false;
      }

      await this.reloadFavoriteStatusAfterRefresh(record);
      if (showSuccessNotification) {
        this.Notification.emit({
          Message: 'Record refreshed from database',
          Type: 'info',
          Duration: 2000,
        });
      }
      this.RecordRefreshed.emit({
        EntityName: record.EntityInfo.Name,
        Record: record,
      });
      return true;
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      this.Notification.emit({
        Message: 'Error refreshing record: ' + detail,
        Type: 'error',
        Duration: 5000,
      });
      return false;
    }
  }

  private async reloadFavoriteStatusAfterRefresh(record: BaseEntity): Promise<void> {
    const md = this.ProviderToUse;
    try {
      this._isFavorite = await md.GetRecordFavoriteStatus(
        md.CurrentUser.ID,
        record.EntityInfo.Name,
        record.PrimaryKey,
      );
    } catch {
      // Non-critical — favorite status remains as is
    }
  }

  protected async InternalSaveRecord(): Promise<boolean> {
    if (this.record) {
      if (this._pendingRecords.length > 0) {
        const md = this.ProviderToUse;
        const tg = await md.CreateTransactionGroup();
        const members: BaseEntity[] = [this.record, ...this._pendingRecords.map(x => x.entityObject)];
        try {
          this.record.TransactionGroup = tg;
          await this.record.Save();

          for (const x of this._pendingRecords) {
            x.entityObject.TransactionGroup = tg;
            if (x.action === 'save') {
              await x.entityObject.Save();
            } else {
              await x.entityObject.Delete();
            }
          }
          return await tg.Submit();
        } finally {
          // A member that keeps this group after Submit would queue its next Save()/Delete() into a
          // group that is already complete, and that call would report success without sending anything.
          for (const member of members) {
            if (member.TransactionGroup === tg) {
              member.TransactionGroup = null;
            }
          }
        }
      } else {
        return await this.record.Save();
      }
    } else {
      return false;
    }
  }

  public async Wait(duration: number): Promise<void> {
    return new Promise<void>(resolve => setTimeout(resolve, duration));
  }

  // #endregion

  // #region Duplicate Entry Check

  private _duplicateEntryCheck: DuplicateEntryCheckController | null = null;

  /**
   * The entry-time duplicate check. While a person enters a new record it asks the server, after
   * each pause in editing, whether the values duplicate existing records, and holds the ones to
   * flag. It only flags: saving is never blocked and nothing is merged. `mj-record-form-container`
   * shows the notice.
   */
  public get DuplicateEntryCheck(): DuplicateEntryCheckController {
    if (!this._duplicateEntryCheck) {
      this._duplicateEntryCheck = new DuplicateEntryCheckController(
        (entityName, values) => this.CheckDuplicateEntry(entityName, values)
      );
    }
    return this._duplicateEntryCheck;
  }

  /** Whether the possible-duplicate notice shows: a new record with flagged candidates not dismissed. */
  public get ShowDuplicateEntryNotice(): boolean {
    return !!this.record && !this.record.IsSaved && (this._duplicateEntryCheck?.IsNoticeVisible ?? false);
  }

  /**
   * A person edited a field on this form. For a new record this restarts the entry-time duplicate
   * check. `mj-record-form-container` calls it for every `mj-form-field` edit; a custom editor that
   * changes the record some other way can call it too.
   *
   * A user who cannot read the entity (one who may only create its records) never starts a check:
   * the server would refuse it, and a flagged record is one they could not open anyway.
   */
  public OnFieldEdited(): void {
    if (this.record && !this.record.IsSaved && this.UserCanRead) {
      this.DuplicateEntryCheck.RecordEdited(this.record);
    }
  }

  /**
   * Opens a flagged candidate the way the form opens any record: a `Navigate` event the host
   * handles, never a router call. It asks for a new tab, so the record being entered is kept.
   */
  public OpenDuplicateCandidate(candidate: DuplicateEntryCandidate): void {
    const entityInfo = this.record?.EntityInfo;
    if (!entityInfo) return;
    this.Navigate.emit({
      Kind: 'record',
      EntityName: entityInfo.Name,
      PrimaryKey: CompositeKey.FromURLSegment(entityInfo, candidate.RecordID),
      OpenInNewTab: true
    });
  }

  /** The person dismissed the possible-duplicate notice. */
  public DismissDuplicateNotice(): void {
    this._duplicateEntryCheck?.Dismiss();
  }

  /**
   * Asks the server whether the values being entered duplicate existing records. A form on a
   * provider that is not a `GraphQLDataProvider` has no server to ask, so the check reports
   * `NotConfigured` and stops for the entity. Override to send the check elsewhere.
   */
  protected async CheckDuplicateEntry(entityName: string, values: Record<string, DuplicateEntryCheckValue>): Promise<DuplicateEntryCheckResult> {
    const provider = this.ProviderToUse;
    if (!(provider instanceof GraphQLDataProvider)) {
      return { Status: 'NotConfigured', Candidates: [] };
    }
    return new GraphQLAIClient(provider).CheckDuplicateEntry({ EntityName: entityName, Values: values });
  }

  // #endregion

  // #region Permissions

  private _userPermissions: { permission: EntityPermissionType; canDo: boolean }[] = [];

  public CheckUserPermission(type: EntityPermissionType): boolean {
    try {
      if (this.record) {
        const perm = this._userPermissions.find(x => x.permission === type);
        if (perm)
          return perm.canDo;
        else {
          const result = this.record.CheckPermissions(type, false);
          this._userPermissions.push({ permission: type, canDo: result });
          return result;
        }
      } else {
        return false;
      }
    } catch (e) {
      LogError(e);
      return false;
    }
  }

  public get UserCanEdit(): boolean {
    return this.CheckUserPermission(EntityPermissionType.Update);
  }

  public get UserCanRead(): boolean {
    return this.CheckUserPermission(EntityPermissionType.Read);
  }

  public get UserCanCreate(): boolean {
    return this.CheckUserPermission(EntityPermissionType.Create);
  }

  public get UserCanDelete(): boolean {
    return this.CheckUserPermission(EntityPermissionType.Delete);
  }

  // #endregion

  // #region Grid Edit Mode

  public GridEditMode(): "None" | "Save" | "Queue" {
    return this.EditMode ? "Queue" : "None";
  }

  // #endregion

  // #region Favorites

  private _isFavorite: boolean = false;

  public get IsFavorite(): boolean {
    return this._isFavorite;
  }

  public async RemoveFavorite(): Promise<void> {
    return this.SetFavoriteStatus(false);
  }

  public async MakeFavorite(): Promise<void> {
    return this.SetFavoriteStatus(true);
  }

  public async SetFavoriteStatus(isFavorite: boolean) {
    const md = this.ProviderToUse;
    await md.SetRecordFavoriteStatus(md.CurrentUser.ID, this.record.EntityInfo.Name, this.record.PrimaryKey, isFavorite, md.CurrentUser);
    this._isFavorite = isFavorite;
  }

  // #endregion

  // #region Related Entity Helpers

  public BuildRelationshipViewParams(item: EntityRelationshipInfo): RunViewParams {
    return EntityInfo.BuildRelationshipViewParams(this.record, item);
  }

  public BuildRelationshipViewParamsByEntityName(relatedEntityName: string, relatedEntityJoinField?: string): RunViewParams {
    const eri = this.GetEntityRelationshipByRelatedEntityName(relatedEntityName, relatedEntityJoinField);
    if (eri)
      return this.BuildRelationshipViewParams(eri);
    else
      return {};
  }

  /**
   * One grid over several FKs to the same related entity (Bill-To OR Ship-To).
   */
  public BuildRelationshipViewParamsForJoinFields(relatedEntityName: string, joinFields: readonly string[]): RunViewParams {
    if (!this.record) return {};
    return EntityInfo.BuildRelationshipViewParamsForJoinFields(this.record, relatedEntityName, joinFields);
  }

  public GetEntityRelationshipByRelatedEntityName(relatedEntityName: string, relatedEntityJoinField?: string): EntityRelationshipInfo | undefined {
    if (this.record) {
      const r = <BaseEntity>this.record;
      const ret = r.EntityInfo.RelatedEntities.filter(x => x.RelatedEntity.trim().toLowerCase() === relatedEntityName.trim().toLowerCase());
      if (ret.length > 1 && relatedEntityJoinField) {
        const ret2 = ret.find(x => x.RelatedEntityJoinField.trim().toLowerCase() === relatedEntityJoinField.trim().toLowerCase());
        if (ret2)
          return ret2;
      } else if (ret.length === 1) {
        return ret[0];
      } else {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * Default values for a new related-entity record so it links back here.
   * Pass `relatedEntityJoinField` when more than one relationship targets the
   * same entity (Bill-To vs Ship-To). When omitted and several matches exist,
   * every matching FK is set — same fields the related grid is filtering on.
   */
  public NewRecordValues(relatedEntityName: string, relatedEntityJoinField?: string): Record<string, unknown> {
    if (!this.record) return {};
    if (relatedEntityJoinField) {
      const eri = this.GetEntityRelationshipByRelatedEntityName(relatedEntityName, relatedEntityJoinField);
      if (eri) return this.NewRecordValuesByEntityRelationship(eri);
      return EntityInfo.BuildRelationshipNewRecordValuesForJoinFields(this.record, [relatedEntityJoinField]);
    }
    const matches = this.record.EntityInfo.RelatedEntities.filter(
      (x) => x.RelatedEntity.trim().toLowerCase() === relatedEntityName.trim().toLowerCase(),
    );
    if (matches.length === 0) return {};
    if (matches.length === 1) return this.NewRecordValuesByEntityRelationship(matches[0]);
    return EntityInfo.BuildRelationshipNewRecordValuesForJoinFields(
      this.record,
      matches.map((m) => m.RelatedEntityJoinField),
    );
  }

  /**
   * Default values for a new related record, setting every listed join field
   * to this record's key. Pair with {@link BuildRelationshipViewParamsForJoinFields}.
   */
  public NewRecordValuesForJoinFields(relatedEntityName: string, joinFields: readonly string[]): Record<string, unknown> {
    if (!this.record || !relatedEntityName) return {};
    return EntityInfo.BuildRelationshipNewRecordValuesForJoinFields(this.record, joinFields);
  }

  public NewRecordValuesByEntityRelationship(item: EntityRelationshipInfo): Record<string, unknown> {
    return EntityInfo.BuildRelationshipNewRecordValues(this.record, item);
  }

  public GetRelatedEntityTabDisplayName(relatedEntityName: string): string {
    if (this.record) {
      const eri = (<BaseEntity>this.record).EntityInfo.RelatedEntities.find(x => x.RelatedEntity === relatedEntityName);
      if (eri)
        return eri.DisplayName;
    }
    return relatedEntityName;
  }

  public get HasRelatedEntities(): boolean {
    if (this.record) {
      const relatedEntities = (<BaseEntity>this.record).EntityInfo.RelatedEntities;
      return relatedEntities && relatedEntities.length > 0;
    }
    return false;
  }

  // #endregion

  // #region Organic Key Helpers

  /**
   * Returns all active organic keys for the current entity, or an empty array if none.
   */
  public get OrganicKeys(): EntityOrganicKeyInfo[] {
    if (this.record) {
      return (<BaseEntity>this.record).EntityInfo.OrganicKeys || [];
    }
    return [];
  }

  /**
   * Whether the current entity has any active organic keys with related entities configured.
   */
  public get HasOrganicKeys(): boolean {
    return this.OrganicKeys.some(ok => ok.RelatedEntities.length > 0);
  }

  /**
   * Returns all organic key related entities across all organic keys, flattened and sorted.
   */
  public get AllOrganicKeyRelatedEntities(): { OrganicKey: EntityOrganicKeyInfo; RelatedEntity: EntityOrganicKeyRelatedEntityInfo }[] {
    const result: { OrganicKey: EntityOrganicKeyInfo; RelatedEntity: EntityOrganicKeyRelatedEntityInfo }[] = [];
    for (const ok of this.OrganicKeys) {
      for (const re of ok.RelatedEntities) {
        result.push({ OrganicKey: ok, RelatedEntity: re });
      }
    }
    return result;
  }

  /**
   * Builds RunViewParams for a specific organic key related entity.
   */
  public BuildOrganicKeyViewParams(
    organicKeyRelatedEntity: EntityOrganicKeyRelatedEntityInfo,
    organicKey: EntityOrganicKeyInfo
  ): RunViewParams {
    if (this.record) {
      return EntityInfo.BuildOrganicKeyViewParams(this.record, organicKeyRelatedEntity, organicKey);
    }
    return {};
  }

  /**
   * Convenience method to build organic key view params by organic key name and related entity name.
   */
  public BuildOrganicKeyViewParamsByNames(organicKeyName: string, relatedEntityName: string): RunViewParams {
    const ok = this.OrganicKeys.find(k => k.Name.trim().toLowerCase() === organicKeyName.trim().toLowerCase());
    if (ok) {
      const re = ok.RelatedEntities.find(r => r.RelatedEntity.trim().toLowerCase() === relatedEntityName.trim().toLowerCase());
      if (re) {
        return this.BuildOrganicKeyViewParams(re, ok);
      }
    }
    return {};
  }

  // #endregion

  // #region Entity Info & Dependencies

  public get EntityInfo(): EntityInfo | undefined {
    try {
      const r = <BaseEntity>this.record;
      if (r)
        return r.EntityInfo;
      else
        return undefined;
    } catch (e) {
      LogError(e);
      return undefined;
    }
  }

  public async ShowDependencies() {
    const md = this.ProviderToUse;
    const dep = await md.GetRecordDependencies(this.record.EntityInfo.Name, this.record.PrimaryKey);
    console.log('Dependencies for: ' + this.record.EntityInfo.Name + ' ' + this.record.PrimaryKey.ToString());
    console.log(dep);
  }

  public ShowChanges(): void {
    if (this.record) {
      const changes = this.record.GetAll(false, true);
      const oldValues = this.record.GetAll(true, true);
      const message =
        'Changes for: ' + this.record.EntityInfo.Name + ' ' + this.record.PrimaryKey.ToString() +
        '\n\n' + JSON.stringify(changes, null, 2) +
        '\n\nOld Values\n\n' + JSON.stringify(oldValues, null, 2);
      console.log(message);
      this.Notification.emit({ Message: message, Type: 'info', Duration: 30000 });
    }
  }

  public async GetListsCanAddTo(): Promise<MJListEntity[]> {
    if (!this.record) {
      LogError('Unable to fetch List records: Record not found');
      return [];
    }

    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const md = this.ProviderToUse;

    const rvResult: RunViewResult<MJListEntity> = await rv.RunView({
      EntityName: 'MJ: Lists',
      ExtraFilter: `UserID = '${md.CurrentUser.ID}' AND EntityID = '${this.record.EntityInfo.ID}'`,
      ResultType: 'entity_object'
    });

    if (!rvResult.Success) {
      LogError('Error running view to fetch lists', undefined, rvResult.ErrorMessage);
      return [];
    }

    return rvResult.Results;
  }

  public async GetRecordDependencies(): Promise<RecordDependency[]> {
    const md = this.ProviderToUse;
    const dependencies: RecordDependency[] = await md.GetRecordDependencies(this.record.EntityInfo.Name, this.record.PrimaryKey);
    return dependencies;
  }

  // #endregion

  // #region Collapsible Section Management

  protected sections: BaseFormSectionInfo[] = [];
  private sectionMap: Map<string, BaseFormSectionInfo> = new Map();

  public searchFilter: string = '';
  public showEmptyFields: boolean = false;

  /** Whether to show all validation errors on fields (set after save failure) */
  private _showValidation = false;
  /** Validation errors from the most recent failed save attempt */
  private _validationErrors: ValidationErrorInfo[] = [];

  private _formContextMemo: FormContext | null = null;

  /**
   * Context handed to every field, panel and slot in the form.
   *
   * Returns the SAME object while nothing in it has changed. Templates bind this getter in
   * dozens of places per form, and Angular evaluates each binding on every change-detection
   * pass — so allocating a fresh object per access handed every child a new reference each
   * pass, defeating input-identity checks and cascading re-renders through the whole form.
   * Building the candidate is cheap (the expensive part, hidden section keys, is memoized);
   * the identity comparison below is what stops the cascade.
   */
  public get formContext(): FormContext {
    // One collector read per access; both contribution-derived values come from it.
    const entity = this.record?.EntityInfo;
    // Only the contributions that apply to the record's state (`visibleWhen`) claim fields or hide sections.
    const regs = entity
      ? RegistrationsForRecordState(CollectFormContributionRegistrations(entity, this.ProviderToUse, { Preview: this.placementPreview }), this.record?.IsSaved)
      : null;
    const next: FormContext = {
      sectionFilter: this.searchFilter,
      showEmptyFields: this.showEmptyFields,
      showValidation: this._showValidation,
      validationErrors: this._validationErrors,
      validationRevision: this._validationRevision,
      collapsibleSections: this.Config?.CollapsibleSections,
      enableRecordLinks: this.Config?.EnableRecordLinks,
      showRelatedEntities: this.Config?.ShowRelatedEntities,
      hiddenSectionKeys: this.resolveHiddenSectionKeys(entity, regs),
      claimedFieldNames: this.contributionClaimedFieldNames(entity, regs),
      visibleSectionKeys: this.Config?.VisibleSectionKeys,
      allowSectionReorder: this.resolveAllowSectionReorder()
    };
    const prev = this._formContextMemo;
    if (prev && FormContextsEqual(prev, next)) return prev;
    this._formContextMemo = next;
    return next;
  }

  /** Memo for {@link resolveHiddenSectionKeys}. */
  private _resolvedHiddenKeysMemo: { claimed: string[]; configured: string[] | undefined; merged: string[] } | null = null;

  /**
   * Config HiddenSectionKeys plus section keys winning contributions asked
   * to hide (related-entity claims and `replacesSectionKey` field panels).
   */
  private resolveHiddenSectionKeys(
    entity: EntityInfo | undefined,
    regs: readonly FormContributionRegistration[] | null,
  ): string[] | undefined {
    const claimed = this.contributionHiddenSectionKeys(entity, regs);
    const configured = this.Config?.HiddenSectionKeys;
    if (claimed.length === 0) return configured;
    // Memoized on the identity of both inputs: without it this concatenation returns a new
    // array per access, which alone would make every formContext look changed.
    const memo = this._resolvedHiddenKeysMemo;
    if (memo && memo.claimed === claimed && memo.configured === configured) return memo.merged;
    const merged = [...(configured ?? []), ...claimed];
    this._resolvedHiddenKeysMemo = { claimed, configured, merged };
    return merged;
  }

  /** Memo for {@link contributionClaimedFieldNames} — same reasoning as the hidden-keys memo. */
  private _claimedFieldsMemo: { entity: EntityInfo; regs: readonly FormContributionRegistration[]; names: string[] } | null = null;

  /**
   * Field names a winning contribution stands in for, so no section draws them.
   *
   * Empty stays `undefined` rather than `[]`: `formContext` is compared by value on every
   * change-detection pass, and a fresh empty array per pass would make every context look
   * different from the last one.
   */
  private contributionClaimedFieldNames(
    entity: EntityInfo | undefined,
    regs: readonly FormContributionRegistration[] | null,
  ): string[] | undefined {
    if (!entity || !regs) return undefined;
    const memo = this._claimedFieldsMemo;
    if (!(memo && memo.entity === entity && memo.regs === regs)) {
      const names = ContributionClaimedFieldNames(
        entity.Name,
        entity.RelatedEntities,
        entity.ChildEntities.map((child) => child.ID),
        regs,
      );
      this._claimedFieldsMemo = { entity, regs, names };
    }
    const names = this._claimedFieldsMemo!.names;
    return names.length > 0 ? names : undefined;
  }

  /** Memo for {@link contributionHiddenSectionKeys} — see the comment there. */
  private _hiddenKeysMemo: { entity: EntityInfo; regs: readonly FormContributionRegistration[]; keys: string[] } | null = null;

  /**
   * Section keys hidden because a contribution claimed them.
   *
   * Memoized on the identity of the merged registration list, which the collector returns as
   * a stable reference until something actually changes. That matters because this sits under
   * the `formContext` getter, which is bound in dozens of places per form and re-evaluated on
   * every change-detection pass — and `ContributionHiddenSectionKeys` runs the WHOLE composer
   * (collapse, relationship walk, section-key construction) on each call. Running that per
   * binding per pass is what made forms lag.
   */
  private contributionHiddenSectionKeys(
    entity: EntityInfo | undefined,
    regs: readonly FormContributionRegistration[] | null,
  ): string[] {
    // `regs` is merged: compiled registrations plus the rows that apply to this user.
    if (!entity || !regs) return [];
    const memo = this._hiddenKeysMemo;
    if (memo && memo.entity === entity && memo.regs === regs) return memo.keys;
    const keys = ContributionHiddenSectionKeys(
      entity.Name,
      entity.RelatedEntities,
      entity.ChildEntities.map((child) => child.ID),
      regs,
    );
    this._hiddenKeysMemo = { entity, regs, keys };
    return keys;
  }

  /**
   * Resolves whether section drag-reorder is allowed for the current Config.
   * When no toolbar is rendered (dialog/slide-in, `Config.Toolbar === null`)
   * reorder is disabled; otherwise we honor the toolbar config's flag, defaulting
   * to allowed when unspecified (classic tab behavior).
   */
  private resolveAllowSectionReorder(): boolean {
    if (!this.Config) return true;
    if (this.Config.Toolbar === null) return false;
    return this.Config.Toolbar?.AllowSectionReorder ?? true;
  }

  /**
   * Bumped on every {@link publishValidationFailure}; published as `FormContext.validationRevision`
   * so a field can tell an edit made before the failure from one made after it.
   */
  private _validationRevision = 0;

  /**
   * The ONE way validation errors reach the fields and the user — used by both the local
   * `Validate()` refusal and a server-side refusal that came back on `LatestResult.Errors`, so the
   * two cannot drift: broadcast through `FormContext` (fields match `Source === FieldName`), bump
   * the revision, toast the messages, and raise `ValidationFailed`.
   */
  private publishValidationFailure(errors: ValidationErrorInfo[]): void {
    this._showValidation = true;
    this._validationErrors = errors;
    this._validationRevision++;
    this.cdr.markForCheck();

    const errorMessages = errors.map(x => x.Message);
    this.Notification.emit({
      Message: 'Validation Errors\n' + errorMessages.join('\n'),
      Type: 'warning',
      Duration: 5000
    });
    this.ValidationFailed.emit({ EntityName: this.record.EntityInfo.Name, Errors: errorMessages });
  }

  /**
   * The structured errors of the last failed save, when at least one names a field on this record.
   *
   * `LatestResult.Errors` is untyped and may hold anything a provider put there, so it is normalised
   * through `DeserializeValidationErrors` first. Returns `[]` unless some entry's `Source` is one of
   * this record's field names — a refusal that is purely record-level ("the database timed out",
   * "not authorised") has nothing to paint and keeps the plain error toast. When there IS a
   * field-sourced entry, the WHOLE set is returned: field-agnostic entries paint nothing (no field
   * matches an empty Source) but still belong in the toast.
   */
  private fieldSourcedServerErrors(): ValidationErrorInfo[] {
    const target = this.record ? this.foldedValidationTarget(this.record) : null;
    const rawErrors = target?.LatestResult?.Errors?.length ? target.LatestResult.Errors : this.record?.LatestResult?.Errors;
    const errors = DeserializeValidationErrors(rawErrors);
    if (errors.length === 0 || !this.record) return [];
    const fieldNames = new Set(this.record.EntityInfo.Fields.map(f => f.Name));
    if (target && target !== this.record) {
      for (const f of target.EntityInfo.Fields) {
        fieldNames.add(f.Name);
      }
    }
    return errors.some(e => e.Source.length > 0 && fieldNames.has(e.Source)) ? errors : [];
  }

  /** Clears all validation display state (called on save success, cancel, end edit) */
  private clearValidationState(): void {
    this._showValidation = false;
    this._validationErrors = [];
  }

  private filterSubject = new Subject<string>();
  private filterSubscription?: Subscription;

  protected initSections(sections: (BaseFormSectionInfo | { sectionKey: string; sectionName: string; isExpanded: boolean; rowCount?: number; metadata?: unknown })[]): void {
    this.sections = sections.map(s =>
      s instanceof BaseFormSectionInfo
        ? s
        : new BaseFormSectionInfo(s.sectionKey, s.sectionName, s.isExpanded, s.rowCount, s.metadata)
    );
    this.sectionMap.clear();
    this.seededExpandedSectionKeys.clear();
    this.sections.forEach(section => {
      this.sectionMap.set(section.sectionKey, section);
      if (section.isExpanded) this.seededExpandedSectionKeys.add(section.sectionKey);
    });
  }

  /**
   * Sections `initSections()` seeded expanded (field sections). Kept apart from
   * `BaseFormSectionInfo.isExpanded`, which follows the user's toggles, because chrome-rule
   * gating needs the form's own default: a section seeded collapsed loads lazily.
   */
  private seededExpandedSectionKeys = new Set<string>();

  protected getSection(sectionKey: string): BaseFormSectionInfo | undefined {
    return this.sectionMap.get(sectionKey);
  }

  public IsSectionExpanded(sectionKey: string, defaultExpanded?: boolean): boolean {
    const section = this.sectionMap.get(sectionKey);
    // A section an admin ruled `None` (Form Chrome Rules) is shown nowhere, so it reports
    // collapsed whatever the user's saved state says: every lazy loader (a related grid's
    // [AllowLoad], a contribution panel) asks here, and none of them should load its data.
    if (this.isSuppressedOrPending(sectionKey, defaultExpanded ?? this.seededExpandedSectionKeys.has(sectionKey))) {
      return false;
    }
    // When the caller doesn't pass an explicit default, fall back to the value seeded by
    // initSections() — related-entity and System Metadata panels are seeded collapsed there.
    // Without this, FormStateService falls back to its global DEFAULT_SECTION_STATE (isExpanded=true),
    // which reports a never-before-visited related-entity panel as expanded and causes its data grid
    // (bound [AllowLoad]="IsSectionExpanded(key)") to fetch on form open even while the panel is collapsed.
    // When the caller passes no explicit default, fall back to the value seeded by initSections().
    // If the section isn't in sectionMap yet — which happens during the window before the form's
    // async ngOnInit calls initSections(), e.g. when a record is opened already-loaded via an
    // in-app double-click so the grids render in the first change-detection pass — coalesce to
    // FALSE rather than letting FormStateService fall through to its global expanded default. A
    // missing section must NOT report as expanded, or its data grid (bound [AllowLoad]="IsSectionExpanded(key)")
    // fires a RunView on open before the seeded collapsed default is applied.
    const resolvedDefault = defaultExpanded !== undefined ? defaultExpanded : (section?.isExpanded ?? false);
    const entityName = this.getEntityName();
    if (entityName) {
      return this.formStateService.isSectionExpanded(entityName, sectionKey, resolvedDefault);
    }
    return section ? section.isExpanded : (defaultExpanded !== undefined ? defaultExpanded : true);
  }

  /**
   * Chrome-rule suppression pushed by `<mj-record-form-container>`, which owns the chrome
   * coordinator. `null` for a form outside a container: nothing is gated.
   */
  private chromeSuppression: FormChromeSuppression | null = null;

  /**
   * Called by the form container as the entity's chrome rules load. Until `RulesResolved`,
   * sections that start collapsed (related grids, contribution panels — the ones that load
   * lazily) report collapsed, so nothing loads for a section a rule may be about to hide.
   * After it, a section in `SuppressedSectionKeys` always reports collapsed.
   */
  public SetChromeSuppression(state: FormChromeSuppression | null): void {
    this.chromeSuppression = state;
    this.cdr.markForCheck();
  }

  /**
   * True when {@link IsSectionExpanded} must answer false because of chrome rules: the section
   * is suppressed, or the rules are still loading and the section starts collapsed. Field
   * sections start expanded and are not rule targets, so they are not held back; related grids
   * and contribution panels start collapsed and are.
   */
  private isSuppressedOrPending(sectionKey: string, seededExpanded: boolean): boolean {
    const state = this.chromeSuppression;
    if (!state) return false;
    if (!state.RulesResolved) return !seededExpanded;
    return state.SuppressedSectionKeys.has(sectionKey);
  }

  public SetSectionExpanded(sectionKey: string, isExpanded: boolean): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setSectionExpanded(entityName, sectionKey, isExpanded);
    }
    const section = this.sectionMap.get(sectionKey);
    if (section) {
      section.isExpanded = isExpanded;
    }
  }

  /**
   * The row count shown as a section's badge. `undefined` until known, and always
   * `undefined` for a section whose badge is turned off (`showCount: false`) — use
   * {@link PeekSectionRowCount} for the underlying number.
   */
  public GetSectionRowCount(sectionKey: string): number | undefined {
    if (this.suppressedBadgeSectionKeys.has(sectionKey)) return undefined;
    return this.PeekSectionRowCount(sectionKey);
  }

  /** The last known row count for a section, regardless of whether its badge shows. */
  public PeekSectionRowCount(sectionKey: string): number | undefined {
    return this.sectionMap.get(sectionKey)?.rowCount;
  }

  private suppressedBadgeSectionKeys = new Set<string>();

  /** Show or hide a section's row-count badge (metadata `showCount`). The count itself is still tracked. */
  public SetSectionBadgeVisible(sectionKey: string, visible: boolean): void {
    const changed = visible ? this.suppressedBadgeSectionKeys.delete(sectionKey) : !this.suppressedBadgeSectionKeys.has(sectionKey);
    if (!visible) this.suppressedBadgeSectionKeys.add(sectionKey);
    if (changed) this.cdr.markForCheck();
  }

  public SetSectionRowCount(sectionKey: string, rowCount: number): void {
    const previous = this.PeekSectionRowCount(sectionKey);
    this.applySectionRowCount(sectionKey, rowCount);
    if (previous !== rowCount) {
      this.SectionRowCountChanged.emit({ SectionKey: sectionKey, RowCount: rowCount, Previous: previous });
    }
  }

  private applySectionRowCount(sectionKey: string, rowCount: number): void {
    let section = this.sectionMap.get(sectionKey);
    if (!section) {
      // Contribution panels use their own SectionKey (e.g. 'orders') which
      // is never seeded by generated initSections(). Kept in the map only, so the
      // left-nav rail badge reads the count the same way baked grids do. It stays out
      // of `sections`: that list is the form's declared order, and a key in it is drawn
      // at its index instead of at the slot the panel was placed in.
      section = new BaseFormSectionInfo(sectionKey, sectionKey, false, rowCount);
      this.sectionMap.set(sectionKey, section);
    } else {
      section.rowCount = rowCount;
    }
    this.cdr.markForCheck();
  }

  public GetSectionPanelHeight(sectionKey: string): number | undefined {
    const entityName = this.getEntityName();
    if (entityName) {
      return this.formStateService.getSectionPanelHeight(entityName, sectionKey);
    }
    return undefined;
  }

  public SetSectionPanelHeight(sectionKey: string, height: number): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setSectionPanelHeight(entityName, sectionKey, height);
    }
  }

  public toggleSection(sectionKey: string): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.toggleSection(entityName, sectionKey);
    }
    const section = this.sectionMap.get(sectionKey);
    if (section) {
      section.isExpanded = !section.isExpanded;
    }
  }

  /**
   * Expand any sections that are visible (match the current filter) but currently collapsed.
   * Called after filter changes so the user can immediately see matching content.
   */
  private expandMatchingSections(): void {
    if (!this.collapsiblePanels) return;
    this.collapsiblePanels.forEach(panel => {
      if (panel.IsVisible && !panel.Expanded) {
        this.SetSectionExpanded(panel.SectionKey, true);
      }
    });
  }

  public expandAllSections(): void {
    const entityName = this.getEntityName();
    const sectionKeys = this.sections.map(s => s.sectionKey);
    if (entityName && sectionKeys.length > 0) {
      this.formStateService.expandAllSections(entityName, sectionKeys);
    }
    this.sections.forEach(section => {
      section.isExpanded = true;
    });
  }

  public collapseAllSections(): void {
    const entityName = this.getEntityName();
    const sectionKeys = this.sections.map(s => s.sectionKey);
    if (entityName && sectionKeys.length > 0) {
      this.formStateService.collapseAllSections(entityName, sectionKeys);
    }
    this.sections.forEach(section => {
      section.isExpanded = false;
    });
  }

  public getExpandedCount(): number {
    const entityName = this.getEntityName();
    const sectionKeys = this.sections.map(s => s.sectionKey);
    if (entityName && sectionKeys.length > 0) {
      return this.formStateService.getExpandedCount(entityName, sectionKeys);
    }
    return this.sections.filter(section => section.isExpanded).length;
  }

  public getVisibleSectionCount(): number {
    if (!this.collapsiblePanels || this.collapsiblePanels.length === 0) {
      return this.sections.length;
    }
    return this.collapsiblePanels.filter(panel => panel.IsVisible).length;
  }

  public getTotalSectionCount(): number {
    return this.sections.length;
  }

  public onFilterChange(searchTerm: string): void {
    this.filterSubject.next(searchTerm);
  }

  public getEntityName(): string {
    return this.record?.EntityInfo?.Name || '';
  }

  /**
   * Component-level default width mode, used when neither entity metadata
   * (`EntityInfo?.ConfigurationObject?.UI?.Form?.DefaultWidthMode`) nor a user
   * override persisted via `UserInfoEngine` specifies one.
   * Subclasses (for example, custom full-bleed forms) can set this property or
   * override `getDefaultFormWidthMode()`.
   */
  public DefaultWidthMode: FormWidthMode = 'centered';

  /**
   * Effective default width mode when the user has NOT explicitly chosen a width
   * for this entity yet (first visit, nothing persisted in User Settings).
   *
   * Once the user toggles the width via the toolbar, their choice persists via
   * `setFormWidthMode()` (`UserInfoEngine`) and takes priority over this default.
   */
  public getDefaultFormWidthMode(): FormWidthMode {
    return this.Config?.WidthMode
      ?? this.EntityInfo?.ConfigurationObject?.UI?.Form?.DefaultWidthMode
      ?? this.DefaultWidthMode
      ?? 'centered';
  }

  public getFormWidthMode(): FormWidthMode {
    const entityName = this.getEntityName();
    if (entityName && this.formStateService.hasExplicitWidthMode(entityName)) {
      return this.formStateService.getWidthMode(entityName);
    }
    return this.getDefaultFormWidthMode();
  }

  public setFormWidthMode(widthMode: FormWidthMode): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setWidthMode(entityName, widthMode);
    }
  }

  public toggleFormWidthMode(): void {
    const entityName = this.getEntityName();
    if (entityName) {
      const current = this.getFormWidthMode();
      this.formStateService.setWidthMode(entityName, current === 'centered' ? 'full-width' : 'centered');
    }
  }

  // #endregion

  // #region Section Ordering

  public getSectionOrder(): string[] {
    const entityName = this.getEntityName();
    if (entityName) {
      const customOrder = this.formStateService.getSectionOrder(entityName);
      if (customOrder && customOrder.length > 0) {
        return customOrder;
      }
    }
    return this.sections.map(s => s.sectionKey);
  }

  public setSectionOrder(sectionOrder: string[]): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setSectionOrder(entityName, sectionOrder);
    }
  }

  public resetSectionOrder(): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.resetSectionOrder(entityName);
    }
  }

  public hasCustomSectionOrder(): boolean {
    const entityName = this.getEntityName();
    if (entityName) {
      return this.formStateService.hasCustomSectionOrder(entityName);
    }
    return false;
  }

  public getMoreSectionKeys(): string[] {
    const entityName = this.getEntityName();
    if (!entityName) return [];
    return this.formStateService.getMoreSectionKeys(entityName) ?? [];
  }

  public getFirstClassSectionKeys(): string[] {
    const entityName = this.getEntityName();
    if (!entityName) return [];
    return this.formStateService.getFirstClassSectionKeys(entityName) ?? [];
  }

  public setChromeMembership(moreSectionKeys: string[], firstClassSectionKeys: string[]): void {
    const entityName = this.getEntityName();
    if (entityName) {
      this.formStateService.setChromeMembership(entityName, moreSectionKeys, firstClassSectionKeys);
    }
  }

  public getSectionDisplayOrder(sectionKey: string): number {
    const order = this.getSectionOrder();
    const index = order.indexOf(sectionKey);
    return index >= 0 ? index : this.sections.length;
  }

  /**
   * Where this key sits in the section order, or null when it is not in it at all.
   *
   * {@link getSectionDisplayOrder} cannot answer that: it returns the section count for
   * an unknown key, which is indistinguishable from a real last position. A contribution
   * panel is not in the form's declared sections, so a caller has to be able to tell
   * "the user placed this here" from "nobody has said where this goes".
   */
  public getSectionOrderIndex(sectionKey: string): number | null {
    const index = this.getSectionOrder().indexOf(sectionKey);
    return index >= 0 ? index : null;
  }

  // #endregion

  // #region Form Container Event Handlers

  /**
   * Handles navigation events from the form container and related entity grids.
   * Relays the event upward via the Navigate @Output for the host application to handle.
   * Generated form templates bind this as: (Navigate)="OnFormNavigate($event)"
   */
  public OnFormNavigate(event: FormNavigationEvent): void {
    this.Navigate.emit(event);
  }

  /**
   * The reason the last save or delete failed, as the record's `LatestResult` states it.
   * `CompleteMessage` joins the message with every error the server returned, so a server-side
   * refusal (a validation rule, a permission, a referencing row) reaches the user instead of a
   * generic "Error ..." text. Empty when the record has no result or the result has no message.
   */
  private latestResultMessage(): string {
    const latest = this.record?.LatestResult;
    if (!latest) return '';
    return latest.CompleteMessage || latest.Message || '';
  }

  /**
   * Handles delete requests from the form container.
   * Emits RecordDeleted on success, RecordDeleteFailed on failure.
   * Generated form templates bind this as: (DeleteRequested)="OnDeleteRequested()"
   */
  public async OnDeleteRequested(): Promise<void> {
    if (!this.record || !this.record.IsSaved) return;
    try {
      const result = await this.record.Delete();
      if (result) {
        this.Notification.emit({ Message: 'Record deleted successfully', Type: 'success', Duration: 2500 });
        this.RecordDeleted.emit({
          EntityName: this.record.EntityInfo.Name,
          RecordId: this.record.PrimaryKey.ToString()
        });
      } else {
        const serverMsg = this.latestResultMessage();
        const errorMsg = serverMsg ? `Delete failed: ${serverMsg}` : 'Error deleting record';
        this.Notification.emit({ Message: errorMsg, Type: 'error', Duration: 5000 });
        this.RecordDeleteFailed.emit({ EntityName: this.record.EntityInfo.Name, ErrorMessage: errorMsg });
      }
    } catch (e) {
      const errorMsg = 'Error deleting record: ' + e;
      this.Notification.emit({ Message: errorMsg, Type: 'error', Duration: 5000 });
      this.RecordDeleteFailed.emit({ EntityName: this.record.EntityInfo.Name, ErrorMessage: errorMsg });
    }
  }

  /**
   * Handles favorite toggle from the form container.
   * Generated form templates bind this as: (FavoriteToggled)="OnFavoriteToggled()"
   */
  public async OnFavoriteToggled(): Promise<void> {
    await this.SetFavoriteStatus(!this.IsFavorite);
  }

  /**
   * Handles history view requests from the form container.
   * Generated form templates bind this as: (HistoryRequested)="OnHistoryRequested()"
   */
  public OnHistoryRequested(): void {
    this.handleHistoryDialog();
  }

  /**
   * Handles list management requests from the form container.
   * Generated form templates bind this as: (ListManagementRequested)="OnListManagementRequested()"
   */
  public OnListManagementRequested(): void {
    // List management dialog is handled by the host application
    // Subclasses can override this to implement custom list management
  }

  // #endregion
}

// ClassFactory asks for this wildcard before the core forms chunk runs its decorators.
// Keep the lookup stable when production builds shorten the constructor name.
StampClassName(BaseFormComponent, 'BaseFormComponent');
