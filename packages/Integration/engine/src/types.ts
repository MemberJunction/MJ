import type { TransformStep } from './transforms.js';
import type { ConnectorRunSummary } from './ConnectorRunRecorder.js';
import type { WriteConstraintViolation } from '@memberjunction/core';

/** Direction of data synchronization between MJ and external system */
export type SyncDirection = 'Pull' | 'Push' | 'Bidirectional';

/** What triggers a sync run */
export type SyncTriggerType = 'Scheduled' | 'Manual' | 'Webhook';

/** Type of watermark used for incremental sync */
export type WatermarkType = 'Timestamp' | 'Cursor' | 'ChangeToken' | 'Version';

/** How to resolve conflicts when both sides have changes */
export type ConflictResolution = 'SourceWins' | 'DestWins' | 'MostRecent' | 'Manual';

/** What to do when the external system marks a record as deleted */
export type DeleteBehavior = 'SoftDelete' | 'DoNothing' | 'HardDelete';

/** Classification of the change to apply to an MJ record */
export type RecordChangeType = 'Create' | 'Update' | 'Delete' | 'Skip';

/** Status of a running integration sync */
export type IntegrationRunStatus = 'Pending' | 'In Progress' | 'Success' | 'Failed';

/** Classification of sync errors for retry/alert decisions */
export type SyncErrorCode =
    | 'VALIDATION_ERROR'
    | 'FK_CONSTRAINT_VIOLATION'
    | 'DUPLICATE_KEY'
    | 'NETWORK_TIMEOUT'
    | 'RATE_LIMIT_EXCEEDED'
    | 'CONNECTOR_ERROR'
    | 'TRANSFORM_ERROR'
    | 'MATCH_RESOLUTION_ERROR'
    | 'DATABASE_ERROR'
    | 'WRITE_VERIFICATION_ERROR'
    | 'WATERMARK_INVALID'
    | 'CONFIGURATION_ERROR'
    | 'OBJECT_UNAVAILABLE'
    /** An object reached the per-run page cap (`maxBatchesPerMap`) before the source said it was done. */
    | 'BATCH_CAP_REACHED'
    | 'UNKNOWN_ERROR';

/** Severity level of a sync error */
export type ErrorSeverity = 'Critical' | 'Warning' | 'Info';

/** Whether an error with the given code is retryable */
export function IsRetryableError(code: SyncErrorCode): boolean {
    return code === 'NETWORK_TIMEOUT' || code === 'RATE_LIMIT_EXCEEDED' || code === 'DATABASE_ERROR';
}

/**
 * Flatten an error to the text this classifier can actually read: its own message plus every
 * `cause` in the chain, plus any `code` property found along the way.
 *
 * WHY: `fetch` (undici) reports EVERY transport failure as the bare message `fetch failed` and
 * puts the real reason — `ECONNRESET`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_SOCKET`, "socket hang
 * up" — in `error.cause`. Classifying on the top-level message alone therefore saw a string that
 * matched no pattern, fell through to UNKNOWN_ERROR/Critical, and was NOT retryable: a routine
 * blip ended the object's fetch loop and the sync stopped early, reporting success on a partial
 * pull. Measured on a long-running production sync, this fired every 30-60 minutes.
 */
function ErrorTextChain(error: unknown): string {
    const parts: string[] = [];
    let current: unknown = error;
    for (let depth = 0; current != null && depth < 5; depth++) {
        if (typeof current === 'string') {
            parts.push(current);
            break;
        }
        if (current instanceof Error) {
            parts.push(current.message);
        } else if (typeof current === 'object') {
            const asRecord = current as Record<string, unknown>;
            if (typeof asRecord['message'] === 'string') parts.push(asRecord['message']);
        } else {
            parts.push(String(current));
            break;
        }
        const code = (current as Record<string, unknown>)['code'];
        if (typeof code === 'string') parts.push(code);
        const errno = (current as Record<string, unknown>)['errno'];
        if (typeof errno === 'string') parts.push(errno);
        current = (current as Record<string, unknown>)['cause'];
    }
    return parts.join(' | ');
}

/**
 * Transport-level failures that are transient by nature: the request never reached a decision,
 * so retrying is correct. Kept as an explicit list rather than a loose substring so it cannot
 * quietly swallow deterministic errors (the mistake the DATABASE_ERROR branch below already
 * had to be narrowed for).
 */
const TRANSIENT_NETWORK_SIGNALS = [
    'fetch failed',      // undici's blanket message — the real cause is in `cause`
    'socket hang up',
    'econnreset',
    'enotfound',         // DNS blip; the vendor host resolves again moments later
    'eai_again',         // transient DNS failure, explicitly retryable per getaddrinfo
    'epipe',
    'ehostunreach',
    'enetunreach',
    'etimedout',
    'und_err_',          // undici's own error family (socket, connect timeout, headers timeout)
    'terminated',        // undici body/stream termination mid-response
];

