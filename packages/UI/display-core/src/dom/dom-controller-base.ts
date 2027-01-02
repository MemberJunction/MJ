/**
 * Abstract base class shared by all 14 L1 vanilla DOM display controllers
 * (covering all 13 display modalities + `MJTreeController`).
 *
 * Enforces:
 * - Zero MemberJunction runtime, zero Angular, zero React, zero forbidden libs
 * - Strict PascalCase public APIs & camelCase private internals
 * - Uniform `On`/`Off`, synchronous `Before*` cancelable events, `After*` notifications
 * - Complete imperative API (`Refresh`, `ResetViewport`, `FitToView`, `ZoomIn`, `ZoomOut`,
 *   `SelectItems`, `ClearSelection`, `ScrollToItem`, `ExpandAll`, `CollapseAll`,
 *   `Filter`, `Export`, `GetState`, `ApplyState`, `Destroy`)
 * - Deterministic listener cleanup in `Destroy()`
 * - WCAG 2.1 AA live-region announcements & `prefers-reduced-motion` awareness
 */

import type { MJEventArgs, MJCancellableEventArgs } from '../events/index.js';
import type { DisplayFieldValue, DisplayRecord, IDatasetSchema, IDataFieldSchema } from '../types/dataset-schema.js';
import { GridFormattingEngine } from '../engines/grid-formatting.engine.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';
import {
  ExportTabularToXlsx,
  SchemaFieldsToExportColumns,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';
import {
  CoerceImageResultToPngBlob,
  RegisterDisplayExportProvider,
  UnregisterDisplayExportProvider,
} from './dom-export.js';
import type { LivePoliteness } from '@memberjunction/ui-primitives-core/core';
import {
  AnnounceViaSharedRegion,
  BuildAccessibleDataTable,
  BuildVisibleDataTable,
  CreateHtmlElement,
  EscapeCsvCell,
  EscapeXmlText,
  FocusElementWithClearance,
  FormatPlainValue,
  NextA11yId,
  PrefersReducedMotion,
  ResolveRecordKey,
} from './dom-a11y.js';
import {
  AfterExportEventArgs,
  AfterFilterChangeEventArgs,
  AfterRefreshEventArgs,
  AfterSelectionChangeEventArgs,
  AfterStateApplyEventArgs,
  AfterViewportChangeEventArgs,
  BeforeExportEventArgs,
  BeforeFilterChangeEventArgs,
  BeforeRefreshEventArgs,
  BeforeSelectionChangeEventArgs,
  BeforeStateApplyEventArgs,
  BeforeViewportChangeEventArgs,
  type BaseDisplayEventMap,
  type DisplayEventHandler,
  type DisplayExportFormat,
} from './dom-events.js';

/** Optional DOM mount slots enabling hosts to customize chrome without subclassing. */
export interface DisplaySlotHooks {
  RenderToolbar?: (container: HTMLElement) => void;
  RenderHeader?: (container: HTMLElement) => void;
  RenderFooter?: (container: HTMLElement) => void;
  RenderEmpty?: (container: HTMLElement, message: string) => void;
  RenderTooltip?: (container: HTMLElement, record: DisplayRecord) => void;
}

/** Persisted base controller state using camelCase keys for JSON compatibility. */
export interface BaseDisplayControllerState<TConfig> {
  selectedKeys: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  expandedKeys: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  zoom: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  config: TConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Constructor options shared by all L1 vanilla DOM controllers. */
export interface BaseDisplayControllerOptions<TConfig> {
  Container?: HTMLElement | null;
  Records?: readonly DisplayRecord[];
  Schema?: IDatasetSchema | null;
  Config?: TConfig;
  KeyField?: string;
  DeniedFields?: ReadonlySet<string> | readonly string[];
  AriaLabel?: string;
  AriaLabelledBy?: string;
  /** Optional explicit title used for downloaded export filenames (falls back to Schema.DisplayName or AriaLabel). */
  ExportTitle?: string;
  /** Optional custom accessible summary overriding the generated summary for visual widgets (T1). */
  Summary?: string;
  /** When true, hides the built-in "View as table" toggle button (e.g. inside DataViewer when Grid is enabled, D1). */
  HideTableToggle?: boolean;
  /** Marks the widget busy (`aria-busy="true"`) and announces completion once when cleared (A3). */
  Loading?: boolean;
  /** Optional error message rendered with `role="alert"` and announced assertively (A4). */
  ErrorMessage?: string | null;
  KeyboardNavigation?: boolean;
  EmptyMessage?: string;
  Slots?: Partial<DisplaySlotHooks>;
}

/** Parameters for {@link BaseDisplayController.RenderVisualA11yHost}. */
export interface VisualA11yHostOptions {
  /** Generated plain-language summary (overridden by `this.Summary` if supplied by host). */
  SummaryText: string;
  /** Caption for the plain semantic HTML table view. */
  TableCaption: string;
  /** Column headers for the table view. */
  Headers: readonly string[];
  /** Cell rows for the table view. */
  Rows: ReadonlyArray<ReadonlyArray<string>>;
  /** Optional extra accessible action buttons placed in the visual bar (e.g. Pause/Resume, Select cluster). */
  ExtraActions?: readonly HTMLElement[];
  /** When true, keeps the summary text in DOM for `aria-describedby` (T1) while hiding it visually with `.mj-a11y-sr-only`. */
  HideSummaryVisually?: boolean;
  /** Renders the primary visual representation into `visualContainer` when table mode is inactive. */
  RenderVisual: (visualContainer: HTMLElement) => void;
}

/** Tracked DOM event listener entry removed deterministically on `Destroy()`. */
interface RegisteredDomListener {
  Target: EventTarget;
  Type: string;
  Listener: EventListenerOrEventListenerObject;
  Options?: AddEventListenerOptions;
}

/** Captured focus target restored after `Refresh()` rebuilds `contentElement`. */
interface FocusSnapshot {
  ItemKey: string | null;
  ItemIndex: number;
  SubControlAttr: string | null;
  SubControlValue: string | null;
  SecondaryAttr: string | null;
  SecondaryValue: string | null;
}

const FOCUS_SUBCONTROL_ATTRS: readonly string[] = [
  'data-mj-select-all',
  'data-mj-row-checkbox',
  'data-mj-gantt-toggle',
  'data-mj-expand-btn',
  'data-mj-column-toggle',
  'data-mj-cell-key',
  'data-mj-sort-header',
  'data-date',
  'data-series-toggle',
  'data-category-toggle',
  'data-mj-select-cluster',
  'data-pin-key',
  'data-point-id',
  'data-tag',
  'data-mj-table-toggle',
  'data-mj-grab-btn',
  'data-mj-move-select',
  'data-mj-col-menu',
  'data-mj-detail-toggle',
  'data-mj-graph-pause',
];

/** Optional minimum zoom floor. */
const MIN_ZOOM_FACTOR = 0.25; // Readability floor preventing invisible zoomed-out canvases
/** Optional maximum zoom ceiling. */
const MAX_ZOOM_FACTOR = 4.0; // Usability ceiling keeping coordinates and scrollbars finite
/** Default zoom increment/decrement step. */
const ZOOM_STEP_FACTOR = 1.25; // Standard 25% multiplicative zoom step

type AnyDisplayController = BaseDisplayController<
  object,
  BaseDisplayControllerState<object>,
  BaseDisplayEventMap<BaseDisplayControllerState<object>>
>;

const CONTROLLER_BY_ROOT = new WeakMap<HTMLElement, AnyDisplayController>();

/** Looks up the live L1 display controller mounted on `element` or its first `[data-mj-display]` descendant. */
export function GetDisplayControllerForElement(
  element: HTMLElement | null | undefined,
): AnyDisplayController | null {
  if (!element) return null;
  const direct = CONTROLLER_BY_ROOT.get(element);
  if (direct && !direct.IsDestroyed) return direct;
  if (typeof element.querySelector === 'function') {
    const root = element.querySelector<HTMLElement>('[data-mj-display]');
    if (root) {
      const found = CONTROLLER_BY_ROOT.get(root);
      if (found && !found.IsDestroyed) return found;
    }
  }
  return null;
}

/** Abstract base controller for all pure L1 vanilla DOM display widgets. */
export abstract class BaseDisplayController<
  TConfig extends object,
  TState extends BaseDisplayControllerState<TConfig>,
  TEventMap extends BaseDisplayEventMap<TState>,
> {
  public abstract readonly Modality: string;

  protected records: DisplayRecord[];
  protected schema: IDatasetSchema | null;
  protected config: TConfig;
  protected keyField: string;
  protected deniedFields: Set<string>;
  protected ariaLabel: string;
  protected ariaLabelledBy: string | null;
  protected exportTitle: string | null;
  protected summary: string | null;
  protected hideTableToggle: boolean;
  protected loading: boolean;
  protected errorMessage: string | null;
  protected isTableViewActive: boolean = false;
  protected keyboardNavigation: boolean;
  protected emptyMessage: string;
  protected slots: Partial<DisplaySlotHooks>;
  protected selectedKeys: Set<string> = new Set();
  protected expandedKeys: Set<string> = new Set();
  protected zoom: number = 1;
  protected filterPredicate: ((record: DisplayRecord, index: number) => boolean) | null = null;
  protected container: HTMLElement | null = null;
  protected rootElement: HTMLElement | null = null;
  protected contentElement: HTMLElement | null = null;
  protected errorBannerElement: HTMLElement | null = null;
  protected exportSlotElement: HTMLElement | null = null;
  private exportSlotRenderer: ((container: HTMLElement) => void) | null = null;
  protected destroyed: boolean = false;
  protected reducedMotion: boolean = false;
  private hasExplicitAriaName: boolean;
  private warnedMissingAriaName: boolean = false;
  private orderedItemKeys: string[] = [];
  private activeOverlayCloseFns: Array<() => void> = [];

  private readonly eventHandlers = new Map<keyof TEventMap, Set<DisplayEventHandler<MJEventArgs>>>();
  private readonly domListeners: RegisteredDomListener[] = [];
  private readonly itemElements = new Map<string, HTMLElement>();
  private mediaQueryList: MediaQueryList | null = null;
  private mediaQueryListener: ((e: MediaQueryListEvent) => void) | null = null;
  private pendingFocusSnapshot: FocusSnapshot | null = null;

  constructor(defaultConfig: TConfig, options: BaseDisplayControllerOptions<TConfig> = {}) {
    this.records = options.Records ? [...options.Records] : [];
    this.schema = options.Schema ?? null;
    this.config = { ...defaultConfig, ...(options.Config ?? {}) };
    this.keyField = options.KeyField ?? this.schema?.KeyFields?.[0] ?? 'ID';
    this.deniedFields = new Set(Array.from(options.DeniedFields ?? []).map((f) => f.trim().toLowerCase()));
    this.hasExplicitAriaName = Boolean(
      (options.AriaLabel && options.AriaLabel.trim().length > 0) ||
      (options.AriaLabelledBy && options.AriaLabelledBy.trim().length > 0),
    );
    this.ariaLabel = options.AriaLabel?.trim() || 'Data display';
    this.ariaLabelledBy = options.AriaLabelledBy?.trim() || null;
    this.exportTitle = options.ExportTitle?.trim() || null;
    this.summary = options.Summary?.trim() || null;
    this.hideTableToggle = Boolean(options.HideTableToggle);
    this.loading = Boolean(options.Loading);
    this.errorMessage = options.ErrorMessage ?? null;
    this.keyboardNavigation = options.KeyboardNavigation !== false;
    this.emptyMessage = options.EmptyMessage ?? 'No records to display.';
    this.slots = { ...(options.Slots ?? {}) };
    this.reducedMotion = PrefersReducedMotion();
  }

  /**
   * Called at the end of concrete subclass constructors so all subclass field initializers
   * have completed before `Mount()` invokes `Refresh()` / `RenderContent()`.
   */
  protected MountIfProvided(container?: HTMLElement | null): void {
    if (container) {
      this.Mount(container);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public PascalCase properties
  // ─────────────────────────────────────────────────────────────────────────

  public get Records(): readonly DisplayRecord[] {
    return this.records;
  }

  public set Records(value: readonly DisplayRecord[]) {
    this.records = [...value];
    if (this.IsMounted) this.Refresh();
  }

  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  public set Schema(value: IDatasetSchema | null) {
    this.schema = value;
    if (value?.KeyFields?.[0] && !this.keyField) {
      this.keyField = value.KeyFields[0];
    }
    if (this.IsMounted) this.Refresh();
  }

  public get Config(): TConfig {
    return this.config;
  }

  public set Config(value: TConfig) {
    this.config = { ...value };
    this.OnConfigChange();
    if (this.IsMounted) this.Refresh();
  }

  public get KeyField(): string {
    return this.keyField;
  }

  public set KeyField(value: string) {
    this.keyField = value;
    if (this.IsMounted) this.Refresh();
  }

  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  public set AriaLabel(value: string) {
    this.ariaLabel = value;
    if (value.trim().length > 0) {
      this.hasExplicitAriaName = true;
    }
    this.syncRootAccessibleName();
  }

  public get AriaLabelledBy(): string | null {
    return this.ariaLabelledBy;
  }

  public set AriaLabelledBy(value: string | null) {
    this.ariaLabelledBy = value?.trim() || null;
    if (this.ariaLabelledBy) {
      this.hasExplicitAriaName = true;
    }
    this.syncRootAccessibleName();
  }

  public get Summary(): string | null {
    return this.summary;
  }

  public set Summary(value: string | null) {
    this.summary = value?.trim() || null;
    if (this.IsMounted) this.Refresh();
  }

  public get HideTableToggle(): boolean {
    return this.hideTableToggle;
  }

  public set HideTableToggle(value: boolean) {
    this.hideTableToggle = Boolean(value);
    if (this.hideTableToggle) {
      this.isTableViewActive = false;
    }
    if (this.IsMounted) this.Refresh();
  }

  public get IsTableViewActive(): boolean {
    return this.isTableViewActive;
  }

  /** Toggles between visual and plain semantic HTML table mode (T2-T3). */
  public ToggleTableView(active?: boolean): void {
    const next = active !== undefined ? active : !this.isTableViewActive;
    if (this.isTableViewActive === next) return;
    this.isTableViewActive = next;
    if (this.IsMounted) {
      this.Refresh();
      this.Announce(next ? 'Switched to data table view.' : 'Switched to visual view.');
    }
  }

  public get Loading(): boolean {
    return this.loading;
  }

  /** Sets `aria-busy` while loading and announces completion once when loading finishes (A3). */
  public SetLoading(loading: boolean, completionMessage?: string): void {
    const wasLoading = this.loading;
    this.loading = Boolean(loading);
    if (this.rootElement) {
      this.rootElement.setAttribute('aria-busy', String(this.loading));
    }
    if (wasLoading && !this.loading) {
      const count = this.GetFilteredRecords().length;
      this.Announce(completionMessage ?? `Loaded ${count} item(s).`, 'polite');
    }
  }

  public get ErrorMessage(): string | null {
    return this.errorMessage;
  }

  /** Displays or clears an accessible alert banner and announces errors assertively (A4). */
  public SetError(message: string | null): void {
    const normalized = message?.trim() || null;
    const changed = normalized !== this.errorMessage;
    this.errorMessage = normalized;
    this.syncErrorBanner();
    if (normalized && changed) {
      this.Announce(normalized, 'assertive');
    }
  }

  public get KeyboardNavigation(): boolean {
    return this.keyboardNavigation;
  }

  public set KeyboardNavigation(value: boolean) {
    this.keyboardNavigation = value;
  }

  /** Updates field-level security denied fields and re-renders if mounted. */
  public SetDeniedFields(fields: ReadonlySet<string> | readonly string[] | undefined): void {
    this.deniedFields = new Set(fields ? Array.from(fields, (f) => f.toLowerCase()) : []);
    if (this.IsMounted) this.Refresh();
  }

  /** Replaces DOM slot mount hooks for host framework containment (Angular TemplateRef / React portals). */
  public SetSlots(slots: Partial<DisplaySlotHooks>): void {
    this.slots = { ...slots };
    if (this.IsMounted) this.Refresh();
  }

  /** Batch-updates controller options and performs a single Refresh pass. */
  public Update(patch: Partial<BaseDisplayControllerOptions<TConfig>>): void {
    if (this.destroyed) return;
    if (patch.Records !== undefined) this.records = [...patch.Records];
    if (patch.Schema !== undefined) {
      this.schema = patch.Schema;
      if (patch.Schema?.KeyFields?.[0] && !this.keyField) {
        this.keyField = patch.Schema.KeyFields[0];
      }
    }
    if (patch.Config !== undefined) {
      this.config = { ...patch.Config };
      this.OnConfigChange();
    }
    if (patch.KeyField !== undefined) this.keyField = patch.KeyField;
    if (patch.DeniedFields !== undefined) {
      this.deniedFields = new Set(Array.from(patch.DeniedFields, (f) => f.toLowerCase()));
    }
    if (patch.AriaLabel !== undefined) {
      this.ariaLabel = patch.AriaLabel;
      if (patch.AriaLabel.trim().length > 0) this.hasExplicitAriaName = true;
      this.syncRootAccessibleName();
    }
    if ('AriaLabelledBy' in patch) {
      this.ariaLabelledBy = patch.AriaLabelledBy?.trim() || null;
      this.hasExplicitAriaName = Boolean(
        this.ariaLabelledBy || (this.ariaLabel.trim().length > 0 && this.ariaLabel !== 'Data display'),
      );
      this.syncRootAccessibleName();
    }
    if ('Summary' in patch) {
      this.summary = patch.Summary?.trim() || null;
    }
    if ('ExportTitle' in patch) {
      this.exportTitle = patch.ExportTitle?.trim() || null;
    }
    if (patch.HideTableToggle !== undefined) {
      this.hideTableToggle = Boolean(patch.HideTableToggle);
      if (this.hideTableToggle) this.isTableViewActive = false;
    }
    if (patch.Loading !== undefined) {
      this.SetLoading(patch.Loading);
    }
    if (patch.ErrorMessage !== undefined) {
      this.SetError(patch.ErrorMessage);
    }
    if (patch.KeyboardNavigation !== undefined) this.keyboardNavigation = patch.KeyboardNavigation;
    if (patch.EmptyMessage !== undefined) this.emptyMessage = patch.EmptyMessage;
    if (patch.Slots !== undefined) this.slots = { ...patch.Slots };
    if (this.IsMounted) this.Refresh();
  }

  public get SelectedKeys(): readonly string[] {
    return Array.from(this.selectedKeys);
  }

  public get ExpandedKeys(): readonly string[] {
    return Array.from(this.expandedKeys);
  }

  public get Zoom(): number {
    return this.zoom;
  }

  public get ReducedMotion(): boolean {
    return this.reducedMotion;
  }

  public get IsMounted(): boolean {
    return this.rootElement !== null && !this.destroyed;
  }

  public get IsDestroyed(): boolean {
    return this.destroyed;
  }

  public get RootElement(): HTMLElement | null {
    return this.rootElement;
  }

  public get Container(): HTMLElement | null {
    return this.container;
  }

  public get ActiveDomListenerCount(): number {
    return this.domListeners.length;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Uniform Event API (`On` / `Off` with synchronous `Before*` cancellation)
  // ─────────────────────────────────────────────────────────────────────────

  /** Subscribes to a typed lifecycle or interaction event. */
  public On<K extends keyof TEventMap>(
    eventName: K,
    handler: (args: TEventMap[K]) => void,
  ): void {
    if (this.destroyed) return;
    let set = this.eventHandlers.get(eventName);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(eventName, set);
    }
    set.add(handler as DisplayEventHandler<MJEventArgs>);
    this.OnEventSubscriptionChanged(eventName);
  }

  /** Unsubscribes a previously registered handler. */
  public Off<K extends keyof TEventMap>(
    eventName: K,
    handler: (args: TEventMap[K]) => void,
  ): void {
    const set = this.eventHandlers.get(eventName);
    if (!set) return;
    set.delete(handler as DisplayEventHandler<MJEventArgs>);
    if (set.size === 0) {
      this.eventHandlers.delete(eventName);
    }
    this.OnEventSubscriptionChanged(eventName);
  }

  /** Returns true when at least one listener is registered for `eventName`. */
  protected HasEventListeners<K extends keyof TEventMap>(eventName: K): boolean {
    const set = this.eventHandlers.get(eventName);
    return Boolean(set && set.size > 0);
  }

  /** Optional subclass hook invoked whenever a listener is added or removed. */
  protected OnEventSubscriptionChanged(_eventName: keyof TEventMap): void {
    // Optional subclass hook
  }

  /** Synchronously emits a `Before*` cancelable event; returns `false` when canceled. */
  protected EmitBefore<K extends keyof TEventMap>(
    eventName: K,
    args: TEventMap[K] & MJCancellableEventArgs,
  ): boolean {
    const set = this.eventHandlers.get(eventName);
    if (set) {
      for (const handler of Array.from(set)) {
        handler(args);
      }
    }
    if (args.Cancel) {
      const reason = args.CancelReason?.trim() || 'Action canceled';
      this.Announce(reason, 'polite');
      return false;
    }
    return true;
  }

  /** Synchronously emits an `After*` notification event. */
  protected EmitAfter<K extends keyof TEventMap>(
    eventName: K,
    args: TEventMap[K] & MJEventArgs,
  ): void {
    const set = this.eventHandlers.get(eventName);
    if (set) {
      for (const handler of Array.from(set)) {
        handler(args);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Lifecycle & Imperative API
  // ─────────────────────────────────────────────────────────────────────────

  /** Mounts the controller into `container` and performs the initial render. */
  public Mount(container: HTMLElement): void {
    if (this.destroyed) return;
    if (this.rootElement) {
      this.detachDomListeners();
      this.rootElement.remove();
    }
    this.container = container;
    const doc = container.ownerDocument;
    this.reducedMotion = PrefersReducedMotion(doc.defaultView);
    this.observeReducedMotion(doc.defaultView);

    const rootRole = this.GetRootRole();
    const root = CreateHtmlElement(doc, 'div', {
      class: `mj-display-root mj-display-${this.Modality.toLowerCase()}`,
      'data-mj-display': this.Modality.toLowerCase(),
      'data-mj-ui-layer': 'L1',
      'data-mj-ui-name': `MJ${this.Modality}Controller`,
      'data-reduced-motion': String(this.reducedMotion),
      role: rootRole,
      'aria-busy': String(this.loading),
    });
    root.style.setProperty('--mj-display-active-zoom', String(this.zoom));
    this.rootElement = root;
    CONTROLLER_BY_ROOT.set(root, this as unknown as AnyDisplayController);
    RegisterDisplayExportProvider(root, this);
    this.syncRootAccessibleName();
    this.warnIfMissingAccessibleName();

    if (this.exportSlotRenderer) {
      this.attachExportSlot(doc, root);
    }

    if (this.slots.RenderToolbar) {
      const toolbar = CreateHtmlElement(doc, 'div', { 'data-mj-slot': 'toolbar', role: 'toolbar' });
      this.slots.RenderToolbar(toolbar);
      root.appendChild(toolbar);
    }

    if (this.slots.RenderHeader) {
      const header = CreateHtmlElement(doc, 'div', { 'data-mj-slot': 'header' });
      this.slots.RenderHeader(header);
      root.appendChild(header);
    }

    this.contentElement = CreateHtmlElement(doc, 'div', { class: 'mj-display-content', 'data-mj-content': 'true' });
    root.appendChild(this.contentElement);

    if (this.slots.RenderFooter) {
      const footer = CreateHtmlElement(doc, 'div', { 'data-mj-slot': 'footer' });
      this.slots.RenderFooter(footer);
      root.appendChild(footer);
    }

    container.appendChild(root);
    this.syncErrorBanner();
    this.Refresh();
  }

  /** Re-renders the widget inside its mounted container, restoring focus and roving tabindex. */
  public Refresh(): void {
    if (this.destroyed || !this.contentElement || !this.rootElement) return;
    const before = new BeforeRefreshEventArgs(this);
    if (!this.EmitBefore('BeforeRefresh', before as TEventMap['BeforeRefresh'])) return;

    const focusSnapshot = this.pendingFocusSnapshot ?? this.captureFocusSnapshot();
    this.pendingFocusSnapshot = null;

    const visibleRecords = this.GetFilteredRecords();
    const isEmpty = visibleRecords.length === 0 && !this.HasExternalData();
    const preserveDom = this.PreserveDomOnRefresh() && !isEmpty;
    if (!preserveDom) {
      this.CleanupBeforeRender();
      this.clearRenderListenersAndItems();
      this.contentElement.textContent = '';
    }
    this.rootElement.setAttribute('data-reduced-motion', String(this.reducedMotion));
    this.rootElement.style.setProperty('--mj-display-active-zoom', String(this.zoom));

    const doc = this.contentElement.ownerDocument;
    if (isEmpty) {
      this.OnDestroyInstance();
      this.renderEmptyState(doc, this.contentElement);
    } else {
      this.RenderContent(doc, this.contentElement, visibleRecords);
    }

    this.restoreFocus(focusSnapshot);
    this.EmitAfter('AfterRefresh', new AfterRefreshEventArgs(this, visibleRecords.length) as TEventMap['AfterRefresh']);
  }

  /** Resets zoom and scroll viewport back to defaults. */
  public ResetViewport(): void {
    if (this.destroyed) return;
    this.applyZoom(1);
    if (this.contentElement) {
      this.contentElement.scrollTop = 0;
      this.contentElement.scrollLeft = 0;
    }
  }

  /** Fits the display content within the active viewport. */
  public FitToView(): void {
    if (this.destroyed) return;
    this.applyZoom(1);
  }

  /** Zooms in by one deterministic step. */
  public ZoomIn(): void {
    if (this.destroyed) return;
    const next = Math.min(MAX_ZOOM_FACTOR, Number((this.zoom * ZOOM_STEP_FACTOR).toFixed(3)));
    this.applyZoom(next);
  }

  /** Zooms out by one deterministic step. */
  public ZoomOut(): void {
    if (this.destroyed) return;
    const next = Math.max(MIN_ZOOM_FACTOR, Number((this.zoom / ZOOM_STEP_FACTOR).toFixed(3)));
    this.applyZoom(next);
  }

  /** Selects items matching `keys`; cancelable via `BeforeSelectionChange`. */
  public SelectItems(keys: readonly string[]): boolean {
    if (this.destroyed) return false;
    const previous = Array.from(this.selectedKeys);
    const deduped = Array.from(new Set(keys.filter((k) => k.trim().length > 0)));
    if (previous.length === deduped.length && previous.every((k, i) => k === deduped[i])) {
      return true;
    }
    const before = new BeforeSelectionChangeEventArgs(this, previous, deduped);
    if (!this.EmitBefore('BeforeSelectionChange', before as TEventMap['BeforeSelectionChange'])) {
      return false;
    }
    this.selectedKeys = new Set(deduped);
    this.updateSelectionAttributes();
    this.EmitAfter('AfterSelectionChange', new AfterSelectionChangeEventArgs(this, deduped) as TEventMap['AfterSelectionChange']);
    this.Announce(deduped.length === 0 ? 'Selection cleared.' : `${deduped.length} item(s) selected.`);
    return true;
  }

  /** Clears the current selection; cancelable via `BeforeSelectionChange`. */
  public ClearSelection(): boolean {
    return this.SelectItems([]);
  }

  /** Scrolls the mounted DOM element matching `key` into view and focuses it when present. */
  public ScrollToItem(key: string): boolean {
    if (this.destroyed) return false;
    const el = this.findItemElement(key);
    if (!el) return false;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth', block: 'nearest' });
    }
    el.focus();
    return true;
  }

  /** Expands all collapsible sections/nodes/rows supported by the modality. */
  public ExpandAll(): void {
    if (this.destroyed) return;
    this.expandedKeys = new Set(this.GetFilteredRecords().map((r, i) => ResolveRecordKey(r, this.keyField, i)));
    if (this.IsMounted) this.Refresh();
    this.Announce('Expanded all items.');
  }

  /** Collapses all collapsible sections/nodes/rows supported by the modality. */
  public CollapseAll(): void {
    if (this.destroyed) return;
    this.expandedKeys.clear();
    if (this.IsMounted) this.Refresh();
    this.Announce('Collapsed all items.');
  }

  /** Applies a client-side predicate filter; pass `null` to clear. Cancelable via `BeforeFilterChange`. */
  public Filter(predicate: ((record: DisplayRecord, index: number) => boolean) | null): void {
    if (this.destroyed) return;
    const before = new BeforeFilterChangeEventArgs(this, predicate !== null);
    if (!this.EmitBefore('BeforeFilterChange', before as TEventMap['BeforeFilterChange'])) {
      return;
    }
    this.filterPredicate = predicate;
    if (this.IsMounted) this.Refresh();
    const count = this.GetFilteredRecords().length;
    this.EmitAfter('AfterFilterChange', new AfterFilterChangeEventArgs(this, predicate !== null, count) as TEventMap['AfterFilterChange']);
    this.Announce(predicate ? `Filtered to ${count} item(s).` : `Filter cleared. Showing ${count} item(s).`);
  }

  /** Default display title used for downloaded export filenames. */
  public get ExportTitle(): string {
    return this.exportTitle ?? this.schema?.DisplayName?.trim() ?? this.ariaLabel;
  }

  /** Whether this modality renders a chart visual supporting PNG download. */
  public get SupportsImageExport(): boolean {
    return false;
  }

  /** Filters an arbitrary record list through the active client-side filter predicate (if any). */
  protected FilterRecords(records: readonly DisplayRecord[]): DisplayRecord[] {
    if (!this.filterPredicate) return [...records];
    const pred = this.filterPredicate;
    return records.filter((rec, i) => pred(rec, i));
  }

  /**
   * Returns ordered visible columns and currently visible filtered/sorted records
   * (with FLS-denied fields stripped) for CSV and Excel exports.
   */
  public GetExportSnapshot(): TabularExportSnapshot {
    return this.GetExportSnapshotForRecords(this.records);
  }

  /**
   * Projects an arbitrary set of records (for example full server-fetched rows in paged viewers)
   * through this widget's active filter, visibility, sort, and aggregation rules.
   */
  public GetExportSnapshotForRecords(records: readonly DisplayRecord[]): TabularExportSnapshot {
    const visibleFields = this.GetVisibleFields();
    return {
      Columns: SchemaFieldsToExportColumns(visibleFields),
      Rows: this.FilterRecords(records).map((r) => this.StripDeniedFields(r)),
    };
  }

  /** Emits the cancelable `BeforeExport` lifecycle event for any format (`csv`, `xlsx`, `png`, etc.). */
  public EmitBeforeExport(format: DisplayExportFormat): boolean {
    if (this.destroyed) return false;
    const before = new BeforeExportEventArgs(this, format);
    return this.EmitBefore('BeforeExport', before as TEventMap['BeforeExport']);
  }

  /** Emits the `AfterExport` notification event after a download or serialized export completes. */
  public EmitAfterExport(format: DisplayExportFormat, outputLength: number): void {
    if (this.destroyed) return;
    this.EmitAfter('AfterExport', new AfterExportEventArgs(this, format, outputLength) as TEventMap['AfterExport']);
  }

  /**
   * Mounts or removes an external user-facing export control slot at the top of `.mj-display-root`
   * without disturbing `.mj-react-l1-host > .mj-display-root` DOM structure.
   */
  public MountExportSlot(renderer: ((container: HTMLElement) => void) | null): void {
    this.exportSlotRenderer = renderer;
    if (!this.rootElement || this.destroyed) return;
    if (!renderer) {
      if (this.exportSlotElement) {
        this.exportSlotElement.remove();
        this.exportSlotElement = null;
      }
      return;
    }
    this.attachExportSlot(this.rootElement.ownerDocument, this.rootElement);
  }

  private attachExportSlot(doc: Document, root: HTMLElement): void {
    if (!this.exportSlotElement || !root.contains(this.exportSlotElement)) {
      const slot = CreateHtmlElement(doc, 'div', {
        class: 'mj-display-export-slot',
        'data-mj-export-slot': 'true',
      });
      if (root.firstChild) {
        root.insertBefore(slot, root.firstChild);
      } else {
        root.appendChild(slot);
      }
      this.exportSlotElement = slot;
    }
    this.exportSlotRenderer?.(this.exportSlotElement);
  }

  /** Exports visible, FLS-filtered data in the requested format; cancelable via `BeforeExport`. */
  public Export(format: DisplayExportFormat): string {
    if (this.destroyed) return '';
    const before = new BeforeExportEventArgs(this, format);
    if (!this.EmitBefore('BeforeExport', before as TEventMap['BeforeExport'])) {
      return '';
    }
    const output = this.SerializeExport(format, this.GetFilteredRecords());
    this.EmitAfter('AfterExport', new AfterExportEventArgs(this, format, output.length) as TEventMap['AfterExport']);
    return output;
  }

  /** Exports the widget's current snapshot as a typed `.xlsx` workbook buffer; cancelable via `BeforeExport`. */
  public ExportXlsx(): Uint8Array {
    if (this.destroyed) return new Uint8Array(0);
    if (!this.EmitBeforeExport('xlsx')) {
      return new Uint8Array(0);
    }
    const snapshot = this.GetExportSnapshot();
    const bytes = ExportTabularToXlsx(snapshot.Rows, snapshot.Columns, { SheetName: this.ExportTitle });
    this.EmitAfterExport('xlsx', bytes.byteLength);
    return bytes;
  }

  /** Captures the widget's primary chart `<svg>` or `<canvas>` as a PNG `Blob`; returns `null` when in table view. */
  public async ExportImageBlob(): Promise<Blob | null> {
    if (this.destroyed || !this.rootElement || this.isTableViewActive) return null;
    return CoerceImageResultToPngBlob(this.rootElement, this.rootElement.ownerDocument);
  }

  /** Returns a JSON-serializable snapshot of controller state. */
  public GetState(): TState {
    return {
      selectedKeys: Array.from(this.selectedKeys),
      expandedKeys: Array.from(this.expandedKeys),
      zoom: this.zoom,
      config: { ...this.config },
    } as TState;
  }

  /** Applies a persisted state snapshot; cancelable via `BeforeStateApply`. */
  public ApplyState(state: Partial<TState>): boolean {
    if (this.destroyed) return false;
    const before = new BeforeStateApplyEventArgs<TState>(this, state);
    if (!this.EmitBefore('BeforeStateApply', before as TEventMap['BeforeStateApply'])) {
      return false;
    }
    if (state.selectedKeys) this.selectedKeys = new Set(state.selectedKeys);
    if (state.expandedKeys) this.expandedKeys = new Set(state.expandedKeys);
    if (typeof state.zoom === 'number' && Number.isFinite(state.zoom)) {
      this.zoom = Math.max(MIN_ZOOM_FACTOR, Math.min(MAX_ZOOM_FACTOR, state.zoom));
    }
    if (state.config) {
      this.config = { ...this.config, ...state.config };
      this.OnConfigChange();
    }
    this.OnStateApply(state);
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterStateApply', new AfterStateApplyEventArgs<TState>(this, this.GetState()) as TEventMap['AfterStateApply']);
    return true;
  }

  /** Deterministically detaches all DOM listeners, clears handlers, and removes mounted markup. */
  public Destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.OnDestroyInstance();
    this.CleanupBeforeRender();
    this.detachDomListeners();
    if (this.mediaQueryList && this.mediaQueryListener) {
      this.mediaQueryList.removeEventListener('change', this.mediaQueryListener);
      this.mediaQueryList = null;
      this.mediaQueryListener = null;
    }
    this.eventHandlers.clear();
    this.itemElements.clear();
    if (this.rootElement) {
      CONTROLLER_BY_ROOT.delete(this.rootElement);
      UnregisterDisplayExportProvider(this.rootElement);
      this.rootElement.remove();
      this.rootElement = null;
    }
    this.exportSlotElement = null;
    this.exportSlotRenderer = null;
    this.CloseActiveOverlays();
    this.errorBannerElement = null;
    this.contentElement = null;
    this.container = null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Protected extension points for concrete controllers
  // ─────────────────────────────────────────────────────────────────────────

  protected abstract RenderContent(
    doc: Document,
    content: HTMLElement,
    records: readonly DisplayRecord[],
  ): void;

  /** Override when a controller can render from explicit external collections without `Records`. */
  protected HasExternalData(): boolean {
    return false;
  }

  /**
   * Extension hook invoked when `Config` is replaced or updated via `ApplyState`.
   * Subclasses should resynchronize any private mirror fields from `this.config`.
   */
  protected OnConfigChange(): void {
    // Optional subclass hook
  }

  /**
   * Extension hook invoked by `ApplyState` AFTER `BeforeStateApply` veto check succeeds
   * and BEFORE `Refresh()`. Subclasses must assign private state here instead of overriding
   * `ApplyState` before calling `super.ApplyState`.
   */
  protected OnStateApply(_state: Partial<TState>): void {
    // Optional subclass hook
  }

  /**
   * Override to return `true` for stateful third-party canvas controllers (AG Grid, Leaflet, D3)
   * that update in place rather than clearing `contentElement` on every `Refresh()`.
   */
  protected PreserveDomOnRefresh(): boolean {
    return false;
  }

  /** Optional teardown hook invoked on `Destroy()` or when transitioning to empty state. */
  protected OnDestroyInstance(): void {
    // Optional subclass hook
  }

  /** Optional cleanup hook invoked before every re-render and on `Destroy()`. */
  protected CleanupBeforeRender(): void {
    // Optional subclass hook
  }

  /** Requests that the next `Refresh()` restore focus to the specified item key (and optional sub-control). */
  protected RequestFocusKey(
    itemKey: string,
    subControlAttr: string | null = null,
    subControlValue: string | null = null,
  ): void {
    this.pendingFocusSnapshot = {
      ItemKey: itemKey,
      ItemIndex: this.orderedItemKeys.findIndex((k) => IdsEqual(k, itemKey)),
      SubControlAttr: subControlAttr,
      SubControlValue: subControlValue,
      SecondaryAttr: null,
      SecondaryValue: null,
    };
  }

  /** Returns `true` when `fieldName` is denied by Field-Level Security (case-insensitive). */
  protected IsFieldDenied(fieldName: string | null | undefined): boolean {
    if (!fieldName) return false;
    return this.deniedFields.has(fieldName.trim().toLowerCase());
  }

  /** Reads a field value from `record`, returning `undefined` when the field is FLS-denied. */
  protected GetAllowedFieldValue(
    record: DisplayRecord,
    fieldName: string | null | undefined,
  ): DisplayFieldValue {
    if (!fieldName || this.IsFieldDenied(fieldName)) return undefined;
    return record[fieldName];
  }

  /** Reads a field value as plain display text, returning `fallback` when missing or FLS-denied. */
  protected GetAllowedFieldText(
    record: DisplayRecord,
    fieldName: string | null | undefined,
    fallback: string = '',
  ): string {
    const value = this.GetAllowedFieldValue(record, fieldName);
    if (value === null || value === undefined) return fallback;
    const text = FormatPlainValue(value);
    return text.length > 0 ? text : fallback;
  }

  /** Returns a shallow copy of `record` with all FLS-denied keys removed. */
  protected StripDeniedFields(record: DisplayRecord): DisplayRecord {
    if (this.deniedFields.size === 0) return { ...record };
    const clean: DisplayRecord = {};
    for (const [key, value] of Object.entries(record)) {
      if (!this.deniedFields.has(key.toLowerCase())) {
        clean[key] = value;
      }
    }
    return clean;
  }

  /** Returns filtered records after applying the active client-side filter predicate. */
  protected GetFilteredRecords(): DisplayRecord[] {
    if (!this.filterPredicate) return [...this.records];
    return this.records.filter((r, i) => this.filterPredicate!(r, i));
  }

  /** Returns visible schema fields excluding denied fields. */
  protected GetVisibleFields(): IDataFieldSchema[] {
    if (this.schema && this.schema.Fields.length > 0) {
      return this.schema.Fields.filter((f) => !this.deniedFields.has(f.Name.toLowerCase()));
    }
    const keys = new Set<string>();
    for (const rec of this.records) {
      for (const k of Object.keys(rec)) {
        if (!this.deniedFields.has(k.toLowerCase())) keys.add(k);
      }
    }
    return Array.from(keys).map((name) => ({
      Name: name,
      DisplayName: name,
      DataType: 'string',
    }));
  }

  /** Returns the lowercase set of denied field names for L0 engines. */
  protected GetDeniedFieldSet(): ReadonlySet<string> {
    return this.deniedFields;
  }

  /** Tracks a DOM listener so `Refresh()` and `Destroy()` clean it up deterministically. */
  protected Listen<T extends EventTarget>(
    target: T,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, listener, options);
    this.domListeners.push({ Target: target, Type: type, Listener: listener, Options: options });
  }

  /** Registers a focusable item element for `ScrollToItem` and selection aria syncing. */
  protected RegisterItemElement(key: string, el: HTMLElement): void {
    const norm = NormalizeIdKey(key);
    if (!this.itemElements.has(norm)) {
      this.orderedItemKeys.push(key);
    }
    this.itemElements.set(norm, el);
    el.setAttribute('data-mj-item-key', key);
  }

  /**
   * Returns the landmark/semantic role for the widget root element.
   * Per WCAG/N6, widget roots default to `region` (or `figure` for charts/clusters) and NEVER `application`.
   */
  protected GetRootRole(): 'region' | 'group' | 'figure' {
    return 'region';
  }

  /** Tracks an open dialog/popover cleanup callback so Destroy closes it cleanly (K3). Returns an untrack disposer. */
  protected TrackOverlayCleanup(closeFn: () => void): () => void {
    this.activeOverlayCloseFns.push(closeFn);
    return () => {
      const idx = this.activeOverlayCloseFns.indexOf(closeFn);
      if (idx >= 0) this.activeOverlayCloseFns.splice(idx, 1);
    };
  }

  /** Restores focus to a re-rendered keyed item (or host container fallback, never body) after dialog Save/Close (C1/F3). */
  protected FocusItemOrContainer(itemKey?: string | null): void {
    if (itemKey) {
      const el = this.itemElements.get(NormalizeIdKey(itemKey));
      if (el && el.isConnected) {
        FocusElementWithClearance(el);
        return;
      }
    }
    const first = this.orderedItemKeys[0] ? this.itemElements.get(NormalizeIdKey(this.orderedItemKeys[0])) : null;
    if (first && first.isConnected) {
      FocusElementWithClearance(first);
      return;
    }
    if (this.rootElement && this.rootElement.isConnected) {
      this.rootElement.setAttribute('tabindex', '-1');
      FocusElementWithClearance(this.rootElement);
    }
  }

  /** Closes any open controller-owned dialogs or popovers. */
  protected CloseActiveOverlays(): void {
    while (this.activeOverlayCloseFns.length > 0) {
      const fn = this.activeOverlayCloseFns.pop();
      fn?.();
    }
  }

  /**
   * Renders shared accessible summary (`aria-describedby`, T1) and visible "View as table"
   * toggle (T2-T3, hidden when `HideTableToggle` is true per D1) for visual widgets.
   */
  protected RenderVisualA11yHost(
    doc: Document,
    content: HTMLElement,
    options: VisualA11yHostOptions,
  ): void {
    const summaryId = NextA11yId(`${this.Modality.toLowerCase()}-summary`);
    const summaryText = this.summary ?? options.SummaryText;
    const hideSummaryVisually = Boolean(options.HideSummaryVisually);

    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-bar-actions' });
    if (options.ExtraActions) {
      for (const actionEl of options.ExtraActions) {
        actions.appendChild(actionEl);
      }
    }

    if (!this.hideTableToggle) {
      const toggleBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: 'mj-a11y-table-toggle',
          'aria-pressed': String(this.isTableViewActive),
          'data-mj-table-toggle': 'true',
        },
        this.isTableViewActive ? 'View as visual' : 'View as table',
      );
      this.Listen(toggleBtn, 'click', () => {
        this.ToggleTableView();
      });
      actions.appendChild(toggleBtn);
    }

    const hasVisibleActions = actions.childNodes.length > 0;
    const barClass = hideSummaryVisually
      ? hasVisibleActions
        ? 'mj-a11y-visual-bar mj-a11y-visual-bar--compact'
        : 'mj-a11y-visual-bar mj-a11y-sr-only'
      : 'mj-a11y-visual-bar';
    const bar = CreateHtmlElement(doc, 'div', {
      class: barClass,
      'data-mj-a11y-bar': 'true',
    });
    const summaryEl = CreateHtmlElement(
      doc,
      'p',
      {
        id: summaryId,
        class: hideSummaryVisually ? 'mj-a11y-summary-text mj-a11y-sr-only' : 'mj-a11y-summary-text',
        'data-mj-summary': 'true',
      },
      summaryText,
    );
    bar.appendChild(summaryEl);

    if (this.rootElement) {
      this.rootElement.setAttribute('aria-describedby', summaryId);
    }

    if (hasVisibleActions) {
      bar.appendChild(actions);
    }
    content.appendChild(bar);

    if (this.isTableViewActive && !this.hideTableToggle) {
      content.appendChild(
        BuildVisibleDataTable(doc, options.TableCaption, options.Headers, options.Rows),
      );
      return;
    }

    const visualHost = CreateHtmlElement(doc, 'div', {
      class: 'mj-display-visual-host',
      'data-mj-visual-host': 'true',
    });
    visualHost.style.display = 'flex';
    visualHost.style.flexDirection = 'column';
    visualHost.style.flex = '1 1 auto';
    visualHost.style.minHeight = '0';
    visualHost.style.width = '100%';
    options.RenderVisual(visualHost);
    content.appendChild(visualHost);

    // Always expose semantic SR table fallback when visual is displayed (unless subclass already appended one)
    if (!visualHost.querySelector('[data-mj-sr-fallback="true"]')) {
      content.appendChild(
        BuildAccessibleDataTable(doc, options.TableCaption, options.Headers, options.Rows),
      );
    }
  }

  /** Returns true when `key` is currently selected (case-insensitive for UUIDs). */
  protected IsKeySelected(key: string): boolean {
    for (const sel of this.selectedKeys) {
      if (IdsEqual(sel, key)) return true;
    }
    return false;
  }

  /** Returns true when `key` is currently expanded (case-insensitive for UUIDs). */
  protected IsKeyExpanded(key: string): boolean {
    for (const exp of this.expandedKeys) {
      if (IdsEqual(exp, key)) return true;
    }
    return false;
  }

  /** Announces a dynamic status change to screen readers via the shared singleton live-region announcer (A1). */
  protected Announce(message: string, politeness: LivePoliteness = 'polite'): void {
    AnnounceViaSharedRegion(message, politeness, this.container?.ownerDocument, this);
  }

  /** Default RFC-4180 CSV / formula-safe JSON / TSV / SVG serializer respecting active sort, filter, and visible fields. */
  protected SerializeExport(format: DisplayExportFormat, _records: readonly DisplayRecord[]): string {
    if (format === 'svg') {
      const svg = this.rootElement?.querySelector('svg');
      if (svg) return svg.outerHTML;
      const safeTitle = EscapeXmlText(this.ariaLabel);
      return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${safeTitle}"><title>${safeTitle}</title></svg>`;
    }
    const snapshot = this.GetExportSnapshot();
    const fields = snapshot.Columns.map((c) => c.Name);
    if (format === 'json') {
      const sanitized = snapshot.Rows.map((rec) => {
        const obj: Record<string, unknown> = {};
        for (const f of fields) obj[f] = rec[f];
        return obj;
      });
      return `${JSON.stringify(sanitized, null, 2)}\n`;
    }
    if (format === 'tsv') {
      return GridFormattingEngine.FormatRangeAsTsv(snapshot.Rows, fields, true);
    }
    const header = fields.map((f) => EscapeCsvCell(f)).join(',');
    const lines = snapshot.Rows.map((rec) => fields.map((f) => EscapeCsvCell(rec[f])).join(','));
    return [header, ...lines].join('\n');
  }

  /** Finds a record by key (UUID case-insensitive). */
  protected FindRecordByKey(key: string): DisplayRecord | null {
    const list = this.records;
    for (let i = 0; i < list.length; i++) {
      const rec = list[i]!;
      if (IdsEqual(ResolveRecordKey(rec, this.keyField, i), key)) return rec;
    }
    return null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  private applyZoom(nextZoom: number): void {
    if (nextZoom === this.zoom) return;
    const before = new BeforeViewportChangeEventArgs(this, this.zoom, nextZoom);
    if (!this.EmitBefore('BeforeViewportChange', before as TEventMap['BeforeViewportChange'])) return;
    this.zoom = nextZoom;
    if (this.rootElement) {
      this.rootElement.style.setProperty('--mj-display-active-zoom', String(this.zoom));
    }
    this.EmitAfter('AfterViewportChange', new AfterViewportChangeEventArgs(this, this.zoom) as TEventMap['AfterViewportChange']);
    this.Announce(`Zoom set to ${Math.round(this.zoom * 100)}%.`);
  }

  private renderEmptyState(doc: Document, content: HTMLElement): void {
    const empty = CreateHtmlElement(doc, 'div', { 'data-mj-empty': 'true' });
    if (this.slots.RenderEmpty) {
      this.slots.RenderEmpty(empty, this.emptyMessage);
    } else {
      empty.textContent = this.emptyMessage;
    }
    content.appendChild(empty);
  }

  private findItemElement(key: string): HTMLElement | null {
    const norm = NormalizeIdKey(key);
    return this.itemElements.get(norm) ?? null;
  }

  private updateSelectionAttributes(): void {
    for (const [normKey, el] of this.itemElements.entries()) {
      const isSelected = Array.from(this.selectedKeys).some((k) => NormalizeIdKey(k) === normKey);
      el.setAttribute('aria-selected', String(isSelected));
      el.setAttribute('data-selected', String(isSelected));
    }
  }

  private clearRenderListenersAndItems(): void {
    this.detachDomListeners();
    this.itemElements.clear();
    this.orderedItemKeys = [];
  }

  private detachDomListeners(): void {
    while (this.domListeners.length > 0) {
      const entry = this.domListeners.pop()!;
      entry.Target.removeEventListener(entry.Type, entry.Listener, entry.Options);
    }
  }

  private captureFocusSnapshot(): FocusSnapshot | null {
    if (!this.contentElement) return null;
    const active = this.contentElement.ownerDocument.activeElement;
    if (!active || typeof active.getAttribute !== 'function') {
      return null;
    }
    if (!this.contentElement.contains(active)) return null;

    const itemAncestor = this.findClosestItemAncestor(active);
    const itemKey = itemAncestor?.getAttribute('data-mj-item-key') ?? null;
    const itemIndex = itemKey
      ? this.orderedItemKeys.findIndex((k) => IdsEqual(k, itemKey))
      : -1;
    if (active === itemAncestor && itemKey) {
      return { ItemKey: itemKey, ItemIndex: itemIndex, SubControlAttr: null, SubControlValue: null, SecondaryAttr: null, SecondaryValue: null };
    }

    for (const attr of FOCUS_SUBCONTROL_ATTRS) {
      const val = active.getAttribute(attr);
      if (val !== null) {
        return { ItemKey: itemKey, ItemIndex: itemIndex, SubControlAttr: attr, SubControlValue: val, SecondaryAttr: null, SecondaryValue: null };
      }
    }

    const colKey = active.getAttribute('data-col-key');
    if (colKey !== null) {
      return {
        ItemKey: itemKey,
        ItemIndex: itemIndex,
        SubControlAttr: 'data-col-key',
        SubControlValue: colKey,
        SecondaryAttr: 'data-metric-idx',
        SecondaryValue: active.getAttribute('data-metric-idx'),
      };
    }

    const cat = active.getAttribute('data-category');
    if (cat !== null) {
      return {
        ItemKey: itemKey,
        ItemIndex: itemIndex,
        SubControlAttr: 'data-category',
        SubControlValue: cat,
        SecondaryAttr: 'data-series',
        SecondaryValue: active.getAttribute('data-series'),
      };
    }

    return itemKey ? { ItemKey: itemKey, ItemIndex: itemIndex, SubControlAttr: null, SubControlValue: null, SecondaryAttr: null, SecondaryValue: null } : null;
  }

  private findClosestItemAncestor(el: Element): Element | null {
    let cursor: Element | null = el;
    while (cursor && cursor !== this.contentElement) {
      if (cursor.hasAttribute('data-mj-item-key')) return cursor;
      cursor = cursor.parentElement;
    }
    return null;
  }

  private restoreFocus(snapshot: FocusSnapshot | null): void {
    if (!snapshot || !this.contentElement) return;
    const itemEl = snapshot.ItemKey ? this.findItemElement(snapshot.ItemKey) : null;
    let targetEl: HTMLElement | null = null;

    if (snapshot.SubControlAttr && snapshot.SubControlValue !== null) {
      const scope: Element = itemEl ?? this.contentElement;
      targetEl = this.findMatchingSubControl(scope, snapshot);
      if (!targetEl && scope !== this.contentElement) {
        targetEl = this.findMatchingSubControl(this.contentElement, snapshot);
      }
    }

    if (!targetEl) {
      targetEl = itemEl;
    }
    // F3: If the previously focused item was removed, move focus to next -> previous -> container (never body).
    let resolvedItemEl = itemEl;
    if (!targetEl && snapshot.ItemKey) {
      if (this.orderedItemKeys.length > 0) {
        const fallbackIdx = snapshot.ItemIndex >= 0
          ? Math.min(snapshot.ItemIndex, this.orderedItemKeys.length - 1)
          : 0;
        const fallbackKey = this.orderedItemKeys[fallbackIdx];
        if (fallbackKey !== undefined) {
          resolvedItemEl = this.findItemElement(fallbackKey);
          targetEl = resolvedItemEl;
        }
      }
      if (!targetEl && this.rootElement) {
        if (!this.rootElement.hasAttribute('tabindex')) {
          this.rootElement.setAttribute('tabindex', '-1');
        }
        targetEl = this.rootElement;
      }
    }
    if (!targetEl) return;

    if (resolvedItemEl) {
      for (const candidate of this.itemElements.values()) {
        if (candidate.getAttribute('tabindex') === '0') {
          candidate.setAttribute('tabindex', '-1');
        }
      }
      resolvedItemEl.setAttribute('tabindex', targetEl === resolvedItemEl ? '0' : '-1');
    }

    if (targetEl !== resolvedItemEl && targetEl !== this.rootElement) {
      const group = targetEl.getAttribute('data-mj-roving-group');
      if (group) {
        const siblings = this.contentElement.querySelectorAll(`[data-mj-roving-group="${this.escapeSelectorValue(group)}"]`);
        siblings.forEach((sib) => sib.setAttribute('tabindex', '-1'));
      }
      targetEl.setAttribute('tabindex', '0');
    }

    FocusElementWithClearance(targetEl);
  }

  private findMatchingSubControl(scope: Element, snapshot: FocusSnapshot): HTMLElement | null {
    if (!snapshot.SubControlAttr || snapshot.SubControlValue === null) return null;
    let selector = `[${snapshot.SubControlAttr}="${this.escapeSelectorValue(snapshot.SubControlValue)}"]`;
    if (snapshot.SecondaryAttr && snapshot.SecondaryValue !== null) {
      selector += `[${snapshot.SecondaryAttr}="${this.escapeSelectorValue(snapshot.SecondaryValue)}"]`;
    }
    return scope.querySelector(selector) as HTMLElement | null;
  }

  private escapeSelectorValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  private syncRootAccessibleName(): void {
    if (!this.rootElement) return;
    if (this.ariaLabelledBy) {
      this.rootElement.setAttribute('aria-labelledby', this.ariaLabelledBy);
      this.rootElement.removeAttribute('aria-label');
    } else {
      this.rootElement.removeAttribute('aria-labelledby');
      this.rootElement.setAttribute('aria-label', this.ariaLabel);
    }
  }

  private warnIfMissingAccessibleName(): void {
    if (this.hasExplicitAriaName || this.warnedMissingAriaName) return;
    const isProd = typeof process !== 'undefined' && process.env?.['NODE_ENV'] === 'production';
    if (isProd) return;
    this.warnedMissingAriaName = true;
    console.warn(
      `[MJ Display A11y] ${this.Modality} controller mounted without explicit AriaLabel or AriaLabelledBy. Provide one for WCAG 4.1.2 compliance.`,
    );
  }

  private syncErrorBanner(): void {
    if (!this.rootElement) return;
    const doc = this.rootElement.ownerDocument;
    if (!this.errorMessage) {
      this.errorBannerElement?.remove();
      this.errorBannerElement = null;
      return;
    }
    if (!this.errorBannerElement) {
      this.errorBannerElement = CreateHtmlElement(doc, 'div', {
        class: 'mj-display-error-banner',
        'data-mj-error-banner': 'true',
      });
      this.rootElement.insertBefore(this.errorBannerElement, this.contentElement);
    }
    this.errorBannerElement.textContent = this.errorMessage;
  }

  private observeReducedMotion(win: Window | null): void {
    if (!win || typeof win.matchMedia !== 'function') return;
    if (this.mediaQueryList && this.mediaQueryListener) {
      this.mediaQueryList.removeEventListener('change', this.mediaQueryListener);
    }
    const mq = win.matchMedia('(prefers-reduced-motion: reduce)');
    const listener = (e: MediaQueryListEvent): void => {
      this.reducedMotion = e.matches;
      if (this.rootElement) {
        this.rootElement.setAttribute('data-reduced-motion', String(this.reducedMotion));
      }
    };
    mq.addEventListener('change', listener);
    this.mediaQueryList = mq;
    this.mediaQueryListener = listener;
  }
}
