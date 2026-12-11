import { ValidateTelemetryRecord, type TelemetryRow, type TelemetryTableSchema } from '@memberjunction/health';
import type { MJCompanyIntegrationRunEntity_IConnectorRunAnalytics } from '@memberjunction/core-entities';

export const CONNECTOR_RUNS_SECTION_KEY = 'ConnectorRuns';

const FAILURE_CAUSES = ['credential', 'vendor', 'configuration', 'platform', 'connector', 'unknown', 'none'] as const;

/** The three tables of the ConnectorRuns section. */
export const CONNECTOR_RUN_TABLES = {
    Runs: {
        RunNumber: { kind: 'count' },
        IntegrationID: { kind: 'metadata_uuid', entity: 'Integration' },
        ConnectorVersion: { kind: 'version_string' },
        MJVersion: { kind: 'version_string' },
        DatabaseType: { kind: 'enum', values: ['SQLServer', 'PostgreSQL'] },
        StartHour: { kind: 'date_bucket', granularity: 'hour' },
        Trigger: { kind: 'enum', values: ['Scheduled', 'Manual', 'Webhook', 'Unknown'] },
        Status: { kind: 'enum', values: ['Success', 'Failed', 'Cancelled'] },
        DurationMs: { kind: 'duration_ms' },
        HTTPCalls: { kind: 'count' },
        Retries: { kind: 'count' },
        RateLimitHits: { kind: 'count' },
        RetryAfterSeen: { kind: 'count' },
        AuthFailures: { kind: 'count' },
        ResponseTimeP50Ms: { kind: 'duration_ms' },
        ResponseTimeP95Ms: { kind: 'duration_ms' },
        StatusCodes: { kind: 'histogram', bucketKey: 'status_code' },
        FailureCause: { kind: 'enum', values: FAILURE_CAUSES },
        ObjectCount: { kind: 'count' },
        UndeclaredObjectCount: { kind: 'count' },
        UndeclaredFieldCount: { kind: 'count' },
    },
    Objects: {
        RunNumber: { kind: 'count' },
        IntegrationObjectID: { kind: 'metadata_uuid', entity: 'IntegrationObject' },
        PagingType: { kind: 'enum', values: ['Cursor', 'None', 'Offset', 'PageNumber', 'Unknown'] },
        Mode: { kind: 'enum', values: ['Full', 'Incremental'] },
        Direction: { kind: 'enum', values: ['Pull', 'Push'] },
        DurationMs: { kind: 'duration_ms' },
        RecordsCreated: { kind: 'count' },
        RecordsUpdated: { kind: 'count' },
        RecordsDeleted: { kind: 'count' },
        RecordsSkipped: { kind: 'count' },
        RecordsErrored: { kind: 'count' },
        Incomplete: { kind: 'boolean' },
        ErrorClasses: { kind: 'histogram', bucketKey: 'error_class' },
        FailureCause: { kind: 'enum', values: FAILURE_CAUSES },
    },
    MissingFields: {
        RunNumber: { kind: 'count' },
        IntegrationObjectID: { kind: 'metadata_uuid', entity: 'IntegrationObject' },
        IntegrationObjectFieldID: { kind: 'metadata_uuid', entity: 'IntegrationObjectField' },
    },
} as const satisfies Record<string, TelemetryTableSchema>;

type Analytics = MJCompanyIntegrationRunEntity_IConnectorRunAnalytics;

/** What the builder needs about one completed run. */
export interface ConnectorRunShareInput {
    RunNumber: number;
    IntegrationID: string;
    StartedAt: Date;
    EndedAt: Date | null;
    Status: string;
    Analytics: Analytics;
    MJVersion: string;
    DatabaseType: 'SQLServer' | 'PostgreSQL';
    /** The declared paging type of an object, by its fixed ID, or null. */
    PagingTypeByObjectID: (objectID: string) => string | null;
}

export interface ConnectorRunShareRows {
    Runs: TelemetryRow[];
    Objects: TelemetryRow[];
    MissingFields: TelemetryRow[];
}

function startHourIso(date: Date): string {
    const d = new Date(date);
    d.setUTCMinutes(0, 0, 0);
    return d.toISOString();
}