/**
 * A failed save or delete of an MJ record during a sync, carrying the database constraint it broke
 * (the entity's `LatestResult.ConstraintViolation`). The provider gives `LatestResult` a sentence
 * for people ("A Contact with this Email already exists."), not the driver's text, so
 * {@link ClassifyError} reads the kind from here to keep a duplicate a `DUPLICATE_KEY`.
 */
export class RecordWriteError extends Error {
    public readonly ConstraintViolation: WriteConstraintViolation | null;

    constructor(message: string, constraintViolation: WriteConstraintViolation | null | undefined) {
        super(message);
        this.name = 'RecordWriteError';
        this.ConstraintViolation = constraintViolation ?? null;
    }
}

/** The classification of a {@link RecordWriteError} that broke a key constraint; null otherwise. */
function classifyConstraintViolation(error: unknown): { Code: SyncErrorCode; Severity: ErrorSeverity } | null {
    if (!(error instanceof RecordWriteError) || !error.ConstraintViolation) {
        return null;
    }
    return error.ConstraintViolation.Kind === 'unique'
        ? { Code: 'DUPLICATE_KEY', Severity: 'Warning' }
        : { Code: 'FK_CONSTRAINT_VIOLATION', Severity: 'Critical' };
}

/** Classify an error from its message/type into a structured code and severity */
export function ClassifyError(error: unknown): { Code: SyncErrorCode; Severity: ErrorSeverity } {
    // A key violation the database reported is a verdict, read from its typed form.
    const constraint = classifyConstraintViolation(error);
    if (constraint) {
        return constraint;
    }
    const message = error instanceof Error ? error.message : String(error);
    const lower = ErrorTextChain(error).toLowerCase() || message.toLowerCase();

    // Checked FIRST: a transport failure carries no verdict from the server, so it must never be
    // shadowed by a keyword that happens to appear in a nested cause chain.
    if (TRANSIENT_NETWORK_SIGNALS.some(signal => lower.includes(signal))) {
        return { Code: 'NETWORK_TIMEOUT', Severity: 'Warning' };
    }

    if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('econnreset')) {
        return { Code: 'NETWORK_TIMEOUT', Severity: 'Warning' };
    }
    if (lower.includes('rate limit') || lower.includes('throttl') || lower.includes('429')) {
        return { Code: 'RATE_LIMIT_EXCEEDED', Severity: 'Warning' };
    }
    if (lower.includes('foreign key') || lower.includes('fk_') || lower.includes('reference constraint')) {
        return { Code: 'FK_CONSTRAINT_VIOLATION', Severity: 'Critical' };
    }
    if (lower.includes('duplicate') || lower.includes('unique constraint') || lower.includes('primary key')) {
        return { Code: 'DUPLICATE_KEY', Severity: 'Warning' };
    }
    // "no rows returned" from a Create's mandatory read-back (spCreate's `SELECT * FROM vw... WHERE
    // <key columns>`) is a DETERMINISTIC failure — almost always a null/mismatched key-column value
    // (the U1 class of bug: a PK column silently absent from the generated INSERT/EXEC call, so
    // `WHERE col = NULL` matches zero rows). Retrying the SAME write with the SAME inputs reproduces
    // the SAME miss every time — this is NOT a transient condition. Checked BEFORE the generic
    // 'sql'-substring catch-all below (which this message would otherwise match, since the mssql
    // driver's own error text is "SQL Error: ..."), and deliberately excluded from
    // `IsRetryableError` — misclassifying it as `DATABASE_ERROR` sends it through exponential-backoff
    // retry for the full retry budget before dead-lettering, burning many minutes for a failure that
    // was never going to resolve on retry.
    if (lower.includes('no rows returned')) {
        return { Code: 'WRITE_VERIFICATION_ERROR', Severity: 'Critical' };
    }
    if (lower.includes('validation') || lower.includes('validate')) {
        return { Code: 'VALIDATION_ERROR', Severity: 'Warning' };
    }
    if (lower.includes('transform') || lower.includes('mapping')) {
        return { Code: 'TRANSFORM_ERROR', Severity: 'Warning' };
    }
    if (lower.includes('match') || lower.includes('resolve')) {
        return { Code: 'MATCH_RESOLUTION_ERROR', Severity: 'Warning' };
    }
    if (lower.includes('watermark') || lower.includes('invalid watermark')) {
        return { Code: 'WATERMARK_INVALID', Severity: 'Warning' };
    }
    if (lower.includes('configuration') || lower.includes('config')) {
        return { Code: 'CONFIGURATION_ERROR', Severity: 'Critical' };
    }
    // Genuinely transient/connection-level signals only — NOT a bare 'sql' substring, which matches
    // almost any DB-flavored error message (including the deterministic one above) and made this
    // catch-all classify far too much as retryable.
    if (lower.includes('connect') || lower.includes('econnrefused') || lower.includes('deadlock')
        || lower.includes('connection') || lower.includes('pool')) {
        return { Code: 'DATABASE_ERROR', Severity: 'Critical' };
    }
    if (lower.includes('connector')) {
        return { Code: 'CONNECTOR_ERROR', Severity: 'Critical' };
    }
    return { Code: 'UNKNOWN_ERROR', Severity: 'Critical' };
}

