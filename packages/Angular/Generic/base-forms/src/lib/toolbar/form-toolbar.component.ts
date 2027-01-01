import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy, TemplateRef, ChangeDetectorRef, inject, DoCheck, OnInit, OnDestroy, ElementRef, Renderer2 } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { IsPhoneViewport, WatchPhoneViewport } from '../chrome/phone-viewport';
import { BaseEntity, EntityInfo, CompositeKey, LogError } from '@memberjunction/core';
import { UUIDsEqual, GenerateSingularName } from '@memberjunction/global';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { RecordCloneService, type CloneCompletedEvent, type CloneNavigationEvent } from '@memberjunction/ng-record-clone';
import { FormToolbarConfig, DEFAULT_TOOLBAR_CONFIG } from '../types/toolbar-config';
import { FormToolbarItemConfig, FormToolbarItemKey, FormToolbarItemClickEventArgs, ResolvedToolbarItem } from '../types/form-toolbar-item';
import { IsAccordionFormChrome } from '../chrome/form-chrome';
import { FormNavigationEvent } from '../types/navigation-events';
import { DiscoverISADescendants, BuildDescendantTree, IsaRelatedItem } from '../isa-related-panel/isa-hierarchy-utils';
import { FormWidthMode, FormModeSwitch, FormContext } from '../types/form-types';
import { FormRecordRefreshCoordinator } from '../form-record-refresh.coordinator';
import { UserCanManageForm } from '../panel-manager/manage-form-authorization';
import {
  BeforeSaveEventArgs,
  BeforeDeleteEventArgs,
  BeforeRefreshEventArgs,
  BeforeCancelEventArgs,
  BeforeHistoryViewEventArgs,
  BeforeListManagementEventArgs,
  BeforeCloneEventArgs,
  CustomToolbarButtonClickEventArgs,
  CustomToolbarButton
} from '../types/form-events';

/** User setting that stores the toolbar actions a user pinned, shared across every form. */
export const TOOLBAR_PINS_SETTING_KEY = 'mj.form.toolbar.pinnedActions';

/** User setting that stores whether the form toolbar stays pinned open in Read Mode (global + per-entity). */
export const TOOLBAR_VISIBILITY_SETTING_KEY = 'mj.form.toolbar.visibility';

export interface FormToolbarVisibilitySetting {
  Version: 1;
  /** When true, the full toolbar stays expanded in Read Mode across all entities by default. */
  GlobalPinned: boolean;
  /**
   * Per-entity overrides keyed by EntityInfo.Name (e.g. "MJ: Entities": true).
   * - true: always expanded on this entity
   * - false: always collapsed on this entity (even when GlobalPinned is true)
   * - omitted: inherits GlobalPinned (which defaults to false)
   */
  EntityPinned?: Record<string, boolean>;
}

/** Built-in actions that start pinned for a user who has not chosen pins. */
export const DEFAULT_PINNED_TOOLBAR_ACTIONS: readonly string[] = ['favorite', 'history'];

/** More-menu labels for the built-in actions, whose buttons are icon-only. */
const STANDARD_MENU_LABELS: Record<string, string> = {
  edit: 'Edit',
  delete: 'Delete record',
  refresh: 'Refresh',
  clone: 'Clone',
  favorite: 'Favorite',
  history: 'History',
  list: 'Add to list',
  tags: 'Tags',
  comments: 'Comments',
  links: 'Links',
  attachments: 'Attachments',
  'ask-ai': 'Ask AI',
};

