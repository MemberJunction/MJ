import { Component, AfterViewInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, ViewChild } from '@angular/core';
import { BaseDashboard } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { CompositeKey } from '@memberjunction/core';
import { Subject } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { SharedService } from '@memberjunction/ng-shared';
import type { MJLeftNavItem, MJLeftNavSection } from '@memberjunction/ng-ui-components';
import { ResourceData } from '@memberjunction/core-entities';
import {
    BuildCommunicationAgentContext,
    IsValidCommunicationTab,
    CommunicationTabLabel,
    ResolveCommunicationItem,
    CapCommunicationList,
    COMMUNICATION_TABS,
    COMMUNICATION_LOG_STATUSES,
    CommunicationTab,
    CommunicationLogStatus,
    CommunicationSurfaceContext,
    CommunicationItemCandidate,
} from './communication-agent-context';
import { ValidateEnumParam, ValidateStringParam } from '../shared/agent-tool-validation';
import { CommunicationLogsResourceComponent, type CommunicationLogsProviderFilter } from './communication-logs-resource.component';
import { CommunicationProvidersResourceComponent } from './communication-providers-resource.component';
import { CommunicationTemplatesResourceComponent } from './communication-templates-resource.component';
import { CommunicationRunsResourceComponent } from './communication-runs-resource.component';
import { CommunicationMonitorResourceComponent } from './communication-monitor-resource.component';
import { CommunicationsNewMessageResource } from './communication-new-message-resource.component';
import { NotificationAdminChannelsComponent } from './notification-admin-channels.component';
import { NotificationEmailPreviewComponent } from './notification-email-preview.component';
import { CommunicationsAdminDashboardComponent } from './compliance/communications-admin-dashboard.component';
import type { CommsAdminTabId } from './compliance/communications-admin.types';

interface CommunicationDashboardState {
    activeTab: string;
}

/** Tolerant result shape returned by this dashboard's agent client-tool handlers. */
interface CommunicationToolResult {
    Success: boolean;
    ErrorMessage?: string;
}

