import {
    Component,
    Input,
    Output,
    EventEmitter,
    HostListener,
    OnDestroy,
    ViewChild,
    ViewChildren,
    ViewContainerRef,
    QueryList,
    ElementRef,
    Optional,
    ChangeDetectorRef,
    ApplicationRef,
    Injector,
    ComponentRef,
    createComponent,
    EnvironmentInjector,
    Type,
    ViewEncapsulation
} from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CompositeKey, EntityInfo, GetLocalTimeZone, Metadata, PropertyResolutionContext, PropertyValue, RunView, type UserInfo } from '@memberjunction/core';
import { MJGlobal, UUIDsEqual, UUIDSet, EscapeHTML } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { DashboardEngine, MJDashboardEntity, MJDashboardPartTypeEntity, MJDashboardCategoryEntity } from '@memberjunction/core-entities';
import { MJAnnouncerService } from '@memberjunction/ng-ui-components';
import {
    BuildBoundRecordPropertyValues,
    GetDashboardBoundEntityName,
    IsEntityBoundDashboard,
    ResolveBoundCompositeKey,
    ValidateDashboardConfig,
} from '@memberjunction/dashboards-core';
import { MJ_VISITED_DASHBOARD_IDS } from '@memberjunction/ng-data-viewer';
import type { WidgetSurface } from '@memberjunction/interactive-component-types';
import { BreadcrumbNavigateEvent } from '../breadcrumb/dashboard-breadcrumb.component';
import { ResolvedLayoutConfig } from 'golden-layout';
import {
    DashboardConfig,
    DashboardPanel,
    PanelConfig,
    PanelInteractionEvent,
    DashboardConfigChangedEvent,
    LayoutChangedEvent,
    DashboardNavRequestEvent,
    CreateDefaultDashboardConfig,
    DEFAULT_DASHBOARD_SETTINGS,
    GeneratePanelId,
    ExtractPanelsFromLayout,
    FindPanelInLayout,
    ResolveDashboardLayoutMode
} from '../models/dashboard-types';
import {
    ApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder,
    CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX,
    CARD_GRID_DRAG_SWAP_HYSTERESIS_PX,
    CARD_GRID_EDGE_SCROLL_ZONE_PX,
    CARD_GRID_MIN_COL_SPAN,
    CardGridEditingLayerScope,
    CardGridItemHitRect,
    CardGridRowMember,
    CardGridUserOverrides,
    CardGridUserPlacementOverride,
    CardGridWidgetDescriptor,
    CardGridWidgetRef,
    ClearCardGridUserOverrides,
    ComputeEdgeAutoScrollDelta,
    ComputeLandingZoneRenderIndex,
    ComputeMicroRowSpanFromHeightPx,
    ComputeReorderedPlacementIds,
    ComputeRowRebalanceColSpans,
    ComputeStartNewRowForDrop,
    DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_GAP_PX,
    DEFAULT_CARD_GRID_ROW_SPAN,
    DEFAULT_CARD_GRID_ROW_UNIT_PX,
    FormatColSpanLabel,
    FormatPlacementDimensionsLabel,
    LoadCardGridUserOverrides,
    MAX_CARD_GRID_HEIGHT_PX,
    MIN_CARD_GRID_HEIGHT_PX,
    ResetCardGridResult,
    ResetCardGridToDefault,
    ResolvedCardGridLayout,
    ResolvedCardGridPlacement,
    ResolveGridDropTargetFromPoint,
    ResolveLayeredCardGridLayout,
    ResolvePlacementSizeClass,
    SaveCardGridUserOverrides,
    SnapColSpanFromWidth,
    SnapHeightPx,
    StepColSpanPreset,
    StepHeightPx,
    ValidateCardGridLayout
} from '../models/card-grid-layout';
import { CleanupPlacementUserState, WidgetUserSettingsStore } from '../models/widget-discovery';
import { GoldenLayoutWrapperService, StackActionEvent } from '../services/golden-layout-wrapper.service';
import { InsertPanel, FindPanelPath, DescribePath, type PanelPosition } from '../models/dashboard-layout-editor';
import { BaseDashboardPart } from '../parts/base-dashboard-part';
import type { ComponentPartComponent } from '../parts/component-part.component';
import {
    DashboardPartContext,
    DashboardPartEventArgs,
    DashboardPartInterface,
    DashboardProperty,
    DashboardPropertyResolver,
    DashboardWire,
    GetInputMappings,
    NormalizeEventValue,
    RECORD_SELECTED_EVENT,
    ROW_SELECTED_EVENT,
} from '../models/dashboard-properties';
import { ValidateDashboardBindings } from '../models/dashboard-config-validator';
import { LoadPartInterface } from '../models/dashboard-part-interfaces';

export type DashboardLayoutReadyState =
    | 'pending-dashboard'
    | 'pending-parts'
    | 'waiting-for-size'
    | 'initializing'
    | 'ready'
    | 'error';

export interface DashboardLayoutLifecycleEvent {
    state: DashboardLayoutReadyState;
    dashboardId?: string;
    reason?: string;
    error?: Error;
}

/** Active resize axis for 2D Bento Card Grid resize handles. */
export type CardGridResizeAxis = 'width' | 'height' | 'both';

/** Live floating drag ghost state rendered while dragging a Card Grid card. */
export interface CardGridDragGhostState {
    PlacementId: string;
    Title: string;
    Icon: string;
    DimensionsLabel: string;
    ColSpan: number;
    RowSpan: number;
    ClientX: number;
    ClientY: number;
}

/** Event payload emitted when a Card Grid placement is reordered (and/or moved to a new row). */
export interface CardGridPlacementReorderedEvent {
    placementId: string;
    targetIndex: number;
    orderedIds: string[];
    startNewRowOverrides?: Record<string, boolean>;
    /** Rebalanced `colSpan` overrides applied when dropping `'beside'` into a narrower or full row. */
    colSpanOverrides?: Record<string, number>;
}

/** Event payload emitted when a Card Grid placement is resized in 1D or 2D. */
export interface CardGridPlacementResizedEvent {
    placementId: string;
    colSpan: number;
    rowSpan: number;
    /** Explicit height in pixels snapped to 48px increments, `null` when reset to Auto, or `undefined` when unchanged. */
    heightPx?: number | null;
}

/** Event payload emitted when an admin toggles a Card Grid placement's locked state. */
export interface CardGridPlacementLockToggledEvent {
    PlacementId: string;
    Locked: boolean;
}

const LAYOUT_CONTAINER_SIZE_TIMEOUT_MS = 10_000;
/** Time a layout build waits after its parts are created, before its final size update. */
const LAYOUT_SETTLE_DELAY_MS = 100;
/** Viewport width threshold (px) below which Card Grid switches to single-column touch-friendly mode. */
const CARD_GRID_MOBILE_BREAKPOINT_PX = 768; // Viewport width threshold for full-page mobile stacking
const COMPACT_CARD_GRID_MOBILE_BREAKPOINT_PX = 560; // Container width threshold below which CompactEmbedded Card Grid stacks to 1 column
const BOUND_PICKER_DEBOUNCE_MS = 220; // Debounce delay before issuing RunView autocomplete queries in the Entity Record Picker
const BOUND_PICKER_MAX_RESULTS = 25; // Maximum autocomplete candidates returned per Entity Record Picker lookup

/** Lightweight autocomplete option displayed inside the generic Entity Record Picker bar. */
export interface BoundRecordPickerOption {
    readonly Key: CompositeKey;
    readonly KeySegment: string;
    readonly Label: string;
    readonly Subtitle: string;
    readonly RawRecord: Record<string, unknown>;
}

/**
 * Main dashboard viewer component.
 * Renders a configurable dashboard with draggable/resizable panels using Golden Layout.
 *
 * This component is GENERIC and has no routing dependencies.
 * Navigation events are bubbled up for the parent component to handle.
 */
@Component({
  standalone: false,
    selector: 'mj-dashboard-viewer',
    templateUrl: './dashboard-viewer.component.html',
    styleUrls: ['./dashboard-viewer.component.css'],
    encapsulation: ViewEncapsulation.None
})
export class DashboardViewerComponent extends BaseAngularComponent implements OnDestroy {
    /** Reorder announcements share one key, so a newer one replaces an older one still waiting to be read. */
    private static readonly CARD_GRID_REORDER_ANNOUNCEMENT_KEY = 'card-grid-reorder';

    // ========================================
    // Inputs
    // ========================================

    private _dashboard: MJDashboardEntity | null = null;
    private _dashboardId: string | null = null;

    /** The dashboard entity to display */
    @Input()
    set Dashboard(value: MJDashboardEntity | null) {
        const previous = this._dashboard;
        this._dashboard = value;
        if (value && value !== previous) {
            // A host may hand over a rebuilt entity for the SAME dashboard on every reorder (Core Home does).
            // Only a different dashboard invalidates a pending move-button focus restore.
            if (!previous || !UUIDsEqual(previous.ID, value.ID)) {
                this.pendingCardMoveFocus = null;
            }
            this.onDashboardChanged();
        }
    }
    get Dashboard(): MJDashboardEntity | null {
        return this._dashboard;
    }

    /** @deprecated Use {@link Dashboard}. */
    get dashboard(): MJDashboardEntity | null {
      return this.Dashboard;
    }
    /** @deprecated Use {@link Dashboard}. */
    @Input() set dashboard(value: MJDashboardEntity | null) {
      this.Dashboard = value;
    }

    /** Alternative: Load dashboard by ID */
    @Input()
    set DashboardId(value: string | null) {
        const previous = this._dashboardId;
        this._dashboardId = value;
        if (value && value !== previous) {
            this.loadDashboardById(value);
        }
    }
    get DashboardId(): string | null {
        return this._dashboardId;
    }

    /** @deprecated Use {@link DashboardId}. */
    get dashboardId(): string | null {
      return this.DashboardId;
    }
    /** @deprecated Use {@link DashboardId}. */
    @Input() set dashboardId(value: string | null) {
      this.DashboardId = value;
    }

    /** Whether the dashboard is in edit mode */
    private _isEditing = false;

    @Input()
    set IsEditing(value: boolean) {
        const previous = this._isEditing;
        this._isEditing = value;
        if (value !== previous) {
            if (!value) {
                this.pendingCardMoveFocus = null;
                this.CancelActiveCardGridDrag();
                this.CancelActiveCardGridResize();
                this.clearCatalogDragState();
            }
            if (value && this.layoutDeferredForBoundPick && this.config) {
                this.layoutDeferredForBoundPick = false;
                const nextGen = ++this._layoutInitGeneration;
                void this.initializeLayout(nextGen, false);
            } else if (this._glService) {
                this.updatePanelEditModes();
            } else {
                this.updateCardGridChildEditModes();
            }
        }
    }
    get IsEditing(): boolean {
        return this._isEditing;
    }

    /** @deprecated Use {@link IsEditing}. */
    get isEditing(): boolean {
      return this.IsEditing;
    }
    /** @deprecated Use {@link IsEditing}. */
    @Input() set isEditing(value: boolean) {
      this.IsEditing = value;
    }

    /**
     * Whether the user may edit this dashboard. An empty dashboard then offers Add part in view mode
     * too; the host decides how to get into edit mode.
     */
    @Input() CanEdit = false;

    /** Whether to show the toolbar */
    private _showToolbar = true;

    @Input()
    set ShowToolbar(value: boolean) {
        this._showToolbar = value;
    }
    get ShowToolbar(): boolean {
        return this._showToolbar;
    }

    /** @deprecated Use {@link ShowToolbar}. */
    get showToolbar(): boolean {
      return this.ShowToolbar;
    }
    /** @deprecated Use {@link ShowToolbar}. */
    @Input() set showToolbar(value: boolean) {
      this.ShowToolbar = value;
    }

    /** Whether to auto-save layout changes */
    private _autoSave = false;

    @Input()
    set AutoSave(value: boolean) {
        this._autoSave = value;
    }
    get AutoSave(): boolean {
        return this._autoSave;
    }

    /** @deprecated Use {@link AutoSave}. */
    get autoSave(): boolean {
      return this.AutoSave;
    }
    /** @deprecated Use {@link AutoSave}. */
    @Input() set autoSave(value: boolean) {
      this.AutoSave = value;
    }

    /** Whether to show the breadcrumb navigation */
    @Input() ShowBreadcrumb = true;

    /** @deprecated Use {@link ShowBreadcrumb}. */
    @Input() set showBreadcrumb(value: DashboardViewerComponent['ShowBreadcrumb']) {
      this.ShowBreadcrumb = value;
    }
    /** @deprecated Use {@link ShowBreadcrumb}. */
    get showBreadcrumb(): DashboardViewerComponent['ShowBreadcrumb'] {
      return this.ShowBreadcrumb;
    }

    /** Whether to show the "Open in Tab" button (for embedded dashboards) */
    @Input() ShowOpenInTabButton = false;

    /** @deprecated Use {@link ShowOpenInTabButton}. */
    @Input() set showOpenInTabButton(value: DashboardViewerComponent['ShowOpenInTabButton']) {
      this.ShowOpenInTabButton = value;
    }
    /** @deprecated Use {@link ShowOpenInTabButton}. */
    get showOpenInTabButton(): DashboardViewerComponent['ShowOpenInTabButton'] {
      return this.ShowOpenInTabButton;
    }

    /** Whether to show the Edit button */
    @Input() ShowEditButton = true;

    /** @deprecated Use {@link ShowEditButton}. */
    @Input() set showEditButton(value: DashboardViewerComponent['ShowEditButton']) {
      this.ShowEditButton = value;
    }
    /** @deprecated Use {@link ShowEditButton}. */
    get showEditButton(): DashboardViewerComponent['ShowEditButton'] {
      return this.ShowEditButton;
    }

    /** All categories for breadcrumb path resolution */
    @Input() Categories: MJDashboardCategoryEntity[] = [];

    /** Explicit role IDs used for Card Grid layered layout resolution (falls back to CurrentUser roles). */
    @Input() UserRoleIds: string[] = [];

    /** Optional explicit Card Grid user overrides (when omitted, hydrated from UserInfoEngine). */
    @Input()
    set UserOverrides(value: CardGridUserOverrides | null) {
        this._explicitUserOverrides = value;
        if (this.config && this.IsCardGridMode) {
            if (this.tryApplyLayoutWidthOnlyUpdate(value)) {
                return;
            }
            void this.initializeCardGridLayout(this._layoutInitGeneration);
        }
    }
    get UserOverrides(): CardGridUserOverrides | null {
        return this._explicitUserOverrides;
    }
    private _explicitUserOverrides: CardGridUserOverrides | null = null;

    /** Target widget host surface when rendering Card Grid placements (defaults to `'dashboard'`). */
    @Input() WidgetSurface: WidgetSurface = 'dashboard';

    /** Permits author-only preview of unapproved components in Card Grid mode (P10). */
    @Input() AllowAuthorPreview = false;

    /** Optional `UserInfoEngine` store adapter (primarily for deterministic testing). */
    @Input() UserSettingsStore: WidgetUserSettingsStore | null = null;

    /** Optional Gate G11 widget resolver invoked when validating Card Grid saves. */
    @Input() CardGridWidgetResolver: ((widgetRef: CardGridWidgetRef) => CardGridWidgetDescriptor | null | undefined) | null = null;

    /** Whether to render the floating glass customization bar in Card Grid edit mode. */
    @Input() ShowCardGridFloatingBar = true;

    /** When true, hides the bottom floating bar on mobile viewports (<= 768px) because the host header already provides Add Widget / Done controls. */
    @Input() HideFloatingBarOnMobile = false;

    /** True when the host manages overrides and wants the floating bar's Reset button shown. */
    @Input() CardGridHasOverrides: boolean | null = null;

    /** Number of hidden base placements available to restore (displayed as a subtle pill when > 0). */
    @Input() CardGridHiddenCount = 0;

    /** True when the host's Widget Gallery is currently open (highlights the floating bar's Add Widget button). */
    @Input() CardGridCatalogOpen = false;

    /**
     * Active layer scope being edited in Customize mode:
     * - `'user'` (default): personal overrides; locked placements cannot be moved, resized, or removed.
     * - `'global'` / `'role'`: admin authoring Org Default or Role layer; locked placements CAN be edited.
     */
    private _editingLayerScope: CardGridEditingLayerScope = 'user';
    @Input()
    set EditingLayerScope(value: CardGridEditingLayerScope) {
        const normalized: CardGridEditingLayerScope = value === 'global' || value === 'role' ? value : 'user';
        if (normalized !== this._editingLayerScope) {
            this._editingLayerScope = normalized;
            this.updateCardGridChildEditModes();
            this.cdr.markForCheck();
        }
    }
    get EditingLayerScope(): CardGridEditingLayerScope {
        return this._editingLayerScope;
    }

    /** When true (admin editing Org/Role layer), renders a clickable Lock/Unlock toggle on each card's customize bar. */
    @Input() CanToggleLock = false;

    /** When true, shows a Properties & Wires trigger in the floating Card Grid customization bar. */
    @Input() ShowCardGridPropertiesButton = false;

    /**
     * Values for the dashboard's properties, keyed by property name, set once by the host (for
     * example a chapter space's chapter). Each part takes them through its own input mappings. A host
     * value always wins over a wired event's value and over the property's default; null or undefined
     * counts as not set. Unset (the default) on a dashboard without properties changes nothing.
     */
    @Input()
    set Properties(value: Record<string, PropertyValue> | null) {
        this._hostProperties = value;
        this.propertyResolver?.SetHostValues(this.computeEffectiveHostPropertyValues());
        this.pushPropertyContexts();
    }
    get Properties(): Record<string, PropertyValue> | null {
        return this._hostProperties;
    }
    private _hostProperties: Record<string, PropertyValue> | null = null;

    /**
     * Primary key (`CompositeKey` or compact URL key segment) supplied by an embedded host
     * (such as Grid Row Expansion or an Entity Form) for an entity-bound Record Dashboard.
     * When supplied, the generic Entity Record Picker bar is hidden and bound property values
     * are pushed to every part immediately.
     */
    @Input()
    set BoundRecordKey(value: CompositeKey | string | null) {
        const prevSig = this.boundKeySignature(this._boundRecordKey);
        const nextSig = this.boundKeySignature(value);
        if (prevSig === nextSig) {
            return;
        }
        this._boundRecordKey = value ?? null;
        if (!nextSig) {
            this._boundRecord = null;
        } else if (this._boundRecord !== null) {
            const recordCameFromPick = this._boundRecord === this.PickedBoundRecord;
            if (recordCameFromPick) {
                if (nextSig.toLowerCase() !== this.boundKeySignature(this.PickedBoundRecordKey).toLowerCase()) {
                    this._boundRecord = null;
                }
            } else if (this.BoundEntityInfo) {
                const recordKey = ResolveBoundCompositeKey(this.BoundEntityInfo, this._boundRecord);
                const recordSig = this.boundKeySignature(recordKey);
                if (recordSig && recordSig.toLowerCase() !== nextSig.toLowerCase()) {
                    this._boundRecord = null;
                }
            }
        }
        this.onBoundRecordInputChanged();
    }
    get BoundRecordKey(): CompositeKey | string | null {
        return this._boundRecordKey;
    }
    private _boundRecordKey: CompositeKey | string | null = null;

    /**
     * Optional pre-loaded record object supplied by an embedded host alongside (or instead of)
     * `BoundRecordKey`. Populates PK fields plus `@record.<Field>` values with zero extra roundtrip.
     */
    @Input()
    set BoundRecord(value: Record<string, unknown> | null) {
        if (value === this._boundRecord) return;
        this._boundRecord = value ?? null;
        this.onBoundRecordInputChanged();
    }
    get BoundRecord(): Record<string, unknown> | null {
        return this._boundRecord;
    }
    private _boundRecord: Record<string, unknown> | null = null;

    /**
     * Enables compact embedded chrome (hides breadcrumb/toolbar, removes full-height scroll lock
     * on Card Grid so side-by-side Bento panels flow cleanly inside Grid Row Expansion panels, and
     * gives Golden Layout an explicit embedded height).
     */
    /**
     * When `true` (default on full-page tabs), an entity-bound dashboard keeps the generic Entity
     * Record Picker visible even when an initial `BoundRecordKey` arrives from the URL so the user
     * can switch records freely. Embedded hosts (such as Grid Row Expansion) set this to `false`.
     */
    @Input() AllowRecordPicker = true;

    @Input()
    set CompactEmbedded(value: boolean) {
        const next = Boolean(value);
        if (next === this._compactEmbedded) return;
        this._compactEmbedded = next;
        this.syncCompactResizeObserver();
        this.updateMobileCardGridState();
        this.cdr.markForCheck();
    }
    get CompactEmbedded(): boolean {
        return this._compactEmbedded;
    }
    private _compactEmbedded = false;

    /** Active ancestor dashboard IDs propagated to nested parts to guard against recursive dashboard cycles. */
    @Input() VisitedDashboardIds: readonly string[] = [];

    /** Emitted when the user selects or clears a record in the generic Entity Record Picker bar. */
    @Output() BoundRecordKeyChange = new EventEmitter<string | null>();

    // Generic Entity Record Picker state (used when an entity-bound dashboard is opened directly without host binding)
    public PickerSearchText = '';
    public PickerDropdownOpen = false;
    public PickerLoading = false;
    public PickerError: string | null = null;
    public PickerOptions: BoundRecordPickerOption[] = [];
    public PickerActiveIndex = -1;
    public PickedBoundRecordKey: CompositeKey | null = null;
    public PickedBoundRecord: Record<string, unknown> | null = null;
    public PickedBoundRecordLabel = '';

    private static nextPickerInstanceId = 0;
    public readonly PickerInstanceId = ++DashboardViewerComponent.nextPickerInstanceId;
    public get PickerListboxId(): string {
        return `bound-record-picker-listbox-${this.PickerInstanceId}`;
    }
    public PickerOptionId(index: number): string {
        return `bound-record-opt-${this.PickerInstanceId}-${index}`;
    }