/** A record fetched from an external system */
export interface ExternalRecord {
    /** Unique identifier in the external system */
    ExternalID: string;
    /** Object type name in the external system (e.g., "Contact", "Company") */
    ObjectType: string;
    /** Field name→value pairs from the external system */
    Fields: Record<string, unknown>;
    /** When this record was last modified externally */
    ModifiedAt?: Date;
    /** Whether this record has been deleted in the external system */
    IsDeleted?: boolean;
}

/** A record that has been mapped from external fields to MJ entity fields */
export interface MappedRecord {
    /** The original external record */
    ExternalRecord: ExternalRecord;
    /** Target MJ entity name */
    MJEntityName: string;
    /** Fields mapped to MJ entity field names */
    MappedFields: Record<string, unknown>;
    /** What kind of change to apply */
    ChangeType: RecordChangeType;
    /** ID of an existing MJ record if matched */
    MatchedMJRecordID?: string;
    /**
     * True when key-field or duplicate-detection matching found multiple distinct candidate
     * records in the destination entity (spec §11 / §19.5).
     */
    AmbiguousMatch?: boolean;
    /**
     * Candidate MJ record IDs when `AmbiguousMatch === true`.
     */
    AmbiguousCandidateIDs?: string[];
    /**
     * Source keys the record returned that have NO active field map — the "extra" fields
     * the target table has no column for (yet). Computed at {@link MapSingleRecord} as
     * `keys(ExternalRecord.Fields) − active map SourceFieldNames`. Empty/undefined in the
     * common case (everything mapped). When non-empty, the engine parks it as JSON in the
     * `__mj_integration_CustomOverflow` system column so a post-sync RSU pass can promote
     * pervasive keys to real columns. Backend staging only — see {@link CustomOverflow}.
     */
    UnmappedFields?: Record<string, unknown>;
    /**
     * #5202 — the source flags this record as deleted (entity-map Configuration `sourceDeleteField` /
     * `sourceDeleteValue`) and the map's DeleteBehavior is SoftDelete: the row is written tombstoned.
     */
    SourceDeleted?: boolean;
}

/**
 * Per-key statistics for CUSTOM (unmapped) source keys observed during a sync — aggregated
 * IN MEMORY across every fetched record, REGARDLESS of whether the row was written or the
 * content-hash fast path skipped it. Custom-overflow behaviour: a newly-appearing custom
 * column must NOT affect the row-hash match (so unchanged rows stay skip-cheap), yet its
 * presence + sizing statistics must still surface as a promotion candidate at sync end. This
 * out-of-band aggregation is what makes both true at once — candidates and generous sizing
 * stats exist even when every row was skipped.
 */
export interface CustomKeyStat {
    /** The unmapped source key as it appears in `ExternalRecord.Fields`. */
    Key: string;
    /** Records in which the key appeared with a non-null value. */
    Occurrences: number;
    /** Total records scanned for this entity map this run. */
    TotalRecords: number;
    /** Longest observed String(value).length — sizes the future column generously. */
    MaxLength: number;
    /** Bounded sample of observed values, for type inference at promotion time. */
    SampleValues: unknown[];
}

