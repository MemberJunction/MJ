import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { ResourceData } from '@memberjunction/core-entities';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
  BuildConnectorDriftRows,
  BuildConnectorRunAnalyticsRows,
  ConnectorRunAnalyticsRow,
  ConnectorRunRecord,
  ConnectorRunSelectedEventArgs,
  ConnectorRunsSummary,
  FailureCauseLabel,
  SummarizeConnectorRuns,
  UserCanViewConnectorAnalytics,
} from '@memberjunction/ng-integration-analytics';
import { IntegrationDataService, IntegrationSummary } from '../../services/integration-data.service';
import { ExtractErrorMessage, IntegrationFeedbackService } from '../../services/integration-feedback.service';
import { HealthObservatoryService } from '../../../HealthObservatory/services/health-observatory.service';
import {
  BuildConnectorAnalyticsAgentContext,
  BuildIntegrationNotFoundError,
  ConnectorAnalyticsRunSummary,
  NamedIntegrationRecord,
  NavLabelForSurface,
  ResolveIntegrationRecord,
  ResolveIntegrationSurface,
} from '../../integration-agent-context';
import { AgentToolResult, ValidateEnumParam, ValidateStringParam } from '../../../shared/agent-tool-validation';

type DateFilterType = '7d' | '30d' | '90d' | 'all';

const DEFAULT_DATE_FILTER: DateFilterType = '30d';

/** Consent tier the share preview builds the package for. */
const SHARE_PREVIEW_TIER = 'HealthAndAggregatedUsage';

/** Most runs loaded at one time. The newest runs come first. */
const MAX_RUNS = 500;

interface ConnectionOption {
  ID: string;
  Name: string;
}

/**
 * Connector analytics: what each integration connector did in its sync runs, read from
 * `CompanyIntegrationRun.AnalyticsJSON`. Only Owner users and holders of the
 * `Diagnostics: Run Sessions` or `System Administrator` authorization see the runs.
 */
