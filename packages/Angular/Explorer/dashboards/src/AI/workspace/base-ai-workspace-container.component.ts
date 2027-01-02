import {
    Directive,
    OnInit,
    OnDestroy,
    AfterViewInit,
    ChangeDetectorRef,
    ViewChild,
    ViewContainerRef,
    ComponentRef,
    Type,
    inject,
} from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { MJGlobal } from '@memberjunction/global';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { MJLeftNavItem, MJLeftNavSection } from '@memberjunction/ng-ui-components';
import { take } from 'rxjs';
import { ValidateStringParam } from '../../shared/agent-tool-validation';

/** Persisted user preference shape for an AI workspace container's left rail (`UserInfoEngine`). */
export interface AIWorkspaceRailPreferences {
    Collapsed: boolean;
    Width: number;
}

/** Definition of one section inside an AI workspace group container (`Operate`, `Govern`, `Infra`, `Build`, `Observe`). */
export interface AIWorkspaceSection {
    /** Stable identifier — persisted in the `?section=` URL query parameter. */
    Id: string;
    /** Optional former ids / shorthand aliases that resolve cleanly to this section. */
    Aliases?: ReadonlyArray<string>;
    /** Optional uppercase left-rail group header rendered by `<mj-left-nav>`. */
    Group?: string;
    /** Display label in the left rail. */
    Label: string;
    /** Font Awesome icon class. */
    Icon: string;
    /** Short tooltip/description shown in accessibility/context payloads. */
    Description: string;
    /** Optional live count/status badge rendered on the left-rail item. */
    Badge?: string | number;
    /** Registered `@RegisterClass(BaseResourceComponent, DriverClass)` to mount. */
    DriverClass: string;
    /** Optional extra config merged into `ResourceData.Configuration` (e.g. `{ embeddedInObserve: true, initialSection: '...' }`). */
    Config?: Record<string, unknown>;
    /**
     * Optional shared cache key when multiple rail items delegate to one cached component instance
     * (e.g. `Observe` analytics rail items delegating to a single `AIAnalyticsResource` instance
     * and switching its active section via `ApplyNavigationConfig`).
     */
    SharedCacheKey?: string;
}

/**
 * Shared base class for all 5 AI App workspace group containers:
 * `AIOperateContainerComponent`, `AIGovernanceContainerComponent`, `AIInfraContainerComponent`,
 * `AIBuildContainerComponent`, and `AIObserveContainerComponent`.
 *
 * Design guarantees:
 * - Single collapsible, resizable `<mj-left-nav>` persisted per group in `UserInfoEngine` (never `localStorage`).
 * - Single page header owned by the mounted child resource — zero doubled headers, zero nested rails.
 * - Full `?section=` query-param round-trip (`GetQueryParams` + `OnQueryParamsChanged`) with alias support.
 * - Component view caching (`detach` / `insert`) with multi-provider (`ProviderToUse`) staleness eviction.
 * - Read-only navigational agent context & client tools (`SwitchAISection`).
 *
 * 🚨 SAFETY BOUNDARY: Workspace containers expose ONLY navigational section switching to the AI agent.
 * Never expose create/edit/delete or run mutations on the container level.
 */