/**
 * Configurable form toolbar component.
 *
 * Renders action buttons (edit, save, delete, favorite, history, lists),
 * the IS-A entity hierarchy breadcrumb, and section controls (search, expand/collapse).
 *
 * All navigation actions are emitted as events - the toolbar never calls any routing
 * service directly. The host application subscribes and maps to its own navigation.
 *
 * @example
 * ```html
 * <mj-form-toolbar
 *   [record]="record"
 *   [editMode]="editMode"
 *   [config]="toolbarConfig"
 *   (Navigate)="onNavigate($event)"
 *   (EditModeChange)="editMode = $event"
 *   (SaveRequested)="onSave()"
 *   (DeleteRequested)="onDelete()">
 * </mj-form-toolbar>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-form-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './form-toolbar.component.html',
  styleUrls: ['./form-toolbar.component.css']
})
export class MjFormToolbarComponent extends BaseAngularComponent implements DoCheck, OnInit, OnDestroy {
  private cdr = inject(ChangeDetectorRef);
  private recordRefresh = inject(FormRecordRefreshCoordinator, { optional: true });
  private cloneService = inject(RecordCloneService);
  private host = inject(ElementRef<HTMLElement>);
  private renderer = inject(Renderer2);
  private destroy$ = new Subject<void>();

  // ---- Deprecated form reference (backward compat) ----

  private _formRef: unknown;

  /**
   * @deprecated Use `<mj-record-form-container>` or pass individual inputs instead.
   * Accepts a form component reference for backward compatibility.
   * When set, the toolbar reads Record, EditMode, etc. from this reference.
   */
  @Input() set Form(value: unknown) { this._formRef = value; }
  get Form(): unknown { return this._formRef; }

  /** @deprecated Use [Form] or individual inputs instead */
  @Input('form') set _deprecatedForm(value: unknown) { this.Form = value; }

  // ---- Inputs ----

  /** The entity record being displayed/edited */
  @Input() Record!: BaseEntity;

  /** Whether the form is in edit mode */
  @Input() EditMode = false;

  /** Whether the current user has edit permission */
  @Input() UserCanEdit = false;

  /** Whether the current user has delete permission */
  @Input() UserCanDelete = false;

  /** Whether the record is currently a favorite */
  @Input() IsFavorite = false;

  /** Whether favorite init has completed (prevents flash of wrong icon) */
  @Input() FavoriteInitDone = false;

  /** Whether the record has unsaved changes */
  @Input() IsDirty = false;

  /** Names of dirty fields for display in save bar */
  @Input() DirtyFieldNames: string[] = [];

  /** Count of lists this record belongs to */
  @Input() ListCount = 0;

  /** Number of tags applied to this record */
  @Input() TagCount = 0;

  /** Whether the tags panel is currently open */
  @Input() IsTagsPanelOpen = false;

  /** Whether the links drawer is currently open */
  @Input() LinksOpen = false;

  /** Number of linked records for this record */
  @Input() LinkCount = 0;

  /** Whether the comments drawer is currently open */
  @Input() CommentsOpen = false;

  /** Number of open anchored comments on this record */
  @Input() CommentCount = 0;

  /** Number of active field conflicts requiring review in edit mode */
  @Input() ConflictCount = 0;

  /** Number of attachments linked to this record */
  @Input() AttachmentCount = 0;

  /** Whether the attachments feature is available for this record */
  @Input() AttachmentsAvailable = false;

  /** Whether the attachments panel is currently open */
  @Input() IsAttachmentsPanelOpen = false;

  /** Number of record change versions for this record (displayed as "vN" badge on history button) */
  @Input() VersionCount = 0;

  /** Entity info for IS-A hierarchy and metadata */
  @Input() EntityInfo: EntityInfo | null = null;

  /** Toolbar configuration controlling visibility and behavior */
  @Input() Config: FormToolbarConfig = DEFAULT_TOOLBAR_CONFIG;

  /** Whether to show the toolbar in a saving/loading state */
  @Input() IsSaving = false;

  /** Whether a refresh from database operation is currently in progress */
  @Input() IsRefreshing = false;

  // Section controls inputs
  @Input() VisibleSectionCount = 0;
  @Input() TotalSectionCount = 0;
  @Input() ExpandedSectionCount = 0;
  @Input() SearchFilter = '';
  @Input() ShowEmptyFields = false;
  @Input() WidthMode: FormWidthMode = 'centered';
  @Input() HasCustomSectionOrder = false;
  /** Whether empty (0-count) sections are currently hidden across the left rail. */
  @Input() HideEmptySections = true;
  /** Count of hideable empty (0-count) sections across the rail; 0 omits the toggle. */
  @Input() HideableEmptyCount = 0;

  /**
   * Whether the host form has manageable panels/variants to offer the "Advanced..."
   * ("Manage this form") entry at the bottom of the View menu. Still gated on the
   * `Forms: Manage Form` authorization via {@link CanManageForm}.
   */
  @Input() ShowManageForm = false;

  /**
   * Form chrome layout. Expand/collapse-all only render for accordion.
   * Left-nav and right-nav show one section at a time.
   */
  @Input() ChromeLayout: 'accordion' | 'left-nav' | 'right-nav' = 'accordion';

  get ShowExpandCollapseAll(): boolean {
    return this.Config.ShowExpandCollapseAllButtons && IsAccordionFormChrome(this.ChromeLayout);
  }

  /** Optional template for additional toolbar actions */
  @Input() AdditionalActionsTemplate: TemplateRef<unknown> | null = null;

  /**
   * Available form variants for this entity. When the array has >1 entry
   * and `Config.ShowFormVariantPicker` is true, the toolbar renders a
   * right-side "form picker" button (icon) that opens a dropdown with
   * the Default form + each variant. Picking emits {@link VariantPicked}
   * with the override ID, or null for the CodeGen Angular default.
   *
   * Shape is intentionally minimal — Generic doesn't depend on the
   * resolver row type. Hosts shape their data into this. See
   * {@link VariantPickerItem} on the container for the canonical shape.
   */
  @Input() Variants: Array<{ ID: string; Label: string; Scope: 'User' | 'Role' | 'Global'; Status: 'Active' | 'Pending' | 'Inactive' }> = [];

  /** Dynamic toolbar items registered by FormComponent or BaseFormPanels */
  @Input() RegisteredItems: FormToolbarItemConfig[] = [];

  /** Toolbar item property overrides */
  @Input() ItemOverrides: ReadonlyMap<string, Partial<FormToolbarItemConfig>> | null = null;

  /** Reference to the form component instance for event payloads */
  @Input() FormComponent: unknown = null;

  /** The currently-applied variant ID, or null when the Default form is active. */
  @Input() CurrentVariantID: string | null = null;

  /**
   * Callback supplied by the form host when the entity has both a custom view
   * and a CodeGen standard form. Shown inside the More menu across all viewports.
   */
  @Input() FormModeSwitch: FormModeSwitch | null = null;

  // ---- Outputs ----

  /** Emitted when any toolbar item (standard or custom) is clicked */
  @Output() ToolbarItemClick = new EventEmitter<FormToolbarItemClickEventArgs>();

  /** Emitted for all navigation actions (record links, hierarchy clicks, etc.) */
  @Output() Navigate = new EventEmitter<FormNavigationEvent>();

  /** Request to enter or exit edit mode */
  @Output() EditModeChange = new EventEmitter<boolean>();

  /** Emitted BEFORE save - can be cancelled by setting event.Cancel = true */
  @Output() BeforeSave = new EventEmitter<BeforeSaveEventArgs>();

  /** Request to save the current record */
  @Output() SaveRequested = new EventEmitter<void>();

  /** Emitted BEFORE cancel - can be cancelled by setting event.Cancel = true */
  @Output() BeforeCancel = new EventEmitter<BeforeCancelEventArgs>();

  /** Request to cancel editing and revert changes */
  @Output() CancelRequested = new EventEmitter<void>();

  /** Emitted BEFORE delete - can be cancelled by setting event.Cancel = true */
  @Output() BeforeDelete = new EventEmitter<BeforeDeleteEventArgs>();

  /** Request to delete the current record */
  @Output() DeleteRequested = new EventEmitter<void>();

  /** Emitted BEFORE refresh - can be cancelled by setting event.Cancel = true */
  @Output() BeforeRefresh = new EventEmitter<BeforeRefreshEventArgs>();

  /** Request to refresh the current record from the database */
  @Output() RefreshRequested = new EventEmitter<void>();

  /** Request to toggle favorite status */
  @Output() FavoriteToggled = new EventEmitter<void>();

  /** Emitted BEFORE history view - can be cancelled by setting event.Cancel = true */
  @Output() BeforeHistoryView = new EventEmitter<BeforeHistoryViewEventArgs>();

  /** Request to show record change history */
  @Output() HistoryRequested = new EventEmitter<void>();

  /** Emitted BEFORE list management - can be cancelled by setting event.Cancel = true */
  @Output() BeforeListManagement = new EventEmitter<BeforeListManagementEventArgs>();

  /** Request to show list management */
  @Output() ListManagementRequested = new EventEmitter<void>();

  /** Emitted when the Tags button is clicked */
  @Output() TagsPanelToggled = new EventEmitter<void>();

  /** Emitted when the Links button is clicked */
  @Output() LinksRequest = new EventEmitter<void>();

  /** Emitted when the Comments button is clicked */
  @Output() CommentsRequest = new EventEmitter<void>();

  /** Emitted when the Ask AI button is clicked */
  @Output() AskAIRequested = new EventEmitter<void>();

  /** Emitted when the user pins or unpins a toolbar action in the More menu */
  @Output() ActionPinChanged = new EventEmitter<{ Key: string; Pinned: boolean }>();

  /** Emitted when the Attachments button is clicked */
  @Output() AttachmentsPanelToggled = new EventEmitter<void>();

  /** Request to show dirty field changes */
  @Output() ShowChangesRequested = new EventEmitter<void>();

  /**
   * Emitted when the user picks an item from the form-variant dropdown.
   * Payload is the override ID for a specific variant, or `null` when the
   * user picks the "Default form" row (CodeGen / Angular fallback).
   */
  @Output() VariantPicked = new EventEmitter<string | null>();

  /** Emitted when a custom toolbar button is clicked */
  @Output() CustomButtonClick = new EventEmitter<CustomToolbarButtonClickEventArgs>();

  // Section control outputs
  @Output() FilterChange = new EventEmitter<string>();
  @Output() ExpandAllRequested = new EventEmitter<void>();
  @Output() CollapseAllRequested = new EventEmitter<void>();
  @Output() ShowEmptyFieldsChange = new EventEmitter<boolean>();
  @Output() WidthModeChange = new EventEmitter<FormWidthMode>();
  @Output() ResetSectionOrderRequested = new EventEmitter<void>();
  @Output() ManageSectionsRequested = new EventEmitter<void>();
  @Output() ManageFormRequested = new EventEmitter<void>();
  @Output() HideEmptySectionsChange = new EventEmitter<boolean>();
  @Output() ResetViewRequested = new EventEmitter<void>();

  /** Emitted before the clone slide-in opens. Set `Cancel` to handle cloning yourself. */
  @Output() BeforeClone = new EventEmitter<BeforeCloneEventArgs>();

  /** Emitted after the clone slide-in commits a clone of this record. */
  @Output() CloneCompleted = new EventEmitter<CloneCompletedEvent>();

  // ---- Internal state ----
  ShowDeleteDialog = false;
  ShowDiscardDialog = false;
  private coordinatorConflictCount = 0;

  /** Effective number of unresolved field conflicts (from explicit input or FormRecordRefreshCoordinator) */
  get EffectiveConflictCount(): number {
    return this.ConflictCount > 0 ? this.ConflictCount : this.coordinatorConflictCount;
  }

  /** Computed descendant tree for breadcrumb display */
  DescendantTree: IsaRelatedItem[] = [];
  private _lastRecordForChains: BaseEntity | null = null;
  private _chainsLoading = false;

  // ---- Lifecycle ----

  ngOnInit(): void {
    this.watchAutoHideViewport();
    this.recordRefresh?.Refreshed$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.InvalidateHierarchy();
    });
    if (this.recordRefresh) {
      this.coordinatorConflictCount = this.recordRefresh.ActiveConflicts.size;
      this.recordRefresh.ConflictsChanged$.pipe(takeUntil(this.destroy$)).subscribe(conflicts => {
        this.coordinatorConflictCount = conflicts.size;
        this.cdr.markForCheck();
      });
    }
  }

  ngOnDestroy(): void {
    this.unwatchAutoHideViewport();
    this.stopDocumentListeners();
    this.destroy$.next();
    this.destroy$.complete();
  }

  ngDoCheck(): void {
    // Inputs and record state may have changed since the last pass: resolve the items afresh.
    this._resolvedItems = null;
    this._pinnedItems = null;
    this._userInfoEngine = null;
    if (this._formRef) {
      this.syncFromFormRef();
    }
    this.checkDescendantChains();
    this.checkCloneCapability();
    this.checkPinsChanged();
    this.checkVisibilityChanged();
  }

  /** Redraws when the saved pins changed elsewhere (another open form, another tab). */
  private checkPinsChanged(): void {
    const before = this._pinsRaw;
    this.readPins();
    if (this._pinsRaw !== before) {
      this.cdr.markForCheck();
    }
  }

  /** Redraws when the toolbar visibility setting changed elsewhere. */
  private checkVisibilityChanged(): void {
    const before = this._visibilityRaw;
    this.readVisibilitySetting();
    if (this._visibilityRaw !== before) {
      this.cdr.markForCheck();
    }
  }

  /**
   * Sync toolbar state from the legacy form reference.
   * Only active when [Form] is set (backward-compat mode).
   */
  private syncFromFormRef(): void {
    const ref = this._formRef as Record<string, unknown>;
    const rec = ref['record'] as BaseEntity | undefined;
    let changed = false;

    if (rec && rec !== this.Record) {
      this.Record = rec;
      this.EntityInfo = rec.EntityInfo;
      changed = true;
    }

    if (rec) {
      const dirty = rec.Dirty;
      if (dirty !== this.IsDirty) {
        this.IsDirty = dirty;
        changed = true;
      }
      if (dirty) {
        const dirtyNames = rec.Fields.filter(f => f.Dirty).map(f => f.Name);
        if (dirtyNames.length !== this.DirtyFieldNames.length) {
          this.DirtyFieldNames = dirtyNames;
          changed = true;
        }
      }
    }

    const editMode = !!ref['EditMode'];
    if (editMode !== this.EditMode) { this.EditMode = editMode; changed = true; }

    const canEdit = !!ref['UserCanEdit'];
    if (canEdit !== this.UserCanEdit) { this.UserCanEdit = canEdit; changed = true; }

    const canDelete = !!ref['UserCanDelete'];
    if (canDelete !== this.UserCanDelete) { this.UserCanDelete = canDelete; changed = true; }

    const isFavorite = !!ref['IsFavorite'];
    if (isFavorite !== this.IsFavorite) { this.IsFavorite = isFavorite; changed = true; }

    const favDone = !!ref['FavoriteInitDone'];
    if (favDone !== this.FavoriteInitDone) { this.FavoriteInitDone = favDone; changed = true; }

    if (changed) {
      this.cdr.markForCheck();
    }
  }

  /** Whether entity tracks record changes (for history button) */
  get TracksChanges(): boolean {
    return this.EntityInfo?.TrackRecordChanges === true;
  }

  /** IS-A parent chain for breadcrumb display */
  get ParentChain(): EntityInfo[] {
    if (!this.EntityInfo) return [];
    return this.EntityInfo.ParentChain.slice().reverse();
  }

  /** Whether this entity has parent entities (IS-A child) */
  get HasParentEntities(): boolean {
    return this.ParentChain.length > 0;
  }

  /** Child entity types from metadata (all possible subtypes) */
  get ChildEntities(): EntityInfo[] {
    return this.EntityInfo?.ChildEntities ?? [];
  }

  /** Whether this entity has child entity types (IS-A parent) */
  get HasChildEntities(): boolean {
    return this.ChildEntities.length > 0;
  }

  /**
   * The actual loaded IS-A child chain for the current record.
   * Walks Record.ISAChild → ISAChild.ISAChild → ... collecting each child entity.
   * This differs from ChildEntities (metadata) because it represents the SPECIFIC
   * child type that exists for THIS record, not all possible subtypes.
   *
   * For overlapping subtype parents, this is empty (ISAChild returns null) —
   * use OverlappingChildren instead.
   */
  get ChildChain(): BaseEntity[] {
    if (!this.Record) return [];
    const chain: BaseEntity[] = [];
    const visited = new Set<BaseEntity>([this.Record]);
    let current = this.Record.ISAChild;
    while (current && !visited.has(current)) {
      visited.add(current);
      chain.push(current);
      current = current.ISAChild;
    }
    return chain;
  }

  /** Whether this record has a loaded IS-A child entity */
  get HasLoadedChild(): boolean {
    return this.Record?.ISAChild != null;
  }

  /**
   * For overlapping subtype parents (AllowMultipleSubtypes = true), returns the
   * list of child entity type names that have records for this PK.
   * Populated by InitializeChildEntity() during record load.
   */
  get OverlappingChildren(): { entityName: string }[] {
    return this.Record?.ISAChildren ?? [];
  }

  /** Whether the current record has overlapping child types discovered */
  get HasOverlappingChildren(): boolean {
    return this.OverlappingChildren.length > 0;
  }

  /** Whether this entity is part of any IS-A hierarchy (parent or child side) */
  get IsInHierarchy(): boolean {
    return this.HasParentEntities || this.HasLoadedChild || this.HasOverlappingChildren || this.DescendantTree.length > 0;
  }

  /** Display-friendly names of dirty fields for the edit banner */
  get DirtyFieldDisplayNames(): string[] {
    if (!this.Record?.EntityInfo || this.DirtyFieldNames.length === 0) return [];
    return this.DirtyFieldNames.map(name => {
      const field = this.Record.EntityInfo.Fields.find(f => f.Name === name);
      return field?.DisplayNameOrName ?? name;
    });
  }

  /**
   * Display name for the edit banner.
   *
   * The Name field is readable by the current user in almost every case, but it is an ordinary
   * field and field-level security can deny it. `BaseEntity.Get()` THROWS on a denied field, and
   * this getter runs on every change-detection cycle for the toolbar that sits on top of every
   * form — so an unguarded read here does not hide a title, it takes the whole form down. Fall
   * back to the primary key, which is unrestrictable by construction.
   */
  get RecordDisplayName(): string {
    if (!this.Record) return '';
    const info = this.Record.EntityInfo;
    if (info?.NameField && info.IsFieldReadableByUser(info.NameField.Name, this.ProviderToUse?.CurrentUser)) {
      const name = this.Record.Get(info.NameField.Name);
      if (name) return String(name);
    }
    if (!this.Record.IsSaved) {
      // A new record has no key the user would recognise yet (an unsaved UUID, or nothing).
      return info ? `New ${GenerateSingularName(info.DisplayNameOrName)}` : 'New record';
    }
    return MjFormToolbarComponent.primaryKeyDisplayValue(this.Record.PrimaryKey);
  }

  /**
   * The key values of a record, joined with " · ", without the `Field|` prefixes of
   * `CompositeKey.ToConcatenatedString()`. Matches how Explorer's tab titles print a key.
   */
  private static primaryKeyDisplayValue(key: CompositeKey): string {
    const values = (key.KeyValuePairs ?? [])
      .map(kv => (kv?.Value != null ? String(kv.Value).trim() : ''))
      .filter(v => v.length > 0);
    return values.length > 0 ? values.join(' · ') : key.ToConcatenatedString();
  }

  // ---- Descendant Chain Computation ----

  /**
   * Force a recompute of the IS-A descendant breadcrumb. Needed after
   * in-place record refresh because the Record object identity does not
   * change, so {@link CheckDescendantChains} would otherwise skip.
   */
  public InvalidateHierarchy(): void {
    this._lastRecordForChains = null;
    this.computeDescendantChains();
    this.cdr.markForCheck();
  }

  /**
   * Check if descendant chains need recomputation (called from DoCheck).
   * Only triggers async computation when the record identity changes.
   */
  private checkDescendantChains(): void {
    if (!this.Record) {
      if (this.DescendantTree.length > 0) {
        this.DescendantTree = [];
        this._lastRecordForChains = null;
        this.cdr.markForCheck();
      }
      return;
    }
    if (this.Record !== this._lastRecordForChains && !this._chainsLoading) {
      this.computeDescendantChains();
    }
  }

  /**
   * Asynchronously discover all IS-A descendants and convert to chains
   * for breadcrumb display. Each chain is a root-to-leaf path of entity names.
   */
  private computeDescendantChains(): void {
    this._lastRecordForChains = this.Record;

    if (!this.Record?.EntityInfo?.IsParentType) {
      this.DescendantTree = [];
      return;
    }

    this._chainsLoading = true;

    DiscoverISADescendants(this.Record, this.ProviderToUse).then(descendants => {
      this.DescendantTree = this.withDisplayNames(BuildDescendantTree(descendants));
      this._chainsLoading = false;
      this.cdr.markForCheck();
    }).catch(() => {
      this.DescendantTree = [];
      this._chainsLoading = false;
      this.cdr.markForCheck();
    });
  }

  /** Fills each tree item's `DisplayName` from metadata, recursively. */
  private withDisplayNames(items: IsaRelatedItem[]): IsaRelatedItem[] {
    for (const item of items) {
      item.DisplayName = this.ProviderToUse?.EntityByName(item.EntityName)?.DisplayNameOrName ?? item.EntityName;
      this.withDisplayNames(item.Children);
    }
    return items;
  }

  /**
   * Navigate to a descendant entity record in the IS-A hierarchy.
   */
  OnDescendantBadgeClick(entityName: string, event: MouseEvent): void {
    if (!this.Record) return;
    this.Navigate.emit({
      Kind: 'entity-hierarchy',
      EntityName: entityName,
      PrimaryKey: this.Record.PrimaryKey,
      Direction: 'child'
    });
  }

  // ---- Actions ----

  OnEdit(): void {
    if (this.dispatchToFormRef('StartEditMode')) return;
    this.EditModeChange.emit(true);
  }

  OnSave(): void {
    // Use microtask timing to avoid ExpressionChangedAfterItHasBeenCheckedError
    Promise.resolve().then(() => {
      // Emit Before event - handler can cancel by setting event.Cancel = true
      const beforeEvent = new BeforeSaveEventArgs(true);
      this.BeforeSave.emit(beforeEvent);
      if (beforeEvent.Cancel) return;

      if (this.dispatchToFormRef('SaveRecord', true)) return;
      this.SaveRequested.emit();
    });
  }

  OnCancel(): void {
    // If there are unsaved changes, show confirmation dialog
    if (this.IsDirty) {
      this.ShowDiscardDialog = true;
      this.cdr.markForCheck();
      return;
    }
    // No changes - cancel immediately
    this.emitCancel();
  }

  /** The Discard confirm's message: how many unsaved changes the user is about to lose. */
  get DiscardMessage(): string {
    const n = this.DirtyFieldDisplayNames.length;
    // A record can be dirty with no named field changed (a new record prefilled by its caller);
    // "0 unsaved changes" would contradict the prompt, so say it plainly.
    if (n === 0) return 'You have unsaved changes. Are you sure you want to discard them?';
    return `You have ${n} unsaved change${n === 1 ? '' : 's'}. Are you sure you want to discard ${n === 1 ? 'it' : 'them'}?`;
  }

  OnDiscardConfirm(): void {
    this.ShowDiscardDialog = false;
    this.emitCancel();
    this.cdr.markForCheck();
  }

  OnDiscardCancel(): void {
    this.ShowDiscardDialog = false;
    this.cdr.markForCheck();
  }

  private emitCancel(): void {
    // Emit Before event - handler can cancel by setting event.Cancel = true
    const beforeEvent = new BeforeCancelEventArgs();
    this.BeforeCancel.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    if (this.dispatchToFormRef('CancelEdit')) return;
    this.CancelRequested.emit();
  }

  OnDeleteClick(): void {
    this.ShowDeleteDialog = true;
    this.cdr.markForCheck();
  }

  OnDeleteConfirm(): void {
    this.ShowDeleteDialog = false;

    // Emit Before event - handler can cancel by setting event.Cancel = true
    const beforeEvent = new BeforeDeleteEventArgs();
    this.BeforeDelete.emit(beforeEvent);
    if (beforeEvent.Cancel) {
      this.cdr.markForCheck();
      return;
    }

    if (this.dispatchToFormRef('OnDeleteRequested')) {
      this.cdr.markForCheck();
      return;
    }
    this.DeleteRequested.emit();
    this.cdr.markForCheck();
  }

  OnDeleteCancel(): void {
    this.ShowDeleteDialog = false;
    this.cdr.markForCheck();
  }

  OnRefresh(): void {
    if (this.IsRefreshing || this.IsSaving) return;

    // Emit Before event - handler can cancel by setting event.Cancel = true
    const beforeEvent = new BeforeRefreshEventArgs();
    this.BeforeRefresh.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    if (this.dispatchToFormRef('RefreshRecord')) return;
    this.RefreshRequested.emit();
  }

  OnFavoriteToggle(): void {
    if (this.dispatchToFormRef('OnFavoriteToggled')) return;
    this.FavoriteToggled.emit();
  }

  OnHistory(): void {
    // Emit Before event - handler can cancel by setting event.Cancel = true
    const beforeEvent = new BeforeHistoryViewEventArgs();
    this.BeforeHistoryView.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    if (this.dispatchToFormRef('OnHistoryRequested')) return;
    this.HistoryRequested.emit();
  }

  OnListManagement(): void {
    // Emit Before event - handler can cancel by setting event.Cancel = true
    const beforeEvent = new BeforeListManagementEventArgs();
    this.BeforeListManagement.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    if (this.dispatchToFormRef('OnListManagementRequested')) return;
    this.ListManagementRequested.emit();
  }

  OnTagsPanel(): void {
    if (this.dispatchToFormRef('HandleTagsPanel')) return;
    this.TagsPanelToggled.emit();
  }

  OnLinks(): void {
    if (this.dispatchToFormRef('HandleLinksPanel')) return;
    this.LinksRequest.emit();
  }

  OnComments(): void {
    if (this.dispatchToFormRef('HandleCommentsPanel')) return;
    this.CommentsRequest.emit();
  }

  OnAskAI(): void {
    if (this.dispatchToFormRef('OnAskAIRequested')) return;
    this.AskAIRequested.emit();
  }

  OnAttachmentsPanel(): void {
    if (this.dispatchToFormRef('HandleAttachmentsPanel')) return;
    this.AttachmentsPanelToggled.emit();
  }

  OnCustomButtonClick(button: CustomToolbarButton): void {
    if (button.Disabled) return;

    this.CustomButtonClick.emit({
      ButtonKey: button.Key,
      Button: button
    });
  }

  /**
   * Resolves all standard and custom toolbar items into their active runtime state,
   * evaluated against the current Record and EditMode.
   */
  public get ResolvedToolbarItems(): ResolvedToolbarItem[] {
    // Many template bindings read this per pass (five per More-menu row); resolve once per pass.
    return (this._resolvedItems ??= this.resolveToolbarItems());
  }

  /** The resolved items for the current change-detection pass; cleared in ngDoCheck. */
  private _resolvedItems: ResolvedToolbarItem[] | null = null;

  private resolveToolbarItems(): ResolvedToolbarItem[] {
    const rawItems: FormToolbarItemConfig[] = [];

    // 1. Standard Built-in Items
    rawItems.push(
      {
        Key: 'edit',
        Text: '',
        Description: 'Edit this Record',
        Icon: 'fa-solid fa-pen-to-square',
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 10,
        Visible: this.Config.ShowEditButton && this.UserCanEdit,
        Disabled: false,
      },
      {
        Key: 'delete',
        Text: '',
        Description: 'Delete this Record',
        Icon: 'fa-regular fa-trash-can',
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 20,
        Visible: this.Config.ShowDeleteButton && this.UserCanDelete,
        Disabled: false,
      },
      {
        Key: 'refresh',
        Text: '',
        Description: 'Refresh record from database',
        Icon: 'fa-solid fa-arrows-rotate',
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 25,
        Visible: this.Config.ShowRefreshButton !== false && (this.Record?.IsSaved ?? false),
        Disabled: this.IsSaving || this.IsRefreshing,
        IsLoading: this.IsRefreshing,
      },
      {
        Key: 'clone',
        Text: '',
        Description: `Clone this ${this.EntityInfo?.DisplayNameOrName ?? 'record'} and the records it owns`,
        Icon: 'fa-solid fa-clone',
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 15,
        Visible: this.ShowCloneAction,
        Disabled: false,
        CssClass: this.IsClonePanelOpen ? 'active' : '',
      },
      {
        Key: 'favorite',
        Text: '',
        Description: this.IsFavorite ? 'Remove Favorite' : 'Make Favorite',
        Icon: this.IsFavorite ? 'fa-solid fa-star mj-icon--favorite' : 'fa-regular fa-star',
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 30,
        Visible: this.Config.ShowFavoriteButton && this.FavoriteInitDone,
        Disabled: false,
      },
      {
        Key: 'history',
        Text: '',
        Description: this.VersionCount > 0 ? `${this.VersionCount} version(s) tracked` : 'Record Changes',
        Icon: 'fa-regular fa-clock',
        Badge: this.VersionCount > 0 ? `v${this.VersionCount}` : undefined,
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 40,
        Visible: this.Config.ShowHistoryButton && this.TracksChanges,
        Disabled: false,
      },
      {
        Key: 'list',
        Text: '',
        Description: this.ListCount > 0 ? `Member of ${this.ListCount} list(s)` : 'Add to a list',
        Icon: 'fa-regular fa-bookmark',
        Badge: this.ListCount > 0 ? this.ListCount : undefined,
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 50,
        Visible: this.Config.ShowListButton,
        Disabled: false,
      },
      {
        Key: 'tags',
        Text: '',
        Description: this.TagCount > 0 ? `${this.TagCount} tag(s)` : 'View tags',
        Icon: 'fa-solid fa-tags',
        Badge: this.TagCount > 0 ? this.TagCount : undefined,
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 60,
        Visible: this.Config.ShowTagsButton,
        Disabled: false,
      },
      {
        Key: 'comments',
        Text: '',
        Description: this.CommentCount > 0 ? `${this.CommentCount} open comment${this.CommentCount === 1 ? '' : 's'}` : 'Comments',
        Icon: 'fa-regular fa-comment-dots',
        Badge: this.CommentCount > 0 ? this.CommentCount : undefined,
        Variant: 'default',
        Mode: 'both',
        Placement: 'actions',
        Order: 62,
        Visible: this.Config.ShowCommentsButton !== false && (this.Record?.IsSaved ?? false) && (this.EntityInfo?.AllowRecordComments !== false),
        Disabled: false,
        CssClass: this.CommentsOpen ? 'mj-forms-toolbar__btn--active active' : '',
      },
      {
        Key: 'links',
        Text: '',
        Description: this.LinkCount > 0 ? `${this.LinkCount} linked record${this.LinkCount === 1 ? '' : 's'}` : 'Links',
        Icon: 'fa-solid fa-link',
        Badge: this.LinkCount > 0 ? this.LinkCount : undefined,
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 65,
        Visible: this.Config.ShowLinksButton !== false && (this.Record?.IsSaved ?? false),
        Disabled: false,
        CssClass: this.LinksOpen ? 'mj-forms-toolbar__btn--active active' : '',
      },
      {
        Key: 'attachments',
        Text: '',
        Description: this.AttachmentCount > 0 ? `${this.AttachmentCount} attachment${this.AttachmentCount === 1 ? '' : 's'}` : 'Attachments',
        Icon: 'fa-solid fa-paperclip',
        Badge: this.AttachmentCount > 0 ? this.AttachmentCount : undefined,
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 70,
        Visible: this.Config.ShowAttachmentsButton && this.AttachmentsAvailable,
        Disabled: false,
        CssClass: this.IsAttachmentsPanelOpen ? 'active' : '',
      },
      {
        Key: 'ask-ai',
        Text: '',
        Description: 'Ask AI about this record',
        Icon: 'fa-solid fa-wand-magic-sparkles',
        Variant: 'default',
        Mode: 'read',
        Placement: 'actions',
        Order: 75,
        Visible: this.Config.ShowAskAIButton !== false && (this.Record?.IsSaved ?? false),
        Disabled: false,
      }
    );

    // 2. Legacy Custom Buttons from Config.CustomButtons (if not already registered dynamically)
    if (this.Config.CustomButtons && this.Config.CustomButtons.length > 0) {
      for (const cb of this.Config.CustomButtons) {
        if (!this.RegisteredItems.some(r => r.Key === cb.Key)) {
          rawItems.push({
            Key: cb.Key,
            Text: cb.Name || '',
            Description: cb.Description || '',
            Icon: cb.Icon || '',
            Variant: 'default',
            Mode: 'read',
            Placement: 'actions',
            Order: 100,
            Visible: cb.Visible !== false,
            Disabled: cb.Disabled || false,
            CssClass: cb.CssClass || '',
          });
        }
      }
    }

    // 3. Dynamically Registered Items (from BaseFormComponent / BaseFormPanel)
    if (this.RegisteredItems && this.RegisteredItems.length > 0) {
      for (const item of this.RegisteredItems) {
        const existingIdx = rawItems.findIndex(r => r.Key === item.Key);
        if (existingIdx >= 0) {
          rawItems[existingIdx] = { ...rawItems[existingIdx], ...item };
        } else {
          rawItems.push({ ...item });
        }
      }
    }

    // 4. Resolve states, evaluate predicates, apply overrides
    const resolved: ResolvedToolbarItem[] = [];
    const standardKeys: Set<string> = new Set(['edit', 'delete', 'refresh', 'clone', 'favorite', 'history', 'list', 'tags', 'comments', 'links', 'attachments', 'ask-ai']);

    for (const item of rawItems) {
      const overrides = this.ItemOverrides?.get(item.Key);
      const merged: FormToolbarItemConfig = overrides ? { ...item, ...overrides } : item;

      // Mode check
      const mode = merged.Mode ?? 'read';
      if (mode === 'read' && this.EditMode) continue;
      if (mode === 'edit' && !this.EditMode) continue;

      // Visibility evaluation
      let visible = true;
      if (typeof merged.Visible === 'function') {
        try {
          visible = merged.Visible(this.Record, this.EditMode);
        } catch {
          visible = false;
        }
      } else if (typeof merged.Visible === 'boolean') {
        visible = merged.Visible;
      }
      if (!visible) continue;

      // Disabled evaluation
      let disabled = false;
      let disabledReason: string | undefined;
      if (typeof merged.Disabled === 'function') {
        try {
          const res = merged.Disabled(this.Record, this.EditMode);
          if (typeof res === 'string') {
            disabled = true;
            disabledReason = res;
          } else {
            disabled = !!res;
          }
        } catch {
          disabled = true;
        }
      } else if (typeof merged.Disabled === 'string') {
        disabled = true;
        disabledReason = merged.Disabled;
      } else if (typeof merged.Disabled === 'boolean') {
        disabled = merged.Disabled;
      }

      // Loading evaluation
      let isLoading = false;
      if (typeof merged.IsLoading === 'function') {
        try {
          isLoading = merged.IsLoading(this.Record, this.EditMode);
        } catch {
          isLoading = false;
        }
      } else if (typeof merged.IsLoading === 'boolean') {
        isLoading = merged.IsLoading;
      }

      // Badge evaluation
      let badge: string | number | undefined;
      if (typeof merged.Badge === 'function') {
        try {
          const b = merged.Badge(this.Record);
          badge = b != null ? b : undefined;
        } catch {
          badge = undefined;
        }
      } else if (merged.Badge != null) {
        badge = merged.Badge;
      }

      const description = disabled && disabledReason ? disabledReason : (merged.Description ?? '');
      const isStandard = standardKeys.has(merged.Key);

      resolved.push({
        Key: merged.Key,
        Text: merged.Text ?? '',
        Description: description,
        Icon: merged.Icon ?? '',
        Variant: merged.Variant ?? 'default',
        Mode: mode,
        Placement: merged.Placement ?? 'actions',
        Order: merged.Order ?? 100,
        Visible: true,
        Disabled: disabled,
        DisabledReason: disabledReason,
        Badge: badge,
        IsLoading: isLoading,
        CssClass: merged.CssClass ?? '',
        IsStandard: isStandard,
        MenuLabel: merged.MenuLabel || merged.Text || (isStandard ? STANDARD_MENU_LABELS[merged.Key] : '') || merged.Description || merged.Key,
        Pinnable: merged.Pinnable ?? (isStandard && merged.Key !== 'edit'),
        Config: merged,
      });
    }

    return resolved.sort((a, b) => a.Order - b.Order);
  }

  public get ResolvedActionItems(): ResolvedToolbarItem[] {
    return this.ResolvedToolbarItems.filter(item => item.Placement === 'actions');
  }

  public get ResolvedEditBeforeSaveItems(): ResolvedToolbarItem[] {
    return this.ResolvedActionItems.filter(item => (item.Order ?? 100) < 50);
  }

  public get ResolvedEditAfterSaveItems(): ResolvedToolbarItem[] {
    return this.ResolvedActionItems.filter(item => (item.Order ?? 100) >= 50);
  }

  /**
   * Items drawn on the right, beside the View menu.
   *
   * `overflow` is folded in: the placement is part of the public type but the More menu
   * lists only `actions` items, so without this an item registered for `overflow` would
   * render nowhere and the caller would have no way to tell.
   */
  public get ResolvedRightItems(): ResolvedToolbarItem[] {
    return this.ResolvedToolbarItems.filter(
      item => item.Placement === 'right' || item.Placement === 'overflow',
    );
  }

  // ── Pinned actions and the More menu ────────────────────────────

  /** Whether the More menu is open. */
  public MoreMenuOpen = false;

  /** Whether the View menu (section and layout controls) is open. */
  public ViewMenuOpen = false;

  /** Last raw pins setting read from UserInfoEngine, and its parse, so each change detection pass doesn't re-parse. */
  private _pinsRaw: string | undefined;
  private _pinsParsed: string[] | null = null;
  /** Pins set in this session when no user settings are available (tests, anonymous hosts). */
  private _localPins: string[] | null = null;

  /** The maximum number of pinned buttons, the same for every user. */
  public get MaxPinnedActions(): number {
    return Math.max(0, this.Config.MaxPinnedActions ?? 3);
  }

  /**
   * Keys the user pinned, in their order, or the configured defaults until they choose. Read from
   * UserInfoEngine on every pass (pending debounced writes included), so every open form agrees.
   * May include actions this form doesn't offer; those neither render nor use a slot here.
   */
  public get PinnedKeys(): string[] {
    return this.readPins() ?? this._localPins ?? this.Config.DefaultPinnedActions ?? [...DEFAULT_PINNED_TOOLBAR_ACTIONS];
  }

  /** Read-mode actions that always render as buttons: Edit and custom items that are not pinnable. */
  public get InlineActionItems(): ResolvedToolbarItem[] {
    return this.ResolvedActionItems.filter(item => !item.Pinnable);
  }

  /** The resolved 'edit' action item when visible in read mode (used by the collapsed trigger pill). */
  public get EditActionItem(): ResolvedToolbarItem | undefined {
    return this.ResolvedActionItems.find(item => item.Key === 'edit');
  }

  // ── Toolbar Auto-Hide & Visibility Pinning ──────────────────────

  /** Whether the user expanded the full toolbar for the current viewing session in Read Mode. */
  public ToolbarSessionExpanded = false;

  private _visibilityRaw: string | undefined;
  private _visibilityParsed: FormToolbarVisibilitySetting | null = null;
  private _localVisibility: FormToolbarVisibilitySetting | null = null;
  private _visibilityRawAtWrite: string | undefined;

  /** Name of the current entity from EntityInfo input or Record.EntityInfo. */
  public get CurrentEntityName(): string | null {
    return this.EntityInfo?.Name ?? this.Record?.EntityInfo?.Name ?? null;
  }

  /** Display name of the current entity for UI labels. */
  public get CurrentEntityDisplayName(): string {
    return this.EntityInfo?.DisplayNameOrName ?? this.Record?.EntityInfo?.DisplayNameOrName ?? 'this entity';
  }

  /** Current resolved toolbar visibility setting. */
  public get ToolbarVisibilitySetting(): FormToolbarVisibilitySetting {
    return this.readVisibilitySetting() ?? { Version: 1, GlobalPinned: false };
  }

  /** True when the user has pinned the toolbar globally across all forms. */
  public get IsGlobalToolbarPinned(): boolean {
    return this.ToolbarVisibilitySetting.GlobalPinned === true;
  }

  /**
   * Per-entity toolbar pin override for the current entity:
   * - `true`: pinned open on this entity
   * - `false`: explicitly unpinned/collapsed on this entity (overrides GlobalPinned)
   * - `undefined`: no entity override (inherits GlobalPinned)
   */
  public get EntityToolbarPinState(): boolean | undefined {
    const entityName = this.CurrentEntityName;
    if (!entityName) return undefined;
    const state = this.ToolbarVisibilitySetting.EntityPinned?.[entityName];
    return typeof state === 'boolean' ? state : undefined;
  }

  /**
   * Whether the toolbar is pinned open for the current form:
   * 1. Look up `EntityPinned?.[entityName]`. If boolean (`true` or `false`), return it.
   * 2. Otherwise return `GlobalPinned ?? false`.
   */
  public get IsToolbarPinnedOpen(): boolean {
    const entityState = this.EntityToolbarPinState;
    if (typeof entityState === 'boolean') {
      return entityState;
    }
    return this.IsGlobalToolbarPinned;
  }

  private stopWatchingPhoneViewport: (() => void) | null = null;

  /**
   * True at phone width, where pixels matter enough to hide the toolbar by default. Desktop
   * always shows the full toolbar; the pin and hide controls exist only here.
   */
  public get IsAutoHideViewport(): boolean {
    return IsPhoneViewport();
  }

  private watchAutoHideViewport(): void {
    this.stopWatchingPhoneViewport = WatchPhoneViewport(() => this.cdr.markForCheck());
  }

  private unwatchAutoHideViewport(): void {
    this.stopWatchingPhoneViewport?.();
    this.stopWatchingPhoneViewport = null;
  }

  /**
   * Whether the full toolbar renders (`true`) vs. the compact Read-Mode trigger pill (`false`).
   * Only a phone-width viewport ever collapses. An IS-A hierarchy does not force the toolbar
   * open: its breadcrumb is its own row below the toolbar block, so it renders either way.
   */
  public get IsToolbarExpanded(): boolean {
    if (!this.IsAutoHideViewport) return true;
    if (this.EditMode) return true;
    if (this.SearchFilter.trim().length > 0) return true;
    if (this.IsToolbarPinnedOpen) return true;
    if (this.ToolbarSessionExpanded) return true;
    return false;
  }

  /**
   * Expands the full toolbar in Read Mode for the current viewing session. Focus moves to the
   * "Hide toolbar" chevron once the swap has rendered.
   */
  public ExpandToolbarForSession(): void {
    this.ToolbarSessionExpanded = true;
    this.cdr.markForCheck();
    this.focusAfterRender('.mj-forms-toolbar-collapse-btn');
  }

  /**
   * Collapses the full toolbar back to the compact Read-Mode trigger pill.
   * If the toolbar was pinned open, unpins it for this entity only so it collapses immediately:
   * an entity pin is cleared (or overridden to `false` when the global pin would still show it),
   * and a global pin gets an entity override of `false`. The global pin itself is never touched
   * here; only "Unpin toolbar on all forms" changes it. Focus moves to the "…" expand button
   * once the swap has rendered, so a keyboard user is not dropped on `<body>`.
   */
  public CollapseToolbarForSession(): void {
    this.ToolbarSessionExpanded = false;
    this.CloseMenus();
    if (this.IsToolbarPinnedOpen) {
      this.unpinToolbarForEntity();
    }
    this.cdr.markForCheck();
    this.focusAfterRender('.mj-forms-collapsed-btn--expand');
  }

  /** Writes the per-entity override that makes `IsToolbarPinnedOpen` false for the current entity. */
  private unpinToolbarForEntity(): void {
    const entityName = this.CurrentEntityName;
    if (!entityName) return;
    const current = this.ToolbarVisibilitySetting;
    const nextEntityPinned = { ...(current.EntityPinned ?? {}) };
    if (current.GlobalPinned) {
      nextEntityPinned[entityName] = false;
    } else {
      delete nextEntityPinned[entityName];
    }
    this.writeVisibilitySetting({
      Version: 1,
      GlobalPinned: current.GlobalPinned,
      EntityPinned: nextEntityPinned,
    });
  }

  /**
   * Focuses the first element matching `selector` inside this component after the next render.
   * The expand/collapse controls replace each other in an `@if` swap, so the activated button is
   * gone by the time the view updates; this hands focus to its counterpart. A no-op when nothing
   * matches (the toolbar stayed expanded because of a search filter, say).
   */
  private focusAfterRender(selector: string): void {
    setTimeout(() => {
      const root: HTMLElement = this.host.nativeElement;
      root.querySelector<HTMLElement>(selector)?.focus();
    }, 0);
  }

  /** Toggles pinning the toolbar open globally across all forms. */
  public ToggleGlobalToolbarPin(): void {
    const current = this.ToolbarVisibilitySetting;
    const nextGlobal = !current.GlobalPinned;
    this.writeVisibilitySetting({
      Version: 1,
      GlobalPinned: nextGlobal,
      EntityPinned: current.EntityPinned,
    });
    this.ToolbarSessionExpanded = nextGlobal;
    this.cdr.markForCheck();
  }

  /** Toggles pinning the toolbar open specifically for the current entity (overrides GlobalPinned). */
  public ToggleEntityToolbarPin(): void {
    const entityName = this.CurrentEntityName;
    if (!entityName) return;
    const current = this.ToolbarVisibilitySetting;
    const nextEntityPinned = { ...(current.EntityPinned ?? {}) };
    const nextState = !this.IsToolbarPinnedOpen;
    nextEntityPinned[entityName] = nextState;
    this.writeVisibilitySetting({
      Version: 1,
      GlobalPinned: current.GlobalPinned,
      EntityPinned: nextEntityPinned,
    });
    this.ToolbarSessionExpanded = nextState;
    this.cdr.markForCheck();
  }

  /** Pinned actions this form offers, in pin order, up to MaxPinnedActions. Computed once per pass. */
  public get PinnedActionItems(): ResolvedToolbarItem[] {
    return (this._pinnedItems ??= this.resolvePinnedItems()).Items;
  }

  /**
   * The pinned items for the current change-detection pass (cleared in ngDoCheck): those shown as
   * buttons, and every pinned key this form offers, including ones past the cap.
   */
  private _pinnedItems: { Items: ResolvedToolbarItem[]; Shown: Set<string>; Pinned: Set<string> } | null = null;

  private resolvePinnedItems(): { Items: ResolvedToolbarItem[]; Shown: Set<string>; Pinned: Set<string> } {
    const byKey = new Map(this.MoreMenuItems.map(i => [i.Key, i]));
    const offered = this.PinnedKeys
      .map(k => byKey.get(k))
      .filter((i): i is ResolvedToolbarItem => !!i);
    const items = offered.slice(0, this.MaxPinnedActions);
    return { Items: items, Shown: new Set(items.map(i => i.Key)), Pinned: new Set(offered.map(i => i.Key)) };
  }

  /** Pinnable actions listed in the More menu, Delete excluded (it has its own row). */
  public get MoreMenuItems(): ResolvedToolbarItem[] {
    return this.ResolvedActionItems.filter(i => i.Pinnable && i.Key !== 'delete');
  }

  /** The Delete action, shown last in the More menu, unless a host made it an inline button. */
  public get DeleteMenuItem(): ResolvedToolbarItem | undefined {
    return this.ResolvedActionItems.find(i => i.Key === 'delete' && i.Pinnable);
  }

  public get ShowMoreMenu(): boolean {
    return this.MoreMenuItems.length > 0 || !!this.FormModeSwitch || !!this.DeleteMenuItem;
  }

  /** Whether the action is pinned for this user and offered on this form (shown as a button, or waiting past the cap). */
  public IsPinned(key: string): boolean {
    return (this._pinnedItems ??= this.resolvePinnedItems()).Pinned.has(key);
  }

  /**
   * Pinned (in the user's list) but not shown on this form, because the pins before it filled every
   * slot. Pins count per form, so one saved on a form without some of the others can land here.
   */
  public IsPinnedOverCap(key: string): boolean {
    const pinned = (this._pinnedItems ??= this.resolvePinnedItems());
    return pinned.Pinned.has(key) && !pinned.Shown.has(key);
  }

  /** Whether another action can be pinned here; counts only the pinned buttons this form shows. */
  public get CanPinMore(): boolean {
    return this.PinnedActionItems.length < this.MaxPinnedActions;
  }

  /**
   * Pins or unpins an action for this user and saves the choice. Pins for actions this form
   * doesn't offer are kept, so they come back on forms that do.
   */
  public TogglePin(key: string): void {
    const pins = [...this.PinnedKeys];
    let nowPinned = false;
    if (pins.includes(key)) {
      pins.splice(pins.indexOf(key), 1);
      nowPinned = false;
    } else if (this.CanPinMore) {
      pins.push(key);
      nowPinned = true;
    } else {
      return; // at the cap: the button stays focusable (aria-disabled) so its hint can be read
    }
    this.writePins(pins);
    this._pinnedItems = null;
    this.ActionPinChanged.emit({ Key: key, Pinned: nowPinned });
    this.cdr.markForCheck();
  }

  private static nextMenuId = 0;
  /** Prefix for the More and View panels' ids, unique per toolbar, for the triggers' aria-controls. */
  public readonly MenuIdPrefix = `mj-forms-toolbar-${++MjFormToolbarComponent.nextMenuId}`;

  public ToggleMoreMenu(): void {
    this.MoreMenuOpen = !this.MoreMenuOpen;
    this.ViewMenuOpen = false;
    this.syncDocumentListeners();
    this.cdr.markForCheck();
    if (this.MoreMenuOpen) this.focusFirstIn(`#${this.MenuIdPrefix}-more`);
  }

  /** The phone sheet closed itself (scrim, grab handle, Escape inside it): drop the matching menu state. */
  public OnMenuSheetVisibleChange(menu: 'more' | 'view', visible: boolean): void {
    if (visible) return;
    if (menu === 'more') this.MoreMenuOpen = false;
    else this.ViewMenuOpen = false;
    this.syncDocumentListeners();
    this.cdr.markForCheck();
  }

  public ToggleViewMenu(): void {
    this.ViewMenuOpen = !this.ViewMenuOpen;
    this.MoreMenuOpen = false;
    this.syncDocumentListeners();
    this.cdr.markForCheck();
    // The section search if there is one, otherwise the first control.
    if (this.ViewMenuOpen) this.focusFirstIn(`#${this.MenuIdPrefix}-view`);
  }

  /** Puts focus back on a panel's trigger, for when the control that had focus goes away with the panel. */
  private focusTrigger(menu: 'more' | 'view'): void {
    (this.host.nativeElement.querySelector(`[data-menu-trigger="${menu}"]`) as HTMLElement | null)?.focus();
  }

  /** Moves focus into a just-opened panel, once it has rendered, so keyboard users land in it. */
  private focusFirstIn(panelSelector: string): void {
    // A macrotask, not a microtask: the panel's @if block renders in the change detection that
    // runs after this handler, and a microtask would still find it missing.
    setTimeout(() => {
      const panel = this.host.nativeElement.querySelector(panelSelector) as HTMLElement | null;
      const first = panel?.querySelector('input, button:not([disabled])') as HTMLElement | null;
      first?.focus();
    });
  }

  /**
   * Runs a More-menu item and closes the menu. Focus goes back to the More button first, so a
   * keyboard user isn't left on <body>; an item that opens its own drawer or dialog then takes it.
   */
  public OnMenuItemClick(item: ResolvedToolbarItem, event: MouseEvent): void {
    this.MoreMenuOpen = false;
    this.syncDocumentListeners();
    this.focusTrigger('more');
    void this.OnToolbarItemClick(item, event);
  }

  public CloseMenus(): void {
    if (this.MoreMenuOpen || this.ViewMenuOpen || this.VariantMenuOpen) {
      this.MoreMenuOpen = false;
      this.ViewMenuOpen = false;
      this.VariantMenuOpen = false;
      this.cdr.markForCheck();
    }
    this.syncDocumentListeners();
  }

  /** Document listeners run only while a panel is open, so a click elsewhere in the app costs closed toolbars nothing. */
  private _unlistenDocument: Array<() => void> = [];

  private syncDocumentListeners(): void {
    const open = this.MoreMenuOpen || this.ViewMenuOpen || this.VariantMenuOpen;
    if (open && this._unlistenDocument.length === 0) {
      this._unlistenDocument = [
        this.renderer.listen('document', 'click', (e: MouseEvent) => this.OnDocumentClick(e)),
        this.renderer.listen('document', 'keydown.escape', (e: KeyboardEvent) => this.OnEscape(e)),
      ];
    } else if (!open) {
      this.stopDocumentListeners();
    }
  }

  private stopDocumentListeners(): void {
    this._unlistenDocument.forEach(unlisten => unlisten());
    this._unlistenDocument = [];
  }

  /** True when any section or layout control inside View is active, so "Reset view to defaults" has something to reset. */
  public get ShowResetViewAction(): boolean {
    return !!this.Config.ShowSectionControls && (
      !!this.Config.ShowSectionFilter ||
      this.ShowExpandCollapseAll ||
      !!this.Config.ShowSectionManager ||
      this.HasCustomSectionOrder ||
      this.HideableEmptyCount > 0 ||
      !!this.Config.ShowWidthToggle
    );
  }

  /**
   * Whether the "Advanced..." ("Manage this form") option should render at the bottom
   * of the View menu. Fails closed unless the host enables it AND the current user
   * holds the `Forms: Manage Form` authorization.
   */
  public get CanManageForm(): boolean {
    return this.ShowManageForm && UserCanManageForm(this.ProviderToUse);
  }

  /** Whether any section, layout, variant, or mobile-toolbar item renders above the Advanced... entry. */
  public get HasViewMenuItemsBeforeAdvanced(): boolean {
    return this.ShowResetViewAction || this.ShowVariantPickerButton || this.IsAutoHideViewport;
  }

  /** Whether the View menu has anything to show. */
  public get ShowViewMenu(): boolean {
    return this.ShowResetViewAction || this.ShowVariantPickerButton || this.CanManageForm;
  }

  /** Switch between the entity's custom view and its CodeGen standard form from the More menu. */
  public OnFormModeSwitchClick(): void {
    if (!this.FormModeSwitch) return;
    const next = this.FormModeSwitch.Mode === 'standard' ? 'default' : 'standard';
    if (this.FormModeSwitch.Switch(next)) {
      this.OnMenuSheetVisibleChange('more', false);
    }
  }

  OnDocumentClick(event: MouseEvent): void {
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.CloseMenus();
    }
  }

  OnEscape(event?: Event): void {
    // Escape in a section search that has text clears the text first; the next Escape closes the panel.
    const target = event?.target as HTMLInputElement | null;
    if (target?.classList?.contains('mj-section-search') && target.value) {
      this.OnClearFilter();
      return;
    }
    // Closing a panel that holds focus returns focus to the button that opened it.
    const open = this.MoreMenuOpen ? 'more' : this.ViewMenuOpen ? 'view' : null;
    const focusInside = open !== null && this.host.nativeElement.contains(document.activeElement);
    this.CloseMenus();
    if (open && focusInside) {
      this.focusTrigger(open);
    }
  }

  /**
   * The engine for this component's provider (a multi-provider host has one per connection), else
   * the global one. Resolved once per change-detection pass (cleared in ngDoCheck).
   */
  private get userInfoEngine(): UserInfoEngine {
    return (this._userInfoEngine ??= this.resolveUserInfoEngine());
  }

  private _userInfoEngine: UserInfoEngine | null = null;

  private resolveUserInfoEngine(): UserInfoEngine {
    const provider = this.ProviderToUse;
    const engine = provider
      ? UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine
      : UserInfoEngine.Instance;
    // A host that never ran startup (lazy startup, a bare form) can hand back a fresh, unloaded
    // engine with no settings: pins would never load. Use the loaded global one then.
    return engine.Loaded ? engine : UserInfoEngine.Instance;
  }

  private readPins(): string[] | null {
    let raw: string | undefined;
    try {
      raw = this.userInfoEngine.GetSetting(TOOLBAR_PINS_SETTING_KEY);
    } catch {
      return null;
    }
    if (raw !== this._pinsRaw) {
      this._pinsRaw = raw;
      this._pinsParsed = null;
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { Pinned?: unknown };
          this._pinsParsed = Array.isArray(parsed.Pinned) ? parsed.Pinned.filter((k): k is string => typeof k === 'string') : null;
        } catch {
          this._pinsParsed = null;
        }
      }
    }
    return this._pinsParsed;
  }

  private writePins(pins: string[]): void {
    this._localPins = pins;
    try {
      this.userInfoEngine.SetSettingDebounced(TOOLBAR_PINS_SETTING_KEY, JSON.stringify({ Version: 1, Pinned: pins }));
    } catch {
      // No user context (tests, anonymous hosts): the pins still apply for this session.
    }
  }

  private safeGetRawVisibility(): string | undefined {
    try {
      return this.userInfoEngine.GetSetting(TOOLBAR_VISIBILITY_SETTING_KEY);
    } catch {
      return undefined;
    }
  }

  private readVisibilitySetting(): FormToolbarVisibilitySetting | null {
    const raw = this.safeGetRawVisibility();
    if (this._localVisibility !== null) {
      if (raw === this._visibilityRawAtWrite) {
        return this._localVisibility;
      }
      this._localVisibility = null;
      this._visibilityRawAtWrite = undefined;
    }
    if (raw !== this._visibilityRaw) {
      this._visibilityRaw = raw;
      this._visibilityParsed = null;
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as Partial<FormToolbarVisibilitySetting>;
          const entityPinned: Record<string, boolean> = {};
          if (parsed.EntityPinned && typeof parsed.EntityPinned === 'object') {
            for (const [k, v] of Object.entries(parsed.EntityPinned)) {
              if (typeof v === 'boolean') {
                entityPinned[k] = v;
              }
            }
          }
          this._visibilityParsed = {
            Version: 1,
            GlobalPinned: parsed.GlobalPinned === true,
            ...(Object.keys(entityPinned).length > 0 ? { EntityPinned: entityPinned } : {}),
          };
        } catch {
          this._visibilityParsed = null;
        }
      }
    }
    return this._visibilityParsed;
  }

  private writeVisibilitySetting(setting: FormToolbarVisibilitySetting): void {
    const normalized: FormToolbarVisibilitySetting = {
      Version: 1,
      GlobalPinned: setting.GlobalPinned === true,
      ...(setting.EntityPinned && Object.keys(setting.EntityPinned).length > 0
        ? { EntityPinned: { ...setting.EntityPinned } }
        : {}),
    };
    this._localVisibility = normalized;
    this._visibilityRawAtWrite = this.safeGetRawVisibility();
    try {
      this.userInfoEngine.SetSettingDebounced(TOOLBAR_VISIBILITY_SETTING_KEY, JSON.stringify(normalized));
    } catch {
      // No user context (tests, anonymous hosts): setting still applies for this session.
    }
  }

  public async OnToolbarItemClick(item: ResolvedToolbarItem, event: MouseEvent): Promise<void> {
    if (item.Disabled || item.IsLoading) {
      return;
    }

    const clickArgs: FormToolbarItemClickEventArgs = {
      ItemKey: item.Key,
      Item: item.Config,
      Record: this.Record,
      EditMode: this.EditMode,
      FormComponent: this.FormComponent,
      Cancel: false
    };

    if (item.IsStandard) {
      switch (item.Key) {
        case 'edit':
          this.OnEdit();
          break;
        case 'delete':
          this.OnDeleteClick();
          break;
        case 'refresh':
          this.OnRefresh();
          break;
        case 'favorite':
          this.OnFavoriteToggle();
          break;
        case 'history':
          this.OnHistory();
          break;
        case 'list':
          this.OnListManagement();
          break;
        case 'tags':
          this.OnTagsPanel();
          break;
        case 'comments':
          if (!item.Config.OnClick) {
            this.OnComments();
          }
          break;
        case 'links':
          if (!item.Config.OnClick) {
            this.OnLinks();
          }
          break;
        case 'attachments':
          this.OnAttachmentsPanel();
          break;
        case 'ask-ai':
          this.OnAskAI();
          break;
        case 'clone':
          this.OnClone();
          break;
      }
    }

    this.ToolbarItemClick.emit(clickArgs);
    this.CustomButtonClick.emit({
      ButtonKey: item.Key,
      Button: {
        Key: item.Key,
        Name: item.Text,
        Description: item.Description,
        Icon: item.Icon,
        Visible: item.Visible,
        Disabled: item.Disabled,
        CssClass: item.CssClass
      }
    });

    if (!clickArgs.Cancel && item.Config.OnClick) {
      try {
        await item.Config.OnClick(clickArgs);
      } catch (err) {
        console.error(`[FormToolbar] Error executing OnClick for toolbar item '${item.Key}':`, err);
      }
    }
  }

  // ── Record cloning ──────────────────────────────────────────────

  /** Whether the clone slide-in is open. */
  public IsClonePanelOpen = false;

  /** Whether the server said this user may clone records of the current entity. */
  public CanCloneEntity = false;

  /** The entity name the last clone capability check ran for. */
  private _cloneCheckedEntity: string | null = null;
  private _cloneRecordKey: string | null = null;

  /** True when the Clone action should render for the current record. */
  public get ShowCloneAction(): boolean {
    return !!this.Config.ShowCloneButton && this.CanCloneEntity && !!this.Record?.IsSaved;
  }

  /** Opens the clone slide-in, unless a `BeforeClone` handler cancels. */
  OnClone(): void {
    const beforeEvent = new BeforeCloneEventArgs();
    this.BeforeClone.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    this.IsClonePanelOpen = true;
    this.cdr.markForCheck();
  }

  OnClonePanelVisibleChange(visible: boolean): void {
    this.IsClonePanelOpen = visible;
    this.cdr.markForCheck();
  }

  OnCloneCompleted(event: CloneCompletedEvent): void {
    this.CloneCompleted.emit(event);
  }

  /** Turns the clone widget's navigation request into the toolbar's own `Navigate` event. */
  OnCloneNavigate(event: CloneNavigationEvent): void {
    const entityInfo = this.ProviderToUse?.EntityByName(event.EntityName);
    this.Navigate.emit({
      Kind: 'record',
      EntityName: event.EntityName,
      PrimaryKey: CompositeKey.FromURLSegment(entityInfo, event.RecordKey),
      OpenInNewTab: true,
    });
  }

  /**
   * Asks `RecordClone.Describe` (cached per entity per session) once per entity whether the
   * user may clone it. Entities whose `Configuration.Clone.Enabled` is not true are skipped
   * without a server call.
   */
  private checkCloneCapability(): void {
    // A panel opened for one record must not stay open over the next one the form loads.
    const recordKey = this.Record?.PrimaryKey?.ToConcatenatedString() ?? null;
    if (recordKey !== this._cloneRecordKey) {
      this._cloneRecordKey = recordKey;
      this.IsClonePanelOpen = false;
    }

    const entityName = this.Config.ShowCloneButton ? this.Record?.EntityInfo?.Name ?? null : null;
    if (entityName === this._cloneCheckedEntity) return;
    this._cloneCheckedEntity = entityName;
    this.CanCloneEntity = false;
    this.IsClonePanelOpen = false; // a panel opened for the previous entity must not reopen itself for this one

    if (!entityName || this.Record?.EntityInfo?.CloneConfig?.Enabled !== true) return;

    this.cloneService
      .DescribeRecord({ EntityName: entityName }, this.ProviderToUse)
      .then((describe) => {
        if (this._cloneCheckedEntity !== entityName) return;
        this.CanCloneEntity = describe.CanClone;
        this.cdr.markForCheck();
      })
      .catch((err: unknown) => {
        // A failed capability check hides the action; the server re-checks on every clone.
        LogError(`Clone capability check failed for ${entityName}: ${err instanceof Error ? err.message : String(err)}`);
      });
  }

  OnShowChanges(): void {
    if (this.dispatchToFormRef('ShowChanges')) return;
    this.ShowChangesRequested.emit();
  }

  // ── Form-variant picker ─────────────────────────────────────────

  /** Whether the variant-picker dropdown is currently open. */
  public VariantMenuOpen = false;

  /**
   * True iff the toolbar should render the variant-picker button.
   *
   * Note the threshold is `>= 1`, NOT `> 1`. The picker menu always
   * includes the "Default form" row (CodeGen / Angular fallback) — that
   * row isn't in {@link Variants}; it's rendered unconditionally as the
   * first row inside the menu. So any single variant still yields a real
   * choice (Default vs that variant) and the picker should appear. The
   * inline-strip implementation that this replaces used `> 1` and
   * therefore hid the picker for entities with exactly one override,
   * which made that override unreachable from the UI.
   */
  public get ShowVariantPickerButton(): boolean {
    return !!this.Config.ShowFormVariantPicker && (this.Variants?.length ?? 0) >= 1;
  }

  /** Label for the currently-active variant, or "Default form" when none. */
  public get CurrentVariantLabel(): string {
    const v = this.Variants?.find(x => UUIDsEqual(x.ID, this.CurrentVariantID));
    return v?.Label ?? 'Default form';
  }

  /** Compact subtitle for a variant menu row: "Scope · Status". */
  public VariantSubtitle(v: { Scope: string; Status: string }): string {
    return `${v.Scope} · ${v.Status}`;
  }

  /** @deprecated The variant list lives in the View panel; nothing opens a separate variant menu. */
  public ToggleVariantMenu(): void {
    this.VariantMenuOpen = !this.VariantMenuOpen;
    this.cdr.markForCheck();
  }

  /** @deprecated The variant list lives in the View panel; use {@link CloseMenus}. */
  public CloseVariantMenu(): void {
    if (this.VariantMenuOpen) {
      this.VariantMenuOpen = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * User picked a row in the variant menu. Closes the menu and emits
   * `VariantPicked` (null → "Default form" / CodeGen Angular; UUID →
   * specific override). No-op when the picked value matches the current.
   */
  public OnVariantClick(variantID: string | null): void {
    this.VariantMenuOpen = false;
    this.ViewMenuOpen = false;
    this.syncDocumentListeners();
    if (variantID === this.CurrentVariantID) {
      // Nothing reloads, so the row that had focus just went away: back to the View button.
      this.focusTrigger('view');
      this.cdr.markForCheck();
      return;
    }
    this.VariantPicked.emit(variantID);
  }

  /**
   * Try to call a method on the legacy form reference.
   * Returns true if the method was found and called, false otherwise.
   */
  private dispatchToFormRef(methodName: string, ...args: unknown[]): boolean {
    if (!this._formRef) return false;
    const ref = this._formRef as Record<string, unknown>;
    const method = ref[methodName];
    if (typeof method === 'function') {
      (method as (...a: unknown[]) => unknown).call(this._formRef, ...args);
      return true;
    }
    return false;
  }

  /**
   * Navigate to a parent entity record in the IS-A hierarchy.
   */
  OnParentBadgeClick(parentEntity: EntityInfo, event: MouseEvent): void {
    if (!this.Record) return;
    this.Navigate.emit({
      Kind: 'entity-hierarchy',
      EntityName: parentEntity.Name,
      PrimaryKey: this.Record.PrimaryKey,
      Direction: 'parent'
    });
  }

  /**
   * Navigate to a child entity type list view.
   */
  OnChildEntityClick(childEntity: EntityInfo): void {
    if (!this.Record) return;
    this.Navigate.emit({
      Kind: 'child-entity-type',
      ChildEntityName: childEntity.Name,
      ParentEntityName: this.EntityInfo!.Name,
      ParentRecordId: this.Record.PrimaryKey.ToConcatenatedString()
    });
  }

  /**
   * Navigate to a loaded child entity record in the IS-A hierarchy.
   * The child shares the same primary key as the parent (IS-A inheritance).
   */
  OnChildBadgeClick(childEntity: BaseEntity, event: MouseEvent): void {
    if (!this.Record) return;
    this.Navigate.emit({
      Kind: 'entity-hierarchy',
      EntityName: childEntity.EntityInfo.Name,
      PrimaryKey: this.Record.PrimaryKey,
      Direction: 'child'
    });
  }

  /**
   * Navigate to an overlapping child entity record.
   * Used when the parent has AllowMultipleSubtypes = true and multiple child
   * types coexist for the same PK.
   */
  OnOverlappingChildClick(childEntityName: string, event: MouseEvent): void {
    if (!this.Record) return;
    this.Navigate.emit({
      Kind: 'entity-hierarchy',
      EntityName: childEntityName,
      PrimaryKey: this.Record.PrimaryKey,
      Direction: 'child'
    });
  }

  // ---- Section Controls ----

  OnFilterInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.FilterChange.emit(input.value);
  }

  OnClearFilter(): void {
    this.FilterChange.emit('');
  }

  OnExpandAll(): void {
    this.ExpandAllRequested.emit();
  }

  OnCollapseAll(): void {
    this.CollapseAllRequested.emit();
  }

  OnToggleEmptyFields(): void {
    this.ShowEmptyFieldsChange.emit(!this.ShowEmptyFields);
  }

  OnToggleWidthMode(): void {
    const newMode: FormWidthMode = this.WidthMode === 'centered' ? 'full-width' : 'centered';
    this.WidthModeChange.emit(newMode);
  }

  OnResetSectionOrder(): void {
    this.ResetSectionOrderRequested.emit();
  }

  OnToggleHideEmptySections(): void {
    this.HideEmptySectionsChange.emit(!this.HideEmptySections);
  }

  OnResetView(): void {
    this.ResetViewRequested.emit();
  }

  /** "Reorder sections" in the View panel: close it properly (listeners, focus on View), then open the manager. */
  OnReorderSectionsFromView(): void {
    this.ViewMenuOpen = false;
    this.syncDocumentListeners();
    this.focusTrigger('view');
    this.OnManageSections();
  }

  /** "Advanced..." in the View panel: close the menu properly (listeners, focus on View), then open the form manager. */
  public OnManageFormFromView(): void {
    this.ViewMenuOpen = false;
    this.syncDocumentListeners();
    this.focusTrigger('view');
    this.cdr.markForCheck();
    this.ManageFormRequested.emit();
  }

  OnManageSections(): void {
    this.ManageSectionsRequested.emit();
  }
}
