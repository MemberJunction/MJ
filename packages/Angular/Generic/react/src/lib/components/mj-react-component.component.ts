import { ComponentExecutionApproval, ResolveComponentExecutionMode } from '../sandbox/component-execution-policy';
/**
 * @fileoverview Angular component that hosts React components with proper memory management.
 * Provides a bridge between Angular and React ecosystems in MemberJunction applications.
 * @module @memberjunction/ng-react
 */

import {
  Component,
  Input,
  Output,
  EventEmitter,
  ViewChild,
  ElementRef,
  AfterViewInit,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef
} from '@angular/core';
import { Subject } from 'rxjs';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { ComponentSpec, ComponentCallbacks, ComponentStyles, ComponentObject, BaseEventArgs, StyleOverrides, OpenUserViewOptions, ResolveAllowedOperations } from '@memberjunction/interactive-component-types';
import { ReactBridgeService } from '../services/react-bridge.service';
import { AngularAdapterService } from '../services/angular-adapter.service';
import {
  createErrorBoundary,
  ComponentHierarchyRegistrar,
  resourceManager,
  reactRootManager,
  ResolvedComponents,
  SetupStyles,
  BuildStylesFromTheme,
  ApplyStyleOverrides,
  wrapWithLibraryThemeProviders,
  ComponentRegistryService,
  resolveUserStateScope,
  userStateStorageKey,
  parseStoredUserSettings,
  mergeUserSettings,
  applyUserSettingsUpdate,
  generateComponentHierarchyHash,
  createRuntimeUtilities,
  resolveEntityRecordKey
} from '@memberjunction/react-runtime';
import { LogError, CompositeKey, KeyValuePair, Metadata, RunView, RunViewParams, RunViewResult, RunQueryParams, RunQueryResult, DataSnapshot, DataTable, MJColumnDescriptor } from '@memberjunction/core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ComponentMetadataEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { ComponentUtilities, SimpleRunView, SimpleRunQuery, JsonObject, IsJsonObject } from '@memberjunction/interactive-component-types';
import { ExportComponentToPDF, PdfOrientation } from '../export/component-pdf-export';
import { ComponentFrameHost, SandboxTransportFactory } from '../sandbox/component-frame-host';
import { SandboxHostOperationExecutor } from '../sandbox/bridge-data-provider';
import { SandboxFrameConfigOptions } from '../sandbox/sandbox-frame-config';
import { SandboxErrorPayload, SandboxEventPayload } from '../sandbox/sandbox-protocol';
import { BuildHostDisplayRegistry, BuildHostPrimitiveRegistry } from '../displays/host-registries';

/**
 * Execution isolation mode for `<mj-react-component>`:
 * - `'in-realm'` : requires explicit host approval.
 * - `'iframe-opaque'`: mounts the component inside an opaque-origin `<iframe sandbox="allow-scripts">`
 *   with strict CSP and fail-closed `ComponentAccessPolicy` RPC bridging.
 */
export type SandboxMode = 'iframe-opaque' | 'in-realm';

/**
 * A captured RunView/RunQuery result with its original parameters.
 * Used by the automatic data capture system for components that don't
 * implement getCurrentDataState().
 */
interface CapturedDataResult {
  /** Entity name or query name */
  sourceName: string;
  /** 'view' or 'query' */
  sourceType: 'view' | 'query';
  /** Original RunView/RunQuery params */
  params: Record<string, unknown>;
  /** Returned rows */
  rows: Record<string, unknown>[];
  /** Total available rows (may differ from rows.length due to pagination) */
  totalRows: number;
  /** When the data was fetched */
  fetchedAt: Date;
}

/**
 * Event emitted by React components
 */
export interface ReactComponentEvent {
  type: string;
  payload: any;
}

/**
 * State change event emitted when component state updates
 */
export interface StateChangeEvent {
  path: string;
  value: any;
}

/**
 * User settings changed event emitted when component saves user preferences
 */
export interface UserSettingsChangedEvent {
  settings: Record<string, any>;
  componentName?: string;
  timestamp: Date;
}

/**
 * Angular component that hosts React components with proper memory management.
 * This component provides a bridge between Angular and React, allowing React components
 * to be used seamlessly within Angular applications.
 */
