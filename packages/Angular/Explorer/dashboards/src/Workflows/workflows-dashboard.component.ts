import { WorkflowStudioComponent, type WorkflowStudioContext } from '@memberjunction/ng-workflow-studio';
import type { WorkflowOpenDraftOutput, WorkflowPublishOutput } from '@memberjunction/ai-core-plus';
import type { WorkflowAccountBinding } from '@memberjunction/workflow-studio-core/dom';
import type { PendingAttachment } from '@memberjunction/ng-composer';
import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, ViewChild, ViewContainerRef, inject } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    MJAIAgentCategoryEntity,
    MJAIAgentEntity,
    MJAIAgentStepEntity,
    MJAIAgentStepPathEntity,
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJRecordArtifactEntity,
    MJScheduledJobEntity,
    MJTaskEntity,
    ResourceData,
    UserInfoEngine,
    MJEnvironmentEntityExtended,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual, NormalizeUUID, SafeJSONParse } from '@memberjunction/global';
import { BaseDashboard } from '@memberjunction/ng-shared';
import { LoadWorkflowEventAgents } from './workflow-triggers';
import { AITestHarnessDialogService } from '@memberjunction/ng-ai-test-harness';
import type { FilterFieldConfig, ViewToggleOption } from '@memberjunction/ng-ui-components';
import {
    BuildBlueprintSvgLayout,
    BuildRunSparkBars,
    FormatShortDuration,
} from './workflow-blueprint.util';
import {
    BuildWorkflowFolderSummary,
    ClampCatalogSidebarWidth,
    DEFAULT_SIDEBAR_WIDTH_PCT,
    FilterAndSortWorkflows,
    IsFolderAvailable,
    LoadWorkflowCatalogPrefs,
    SaveWorkflowCatalogPrefs,
    type WorkflowCatalogPrefStore,
    type WorkflowCatalogSortField,
    type WorkflowFolderSummary,
} from './workflow-catalog-prefs.util';
import type {
    PendingPersonDecision,
    WorkflowDraftRequest,
    WorkflowListItem,
    WorkflowsCatalogViewMode,
    WorkflowTriggerKind,
} from './workflows.types';

type WorkflowsAgentTool = {
    Name: string;
    Description: string;
    ParameterSchema: Record<string, unknown>;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
};

export type WorkflowStudioTab = 'canvas' | 'runs';

export interface StudioWorkflowRunItem {
    ID: string;
    Name: string;
    Status: MJTaskEntity['Status'];
    StartedAt: Date | null;
    CompletedAt: Date | null;
    Duration: string;
}

/**
 * The Workflows app — Spatial-First Hybrid Catalog (Blueprint Gallery + Ops Table),
 * Split-Compiler Create Front Door, and In-App Authoring Studio (reusing `<mj-flow-agent-editor>`
 * and `<mj-agent-invocations>` 100% DRY).
 */
