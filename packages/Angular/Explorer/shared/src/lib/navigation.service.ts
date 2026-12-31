import { Injectable, OnDestroy } from '@angular/core';
import { WorkspaceStateManager, NavItem, DynamicNavItem, TabRequest, ApplicationManager } from '@memberjunction/ng-base-application';
import type { BaseApplication, WorkspaceTab } from '@memberjunction/ng-base-application';
import { DashboardNavigationOptions, NavigationOptions, SwitchToAppOptions } from './navigation.interfaces';
import type { DrilldownNavigateRequest, NewRecordNavigationOptions } from './navigation.interfaces';
import { IsRecordTabsStyle, RECORDS_RESOURCE_TYPE, FORM_MODE_QUERY_PARAM, IsRecordsTabConfiguration, RecordSourceContext, GetRecordSourceContext, TruncateRecordOriginChain } from './record-open-style';
import { CompositeKey, Metadata, IsNewEntityRecordUrlId, LogError } from '@memberjunction/core';
import type { IMetadataProvider, PlatformSQL } from '@memberjunction/core';
import { fromEvent, BehaviorSubject, Subject, Subscription, Observable, combineLatest } from 'rxjs';
import type { AppContextSnapshot } from '@memberjunction/ai-core-plus';
import { map, distinctUntilChanged, filter, scan } from 'rxjs/operators';
import { UUIDsEqual, NormalizeUUID, MJGlobal, MJEventType, type ClassRegistration, type DisplaySimpleNotificationRequestData } from '@memberjunction/global';
import type { ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent } from './base-resource-component';
import {
  BaseEntityRecordOpener,
  GetOrderedEntityRecordOpeners,
  HasUnloadedLazyEntityRecordOpener,
  LoadLazyEntityRecordOpener,
} from './entity-record-opener';
import { ResolveMovedNavItem, ResolveRetiredApplication } from './moved-nav-items';
import { RecordTabShowsRecord } from './record-delete';
import { ExtractPrimaryKeyDisplayValue, FormatEntityRecordDisplayTitle, IsRawUUIDString } from './record-tab-title';

interface RecordTabOrigin {
  App: BaseApplication;
  Tab: WorkspaceTab;
}

/** Internal snapshot emitted before per-subscription tab-visibility state tracking. */
interface TabQueryParamSnapshot {
  shows: boolean;
  params: Record<string, string>;
}

/** Internal per-subscription state for {@link NavigationService.ObserveTabQueryParams}. */
interface TabQueryParamEmissionState {
  prevShows: boolean | undefined;
  hadNonEmptyParams: boolean;
  emit: boolean;
  params: Record<string, string>;
}

/**
 * Event emitted when query params change on a tab (e.g., from browser back/forward).
 * Includes the tab ID so that only the component in the affected tab reacts,
 * preventing cross-tab leakage in multi-tab scenarios.
 */
export interface QueryParamChangeEvent {
  TabId: string;
  Params: Record<string, string>;
  /**
   * Bypass the receiving component's duplicate-delivery guard. Set by
   * explicit restore navigations (e.g. the origin crumb): the component's
   * state may have DRIFTED from the last-delivered params, in which case a
   * restore to those same params would otherwise be dropped as a duplicate.
   */
  Force?: boolean;
}

/**
 * Event emitted when a resource component reports its agent context or tools.
 * The shell (which owns the ComponentCacheManager) subscribes to these events
 * and updates the cache + active AppContextSnapshot accordingly.
 */
export interface AgentContextUpdate {
    /** The component instance that reported the update */
    Caller: BaseResourceComponent;
    /** Dashboard-specific context for the agent (undefined = no change) */
    AgentContext?: Record<string, unknown>;
    /** Client tools available from this dashboard (undefined = no change) */
    AgentClientTools?: Array<{
        Name: string;
        Description: string;
        ParameterSchema: Record<string, unknown>;
        Handler: (params: Record<string, unknown>) => Promise<unknown>;
    }>;
    /**
     * Set when the update comes from the caller's tab lifecycle, not from the caller:
     * 'Detached' from {@link NavigationService.NotifyResourceDetached} (the user left the tab) and
     * 'Reattached' from {@link NavigationService.NotifyResourceReattached} (the user came back to it).
     * Undefined for an update the component reports.
     */
    Lifecycle?: 'Detached' | 'Reattached';
}

/** The client tools a resource component registers, as {@link AgentContextUpdate.AgentClientTools} carries them. */
type AgentClientTools = NonNullable<AgentContextUpdate['AgentClientTools']>;

/**
 * Event emitted when a resource component finishes loading inside a tab.
 * Consumed by Guided Tours (`Navigation` completion checks and `Prepare` waits)
 * and other observers that need per-tab load readiness beyond the first-load shell gate.
 */
export interface ResourceLoadedEvent {
  TabId: string;
  ResourceType: string;
  DriverClass?: string;
  RecordId?: string;
  AppId?: string;
}

/**
 * True when `a` and `b` show in the same tab: they are the same component, or both have the same tab id,
 * as the child dashboard of a resource wrapper does.
 */
function shareTab(a: BaseResourceComponent, b: BaseResourceComponent): boolean {
  if (a === b) return true;
  const tabId = a.getTabId();
  return tabId !== '' && tabId === b.getTabId();
}

export interface TabQueryParamUpdateGuard {
    resourceType?: string | null;
    driverClass?: string | null;
    recordId?: string | null;
    navItemName?: string | null;
    entity?: string | null;
}

/** Kinds of navigation targets emitted through {@link NavigationService.BeforeNavigate$}. */
export type BeforeNavigateTargetKind =
  | 'nav-item'
  | 'entity-record'
  | 'view'
  | 'dashboard'
  | 'artifact'
  | 'dynamic-view'
  | 'query'
  | 'new-entity-record'
  | 'search'
  | 'nav-item-by-name'
  | 'user-menu'
  | 'mobile-nav'
  | 'logo';

/** Typed metadata describing a pending navigation emitted on {@link NavigationService.BeforeNavigate$}. */
export interface BeforeNavigateTarget {
  Kind: BeforeNavigateTargetKind;
  AppId?: string;
  EntityName?: string;
  RecordId?: string;
  NavItemName?: string;
  Label?: string;
  Options?: NavigationOptions | DashboardNavigationOptions;
  Configuration?: Record<string, unknown>;
}

/**
 * Synchronous cancelable event emitted before navigation proceeds.
 * Subscribers may set `Cancel = true` (and optionally `Reason`) to block navigation.
 */
export interface BeforeNavigateEvent {
  Target: BeforeNavigateTarget;
  Cancel: boolean;
  Reason?: string;
}

/**
 * System application ID for non-app-specific resources (fallback only)
 * Uses double underscore prefix to indicate system-level resource
 * @deprecated Prefer using NavigationService.getDefaultApplicationId() instead
 */
export const SYSTEM_APP_ID = '__explorer';

/**
 * Neutral color for fallback when no app is available
 */
const NEUTRAL_APP_COLOR = '#9E9E9E'; // Material Design Gray 500

/**
 * Dashboard tab configuration key that holds an open-in-edit-mode request until the tab takes it
 */
const DASHBOARD_EDIT_MODE_REQUEST_KEY = 'openInEditMode';

/**
 * Nav item labels an application renamed, kept so saved references (Home pins, dashboard widgets, bookmarks) that
 * still carry the old label land on its successor. Keyed by the retired label; the value is the current label.
 */
export const LEGACY_NAV_ITEM_LABEL_ALIASES: Readonly<Record<string, string>> = {
  // MJ Meet 2.0 replaced the single "Meet Home" nav item with "Meetings" (+ "Library").
  'Meet Home': 'Meetings',
};

/** Finds a nav item by its label, falling back to {@link LEGACY_NAV_ITEM_LABEL_ALIASES} for renamed items. */
export function FindNavItemByLabel<T extends { Label: string }>(navItems: readonly T[], label: string): T | undefined {
  const exact = navItems.find(item => item.Label === label);
  if (exact) {
    return exact;
  }
  const successor = LEGACY_NAV_ITEM_LABEL_ALIASES[label];
  return successor ? navItems.find(item => item.Label === successor) : undefined;
}

/**
 * Handle returned by {@link NavigationService.BeginBeforeNavigate} so async shell
 * navigation flows can abort cleanly if a newer navigation supersedes them across awaits.
 */
export interface BeforeNavigateHandle {
  Allowed: boolean;
  IsStale: () => boolean;
  Signal: AbortSignal;
}

/**
 * Centralized navigation service that handles all navigation operations
 * with automatic shift-key detection for power user workflows
 */
@Injectable({
  providedIn: 'root'
})
export class NavigationService implements OnDestroy {
  private shiftKeyPressed = false;
  /**
   * When `false`, holding Shift during a click no longer forces navigation into a new tab.
   * Explicit `options.forceNewTab` overrides still win. Defaults to `true`.
   */
  public ShiftClickOpensNewTab = true;
  private subscriptions: Subscription[] = [];

  private queryParamChanged$ = new Subject<QueryParamChangeEvent>();
  /** Observable that emits when query params change on a tab (back/forward navigation). */
  public QueryParamChanged$ = this.queryParamChanged$.asObservable();

  private resourceLoaded$ = new Subject<ResourceLoadedEvent>();
  /** Observable that emits whenever a resource component completes loading in a tab. */
  public readonly ResourceLoaded$ = this.resourceLoaded$.asObservable();

  private dashboardEditModeRequests = new Subject<string>();
  private dashboardRecordKeyRequests = new Subject<{ TabId: string; DashboardId: string; RecordKey: string | null }>();

  private beforeNavigate$ = new Subject<BeforeNavigateEvent>();
  /** Monotonic counter incremented on every top-level navigation to supersede stale async operations. */
  private navigationSequence = 0;
  /** Currently active top-level navigation operation (aborted whenever a newer navigation starts). */
  private activeNavOp: NavigationOperation | null = null;
  /** Synchronously active opener operation while `opener.Open(...)` is executing on the call stack. */
  private runningOpenerOp: NavigationOperation | null = null;
  /** Lookup table allowing nested redirects (e.g. `SwitchToApp`) to adopt their parent operation by signal. */
  private operationsBySignal = new WeakMap<AbortSignal, NavigationOperation>();
  /**
   * Synchronous cancelable stream emitted before navigation proceeds.
   * Subscribers may set `event.Cancel = true` (and optionally `event.Reason`) to abort navigation.
   */
  public get BeforeNavigate$(): Observable<BeforeNavigateEvent> {
    return this.beforeNavigate$.asObservable();
  }

  /**
   * Starts a tracked navigation operation and dispatches a synchronous {@link BeforeNavigate$}
   * event for shell click paths that await app activation or tab setup before committing.
   * Callers should check `handle.IsStale()` after every `await` so a superseded switch cannot
   * mutate tabs or URLs after a newer navigation has won.
   */
  public BeginBeforeNavigate(target: BeforeNavigateTarget): BeforeNavigateHandle {
    const op = this.beginNavigationOperation();
    const allowed = this.allowNavigation({ Target: target }, op) && !this.isOperationStale(op);
    return {
      Allowed: allowed,
      IsStale: () => this.isOperationStale(op),
      Signal: op.AbortController.signal,
    };
  }

  /**
   * Dispatches a synchronous {@link BeforeNavigate$} event for shell click paths that bypass
   * the `Open*` methods directly. Returns `true` when navigation may proceed, `false` if canceled.
   */
  public CheckBeforeNavigate(target: BeforeNavigateTarget): boolean {
    return this.BeginBeforeNavigate(target).Allowed;
  }

  /**
   * Centralized dispatch helper for {@link BeforeNavigate$}.
   * Returns `false` when any subscriber sets `event.Cancel = true`, attributing the
   * cancellation strictly to `op` (or the synchronously executing opener operation) so
   * concurrent navigations never cross-contaminate cancellation state.
   */
  protected allowNavigation(event: Omit<BeforeNavigateEvent, 'Cancel'>, op?: NavigationOperation | null): boolean {
    if (!this.beforeNavigate$) {
      return true;
    }
    const payload: BeforeNavigateEvent = { ...event, Cancel: false };
    this.beforeNavigate$.next(payload);
    if (payload.Cancel) {
      const targetOp = op ?? this.runningOpenerOp;
      if (targetOp) {
        targetOp.BeforeNavigateCancelled = true;
      }
      return false;
    }
    return true;
  }

  /**
   * Invalidates any in-flight async navigation operation (and any pending app switch) when the
   * user directly selects an existing workspace tab, invokes a shell shortcut, or navigates via
   * browser history, preventing a suspended opener or app switch from resuming afterward and
   * stealing focus back. Returns a staleness handle for callers that await app activation.
   */
  public CancelPendingNavigation(): { IsStale: () => boolean } {
    const op = this.beginNavigationOperation();
    return {
      IsStale: () => this.isOperationStale(op),
    };
  }

  /**
   * Starts a new top-level navigation operation, advancing the navigation sequence and aborting
   * any superseded in-flight async opener or redirect so stale completions can never win.
   */
  private beginNavigationOperation(externalSignal?: AbortSignal): NavigationOperation {
    const seq = (this.navigationSequence ?? 0) + 1;
    this.navigationSequence = seq;
    const prevOp = this.activeNavOp;
    const controller = new AbortController();
    const op: NavigationOperation = {
      Seq: seq,
      AbortController: controller,
      BeforeNavigateCancelled: false,
      ExternalSignal: externalSignal,
    };
    this.activeNavOp = op;
    if (!this.operationsBySignal) {
      this.operationsBySignal = new WeakMap<AbortSignal, NavigationOperation>();
    }
    this.operationsBySignal.set(controller.signal, op);
    // Abort the prior operation AFTER publishing `op` as current so any synchronous abort
    // listener that starts a newer navigation cleanly supersedes `op` instead of colliding on Seq.
    if (prevOp) {
      prevOp.AbortController.abort();
    }
    if (this.activeNavOp === op) {
      this.appManager?.CancelPendingAppSwitch?.();
    }
    return op;
  }

  private isOperationStale(op: NavigationOperation): boolean {
    return (
      op.AbortController.signal.aborted ||
      Boolean(op.ExternalSignal?.aborted) ||
      this.navigationSequence !== op.Seq
    );
  }

  /** Cached Home app ID (null means not found, undefined means not checked) */
  private _homeAppId: string | null | undefined = undefined;
  /** Cached Home app color */
  private _homeAppColor: string | null = null;

  constructor(
    private workspaceManager: WorkspaceStateManager,
    private appManager: ApplicationManager
  ) {
    this.setupGlobalShiftKeyDetection();
  }

  /** Exposes the injected ApplicationManager for resources resolving DriverClass targets. */
  public get AppManager(): ApplicationManager {
    return this.appManager;
  }

  /**
   * Get the neutral color used for system-wide resources (entities, views, dashboards)
   * Returns a light neutral gray
   * @deprecated Use getDefaultAppColor() for better UX with Home app integration
   */
  get ExplorerAppColor(): string {
    return NEUTRAL_APP_COLOR;
  }

  /**
   * Gets the default application ID for orphan resources.
   * Priority: Home app > Active app > SYSTEM_APP_ID
   *
   * This ensures orphan resources (entity records, dashboards, views opened directly)
   * are grouped under the Home app instead of being orphaned in the tab system.
   */
  private getDefaultApplicationId(): string {
    // Check cache first
    if (this._homeAppId !== undefined) {
      if (this._homeAppId !== null) {
        return this._homeAppId;
      }
      // Home app not found, check active app
      const activeApp = this.appManager.GetActiveApp();
      if (activeApp) {
        return activeApp.ID;
      }
      return SYSTEM_APP_ID;
    }

    // First time - look for Home app
    const homeApp = this.appManager.GetAppByName('Home');
    if (homeApp) {
      this._homeAppId = homeApp.ID;
      this._homeAppColor = homeApp.GetColor();
      return homeApp.ID;
    }

    // Cache that Home app doesn't exist
    this._homeAppId = null;

    // Fall back to currently active app
    const activeApp = this.appManager.GetActiveApp();
    if (activeApp) {
      return activeApp.ID;
    }

    // Last resort - system app ID
    return SYSTEM_APP_ID;
  }

