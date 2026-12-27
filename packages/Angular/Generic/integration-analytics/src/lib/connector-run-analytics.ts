import { IndexByUUID } from '@memberjunction/global';
import type {
    MJCompanyIntegrationRunEntity,
    MJCompanyIntegrationRunEntity_ConnectorRunFailureCause,
    MJCompanyIntegrationRunEntity_IConnectorRunAnalytics,
} from '@memberjunction/core-entities';

/** The fields of an `MJ: Company Integration Runs` row that the analytics view reads. */
export interface ConnectorRunRecord {
    ID: string;
    CompanyIntegrationID: string;
    /** Name of the integration (the connector), from the run view. */
    Integration: string;
    Status: MJCompanyIntegrationRunEntity['Status'];
    StartedAt: Date | string | null;
    AnalyticsJSON: string | null;
}

/** One row of the connector run table. Counts are null when the run has no readable summary. */
export interface ConnectorRunAnalyticsRow {
    RunID: string;
    CompanyIntegrationID: string;
    Connector: string;
    Status: MJCompanyIntegrationRunEntity['Status'];
    StartedAt: Date | null;
    FailureCause: MJCompanyIntegrationRunEntity_ConnectorRunFailureCause | null;
    HTTPCalls: number | null;
    ObjectCount: number | null;
    RecordsErrored: number | null;
    Analytics: MJCompanyIntegrationRunEntity_IConnectorRunAnalytics | null;
}

/** Totals over a set of run rows. */
export interface ConnectorRunsSummary {
    RunCount: number;
    /** Runs with a readable summary. */
    AnalyzedRunCount: number;
    /** Runs whose summary has a failure cause. */
    FailedRunCount: number;
    /** Runs whose failure cause is `connector`. */
    ConnectorFailureCount: number;
    /** Percent of analyzed runs the connector did not fail, to one decimal. Null when no run has a summary. */
    ConnectorSuccessRate: number | null;
    HTTPCallCount: number;
}

/** Number of calls for one HTTP status code. */
export interface HTTPStatusCount {
    Status: string;
    Count: number;
}

/** One object whose declared metadata differs from what the source returned. */
export interface ConnectorDriftRow {
    ObjectID: string;
    ObjectName: string;
    UndeclaredFieldNames: string[];
    UndeclaredFieldCount: number;
    MissingDeclaredFieldCount: number;
}