    private pickerDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private compactResizeObserver: ResizeObserver | null = null;
    private documentClickListener: ((event: MouseEvent) => void) | null = null;
    private pickerSearchGeneration = 0;
    private boundLabelGeneration = 0;
    private layoutDeferredForBoundPick = false;

    /** Works out the dashboard's property values: host, then wired events, then defaults. */
    private propertyResolver: DashboardPropertyResolver | null = null;

    /** Why the last save was refused (a broken mapping or wire), or null. */
    public LastSaveError: string | null = null;

    /**
     * Computed: Should the toolbar be visible?
     * Auto-hides when showToolbar=false OR when all toolbar elements are disabled
     */
    public get ShouldShowToolbar(): boolean {
        if (this._compactEmbedded || !this._showToolbar) {
            return false;
        }
        // If all elements are hidden, hide the toolbar entirely
        return this.ShowBreadcrumb || this.ShowOpenInTabButton || this.ShowEditButton;
    }

    /** Trimmed `BoundEntityName` declared on the active dashboard config, or `null` when standalone. */
    public get BoundEntityName(): string | null {
        return GetDashboardBoundEntityName(this.config);
    }

    /** Resolved `EntityInfo` for `BoundEntityName` via `this.ProviderToUse`, or `null`. */
    public get BoundEntityInfo(): EntityInfo | null {
        const entityName = this.BoundEntityName;
        if (!entityName) return null;
        return this.ProviderToUse?.EntityByName?.(entityName) ?? null;
    }

    /** Display name for the bound entity shown in the Record Picker bar and empty state. */
    public get BoundEntityDisplayName(): string {
        return this.BoundEntityInfo?.DisplayNameOrName || this.BoundEntityName || 'Record';
    }

    /** Font Awesome icon class for the bound entity. */
    public get BoundEntityIcon(): string {
        const raw = this.BoundEntityInfo?.Icon?.trim();
        if (!raw) return 'fa-solid fa-database';
        return /fa-(solid|regular|brands|light|thin|duotone)/.test(raw) ? raw : `fa-solid ${raw}`;
    }

    /** True when the active dashboard config declares a non-empty `BoundEntityName`. */
    public get IsEntityBound(): boolean {
        return IsEntityBoundDashboard(this.config);
    }

    /** True when an embedded host supplied either `BoundRecordKey` or `BoundRecord`. */
    public get HasHostBoundRecord(): boolean {
        if (this._boundRecord !== null) return true;
        if (this._boundRecordKey === null) return false;
        if (typeof this._boundRecordKey === 'string') {
            return this._boundRecordKey.trim().length > 0;
        }
        return (this._boundRecordKey.KeyValuePairs?.length ?? 0) > 0;
    }

    /**
     * True when the generic Entity Record Picker bar should be shown: the dashboard is entity-bound,
     * opened directly (neither `BoundRecordKey` nor `BoundRecord` was supplied by a host), and not
     * running in `CompactEmbedded` mode.
     */
    public get ShowBoundRecordPicker(): boolean {
        return this.IsEntityBound && !this._compactEmbedded && this.AllowRecordPicker;
    }

    /** True when a bound record context is currently available (from host OR user picker selection). */
    public get HasEffectiveBoundRecord(): boolean {
        return this.HasHostBoundRecord || this.PickedBoundRecordKey !== null || this.PickedBoundRecord !== null;
    }

    /**
     * True when an entity-bound dashboard is opened directly in view mode without a selected record yet:
     * renders a clean empty-state prompt instead of unparameterized/broken parts.
     */
    public get ShowAwaitingBoundRecordState(): boolean {
        return this.IsEntityBound && !this.HasEffectiveBoundRecord && !this.IsEditing;
    }

    /** Effective ancestor dashboard IDs including this dashboard's own ID for nested cycle protection. */
    public get EffectiveVisitedDashboardIds(): string[] {
        const parentVisited = typeof this.injector?.get === 'function'
            ? (this.injector.get(MJ_VISITED_DASHBOARD_IDS, null, { optional: true }) ?? [])
            : [];
        const seen = new UUIDSet();
        const merged: string[] = [];
        const candidates = [...parentVisited, ...(this.VisitedDashboardIds ?? [])];
        if (this._dashboard?.ID) {
            candidates.push(this._dashboard.ID);
        }
        for (const id of candidates) {
            const trimmed = id?.trim();
            if (trimmed && !seen.Has(trimmed)) {
                seen.Add(trimmed);
                merged.push(trimmed);
            }
        }
        return merged;
    }

    /** @deprecated Use {@link ShouldShowToolbar}. */
    public get shouldShowToolbar(): boolean {
      return this.ShouldShowToolbar;
    }

    // ========================================
    // Outputs
    // ========================================

    /** Emitted when dashboard configuration changes */
    @Output() configChanged = new EventEmitter<DashboardConfigChangedEvent>();

    /** Emitted when a panel requests navigation to another resource */
    @Output() NavigationRequested = new EventEmitter<DashboardNavRequestEvent>();

    /**
     * @deprecated Use {@link NavigationRequested}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (navigationRequested) keeps working. Must stay AFTER NavigationRequested: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() navigationRequested = this.NavigationRequested;

    /** Emitted when a panel interaction occurs */
    @Output() PanelInteraction = new EventEmitter<PanelInteractionEvent>();

    /**
     * @deprecated Use {@link PanelInteraction}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (panelInteraction) keeps working. Must stay AFTER PanelInteraction: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() panelInteraction = this.PanelInteraction;

    /** Emitted when the dashboard is saved */
    @Output() DashboardSaved = new EventEmitter<MJDashboardEntity>();

    /**
     * @deprecated Use {@link DashboardSaved}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (dashboardSaved) keeps working. Must stay AFTER DashboardSaved: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() dashboardSaved = this.DashboardSaved;

    /** Emitted when an error occurs */
    @Output() error = new EventEmitter<{ message: string; error?: Error }>();

    /** Emitted when edit mode changes */
    @Output() EditModeChanged = new EventEmitter<boolean>();

    /**
     * @deprecated Use {@link EditModeChanged}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (editModeChanged) keeps working. Must stay AFTER EditModeChanged: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() editModeChanged = this.EditModeChanged;

    /** Emitted when user navigates via breadcrumb */
    @Output() BreadcrumbNavigate = new EventEmitter<BreadcrumbNavigateEvent>();

    /**
     * @deprecated Use {@link BreadcrumbNavigate}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (breadcrumbNavigate) keeps working. Must stay AFTER BreadcrumbNavigate: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() breadcrumbNavigate = this.BreadcrumbNavigate;

    /** Emitted when user clicks "Open in Tab" button */
    @Output() OpenInTab = new EventEmitter<{ dashboardId: string; dashboardName: string }>();

    /**
     * @deprecated Use {@link OpenInTab}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (openInTab) keeps working. Must stay AFTER OpenInTab: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() openInTab = this.OpenInTab;

    /** Emitted as the Golden Layout viewer moves through dashboard/layout readiness states. */
    @Output() LayoutLifecycle = new EventEmitter<DashboardLayoutLifecycleEvent>();

    /**
     * @deprecated Use {@link LayoutLifecycle}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (layoutLifecycle) keeps working. Must stay AFTER LayoutLifecycle: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() layoutLifecycle = this.LayoutLifecycle;

    /** Emitted once Golden Layout has initialized with a non-zero container and updated its size. */
    @Output() LayoutReady = new EventEmitter<void>();

    /**
     * @deprecated Use {@link LayoutReady}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (layoutReady) keeps working. Must stay AFTER LayoutReady: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() layoutReady = this.LayoutReady;

    /** Emitted when layout initialization is deferred because the container cannot be initialized yet. */
    @Output() LayoutDeferred = new EventEmitter<{ reason: string }>();

    /**
     * @deprecated Use {@link LayoutDeferred}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (layoutDeferred) keeps working. Must stay AFTER LayoutDeferred: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() layoutDeferred = this.LayoutDeferred;

    /** Emitted when a Card Grid placement is directly reordered via direct-manipulation drag-and-drop. */
    @Output() CardGridPlacementReordered = new EventEmitter<CardGridPlacementReorderedEvent>();

    /** Emitted when a Card Grid placement is directly resized via the edge/corner drag handle or keyboard. */
    @Output() CardGridPlacementResized = new EventEmitter<CardGridPlacementResizedEvent>();

    /** Emitted when an admin toggles a Card Grid placement's lock status via the customize bar lock control. */
    @Output() CardGridPlacementLockToggled = new EventEmitter<CardGridPlacementLockToggledEvent>();

    /** Emitted when the user clicks "+ Add Widget" in the floating glass customization bar. */
    @Output() CardGridAddWidgetRequested = new EventEmitter<void>();

    /** Emitted when the user clicks "Reset" in the floating glass customization bar. */
    @Output() CardGridResetRequested = new EventEmitter<void>();

    /** Emitted when the user clicks "Done" in the floating glass customization bar. */
    @Output() CardGridDoneCustomizing = new EventEmitter<void>();

    /** Emitted when the user clicks "Properties" in the floating Card Grid customization bar. */
    @Output() CardGridPropertiesRequested = new EventEmitter<void>();

    /** Emitted when the user drops a widget from the Widget Gallery directly onto the Card Grid canvas. */
    @Output() CardGridWidgetDropped = new EventEmitter<{
        widgetId: string;
        targetIndex: number;
    }>();

    // ========================================
    // View Children
    // ========================================

    @ViewChild('cardGridCanvas')
    public CardGridCanvasEl?: ElementRef<HTMLElement>;

    @ViewChild('cardGridContainer')
    public CardGridContainerEl?: ElementRef<HTMLElement>;

    @ViewChild('layoutContainer', { static: true }) LayoutContainer!: ElementRef<HTMLElement>;

    @ViewChildren('cardGridSlot', { read: ViewContainerRef })
    public CardGridSlots?: QueryList<ViewContainerRef>;

    /** @deprecated Use {@link LayoutContainer}. */
    get layoutContainer(): ElementRef<HTMLElement> {
      return this.LayoutContainer;
    }
    /** @deprecated Use {@link LayoutContainer}. */
    set layoutContainer(value: ElementRef<HTMLElement>) {
      this.LayoutContainer = value;
    }

    // ========================================
    // State
    // ========================================

    public isLoading = false;
    public config: DashboardConfig | null = null;
    public PartTypes: MJDashboardPartTypeEntity[] = [];

    /** @deprecated Use {@link PartTypes}. */
    public get partTypes(): MJDashboardPartTypeEntity[] {
      return this.PartTypes;
    }
    /** @deprecated Use {@link PartTypes}. */
    public set partTypes(value: MJDashboardPartTypeEntity[]) {
      this.PartTypes = value;
    }
    public HasUnsavedChanges = false;

    /** @deprecated Use {@link HasUnsavedChanges}. */
    public get hasUnsavedChanges() {
      return this.HasUnsavedChanges;
    }
    /** @deprecated Use {@link HasUnsavedChanges}. */
    public set hasUnsavedChanges(value) {
      this.HasUnsavedChanges = value;
    }

    /** The saved configuration (UIConfigDetails) the layout was loaded from or last saved as. */
    private _loadedConfigDetails: string | null = null;

    /** Resolved Card Grid layout when `layoutMode === 'card-grid'`. */
    public ResolvedCardGrid: ResolvedCardGridLayout | null = null;

    /** True when the active dashboard config uses `'card-grid'` layout mode. */
    public get IsCardGridMode(): boolean {
        return ResolveDashboardLayoutMode(this.config) === 'card-grid';
    }

    /** True when per-user Card Grid placement overrides are active. */
    public get HasActiveCardGridOverrides(): boolean {
        return Object.keys(this.activeCardGridOverrides?.placements ?? {}).length > 0;
    }

    /**
     * Helper to check if layout has any panels (for template use).
     * Panels are stored in componentState within the layout tree or Card Grid placements.
     */
    public get HasPanels(): boolean {
        if (this.IsCardGridMode) {
            if (this.ResolvedCardGrid) {
                return this.ResolvedCardGrid.Placements.length > 0;
            }
            return ResolveLayeredCardGridLayout(this.config?.cardGrid, {
                userRoleIds: this.effectiveRoleIds(),
                userOverrides: this._explicitUserOverrides,
                surface: this.WidgetSurface,
            }).Placements.length > 0;
        }
        return ExtractPanelsFromLayout(this.config?.layout ?? null).length > 0;
    }

    /** @deprecated Use {@link HasPanels}. */
    public get hasPanels(): boolean {
      return this.HasPanels;
    }

    private readonly _destroy$ = new Subject<void>();
    private readonly _panelComponents = new Map<string, { wrapper: HTMLElement; componentRef?: ComponentRef<BaseDashboardPart> }>();
    private readonly _cardGridComponents = new Map<string, ComponentRef<BaseDashboardPart>>();
    private _cardGridMountGeneration = 0;
    private activeCardGridOverrides: CardGridUserOverrides = { placements: {} };
    private _glService: GoldenLayoutWrapperService | null = null;

    /** Promise that resolves when part types are loaded - used to ensure layout waits for part types */
    private _partTypesLoaded: Promise<void> | null = null;
    private _layoutReadyPromise: Promise<void> = Promise.resolve();
    private _resolveLayoutReady: (() => void) | null = null;
    private _rejectLayoutReady: ((error: Error) => void) | null = null;
    private _layoutInitGeneration = 0;
    /** Number of the latest layout build. A build that is no longer the latest stops at its next step. */
    private _layoutBuild = 0;
    private _resolveDeferredLayoutInit: (() => void) | null = null;
    private _rejectDeferredLayoutInit: ((error: Error) => void) | null = null;
    private _deferredLayoutInitTimer: ReturnType<typeof setTimeout> | null = null;

    // ========================================
    // Constructor
    // ========================================

    constructor(
        private readonly cdr: ChangeDetectorRef,
        private readonly appRef: ApplicationRef,
        private readonly injector: Injector,
        private readonly environmentInjector: EnvironmentInjector,
        @Optional() private readonly announcer?: MJAnnouncerService,
        @Optional() private readonly elementRef?: ElementRef<HTMLElement>
    ) {
        super();
        // Store the promise so layout initialization can wait for it
        this._partTypesLoaded = this.loadPartTypes();
        this.updateMobileCardGridState();
    }

    // ========================================
    // Lifecycle
    // ========================================

    ngOnDestroy(): void {
        if (this.pickerDebounceTimer) {
            clearTimeout(this.pickerDebounceTimer);
            this.pickerDebounceTimer = null;
        }
        this.detachPickerDocumentClickListener();
        this.teardownCompactResizeObserver();
        this.pickerSearchGeneration++;
        this.boundLabelGeneration++;
        this.pendingCardMoveFocus = null;
        this.CancelActiveCardGridDrag();
        this.CancelActiveCardGridResize();
        this.clearCatalogDragState();
        this.detachActiveInteractionListeners();
        this._destroy$.next();
        this._destroy$.complete();
        const generation = this._layoutInitGeneration;
        this.resolveLayoutReady(generation);
        this._layoutInitGeneration++;
        this.cancelDeferredLayoutInit();
        this.destroyLayout();
    }

    // ========================================
    // Public Methods
    // ========================================

    /**
     * Toggle edit mode
     */
    public ToggleEditMode(): void {
        this.IsEditing = !this.IsEditing;
        this.EditModeChanged.emit(this.IsEditing);
        this.updatePanelEditModes();
    }

    /** @deprecated Use {@link ToggleEditMode}. */
    public toggleEditMode(): void {
      return this.ToggleEditMode();
    }

    /**
     * Adds a panel and returns its id, or null when nothing was added (no layout yet, or an unknown
     * part type). With a location, the layout editor places the panel there and the layout is
     * rebuilt; without one, Golden Layout adds the panel to its first stack.
     * @throws LayoutEditError when the location is not valid or names a panel that is not in the layout.
     */
    public async AddPanel(
        partTypeId: string,
        panelConfig: PanelConfig,
        title: string,
        icon?: string,
        location?: PanelPosition
    ): Promise<string | null> {
        if (!this.config || !this._glService) {
            return null;
        }

        const partType = this.PartTypes.find(pt => UUIDsEqual(pt.ID, partTypeId));
        if (!partType) {
            this.error.emit({ message: `Unknown panel type: ${partTypeId}` });
            return null;
        }

        const panel: DashboardPanel = {
            id: GeneratePanelId(),
            partTypeId,
            title,
            icon: icon || partType.Icon || 'fa-solid fa-window-maximize',
            config: panelConfig
        };

        if (location) {
            await this.ApplyLayout(InsertPanel(this._glService.getLayoutConfig() ?? this.config.layout, panel, location));
            return panel.id;
        }

        // Add to Golden Layout - panel data stored in componentState
        this._glService.addPanel(panel);

        // Sync the layout config from Golden Layout to capture the new panel
        const currentLayout = this._glService.getLayoutConfig();
        if (currentLayout) {
            this.config.layout = currentLayout;
        }

        this.markDirty();
        return panel.id;
    }

    /** @deprecated Use {@link AddPanel}. */
    public async addPanel(
        partTypeId: string,
        panelConfig: PanelConfig,
        title: string,
        icon?: string,
        location?: PanelPosition
    ): Promise<string | null> {
      return this.AddPanel(partTypeId, panelConfig, title, icon, location);
    }

    /**
     * Remove a panel from the dashboard.
     * Panels live in GL's componentState, so removing from GL removes the panel.
     */
    public RemovePanel(panelId: string): void {
        if (!this.config || !this._glService) return;

        // Remove from layout (panel data is in componentState)
        this._glService.removePanel(panelId);

        // Sync layout config to persist the removal
        const currentLayout = this._glService.getLayoutConfig();
        if (currentLayout) {
            this.config.layout = currentLayout;
        }

        // Destroy component & clean up per-placement user settings
        this.destroyPanelComponent(panelId);
        void CleanupPlacementUserState(panelId, this._dashboard?.ID, this.ProviderToUse, this.UserSettingsStore);

        this.markDirty();
    }

    /** @deprecated Use {@link RemovePanel}. */
    public removePanel(panelId: string): void {
      return this.RemovePanel(panelId);
    }

