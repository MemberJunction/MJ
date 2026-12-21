import { Injectable } from '@angular/core';
import type { ActionParam } from '@memberjunction/actions-base';
import {
  Metadata,
  RunView,
  type IMetadataProvider,
  type IRunViewProvider,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { GraphQLActionClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
  IsRetryableFlatFileRunStatus,
  ParseFlatFileActionResult,
  ParseFlatFilePreviewActionResult,
  type FlatFileImportExecutionOutcome,
  type FlatFileIntegrationOption,
  type FlatFilePreviewActionOutcome,
  type FlatFilePreviewActionRequest,
  type FlatFileRecentRunSummary,
  type FlatFileRunActionRequest,
  type FlatFileRunStatusColor,
} from './flat-file-import.helpers';

const MILLIS_PER_MINUTE = 60_000; // Conversion constant for relative timestamps in run history.
const MINUTES_PER_HOUR = 60; // Conversion constant for relative hour formatting.
const HOURS_PER_DAY = 24; // Conversion constant for relative day formatting.

interface SimpleCompanyIntegrationRow {
  ID: string;
  Name?: string | null;
  Integration?: string | null;
  IsActive?: boolean | null;
  Configuration?: string | null;
}

interface SimpleCompanyIntegrationRunRow {
  ID: string;
  CompanyIntegrationID?: string | null;
  CompanyIntegration?: string | null;
  Integration?: string | null;
  Status?: string | null;
  TotalRecords?: number | null;
  StartedAt?: string | Date | null;
  RunByUser?: string | null;
}

interface SimpleRecordMapRow {
  EntityID?: string | null;
  ExternalSystemRecordID?: string | null;
}

interface SimpleActionRow {
  ID: string;
  Name: string;
}

/**
 * Self-contained L2 client service allowing `<mj-flat-file-import-wizard>` to load
 * `MJ: Company Integrations`, list past `MJ: Company Integration Runs`, request AI column
 * suggestions via `Preview Flat File Import`, and run imports via `Run Flat File Import`
 * inside any MemberJunction Angular application without depending on Explorer services.
 */
@Injectable({ providedIn: 'root' })
export class FlatFileImportClientService {
  private readonly actionIdCache = new Map<string, string>();

  public async LoadIntegrations(provider?: IMetadataProvider | null): Promise<FlatFileIntegrationOption[]> {
    const rv = new RunView(this.asRunViewProvider(provider));
    const res = await rv.RunView<SimpleCompanyIntegrationRow>({
      EntityName: 'MJ: Company Integrations',
      Fields: ['ID', 'Name', 'Integration', 'IsActive', 'Configuration'],
      OrderBy: 'Name ASC',
      ResultType: 'simple',
    });
    if (!res.Success || !res.Results) {
      return [];
    }
    return res.Results.map(row => ({
      ID: row.ID,
      Name: (row.Name ?? row.Integration ?? row.ID).trim(),
      IntegrationTypeName: row.Integration ?? null,
      IsActive: row.IsActive !== false,
      Configuration: row.Configuration ?? null,
    }));
  }

  public async LoadRecentRuns(
    limit: number,
    companyIntegrationID?: string | null,
    provider?: IMetadataProvider | null
  ): Promise<FlatFileRecentRunSummary[]> {
    const rv = new RunView(this.asRunViewProvider(provider));
    const filter = companyIntegrationID
      ? `CompanyIntegrationID='${EscapeSQLString(companyIntegrationID)}'`
      : '';
    const res = await rv.RunView<SimpleCompanyIntegrationRunRow>({
      EntityName: 'MJ: Company Integration Runs',
      Fields: ['ID', 'CompanyIntegrationID', 'CompanyIntegration', 'Integration', 'Status', 'TotalRecords', 'StartedAt', 'RunByUser'],
      ExtraFilter: filter,
      OrderBy: 'StartedAt DESC',
      MaxRows: limit,
      ResultType: 'simple',
    });
    if (!res.Success || !res.Results) {
      return [];
    }
    return res.Results.map(row => {
      const status = (row.Status ?? 'Unknown').trim();
      const integrationType = (row.Integration ?? '').trim().toLowerCase();
      const isFlatFile = !integrationType || integrationType.includes('flat file');
      return {
        RunID: row.ID,
        CompanyIntegrationID: row.CompanyIntegrationID ?? undefined,
        IntegrationName: (row.CompanyIntegration ?? row.Integration ?? 'Integration').trim(),
        Status: status,
        StatusColor: mapRunStatusToColor(status),
        TotalRecords: typeof row.TotalRecords === 'number' ? row.TotalRecords : 0,
        RelativeTime: formatRelativeTime(row.StartedAt),
        RunByUser: (row.RunByUser ?? 'System').trim(),
        CanRetry: isFlatFile && IsRetryableFlatFileRunStatus(status),
      };
    });
  }

  /**
   * Loads existing parent external keys from `MJ: Company Integration Record Maps` so
   * browser-side pre-flight validation recognizes parents already imported in earlier runs.
   */
  public async LoadExistingParentKeys(
    companyIntegrationID: string,
    entityNameByID: ReadonlyMap<string, string>,
    provider?: IMetadataProvider | null
  ): Promise<Map<string, Set<string>>> {
    const result = new Map<string, Set<string>>();
    if (!companyIntegrationID || entityNameByID.size === 0) {
      return result;
    }

    const rv = new RunView(this.asRunViewProvider(provider));
    const escapedCI = EscapeSQLString(companyIntegrationID);
    const idList = Array.from(entityNameByID.keys())
      .map(id => `'${EscapeSQLString(id)}'`)
      .join(',');
    const res = await rv.RunView<SimpleRecordMapRow>({
      EntityName: 'MJ: Company Integration Record Maps',
      Fields: ['EntityID', 'ExternalSystemRecordID'],
      ExtraFilter: `CompanyIntegrationID='${escapedCI}' AND EntityID IN (${idList})`,
      IgnoreMaxRows: true,
      ResultType: 'simple',
    });
    if (!res.Success) {
      throw new Error(
        `Failed to load existing parent record maps: ${res.ErrorMessage ?? 'unknown error'}`
      );
    }
    if (!res.Results) {
      return result;
    }

    const lowerMap = new Map<string, string>();
    for (const [id, name] of entityNameByID.entries()) {
      lowerMap.set(id.toLowerCase(), name);
    }
    for (const row of res.Results) {
      if (!row.EntityID || !row.ExternalSystemRecordID) continue;
      const entityName = lowerMap.get(row.EntityID.toLowerCase());
      if (!entityName) continue;
      const set = result.get(entityName) ?? new Set<string>();
      set.add(row.ExternalSystemRecordID.trim().toLowerCase());
      result.set(entityName, set);
    }
    return result;
  }

  public async PreviewFlatFileImport(
    request: FlatFilePreviewActionRequest,
    provider?: IMetadataProvider | null
  ): Promise<FlatFilePreviewActionOutcome> {
    const gqlProvider = this.resolveGraphQLProvider(provider);
    if (!gqlProvider) {
      return {
        Success: false,
        Message: 'AI mapping preview requires an active GraphQLDataProvider session.',
        MatchedSavedLayout: null,
        Suggestions: [],
      };
    }

    const actionID = await this.lookupActionID('Preview Flat File Import', gqlProvider);
    if (!actionID) {
      return {
        Success: false,
        Message: 'Action "Preview Flat File Import" not found. Ensure integration action metadata is synced.',
        MatchedSavedLayout: null,
        Suggestions: [],
      };
    }

    const params: ActionParam[] = [
      { Name: 'FilesJSON', Value: JSON.stringify(request.Files), Type: 'Input' },
      { Name: 'UseAiSuggestions', Value: request.UseAiSuggestions !== false ? 'true' : 'false', Type: 'Input' },
    ];
    if (request.CompanyIntegrationID) {
      params.push({ Name: 'CompanyIntegrationID', Value: request.CompanyIntegrationID, Type: 'Input' });
    }
    if (request.TargetEntityNames && request.TargetEntityNames.length > 0) {
      params.push({ Name: 'TargetEntityNames', Value: JSON.stringify(request.TargetEntityNames), Type: 'Input' });
    }

    const client = new GraphQLActionClient(gqlProvider);
    const result = await client.RunAction(actionID, params);
    return ParseFlatFilePreviewActionResult(result.Success, result.Message, result.Result);
  }

  public async RunFlatFileImport(
    request: FlatFileRunActionRequest,
    provider?: IMetadataProvider | null
  ): Promise<FlatFileImportExecutionOutcome> {
    const gqlProvider = this.resolveGraphQLProvider(provider);
    if (!gqlProvider) {
      return buildFailedOutcome('Flat file import requires an active GraphQLDataProvider session.');
    }

    const actionID = await this.lookupActionID('Run Flat File Import', gqlProvider);
    if (!actionID) {
      return buildFailedOutcome(
        'Action "Run Flat File Import" not found. Ensure the action metadata is synced.'
      );
    }

    const params: ActionParam[] = [
      { Name: 'CompanyIntegrationID', Value: request.CompanyIntegrationID, Type: 'Input' },
      { Name: 'FilesJSON', Value: JSON.stringify(request.Files), Type: 'Input' },
      { Name: 'MappingSpecJSON', Value: JSON.stringify(request.MappingSpec), Type: 'Input' },
      { Name: 'DryRunOnly', Value: request.DryRunOnly ? 'true' : 'false', Type: 'Input' },
      { Name: 'SaveLayoutForReuse', Value: request.SaveLayoutForReuse ? 'true' : 'false', Type: 'Input' },
    ];
    if (request.RetryOfRunID) {
      params.push({ Name: 'RetryOfRunID', Value: request.RetryOfRunID, Type: 'Input' });
    }

    const client = new GraphQLActionClient(gqlProvider);
    const result = await client.RunAction(actionID, params);
    return ParseFlatFileActionResult(result.Success, result.Message, result.Result);
  }

  private async lookupActionID(actionName: string, provider: IMetadataProvider): Promise<string | null> {
    const key = actionName.toLowerCase();
    const cached = this.actionIdCache.get(key);
    if (cached) {
      return cached;
    }

    const rv = new RunView(this.asRunViewProvider(provider));
    const escaped = EscapeSQLString(actionName);
    const res = await rv.RunView<SimpleActionRow>({
      EntityName: 'MJ: Actions',
      Fields: ['ID', 'Name'],
      ExtraFilter: `Name='${escaped}' AND Status='Active'`,
      MaxRows: 1,
      ResultType: 'simple',
    });
    const foundID = res.Success && res.Results && res.Results.length > 0 ? res.Results[0].ID : null;
    if (foundID) {
      this.actionIdCache.set(key, foundID);
    }
    return foundID;
  }

  private resolveGraphQLProvider(provider?: IMetadataProvider | null): GraphQLDataProvider | null {
    const effective = provider ?? Metadata.Provider;
    return effective instanceof GraphQLDataProvider ? effective : null;
  }

  private asRunViewProvider(provider?: IMetadataProvider | null): IRunViewProvider | null {
    const effective = provider ?? Metadata.Provider;
    return isRunViewProvider(effective) ? effective : null;
  }
}

function isRunViewProvider(candidate: IMetadataProvider | null | undefined): candidate is IMetadataProvider & IRunViewProvider {
  return Boolean(candidate && 'RunView' in candidate && typeof candidate.RunView === 'function');
}

function mapRunStatusToColor(status: string): FlatFileRunStatusColor {
  const lower = status.toLowerCase();
  if (lower.includes('success') || lower.includes('complete')) return 'success';
  if (lower.includes('fail') || lower.includes('error')) return 'error';
  if (lower.includes('running') || lower.includes('progress')) return 'info';
  if (lower.includes('warn') || lower.includes('partial')) return 'warning';
  return 'muted';
}

function formatRelativeTime(startedAt: string | Date | null | undefined): string {
  if (!startedAt) return '—';
  const date = startedAt instanceof Date ? startedAt : new Date(startedAt);
  if (Number.isNaN(date.getTime())) return '—';
  const diffMinutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / MILLIS_PER_MINUTE));
  if (diffMinutes < 1) return 'Just now';
  if (diffMinutes < MINUTES_PER_HOUR) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / MINUTES_PER_HOUR);
  if (diffHours < HOURS_PER_DAY) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / HOURS_PER_DAY);
  return `${diffDays}d ago`;
}

function buildFailedOutcome(message: string): FlatFileImportExecutionOutcome {
  return {
    Success: false,
    Message: message,
    RejectedByPreflight: false,
    DryRunOnly: false,
    RecordsProcessed: 0,
    RecordsCreated: 0,
    RecordsUpdated: 0,
    RecordsSkipped: 0,
    RecordsErrored: 0,
    LayoutSaved: false,
    EntityResults: [],
    Errors: [],
    DurationMs: 0,
  };
}