@Component({
    standalone: false,
    selector: 'mj-workflows-dashboard',
    templateUrl: './workflows-dashboard.component.html',
    styleUrls: ['./workflows-dashboard.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
@RegisterClass(BaseDashboard, 'WorkflowsDashboard')
export class WorkflowsDashboardComponent extends BaseDashboard implements AfterViewInit, OnDestroy {
    /** Optional tab ResourceData forwarded by `<mj-workflows-resource>` so query-param updates know their tab ID. */
    @Input()
    public set HostData(value: ResourceData | undefined) {
        if (value) {
            this.Data = value;
        }
    }

    public IsLoading = false;
    public Workflows: WorkflowListItem[] = [];
    public Categories: Array<{ ID: string; Name: string; ParentID: string | null }> = [];
    public LoadError: string | null = null;

    /** Category / Folder sidebar & sorting preferences (persisted via UserInfoEngine). */
    public SidebarCollapsed = false;
    public SidebarWidthPct = DEFAULT_SIDEBAR_WIDTH_PCT;
    public SelectedFolder = 'all';
    public SortBy: WorkflowCatalogSortField = 'updated';
    public SortDesc = true;

    public readonly SortOptions: ReadonlyArray<{ Value: WorkflowCatalogSortField; Label: string }> = [
        { Value: 'updated', Label: 'Recently updated' },
        { Value: 'name', Label: 'Name' },
        { Value: 'steps', Label: 'Step count' },
        { Value: 'status', Label: 'Status' },
    ];

    /** Search & filter state for the catalog. */
    public SearchText = '';
    public FilterValues: Record<string, unknown> = {
        status: 'all',
        trigger: 'all',
        feature: 'all',
    };

    public readonly FilterFields: FilterFieldConfig[] = [
        {
            key: 'status',
            label: 'Status',
            type: 'chips',
            options: [
                { text: 'All', value: 'all' },
                { text: 'Active', value: 'Active' },
                { text: 'Pending', value: 'Pending' },
                { text: 'Disabled', value: 'Disabled' },
            ],
        },
        {
            key: 'trigger',
            label: 'Starts By',
            type: 'chips',
            options: [
                { text: 'All', value: 'all' },
                { text: 'On demand', value: 'manual' },
                { text: 'Scheduled', value: 'schedule' },
                { text: 'Event', value: 'event' },
            ],
        },
        {
            key: 'feature',
            label: 'Capabilities',
            type: 'chips',
            options: [
                { text: 'Any', value: 'all' },
                { text: 'Has Person Step', value: 'human' },
                { text: 'Has Loop', value: 'loop' },
            ],
        },
    ];

    public readonly ViewOptions: ViewToggleOption[] = [
        { key: 'blueprints', label: 'Blueprints', icon: 'fa-solid fa-table-cells-large' },
        { key: 'table', label: 'Ops Table', icon: 'fa-solid fa-list' },
    ];

    public ViewMode: WorkflowsCatalogViewMode = 'blueprints';

    /** Conditional Person-Approval Inbox banner items. */
    public PendingDecisions: PendingPersonDecision[] = [];
    public ActiveRunningCount = 0;

    /** True while the Create Front Door is open. */
    public IsCreating = false;
    public IsSaving = false;
    public SaveWarning: string | null = null;
    public SaveError: string | null = null;

    /** Active workflow opened inside the In-App Authoring Studio, or null when browsing catalog. */
    public ActiveStudioWorkflow: WorkflowListItem | null = null;
    @ViewChild(WorkflowStudioComponent) private studio?: WorkflowStudioComponent;
    public RequestClose(): void {
        if (this.studio?.Dirty) { this.StudioTab = 'canvas'; this.studio.DiscardPrompt = true; }
        else this.OnBackToCatalog();
    }
    public NewDraft: WorkflowDraftRequest | null = null;
    public DraftArtifactID: string | null = null;
    public StartPreview = false;
    public AgentManagerOpen = false;
    public AgentManagerID: string | null = null;
    public ManagerError = '';
    public ChatConversation: MJConversationEntity | null = null;
    public ComposerBrief: string | null = null;
    public ChatPendingMessage: string | null = null;
    public ChatAttachments: PendingAttachment[] | null = null;
    public ChatContext: Record<string,string | null> = {};
    public Context: WorkflowStudioContext | null = null;
    public get EnvironmentID(): string {
        return this.Data?.Configuration?.['environmentId'] || MJEnvironmentEntityExtended.DefaultEnvironmentID;
    }
    public get ArtifactEntityID(): string | null { return this.ProviderToUse.EntityByName('MJ: Artifacts')?.ID ?? null; }
    public StudioTab: WorkflowStudioTab = 'canvas';
    public StudioRuns: StudioWorkflowRunItem[] = [];
    public StudioRunsLoading = false;
    public SelectedStudioRunID: string | null = null;
    private pendingWorkflowQueryID: string | null = null;

    private readonly testHarnessDialog = inject(AITestHarnessDialogService);
    private readonly viewContainerRef = inject(ViewContainerRef);

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Workflows';
    }

    private readonly catalogPrefStore: WorkflowCatalogPrefStore = {
        Get: (key) => UserInfoEngine.Instance.GetSetting(key),
        Set: (key, value) => UserInfoEngine.Instance.SetSettingDebounced(key, value),
    };

    initDashboard(): void {
        const prefs = LoadWorkflowCatalogPrefs(this.catalogPrefStore);
        if (prefs.ViewMode) this.ViewMode = prefs.ViewMode;
        if (typeof prefs.SidebarCollapsed === 'boolean') this.SidebarCollapsed = prefs.SidebarCollapsed;
        if (typeof prefs.SidebarWidthPct === 'number') this.SidebarWidthPct = prefs.SidebarWidthPct;
        if (prefs.SelectedFolder) this.SelectedFolder = prefs.SelectedFolder;
        if (prefs.SortBy) this.SortBy = prefs.SortBy;
        if (typeof prefs.SortDesc === 'boolean') this.SortDesc = prefs.SortDesc;
        if (prefs.FilterValues) {
            this.FilterValues = {
                status: prefs.FilterValues['status'] ?? 'all',
                trigger: prefs.FilterValues['trigger'] ?? 'all',
                feature: prefs.FilterValues['feature'] ?? 'all',
            };
        }
        const params = this.GetQueryParams();
        this.applyParams(params);
    }

    public override ngOnDestroy(): void {
        try {
            void UserInfoEngine.Instance.FlushPendingSettings();
        } catch {
            // Engine may not be bootstrapped in unit tests.
        }
        super.ngOnDestroy();
    }

    private persistCatalogPrefs(): void {
        SaveWorkflowCatalogPrefs(this.catalogPrefStore, {
            ViewMode: this.ViewMode,
            SidebarCollapsed: this.SidebarCollapsed,
            SidebarWidthPct: this.SidebarWidthPct,
            SelectedFolder: this.SelectedFolder,
            SortBy: this.SortBy,
            SortDesc: this.SortDesc,
            FilterValues: {
                status: String(this.FilterValues['status'] ?? 'all'),
                trigger: String(this.FilterValues['trigger'] ?? 'all'),
                feature: String(this.FilterValues['feature'] ?? 'all'),
            },
        });
    }

    ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    /** Public seam so `<mj-workflows-resource>` forwards tab query params cleanly. */
    public ApplyQueryParams(params: Record<string, string>, source: 'popstate' | 'deeplink'): void {
        this.OnQueryParamsChanged(params, source);
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyParams(params);
        this.cdr.markForCheck();
    }

    private applyParams(params: Record<string, string>): void {
        if (params['view'] === 'blueprints' || params['view'] === 'table') {
            this.ViewMode = params['view'];
        }
        if (params['tab'] === 'canvas' || params['tab'] === 'runs') {
            this.StudioTab = params['tab'];
        }
        if (params['draft']) {
            if (!UUIDsEqual(this.DraftArtifactID,params['draft']) && !UUIDsEqual(this.Context?.ArtifactID,params['draft'])) {
                this.resetStudio();
                this.DraftArtifactID = params['draft'];
                this.ActiveStudioWorkflow = this.newItem('Workflow draft');
            }
            return;
        }
        const wfId = params['workflow'] ?? null;
        if (wfId) {
            this.IsCreating = false;
            if (!UUIDsEqual(this.ActiveStudioWorkflow?.ID,wfId)) {
                this.resetStudio();
                this.StudioTab = params['tab'] === 'runs' ? 'runs' : 'canvas';
            }
            const match = this.Workflows.find((w) => UUIDsEqual(w.ID, wfId));
            if (match) {
                this.ActiveStudioWorkflow = match;
                this.pendingWorkflowQueryID = null;
            } else {
                this.pendingWorkflowQueryID = wfId;
            }
        } else {
            this.resetStudio();
            this.ActiveStudioWorkflow = null;
            this.pendingWorkflowQueryID = null;
        }
    }

    public get ActiveFilterCount(): number {
        let count = 0;
        if (this.FilterValues['status'] && this.FilterValues['status'] !== 'all') count++;
        if (this.FilterValues['trigger'] && this.FilterValues['trigger'] !== 'all') count++;
        if (this.FilterValues['feature'] && this.FilterValues['feature'] !== 'all') count++;
        return count;
    }

    public get FolderSummary(): WorkflowFolderSummary {
        return BuildWorkflowFolderSummary(this.Categories, this.Workflows);
    }

    public get ActiveFolderLabel(): string {
        if (this.SelectedFolder === 'all') return 'All Workflows';
        if (this.SelectedFolder === 'status:Active') return 'Active';
        if (this.SelectedFolder === 'status:Drafts') return 'Drafts';
        if (this.SelectedFolder === 'status:Disabled') return 'Disabled';
        if (this.SelectedFolder === 'category:uncategorized') return 'Uncategorized';
        if (this.SelectedFolder.startsWith('category:')) {
            const id = this.SelectedFolder.slice('category:'.length);
            return this.Categories.find((c) => UUIDsEqual(c.ID, id))?.Name ?? 'Category';
        }
        return 'All Workflows';
    }

    public get FilteredWorkflows(): WorkflowListItem[] {
        return FilterAndSortWorkflows(this.Workflows, {
            Folder: this.SelectedFolder,
            SearchText: this.SearchText,
            FilterValues: this.FilterValues,
            SortBy: this.SortBy,
            SortDesc: this.SortDesc,
            Categories: this.Categories,
        });
    }

    /**
     * Loads saved workflows, their step/path topologies for miniature SVG Blueprints,
     * reconciled trigger metadata, recent 10-run health telemetry, and pending Person decisions.
     */
    async loadData(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const [agentsRes, categoriesRes, jobsRes, runsRes, humanTasksRes, eventAgents, draftLinksRes, workflowArtifactsRes] = await Promise.all([
                rv.RunView<MJAIAgentEntity>({
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `TypeID IN (SELECT ID FROM __mj.vwAIAgentTypes WHERE Name='Flow')`,
                    OrderBy: '__mj_UpdatedAt DESC',
                    ResultType: 'entity_object',
                }),
                rv.RunView<MJAIAgentCategoryEntity>({
                    EntityName: 'MJ: AI Agent Categories',
                    ExtraFilter: `Status='Active'`,
                    OrderBy: 'Name ASC',
                    ResultType: 'entity_object',
                }),
                rv.RunView<MJScheduledJobEntity>({
                    EntityName: 'MJ: Scheduled Jobs',
                    ExtraFilter: `Status='Active'`,
                    ResultType: 'entity_object',
                }),
                rv.RunView<MJTaskEntity>({
                    EntityName: 'MJ: Tasks',
                    ExtraFilter: `ParentID IS NULL`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 200,
                    ResultType: 'entity_object',
                    BypassCache: true,
                }),
                rv.RunView<MJTaskEntity>({
                    EntityName: 'MJ: Tasks',
                    ExtraFilter: `ParentID IS NOT NULL AND StepType='Human' AND Status='In Progress'`,
                    OrderBy: 'StartedAt DESC',
                    MaxRows: 10,
                    ResultType: 'entity_object',
                    BypassCache: true,
                }),
                LoadWorkflowEventAgents(this.ProviderToUse),
                rv.RunView<Pick<MJRecordArtifactEntity, 'RecordID' | 'ArtifactID' | 'PinnedArtifactVersionID'>>({
                    EntityName: 'MJ: Record Artifacts',
                    ExtraFilter: `Role='Workflow Draft'`,
                    Fields: ['RecordID', 'ArtifactID', 'PinnedArtifactVersionID'],
                    ResultType: 'simple',
                }),
                rv.RunView<Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | '__mj_UpdatedAt'>>({
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `TypeID IN (SELECT ID FROM __mj.vwArtifactTypes WHERE Name='Workflow') AND EnvironmentID='${this.EnvironmentID}'`,
                    Fields: ['ID', 'Name', 'Description', '__mj_UpdatedAt'],
                    OrderBy: '__mj_UpdatedAt DESC',
                    ResultType: 'simple',
                }),
            ]);

            if (!agentsRes.Success) {
                this.LoadError = agentsRes.ErrorMessage ?? 'Workflows could not be loaded.';
                this.Workflows = [];
                return;
            }

            const agents = (agentsRes.Results ?? []).filter(agent => agent.InstantiationMode !== 'Required');
            const categoryRows = categoriesRes.Success ? (categoriesRes.Results ?? []) : [];
            this.Categories = categoryRows.map((c) => ({
                ID: c.ID,
                Name: c.Name,
                ParentID: c.ParentID ?? null,
            }));
            const categoryNameById = new Map<string, string>(
                this.Categories.map((c) => [NormalizeUUID(c.ID), c.Name]),
            );
            const agentIds = agents.map((a) => a.ID);

            // Load steps and paths in parallel for miniature Blueprint SVG previews
            const stepsByAgent = new Map<string, MJAIAgentStepEntity[]>();
            const pathsByAgent = new Map<string, MJAIAgentStepPathEntity[]>();
            if (agentIds.length > 0) {
                const inClause = agentIds.map((id) => `'${id}'`).join(',');
                const [stepsRes, pathsRes] = await Promise.all([
                    rv.RunView<MJAIAgentStepEntity>({
                        EntityName: 'MJ: AI Agent Steps',
                        ExtraFilter: `AgentID IN (${inClause})`,
                        ResultType: 'entity_object',
                    }),
                    rv.RunView<MJAIAgentStepPathEntity>({
                        EntityName: 'MJ: AI Agent Step Paths',
                        ExtraFilter: `OriginStepID IN (SELECT ID FROM [__mj].[vwAIAgentSteps] WHERE AgentID IN (${inClause}))`,
                        ResultType: 'entity_object',
                    }),
                ]);

                const stepToAgent = new Map<string, string>();
                if (stepsRes.Success) {
                    for (const step of stepsRes.Results ?? []) {
                        const aid = step.AgentID.toLowerCase();
                        stepToAgent.set(step.ID.toLowerCase(), aid);
                        const list = stepsByAgent.get(aid) ?? [];
                        list.push(step);
                        stepsByAgent.set(aid, list);
                    }
                }
                if (pathsRes.Success) {
                    for (const p of pathsRes.Results ?? []) {
                        const aid = stepToAgent.get(p.OriginStepID.toLowerCase());
                        if (!aid) continue;
                        const list = pathsByAgent.get(aid) ?? [];
                        list.push(p);
                        pathsByAgent.set(aid, list);
                    }
                }
            }

            // Reconcile Scheduled Jobs by inspecting Configuration JSON for AgentID
            const scheduleByAgent = new Map<string, string>();
            if (jobsRes.Success) {
                for (const job of jobsRes.Results ?? []) {
                    const cfg = SafeJSONParse<{ WorkflowAgentID?: string; AgentID?: string }>(job.Configuration ?? '');
                    const id = cfg?.WorkflowAgentID ?? cfg?.AgentID;
                    if (id) scheduleByAgent.set(NormalizeUUID(id), job.CronExpression ? `Schedule (${job.CronExpression})` : `Schedule · ${job.Name}`);
                }
            }

            // Group recent runs by AgentID and compute live running count
            const allRuns = runsRes.Success ? (runsRes.Results ?? []) : [];
            this.ActiveRunningCount = allRuns.filter((r) => r.Status === 'In Progress').length;
            const runsByAgent = new Map<string, MJTaskEntity[]>();
            const runNameByID = new Map<string, string>();
            for (const r of allRuns) {
                runNameByID.set(r.ID.toLowerCase(), r.Name);
                if (!r.AgentID) continue;
                const key = r.AgentID.toLowerCase();
                const list = runsByAgent.get(key) ?? [];
                list.push(r);
                runsByAgent.set(key, list);
            }

            // Pending Person Decisions inbox
            this.PendingDecisions = (humanTasksRes.Success ? (humanTasksRes.Results ?? []) : []).map((t) => ({
                TaskID: t.ID,
                ParentTaskID: t.ParentID ?? t.ID,
                StepName: t.Name,
                WorkflowName: runNameByID.get((t.ParentID ?? '').toLowerCase()) ?? 'Workflow Run',
                StartedAt: t.StartedAt,
            }));

            const linkedArtifactIds = new Set<string>();
            const unpinnedDraftAgentIds = new Set<string>();
            const draftLinks = draftLinksRes.Success ? (draftLinksRes.Results ?? []) : [];
            if (draftLinks.length > 0) {
                const artIdsToCheck = [...new Set(draftLinks.map((l) => l.ArtifactID).filter((id): id is string => !!id))];
                const latestVersionByArtifact = new Map<string, string>();
                if (artIdsToCheck.length > 0) {
                    const artInClause = artIdsToCheck.map((id) => `'${id}'`).join(',');
                    const versionsRes = await rv.RunView<Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'VersionNumber'>>({
                        EntityName: 'MJ: Artifact Versions',
                        ExtraFilter: `ArtifactID IN (${artInClause})`,
                        Fields: ['ID', 'ArtifactID', 'VersionNumber'],
                        OrderBy: 'VersionNumber DESC',
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                    });
                    if (versionsRes.Success) {
                        for (const ver of versionsRes.Results ?? []) {
                            const key = NormalizeUUID(ver.ArtifactID);
                            if (!latestVersionByArtifact.has(key)) {
                                latestVersionByArtifact.set(key, ver.ID);
                            }
                        }
                    }
                }
                for (const link of draftLinks) {
                    if (link.ArtifactID) linkedArtifactIds.add(NormalizeUUID(link.ArtifactID));
                    if (!link.RecordID) continue;
                    const latestVerId = link.ArtifactID ? latestVersionByArtifact.get(NormalizeUUID(link.ArtifactID)) : undefined;
                    if (!link.PinnedArtifactVersionID || (latestVerId && !UUIDsEqual(latestVerId, link.PinnedArtifactVersionID))) {
                        unpinnedDraftAgentIds.add(NormalizeUUID(link.RecordID));
                    }
                }
            }

            const agentItems: WorkflowListItem[] = agents.map((a) => {
                const key = a.ID.toLowerCase();
                const steps = stepsByAgent.get(key) ?? [];
                const paths = pathsByAgent.get(key) ?? [];
                const agentRuns = runsByAgent.get(key) ?? [];
                const health = BuildRunSparkBars(agentRuns);
                const scheduleLabel = scheduleByAgent.get(NormalizeUUID(a.ID));
                const event = eventAgents?.Has(a.ID);
                const triggerKind: WorkflowTriggerKind | undefined = scheduleLabel ? 'schedule' : event ? 'event'
                    : eventAgents && jobsRes.Success ? 'manual' : undefined;
                const triggerSummary = [scheduleLabel, event ? 'Event · Record change' : null].filter(Boolean).join(' · ')
                    || (triggerKind ? 'On Demand' : 'Trigger details unavailable');

                const categoryId = a.CategoryID ?? null;
                const categoryName = categoryId
                    ? (categoryNameById.get(NormalizeUUID(categoryId)) ?? a.Category ?? null)
                    : null;

                return {
                    ID: a.ID,
                    Name: a.Name ?? '(unnamed workflow)',
                    Description: a.Description,
                    CategoryID: categoryId,
                    CategoryName: categoryName,
                    HasUnpublishedDraft: unpinnedDraftAgentIds.has(NormalizeUUID(a.ID)),
                    Status: a.Status,
                    TriggerSummary: triggerSummary,
                    TriggerKind: triggerKind,
                    HasEventTrigger: event,
                    UpdatedAt: a.__mj_UpdatedAt,
                    IconClass: a.IconClass || 'fa-solid fa-diagram-project',
                    StepCount: steps.length,
                    HasHumanStep: steps.some((s) => s.StepType === 'Human'),
                    HasLoop: steps.some((s) => s.StepType === 'ForEach' || s.StepType === 'While' || !!s.LoopBodyType),
                    RecentBars: health.RecentBars,
                    HealthPercent: health.HealthPercent,
                    P50Duration: health.P50Duration,
                    LastRunStatus: health.LastRunStatus,
                    BlueprintSvg: BuildBlueprintSvgLayout(
                        steps.map((s) => ({ ID: s.ID, StepType: s.StepType, LoopType: s.LoopBodyType })),
                        paths.map((p) => ({ OriginStepID: p.OriginStepID, DestinationStepID: p.DestinationStepID })),
                    ),
                    ExposeAsAction: a.ExposeAsAction,
                };
            });

            const standaloneDraftItems: WorkflowListItem[] = [];
            if (draftLinksRes.Success && workflowArtifactsRes.Success) {
                for (const art of workflowArtifactsRes.Results ?? []) {
                    if (linkedArtifactIds.has(NormalizeUUID(art.ID))) continue;
                    standaloneDraftItems.push({
                        ID: `draft:${art.ID}`,
                        DraftArtifactID: art.ID,
                        IsUnpublishedDraft: true,
                        HasUnpublishedDraft: true,
                        Name: art.Name || 'Untitled workflow draft',
                        Description: art.Description ?? null,
                        CategoryID: null,
                        CategoryName: null,
                        Status: 'Pending',
                        TriggerSummary: 'Draft · Not yet published',
                        TriggerKind: 'manual',
                        UpdatedAt: art.__mj_UpdatedAt ?? null,
                        IconClass: 'fa-solid fa-file-pen',
                        StepCount: 0,
                    });
                }
            }

            this.Workflows = [...standaloneDraftItems, ...agentItems];

            if (!IsFolderAvailable(this.SelectedFolder, this.FolderSummary)) {
                this.SelectedFolder = 'all';
                this.persistCatalogPrefs();
            }

            // Resolve pending deep-link workflow if any, or refresh active studio reference
            const targetId = this.pendingWorkflowQueryID ?? this.ActiveStudioWorkflow?.ID ?? null;
            if (targetId) {
                const found = this.Workflows.find((w) => UUIDsEqual(w.ID, targetId)) ?? null;
                this.ActiveStudioWorkflow = found;
                this.pendingWorkflowQueryID = null;
            }
        } catch (e) {
            this.LoadError = e instanceof Error ? e.message : String(e);
            this.Workflows = [];
        } finally {
            this.IsLoading = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public OnSearchChange(value: string): void {
        this.SearchText = value;
        this.cdr.markForCheck();
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        this.FilterValues = { ...values };
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnResetFilters(): void {
        this.FilterValues = { status: 'all', trigger: 'all', feature: 'all' };
        this.SearchText = '';
        this.SelectedFolder = 'all';
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnSelectFolder(folder: string): void {
        if (this.SelectedFolder === folder) return;
        this.SelectedFolder = folder;
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnToggleSidebar(): void {
        this.SidebarCollapsed = !this.SidebarCollapsed;
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnSidebarSplitDragEnd(sizes: readonly (number | '*')[]): void {
        if (this.SidebarCollapsed) return;
        const left = sizes[0];
        if (typeof left === 'number' && Number.isFinite(left) && left > 0) {
            this.SidebarWidthPct = ClampCatalogSidebarWidth(left);
            this.persistCatalogPrefs();
            this.cdr.markForCheck();
        }
    }

    public OnResetSidebarSplit(): void {
        this.SidebarWidthPct = DEFAULT_SIDEBAR_WIDTH_PCT;
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnSortByChange(value: string): void {
        if (value !== 'updated' && value !== 'name' && value !== 'steps' && value !== 'status') return;
        this.SortBy = value;
        this.SortDesc = value === 'updated' || value === 'steps';
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnToggleSortDirection(): void {
        this.SortDesc = !this.SortDesc;
        this.persistCatalogPrefs();
        this.cdr.markForCheck();
    }

    public OnViewModeChange(key: string): void {
        if (key !== 'blueprints' && key !== 'table') return;
        this.ViewMode = key;
        this.persistCatalogPrefs();
        this.UpdateQueryParams({ view: key });
        this.cdr.markForCheck();
    }

    public OnStartCreate(): void {
        this.resetStudio();
        this.IsCreating = true;
        this.ActiveStudioWorkflow = null;
        this.UpdateQueryParams({ workflow: null, draft: null, tab: null });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnCancelCreate(): void {
        this.IsCreating = false;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private resetStudio(): void {
        this.NewDraft = null;
        this.Context = null;
        this.DraftArtifactID = null;
        this.AgentManagerOpen = false;
        this.ChatConversation = null;
        this.ComposerBrief = null;
        this.ChatContext = {};
        this.ClearPending();
        this.StartPreview = false;
        this.StudioTab = 'canvas';
    }

    private newItem(Name:string): WorkflowListItem {
        return {ID:'',Name,Status:'Disabled',Description:null,UpdatedAt:null,TriggerSummary:'On Demand'};
    }

    public OnCreated(request:WorkflowDraftRequest): void {
        this.resetStudio();
        this.IsCreating = false;
        this.ActiveStudioWorkflow = this.newItem(request.Name);
        this.NewDraft = request;
        if (request.Mode === 'describe') {
            this.ComposerBrief = request.Description ?? null;
            void this.ToggleManager();
        }
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnContext(context:WorkflowStudioContext): void {
        this.Context = context;
        this.ChatContext = { ...context, Surface:'Workflow Studio', Brief:this.NewDraft?.Description ?? null };
        if (context.ArtifactID && !this.ActiveStudioWorkflow?.ID) {
            this.UpdateQueryParams({draft:context.ArtifactID,workflow:null,tab:'canvas'});
        }
        this.cdr.markForCheck();
    }

    public async ToggleManager(): Promise<void> {
        this.AgentManagerOpen = !this.AgentManagerOpen;
        if (!this.AgentManagerOpen || this.AgentManagerID) return;
        this.ManagerError = '';
        try {
            const result = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<Pick<MJAIAgentEntity,'ID'>>({
                EntityName:'MJ: AI Agents', ExtraFilter:"Name='Agent Manager' AND Status='Active'", Fields:['ID'], ResultType:'simple'
            });
            if (!result.Success || result.Results.length !== 1) throw new Error(result.ErrorMessage || 'Agent Manager is unavailable.');
            this.AgentManagerID = result.Results[0].ID;
        } catch (e) {
            this.ManagerError = e instanceof Error ? e.message : String(e);
        } finally { this.cdr.markForCheck(); }
    }

    public ChatCreated(event:{conversation:MJConversationEntity; pendingMessage?:string; pendingAttachments?:PendingAttachment[]}): void {
        const version = this.Context?.VersionID;
        this.ChatAttachments = [...(event.pendingAttachments ?? [])];
        if (version && !this.ChatAttachments.some(a => UUIDsEqual(a.artifactVersionId,version))) {
            this.ChatAttachments.push({id:version,file:null,dataUrl:'',mimeType:'application/json',fileName:this.ActiveStudioWorkflow?.Name ?? 'Workflow',
                sizeBytes:0,source:'artifact',artifactVersionId:version});
        }
        this.ChatPendingMessage = event.pendingMessage ?? null;
        this.ChatConversation = event.conversation;
        this.cdr.markForCheck();
    }
    public ClearPending(): void { this.ChatPendingMessage = null; this.ChatAttachments = null; }
    public RefreshDraft(): void { void this.studio?.Refresh(); }
    public ConnectAccount(account:WorkflowAccountBinding): void {
        const app = this.navigationService.AppManager.GetAppByName('My Connected Accounts');
        if (app) void this.navigationService.SwitchToApp(app.ID,'Connected Accounts',{typeID:account.TypeID});
        else this.SaveWarning = 'My Connected Accounts is unavailable.';
    }
    public OnPublished(result:WorkflowPublishOutput): void {
        this.ActiveStudioWorkflow = {...this.newItem(result.Draft.Agent.Name),ID:result.AgentID};
        this.NewDraft = null;
        this.UpdateQueryParams({workflow:result.AgentID,draft:null,tab:'canvas'});
        void this.loadData();
    }

    public OnDraftCloned(result: WorkflowOpenDraftOutput): void {
        if (!result.ArtifactID) return;
        this.resetStudio();
        this.DraftArtifactID = result.ArtifactID;
        this.ActiveStudioWorkflow = {
            ...this.newItem(result.Draft.Agent.Name || 'Workflow copy'),
            ID: '',
            DraftArtifactID: result.ArtifactID,
            IsUnpublishedDraft: true,
        };
        this.UpdateQueryParams({ draft: result.ArtifactID, workflow: null, tab: 'canvas' });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    /** Opens a saved workflow or unpublished draft inside the In-App Studio with query-param persistence. */
    public OnOpenWorkflow(item: WorkflowListItem): void {
        this.resetStudio();
        this.IsCreating = false;
        this.SaveWarning = null;
        if (item.IsUnpublishedDraft && item.DraftArtifactID) {
            this.DraftArtifactID = item.DraftArtifactID;
            this.ActiveStudioWorkflow = { ...item, ID: '' };
            this.StudioTab = 'canvas';
            this.StudioRuns = [];
            this.SelectedStudioRunID = null;
            this.UpdateQueryParams({ draft: item.DraftArtifactID, workflow: null, tab: 'canvas' });
            this.publishAgentContext();
            this.cdr.markForCheck();
            return;
        }
        this.ActiveStudioWorkflow = item;
        this.StudioTab = 'canvas';
        this.StudioRuns = [];
        this.SelectedStudioRunID = null;
        this.UpdateQueryParams({ workflow: item.ID, draft:null, tab: 'canvas' });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnBackToCatalog(): void {
        this.resetStudio();
        this.SaveWarning = null;
        this.ActiveStudioWorkflow = null;
        this.StudioRuns = [];
        this.SelectedStudioRunID = null;
        this.UpdateQueryParams({ workflow: null, draft: null, tab: null });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnSelectStudioTab(tab: WorkflowStudioTab): void {
        this.StudioTab = tab;
        if (this.ActiveStudioWorkflow) {
            this.UpdateQueryParams({ workflow: this.ActiveStudioWorkflow.ID, tab });
            if (tab === 'runs') {
                void this.loadStudioRuns(this.ActiveStudioWorkflow.ID);
            }
        }
        this.cdr.markForCheck();
    }

    /** Launches the workflow runner modal (`AITestHarnessDialogService` in workflow Run mode). */
    public OnRunWorkflow(item: WorkflowListItem, event?: Event): void {
        event?.stopPropagation();
        if (item.IsUnpublishedDraft || !item.ID || item.ID.startsWith('draft:')) return;
        this.RunPublished(item.ID);
    }

    /** Catalog previews always use the version-bound, non-dispatching interpreter. */
    public OnDebugWorkflow(item: WorkflowListItem, event?: Event): void {
        event?.stopPropagation();
        if (this.studio && UUIDsEqual(item.ID,this.ActiveStudioWorkflow?.ID)) {
            this.OnSelectStudioTab('canvas');
            void this.studio.Preview();
        } else {
            this.OnOpenWorkflow(item);
            this.StartPreview = true;
        }
    }

    public RunPublished(id:string): void {
        this.testHarnessDialog.OpenForAgent(id,this.viewContainerRef,{initialDebugMode:false});
    }

    public OnSelectStudioRun(runID: string): void {
        this.SelectedStudioRunID = UUIDsEqual(this.SelectedStudioRunID ?? '', runID) ? null : runID;
        this.cdr.markForCheck();
    }

    public get SelectedStudioRun(): StudioWorkflowRunItem | null {
        if (!this.SelectedStudioRunID) return null;
        return this.StudioRuns.find((r) => UUIDsEqual(r.ID, this.SelectedStudioRunID!)) ?? null;
    }

    public async RefreshStudioRuns(): Promise<void> {
        if (this.ActiveStudioWorkflow) {
            await this.loadStudioRuns(this.ActiveStudioWorkflow.ID);
        }
    }

    private async loadStudioRuns(agentID: string): Promise<void> {
        this.StudioRunsLoading = true;
        this.cdr.markForCheck();
        try {
            const res = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<MJTaskEntity>({
                EntityName: 'MJ: Tasks',
                ExtraFilter: `ParentID IS NULL AND AgentID='${agentID}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 50,
                ResultType: 'entity_object',
                BypassCache: true,
            });
            if (!UUIDsEqual(this.ActiveStudioWorkflow?.ID ?? '', agentID)) return;
            this.StudioRuns = (res.Success ? (res.Results ?? []) : []).map((t) => {
                const durMs = t.StartedAt
                    ? Math.max(0, (t.CompletedAt ? new Date(t.CompletedAt).getTime() : Date.now()) - new Date(t.StartedAt).getTime())
                    : null;
                return {
                    ID: t.ID,
                    Name: t.Name ?? '(unnamed run)',
                    Status: t.Status,
                    StartedAt: t.StartedAt,
                    CompletedAt: t.CompletedAt,
                    Duration: durMs != null ? FormatShortDuration(durMs) : '—',
                };
            });
            if (!this.SelectedStudioRunID && this.StudioRuns.length > 0) {
                this.SelectedStudioRunID = this.StudioRuns[0].ID;
            }
        } catch {
            this.StudioRuns = [];
        } finally {
            this.StudioRunsLoading = false;
            this.cdr.markForCheck();
        }
    }

    /** The studio emits record intents, Explorer owns navigation. */
    public OnOpenInvocationRecord(event: {EntityName:string;RecordID:string}): void {
        const entityInfo = this.ProviderToUse.EntityByName(event.EntityName);
        if (!entityInfo) return;
        this.navigationService.OpenEntityRecord(event.EntityName, CompositeKey.FromURLSegment(entityInfo, event.RecordID));
    }

    /** Opens a pending Person step task record for immediate review. */
    public OnReviewPendingDecision(decision: PendingPersonDecision): void {
        this.navigationService.OpenEntityRecord('MJ: Tasks', CompositeKey.FromID(decision.TaskID));
    }

    /** Handles record citation clicks from the Agent Manager slide-in chat. */
    public OnChatOpenEntityRecord(event: { entityName: string; compositeKey: CompositeKey }): void {
        this.navigationService.OpenEntityRecord(event.entityName, event.compositeKey, { Provider: this.ProviderToUse });
    }

    /** Handles inline App Navigation chip clicks from the Agent Manager slide-in chat. */
    public OnChatOpenApp(event: { AppNameOrID: string; NavItemName?: string; QueryParams?: Record<string, string> }): void {
        void this.navigationService.OpenAppFromChat(event);
    }

    private publishAgentContext(): void {
        this.navigationService.SetAgentContext(this, {
            Surface: 'Workflows',
            ViewMode: this.ViewMode,
            IsCreating: this.IsCreating,
            IsSaving: this.IsSaving,
            SaveError: this.SaveError,
            ArtifactID:this.Context?.ArtifactID ?? null,
            ActiveStudioWorkflowID: this.ActiveStudioWorkflow?.ID ?? null,
            ActiveStudioWorkflowName: this.ActiveStudioWorkflow?.Name ?? null,
            StudioTab: this.ActiveStudioWorkflow ? this.StudioTab : null,
            WorkflowCount: this.Workflows.length,
            PendingDecisionCount: this.PendingDecisions.length,
            WorkflowNames: this.Workflows.slice(0, 10).map((w) => w.Name),
        });

        const tools: WorkflowsAgentTool[] = [
            {
                Name: 'OpenCreateWorkflow',
                Description: 'Open the Create Workflow front door',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    this.OnStartCreate();
                    return { Success: true };
                },
            },
            {
                Name: 'OpenWorkflow',
                Description: 'Open a saved workflow in the studio by name',
                ParameterSchema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                    required: ['name'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const wanted = String(params['name'] ?? '').trim().toLowerCase();
                    const match = this.Workflows.find((w) => w.Name.trim().toLowerCase() === wanted);
                    if (!match) {
                        return { Success: false, Message: `No workflow named "${params['name']}".` };
                    }
                    this.OnOpenWorkflow(match);
                    return { Success: true };
                },
            },
        ];
        this.navigationService.SetAgentClientTools(this, tools);
    }
}