/** Aggregate result of a sync operation */
export interface SyncResult {
    /** Whether the overall sync completed without fatal errors */
    Success: boolean;
    /** Summary error message when the sync fails or completes with errors */
    ErrorMessage?: string;
    /**
     * Objects whose fetch stopped early, so their result set for this run is INCOMPLETE.
     *
     * Not a failure — the watermark is held and the unfetched window retries next run — but the
     * run cannot be reported as an unqualified success either. Without this, a nightly sync that
     * abandons sixteen objects reads as a clean Success with a small TotalRecords, and the only
     * evidence is a warning buried in the event stream.
     */
    IncompleteObjects?: string[];
    /** The CompanyIntegrationRun ID created for this sync */
    RunID?: string;
    /** Total records processed */
    RecordsProcessed: number;
    /** New records created in MJ */
    RecordsCreated: number;
    /** Existing records updated in MJ */
    RecordsUpdated: number;
    /** Records deleted/soft-deleted in MJ */
    RecordsDeleted: number;
    /** Records that encountered errors */
    RecordsErrored: number;
    /** Records that were skipped */
    RecordsSkipped: number;
    /** Details of individual record errors */
    Errors: SyncRecordError[];
    /** Watermark value after this sync for incremental next-run */
    WatermarkAfter?: string;
    /** Per-entity-map results breakdown */
    EntityMapResults?: EntityMapSyncResult[];
    /** What the connector did during the run. Set on the result of a full run only. */
    Analytics?: ConnectorRunSummary;
    /** Duration of the sync in milliseconds */
    Duration?: number;
    /**
     * True if this map hit a rate-limit/throttle during fetch. Feeds the per-layer AIMD controller
     * so a throttle (not just a per-request token-bucket backoff) also reduces in-flight concurrency.
     * Transient signal — not persisted.
     */
    Throttled?: boolean;
    /**
     * Outcome of the post-sync custom-column promotion pass (gaps.md §2). Present only when a
     * promotion callback is registered AND ran; undefined for a customs-free sync (the common
     * case). Lets the resolver surface SchemaUpdatePending to the client.
     */
    SchemaUpdate?: SchemaPromotionResult;
    /**
     * Custom (unmapped) source keys observed this run, keyed by target MJ entity name — the
     * out-of-band candidate statistics gathered regardless of row writes/skips (see
     * {@link CustomKeyStat}). Undefined for a customs-free sync.
     */
    CustomKeyStats?: Record<string, CustomKeyStat[]>;
}

/** Outcome of the post-sync custom-column promotion pass (gaps.md §2 / M2). */
export interface SchemaPromotionResult {
    /** Whether any new column was promoted to real schema this run. */
    Promoted: boolean;
    /** The columns promoted, per target entity. */
    ColumnsAdded: Array<{ EntityName: string; ColumnName: string }>;
    /**
     * Whether a schema change was applied that needs an MJAPI restart for the new columns to
     * be exposed over GraphQL — surfaced so the client reads the restart as intentional, not a
     * crash. False when nothing was promoted. (Restart orchestration itself: M3.)
     */
    SchemaUpdatePending: boolean;
    /** Non-fatal detail when promotion was attempted but partially/fully failed. */
    Message?: string;
    /**
     * Non-fatal problems encountered during promotion (RSU/DDL failure, IOF or field-map save
     * failure, per-pass churn-cap deferral, a missing entity map). The engine surfaces each as a
     * structured SyncWarning on the run stream so the operator sees what didn't promote — promotion
     * NEVER fails the sync, but a swallowed problem must not be invisible.
     */
    Warnings?: string[];
}

/**
 * Server-registered hook that runs the post-sync custom-column promotion (gaps.md §2). The
 * engine never depends on RSU/CodeGen — the server registers an implementation that performs
 * the coverage scan → RSU ADD COLUMN → IOF/field-map. Self-gated INSIDE the callback: a cheap
 * EXISTS over the overflow column means a customs-free sync does no promotion work, so the
 * two-stage process collapses to single-stage (1×) when there is nothing to promote.
 *
 * ContextUser/Provider are typed `unknown` to avoid a circular import; the engine passes a real
 * UserInfo / IMetadataProvider and the server implementation narrows them back.
 */
export type PostSyncSchemaPromotionCallback = (ctx: {
    CompanyIntegrationID: string;
    ContextUser: unknown;
    SyncedEntityNames: string[];
    Provider?: unknown;
    /**
     * The sync's in-memory custom-key statistics (keyed by entity name). Supplements the
     * overflow-column scan: with the Content-hash basis (overflow excluded from matching),
     * unchanged rows never write their overflow JSON, so the column scan alone under-reports —
     * these stats carry the candidates + sizing evidence for exactly those skipped rows.
     */
    CustomKeyStats?: Record<string, CustomKeyStat[]>;
}) => Promise<SchemaPromotionResult>;

/** Per-entity-map result within a sync run */
export interface EntityMapSyncResult {
    /** The entity map ID */
    EntityMapID: string;
    /** External object name */
    ExternalObjectName: string;
    /** Target MJ entity name */
    EntityName: string;
    /** Whether this entity map synced without errors */
    Success: boolean;
    /** Record counts for this entity map */
    RecordsProcessed: number;
    RecordsCreated: number;
    RecordsUpdated: number;
    RecordsDeleted: number;
    RecordsErrored: number;
    RecordsSkipped: number;
    /** Duration of this entity map sync in milliseconds */
    Duration?: number;
}

/** Error details for a single record during sync */
export interface SyncRecordError {
    /** External system record identifier */
    ExternalID: string;
    /** The intended change type that failed */
    ChangeType: RecordChangeType;
    /** Human-readable error description */
    ErrorMessage: string;
    /** Structured error code for programmatic handling */
    ErrorCode: SyncErrorCode;
    /** Severity of this error */
    Severity: ErrorSeverity;
    /** The external record that caused the error, if available */
    ExternalRecord?: ExternalRecord;
}

