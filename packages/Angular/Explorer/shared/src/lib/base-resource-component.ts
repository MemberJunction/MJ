import { ChangeDetectorRef, Directive, OnInit, OnDestroy, Input, inject } from "@angular/core";
import { ReplaySubject, Subject, Subscription } from "rxjs";
import { filter, takeUntil } from "rxjs/operators";
import { BaseEntity, BaseEntityEvent, LogError } from "@memberjunction/core";
import { MJEventType, MJGlobal } from "@memberjunction/global";
import { BaseNavigationComponent } from "./base-navigation-component";
import { ResourceData } from "@memberjunction/core-entities";
import { NavigationService, TabQueryParamUpdateGuard } from "./navigation.service";

@Directive()
export abstract class BaseResourceComponent extends BaseNavigationComponent implements OnInit, OnDestroy {
    private _data: ResourceData = new ResourceData();
    private _suppressQueryParamSync = false;
    /** Stable key of the most recently delivered query params, used to de-duplicate
     *  delivery across the reactive (initial/deep-link) and popstate paths. */
    private _lastDeliveredParamsKey: string | null = null;
    /**
     * Emits once, then completes, when the component is destroyed. Pipe every subscription through
     * `takeUntil(this.destroy$)`.
     *
     * After destroy this is replaced by a notifier that has already fired (see {@link ngOnDestroy}),
     * so a `takeUntil(this.destroy$)` attached late — by an async `ngOnInit` that was still awaiting
     * its data when the tab closed — completes at once instead of living for the whole session.
     */
    protected destroy$ = new Subject<void>();
    protected navigationService = inject(NavigationService);
    /**
     * Optional: the tab container instantiates LIGHTWEIGHT throwaway instances
     * of resource components (via runInInjectionContext with an environment
     * injector) purely to call GetResourceDisplayName for background tab
     * titles. ChangeDetectorRef only exists in node injectors, so a required
     * inject() there throws NG0201 and silently kills every background title
     * resolution — tabs keep raw "Entity - ID|guid" titles until opened.
     */
    private changeDetectorRef = inject(ChangeDetectorRef, { optional: true });

    /**
     * Tab ID for query param notification scoping. Set by resource wrappers
     * that render child dashboards, so the child knows which tab it belongs to.
     * If not set, falls back to Data.Configuration.tabId.
     */
    @Input() ParentTabId: string | null = null;

    /**
     * Tab id this component was RE-HOMED to by a cache reattach. The
     * component cache keys on driver+record+app — NOT tab id — so a cached
     * component can be reattached to a different tab than it was born under.
     * Without rebinding, its query-param subscription listens to the DEAD
     * birth tab forever and every delivery to the live tab is lost (the
     * "crumb lands on the dashboard root after promote/demote" bug).
     */
    private reboundTabId: string | null = null;

    /** Handle for the reactive param subscription so RebindTabId can replace it */
    private reactiveParamSub: Subscription | null = null;

    public get Data(): ResourceData {
        return this._data;
    }
    public set Data(value: ResourceData) {
        this._data = value;
    }

    private _loadComplete: boolean = false;
    public get LoadComplete(): boolean {
        return this._loadComplete;
    }

    /**
     * Watchdog window: if a resource component hasn't called {@link NotifyLoadComplete} within this
     * time, we log a warning naming the offending class AND fail open — forcing NotifyLoadComplete
     * so the app loading screen (which blocks on that signal) is released. Without the fail-open, a
     * resource that never signals — because it errored, hung, or has its own `ngOnInit` that
     * bypasses BaseDashboard's guarded lifecycle — would hang the whole Explorer forever. This is
     * the safety net covering EVERY BaseResourceComponent subclass, not just BaseDashboard (whose
     * own try/finally already guarantees the signal on the normal path).
     */
    private static readonly LOAD_COMPLETE_WATCHDOG_MS = 15_000;
    private _loadCompleteWatchdog: ReturnType<typeof setTimeout> | null = null;

    private _loadStarted: boolean = false;
    public get LoadStarted(): boolean {
        return this._loadStarted;
    }


    private _loadCompleteEvent: any = null;
    public get LoadCompleteEvent(): any {
        return this._loadCompleteEvent
    }
    public set LoadCompleteEvent(value: any) {
        this._loadCompleteEvent = value;
    }

    private _loadStartedEvent: any = null;
    public get LoadStartedEvent(): any {
        return this._loadStartedEvent
    }
    public set LoadStartedEvent(value: any) {
        this._loadStartedEvent = value;
    }

