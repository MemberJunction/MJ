import { Injectable, inject } from '@angular/core';
import { IRunViewProvider, RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { BehaviorSubject } from 'rxjs';
import { DateCellDayKey } from '../../shared/date-cell';
import {
  ActivityFeedItem,
  DailyRecordCount,
  IntegrationDataService,
  IntegrationRunRow,
  IntegrationSummary,
  ResolveIntegrationIcon
} from './integration-data.service';
import { ExtractErrorMessage } from './integration-feedback.service';

export type OverviewWindowDays = 7 | 14 | 30;

export interface FleetScheduleOverviewItem {
  ID: string;
  CompanyIntegrationID: string;
  ConnectionName: string;
  InstanceCode: string | null;
  JobKind: 'sync' | 'discovery';
  Name: string;
  Status: string;
  CronExpression: string;
  Timezone: string;
  NextRunAt: string | null;
  LastRunAt: string | null;
  NextRunHour24: number | null;
}

export interface OverviewDriftAlertItem {
  CompanyIntegrationID: string;
  ConnectionName: string;
  Kind: 'drift' | 'error' | 'inactive';
  Title: string;
  Subtitle: string;
  Count: number;
}

export interface OverviewActiveRunItem {
  RunID: string;
  CompanyIntegrationID: string;
  ConnectionName: string;
  InstanceCode: string | null;
  Status: string;
  StartedAt: Date | string | null;
  TotalRecords: number;
}

export interface OverviewHttpSummary {
  TotalRunsWithAnalytics: number;
  TotalHttpCalls: number;
  RateLimitHits: number;
  MaxP95Ms: number | null;
  TopFailureCause: string | null;
}

export interface IntegrationOverviewKPIs {
  ActiveConnections: number;
  TotalConnections: number;
  ActiveEntityMaps: number;
  TotalEntityMaps: number;
  RecordsSyncedWindow: number;
  RecordsSyncedToday: number;
  SuccessRatePct: number;
  WindowRunCount: number;
  WindowFailedCount: number;
  RunningCount: number;
  QueuedCount: number;
  AverageDurationMs: number | null;
}

export interface IntegrationOverviewSnapshot {
  WindowDays: OverviewWindowDays;
  LoadedAt: number;
  KPIs: IntegrationOverviewKPIs;
  Summaries: IntegrationSummary[];
  EntityMapCounts: Map<string, { Active: number; Total: number }>;
  DailyCounts: DailyRecordCount[];
  RecentActivity: ActivityFeedItem[];
  Schedules: FleetScheduleOverviewItem[];
  ActiveRuns: OverviewActiveRunItem[];
  DriftAlerts: OverviewDriftAlertItem[];
  HttpSummary: OverviewHttpSummary;
}

interface RawRunWithAnalytics extends IntegrationRunRow {
  AnalyticsJSON?: string | null;
}

interface RawScheduledJobRow {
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
 * Shared reactive data store for the Integrations Overview dashboard and all of its
 * composable BaseDashboardPart widgets. Performs one bounded run fetch per refresh.
 */
@Injectable({ providedIn: 'root' })
export class IntegrationOverviewDataService {
  private readonly dataService = inject(IntegrationDataService);

  public readonly WindowDays$ = new BehaviorSubject<OverviewWindowDays>(7);
  public readonly Snapshot$ = new BehaviorSubject<IntegrationOverviewSnapshot | null>(null);
  public readonly IsLoading$ = new BehaviorSubject<boolean>(false);
  public readonly Error$ = new BehaviorSubject<string | null>(null);

  private inflight: Promise<IntegrationOverviewSnapshot | null> | null = null;
  private inflightWindow: OverviewWindowDays | null = null;

  public SetWindowDays(days: OverviewWindowDays): void {
    if (this.WindowDays$.value !== days) {
      this.WindowDays$.next(days);
    }
  }

  public async LoadSnapshot(
    windowDays: OverviewWindowDays = this.WindowDays$.value,
    provider?: IRunViewProvider | null,
    forceRefresh = false
  ): Promise<IntegrationOverviewSnapshot | null> {
    if (!forceRefresh && this.Snapshot$.value && this.Snapshot$.value.WindowDays === windowDays) {
      const ageMs = Date.now() - this.Snapshot$.value.LoadedAt;
      if (ageMs < 15_000) {
        return this.Snapshot$.value;
      }
    }
    if (this.inflight && this.inflightWindow === windowDays && !forceRefresh) {
      return this.inflight;
    }

    this.inflightWindow = windowDays;
    this.IsLoading$.next(true);
    this.Error$.next(null);

    const task = this.fetchSnapshot(windowDays, provider)
      .then(snap => {
        this.Snapshot$.next(snap);
        this.Error$.next(null);
        return snap;
      })
      .catch(err => {
        const msg = ExtractErrorMessage(err, 'Failed to load Integrations overview data.');
        this.Error$.next(msg);
        return null;
      })
      .finally(() => {
        this.IsLoading$.next(false);
        this.inflight = null;
        this.inflightWindow = null;
      });

    this.inflight = task;
    return task;
  }

  private async fetchSnapshot(
    windowDays: OverviewWindowDays,
    provider?: IRunViewProvider | null
  ): Promise<IntegrationOverviewSnapshot> {
    const engine = IntegrationEngineBase.Instance;
    const rv = new RunView((provider ?? this.dataService.Provider) as IRunViewProvider);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - windowDays);
    const cutoffStr = cutoffDate.toISOString().split('T')[0];

    const [, runsResult, schedulesResult] = await Promise.all([
      engine.Config(false),
      rv.RunView<RawRunWithAnalytics>({
        EntityName: 'MJ: Company Integration Runs',
        ExtraFilter: `StartedAt >= '${cutoffStr}'`,
        OrderBy: 'StartedAt DESC',
        MaxRows: 1000,
        Fields: [
          'ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords',
          'Status', 'ErrorLog', 'Integration', 'Company', 'RunByUser', 'AnalyticsJSON'
        ],
        ResultType: 'simple'
      }),
      rv.RunView<RawScheduledJobRow>({
        EntityName: 'MJ: Scheduled Jobs',
        ExtraFilter: `Configuration LIKE '%"CompanyIntegrationID"%'`,
        OrderBy: 'NextRunAt ASC',
        MaxRows: 200,
        Fields: ['ID', 'Name', 'Status', 'CronExpression', 'Timezone', 'NextRunAt', 'LastRunAt', 'Configuration', 'JobType'],
        ResultType: 'simple'
      }).catch(() => ({ Success: false, Results: [] as RawScheduledJobRow[], ErrorMessage: '' }))
    ]);

    if (!runsResult.Success) {
      throw new Error(runsResult.ErrorMessage || 'Failed to load integration sync runs.');
    }

    const runs = runsResult.Results;
    const integrations = engine.CompanyIntegrations;
    const sourceTypes = engine.SourceTypes;
    const integrationDefs = engine.Integrations;

    const entityMapCounts = new Map<string, { Active: number; Total: number }>();
    let totalEntityMaps = 0;
    let activeEntityMaps = 0;
    for (const em of engine.EntityMaps) {
      const key = em.CompanyIntegrationID.toLowerCase();
      const entry = entityMapCounts.get(key) ?? { Active: 0, Total: 0 };
      entry.Total++;
      totalEntityMaps++;
      if (em.SyncEnabled) {
        entry.Active++;
        activeEntityMaps++;
      }
      entityMapCounts.set(key, entry);
    }

    const summaries: IntegrationSummary[] = integrations.map(ci => {
      const ciRuns = runs.filter(r => UUIDsEqual(r.CompanyIntegrationID, ci.ID));
      const latestRun = ciRuns.length > 0 ? ciRuns[0] : null;
      const recentRuns = ciRuns.slice(0, 5);
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const todayRecords = ciRuns
        .filter(r => r.StartedAt && new Date(r.StartedAt) >= todayStart)
        .reduce((acc, r) => acc + r.TotalRecords, 0);
      const totalErrors = ciRuns.filter(r => r.Status === 'Failed').length;
      const durationMs = latestRun?.StartedAt && latestRun?.EndedAt
        ? new Date(latestRun.EndedAt).getTime() - new Date(latestRun.StartedAt).getTime()
        : null;
      const sourceType = ci.SourceTypeID
        ? sourceTypes.find(st => UUIDsEqual(st.ID, ci.SourceTypeID)) ?? null
        : null;
      const def = integrationDefs.find(d => d.Name === (ci.Integration ?? ''));
      const icon = (def?.Get('Icon') as string | null) ?? ResolveIntegrationIcon(ci.Name);

      return {
        Integration: ci,
        SourceType: sourceType,
        Icon: icon,
        LatestRun: latestRun,
        RecentRuns: recentRuns,
        StatusColor: this.computeStatusColor(latestRun, ci.IsActive),
        RelativeTime: this.dataService.ComputeRelativeTime(latestRun?.StartedAt ?? null),
        TotalRecordsSyncedToday: todayRecords,
        TotalErrors: totalErrors,
        DurationMs: durationMs,
      };
    });

    const completedRuns = runs.filter(r => r.Status === 'Success' || r.Status === 'Failed');
    const failedCount = completedRuns.filter(r => r.Status === 'Failed').length;
    const successRatePct = completedRuns.length > 0
      ? Math.round(((completedRuns.length - failedCount) / completedRuns.length) * 1000) / 10
      : 100;

    const runningRuns = runs.filter(r => r.Status === 'In Progress' || r.Status === 'Pending');
    const queuedRuns = runs.filter(r => r.Status === 'Queued');

    const completedDurations = runs
      .filter(r => r.StartedAt && r.EndedAt && r.Status === 'Success')
      .map(r => new Date(r.EndedAt!).getTime() - new Date(r.StartedAt!).getTime())
      .filter(ms => ms >= 0);
    const averageDurationMs = completedDurations.length > 0
      ? Math.round(completedDurations.reduce((a, b) => a + b, 0) / completedDurations.length)
      : null;

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const recordsSyncedToday = runs
      .filter(r => r.StartedAt && new Date(r.StartedAt) >= todayStart)
      .reduce((acc, r) => acc + r.TotalRecords, 0);
    const recordsSyncedWindow = runs.reduce((acc, r) => acc + r.TotalRecords, 0);

    const kpis: IntegrationOverviewKPIs = {
      ActiveConnections: integrations.filter(i => i.IsActive === true).length,
      TotalConnections: integrations.length,
      ActiveEntityMaps: activeEntityMaps,
      TotalEntityMaps: totalEntityMaps,
      RecordsSyncedWindow: recordsSyncedWindow,
      RecordsSyncedToday: recordsSyncedToday,
      SuccessRatePct: Math.min(100, Math.max(0, successRatePct)),
      WindowRunCount: completedRuns.length,
      WindowFailedCount: failedCount,
      RunningCount: runningRuns.length,
      QueuedCount: queuedRuns.length,
      AverageDurationMs: averageDurationMs,
    };

    const dailyCounts = this.buildDailyCounts(runs, windowDays);
    const recentActivity: ActivityFeedItem[] = runs.slice(0, 12).map(run => ({
      RunID: run.ID,
      IntegrationName: run.Integration,
      Status: run.Status,
      StatusColor: run.Status === 'Failed' ? 'red' : run.Status === 'Success' ? 'green' : run.Status === 'Cancelled' ? 'gray' : 'amber',
      StartedAt: run.StartedAt,
      RelativeTime: this.dataService.ComputeRelativeTime(run.StartedAt),
      TotalRecords: run.TotalRecords,
      RunByUser: run.RunByUser,
    }));

    const activeRuns: OverviewActiveRunItem[] = [...runningRuns, ...queuedRuns].slice(0, 5).map(run => {
      const ci = integrations.find(i => UUIDsEqual(i.ID, run.CompanyIntegrationID));
      return {
        RunID: run.ID,
        CompanyIntegrationID: run.CompanyIntegrationID,
        ConnectionName: ci?.Name || run.Integration,
        InstanceCode: (ci?.Get('InstanceCode') as string | null) ?? null,
        Status: run.Status,
        StartedAt: run.StartedAt,
        TotalRecords: run.TotalRecords,
      };
    });

    const schedules = this.parseSchedules(schedulesResult.Results, integrations);
    const { driftAlerts, httpSummary } = this.extractAnalyticsSignals(runs, integrations);

    return {
      WindowDays: windowDays,
      LoadedAt: Date.now(),
      KPIs: kpis,
      Summaries: summaries,
      EntityMapCounts: entityMapCounts,
      DailyCounts: dailyCounts,
      RecentActivity: recentActivity,
      Schedules: schedules,
      ActiveRuns: activeRuns,
      DriftAlerts: driftAlerts,
      HttpSummary: httpSummary,
    };
  }

  private buildDailyCounts(runs: IntegrationRunRow[], days: number): DailyRecordCount[] {
    const out: DailyRecordCount[] = [];
    const today = new Date();
    const useMonthDay = days > 7;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const label = useMonthDay
        ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
      const dayRuns = runs.filter(r => DateCellDayKey(r.StartedAt) === dateStr);
      const okRecs = dayRuns.filter(r => r.Status !== 'Failed').reduce((s, r) => s + r.TotalRecords, 0);
      const failRecs = dayRuns.filter(r => r.Status === 'Failed').reduce((s, r) => s + Math.max(1, r.TotalRecords), 0);
      out.push({ Date: dateStr, Label: label, Records: okRecs, FailedRecords: failRecs });
    }
    return out;
  }

  private parseSchedules(
    rows: RawScheduledJobRow[],
    integrations: IntegrationSummary['Integration'][]
  ): FleetScheduleOverviewItem[] {
    const out: FleetScheduleOverviewItem[] = [];
    for (const row of rows) {
      let ciId = '';
      try {
        const cfg = row.Configuration ? JSON.parse(row.Configuration) as Record<string, unknown> : {};
        if (typeof cfg['CompanyIntegrationID'] === 'string') {
          ciId = cfg['CompanyIntegrationID'];
        }
      } catch {
        continue;
      }
      if (!ciId) continue;
      const ci = integrations.find(i => UUIDsEqual(i.ID, ciId));
      const isDiscovery = /discovery/i.test(row.JobType ?? '') || /discovery/i.test(row.Name);
      let nextHour24: number | null = null;
      if (row.NextRunAt) {
        const dt = new Date(row.NextRunAt);
        if (!isNaN(dt.getTime())) {
          nextHour24 = dt.getHours() + dt.getMinutes() / 60;
        }
      }
      out.push({
        ID: row.ID,
        CompanyIntegrationID: ciId,
        ConnectionName: ci?.Name ?? row.Name,
        InstanceCode: (ci?.Get('InstanceCode') as string | null) ?? null,
        JobKind: isDiscovery ? 'discovery' : 'sync',
        Name: row.Name,
        Status: row.Status,
        CronExpression: row.CronExpression ?? '',
        Timezone: row.Timezone ?? 'UTC',
        NextRunAt: row.NextRunAt,
        LastRunAt: row.LastRunAt,
        NextRunHour24: nextHour24,
      });
    }
    return out;
  }

  private extractAnalyticsSignals(
    runs: RawRunWithAnalytics[],
    integrations: IntegrationSummary['Integration'][]
  ): { driftAlerts: OverviewDriftAlertItem[]; httpSummary: OverviewHttpSummary } {
    let totalAnalyticsRuns = 0;
    let totalHttpCalls = 0;
    let rateLimitHits = 0;
    let maxP95: number | null = null;
    const causeCounts = new Map<string, number>();
    const driftByConn = new Map<string, { name: string; fields: number; objects: number }>();

    for (const run of runs) {
      if (!run.AnalyticsJSON) continue;
      try {
        const parsed = JSON.parse(run.AnalyticsJSON) as Record<string, unknown>;
        totalAnalyticsRuns++;
        const http = parsed['Http'] as Record<string, unknown> | undefined;
        if (http) {
          if (typeof http['Calls'] === 'number') totalHttpCalls += http['Calls'];
          if (typeof http['RateLimitHits'] === 'number') rateLimitHits += http['RateLimitHits'];
          if (typeof http['P95Ms'] === 'number') {
            maxP95 = maxP95 == null ? http['P95Ms'] : Math.max(maxP95, http['P95Ms']);
          }
        }
        const cause = typeof parsed['FailureCause'] === 'string' ? parsed['FailureCause'] : null;
        if (cause) {
          causeCounts.set(cause, (causeCounts.get(cause) ?? 0) + 1);
        }

        const objects = Array.isArray(parsed['Objects']) ? parsed['Objects'] as Array<Record<string, unknown>> : [];
        let driftFields = 0;
        for (const obj of objects) {
          const drift = obj['Drift'] as Record<string, unknown> | undefined;
          if (drift && typeof drift['UndeclaredFieldCount'] === 'number') {
            driftFields += drift['UndeclaredFieldCount'];
          }
        }
        const undeclaredObjs = typeof parsed['UndeclaredObjectCount'] === 'number' ? parsed['UndeclaredObjectCount'] : 0;
        if (driftFields > 0 || undeclaredObjs > 0) {
          const key = run.CompanyIntegrationID.toLowerCase();
          const ci = integrations.find(i => UUIDsEqual(i.ID, run.CompanyIntegrationID));
          const existing = driftByConn.get(key) ?? { name: ci?.Name ?? run.Integration, fields: 0, objects: 0 };
          existing.fields = Math.max(existing.fields, driftFields);
          existing.objects = Math.max(existing.objects, undeclaredObjs);
          driftByConn.set(key, existing);
        }
      } catch {
        // Ignore malformed analytics payloads
      }
    }

    const driftAlerts: OverviewDriftAlertItem[] = [];
    for (const [ciId, info] of driftByConn) {
      const parts: string[] = [];
      if (info.fields > 0) parts.push(`${info.fields} undeclared field${info.fields === 1 ? '' : 's'}`);
      if (info.objects > 0) parts.push(`${info.objects} undeclared object${info.objects === 1 ? '' : 's'}`);
      driftAlerts.push({
        CompanyIntegrationID: ciId,
        ConnectionName: info.name,
        Kind: 'drift',
        Title: `Schema drift detected on ${info.name}`,
        Subtitle: parts.join(' · '),
        Count: info.fields + info.objects,
      });
    }

    for (const ci of integrations) {
      const latestFailed = runs.find(r => UUIDsEqual(r.CompanyIntegrationID, ci.ID));
      if (latestFailed?.Status === 'Failed') {
        driftAlerts.push({
          CompanyIntegrationID: ci.ID,
          ConnectionName: ci.Name,
          Kind: 'error',
          Title: `Latest sync failed on ${ci.Name}`,
          Subtitle: latestFailed.ErrorLog?.slice(0, 110) || 'Inspect run error log in Activity',
          Count: 1,
        });
      }
    }

    let topCause: string | null = null;
    let topCount = 0;
    for (const [cause, count] of causeCounts) {
      if (count > topCount) {
        topCause = cause;
        topCount = count;
      }
    }

    return {
      driftAlerts: driftAlerts.slice(0, 6),
      httpSummary: {
        TotalRunsWithAnalytics: totalAnalyticsRuns,
        TotalHttpCalls: totalHttpCalls,
        RateLimitHits: rateLimitHits,
        MaxP95Ms: maxP95,
        TopFailureCause: topCause,
      },
    };
  }

  private computeStatusColor(latestRun: IntegrationRunRow | null, isActive: boolean | null): 'green' | 'amber' | 'red' | 'gray' {
    if (!isActive || !latestRun) return 'gray';
    if (latestRun.Status === 'Failed') return 'red';
    if (latestRun.Status === 'In Progress' || latestRun.Status === 'Pending' || latestRun.Status === 'Queued') return 'amber';
    if (latestRun.Status === 'Success') {
      const hoursAgo = latestRun.StartedAt ? (Date.now() - new Date(latestRun.StartedAt).getTime()) / 3_600_000 : 999;
      return hoursAgo > 24 ? 'amber' : 'green';
    }
    return 'gray';
  }
}
