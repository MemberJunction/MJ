import { ChangeDetectorRef, Component, OnInit, OnDestroy, AfterViewInit, inject } from '@angular/core';
import { RegisterClass, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { ResourceData } from '@memberjunction/core-entities';
import type { MJCompanyIntegrationRunEntity } from '@memberjunction/core-entities';
import { CompositeKey, IRunViewProvider, RunView } from '@memberjunction/core';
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
import { HealthObservatoryService } from '../../../HealthObservatory/services/health-observatory.service';
import {
  IntegrationDataService,
  IntegrationSummary,
  IntegrationRunRow,
  RunDetailRow,
  RunAPILogRow,
  EntityMapRow,
} from '../../services/integration-data.service';
import type { IntegrationRunEventItem } from '@memberjunction/graphql-dataprovider';
import {
  DetectIntegrationErrorCode,
  ExtractErrorMessage,
  IntegrationFeedbackService,
} from '../../services/integration-feedback.service';
import {
  BuildActivityAgentContext,
  BuildConnectorAnalyticsAgentContext,
  ConnectorAnalyticsRunSummary,
  ResolveIntegrationSurface,
  NavLabelForSurface,
  ResolveIntegrationRecord,
  BuildIntegrationNotFoundError,
  ActivityRunSummary,
  NamedIntegrationRecord,
} from '../../integration-agent-context';
import { AgentToolResult, ValidateEnumParam, ValidateStringParam } from '../../../shared/agent-tool-validation';

/**
 * The activity filter's choices: 'All' plus every real run status, derived from the entity so the
 * filter can never silently lose a status the database can produce. The hand-written union this
 * replaces had already fallen behind — 'Queued' rows existed and were unfilterable.
 */
type StatusFilterType = 'All' | MJCompanyIntegrationRunEntity['Status'];
type DateFilterType = 'today' | '7d' | '30d' | '90d' | 'all';
type ActivityViewMode = 'runs' | 'telemetry';
type ActivityDetailTab = 'entities' | 'telemetry' | 'api' | 'events' | 'watermarks';

interface IntegrationRunRowWithAnalytics extends IntegrationRunRow {
  AnalyticsJSON?: string | null;
}

interface WatermarkRow {
  ID: string;
  EntityMapID: string;
  WatermarkType: string;
  WatermarkValue: string | null;
  LastSyncAt: string | null;
  EntityMap: string;
}

interface IntegrationOption {
  ID: string;
  Name: string;
}

@RegisterClass(BaseResourceComponent, 'IntegrationActivity')
@Component({
  standalone: false,
  selector: 'app-integration-activity',
  templateUrl: './activity.component.html',
  styleUrls: ['./activity.component.css']
})
export class ActivityComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
  private static readonly PREFS_SETTING = 'mj.integrations.activity.prefs.v1';
  private static readonly SHARE_PREVIEW_TIER = 'HealthAndAggregatedUsage';

  public DetailPanelWidth = 420;
  private pendingRunParam: string | null = null;
  private isDestroyed = false;
  private sharePreviewRequest = 0;

  // Data
  AllRuns: IntegrationRunRowWithAnalytics[] = [];
  FilteredRuns: IntegrationRunRowWithAnalytics[] = [];
  AllAnalyticsRows: ConnectorRunAnalyticsRow[] = [];
  AnalyticsRowByRunID = new Map<string, ConnectorRunAnalyticsRow>();
  private runLookupByID = new Map<string, IntegrationRunRowWithAnalytics>();
  FilteredAnalyticsRows: ConnectorRunAnalyticsRow[] = [];
  AnalyticsSummary: ConnectorRunsSummary = SummarizeConnectorRuns([]);
  HasTelemetryAccess = false;
  ViewMode: ActivityViewMode = 'runs';

  // Share preview state (Connector Telemetry)
  IsSharePreviewOpen = false;
  IsSharePreviewLoading = false;
  SharePreviewJson: string | null = null;
  SharePreviewError: string | null = null;

  Summaries: IntegrationSummary[] = [];
  Integrations: IntegrationOption[] = [];
  SelectedRunID: string | null = null;
  SelectedRunDetails: RunDetailRow[] = [];
  WatermarkData: WatermarkRow[] = [];
  IsLoading = true;
  IsLoadingDetail = false;
  LoadError: string | null = null;
  private feedback = inject(IntegrationFeedbackService, { optional: true });
  private healthService = inject(HealthObservatoryService, { optional: true });

  // Filters
  StatusFilter: StatusFilterType = 'All';
  IntegrationFilter: string | null = null;
  DateFilter: DateFilterType = '7d';
  SearchQuery = '';
  ExpandedRunID: string | null = null;

  // Expanded row details cache
  private expandedDetails: RunDetailRow[] = [];
  private isLoadingExpanded = false;

  // Detail panel state
  InspectorOpen = true;
  ActiveDetailTab: ActivityDetailTab = 'entities';
  IsLoadingWatermarks = false;
  SelectedRunAPILogs: RunAPILogRow[] = [];
  IsLoadingAPILogs = false;
  SelectedRunEvents: IntegrationRunEventItem[] = [];
  IsLoadingEvents = false;
  EventsError: string | null = null;
  CopiedError = false;

  StatusOptions: StatusFilterType[] = ['All', 'Success', 'Failed', 'Cancelled', 'In Progress', 'Queued', 'Pending'];
  DateOptions: { Value: DateFilterType; Label: string }[] = [
    { Value: 'today', Label: 'Today' },
    { Value: '7d', Label: '7 Days' },
    { Value: '30d', Label: '30 Days' },
    { Value: '90d', Label: '90 Days' },
    { Value: 'all', Label: 'All' }
  ];

  private dataService = inject(IntegrationDataService);
  private cdr = inject(ChangeDetectorRef);

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.HasTelemetryAccess = UserCanViewConnectorAnalytics(this.ProviderToUse);
    this.loadPreferences();
    this.applyQueryParams(this.GetQueryParams());
    if (!this.HasTelemetryAccess && this.ViewMode === 'telemetry') {
      this.ViewMode = 'runs';
    }
    if (!this.HasTelemetryAccess && this.ActiveDetailTab === 'telemetry') {
      this.ActiveDetailTab = 'entities';
    }
    this.dataService.Provider = this.ProviderToUse;
    await this.LoadData();
    if (this.pendingRunParam) {
      await this.SelectRun(this.pendingRunParam, true);
    } else if (this.InspectorOpen) {
      const initialRunID = this.ViewMode === 'telemetry'
        ? (this.FilteredAnalyticsRows[0]?.RunID ?? this.FilteredRuns[0]?.ID ?? null)
        : (this.FilteredRuns[0]?.ID ?? null);
      if (initialRunID) {
        await this.SelectRun(initialRunID, true);
      }
    }
    this.NotifyLoadComplete();
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    void FlushPendingUserJsonSetting(ActivityComponent.PREFS_SETTING);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.ApplyFilters();
    if (this.pendingRunParam && !UUIDsEqual(this.SelectedRunID, this.pendingRunParam)) {
      void this.SelectRun(this.pendingRunParam);
    }
    this.cdr.detectChanges();
  }

  OnDetailResizeEnd(width: number): void {
    this.DetailPanelWidth = Math.min(640, Math.max(280, Math.round(width)));
    this.savePreferences();
    this.cdr.markForCheck();
  }

  // ── Data Loading ──────────────────────────────────────────

  async LoadData(): Promise<void> {
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.detectChanges();
    try {
      const provider = this.RunViewToUse;
      const [summaries, runs] = await Promise.all([
        this.dataService.LoadIntegrationSummaries(provider),
        this.loadAllRuns(provider)
      ]);
      this.Summaries = summaries;
      this.Integrations = this.buildIntegrationOptions(summaries);
      this.AllRuns = runs;
      this.ApplyFilters();
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to load integration activity.');
      this.LoadError = msg;
      this.feedback?.ShowError('Failed to Load Activity', msg, { ErrorCode: DetectIntegrationErrorCode(msg) });
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
    }
  }

  private async loadAllRuns(provider: IRunViewProvider | null): Promise<IntegrationRunRowWithAnalytics[]> {
    const rv = provider ? new RunView(provider) : RunView.FromMetadataProvider(this.ProviderToUse);
    const baseFields = ['ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords',
      'Status', 'ErrorLog', 'Integration', 'Company', 'RunByUser'];
    const fields = this.HasTelemetryAccess ? [...baseFields, 'AnalyticsJSON'] : baseFields;

    const [result, analyticsResult] = await Promise.all([
      rv.RunView<IntegrationRunRowWithAnalytics>({
        EntityName: 'MJ: Company Integration Runs',
        ExtraFilter: '',
        OrderBy: 'StartedAt DESC',
        MaxRows: 500,
        Fields: fields,
        ResultType: 'simple'
      }),
      this.HasTelemetryAccess
        ? rv.RunView<IntegrationRunRowWithAnalytics>({
            EntityName: 'MJ: Company Integration Runs',
            ExtraFilter: 'AnalyticsJSON IS NOT NULL',
            OrderBy: 'StartedAt DESC',
            MaxRows: 500,
            Fields: fields,
            ResultType: 'simple'
          })
        : Promise.resolve({ Success: true, Results: [] as IntegrationRunRowWithAnalytics[], ErrorMessage: '' })
    ]);
    if (!result.Success) {
      throw new Error(result.ErrorMessage || 'Failed to load sync run history.');
    }
    const enriched = await this.dataService.EnrichInProgressRuns(result.Results, provider);
    const runs: IntegrationRunRowWithAnalytics[] = enriched.map(r => ({
      ...r,
      TotalRecords: this.dataService.ResolveEffectiveTotalRecords(r),
    }));

    this.runLookupByID = new Map(runs.map(r => [r.ID.toLowerCase(), r]));

    if (this.HasTelemetryAccess) {
      const analyticsSource = analyticsResult.Success && analyticsResult.Results.length > 0
        ? analyticsResult.Results
        : runs.filter(r => !!r.AnalyticsJSON);
      for (const r of analyticsSource) {
        const key = r.ID.toLowerCase();
        if (!this.runLookupByID.has(key)) {
          this.runLookupByID.set(key, r);
        }
      }
      const records: ConnectorRunRecord[] = analyticsSource
        .filter(r => !!r.AnalyticsJSON)
        .map(r => ({
          ID: r.ID,
          CompanyIntegrationID: r.CompanyIntegrationID,
          Integration: r.Integration,
          Status: r.Status as ConnectorRunRecord['Status'],
          StartedAt: r.StartedAt ? (r.StartedAt instanceof Date ? r.StartedAt.toISOString() : String(r.StartedAt)) : null,
          AnalyticsJSON: r.AnalyticsJSON ?? null,
        }));
      const parsed = BuildConnectorRunAnalyticsRows(records);
      this.AllAnalyticsRows = parsed;
      this.AnalyticsRowByRunID = new Map(parsed.map(row => [row.RunID.toLowerCase(), row]));
    } else {
      this.AllAnalyticsRows = [];
      this.AnalyticsRowByRunID = new Map();
    }
    return runs;
  }

  private buildIntegrationOptions(summaries: IntegrationSummary[]): IntegrationOption[] {
    return summaries.map(s => ({
      ID: s.Integration.ID,
      Name: `${s.Integration.Integration} (${s.Integration.Company})`
    }));
  }

  async LoadRunDetails(runID: string): Promise<RunDetailRow[]> {
    try {
      return await this.dataService.LoadRunDetails(runID, this.RunViewToUse);
    } catch (err) {
      console.error('[IntegrationActivity] Failed to load run details:', err);
      return [];
    }
  }

  async LoadWatermarks(companyIntegrationID: string): Promise<void> {
    this.IsLoadingWatermarks = true;
    this.cdr.detectChanges();
    try {
      this.WatermarkData = await this.loadWatermarkData(companyIntegrationID);
    } catch (err) {
      console.error('[IntegrationActivity] Failed to load watermarks:', err);
    } finally {
      this.IsLoadingWatermarks = false;
      this.cdr.detectChanges();
    }
  }

  private async loadWatermarkData(companyIntegrationID: string): Promise<WatermarkRow[]> {
    const entityMaps = await this.dataService.LoadEntityMaps(companyIntegrationID, this.RunViewToUse);
    if (entityMaps.length === 0) return [];

    const validIDs = entityMaps.map(m => m.ID).filter(id => IsValidUUID(id));
    if (validIDs.length === 0) return [];
    const entityMapIDs = validIDs.map(id => `'${id.trim()}'`).join(',');
    const rv = this.RunViewToUse ? new RunView(this.RunViewToUse) : RunView.FromMetadataProvider(this.ProviderToUse);
    const result = await rv.RunView<WatermarkRow>({
      EntityName: 'MJ: Company Integration Sync Watermarks',
      ExtraFilter: `EntityMapID IN (${entityMapIDs})`,
      OrderBy: 'LastSyncAt DESC',
      Fields: ['ID', 'EntityMapID', 'WatermarkType', 'WatermarkValue', 'LastSyncAt'],
      ResultType: 'simple'
    });

    return this.mergeWatermarksWithEntityMaps(result.Results, entityMaps);
  }

  private mergeWatermarksWithEntityMaps(
    watermarks: WatermarkRow[],
    entityMaps: EntityMapRow[]
  ): WatermarkRow[] {
    const mapLookup = new Map(entityMaps.map(m => [m.ID.toLowerCase(), m]));
    return watermarks.map(w => ({
      ...w,
      EntityMap: mapLookup.get(w.EntityMapID?.toLowerCase())?.ExternalObjectName ?? w.EntityMapID
    }));
  }

  // ── Filtering ─────────────────────────────────────────────

  ApplyFilters(): void {
    let filtered = this.AllRuns;
    filtered = this.filterByStatus(filtered);
    filtered = this.filterByIntegration(filtered);
    filtered = this.filterByDate(filtered);
    filtered = this.filterBySearch(filtered);
    this.FilteredRuns = filtered;
    if (this.HasTelemetryAccess) {
      const cutoff = this.getDateCutoff(this.DateFilter);
      const query = this.SearchQuery.toLowerCase().trim();
      this.FilteredAnalyticsRows = this.AllAnalyticsRows.filter(row => {
        if (this.StatusFilter !== 'All' && row.Status !== this.StatusFilter) return false;
        if (this.IntegrationFilter && !UUIDsEqual(row.CompanyIntegrationID, this.IntegrationFilter)) return false;
        if (cutoff && (!row.StartedAt || row.StartedAt < cutoff)) return false;
        if (query) {
          const linked = this.runLookupByID.get(row.RunID.toLowerCase());
          const matchesConnector = row.Connector.toLowerCase().includes(query);
          const matchesCompany = linked?.Company?.toLowerCase().includes(query) ?? false;
          if (!matchesConnector && !matchesCompany) return false;
        }
        return true;
      });
      this.AnalyticsSummary = SummarizeConnectorRuns(this.FilteredAnalyticsRows);
    } else {
      this.FilteredAnalyticsRows = [];
      this.AnalyticsSummary = SummarizeConnectorRuns([]);
    }
    this.savePreferences();
    this.syncQueryParams();
    this.emitAgentContext();
  }

  public SetViewMode(mode: ActivityViewMode): void {
    if (mode === 'telemetry' && !this.HasTelemetryAccess) return;
    if (this.ViewMode === mode) return;
    this.ViewMode = mode;
    this.CloseSharePreview();
    if (mode === 'telemetry') {
      if (this.ActiveDetailTab === 'entities' || this.ActiveDetailTab === 'watermarks') {
        this.ActiveDetailTab = 'telemetry';
      }
      if (this.InspectorOpen && this.FilteredAnalyticsRows.length > 0 && !this.SelectedAnalyticsRow) {
        void this.SelectRun(this.FilteredAnalyticsRows[0].RunID, true);
      }
    } else if (this.ActiveDetailTab === 'telemetry' && !this.SelectedAnalyticsRow) {
      this.ActiveDetailTab = 'entities';
    }
    this.savePreferences();
    this.syncQueryParams();
    this.emitAgentContext();
    this.cdr.markForCheck();
  }

  public OnAnalyticsRunSelected(event: ConnectorRunSelectedEventArgs): void {
    this.CloseSharePreview();
    if (this.ActiveDetailTab !== 'telemetry' && this.HasTelemetryAccess) {
      this.ActiveDetailTab = 'telemetry';
    }
    void this.SelectRun(event.RunID, true);
  }

  public get SelectedAnalyticsRow(): ConnectorRunAnalyticsRow | null {
    if (!this.SelectedRunID || !this.HasTelemetryAccess) return null;
    return this.AnalyticsRowByRunID.get(this.SelectedRunID.toLowerCase()) ?? null;
  }

  public GetRunAnalytics(runID: string): ConnectorRunAnalyticsRow | null {
    return this.AnalyticsRowByRunID.get(runID.toLowerCase()) ?? null;
  }

  public GetRunDriftCount(runID: string): number {
    const row = this.GetRunAnalytics(runID);
    return row ? this.countDriftForRow(row) : 0;
  }

  public get TelemetrySuccessRateLabel(): string {
    return this.AnalyticsSummary.ConnectorSuccessRate === null ? '—' : `${this.AnalyticsSummary.ConnectorSuccessRate}%`;
  }

  public get TelemetryMaxP95Ms(): number | null {
    let max: number | null = null;
    for (const row of this.FilteredAnalyticsRows) {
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

  public get TelemetryRateLimitHits(): number {
    let total = 0;
    for (const row of this.FilteredAnalyticsRows) {
      const http = (row.Analytics as Record<string, unknown> | null)?.['Http'] as Record<string, unknown> | undefined;
      if (typeof http?.['RateLimitHits'] === 'number' && Number.isFinite(http['RateLimitHits'])) {
        total += http['RateLimitHits'];
      }
    }
    return total;
  }

  public get TelemetryDriftCount(): number {
    return this.FilteredAnalyticsRows.reduce((acc, row) => acc + this.countDriftForRow(row), 0);
  }

  public get TelemetryErroredRecords(): number {
    return this.FilteredAnalyticsRows.reduce((acc, r) => {
      const n = Number(r.RecordsErrored);
      return acc + (r.RecordsErrored != null && Number.isFinite(n) ? n : 0);
    }, 0);
  }

  private countDriftForRow(row: ConnectorRunAnalyticsRow): number {
    if (!row.Analytics) return 0;
    let total = Number.isFinite(row.Analytics.UndeclaredObjectCount) ? row.Analytics.UndeclaredObjectCount : 0;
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
    return total + fieldDrift;
  }

  public async OpenSharePreview(): Promise<void> {
    if (!this.HasTelemetryAccess || !this.healthService) return;
    const request = ++this.sharePreviewRequest;
    this.IsSharePreviewOpen = true;
    this.InspectorOpen = true;
    this.IsSharePreviewLoading = true;
    this.SharePreviewJson = null;
    this.SharePreviewError = null;
    this.cdr.detectChanges();
    try {
      const preview = await this.healthService.PreviewSharePackage(ActivityComponent.SHARE_PREVIEW_TIER, this.ProviderToUse);
      if (this.isDestroyed || !this.IsSharePreviewOpen || request !== this.sharePreviewRequest) return;
      this.SharePreviewJson = preview.payloadJson;
    } catch (err) {
      if (this.isDestroyed || !this.IsSharePreviewOpen || request !== this.sharePreviewRequest) return;
      this.SharePreviewError = ExtractErrorMessage(err, 'Failed to build telemetry share preview.');
    } finally {
      if (!this.isDestroyed && request === this.sharePreviewRequest) {
        this.IsSharePreviewLoading = false;
        this.cdr.detectChanges();
      }
    }
  }

  public CloseSharePreview(): void {
    this.sharePreviewRequest++;
    this.IsSharePreviewOpen = false;
    this.IsSharePreviewLoading = false;
    this.SharePreviewJson = null;
    this.SharePreviewError = null;
  }

  // ---------------------------------------------------------------------------
  // AI Agent Context & Client Tools
  //
  // 🔒 SAFETY BOUNDARY: The Activity surface exposes ONLY read-only filter /
  // search / select / open-record / navigation / refresh tools to the agent
  // (SwitchIntegrationSurface, FilterActivityByStatus / ByTimeRange / ByIntegration,
  // SearchActivity, ClearActivityFilters, SelectActivityRun, OpenActivityRunRecord,
  // RefreshIntegrationData). It deliberately does NOT expose any sync trigger
  // (RunSync — a LIVE external sync), nor any mutation of mappings, schedules, or
  // credentials. SelectActivityRun opens the read-only detail panel;
  // OpenActivityRunRecord opens the run record in a tab for VIEWING (not editing).
  // The agent can narrow what's shown and select/open runs; the user performs
  // every mutating action from the UI.
  // ---------------------------------------------------------------------------

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  private emitAgentContext(): void {
    const kpis = this.dataService.ComputeKPIs(this.Summaries);
    const sharedKpis = {
      TotalIntegrations: kpis.TotalIntegrations,
      ActiveSyncs: kpis.ActiveSyncs,
      RecordsSyncedToday: kpis.RecordsSyncedToday,
      SyncErrorRate: kpis.ErrorRate,
      PipelineCount: 0,
      ScheduledSyncCount: 0,
    };

    if (this.ViewMode === 'telemetry' && this.HasTelemetryAccess) {
      const selectedAnalytics = this.SelectedAnalyticsRow;
      const context = BuildConnectorAnalyticsAgentContext({
        KPIs: sharedKpis,
        IsLoading: this.IsLoading,
        HasAccess: this.HasTelemetryAccess,
        DateFilter: this.DateFilter,
        ConnectorFilterName: this.resolveIntegrationFilterName(),
        FilteredRunCount: this.FilteredAnalyticsRows.length,
        TotalRunCount: this.AllAnalyticsRows.length,
        FailedRunCount: this.AnalyticsSummary.FailedRunCount,
        ConnectorFailureCount: this.AnalyticsSummary.ConnectorFailureCount,
        ConnectorSuccessRate: this.AnalyticsSummary.ConnectorSuccessRate,
        HTTPCallCount: this.AnalyticsSummary.HTTPCallCount,
        VisibleRuns: this.FilteredAnalyticsRows.map(r => this.buildTelemetryRunSummary(r)),
        SelectedRunId: this.SelectedRunID,
        SelectedRunName: selectedAnalytics ? this.telemetryRunLabel(selectedAnalytics) : null,
        AvailableConnectorNames: this.Integrations.map(i => i.Name),
      });
      this.navigationService.SetAgentContext(this, context);
      return;
    }

    const selectedRun = this.GetSelectedRun();
    const context = BuildActivityAgentContext({
      KPIs: sharedKpis,
      IsLoading: this.IsLoading,
      StatusFilter: this.StatusFilter,
      DateFilter: this.DateFilter,
      IntegrationFilterName: this.resolveIntegrationFilterName(),
      SearchQuery: this.SearchQuery,
      FilteredRunCount: this.FilteredRuns.length,
      TotalRunCount: this.AllRuns.length,
      SuccessfulRunCount: this.SuccessfulRuns,
      FailedRunCount: this.FailedRuns,
      TotalRecordsProcessed: this.TotalRecordsProcessed,
      VisibleRuns: this.FilteredRuns.map(r => this.buildRunSummary(r)),
      SelectedRunId: this.SelectedRunID,
      SelectedRunName: selectedRun ? this.runLabel(selectedRun) : null,
      AvailableIntegrationNames: this.Integrations.map(i => i.Name),
    });
    this.navigationService.SetAgentContext(this, context);
  }

  private telemetryRunLabel(row: ConnectorRunAnalyticsRow): string {
    const when = this.dataService.ComputeRelativeTime(row.StartedAt);
    return `${row.Connector} · ${when}`;
  }

  private buildTelemetryRunSummary(row: ConnectorRunAnalyticsRow): ConnectorAnalyticsRunSummary {
    return {
      ID: row.RunID,
      Name: this.telemetryRunLabel(row),
      Status: row.Status,
      Cause: FailureCauseLabel(row.FailureCause),
      HTTPCalls: row.HTTPCalls,
      When: this.dataService.ComputeRelativeTime(row.StartedAt),
    };
  }

  private registerAgentTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchIntegrationSurface',
        Description: 'Switch to a different Integration surface. Valid surfaces: Overview, Connections, Activity, Schedules, ConnectorAnalytics.',
        ParameterSchema: { type: 'object', properties: { surface: { type: 'string' } }, required: ['surface'] },
        Handler: async (params: Record<string, unknown>) => this.toolSwitchSurface(params),
      },
      {
        Name: 'FilterActivityByStatus',
        Description: 'Filter the run-activity list by status. Valid: All, Success, Failed, In Progress, Pending.',
        ParameterSchema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] },
        Handler: async (params: Record<string, unknown>) => this.toolFilterByStatus(params),
      },
      {
        Name: 'FilterActivityByTimeRange',
        Description: 'Filter the run-activity list by time range. Valid: today, 7d, 30d, 90d, all.',
        ParameterSchema: { type: 'object', properties: { range: { type: 'string' } }, required: ['range'] },
        Handler: async (params: Record<string, unknown>) => this.toolFilterByTimeRange(params),
      },
      {
        Name: 'FilterActivityByIntegration',
        Description: 'Filter the run-activity list to a single integration. Accepts the integration ID or name (exact or partial), or "all" to clear.',
        ParameterSchema: { type: 'object', properties: { integration: { type: 'string' } }, required: ['integration'] },
        Handler: async (params: Record<string, unknown>) => this.toolFilterByIntegration(params),
      },
      {
        Name: 'SearchActivity',
        Description: 'Search the run-activity list by integration or company name.',
        ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        Handler: async (params: Record<string, unknown>) => this.toolSearch(params),
      },
      {
        Name: 'ClearActivityFilters',
        Description: 'Reset the run-activity filters (status → All, time range → 7d, integration → all, search cleared).',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.ResetIntegrationFilter();
          this.OnSearchValueChange('');
          return { Success: true };
        },
      },
      {
        Name: 'SelectActivityRun',
        Description: 'Open the detail panel for a run. Accepts the run ID or a run label (integration/company/status, exact or partial).',
        ParameterSchema: { type: 'object', properties: { run: { type: 'string' } }, required: ['run'] },
        Handler: async (params: Record<string, unknown>) => this.toolSelectRun(params),
      },
      {
        Name: 'OpenActivityRunRecord',
        Description: 'Open a company-integration-run record in a tab for viewing. Accepts the run ID or a run label (exact or partial).',
        ParameterSchema: { type: 'object', properties: { run: { type: 'string' } }, required: ['run'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenRunRecord(params),
      },
      {
        Name: 'RefreshIntegrationData',
        Description: 'Reload the integration run-activity history.',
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
    if (surface === 'ConnectorAnalytics') {
      if (!this.HasTelemetryAccess) {
        return { Success: false, ErrorMessage: 'You do not have access to Connector Telemetry.' };
      }
      this.SetViewMode('telemetry');
      return { Success: true };
    }
    if (surface === 'Activity') {
      this.SetViewMode('runs');
      return { Success: true };
    }
    const tabId = await this.navigationService.OpenNavItemByName(NavLabelForSurface(surface));
    if (!tabId) {
      return { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
    }
    return { Success: true };
  }

  private toolFilterByStatus(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateEnumParam<StatusFilterType>(params['status'], this.StatusOptions, 'status');
    if (!check.ok) {
      return check.result;
    }
    this.SetStatusFilter(check.value);
    return { Success: true };
  }

  private toolFilterByTimeRange(params: Record<string, unknown>): AgentToolResult {
    const allowed = this.DateOptions.map(d => d.Value);
    const check = ValidateEnumParam<DateFilterType>(params['range'], allowed, 'range');
    if (!check.ok) {
      return check.result;
    }
    this.SetDateFilter(check.value);
    return { Success: true };
  }

  private toolFilterByIntegration(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['integration'], 'integration');
    if (!check.ok) {
      return check.result;
    }
    if (check.value.trim().toLowerCase() === 'all') {
      this.SetIntegrationFilter(null);
      return { Success: true };
    }
    const candidates: NamedIntegrationRecord[] = this.Integrations.map(i => ({ ID: i.ID, Name: i.Name }));
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'integration') };
    }
    this.SetIntegrationFilter(match.ID);
    return { Success: true };
  }

  private toolSearch(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['query'], 'query');
    if (!check.ok) {
      return check.result;
    }
    this.OnSearchValueChange(check.value);
    return { Success: true };
  }

  private async toolSelectRun(params: Record<string, unknown>): Promise<AgentToolResult> {
    const match = this.resolveRunFromParam(params['run']);
    if (!match.ok) {
      return match.result;
    }
    // SelectRun toggles; only open when not already the selected run.
    if (!UUIDsEqual(this.SelectedRunID, match.value.ID)) {
      await this.SelectRun(match.value.ID);
    }
    this.emitAgentContext();
    return { Success: true };
  }

  private toolOpenRunRecord(params: Record<string, unknown>): AgentToolResult {
    const match = this.resolveRunFromParam(params['run']);
    if (!match.ok) {
      return match.result;
    }
    this.navigationService.OpenEntityRecord('MJ: Company Integration Runs', CompositeKey.FromID(match.value.ID));
    return { Success: true };
  }

  /** Resolve an agent-supplied run reference (id or label) against the loaded runs. */
  private resolveRunFromParam(
    raw: unknown,
  ): { ok: true; value: IntegrationRunRow } | { ok: false; result: AgentToolResult } {
    const check = ValidateStringParam(raw, 'run');
    if (!check.ok) {
      return { ok: false, result: check.result };
    }
    const candidates: NamedIntegrationRecord[] = this.AllRuns.map(r => ({ ID: r.ID, Name: this.runLabel(r) }));
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { ok: false, result: { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'run') } };
    }
    const run = this.AllRuns.find(r => UUIDsEqual(r.ID, match.ID));
    if (!run) {
      return { ok: false, result: { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'run') } };
    }
    return { ok: true, value: run };
  }

  /** Human-readable label for a run row, used for agent name-resolution + context. */
  private runLabel(run: IntegrationRunRow): string {
    const who = run.Integration ?? 'Integration';
    const company = run.Company ? ` (${run.Company})` : '';
    return `${who}${company} · ${run.Status}`;
  }

  private buildRunSummary(run: IntegrationRunRow): ActivityRunSummary {
    return {
      ID: run.ID,
      Name: this.runLabel(run),
      Status: run.Status,
      TotalRecords: run.TotalRecords,
      When: this.dataService.ComputeRelativeTime(run.StartedAt),
    };
  }

  /** Resolve the active integration-filter ID to its display name, or null. */
  private resolveIntegrationFilterName(): string | null {
    if (!this.IntegrationFilter) {
      return null;
    }
    return this.Integrations.find(i => UUIDsEqual(i.ID, this.IntegrationFilter))?.Name ?? null;
  }

  private filterByStatus(runs: IntegrationRunRow[]): IntegrationRunRow[] {
    if (this.StatusFilter === 'All') return runs;
    return runs.filter(r => r.Status === this.StatusFilter);
  }

  private filterByIntegration(runs: IntegrationRunRow[]): IntegrationRunRow[] {
    if (!this.IntegrationFilter) return runs;
    return runs.filter(r => UUIDsEqual(r.CompanyIntegrationID, this.IntegrationFilter));
  }

  private filterByDate(runs: IntegrationRunRow[]): IntegrationRunRow[] {
    const cutoff = this.getDateCutoff(this.DateFilter);
    if (!cutoff) return runs;
    return runs.filter(r => r.StartedAt && new Date(r.StartedAt) >= cutoff);
  }

  private filterBySearch(runs: IntegrationRunRow[]): IntegrationRunRow[] {
    if (!this.SearchQuery.trim()) return runs;
    const query = this.SearchQuery.toLowerCase().trim();
    return runs.filter(r =>
      r.Integration?.toLowerCase().includes(query) ||
      r.Company?.toLowerCase().includes(query)
    );
  }

  private getDateCutoff(range: DateFilterType): Date | null {
    if (range === 'all') return null;
    const now = new Date();
    if (range === 'today') {
      const today = new Date(now);
      today.setHours(0, 0, 0, 0);
      return today;
    }
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - days);
    return cutoff;
  }

  SetStatusFilter(status: StatusFilterType): void {
    this.StatusFilter = status;
    this.ApplyFilters();
  }

  SetDateFilter(range: DateFilterType): void {
    this.DateFilter = range;
    this.ApplyFilters();
  }

  SetIntegrationFilter(id: string | null): void {
    this.IntegrationFilter = id;
    this.ApplyFilters();
  }

  OnSearchChange(): void {
    this.ApplyFilters();
  }

  /** Bridge for <mj-page-search> which emits a plain string. */
  OnSearchValueChange(value: string): void {
    this.SearchQuery = value;
    this.ApplyFilters();
  }

  // ---- Integration filter popover wiring ---------------------------------

  get ActivityFilterFields(): FilterFieldConfig[] {
    return [
      {
        key: 'dateRange',
        type: 'chips',
        label: 'Date range',
        chipOptions: this.DateOptions.map(d => ({ text: d.Label, value: d.Value })),
      },
      {
        key: 'status',
        type: 'chips',
        label: 'Status',
        chipOptions: this.StatusOptions.map(s => ({ text: s, value: s })),
      },
      {
        key: 'integration',
        type: 'dropdown',
        label: 'Integration',
        icon: 'fa-solid fa-plug',
        placeholder: 'All Integrations',
        filterable: this.Integrations.length > 10,
        options: [
          { text: 'All Integrations', value: '' },
          ...this.Integrations.map(i => ({ text: i.Name, value: i.ID })),
        ],
      },
    ];
  }

  get ActivityFilterValues(): Record<string, unknown> {
    return {
      dateRange: this.DateFilter,
      status: this.StatusFilter,
      integration: this.IntegrationFilter ?? ''
    };
  }

  get ActiveFilterCount(): number {
    let count = 0;
    if (this.DateFilter !== '7d') count++;
    if (this.StatusFilter !== 'All') count++;
    if (this.IntegrationFilter) count++;
    return count;
  }

  OnFilterValuesChange(values: Record<string, unknown>): void {
    const next = (values ?? {}) as { dateRange?: string; status?: string; integration?: string };
    if (next.dateRange && next.dateRange !== this.DateFilter) {
      this.SetDateFilter(next.dateRange as DateFilterType);
    }
    if (next.status && next.status !== this.StatusFilter) {
      this.SetStatusFilter(next.status as StatusFilterType);
    }
    const integ = next.integration ?? '';
    if ((integ || null) !== this.IntegrationFilter) {
      this.SetIntegrationFilter(integ || null);
    }
  }

  ResetIntegrationFilter(): void {
    if (this.DateFilter !== '7d') this.SetDateFilter('7d');
    if (this.StatusFilter !== 'All') this.SetStatusFilter('All');
    if (this.IntegrationFilter) this.SetIntegrationFilter(null);
  }

  async Refresh(): Promise<void> {
    await this.LoadData();
  }

  // ── Run Selection & Expansion ─────────────────────────────

  ToggleInspector(): void {
    if (this.IsSharePreviewOpen) {
      this.CloseSharePreview();
      this.InspectorOpen = false;
      this.savePreferences();
      this.cdr.markForCheck();
      return;
    }
    this.InspectorOpen = !this.InspectorOpen;
    if (this.InspectorOpen && !this.SelectedRunID) {
      const firstId = this.ViewMode === 'telemetry'
        ? (this.FilteredAnalyticsRows[0]?.RunID ?? this.FilteredRuns[0]?.ID ?? null)
        : (this.FilteredRuns[0]?.ID ?? null);
      if (firstId) {
        void this.SelectRun(firstId, true);
      }
    }
    this.savePreferences();
    this.cdr.markForCheck();
  }

  CloseInspector(): void {
    this.CloseSharePreview();
    this.InspectorOpen = false;
    this.savePreferences();
    this.cdr.markForCheck();
  }

  async SelectRun(runID: string, forceOpen = false): Promise<void> {
    this.CloseSharePreview();
    if (!forceOpen && UUIDsEqual(this.SelectedRunID, runID) && this.InspectorOpen) {
      return;
    }
    this.SelectedRunID = runID;
    this.InspectorOpen = true;
    this.pendingRunParam = runID;
    this.CopiedError = false;
    this.syncQueryParams();
    this.IsLoadingDetail = true;
    this.IsLoadingAPILogs = true;
    this.SelectedRunAPILogs = [];
    this.SelectedRunEvents = [];
    this.EventsError = null;
    this.cdr.detectChanges();
    this.emitAgentContext();

    const run = this.findRunByID(runID);
    try {
      const [details, apiLogs] = await Promise.all([
        this.LoadRunDetails(runID),
        this.dataService.LoadRunAPILogs(runID, this.RunViewToUse).catch(() => [] as RunAPILogRow[]),
      ]);
      this.SelectedRunDetails = details;
      this.SelectedRunAPILogs = apiLogs;
      if (run) {
        await this.LoadWatermarks(run.CompanyIntegrationID);
      }
      if (this.ActiveDetailTab === 'events') {
        await this.LoadRunEvents(runID);
      }
    } finally {
      this.IsLoadingDetail = false;
      this.IsLoadingAPILogs = false;
      this.cdr.detectChanges();
    }
  }

  async LoadRunEvents(runID?: string): Promise<void> {
    const id = runID ?? this.SelectedRunID;
    if (!id) return;
    this.IsLoadingEvents = true;
    this.EventsError = null;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.TailRunEvents(id, 0);
      if (res.Success) {
        this.SelectedRunEvents = res.Events ?? [];
      } else {
        this.EventsError = res.Message || 'No event stream available for this run.';
      }
    } catch (err) {
      this.EventsError = ExtractErrorMessage(err, 'Failed to tail run events.');
    } finally {
      this.IsLoadingEvents = false;
      this.cdr.markForCheck();
    }
  }

  async CopyRunError(text: string | null | undefined): Promise<void> {
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      this.CopiedError = true;
      this.cdr.markForCheck();
      setTimeout(() => {
        this.CopiedError = false;
        this.cdr.markForCheck();
      }, 2000);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  ShortRunID(id: string): string {
    return id ? id.slice(0, 8) : '';
  }

  FormatEventLine(ev: IntegrationRunEventItem): string {
    const ts = ev.Ts ? new Date(ev.Ts).toISOString().slice(11, 19) : '--:--:--';
    const lvl = (ev.Level || 'INFO').toUpperCase();
    const stage = ev.Stage ? `[${ev.Stage}] ` : '';
    return `${ts} ${lvl.padEnd(5)} ${stage}${ev.EventType}${ev.Message ? ' — ' + ev.Message : ''}`;
  }

  async ToggleExpand(runID: string): Promise<void> {
    if (UUIDsEqual(this.ExpandedRunID, runID)) {
      this.ExpandedRunID = null;
      this.expandedDetails = [];
      return;
    }
    this.ExpandedRunID = runID;
    this.isLoadingExpanded = true;
    this.cdr.detectChanges();
    try {
      this.expandedDetails = await this.LoadRunDetails(runID);
    } finally {
      this.isLoadingExpanded = false;
      this.cdr.detectChanges();
    }
  }

  IsExpanded(runID: string): boolean {
    return UUIDsEqual(this.ExpandedRunID, runID);
  }

  IsSelectedRun(runID: string): boolean {
    return UUIDsEqual(this.SelectedRunID, runID);
  }

  GetExpandedDetails(): RunDetailRow[] {
    return this.expandedDetails;
  }

  IsLoadingExpandedDetails(): boolean {
    return this.isLoadingExpanded;
  }

  GetSelectedRun(): IntegrationRunRow | null {
    return this.findRunByID(this.SelectedRunID);
  }

  SetDetailTab(tab: ActivityDetailTab): void {
    if (tab === 'telemetry' && !this.HasTelemetryAccess) return;
    this.ActiveDetailTab = tab;
    if (tab === 'events' && this.SelectedRunID && this.SelectedRunEvents.length === 0 && !this.IsLoadingEvents) {
      void this.LoadRunEvents(this.SelectedRunID);
    }
    this.savePreferences();
    this.syncQueryParams();
  }

  private loadPreferences(): void {
    const prefs = ReadUserJsonSetting<{
      StatusFilter?: StatusFilterType;
      IntegrationFilter?: string | null;
      DateFilter?: DateFilterType;
      ViewMode?: ActivityViewMode;
      DetailPanelWidth?: number;
      InspectorOpen?: boolean;
      ActiveDetailTab?: ActivityDetailTab;
    }>(
      ActivityComponent.PREFS_SETTING,
      {},
      (obj) => {
        const out: {
          StatusFilter?: StatusFilterType;
          IntegrationFilter?: string | null;
          DateFilter?: DateFilterType;
          ViewMode?: ActivityViewMode;
          DetailPanelWidth?: number;
          InspectorOpen?: boolean;
          ActiveDetailTab?: ActivityDetailTab;
        } = {};
        if (typeof obj['StatusFilter'] === 'string' && this.StatusOptions.includes(obj['StatusFilter'] as StatusFilterType)) {
          out.StatusFilter = obj['StatusFilter'] as StatusFilterType;
        }
        if (typeof obj['IntegrationFilter'] === 'string' || obj['IntegrationFilter'] === null) {
          out.IntegrationFilter = (obj['IntegrationFilter'] as string | null) ?? null;
        }
        if (obj['DateFilter'] === 'today' || obj['DateFilter'] === '7d' || obj['DateFilter'] === '30d' || obj['DateFilter'] === '90d' || obj['DateFilter'] === 'all') {
          out.DateFilter = obj['DateFilter'];
        }
        if (obj['ViewMode'] === 'runs' || obj['ViewMode'] === 'telemetry') {
          out.ViewMode = obj['ViewMode'];
        }
        if (typeof obj['DetailPanelWidth'] === 'number' && Number.isFinite(obj['DetailPanelWidth'])) {
          out.DetailPanelWidth = Math.min(680, Math.max(280, Math.round(obj['DetailPanelWidth'])));
        }
        if (typeof obj['InspectorOpen'] === 'boolean') {
          out.InspectorOpen = obj['InspectorOpen'];
        }
        if (obj['ActiveDetailTab'] === 'entities' || obj['ActiveDetailTab'] === 'telemetry' || obj['ActiveDetailTab'] === 'api' || obj['ActiveDetailTab'] === 'events' || obj['ActiveDetailTab'] === 'watermarks') {
          out.ActiveDetailTab = obj['ActiveDetailTab'];
        }
        return out;
      },
    );
    if (prefs.StatusFilter) this.StatusFilter = prefs.StatusFilter;
    if (prefs.IntegrationFilter !== undefined) this.IntegrationFilter = prefs.IntegrationFilter;
    if (prefs.DateFilter) this.DateFilter = prefs.DateFilter;
    if (prefs.ViewMode) this.ViewMode = prefs.ViewMode;
    if (prefs.DetailPanelWidth) this.DetailPanelWidth = prefs.DetailPanelWidth;
    if (prefs.InspectorOpen !== undefined) this.InspectorOpen = prefs.InspectorOpen;
    if (prefs.ActiveDetailTab) this.ActiveDetailTab = prefs.ActiveDetailTab;
  }

  private savePreferences(): void {
    WriteUserJsonSettingDebounced(ActivityComponent.PREFS_SETTING, {
      StatusFilter: this.StatusFilter,
      IntegrationFilter: this.IntegrationFilter,
      DateFilter: this.DateFilter,
      ViewMode: this.ViewMode,
      DetailPanelWidth: this.DetailPanelWidth,
      InspectorOpen: this.InspectorOpen,
      ActiveDetailTab: this.ActiveDetailTab,
    });
  }

  private applyQueryParams(params: Record<string, string>): void {
    if ('status' in params && this.StatusOptions.includes(params['status'] as StatusFilterType)) {
      this.StatusFilter = params['status'] as StatusFilterType;
    }
    if ('integration' in params) {
      this.IntegrationFilter = params['integration'] || null;
    }
    if (params['dateRange'] === 'today' || params['dateRange'] === '7d' || params['dateRange'] === '30d' || params['dateRange'] === '90d' || params['dateRange'] === 'all') {
      this.DateFilter = params['dateRange'];
    }
    if (params['view'] === 'runs' || params['view'] === 'telemetry') {
      this.ViewMode = params['view'] === 'telemetry' && !this.HasTelemetryAccess ? 'runs' : params['view'];
      if (this.ViewMode === 'telemetry' && !params['detailTab']) {
        this.ActiveDetailTab = 'telemetry';
      }
    }
    if ('q' in params) {
      this.SearchQuery = params['q'] ?? '';
    }
    if ('run' in params) {
      this.pendingRunParam = params['run'] || null;
    }
    if (params['detailTab'] === 'entities' || params['detailTab'] === 'telemetry' || params['detailTab'] === 'api' || params['detailTab'] === 'events' || params['detailTab'] === 'watermarks') {
      this.ActiveDetailTab = params['detailTab'];
    }
  }

  private syncQueryParams(): void {
    this.UpdateQueryParams({
      view: this.ViewMode === 'runs' ? null : this.ViewMode,
      status: this.StatusFilter === 'All' ? null : this.StatusFilter,
      integration: this.IntegrationFilter,
      dateRange: this.DateFilter === '7d' ? null : this.DateFilter,
      q: this.SearchQuery.trim() ? this.SearchQuery : null,
      run: this.SelectedRunID,
      detailTab: this.ActiveDetailTab === 'entities' ? null : this.ActiveDetailTab,
    });
  }

  private findRunByID(runID: string | null): IntegrationRunRow | null {
    if (!runID) return null;
    return this.runLookupByID.get(runID.toLowerCase()) ?? this.AllRuns.find(r => UUIDsEqual(r.ID, runID)) ?? null;
  }

  // ── Formatting Helpers ────────────────────────────────────

  FormatDuration(startedAt: Date | string | null, endedAt: Date | string | null): string {
    if (!startedAt || !endedAt) return '--';
    const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
    return this.dataService.FormatDuration(ms);
  }

  GetRelativeTime(dateStr: Date | string | null): string {
    return this.dataService.ComputeRelativeTime(dateStr);
  }

  FormatAbsoluteDate(dateStr: Date | string | null): string {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }

  FormatWatermark(value: string | null): string {
    if (!value) return 'Not set';
    if (value.length > 40) return value.substring(0, 37) + '...';
    return value;
  }

  FormatDate(dateStr: Date | string | null): string {
    if (!dateStr) return '--';
    return new Date(dateStr).toLocaleString(undefined, {
      month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  GetStatusIcon(status: string): string {
    if (status === 'Success') return 'fa-solid fa-circle-check';
    if (status === 'Failed') return 'fa-solid fa-circle-xmark';
    if (status === 'In Progress') return 'fa-solid fa-spinner fa-spin';
    if (status === 'Queued') return 'fa-solid fa-hourglass-half';
    if (status === 'Cancelled') return 'fa-solid fa-ban';
    return 'fa-solid fa-clock';
  }

  GetStatusColor(status: string): string {
    if (status === 'Success') return 'green';
    if (status === 'Failed') return 'red';
    if (status === 'In Progress' || status === 'Queued' || status === 'Pending') return 'amber';
    return 'gray';
  }

  GetStatusDotClass(status: string): string {
    return `status-dot dot-${this.GetStatusColor(status)}`;
  }

  StatusChipClass(status: string): string {
    return `chip chip-${this.GetStatusColor(status)}`;
  }

  GetErrorCount(run: IntegrationRunRow): number {
    return run.ErrorLog ? 1 : 0;
  }

  // ── Summary Computed Properties ───────────────────────────

  get TotalRuns(): number {
    return this.FilteredRuns.length;
  }

  get SuccessfulRuns(): number {
    return this.FilteredRuns.filter(r => r.Status === 'Success').length;
  }

  get FailedRuns(): number {
    return this.FilteredRuns.filter(r => r.Status === 'Failed').length;
  }

  get TotalRecordsProcessed(): number {
    return this.FilteredRuns.reduce((acc, r) => acc + r.TotalRecords, 0);
  }

  // ── Duration Bar (detail panel) ───────────────────────────

  GetDurationBarWidth(run: IntegrationRunRow): number {
    if (!run.StartedAt || !run.EndedAt) return 0;
    const ms = Math.max(0, new Date(run.EndedAt).getTime() - new Date(run.StartedAt).getTime());
    const maxMs = this.FilteredRuns.reduce((max, r) => {
      if (!r.StartedAt || !r.EndedAt) return max;
      return Math.max(max, new Date(r.EndedAt).getTime() - new Date(r.StartedAt).getTime());
    }, 1);
    return Math.min(100, Math.max(8, Math.round((ms / maxMs) * 100)));
  }

  async CancelRun(run: IntegrationRunRow, event?: Event): Promise<void> {
    event?.stopPropagation();
    const res = await this.dataService.CancelSync(run.CompanyIntegrationID);
    if (this.feedback?.NotifyResult(res, 'Cancel Requested', 'Cancel Sync Failed', `Sent cancellation request for ${run.Integration}.`)) {
      await this.LoadData();
    }
  }

  GetDurationBarLabel(run: IntegrationRunRow): string {
    return this.FormatDuration(run.StartedAt, run.EndedAt);
  }

  // ── Resource overrides ────────────────────────────────────

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Activity';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-clock-rotate-left';
  }
}

export function LoadActivityComponent(): void {
  // Tree-shaking prevention: importing this module causes
  // @RegisterClass decorators to fire, registering components.
}
