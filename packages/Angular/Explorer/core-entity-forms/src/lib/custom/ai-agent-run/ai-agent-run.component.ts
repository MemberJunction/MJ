import { Component, OnInit, OnDestroy, ViewChild, inject } from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { BaseEntity, BaseEntityEvent, CompositeKey, LogError, Metadata, ResolveEntityEventRow } from '@memberjunction/core';
import {
    LoadAgentRunTree,
    MAX_AGENT_RUN_TREE_DEPTH,
    MJAIAgentRunEntityExtended,
    MJAIAgentEntityExtended,
    WalkAgentRunTree,
    type AgentRunTreeNode,
    type TaskGraphSpec,
    type WorkflowSpec,
} from '@memberjunction/ai-core-plus';
import { WorkflowSaveOperation } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import type { TabConfig } from '@memberjunction/ng-ui-components';
import { MJGlobal, MJEvent, MJEventType, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { SharedService, NavigationService } from '@memberjunction/ng-shared';
import { TimelineItem, AIAgentRunTimelineComponent } from './ai-agent-run-timeline.component';
import { MJAIAgentRunFormComponent } from '../../generated/Entities/MJAIAgentRun/mjaiagentrun.form.component';
import { ParseJSONRecursive, ParseJSONOptions } from '@memberjunction/global';
import { AIAgentRunAnalyticsComponent } from './ai-agent-run-analytics.component';
import { AIAgentRunCostService, AgentRunCostMetrics } from './ai-agent-run-cost.service';
import { AIAgentRunDataHelper } from './ai-agent-run-data.service';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { SectionPickerItem, IsPhoneViewport, WatchPhoneViewport } from '@memberjunction/ng-ui-components';

/**
 * Task statuses that mean the step is finished with. Anything else means the workflow is still
 * moving — see `WorkflowStillRunning`.
 */
const TERMINAL_TASK_STATUSES = new Set(['Complete', 'Failed', 'Cancelled', 'Skipped', 'Blocked']);

/**
 * How often to re-read the tree while a detached workflow runs.
 *
 * Human-scale rather than aggressive: a workflow step takes seconds at least, and the query walks
 * the whole tree. Fast enough that a watcher sees progress, slow enough that leaving the tab open on
 * a long workflow is not a load problem.
 */
const WORKFLOW_POLL_INTERVAL_MS = 4000;

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Runs')
@Component({
  standalone: false,
  selector: 'mj-ai-agent-run-form',
  templateUrl: './ai-agent-run.component.html',
  styleUrls: ['./ai-agent-run.component.css']
})
export class MJAIAgentRunFormComponentExtended extends MJAIAgentRunFormComponent implements OnInit, OnDestroy {
  public record!: MJAIAgentRunEntityExtended;
  
  private destroy$ = new Subject<void>();

  // MJGlobal BaseEntity event subscription — fires on both local Save()
  // and server-side remote-invalidate events. While the run is Running,
  // this is how we hear about new steps and status changes without
  // polling the DB on a timer. Only attached when Status === 'Running'.
  private entityEventSubscription: Subscription | null = null;
  private refreshInFlight = false;

  /** Pending re-read of the run tree while a detached workflow is still running. */
  private workflowPollTimer: ReturnType<typeof setTimeout> | null = null;

  // UI state
  ActiveTab = 'timeline';

  /** Phone-width viewport, decided once at init. Visualization and Analytics are desktop views. */
  IsPhone = false;

  /** The timeline's detail pane sits beside the list on desktop and under it on a phone. */
  get TimelineSplitDirection(): 'horizontal' | 'vertical' {
    return this.IsPhone ? 'vertical' : 'horizontal';
  }

  /** The views that work at phone width, as `mj-section-picker` items. */
  get SectionPickerItems(): SectionPickerItem[] {
    return [
      { Key: 'timeline', Title: 'Timeline', Icon: 'fas fa-stream' },
      { Key: 'details', Title: 'Details', Icon: 'fas fa-info-circle' },
    ];
  }

  /** A pick from the phone section sheet; only the phone views are accepted. */
  OnSectionPicked(key: string): void {
    if (this.SectionPickerItems.some((i) => i.Key === key)) this.ChangeTab(key);
  }

  /**
   * Phone defaults, applied at init and whenever the breakpoint is crossed: a run on Visualization or Analytics opens
   * on the timeline instead, since those are desktop views (pan, zoom, charts).
   */
  ApplyPhoneDefaults(isPhone: boolean): void {
    this.IsPhone = isPhone;
    if (isPhone && !this.SectionPickerItems.some((i) => i.Key === this.ActiveTab)) this.ActiveTab = 'timeline';
  }

  /** Stops following the breakpoint; set at init, called from ngOnDestroy. */
  private stopPhoneWatch: () => void = () => undefined;

  /**
   * Re-reads the breakpoint and re-applies the phone defaults, so rotating a tablet or resizing
   * below 768px on Visualization or Analytics lands on the timeline the picker names.
   */
  SyncPhoneViewport(): void {
    this.ApplyPhoneDefaults(IsPhoneViewport());
    this.cdr.markForCheck();
  }

  /** Copies this run's URL so it can be opened on a desktop. */
  CopyPageLink(): Promise<void> {
    return this.CopyToClipboard(window.location.href);
  }

  /** @deprecated Use {@link ActiveTab}. */
  get activeTab() {
    return this.ActiveTab;
  }
  /** @deprecated Use {@link ActiveTab}. */
  set activeTab(value) {
    this.ActiveTab = value;
  }
  SelectedTimelineItem: TimelineItem | null = null;

  /** @deprecated Use {@link SelectedTimelineItem}. */
  get selectedTimelineItem(): TimelineItem | null {
    return this.SelectedTimelineItem;
  }
  /** @deprecated Use {@link SelectedTimelineItem}. */
  set selectedTimelineItem(value: TimelineItem | null) {
    this.SelectedTimelineItem = value;
  }
  JsonPanelExpanded = false;

  /** @deprecated Use {@link JsonPanelExpanded}. */
  get jsonPanelExpanded() {
    return this.JsonPanelExpanded;
  }
  /** @deprecated Use {@link JsonPanelExpanded}. */
  set jsonPanelExpanded(value) {
    this.JsonPanelExpanded = value;
  }
  Loading = false;

  /** @deprecated Use {@link Loading}. */
  get loading() {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  set loading(value) {
    this.Loading = value;
  }
  error: string | null = null;
  AnalyticsLoaded = false;

  /** @deprecated Use {@link AnalyticsLoaded}. */
  get analyticsLoaded() {
    return this.AnalyticsLoaded;
  }
  /** @deprecated Use {@link AnalyticsLoaded}. */
  set analyticsLoaded(value) {
    this.AnalyticsLoaded = value;
  }
  VisualizationLoaded = false;

  /** @deprecated Use {@link VisualizationLoaded}. */
  get visualizationLoaded() {
    return this.VisualizationLoaded;
  }
  /** @deprecated Use {@link VisualizationLoaded}. */
  set visualizationLoaded(value) {
    this.VisualizationLoaded = value;
  }
  
  Agent: MJAIAgentEntityExtended | null = null;

  /** @deprecated Use {@link Agent}. */
  get agent(): MJAIAgentEntityExtended | null {
    return this.Agent;
  }
  /** @deprecated Use {@link Agent}. */
  set agent(value: MJAIAgentEntityExtended | null) {
    this.Agent = value;
  }
  
  // Cost metrics using shared service
  CostMetrics: AgentRunCostMetrics | null = null;

  /** @deprecated Use {@link CostMetrics}. */
  get costMetrics(): AgentRunCostMetrics | null {
    return this.CostMetrics;
  }
  /** @deprecated Use {@link CostMetrics}. */
  set costMetrics(value: AgentRunCostMetrics | null) {
    this.CostMetrics = value;
  }
  
  // Cached parsed results to prevent redundant JSON parsing
  private _cachedParsedResult: string | null = null;
  private _cachedParsedStartingPayload: string | null = null;
  private _cachedParsedFinalPayload: string | null = null;
  private _cachedParsedData: string | null = null;
  private _cachedStartingPayloadRaw: string | null | undefined = undefined;
  private _cachedStartingPayloadObject: ReturnType<typeof ParseJSONRecursive> | null = null;
  private _cachedFinalPayloadRaw: string | null | undefined = undefined;
  private _cachedFinalPayloadObject: ReturnType<typeof ParseJSONRecursive> | null = null;
  private _cachedStepStartRaw: string | null | undefined = undefined;
  private _cachedStepStartItem: TimelineItem | null = null;
  private _cachedStepPayloadAtStartObject: ReturnType<typeof ParseJSONRecursive> | null = null;
  private _cachedStepEndRaw: string | null | undefined = undefined;
  private _cachedStepEndItem: TimelineItem | null = null;
  private _cachedStepPayloadAtEndObject: ReturnType<typeof ParseJSONRecursive> | null = null;
  private _lastRunTreeForWorkflowRunning: AgentRunTreeNode | null = null;
  private _cachedWorkflowStillRunning = false;
  
  // Simple parsing state - true when all parsing is complete
  private _allParsingComplete = false;
  
  @ViewChild(AIAgentRunTimelineComponent) TimelineComponent?: AIAgentRunTimelineComponent;

  /** @deprecated Use {@link TimelineComponent}. */
  get timelineComponent(): AIAgentRunTimelineComponent | undefined {
    return this.TimelineComponent;
  }
  /** @deprecated Use {@link TimelineComponent}. */
  set timelineComponent(value: AIAgentRunTimelineComponent | undefined) {
    this.TimelineComponent = value;
  }
  @ViewChild(AIAgentRunAnalyticsComponent) AnalyticsComponent?: AIAgentRunAnalyticsComponent;

  /** @deprecated Use {@link AnalyticsComponent}. */
  get analyticsComponent(): AIAgentRunAnalyticsComponent | undefined {
    return this.AnalyticsComponent;
  }
  /** @deprecated Use {@link AnalyticsComponent}. */
  set analyticsComponent(value: AIAgentRunAnalyticsComponent | undefined) {
    this.AnalyticsComponent = value;
  }

  // Field injections
  private navigationService = inject(NavigationService);
  private costService = inject(AIAgentRunCostService);
  private appManager = inject(ApplicationManager);

  // Instance of data helper per component
  public DataHelper = new AIAgentRunDataHelper();

  /** @deprecated Use {@link DataHelper}. */
  public get dataHelper() {
    return this.DataHelper;
  }
  /** @deprecated Use {@link DataHelper}. */
  public set dataHelper(value) {
    this.DataHelper = value;
  }

  /**
   * The run's complete execution tree — loaded ONCE here and shared with every tab.
   *
   * **One load, one shape, one refresh.** The timeline, the three flow renderers and analytics all
   * need the same structure; letting each fetch its own would issue the same recursive query three
   * times, and — worse — let the tabs disagree, because a tab that loaded a second earlier shows a
   * different run than the one beside it. Sharing it also means a refresh updates all three at once
   * rather than whichever one the user happens to open next.
   */
  public RunTree: AgentRunTreeNode | null = null;

  /** @deprecated Use {@link RunTree}. */
  public get runTree(): AgentRunTreeNode | null {
    return this.RunTree;
  }
  /** @deprecated Use {@link RunTree}. */
  public set runTree(value: AgentRunTreeNode | null) {
    this.RunTree = value;
  }

  /** True while the tree is loading, so a tab can say so rather than render an empty run. */
  public RunTreeLoading = false;

  /** @deprecated Use {@link RunTreeLoading}. */
  public get runTreeLoading() {
    return this.RunTreeLoading;
  }
  /** @deprecated Use {@link RunTreeLoading}. */
  public set runTreeLoading(value) {
    this.RunTreeLoading = value;
  }

  /** Why the tree could not be loaded, or null. Surfaced rather than swallowed. */
  public RunTreeError: string | null = null;

  /** @deprecated Use {@link RunTreeError}. */
  public get runTreeError(): string | null {
    return this.RunTreeError;
  }
  /** @deprecated Use {@link RunTreeError}. */
  public set runTreeError(value: string | null) {
    this.RunTreeError = value;
  }

  /**
   * Loads (or reloads) the shared run tree.
   *
   * Errors are held rather than thrown: a run whose tree cannot be read still has fields worth
   * looking at, and taking the whole form down over one query would hide them.
   */
  private async loadRunTree(): Promise<void> {
    if (!this.record?.ID) return;
    this.RunTreeLoading = true;
    this.RunTreeError = null;
    try {
      const result = await LoadAgentRunTree(this.record.ID, this.RunQueryToUse);
      this.RunTree = result.Root;
      this.RunTreeError = result.ErrorMessage;
      if (result.Truncated) {
        this.RunTreeError =
          `This run nests deeper than ${MAX_AGENT_RUN_TREE_DEPTH} levels; what is shown is truncated.`;
      }
    } catch (e) {
      this.RunTreeError = e instanceof Error ? e.message : String(e);
      this.RunTree = null;
    } finally {
      this.RunTreeLoading = false;
      this.scheduleWorkflowPoll();
      this.cdr.markForCheck();
    }
  }

  /**
   * True when this run submitted a workflow that has not finished.
   *
   * **The run being "Completed" says nothing about this.** A task graph is submit-and-detach: the
   * step that submits it completes as soon as the graph is persisted, and the run completes with it
   * — while the dispatcher goes on executing for seconds or minutes afterwards. One observed run
   * finished in 225ms and its workflow ran for a further eighteen seconds.
   *
   * Without this the form showed a green COMPLETED header above steps sitting at Pending, and the
   * only available reading was that something had failed. Nothing had; the page was simply a
   * snapshot of a moving thing, with nothing saying so.
   */
  public get WorkflowStillRunning(): boolean {
    if (!this.RunTree) return false;
    if (this._lastRunTreeForWorkflowRunning !== this.RunTree) {
      this._lastRunTreeForWorkflowRunning = this.RunTree;
      let stillRunning = false;
      for (const node of WalkAgentRunTree(this.RunTree)) {
        if (node.NodeType !== 'Task' && node.NodeType !== 'TaskGraph') continue;
        if (!TERMINAL_TASK_STATUSES.has(node.Status)) {
          stillRunning = true;
          break;
        }
      }
      this._cachedWorkflowStillRunning = stillRunning;
    }
    return this._cachedWorkflowStillRunning;
  }

  /**
   * Re-reads the tree while a detached workflow is still moving, and stops when it settles.
   *
   * Polling rather than the BaseEntity event subscription this form already has, because that
   * subscription cannot see this work for two independent reasons: it is only attached while the RUN
   * is `Running` (a detached graph outlives that), and the dispatcher advances tasks through the
   * claim protocol's direct SQL, which fires no entity events at all.
   *
   * Self-cancelling: each load reschedules only if work remains, so a settled run costs nothing.
   */
  private scheduleWorkflowPoll(): void {
    this.clearWorkflowPoll();
    if (!this.WorkflowStillRunning) return;
    this.workflowPollTimer = setTimeout(() => {
      this.workflowPollTimer = null;
      void this.loadRunTree();
    }, WORKFLOW_POLL_INTERVAL_MS);
  }

  private clearWorkflowPoll(): void {
    if (this.workflowPollTimer !== null) {
      clearTimeout(this.workflowPollTimer);
      this.workflowPollTimer = null;
    }
  }
  
  async ngOnInit() {
    await super.ngOnInit();
    this.ApplyPhoneDefaults(IsPhoneViewport());
    this.stopPhoneWatch = WatchPhoneViewport(() => this.SyncPhoneViewport());
    
    if (this.record && this.record.ID) {
      await Promise.all([
        this.DataHelper.loadAgentRunData(this.record.ID),
        this.loadRunTree(),
        this.loadAgent(),
        this.loadCostMetrics()
      ]);

      // Parse all JSON fields on form load for instant access later
      this.parseAllFields();
      this.cdr.markForCheck();

      // If the run is in progress, subscribe to BaseEntity events so we
      // pick up new steps / status changes the moment AgentRunner saves
      // them — no 30s polling timer. Same pattern used by the Form
      // Builder cockpit. See `handleEntityEvent` below for filtering.
      if (this.record.Status === 'Running') {
        this.subscribeToRunEvents();
      }
    }
  }

  ngOnDestroy() {
    super.ngOnDestroy();
    this.stopPhoneWatch();
    this.destroy$.next();
    this.destroy$.complete();
    this.clearWorkflowPoll();
    this.entityEventSubscription?.unsubscribe();
    this.entityEventSubscription = null;
    this.clearParsedCache();
    this.DataHelper.clearData();
    this.CostMetrics = null;
    this.Agent = null;
  }

  private subscribeToRunEvents(): void {
    if (this.entityEventSubscription) return;
    this.entityEventSubscription = MJGlobal.Instance.GetEventListener(false)
      .subscribe(mjEvent => this.handleEntityEvent(mjEvent));
  }

  private unsubscribeFromRunEvents(): void {
    this.entityEventSubscription?.unsubscribe();
    this.entityEventSubscription = null;
  }

  /**
   * Filter the global BaseEntity event firehose down to saves on the
   * current Agent Run row, its Steps, or its Prompt Runs — and only when
   * AgentRunID matches `this.record.ID`. Local `save` events come from
   * the in-process AgentRunner (dev/same-tab case, which is the primary
   * use case here); `remote-invalidate` covers writes from a separate
   * server process if GraphQL cache-invalidation is wired up.
   */
  /**
   * Fire-and-forget: nothing consumes the return, which is what lets this be async. It has to be,
   * because a remote event no longer carries the row unless the deployment allowlisted the entity
   * — the fields below come from a keyed re-read instead (see `ResolveEntityEventRow`).
   *
   * Because the subscriber in `subscribeToRunEvents` drops the promise, a throw here would surface
   * as an unhandled rejection; the body is wrapped so it is logged instead, the same way
   * `FormBuilderResourceComponent.handleEntityEvent` handles it.
   */
  private async handleEntityEvent(mjEvent: MJEvent): Promise<void> {
    try {
      await this.handleEntityEventUnguarded(mjEvent);
    } catch (err) {
      LogError(`AIAgentRunForm.handleEntityEvent: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleEntityEventUnguarded(mjEvent: MJEvent): Promise<void> {
    if (mjEvent.event !== MJEventType.ComponentEvent) return;
    if (mjEvent.eventCode !== BaseEntity.BaseEventCode) return;
    const evt = mjEvent.args as BaseEntityEvent | undefined;
    if (!evt) return;
    if (evt.type !== 'save' && evt.type !== 'remote-invalidate') return;

    const entityName = evt.entityName ?? evt.baseEntity?.EntityInfo?.Name;
    if (!entityName) return;

    const runId = this.record?.ID;
    if (!runId) return;

    if (entityName === 'MJ: AI Agent Runs') {
      // Status change on THIS run row.
      const savedID = this.resolveEventID(evt);
      if (savedID && UUIDsEqual(savedID, runId)) {
        this.RefreshData();
        // If the run completed, drop the subscription — no further
        // writes are expected and we don't want to hold the listener.
        // Resolved only once the id has matched, so an unrelated run's event costs no read.
        const row = await this.resolveEventRow(evt);
        const newStatus = row?.['Status'] as string | undefined;
        if (newStatus && newStatus !== 'Running') {
          this.unsubscribeFromRunEvents();
        }
      }
      return;
    }

    // Steps still carry AgentRunID, so a step write can be correlated exactly to this run. Unlike
    // `Status` above, this read is NOT behind an id match — it cannot be, because AgentRunID is a
    // foreign key on the step and there is nothing to compare until the row is in hand. So while
    // this form is open on a Running agent, every step save anywhere in the deployment costs it
    // one keyed read (or nothing, if the entity is allowlisted for broadcast). It is bounded by
    // the run's lifetime: `unsubscribeFromRunEvents()` fires once the run leaves 'Running'.
    if (entityName === 'MJ: AI Agent Run Steps') {
      const childAgentRunId = (await this.resolveEventRow(evt))?.['AgentRunID'] as string | undefined;
      if (childAgentRunId && UUIDsEqual(childAgentRunId, runId)) {
        this.refreshRunDataDebounced();
      }
      return;
    }

    // Prompt runs and action logs expose no AgentRunID to correlate on: AIPromptRun.AgentRunID was
    // dropped in v5.50 (Break_CodeGen_Cycle_Remove_PromptRun_AgentRunID) and ActionExecutionLog never
    // had one. Correlating on it made this branch dead for action logs from the start, and for prompt
    // runs from v5.50 — the form simply stopped live-refreshing. Refresh unconditionally instead,
    // which is what the original comment described: the reload is debounced and re-reads only THIS
    // run, and the subscription is dropped once the run leaves 'Running', so a foreign write costs at
    // most one collapsed reload while a run is open on screen.
    if (entityName === 'MJ: AI Prompt Runs' || entityName === 'MJ: Action Execution Logs') {
      this.refreshRunDataDebounced();
    }
  }

  private resolveEventID(evt: BaseEntityEvent): string | null {
    if (evt.baseEntity) {
      return evt.baseEntity.PrimaryKey?.ToConcatenatedString() ?? null;
    }
    const payload = evt.payload as { primaryKeyValues?: string | null; recordData?: string | null } | undefined;
    if (!payload) return null;
    try {
      if (payload.primaryKeyValues) {
        const pk = JSON.parse(payload.primaryKeyValues) as Record<string, unknown> | unknown[];
        if (Array.isArray(pk)) {
          const idPair = pk.find(p => (p as { FieldName?: string }).FieldName === 'ID') as { Value?: unknown } | undefined;
          if (idPair?.Value != null) return String(idPair.Value);
        } else if (pk && typeof pk === 'object' && 'ID' in pk) {
          const v = (pk as { ID?: unknown }).ID;
          if (v != null) return String(v);
        }
      }
    } catch {
      // bad JSON — fall through to recordData
    }
    try {
      if (payload.recordData) {
        const row = JSON.parse(payload.recordData) as Record<string, unknown>;
        if (typeof row?.ID === 'string') return row.ID;
      }
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * The row behind an event, for the two fields this component needs that the primary key cannot
   * give it (`Status` on the run, `AgentRunID` on a step).
   *
   * A remote event carries the row only for entities a deployment has opted into broadcasting;
   * otherwise this re-reads that one record as the signed-in user, so a session that may not read
   * it gets nothing rather than someone else's data.
   */
  private async resolveEventRow(evt: BaseEntityEvent): Promise<Record<string, unknown> | null> {
    return await ResolveEntityEventRow(evt, this.ProviderToUse);
  }

  /**
   * Collapse rapid bursts of step/prompt/action events into a single
   * reload — AgentRunner often saves several rows in quick succession.
   */
  private refreshRunDataDebounced(): void {
    if (this.refreshInFlight) return;
    this.refreshInFlight = true;
    queueMicrotask(() => {
      this.refreshInFlight = false;
      if (!this.record?.ID) return;
      this.DataHelper.loadAgentRunData(this.record.ID, true);
    });
  }
  
  private async loadAgent() {
    if (!this.record?.AgentID) return;
    
    try {
      const cachedAgent = AIEngineBase.Instance?.Agents?.find(a => UUIDsEqual(a.ID, this.record.AgentID));
      if (cachedAgent) {
        this.Agent = cachedAgent;
        this.cdr.markForCheck();
        return;
      }
      const md = this.ProviderToUse;
      const agent = await md.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents');
      if (agent && await agent.Load(this.record.AgentID)) {
        this.Agent = agent;
        this.cdr.markForCheck();
      }
    } catch (error) {
      console.error('Error loading agent:', error);
    }
  }

  private async loadCostMetrics() {
    if (!this.record?.ID) return;
    
    try {
      this.CostMetrics = await this.costService.getAgentRunCostMetrics(this.record.ID);
      this.cdr.markForCheck();
    } catch (error) {
      console.error('Error loading cost metrics:', error);
      this.CostMetrics = {
        totalCost: 0,
        totalPrompts: 0,
        totalTokensInput: 0,
        totalTokensOutput: 0,
        isLoading: false,
        error: 'Failed to load cost data'
      };
      this.cdr.markForCheck();
    }
  }
  
  /** The run's views, rendered by `mj-tab-nav`. */
  readonly Tabs: TabConfig[] = [
    { key: 'timeline', label: 'Timeline', icon: 'fas fa-stream' },
    { key: 'visualization', label: 'Visualization', icon: 'fas fa-diagram-project' },
    { key: 'analytics', label: 'Analytics', icon: 'fas fa-chart-line' },
    { key: 'details', label: 'Details', icon: 'fas fa-info-circle' },
  ];

  ChangeTab(tab: string) {
    this.ActiveTab = tab;
    
    // Lazy load the Visualization (playable + static flow) view on first access
    if (tab === 'visualization' && !this.VisualizationLoaded) {
      this.VisualizationLoaded = true;
      this.cdr.markForCheck();
    }
    
    // Lazy load analytics when the tab is first accessed
    if (tab === 'analytics' && !this.AnalyticsLoaded) {
      this.AnalyticsLoaded = true;
      this.cdr.markForCheck();
    }
  }

  /** @deprecated Use {@link ChangeTab}. */
  changeTab(tab: string) {
    return this.ChangeTab(tab);
  }
  
  
  CalculateDuration(start: Date, end?: Date | null): string {
    if (!end) return 'Running...';
    
    const ms = end.getTime() - start.getTime();
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
    return `${Math.floor(ms / 3600000)}h ${Math.floor((ms % 3600000) / 60000)}m`;
  }

  /** @deprecated Use {@link CalculateDuration}. */
  calculateDuration(start: Date, end?: Date | null): string {
    return this.CalculateDuration(start, end);
  }
  
  SelectTimelineItem(item: TimelineItem) {
    this.SelectedTimelineItem = item;
    this.JsonPanelExpanded = true;
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link SelectTimelineItem}. */
  selectTimelineItem(item: TimelineItem) {
    return this.SelectTimelineItem(item);
  }
  
  CloseJsonPanel() {
    this.SelectedTimelineItem = null;
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link CloseJsonPanel}. */
  closeJsonPanel() {
    return this.CloseJsonPanel();
  }
  
  NavigateToSubRun(runId: string) {
    SharedService.Instance.OpenEntityRecord("MJ: AI Agent Runs", CompositeKey.FromID(runId));
  }

  /** @deprecated Use {@link NavigateToSubRun}. */
  navigateToSubRun(runId: string) {
    return this.NavigateToSubRun(runId);
  }

  NavigateToParentRun() {
    if (this.record.ParentRunID) {
      SharedService.Instance.OpenEntityRecord("MJ: AI Agent Runs", CompositeKey.FromID(this.record.ParentRunID));
    }
  }

  /** @deprecated Use {@link NavigateToParentRun}. */
  navigateToParentRun() {
    return this.NavigateToParentRun();
  }
  
  NavigateToActionLog(logId: string) {
    SharedService.Instance.OpenEntityRecord("MJ: Action Execution Logs", CompositeKey.FromID(logId));
  }

  /** @deprecated Use {@link NavigateToActionLog}. */
  navigateToActionLog(logId: string) {
    return this.NavigateToActionLog(logId);
  }
  
  OpenEntityRecord(entityName: string, recordId: string | null) {
    if (!recordId) return;
    const pk = CompositeKey.FromURLSegment(this.ProviderToUse.EntityByName(entityName), recordId);
    if (this.navigationService) {
      this.navigationService.OpenEntityRecord(entityName, pk);
    } else {
      SharedService.Instance.OpenEntityRecord(entityName, pk);
    }
  }

  /** @deprecated Use {@link OpenEntityRecord}. */
  openEntityRecord(entityName: string, recordId: string | null) {
    return this.OpenEntityRecord(entityName, recordId);
  }
  
  NavigateToEntityRecord(event: { entityName: string; recordId: string }) {
    this.OpenEntityRecord(event.entityName, event.recordId);
  }

  /** @deprecated Use {@link NavigateToEntityRecord}. */
  navigateToEntityRecord(event: { entityName: string; recordId: string }) {
    return this.NavigateToEntityRecord(event);
  }

  /**
   * Navigate to the conversation in the Chat application
   */
  NavigateToConversation() {
    if (!this.record?.ConversationID) return;

    // Find the Chat app
    const chatApp = this.appManager.GetAllApps().find(app => app.Name === 'Chat');
    if (!chatApp) {
      console.warn('Chat application not found');
      return;
    }

    // Navigate to the Conversations nav item with the conversationId parameter
    this.navigationService.OpenNavItemByName(
      'Conversations',
      { conversationId: this.record.ConversationID },
      chatApp.ID
    );
  }

  /** @deprecated Use {@link NavigateToConversation}. */
  navigateToConversation() {
    return this.NavigateToConversation();
  }
  
  RefreshData() {
    // Reload the agent run record to get latest status
    if (this.record?.ID) {
      // Clear parsed cache when refreshing data
      this.clearParsedCache();
      
      // No panel states to reset in simplified approach
      
      this.record.Load(this.record.ID).then(() => {
        // Clear cost cache and reload
        this.costService.clearCache(this.record.ID);
        this.loadCostMetrics();
        
        // Reload data through helper - this will update all components (force reload for refresh)
        this.DataHelper.loadAgentRunData(this.record.ID, true);
        void this.loadRunTree();
        
        // Trigger analytics refresh
        if (this.AnalyticsComponent) {
          this.AnalyticsComponent.loadData();
        }
      });
    }
  }

  /** @deprecated Use {@link RefreshData}. */
  refreshData() {
    return this.RefreshData();
  }
  
  
  GetStatusIcon(status: string): string {
    const iconMap: Record<string, string> = {
      'Running': 'fa-circle-notch fa-spin',
      'Completed': 'fa-check-circle',
      'Failed': 'fa-times-circle',
      'Cancelled': 'fa-ban',
      'Paused': 'fa-pause-circle'
    };
    return iconMap[status] || 'fa-question-circle';
  }

  /** @deprecated Use {@link GetStatusIcon}. */
  getStatusIcon(status: string): string {
    return this.GetStatusIcon(status);
  }
  
  async CopyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      // Could show a toast notification here
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
    }
  }

  /** @deprecated Use {@link CopyToClipboard}. */
  async copyToClipboard(text: string) {
    return this.CopyToClipboard(text);
  }

  /** True while a workflow is being saved via `WorkflowSaveOperation`. */
  public SavingWorkflow = false;

  /**
   * Persists the selected `TaskGraph` step's `TaskGraphSpec` as a Draft Flow Agent workflow
   * via `WorkflowSaveOperation` and opens the resulting `MJ: AI Agents` record.
   */
  public async OnSaveAsWorkflowRequested(spec: TaskGraphSpec): Promise<void> {
    if (!spec || this.SavingWorkflow) {
      return;
    }
    this.SavingWorkflow = true;
    try {
      const name =
        spec.workflowName?.trim() ||
        this.SelectedTimelineItem?.title?.trim() ||
        (this.Agent?.Name ? `${this.Agent.Name} Workflow` : 'Saved Workflow');
      const workflowSpec: WorkflowSpec = {
        name,
        description: `Saved from AI Agent Run ${this.record?.ID ?? ''}`.trim(),
        status: 'Draft',
        graph: { ...spec, workflowName: name },
        triggers: [],
      };
      const op = new WorkflowSaveOperation();
      const result = await op.Execute(
        { spec: workflowSpec },
        { provider: this.ProviderToUse, user: this.ProviderToUse.CurrentUser },
      );
      const output = result.Output;
      if (!result.Success || !output?.success || !output.agentID) {
        SharedService.Instance.CreateSimpleNotification(
          output?.errorMessage ?? result.ErrorMessage ?? 'Could not save workflow.',
          'error',
          5000,
        );
        return;
      }
      SharedService.Instance.CreateSimpleNotification(
        `Saved workflow "${name}". Opening Flow Agent record…`,
        'success',
        3500,
      );
      this.navigationService.OpenEntityRecord('MJ: AI Agents', CompositeKey.FromID(output.agentID));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      SharedService.Instance.CreateSimpleNotification(`Failed to save workflow: ${msg}`, 'error', 5000);
    } finally {
      this.SavingWorkflow = false;
    }
  }
  
  /**
   * Get the Result field with recursive JSON parsing applied
   */
  get ParsedResult(): string {
    if (!this.record?.Result) {
      return '';
    }
    
    // Return cached result if available
    if (this._cachedParsedResult !== null) {
      return this._cachedParsedResult;
    }
    
    
    try {
      // First, check if Result is a JSON string that needs to be parsed
      let resultData = this.record.Result;
      try {
        // If Result is a JSON string, parse it first
        resultData = JSON.parse(this.record.Result);
      } catch {
        // If it's not valid JSON, use it as-is
        resultData = this.record.Result;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false // Disable debug logging - regex issue fixed
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      const parsed = ParseJSONRecursive(resultData, parseOptions);
      const result = JSON.stringify(parsed, null, 2);
      
      // Cache the result
      this._cachedParsedResult = result;
      
      return result;
    } catch (e) {
      const fallbackResult = this.record.Result;
      this._cachedParsedResult = fallbackResult;
      return fallbackResult;
    }
  }

  /** @deprecated Use {@link ParsedResult}. */
  get parsedResult(): string {
    return this.ParsedResult;
  }
  
  /**
   * Get the Starting Payload field with recursive JSON parsing applied
   */
  get ParsedStartingPayload(): string {
    if (!this.record?.StartingPayload) {
      return '';
    }
    
    // Return cached result if available
    if (this._cachedParsedStartingPayload !== null) {
      return this._cachedParsedStartingPayload;
    }
    
    
    try {
      // First, check if StartingPayload is a JSON string that needs to be parsed
      let payloadData = this.record.StartingPayload;
      try {
        // If StartingPayload is a JSON string, parse it first
        payloadData = JSON.parse(this.record.StartingPayload);
      } catch {
        // If it's not valid JSON, use it as-is
        payloadData = this.record.StartingPayload;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      const parsed = ParseJSONRecursive(payloadData, parseOptions);
      const result = JSON.stringify(parsed, null, 2);
      
      // Cache the result
      this._cachedParsedStartingPayload = result;
      
      return result;
    } catch (e) {
      const fallbackResult = this.record.StartingPayload;
      this._cachedParsedStartingPayload = fallbackResult;
      return fallbackResult;
    }
  }

  /** @deprecated Use {@link ParsedStartingPayload}. */
  get parsedStartingPayload(): string {
    return this.ParsedStartingPayload;
  }

  /**
   * Get the Final Payload (state) field with recursive JSON parsing applied
   */
  get ParsedFinalPayload(): string {
    if (!this.record?.FinalPayload) return '';
    
    // Return cached result if available
    if (this._cachedParsedFinalPayload !== null) {
      return this._cachedParsedFinalPayload;
    }
    
    try {
      // First, check if FinalPayload is a JSON string that needs to be parsed
      let payloadData = this.record.FinalPayload;
      try {
        // If FinalPayload is a JSON string, parse it first
        payloadData = JSON.parse(this.record.FinalPayload);
      } catch {
        // If it's not valid JSON, use it as-is
        payloadData = this.record.FinalPayload;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false // Disable debug logging - regex issue fixed
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      const parsed = ParseJSONRecursive(payloadData, parseOptions);
      const result = JSON.stringify(parsed, null, 2);
      
      // Cache the result
      this._cachedParsedFinalPayload = result;
      
      return result;
    } catch (e) {
      const fallbackResult = this.record.FinalPayload;
      this._cachedParsedFinalPayload = fallbackResult;
      return fallbackResult;
    }
  }

  /** @deprecated Use {@link ParsedFinalPayload}. */
  get parsedFinalPayload(): string {
    return this.ParsedFinalPayload;
  }

  /**
   * Get the Data field with recursive JSON parsing applied
   */
  get ParsedData(): string {
    if (!this.record?.Data) return '';
    
    // Return cached result if available
    if (this._cachedParsedData !== null) {
      return this._cachedParsedData;
    }
    
    try {
      // First, check if Data is a JSON string that needs to be parsed
      let data = this.record.Data;
      try {
        // If Data is a JSON string, parse it first
        data = JSON.parse(this.record.Data);
      } catch {
        // If it's not valid JSON, use it as-is
        data = this.record.Data;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      const parsed = ParseJSONRecursive(data, parseOptions);
      const result = JSON.stringify(parsed, null, 2);
      
      // Cache the result
      this._cachedParsedData = result;
      
      return result;
    } catch (e) {
      const fallbackResult = this.record.Data;
      this._cachedParsedData = fallbackResult;
      return fallbackResult;
    }
  }

  /** @deprecated Use {@link ParsedData}. */
  get parsedData(): string {
    return this.ParsedData;
  }
  
  /**
   * Get parsed Starting Payload as an object for deep diff
   */
  get StartingPayloadObject(): ReturnType<typeof ParseJSONRecursive> | null {
    const raw = this.record?.StartingPayload;
    if (!raw) return null;
    if (this._cachedStartingPayloadRaw === raw && this._cachedStartingPayloadObject !== null) {
      return this._cachedStartingPayloadObject;
    }
    this._cachedStartingPayloadRaw = raw;
    
    try {
      // First, check if StartingPayload is a JSON string that needs to be parsed
      let payloadData: unknown = raw;
      try {
        // If StartingPayload is a JSON string, parse it first
        payloadData = JSON.parse(raw);
      } catch {
        // If it's not valid JSON, use it as-is
        payloadData = raw;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      this._cachedStartingPayloadObject = ParseJSONRecursive(payloadData, parseOptions);
      return this._cachedStartingPayloadObject;
    } catch {
      this._cachedStartingPayloadObject = null;
      return null;
    }
  }

  /** @deprecated Use {@link StartingPayloadObject}. */
  get startingPayloadObject(): ReturnType<typeof ParseJSONRecursive> | null {
    return this.StartingPayloadObject;
  }

  /**
   * Get parsed Final Payload as an object for deep diff
   */
  get FinalPayloadObject(): ReturnType<typeof ParseJSONRecursive> | null {
    const raw = this.record?.FinalPayload;
    if (!raw) return null;
    if (this._cachedFinalPayloadRaw === raw && this._cachedFinalPayloadObject !== null) {
      return this._cachedFinalPayloadObject;
    }
    this._cachedFinalPayloadRaw = raw;
    
    try {
      // First, check if FinalPayload is a JSON string that needs to be parsed
      let payloadData: unknown = raw;
      try {
        // If FinalPayload is a JSON string, parse it first
        payloadData = JSON.parse(raw);
      } catch {
        // If it's not valid JSON, use it as-is
        payloadData = raw;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      this._cachedFinalPayloadObject = ParseJSONRecursive(payloadData, parseOptions);
      return this._cachedFinalPayloadObject;
    } catch {
      this._cachedFinalPayloadObject = null;
      return null;
    }
  }

  /** @deprecated Use {@link FinalPayloadObject}. */
  get finalPayloadObject(): ReturnType<typeof ParseJSONRecursive> | null {
    return this.FinalPayloadObject;
  }

  /**
   * Clear all cached parsed results
   */
  private clearParsedCache(): void {
    this._cachedParsedResult = null;
    this._cachedParsedStartingPayload = null;
    this._cachedParsedFinalPayload = null;
    this._cachedParsedData = null;
    this._cachedStartingPayloadRaw = undefined;
    this._cachedStartingPayloadObject = null;
    this._cachedFinalPayloadRaw = undefined;
    this._cachedFinalPayloadObject = null;
    this._cachedStepStartRaw = undefined;
    this._cachedStepStartItem = null;
    this._cachedStepPayloadAtStartObject = null;
    this._cachedStepEndRaw = undefined;
    this._cachedStepEndItem = null;
    this._cachedStepPayloadAtEndObject = null;
    this._lastRunTreeForWorkflowRunning = null;
    this._allParsingComplete = false;
  }
  
  /**
   * Parse all JSON fields at once and cache results
   */
  private parseAllFields(): void {
    try {
      let parsedCount = 0;
      
      // Parse each field whose panel is shown
      if (this.ShowResultPanel) {
        this.ParsedResult; // Triggers parsing and caching
        parsedCount++;
      }
      
      if (this.record?.StartingPayload) {
        this.ParsedStartingPayload; // Triggers parsing and caching
        parsedCount++;
      }
      
      if (this.record?.FinalPayload) {
        this.ParsedFinalPayload; // Triggers parsing and caching
        parsedCount++;
      }
      
      if (this.record?.Data) {
        this.ParsedData; // Triggers parsing and caching
        parsedCount++;
      }
      
      this._allParsingComplete = true;
      
    } catch (error) {
      console.error('Error during JSON parsing:', error);
    }
  }
  
  /**
   * Check if all parsing is complete - used by template
   */
  get IsParsingComplete(): boolean {
    return this._allParsingComplete;
  }

  /** @deprecated Use {@link IsParsingComplete}. */
  get isParsingComplete(): boolean {
    return this.IsParsingComplete;
  }

  /**
   * Check if we have both payloads to show diff
   */
  get ShowPayloadDiff(): boolean {
    return !!(this.record?.StartingPayload && this.record?.FinalPayload);
  }

  /** @deprecated Use {@link ShowPayloadDiff}. */
  get showPayloadDiff(): boolean {
    return this.ShowPayloadDiff;
  }

  /**
   * True for an older run that has `Result` but no `FinalPayload`. When `FinalPayload` is set it
   * holds the same JSON and has its own panel.
   */
  get ShowResultPanel(): boolean {
    return !!this.record?.Result && !this.record?.FinalPayload;
  }

  /**
   * Check if selected timeline item is a step with payload changes
   */
  get ShowStepPayloadDiff(): boolean {
    if (!this.SelectedTimelineItem || this.SelectedTimelineItem.type !== 'step') {
      return false;
    }
    
    const stepData = this.SelectedTimelineItem.data;
    if (stepData && (stepData.PayloadAtStart?.trim().length > 0 
                 || stepData.PayloadAtEnd?.trim().length > 0)) {
      return stepData.PayloadAtStart !== stepData.PayloadAtEnd;
    }
    else {
      return false;
    }
  }

  /** @deprecated Use {@link ShowStepPayloadDiff}. */
  get showStepPayloadDiff(): boolean {
    return this.ShowStepPayloadDiff;
  }

  /**
   * Get parsed PayloadAtStart for the selected step
   */
  get StepPayloadAtStartObject(): ReturnType<typeof ParseJSONRecursive> | null {
    if (!this.SelectedTimelineItem || this.SelectedTimelineItem.type !== 'step') {
      return null;
    }
    
    const stepData = this.SelectedTimelineItem.data;
    const raw = stepData?.PayloadAtStart;
    if (!raw) {
      return null;
    }
    if (
      this._cachedStepStartItem === this.SelectedTimelineItem &&
      this._cachedStepStartRaw === raw &&
      this._cachedStepPayloadAtStartObject !== null
    ) {
      return this._cachedStepPayloadAtStartObject;
    }
    this._cachedStepStartItem = this.SelectedTimelineItem;
    this._cachedStepStartRaw = raw;
    
    try {
      let payloadData: unknown = raw;
      try {
        payloadData = JSON.parse(raw);
      } catch {
        payloadData = raw;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      this._cachedStepPayloadAtStartObject = ParseJSONRecursive(payloadData, parseOptions);
      return this._cachedStepPayloadAtStartObject;
    } catch {
      this._cachedStepPayloadAtStartObject = null;
      return null;
    }
  }

  /** @deprecated Use {@link StepPayloadAtStartObject}. */
  get stepPayloadAtStartObject(): ReturnType<typeof ParseJSONRecursive> | null {
    return this.StepPayloadAtStartObject;
  }

  /**
   * Get parsed PayloadAtEnd for the selected step
   */
  get StepPayloadAtEndObject(): ReturnType<typeof ParseJSONRecursive> | null {
    if (!this.SelectedTimelineItem || this.SelectedTimelineItem.type !== 'step') {
      return null;
    }
    
    const stepData = this.SelectedTimelineItem.data;
    const raw = stepData?.PayloadAtEnd;
    if (!raw) {
      return null;
    }
    if (
      this._cachedStepEndItem === this.SelectedTimelineItem &&
      this._cachedStepEndRaw === raw &&
      this._cachedStepPayloadAtEndObject !== null
    ) {
      return this._cachedStepPayloadAtEndObject;
    }
    this._cachedStepEndItem = this.SelectedTimelineItem;
    this._cachedStepEndRaw = raw;
    
    try {
      let payloadData: unknown = raw;
      try {
        payloadData = JSON.parse(raw);
      } catch {
        payloadData = raw;
      }
      
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      // Re-enabled ParseJSONRecursive with performance optimizations
      this._cachedStepPayloadAtEndObject = ParseJSONRecursive(payloadData, parseOptions);
      return this._cachedStepPayloadAtEndObject;
    } catch {
      this._cachedStepPayloadAtEndObject = null;
      return null;
    }
  }

  /** @deprecated Use {@link StepPayloadAtEndObject}. */
  get stepPayloadAtEndObject(): ReturnType<typeof ParseJSONRecursive> | null {
    return this.StepPayloadAtEndObject;
  }
}