/** Direction phase of a per-map progress update */
export type SyncProgressPhase = 'Pull' | 'Push';

/** Progress tracking for a running sync operation */
export interface SyncProgress {
    /** Index of the current entity map being processed (0-based) */
    EntityMapIndex: number;
    /** Total number of entity maps to process */
    TotalEntityMaps: number;
    /** Number of records processed in the current entity map */
    RecordsProcessedInCurrentMap: number;
    /** Total records known for the current entity map (0 when indeterminate while fetching) */
    TotalRecordsInCurrentMap: number;
    /** Overall percent complete (0-100) */
    PercentComplete: number;
    /** ID of the entity map emitting this progress update */
    EntityMapID?: string;
    /** Display name of the external object or MJ entity being processed */
    EntityName?: string;
    /** Direction phase for this tick so bidirectional pull and push accumulate independently */
    Phase?: SyncProgressPhase;
    /** Cumulative records created in the current map and phase */
    RecordsCreatedInCurrentMap?: number;
    /** Cumulative records updated in the current map and phase */
    RecordsUpdatedInCurrentMap?: number;
    /** Cumulative records deleted in the current map and phase */
    RecordsDeletedInCurrentMap?: number;
    /** Cumulative records skipped in the current map and phase */
    RecordsSkippedInCurrentMap?: number;
    /** Cumulative records errored in the current map and phase */
    RecordsErroredInCurrentMap?: number;
    /** True when emitted as the map starts work (before its first batch completes) */
    MapStarted?: boolean;
    /** True when the map has finished all phases */
    MapCompleted?: boolean;
}

/** Callback for progress tracking during sync */
export type OnProgressCallback = (progress: SyncProgress) => void;

/** Per-entity-map progress summary persisted inside SyncProgressSnapshot */
export interface MapProgressSummary {
    EntityMapID: string;
    EntityName: string;
    Processed: number;
    Created: number;
    Updated: number;
    Deleted: number;
    Skipped: number;
    Errored: number;
    Completed: boolean;
}

/** Snapshot of sync progress for a connector — persisted to ProgressJSON and mirrored in memory */
export interface SyncProgressSnapshot {
    StartedAt: Date;
    CurrentEntity: string;
    EntityMapsTotal: number;
    EntityMapsCompleted: number;
    RecordsProcessed: number;
    RecordsCreated: number;
    RecordsUpdated: number;
    RecordsDeleted?: number;
    RecordsErrored: number;
    /**
     * Records the sync decided not to write because the content hash matched or a filter excluded them.
     */
    RecordsSkipped: number;
    TriggerType: string;
    /**
     * The run this progress belongs to, when it is known.
     */
    RunID?: string;
    /** Live execution state of the run ('Queued' | 'In Progress'). */
    Status?: 'Queued' | 'In Progress';
    /** Bounded per-map live breakdown used for UI display and non-double-counted resume seeding. */
    Maps?: MapProgressSummary[];
}

/** Notification event type — what triggered the notification */
export type SyncNotificationEvent = 'SyncCompleted' | 'SyncFailed' | 'SyncCompletedWithErrors';

/** Severity level for a sync notification */
export type SyncNotificationSeverity = 'Info' | 'Warning' | 'Error';

/** Notification emitted after a sync run completes or fails */
export interface SyncNotification {
    /** What happened to trigger this notification */
    Event: SyncNotificationEvent;
    /** Overall severity */
    Severity: SyncNotificationSeverity;
    /** ID of the CompanyIntegration that was synced */
    CompanyIntegrationID: string;
    /** ID of the run record created for this sync */
    RunID: string;
    /** Human-readable summary suitable for email subject lines */
    Subject: string;
    /** Full text body — formatted for human consumption */
    Body: string;
    /** The aggregate sync result for programmatic access */
    Result: SyncResult;
    /** When the notification was emitted */
    OccurredAt: Date;
}

/** Callback invoked after a sync run completes (success or failure) */
export type OnNotificationCallback = (notification: SyncNotification) => void;

/** Options for controlling integration sync behavior */
export interface IntegrationSyncOptions {
    /** Restrict sync to specific entity map IDs. If omitted, all enabled maps are synced. */
    EntityMapIDs?: string[];
    /** Force a full sync, ignoring watermarks. Defaults to false. */
    FullSync?: boolean;
    /** Links this sync run to a ScheduledJobRun for traceability. */
    ScheduledJobRunID?: string;
    /**
     * Override sync direction for all entity maps in this run.
     * If omitted, each entity map's own SyncDirection is used.
     * Pull = external → MJ only. Push = MJ → external only. Bidirectional = both.
     */
    SyncDirection?: 'Pull' | 'Push' | 'Bidirectional';
    /**
     * Expected maximum runtime for this sync, in minutes. Sizes the run's OWNERSHIP LEASE
     * (durable-run claim/renew): the lease is max(engine default, this value), so a run with a
     * known long single batch is not falsely reclaimed as dead by the stale sweep while a batch
     * is still in flight. The lease is renewed on a timer regardless; this only raises the
     * worst-case window a crashed run stays unclaimed. Omit for the engine default.
     */
    MaxRuntimeMinutes?: number;
}