  /**
   * Gets the default app color for orphan resources.
   * Returns Home app color if available, otherwise neutral gray.
   */
  private getDefaultAppColor(): string {
    // Ensure cache is populated
    this.getDefaultApplicationId();

    // If Home app exists, use its color
    if (this._homeAppColor) {
      return this._homeAppColor;
    }

    // Check active app
    const activeApp = this.appManager.GetActiveApp();
    if (activeApp) {
      return activeApp.GetColor();
    }

    // Fall back to neutral color
    return NEUTRAL_APP_COLOR;
  }

  /**
   * Clears the cached Home app info.
   * Call this if apps are reloaded or user logs out.
   */
  public ClearHomeAppCache(): void {
    this._homeAppId = undefined;
    this._homeAppColor = null;
  }

  /** @deprecated Use {@link ClearHomeAppCache}. */
  public clearHomeAppCache(): void {
    return this.ClearHomeAppCache();
  }

  // ════════════════════════════════════════════
  // Agent Context & Client Tools
  // ════════════════════════════════════════════

  /**
   * Observable stream of agent context updates from resource components.
   * The shell subscribes to this to update the ComponentCacheManager and
   * push changes to the chat overlay's AppContextSnapshot.DashboardContext.
   */
  public readonly AgentContextUpdated$ = new Subject<AgentContextUpdate>();

  /** The surface whose client tools the agent has, with those tools. Null while no attached surface registered any. */
  private agentTools: { Owner: BaseResourceComponent; Tools: AgentClientTools } | null = null;

  /**
   * The tools kept for each cached resource component whose tab is detached, keyed by the component the
   * cache manager tracks. {@link NotifyResourceReattached} replays them. A resource WRAPPER can be the
   * component cached and reattached while an inner child registered the tools (Data Explorer's wrapper
   * hosting its dashboard), so the key is the detaching component and the match is by tab.
   */
  private readonly agentToolsByDetachedResource = new Map<BaseResourceComponent, AgentClientTools>();

  /**
   * Cached resource components the shell has detached and not reattached since. Weak, so a
   * component the cache destroys without calling {@link ForgetResource} is not kept alive here.
   */
  private readonly detachedResources = new WeakSet<BaseResourceComponent>();

  /**
   * Emits each cached resource component as the shell reattaches it to a tab. A cached component
   * keeps its instance and runs no init on reattach, so one that publishes agent context listens
   * here to publish it again.
   */
  public readonly ResourceReattached$ = new Subject<BaseResourceComponent>();

  /**
   * Latest `AppContextSnapshot` published by the Explorer app shell.
   *
   * Why: any embedded `<mj-conversation-chat-area>` instance outside the
   * floating chat overlay (Form Builder cockpit, future domain dashboards
   * that pop their own AI pane) needs to feed the SAME context the overlay
   * does so the agent sees what app + view + dashboard state the user is
   * looking at. Without this, the agent only sees the embedder's narrow
   * `AdditionalContext` slice and treats the user as if they have no app
   * context at all — which is the bug we just fixed.
   *
   * `MJExplorerAppComponent` is the canonical publisher (it owns the
   * snapshot construction); consumers SUBSCRIBE and bind the value to
   * their chat-area's `[appContext]`. Non-Explorer apps (custom MJ apps
   * that don't include explorer-app at all) build their own snapshot via
   * `BuildAppContextSnapshot()` in `@memberjunction/ai-core-plus`.
   *
   * Initial value is `null`; the publisher emits the first real snapshot
   * after the active app + nav state resolve on bootstrap.
   */
  public readonly AppContextSnapshot$ = new BehaviorSubject<AppContextSnapshot | null>(null);

  /**
   * Push a fresh AppContextSnapshot. Called by MJExplorerAppComponent
   * after each (a) app/tab change, (b) `handleAgentContextUpdate`
   * merging in `AdditionalContext` from a dashboard. Idempotent — no
   * de-duplication; embedders should treat the stream as "the latest
   * value is canonical."
   */
  public PublishAppContextSnapshot(snapshot: AppContextSnapshot | null): void {
    this.AppContextSnapshot$.next(snapshot);
  }

  /**
   * Report the current agent-visible state from a resource component.
   * Call this whenever the dashboard's internal state changes (tab switch,
   * filter change, pipeline status change, drill-down, etc.).
   *
   * @param caller - Pass `this` from the calling component. Used to match
   *   against the ComponentCacheManager to identify which cached component
   *   this update belongs to.
   * @param context - Key-value pairs representing dashboard state the agent
   *   should know about. Each dashboard defines its own shape.
   */
  public SetAgentContext(caller: BaseResourceComponent, context: Record<string, unknown>): void {
    this.AgentContextUpdated$.next({ Caller: caller, AgentContext: context });
  }

  /**
   * Register the client tools available from a resource component.
   * Call this on component init and whenever the available tools change.
   * Tools are automatically unregistered when the component becomes inactive
   * (tab switch) and re-registered when it becomes active again.
   *
   * @param caller - Pass `this` from the calling component.
   * @param tools - Array of tool definitions with Name, Description,
   *   ParameterSchema (JSON Schema), and Handler function.
   */
  public SetAgentClientTools(caller: BaseResourceComponent, tools: Array<{
    Name: string;
    Description: string;
    ParameterSchema: Record<string, unknown>;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
  }>): void {
    // A registration from a component whose tab the user left waits for that tab's reattach, so it does
    // not replace the tools of the surface the user is looking at. The match is by identity only: a new
    // component in the tab of a detached one is the surface the user now sees, so its tools go through.
    if (this.agentToolsByDetachedResource.has(caller)) {
      this.agentToolsByDetachedResource.set(caller, tools);
      return;
    }
    this.agentTools = { Owner: caller, Tools: tools };
    this.AgentContextUpdated$.next({ Caller: caller, AgentClientTools: tools });
  }

  /**
   * Re-publish a cached resource component's tools when its tab is re-focused. Cached components keep
   * their Angular instance but do NOT re-run `ngAfterViewInit`, so they never re-register on reattach
   * — the shell calls this so the just-reactivated surface's tools become the agent's active set
   * again. Replays the set captured for this component at its last detach; replays nothing (lets a
   * fresh component register itself) when none was captured (e.g. a component's very first attach).
   * The reattach of a detached component sends an update with `Lifecycle: 'Reattached'` (with the
   * replayed tools, when there are any), so the shell can restore the context the surface reported
   * before its detach. Either way the component stops counting as detached and
   * {@link ResourceReattached$} emits it.
   */
  public NotifyResourceReattached(caller: BaseResourceComponent): void {
    const wasDetached = this.detachedResources.delete(caller);
    const tools = this.agentToolsByDetachedResource.get(caller);
    if (tools !== undefined) {
      this.agentToolsByDetachedResource.delete(caller);
      this.agentTools = { Owner: caller, Tools: tools };
      this.AgentContextUpdated$.next({ Caller: caller, AgentClientTools: tools, Lifecycle: 'Reattached' });
    } else if (wasDetached) {
      this.AgentContextUpdated$.next({ Caller: caller, Lifecycle: 'Reattached' });
    }
    this.ResourceReattached$.next(caller);
  }

  /**
   * True between {@link NotifyResourceDetached} and {@link NotifyResourceReattached} for this
   * component: its tab is not on screen, so it must not replace the agent context of the one that is.
   */
  public IsResourceDetached(caller: BaseResourceComponent): boolean {
    return this.detachedResources.has(caller);
  }

  /**
   * Clears the agent's client tools when the tab of the surface that registered them is detached (the user
   * navigated away), and keeps them for that tab's reattach, so the previous surface's tools are not offered
   * on the next surface. The detach of any other tab leaves the attached surface its tools. Every detach
   * carries `Lifecycle: 'Detached'`, so the shell can also clear the context the detached surface reported.
   * The match is by tab, so a wrapper component being the one cached and detached while an inner child
   * registered the tools (e.g. Data Explorer) still clears and later replays them.
   * The component counts as detached ({@link IsResourceDetached}) until it is reattached.
   */
  public NotifyResourceDetached(caller: BaseResourceComponent): void {
    this.detachedResources.add(caller);
    const current = this.agentTools;
    if (current && shareTab(current.Owner, caller)) {
      this.agentToolsByDetachedResource.set(caller, current.Tools);
      this.agentTools = null;
      this.AgentContextUpdated$.next({ Caller: caller, AgentClientTools: [], Lifecycle: 'Detached' });
      return;
    }
    this.AgentContextUpdated$.next({ Caller: caller, Lifecycle: 'Detached' });
  }