function runRow(input: ConnectorRunShareInput, version: string): TelemetryRow {
    const a = input.Analytics;
    const hasCalls = a.Http.Calls > 0;
    return {
        RunNumber: input.RunNumber,
        IntegrationID: input.IntegrationID,
        ConnectorVersion: version,
        MJVersion: input.MJVersion,
        DatabaseType: input.DatabaseType,
        StartHour: startHourIso(input.StartedAt),
        Trigger: a.Trigger ?? 'Unknown',
        Status: input.Status,
        DurationMs: input.EndedAt ? Math.max(0, input.EndedAt.getTime() - input.StartedAt.getTime()) : 0,
        HTTPCalls: a.Http.Calls,
        Retries: a.Http.Retries,
        RateLimitHits: a.Http.RateLimitHits,
        RetryAfterSeen: a.Http.RetryAfterSeen,
        AuthFailures: a.Http.AuthFailures,
        ResponseTimeP50Ms: hasCalls ? a.Http.ResponseTimeP50Ms ?? 0 : 0,
        ResponseTimeP95Ms: hasCalls ? a.Http.ResponseTimeP95Ms ?? 0 : 0,
        StatusCodes: { ...a.Http.StatusCodes },
        FailureCause: a.FailureCause ?? 'none',
        ObjectCount: a.Objects.filter(o => o.ObjectID != null).length,
        UndeclaredObjectCount: a.UndeclaredObjectCount,
        UndeclaredFieldCount: a.Drift.reduce((sum, d) => sum + d.UndeclaredFieldCount, 0),
    };
}

function objectRows(input: ConnectorRunShareInput): TelemetryRow[] {
    return input.Analytics.Objects
        .filter((o): o is typeof o & { ObjectID: string } => o.ObjectID != null)
        .map(o => ({
            RunNumber: input.RunNumber,
            IntegrationObjectID: o.ObjectID,
            PagingType: input.PagingTypeByObjectID(o.ObjectID) ?? 'Unknown',
            Mode: o.Mode,
            Direction: o.Direction,
            DurationMs: o.DurationMs,
            RecordsCreated: o.RecordsCreated,
            RecordsUpdated: o.RecordsUpdated,
            RecordsDeleted: o.RecordsDeleted,
            RecordsSkipped: o.RecordsSkipped,
            RecordsErrored: o.RecordsErrored,
            Incomplete: o.Incomplete,
            ErrorClasses: { ...o.ErrorClasses },
            FailureCause: o.FailureCause ?? 'none',
        }));
}

function missingFieldRows(input: ConnectorRunShareInput): TelemetryRow[] {
    return input.Analytics.Drift.flatMap(d => d.MissingDeclaredFieldIDs.map(fieldID => ({
        RunNumber: input.RunNumber,
        IntegrationObjectID: d.ObjectID,
        IntegrationObjectFieldID: fieldID,
    })));
}

/** True when the summary has the arrays and objects the builder reads. */
function hasSummaryShape(a: Analytics): boolean {
    return a.Http != null && typeof a.Http === 'object' && Array.isArray(a.Objects) && Array.isArray(a.Drift)
        && a.Drift.every(d => d != null && Array.isArray(d.MissingDeclaredFieldIDs));
}

/** True when every row of the run passes its table schema. */
function allRowsValid(rows: ConnectorRunShareRows): boolean {
    return rows.Runs.every(r => ValidateTelemetryRecord(CONNECTOR_RUN_TABLES.Runs, r).Valid)
        && rows.Objects.every(r => ValidateTelemetryRecord(CONNECTOR_RUN_TABLES.Objects, r).Valid)
        && rows.MissingFields.every(r => ValidateTelemetryRecord(CONNECTOR_RUN_TABLES.MissingFields, r).Valid);
}

/**
 * The major.minor.patch part of a connector version, or null when it has none. The prerelease and
 * build parts are not shared because they can carry a name.
 */
export function SharedConnectorVersion(version: string | null | undefined): string | null {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version?.trim() ?? '');
    return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

/**
 * The shared rows of one run, or null when the run cannot be shared: unknown connector version,
 * a summary without the expected shape, or any row that fails its table schema. Only the
 * major.minor.patch part of the connector version is shared.
 */
export function BuildConnectorRunShareRows(input: ConnectorRunShareInput): ConnectorRunShareRows | null {
    const version = SharedConnectorVersion(input.Analytics.ConnectorVersion);
    if (!version || !hasSummaryShape(input.Analytics)) return null;
    const rows = { Runs: [runRow(input, version)], Objects: objectRows(input), MissingFields: missingFieldRows(input) };
    return allRowsValid(rows) ? rows : null;
}
