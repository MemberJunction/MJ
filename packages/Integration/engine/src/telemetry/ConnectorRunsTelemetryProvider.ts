import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import { DatabaseProviderBase, LogStatus, Metadata, ProviderBase, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BaseTelemetryPayloadProvider, type TelemetryCollectionRequest, type TelemetryRow } from '@memberjunction/health';
import type { MJCompanyIntegrationRunEntity, MJCompanyIntegrationRunEntity_IConnectorRunAnalytics } from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { ResolvePackageVersion } from '../ConnectorVersion.js';
import { BuildConnectorRunShareRows, CONNECTOR_RUN_TABLES, CONNECTOR_RUNS_SECTION_KEY } from './ConnectorRunShareRows.js';

const MAX_RUNS_PER_WINDOW = 5000; // Spec limit on runs shared for one hourly window; keeps one package small.

const KNOWN_PAGING_TYPES = new Set(['Cursor', 'None', 'Offset', 'PageNumber']);

/** The declared paging type of an object, or 'Unknown' when it is not one of the shared values. */
function sharedPagingType(objectID: string): string {
    const pagingType = IntegrationEngineBase.Instance.GetIntegrationObjectByID(objectID)?.PaginationType;
    return pagingType && KNOWN_PAGING_TYPES.has(pagingType) ? pagingType : 'Unknown';
}

/** The parsed run summary, or null when the stored JSON cannot be read. */
function readAnalytics(run: MJCompanyIntegrationRunEntity): MJCompanyIntegrationRunEntity_IConnectorRunAnalytics | null {
    try {
        return run.AnalyticsJSONObject;
    } catch {
        return null;
    }
}

/** A RunView bound to the provider when it can run views, else to the default provider. */
function runViewFor(provider: IMetadataProvider): RunView {
    return new RunView(provider instanceof ProviderBase ? provider : undefined);
}

/** Adds the completed connector runs of the window to the shared package. */
@RegisterClass(BaseTelemetryPayloadProvider, CONNECTOR_RUNS_SECTION_KEY)
export class ConnectorRunsTelemetryProvider extends BaseTelemetryPayloadProvider {
    public readonly SectionKey = CONNECTOR_RUNS_SECTION_KEY;
    public readonly SchemaVersion = 1;
    public readonly RequiredConsentTier = 'HealthAndAggregatedUsage' as const;
    public readonly Tables = CONNECTOR_RUN_TABLES;

    public async CollectRows(request: TelemetryCollectionRequest): Promise<Record<string, TelemetryRow[]>> {
        const provider = request.Provider ?? Metadata.Provider;
        const runs = await this.loadRuns(request, provider);
        const integrationIDs = await this.loadIntegrationIDs(runs, request.ContextUser, provider);
        await IntegrationEngineBase.Instance.Config(false, request.ContextUser, provider);
        return this.buildRows(runs, integrationIDs, provider);
    }

    /** Completed runs with a summary that ended inside the window, oldest first, capped at MAX_RUNS_PER_WINDOW. */
    private async loadRuns(request: TelemetryCollectionRequest, provider: IMetadataProvider): Promise<MJCompanyIntegrationRunEntity[]> {
        const from = request.FromExclusive ? ` AND EndedAt > '${request.FromExclusive.toISOString()}'` : '';
        const result = await runViewFor(provider).RunView<MJCompanyIntegrationRunEntity>({
            EntityName: 'MJ: Company Integration Runs',
            ExtraFilter: `AnalyticsJSON IS NOT NULL AND Status IN ('Success','Failed','Cancelled') AND EndedAt IS NOT NULL AND EndedAt < '${request.ToExclusive.toISOString()}'${from}`,
            OrderBy: 'EndedAt ASC',
            MaxRows: MAX_RUNS_PER_WINDOW,
            ResultType: 'entity_object',
        }, request.ContextUser);
        if (!result.Success) throw new Error(`Loading connector runs failed: ${result.ErrorMessage}`);
        if (result.Results.length >= MAX_RUNS_PER_WINDOW) {
            LogStatus(`ConnectorRuns telemetry: more than ${MAX_RUNS_PER_WINDOW} runs in one window; the rest are not sent.`);
        }
        return result.Results;
    }

    /** Maps each company integration of the runs to its integration ID. */
    private async loadIntegrationIDs(runs: MJCompanyIntegrationRunEntity[], user: UserInfo, provider: IMetadataProvider): Promise<UUIDMap<string>> {
        const map = new UUIDMap<string>();
        if (runs.length === 0) return map;
        const ids = [...new UUIDSet(runs.map(r => r.CompanyIntegrationID))].map(id => `'${EscapeSQLString(id)}'`).join(',');
        const result = await runViewFor(provider).RunView<{ ID: string; IntegrationID: string }>({
            EntityName: 'MJ: Company Integrations',
            Fields: ['ID', 'IntegrationID'],
            ExtraFilter: `ID IN (${ids})`,
            ResultType: 'simple',
        }, user);
        if (!result.Success) throw new Error(`Loading company integrations failed: ${result.ErrorMessage}`);
        for (const row of result.Results) map.Set(row.ID, row.IntegrationID);
        return map;
    }

    /** Builds the shared rows; runs that cannot be shared are left out and do not take a run number. */
    private buildRows(runs: MJCompanyIntegrationRunEntity[], integrationIDs: UUIDMap<string>, provider: IMetadataProvider): Record<string, TelemetryRow[]> {
        const out: Record<string, TelemetryRow[]> = { Runs: [], Objects: [], MissingFields: [] };
        const mjVersion = ResolvePackageVersion('@memberjunction/core') ?? '0.0.0';
        const isPostgres = provider instanceof DatabaseProviderBase && provider.PlatformKey === 'postgresql';
        let runNumber = 0;
        for (const run of runs) {
            const integrationID = integrationIDs.Get(run.CompanyIntegrationID);
            const analytics = readAnalytics(run);
            if (!integrationID || !analytics || !run.StartedAt) continue;
            const rows = BuildConnectorRunShareRows({
                RunNumber: runNumber + 1, IntegrationID: integrationID, StartedAt: new Date(run.StartedAt),
                EndedAt: run.EndedAt ? new Date(run.EndedAt) : null, Status: run.Status, Analytics: analytics,
                MJVersion: mjVersion, DatabaseType: isPostgres ? 'PostgreSQL' : 'SQLServer',
                PagingTypeByObjectID: sharedPagingType,
            });
            if (!rows) continue;
            runNumber++;
            out.Runs.push(...rows.Runs);
            out.Objects.push(...rows.Objects);
            out.MissingFields.push(...rows.MissingFields);
        }
        return out;
    }
}