// ─── Source Schema Introspection Types ──────────────────────────────
// These types define the schema introspection contract for connectors.
// Used by the Schema Builder (packages/Integration/schema-builder) to
// generate DDL, soft FKs, and metadata files.

/** Top-level container returned by a connector's IntrospectSchema(). */
export interface SourceSchemaInfo {
    /** All objects (tables, API entities) discovered in the source system. */
    Objects: SourceObjectInfo[];
    /**
     * §7 — TRUE only when this schema is an AUTHORITATIVE live enumeration of the FULL gamut the
     * credentials expose (a real list/describe endpoint that returns everything accessible). When true,
     * a comprehensive refresh may DEACTIVATE declared/discovered objects/fields ABSENT from it (the
     * source genuinely dropped them). When false/undefined — the default, and the case for stubbed
     * discovery (`DiscoverObjects` returns nothing) or a CACHE-DRIVEN IntrospectSchema (which just
     * re-reads persisted metadata) or any partial/scoped discovery — deactivation is FORBIDDEN, because
     * absence proves nothing and would wrongly wipe the Declared metadata that is the only source.
     * Set by the connector's `DiscoveryIsAuthoritative` getter; never assume true.
     */
    IsAuthoritative?: boolean;
    /**
     * TRUE when the connector handed each object to {@link IntrospectSchemaOptions.OnObject} as it
     * was built instead of accumulating it. `Objects` then holds only what was NOT streamed — empty
     * for both base implementations — so a caller that passed a handler must read this before
     * treating an empty `Objects` as "the source has nothing".
     *
     * Falsy when no handler was passed, and also when a connector override ignored the handler and
     * accumulated anyway; either way `Objects` is the whole schema, exactly as before the seam.
     */
    Streamed?: boolean;
}

/** Options controlling scope of IntrospectSchema. */
export interface IntrospectSchemaOptions {
    /**
     * When set, restricts introspection (and any per-object describe calls)
     * to this subset of object names. When omitted/empty, describes all
     * objects the connector can discover — which for large systems (e.g.
     * Salesforce with ~1,800 sobjects) is expensive. Prefer passing the
     * user-selected subset whenever possible.
     */
    ObjectNames?: string[];
    /**
     * U11 — optional live progress callback: invoked after each object's describe completes
     * (or is skipped) with (scanned, total). Lets a caller drive a DETERMINATE discovery bar
     * ("scanned N of M objects") instead of an indeterminate spinner. Best-effort — the
     * default IntrospectSchema invokes it; connector overrides may or may not.
     */
    OnProgress?: (scanned: number, total: number) => void;
    /**
     * Optional streaming handler. When supplied, the base implementations hand each object to it
     * as soon as that object is built, AWAIT it, and then drop the object instead of adding it to
     * `SourceSchemaInfo.Objects` — so a caller that persists inside the handler holds one object
     * (per describe in flight) instead of the whole catalog. The result carries `Streamed: true`.
     *
     * Opt-in on purpose. Without a handler nothing changes, and a connector override that never
     * forwards this option simply returns a populated schema with `Streamed` falsy — overrides in
     * other repositories keep working untouched.
     */
    OnObject?: (obj: SourceObjectInfo) => Promise<void>;
}

