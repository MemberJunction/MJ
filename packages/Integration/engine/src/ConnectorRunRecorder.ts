import type { DeclaredDriftField } from '@memberjunction/integration-engine-base';
import type { SyncErrorCode, SyncTriggerType } from './types.js';

/** Who is responsible for a failure. Only `connector` counts against the connector. */
export type FailureCause = 'credential' | 'vendor' | 'configuration' | 'platform' | 'connector' | 'unknown';

/** The cause of each error code. `UNKNOWN_ERROR` has no entry and gives `unknown`. */
const CAUSE_BY_ERROR_CODE: Record<Exclude<SyncErrorCode, 'UNKNOWN_ERROR'>, FailureCause> = {
    NETWORK_TIMEOUT: 'vendor',
    RATE_LIMIT_EXCEEDED: 'connector',
    CONNECTOR_ERROR: 'connector',
    TRANSFORM_ERROR: 'connector',
    CONFIGURATION_ERROR: 'configuration',
    WATERMARK_INVALID: 'configuration',
    OBJECT_UNAVAILABLE: 'configuration',
    VALIDATION_ERROR: 'configuration',
    MATCH_RESOLUTION_ERROR: 'configuration',
    BATCH_CAP_REACHED: 'platform',
    DATABASE_ERROR: 'platform',
    FK_CONSTRAINT_VIOLATION: 'platform',
    DUPLICATE_KEY: 'platform',
    WRITE_VERIFICATION_ERROR: 'platform',
};

function causeFromHTTPStatus(status: number): FailureCause | null {
    if (status === 401 || status === 403) return 'credential';
    if (status === 429) return 'connector';
    if (status >= 500) return 'vendor';
    return null;
}

/**
 * Gives the cause of a failure. An HTTP status from the vendor wins over the error code,
 * because it is the more specific signal.
 */
export function ClassifyFailureCause(code: SyncErrorCode, httpStatus?: number): FailureCause {
    const fromStatus = httpStatus === undefined ? null : causeFromHTTPStatus(httpStatus);
    if (fromStatus) return fromStatus;
    return code === 'UNKNOWN_ERROR' ? 'unknown' : CAUSE_BY_ERROR_CODE[code] ?? 'unknown';
}

const HTTP_STATUS_IN_TEXT = /\bHTTP\s+(\d{3})\b/i;

function numericProperty(value: unknown, key: string): number | undefined {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    const property = (value as Record<string, unknown>)[key];
    return typeof property === 'number' ? property : undefined;
}

/**
 * Gives the HTTP status of an error, when the error has one: a numeric `status` or `statusCode`
 * property, or `HTTP <status>` in the message, as the REST base connector writes it.
 */
export function HTTPStatusFromError(error: unknown): number | undefined {
    const fromProperty = numericProperty(error, 'status') ?? numericProperty(error, 'statusCode');
    if (fromProperty !== undefined) return fromProperty;
    const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    const match = HTTP_STATUS_IN_TEXT.exec(text);
    return match ? Number(match[1]) : undefined;
}

/** One HTTP call to the vendor API. */
export interface ConnectorHTTPCall {
    Status: number;
    DurationMs: number;
    /** True when this call repeats an earlier call that failed. */
    IsRetry?: boolean;
    /** True when the response had a `Retry-After` header. */
    RetryAfterSeen?: boolean;
}

/** The result of one object in a run, as the engine reports it. */
export interface ConnectorObjectOutcome {
    /** Name of the object in the source system. */
    ObjectName: string;
    /** Fixed ID of the declared `MJ: Integration Objects` record, the same on every install. Null when the connector does not declare the object. */
    ObjectID: string | null;
    Mode: 'Full' | 'Incremental';
    Direction: 'Pull' | 'Push';
    DurationMs: number;
    RecordsCreated: number;
    RecordsUpdated: number;
    RecordsDeleted: number;
    RecordsSkipped: number;
    RecordsErrored: number;
    /** True when the object stopped before all its records were read. */
    Incomplete: boolean;
    /** One code for each error, in the order the errors occurred. */
    ErrorCodes: SyncErrorCode[];
    /** HTTP status of the first error, when known. Used for the cause and not kept in the summary. */
    FailureHTTPStatus?: number;
}

/** One object in the run summary. */
export interface ConnectorObjectSummary extends Omit<ConnectorObjectOutcome, 'ErrorCodes' | 'FailureHTTPStatus'> {
    /** Number of errors for each error code. */
    ErrorClasses: Partial<Record<SyncErrorCode, number>>;
    /** Cause of the first error, or null when the object had no error. */
    FailureCause: FailureCause | null;
}

