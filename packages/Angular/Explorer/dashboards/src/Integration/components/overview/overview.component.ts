import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CompositeKey, Metadata } from '@memberjunction/core';
import { DashboardEngine, MJDashboardEntity, ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import { DashboardEditorLoadError } from '../../../DashboardEditor/dashboard-editor.types';
import { AgentToolResult, ValidateStringParam } from '../../../shared/agent-tool-validation';
import {
  BuildIntegrationNotFoundError,
  BuildOverviewAgentContext,
  NamedIntegrationRecord,
  NavLabelForSurface,
  ResolveIntegrationRecord,
  ResolveIntegrationSurface
} from '../../integration-agent-context';
import {
  INTEGRATION_APPLICATION_ID,
  INTEGRATION_OVERVIEW_DASHBOARD_ID,
  INTEGRATION_OVERVIEW_DASHBOARD_NAME
} from '../../integration-constants';
import { IntegrationDataService } from '../../services/integration-data.service';
import { IntegrationFeedbackService } from '../../services/integration-feedback.service';
import {
  IntegrationOverviewDataService,
  IntegrationOverviewSnapshot,
  OverviewActiveRunItem,
  OverviewWindowDays
} from '../../services/integration-overview-data.service';

/**
 * Integrations -> Overview. Powered by MJ's Unified Dashboard Platform
 * (<mj-dashboard-editor> in card-grid mode) backed by the metadata "Integrations Overview"
 * dashboard and standalone compiled BaseDashboardPart widgets.
 */
@RegisterClass(BaseResourceComponent, 'IntegrationOverview')
@Component({
  standalone: false,
  selector: 'app-integration-overview',
  templateUrl: './overview.component.html',
  styleUrls: ['./overview.component.css']
})
export class OverviewComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
  private static readonly PREFS_SETTING = 'mj.integrations.overview.prefs.v1';

  public readonly WindowOptions: ReadonlyArray<OverviewWindowDays> = [7, 14, 30];
  public SelectedWindowDays: OverviewWindowDays = 7;

  public DashboardId: string | null = null;
  public DashboardNotSynced = false;
  public IsLoadingDashboard = true;
  public IsRefreshing = false;
  public LoadError: string | null = null;
  public Snapshot: IntegrationOverviewSnapshot | null = null;
  public CancellingIntegrationId: string | null = null;

  private readonly dataService = inject(IntegrationDataService);
  private readonly overviewService = inject(IntegrationOverviewDataService);
  private readonly feedback = inject(IntegrationFeedbackService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly subs = new Subscription();
  private isDestroyed = false;

  public get ActiveRuns(): OverviewActiveRunItem[] {
    return this.Snapshot?.ActiveRuns ?? [];
  }

  public get HealthTone(): 'green' | 'yellow' | 'red' {
    const snap = this.Snapshot;
    if (!snap) return 'green';
    const errCount = snap.Summaries.filter(s => s.StatusColor === 'red').length;
    if (errCount > 0) return 'red';
    if (snap.KPIs.RunningCount > 0 || snap.KPIs.QueuedCount > 0 || snap.DriftAlerts.length > 0) return 'yellow';
    return 'green';
  }

  public get HealthPillLabel(): string {
    const snap = this.Snapshot;
    if (!snap) return 'CHECKING STATUS';
    const errCount = snap.Summaries.filter(s => s.StatusColor === 'red').length;
    if (errCount > 0) {
      return `ATTENTION · ${errCount} Error${errCount === 1 ? '' : 's'}`;
    }
    if (snap.KPIs.RunningCount > 0) {
      return `SYNCING · ${snap.KPIs.RunningCount} Active`;
    }
    return `HEALTHY · ${snap.KPIs.ActiveConnections} Active`;
  }

  public get SuccessTone(): 'success' | 'warning' | 'error' {
    const rate = this.Snapshot?.KPIs.SuccessRatePct ?? 100;
    if (rate >= 95) return 'success';
    if (rate >= 80) return 'warning';
    return 'error';
  }

  public FormatCompactNumber(n: number | null | undefined): string {
    if (n == null) return '—';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
    return n.toLocaleString();
  }

  public FormatDuration(ms: number | null | undefined): string {
    if (ms == null) return '—';
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${min}m ${rem}s`;
  }

  public OpenNav(navItemName: string, queryParams?: Record<string, string>): void {
    void this.navigationService.OpenNavItemByName(navItemName, queryParams ? { queryParams } : undefined);
  }

  public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
    return 'Overview';
  }

  public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
    return 'fa-solid fa-gauge-high';
  }

  public async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.dataService.Provider = this.ProviderToUse;

    const prefs = ReadUserJsonSetting<{ WindowDays?: number }>(
      OverviewComponent.PREFS_SETTING,
      {},
      (raw) => {
        const d = raw['WindowDays'];
        return d === 7 || d === 14 || d === 30 ? { WindowDays: d } : {};
      }
    );
    if (prefs.WindowDays === 7 || prefs.WindowDays === 14 || prefs.WindowDays === 30) {
      this.SelectedWindowDays = prefs.WindowDays;
    }
    const qpDays = Number(this.GetQueryParams()['days']);
    if (qpDays === 7 || qpDays === 14 || qpDays === 30) {
      this.SelectedWindowDays = qpDays;
    }

    this.overviewService.SetWindowDays(this.SelectedWindowDays);

    this.subs.add(
      this.overviewService.Snapshot$.subscribe(snap => {
        this.Snapshot = snap;
        if (!this.isDestroyed) {
          this.emitAgentContext();
          this.cdr.markForCheck();
        }
      })
    );
    this.subs.add(
      this.overviewService.Error$.subscribe(err => {
        if (!this.isDestroyed) {
          this.LoadError = err;
          this.cdr.markForCheck();
        }
      })
    );

    await Promise.all([
      this.resolveDashboard(false),
      this.loadMetrics(false)
    ]);
    this.NotifyLoadComplete();
  }

  public ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  public ngOnDestroy(): void {
    this.isDestroyed = true;
    this.subs.unsubscribe();
    void FlushPendingUserJsonSetting(OverviewComponent.PREFS_SETTING);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const qpDays = Number(params['days']);
    if ((qpDays === 7 || qpDays === 14 || qpDays === 30) && qpDays !== this.SelectedWindowDays) {
      this.SelectedWindowDays = qpDays;
      this.overviewService.SetWindowDays(qpDays);
      WriteUserJsonSettingDebounced(OverviewComponent.PREFS_SETTING, { WindowDays: qpDays });
      void this.loadMetrics(true);
    }
  }

  public SetWindow(days: OverviewWindowDays): void {
    if (this.SelectedWindowDays === days) return;
    this.SelectedWindowDays = days;
    this.overviewService.SetWindowDays(days);
    WriteUserJsonSettingDebounced(OverviewComponent.PREFS_SETTING, { WindowDays: days });
    this.UpdateQueryParams({ days: String(days) });
    void this.loadMetrics(true);
  }

  public async Refresh(): Promise<void> {
    await Promise.all([this.resolveDashboard(true), this.loadMetrics(true)]);
  }

  public async CancelActiveRun(op: OverviewActiveRunItem): Promise<void> {
    if (this.CancellingIntegrationId) return;
    this.CancellingIntegrationId = op.CompanyIntegrationID;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.CancelSync(op.CompanyIntegrationID);
      if (this.feedback.NotifyResult(res, 'Cancel Requested', `Could Not Cancel ${op.ConnectionName}`, `Cancellation signal sent for ${op.ConnectionName}.`)) {
        await this.loadMetrics(true);
      }
    } finally {
      this.CancellingIntegrationId = null;
      this.cdr.markForCheck();
    }
  }

  public InspectActiveRun(runID: string): void {
    void this.navigationService.OpenNavItemByName('Activity', { queryParams: { run: runID } });
  }

  public OnDashboardLoaded(): void {
    this.IsLoadingDashboard = false;
    this.NotifyLoadComplete();
    this.cdr.markForCheck();
  }

  /** Navigate to the Flat File Import wizard surface via NavigationService. */
  public async OpenFlatFileImport(): Promise<void> {
    const navLabel = NavLabelForSurface('FlatFileImport');
    const tabId = await this.navigationService.OpenNavItemByName(navLabel);
    if (!tabId) {
      console.warn(`[OverviewComponent] Could not open "${navLabel}" surface.`);
    }
  }

  public OnDashboardLoadFailed(err: DashboardEditorLoadError | null): void {
    this.IsLoadingDashboard = false;
    this.LoadError = err?.Message || 'Failed to load Integrations Overview dashboard.';
    this.NotifyLoadComplete();
    this.cdr.markForCheck();
  }

  public OnDashboardNavRequested(event: DashboardNavRequestEvent): void {
    const req = event?.request;
    if (!req) return;
    if (req.type === 'OpenEntityRecord') {
      const md = this.ProviderToUse ?? Metadata.Provider;
      const entityInfo = md?.EntityByName(req.entityName);
      if (!entityInfo) return;
      this.navigationService.OpenEntityRecord(
        req.entityName,
        CompositeKey.FromURLSegment(entityInfo, req.recordId)
      );
    } else if (req.type === 'OpenDashboard') {
      this.navigationService.OpenDashboard(req.dashboardId, 'Dashboard');
    } else if (req.type === 'OpenQuery') {
      this.navigationService.OpenQuery(req.queryId, 'Query');
    } else if (req.type === 'OpenNavItem') {
      void this.navigationService.SwitchToApp(
        INTEGRATION_APPLICATION_ID,
        req.navItemName,
        req.queryParams
      );
    }
  }

  public OnOpenInDashboards(dashboard: MJDashboardEntity): void {
    if (dashboard?.ID) {
      this.navigationService.OpenDashboard(dashboard.ID, dashboard.Name || INTEGRATION_OVERVIEW_DASHBOARD_NAME);
    }
  }

  private async resolveDashboard(forceRefresh: boolean): Promise<void> {
    this.IsLoadingDashboard = true;
    this.DashboardNotSynced = false;
    this.cdr.markForCheck();
    try {
      await DashboardEngine.Instance.Config(forceRefresh, this.ProviderToUse?.CurrentUser, this.ProviderToUse);
      if (this.isDestroyed) return;

      const dashboards = DashboardEngine.Instance.Dashboards ?? [];
      const match =
        dashboards.find(d => UUIDsEqual(d.ID, INTEGRATION_OVERVIEW_DASHBOARD_ID)) ??
        dashboards.find(d => d.Name?.trim().toLowerCase() === INTEGRATION_OVERVIEW_DASHBOARD_NAME.toLowerCase() && d.Type === 'Config');

      if (!match) {
        this.DashboardId = null;
        this.DashboardNotSynced = true;
      } else {
        this.DashboardId = match.ID;
        this.DashboardNotSynced = false;
      }
    } catch (err) {
      if (!this.isDestroyed) {
        this.LoadError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (!this.isDestroyed) {
        this.IsLoadingDashboard = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadMetrics(forceRefresh: boolean): Promise<void> {
    this.IsRefreshing = true;
    this.cdr.markForCheck();
    try {
      await this.overviewService.LoadSnapshot(this.SelectedWindowDays, this.RunViewToUse, forceRefresh);
    } finally {
      if (!this.isDestroyed) {
        this.IsRefreshing = false;
        this.cdr.markForCheck();
      }
    }
  }

  private emitAgentContext(): void {
    const snap = this.Snapshot;
    const summaries = snap?.Summaries ?? [];
    const context = BuildOverviewAgentContext({
      KPIs: {
        TotalIntegrations: snap?.KPIs.TotalConnections ?? 0,
        ActiveSyncs: (snap?.KPIs.RunningCount ?? 0) + (snap?.KPIs.QueuedCount ?? 0),
        RecordsSyncedToday: snap?.KPIs.RecordsSyncedToday ?? 0,
        SyncErrorRate: snap ? Math.round((100 - snap.KPIs.SuccessRatePct) * 10) / 10 : 0,
        PipelineCount: snap?.KPIs.ActiveEntityMaps ?? 0,
        ScheduledSyncCount: snap?.Schedules.filter(s => s.Status === 'Active').length ?? 0,
      },
      IsLoading: this.IsRefreshing,
      SuccessRate: snap?.KPIs.SuccessRatePct ?? 100,
      HealthyCount: summaries.filter(s => s.StatusColor === 'green').length,
      WarningCount: summaries.filter(s => s.StatusColor === 'amber').length,
      ErrorCount: summaries.filter(s => s.StatusColor === 'red').length,
      InactiveCount: summaries.filter(s => s.StatusColor === 'gray').length,
      AverageSyncDurationMs: snap?.KPIs.AverageDurationMs ?? null,
      VisibleIntegrationNames: summaries.map(s => s.Integration.Name),
      ActivityFeedCount: snap?.RecentActivity.length ?? 0,
      RecentActivity: (snap?.RecentActivity ?? []).map(a => ({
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
        Description: 'Switch to a different Integration surface. Valid surfaces: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.',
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
        Description: 'Reload the Integration overview KPIs, connection health cards, schedules, and recent activity.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.Refresh();
          return { Success: true };
        },
      },
    ]);
  }

  private async toolSwitchSurface(params: Record<string, unknown>): Promise<AgentToolResult> {
    const surface = ResolveIntegrationSurface(params['surface']);
    if (!surface) {
      return { Success: false, ErrorMessage: 'Invalid surface. Expected one of: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.' };
    }
    const tabId = await this.navigationService.OpenNavItemByName(
      NavLabelForSurface(surface),
      surface === 'ConnectorAnalytics' ? { queryParams: { view: 'telemetry' } } : undefined
    );
    if (!tabId) {
      return { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
    }
    return { Success: true };
  }

  private toolOpenIntegrationRecord(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['integration'], 'integration');
    if (!check.ok) return check.result;
    const candidates: NamedIntegrationRecord[] = (this.Snapshot?.Summaries ?? []).map(s => ({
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
}

export function LoadIntegrationOverview(): void {
  void OverviewComponent;
}