@Component({
  standalone: false,
  selector: 'mj-react-component',
  template: `
    @if (SandboxMode === 'iframe-opaque') {
      <mj-component-frame-host
        [Component]="Component"
        [Provider]="ProviderToUse"
        [ComponentProps]="SandboxComponentProps"
        [SavedUserSettings]="SandboxSavedUserSettings"
        [Styles]="SandboxStyles"
        [FrameConfig]="SandboxFrameConfig"
        [OperationExecutor]="SandboxOperationExecutor"
        [TransportFactory]="SandboxTransportFactory"
        (Ready)="OnSandboxReady()"
        (ComponentEvent)="OnSandboxComponentEvent($event)"
        (FrameError)="OnSandboxFrameError($event)"
        (OpenEntityRecord)="OpenEntityRecord.emit($event)"
        (OpenUserView)="OpenUserView.emit($event)"
        (UserSettingsChanged)="OnSandboxUserSettingsChanged($event)">
      </mj-component-frame-host>
    }
    <div class="react-component-wrapper" [hidden]="SandboxMode === 'iframe-opaque'">
      <div #container class="react-component-container" [class.loading]="!isInitialized"></div>
      @if (!isInitialized && !hasError && SandboxMode === 'in-realm') {
        <div class="loading-overlay">
          <div class="loading-spinner">
            <i class="fa-solid fa-spinner fa-spin"></i>
          </div>
          <div class="loading-text">Loading component...</div>
        </div>
      }
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }
    .react-component-wrapper {
      position: relative;
      width: 100%;
      height: 100%;
    }
    .react-component-container {
      width: 100%;
      height: 100%;
      transition: opacity 0.3s ease;
    }
    .react-component-container.loading {
      opacity: 0;
    }
    .loading-overlay {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      background-color: rgba(255, 255, 255, 0.9);
      z-index: 1;
    }
    .loading-spinner {
      font-size: 48px;
      color: #5B4FE9;
      margin-bottom: 16px;
    }
    .loading-text {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      color: #64748B;
      margin-top: 8px;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class MJReactComponent extends BaseAngularComponent implements AfterViewInit, OnDestroy  {
  private _component!: ComponentSpec;

  /**
   * The component specification to render.
   * When this changes after initialization, the component will be reinitialized
   * to load and render the new specification.
   */
  @Input()
  set Component(value: ComponentSpec) {
    const previousComponent = this._component;
    this._component = value;
    if (this.executionApproval && previousComponent && this.approvedSpec !== JSON.stringify(value)) {
      this.ExecutionApproval = undefined;
      return;
    }
    if (this.executionApproval) this.approvedSpec = JSON.stringify(value);
    if (this.SandboxMode === 'iframe-opaque') return;

    // If already initialized and component spec changed, reinitialize
    if (this.IsInitialized && value && previousComponent !== value) {
      // Check if it's actually a different component (not just same reference)
      const isDifferent = !previousComponent ||
        previousComponent.name !== value.name ||
        previousComponent.code !== value.code ||
        previousComponent.version !== value.version;

      if (isDifferent) {
        this.reinitializeComponent();
      } else if (JSON.stringify(previousComponent.styleOverrides) !== JSON.stringify(value.styleOverrides)) {
        // Same code, new styleOverrides (a regenerated spec whose only change is the
        // requested styling): re-render in place — no teardown needed. The resolved
        // spec must be kept in step because the styleOverrides getter prefers it.
        if (this.ResolvedComponentSpec) {
          this.ResolvedComponentSpec.styleOverrides = value.styleOverrides;
        }
        this.renderComponent();
      }
    }
  }
  get Component(): ComponentSpec {
    return this._component;
  }

  /** @deprecated Use {@link Component}. */
  get component(): ComponentSpec {
    return this.Component;
  }
  /** @deprecated Use {@link Component}. */
  @Input() set component(value: ComponentSpec) {
    this.Component = value;
  }

  /**
   * Controls verbose logging for component lifecycle and operations.
   * Note: This does NOT control which React build (dev/prod) is loaded.
   * To control React builds, use ReactDebugConfig.setDebugMode() at app startup.
   */
  @Input() EnableLogging: boolean = false;

  /** @deprecated Use {@link EnableLogging}. */
  @Input() set enableLogging(value: boolean) {
    this.EnableLogging = value;
  }
  /** @deprecated Use {@link EnableLogging}. */
  get enableLogging(): boolean {
    return this.EnableLogging;
  }
  private _sandboxMode: SandboxMode = 'in-realm';
  private requestedMode?: SandboxMode;
  private executionApproval?: ComponentExecutionApproval;
  private approvalGateActive = false;
  private approvedSpec?: string;
  private viewInitialized = false;

  /** Supplied only by the trusted host. Approval expires when the reviewed specification changes. */
  @Input()
  set ExecutionApproval(value: ComponentExecutionApproval | undefined) {
    this.approvalGateActive = true;
    this.executionApproval = value;
    this.approvedSpec = value && JSON.stringify(this.Component);
    this.applyExecutionPolicy();
  }

  @Input()
  set SandboxMode(value: SandboxMode | undefined) {
    this.requestedMode = value;
    this.applyExecutionPolicy();
  }

  private applyExecutionPolicy(): void {
    const normalized: SandboxMode = this.approvalGateActive
      ? ResolveComponentExecutionMode(this.requestedMode, this.executionApproval)
      : (this.requestedMode === 'iframe-opaque' ? 'iframe-opaque' : 'in-realm');
    if (normalized === this._sandboxMode) {
      return;
    }
    this._sandboxMode = normalized;
    if (this.viewInitialized && !this.isDestroying) {
      if (normalized === 'iframe-opaque') {
        this.cleanup();
        this.HasError = false;
        this.cdr.markForCheck();
      } else {
        this.IsInitialized = false;
        this.HasError = false;
        this.cdr.markForCheck();
        void this.initializeComponent();
      }
    }
  }
  get SandboxMode(): SandboxMode {
    return this._sandboxMode;
  }

  /** Optional CSP and origin configuration when {@link SandboxMode} is `'iframe-opaque'`. */
  @Input() SandboxFrameConfig?: SandboxFrameConfigOptions;

  /** Optional host operation executor when {@link SandboxMode} is `'iframe-opaque'`. */
  @Input() SandboxOperationExecutor?: SandboxHostOperationExecutor;

  /** Optional custom transport factory when {@link SandboxMode} is `'iframe-opaque'`. */
  @Input() SandboxTransportFactory?: SandboxTransportFactory;

  @ViewChild(ComponentFrameHost) FrameHost?: ComponentFrameHost;

  /** JSON-safe projection of {@link ComponentProps} for the opaque-origin frame host. */
  public get SandboxComponentProps(): JsonObject {
    return IsJsonObject(this._componentProps) ? this._componentProps : {};
  }

  /** JSON-safe projection of {@link SavedUserSettings} for the opaque-origin frame host. */
  public get SandboxSavedUserSettings(): JsonObject {
    return IsJsonObject(this._savedUserSettings) ? this._savedUserSettings : {};
  }

  /** JSON-safe projection of {@link Styles} for the opaque-origin frame host. */
  public get SandboxStyles(): JsonObject | undefined {
    const styles = this._styles;
    return IsJsonObject(styles) ? styles : undefined;
  }

  /** Handles readiness emitted by `<mj-component-frame-host>` in `'iframe-opaque'` mode. */
  public OnSandboxReady(): void {
    this.IsInitialized = true;
    this.HasError = false;
    this.ResolvedComponentSpec = this.Component ?? null;
    this.cdr.markForCheck();
    this.Initialized.emit();
  }

  /** Forwards sandbox frame component events through {@link ComponentEvent}. */
  public OnSandboxComponentEvent(event: SandboxEventPayload): void {
    this.ComponentEvent.emit({ type: event.EventName, payload: event.Args });
  }

  /** Forwards sandbox frame/policy errors through {@link ComponentEvent}. */
  public OnSandboxFrameError(error: SandboxErrorPayload): void {
    if (!error.Recoverable) {
      this.HasError = true;
    }
    this.ComponentEvent.emit({ type: 'error', payload: error });
    this.cdr.markForCheck();
  }

  /** Persists and bubbles user settings updates from the sandboxed frame. */
  public OnSandboxUserSettingsChanged(settings: JsonObject): void {
    this.handleSaveUserSettings(settings);
  }

  @Input() UseComponentManager: boolean = true;

  /** @deprecated Use {@link UseComponentManager}. */
  @Input() set useComponentManager(value: boolean) {
    this.UseComponentManager = value;
  }
  /** @deprecated Use {@link UseComponentManager}. */
  get useComponentManager(): boolean {
    return this.UseComponentManager;
  } // NEW: Use unified ComponentManager by default
  
  // Auto-initialize utilities if not provided
  private _utilities: any;
  @Input()
  set utilities(value: any) {
    this._utilities = value;
  }
  get utilities(): any {
    // Lazy initialization - only create default utilities when needed
    if (!this._utilities) {
      const runtimeUtils = createRuntimeUtilities();
      const allowedOperations = ResolveAllowedOperations(this.Component?.dataRequirements).map((op) => op.operationKey);
      this._utilities = runtimeUtils.BuildUtilities(this.EnableLogging, this.ProviderToUse, {
        AllowedOperations: allowedOperations,
      });
      if (this.EnableLogging) {
        console.log('MJReactComponent: Auto-initialized utilities using createRuntimeUtilities()');
      }
    }
    return this._utilities;
  }
  
  // Auto-initialize styles if not provided
  private _styles?: Partial<ComponentStyles>;
  // Theme-bridge cache: the ComponentStyles derived from the live `--mj-*` theme,
  // memoized per theme key so we don't re-read getComputedStyle on every access.
  private _themeStyles?: ComponentStyles;
  private _themeStylesKey?: string;
  private themeObserver?: MutationObserver;
  @Input()
  set Styles(value: Partial<ComponentStyles> | undefined) {
    this._styles = value;
  }
  get Styles(): Partial<ComponentStyles> {
    // An explicitly-provided styles input always wins — but user-requested overrides
    // still layer on top, since they represent an explicit request rather than a theme.
    if (this._styles) {
      return this.applyStyleOverridesMemoized(this._styles);
    }
    // Otherwise bridge the host's live MJ theme (--mj-* tokens) into ComponentStyles
    // so generated components inherit the active theme — including dark mode and
    // hover/active/focus state families — instead of the frozen defaults. Memoized
    // per theme key; invalidated by the MutationObserver on data-theme changes.
    const key = this.computeThemeKey();
    if (!this._themeStyles || this._themeStylesKey !== key) {
      this._themeStyles = BuildStylesFromTheme();
      this._themeStylesKey = key;
      if (this.EnableLogging) {
        console.log(`MJReactComponent: Bridged styles from live theme (key="${key}")`);
      }
    }
    // Applied outside the theme memo so the spec's overrides survive a theme flip
    // (the memo caches the theme, not the request).
    return this.applyStyleOverridesMemoized(this._themeStyles);
  }

  /** @deprecated Use {@link Styles}. */
  get styles(): Partial<ComponentStyles> {
    return this.Styles;
  }
  /** @deprecated Use {@link Styles}. */
  @Input() set styles(value: Partial<ComponentStyles> | undefined) {
    this.Styles = value;
  }

  /**
   * Explicitly user-requested styling from the spec being rendered, resolved above
   * the theme. Reads the resolved spec when available (registry components resolve
   * asynchronously) and falls back to the spec passed in.
   */
  private get styleOverrides(): StyleOverrides | undefined {
    return this.ResolvedComponentSpec?.styleOverrides ?? this._component?.styleOverrides;
  }

  // Memo for the override merge. ApplyStyleOverrides allocates a new object whenever
  // overrides are present, and components key effects/memos on the styles identity
  // (e.g. simple-chart tears down and rebuilds its Chart.js instance) — so the merged
  // result must be stable across reads. Keyed by reference: a theme rebuild, a new
  // styles input, or a restyled spec each produce a new ref, which is exactly when
  // the merge must re-run.
  private _mergedStylesBase?: Partial<ComponentStyles>;
  private _mergedStylesOverrides?: StyleOverrides;
  private _mergedStylesResult?: Partial<ComponentStyles>;

  private applyStyleOverridesMemoized(base: Partial<ComponentStyles>): Partial<ComponentStyles> {
    const overrides = this.styleOverrides;
    if (!overrides) {
      return base;
    }
    if (!this._mergedStylesResult || this._mergedStylesBase !== base || this._mergedStylesOverrides !== overrides) {
      this._mergedStylesBase = base;
      this._mergedStylesOverrides = overrides;
      this._mergedStylesResult = ApplyStyleOverrides(base, overrides);
    }
    return this._mergedStylesResult;
  }

  /**
   * Identifies the current theme so bridged styles can be memoized and refreshed
   * when the user's mode (`data-theme`) or the org overlay (`data-theme-overlay`)
   * changes. Non-DOM environments return a constant key.
   */
  private computeThemeKey(): string {
    if (typeof document === 'undefined') {
      return 'no-dom';
    }
    const root = document.documentElement;
    return `${root.getAttribute('data-theme') || 'light'}|${root.getAttribute('data-theme-overlay') || ''}`;
  }

  /**
   * Watches the document root for theme changes (`data-theme` / `data-theme-overlay`)
   * and, when the theme flips, invalidates the bridged-styles cache and re-renders so
   * the live React component picks up the new theme. No-op when styles are supplied
   * explicitly or when there is no DOM.
   */
  private setupThemeObserver(): void {
    if (this._styles || typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }
    this.themeObserver = new MutationObserver(() => {
      const key = this.computeThemeKey();
      if (key !== this._themeStylesKey) {
        this._themeStyles = undefined;
        this._themeStylesKey = undefined;
        if (this.IsInitialized) {
          this.renderComponent();
        }
      }
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-overlay'],
    });
  }
  
  private _savedUserSettings: any = {};
  @Input()
  set SavedUserSettings(value: any) {
    this._savedUserSettings = value || {};
    // Re-render if component is initialized
    if (this.IsInitialized) {
      this.renderComponent();
    }
  }
  get SavedUserSettings(): any {
    return this._savedUserSettings;
  }

  /** @deprecated Use {@link SavedUserSettings}. */
  get savedUserSettings(): any {
    return this.SavedUserSettings;
  }
  /** @deprecated Use {@link SavedUserSettings}. */
  @Input() set savedUserSettings(value: any) {
    this.SavedUserSettings = value;
  }

  /**
   * Optional explicit scope for per-user settings persistence. When omitted, the
   * scope defaults to `<namespace>/<name>` of the component spec. Settings are
   * stored per-user via `UserInfoEngine` under the key
   * `InteractiveComponents_UserState_Root/<scope>`. Provide an
   * explicit scope when a single component spec is rendered in multiple distinct
   * contexts that should NOT share preferences (e.g. the same form spec used for
   * different entities) — set it to something stable and unique per context.
   */
  @Input() UserStateScope?: string;

  /**
   * When `true` (default), the host transparently persists `savedUserSettings`
   * per-user, cross-device via `UserInfoEngine` — seeding the component from
   * storage on load and saving (debounced) on every `onSaveUserSettings` call,
   * auto-scoped per component. Set to `false` to opt out and own persistence
   * yourself by handling the `userSettingsChanged` output instead.
   */
  @Input() PersistUserSettings: boolean = true;

  /**
   * Host-supplied props spread into the React component's props alongside the
   * standard `utilities`, `callbacks`, `components`, `styles`, `libraries`, and
   * `savedUserSettings`. Used by hosts that need to push data context the React
   * component can't fetch itself — e.g. `InteractiveFormComponent` passing
   * `FormHostProps` (the current record snapshot, mode, permissions).
   *
   * Standard keys take precedence over caller-supplied keys to keep the
   * platform contract stable.
   */
  private _componentProps: object = {};
  @Input()
  set ComponentProps(value: object | undefined) {
    this._componentProps = value ?? {};
    if (this.IsInitialized) {
      this.renderComponent();
    }
  }
  get ComponentProps(): object {
    return this._componentProps;
  }

  /** @deprecated Use {@link ComponentProps}. */
  get componentProps(): object {
    return this.ComponentProps;
  }
  /** @deprecated Use {@link ComponentProps}. */
  @Input() set componentProps(value: object | undefined) {
    this.ComponentProps = value;
  }

  @Output() StateChange = new EventEmitter<StateChangeEvent>();

  /**
   * @deprecated Use {@link StateChange}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (stateChange) keeps working. Must stay AFTER StateChange: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() stateChange = this.StateChange;
  @Output() ComponentEvent = new EventEmitter<ReactComponentEvent>();

  /**
   * @deprecated Use {@link ComponentEvent}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (componentEvent) keeps working. Must stay AFTER ComponentEvent: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() componentEvent = this.ComponentEvent;
  @Output() RefreshData = new EventEmitter<void>();

  /**
   * @deprecated Use {@link RefreshData}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (refreshData) keeps working. Must stay AFTER RefreshData: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() refreshData = this.RefreshData;
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; key: CompositeKey }>();

  /**
   * @deprecated Use {@link OpenEntityRecord}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (openEntityRecord) keeps working. Must stay AFTER OpenEntityRecord: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() openEntityRecord = this.OpenEntityRecord;
  @Output() OpenUserView = new EventEmitter<OpenUserViewOptions>();
  /** @deprecated Use {@link OpenUserView}. */
  @Output() openUserView = this.OpenUserView;
  @Output() UserSettingsChanged = new EventEmitter<UserSettingsChangedEvent>();

  /**
   * @deprecated Use {@link UserSettingsChanged}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (userSettingsChanged) keeps working. Must stay AFTER UserSettingsChanged: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() userSettingsChanged = this.UserSettingsChanged;
  /** Emitted once after the component successfully loads and resolvedComponentSpec is populated. */
  @Output() Initialized = new EventEmitter<void>();

  /**
   * @deprecated Use {@link Initialized}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (initialized) keeps working. Must stay AFTER Initialized: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() initialized = this.Initialized;
  
  @ViewChild('container', { read: ElementRef, static: true }) Container!: ElementRef<HTMLDivElement>;

  /** @deprecated Use {@link Container}. */
  get container(): ElementRef<HTMLDivElement> {
    return this.Container;
  }
  /** @deprecated Use {@link Container}. */
  set container(value: ElementRef<HTMLDivElement>) {
    this.Container = value;
  }

  // ─── Automatic data capture ───
  // Stores RunView/RunQuery results for components that don't implement getCurrentDataState().
  // Cleared on component reinitialize. Used as fallback in GetCurrentDataState().
  private capturedData: CapturedDataResult[] = [];

  private reactRootId: string | null = null;
  private compiledComponent: ComponentObject | null = null;
  private loadedDependencies: Record<string, ComponentObject> = {};
  private destroyed$ = new Subject<void>();
  private currentCallbacks: ComponentCallbacks | null = null;
  IsInitialized = false;

  /** @deprecated Use {@link IsInitialized}. */
  get isInitialized() {
    return this.IsInitialized;
  }
  /** @deprecated Use {@link IsInitialized}. */
  set isInitialized(value) {
    this.IsInitialized = value;
  }
  private isRendering = false;
  private pendingRender = false;
  private isDestroying = false;
  private componentId: string;
  private componentVersion: string = '';  // Store the version for resolver
  HasError = false;

  /** @deprecated Use {@link HasError}. */
  get hasError() {
    return this.HasError;
  }
  /** @deprecated Use {@link HasError}. */
  set hasError(value) {
    this.HasError = value;
  }
  
  /**
   * Public property containing the fully resolved component specification.
   * This includes all external code fetched from registries, allowing consumers
   * to inspect the complete resolved specification including dependencies.
   * Only populated after successful component initialization.
   */
  public ResolvedComponentSpec: ComponentSpec | null = null;

  /**
   * Downloads the rendered component as a PDF: everything it shows in its current state (filters,
   * selections, grid pages), including content behind inner scrollbars, laid out at the A4 page's
   * printable width in the given orientation. Content in portals (antd modals, drawers) is not included.
   *
   * @param orientation A4 portrait (default) or landscape.
   * @param title File name stem; defaults to the component spec's title or name.
   */
  public async CapturePDF(orientation: PdfOrientation = 'portrait', title?: string): Promise<void> {
    const spec = this.ResolvedComponentSpec;
    await ExportComponentToPDF(this.Container.nativeElement, title ?? spec?.title ?? spec?.name, orientation);
  }

  /** @deprecated Use {@link ResolvedComponentSpec}. */
  public get resolvedComponentSpec(): ComponentSpec | null {
    return this.ResolvedComponentSpec;
  }
  /** @deprecated Use {@link ResolvedComponentSpec}. */
  public set resolvedComponentSpec(value: ComponentSpec | null) {
    this.ResolvedComponentSpec = value;
  }

  constructor(
    private reactBridge: ReactBridgeService,
    private adapter: AngularAdapterService,
    private cdr: ChangeDetectorRef,
    private notificationService: MJNotificationService
  ) {
    super();
    // Generate unique component ID for resource tracking
    this.componentId = `mj-react-component-${Date.now()}-${Math.random()}`;
  }

  async ngAfterViewInit() {
    this.viewInitialized = true;
    if (this.SandboxMode === 'iframe-opaque') {
      this.cdr.detectChanges();
      return;
    }

    // Try to get registry size safely
    let registrySize = 'N/A';
    try {
      if (this.adapter.isInitialized()) {
        registrySize = this.adapter.getRegistry().size().toString();
      } else {
        registrySize = 'Not initialized yet';
      }
    } catch (e) {
      registrySize = 'Not available';
    }
    
    console.log(`🎬 [ngAfterViewInit] Starting component initialization:`, {
      componentId: this.componentId,
      componentName: this.Component?.name,
      timestamp: new Date().toISOString(),
      registrySize: registrySize
    });
    
    // Trigger change detection to show loading state
    this.cdr.detectChanges();
    // Refresh bridged theme styles when the user's mode / org overlay changes.
    this.setupThemeObserver();
    await this.initializeComponent();
  }

  ngOnDestroy() {
    // Set destroying flag immediately
    this.isDestroying = true;

    // Cancel any pending renders
    this.pendingRender = false;

    this.themeObserver?.disconnect();
    this.themeObserver = undefined;

    this.destroyed$.next();
    this.destroyed$.complete();
    this.cleanup();
  }

  /**
   * Reinitialize the component when the input spec changes.
   * Cleans up the current component and initializes with the new spec.
   */
  private async reinitializeComponent() {
    // Don't reinitialize if we're being destroyed
    if (this.isDestroying) {
      return;
    }

    if (this.SandboxMode === 'iframe-opaque') {
      this.IsInitialized = false;
      this.HasError = false;
      this.ResolvedComponentSpec = null;
      this.FrameHost?.Remount();
      this.cdr.markForCheck();
      return;
    }

    // Clear cached state from previous component
    this.compiledComponent = null;
    this.ResolvedComponentSpec = null;
    this.loadedDependencies = {};
    this.componentVersion = '';
    this.HasError = false;
    this.IsInitialized = false;
    this.capturedData = [];
    this._utilities = undefined;

    // Unmount existing React root if present
    if (this.reactRootId) {
      this.isRendering = false;
      this.pendingRender = false;
      reactRootManager.unmountRoot(this.reactRootId);
      this.reactRootId = null;
    }

    // Trigger change detection to show loading state
    this.cdr.detectChanges();

    // Initialize with the new component spec
    await this.initializeComponent();
  }

  private canRunInRealm(): boolean {
    return !this.isDestroying && this.SandboxMode === 'in-realm' &&
      this.approvedSpec === JSON.stringify(this.Component);
  }

  private async initializeComponent() {
    if (!this.canRunInRealm()) return;
    try {
      // Ensure React is loaded
      await this.reactBridge.getReactContext();

      // Wait for React to be fully ready (handles first-load delay)
      await this.reactBridge.waitForReactReady();
      if (!this.canRunInRealm()) return;

      // NEW: Use ComponentManager if enabled (default: true)
      if (this.UseComponentManager) {
        console.log(`🎯 [initializeComponent] Using NEW ComponentManager approach`);
        await this.loadComponentWithManager();
        if (!this.canRunInRealm()) return;
        
        // Component is already compiled and stored in this.compiledComponent
        // No need to fetch from registry - it's already set
      } else {
        console.log(`📦 [initializeComponent] Using legacy approach (will be deprecated)`);
        // Register component hierarchy (this compiles and registers all components including from registries)
        await this.registerComponentHierarchy();
        if (!this.canRunInRealm()) return;
        
        // The resolved spec should now be available from the registration result
        // No need to fetch again
        
        // Get the already-registered component from the registry
        const registry = this.adapter.getRegistry();
        
        console.log(`🔍 [initializeComponent] Looking for component in registry:`, {
          name: this.Component.name,
          namespace: this.Component.namespace || 'Global',
          version: this.componentVersion
        });
        
        // Let's also check what's actually in the registry
        // Note: ComponentRegistry doesn't have a list() method, so we'll skip this for now
        
        const componentWrapper = registry.get(
          this.Component.name, 
          this.Component.namespace || 'Global', 
          this.componentVersion
        );
        
        console.log(`🔍 [initializeComponent] Registry.get result:`, {
          found: !!componentWrapper,
          type: componentWrapper ? typeof componentWrapper : 'undefined',
          hasComponent: componentWrapper ? !!componentWrapper.component : false
        });
        
        if (!componentWrapper) {
          const source = this.Component.registry ? `external registry ${this.Component.registry}` : 'local registry';
          console.error(`❌ [initializeComponent] Component not found! Details:`, {
            searchedName: this.Component.name,
            searchedNamespace: this.Component.namespace || 'Global',
            searchedVersion: this.componentVersion,
            source: source
          });
          throw new Error(`Component ${this.Component.name} was not found in registry after registration from ${source}`);
        }
        
        // The registry now stores ComponentObjects directly
        // Validate it has the expected structure
        if (!componentWrapper || typeof componentWrapper !== 'object') {
          throw new Error(`Invalid component wrapper returned for ${this.Component.name}: ${typeof componentWrapper}`);
        }
        
        if (!componentWrapper.component) {
          throw new Error(`Component wrapper missing 'component' property for ${this.Component.name}`);
        }
        
        // Now that we use a regular HOC wrapper, components should always be functions
        if (typeof componentWrapper.component !== 'function') {
          throw new Error(`Component is not a function for ${this.Component.name}: ${typeof componentWrapper.component}`);
        }
        
        this.compiledComponent = componentWrapper;
      } // End of else block for legacy approach
      
      // Create managed React root
      const reactContext = this.reactBridge.getCurrentContext();
      if (!reactContext) {
        throw new Error('React context not available');
      }
      
      this.reactRootId = reactRootManager.createRoot(
        this.Container.nativeElement,
        (container: HTMLElement) => reactContext.ReactDOM.createRoot(container),
        this.componentId
      );

      // Seed savedUserSettings from durable per-user storage before the first
      // render so the component mounts with the user's persisted preferences.
      await this.seedUserSettingsFromStore();

      // Initial render
      this.renderComponent();
      this.IsInitialized = true;

      // Trigger change detection since we're using OnPush
      this.cdr.detectChanges();

      // Notify parent that the component has successfully initialized and
      // resolvedComponentSpec is now populated with the full spec from the registry
      this.Initialized.emit();

    } catch (error) {
      this.HasError = true;
      LogError(`Failed to initialize React component: ${error}`);
      this.ComponentEvent.emit({
        type: 'error',
        payload: {
          error: error instanceof Error ? error.message : String(error),
          source: 'initialization'
        }
      });
      // Trigger change detection to show error state
      this.cdr.detectChanges();
    }
  }
 

  /**
   * Generate a hash from component code for versioning.
   *
   * Delegates to the runtime so every host derives the same version for the same spec. When this
   * lived here, the React Native app had to reimplement it to load the same component, and two
   * implementations of a registry key is how one surface silently compiles a second copy of a
   * component the other already has.
   */
  private generateComponentHash(spec: ComponentSpec): string {
    return generateComponentHierarchyHash(spec);
  }

  /**
   * Resolve components using the runtime's resolver
   */
  private async resolveComponentsWithVersion(spec: ComponentSpec, version: string, namespace: string = 'Global'): Promise<ResolvedComponents> {
    const resolver = this.adapter.getResolver();
    
    // Debug: Log what dependencies we're trying to resolve
    if (this.EnableLogging) {
      console.log(`Resolving components for ${spec.name}. Dependencies:`, spec.dependencies);
    }
    
    // Use the runtime's resolver which now handles registry-based components
    const resolved = await resolver.resolveComponents(
      spec, 
      namespace,
      this.ProviderToUse.CurrentUser // Pass current user context for database operations
    );
    
    if (this.EnableLogging) {
      console.log(`Resolved ${Object.keys(resolved).length} components for version ${version}:`, Object.keys(resolved));
    }
    return resolved;
  }


  /**
   * NEW: Load component using unified ComponentManager - MUCH SIMPLER!
   */
  private async loadComponentWithManager() {
    try {
      const manager = this.adapter.getComponentManager();
      
      console.log(`🚀 [ComponentManager] Loading component hierarchy: ${this.Component.name}`);
      
      // Load the entire hierarchy with one simple call
      const result = await manager.loadHierarchy(this.Component, {
        contextUser: this.ProviderToUse.CurrentUser,
        defaultNamespace: 'Global',
        defaultVersion: this.Component.version || this.generateComponentHash(this.Component),
        returnType: 'both'
      });
      
      if (!result.success) {
        const errorMessages = result.errors.map(e => `${e.componentName}: ${e.message}`).join(', ');
        console.error(`❌ [ComponentManager] Failed to load hierarchy:`, errorMessages);
        throw new Error(`Component loading failed: ${errorMessages}`);
      }
      
      // Store the results (handle undefined values)
      this.ResolvedComponentSpec = this.enrichSpecWithRegistryInfo(result.resolvedSpec || null);
      this.compiledComponent = result.rootComponent || null;
      this.componentVersion = result.resolvedSpec?.version || this.Component.version || 'latest';
      
      // IMPORTANT: Store the loaded dependencies for use in renderComponent
      this.loadedDependencies = result.components || {};
      
      console.log(`✅ [ComponentManager] Successfully loaded hierarchy:`, {
        rootComponent: result.resolvedSpec?.name,
        loadedCount: result.loadedComponents.length,
        dependencies: Object.keys(this.loadedDependencies),
        stats: result.stats
      });
      
      // Component is ready to render
      return true;
      
    } catch (error) {
      console.error(`❌ [ComponentManager] Error loading component:`, error);
      throw error;
    }
  }

  /**
   * Register all components in the hierarchy
   * @deprecated Use loadComponentWithManager() instead
   */
  private async registerComponentHierarchy() {
    // Use semantic version from spec or generate hash-based version for uniqueness
    const version = this.Component.version || this.generateComponentHash(this.Component);
    this.componentVersion = version;  // Store for use in resolver
    
    console.log(`🔍 [registerComponentHierarchy] Starting registration for ${this.Component.name}@${version}`, {
      location: this.Component.location,
      registry: this.Component.registry,
      namespace: this.Component.namespace,
      hasCode: !!this.Component.code,
      codeLength: this.Component.code?.length || 0
    });
    
    // Check if already registered to avoid duplication
    const registry = this.adapter.getRegistry();
    const checkNamespace = this.Component.namespace || 'Global';
    
    console.log(`🔍 [registerComponentHierarchy] Checking registry for existing component:`, {
      name: this.Component.name,
      namespace: checkNamespace,
      version: version,
      registrySize: registry.size(),
      registryId: registry.registryId || 'unknown'
    });
    
    // Log registry state for debugging
    console.log(`📦 [registerComponentHierarchy] Registry state:`, {
      totalSize: registry.size(),
      registryInstance: registry.registryId || 'unknown'
    });
    
    const existingComponent = registry.get(this.Component.name, checkNamespace, version);
    
    if (existingComponent) {
      console.log(`⚠️ [registerComponentHierarchy] Component ${this.Component.name}@${version} already registered!`, {
        existingType: typeof existingComponent,
        hasComponent: !!(existingComponent as any).component,
        registrationTime: (existingComponent as any).registeredAt || 'unknown',
        runtimeContextLibraries: Object.keys(this.adapter.getRuntimeContext().libraries || {})
      });
      
      // For registry components, we need to check the resolved spec's libraries, not the input spec
      // The input spec from Angular doesn't have library information for registry components
      if (this.Component.location === 'registry' && this.Component.registry) {
        console.log(`📋 [registerComponentHierarchy] Component is from registry, need to fetch full spec to check libraries`);
        // Continue to fetch the full spec below - don't return early
      } else {
        // For local components, check using the input spec
        const requiredLibraries = this.Component.libraries || [];
        const runtimeLibraries = this.adapter.getRuntimeContext().libraries || {};
        const missingLibraries = requiredLibraries.filter(lib => !runtimeLibraries[lib.globalVariable]);
        
        if (missingLibraries.length > 0) {
          console.warn(`⚠️ [registerComponentHierarchy] Component registered but libraries missing:`, {
            required: requiredLibraries.map(l => l.globalVariable),
            loaded: Object.keys(runtimeLibraries),
            missing: missingLibraries.map(l => l.globalVariable)
          });
          // Don't return early - continue to load libraries
        } else {
          console.log(`✅ [registerComponentHierarchy] Component ${this.Component.name}@${version} already registered with all libraries, skipping`);
          return;
        }
      }
    } else {
      console.log(`🆕 [registerComponentHierarchy] Component not found in registry, proceeding with registration`);
    }
    
    // Initialize metadata engine
    await ComponentMetadataEngine.Instance.Config(false, this.ProviderToUse.CurrentUser);
    if (!this.canRunInRealm()) return;
    
    // Use the runtime's hierarchy registrar
    const registrar = new ComponentHierarchyRegistrar(
      this.adapter.getCompiler(),
      this.adapter.getRegistry(),
      this.adapter.getRuntimeContext()
    );
    
    console.log(`📦 [registerComponentHierarchy] Calling registrar.registerHierarchy for ${this.Component.name}`, {
      hasStyles: !!this.Styles,
      namespace: this.Component.namespace || 'Global',
      version: version,
      libraryCount: ComponentMetadataEngine.Instance.ComponentLibraries?.length || 0,
      hasCode: !!this.Component.code,
      codeLength: this.Component.code?.length || 0
    });
    
    // Register with proper configuration
    // Pass the partial spec - the React runtime will handle fetching from registries
    const result = await registrar.registerHierarchy(
      this.Component,  // Pass the original spec, not fetched
      {
        styles: this.Styles as ComponentStyles,
        namespace: this.Component.namespace || 'Global',
        version: version,
        allowOverride: false,  // Each version is unique
        allLibraries: ComponentMetadataEngine.Instance.ComponentLibraries,
        debug: true,
        contextUser: this.ProviderToUse.CurrentUser
      }
    );
    
    if (!result.success) {
      const errors = result.errors.map(e => e.error).join(', ');
      console.error(`❌ [registerComponentHierarchy] Registration failed:`, errors);
      throw new Error(`Component registration failed: ${errors}`);
    }
    
    // Store the resolved spec from the registration result
    if (result.resolvedSpec) {
      this.ResolvedComponentSpec = this.enrichSpecWithRegistryInfo(result.resolvedSpec || null);
      console.log(`📋 [registerComponentHierarchy] Received resolved spec from runtime:`, {
        name: result.resolvedSpec.name,
        hasCode: !!result.resolvedSpec.code,
        libraryCount: result.resolvedSpec.libraries?.length || 0,
        dependencyCount: result.resolvedSpec.dependencies?.length || 0
      });
    }
    
    console.log(`✅ [registerComponentHierarchy] Successfully registered ${result.registeredComponents.length} components:`, result.registeredComponents);
    
    // Verify the component is actually in the registry
    const verifyComponent = registry.get(this.Component.name, this.Component.namespace || 'Global', version);
    console.log(`🔍 [registerComponentHierarchy] Verification - component in registry after registration:`, {
      found: !!verifyComponent,
      name: this.Component.name,
      namespace: this.Component.namespace || 'Global',
      version: version,
      componentType: verifyComponent ? typeof verifyComponent : 'not found'
    });
  }

  /**
   * Post-process resolved spec to ensure all components show their true registry source.
   * This enriches the spec for UI display purposes to show where components actually came from.
   * Applied to all resolved specs so any consumer of this wrapper benefits.
   */
  private enrichSpecWithRegistryInfo(spec: ComponentSpec | null): ComponentSpec | null {
    if (!spec || !this.Component) return spec;
    
    // Create a deep copy to avoid mutating the original
    const enrichedSpec = JSON.parse(JSON.stringify(spec));
    
    // Recursive function to process spec and all dependencies
    // Takes the original spec at the same level to find registry info
    const processSpec = (currentSpec: ComponentSpec, originalSpec: ComponentSpec) => {
      // If this component has code but shows location as 'embedded', 
      // check the original spec to see where it came from
      if (currentSpec.code && currentSpec.location === 'embedded' && currentSpec.name) {
        // Try to find this component in the original spec at the same level
        // First check if the original spec itself matches by name
        if (originalSpec.name === currentSpec.name) {
          // Use the original's registry info if it had any
          if (originalSpec.location === 'registry' || originalSpec.registry) {
            currentSpec.location = 'registry';
            if (originalSpec.registry) {
              currentSpec.registry = originalSpec.registry;
            }
            if (originalSpec.namespace) {
              currentSpec.namespace = originalSpec.namespace;
            }
          }
        }
        
        // Also check in original's dependencies for a match
        if (originalSpec.dependencies) {
          const originalDep = originalSpec.dependencies.find(d => d.name === currentSpec.name);
          if (originalDep && (originalDep.location === 'registry' || originalDep.registry)) {
            currentSpec.location = 'registry';
            if (originalDep.registry) {
              currentSpec.registry = originalDep.registry;
            }
            if (originalDep.namespace) {
              currentSpec.namespace = originalDep.namespace;
            }
          }
        }
      }
      
      // Process all dependencies recursively
      if (currentSpec.dependencies && Array.isArray(currentSpec.dependencies)) {
        currentSpec.dependencies.forEach((dep, index) => {
          // Find the corresponding original dependency by name or use the one at same index
          let originalDep = originalSpec.dependencies?.find(d => d.name === dep.name);
          if (!originalDep && originalSpec.dependencies && index < originalSpec.dependencies.length) {
            originalDep = originalSpec.dependencies[index];
          }
          if (originalDep) {
            processSpec(dep, originalDep);
          }
        });
      }
    };
    
    processSpec(enrichedSpec, this.Component);
    return enrichedSpec;
  }

  /**
   * Render the React component
   */
  private async renderComponent() {
    if (!this.canRunInRealm()) return;
    // Don't render if component is being destroyed
    if (this.isDestroying) {
      return;
    }
    
    if (!this.compiledComponent || !this.reactRootId) {
      return;
    }

    // Prevent concurrent renders
    if (this.isRendering) {
      this.pendingRender = true;
      return;
    }

    const context = this.reactBridge.getCurrentContext();
    if (!context) {
      return;
    }

    this.isRendering = true;
    const { React } = context;
    
    // Resolve components with the correct version using runtime's resolver
    // SKIP this if using ComponentManager - components are already loaded!
    let components = {};
    if (!this.UseComponentManager) {
      components = await this.resolveComponentsWithVersion(this.Component, this.componentVersion);
      if (!this.canRunInRealm()) return;
    } else {
      // Use the dependencies that were already loaded and unwrapped by ComponentManager
      components = this.loadedDependencies;
      console.log(`🎯 [renderComponent] Using dependencies from ComponentManager:`, Object.keys(components));
    }
    
    // Create callbacks once per component instance
    if (!this.currentCallbacks) {
      this.currentCallbacks = this.createCallbacks();
    }
    
    // Get libraries from runtime context
    const runtimeContext = this.adapter.getRuntimeContext();
    const libraries = runtimeContext.libraries || {};
    
    // Build props — wrap utilities with data capture for fallback snapshot support.
    // Host-supplied componentProps spread first so platform-provided keys
    // (utilities, callbacks, primitives, displays, components, styles, libraries,
    // savedUserSettings, onSaveUserSettings) always win — the contract stays stable
    // and user entries cannot shadow host primitives or display widgets.
    const wrappedUtilities = this.wrapUtilitiesWithCapture(this.utilities);
    const hostPrimitives = BuildHostPrimitiveRegistry();
    const hostDisplays = BuildHostDisplayRegistry(React);
    const props = {
      ...this._componentProps,
      utilities: wrappedUtilities,
      callbacks: this.currentCallbacks,
      primitives: hostPrimitives,
      displays: hostDisplays,
      components,
      styles: this.Styles as any,
      libraries, // Pass the loaded libraries to components
      savedUserSettings: this._savedUserSettings,
      onSaveUserSettings: this.handleSaveUserSettings.bind(this)
    };

    // Validate component before creating element
    if (!this.compiledComponent.component) {
      LogError(`Component is undefined for ${this.Component.name} during render`);
      return;
    }
    
    // Components should be functions after HOC wrapping
    if (typeof this.compiledComponent.component !== 'function') {
      LogError(`Component is not a function for ${this.Component.name}: ${typeof this.compiledComponent.component}`);
      return;
    }

    // Create error boundary
    const ErrorBoundary = createErrorBoundary(React, {
      onError: this.handleReactError.bind(this),
      logErrors: true,
      recovery: 'retry'
    });

    // Create element with error boundary. Auto-theme component libraries (antd) from
    // the live MJ theme by wrapping the mounted tree in their theme provider — antd
    // components don't read styles.* on their own and would otherwise render in their
    // built-in light theme even in dark mode. One wrap themes every antd component in
    // the subtree; no-op when antd isn't loaded.
    const themedComponent = wrapWithLibraryThemeProviders(
      React,
      React.createElement(this.compiledComponent.component, props),
      libraries,
      this.Styles as ComponentStyles
    );
    const element = React.createElement(
      ErrorBoundary,
      null,
      themedComponent
    );

    // Render with timeout protection using resource manager
    const timeoutId = resourceManager.setTimeout(
      this.componentId,
      () => {
        // Check if still rendering and not destroyed
        if (this.isRendering && !this.isDestroying) {
          this.ComponentEvent.emit({
            type: 'error',
            payload: {
              error: 'Component render timeout - possible infinite loop detected',
              source: 'render'
            }
          });
        }
      },
      5000,
      { purpose: 'render-timeout-protection' }
    );

    // Use managed React root for rendering
    reactRootManager.render(
      this.reactRootId,
      element,
      () => {
        // Clear the timeout as render completed
        resourceManager.clearTimeout(this.componentId, timeoutId);
        
        // Don't update state if component is destroyed
        if (this.isDestroying) {
          return;
        }
        
        this.isRendering = false;
        
        // If there was a pending render request, execute it now
        if (this.pendingRender) {
          this.pendingRender = false;
          this.renderComponent();
        }
      }
    );
  }

  /**
   * Create callbacks for the React component
   */
  private createCallbacks(): ComponentCallbacks {
    return {
      RegisterMethod: (_methodName: string, _handler: any) => {
        // The component compiler wrapper will handle this internally
        // This is just a placeholder to satisfy the interface
        // The actual registration happens in the wrapper component
      },
      CreateSimpleNotification: (message: string, style: "none" | "success" | "error" | "warning" | "info", hideAfter?: number) => {
        // Use the MJ notification service to display the notification
        const notificationStyle = style as "none" | "success" | "error" | "warning" | "info" | undefined;
        this.notificationService.CreateSimpleNotification(
          message, 
          style, 
          hideAfter
        );
      },
      OpenEntityRecord: async (entityName: string, key: CompositeKey) => {
        // Shape coercion and the non-primary-key lookup both live in the runtime now, so the
        // React Native host resolves a component's key exactly the way this one does. What stays
        // here is the only part that is Angular's: what "open" means.
        const keyToUse = await resolveEntityRecordKey(entityName, key, this.ProviderToUse);
        if (keyToUse) {
          this.OpenEntityRecord.emit({ entityName, key: keyToUse });
        }
      },
      NotifyEvent: async (eventName: string, args: BaseEventArgs) => {
        this.ComponentEvent.emit({ type: eventName, payload: args });
      },
      OpenUserView: (options: OpenUserViewOptions) => {
        this.OpenUserView.emit(options);
      }
    };
  }

  /**
   * Handle React component errors
   */
  private handleReactError(error: any, errorInfo?: any) {
    LogError(`React component error: ${error?.toString() || 'Unknown error'}`, errorInfo);
    this.ComponentEvent.emit({
      type: 'error',
      payload: {
        error: error?.toString() || 'Unknown error',
        errorInfo,
        source: 'react'
      }
    });
  }

  /**
   * Handle onSaveUserSettings from components.
   *
   * This implements the SavedUserSettings pattern: the component owns its single
   * settings object and hands us the full latest copy whenever it changes. We
   * (1) **merge** the payload over our in-memory snapshot so any future re-render
   * passes the latest values, (2) persist the merged snapshot per-user via
   * UserInfoEngine (debounced, auto-scoped) unless the host opted out, and
   * (3) still bubble the event up for any parent container that wants to observe
   * changes — carrying the merged snapshot, so observers and storage agree.
   *
   * Merge (not replace) makes the host resilient to a component passing only the
   * changed keys, and to the stale-prop case: we deliberately never re-render on
   * save, so the `savedUserSettings` prop a component spreads is frozen at mount
   * and would otherwise lose earlier same-session changes. Removing a key
   * requires explicit intent — set it to `null` (see applyUserSettingsUpdate).
   */
  private handleSaveUserSettings(newSettings: Record<string, any>) {
    // Keep our snapshot current WITHOUT going through the setter (which would
    // re-render). The component already holds the correct state — it's the one
    // that told us about the change — so re-rendering would only cause flicker.
    this._savedUserSettings = applyUserSettingsUpdate(this._savedUserSettings, newSettings);

    // Durably persist the latest settings for this user, scoped to this component.
    this.persistUserSettings(this._savedUserSettings);

    // Bubble the event up to parent containers (back-compat; no consumer required).
    this.UserSettingsChanged.emit({
      settings: this._savedUserSettings,
      componentName: this.Component?.name,
      timestamp: new Date()
    });
  }

  /**
   * Resolve the durable storage key for this component's per-user settings, or
   * null when persistence is disabled or no stable scope can be derived.
   */
  private getUserStateStorageKey(): string | null {
    if (!this.PersistUserSettings) {
      return null;
    }
    const scope = resolveUserStateScope(
      this.UserStateScope,
      this._component?.namespace,
      this._component?.name
    );
    return userStateStorageKey(scope);
  }

  /**
   * Seed `savedUserSettings` from durable per-user storage (UserInfoEngine),
   * merging stored values over any host-provided defaults (stored wins). Best
   * effort — any failure leaves the host-provided / empty settings in place.
   */
  private async seedUserSettingsFromStore(): Promise<void> {
    const key = this.getUserStateStorageKey();
    if (!key) {
      return;
    }
    try {
      const provider = this.ProviderToUse;
      const user = provider?.CurrentUser;
      if (!user) {
        return; // No user context — cannot scope settings to a user.
      }
      // Idempotent: a no-op when the engine is already loaded for this user.
      await UserInfoEngine.Instance.Config(false, user, provider);
      const stored = parseStoredUserSettings(UserInfoEngine.Instance.GetSetting(key));
      this._savedUserSettings = mergeUserSettings(this._savedUserSettings, stored);
    } catch (error) {
      if (this.EnableLogging) {
        console.warn('MJReactComponent: failed to seed user settings from store', error);
      }
    }
  }

  /**
   * Persist the component's settings object for the current user (debounced,
   * cross-device). Best effort — failures are logged when logging is enabled and
   * never surfaced to the component.
   */
  private persistUserSettings(settings: Record<string, any> | string): void {
    const key = this.getUserStateStorageKey();
    if (!key) {
      return;
    }
    try {
      const provider = this.ProviderToUse;
      const user = provider?.CurrentUser;
      if (!user) {
        return;
      }
      // The component normally hands us an object, but guard against a caller
      // that already serialized it — double-stringifying would store a quoted
      // JSON string the seed path could not parse back into settings.
      const serialized = typeof settings === 'string' ? settings : JSON.stringify(settings);
      UserInfoEngine.Instance.SetSettingDebounced(key, serialized, user);
    } catch (error) {
      if (this.EnableLogging) {
        console.warn('MJReactComponent: failed to persist user settings', error);
      }
    }
  }

  // =================================================================
  // Automatic Data Capture — intercept RunView/RunQuery for fallback
  // =================================================================

  /**
   * Wraps a ComponentUtilities object so that every RunView / RunViews / RunQuery
   * call transparently stores the result in `this.capturedData`. The wrapped
   * object is referentially distinct from the original and is safe to pass to
   * multiple renders (results accumulate until the component resets).
   */
  private wrapUtilitiesWithCapture(original: ComponentUtilities): ComponentUtilities {
    const self = this;
    const wrappedRv: SimpleRunView = {
      RunView: async (params: RunViewParams, contextUser?: unknown) => {
        const result = await original.rv.RunView(params, contextUser as undefined);
        if (result?.Success) {
          self.capturedData.push({
            sourceName: String(params.EntityName ?? params.ExtraFilter ?? 'Unknown'),
            sourceType: 'view',
            params: params as unknown as Record<string, unknown>,
            rows: result.Results ?? [],
            totalRows: result.TotalRowCount ?? result.Results?.length ?? 0,
            fetchedAt: new Date()
          });
        }
        return result;
      },
      RunViews: async (params: RunViewParams[], contextUser?: unknown) => {
        const results = await original.rv.RunViews(params, contextUser as undefined);
        results.forEach((result: RunViewResult, i: number) => {
          if (result?.Success) {
            self.capturedData.push({
              sourceName: String(params[i]?.EntityName ?? `View ${i}`),
              sourceType: 'view',
              params: params[i] as unknown as Record<string, unknown>,
              rows: result.Results ?? [],
              totalRows: result.TotalRowCount ?? result.Results?.length ?? 0,
              fetchedAt: new Date()
            });
          }
        });
        return results;
      }
    };

    const wrappedRq: SimpleRunQuery = {
      RunQuery: async (params: RunQueryParams, contextUser?: unknown) => {
        const result = await original.rq.RunQuery(params, contextUser as undefined);
        if (result?.Success) {
          self.capturedData.push({
            sourceName: String(params.QueryID ?? params.QueryName ?? 'Query'),
            sourceType: 'query',
            params: params as unknown as Record<string, unknown>,
            rows: (result.Results ?? []) as Record<string, unknown>[],
            totalRows: result.TotalRowCount ?? result.Results?.length ?? 0,
            fetchedAt: new Date()
          });
        }
        return result;
      }
    };

    return {
      ...original,
      rv: wrappedRv,
      rq: wrappedRq
    };
  }

  /**
   * Builds a DataSnapshot from captured RunView/RunQuery results.
   * Returns null if no data was captured.
   */
  private buildCapturedDataSnapshot(): DataSnapshot | null {
    if (this.capturedData.length === 0) return null;

    const tables: DataTable[] = this.capturedData.map((captured, idx) => {
      const table = new DataTable();
      table.name = captured.sourceName || `Table ${idx + 1}`;
      table.source = captured.sourceType;
      table.rows = captured.rows;
      // Infer columns from the first row's keys
      if (captured.rows.length > 0) {
        const firstRow = captured.rows[0];
        table.columns = Object.keys(firstRow).map(key => {
          const col = new MJColumnDescriptor(key);
          col.displayName = key;
          const val = firstRow[key];
          if (typeof val === 'number') col.sqlBaseType = 'float';
          else if (val instanceof Date) col.sqlBaseType = 'datetime';
          else col.sqlBaseType = 'nvarchar';
          return col;
        });
      }
      table.metadata = {
        entityName: captured.sourceType === 'view' ? captured.sourceName : undefined,
        rowCount: captured.rows.length,
        totalAvailableRows: captured.totalRows,
        fetchedAt: captured.fetchedAt
      };
      return table;
    });

    return DataSnapshot.FromTables(tables, this.Component?.title ?? this.Component?.name);
  }

  /**
   * Clean up resources
   */
  private cleanup() {
    // Clean up all resources managed by resource manager
    resourceManager.cleanupComponent(this.componentId);
    
    // Clean up prop builder subscriptions
    if (this.currentCallbacks) {
      this.currentCallbacks = null;
    }
    
    // Unmount React root using managed unmount
    if (this.reactRootId) {
      // Force stop rendering flags
      this.isRendering = false;
      this.pendingRender = false;
      
      // This will handle waiting for render completion if needed
      reactRootManager.unmountRoot(this.reactRootId);
      this.reactRootId = null;
    }

    // Clear references
    this.compiledComponent = null;
    this.IsInitialized = false;
    this.capturedData = [];

    // Trigger registry cleanup (guard: adapter may not be initialized if
    // React bootstrap failed or was destroyed during retry)
    if (this.adapter.isInitialized()) {
      this.adapter.getRegistry().cleanup();
    }
  }

  /**
   * Refreshes the component: calls the component's own `refresh()` when it registered one, otherwise re-renders it.
   * Hosts that drive a component from outside (an agent operating it through a realtime channel) use this; a
   * component that manages its own data does not need it.
   */
  Refresh(): void {
    // Check if the component has registered a refresh method
    if (this.compiledComponent?.refresh) {
      this.compiledComponent.refresh();
    } else {
      // Fallback: trigger a re-render if needed
      this.renderComponent();
    }
  }

  /** @deprecated Use {@link Refresh}. */
  refresh(): void {
    this.Refresh();
  }

  /**
   * Public method to update state programmatically
   * @param path - State path to update
   * @param value - New value
   * @deprecated Components manage their own state now
   */
  updateState(path: string, value: any) {
    // Just emit the event, don't manage state here
    this.StateChange.emit({ path, value });
  }

  // =================================================================
  // Standard Component Methods - Strongly Typed
  // =================================================================
  
  /**
   * Gets the current data state of the component.
   * Tries the component's explicit implementation first, then falls back
   * to a DataSnapshot built from intercepted RunView/RunQuery results.
   */
  getCurrentDataState(): DataSnapshot | undefined {  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    const explicit = this.compiledComponent?.getCurrentDataState?.();
    if (explicit && typeof explicit === 'object') return explicit;
    return this.buildCapturedDataSnapshot() ?? undefined;
  }
  
  /**
   * Validates the current state of the component
   * @returns true if valid, false or validation errors otherwise
   */
  validate(): boolean | { valid: boolean; errors?: string[] } {
    return this.compiledComponent?.validate?.() || true;
  }
  
  /**
   * Checks if the component has unsaved changes
   * @returns true if dirty, false otherwise
   */
  IsDirty(): boolean {
    return this.compiledComponent?.isDirty?.() || false;
  }

  /** @deprecated Use {@link IsDirty}. */
  isDirty(): boolean {
    return this.IsDirty();
  }
  
  /**
   * Resets the component to its initial state
   */
  Reset(): void {
    this.compiledComponent?.reset?.();
  }

  /** @deprecated Use {@link Reset}. */
  reset(): void {
    return this.Reset();
  }
  
  /**
   * Scrolls to a specific element or position within the component
   * @param target - Element selector, element reference, or scroll options
   */
  ScrollTo(target: string | HTMLElement | { top?: number; left?: number }): void {
    this.compiledComponent?.scrollTo?.(target);
  }

  /** @deprecated Use {@link ScrollTo}. */
  scrollTo(target: string | HTMLElement | { top?: number; left?: number }): void {
    return this.ScrollTo(target);
  }
  
  /**
   * Sets focus to a specific element within the component
   * @param target - Element selector or element reference
   */
  Focus(target?: string | HTMLElement): void {
    this.compiledComponent?.focus?.(target);
  }

  /** @deprecated Use {@link Focus}. */
  focus(target?: string | HTMLElement): void {
    return this.Focus(target);
  }
  
  /**
   * Invokes a custom method on the component
   * @param methodName - Name of the method to invoke
   * @param args - Arguments to pass to the method
   * @returns The result of the method call, or undefined if method doesn't exist
   */
  InvokeMethod(methodName: string, ...args: any[]): any {
    return this.compiledComponent?.invokeMethod?.(methodName, ...args);
  }

  /** @deprecated Use {@link InvokeMethod}. */
  invokeMethod(methodName: string, ...args: any[]): any {
    return this.InvokeMethod(methodName, ...args);
  }
  
  /**
   * Checks if a method is available on the component
   * @param methodName - Name of the method to check
   * @returns true if the method exists
   */
  HasMethod(methodName: string): boolean {
    return this.compiledComponent?.hasMethod?.(methodName) || false;
  }

  /** @deprecated Use {@link HasMethod}. */
  hasMethod(methodName: string): boolean {
    return this.HasMethod(methodName);
  }
  
  /**
   * Print the component content
   * Uses component's print method if available, otherwise uses window.print()
   */
  Print(): void {
    if (this.compiledComponent?.print) {
      this.compiledComponent.print();
    } else if (typeof window !== 'undefined' && window.print) {
      window.print();
    }
  }

  /** @deprecated Use {@link Print}. */
  print(): void {
    return this.Print();
  }

  /**
   * Force clear component registries
   * Used by Component Studio for fresh loads
   * This is a static method that can be called without a component instance
   */
  public static ForceClearRegistries(): void {
    // Clear React runtime's component registry service
    ComponentRegistryService.reset();

    // Clear any cached hierarchy registrar
    if (typeof window !== 'undefined' && (window as any).__MJ_COMPONENT_HIERARCHY_REGISTRAR__) {
      (window as any).__MJ_COMPONENT_HIERARCHY_REGISTRAR__ = null;
    }

    console.log('🧹 All component registries cleared for fresh load');
  }

  /** @deprecated Use {@link ForceClearRegistries}. */
  public static forceClearRegistries(): void {
    return this.ForceClearRegistries();
  }

  /**
   * Gets the current data state from the hosted React component.
   * Falls back to a DataSnapshot built from intercepted RunView/RunQuery results
   * when the component does not explicitly implement getCurrentDataState.
   */
  public GetCurrentDataState(): DataSnapshot | undefined {
    return this.getCurrentDataState();
  }

  /**
   * Applies a data state snapshot to the hosted React component.
   * Returns true if the snapshot was successfully applied, false if the
   * component does not support setDataState or the operation failed.
   */
  public SetDataState(snapshot: DataSnapshot): boolean {
    return this.compiledComponent?.setDataState?.(snapshot) ?? false;
  }

}