/** One source object (table, API entity) discovered during introspection. */
export interface SourceObjectInfo {
    /** Name in the source system (e.g., "deals", "MemberList"). */
    ExternalName: string;
    /** Human-readable label (e.g., "Deals", "Members"). */
    ExternalLabel: string;
    /** Human-readable description of the object's purpose (used for sp_addextendedproperty on the table). */
    Description?: string;
    /** Fields/columns in the source object. */
    Fields: SourceFieldInfo[];
    /** Primary key field name(s). */
    PrimaryKeyFields: string[];
    /** Foreign key relationships to other source objects. */
    Relationships: SourceRelationshipInfo[];
    /**
     * Source field name that marks "last changed" for incremental sync.
     * When introspecting a source whose docs (or describe response) name a
     * watermark field, surface it here so SchemaBuilder/IntegrationSchemaSync
     * can populate IntegrationObject.IncrementalWatermarkField. Leave undefined
     * when the source does not expose a documented watermark.
     */
    IncrementalWatermarkField?: string;
    /**
     * Whether `Fields` is the object's COMPLETE column list for this account.
     *
     * Sources fall into three shapes and only the source knows which it is:
     *   - it describes no columns at all (declared metadata is the whole truth),
     *   - it returns only the account's CUSTOM columns (additive — the standard columns
     *     still exist, the source simply did not restate them),
     *   - it returns the full mapping (a column absent here is genuinely gone).
     *
     * Only the third shape may deactivate columns. This was previously INFERRED from
     * "the field list came back non-empty", which cannot tell the second shape from the
     * third — so a custom-only source looked authoritative and its standard columns were
     * candidates for deactivation.
     *
     * Undefined means the object has not said, and the CONNECTOR's claim
     * (`DiscoveryIsAuthoritative`, surfaced as `SourceSchemaInfo.IsAuthoritative`) is inherited:
     * a connector affirming it returns the complete gamut is affirming it for the fields the same
     * describe call returned. Since that claim defaults to false and a scoped introspection forces
     * it false, an undeclared object under a non-affirming connector is still never deactivated.
     *
     * So set this `false` explicitly on an object whose describe is custom-only while the rest of
     * the connector's discovery is complete — that is the one case the inherited claim gets wrong.
     */
    FieldsAreAuthoritative?: boolean;
}

/** One field/column in a source object discovered during introspection. */
export interface SourceFieldInfo {
    /** Field name in the source system. */
    Name: string;
    /** Human-readable label. */
    Label: string;
    /** Human-readable description of the field's purpose (used for sp_addextendedproperty on the column). */
    Description?: string;
    /** Generic source type (e.g., "string", "integer", "datetime", "boolean"). */
    SourceType: string;
    /**
     * Whether the field must be provided when creating a new record.
     * Semantically distinct from AllowsNull — see ExternalFieldSchema.IsRequired.
     */
    IsRequired: boolean;
    /**
     * Whether NULL is a permitted value at rest. Distinct from IsRequired.
     * Undefined ⇒ source did not declare; default to permissive (nullable).
     * Honest gap rather than fabricated NOT NULL.
     */
    AllowsNull?: boolean;
    /** Maximum length for string types (null if not applicable). */
    MaxLength: number | null;
    /** Precision for numeric types (null if not applicable). */
    Precision: number | null;
    /** Scale for numeric types (null if not applicable). */
    Scale: number | null;
    /** Default value expression (null if none). */
    DefaultValue: string | null;
    /**
     * Whether this field is part of the primary key.
     *
     * `undefined` means the SOURCE HAD NO OPINION (a sample/list API that doesn't
     * report PKs) — semantically distinct from an explicit `false` (the source
     * affirmed it is NOT a PK). The persist overlay (`decideBooleanOverlay`)
     * treats `undefined` as no-opinion so a Declared `true` survives; coercing
     * silence to `false` here is the U1 bug that wiped declared PKs (the
     * keyless-entity root). Never write `?? false` when mapping into this field.
     */
    IsPrimaryKey?: boolean;
    /**
     * Whether this field is constrained as unique. Distinct from IsPrimaryKey —
     * an object can have several unique fields (email, phone) of which only one
     * is the PK. Both flags should be set independently when the source distinguishes
     * them; SchemaBuilder uses this for DDL UNIQUE constraint emission.
     */
    IsUniqueKey?: boolean;
    /**
     * Whether the field is read-only (computed, system-managed, or otherwise
     * not user-writable). Affects whether the field is included in
     * Create/Update operation bodies.
     */
    IsReadOnly?: boolean;
    /**
     * Whether this field is a foreign key. `undefined` = the source had no
     * opinion (see IsPrimaryKey) — distinct from an affirmed `false`.
     */
    IsForeignKey?: boolean;
    /** If FK, which source object it references (null if not a FK). */
    ForeignKeyTarget: string | null;
    /**
     * How the sync engine should treat this field.
     *
     * - undefined / 'Sync' — normal behaviour (map, hash, persist).
     * - 'Exclude' — the field is stripped from every fetched record BEFORE field
     *   mapping. It reaches neither the mapped row, nor the CustomOverflow column,
     *   nor the content-hash basis, so it stops influencing change detection.
     *
     * For payload a connector knows to be worthless or redundant at the field level:
     * vendor UI state riding along on every record (Totara `preferences` — file-picker
     * recents on 100% of rows), cosmetic configuration (`courseformatoptions`), or an
     * embedded collection that re-derives an object already synced in its own right
     * (`enrolledcourses` re-deriving Enrolled_Users). Exclusion — not field-map
     * deactivation, which merely REROUTES the value into CustomOverflow, from which
     * the custom-column promoter can resurrect it.
     *
     * Persisted into IntegrationObjectField.Configuration (JSON) by schema sync, so
     * no migration is needed and existing installs pick it up on their next sync.
     */
    SyncDirective?: 'Sync' | 'Exclude';
}