@Directive()
export abstract class BaseAIWorkspaceContainerComponent
    extends BaseResourceComponent
    implements OnInit, AfterViewInit, OnDestroy
{
    /** Default desktop rail width in pixels. */
    public static readonly DEFAULT_RAIL_WIDTH_PX = 236; // standard MJLeftNav desktop rail width
    /** Minimum desktop rail width when resized. */
    public static readonly MIN_RAIL_WIDTH_PX = 180; // minimum readable width for icon + label
    /** Maximum desktop rail width when resized. */
    public static readonly MAX_RAIL_WIDTH_PX = 380; // leaves primary workspace ample horizontal space

    public abstract readonly GroupKey: string;
    public abstract readonly GroupTitle: string;
    public abstract readonly GroupIcon: string;
    public abstract readonly Sections: ReadonlyArray<AIWorkspaceSection>;

    @ViewChild('contentHost', { read: ViewContainerRef, static: true })
    protected contentHost!: ViewContainerRef;

    public ActiveSection = '';
    public IsLoading = false;
    public LoadError: string | null = null;
    public RailCollapsed = false;
    public RailWidth = BaseAIWorkspaceContainerComponent.DEFAULT_RAIL_WIDTH_PX;

    protected readonly cdr = inject(ChangeDetectorRef);
    protected readonly cache = new Map<string, ComponentRef<unknown>>();
    private readonly cachedProviders = new Map<string, unknown>();
    protected currentCacheKey: string | null = null;
    private pendingSectionConfig: Record<string, unknown> | null = null;
    private initPromise: Promise<void> | null = null;

    public get DefaultRailWidth(): number {
        return BaseAIWorkspaceContainerComponent.DEFAULT_RAIL_WIDTH_PX;
    }

    public get MinRailWidth(): number {
        return BaseAIWorkspaceContainerComponent.MIN_RAIL_WIDTH_PX;
    }

    public get MaxRailWidth(): number {
        return BaseAIWorkspaceContainerComponent.MAX_RAIL_WIDTH_PX;
    }

    protected get RailSettingsKey(): string {
        return `mj.ai.workspace.${this.GroupKey}.leftRail.v1`;
    }

    public get NavSections(): MJLeftNavSection[] {
        const sections = this.Sections;
        const hasGroups = sections.some((s) => Boolean(s.Group));
        if (!hasGroups) {
            return [{ items: sections.map((s) => this.toLeftNavItem(s)) }];
        }

        const groups: Array<{ label?: string; items: MJLeftNavItem[] }> = [];
        const byLabel = new Map<string, { label?: string; items: MJLeftNavItem[] }>();
        for (const section of sections) {
            const key = section.Group ?? '';
            let bucket = byLabel.get(key);
            if (!bucket) {
                bucket = section.Group ? { label: section.Group, items: [] } : { items: [] };
                byLabel.set(key, bucket);
                groups.push(bucket);
            }
            bucket.items.push(this.toLeftNavItem(section));
        }
        return groups;
    }

    private toLeftNavItem(section: AIWorkspaceSection): MJLeftNavItem {
        return {
            id: section.Id,
            label: section.Label,
            icon: section.Icon,
            description: section.Description,
            badge: section.Badge,
        };
    }

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return this.GroupTitle;
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return this.GroupIcon;
    }

    public override async ngOnInit(): Promise<void> {
        if (this.initPromise) {
            return this.initPromise;
        }
        this.initPromise = this.runInit();
        return this.initPromise;
    }

    private async runInit(): Promise<void> {
        super.ngOnInit();
        this.loadRailPreferences();

        const cfgSection = typeof (this.Data?.Configuration as { section?: unknown } | undefined)?.section === 'string'
            ? (this.Data?.Configuration as { section: string }).section
            : undefined;
        const requested = this.ActiveSection || this.GetQueryParams()['section'] || cfgSection;
        if (!this.ActiveSection) {
            const matched = this.FindSection(requested);
            const target = matched ?? this.Sections[0];
            if (target) {
                const needsUrlRewrite = Boolean(requested && requested !== target.Id);
                await this.selectSection(target, false);
                if (needsUrlRewrite) {
                    this.UpdateQueryParams({ section: target.Id });
                }
            }
        }

        if (!requested && this.ActiveSection) {
            this.UpdateQueryParams({ section: this.ActiveSection });
        }

        this.NotifyLoadComplete();
    }

    public ngAfterViewInit(): void {
        this.publishWorkspaceAgentContext();
    }

    public override ngOnDestroy(): void {
        for (const ref of this.cache.values()) {
            try {
                ref.destroy();
            } catch {
                // Ignore teardown errors from already-destroyed child views.
            }
        }
        this.cache.clear();
        this.cachedProviders.clear();
        this.currentCacheKey = null;
        super.ngOnDestroy();
    }

    protected override onTabIdRebound(tabId: string): void {
        let activeProviderStale = false;
        for (const [cacheKey, ref] of Array.from(this.cache.entries())) {
            if (this.cachedProviders.get(cacheKey) !== this.ProviderToUse) {
                const idx = this.contentHost ? this.contentHost.indexOf(ref.hostView) : -1;
                if (idx >= 0) {
                    this.contentHost.detach(idx);
                }
                ref.destroy();
                this.cache.delete(cacheKey);
                this.cachedProviders.delete(cacheKey);
                if (cacheKey === this.currentCacheKey) {
                    this.currentCacheKey = null;
                    activeProviderStale = true;
                }
            } else {
                this.rehomeChildToTab(ref.instance as BaseResourceComponent | undefined, tabId);
            }
        }

        if (activeProviderStale && this.ActiveSection) {
            const sectionDef = this.FindSection(this.ActiveSection);
            if (sectionDef) {
                void this.renderSection(sectionDef);
            }
        }
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const requested = params['section'];
        if (!requested) return;
        const target = this.FindSection(requested);
        if (!target) return;
        const cacheKey = target.SharedCacheKey ?? target.Id;
        this.pendingSectionConfig = { ...params };
        if (target.Id === this.ActiveSection && this.cachedProviders.get(cacheKey) === this.ProviderToUse) {
            this.applyPendingConfigToCached(cacheKey);
            return;
        }
        void this.selectSection(target, false).then(() => {
            this.applyPendingConfigToCached(cacheKey);
        });
    }

    public OnNavItemClicked(item: MJLeftNavItem): void {
        const section = this.FindSection(item.id);
        if (!section) return;
        void this.OnSectionClick(section);
    }

    public async OnSectionClick(section: AIWorkspaceSection): Promise<void> {
        if (section.Id === this.ActiveSection) return;
        await this.selectSection(section, true);
    }

    /** Programmatically navigate to a sibling section within this group container. */
    public async NavigateToSection(sectionId: string, config?: Record<string, unknown>): Promise<void> {
        const target = this.FindSection(sectionId);
        if (!target) return;
        this.pendingSectionConfig = config ?? null;
        if (target.Id === this.ActiveSection) {
            this.applyPendingConfigToCached(target.SharedCacheKey ?? target.Id);
            return;
        }
        await this.selectSection(target, true);
        this.applyPendingConfigToCached(target.SharedCacheKey ?? target.Id);
    }

    public OnRailCollapsedChange(collapsed: boolean): void {
        this.RailCollapsed = collapsed;
        this.persistRailPreferences();
        this.cdr.markForCheck();
    }

    public OnRailWidthChange(width: number): void {
        this.RailWidth = this.clampRailWidth(width);
        this.cdr.markForCheck();
    }

    public OnRailWidthChangeEnd(width: number): void {
        this.RailWidth = this.clampRailWidth(width);
        this.persistRailPreferences();
        this.cdr.markForCheck();
    }

    /** Resolves a section by exact id, case-insensitive id, alias, or label. */
    public FindSection(idOrAlias: string | null | undefined): AIWorkspaceSection | undefined {
        if (!idOrAlias) return undefined;
        const normalized = idOrAlias.trim().toLowerCase();
        return (
            this.Sections.find((s) => s.Id.toLowerCase() === normalized) ??
            this.Sections.find((s) => s.Aliases?.some((a) => a.toLowerCase() === normalized)) ??
            this.Sections.find((s) => s.Label.toLowerCase() === normalized)
        );
    }

    private async selectSection(section: AIWorkspaceSection, syncUrl: boolean): Promise<void> {
        const cacheKey = section.SharedCacheKey ?? section.Id;
        if (section.Id === this.ActiveSection && this.cachedProviders.get(cacheKey) === this.ProviderToUse) {
            return;
        }

        this.ActiveSection = section.Id;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();

        if (syncUrl) {
            this.UpdateQueryParams(this.buildSectionSwitchParams(section.Id));
        }

        try {
            // Publish container-level context/tools BEFORE mounting the child so children that
            // register their own richer surface context/tools take precedence instead of being overwritten.
            this.publishWorkspaceAgentContext();
            await this.renderSection(section);
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    private buildSectionSwitchParams(sectionId: string): Record<string, string | null> {
        const params: Record<string, string | null> = { section: sectionId };
        for (const key of Object.keys(this.currentTabQueryParams())) {
            if (key !== 'section') {
                params[key] = null;
            }
        }
        return params;
    }

    private currentTabQueryParams(): Record<string, string> {
        let live: Record<string, string> = {};
        const tabId = this.getTabId();
        if (tabId && this.navigationService) {
            this.navigationService.ObserveTabQueryParams(tabId).pipe(take(1)).subscribe((p) => {
                live = p;
            });
        }
        return { ...this.GetQueryParams(), ...live };
    }

    private async renderSection(section: AIWorkspaceSection): Promise<void> {
        const cacheKey = section.SharedCacheKey ?? section.Id;
        if (this.currentCacheKey && this.currentCacheKey !== cacheKey) {
            this.detachCurrent();
        }

        const cached = this.cache.get(cacheKey);
        if (cached) {
            if (this.cachedProviders.get(cacheKey) === this.ProviderToUse) {
                if (this.contentHost.indexOf(cached.hostView) < 0) {
                    this.contentHost.insert(cached.hostView);
                }
                this.currentCacheKey = cacheKey;
                this.applySectionConfigToInstance(cached.instance, section);
                this.keepOnlyActiveViewAttached(cacheKey);
                const republisher = cached.instance as { RepublishAgentContext?: () => void };
                if (typeof republisher.RepublishAgentContext === 'function') {
                    republisher.RepublishAgentContext();
                }
                return;
            }
            const idx = this.contentHost.indexOf(cached.hostView);
            if (idx >= 0) this.contentHost.detach(idx);
            cached.destroy();
            this.cache.delete(cacheKey);
            this.cachedProviders.delete(cacheKey);
        }

        const ref = await this.createResourceRef(section);
        if (ref) {
            this.cache.set(cacheKey, ref);
            this.cachedProviders.set(cacheKey, this.ProviderToUse);
            this.currentCacheKey = cacheKey;
        }
        this.keepOnlyActiveViewAttached(cacheKey);
    }

    private applySectionConfigToInstance(instance: unknown, section: AIWorkspaceSection): void {
        const merged = { ...(section.Config ?? {}), ...(this.pendingSectionConfig ?? {}) };
        this.pendingSectionConfig = null;
        if (Object.keys(merged).length === 0) return;
        const target = instance as { ApplyNavigationConfig?: (cfg: Record<string, unknown>) => void };
        if (typeof target.ApplyNavigationConfig === 'function') {
            target.ApplyNavigationConfig(merged);
        }
    }

    private applyPendingConfigToCached(cacheKey: string): void {
        if (!this.pendingSectionConfig) return;
        const ref = this.cache.get(cacheKey);
        if (!ref) return;
        const cfg = this.pendingSectionConfig;
        this.pendingSectionConfig = null;
        const inst = ref.instance as { ApplyNavigationConfig?: (c: Record<string, unknown>) => void };
        if (typeof inst.ApplyNavigationConfig === 'function') {
            inst.ApplyNavigationConfig(cfg);
        }
    }

    private keepOnlyActiveViewAttached(activeCacheKey: string): void {
        const activeRef = this.cache.get(activeCacheKey) ?? null;
        const activeView = activeRef?.hostView ?? null;
        for (let i = this.contentHost.length - 1; i >= 0; i--) {
            if (this.contentHost.get(i) !== activeView) {
                this.contentHost.detach(i);
            }
        }
        for (const [key, ref] of this.cache.entries()) {
            const inst = ref.instance as { EmbeddedSectionActive?: boolean };
            inst.EmbeddedSectionActive = key === activeCacheKey;
        }
        if (activeView && this.contentHost.indexOf(activeView) < 0) {
            this.contentHost.insert(activeView);
        }
        this.currentCacheKey = activeView ? activeCacheKey : null;
    }

    private detachCurrent(): void {
        if (!this.currentCacheKey) return;
        const cur = this.cache.get(this.currentCacheKey);
        if (!cur) return;
        (cur.instance as { EmbeddedSectionActive?: boolean }).EmbeddedSectionActive = false;
        const idx = this.contentHost.indexOf(cur.hostView);
        if (idx >= 0) this.contentHost.detach(idx);
    }

    private async createResourceRef(section: AIWorkspaceSection): Promise<ComponentRef<unknown> | null> {
        const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(
            BaseResourceComponent,
            section.DriverClass,
        );
        if (!reg) {
            this.LoadError = `Component "${section.DriverClass}" is not registered. Ensure AIDashboardsModule is loaded.`;
            return null;
        }
        const ref = this.contentHost.createComponent(reg.SubClass as Type<BaseResourceComponent>);
        const instance = ref.instance as BaseResourceComponent;
        instance.Provider = this.ProviderToUse;
        instance.ParentTabId = this.getTabId();
        const baseCfg = (this.Data?.Configuration ?? {}) as Record<string, unknown>;
        const mergedCfg: Record<string, unknown> = {
            ...baseCfg,
            ...(section.Config ?? {}),
            ...(this.pendingSectionConfig ?? {}),
            embeddedInAIWorkspace: true,
            navigateToAISection: (targetSectionId: string, navCfg?: Record<string, unknown>) => {
                void this.NavigateToSection(targetSectionId, navCfg);
            },
        };
        instance.Data = new ResourceData({ ...(this.Data ?? {}), Configuration: mergedCfg });
        this.pendingSectionConfig = null;
        return ref;
    }

    private publishWorkspaceAgentContext(): void {
        if (!this.navigationService) return;
        const activeDef = this.FindSection(this.ActiveSection);
        this.navigationService.SetAgentContext(this, {
            AIWorkspaceGroup: this.GroupTitle,
            ActiveSection: this.ActiveSection,
            ActiveSectionLabel: activeDef?.Label ?? '',
            AvailableSections: this.Sections.map((s) => `${s.Id} (${s.Label})`),
        });
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SwitchAIWorkspaceSection',
                Description: `Switch the active left-rail section inside AI → ${this.GroupTitle}`,
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        section: {
                            type: 'string',
                            description: `Section ID or label (${this.Sections.map((s) => s.Id).join(', ')})`,
                        },
                    },
                    required: ['section'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const checked = ValidateStringParam(params['section'], 'section');
                    if (!checked.ok) return checked.result;
                    const match = this.FindSection(checked.value);
                    if (!match) {
                        return {
                            Success: false,
                            ErrorMessage: `Unknown section "${checked.value}". Available: ${this.Sections.map((s) => s.Id).join(', ')}.`,
                        };
                    }
                    await this.OnSectionClick(match);
                    return { Success: true, ActiveSection: match.Id, Label: match.Label };
                },
            },
        ]);
    }

    private clampRailWidth(width: number): number {
        if (!Number.isFinite(width)) {
            return BaseAIWorkspaceContainerComponent.DEFAULT_RAIL_WIDTH_PX;
        }
        return Math.min(
            BaseAIWorkspaceContainerComponent.MAX_RAIL_WIDTH_PX,
            Math.max(BaseAIWorkspaceContainerComponent.MIN_RAIL_WIDTH_PX, Math.round(width)),
        );
    }

    private getUserInfoEngine(): UserInfoEngine | null {
        try {
            return (UserInfoEngine.GetProviderInstance<UserInfoEngine>(this.ProviderToUse, UserInfoEngine) as UserInfoEngine | undefined) ?? UserInfoEngine.Instance;
        } catch {
            return UserInfoEngine?.Instance ?? null;
        }
    }

    private loadRailPreferences(): void {
        try {
            const raw = this.getUserInfoEngine()?.GetSetting(this.RailSettingsKey);
            if (!raw) return;
            const parsed = JSON.parse(raw) as Partial<AIWorkspaceRailPreferences> | null;
            if (!parsed || typeof parsed !== 'object') return;
            if (typeof parsed.Collapsed === 'boolean') {
                this.RailCollapsed = parsed.Collapsed;
            }
            if (typeof parsed.Width === 'number' && Number.isFinite(parsed.Width)) {
                this.RailWidth = this.clampRailWidth(parsed.Width);
            }
        } catch {
            this.RailCollapsed = false;
            this.RailWidth = BaseAIWorkspaceContainerComponent.DEFAULT_RAIL_WIDTH_PX;
        }
    }

    private persistRailPreferences(): void {
        try {
            const prefs: AIWorkspaceRailPreferences = {
                Collapsed: this.RailCollapsed,
                Width: this.RailWidth,
            };
            this.getUserInfoEngine()?.SetSettingDebounced(
                this.RailSettingsKey,
                JSON.stringify(prefs),
                this.ProviderToUse.CurrentUser,
            );
        } catch {
            // Graceful no-op in isolated test environments without UserInfoEngine.
        }
    }
}
