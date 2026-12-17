import {
    Directive,
    OnInit,
    OnDestroy,
    ChangeDetectorRef,
    ViewChild,
    ViewContainerRef,
    ComponentRef,
    Type,
    inject
} from '@angular/core';
import { BaseResourceComponent, BaseDashboard } from '@memberjunction/ng-shared';
import { MJGlobal } from '@memberjunction/global';
import { DashboardEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { MJLeftNavItem, MJLeftNavSection } from '@memberjunction/ng-ui-components';
import { take } from 'rxjs';

/** Persisted user preference shape for an Admin container's left rail. */
export interface AdminRailPreferences {
    Collapsed: boolean;
    Width: number;
}

/** A single sub-section inside an admin container's left-nav. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AdminSection {
    /** Stable identifier — used in the URL `?section=` deep-link. */
    id: string;
    /**
     * Former ids that still resolve to this section, so links, pins and restored tabs saved before
     * a section was renamed keep opening it.
     */
    aliases?: string[];
    label: string;
    icon: string;
    description: string;
    source: AdminSectionSource;
}

/**
 * How to resolve and instantiate the component for this sub-section.
 *
 * - `resource`: looks up `@RegisterClass(BaseResourceComponent, driverClass)` and renders it directly.
 * - `dashboard`: looks up the MJ Dashboard record by name, then renders its `DriverClass` via the
 *   BaseDashboard registry with a synthetic `{ dashboard }` config (mirrors the shell's flow for
 *   `ResourceType: "Dashboards"` nav items).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type AdminSectionSource =
    | { kind: 'resource'; driverClass: string }
    | { kind: 'dashboard'; dashboardName: string };

/**
 * Shared base for all Admin app container resources. Subclasses declare:
 *   - ContainerTitle / ContainerIcon / ContainerSubtitle
 *   - Sections[]
 *   - @RegisterClass(BaseResourceComponent, '...')
 *
 * The base handles: left-nav state, URL deep-linking via NavigationService,
 * dynamic component instantiation for both resource and dashboard sections,
 * teardown on switch.
 */
