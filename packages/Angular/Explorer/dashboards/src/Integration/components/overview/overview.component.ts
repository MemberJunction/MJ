import { ChangeDetectorRef, Component, OnInit, OnDestroy, AfterViewInit, inject } from '@angular/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { RunView, IRunViewProvider } from '@memberjunction/core';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import {
  IntegrationDataService,
  ResolveIntegrationIcon,
  IntegrationSummary,
  IntegrationKPIs,
  IntegrationRunRow,
  ActivityFeedItem,
  DailyRecordCount,
  EntityMapRow
} from '../../services/integration-data.service';
import {
  BuildOverviewAgentContext,
  ResolveIntegrationSurface,
  NavLabelForSurface,
  ResolveIntegrationRecord,
  BuildIntegrationNotFoundError,
  NamedIntegrationRecord,
} from '../../integration-agent-context';
import { CompositeKey } from '@memberjunction/core';
import { AgentToolResult, ValidateStringParam } from '../../../shared/agent-tool-validation';

type StatusColorType = 'green' | 'amber' | 'red' | 'gray';

interface NotificationBanner {
  Type: 'success' | 'error';
  Message: string;
}

@RegisterClass(BaseResourceComponent, 'IntegrationOverview')
@Component({
  standalone: false,
  selector: 'app-integration-overview',
  templateUrl: './overview.component.html',
  styleUrls: ['./overview.component.css']
})
export class OverviewComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
  private static readonly PREFS_SETTING = 'mj.integrations.overview.prefs.v1';

  public SelectedWindowDays = 7;

  Summaries: IntegrationSummary[] = [];
  KPIs: IntegrationKPIs = {
    TotalIntegrations: 0,
    ActiveSyncs: 0,
    RecordsSyncedToday: 0,
    ErrorRate: 0,
    AverageSyncDurationMs: null
  };
  ActivityFeed: ActivityFeedItem[] = [];
  DailyCounts: DailyRecordCount[] = [];
  EntityMapCounts: Map<string, number> = new Map();

  IsLoading = false;
  RunningIntegrationID: string | null = null;
  Notification: NotificationBanner | null = null;

  private dataService = inject(IntegrationDataService);
  private cdr = inject(ChangeDetectorRef);
  private notificationTimer: ReturnType<typeof setTimeout> | null = null;

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    const prefs = ReadUserJsonSetting<{ WindowDays?: number }>(
      OverviewComponent.PREFS_SETTING,
      {},
      (raw) => {
        const d = raw['WindowDays'];
        return d === 7 || d === 14 || d === 30 ? { WindowDays: d } : {};
      },
    );
    if (prefs.WindowDays) {
      this.SelectedWindowDays = prefs.WindowDays;
    }
    const params = this.GetQueryParams();
    const qpDays = Number(params['days']);
    if (qpDays === 7 || qpDays === 14 || qpDays === 30) {
      this.SelectedWindowDays = qpDays;
    }
    this.dataService.Provider = this.ProviderToUse;
    await this.LoadData();
    this.NotifyLoadComplete();
  }

  ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(OverviewComponent.PREFS_SETTING);
    super.ngOnDestroy();
    this.clearNotificationTimer();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const qpDays = Number(params['days']);
    if ((qpDays === 7 || qpDays === 14 || qpDays === 30) && qpDays !== this.SelectedWindowDays) {
      this.SelectedWindowDays = qpDays;
      WriteUserJsonSettingDebounced(OverviewComponent.PREFS_SETTING, { WindowDays: qpDays });
      void this.LoadData();
    }
  }

  // ---------------------------------------------------------------------------
  // Data Loading
  // ---------------------------------------------------------------------------

  async LoadData(): Promise<void> {
    this.IsLoading = true;
    this.cdr.detectChanges();
    try {
      const provider = this.RunViewToUse;
      const [summaries, activityFeed, dailyCounts] = await Promise.all([
        this.dataService.LoadIntegrationSummaries(provider),
        this.dataService.LoadRecentRuns(10, provider),
        this.dataService.LoadDailyRecordCounts(this.SelectedWindowDays, provider)
      ]);
      this.Summaries = summaries;
      this.KPIs = this.dataService.ComputeKPIs(summaries);
      this.ActivityFeed = activityFeed;
      this.DailyCounts = dailyCounts;
      await this.loadEntityMapCounts(summaries, provider);
    } catch (err) {
      console.error('[IntegrationOverview] Failed to load data:', err);
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  async Refresh(): Promise<void> {
    await this.LoadData();
  }

  /** Navigate to the Flat File Import wizard surface via NavigationService. */
  async OpenFlatFileImport(): Promise<void> {
    await this.navigationService.OpenNavItemByName(NavLabelForSurface('FlatFileImport'));
  }

  // ---------------------------------------------------------------------------
  // AI Agent Context & Client Tools
  //
  // 🔒 SAFETY BOUNDARY: The Overview surface exposes ONLY navigational and
  // read-only refresh tools to the agent. It deliberately does NOT expose
  // RunSync() — that triggers a LIVE external sync against a third-party system
  // and must remain user-driven. Edit-mapping, update-schedule, and
  // change-credentials are likewise never exposed. The agent observes KPIs and
  // can navigate / refresh; the user performs every mutating action from the UI.
  // ---------------------------------------------------------------------------

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  private emitAgentContext(): void {
    const context = BuildOverviewAgentContext({
      KPIs: {
        TotalIntegrations: this.KPIs.TotalIntegrations,
        ActiveSyncs: this.KPIs.ActiveSyncs,
        RecordsSyncedToday: this.KPIs.RecordsSyncedToday,
        SyncErrorRate: this.KPIs.ErrorRate,
        PipelineCount: this.computePipelineCount(),
        ScheduledSyncCount: 0,
      },
      IsLoading: this.IsLoading,
      SuccessRate: this.SuccessRate,
      HealthyCount: this.countByStatusColor('green'),
      WarningCount: this.countByStatusColor('amber'),
      ErrorCount: this.countByStatusColor('red'),
      InactiveCount: this.countByStatusColor('gray'),
      AverageSyncDurationMs: this.KPIs.AverageSyncDurationMs,
      VisibleIntegrationNames: this.Summaries.map(s => s.Integration.Name),
      ActivityFeedCount: this.ActivityFeed.length,
      RecentActivity: this.ActivityFeed.map(a => ({
        Integration: a.IntegrationName,
        Status: a.Status,
        When: a.RelativeTime,
      })),
    });
    this.navigationService.SetAgentContext(this, context);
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
        Name: 'OpenIntegrationRecord',
        Description: 'Open a company-integration record in a tab for viewing. Accepts the integration ID or name (exact or partial).',
        ParameterSchema: { type: 'object', properties: { integration: { type: 'string' } }, required: ['integration'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenIntegrationRecord(params),
      },
      {
        Name: 'RefreshIntegrationData',
        Description: 'Reload the Integration overview KPIs, pipeline cards, and recent activity.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.LoadData();
          return { Success: true };
        },
      },
    ]);
  }

  /** Resolve a requested surface and route to it via NavigationService. */
  private async toolSwitchSurface(params: Record<string, unknown>): Promise<AgentToolResult> {
    const surface = ResolveIntegrationSurface(params['surface']);
    if (!surface) {
      return { Success: false, ErrorMessage: 'Invalid surface. Expected one of: Overview, Connections, Activity, Schedules, ConnectorAnalytics.' };
    }
    const tabId = await this.navigationService.OpenNavItemByName(NavLabelForSurface(surface));
    if (!tabId) {
      return { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
    }
    return { Success: true };
  }

  /** Open a company-integration record (read-only nav) by id or name. */
  private toolOpenIntegrationRecord(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['integration'], 'integration');
    if (!check.ok) {
      return check.result;
    }
    const candidates: NamedIntegrationRecord[] = this.Summaries.map(s => ({
      ID: s.Integration.ID,
      Name: s.Integration.Name,
    }));
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'integration') };
    }
    this.navigationService.OpenEntityRecord('MJ: Company Integrations', CompositeKey.FromID(match.ID));
    return { Success: true };
  }

  /** Count of integrations whose health-status color matches. */
  private countByStatusColor(color: StatusColorType): number {
    return this.Summaries.filter(s => s.StatusColor === color).length;
  }

  /** Count of entity-map "pipelines" (enabled maps) across all integrations. */
  private computePipelineCount(): number {
    let total = 0;
    for (const value of this.EntityMapCounts.values()) {
      total += value;
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // Sync Actions
  // ---------------------------------------------------------------------------

  async RunSync(integrationID: string): Promise<void> {
    if (this.RunningIntegrationID) return;
    this.RunningIntegrationID = integrationID;
    this.dismissNotification();
    this.cdr.detectChanges();

    try {
      const result = await this.dataService.RunSync(integrationID);
      if (result.Success) {
        this.showNotification('success', result.Message || 'Sync started successfully');
        await this.LoadData();
      } else {
        this.showNotification('error', result.Message || 'Sync failed');
      }
    } catch (err) {
      const error = err as Error;
      this.showNotification('error', `Unexpected error: ${error.message}`);
      console.error('[IntegrationOverview] RunSync error:', err);
    } finally {
      this.RunningIntegrationID = null;
      this.cdr.detectChanges();
    }
  }

  IsRunning(integrationID: string): boolean {
    return UUIDsEqual(this.RunningIntegrationID, integrationID);
  }

  // ---------------------------------------------------------------------------
  // KPI Helpers
  // ---------------------------------------------------------------------------

  get SuccessRate(): number {
    if (this.KPIs.ErrorRate == null) return 100;
    return Math.round((100 - this.KPIs.ErrorRate) * 10) / 10;
  }

  get SuccessRateGradient(): string {
    const pct = this.SuccessRate;
    const angle = (pct / 100) * 360;
    return `conic-gradient(#10b981 ${angle}deg, #e5e7eb ${angle}deg)`;
  }

  get ActiveCount(): number {
    return this.KPIs.ActiveSyncs;
  }

  FormatDuration(ms: number | null): string {
    return this.dataService.FormatDuration(ms);
  }

  FormatNumber(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
    return value.toLocaleString();
  }

  // ---------------------------------------------------------------------------
  // Pipeline Card Helpers
  // ---------------------------------------------------------------------------

  GetIntegrationIcon(summary: IntegrationSummary): string {
    if (summary.SourceType?.IconClass) {
      return summary.SourceType.IconClass;
    }
    return ResolveIntegrationIcon(
      summary.Integration.Integration ?? summary.Integration.Name,
      summary.Icon
    );
  }

  GetStatusDotClass(color: StatusColorType): string {
    return `status-dot status-dot-${color}`;
  }

  GetStatusLabel(color: StatusColorType): string {
    if (color === 'green') return 'Healthy';
    if (color === 'amber') return 'Warning';
    if (color === 'red') return 'Error';
    return 'Inactive';
  }

  GetEntityMapCount(integrationID: string): number {
    for (const [key, value] of this.EntityMapCounts) {
      if (UUIDsEqual(key, integrationID)) return value;
    }
    return 0;
  }

  GetSparklineDotClass(run: { Status: string }): string {
    if (run.Status === 'Success') return 'spark-dot spark-green';
    if (run.Status === 'Failed') return 'spark-dot spark-red';
    // 'Queued' joins the work-outstanding states; 'Cancelled' falls through to neutral gray below.
    if (run.Status === 'In Progress' || run.Status === 'Pending' || run.Status === 'Queued') return 'spark-dot spark-amber';
    return 'spark-dot spark-gray';
  }

  GetSparklineTooltip(run: IntegrationRunRow): string {
    const when = run.StartedAt ? new Date(run.StartedAt).toLocaleString() : 'N/A';
    return `${run.Status} - ${when}`;
  }

  GetCardBorderClass(color: StatusColorType): string {
    return color === 'red' ? 'pipeline-card pipeline-card-error' : 'pipeline-card';
  }

  // ---------------------------------------------------------------------------
  // Bar Chart Helpers
  // ---------------------------------------------------------------------------

  get MaxDailyRecords(): number {
    if (this.DailyCounts.length === 0) return 1;
    const maxVal = Math.max(...this.DailyCounts.map(d => d.Records));
    return maxVal > 0 ? maxVal : 1;
  }

  BarHeight(records: number): number {
    return Math.max((records / this.MaxDailyRecords) * 100, 2);
  }

  // ---------------------------------------------------------------------------
  // Activity Feed Helpers
  // ---------------------------------------------------------------------------

  ActivityStatusIcon(status: string): string {
    if (status === 'Success') return 'fa-solid fa-circle-check';
    if (status === 'Failed') return 'fa-solid fa-circle-xmark';
    if (status === 'In Progress') return 'fa-solid fa-spinner fa-spin';
    return 'fa-solid fa-clock';
  }

  // ---------------------------------------------------------------------------
  // Notification Management
  // ---------------------------------------------------------------------------

  DismissNotification(): void {
    this.dismissNotification();
    this.cdr.detectChanges();
  }

  // ---------------------------------------------------------------------------
  // Resource Overrides
  // ---------------------------------------------------------------------------

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Overview';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-gauge-high';
  }

  // ---------------------------------------------------------------------------
  // Private Helpers
  // ---------------------------------------------------------------------------

  private async loadEntityMapCounts(
    summaries: IntegrationSummary[],
    provider: IRunViewProvider | null
  ): Promise<void> {
    if (summaries.length === 0) return;
    const allMaps = await this.loadAllEntityMaps(provider);
    this.EntityMapCounts = this.countMapsByIntegration(allMaps);
  }

  private async loadAllEntityMaps(
    provider: IRunViewProvider | null
  ): Promise<EntityMapRow[]> {
    const rv = new RunView(provider ?? null);
    const result = await rv.RunView<EntityMapRow>({
      EntityName: 'MJ: Company Integration Entity Maps',
      ExtraFilter: '',
      OrderBy: 'CompanyIntegrationID',
      Fields: ['ID', 'CompanyIntegrationID'],
      ResultType: 'simple'
    });
    return result.Results;
  }

  private countMapsByIntegration(maps: EntityMapRow[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const map of maps) {
      const current = counts.get(map.CompanyIntegrationID) ?? 0;
      counts.set(map.CompanyIntegrationID, current + 1);
    }
    return counts;
  }


  private showNotification(type: 'success' | 'error', message: string): void {
    this.clearNotificationTimer();
    this.Notification = { Type: type, Message: message };
    this.notificationTimer = setTimeout(() => {
      this.Notification = null;
      this.cdr.detectChanges();
    }, 5000);
  }

  private dismissNotification(): void {
    this.clearNotificationTimer();
    this.Notification = null;
  }

  private clearNotificationTimer(): void {
    if (this.notificationTimer) {
      clearTimeout(this.notificationTimer);
      this.notificationTimer = null;
    }
  }
}

export function LoadOverviewComponent(): void {
  // Tree-shaking prevention: importing this module causes
  // @RegisterClass decorators to fire, registering components.
}