  /**
   * Drop a destroyed component's captured tools and detached mark (e.g. on LRU eviction), so
   * nothing here retains references to dead component instances.
   */
  public ForgetResource(caller: BaseResourceComponent): void {
    this.agentToolsByDetachedResource.delete(caller);
    this.detachedResources.delete(caller);
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  /**
   * Set up global keyboard event listeners to track shift key state
   */
  private setupGlobalShiftKeyDetection(): void {
    // Track shift key via mousedown events (capture phase) instead of keydown/keyup.
    // This is more reliable because:
    // 1. MouseEvent.shiftKey always reflects the actual modifier state at click time
    // 2. No risk of "stuck" state from missed keyup events (focus loss, tab switch, etc.)
    // 3. Navigation is always triggered by a click, so the shift state is read
    //    at exactly the right moment
    this.subscriptions.push(
      fromEvent<MouseEvent>(document, 'mousedown', { capture: true }).subscribe(event => {
        this.shiftKeyPressed = event.shiftKey;
      })
    );
  }

  /**
   * Get current shift key state
   */
  private isShiftPressed(): boolean {
    return this.shiftKeyPressed;
  }

  /**
   * Determine if a new tab should be forced based on options and shift key state.
   * Explicit `options.forceNewTab` always wins over {@link ShiftClickOpensNewTab}.
   */
  protected shouldForceNewTab(options?: NavigationOptions): boolean {
    // If forceNewTab is explicitly set, use that
    if (options?.forceNewTab !== undefined) {
      return options.forceNewTab;
    }

    // Respect the shell chrome policy opt-out (strict === false preserves default true for uninitialized mocks)
    if (this.ShiftClickOpensNewTab === false) {
      return false;
    }

    // Otherwise, use global shift key detection
    return this.isShiftPressed();
  }

  /**
   * Returns whether the caller should use OpenTabForced (force-new path) or
   * OpenTab (replace-temp path).
   *
   * Rule: only honor an explicit force-new request — from the user via
   * shift+click, or from the caller via `options.forceNewTab`. We deliberately
   * do NOT apply heuristics that auto-switch the workspace out of
   * single-resource mode on cross-resource navigation. A previous version of
   * this method tried to do that ("force new if single-resource + different
   * resource") and it caused a regression: every plain hyperlink click on a
   * record opened a new tab and dropped the user into multi-tab mode, even
   * though they didn't ask for it. That violated the principle that mode
   * transitions are user-driven (shift) or explicitly requested (options).
   *
   * If a particular caller really needs the parent context preserved when
   * creating/navigating to a child resource (e.g. "+New" on a related-entity
   * grid inside an open record), the caller should pass `forceNewTab: true`
   * in `NavigationOptions`. That keeps intent explicit at the call site
   * instead of buried in a global heuristic.
   */
  private handleSingleResourceModeTransition(forceNew: boolean, _newRequest: TabRequest): boolean {
    return forceNew;
  }

  /**
   * Check if a tab request matches an existing tab's resource
   */
  private isSameResource(tab: WorkspaceTab, request: TabRequest): boolean {
    // Different apps = different resources
    if (tab.applicationId !== request.ApplicationId) {
      return false;
    }

    // For resource-based tabs, compare resourceType and recordId
    if (request.Configuration?.resourceType) {
      const requestRecordId = request.ResourceRecordId || '';
      const tabRecordId = tab.resourceRecordId || '';
      return tab.configuration?.['resourceType'] === request.Configuration.resourceType &&
             tabRecordId === requestRecordId;
    }

    // For app nav items, compare appName and navItemName
    if (request.Configuration?.appName && request.Configuration?.navItemName) {
      return tab.configuration?.['appName'] === request.Configuration.appName &&
             tab.configuration?.['navItemName'] === request.Configuration.navItemName;
    }

    // Fallback to basic comparison
    return false;
  }

  /**
   * Open a navigation item within an app
   */
  public OpenNavItem(
    appId: string,
    navItem: NavItem,
    appColor: string,
    options?: NavigationOptions,
    kind: BeforeNavigateTargetKind = 'nav-item'
  ): string {
    const op = this.beginNavigationOperation();
    if (!options?.skipBeforeNavigate && !this.allowNavigation({
      Target: {
        Kind: kind,
        AppId: appId,
        NavItemName: navItem.Label,
        Label: navItem.Label,
        RecordId: navItem.RecordID,
        Options: options,
        Configuration: navItem.Configuration
      }
    }, op)) {
      return '';
    }
    if (this.isOperationStale(op)) {
      return '';
    }
    return this.openNavItemInternal(appId, navItem, appColor, options, op);
  }

  /** Shared implementation used by {@link OpenNavItem} and {@link OpenNavItemByName} so `BeforeNavigate$` fires once. */
  private openNavItemInternal(
    appId: string,
    navItem: NavItem,
    appColor: string,
    options?: NavigationOptions,
    parentOp?: NavigationOperation
  ): string {
    if (!parentOp) {
      this.beginNavigationOperation();
    }
    let forceNew = this.shouldForceNewTab(options);

    // Get the app to find its name
    const app = this.appManager.GetAppById(appId);
    const appName = app?.Name || '';

    // Dynamic nav items (e.g. orphan entity records) carry their original tab Configuration
    // and should NOT get navItemName stamped on them — that would cause buildResourceUrl
    // to produce a nav-item-style URL like /app/home/<label> instead of the correct
    // resource-type URL like /app/home/record/Entity/ID|...
    const isDynamic = (navItem as DynamicNavItem).isDynamic === true;

    const request: TabRequest = {
      ApplicationId: appId,
      Title: navItem.Label,
      ResourceRecordId: navItem.RecordID || '',  // Also store at top level for consistent tab matching
      Configuration: {
        route: navItem.Route,
        resourceType: navItem.ResourceType,
        driverClass: navItem.DriverClass,  // Pass through DriverClass for Custom resource type
        recordId: navItem.RecordID,
        appName: appName,  // Store app name for URL building
        appId: appId,
        ...(isDynamic ? {} : { navItemName: navItem.Label }),  // Only set for static nav items
        ...(navItem.Configuration || {})
      },
      IsPinned: options?.pinTab || false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    let tabId: string;
    if (forceNew) {
      // Always create a new tab
      tabId = this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      // Use existing OpenTab logic (may replace temporary tab)
      tabId = this.workspaceManager.OpenTab(request, appColor);
    }

    // Apply query params to the newly opened/activated tab if provided
    if (options?.queryParams) {
      this.applyQueryParamsToTab(tabId, options.queryParams);
    }

    return tabId;
  }

  /**
   * Open an entity record view. Behavior forks on the deployment's
   * record-open style (see record-open-style.ts):
   * - 'records' (default): the record ALWAYS opens as its own tab, assigned
   *   to the app the user is standing in (no Home reassignment, no nav flip).
   *   Re-opening a record that's already open focuses its existing tab,
   *   browser-style. The shell's Records pill + strip are the visible UI.
   * - 'classic': the original Home-first assignment and tab semantics.
   * Both styles capture the source-app trail into the tab configuration for
   * context UI and diagnostics.
   */
  public OpenEntityRecord(
    entityName: string,
    recordPkey: CompositeKey,
    options?: NavigationOptions
  ): string {
    const tabsMode = IsRecordTabsStyle();

    const activeApp = this.appManager.GetActiveApp();
    const appId = tabsMode && activeApp ? activeApp.ID : this.getDefaultApplicationId();
    const appColor = tabsMode && activeApp ? activeApp.GetColor() : this.getDefaultAppColor();

    const recordId = recordPkey.ToURLSegment();

    const op = this.beginNavigationOperation();

    if (!this.allowNavigation({
      Target: {
        Kind: 'entity-record',
        AppId: appId,
        EntityName: entityName,
        RecordId: recordId,
        Options: options
      }
    }, op)) {
      return '';
    }
    if (this.isOperationStale(op)) {
      return '';
    }

    // Bypass registered app openers when the caller explicitly requested an Entity Form
    // (ForceEntityForm: true) or the CodeGen standard form (formMode: 'standard').
    const bypassOpeners = Boolean(options?.ForceEntityForm || options?.formMode === 'standard');
    if (!bypassOpeners) {
      const openerOutcome = this.tryRegisteredEntityRecordOpeners(
        entityName,
        recordPkey,
        options,
        op,
        () => {
          this.openEntityRecordForm(entityName, recordPkey, recordId, tabsMode, appId, appColor, options, op);
        }
      );
      if (openerOutcome !== 'unhandled') {
        return '';
      }
    }

    return this.openEntityRecordForm(entityName, recordPkey, recordId, tabsMode, appId, appColor, options, op);
  }

  /**
   * Attempts registered {@link BaseEntityRecordOpener} handlers for `entityName` in descending
   * priority order. If an unloaded lazy chunk exists for this entity, it is loaded BEFORE
   * running even eager registrations so a higher-priority deferred opener can never be shadowed
   * by a lower-priority eager opener.
   *
   * - `'handled'`: a synchronous opener returned `true` (or `BeforeNavigate$` canceled navigation).
   * - `'pending'`: an async opener or lazy chunk load is in flight; `fallbackToEntityForm` runs
   *                only if all openers decline without cancellation and no newer navigation arrived.
   * - `'unhandled'`: no opener matched or all synchronous openers declined without cancellation.
   */
  private tryRegisteredEntityRecordOpeners(
    entityName: string,
    recordPkey: CompositeKey,
    options: NavigationOptions | undefined,
    op: NavigationOperation,
    fallbackToEntityForm: () => void
  ): 'handled' | 'pending' | 'unhandled' {
    const openerOptions: NavigationOptions = { ...options, CancelSignal: op.AbortController.signal };

    if (HasUnloadedLazyEntityRecordOpener(entityName)) {
      void this.loadLazyEntityRecordOpenersAndRun(
        entityName,
        recordPkey,
        openerOptions,
        op,
        fallbackToEntityForm
      );
      return 'pending';
    }

    const registrations = GetOrderedEntityRecordOpeners(entityName);
    if (registrations.length > 0) {
      return this.runEntityRecordOpenerChain(
        registrations,
        0,
        entityName,
        recordPkey,
        openerOptions,
        op,
        fallbackToEntityForm
      );
    }

    return 'unhandled';
  }

  /**
   * Runs `registrations` starting at `startIndex` synchronously while openers return plain booleans,
   * seamlessly switching to an async continuation if an opener returns a Promise.
   */
  private runEntityRecordOpenerChain(
    registrations: readonly ClassRegistration[],
    startIndex: number,
    entityName: string,
    recordPkey: CompositeKey,
    openerOptions: NavigationOptions,
    op: NavigationOperation,
    fallbackToEntityForm: () => void
  ): 'handled' | 'pending' | 'unhandled' {
    for (let i = startIndex; i < registrations.length; i++) {
      if (this.isOperationStale(op) || op.BeforeNavigateCancelled) {
        return 'handled';
      }
      const opener = this.instantiateEntityRecordOpener(registrations[i], entityName);
      if (!opener) {
        continue;
      }

      const prevRunningOp = this.runningOpenerOp;
      this.runningOpenerOp = op;
      try {
        if (typeof opener.CanOpen === 'function' && !opener.CanOpen(entityName, recordPkey, openerOptions)) {
          continue;
        }
        const result = opener.Open(this, entityName, recordPkey, openerOptions);
        if (result === true) {
          return 'handled';
        }
        if (result && typeof (result as Promise<boolean>).then === 'function') {
          void this.continueAsyncEntityRecordOpenerChain(
            result as Promise<boolean>,
            registrations,
            i + 1,
            entityName,
            recordPkey,
            openerOptions,
            op,
            fallbackToEntityForm
          );
          return 'pending';
        }
        if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
          // Destination navigation was explicitly canceled by BeforeNavigate$ or superseded: terminal stop.
          return 'handled';
        }
      } catch (error) {
        LogError(`NavigationService.OpenEntityRecord: opener failed for '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
        if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
          return 'handled';
        }
      } finally {
        this.runningOpenerOp = prevRunningOp;
      }
    }

    return 'unhandled';
  }

  private async continueAsyncEntityRecordOpenerChain(
    pendingResult: Promise<boolean>,
    registrations: readonly ClassRegistration[],
    nextIndex: number,
    entityName: string,
    recordPkey: CompositeKey,
    openerOptions: NavigationOptions,
    op: NavigationOperation,
    fallbackToEntityForm: () => void
  ): Promise<void> {
    try {
      const handled = await pendingResult;
      if (handled || op.BeforeNavigateCancelled || this.isOperationStale(op)) {
        return;
      }
    } catch (error) {
      LogError(`NavigationService.OpenEntityRecord: async opener failed for '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
      if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
        return;
      }
    }

    const terminal = await this.executeRemainingAsyncOpeners(
      registrations,
      nextIndex,
      entityName,
      recordPkey,
      openerOptions,
      op
    );
    if (terminal || op.BeforeNavigateCancelled || this.isOperationStale(op)) {
      return;
    }

    fallbackToEntityForm();
  }

  private async loadLazyEntityRecordOpenersAndRun(
    entityName: string,
    recordPkey: CompositeKey,
    openerOptions: NavigationOptions,
    op: NavigationOperation,
    fallbackToEntityForm: () => void
  ): Promise<void> {
    try {
      await LoadLazyEntityRecordOpener(entityName);
    } catch (error) {
      LogError(`NavigationService.OpenEntityRecord: lazy opener load failed for '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
    }

    if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
      return;
    }

    const registrations = GetOrderedEntityRecordOpeners(entityName);
    const terminal = await this.executeRemainingAsyncOpeners(
      registrations,
      0,
      entityName,
      recordPkey,
      openerOptions,
      op
    );
    if (terminal || op.BeforeNavigateCancelled || this.isOperationStale(op)) {
      return;
    }

    fallbackToEntityForm();
  }

  /**
   * Executes remaining openers asynchronously. Returns `true` when navigation was handled,
   * superseded by a newer navigation, or explicitly canceled via `BeforeNavigate$`.
   */
  private async executeRemainingAsyncOpeners(
    registrations: readonly ClassRegistration[],
    startIndex: number,
    entityName: string,
    recordPkey: CompositeKey,
    openerOptions: NavigationOptions,
    op: NavigationOperation
  ): Promise<boolean> {
    for (let i = startIndex; i < registrations.length; i++) {
      if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
        return true;
      }
      const opener = this.instantiateEntityRecordOpener(registrations[i], entityName);
      if (!opener) {
        continue;
      }
      let openPromiseOrValue: Promise<boolean> | boolean;
      const prevRunningOp = this.runningOpenerOp;
      this.runningOpenerOp = op;
      try {
        if (typeof opener.CanOpen === 'function' && !opener.CanOpen(entityName, recordPkey, openerOptions)) {
          continue;
        }
        openPromiseOrValue = opener.Open(this, entityName, recordPkey, openerOptions);
      } catch (error) {
        LogError(`NavigationService.OpenEntityRecord: opener failed for '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
        if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
          return true;
        }
        continue;
      } finally {
        this.runningOpenerOp = prevRunningOp;
      }

      try {
        const handled = await openPromiseOrValue;
        if (handled || op.BeforeNavigateCancelled || this.isOperationStale(op)) {
          return true;
        }
      } catch (error) {
        LogError(`NavigationService.OpenEntityRecord: opener failed for '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
        if (op.BeforeNavigateCancelled || this.isOperationStale(op)) {
          return true;
        }
      }
    }
    return false;
  }

  private instantiateEntityRecordOpener(
    registration: ClassRegistration,
    entityName: string
  ): BaseEntityRecordOpener | null {
    try {
      const OpenerCtor = registration.SubClass as new () => BaseEntityRecordOpener;
      return new OpenerCtor();
    } catch (error) {
      LogError(`NavigationService.OpenEntityRecord: failed to instantiate opener for '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Opens the standard Entity Form tab for `entityName` / `recordPkey` (after `BeforeNavigate$`
   * and any {@link BaseEntityRecordOpener} checks have already run).
   */
  private openEntityRecordForm(
    entityName: string,
    _recordPkey: CompositeKey,
    recordId: string,
    tabsMode: boolean,
    appId: string,
    appColor: string,
    options?: NavigationOptions,
    op?: NavigationOperation
  ): string {
    // Browser-style dedup: if this exact record is already open in a tab,
    // focus that tab instead of opening a second copy
    if (tabsMode) {
      const existing = this.findOpenRecordTab(entityName, recordId);
      if (existing) {
        // RE-CAPTURE the origin: re-opening means "I came from somewhere
        // NEW" — the crumb must point at where the user is standing for
        // THIS open, not wherever they were when the tab was first created
        // (possibly days ago, possibly under an older origin schema).
        this.refreshSourceContext(existing.id, options);
        // Before activation, so the URL synced for the focused tab already
        // carries them; the mounted record switches via OnQueryParamsChanged.
        if (options?.queryParams) {
          this.applyQueryParamsToTab(existing.id, options.queryParams);
        }
        this.applyFormMode(existing.id, options);
        // The activation assert applies to RE-opens too — the same-click
        // stale-stomp that motivated it for fresh opens is equally possible
        // here, and without it the symptom is maddening: opening a record
        // works the FIRST time and silently fails every time after.
        this.workspaceManager.SetActiveTab(existing.id);
        this.assertRecordActivation(existing.id, op);
        return existing.id;
      }
    }

    // Records style no longer forces a new tab unconditionally: a plain click
    // consumes the records region's temporary tab (preview-tab behavior), and
    // only shift — or an explicit forceNewTab, which is what finally makes
    // single-record's "Open in New Tab" do something — adds a second tab.
    // The region scoping below is what keeps a nav click from ever consuming
    // a record, which is the protection the old unconditional force provided.
    let forceNew = this.shouldForceNewTab(options);

    const md = options?.Provider ?? Metadata.Provider; // global-provider-ok: navigation service shell singleton resolves entity and cached record names using caller provider or global metadata cache
    const entityInfo = md?.EntityByName(entityName);
    const friendlyEntityName = entityInfo?.DisplayName || entityInfo?.Name || entityName;
    const compositeKey = typeof CompositeKey?.FromURLSegment === 'function' ? CompositeKey.FromURLSegment(entityInfo, recordId) : new CompositeKey();
    const cachedRecordName = md ? md.GetCachedRecordNameOnlyIfCached(entityName, compositeKey) : undefined;
    const keySource = compositeKey?.KeyValuePairs?.length ? compositeKey : recordId;
    const extractedKey = ExtractPrimaryKeyDisplayValue(keySource);
    const initialTitle = cachedRecordName
      ? FormatEntityRecordDisplayTitle(entityInfo, entityName, keySource, cachedRecordName)
      : IsRawUUIDString(extractedKey)
        ? FormatEntityRecordDisplayTitle(entityInfo, entityName, keySource, null)
        : friendlyEntityName;

    const request: TabRequest = {
      ApplicationId: appId,
      Title: initialTitle,
      Configuration: {
        resourceType: RECORDS_RESOURCE_TYPE,
        Entity: entityName,  // Must use 'Entity' (capital E) - expected by record-resource.component
        recordId: recordId,  // Also needed in Configuration for tab-container.component to populate ResourceRecordID
        ...this.resolveSourceContext(options)
      },
      ResourceRecordId: recordId,
      IsPinned: options?.pinTab || false,
      // Records style: this open belongs to the RECORDS temp-tab pool, so both
      // consumption and the pin cascade stay inside the region and the nav
      // tab's temp status is untouched (a pinned nav tab would force the main
      // tab bar visible on every nav page). Classic style keeps the single
      // 'main' pool.
      TempScope: tabsMode ? 'records' : 'main'
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    let tabId: string;
    if (forceNew) {
      tabId = this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      tabId = this.workspaceManager.OpenTab(request, appColor);
    }
    if (options?.queryParams) {
      this.applyQueryParamsToTab(tabId, options.queryParams);
    }
    this.applyFormMode(tabId, options);

    // If the friendly record name was not already in the LRU cache, fire-and-forget
    // an async lookup so the tab title upgrades smoothly once resolved without stalling tab open.
    if (!cachedRecordName && typeof md?.GetEntityRecordName === 'function') {
      md.GetEntityRecordName(entityName, compositeKey)
        .then(resolvedName => {
          const formattedTitle = resolvedName
            ? FormatEntityRecordDisplayTitle(entityInfo, entityName, keySource, resolvedName)
            : IsRawUUIDString(extractedKey)
              ? FormatEntityRecordDisplayTitle(entityInfo, entityName, keySource, null)
              : '';
          if (!formattedTitle || typeof this.workspaceManager?.GetTab !== 'function') {
            return;
          }
          const liveTab = this.workspaceManager.GetTab(tabId);
          // Only retitle if the tab STILL hosts this exact entity + record (a reused preview
          // tab in classic mode may have moved on to a different record or non-record page while
          // the async record-name lookup ran).
          if (liveTab && RecordTabShowsRecord(liveTab, { EntityName: entityName, RecordId: recordId })) {
            this.workspaceManager.UpdateTabTitle?.(tabId, formattedTitle);
          }
        })
        .catch(() => {
          // Non-fatal cache warm / tab retitle miss; initialTitle remains
        });
    }

    if (tabsMode) {
      this.assertRecordActivation(tabId, op);
    }

    return tabId;
  }

  /**
   * Opening a record means the record WINS the activation race — assert it
   * after the synchronous open flow settles. Surfaces that both emit a
   * record-open AND run their own internal navigation in the same click
   * (e.g. a grid row's select handler updating query params from a config
   * snapshot captured before the open) can otherwise stomp the activation
   * with stale state, leaving the tab open but never shown. Skipped when the
   * tab was closed in the meantime or a newer navigation operation superseded it.
   */
  private assertRecordActivation(tabId: string, op?: NavigationOperation): void {
    setTimeout(() => {
      if (op && this.isOperationStale(op)) {
        return;
      }
      const config = this.workspaceManager.GetConfiguration();
      if (config?.tabs.some(t => t.id === tabId) && config.activeTabId !== tabId) {
        this.workspaceManager.SetActiveTab(tabId);
      }
    }, 0);
  }

  /**
   * Find an already-open tab showing this exact record (records-style dedup). Matched through
   * RecordTabShowsRecord, not string equality: a tab opened from a URL keeps the URL's bare id
   * while `recordId` here is `ToURLSegment()` ("ID|<id>"), so an exact compare missed the open
   * tab and opened a second one for the same record.
   */
  private findOpenRecordTab(entityName: string, recordId: string): { id: string } | null {
    const config = this.workspaceManager.GetConfiguration();
    const match = config?.tabs.find(t => RecordTabShowsRecord(t, { EntityName: entityName, RecordId: recordId }));
    return match ? { id: match.id } : null;
  }

  /**
   * Overwrite a record tab's origin with a freshly-resolved one (the dedup
   * re-open path). All source keys are explicitly cleared first — a shallow
   * config merge would otherwise let fields from the OLD origin shape leak
   * through (e.g. a parent-record origin's sourceRecordEntity surviving a
   * re-open from a nav page, or pre-schema captures keeping stale labels).
   */
  private refreshSourceContext(tabId: string, options?: NavigationOptions): void {
    this.workspaceManager.UpdateTabConfiguration(tabId, {
      sourceAppId: undefined,
      sourceAppName: undefined,
      sourceNavLabel: undefined,
      sourceNavItemName: undefined,
      sourceTabId: undefined,
      sourceLabel: undefined,
      sourceQueryParams: undefined,
      sourceRecordEntity: undefined,
      sourceRecordId: undefined,
      // Clear the ancestor chain too — this is an explicit re-capture, and a
      // surviving chain would hand the crumb an origin from a previous open.
      sourceParentOrigin: undefined,
      ...this.resolveSourceContext(options)
    });
  }

  /**
   * Resolve the source context to stamp into a record tab's configuration.
   * Callers that are workspace tabs omit options.recordSource and get the
   * active app/tab snapshot; overlay surfaces pass their own context;
   * 'none' means no origin (no crumb).
   */
  private resolveSourceContext(options?: NavigationOptions, origin?: RecordTabOrigin): Record<string, unknown> {
    if (options?.recordSource === 'none') {
      return {};
    }
    if (options?.recordSource) {
      const src = options.recordSource;
      const context: Record<string, unknown> = {};
      if (src.sourceAppId) context['sourceAppId'] = src.sourceAppId;
      if (src.sourceAppName) context['sourceAppName'] = src.sourceAppName;
      if (src.sourceNavLabel) context['sourceNavLabel'] = src.sourceNavLabel;
      if (src.sourceTabId) context['sourceTabId'] = src.sourceTabId;
      if (src.sourceLabel) context['sourceLabel'] = src.sourceLabel;
      if (src.sourceQueryParams && Object.keys(src.sourceQueryParams).length > 0) {
        context['sourceQueryParams'] = src.sourceQueryParams;
      }
      if (src.sourceRecordEntity) context['sourceRecordEntity'] = src.sourceRecordEntity;
      if (src.sourceRecordId) context['sourceRecordId'] = src.sourceRecordId;
      // An explicit origin can carry an ancestor chain (ReturnToRecordSource
      // replays one). Dropping it here would re-lose the entry point on the
      // very navigation that exists to restore it.
      const chained = TruncateRecordOriginChain(src.sourceParentOrigin);
      if (chained) {
        context['sourceParentOrigin'] = chained;
      }
      return context;
    }
    return this.captureSourceContext(origin, options?.Provider);
  }

  /**
   * Snapshot of where the user was when the record was
   * opened — the source app and (when the active tab belongs to that app and
   * isn't itself a record) the nav page they were on. Rendered by the
   * breadcrumb strip as "App › Page › Record".
   */
  private captureSourceContext(origin?: RecordTabOrigin, provider?: IMetadataProvider | null): Record<string, unknown> {
    const activeApp = origin?.App ?? this.appManager.GetActiveApp();
    if (!activeApp) {
      return {};
    }
    const context: Record<string, unknown> = {
      sourceAppId: activeApp.ID,
      sourceAppName: activeApp.Name
    };
    const config = this.workspaceManager.GetConfiguration();
    const activeTab = origin?.Tab ?? config?.tabs.find(t => t.id === config.activeTabId);
    if (!activeTab || !UUIDsEqual(activeTab.applicationId, activeApp.ID) || !activeTab.title) {
      return context;
    }
    if (IsRecordsTabConfiguration(activeTab.configuration)) {
      // Opened from INSIDE another record → the crumb points at the PARENT
      // record (Matt's record→record design call). Identity, not just the
      // tab id, so the return survives tab closure (re-open via dedup).
      const parentEntity = activeTab.configuration?.['Entity'];
      const parentRecordId = activeTab.resourceRecordId || activeTab.configuration?.['recordId'];
      if (typeof parentEntity === 'string' && typeof parentRecordId === 'string' && parentRecordId) {
        context['sourceTabId'] = activeTab.id;
        const md = provider ?? Metadata.Provider; // global-provider-ok: navigation service shell singleton resolves parent entity and cached record names using caller provider or global metadata cache
        const parentEntityInfo = md?.EntityByName(parentEntity);
        const parentKey = typeof CompositeKey?.FromURLSegment === 'function' ? CompositeKey.FromURLSegment(parentEntityInfo, parentRecordId) : new CompositeKey();
        const cachedParentName = md ? md.GetCachedRecordNameOnlyIfCached(parentEntity, parentKey) : undefined;
        const fallbackParentLabel = parentEntityInfo?.DisplayName || parentEntityInfo?.Name || parentEntity;
        const sourceLabel = cachedParentName || (activeTab.title && !activeTab.title.includes(parentRecordId) ? activeTab.title : fallbackParentLabel);
        context['sourceLabel'] = sourceLabel;
        context['sourceRecordEntity'] = parentEntity;
        context['sourceRecordId'] = parentRecordId;
        // Carry the parent's OWN origin forward. Preview-tab replacement
        // consumes the parent's tab, so returning to it later re-opens rather
        // than reactivates — and a re-open would recapture the CHILD as the
        // origin. Keeping the chain is what lets the return restore the real
        // entry point instead of pointing the two records at each other.
        const parentOrigin = TruncateRecordOriginChain(GetRecordSourceContext(activeTab.configuration));
        if (parentOrigin) {
          context['sourceParentOrigin'] = parentOrigin;
        }
      }
      return context;
    }
    context['sourceNavLabel'] = activeTab.title;
    // Canonical nav identity alongside the display title: titles mutate
    // (Data Explorer renames its tab to the drilled entity), so the return
    // path verifies/resolves by navItemName and shows the label.
    const navItemName = activeTab.configuration?.['navItemName'];
    if (typeof navItemName === 'string' && navItemName.length > 0) {
      context['sourceNavItemName'] = navItemName;
    }
    // The exact tab, not just its label — the origin crumb's return path
    // prefers reactivating this tab (state intact) over re-resolving the
    // nav item by label.
    context['sourceTabId'] = activeTab.id;
    // Snapshot the tab's query params too: dashboards keep their DRILL-IN
    // state there (e.g. Data Explorer's entity section), and it can drift
    // or be stomped between open and return. The crumb restores the page
    // AS IT WAS, not just the tab.
    const queryParams = activeTab.configuration?.['queryParams'];
    if (queryParams && typeof queryParams === 'object' && Object.keys(queryParams).length > 0) {
      context['sourceQueryParams'] = { ...(queryParams as Record<string, string>) };
    }
    return context;
  }

  /**
   * Switch to an app's LANDING page — its default nav item in its BASE
   * state (drifted section params cleared, reset force-delivered so the
   * dashboard actually returns to its landing even if its state diverged).
   * The origin crumb's APP segment uses this: classic breadcrumb semantics,
   * each level goes to that level's home.
   */
  async SwitchToAppHome(appId: string): Promise<boolean> {
    const app = this.appManager.GetAllApps().find(a => UUIDsEqual(a.ID, appId));
    if (!app) {
      return false;
    }
    const op = this.beginNavigationOperation();
    const navItems = await app.GetNavItems();
    if (this.isOperationStale(op)) {
      return false;
    }
    const home = navItems.find(i => i.isDefault) ?? navItems[0];
    return this.SwitchToApp(appId, home?.Label, {}, {
      CancelSignal: op.AbortController.signal,
      ReplaceQueryParams: true,
      ForceQueryParamDelivery: true,
    });
  }

  /**
   * Go to the Home app's landing dashboard. Used where there is nowhere more
   * specific to return to — e.g. a record loaded straight from a URL is
   * deleted. Returns false when the deployment has no Home app (or the user
   * cannot see it), or when `BeforeNavigate$` cancels the switch.
   */
  async OpenHomeDashboard(): Promise<boolean> {
    const homeApp = this.appManager.GetAppByName('Home');
    if (!homeApp) {
      return false;
    }
    return this.SwitchToAppHome(homeApp.ID);
  }

  /**
   * Take the user back to where they were when a record was opened (the
   * origin crumb's click path). Fidelity ladder:
   * 1. The exact source tab, if it's still open — reactivate it with all its
   *    state (query params, scroll, cached component) intact.
   * 2. Otherwise re-resolve by app + nav label via SwitchToApp, which reuses
   *    a matching open tab or opens the nav item fresh.
   * No-ops when the context has no sourceAppId (capture was best-effort).
   */
  public async ReturnToRecordSource(origin: RecordSourceContext): Promise<void> {
    // Parent-RECORD origin (opened from inside another record): activate the
    // parent's tab while it still shows that record, else RE-OPEN the parent
    // — OpenEntityRecord's dedup makes the re-open land on (or recreate)
    // exactly that record. No app flip either way: record tabs live in the
    // records region regardless of app.
    if (origin.sourceRecordEntity && origin.sourceRecordId) {
      const config = this.workspaceManager.GetConfiguration();
      const sourceTab = origin.sourceTabId ? config?.tabs.find(t => t.id === origin.sourceTabId) : undefined;
      const stillParent = !!sourceTab &&
        IsRecordsTabConfiguration(sourceTab.configuration) &&
        sourceTab.configuration?.['Entity'] === origin.sourceRecordEntity &&
        sourceTab.resourceRecordId === origin.sourceRecordId;
      if (sourceTab && stillParent) {
        const op = this.beginNavigationOperation();
        if (!this.allowNavigation({
          Target: {
            Kind: 'entity-record',
            AppId: sourceTab.applicationId,
            EntityName: origin.sourceRecordEntity,
            RecordId: origin.sourceRecordId,
            Label: sourceTab.title
          }
        }, op) || this.isOperationStale(op)) {
          return;
        }
        this.workspaceManager.SetActiveTab(sourceTab.id);
        return;
      }
      const parentKey = new CompositeKey();
      parentKey.SimpleLoadFromURLSegment(origin.sourceRecordId);
      // RESTORE the parent's origin; do not let the re-open capture a fresh
      // one. Standing on the child at this moment, a capture would make the
      // child the parent's origin — the two records would point at each other
      // and the real entry point would be unreachable. 'none' when we have no
      // chain: a missing crumb beats a circular one.
      this.OpenEntityRecord(origin.sourceRecordEntity, parentKey, {
        recordSource: origin.sourceParentOrigin ?? 'none',
        ForceEntityForm: true,
      });
      return;
    }
    if (!origin.sourceAppId) {
      return;
    }
    if (origin.sourceTabId) {
      const config = this.workspaceManager.GetConfiguration();
      const sourceTab = config?.tabs.find(t => t.id === origin.sourceTabId);
      // Tab ids are NOT stable identities for nav pages: the temp-tab
      // replacement model (WorkspaceStateManager.OpenTab) reuses the same
      // tab id when the user navigates elsewhere — the captured id can now
      // hold a DIFFERENT page in a DIFFERENT app. Trust it only while the
      // tab still shows the captured page; otherwise fall through to
      // re-resolving by app + nav item below. Prefer navItemName for the
      // page check — TITLES MUTATE (Data Explorer renames its tab to the
      // drilled entity), and a mutated title must not disqualify the tab.
      const tabNavItemName = sourceTab?.configuration?.['navItemName'];
      const samePage = origin.sourceNavItemName && typeof tabNavItemName === 'string'
        ? tabNavItemName === origin.sourceNavItemName
        : (!origin.sourceNavLabel || sourceTab?.title === origin.sourceNavLabel);
      const stillSourcePage = !!sourceTab &&
        (!origin.sourceAppId || UUIDsEqual(sourceTab.applicationId, origin.sourceAppId)) &&
        samePage;
      if (sourceTab && stillSourcePage) {
        const op = this.beginNavigationOperation();
        if (!this.allowNavigation({
          Target: {
            Kind: 'nav-item',
            AppId: sourceTab.applicationId,
            NavItemName: origin.sourceNavItemName ?? origin.sourceNavLabel,
            Label: origin.sourceNavLabel ?? sourceTab.title,
            Options: origin.sourceQueryParams ? { queryParams: origin.sourceQueryParams } : undefined
          }
        }, op) || this.isOperationStale(op)) {
          return;
        }
        // Restore the tab's query params to the capture-time snapshot BEFORE
        // activating, so a cached resource component reattaches against the
        // right config (see SwitchToApp's queryParams doc). REPLACE
        // semantics: null out params the tab has gained since capture, then
        // lay the snapshot over — "back" means the page as it was, and
        // drill-in state (e.g. Data Explorer's entity section) lives here.
        const currentParams = (sourceTab.configuration?.['queryParams'] || {}) as Record<string, string>;
        const restore: Record<string, string | null> = {};
        for (const key of Object.keys(currentParams)) {
          restore[key] = null;
        }
        Object.assign(restore, origin.sourceQueryParams ?? {});
        if (Object.keys(restore).length > 0) {
          this.applyQueryParamsToTab(sourceTab.id, restore);
          if (this.isOperationStale(op)) {
            return;
          }
        }
        // FORCE delivery: the component's state may have drifted while its
        // last-delivered params already equal the snapshot — the reactive
        // path would drop the restore as a duplicate (crumb lands on the
        // dashboard's home instead of the captured section).
        if (origin.sourceQueryParams && Object.keys(origin.sourceQueryParams).length > 0) {
          this.NotifyQueryParamsChanged(sourceTab.id, origin.sourceQueryParams, true);
          if (this.isOperationStale(op)) {
            return;
          }
        }
        // Set the app context first so the shell's nav renders the right
        // app the moment the tab activates (activation alone would also
        // flip it, but explicit sequencing avoids a visible two-step).
        await this.appManager.SetActiveApp(sourceTab.applicationId);
        if (
          this.isOperationStale(op) ||
          !this.didAppActivate(sourceTab.applicationId) ||
          !this.verifyDestinationTabOwnership(sourceTab.id, sourceTab.applicationId)
        ) {
          return;
        }
        this.workspaceManager.SetActiveTab(sourceTab.id);
        return;
      }
    }
    // Re-resolve by the CANONICAL nav-item name when we have it — the label
    // is a display title that may have mutated into something SwitchToApp's
    // nav-item lookup can't match (e.g. a drilled entity name).
    // Passing ForceQueryParamDelivery lets SwitchToApp force-deliver the
    // snapshot synchronously onto the exact verified destination tab ID
    // without a post-await GetActiveTabId() race.
    const fallbackOp = this.beginNavigationOperation();
    await this.SwitchToApp(
      origin.sourceAppId,
      origin.sourceNavItemName ?? origin.sourceNavLabel,
      origin.sourceQueryParams,
      {
        CancelSignal: fallbackOp.AbortController.signal,
        ForceQueryParamDelivery: Boolean(origin.sourceQueryParams && Object.keys(origin.sourceQueryParams).length > 0),
      }
    );
  }

  /**
   * Open a view
   * Uses Home app if available, otherwise falls back to active app or system app
   */
  public OpenView(
    viewId: string,
    viewName: string,
    options?: NavigationOptions
  ): string {
    const appId = this.getDefaultApplicationId();
    const appColor = this.getDefaultAppColor();
    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'view',
        AppId: appId,
        RecordId: viewId,
        Label: viewName,
        Options: options
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }
    const hasExtraFilter = Boolean(options?.extraFilter);
    let forceNew = this.shouldForceNewTab(options) || hasExtraFilter;
    const title = hasExtraFilter && !viewName.includes('(Filtered)') ? `${viewName} (Filtered)` : viewName;

    const request: TabRequest = {
      ApplicationId: appId,
      Title: title,
      Configuration: {
        resourceType: 'MJ: User Views',
        viewId,
        ExtraFilter: options?.extraFilter,
        recordId: viewId  // Also needed in Configuration for tab-container.component to populate ResourceRecordID
      },
      ResourceRecordId: viewId,
      IsPinned: options?.pinTab || false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    if (forceNew) {
      return this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      return this.workspaceManager.OpenTab(request, appColor);
    }
  }

  /**
   * Open a dashboard in a tab of an application: `options.applicationId` when that application is
   * loaded, otherwise the default application (Home app if available, otherwise the active app or
   * system app). The workspace matches open tabs per application, so a tab that shows the same
   * dashboard in another application is not reused. A tab already open for the dashboard is
   * focused. Otherwise a plain open replaces the preview tab, so Back returns to the page it
   * showed, and a Shift-click or `options.forceNewTab` opens a separate tab.
   * `options.openInEditMode` asks the tab to enter edit mode (see
   * {@link TakeDashboardEditModeRequest}). The tab holds the request in its configuration, and
   * {@link DashboardEditModeRequested$} tells the component bound to the tab.
   */
  public OpenDashboard(
    dashboardId: string,
    dashboardName: string,
    options?: DashboardNavigationOptions
  ): string {
    const app = options?.applicationId ? this.appManager.GetAppById(options.applicationId) : undefined;
    const appId = app ? app.ID : this.getDefaultApplicationId();
    const appColor = app ? app.GetColor() : this.getDefaultAppColor();
    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'dashboard',
        AppId: appId,
        RecordId: dashboardId,
        Label: dashboardName,
        Options: options
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }
    let forceNew = this.shouldForceNewTab(options);

    const normalizedRecordKey = options?.recordKey !== undefined
      ? (options.recordKey && options.recordKey.trim().length > 0 ? options.recordKey.trim() : null)
      : undefined;

    const request: TabRequest = {
      ApplicationId: appId,
      Title: dashboardName,
      Configuration: {
        resourceType: 'Dashboards',
        dashboardId,
        recordId: dashboardId, // Also needed in Configuration for tab-container.component to populate ResourceRecordID
        ...(options?.openInEditMode ? { [DASHBOARD_EDIT_MODE_REQUEST_KEY]: true } : {}),
        ...(normalizedRecordKey ? { recordKey: normalizedRecordKey } : {}),
      },
      ResourceRecordId: dashboardId,
      IsPinned: options?.pinTab || false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    const tabId = forceNew ? this.workspaceManager.OpenTabForced(request, appColor) : this.workspaceManager.OpenTab(request, appColor);
    const mergedQueryParams: Record<string, string | null> = {
      ...(options?.queryParams ?? {}),
      ...(normalizedRecordKey !== undefined ? { recordKey: normalizedRecordKey } : {}),
    };
    if (normalizedRecordKey !== undefined) {
      this.workspaceManager.UpdateTabConfiguration(tabId, { recordKey: normalizedRecordKey ?? undefined });
      this.dashboardRecordKeyRequests.next({ TabId: tabId, DashboardId: dashboardId, RecordKey: normalizedRecordKey });
    }
    if (Object.keys(mergedQueryParams).length > 0) {
      this.applyQueryParamsToTab(tabId, mergedQueryParams);
    }
    if (options?.openInEditMode) {
      this.requestEditModeInOpenTab(tabId);
    }
    return tabId;
  }

  /** Persists a dashboard tab's active bound recordKey into its TabConfiguration so restores match the picker/URL. */
  public UpdateDashboardTabRecordKey(tabId: string | null | undefined, recordKey: string | null): void {
    const id = tabId?.trim();
    if (!id) return;
    const normalized = recordKey && recordKey.trim().length > 0 ? recordKey.trim() : undefined;
    this.workspaceManager.UpdateTabConfiguration(id, { recordKey: normalized });
  }

  /**
   * Emits the ID of the tab an {@link OpenDashboard} call with `openInEditMode` opened. The component
   * bound to the tab takes the request with {@link TakeDashboardEditModeRequest}.
   */
  public get DashboardEditModeRequested$(): Observable<string> {
    return this.dashboardEditModeRequests.asObservable();
  }

  /** Emits when OpenDashboard targets a dashboard tab with an explicit recordKey so reused open tabs switch records live. */
  public get DashboardRecordKeyRequested$(): Observable<{ TabId: string; DashboardId: string; RecordKey: string | null }> {
    return this.dashboardRecordKeyRequests.asObservable();
  }

  /**
   * Returns true when the tab shows the dashboard in the application and has an `openInEditMode`
   * request (see {@link OpenDashboard}), and removes that request from the tab, so only the first
   * call returns true. The dashboard tab calls this when its dashboard has loaded, when
   * {@link DashboardEditModeRequested$} names its tab, and when the tab container reattaches it to a
   * new tab. A restored or reloaded tab then opens for viewing. OpenTab can replace a preview tab in
   * place, so a cached component can still be bound to a tab that now shows another dashboard, or
   * the same dashboard in another application. That tab keeps its request for its own component.
   * @param dashboardId The dashboard the caller shows.
   * @param applicationId The application of the caller's tab.
   */
  public TakeDashboardEditModeRequest(tabId: string, dashboardId: string, applicationId: string): boolean {
    const tab = tabId ? this.workspaceManager.GetTab(tabId) : undefined;
    if (!tab || !this.holdsDashboardEditModeRequest(tab, dashboardId) || !UUIDsEqual(tab.applicationId, applicationId)) {
      return false;
    }
    this.workspaceManager.UpdateTabConfiguration(tabId, { [DASHBOARD_EDIT_MODE_REQUEST_KEY]: undefined });
    return true;
  }

  /** The dashboard a dashboard tab shows: its record, else the dashboard ID in its configuration. */
  private tabDashboardId(tab: WorkspaceTab): string {
    const configured = tab.configuration?.['dashboardId'];
    return tab.resourceRecordId || (typeof configured === 'string' ? configured : '');
  }

  /** True when the tab shows the dashboard and holds an edit-mode request. */
  private holdsDashboardEditModeRequest(tab: WorkspaceTab, dashboardId: string): boolean {
    return tab.configuration?.[DASHBOARD_EDIT_MODE_REQUEST_KEY] === true && UUIDsEqual(this.tabDashboardId(tab), dashboardId);
  }

  /**
   * Makes sure the tab holds the edit-mode request, and tells the component bound to the tab. A new
   * tab and a tab that OpenTab replaced or merged into already hold it; OpenTabForced leaves an open
   * tab's configuration alone. The event reaches a component that is already loaded (the
   * dashboard's open tab, or a cached component reattached to the replaced tab), which no load
   * would reach. A component that is still loading ignores it and takes the request when its
   * dashboard loads, and TakeDashboardEditModeRequest stops a stale component from taking it.
   */
  private requestEditModeInOpenTab(tabId: string): void {
    const tab = this.workspaceManager.GetTab(tabId);
    if (!tab) {
      return;
    }
    if (tab.configuration?.[DASHBOARD_EDIT_MODE_REQUEST_KEY] !== true) {
      this.workspaceManager.UpdateTabConfiguration(tabId, { [DASHBOARD_EDIT_MODE_REQUEST_KEY]: true });
    }
    this.dashboardEditModeRequests.next(tabId);
  }

  /**
   * Open an artifact
   * Artifacts are versioned content containers (reports, dashboards, UI components, etc.)
   * Uses Home app if available, otherwise falls back to active app or system app
   */
  public OpenArtifact(
    artifactId: string,
    artifactName?: string,
    options?: NavigationOptions
  ): string {
    const appId = this.getDefaultApplicationId();
    const appColor = this.getDefaultAppColor();
    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'artifact',
        AppId: appId,
        RecordId: artifactId,
        Label: artifactName,
        Options: options
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }
    let forceNew = this.shouldForceNewTab(options);

    // Dedup across open artifact tabs (case-insensitive UUID match) so deep-link
    // query params land synchronously on the existing tab before activation.
    if (!forceNew) {
      const existing = this.findOpenArtifactTab(artifactId);
      if (existing) {
        if (options?.queryParams) {
          this.applyQueryParamsToTab(existing.id, options.queryParams);
        }
        this.workspaceManager.SetActiveTab(existing.id);
        return existing.id;
      }
    }

    const request: TabRequest = {
      ApplicationId: appId,
      Title: artifactName || `Artifact - ${artifactId}`,
      Configuration: {
        resourceType: 'Artifacts',
        artifactId,
        recordId: artifactId  // Also needed in Configuration for tab-container.component to populate ResourceRecordID
      },
      ResourceRecordId: artifactId,
      IsPinned: options?.pinTab || false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    const tabId = forceNew
      ? this.workspaceManager.OpenTabForced(request, appColor)
      : this.workspaceManager.OpenTab(request, appColor);
    if (options?.queryParams) {
      this.applyQueryParamsToTab(tabId, options.queryParams);
    }
    return tabId;
  }

  /**
   * Find an already-open tab displaying the given artifact ID (case-insensitive UUID match).
   */
  private findOpenArtifactTab(artifactId: string): { id: string } | null {
    const config = this.workspaceManager.GetConfiguration?.();
    const match = config?.tabs.find(t => {
      const resType = (t.configuration?.['resourceType'] as string | undefined)?.trim().toLowerCase();
      if (resType !== 'artifacts') {
        return false;
      }
      const tabRecordId = t.resourceRecordId
        || (t.configuration?.['recordId'] as string | undefined)
        || (t.configuration?.['artifactId'] as string | undefined)
        || '';
      return UUIDsEqual(tabRecordId, artifactId);
    });
    return match ? { id: match.id } : null;
  }

  /**
   * Open a dynamic view
   * Dynamic views are entity-based views with custom filters, not saved views
   * Uses Home app if available, otherwise falls back to active app or system app
   */
  public OpenDynamicView(
    entityName: string,
    extraFilter?: string | PlatformSQL,
    options?: NavigationOptions
  ): string {
    const appId = this.getDefaultApplicationId();
    const appColor = this.getDefaultAppColor();
    const filterSuffix = extraFilter ? ' (Filtered)' : '';
    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'dynamic-view',
        AppId: appId,
        EntityName: entityName,
        Label: `${entityName}${filterSuffix}`,
        Options: options
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }
    let forceNew = this.shouldForceNewTab(options);
    const request: TabRequest = {
      ApplicationId: appId,
      Title: `${entityName}${filterSuffix}`,
      Configuration: {
        resourceType: 'MJ: User Views',
        Entity: entityName,
        ExtraFilter: extraFilter,
        AlternateBaseView: options?.alternateBaseView ?? undefined,
        isDynamic: true,
        recordId: 'dynamic'  // Special marker for dynamic views
      },
      ResourceRecordId: 'dynamic',
      IsPinned: options?.pinTab || false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    if (forceNew) {
      return this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      return this.workspaceManager.OpenTab(request, appColor);
    }
  }

  /**
   * Open a query
   * Uses Home app if available, otherwise falls back to active app or system app
   */
  public OpenQuery(
    queryId: string,
    queryName: string,
    options?: NavigationOptions
  ): string {
    const appId = this.getDefaultApplicationId();
    const appColor = this.getDefaultAppColor();
    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'query',
        AppId: appId,
        RecordId: queryId,
        Label: queryName,
        Options: options
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }
    const hasParams = Boolean(options?.parameters && Object.keys(options.parameters).length > 0);
    let forceNew = this.shouldForceNewTab(options) || hasParams;

    const request: TabRequest = {
      ApplicationId: appId,
      Title: queryName,
      Configuration: {
        resourceType: 'Queries',
        queryId,
        parameters: hasParams ? options!.parameters : undefined,
        recordId: queryId  // Also needed in Configuration for tab-container.component to populate ResourceRecordID
      },
      ResourceRecordId: queryId,
      IsPinned: options?.pinTab || false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    if (forceNew) {
      return this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      return this.workspaceManager.OpenTab(request, appColor);
    }
  }

  /**
   * Canonical drill-down navigation handler preserving full cross-platform `PlatformSQL` filters,
   * `SavedViewID + ExtraFilter` combinations, and bound `QueryID + Parameters`.
   */
  public OpenDrilldownTarget(
    event: DrilldownNavigateRequest,
    options?: NavigationOptions
  ): string {
    if (!event || !event.Options) {
      return '';
    }
    if (event.TargetKind === 'dashboard' && event.Options.DashboardID) {
      return this.OpenDashboard(
        event.Options.DashboardID,
        event.Options.DashboardName || event.Options.Label || 'Dashboard',
        {
          ...options,
          ...(event.Options.BoundRecordKey ? { recordKey: event.Options.BoundRecordKey } : {}),
        }
      );
    }
    if (event.TargetKind === 'query' && event.Options.QueryID) {
      return this.OpenQuery(
        event.Options.QueryID,
        event.Options.QueryName || event.Options.Label || 'Query',
        {
          ...options,
          ...(event.Options.Parameters ? { parameters: event.Options.Parameters } : {}),
        }
      );
    }
    if (event.TargetKind === 'view') {
      if (event.Options.SavedViewID) {
        return this.OpenView(
          event.Options.SavedViewID,
          event.Options.Label || event.Options.EntityName || 'View',
          {
            ...options,
            ...(event.Options.ExtraFilter ? { extraFilter: event.Options.ExtraFilter } : {}),
          }
        );
      }
      if (event.Options.EntityName) {
        return this.OpenDynamicView(
          event.Options.EntityName,
          event.Options.ExtraFilter,
          options
        );
      }
    }
    return '';
  }

  /**
   * The shell can mount a deep-linked resource before SetActiveApp finishes.
   * Resolve its owning app from the live workspace and the user's loaded apps.
   */
  private resolveRecordTabOrigin(tabId?: string): RecordTabOrigin | undefined {
    const tab = tabId ? this.workspaceManager.GetTab(tabId) : undefined;
    const app = tab && this.appManager.GetAppById(tab.applicationId);
    return tab && app ? { Tab: tab, App: app } : undefined;
  }

  /**
   * Open a creation form in the caller's app. Without a live source tab, keep
   * the usual records-style active app or classic Home-first assignment.
   */
  public OpenNewEntityRecord(
    entityName: string,
    options?: NewRecordNavigationOptions
  ): string {
    const tabsMode = IsRecordTabsStyle();
    const origin = this.resolveRecordTabOrigin(options?.SourceTabId);
    const app = origin?.App ?? (tabsMode ? this.appManager.GetActiveApp() : null);
    const appId = app?.ID ?? this.getDefaultApplicationId();
    const appColor = app ? app.GetColor() : this.getDefaultAppColor();

    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'new-entity-record',
        AppId: appId,
        EntityName: entityName,
        Options: options
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }

    // A NEW record keeps forcing its own tab under the records style: it is
    // unsaved work from the moment it opens, so it must never land on top of
    // a record the user is reading.
    let forceNew = tabsMode || this.shouldForceNewTab(options);

    const md = options?.Provider ?? Metadata.Provider; // global-provider-ok: navigation service shell singleton resolves entity name for new record tab using caller provider or global metadata cache
    const entityInfo = md?.EntityByName(entityName);
    const friendlyEntityName = entityInfo?.DisplayName || entityInfo?.Name || entityName;

    const request: TabRequest = {
      ApplicationId: appId,
      Title: `New ${friendlyEntityName}`,
      Configuration: {
        resourceType: RECORDS_RESOURCE_TYPE,
        Entity: entityName,  // Must use 'Entity' (capital E) - expected by record-resource.component
        recordId: '',        // Empty recordId indicates new record
        isNew: true,         // Flag to indicate this is a new record
        NewRecordValues: options?.newRecordValues,  // Pass through initial values if provided
        ...this.resolveSourceContext(options, origin)
      },
      ResourceRecordId: '',  // Empty for new records
      // Pinned under the records style so the region's preview replacement can
      // never consume it: an unsaved new record is exactly the tab that must
      // not vanish when the user clicks the next row in a grid. (VS Code holds
      // the same line — an untitled buffer is never a preview tab.)
      IsPinned: options?.pinTab || tabsMode,
      TempScope: tabsMode ? 'records' : 'main'
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    let tabId: string;
    if (forceNew) {
      tabId = this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      tabId = this.workspaceManager.OpenTab(request, appColor);
    }
    // The open may have focused an EXISTING new-record tab (forced opens and
    // classic OpenTab both dedup on entity + empty id) — often the dead-end
    // custom form the user is escaping. The param reaches it either way.
    this.applyFormMode(tabId, options);

    if (tabsMode) {
      this.assertRecordActivation(tabId, op);
    }

    return tabId;
  }

  /**
   * Land a standard-form request (MJ#4755) on the tab an open reached. The
   * mode lives ONLY in the tab's `form` query param: the shell mirrors it into
   * the URL, and BaseResourceComponent delivers it live to a mounted record —
   * including one on a tab that dedup focused rather than created. A plain
   * open leaves the tab's current mode alone.
   */
  private applyFormMode(tabId: string, options?: NavigationOptions): void {
    if (options?.formMode) {
      this.applyQueryParamsToTab(tabId, { [FORM_MODE_QUERY_PARAM]: options.formMode });
    }
  }

  /**
   * Open a universal search results tab for the given query.
   * This is the primary way to open search results from anywhere in the application.
   *
   * @param query The search query text
   * @param searchOptions Optional search-specific options (e.g., minRelevance, scopeIDs)
   * @param options Navigation options
   */
  public OpenSearch(
    query: string,
    searchOptions?: { minRelevance?: number; scopeIDs?: string[] },
    options?: NavigationOptions
  ): string {
    const appId = this.getDefaultApplicationId();
    const appColor = this.getDefaultAppColor();
    const op = this.beginNavigationOperation();
    if (!this.allowNavigation({
      Target: {
        Kind: 'search',
        AppId: appId,
        Label: query,
        Options: options,
        Configuration: searchOptions ? { ...searchOptions } : undefined
      }
    }, op) || this.isOperationStale(op)) {
      return '';
    }
    let forceNew = this.shouldForceNewTab(options);

    const config: Record<string, unknown> = {
      resourceType: 'Search Results',
      Query: query,
      SearchInput: query,
      recordId: `search-${query}`
    };
    if (searchOptions?.minRelevance != null) {
      config['MinRelevance'] = searchOptions.minRelevance;
    }
    if (searchOptions?.scopeIDs && searchOptions.scopeIDs.length > 0) {
      config['ScopeIDs'] = searchOptions.scopeIDs;
    }

    const request: TabRequest = {
      ApplicationId: appId,
      Title: `Search: ${query}`,
      Configuration: config,
      ResourceRecordId: `search-${query}`,
      IsPinned: false
    };

    // Handle transition from single-resource mode
    forceNew = this.handleSingleResourceModeTransition(forceNew, request);

    if (forceNew) {
      return this.workspaceManager.OpenTabForced(request, appColor);
    } else {
      return this.workspaceManager.OpenTab(request, appColor);
    }
  }

  /**
   * Navigate to a nav item by name within the current or specified application.
   * Allows passing additional configuration parameters to merge with the nav item's config.
   * This is useful for cross-resource navigation where a component needs to navigate
   * to another nav item with specific parameters (e.g., navigate to Conversations with a specific conversationId).
   *
   * @param navItemName The label/name of the nav item to navigate to
   * @param configuration Additional configuration to merge (e.g., conversationId, artifactId)
   * @param appId Optional app ID (defaults to current active app)
   * @param options Navigation options
   * @returns The tab ID if successful, null if nav item not found
   */
  public async OpenNavItemByName(
    navItemName: string,
    configuration?: Record<string, unknown>,
    appId?: string,
    options?: NavigationOptions
  ): Promise<string | null> {
    // Get app (use provided or current active)
    const targetAppId = appId || this.appManager.GetActiveApp()?.ID;
    if (!targetAppId) {
      return null;
    }

    const app = this.appManager.GetAppById(targetAppId);
    if (!app) {
      return null;
    }

    const op = this.beginNavigationOperation();

    // Find the nav item by name
    const navItems = await app.GetNavItems();
    if (this.isOperationStale(op)) {
      return null;
    }
    const navItem = FindNavItemByLabel(navItems, navItemName);
    if (!navItem) {
      return null;
    }

    // Create a merged nav item with additional configuration
    const mergedNavItem: NavItem = {
      ...navItem,
      Configuration: {
        ...(navItem.Configuration || {}),
        ...(configuration || {})
      }
    };

    if (!this.allowNavigation({
      Target: {
        Kind: 'nav-item-by-name',
        AppId: targetAppId,
        NavItemName: navItemName,
        Label: navItem.Label,
        RecordId: navItem.RecordID,
        Options: options,
        Configuration: mergedNavItem.Configuration
      }
    }, op) || this.isOperationStale(op)) {
      return null;
    }

    // Use internal helper so BeforeNavigate$ is emitted exactly once
    return this.openNavItemInternal(targetAppId, mergedNavItem, app.GetColor(), options, op);
  }

  /**
   * Switch to an application by ID.
   * This sets the app as active and either opens a specific nav item or creates a default tab.
   * If the requested nav item already has an open tab, switches to that tab instead of creating a new one.
   * A nav item the app no longer has, which moved to another app ({@link ResolveMovedNavItem}), opens in that
   * app with the same query params when the user has that app.
   * @param appId The application ID to switch to
   * @param navItemName Optional name of a nav item to open within the app. If provided, opens that nav item.
   * @param queryParams Optional query params to apply to the target tab. Applied SYNCHRONOUSLY once the
   *                    target tab is active — critical when navigating (e.g. from a Home pin) to an
   *                    app whose resource component is cached: the params must be in the tab config
   *                    BEFORE the tab-container reattaches the cached component, otherwise the cache
   *                    restores its own (stale) saved params and the navigation intent is lost.
   */
  /**
   * Returns the live nav-page tabs belonging to `appId` (excluding record tabs under records style).
   * Always call AFTER async boundaries so closed or moved tabs are never treated as live.
   */
  private getAppNavTabs(appId: string): WorkspaceTab[] {
    const rawTabs = this.workspaceManager.GetAppTabs(appId);
    const navTabs = IsRecordTabsStyle()
      ? rawTabs.filter(t => !IsRecordsTabConfiguration(t.configuration))
      : rawTabs;
    if (typeof this.workspaceManager.GetTab !== 'function') {
      return navTabs;
    }
    return navTabs.filter(t => {
      const live = this.workspaceManager.GetTab(t.id);
      return live != null && UUIDsEqual(live.applicationId, appId);
    });
  }

  /**
   * Verifies that `tabId` refers to a live tab owned by `appId` (when `GetTab` is supported).
   */
  private verifyDestinationTabOwnership(tabId: string | null | undefined, appId: string): boolean {
    if (!tabId) {
      return false;
    }
    if (typeof this.workspaceManager.GetTab !== 'function') {
      return true;
    }
    const live = this.workspaceManager.GetTab(tabId);
    return live != null && UUIDsEqual(live.applicationId, appId);
  }

  /**
   * Verifies that `appId` is still loaded/enabled and actually became active after `SetActiveApp(appId)`
   * (protecting against org-disable rollbacks or rejected activations during `OnActivate()`).
   */
  private didAppActivate(appId: string): boolean {
    const stillLoaded = this.appManager.GetAllApps().some(a => UUIDsEqual(a.ID, appId));
    if (!stillLoaded) {
      return false;
    }
    if (typeof this.appManager.GetActiveApp === 'function') {
      const activeApp = this.appManager.GetActiveApp();
      return activeApp != null && UUIDsEqual(activeApp.ID, appId);
    }
    return true;
  }

  /**
   * Force-delivers non-null query params to the exact verified destination tab when requested.
   */
  private forceDeliverQueryParams(
    targetTabId: string,
    queryParams: Record<string, string | null>,
    allowEmpty: boolean = false
  ): void {
    const nonNullParams: Record<string, string> = {};
    for (const [key, value] of Object.entries(queryParams)) {
      if (value !== null) {
        nonNullParams[key] = value;
      }
    }
    if (allowEmpty || Object.keys(nonNullParams).length > 0) {
      this.NotifyQueryParamsChanged(targetTabId, nonNullParams, true);
    }
  }

  async SwitchToApp(
    appId: string,
    navItemName?: string,
    queryParams?: Record<string, string | null>,
    switchOptions?: SwitchToAppOptions
  ): Promise<boolean> {
    if (switchOptions?.CancelSignal?.aborted) {
      return false;
    }
    const inheritedOp = switchOptions?.CancelSignal
      ? this.operationsBySignal?.get(switchOptions.CancelSignal)
      : this.runningOpenerOp;
    const op = inheritedOp ?? this.beginNavigationOperation(switchOptions?.CancelSignal);
    const externalSignal =
      switchOptions?.CancelSignal && switchOptions.CancelSignal !== op.AbortController.signal
        ? switchOptions.CancelSignal
        : undefined;
    if (externalSignal) {
      op.ExternalSignal = externalSignal;
    }
    if (this.isOperationStale(op)) {
      return false;
    }

    const onExternalAbort = (): void => {
      op.AbortController.abort();
      if (this.activeNavOp === op) {
        this.appManager?.CancelPendingAppSwitch?.();
      }
    };
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      return await this.executeSwitchToApp(op, appId, navItemName, queryParams, switchOptions);
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  private async executeSwitchToApp(
    op: NavigationOperation,
    appId: string,
    navItemName?: string,
    queryParams?: Record<string, string | null>,
    switchOptions?: SwitchToAppOptions
  ): Promise<boolean> {
    // Resolved before BeforeNavigate$/SetActiveApp, so the app the nav item moved from never activates
    // and BeforeNavigate$ fires once for the real destination.
    const incomingSection = typeof queryParams?.['section'] === 'string' ? queryParams['section'] : undefined;
    const moved = await this.resolveMovedNavItem(appId, navItemName, undefined, incomingSection);
    if (this.isOperationStale(op)) {
      return false;
    }
    if (moved) {
      if (!moved.TargetNavItem) {
        return false;
      }
      const mergedParams = moved.ToQueryParams
        ? { ...moved.ToQueryParams, ...(queryParams ?? {}) }
        : queryParams;
      return this.SwitchToApp(moved.AppId, moved.NavItemName, mergedParams, {
        ...switchOptions,
        CancelSignal: op.AbortController.signal,
      });
    }

    const app = this.appManager.GetAllApps().find(a => UUIDsEqual(a.ID, appId));

    // When an explicit nav item is required (e.g., direct chat App chips), verify that the nav
    // item exists on the target app BEFORE activating the app or firing BeforeNavigate$.
    let preflightNavItems: NavItem[] | undefined;
    if (navItemName && switchOptions?.RequireNavItemMatch) {
      if (!app) {
        return false;
      }
      preflightNavItems = await app.GetNavItems();
      if (this.isOperationStale(op)) {
        return false;
      }
      if (!FindNavItemByLabel(preflightNavItems, navItemName)) {
        return false;
      }
    }

    if (!this.allowNavigation({
      Target: {
        Kind: 'nav-item',
        AppId: appId,
        NavItemName: navItemName,
        Label: navItemName ?? app?.Name,
        Options: queryParams ? { queryParams } : undefined
      }
    }, op)) {
      return false;
    }

    if (!app || this.isOperationStale(op)) {
      return false;
    }

    // Preflight nav items (for non-strict named switches too) and default tab BEFORE SetActiveApp
    // so an abort/veto or null default tab during lookup never leaves activeApp diverged from the UI.
    if (navItemName && !preflightNavItems) {
      preflightNavItems = await app.GetNavItems();
      if (this.isOperationStale(op)) {
        return false;
      }
    }

    const willUseDefaultTab =
      (!navItemName || (preflightNavItems !== undefined && !FindNavItemByLabel(preflightNavItems, navItemName) && !switchOptions?.RequireNavItemMatch)) &&
      this.getAppNavTabs(appId).length === 0;
    let preflightDefaultTab: TabRequest | null | undefined;
    if (willUseDefaultTab) {
      preflightDefaultTab = await app.CreateDefaultTab();
      if (!preflightDefaultTab || this.isOperationStale(op)) {
        return false;
      }
    }

    const previousAppId = typeof this.appManager.GetActiveApp === 'function'
      ? this.appManager.GetActiveApp()?.ID
      : undefined;

    await this.appManager.SetActiveApp(appId);
    if (this.isOperationStale(op) || !this.didAppActivate(appId)) {
      return false;
    }

    const replaceQueryParams = switchOptions?.ReplaceQueryParams === true;
    const shouldApplyQueryParams = Boolean(
      queryParams && (Object.keys(queryParams).length > 0 || replaceQueryParams)
    );

    // If a specific nav item is requested
    if (navItemName) {
      const navItems = preflightNavItems ?? await app.GetNavItems();
      if (this.isOperationStale(op) || !this.didAppActivate(appId)) {
        return false;
      }
      const navItem = FindNavItemByLabel(navItems, navItemName);
      if (navItem) {
        // Re-read live app tabs AFTER awaiting GetNavItems so a tab closed mid-flight is never activated.
        const appTabs = this.getAppNavTabs(appId);

        // Check if there's already a tab for this nav item. Identity check
        // uses configuration.navItemName when the tab carries it — TITLES
        // LIE: same-driver nav switches reuse the live tab and can leave a
        // stale title behind (e.g. Data Explorer's tab titled "Data" while
        // its content and navItemName say "Dashboards"). Matching that
        // chimera by title activated the WRONG page instead of reopening
        // the requested nav item.
        const existingTab = appTabs.find(tab => {
          const tabNav = tab.configuration?.['navItemName'];
          if (typeof tabNav === 'string' && tabNav.length > 0) {
            return tabNav === navItem.Label;
          }
          return tab.title === navItem.Label ||
            (tab.configuration?.['route'] === navItem.Route && !!navItem.Route);
        });

        let targetTabId: string;
        if (existingTab && this.verifyDestinationTabOwnership(existingTab.id, appId)) {
          // Switch to existing verified tab
          this.workspaceManager.SetActiveTab(existingTab.id);
          targetTabId = existingTab.id;
        } else {
          // Open new tab for this nav item via internal path so BeforeNavigate$ emits once
          targetTabId = this.openNavItemInternal(appId, navItem, app.GetColor(), undefined, op);
        }

        if (this.isOperationStale(op) || !this.verifyDestinationTabOwnership(targetTabId, appId)) {
          return false;
        }

        // Apply the requested query params strictly to the verified destination tab —
        // synchronously, so they're present before a cached resource component reattaches.
        if (shouldApplyQueryParams && queryParams) {
          this.applyQueryParamsToTab(targetTabId, queryParams, replaceQueryParams);
          if (this.isOperationStale(op) || !this.verifyDestinationTabOwnership(targetTabId, appId)) {
            return false;
          }
          if (switchOptions?.ForceQueryParamDelivery) {
            this.forceDeliverQueryParams(targetTabId, queryParams, replaceQueryParams);
          }
        }
        return !this.isOperationStale(op);
      }
      if (switchOptions?.RequireNavItemMatch) {
        return false;
      }
      // Nav item not found and strict match not requested, fall through to default behavior
    }

    // Re-read live app tabs before selecting/creating default tab
    const appTabs = this.getAppNavTabs(appId);
    let targetTabId: string | null = null;
    if (appTabs.length === 0) {
      // Create default tab (reusing preflight result when already fetched)
      const tabRequest = preflightDefaultTab !== undefined ? preflightDefaultTab : await app.CreateDefaultTab();
      if (this.isOperationStale(op) || !this.didAppActivate(appId)) {
        return false;
      }
      if (!tabRequest) {
        // Restore previous active app so activeApp never diverges from the visible tab
        if (previousAppId && !UUIDsEqual(previousAppId, appId)) {
          await this.appManager.SetActiveApp(previousAppId);
        }
        return false;
      }
      targetTabId = this.workspaceManager.OpenTab(tabRequest, app.GetColor());
    } else {
      // App has tabs - switch to the first one (or active one if exists)
      const config = this.workspaceManager.GetConfiguration();
      const activeAppTab = appTabs.find(t => t.id === config?.activeTabId);
      if (activeAppTab) {
        targetTabId = activeAppTab.id;
      } else {
        // No active tab for this app, switch to first verified tab
        this.workspaceManager.SetActiveTab(appTabs[0].id);
        targetTabId = appTabs[0].id;
      }
    }

    if (this.isOperationStale(op) || !this.verifyDestinationTabOwnership(targetTabId, appId)) {
      return false;
    }

    // Apply requested query params strictly to the verified destination tab of `appId`.
    if (shouldApplyQueryParams && queryParams && targetTabId) {
      this.applyQueryParamsToTab(targetTabId, queryParams, replaceQueryParams);
      if (this.isOperationStale(op) || !this.verifyDestinationTabOwnership(targetTabId, appId)) {
        return false;
      }
      if (switchOptions?.ForceQueryParamDelivery) {
        this.forceDeliverQueryParams(targetTabId, queryParams, replaceQueryParams);
      }
    }
    return !this.isOperationStale(op);
  }

  /**
   * Centralized handler for inline Chat App Navigation chips (`OpenApp`).
   * Delegates to {@link SwitchToAppByNameOrID} with strict explicit nav-item matching and clean
   * query-param replacement, logs unexpected rejections, and surfaces a clear warning
   * notification when the target application or nav item is unavailable (while staying silent if
   * a `BeforeNavigate$` guard intentionally canceled this operation or a newer navigation
   * superseded it).
   */
  public async OpenAppFromChat(target: {
    AppNameOrID: string;
    NavItemName?: string;
    QueryParams?: Record<string, string>;
  }): Promise<boolean> {
    const appNameOrId = target?.AppNameOrID?.trim();
    if (!appNameOrId) {
      return false;
    }
    const navItemName = target.NavItemName?.trim() || undefined;
    const hasQueryParams = Boolean(target.QueryParams && Object.keys(target.QueryParams).length > 0);
    const op = this.beginNavigationOperation();
    try {
      const switched = await this.SwitchToAppByNameOrID(
        appNameOrId,
        navItemName,
        target.QueryParams,
        {
          CancelSignal: op.AbortController.signal,
          RequireNavItemMatch: Boolean(navItemName),
          ReplaceQueryParams: hasQueryParams,
        }
      );
      if (!switched && !op.BeforeNavigateCancelled && !this.isOperationStale(op)) {
        const displayTarget = navItemName ? `${appNameOrId} (${navItemName})` : appNameOrId;
        this.emitNavigationWarning(
          `Unable to open "${displayTarget}". The destination may be unavailable or restricted.`
        );
      }
      return switched;
    } catch (error) {
      LogError(`NavigationService.OpenAppFromChat('${appNameOrId}'): ${error instanceof Error ? error.message : String(error)}`);
      if (!op.BeforeNavigateCancelled && !this.isOperationStale(op)) {
        this.emitNavigationWarning(`Unable to open "${appNameOrId}".`);
      }
      return false;
    }
  }

  private emitNavigationWarning(message: string): void {
    const args: DisplaySimpleNotificationRequestData = {
      message,
      style: 'warning',
      DisplayDuration: 3500,
    };
    try {
      MJGlobal.Instance?.RaiseEvent?.({
        component: this,
        event: MJEventType.DisplaySimpleNotificationRequest,
        args,
      });
    } catch {
      // Non-fatal in minimal test harnesses without MJGlobal event bus
    }
  }

  /**
   * Switch to an application by either its UUID, display `Name`, or URL `Path` slug
   * (case-insensitive, with `-`/`_`/whitespace normalization fallback).
   *
   * Resolves the application through `ApplicationManager` and delegates to {@link SwitchToApp}.
   * Returns `false` when no matching application is available to the current user.
   */
  public async SwitchToAppByNameOrID(
    appNameOrId: string,
    navItemName?: string,
    queryParams?: Record<string, string | null>,
    switchOptions?: SwitchToAppOptions
  ): Promise<boolean> {
    const trimmed = appNameOrId?.trim();
    if (!trimmed) {
      return false;
    }

    const resolvedApp = this.resolveAppByNameOrId(trimmed);
    if (resolvedApp) {
      return switchOptions
        ? this.SwitchToApp(resolvedApp.ID, navItemName, queryParams, switchOptions)
        : this.SwitchToApp(resolvedApp.ID, navItemName, queryParams);
    }

    // Preserve retired-app redirect behavior when a caller passes a retired application UUID
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
      return switchOptions
        ? this.SwitchToApp(trimmed, navItemName, queryParams, switchOptions)
        : this.SwitchToApp(trimmed, navItemName, queryParams);
    }

    return false;
  }

  /**
   * Resolves a loaded {@link BaseApplication} by UUID, exact/case-insensitive Name,
   * URL Path, or normalized slug (`data-explorer` → `Data Explorer`).
   */
  private resolveAppByNameOrId(appNameOrId: string): BaseApplication | undefined {
    const lower = appNameOrId.toLowerCase();
    const normalizeSlug = (value: string | null | undefined): string =>
      String(value ?? '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normalizedNeedle = normalizeSlug(appNameOrId);

    const allApps = this.appManager.GetAllApps?.() ?? [];
    const byId = allApps.find(a => UUIDsEqual(a.ID, appNameOrId));
    if (byId) {
      return byId;
    }
    const byName = allApps.find(a => a.Name?.trim().toLowerCase() === lower);
    if (byName) {
      return byName;
    }
    const byPath = allApps.find(a => a.Path?.trim().toLowerCase() === lower);
    if (byPath) {
      return byPath;
    }
    const bySlug = allApps.find(
      a => normalizeSlug(a.Name) === normalizedNeedle || normalizeSlug(a.Path) === normalizedNeedle
    );
    if (bySlug) {
      return bySlug;
    }

    return (
      this.appManager.GetAppById?.(appNameOrId) ??
      this.appManager.GetAppByName?.(appNameOrId) ??
      this.appManager.GetAppByPath?.(appNameOrId)
    );
  }

  /**
   * The new app and nav item for a nav item the app no longer has ({@link ResolveMovedNavItem}); null when the nav
   * item did not move, the app still has it, or the user lacks the new app.
   */
  private async resolveMovedNavItem(
    appId: string,
    navItemName?: string,
    fallbackAppName?: string,
    section?: string
  ): Promise<MovedNavItemTarget | null> {
    const apps = this.appManager.GetAllApps();
    const activeApp = apps.find(a => UUIDsEqual(a.ID, appId));
    const appName = activeApp?.Name ?? fallbackAppName ?? this.findMetadataAppNameById(appId);
    if (!appName) {
      return null;
    }
    const resolved = navItemName
      ? await ResolveMovedNavItem(appName, navItemName, apps, undefined, section)
      : ResolveRetiredApplication(appName, apps);
    if (!resolved) {
      return null;
    }
    let targetNavItem: NavItem | undefined;
    try {
      const targetNavItems = await resolved.App.GetNavItems();
      const targetLabel = resolved.Move.ToNavItem.trim().toLowerCase();
      targetNavItem = targetNavItems.find(item => item.Label.trim().toLowerCase() === targetLabel);
    } catch {
      targetNavItem = undefined;
    }
    return {
      AppId: resolved.App.ID,
      AppName: resolved.App.Name,
      NavItemName: resolved.Move.ToNavItem,
      ToQueryParams: resolved.Move.ToQueryParams,
      TargetNavItem: targetNavItem,
    };
  }

  /** Resolves an application's Name from metadata (including retired Status='Deprecated' rows) by ID. */
  private findMetadataAppNameById(appId: string): string | undefined {
    try {
      const md = Metadata.Provider; // global-provider-ok: navigation service shell singleton resolves retired application name by ID from global metadata cache
      const hit = md?.Applications?.find(a => UUIDsEqual(a.ID, appId));
      return hit?.Name;
    } catch {
      return undefined;
    }
  }

  /** The retarget run in progress, if any. */
  private movedNavItemTabsRun: Promise<number> | null = null;

  /** The retarget run queued after the one in progress, shared by the calls made meanwhile. */
  private movedNavItemTabsQueuedRun: Promise<number> | null = null;

  /** The user's app list that the last retarget run read, as a key of its app IDs. */
  private movedNavItemTabsAppsKey: string | null = null;

  /**
   * Moves each saved tab of a moved nav item ({@link ResolveMovedNavItem}) to the new app's nav item, when the tab's
   * app no longer has the nav item and the user has the new app. The tab keeps its id, driver class and query params.
   * When the new app already has a tab for that nav item, the saved tab is closed instead, and the existing tab
   * becomes active if the saved tab was. Waits for the user's app list. Runs never overlap: a call made during a run
   * gets the one run after it, which every call made meanwhile shares.
   * @returns The number of saved tabs it moved or closed. A failure is logged and changes nothing.
   */
  public RetargetMovedNavItemTabs(): Promise<number> {
    if (this.movedNavItemTabsRun) {
      if (!this.movedNavItemTabsQueuedRun) {
        this.movedNavItemTabsQueuedRun = this.movedNavItemTabsRun.then(() => {
          this.movedNavItemTabsQueuedRun = null;
          return this.RetargetMovedNavItemTabs();
        });
      }
      return this.movedNavItemTabsQueuedRun;
    }
    const run = this.retargetMovedNavItemTabsOnce().finally(() => {
      this.movedNavItemTabsRun = null;
    });
    this.movedNavItemTabsRun = run;
    return run;
  }

  /**
   * Runs {@link RetargetMovedNavItemTabs} now, and again each time the user's app list changes while no app load is
   * in progress, for example when an app is installed during the session. Resolves after the first run.
   * @returns The subscription for the later runs. Unsubscribe it to stop them.
   */
  public async WatchMovedNavItemTabs(): Promise<Subscription> {
    await this.RetargetMovedNavItemTabs();
    return combineLatest([this.appManager.Applications, this.appManager.Loading])
      .pipe(filter(([, loading]) => !loading))
      .subscribe(([apps]) => {
        if (appListKey(apps) !== this.movedNavItemTabsAppsKey) {
          void this.RetargetMovedNavItemTabs();
        }
      });
  }

  /** One retarget run, after the user's app list is ready. Logs a failure and returns 0. */
  private async retargetMovedNavItemTabsOnce(): Promise<number> {
    try {
      await this.appManager.WhenReady();
      this.movedNavItemTabsAppsKey = appListKey(this.appManager.GetAllApps());
      return this.applyMovedNavItemTabs(await this.findMovedNavItemTabs());
    } catch (error) {
      LogError(`NavigationService.RetargetMovedNavItemTabs: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }

  /** The saved tabs of a nav item that moved, keyed by tab id. */
  private async findMovedNavItemTabs(): Promise<Map<string, MovedNavItemTab>> {
    const movedTabs = new Map<string, MovedNavItemTab>();
    for (const tab of this.workspaceManager.GetConfiguration()?.tabs ?? []) {
      const navItemName = tab.configuration?.['navItemName'];
      if (typeof navItemName !== 'string' || navItemName.length === 0) {
        continue;
      }
      const fallbackAppName = typeof tab.configuration?.['appName'] === 'string' ? tab.configuration['appName'] : undefined;
      const savedQp = tab.configuration?.['queryParams'] as Record<string, string> | undefined;
      const savedSection = typeof savedQp?.['section'] === 'string' ? savedQp['section'] : undefined;
      const target = await this.resolveMovedNavItem(tab.applicationId, navItemName, fallbackAppName, savedSection);
      if (target) {
        movedTabs.set(tab.id, { ApplicationId: tab.applicationId, NavItemName: navItemName, Target: target });
      }
    }
    return movedTabs;
  }

  /**
   * Writes the moved tabs into the current workspace and returns how many it moved or closed. A saved tab whose new
   * place already has a tab is closed, and that tab becomes active if the saved tab was. A tab whose app or nav item
   * changed after it was read stays as it is now.
   */
  private applyMovedNavItemTabs(movedTabs: Map<string, MovedNavItemTab>): number {
    const config = this.workspaceManager.GetConfiguration();
    if (!config || movedTabs.size === 0) {
      return 0;
    }
    let { tabs, activeTabId } = config;
    let changed = 0;
    for (const [tabId, moved] of movedTabs) {
      const tab = tabs.find(t => t.id === tabId);
      if (!tab || !this.isTabOfNavItem(tab, moved.ApplicationId, moved.NavItemName)) {
        continue;
      }
      if (!moved.Target.TargetNavItem) {
        // Destination nav item is unavailable to this user (e.g., filtered out by authorization):
        // drop the stale saved tab instead of keeping its former driver class.
        tabs = tabs.filter(t => t.id !== tabId);
        if (activeTabId === tabId) {
          activeTabId = tabs[0]?.id ?? null;
        }
        changed++;
        continue;
      }
      const existing = tabs.find(t => t.id !== tabId && this.isTabOfNavItem(t, moved.Target.AppId, moved.Target.NavItemName));
      if (existing) {
        tabs = tabs.filter(t => t.id !== tabId);
        activeTabId = activeTabId === tabId ? existing.id : activeTabId;
      } else {
        tabs = tabs.map(t => (t.id === tabId ? this.retargetTab(t, moved.Target) : t));
      }
      changed++;
    }
    if (changed > 0) {
      this.workspaceManager.UpdateConfiguration({ ...config, tabs, activeTabId });
    }
    return changed;
  }

  /** True when the tab belongs to the app and carries the nav item name. */
  private isTabOfNavItem(tab: WorkspaceTab, appId: string, navItemName: string): boolean {
    return UUIDsEqual(tab.applicationId, appId) && tab.configuration?.['navItemName'] === navItemName;
  }

  /**
   * Rewrites a saved tab to target its moved application and nav item, updating
   * resourceType, resourceRecordId, and driverClass from the target nav item when available.
   */
  private retargetTab(tab: WorkspaceTab, target: MovedNavItemTarget): WorkspaceTab {
    const existingQp = (tab.configuration?.['queryParams'] as Record<string, string> | undefined) ?? undefined;
    const mergedQp = target.ToQueryParams
      ? { ...target.ToQueryParams, ...(existingQp ?? {}) }
      : existingQp;
    const nextConfig: Record<string, unknown> = {
      ...tab.configuration,
      appId: target.AppId,
      appName: target.AppName,
      navItemName: target.NavItemName,
      ...(mergedQp ? { queryParams: mergedQp } : {}),
    };
    let nextRecordId = tab.resourceRecordId;
    if (target.TargetNavItem) {
      if (target.TargetNavItem.ResourceType) {
        nextConfig['resourceType'] = target.TargetNavItem.ResourceType;
      }
      if (target.TargetNavItem.RecordID) {
        nextRecordId = target.TargetNavItem.RecordID;
        delete nextConfig['driverClass'];
      } else if (target.TargetNavItem.DriverClass) {
        nextRecordId = '';
        nextConfig['driverClass'] = target.TargetNavItem.DriverClass;
      }
      if (target.TargetNavItem.Configuration) {
        Object.assign(nextConfig, target.TargetNavItem.Configuration);
      }
    }
    return {
      ...tab,
      applicationId: target.AppId,
      title: target.NavItemName,
      resourceRecordId: nextRecordId,
      configuration: nextConfig,
    };
  }

  /**
   * Update the query params for the currently active tab.
   * This updates the tab's configuration and triggers a URL sync via the shell's
   * workspace configuration subscription.
   *
   * 🚨 NEVER CALL THIS FROM A RESOURCE COMPONENT OR DASHBOARD. "The active tab" is whatever the
   * user is looking at right now, which is not necessarily the tab the caller lives in. A component
   * whose async work completes while it sits in a BACKGROUND tab will rewrite — and destroy — the
   * deep link of the tab the user is actually viewing. Components use
   * {@link BaseResourceComponent.UpdateQueryParams}, which routes to {@link UpdateTabQueryParams}
   * with their own tab id and refuses to write when they have none.
   *
   * This remains only for shell-level navigation code that is, by construction, acting on behalf of
   * the user's current tab (nothing in this repo does today).
   *
   * @deprecated Prefer {@link UpdateTabQueryParams} with an explicit tab id.
   *
   * Use this instead of directly calling router.navigate() to ensure proper
   * URL management that respects app-scoped routes.
   *
   * @param queryParams Object containing query param key-value pairs.
   *                    Use null values to remove a query param.
   * @example
   * // Add or update query params
   * navigationService.UpdateActiveTabQueryParams({ category: 'abc123', dashboard: 'xyz789' });
   *
   * // Remove a query param
   * navigationService.UpdateActiveTabQueryParams({ category: null });
   */
  UpdateActiveTabQueryParams(queryParams: Record<string, string | null>): void {
    const activeTabId = this.workspaceManager.GetActiveTabId();
    if (!activeTabId) {
      console.warn('NavigationService.UpdateActiveTabQueryParams: No active tab');
      return;
    }

    this.applyQueryParamsToTab(activeTabId, queryParams);
  }

  /**
   * Update query params for a specific tab, optionally only if the tab still hosts
   * the expected resource identity. This matters in single-resource mode where a
   * tab ID can be reused for a different resource while the previous component is
   * detached but still alive in the cache.
   */
  UpdateTabQueryParams(
    tabId: string,
    queryParams: Record<string, string | null>,
    guard?: TabQueryParamUpdateGuard
  ): boolean {
    const tab = this.workspaceManager.GetTab(tabId);
    if (!tab) {
      console.debug('NavigationService.UpdateTabQueryParams: Tab not found; ignoring stale query-param update:', tabId);
      return false;
    }

    if (guard && !this.tabMatchesQueryParamGuard(tab, guard)) {
      console.debug('NavigationService.UpdateTabQueryParams: Tab identity changed; ignoring stale query-param update:', {
        tabId,
        guard,
        current: {
          resourceType: tab.configuration?.['resourceType'],
          driverClass: tab.configuration?.['resourceTypeDriverClass'] || tab.configuration?.['driverClass'],
          recordId: tab.resourceRecordId || tab.configuration?.['recordId'],
          navItemName: tab.configuration?.['navItemName'],
          entity: tab.configuration?.['Entity'] || tab.configuration?.['entity']
        }
      });
      return false;
    }

    this.applyQueryParamsToTab(tabId, queryParams);
    return true;
  }

  /**
   * Notify subscribers that a resource component in a tab has completed loading.
   */
  public NotifyResourceLoaded(event: ResourceLoadedEvent): void {
    this.resourceLoaded$.next(event);
  }

  /**
   * Resolve a nav item within an application by stable `Key` first, then `DriverClass`.
   * Never matches by `Label`, since hosts may rename display labels.
   */
  public async FindNavItem(appId: string, keyOrDriverClass: string): Promise<NavItem | undefined> {
    if (!appId || !keyOrDriverClass) {
      return undefined;
    }
    const app =
      this.appManager.GetAppById(appId) ??
      this.appManager.GetAllApps().find(a => UUIDsEqual(a.ID, appId));
    if (!app) {
      return undefined;
    }
    const navItems = await app.GetNavItems();
    return (
      navItems.find(item => item.Key === keyOrDriverClass) ??
      navItems.find(item => item.DriverClass === keyOrDriverClass)
    );
  }

  /**
   * Notify subscribers that query params changed on a specific tab.
   * Called by the shell when back/forward navigation changes query params on the active tab.
   * The notification includes the tab ID so only the component in that tab reacts.
   */
  NotifyQueryParamsChanged(tabId: string, params: Record<string, string>, force = false): void {
    this.queryParamChanged$.next({ TabId: tabId, Params: params, Force: force });
  }

  /**
   * Reactively observe the query params for a specific tab.
   *
   * Backed by the workspace BehaviorSubject, so a subscriber receives the current
   * params *immediately* on subscribe AND every subsequent change — including the
   * deep-link params that the ResourceResolver merges into the tab configuration on
   * a cold/direct URL load.
   *
   * This is the race-free counterpart to {@link NotifyQueryParamsChanged} (a plain
   * Subject that drops events fired before a component has subscribed). A resource
   * component that mounts from workspace restoration can subscribe here and still
   * pick up its initial deep-link state regardless of whether the params landed in
   * the tab config before or after it mounted.
   *
   * With `owner`, the params arrive only while the tab shows that resource (see
   * {@link IsTabShowingResource}). A tab can be reused for another resource while the
   * owner stays alive in the component cache, still bound to the tab's ID. Consecutive
   * identical param emissions for the same visible owner are deduplicated, while
   * switching away to another resource (or temporarily removing the tab) and returning
   * re-emits the current params even when they are unchanged.
   *
   * Exception: when a visible owner previously had non-empty params and becomes visible
   * again with an empty `{}` object (a plain tab switch before the tab container restores
   * `savedQueryParams`), that transient empty emission is skipped so cached component
   * state is not reset. Returning with non-empty params still emits immediately, clearing
   * params while the owner remains visible still emits `{}`, and explicit resets still
   * flow through {@link SwitchToAppHome} (which calls {@link NotifyQueryParamsChanged}
   * with `force = true`). State is tracked per subscription via `scan` so observers do
   * not share it.
   */
  public ObserveTabQueryParams(tabId: string, owner?: ResourceData): Observable<Record<string, string>> {
    const initialState: TabQueryParamEmissionState = {
      prevShows: undefined,
      hadNonEmptyParams: false,
      emit: false,
      params: {}
    };
    return this.workspaceManager.Configuration.pipe(
      map((config): TabQueryParamSnapshot => {
        const tab = config?.tabs?.find(t => t.id === tabId);
        const shows = !owner || (!!tab && this.tabShowsResource(tab, owner));
        const params = (tab?.configuration?.['queryParams'] || {}) as Record<string, string>;
        return { shows, params };
      }),
      distinctUntilChanged((a, b) => a.shows === b.shows && this.shallowParamsEqual(a.params, b.params)),
      scan<TabQueryParamSnapshot, TabQueryParamEmissionState>(
        (state, next) => this.nextQueryParamEmissionState(state, next),
        initialState
      ),
      filter(state => state.emit),
      map(state => state.params)
    );
  }

  /**
   * Advances per-subscription visibility/params state for {@link ObserveTabQueryParams},
   * suppressing a transient empty `{}` placeholder when an owner that previously had
   * non-empty params becomes visible again.
   */
  private nextQueryParamEmissionState(
    state: TabQueryParamEmissionState,
    next: TabQueryParamSnapshot
  ): TabQueryParamEmissionState {
    const isEmpty = Object.keys(next.params).length === 0;
    const isReturning = next.shows && state.prevShows === false;
    const skipEmptyReturn = isReturning && isEmpty && state.hadNonEmptyParams;
    const emit = next.shows && !skipEmptyReturn;
    return {
      prevShows: next.shows,
      hadNonEmptyParams: emit ? !isEmpty : state.hadNonEmptyParams,
      emit,
      params: next.params
    };
  }

  /**
   * Emits whether `tabId` is the workspace's active (foreground) tab: the current value on subscribe, then on every
   * change. Plain RxJS over the workspace configuration, so it reaches cached/detached resource components too. A
   * resource that keeps live media mounted (e.g. a minimized meeting) uses it to stop acting on keyboard input while
   * another tab is in front.
   */
  public ObserveTabActive(tabId: string): Observable<boolean> {
    return this.workspaceManager.Configuration.pipe(
      map(config => !!tabId && config?.activeTabId === tabId),
      distinctUntilChanged()
    );
  }

  /**
   * True while the tab shows `owner`: the same app, resource type, driver class, entity and record as the
   * resource data the tab container gave the owner. The app, resource type, driver class and entity are
   * compared only when the owner has them; the record is always compared.
   */
  public IsTabShowingResource(tabId: string, owner: ResourceData): boolean {
    const tab = this.workspaceManager.GetTab(tabId);
    return !!tab && this.tabShowsResource(tab, owner);
  }

  /** The fields the tab container compares to decide that a tab's content changed. */
  private tabShowsResource(tab: WorkspaceTab, owner: ResourceData): boolean {
    const ownerConfig = (owner.Configuration ?? {}) as Record<string, unknown>;
    const tabConfig = tab.configuration ?? {};
    const sameText = (expected: unknown, actual: unknown, ignoreCase: boolean): boolean => {
      if (expected === undefined || expected === null || expected === '') {
        return true;
      }
      const expectedText = String(expected).trim();
      const actualText = actual == null ? '' : String(actual).trim();
      return ignoreCase ? expectedText.toLowerCase() === actualText.toLowerCase() : expectedText === actualText;
    };
    const ownerAppId = ownerConfig['applicationId'] as string | undefined;
    // Same precedence as the tab container uses for the owner's ResourceRecordID
    const tabRecordId = (tabConfig['recordId'] as string | undefined) || tab.resourceRecordId || '';
    return (!ownerAppId || UUIDsEqual(ownerAppId, tab.applicationId)) &&
      sameText(ownerConfig['resourceType'], tabConfig['resourceType'], true) &&
      sameText(ownerConfig['driverClass'], tabConfig['driverClass'], false) &&
      sameText(ownerConfig['Entity'], tabConfig['Entity'], true) &&
      String(owner.ResourceRecordID ?? '') === String(tabRecordId);
  }

  private shallowParamsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) {
      return false;
    }
    return keysA.every(key => a[key] === b[key]);
  }

  private tabMatchesQueryParamGuard(tab: { resourceRecordId?: string; configuration?: Record<string, unknown> }, guard: TabQueryParamUpdateGuard): boolean {
    const config = tab.configuration || {};
    const matches = (expected: string | null | undefined, actual: unknown, normalize = false): boolean => {
      if (expected === undefined || expected === null) {
        return true;
      }
      const expectedText = String(expected);
      const actualText = actual == null ? '' : String(actual);
      return normalize
        ? expectedText.trim().toLowerCase() === actualText.trim().toLowerCase()
        : expectedText === actualText;
    };

    const currentDriverClass = (config['resourceTypeDriverClass'] || config['driverClass']) as string | undefined;
    const { Entity: currentEntity, RecordId: currentRecordId } = this.recordIdentityOf(tab);

    // Resource type and entity names can vary by casing/metadata spelling; class names
    // and nav labels are canonical tab identity fields and stay exact-match. Record IDs
    // compare like UUIDs (UUIDsEqual: trimmed, case-insensitive — see
    // guides/UUID_COMPARISON_GUIDE.md): a save rewrites the component's id from
    // PrimaryKey.ToURLSegment() in the server's casing while the tab keeps the casing it
    // was opened with, and an exact match then dropped every later write (MJ#4755).
    //
    // The driver class is compared only when the TAB records one. Record tabs never
    // persist it, yet the tab container injects it into the component's
    // Data.Configuration — where the guard is built — so requiring a match would drop
    // every record resource's writes (MJ#4755). Identity is still held by resource
    // type, record, nav item and entity; a tab that records a DIFFERENT class still fails.
    return matches(guard.resourceType, config['resourceType'], true) &&
      (currentDriverClass == null || matches(guard.driverClass, currentDriverClass)) &&
      (guard.recordId == null || UUIDsEqual(guard.recordId, currentRecordId)) &&
      matches(guard.navItemName, config['navItemName']) &&
      matches(guard.entity, currentEntity, true);
  }

  /**
   * The record a tab hosts right now — entity and record id, read from the
   * live workspace — or null when the tab no longer exists. Lets a component
   * that may be cached (detached, tab id since reused) check it still owns
   * its tab before reacting to that tab's query params.
   */
  public GetTabRecordIdentity(tabId: string): { Entity: string | undefined; RecordId: string } | null {
    const tab = this.workspaceManager.GetTab(tabId);
    return tab ? this.recordIdentityOf(tab) : null;
  }

  /** Entity + record id from a tab, with the legacy key spellings. Shared by the write guard and {@link GetTabRecordIdentity}. */
  private recordIdentityOf(tab: { resourceRecordId?: string; configuration?: Record<string, unknown> }): { Entity: string | undefined; RecordId: string } {
    const config = tab.configuration || {};
    return {
      Entity: (config['Entity'] || config['entity']) as string | undefined,
      RecordId: tab.resourceRecordId || (config['recordId'] as string | undefined) || ''
    };
  }

  /**
   * Apply query params to a specific tab by ID.
   * By default merges with existing query params on the tab (null values remove keys).
   * When `replaceExisting` is `true`, replaces existing query params cleanly so stale view
   * state from a prior view (e.g. `view=calendar`) does not bleed into a direct chip navigation.
   */
  private applyQueryParamsToTab(
    tabId: string,
    queryParams: Record<string, string | null>,
    replaceExisting: boolean = false
  ): void {
    const tab = this.workspaceManager.GetTab(tabId);
    if (!tab) {
      console.warn('NavigationService.applyQueryParamsToTab: Tab not found:', tabId);
      return;
    }

    const mergedQueryParams: Record<string, string> = {};

    if (!replaceExisting) {
      // Start with existing params (excluding nulls)
      const existingQueryParams = (tab.configuration?.['queryParams'] || {}) as Record<string, string | null>;
      for (const [key, value] of Object.entries(existingQueryParams)) {
        if (value !== null) {
          mergedQueryParams[key] = value;
        }
      }
    }

    // Apply new params (null means remove)
    for (const [key, value] of Object.entries(queryParams)) {
      if (value === null) {
        delete mergedQueryParams[key];
      } else {
        mergedQueryParams[key] = value;
      }
    }

    // Update the tab configuration
    this.workspaceManager.UpdateTabConfiguration(tabId, {
      queryParams: Object.keys(mergedQueryParams).length > 0 ? mergedQueryParams : undefined
    });
  }
}

/** Internal per-operation state for navigation supersession and `BeforeNavigate$` attribution. */
interface NavigationOperation {
  readonly Seq: number;
  readonly AbortController: AbortController;
  BeforeNavigateCancelled: boolean;
  ExternalSignal?: AbortSignal;
}

/** The app and nav item that a moved nav item opens in. */
interface MovedNavItemTarget {
  AppId: string;
  AppName: string;
  NavItemName: string;
  ToQueryParams?: Record<string, string>;
  TargetNavItem?: NavItem;
}

/** A saved tab of a nav item that moved: the app and nav item it was read with, and where the nav item moved. */
interface MovedNavItemTab {
  ApplicationId: string;
  NavItemName: string;
  Target: MovedNavItemTarget;
}

/** A key for a list of apps that does not depend on the order of the list. */
function appListKey(apps: readonly { ID: string }[]): string {
  return apps.map(app => NormalizeUUID(app.ID)).sort().join(',');
}