@RegisterClass(BaseResourceComponent, 'IntegrationConnectorAnalytics')
@Component({
  standalone: false,
  selector: 'app-integration-connector-analytics',
  templateUrl: './connector-analytics.component.html',
  styleUrls: ['./connector-analytics.component.css'],
})
export class ConnectorAnalyticsComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
  HasAccess = false;
  IsLoading = true;
  AllRows: ConnectorRunAnalyticsRow[] = [];
  FilteredRows: ConnectorRunAnalyticsRow[] = [];
  Summary: ConnectorRunsSummary = SummarizeConnectorRuns([]);
  Connections: ConnectionOption[] = [];
  SelectedRunID: string | null = null;

  /** True while the share preview shows in the detail area. */
  IsSharePreviewOpen = false;
  IsSharePreviewLoading = false;
  /** The serialized package the next send would share. */
  SharePreviewJson: string | null = null;
  SharePreviewError: string | null = null;

  DateFilter: DateFilterType = DEFAULT_DATE_FILTER;
  ConnectionFilter: string | null = null;

  DateOptions: { Value: DateFilterType; Label: string }[] = [
    { Value: '7d', Label: '7 Days' },
    { Value: '30d', Label: '30 Days' },
    { Value: '90d', Label: '90 Days' },
    { Value: 'all', Label: 'All' },
  ];

  private summaries: IntegrationSummary[] = [];
  private dataService = inject(IntegrationDataService);
  private cdr = inject(ChangeDetectorRef);
  private healthService = inject(HealthObservatoryService);
  private isDestroyed = false;
  /** Increases on each preview request and on close, so a late result of an older request is ignored. */
  private sharePreviewRequest = 0;

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.dataService.Provider = this.ProviderToUse;
    this.HasAccess = UserCanViewConnectorAnalytics(this.ProviderToUse);
    if (this.HasAccess) {
      await this.LoadData();
    } else {
      this.IsLoading = false;
    }
    this.NotifyLoadComplete();
  }

  override ngOnDestroy(): void {
    this.isDestroyed = true;
    super.ngOnDestroy();
  }

  // ── Data Loading ──────────────────────────────────────────

  public LoadError: string | null = null;
  public DetailPanelWidth = 440;
  public InspectorOpen = true;
  private readonly feedback = inject(IntegrationFeedbackService, { optional: true });

  public get MaxP95Ms(): number | null {
    let max: number | null = null;
    for (const row of this.FilteredRows) {
      const http = (row.Analytics as Record<string, unknown> | null)?.['Http'] as Record<string, unknown> | undefined;
      const p95 = typeof http?.['ResponseTimeP95Ms'] === 'number'
        ? http['ResponseTimeP95Ms']
        : typeof http?.['P95Ms'] === 'number'
          ? http['P95Ms']
          : null;
      if (p95 != null) {
        max = max == null ? p95 : Math.max(max, p95);
      }
    }
    return max;
  }

  public get TotalRateLimitHits(): number {
    let total = 0;
    for (const row of this.FilteredRows) {
      const http = (row.Analytics as Record<string, unknown> | null)?.['Http'] as Record<string, unknown> | undefined;
      if (typeof http?.['RateLimitHits'] === 'number') {
        total += http['RateLimitHits'];
      }
    }
    return total;
  }

  public get TotalDriftCount(): number {
    let total = 0;
    for (const row of this.FilteredRows) {
      if (!row.Analytics) continue;
      if (Number.isFinite(row.Analytics.UndeclaredObjectCount)) {
        total += row.Analytics.UndeclaredObjectCount;
      }
      const driftRows = BuildConnectorDriftRows(row.Analytics);
      let fieldDrift = driftRows.reduce(
        (sum, d) =>
          sum +
          (Number.isFinite(d.UndeclaredFieldCount) ? d.UndeclaredFieldCount : 0) +
          (Number.isFinite(d.MissingDeclaredFieldCount) ? d.MissingDeclaredFieldCount : 0),
        0
      );
      if (fieldDrift === 0) {
        for (const obj of row.Analytics.Objects as unknown as Array<Record<string, unknown>>) {
          const objDrift = obj['Drift'] as Record<string, unknown> | undefined;
          if (typeof objDrift?.['UndeclaredFieldCount'] === 'number' && Number.isFinite(objDrift['UndeclaredFieldCount'])) {
            fieldDrift += objDrift['UndeclaredFieldCount'];
          }
          if (typeof objDrift?.['MissingDeclaredFieldCount'] === 'number' && Number.isFinite(objDrift['MissingDeclaredFieldCount'])) {
            fieldDrift += objDrift['MissingDeclaredFieldCount'];
          }
        }
      }
      total += fieldDrift;
    }
    return total;
  }

  public get TotalErroredRecords(): number {
    return this.FilteredRows.reduce((acc, r) => {
      const n = Number(r.RecordsErrored);
      return acc + (r.RecordsErrored != null && Number.isFinite(n) ? n : 0);
    }, 0);
  }

  public ToggleInspector(): void {
    if (this.IsSharePreviewOpen) {
      this.CloseSharePreview();
      this.InspectorOpen = false;
      this.cdr.markForCheck();
      return;
    }
    this.InspectorOpen = !this.InspectorOpen;
    if (this.InspectorOpen && !this.SelectedRunID && this.FilteredRows.length > 0) {
      this.SelectedRunID = this.FilteredRows[0].RunID;
    }
    this.cdr.markForCheck();
  }

  async LoadData(): Promise<void> {
    if (!this.HasAccess) return;
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.detectChanges();
    try {
      const [summaries, runs] = await Promise.all([
        this.dataService.LoadIntegrationSummaries(this.RunViewToUse),
        this.loadRuns(),
      ]);
      this.summaries = summaries;
      this.Connections = summaries.map(s => ({ ID: s.Integration.ID, Name: `${s.Integration.Integration} (${s.Integration.Company})` }));
      this.AllRows = BuildConnectorRunAnalyticsRows(runs);
      const runParam = this.GetQueryParams()?.['run'];
      if (runParam && !this.SelectedRunID) {
        this.SelectedRunID = runParam;
      }
      this.ApplyFilters();
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to load connector analytics.');
      this.LoadError = msg;
      this.feedback?.ShowError('Connector Analytics Load Failed', msg);
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  OnDetailResizeEnd(width: number): void {
    this.DetailPanelWidth = Math.min(680, Math.max(300, Math.round(width)));
    this.cdr.markForCheck();
  }

  private async loadRuns(): Promise<ConnectorRunRecord[]> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const result = await rv.RunView<ConnectorRunRecord>({
      EntityName: 'MJ: Company Integration Runs',
      ExtraFilter: 'AnalyticsJSON IS NOT NULL',
      OrderBy: 'StartedAt DESC',
      MaxRows: MAX_RUNS,
      Fields: ['ID', 'CompanyIntegrationID', 'Integration', 'Status', 'StartedAt', 'AnalyticsJSON'],
      ResultType: 'simple',
    });
    if (!result.Success) {
      throw new Error(result.ErrorMessage || 'Failed to load connector analytics runs.');
    }
    return result.Results;
  }

  async Refresh(): Promise<void> {
    await this.LoadData();
  }

  // ── Filtering ─────────────────────────────────────────────

  ApplyFilters(): void {
    const cutoff = this.dateCutoff(this.DateFilter);
    this.FilteredRows = this.AllRows.filter(r =>
      (!this.ConnectionFilter || UUIDsEqual(r.CompanyIntegrationID, this.ConnectionFilter)) &&
      (!cutoff || (r.StartedAt !== null && r.StartedAt >= cutoff)));
    this.Summary = SummarizeConnectorRuns(this.FilteredRows);
    if (this.SelectedRunID && !this.FilteredRows.some(r => UUIDsEqual(r.RunID, this.SelectedRunID))) {
      this.SelectedRunID = null;
    }
    if (this.InspectorOpen && !this.IsSharePreviewOpen && !this.SelectedRunID && this.FilteredRows.length > 0) {
      this.SelectedRunID = this.FilteredRows[0].RunID;
    }
    this.emitAgentContext();
  }

  private dateCutoff(range: DateFilterType): Date | null {
    if (range === 'all') return null;
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    return cutoff;
  }

  SetDateFilter(range: DateFilterType): void {
    this.DateFilter = range;
    this.ApplyFilters();
  }

  SetConnectionFilter(id: string | null): void {
    this.ConnectionFilter = id;
    this.ApplyFilters();
  }

  get FilterFields(): FilterFieldConfig[] {
    return [
      {
        key: 'dateRange',
        type: 'chips',
        label: 'Date range',
        chipOptions: this.DateOptions.map(d => ({ text: d.Label, value: d.Value })),
      },
      {
        key: 'connection',
        type: 'dropdown',
        label: 'Integration',
        icon: 'fa-solid fa-plug',
        placeholder: 'All Integrations',
        filterable: this.Connections.length > 10,
        options: [
          { text: 'All Integrations', value: '' },
          ...this.Connections.map(c => ({ text: c.Name, value: c.ID })),
        ],
      },
    ];
  }

  get FilterValues(): Record<string, unknown> {
    return { dateRange: this.DateFilter, connection: this.ConnectionFilter ?? '' };
  }

  get ActiveFilterCount(): number {
    return (this.DateFilter !== DEFAULT_DATE_FILTER ? 1 : 0) + (this.ConnectionFilter ? 1 : 0);
  }

  OnFilterValuesChange(values: Record<string, unknown>): void {
    const dateRange = this.DateOptions.find(d => d.Value === values['dateRange'])?.Value;
    if (dateRange && dateRange !== this.DateFilter) {
      this.SetDateFilter(dateRange);
    }
    const connection = typeof values['connection'] === 'string' && values['connection'] ? values['connection'] : null;
    if (connection !== this.ConnectionFilter) {
      this.SetConnectionFilter(connection);
    }
  }

  ResetFilters(): void {
    this.DateFilter = DEFAULT_DATE_FILTER;
    this.ConnectionFilter = null;
    this.ApplyFilters();
  }

  // ── Selection ─────────────────────────────────────────────

  get SelectedRow(): ConnectorRunAnalyticsRow | null {
    if (!this.SelectedRunID) return null;
    return this.FilteredRows.find(r => UUIDsEqual(r.RunID, this.SelectedRunID)) ?? null;
  }

  get SuccessRateLabel(): string {
    return this.Summary.ConnectorSuccessRate === null ? '—' : `${this.Summary.ConnectorSuccessRate}%`;
  }

  OnRunSelected(event: ConnectorRunSelectedEventArgs): void {
    this.CloseSharePreview();
    this.SelectedRunID = event.RunID;
    this.InspectorOpen = true;
    this.emitAgentContext();
  }

  CloseDetail(): void {
    this.InspectorOpen = false;
    this.SelectedRunID = null;
    this.emitAgentContext();
  }

  // ── Share Preview ─────────────────────────────────────────

  /** Opens the share preview in the detail area and loads what the next send would share. */
  async OpenSharePreview(): Promise<void> {
    const request = ++this.sharePreviewRequest;
    this.SelectedRunID = null;
    this.IsSharePreviewOpen = true;
    this.IsSharePreviewLoading = true;
    this.SharePreviewJson = null;
    this.SharePreviewError = null;
    this.emitAgentContext();
    this.cdr.detectChanges();
    try {
      const preview = await this.healthService.PreviewSharePackage(SHARE_PREVIEW_TIER, this.ProviderToUse);
      if (!this.isCurrentSharePreview(request)) return;
      this.SharePreviewJson = preview.payloadJson;
    } catch (err) {
      if (!this.isCurrentSharePreview(request)) return;
      this.SharePreviewError = err instanceof Error ? err.message : String(err);
      console.error('[IntegrationConnectorAnalytics] Failed to load the share preview:', err);
    }
    this.IsSharePreviewLoading = false;
    this.cdr.detectChanges();
  }

  CloseSharePreview(): void {
    this.sharePreviewRequest++;
    this.IsSharePreviewOpen = false;
    this.IsSharePreviewLoading = false;
    this.SharePreviewJson = null;
    this.SharePreviewError = null;
  }

  /** True when the request is still the open preview and the page is still alive. */
  private isCurrentSharePreview(request: number): boolean {
    return !this.isDestroyed && this.IsSharePreviewOpen && request === this.sharePreviewRequest;
  }

  // ---------------------------------------------------------------------------
  // AI Agent Context & Client Tools
  //
  // 🔒 SAFETY BOUNDARY: The Connector analytics surface exposes ONLY read-only
  // navigation / filter / select / open-record / refresh tools to the agent
  // (SwitchIntegrationSurface, FilterConnectorAnalyticsByTimeRange,
  // FilterConnectorAnalyticsByIntegration, SelectConnectorRun,
  // OpenConnectorRunRecord, RefreshIntegrationData). It does NOT expose any sync
  // trigger, any mutation, or the run error log. When the user is not allowed
  // to see connector analytics, the context holds only the access flag and only
  // SwitchIntegrationSurface is registered.
  // ---------------------------------------------------------------------------

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  private emitAgentContext(): void {
    const kpis = this.dataService.ComputeKPIs(this.summaries);
    const selected = this.SelectedRow;
    const context = BuildConnectorAnalyticsAgentContext({
      KPIs: {
        TotalIntegrations: kpis.TotalIntegrations,
        ActiveSyncs: kpis.ActiveSyncs,
        RecordsSyncedToday: kpis.RecordsSyncedToday,
        SyncErrorRate: kpis.ErrorRate,
        PipelineCount: 0,
        ScheduledSyncCount: 0,
      },
      IsLoading: this.IsLoading,
      HasAccess: this.HasAccess,
      DateFilter: this.DateFilter,
      ConnectorFilterName: this.Connections.find(c => UUIDsEqual(c.ID, this.ConnectionFilter))?.Name ?? null,
      FilteredRunCount: this.FilteredRows.length,
      TotalRunCount: this.AllRows.length,
      FailedRunCount: this.Summary.FailedRunCount,
      ConnectorFailureCount: this.Summary.ConnectorFailureCount,
      ConnectorSuccessRate: this.Summary.ConnectorSuccessRate,
      HTTPCallCount: this.Summary.HTTPCallCount,
      VisibleRuns: this.FilteredRows.map(r => this.buildRunSummary(r)),
      SelectedRunId: selected?.RunID ?? null,
      SelectedRunName: selected ? this.runLabel(selected) : null,
      AvailableConnectorNames: this.Connections.map(c => c.Name),
    });
    this.navigationService.SetAgentContext(this, context);
  }

  private registerAgentTools(): void {
    const switchSurface = {
      Name: 'SwitchIntegrationSurface',
      Description: 'Switch to a different Integration surface. Valid surfaces: Overview, Connections, Activity, Schedules, ConnectorAnalytics.',
      ParameterSchema: { type: 'object', properties: { surface: { type: 'string' } }, required: ['surface'] },
      Handler: async (params: Record<string, unknown>) => this.toolSwitchSurface(params),
    };
    if (!this.HasAccess) {
      this.navigationService.SetAgentClientTools(this, [switchSurface]);
      return;
    }
    this.navigationService.SetAgentClientTools(this, [
      switchSurface,
      {
        Name: 'FilterConnectorAnalyticsByTimeRange',
        Description: 'Filter the connector runs by time range. Valid: 7d, 30d, 90d, all.',
        ParameterSchema: { type: 'object', properties: { range: { type: 'string' } }, required: ['range'] },
        Handler: async (params: Record<string, unknown>) => this.toolFilterByTimeRange(params),
      },
      {
        Name: 'FilterConnectorAnalyticsByIntegration',
        Description: 'Filter the connector runs to one integration. Accepts the integration ID or name (exact or partial), or "all" to clear.',
        ParameterSchema: { type: 'object', properties: { integration: { type: 'string' } }, required: ['integration'] },
        Handler: async (params: Record<string, unknown>) => this.toolFilterByIntegration(params),
      },
      {
        Name: 'SelectConnectorRun',
        Description: 'Open the detail panel for a connector run (HTTP counts, objects, undeclared fields). Accepts the run ID or a run label (exact or partial).',
        ParameterSchema: { type: 'object', properties: { run: { type: 'string' } }, required: ['run'] },
        Handler: async (params: Record<string, unknown>) => this.toolSelectRun(params),
      },
      {
        Name: 'OpenConnectorRunRecord',
        Description: 'Open a company-integration-run record in a tab for viewing. Accepts the run ID or a run label (exact or partial).',
        ParameterSchema: { type: 'object', properties: { run: { type: 'string' } }, required: ['run'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenRunRecord(params),
      },
      {
        Name: 'RefreshIntegrationData',
        Description: 'Reload the connector runs.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.LoadData();
          return { Success: true };
        },
      },
    ]);
  }

  private async toolSwitchSurface(params: Record<string, unknown>): Promise<AgentToolResult> {
    const surface = ResolveIntegrationSurface(params['surface']);
    if (!surface) {
      return { Success: false, ErrorMessage: 'Invalid surface. Expected one of: Overview, Connections, Activity, Schedules, ConnectorAnalytics.' };
    }
    const tabId = await this.navigationService.OpenNavItemByName(NavLabelForSurface(surface));
    return tabId ? { Success: true } : { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
  }

  private toolFilterByTimeRange(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateEnumParam<DateFilterType>(params['range'], this.DateOptions.map(d => d.Value), 'range');
    if (!check.ok) return check.result;
    this.SetDateFilter(check.value);
    return { Success: true };
  }

  private toolFilterByIntegration(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['integration'], 'integration');
    if (!check.ok) return check.result;
    if (check.value.trim().toLowerCase() === 'all') {
      this.SetConnectionFilter(null);
      return { Success: true };
    }
    const match = ResolveIntegrationRecord(check.value, this.Connections);
    if (!match) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, this.Connections, 'integration') };
    }
    this.SetConnectionFilter(match.ID);
    return { Success: true };
  }

  private toolSelectRun(params: Record<string, unknown>): AgentToolResult {
    const match = this.resolveRunFromParam(params['run']);
    if (!match.ok) return match.result;
    this.CloseSharePreview();
    this.SelectedRunID = match.value.ID;
    this.cdr.detectChanges();
    this.emitAgentContext();
    return { Success: true };
  }

  private toolOpenRunRecord(params: Record<string, unknown>): AgentToolResult {
    const match = this.resolveRunFromParam(params['run']);
    if (!match.ok) return match.result;
    this.navigationService.OpenEntityRecord('MJ: Company Integration Runs', CompositeKey.FromID(match.value.ID));
    return { Success: true };
  }

  /** Resolves an agent-supplied run reference (ID or label) against the visible runs. */
  private resolveRunFromParam(raw: unknown): { ok: true; value: NamedIntegrationRecord } | { ok: false; result: AgentToolResult } {
    const check = ValidateStringParam(raw, 'run');
    if (!check.ok) return { ok: false, result: check.result };
    const candidates: NamedIntegrationRecord[] = this.FilteredRows.map(r => ({ ID: r.RunID, Name: this.runLabel(r) }));
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { ok: false, result: { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'run') } };
    }
    return { ok: true, value: match };
  }

  /** Label for a run, used for agent name resolution and context. */
  private runLabel(row: ConnectorRunAnalyticsRow): string {
    const when = row.StartedAt ? row.StartedAt.toISOString().slice(0, 16).replace('T', ' ') : 'not started';
    return `${row.Connector} · ${when}`;
  }

  private buildRunSummary(row: ConnectorRunAnalyticsRow): ConnectorAnalyticsRunSummary {
    return {
      ID: row.RunID,
      Name: this.runLabel(row),
      Status: row.Status,
      Cause: FailureCauseLabel(row.FailureCause),
      HTTPCalls: row.HTTPCalls,
      When: row.StartedAt ? this.dataService.ComputeRelativeTime(row.StartedAt.toISOString()) : '',
    };
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Connector analytics';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-chart-column';
  }
}