    /**
     * Save the current dashboard configuration
     */
    public async save(): Promise<boolean> {
        if (!this._dashboard || !this.config) return false;

        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            // Update the layout config from Golden Layout
            if (this._glService) {
                const glConfig = this._glService.getLayoutConfig();
                if (glConfig) {
                    this.config.layout = glConfig;
                }
            }

            if (await this.refuseBrokenBindings()) {
                return false;
            }

            // Save to UIConfigDetails
            this._dashboard.UIConfigDetails = JSON.stringify(this.config);
            const saved = await this._dashboard.Save();

            if (saved) {
                this.HasUnsavedChanges = false;
                this._loadedConfigDetails = this._dashboard.UIConfigDetails ?? null;
                this.DashboardSaved.emit(this._dashboard);
            }

            return saved;
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            this.error.emit({ message: 'Failed to save dashboard', error });
            return false;
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();
        }
    }

    /**
     * Refresh all panels
     */
    public async RefreshAllPanels(): Promise<void> {
        // For placeholder implementation, reinitialize the layout
        if (this._glService) {
            await this.initializeLayout();
        }
    }

    /** @deprecated Use {@link RefreshAllPanels}. */
    public async refreshAllPanels(): Promise<void> {
      return this.RefreshAllPanels();
    }

    /**
     * Shows `layout`: stores it as the dashboard's layout, rebuilds the panels, marks the dashboard
     * changed and emits a `layout` config change. Build the layout with the layout editor functions.
     * Rejects when the rebuild fails, for example when the container stays at zero size.
     */
    public async ApplyLayout(layout: ResolvedLayoutConfig): Promise<void> {
        if (!this.config) return;
        this.config.layout = layout;
        try {
            if (this._glService) {
                await this.initializeLayout();
            }
        } finally {
            // After the rebuild, so an auto-save reads the new layout back from Golden Layout.
            // The layout has changed even when the rebuild fails.
            this.markDirty();
        }
        this.configChanged.emit({ config: this.config, changeType: 'layout' });
    }

    /** The panel's address in the layout, for example `row/1 › tab 0`, or null when it is not in the layout. */
    public GetPanelPath(panelId: string): string | null {
        const path = FindPanelPath(this.config?.layout ?? null, panelId);
        return path ? DescribePath(path) : null;
    }

    /**
     * Resolves when the current dashboard's Golden Layout instance has initialized
     * against a non-zero container and completed its first size update.
     */
    public WaitForLayoutReady(): Promise<void> {
        return this._layoutReadyPromise;
    }

    /** @deprecated Use {@link WaitForLayoutReady}. */
    public waitForLayoutReady(): Promise<void> {
      return this.WaitForLayoutReady();
    }

    /**
     * True when the dashboard's saved layout differs from the one this viewer last loaded or saved,
     * for example after another tab saved the dashboard.
     * @param dashboard A saved copy of the shown dashboard. Defaults to the shown dashboard.
     */
    public HasNewerSavedLayout(dashboard: MJDashboardEntity | null = this._dashboard): boolean {
        return !!dashboard && (dashboard.UIConfigDetails ?? null) !== this._loadedConfigDetails;
    }

    /**
     * Shows the dashboard's saved layout again and drops unsaved layout changes. The current layout
     * is removed at once, so an edit-mode change made right after the call applies to the new
     * layout. A hidden viewer builds the layout when its container gets a size, with no time limit.
     * @param dashboard A saved copy of the shown dashboard to show instead. Defaults to the shown dashboard.
     */
    public ReloadFromSaved(dashboard: MJDashboardEntity | null = this._dashboard): Promise<void> {
        if (!dashboard) {
            return Promise.resolve();
        }
        this._dashboard = dashboard;
        this.HasUnsavedChanges = false;
        this.destroyLayout();
        return this.onDashboardChanged(false);
    }

    /**
     * Takes another copy of the shown dashboard without rebuilding the layout, for example after
     * DashboardEngine reloaded its dashboards. Later saves write that copy. Returns false, and changes
     * nothing, when the copy is of another dashboard or its saved layout differs from the one this
     * viewer last loaded or saved (use ReloadFromSaved then).
     */
    public UseSavedCopy(dashboard: MJDashboardEntity): boolean {
        if (!this._dashboard || !UUIDsEqual(dashboard.ID, this._dashboard.ID) || this.HasNewerSavedLayout(dashboard)) {
            return false;
        }
        this._dashboard = dashboard;
        return true;
    }

    /**
     * Get the current configuration
     */
    public getConfig(): DashboardConfig | null {
        return this.config;
    }

    /** The dashboard's properties (empty when it has none). */
    public GetDashboardProperties(): DashboardProperty[] {
        return this.config?.Properties ?? [];
    }

    /** The dashboard's wires (empty when it has none). */
    public GetWires(): DashboardWire[] {
        return this.config?.Wires ?? [];
    }

    /**
     * Replaces the dashboard's properties and wires (the designer's Properties panel and Wires list).
     * An empty list removes its key, so a dashboard without them saves exactly as before. Rebuilds the
     * parts so they take the new properties, marks the dashboard changed and emits a `settings` change.
     * The save checks the mappings and wires against them.
     */
    /** Returns the trimmed `BoundEntityName` on the active dashboard config, or `null`. */
    public GetBoundEntityName(): string | null {
        return GetDashboardBoundEntityName(this.config);
    }

    public async SetPropertiesAndWires(
        properties: DashboardProperty[],
        wires: DashboardWire[],
        boundEntityName?: string | null,
    ): Promise<void> {
        if (!this.config) return;
        const layout = this._glService?.getLayoutConfig();
        if (layout) this.config.layout = layout;
        setOrRemoveList(this.config, 'Properties', properties);
        setOrRemoveList(this.config, 'Wires', wires);
        let boundEntityChanged = false;
        if (boundEntityName !== undefined) {
            const prevBound = (GetDashboardBoundEntityName(this.config) ?? '').toLowerCase();
            const trimmed = (boundEntityName ?? '').trim();
            const nextBound = trimmed.toLowerCase();
            boundEntityChanged = prevBound !== nextBound;
            if (trimmed.length > 0) {
                this.config.BoundEntityName = trimmed;
            } else {
                delete this.config.BoundEntityName;
            }
            if ('boundEntityName' in (this.config as unknown as Record<string, unknown>)) {
                delete (this.config as unknown as Record<string, unknown>)['boundEntityName'];
            }
            if (boundEntityChanged) {
                const hadSelection = this.HasHostBoundRecord || this.PickedBoundRecordKey !== null || this.PickedBoundRecord !== null;
                this._boundRecordKey = null;
                this._boundRecord = null;
                this.boundLabelGeneration++;
                this.resetPickedBoundRecord(false);
                if (hadSelection) {
                    this.BoundRecordKeyChange.emit(null);
                }
            }
        }
        this.propertyResolver = this.createPropertyResolver();
        try {
            if (boundEntityChanged && this.ShowAwaitingBoundRecordState) {
                this.destroyLayout();
                this.layoutDeferredForBoundPick = true;
            } else if (this.IsCardGridMode) {
                this.syncCardGridPropertyBindings();
            } else if (this._glService) {
                await this.initializeLayout();
            }
        } finally {
            this.markDirty();
        }
        this.configChanged.emit({ config: this.config, changeType: 'settings' });
    }

    /**
     * Returns every panel currently shown by this viewer, regardless of canvas mode
     * (Golden Layout panels OR Card Grid placements projected as {@link DashboardPanel}s).
     */
    public GetAllPanels(): DashboardPanel[] {
        if (this.IsCardGridMode) {
            return (this.ResolvedCardGrid?.Placements ?? []).map(p => this.buildPanelForCardGridPlacement(p));
        }
        return ExtractPanelsFromLayout(this.config?.layout ?? null);
    }

    /**
     * Loads what each part with mappings or wires declares, for the designer and the save check.
     * A part whose interface can't load maps to null.
     */
    public async LoadPartInterfaces(panels: DashboardPanel[] = this.GetAllPanels()): Promise<Map<string, DashboardPartInterface | null>> {
        const interfaces = new Map<string, DashboardPartInterface | null>();
        await Promise.all(panels.map(async panel => {
            try {
                interfaces.set(panel.id, await LoadPartInterface(panel.config, this.ProviderToUse));
            } catch {
                interfaces.set(panel.id, null);
            }
        }));
        return interfaces;
    }

    /**
     * Get available part types
     */
    public GetPartTypes(): MJDashboardPartTypeEntity[] {
        return this.PartTypes;
    }

    /** @deprecated Use {@link GetPartTypes}. */
    public getPartTypes(): MJDashboardPartTypeEntity[] {
      return this.GetPartTypes();
    }

    /**
     * Get a panel by ID (supports both Golden Layout panels and Card Grid placements).
     */
    public GetPanel(panelId: string): DashboardPanel | null {
        if (this.IsCardGridMode) {
            const placement = this.ResolvedCardGrid?.Placements.find(p => p.placementId === panelId);
            return placement ? this.buildPanelForCardGridPlacement(placement) : null;
        }
        return FindPanelInLayout(this.config?.layout ?? null, panelId);
    }

    /** @deprecated Use {@link GetPanel}. */
    public getPanel(panelId: string): DashboardPanel | null {
      return this.GetPanel(panelId);
    }

    /**
     * Get the part type for a panel (by `partTypeId`, falling back to `config.type` name).
     */
    public GetPartTypeForPanel(panelId: string): MJDashboardPartTypeEntity | null {
        const panel = this.GetPanel(panelId);
        if (!panel) return null;
        if (panel.partTypeId) {
            const byId = this.PartTypes.find(pt => UUIDsEqual(pt.ID, panel.partTypeId));
            if (byId) return byId;
        }
        const configType = typeof panel.config?.type === 'string' ? panel.config.type.trim().toLowerCase() : '';
        return configType
            ? (this.PartTypes.find(pt => pt.Name.trim().toLowerCase() === configType) ?? null)
            : null;
    }

    /** @deprecated Use {@link GetPartTypeForPanel}. */
    public getPartTypeForPanel(panelId: string): MJDashboardPartTypeEntity | null {
      return this.GetPartTypeForPanel(panelId);
    }

    /**
     * Update a panel's configuration.
     * Since panels live in componentState within the layout, we need to
     * update the layout tree directly or reinitialize with updated data.
     * Resolves once the layout is rebuilt with the updated panel; rejects when the rebuild fails.
     */
    public async UpdatePanelConfig(panelId: string, newConfig: PanelConfig, title?: string, icon?: string): Promise<void> {
        if (!this.config || !this._glService) return;

        // Get current layout which contains all panel data
        const currentLayout = this._glService.getLayoutConfig();
        if (!currentLayout) return;

        // Update panel in the layout tree
        this.updatePanelInLayout(currentLayout, panelId, newConfig, title, icon);
        this.config.layout = currentLayout;

        this.markDirty();

        // Reinitialize layout to reflect the updated panel
        await this.initializeLayout();
    }

    /** @deprecated Use {@link UpdatePanelConfig}. */
    public updatePanelConfig(panelId: string, newConfig: PanelConfig, title?: string, icon?: string): Promise<void> {
      return this.UpdatePanelConfig(panelId, newConfig, title, icon);
    }

    /**
     * Recursively update a panel's config within the layout tree
     */
    private updatePanelInLayout(
        layout: ResolvedLayoutConfig,
        panelId: string,
        newConfig: PanelConfig,
        title?: string,
        icon?: string
    ): void {
        if (!layout.root) return;

        const updateNode = (node: ResolvedLayoutConfig['root']): void => {
            if (!node) return;

            // If this is a component with matching panelId
            if (node.type === 'component') {
                const componentNode = node as unknown as { componentState?: DashboardPanel; title?: string };
                if (componentNode.componentState?.id === panelId) {
                    componentNode.componentState.config = newConfig;
                    if (title) {
                        componentNode.componentState.title = title;
                        componentNode.title = title;
                    }
                    if (icon) componentNode.componentState.icon = icon;
                }
            }

            // Recursively process children
            const containerNode = node as unknown as { content?: ResolvedLayoutConfig['root'][] };
            if (containerNode.content && Array.isArray(containerNode.content)) {
                for (const child of containerNode.content) {
                    updateNode(child);
                }
            }
        };

        updateNode(layout.root);
    }

    /**
     * Handle add panel button click - emits event for parent to show dialog
     */
    public OnAddPanelClick(): void {
        // Emit interaction event for parent to handle
        // Parent should show AddPanelDialog and call addPanel() with result
        this.PanelInteraction.emit({
            panelId: '',
            interactionType: 'custom',
            payload: { action: 'add-panel-requested', partTypes: this.PartTypes }
        });
    }

    /** @deprecated Use {@link OnAddPanelClick}. */
    public onAddPanelClick(): void {
      return this.OnAddPanelClick();
    }

    /**
     * Handle "Open in Tab" button click - emits event for the parent to open the dashboard in a dashboard tab
     */
    public OnOpenInTabClick(): void {
        if (this._dashboard) {
            this.OpenInTab.emit({
                dashboardId: this._dashboard.ID,
                dashboardName: this._dashboard.Name
            });
        }
    }

    /** @deprecated Use {@link OnOpenInTabClick}. */
    public onOpenInTabClick(): void {
      return this.OnOpenInTabClick();
    }

    /**
     * Handle breadcrumb navigation
     */
    public OnBreadcrumbNavigate(event: BreadcrumbNavigateEvent): void {
        this.BreadcrumbNavigate.emit(event);
    }

    /** @deprecated Use {@link OnBreadcrumbNavigate}. */
    public onBreadcrumbNavigate(event: BreadcrumbNavigateEvent): void {
      return this.OnBreadcrumbNavigate(event);
    }

    // ========================================
    // Private Methods - Initialization
    // ========================================

    private async loadPartTypes(): Promise<void> {
        try {
            await DashboardEngine.Instance.Config(false);
            this.PartTypes = DashboardEngine.Instance.DashboardPartTypes;
        } catch (err) {
            console.error('Failed to load dashboard part types:', err);
        }
    }

    private async loadDashboardById(id: string): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            const p = this.ProviderToUse;
            const dashboard = await p.GetEntityObject<MJDashboardEntity>('MJ: Dashboards', p.CurrentUser);
            const loaded = await dashboard.Load(id);

            if (loaded) {
                this._dashboard = dashboard;
                this.pendingCardMoveFocus = null;
                this.onDashboardChanged();
            } else {
                this.error.emit({ message: `Dashboard not found: ${id}` });
            }
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            this.error.emit({ message: 'Failed to load dashboard', error });
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();
        }
    }

    /**
     * Builds the layout from the dashboard's saved configuration.
     * @param limitSizeWait When true, a container that stays at zero size fails the build after
     * LAYOUT_CONTAINER_SIZE_TIMEOUT_MS. When false, the build waits until the container gets a size.
     */
    private async onDashboardChanged(limitSizeWait = true): Promise<void> {
        if (!this._dashboard) return;

        const generation = this.startLayoutReadyCycle();

        try {
            // Parse or create config
            this.config = this.parseOrCreateConfig();
            this._loadedConfigDetails = this._dashboard.UIConfigDetails ?? null;
            this.resetPickedBoundRecord(false);
            if (this.HasHostBoundRecord && this.ShowBoundRecordPicker) {
                this.syncHostBoundPickerLabel();
            }
            this.layoutDeferredForBoundPick = false;
            this.propertyResolver = this.createPropertyResolver();

            // Wait for part types to be loaded before initializing layout
            // This ensures partTypes array is populated when createPanelComponent is called
            if (this._partTypesLoaded) {
                this.emitLayoutLifecycle('pending-parts');
                await this._partTypesLoaded;
            }

            if (generation !== this._layoutInitGeneration) {
                return;
            }

            if (this.ShowAwaitingBoundRecordState) {
                // Defer mounting parts until the user picks a record in the generic Entity Record Picker
                this.destroyLayout();
                this.layoutDeferredForBoundPick = true;
                this.emitLayoutLifecycle('ready');
                this.LayoutReady.emit();
                this.resolveLayoutReady(generation);
                this.cdr.markForCheck();
                return;
            }

            // Initialize layout
            await this.initializeLayout(generation, limitSizeWait);
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            this.emitLayoutLifecycle('error', undefined, error);
            this.rejectLayoutReady(error, generation);
            this.error.emit({ message: 'Failed to initialize dashboard layout', error });
        }
    }

    private parseOrCreateConfig(): DashboardConfig {
        if (!this._dashboard?.UIConfigDetails) {
            return CreateDefaultDashboardConfig();
        }

        try {
            const parsed = JSON.parse(this._dashboard.UIConfigDetails);

            // Validate it has the expected structure (layout or card-grid mode; default settings if omitted)
            if (parsed && typeof parsed === 'object' && (parsed.layout !== undefined || parsed.layoutMode === 'card-grid' || parsed.cardGrid !== undefined)) {
                if (parsed.layout === undefined) {
                    parsed.layout = null;
                }
                if (!parsed.settings) {
                    parsed.settings = { ...DEFAULT_DASHBOARD_SETTINGS };
                }
                if (typeof parsed.BoundEntityName === 'string') {
                    const trimmed = parsed.BoundEntityName.trim();
                    if (trimmed.length > 0) {
                        parsed.BoundEntityName = trimmed;
                    } else {
                        delete parsed.BoundEntityName;
                    }
                }
                return parsed as DashboardConfig;
            }

            // Invalid format, return default
            console.warn('[DashboardViewer] Invalid config format, using default');
            return CreateDefaultDashboardConfig();
        } catch {
            return CreateDefaultDashboardConfig();
        }
    }

    // ========================================
    // Private Methods - Layout
    // ========================================

    private async initializeLayout(generation = this._layoutInitGeneration, limitSizeWait = true): Promise<void> {
        if (!this.config) {
            return;
        }

        if (this.IsCardGridMode) {
            await this.initializeCardGridLayout(generation);
            return;
        }

        if (!this.LayoutContainer?.nativeElement) {
            return;
        }

        const build = ++this._layoutBuild;
        const el = this.LayoutContainer.nativeElement;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            // The container has no size yet — typically because Explorer is reattaching
            // this cached resource component on browser back/forward and the pane hasn't
            // been laid out. GoldenLayout never fires its 'show' event for a zero-size
            // container, so each panel's lazy content factory never runs and the panel is
            // stuck on "Loading…" forever (the React component inside never even mounts).
            // Defer init until the container actually has a size, then build the layout.
            const reason = 'layout container has zero size';
            this.emitLayoutLifecycle('waiting-for-size', reason);
            this.LayoutDeferred.emit({ reason });
            await this.waitForLayoutContainerSize(el, generation, limitSizeWait);
            if (!this.isCurrentLayoutBuild(build, generation)) {
                return;
            }
        }

        // We're proceeding with a real init — cancel any pending deferred attempt.
        this.cancelDeferredLayoutInit();
        this.emitLayoutLifecycle('initializing');

        // Destroy existing layout. The new parts start with no selection, so no event value stands.
        this.destroyLayout();
        this.propertyResolver?.ClearEventValues();

        // Create new Golden Layout service
        const glService = new GoldenLayoutWrapperService();
        this._glService = glService;

        // Subscribe to layout events
        this.subscribeToLayoutEvents();

        const pendingPanelCreations: Promise<void>[] = [];

        // Panel factory - called by GL when it binds a component
        // The panel comes directly from GL's componentState (single source of truth)
        const panelFactory = (panel: DashboardPanel, container: HTMLElement) => {
            const creation = this.createPanelComponent(panel, container, glService);
            pendingPanelCreations.push(
                creation.catch(error => {
                    console.error('[DashboardViewer] Failed to create panel component:', error);
                })
            );
        };

        // Initialize with saved layout (or null for empty dashboard)
        // Golden Layout's native ResolvedLayoutConfig is the source of truth
        // Panel data is embedded in each component's componentState
        this._glService.initialize(
            this.LayoutContainer.nativeElement,
            this.config.layout,
            panelFactory,
            this.IsEditing
        );

        if (pendingPanelCreations.length > 0) {
            await Promise.all(pendingPanelCreations);
        }

        // After GL.initialize() completes, all components from the saved layout
        // have been synchronously bound via the panelFactory callback.
        // However, Angular needs time to complete change detection and render
        // the dynamic components. A single delayed updateSize() ensures GL
        // recalculates dimensions after Angular has finished rendering.
        await this.waitForLayoutToSettle();

        if (!this.isCurrentLayoutBuild(build, generation)) {
            return;
        }

        this._glService?.updateSize();
        this.cdr.detectChanges();
        this.emitLayoutLifecycle('ready');
        this.LayoutReady.emit();
        this.resolveLayoutReady(generation);
    }

    /** ResizeObserver used to wait for a zero-size container to gain a size before init. */
    private _layoutSizeObserver: ResizeObserver | null = null;

    /**
     * Wait (via ResizeObserver) until the layout container has a non-zero size, then
     * (re)initialize. Used when initializeLayout() is called while the container is
     * still 0×0 — e.g. during a cached-component reattach on browser back/forward —
     * where GoldenLayout would otherwise bind panels that never receive a 'show' event.
     * With `limitSizeWait`, the wait fails after LAYOUT_CONTAINER_SIZE_TIMEOUT_MS.
     */
    private waitForLayoutContainerSize(el: HTMLElement, generation: number, limitSizeWait = true): Promise<void> {
        this.cancelDeferredLayoutInit();

        return new Promise<void>((resolve, reject) => {
            this._resolveDeferredLayoutInit = resolve;
            this._rejectDeferredLayoutInit = reject;
            const ro = new ResizeObserver(() => {
                if (generation !== this._layoutInitGeneration) {
                    this.cancelDeferredLayoutInit();
                    return;
                }

                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) {
                    this.cancelDeferredLayoutInit();
                }
            });

            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
                this._resolveDeferredLayoutInit = null;
                this._rejectDeferredLayoutInit = null;
                resolve();
                return;
            }

            if (limitSizeWait) {
                this._deferredLayoutInitTimer = setTimeout(() => {
                    const error = new Error(
                        `Dashboard layout container stayed at zero size for ${LAYOUT_CONTAINER_SIZE_TIMEOUT_MS}ms`
                    );
                    this.failDeferredLayoutInit(error);
                }, LAYOUT_CONTAINER_SIZE_TIMEOUT_MS);
            }
            ro.observe(el);
            this._layoutSizeObserver = ro;
        });
    }

    private cancelDeferredLayoutInit(): void {
        this.clearDeferredLayoutInitTimer();
        if (this._layoutSizeObserver) {
            this._layoutSizeObserver.disconnect();
            this._layoutSizeObserver = null;
        }
        if (this._resolveDeferredLayoutInit) {
            this._resolveDeferredLayoutInit();
            this._resolveDeferredLayoutInit = null;
        }
        this._rejectDeferredLayoutInit = null;
    }

    private failDeferredLayoutInit(error: Error): void {
        this.clearDeferredLayoutInitTimer();
        if (this._layoutSizeObserver) {
            this._layoutSizeObserver.disconnect();
            this._layoutSizeObserver = null;
        }
        if (this._rejectDeferredLayoutInit) {
            this._rejectDeferredLayoutInit(error);
            this._rejectDeferredLayoutInit = null;
        }
        this._resolveDeferredLayoutInit = null;
    }

    private clearDeferredLayoutInitTimer(): void {
        if (this._deferredLayoutInitTimer) {
            clearTimeout(this._deferredLayoutInitTimer);
            this._deferredLayoutInitTimer = null;
        }
    }

    /** True while the build is the latest layout build and its layout cycle is still current. */
    private isCurrentLayoutBuild(build: number, generation: number): boolean {
        return build === this._layoutBuild && generation === this._layoutInitGeneration;
    }

    /**
     * Resolves after LAYOUT_SETTLE_DELAY_MS. Each build waits on its own timer; a build that a newer
     * build replaced stops after the wait.
     */
    private waitForLayoutToSettle(): Promise<void> {
        return new Promise<void>(resolve => setTimeout(resolve, LAYOUT_SETTLE_DELAY_MS));
    }

    private startLayoutReadyCycle(): number {
        const generation = ++this._layoutInitGeneration;
        this.cancelDeferredLayoutInit();
        this._resolveLayoutReady?.();

        this._layoutReadyPromise = new Promise<void>((resolve, reject) => {
            this._resolveLayoutReady = resolve;
            this._rejectLayoutReady = reject;
        });
        this._layoutReadyPromise.catch(() => undefined);

        this.emitLayoutLifecycle('pending-dashboard');
        return generation;
    }

    private resolveLayoutReady(generation: number): void {
        if (generation !== this._layoutInitGeneration) {
            return;
        }

        this._resolveLayoutReady?.();
        this._resolveLayoutReady = null;
        this._rejectLayoutReady = null;
    }

    private rejectLayoutReady(error: Error, generation: number): void {
        if (generation !== this._layoutInitGeneration) {
            return;
        }

        this._rejectLayoutReady?.(error);
        this._resolveLayoutReady = null;
        this._rejectLayoutReady = null;
    }

    private emitLayoutLifecycle(state: DashboardLayoutReadyState, reason?: string, error?: Error): void {
        this.LayoutLifecycle.emit({
            state,
            dashboardId: this._dashboard?.ID,
            reason,
            error,
        });
    }

    /** Flag to prevent panel removal during layout reinit */
    private _isReinitializing = false;

    private destroyLayout(): void {
        // Set flag to prevent onPanelClosed from removing panels during reinit
        this._isReinitializing = true;

        // Destroy all panel components
        this._panelComponents.forEach((entry, panelId) => {
            this.destroyPanelComponent(panelId);
        });
        this._panelComponents.clear();
        this.destroyCardGridComponents();

        // Destroy Golden Layout
        if (this._glService) {
            this._glService.destroy();
            this._glService = null;
        }

        this._isReinitializing = false;
    }

    // ========================================
    // Card Grid Mode
    // ========================================

    /**
     * Applies a per-placement user override in Card Grid mode and persists via `UserInfoEngine`.
     * Refuses locked placements.
     */
    public async ApplyCardGridOverride(patch: CardGridUserPlacementOverride): Promise<boolean> {
        if (!this.config || !this.IsCardGridMode) return false;
        const result = ApplyCardGridPlacementOverride(
            this.config.cardGrid,
            this.activeCardGridOverrides,
            patch,
            this.effectiveRoleIds(),
        );
        if (!result.Applied) {
            if (result.Reason) {
                this.error.emit({ message: result.Reason });
            }
            return false;
        }
        this.activeCardGridOverrides = result.Overrides;
        await SaveCardGridUserOverrides(
            this._dashboard?.ID,
            this.activeCardGridOverrides,
            this.ProviderToUse,
            this.UserSettingsStore,
        );
        await this.initializeCardGridLayout(this._layoutInitGeneration);
        return true;
    }

    /**
     * Restores the winning base Card Grid layout, clears user overrides, and cleans up
     * unlocked per-placement widget state via `UserInfoEngine` (never `localStorage`).
     */
    public async ResetToDefault(): Promise<ResetCardGridResult | null> {
        if (!this.config || !this.IsCardGridMode) return null;
        this.pendingCardMoveFocus = null;
        const resetResult = ResetCardGridToDefault(this.config.cardGrid, {
            userRoleIds: this.effectiveRoleIds(),
            surface: this.WidgetSurface,
        });
        await ClearCardGridUserOverrides(
            this._dashboard?.ID,
            resetResult.ClearedPlacementIds,
            this.ProviderToUse,
            this.UserSettingsStore,
        );
        this._explicitUserOverrides = null;
        this.activeCardGridOverrides = resetResult.EmptyOverrides;
        this.ResolvedCardGrid = resetResult.Layout;
        this.cdr.detectChanges();
        this.mountCardGridSlots();
        this.configChanged.emit({ config: this.config, changeType: 'layout' });
        return resetResult;
    }

    /**
     * Hides/removes an unlocked placement in Card Grid mode and cleans up its per-placement
     * user state via `UserInfoEngine`.
     */
    public async RemoveCardGridPlacement(placementId: string): Promise<boolean> {
        const applied = await this.ApplyCardGridOverride({ placementId, hidden: true });
        if (!applied) return false;
        await CleanupPlacementUserState(
            placementId,
            this._dashboard?.ID,
            this.ProviderToUse,
            this.UserSettingsStore,
        );
        return true;
    }

    /** Direct-manipulation drag-reorder & 2D drag-resize live state. */
    public DraggingPlacementId: string | null = null;
    public DragGhost: CardGridDragGhostState | null = null;
    /** Live visual placement order applied via CSS `order` during card-to-card drag (zero DOM remounts, zero duplicate boxes). */
    public PreviewOrderedIds: string[] | null = null;
    /** Live visual `startNewRow` map during drag so cards preview dedicated rows above/below cleanly. */
    public PreviewStartNewRowIds: Record<string, boolean> | null = null;
    /** Live rebalanced `colSpan` overrides previewed during drag when dropping `'beside'` into a narrower or full row. */
    public PreviewColSpanOverrides: Readonly<Record<string, number>> | null = null;
    /** True on narrow mobile viewports (<= 768px) or coarse touch pointers: disables drag/resize so scroll is never hijacked and enlarges move touch targets. */
    public IsMobileCardGrid = false;
    public DropTargetPlacementId: string | null = null;
    public DropTargetPosition: 'before' | 'after' | null = null;
    public DropTargetIndex: number | null = null;
    public LandingZoneRenderIndex: number | null = null;
    public LandingZoneColSpan: number = DEFAULT_CARD_GRID_COL_SPAN;
    public LandingZoneRowSpan: number = DEFAULT_CARD_GRID_ROW_SPAN;
    public ResizingPlacementId: string | null = null;
    public ResizingAxis: CardGridResizeAxis | null = null;
    public ResizingPreviewColSpan: number | null = null;
    public ResizingPreviewRowSpan: number | null = null;
    public ResizingPreviewHeightPx: number | null = null;
    public readonly CardGridMinColSpan = CARD_GRID_MIN_COL_SPAN;
    public readonly CardGridMinHeightPx = MIN_CARD_GRID_HEIGHT_PX;
    public readonly CardGridMaxHeightPx = MAX_CARD_GRID_HEIGHT_PX;
    public CanvasWidgetDragOver = false;
    public CatalogDropTargetIndex: number | null = null;

    private pendingDragPlacement: ResolvedCardGridPlacement | null = null;
    private pendingDragPointerId: number | null = null;
    private pendingDragStartX = 0;
    private pendingDragStartY = 0;
    private activeDragPointerId: number | null = null;
    private activeDragCaptureEl: HTMLElement | null = null;
    private dragSawNonZeroButtons = false;
    private lastSwapClientX = 0;
    private lastSwapClientY = 0;
    private lastSwapPreviousIds: string[] | null = null;
    private lastSwapPreviousStartNewRow: Record<string, boolean> | null = null;
    private edgeAutoScrollRafId: number | null = null;
    private lastDragClientY = 0;

    private activeResizePointerId: number | null = null;
    private activeResizeCaptureEl: HTMLElement | null = null;
    private resizeSawNonZeroButtons = false;
    private resizeMoved = false;
    private resizeStartX = 0;
    private resizeStartY = 0;
    private resizeStartWidth = 0;
    private resizeStartHeight = 0;
    private resizeGridWidth = 0;
    private resizeInitialColSpan = DEFAULT_CARD_GRID_COL_SPAN;
    private resizeInitialHeightPx: number | null = null;

    /** Tracks the most recently processed PointerEvent instance to deduplicate element + window listeners. */
    private lastHandledPointerEvent: Event | null = null;
    /** Pending move-button focus target restored after DOM reordering completes. */
    private pendingCardMoveFocus: { placementId: string; direction: -1 | 1 } | null = null;
    /** Whether global window/document listeners are currently attached for an in-flight Card Grid drag or resize. */
    private interactionListenersAttached = false;
    private readonly boundWindowPointerMove = (event: PointerEvent): void => this.OnWindowPointerMove(event);
    private readonly boundWindowPointerUp = (event: PointerEvent): void => this.OnWindowPointerUp(event);
    private readonly boundWindowPointerCancel = (event: PointerEvent): void => this.OnWindowPointerCancel(event);
    private readonly boundWindowBlur = (): void => this.OnWindowBlur();
    private readonly boundDocumentKeydown = (event: KeyboardEvent): void => this.OnDocumentKeydown(event);

    /**
     * Attaches global pointer/keyboard listeners only while a Card Grid drag, resize, or catalog drag is
     * in flight, preventing Zone.js from running full change detection on every idle mouse move or keystroke.
     */
    private syncActiveInteractionListeners(): void {
        const needsListeners =
            this.pendingDragPointerId !== null
            || this.DraggingPlacementId !== null
            || this.ResizingPlacementId !== null
            || this.CanvasWidgetDragOver;
        if (needsListeners) {
            this.attachActiveInteractionListeners();
        } else {
            this.detachActiveInteractionListeners();
        }
    }

    private attachActiveInteractionListeners(): void {
        if (this.interactionListenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
            return;
        }
        window.addEventListener('pointermove', this.boundWindowPointerMove);
        window.addEventListener('pointerup', this.boundWindowPointerUp);
        window.addEventListener('pointercancel', this.boundWindowPointerCancel);
        window.addEventListener('blur', this.boundWindowBlur);
        document.addEventListener('keydown', this.boundDocumentKeydown);
        this.interactionListenersAttached = true;
    }

    private detachActiveInteractionListeners(): void {
        if (!this.interactionListenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
            return;
        }
        window.removeEventListener('pointermove', this.boundWindowPointerMove);
        window.removeEventListener('pointerup', this.boundWindowPointerUp);
        window.removeEventListener('pointercancel', this.boundWindowPointerCancel);
        window.removeEventListener('blur', this.boundWindowBlur);
        document.removeEventListener('keydown', this.boundDocumentKeydown);
        this.interactionListenersAttached = false;
    }

    public get EffectiveHasCardGridOverrides(): boolean {
        if (this.CardGridHasOverrides !== null) {
            return this.CardGridHasOverrides;
        }
        return this.HasActiveCardGridOverrides;
    }

    /**
     * Returns true when the current user/admin is allowed to drag, resize, or remove `placement`.
     * Admins editing `'global'` or `'role'` layers may mutate locked placements directly.
     */
    public CanMutateCardGridPlacement(placement: ResolvedCardGridPlacement): boolean {
        return this.EditingLayerScope !== 'user' || !placement.locked;
    }

    /**
     * Returns the visual CSS `order` index for a Card Grid item so card-to-card drag previews
     * live in-place without moving DOM nodes or destroying Angular `#cardGridSlot` views.
     */
    public GetPreviewOrderIndex(placementId: string, fallbackIndex: number): number {
        if (!this.PreviewOrderedIds) return fallbackIndex;
        const idx = this.PreviewOrderedIds.indexOf(placementId);
        return idx >= 0 ? idx : fallbackIndex;
    }

    /** Returns the human-readable display title for a Card Grid placement. */
    public GetCardGridPlacementTitle(placement: ResolvedCardGridPlacement): string {
        return (
            placement.title?.trim()
            || placement.widgetRef.componentName?.trim()
            || placement.widgetRef.compiledWidgetClassName?.trim()
            || placement.config?.type?.trim()
            || placement.placementId
        );
    }

    public FormatPlacementWidth(colSpan: number): string {
        return FormatColSpanLabel(colSpan, this.ResolvedCardGrid?.Columns ?? 12);
    }

    public FormatPlacementSize(colSpan: number, rowSpan: number, heightPx?: number | null): string {
        return FormatPlacementDimensionsLabel(colSpan, rowSpan, this.ResolvedCardGrid?.Columns ?? 12, {
            heightPx: heightPx !== undefined ? heightPx : null,
        });
    }

    public FormatResizeGhostText(placement: ResolvedCardGridPlacement): string {
        const columns = this.ResolvedCardGrid?.Columns ?? 12;
        const colSpan = this.EffectiveCardColSpan(placement);
        const rowSpan = this.EffectiveCardRowSpan(placement);
        const heightPx = this.EffectiveCardHeightPx(placement);
        return FormatPlacementDimensionsLabel(colSpan, rowSpan, columns, { heightPx });
    }

    public GetResizeAriaValueText(placement: ResolvedCardGridPlacement): string {
        const columns = this.ResolvedCardGrid?.Columns ?? 12;
        return FormatPlacementDimensionsLabel(
            this.EffectiveCardColSpan(placement),
            this.EffectiveCardRowSpan(placement),
            columns,
            { heightPx: this.EffectiveCardHeightPx(placement) },
        );
    }

    public get ShouldShowCardGridFloatingBar(): boolean {
        return this.IsEditing
            && this.ShowCardGridFloatingBar
            && !(this.HideFloatingBarOnMobile && this.IsMobileCardGrid);
    }

    public get LandingZoneDimensionsLabel(): string {
        return FormatPlacementDimensionsLabel(
            this.LandingZoneColSpan,
            this.LandingZoneRowSpan,
            this.ResolvedCardGrid?.Columns ?? 12,
            { heightPx: null },
        );
    }

    public get ActiveLandingTargetIndex(): number | null {
        return this.CanvasWidgetDragOver && !this.DraggingPlacementId ? this.CatalogDropTargetIndex : null;
    }

    /**
     * External Catalog-to-Canvas landing zone ONLY.
     * During card-to-card reorder, the dragged card's own single grid cell moves via CSS `order`
     * so there is never a duplicate phantom slot in the grid.
     */
    public ShouldRenderLandingZoneBefore(index: number): boolean {
        return this.CanvasWidgetDragOver
            && this.DraggingPlacementId === null
            && this.LandingZoneRenderIndex === index;
    }

    public ShouldRenderLandingZoneAtEnd(): boolean {
        const count = this.ResolvedCardGrid?.Placements.length ?? 0;
        return this.CanvasWidgetDragOver
            && this.DraggingPlacementId === null
            && this.LandingZoneRenderIndex !== null
            && this.LandingZoneRenderIndex >= count;
    }

    public FormatPlacementOriginLabel(placement: ResolvedCardGridPlacement): string {
        if (placement.locked) return 'Locked';
        switch (placement.layerOrigin) {
            case 'global':
                return 'Org';
            case 'role':
                return 'Role';
            case 'user-added':
            case 'user-override':
                return 'Custom';
        }
    }

    public GetPlacementOriginVariant(placement: ResolvedCardGridPlacement): 'locked' | 'global' | 'role' | 'custom' {
        if (placement.locked) return 'locked';
        if (placement.layerOrigin === 'global') return 'global';
        if (placement.layerOrigin === 'role') return 'role';
        return 'custom';
    }

    public FormatPlacementOriginTooltip(placement: ResolvedCardGridPlacement): string {
        if (placement.locked) {
            return placement.layerOrigin === 'role'
                ? 'Locked by role layout'
                : 'Locked by organization layout';
        }
        switch (placement.layerOrigin) {
            case 'global':
                return 'Organization default layout';
            case 'role':
                return 'Role default layout';
            case 'user-added':
                return 'Added in your personal view';
            case 'user-override':
                return 'Customized in your personal view';
        }
    }

    public OnToggleCardGridPlacementLock(placement: ResolvedCardGridPlacement): void {
        if (!this.CanToggleLock) return;
        this.CardGridPlacementLockToggled.emit({
            PlacementId: placement.placementId,
            Locked: !placement.locked,
        });
    }

    public EffectiveCardColSpan(placement: ResolvedCardGridPlacement): number {
        if (this.ResizingPlacementId === placement.placementId && this.ResizingPreviewColSpan !== null) {
            return this.ResizingPreviewColSpan;
        }
        if (
            this.PreviewColSpanOverrides !== null
            && Object.prototype.hasOwnProperty.call(this.PreviewColSpanOverrides, placement.placementId)
        ) {
            return this.PreviewColSpanOverrides[placement.placementId];
        }
        return placement.colSpan;
    }

    public EffectiveCardHeightPx(placement: ResolvedCardGridPlacement): number | null {
        if (this.ResizingPlacementId === placement.placementId && this.ResizingPreviewHeightPx !== null) {
            return this.ResizingPreviewHeightPx;
        }
        return placement.heightPx;
    }

    public EffectiveCardRowSpan(placement: ResolvedCardGridPlacement): number {
        if (this.ResizingPlacementId === placement.placementId && this.ResizingPreviewRowSpan !== null) {
            return this.ResizingPreviewRowSpan;
        }
        const heightPx = this.EffectiveCardHeightPx(placement);
        if (heightPx !== null) {
            const gapPx = this.ResolvedCardGrid?.GapPx ?? DEFAULT_CARD_GRID_GAP_PX;
            return ComputeMicroRowSpanFromHeightPx(heightPx, gapPx, DEFAULT_CARD_GRID_ROW_UNIT_PX);
        }
        return placement.rowSpan;
    }

    public EffectiveCardGridRow(placement: ResolvedCardGridPlacement): string {
        const heightPx = this.EffectiveCardHeightPx(placement);
        if (heightPx !== null) {
            return `span ${this.EffectiveCardRowSpan(placement)}`;
        }
        return placement.rowSpan > 1 ? `span ${placement.rowSpan}` : 'auto';
    }

    public EffectiveCardStartNewRow(placement: ResolvedCardGridPlacement): boolean {
        if (this.PreviewStartNewRowIds !== null) {
            return this.PreviewStartNewRowIds[placement.placementId] === true;
        }
        return placement.startNewRow === true;
    }

    public EffectiveCardGridColumn(placement: ResolvedCardGridPlacement): string {
        const colSpan = this.EffectiveCardColSpan(placement);
        return this.EffectiveCardStartNewRow(placement)
            ? `1 / span ${colSpan}`
            : `span ${colSpan}`;
    }

    @HostListener('window:resize')
    public OnWindowResize(): void {
        this.updateMobileCardGridState();
    }

    private attachPickerDocumentClickListener(): void {
        if (this.documentClickListener || typeof document === 'undefined') return;
        this.documentClickListener = (event: MouseEvent) => {
            if (!this.PickerDropdownOpen) return;
            const target = event.target as HTMLElement | null;
            const hostEl = this.elementRef?.nativeElement;
            if (target && hostEl) {
                const controlEl = hostEl.querySelector('.bound-record-picker-bar__control');
                if (controlEl && controlEl.contains(target)) {
                    return;
                }
            }
            this.CloseBoundPickerDropdown();
        };
        document.addEventListener('click', this.documentClickListener);
    }

    private detachPickerDocumentClickListener(): void {
        if (this.documentClickListener && typeof document !== 'undefined') {
            document.removeEventListener('click', this.documentClickListener);
        }
        this.documentClickListener = null;
    }

    private setPickerDropdownOpen(open: boolean): void {
        this.PickerDropdownOpen = open;
        if (open) {
            this.attachPickerDocumentClickListener();
        } else {
            this.detachPickerDocumentClickListener();
        }
    }

    private syncCompactResizeObserver(): void {
        this.teardownCompactResizeObserver();
        const el = this.elementRef?.nativeElement;
        if (!this._compactEmbedded || !el || typeof ResizeObserver === 'undefined') {
            return;
        }
        this.compactResizeObserver = new ResizeObserver(() => {
            this.updateMobileCardGridState();
        });
        this.compactResizeObserver.observe(el);
    }

    private teardownCompactResizeObserver(): void {
        if (this.compactResizeObserver) {
            this.compactResizeObserver.disconnect();
            this.compactResizeObserver = null;
        }
    }

    private updateMobileCardGridState(): void {
        const hostWidth = this.elementRef?.nativeElement?.clientWidth ?? 0;
        const narrowViewport = this._compactEmbedded && hostWidth > 0
            ? hostWidth <= COMPACT_CARD_GRID_MOBILE_BREAKPOINT_PX
            : (typeof window !== 'undefined' && window.innerWidth <= CARD_GRID_MOBILE_BREAKPOINT_PX);
        const coarsePointer = !this._compactEmbedded
            && typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(pointer: coarse)').matches;
        const next = narrowViewport || coarsePointer;
        if (next !== this.IsMobileCardGrid) {
            this.IsMobileCardGrid = next;
            if (next) {
                this.CancelActiveCardGridDrag();
                this.CancelActiveCardGridResize();
            }
            this.cdr.markForCheck();
        }
    }

    public CanMoveCardGridPlacement(index: number, direction: -1 | 1, placement: ResolvedCardGridPlacement): boolean {
        if (!this.CanMutateCardGridPlacement(placement)) return false;
        const count = this.ResolvedCardGrid?.Placements.length ?? 0;
        const targetIndex = index + direction;
        return targetIndex >= 0 && targetIndex < count;
    }

    public OnMoveCardGridPlacement(placement: ResolvedCardGridPlacement, direction: -1 | 1): void {
        if (!this.IsEditing || !this.CanMutateCardGridPlacement(placement) || !this.ResolvedCardGrid) return;
        const currentIds = this.ResolvedCardGrid.Placements.map(p => p.placementId);
        const currentIndex = currentIds.indexOf(placement.placementId);
        const targetIndex = currentIndex + direction;
        if (currentIndex < 0 || targetIndex < 0 || targetIndex >= currentIds.length) return;
        const orderedIds = ComputeReorderedPlacementIds(currentIds, placement.placementId, targetIndex);
        this.pendingCardMoveFocus = { placementId: placement.placementId, direction };
        this.commitCardGridReorder(placement.placementId, targetIndex, orderedIds);
        this.cdr.markForCheck();
    }

    public OnWindowPointerMove(event: PointerEvent): void {
        if (this.pendingDragPointerId !== null || this.DraggingPlacementId !== null) {
            this.OnCardDragPointerMove(event);
        }
        if (this.ResizingPlacementId !== null) {
            this.OnCardResizePointerMove(event);
        }
    }

    public OnWindowPointerUp(event: PointerEvent): void {
        if (this.pendingDragPointerId !== null || this.DraggingPlacementId !== null) {
            this.OnCardDragPointerUp(event);
        }
        if (this.ResizingPlacementId !== null) {
            this.OnCardResizePointerUp(event);
        }
    }

    public OnWindowPointerCancel(event: PointerEvent): void {
        if (this.pendingDragPointerId !== null || this.DraggingPlacementId !== null) {
            this.OnCardDragPointerCancel(event);
        }
        if (this.ResizingPlacementId !== null) {
            this.OnCardResizePointerCancel(event);
        }
    }

    public OnWindowBlur(): void {
        let handled = false;
        if (this.pendingDragPointerId !== null || this.DraggingPlacementId !== null) {
            this.CancelActiveCardGridDrag();
            handled = true;
        }
        if (this.ResizingPlacementId !== null) {
            this.CancelActiveCardGridResize();
            handled = true;
        }
        if (this.CanvasWidgetDragOver) {
            this.clearCatalogDragState();
            handled = true;
        }
        if (handled) {
            this.cdr.markForCheck();
        }
    }

    public OnDocumentKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Escape') return;
        let handled = false;
        if (this.pendingDragPointerId !== null || this.DraggingPlacementId !== null) {
            this.CancelActiveCardGridDrag();
            handled = true;
        }
        if (this.ResizingPlacementId !== null) {
            this.CancelActiveCardGridResize();
            handled = true;
        }
        if (this.CanvasWidgetDragOver) {
            this.clearCatalogDragState();
            handled = true;
        }
        if (handled) {
            event.preventDefault();
            this.cdr.markForCheck();
        }
    }

    public CancelActiveCardGridDrag(): void {
        this.stopDragEdgeAutoScroll();
        if (this.activeDragPointerId !== null && this.activeDragCaptureEl) {
            try {
                this.activeDragCaptureEl.releasePointerCapture?.(this.activeDragPointerId);
            } catch {
                // Pointer capture may already be released by the browser
            }
        }
        this.pendingDragPlacement = null;
        this.pendingDragPointerId = null;
        this.activeDragPointerId = null;
        this.activeDragCaptureEl = null;
        this.dragSawNonZeroButtons = false;
        this.DraggingPlacementId = null;
        this.DragGhost = null;
        this.PreviewOrderedIds = null;
        this.PreviewStartNewRowIds = null;
        this.PreviewColSpanOverrides = null;
        this.DropTargetPlacementId = null;
        this.DropTargetPosition = null;
        this.DropTargetIndex = null;
        this.lastSwapPreviousIds = null;
        this.lastSwapPreviousStartNewRow = null;
        if (!this.CanvasWidgetDragOver) {
            this.LandingZoneRenderIndex = null;
        }
        this.syncActiveInteractionListeners();
    }

    public CancelActiveCardGridResize(): void {
        if (this.activeResizePointerId !== null && this.activeResizeCaptureEl) {
            try {
                this.activeResizeCaptureEl.releasePointerCapture?.(this.activeResizePointerId);
            } catch {
                // Pointer capture may already be released by the browser
            }
        }
        this.activeResizePointerId = null;
        this.activeResizeCaptureEl = null;
        this.resizeSawNonZeroButtons = false;
        this.resizeMoved = false;
        this.ResizingPlacementId = null;
        this.ResizingAxis = null;
        this.ResizingPreviewColSpan = null;
        this.ResizingPreviewRowSpan = null;
        this.ResizingPreviewHeightPx = null;
        this.syncActiveInteractionListeners();
    }

    public OnCardDragPointerDown(event: PointerEvent, placement: ResolvedCardGridPlacement): void {
        if (
            !this.IsEditing
            || this.IsMobileCardGrid
            || event.pointerType === 'touch'
            || !this.CanMutateCardGridPlacement(placement)
            || event.button !== 0
        ) {
            return;
        }
        const target = event.target as HTMLElement | null;
        if (target?.closest('button, input, select, textarea, a, [data-resize-handle], .card-grid-customize-actions')) {
            return;
        }
        event.preventDefault();
        // Stage a pending drag; active ghost + blueprint engage only after moving >= 5px
        this.pendingDragPlacement = placement;
        this.pendingDragPointerId = event.pointerId;
        this.pendingDragStartX = event.clientX;
        this.pendingDragStartY = event.clientY;
        this.activeDragCaptureEl = event.currentTarget as HTMLElement | null;
        this.dragSawNonZeroButtons = typeof event.buttons === 'number' && event.buttons > 0;
        this.syncActiveInteractionListeners();
    }

    private activatePendingCardDrag(event: PointerEvent): boolean {
        const placement = this.pendingDragPlacement;
        if (!placement || !this.ResolvedCardGrid) return false;
        const travel = Math.hypot(event.clientX - this.pendingDragStartX, event.clientY - this.pendingDragStartY);
        if (travel < CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX) {
            return false;
        }
        this.pendingCardMoveFocus = null;

        const initialOrder = this.ResolvedCardGrid.Placements.map(p => p.placementId);
        const initialStartNewRow = this.buildCurrentStartNewRowMap();
        this.activeDragPointerId = this.pendingDragPointerId;
        this.pendingDragPlacement = null;
        this.pendingDragPointerId = null;
        this.DraggingPlacementId = placement.placementId;
        this.PreviewOrderedIds = initialOrder;
        this.PreviewStartNewRowIds = initialStartNewRow;
        this.DropTargetIndex = initialOrder.indexOf(placement.placementId);
        this.DropTargetPlacementId = null;
        this.DropTargetPosition = null;
        this.lastSwapPreviousIds = null;
        this.lastSwapPreviousStartNewRow = null;
        this.lastSwapClientX = event.clientX;
        this.lastSwapClientY = event.clientY;
        this.DragGhost = {
            PlacementId: placement.placementId,
            Title: this.GetCardGridPlacementTitle(placement),
            Icon: placement.icon || 'fa-solid fa-grip-vertical',
            DimensionsLabel: this.FormatPlacementSize(placement.colSpan, placement.rowSpan, placement.heightPx),
            ColSpan: placement.colSpan,
            RowSpan: placement.rowSpan,
            ClientX: event.clientX,
            ClientY: event.clientY,
        };
        if (this.activeDragPointerId !== null) {
            try {
                this.activeDragCaptureEl?.setPointerCapture?.(this.activeDragPointerId);
            } catch {
                // Window-level listeners drive the drag even if capture is declined
            }
        }
        return true;
    }

    public OnCardDragPointerMove(event: PointerEvent): void {
        if (event === this.lastHandledPointerEvent) return;
        const isPendingMatch = this.pendingDragPointerId !== null && event.pointerId === this.pendingDragPointerId;
        const isActiveMatch = this.DraggingPlacementId !== null && event.pointerId === this.activeDragPointerId;
        if (!isPendingMatch && !isActiveMatch) return;
        this.lastHandledPointerEvent = event;

        if (typeof event.buttons === 'number') {
            if (event.buttons > 0) {
                this.dragSawNonZeroButtons = true;
            } else if (this.dragSawNonZeroButtons) {
                // Mouse button was released outside the window; finalize immediately so ghost never sticks
                this.lastHandledPointerEvent = null;
                this.OnCardDragPointerUp(event);
                return;
            }
        }

        if (isPendingMatch && !this.activatePendingCardDrag(event)) {
            return;
        }

        if (!this.DraggingPlacementId) return;
        const container = this.CardGridContainerEl?.nativeElement;
        if (!container || !this.ResolvedCardGrid) return;

        if (this.DragGhost) {
            this.DragGhost = {
                ...this.DragGhost,
                ClientX: event.clientX,
                ClientY: event.clientY,
            };
        }

        this.lastDragClientY = event.clientY;
        this.updateDragEdgeAutoScroll(event.clientY);

        const currentPreview = this.PreviewOrderedIds ?? this.ResolvedCardGrid.Placements.map(p => p.placementId);
        const currentStartNewRow = this.PreviewStartNewRowIds ?? this.buildCurrentStartNewRowMap();
        const draggedId = this.DraggingPlacementId;

        // If the pointer is currently inside the dragged card's own moved blueprint cell, stay rock-steady
        const draggedEl = container.querySelector<HTMLElement>(
            `.card-grid-item[data-placement-id="${draggedId}"]`,
        );
        if (draggedEl) {
            const dRect = draggedEl.getBoundingClientRect();
            const insideDraggedBlueprint = dRect.width > 0
                && dRect.height > 0
                && event.clientX >= dRect.left
                && event.clientX <= dRect.right
                && event.clientY >= dRect.top
                && event.clientY <= dRect.bottom;
            if (insideDraggedBlueprint) {
                this.cdr.markForCheck();
                return;
            }
        }

        const siblingRects = this.collectCardGridItemHitRectsInOrder(container, currentPreview, draggedId);
        if (siblingRects.length === 0) {
            this.cdr.markForCheck();
            return;
        }

        const resolution = ResolveGridDropTargetFromPoint(
            siblingRects,
            container.getBoundingClientRect().width,
            event.clientX,
            event.clientY,
            null,
        );

        const columns = this.ResolvedCardGrid.Columns;
        const placementById = new Map<string, ResolvedCardGridPlacement>(
            this.ResolvedCardGrid.Placements.map(p => [p.placementId, p]),
        );
        const draggedPlacement = placementById.get(draggedId);

        let effectiveRowIntent = resolution.RowIntent;
        let nextColSpanOverrides: Record<string, number> | null = null;
        if (resolution.RowIntent === 'beside' && resolution.TargetPlacementId && draggedPlacement) {
            const targetRect = siblingRects.find(r => r.PlacementId === resolution.TargetPlacementId);
            if (targetRect) {
                const targetTop = targetRect.Top;
                const targetBottom = targetRect.Top + targetRect.Height;
                const rowMembers: CardGridRowMember[] = [];
                for (const rect of siblingRects) {
                    const midY = rect.Top + rect.Height / 2;
                    const sameRow = Math.abs(rect.Top - targetTop) <= 24
                        || (midY >= targetTop && midY <= targetBottom);
                    if (!sameRow) continue;
                    const memberPlacement = placementById.get(rect.PlacementId);
                    if (!memberPlacement) continue;
                    rowMembers.push({
                        placementId: memberPlacement.placementId,
                        colSpan: memberPlacement.colSpan,
                        locked: !this.CanMutateCardGridPlacement(memberPlacement),
                    });
                }
                const rebalance = ComputeRowRebalanceColSpans(
                    rowMembers,
                    draggedId,
                    draggedPlacement.colSpan,
                    columns,
                    CARD_GRID_MIN_COL_SPAN,
                );
                if (!rebalance.CanFit) {
                    effectiveRowIntent = resolution.Position === 'before' ? 'new-row-before' : 'new-row-after';
                } else if (Object.keys(rebalance.ColSpanOverrides).length > 0) {
                    nextColSpanOverrides = rebalance.ColSpanOverrides;
                }
            }
        }

        const nextPreview = ComputeReorderedPlacementIds(currentPreview, draggedId, resolution.TargetIndex);
        const nextStartNewRow = ComputeStartNewRowForDrop(
            nextPreview,
            draggedId,
            effectiveRowIntent,
            currentStartNewRow,
            resolution.TargetPlacementId,
            resolution.Position,
        );

        const orderChanged = !arraysEqual(nextPreview, currentPreview);
        const rowBreakChanged = !recordsEqual(nextStartNewRow, currentStartNewRow);
        const colOverridesChanged = !numberRecordsEqual(nextColSpanOverrides, this.PreviewColSpanOverrides);
        if (orderChanged || rowBreakChanged || colOverridesChanged) {
            const wouldRevertImmediately = this.lastSwapPreviousIds !== null
                && this.lastSwapPreviousStartNewRow !== null
                && arraysEqual(nextPreview, this.lastSwapPreviousIds)
                && recordsEqual(nextStartNewRow, this.lastSwapPreviousStartNewRow)
                && !colOverridesChanged
                && Math.hypot(event.clientX - this.lastSwapClientX, event.clientY - this.lastSwapClientY) < CARD_GRID_DRAG_SWAP_HYSTERESIS_PX;
            if (!wouldRevertImmediately) {
                this.lastSwapPreviousIds = currentPreview;
                this.lastSwapPreviousStartNewRow = currentStartNewRow;
                this.lastSwapClientX = event.clientX;
                this.lastSwapClientY = event.clientY;
                this.PreviewOrderedIds = nextPreview;
                this.PreviewStartNewRowIds = nextStartNewRow;
                this.PreviewColSpanOverrides = nextColSpanOverrides;
                this.DropTargetPlacementId = resolution.TargetPlacementId;
                this.DropTargetPosition = resolution.Position;
                this.DropTargetIndex = nextPreview.indexOf(draggedId);
                if (this.DragGhost && draggedPlacement) {
                    const liveColSpan = nextColSpanOverrides?.[draggedId] ?? draggedPlacement.colSpan;
                    this.DragGhost = {
                        ...this.DragGhost,
                        ColSpan: liveColSpan,
                        DimensionsLabel: this.FormatPlacementSize(
                            liveColSpan,
                            draggedPlacement.rowSpan,
                            draggedPlacement.heightPx,
                        ),
                    };
                }
            }
        }
        this.cdr.markForCheck();
    }

    public OnCardDragPointerUp(event: PointerEvent): void {
        if (event === this.lastHandledPointerEvent) return;
        const isPendingMatch = this.pendingDragPointerId !== null && event.pointerId === this.pendingDragPointerId;
        const isActiveMatch = this.DraggingPlacementId !== null && event.pointerId === this.activeDragPointerId;
        if (!isPendingMatch && !isActiveMatch) return;
        this.lastHandledPointerEvent = event;

        if (isPendingMatch) {
            this.CancelActiveCardGridDrag();
            return;
        }

        const draggedId = this.DraggingPlacementId!;
        const finalOrder = this.PreviewOrderedIds ? [...this.PreviewOrderedIds] : null;
        const finalStartNewRow = this.PreviewStartNewRowIds ? { ...this.PreviewStartNewRowIds } : null;
        const finalColSpanOverrides = this.PreviewColSpanOverrides ? { ...this.PreviewColSpanOverrides } : null;
        const originalIds = this.ResolvedCardGrid?.Placements.map(p => p.placementId) ?? [];
        const originalStartNewRow = this.buildCurrentStartNewRowMap();

        this.CancelActiveCardGridDrag();

        if (finalOrder) {
            const orderChanged = !arraysEqual(finalOrder, originalIds);
            const changedStartNewRow: Record<string, boolean> = {};
            if (finalStartNewRow) {
                for (const id of finalOrder) {
                    const prevVal = originalStartNewRow[id] === true;
                    const nextVal = finalStartNewRow[id] === true;
                    if (nextVal !== prevVal) {
                        changedStartNewRow[id] = nextVal;
                    }
                }
            }
            const hasStartNewRowChanges = Object.keys(changedStartNewRow).length > 0;
            const hasColSpanChanges = finalColSpanOverrides !== null && Object.keys(finalColSpanOverrides).length > 0;
            if (orderChanged || hasStartNewRowChanges || hasColSpanChanges) {
                const targetIndex = finalOrder.indexOf(draggedId);
                if (targetIndex >= 0) {
                    this.commitCardGridReorder(
                        draggedId,
                        targetIndex,
                        finalOrder,
                        hasStartNewRowChanges ? changedStartNewRow : undefined,
                        hasColSpanChanges ? finalColSpanOverrides! : undefined,
                    );
                }
            }
        }
        this.cdr.markForCheck();
    }

    public OnCardDragPointerCancel(event: PointerEvent): void {
        if (event === this.lastHandledPointerEvent) return;
        const isPendingMatch = this.pendingDragPointerId !== null && event.pointerId === this.pendingDragPointerId;
        const isActiveMatch = this.DraggingPlacementId !== null && event.pointerId === this.activeDragPointerId;
        if (!isPendingMatch && !isActiveMatch) return;
        this.lastHandledPointerEvent = event;

        this.CancelActiveCardGridDrag();
        this.cdr.markForCheck();
    }

    public OnCardResizePointerDown(
        event: PointerEvent,
        placement: ResolvedCardGridPlacement,
        axis: CardGridResizeAxis = 'width',
    ): void {
        if (
            !this.IsEditing
            || this.IsMobileCardGrid
            || event.pointerType === 'touch'
            || !this.CanMutateCardGridPlacement(placement)
            || event.button !== 0
        ) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();

        const container = this.CardGridContainerEl?.nativeElement;
        const captureEl = event.currentTarget as HTMLElement | null;
        const cardEl = captureEl?.closest('.card-grid-item') as HTMLElement | null;
        if (!container || !cardEl) return;
        this.pendingCardMoveFocus = null;

        const cardRect = cardEl.getBoundingClientRect();
        const measuredHeight = cardRect.height >= 40
            ? cardRect.height
            : (placement.heightPx ?? MIN_CARD_GRID_HEIGHT_PX);

        this.activeResizePointerId = event.pointerId;
        this.activeResizeCaptureEl = captureEl;
        this.resizeSawNonZeroButtons = typeof event.buttons === 'number' && event.buttons > 0;
        this.resizeMoved = false;
        this.ResizingPlacementId = placement.placementId;
        this.ResizingAxis = axis;
        this.ResizingPreviewColSpan = placement.colSpan;
        this.ResizingPreviewRowSpan = this.EffectiveCardRowSpan(placement);
        this.ResizingPreviewHeightPx = placement.heightPx;
        this.resizeInitialColSpan = placement.colSpan;
        this.resizeInitialHeightPx = placement.heightPx;
        this.resizeStartX = event.clientX;
        this.resizeStartY = event.clientY;
        this.resizeStartWidth = cardRect.width;
        this.resizeStartHeight = measuredHeight;
        this.resizeGridWidth = Math.max(container.getBoundingClientRect().width, 1);

        try {
            captureEl?.setPointerCapture?.(event.pointerId);
        } catch {
            // Window-level listeners guarantee resize moves & mouse-up always register
        }
        this.syncActiveInteractionListeners();
        this.cdr.markForCheck();
    }

    public OnCardResizePointerMove(event: PointerEvent): void {
        if (event === this.lastHandledPointerEvent) return;
        if (!this.ResizingPlacementId || event.pointerId !== this.activeResizePointerId) return;
        this.lastHandledPointerEvent = event;

        if (typeof event.buttons === 'number') {
            if (event.buttons > 0) {
                this.resizeSawNonZeroButtons = true;
            } else if (this.resizeSawNonZeroButtons) {
                // Mouse button was released outside the window; finalize resize immediately
                this.lastHandledPointerEvent = null;
                this.OnCardResizePointerUp(event);
                return;
            }
        }

        const columns = this.ResolvedCardGrid?.Columns ?? 12;
        const gapPx = this.ResolvedCardGrid?.GapPx ?? DEFAULT_CARD_GRID_GAP_PX;
        let changed = false;

        if (this.ResizingAxis === 'width' || this.ResizingAxis === 'both') {
            const deltaX = event.clientX - this.resizeStartX;
            if (Math.abs(deltaX) >= 2) {
                this.resizeMoved = true;
            }
            const targetWidth = Math.max(80, this.resizeStartWidth + deltaX);
            const snappedCol = SnapColSpanFromWidth(targetWidth, this.resizeGridWidth, columns);
            if (snappedCol !== this.ResizingPreviewColSpan) {
                this.ResizingPreviewColSpan = snappedCol;
                this.resizeMoved = true;
                changed = true;
            }
        }

        if (this.ResizingAxis === 'height' || this.ResizingAxis === 'both') {
            const deltaY = event.clientY - this.resizeStartY;
            if (Math.abs(deltaY) >= 2) {
                this.resizeMoved = true;
            }
            const targetHeight = Math.max(MIN_CARD_GRID_HEIGHT_PX, this.resizeStartHeight + deltaY);
            const snappedHeightPx = SnapHeightPx(targetHeight, DEFAULT_CARD_GRID_ROW_UNIT_PX);
            const snappedRow = ComputeMicroRowSpanFromHeightPx(snappedHeightPx, gapPx, DEFAULT_CARD_GRID_ROW_UNIT_PX);
            if (snappedHeightPx !== this.ResizingPreviewHeightPx || snappedRow !== this.ResizingPreviewRowSpan) {
                this.ResizingPreviewHeightPx = snappedHeightPx;
                this.ResizingPreviewRowSpan = snappedRow;
                this.resizeMoved = true;
                changed = true;
            }
        }

        if (changed) {
            this.cdr.markForCheck();
        }
    }

    public OnCardResizePointerUp(event: PointerEvent): void {
        if (event === this.lastHandledPointerEvent) return;
        if (!this.ResizingPlacementId || event.pointerId !== this.activeResizePointerId) return;
        this.lastHandledPointerEvent = event;

        const placementId = this.ResizingPlacementId;
        const axis = this.ResizingAxis;
        const moved = this.resizeMoved;
        const initialColSpan = this.resizeInitialColSpan;
        const initialHeightPx = this.resizeInitialHeightPx;
        const finalColSpan = this.ResizingPreviewColSpan;
        const finalRowSpan = this.ResizingPreviewRowSpan;
        const finalHeightPx = this.ResizingPreviewHeightPx;

        this.CancelActiveCardGridResize();

        if (!moved || finalColSpan === null || finalRowSpan === null) {
            this.cdr.markForCheck();
            return;
        }

        const heightTouched = axis === 'height' || axis === 'both';
        const changedWidth = finalColSpan !== initialColSpan;
        const changedHeight = heightTouched && finalHeightPx !== initialHeightPx;
        if (changedWidth || changedHeight) {
            this.commitCardGridResize(
                placementId,
                finalColSpan,
                finalRowSpan,
                heightTouched ? finalHeightPx : undefined,
            );
        }
        this.cdr.markForCheck();
    }

    public OnCardResizePointerCancel(event: PointerEvent): void {
        if (event === this.lastHandledPointerEvent) return;
        if (!this.ResizingPlacementId || event.pointerId !== this.activeResizePointerId) return;
        this.lastHandledPointerEvent = event;

        this.CancelActiveCardGridResize();
        this.cdr.markForCheck();
    }

    /** Double-clicking the bottom or bottom-right corner handle resets card height cleanly back to Auto. */
    public OnCardResizeHeightReset(event: MouseEvent, placement: ResolvedCardGridPlacement): void {
        if (!this.IsEditing || this.IsMobileCardGrid || !this.CanMutateCardGridPlacement(placement)) return;
        event.preventDefault();
        event.stopPropagation();
        this.CancelActiveCardGridResize();
        this.commitCardGridResize(placement.placementId, placement.colSpan, DEFAULT_CARD_GRID_ROW_SPAN, null);
        this.cdr.markForCheck();
    }

    public OnCardResizeKeydown(event: KeyboardEvent, placement: ResolvedCardGridPlacement): void {
        if (!this.IsEditing || !this.CanMutateCardGridPlacement(placement)) return;
        if (event.key === 'Escape') {
            this.CancelActiveCardGridResize();
            event.preventDefault();
            event.stopPropagation();
            this.cdr.markForCheck();
            return;
        }
        if (event.key === 'Backspace' || event.key === 'Delete' || event.key === '0') {
            event.preventDefault();
            event.stopPropagation();
            this.commitCardGridResize(placement.placementId, placement.colSpan, DEFAULT_CARD_GRID_ROW_SPAN, null);
            return;
        }
        const columns = this.ResolvedCardGrid?.Columns ?? 12;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            event.stopPropagation();
            const nextColSpan = StepColSpanPreset(placement.colSpan, event.key === 'ArrowRight' ? 1 : -1, columns);
            if (nextColSpan !== placement.colSpan) {
                this.commitCardGridResize(placement.placementId, nextColSpan, this.EffectiveCardRowSpan(placement));
            }
            return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            const cardEl = (event.currentTarget as HTMLElement | null)?.closest('.card-grid-item') as HTMLElement | null;
            const measuredHeight = cardEl ? cardEl.getBoundingClientRect().height : undefined;
            const nextHeightPx = StepHeightPx(
                placement.heightPx,
                event.key === 'ArrowDown' ? 1 : -1,
                measuredHeight && measuredHeight >= 40 ? measuredHeight : undefined,
                DEFAULT_CARD_GRID_ROW_UNIT_PX,
            );
            const gapPx = this.ResolvedCardGrid?.GapPx ?? DEFAULT_CARD_GRID_GAP_PX;
            const nextRowSpan = ComputeMicroRowSpanFromHeightPx(nextHeightPx, gapPx, DEFAULT_CARD_GRID_ROW_UNIT_PX);
            if (nextHeightPx !== placement.heightPx) {
                this.commitCardGridResize(placement.placementId, placement.colSpan, nextRowSpan, nextHeightPx);
            }
        }
    }

    public OnCanvasDragOver(event: DragEvent): void {
        if (!this.IsEditing) return;
        const types = Array.from(event.dataTransfer?.types ?? []);
        if (types.includes('application/x-mj-widget-id') || types.includes('text/plain')) {
            event.preventDefault();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'copy';
            }

            const container = this.CardGridContainerEl?.nativeElement;
            const placements = this.ResolvedCardGrid?.Placements ?? [];
            let targetIndex = placements.length;
            if (container && placements.length > 0) {
                const itemRects = this.collectCardGridItemHitRects(container);
                const resolution = ResolveGridDropTargetFromPoint(
                    itemRects,
                    container.getBoundingClientRect().width,
                    event.clientX,
                    event.clientY,
                    null,
                );
                targetIndex = resolution.TargetIndex;
            }

            const orderedIds = placements.map(p => p.placementId);
            const renderIndex = ComputeLandingZoneRenderIndex(orderedIds, null, targetIndex);
            const changed = !this.CanvasWidgetDragOver
                || this.CatalogDropTargetIndex !== targetIndex
                || this.LandingZoneRenderIndex !== renderIndex;

            this.CanvasWidgetDragOver = true;
            this.CatalogDropTargetIndex = targetIndex;
            this.LandingZoneRenderIndex = renderIndex;
            this.LandingZoneColSpan = DEFAULT_CARD_GRID_COL_SPAN;
            this.LandingZoneRowSpan = DEFAULT_CARD_GRID_ROW_SPAN;
            this.syncActiveInteractionListeners();

            if (changed) {
                this.cdr.markForCheck();
            }
        }
    }

    public OnCanvasDragLeave(event: DragEvent): void {
        const boundary = this.CardGridCanvasEl?.nativeElement ?? this.CardGridContainerEl?.nativeElement;
        const related = event.relatedTarget as Node | null;
        if (boundary && related && boundary.contains(related)) return;
        if (this.CanvasWidgetDragOver) {
            this.clearCatalogDragState();
            this.cdr.markForCheck();
        }
    }

    public OnCanvasDrop(event: DragEvent): void {
        if (!this.IsEditing) return;
        const widgetId = event.dataTransfer?.getData('application/x-mj-widget-id')
            || event.dataTransfer?.getData('text/plain');
        const targetIndex = this.CatalogDropTargetIndex ?? (this.ResolvedCardGrid?.Placements.length ?? 0);
        this.clearCatalogDragState();
        if (!widgetId?.trim()) {
            this.cdr.markForCheck();
            return;
        }
        event.preventDefault();
        this.CardGridWidgetDropped.emit({ widgetId: widgetId.trim(), targetIndex });
        this.cdr.markForCheck();
    }

    private clearCatalogDragState(): void {
        this.CanvasWidgetDragOver = false;
        this.CatalogDropTargetIndex = null;
        if (!this.DraggingPlacementId) {
            this.LandingZoneRenderIndex = null;
        }
        this.syncActiveInteractionListeners();
    }

    private buildCurrentStartNewRowMap(): Record<string, boolean> {
        const map: Record<string, boolean> = {};
        for (const p of this.ResolvedCardGrid?.Placements ?? []) {
            map[p.placementId] = p.startNewRow === true;
        }
        return map;
    }

    private collectCardGridItemHitRects(container: HTMLElement): CardGridItemHitRect[] {
        const items = Array.from(container.querySelectorAll<HTMLElement>('.card-grid-item[data-placement-id]'));
        const rects: CardGridItemHitRect[] = [];
        for (const el of items) {
            const placementId = el.getAttribute('data-placement-id');
            if (!placementId) continue;
            const r = el.getBoundingClientRect();
            rects.push({
                PlacementId: placementId,
                Left: r.left,
                Top: r.top,
                Width: r.width,
                Height: r.height,
            });
        }
        return rects;
    }

    /**
     * Collects bounding rects for non-dragged Card Grid cards sorted in their current visual CSS `order`
     * sequence (`visualOrderIds`) so hit-test indices align 1:1 with live visual order.
     */
    private collectCardGridItemHitRectsInOrder(
        container: HTMLElement,
        visualOrderIds: readonly string[],
        excludePlacementId: string,
    ): CardGridItemHitRect[] {
        const byId = new Map<string, CardGridItemHitRect>();
        const items = Array.from(container.querySelectorAll<HTMLElement>('.card-grid-item[data-placement-id]'));
        for (const el of items) {
            const placementId = el.getAttribute('data-placement-id');
            if (!placementId || placementId === excludePlacementId) continue;
            const r = el.getBoundingClientRect();
            byId.set(placementId, {
                PlacementId: placementId,
                Left: r.left,
                Top: r.top,
                Width: r.width,
                Height: r.height,
            });
        }
        const ordered: CardGridItemHitRect[] = [];
        for (const id of visualOrderIds) {
            if (id === excludePlacementId) continue;
            const rect = byId.get(id);
            if (rect) ordered.push(rect);
        }
        return ordered;
    }

    private findScrollableAncestor(startEl: HTMLElement | null): HTMLElement | null {
        let current: HTMLElement | null = startEl;
        while (current) {
            const style = typeof getComputedStyle === 'function' ? getComputedStyle(current) : null;
            const overflowY = style?.overflowY ?? '';
            const isScrollableStyle = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
            if ((isScrollableStyle || current.classList.contains('main-content')) && current.scrollHeight > current.clientHeight + 2) {
                return current;
            }
            current = current.parentElement;
        }
        const docEl = typeof document !== 'undefined' ? (document.scrollingElement as HTMLElement | null) : null;
        if (docEl && docEl.scrollHeight > docEl.clientHeight + 2) {
            return docEl;
        }
        return null;
    }

    private updateDragEdgeAutoScroll(clientY: number): void {
        const scrollEl = this.findScrollableAncestor(this.CardGridContainerEl?.nativeElement ?? null);
        if (!scrollEl) {
            this.stopDragEdgeAutoScroll();
            return;
        }
        const delta = this.computeScrollDeltaForContainer(scrollEl, clientY);
        if (delta === 0) {
            this.stopDragEdgeAutoScroll();
            return;
        }
        scrollEl.scrollTop += delta;
        if (this.edgeAutoScrollRafId === null && typeof requestAnimationFrame === 'function') {
            const step = (): void => {
                this.edgeAutoScrollRafId = null;
                if (!this.DraggingPlacementId) return;
                const activeScrollEl = this.findScrollableAncestor(this.CardGridContainerEl?.nativeElement ?? null);
                if (!activeScrollEl) return;
                const nextDelta = this.computeScrollDeltaForContainer(activeScrollEl, this.lastDragClientY);
                if (nextDelta === 0) return;
                activeScrollEl.scrollTop += nextDelta;
                this.edgeAutoScrollRafId = requestAnimationFrame(step);
            };
            this.edgeAutoScrollRafId = requestAnimationFrame(step);
        }
    }

    private computeScrollDeltaForContainer(scrollEl: HTMLElement, clientY: number): number {
        const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
        const isDocumentScroller = typeof document !== 'undefined' && scrollEl === document.scrollingElement;
        const rect = isDocumentScroller
            ? { top: 0, bottom: viewportHeight }
            : scrollEl.getBoundingClientRect();
        const visibleTop = Math.max(0, rect.top);
        const visibleBottom = Math.min(viewportHeight, rect.bottom > rect.top ? rect.bottom : viewportHeight);
        return ComputeEdgeAutoScrollDelta(clientY, visibleTop, visibleBottom, CARD_GRID_EDGE_SCROLL_ZONE_PX);
    }

    private stopDragEdgeAutoScroll(): void {
        if (this.edgeAutoScrollRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.edgeAutoScrollRafId);
        }
        this.edgeAutoScrollRafId = null;
    }

    public OnFloatingAddWidgetClick(): void {
        if (this.CardGridAddWidgetRequested.observers.length > 0) {
            this.CardGridAddWidgetRequested.emit();
        } else {
            this.onAddPanelClick();
        }
    }

    public OnFloatingPropertiesClick(): void {
        this.CardGridPropertiesRequested.emit();
    }

    public OnFloatingResetClick(): void {
        if (this.CardGridResetRequested.observers.length > 0) {
            this.CardGridResetRequested.emit();
        } else {
            void this.ResetToDefault();
        }
    }

    public OnFloatingDoneClick(): void {
        if (this.CardGridDoneCustomizing.observers.length > 0) {
            this.CardGridDoneCustomizing.emit();
        } else if (this.IsEditing) {
            this.toggleEditMode();
        }
    }

    private commitCardGridReorder(
        placementId: string,
        targetIndex: number,
        orderedIds: string[],
        startNewRowOverrides?: Record<string, boolean>,
        colSpanOverrides?: Record<string, number>,
    ): void {
        const movedPlacement = this.ResolvedCardGrid?.Placements.find(p => p.placementId === placementId) ?? null;
        this.announceCardGridReorder(movedPlacement, placementId, targetIndex, orderedIds.length);
        const payload: CardGridPlacementReorderedEvent = {
            placementId,
            targetIndex,
            orderedIds,
            ...(startNewRowOverrides ? { startNewRowOverrides } : {}),
            ...(colSpanOverrides ? { colSpanOverrides } : {}),
        };
        this.CardGridPlacementReordered.emit(payload);
        if (this._explicitUserOverrides !== null || this.EditingLayerScope !== 'user' || !this.config) {
            return;
        }
        const res = ApplyCardGridReorderOrder(
            this.config.cardGrid,
            this.activeCardGridOverrides,
            orderedIds,
            this.effectiveRoleIds(),
            startNewRowOverrides,
            colSpanOverrides,
        );
        if (res.Applied) {
            this.activeCardGridOverrides = res.Overrides;
            this.applyResolvedCardGridInPlace(this.activeCardGridOverrides, movedPlacement, placementId, targetIndex);
            void SaveCardGridUserOverrides(
                this._dashboard?.ID,
                this.activeCardGridOverrides,
                this.ProviderToUse,
                this.UserSettingsStore,
            );
        }
    }

    /**
     * Applies updated user overrides to `ResolvedCardGrid` synchronously in-place so DOM order,
     * tab order, and focus follow committed reorders without tearing down mounted widgets.
     */
    private applyResolvedCardGridInPlace(
        overrides: CardGridUserOverrides,
        movedPlacement: ResolvedCardGridPlacement | null,
        placementId: string,
        expectedIndex: number,
    ): void {
        if (!this.config) return;
        const resolved = ResolveLayeredCardGridLayout(this.config.cardGrid, {
            userRoleIds: this.effectiveRoleIds(),
            userOverrides: overrides,
            surface: this.WidgetSurface,
        });
        this.ResolvedCardGrid = resolved;
        const totalColumns = resolved.Columns;
        for (const placement of resolved.Placements) {
            const ref = this._cardGridComponents.get(placement.placementId);
            if (!ref) continue;
            if (isComponentPartInstance(ref.instance)) {
                ref.instance.SizeClass = ResolvePlacementSizeClass(placement, totalColumns);
            }
            ref.instance.IsEditing = this.IsEditing && this.CanMutateCardGridPlacement(placement);
        }
        const actualIdx = resolved.Placements.findIndex(p => p.placementId === placementId);
        if (actualIdx >= 0 && actualIdx !== expectedIndex) {
            this.announceCardGridReorder(movedPlacement, placementId, actualIdx, resolved.Placements.length);
        }
        this.cdr.detectChanges();
        this.restorePendingCardMoveFocus();
    }

    /** Announces a Card Grid reorder to assistive technology through the shared announcer service. */
    private announceCardGridReorder(
        movedPlacement: ResolvedCardGridPlacement | null,
        placementId: string,
        targetIndex: number,
        totalCount: number,
    ): void {
        if (totalCount <= 0) return;
        const resolvedPlacement = movedPlacement
            ?? this.ResolvedCardGrid?.Placements.find(p => p.placementId === placementId)
            ?? null;
        const label = resolvedPlacement ? this.GetCardGridPlacementTitle(resolvedPlacement) : placementId;
        const position = Math.min(Math.max(targetIndex + 1, 1), totalCount);
        // Latest wins: a held move key ends with where the card landed, not a replay of every step.
        void this.announcer?.AnnounceLatest(
            DashboardViewerComponent.CARD_GRID_REORDER_ANNOUNCEMENT_KEY,
            `Moved ${label} to position ${position} of ${totalCount}`,
        );
    }

    /** Restores keyboard focus to the active move button (or its opposite at a boundary) after DOM reorder. */
    private restorePendingCardMoveFocus(): void {
        const target = this.pendingCardMoveFocus;
        if (!target) return;
        this.pendingCardMoveFocus = null;

        const cardEl = this.findCardGridItemElement(target.placementId);
        if (!cardEl) return;

        const primarySelector = target.direction === -1 ? '[data-move-up]' : '[data-move-down]';
        const fallbackSelector = target.direction === -1 ? '[data-move-down]' : '[data-move-up]';
        const primaryBtn = cardEl.querySelector<HTMLButtonElement>(primarySelector);
        const fallbackBtn = cardEl.querySelector<HTMLButtonElement>(fallbackSelector);

        const btnToFocus = primaryBtn && !primaryBtn.disabled
            ? primaryBtn
            : fallbackBtn && !fallbackBtn.disabled
                ? fallbackBtn
                : null;
        btnToFocus?.focus();
    }

    private findCardGridItemElement(placementId: string): HTMLElement | null {
        const container = this.CardGridContainerEl?.nativeElement;
        if (!container) return null;
        const items = container.querySelectorAll<HTMLElement>('.card-grid-item');
        for (let i = 0; i < items.length; i++) {
            if (items[i].getAttribute('data-placement-id') === placementId) {
                return items[i];
            }
        }
        return null;
    }

    private commitCardGridResize(
        placementId: string,
        colSpan: number,
        rowSpan: number,
        heightPx?: number | null,
    ): void {
        const eventPayload: CardGridPlacementResizedEvent = heightPx !== undefined
            ? { placementId, colSpan, rowSpan, heightPx }
            : { placementId, colSpan, rowSpan };
        this.CardGridPlacementResized.emit(eventPayload);
        if (this._explicitUserOverrides !== null || this.EditingLayerScope !== 'user') {
            return;
        }
        const patch: CardGridUserPlacementOverride = {
            placementId,
            colSpan,
            rowSpan,
            ...(heightPx !== undefined ? { heightPx } : {}),
        };
        void this.ApplyCardGridOverride(patch);
    }

    public OnConfigureCardGridPlacement(placementId: string): void {
        this.onConfigurePart(placementId);
    }

    public OnRemoveCardGridPlacement(placementId: string): void {
        const placement = this.ResolvedCardGrid?.Placements.find(p => p.placementId === placementId);
        this.PanelInteraction.emit({
            panelId: placementId,
            interactionType: 'custom',
            payload: {
                action: 'remove-part-requested',
                panelTitle: placement ? this.GetCardGridPlacementTitle(placement) : placementId,
                partTypeName: placement?.config?.type ?? placement?.widgetRef.partTypeName ?? 'Component',
            },
        });
    }

    /**
     * Fast-path when `UserOverrides` changes ONLY `layoutWidth` (placements, columns, and gap unchanged):
     * updates `ResolvedCardGrid` in-place so toggling Standard <-> Full Width is instantaneous with zero widget remount.
     */
    private tryApplyLayoutWidthOnlyUpdate(overrides: CardGridUserOverrides | null): boolean {
        if (!overrides || !this.config || !this.ResolvedCardGrid) {
            return false;
        }
        const nextResolved = ResolveLayeredCardGridLayout(this.config.cardGrid, {
            userRoleIds: this.effectiveRoleIds(),
            userOverrides: overrides,
            surface: this.WidgetSurface,
        });
        const prev = this.ResolvedCardGrid;
        if (
            nextResolved.LayoutWidth === prev.LayoutWidth
            || nextResolved.WinningScope !== prev.WinningScope
            || nextResolved.WinningRoleId !== prev.WinningRoleId
            || nextResolved.Columns !== prev.Columns
            || nextResolved.GapPx !== prev.GapPx
            || nextResolved.Placements.length !== prev.Placements.length
        ) {
            return false;
        }
        for (let i = 0; i < prev.Placements.length; i++) {
            if (JSON.stringify(prev.Placements[i]) !== JSON.stringify(nextResolved.Placements[i])) {
                return false;
            }
        }
        this.activeCardGridOverrides = overrides;
        this.ResolvedCardGrid = nextResolved;
        this.cdr.markForCheck();
        return true;
    }

    private async initializeCardGridLayout(generation: number): Promise<void> {
        if (!this.config) return;
        this.cancelDeferredLayoutInit();
        this.emitLayoutLifecycle('initializing');
        this.destroyLayout();
        this.propertyResolver?.ClearEventValues();

        this.activeCardGridOverrides = this._explicitUserOverrides
            ? this._explicitUserOverrides
            : await LoadCardGridUserOverrides(
                this._dashboard?.ID,
                this.ProviderToUse,
                this.UserSettingsStore,
            );

        if (generation !== this._layoutInitGeneration) {
            return;
        }

        this.ResolvedCardGrid = ResolveLayeredCardGridLayout(this.config.cardGrid, {
            userRoleIds: this.effectiveRoleIds(),
            userOverrides: this.activeCardGridOverrides,
            surface: this.WidgetSurface,
        });

        this.cdr.detectChanges();
        this.mountCardGridSlots();
        this.restorePendingCardMoveFocus();
        this.emitLayoutLifecycle('ready');
        this.LayoutReady.emit();
        this.resolveLayoutReady(generation);
    }

    private mountCardGridSlots(): void {
        this.destroyCardGridComponents();
        const mountGeneration = ++this._cardGridMountGeneration;
        const placements = this.ResolvedCardGrid?.Placements ?? [];
        const slots = this.CardGridSlots?.toArray() ?? [];
        const totalColumns = this.ResolvedCardGrid?.Columns ?? 12;

        placements.forEach((placement, index) => {
            const slot = slots[index];
            if (!slot) return;
            const panel = this.buildPanelForCardGridPlacement(placement);
            const partType = this.findPartTypeForCardGridPlacement(panel);
            const driverClass = this.resolveCardGridDriverClass(panel.config?.type, partType);
            if (!driverClass) return;

            const syncReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, driverClass);
            const syncClass = syncReg?.SubClass as Type<BaseDashboardPart> | undefined;
            if (syncClass) {
                this.instantiateCardGridPart(slot, syncClass, placement, panel, partType, totalColumns);
                return;
            }
            void this.mountCardGridSlotAsync(slot, driverClass, placement, panel, partType, totalColumns, mountGeneration);
        });
    }

    private async mountCardGridSlotAsync(
        slot: ViewContainerRef,
        driverClass: string,
        placement: ResolvedCardGridPlacement,
        panel: DashboardPanel,
        partType: MJDashboardPartTypeEntity | null,
        totalColumns: number,
        mountGeneration: number,
    ): Promise<void> {
        try {
            const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseDashboardPart, driverClass);
            if (mountGeneration !== this._cardGridMountGeneration) return;
            const rendererClass = reg?.SubClass as Type<BaseDashboardPart> | undefined;
            if (!rendererClass) return;
            this.instantiateCardGridPart(slot, rendererClass, placement, panel, partType, totalColumns);
        } catch (err) {
            console.error(`[DashboardViewer] Failed to load Card Grid part driver "${driverClass}":`, err);
        }
    }

    private instantiateCardGridPart(
        slot: ViewContainerRef,
        rendererClass: Type<BaseDashboardPart>,
        placement: ResolvedCardGridPlacement,
        panel: DashboardPanel,
        partType: MJDashboardPartTypeEntity | null,
        totalColumns: number,
    ): void {
        const partInjector = this.createPartInjector();
        const ref = slot.createComponent(rendererClass, {
            environmentInjector: this.environmentInjector,
            injector: partInjector,
        });
        const instance = ref.instance;
        instance.PartType = partType;
        if (this.Provider) {
            instance.Provider = this.Provider;
        }
        if (isComponentPartInstance(instance)) {
            instance.PlacementId = placement.placementId;
            instance.DashboardId = this._dashboard?.ID ?? null;
            instance.Surface = placement.surface;
            instance.SizeClass = ResolvePlacementSizeClass(placement, totalColumns);
            instance.AllowAuthorPreview = this.AllowAuthorPreview;
            instance.UserSettingsStore = this.UserSettingsStore;
        }
        instance.IsEditing = this.IsEditing && this.CanMutateCardGridPlacement(placement);
        this.bindPartToProperties(instance, panel);
        instance.Panel = panel;

        instance.ConfigureRequested.subscribe(() => this.onConfigurePart(placement.placementId));
        instance.RemoveRequested.subscribe(() => this.OnRemoveCardGridPlacement(placement.placementId));
        instance.NavigationRequested.subscribe((evt: DashboardNavRequestEvent) => this.NavigationRequested.emit(evt));
        instance.PartEvent.subscribe((evt: DashboardPartEventArgs) => this.onPartEvent(placement.placementId, evt));

        ref.changeDetectorRef.detectChanges();
        this._cardGridComponents.set(placement.placementId, ref);
    }

    private findPartTypeForCardGridPlacement(panel: DashboardPanel): MJDashboardPartTypeEntity | null {
        if (panel.partTypeId) {
            const byId = this.PartTypes.find(pt => UUIDsEqual(pt.ID, panel.partTypeId));
            if (byId) return byId;
        }
        const configType = typeof panel.config?.type === 'string' ? panel.config.type.trim().toLowerCase() : '';
        return configType
            ? (this.PartTypes.find(pt => pt.Name.trim().toLowerCase() === configType) ?? null)
            : null;
    }

    private resolveCardGridDriverClass(
        configType: string | undefined,
        partType: MJDashboardPartTypeEntity | null,
    ): string | null {
        if (partType?.DriverClass?.trim()) {
            return partType.DriverClass.trim();
        }
        switch ((configType ?? 'Component').trim().toLowerCase()) {
            case 'view':
                return 'ViewPanelRenderer';
            case 'query':
                return 'QueryPanelRenderer';
            case 'artifact':
                return 'ArtifactPanelRenderer';
            case 'weburl':
                return 'WebURLPanelRenderer';
            case 'component':
                return 'ComponentPanelRenderer';
            default:
                return 'ComponentPanelRenderer';
        }
    }

    private buildPanelForCardGridPlacement(placement: ResolvedCardGridPlacement): DashboardPanel {
        const panelType = placement.config?.type?.trim()
            || placement.widgetRef.partTypeName?.trim()
            || 'Component';
        const partType = this.PartTypes.find(pt => pt.Name.trim().toLowerCase() === panelType.toLowerCase());
        const panelConfig: PanelConfig = {
            ...(placement.config ?? {}),
            type: panelType,
            ...(placement.widgetRef.componentName ? { componentName: placement.widgetRef.componentName } : {}),
            ...(placement.widgetRef.componentNamespace ? { componentNamespace: placement.widgetRef.componentNamespace } : {}),
            ...(placement.widgetRef.componentVersion ? { componentVersion: placement.widgetRef.componentVersion } : {}),
            ...(placement.widgetRef.compiledWidgetClassName ? { compiledWidgetClassName: placement.widgetRef.compiledWidgetClassName } : {}),
        };
        return {
            id: placement.placementId,
            title: placement.title
                || placement.widgetRef.componentName
                || placement.widgetRef.compiledWidgetClassName
                || panelType
                || placement.placementId,
            icon: placement.icon || partType?.Icon || undefined,
            partTypeId: partType?.ID ?? '',
            config: panelConfig,
        };
    }

    private destroyCardGridComponents(): void {
        this._cardGridMountGeneration++;
        this._cardGridComponents.forEach(ref => ref.destroy());
        this._cardGridComponents.clear();
    }

    private effectiveRoleIds(): string[] {
        if (this.UserRoleIds && this.UserRoleIds.length > 0) {
            return this.UserRoleIds;
        }
        const userRoles = this.ProviderToUse?.CurrentUser?.UserRoles ?? [];
        return userRoles.map(ur => ur.RoleID).filter((id): id is string => Boolean(id));
    }

    private subscribeToLayoutEvents(): void {
        if (!this._glService) return;

        this._glService.onLayoutChanged
            .pipe(takeUntil(this._destroy$))
            .subscribe((event: LayoutChangedEvent) => {
                this.onLayoutChanged(event);
            });

        this._glService.onPanelClosed
            .pipe(takeUntil(this._destroy$))
            .subscribe((panelId: string) => {
                this.onPanelClosed(panelId);
            });

        this._glService.onPanelSelected
            .pipe(takeUntil(this._destroy$))
            .subscribe((panelId: string) => {
                this.onPanelSelected(panelId);
            });

        this._glService.OnStackAction
            .pipe(takeUntil(this._destroy$))
            .subscribe((event: StackActionEvent) => this.onStackAction(event));
    }

    /** Asks the host to edit or remove the part a stack header button acts on. */
    private onStackAction(event: StackActionEvent): void {
        switch (event.Action) {
            case 'edit':
                this.onConfigurePart(event.PanelId);
                break;
            case 'remove':
                this.onRemovePart(event.PanelId);
                break;
        }
    }

    private onLayoutChanged(event: LayoutChangedEvent): void {
        if (this.config) {
            this.config.layout = event.layout;
            this.markDirty();

            // Map layout change types to config change types
            const changeType = event.changeType === 'close' ? 'panel-removed' : 'layout';
            this.configChanged.emit({
                config: this.config,
                changeType
            });
        }
    }

    private onPanelClosed(panelId: string): void {
        // Skip panel removal during layout reinit (panels are being recreated, not actually closed)
        if (this._isReinitializing) {
            return;
        }

        // Sync layout config - panel was removed from GL's tree
        if (this.config && this._glService) {
            const currentLayout = this._glService.getLayoutConfig();
            if (currentLayout) {
                this.config.layout = currentLayout;
            }
        }

        // Destroy component & clean up per-placement user settings
        this.destroyPanelComponent(panelId);
        void CleanupPlacementUserState(panelId, this._dashboard?.ID, this.ProviderToUse, this.UserSettingsStore);
        this.markDirty();
    }

    private onPanelSelected(panelId: string): void {
        // Could be used to highlight selected panel in edit mode
    }

    // ========================================
    // Private Methods - Panel Components
    // ========================================

    /**
     * Create a panel component from the DashboardPanel data.
     * Panel comes directly from GL's componentState - no lookup needed.
     * @param glService The layout that asks for the part. When it is no longer the viewer's layout
     * once the part is created (a newer build replaced it, or it was removed), the part is destroyed.
     */
    private async createPanelComponent(panel: DashboardPanel, container: HTMLElement, glService: GoldenLayoutWrapperService): Promise<void> {
        const partType = this.PartTypes.find(pt => UUIDsEqual(pt.ID, panel.partTypeId));

        // Create the panel wrapper; the Golden Layout tab shows the part's title
        const wrapper = document.createElement('div');
        wrapper.className = 'dashboard-part-wrapper';
        wrapper.style.cssText = 'display: flex; flex-direction: column; height: 100%; background: var(--mj-bg-surface);';

        // Create content area (shielded with inert in edit mode so widgets look identical but ignore clicks/focus/keys)
        const content = document.createElement('div');
        content.className = 'dashboard-part-content';
        content.style.cssText = 'flex: 1; overflow: auto; min-height: 0;';
        if (this.IsEditing) {
            content.setAttribute('inert', '');
        }

        // Try to create dynamic component via ClassFactory
        const componentRef = await this.createDynamicPartComponent(panel, partType, content);

        if (glService !== this._glService) {
            if (componentRef) {
                this.releasePartComponent(componentRef);
            }
            return;
        }

        if (!componentRef) {
            // Fallback to static rendering if no DriverClass or component creation failed
            this.renderPartContent(panel, content, partType);
        }

        wrapper.appendChild(content);
        container.appendChild(wrapper);

        // Store reference for cleanup
        this._panelComponents.set(panel.id, { wrapper, componentRef: componentRef || undefined });
    }

    /**
     * Create a dynamic part component using ClassFactory
     */
    private async createDynamicPartComponent(
        panel: DashboardPanel,
        partType: MJDashboardPartTypeEntity | undefined,
        container: HTMLElement
    ): Promise<ComponentRef<BaseDashboardPart> | null> {
        if (!partType?.DriverClass) {
            return null;
        }

        try {
            // Resolve the registered component class via ClassFactory WITHOUT instantiating it
            // outside Angular's DI context (parts using inject() would throw NG0203).
            const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(
                BaseDashboardPart,
                partType.DriverClass
            );

            const componentClass = reg?.SubClass as Type<BaseDashboardPart> | undefined;
            if (!componentClass) {
                return null;
            }

            // Create the component dynamically inside Angular's injection context
            const componentRef = createComponent(componentClass, {
                environmentInjector: this.environmentInjector,
                elementInjector: this.createPartInjector()
            });

            // Set inputs on the component. The property context goes first, so the part's first load uses it.
            const instance = componentRef.instance;
            this.bindPartToProperties(instance, panel);
            instance.Panel = panel;
            instance.PartType = partType;
            instance.IsEditing = this.IsEditing;
            // The part reads and runs data through the viewer's provider. Without one, the part keeps
            // its own default (the global provider), exactly as before.
            if (this.Provider) {
                instance.Provider = this.Provider;
            }

            // Subscribe to events
            instance.ConfigureRequested.subscribe(() => {
                this.onConfigurePart(panel.id);
            });
            instance.RemoveRequested.subscribe(() => {
                this.onRemovePart(panel.id);
            });
            instance.NavigationRequested.subscribe((event: DashboardNavRequestEvent) => {
                this.NavigationRequested.emit(event);
            });
            instance.PartEvent.subscribe((event: DashboardPartEventArgs) => {
                this.onPartEvent(panel.id, event);
            });

            // Attach component to DOM
            container.appendChild(componentRef.location.nativeElement);

            // Attach to Angular's change detection
            this.appRef.attachView(componentRef.hostView);

            return componentRef;
        } catch (error) {
            console.error('[DashboardViewer] Failed to create dynamic component:', error);
            return null;
        }
    }

    private renderPartContent(panel: DashboardPanel, container: HTMLElement, partType: MJDashboardPartTypeEntity | undefined): void {
        const config = panel.config;

        switch (config?.type) {
            case 'WebURL':
                this.renderWebURLPart(panel, container, config);
                break;
            case 'View':
                this.renderViewPart(panel, container, config);
                break;
            case 'Query':
                this.renderQueryPart(panel, container, config);
                break;
            case 'Artifact':
                this.renderArtifactPart(panel, container, config);
                break;
            default:
                this.renderPlaceholderPart(panel, container, partType);
        }
    }

    private renderWebURLPart(panel: DashboardPanel, container: HTMLElement, config: PanelConfig): void {
        const url = config['url'] as string | undefined;
        if (!url) {
            container.innerHTML = `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary); text-align: center; padding: 24px;">
                    <i class="fa-solid fa-globe" style="font-size: 48px; color: var(--mj-text-muted); margin-bottom: 16px;"></i>
                    <h4 style="margin: 0 0 8px 0; color: var(--mj-text-primary);">No URL Configured</h4>
                    <p style="margin: 0; font-size: 13px;">Use Edit part to set a URL.</p>
                </div>
            `;
            return;
        }

        const sandboxMode = config['sandboxMode'] as string | undefined;
        // Determine sandbox permissions based on mode
        let sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups';
        if (sandboxMode === 'strict') {
            sandbox = 'allow-scripts';
        } else if (sandboxMode === 'permissive') {
            sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-top-navigation';
        }

        const iframe = document.createElement('iframe');
        iframe.src = url;
        iframe.style.cssText = 'width: 100%; height: 100%; border: none;';
        iframe.sandbox.value = sandbox;
        if (config['allowFullscreen'] !== false) {
            iframe.allowFullscreen = true;
        }
        iframe.title = panel.title;

        container.appendChild(iframe);
    }

    private renderViewPart(panel: DashboardPanel, container: HTMLElement, config: PanelConfig): void {
        const viewId = config['viewId'] as string | undefined;
        const entityName = config['entityName'] as string | undefined;
        if (!viewId && !entityName) {
            container.innerHTML = `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary); text-align: center; padding: 24px;">
                    <i class="fa-solid fa-table" style="font-size: 48px; color: var(--mj-text-muted); margin-bottom: 16px;"></i>
                    <h4 style="margin: 0 0 8px 0; color: var(--mj-text-primary);">No View Selected</h4>
                    <p style="margin: 0; font-size: 13px;">Use Edit part to choose a view.</p>
                </div>
            `;
            return;
        }

        const viewInfo = viewId ? viewId.substring(0, 8) + '...' : entityName;
        const displayModeValue = config['displayMode'] as string | undefined;
        const displayMode = displayModeValue === 'grid' ? 'Grid View' : displayModeValue === 'cards' ? 'Card View' : 'Timeline View';
        container.innerHTML = `
            <div style="display: flex; flex-direction: column; height: 100%; background: var(--mj-bg-surface);">
                <div style="padding: 16px 20px; border-bottom: 1px solid var(--mj-border-default); background: var(--mj-bg-surface-card);">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <i class="fa-solid fa-table" style="font-size: 20px; color: var(--mj-brand-primary);"></i>
                        <div>
                            <div style="font-weight: 500; color: var(--mj-text-primary); font-size: 14px;">Entity View</div>
                            <div style="font-size: 12px; color: var(--mj-text-secondary);">${EscapeHTML(entityName || 'View ' + viewInfo)}</div>
                        </div>
                        <span style="margin-left: auto; padding: 4px 10px; background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent); color: var(--mj-brand-primary); border-radius: 12px; font-size: 11px; font-weight: 500;">${EscapeHTML(displayMode)}</span>
                    </div>
                </div>
                <div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--mj-text-muted); padding: 24px;">
                    <i class="fa-solid fa-spinner fa-spin" style="font-size: 24px; margin-bottom: 12px;"></i>
                    <p style="margin: 0; font-size: 13px;">Entity grid loading...</p>
                    <p style="margin: 8px 0 0 0; font-size: 11px; color: var(--mj-text-muted);">Full implementation pending Angular integration</p>
                </div>
            </div>
        `;
    }

    private renderQueryPart(panel: DashboardPanel, container: HTMLElement, config: PanelConfig): void {
        const queryId = config['queryId'] as string | undefined;
        const queryName = config['queryName'] as string | undefined;
        if (!queryId && !queryName) {
            container.innerHTML = `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary); text-align: center; padding: 24px;">
                    <i class="fa-solid fa-database" style="font-size: 48px; color: var(--mj-text-muted); margin-bottom: 16px;"></i>
                    <h4 style="margin: 0 0 8px 0; color: var(--mj-text-primary);">No Query Selected</h4>
                    <p style="margin: 0; font-size: 13px;">Use Edit part to choose a query.</p>
                </div>
            `;
            return;
        }

        const autoRefreshSeconds = (config['autoRefreshSeconds'] as number) || 0;
        const queryInfo = queryName || (queryId ? queryId.substring(0, 8) + '...' : 'Unknown');
        container.innerHTML = `
            <div style="display: flex; flex-direction: column; height: 100%; background: var(--mj-bg-surface);">
                <div style="padding: 16px 20px; border-bottom: 1px solid var(--mj-border-default); background: var(--mj-bg-surface-card);">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <i class="fa-solid fa-database" style="font-size: 20px; color: var(--mj-brand-primary);"></i>
                        <div>
                            <div style="font-weight: 500; color: var(--mj-text-primary); font-size: 14px;">Query Results</div>
                            <div style="font-size: 12px; color: var(--mj-text-secondary);">${EscapeHTML(queryInfo)}</div>
                        </div>
                        <span style="margin-left: auto; padding: 4px 10px; background: color-mix(in srgb, var(--mj-status-success) 10%, transparent); color: var(--mj-status-success); border-radius: 12px; font-size: 11px; font-weight: 500;">${autoRefreshSeconds > 0 ? 'Refresh: ' + autoRefreshSeconds + 's' : 'Manual refresh'}</span>
                    </div>
                </div>
                <div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--mj-text-muted); padding: 24px;">
                    <i class="fa-solid fa-spinner fa-spin" style="font-size: 24px; margin-bottom: 12px;"></i>
                    <p style="margin: 0; font-size: 13px;">Query grid loading...</p>
                    <p style="margin: 8px 0 0 0; font-size: 11px; color: var(--mj-text-muted);">Full implementation pending Angular integration</p>
                </div>
            </div>
        `;
    }

    private renderArtifactPart(panel: DashboardPanel, container: HTMLElement, config: PanelConfig): void {
        const artifactId = config['artifactId'] as string | undefined;
        if (!artifactId) {
            container.innerHTML = `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary); text-align: center; padding: 24px;">
                    <i class="fa-solid fa-cube" style="font-size: 48px; color: var(--mj-text-muted); margin-bottom: 16px;"></i>
                    <h4 style="margin: 0 0 8px 0; color: var(--mj-text-primary);">No Artifact Selected</h4>
                    <p style="margin: 0; font-size: 13px;">Use Edit part to choose an artifact.</p>
                </div>
            `;
            return;
        }

        const versionNumber = config['versionNumber'] as number | undefined;
        const artifactInfo = artifactId.substring(0, 8) + '...';
        const versionInfo = versionNumber ? `v${versionNumber}` : 'Latest';
        container.innerHTML = `
            <div style="display: flex; flex-direction: column; height: 100%; background: var(--mj-bg-surface);">
                <div style="padding: 16px 20px; border-bottom: 1px solid var(--mj-border-default); background: var(--mj-bg-surface-card);">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <i class="fa-solid fa-cube" style="font-size: 20px; color: var(--mj-brand-primary);"></i>
                        <div>
                            <div style="font-weight: 500; color: var(--mj-text-primary); font-size: 14px;">Artifact</div>
                            <div style="font-size: 12px; color: var(--mj-text-secondary);">ID: ${EscapeHTML(artifactInfo)}</div>
                        </div>
                        <span style="margin-left: auto; padding: 4px 10px; background: color-mix(in srgb, var(--mj-status-error) 10%, transparent); color: var(--mj-status-error); border-radius: 12px; font-size: 11px; font-weight: 500;">${EscapeHTML(versionInfo)}</span>
                    </div>
                </div>
                <div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--mj-text-muted); padding: 24px;">
                    <i class="fa-solid fa-spinner fa-spin" style="font-size: 24px; margin-bottom: 12px;"></i>
                    <p style="margin: 0; font-size: 13px;">Artifact viewer loading...</p>
                    <p style="margin: 8px 0 0 0; font-size: 11px; color: var(--mj-text-muted);">Full implementation pending Angular integration</p>
                </div>
            </div>
        `;
    }

    private renderPlaceholderPart(panel: DashboardPanel, container: HTMLElement, partType: MJDashboardPartTypeEntity | undefined): void {
        const partTypeName = partType?.Name || 'Custom';
        container.innerHTML = `
            <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary); text-align: center; padding: 24px;">
                <i class="fa-solid fa-puzzle-piece" style="font-size: 48px; color: var(--mj-text-muted); margin-bottom: 16px;"></i>
                <h4 style="margin: 0 0 8px 0; color: var(--mj-text-primary);">${EscapeHTML(partTypeName)} Part</h4>
                <p style="margin: 0; font-size: 13px;">This part type is not yet fully implemented.</p>
            </div>
        `;
    }

    // ========================================
    // Private Methods - Properties, mappings and wires
    // ========================================

    private createPropertyResolver(): DashboardPropertyResolver {
        const resolver = new DashboardPropertyResolver(this.config?.Properties ?? [], () => this.resolutionContext());
        resolver.SetAllowBoundRecordKeys(this.IsEntityBound);
        resolver.SetHostValues(this.computeEffectiveHostPropertyValues());
        return resolver;
    }

    private computeEffectiveHostPropertyValues(): Record<string, PropertyValue> {
        const merged: Record<string, PropertyValue> = {};
        if (this.IsEntityBound) {
            const source = this._boundRecord ?? this._boundRecordKey ?? this.PickedBoundRecord ?? this.PickedBoundRecordKey;
            if (source !== null && source !== undefined) {
                const boundValues = BuildBoundRecordPropertyValues(
                    this.BoundEntityInfo,
                    source,
                    this.config?.Properties ?? null,
                );
                Object.assign(merged, boundValues);
            }
        }
        if (this._hostProperties) {
            for (const [k, v] of Object.entries(this._hostProperties)) {
                if (v !== undefined) {
                    merged[k] = v;
                }
            }
        }
        return merged;
    }

    private createPartInjector(): Injector {
        const visited = this.EffectiveVisitedDashboardIds;
        if (visited.length === 0 || typeof this.injector?.get !== 'function') {
            return this.injector;
        }
        return Injector.create({
            providers: [{ provide: MJ_VISITED_DASHBOARD_IDS, useValue: visited }],
            parent: this.injector,
        });
    }

    /** Token defaults are worked out in the browser, for the provider's user, in the browser's zone. */
    private resolutionContext(): PropertyResolutionContext {
        const user = this.ProviderToUse?.CurrentUser;
        return { User: user ? { ID: user.ID, Email: user.Email, Name: user.Name } : undefined, TimeZone: GetLocalTimeZone() };
    }

    /** True when the part takes a property context: the dashboard has properties, or the part has mappings. */
    private takesPropertyContext(panel: DashboardPanel | null): boolean {
        return !!panel && (this.IsEntityBound || (this.config?.Properties?.length ?? 0) > 0 || GetInputMappings(panel.config).length > 0);
    }

    // ========================================
    // Entity-Bound Record Picker Methods
    // ========================================

    public OnBoundPickerFocus(): void {
        if (!this.ShowBoundRecordPicker) return;
        this.setPickerDropdownOpen(true);
        if (this.PickerOptions.length === 0 && !this.PickerLoading) {
            void this.runBoundRecordSearch(this.PickerSearchText);
        }
        this.cdr.markForCheck();
    }

    public OnBoundPickerInput(query: string): void {
        this.PickerSearchText = query;
        this.setPickerDropdownOpen(true);
        this.PickerActiveIndex = -1;
        if (this.pickerDebounceTimer) {
            clearTimeout(this.pickerDebounceTimer);
        }
        this.pickerDebounceTimer = setTimeout(() => {
            this.pickerDebounceTimer = null;
            void this.runBoundRecordSearch(this.PickerSearchText);
        }, BOUND_PICKER_DEBOUNCE_MS);
    }

    public OnBoundPickerKeydown(event: KeyboardEvent): void {
        if (!this.PickerDropdownOpen && (event.key === 'ArrowDown' || event.key === 'Enter')) {
            this.OnBoundPickerFocus();
            return;
        }
        if (event.key === 'Escape') {
            this.setPickerDropdownOpen(false);
            this.cdr.markForCheck();
            return;
        }
        if (this.PickerOptions.length === 0) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.PickerActiveIndex = (this.PickerActiveIndex + 1) % this.PickerOptions.length;
            this.cdr.markForCheck();
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.PickerActiveIndex = (this.PickerActiveIndex - 1 + this.PickerOptions.length) % this.PickerOptions.length;
            this.cdr.markForCheck();
        } else if (event.key === 'Enter' && this.PickerActiveIndex >= 0 && this.PickerActiveIndex < this.PickerOptions.length) {
            event.preventDefault();
            this.SelectBoundRecordOption(this.PickerOptions[this.PickerActiveIndex]);
        }
    }

    public SelectBoundRecordOption(option: BoundRecordPickerOption): void {
        if (this.pickerDebounceTimer) {
            clearTimeout(this.pickerDebounceTimer);
            this.pickerDebounceTimer = null;
        }
        this.boundLabelGeneration++;
        // Make the user's pick the authoritative bound record immediately so parts reload with the new record
        // and any host echo of the same key is a no-op that preserves the record's label and @record.* fields.
        this._boundRecordKey = option.Key;
        this._boundRecord = option.RawRecord;
        this.PickedBoundRecordKey = option.Key;
        this.PickedBoundRecord = option.RawRecord;
        this.PickedBoundRecordLabel = option.Label;
        this.PickerSearchText = option.Label;
        this.setPickerDropdownOpen(false);
        this.PickerActiveIndex = -1;
        this.applyBoundRecordUpdate();
        this.BoundRecordKeyChange.emit(option.KeySegment);
    }

    public ClearPickedBoundRecord(): void {
        const hadSelection = this.HasHostBoundRecord || this.PickedBoundRecordKey !== null || this.PickedBoundRecord !== null;
        this._boundRecordKey = null;
        this._boundRecord = null;
        this.boundLabelGeneration++;
        this.resetPickedBoundRecord(false);
        if (hadSelection) {
            this.BoundRecordKeyChange.emit(null);
        }
        if (this.ShowAwaitingBoundRecordState) {
            this.destroyLayout();
            this.layoutDeferredForBoundPick = true;
        } else {
            this.applyBoundRecordUpdate();
        }
        this.cdr.markForCheck();
    }

    public CloseBoundPickerDropdown(): void {
        this.setPickerDropdownOpen(false);
        this.cdr.markForCheck();
    }

    private resetPickedBoundRecord(emitClear: boolean): void {
        const hadPick = this.PickedBoundRecordKey !== null || this.PickedBoundRecord !== null;
        this.PickedBoundRecordKey = null;
        this.PickedBoundRecord = null;
        this.PickedBoundRecordLabel = '';
        this.PickerSearchText = '';
        this.setPickerDropdownOpen(false);
        this.PickerOptions = [];
        this.PickerError = null;
        this.PickerActiveIndex = -1;
        if (emitClear && hadPick) {
            this.BoundRecordKeyChange.emit(null);
        }
    }

    private boundKeySignature(value: CompositeKey | string | null | undefined): string {
        if (value === null || value === undefined) return '';
        if (typeof value === 'string') return value.trim();
        return value.ToCompactURLSegment?.() ?? '';
    }

    private onBoundRecordInputChanged(): void {
        if (!this.HasHostBoundRecord) {
            this.boundLabelGeneration++;
            this.resetPickedBoundRecord(false);
        } else if (this.ShowBoundRecordPicker) {
            this.syncHostBoundPickerLabel();
        }
        if (!this.config) return;
        if (this.ShowAwaitingBoundRecordState) {
            this.destroyLayout();
            this.layoutDeferredForBoundPick = true;
            this.cdr.markForCheck();
            return;
        }
        this.applyBoundRecordUpdate();
    }

    private syncHostBoundPickerLabel(): void {
        const hostSig = this.boundKeySignature(this._boundRecordKey);
        const pickedSig = this.boundKeySignature(this.PickedBoundRecordKey);
        // Preserve an already-resolved human label when the host key matches the current pick
        if (hostSig && hostSig === pickedSig && this.PickedBoundRecordLabel) {
            return;
        }
        const fallback = this.resolveHostRecordLabel();
        if (fallback) {
            this.PickedBoundRecordLabel = fallback;
            this.PickerSearchText = fallback;
        }
        if (!this._boundRecord && this._boundRecordKey !== null) {
            void this.resolveBoundRecordDisplayLabel(this._boundRecordKey);
        }
    }

    private async resolveBoundRecordDisplayLabel(key: CompositeKey | string): Promise<void> {
        const entityInfo = this.BoundEntityInfo;
        const provider = this.ProviderToUse;
        const nameField = entityInfo?.NameField?.Name;
        if (!entityInfo || !provider || !nameField) return;
        const compositeKey = ResolveBoundCompositeKey(entityInfo, key);
        if (!compositeKey || compositeKey.KeyValuePairs.length === 0) return;
        const whereClause = typeof compositeKey.ToWhereClause === 'function' ? compositeKey.ToWhereClause() : '';
        if (!whereClause) return;

        const generation = ++this.boundLabelGeneration;
        const expectedSig = this.boundKeySignature(key);
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<Record<string, unknown>>({
                EntityName: entityInfo.Name,
                ExtraFilter: whereClause,
                Fields: [...new Set([...entityInfo.PrimaryKeys.map(pk => pk.Name), nameField])],
                MaxRows: 1,
                ResultType: 'simple',
            });
            if (generation !== this.boundLabelGeneration) return;
            if (this.boundKeySignature(this._boundRecordKey) !== expectedSig) return;
            const row = result.Success && Array.isArray(result.Results) ? result.Results[0] : null;
            const rawName = row ? row[nameField] : undefined;
            if (rawName !== null && rawName !== undefined && String(rawName).trim().length > 0) {
                const label = String(rawName).trim();
                this.PickedBoundRecordLabel = label;
                this.PickerSearchText = label;
                this.cdr.markForCheck();
            }
        } catch {
            // Best-effort label hydration; fallback key remains visible
        }
    }

    private resolveHostRecordLabel(): string {
        if (this._boundRecord) {
            const entity = this.BoundEntityInfo;
            const nameField = entity?.NameField?.Name;
            if (nameField && typeof this._boundRecord[nameField] === 'string' && String(this._boundRecord[nameField]).trim()) {
                return String(this._boundRecord[nameField]).trim();
            }
            if (typeof this._boundRecord['Name'] === 'string' && String(this._boundRecord['Name']).trim()) {
                return String(this._boundRecord['Name']).trim();
            }
        }
        return this.boundKeySignature(this._boundRecordKey);
    }

    private applyBoundRecordUpdate(): void {
        if (!this.propertyResolver) {
            this.propertyResolver = this.createPropertyResolver();
        } else {
            this.propertyResolver.SetAllowBoundRecordKeys(this.IsEntityBound);
            this.propertyResolver.SetHostValues(this.computeEffectiveHostPropertyValues());
        }
        if (this.layoutDeferredForBoundPick && !this.ShowAwaitingBoundRecordState) {
            this.layoutDeferredForBoundPick = false;
            const nextGen = ++this._layoutInitGeneration;
            void this.initializeLayout(nextGen, false);
            this.cdr.markForCheck();
            return;
        }
        this.pushPropertyContexts();
        this.cdr.markForCheck();
    }

    private async runBoundRecordSearch(rawQuery: string): Promise<void> {
        const entityName = this.BoundEntityName;
        const provider = this.ProviderToUse;
        if (!entityName || !provider) return;

        const entityInfo = this.BoundEntityInfo;
        const generation = ++this.pickerSearchGeneration;
        this.PickerLoading = true;
        this.PickerError = null;
        this.cdr.markForCheck();

        try {
            const nameField = entityInfo?.ReadableNameField(provider.CurrentUser) ?? null;
            const fields = this.selectBoundPickerFields(entityInfo, provider.CurrentUser);
            const rv = RunView.FromMetadataProvider(provider);
            const trimmed = rawQuery.trim();
            const result = await rv.RunView<Record<string, unknown>>({
                EntityName: entityName,
                ...(fields.length > 0 ? { Fields: fields } : {}),
                ...(trimmed ? { UserSearchString: trimmed } : {}),
                ...(nameField ? { OrderBy: `${nameField.Name} ASC` } : {}),
                MaxRows: BOUND_PICKER_MAX_RESULTS,
                ResultType: 'simple',
            }, provider.CurrentUser);

            if (generation !== this.pickerSearchGeneration) return;
            if (!result.Success) {
                this.PickerError = `Unable to search ${this.BoundEntityDisplayName} records. Please try again.`;
                this.PickerOptions = [];
            } else {
                const rows = Array.isArray(result.Results) ? result.Results : [];
                this.PickerOptions = rows.map(row => this.buildBoundPickerOption(row, entityInfo));
            }
        } catch (err) {
            if (generation !== this.pickerSearchGeneration) return;
            this.PickerError = `Unable to search ${this.BoundEntityDisplayName} records. Please try again.`;
            this.PickerOptions = [];
        } finally {
            if (generation === this.pickerSearchGeneration) {
                this.PickerLoading = false;
                this.cdr.markForCheck();
            }
        }
    }

    private selectBoundPickerFields(entityInfo: EntityInfo | null, user: UserInfo): string[] {
        if (!entityInfo) return [];
        const selected = new Set<string>();
        for (const pk of entityInfo.PrimaryKeys ?? []) {
            selected.add(pk.Name);
        }
        const nameField = entityInfo.ReadableNameField(user);
        if (nameField) {
            selected.add(nameField.Name);
        }
        const secondaryCandidates = (entityInfo.Fields ?? []).filter(
            f => entityInfo.IsFieldReadableByUser(f.Name, user) && !f.IsPrimaryKey && !f.IsBinaryFieldType && f.DefaultInView && !f.Name.startsWith('__mj_'),
        );
        for (const f of secondaryCandidates.slice(0, 2)) {
            selected.add(f.Name);
        }
        return [...selected];
    }

    private buildBoundPickerOption(row: Record<string, unknown>, entityInfo: EntityInfo | null): BoundRecordPickerOption {
        const key = entityInfo && entityInfo.PrimaryKeys.length > 0
            ? CompositeKey.FromEntityRecord(entityInfo, row)
            : new CompositeKey();
        const keySegment = key.KeyValuePairs.length > 0 ? key.ToCompactURLSegment() : '';
        const nameField = entityInfo?.NameField?.Name;
        const rawLabel = nameField ? row[nameField] : undefined;
        const label = rawLabel !== null && rawLabel !== undefined && String(rawLabel).trim().length > 0
            ? String(rawLabel).trim()
            : (keySegment || 'Record');

        const subtitleParts: string[] = [];
        const secondaryFields = (entityInfo?.Fields ?? []).filter(
            f => !f.IsPrimaryKey && f.Name !== nameField && !f.IsBinaryFieldType && f.DefaultInView && !f.Name.startsWith('__mj_'),
        ).slice(0, 2);
        for (const f of secondaryFields) {
            const val = row[f.Name];
            if (val !== null && val !== undefined && String(val).trim().length > 0) {
                subtitleParts.push(String(val).trim());
            }
        }
        if (subtitleParts.length === 0 && keySegment && keySegment !== label) {
            subtitleParts.push(keySegment);
        }

        return {
            Key: key,
            KeySegment: keySegment,
            Label: label,
            Subtitle: subtitleParts.join(' · '),
            RawRecord: row,
        };
    }

    /** The properties and their values as one panel sees them (without its own events' values). */
    private contextFor(panelId: string): DashboardPartContext {
        return { Properties: this.config?.Properties ?? [], Values: this.propertyResolver?.ValuesFor(panelId) ?? {} };
    }

    /** Hands a new part its property context and wired events. A dashboard without them sets neither. */
    private bindPartToProperties(instance: BaseDashboardPart, panel: DashboardPanel): void {
        if (this.takesPropertyContext(panel)) {
            instance.PropertyContext = this.contextFor(panel.id);
        }
        const wired = [...new Set(this.GetWires().filter(w => w.Panel === panel.id).map(w => w.Event))];
        if (wired.length > 0) {
            instance.WiredEvents = wired;
        }
    }

    /** Hands every part its current context. A part reloads only when the values it runs with changed. */
    private pushPropertyContexts(): void {
        this._panelComponents.forEach((entry, panelId) => {
            const instance = entry.componentRef?.instance;
            if (instance && this.takesPropertyContext(instance.Panel)) {
                instance.PropertyContext = this.contextFor(panelId);
            }
        });
        this._cardGridComponents.forEach((ref, placementId) => {
            const instance = ref.instance;
            if (this.takesPropertyContext(instance.Panel)) {
                instance.PropertyContext = this.contextFor(placementId);
            }
        });
    }

    /**
     * A part raised an event. A View or Query selection reaches the host as `record-select`. Each wire
     * from the event sets its property (a cleared selection removes the value it set), and the parts get
     * the new values; the part that raised it doesn't see its own value, so it isn't refreshed by it.
     */
    private onPartEvent(panelId: string, event: DashboardPartEventArgs): void {
        if (event.Values && (event.Event === RECORD_SELECTED_EVENT || event.Event === ROW_SELECTED_EVENT)) {
            this.PanelInteraction.emit({ panelId, interactionType: 'record-select', payload: { event: event.Event, values: event.Values } });
        }
        const wires = this.GetWires().filter(w => w.Panel === panelId && w.Event === event.Event);
        if (wires.length === 0) {
            if (event.Event && event.Event !== RECORD_SELECTED_EVENT && event.Event !== ROW_SELECTED_EVENT) {
                this.PanelInteraction.emit({
                    panelId,
                    interactionType: 'custom',
                    payload: {
                        action: event.Event,
                        values: event.Values ?? {},
                    },
                });
            }
            return;
        }
        if (!this.propertyResolver) return;
        for (const wire of wires) {
            const value = event.Values ? NormalizeEventValue(event.Values[wire.Value]) : null;
            this.propertyResolver.SetEventValue(wire.Property, value, panelId);
        }
        this.pushPropertyContexts();
    }

    /** Refreshes `WiredEvents` and `PropertyContext` live on every mounted Card Grid part after Properties/Wires change. */
    private syncCardGridPropertyBindings(): void {
        this._cardGridComponents.forEach((ref, placementId) => {
            const instance = ref.instance;
            const wired = [...new Set(this.GetWires().filter(w => w.Panel === placementId).map(w => w.Event))];
            instance.WiredEvents = wired.length > 0 ? wired : null;
            instance.PropertyContext = this.takesPropertyContext(instance.Panel)
                ? this.contextFor(placementId)
                : null;
            ref.changeDetectorRef.detectChanges();
        });
    }

    /** True when the dashboard has properties, wires or any part mapping: only then does a save check them. */
    private hasBindings(): boolean {
        const panels = this.GetAllPanels();
        return this.GetDashboardProperties().length > 0 || this.GetWires().length > 0
            || panels.some(p => GetInputMappings(p.config).length > 0);
    }

    /**
     * Checks the properties, mappings and wires before a save. Returns true, with LastSaveError and an
     * `error` event saying why, when the save must be refused. A dashboard without them is not checked.
     */
    private async refuseBrokenBindings(): Promise<boolean> {
        const problems = await this.validateBindings();
        this.LastSaveError = problems.length > 0 ? problems.join(' ') : null;
        if (this.LastSaveError) {
            this.error.emit({ message: `The dashboard can't be saved: ${this.LastSaveError}` });
        }
        return this.LastSaveError !== null;
    }

    /** The problems a save refuses. Loads the interfaces of the parts with mappings or wires, and enforces Gate G11 for Card Grid mode. */
    private async validateBindings(): Promise<string[]> {
        if (!this.config) return [];
        const errors: string[] = [];
        errors.push(...ValidateDashboardConfig(this.config));
        const boundEntityName = GetDashboardBoundEntityName(this.config);
        const availableEntities = this.ProviderToUse?.Entities;
        if (boundEntityName && Array.isArray(availableEntities) && availableEntities.length > 0 && !this.ProviderToUse.EntityByName(boundEntityName)) {
            errors.push(`BoundEntityName "${boundEntityName}" was not found in entity metadata.`);
        }
        if (this.IsCardGridMode && this.CardGridWidgetResolver) {
            const g11 = ValidateCardGridLayout(this.config.cardGrid, {
                ResolveWidget: this.CardGridWidgetResolver,
                DashboardProperties: this.GetDashboardProperties(),
            });
            if (!g11.Valid) {
                errors.push(...g11.Errors.map(e => e.Message));
            }
        }
        if (this.hasBindings()) {
            const panels = this.GetAllPanels();
            const wiredPanels = new Set(this.GetWires().map(w => w.Panel));
            const toLoad = panels.filter(p => GetInputMappings(p.config).length > 0 || wiredPanels.has(p.id));
            const interfaces = await this.LoadPartInterfaces(toLoad);
            errors.push(...ValidateDashboardBindings({ Properties: this.GetDashboardProperties(), Wires: this.GetWires(), Panels: panels, Interfaces: interfaces }));
        }
        return errors;
    }

    private onConfigurePart(panelId: string): void {
        // Emit event for parent to handle configuration
        this.PanelInteraction.emit({
            panelId,
            interactionType: 'custom',
            payload: { action: 'configure-part-requested' }
        });
    }

    private onRemovePart(panelId: string): void {
        // Emit event for parent to show confirmation dialog, with the part's title and part type name
        const panel = FindPanelInLayout(this.config?.layout ?? null, panelId);
        this.PanelInteraction.emit({
            panelId,
            interactionType: 'custom',
            payload: {
                action: 'remove-part-requested',
                panelTitle: panel?.title || 'this part',
                partTypeName: this.GetPartTypeForPanel(panelId)?.Name ?? null
            }
        });
    }

    /**
     * Confirm removal of a panel (called by parent after confirmation dialog)
     */
    public ConfirmRemovePanel(panelId: string): void {
        this.RemovePanel(panelId);
    }

    /** @deprecated Use {@link ConfirmRemovePanel}. */
    public confirmRemovePanel(panelId: string): void {
      return this.ConfirmRemovePanel(panelId);
    }

    private destroyPanelComponent(panelId: string): void {
        const entry = this._panelComponents.get(panelId);
        if (entry) {
            // Destroy the Angular component if present
            if (entry.componentRef) {
                this.releasePartComponent(entry.componentRef);
            }
            this._panelComponents.delete(panelId);
        }
    }

    /** Detaches a part component from change detection and destroys it. */
    private releasePartComponent(componentRef: ComponentRef<BaseDashboardPart>): void {
        this.appRef.detachView(componentRef.hostView);
        componentRef.destroy();
    }

    private updateCardGridChildEditModes(): void {
        this._cardGridComponents.forEach((ref, placementId) => {
            const placement = this.ResolvedCardGrid?.Placements.find(p => p.placementId === placementId);
            ref.instance.IsEditing = this.IsEditing && (placement ? this.CanMutateCardGridPlacement(placement) : false);
        });
    }

    private updatePanelEditModes(): void {
        // Update IsEditing and inert interaction shield on all dynamic components
        this._panelComponents.forEach((entry) => {
            if (entry.componentRef) {
                entry.componentRef.instance.IsEditing = this.IsEditing;
            }
            const contentEl = entry.wrapper.querySelector<HTMLElement>('.dashboard-part-content');
            if (contentEl) {
                if (this.IsEditing) {
                    contentEl.setAttribute('inert', '');
                } else {
                    contentEl.removeAttribute('inert');
                }
            }
        });
        this.updateCardGridChildEditModes();

        // Save current layout before reinitializing (preserves user's arrangement)
        if (this._glService && this.config) {
            const currentLayout = this._glService.getLayoutConfig();
            if (currentLayout) {
                this.config.layout = currentLayout;
            }
        }

        // Reinitialize layout to apply new Golden Layout settings (edit mode lock/unlock)
        if (this._glService) {
            this.initializeLayout();
        }
    }

    // ========================================
    // Private Methods - State
    // ========================================

    private markDirty(): void {
        this.HasUnsavedChanges = true;

        if (this.AutoSave && this.config) {
            this.save();
        }
    }
}

/** Type guard identifying `ComponentPartComponent` instances so Card Grid only sets widget-specific inputs on Component renderers. */
function isComponentPartInstance(instance: BaseDashboardPart): instance is ComponentPartComponent {
    return 'PlacementId' in instance && 'Surface' in instance && 'SizeClass' in instance;
}

/** Sets a list on the config, or removes its key when the list is empty, so an unused feature leaves no trace. */
function setOrRemoveList<K extends 'Properties' | 'Wires'>(config: DashboardConfig, key: K, list: NonNullable<DashboardConfig[K]>): void {
    if (list.length > 0) {
        config[key] = list;
    } else {
        delete config[key];
    }
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function recordsEqual(a: Readonly<Record<string, boolean>>, b: Readonly<Record<string, boolean>>): boolean {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
        if ((a[key] === true) !== (b[key] === true)) {
            return false;
        }
    }
    return true;
}

function numberRecordsEqual(
    a: Readonly<Record<string, number>> | null,
    b: Readonly<Record<string, number>> | null,
): boolean {
    if (a === b) return true;
    const keysA = a ? Object.keys(a) : [];
    const keysB = b ? Object.keys(b) : [];
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
        if (!b || a![key] !== b[key]) return false;
    }
    return true;
}