    private _resourceRecordSavedEvent: any = null;
    public get ResourceRecordSavedEvent(): any {
        return this._resourceRecordSavedEvent
    }
    public set ResourceRecordSavedEvent(value: any) {
        this._resourceRecordSavedEvent = value;
    }

    private _resourceCloseRequestedEvent: (() => void) | null = null;
    public get ResourceCloseRequestedEvent(): (() => void) | null {
        return this._resourceCloseRequestedEvent;
    }
    public set ResourceCloseRequestedEvent(value: (() => void) | null) {
        this._resourceCloseRequestedEvent = value;
    }

    private _resourceEditModeChangedEvent: ((editing: boolean) => void) | null = null;
    /**
     * Wired by the tab container. `true` means the hosted form just entered edit
     * mode; the shell PROMOTES (pins) a records preview tab on that edge so the
     * record is never replaced by the next plain open — VS Code's
     * promote-on-modify. `false` is informational; promotion is sticky.
     */
    public get ResourceEditModeChangedEvent(): ((editing: boolean) => void) | null {
        return this._resourceEditModeChangedEvent;
    }
    public set ResourceEditModeChangedEvent(value: ((editing: boolean) => void) | null) {
        this._resourceEditModeChangedEvent = value;
    }

    private _displayNameChangedEvent: ((newName: string) => void) | null = null;
    public get DisplayNameChangedEvent(): ((newName: string) => void) | null {
        return this._displayNameChangedEvent;
    }
    public set DisplayNameChangedEvent(value: ((newName: string) => void) | null) {
        this._displayNameChangedEvent = value;
    }

    ngOnInit(): void {
        // Order matters: set up the popstate subscription first (a plain Subject — emits
        // nothing on subscribe), then the reactive initial-delivery subscription (backed by
        // a BehaviorSubject — emits the current params synchronously). This lets the initial
        // emission claim the 'deeplink' source before any later popstate event.
        this.setupQueryParamSubscription();
        this.setupInitialParamDelivery();
        this.setupReattachSubscription();

        // Start the NotifyLoadComplete watchdog (no-op once it fires or load completes).
        this._loadCompleteWatchdog = setTimeout(() => {
            if (!this._loadComplete) {
                // eslint-disable-next-line no-console
                console.warn(
                    `[LoadComplete WATCHDOG] ${this.constructor.name} has NOT called NotifyLoadComplete() ` +
                    `within ${BaseResourceComponent.LOAD_COMPLETE_WATCHDOG_MS / 1000}s — FAILING OPEN: forcing ` +
                    `load-complete to release the app loading screen. This resource either errored/hung without ` +
                    `signalling, or is simply still loading (a slow-but-healthy load re-signals harmlessly when ` +
                    `it finishes). If you are chasing a "stuck loading" report, start here. ` +
                    `(tabId=${this.getTabId() || 'n/a'})`
                );
                // Fail-open: the shell's loading screen blocks on NotifyLoadComplete. A subclass that
                // never calls it — one whose own ngOnInit bypasses BaseDashboard's guarded lifecycle,
                // or whose load genuinely hangs — would otherwise brick the whole Explorer. Force the
                // signal so no single resource can take down the shell. (Idempotent-safe: NotifyLoad
                // Complete is already called repeatedly on the normal path, e.g. every Refresh.)
                this.NotifyLoadComplete();
            }
        }, BaseResourceComponent.LOAD_COMPLETE_WATCHDOG_MS);
    }

    ngOnDestroy(): void {
        if (this._loadCompleteWatchdog) {
            clearTimeout(this._loadCompleteWatchdog);
            this._loadCompleteWatchdog = null;
        }
        this.destroy$.next();
        this.destroy$.complete();
        this.destroy$ = BaseResourceComponent.createFiredDestroyNotifier();
    }

    /**
     * A destroy notifier that has already emitted and completed, and replays that emission to every
     * later subscriber.
     *
     * `takeUntil` stops only when its notifier EMITS; a notifier that merely completed is ignored. A
     * plain `Subject` that was `next()`ed and `complete()`d before the `takeUntil` subscribed only
     * hands the late subscriber the completion, so the subscription never ends and pins the dead
     * component from whatever it subscribed to (a root service, the MJGlobal event bus, an engine).
     * Swapping this in after destroy closes that gap for every subclass, including those that
     * redeclare `destroy$` with their own `Subject`.
     */
    private static createFiredDestroyNotifier(): Subject<void> {
        const fired = new ReplaySubject<void>(1);
        fired.next();
        fired.complete();
        return fired;
    }

