import { Injectable } from '@angular/core';
import { Metadata, RunView, IRunViewProvider, IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { DateCellDayKey } from '../../shared/date-cell';
import {
  MJCompanyIntegrationEntityMapEntity,
  MJCompanyIntegrationFieldMapEntity,
  MJCompanyIntegrationEntity,
  MJIntegrationEntity,
  MJIntegrationSourceTypeEntity,
  MJCompanyIntegrationSyncWatermarkEntity,
} from '@memberjunction/core-entities';
import type { MJCompanyIntegrationRunEntity } from '@memberjunction/core-entities';

/**
 * A sync run's status, taken from the entity rather than restated here. The literal union that used
 * to be written out in both interfaces below had already gone stale — it predated 'Queued', so a
 * queued run was a value the compiler said could not exist. Indexed access tracks the CHECK
 * constraint through CodeGen, so a new status shows up as a compile error in the switch-like
 * helpers below instead of silently falling through to a default colour.
 */
type IntegrationRunStatus = MJCompanyIntegrationRunEntity['Status'];
import {
  BuildFailedFlatFileImportOutcome,
  BuildFlatFilePreviewActionParams,
  BuildFlatFileRunActionParams,
  IntegrationEngineBase,
  ParseFlatFileActionResult,
  ParseFlatFilePreviewActionResult,
  type FlatFileImportExecutionOutcome,
  type FlatFilePreviewActionOutcome,
  type FlatFilePreviewActionRequest,
  type FlatFileRunActionRequest,
} from '@memberjunction/integration-engine-base';
import {
  GraphQLDataProvider,
  GraphQLIntegrationClient,
  GraphQLActionClient,
  DiscoveredObjectResult,
  DiscoveredFieldResult,
  DiscoveryResult,
  ConnectionTestGraphQLResult,
  SchemaPreviewObjectInput,
  SchemaPreviewResult,
  DefaultConfigResult,
  ApplyAllResult,
  SourceObjectListItem,
  SourceObjectSelectionInput,
  DeactivateConnectionResult,
  IntegrationSyncConfigInput,
  IntegrationSyncConfigResult,
  ConnectorSettingsSchemaResult,
  CustomColumnCandidatesResult,
  PromoteCustomColumnsResult,
  ListSchedulesResult,
  ActiveOperationsResult,
  IntegrationGenerateActionResultOutput,
  StartSchemaRefreshResult,
  SchemaEvolutionResult,
  SyncHistoryPageResult,
  IntegrationListRunsResult,
  IntegrationTailRunEventsResult,
  ConnectorCapabilitiesResult
} from '@memberjunction/graphql-dataprovider';
import {
  DetectIntegrationErrorCode,
  ExtractErrorMessage,
  IntegrationOperationResult
} from './integration-feedback.service';

/**
 * Simple row types for read-only data loaded via ResultType: 'simple'
 */
export interface IntegrationRow {
  ID: string;
  Name: string;
  IsActive: boolean | null;
  LastRunID: string | null;
  LastRunStartedAt: Date | string | null;
  LastRunEndedAt: Date | string | null;
  Company: string;
  Integration: string;
  DriverClassName: string | null;
}

export interface IntegrationRunRow {
  ID: string;
  CompanyIntegrationID: string;
  StartedAt: Date | string | null;
  EndedAt: Date | string | null;
  TotalRecords: number;
  Status: IntegrationRunStatus;
  ErrorLog: string | null;
  Integration: string;
  Company: string;
  RunByUser: string;
  ProgressJSON?: string | null;
}

export interface SourceTypeRow {
  ID: string;
  Name: string;
  Description: string | null;
  DriverClass: string;
  IconClass: string | null;
  Status: 'Active' | 'Inactive';
}

export interface EntityMapRow {
  ID: string;
  CompanyIntegrationID: string;
  ExternalObjectName: string;
  ExternalObjectLabel: string | null;
  EntityID: string;
  SyncDirection: 'Bidirectional' | 'Pull' | 'Push';
  SyncEnabled: boolean;
  MatchStrategy: string | null;
  ConflictResolution: 'DestWins' | 'Manual' | 'MostRecent' | 'SourceWins';
  Priority: number;
  DeleteBehavior: 'DoNothing' | 'HardDelete' | 'SoftDelete';
  Status: 'Active' | 'Inactive';
  Entity: string | null;
}

export interface FieldMapRow {
  ID: string;
  EntityMapID: string;
  SourceFieldName: string;
  SourceFieldLabel: string | null;
  DestinationFieldName: string;
  DestinationFieldLabel: string | null;
  Direction: 'Both' | 'DestToSource' | 'SourceToDest';
  TransformPipeline: string | null;
  IsKeyField: boolean;
  IsRequired: boolean;
  DefaultValue: string | null;
  Priority: number;
  Status: 'Active' | 'Inactive';
}

/** Aggregated per-entity stats for a run (computed client-side from raw detail records) */
export interface RunDetailRow {
  EntityID: string;
  Entity: string;
  RecordsProcessed: number;
  RecordsCreated: number;
  RecordsUpdated: number;
  RecordsDeleted: number;
  RecordsErrored: number;
  RecordsSkipped: number;
}

/** Raw record from MJ: Company Integration Run Details (one row per record operation) */
interface RawRunDetailRecord {
  ID: string;
  CompanyIntegrationRunID: string;
  EntityID: string;
  RecordID: string;
  Action: string;
  IsSuccess: boolean;
  Entity: string;
}

/** Master integration definition (e.g., "HubSpot", "Salesforce") */
export interface IntegrationDefinitionRow {
  ID: string;
  Name: string;
  Description: string | null;
  ClassName: string | null;
  ImportPath: string | null;
  NavigationBaseURL: string | null;
  BatchMaxRequestCount: number;
  BatchRequestWaitTime: number;
  CredentialTypeID: string | null;
  SourceTypeID: string | null;
}

/** Aggregated summary for a single integration, used by the Control Tower UI */
export interface IntegrationSummary {
  Integration: MJCompanyIntegrationEntity;
  SourceType: MJIntegrationSourceTypeEntity | null;
  /** Icon from the Integration entity — FA class, URL, or base64 */
  Icon: string | null;
  LatestRun: IntegrationRunRow | null;
  RecentRuns: IntegrationRunRow[];
  StatusColor: 'green' | 'amber' | 'red' | 'gray';
  RelativeTime: string;
  TotalRecordsSyncedToday: number;
  TotalErrors: number;
  DurationMs: number | null;
}

/** KPI data for the Control Tower top strip */
export interface IntegrationKPIs {
  TotalIntegrations: number;
  ActiveSyncs: number;
  RecordsSyncedToday: number;
  ErrorRate: number;
  AverageSyncDurationMs: number | null;
}

/** Activity feed item for the Control Tower bottom section */
export interface ActivityFeedItem {
  RunID: string;
  CompanyIntegrationID?: string;
  IntegrationType?: string;
  IntegrationName: string;
  Status: IntegrationRunStatus;
  StatusColor: 'amber' | 'green' | 'red' | 'gray';
  StartedAt: Date | string | null;
  RelativeTime: string;
  TotalRecords: number;
  RunByUser: string;
}

/** Daily record count for the bar chart */
export interface DailyRecordCount {
  Date: string;
  Label: string;
  Records: number;
  FailedRecords?: number;
}

/** HTTP API log row from MJ: Company Integration Run API Logs */
export interface RunAPILogRow {
  ID: string;
  CompanyIntegrationRunID: string;
  ExecutedAt: Date | string | null;
  IsSuccess: boolean;
  RequestMethod: string;
  URL: string;
  Parameters: string | null;
}

/** Schedule row for the Schedules component (includes new scheduling fields) */
export interface ScheduleRow {
  ID: string;
  Name: string;
  Integration: string;
  Company: string;
  IsActive: boolean | null;
  ScheduleEnabled: boolean;
  ScheduleType: 'Manual' | 'Interval' | 'Cron';
  ScheduleIntervalMinutes: number | null;
  CronExpression: string | null;
  NextScheduledRunAt: string | null;
  LastScheduledRunAt: string | null;
  IsLocked: boolean;
  LockedAt: string | null;
}

/** Watermark row for the Activity detail panel */
export interface WatermarkRow {
  ID: string;
  EntityMapID: string;
  WatermarkType: string;
  WatermarkValue: string | null;
  Direction: 'Pull' | 'Push';
  EntityMap: string;
}

/** Shared icon resolution map for integration names to Font Awesome icon classes */
const INTEGRATION_ICON_MAP: Array<{ Pattern: RegExp; Icon: string }> = [
  { Pattern: /hubspot/i, Icon: 'fa-brands fa-hubspot' },
  { Pattern: /salesforce/i, Icon: 'fa-brands fa-salesforce' },
  { Pattern: /google/i, Icon: 'fa-brands fa-google' },
  { Pattern: /microsoft|dynamics|azure/i, Icon: 'fa-brands fa-microsoft' },
  { Pattern: /slack/i, Icon: 'fa-brands fa-slack' },
  { Pattern: /jira|atlassian/i, Icon: 'fa-brands fa-atlassian' },
  { Pattern: /github/i, Icon: 'fa-brands fa-github' },
  { Pattern: /stripe/i, Icon: 'fa-brands fa-stripe' },
  { Pattern: /shopify/i, Icon: 'fa-brands fa-shopify' },
  { Pattern: /mailchimp/i, Icon: 'fa-brands fa-mailchimp' },
  { Pattern: /wordpress/i, Icon: 'fa-brands fa-wordpress' },
  { Pattern: /dropbox/i, Icon: 'fa-brands fa-dropbox' },
  { Pattern: /csv|file|import/i, Icon: 'fa-solid fa-file-csv' },
  { Pattern: /postgres|mysql|sql|database|db/i, Icon: 'fa-solid fa-database' },
  { Pattern: /api|rest|graphql/i, Icon: 'fa-solid fa-code' },
  { Pattern: /member|membership/i, Icon: 'fa-solid fa-users' },
  { Pattern: /email|mail/i, Icon: 'fa-solid fa-envelope' },
  { Pattern: /calendar|event/i, Icon: 'fa-solid fa-calendar' }
];

/**
 * Resolve an integration icon. Checks the entity's Icon field first (supports
 * Font Awesome classes, URLs, and base64), then falls back to pattern-based
 * name matching, then to a generic plug icon.
 */
export function ResolveIntegrationIcon(name: string, entityIcon?: string | null): string {
  // If the Integration entity has an Icon value that looks like a FA class, use it directly
  if (entityIcon && entityIcon.startsWith('fa-')) {
    return entityIcon;
  }
  // Fall back to pattern-based name matching
  const match = INTEGRATION_ICON_MAP.find(m => m.Pattern.test(name));
  return match ? match.Icon : 'fa-solid fa-plug';
}

/**
 * Check if the Icon field contains an image URL or base64 data URI
 * (as opposed to a Font Awesome class). Used by templates to decide
 * whether to render an <i> or an <img>.
 */
export function IsImageIcon(icon: string | null | undefined): boolean {
  if (!icon) return false;
  return icon.startsWith('http') || icon.startsWith('data:') || icon.startsWith('/');
}

@Injectable({
  providedIn: 'root'
})
export class IntegrationDataService {
  private _provider: IMetadataProvider | null = null;
  /** Most recent CRUD or query error message for callers inspecting boolean/null returns. */
  public LastErrorMessage: string | null = null;

  /** Set the metadata provider this service should use. Components should call this after injection. */
  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  async LoadIntegrationSummaries(provider?: IRunViewProvider | null, maxRuns = 500): Promise<IntegrationSummary[]> {
    const engine = IntegrationEngineBase.Instance;
    const rv = this.createRunView(provider);

    const [, runsResult] = await Promise.all([
      engine.Config(false),
      rv.RunView<IntegrationRunRow>({
        EntityName: 'MJ: Company Integration Runs',
        ExtraFilter: '',
        OrderBy: 'StartedAt DESC',
        MaxRows: maxRuns,
        Fields: ['ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords',
                 'Status', 'ErrorLog', 'Integration', 'Company', 'RunByUser'],
        ResultType: 'simple'
      })
    ]);

    if (!runsResult.Success) {
      const msg = runsResult.ErrorMessage || 'Failed to load integration sync runs.';
      this.LastErrorMessage = msg;
      throw new Error(msg);
    }

    const integrations = engine.CompanyIntegrations;
    const runs = await this.EnrichInProgressRuns(runsResult.Results, provider);
    for (const run of runs) {
      if (run.Status === 'In Progress') {
        run.TotalRecords = this.ResolveEffectiveTotalRecords(run);
      }
    }
    const sourceTypes = engine.SourceTypes;

    const integrationDefs = engine.Integrations;
    return integrations.map(integration => this.buildSummary(integration, runs, sourceTypes, integrationDefs));
  }

  async LoadEntityMaps(companyIntegrationID: string, _provider?: IRunViewProvider | null): Promise<MJCompanyIntegrationEntityMapEntity[]> {
    await IntegrationEngineBase.Instance.Config(false);
    return IntegrationEngineBase.Instance.GetEntityMapsForCompanyIntegration(companyIntegrationID);
  }

  async LoadFieldMaps(entityMapID: string, provider?: IRunViewProvider | null): Promise<MJCompanyIntegrationFieldMapEntity[]> {
    return IntegrationEngineBase.Instance.LoadFieldMapsForEntityMap(entityMapID, undefined, provider);
  }

  async LoadRunHistory(companyIntegrationID: string, limit: number = 10, provider?: IRunViewProvider | null): Promise<IntegrationRunRow[]> {
    if (!IsValidUUID(companyIntegrationID)) return [];
    const rv = this.createRunView(provider);
    const result = await rv.RunView<IntegrationRunRow>({
      EntityName: 'MJ: Company Integration Runs',
      ExtraFilter: `CompanyIntegrationID='${companyIntegrationID.trim()}'`,
      OrderBy: 'StartedAt DESC',
      MaxRows: limit,
      Fields: ['ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords',
               'Status', 'ErrorLog', 'Integration', 'Company', 'RunByUser'],
      ResultType: 'simple'
    });
    const runs = await this.EnrichInProgressRuns(result.Results, provider);
    return runs.map(r => r.Status === 'In Progress'
      ? { ...r, TotalRecords: this.ResolveEffectiveTotalRecords(r) }
      : r);
  }

  async LoadRunDetails(runID: string, provider?: IRunViewProvider | null): Promise<RunDetailRow[]> {
    if (!IsValidUUID(runID)) return [];
    const rv = this.createRunView(provider);
    const result = await rv.RunView<RawRunDetailRecord>({
      EntityName: 'MJ: Company Integration Run Details',
      ExtraFilter: `CompanyIntegrationRunID='${runID.trim()}'`,
      OrderBy: 'Entity',
      Fields: ['ID', 'CompanyIntegrationRunID', 'EntityID', 'RecordID',
               'Action', 'IsSuccess', 'Entity'],
      ResultType: 'simple'
    });
    return this.aggregateRunDetails(result.Results);
  }

  /** Aggregate raw per-record detail rows into per-entity summary rows */
  private aggregateRunDetails(rawRecords: RawRunDetailRecord[]): RunDetailRow[] {
    const entityMap = new Map<string, RunDetailRow>();

    for (const rec of rawRecords) {
      const key = rec.EntityID.toLowerCase();
      let row = entityMap.get(key);
      if (!row) {
        row = {
          EntityID: rec.EntityID,
          Entity: rec.Entity,
          RecordsProcessed: 0,
          RecordsCreated: 0,
          RecordsUpdated: 0,
          RecordsDeleted: 0,
          RecordsErrored: 0,
          RecordsSkipped: 0
        };
        entityMap.set(key, row);
      }

      row.RecordsProcessed++;

      if (!rec.IsSuccess) {
        row.RecordsErrored++;
      } else {
        const action = (rec.Action ?? '').toUpperCase();
        if (action === 'INSERT' || action === 'CREATE') {
          row.RecordsCreated++;
        } else if (action === 'UPDATE') {
          row.RecordsUpdated++;
        } else if (action === 'DELETE') {
          row.RecordsDeleted++;
        } else if (action === 'SKIP' || action === 'SKIPPED') {
          row.RecordsSkipped++;
        }
      }
    }

    return Array.from(entityMap.values()).sort((a, b) => a.Entity.localeCompare(b.Entity));
  }

  async LoadIntegrationDefinitions(_provider?: IRunViewProvider | null): Promise<MJIntegrationEntity[]> {
    await IntegrationEngineBase.Instance.Config(false);
    return IntegrationEngineBase.Instance.Integrations;
  }

  async LoadSourceTypes(_provider?: IRunViewProvider | null): Promise<MJIntegrationSourceTypeEntity[]> {
    await IntegrationEngineBase.Instance.Config(false);
    return IntegrationEngineBase.Instance.SourceTypes.filter(st => st.Status === 'Active');
  }

  async LoadCompanyIntegrations(
    forceRefresh = false,
    provider?: IRunViewProvider | null
  ): Promise<MJCompanyIntegrationEntity[]> {
    // When a per-component RunView provider is supplied, query directly through it so we never
    // read a stale global IntegrationEngineBase cache or mutate the singleton across providers.
    if (provider) {
      const rv = this.createRunView(provider);
      const res = await rv.RunView<MJCompanyIntegrationEntity>({
        EntityName: 'MJ: Company Integrations',
        OrderBy: 'Name ASC',
        ResultType: 'entity_object',
      });
      if (!res.Success) {
        const msg = res.ErrorMessage || 'Failed to load company integrations.';
        this.LastErrorMessage = msg;
        throw new Error(msg);
      }
      return res.Results ?? [];
    }
    await IntegrationEngineBase.Instance.Config(forceRefresh);
    return IntegrationEngineBase.Instance.CompanyIntegrations;
  }

  async LoadRecentRuns(
    limit: number = 20,
    provider?: IRunViewProvider | null,
    companyIntegrationID?: string | null,
    integrationName?: string | null,
    companyIntegrationIDs?: readonly string[] | null
  ): Promise<ActivityFeedItem[]> {
    const trimmedCI = companyIntegrationID?.trim() || null;
    if (trimmedCI && !IsValidUUID(trimmedCI)) {
      throw new Error(`Invalid CompanyIntegrationID '${trimmedCI}' supplied to LoadRecentRuns.`);
    }
    const scopedIdSet = new UUIDSet();
    if (!trimmedCI && companyIntegrationIDs && companyIntegrationIDs.length > 0) {
      for (const rawId of companyIntegrationIDs) {
        const trimmed = rawId.trim();
        if (!trimmed) continue;
        if (!IsValidUUID(trimmed)) {
          throw new Error(`Invalid CompanyIntegrationID '${rawId}' supplied to LoadRecentRuns.`);
        }
        scopedIdSet.Add(trimmed);
      }
    }
    const rv = this.createRunView(provider);
    const runFields = ['ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords',
      'Status', 'ErrorLog', 'Integration', 'Company', 'RunByUser'];
    let rawRows: IntegrationRunRow[];
    if (scopedIdSet.Size > 200) {
      const ids = Array.from(scopedIdSet);
      const queries = [];
      for (let i = 0; i < ids.length; i += 200) {
        const inList = ids.slice(i, i + 200).map(id => `'${EscapeSQLString(id)}'`).join(',');
        queries.push({
          EntityName: 'MJ: Company Integration Runs',
          ExtraFilter: `CompanyIntegrationID IN (${inList})`,
          OrderBy: 'StartedAt DESC',
          MaxRows: limit,
          Fields: runFields,
          ResultType: 'simple' as const,
        });
      }
      const responses = await rv.RunViews<IntegrationRunRow>(queries);
      const seenIds = new UUIDSet();
      const merged: IntegrationRunRow[] = [];
      for (const resp of responses) {
        if (!resp.Success) {
          const msg = resp.ErrorMessage || 'Failed to load recent integration runs.';
          this.LastErrorMessage = msg;
          throw new Error(msg);
        }
        for (const row of resp.Results ?? []) {
          if (row.ID && !seenIds.Has(row.ID)) {
            seenIds.Add(row.ID);
            merged.push(row);
          }
        }
      }
      const toEpochMs = (startedAt: string | Date | null | undefined): number => {
        if (!startedAt) return Number.NEGATIVE_INFINITY;
        const ms = startedAt instanceof Date ? startedAt.getTime() : Date.parse(startedAt);
        return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
      };
      merged.sort((a, b) => {
        const ta = toEpochMs(a.StartedAt);
        const tb = toEpochMs(b.StartedAt);
        return tb === ta ? 0 : tb - ta;
      });
      rawRows = merged.slice(0, limit);
    } else {
      const extraFilter = trimmedCI
        ? `CompanyIntegrationID='${EscapeSQLString(trimmedCI)}'`
        : scopedIdSet.Size > 0
          ? `CompanyIntegrationID IN (${Array.from(scopedIdSet).map(id => `'${EscapeSQLString(id)}'`).join(',')})`
          : integrationName
            ? `Integration='${EscapeSQLString(integrationName)}'`
            : '';
      const result = await rv.RunView<IntegrationRunRow>({
        EntityName: 'MJ: Company Integration Runs',
        ExtraFilter: extraFilter,
        OrderBy: 'StartedAt DESC',
        MaxRows: limit,
        Fields: runFields,
        ResultType: 'simple'
      });
      if (!result.Success) {
        const msg = result.ErrorMessage || 'Failed to load recent integration runs.';
        this.LastErrorMessage = msg;
        throw new Error(msg);
      }
      rawRows = result.Results ?? [];
    }
    const runs = await this.EnrichInProgressRuns(rawRows, provider);
    return runs.map(run => this.buildActivityFeedItem(run));
  }

  async LoadDailyRecordCounts(days: number = 7, provider?: IRunViewProvider | null): Promise<DailyRecordCount[]> {
    const rv = this.createRunView(provider);
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    const cutoffStr = cutoffDate.toISOString().split('T')[0];

    const result = await rv.RunView<IntegrationRunRow>({
      EntityName: 'MJ: Company Integration Runs',
      ExtraFilter: `StartedAt >= '${cutoffStr}'`,
      OrderBy: 'StartedAt ASC',
      MaxRows: 2000,
      Fields: ['ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords',
               'Status', 'ErrorLog', 'Integration', 'Company', 'RunByUser'],
      ResultType: 'simple'
    });

    if (!result.Success) {
      const msg = result.ErrorMessage || 'Failed to load daily sync counts.';
      this.LastErrorMessage = msg;
      throw new Error(msg);
    }

    const runs = await this.EnrichInProgressRuns(result.Results, provider);
    return this.aggregateDailyCounts(runs, days);
  }

  ComputeKPIs(summaries: IntegrationSummary[]): IntegrationKPIs {
    const totalIntegrations = summaries.length;
    const activeSyncs = summaries.filter(
      s => s.LatestRun?.Status === 'In Progress' || s.LatestRun?.Status === 'Pending' || s.LatestRun?.Status === 'Queued'
    ).length;
    const recordsSyncedToday = summaries.reduce((acc, s) => acc + s.TotalRecordsSyncedToday, 0);

    // Compute error rate strictly over the same RecentRuns denominator so it always stays within [0, 100].
    const totalRuns = summaries.reduce((acc, s) => acc + s.RecentRuns.length, 0);
    const recentErrors = summaries.reduce(
      (acc, s) => acc + s.RecentRuns.filter(r => r.Status === 'Failed').length,
      0
    );
    const rawRate = totalRuns > 0 ? (recentErrors / totalRuns) * 100 : 0;
    const errorRate = Math.min(100, Math.max(0, rawRate));

    const durationsMs = summaries
      .filter(s => s.DurationMs != null)
      .map(s => s.DurationMs as number);
    const averageSyncDurationMs = durationsMs.length > 0
      ? durationsMs.reduce((a, b) => a + b, 0) / durationsMs.length
      : null;

    return {
      TotalIntegrations: totalIntegrations,
      ActiveSyncs: activeSyncs,
      RecordsSyncedToday: recordsSyncedToday,
      ErrorRate: Math.round(errorRate * 10) / 10,
      AverageSyncDurationMs: averageSyncDurationMs
    };
  }

  FormatDuration(ms: number | null): string {
    if (ms == null) return '--';
    const totalSeconds = Math.floor(ms / 1000);
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes < 60) return `${minutes}m ${seconds}s`;
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m`;
  }

  ComputeRelativeTime(dateStr: Date | string | null): string {
    return this.computeRelativeTime(dateStr);
  }

  // --- Entity Map CRUD ---

  async CreateEntityMap(params: {
    CompanyIntegrationID: string;
    ExternalObjectName: string;
    ExternalObjectLabel?: string;
    EntityID: string;
    SyncDirection?: 'Pull' | 'Push' | 'Bidirectional';
    ConflictResolution?: 'SourceWins' | 'DestWins' | 'MostRecent' | 'Manual';
    Priority?: number;
    DeleteBehavior?: 'SoftDelete' | 'DoNothing' | 'HardDelete';
  }): Promise<MJCompanyIntegrationEntityMapEntity | null> {
    const md = this.Provider;
    const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps');
    em.NewRecord();
    em.CompanyIntegrationID = params.CompanyIntegrationID;
    em.ExternalObjectName = params.ExternalObjectName;
    if (params.ExternalObjectLabel) em.ExternalObjectLabel = params.ExternalObjectLabel;
    em.EntityID = params.EntityID;
    em.SyncDirection = params.SyncDirection ?? 'Pull';
    em.ConflictResolution = params.ConflictResolution ?? 'SourceWins';
    em.Priority = params.Priority ?? 0;
    em.DeleteBehavior = params.DeleteBehavior ?? 'SoftDelete';
    em.Status = 'Active';
    em.SyncEnabled = true;

    const saved = await em.Save();
    if (!saved) {
      const msg = em.LatestResult?.CompleteMessage || 'Failed to create entity map.';
      this.LastErrorMessage = msg;
      console.error('[IntegrationDataService] Failed to create entity map:', msg);
      return null;
    }
    this.LastErrorMessage = null;
    return em;
  }

  async DeleteEntityMap(entityMapID: string): Promise<boolean> {
    const md = this.Provider;
    const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps');
    const loaded = await em.Load(entityMapID);
    if (!loaded) {
      this.LastErrorMessage = em.LatestResult?.CompleteMessage || `Entity map ${entityMapID} could not be loaded.`;
      return false;
    }
    const deleted = await em.Delete();
    if (!deleted) {
      this.LastErrorMessage = em.LatestResult?.CompleteMessage || 'Failed to delete entity map.';
      return false;
    }
    this.LastErrorMessage = null;
    return true;
  }

  async ToggleEntityMapEnabled(entityMapID: string, enabled: boolean): Promise<boolean> {
    const md = this.Provider;
    const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps');
    const loaded = await em.Load(entityMapID);
    if (!loaded) {
      this.LastErrorMessage = em.LatestResult?.CompleteMessage || `Entity map ${entityMapID} could not be loaded.`;
      return false;
    }
    em.SyncEnabled = enabled;
    const saved = await em.Save();
    if (!saved) {
      this.LastErrorMessage = em.LatestResult?.CompleteMessage || 'Failed to save SyncEnabled change.';
      return false;
    }
    this.LastErrorMessage = null;
    return true;
  }

  async UpdateSyncDirection(entityMapID: string, direction: 'Pull' | 'Push' | 'Bidirectional'): Promise<boolean> {
    const md = this.Provider;
    const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps');
    const loaded = await em.Load(entityMapID);
    if (!loaded) {
      this.LastErrorMessage = em.LatestResult?.CompleteMessage || `Entity map ${entityMapID} could not be loaded.`;
      return false;
    }
    em.SyncDirection = direction;
    const saved = await em.Save();
    if (!saved) {
      this.LastErrorMessage = em.LatestResult?.CompleteMessage || 'Failed to save SyncDirection change.';
      return false;
    }
    this.LastErrorMessage = null;
    return true;
  }

  async UpdateEntityMapRules(
    entityMapID: string,
    updates: {
      SyncDirection?: 'Pull' | 'Push' | 'Bidirectional';
      ConflictResolution?: 'SourceWins' | 'DestWins' | 'MostRecent' | 'Manual';
      DeleteBehavior?: 'SoftDelete' | 'DoNothing' | 'HardDelete';
      Priority?: number;
      SyncEnabled?: boolean;
      MatchStrategy?: string | null;
    }
  ): Promise<IntegrationOperationResult<MJCompanyIntegrationEntityMapEntity>> {
    try {
      const md = this.Provider;
      const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps');
      if (!(await em.Load(entityMapID))) {
        const msg = em.LatestResult?.CompleteMessage || `Entity map ${entityMapID} could not be loaded.`;
        return { Success: false, ErrorMessage: msg, ErrorCode: DetectIntegrationErrorCode(msg) };
      }
      if (updates.SyncDirection !== undefined) em.SyncDirection = updates.SyncDirection;
      if (updates.ConflictResolution !== undefined) em.ConflictResolution = updates.ConflictResolution;
      if (updates.DeleteBehavior !== undefined) em.DeleteBehavior = updates.DeleteBehavior;
      if (updates.Priority !== undefined) em.Priority = updates.Priority;
      if (updates.SyncEnabled !== undefined) em.SyncEnabled = updates.SyncEnabled;
      if (updates.MatchStrategy !== undefined) em.MatchStrategy = updates.MatchStrategy;

      if (!(await em.Save())) {
        const msg = em.LatestResult?.CompleteMessage || 'Failed to update entity map rules.';
        return { Success: false, ErrorMessage: msg, ErrorCode: DetectIntegrationErrorCode(msg) };
      }
      return { Success: true, Data: em };
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to update entity map rules.');
      return { Success: false, ErrorMessage: msg, ErrorCode: DetectIntegrationErrorCode(msg) };
    }
  }

  async ResetWatermark(watermarkID: string): Promise<IntegrationOperationResult> {
    try {
      const md = this.Provider;
      const wm = await md.GetEntityObject<MJCompanyIntegrationSyncWatermarkEntity>('MJ: Company Integration Sync Watermarks');
      if (!(await wm.Load(watermarkID))) {
        return { Success: false, ErrorMessage: wm.LatestResult?.CompleteMessage || 'Watermark not found.' };
      }
      if (!(await wm.Delete())) {
        return { Success: false, ErrorMessage: wm.LatestResult?.CompleteMessage || 'Failed to reset watermark.' };
      }
      return { Success: true };
    } catch (err) {
      return { Success: false, ErrorMessage: ExtractErrorMessage(err, 'Failed to reset watermark.') };
    }
  }

  // --- Field Map CRUD ---

  async CreateFieldMap(params: {
    EntityMapID: string;
    SourceFieldName: string;
    SourceFieldLabel?: string;
    DestinationFieldName: string;
    DestinationFieldLabel?: string;
    IsKeyField?: boolean;
    IsRequired?: boolean;
    Direction?: 'SourceToDest' | 'DestToSource' | 'Both';
    TransformPipeline?: string | null;
    Priority?: number;
  }): Promise<MJCompanyIntegrationFieldMapEntity | null> {
    const md = this.Provider;
    const fm = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>('MJ: Company Integration Field Maps');
    fm.NewRecord();
    fm.EntityMapID = params.EntityMapID;
    fm.SourceFieldName = params.SourceFieldName;
    if (params.SourceFieldLabel) fm.SourceFieldLabel = params.SourceFieldLabel;
    fm.DestinationFieldName = params.DestinationFieldName;
    if (params.DestinationFieldLabel) fm.DestinationFieldLabel = params.DestinationFieldLabel;
    fm.IsKeyField = params.IsKeyField ?? false;
    fm.IsRequired = params.IsRequired ?? false;
    fm.Direction = params.Direction ?? 'SourceToDest';
    if (params.TransformPipeline !== undefined) fm.TransformPipeline = params.TransformPipeline;
    fm.Status = 'Active';
    fm.Priority = params.Priority ?? 0;

    const saved = await fm.Save();
    if (!saved) {
      const msg = fm.LatestResult?.CompleteMessage || 'Failed to create field map.';
      this.LastErrorMessage = msg;
      console.error('[IntegrationDataService] Failed to create field map:', msg);
      return null;
    }
    this.LastErrorMessage = null;
    return fm;
  }

  async DeleteFieldMap(fieldMapID: string): Promise<boolean> {
    const md = this.Provider;
    const fm = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>('MJ: Company Integration Field Maps');
    if (!(await fm.Load(fieldMapID))) {
      this.LastErrorMessage = fm.LatestResult?.CompleteMessage || `Field map ${fieldMapID} could not be loaded.`;
      return false;
    }
    const deleted = await fm.Delete();
    if (!deleted) {
      this.LastErrorMessage = fm.LatestResult?.CompleteMessage || 'Failed to delete field map.';
      return false;
    }
    this.LastErrorMessage = null;
    return true;
  }

  async UpdateFieldMap(fieldMapID: string, updates: {
    SourceFieldName?: string;
    DestinationFieldName?: string;
    IsKeyField?: boolean;
    IsRequired?: boolean;
    Direction?: 'SourceToDest' | 'DestToSource' | 'Both';
    Status?: 'Active' | 'Inactive';
    TransformPipeline?: string | null;
  }): Promise<boolean> {
    const md = this.Provider;
    const fm = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>('MJ: Company Integration Field Maps');
    if (!(await fm.Load(fieldMapID))) {
      this.LastErrorMessage = fm.LatestResult?.CompleteMessage || `Field map ${fieldMapID} could not be loaded.`;
      return false;
    }
    if (updates.SourceFieldName !== undefined) fm.SourceFieldName = updates.SourceFieldName;
    if (updates.DestinationFieldName !== undefined) fm.DestinationFieldName = updates.DestinationFieldName;
    if (updates.IsKeyField !== undefined) fm.IsKeyField = updates.IsKeyField;
    if (updates.IsRequired !== undefined) fm.IsRequired = updates.IsRequired;
    if (updates.Direction !== undefined) fm.Direction = updates.Direction;
    if (updates.Status !== undefined) fm.Status = updates.Status;
    if (updates.TransformPipeline !== undefined) fm.TransformPipeline = updates.TransformPipeline;
    const saved = await fm.Save();
    if (!saved) {
      this.LastErrorMessage = fm.LatestResult?.CompleteMessage || 'Failed to save field map.';
      return false;
    }
    this.LastErrorMessage = null;
    return true;
  }

  /** Load available MJ entities for mapping target selection */
  async LoadMJEntities(_provider?: IRunViewProvider | null): Promise<Array<{ ID: string; Name: string }>> {
    const md = this.Provider;
    return md.Entities
      .map(e => ({ ID: e.ID, Name: e.Name }))
      .sort((a, b) => a.Name.localeCompare(b.Name));
  }

  /** Load entity fields for a given entity (for field mapping destination picker) */
  async LoadEntityFields(entityID: string, _provider?: IRunViewProvider | null): Promise<Array<{ ID: string; Name: string; Type: string; IsRequired: boolean }>> {
    const md = this.Provider;
    const entity = md.Entities.find(e => UUIDsEqual(e.ID, entityID));
    if (!entity) return [];
    return entity.Fields
      .sort((a, b) => a.Sequence - b.Sequence)
      .map(f => ({ ID: f.ID, Name: f.Name, Type: f.Type, IsRequired: !f.AllowsNull }));
  }

  // --- Discovery (via GraphQL) ---

  /** Discover external objects available for a company integration */
  async DiscoverObjects(companyIntegrationID: string): Promise<DiscoveryResult<DiscoveredObjectResult[]>> {
    const client = this.getIntegrationClient();
    return client.DiscoverObjects(companyIntegrationID);
  }

  /** Discover fields on a specific external object */
  async DiscoverFields(companyIntegrationID: string, objectName: string): Promise<DiscoveryResult<DiscoveredFieldResult[]>> {
    const client = this.getIntegrationClient();
    return client.DiscoverFields(companyIntegrationID, objectName);
  }

  /** Generate DDL preview for creating tables from discovered objects */
  async SchemaPreview(
    companyIntegrationID: string,
    objects: SchemaPreviewObjectInput[],
    platform: string = 'sqlserver'
  ): Promise<SchemaPreviewResult> {
    const client = this.getIntegrationClient();
    return client.SchemaPreview(companyIntegrationID, objects, platform);
  }

  /** Execute the full RSU pipeline for an integration entity map */
  async RunSchemaPipeline(
    companyIntegrationID: string,
    entityMap: EntityMapRow
  ): Promise<{ Success: boolean; Message?: string }> {
    const md = this.Provider;
    const entityInfo = md.Entities.find(e => UUIDsEqual(e.ID, entityMap.EntityID));
    if (!entityInfo) {
      return { Success: false, Message: `Entity not found for ID ${entityMap.EntityID}` };
    }

    const objects: SchemaPreviewObjectInput[] = [{
      SourceObjectName: entityMap.ExternalObjectName,
      SchemaName: entityInfo.SchemaName,
      TableName: entityInfo.BaseTable,
      EntityName: entityInfo.Name
    }];

    const client = this.getIntegrationClient();
    const result = await client.ApplySchema(companyIntegrationID, objects);
    return { Success: result.Success, Message: result.Message };
  }

  /** Execute the RSU pipeline for new entity maps — introspects, generates DDL, runs full pipeline */
  async ApplySchemaForNewMaps(
    companyIntegrationID: string,
    objects: SchemaPreviewObjectInput[]
  ): Promise<{ Success: boolean; Message: string }> {
    const client = this.getIntegrationClient();
    const result = await client.ApplySchema(companyIntegrationID, objects);
    return { Success: result.Success, Message: result.Message ?? '' };
  }

  /** Batch apply schema for multiple connectors — one RSU pipeline run */
  async ApplySchemaBatch(
    items: Array<{ CompanyIntegrationID: string; Objects: SchemaPreviewObjectInput[] }>
  ): Promise<{
    Success: boolean;
    Message: string;
    Items?: Array<{ CompanyIntegrationID: string; Success: boolean; Message: string; Warnings?: string[] }>;
    Steps?: Array<{ Name: string; Status: string; DurationMs: number; Message: string }>;
    GitCommitSuccess?: boolean;
    APIRestarted?: boolean;
  }> {
    const client = this.getIntegrationClient();
    return client.ApplySchemaBatch(items);
  }

  /** Batch Apply All: schema + entity maps + field maps + sync via IntegrationApplyAllBatch */
  async ApplyAllBatch(
    companyIntegrationID: string,
    sourceObjects: SourceObjectSelectionInput[]
  ): Promise<ApplyAllResult> {
    const client = this.getIntegrationClient();
    return client.ApplyAllBatch([{ CompanyIntegrationID: companyIntegrationID, SourceObjects: sourceObjects }]);
  }

  /**
   * Lists every source object the external system exposes — thin catalog for
   * the picker. No per-object describe; that runs later in ApplyAllBatch.
   */
  async ListSourceObjects(companyIntegrationID: string): Promise<DiscoveryResult<SourceObjectListItem[]>> {
    const client = this.getIntegrationClient();
    return client.ListSourceObjects(companyIntegrationID);
  }

  /** Full automatic "Apply All" flow: pipeline + entity maps + field maps + sync */
  async ApplyAll(
    companyIntegrationID: string,
    sourceObjectNames: string[]
  ): Promise<ApplyAllResult> {
    const client = this.getIntegrationClient();
    return client.ApplyAll(companyIntegrationID, sourceObjectNames);
  }

  /** Start a sync for a company integration */
  async StartSync(companyIntegrationID: string): Promise<{ Success: boolean; Message: string; RunID?: string }> {
    const client = this.getIntegrationClient();
    return client.StartSync(companyIntegrationID);
  }

  /** Get the connector's default configuration for quick setup */
  async GetDefaultConfig(companyIntegrationID: string): Promise<DefaultConfigResult> {
    const client = this.getIntegrationClient();
    return client.GetDefaultConfig(companyIntegrationID);
  }

  /** Test connection to the external system */
  async TestConnection(companyIntegrationID: string): Promise<ConnectionTestGraphQLResult> {
    const client = this.getIntegrationClient();
    return client.TestConnection(companyIntegrationID);
  }

  /** Preview source data from the external system via connector's FetchChanges */
  async PreviewSourceData(
    companyIntegrationID: string,
    objectName: string,
    limit: number = 5
  ): Promise<Array<Record<string, string | number | boolean | null>>> {
    const client = this.getIntegrationClient();
    const result = await client.PreviewData(companyIntegrationID, objectName, limit);
    if (!result.Success || !result.Records) {
      console.warn('[IntegrationDataService] PreviewSourceData failed:', result.Message);
      return [];
    }
    return result.Records.map(r => {
      try {
        return JSON.parse(r.Data) as Record<string, string | number | boolean | null>;
      } catch {
        return { _raw: r.Data } as Record<string, string | number | boolean | null>;
      }
    });
  }

  /** Preview destination data by loading a few records from the target entity */
  async PreviewDestinationData(
    entityID: string,
    limit: number = 5,
    provider?: IRunViewProvider | null
  ): Promise<Array<Record<string, string | number | boolean | null>>> {
    const md = this.Provider;
    const entityInfo = md.Entities.find(e => UUIDsEqual(e.ID, entityID));
    if (!entityInfo) return [];

    // Load first N fields (skip internal __mj fields) to keep preview compact
    const fields = entityInfo.Fields
      .filter(f => !f.Name.startsWith('__mj'))
      .slice(0, 8)
      .map(f => f.Name);

    const rv = this.createRunView(provider);
    const result = await rv.RunView<Record<string, string | number | boolean | null>>({
      EntityName: entityInfo.Name,
      ExtraFilter: '',
      OrderBy: `${fields[0]} ASC`,
      MaxRows: limit,
      Fields: fields,
      ResultType: 'simple'
    });
    return result.Results;
  }

  /** Get a count of records in the destination MJ entity */
  async GetDestinationRecordCount(
    entityID: string,
    provider?: IRunViewProvider | null
  ): Promise<number> {
    const md = this.Provider;
    const entityInfo = md.Entities.find(e => UUIDsEqual(e.ID, entityID));
    if (!entityInfo) return 0;

    const rv = this.createRunView(provider);
    const result = await rv.RunView<{ TotalCount: number }>({
      EntityName: entityInfo.Name,
      ExtraFilter: '',
      Fields: entityInfo.PrimaryKeys.map(pk => pk.Name),
      ResultType: 'simple'
    });
    return result.TotalRowCount ?? result.Results.length;
  }

  /** Get the most recent run that touched a given entity */
  async GetLastSyncForEntity(
    companyIntegrationID: string,
    entityID: string,
    provider?: IRunViewProvider | null
  ): Promise<{ StartedAt: Date | string | null; EndedAt: Date | string | null; Status: string; TotalRecords: number } | null> {
    if (!IsValidUUID(companyIntegrationID) || !IsValidUUID(entityID)) return null;
    const rv = this.createRunView(provider);
    // Get runs for this integration, most recent first
    const runsResult = await rv.RunView<IntegrationRunRow>({
      EntityName: 'MJ: Company Integration Runs',
      ExtraFilter: `CompanyIntegrationID='${companyIntegrationID.trim()}'`,
      OrderBy: 'StartedAt DESC',
      MaxRows: 5,
      Fields: ['ID', 'CompanyIntegrationID', 'StartedAt', 'EndedAt', 'TotalRecords', 'Status'],
      ResultType: 'simple'
    });
    if (runsResult.Results.length === 0) return null;
    await this.EnrichInProgressRuns(runsResult.Results, provider);

    // Check each run's details to find one that touched this entity
    for (const run of runsResult.Results) {
      const detailResult = await rv.RunView<{ EntityID: string }>({
        EntityName: 'MJ: Company Integration Run Details',
        ExtraFilter: `CompanyIntegrationRunID='${run.ID}' AND EntityID='${entityID}'`,
        MaxRows: 1,
        SkipTotalRowCount: true,
        Fields: ['EntityID'],
        ResultType: 'simple'
      });
      if (detailResult.Results.length > 0) {
        return {
          StartedAt: run.StartedAt,
          EndedAt: run.EndedAt,
          Status: run.Status,
          TotalRecords: this.ResolveEffectiveTotalRecords(run)
        };
      }
    }
    // No run touched this entity — return the most recent run anyway as context
    const latest = runsResult.Results[0];
    return {
      StartedAt: latest.StartedAt,
      EndedAt: latest.EndedAt,
      Status: latest.Status,
      TotalRecords: this.ResolveEffectiveTotalRecords(latest)
    };
  }

  /** Run a directional sync directly via the GraphQL StartSync mutation. */
  async StartSyncWithDirection(
    companyIntegrationID: string,
    fullSync: boolean,
    syncDirection: 'Pull' | 'Push' | 'Bidirectional',
    entityMapIDs?: string[]
  ): Promise<{ Success: boolean; Message: string; RunID?: string }> {
    const client = this.getIntegrationClient();
    return client.StartSync(companyIntegrationID, undefined, fullSync, syncDirection, entityMapIDs);
  }

  /** Enqueue a durable worker-mode sync job. */
  async EnqueueSync(
    companyIntegrationID: string,
    fullSync = false,
    syncDirection?: 'Pull' | 'Push' | 'Bidirectional',
    entityMapIDs?: string[]
  ): Promise<{ Success: boolean; Message: string; RunID?: string }> {
    const client = this.getIntegrationClient();
    return client.EnqueueSync(companyIntegrationID, fullSync, entityMapIDs, syncDirection);
  }

  /** Request cross-process cancellation of an in-flight sync run. */
  async CancelSync(companyIntegrationID: string): Promise<IntegrationOperationResult> {
    const res = await this.getIntegrationClient().CancelSync(companyIntegrationID);
    return res.Success
      ? { Success: true }
      : { Success: false, ErrorMessage: res.Message, ErrorCode: DetectIntegrationErrorCode(res.Message) };
  }

  /** Probe unsaved credentials before creating a CompanyIntegration record. */
  async ProbeCredentials(integrationID: string, credentialValues: string): Promise<ConnectionTestGraphQLResult> {
    return this.getIntegrationClient().ProbeCredentials(integrationID, credentialValues);
  }

  /** Safely deactivate a connection, pausing schedules and signalling cancel for in-flight runs. */
  async DeactivateConnection(companyIntegrationID: string): Promise<DeactivateConnectionResult> {
    return this.getIntegrationClient().DeactivateConnection(companyIntegrationID);
  }

  /** Reactivate a paused connection and restore schedules paused by deactivation. */
  async ReactivateConnection(companyIntegrationID: string): Promise<IntegrationOperationResult> {
    const res = await this.getIntegrationClient().ReactivateConnection(companyIntegrationID, false, false);
    return res.Success
      ? { Success: true }
      : { Success: false, ErrorMessage: res.Message, ErrorCode: DetectIntegrationErrorCode(res.Message) };
  }

  /** List scheduled jobs (sync and discovery) for a connection. */
  async ListIntegrationSchedules(companyIntegrationID: string): Promise<ListSchedulesResult> {
    return this.getIntegrationClient().ListSchedules(companyIntegrationID);
  }

  /** Create a sync or discovery scheduled job via GraphQL. */
  async CreateIntegrationSchedule(input: {
    CompanyIntegrationID: string;
    Name: string;
    CronExpression: string;
    Timezone?: string;
    Description?: string;
    SyncDirection?: 'Pull' | 'Push' | 'Bidirectional';
    FullSync?: boolean;
    JobKind?: 'sync' | 'discovery';
    DeactivateAbsent?: boolean;
  }): Promise<IntegrationOperationResult<string>> {
    const res = await this.getIntegrationClient().CreateSchedule(input);
    return res.Success
      ? { Success: true, Data: res.ScheduledJobID }
      : { Success: false, ErrorMessage: res.Message, ErrorCode: DetectIntegrationErrorCode(res.Message) };
  }

  /** Update an integration scheduled job via GraphQL. */
  async UpdateIntegrationSchedule(
    scheduledJobID: string,
    cronExpression?: string,
    timezone?: string,
    name?: string
  ): Promise<IntegrationOperationResult> {
    const res = await this.getIntegrationClient().UpdateSchedule(scheduledJobID, cronExpression, timezone, name);
    return res.Success
      ? { Success: true }
      : { Success: false, ErrorMessage: res.Message, ErrorCode: DetectIntegrationErrorCode(res.Message) };
  }

  /** Enable or pause an integration scheduled job via GraphQL. */
  async ToggleIntegrationSchedule(scheduledJobID: string, enabled: boolean): Promise<IntegrationOperationResult> {
    const res = await this.getIntegrationClient().ToggleSchedule(scheduledJobID, enabled);
    return res.Success
      ? { Success: true }
      : { Success: false, ErrorMessage: res.Message, ErrorCode: DetectIntegrationErrorCode(res.Message) };
  }

  /** Delete an integration scheduled job via GraphQL. */
  async DeleteIntegrationSchedule(scheduledJobID: string, companyIntegrationID?: string): Promise<IntegrationOperationResult> {
    const res = await this.getIntegrationClient().DeleteSchedule(scheduledJobID, companyIntegrationID);
    return res.Success
      ? { Success: true }
      : { Success: false, ErrorMessage: res.Message, ErrorCode: DetectIntegrationErrorCode(res.Message) };
  }

  /** Query server-derived active operations (sync, RSU, discovery, maintenance). */
  async GetActiveOperations(companyIntegrationID: string): Promise<ActiveOperationsResult> {
    return this.getIntegrationClient().GetActiveOperations(companyIntegrationID);
  }

  /** Query paginated sync history for a connection. */
  async GetSyncHistoryPage(companyIntegrationID: string, limit = 25, offset = 0): Promise<SyncHistoryPageResult> {
    return this.getIntegrationClient().GetSyncHistory(companyIntegrationID, limit, offset);
  }

  /** List durable multi-kind integration runs (SyncRun, RSU, Discovery, ConnectorCreation). */
  async ListDurableRuns(options?: {
    companyIntegrationID?: string;
    runKind?: string;
    inFlightOnly?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<IntegrationListRunsResult> {
    return this.getIntegrationClient().ListRuns(options);
  }

  /** Tail incremental structured events for a durable run artifact. */
  async TailRunEvents(runID: string, sinceSeq = 0): Promise<IntegrationTailRunEventsResult> {
    return this.getIntegrationClient().TailRunEvents(runID, sinceSeq);
  }

  /** Load HTTP API logs recorded for a specific sync run. */
  async LoadRunAPILogs(runID: string, provider?: IRunViewProvider | null): Promise<RunAPILogRow[]> {
    if (!IsValidUUID(runID)) return [];
    const rv = this.createRunView(provider);
    const result = await rv.RunView<RunAPILogRow>({
      EntityName: 'MJ: Company Integration Run API Logs',
      ExtraFilter: `CompanyIntegrationRunID='${runID.trim()}'`,
      OrderBy: 'ExecutedAt DESC',
      MaxRows: 100,
      Fields: ['ID', 'CompanyIntegrationRunID', 'ExecutedAt', 'IsSuccess', 'RequestMethod', 'URL', 'Parameters'],
      ResultType: 'simple'
    });
    if (!result.Success) {
      throw new Error(result.ErrorMessage || 'Failed to load API logs.');
    }
    return result.Results;
  }

  /** Fetch typed sync tuning configuration for a connection. */
  async GetSyncConfig(companyIntegrationID: string): Promise<IntegrationSyncConfigResult> {
    return this.getIntegrationClient().GetSyncConfig(companyIntegrationID);
  }

  /** Save typed sync tuning configuration for a connection. */
  async SetSyncConfig(companyIntegrationID: string, config: IntegrationSyncConfigInput): Promise<IntegrationSyncConfigResult> {
    return this.getIntegrationClient().SetSyncConfig(companyIntegrationID, config);
  }

  /** Fetch connector-declared dynamic settings schema. */
  async GetConnectorSettingsSchema(companyIntegrationID: string): Promise<ConnectorSettingsSchemaResult> {
    return this.getIntegrationClient().GetConnectorSettingsSchema(companyIntegrationID);
  }

  /** Fetch connector CRUD capabilities. */
  async GetConnectorCapabilities(companyIntegrationID: string): Promise<ConnectorCapabilitiesResult> {
    return this.getIntegrationClient().GetConnectorCapabilities(companyIntegrationID);
  }

  /** List custom overflow column candidates awaiting user promotion. */
  async ListCustomColumnCandidates(companyIntegrationID: string, entityName?: string): Promise<CustomColumnCandidatesResult> {
    return this.getIntegrationClient().ListCustomColumnCandidates(companyIntegrationID, entityName);
  }

  /** Promote user-accepted custom overflow columns to real SQL columns. */
  async PromoteCustomColumns(companyIntegrationID: string, entityNames?: string[]): Promise<PromoteCustomColumnsResult> {
    return this.getIntegrationClient().PromoteCustomColumns(companyIntegrationID, entityNames);
  }

  /** Generate strongly-typed MJ Actions for an integration object/verb. */
  async GenerateIntegrationAction(
    integrationName: string,
    objectName: string,
    verb?: 'Get' | 'Create' | 'Update' | 'Delete' | 'Search' | 'List'
  ): Promise<IntegrationGenerateActionResultOutput> {
    return this.getIntegrationClient().GenerateAction(integrationName, objectName, verb);
  }

  /** Start a detached async schema discovery run. */
  async StartSchemaRefresh(companyIntegrationID: string, universalPKConvention?: string): Promise<StartSchemaRefreshResult> {
    return this.getIntegrationClient().StartSchemaRefresh(companyIntegrationID, universalPKConvention);
  }

  /** Run widen-only schema evolution for a connection. */
  async RunSchemaEvolution(
    companyIntegrationID: string,
    options?: {
      platform?: string;
      autoEnableNewObjects?: boolean;
      autoEnableNewColumns?: boolean;
      deactivateAbsent?: boolean;
      cascadeRemoveDependents?: boolean;
      acceptCustomColumns?: string[];
    }
  ): Promise<SchemaEvolutionResult> {
    return this.getIntegrationClient().SchemaEvolution(companyIntegrationID, options);
  }

  /** Run an integration sync via the "Run Integration Sync" action */
  async RunSync(companyIntegrationID: string, fullSync = false): Promise<{ Success: boolean; Message: string }> {
    const actionID = await this.lookupActionID('Run Integration Sync');
    if (!actionID) {
      return {
        Success: false,
        Message: 'Action "Run Integration Sync" not found. Ensure the action is registered.'
      };
    }

    const provider = this.Provider as unknown as GraphQLDataProvider;
    const actionClient = new GraphQLActionClient(provider);
    const params = [
      { Name: 'CompanyIntegrationID', Value: companyIntegrationID, Type: 'Input' as const },
      { Name: 'FullSync', Value: fullSync ? 'true' : 'false', Type: 'Input' as const },
    ];
    const result = await actionClient.RunAction(actionID, params);
    return { Success: result.Success, Message: result.Message ?? '' };
  }

  /** Preview flat-file sheets and request AI/saved-layout column mappings via "Preview Flat File Import". */
  async PreviewFlatFileImport(
    request: FlatFilePreviewActionRequest,
    provider?: IMetadataProvider | null
  ): Promise<FlatFilePreviewActionOutcome> {
    const effective = provider ?? this.Provider;
    if (!(effective instanceof GraphQLDataProvider)) {
      return {
        Success: false,
        Message: 'AI mapping preview requires an active GraphQLDataProvider session.',
        MatchedSavedLayout: null,
        Suggestions: [],
      };
    }
    const actionID = await this.lookupActionID('Preview Flat File Import', effective);
    if (!actionID) {
      return {
        Success: false,
        Message: 'Action "Preview Flat File Import" not found. Ensure integration action metadata is synced.',
        MatchedSavedLayout: null,
        Suggestions: [],
      };
    }
    const actionClient = new GraphQLActionClient(effective);
    const result = await actionClient.RunAction(actionID, BuildFlatFilePreviewActionParams(request));
    return ParseFlatFilePreviewActionResult(result.Success, result.Message, result.Result);
  }

  /** Execute or dry-run a multi-entity flat-file import via the "Run Flat File Import" action. */
  async RunFlatFileImport(
    request: FlatFileRunActionRequest,
    provider?: IMetadataProvider | null
  ): Promise<FlatFileImportExecutionOutcome> {
    const effective = provider ?? this.Provider;
    if (!(effective instanceof GraphQLDataProvider)) {
      return BuildFailedFlatFileImportOutcome('Flat file import requires an active GraphQLDataProvider session.');
    }
    const actionID = await this.lookupActionID('Run Flat File Import', effective);
    if (!actionID) {
      return BuildFailedFlatFileImportOutcome('Action "Run Flat File Import" not found. Ensure the action metadata is synced.');
    }
    const actionClient = new GraphQLActionClient(effective);
    const result = await actionClient.RunAction(actionID, BuildFlatFileRunActionParams(request));
    return ParseFlatFileActionResult(result.Success, result.Message, result.Result);
  }

  /** Load schedule data for all company integrations (includes new scheduling fields) */
  async LoadSchedules(_provider?: IRunViewProvider | null): Promise<MJCompanyIntegrationEntity[]> {
    await IntegrationEngineBase.Instance.Config(false);
    return IntegrationEngineBase.Instance.CompanyIntegrations;
  }

  /** Load sync watermarks for a specific company integration's entity maps */
  async LoadWatermarks(companyIntegrationID: string, _provider?: IRunViewProvider | null): Promise<MJCompanyIntegrationSyncWatermarkEntity[]> {
    await IntegrationEngineBase.Instance.Config(false);
    const entityMaps = IntegrationEngineBase.Instance.GetEntityMapsForCompanyIntegration(companyIntegrationID);
    if (entityMaps.length === 0) return [];

    const mapIDSet = new Set(entityMaps.map(em => em.ID.toLowerCase()));
    return IntegrationEngineBase.Instance.Watermarks.filter(w => mapIDSet.has(w.EntityMapID.toLowerCase()));
  }

  /**
   * Auto-map all entities in a given schema to a company integration.
   * For each entity in the schema that doesn't already have an entity map,
   * creates an entity map (ExternalObjectName = BaseTable) and 1:1 field maps
   * for every non-system column. Returns the count of maps created.
   */
  async AutoMapSchema(
    companyIntegrationID: string,
    schemaName: string,
    direction: 'Pull' | 'Push' | 'Bidirectional' = 'Pull'
  ): Promise<{ EntityMapsCreated: number; FieldMapsCreated: number; Errors: string[] }> {
    const md = this.Provider;
    const errors: string[] = [];

    // Get entities in the target schema
    const schemaEntities = md.Entities.filter(
      e => e.SchemaName.toLowerCase() === schemaName.toLowerCase()
    );
    if (schemaEntities.length === 0) {
      return { EntityMapsCreated: 0, FieldMapsCreated: 0, Errors: [`No entities found in schema "${schemaName}"`] };
    }

    // Load existing entity maps to avoid duplicates
    const existingMaps = await this.LoadEntityMaps(companyIntegrationID);
    const existingEntityIDs = new Set(existingMaps.map(m => m.ID.toLowerCase()));

    // Build a set of entity IDs that already have maps (by EntityID)
    const mappedEntityIDs = new Set<string>();
    for (const em of existingMaps) {
      mappedEntityIDs.add((em as unknown as { EntityID: string }).EntityID?.toLowerCase() ?? '');
    }
    // Also load full map data to check EntityID
    const engine = IntegrationEngineBase.Instance;
    await engine.Config(false);
    const allMaps = engine.GetEntityMapsForCompanyIntegration(companyIntegrationID);
    for (const em of allMaps) {
      mappedEntityIDs.add(em.EntityID.toLowerCase());
    }

    let entityMapsCreated = 0;
    let fieldMapsCreated = 0;

    for (const entity of schemaEntities) {
      // Skip if already mapped
      if (mappedEntityIDs.has(entity.ID.toLowerCase())) continue;

      // Create entity map
      const entityMap = await this.CreateEntityMap({
        CompanyIntegrationID: companyIntegrationID,
        ExternalObjectName: entity.BaseTable,
        EntityID: entity.ID,
        SyncDirection: direction
      });

      if (!entityMap) {
        errors.push(`Failed to create entity map for ${entity.Name}`);
        continue;
      }
      entityMapsCreated++;

      // Create 1:1 field maps for all non-system fields
      const fields = entity.Fields.filter(
        f => !f.Name.startsWith('__mj')
      );

      for (const field of fields) {
        const isKey = field.Name.toLowerCase() === 'uuid' || field.IsPrimaryKey;
        const fm = await this.CreateFieldMap({
          EntityMapID: entityMap.ID,
          SourceFieldName: field.Name,
          DestinationFieldName: field.Name,
          IsKeyField: isKey,
          IsRequired: isKey,
          Direction: direction === 'Bidirectional' ? 'Both' : 'SourceToDest'
        });
        if (fm) {
          fieldMapsCreated++;
        } else {
          errors.push(`Failed to create field map for ${entity.Name}.${field.Name}`);
        }
      }
    }

    return { EntityMapsCreated: entityMapsCreated, FieldMapsCreated: fieldMapsCreated, Errors: errors };
  }

  /** Load available schemas (for auto-map schema picker) */
  LoadSchemas(): string[] {
    const md = this.Provider;
    const schemas = new Set<string>();
    for (const entity of md.Entities) {
      if (entity.SchemaName) schemas.add(entity.SchemaName);
    }
    return Array.from(schemas).sort();
  }

  /** Load entity map count per company integration (used by Overview cards) */
  async LoadEntityMapCounts(_provider?: IRunViewProvider | null): Promise<Map<string, number>> {
    await IntegrationEngineBase.Instance.Config(false);
    const counts = new Map<string, number>();
    for (const em of IntegrationEngineBase.Instance.EntityMaps) {
      if (em.SyncEnabled) {
        const key = em.CompanyIntegrationID.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }

  private readonly actionIdCacheByProvider = new WeakMap<IMetadataProvider, Map<string, string>>();

  private async lookupActionID(actionName: string, provider?: IMetadataProvider | null): Promise<string | null> {
    const effective = provider ?? this.Provider;
    const key = actionName.toLowerCase();
    const cached = this.actionIdCacheByProvider.get(effective)?.get(key);
    if (cached) {
      return cached;
    }
    const rv = RunView.FromMetadataProvider(effective);
    const escaped = EscapeSQLString(actionName);
    const result = await rv.RunView<{ ID: string }>({
      EntityName: 'MJ: Actions',
      ExtraFilter: `Name='${escaped}' AND Status='Active'`,
      Fields: ['ID'],
      MaxRows: 1,
      SkipTotalRowCount: true,
      ResultType: 'simple'
    });
    const foundID = result.Success && result.Results && result.Results.length > 0 ? result.Results[0].ID : null;
    if (foundID) {
      let providerCache = this.actionIdCacheByProvider.get(effective);
      if (!providerCache) {
        providerCache = new Map<string, string>();
        this.actionIdCacheByProvider.set(effective, providerCache);
      }
      providerCache.set(key, foundID);
    }
    return foundID;
  }

  private getIntegrationClient(): GraphQLIntegrationClient {
    const provider = this.Provider as unknown as GraphQLDataProvider;
    return new GraphQLIntegrationClient(provider);
  }

  private createRunView(provider?: IRunViewProvider | null): RunView {
    return new RunView((provider ?? this.Provider) as IRunViewProvider);
  }

  private buildSummary(
    integration: MJCompanyIntegrationEntity,
    allRuns: IntegrationRunRow[],
    sourceTypes: MJIntegrationSourceTypeEntity[],
    integrationDefs: MJIntegrationEntity[]
  ): IntegrationSummary {
    const integrationRuns = allRuns.filter(r => UUIDsEqual(r.CompanyIntegrationID, integration.ID));
    const latestRun = integrationRuns.length > 0 ? integrationRuns[0] : null;
    const recentRuns = integrationRuns.slice(0, 5);
    const statusColor = this.computeStatusColor(latestRun, integration.IsActive);
    const relativeTime = this.computeRelativeTime(latestRun?.StartedAt ?? null);
    const totalRecordsSyncedToday = this.computeRecordsSyncedToday(integrationRuns);
    const totalErrors = integrationRuns.filter(r => r.Status === 'Failed').length;
    const durationMs = this.computeDuration(latestRun);
    const sourceType = this.resolveSourceType(integration, sourceTypes);
    const integrationName = integration.Integration ?? '';
    const def = integrationDefs.find(d => d.Name === integrationName);
    const icon = def?.Icon ?? null;

    return {
      Integration: integration,
      SourceType: sourceType,
      Icon: icon,
      LatestRun: latestRun,
      RecentRuns: recentRuns,
      StatusColor: statusColor,
      RelativeTime: relativeTime,
      TotalRecordsSyncedToday: totalRecordsSyncedToday,
      TotalErrors: totalErrors,
      DurationMs: durationMs
    };
  }

  private resolveSourceType(
    integration: MJCompanyIntegrationEntity,
    sourceTypes: MJIntegrationSourceTypeEntity[]
  ): MJIntegrationSourceTypeEntity | null {
    if (!integration.SourceTypeID) return null;
    return sourceTypes.find(st => UUIDsEqual(st.ID, integration.SourceTypeID)) ?? null;
  }

  /**
   * Fetches ProgressJSON only for In Progress rows and merges it onto those rows by ID.
   * Terminal runs never download ProgressJSON, and zero extra queries run when no sync is active.
   */
  async EnrichInProgressRuns(runs: IntegrationRunRow[], provider?: IRunViewProvider | null): Promise<IntegrationRunRow[]> {
    const inProgress = runs.filter(r => r.Status === 'In Progress');
    if (inProgress.length === 0) return runs;

    const idList = inProgress.map(r => `'${r.ID.replace(/'/g, "''")}'`).join(',');
    const rv = this.createRunView(provider);
    const res = await rv.RunView<{ ID: string; ProgressJSON?: string | null }>({
      EntityName: 'MJ: Company Integration Runs',
      ExtraFilter: `Status='In Progress' AND ID IN (${idList})`,
      Fields: ['ID', 'ProgressJSON'],
      SkipTotalRowCount: true,
      ResultType: 'simple',
    });
    if (!res.Success || !res.Results?.length) return runs;

    const byID = new Map<string, string | null | undefined>();
    for (const row of res.Results) {
      byID.set(row.ID.toLowerCase(), row.ProgressJSON);
    }
    for (const run of inProgress) {
      const progressJSON = byID.get(run.ID.toLowerCase());
      if (progressJSON !== undefined) {
        run.ProgressJSON = progressJSON;
      }
    }
    return runs;
  }

  /**
   * Returns live RecordsProcessed from ProgressJSON for In Progress runs when
   * CompanyIntegrationRun.TotalRecords has not been finalized yet.
   */
  ResolveEffectiveTotalRecords(run: Pick<IntegrationRunRow, 'Status' | 'TotalRecords' | 'ProgressJSON'>): number {
    const stored = run.TotalRecords ?? 0;
    if (run.Status === 'In Progress' && run.ProgressJSON) {
      try {
        const parsed = JSON.parse(run.ProgressJSON) as { RecordsProcessed?: unknown };
        if (typeof parsed.RecordsProcessed === 'number' && Number.isFinite(parsed.RecordsProcessed)) {
          return Math.max(stored, parsed.RecordsProcessed);
        }
      } catch { /* fall back to stored TotalRecords */ }
    }
    return stored;
  }

  private buildActivityFeedItem(run: IntegrationRunRow): ActivityFeedItem {
    return {
      RunID: run.ID,
      CompanyIntegrationID: run.CompanyIntegrationID,
      IntegrationType: run.Integration,
      IntegrationName: run.Integration,
      Status: run.Status,
      StatusColor: this.runStatusColor(run),
      StartedAt: run.StartedAt,
      RelativeTime: this.computeRelativeTime(run.StartedAt),
      TotalRecords: this.ResolveEffectiveTotalRecords(run),
      RunByUser: run.RunByUser
    };
  }

  private runStatusColor(run: IntegrationRunRow): 'amber' | 'green' | 'red' | 'gray' {
    if (run.Status === 'Failed') return 'red';
    if (run.Status === 'Success') return 'green';
    // A cancelled run is neither healthy nor broken — someone stopped it on purpose. Red would
    // read as a defect to fix; amber would read as work still in flight. Neutral is the truth.
    if (run.Status === 'Cancelled') return 'gray';
    // 'Queued' / 'In Progress' / 'Pending' — work outstanding.
    return 'amber';
  }

  private computeRecordsSyncedToday(runs: IntegrationRunRow[]): number {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    return runs
      .filter(r => r.StartedAt && new Date(r.StartedAt) >= todayStart)
      .reduce((acc, r) => acc + this.ResolveEffectiveTotalRecords(r), 0);
  }

  private computeDuration(run: IntegrationRunRow | null): number | null {
    if (!run?.StartedAt || !run?.EndedAt) return null;
    return new Date(run.EndedAt).getTime() - new Date(run.StartedAt).getTime();
  }

  private aggregateDailyCounts(runs: IntegrationRunRow[], days: number): DailyRecordCount[] {
    const result: DailyRecordCount[] = [];
    const today = new Date();
    const useShortDate = days > 7;

    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(today);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split('T')[0];
      const label = useShortDate
        ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });

      const dayRuns = runs.filter(r => DateCellDayKey(r.StartedAt) === dateStr);
      const dayRecords = dayRuns
        .filter(r => r.Status !== 'Failed')
        .reduce((acc, r) => acc + this.ResolveEffectiveTotalRecords(r), 0);
      const failedRecords = dayRuns
        .filter(r => r.Status === 'Failed')
        .reduce((acc, r) => acc + Math.max(1, this.ResolveEffectiveTotalRecords(r)), 0);

      result.push({ Date: dateStr, Label: label, Records: dayRecords, FailedRecords: failedRecords });
    }
    return result;
  }

  private computeStatusColor(
    latestRun: IntegrationRunRow | null,
    isActive: boolean | null
  ): 'green' | 'amber' | 'red' | 'gray' {
    if (!isActive) return 'gray';
    if (!latestRun) return 'gray';
    if (latestRun.Status === 'Failed') return 'red';
    // 'Queued' belongs with the other work-outstanding states: a run waiting for a worker is
    // pending, not unknown. It was missing here only because the hand-copied union predated it.
    if (latestRun.Status === 'In Progress' || latestRun.Status === 'Pending' || latestRun.Status === 'Queued') return 'amber';
    if (latestRun.Status === 'Success') {
      return this.isStale(latestRun.StartedAt) ? 'amber' : 'green';
    }
    // 'Cancelled' lands here — deliberately neutral, same reasoning as runStatusColor.
    return 'gray';
  }

  private isStale(startedAt: Date | string | null): boolean {
    if (!startedAt) return true;
    const runDate = new Date(startedAt);
    const hoursAgo = (Date.now() - runDate.getTime()) / (1000 * 60 * 60);
    return hoursAgo > 24;
  }

  private computeRelativeTime(dateStr: Date | string | null): string {
    if (!dateStr) return 'Never run';
    const date = new Date(dateStr);
    const diffMs = Date.now() - date.getTime();
    const diffMinutes = Math.floor(diffMs / (1000 * 60));

    if (diffMinutes < 1) return 'Just now';
    if (diffMinutes < 60) return `${diffMinutes}m ago`;
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  }
}
