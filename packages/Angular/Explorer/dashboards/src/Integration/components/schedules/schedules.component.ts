import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { IndexByUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { AgentToolResult, ValidateStringParam } from '../../../shared/agent-tool-validation';
import {
  BuildIntegrationNotFoundError,
  BuildSchedulesAgentContext,
  NamedIntegrationRecord,
  NavLabelForSurface,
  ResolveIntegrationRecord,
  ResolveIntegrationSurface,
  ScheduleSummary
} from '../../integration-agent-context';
import { IntegrationDataService } from '../../services/integration-data.service';
import { DetectIntegrationErrorCode, ExtractErrorMessage, IntegrationFeedbackService } from '../../services/integration-feedback.service';
import {
  ScheduleDrawerConnectionOption,
  ScheduleDrawerExistingJob
} from '../shared/integration-schedule-drawer.component';
import {
  ComputeScheduleTimelineLayout,
  ScheduleTimelineLayoutResult
} from '../shared/schedule-timeline-layout';

interface FleetScheduleRow {
  ID: string;
  CompanyIntegrationID: string;
  ConnectionName: string;
  InstanceCode: string | null;
  Company: string;
  Name: string;
  JobKind: 'sync' | 'discovery';
  Status: string;
  CronExpression: string;
  Timezone: string;
  NextRunAt: string | null;
  LastRunAt: string | null;
  NextRunHour24: number | null;
}

interface RawScheduledJobRecord {
  ID: string;
  Name: string;
  Status: string;
  CronExpression: string | null;
  Timezone: string | null;
  NextRunAt: string | null;
  LastRunAt: string | null;
  Configuration: string | null;
  JobType: string | null;
}

/**
 * High-density fleet view of all integration Sync and Discovery schedules backed
 * directly by MJ: Scheduled Jobs, sharing the Schedule slide-in drawer with
 * Integration Detail.
 */
@RegisterClass(BaseResourceComponent, 'IntegrationSchedules')
@Component({
  standalone: false,
  selector: 'app-integration-schedules',
  templateUrl: './schedules.component.html',
  styleUrls: ['./schedules.component.css']
})
export class SchedulesComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
  private static readonly PREFS_SETTING = 'mj.integrations.schedules.prefs.v1';

  public FilterIntegrationId: string | null = null;
  public SearchTerm = '';
  public KindFilter: 'all' | 'sync' | 'discovery' = 'all';

  public Connections: ScheduleDrawerConnectionOption[] = [];
  public Rows: FleetScheduleRow[] = [];
  public IsLoading = true;
  public LoadError: string | null = null;
  public RunningConnectionId: string | null = null;
  public TogglingJobId: string | null = null;

  public DrawerOpen = false;
  public EditingJob: ScheduleDrawerExistingJob | null = null;

  private readonly dataService = inject(IntegrationDataService);
  private readonly feedback = inject(IntegrationFeedbackService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  public get NowPercent(): number {
    const now = new Date();
    return Math.round(((now.getHours() * 60 + now.getMinutes()) / 1440) * 1000) / 10;
  }

  public get FilteredRows(): FleetScheduleRow[] {
    const term = this.SearchTerm.trim().toLowerCase();
    return this.Rows.filter(row => {
      if (this.FilterIntegrationId && !UUIDsEqual(row.CompanyIntegrationID, this.FilterIntegrationId)) {
        return false;
      }
      if (this.KindFilter !== 'all' && row.JobKind !== this.KindFilter) {
        return false;
      }
      if (!term) return true;
      return (
        row.ConnectionName.toLowerCase().includes(term) ||
        row.Name.toLowerCase().includes(term) ||
        (row.InstanceCode ?? '').toLowerCase().includes(term) ||
        row.CronExpression.toLowerCase().includes(term)
      );
    });
  }

  public get ActiveTimelineRows(): FleetScheduleRow[] {
    return this.FilteredRows.filter(r => r.Status === 'Active' && r.NextRunHour24 != null);
  }

  public get TimelineLayout(): ScheduleTimelineLayoutResult<FleetScheduleRow> {
    return ComputeScheduleTimelineLayout(
      this.ActiveTimelineRows,
      r => r.NextRunHour24,
      r => r.ConnectionName,
      { EstimatedTrackWidthPx: 1100, LaneHeightPx: 30, VerticalPaddingPx: 10, MinTrackHeightPx: 56 }
    );
  }

  public get ActiveCount(): number {
    return this.Rows.filter(r => r.Status === 'Active').length;
  }

  public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
    return 'Schedules';
  }

  public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
    return 'fa-solid fa-calendar-check';
  }

  public async ngOnInit(): Promise<void> {
    super.ngOnInit();
    const prefs = ReadUserJsonSetting<{ FilterIntegrationId?: string | null }>(
      SchedulesComponent.PREFS_SETTING,
      {},
      (raw) => {
        const v = raw['FilterIntegrationId'];
        return typeof v === 'string' && v.length > 0 ? { FilterIntegrationId: v } : {};
      }
    );
    const params = this.GetQueryParams();
    this.FilterIntegrationId = params['integration'] || prefs.FilterIntegrationId || null;
    this.dataService.Provider = this.ProviderToUse;
    await this.LoadData();
    this.NotifyLoadComplete();
    this.refreshTimer = setInterval(() => this.cdr.markForCheck(), 60_000);
  }

  public ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  public ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(SchedulesComponent.PREFS_SETTING);
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const nextIntegration = params['integration'] || null;
    if (nextIntegration !== this.FilterIntegrationId) {
      this.FilterIntegrationId = nextIntegration;
      WriteUserJsonSettingDebounced(SchedulesComponent.PREFS_SETTING, { FilterIntegrationId: nextIntegration });
      this.cdr.markForCheck();
    }
  }

  public async LoadData(): Promise<void> {
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.detectChanges();
    try {
      const engine = IntegrationEngineBase.Instance;
      const rv = this.RunViewToUse ? new RunView(this.RunViewToUse) : RunView.FromMetadataProvider(this.ProviderToUse);

      const [, jobsResult] = await Promise.all([
        engine.Config(false),
        rv.RunView<RawScheduledJobRecord>({
          EntityName: 'MJ: Scheduled Jobs',
          ExtraFilter: `Configuration LIKE '%"CompanyIntegrationID"%'`,
          OrderBy: 'NextRunAt ASC',
          MaxRows: 200,
          Fields: ['ID', 'Name', 'Status', 'CronExpression', 'Timezone', 'NextRunAt', 'LastRunAt', 'Configuration', 'JobType'],
          ResultType: 'simple'
        })
      ]);

      if (!jobsResult.Success) {
        throw new Error(jobsResult.ErrorMessage || 'Failed to load integration schedules.');
      }

      const cis = engine.CompanyIntegrations;
      const ciById = IndexByUUID(cis, c => c.ID);
      this.Connections = cis.map(ci => ({
        ID: ci.ID,
        Name: ci.Name,
        InstanceCode: ci.InstanceCode ?? null
      }));

      const parsed: FleetScheduleRow[] = [];
      for (const job of jobsResult.Results) {
        let ciId = '';
        try {
          const cfg = job.Configuration ? JSON.parse(job.Configuration) as Record<string, unknown> : {};
          if (typeof cfg['CompanyIntegrationID'] === 'string') {
            ciId = cfg['CompanyIntegrationID'];
          }
        } catch {
          continue;
        }
        if (!ciId) continue;

        const ci = ciById.Get(ciId);
        const isDiscovery = /discovery/i.test(job.JobType ?? '') || /discovery/i.test(job.Name);
        let hour24: number | null = null;
        if (job.NextRunAt) {
          const dt = new Date(job.NextRunAt);
          if (!isNaN(dt.getTime())) {
            hour24 = dt.getHours() + dt.getMinutes() / 60;
          }
        }

        parsed.push({
          ID: job.ID,
          CompanyIntegrationID: ciId,
          ConnectionName: ci?.Name ?? job.Name,
          InstanceCode: ci?.InstanceCode ?? null,
          Company: ci?.Company ?? '',
          Name: job.Name,
          JobKind: isDiscovery ? 'discovery' : 'sync',
          Status: job.Status,
          CronExpression: job.CronExpression ?? '',
          Timezone: job.Timezone ?? 'UTC',
          NextRunAt: job.NextRunAt,
          LastRunAt: job.LastRunAt,
          NextRunHour24: hour24
        });
      }
      this.Rows = parsed;
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to load integration schedules.');
      this.LoadError = msg;
      this.feedback?.ShowError('Failed to Load Schedules', msg, { ErrorCode: DetectIntegrationErrorCode(msg) });
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  public SetIntegrationFilter(id: string | null): void {
    this.FilterIntegrationId = id || null;
    WriteUserJsonSettingDebounced(SchedulesComponent.PREFS_SETTING, { FilterIntegrationId: this.FilterIntegrationId });
    this.UpdateQueryParams({ integration: this.FilterIntegrationId ?? '' });
    this.cdr.markForCheck();
  }

  public GetPinPercent(row: FleetScheduleRow): number {
    const h = row.NextRunHour24 ?? 12;
    return Math.min(93, Math.max(7, (h / 24) * 100));
  }

  public ShortName(name: string): string {
    const first = name.trim().split(/\s+/)[0] || name;
    return first.length > 14 ? `${first.slice(0, 13)}…` : first;
  }

  public OpenNewSchedule(): void {
    this.EditingJob = null;
    this.DrawerOpen = true;
    this.cdr.markForCheck();
  }

  public OpenEditSchedule(row: FleetScheduleRow): void {
    this.EditingJob = {
      ID: row.ID,
      CompanyIntegrationID: row.CompanyIntegrationID,
      Name: row.Name,
      CronExpression: row.CronExpression,
      Timezone: row.Timezone,
      Status: row.Status,
      JobKind: row.JobKind
    };
    this.DrawerOpen = true;
    this.cdr.markForCheck();
  }

  public async OnDrawerSavedOrDeleted(): Promise<void> {
    this.DrawerOpen = false;
    this.EditingJob = null;
    await this.LoadData();
  }

  public async ToggleEnabled(row: FleetScheduleRow): Promise<void> {
    if (this.TogglingJobId) return;
    this.TogglingJobId = row.ID;
    const nextEnabled = row.Status !== 'Active';
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.ToggleIntegrationSchedule(row.ID, nextEnabled);
      if (this.feedback?.NotifyResult(res, nextEnabled ? 'Schedule Enabled' : 'Schedule Paused', 'Toggle Schedule Failed', `${row.Name} is now ${nextEnabled ? 'Active' : 'Paused'}.`)) {
        row.Status = nextEnabled ? 'Active' : 'Paused';
      }
    } finally {
      this.TogglingJobId = null;
      this.cdr.markForCheck();
    }
  }

  public async RunNow(row: FleetScheduleRow): Promise<void> {
    if (this.RunningConnectionId) return;
    this.RunningConnectionId = row.CompanyIntegrationID;
    this.cdr.markForCheck();
    try {
      if (row.JobKind === 'discovery') {
        const res = await this.dataService.StartSchemaRefresh(row.CompanyIntegrationID);
        if (res.Success) {
          this.feedback?.ShowSuccess('Schema Refresh Started', `Started discovery run ${res.RunID} for ${row.ConnectionName}.`);
        } else {
          this.feedback?.ShowError('Schema Refresh Failed', res.Message || 'Could not start discovery run.');
        }
      } else {
        const res = await this.dataService.StartSyncWithDirection(row.CompanyIntegrationID, false, 'Pull');
        if (res.Success) {
          this.feedback?.ShowSuccess('Sync Started', res.Message || `Triggered manual sync for ${row.ConnectionName}.`);
        } else {
          this.feedback?.ShowError('Sync Failed', res.Message || `Failed to run sync for ${row.ConnectionName}.`, {
            ErrorCode: DetectIntegrationErrorCode(res.Message || '')
          });
        }
      }
    } catch (err) {
      this.feedback?.ShowError('Run Failed', ExtractErrorMessage(err));
    } finally {
      this.RunningConnectionId = null;
      this.cdr.markForCheck();
    }
  }

  public OpenConnectionDetail(companyIntegrationID: string): void {
    void this.navigationService.OpenNavItemByName('Integrations', {
      queryParams: { integration: companyIntegrationID, tab: 'schedules' }
    });
  }

  private emitAgentContext(): void {
    const summaries: ScheduleSummary[] = this.FilteredRows.slice(0, 20).map(r => ({
      Name: `${r.ConnectionName} · ${r.CronExpression} (${r.Timezone})`,
      Type: r.JobKind === 'discovery' ? 'Discovery' : 'Cron',
      Enabled: r.Status === 'Active',
      Locked: false,
      NextRun: r.NextRunAt ?? 'Not scheduled',
    }));
    const context = BuildSchedulesAgentContext({
      KPIs: {
        TotalIntegrations: this.Connections.length,
        ActiveSyncs: 0,
        RecordsSyncedToday: 0,
        SyncErrorRate: 0,
        PipelineCount: 0,
        ScheduledSyncCount: this.ActiveCount,
      },
      IsLoading: this.IsLoading,
      ScheduleCount: this.Rows.length,
      EnabledCount: this.ActiveCount,
      LockedCount: 0,
      IntervalCount: 0,
      CronCount: this.Rows.length,
      ManualCount: 0,
      VisibleSchedules: summaries,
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
        Name: 'OpenScheduleRecord',
        Description: 'Open a scheduled company-integration record in a tab for viewing.',
        ParameterSchema: { type: 'object', properties: { integration: { type: 'string' } }, required: ['integration'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenScheduleRecord(params),
      },
      {
        Name: 'RefreshIntegrationData',
        Description: 'Reload all integration schedules and timeline data.',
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

  private toolOpenScheduleRecord(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['integration'], 'integration');
    if (!check.ok) return check.result;
    const candidates: NamedIntegrationRecord[] = this.Connections.map(c => ({ ID: c.ID, Name: c.Name }));
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'integration') };
    }
    this.navigationService.OpenEntityRecord('MJ: Company Integrations', CompositeKey.FromID(match.ID));
    return { Success: true };
  }
}

export function LoadIntegrationSchedules(): void {
  void SchedulesComponent;
}
