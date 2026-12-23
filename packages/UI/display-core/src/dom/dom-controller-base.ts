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
  AnnounceToLiveRegion,
  CreateHtmlElement,
  CreateLiveRegion,
  EscapeCsvCell,
  FormatPlainValue,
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
  KeyboardNavigation?: boolean;
  EmptyMessage?: string;
  Slots?: Partial<DisplaySlotHooks>;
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
  SubControlAttr: string | null;
  SubControlValue: string | null;
  SecondaryAttr: string | null;
  SecondaryValue: string | null;
}

const FOCUS_SUBCONTROL_ATTRS: readonly string[] = [
  'data-mj-gantt-toggle',
  'data-mj-expand-btn',
  'data-mj-column-toggle',
  'data-mj-cell-key',
  'data-mj-sort-header',
  'data-date',
  'data-series-toggle',
  'data-category-toggle',
  'data-pin-key',
  'data-point-id',
  'data-tag',
];

/** Optional minimum zoom floor. */
const MIN_ZOOM_FACTOR = 0.25; // Readability floor preventing invisible zoomed-out canvases
/** Optional maximum zoom ceiling. */
const MAX_ZOOM_FACTOR = 4.0; // Usability ceiling keeping coordinates and scrollbars finite
/** Default zoom increment/decrement step. */
const ZOOM_STEP_FACTOR = 1.25; // Standard 25% multiplicative zoom step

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
  protected liveRegion: HTMLElement | null = null;
  protected destroyed: boolean = false;
  protected reducedMotion: boolean = false;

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
    this.ariaLabel = options.AriaLabel ?? 'Data display';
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
    if (this.rootElement) {
      this.rootElement.setAttribute('aria-label', value);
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
      if (this.rootElement) this.rootElement.setAttribute('aria-label', patch.AriaLabel);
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
    return !args.Cancel;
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

    const root = CreateHtmlElement(doc, 'div', {
      class: `mj-display-root mj-display-${this.Modality.toLowerCase()}`,
      'data-mj-display': this.Modality.toLowerCase(),
      'data-mj-ui-layer': 'L1',
      'data-mj-ui-name': `MJ${this.Modality}Controller`,
      'data-reduced-motion': String(this.reducedMotion),
      'aria-label': this.ariaLabel,
    });
    root.style.setProperty('--mj-display-active-zoom', String(this.zoom));

    this.liveRegion = CreateLiveRegion(doc, 'polite');
    root.appendChild(this.liveRegion);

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
    this.rootElement = root;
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
      this.rootElement.remove();
      this.rootElement = null;
    }
    this.contentElement = null;
    this.liveRegion = null;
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
    this.itemElements.set(NormalizeIdKey(key), el);
    el.setAttribute('data-mj-item-key', key);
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

  /** Announces a dynamic status change to screen readers via the live region. */
  protected Announce(message: string): void {
    AnnounceToLiveRegion(this.liveRegion, message);
  }

  /** Default RFC-4180 CSV / formula-safe JSON / TSV / SVG serializer respecting denied fields. */
  protected SerializeExport(format: DisplayExportFormat, records: readonly DisplayRecord[]): string {
    const fields = this.GetVisibleFields().map((f) => f.Name);
    if (format === 'json') {
      const sanitized = records.map((rec) => {
        const obj: Record<string, unknown> = {};
        for (const f of fields) obj[f] = rec[f];
        return obj;
      });
      return `${JSON.stringify(sanitized, null, 2)}\n`;
    }
    if (format === 'tsv') {
      return GridFormattingEngine.FormatRangeAsTsv(records, fields, true);
    }
    if (format === 'svg') {
      const svg = this.rootElement?.querySelector('svg');
      if (svg) return svg.outerHTML;
      return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${this.ariaLabel.replace(/"/g, '&quot;')}"><title>${this.ariaLabel}</title></svg>`;
    }
    const header = fields.map(EscapeCsvCell).join(',');
    const lines = records.map((rec) => fields.map((f) => EscapeCsvCell(FormatPlainValue(rec[f]))).join(','));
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
    const empty = CreateHtmlElement(doc, 'div', { 'data-mj-empty': 'true', role: 'status' });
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
    if (active === itemAncestor && itemKey) {
      return { ItemKey: itemKey, SubControlAttr: null, SubControlValue: null, SecondaryAttr: null, SecondaryValue: null };
    }

    for (const attr of FOCUS_SUBCONTROL_ATTRS) {
      const val = active.getAttribute(attr);
      if (val !== null) {
        return { ItemKey: itemKey, SubControlAttr: attr, SubControlValue: val, SecondaryAttr: null, SecondaryValue: null };
      }
    }

    const colKey = active.getAttribute('data-col-key');
    if (colKey !== null) {
      return {
        ItemKey: itemKey,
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
        SubControlAttr: 'data-category',
        SubControlValue: cat,
        SecondaryAttr: 'data-series',
        SecondaryValue: active.getAttribute('data-series'),
      };
    }

    return itemKey ? { ItemKey: itemKey, SubControlAttr: null, SubControlValue: null, SecondaryAttr: null, SecondaryValue: null } : null;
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
    if (!targetEl) return;

    if (itemEl) {
      for (const candidate of this.itemElements.values()) {
        if (candidate.getAttribute('tabindex') === '0') {
          candidate.setAttribute('tabindex', '-1');
        }
      }
      itemEl.setAttribute('tabindex', targetEl === itemEl ? '0' : '-1');
    }

    if (targetEl !== itemEl) {
      const group = targetEl.getAttribute('data-mj-roving-group');
      if (group) {
        const siblings = this.contentElement.querySelectorAll(`[data-mj-roving-group="${this.escapeSelectorValue(group)}"]`);
        siblings.forEach((sib) => sib.setAttribute('tabindex', '-1'));
      }
      targetEl.setAttribute('tabindex', '0');
    }

    if (typeof targetEl.focus === 'function') {
      targetEl.focus();
    }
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