/** One foreign key relationship in a source object. */
export interface SourceRelationshipInfo {
    /** Field in this object that references another object. */
    FieldName: string;
    /** Target source object name. */
    TargetObject: string;
    /** Target field name (usually the PK). */
    TargetField: string;
}

// ─── CRUD & Search Types ─────────────────────────────────────────────
// Standardized types for connector CRUD operations and search.
// Connectors that support write or search operations use these types.

/** Context for a CRUD operation against an external system */
export interface CRUDContext {
    /** The company integration entity providing connection details */
    CompanyIntegration: unknown; // MJCompanyIntegrationEntity (avoids circular import)
    /** External object name to operate on */
    ObjectName: string;
    /** User context for authorization */
    ContextUser: unknown; // UserInfo (avoids circular import)
}

/** Context for creating a record in an external system */
export interface CreateRecordContext extends CRUDContext {
    /** Field values for the new record */
    Attributes: Record<string, unknown>;
    /** Optional relationship data (JSON:API relationships, FK references, etc.) */
    Relationships?: Record<string, unknown>;
}

/** Context for updating a record in an external system */
export interface UpdateRecordContext extends CRUDContext {
    /** External ID of the record to update */
    ExternalID: string;
    /** Field values to update */
    Attributes: Record<string, unknown>;
    /** Optional relationship data to update */
    Relationships?: Record<string, unknown>;
}

/**
 * Context for upserting a record in an external system — a single idempotent
 * create-or-update keyed by a unique business property (not the system PK).
 *
 * Upsert exists to define create-then-update race conditions out of existence:
 * a search-then-create sequence has a window in which a concurrent writer can
 * create the same record, producing a duplicate-key conflict (e.g. HubSpot
 * `409 Contact already exists`). A single keyed upsert call has no such window.
 */
export interface UpsertRecordContext extends CRUDContext {
    /** Field values for the record (must include the upsert-key property's value) */
    Attributes: Record<string, unknown>;
    /**
     * The unique business property to match on (e.g. 'email' for HubSpot contacts).
     * Optional override; when omitted, the connector resolves a per-object default
     * from its own metadata. Connectors that cannot resolve a default MUST fail loudly.
     */
    IDProperty?: string;
    /** Optional relationship data */
    Relationships?: Record<string, unknown>;
}

/** Context for deleting a record from an external system */
export interface DeleteRecordContext extends CRUDContext {
    /** External ID of the record to delete */
    ExternalID: string;
}

/** Context for retrieving a single record from an external system */
export interface GetRecordContext extends CRUDContext {
    /** External ID of the record to retrieve */
    ExternalID: string;
}

/** Result of a CRUD operation (create, update, or delete) */
export interface CRUDResult {
    /** Whether the operation succeeded */
    Success: boolean;
    /** External ID of the created/updated record */
    ExternalID?: string;
    /** Error message if the operation failed */
    ErrorMessage?: string;
    /** HTTP status code (for REST connectors) or operation-specific code */
    StatusCode: number;
}

/** Context for searching records in an external system */
export interface SearchContext extends CRUDContext {
    /** Filter predicates (connector-specific format) */
    Filters: Record<string, string>;
    /** Sort expression (connector-specific format) */
    Sort?: string;
    /** Page number (1-based) */
    Page?: number;
    /** Maximum records per page */
    PageSize?: number;
}

/** Result of a search operation */
export interface SearchResult {
    /** Matching records */
    Records: ExternalRecord[];
    /** Total number of matching records (may exceed returned count) */
    TotalCount: number;
    /** Whether more pages of results exist */
    HasMore: boolean;
}

/** Context for listing records from an external system with pagination */
export interface ListContext extends CRUDContext {
    /** Maximum records to return per page */
    PageSize?: number;
    /** Opaque cursor for cursor-based pagination (returned from previous ListResult) */
    Cursor?: string;
    /** Sort expression (connector-specific format) */
    Sort?: string;
    /** Optional filter expression (connector-specific, e.g., for filtered list variants like "Deals by Company") */
    Filter?: Record<string, string>;
}

/** Result of a list operation */
export interface ListResult {
    /** Records in this page */
    Records: ExternalRecord[];
    /** Whether more pages exist */
    HasMore: boolean;
    /** Opaque cursor for fetching the next page */
    NextCursor?: string;
    /** Total number of matching records, if known */
    TotalCount?: number;
}

/** A default field mapping returned by a connector's discovery */
export interface DefaultFieldMapping {
    /** Field name in the external system */
    SourceFieldName: string;
    /** Corresponding MJ entity field name */
    DestinationFieldName: string;
    /** Optional transform pipeline to apply */
    TransformPipeline?: TransformStep[];
    /** Whether this field is used for record matching */
    IsKeyField?: boolean;
}