/** The tool-definition shape NavigationService.SetAgentClientTools accepts. */
interface CommunicationAgentTool {
    Name: string;
    Description: string;
    ParameterSchema: Record<string, unknown>;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

/** A per-surface tracked selection (id + display name), set by the agent's select tools. */
interface SelectedCommunicationItem {
    id: string;
    name: string;
}

@Component({
  standalone: false,
    selector: 'mj-communication-dashboard',
    templateUrl: './communication-dashboard.component.html',
    styleUrls: ['./communication-dashboard.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
@RegisterClass(BaseDashboard, 'CommunicationDashboard')
export class CommunicationDashboardComponent extends BaseDashboard implements AfterViewInit, OnDestroy {
    public isLoading = false;
    public IsRefreshing = false;

    /** @deprecated Use {@link IsRefreshing}. */
    public get isRefreshing() {
      return this.IsRefreshing;
    }
    /** @deprecated Use {@link IsRefreshing}. */
    public set isRefreshing(value) {
      this.IsRefreshing = value;
    }
    public ActiveTab = 'monitor';

    /** @deprecated Use {@link ActiveTab}. */
    public get activeTab() {
      return this.ActiveTab;
    }
    /** @deprecated Use {@link ActiveTab}. */
    public set activeTab(value) {
      this.ActiveTab = value;
    }
    public SelectedIndex = 0;

    /** @deprecated Use {@link SelectedIndex}. */
    public get selectedIndex() {
      return this.SelectedIndex;
    }
    /** @deprecated Use {@link SelectedIndex}. */
    public set selectedIndex(value) {
      this.SelectedIndex = value;
    }

    private visitedTabs = new Set<string>();
    public NavigationItems: string[] = [...COMMUNICATION_TABS];

    /** @deprecated Use {@link NavigationItems}. */
    public get navigationItems(): string[] {
      return this.NavigationItems;
    }
    /** @deprecated Use {@link NavigationItems}. */
    public set navigationItems(value: string[]) {
      this.NavigationItems = value;
    }

    private stateChangeSubject = new Subject<CommunicationDashboardState>();

    // Per-surface agent selection. The agent's SelectLog / SelectProvider / SelectTemplate /
    // SelectRun tools record what was last picked so the context can report it by id+name
    // (and the Open* tools can act on it). Read-only — selecting never mutates anything.
    private selectedLog: SelectedCommunicationItem | null = null;
    private selectedProvider: SelectedCommunicationItem | null = null;
    private selectedTemplate: SelectedCommunicationItem | null = null;
    private selectedRun: SelectedCommunicationItem | null = null;

    public PendingComplianceSubTab: CommsAdminTabId | null = null;
    /** Run handed to the Logs child (`[InitialRunId]`) by a Bulk Runs drill-down; cleared on ordinary navigation. */
    public PendingLogsRunId: string | null = null;
    /** Provider handed to the Logs child (`[InitialProviderFilter]`) by a Providers drill-down; cleared on ordinary navigation. */
    public PendingLogsProviderFilter: CommunicationLogsProviderFilter | null = null;
    /** Template handed over from the Templates tab; bound to the New Message child's `[InitialTemplateId]`. */
    public PendingTemplateId: string | null = null;
    public NavCollapsed = false;

    /** Stable navigation rail sections for `<mj-left-nav>`. */
    public readonly NavSections: MJLeftNavSection[] = [
        {
            label: 'Compose',
            items: [
                { id: 'new-message', label: 'New Message', icon: 'fa-solid fa-paper-plane' },
            ],
        },
        {
            label: 'Observability',
            items: [
                { id: 'monitor', label: 'Monitor', icon: 'fa-solid fa-chart-line' },
                { id: 'logs', label: 'Logs & Threads', icon: 'fa-solid fa-list-ul' },
            ],
        },
        {
            label: 'Configuration',
            items: [
                { id: 'providers', label: 'Providers & Ingress', icon: 'fa-solid fa-server' },
                { id: 'templates', label: 'Templates', icon: 'fa-solid fa-file-lines' },
                { id: 'notification-channels', label: 'Notification Channels', icon: 'fa-solid fa-bell' },
                { id: 'notification-preview', label: 'Notification Preview', icon: 'fa-solid fa-envelope-open-text' },
            ],
        },
        {
            label: 'Operations',
            items: [
                { id: 'runs', label: 'Bulk Runs', icon: 'fa-solid fa-play-circle' },
            ],
        },
        {
            label: 'Governance',
            items: [
                { id: 'compliance', label: 'Compliance & Admin', icon: 'fa-solid fa-shield-halved' },
            ],
        },
    ];

    public get ActiveNavId(): string {
        return this.ActiveTab === 'settings' ? 'compliance' : this.ActiveTab;
    }

    public OnNavItemClicked(item: MJLeftNavItem): void {
        this.OnTabChange(item.id);
    }

    // Child resource components are mounted lazily (only after their tab is first
    // visited) and live inside @if blocks, so these queries resolve to a ref only
    // while their tab is the active, mounted one. They are read defensively — a null
    // ref simply means that surface's state isn't available yet.
    @ViewChild(CommunicationsNewMessageResource) private newMessageChild?: CommunicationsNewMessageResource;
    @ViewChild(CommunicationLogsResourceComponent) private logsChild?: CommunicationLogsResourceComponent;
    @ViewChild(CommunicationProvidersResourceComponent) private providersChild?: CommunicationProvidersResourceComponent;
    @ViewChild(CommunicationTemplatesResourceComponent) private templatesChild?: CommunicationTemplatesResourceComponent;
    @ViewChild(CommunicationRunsResourceComponent) private runsChild?: CommunicationRunsResourceComponent;
    @ViewChild(CommunicationMonitorResourceComponent) private monitorChild?: CommunicationMonitorResourceComponent;
    @ViewChild(NotificationAdminChannelsComponent) private notificationChannelsChild?: NotificationAdminChannelsComponent;
    @ViewChild(NotificationEmailPreviewComponent) private notificationPreviewChild?: NotificationEmailPreviewComponent;
    @ViewChild(CommunicationsAdminDashboardComponent) private complianceChild?: CommunicationsAdminDashboardComponent;

    constructor(private cdr: ChangeDetectorRef) {
        super();
        this.setupStateManagement();
    }

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return "Communications";
    }

    ngAfterViewInit(): void {
        this.visitedTabs.add(this.ActiveTab);
        this.emitStateChange();
        // Wire the agent context + client tools (see SAFETY BOUNDARY below).
        this.registerAgentClientTools();
        this.publishAgentContext();
        this.cdr.detectChanges();
    }

    ngOnDestroy(): void {
        super.ngOnDestroy();
        this.stateChangeSubject.complete();
    }

    /** Ordinary tab navigation (rail click, agent tool, restored state). Drops any drill-down handoff so it is not re-applied. */
    public OnTabChange(tabId: string): void {
        this.clearPendingHandoffs();
        this.activateTab(tabId);
    }

    private clearPendingHandoffs(): void {
        this.PendingLogsRunId = null;
        this.PendingLogsProviderFilter = null;
        this.PendingComplianceSubTab = null;
        this.PendingTemplateId = null;
    }

    private activateTab(tabId: string): void {
        this.ActiveTab = tabId;
        const index = this.NavigationItems.indexOf(tabId);
        this.SelectedIndex = index >= 0 ? index : 0;

        setTimeout(() => {
            SharedService.Instance.InvokeManualResize();
            // The newly-mounted child has had a tick to load; re-publish so its
            // deep state reaches the agent and re-scope the tool set to the new tab.
            this.publishAgentContext();
        }, 100);

        this.visitedTabs.add(tabId);
        this.emitStateChange();
        // Immediate re-emit reflects the tab switch even before the child loads.
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnTabChange}. */
    public onTabChange(tabId: string): void {
      return this.OnTabChange(tabId);
    }

    public HasVisited(tabId: string): boolean {
        return this.visitedTabs.has(tabId);
    }

    /** @deprecated Use {@link HasVisited}. */
    public hasVisited(tabId: string): boolean {
      return this.HasVisited(tabId);
    }

    public OnRefresh(): void {
        this.IsRefreshing = true;
        this.cdr.markForCheck();
        this.publishAgentContext();
        void this.refreshActiveChild().finally(() => {
            this.IsRefreshing = false;
            this.cdr.markForCheck();
            this.publishAgentContext();
        });
    }

    /**
     * Cross-tab navigation: drill down from Bulk Runs into Logs filtered by run ID. The run is handed
     * to the Logs child as an input, so its very first query is already filtered.
     */
    public OnViewRunLogs(runId: string): void {
        this.clearPendingHandoffs();
        this.PendingLogsRunId = runId;
        this.activateTab('logs');
    }

    /** Cross-tab navigation: Logs filtered server-side to one provider (by ID) from Providers & Ingress. */
    public OnViewProviderLogs(filter: CommunicationLogsProviderFilter): void {
        this.clearPendingHandoffs();
        this.PendingLogsProviderFilter = filter;
        this.activateTab('logs');
    }

    /** Cross-tab navigation: jump from Providers & Ingress to a Compliance & Admin sub-tab (applied through `[InitialTab]`). */
    public OnNavigateToComplianceTab(subTab: 'senders' | 'domains'): void {
        this.clearPendingHandoffs();
        this.PendingComplianceSubTab = subTab;
        this.activateTab('compliance');
    }

    /** Cross-tab navigation: open New Message with a template pre-selected (applied through `[InitialTemplateId]`). */
    public OnUseTemplateInNewMessage(templateId: string): void {
        this.clearPendingHandoffs();
        this.PendingTemplateId = templateId;
        this.activateTab('new-message');
    }

    private async refreshActiveChild(): Promise<void> {
        switch (this.ActiveTab) {
            case 'monitor':
                await this.monitorChild?.loadData();
                break;
            case 'logs':
                await this.logsChild?.loadData();
                break;
            case 'providers':
                await this.providersChild?.loadData();
                break;
            case 'templates':
                await this.templatesChild?.LoadData();
                break;
            case 'notification-channels':
                await this.notificationChannelsChild?.Refresh();
                break;
            case 'notification-preview':
                await this.notificationPreviewChild?.LoadPreview();
                break;
            case 'runs':
                await this.runsChild?.loadData();
                break;
            case 'compliance':
            case 'settings':
                await this.complianceChild?.Refresh();
                break;
            default:
                break;
        }
    }

    /** @deprecated Use {@link OnRefresh}. */
    public onRefresh(): void {
      return this.OnRefresh();
    }

    private setupStateManagement(): void {
        this.stateChangeSubject.pipe(
            debounceTime(50)
        ).subscribe(state => {
            this.UserStateChanged.emit(state);
        });
    }

    private emitStateChange(): void {
        const state: CommunicationDashboardState = {
            activeTab: this.ActiveTab
        };
        this.stateChangeSubject.next(state);
    }

    public LoadUserState(state: Partial<CommunicationDashboardState>): void {
        if (state.activeTab) {
            this.ActiveTab = state.activeTab;
            const index = this.NavigationItems.indexOf(state.activeTab);
            this.SelectedIndex = index >= 0 ? index : 0;
            this.visitedTabs.add(state.activeTab);
        }
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link LoadUserState}. */
    public loadUserState(state: Partial<CommunicationDashboardState>): void {
      return this.LoadUserState(state);
    }

    initDashboard(): void {
        try {
            this.isLoading = true;
        } catch (error) {
            console.error('Error initializing Communication dashboard:', error);
            this.Error.emit(new Error('Failed to initialize Communication dashboard. Please try again.'));
        } finally {
            this.isLoading = false;
        }
    }

    loadData(): void {
        if (this.Config?.userState) {
            setTimeout(() => {
                if (this.Config?.userState) {
                    this.LoadUserState(this.Config.userState);
                }
            }, 0);
        }
        this.NotifyLoadComplete();
    }

    public GetCurrentTabLabel(): string {
        return CommunicationTabLabel(this.ActiveTab);
    }

    /** @deprecated Use {@link GetCurrentTabLabel}. */
    public getCurrentTabLabel(): string {
      return this.GetCurrentTabLabel();
    }

    // ================================================================
    // AI Agent Context & Client Tools
    //
    // 🚨 SAFETY BOUNDARY — NAVIGATIONAL + READ-ONLY-DISPLAY ONLY 🚨
    // The Communication dashboard sends real messages and manages providers and
    // templates. The agent context and client tools registered here are strictly
    // READ / FILTER / SEARCH / SELECT / NAVIGATE: tab switches, a refresh of
    // already-visible data, status/category filters + free-text search on the
    // (read-only) lists, selecting a visible row by id/name, and opening a
    // template / provider / log / run record in a tab.
    //
    // The following side-effecting operations that exist on this surface (in the
    // child resource components) are DELIBERATELY NOT exposed to the agent:
    //   - Sending / composing messages (onSend / new-message resource) — irreversible
    //     outbound side effect.
    //   - Creating / editing / deleting templates or providers — config mutation.
    //   - Any test-send / "send sample" action.
    // Context exposes only aggregate counts, the active filters/search, and the
    // salient DISPLAY names of visible rows — never message bodies, recipient lists,
    // provider credentials, or template content.
    // ================================================================

    /**
     * Publish the current Communication dashboard state to the AI agent via
     * NavigationService, then re-scope the tool set to the active tab. Re-invoked on
     * every meaningful state change (tab switch, refresh start/end, agent filter/select
     * action, and a tick after a tab mounts) so the agent always sees a fresh, read-only
     * snapshot. Only the ACTIVE surface's deep state is harvested — context is mode-scoped
     * to whatever tab is open, mirroring the Data Explorer pattern.
     */
    private publishAgentContext(): void {
        const context = BuildCommunicationAgentContext({
            ActiveTab: IsValidCommunicationTab(this.ActiveTab) ? this.ActiveTab : 'monitor',
            ActiveTabLabel: this.GetCurrentTabLabel(),
            VisitedTabs: Array.from(this.visitedTabs),
            IsRefreshing: this.IsRefreshing,
            Surface: this.harvestActiveSurface(),
        });
        this.navigationService.SetAgentContext(this, context);
        this.syncAgentToolsForMode();
    }

    /**
     * Harvest the deep, per-surface state slice for the ACTIVE tab from whichever child
     * resource component is mounted. Returns `{ Surface: 'none' }` when the active tab's
     * child isn't available (settings tab, or a tab restored from saved state whose
     * content hasn't loaded yet) — so context truthfully reports "not loaded" rather than
     * fabricating zeros.
     */
    private harvestActiveSurface(): CommunicationSurfaceContext {
        switch (this.ActiveTab) {
            case 'monitor':
                return this.harvestMonitorSurface();
            case 'logs':
                return this.harvestLogsSurface();
            case 'providers':
                return this.harvestProvidersSurface();
            case 'templates':
                return this.harvestTemplatesSurface();
            case 'runs':
                return this.harvestRunsSurface();
            case 'compliance':
            case 'settings':
                return this.harvestComplianceSurface();
            case 'new-message':
            default:
                return { Surface: 'none' };
        }
    }

    private harvestComplianceSurface(): CommunicationSurfaceContext {
        const c = this.complianceChild;
        if (!c) {
            return { Surface: 'none' };
        }
        return {
            Surface: 'compliance',
            ActiveAdminTab: c.ActiveTab,
            SenderCount: c.LoadedMetadata?.Senders.length ?? 0,
            RegimeCount: c.LoadedMetadata?.Regimes.length ?? 0,
            SendingDomainCount: c.LoadedMetadata?.SendingDomains.length ?? 0,
        };
    }

    private harvestMonitorSurface(): CommunicationSurfaceContext {
        const c = this.monitorChild;
        if (!c) {
            return { Surface: 'none' };
        }
        return {
            Surface: 'monitor',
            TotalSent: c.stats.totalSent,
            DeliveryRate: c.stats.deliveryRate,
            Pending: c.stats.pending,
            Failed: c.stats.failed,
            ProviderHealthNames: CapCommunicationList(c.providerHealth.map(p => p.Name)),
            ProviderHealthCount: c.providerHealth.length,
            ChannelNames: c.channelBreakdown.map(ch => ch.Name),
            RecentActivityNames: CapCommunicationList(
                c.recentLogs.map(l => `${l.CommunicationProviderMessageType || 'Message'} · ${l.CommunicationProvider || 'Unknown'} · ${l.Status}`),
            ),
        };
    }

    private harvestLogsSurface(): CommunicationSurfaceContext {
        const c = this.logsChild;
        if (!c) {
            return { Surface: 'none' };
        }
        return {
            Surface: 'logs',
            LogCount: c.logs.length,
            FilteredLogCount: c.filteredLogs.length,
            StatusFilter: c.statusFilter as CommunicationLogStatus,
            SearchText: c.SearchText,
            VisibleLogSummaries: CapCommunicationList(c.filteredLogs.map(l => this.logDisplayName(l))),
            SelectedItemId: this.selectedLog?.id ?? null,
            SelectedItemName: this.selectedLog?.name ?? null,
        };
    }

    private harvestProvidersSurface(): CommunicationSurfaceContext {
        const c = this.providersChild;
        if (!c) {
            return { Surface: 'none' };
        }
        return {
            Surface: 'providers',
            ProviderCount: c.providerCards.length,
            ActiveProviderCount: c.providerCards.filter(p => p.Entity.Status === 'Active').length,
            ProviderNames: CapCommunicationList(c.providerCards.map(p => p.Entity.Name)),
            CalendarCapableProviderNames: CapCommunicationList(
                c.providerCards.filter(p => p.Entity.SupportsCalendar).map(p => p.Entity.Name),
            ),
            FreeBusyCapableProviderNames: CapCommunicationList(
                c.providerCards.filter(p => p.Entity.SupportsFreeBusy).map(p => p.Entity.Name),
            ),
            EnterpriseScopeSummaries: CapCommunicationList(
                c.providerCards.map(
                    p => `${p.Entity.Name} · ${p.Entity.EnterpriseScopeMode || 'UtilityMailboxesOnly'} · ${p.Entity.AllowedEmailDomains || 'Any domain'}`,
                ),
            ),
            AgentUtilityMailboxCount: c.AgentUtilityMailboxes.length,
            AgentUtilityMailboxSummaries: CapCommunicationList(
                c.AgentUtilityMailboxes.map(
                    m => `${m.IdentityValue} · ${m.Agent || 'Unassigned'} · ${m.User ? ('Dedicated: ' + m.User) : 'Shared'}`,
                ),
            ),
            SelectedItemId: this.selectedProvider?.id ?? null,
            SelectedItemName: this.selectedProvider?.name ?? null,
        };
    }

    private harvestTemplatesSurface(): CommunicationSurfaceContext {
        const c = this.templatesChild;
        if (!c) {
            return { Surface: 'none' };
        }
        return {
            Surface: 'templates',
            TemplateCount: c.allTemplates.length,
            FilteredTemplateCount: c.filteredTemplates.length,
            CategoryFilter: c.categoryFilter,
            SearchText: c.SearchText,
            AvailableCategories: CapCommunicationList(c.categories),
            VisibleTemplateNames: CapCommunicationList(c.filteredTemplates.map(t => t.Entity.Name)),
            SelectedItemId: this.selectedTemplate?.id ?? null,
            SelectedItemName: this.selectedTemplate?.name ?? null,
        };
    }

    private harvestRunsSurface(): CommunicationSurfaceContext {
        const c = this.runsChild;
        if (!c) {
            return { Surface: 'none' };
        }
        return {
            Surface: 'runs',
            RunCount: c.runs.length,
            ActiveRunCount: c.summary.active,
            CompletedRunCount: c.summary.completed,
            SuccessRate: c.summary.successRate,
            VisibleRunSummaries: CapCommunicationList(c.runs.map(r => `${this.runDisplayName(r.ID)} · ${r.Status}`)),
            SelectedItemId: this.selectedRun?.id ?? null,
            SelectedItemName: this.selectedRun?.name ?? null,
        };
    }

    /** The display label the runs timeline shows for a run ("Run #<short-id>"). */
    private runDisplayName(id: string): string {
        return `Run #${(id || '').substring(0, 8)}`;
    }

    /**
     * The on-screen display summary for a log row ("<provider> · <type> · <status>"),
     * used both for context publishing and for name-based resolution by the agent's
     * Select/Open log tools — so the agent can refer to a row exactly as it's described
     * in context.
     */
    private logDisplayName(log: { CommunicationProvider?: string | null; CommunicationProviderMessageType?: string | null; Status: string }): string {
        return `${log.CommunicationProvider || 'Unknown'} · ${log.CommunicationProviderMessageType || 'Message'} · ${log.Status}`;
    }

    /** id+name candidates for the visible (filtered) log rows. Empty when the Logs tab isn't mounted. */
    private logCandidates(): CommunicationItemCandidate[] {
        return (this.logsChild?.filteredLogs ?? []).map(l => ({ ID: l.ID, Name: this.logDisplayName(l) }));
    }

    // -- Mode-scoped client tools -------------------------------------------------

    /**
     * Tracks which tool set was last registered, so the mode-scoped re-registration
     * ({@link syncAgentToolsForMode}) only fires on a tab transition rather than on
     * every state change.
     */
    private lastRegisteredToolMode: CommunicationTab | null = null;

    /**
     * Re-scope the agent's client tools to the ACTIVE tab. Each surface exposes a
     * different set of affordances (logs filter by status + search + select/open a log;
     * templates filter by category + search + select/open a template; providers select/
     * open a provider; runs select/open a run; monitor is read-only), so a logs-only tool
     * is never exposed while the Providers tab is open and vice-versa. The COMMON tools
     * (switch tab, refresh) are always present. Because {@link publishAgentContext} fires
     * on every state change but the tool set only changes on the tab flip, this guards on
     * {@link lastRegisteredToolMode} and only calls into NavigationService when the active
     * tab actually changes.
     */
    private syncAgentToolsForMode(): void {
        const mode = IsValidCommunicationTab(this.ActiveTab) ? this.ActiveTab : 'monitor';
        if (mode === this.lastRegisteredToolMode) {
            return;
        }
        this.lastRegisteredToolMode = mode;
        this.navigationService.SetAgentClientTools(this, [
            ...this.buildCommonTools(),
            ...this.buildSurfaceTools(mode),
        ]);
    }

    /**
     * Register the navigational / read-only client tools the agent may invoke. Called
     * once on mount; {@link syncAgentToolsForMode} re-registers the surface-scoped slice
     * on every tab change. See the SAFETY BOUNDARY comment above for the operations
     * intentionally NOT exposed.
     */
    private registerAgentClientTools(): void {
        this.lastRegisteredToolMode = null;
        this.syncAgentToolsForMode();
    }

    private buildAgentTool(
        name: string,
        description: string,
        parameterSchema: Record<string, unknown>,
        handler: (params: Record<string, unknown>) => Promise<unknown>,
    ): CommunicationAgentTool {
        return { Name: name, Description: description, ParameterSchema: parameterSchema, Handler: handler };
    }

    /** COMMON tools — available on EVERY tab (switch tab + refresh). */
    private buildCommonTools(): CommunicationAgentTool[] {
        return [
            this.buildAgentTool(
                'SwitchCommunicationTab',
                'Switch the active Communication dashboard tab. Valid tabs: new-message, monitor, logs, providers, templates, runs, compliance, settings.',
                {
                    type: 'object',
                    properties: { tab: { type: 'string', enum: [...COMMUNICATION_TABS] } },
                    required: ['tab'],
                },
                async (params) => this.handleSwitchTabTool(params),
            ),
            this.buildAgentTool(
                'RefreshCommunicationData',
                'Refresh the currently-displayed Communication data. Read-only — re-loads existing data, sends nothing.',
                { type: 'object', properties: {} },
                async () => {
                    this.OnRefresh();
                    return { Success: true };
                },
            ),
        ];
    }

    /** The surface-scoped tool slice for the active tab. */
    private buildSurfaceTools(mode: CommunicationTab): CommunicationAgentTool[] {
        switch (mode) {
            case 'logs':
                return this.buildLogsTools();
            case 'providers':
                return this.buildProvidersTools();
            case 'templates':
                return this.buildTemplatesTools();
            case 'runs':
                return this.buildRunsTools();
            case 'monitor':
            case 'settings':
            default:
                return [];
        }
    }

    private buildLogsTools(): CommunicationAgentTool[] {
        return [
            this.buildAgentTool(
                'FilterLogsBy',
                "Filter the message-log list by delivery status. Valid statuses: Complete, In-Progress, Failed, Pending, or '' to clear.",
                {
                    type: 'object',
                    properties: { status: { type: 'string', enum: [...COMMUNICATION_LOG_STATUSES] } },
                    required: ['status'],
                },
                async (params) => this.handleFilterLogsTool(params),
            ),
            this.buildAgentTool(
                'SearchLogs',
                'Type into the log-list search box to filter logs by provider, message type, status, or error text.',
                { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                async (params) => this.handleSearchLogsTool(params),
            ),
            this.buildAgentTool(
                'SelectLog',
                'Select a visible message-log row by its id or a display value (provider / message type / status). Read-only — records the selection so it can be opened or referenced.',
                { type: 'object', properties: { log: { type: 'string' } }, required: ['log'] },
                async (params) => this.handleSelectLogTool(params),
            ),
            this.buildAgentTool(
                'OpenLog',
                'Open a message-log record in a tab by id or display value. Defaults to the currently-selected log when no argument is given. Read-only navigation.',
                { type: 'object', properties: { log: { type: 'string' } } },
                async (params) => this.handleOpenLogTool(params),
            ),
        ];
    }

    private buildProvidersTools(): CommunicationAgentTool[] {
        return [
            this.buildAgentTool(
                'SelectProvider',
                'Select a configured provider card by its name or id. Read-only — records the selection so it can be opened or referenced.',
                { type: 'object', properties: { provider: { type: 'string' } }, required: ['provider'] },
                async (params) => this.handleSelectProviderTool(params),
            ),
            this.buildAgentTool(
                'OpenProvider',
                'Open a provider record in a tab by name or id. Defaults to the currently-selected provider when no argument is given. Read-only navigation — does NOT edit the provider.',
                { type: 'object', properties: { provider: { type: 'string' } } },
                async (params) => this.handleOpenProviderTool(params),
            ),
        ];
    }

    private buildTemplatesTools(): CommunicationAgentTool[] {
        return [
            this.buildAgentTool(
                'FilterTemplatesByCategory',
                "Filter the template list by category, or pass '' to clear the filter.",
                { type: 'object', properties: { category: { type: 'string' } }, required: ['category'] },
                async (params) => this.handleFilterTemplatesTool(params),
            ),
            this.buildAgentTool(
                'SearchTemplates',
                'Type into the template-list search box to filter templates by name, description, or category.',
                { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                async (params) => this.handleSearchTemplatesTool(params),
            ),
            this.buildAgentTool(
                'SelectTemplate',
                'Select a visible template by its name or id. Read-only — records the selection so it can be opened or referenced.',
                { type: 'object', properties: { template: { type: 'string' } }, required: ['template'] },
                async (params) => this.handleSelectTemplateTool(params),
            ),
            this.buildAgentTool(
                'OpenTemplate',
                'Open a template record in a tab by name or id. Defaults to the currently-selected template when no argument is given. Read-only navigation — does NOT edit the template.',
                { type: 'object', properties: { template: { type: 'string' } } },
                async (params) => this.handleOpenTemplateTool(params),
            ),
        ];
    }

    private buildRunsTools(): CommunicationAgentTool[] {
        return [
            this.buildAgentTool(
                'SelectRun',
                'Select a visible bulk-run by its id or display label ("Run #<short-id>"). Read-only — records the selection so it can be opened or referenced.',
                { type: 'object', properties: { run: { type: 'string' } }, required: ['run'] },
                async (params) => this.handleSelectRunTool(params),
            ),
            this.buildAgentTool(
                'OpenRun',
                'Open a bulk communication-run record in a tab by id or display label. Defaults to the currently-selected run when no argument is given. Read-only navigation.',
                { type: 'object', properties: { run: { type: 'string' } } },
                async (params) => this.handleOpenRunTool(params),
            ),
        ];
    }

    // -- Tolerant tool handlers ---------------------------------------------------

    private handleSwitchTabTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateEnumParam(params?.['tab'], this.NavigationItems as readonly string[], 'tab');
        if (!v.ok) {
            return v.result;
        }
        this.OnTabChange(v.value);
        return { Success: true };
    }

    private handleFilterLogsTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateEnumParam(params?.['status'], COMMUNICATION_LOG_STATUSES, 'status');
        if (!v.ok) {
            return v.result;
        }
        if (!this.logsChild) {
            return { Success: false, ErrorMessage: 'The Logs tab is not open. Switch to the Logs tab before filtering logs.' };
        }
        this.logsChild.onStatusFilter(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleSearchLogsTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['query'], 'query');
        if (!v.ok) {
            return v.result;
        }
        if (!this.logsChild) {
            return { Success: false, ErrorMessage: 'The Logs tab is not open. Switch to the Logs tab before searching logs.' };
        }
        this.logsChild.onSearchValue(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleSelectLogTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['log'], 'log');
        if (!v.ok) {
            return v.result;
        }
        if (!this.logsChild) {
            return { Success: false, ErrorMessage: 'The Logs tab is not open. Switch to the Logs tab first.' };
        }
        const match = ResolveCommunicationItem(v.value, this.logCandidates());
        if (!match) {
            return { Success: false, ErrorMessage: `No visible log matches "${v.value}".` };
        }
        this.selectedLog = { id: match.ID, name: match.Name };
        this.publishAgentContext();
        return { Success: true };
    }

    private handleOpenLogTool(params: Record<string, unknown>): CommunicationToolResult {
        const ref = typeof params?.['log'] === 'string' ? (params['log'] as string) : '';
        if (ref && this.logsChild) {
            const match = ResolveCommunicationItem(ref, this.logCandidates());
            if (match) {
                this.selectedLog = { id: match.ID, name: match.Name };
            }
        }
        if (!this.selectedLog) {
            return { Success: false, ErrorMessage: 'No log to open. Select a log first or pass an id / display value.' };
        }
        this.navigationService.OpenEntityRecord('MJ: Communication Logs', CompositeKey.FromID(this.selectedLog.id));
        return { Success: true };
    }

    private handleSelectProviderTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['provider'], 'provider');
        if (!v.ok) {
            return v.result;
        }
        if (!this.providersChild) {
            return { Success: false, ErrorMessage: 'The Providers tab is not open. Switch to the Providers tab first.' };
        }
        const candidates: CommunicationItemCandidate[] = this.providersChild.providerCards.map(p => ({ ID: p.Entity.ID, Name: p.Entity.Name }));
        const match = ResolveCommunicationItem(v.value, candidates);
        if (!match) {
            return { Success: false, ErrorMessage: `No provider matches "${v.value}".` };
        }
        this.selectedProvider = { id: match.ID, name: match.Name };
        this.publishAgentContext();
        return { Success: true };
    }

    private handleOpenProviderTool(params: Record<string, unknown>): CommunicationToolResult {
        const ref = typeof params?.['provider'] === 'string' ? (params['provider'] as string) : '';
        if (ref && this.providersChild) {
            const candidates: CommunicationItemCandidate[] = this.providersChild.providerCards.map(p => ({ ID: p.Entity.ID, Name: p.Entity.Name }));
            const match = ResolveCommunicationItem(ref, candidates);
            if (match) {
                this.selectedProvider = { id: match.ID, name: match.Name };
            }
        }
        if (!this.selectedProvider) {
            return { Success: false, ErrorMessage: 'No provider to open. Select a provider first or pass a name / id.' };
        }
        this.navigationService.OpenEntityRecord('MJ: Communication Providers', CompositeKey.FromID(this.selectedProvider.id));
        return { Success: true };
    }

    private handleFilterTemplatesTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['category'], 'category');
        if (!v.ok) {
            return v.result;
        }
        if (!this.templatesChild) {
            return { Success: false, ErrorMessage: 'The Templates tab is not open. Switch to the Templates tab first.' };
        }
        this.templatesChild.onCategoryFilter(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleSearchTemplatesTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['query'], 'query');
        if (!v.ok) {
            return v.result;
        }
        if (!this.templatesChild) {
            return { Success: false, ErrorMessage: 'The Templates tab is not open. Switch to the Templates tab first.' };
        }
        this.templatesChild.onSearchValue(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleSelectTemplateTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['template'], 'template');
        if (!v.ok) {
            return v.result;
        }
        if (!this.templatesChild) {
            return { Success: false, ErrorMessage: 'The Templates tab is not open. Switch to the Templates tab first.' };
        }
        const candidates: CommunicationItemCandidate[] = this.templatesChild.filteredTemplates.map(t => ({ ID: t.Entity.ID, Name: t.Entity.Name }));
        const match = ResolveCommunicationItem(v.value, candidates);
        if (!match) {
            return { Success: false, ErrorMessage: `No visible template matches "${v.value}".` };
        }
        this.selectedTemplate = { id: match.ID, name: match.Name };
        this.publishAgentContext();
        return { Success: true };
    }

    private handleOpenTemplateTool(params: Record<string, unknown>): CommunicationToolResult {
        const ref = typeof params?.['template'] === 'string' ? (params['template'] as string) : '';
        if (ref && this.templatesChild) {
            const candidates: CommunicationItemCandidate[] = this.templatesChild.filteredTemplates.map(t => ({ ID: t.Entity.ID, Name: t.Entity.Name }));
            const match = ResolveCommunicationItem(ref, candidates);
            if (match) {
                this.selectedTemplate = { id: match.ID, name: match.Name };
            }
        }
        if (!this.selectedTemplate) {
            return { Success: false, ErrorMessage: 'No template to open. Select a template first or pass a name / id.' };
        }
        this.navigationService.OpenEntityRecord('MJ: Templates', CompositeKey.FromID(this.selectedTemplate.id));
        return { Success: true };
    }

    private handleSelectRunTool(params: Record<string, unknown>): CommunicationToolResult {
        const v = ValidateStringParam(params?.['run'], 'run');
        if (!v.ok) {
            return v.result;
        }
        if (!this.runsChild) {
            return { Success: false, ErrorMessage: 'The Runs tab is not open. Switch to the Runs tab first.' };
        }
        const candidates: CommunicationItemCandidate[] = this.runsChild.runs.map(r => ({ ID: r.ID, Name: this.runDisplayName(r.ID) }));
        const match = ResolveCommunicationItem(v.value, candidates);
        if (!match) {
            return { Success: false, ErrorMessage: `No visible run matches "${v.value}".` };
        }
        this.selectedRun = { id: match.ID, name: match.Name };
        this.publishAgentContext();
        return { Success: true };
    }

    private handleOpenRunTool(params: Record<string, unknown>): CommunicationToolResult {
        const ref = typeof params?.['run'] === 'string' ? (params['run'] as string) : '';
        if (ref && this.runsChild) {
            const candidates: CommunicationItemCandidate[] = this.runsChild.runs.map(r => ({ ID: r.ID, Name: this.runDisplayName(r.ID) }));
            const match = ResolveCommunicationItem(ref, candidates);
            if (match) {
                this.selectedRun = { id: match.ID, name: match.Name };
            }
        }
        if (!this.selectedRun) {
            return { Success: false, ErrorMessage: 'No run to open. Select a run first or pass an id / display label.' };
        }
        this.navigationService.OpenEntityRecord('MJ: Communication Runs', CompositeKey.FromID(this.selectedRun.id));
        return { Success: true };
    }
}