    // ========================================================================
    // Cache reattach
    // ========================================================================

    /** Lower-cased names of the entities {@link WatchEntities} registered. */
    private readonly watchedEntityNames = new Set<string>();
    /** The entity-event subscription {@link WatchEntities} opens on its first call. */
    private watchedEntitySub: Subscription | null = null;
    /** Set when a watched entity was saved or deleted since the last reattach. */
    private watchedEntitiesChanged = false;

    /**
     * Called each time the shell's component cache reattaches this component to a tab: the user
     * came back to a cached tab or nav item. A cached component keeps its instance and runs no init
     * on reattach, so data it loaded can be stale.
     *
     * The default calls {@link OnStaleOnReattach} once when an entity registered with
     * {@link WatchEntities} was saved or deleted since the last reattach, and does nothing
     * otherwise. Override it to reload on every return.
     */
    protected OnReattached(): void | Promise<void> {
        if (!this.watchedEntitiesChanged) {
            return;
        }
        this.watchedEntitiesChanged = false;
        return this.OnStaleOnReattach();
    }

    /**
     * Called on reattach when an entity registered with {@link WatchEntities} changed since the
     * last reattach. Reload what reads those entities here, then call {@link RefreshView}.
     * Default no-op.
     */
    protected OnStaleOnReattach(): void | Promise<void> {
        // nothing to reload by default
    }

    /**
     * Marks this component stale when a record of any of these entities is saved or deleted in this
     * browser, so the next reattach calls {@link OnStaleOnReattach}. Call it once from init with the
     * entities the component reads (for example `'MJ: Credentials'`); later calls add names.
     *
     * @param entityNames Entity names, with their `MJ: ` prefix where they have one.
     */
    protected WatchEntities(...entityNames: string[]): void {
        for (const name of entityNames) {
            const key = name?.trim().toLowerCase();
            if (key) {
                this.watchedEntityNames.add(key);
            }
        }
        if (this.watchedEntitySub) {
            return;
        }
        this.watchedEntitySub = MJGlobal.Instance.GetEventListener(false)
            .pipe(
                filter(event => event.event === MJEventType.ComponentEvent && event.eventCode === BaseEntity.BaseEventCode),
                filter(event => this.isWatchedEntityChange(event.args as BaseEntityEvent)),
                takeUntil(this.destroy$)
            )
            .subscribe(() => { this.watchedEntitiesChanged = true; });
    }

    /** True when the event is a completed save or delete of a watched entity. */
    private isWatchedEntityChange(entityEvent: BaseEntityEvent | null | undefined): boolean {
        if (!entityEvent || (entityEvent.type !== 'save' && entityEvent.type !== 'delete')) {
            return false;
        }
        const name = (entityEvent.baseEntity?.EntityInfo?.Name ?? entityEvent.entityName)?.trim().toLowerCase();
        return !!name && this.watchedEntityNames.has(name);
    }

    /** Internal: call {@link OnReattached} each time the cache reattaches this instance. */
    private setupReattachSubscription(): void {
        this.navigationService?.ResourceReattached$
            ?.pipe(
                filter(resource => resource === this),
                takeUntil(this.destroy$)
            )
            .subscribe(() => this.runReattachHook());
    }

