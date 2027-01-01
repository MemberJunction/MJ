import { RegisterAgentComponent } from '@memberjunction/ui-primitives-core/angular';
import { WorkspaceAgent, WorkspaceSummary } from '../agent/view-agent';
import {
  Component,
  ComponentRef,
  Input,
  Output,
  EventEmitter,
  OnDestroy,
  OnInit,
  ChangeDetectorRef,
  Type,
  ViewChild,
  ViewContainerRef
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EntityAlternateBaseViewInfo, EntityFieldInfo, EntityInfo, LogError, RunView, ToPlainJSON, CompositeKey } from '@memberjunction/core';
import type { PlatformSQL } from '@memberjunction/core';
import { IndexByUUID, MJGlobal, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { Subscription } from 'rxjs';
import {
  MJResourcePermissionEntity,
  MJUserViewEntityExtended,
  ResourcePermissionEngine,
  UserInfoEngine,
  ViewGridState,
  MJUserViewEntity_IGridState,
  MJUserViewEntity_IGridColumnSetting,
  MJUserViewEntity_IGridSortSetting,
  MJUserViewEntity_ISortStateItem,
  MJUserViewEntity_IDisplayState
} from '@memberjunction/core-entities';
import { FilterFieldInfo } from '@memberjunction/ng-filter-builder';
import type { CompositeFilterDescriptor } from '@memberjunction/core';
import { ExportDialogConfig, ExportDialogResult } from '@memberjunction/ng-export-service';
import { ExportColumn } from '@memberjunction/export-engine';
import type { DataViewerDrilldownNavigateEventArgs } from '@memberjunction/ng-data-viewer';
import {
  BuildPkString,
  ColumnLayoutCore,
  ExportColumnTypeForSQLType,
  NormalizeBuiltInViewTypeName,
  NormalizeViewTypeConfigs,
  UpsertViewTypeConfig,
  ValidateTypedViewConfig,
  WorkspaceDraftState,
  type ExtendedCompositeFilterDescriptor,
} from '@memberjunction/viewing-core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { AiFilterPreviewGeneratedEvent } from './ai-filter-bar/ai-filter-bar.component';
import type { StagedViewPermissionGrant } from '../view-config-panel/view-sharing-panel/view-sharing-panel.component';

import {
  RecordSelectedEvent,
  RecordOpenedEvent,
  ViewConfigSummary,
  QuickSaveEvent,
  QuickSaveAdvancedEvent,
  DataLoadedEvent,
  FilteredCountChangedEvent,
  EntityViewerConfig,
  SortState,
  SortDirection
} from '../types';
import { EntityViewerComponent, ViewTypeConfigChangeEventArgs } from '../entity-viewer/entity-viewer.component';
import {
  ViewRelatedRecordNavigation,
  ViewDrilldownDateRange,
  ViewDrilldownFilterRequest,
  ViewTypeEngine,
} from '../view-types';
import { ViewSelectorComponent, ViewSelectedEvent, SaveViewRequestedEvent } from '../view-selector/view-selector.component';
import {
  HasSeenMasterDetailDiscovery,
  OnMasterDetailDiscoverySeen,
} from '../view-types/renderers/grid-view-prop-sheet.component';
import { ViewConfigPanelComponent, ViewSaveEvent } from '../view-config-panel/view-config-panel.component';
import { SharedViewAction } from '../shared-view-warning-dialog/shared-view-warning-dialog.component';
import { DuplicateViewEvent } from '../duplicate-view-dialog/duplicate-view-dialog.component';
import {
  BaseRecordDrawerDriver,
  RECORD_DRAWER_DRIVER_KEY,
} from '../entity-record-detail-panel/record-drawer-driver';
import {
  NavigateToRelatedEvent,
  OpenForeignKeyRecordEvent,
  OpenRelatedRecordEvent,
} from '../entity-record-detail-panel/entity-record-detail-panel.component';
import {
  DataExplorerLayoutPrefsV1,
  DEFAULT_DETAIL_DRAWER_WIDTH,
  FlushDataExplorerLayoutPrefs,
  GRID_DENSITY_ROW_HEIGHT,
  GridDensityMode,
  ReadDataExplorerLayoutPrefs,
  WriteDataExplorerLayoutPrefsDebounced,
} from '@memberjunction/viewing-core';
import {
  ReadFavoriteViewIdsFromUserSettings,
  SaveFavoriteViewIdsToUserSettings,
} from './pinned-views.helper';

const PERSONAL_VIEW_AUTO_SAVE_SETTING_KEY = 'mj.view.autoSavePersonalViews';
const PERSONAL_VIEW_AUTO_SAVE_DEBOUNCE_MS = 1200;
const PERSONAL_VIEW_AUTO_SAVE_SAVED_BADGE_MS = 2500;

/**
 * Generic cancelable event payload used by the workspace's `Before…` lifecycle outputs.
 * Mirrors the house pattern (`CancelableEvent<T>` in `@memberjunction/ng-clustering` and the
 * grid's `BeforeRowClick`): a handler sets `Cancel = true` on the args object to veto the
 * default operation that would otherwise follow.
 *
 * @typeParam T - the shape of the operation-specific payload carried on {@link Data}.
 */
export interface WorkspaceCancelableEvent<T = unknown> {
  /** The operation payload (e.g. the view being saved / deleted). */
  Data: T;
  /** Set to `true` in a `Before…` handler to cancel the pending operation. */
  Cancel: boolean;
}

/**
 * Payload describing a view save about to occur / that just occurred. Emitted via
 * {@link ViewWorkspaceComponent.BeforeViewSave} (wrapped in {@link WorkspaceCancelableEvent})
 * and {@link ViewWorkspaceComponent.AfterViewSave}.
 */
export interface ViewSaveOperation {
  /** The view entity being saved (the new record when creating, the existing record when updating). */
  View: MJUserViewEntityExtended;
  /** True when this save created a brand-new view; false when it updated an existing one. */
  IsNew: boolean;
}

/**
 * Payload describing a view delete that just occurred, emitted via
 * {@link ViewWorkspaceComponent.AfterViewDelete}.
 */
export interface ViewDeleteOperation {
  /** The `MJ: User Views` row ID that was deleted. */
  ViewID: string;
  /** The name of the deleted view (captured before deletion). */
  ViewName: string;
}

/**
 * Payload emitted via {@link ViewWorkspaceComponent.FavoriteViewToggled} when the user stars or
 * unstars the active saved view from the workspace toolbar.
 */
export interface WorkspaceFavoriteViewToggledEvent {
  /** The `MJ: User Views` row ID that was favorited or unfavorited. */
  ViewID: string;
  /** True when the view was added to favorites; false when it was removed. */
  IsFavorited: boolean;
}

/**
 * `mj-view-workspace` — the reusable "browse an entity's data across saved views" workspace.
 *
 * This composite component orchestrates the full saved-view lifecycle (select / save / save-as-new /
 * rename / duplicate / delete / revert / quick-save / save-defaults) on top of an entity's data, by
 * composing the existing Generic lego components in this package:
 *
 * - {@link ViewSelectorComponent} — the saved-view dropdown.
 * - {@link EntityViewerComponent} — the data renderer (grid / cards / timeline / map / plug-ins).
 * - {@link ViewConfigPanelComponent} — the slide-in column/sort/filter configuration panel.
 * - `mj-view-type-switcher` — the toolbar dropdown for switching the active view type.
 * - `mj-quick-save-dialog`, `mj-duplicate-view-dialog`, `mj-shared-view-warning-dialog`,
 *   `mj-ev-confirm-dialog` — the focused modals.
 *
 * It is the generic extraction of what `DataExplorerDashboardComponent` does today, **minus routing,
 * URL/query-param sync, and the Explorer state service**. Anything that requires app-level routing is
 * emitted as an event ({@link OpenRecordRequested}, {@link OpenViewInTabRequested},
 * {@link CreateNewRecordRequested}) for the host to handle — this component never imports `Router`.
 *
 * ## Persistence model
 * - When {@link AutoSaveView} is `true`, the workspace persists view CRUD itself via the
 *   `MJUserViewEntityExtended` BaseEntity (`.Save()` / `.Delete()`) and `UserInfoEngine` for the
 *   per-user default-view settings, firing the cancelable `Before…` events and notification `After…`
 *   events around each operation.
 * - When {@link AutoSaveView} is `false` (the default), the workspace performs no persistence — it
 *   emits the change-request events ({@link SaveViewRequested}, {@link DeleteViewRequested},
 *   {@link DuplicateViewRequested}, etc.) and the host is responsible for persisting and feeding back
 *   the updated view via the `[SelectedView]` input.
 *
 * State is held in plain component fields — there is no state-management service.
 *
 * @example
 * ```html
 * <mj-view-workspace
 *   [EntityName]="'Accounts'"
 *   [AutoSaveView]="true"
 *   (OpenRecordRequested)="navService.openRecord($event.entity, $event.record)"
 *   (OpenViewInTabRequested)="navService.openView($event)"
 *   (CreateNewRecordRequested)="navService.newRecord($event)">
 * </mj-view-workspace>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-view-workspace',
  templateUrl: './view-workspace.component.html',
  styleUrls: ['./view-workspace.component.css']
})
export class ViewWorkspaceComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  // ========================================
  // INPUTS
  // ========================================

  private _entity: EntityInfo | null = null;
  private _initialized = false;

  /**
   * The entity whose data this workspace browses. May be supplied directly, or resolved from
   * {@link EntityName} / {@link EntityID}. When it changes the selected view and config panel reset.
   */
  @Input()
  get Entity(): EntityInfo | null {
    return this._entity;
  }
  set Entity(value: EntityInfo | null) {
    const previous = this._entity;
    this._entity = value;
    if (value && this.CurrentViewEntity && UUIDsEqual(this.CurrentViewEntity.EntityID, value.ID)) {
      // SelectedView was bound before Entity (or alongside it) for the same entity — preserve it
      // and re-parse its GridState now that Entity metadata is available.
      this.SelectedViewId = this.CurrentViewEntity.ID ?? null;
      this.CurrentGridState = this.parseViewGridState(this.CurrentViewEntity);
      this.syncCurrentViewFavoriteState();
      if (this._initialized) {
        this.resetDraftState();
        this.cdr.markForCheck();
      }
      return;
    }
    if (this._initialized && value && (!previous || !UUIDsEqual(value.ID, previous.ID))) {
      this.resetForEntityChange();
    }
  }

  /**
   * Convenience input: resolve {@link Entity} by entity **name** via the active provider.
   * Use this OR {@link Entity} OR {@link EntityID}.
   */
  @Input()
  set EntityName(value: string | null) {
    if (!value) {
      return;
    }
    const resolved = this.ProviderToUse?.EntityByName(value) ?? null;
    if (resolved) {
      this.Entity = resolved;
    }
  }

  /**
   * Convenience input: resolve {@link Entity} by entity **ID** via the active provider.
   * Use this OR {@link Entity} OR {@link EntityName}.
   */
  @Input()
  set EntityID(value: string | null) {
    if (!value) {
      return;
    }
    const resolved = this.ProviderToUse?.Entities.find(e => UUIDsEqual(e.ID, value)) ?? null;
    if (resolved) {
      this.Entity = resolved;
    }
  }

  /**
   * When `true`, the workspace persists view CRUD itself (BaseEntity `.Save()`/`.Delete()` plus
   * `UserInfoEngine` for the default-view settings) and fires the cancelable `Before…` / notification
   * `After…` events around each persistence operation. When `false` (the default) the workspace only
   * emits the change-request events and the host persists. Persistence is provider-based and
   * generic-safe — it never performs routing.
   */
  @Input() AutoSaveView: boolean = false;

  /**
   * The currently-selected view. Hosts that own persistence (when {@link AutoSaveView} is `false`)
   * feed the loaded view back in here after handling a save/select request. Bound two-way friendly:
   * the workspace emits {@link SelectedViewChange} whenever the selection changes internally.
   */
  @Input()
  get SelectedView(): MJUserViewEntityExtended | null {
    return this.CurrentViewEntity;
  }
  set SelectedView(value: MJUserViewEntityExtended | null) {
    const previous = this.CurrentViewEntity;
    const sameIdentity =
      previous === value &&
      (value ? UUIDsEqual(this.SelectedViewId, value.ID) : this.SelectedViewId === null);
    if (sameIdentity && this._initialized) {
      return;
    }

    this.cancelPendingPersonalAutoSave();
    this.CurrentViewEntity = value;
    // Keep the view selector's highlight in step with the view the host passed in.
    this.SelectedViewId = value?.ID ?? null;
    this.syncCurrentViewFavoriteState();
    this.CurrentGridState = value ? this.parseViewGridState(value) : this.loadUserDefaultGridState();
    this.ViewModified = false;
    this.PersonalAutoSaveStatus = 'idle';
    this.FilterDialogState = null;
    this.resetDraftState();
    this.cdr.markForCheck();
  }

  // ----- Host-driven passthrough inputs (forwarded to the inner entity-viewer) -----
  //
  // These let a host (e.g. the Explorer DataExplorer dashboard) own the chrome — filter box, record
  // selection — while the workspace owns the saved-view lifecycle. All view-type-specific chrome
  // (grid toolbar, timeline date/orientation, map render mode) is now self-contained in each plug-in
  // renderer, so the workspace no longer forwards any of it.

  /**
   * The free-text filter to apply to the inner viewer. When a host owns the filter box it binds
   * this (typically a debounced value); the workspace's {@link filterText} field tracks it.
   */
  @Input()
  get FilterText(): string {
    return this.filterText;
  }
  set FilterText(value: string) {
    this.filterText = value ?? '';
  }

  /**
   * The composite-key string of the record to highlight in the inner viewer. When a host owns
   * record selection (e.g. via a detail panel) it binds this; the workspace's
   * {@link selectedRecordId} field tracks it.
   */
  @Input()
  get SelectedRecordId(): string | null {
    return this.selectedRecordId;
  }
  set SelectedRecordId(value: string | null) {
    this.selectedRecordId = value;
  }

  /** Partial {@link EntityViewerConfig} forwarded to the inner viewer (toolbar/pagination/etc.). */
  @Input() ViewerConfig: Partial<EntityViewerConfig> | null = null;

  private _alternateBaseView: string | null = null;

  /**
   * Optional semantic name (`EntityAlternateBaseView.Name`) of an alternate base view to read from
   * when no saved view is active or to override the active view's `AlternateBaseView`.
   */
  /** Optional additive SQL/PlatformSQL filter forwarded to `<mj-entity-viewer>`. */
  @Input() ExtraFilter?: string | PlatformSQL;

  @Input()
  get AlternateBaseView(): string | null {
    return this._alternateBaseView;
  }
  set AlternateBaseView(value: string | null) {
    this._alternateBaseView = value || null;
  }

  /**
   * Effective alternate base view passed to `<mj-entity-viewer>`:
   * explicit `@Input() AlternateBaseView` overrides the selected view's `AlternateBaseView`.
   */
  public get EffectiveAlternateBaseView(): string | null {
    return this._alternateBaseView ?? this.CurrentViewEntity?.AlternateBaseView ?? null;
  }

  /** Enables the integrated right-side record detail drawer inside `<mj-split-pane>`. */
  @Input() EnableDetailDrawer: boolean = true;

  private _detailPanelOpen: boolean = false;
  private _selectedRecord: Record<string, unknown> | null = null;

  /** Controls open/collapsed state of the integrated right-side record detail drawer. */
  @Input()
  get DetailPanelOpen(): boolean {
    return this._detailPanelOpen;
  }
  set DetailPanelOpen(value: boolean) {
    const next = Boolean(value);
    if (next === this._detailPanelOpen) {
      return;
    }
    this._detailPanelOpen = next;
    this.syncDrawerDriver();
  }

  /** Currently inspected record payload displayed in the record drawer. */
  @Input()
  get SelectedRecord(): Record<string, unknown> | null {
    return this._selectedRecord;
  }
  set SelectedRecord(value: Record<string, unknown> | null) {
    if (value === this._selectedRecord) {
      return;
    }
    this._selectedRecord = value;
    this.syncDrawerDriver();
  }

  /** Current grid density mode forwarded to Grid view renderers via {@link InnerViewerConfig}. */
  @Input() Density: GridDensityMode = 'comfortable';

  /** Width of the right-side record detail drawer in pixels. */
  @Input() DetailWidth: number = DEFAULT_DETAIL_DRAWER_WIDTH;

  /** Controls whether Grid view renderers display the Compact/Comfortable/Spacious density selector in the grid toolbar. */
  @Input() ShowDensitySelector: boolean = true;

  /** Shows a Favorite / Unfavorite star button next to the view selector whenever a saved view is active. */
  @Input() ShowFavoriteButton: boolean = true;

  /** Shows a "Save as List" button in the workspace toolbar when a saved view is active. */
  @Input() ShowSaveAsListButton: boolean = false;

  /** Shows a "New in Form" action button in the workspace toolbar. */
  @Input() ShowNewInStandardFormButton: boolean = false;

  /** Enables cell focus ring and keyboard navigation inside the grid renderer. */
  @Input() AllowCellFocus: boolean = true;

  /** Enables FLS-gated inline cell editing inside the grid renderer. */
  @Input() EnableInlineEdit: boolean = true;

  /** Controls visibility of the floating multi-select bulk action bar inside the grid renderer. */
  @Input() ShowBulkActionBar: boolean = true;

  // ========================================
  // OUTPUTS — routing / host concerns (this component never routes)
  // ========================================

  /**
   * Emitted when the user opens a record (double-click / open). The host performs the navigation.
   */
  @Output() OpenRecordRequested = new EventEmitter<{ entity: EntityInfo; record: Record<string, unknown> }>();

  /**
   * Emitted when the user asks to open the current view in its own tab. Carries the `MJ: User Views`
   * row ID. The host performs the navigation.
   */
  @Output() OpenViewInTabRequested = new EventEmitter<string>();

  /**
   * Emitted when the user asks to create a new record for the current entity — either from the
   * selector or bubbled up from a plug-in renderer's "New" button. The host opens the form.
   */
  @Output() CreateNewRecordRequested = new EventEmitter<EntityInfo>();

  /**
   * NAVIGATION request bubbled up from a plug-in renderer (via the inner viewer) to open a *related*
   * record on a (possibly different) entity — e.g. a grid foreign-key drill-through. The host routes.
   */
  @Output() OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();
  /** Bubbled from inner viewer when user clicks "Open Full View" or "Open Query" on a detail/drilldown panel. */
  @Output() DrilldownNavigateRequested = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();

  /**
   * Emitted when a record is selected (single click) in the viewer.
   */
  @Output() RecordSelected = new EventEmitter<RecordSelectedEvent>();

  /**
   * Emitted when the selected view changes (selection, save, delete). Notification only.
   */
  @Output() ViewSelected = new EventEmitter<MJUserViewEntityExtended | null>();

  /**
   * Two-way-binding companion for {@link SelectedView}.
   */
  @Output() SelectedViewChange = new EventEmitter<MJUserViewEntityExtended | null>();

  /**
   * Emitted when the active {@link AlternateBaseView} changes from the selector dropdown.
   */
  @Output() AlternateBaseViewChange = new EventEmitter<string | null>();

  // ----- Forwarded inner-viewer events (the generic, view-type-agnostic ones) -----
  //
  // The workspace owns the inner entity-viewer; it re-emits the viewer's generic signals (filter,
  // data-load, counts) so a host can drive Explorer-only concerns (URL sync, detail panel). All
  // view-type-specific feature events (grid selection/add-to-list, map state, grid state) are now
  // self-contained in the plug-in renderers and no longer bubble through the workspace.

  /**
   * Emitted when the inner viewer's filter text changes (two-way friendly with {@link FilterText}).
   */
  @Output() FilterTextChanged = new EventEmitter<string>();

  /**
   * Emitted when the inner viewer finishes loading data — carries counts, timing and the records.
   */
  @Output() DataLoaded = new EventEmitter<DataLoadedEvent>();

  /**
   * Emitted when the inner viewer's filtered/total counts change.
   */
  @Output() FilteredCountChanged = new EventEmitter<FilteredCountChangedEvent>();

  // ----- Persistence lifecycle events -----

  /**
   * Emitted (cancelable) BEFORE a view save is persisted. A handler may set `Cancel = true` to veto.
   * Only fires when {@link AutoSaveView} is `true`.
   */
  @Output() BeforeViewSave = new EventEmitter<WorkspaceCancelableEvent<ViewSaveOperation>>();

  /**
   * Emitted AFTER a view save has been persisted. Notification only.
   */
  @Output() AfterViewSave = new EventEmitter<ViewSaveOperation>();

  /**
   * Emitted (cancelable) BEFORE a view delete is persisted. A handler may set `Cancel = true` to veto.
   * Only fires when {@link AutoSaveView} is `true`.
   */
  @Output() BeforeViewDelete = new EventEmitter<WorkspaceCancelableEvent<MJUserViewEntityExtended>>();

  /**
   * Emitted AFTER a view delete has been persisted. Notification only.
   */
  @Output() AfterViewDelete = new EventEmitter<ViewDeleteOperation>();

  // ----- Change-request events (the host persists when AutoSaveView is false) -----

  /**
   * Emitted when the user requests a save and {@link AutoSaveView} is `false`. The host persists.
   */
  @Output() SaveViewRequested = new EventEmitter<ViewSaveEvent>();

  /**
   * Emitted when the user requests a delete and {@link AutoSaveView} is `false`. The host persists.
   */
  @Output() DeleteViewRequested = new EventEmitter<MJUserViewEntityExtended>();

  /**
   * Emitted when the user requests a duplicate and {@link AutoSaveView} is `false`. The host persists.
   * Carries the source view ID and the chosen name for the copy.
   */
  @Output() DuplicateViewRequested = new EventEmitter<{ sourceViewId: string; newName: string }>();

  /**
   * Emitted when the user saves per-user default view settings and {@link AutoSaveView} is `false`.
   */
  @Output() SaveDefaultsRequested = new EventEmitter<ViewSaveEvent>();

  /** Emitted when the detail drawer opens or collapses. */
  @Output() DetailPanelOpenChange = new EventEmitter<boolean>();

  /** Emitted when the user switches the grid density mode. */
  @Output() DensityChange = new EventEmitter<GridDensityMode>();

  /** Emitted when the user toggles the Favorite star button on an active saved view. */
  @Output() FavoriteViewToggled = new EventEmitter<WorkspaceFavoriteViewToggledEvent>();

  /** Emitted when the right record detail drawer width changes. */
  @Output() DetailWidthChange = new EventEmitter<number>();

  /** Emitted when the user clicks "Save as List" in the workspace toolbar. */
  @Output() SaveAsListRequested = new EventEmitter<void>();

  /** Emitted when the user clicks "New in Form" in the workspace toolbar. */
  @Output() CreateNewRecordInStandardFormRequested = new EventEmitter<EntityInfo>();

  /** Emitted when a user clicks a foreign key jump link inside the record detail drawer. */
  @Output() OpenForeignKeyRecordRequested = new EventEmitter<OpenForeignKeyRecordEvent>();

  /** Emitted when a user navigates to a related entity list from inside the record detail drawer. */
  @Output() NavigateToRelatedRequested = new EventEmitter<NavigateToRelatedEvent>();

  /** Emitted when the inner entity viewer resolves or switches the active view type. */
  @Output() ActiveViewTypeResolved = new EventEmitter<void>();

  // ========================================
  // CHILD COMPONENT REFERENCES
  // ========================================

  /** Reference to the view selector (for reloading the view list after CRUD). */
  @ViewChild(ViewSelectorComponent) protected viewSelectorRef?: ViewSelectorComponent;

  /** Reference to the entity viewer (for flushing pending grid changes + reloading data). */
  @ViewChild(EntityViewerComponent) protected entityViewerRef?: EntityViewerComponent;

  /** Safe compact context shared with hosts that publish legacy dashboard context. */
  public get AgentSummary() {
    return WorkspaceSummary(this);
  }

  /** Public read accessor exposing the hosted `<mj-entity-viewer>` instance to Explorer wrappers. */
  public get InnerEntityViewerRef(): EntityViewerComponent | undefined {
    return this.entityViewerRef;
  }

  /** Reference to the config panel (for building summaries + canEdit checks). */
  @ViewChild(ViewConfigPanelComponent) protected viewConfigPanelRef?: ViewConfigPanelComponent;

  private recordDrawerHostVcr?: ViewContainerRef;
  private customDrawerRef: ComponentRef<BaseRecordDrawerDriver> | null = null;
  private customDrawerSubs: Subscription[] = [];
  private loadedLayoutPrefs: DataExplorerLayoutPrefsV1 | null = null;

  @ViewChild('recordDrawerHost', { read: ViewContainerRef })
  protected set RecordDrawerHostRef(vcr: ViewContainerRef | undefined) {
    if (this.recordDrawerHostVcr === vcr) {
      return;
    }
    this.recordDrawerHostVcr = vcr;
    queueMicrotask(() => {
      this.syncDrawerDriver();
      this.cdr.markForCheck();
    });
  }

  /** Whether the currently selected saved view is in the user's favorited / pinned views setting. */
  public IsCurrentViewFavorited: boolean = false;

  public get HasCustomDrawerDriver(): boolean {
    return this.customDrawerRef !== null;
  }

  public get IsDrawerVisible(): boolean {
    return this.EnableDetailDrawer && this.DetailPanelOpen && this.SelectedRecord !== null;
  }

  /**
   * Reload the grid's rows without moving the user off their page or sort — for a
   * host that learns its data changed elsewhere (e.g. a row was deleted from a form).
   * See `EntityViewerComponent.RefreshInPlace`.
   */
  public RefreshInPlace(): void {
    this.entityViewerRef?.RefreshInPlace();
  }

  // ========================================
  // INTERNAL STATE (plain fields — no state service)
  // ========================================

  /** The currently selected view entity (null = the default/unsaved view). */
  public CurrentViewEntity: MJUserViewEntityExtended | null = null;

  /** @deprecated Use {@link CurrentViewEntity}. */
  public get currentViewEntity(): MJUserViewEntityExtended | null {
    return this.CurrentViewEntity;
  }
  /** @deprecated Use {@link CurrentViewEntity}. */
  public set currentViewEntity(value: MJUserViewEntityExtended | null) {
    this.CurrentViewEntity = value;
  }

  /** The currently selected view ID (null = default view). */
  public SelectedViewId: string | null = null;

  /** @deprecated Use {@link SelectedViewId}. */
  public get selectedViewId(): string | null {
    return this.SelectedViewId;
  }
  /** @deprecated Use {@link SelectedViewId}. */
  public set selectedViewId(value: string | null) {
    this.SelectedViewId = value;
  }

  /** Live grid state (column widths / order / sort / aggregates) reflecting user interaction. */
  public CurrentGridState: ViewGridState | null = null;

  /** @deprecated Use {@link CurrentGridState}. */
  public get currentGridState(): ViewGridState | null {
    return this.CurrentGridState;
  }
  /** @deprecated Use {@link CurrentGridState}. */
  public set currentGridState(value: ViewGridState | null) {
    this.CurrentGridState = value;
  }

  /** Whether the current view has unsaved modifications. */
  public ViewModified: boolean = false;

  /** L0 draft state tracking filter/column/sort/aggregate changes relative to saved baseline. */
  public DraftState: WorkspaceDraftState | null = null;

  /** Active ephemeral AI Smart Filter SQL preview (not yet persisted to the saved view). */
  public DraftSmartFilterPreview: AiFilterPreviewGeneratedEvent | null = null;

  /** Latest Just Ask prompt & explanation banner shown on the AI bar (including non-filter mutations). */
  public LastJustAskPrompt: string = '';
  public LastJustAskExplanation: string = '';

  /** Set when the user explicitly clears an active AI Smart Filter in draft mode. */
  public SupersededCustomOrSmartFilter: boolean = false;

  /** @deprecated Use {@link ViewModified}. */
  public get viewModified(): boolean {
    return this.ViewModified;
  }
  /** @deprecated Use {@link ViewModified}. */
  public set viewModified(value: boolean) {
    this.ViewModified = value;
  }

  /** The current free-text filter. */
  public filterText: string = '';

  /** The currently selected record's composite-key string (for grid highlight). */
  public selectedRecordId: string | null = null;

  /** Records loaded by the viewer, kept for config-panel sample data. */
  public LoadedRecords: Record<string, unknown>[] = [];

  /** @deprecated Use {@link LoadedRecords}. */
  public get loadedRecords(): Record<string, unknown>[] {
    return this.LoadedRecords;
  }
  /** @deprecated Use {@link LoadedRecords}. */
  public set loadedRecords(value: Record<string, unknown>[]) {
    this.LoadedRecords = value;
  }

  /** Whether a save operation is in progress (drives the saving spinners). */
  public IsSavingView: boolean = false;

  /** @deprecated Use {@link IsSavingView}. */
  public get isSavingView(): boolean {
    return this.IsSavingView;
  }
  /** @deprecated Use {@link IsSavingView}. */
  public set isSavingView(value: boolean) {
    this.IsSavingView = value;
  }

  // ----- Dialog / panel open flags -----

  /** Whether the slide-in config panel is open. */
  public IsConfigPanelOpen: boolean = false;

  /** @deprecated Use {@link IsConfigPanelOpen}. */
  public get isConfigPanelOpen(): boolean {
    return this.IsConfigPanelOpen;
  }
  /** @deprecated Use {@link IsConfigPanelOpen}. */
  public set isConfigPanelOpen(value: boolean) {
    this.IsConfigPanelOpen = value;
  }

  /** Whether the quick-save dialog is open. */
  public ShowQuickSaveDialog: boolean = false;

  /** @deprecated Use {@link ShowQuickSaveDialog}. */
  public get showQuickSaveDialog(): boolean {
    return this.ShowQuickSaveDialog;
  }
  /** @deprecated Use {@link ShowQuickSaveDialog}. */
  public set showQuickSaveDialog(value: boolean) {
    this.ShowQuickSaveDialog = value;
  }

  /** Whether the duplicate-view dialog is open. */
  public ShowDuplicateDialog: boolean = false;

  /** @deprecated Use {@link ShowDuplicateDialog}. */
  public get showDuplicateDialog(): boolean {
    return this.ShowDuplicateDialog;
  }
  /** @deprecated Use {@link ShowDuplicateDialog}. */
  public set showDuplicateDialog(value: boolean) {
    this.ShowDuplicateDialog = value;
  }

  /** Whether the shared-view warning dialog is open. */
  public ShowSharedViewWarning: boolean = false;

  /** @deprecated Use {@link ShowSharedViewWarning}. */
  public get showSharedViewWarning(): boolean {
    return this.ShowSharedViewWarning;
  }
  /** @deprecated Use {@link ShowSharedViewWarning}. */
  public set showSharedViewWarning(value: boolean) {
    this.ShowSharedViewWarning = value;
  }

  /** Whether the config panel opens in "save as new" mode. */
  public DefaultSaveAsNew: boolean = false;

  /** @deprecated Use {@link DefaultSaveAsNew}. */
  public get defaultSaveAsNew(): boolean {
    return this.DefaultSaveAsNew;
  }
  /** @deprecated Use {@link DefaultSaveAsNew}. */
  public set defaultSaveAsNew(value: boolean) {
    this.DefaultSaveAsNew = value;
  }

  // ----- Pending state carried across dialogs -----

  /** Summary shown in the quick-save dialog. */
  public QuickSaveSummary: ViewConfigSummary | null = null;

  /** @deprecated Use {@link QuickSaveSummary}. */
  public get quickSaveSummary(): ViewConfigSummary | null {
    return this.QuickSaveSummary;
  }
  /** @deprecated Use {@link QuickSaveSummary}. */
  public set quickSaveSummary(value: ViewConfigSummary | null) {
    this.QuickSaveSummary = value;
  }

  /**
   * Name pre-filled in the quick-save dialog when it opens as a name prompt for a default-view
   * Save that carries a filter (see {@link OnSaveDefaultViewSettings}). Empty for every other
   * quick-save, which keeps the field blank as before.
   */
  public QuickSaveSuggestedName: string = '';

  /**
   * The config-panel save staged while the user names the view it is being promoted into.
   * Set only when a Save on the default (unsaved) view carries a filter; consumed by
   * {@link executeQuickSave}, which merges it with the name the dialog collects.
   */
  private pendingDefaultViewSave: ViewSaveEvent | null = null;

  /** Summary shown in the duplicate-view dialog. */
  public DuplicateSummary: ViewConfigSummary | null = null;

  /** @deprecated Use {@link DuplicateSummary}. */
  public get duplicateSummary(): ViewConfigSummary | null {
    return this.DuplicateSummary;
  }
  /** @deprecated Use {@link DuplicateSummary}. */
  public set duplicateSummary(value: ViewConfigSummary | null) {
    this.DuplicateSummary = value;
  }

  /** Source view name shown in the duplicate-view dialog. */
  public DuplicateSourceViewName: string = '';

  /** @deprecated Use {@link DuplicateSourceViewName}. */
  public get duplicateSourceViewName(): string {
    return this.DuplicateSourceViewName;
  }
  /** @deprecated Use {@link DuplicateSourceViewName}. */
  public set duplicateSourceViewName(value: string) {
    this.DuplicateSourceViewName = value;
  }

  /** The view ID being duplicated. */
  private duplicateTargetViewId: string | null = null;

  /** A quick-save event held while the shared-view warning is shown. */
  private pendingQuickSaveEvent: QuickSaveEvent | null = null;

  /** A config-panel save of a shared view, held until the user answers the shared-view warning. */
  private pendingConfigSaveEvent: ViewSaveEvent | null = null;

  /** Pre-populated name carried from quick-save dialog into the config panel. */
  public PendingNewViewName: string = '';

  /** @deprecated Use {@link PendingNewViewName}. */
  public get pendingNewViewName(): string {
    return this.PendingNewViewName;
  }
  /** @deprecated Use {@link PendingNewViewName}. */
  public set pendingNewViewName(value: string) {
    this.PendingNewViewName = value;
  }

  /** Pre-populated description carried from quick-save dialog into the config panel. */
  public PendingNewViewDescription: string = '';

  /** @deprecated Use {@link PendingNewViewDescription}. */
  public get pendingNewViewDescription(): string {
    return this.PendingNewViewDescription;
  }
  /** @deprecated Use {@link PendingNewViewDescription}. */
  public set pendingNewViewDescription(value: string) {
    this.PendingNewViewDescription = value;
  }

  /** Pre-populated sharing preference carried from quick-save dialog into the config panel. */
  public PendingNewViewIsShared: boolean = false;

  /** @deprecated Use {@link PendingNewViewIsShared}. */
  public get pendingNewViewIsShared(): boolean {
    return this.PendingNewViewIsShared;
  }
  /** @deprecated Use {@link PendingNewViewIsShared}. */
  public set pendingNewViewIsShared(value: boolean) {
    this.PendingNewViewIsShared = value;
  }

  /** Traditional filter carried from quick-save dialog back into the config panel. */
  public PendingNewViewFilterState: CompositeFilterDescriptor | null = null;

  /** Smart-filter toggle carried from quick-save dialog back into the config panel. */
  public PendingNewViewSmartFilterEnabled: boolean = false;

  /** Smart-filter prompt carried from quick-save dialog back into the config panel. */
  public PendingNewViewSmartFilterPrompt: string = '';

  /** Alternate base view carried from quick-save dialog back into the config panel. */
  public PendingNewViewAlternateBaseView: string | null = null;

  // ----- Filter dialog (rendered at workspace level for full width) -----

  /** Whether the full-width filter dialog is open. */
  public IsFilterDialogOpen: boolean = false;

  /** @deprecated Use {@link IsFilterDialogOpen}. */
  public get isFilterDialogOpen(): boolean {
    return this.IsFilterDialogOpen;
  }
  /** @deprecated Use {@link IsFilterDialogOpen}. */
  public set isFilterDialogOpen(value: boolean) {
    this.IsFilterDialogOpen = value;
  }

  /** The filter state currently being edited in the filter dialog. */
  public FilterDialogState: CompositeFilterDescriptor | null = null;

  /** @deprecated Use {@link FilterDialogState}. */
  public get filterDialogState(): CompositeFilterDescriptor | null {
    return this.FilterDialogState;
  }
  /** @deprecated Use {@link FilterDialogState}. */
  public set filterDialogState(value: CompositeFilterDescriptor | null) {
    this.FilterDialogState = value;
  }

  /** The filter fields available in the filter dialog. */
  public FilterDialogFields: FilterFieldInfo[] = [];

  /** @deprecated Use {@link FilterDialogFields}. */
  public get filterDialogFields(): FilterFieldInfo[] {
    return this.FilterDialogFields;
  }
  /** @deprecated Use {@link FilterDialogFields}. */
  public set filterDialogFields(value: FilterFieldInfo[]) {
    this.FilterDialogFields = value;
  }

  constructor(private cdr: ChangeDetectorRef) {
    super();
    RegisterAgentComponent(WorkspaceAgent(this, () => this.viewSelectorRef));
  }

  /** Controls the workspace-level export dialog (the same generic dialog the grid uses). */
  public ShowExportDialog: boolean = false;

  /** The workspace offers Export for views without their own export UI, including the unified grid. */
  public ShowFallbackExportButton: boolean = false;

  private masterDetailDiscoverySeen = HasSeenMasterDetailDiscovery();
  private unsubscribeDiscoverySeen: (() => void) | null = null;

  /** True when viewing a Grid and the user has not yet seen the Master-Detail discovery callout. */
  public get ShowMasterDetailDiscoveryDot(): boolean {
    if (this.masterDetailDiscoverySeen) {
      return false;
    }
    const activeKey = this.entityViewerRef?.ActiveViewTypeKey ?? null;
    const isGridActive = activeKey === 'GridViewType' || activeKey === 'Grid';
    return isGridActive;
  }

  /** Recomputes {@link ShowFallbackExportButton} when the inner viewer resolves or switches view types. */
  public OnActiveViewTypeResolved(): void {
    const next = !!this.entityViewerRef && !this.entityViewerRef.ActiveViewTypeHasOwnExport;
    if (next !== this.ShowFallbackExportButton) {
      this.ShowFallbackExportButton = next;
      this.cdr.detectChanges();
    }
    this.ActiveViewTypeResolved.emit();
  }

  /**
   * Marks the active saved view modified when the user switches view types in the toolbar so
   * hitting Save (or personal Auto-Save) persists the new `ViewTypeID` cleanly.
   */
  public OnAfterViewTypeChange(): void {
    if (this.CurrentViewEntity && this.CurrentViewEntity.UserCanEdit !== false) {
      this.recordDraftEdit();
      this.ViewModified = true;
      this.schedulePersonalAutoSave('immediate');
      this.cdr.detectChanges();
    }
  }

  /**
   * Syncs canonical grid state (when present) and marks the active saved view modified when a
   * plug-in renderer mutates its configuration (e.g. Chart/Pivot drill-down tabs, splitter height,
   * or property-sheet settings) so hitting Save (or personal Auto-Save) persists them into
   * `DisplayState.viewTypeConfigs`.
   */
  public OnAfterViewTypeConfigChange(event: ViewTypeConfigChangeEventArgs): void {
    const density = event?.Config?.['density'] as GridDensityMode | undefined;
    if (density && density !== this.Density) {
      this.Density = density;
      this.DensityChange.emit(density);
      this.persistWorkspaceLayoutPrefs({ density });
      this.cdr.markForCheck();
      return;
    }
    const gridState = event?.Config?.['gridState'] as ViewGridState | undefined;
    if (gridState) {
      this.CurrentGridState = gridState;
    }
    if (this.CurrentViewEntity && this.CurrentViewEntity.UserCanEdit !== false) {
      this.recordDraftEdit();
      this.ViewModified = true;
      // Column drag/resize emits `gridState` continuously -> debounce; discrete Chart/Pivot/Kanban
      // mutations (drill-down tabs, splitter resize-end, prop-sheet edits) persist immediately.
      this.schedulePersonalAutoSave(gridState ? 'debounced' : 'immediate');
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link ShowExportDialog}. */
  public get showExportDialog(): boolean {
    return this.ShowExportDialog;
  }
  /** @deprecated Use {@link ShowExportDialog}. */
  public set showExportDialog(value: boolean) {
    this.ShowExportDialog = value;
  }
  public ExportDialogConfig: ExportDialogConfig | null = null;

  /** @deprecated Use {@link ExportDialogConfig}. */
  public get exportDialogConfig(): ExportDialogConfig | null {
    return this.ExportDialogConfig;
  }
  /** @deprecated Use {@link ExportDialogConfig}. */
  public set exportDialogConfig(value: ExportDialogConfig | null) {
    this.ExportDialogConfig = value;
  }

  /**
   * Handles the toolbar's Export button (the `<mj-view-selector>` `ExportRequested` output). This is
   * the always-visible, view-type-agnostic export for the workspace — previously the event wasn't
   * wired at all, so the button did nothing on every view type. It fetches the FULL result set via the
   * inner viewer's capped, filter/sort-aware fetch (bounded + warns past the cap), then opens the SAME
   * generic export dialog the grid uses — with format (Excel/CSV/JSON), sampling, and file-name
   * options. Because the dialog only needs data + columns (it has no view-type dependency), this works
   * identically for Grid, Cards, Map and Timeline. Never fails silently — every path notifies.
   */
  public async OnExportRequested(): Promise<void> {
    const viewer = this.entityViewerRef;
    if (!viewer || !this._entity) {
      console.error('[ViewWorkspace] Export: viewer not ready', { hasViewer: !!viewer, hasEntity: !!this._entity });
      MJNotificationService.Instance?.CreateSimpleNotification('Export is not ready yet — try again in a moment.', 'error', 5000);
      return;
    }
    MJNotificationService.Instance?.CreateSimpleNotification('Preparing your export…', 'info', 2000);
    try {
      const rows = await viewer.FetchAllRowsForExport();
      if (!rows || rows.length === 0) {
        MJNotificationService.Instance?.CreateSimpleNotification('Nothing to export — the view returned no records.', 'warning', 5000);
        return;
      }
      this.ExportDialogConfig = {
        data: rows,
        columns: this.buildExportColumns(),
        defaultFileName: this.buildExportFileName(),
        availableFormats: ['excel', 'csv', 'json'],
        defaultFormat: 'excel',
        showSamplingOptions: true,
        defaultSamplingMode: 'all',
        dialogTitle: `Export ${this._entity.Name}`
      };
      this.ShowExportDialog = true;
      this.cdr.detectChanges();
    } catch (e) {
      MJNotificationService.Instance?.CreateSimpleNotification('Error preparing export — see console for details.', 'error', 5000);
      console.error('[ViewWorkspace] Export error:', e);
    }
  }

  /** @deprecated Use {@link OnExportRequested}. */
  public async onExportRequested(): Promise<void> {
    return this.OnExportRequested();
  }

  /** Closes the workspace export dialog (the dialog performs the export + download itself). */
  public OnExportDialogClosed(_result: ExportDialogResult): void {
    this.ShowExportDialog = false;
    this.ExportDialogConfig = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnExportDialogClosed}. */
  public onExportDialogClosed(_result: ExportDialogResult): void {
    return this.OnExportDialogClosed(_result);
  }

  /**
   * Columns to export: what the active renderer shows on screen (the grid), else the view's saved
   * columns, else the entity fields. The fallbacks apply the grid's own rules, so Cards, Map and
   * Timeline export the columns a grid of this view would show: saved settings are sorted by
   * `orderIndex`, headed by the user's rename, resolved to the entity's field spelling (the export
   * engine reads each row by that key), and dropped when the field no longer exists; fields the
   * user is denied read access to are left out. Each column carries the type the grid gives it, so a
   * date-only field exports as its day (`YYYY-MM-DD`) here as it does from the grid.
   */
  private buildExportColumns(): ExportColumn[] {
    const entity = this._entity;
    if (!entity) {
      return [];
    }
    const onScreen = this.entityViewerRef?.GetExportColumns() ?? [];
    if (onScreen.length > 0) {
      return onScreen;
    }
    const user = this.ProviderToUse?.CurrentUser;
    const denied = user ? entity.GetEffectiveDeniedReadFields(user) : new Set<string>();
    const readable = (f: EntityFieldInfo) => !denied.has(f.Name.trim().toLowerCase());

    const gridCols = this.CurrentGridState?.columnSettings;
    if (gridCols && gridCols.length > 0) {
      const columns: ExportColumn[] = [];
      const sorted = [...gridCols]
        .filter(c => c.hidden !== true)
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
      for (const c of sorted) {
        const field = entity.Fields.find(f => f.Name.toLowerCase() === c.Name.toLowerCase());
        if (field && readable(field)) {
          columns.push({
            name: field.Name,
            displayName: c.userDisplayName || c.DisplayName || field.DisplayNameOrName,
            dataType: ExportColumnTypeForSQLType(field.Type),
          });
        }
      }
      if (columns.length > 0) {
        return columns;
      }
    }
    return entity.Fields
      .filter(f => !f.IsVirtual && readable(f))
      .map(f => ({ name: f.Name, displayName: f.DisplayNameOrName, dataType: ExportColumnTypeForSQLType(f.Type) }));
  }

  private buildExportFileName(): string {
    const viewName = this.CurrentViewEntity?.Name || 'Data';
    return `${this._entity!.Name}_${viewName}_${new Date().toISOString().split('T')[0]}`;
  }

  // ========================================
  // LIFECYCLE
  // ========================================

  /** Initializes the workspace and loads the per-user default grid state and layout preferences. */
  ngOnInit(): void {
    this.masterDetailDiscoverySeen = HasSeenMasterDetailDiscovery();
    this.unsubscribeDiscoverySeen = OnMasterDetailDiscoverySeen(() => {
      this.masterDetailDiscoverySeen = true;
      this.cdr.markForCheck();
    });
    this._initialized = true;
    this.loadPersonalAutoSavePreference();
    const prefs = ReadDataExplorerLayoutPrefs();
    this.loadedLayoutPrefs = prefs;
    this.Density = prefs.density;
    this.DetailWidth = prefs.detailWidth;
    if (this._entity) {
      if (this.CurrentViewEntity && UUIDsEqual(this.CurrentViewEntity.EntityID, this._entity.ID)) {
        this.SelectedViewId = this.CurrentViewEntity.ID ?? null;
        this.CurrentGridState = this.parseViewGridState(this.CurrentViewEntity);
      } else if (!this.CurrentViewEntity) {
        this.CurrentGridState = this.loadUserDefaultGridState();
      }
    }
    this.syncCurrentViewFavoriteState();
  }

  ngOnDestroy(): void {
    this.unsubscribeDiscoverySeen?.();
    this.unsubscribeDiscoverySeen = null;
    this.cancelPendingPersonalAutoSave();
    this.clearJustAskUpdatingState();
    this.destroyCustomDrawerDriver();
    void FlushDataExplorerLayoutPrefs();
  }

  /** Resets all view/selection state when the bound entity changes to a different entity. */
  private resetForEntityChange(): void {
    this.cancelPendingPersonalAutoSave();
    this.CurrentViewEntity = null;
    this.SelectedViewId = null;
    this.IsCurrentViewFavorited = false;
    this.ViewModified = false;
    this.PersonalAutoSaveStatus = 'idle';
    this.selectedRecordId = null;
    this.FilterDialogState = null;
    this.FilterDialogFields = [];
    this.CurrentGridState = this.loadUserDefaultGridState();
    this.resetDraftState();
    this.closeAllDialogs();
    this.cdr.detectChanges();
  }

  /** Closes every dialog/panel — used on entity change. */
  private closeAllDialogs(): void {
    this.IsConfigPanelOpen = false;
    this.ShowQuickSaveDialog = false;
    this.ShowDuplicateDialog = false;
    this.ShowSharedViewWarning = false;
    this.IsFilterDialogOpen = false;
    // A save staged for the previous entity references that entity's fields — it must not
    // surface on the next quick-save against the new one.
    this.clearPendingNewViewState();
  }

  // ========================================
  // VIEW-TYPE SWITCHER (lifted into the toolbar)
  // ========================================

  /**
   * Drive the inner entity-viewer to switch to the chosen view type. The toolbar-level
   * {@link ViewTypeSwitcherComponent} emits the selection; we route it to the viewer's
   * {@link EntityViewerComponent.SelectViewTypeById} (its existing lifecycle: cancelable events
   * + persistence). The viewer's own header switcher is suppressed via Config, so this is the
   * single switcher in the workspace.
   */
  public OnToolbarViewTypeSelected(event: { viewTypeId: string; driverClass: string }): void {
    this.entityViewerRef?.SelectViewTypeById(event.viewTypeId);
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnToolbarViewTypeSelected}. */
  public onToolbarViewTypeSelected(event: { viewTypeId: string; driverClass: string }): void {
    return this.OnToolbarViewTypeSelected(event);
  }

  /**
   * The active view type's `MJ: View Types` row ID, read from the inner viewer for the toolbar
   * switcher's active highlight. Safe to read in the template — it reflects the viewer's own
   * resolved state rather than driving it.
   */
  get ActiveViewTypeId(): string | null {
    return this.entityViewerRef?.ActiveViewTypeId ?? null;
  }

  /**
   * Effective active `MJ: View Types` row ID forwarded to `<mj-view-config-panel>` (falls back to
   * `CurrentViewEntity.ViewTypeID` before the inner viewer finishes resolving).
   */
  get ActiveViewTypeID(): string | null {
    return this.ActiveViewTypeId ?? this.CurrentViewEntity?.ViewTypeID ?? null;
  }

  /**
   * Snapshot of merged per-ViewType configurations forwarded to `<mj-view-config-panel>` when opened.
   */
  public ActiveViewTypeConfigs: Array<{ viewTypeId: string; config: Record<string, unknown> }> = [];

  /** @deprecated Use {@link ActiveViewTypeId}. */
  get activeViewTypeId(): string | null {
    return this.ActiveViewTypeId;
  }

  /**
   * The Config forwarded to the inner viewer. Merges the host-supplied {@link ViewerConfig} but
   * always forces `showViewModeToggle: false` so the view-type switcher appears only once — in the
   * workspace toolbar, not duplicated in the viewer's own header.
   */
  get InnerViewerConfig(): Partial<EntityViewerConfig> {
    return {
      ...(this.ViewerConfig ?? {}),
      showViewModeToggle: false,
      gridDensity: this.ViewerConfig?.gridDensity ?? this.Density,
      gridShowDensitySelector: this.ViewerConfig?.gridShowDensitySelector ?? this.ShowDensitySelector,
      gridRowHeight: this.ViewerConfig?.gridRowHeight ?? GRID_DENSITY_ROW_HEIGHT[this.Density],
      gridAllowCellFocus: this.ViewerConfig?.gridAllowCellFocus ?? this.AllowCellFocus,
      gridEnableInlineEdit: this.ViewerConfig?.gridEnableInlineEdit ?? this.EnableInlineEdit,
      gridShowBulkActionBar: this.ViewerConfig?.gridShowBulkActionBar ?? this.ShowBulkActionBar,
    };
  }

  /** @deprecated Use {@link InnerViewerConfig}. */
  get innerViewerConfig(): Partial<EntityViewerConfig> {
    return this.InnerViewerConfig;
  }

  // ========================================
  // VIEW SELECTION
  // ========================================

  /**
   * Handle a view selection from the selector dropdown. Applies the view's grid state and filter,
   * resets the modified flag, and notifies the host. (Generalized from DataExplorer.onViewSelected.)
   */
  public OnViewSelected(event: ViewSelectedEvent): void {
    this.entityViewerRef?.EnsurePendingChangesSaved();
    this.cancelPendingPersonalAutoSave();
    this.PersonalAutoSaveStatus = 'idle';

    this.CurrentViewEntity = event.View;
    this.SelectedViewId = event.ViewID;
    this.syncCurrentViewFavoriteState();
    this.ViewModified = false;
    this.filterText = '';
    this.FilterDialogState = null;

    if (this._alternateBaseView) {
      this._alternateBaseView = null;
      this.AlternateBaseViewChange.emit(null);
    }

    this.CurrentGridState = event.View
      ? this.parseViewGridState(event.View)
      : this.loadUserDefaultGridState();
    this.resetDraftState();

    this.ViewSelected.emit(event.View);
    this.SelectedViewChange.emit(event.View);
    this.cdr.detectChanges();
  }

  /** Handle an Alternate Base View selection from the selector dropdown or toolbar switcher pill. */
  public OnAlternateBaseViewSelected(abvName: string | null): void {
    this.entityViewerRef?.EnsurePendingChangesSaved();
    this.cancelPendingPersonalAutoSave();
    this.PersonalAutoSaveStatus = 'idle';
    this._alternateBaseView = abvName || null;
    if (this.SelectedViewId || this.CurrentViewEntity) {
      this.CurrentViewEntity = null;
      this.SelectedViewId = null;
      this.IsCurrentViewFavorited = false;
      this.ViewModified = false;
      this.filterText = '';
      this.FilterDialogState = null;
      this.CurrentGridState = this.loadUserDefaultGridState();
      this.resetDraftState();
      this.ViewSelected.emit(null);
      this.SelectedViewChange.emit(null);
    }
    this.DraftState = this.ensureDraftState()?.WithAlternateBaseView(this._alternateBaseView) ?? null;
    this.AlternateBaseViewChange.emit(this._alternateBaseView);
    this.cdr.detectChanges();
  }

  /** Active entity's usable Alternate Base Views (`Entity.AlternateBaseViews.filter(v => v.IsUsable)`). */
  public get UsableAlternateBaseViews(): EntityAlternateBaseViewInfo[] {
    return (this.Entity?.AlternateBaseViews ?? []).filter(v => v.IsUsable);
  }

  /** Dropdown items for the Alternate Base View searchable `<mj-dropdown>`. */
  public get AlternateBaseViewDropdownOptions(): Array<{ Value: string; Label: string }> {
    return [
      { Value: '', Label: 'Default View Source' },
      ...this.UsableAlternateBaseViews.map(abv => ({
        Value: abv.Name,
        Label: abv.EffectiveDisplayName || abv.Name,
      })),
    ];
  }

  /** Handles changes on the workspace toolbar Alternate Base View searchable dropdown. */
  public OnAlternateBaseViewDropdownChanged(value: unknown): void {
    const str = typeof value === 'string' ? value : '';
    this.OnAlternateBaseViewSelected(str ? str : null);
  }

  /** Handles changes on the workspace toolbar Alternate Base View switcher pill. */
  public OnAlternateBaseViewSelectChanged(event: Event): void {
    const value = (event.target as HTMLSelectElement | null)?.value ?? '';
    this.OnAlternateBaseViewSelected(value ? value : null);
  }

  /** @deprecated Use {@link OnViewSelected}. */
  public onViewSelected(event: ViewSelectedEvent): void {
    return this.OnViewSelected(event);
  }

  /** Handle filter text change from the viewer — re-emit so the host can sync its filter box / URL. */
  public OnFilterTextChanged(filterText: string): void {
    this.filterText = filterText;
    this.FilterTextChanged.emit(filterText);
  }

  /** @deprecated Use {@link OnFilterTextChanged}. */
  public onFilterTextChanged(filterText: string): void {
    return this.OnFilterTextChanged(filterText);
  }

  /** Track loaded records so the config panel has sample data, and re-emit the full event. */
  public OnDataLoaded(event: DataLoadedEvent): void {
    this.LoadedRecords = event.records;
    if (this.waitingForJustAskReload) {
      this.clearJustAskUpdatingState();
    }
    this.OnActiveViewTypeResolved();
    this.DataLoaded.emit(event);
  }

  /** @deprecated Use {@link OnDataLoaded}. */
  public onDataLoaded(event: DataLoadedEvent): void {
    return this.OnDataLoaded(event);
  }

  /** Re-emit the inner viewer's filtered-count change for the host. */
  public OnFilteredCountChanged(event: FilteredCountChangedEvent): void {
    this.FilteredCountChanged.emit(event);
  }

  /** @deprecated Use {@link OnFilteredCountChanged}. */
  public onFilteredCountChanged(event: FilteredCountChangedEvent): void {
    return this.OnFilteredCountChanged(event);
  }

  // ========================================
  // RECORD SELECTION / OPENING / NAVIGATION (emit for host)
  // ========================================

  /** Handle a record single-click — track selection, update drawer payload, and re-emit for host. */
  public OnRecordSelected(event: RecordSelectedEvent): void {
    this.selectedRecordId = event.compositeKey.ToConcatenatedString();
    this.SelectedRecord = event.record ?? null;
    if (this.EnableDetailDrawer && this.SelectedRecord) {
      this.DetailPanelOpen = true;
      this.DetailPanelOpenChange.emit(true);
    }
    this.syncDrawerDriver();
    this.RecordSelected.emit(event);
  }

  public OnDensityChanged(density: GridDensityMode): void {
    this.Density = density;
    this.DensityChange.emit(density);
    this.persistWorkspaceLayoutPrefs({ density });
    this.cdr.markForCheck();
  }

  /**
   * Toggles whether the active saved view is favorited in `'DataExplorer.PinnedViews.v1'` via
   * `UserInfoEngine.Instance`. Updates UI optimistically and rolls back cleanly on persistence error.
   */
  public async OnToggleFavoriteView(): Promise<void> {
    const viewId = this.CurrentViewEntity?.ID ?? this.SelectedViewId;
    if (!viewId) {
      return;
    }
    const previousState = this.IsCurrentViewFavorited;
    const favoriteIds = ReadFavoriteViewIdsFromUserSettings();
    const nextState = !favoriteIds.Has(viewId);
    if (nextState) {
      favoriteIds.Add(viewId);
    } else {
      favoriteIds.Delete(viewId);
    }

    this.IsCurrentViewFavorited = nextState;
    this.cdr.detectChanges();

    const saved = await SaveFavoriteViewIdsToUserSettings(favoriteIds);
    if (!saved) {
      this.IsCurrentViewFavorited = previousState;
      this.cdr.detectChanges();
      return;
    }

    this.FavoriteViewToggled.emit({ ViewID: viewId, IsFavorited: nextState });
  }

  private syncCurrentViewFavoriteState(): void {
    const viewId = this.CurrentViewEntity?.ID ?? this.SelectedViewId;
    if (!viewId) {
      this.IsCurrentViewFavorited = false;
      return;
    }
    this.IsCurrentViewFavorited = ReadFavoriteViewIdsFromUserSettings().Has(viewId);
  }

  public OnDetailWidthSaved(width: number): void {
    this.DetailWidth = width;
    this.DetailWidthChange.emit(width);
    this.persistWorkspaceLayoutPrefs({ detailWidth: width });
    this.cdr.markForCheck();
  }

  public OnDetailCollapsedChanged(collapsed: boolean): void {
    const nextOpen = !collapsed;
    if (this.DetailPanelOpen !== nextOpen) {
      this.DetailPanelOpen = nextOpen;
      this.DetailPanelOpenChange.emit(nextOpen);
      this.cdr.markForCheck();
    }
  }

  public OnCloseDetailDrawer(): void {
    this.DetailPanelOpen = false;
    this.DetailPanelOpenChange.emit(false);
    this.cdr.markForCheck();
  }

  public OnDrawerOpenRecord(record: Record<string, unknown>): void {
    if (this._entity) {
      this.OpenRecordRequested.emit({ entity: this._entity, record });
    }
  }

  public OnDrawerOpenForeignKeyRecord(event: OpenForeignKeyRecordEvent): void {
    this.OpenForeignKeyRecordRequested.emit(event);
  }

  public OnDrawerNavigateToRelated(event: NavigateToRelatedEvent): void {
    this.NavigateToRelatedRequested.emit(event);
  }

  public OnDrawerOpenRelatedRecord(event: OpenRelatedRecordEvent): void {
    const targetEntity = this.ProviderToUse?.EntityByName(event.entityName);
    const ck = targetEntity
      ? CompositeKey.FromEntityRecord(targetEntity, event.record)
      : new CompositeKey();
    this.OnOpenRelatedRecordRequested({
      entityName: event.entityName,
      recordKey: ck.HasValue ? ck : event.record,
    });
  }

  public OnNewInStandardFormClicked(): void {
    if (this._entity) {
      this.CreateNewRecordInStandardFormRequested.emit(this._entity);
    }
  }

  private persistWorkspaceLayoutPrefs(partial: Partial<DataExplorerLayoutPrefsV1>): void {
    const base = this.loadedLayoutPrefs ?? ReadDataExplorerLayoutPrefs();
    const updated: DataExplorerLayoutPrefsV1 = {
      ...base,
      ...partial,
      version: 1,
    };
    this.loadedLayoutPrefs = updated;
    WriteDataExplorerLayoutPrefsDebounced(updated);
  }

  private syncDrawerDriver(): void {
    if (!this.IsDrawerVisible || !this.recordDrawerHostVcr) {
      this.destroyCustomDrawerDriver();
      return;
    }

    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseRecordDrawerDriver,
      RECORD_DRAWER_DRIVER_KEY
    );
    const driverClass = registration?.SubClass as Type<BaseRecordDrawerDriver> | undefined;
    if (!driverClass) {
      this.destroyCustomDrawerDriver();
      return;
    }

    if (!this.customDrawerRef || this.customDrawerRef.componentType !== driverClass) {
      this.destroyCustomDrawerDriver();
      this.customDrawerRef = this.recordDrawerHostVcr.createComponent(driverClass);
      const inst = this.customDrawerRef.instance;
      this.customDrawerSubs.push(
        inst.Close.subscribe(() => this.OnCloseDetailDrawer()),
        inst.OpenRecord.subscribe((r) => this.OnDrawerOpenRecord(r)),
        inst.NavigateToRelated.subscribe((nav) => this.OnDrawerNavigateToRelated(nav)),
        inst.OpenRelatedRecord.subscribe((rel) => this.OnDrawerOpenRelatedRecord(rel)),
        inst.OpenForeignKeyRecord.subscribe((fk) => this.OnDrawerOpenForeignKeyRecord(fk)),
        inst.RecordMutated.subscribe((evt) => this.onDrawerRecordMutated(evt.Record))
      );
    }

    const driver = this.customDrawerRef.instance;
    driver.Provider = this.ProviderToUse ?? null;
    driver.Entity = this._entity;
    driver.Record = this.SelectedRecord;
    driver.Records = this.LoadedRecords ?? [];
    this.customDrawerRef.changeDetectorRef.markForCheck();
  }

  private destroyCustomDrawerDriver(): void {
    for (const sub of this.customDrawerSubs) {
      sub.unsubscribe();
    }
    this.customDrawerSubs = [];
    if (this.customDrawerRef) {
      this.customDrawerRef.destroy();
      this.customDrawerRef = null;
    }
  }

  /** @deprecated Use {@link OnRecordSelected}. */
  public onRecordSelected(event: RecordSelectedEvent): void {
    return this.OnRecordSelected(event);
  }

  /** Handle a record open (double-click) — emit for the host to route to the record. */
  public OnRecordOpened(event: RecordOpenedEvent): void {
    if (event.record) {
      this.OpenRecordRequested.emit({ entity: event.entity, record: event.record });
    }
  }

  /** @deprecated Use {@link OnRecordOpened}. */
  public onRecordOpened(event: RecordOpenedEvent): void {
    return this.OnRecordOpened(event);
  }

  /**
   * Handle a plug-in renderer's request (via the inner viewer) to open a related record on a
   * (possibly different) entity — re-emit for the host to route.
   */
  public OnOpenRelatedRecordRequested(nav: ViewRelatedRecordNavigation): void {
    this.OpenRelatedRecordRequested.emit(nav);
  }

  /** @deprecated Use {@link OnOpenRelatedRecordRequested}. */
  public onOpenRelatedRecordRequested(nav: ViewRelatedRecordNavigation): void {
    return this.OnOpenRelatedRecordRequested(nav);
  }

  /**
   * Handle a plug-in renderer's request (via the inner viewer) to create a new record of the
   * current entity (e.g. a grid's "New" button) — re-emit for the host to open the form.
   */
  public OnCreateRecordRequested(): void {
    if (this._entity) {
      this.CreateNewRecordRequested.emit(this._entity);
    }
  }

  /** @deprecated Use {@link OnCreateRecordRequested}. */
  public onCreateRecordRequested(): void {
    return this.OnCreateRecordRequested();
  }

  // ========================================
  // VIEW SELECTOR ACTIONS
  // ========================================

  /** Handle the selector's "open in tab" request — emit for the host to route. */
  public OnOpenInTabRequested(viewId: string): void {
    this.OpenViewInTabRequested.emit(viewId);
  }

  /** @deprecated Use {@link OnOpenInTabRequested}. */
  public onOpenInTabRequested(viewId: string): void {
    return this.OnOpenInTabRequested(viewId);
  }

  /** Handle the selector's "create new record" request — emit for the host. */
  public OnCreateNewRecordRequested(): void {
    if (this._entity) {
      this.CreateNewRecordRequested.emit(this._entity);
    }
  }

  /** @deprecated Use {@link OnCreateNewRecordRequested}. */
  public onCreateNewRecordRequested(): void {
    return this.OnCreateNewRecordRequested();
  }

  /** Handle the selector's "configure view" request — open the config panel. */
  public OnConfigureViewRequested(): void {
    this.DefaultSaveAsNew = false;
    this.syncPendingNewViewFilterState();
    this.refreshActiveViewTypeConfigsSnapshot();
    this.IsConfigPanelOpen = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnConfigureViewRequested}. */
  public onConfigureViewRequested(): void {
    return this.OnConfigureViewRequested();
  }

  // ========================================
  // PROGRAMMATIC GRID CONTROL (passthrough to the inner entity viewer)
  // ========================================
  // Thin public passthroughs so a parent (e.g. the Data Explorer dashboard driving
  // the AI agent) can page/sort the grid and read its live pagination/sort state
  // without reaching into the protected child reference. All return null/false when
  // the viewer isn't mounted yet (e.g. at the home level before an entity is selected).

  /** Live pagination/sort snapshot from the inner viewer, or null when not mounted. */
  public GetGridState(): { CurrentPage: number; PageSize: number; TotalRecords: number; TotalPages: number; Sort: SortState | null } | null {
    const v = this.entityViewerRef;
    if (!v) {
      return null;
    }
    return {
      CurrentPage: v.CurrentPageNumber,
      PageSize: v.CurrentPageSize,
      TotalRecords: v.TotalRecords,
      TotalPages: v.TotalPageCount,
      Sort: v.CurrentSortState,
    };
  }

  /** Navigate to a 1-based page on the inner grid. Returns the page applied, or null. */
  public GoToPage(pageNumber: number): number | null {
    return this.entityViewerRef?.GoToPageNumber(pageNumber) ?? null;
  }

  /** Advance the inner grid to the next page. Returns the new 1-based page, or null. */
  public NextPage(): number | null {
    return this.entityViewerRef?.NextPage() ?? null;
  }

  /** Move the inner grid to the previous page. Returns the new 1-based page, or null. */
  public PreviousPage(): number | null {
    return this.entityViewerRef?.PreviousPage() ?? null;
  }

  /** Set the inner grid's server-side page size (reloads from page 1). Returns the size applied, or null. */
  public SetPageSize(pageSize: number): number | null {
    return this.entityViewerRef?.SetServerPageSize(pageSize) ?? null;
  }

  /** Apply a server-side sort to the inner grid. Returns true when applied, false otherwise. */
  public SetSort(field: string, direction: SortDirection): boolean {
    return this.entityViewerRef?.ApplySort(field, direction) ?? false;
  }

  /**
   * Programmatically select a record in the inner grid — highlights the row and emits
   * {@link RecordSelected} for the host (the no-UI equivalent of a user row-click). Returns
   * false when the viewer isn't mounted or has no entity context. The record must be one of
   * the loaded rows; the host resolves it (e.g. from {@link loadedRecords}).
   */
  public SelectRecord(record: Record<string, unknown>): boolean {
    return this.entityViewerRef?.SelectRecord(record) ?? false;
  }

  /**
   * Export the current view's records via the inner viewer's active renderer. Returns false
   * when the viewer isn't mounted or the active view type doesn't support export. The grid
   * renderer downloads the file itself.
   */
  public async ExportRecords(format?: 'csv' | 'excel' | 'json'): Promise<boolean> {
    return this.entityViewerRef ? this.entityViewerRef.ExportRecords(format) : false;
  }

  /** Handle the selector's "save view" request — open the config panel in the requested mode. */
  public OnSaveViewRequested(event: SaveViewRequestedEvent): void {
    this.DefaultSaveAsNew = event.SaveAsNew || false;
    this.syncPendingNewViewFilterState();
    this.refreshActiveViewTypeConfigsSnapshot();
    this.IsConfigPanelOpen = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnSaveViewRequested}. */
  public onSaveViewRequested(event: SaveViewRequestedEvent): void {
    return this.OnSaveViewRequested(event);
  }

  // ========================================
  // CONFIG PANEL
  // ========================================

  /** Close the config panel and clear any pending new-view carry-over state. */
  public OnCloseConfigPanel(): void {
    this.IsConfigPanelOpen = false;
    this.clearPendingNewViewState();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnCloseConfigPanel}. */
  public onCloseConfigPanel(): void {
    return this.OnCloseConfigPanel();
  }

  /**
   * Handle the config panel switching from "Save as New Named View" to "Personal Default Layout".
   * Exits the new-view flow inside the open Studio session while deferring view deselection and
   * `ViewSelected(null)` emission until the user commits "Save Default Layout" — so cancelling
   * the Studio preserves the previously selected view, grid rows, and host URL deep link (#6037).
   */
  public OnSwitchToDefaultLayout(): void {
    this.DefaultSaveAsNew = false;
    this.PendingNewViewAlternateBaseView = null;
    this.cdr.detectChanges();
  }

  /**
   * Commit deselection of any active saved view or ad-hoc alternate base view when saving the
   * user's Personal Default Layout (#6037).
   */
  private deselectActiveViewForDefaultLayout(): void {
    this.DefaultSaveAsNew = false;
    this.PendingNewViewAlternateBaseView = null;
    if (this._alternateBaseView) {
      this._alternateBaseView = null;
      this.AlternateBaseViewChange.emit(null);
    }
    if (this.CurrentViewEntity || this.SelectedViewId) {
      this.CurrentViewEntity = null;
      this.SelectedViewId = null;
      this.IsCurrentViewFavorited = false;
      this.ViewModified = false;
      this.ViewSelected.emit(null);
      this.SelectedViewChange.emit(null);
    }
  }

  /** Reset the carry-over state used when continuing a new-view flow into the config panel. */
  private clearPendingNewViewState(): void {
    this.PendingNewViewName = '';
    this.PendingNewViewDescription = '';
    this.PendingNewViewIsShared = false;
    this.PendingNewViewFilterState = null;
    this.PendingNewViewSmartFilterEnabled = false;
    this.PendingNewViewSmartFilterPrompt = '';
    this.PendingNewViewAlternateBaseView = null;
    this.DefaultSaveAsNew = false;
    this.pendingDefaultViewSave = null;
    this.QuickSaveSuggestedName = '';
  }

  // ----- Filter dialog -----

  /** Open the full-width filter dialog from the config panel's request. */
  public OnOpenFilterDialogRequest(event: { filterState: CompositeFilterDescriptor; filterFields: FilterFieldInfo[] }): void {
    this.FilterDialogState = event.filterState;
    this.FilterDialogFields = event.filterFields;
    this.IsFilterDialogOpen = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnOpenFilterDialogRequest}. */
  public onOpenFilterDialogRequest(event: { filterState: CompositeFilterDescriptor; filterFields: FilterFieldInfo[] }): void {
    return this.OnOpenFilterDialogRequest(event);
  }

  /** Close the filter dialog. */
  public OnCloseFilterDialog(): void {
    this.IsFilterDialogOpen = false;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnCloseFilterDialog}. */
  public onCloseFilterDialog(): void {
    return this.OnCloseFilterDialog();
  }

  /** Apply a filter from the dialog — updates both config-panel state and workspace draft pills. */
  public OnFilterApplied(filter: CompositeFilterDescriptor): void {
    this.FilterDialogState = filter;
    this.IsFilterDialogOpen = false;
    this.DraftSmartFilterPreview = null;
    this.SupersededCustomOrSmartFilter = Boolean(
      this.CurrentViewEntity?.SmartFilterEnabled || this.CurrentViewEntity?.CustomWhereClause
    );
    const base = this.ensureDraftState();
    this.DraftState = base ? base.WithFilter(filter) : null;
    this.recordDraftEdit();
    this.ViewModified = this.HasAnyDraftChanges;
    if (this.ViewModified) {
      this.schedulePersonalAutoSave('immediate');
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnFilterApplied}. */
  public onFilterApplied(filter: CompositeFilterDescriptor): void {
    return this.OnFilterApplied(filter);
  }

  // ----- Phase 3 Filter Pill Bar & AI Smart Filter Preview state -----

  public get ActiveDraftFilter(): CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null {
    if (this.DraftState) {
      return this.DraftState.DraftFilter;
    }
    return this.parseSavedViewFilterState();
  }

  public get EffectiveSmartFilterEnabled(): boolean {
    if (this.DraftSmartFilterPreview) {
      return true;
    }
    if (this.SupersededCustomOrSmartFilter) {
      return false;
    }
    return Boolean(this.CurrentViewEntity?.SmartFilterEnabled);
  }

  public get EffectiveSmartFilterPrompt(): string {
    if (this.DraftSmartFilterPreview) {
      return this.DraftSmartFilterPreview.SmartFilterPrompt?.trim() || this.DraftSmartFilterPreview.Prompt;
    }
    if (this.SupersededCustomOrSmartFilter) {
      return '';
    }
    return this.CurrentViewEntity?.SmartFilterPrompt ?? '';
  }

  public get EffectiveCustomWhereClause(): boolean {
    if (this.DraftSmartFilterPreview || this.SupersededCustomOrSmartFilter) {
      return false;
    }
    return Boolean(this.CurrentViewEntity?.CustomWhereClause);
  }

  public get UserCanEditCurrentView(): boolean {
    return Boolean(this.CurrentViewEntity?.UserCanEdit);
  }

  public get HasSavedViewSelected(): boolean {
    return Boolean(this.CurrentViewEntity);
  }

  /** User preference persisted in `UserInfoEngine` (`mj.view.autoSavePersonalViews`, default ON). */
  public AutoSavePersonalViews: boolean = true;

  /** Calm inline status for personal saved-view Auto-Save (`idle` | `saving` | `saved` | `error`). */
  public PersonalAutoSaveStatus: 'idle' | 'saving' | 'saved' | 'error' = 'idle';
  private personalAutoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private personalAutoSaveSavedResetTimer: ReturnType<typeof setTimeout> | null = null;
  private personalAutoSaveInFlight: boolean = false;
  private personalAutoSaveQueued: boolean = false;
  private activePersonalAutoSavePromise: Promise<void> | null = null;
  private viewEditGeneration: number = 0;

  /** True when the active view is a personal, editable, unshared saved view eligible for Auto-Save. */
  public get IsPersonalUnsharedSavedView(): boolean {
    return Boolean(
      this.AutoSaveView &&
      this.CurrentViewEntity &&
      this.UserCanEditCurrentView &&
      !this.CurrentViewEntity.IsShared
    );
  }

  /** True when changes on the active view auto-save automatically (personal unshared view + toggle ON). */
  public get IsPersonalAutoSaveActive(): boolean {
    return this.IsPersonalUnsharedSavedView && this.AutoSavePersonalViews;
  }

  /** Suppresses the noisy manual Save/Discard banner while personal Auto-Save is active and healthy. */
  public get ShowManualDraftBanner(): boolean {
    if (!this.HasAnyDraftChanges) {
      return false;
    }
    return !this.IsPersonalAutoSaveActive || this.PersonalAutoSaveStatus === 'error';
  }

  /** Suppresses the view-selector modified dot while personal Auto-Save is active and healthy. */
  public get ShowViewModifiedIndicator(): boolean {
    return this.ViewModified && (!this.IsPersonalAutoSaveActive || this.PersonalAutoSaveStatus === 'error');
  }

  /** Persists the user's Auto-Save preference and immediately flushes pending changes when turned ON. */
  public OnAutoSavePersonalViewsChanged(enabled: boolean): void {
    const next = Boolean(enabled);
    this.AutoSavePersonalViews = next;
    try {
      const serialized = next ? 'true' : 'false';
      if (typeof UserInfoEngine.Instance.SetSetting === 'function') {
        void UserInfoEngine.Instance.SetSetting(PERSONAL_VIEW_AUTO_SAVE_SETTING_KEY, serialized);
      } else {
        UserInfoEngine.Instance.SetSettingDebounced(PERSONAL_VIEW_AUTO_SAVE_SETTING_KEY, serialized);
      }
    } catch {
      // Safe fallback in unit tests without UserInfoEngine
    }
    if (next) {
      this.PersonalAutoSaveStatus = 'idle';
      if (this.HasAnyDraftChanges && this.IsPersonalUnsharedSavedView) {
        this.schedulePersonalAutoSave('immediate');
      }
    } else {
      this.cancelPendingPersonalAutoSave();
      this.PersonalAutoSaveStatus = 'idle';
    }
    this.cdr.detectChanges();
  }

  private loadPersonalAutoSavePreference(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(PERSONAL_VIEW_AUTO_SAVE_SETTING_KEY);
      if (typeof raw === 'string' && raw.trim().toLowerCase() === 'false') {
        this.AutoSavePersonalViews = false;
        return;
      }
    } catch {
      // Default ON in unit tests without UserInfoEngine
    }
    this.AutoSavePersonalViews = true;
  }

  private recordDraftEdit(): void {
    this.viewEditGeneration++;
    if (this.personalAutoSaveSavedResetTimer) {
      clearTimeout(this.personalAutoSaveSavedResetTimer);
      this.personalAutoSaveSavedResetTimer = null;
    }
    if (this.PersonalAutoSaveStatus === 'saved') {
      this.PersonalAutoSaveStatus = 'idle';
    }
  }

  private cancelPendingPersonalAutoSave(): void {
    if (this.personalAutoSaveTimer) {
      clearTimeout(this.personalAutoSaveTimer);
      this.personalAutoSaveTimer = null;
    }
    if (this.personalAutoSaveSavedResetTimer) {
      clearTimeout(this.personalAutoSaveSavedResetTimer);
      this.personalAutoSaveSavedResetTimer = null;
    }
    if (this.PersonalAutoSaveStatus === 'saved') {
      this.PersonalAutoSaveStatus = 'idle';
    }
    this.personalAutoSaveQueued = false;
  }

  private async waitForActivePersonalAutoSave(): Promise<void> {
    const inflight = this.activePersonalAutoSavePromise;
    if (inflight) {
      try {
        await inflight;
      } catch {
        // Auto-save updates its own status on error; allow manual save/discard to proceed cleanly.
      }
    }
  }

  private schedulePersonalAutoSave(mode: 'immediate' | 'debounced'): void {
    if (this.IsSavingView || !this.IsPersonalAutoSaveActive || !this.CurrentViewEntity) {
      return;
    }
    if (this.personalAutoSaveSavedResetTimer) {
      clearTimeout(this.personalAutoSaveSavedResetTimer);
      this.personalAutoSaveSavedResetTimer = null;
    }
    if (this.PersonalAutoSaveStatus === 'saved') {
      this.PersonalAutoSaveStatus = 'idle';
    }
    if (mode === 'immediate') {
      if (this.personalAutoSaveTimer) {
        clearTimeout(this.personalAutoSaveTimer);
        this.personalAutoSaveTimer = null;
      }
      void this.runPersonalAutoSave();
      return;
    }
    if (this.personalAutoSaveTimer) {
      clearTimeout(this.personalAutoSaveTimer);
    }
    this.personalAutoSaveTimer = setTimeout(() => {
      this.personalAutoSaveTimer = null;
      void this.runPersonalAutoSave();
    }, PERSONAL_VIEW_AUTO_SAVE_DEBOUNCE_MS);
  }

  private async runPersonalAutoSave(): Promise<void> {
    if (this.IsSavingView || !this.IsPersonalAutoSaveActive || !this.CurrentViewEntity) {
      return;
    }
    if (this.personalAutoSaveInFlight) {
      this.personalAutoSaveQueued = true;
      return;
    }

    const targetView = this.CurrentViewEntity;
    const targetViewId = targetView.ID;
    const capturedEditGeneration = this.viewEditGeneration;
    const preservedPrompt = this.LastJustAskPrompt;
    const preservedExplanation = this.LastJustAskExplanation;

    let resolveActive!: () => void;
    const activePromise = new Promise<void>((resolve) => {
      resolveActive = resolve;
    });
    this.activePersonalAutoSavePromise = activePromise;
    this.personalAutoSaveInFlight = true;
    this.personalAutoSaveQueued = false;
    this.PersonalAutoSaveStatus = 'saving';
    this.cdr.detectChanges();

    try {
      const viewSaveEvent = this.buildQuickSaveViewSaveEvent({
        Name: targetView.Name,
        Description: targetView.Description ?? '',
        IsShared: false,
        SaveAsNew: false,
      });
      const saved = await this.persistExistingView(viewSaveEvent, {
        fromAutoSave: true,
        capturedEditGeneration,
      });

      // Guard against the user switching views while Save() was in flight.
      if (!this.CurrentViewEntity || !UUIDsEqual(this.CurrentViewEntity.ID, targetViewId)) {
        return;
      }

      if (saved) {
        const hasNewerEdits =
          this.personalAutoSaveQueued ||
          this.personalAutoSaveTimer !== null ||
          this.viewEditGeneration !== capturedEditGeneration;
        if (hasNewerEdits || !this.IsPersonalAutoSaveActive) {
          if (!this.personalAutoSaveQueued || !this.IsPersonalAutoSaveActive) {
            this.PersonalAutoSaveStatus = 'idle';
          }
        } else {
          // Preserve the Just Ask explanation badge so it doesn't vanish right after an automatic save.
          if (preservedPrompt && !this.LastJustAskPrompt) {
            this.LastJustAskPrompt = preservedPrompt;
            this.LastJustAskExplanation = preservedExplanation;
          }
          this.PersonalAutoSaveStatus = 'saved';
          this.personalAutoSaveSavedResetTimer = setTimeout(() => {
            this.personalAutoSaveSavedResetTimer = null;
            if (this.PersonalAutoSaveStatus === 'saved') {
              this.PersonalAutoSaveStatus = 'idle';
              this.cdr.markForCheck();
            }
          }, PERSONAL_VIEW_AUTO_SAVE_SAVED_BADGE_MS);
        }
      } else {
        this.PersonalAutoSaveStatus = 'error';
      }
    } catch {
      if (this.CurrentViewEntity && UUIDsEqual(this.CurrentViewEntity.ID, targetViewId)) {
        this.PersonalAutoSaveStatus = 'error';
      }
    } finally {
      this.personalAutoSaveInFlight = false;
      if (this.activePersonalAutoSavePromise === activePromise) {
        this.activePersonalAutoSavePromise = null;
      }
      resolveActive();
      this.cdr.detectChanges();
      if (
        this.personalAutoSaveQueued &&
        !this.IsSavingView &&
        this.IsPersonalAutoSaveActive &&
        this.CurrentViewEntity &&
        UUIDsEqual(this.CurrentViewEntity.ID, targetViewId)
      ) {
        this.personalAutoSaveQueued = false;
        void this.runPersonalAutoSave();
      }
    }
  }

  /** Leaving a view can reset drafts or cancel pending autosaves. Guard agent-initiated navigation. */
  public get HasPendingViewChanges(): boolean {
    return this.HasAnyDraftChanges || !!this.CurrentViewEntity?.Dirty || this.IsSavingView ||
      !!this.personalAutoSaveTimer || this.personalAutoSaveQueued || this.personalAutoSaveInFlight;
  }

  public get HasAnyDraftChanges(): boolean {
    return Boolean(
      this.ViewModified ||
      this.DraftState?.HasDraftChanges ||
      this.DraftSmartFilterPreview !== null ||
      this.SupersededCustomOrSmartFilter
    );
  }

  /** True when live workspace draft filters (Just Ask preview, pill edits, or clear) override saved ViewEntity filters. */
  public get HasDraftFilterOverrides(): boolean {
    return Boolean(
      this.DraftSmartFilterPreview !== null ||
      this.DraftState?.HasFilterChanges ||
      this.SupersededCustomOrSmartFilter
    );
  }

  /** Active draft structured filter for View Studio override binding (null when cleared or unchanged). */
  public get ActiveDraftCompositeFilter(): CompositeFilterDescriptor | null {
    if (this.DraftState?.HasFilterChanges) {
      return this.DraftState.DraftFilter as CompositeFilterDescriptor | null;
    }
    return null;
  }

  public get OverrideFilterStateForViewer(): CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null | undefined {
    if (this.DraftSmartFilterPreview) {
      return null;
    }
    if (this.DraftState?.HasFilterChanges) {
      return this.DraftState.DraftFilter;
    }
    return undefined;
  }

  public get OverrideWhereClauseForViewer(): string | undefined {
    if (this.DraftSmartFilterPreview && this.DraftSmartFilterPreview.WhereClause.trim().length > 0) {
      return this.DraftSmartFilterPreview.WhereClause;
    }
    if (this.DraftState?.HasFilterChanges) {
      return '';
    }
    if (this.SupersededCustomOrSmartFilter) {
      return '';
    }
    return undefined;
  }

  /**
   * True when the workspace is explicitly superseding/clearing a saved view's `WhereClause`
   * (including Smart Filter or Custom SQL views) rather than ANDing draft filters onto it.
   */
  public get ReplaceViewWhereClauseForViewer(): boolean {
    return Boolean(this.DraftSmartFilterPreview || this.SupersededCustomOrSmartFilter);
  }

  public OnOpenFilterDialogFromPillBar(): void {
    const active = this.ActiveDraftFilter;
    this.FilterDialogState = active && Array.isArray(active.filters)
      ? (JSON.parse(JSON.stringify(active)) as CompositeFilterDescriptor)
      : { logic: 'and', filters: [] };
    this.FilterDialogFields = [];
    this.IsFilterDialogOpen = true;
    this.cdr.detectChanges();
  }

  public OnFilterPillChanged(updated: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null): void {
    this.FilterDialogState = null;
    this.DraftSmartFilterPreview = null;
    if (this.CurrentViewEntity?.SmartFilterEnabled || this.CurrentViewEntity?.CustomWhereClause) {
      this.SupersededCustomOrSmartFilter = true;
    }
    const base = this.ensureDraftState();
    this.DraftState = base ? base.WithFilter(updated) : null;
    this.recordDraftEdit();
    this.ViewModified = this.HasAnyDraftChanges;
    if (this.ViewModified) {
      this.schedulePersonalAutoSave('immediate');
    }
    const hasRemainingFilters = Boolean(updated && Array.isArray(updated.filters) && updated.filters.length > 0);
    if (!hasRemainingFilters) {
      this.LastJustAskPrompt = '';
      this.LastJustAskExplanation = '';
      this.restorePreDrilldownViewTypeIfNeeded();
    }
    this.cdr.detectChanges();
  }

  public OnClearAllFilterPills(): void {
    this.FilterDialogState = null;
    this.DraftSmartFilterPreview = null;
    this.LastJustAskPrompt = '';
    this.LastJustAskExplanation = '';
    this.SupersededCustomOrSmartFilter = Boolean(
      this.CurrentViewEntity?.SmartFilterEnabled || this.CurrentViewEntity?.CustomWhereClause
    );
    const base = this.ensureDraftState();
    this.DraftState = base ? base.WithFilter(null) : null;
    this.recordDraftEdit();
    this.ViewModified = this.HasAnyDraftChanges;
    if (this.ViewModified) {
      this.schedulePersonalAutoSave('immediate');
    }
    this.restorePreDrilldownViewTypeIfNeeded();
    this.cdr.detectChanges();
  }

  private restorePreDrilldownViewTypeIfNeeded(): void {
    const restoreKey = this.preDrilldownViewTypeKey;
    if (!restoreKey) return;
    this.preDrilldownViewTypeKey = null;
    this.entityViewerRef?.SelectViewTypeByName(restoreKey);
  }

  public OnClearCustomOrSmartFilter(): void {
    this.FilterDialogState = null;
    this.DraftSmartFilterPreview = null;
    this.LastJustAskPrompt = '';
    this.LastJustAskExplanation = '';
    this.SupersededCustomOrSmartFilter = true;
    this.recordDraftEdit();
    this.ViewModified = this.HasAnyDraftChanges;
    if (this.ViewModified) {
      this.schedulePersonalAutoSave('immediate');
    }
    this.cdr.detectChanges();
  }

  /** True while a Just Ask AI request is executing or waiting for the updated view to render. */
  public IsJustAskUpdating: boolean = false;
  private isJustAskGenerating: boolean = false;
  private waitingForJustAskReload: boolean = false;
  private justAskOverlayFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  public OnJustAskGeneratingChanged(generating: boolean): void {
    this.isJustAskGenerating = generating;
    if (generating) {
      this.IsJustAskUpdating = true;
      this.scheduleJustAskOverlayFallback();
    } else if (!this.waitingForJustAskReload) {
      this.clearJustAskUpdatingState();
    }
    this.cdr.detectChanges();
  }

  /** Remembers the analytical view type (e.g. Chart, Pivot, Map) active before opening a Grid drilldown filter. */
  private preDrilldownViewTypeKey: string | null = null;

  public OnDrilldownToGridRequested(request: ViewDrilldownFilterRequest): void {
    const composite = this.buildDrilldownCompositeFilter(request);
    if (!composite) {
      return;
    }
    const prevKey = this.entityViewerRef?.ActiveViewTypeKey ?? null;
    if (prevKey && prevKey.trim().toLowerCase() !== 'grid') {
      this.preDrilldownViewTypeKey = prevKey;
    }
    this.OnFilterPillChanged(composite);
    this.entityViewerRef?.SelectViewTypeByName('Grid');
    this.cdr.detectChanges();
  }

  private buildDrilldownCompositeFilter(request: ViewDrilldownFilterRequest): CompositeFilterDescriptor | null {
    const rawFilters = Array.isArray(request?.Filters) ? request.Filters : [];
    const dateRanges = Array.isArray(request?.DateRanges) ? request.DateRanges : [];
    if (!request || (rawFilters.length === 0 && dateRanges.length === 0)) {
      return null;
    }

    const filters: CompositeFilterDescriptor['filters'] = [];
    const rangeFields = new Set(dateRanges.map((r) => r.Field.trim().toLowerCase()));

    for (const f of rawFilters) {
      if (f.StartDate && f.EndExclusiveDate) {
        if (!rangeFields.has(f.Field.trim().toLowerCase())) {
          this.appendDateRangeFilter(filters, {
            Field: f.Field,
            StartDate: f.StartDate,
            EndExclusiveDate: f.EndExclusiveDate,
          });
        }
        continue;
      }
      if (Array.isArray(f.ExcludeValues) && f.ExcludeValues.length > 0) {
        const hasNegatedDateRange = dateRanges.some(
          (r) => r.Negate && r.Field.trim().toLowerCase() === f.Field.trim().toLowerCase()
        );
        for (const excluded of f.ExcludeValues) {
          const isBlankExcluded = excluded === '(Blank)';
          if (!isBlankExcluded && hasNegatedDateRange) {
            // Date-bucketed "Other" exclusions are expressed as negated DateRanges below.
            continue;
          }
          filters.push({
            field: f.Field,
            operator: isBlankExcluded ? 'isnotnull' : 'neq',
            value: isBlankExcluded ? null : excluded,
          });
        }
      } else if (!f.IsBlank && rangeFields.has(f.Field.trim().toLowerCase())) {
        // Handled as half-open [StartDate, EndExclusiveDate) bounds via DateRanges below.
        continue;
      } else {
        filters.push({
          field: f.Field,
          operator: f.IsBlank || f.Value === null || f.Value === undefined ? 'isnull' : 'eq',
          value: f.IsBlank ? null : f.Value,
        });
      }
    }

    for (const range of dateRanges) {
      this.appendDateRangeFilter(filters, range);
    }

    return filters.length > 0 ? { logic: 'and', filters } : null;
  }

  private appendDateRangeFilter(
    filters: CompositeFilterDescriptor['filters'],
    range: ViewDrilldownDateRange
  ): void {
    if (!range.Field || !range.StartDate || !range.EndExclusiveDate) {
      return;
    }
    if (range.Negate) {
      filters.push({
        logic: 'or',
        filters: [
          { field: range.Field, operator: 'lt', value: range.StartDate },
          { field: range.Field, operator: 'gte', value: range.EndExclusiveDate },
        ],
      });
      return;
    }
    filters.push({ field: range.Field, operator: 'gte', value: range.StartDate });
    filters.push({ field: range.Field, operator: 'lt', value: range.EndExclusiveDate });
  }

  public get CurrentJustAskColumns(): string[] {
    const entity = this._entity;
    if (!entity) {
      return [];
    }
    const gridCols = this.CurrentGridState?.columnSettings;
    if (gridCols && gridCols.length > 0) {
      const visible = [...gridCols]
        .filter((c) => c.hidden !== true && Boolean(c.Name))
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
        .map((c) => c.Name);
      if (visible.length > 0) {
        return visible;
      }
    }
    const onScreen = this.entityViewerRef?.GetExportColumns() ?? [];
    if (onScreen.length > 0) {
      return onScreen.map((c) => c.name);
    }
    const user = this.ProviderToUse?.CurrentUser;
    const denied = user ? entity.GetEffectiveDeniedReadFields(user) : new Set<string>();
    const readable = (f: EntityFieldInfo) => !denied.has(f.Name.trim().toLowerCase());
    let defaultFields = entity.Fields.filter((f) => ColumnLayoutCore.ShouldShowField(f) && readable(f));
    if (defaultFields.length === 0) {
      defaultFields = ColumnLayoutCore.GetDefaultFieldsFallback(entity).filter(readable);
    }
    return ColumnLayoutCore.SortFieldsByImportance(defaultFields).map((f) => f.Name);
  }

  public get CurrentJustAskOrderBy(): string {
    const sortSettings = this.CurrentGridState?.sortSettings;
    if (sortSettings && sortSettings.length > 0) {
      return sortSettings
        .filter((s) => Boolean(s.field))
        .map((s) => `${s.field} ${(s.dir || 'asc').toUpperCase()}`)
        .join(', ');
    }
    const liveSort = this.entityViewerRef?.CurrentSortState;
    if (liveSort?.field && liveSort.direction) {
      return `${liveSort.field} ${liveSort.direction.toUpperCase()}`;
    }
    return this.CurrentViewEntity?.OrderByClause?.trim() ?? '';
  }

  public get CurrentJustAskViewType(): string {
    const opt = this.entityViewerRef?.ActiveViewTypeOption;
    if (!opt) {
      return 'Grid';
    }
    return opt.label || opt.key || 'Grid';
  }

  public get CurrentJustAskWhereClause(): string {
    if (this.DraftSmartFilterPreview?.WhereClause?.trim()) {
      return this.DraftSmartFilterPreview.WhereClause.trim();
    }
    if (!this.SupersededCustomOrSmartFilter && this.CurrentViewEntity?.WhereClause?.trim()) {
      return this.CurrentViewEntity.WhereClause.trim();
    }
    return '';
  }

  public OnAiFilterPreviewGenerated(preview: AiFilterPreviewGeneratedEvent): void {
    this.LastJustAskPrompt = preview.Prompt;
    this.LastJustAskExplanation = preview.UserExplanation;
    this.recordDraftEdit();
    this.ViewModified = true;

    const hasFilterChange = preview.HasWhereClauseChange ?? Boolean(preview.WhereClause?.trim());
    const clearedFilter = preview.ClearFilter === true;
    const appliedNewWhere = !clearedFilter && hasFilterChange && Boolean(preview.WhereClause?.trim());

    if (clearedFilter) {
      this.FilterDialogState = null;
      this.DraftSmartFilterPreview = null;
      this.SupersededCustomOrSmartFilter = true;
      const base = this.ensureDraftState();
      this.DraftState = base ? base.WithFilter(null) : null;
    } else if (appliedNewWhere) {
      this.FilterDialogState = null;
      this.DraftSmartFilterPreview = preview;
      this.SupersededCustomOrSmartFilter = false;
    }

    const parsedSort = preview.OrderBy?.trim() ? this.parseJustAskOrderBy(preview.OrderBy) : [];
    const hasColumnMutation = Boolean(
      (preview.Columns && preview.Columns.length > 0) ||
      (preview.AddColumns && preview.AddColumns.length > 0) ||
      (preview.RemoveColumns && preview.RemoveColumns.length > 0)
    );

    let addedNewColumns = false;
    if (parsedSort.length > 0 || hasColumnMutation) {
      addedNewColumns = this.applyJustAskGridState(preview, parsedSort);
    }

    const filterWillReload = clearedFilter || appliedNewWhere;
    const sortWillReload = parsedSort.length > 0;
    const columnsNeedReload = addedNewColumns && !filterWillReload && !sortWillReload;

    if (filterWillReload || sortWillReload || columnsNeedReload) {
      this.waitingForJustAskReload = true;
      this.IsJustAskUpdating = true;
      this.scheduleJustAskOverlayFallback();
    } else {
      this.clearJustAskUpdatingState();
    }

    if (sortWillReload) {
      const primary = parsedSort[0];
      this.entityViewerRef?.ApplySort(primary.field, primary.dir);
    } else if (columnsNeedReload) {
      void this.entityViewerRef?.LoadData();
    }

    if (preview.ViewTypeName || preview.GroupByField || preview.ViewTypeConfigJson) {
      const targetViewType = preview.ViewTypeName || this.resolveTargetViewTypeForJustAsk(preview);
      const configPatch = this.buildJustAskViewTypeConfigPatch(
        targetViewType,
        preview.GroupByField,
        preview.ViewTypeConfigJson
      );
      if (targetViewType) {
        this.entityViewerRef?.SelectViewTypeByName(targetViewType, configPatch, { persist: false });
      }
    }

    this.schedulePersonalAutoSave('immediate');
    this.cdr.detectChanges();
  }

  public OnAiFilterPreviewCleared(): void {
    this.FilterDialogState = null;
    this.DraftSmartFilterPreview = null;
    this.LastJustAskPrompt = '';
    this.LastJustAskExplanation = '';
    this.clearJustAskUpdatingState();
    this.recordDraftEdit();
    this.ViewModified = this.HasAnyDraftChanges;
    if (this.ViewModified) {
      this.schedulePersonalAutoSave('immediate');
    }
    this.cdr.detectChanges();
  }

  /**
   * Applies Just Ask sort and column mutations (`Columns`, `AddColumns`, `RemoveColumns`) to
   * `CurrentGridState`. Returns true when at least one previously hidden column was made visible
   * (so the caller can reload rows with the newly visible column included in the SELECT projection).
   */
  private applyJustAskGridState(
    preview: AiFilterPreviewGeneratedEvent,
    parsedSort: MJUserViewEntity_IGridSortSetting[]
  ): boolean {
    const existing: ViewGridState = this.CurrentGridState ? { ...this.CurrentGridState } : {};
    const updated: ViewGridState = { ...existing };

    if (parsedSort.length > 0) {
      updated.sortSettings = parsedSort;
    }

    const hasColumns = Boolean(preview.Columns?.length);
    const hasAdd = Boolean(preview.AddColumns?.length);
    const hasRemove = Boolean(preview.RemoveColumns?.length);

    let addedNewColumns = false;
    if ((hasColumns || hasAdd || hasRemove) && this._entity) {
      const currentVisible = this.CurrentJustAskColumns;
      const currentVisibleLower = new Set(currentVisible.map((c) => c.toLowerCase()));
      const nextVisible = this.computeNextVisibleColumns(currentVisible, preview);

      addedNewColumns = nextVisible.some((col) => !currentVisibleLower.has(col.toLowerCase()));
      updated.columnSettings = this.buildColumnSettingsFromVisibleList(nextVisible, existing.columnSettings ?? []);
    }

    this.CurrentGridState = updated;
    return addedNewColumns;
  }

  private computeNextVisibleColumns(
    currentVisible: string[],
    preview: AiFilterPreviewGeneratedEvent
  ): string[] {
    if (preview.Columns && preview.Columns.length > 0) {
      return [...preview.Columns];
    }

    const next = [...currentVisible];
    const seenLower = new Set(next.map((c) => c.toLowerCase()));

    if (preview.AddColumns && preview.AddColumns.length > 0) {
      for (const col of preview.AddColumns) {
        const lower = col.toLowerCase();
        if (!seenLower.has(lower)) {
          seenLower.add(lower);
          next.push(col);
        }
      }
    }

    if (preview.RemoveColumns && preview.RemoveColumns.length > 0) {
      const removeLower = new Set(preview.RemoveColumns.map((c) => c.toLowerCase()));
      const filtered = next.filter((c) => !removeLower.has(c.toLowerCase()));
      if (filtered.length > 0) {
        return filtered;
      }
    }

    return next;
  }

  private buildColumnSettingsFromVisibleList(
    visibleColumns: string[],
    existingSettings: MJUserViewEntity_IGridColumnSetting[]
  ): MJUserViewEntity_IGridColumnSetting[] {
    const entity = this._entity;
    if (!entity) {
      return existingSettings;
    }
    const requestedLower = new Set(visibleColumns.map((c) => c.toLowerCase()));
    const existingByName = new Map<string, MJUserViewEntity_IGridColumnSetting>();
    for (const col of existingSettings) {
      if (col.Name) {
        existingByName.set(col.Name.toLowerCase(), col);
      }
    }

    const nextCols: MJUserViewEntity_IGridColumnSetting[] = [];
    visibleColumns.forEach((colName, idx) => {
      const entityField = entity.Fields.find((f) => f.Name.toLowerCase() === colName.toLowerCase());
      const canonicalName = entityField?.Name ?? colName;
      const prev = existingByName.get(canonicalName.toLowerCase());
      nextCols.push({
        ID: prev?.ID ?? entityField?.ID,
        Name: canonicalName,
        DisplayName: prev?.DisplayName ?? entityField?.DisplayNameOrName ?? canonicalName,
        hidden: false,
        orderIndex: idx,
        ...(prev?.width ? { width: prev.width } : {}),
      });
    });

    // Keep remaining fields hidden so the user can still re-enable them in the column chooser
    let hiddenIndex = nextCols.length;
    for (const field of entity.Fields) {
      if (!requestedLower.has(field.Name.toLowerCase())) {
        const prev = existingByName.get(field.Name.toLowerCase());
        nextCols.push({
          ID: prev?.ID ?? field.ID,
          Name: field.Name,
          DisplayName: prev?.DisplayName ?? field.DisplayNameOrName,
          hidden: true,
          orderIndex: hiddenIndex++,
          ...(prev?.width ? { width: prev.width } : {}),
        });
      }
    }
    return nextCols;
  }

  private parseJustAskOrderBy(orderBy: string): MJUserViewEntity_IGridSortSetting[] {
    const items: MJUserViewEntity_IGridSortSetting[] = [];
    for (const part of orderBy.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) {
        continue;
      }
      const match = trimmed.match(/^\[?([A-Za-z0-9_]+)\]?(?:\s+(ASC|DESC))?$/i);
      if (match) {
        items.push({
          field: match[1],
          dir: (match[2]?.toLowerCase() === 'desc' ? 'desc' : 'asc'),
        });
      }
    }
    return items;
  }

  private resolveTargetViewTypeForJustAsk(preview: AiFilterPreviewGeneratedEvent): string {
    if (preview.ViewTypeConfigJson && !preview.GroupByField) {
      return this.CurrentJustAskViewType || 'Grid';
    }
    const currentLower = this.CurrentJustAskViewType.toLowerCase();
    if (
      currentLower.includes('chart') ||
      currentLower.includes('pivot') ||
      currentLower.includes('kanban') ||
      currentLower.includes('timeline') ||
      currentLower.includes('cards')
    ) {
      return this.CurrentJustAskViewType;
    }
    return 'Kanban';
  }

  private buildJustAskViewTypeConfigPatch(
    viewTypeName?: string,
    groupByField?: string,
    viewTypeConfigJson?: string
  ): Record<string, unknown> | undefined {
    const merged: Record<string, unknown> = {};
    const canonicalType = NormalizeBuiltInViewTypeName(viewTypeName);

    if (groupByField) {
      const lower = (canonicalType ?? viewTypeName ?? '').toLowerCase();
      if (lower.includes('pivot')) {
        merged['rowFields'] = [groupByField];
      } else if (lower.includes('chart')) {
        merged['categoryField'] = groupByField;
      } else if (lower.includes('timeline')) {
        merged['swimlaneField'] = groupByField;
      } else if (lower.includes('tagcloud')) {
        merged['fieldName'] = groupByField;
      } else {
        merged['groupByField'] = groupByField;
      }
    }

    if (viewTypeConfigJson?.trim()) {
      try {
        const parsed: unknown = JSON.parse(viewTypeConfigJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const typeKey = canonicalType ?? viewTypeName ?? 'Grid';
          const validated = ValidateTypedViewConfig(
            typeKey,
            parsed as Record<string, unknown>,
            this._entity,
            this.ProviderToUse?.CurrentUser
          );
          if (validated.Valid && Object.keys(validated.NormalizedConfig).length > 0) {
            Object.assign(merged, validated.NormalizedConfig);
          }
        }
      } catch {
        // Ignore malformed JSON gracefully; preserve any valid GroupByField patch
      }
    }

    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  private scheduleJustAskOverlayFallback(): void {
    if (this.justAskOverlayFallbackTimer) {
      clearTimeout(this.justAskOverlayFallbackTimer);
    }
    // Safety cap (12s) so the translucent view-updating overlay never hangs if a reload is skipped
    const JUST_ASK_OVERLAY_FALLBACK_MS = 12000;
    this.justAskOverlayFallbackTimer = setTimeout(() => {
      if (!this.isJustAskGenerating) {
        this.clearJustAskUpdatingState();
        this.cdr.detectChanges();
      }
    }, JUST_ASK_OVERLAY_FALLBACK_MS);
  }

  private clearJustAskUpdatingState(): void {
    this.waitingForJustAskReload = false;
    this.IsJustAskUpdating = this.isJustAskGenerating;
    if (this.justAskOverlayFallbackTimer) {
      clearTimeout(this.justAskOverlayFallbackTimer);
      this.justAskOverlayFallbackTimer = null;
    }
  }

  public async OnQuickSaveFromPillBar(): Promise<void> {
    if (!this.CurrentViewEntity || !this.UserCanEditCurrentView) {
      return;
    }
    await this.executeQuickSave({
      Name: this.CurrentViewEntity.Name,
      Description: this.CurrentViewEntity.Description ?? '',
      IsShared: Boolean(this.CurrentViewEntity.IsShared),
      SaveAsNew: false,
    });
  }

  public OnSaveAsNewFromPillBar(): void {
    this.DefaultSaveAsNew = true;
    this.syncPendingNewViewFilterState();
    this.QuickSaveSummary = this.buildLiveQuickSaveSummary();
    this.ShowQuickSaveDialog = true;
    this.cdr.detectChanges();
  }

  private syncPendingNewViewFilterState(): void {
    this.PendingNewViewFilterState = this.ActiveDraftFilter as CompositeFilterDescriptor | null;
    this.PendingNewViewSmartFilterEnabled = this.EffectiveSmartFilterEnabled;
    this.PendingNewViewSmartFilterPrompt = this.EffectiveSmartFilterPrompt;
    if (!this.PendingNewViewAlternateBaseView && this.EffectiveAlternateBaseView) {
      this.PendingNewViewAlternateBaseView = this.EffectiveAlternateBaseView;
    }
  }

  private buildLiveQuickSaveSummary(): ViewConfigSummary {
    const activeFilter = this.ActiveDraftFilter;
    const filterCount = Array.isArray(activeFilter?.filters) ? activeFilter.filters.length : 0;
    const sortCount = this.CurrentGridState?.sortSettings?.length ?? 0;
    const aggregateCount = this.CurrentGridState?.aggregates?.expressions?.filter(a => a.enabled !== false).length ?? 0;
    const smartActive = this.EffectiveSmartFilterEnabled && Boolean(this.EffectiveSmartFilterPrompt.trim());
    return {
      ColumnCount: this.CurrentJustAskColumns.length,
      FilterCount: smartActive ? 0 : filterCount,
      SortCount: sortCount,
      SmartFilterActive: smartActive,
      SmartFilterPrompt: this.EffectiveSmartFilterPrompt,
      AggregateCount: aggregateCount,
    };
  }

  public async OnDiscardDraftChanges(): Promise<void> {
    this.cancelPendingPersonalAutoSave();
    if (this.activePersonalAutoSavePromise) {
      await this.waitForActivePersonalAutoSave();
      this.cancelPendingPersonalAutoSave();
    }
    this.PersonalAutoSaveStatus = 'idle';
    this.FilterDialogState = null;
    this.DraftState = this.DraftState?.Revert() ?? null;
    this.DraftSmartFilterPreview = null;
    this.LastJustAskPrompt = '';
    this.LastJustAskExplanation = '';
    this.SupersededCustomOrSmartFilter = false;
    this.ViewModified = false;
    await this.OnRevertView();
  }

  private resetDraftState(): void {
    this.FilterDialogState = null;
    this.DraftSmartFilterPreview = null;
    this.LastJustAskPrompt = '';
    this.LastJustAskExplanation = '';
    this.SupersededCustomOrSmartFilter = false;
    this.DraftState = this._entity
      ? WorkspaceDraftState.FromView(this._entity, this.CurrentViewEntity, this.CurrentGridState)
      : null;
  }

  private ensureDraftState(): WorkspaceDraftState | null {
    if (!this.DraftState && this._entity) {
      this.DraftState = WorkspaceDraftState.FromView(this._entity, this.CurrentViewEntity, this.CurrentGridState);
    }
    return this.DraftState;
  }

  private parseSavedViewFilterState(): CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null {
    const view = this.CurrentViewEntity;
    if (!view) {
      return null;
    }
    if (view.FilterStateObject) {
      return view.FilterStateObject as CompositeFilterDescriptor;
    }
    const raw = view.FilterState?.trim();
    if (!raw) {
      return null;
    }
    try {
      const parsed: ExtendedCompositeFilterDescriptor | null = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  private onDrawerRecordMutated(updatedRecord: ViewWorkspaceComponent['LoadedRecords'][number]): void {
    if (!this._entity || !updatedRecord) {
      return;
    }
    const updatedPk = BuildPkString(updatedRecord, this._entity);
    this.SelectedRecord = updatedRecord;
    if (updatedPk && Array.isArray(this.LoadedRecords)) {
      const idx = this.LoadedRecords.findIndex((row) => BuildPkString(row, this._entity!) === updatedPk);
      if (idx >= 0) {
        const next = [...this.LoadedRecords];
        next[idx] = updatedRecord;
        this.LoadedRecords = next;
      }
    }
    void this.entityViewerRef?.LoadData();
    this.cdr.detectChanges();
  }

  // ========================================
  // SAVE VIEW
  // ========================================

  /**
   * Handle a save from the config panel. When {@link AutoSaveView}, persists the view itself
   * (create-new or update) via the BaseEntity; otherwise emits {@link SaveViewRequested} for the host.
   * (Faithful generalization of DataExplorer.onSaveView, minus routing/state-service/notifications.)
   * Resolves `true` once the view is saved (or handed to the host), `false` if it was not.
   */
  public async OnSaveView(event: ViewSaveEvent): Promise<boolean> {
    if (!this._entity) {
      return false;
    }

    this.cancelPendingPersonalAutoSave();

    if (!this.AutoSaveView) {
      this.SaveViewRequested.emit(event);
      this.IsConfigPanelOpen = false;
      this.clearPendingNewViewState();
      this.cdr.detectChanges();
      return true;
    }

    this.IsSavingView = true;
    this.cdr.detectChanges();

    try {
      const targetViewIdBeforeWait = this.CurrentViewEntity?.ID ?? null;
      if (this.activePersonalAutoSavePromise) {
        await this.waitForActivePersonalAutoSave();
        this.cancelPendingPersonalAutoSave();
      }
      if (!this._entity) {
        return false;
      }
      // If the active view changed while waiting for an in-flight auto-save, abort non-new update.
      if (
        !event.SaveAsNew &&
        targetViewIdBeforeWait &&
        (!this.CurrentViewEntity || !UUIDsEqual(this.CurrentViewEntity.ID, targetViewIdBeforeWait))
      ) {
        return false;
      }

      const isNew = event.SaveAsNew || !this.CurrentViewEntity;
      const success = isNew
        ? await this.persistNewView(event)
        : await this.persistExistingView(event);

      if (success) {
        this.IsConfigPanelOpen = false;
        this.clearPendingNewViewState();
        this.syncViewerAfterStudioSave(event);
        // The view selector re-derives its lists reactively from UserViewEngine's cache
        // (BaseEntity save auto-invalidates the engine); we only need to reload the grid data.
        await this.entityViewerRef?.LoadData();
      }

      return success;
    } finally {
      this.IsSavingView = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnSaveView}. */
  public async onSaveView(event: ViewSaveEvent): Promise<boolean> {
    return this.OnSaveView(event);
  }

  /**
   * Handle the config panel's Save. Updating a shared view first shows the shared-view warning,
   * the same as quick save; the save runs from {@link OnSharedViewAction}. The check is here and
   * not in {@link OnSaveView}, because quick save calls `OnSaveView` after the user has already
   * answered the warning.
   */
  public async OnConfigPanelSave(event: ViewSaveEvent): Promise<void> {
    if (!event.SaveAsNew && this.CurrentViewEntity?.IsShared) {
      this.pendingConfigSaveEvent = event;
      this.ShowSharedViewWarning = true;
      this.cdr.detectChanges();
      return;
    }
    await this.OnSaveView(event);
  }

  /**
   * Create and persist a brand-new view from the save event. Fires the cancelable
   * {@link BeforeViewSave} before saving and {@link AfterViewSave} after success.
   */
  private async persistNewView(event: ViewSaveEvent): Promise<boolean> {
    const provider = this.ProviderToUse;
    const newView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', provider.CurrentUser);
    newView.Name = event.Name || 'Custom';
    newView.Description = event.Description;
    newView.EntityID = this._entity!.ID;
    newView.UserID = provider.CurrentUser.ID;
    newView.IsShared = event.IsShared || (event.StagedPermissionGrants?.length ?? 0) > 0;
    newView.IsDefault = event.IsDefault ?? false;
    if (event.CategoryID !== undefined) {
      newView.CategoryID = event.CategoryID;
    }

    const gridState = this.buildGridState(event);
    if (gridState) {
      newView.GridStateObject = gridState;
    }
    const sortState = this.buildSortState(event);
    if (sortState) {
      newView.SortStateObject = sortState;
    }
    this.applyFilterFieldsToView(newView, event);
    newView.AlternateBaseView = event.AlternateBaseView || null;
    const activeViewTypeId =
      event.ViewTypeID ?? this.entityViewerRef?.ActiveViewTypeId ?? this.CurrentViewEntity?.ViewTypeID ?? null;
    if (activeViewTypeId) {
      newView.ViewTypeID = activeViewTypeId;
    }
    let strippedCustomWhereOnCopy = false;
    if (event.CustomWhereClause !== undefined) {
      const copyingExistingCustomWhereView =
        !!this.CurrentViewEntity &&
        (!UUIDsEqual(this.CurrentViewEntity.UserID, provider.CurrentUser?.ID) || Boolean(this.CurrentViewEntity.CustomWhereClause));
      const isOwner = provider.CurrentUser?.Type?.trim().toLowerCase() === 'owner';
      const canPersistCustomWhere =
        !event.CustomWhereClause ||
        isOwner ||
        !copyingExistingCustomWhereView;
      if (canPersistCustomWhere) {
        newView.CustomWhereClause = event.CustomWhereClause;
        if (event.CustomWhereClause && event.WhereClause !== undefined) {
          newView.WhereClause = event.WhereClause;
        }
      } else {
        strippedCustomWhereOnCopy = true;
      }
    }
    const displayState = this.buildDisplayState(event, newView);
    if (displayState) {
      newView.DisplayStateObject = displayState;
    }
    if (event.CardDisplayState?.cardSize) {
      newView.CardStateObject = { cardSize: event.CardDisplayState.cardSize };
    }
    this.applyProperties(newView, event);

    const before: WorkspaceCancelableEvent<ViewSaveOperation> = { Data: { View: newView, IsNew: true }, Cancel: false };
    this.BeforeViewSave.emit(before);
    if (before.Cancel) {
      return false;
    }

    const saved = await newView.Save();
    if (!saved) {
      const detail = newView.LatestResult?.CompleteMessage?.trim() || 'unknown error';
      LogError(`[ViewWorkspace] Failed to create view: ${detail}`);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Failed to create view: ${detail}`,
        'error',
        5000
      );
      return false;
    }

    if (strippedCustomWhereOnCopy) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        'Saved copy without the custom SQL WHERE clause — only administrators (Owner-type users) can create views with custom SQL.',
        'warning',
        5000
      );
    }

    if (newView.IsDefault) {
      await this.clearOtherDefaultViewsForEntity(newView.ID);
    }

    if (event.StagedPermissionGrants && event.StagedPermissionGrants.length > 0) {
      await this.persistStagedPermissionGrants(newView.ID, event.StagedPermissionGrants);
    }

    this.CurrentViewEntity = newView;
    this.SelectedViewId = newView.ID;
    this.syncCurrentViewFavoriteState();
    this._alternateBaseView = null;
    this.ViewModified = false;
    this.CurrentGridState = this.parseViewGridState(newView);
    this.resetDraftState();
    this.ViewSelected.emit(newView);
    this.SelectedViewChange.emit(newView);
    this.AfterViewSave.emit({ View: newView, IsNew: true });
    return true;
  }

  /** Copies the designer's properties onto the view; an empty list stores null, as a view without properties has. */
  private applyProperties(view: MJUserViewEntityExtended, event: ViewSaveEvent): void {
    if (event.Properties !== undefined) {
      view.PropertiesObject = event.Properties.length > 0 ? event.Properties : null;
    }
  }

  /** Persists permission grants staged in memory before a newly created view had an ID. */
  private async persistStagedPermissionGrants(
    viewId: string,
    grants: StagedViewPermissionGrant[]
  ): Promise<void> {
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    if (!provider || !user || grants.length === 0) {
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const engine = ResourcePermissionEngine.GetProviderInstance(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
      await engine.Config(false, user, provider);
      let resourceTypeId = engine.ResourceTypes?.find(
        rt => rt.Name?.trim().toLowerCase() === 'user views'
      )?.ID;
      if (!resourceTypeId) {
        const res = await rv.RunView<{ ID: string }>({
          EntityName: 'MJ: Resource Types',
          ExtraFilter: `Name = 'User Views'`,
          ResultType: 'simple'
        });
        resourceTypeId = res.Results[0]?.ID;
      }
      if (!resourceTypeId) {
        return;
      }
      for (const grant of grants) {
        const perm = await provider.GetEntityObject<MJResourcePermissionEntity>(
          'MJ: Resource Permissions',
          user
        );
        perm.ResourceTypeID = resourceTypeId;
        perm.ResourceRecordID = viewId;
        perm.Type = grant.Type;
        perm.RoleID = grant.Type === 'Role' ? (grant.RoleID ?? null) : null;
        perm.UserID = grant.Type === 'User' ? (grant.UserID ?? null) : null;
        perm.PermissionLevel = grant.PermissionLevel;
        perm.Status = 'Approved';
        await perm.Save();
      }
      await engine.RefreshAllItems();
    } catch (error) {
      LogError(`[ViewWorkspace] Failed to persist staged permission grants: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Captures mutable fields of a cached view entity before applying save edits so veto/error can roll back cleanly. */
  private captureViewMutableSnapshot(view: MJUserViewEntityExtended): {
    Name: string;
    Description: string | null;
    IsShared: boolean;
    IsDefault: boolean;
    CategoryID: string | null;
    GridState: string | null;
    SortState: string | null;
    FilterState: string | null;
    SmartFilterEnabled: boolean;
    SmartFilterPrompt: string | null;
    SmartFilterWhereClause: string | null;
    SmartFilterExplanation: string | null;
    CustomWhereClause: boolean;
    WhereClause: string | null;
    DisplayState: string | null;
    CardState: string | null;
    Properties: string | null;
    ViewTypeID: string | null;
    AlternateBaseView: string | null;
  } {
    return {
      Name: view.Name,
      Description: view.Description ?? null,
      IsShared: Boolean(view.IsShared),
      IsDefault: Boolean(view.IsDefault),
      CategoryID: view.CategoryID ?? null,
      GridState: view.GridState ?? null,
      SortState: view.SortState ?? null,
      FilterState: view.FilterState ?? null,
      SmartFilterEnabled: Boolean(view.SmartFilterEnabled),
      SmartFilterPrompt: view.SmartFilterPrompt ?? null,
      SmartFilterWhereClause: view.SmartFilterWhereClause ?? null,
      SmartFilterExplanation: view.SmartFilterExplanation ?? null,
      CustomWhereClause: Boolean(view.CustomWhereClause),
      WhereClause: view.WhereClause ?? null,
      DisplayState: view.DisplayState ?? null,
      CardState: view.CardState ?? null,
      Properties: view.Properties ?? null,
      ViewTypeID: view.ViewTypeID ?? null,
      AlternateBaseView: view.AlternateBaseView ?? null,
    };
  }

  /** Restores a cached view entity after a `BeforeViewSave` veto or failed/throwing `Save()`. */
  private restoreViewMutableSnapshot(
    view: MJUserViewEntityExtended,
    snapshot: ReturnType<ViewWorkspaceComponent['captureViewMutableSnapshot']>
  ): void {
    if (typeof view.Revert === 'function') {
      view.Revert();
      return;
    }
    view.Name = snapshot.Name;
    view.Description = snapshot.Description;
    view.IsShared = snapshot.IsShared;
    view.IsDefault = snapshot.IsDefault;
    view.CategoryID = snapshot.CategoryID;
    view.GridState = snapshot.GridState;
    view.SortState = snapshot.SortState;
    view.FilterState = snapshot.FilterState;
    view.SmartFilterEnabled = snapshot.SmartFilterEnabled;
    view.SmartFilterPrompt = snapshot.SmartFilterPrompt;
    view.SmartFilterWhereClause = snapshot.SmartFilterWhereClause;
    view.SmartFilterExplanation = snapshot.SmartFilterExplanation;
    view.CustomWhereClause = snapshot.CustomWhereClause;
    view.WhereClause = snapshot.WhereClause;
    view.DisplayState = snapshot.DisplayState;
    view.CardState = snapshot.CardState;
    view.Properties = snapshot.Properties;
    view.ViewTypeID = snapshot.ViewTypeID;
    view.AlternateBaseView = snapshot.AlternateBaseView;
  }

  /**
   * Update and persist the currently-selected view from the save event. Fires the cancelable
   * {@link BeforeViewSave} before saving and {@link AfterViewSave} after success.
   */
  private async persistExistingView(
    event: ViewSaveEvent,
    options?: { fromAutoSave?: boolean; capturedEditGeneration?: number }
  ): Promise<boolean> {
    const view = this.CurrentViewEntity!;
    const snapshot = this.captureViewMutableSnapshot(view);

    view.Name = event.Name;
    view.Description = event.Description;
    view.IsShared = event.IsShared || (event.StagedPermissionGrants?.length ?? 0) > 0;
    if (event.IsDefault !== undefined) {
      view.IsDefault = event.IsDefault;
    }
    if (event.CategoryID !== undefined) {
      view.CategoryID = event.CategoryID;
    }

    const gridState = this.buildGridState(event);
    if (gridState) {
      view.GridStateObject = gridState;
    }
    const sortState = this.buildSortState(event);
    if (sortState) {
      view.SortStateObject = sortState;
    } else if (event.SortItems.length === 0 && !event.SortField && (!this.CurrentGridState?.sortSettings || this.CurrentGridState.sortSettings.length === 0)) {
      view.SortStateObject = [];
    }
    this.applyFilterFieldsToView(view, event);
    view.AlternateBaseView = event.AlternateBaseView || null;
    const activeViewTypeId = event.ViewTypeID ?? this.entityViewerRef?.ActiveViewTypeId;
    if (activeViewTypeId) {
      view.ViewTypeID = activeViewTypeId;
    }
    if (event.CustomWhereClause !== undefined) {
      view.CustomWhereClause = event.CustomWhereClause;
      if (event.CustomWhereClause && event.WhereClause !== undefined) {
        view.WhereClause = event.WhereClause;
      } else if (!event.CustomWhereClause && !event.SmartFilterEnabled && !(event.FilterState?.filters?.length) && event.WhereClause === '') {
        view.WhereClause = '';
      }
    }
    const displayState = this.buildDisplayState(event, view);
    if (displayState) {
      view.DisplayStateObject = displayState;
    }
    if (event.CardDisplayState?.cardSize) {
      view.CardStateObject = { ...(view.CardStateObject ?? {}), cardSize: event.CardDisplayState.cardSize };
    }
    this.applyProperties(view, event);

    const before: WorkspaceCancelableEvent<ViewSaveOperation> = { Data: { View: view, IsNew: false }, Cancel: false };
    this.BeforeViewSave.emit(before);
    if (before.Cancel) {
      this.restoreViewMutableSnapshot(view, snapshot);
      return false;
    }

    let saved = false;
    try {
      saved = await view.Save();
    } catch (error) {
      this.restoreViewMutableSnapshot(view, snapshot);
      throw error;
    }
    if (!saved) {
      const detail = view.LatestResult?.CompleteMessage?.trim() || 'unknown error';
      this.restoreViewMutableSnapshot(view, snapshot);
      LogError(`[ViewWorkspace] Failed to update view: ${detail}`);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Failed to update view: ${detail}`,
        'error',
        5000
      );
      return false;
    }

    if (view.IsDefault) {
      await this.clearOtherDefaultViewsForEntity(view.ID);
    }

    if (event.PersistSharingChanges) {
      await event.PersistSharingChanges();
    }
    if (event.StagedPermissionGrants && event.StagedPermissionGrants.length > 0) {
      await this.persistStagedPermissionGrants(view.ID, event.StagedPermissionGrants);
    }

    // Guard against view switches or newer edits arriving while `view.Save()` was in flight.
    const isStillCurrentView = Boolean(this.CurrentViewEntity && UUIDsEqual(this.CurrentViewEntity.ID, view.ID));
    const hasNewerDraftEdits =
      options?.fromAutoSave === true &&
      (this.personalAutoSaveQueued ||
        this.personalAutoSaveTimer !== null ||
        (options.capturedEditGeneration !== undefined &&
          this.viewEditGeneration !== options.capturedEditGeneration));
    if (isStillCurrentView && !hasNewerDraftEdits) {
      this.cancelPendingPersonalAutoSave();
      if (this.PersonalAutoSaveStatus === 'error') {
        this.PersonalAutoSaveStatus = 'idle';
      }
      this.ViewModified = false;
      this.CurrentGridState = this.parseViewGridState(view);
      this.resetDraftState();
    }
    this.AfterViewSave.emit({ View: view, IsNew: false });
    return true;
  }

  /**
   * Ensure at most one user-owned view for the current entity has `IsDefault = true`.
   */
  private async clearOtherDefaultViewsForEntity(keepViewId: string): Promise<void> {
    const myViews = this.viewSelectorRef?.MyViews ?? [];
    for (const item of myViews) {
      if (item.entity && item.entity.IsDefault && !UUIDsEqual(item.entity.ID, keepViewId)) {
        item.entity.IsDefault = false;
        await item.entity.Save();
      }
    }
  }

  /**
   * Handle saving per-user default view settings from the config panel. When {@link AutoSaveView},
   * persists to `UserInfoEngine`; otherwise emits {@link SaveDefaultsRequested}.
   * (Generalized from DataExplorer.onSaveDefaultViewSettings.)
   */
  public async OnSaveDefaultViewSettings(event: ViewSaveEvent): Promise<void> {
    if (!this._entity) {
      return;
    }

    // A default-view Save that carries a filter is not a preferences save at all — the
    // `default-view-setting/<Entity>` payload is an IGridState with nowhere to put a filter, so
    // persisting here would silently drop it (#4220). It is really a view creation missing a
    // name, so stage it and open the quick-save dialog to collect one. Confirming there routes
    // through `OnSaveView`, which honours `AutoSaveView` for both host modes.
    if (this.eventHasFilter(event)) {
      this.pendingDefaultViewSave = event;
      this.QuickSaveSuggestedName = this.buildSuggestedViewName(event);
      this.QuickSaveSummary = this.buildConfigSummary(event);
      this.DefaultSaveAsNew = true;
      this.IsConfigPanelOpen = false;
      this.ShowQuickSaveDialog = true;
      this.cdr.detectChanges();
      return;
    }

    if (!this.AutoSaveView) {
      this.deselectActiveViewForDefaultLayout();
      this.SaveDefaultsRequested.emit(event);
      this.IsConfigPanelOpen = false;
      this.clearPendingNewViewState();
      this.cdr.detectChanges();
      return;
    }

    this.IsSavingView = true;
    this.cdr.detectChanges();

    try {
      const gridState = this.buildGridState(event);
      const liveConfigs = this.entityViewerRef?.GetActiveViewTypeConfigs() ?? [];
      const mergedDefaultConfigs =
        (event.ViewTypeConfigs && event.ViewTypeConfigs.length > 0) || liveConfigs.length > 0
          ? this.mergeViewTypeConfigs(liveConfigs, event.ViewTypeConfigs ?? [])
          : undefined;
      if (gridState) {
        gridState.sortSettings = this.buildGridSortSettings(event) ?? gridState.sortSettings;
        const settingKey = `default-view-setting/${this._entity.Name}`;
        const saved = await UserInfoEngine.Instance.SetSetting(settingKey, JSON.stringify(gridState));
        if (saved) {
          this.entityViewerRef?.SaveDefaultViewTypeSettings(
            event.ViewTypeID ?? undefined,
            mergedDefaultConfigs
          );
          this.deselectActiveViewForDefaultLayout();
          this.CurrentGridState = {
            columnSettings: gridState.columnSettings as ViewGridState['columnSettings'],
            sortSettings: gridState.sortSettings as ViewGridState['sortSettings'],
            aggregates: gridState.aggregates
          };
          this.ViewModified = false;
          this.resetDraftState();
          this.IsConfigPanelOpen = false;
          this.clearPendingNewViewState();
          this.cdr.detectChanges();
          this.entityViewerRef?.Refresh();
        } else {
          LogError('[ViewWorkspace] Failed to save default view settings');
          MJNotificationService.Instance?.CreateSimpleNotification(
            'Failed to save default view settings.',
            'error',
            5000
          );
        }
      } else if (event.ViewTypeID || (mergedDefaultConfigs && mergedDefaultConfigs.length > 0)) {
        this.entityViewerRef?.SaveDefaultViewTypeSettings(
          event.ViewTypeID ?? undefined,
          mergedDefaultConfigs
        );
        this.deselectActiveViewForDefaultLayout();
        this.ViewModified = false;
        this.resetDraftState();
        this.IsConfigPanelOpen = false;
        this.clearPendingNewViewState();
        this.cdr.detectChanges();
      } else {
        this.IsConfigPanelOpen = false;
      }
    } finally {
      this.IsSavingView = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnSaveDefaultViewSettings}. */
  public async onSaveDefaultViewSettings(event: ViewSaveEvent): Promise<void> {
    return this.OnSaveDefaultViewSettings(event);
  }

  // ========================================
  // DELETE VIEW
  // ========================================

  /**
   * Handle a delete from the config panel. When {@link AutoSaveView}, persists the delete itself
   * (firing cancelable {@link BeforeViewDelete} / notification {@link AfterViewDelete}); otherwise
   * emits {@link DeleteViewRequested}. (Generalized from DataExplorer.onDeleteView.)
   */
  public async OnDeleteView(): Promise<void> {
    if (!this.CurrentViewEntity) {
      return;
    }

    if (!this.AutoSaveView) {
      this.DeleteViewRequested.emit(this.CurrentViewEntity);
      this.IsConfigPanelOpen = false;
      this.cdr.detectChanges();
      return;
    }

    const view = this.CurrentViewEntity;
    const viewId = view.ID;
    const viewName = view.Name;

    const before: WorkspaceCancelableEvent<MJUserViewEntityExtended> = { Data: view, Cancel: false };
    this.BeforeViewDelete.emit(before);
    if (before.Cancel) {
      return;
    }

    const deleted = await view.Delete();
    if (!deleted) {
      const detail = view.LatestResult?.CompleteMessage?.trim() || 'unknown error';
      LogError(`[ViewWorkspace] Failed to delete view: ${detail}`);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Failed to delete view: ${detail}`,
        'error',
        5000
      );
      return;
    }

    this.cancelPendingPersonalAutoSave();
    this.PersonalAutoSaveStatus = 'idle';
    this.CurrentViewEntity = null;
    this.SelectedViewId = null;
    this.IsCurrentViewFavorited = false;
    this.ViewModified = false;
    this.IsConfigPanelOpen = false;
    this.CurrentGridState = this.loadUserDefaultGridState();
    this.resetDraftState();
    // The view selector re-derives its lists reactively from UserViewEngine's cache
    // (BaseEntity delete auto-invalidates the engine), so no explicit reload is needed here.
    this.ViewSelected.emit(null);
    this.SelectedViewChange.emit(null);
    this.AfterViewDelete.emit({ ViewID: viewId, ViewName: viewName });
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDeleteView}. */
  public async onDeleteView(): Promise<void> {
    return this.OnDeleteView();
  }

  // ========================================
  // QUICK SAVE
  // ========================================

  /**
   * Handle a quick-save request from the selector (F-001). Builds a summary from the config panel
   * and opens the quick-save dialog. (Generalized from DataExplorer.onQuickSaveRequested.)
   */
  public OnQuickSaveRequested(saveAsNew: boolean): void {
    this.DefaultSaveAsNew = saveAsNew;
    this.syncPendingNewViewFilterState();
    this.QuickSaveSummary = this.buildLiveQuickSaveSummary();
    this.ShowQuickSaveDialog = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnQuickSaveRequested}. */
  public onQuickSaveRequested(saveAsNew: boolean): void {
    return this.OnQuickSaveRequested(saveAsNew);
  }

  /**
   * Handle the quick-save dialog's save. Intercepts updates to a shared view with the shared-view
   * warning; otherwise executes the save. (Generalized from DataExplorer.onQuickSave.)
   */
  public async OnQuickSave(event: QuickSaveEvent): Promise<void> {
    this.ShowQuickSaveDialog = false;

    if (!event.SaveAsNew && this.CurrentViewEntity?.IsShared) {
      this.pendingQuickSaveEvent = event;
      this.ShowSharedViewWarning = true;
      this.cdr.detectChanges();
      return;
    }

    await this.executeQuickSave(event);
  }

  /** @deprecated Use {@link OnQuickSave}. */
  public async onQuickSave(event: QuickSaveEvent): Promise<void> {
    return this.OnQuickSave(event);
  }

  /**
   * Build a `ViewSaveEvent` from a `QuickSaveEvent` and delegate to {@link OnSaveView}.
   *
   * When a config-panel save is staged — a default-view Save carrying a filter, waiting only on a
   * name (see {@link OnSaveDefaultViewSettings}) — its columns, sort, filter and aggregates are
   * merged in and the dialog supplies just the name/description/sharing. The smart-filter fields
   * used to be hard-coded to `false`/`''` here, which dropped a smart filter on this path too
   * (#4220).
   *
   * The staged save is left in place until the save succeeds ({@link OnSaveView} clears it). If
   * the save fails or a host cancels it, the name prompt reopens so the user can retry or cancel
   * rather than losing the filter with nothing on screen.
   */
  private async executeQuickSave(event: QuickSaveEvent): Promise<void> {
    const staged = this.pendingDefaultViewSave;
    const viewSaveEvent = this.buildQuickSaveViewSaveEvent(event);
    const saved = await this.OnSaveView(viewSaveEvent);
    if (!saved && staged) {
      this.QuickSaveSuggestedName = event.Name;
      this.ShowQuickSaveDialog = true;
      this.cdr.detectChanges();
    }
  }

  private buildQuickSaveViewSaveEvent(event: QuickSaveEvent): ViewSaveEvent {
    const staged = this.pendingDefaultViewSave;
    const activeFilter = this.resolveQuickSaveFilterState(staged);
    const smartFilterEnabled = staged?.SmartFilterEnabled
      ?? (this.DraftSmartFilterPreview ? true : (this.SupersededCustomOrSmartFilter ? false : (this.CurrentViewEntity?.SmartFilterEnabled ?? false)));
    const smartFilterPrompt = staged?.SmartFilterPrompt
      ?? (this.DraftSmartFilterPreview
        ? (this.DraftSmartFilterPreview.SmartFilterPrompt?.trim() || this.DraftSmartFilterPreview.Prompt)
        : (this.SupersededCustomOrSmartFilter ? '' : (this.CurrentViewEntity?.SmartFilterPrompt ?? '')));
    const smartFilterWhereClause = staged?.SmartFilterWhereClause
      ?? (this.DraftSmartFilterPreview ? this.DraftSmartFilterPreview.WhereClause : (this.SupersededCustomOrSmartFilter ? '' : undefined));
    const smartFilterExplanation = staged?.SmartFilterExplanation
      ?? (this.DraftSmartFilterPreview ? this.DraftSmartFilterPreview.UserExplanation : (this.SupersededCustomOrSmartFilter ? '' : undefined));
    const customWhereClause = staged?.CustomWhereClause
      ?? (this.DraftSmartFilterPreview || this.SupersededCustomOrSmartFilter ? false : undefined);
    const clearedWhereClause = this.SupersededCustomOrSmartFilter && !activeFilter?.filters?.length ? '' : staged?.WhereClause;

    return {
      Name: event.Name,
      Description: event.Description,
      IsShared: event.IsShared,
      SaveAsNew: event.SaveAsNew,
      Columns: staged?.Columns ?? [],
      SortField: staged?.SortField ?? null,
      SortDirection: staged?.SortDirection ?? 'asc',
      SortItems: staged?.SortItems ?? [],
      SmartFilterEnabled: smartFilterEnabled,
      SmartFilterPrompt: smartFilterPrompt,
      ...(smartFilterWhereClause !== undefined ? { SmartFilterWhereClause: smartFilterWhereClause } : {}),
      ...(smartFilterExplanation !== undefined ? { SmartFilterExplanation: smartFilterExplanation } : {}),
      ...(customWhereClause !== undefined ? { CustomWhereClause: customWhereClause } : {}),
      ...(clearedWhereClause !== undefined ? { WhereClause: clearedWhereClause } : {}),
      FilterState: activeFilter,
      AggregatesConfig: staged?.AggregatesConfig ?? null,
      AlternateBaseView: staged?.AlternateBaseView !== undefined
        ? staged.AlternateBaseView
        : (this._alternateBaseView ?? this.EffectiveAlternateBaseView)
    };
  }

  private resolveQuickSaveFilterState(staged: ViewSaveEvent | null): CompositeFilterDescriptor | null {
    if (staged && staged.FilterState !== undefined) {
      return staged.FilterState;
    }
    if (this.DraftState?.HasFilterChanges) {
      return this.DraftState.DraftFilter as CompositeFilterDescriptor | null;
    }
    if (this.DraftSmartFilterPreview || this.SupersededCustomOrSmartFilter) {
      return null;
    }
    if (this.FilterDialogState) {
      return this.FilterDialogState;
    }
    return (this.CurrentViewEntity?.FilterStateObject as CompositeFilterDescriptor | undefined) ?? null;
  }

  /** Handle the shared-view warning action (update / save-as-copy / cancel). */
  public async OnSharedViewAction(action: SharedViewAction): Promise<void> {
    this.ShowSharedViewWarning = false;
    const configEvent = this.pendingConfigSaveEvent;
    this.pendingConfigSaveEvent = null;
    if (configEvent) {
      if (action === 'update-shared') {
        await this.OnSaveView(configEvent);
      } else if (action === 'save-as-copy') {
        await this.OnSaveView({ ...configEvent, SaveAsNew: true, IsShared: false });
      }
      this.cdr.detectChanges();
      return;
    }

    const event = this.pendingQuickSaveEvent;
    this.pendingQuickSaveEvent = null;
    if (!event) {
      return;
    }

    if (action === 'update-shared') {
      await this.executeQuickSave(event);
    } else if (action === 'save-as-copy') {
      await this.executeQuickSave({ ...event, SaveAsNew: true, IsShared: false });
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnSharedViewAction}. */
  public async onSharedViewAction(action: SharedViewAction): Promise<void> {
    return this.OnSharedViewAction(action);
  }

  /** Handle the shared-view warning cancel. */
  public OnSharedViewWarningCancel(): void {
    this.ShowSharedViewWarning = false;
    this.pendingQuickSaveEvent = null;
    // The config panel stays open with the user's edits.
    this.pendingConfigSaveEvent = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnSharedViewWarningCancel}. */
  public onSharedViewWarningCancel(): void {
    return this.OnSharedViewWarningCancel();
  }

  /** Handle the quick-save dialog close. */
  public OnQuickSaveClose(): void {
    this.ShowQuickSaveDialog = false;
    // Abandoning the name prompt abandons the promoted save with it — otherwise the staged
    // filter would surface on whatever the user saved next.
    this.clearPendingNewViewState();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnQuickSaveClose}. */
  public onQuickSaveClose(): void {
    return this.OnQuickSaveClose();
  }

  /** Handle "open advanced" from the quick-save dialog — carry data into the config panel. */
  public OnQuickSaveOpenAdvanced(event: QuickSaveAdvancedEvent): void {
    this.PendingNewViewName = event.Name;
    this.PendingNewViewDescription = event.Description;
    this.PendingNewViewIsShared = event.IsShared;

    // Hand any staged filter back to the panel, which resets its own filter state on open.
    // Without this the escape hatch out of the name prompt would silently drop the filter.
    const staged = this.pendingDefaultViewSave;
    if (staged) {
      this.PendingNewViewFilterState = staged.FilterState;
      this.PendingNewViewSmartFilterEnabled = staged.SmartFilterEnabled;
      this.PendingNewViewSmartFilterPrompt = staged.SmartFilterPrompt;
      this.PendingNewViewAlternateBaseView = staged.AlternateBaseView ?? null;
    } else if (this._alternateBaseView) {
      this.PendingNewViewAlternateBaseView = this._alternateBaseView;
    }

    this.DefaultSaveAsNew = true;
    this.ShowQuickSaveDialog = false;
    this.refreshActiveViewTypeConfigsSnapshot();
    this.IsConfigPanelOpen = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnQuickSaveOpenAdvanced}. */
  public onQuickSaveOpenAdvanced(event: QuickSaveAdvancedEvent): void {
    return this.OnQuickSaveOpenAdvanced(event);
  }

  // ========================================
  // DUPLICATE VIEW
  // ========================================

  /**
   * Handle a duplicate request (F-005). Opens the duplicate dialog so the user names the copy.
   * (Generalized from DataExplorer.onDuplicateView.)
   */
  public OnDuplicateViewRequested(viewId?: string): void {
    const targetId = viewId || this.CurrentViewEntity?.ID;
    if (!targetId || !this._entity) {
      return;
    }

    const allViews = [...(this.viewSelectorRef?.MyViews ?? []), ...(this.viewSelectorRef?.SharedViews ?? [])];
    const viewItem = allViews.find(v => v.id === targetId);
    this.duplicateTargetViewId = targetId;
    this.DuplicateSourceViewName = viewItem?.name || this.CurrentViewEntity?.Name || 'View';
    this.DuplicateSummary = this.buildDuplicateSummary(viewItem?.entity ?? this.CurrentViewEntity);
    this.ShowDuplicateDialog = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDuplicateViewRequested}. */
  public onDuplicateViewRequested(viewId?: string): void {
    return this.OnDuplicateViewRequested(viewId);
  }

  /** Build a {@link ViewConfigSummary} from a view entity for the duplicate dialog. */
  private buildDuplicateSummary(view: MJUserViewEntityExtended | null): ViewConfigSummary | null {
    if (!view) {
      return null;
    }
    let columnCount = 0;
    let filterCount = 0;
    let sortCount = 0;

    try {
      const gridState = view.GridStateObject;
      if (gridState?.columnSettings && Array.isArray(gridState.columnSettings)) {
        columnCount = gridState.columnSettings.filter((c: MJUserViewEntity_IGridColumnSetting) => !c.hidden).length;
      }
    } catch {
      /* ignore parse errors */
    }
    try {
      const filterState = view.FilterStateObject;
      if (filterState?.filters?.length) {
        filterCount = filterState.filters.length;
      }
    } catch {
      /* ignore parse errors */
    }
    try {
      const sortState = view.SortStateObject;
      if (Array.isArray(sortState)) {
        sortCount = sortState.length;
      }
    } catch {
      /* ignore parse errors */
    }

    return {
      ColumnCount: columnCount,
      FilterCount: filterCount,
      SortCount: sortCount,
      SmartFilterActive: view.SmartFilterEnabled || false,
      SmartFilterPrompt: view.SmartFilterPrompt || '',
      AggregateCount: 0
    };
  }

  /**
   * Handle the duplicate dialog confirmation. When {@link AutoSaveView}, loads the source view,
   * copies its config into a new personal view, and persists it; otherwise emits
   * {@link DuplicateViewRequested}. (Generalized from DataExplorer.onDuplicateConfirmed.)
   */
  public async OnDuplicateConfirmed(event: DuplicateViewEvent): Promise<void> {
    this.ShowDuplicateDialog = false;
    const targetId = this.duplicateTargetViewId;
    this.duplicateTargetViewId = null;
    if (!targetId || !this._entity) {
      return;
    }

    if (!this.AutoSaveView) {
      this.DuplicateViewRequested.emit({ sourceViewId: targetId, newName: event.Name });
      return;
    }

    await this.persistDuplicate(targetId, event.Name);
  }

  /** @deprecated Use {@link OnDuplicateConfirmed}. */
  public async onDuplicateConfirmed(event: DuplicateViewEvent): Promise<void> {
    return this.OnDuplicateConfirmed(event);
  }

  /** Load the source view, copy its config into a new personal view, and persist it. */
  private async persistDuplicate(sourceViewId: string, newName: string): Promise<void> {
    const provider = this.ProviderToUse;
    const sourceView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', provider.CurrentUser);
    const loaded = await sourceView.Load(sourceViewId);
    if (!loaded) {
      const detail = sourceView.LatestResult?.CompleteMessage?.trim() || 'not found';
      LogError(`[ViewWorkspace] Could not load view to duplicate: ${detail}`);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Could not load view to duplicate: ${detail}`,
        'error',
        5000
      );
      return;
    }

    const newView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', provider.CurrentUser);
    newView.Name = newName;
    newView.Description = sourceView.Description || '';
    newView.EntityID = sourceView.EntityID;
    newView.UserID = provider.CurrentUser.ID;
    newView.IsShared = false;
    newView.IsDefault = false;
    newView.GridState = sourceView.GridState;
    newView.FilterState = sourceView.FilterState;
    newView.SortState = sourceView.SortState;
    newView.CardState = sourceView.CardState;
    newView.DisplayState = sourceView.DisplayState;
    newView.ViewTypeID = sourceView.ViewTypeID;
    newView.AlternateBaseView = sourceView.AlternateBaseView;
    newView.SmartFilterEnabled = sourceView.SmartFilterEnabled || false;
    newView.SmartFilterPrompt = sourceView.SmartFilterPrompt || '';
    newView.Properties = sourceView.Properties;

    let strippedCustomWhereOnDuplicate = false;
    if (Boolean(sourceView.CustomWhereClause)) {
      const isOwner = provider.CurrentUser?.Type?.trim().toLowerCase() === 'owner';
      if (isOwner) {
        newView.CustomWhereClause = true;
        newView.WhereClause = sourceView.WhereClause || '';
      } else {
        strippedCustomWhereOnDuplicate = true;
      }
    }

    const saved = await newView.Save();
    if (!saved) {
      const detail = newView.LatestResult?.CompleteMessage?.trim() || 'unknown error';
      LogError(`[ViewWorkspace] Failed to duplicate view: ${detail}`);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Failed to duplicate view: ${detail}`,
        'error',
        5000
      );
      return;
    }

    if (strippedCustomWhereOnDuplicate) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        'Saved copy without the custom SQL WHERE clause — only administrators (Owner-type users) can create views with custom SQL.',
        'warning',
        5000
      );
    }

    // The view selector re-derives its lists reactively from UserViewEngine's cache
    // (BaseEntity save auto-invalidates the engine), so no explicit reload is needed here.
    this.AfterViewSave.emit({ View: newView, IsNew: true });
  }

  /** Handle the duplicate dialog cancel. */
  public OnDuplicateCancel(): void {
    this.ShowDuplicateDialog = false;
    this.duplicateTargetViewId = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDuplicateCancel}. */
  public onDuplicateCancel(): void {
    return this.OnDuplicateCancel();
  }

  /** Handle duplicate triggered from the config panel — duplicate the selected view. */
  public OnDuplicateFromPanel(): void {
    if (this.CurrentViewEntity?.ID) {
      this.IsConfigPanelOpen = false;
      this.OnDuplicateViewRequested(this.CurrentViewEntity.ID);
    }
  }

  /** @deprecated Use {@link OnDuplicateFromPanel}. */
  public onDuplicateFromPanel(): void {
    return this.OnDuplicateFromPanel();
  }

  // ========================================
  // REVERT
  // ========================================

  /**
   * Handle a revert request (F-007). Re-parses the saved view's grid state, clears the modified
   * flag, and reloads. (Generalized from DataExplorer.onRevertView.)
   */
  public async OnRevertView(): Promise<void> {
    if (!this.CurrentViewEntity) {
      return;
    }
    const gridState = this.parseViewGridState(this.CurrentViewEntity);
    if (gridState) {
      this.CurrentGridState = gridState;
    }
    if (this.CurrentViewEntity.ViewTypeID) {
      this.entityViewerRef?.SelectViewTypeById(this.CurrentViewEntity.ViewTypeID);
    }
    this.entityViewerRef?.RevertViewTypeConfigs();
    this.ViewModified = false;
    this.resetDraftState();
    await this.entityViewerRef?.LoadData();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnRevertView}. */
  public async onRevertView(): Promise<void> {
    return this.OnRevertView();
  }

  // ========================================
  // GRID/SORT/FILTER STATE BUILDERS
  // (Generalized from DataExplorer — no state-service / selectedEntity coupling.)
  // ========================================

  /**
   * Build a `GridState` from the save event. Priority: explicit columns from the
   * config panel → live grid state → entity `DefaultInView` fields. Returns null when no columns.
   */
  private buildGridState(event: ViewSaveEvent): MJUserViewEntity_IGridState | null {
    let columnSettings: MJUserViewEntity_IGridColumnSetting[];

    if (event.Columns.length > 0) {
      columnSettings = event.Columns.map((col, idx) => ({
        ID: col.fieldId,
        Name: col.fieldName,
        DisplayName: col.displayName,
        userDisplayName: col.userDisplayName,
        hidden: false,
        width: col.width || undefined,
        orderIndex: idx,
        pinned: col.pinned || undefined,
        format: col.format
      }));
    } else if (this.CurrentGridState?.columnSettings && this.CurrentGridState.columnSettings.length > 0) {
      columnSettings = this.CurrentGridState.columnSettings;
    } else if (this._entity) {
      columnSettings = this._entity.Fields
        .filter(f => f.DefaultInView)
        .map((f, idx) => ({
          ID: f.ID,
          Name: f.Name,
          DisplayName: f.DisplayNameOrName,
          hidden: false,
          width: f.DefaultColumnWidth || undefined,
          orderIndex: idx
        }));
      if (columnSettings.length === 0) {
        return null;
      }
    } else {
      return null;
    }

    const sortSettings = this.buildGridSortSettings(event);
    let aggregates = event.AggregatesConfig ?? undefined;
    if (!aggregates && this.CurrentGridState?.aggregates) {
      aggregates = this.CurrentGridState.aggregates;
    }

    return { columnSettings, sortSettings, aggregates };
  }

  /** Build grid sort settings (`{field, dir}[]`) from the save event, falling back to live state. */
  private buildGridSortSettings(event: ViewSaveEvent): MJUserViewEntity_IGridSortSetting[] | undefined {
    if (event.SortItems && event.SortItems.length > 0) {
      return event.SortItems.map(item => ({ field: item.field, dir: item.direction }));
    }
    if (event.SortField) {
      return [{ field: event.SortField, dir: event.SortDirection }];
    }
    if (this.CurrentGridState?.sortSettings && this.CurrentGridState.sortSettings.length > 0) {
      return this.CurrentGridState.sortSettings;
    }
    return undefined;
  }

  /** Applies SmartFilter, previewed SmartFilterWhereClause, and FilterState onto a view entity before save. */
  private applyFilterFieldsToView(view: MJUserViewEntityExtended, event: ViewSaveEvent): void {
    view.SmartFilterEnabled = event.SmartFilterEnabled;
    view.SmartFilterPrompt = event.SmartFilterPrompt;
    if (event.SmartFilterEnabled && event.SmartFilterWhereClause?.trim()) {
      view.SmartFilterWhereClause = event.SmartFilterWhereClause;
      if (event.SmartFilterExplanation !== undefined) {
        view.SmartFilterExplanation = event.SmartFilterExplanation;
      }
      view.WhereClause = event.SmartFilterWhereClause;
    } else if (!event.SmartFilterEnabled && event.SmartFilterWhereClause === '') {
      view.SmartFilterWhereClause = '';
      view.SmartFilterExplanation = '';
    }
    view.FilterState = this.buildFilterStateJson(event);
  }

  /** Build a `SortState` (`{field, direction}[]`) from the save event, falling back to live grid sort state. */
  private buildSortState(event: ViewSaveEvent): MJUserViewEntity_ISortStateItem[] | null {
    if (event.SortItems && event.SortItems.length > 0) {
      return event.SortItems.map(item => ({ field: item.field, direction: item.direction }));
    }
    if (event.SortField) {
      return [{ field: event.SortField, direction: event.SortDirection }];
    }
    if (this.CurrentGridState?.sortSettings && this.CurrentGridState.sortSettings.length > 0) {
      return this.CurrentGridState.sortSettings.map(s => ({ field: s.field, direction: s.dir }));
    }
    return null;
  }

  /** Serialize the filter state to JSON, defaulting to an empty filter. */
  private buildFilterStateJson(event: ViewSaveEvent): string {
    return event.FilterState
      ? JSON.stringify(event.FilterState)
      : JSON.stringify({ logic: 'and', filters: [] });
  }

  private refreshActiveViewTypeConfigsSnapshot(): void {
    const existing = this.CurrentViewEntity?.DisplayStateObject?.viewTypeConfigs;
    const live = this.entityViewerRef?.GetActiveViewTypeConfigs() ?? [];
    this.ActiveViewTypeConfigs = this.mergeViewTypeConfigs(existing, live);
  }

  private syncViewerAfterStudioSave(event: ViewSaveEvent): void {
    if (!this.entityViewerRef) {
      return;
    }
    this.entityViewerRef.RevertViewTypeConfigs();
    if (event.ViewTypeID && !UUIDsEqual(this.entityViewerRef.ActiveViewTypeId, event.ViewTypeID)) {
      this.entityViewerRef.SelectViewTypeById(event.ViewTypeID);
      // SelectViewTypeById emits AfterViewTypeChange; the save just persisted this exact ViewTypeID.
      this.cancelPendingPersonalAutoSave();
      this.ViewModified = false;
    }
  }

  /**
   * Build an `MJUserViewEntity_IDisplayState` merging existing display state with
   * live viewer `viewTypeConfigs` (Kanban/Chart/Pivot/etc.) and any grid, card, timeline,
   * or alternate base view settings emitted by the Unified View Studio.
   */
  private buildDisplayState(
    event: ViewSaveEvent,
    view?: MJUserViewEntityExtended | null
  ): MJUserViewEntity_IDisplayState | null {
    const existing = view?.DisplayStateObject ?? (event.SaveAsNew ? this.CurrentViewEntity?.DisplayStateObject : undefined);
    const liveViewTypeConfigs = this.entityViewerRef?.GetActiveViewTypeConfigs() ?? [];
    const eventViewTypeConfigs = event.ViewTypeConfigs ?? [];
    const hasConfigUpdates = liveViewTypeConfigs.length > 0 || eventViewTypeConfigs.length > 0;
    let mergedViewTypeConfigs = existing?.viewTypeConfigs;
    if (hasConfigUpdates) {
      const withLive = this.mergeViewTypeConfigs(existing?.viewTypeConfigs, liveViewTypeConfigs);
      mergedViewTypeConfigs = eventViewTypeConfigs.length > 0
        ? this.mergeViewTypeConfigs(withLive, eventViewTypeConfigs)
        : withLive;
    }
    const activeDefaultMode = this.resolveDefaultModeFromActiveViewType() ?? existing?.defaultMode ?? 'grid';

    if (
      !event.GridDisplayState &&
      !event.CardDisplayState &&
      !event.TimelineState &&
      !event.AlternateBaseView &&
      !existing &&
      !hasConfigUpdates
    ) {
      return null;
    }
    return {
      ...(existing ?? {}),
      defaultMode: activeDefaultMode,
      enabledModes: existing?.enabledModes,
      alternateBaseView: event.AlternateBaseView || undefined,
      timeline: event.TimelineState ?? existing?.timeline,
      grid: event.GridDisplayState ?? existing?.grid,
      cards: event.CardDisplayState ?? existing?.cards,
      ...(mergedViewTypeConfigs !== undefined ? { viewTypeConfigs: mergedViewTypeConfigs } : {})
    };
  }

  private buildViewTypeAliasResolutions(): Array<{ CanonicalId: string; Aliases: string[] }> {
    const byId = new UUIDMap<{ CanonicalId: string; Aliases: Set<string> }>();
    const addAliases = (canonicalId: string | null | undefined, candidates: Array<string | null | undefined>): void => {
      if (!canonicalId || !canonicalId.trim()) {
        return;
      }
      let entry = byId.Get(canonicalId);
      if (!entry) {
        entry = { CanonicalId: canonicalId, Aliases: new Set<string>() };
        byId.Set(canonicalId, entry);
      }
      for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
          entry.Aliases.add(candidate.trim());
        }
      }
    };

    const viewTypes = ViewTypeEngine.Instance?.ViewTypes ?? [];
    for (const vt of viewTypes) {
      addAliases(vt.ID, [vt.Name, vt.DisplayName, vt.DriverClass]);
    }
    const viewerOptions = this.entityViewerRef?.AvailableViewTypes ?? [];
    for (const opt of viewerOptions) {
      addAliases(opt.viewTypeId, [opt.key, opt.label, opt.descriptor?.Name, opt.descriptor?.DisplayName]);
    }

    return Array.from(byId.Values()).map(entry => ({
      CanonicalId: entry.CanonicalId,
      Aliases: Array.from(entry.Aliases),
    }));
  }

  private mergeViewTypeConfigs(
    existing: MJUserViewEntity_IDisplayState['viewTypeConfigs'],
    live: Array<{ viewTypeId: string; config: Record<string, unknown> }>
  ): Array<{ viewTypeId: string; config: Record<string, unknown> }> {
    const aliasResolutions = this.buildViewTypeAliasResolutions();
    const aliasById = IndexByUUID(aliasResolutions, r => r.CanonicalId);
    let merged = NormalizeViewTypeConfigs(existing, aliasResolutions).map(entry => ({
      viewTypeId: entry.viewTypeId,
      config: { ...entry.config },
    }));
    const normalizedLive = NormalizeViewTypeConfigs(live, aliasResolutions);
    for (const item of normalizedLive) {
      const aliases = aliasById.Get(item.viewTypeId)?.Aliases ?? [];
      merged = UpsertViewTypeConfig(merged, item.viewTypeId, { ...item.config }, 'merge', aliases);
    }
    return merged;
  }

  private resolveDefaultModeFromActiveViewType(): MJUserViewEntity_IDisplayState['defaultMode'] | undefined {
    const opt = this.entityViewerRef?.ActiveViewTypeOption;
    if (!opt) {
      return undefined;
    }
    const lower = (opt.label || opt.key || '').toLowerCase();
    if (lower.includes('card')) {
      return 'cards';
    }
    if (lower.includes('timeline')) {
      return 'timeline';
    }
    if (lower.includes('grid') || lower.includes('table')) {
      return 'grid';
    }
    return undefined;
  }

  /**
   * Whether a save event carries a filter the user would expect to be kept — a smart prompt with
   * actual text, or at least one traditional filter. Deliberately stricter than the config panel's
   * own `hasActiveFilters()`, which only looks at the traditional list.
   */
  private eventHasFilter(event: ViewSaveEvent): boolean {
    const hasSmartFilter = event.SmartFilterEnabled && !!event.SmartFilterPrompt?.trim();
    const hasTraditionalFilter = (event.FilterState?.filters?.length ?? 0) > 0;
    const hasAlternateBaseView = !!event.AlternateBaseView?.trim();
    return hasSmartFilter || hasTraditionalFilter || hasAlternateBaseView;
  }

  /** Longest suggested name we will build before eliding the smart prompt. */
  private static readonly SUGGESTED_NAME_MAX_LENGTH = 60;

  /**
   * Propose a name for a view being promoted out of the default view, so the user can accept it
   * with a single click. A smart prompt describes the view better than anything we could invent,
   * so it becomes the name (elided if long); a traditional filter gets a plain marker.
   */
  private buildSuggestedViewName(event: ViewSaveEvent): string {
    const entityName = this._entity?.DisplayNameOrName ?? this._entity?.Name ?? 'View';
    const prompt = event.SmartFilterEnabled ? event.SmartFilterPrompt?.trim() : '';
    if (!prompt) {
      if (event.AlternateBaseView?.trim()) {
        const abv = this._entity?.GetAlternateBaseView(event.AlternateBaseView.trim());
        return `${entityName} — ${abv?.EffectiveDisplayName ?? event.AlternateBaseView.trim()}`;
      }
      return `${entityName} — Filtered`;
    }

    const budget = ViewWorkspaceComponent.SUGGESTED_NAME_MAX_LENGTH - entityName.length - ' — '.length;
    const suffix = prompt.length > budget ? `${prompt.slice(0, Math.max(budget - 1, 1)).trimEnd()}…` : prompt;
    return `${entityName} — ${suffix}`;
  }

  /** Build a {@link ViewConfigSummary} from a pending save event, for the quick-save dialog. */
  private buildConfigSummary(event: ViewSaveEvent): ViewConfigSummary {
    return {
      ColumnCount: event.Columns.length,
      FilterCount: event.FilterState?.filters?.length ?? 0,
      SortCount: event.SortItems.length,
      SmartFilterActive: event.SmartFilterEnabled && !!event.SmartFilterPrompt?.trim(),
      SmartFilterPrompt: event.SmartFilterPrompt,
      AggregateCount: event.AggregatesConfig?.expressions?.filter(a => a.enabled !== false).length ?? 0
    };
  }

  // ========================================
  // GRID STATE PARSE / DEFAULTS
  // ========================================

  /**
   * Parse a view's `GridState` into a {@link ViewGridState}, validating columns/sorts against the
   * current entity to avoid stale fields from a previous entity. Returns null when no valid columns.
   */
  private parseViewGridState(view: MJUserViewEntityExtended): ViewGridState | null {
    if (!view.GridState) {
      return null;
    }
    try {
      // Detached copy: the grid and config panel edit this state in place (e.g. aggregate reorder),
      // and edits through the live accessor would dirty the view even when the user cancels.
      const parsed = ToPlainJSON(view.GridStateObject);
      if (parsed && Array.isArray(parsed.columnSettings)) {
        const validColumns = this._entity
          ? parsed.columnSettings.filter(
              (col: MJUserViewEntity_IGridColumnSetting) => this._entity!.Fields.some(f => f.Name === col.Name)
            )
          : parsed.columnSettings;
        const validSorts = this._entity
          ? (parsed.sortSettings || []).filter(
              (s: MJUserViewEntity_IGridSortSetting) => this._entity!.Fields.some(f => f.Name === s.field)
            )
          : parsed.sortSettings || [];

        if (validColumns.length > 0) {
          return {
            columnSettings: validColumns,
            sortSettings: validSorts,
            aggregates: parsed.aggregates || undefined
          };
        }
      }
      return null;
    } catch (error) {
      LogError(`[ViewWorkspace] Failed to parse GridState: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Load the per-user default grid state for the current entity from `UserInfoEngine`, validating
   * columns/sorts against the entity. Returns null when none saved.
   */
  private loadUserDefaultGridState(): ViewGridState | null {
    if (!this._entity) {
      return null;
    }
    try {
      const settingKey = `default-view-setting/${this._entity.Name}`;
      const savedState = UserInfoEngine.Instance.GetSetting(settingKey);
      if (savedState) {
        const gridState = JSON.parse(savedState);
        if (gridState && Array.isArray(gridState.columnSettings)) {
          const validColumns = gridState.columnSettings.filter(
            (col: { Name: string }) => this._entity!.Fields.some(f => f.Name === col.Name)
          );
          const validSorts = (gridState.sortSettings || []).filter(
            (s: { field: string }) => this._entity!.Fields.some(f => f.Name === s.field)
          );
          if (validColumns.length > 0) {
            return { columnSettings: validColumns, sortSettings: validSorts };
          }
        }
      }
    } catch (error) {
      LogError(`[ViewWorkspace] Failed to load user default grid state: ${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
  }
}