/** Differences between the declared metadata of an object and what the source returned. */
export interface ConnectorObjectDriftInput {
    ObjectID: string;
    /** Names of source fields that the connector does not declare. These stay in the install. */
    UndeclaredFieldNames: string[];
    /** IDs of declared `MJ: Integration Object Fields` that the source did not return. */
    MissingDeclaredFieldIDs: string[];
}

export interface ConnectorObjectDrift extends ConnectorObjectDriftInput {
    UndeclaredFieldCount: number;
}

export interface ConnectorHTTPSummary {
    Calls: number;
    /** Number of calls for each HTTP status code. */
    StatusCodes: Record<string, number>;
    Retries: number;
    RateLimitHits: number;
    RetryAfterSeen: number;
    AuthFailures: number;
    ResponseTimeP50Ms: number | null;
    ResponseTimeP95Ms: number | null;
}

/** What one run of a connector did. */
export interface ConnectorRunSummary {
    Http: ConnectorHTTPSummary;
    Objects: ConnectorObjectSummary[];
    /** Cause of the run failure, or of the first object error. Null when nothing failed. */
    FailureCause: FailureCause | null;
    Drift: ConnectorObjectDrift[];
    /** Names of source objects that the connector does not declare. These stay in the install. */
    UndeclaredObjectNames: string[];
    UndeclaredObjectCount: number;
    /** Version of the connector package that ran. Null when it cannot be read. */
    ConnectorVersion: string | null;
    /** What started the run. */
    Trigger: SyncTriggerType | null;
}

/** Nearest-rank percentile of a sorted list. */
function percentile(sorted: number[], rank: number): number | null {
    if (sorted.length === 0) return null;
    const index = Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1);
    return sorted[index];
}

function countByCode(codes: SyncErrorCode[]): Partial<Record<SyncErrorCode, number>> {
    const counts: Partial<Record<SyncErrorCode, number>> = {};
    for (const code of codes) {
        counts[code] = (counts[code] ?? 0) + 1;
    }
    return counts;
}

/**
 * Collects what a connector does during one run and builds the run summary.
 * Use one instance for each run.
 */
export class ConnectorRunRecorder {
    private readonly statusCodes: Record<string, number> = {};
    private readonly durations: number[] = [];
    private retries = 0;
    private retryAfterSeen = 0;
    private readonly objects: ConnectorObjectSummary[] = [];
    private readonly drift: ConnectorObjectDrift[] = [];
    private readonly undeclaredObjectNames: string[] = [];
    private runFailureCause: FailureCause | null = null;
    private connectorVersion: string | null = null;
    private trigger: SyncTriggerType | null = null;
    /** Most undeclared field names kept for one object. */
    private static readonly MAX_FIELD_NAMES = 500;
    /** Most distinct field names observed for one object. Past this, missing fields are not reported. */
    private static readonly MAX_OBSERVED_FIELD_NAMES = 10_000;
    private readonly observedFields = new Map<string, Set<string>>();
    private readonly observedRecordCount = new Map<string, number>();

    /** Sets the connector version and the trigger of the run. */
    public SetRunContext(context: { ConnectorVersion: string | null; Trigger: SyncTriggerType | null }): void {
        this.connectorVersion = context.ConnectorVersion;
        this.trigger = context.Trigger;
    }

    public RecordHTTPCall(call: ConnectorHTTPCall): void {
        const key = String(call.Status);
        this.statusCodes[key] = (this.statusCodes[key] ?? 0) + 1;
        this.durations.push(call.DurationMs);
        if (call.IsRetry) this.retries++;
        if (call.RetryAfterSeen) this.retryAfterSeen++;
    }

    public RecordObjectOutcome(outcome: ConnectorObjectOutcome): void {
        const { ErrorCodes, FailureHTTPStatus, ...rest } = outcome;
        this.objects.push({
            ...rest,
            ErrorClasses: countByCode(ErrorCodes),
            FailureCause: ErrorCodes.length > 0 ? ClassifyFailureCause(ErrorCodes[0], FailureHTTPStatus) : null,
        });
    }

    /** Records an error that stopped the run. */
    public RecordRunFailure(code: SyncErrorCode, httpStatus?: number): void {
        this.runFailureCause = ClassifyFailureCause(code, httpStatus);
    }