    /** Runs {@link OnReattached}, logging a failure rather than breaking the reattach stream. */
    private async runReattachHook(): Promise<void> {
        try {
            await this.OnReattached();
        } catch (error) {
            LogError(`${this.constructor.name}.OnReattached failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Called by the framework when query params change from an external source
     * (browser back/forward, deep link navigation).
     * Override in subclasses to react to query param changes.
     * @param params The new query params from the URL
     * @param source 'popstate' for back/forward, 'deeplink' for external URL entry
     */
    protected OnQueryParamsChanged(params: Record<string, string>, source: 'popstate' | 'deeplink'): void {
        // Default no-op — override in subclasses
    }

    /**
     * Push query param changes to the URL. Creates a browser history entry.
     * Safe to call during OnQueryParamsChanged — auto-suppressed to prevent loops.
     *
     * The write is ALWAYS scoped to this component's own tab. A component that cannot
     * identify its tab does not write at all — see the guard below.
     */
    /**
     * When hosted inside a keep-alive container (such as Admin left-nav sections),
     * the host sets this to `false` while this section's view is detached so it
     * ignores URL query parameter updates belonging to other sibling sections.
     */
    public EmbeddedSectionActive = true;

    protected UpdateQueryParams(params: Record<string, string | null>): void {
        if (this._suppressQueryParamSync || this.EmbeddedSectionActive === false) return;
        const tabId = this.getTabId();
        if (!tabId) {
            // Deliberately NO fallback to "the active tab". The active tab is whatever the user is
            // looking at RIGHT NOW — which, for a background dashboard finishing an async load, is
            // somebody else's deep link. That fallback silently rewrote the visible tab's URL from an
            // invisible tab (a background Studio dashboard replacing a Review tab's ?id=…&tab=… with
            // its own ?section=… twelve seconds after the user navigated). A correctly scoped write
            // is already harmless from a background tab, so refusing here costs nothing and closes
            // the corruption entirely.
            //
            // Fix the HOST, not this guard: whoever renders a resource component must give it a tab
            // id — Data.Configuration.tabId (what the tab container sets) or the ParentTabId input
            // (what a wrapper rendering a child dashboard sets).
            LogError(
                `${this.constructor.name}.UpdateQueryParams: no tab id — query-param update DROPPED ` +
                `(params: ${Object.keys(params).join(', ') || 'none'}). The host rendering this component must set ` +
                `ParentTabId or Data.Configuration.tabId; writing to the active tab would corrupt whichever tab the user is viewing.`
            );
            return;
        }

        this.navigationService.UpdateTabQueryParams(tabId, params, this.getQueryParamUpdateGuard());
    }

    /**
     * Read current query params from tab configuration.
     * Use in initDashboard() / ngOnInit() to get initial URL state.
     */
    protected GetQueryParams(): Record<string, string> {
        return (this.Data?.Configuration?.['queryParams'] as Record<string, string>) || {};
    }

    /**
     * Internal: subscribe to NavigationService query param notifications.
     * Filters to only this component's tab to prevent cross-tab leakage, and to the
     * times that tab shows this component (see queryParamOwner).
     * This is the explicit back/forward (popstate) path.
     */
    private setupQueryParamSubscription(): void {
        this.navigationService.QueryParamChanged$
            .pipe(
                filter(event => {
                    const myTabId = this.getTabId();
                    if (myTabId && event.TabId !== myTabId) {
                        return false;
                    }
                    const owner = this.queryParamOwner;
                    return !owner || this.navigationService.IsTabShowingResource(event.TabId, owner);
                }),
                takeUntil(this.destroy$)
            )
            .subscribe(event => this.deliverQueryParams(event.Params, event.Force === true));
    }

    /**
     * The resource data this component's tab must show for the tab's query params to reach it: its own
     * Data when the tab container created it for the tab. A cached component stays bound to its tab's ID
     * after the tab is reused for another resource. A child that a host stamps with ParentTabId has none,
     * so it receives its host tab's params.
     */
    private get queryParamOwner(): ResourceData | undefined {
        return !this.ParentTabId && this.Data?.Configuration?.['tabId'] ? this.Data : undefined;
    }

    /**
     * Internal: reactively deliver this tab's query params from the workspace
     * BehaviorSubject. Because the source replays the current value on subscribe and
     * emits future changes, this delivers initial deep-link params even when the
     * component mounts (e.g. from workspace restoration) before the URL params have
     * been merged into the tab configuration — closing the cold-load race that the
     * popstate-only path could not.
     */
    private setupInitialParamDelivery(): void {
        const tabId = this.getTabId();
        if (!tabId) {
            return; // No tab scope (e.g. embedded usage) — nothing to observe.
        }
        this.reactiveParamSub?.unsubscribe();
        this.reactiveParamSub = this.navigationService.ObserveTabQueryParams(tabId, this.queryParamOwner)
            .pipe(takeUntil(this.destroy$))
            .subscribe(params => this.deliverQueryParams(params));
    }

    /**
     * Internal: funnel point for both the reactive and popstate paths. De-duplicates
     * identical deliveries (the two paths overlap on back/forward) and labels the first
     * meaningful delivery as a 'deeplink', subsequent ones as 'popstate'.
     */
    private deliverQueryParams(params: Record<string, string>, force = false): void {
        if (this.EmbeddedSectionActive === false) {
            return;
        }
        const key = this.queryParamsKey(params);
        // The duplicate guard assumes delivered params == applied state, but a
        // component's state can DRIFT after a delivery (internal navigation
        // whose write-back was suppressed or lost). Explicit restores (origin
        // crumb) pass force to reach OnQueryParamsChanged regardless.
        if (key === this._lastDeliveredParamsKey && !force) {
            return; // Already delivered these exact params.
        }
        const isInitial = this._lastDeliveredParamsKey === null;
        // Don't fire an initial no-op: a component entered without deep-link params has
        // nothing to apply. Leave _lastDeliveredParamsKey null so the first real params
        // (whenever they arrive) are still treated as the deep-link entry.
        // FORCED empties bypass this too: an explicit reset (SwitchToAppHome
        // returning a drifted dashboard to its landing) must reach
        // OnQueryParamsChanged even when nothing was ever delivered.
        if (isInitial && Object.keys(params).length === 0 && !force) {
            return;
        }
        this._lastDeliveredParamsKey = key;
        const source: 'popstate' | 'deeplink' = isInitial ? 'deeplink' : 'popstate';
        // try/finally ensures the suppression flag is always cleared, and the view is always
        // refreshed, even if OnQueryParamsChanged throws.
        this._suppressQueryParamSync = true;
        try {
            this.OnQueryParamsChanged(params, source);
        } finally {
            this._suppressQueryParamSync = false;
            // Query params arrive via RxJS (workspace stream / popstate), not via a template event —
            // state a subclass changed in OnQueryParamsChanged needs an explicit re-render request
            // for dynamically-attached views (see RefreshView). Inside `finally` so a subclass
            // override that throws still renders whatever partial state it applied before throwing.
            this.RefreshView();
        }
    }

    /** Stable, order-independent string key for a query param record. */
    private queryParamsKey(params: Record<string, string>): string {
        return Object.keys(params)
            .sort()
            .map(k => `${k}=${params[k]}`)
            .join('&');
    }

    /**
     * Get this component's tab ID. Checks ParentTabId input first (set by resource
     * wrappers for child dashboards), then falls back to Data.Configuration.tabId.
     */
    public getTabId(): string {
        return this.ParentTabId || this.reboundTabId || this.Data?.Configuration?.['tabId'] as string || '';
    }

    /**
     * Re-home this component to a different tab (cache reattach across tab
     * ids). Replaces the reactive param subscription with one bound to the
     * new tab and resets the duplicate-delivery key so the new tab's
     * CURRENT params apply as a fresh mount would — the replay-on-subscribe
     * delivers them immediately.
     */
    public RebindTabId(tabId: string): void {
        if (this.getTabId() === tabId) {
            return;
        }
        this.reboundTabId = tabId;
        this._lastDeliveredParamsKey = null;
        this.setupInitialParamDelivery();
        this.onTabIdRebound(tabId);
    }

    /**
     * Hook for a host that instantiates CHILD resource components: re-home them here.
     *
     * A host stamps its children with its tab id when it creates them, which is a SNAPSHOT. A cache
     * reattach moves the host to a different tab without recreating anything, so a child left
     * holding the birth tab's id would go on reading and — worse — writing that tab's params from
     * inside a tab it no longer belongs to. That is the same cross-tab corruption this class refuses
     * elsewhere, just arriving by a slower route, so the stamp has to move when the host does.
     *
     * Default is a no-op: a component with no children has nothing to re-home.
     */
    protected onTabIdRebound(_tabId: string): void {
        // no children by default
    }

    /**
     * Re-homes a child this component created to `tabId`.
     *
     * The `ParentTabId` stamp is cleared FIRST and deliberately: `getTabId()` prefers it over the
     * rebound id, so leaving the old stamp in place would make the child's own `RebindTabId` a
     * no-op — it early-returns when `getTabId()` already matches — and the child would keep
     * answering with the tab it was born in. Clearing it lets the rebind be the authority, and the
     * child re-delivers the NEW tab's current params exactly as a fresh mount would.
     */
    protected rehomeChildToTab(child: BaseResourceComponent | null | undefined, tabId: string): void {
        if (!child) {
            return;
        }
        child.ParentTabId = null;
        child.RebindTabId(tabId);
    }

    private getQueryParamUpdateGuard(): TabQueryParamUpdateGuard {
        const config = this.Data?.Configuration || {};
        return {
            resourceType: config['resourceType'] as string | undefined,
            driverClass: (config['resourceTypeDriverClass'] || config['driverClass']) as string | undefined,
            recordId: (this.Data?.ResourceRecordID || config['recordId']) as string | undefined,
            navItemName: config['navItemName'] as string | undefined,
            entity: (config['Entity'] || config['entity']) as string | undefined
        };
    }

    protected NotifyLoadComplete() {
        this._loadComplete = true;
        if (this._loadCompleteWatchdog) {
            clearTimeout(this._loadCompleteWatchdog);
            this._loadCompleteWatchdog = null;
        }
        if (this._loadCompleteEvent) {
            this._loadCompleteEvent();
        }
        // Load completion almost always follows async work (RunView/fetch continuations) that
        // Angular's tick will NOT pick up on its own for dynamically-attached views — re-render
        // must be requested explicitly. See RefreshView() for the full explanation.
        this.RefreshView();
    }

    protected NotifyLoadStarted() {
        this._loadStarted = true;
        if (this._loadStartedEvent) {
            this._loadStartedEvent();
        }
        this.RefreshView();
    }

    /**
     * Marks this component's view (and its ancestors) as needing change detection and schedules
     * a tick — the reliable way for a resource component to re-render after updating state from
     * async work (RunView/RunQuery continuations, timers, websocket pushes, RxJS subscriptions).
     *
     * WHY THIS EXISTS: the Explorer shell hosts resource components dynamically — `createComponent()`
     * + `ApplicationRef.attachView()` — because tab content mounts into Golden Layout / cached DOM
     * containers, not into an Angular template. Since Angular 18's change-detection scheduler
     * rework (Explorer is on Angular 21), `ApplicationRef.tick()` only refreshes attached views
     * that are FLAGGED dirty; a root-level attached view whose component mutates plain fields from
     * an async continuation is never flagged, so the view silently never re-renders — even though
     * the component uses default (non-OnPush) change detection (issue #3106).
     *
     * The framework calls this automatically from NotifyLoadStarted() / NotifyLoadComplete(), so
     * the standard load lifecycle re-renders without any subclass action. Call it yourself after
     * any LATER async state change that must reach the DOM outside those signals.
     */
    protected RefreshView(): void {
        // Null on lightweight non-view instances (background title resolution)
        this.changeDetectorRef?.markForCheck();
    }



    /**
     * Call this to notify the tab system that the resource's display name has changed.
     * The tab container will update the tab title and browser title accordingly.
     */
    protected NotifyDisplayNameChanged(newName: string): void {
        if (this._displayNameChangedEvent) {
            this._displayNameChangedEvent(newName);
        }
    }

    protected ResourceRecordSaved(resourceRecordEntity: BaseEntity) {
        // Use ToURLSegment, NOT ToString. ResourceRecordID is consumed by
        // EntityRecordResource.GetPrimaryKey → CompositeKey.LoadFromURLSegment, which
        // expects URL-segment format (e.g. "ID|<uuid>"). ToString produces "ID=<uuid>",
        // which LoadFromURLSegment treats as a raw value and double-prefixes —
        // breaking any code path that re-reads this field after save.
        this.Data.ResourceRecordID = resourceRecordEntity.PrimaryKey.ToURLSegment();
        if (this._resourceRecordSavedEvent) {
            this._resourceRecordSavedEvent(resourceRecordEntity);
        }
    }

    /**
     * Ask the host shell to close/dismiss this resource (typically: close the tab).
     * Called by subclasses that hosted a form that emitted a 'dismiss' navigation
     * event — most often, a brand-new record where the user clicked Discard. The
     * record was never saved, the form is empty, and leaving it open serves no
     * purpose. The tab-container listens for this and closes the workspace tab.
     */
    protected NotifyCloseRequested(): void {
        if (this._resourceCloseRequestedEvent) {
            this._resourceCloseRequestedEvent();
        }
    }

    /**
     * Tell the host shell the hosted form's edit mode changed. Subclasses that
     * host an editable form call this from the form's EditModeChanged output.
     */
    protected NotifyEditModeChanged(editing: boolean): void {
        if (this._resourceEditModeChangedEvent) {
            this._resourceEditModeChangedEvent(editing);
        }
    }

    /**
     * True when this resource holds in-progress user edits that a silent
     * replacement would destroy.
     *
     * Since #4345 the PRIMARY protection is promotion: the shell pins a records
     * preview tab on the `ResourceEditModeChangedEvent(true)` edge. This read
     * remains as the fallback the pool predicate consults for resources that
     * report edit state without raising that event, so such a tab still leaves
     * the consumption pool while editing.
     *
     * Default false: most resources are read-only surfaces with nothing to
     * lose. Resources that host an editable form override it.
     */
    public IsEditing(): boolean {
        return false;
    }

    abstract GetResourceDisplayName(data: ResourceData): Promise<string>

    abstract GetResourceIconClass(data: ResourceData): Promise<string>
}