const FAILURE_CAUSE_LABELS: Readonly<Record<MJCompanyIntegrationRunEntity_ConnectorRunFailureCause, string>> = {
    credential: 'Credential',
    vendor: 'Vendor',
    configuration: 'Configuration',
    platform: 'Platform',
    connector: 'Connector',
    unknown: 'Unknown',
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJSON(json: string): unknown {
    try {
        return JSON.parse(json);
    } catch {
        return null;
    }
}

/**
 * Reads the `AnalyticsJSON` value of a run. Returns null when the value is empty, is not JSON,
 * or has no `Http` object or `Objects` list. Missing drift and undeclared-object lists are empty,
 * and a missing connector version or trigger is null.
 */
export function ParseConnectorRunAnalytics(json: string | null | undefined): MJCompanyIntegrationRunEntity_IConnectorRunAnalytics | null {
    if (!json) return null;
    const parsed = parseJSON(json);
    if (!isRecord(parsed) || !isRecord(parsed['Http']) || !Array.isArray(parsed['Objects'])) return null;
    const value = parsed as Partial<MJCompanyIntegrationRunEntity_IConnectorRunAnalytics> &
        Pick<MJCompanyIntegrationRunEntity_IConnectorRunAnalytics, 'Http' | 'Objects'>;
    const rawHttp = value.Http as Partial<MJCompanyIntegrationRunEntity_IConnectorRunAnalytics['Http']>;
    return {
        Http: {
            Calls: typeof rawHttp.Calls === 'number' ? rawHttp.Calls : 0,
            StatusCodes: isRecord(rawHttp.StatusCodes) ? (rawHttp.StatusCodes as Record<string, number>) : {},
            Retries: typeof rawHttp.Retries === 'number' ? rawHttp.Retries : 0,
            RateLimitHits: typeof rawHttp.RateLimitHits === 'number' ? rawHttp.RateLimitHits : 0,
            RetryAfterSeen: typeof rawHttp.RetryAfterSeen === 'number' ? rawHttp.RetryAfterSeen : 0,
            AuthFailures: typeof rawHttp.AuthFailures === 'number' ? rawHttp.AuthFailures : 0,
            ResponseTimeP50Ms: typeof rawHttp.ResponseTimeP50Ms === 'number' ? rawHttp.ResponseTimeP50Ms : null,
            ResponseTimeP95Ms: typeof rawHttp.ResponseTimeP95Ms === 'number' ? rawHttp.ResponseTimeP95Ms : null,
        },
        Objects: value.Objects,
        FailureCause: value.FailureCause ?? null,
        Drift: Array.isArray(value.Drift) ? value.Drift : [],
        UndeclaredObjectNames: Array.isArray(value.UndeclaredObjectNames) ? value.UndeclaredObjectNames : [],
        UndeclaredObjectCount: typeof value.UndeclaredObjectCount === 'number' ? value.UndeclaredObjectCount : 0,
        ConnectorVersion: value.ConnectorVersion ?? null,
        Trigger: value.Trigger ?? null,
    };
}

function toDate(value: Date | string | null): Date | null {
    if (value === null) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** Maps one run to a table row. */
export function BuildConnectorRunAnalyticsRow(run: ConnectorRunRecord): ConnectorRunAnalyticsRow {
    const analytics = ParseConnectorRunAnalytics(run.AnalyticsJSON);
    return {
        RunID: run.ID,
        CompanyIntegrationID: run.CompanyIntegrationID,
        Connector: run.Integration,
        Status: run.Status,
        StartedAt: toDate(run.StartedAt),
        FailureCause: analytics?.FailureCause ?? null,
        HTTPCalls: analytics ? analytics.Http.Calls : null,
        ObjectCount: analytics ? analytics.Objects.length : null,
        RecordsErrored: analytics ? analytics.Objects.reduce((sum, o) => sum + o.RecordsErrored, 0) : null,
        Analytics: analytics,
    };
}

/** Maps runs to table rows, in the same order. */
export function BuildConnectorRunAnalyticsRows(runs: readonly ConnectorRunRecord[]): ConnectorRunAnalyticsRow[] {
    return runs.map(BuildConnectorRunAnalyticsRow);
}

/** Totals for the header of the view. */
export function SummarizeConnectorRuns(rows: readonly ConnectorRunAnalyticsRow[]): ConnectorRunsSummary {
    const analyzed = rows.filter(r => r.Analytics !== null);
    const connectorFailures = analyzed.filter(r => r.FailureCause === 'connector').length;
    return {
        RunCount: rows.length,
        AnalyzedRunCount: analyzed.length,
        FailedRunCount: analyzed.filter(r => r.FailureCause !== null).length,
        ConnectorFailureCount: connectorFailures,
        ConnectorSuccessRate: analyzed.length === 0
            ? null
            : Math.round(((analyzed.length - connectorFailures) / analyzed.length) * 1000) / 10,
        HTTPCallCount: analyzed.reduce((sum, r) => sum + (r.HTTPCalls ?? 0), 0),
    };
}

/** The status code counts of a run, in numeric order of the status code. */
export function HTTPStatusCounts(analytics: MJCompanyIntegrationRunEntity_IConnectorRunAnalytics): HTTPStatusCount[] {
    const statusCodes = analytics?.Http?.StatusCodes;
    if (!statusCodes || typeof statusCodes !== 'object') return [];
    return Object.entries(statusCodes)
        .map(([status, count]) => ({ Status: status, Count: count }))
        .sort((a, b) => Number(a.Status) - Number(b.Status));
}

/** The drift entries of a run, each named by the object entry with the same object ID. */
export function BuildConnectorDriftRows(analytics: MJCompanyIntegrationRunEntity_IConnectorRunAnalytics): ConnectorDriftRow[] {
    const objects = Array.isArray(analytics?.Objects) ? analytics.Objects : [];
    const drift = Array.isArray(analytics?.Drift) ? analytics.Drift : [];
    const objectsByID = IndexByUUID(objects.filter(o => o.ObjectID !== null), o => o.ObjectID);
    return drift.map(d => ({
        ObjectID: d.ObjectID,
        ObjectName: objectsByID.Get(d.ObjectID)?.ObjectName ?? d.ObjectID,
        UndeclaredFieldNames: Array.isArray(d.UndeclaredFieldNames) ? d.UndeclaredFieldNames : [],
        UndeclaredFieldCount: typeof d.UndeclaredFieldCount === 'number' ? d.UndeclaredFieldCount : 0,
        MissingDeclaredFieldCount: Array.isArray(d.MissingDeclaredFieldIDs) ? d.MissingDeclaredFieldIDs.length : 0,
    }));
}

/** Aggregated drift counts for one run's analytics payload. */
export interface ConnectorDriftCounts {
    FieldDriftCount: number;
    UndeclaredObjectCount: number;
    TotalDriftCount: number;
}

/** Counts undeclared fields, missing declared fields, and undeclared objects for a single run. */
export function CountConnectorRunDrift(
    analytics: MJCompanyIntegrationRunEntity_IConnectorRunAnalytics | null | undefined
): ConnectorDriftCounts {
    if (!analytics) {
        return { FieldDriftCount: 0, UndeclaredObjectCount: 0, TotalDriftCount: 0 };
    }
    const driftRows = BuildConnectorDriftRows(analytics);
    const fieldDrift = driftRows.reduce(
        (sum, d) =>
            sum +
            (Number.isFinite(d.UndeclaredFieldCount) ? d.UndeclaredFieldCount : 0) +
            (Number.isFinite(d.MissingDeclaredFieldCount) ? d.MissingDeclaredFieldCount : 0),
        0
    );
    const undeclaredObjects = Number.isFinite(analytics.UndeclaredObjectCount) ? analytics.UndeclaredObjectCount : 0;
    return {
        FieldDriftCount: fieldDrift,
        UndeclaredObjectCount: undeclaredObjects,
        TotalDriftCount: fieldDrift + undeclaredObjects,
    };
}

/** Display label for a failure cause. A dash when there is no failure. */
export function FailureCauseLabel(cause: MJCompanyIntegrationRunEntity_ConnectorRunFailureCause | null): string {
    return cause ? FAILURE_CAUSE_LABELS[cause] ?? cause : '—';
}