    public RecordDrift(drift: ConnectorObjectDriftInput): void {
        this.drift.push({
            ObjectID: drift.ObjectID,
            UndeclaredFieldNames: [...drift.UndeclaredFieldNames],
            UndeclaredFieldCount: drift.UndeclaredFieldNames.length,
            MissingDeclaredFieldIDs: [...drift.MissingDeclaredFieldIDs],
        });
    }

    public RecordUndeclaredObjects(names: string[]): void {
        this.undeclaredObjectNames.push(...names);
    }

    /** Notes the source field names of records read for one object. */
    public ObserveSourceFields(objectName: string, records: ReadonlyArray<{ Fields: Record<string, unknown> }>): void {
        if (records.length === 0) return;
        const names = this.observedFields.get(objectName) ?? new Set<string>();
        for (const record of records) {
            for (const name of Object.keys(record.Fields)) {
                if (names.size >= ConnectorRunRecorder.MAX_OBSERVED_FIELD_NAMES) break;
                names.add(name);
            }
        }
        this.observedFields.set(objectName, names);
        this.observedRecordCount.set(objectName, (this.observedRecordCount.get(objectName) ?? 0) + records.length);
    }

    /**
     * Compares the observed fields of one object with its declared fields and records the drift.
     * Clears the observed fields of the object, so a later pull of the same object starts again.
     */
    public CompleteObjectDrift(objectName: string, objectID: string | null, declaredFields: readonly DeclaredDriftField[]): void {
        const observed = this.observedFields.get(objectName);
        const recordCount = this.observedRecordCount.get(objectName) ?? 0;
        this.observedFields.delete(objectName);
        this.observedRecordCount.delete(objectName);
        if (!objectID || !observed || recordCount === 0) return;
        const declaredNames = new Set(declaredFields.map(f => f.Name));
        const undeclared = [...observed].filter(name => !declaredNames.has(name)).sort();
        const observedAll = observed.size < ConnectorRunRecorder.MAX_OBSERVED_FIELD_NAMES;
        const missing = observedAll
            ? declaredFields.flatMap(f => f.SharedFieldID !== null && !observed.has(f.Name) ? [f.SharedFieldID] : [])
            : [];
        if (undeclared.length === 0 && missing.length === 0) return;
        this.drift.push({
            ObjectID: objectID,
            UndeclaredFieldNames: undeclared.slice(0, ConnectorRunRecorder.MAX_FIELD_NAMES),
            UndeclaredFieldCount: undeclared.length,
            MissingDeclaredFieldIDs: missing,
        });
    }

    /** Returns a copy of the summary. Later recording does not change it. */
    public BuildSummary(): ConnectorRunSummary {
        return {
            Http: this.buildHTTPSummary(),
            Objects: this.objects.map(o => ({ ...o, ErrorClasses: { ...o.ErrorClasses } })),
            FailureCause: this.runFailureCause ?? this.firstObjectFailureCause(),
            Drift: this.drift.map(d => ({
                ...d,
                UndeclaredFieldNames: [...d.UndeclaredFieldNames],
                MissingDeclaredFieldIDs: [...d.MissingDeclaredFieldIDs],
            })),
            UndeclaredObjectNames: this.undeclaredObjects(),
            UndeclaredObjectCount: this.undeclaredObjects().length,
            ConnectorVersion: this.connectorVersion,
            Trigger: this.trigger,
        };
    }

    private buildHTTPSummary(): ConnectorHTTPSummary {
        const sorted = [...this.durations].sort((a, b) => a - b);
        return {
            Calls: this.durations.length,
            StatusCodes: { ...this.statusCodes },
            Retries: this.retries,
            RateLimitHits: this.statusCodes['429'] ?? 0,
            RetryAfterSeen: this.retryAfterSeen,
            AuthFailures: (this.statusCodes['401'] ?? 0) + (this.statusCodes['403'] ?? 0),
            ResponseTimeP50Ms: percentile(sorted, 50),
            ResponseTimeP95Ms: percentile(sorted, 95),
        };
    }

    /** Names given by the connector plus synced objects with no fixed ID, each one time. */
    private undeclaredObjects(): string[] {
        const names = new Set(this.undeclaredObjectNames);
        for (const o of this.objects) {
            if (o.ObjectID === null) names.add(o.ObjectName);
        }
        return [...names];
    }

    private firstObjectFailureCause(): FailureCause | null {
        return this.objects.find(o => o.FailureCause !== null)?.FailureCause ?? null;
    }
}