@Directive()
export abstract class BaseAdminContainerComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    /** Default desktop rail width in pixels. */
    public static readonly DEFAULT_RAIL_WIDTH_PX = 240; // standard MJLeftNav desktop rail width
    /** Minimum desktop rail width in pixels when resized. */
    public static readonly MIN_RAIL_WIDTH_PX = 180; // minimum readable rail width for icon + label
    /** Maximum desktop rail width in pixels when resized. */
    public static readonly MAX_RAIL_WIDTH_PX = 420; // maximum rail width so main workspace retains usable space

    public abstract readonly ContainerTitle: string;
    public abstract readonly ContainerIcon: string;
    public abstract readonly ContainerSubtitle: string;
    public abstract readonly Sections: AdminSection[];

    @ViewChild('contentHost', { read: ViewContainerRef, static: true })
    protected contentHost!: ViewContainerRef;

    public ActiveSection = '';
    public LoadError: string | null = null;
    public IsLoading = false;

    /** Whether the left navigation rail is collapsed to its icon-only strip. */
    public RailCollapsed = false;
    /** Current expanded width of the left navigation rail in pixels. */
    public RailWidth = BaseAdminContainerComponent.DEFAULT_RAIL_WIDTH_PX;

    public get DefaultRailWidth(): number {
        return BaseAdminContainerComponent.DEFAULT_RAIL_WIDTH_PX;
    }

    public get MinRailWidth(): number {
        return BaseAdminContainerComponent.MIN_RAIL_WIDTH_PX;
    }

    public get MaxRailWidth(): number {
        return BaseAdminContainerComponent.MAX_RAIL_WIDTH_PX;
    }

    /**
     * Per-container UserInfoEngine setting key so each Admin container
     * (Data & Schema, Identity & Access, Monitoring, Developer Tools,
     * Bulk Operations) persists its own collapsed state and rail width.
     */
    protected get RailSettingsKey(): string {
        const slug = this.ContainerTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        return `mj.admin.${slug || 'container'}.leftRail.v1`;
    }

    /**
     * Cache of section.id → ComponentRef. Once a sub-section is rendered we
     * keep its component alive across switches by detaching + reattaching the
     * view (instead of destroying + recreating). This preserves state — Event
     * Monitor's captured events, GraphQL Console's history, query inputs,
     * scroll position, etc. — and avoids expensive re-init.
     */
    protected cache = new Map<string, ComponentRef<unknown>>();

    /**
     * A cache reattach moves this container to another tab without recreating the section components
     * inside it, so every cached child's tab stamp has to move with it — not just the visible one.
     * A detached section is exactly the case this matters for: it is invisible, it still holds a
     * subscription, and left on its birth tab it would read and write that tab's params from inside
     * a tab it no longer belongs to.
     */
    protected override onTabIdRebound(tabId: string): void {
        for (const ref of this.cache.values()) {
            this.rehomeChildToTab(ref.instance as BaseResourceComponent | undefined, tabId);
        }
    }
    protected currentSectionId: string | null = null;

    protected readonly cdr = inject(ChangeDetectorRef);

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.loadRailPreferences();

        // super.ngOnInit() delivers a deep link's params through OnQueryParamsChanged before they
        // are merged into the tab configuration, so when a restored tab is reopened from a link,
        // GetQueryParams() still holds the restored section. A section the deep link already chose wins.
        const requested = this.ActiveSection || this.GetQueryParams()['section'];
        if (!this.ActiveSection) {
            const initial = this.findSection(requested)?.id ?? this.Sections[0]?.id ?? '';
            const target = this.findSection(initial);
            if (target) {
                await this.selectSection(target, /*syncUrl*/ false);
                // A link that used a former id (an alias) is rewritten to the section's current id.
                if (requested && requested !== target.id && this.findSection(requested) === target) {
                    this.UpdateQueryParams({ section: target.id });
                }
            }
        }

        if (!requested && this.ActiveSection) {
            this.UpdateQueryParams({ section: this.ActiveSection });
        }

        this.NotifyLoadComplete();
    }

    public override ngOnDestroy(): void {
        for (const ref of this.cache.values()) {
            try { ref.destroy(); } catch { /* ignore */ }
        }
        this.cache.clear();
        this.currentSectionId = null;
        super.ngOnDestroy();
    }

    public override async GetResourceDisplayName(): Promise<string> { return this.ContainerTitle; }
    public override async GetResourceIconClass(): Promise<string> { return this.ContainerIcon; }

    /**
     * Single-section view of `Sections` shaped for `<mj-left-nav>`. AdminSection
     * already has the required id / label / icon / description fields, so it's
     * structurally compatible with MJLeftNavItem.
     */
    public get NavSections(): MJLeftNavSection[] {
        return [{ items: this.Sections }];
    }

    /**
     * Human-readable label of the active section, for the page header. The section id is a URL
     * token (`app-roles`) and never shown to the user; an unknown id yields an empty string.
     */
    public get ActiveSectionLabel(): string {
        return this.findSection(this.ActiveSection)?.label ?? '';
    }

    /** Adapter from `<mj-left-nav>`'s ItemClicked event back to `selectSection`. */
    public OnNavItemClicked(item: MJLeftNavItem): void {
        const section = this.Sections.find(s => s.id === item.id);
        if (section) {
            void this.OnSectionClick(section);
        }
    }

    /** Updates collapsed state when the user toggles the left rail and persists via UserInfoEngine. */
    public OnRailCollapsedChange(collapsed: boolean): void {
        this.RailCollapsed = collapsed;
        this.persistRailPreferences();
        this.cdr.markForCheck();
    }

    /** Live width update while dragging the resize handle (persisted on drag end). */
    public OnRailWidthChange(width: number): void {
        this.RailWidth = this.clampRailWidth(width);
        this.cdr.markForCheck();
    }

    /** Finalized width update on drag end, keyboard resize, or double-click reset — persisted via UserInfoEngine. */
    public OnRailWidthChangeEnd(width: number): void {
        this.RailWidth = this.clampRailWidth(width);
        this.persistRailPreferences();
        this.cdr.markForCheck();
    }

    /** Called by the framework on browser back/forward + deep-link entry. */
    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const section = params['section'];
        if (!section || section === this.ActiveSection) return;
        const target = this.findSection(section);
        if (target) {
            void this.selectSection(target, /*syncUrl*/ false);
        }
    }

    public async OnSectionClick(section: AdminSection): Promise<void> {
        if (section.id === this.ActiveSection) return;
        await this.selectSection(section, /*syncUrl*/ true);
    }

    // ---------- protected ----------

    private async selectSection(section: AdminSection, syncUrl: boolean): Promise<void> {
        // Guard against duplicate calls for the same section. Without this,
        // ngOnInit's own GetQueryParams read races with the workspace stream's
        // synchronous replay through OnQueryParamsChanged on first mount —
        // both call selectSection with the same target, both reach
        // createComponent, and two instances of the sub-page end up mounted
        // in the contentHost. OnSectionClick + OnQueryParamsChanged each
        // guard their own call site, but defense-in-depth here covers any
        // future caller (and the ngOnInit ↔ stream-replay race specifically).
        if (section.id === this.ActiveSection) {
            return;
        }
        this.ActiveSection = section.id;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();

        if (syncUrl) {
            this.UpdateQueryParams(this.buildSectionSwitchParams(section.id));
        }

        try {
            await this.renderSection(section);
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    /**
     * Query params for a user-initiated section switch: the new `section`, plus a removal (`null`)
     * for every other key the tab currently carries. The params a section writes (Security Center's
     * `entity`, for example) describe that section's state only; carried over they would mislabel
     * the next section's URL and be re-applied by whichever section reads a key of the same name.
     * Deep-link entry and back/forward never come through here, so their params are kept intact.
     */
    private buildSectionSwitchParams(sectionId: string): Record<string, string | null> {
        const params: Record<string, string | null> = { section: sectionId };
        for (const key of Object.keys(this.currentTabQueryParams())) {
            if (key !== 'section') {
                params[key] = null;
            }
        }
        return params;
    }

    /**
     * Every query param the tab carries right now. The live workspace state is authoritative (the
     * sections write their params there directly); the resource data's snapshot fills in when the
     * tab cannot be observed. The workspace stream replays its current value on subscribe, so the
     * read is synchronous.
     */
    private currentTabQueryParams(): Record<string, string> {
        let live: Record<string, string> = {};
        const tabId = this.getTabId();
        if (tabId) {
            this.navigationService.ObserveTabQueryParams(tabId).pipe(take(1)).subscribe(params => { live = params; });
        }
        return { ...this.GetQueryParams(), ...live };
    }

    private async renderSection(section: AdminSection): Promise<void> {
        // Detach (don't destroy) the currently visible sub-component so it
        // stays alive in memory with its state intact.
        this.detachCurrent();

        // Reattach if cached
        const cached = this.cache.get(section.id);
        if (cached) {
            this.contentHost.insert(cached.hostView);
            this.currentSectionId = section.id;
            this.keepOnlyActiveSectionAttached();
            return;
        }

        // Otherwise, create fresh
        const ref = section.source.kind === 'resource'
            ? await this.createResourceRef(section.source.driverClass)
            : await this.createDashboardRef(section.source.dashboardName);

        if (ref) {
            this.cache.set(section.id, ref);
            this.currentSectionId = section.id;
        }
        this.keepOnlyActiveSectionAttached();
    }

    /**
     * Creating a section awaits engine loads, so two selections can overlap — a deep link arriving
     * while the tab's restored section is still being created. Neither call has a current section to
     * detach yet, so both views land in the host and the earlier one would stay mounted beneath every
     * later section. After each render, detach every view except the active section's (they stay
     * cached), and re-attach the active one if a slower render displaced it.
     */
    private keepOnlyActiveSectionAttached(): void {
        const activeView = this.cache.get(this.ActiveSection)?.hostView ?? null;
        for (let i = this.contentHost.length - 1; i >= 0; i--) {
            if (this.contentHost.get(i) !== activeView) {
                this.contentHost.detach(i);
            }
        }
        if (activeView && this.contentHost.indexOf(activeView) < 0) {
            this.contentHost.insert(activeView);
        }
        this.currentSectionId = activeView ? this.ActiveSection : null;
    }

    private detachCurrent(): void {
        if (!this.currentSectionId) return;
        const cur = this.cache.get(this.currentSectionId);
        if (!cur) return;
        const idx = this.contentHost.indexOf(cur.hostView);
        if (idx >= 0) this.contentHost.detach(idx);
    }

    private async createResourceRef(driverClass: string): Promise<ComponentRef<unknown> | null> {
        const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseResourceComponent, driverClass);
        if (!reg) {
            this.LoadError = `Component "${driverClass}" is not registered. Make sure its module is imported.`;
            return null;
        }
        const ref = this.contentHost.createComponent(reg.SubClass as Type<BaseResourceComponent>);
        const instance = ref.instance as BaseResourceComponent;
        instance.ParentTabId = this.getTabId();
        if (this.Data) instance.Data = this.Data;
        return ref;
    }

    private async createDashboardRef(dashboardName: string): Promise<ComponentRef<unknown> | null> {
        await DashboardEngine.Instance.Config(false);
        const dashboard = DashboardEngine.Instance.Dashboards.find(d => d.Name === dashboardName);
        if (!dashboard) {
            this.LoadError = `Dashboard "${dashboardName}" was not found in metadata.`;
            return null;
        }
        if (dashboard.Type !== 'Code') {
            this.LoadError = `Dashboard "${dashboardName}" has type "${dashboard.Type}" — only Code dashboards can be embedded here.`;
            return null;
        }
        if (!dashboard.DriverClass) {
            this.LoadError = `Dashboard "${dashboardName}" has no DriverClass set.`;
            return null;
        }
        const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseDashboard, dashboard.DriverClass);
        if (!reg) {
            this.LoadError = `Driver class "${dashboard.DriverClass}" is not registered against BaseDashboard.`;
            return null;
        }
        const ref = this.contentHost.createComponent(reg.SubClass as Type<BaseDashboard>);
        const instance = ref.instance as BaseDashboard;
        // Scope the embedded dashboard's query-param reads/writes to THIS container's tab. The
        // sibling `createResourceRef` path inherits the tab id through `instance.Data`; a dashboard
        // gets no ResourceData, so hand it the tab id explicitly. Without it the dashboard has no
        // tab identity and its URL updates are dropped (previously: applied to whichever tab the
        // user was viewing, which need not be this one).
        instance.ParentTabId = this.getTabId();
        // BaseDashboard catches a failing initDashboard()/loadData(), emits Error and still signals
        // load-complete — so without this subscription an embedded dashboard's load failure would
        // render as a blank content pane with a console-only error. Surface it in LoadError, which
        // the container already renders. Scoped to the INITIAL load (same reasoning as
        // DashboardResource): sections are cached and kept alive across switches, and LoadError only
        // resets on the next selectSection, so a post-mount Refresh() failure would otherwise pin a
        // stale error banner — potentially while a different section is on screen.
        let initialLoadSettled = false;
        const onComplete = instance.LoadCompleteEvent;
        instance.LoadCompleteEvent = () => { initialLoadSettled = true; onComplete?.(); };
        instance.Error.subscribe((err: Error) => {
            if (initialLoadSettled) return; // post-mount refresh failure — already logged by BaseDashboard.runGuardedLoad
            this.LoadError = err.message;
        });
        instance.Config = { dashboard, userState: undefined };
        // No explicit Refresh(): BaseDashboard.ngOnInit runs initDashboard() then loadData() when the
        // view is first checked. Calling Refresh() here as well loaded every section twice, the first
        // time before initDashboard() had read its query params.
        return ref;
    }

    /** The section with this id, or the one that lists it among its former ids. */
    private findSection(id: string | undefined | null): AdminSection | undefined {
        if (!id) return undefined;
        return this.Sections.find(s => s.id === id) ?? this.Sections.find(s => s.aliases?.includes(id));
    }

    private clampRailWidth(width: number): number {
        if (!Number.isFinite(width)) {
            return BaseAdminContainerComponent.DEFAULT_RAIL_WIDTH_PX;
        }
        return Math.min(
            BaseAdminContainerComponent.MAX_RAIL_WIDTH_PX,
            Math.max(BaseAdminContainerComponent.MIN_RAIL_WIDTH_PX, Math.round(width))
        );
    }

    private loadRailPreferences(): void {
        try {
            const raw = UserInfoEngine?.Instance?.GetSetting(this.RailSettingsKey);
            if (!raw) {
                return;
            }
            const parsed = JSON.parse(raw) as Partial<AdminRailPreferences> | null;
            if (!parsed || typeof parsed !== 'object') {
                return;
            }
            if (typeof parsed.Collapsed === 'boolean') {
                this.RailCollapsed = parsed.Collapsed;
            }
            if (typeof parsed.Width === 'number' && Number.isFinite(parsed.Width)) {
                this.RailWidth = this.clampRailWidth(parsed.Width);
            }
        } catch {
            // Corrupt or unreadable stored preference — fall back cleanly to defaults.
            this.RailCollapsed = false;
            this.RailWidth = BaseAdminContainerComponent.DEFAULT_RAIL_WIDTH_PX;
        }
    }

    private persistRailPreferences(): void {
        try {
            const prefs: AdminRailPreferences = {
                Collapsed: this.RailCollapsed,
                Width: this.RailWidth,
            };
            UserInfoEngine?.Instance?.SetSettingDebounced(
                this.RailSettingsKey,
                JSON.stringify(prefs)
            );
        } catch {
            // Graceful no-op if UserInfoEngine is unavailable in an isolated/test context.
        }
    }
}
