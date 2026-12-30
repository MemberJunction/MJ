import { AsyncLocalStorage } from 'node:async_hooks';
import { RefreshCatalogScope, RunInWarmedCatalogScope, UnpinCatalogObjects, WarmCatalogObject } from './CatalogScope.js';
import { CompositeKey, DatabaseProviderBase, IMetadataProvider, LogError, LogStatusEx, Metadata, RunView, type UserInfo, TransactionGroupBase, BaseEntity, EntitySaveOptions, EntityDeleteOptions } from '@memberjunction/core';
import { RunOwnershipLostError, RunOwnershipService, type TerminalRunStatus } from './RunOwnershipService.js';
import { BaseSingleton, EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { IntegrationEngineBase, type DeclaredDriftField } from '@memberjunction/integration-engine-base';
import {
    DeriveIntegrationSchemaName,
    type MJCompanyIntegrationEntity,
    type MJCompanyIntegrationEntityMapEntity,
    type MJCompanyIntegrationFieldMapEntity,
    type MJCompanyIntegrationRunEntity,
    type MJCompanyIntegrationRunDetailEntity,
    type MJCompanyIntegrationRecordMapEntity,
    type MJCompanyIntegrationSyncWatermarkEntity,
    type MJIntegrationEntity,
    type MJIntegrationSourceTypeEntity,
    type MJIntegrationObjectEntity,
    type MJIntegrationObjectFieldEntity,
} from '@memberjunction/core-entities';
import type {
    ICompanyIntegrationEntityMap,
    ICompanyIntegrationFieldMap,
} from './entity-types.js';
import type {
    SyncResult,
    MappedRecord,
    ExternalRecord,
    SyncTriggerType,
    SyncProgress,
    SyncProgressPhase,
    MapProgressSummary,
    OnProgressCallback,
    OnNotificationCallback,
    SyncNotification,
    WatermarkType,
    IntegrationSyncOptions,
    EntityMapSyncResult,
    SyncProgressSnapshot,
    SchemaPromotionResult,
    PostSyncSchemaPromotionCallback,
} from './types.js';
import { ClassifyError, IsRetryableError, RecordWriteError } from './types.js';
import { SyncProgressAggregator, type PriorMapSeed } from './SyncProgressAggregator.js';
import { WithRetry } from '@memberjunction/network-utils';
import { DecideKeylessRefusal, DescribeKeylessRefusal, MissingKeyFieldNames, type KeyFieldLike } from './KeylessRecordGuard.js';
import { WithTimeout, OperationTimeoutError, DEFAULT_OPERATION_TIMEOUTS } from './BaseIntegrationConnector.js';
import { ConnectorFactory } from './ConnectorFactory.js';
import { ConnectorRunRecorder, HTTPStatusFromError, type ConnectorObjectOutcome } from './ConnectorRunRecorder.js';
import { BaseRESTIntegrationConnector } from './BaseRESTIntegrationConnector.js';
import { ResolveConnectorVersion, ResolvePackageVersion } from './ConnectorVersion.js';
import { FieldMappingEngine } from './FieldMappingEngine.js';
import { CollectUnmergedAttributes, ComputeThreeWayFieldMerge, CreateMJFieldReader, ValuesEqual, type ThreeWayFieldMapping } from './ThreeWayMerge.js';
import { MatchEngine } from './MatchEngine.js';
import { WatermarkService } from './WatermarkService.js';
import { SyncLogger } from './SyncLogger.js';
import { ReadResourcePressure, EvaluatePressure } from './ResourcePressure.js';
import { RunMemoryControl } from './RunMemoryControl.js';
import { CONTENT_HASH_COLUMN, INSTANCE_CODE_COLUMN, ComputeContentHash } from './ContentHash.js';
import { RecordMapBatch } from './RecordMapBatch.js';
import { BuildContentHashPrefetchFilter, QuoteTextLiteral } from './prefetchFilter.js';
import { SerializeKeyValue } from './KeySerialization.js';
import { CUSTOM_OVERFLOW_COLUMN, ReconcileOverflowValue, FoldCustomKeyStats, type CustomKeyAccumulator } from './CustomOverflow.js';
import { DetachString } from './DetachString.js';
import { ComputeExcludedSourceNames } from './SyncDirectives.js';
import { DescribeUnbindableFieldMaps, FindUnbindableFieldMaps } from './FieldMapValidation.js';
import { PartitionRecords, PartitionRollupHash, DiffPartitions, PartitionKeyForIdentity } from './HashDiff.js';
import { RateLimiter } from '@memberjunction/network-utils';
import { AdaptiveConcurrencyController, RunAdaptive } from './AdaptiveConcurrency.js';
import { mostRecentWinner, type RecencyWinner } from './ConflictRecency.js';
import { IntegrationProgressEmitter } from '@memberjunction/integration-progress-artifacts';
import type { BaseIntegrationConnector, FetchContext, FetchBatchResult } from './BaseIntegrationConnector.js';
import { CollapseDuplicateIdentities } from './BatchIdentity.js';
import { ApplyRecordFilter, ParseRecordFilter, type RecordFilterCondition } from './RecordFilter.js';
import { HasPullEligibleFieldMaps, SelectPushFieldMappings } from './FieldMapEligibility.js';
import { CollectRequestedSourceFields } from './RequestedSourceFields.js';
import {
    ApplyResolvedReferences, DescribeUnresolvedReference, LoadReferenceLookups, ParseReferenceFields,
    type ReferenceField,
} from './ReferenceResolver.js';
import { WriteSerializer } from './WriteSerializer.js';
import { ResumeConcurrency, RunResumesBounded } from './ResumeConcurrency.js';

/** Default batch size for fetching records from external systems */
const DEFAULT_BATCH_SIZE = 200;

/**
 * Per-run execution context carried through the engine's async call chain via
 * AsyncLocalStorage (PR 1 item 7 — per-run connections and write chains; no shared
 * `_provider` instance state).
 */
interface EngineRunContext {
    /** The run's own provider. Every helper inside the run resolves ProviderToUse from here. */
    provider: IMetadataProvider;
    /** Durable-run ownership (claim/lease/fence) — set once the run row is claimed. */
    ownership?: RunOwnershipService;
    /** Local abort plumbing, driven by the DB cancel/fence signals + heartbeat loss. */
    abortController: AbortController;
    /** Monotonic local progress snapshot, persisted (throttled) to the run row's ProgressJSON. */
    progressSnapshot: SyncProgressSnapshot;
    /** Per-map, phase-aware live accumulator that derives progressSnapshot. */
    progressAggregator: SyncProgressAggregator;
    /** True once a cooperative cancel (CancelRequestedAt) has been observed. */
    cancelRequested: boolean;
    /** True once a boundary/heartbeat discovered the lease was reclaimed — writes must stop. */
    ownershipLost: boolean;
    /**
     * The batch's write group, when the connection opted into batched writes.
     *
     * Present only for the span of one apply batch. Enrolling an entity in it makes `Save()` defer
     * its WRITE to `Submit()` while still running everything else `Save()` does — validation, row
     * scope, `GenerateSaveSQL` producing the generated CRUD procedure call, and `OnAfterSaveExecute`
     * when the result returns. It rides the run context rather than a parameter for the reason
     * stated above: the entity is constructed several frames below the code that owns the batch.
     */
    writeGroup?: TransactionGroupBase;
    /**
     * When true, every save/delete this run performs suppresses the per-write side effects that
     * have no value on machine writes — the Record Change (audit) row and the geocode lookup —
     * via EntitySaveOptions/EntityDeleteOptions, NOT by touching entity flags. The capabilities
     * stay fully on for every other writer: a human editing the same record mid-sync is still
     * audited and geocoded, because their save never carries these options. Set from the
     * connection's `Configuration.writeSideEffects === 'suppressed'` (fail-closed: anything else,
     * including absent or malformed config, keeps the side effects on).
     */
    suppressWriteSideEffects?: boolean;
}

/**
 * Hard ceiling on records the opt-in partitionReconcile (Merkle) mode may accumulate in RAM
 * before it fails loud rather than risking an OOM crash. That mode buffers the ENTIRE fetched
 * set (see applyViaPartitionReconcile) — intended for watermark-less small/medium objects. This
 * cap is generous (well above the "tens of thousands" the mode targets); crossing it means the
 * object is too large for partitionReconcile and the operator should disable it (the default
 * streaming path has no such limit). Turns a silent OOM into an actionable error.
 */
const PARTITION_RECONCILE_MAX_ACCUMULATION = 500_000;

/**
 * Ceiling on the in-memory set of fetched ExternalIDs used for full-sync orphan detection. Past this,
 * we stop tracking + skip the orphan sweep for that entity-map (surfaced as a SyncWarning) rather than
 * grow the set unbounded and risk OOM on a multi-million-row full sync. Incremental syncs don't build
 * this set; only full-sync / partition-reconcile do. Generous on purpose — most objects never hit it.
 */
const ORPHAN_DETECTION_MAX_IDS = 1_000_000;

/**
 * Cap on the retained per-record error SAMPLE in the aggregate run result. RecordsErrored keeps the
 * true count; only this many error objects are kept for diagnostics (FinalizeRun persists the first
 * 100). Prevents a multi-million-row failing run from holding every error object in RAM.
 */
const MAX_AGGREGATE_ERRORS = 200;

/**
 * In-memory safety ceiling for a FULL push (every row of an MJ entity is loaded into RAM before
 * pushing). Past this we fail loud + actionable instead of risking an OOM. Env-overridable for the
 * rare legitimate large full push. The proper long-term fix is a streaming/keyset push.
 */
const FULL_PUSH_MAX_RECORDS = (() => {
    const override = Number(process.env.MJ_INTEGRATION_FULL_PUSH_MAX_RECORDS);
    return Number.isFinite(override) && override > 0 ? Math.floor(override) : 1_000_000;
})();

/**
 * Server-side Integration Engine.
 *
 * Wraps IntegrationEngineBase (cached metadata) via composition and provides
 * the full sync orchestration pipeline: fetch → map → match → validate → apply.
 *
 * Pattern mirrors AIEngine wrapping AIEngineBase.
 *
 * Usage:
 *   await IntegrationEngine.Instance.Config(false, contextUser);
 *   const result = await IntegrationEngine.Instance.RunSync(companyIntegrationID, contextUser);
 */

/**
 * Thrown when a per-record write fails because the destination entity's
 * stored procedure (spCreate/spUpdate/spDelete) doesn't exist in the
 * database. This happens when CodeGen has not been run for an entity that
 * the picker added to the integration's object list — typically right
 * after expanding which sObjects/objects are syncable. The condition is
 * deterministic per entity (no amount of retrying will create the proc),
 * so the engine treats this as fail-stop FOR THE ENTIRE OBJECT instead of
 * per-record: one log line, all remaining records marked as skipped, sync
 * moves on to the next entity. Without this, a single un-CodeGen'd
 * destination object can produce thousands of identical per-record
 * "Could not find stored procedure" errors that drown the run report.
 */
export class SchemaNotGeneratedError extends Error {
    public readonly EntityName: string;
    public readonly StoredProcedureName: string;
    /**
     * `Missing` — the CRUD routine does not exist (CodeGen never ran for this entity).
     * `Stale` — it exists but its signature no longer matches the entity's fields (columns were
     * added or removed after the last CodeGen), so every write fails the same way (#4433).
     */
    public readonly Reason: SchemaNotGeneratedReason;

    constructor(entityName: string, storedProcedureName: string, reason: SchemaNotGeneratedReason = 'Missing') {
        super(
            reason === 'Stale'
                ? `Schema out of date for entity '${entityName}': the signature of stored procedure ` +
                  `'${storedProcedureName}' does not match the entity's fields. ` +
                  `Run CodeGen for this entity to regenerate its procedures, then re-sync.`
                : `Schema not generated for entity '${entityName}': stored procedure ` +
                  `'${storedProcedureName}' does not exist in the database. ` +
                  `Run CodeGen for this entity to create the destination tables/views/procs, then re-sync.`
        );
        this.name = 'SchemaNotGeneratedError';
        this.EntityName = entityName;
        this.StoredProcedureName = storedProcedureName;
        this.Reason = reason;
    }
}

/** Why a destination entity's CRUD routines cannot be used — see {@link SchemaNotGeneratedError.Reason}. */
export type SchemaNotGeneratedReason = 'Missing' | 'Stale';

/**
 * Thrown by a connector when the vendor says THIS account cannot serve an object it nonetheless
 * lists in its catalog (e.g. a record type the account has not enabled). Distinct from a fetch
 * failure: retrying cannot help WITHIN a run, so the map ends cleanly instead of climbing a retry
 * ladder — one warning, watermark untouched.
 *
 * It is deliberately not remembered ACROSS runs. The next run simply asks again, which is what makes
 * an account change self-healing with no marker, no recheck clock and no override to get right.
 *
 * Connectors are NOT required to import this class — the engine also recognises any error carrying
 * `code === 'OBJECT_UNAVAILABLE'`, so a connector can classify one without a peer version bump.
 */
export class ObjectUnavailableError extends Error {
    public readonly code = 'OBJECT_UNAVAILABLE';
    /** The vendor's own explanation, surfaced to the operator verbatim. */
    public readonly VendorMessage: string;
    constructor(objectName: string, vendorMessage: string) {
        super(`The source cannot serve "${objectName}" for this account: ${vendorMessage}`);
        this.name = 'ObjectUnavailableError';
        this.VendorMessage = vendorMessage;
    }
}

/** Recognises an unavailability signal from a connector that imported the class OR just set the code. */
export function IsObjectUnavailable(err: unknown): boolean {
    if (err instanceof ObjectUnavailableError) return true;
    return typeof err === 'object' && err !== null
        && (err as { code?: unknown }).code === 'OBJECT_UNAVAILABLE';
}

/**
 * §29 — base of the VALUE-FIT error family: a mapped value cannot fit/coerce into its destination
 * column's type. Per the bounded-typing policy (small columns; large content is an explicit text/json
 * modality), such a value is NEVER truncated/clamped and NEVER widens the column — the offending
 * RECORD is skipped and surfaced as a structured SyncWarning so the gap is visible, not silent, and
 * the rest of the batch still commits. Caught per-record in ApplySingleRecord (catches the base, so
 * every family member is handled uniformly). Add a subclass for each new fit failure mode.
 */
export abstract class ValueFitError extends Error {
    public readonly FieldName: string;
    /** Stable SyncWarning code for this fit failure (e.g. STRING_OVERFLOW_SKIPPED). */
    public abstract readonly WarningCode: string;
    constructor(message: string, fieldName: string) {
        super(message);
        this.name = new.target.name;
        this.FieldName = fieldName;
    }
    /** Structured detail for the SyncWarning payload (subclass-specific). */
    public abstract Details(): Record<string, unknown>;
}

/** A string value wider than its bounded NVARCHAR column. */
export class StringOverflowError extends ValueFitError {
    public readonly WarningCode = 'STRING_OVERFLOW_SKIPPED';
    public readonly ValueLength: number;
    public readonly MaxLength: number;
    constructor(fieldName: string, valueLength: number, maxLength: number) {
        super(`Value for '${fieldName}' is ${valueLength} chars, exceeding the column width ${maxLength}; record skipped (not truncated).`, fieldName);
        this.ValueLength = valueLength;
        this.MaxLength = maxLength;
    }
    public Details(): Record<string, unknown> { return { valueLength: this.ValueLength, maxLength: this.MaxLength }; }
}

/** A numeric value outside its integer column's representable range (e.g. > INT max → would sink the batch at bind time). */
export class NumericOverflowError extends ValueFitError {
    public readonly WarningCode = 'NUMERIC_OVERFLOW_SKIPPED';
    public readonly Value: number;
    public readonly SqlType: string;
    constructor(fieldName: string, value: number, sqlType: string) {
        super(`Value for '${fieldName}' (${value}) is outside the range of its ${sqlType} column; record skipped (not clamped).`, fieldName);
        this.Value = value;
        this.SqlType = sqlType;
    }
    public Details(): Record<string, unknown> { return { value: this.Value, sqlType: this.SqlType }; }
}

/** §29 — integer SQL-type ranges (JS-number-comparable). BIGINT bounds exceed 2^53 so the check is a
 *  no-op there (any JS number already fits); the real overflow risk is INT/SMALLINT/TINYINT. */
const INTEGER_SQL_BOUNDS: Record<string, { min: number; max: number }> = {
    tinyint: { min: 0, max: 255 },
    smallint: { min: -32768, max: 32767 },
    int: { min: -2147483648, max: 2147483647 },
    integer: { min: -2147483648, max: 2147483647 },
    bigint: { min: -9223372036854775808, max: 9223372036854775807 },
};

/**
 * The one primary-key shape a TransactionGroup cannot carry: a SINGLE auto-increment column.
 *
 * An enrolled `Save()` returns true immediately and the row lands at `Submit()`, so the caller
 * reads `entity.PrimaryKey` while the write is still queued. Every other shape survives that —
 * `NewRecord()` client-generates a `uniqueidentifier`, and a composite/soft key takes its values
 * from the mapped fields before the save. A server-assigned identity does not exist until the
 * insert executes, so the record map would be written with a blank EntityRecordID and every
 * incremental sync would re-insert the row.
 *
 * Defined ONCE, module-scope, because it is asked at two different levels — per record at the
 * enrolment seam, and per entity map before a group is created. Two copies of this rule drifting
 * apart is how a map ends up batching records that individually refuse to enrol.
 */
function IsIdentityOnlyPrimaryKey(primaryKeys: ReadonlyArray<{ AutoIncrement?: boolean }> | undefined | null): boolean {
    const pks = primaryKeys ?? [];
    return pks.length === 1 && pks[0]?.AutoIncrement === true;
}

/**
 * Returns a SchemaNotGeneratedError if the given Save() failure message shows the entity's CRUD
 * routine is missing or stale for either dialect, otherwise null. When CodeGen hasn't created the
 * spCreate/spUpdate/spDelete for an entity, BaseEntity.Save() returns false and the
 * routine-not-found error lands in LatestResult.CompleteMessage:
 *   - SQL Server: `Could not find stored procedure '<schema>.<name>'`
 *   - PostgreSQL: `function <schema>.<name>(<args>) does not exist` (SQLSTATE 42883)
 * The PG form is what a connector entity in a custom schema hits before its CRUD
 * functions are generated, so it must be classified too (else the run produces
 * per-record errors instead of one fail-fast SchemaNotGeneratedError).
 *
 * A STALE routine (#4433) — one generated before columns were added to or removed from the entity —
 * fails every write identically too, so it is classified the same way (Reason 'Stale'):
 *   - SQL Server: `Procedure or function '<name>' has too many arguments specified`
 *   - SQL Server: `Procedure or function '<name>' expects parameter '@x', which was not supplied`
 *   - PostgreSQL: a wrong-arity call already surfaces as `function ... does not exist` above.
 */
export function DetectSchemaNotGenerated(entityName: string, errorMessage: string): SchemaNotGeneratedError | null {
    const sqlServer = errorMessage.match(/Could not find stored procedure '([^']+)'/i);
    if (sqlServer) return new SchemaNotGeneratedError(entityName, sqlServer[1]);
    const staleArity = errorMessage.match(/Procedure or function '([^']+)' (?:has too many arguments specified|expects parameter '[^']+', which was not supplied)/i);
    if (staleArity) return new SchemaNotGeneratedError(entityName, staleArity[1], 'Stale');
    const postgres = errorMessage.match(/function\s+([^(\s]+)\s*\([^)]*\)\s+does not exist/i);
    if (postgres) return new SchemaNotGeneratedError(entityName, postgres[1]);
    return null;
}

/**
 * Coerces an externally-supplied tuning value — a duration in ms, or a count — to a usable positive
 * integer, or `undefined` when it is not one, so the caller's `??` chain falls through to the next
 * source.
 *
 * Every source of these values is outside the engine's control: operator-authored JSON in
 * `CompanyIntegration.Configuration`, and connector-authored properties like
 * `BaseIntegrationConnector.FetchChangesTimeoutMs`, whose declared type (`number | null`) happily
 * admits `0`, negatives and `NaN` — a connector computing one from an unset env var gets `NaN`
 * without a type error. Handing any of those to `setTimeout` is silently catastrophic rather than
 * loud: it coerces them to ~1ms, so every wrapped operation rejects immediately and the object
 * syncs nothing. Guard BOTH sources, not just the JSON one.
 *
 * Exported so the guard itself is unit-testable without standing up a sync.
 */
export function PositiveInt(v: unknown): number | undefined {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}

/** A record-map row as the sweep and full push read it. */
interface RecordMapRow {
    ID: string;
    EntityRecordID: string;
    ExternalSystemRecordID: string;
    /** 'Created' when the sync inserted the MJ row, 'Adopted' when it matched one that already existed (#3528). */
    Origin?: string | null;
}

/** How a record map came to point at its MJ row (#3528). */
export type RecordMapOrigin = 'Created' | 'Adopted';

/** Engine-side keys read from an entity map's Configuration JSON. */
interface EntityMapEngineConfig {
    partitionReconcile?: boolean;
    partitionCount?: number;
    /** #5202 — source field whose value marks a record deleted. */
    sourceDeleteField?: string;
    /** #5202 — the value of {@link sourceDeleteField} that means deleted (compared as a trimmed string). */
    sourceDeleteValue?: string | number | boolean;
}

/** The integration tombstone columns; an entity with neither cannot be archived (#3528). */
export const TOMBSTONE_COLUMNS: ReadonlyArray<string> = ['__mj_integration_IsTombstoned', '__mj_integration_SyncStatus'];

/** Marks a source-deleted record in a partition rollup. The reserved prefix keeps it apart from any mapped column. */
const SOURCE_DELETED_HASH_KEY = '__mj_integration_SourceDeleted';

/**
 * Starts every stored partition rollup of a map with a source delete flag. Rollups saved before they covered
 * deletion lack it, so they match nothing and each partition is applied once more. Compared as they are, one
 * holding a deleted record would equal that record's live rollup, and its revival would be skipped.
 */
const DELETE_AWARE_ROLLUP_PREFIX = 'delete-aware-v1:';

/** True when an entity has at least one integration tombstone column, so SoftDelete can actually archive it. */
export function CanArchive(fields: ReadonlyArray<{ Name: string }> | undefined): boolean {
    return (fields ?? []).some(f => TOMBSTONE_COLUMNS.includes(f.Name));
}

/** Default safety cap on pages fetched per object per run; Configuration `maxBatchesPerMap` overrides it. */
export const DEFAULT_MAX_BATCHES_PER_MAP = 5000;

/** Operator message for an object that hit the per-run page cap (#4823). Names the two settings that fix it. */
export function BuildBatchCapMessage(objectName: string, cap: number, batchSize: number): string {
    return `Safety limit reached: ${cap} batches of ${batchSize} for '${objectName}'. The object was not fully ` +
        `fetched, so the run is marked failed; the watermark advances only past the batches that finished. Raise 'batchSize' or 'maxBatchesPerMap' ` +
        `in this connection's Configuration if the object really holds more than ${cap * batchSize} rows.`;
}

/**
 * A run failed when any record errored OR any Critical error was recorded. The second half matters
 * for errors that stop a whole object without failing a record — a missing or stale CRUD routine
 * (#4433), or the page cap (#4823) — which previously let the run end `Success`.
 */
export function RunFailed(result: Pick<SyncResult, 'RecordsErrored' | 'Errors'>): boolean {
    return result.RecordsErrored > 0 || result.Errors.some(e => e.Severity === 'Critical');
}

interface ParsedIsoWatermark {
    Ms: number;
    FracPart: string | undefined;
    Sign: string | undefined;
    OffH: string | undefined;
    OffColon: string | undefined;
    OffM: string | undefined;
}

/**
 * Parses an ISO-8601 date-time watermark in linear time, interpreting zoneless values as UTC.
 * Returns null for non-ISO values, date-only strings, or invalid timestamps.
 */
function parseIsoWatermark(watermark: string): ParsedIsoWatermark | null {
    const trimmed = watermark.trim();
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(\.\d+)?) ?(Z|([+-])(\d{2})(:?)(\d{2}))?$/i.exec(trimmed);
    if (!m) return null;

    const [, datePart, timePart, fracPart, zone, sign, offH, offColon, offM] = m;
    const normalized = zone ? `${datePart}T${timePart}${zone}` : `${datePart}T${timePart}Z`;
    const ms = Date.parse(normalized);
    if (Number.isNaN(ms)) return null;

    return { Ms: ms, FracPart: fracPart, Sign: sign, OffH: offH, OffColon: offColon, OffM: offM };
}

/**
 * Moves an ISO timestamp watermark back by `seconds` (#3085). An unparseable value is returned unchanged:
 * the overlap is an optimisation for late commits, never a reason to fail or widen to a full fetch.
 */
export function SubtractWatermarkSeconds(watermark: string, seconds: number): string {
    // A zoneless ISO date-time means UTC, as in the external-data-source connectors (ParseIso8601AsUtc):
    // Date.parse would read it as server-local time and move the filter by the server's offset.
    const parsed = parseIsoWatermark(watermark);
    const ms = parsed ? parsed.Ms : Date.parse(watermark);
    if (Number.isNaN(ms)) return watermark;
    return new Date(ms - seconds * 1000).toISOString();
}

/** Maximum lead above current time tolerated as normal clock skew before clamping a pull watermark. */
export const DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS = 5 * 60 * 1000;

export interface ClampFutureWatermarkResult {
    Value: string;
    Clamped: boolean;
    LeadMs: number;
}

/**
 * Clamps an ISO-8601 date-time watermark to `ceilingMs` when it exceeds `referenceNowMs + toleranceMs`.
 * Preserves an explicit numeric UTC offset (`±HH:MM` or `±HHMM`) when present; leaves non-timestamps,
 * date-only strings, and values within tolerance unchanged.
 */
export function ClampFutureWatermark(
    watermark: string,
    ceilingMs: number,
    toleranceMs: number = DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS,
    referenceNowMs: number = ceilingMs,
): ClampFutureWatermarkResult {
    if (!Number.isFinite(ceilingMs) || !Number.isFinite(toleranceMs) || !Number.isFinite(referenceNowMs)) {
        return { Value: watermark, Clamped: false, LeadMs: 0 };
    }
    const parsed = parseIsoWatermark(watermark);
    if (!parsed) return { Value: watermark, Clamped: false, LeadMs: 0 };

    const leadMs = parsed.Ms - referenceNowMs;
    if (leadMs <= toleranceMs) return { Value: watermark, Clamped: false, LeadMs: 0 };

    if (parsed.Sign && parsed.OffH && parsed.OffM) {
        const offsetMinutes = (parsed.Sign === '-' ? -1 : 1) * (parseInt(parsed.OffH, 10) * 60 + parseInt(parsed.OffM, 10));
        const shifted = new Date(ceilingMs + offsetMinutes * 60 * 1000);
        const iso = shifted.toISOString();
        const body = parsed.FracPart ? iso.slice(0, 23) : iso.slice(0, 19);
        return { Value: `${body}${parsed.Sign}${parsed.OffH}${parsed.OffColon}${parsed.OffM}`, Clamped: true, LeadMs: leadMs };
    }
    return { Value: new Date(ceilingMs).toISOString(), Clamped: true, LeadMs: leadMs };
}

/**
 * What one apply batch already knows about its destination rows before writing any of them.
 *
 * Two separate facts, deliberately not conflated: a row can EXIST while carrying no content hash
 * (written before hashing, or hashed NULL), so "absent from the hash map" cannot mean "absent from
 * the table". {@link Present} answers existence; {@link Hashes} answers unchanged-ness.
 */
interface BatchPrecheck {
    /** Destination PK (PrimaryKeys order, '|'-joined) → its stored content hash, where one exists. */
    Hashes: Map<string, string>;
    /** Destination PKs proven to EXIST, whether or not they carry a hash. */
    Present: Set<string>;
    /**
     * True only when the prefetch asked about EVERY candidate PK in the batch. Absence is provable
     * only then — a partial or failed prefetch means "unknown", never "not there".
     */
    CoversWholeBatch: boolean;
}

/**
 * How many deferred writes may accumulate in one batched group before it is submitted and replaced.
 *
 * `undefined` (unset, or any unusable value) means no mid-batch flush at all — the batch is one
 * group and one transaction, which is the default and the behaviour that shipped. An explicit value
 * trades that atomicity for bounded memory on a heap-constrained box.
 */
export function ReadFlushCeiling(env: NodeJS.ProcessEnv): number | undefined {
    const raw = parseInt(env.MJ_INTEGRATION_BATCH_FLUSH_AT ?? '', 10);
    return Number.isFinite(raw) && raw >= 1 ? raw : undefined;
}

export class IntegrationEngine extends BaseSingleton<IntegrationEngine> {
    public constructor() {
        super();
        this.MaxColumnsPerTable = IntegrationEngine.computeMaxColumnsPerTable();
    }

    /**
     * SQL Server's hard per-table column limit is 1024; the framework reserves headroom for its own
     * sync/system columns (the __mj_integration_* set + ID + timestamps), so the effective ceiling is 1000.
     * MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE can only LOWER this, never raise it past 1000.
     */
    public static readonly MAX_COLUMNS_CEILING = 1000;

    /**
     * Effective per-table column limit — read from MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE at startup and
     * clamped to [1, MAX_COLUMNS_CEILING] (defaults to the ceiling when unset). Objects whose column count
     * exceeds this are auto-disabled at apply time (reversible) instead of failing CREATE TABLE.
     */
    public readonly MaxColumnsPerTable: number;

    /** Reads + clamps the column limit from env at startup; logs once when a configured value is clamped down. */
    private static computeMaxColumnsPerTable(): number {
        const ceiling = IntegrationEngine.MAX_COLUMNS_CEILING;
        const raw = parseInt(process.env.MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE ?? '', 10);
        if (Number.isFinite(raw) && raw > 0) {
            if (raw > ceiling) {
                LogStatusEx({ message: `[IntegrationEngine] MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE=${raw} exceeds the maximum ${ceiling} (SQL Server's 1024-column limit minus framework column headroom) — clamped to ${ceiling}.` });
                return ceiling;
            }
            return raw;
        }
        return ceiling;
    }

    /**
     * Hard ceiling on the record-map keyset page size. Each page is one round trip that materializes
     * this many rows in memory; past 50k the per-page cost stops amortizing and starts risking the
     * response-size limits of the transport.
     */
    public static readonly RECORD_MAP_PAGE_SIZE_CEILING = 50_000;

    /**
     * Page size for the keyset walk over MJ: Company Integration Record Maps (see LoadAllRecordMaps).
     * Read from MJ_INTEGRATION_RECORD_MAP_PAGE_SIZE at class-init and clamped to
     * [1, RECORD_MAP_PAGE_SIZE_CEILING]; defaults to 10,000.
     */
    public static readonly RecordMapPageSize = IntegrationEngine.computeRecordMapPageSize();

    /** Reads + clamps the record-map page size from env; logs once when a configured value is clamped. */
    private static computeRecordMapPageSize(): number {
        const ceiling = IntegrationEngine.RECORD_MAP_PAGE_SIZE_CEILING;
        const raw = parseInt(process.env.MJ_INTEGRATION_RECORD_MAP_PAGE_SIZE ?? '', 10);
        if (!Number.isFinite(raw) || raw <= 0) return 10_000;
        if (raw > ceiling) {
            LogStatusEx({ message: `[IntegrationEngine] MJ_INTEGRATION_RECORD_MAP_PAGE_SIZE=${raw} exceeds the maximum ${ceiling} — clamped to ${ceiling}.` });
            return ceiling;
        }
        return raw;
    }

    private readonly fieldMappingEngine = new FieldMappingEngine();
    private readonly matchEngine = new MatchEngine();
    private readonly watermarkService = new WatermarkService();

    /**
     * Per-run execution context (PR 1 item 7). Each run carries its OWN provider,
     * ownership service and abort plumbing through the async call chain — there is
     * deliberately NO shared `_provider` instance field, because a last-writer-wins
     * provider was the reason concurrent runs could write through each other's
     * connection. AsyncLocalStorage propagates the context to every helper the run
     * calls without threading a parameter through ~20 private signatures.
     */
    private static readonly runContext = new AsyncLocalStorage<EngineRunContext>();

    /**
     * The connection's opt-in write mode, from `CompanyIntegration.Configuration`.
     *
     * Returns `''` for absent, unparseable or wrongly-typed configuration. Every failure mode
     * therefore lands on the proven per-record path: a connection has to ASK for batched writes,
     * and a malformed request is not an ask.
     */
    private readWriteMode(companyIntegration: MJCompanyIntegrationEntity): string {
        try {
            const raw = companyIntegration.Configuration;
            if (!raw) return '';
            const parsed = JSON.parse(raw) as { writeMode?: unknown };
            return typeof parsed.writeMode === 'string' ? parsed.writeMode : '';
        } catch {
            return '';
        }
    }

    /** The current run's context, when called from inside a sync run. */
    private get currentRunContext(): EngineRunContext | undefined {
        return IntegrationEngine.runContext.getStore();
    }

    /**
     * Defers this entity's write into the batch's group, when the connection asked for that.
     *
     * A no-op when no group is active, which is every existing caller — an entity constructed
     * outside a batched apply saves immediately, exactly as before. What this does NOT do is skip
     * any part of the save: `Save()` still validates, still checks row scope, still renders the
     * generated procedure call, and still fires its post-save hook. Only the moment the SQL travels
     * changes, and the group is what makes N of them travel together.
     */
    private enrolInWriteGroup(entity: BaseEntity): void {
        const group = this.currentRunContext?.writeGroup;
        if (!group) return;
        // BATCHING REQUIRES A PK THAT EXISTS BEFORE SUBMIT.
        //
        // An enrolled `Save()` returns true immediately and the row lands at `Submit()`, so the
        // caller reads `entity.PrimaryKey` while the write is still queued. That is fine for the
        // shapes sync actually produces — `NewRecord()` client-generates the UUID for a single
        // `uniqueidentifier` PK, and a composite/soft PK takes its values from the mapped fields
        // before the save. It is NOT fine for a single AUTO-INCREMENT PK, whose value only exists
        // after the insert executes: the record map would be written with a blank EntityRecordID,
        // which is precisely the "duplicates on every incremental sync" failure the record-map
        // comment in CreateRecord documents.
        //
        // So such an entity is left OUT of the group and saves immediately — correct, one round
        // trip slower for that entity, and impossible to get silently wrong.
        if (this.hasIdentityOnlyPrimaryKey(entity)) return;
        entity.TransactionGroup = group;
    }

    /**
     * True when the entity's identity is a SINGLE auto-increment column — the one primary-key
     * shape whose value cannot be known until the insert has executed. See {@link enrolInWriteGroup}.
     */
    private hasIdentityOnlyPrimaryKey(entity: BaseEntity): boolean {
        return IsIdentityOnlyPrimaryKey(entity.EntityInfo?.PrimaryKeys);
    }

    /**
     * The MAP-level twin of {@link hasIdentityOnlyPrimaryKey}, asked BEFORE a write group is
     * created. The entity-level guard refuses enrolment per record, which is total at the seam —
     * but for a map whose target is that shape it refuses EVERY record, and the branch around it
     * has already committed to being atomic by construction: it skips `BeginTransaction` because
     * a group exists. The result is a group that stays empty, no transaction, records saving
     * one-by-one on their own, and an empty `Submit()` returning true — a NON-ATOMIC batch
     * reporting success as an atomic one.
     *
     * Worse on the failure path: a mid-batch throw correctly skips the rollback (there is no
     * transaction), then the fallback re-applies the WHOLE batch including rows that already
     * committed. With a server-assigned identity there is nothing to recognise the first copy
     * by, so those become duplicates — the very failure the enrolment guard exists to prevent,
     * reached from the other side.
     *
     * So the decision is made here, at the map, and such a map falls to the `useTransaction`
     * path and gets REAL atomicity instead of an empty group.
     *
     * Deliberately not asserted at `Submit()` instead: an empty group is a legitimate state —
     * when the content-hash fast path skips every record in a batch, nothing enrols and the
     * group is correctly empty. At submit time the harmful and benign cases are
     * indistinguishable, which is exactly why this has to be decided up front.
     */
    private entityMapHasIdentityOnlyPK(entityMap: ICompanyIntegrationEntityMap): boolean {
        if (!entityMap?.Entity) return false;
        const info = this.ProviderToUse?.EntityByName(entityMap.Entity);
        return IsIdentityOnlyPrimaryKey(info?.PrimaryKeys);
    }

    /**
     * The connection's write-side-effect mode from `CompanyIntegration.Configuration`. Returns ''
     * for absent, unparseable or wrongly-typed configuration — every failure mode keeps the side
     * effects ON. A connection has to ask, and a malformed request is not an ask.
     */
    private readWriteSideEffects(companyIntegration: MJCompanyIntegrationEntity): string {
        try {
            const raw = companyIntegration.Get('Configuration') as string | null;
            if (!raw) return '';
            const parsed = JSON.parse(raw) as { writeSideEffects?: unknown };
            return typeof parsed.writeSideEffects === 'string' ? parsed.writeSideEffects : '';
        } catch {
            return '';
        }
    }

    /**
     * Save options for THIS run's machine writes: suppress the audit row + geocode lookup when
     * the connection asked for it, undefined otherwise (identical to the pre-feature call).
     * Scoped to the sync's own saves — never to any other writer of the same entities.
     */
    private get syncSaveOptions(): EntitySaveOptions | undefined {
        if (!this.currentRunContext?.suppressWriteSideEffects) return undefined;
        const opts = new EntitySaveOptions();
        opts.SkipRecordChanges = true;
        opts.SkipGeoCoding = true;
        return opts;
    }

    /** Delete twin of {@link syncSaveOptions}. */
    private get syncDeleteOptions(): EntityDeleteOptions | undefined {
        if (!this.currentRunContext?.suppressWriteSideEffects) return undefined;
        const opts = new EntityDeleteOptions();
        opts.SkipRecordChanges = true;
        return opts;
    }

    /**
     * Server-registered hook for post-sync custom-column promotion (gaps.md §2 / M2). The
     * engine has no dependency on RSU/CodeGen — the server registers an implementation via
     * {@link SetPostSyncSchemaPromotionCallback}. Undefined ⇒ promotion is simply not wired
     * (e.g. unit tests, non-server hosts), which is a no-op.
     */
    private postSyncSchemaPromotionCallback?: PostSyncSchemaPromotionCallback;

    /** Registers (or clears, with undefined) the post-sync custom-column promotion hook. */
    public SetPostSyncSchemaPromotionCallback(callback: PostSyncSchemaPromotionCallback | undefined): void {
        this.postSyncSchemaPromotionCallback = callback;
    }

    /** Returns the active provider — the current run's own provider when inside a run, otherwise the global default. */
    protected get ProviderToUse(): IMetadataProvider {
        return this.currentRunContext?.provider ?? Metadata.Provider;
    }

    /** In-process lock map to prevent concurrent syncs for the same CompanyIntegration */
    private static readonly activeSyncs = new Map<string, Promise<SyncResult>>();

    /**
     * Live progress for runs owned by THIS process, keyed like activeSyncs.
     *
     * Progress moved to the run row's ProgressJSON so any process could read it — but that column
     * arrives in MJ 6.1.x, and the in-process map was deleted at the same time. On every earlier
     * tenant that left NO source at all: the async reader silently finds nothing (RunView drops the
     * unknown field) and the synchronous accessor was left returning undefined by contract. A sync
     * could run for an hour with the UI showing nothing running.
     *
     * This is the floor. GetSyncProgressAsync prefers the durable row and falls back here, so a
     * single-process tenant answers correctly today and a multi-process one still answers from the
     * row once the column exists.
     */
    private static readonly liveProgress = new Map<string, SyncProgressSnapshot>();

    /**
     * Maintenance locks: while a metadata refresh / schema evolution / RSU pipeline is
     * running for a CompanyIntegration, data syncs MUST NOT start ("locks of sync and scheduled
     * sync must occur" — the refresh is rewriting the very metadata, field maps and DDL the sync
     * would read). Held per-CI; RunSync refuses with a clear error while held, and the scheduled
     * drivers skip with a logged reason. Keyed lowercase like activeSyncs.
     */
    private static readonly maintenanceLocks = new Map<string, { Reason: string; AcquiredAt: Date }>();
    /** Schema-level maintenance locks to prevent concurrent DDL/evolution/sync across connections sharing a schema. */
    private static readonly schemaMaintenanceLocks = new Map<string, { Reason: string; AcquiredAt: Date }>();

    /**
     * Acquires a schema-level maintenance lock. Returns false if another maintenance operation
     * already holds a lock on the same schema.
     */
    public static AcquireSchemaMaintenanceLock(schemaName: string, reason: string): boolean {
        const key = schemaName.trim().toLowerCase();
        if (!key) return false;
        if (IntegrationEngine.schemaMaintenanceLocks.has(key)) return false;
        IntegrationEngine.schemaMaintenanceLocks.set(key, { Reason: reason, AcquiredAt: new Date() });
        return true;
    }

    /** Releases a schema-level maintenance lock (idempotent). */
    public static ReleaseSchemaMaintenanceLock(schemaName: string): void {
        const key = schemaName.trim().toLowerCase();
        if (!key) return;
        IntegrationEngine.schemaMaintenanceLocks.delete(key);
    }

    /** Current schema-level maintenance lock, or undefined when none is held. */
    public static GetSchemaMaintenanceLock(schemaName: string): { Reason: string; AcquiredAt: Date } | undefined {
        const key = schemaName.trim().toLowerCase();
        if (!key) return undefined;
        return IntegrationEngine.schemaMaintenanceLocks.get(key);
    }

    /**
     * Acquires the maintenance lock for a CompanyIntegration. Returns false (does NOT wait) when
     * a data sync is currently running or another maintenance operation already holds the lock —
     * the caller decides whether to wait for `GetSyncProgress` to clear or surface the conflict.
     */
    public static AcquireMaintenanceLock(companyIntegrationID: string, reason: string): boolean {
        const key = companyIntegrationID.toLowerCase();
        if (IntegrationEngine.activeSyncs.has(key)) return false;      // a sync is mid-flight
        if (IntegrationEngine.maintenanceLocks.has(key)) return false; // refresh already running
        IntegrationEngine.maintenanceLocks.set(key, { Reason: reason, AcquiredAt: new Date() });
        return true;
    }

    /**
     * Whether a sync for this connection is executing IN THIS PROCESS right now.
     *
     * Exists so a caller can tell an operator the truth about a cancel. The durable cancel needs
     * a run-row column that only newer tenants have; where it is absent, the in-process registry
     * is the only signal there is, and "we signalled the sync" versus "a sync is running
     * somewhere we cannot reach" are different things to tell someone who just hit pause.
     *
     * Reads the same map RunSync reserves, so it cannot drift from what is actually running.
     */
    public static IsSyncRunningInThisProcess(companyIntegrationID: string): boolean {
        return IntegrationEngine.activeSyncs.has(companyIntegrationID.toLowerCase());
    }

    /** Releases the maintenance lock (idempotent — safe in a finally). */
    public static ReleaseMaintenanceLock(companyIntegrationID: string): void {
        IntegrationEngine.maintenanceLocks.delete(companyIntegrationID.toLowerCase());
    }

    /** Current maintenance lock for a CompanyIntegration, or undefined when none is held. */
    public static GetMaintenanceLock(companyIntegrationID: string): { Reason: string; AcquiredAt: Date } | undefined {
        return IntegrationEngine.maintenanceLocks.get(companyIntegrationID.toLowerCase());
    }

    /**
     * Async mutexes serializing the DB-WRITE section, keyed PER PROVIDER (PR 1 item 7 —
     * per-run write chains). A provider connection's transaction state is singular, so
     * concurrent BeginTransaction / SavePoint / Commit calls through the SAME provider
     * corrupt each other ("Transaction has not begun", "Cannot roll back SavePoint") —
     * whether the writers are parallel streams within one run OR two different runs that
     * happen to share a provider instance. Keying the mutex on the provider makes the
     * serialization boundary exactly the hazard boundary: runs on their own providers
     * write fully in parallel; anything sharing a connection is serialized. The fetch
     * phase stays parallel (the real throughput win — it's network-bound). WeakMap so a
     * retired provider's chain entry is collectable.
     */
    private static readonly writeSerializers = new WeakMap<IMetadataProvider, WriteSerializer>();
    /** The write lock for this engine's provider, created on first use. */
    private writeSerializer(): WriteSerializer {
        const provider = this.ProviderToUse;
        let s = IntegrationEngine.writeSerializers.get(provider);
        if (!s) {
            s = new WriteSerializer();
            IntegrationEngine.writeSerializers.set(provider, s);
        }
        return s;
    }

    /**
     * Runs `fn` with NO other write in flight against the provider. Required for work that opens
     * the provider's single global transaction — while it is open, any other write would join it.
     */
    private runWriteExclusive<T>(fn: () => Promise<T>): Promise<T> {
        return this.writeSerializer().RunExclusive(fn);
    }

    /**
     * Runs `fn` ordered against other writes for the SAME entity map, concurrently with other maps.
     *
     * Only for work that opens no provider transaction — watermark bookkeeping, match resolution,
     * and the post-batch flushes of a batched (TransactionGroup-carrying) apply. Those were queued
     * behind every other map's writes purely because the lock could not tell them apart from a
     * transaction-holding section.
     */
    private runWriteForMap<T>(entityMapID: string, fn: () => Promise<T>): Promise<T> {
        return this.writeSerializer().RunKeyed(entityMapID, fn);
    }

    /**
     * Fence check at a batch boundary, BEFORE any write (PR 1 item 3). One SELECT of the run's
     * ownership columns: if the fence has moved (the stale sweep or another worker reclaimed the
     * run) throw RunOwnershipLostError so the loop aborts WITHOUT writing this batch; if a
     * cross-process cancel was requested, trip the run's abort controller so the loop winds down
     * through the normal cancel path. A caller with no ownership context (e.g. unit tests driving
     * internals directly) is a no-op.
     */
    private async assertOwnershipAtBoundary(): Promise<void> {
        const ctx = this.currentRunContext;
        if (!ctx?.ownership) return;
        const check = await ctx.ownership.CheckBoundary();
        if (!check.Owned) {
            ctx.ownershipLost = true;
            ctx.abortController.abort();
            throw new RunOwnershipLostError(ctx.ownership.RunID, 'fence moved at batch boundary — run was reclaimed by another process');
        }
        if (check.CancelRequested && !ctx.cancelRequested) {
            ctx.cancelRequested = true;
            ctx.abortController.abort();
        }
    }

    /**
     * One-time-per-method deprecation notice. Repeating it on every call would flood the
     * log of a caller that polls progress on a timer, which is the usual usage.
     */
    private static readonly _deprecationNoticesEmitted = new Set<string>();
    private static noteDeprecated(oldName: string, replacement: string): void {
        if (IntegrationEngine._deprecationNoticesEmitted.has(oldName)) {
            return;
        }
        IntegrationEngine._deprecationNoticesEmitted.add(oldName);
        console.warn(
            `IntegrationEngine.${oldName}() is deprecated and no longer functional: sync progress and ` +
            `cancellation now live on the CompanyIntegrationRun row so they are visible across processes, ` +
            `and the in-process map this method read no longer exists. Use ${replacement}() instead.`
        );
    }

    /**
     * @deprecated Superseded by {@link IntegrationEngine.GetSyncProgressAsync}, which reads
     * the run row and therefore sees runs owned by ANY process.
     *
     * Retained with its original signature so a published consumer does not break on a
     * minor upgrade. It cannot be made to work: the static map it used to read was removed
     * when progress moved to the database, and a synchronous method cannot query it. It
     * returns `undefined` — the same value it returned when no run was in progress — and
     * logs once explaining the replacement.
     */
    public static GetSyncProgress(_companyIntegrationID: string): SyncProgressSnapshot | undefined {
        IntegrationEngine.noteDeprecated('GetSyncProgress', 'GetSyncProgressAsync');
        return undefined;
    }

    /**
     * @deprecated Superseded by {@link IntegrationEngine.CancelSyncAsync}, which records the
     * cancel on the run row so the owning process observes it at its next batch boundary.
     *
     * Retained with its original signature for published consumers. Returns `false` —
     * truthfully reporting that it cancelled nothing — rather than pretending to succeed,
     * so a caller branching on the result is not silently misled.
     */
    public static CancelSync(_companyIntegrationID: string): boolean {
        IntegrationEngine.noteDeprecated('CancelSync', 'CancelSyncAsync');
        return false;
    }

    /**
     * @deprecated No direct replacement. Query `MJ: Company Integration Runs` for rows whose
     * Status is `In Progress` or `Queued` and read their `ProgressJSON`, which is what
     * {@link IntegrationEngine.GetSyncProgressAsync} does for a single connector.
     *
     * Retained with its original signature for published consumers; returns an empty map.
     */
    public static GetAllSyncProgress(): Map<string, SyncProgressSnapshot> {
        IntegrationEngine.noteDeprecated('GetAllSyncProgress', 'GetSyncProgressAsync');
        return new Map<string, SyncProgressSnapshot>();
    }

    /**
     * Read current sync progress for a connector FROM THE DATABASE (PR 1 item 4 —
     * progress lives on the run row, so it is visible from ANY process, not just the
     * one executing the sync). Returns undefined when no live run exists. A run is
     * "live" when Status is In Progress/Queued AND its lease has not expired — an
     * expired lease means the owner died and the snapshot is stale history, not
     * progress.
     */
    public static async GetSyncProgressAsync(
        companyIntegrationID: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<SyncProgressSnapshot | undefined> {
        // Server-side providers are DatabaseProviderBase (which implements IRunViewProvider);
        // same narrowing the engine uses for the ownership sprocs.
        const rv = new RunView(provider as DatabaseProviderBase | undefined);
        const result = await rv.RunView<{
            ID: string;
            Status?: string;
            ProgressJSON: string | null;
            LeaseExpiresAt: string | Date | null;
            StartedAt: string | Date;
            ConfigData?: string | null;
        }>({
            EntityName: 'MJ: Company Integration Runs',
            ExtraFilter: `CompanyIntegrationID='${companyIntegrationID.replace(/'/g, "''")}' AND Status IN ('In Progress','Queued')`,
            OrderBy: 'StartedAt DESC',
            Fields: ['ID', 'Status', 'ProgressJSON', 'LeaseExpiresAt', 'StartedAt', 'ConfigData'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true, // live liveness/progress read — must see the current row
        }, contextUser);
        const row = result.Success ? result.Results?.[0] : undefined;
        // No readable row is not proof there is no sync: before MJ 6.1.x the run row has no
        // ProgressJSON column at all, and RunView drops the unknown field silently rather than
        // failing. Fall back to this process's own snapshot.
        if (!row) return IntegrationEngine.liveProgress.get(companyIntegrationID.toLowerCase());
        if (row.Status !== 'Queued' && row.LeaseExpiresAt != null && new Date(row.LeaseExpiresAt).getTime() < Date.now()) {
            return undefined; // owner's lease lapsed — not live progress
        }
        if (!row.ProgressJSON) {
            const local = IntegrationEngine.liveProgress.get(companyIntegrationID.toLowerCase());
            if (local) {
                return { ...local, RunID: local.RunID ?? row.ID };
            }
            if (row.Status === 'Queued') {
                let triggerType = 'Scheduled';
                try {
                    const cfg = JSON.parse(row.ConfigData ?? '{}') as { triggerType?: string };
                    if (cfg.triggerType) triggerType = cfg.triggerType;
                } catch { /* default triggerType */ }
                return {
                    StartedAt: row.StartedAt ? new Date(row.StartedAt) : new Date(),
                    CurrentEntity: 'Queued',
                    EntityMapsTotal: 0,
                    EntityMapsCompleted: 0,
                    RecordsProcessed: 0,
                    RecordsCreated: 0,
                    RecordsUpdated: 0,
                    RecordsDeleted: 0,
                    RecordsErrored: 0,
                    RecordsSkipped: 0,
                    TriggerType: triggerType,
                    RunID: row.ID,
                    Status: 'Queued',
                };
            }
            return undefined;
        }
        try {
            const snapshot = JSON.parse(row.ProgressJSON) as SyncProgressSnapshot & { StartedAt: string | Date };
            const status = snapshot.Status ?? (row.Status === 'Queued' ? 'Queued' : 'In Progress');
            return {
                ...snapshot,
                StartedAt: new Date(snapshot.StartedAt),
                RunID: snapshot.RunID ?? row.ID,
                Status: status,
            };
        } catch {
            return undefined; // corrupt snapshot — treat as no progress rather than throwing at a poller
        }
    }

    /**
     * Request cancellation of a running (or queued) sync by stamping
     * CancelRequestedAt on the live run row (PR 1 item 4 — the DATABASE is the single
     * source of cancellation truth, so a cancel issued in ANY process reaches the
     * owner). The owner observes the stamp at its next batch boundary / lease renewal
     * and stops after the current batch. Returns true when a live run row was stamped.
     */
    public static async CancelSyncAsync(
        companyIntegrationID: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        const p = (provider ?? Metadata.Provider) as DatabaseProviderBase;
        const d = p.Dialect;
        const schema = d.QuoteIdentifier(p.MJCoreSchemaName);
        const table = d.QuoteIdentifier('CompanyIntegrationRun');
        const ciCol = d.QuoteIdentifier('CompanyIntegrationID');
        const statusCol = d.QuoteIdentifier('Status');
        const cancelCol = d.QuoteIdentifier('CancelRequestedAt');
        const placeholder = p.BuildParameterPlaceholder(0);
        // One UPDATE, no select-then-update: stamp every un-stamped live run for this CI.
        const rows = await p.ExecuteSQL<{ ID: string }>(
            `UPDATE ${schema}.${table} SET ${cancelCol} = ${d.CurrentTimestampUTC()} ` +
            `WHERE ${ciCol} = ${placeholder} AND ${statusCol} IN ('In Progress','Queued') AND ${cancelCol} IS NULL`,
            [companyIntegrationID],
            { isMutation: true, description: 'CancelSync — stamp CancelRequestedAt' },
            contextUser
        );
        console.log(`[IntegrationEngine] Cancel requested for ${companyIntegrationID} (DB stamp)`);
        // ExecuteSQL result shape for UPDATE differs per driver; a thrown error is the failure
        // signal. Verify via a cheap read so the caller gets an honest "was anything live?".
        void rows;
        const check = await p.ExecuteSQL<{ N: number }>(
            `SELECT COUNT(*) AS N FROM ${schema}.${table} WHERE ${ciCol} = ${placeholder} ` +
            `AND ${statusCol} IN ('In Progress','Queued') AND ${cancelCol} IS NOT NULL`,
            [companyIntegrationID],
            { isMutation: false, description: 'CancelSync — verify stamp' },
            contextUser
        );
        return Number(check?.[0]?.N ?? 0) > 0;
    }

    /**
     * Worker-mode poll (PR 1 item 8): the oldest claimable `Queued` runs. A row is claimable
     * when it is unowned or its lease has lapsed — a Queued row with a LIVE lease is being
     * started by another worker right now and must not be returned. This is only a
     * *candidate* list; {@link ExecuteQueuedRun}'s atomic claim is what actually grants
     * exclusivity, so two workers polling simultaneously is safe by construction.
     */
    public static async PollQueuedRuns(
        contextUser: UserInfo,
        maxRows: number,
        provider?: IMetadataProvider
    ): Promise<Array<{ ID: string; CompanyIntegrationID: string }>> {
        const p = (provider ?? Metadata.Provider) as DatabaseProviderBase;
        const now = p.Dialect.CurrentTimestampUTC();
        const rv = new RunView(p);
        const result = await rv.RunView<{ ID: string; CompanyIntegrationID: string }>({
            EntityName: 'MJ: Company Integration Runs',
            ExtraFilter: `Status='Queued' AND (OwnerToken IS NULL OR LeaseExpiresAt IS NULL OR LeaseExpiresAt < ${now})`,
            OrderBy: 'StartedAt ASC',
            Fields: ['ID', 'CompanyIntegrationID'],
            MaxRows: maxRows,
            ResultType: 'simple',
            BypassCache: true, // queue read — must see the current rows
        }, contextUser);
        if (!result.Success) {
            console.warn(`[IntegrationEngine] Queue poll failed: ${result.ErrorMessage}`);
            return [];
        }
        return result.Results ?? [];
    }

    /**
     * @deprecated Superseded by {@link SyncProgressAggregator} for live per-map progress tracking.
     * Retained for backward compatibility with existing callers and tests.
     */
    public static RatchetProgressSnapshot(entry: SyncProgressSnapshot, progress: SyncProgress): void {
        entry.EntityMapsTotal = progress.TotalEntityMaps;
        entry.EntityMapsCompleted = Math.max(entry.EntityMapsCompleted, progress.EntityMapIndex);
        entry.RecordsProcessed = Math.max(entry.RecordsProcessed, progress.RecordsProcessedInCurrentMap);
    }

    /** Configurable maximum batch size. Connector batches exceeding this are truncated. */
    public MaxBatchSize: number = DEFAULT_BATCH_SIZE;

    /**
     * Resumes any syncs that were orphaned by a process restart.
     * Finds all CompanyIntegrationRun records with Status='In Progress',
     * determines which entity maps already completed (have run details),
     * and resumes from the remaining entity maps using existing watermarks.
     *
     * Call this once during MJAPI startup after metadata is loaded.
     */
    public async ResumeOrphanedSyncs(contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const prov = provider ?? Metadata.Provider;
        await IntegrationEngineBase.Instance.Config(false, contextUser, provider);

        // Liveness pre-screen (PR 1 item 6): an 'In Progress' run with a LIVE lease belongs to a
        // healthy process — possibly another worker — and must not be adopted. Only unowned runs or
        // runs whose lease has lapsed are orphan CANDIDATES. The claim sproc below re-evaluates the
        // same predicate atomically, so this filter is a cheap pre-screen, not the correctness gate.
        const effectiveProv = prov instanceof Metadata ? Metadata.Provider : prov; // global-provider-ok: Metadata instances proxy Metadata.Provider; unwrap wrapper to inspect Dialect
        const dialectCandidate =
            effectiveProv instanceof DatabaseProviderBase
                ? effectiveProv.Dialect
                : effectiveProv && typeof effectiveProv === 'object' && 'Dialect' in effectiveProv
                    ? (effectiveProv as { Dialect?: { CurrentTimestampInstant?: () => string; CurrentTimestampUTC?: () => string } }).Dialect
                    : undefined;
        const currentInstantSql =
            typeof dialectCandidate?.CurrentTimestampInstant === 'function'
                ? dialectCandidate.CurrentTimestampInstant()
                : typeof dialectCandidate?.CurrentTimestampUTC === 'function'
                    ? dialectCandidate.CurrentTimestampUTC()
                    : 'CURRENT_TIMESTAMP';
        const rv = new RunView();
        const orphanedRuns = await rv.RunView<MJCompanyIntegrationRunEntity>({
            EntityName: 'MJ: Company Integration Runs',
            ExtraFilter: `Status='In Progress' AND (OwnerToken IS NULL OR LeaseExpiresAt IS NULL OR LeaseExpiresAt < ${currentInstantSql})`,
            ResultType: 'entity_object',
            BypassCache: true, // resume must see the live in-progress runs, not a stale cache
        }, contextUser);

        if (!orphanedRuns.Success || orphanedRuns.Results.length === 0) {
            // Nothing to resume is the steady-state at every boot — verbose-only so it doesn't clutter the
            // startup log. Only an ACTUAL resume (the "Found N…" path below) is worth showing by default.
            LogStatusEx({ message: '[IntegrationEngine] No orphaned syncs to resume', verboseOnly: true });
            return;
        }

        console.log(`[IntegrationEngine] Found ${orphanedRuns.Results.length} orphaned sync(s) to resume`);

        // CONCURRENTLY, because that is how these runs were STARTED.
        //
        // This loop used to `await` each resume in turn, which quietly converted a parallel
        // workload into a queue ordered by whatever RunView happened to return. The slowest
        // connector became a head-of-line block for every other connector in the workspace — and
        // a connector that never finishes means the others never start at all.
        //
        // Observed live: a restart orphaned three syncs; one resumed and was still going five
        // hours later, and the other two (99,463 and 13,238 rows) never began. Nothing in their
        // logs said so, because nothing had failed — they had simply never been reached. From
        // outside the process a queued run and a crashed one are identical: IsInFlight true,
        // CompletedAt null, counters frozen at the instant of the restart. The absence of an
        // error is the only tell.
        //
        // Note what is NOT being parallelised. The write section stays serialized by
        // `runWriteExclusive`, because all maps share one provider connection with singular
        // transaction state; that is deliberate and unchanged. Per-CompanyIntegration exclusion
        // stays too, via the `activeSyncs` lock each resume takes. What overlaps here is what
        // overlapped before the restart: different connectors waiting on different sources.
        //
        // Bounded rather than unbounded: a workspace is one Node process, so concurrency buys
        // overlap on network waiting and not more CPU, and a boot that adopted fifty runs at once
        // would trade one pathology for another.
        await RunResumesBounded(
            orphanedRuns.Results,
            ResumeConcurrency(),
            run => this.resumeOneOrphanedRun(run, prov, rv, contextUser)
        );
    }

    /**
     * Resume ONE orphaned run, end to end: reserve the per-CompanyIntegration lock, claim the run,
     * work out which entity maps already finished, and execute the rest under a fresh run context.
     *
     * Extracted from {@link ResumeOrphanedSyncs}'s loop so several runs can be in flight at once.
     * NEVER THROWS — every failure path is handled here and recorded on the run row. A resume that
     * threw out of this method would take a pool slot with it and, worse, could abandon the runs
     * queued behind it, which is the exact failure this parallelisation exists to remove.
     *
     * The check-and-reserve on `activeSyncs` still has no `await` in front of it, so it stays
     * atomic with several of these in flight: an async function runs synchronously up to its first
     * await, and the pool always starts one from a synchronous call site.
     */
    private async resumeOneOrphanedRun(
        run: MJCompanyIntegrationRunEntity,
        prov: IMetadataProvider,
        rv: RunView,
        contextUser: UserInfo
    ): Promise<void> {
        // A resumed run reads the same catalog the original did — its own connection's — in the
        // same warmed scope a fresh run uses (see RunSync).
        return RunInWarmedCatalogScope(run.CompanyIntegrationID, async () => {
        const companyIntegrationID = run.CompanyIntegrationID;
        const runID = run.ID;
        const lockKey = companyIntegrationID.toLowerCase();

        // C1: respect the SAME in-process concurrency lock RunSync uses. If a live sync for this
        // CompanyIntegration is already running (e.g. the scheduler fired during startup), skip the
        // resume — double-running one CI on the shared provider connection corrupts its singular
        // transaction state (exactly what runWriteExclusive guards against WITHIN a run). The
        // get→set pair below has no await between them, so check-and-reserve is atomic on the loop.
        if (IntegrationEngine.activeSyncs.get(lockKey)) {
            console.log(`[IntegrationEngine] Skipping resume of run ${runID.substring(0, 8)} — a live sync for ${lockKey} is already running`);
            return;
        }
        let resolveResumeLock!: (r: SyncResult) => void;
        let resumeResult: SyncResult | undefined;
        IntegrationEngine.activeSyncs.set(lockKey, new Promise<SyncResult>(res => { resolveResumeLock = res; }));

        const ownership = new RunOwnershipService(prov as DatabaseProviderBase, runID, undefined, contextUser);
        try {
            // CLAIM BEFORE ADOPTING (PR 1 item 6): a single atomic UPDATE that succeeds only if the
            // run is still unowned/lapsed. Zero rows = another worker adopted it between our RunView
            // and now — skip, never double-run. A successful claim BUMPS the fence, so if the
            // original owner is actually alive-but-slow it aborts at its next boundary check
            // without writing: the sweep-reclaim is itself the abort signal for the abandoned owner.
            const claimed = await ownership.Claim();
            if (!claimed) {
                console.log(`[IntegrationEngine] Skipping resume of run ${runID.substring(0, 8)} — claim lost (another worker adopted it)`);
                return;
            }

            // Direct flat-file upload runs cannot be resumed via a connector sync because the
            // uploaded payload only exists in memory during the action/wizard request. Mark lapsed
            // direct runs Failed and release ownership instead of running a bogus connector sync.
            if (isDirectFlatFileRunConfig(run.ConfigData)) {
                console.log(`[IntegrationEngine] Marking lapsed direct flat-file run ${runID.substring(0, 8)} as Failed`);
                run.EndedAt = new Date();
                run.Status = 'Failed';
                run.Comments = 'Direct flat-file import did not finish before its lease expired. Re-upload the file and retry to complete idempotently.';
                ownership.SyncEntityOwnershipFields(run, run.ProgressJSON ?? undefined);
                const saved = await run.Save();
                if (!saved) {
                    console.warn(`[IntegrationEngine] Failed to mark lapsed direct flat-file run ${runID.substring(0, 8)} as Failed: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                await ownership.Release('Failed');
                return;
            }

            // Find which entity MAPS already completed SUCCESSFULLY in this run. We correlate
            // by EntityMapID (parsed from the detail's RecordID, stamped by CreateRunDetail),
            // not EntityID — two maps can target the same MJ Entity, so keying on EntityID
            // could skip a still-pending sibling map. We also require IsSuccess=1: a map that
            // completed WITH errors (RecordsErrored>0, no throw) must be re-attempted on resume,
            // otherwise its errored records are silently abandoned.
            const detailsResult = await rv.RunView<{ RecordID: string; IsSuccess: boolean }>({
                EntityName: 'MJ: Company Integration Run Details',
                ExtraFilter: `CompanyIntegrationRunID='${runID}'`,
                Fields: ['RecordID', 'IsSuccess'],
                ResultType: 'simple',
            }, contextUser);

            const completedMapIDs = new Set<string>();
            const detailProcessedByMapID = new Map<string, number>();
            if (detailsResult.Success) {
                for (const d of detailsResult.Results) {
                    if (!d.IsSuccess) continue; // completed-with-errors → re-attempt on resume
                    const m = /^EntityMap:([0-9a-fA-F-]+)\|(?:Processed:(\d+))?/.exec(d.RecordID ?? '');
                    // Parse-miss falls open (map treated as not-completed → re-runs): at worst a
                    // redundant idempotent re-sync, never a silent skip.
                    if (m) {
                        const mapId = m[1].toLowerCase();
                        completedMapIDs.add(mapId);
                        const detailCount = m[2] ? Number(m[2]) : 0;
                        detailProcessedByMapID.set(mapId, Math.max(detailProcessedByMapID.get(mapId) ?? 0, detailCount));
                    }
                }
            }

            // Recover exact per-map counts from pre-crash ProgressJSON ONLY for completed maps,
            // so interrupted maps about to re-run are never double-counted.
            const priorMapsFromJSON = new Map<string, MapProgressSummary>();
            if (run.ProgressJSON) {
                try {
                    const parsed = JSON.parse(run.ProgressJSON) as Partial<SyncProgressSnapshot>;
                    for (const mp of parsed.Maps ?? []) {
                        if (mp?.EntityMapID) {
                            priorMapsFromJSON.set(mp.EntityMapID.toLowerCase(), mp);
                        }
                    }
                } catch { /* ignore unparseable pre-crash ProgressJSON */ }
            }

            console.log(
                `[IntegrationEngine] Resuming run ${runID.substring(0, 8)}... ` +
                `for ${companyIntegrationID.substring(0, 8)}... ` +
                `(${completedMapIDs.size} entity maps already completed)`
            );

            // Recover what this run was ASKED to do. Without this the resume rebuilds config from
            // the CompanyIntegration alone, so an adopted run silently loses its options — most
            // damagingly FullSync, which exists precisely to distrust the watermark. An adopted
            // full sync would resume incrementally, fetch nothing, and report Success.
            // Unparseable/absent ConfigData falls back to defaults rather than refusing to resume.
            let resumeOptions: IntegrationSyncOptions | undefined;
            let resumeTriggerType: SyncTriggerType = 'Scheduled';
            try {
                const cfg = JSON.parse(run.ConfigData ?? '{}') as { triggerType?: SyncTriggerType; options?: IntegrationSyncOptions | null };
                resumeOptions = cfg.options ?? undefined;
                if (cfg.triggerType) resumeTriggerType = cfg.triggerType;
            } catch {
                console.warn(`[IntegrationEngine] Run ${runID.substring(0, 8)} has unparseable ConfigData; resuming with defaults`);
            }
            if (resumeOptions?.FullSync) {
                console.log(`[IntegrationEngine] Run ${runID.substring(0, 8)} was a FULL sync — resuming as full, not incremental`);
            }

            // Load config and filter to only remaining entity maps (by map ID)
            const config = await this.loadRunConfiguration(companyIntegrationID, contextUser, resumeOptions);
            const totalMapCount = config.entityMaps.length;
            const mapNameByID = new Map(
                config.entityMaps.map(em => [em.ID.toLowerCase(), em.ExternalObjectName ?? em.Entity ?? ''])
            );
            const priorSeeds: PriorMapSeed[] = [];
            for (const mapId of completedMapIDs) {
                const fromJSON = priorMapsFromJSON.get(mapId);
                const detailProcessed = detailProcessedByMapID.get(mapId) ?? 0;
                if (fromJSON) {
                    priorSeeds.push({
                        entityMapID: fromJSON.EntityMapID,
                        entityName: fromJSON.EntityName || mapNameByID.get(mapId) || '',
                        processed: Math.max(fromJSON.Processed ?? 0, detailProcessed),
                        created: fromJSON.Created ?? 0,
                        updated: fromJSON.Updated ?? 0,
                        deleted: fromJSON.Deleted ?? 0,
                        skipped: fromJSON.Skipped ?? 0,
                        errored: fromJSON.Errored ?? 0,
                    });
                } else {
                    priorSeeds.push({
                        entityMapID: mapId,
                        entityName: mapNameByID.get(mapId) ?? '',
                        processed: detailProcessed,
                        created: 0,
                        updated: 0,
                        deleted: 0,
                        skipped: 0,
                        errored: 0,
                    });
                }
            }

            const remainingMaps = config.entityMaps.filter(
                em => !completedMapIDs.has(em.ID.toLowerCase())
            );

            if (remainingMaps.length === 0) {
                console.log(`[IntegrationEngine] All entity maps completed for run ${runID.substring(0, 8)}, marking as Success`);
                const completedAggregator = new SyncProgressAggregator(totalMapCount, priorSeeds);
                const completedSnapshot: SyncProgressSnapshot = {
                    StartedAt: run.StartedAt ? new Date(run.StartedAt) : new Date(),
                    CurrentEntity: '',
                    EntityMapsTotal: totalMapCount,
                    EntityMapsCompleted: totalMapCount,
                    RecordsProcessed: 0,
                    RecordsCreated: 0,
                    RecordsUpdated: 0,
                    RecordsDeleted: 0,
                    RecordsErrored: 0,
                    RecordsSkipped: 0,
                    TriggerType: resumeTriggerType,
                    RunID: runID,
                    Status: 'In Progress',
                };
                completedAggregator.WriteInto(completedSnapshot);
                run.EndedAt = new Date();
                run.Status = 'Success';
                run.TotalRecords = completedSnapshot.RecordsProcessed;
                ownership.SyncEntityOwnershipFields(run, JSON.stringify(completedSnapshot));
                await run.Save();
                await ownership.Release('Success');
                return;
            }

            console.log(`[IntegrationEngine] Resuming ${remainingMaps.length} remaining entity maps (of ${totalMapCount} total)`);

            // Replace entityMaps with only the remaining ones
            config.entityMaps = remainingMaps;

            const resumeStartedAt = run.StartedAt ? new Date(run.StartedAt) : new Date();
            const abortController = new AbortController();
            const progressAggregator = new SyncProgressAggregator(totalMapCount, priorSeeds);
            const progressSnapshot: SyncProgressSnapshot = {
                StartedAt: resumeStartedAt,
                CurrentEntity: '',
                EntityMapsTotal: totalMapCount,
                EntityMapsCompleted: priorSeeds.length,
                RecordsProcessed: 0,
                RecordsCreated: 0,
                RecordsUpdated: 0,
                RecordsDeleted: 0,
                RecordsErrored: 0,
                RecordsSkipped: 0,
                TriggerType: resumeTriggerType,
                RunID: runID,
                Status: 'In Progress',
            };
            progressAggregator.WriteInto(progressSnapshot);
            IntegrationEngine.liveProgress.set(lockKey, progressSnapshot);
            const runCtx: EngineRunContext = {
                provider: prov,
                ownership,
                abortController,
                progressSnapshot,
                progressAggregator,
                cancelRequested: false,
                ownershipLost: false,
            };

            const wrappedProgress: OnProgressCallback = (progress) => {
                this.applyRunProgress(runCtx, progress, progress.MapStarted === true || progress.MapCompleted === true);
            };

            const logger = new SyncLogger({ CiId: companyIntegrationID, Integration: config.companyIntegration.Integration ?? null });
            logger.attachRunId(runID);
            this.startRunRecorder(config, resumeTriggerType);
            const progressEmitter = this.createSyncProgressEmitter(
                runID,
                companyIntegrationID,
                config,
                resumeTriggerType,
                resumeOptions,
                resumeStartedAt.getTime()
            );
            if (progressEmitter) {
                logger.attachEmitter(progressEmitter);
                try { progressEmitter.runStart('Sync run resumed'); } catch { /* best-effort */ }
            }
            logger.emit('sync.run.start', {
                triggerType: resumeTriggerType,
                resumed: true,
                priorCompletedMaps: priorSeeds.length,
                remainingMaps: remainingMaps.length,
                totalMaps: totalMapCount,
                fullSync: resumeOptions?.FullSync ?? false,
            });

            void ownership.WriteProgress(JSON.stringify(progressSnapshot), 0, true);
            ownership.StartHeartbeat({
                onLost: () => { runCtx.ownershipLost = true; abortController.abort(); },
                onCancelRequested: () => { runCtx.cancelRequested = true; abortController.abort(); },
                progressSupplier: () => JSON.stringify(progressSnapshot),
            });

            const result = await IntegrationEngine.runContext.run(runCtx, async () => {
                try {
                    const r = await this.executeEntityMaps(config, run, contextUser, wrappedProgress, abortController.signal, logger);
                    const priorTotals = progressAggregator.GetPriorTotals();
                    r.RecordsProcessed += priorTotals.processed;
                    r.RecordsCreated += priorTotals.created;
                    r.RecordsUpdated += priorTotals.updated;
                    r.RecordsDeleted += priorTotals.deleted;
                    r.RecordsSkipped += priorTotals.skipped;
                    r.RecordsErrored += priorTotals.errored;
                    r.Analytics = config.recorder?.BuildSummary();
                    r.RunID = runID;
                    r.Duration = Date.now() - resumeStartedAt.getTime();
                    if (r.RecordsErrored > 0 && !r.ErrorMessage) {
                        r.ErrorMessage = `Sync completed with ${r.RecordsErrored} error(s)`;
                    }
                    await this.finalizeRun(run, r, contextUser, undefined, abortController.signal.aborted);
                    logger.FlushWarningRollups();
                    logger.emit('sync.run.complete', {
                        success: r.Success && r.RecordsErrored === 0,
                        resumed: true,
                        durationMs: r.Duration,
                        recordsProcessed: r.RecordsProcessed,
                        recordsCreated: r.RecordsCreated,
                        recordsUpdated: r.RecordsUpdated,
                        recordsDeleted: r.RecordsDeleted,
                        recordsSkipped: r.RecordsSkipped,
                        recordsErrored: r.RecordsErrored,
                        errorCount: r.Errors?.length ?? 0,
                    });
                    const completionMessage = BuildRunCompletionMessage(r.IncompleteObjects ?? [], r.ErrorMessage, abortController.signal.aborted);
                    await this.finalizeSyncProgress(progressEmitter, abortController.signal.aborted ? 'cancelled' : 'completed', completionMessage);
                    return r;
                } catch (resumeExecErr) {
                    const msg = resumeExecErr instanceof Error ? resumeExecErr.message : String(resumeExecErr);
                    logger.FlushWarningRollups();
                    logger.emit('sync.run.fail', { error: msg, resumed: true, durationMs: Date.now() - resumeStartedAt.getTime() });
                    await this.finalizeSyncProgress(progressEmitter, 'failed', msg);
                    throw resumeExecErr;
                }
            });
            resumeResult = result;

            console.log(
                `[IntegrationEngine] Resume complete for ${runID.substring(0, 8)}: ` +
                `${result.RecordsCreated} created, ${result.RecordsUpdated} updated, ` +
                `${result.RecordsErrored} errored`
            );
        } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            console.error(`[IntegrationEngine] Failed to resume run ${runID.substring(0, 8)}: ${errMsg}`);

            if (err instanceof RunOwnershipLostError) {
                // We were fenced out mid-resume — the NEW owner now owns the run row.
                // Writing 'Failed' here would clobber the live holder's state.
                console.warn(`[IntegrationEngine] Resume of run ${runID.substring(0, 8)} lost ownership — leaving the run row to its new owner`);
            } else {
                // Mark as failed so it doesn't get picked up again
                const latestSnap = IntegrationEngine.liveProgress.get(lockKey);
                await ownership.FlushProgress();
                ownership.StopHeartbeat();
                run.EndedAt = new Date();
                run.Status = 'Failed';
                run.ErrorLog = JSON.stringify([{ ErrorMessage: `Resume failed: ${errMsg}` }]);
                ownership.SyncEntityOwnershipFields(run, latestSnap ? JSON.stringify(latestSnap) : undefined);
                await run.Save();
                try { await ownership.Release('Failed'); } catch { /* lease will simply expire */ }
            }
        } finally {
            ownership.StopHeartbeat();
            // Release the C1 lock + unblock any RunSync that began awaiting this resume (RunSync returns
            // `existing`). Resolve with the real result when we have one, else a benign empty result so no
            // waiter hangs. Promise resolve is idempotent and the early-exit `return`s also land here.
            IntegrationEngine.activeSyncs.delete(lockKey);
            IntegrationEngine.liveProgress.delete(lockKey);
            resolveResumeLock(resumeResult ?? {
                Success: false, ErrorMessage: 'Resume produced no result', RecordsProcessed: 0,
                RecordsCreated: 0, RecordsUpdated: 0, RecordsDeleted: 0, RecordsErrored: 0,
                RecordsSkipped: 0, Errors: [], EntityMapResults: [], Duration: 0,
            });
        }
        });
    }

    /**
     * Executes a full sync run for a company integration.
     * If a sync is already running for the same integration, waits for it to finish
     * and returns the existing result (concurrency lock).
     *
     * @param companyIntegrationID - ID of the CompanyIntegration to sync
     * @param contextUser - User context for all data operations
     * @param triggerType - What triggered this sync (defaults to 'Manual')
     * @param onProgress - Optional callback invoked with progress updates during sync
     * @param onNotification - Optional callback invoked with a notification when the sync completes or fails
     * @returns Aggregate sync result with record counts and errors
     */
    public async RunSync(
        companyIntegrationID: string,
        contextUser: UserInfo,
        triggerType: SyncTriggerType = 'Manual',
        onProgress?: OnProgressCallback,
        onNotification?: OnNotificationCallback,
        options?: IntegrationSyncOptions,
        provider?: IMetadataProvider
    ): Promise<SyncResult> {
        // The connection's catalog is in scope for the WHOLE run: the DAG, the excluded-field
        // resolution and every connector-side GetCachedObject resolve to this connection's own
        // rows once it has them, and to the shared declared rows until it does.
        //
        // A WARMED scope: the run warms each map's objects before the map reads them (see
        // ExecuteEntityMaps), so inside it a cold read is a missed warm site and throws instead of
        // quietly answering with no fields. Entered synchronously, as before — the catalog itself
        // is loaded at the head of ExecuteEntityMaps, inside the run's own error handling.
        return RunInWarmedCatalogScope(companyIntegrationID, () =>
            this.runWithOwnedContext(companyIntegrationID, contextUser, triggerType, onProgress, onNotification, options, provider));
    }

    /**
     * Worker-mode enqueue (PR 1 item 8): create the run row with `Status='Queued'` and
     * return its ID immediately, without executing anything. A worker process picks it up
     * via {@link ExecuteQueuedRun}; the claim sproc provides the mutual exclusion, so any
     * number of workers can poll the same queue safely.
     *
     * The trigger type and sync options are persisted on the run's `ConfigData` so the
     * worker executes exactly what the caller asked for, in a different process.
     */
    public async EnqueueSync(
        companyIntegrationID: string,
        contextUser: UserInfo,
        triggerType: SyncTriggerType = 'Manual',
        options?: IntegrationSyncOptions,
        provider?: IMetadataProvider
    ): Promise<string> {
        const md = provider ?? Metadata.Provider;
        const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>('MJ: Company Integration Runs', contextUser);
        run.NewRecord();
        run.CompanyIntegrationID = companyIntegrationID;
        run.RunByUserID = contextUser.ID;
        run.StartedAt = new Date();
        run.Status = 'Queued';
        run.TotalRecords = 0;
        run.ConfigData = JSON.stringify({ triggerType, options: options ?? null });
        const queuedSnapshot: SyncProgressSnapshot = {
            StartedAt: run.StartedAt,
            CurrentEntity: 'Queued',
            EntityMapsTotal: 0,
            EntityMapsCompleted: 0,
            RecordsProcessed: 0,
            RecordsCreated: 0,
            RecordsUpdated: 0,
            RecordsDeleted: 0,
            RecordsErrored: 0,
            RecordsSkipped: 0,
            TriggerType: triggerType,
            Status: 'Queued',
        };
        run.ProgressJSON = JSON.stringify(queuedSnapshot);
        if (options?.ScheduledJobRunID) {
            run.Set('ScheduledJobRunID', options.ScheduledJobRunID);
        }
        if (!(await run.Save())) {
            throw new Error(`Failed to enqueue sync run: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        console.log(`[IntegrationEngine] Enqueued run ${run.ID} for ${companyIntegrationID} (${triggerType})`);
        return run.ID;
    }

    /**
     * Worker-mode execution (PR 1 item 8): take a `Queued` run row, claim it, and execute
     * it in THIS process. Returns a failed result (without side effects) when the run is
     * no longer queued or when another worker won the claim — losing the race is normal
     * and must never be treated as an error condition by the caller's poll loop.
     */
    public async ExecuteQueuedRun(
        runID: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<SyncResult> {
        const md = provider ?? Metadata.Provider;
        const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>('MJ: Company Integration Runs', contextUser);
        if (!(await run.Load(runID))) {
            return this.emptyFailedResult(`Queued run ${runID} not found`);
        }
        if (run.Status !== 'Queued') {
            return this.emptyFailedResult(`Run ${runID} is '${run.Status}', not 'Queued' — another worker already took it`);
        }
        // A cancel issued while the run was still QUEUED must stop it here. CancelSync stamps
        // both 'In Progress' and 'Queued' rows, but the only consumer of the stamp is the
        // running loop's batch-boundary / lease-renewal check — a queued run has no loop yet,
        // so without this gate the worker claims the cancelled row moments later and executes
        // it to completion. Verified live: run E3F51F9A was stamped CancelRequestedAt at
        // 15:50:46.643 and still finished Status='Success' at 15:50:48.646.
        // Finalize the same way an aborted in-flight run finalizes (FinalizeRun): 'Cancelled'
        // with an explicit ErrorLog carrying the reason.
        if (run.CancelRequestedAt != null) {
            run.EndedAt = new Date();
            run.Status = 'Cancelled';
            run.ErrorLog = 'Sync cancelled by user before it started';
            if (!(await run.Save())) {
                console.warn(`[IntegrationEngine] Could not finalize cancelled queued run ${runID}: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            console.log(`[IntegrationEngine] Queued run ${runID} was cancelled before start — not executing`);
            return this.emptyFailedResult('Sync cancelled by user before it started');
        }

        let triggerType: SyncTriggerType = 'Scheduled';
        let options: IntegrationSyncOptions | undefined;
        try {
            const config = JSON.parse(run.ConfigData ?? '{}') as { triggerType?: SyncTriggerType; options?: IntegrationSyncOptions | null };
            if (config.triggerType) triggerType = config.triggerType;
            options = config.options ?? undefined;
        } catch {
            // A run whose ConfigData we can't read still executes — with defaults, not silently skipped.
            console.warn(`[IntegrationEngine] Run ${runID} has unparseable ConfigData; executing with defaults`);
        }

        return this.runWithOwnedContext(
            run.CompanyIntegrationID, contextUser, triggerType, undefined, undefined, options, provider, run
        );
    }

    /** A zero-work failed SyncResult — used for refusals that must not look like partial work. */
    private emptyFailedResult(message: string): SyncResult {
        return {
            Success: false, ErrorMessage: message, RecordsProcessed: 0, RecordsCreated: 0,
            RecordsUpdated: 0, RecordsDeleted: 0, RecordsErrored: 0, RecordsSkipped: 0,
            Errors: [], EntityMapResults: [], Duration: 0,
        };
    }

    /**
     * Shared body of {@link RunSync} and {@link ExecuteQueuedRun}: acquires the per-connection
     * concurrency lock, establishes the per-run AsyncLocalStorage context (own provider, own
     * abort controller, own progress snapshot) and executes. `existingRun` is supplied by the
     * worker path so a queued row is executed rather than a new row created.
     */
    private async runWithOwnedContext(
        companyIntegrationID: string,
        contextUser: UserInfo,
        triggerType: SyncTriggerType,
        onProgress: OnProgressCallback | undefined,
        onNotification: OnNotificationCallback | undefined,
        options: IntegrationSyncOptions | undefined,
        provider: IMetadataProvider | undefined,
        existingRun?: MJCompanyIntegrationRunEntity
    ): Promise<SyncResult> {
        const lockKey = companyIntegrationID.toLowerCase();
        const existing = IntegrationEngine.activeSyncs.get(lockKey);
        if (existing) {
            console.warn(`[IntegrationEngine] Sync already running for ${lockKey}, waiting...`);
            return existing;
        }

        // A metadata refresh / schema evolution / RSU pipeline holds the maintenance
        // lock — a sync starting mid-refresh would read half-rewritten metadata/field maps/DDL.
        // Refuse loudly (no queueing: the refresh may restart the process; the caller/schedule
        // simply retries after it completes).
        const maintenance = IntegrationEngine.maintenanceLocks.get(lockKey);
        if (maintenance) {
            const message = `Sync refused: ${maintenance.Reason} is in progress for this connection (since ${maintenance.AcquiredAt.toISOString()}). Retry after it completes.`;
            console.warn(`[IntegrationEngine] ${message}`);
            return {
                Success: false, ErrorMessage: message, RecordsProcessed: 0, RecordsCreated: 0,
                RecordsUpdated: 0, RecordsDeleted: 0, RecordsErrored: 0, RecordsSkipped: 0,
                Errors: [], EntityMapResults: [], Duration: 0,
            };
        }

        // Per-run context (PR 1 item 7): the run's OWN provider (captured, never stored on
        // the engine), a local abort controller (plumbing driven by the DB cancel/fence
        // signals — never a cross-process source of truth), and a local progress snapshot
        // that the ownership service persists to ProgressJSON on the run row.
        const abortController = new AbortController();
        const progressAggregator = new SyncProgressAggregator(0);
        const progressSnapshot: SyncProgressSnapshot = {
            StartedAt: new Date(),
            CurrentEntity: '',
            EntityMapsTotal: 0,
            EntityMapsCompleted: 0,
            RecordsProcessed: 0,
            RecordsCreated: 0,
            RecordsUpdated: 0,
            RecordsDeleted: 0,
            RecordsErrored: 0,
            RecordsSkipped: 0,
            TriggerType: triggerType,
            Status: 'In Progress',
        };
        const runCtx: EngineRunContext = {
            provider: provider ?? Metadata.Provider,
            abortController,
            progressSnapshot,
            progressAggregator,
            cancelRequested: false,
            ownershipLost: false,
        };

        const wrappedProgress: OnProgressCallback = (progress) => {
            this.applyRunProgress(runCtx, progress, progress.MapStarted === true || progress.MapCompleted === true);
            if (onProgress) onProgress(progress);
        };

        // Enter the AsyncLocalStorage scope — every helper the run calls resolves
        // ProviderToUse / write chain / ownership from THIS context, isolated per run.
        const syncPromise = IntegrationEngine.runContext.run(runCtx, () => this.executeSyncInternal(
            companyIntegrationID, contextUser, triggerType, wrappedProgress, onNotification, options, abortController.signal, existingRun
        ));
        IntegrationEngine.activeSyncs.set(lockKey, syncPromise);
        IntegrationEngine.liveProgress.set(lockKey, progressSnapshot);
        try {
            return await syncPromise;
        } finally {
            IntegrationEngine.activeSyncs.delete(lockKey);
            IntegrationEngine.liveProgress.delete(lockKey);
            runCtx.ownership?.StopHeartbeat();
        }
    }

    /**
     * Internal sync execution method. Contains the full orchestration logic.
     */
    private async executeSyncInternal(
        companyIntegrationID: string,
        contextUser: UserInfo,
        triggerType: SyncTriggerType,
        onProgress?: OnProgressCallback,
        onNotification?: OnNotificationCallback,
        options?: IntegrationSyncOptions,
        abortSignal?: AbortSignal,
        existingRun?: MJCompanyIntegrationRunEntity
    ): Promise<SyncResult> {
        const startTime = Date.now();
        const logger = new SyncLogger({ CiId: companyIntegrationID, Integration: null });
        logger.emit('sync.run.start', {
            triggerType,
            fullSync: options?.FullSync ?? false,
            scheduledJobRunID: options?.ScheduledJobRunID ?? null,
            entityMapIDsFilter: options?.EntityMapIDs ?? null,
            syncDirectionOverride: options?.SyncDirection ?? null,
        });

        /**
         * Re-read the IO/IOF catalog before the run starts (also covers resumed runs — both paths land here).
         *
         * Everything else a run reads is fresh per run (LoadRunConfiguration and LoadFieldMaps
         * read CI/entity maps/field maps with BypassCache) — but IntegrationObject and
         * IntegrationObjectField are served from this engine's BaseEngine arrays, loaded at
         * process start and auto-refreshed only by IN-PROCESS BaseEntity saves. A catalog edit
         * made by direct SQL, a sproc-based sync push, or another process is therefore invisible
         * to syncs until the host restarts — an AccessPath or field-type correction keeps being
         * ignored run after run with nothing in the log to say why. The apply/evolution
         * resolvers already do an invalidate+reload for exactly this reason; the sync path
         * never got the same treatment.
         *
         * Only the two catalog arrays are refreshed — not Config(true), which reloads all eight
         * datasets unfiltered on every run. The loader is called directly with bypassCache=true
         * because RefreshItem defaults to the local cache — which is the very thing that is
         * stale. Replacing the arrays is also what invalidates this PR's memoised views: both
         * the per-object field index and the per-record GetCachedFields memo key on ARRAY
         * IDENTITY, so they rebuild lazily on first read after the swap.
         */
        await IntegrationEngineBase.Instance.RefreshCatalog(contextUser);

        const config = await this.loadRunConfiguration(companyIntegrationID, contextUser, options);
        logger.attachIntegrationName(config.companyIntegration.Integration);
        logger.emit('sync.config.loaded', {
            integration: config.companyIntegration.Integration,
            integrationID: config.companyIntegration.IntegrationID,
            entityMapsCount: config.entityMaps.length,
            entityMaps: config.entityMaps.map(em => ({
                ExternalObjectName: em.ExternalObjectName,
                Entity: em.Entity,
                SyncDirection: em.SyncDirection,
                IsActive: em.SyncEnabled === true,
                Priority: em.Priority ?? null,
            })),
            maxBatchSize: this.MaxBatchSize,
        });
        logger.emit('sync.connector.built', {
            connectorClass: config.connector?.constructor?.name ?? null,
        });
        this.startRunRecorder(config, triggerType);

        // IsActive gate (single authoritative engine-level enforcement). A deactivated
        // CompanyIntegration must not sync regardless of which path triggered it — the GQL
        // StartSync mutation, the scheduled-job driver, or any future caller all funnel
        // through here. Gating BEFORE CreateRunRecord guarantees no orphan 'In Progress'
        // run row is produced for a deactivated connector. IsActive is boolean | null;
        // only an explicit false aborts (null/undefined = not gated, preserving behavior
        // for connections predating the flag).
        if (config.companyIntegration.IsActive === false) {
            const message = 'Connector is deactivated (IsActive=false); sync not started';
            logger.emit('sync.warning', { reason: 'deactivated', message });
            // A queued row must not sit in the queue forever being re-polled by every worker.
            if (existingRun) {
                existingRun.Status = 'Failed';
                existingRun.ErrorLog = message;
                existingRun.EndedAt = new Date();
                if (!(await existingRun.Save())) {
                    console.warn(`[IntegrationEngine] Failed to fail-out deactivated queued run ${existingRun.ID}: ${existingRun.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            }
            return {
                Success: false,
                ErrorMessage: message,
                RecordsProcessed: 0,
                RecordsCreated: 0,
                RecordsUpdated: 0,
                RecordsDeleted: 0,
                RecordsErrored: 0,
                RecordsSkipped: 0,
                Errors: [],
                EntityMapResults: [],
                Duration: Date.now() - startTime,
            };
        }

        // Worker mode executes a row that already exists (Status='Queued'); the direct path creates one.
        const run = existingRun ?? await this.createRunRecord(config.companyIntegration, triggerType, contextUser, options?.ScheduledJobRunID, options);
        logger.attachRunId(run.ID);

        // ── Durable-run ownership (PR 1 item 3): claim before the first batch. ──
        // The claim is ONE atomic UPDATE (unowned OR expired lease) that bumps FenceToken;
        // zero rows back means another process owns this run and we must not proceed.
        // Renewal runs from a TIMER at ~lease/3 (not the batch loop) so a long batch never
        // looks dead; the lease is max(default, MaxRuntimeMinutes) so a configured long run
        // only ever EXTENDS protection. The heartbeat's renewal result doubles as the
        // cross-process cancel poll.
        const runCtx = this.currentRunContext;
        if (runCtx) {
            const ownership = new RunOwnershipService(
                runCtx.provider as DatabaseProviderBase,
                run.ID,
                options?.MaxRuntimeMinutes ?? undefined,
                contextUser
            );
            const claimed = await ownership.Claim();
            if (!claimed) {
                const message = `Run ${run.ID} could not be claimed — another process holds a live lease or the run has already finished. Not proceeding.`;
                logger.emit('sync.warning', { reason: 'claim-lost', message });
                return {
                    Success: false, ErrorMessage: message, RecordsProcessed: 0, RecordsCreated: 0,
                    RecordsUpdated: 0, RecordsDeleted: 0, RecordsErrored: 0, RecordsSkipped: 0,
                    Errors: [], EntityMapResults: [], Duration: Date.now() - startTime, RunID: run.ID,
                };
            }
            runCtx.ownership = ownership;
            runCtx.progressSnapshot.RunID = run.ID;
            runCtx.progressSnapshot.Status = 'In Progress';
            runCtx.progressAggregator.SetTotalMaps(config.entityMaps.length);
            runCtx.progressAggregator.WriteInto(runCtx.progressSnapshot);

            // Worker mode: the claim is what promotes a Queued row to In Progress. Doing it
            // AFTER the claim (never before) means a worker that loses the race never touches
            // the row, so the winner's status is the only one written.
            if (existingRun && existingRun.Status === 'Queued') {
                existingRun.Status = 'In Progress';
                existingRun.StartedAt = new Date();
                runCtx.progressSnapshot.StartedAt = existingRun.StartedAt;
                ownership.SyncEntityOwnershipFields(existingRun, JSON.stringify(runCtx.progressSnapshot));
                if (!(await existingRun.Save())) {
                    console.warn(`[IntegrationEngine] Failed to mark claimed run ${existingRun.ID} In Progress: ${existingRun.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            }

            void ownership.WriteProgress(JSON.stringify(runCtx.progressSnapshot), 0, true);
            ownership.StartHeartbeat({
                onLost: () => {
                    runCtx.ownershipLost = true;
                    runCtx.abortController.abort();
                },
                onCancelRequested: () => {
                    runCtx.cancelRequested = true;
                    runCtx.abortController.abort();
                },
                progressSupplier: () => JSON.stringify(runCtx.progressSnapshot),
            });
        }

        // Durable, queryable, restart-surviving artifact stream for this sync. runID is
        // the CompanyIntegrationRun.ID so the JSONL artifact cross-correlates with the run
        // row. Exposed over GraphQL (IntegrationListRuns / IntegrationGetRun /
        // IntegrationTailRunEvents). Construction is best-effort — a logging-dir problem
        // must never block a sync.
        const progress = this.createSyncProgressEmitter(run.ID, companyIntegrationID, config, triggerType, options, startTime);
        if (progress) {
            logger.attachEmitter(progress);
            try { progress.runStart('Sync run started'); } catch { /* best-effort */ }
        }

        try {
            const result = await this.executeEntityMaps(config, run, contextUser, onProgress, abortSignal, logger);
            result.Analytics = config.recorder?.BuildSummary();
            result.RunID = run.ID;
            result.Duration = Date.now() - startTime;
            if (result.RecordsErrored > 0) {
                result.ErrorMessage = `Sync completed with ${result.RecordsErrored} error(s)`;
            }
            await this.finalizeRun(run, result, contextUser, onNotification, abortSignal?.aborted);
            // Post-sync custom-column promotion (gaps.md §2 / M2). Self-gated server-side: a
            // customs-free sync does no work. Skipped for an aborted run. Never throws into the sync.
            if (!abortSignal?.aborted) {
                result.SchemaUpdate = await this.invokePostSyncPromotionSafe(companyIntegrationID, contextUser, result);
                // Restart-signal (M3): when columns were promoted, surface it on the structured
                // stream so a watching client (IntegrationTailRunEvents) knows an MJAPI restart is
                // needed to expose the new columns over GraphQL — read as intentional, not a crash.
                // No new columns ⇒ no event ⇒ no restart (the convergence/1× guarantee). The new
                // columns are already usable by the NEXT sync without a restart (metadata refreshed).
                if (result.SchemaUpdate?.SchemaUpdatePending) {
                    logger.emit('sync.schema_update', {
                        columnsAdded: result.SchemaUpdate.ColumnsAdded,
                        restartRequiredForGraphQL: true,
                    });
                }
                // Surface any non-fatal promotion problems on the structured stream so the operator
                // sees what DIDN'T promote (RSU/DDL/save failure, per-pass cap deferral, missing map) —
                // promotion never fails the sync, but a swallowed problem must not be invisible (§4).
                for (const w of result.SchemaUpdate?.Warnings ?? []) {
                    logger.warning('schema-promotion', 'CUSTOM_COLUMN_PROMOTION_WARNING', w);
                }
            }
            const summary = this.buildSyncResultBody(config.companyIntegration.Integration, result);
            // Repeated warnings are rolled up by code (SyncLogger.warning) and the summary is emitted
            // HERE — before the terminal event, so it lands inside this run's own artifact stream.
            logger.FlushWarningRollups();
            logger.emit('sync.run.complete', {
                success: result.Success && result.RecordsErrored === 0,
                durationMs: result.Duration,
                recordsProcessed: result.RecordsProcessed,
                recordsCreated: result.RecordsCreated,
                recordsUpdated: result.RecordsUpdated,
                recordsDeleted: result.RecordsDeleted,
                recordsSkipped: result.RecordsSkipped,
                recordsErrored: result.RecordsErrored,
                errorCount: result.Errors?.length ?? 0,
            });
            // A cancelled run returns normally (no throw) with abortSignal.aborted set — finalize it as
            // 'cancelled' (exitReason='aborted'), NOT 'completed', so a stopped run is distinguishable.
            //
            // MJ-RUN-4: a run that abandoned objects must not read as an unqualified success. It is
            // still 'completed' — the watermark is held and the unfetched window retries next run,
            // so this is not a failure — but the message has to name what did not finish, or a
            // nightly sync that dies on its first page every night looks like an unbroken run of
            // clean Successes with TotalRecords=0.
            const completionMessage = BuildRunCompletionMessage(result.IncompleteObjects ?? [], result.ErrorMessage, abortSignal?.aborted === true);
            await this.finalizeSyncProgress(progress, abortSignal?.aborted ? 'cancelled' : 'completed', completionMessage);
            console.log(`[IntegrationEngine] Sync complete:\n${summary}`);
            return result;
        } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            // A failing run is exactly where a warning cascade is most likely, so flush the rollups
            // on this path too — before the terminal fail event.
            logger.FlushWarningRollups();
            logger.emit('sync.run.fail', { error: errMsg, durationMs: Date.now() - startTime });
            // Ownership lost (fence moved / lease reclaimed): the run row now belongs to
            // ANOTHER process — writing a terminal status to it here would clobber the new
            // owner's state. Stop everything locally and walk away without touching the row.
            const ctx = this.currentRunContext;
            if (err instanceof RunOwnershipLostError || ctx?.ownershipLost) {
                ctx?.ownership?.StopHeartbeat();
                await this.finalizeSyncProgress(progress, 'failed', errMsg);
                console.warn(`[IntegrationEngine] Run ${run.ID} ownership lost — aborted without writing the run row.`);
                return {
                    Success: false, ErrorMessage: errMsg, RecordsProcessed: 0, RecordsCreated: 0,
                    RecordsUpdated: 0, RecordsDeleted: 0, RecordsErrored: 0, RecordsSkipped: 0,
                    Errors: [], EntityMapResults: [], Duration: Date.now() - startTime, RunID: run.ID,
                };
            }
            await this.finalizeSyncProgress(progress, 'failed', errMsg);
            this.recordRunFailure(config, run, err);
            await this.failRun(run, err, contextUser, onNotification);
            throw err;
        }
    }

    /**
     * Builds the durable progress emitter for a sync run. Best-effort: returns
     * undefined (and never throws) if the artifact store can't be initialized, so
     * structured logging can never block a sync.
     */
    private createSyncProgressEmitter(
        runID: string,
        companyIntegrationID: string,
        config: RunConfiguration,
        triggerType: SyncTriggerType,
        options: IntegrationSyncOptions | undefined,
        startTimeMs: number
    ): IntegrationProgressEmitter | undefined {
        try {
            return new IntegrationProgressEmitter({
                runID,
                runKind: 'SyncRun',
                integrationID: config.companyIntegration.IntegrationID ?? undefined,
                companyIntegrationID,
                triggerType: this.mapTriggerTypeForManifest(triggerType),
                startedAt: new Date(startTimeMs).toISOString(),
                context: {
                    integration: config.companyIntegration.Integration ?? undefined,
                    fullSync: options?.FullSync ?? false,
                    entityMapCount: config.entityMaps.length,
                },
            });
        } catch {
            return undefined;
        }
    }

    /** Maps the engine SyncTriggerType to the manifest's triggerType vocabulary. */
    private mapTriggerTypeForManifest(t: SyncTriggerType): 'Manual' | 'Scheduled' | 'Webhook' | 'Pipeline' | 'Restart' {
        switch (t) {
            case 'Scheduled': return 'Scheduled';
            case 'Webhook': return 'Webhook';
            default: return 'Manual';
        }
    }

    /** Writes the terminal artifact result + flushes. Best-effort — never throws. */
    private async finalizeSyncProgress(
        progress: IntegrationProgressEmitter | undefined,
        outcome: 'completed' | 'failed' | 'cancelled',
        message?: string
    ): Promise<void> {
        if (!progress) return;
        try {
            switch (outcome) {
                case 'completed':
                    await progress.complete(message ?? 'Sync run complete');
                    break;
                case 'cancelled':
                    // A user/system abort stopped the run mid-flight. The persisted
                    // CompanyIntegrationRun has no 'Cancelled' status, so exitReason='aborted'
                    // on the artifact is the GQL-visible signal that distinguishes a stopped
                    // run from one that completed (partial state is still durable).
                    await progress.cancel(message ?? 'Sync cancelled by user');
                    break;
                case 'failed':
                    await progress.fail(message ?? 'Sync run failed');
                    break;
            }
            await progress.flush();
        } catch {
            /* best-effort terminal write */
        }
    }

    /**
     * Loads all configuration needed for a sync run.
     */
    private async loadRunConfiguration(
        companyIntegrationID: string,
        contextUser: UserInfo,
        options?: IntegrationSyncOptions
    ): Promise<RunConfiguration> {
        const rv = new RunView();

        // BypassCache on ALL three: this loads the live configuration a sync is about to ACT on — the
        // CompanyIntegration toggles, the per-entity-map Configuration (partitionReconcile/Merkle, sync
        // direction, priority), and the connector mapping. A sync MUST decide from committed state, never a
        // stale filtered cache. Without this, a config the caller just wrote (e.g. enabling partition
        // reconcile) is invisible to the very next run on a dialect whose filtered-cache invalidation lags
        // (observed: PG read the pre-toggle entity map → fell to the Timestamp path → never wrote the
        // ChangeToken rollup snapshot, while SQL Server saw the fresh config). Same committed-state rule as
        // the match/record-map/idempotency reads.
        const [ciResult, entityMapsResult, integrationsResult] = await rv.RunViews([
            {
                EntityName: 'MJ: Company Integrations',
                ExtraFilter: `ID='${companyIntegrationID}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            {
                EntityName: 'MJ: Company Integration Entity Maps',
                ExtraFilter: `CompanyIntegrationID='${companyIntegrationID}' AND SyncEnabled=1 AND Status='Active'`,
                OrderBy: 'Priority ASC',
                ResultType: 'entity_object',
                BypassCache: true,
                // Every selected object must sync: the entity's row cap would drop the maps past it.
                IgnoreMaxRows: true,
            },
            {
                EntityName: 'MJ: Integrations',
                ExtraFilter: '',
                ResultType: 'entity_object',
                BypassCache: true,
            },
        ], contextUser);

        const companyIntegration = (ciResult.Results as MJCompanyIntegrationEntity[])[0];
        if (!companyIntegration) {
            throw new Error(`CompanyIntegration not found: ${companyIntegrationID}`);
        }

        const integration = (integrationsResult.Results as MJIntegrationEntity[])
            .find(i => UUIDsEqual(i.ID, companyIntegration.IntegrationID));
        if (!integration) {
            throw new Error(`Integration not found for CompanyIntegration: ${companyIntegrationID}`);
        }

        const connector = ConnectorFactory.Resolve(integration);

        let entityMaps = entityMapsResult.Results as ICompanyIntegrationEntityMap[];

        // Filter to specific entity maps if requested
        if (options?.EntityMapIDs && options.EntityMapIDs.length > 0) {
            const requestedIDs = new Set(options.EntityMapIDs.map(id => id.toLowerCase()));
            entityMaps = entityMaps.filter(m => requestedIDs.has(m.ID.toLowerCase()));
        }

        // Refuse to start if any target schema is locked for shared-table maintenance
        const targetSchemas = new Set<string>();
        for (const em of entityMaps) {
            const info = this.lookupEntityInfo(em.EntityID, em.Entity);
            if (info?.SchemaName) {
                targetSchemas.add(info.SchemaName.toLowerCase());
            }
        }
        for (const schemaName of targetSchemas) {
            const schemaLock = IntegrationEngine.GetSchemaMaintenanceLock(schemaName);
            if (schemaLock) {
                throw new Error(
                    `SCHEMA_MAINTENANCE_LOCKED: Schema '${schemaName}' is currently locked for maintenance (${schemaLock.Reason}). Try again once schema evolution completes.`
                );
            }
        }

        await this.validateSharedSchemaSafety(companyIntegration, entityMaps, contextUser);

        return {
            companyIntegration,
            entityMaps,
            integration,
            connector,
            // Explicit caller request wins; otherwise honor the integration's periodic-reconcile cadence.
            fullSync: options?.FullSync ?? await this.resolveScheduledFullSync(companyIntegration, contextUser),
            syncDirection: options?.SyncDirection,
        };
    }

    /**
     * Fail-closed guard against cross-connection overwrites in Shared storage mode.
     * Refuses to sync a Shared-mode connection into an entity already mapped by another
     * active connection if the entity's primary keys do not include `__mj_integration_InstanceCode`.
     */
    protected async validateSharedSchemaSafety(
        companyIntegration: MJCompanyIntegrationEntity,
        entityMaps: ICompanyIntegrationEntityMap[],
        contextUser: UserInfo
    ): Promise<void> {
        const storageMode = (companyIntegration.StorageMode ?? 'Shared').trim();
        if (storageMode !== 'Shared' || entityMaps.length === 0) {
            return;
        }
        const derivedSchema = companyIntegration.Integration
            ? DeriveIntegrationSchemaName(companyIntegration.Integration, null, 'Shared')
            : null;
        const hasInstanceCode = (companyIntegration.InstanceCode ?? '').trim().length > 0;

        const legacyEntities: Array<{ EntityID: string; SchemaName: string; BaseTable: string; Name: string }> = [];
        for (const em of entityMaps) {
            const info = this.lookupEntityInfo(em.EntityID, em.Entity);
            if (!info || !Array.isArray(info.PrimaryKeys) || info.PrimaryKeys.length === 0) continue;
            // Only guard mirror tables inside this integration's own derived schema so
            // cross-integration mappings onto shared target entities (e.g. dbo.Contact) are unaffected.
            if (derivedSchema && info.SchemaName && info.SchemaName.toLowerCase() !== derivedSchema) {
                continue;
            }
            const hasInstanceCodeInPK = info.PrimaryKeys.some(
                pk => pk.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
            );
            if (hasInstanceCodeInPK && !hasInstanceCode) {
                throw new Error(
                    `NULL_INSTANCE_CODE_COMPOSITE_PK_CONFLICT: Cannot sync connection '${companyIntegration.ID}' in Shared storage mode ` +
                    `without an InstanceCode because table ${info.SchemaName}.${info.BaseTable} (${info.Name}) includes ` +
                    `${INSTANCE_CODE_COLUMN} in its primary key. Assign an InstanceCode to this connection first.`
                );
            }
            if (!hasInstanceCodeInPK) {
                legacyEntities.push({
                    EntityID: info.ID,
                    SchemaName: info.SchemaName,
                    BaseTable: info.BaseTable,
                    Name: info.Name,
                });
            }
        }
        if (legacyEntities.length === 0) {
            return;
        }

        const entityIdList = Array.from(new Set(legacyEntities.map(e => `'${EscapeSQLString(e.EntityID)}'`))).join(',');
        const rv = new RunView();
        const otherMaps = await rv.RunView<{ CompanyIntegrationID: string; EntityID: string; SyncEnabled?: boolean | null }>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID <> '${EscapeSQLString(companyIntegration.ID)}' AND EntityID IN (${entityIdList}) AND Status='Active'`,
            Fields: ['CompanyIntegrationID', 'EntityID', 'SyncEnabled'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, contextUser);

        if (!otherMaps.Success) {
            const first = legacyEntities[0];
            throw new Error(
                `LEGACY_SHARED_TABLE_CONFLICT: Failed to verify sibling entity maps for legacy single-PK table ` +
                `${first.SchemaName}.${first.BaseTable} (${first.Name}): ${otherMaps.ErrorMessage || 'unknown error'}.`
            );
        }
        const siblingMapRows = otherMaps.Results.filter(
            r => r.CompanyIntegrationID && !UUIDsEqual(r.CompanyIntegrationID, companyIntegration.ID)
        );
        if (siblingMapRows.length === 0) {
            return;
        }

        // A coded connection MUST NOT sync onto a legacy single-PK table that any other connection
        // maps (even a paused one whose rows remain in the table), because matching by natural key
        // alone would overwrite the other connection's rows whenever IDs collide.
        if (hasInstanceCode) {
            const conflict = legacyEntities.find(e => UUIDsEqual(e.EntityID, siblingMapRows[0].EntityID)) ?? legacyEntities[0];
            throw new Error(
                `LEGACY_SHARED_TABLE_CONFLICT: Cannot sync connection '${companyIntegration.ID}' in Shared storage mode ` +
                `because table ${conflict.SchemaName}.${conflict.BaseTable} (${conflict.Name}) is already mapped by another connection ` +
                `and does not include ${INSTANCE_CODE_COLUMN} in its primary key. Run 'mj integrations upgrade-shared' to migrate the table to a composite key in place, or use StorageMode='Per Instance'.`
            );
        }

        // Legacy NULL-code path: ignore paused sibling connections (explicit IsActive = false) and
        // disabled maps (SyncEnabled = false). Treat IsActive = null/undefined as active to match
        // the engine's IsActive gate.
        const enabledSiblingMaps = siblingMapRows.filter(r => r.SyncEnabled !== false);
        if (enabledSiblingMaps.length === 0) {
            return;
        }

        const siblingCIIds = Array.from(new Set(enabledSiblingMaps.map(r => r.CompanyIntegrationID)));
        const siblingIdList = siblingCIIds.map(id => `'${EscapeSQLString(id)}'`).join(',');
        const siblingsRes = await rv.RunView<{ ID: string; InstanceCode: string | null; IsActive?: boolean | null }>({
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `ID IN (${siblingIdList})`,
            Fields: ['ID', 'InstanceCode', 'IsActive'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, contextUser);

        if (!siblingsRes.Success) {
            const first = legacyEntities.find(e => UUIDsEqual(e.EntityID, enabledSiblingMaps[0].EntityID)) ?? legacyEntities[0];
            throw new Error(
                `LEGACY_SHARED_TABLE_CONFLICT: Failed to verify sibling connection states for legacy single-PK table ` +
                `${first.SchemaName}.${first.BaseTable} (${first.Name}): ${siblingsRes.ErrorMessage || 'unknown error'}.`
            );
        }

        const activeSiblingHasCode = new Map<string, boolean>();
        const foundSiblingIDs = new Set<string>();
        for (const ci of siblingsRes.Results) {
            if (!ci.ID) continue;
            const key = ci.ID.toLowerCase();
            foundSiblingIDs.add(key);
            if (ci.IsActive !== false) {
                activeSiblingHasCode.set(key, (ci.InstanceCode ?? '').trim().length > 0);
            }
        }
        // Fail closed if a sibling CompanyIntegration row referenced by an active map could not be resolved.
        for (const id of siblingCIIds) {
            if (!foundSiblingIDs.has(id.toLowerCase())) {
                activeSiblingHasCode.set(id.toLowerCase(), true);
            }
        }

        const activeConflictRows = enabledSiblingMaps.filter(
            r => activeSiblingHasCode.has(r.CompanyIntegrationID.toLowerCase())
        );
        if (activeConflictRows.length === 0) {
            return;
        }

        // Grandfather pre-#7592 legacy setups where every active connection sharing the single-PK
        // table has InstanceCode = NULL (e.g., integrations with globally unique IDs across accounts).
        const anyCodedSibling = activeConflictRows.some(
            r => activeSiblingHasCode.get(r.CompanyIntegrationID.toLowerCase()) === true
        );
        if (!anyCodedSibling) {
            const first = legacyEntities.find(e => UUIDsEqual(e.EntityID, activeConflictRows[0].EntityID)) ?? legacyEntities[0];
            console.warn(
                `[IntegrationEngine] Legacy Shared connection '${companyIntegration.ID}' (InstanceCode = NULL) ` +
                `shares single-PK table ${first.SchemaName}.${first.BaseTable} (${first.Name}) with other legacy NULL-code connection(s). ` +
                `Warning: two accounts with the same natural ID will overwrite each other's rows until upgraded. ` +
                `Run 'mj integrations upgrade-shared' to migrate these tables to a composite key before adding new connections.`
            );
            return;
        }

        const conflictRow = activeConflictRows.find(
            r => activeSiblingHasCode.get(r.CompanyIntegrationID.toLowerCase()) === true
        ) ?? activeConflictRows[0];
        const conflict = legacyEntities.find(e => UUIDsEqual(e.EntityID, conflictRow.EntityID)) ?? legacyEntities[0];
        throw new Error(
            `LEGACY_SHARED_TABLE_CONFLICT: Cannot sync connection '${companyIntegration.ID}' in Shared storage mode ` +
            `because table ${conflict.SchemaName}.${conflict.BaseTable} (${conflict.Name}) is already mapped by another active connection ` +
            `and does not include ${INSTANCE_CODE_COLUMN} in its primary key. Run 'mj integrations upgrade-shared' to migrate the table to a composite key in place, or use StorageMode='Per Instance'.`
        );
    }

    /** Safely resolves an EntityInfo by ID or name across both full and mock metadata providers. */
    private lookupEntityInfo(entityID?: string | null, entityName?: string | null) {
        const provider = this.ProviderToUse;
        if (!provider) return undefined;
        if (entityID && typeof provider.EntityByID === 'function') {
            const byId = provider.EntityByID(entityID);
            if (byId) return byId;
        }
        if (entityName && typeof provider.EntityByName === 'function') {
            const byName = provider.EntityByName(entityName);
            if (byName) return byName;
        }
        if (Array.isArray(provider.Entities)) {
            return provider.Entities.find(e =>
                (entityID && UUIDsEqual(e.ID, entityID)) ||
                (entityName && e.Name?.toLowerCase() === entityName.toLowerCase())
            );
        }
        return undefined;
    }

    /**
     * Stamps `__mj_integration_InstanceCode` onto each mapped record before matching so composite-PK
     * lookups and row saves carry the connection's instance code consistently.
     */
    private stampInstanceCodeOnMappedRecords(
        records: MappedRecord[],
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap
    ): void {
        const instanceCode = companyIntegration.InstanceCode?.trim();
        if (!instanceCode || records.length === 0) return;
        const entityInfo = this.lookupEntityInfo(entityMap.EntityID, entityMap.Entity);
        if (!entityInfo) return;
        const hasInstanceCol = (entityInfo.Fields ?? []).some(
            f => !f.IsVirtual && f.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        if (!hasInstanceCol) return;
        for (const rec of records) {
            rec.MappedFields[INSTANCE_CODE_COLUMN] = instanceCode;
        }
    }

    /**
     * Periodic full-reconcile cadence (plan §C5: "periodic full reconcile for hard deletes"). When the
     * caller did NOT explicitly request FullSync, an integration can opt into automatic periodic full
     * reconciles via CompanyIntegration.Configuration {"fullSyncEvery": N}: every Nth completed run
     * (and the first) does a full fetch + orphan/delete-detection instead of a watermark-incremental
     * pull, so hard-deletes upstream are reclaimed on a schedule without the caller tracking cadence.
     * Zero cost when unset (no DB read); returns false on N<=1 / unset / any error (incremental — no
     * behavior change).
     */
    private async resolveScheduledFullSync(companyIntegration: MJCompanyIntegrationEntity, contextUser: UserInfo): Promise<boolean> {
        try {
            const raw = companyIntegration.Configuration;
            if (!raw) return false;
            const parsed = JSON.parse(raw) as { fullSyncEvery?: number };
            const every = Number(parsed.fullSyncEvery);
            if (!Number.isFinite(every) || every <= 1) return false;
            const rv = new RunView();
            const runs = await rv.RunView<{ ID: string }>({
                EntityName: 'MJ: Company Integration Runs',
                // 'Success' is the only terminal "this run actually completed a reconcile" state the
                // engine ever writes (FinalizeRun / the resume path). The CompanyIntegrationRun Status
                // value list is Pending/In Progress/Success/Failed (no 'Completed'), so filtering on a
                // value the engine never writes made this count ALWAYS 0 → every scheduled run forced
                // to a full sync (0 % every === 0). 'Success' restores the intended 1-in-N cadence.
                ExtraFilter: `CompanyIntegrationID='${companyIntegration.ID}' AND Status='Success'`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true, // full-vs-incremental decision needs the true completed-run count
            }, contextUser);
            if (!runs.Success) return false;
            // Every Nth completed run (and the first, when the count is 0) is a full reconcile.
            return (runs.Results.length % Math.floor(every)) === 0;
        } catch {
            return false;
        }
    }

    /**
     * Creates a new CompanyIntegrationRun record to track this sync.
     */
    private async createRunRecord(
        companyIntegration: MJCompanyIntegrationEntity,
        triggerType: SyncTriggerType,
        contextUser: UserInfo,
        scheduledJobRunID?: string,
        options?: IntegrationSyncOptions
    ): Promise<MJCompanyIntegrationRunEntity> {
        const md = this.ProviderToUse;
        const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
            'MJ: Company Integration Runs',
            contextUser
        );
        run.NewRecord();
        run.CompanyIntegrationID = companyIntegration.ID;
        run.RunByUserID = contextUser.ID;
        run.StartedAt = new Date();
        run.Status = 'In Progress';
        run.TotalRecords = 0;
        // Persist the OPTIONS alongside the trigger type, in the same shape EnqueueSync writes.
        // Without them a run that outlives its process loses what it was asked to do: ResumeOrphanedSyncs
        // rebuilds config from the CompanyIntegration alone, so an adopted `FullSync` run silently
        // resumed as an incremental one — re-fetching nothing and reporting Success, which is the
        // opposite of what a full sync is requested for (repairing drift, re-pulling after a remap).
        run.ConfigData = JSON.stringify({ triggerType, options: options ?? null });

        // Link to scheduled job run if triggered by the scheduler.
        // Use Set() because the ScheduledJobRunID column won't exist on the
        // generated entity type until CodeGen runs after the migration.
        if (scheduledJobRunID) {
            run.Set('ScheduledJobRunID', scheduledJobRunID);
        }

        const saved = await run.Save();
        if (!saved) {
            throw new Error('Failed to create CompanyIntegrationRun record');
        }
        return run;
    }

    /**
     * Processes all entity maps, aggregating results with progress tracking.
     */
    private async executeEntityMaps(
        config: RunConfiguration,
        run: MJCompanyIntegrationRunEntity,
        contextUser: UserInfo,
        onProgress?: OnProgressCallback,
        abortSignal?: AbortSignal,
        logger?: SyncLogger
    ): Promise<SyncResult> {
        // Resolve the per-connection side-effect suppression ONCE for the run and stamp it on the
        // run context, where CreateRecord/UpdateRecord/DeleteRecord (several frames below, no
        // config parameter) read it back. Both run paths — direct and adopted — come through here.
        const runCtxForFlags = this.currentRunContext;
        if (runCtxForFlags) {
            runCtxForFlags.suppressWriteSideEffects = this.readWriteSideEffects(config.companyIntegration) === 'suppressed';
        }
        // This connection's own catalog rows are not resident (MJ-RUN-43): the scope holds what was
        // read when it was last loaded, memoised for the process. Re-read them here, at the async
        // head of the run — both the direct and the adopted path come through — for the same reason
        // the shared catalog is re-read at the head of a run: a discovery since (on this host or
        // another) must be what this run syncs, not whatever this process first read. Read-then-swap
        // (MJ-RUN-46), so anything else reading this connection meanwhile never sees it catalog-less.
        await RefreshCatalogScope(config.companyIntegration.ID, contextUser);

        // Whole-run pipeline delegation seam (spec §4.2 / §19.7):
        // When a connector implements RunPipeline (e.g. MemberJunctionConnector for Peer Sync),
        // delegate the multi-entity data plane to it while IntegrationEngine owns the run row,
        // lease heartbeat, cancellation, and telemetry.
        if (typeof config.connector.RunPipeline === 'function') {
            const fieldMapsByEntityMapID = new Map<string, ICompanyIntegrationFieldMap[]>();
            for (const em of config.entityMaps) {
                const fms = await this.loadFieldMaps(em.ID, contextUser);
                fieldMapsByEntityMapID.set(em.ID, fms);
            }
            return await config.connector.RunPipeline({
                CompanyIntegration: config.companyIntegration,
                Run: run,
                EntityMaps: config.entityMaps,
                FieldMapsByEntityMapID: fieldMapsByEntityMapID,
                SyncDirection: config.syncDirection,
                FullSync: config.fullSync,
                ContextUser: contextUser,
                OnProgress: onProgress,
                AbortSignal: abortSignal,
            });
        }

        const aggregate: SyncResult = {
            Success: true,
            RecordsProcessed: 0,
            RecordsCreated: 0,
            RecordsUpdated: 0,
            RecordsDeleted: 0,
            RecordsErrored: 0,
            RecordsSkipped: 0,
            Errors: [],
            EntityMapResults: [],
        };

        const totalMaps = config.entityMaps.length;
        let globalIndex = 0;
        /** Pressure codes already reported on this run, so each is said once and not per map. */
        const pressureWarned = new Set<string>();

        // Per-map processing. Extracted so it can run sequentially OR concurrently within a
        // dependency layer. Aggregate mutations run when each promise resolves — atomic under
        // single-threaded async, so concurrent maps in a layer are safe.
        const processOne = async (entityMap: ICompanyIntegrationEntityMap): Promise<{ ok: boolean; throttled: boolean }> => {
            if (abortSignal?.aborted) return { ok: true, throttled: false };
            const i = globalIndex++;
            const mapStartTime = Date.now();
            const direction = config.syncDirection ?? entityMap.SyncDirection ?? 'Pull';
            const displayName = entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID;
            logger?.emit('sync.entity-map.start', {
                index: i,
                total: totalMaps,
                externalObjectName: entityMap.ExternalObjectName,
                mjEntity: entityMap.Entity,
                direction,
                priority: entityMap.Priority ?? null,
            });
            // Populate CurrentEntity and active map state immediately before the first page fetches.
            this.recordInternalProgress({
                EntityMapIndex: i,
                TotalEntityMaps: totalMaps,
                RecordsProcessedInCurrentMap: 0,
                TotalRecordsInCurrentMap: 0,
                PercentComplete: totalMaps > 0 ? Math.round((i / totalMaps) * 100) : 0,
                EntityMapID: entityMap.ID,
                EntityName: displayName,
                MapStarted: true,
            }, true);

            let emittedForMap = false;
            const mapOnProgress: OnProgressCallback | undefined = onProgress
                ? (progress) => {
                    emittedForMap = true;
                    onProgress(progress);
                }
                : undefined;

            let warmed: string[] = [];
            try {
                // Warm the field rows this map reads BEFORE it reads them (MJ-RUN-43), pinned until
                // it finishes. The readers underneath — connectors' GetCachedFields — are synchronous
                // and cannot fetch, so the load has to happen here. Per MAP rather than per layer, so
                // what is pinned is bounded by the maps in flight, not by the width of a layer — and
                // the pipelined path below gets the same warm site for free.
                warmed = await this.warmEntityMapCatalog(config, entityMap, depGraph, contextUser);
                const mapResult = await this.processSingleEntityMap(
                    config, entityMap, run, contextUser, i, totalMaps, mapOnProgress, abortSignal, logger
                );
                const completionTick: SyncProgress = {
                    EntityMapIndex: i,
                    TotalEntityMaps: totalMaps,
                    RecordsProcessedInCurrentMap: mapResult.RecordsProcessed,
                    TotalRecordsInCurrentMap: mapResult.RecordsProcessed,
                    PercentComplete: totalMaps > 0 ? Math.min(Math.round(((i + 1) / totalMaps) * 100), 100) : 100,
                    EntityMapID: entityMap.ID,
                    EntityName: displayName,
                    RecordsCreatedInCurrentMap: mapResult.RecordsCreated,
                    RecordsUpdatedInCurrentMap: mapResult.RecordsUpdated,
                    RecordsDeletedInCurrentMap: mapResult.RecordsDeleted,
                    RecordsSkippedInCurrentMap: mapResult.RecordsSkipped,
                    RecordsErroredInCurrentMap: mapResult.RecordsErrored,
                    MapCompleted: true,
                };
                this.recordInternalProgress(completionTick, true);
                if (!emittedForMap && onProgress) {
                    onProgress(completionTick);
                }

                const governorShedding = config.memoryControl?.IsShedding === true;
                this.mergeResult(aggregate, mapResult);
                const memoryPressure = await this.warnOnResourcePressure(logger, pressureWarned, governorShedding);
                aggregate.EntityMapResults!.push(this.buildEntityMapResult(entityMap, mapResult, Date.now() - mapStartTime));
                logger?.emit('sync.entity-map.complete', {
                    externalObjectName: entityMap.ExternalObjectName,
                    mjEntity: entityMap.Entity,
                    direction,
                    success: mapResult.Success,
                    durationMs: Date.now() - mapStartTime,
                    recordsProcessed: mapResult.RecordsProcessed,
                    recordsCreated: mapResult.RecordsCreated,
                    recordsUpdated: mapResult.RecordsUpdated,
                    recordsDeleted: mapResult.RecordsDeleted,
                    recordsSkipped: mapResult.RecordsSkipped,
                    recordsErrored: mapResult.RecordsErrored,
                });
                this.checkSecondLayerEmpty(entityMap, mapResult, depGraph, processedByIoId, ioNameById, ioCategoryById, logger);
                // Host memory pressure enters the SAME AIMD signal a source throttle uses, so it
                // halves the in-flight cap and ramps back only once maps complete cleanly. That is
                // the whole adaptive answer to OOM: no per-connector tuning, no advance knowledge of
                // which connector misbehaves - a connector that returns 10x the requested batch
                // costs 10x the memory, the reading notices, and the cap follows. Floor is 1, so a
                // sync always makes progress rather than deadlocking on a full box.
                // Except while the run's governor is shedding: it has already chosen a lever by
                // cost and escalates itself if the host stays above the line, so halving here too
                // would override a hold (no throughput cost) with a halve (half of it). This check
                // remains the answer when the governor has nothing to act on.
                return { ok: mapResult.Success, throttled: mapResult.Throttled === true || (memoryPressure && !governorShedding) };
            } catch (err) {
                // Ownership loss is NOT a per-map failure to record-and-continue: continuing to the
                // next map would keep writing after another process claimed the run — the exact
                // split-brain the fence prevents. Propagate so the whole sync aborts immediately.
                if (err instanceof RunOwnershipLostError) throw err;
                const objName = entityMap.ExternalObjectName ?? entityMap.ID;
                const errMsg = err instanceof Error ? err.message : String(err);
                const failedTick: SyncProgress = {
                    EntityMapIndex: i,
                    TotalEntityMaps: totalMaps,
                    RecordsProcessedInCurrentMap: 0,
                    TotalRecordsInCurrentMap: 0,
                    PercentComplete: totalMaps > 0 ? Math.min(Math.round(((i + 1) / totalMaps) * 100), 100) : 100,
                    EntityMapID: entityMap.ID,
                    EntityName: displayName,
                    RecordsErroredInCurrentMap: 1,
                    MapCompleted: true,
                };
                this.recordInternalProgress(failedTick, true);
                if (!emittedForMap && onProgress) {
                    onProgress(failedTick);
                }
                console.error(`[IntegrationEngine] Entity map '${objName}' failed: ${errMsg}`);
                logger?.emit('sync.entity-map.complete', {
                    externalObjectName: objName,
                    mjEntity: entityMap.Entity,
                    direction,
                    success: false,
                    durationMs: Date.now() - mapStartTime,
                    error: errMsg,
                });
                aggregate.RecordsErrored++;
                aggregate.Errors.push({
                    ExternalID: objName,
                    ChangeType: 'Skip',
                    ErrorMessage: errMsg,
                    ErrorCode: 'CONNECTOR_ERROR',
                    Severity: 'Critical',
                    ExternalRecord: { ExternalID: objName, ObjectType: objName, Fields: {} },
                });
                aggregate.EntityMapResults!.push({
                    EntityMapID: entityMap.ID,
                    ExternalObjectName: objName,
                    EntityName: entityMap.Entity ?? '',
                    Success: false,
                    RecordsProcessed: 0,
                    RecordsCreated: 0,
                    RecordsUpdated: 0,
                    RecordsDeleted: 0,
                    RecordsErrored: 1,
                    RecordsSkipped: 0,
                    Duration: Date.now() - mapStartTime,
                });
                return { ok: false, throttled: ClassifyError(err).Code === 'RATE_LIMIT_EXCEEDED' };
            } finally {
                UnpinCatalogObjects(warmed);
            }
        };

        // Group maps into dependency layers (parents before children) via the IntegrationObject FK
        // graph, then process layers in order. Layers run sequentially — a child never syncs before
        // its parent. Within a layer the maps are mutually independent and run up to `concurrency`
        // at a time. Default concurrency is 1 (sequential — unchanged behavior); opt in to
        // parallelism via CompanyIntegration.Configuration {"syncConcurrency": N}.
        const layers = this.buildEntityMapDependencyLayers(config, logger);
        const concurrency = this.getSyncConcurrency(config);
        // §7 smart-but-careful peak parallelization: an AIMD controller governs the in-flight cap
        // PER LAYER — start at the configured syncConcurrency, ramp UP toward the connector's
        // MaxConcurrencyHint on clean maps, cut on map failure. With no hint and default
        // syncConcurrency=1, min=max=1 → strictly sequential (unchanged behavior). The per-request
        // RateLimiter is the backstop that keeps the source within its real rate as parallelism rises.
        // Configuration override (IntegrationSetSyncConfig) wins over the connector's MaxConcurrencyHint constant.
        const maxConcurrency = Math.max(concurrency, this.getConfigOverrides(config).maxConcurrency ?? config.connector.MaxConcurrencyHint ?? concurrency);
        const concController = new AdaptiveConcurrencyController({ start: concurrency, min: 1, max: maxConcurrency });

        // The governor, scoped to THIS run. Created here because this is the only frame that can
        // see the concurrency controller; handed down on the config because the decision has to be
        // taken where a batch lands, several frames below.
        config.memoryControl = new RunMemoryControl(
            {
                HoldAdmissions: () => concController.Hold(),
                ReleaseAdmissions: () => concController.Release(),
                ReduceConcurrency: () => concController.OnThrottleOrError(),
                CurrentInFlight: () => concController.Cap,
                Report: plan =>
                    logger?.warning(
                        'sync',
                        plan.Exhausted ? 'HOST_MEMORY_EXHAUSTED' : 'HOST_MEMORY_PRESSURE',
                        plan.Exhausted
                            ? `This workspace ran short of memory and there was nothing left to slow down — ${plan.Reason}. It needs a larger size for this amount of data.`
                            : `This workspace is short of memory, so the sync is ${plan.Levers.map(l => LEVER_COPY[l.Code] ?? 'easing off').join(' and ')} to keep going — ${plan.Reason}.`,
                        { reason: plan.Reason, levers: plan.Levers.map(l => l.Code), exhausted: plan.Exhausted }
                    )
            },
            // Configuration `batchSize` (#4823) wins over the engine-wide default.
            this.getConfigOverrides(config).batchSize ?? this.MaxBatchSize
        );

        // Second-layer silent-empty detection state (see checkSecondLayerEmpty): a per-IO running
        // record count + the FK dependency graph, so an association/dependent object that fetches
        // ZERO records while it HAS parents is surfaced as a structured SyncWarning. Layers run
        // parents-first, so a child's parents' counts are already recorded by the time it completes.
        const depGraph = this.computeSelectedDependencyGraph(config);
        const processedByIoId = new Map<string, number>();
        const ioNameById = new Map<string, string>();
        const ioCategoryById = new Map<string, string>();   // for Category='Association' objects the FK graph can't see
        if (depGraph) {
            for (const io of this.GetIntegrationObjectsByIntegrationID(config.companyIntegration.IntegrationID) ?? []) {
                ioNameById.set(io.ID.toUpperCase(), io.Name);
                if (io.Category) ioCategoryById.set(io.ID.toUpperCase(), io.Category);
            }
        }

        // §4 OPT-IN: cross-layer pipelining overlaps independent DAG branches (a child starts when ITS
        // parents finish, not when the whole parent layer does). Default OFF → the strict layer-barrier
        // loop below (unchanged). Falls back to the barrier if the per-map dependency graph can't build.
        const mapDeps = this.getCrossLayerPipelineEnabled(config) ? this.buildMapDependencies(config) : null;
        if (mapDeps) {
            logger?.emit('sync.config.loaded', { crossLayerPipeline: true, totalMaps });
            await this.runPipelinedDAG(config.entityMaps, mapDeps, concController, processOne, abortSignal);
            if (abortSignal?.aborted) {
                aggregate.Success = false;
                aggregate.ErrorMessage = 'Sync cancelled by user';
            }
            return aggregate;
        }

        for (const layer of layers) {
            if (abortSignal?.aborted) {
                console.log(`[IntegrationEngine] Sync cancelled (${globalIndex}/${totalMaps} maps processed)`);
                aggregate.Success = false;
                aggregate.ErrorMessage = 'Sync cancelled by user';
                break;
            }
            await RunAdaptive(layer, async (m) => {
                if (abortSignal?.aborted) return { ok: true, throttled: false };
                const { ok, throttled } = await processOne(m);
                // §5 Gap 2: a real source throttle (RATE_LIMIT_EXCEEDED on fetch) now also cuts the
                // per-layer in-flight cap, not just the per-request token bucket. A plain data failure
                // (FK/validation/transform) carries throttled=false, so concurrency only drops on an
                // actual rate-limit signal — never on ordinary record errors.
                return { ok, throttled };
            }, concController);
        }

        return aggregate;
    }

    /**
     * Groups the run's entity maps into dependency layers (parents before children) using the
     * IntegrationObject FK graph (RelatedIntegrationObjectID). Layer 0 = roots (no FK dependency on
     * another selected object); layer N depends only on layers &lt; N. Maps within a layer are
     * mutually independent and safe to run concurrently. Falls back to a single layer (all maps,
     * original order) if the graph can't be resolved — preserving current behavior. Stable: the
     * original config order is preserved within each layer.
     */
    private buildEntityMapDependencyLayers(config: RunConfiguration, logger?: SyncLogger): ICompanyIntegrationEntityMap[][] {
        const maps = config.entityMaps;
        if (maps.length <= 1) return [maps];
        try {
            const graph = this.computeSelectedDependencyGraph(config);
            if (!graph) return [maps];
            const { mapToIoId, parentsByIoId } = graph;
            const selectedIoIds = new Set(parentsByIoId.keys());

            // Kahn layering: an IO is ready when all its (selected) parents are already placed.
            const ioLayer = new Map<string, number>();
            const remaining = new Set(selectedIoIds);
            let layerNum = 0;
            while (remaining.size > 0) {
                const ready = [...remaining].filter(id => [...parentsByIoId.get(id)!].every(p => !remaining.has(p)));
                if (ready.length === 0) {
                    // cycle (or unresolved) — place the rest in the current layer so they still run,
                    // but SURFACE it: parent-before-child ordering is no longer guaranteed for them,
                    // so a second-layer object here may fetch before its parents are populated.
                    for (const id of remaining) ioLayer.set(id, layerNum);
                    logger?.warning('dependency-graph', 'DEPENDENCY_LAYERING_DEGRADED',
                        `Dependency cycle or unresolved parent among ${remaining.size} integration object(s) — parent-before-child ordering is NOT guaranteed for them; a second-layer object may fetch before its parents are populated (possible silent-empty).`,
                        { unresolvedObjectCount: remaining.size });
                    break;
                }
                for (const id of ready) { ioLayer.set(id, layerNum); remaining.delete(id); }
                layerNum++;
            }

            const byLayer = new Map<number, ICompanyIntegrationEntityMap[]>();
            for (const m of maps) {
                const ioId = mapToIoId.get(m.ID);
                const l = ioId !== undefined ? (ioLayer.get(ioId) ?? 0) : 0;   // maps with no IO → treated as roots
                if (!byLayer.has(l)) byLayer.set(l, []);
                byLayer.get(l)!.push(m);
            }
            return [...byLayer.keys()].sort((a, b) => a - b).map(k => byLayer.get(k)!);
        } catch (err) {
            // Building the dependency graph itself failed — we still run (single flat layer, original
            // order) but parent-before-child ordering is NOT guaranteed, so SURFACE it rather than
            // silently degrade (this path previously emitted nothing).
            logger?.warning('dependency-graph', 'DEPENDENCY_LAYERING_DEGRADED',
                `Failed to build the integration dependency graph (${err instanceof Error ? err.message : String(err)}) — running all objects in a single flat layer; parent-before-child ordering is NOT guaranteed, so a second-layer object may fetch before its parents are populated.`,
                { fallback: 'single-layer' });
            return [maps];   // any failure → single layer, original order
        }
    }

    /**
     * Builds the selected-object FK dependency graph for a run: each selected IntegrationObject →
     * the set of its SELECTED parent IntegrationObject IDs (via IntegrationObjectField.RelatedIntegrationObjectID).
     * Shared by {@link buildEntityMapDependencyLayers} (parent-before-child ordering) and the
     * second-layer silent-empty tripwire ({@link checkSecondLayerEmpty}). Returns null when the
     * graph can't be resolved (no IOs, or none of the maps resolve to an IO) — callers then fall
     * back to flat/original ordering.
     */
    private computeSelectedDependencyGraph(config: RunConfiguration):
        { mapToIoId: Map<string, string>; parentsByIoId: Map<string, Set<string>> } | null {
        const ios = this.GetIntegrationObjectsByIntegrationID(config.companyIntegration.IntegrationID);
        if (!ios || ios.length === 0) return null;
        const ioByName = new Map<string, string>();   // lower(IO.Name) → IO.ID (upper)
        const ioById = new Map<string, MJIntegrationObjectEntity>();   // IO.ID (upper) → IO
        for (const io of ios) { ioByName.set(io.Name.toLowerCase(), io.ID.toUpperCase()); ioById.set(io.ID.toUpperCase(), io); }

        const mapToIoId = new Map<string, string>();   // entityMap.ID → IO.ID
        const selectedIoIds = new Set<string>();
        for (const m of config.entityMaps) {
            const ioId = m.ExternalObjectName ? ioByName.get(m.ExternalObjectName.toLowerCase()) : undefined;
            if (ioId) { mapToIoId.set(m.ID, ioId); selectedIoIds.add(ioId); }
        }
        if (selectedIoIds.size === 0) return null;

        const parentsByIoId = new Map<string, Set<string>>();
        for (const ioId of selectedIoIds) {
            const set = new Set<string>();
            // (1) hard FK pointer on a field (RelatedIntegrationObjectID). Asked for as the object's
            // related ids rather than read off its field rows: on a per-connection catalog those
            // rows are not resident, and this graph is built before any of them are warmed — it is
            // what decides the order they are warmed in. The related ids come from the edge set.
            for (const related of this.GetRelatedIntegrationObjectIDs(ioId)) {
                const parent = related.toUpperCase();
                if (parent && parent !== ioId && selectedIoIds.has(parent)) set.add(parent);
            }
            // (2) SOFT-FK form (parent-iterated children): the parent is named in the IO's
            // Configuration (parentObjectName / ReferencedType), NOT via RelatedIntegrationObjectID —
            // which is null for soft-FK connectors. Without this, nulling the FK pointer collapses the
            // dependency graph → children run in layer 0 alongside their door → ZERO_PARENTS on the
            // first sync (door not yet populated). Resolve the parent name → its IO id so doors are
            // ordered before their children in a SINGLE pass.
            const cfgRaw = ioById.get(ioId)?.Configuration;
            if (cfgRaw) {
                try {
                    const cfg = JSON.parse(cfgRaw) as { parentObjectName?: string; ReferencedType?: string; parentObjectNames?: Record<string, string> };
                    const softParentNames = [cfg.parentObjectName, cfg.ReferencedType];
                    // MULTI-LEVEL template-var children declare a per-var parent MAP
                    // (Configuration.parentObjectNames = {"<var>":"<SiblingObject>"}) instead of the
                    // single parentObjectName. Include those parents too, or a `/a/{x}/b/{y}/c` child
                    // orders after only ONE of its parents — the sync DAG must gate it behind ALL of
                    // them (parents-populated-before-child, the DAG ordering). Matches what the wizard's
                    // DependsOn exposes, so UI hint and sync ordering agree. Additive edges only
                    // (cycle-guarded downstream), so this can only make ordering MORE correct.
                    if (cfg.parentObjectNames && typeof cfg.parentObjectNames === 'object' && !Array.isArray(cfg.parentObjectNames)) {
                        softParentNames.push(...Object.values(cfg.parentObjectNames).filter((v): v is string => typeof v === 'string'));
                    }
                    for (const name of softParentNames) {
                        const parent = name ? ioByName.get(name.toLowerCase()) : undefined;
                        if (parent && parent !== ioId && selectedIoIds.has(parent)) set.add(parent);
                    }
                } catch { /* non-JSON Configuration → no soft-FK parent to add */ }
            }
            parentsByIoId.set(ioId, set);
        }
        return { mapToIoId, parentsByIoId };
    }

    /**
     * Warm the field rows one entity map is about to read, pinned until the caller releases them
     * (MJ-RUN-43). That is the map's own object and its parents in the dependency graph: a child's
     * nested fetch reads its parent's key fields, and the parent's own map may have finished long
     * enough ago for its rows to have been evicted.
     *
     * Only this connection's OWN objects are warmed — a shared object's fields are resident. A map
     * whose object is not in the connection's catalog warms nothing; the map's own handling of a
     * missing object applies further in. Returns the ids it pinned.
     */
    private async warmEntityMapCatalog(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        depGraph: { parentsByIoId: Map<string, Set<string>> } | null,
        contextUser: UserInfo,
    ): Promise<string[]> {
        const companyIntegrationID = config.companyIntegration?.ID;
        const objectName = entityMap.ExternalObjectName;
        if (!companyIntegrationID || !objectName) return [];
        const own = this.Base.GetCompanyIntegrationObject(companyIntegrationID, objectName);
        if (!own) return [];
        const ids = [own.ID];
        const seen = new Set([NormalizeUUID(own.ID)]);
        for (const parentID of depGraph?.parentsByIoId.get(own.ID.toUpperCase()) ?? []) {
            const parent = this.Base.GetCompanyIntegrationObjectByID(parentID);
            if (parent && !seen.has(NormalizeUUID(parent.ID))) {
                seen.add(NormalizeUUID(parent.ID));
                ids.push(parent.ID);
            }
        }
        const pinned: string[] = [];
        try {
            for (const id of ids) {
                await WarmCatalogObject(id, contextUser);
                pinned.push(id);
            }
        } catch (err) {
            UnpinCatalogObjects(pinned);
            throw err;
        }
        return pinned;
    }

    /**
     * Surfaces the second-layer silent-empty case as a structured warning. An object that HAS FK
     * parents (an association/dependent — a "second-layer" object) but fetched ZERO records is the
     * classic silent fail: a successful run that quietly produced nothing because its parents
     * weren't synced/mapped or the DAG ordered it too early. Rather than let that look identical to
     * "genuinely no data", we emit a SyncWarning (with the parent record counts) so it is visible
     * over GraphQL. Must be called AFTER the map completes; relies on parents (earlier layers)
     * having already recorded their counts in `processedByIoId`.
     */
    private checkSecondLayerEmpty(
        entityMap: ICompanyIntegrationEntityMap,
        mapResult: SyncResult,
        depGraph: { mapToIoId: Map<string, string>; parentsByIoId: Map<string, Set<string>> } | null,
        processedByIoId: Map<string, number>,
        ioNameById: Map<string, string>,
        ioCategoryById: Map<string, string>,
        logger?: SyncLogger
    ): void {
        if (!depGraph) return;
        const ioId = depGraph.mapToIoId.get(entityMap.ID);
        if (!ioId) return;
        processedByIoId.set(ioId, (processedByIoId.get(ioId) ?? 0) + mapResult.RecordsProcessed);

        const parents = depGraph.parentsByIoId.get(ioId);
        const category = ioCategoryById.get(ioId);
        // An object is "second-layer" if the FK graph KNOWS it has parents OR it is an association
        // by Category. The Category branch is essential: HubSpot (and similar) associations carry no
        // FK edges (Relationships:[]), so the graph alone is blind to them — Category catches them.
        const isSecondLayer = (parents !== undefined && parents.size > 0) || category === 'Association';
        if (!isSecondLayer) return;                        // not a second-layer object
        if (mapResult.RecordsProcessed > 0) return;        // it filled in — nothing to flag

        const parentRecordCounts: Record<string, number> = {};
        if (parents) for (const p of parents) parentRecordCounts[ioNameById.get(p) ?? p] = processedByIoId.get(p) ?? 0;
        const knownParents = Object.keys(parentRecordCounts);
        const parentsHadRows = Object.values(parentRecordCounts).some(n => n > 0);

        const why = knownParents.length === 0
            ? `No FK edges are declared for it (RelatedIntegrationObjectID is unset on its FK fields), so the sync DAG cannot order it after its parents — set those FK edges (or run C8 enrichment) so it orders correctly; until then it may fetch before its parents are populated (possible SILENT FAIL).`
            : parentsHadRows
                ? `Its parents DID sync rows — likely a missing FK edge, missing/disabled entity-map, or wrong DAG order (possible SILENT FAIL).`
                : `Its parent layer produced 0 rows — either there is genuinely nothing to associate, or the parents were not synced/mapped.`;

        logger?.warning(
            entityMap.ExternalObjectName ?? entityMap.ID,
            'SECOND_LAYER_EMPTY',
            `'${entityMap.ExternalObjectName}' is a second-layer object (${knownParents.length ? `depends on ${knownParents.join(', ')}` : `category '${category}'`}) but fetched 0 records this run. ${why}`,
            { parentRecordCounts, parentsHadRows, category },
        );
    }

    /** Opt-in sync concurrency from CompanyIntegration.Configuration; default 1 (sequential), clamped [1,16]. */
    private getSyncConcurrency(config: RunConfiguration): number {
        try {
            const raw = config.companyIntegration.Configuration;
            if (raw) {
                const parsed = JSON.parse(raw) as { syncConcurrency?: number };
                const n = Number(parsed.syncConcurrency);
                if (Number.isFinite(n) && n >= 1) return Math.min(Math.floor(n), 16);
            }
        } catch { /* fall through */ }
        return 1;
    }

    /**
     * §4 OPT-IN cross-layer pipelining (CompanyIntegration.Configuration {"crossLayerPipeline": true}).
     * Default OFF → strict layer-barrier execution (unchanged). When ON, a child map starts as soon as
     * ITS OWN parents finish, instead of waiting for the entire parent LAYER — overlapping independent
     * branches of the DAG. Correctness is preserved because a child still gates on parent COMPLETION
     * (the parent's row writes are committed and its record-count recorded before the child begins).
     * Off by default because the throughput win is only measurable against a live run.
     */
    private getCrossLayerPipelineEnabled(config: RunConfiguration): boolean {
        try {
            const raw = config.companyIntegration.Configuration;
            if (raw) return (JSON.parse(raw) as { crossLayerPipeline?: boolean }).crossLayerPipeline === true;
        } catch { /* fall through */ }
        return false;
    }

    /**
     * Per-map parent dependencies (entityMap.ID → set of parent entityMap.IDs) from the FK graph.
     * Used by the §4 pipelined scheduler. Returns null when the graph can't be resolved (caller then
     * falls back to layer-barrier execution).
     */
    private buildMapDependencies(config: RunConfiguration): Map<string, Set<string>> | null {
        const graph = this.computeSelectedDependencyGraph(config);
        if (!graph) return null;
        const { mapToIoId, parentsByIoId } = graph;
        // Invert mapToIoId: IO.ID → the maps targeting it (an IO can back more than one map).
        const mapsByIoId = new Map<string, string[]>();
        for (const [mapId, ioId] of mapToIoId) {
            if (!mapsByIoId.has(ioId)) mapsByIoId.set(ioId, []);
            mapsByIoId.get(ioId)!.push(mapId);
        }
        const deps = new Map<string, Set<string>>();
        for (const m of config.entityMaps) {
            const ioId = mapToIoId.get(m.ID);
            const parentMapIds = new Set<string>();
            if (ioId) {
                for (const parentIoId of parentsByIoId.get(ioId) ?? []) {
                    for (const pm of mapsByIoId.get(parentIoId) ?? []) {
                        if (!UUIDsEqual(pm, m.ID)) parentMapIds.add(pm);
                    }
                }
            }
            deps.set(m.ID, parentMapIds);
        }
        return deps;
    }

    /**
     * §4 dependency-aware scheduler: runs every map concurrently, but each map first awaits its
     * parents' completion, THEN gates on the live AIMD cap before doing work. Deadlock-free even at
     * cap=1: a map awaiting parents does NOT hold a concurrency slot (the slot is acquired only AFTER
     * the parent-await resolves), so parents always get to run. The cap gate counts only ACTIVE work.
     */
    private async runPipelinedDAG(
        maps: ICompanyIntegrationEntityMap[],
        mapDeps: Map<string, Set<string>>,
        controller: AdaptiveConcurrencyController,
        process: (m: ICompanyIntegrationEntityMap) => Promise<{ ok: boolean; throttled: boolean }>,
        abortSignal?: AbortSignal,
    ): Promise<void> {
        const resolvers = new Map<string, () => void>();
        const donePromises = new Map<string, Promise<void>>();
        for (const m of maps) donePromises.set(m.ID, new Promise<void>(r => resolvers.set(m.ID, r)));
        const inFlight = { count: 0 };

        const scheduleOne = async (m: ICompanyIntegrationEntityMap): Promise<void> => {
            try {
                const deps = mapDeps.get(m.ID);
                if (deps && deps.size > 0) {
                    await Promise.all([...deps].map(d => donePromises.get(d)).filter((p): p is Promise<void> => !!p));
                }
                if (abortSignal?.aborted) return;
                // Gate on the LIVE cap (yield on a macrotask so in-flight I/O isn't starved — mirrors
                // adaptiveWorker). Only ACTIVE work counts toward the cap; waiting-on-parents does not.
                while (inFlight.count >= controller.Cap) {
                    await new Promise<void>(r => setTimeout(r, 0));
                    if (abortSignal?.aborted) return;
                }
                inFlight.count++;
                try {
                    const outcome = await process(m);
                    if (outcome.throttled || !outcome.ok) controller.OnThrottleOrError();
                    else controller.OnSuccess();
                } finally {
                    inFlight.count--;
                }
            } finally {
                resolvers.get(m.ID)!();   // unblock children whether we ran, aborted, or threw
            }
        };

        await Promise.all(maps.map(m => scheduleOne(m)));
    }

    /** Runs `fn` over items with at most `cap` concurrent executions. cap&lt;=1 → strictly sequential. */
    private async runBounded<T>(items: T[], cap: number, fn: (item: T) => Promise<void>): Promise<void> {
        if (cap <= 1) {
            for (const it of items) await fn(it);
            return;
        }
        let next = 0;
        const workers = Array.from({ length: Math.min(cap, items.length) }, async () => {
            while (true) {
                const i = next++;
                if (i >= items.length) return;
                await fn(items[i]);
            }
        });
        await Promise.all(workers);
    }

    /** Per-integration request-spacing chain for the rate limiter (keyed by IntegrationID → last scheduled time). */
    private readonly _rateLimiters = new Map<string, RateLimiter>();

    /**
     * Per-connection gate on SIMULTANEOUS vendor fetches — adaptive, throttle-detected.
     *
     * Vendors govern by concurrent requests per ACCOUNT (NetSuite's base tier is 5), and the
     * punishment for exceeding the grant is served INSIDE the fetch: the request is rejected
     * and the retry's backoff burns tens of seconds while every resource metric reads idle.
     * Measured live: a tight cluster of ~31.5s fetch durations on an account whose grant was 5
     * while the engine had ~16 requests in flight (lanes x prefetch).
     *
     * The gate caps in-flight fetches per connection so the overflow queues CLIENT-side for
     * milliseconds instead of SERVER-side for seconds. Sync concurrency (how many entity maps
     * run at once) is deliberately NOT reduced — only simultaneous wire calls are.
     *
     * The cap is adaptive (AIMD): it starts at `Configuration.fetchConcurrency ??
     * connector.MaxConcurrencyHint ?? 5`, HALVES whenever a throttle is detected, and creeps
     * back up by 1 per clean fetch. Throttles reach it from both directions: fetch-level
     * RATE_LIMIT errors the engine sees itself, and throttles the connector absorbs inside
     * its own retry loop and reports via `ctx.RateLimitReport` — both land in
     * `reportRateOutcome`, which feeds this controller. The gate therefore FINDS the
     * account's real grant with zero configuration, and scales up automatically on accounts
     * with a larger one.
     */
    private _fetchGates?: Map<string, { ceiling: number; controller: AdaptiveConcurrencyController; inFlight: number; waiters: (() => void)[] }>;

    private getFetchGate(config: RunConfiguration): { ceiling: number; controller: AdaptiveConcurrencyController; inFlight: number; waiters: (() => void)[] } | undefined {
        // OPT-IN: the gate only exists when someone declared a ceiling — a per-connection
        // `fetchConcurrency` override or the connector's own MaxConcurrencyHint. A connector that
        // declares neither has never exhibited concurrency-governed throttling, and imposing a
        // default cap on it would newly constrain fan-outs (lanes × prefetch) that run fine
        // ungated today. No declaration → no gate → behavior identical to before this feature.
        const declared = this.getConfigOverrides(config).fetchConcurrency
            ?? config.connector.MaxConcurrencyHint;
        if (declared == null) return undefined;
        this._fetchGates ??= new Map();
        const key = config.companyIntegration.ID as string;
        const ceiling = Math.max(1, declared);
        let gate = this._fetchGates.get(key);
        if (!gate || gate.ceiling !== ceiling) {
            gate = { ceiling, controller: new AdaptiveConcurrencyController({ start: ceiling, min: 1, max: ceiling }), inFlight: 0, waiters: [] };
            this._fetchGates.set(key, gate);
        }
        return gate;
    }

    /**
     * Runs `fn` holding one slot of the connection's fetch gate. A whole retry episode holds a
     * single slot — retries of a throttled call must not add pressure to the account that just
     * throttled us. FIFO: waiters resolve in arrival order as slots free or the cap grows.
     */
    private async withFetchGate<T>(config: RunConfiguration, fn: () => Promise<T>): Promise<T> {
        const gate = this.getFetchGate(config);
        if (!gate) return fn();   // no declared ceiling → ungated, exactly as before
        while (gate.inFlight >= gate.controller.Cap) {
            await new Promise<void>((resolve) => gate.waiters.push(resolve));
        }
        gate.inFlight++;
        try {
            return await fn();
        } finally {
            gate.inFlight--;
            // Wake as many waiters as the CURRENT cap allows — it may have grown (or shrunk)
            // while they slept; each woken waiter re-checks the cap before taking a slot.
            while (gate.waiters.length > 0 && gate.inFlight < gate.controller.Cap) {
                const next = gate.waiters.shift();
                if (next) next();
                else break;
            }
        }
    }

    /**
     * One governed vendor fetch: rate-limit token, adaptive fetch gate, per-attempt timeout,
     * transient-only retry with Retry-After pacing, and ONE multiplicative decrease per throttle
     * EPISODE (not per rejected attempt — a 429 that survives three retries is three rejections
     * but one congestion event, the same distinction TCP draws when it halves the window once per
     * loss event). Extracted so the loop-top fetch and the pipelined prefetch (which starts the
     * next page while the current one is processed) share EXACTLY the same pacing and error
     * semantics — a prefetched page must be indistinguishable from a loop-top fetch to the vendor.
     *
     * Retry predicate: our OWN timeout is terminal for this page (WithTimeout is a Promise.race
     * with no cancellation, so the abandoned attempt keeps running — retrying stacks a second full
     * page of vendor requests on a source already too slow to finish one); a transport error is
     * not (a reset socket IS worth retrying). A throttle honors the source's Retry-After via
     * DelayForError, and every retry re-passes the rate limiter via BeforeRetry so it cannot
     * bypass a freeze the throttle just applied.
     */
    private async governedFetch(
        config: RunConfiguration,
        ctx: FetchContext,
        objectName: string,
        fetchTimeoutMs: number,
        batchIndex: number,
        logger?: SyncLogger,
    ): Promise<FetchBatchResult> {
        let throttleReported = false;
        try {
            await this.rateLimit(config);
            return await this.withFetchGate(config, () => WithRetry(
                () => WithTimeout(
                    config.connector.FetchChanges(this.copyFetchContext(ctx)),
                    fetchTimeoutMs,
                    `FetchChanges(${objectName})`,
                ),
                undefined,
                // A timeout is NOT retryable here, deliberately: WithTimeout abandons the attempt
                // without CANCELLING it, so a retry stacks a second full page of vendor requests on
                // a source already too slow to finish the first. A transport error IS retryable — a
                // reset socket is worth another go.
                //
                // The fleet carried a patch (MJ-MEM-2) that inverted this, because the same rule
                // abandoned sixteen NetSuite objects for a whole run. That inversion must not be
                // ported here — it contradicts this decision and the two tests that pin it. What
                // satisfies both is in ProcessPullSync's fetch-error handler: a KEYSET scan whose page
                // times out is SUSPENDED and resumes from its persisted key next run, where the page
                // is retried without stacking on the abandoned attempt.
                (err) => !(err instanceof OperationTimeoutError) && IsRetryableError(ClassifyError(err).Code),
                (attempt, err, delayMs) => {
                    // Report a throttle NOW, not after the retries are spent. ReportThrottle
                    // freezes the shared bucket for this CompanyIntegration, so every other
                    // object fetching concurrently backs off too. Once per episode; later
                    // attempts still get their own Retry-After honoured via DelayForError.
                    if (!throttleReported && ClassifyError(err).Code === 'RATE_LIMIT_EXCEEDED') {
                        throttleReported = true;
                        this.reportRateOutcome(config, err);
                    }
                    logger?.emit('sync.fetch.retry', {
                        externalObjectName: objectName,
                        batchIndex,
                        attempt,
                        delayMs,
                        error: err instanceof Error ? err.message : String(err),
                    });
                },
                {
                    DelayForError: (err) =>
                        ClassifyError(err).Code === 'RATE_LIMIT_EXCEEDED'
                            ? config.connector.ExtractRetryAfterMs(err)
                            : undefined,
                    BeforeRetry: () => this.rateLimit(config),
                },
            ));
        } catch (err) {
            // Retries spent (or none applicable). If the terminal error is itself the throttle
            // and the retry hook never saw one, apply the episode's one decrease here.
            if (!throttleReported && ClassifyError(err).Code === 'RATE_LIMIT_EXCEEDED') {
                this.reportRateOutcome(config, err);
            }
            throw err;
        }
    }

    /**
     * The connector's own copy of the context, list included. The engine reuses its context for every retry
     * and spreads it into the prefetch of the next page, so a connector that edits what it is handed (sorts
     * the list, or fills an unset one with `ctx.RequestedSourceFields ??= [...]`) would otherwise change
     * what those later calls ask for. Copied, not frozen, because freezing would make that connector throw.
     */
    private copyFetchContext(ctx: FetchContext): FetchContext {
        return { ...ctx, RequestedSourceFields: ctx.RequestedSourceFields?.slice() };
    }

    /** Minimum ms between outbound requests for this integration (Integration.BatchRequestWaitTime; 0 = disabled). */
    private getRequestSpacingMs(config: RunConfiguration): number {
        try {
            const integ = this.Base.GetIntegrationByID(config.companyIntegration.IntegrationID);
            const ms = integ?.BatchRequestWaitTime ?? -1;
            return ms > 0 ? ms : 0;
        } catch {
            return 0;
        }
    }

    /**
     * Rate-limits outbound connector requests per integration, honoring
     * Integration.BatchRequestWaitTime. No-op when the limit is unset/-1 (the default → zero
     * behavior change). Requests are chained per integration so concurrent callers (opt-in
     * parallel sync) are spaced apart too — the safety net that keeps parallelism within the
     * vendor's rate limit.
     */
    private async rateLimit(config: RunConfiguration): Promise<void> {
        await this.getRateLimiter(config).Acquire(config.companyIntegration.ID as string);
    }

    /**
     * Adaptive token-bucket limiter for this company integration (plan.md §7 peak-aware rate
     * limiting), lazily created and configured from the connector's RateLimitPolicy — or, when the
     * connector declares none, from Integration.BatchRequestWaitTime (spacing → tokens/sec). Keyed by
     * CompanyIntegrationID (NOT IntegrationID): source limits are per-credential, so two companies on
     * the same vendor have independent budgets and must not share one bucket. {@link reportRateOutcome}
     * feeds 429s/successes back so the rate auto-tunes (AIMD).
     */
    /**
     * Per-connection numeric tuning overrides from CompanyIntegration.Configuration — the typed
     * fields the IntegrationSetSyncConfig GraphQL mutation writes. These let an operator override
     * the connector's code-constant rate limit / concurrency / discovery budget per connection,
     * via the API, instead of editing code. Only positive finite values are honored.
     */
    private getConfigOverrides(config: RunConfiguration): {
        maxConcurrency?: number; rateLimitTokensPerSec?: number; rateLimitBurst?: number; discoveryTimeBudgetMs?: number;
        fetchTimeoutMs?: number; fetchConcurrency?: number;
        batchSize?: number; maxBatchesPerMap?: number; watermarkLookbackSeconds?: number;
    } {
        try {
            const raw = config.companyIntegration.Configuration;
            if (!raw) return {};
            const p = JSON.parse(raw) as Record<string, unknown>;
            return {
                maxConcurrency: PositiveInt(p.maxConcurrency),
                rateLimitTokensPerSec: typeof p.rateLimitTokensPerSec === 'number' && p.rateLimitTokensPerSec > 0 ? p.rateLimitTokensPerSec : undefined,
                rateLimitBurst: PositiveInt(p.rateLimitBurst),
                discoveryTimeBudgetMs: PositiveInt(p.discoveryTimeBudgetMs),
                fetchTimeoutMs: PositiveInt(p.fetchTimeoutMs),
                // Ceiling on SIMULTANEOUS vendor fetches for this connection (see getFetchGate).
                fetchConcurrency: PositiveInt(p.fetchConcurrency),
                // Page size asked of the connector for this connection (#4823). Starts the run's
                // governor here instead of at the engine-wide MaxBatchSize.
                batchSize: PositiveInt(p.batchSize),
                // Safety cap on pages per object per run (#4823). Reaching it FAILS the run.
                maxBatchesPerMap: PositiveInt(p.maxBatchesPerMap),
                // Overlap for monotonic timestamp watermarks (#3085). 0 is a real value (no overlap).
                watermarkLookbackSeconds: p.watermarkLookbackSeconds === 0 ? 0 : PositiveInt(p.watermarkLookbackSeconds),
            };
        } catch { return {}; }
    }

    /**
     * #3085 — the watermark the FETCH filter uses, moved back by the lookback window for a connector
     * whose watermark is a monotonic max timestamp. Such a connector narrows the next incremental to
     * exactly the last max seen, so a row that commits late with a LOWER timestamp than that max is
     * never fetched. Re-reading a short overlap is cheap (the upsert is idempotent and content-hash
     * skips unchanged rows).
     *
     * Source order: Configuration `watermarkLookbackSeconds` → connector `WatermarkLookbackSeconds`.
     * Non-monotonic connectors and non-timestamp watermarks are returned unchanged.
     */
    private applyWatermarkLookback(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        watermarkType: string,
        watermark: string | null
    ): string | null {
        if (!watermark || !config.connector.MonotonicWatermark) return watermark;
        const lookbackSeconds = this.getConfigOverrides(config).watermarkLookbackSeconds
            ?? config.connector.WatermarkLookbackSeconds;
        if (!lookbackSeconds || lookbackSeconds <= 0) return watermark;
        if (watermarkType !== 'Timestamp') {
            console.debug(
                `[IntegrationEngine] ${entityMap.ExternalObjectName}: watermark lookback skipped — ` +
                `watermark type '${watermarkType}' is not a timestamp.`
            );
            return watermark;
        }
        return SubtractWatermarkSeconds(watermark, lookbackSeconds);
    }

    private getRateLimiter(config: RunConfiguration): RateLimiter {
        const key = config.companyIntegration.ID as string;
        let rl = this._rateLimiters.get(key);
        if (!rl) {
            const policy = config.connector.RateLimitPolicy;
            const overrides = this.getConfigOverrides(config);
            const spacingMs = this.getRequestSpacingMs(config);
            // Configuration override wins over the connector's code constant (the "not just constants" goal).
            const tokensPerSec = overrides.rateLimitTokensPerSec ?? policy?.TokensPerSec ?? (spacingMs > 0 ? 1000 / spacingMs : 10);
            rl = new RateLimiter({
                TokensPerSec: tokensPerSec,
                // Floor Burst at 1 so a slow-spacing integration (fractional tokens/sec) still gets
                // one immediate token instead of stalling ~1s on the very first request.
                Burst: Math.max(1, overrides.rateLimitBurst ?? policy?.Burst ?? Math.ceil(tokensPerSec)),
                ThrottleBackoffFactor: policy?.ThrottleBackoffFactor,
                // Thread the connector's recovery tuning through; RateLimiter applies its own sane
                // defaults (ramp = rate/10, floor = rate/20) when these are omitted.
                SuccessRampPerCall: policy?.SuccessRampPerCall,
                MinTokensPerSec: policy?.MinTokensPerSec,
            });
            this._rateLimiters.set(key, rl);
        }
        return rl;
    }

    /**
     * Feed a fetch/write outcome back to the company integration's adaptive limiter. No
     * `throttledErr` = a clean response → ramp the rate up; a rate-limit error → back off (honoring
     * the connector's parsed Retry-After). Other errors are ignored (don't ramp, don't back off).
     */
    private reportRateOutcome(config: RunConfiguration, throttledErr?: unknown): void {
        const key = config.companyIntegration.ID as string;
        // The adaptive fetch gate learns from the SAME signal: a clean outcome creeps the
        // in-flight cap up by 1; a throttle halves it. This is what makes the gate find the
        // account's real concurrency grant with zero configuration — including throttles the
        // connector absorbed inside its own retry and surfaced via ctx.RateLimitReport.
        const gate = this._fetchGates?.get(key);
        if (gate) {
            if (throttledErr === undefined) gate.controller.OnSuccess();
            else gate.controller.OnThrottleOrError();
        }
        const rl = this._rateLimiters.get(key);
        if (!rl) return;
        if (throttledErr === undefined) { rl.ReportSuccess(key); return; }
        rl.ReportThrottle(key, config.connector.ExtractRetryAfterMs(throttledErr));
    }

    /**
     * Feed a push/CRUD result to the limiter so the WRITE path tunes the rate too (the fetch path
     * already does): a 2xx ramps the rate up, a 429 backs it off (honoring Retry-After). Otherwise
     * leave the rate untouched.
     */
    private reportRateForCrud(config: RunConfiguration, result: { Success: boolean; StatusCode?: number; ErrorMessage?: string }): void {
        if (result.Success) { this.reportRateOutcome(config); return; }
        if (result.StatusCode === 429) this.reportRateOutcome(config, new Error(result.ErrorMessage ?? '429 rate limit'));
    }

    /**
     * Processes a single entity map based on SyncDirection:
     * - Pull: fetch from external → map → match → apply to MJ
     * - Push: detect MJ changes → map → push to external
     * - Bidirectional: pull first, then push
     */
    private async processSingleEntityMap(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        run: MJCompanyIntegrationRunEntity,
        contextUser: UserInfo,
        entityMapIndex: number,
        totalEntityMaps: number,
        onProgress?: OnProgressCallback,
        abortSignal?: AbortSignal,
        logger?: SyncLogger
    ): Promise<SyncResult> {
        const direction = config.syncDirection ?? entityMap.SyncDirection ?? 'Pull';
        const pull = () => this.recordObjectOutcome(config, entityMap, 'Pull', () =>
            this.processPullSync(config, entityMap, run, contextUser, entityMapIndex, totalEntityMaps, onProgress, abortSignal, logger));
        const push = () => this.recordObjectOutcome(config, entityMap, 'Push', () =>
            this.processPushSync(config, entityMap, run, contextUser, entityMapIndex, totalEntityMaps, onProgress, abortSignal, logger));

        if (direction === 'Pull') return pull();
        if (direction === 'Push') return push();

        // Bidirectional: pull first, then push
        const pullResult = await pull();
        const pushResult = await push();
        this.mergeResult(pullResult, pushResult);
        return pullResult;
    }

    /** Records the cause of a run failure and puts the run summary on the run row before it is saved. */
    private recordRunFailure(config: RunConfiguration, run: MJCompanyIntegrationRunEntity, err: unknown): void {
        if (!config.recorder) return;
        config.recorder.RecordRunFailure(ClassifyError(err).Code, HTTPStatusFromError(err));
        run.AnalyticsJSON = JSON.stringify(config.recorder.BuildSummary());
    }

    /** Makes the recorder of a run, sets its connector version and trigger, and connects it to the HTTP calls of a REST connector. */
    private startRunRecorder(config: RunConfiguration, triggerType: SyncTriggerType): void {
        config.recorder = new ConnectorRunRecorder();
        config.recorder.SetRunContext({
            ConnectorVersion: ResolveConnectorVersion(config.integration?.ImportPath ?? null, ResolvePackageVersion('@memberjunction/core')),
            Trigger: triggerType,
        });
        if (config.connector instanceof BaseRESTIntegrationConnector) {
            config.connector.AttachRunRecorder(config.recorder);
        }
    }

    /**
     * Runs the sync of one object in one direction and reports its result to the run recorder.
     * An object whose sync throws is reported as one errored, incomplete object, and the error is thrown again.
     */
    private async recordObjectOutcome(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        direction: 'Pull' | 'Push',
        syncObject: () => Promise<SyncResult>
    ): Promise<SyncResult> {
        const startedAt = Date.now();
        const identity = this.objectOutcomeIdentity(config, entityMap, direction);
        let result: SyncResult;
        try {
            result = await syncObject();
            config.recorder?.RecordObjectOutcome({
                ...identity,
                DurationMs: Date.now() - startedAt,
                RecordsCreated: result.RecordsCreated,
                RecordsUpdated: result.RecordsUpdated,
                RecordsDeleted: result.RecordsDeleted,
                RecordsSkipped: result.RecordsSkipped,
                RecordsErrored: result.RecordsErrored,
                Incomplete: (result.IncompleteObjects?.length ?? 0) > 0,
                ErrorCodes: result.Errors.map(e => e.ErrorCode),
                FailureHTTPStatus: HTTPStatusFromError(result.Errors[0]?.ErrorMessage),
            });
        } catch (err) {
            config.recorder?.RecordObjectOutcome({
                ...identity,
                DurationMs: Date.now() - startedAt,
                RecordsCreated: 0, RecordsUpdated: 0, RecordsDeleted: 0, RecordsSkipped: 0, RecordsErrored: 1,
                Incomplete: true,
                ErrorCodes: [ClassifyError(err).Code],
                FailureHTTPStatus: HTTPStatusFromError(err),
            });
            // Discards the fields seen before the failure; a partial pull gives no drift.
            if (direction === 'Pull') this.completeObjectDrift(config, { ObjectName: identity.ObjectName, ObjectID: null });
            throw err;
        }
        if (direction === 'Pull') this.completeObjectDrift(config, identity);
        return result;
    }

    /**
     * Compares the fields seen for a declared object with its declared fields and records the drift.
     * An error is logged and not thrown, so recording never changes the sync result.
     */
    private completeObjectDrift(
        config: RunConfiguration,
        identity: Pick<ConnectorObjectOutcome, 'ObjectName' | 'ObjectID'>
    ): void {
        if (!config.recorder) return;
        try {
            const scopedObject = identity.ObjectID
                ? this.GetIntegrationObject(config.companyIntegration.IntegrationID, identity.ObjectName)
                : undefined;
            config.recorder.CompleteObjectDrift(
                identity.ObjectName,
                identity.ObjectID,
                scopedObject ? this.GetDeclaredFieldsForDrift(scopedObject.ID) : []
            );
        } catch (err) {
            LogError(`[IntegrationEngine] Drift recording failed for '${identity.ObjectName}': ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Notes the source fields of a fetched page for the run recorder. An error is logged and not thrown. */
    private observeSourceFields(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        records: ReadonlyArray<{ Fields: Record<string, unknown> }>
    ): void {
        if (!config.recorder) return;
        try {
            config.recorder.ObserveSourceFields(this.recorderObjectName(entityMap), records);
        } catch (err) {
            LogError(`[IntegrationEngine] Field observation failed for '${this.recorderObjectName(entityMap)}': ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** The name of an object in the run recorder. */
    private recorderObjectName(entityMap: ICompanyIntegrationEntityMap): string {
        return entityMap.ExternalObjectName ?? entityMap.ID;
    }

    /** The fields that name an object and how it was synced, for the run recorder. */
    private objectOutcomeIdentity(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        direction: 'Pull' | 'Push'
    ): Pick<ConnectorObjectOutcome, 'ObjectName' | 'ObjectID' | 'Mode' | 'Direction'> {
        const objectName = this.recorderObjectName(entityMap);
        return {
            ObjectName: objectName,
            ObjectID: this.GetSharedIntegrationObjectID(config.companyIntegration.IntegrationID, objectName),
            Mode: config.fullSync ? 'Full' : 'Incremental',
            Direction: direction,
        };
    }




    /** Loads the map fresh and writes its Configuration through Save(), like every other engine write. */
    private async saveEntityMapConfiguration(
        entityMap: ICompanyIntegrationEntityMap,
        configurationJSON: string | null,
        contextUser: UserInfo
    ): Promise<void> {
        const md = new Metadata();  // global-provider-ok: entity-map bookkeeping — single-provider context
        const row = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps', contextUser);
        if (!(await row.Load(entityMap.ID))) return;
        row.Configuration = configurationJSON;
        await this.runWriteExclusive(() => row.Save());
        // Keep the in-memory map coherent with what was just persisted, so a later decision in this
        // same run reads the value that is actually stored.
        entityMap.Configuration = configurationJSON;
    }

    /**
     * Reports a keyset scan suspended by a page timeout: a warning that says where the next run
     * resumes, a Warning-severity entry in the run's queryable error log, and the object on the
     * run's incomplete list (MJ-RUN-4). Warning severity keeps Status='Success' — nothing failed,
     * and the position is held exactly — but the run must not read as a clean, complete one.
     */
    private reportKeysetSuspension(
        entityMap: ICompanyIntegrationEntityMap,
        batchIndex: number,
        recordsApplied: number,
        resumeAfterKey: string | undefined,
        errMsg: string,
        result: SyncResult,
        logger?: SyncLogger,
    ): void {
        const objectName = entityMap.ExternalObjectName ?? entityMap.ID;
        const resumesFrom = resumeAfterKey
            ? `resumes from ordering key '${resumeAfterKey}'`
            : 'restarts from the beginning, or from the position an earlier suspended scan saved if one ' +
              'is on record (a full sync does not clear it; the rows before it were applied by that scan)';
        const message =
            `Fetch for '${objectName}' timed out at batch ${batchIndex} and is suspended for the rest of this ` +
            `run: the page is not re-requested while the abandoned request may still be running. ` +
            `${recordsApplied} record(s) were applied before it. The scan ${resumesFrom} next run, where ` +
            `this page is retried. Error: ${errMsg}`;
        logger?.warning(objectName, 'FETCH_SUSPENDED_TIMEOUT', message, {
            batchIndex,
            recordsAppliedBeforeTimeout: recordsApplied,
            resumeAfterKey: resumeAfterKey ?? null,
            error: errMsg,
        });
        result.Errors.push({
            ExternalID: '',
            ChangeType: 'Skip',
            ErrorMessage: message,
            ErrorCode: 'CONNECTOR_ERROR',
            Severity: 'Warning',
        });
        this.markIncomplete(result, objectName);
    }

    /**
     * Puts an object on the result's incomplete list once (MJ-RUN-4). One object can be held
     * incomplete for more than one reason in the same run — a suspended page and overlapping pages,
     * say — and the run summary names objects, not reasons.
     */
    private markIncomplete(result: SyncResult, objectName: string): void {
        const list = (result.IncompleteObjects ??= []);
        if (!list.includes(objectName)) list.push(objectName);
    }

    /**
     * The result for a pull map that has no active field maps, returned BEFORE anything is fetched.
     *
     * Such a map cannot write a single column, so everything fetched for it is wasted: a soft-key
     * table refuses every record (`KEYLESS_RECORD_REFUSED`, because the key is the first field the
     * engine finds unmapped) and any other table gets rows with nothing in them. Observed on a
     * per-connection NetForum catalog: 292 maps were created with no field maps, and the first sync
     * that reached them fetched and refused 307,843 records until the refusals ran the API out of heap.
     *
     * The skip is reported where the run keeps its history, not only on the event stream: one
     * Critical `CONFIGURATION_ERROR` (the run's ErrorLog is written from `Errors`) and the object on
     * the incomplete list. No record is counted, because none was read.
     */
    private skipMapWithoutFieldMaps(entityMap: ICompanyIntegrationEntityMap, logger?: SyncLogger): SyncResult {
        const objectName = entityMap.ExternalObjectName ?? entityMap.ID;
        const message =
            `'${objectName}' has no active field maps, so nothing fetched for it could be written. It was ` +
            `skipped without fetching. Apply this object again for the connection to create its field maps.`;
        logger?.Emit('sync.entity-map.skipped', {
            externalObjectName: entityMap.ExternalObjectName,
            skippedReason: 'ENTITY_MAP_HAS_NO_FIELD_MAPS',
            message,
        });
        logger?.Warning(objectName, 'ENTITY_MAP_HAS_NO_FIELD_MAPS', message, { entityMapID: entityMap.ID });
        console.error(`[IntegrationEngine] ENTITY_MAP_HAS_NO_FIELD_MAPS: ${message}`);
        const result = this.emptyResult();
        result.Errors.push({
            ExternalID: '',
            ChangeType: 'Skip',
            ErrorMessage: message,
            ErrorCode: 'CONFIGURATION_ERROR',
            Severity: 'Critical',
        });
        this.markIncomplete(result, objectName);
        return result;
    }

    /**
     * The result for a pull of a map whose active field maps all push. A pull has nothing it may write, so
     * nothing is fetched. Unlike a map with no field maps this is a usable setup (a push map caught by a
     * pull-only run, a bidirectional map used one way), so it is a warning and not a run error, as the push
     * side does for a map with nothing to push.
     */
    private skipPullOfPushOnlyMap(entityMap: ICompanyIntegrationEntityMap, logger?: SyncLogger): SyncResult {
        const objectName = entityMap.ExternalObjectName ?? entityMap.ID;
        const message =
            `Every active field map of '${objectName}' is push-only (DestToSource), so a pull could not write ` +
            `anything. The pull was skipped without fetching. Set a field map to SourceToDest or Both to pull it.`;
        logger?.Emit('sync.entity-map.skipped', {
            externalObjectName: entityMap.ExternalObjectName,
            skippedReason: 'ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS',
            message,
        });
        logger?.Warning(objectName, 'ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS', message, { entityMapID: entityMap.ID });
        console.warn(`[IntegrationEngine] ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS: ${message}`);
        return this.emptyResult();
    }

    /**
     * Pull sync: fetch from external → map → match → validate → apply to MJ.
     */
    private async processPullSync(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        run: MJCompanyIntegrationRunEntity,
        contextUser: UserInfo,
        entityMapIndex: number,
        totalEntityMaps: number,
        onProgress?: OnProgressCallback,
        abortSignal?: AbortSignal,
        logger?: SyncLogger
    ): Promise<SyncResult> {
        this.softDeleteUnsupportedWarned.delete(entityMap.ID); // SOFT_DELETE_UNSUPPORTED warns once per map per run
        const entityMapID = entityMap.ID;
        // An object this ACCOUNT cannot serve costs a request, an error event and a retry ladder
        // every run, forever, and says nothing new after the first time. While the marker is fresh
        // we spend nothing on it; once it ages out the next attempt IS the recheck, so an object
        // the account later enables heals itself with no operator action.
        const fieldMaps = await this.loadFieldMaps(entityMapID, contextUser);
        if (fieldMaps.length === 0) return this.skipMapWithoutFieldMaps(entityMap, logger);
        if (!HasPullEligibleFieldMaps(fieldMaps)) return this.skipPullOfPushOnlyMap(entityMap, logger);
        // Field-level exclusions declared by the connector (SourceFieldInfo.SyncDirective
        // -> IntegrationObjectField.Configuration). Resolved once per map, applied to every
        // batch below. Empty set on any lookup miss - exclusion can only ever narrow.
        const excludedSourceNames = this.ResolveExcludedSourceNames(
            config.companyIntegration.IntegrationID, entityMap.ExternalObjectName);
        if (excludedSourceNames.size > 0) {
            logger?.emit('sync.entity-map.exclusions', {
                externalObjectName: entityMap.ExternalObjectName,
                excludedFields: Array.from(excludedSourceNames).sort(),
            });
        }
        const watermark = await this.runWriteForMap(entityMapID, () => this.watermarkService.Load(entityMapID, contextUser, 'Pull'));
        logger?.emit('sync.entity-map.start', {
            phase: 'pull-detail',
            externalObjectName: entityMap.ExternalObjectName,
            fieldMapsCount: fieldMaps.length,
            fieldMaps: fieldMaps.map(fm => ({
                SourceField: fm.SourceFieldName,
                DestField: fm.DestinationFieldName,
                Direction: fm.Direction,
                IsKey: fm.IsKeyField,
            })),
            initialWatermark: watermark?.WatermarkValue ?? null,
            watermarkType: watermark?.WatermarkType ?? null,
            fullSync: config.fullSync,
        });
        this.warnOnUnbindableFieldMaps(entityMap, fieldMaps, logger);
        // Record filter and reference resolution are read once per map; a malformed declaration
        // throws here and fails this map only, before anything is fetched or written.
        const recordFilter = this.resolveRecordFilter(entityMap);
        const references = this.resolveReferenceFields(entityMap);
        const requestedSourceFields = CollectRequestedSourceFields({
            FieldMaps: fieldMaps,
            RecordFilter: recordFilter,
            SourceDeleteField: this.sourceDeleteFlag(entityMap)?.Field,
            ExcludedSourceNames: excludedSourceNames,
        });

        // A6: Validate watermark before using it — skip entirely when FullSync requested
        let initialWatermark = config.fullSync ? null : (watermark?.WatermarkValue ?? null);
        // The value the ROW held before this run touched it — the retract target if a mid-run
        // durability floor (§8a below) has to be undone after a page-skip gap. Distinct from
        // initialWatermark, which a fullSync nulls even though the row still holds a real value.
        const preRunWatermarkValue = watermark?.WatermarkValue ?? null;
        const preRunWatermarkType: WatermarkType | undefined = watermark?.WatermarkType;
        if (initialWatermark && watermark) {
            const watermarkType = (watermark.WatermarkType ?? 'Timestamp') as WatermarkType;
            if (!this.watermarkService.ValidateWatermark(initialWatermark, watermarkType)) {
                console.warn(
                    `[IntegrationEngine] Invalid watermark '${initialWatermark}' for EntityMap ${entityMap.ID}, resetting to full fetch`
                );
                initialWatermark = null;
            }
        }

        // §8a keyset checkpoint-resume: a connector that declares a StableOrderingKey for this object
        // scans by a monotonic seek key (`WHERE <key> > AfterKey ORDER BY <key>`) instead of a timestamp
        // watermark. For those, an INTERRUPTED scan persists its last ordering key on the Pull watermark
        // record (WatermarkType='Cursor'); a clean scan clears it. Resuming from that key is provably
        // safe — the connector re-fetches only `key > AfterKey`, so no record is skipped and any boundary
        // overlap is absorbed by the idempotent upsert (and content-hash keeps unchanged rows write-free).
        // Entirely dormant for non-keyset connectors (StableOrderingKey === null), so the existing
        // timestamp path is untouched.
        //
        // KNOWN LIMITATION (intentional, documented): declaring a StableOrderingKey forces
        // `initialWatermark = null` below — i.e. this engine treats "has a stable ordering key" and "uses
        // a timestamp watermark" as MUTUALLY EXCLUSIVE. They are actually orthogonal (watermark = the
        // *what-to-fetch* incremental filter; keyset = the *where-am-I* resume position), and the clean
        // future shape is two independent connector signals the engine combines. Until then: a connector
        // whose object DOES have a usable server-side date/timestamp incremental MUST NOT declare a
        // StableOrderingKey for that object — doing so would null the watermark and silently turn every
        // incremental sync into a full scan. (Concretely: HubSpot CRM objects use a date-watermark search
        // and deliberately return null here; their >10k-window scale problem is solved connector-locally
        // via keyset *within* the date filter, not by this engine path.) StableOrderingKey is the right
        // tool only for objects with NO usable date watermark (pure repeated full scans).
        const isKeysetConnector = config.connector.StableOrderingKey(entityMap.ExternalObjectName) != null;

        // §7 partition (Merkle) hash-diff reconcile: an OPT-IN mode for watermark-less objects. Instead of
        // re-applying every fetched record, accumulate them, bucket by stable identity, fold each bucket's
        // content hashes into one rollup, and compare against last sync's rollups — then deep-apply ONLY the
        // partitions whose rollup moved (changed/added). Unchanged partitions are proven-identical and
        // skipped entirely (no match lookup, no upsert). The rollup snapshot lives on the Pull watermark
        // record (WatermarkType='ChangeToken'); since the object is watermark-less, that field is free, so
        // null the timestamp watermark here (same orthogonality caveat as keyset). Default-off: a connector
        // with a real watermark is untouched.
        const partitionReconcile = !isKeysetConnector && this.isPartitionReconcileEnabled(entityMap);
        const partitionCount = this.partitionReconcileCount(entityMap);
        if (partitionReconcile) {
            initialWatermark = null; // the watermark record holds the rollup snapshot, not a timestamp
        }

        let resumeAfterKey: string | undefined;
        if (isKeysetConnector) {
            initialWatermark = null; // keyset connectors filter by the seek key, never a timestamp
            if (!config.fullSync && watermark?.WatermarkType === 'Cursor' && watermark.WatermarkValue) {
                resumeAfterKey = watermark.WatermarkValue;
                logger?.emit('sync.resume.keyset', {
                    externalObjectName: entityMap.ExternalObjectName,
                    resumeAfterKey,
                });
                console.log(
                    `[IntegrationEngine] ${entityMap.ExternalObjectName}: resuming interrupted keyset scan ` +
                    `from ordering key '${resumeAfterKey}' instead of re-scanning from the start.`
                );
            }
        }

        // The connector must return the object's whole source set — no incremental scoping such as a
        // hot/cold parent filter — when this run re-baselines the object: a full sync or a
        // partition-reconcile map (the orphan sweep below deletes whatever was not fetched), or a run
        // with no usable saved watermark (first sync, or one just reset as invalid), which must import
        // every record once. A keyset connector's watermark is always null here, so for it only a full
        // sync counts.
        const requiresCompleteSourceSet = config.fullSync || partitionReconcile || (!isKeysetConnector && initialWatermark == null);

        const result: SyncResult = {
            Success: true,
            RecordsProcessed: 0,
            RecordsCreated: 0,
            RecordsUpdated: 0,
            RecordsDeleted: 0,
            RecordsErrored: 0,
            RecordsSkipped: 0,
            Errors: [],
        };

        let hasMore = true;
        const mapSyncStartedAtMs = Date.now();
        let futureWatermarkWarned = false;
        let sawBatchWatermark = false;
        const clampTimestampWatermark = (value: string, type: WatermarkType, origin: 'source' | 'stored'): string => {
            if (type !== 'Timestamp') return value;
            const nowMs = Date.now();
            const clamped = ClampFutureWatermark(value, mapSyncStartedAtMs, DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS, nowMs);
            if (clamped.Clamped && !futureWatermarkWarned) {
                futureWatermarkWarned = true;
                const leadSeconds = Math.round(clamped.LeadMs / 1000);
                const objectLabel = entityMap.ExternalObjectName ?? entityMap.ID;
                const message = origin === 'stored'
                    ? `${objectLabel}: stored watermark '${value}' is ${leadSeconds}s ahead of current time; clamped to '${clamped.Value}' to prevent further skips. Records modified while the watermark was in the future were skipped; run a full sync to recover them.`
                    : `${objectLabel}: source watermark '${value}' is ${leadSeconds}s ahead of current time; clamped to '${clamped.Value}' to avoid skipping records.`;
                logger?.Warning(
                    objectLabel,
                    'WATERMARK_FUTURE_CLAMPED',
                    message,
                    {
                        origin,
                        rawWatermark: value,
                        clampedWatermark: clamped.Value,
                        leadSeconds,
                        ceilingIso: new Date(mapSyncStartedAtMs).toISOString(),
                    },
                );
            }
            return clamped.Value;
        };
        let currentWatermark = initialWatermark;
        let currentWatermarkType: WatermarkType =
            initialWatermark && watermark?.WatermarkType ? (watermark.WatermarkType as WatermarkType) : 'Timestamp';
        // #3085: the FETCH filter may start a little before the saved watermark so a row that
        // committed late with a lower timestamp is still picked up. Only the filter moves; the
        // value compared and persisted below is still `initialWatermark` / `currentWatermark`.
        const fetchWatermark = this.applyWatermarkLookback(config, entityMap, watermark?.WatermarkType ?? 'Timestamp', initialWatermark);
        // §10 — the watermark ALWAYS advances to the max value seen on a clean fetch; it is NEVER held back
        // by a per-record failure. A failed record is classified: a PROVABLY-TRANSIENT save error is retried
        // inline within the batch (ApplyRecords); a PERMANENT (or retry-exhausted) failure is dead-lettered —
        // counted errored, logged to result.Errors (queryable over GraphQL), and the sync moves on. Holding
        // the watermark at the last-clean batch was the old safe-floor; it poison-pilled the stream when an
        // EARLY record failed permanently (the whole window re-fetched + re-failed every run, watermark frozen
        // at the start). Recovery for dead-lettered records is an operator-triggered full sync (which ignores
        // the watermark). The run still reports Status='Failed' whenever ANY record errored.
        let recordsInMap = 0;
        let currentPage: number | undefined;
        let currentOffset: number | undefined;
        let currentCursor: string | undefined;
        let currentAfterKey: string | undefined = resumeAfterKey;   // §7 keyset/seek resume position (last-seen StableOrderingKey)
        let batchCount = 0;
        let previousBatchFingerprint: string | undefined;
        let fetchCompletedCleanly = true; // flipped to false if fetch aborted or errored mid-way
        let hadFetchGap = false;          // ≥1 page was skipped after a persistent fetch error (offset/page paging)
        // A HOLE behind the max watermark seen, from a cause other than a skipped page.
        //
        // The early-stop branch below persists the max watermark on the reasoning that whole
        // batches completed, so nothing unwritten lies past it. That reasoning fails when records
        // were never HANDED to us at all: a shortfall against the source's own total, or pages that
        // overlapped and therefore skipped. Those missing records can carry timestamps BELOW the max
        // we saw, so advancing past them skips them permanently — the same reason that branch already
        // refuses to run when `hadFetchGap`, which its own comment calls 'a HOLE behind this
        // watermark'. Clearing `fetchCompletedCleanly` alone is NOT enough: it only moves us out of
        // the clean branch and into this one.
        let windowHasHole = false;
        let watermarkFloorSaved: string | null = null; // §8a durability floor last persisted mid-run (null = none)
        let fetchGapCount = 0;            // CONSECUTIVE skipped pages (reset on any clean fetch)
        // MJ-RUN-35: the total the SOURCE stated for this object, when it states one.
        let sourceTotalRecords: number | undefined;
        // MJ-RUN-36: identities a LATER batch repeated from an EARLIER one. Only meaningful for
        // position-based paging, where it is evidence the page boundaries moved under us.
        let crossBatchRepeatCount = 0;
        const crossBatchRepeatSamples: string[] = [];
        const MAX_FETCH_GAPS = 25;        // give up + hold the watermark if this many pages fail in a row (API down)
        let consecutiveEmptyBatches = 0;  // P3-D: detect a connector that pages empty-but-HasMore forever
        let oversizeBatchWarned = false;  // pagination rule: warn ONCE per object that the connector ignored BatchSize
        // Whether this connector respects the page size it is given. Assumed true until a batch
        // proves otherwise, because that verdict decides whether asking for smaller pages is the
        // cheapest lever available under memory pressure or a wasted round trip that frees nothing.
        let honoursBatchSize = true;
        /**
         * The page size THIS run asks for, which the governor may shrink between batches.
         *
         * Read fresh per fetch, and captured into a local for the duration of that fetch: the
         * error-skip path advances the offset by what was REQUESTED, so reading it again after the
         * governor moved it would skip or re-read a page.
         */
        const askedBatchSize = (): number => config.memoryControl?.BatchSize ?? this.MaxBatchSize;
        const MAX_BATCHES_PER_MAP = this.getConfigOverrides(config).maxBatchesPerMap ?? DEFAULT_MAX_BATCHES_PER_MAP;
        const EMPTY_BATCH_WARN_THRESHOLD = 5; // warn once after this many empty-but-HasMore batches in a row
        const fetchedExternalIDs = new Set<string>(); // Track all IDs seen during this pull for orphan detection
        let orphanTrackingOverflowed = false; // set if the ID set exceeds ORPHAN_DETECTION_MAX_IDS → skip the sweep, don't OOM
        const accumulatedMapped: MappedRecord[] = []; // partition-reconcile mode: collect mapped records, apply post-loop
        // Custom-key stats: in-memory aggregation of every UNMAPPED source key seen this
        // run, independent of whether the row is written or content-hash-skipped. Bounded memory:
        // one entry per distinct key + a capped value sample. See CustomKeyStat.
        const customKeyAgg = new Map<string, CustomKeyAccumulator>();
        let customKeyTotalRecords = 0;

        // Per-page fetch timeout, resolved ONCE per entity map. A connector that fans out one request
        // per parent does N requests inside a single FetchChanges call, so its page time scales with
        // BatchSize and with however much concurrency the adaptive controller currently allows — the
        // fixed 30s default punished exactly those connectors. Deployment config wins over the
        // connector's own declared default, which wins over the framework default. BOTH overrides go
        // through PositiveInt: `??` alone would only reject null/undefined, so a connector returning
        // 0 / -1 / NaN (all legal for its `number | null` type) would be applied verbatim and time
        // every page out at ~1ms.
        const fetchTimeoutMs =
            PositiveInt(this.getConfigOverrides(config).fetchTimeoutMs)
            ?? PositiveInt(config.connector.FetchChangesTimeoutMs)
            ?? DEFAULT_OPERATION_TIMEOUTS.FetchChangesMs;

        // Pipelined prefetch state: at most ONE page in flight ahead of processing, keyed by the
        // cursor it was built from so a drifted position (gap-skip/reset) discards it instead of
        // consuming the wrong page. If the loop exits with a prefetch still in flight, the promise
        // settles in the background and its result is discarded (its .catch keeps that silent).
        let prefetchedNext: { key: string; promise: Promise<FetchBatchResult> } | null = null;

        while (hasMore) {
            if (abortSignal?.aborted) {
                console.log(`[IntegrationEngine] Sync cancelled for ${entityMap.ExternalObjectName} after ${recordsInMap} records — saving watermark`);
                fetchCompletedCleanly = false;
                break;
            }
            batchCount++;
            if (batchCount > MAX_BATCHES_PER_MAP) {
                // #4823: this used to log and stop, and the run reported success — a snapshot
                // connector then restarted from the top every run and never finished the object.
                // It is now a Critical error, so the run ends Failed; the watermark covers only finished batches.
                const capMessage = BuildBatchCapMessage(entityMap.ExternalObjectName, MAX_BATCHES_PER_MAP, askedBatchSize());
                console.error(`[IntegrationEngine] ${capMessage}`);
                result.Errors.push({
                    ExternalID: entityMap.ExternalObjectName,
                    ChangeType: 'Skip',
                    ErrorMessage: capMessage,
                    ErrorCode: 'BATCH_CAP_REACHED',
                    Severity: 'Critical',
                });
                this.markIncomplete(result, entityMap.ExternalObjectName ?? entityMap.ID);
                fetchCompletedCleanly = false;
                break;
            }
            // Captured ONCE per iteration. The governor may shrink the run's page size while this
            // fetch is in flight, and the error-skip path below advances the offset by what was
            // asked for — re-reading it there would skip or re-read a page.
            const requestedThisBatch = askedBatchSize();
            const ctx: FetchContext = {
                CompanyIntegration: config.companyIntegration,
                ObjectName: entityMap.ExternalObjectName,
                // The fetch filter is the RUN's start boundary, never the running max.
                //
                // `currentWatermark` advances every page for connectors that emit a per-page running
                // max (netsuite@1.4.1+ does, for resume-friendliness); feeding it back into the next
                // page's query ratchets the incremental predicate forward MID-SCAN, so every row whose
                // modstamp trails the max seen so far is silently excluded even though the walk never
                // visited it. Observed live (ACR dev, 2026-09-07): a Vendor Bill full scan collapsed
                // to 707 of 23,558 rows — an id-ascending-AND-modstamp-ascending subsequence — with
                // the run still reporting success. `currentWatermark` remains persistence bookkeeping.
                WatermarkValue: fetchWatermark,
                BatchSize: requestedThisBatch,
                ContextUser: contextUser,
                CurrentPage: currentPage,
                CurrentOffset: currentOffset,
                CurrentCursor: currentCursor,
                AfterKeyValue: currentAfterKey ?? null,   // §7 keyset/seek resume (connector opt-in)
                // §7: expose the per-credential adaptive AIMD bucket + concurrency cap so a connector's
                // INNER request loop (second-layer / parent-iterated objects) is governed by the SAME
                // adaptive rate as the object level, instead of a fixed self-throttle that defeats
                // concurrency and ignores 429 back-off. Back-compat: connectors that ignore these are unchanged.
                RateLimitAcquire: () => this.rateLimit(config),
                RateLimitReport: (throttledErr?: unknown) => this.reportRateOutcome(config, throttledErr),
                MaxConcurrency: Math.max(1, this.getConfigOverrides(config).maxConcurrency ?? config.connector.MaxConcurrencyHint ?? 4),
                RequiresCompleteSourceSet: requiresCompleteSourceSet,
                // The prefetch context below spreads this one, so every page asks for the same fields.
                RequestedSourceFields: requestedSourceFields,
            };

            logger?.emit('sync.fetch.batch.start', {
                externalObjectName: entityMap.ExternalObjectName,
                batchIndex: batchCount,
                watermarkValue: currentWatermark,
                page: currentPage ?? null,
                offset: currentOffset ?? null,
                cursor: currentCursor ?? null,
                batchSize: requestedThisBatch,
            });
            let batch: FetchBatchResult;
            const fetchStart = Date.now();
            try {
                if (prefetchedNext && prefetchedNext.key === (currentCursor ?? '')) {
                    // The page already in flight IS this page — consume it. The rate limiter, the
                    // fetch gate, the timeout/retry envelope, and once-per-episode throttle
                    // reporting all ran inside governedFetch when the prefetch was launched, so
                    // consuming it here adds no vendor pressure and loses no error semantics.
                    const inFlight = prefetchedNext;
                    prefetchedNext = null;
                    batch = await inFlight.promise;
                } else {
                    prefetchedNext = null; // position drifted (gap-skip/reset) — discard the stale prefetch
                    batch = await this.governedFetch(config, ctx, entityMap.ExternalObjectName, fetchTimeoutMs, batchCount, logger);
                }
                this.reportRateOutcome(config);   // clean fetch → ramp the adaptive rate back up
                // MJ-RUN-35: remember what the source said it holds. Last statement wins — the
                // freshest page is the most current answer — and a page that says nothing must
                // never erase a total an earlier page gave.
                if (typeof batch.SourceTotalRecords === 'number' && batch.SourceTotalRecords >= 0) {
                    sourceTotalRecords = batch.SourceTotalRecords;
                }
                fetchGapCount = 0;                // clean fetch → reset the consecutive fetch-gap counter
                // §10: connector type-driven post-processing hook (default no-op) — enforce/normalize
                // record values to their resolved formats before mapping + write.
                if (batch.Records.length > 0) {
                    batch.Records = batch.Records.map(r => config.connector.PostProcessRecord(r));
                }
                this.observeSourceFields(config, entityMap, batch.Records);
                // Pipelined prefetch (cursor-paged connectors): the next cursor is known the
                // moment a page arrives, so start downloading page N+1 while page N is mapped and
                // written — the shorter leg hides under the longer (~20-30% cycle reduction
                // measured at a ~6s fetch / ~1-2s process split). Cursor mode ONLY: offset/page
                // modes interact with the gap-skip resume logic and stay serial. Kill switch:
                // MJ_INTEGRATION_PREFETCH=off.
                if ((process.env.MJ_INTEGRATION_PREFETCH ?? 'on') !== 'off' && batch.HasMore === true && batch.NextCursor) {
                    // Built from the ADVANCED position, exactly as the loop-top rebuild does.
                    // Spreading ctx with only CurrentCursor once left AfterKeyValue (and
                    // CurrentOffset) stale, so a keyset connector's "next" page re-ran the
                    // previous seek: page N+1 was page N again, the duplicate-batch fingerprint
                    // killed the walk, and every keyset object stopped at exactly two server pages.
                    const nextCtx: FetchContext = {
                        ...ctx,
                        CurrentPage: batch.NextPage,
                        CurrentOffset: batch.NextOffset,
                        CurrentCursor: batch.NextCursor,
                        AfterKeyValue: batch.NextAfterKeyValue ?? ctx.AfterKeyValue,
                    };
                    const nextPage = this.governedFetch(config, nextCtx, entityMap.ExternalObjectName, fetchTimeoutMs, batchCount + 1, logger);
                    nextPage.catch(() => { /* surfaces when awaited next iteration; never an unhandled rejection */ });
                    prefetchedNext = { key: batch.NextCursor, promise: nextPage };
                }
            } catch (fetchErr) {
                const errMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
                // A throttle (429 / rate-limit) backs the adaptive limiter off (honoring Retry-After);
                // other errors don't touch the rate. §5 Gap 2: also flag the map result so the per-layer
                // AIMD controller reduces in-flight concurrency, not just the per-request token bucket.
                if (IsObjectUnavailable(fetchErr)) {
                    // Not a failure to retry: the vendor is telling us this account does not serve
                    // this object. Warn once and end the map cleanly — no retry ladder, no
                    // FETCH_INCOMPLETE.
                    //
                    // Deliberately NOT remembered between runs. Persisting it would buy one probe
                    // per object per run, and the object count in any real system is small enough
                    // that this is not worth a stored marker, a recheck clock, and the staleness
                    // both bring: a remembered skip is wrong from the moment the account changes,
                    // and every scheme for noticing that is another thing to get right. Re-asking
                    // every run is self-healing by construction and has no configuration.
                    //
                    // But the map fetched NOTHING, so it is NOT a clean fetch, and every consequence
                    // of "we saw the complete set" must be withheld. Breaking out with the flag still
                    // true fell through to the clean-fetch branch and:
                    //   - minted a wall-clock Timestamp watermark for an object that returned zero
                    //     records. When the account later enables the object, the next incremental
                    //     filters `modified > <that stamp>` and permanently misses every record that
                    //     already existed — destroying the self-healing described above. (An
                    //     incremental over an EXISTING watermark merely rewrote the same value; the
                    //     damage lands on a full sync and on the first encounter, where no watermark
                    //     row exists yet and one is created at "now".)
                    //   - ran orphan detection. An empty fetch is not evidence that MJ's rows are gone.
                    //   - overwrote the partition rollup snapshot with an empty map, forcing a full
                    //     re-diff next run.
                    fetchCompletedCleanly = false;
                    logger?.warning(
                        entityMap.ExternalObjectName ?? entityMap.ID,
                        'OBJECT_UNAVAILABLE',
                        `"${entityMap.ExternalObjectName}" is not available to this account; skipping it until the source starts serving it: ${errMsg}`,
                        { externalObjectName: entityMap.ExternalObjectName },
                    );
                    break;
                }
                if (ClassifyError(fetchErr).Code === 'RATE_LIMIT_EXCEEDED') {
                    // The adaptive decrease already happened inside governedFetch (once per
                    // throttle episode); here we only flag the map result so the per-layer AIMD
                    // controller reduces in-flight concurrency too.
                    result.Throttled = true;
                }
                console.error(`[IntegrationEngine] FetchChanges error for ${entityMap.ExternalObjectName}: ${errMsg}`);
                logger?.emit('sync.record.error', {
                    phase: 'fetch',
                    externalObjectName: entityMap.ExternalObjectName,
                    batchIndex: batchCount,
                    error: errMsg,
                });
                // A KEYSET scan whose page hit our own timeout is SUSPENDED, not skipped. The timed-out
                // attempt is still running (WithTimeout cannot cancel it), so any further request now
                // stacks on a source already too slow to finish the first — and the page-skip below
                // would be exactly that: advancing an offset skips nothing in a seek, so the "next"
                // page re-requests the SAME key. A keyset scan knows its place (the last key whose
                // batch was applied), so it stops here, the post-loop save persists that key, and the
                // next run seeks from it: the timed-out page is retried THERE, never stacked.
                if (fetchErr instanceof OperationTimeoutError && isKeysetConnector) {
                    fetchCompletedCleanly = false;
                    this.reportKeysetSuspension(entityMap, batchCount, recordsInMap, currentAfterKey, errMsg, result, logger);
                    break;
                }
                // Resilience: a persistent fetch failure on ONE page shouldn't abandon the whole object.
                // POSITION-based paging (offset/page) can step past the failed page and keep going; we mark
                // the fetch incomplete (so the watermark is HELD below + the orphan/partition sweep is skipped)
                // — the skipped window is re-fetched next run (idempotent upsert + content-hash skip reconcile
                // it), no data lost. CURSOR paging CAN'T continue (the next cursor lives in the failed response).
                const canSkipPage = currentOffset != null || currentPage != null;
                if (canSkipPage && fetchGapCount < MAX_FETCH_GAPS) {
                    fetchGapCount++;
                    hadFetchGap = true;
                    fetchCompletedCleanly = false;
                    // A durability floor written before this gap may sit PAST the hole (the skipped
                    // page can hold records behind the max watermark seen). Put the row back to what
                    // it held before this run, exactly what the post-loop hold does for the in-memory
                    // value — a crash from here on resumes from the pre-run watermark and re-covers
                    // the gap. Later checkpoints stop writing floors (gate above).
                    if (watermarkFloorSaved !== null) {
                        await this.runWriteForMap(entityMapID, () => this.watermarkService.RestoreValue(entityMapID, preRunWatermarkValue, contextUser, 'Pull', preRunWatermarkType));
                        watermarkFloorSaved = null;
                    }
                    logger?.warning(
                        entityMap.ExternalObjectName ?? entityMap.ID,
                        'FETCH_PAGE_SKIPPED',
                        `Persistent fetch error at ${currentOffset != null ? 'offset ' + currentOffset : 'page ' + currentPage} for ` +
                        `'${entityMap.ExternalObjectName}' (batch ${batchCount}); skipped this page and continued — the ` +
                        `watermark is held so the window is re-fetched next run. Error: ${errMsg}`,
                        { offset: currentOffset ?? null, page: currentPage ?? null, batchIndex: batchCount, error: errMsg },
                    );
                    if (currentOffset != null) currentOffset += requestedThisBatch;
                    else if (currentPage != null) currentPage += 1;
                    continue;
                }
                // Cannot skip past this page (cursor paging, or the gap budget is spent), so the object
                // stops here with an incomplete result set. The watermark is held below and the run
                // re-fetches next time — but WITHOUT this warning that outcome is invisible: the map
                // reports success with the records it did get, so an object whose very first page
                // failed reads as a clean "0 records, nothing changed" run. Verified live: a sync
                // whose only page timed out finished Status=Success, errorCount=0, empty ErrorLog.
                fetchCompletedCleanly = false;
                const abortMessage =
                    `Fetch for '${entityMap.ExternalObjectName}' stopped at batch ${batchCount} after a persistent ` +
                    `error and could not continue past it, so this object's result set is INCOMPLETE ` +
                    `(${recordsInMap} record(s) fetched before the failure). The watermark is held, so the ` +
                    `unfetched window is retried next run. Error: ${errMsg}`;
                logger?.warning(
                    entityMap.ExternalObjectName ?? entityMap.ID,
                    'FETCH_ABORTED_INCOMPLETE',
                    abortMessage,
                    { batchIndex: batchCount, recordsFetchedBeforeFailure: recordsInMap, error: errMsg },
                );
                // The structured warning above reaches the console and the per-run artifact — neither of
                // which is queryable run history. The DURABLE record is CompanyIntegrationRun, whose
                // Status is derived from RecordsErrored (unchanged here, correctly: no record failed) and
                // whose ErrorLog is written from result.Errors. Without an entry there, a nightly sync
                // that aborts on its first page every night reads as an unbroken run of clean Successes
                // with TotalRecords=0. Severity 'Warning' is what keeps Status='Success': MergeResult
                // only clears Success on RecordsErrored > 0, so this records the condition without
                // reclassifying a held-watermark retry as a failed run.
                result.Errors.push({
                    ExternalID: '',
                    ChangeType: 'Skip',
                    ErrorMessage: abortMessage,
                    ErrorCode: 'CONNECTOR_ERROR',
                    Severity: 'Warning',
                });
                // MJ-RUN-4: an abandoned object must also reach the RUN-level result, not only the
                // per-object warning above. A caller reading the run summary otherwise sees a clean
                // completion and has to go mining the event stream to discover that sixteen objects
                // ended INCOMPLETE.
                this.markIncomplete(result, entityMap.ExternalObjectName ?? entityMap.ID);
                break;
            }
            logger?.emit('sync.fetch.batch.complete', {
                externalObjectName: entityMap.ExternalObjectName,
                batchIndex: batchCount,
                durationMs: Date.now() - fetchStart,
                recordCount: batch.Records.length,
                hasMore: batch.HasMore,
                newWatermark: batch.NewWatermarkValue ?? null,
                nextPage: batch.NextPage ?? null,
                nextOffset: batch.NextOffset ?? null,
                nextCursor: batch.NextCursor ?? null,
            });

            // Forward any non-fatal diagnostics the connector attached (e.g. a second-layer object
            // that found zero parents) into the structured artifact so they're visible over GraphQL
            // instead of a swallowed console.warn.
            if (batch.Warnings && batch.Warnings.length > 0) {
                for (const w of batch.Warnings) {
                    logger?.warning(entityMap.ExternalObjectName ?? 'sync', w.Code, w.Message, w.Data);
                }
            }

            // Engine-side half of the pagination rule: a connector MUST honour ctx.BatchSize. We never
            // truncate — every record is written, just in sub-batches to keep DB transactions manageable —
            // but an over-size batch is a real connector defect and has to be visible on the structured
            // run-event stream, not buried in a console.log nobody reads. Warned ONCE per object (the
            // CONSECUTIVE_EMPTY_BATCHES pattern) so a paginating-but-over-size connector doesn't flood
            // the artifact with one warning per page.
            if (batch.Records.length > requestedThisBatch) {
                // The verdict the governor needs: a connector that overshoots its page size cannot
                // be asked to use less memory by asking for a smaller page.
                honoursBatchSize = false;
                if (!oversizeBatchWarned) {
                    oversizeBatchWarned = true;
                    this.warnOversizedBatch(entityMap, batch, batchCount, requestedThisBatch, logger);
                }
            }

            // Decide what to give up, HERE — at the batch, not between tables. A table that fetches
            // twelve consecutive 2,000-record pages allocates all of it without ever reaching a
            // between-tables checkpoint, which is how the sandbox reached 3,478 MB of 3,830 MB on
            // 2026-09-14 with the old check never getting a turn. Never awaited for its answer's
            // sake and never able to throw: a governor that can fail a run trades an occasional
            // memory problem for a constant availability one.
            if (config.memoryControl && batch.Records.length > 0) {
                await config.memoryControl.NoteBatch({
                    EntityMapID: entityMap.ID,
                    ObservedRecords: batch.Records.length,
                    SampleRecord: batch.Records[0],
                    HonoursBatchSize: honoursBatchSize
                });
            }

            if (batch.Records.length > 0) {
                const fingerprint = batch.Records.map(r => r.ExternalID).join(',');
                if (fingerprint === previousBatchFingerprint) {
                    console.warn(
                        `[IntegrationEngine] Duplicate batch detected for ${entityMap.ExternalObjectName} — ` +
                        `connector returned same records twice. Stopping to prevent infinite loop.`
                    );
                    fetchCompletedCleanly = false;
                    break;
                }
                previousBatchFingerprint = fingerprint;
            }

            if (!orphanTrackingOverflowed) {
                // MJ-RUN-36: an identity seen in an EARLIER batch means the pages overlapped.
                //
                // `CollapseDuplicateIdentities` below is within-batch only ("already present in the
                // same batch"), so it cannot see this, and before this check nothing could: a page
                // that re-served a row another page already gave was written twice, quietly, as an
                // insert and then an update.
                //
                // That matters far beyond the wasted write. Position-based pagination has no
                // guaranteed order unless the source promises one, so a boundary that moves BACKWARD
                // to re-serve a row has also moved FORWARD past another — the repeat is the visible
                // half of an omission. The row count then understates the source while the run
                // reports success, which is the failure mode with no signal attached to it.
                //
                // The set is already accumulated here for orphan detection, so this costs one lookup
                // per record and no extra memory.
                // TWO PASSES, and the order is the whole correctness of this check.
                //
                // Checking and adding in one loop misattributes a batch's OWN duplicate to page
                // overlap: by the time the second copy is examined, the first has already been added,
                // so an in-batch repeat looks exactly like a row an earlier page served. Verified —
                // page 1 [ext-1, ext-2] then page 2 [ext-3, ext-3] reported BOTH a within-batch
                // collapse and a page overlap, and only one of them was true.
                //
                // So pass one asks only about identities from EARLIER batches, while the set still
                // holds exactly those. Pass two then adds this batch. No copy of the set is taken —
                // it can hold hundreds of thousands of ids.
                //
                // `positionPaged` is also the batch-1 guard: currentOffset/currentPage are only set
                // from the PREVIOUS batch's NextOffset/NextPage, so both are null on the first batch
                // by construction and nothing can be a repeat yet.
                const positionPaged = currentOffset != null || currentPage != null;
                if (positionPaged) {
                    for (const rec of batch.Records) {
                        if (fetchedExternalIDs.has(rec.ExternalID)) {
                            crossBatchRepeatCount++;
                            if (crossBatchRepeatSamples.length < 5) {
                                crossBatchRepeatSamples.push(DetachString(String(rec.ExternalID)));
                            }
                        }
                    }
                }
                for (const rec of batch.Records) {
                    fetchedExternalIDs.add(DetachString(rec.ExternalID));
                }
                // OOM guard: a multi-million-row full sync would grow this set without bound. Past the
                // ceiling, drop it + flag so orphan detection is skipped (a SyncWarning is emitted below)
                // rather than risk crashing the run.
                if (fetchedExternalIDs.size > ORPHAN_DETECTION_MAX_IDS) {
                    orphanTrackingOverflowed = true;
                    fetchedExternalIDs.clear();
                }
            }

            // Within-batch identity, enforced before mapping: two records sharing an ExternalID are
            // two observations of ONE source record. The write path cannot catch this — it decides
            // insert-vs-update against the DATABASE, where a first-time identity is absent for both
            // copies, so both insert and the pair re-inserts every sync. The fingerprint guard above
            // only sees a batch repeated in FULL. Never silent: a connector emitting duplicate
            // identities is a defect worth fixing at its source.
            const identity = CollapseDuplicateIdentities(batch.Records);
            if (identity.Collapsed > 0) {
                logger?.warning(
                    entityMap.ExternalObjectName ?? 'sync',
                    'DUPLICATE_IDENTITIES_IN_BATCH',
                    `${entityMap.ExternalObjectName}: ${identity.Collapsed} record(s) repeated an ExternalID already `
                    + `present in the same batch and were collapsed (last occurrence kept). Two records sharing an `
                    + `identity are one source record observed twice; writing both would insert duplicate rows that `
                    + `no later sync could reconcile. Sample: ${identity.SampleIDs.join(', ')}`,
                    { object: entityMap.ExternalObjectName, collapsed: identity.Collapsed, sample: identity.SampleIDs }
                );
            }

            const kept = this.applyRecordFilter(identity.Records, recordFilter, entityMap, result, logger);
            const mapped = await this.resolveReferences(
                this.fieldMappingEngine.Apply(kept, fieldMaps, entityMap.Entity, excludedSourceNames),
                references, config, entityMap, result, contextUser, logger
            );
            this.stampInstanceCodeOnMappedRecords(mapped, config.companyIntegration, entityMap);
            // Custom-key stats: aggregate unmapped keys for EVERY mapped record here —
            // before any skip decision — so candidates + sizing stats exist even when the
            // content-hash fast path skips the row (the hash basis deliberately excludes them).
            FoldCustomKeyStats(mapped.map(r => r.UnmappedFields), customKeyAgg);
            customKeyTotalRecords += mapped.length;
            // Partition (Merkle) reconcile defers match + apply: accumulate mapped records now; the
            // partition-diff + selective apply runs once after the full fetch (applyViaPartitionReconcile).
            if (partitionReconcile) {
                accumulatedMapped.push(...mapped);
                // OOM guard: this mode buffers the ENTIRE fetched set in RAM. Past a generous ceiling,
                // fail loud (caught by the per-map error path → other maps continue) instead of crashing
                // the whole run with an OOM. The default streaming path has no such limit.
                if (accumulatedMapped.length > PARTITION_RECONCILE_MAX_ACCUMULATION) {
                    throw new Error(
                        `partitionReconcile accumulated ${accumulatedMapped.length} records for ` +
                        `${entityMap.ExternalObjectName} (cap ${PARTITION_RECONCILE_MAX_ACCUMULATION}). This mode ` +
                        `buffers the whole set in RAM and is unsafe at this size — disable Configuration.partitionReconcile ` +
                        `for this object to stream via per-record content-hash instead.`
                    );
                }
            }
            // Batch boundary: verify we STILL own the run before this batch's writes begin.
            // Throws RunOwnershipLostError (aborting with nothing written) if the fence moved.
            await this.assertOwnershipAtBoundary();

            // Serialize the match READ too (record-map / PK lookups). On a shared provider connection
            // a read routes through whatever transaction is active, so a match read in this stream
            // collides with another concurrent stream's in-flight write transaction ("Transaction has
            // not begun"). Holding the same write-lock for the read keeps the connection single-owner.
            const resolved = partitionReconcile
                ? []
                : await this.runWriteForMap(entityMap.ID, () =>
                    this.matchEngine.Resolve(mapped, entityMap, fieldMaps, contextUser, undefined, config.companyIntegration.InstanceCode)
                );

            const beforeApply = result.RecordsCreated + result.RecordsUpdated + result.RecordsSkipped + result.RecordsErrored;
            try {
                if (!partitionReconcile) await this.applyRecords(resolved, config.companyIntegration, entityMap, result, contextUser, logger, this.getSyncConcurrency(config) <= 1, this.getSyncConcurrency(config));
            } catch (applyErr) {
                if (applyErr instanceof SchemaNotGeneratedError) {
                    // The destination spCreate/Update/Delete doesn't exist
                    // (CodeGen hasn't run for this entity). Every remaining
                    // record in this batch (and every record from any future
                    // fetch on this entityMap) would fail identically. Skip
                    // the rest cleanly with one error entry, abort fetching.
                    const remainingInBatch = resolved.length - (result.RecordsCreated + result.RecordsUpdated + result.RecordsSkipped + result.RecordsErrored - beforeApply);
                    result.RecordsSkipped += Math.max(remainingInBatch, 0);
                    result.Errors.push({
                        ExternalID: '',
                        ChangeType: 'Create',
                        ErrorMessage: applyErr.message,
                        ErrorCode: 'CONFIGURATION_ERROR',
                        Severity: 'Critical',
                    });
                    console.warn(
                        `[IntegrationEngine] ${entityMap.ExternalObjectName} → ${entityMap.Entity}: ` +
                        `${applyErr.message} Skipped ${remainingInBatch} record(s) in this batch and aborting further fetches for this entity.`
                    );
                    fetchCompletedCleanly = false;
                    hasMore = false;
                    break;
                }
                throw applyErr;
            }
            const afterApply = result.RecordsCreated + result.RecordsUpdated + result.RecordsSkipped + result.RecordsErrored;

            if (!partitionReconcile && batch.Records.length > 0) {
                const written = afterApply - beforeApply;
                const offsetInfo = currentOffset != null ? ` (offset ${currentOffset})` : '';
                console.log(
                    `[IntegrationEngine] ${entityMap.ExternalObjectName}: wrote ${written} records to DB` +
                    `${offsetInfo} — running totals: ${result.RecordsCreated} created, ${result.RecordsUpdated} updated, ` +
                    `${result.RecordsSkipped} skipped, ${result.RecordsErrored} errored` +
                    (batch.HasMore ? ` | more batches pending` : ` | batch complete`)
                );

                // Update progress on the watermark record so the DB reflects live sync state.
                //
                // RecordsSynced counts RECORDS WRITTEN — created + updated — and nothing else. It used
                // to be handed `afterApply`, which folds in skipped and errored: an object whose rows
                // were all content-hash-unchanged reported thousands "synced" while writing nothing,
                // and an object that errored on every record reported the same number as one that
                // succeeded on every record. Operators watched that counter climb against a physical
                // row count that never moved (ACR dev, Vendor Payment: 10,400 "synced" against 3,150
                // rows). Skipped and errored are still counted — on the run result and the run detail,
                // where they are named as what they are.
                if (batch.HasMore) {
                    const writtenSoFar = result.RecordsCreated + result.RecordsUpdated;
                    await this.runWriteForMap(entityMapID, () => this.watermarkService.UpdateProgress(entityMapID, writtenSoFar, contextUser));
                }
            }

            recordsInMap += batch.Records.length;

            // A8: Live per-batch progress tracking with outcomes and real source totals
            if (onProgress) {
                const processedCount = Math.max(recordsInMap, result.RecordsProcessed);
                const totalInMap = typeof sourceTotalRecords === 'number' && sourceTotalRecords > 0
                    ? Math.max(processedCount, sourceTotalRecords)
                    : (batch.HasMore === true ? 0 : processedCount);
                this.emitProgress(onProgress, entityMapIndex, totalEntityMaps, processedCount, totalInMap, {
                    EntityMapID: entityMap.ID,
                    EntityName: entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                    Phase: 'Pull',
                    RecordsCreatedInCurrentMap: result.RecordsCreated,
                    RecordsUpdatedInCurrentMap: result.RecordsUpdated,
                    RecordsDeletedInCurrentMap: result.RecordsDeleted,
                    RecordsSkippedInCurrentMap: result.RecordsSkipped,
                    RecordsErroredInCurrentMap: result.RecordsErrored,
                });
            }

            if (batch.NewWatermarkValue) {
                // §10 — track the max seen; failures never hold it back.
                // A value with no declared type is a timestamp — the stored row's type must not outlive
                // the connector that wrote it (e.g. an object that stopped using ETags).
                const nextWatermarkType: WatermarkType = batch.NewWatermarkType ?? 'Timestamp';
                currentWatermark = clampTimestampWatermark(batch.NewWatermarkValue, nextWatermarkType, 'source');
                currentWatermarkType = nextWatermarkType;
                sawBatchWatermark = true;
            }
            currentPage = batch.NextPage;
            currentOffset = batch.NextOffset;
            currentCursor = batch.NextCursor;
            currentAfterKey = batch.NextAfterKeyValue ?? currentAfterKey;   // §7 advance keyset position
            // §8a: persist a resumable checkpoint PERIODICALLY (every 25 batches, not every batch —
            // each emit is an fs.appendFile, so per-batch on a multi-thousand-batch object would flood
            // the artifact) so a crash/restart can resume near where it stopped (watermark for
            // incremental, AfterKey/cursor for keyset/no-watermark scans) rather than from scratch.
            if (batchCount % 25 === 0) {
                logger?.checkpoint(entityMap.ExternalObjectName ?? entityMap.ID, {
                    watermark: currentWatermark ?? null,
                    afterKey: currentAfterKey ?? null,
                    page: currentPage ?? null,
                    offset: currentOffset ?? null,
                    cursor: currentCursor ?? null,
                    batchIndex: batchCount,
                    recordsInMap,
                });
                // Durable floor for a hard process kill: persist the keyset seek position to the
                // watermark record (the only per-map store the next run loads at startup). The
                // post-loop save below handles graceful early-exits precisely; this covers a SIGKILL
                // between graceful checkpoints, costing at most ~25 batches of re-fetch on resume.
                if (isKeysetConnector && currentAfterKey) {
                    await this.runWriteForMap(entityMapID, () => this.watermarkService.SaveKeysetPosition(entityMapID, currentAfterKey, contextUser));
                }
                // The WATERMARK twin of the keyset floor above. Without it, a watermark-based
                // connector had NO durable position at all until the run ended: a SIGKILL / OOM /
                // container recycle mid-object threw away hours of applied batches and the next run
                // re-fetched the entire window from the last completed run's watermark. Same safety
                // argument as the graceful early-exit save below — currentWatermark only ever
                // advances at the END of a fully-applied batch, so this floor can never point past a
                // record that was not written. Gated on !hadFetchGap because a skipped page may
                // contain records BEHIND the max watermark seen (fetch order is not watermark order
                // on every source), i.e. a hole behind the floor; once a gap exists the floor stops
                // moving, and the one already written is retracted at the gap site. Skipped for
                // keyset connectors (their position IS the seek key above) and partition-reconcile
                // maps (their watermark row stores the rollup snapshot, not a timestamp).
                if (!isKeysetConnector && !partitionReconcile && !hadFetchGap
                    && currentWatermark && currentWatermark !== initialWatermark
                    && currentWatermark !== watermarkFloorSaved) {
                    const floor = currentWatermark;
                    const floorType = currentWatermarkType;
                    await this.runWriteForMap(entityMapID, () => this.watermarkService.Update(entityMapID, floor, contextUser, 'Pull', floorType));
                    watermarkFloorSaved = floor;
                }
            }
            // P3-D: a connector returning empty pages with HasMore=true would otherwise spin silently
            // to MAX_BATCHES_PER_MAP. Surface a structured warning once the empty streak crosses the
            // threshold so the connector bug is visible, not buried.
            if (batch.Records.length === 0 && batch.HasMore === true) {
                consecutiveEmptyBatches++;
                if (consecutiveEmptyBatches === EMPTY_BATCH_WARN_THRESHOLD) {
                    logger?.warning(
                        entityMap.ExternalObjectName ?? entityMap.ID,
                        'CONSECUTIVE_EMPTY_BATCHES',
                        `'${entityMap.ExternalObjectName}' returned ${EMPTY_BATCH_WARN_THRESHOLD} empty batches in a row while still reporting HasMore=true ` +
                        `(batch ${batchCount}/${MAX_BATCHES_PER_MAP}). Likely a connector pagination bug (cursor not advancing / HasMore stuck true).`,
                        { batchCount, consecutiveEmptyBatches },
                    );
                }
            } else {
                consecutiveEmptyBatches = 0;
            }
            hasMore = batch.HasMore === true; // Explicit boolean check — prevents truthy undefined from looping
        }

        // MJ-RUN-35 — check our work against the number the source gave us.
        //
        // The cheapest self-check available, and it was never wired: the source states its own total
        // on every page (Django REST returns `count`), connectors parsed it, and it had nowhere to
        // go. Comparing it to what a CLEAN fetch produced turns a silently short scan into a failed
        // one, on every connector that states a total, without knowing anything about the vendor.
        //
        // Only on a clean fetch: one that already skipped pages or aborted is KNOWN to be short and
        // has said so. Only when a total was actually stated — absent means "it did not say", never
        // zero. And deliberately not an equality check: a total that moves while we page is normal,
        // and fetching MORE than claimed is not a fault. Fetching FEWER is.
        if (
            fetchCompletedCleanly &&
            typeof sourceTotalRecords === 'number' &&
            recordsInMap < sourceTotalRecords
        ) {
            const missing = sourceTotalRecords - recordsInMap;
            fetchCompletedCleanly = false;
            windowHasHole = true;
            this.markIncomplete(result, entityMap.ExternalObjectName ?? entityMap.ID);
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'FETCH_SHORT_OF_SOURCE_TOTAL',
                `'${entityMap.ExternalObjectName}': the source reports ${sourceTotalRecords} record(s) and the scan ` +
                `finished with ${recordsInMap}, so ${missing} were never returned to us. No request failed, which ` +
                `means the shortfall is in how the source paged rather than in any one response — most often a page ` +
                `boundary that moved mid-scan. This result set is INCOMPLETE; the watermark is held so the window is ` +
                `re-fetched next run.`,
                { sourceTotal: sourceTotalRecords, fetched: recordsInMap, missing, batches: batchCount },
            );
        }

        // MJ-RUN-36 — pages that overlapped also skipped, so this result set is INCOMPLETE.
        //
        // Reported and marked incomplete rather than logged as a curiosity: the repeat is the only
        // visible symptom of an invisible omission, and the run would otherwise finish Success with a
        // row count that understates the source.
        //
        // `fetchCompletedCleanly = false` is what withholds every consequence of "we saw the complete
        // set" — the watermark is held, orphan detection is skipped (rows absent from an incomplete
        // fetch are not proof they are gone at the source), and the partition rollup is not
        // overwritten.
        if (crossBatchRepeatCount > 0) {
            fetchCompletedCleanly = false;
            windowHasHole = true;
            this.markIncomplete(result, entityMap.ExternalObjectName ?? entityMap.ID);
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'FETCH_PAGES_OVERLAPPED',
                `'${entityMap.ExternalObjectName}': ${crossBatchRepeatCount} record(s) were served again by a later ` +
                `page after an earlier page had already returned them, so the page boundaries moved during the scan. ` +
                `A boundary that moves back to repeat a row has also moved forward past another, which means records ` +
                `were MISSED — this result set is INCOMPLETE and its row count understates the source. The watermark ` +
                `is held so the window is re-fetched next run. This object needs a guaranteed sort order from the ` +
                `source, or a page size large enough that the scan fits one page. ` +
                `Sample: ${crossBatchRepeatSamples.join(', ')}`,
                { repeated: crossBatchRepeatCount, sample: crossBatchRepeatSamples, batches: batchCount },
            );
        }

        // Partition (Merkle) reconcile: the full set is now accumulated — diff it against last sync's
        // rollups and deep-apply ONLY the changed/added partitions; the new rollup snapshot is persisted
        // inside. Runs only on a CLEAN fetch (a partial set would mis-skip partitions and lose updates).
        if (partitionReconcile && fetchCompletedCleanly) {
            await this.applyViaPartitionReconcile(
                accumulatedMapped, config, entityMap, fieldMaps, result, contextUser, logger, partitionCount,
                entityMapIndex, totalEntityMaps, onProgress
            );
        }

        if (fetchCompletedCleanly && partitionReconcile) {
            // The rollup snapshot (not a timestamp) was saved by applyViaPartitionReconcile above.
            result.WatermarkAfter = null;
        } else if (fetchCompletedCleanly && isKeysetConnector && !config.connector.MonotonicWatermark) {
            // A clean keyset scan covered the whole ordering range. A PURE-keyset connector (no reliable
            // watermark) has no timestamp filter — the next scheduled sync re-seeks from the start
            // (content-hash keeps unchanged rows write-free) — so clear the resume marker rather than
            // writing a timestamp into it, which the restore logic would otherwise mis-read as a seek key.
            // NOTE: a connector that ALSO returns a monotonic watermark (MonotonicWatermark=true) skips
            // this branch and falls through to SAVE that watermark below, so its next incremental NARROWS
            // (microtime > watermark) instead of re-scanning the whole object every run.
            await this.runWriteForMap(entityMapID, () => this.watermarkService.ClearKeysetPosition(entityMapID, contextUser));
            result.WatermarkAfter = null;
        } else if (fetchCompletedCleanly) {
            // Save a watermark on every clean fetch, even when the connector
            // can't compute a NewWatermarkValue (empty result set, or a source
            // object with no modstamp column). Without the fallback, every
            // subsequent incremental re-issues the same unfiltered query — on
            // Salesforce orgs this means scanning 1,500+ empty tables per run.
            //
            // After a clean full sync, advance the watermark to "now" rather
            // than the max modification date in the last batch. HubSpot's list
            // API returns records in creation order, so the last batch can
            // contain records with very old hs_lastmodifieddate values; a
            // stale watermark then causes the next incremental to re-fetch
            // the entire change history from that old date.
            //
            // For source objects that have no modstamp column at all (e.g.
            // Salesforce __Share tables), the connector will ignore the saved
            // watermark when building its SOQL — behavior there is unchanged,
            // but at least a watermark row exists for bookkeeping.
            let finalWatermark: string;
            let finalWatermarkType: WatermarkType;
            const mapSyncStartedIso = new Date(mapSyncStartedAtMs).toISOString();
            if (currentWatermark) {
                // §10 — advance to the max watermark seen, ALWAYS. Errored records are dead-lettered (logged +
                // counted), never held against the watermark — a permanently-failing record must not freeze the
                // stream. A full sync advances to map start time — EXCEPT a connector whose watermark is a
                // reliable monotonic max (MonotonicWatermark=true) or a non-timestamp token (e.g. ChangeToken
                // for HTTP ETags): for those, preserving the source's own token instead of overwriting with an
                // ISO timestamp lets the next incremental sync validate and reuse it.
                const clampedCurrent = clampTimestampWatermark(
                    currentWatermark,
                    currentWatermarkType,
                    sawBatchWatermark ? 'source' : 'stored',
                );
                const incrementalWatermark = clampedCurrent;
                // D2 clock-skew safety net: a clean full sync advances to map start time, but if the source's
                // own max watermark is ahead of our clock (within DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS —
                // anything larger has already been clamped above), never advance below the max value seen.
                let fullSyncWatermark = mapSyncStartedIso;
                const parsedClamped = parseIsoWatermark(clampedCurrent);
                const clampedMs = parsedClamped ? parsedClamped.Ms : Date.parse(clampedCurrent);
                if (!Number.isNaN(clampedMs) && clampedMs > Date.now()) {
                    fullSyncWatermark = clampedCurrent;
                }
                if (config.fullSync && !config.connector.MonotonicWatermark && currentWatermarkType === 'Timestamp') {
                    finalWatermark = fullSyncWatermark;
                    finalWatermarkType = 'Timestamp';
                } else {
                    finalWatermark = incrementalWatermark;
                    finalWatermarkType = currentWatermarkType;
                }
            } else {
                finalWatermark = mapSyncStartedIso;
                finalWatermarkType = 'Timestamp';
            }
            await this.runWriteForMap(entityMapID, () => this.watermarkService.Update(entityMapID, finalWatermark, contextUser, 'Pull', finalWatermarkType));
            result.WatermarkAfter = finalWatermark;
        } else if (isKeysetConnector && currentAfterKey) {
            // The keyset scan stopped early (cancel / fetch error / safety limit). Persist the precise
            // last ordering key so the next run resumes the seek from here instead of restarting.
            await this.runWriteForMap(entityMapID, () => this.watermarkService.SaveKeysetPosition(entityMapID, currentAfterKey, contextUser));
            result.WatermarkAfter = currentAfterKey;
        } else if (!hadFetchGap && !windowHasHole && currentWatermark && currentWatermark !== initialWatermark) {
            // A WATERMARK-based connector stopped early (cancel / safety limit / duplicate batch /
            // schema-not-generated / unskippable fetch error) but whole batches DID complete. Persist the
            // max watermark seen so the next run resumes from there instead of re-fetching everything
            // since the last clean run — the counterpart of the keyset branch above, which until now was
            // the ONLY early-stop that saved its position. The cancel log has always said "saving
            // watermark"; for a non-keyset connector it previously saved nothing.
            //
            // Safe because currentWatermark only ever advances at the END of a fully-applied batch
            // (§10, after ApplyRecords) — every early-exit `break` above happens before that, so this
            // value can never point past a record that wasn't written.
            //
            // Deliberately NOT wall-clock "now", even for a full sync: coverage is partial, so advancing
            // past the point actually reached would skip the (reached, now] window permanently. And
            // deliberately NOT when hadFetchGap — a skipped page leaves a HOLE behind this watermark,
            // which is why that path holds it for a full re-fetch next run. `windowHasHole` is the
            // same refusal for the two holes that are not skipped pages: a scan that finished short
            // of the total the source stated, and one whose pages overlapped (and therefore skipped).
            // In both, records we never received can sit BELOW this value.
            const partialWatermark = currentWatermark;
            const partialWatermarkType = currentWatermarkType;
            await this.runWriteForMap(entityMapID, () => this.watermarkService.Update(entityMapID, partialWatermark, contextUser, 'Pull', partialWatermarkType));
            result.WatermarkAfter = partialWatermark;
        }

        // Orphan detection: delete/tombstone MJ records whose external counterpart no longer exists.
        // Runs on a full sync OR a partition-reconcile (both fetch the COMPLETE set, so an MJ record
        // whose ExternalID isn't in fetchedExternalIDs is genuinely gone — even one inside an otherwise
        // unchanged/skipped partition). Only on a clean fetch — a partial set would delete live records.
        if ((config.fullSync || partitionReconcile) && fetchedExternalIDs.size > 0 && fetchCompletedCleanly) {
            await this.deleteOrphanedRecords(
                config.companyIntegration, entityMap, fetchedExternalIDs, result, contextUser, logger,
                entityMapIndex, totalEntityMaps, onProgress
            );
        } else if (orphanTrackingOverflowed && fetchCompletedCleanly) {
            // We deliberately stopped tracking IDs to avoid OOM — orphan/delete detection can't run
            // safely this pass (a partial set would delete live records). Surface it, don't hide it.
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'ORPHAN_DETECTION_SKIPPED_TOO_LARGE',
                `'${entityMap.ExternalObjectName}' returned more than ${ORPHAN_DETECTION_MAX_IDS.toLocaleString()} records, ` +
                `so orphan/delete detection was skipped this run to avoid excessive memory use. Records were synced normally; ` +
                `deletions in the source will not be reflected until a smaller/incremental run or a raised cap.`,
                { cap: ORPHAN_DETECTION_MAX_IDS },
            );
        }

        // If any page was skipped after a persistent fetch error, surface ONE summary warning so the
        // operator knows this object's data is INCOMPLETE this run (the per-page warnings carry the
        // offsets). The watermark was held above, so the skipped window is re-fetched on the next run.
        if (hadFetchGap) {
            this.markIncomplete(result, entityMap.ExternalObjectName ?? entityMap.ID);
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'FETCH_INCOMPLETE_PAGES_SKIPPED',
                `'${entityMap.ExternalObjectName}' finished with one or more pages skipped after persistent fetch errors — ` +
                `the result set is INCOMPLETE. The watermark was held, so the skipped window is re-fetched next run; ` +
                `records on the reachable pages were synced normally.`,
                { skipped: true },
            );
        }

        // Surface the run's custom-key statistics (out-of-band candidates). Keyed by the
        // target MJ entity so the post-sync promotion callback can line them up with its scan.
        if (customKeyAgg.size > 0) {
            result.CustomKeyStats = {
                [entityMap.Entity]: [...customKeyAgg.entries()].map(([key, s]) => ({
                    Key: key,
                    Occurrences: s.occurrences,
                    TotalRecords: customKeyTotalRecords,
                    MaxLength: s.maxLength,
                    SampleValues: s.samples,
                })).sort((a, b) => a.Key.localeCompare(b.Key)),
            };
        }

        // FINALISE the counter. The mid-loop write above is gated on `batch.HasMore`, so it never
        // fires for the LAST batch — and an object that finishes in a single page has no such batch
        // at all, which left its RecordsSynced at whatever the previous run wrote (0, for every
        // object that has only ever completed in one page). partitionReconcile never entered that
        // branch either, because its writes all happen after the fetch loop. One write per map per
        // run closes both cases; it runs after the watermark branches above so the row it updates
        // exists by now.
        //
        // Only for a fetch that completed cleanly. UpdateProgress also stamps LastSyncAt, and a map
        // that was cancelled, failed mid-fetch or ended INCOMPLETE breaks out of the loop rather than
        // returning — stamping it would show a run that stopped short as freshly synced.
        if (fetchCompletedCleanly) {
            await this.runWriteForMap(entityMapID, () => this.watermarkService.UpdateProgress(
                entityMapID, result.RecordsCreated + result.RecordsUpdated, contextUser,
            ));
        }

        await this.createRunDetail(run, entityMap, result, contextUser);
        return result;
    }

    /**
     * Classifies a fetched batch against the `ctx.BatchSize` the engine asked for. Returns null when
     * the batch is within contract, so the caller can treat "no verdict" as "nothing to warn about".
     *
     * Two severities, because they are different defects:
     *  - `CONNECTOR_UNBOUNDED_BATCH` — the FIRST batch came back over-size AND `HasMore` is not true,
     *    i.e. the connector ignored pagination entirely and pulled the whole object into memory in one
     *    request. That is what OOMs a large tenant, and it grows silently with the customer's data.
     *  - `CONNECTOR_IGNORED_BATCH_SIZE` — the connector IS paging but overshoots the requested size
     *    (e.g. a hardcoded page size). Bounded memory, still a contract violation worth fixing.
     *
     * Public + static because the decision is the interesting part and deserves a unit test that
     * doesn't have to stand up a whole sync (same rationale as {@link RatchetProgressSnapshot}).
     */
    public static ClassifyOversizedBatch(
        objectName: string,
        recordCount: number,
        requestedBatchSize: number,
        batchIndex: number,
        hasMore: boolean | undefined
    ): { Code: 'CONNECTOR_UNBOUNDED_BATCH' | 'CONNECTOR_IGNORED_BATCH_SIZE'; Unbounded: boolean; Message: string } | null {
        if (recordCount <= requestedBatchSize) return null;
        const unbounded = batchIndex === 1 && hasMore !== true;
        return unbounded
            ? {
                Code: 'CONNECTOR_UNBOUNDED_BATCH',
                Unbounded: true,
                Message: `'${objectName}': connector returned ALL ${recordCount} records in a single batch ` +
                    `(requested ${requestedBatchSize}, HasMore=false) — pagination is not implemented for this ` +
                    `object, so the entire object is held in memory. Every record was written, in chunks.`,
            }
            : {
                Code: 'CONNECTOR_IGNORED_BATCH_SIZE',
                Unbounded: false,
                Message: `'${objectName}': connector returned ${recordCount} records for batch ${batchIndex} ` +
                    `(requested ${requestedBatchSize}) — ctx.BatchSize is not being honoured. Every record was ` +
                    `written, in chunks. Warned once per object.`,
            };
    }

    /**
     * Surfaces an over-size batch onto the structured run-event stream (queryable via
     * IntegrationTailRunEvents) so the pagination-rule violation is visible instead of console-only.
     * Never truncates and never fails the sync — the over-size batch is written in chunks either way.
     */
    private warnOversizedBatch(
        entityMap: ICompanyIntegrationEntityMap,
        batch: FetchBatchResult,
        batchIndex: number,
        requestedBatchSize: number,
        logger?: SyncLogger
    ): void {
        const objectName = entityMap.ExternalObjectName ?? entityMap.ID;
        // WHAT WAS ASKED FOR ON THIS PAGE, not `this.MaxBatchSize`. The governor may have shed the
        // run's page size, and the caller decides a batch is over-size against the shed figure.
        // Classifying against the un-shed ceiling makes the two disagree in exactly the case the
        // warning exists for: a 2,000 ceiling shed to 500, a connector returning 800, the caller
        // marking the connector as not honouring the size — and this returning null, so nothing is
        // ever reported. `oversizeBatchWarned` latches on that first page, so no later page
        // reports it either.
        const verdict = IntegrationEngine.ClassifyOversizedBatch(
            objectName, batch.Records.length, requestedBatchSize, batchIndex, batch.HasMore,
        );
        if (!verdict) return;
        logger?.warning(objectName, verdict.Code, verdict.Message, {
            batchIndex,
            recordCount: batch.Records.length,
            requestedBatchSize,
            hasMore: batch.HasMore ?? null,
            unbounded: verdict.Unbounded,
        });
        console.warn(`[IntegrationEngine] ${verdict.Message}`);
    }

    /**
     * Push sync: detect local MJ record changes → reverse-map fields → push to external system.
     *
     * Uses MJ's Record Changes entity to find records modified since the last push watermark.
     * Filters out changes made by the integration engine itself to prevent echo loops.
     * For each changed record, calls the connector's CreateRecord/UpdateRecord/DeleteRecord.
     */
    private async processPushSync(
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        run: MJCompanyIntegrationRunEntity,
        contextUser: UserInfo,
        entityMapIndex: number,
        totalEntityMaps: number,
        onProgress?: OnProgressCallback,
        _abortSignal?: AbortSignal,
        logger?: SyncLogger
    ): Promise<SyncResult> {
        const entityMapID = entityMap.ID;
        const fieldMaps = await this.loadFieldMaps(entityMapID, contextUser);
        this.warnOnUnbindableFieldMaps(entityMap, fieldMaps, logger);
        const pushWatermark = await this.watermarkService.Load(entityMapID, contextUser, 'Push');
        const lastPushAt = pushWatermark?.WatermarkValue ?? null;

        // Check connector write capability
        if (!config.connector.SupportsCreate && !config.connector.SupportsUpdate) {
            console.log(`[IntegrationEngine] Push skipped for ${entityMap.ExternalObjectName}: connector does not support writes`);
            logger?.emit('sync.push.candidates', {
                externalObjectName: entityMap.ExternalObjectName,
                skipped: true,
                reason: 'connector-does-not-support-writes',
                supportsCreate: config.connector.SupportsCreate,
                supportsUpdate: config.connector.SupportsUpdate,
            });
            return this.emptyResult();
        }

        // Full push: load ALL records from the MJ entity. Incremental push: only changed records.
        const changedRecords = config.fullSync
            ? await this.loadAllMJRecords(entityMap, config.companyIntegration, contextUser)
            : await this.loadChangedMJRecords(entityMap, lastPushAt, contextUser, config.companyIntegration);

        if (changedRecords.length === 0) {
            console.log(`[IntegrationEngine] Push: no changes for ${entityMap.ExternalObjectName} since ${lastPushAt ?? 'beginning'}`);
            logger?.emit('sync.push.candidates', {
                externalObjectName: entityMap.ExternalObjectName,
                changedCount: 0,
                fullSync: config.fullSync,
                sinceLastPushAt: lastPushAt,
            });
            await this.createRunDetail(run, entityMap, this.emptyResult(), contextUser);
            return this.emptyResult();
        }

        console.log(`[IntegrationEngine] Push: ${changedRecords.length} changed records for ${entityMap.ExternalObjectName}`);
        logger?.emit('sync.push.candidates', {
            externalObjectName: entityMap.ExternalObjectName,
            changedCount: changedRecords.length,
            fullSync: config.fullSync,
            sinceLastPushAt: lastPushAt,
            firstFew: changedRecords.slice(0, 5).map(c => ({ recordID: c.RecordID, changeType: c.Type, changedAt: c.ChangedAt ?? null })),
        });

        const result: SyncResult = {
            Success: true, RecordsProcessed: 0, RecordsCreated: 0, RecordsUpdated: 0,
            RecordsDeleted: 0, RecordsErrored: 0, RecordsSkipped: 0, Errors: [],
        };

        // Get push-direction field maps (DestToSource or Both)
        const pushFieldMaps = SelectPushFieldMappings(fieldMaps);

        // If no field maps are configured for push, skip this entity entirely
        if (pushFieldMaps.length === 0) {
            console.log(`[IntegrationEngine] Push skipped for ${entityMap.ExternalObjectName}: no field maps with push direction`);
            return this.emptyResult();
        }

        // Watermark safety: the push watermark must never advance PAST a record that FAILED to
        // push, or the next incremental push (which filters ChangedAt > watermark, strictly) would
        // permanently exclude that record and silently drop the local change. We therefore clamp the
        // advance strictly BELOW the earliest-failing record's ChangedAt — tracked by VALUE, not
        // array position, because the dedup that produces changedRecords does not guarantee the
        // carried ChangedAt is monotonic with order. ISO-8601 ChangedAt strings compare correctly
        // lexicographically, matching the SQL `ChangedAt > '...'` filter in LoadChangedMJRecords.
        let firstErrorChangeAt: string | null = null; // min ChangedAt among failed pushes
        const successfulChangeAts: string[] = [];

        let recordsSinceBoundary = 0;
        for (const change of changedRecords) {
            // Push has no natural batch, so impose a fence boundary every MaxBatchSize records:
            // a reclaimed run must stop writing to the VENDOR promptly, not at end-of-map. The
            // check sits OUTSIDE the per-record try so RunOwnershipLostError propagates (the
            // per-record catch must never swallow it). A cross-process cancel trips the abort
            // signal, honored at the top of each iteration.
            if (recordsSinceBoundary === 0) await this.assertOwnershipAtBoundary();
            if (++recordsSinceBoundary >= this.MaxBatchSize) {
                recordsSinceBoundary = 0;
                if (onProgress) {
                    this.emitProgress(onProgress, entityMapIndex, totalEntityMaps, result.RecordsProcessed, changedRecords.length, {
                        EntityMapID: entityMap.ID,
                        EntityName: entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                        Phase: 'Push',
                        RecordsCreatedInCurrentMap: result.RecordsCreated,
                        RecordsUpdatedInCurrentMap: result.RecordsUpdated,
                        RecordsDeletedInCurrentMap: result.RecordsDeleted,
                        RecordsSkippedInCurrentMap: result.RecordsSkipped,
                        RecordsErroredInCurrentMap: result.RecordsErrored,
                    });
                }
            }
            if (_abortSignal?.aborted) break;
            result.RecordsProcessed++;
            try {
                await this.pushSingleRecord(change, config, entityMap, pushFieldMaps, result, contextUser, logger);
                if (change.ChangedAt) successfulChangeAts.push(change.ChangedAt);
            } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                result.RecordsErrored++;
                if (change.ChangedAt && (!firstErrorChangeAt || change.ChangedAt < firstErrorChangeAt)) {
                    firstErrorChangeAt = change.ChangedAt; // earliest failure gates the watermark
                }
                result.Errors.push({
                    ExternalID: change.RecordID,
                    ChangeType: change.Type as 'Create' | 'Update' | 'Delete' | 'Skip',
                    ErrorMessage: errMsg,
                    ErrorCode: 'CONNECTOR_ERROR',
                    Severity: 'Critical',
                    ExternalRecord: { ExternalID: change.RecordID, ObjectType: entityMap.ExternalObjectName, Fields: {} },
                });
            }
        }

        if (onProgress && result.RecordsProcessed > 0) {
            this.emitProgress(onProgress, entityMapIndex, totalEntityMaps, result.RecordsProcessed, changedRecords.length, {
                EntityMapID: entityMap.ID,
                EntityName: entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                Phase: 'Push',
                RecordsCreatedInCurrentMap: result.RecordsCreated,
                RecordsUpdatedInCurrentMap: result.RecordsUpdated,
                RecordsDeletedInCurrentMap: result.RecordsDeleted,
                RecordsSkippedInCurrentMap: result.RecordsSkipped,
                RecordsErroredInCurrentMap: result.RecordsErrored,
            });
        }

        // Advance only to the MAX successful ChangedAt that is strictly BEFORE the earliest failure,
        // so any failed record (and anything at/after its timestamp) is re-selected next pass. If the
        // earliest (or only) change failed, latestChangeAt stays null → the watermark is not advanced
        // at all, guaranteeing retry. A success sharing an identical ChangedAt with a failure is also
        // re-selected next pass (strict `>` keeps the watermark below that timestamp) — harmless, a
        // re-push of an unchanged record is idempotent via the existing record-map/dirty-flag path.
        let latestChangeAt: string | null = null;
        for (const at of successfulChangeAts) {
            if (firstErrorChangeAt && at >= firstErrorChangeAt) continue;
            if (!latestChangeAt || at > latestChangeAt) latestChangeAt = at;
        }

        // Update push watermark. ChangedAt reaches us at JavaScript Date precision (milliseconds) while the column holds
        // up to seven fractional digits, so a record changed at .2666667 sits ABOVE a watermark of .266 and would be
        // re-selected (and re-pushed) by the very next pass. Round the watermark UP to the next whole millisecond ONLY
        // when that rounded value remains strictly below `firstErrorChangeAt`: if a success sits 1 ms before a
        // millisecond-aligned failure (e.g. .2654 vs .2660 on PostgreSQL microsecond `now()`), rounding .265Z up to
        // .266Z would match the failure and `ChangedAt > watermark` would never retry it.
        if (latestChangeAt) {
            const parsed = new Date(latestChangeAt);
            let watermark = latestChangeAt;
            if (!Number.isNaN(parsed.getTime())) {
                const roundedUp = new Date(parsed.getTime() + 1).toISOString();
                if (!firstErrorChangeAt || roundedUp < firstErrorChangeAt) watermark = roundedUp;
            }
            await this.watermarkService.Update(entityMapID, watermark, contextUser, 'Push');
        }

        console.log(
            `[IntegrationEngine] Push complete for ${entityMap.ExternalObjectName}: ` +
            `${result.RecordsCreated} created, ${result.RecordsUpdated} updated, ` +
            `${result.RecordsDeleted} deleted, ${result.RecordsErrored} errored`
        );

        await this.createRunDetail(run, entityMap, result, contextUser);
        return result;
    }

    /** Loads MJ records changed since the last push watermark, excluding integration-engine changes. */
    private async loadChangedMJRecords(
        entityMap: ICompanyIntegrationEntityMap,
        lastPushAt: string | null,
        contextUser: UserInfo,
        companyIntegration?: MJCompanyIntegrationEntity
    ): Promise<Array<{ RecordID: string; Type: string; ChangedAt: string; Fields: Record<string, unknown> }>> {
        const rv = new RunView();

        // Query Record Changes for this entity since the last push
        let filter = `EntityID='${entityMap.EntityID}'`;
        if (lastPushAt) {
            filter += ` AND ChangedAt > '${lastPushAt}'`;
        }
        // Exclude changes made by the integration engine (System user or Peer Sync Source='Sync')
        filter += ` AND UserID != 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'`; // System user
        filter += ` AND (Source IS NULL OR Source <> 'Sync')`;
        filter += ` AND Type IN ('Create', 'Update', 'Delete')`;

        const result = await rv.RunView<{
            RecordID: string; Type: string; ChangedAt: string;
        }>({
            EntityName: 'MJ: Record Changes',
            ExtraFilter: filter,
            OrderBy: 'ChangedAt ASC',
            Fields: ['RecordID', 'Type', 'ChangedAt'],
            ResultType: 'simple',
        }, contextUser);

        if (!result.Success) return [];

        // Dedupe: keep only the latest change per RecordID.
        // RecordChange.RecordID format is "fieldName|value" or "f1|v1||f2|v2" for composites.
        // Normalize to just the value(s) so it matches CompanyIntegrationRecordMap.EntityRecordID.
        const latestByRecord = new Map<string, { RecordID: string; Type: string; ChangedAt: string; Fields: Record<string, unknown> }>();
        for (const r of result.Results) {
            const normalizedID = this.normalizeRecordChangeID(r.RecordID);
            // ChangedAt arrives as a Date from a 'simple' RunView; the push watermark is stored as text, and a Date
            // assigned to it serialises JSON-quoted ("…Z") — a value the next pass's `ChangedAt > '…'` filter can never
            // match, so every incremental push after the first selected nothing. Normalise to ISO text here.
            const changedAt: unknown = r.ChangedAt;
            latestByRecord.set(normalizedID, { ...r, RecordID: normalizedID, ChangedAt: changedAt instanceof Date ? changedAt.toISOString() : String(changedAt), Fields: {} });
        }

        // Load current field values for each changed record
        const md = this.ProviderToUse;
        const entityInfo = md.EntityByName(entityMap.Entity);
        if (!entityInfo) {
            throw new Error(`Cannot push ${entityMap.Entity}: entity not found in metadata.`);
        }
        // The normalized RecordID is the '|'-joined value(s) of EVERY key column — the shape the record
        // map stores — so it is parsed against all of the entity's PrimaryKeys. Pinning it to the first
        // key column (or a made-up `ID`) handed a composite key to one column as "v1|v2" and failed the load.
        const pkFields = entityInfo.PrimaryKeys;
        const instanceCode = companyIntegration?.InstanceCode?.trim() || null;
        const entityHasInstanceCol = (entityInfo.Fields ?? []).some(
            f => !f.IsVirtual && f.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        const instancePKIdx = pkFields.findIndex(
            pk => pk.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        const shouldScopeInstance = entityHasInstanceCol && (instanceCode !== null || instancePKIdx >= 0);

        const scopedChanges: Array<{ RecordID: string; Type: string; ChangedAt: string; Fields: Record<string, unknown> }> = [];
        for (const [recordID, change] of latestByRecord) {
            if (change.Type === 'Delete') {
                if (shouldScopeInstance) {
                    if (instancePKIdx >= 0) {
                        const parts = recordID.split('|');
                        const expectedPart = instanceCode ?? '';
                        if ((parts[instancePKIdx] ?? '') !== expectedPart) {
                            continue;
                        }
                    } else if (companyIntegration?.ID) {
                        const ownerCheck = await rv.RunView<{ ID: string }>({
                            EntityName: 'MJ: Company Integration Record Maps',
                            ExtraFilter: `CompanyIntegrationID='${EscapeSQLString(companyIntegration.ID)}' AND EntityID='${EscapeSQLString(entityMap.EntityID)}' AND EntityRecordID='${EscapeSQLString(recordID)}'`,
                            Fields: ['ID'],
                            MaxRows: 1,
                            SkipTotalRowCount: true,
                            ResultType: 'simple',
                            BypassCache: true,
                        }, contextUser);
                        if (!ownerCheck.Success || ownerCheck.Results.length === 0) {
                            continue;
                        }
                    }
                }
                scopedChanges.push(change);
                continue;
            }
            try {
                const entity = await md.GetEntityObject(entityMap.Entity, contextUser);
                const loaded = await entity.InnerLoad(this.buildEntityPrimaryKey(recordID, pkFields));
                if (loaded) {
                    if (shouldScopeInstance) {
                        const rawVal = entity.Get(INSTANCE_CODE_COLUMN);
                        const rowInstance = rawVal == null ? null : (String(rawVal).trim() || null);
                        if (rowInstance !== instanceCode) {
                            continue;
                        }
                    }
                    change.Fields = entity.GetAll();
                }
            } catch {
                // Record may have been deleted between change detection and load
            }
            scopedChanges.push(change);
        }

        return scopedChanges;
    }

    /**
     * Loads ALL records from an MJ entity for full push sync.
     * For each record, checks the record map to determine if it's a Create (no external ID)
     * or Update (has external ID) in the external system.
     */
    private async loadAllMJRecords(
        entityMap: ICompanyIntegrationEntityMap,
        companyIntegration: MJCompanyIntegrationEntity,
        contextUser: UserInfo
    ): Promise<Array<{ RecordID: string; Type: string; ChangedAt: string; Fields: Record<string, unknown> }>> {
        const rv = new RunView();

        // Load all records from the MJ entity. OOM SAFETY VALVE: a full push materializes every row of
        // the MJ entity in RAM. Past a generous ceiling, fail LOUD + actionable (caught by the per-map
        // error path → other maps continue) rather than risk an OOM that kills the whole run. A genuine
        // full push of a multi-million-row entity should use incremental push or raise the limit; we do
        // NOT silently partial-push (that would advance the watermark past unsent rows → dropped data).
        // NOTE: a true streaming/keyset push refactor is the proper long-term fix; this guard makes the
        // failure mode safe in the meantime without touching the delicate push-watermark clamp logic.
        const md = this.ProviderToUse;
        const entityInfo = md.EntityByName(entityMap.Entity);
        if (!entityInfo) {
            throw new Error(`Cannot push ${entityMap.Entity}: entity not found in metadata.`);
        }
        const instanceCode = companyIntegration.InstanceCode?.trim() || null;
        const entityHasInstanceCol = (entityInfo.Fields ?? []).some(
            f => !f.IsVirtual && f.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        const hasInstancePK = entityInfo.PrimaryKeys.some(
            pk => pk.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        let instanceFilter: string | undefined;
        if (entityHasInstanceCol && instanceCode !== null) {
            instanceFilter = `${INSTANCE_CODE_COLUMN}='${EscapeSQLString(instanceCode)}'`;
        } else if (entityHasInstanceCol && hasInstancePK) {
            instanceFilter = `${INSTANCE_CODE_COLUMN} IS NULL`;
        }

        const allResult = await rv.RunView<Record<string, unknown>>({
            EntityName: entityMap.Entity,
            ExtraFilter: instanceFilter,
            ResultType: 'simple',
            MaxRows: FULL_PUSH_MAX_RECORDS + 1,   // +1 so we can detect "exceeded" vs "exactly at cap"
        }, contextUser);

        if (!allResult.Success || allResult.Results.length === 0) return [];
        if (allResult.Results.length > FULL_PUSH_MAX_RECORDS) {
            throw new Error(
                `Full push of '${entityMap.Entity}' exceeds the in-memory safety limit of ` +
                `${FULL_PUSH_MAX_RECORDS.toLocaleString()} records. A full push loads every row into memory; ` +
                `use incremental push (set a push watermark) or raise MJ_INTEGRATION_FULL_PUSH_MAX_RECORDS. ` +
                `Refusing to partial-push (that would advance the watermark past unsent rows and drop data).`
            );
        }

        // Load existing record maps to know which records already exist externally.
        // Paged: an unpaged read is silently capped at the entity's UserViewMaxRows (1000 by
        // default), and a truncated map here makes already-synced records look brand new — so
        // the push would re-CREATE them externally as duplicates.
        // Streamed per page into the lookup this path actually uses (MJ record id → external id)
        // rather than materialising every row object first — see loadAllRecordMaps' STREAMING note.
        const existingMaps = new Map<string, string>();
        const allMaps = await this.loadAllRecordMaps(
            companyIntegration.ID, entityMap.EntityID, contextUser,
            page => { for (const m of page) existingMaps.set(m.EntityRecordID, m.ExternalSystemRecordID); },
        );
        if (!allMaps.Complete) {
            // Refuse rather than push a partial picture: with an incomplete map, every unmapped
            // record reads as "not yet in the external system" and gets created a second time.
            throw new Error(
                `Cannot push ${entityMap.Entity}: failed to load the existing record map ` +
                `(${allMaps.Error ?? 'unknown error'}). Refusing to push — an incomplete map would ` +
                `re-create already-synced records as duplicates in the external system.`
            );
        }

        const pkFields = entityInfo.PrimaryKeys;

        const now = new Date().toISOString();
        return allResult.Results.map(record => {
            // '|'-joined across EVERY key column — the shape EntityRecordID is stored in — so the
            // existingMaps lookup (Create vs Update) matches a composite key, not just its first column.
            const recordID = this.composeEntityRecordID(record, pkFields);
            return {
                RecordID: recordID,
                Type: existingMaps.has(recordID) ? 'Update' : 'Create',
                ChangedAt: now,
                Fields: record,
            };
        });
    }

    /** Pushes a single changed MJ record to the external system. */
    private async pushSingleRecord(
        change: { RecordID: string; Type: string; ChangedAt: string; Fields: Record<string, unknown> },
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        pushFieldMaps: ThreeWayFieldMapping[],
        result: SyncResult,
        contextUser: UserInfo,
        logger?: SyncLogger
    ): Promise<void> {
        // Reverse-map MJ fields to external fields
        const readField = CreateMJFieldReader(change.Fields);
        const externalAttributes: Record<string, unknown> = {};
        for (const fm of pushFieldMaps) {
            const mjValue = readField(fm.DestinationFieldName);
            if (mjValue !== undefined && mjValue !== null) {
                externalAttributes[fm.SourceFieldName] = mjValue;
            }
        }

        // Look up the ExternalID from the record map
        const rv = new RunView();
        const mapResult = await rv.RunView<{ ExternalSystemRecordID: string }>({
            EntityName: 'MJ: Company Integration Record Maps',
            ExtraFilter:
                `EntityRecordID='${EscapeSQLString(change.RecordID)}' ` +
                `AND CompanyIntegrationID='${EscapeSQLString(String(config.companyIntegration.ID))}' ` +
                `AND EntityID='${EscapeSQLString(entityMap.EntityID)}'`,
            Fields: ['ExternalSystemRecordID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true, // write-back targets the committed external-id mapping
        }, contextUser);

        if (!mapResult.Success) {
            throw new Error(
                `RECORD_MAP_UNREADABLE: could not read the record map for ${entityMap.Entity} ${change.RecordID}: ` +
                `${mapResult.ErrorMessage ?? 'unknown error'}`
            );
        }

        const externalID = mapResult.Results.length > 0
            ? mapResult.Results[0].ExternalSystemRecordID
            : null;

        // Nothing to create — all field values were null/undefined. Skip instead of erroring. A record the vendor
        // already has goes on to the merge, because clearing its last populated field is a change to send.
        if (change.Type !== 'Delete' && !externalID && Object.keys(externalAttributes).length === 0) {
            result.RecordsSkipped++;
            return;
        }

        const crudBase = {
            CompanyIntegration: config.companyIntegration,
            ObjectName: entityMap.ExternalObjectName,
            ContextUser: contextUser,
        };

        if (change.Type === 'Delete' && (!externalID || !config.connector.SupportsDelete)) {
            // Nothing can be deleted at the vendor: the record was never pushed (no record map) or the connector has no
            // delete. Routing the Delete into the create/update branches with no attributes made the connector refuse it on
            // EVERY incremental pass (errored, watermark held), permanently stalling the push for the whole entity map.
            // A delete that cannot be performed is a documented skip (like a 403), and the watermark may advance past it.
            const why = !externalID
                ? 'the record was never pushed (no record map), so there is nothing to delete at the vendor'
                : 'the connector does not support delete';
            this.warnPushSkip(logger, entityMap, 'delete', why, { recordID: change.RecordID });
            result.RecordsSkipped++;
            return;
        }

        if (change.Type === 'Delete' && externalID && config.connector.SupportsDelete) {
            await this.rateLimit(config);
            const delResult = await config.connector.DeleteRecord({ ...crudBase, ExternalID: externalID });
            this.reportRateForCrud(config, delResult);
            if (!delResult.Success) {
                if (delResult.StatusCode === 403) {
                    console.warn(`[IntegrationEngine] Skipping delete — ${delResult.ErrorMessage}`);
                    this.warnPushSkip(logger, entityMap, 'delete', delResult.ErrorMessage ?? 'forbidden (403)', { statusCode: 403, recordID: change.RecordID });
                    result.RecordsSkipped++;
                    return;
                }
                throw new Error(delResult.ErrorMessage ?? 'Delete failed');
            }
            result.RecordsDeleted++;
        } else if (externalID) {
            // Pull-first 3-way combine: snapshot = common ancestor, MJ = ours, external = theirs.
            // Merge non-overlapping field changes; a same-field-both-sides change is a true conflict
            // resolved per the entity map's ConflictResolution policy. Safe fallbacks throughout:
            // no snapshot / no GetRecord / fetch failure → push every value MJ has (last write
            // wins, see CollectUnmergedAttributes). Never throws, never blocks the push on infrastructure.
            const combine = await this.computePushCombine(
                change, config, entityMap, pushFieldMaps, externalID, contextUser, logger
            );
            if (combine.action === 'skip') {
                result.RecordsSkipped++;
                return;
            }
            if (Object.keys(combine.attributes).length === 0) {
                // After the merge there is nothing for MJ to push (external already had our change,
                // or external-wins took every conflicting field). Not an error.
                result.RecordsSkipped++;
                return;
            }
            await this.rateLimit(config);
            const updResult = await config.connector.UpdateRecord({
                ...crudBase, ExternalID: externalID, Attributes: combine.attributes,
            });
            this.reportRateForCrud(config, updResult);
            if (!updResult.Success) {
                if (updResult.StatusCode === 403) {
                    console.warn(`[IntegrationEngine] Skipping update — ${updResult.ErrorMessage}`);
                    this.warnPushSkip(logger, entityMap, 'update', updResult.ErrorMessage ?? 'forbidden (403)', { statusCode: 403, recordID: change.RecordID });
                    result.RecordsSkipped++;
                    return;
                }
                throw new Error(updResult.ErrorMessage ?? 'Update failed');
            }
            result.RecordsUpdated++;
        } else if (config.connector.SupportsCreate) {
            // Create new external record
            await this.rateLimit(config);
            const createResult = await config.connector.CreateRecord({
                ...crudBase, Attributes: externalAttributes,
            });
            this.reportRateForCrud(config, createResult);
            if (!createResult.Success) {
                if (createResult.StatusCode === 403) {
                    console.warn(`[IntegrationEngine] Skipping create — ${createResult.ErrorMessage}`);
                    this.warnPushSkip(logger, entityMap, 'create', createResult.ErrorMessage ?? 'forbidden (403)', { statusCode: 403, recordID: change.RecordID });
                    result.RecordsSkipped++;
                    return;
                }
                throw new Error(createResult.ErrorMessage ?? 'Create failed');
            }
            // Persist the new external ID so future syncs update instead of re-creating
            if (createResult.ExternalID) {
                await this.saveRecordMap(
                    config.companyIntegration.ID as string,
                    createResult.ExternalID,
                    entityMap.EntityID,
                    change.RecordID,
                    contextUser,
                    'Adopted' // the MJ row existed before this push mapped it
                );
                result.RecordsCreated++;
            } else {
                // Create succeeded but the connector returned NO ExternalID, so we cannot write a record map.
                // Counting this as a clean create is a trap: the next sync sees the MJ record as still-unmapped
                // and CREATES IT AGAIN externally — unbounded duplicates on every run. Surface it loudly and
                // count it errored (not created) so the duplicate risk is visible, never silent.
                this.warnPushSkip(logger, entityMap, 'create',
                    'create succeeded but the connector returned no ExternalID — no record map written; future syncs would duplicate this record. The connector must return CRUDResult.ExternalID on create.',
                    { recordID: change.RecordID });
                result.RecordsErrored++;
            }
        } else {
            // A changed MJ record with no external counterpart, but the connector can't create it —
            // silently dropping the change would lose it, so surface it.
            this.warnPushSkip(logger, entityMap, 'create',
                'connector does not support create; a new MJ record with no external counterpart was not pushed',
                { recordID: change.RecordID });
            result.RecordsSkipped++;
        }
    }

    /**
     * Surface a SKIPPED push (forbidden write / unsupported op) as a structured SyncWarning so a
     * change that was NOT written to the external system is visible over GraphQL — not just a
     * console.warn + a silent RecordsSkipped bump. Mirrors the read-side silent-fail surfacing
     * (plan.md §8 "things go right, and when they don't it's loud" — applied to the write path).
     */
    private warnPushSkip(
        logger: SyncLogger | undefined,
        entityMap: ICompanyIntegrationEntityMap,
        operation: string,
        message: string,
        data?: Record<string, unknown>,
    ): void {
        logger?.warning(
            entityMap.ExternalObjectName ?? entityMap.ID,
            'PUSH_SKIPPED',
            `Push ${operation} skipped — the change was NOT written to the external system: ${message}`,
            { operation, ...data },
        );
    }

    /**
     * Pull-first 3-way combine for bidirectional push. Snapshot (last-synced external state) is
     * the common ancestor; MJ-current is "ours"; the re-fetched external record is "theirs".
     *  - field only WE changed   → push our value
     *  - field only THEY changed → leave it (don't push; next pull brings it into MJ)
     *  - both changed, same value → converged, skip
     *  - both changed, different  → true conflict → ConflictResolution policy
     *  - push-only field          → MJ owns it: push our value whatever the policy
     * Returns the attribute subset MJ should actually push. Safe fallbacks: no snapshot / no
     * GetRecord support / fetch failure → {@link CollectUnmergedAttributes}. Never throws.
     */
    private async computePushCombine(
        change: { RecordID: string; Fields: Record<string, unknown> },
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        pushFieldMaps: ThreeWayFieldMapping[],
        externalID: string,
        contextUser: UserInfo,
        logger?: SyncLogger
    ): Promise<{ action: 'proceed' | 'skip'; attributes: Record<string, unknown> }> {
        const snapRaw = change.Fields['__mj_integration_LastSyncedSnapshot'];
        let base: Record<string, unknown> | null = null;
        if (typeof snapRaw === 'string' && snapRaw.length > 0) {
            try { base = JSON.parse(snapRaw) as Record<string, unknown> | null; } catch { /* unreadable: same as no snapshot */ }
        }
        const unmerged = { action: 'proceed' as const, attributes: CollectUnmergedAttributes(change.Fields, pushFieldMaps, base) };
        if (!base || !config.connector.SupportsGet) return unmerged;

        let ext: ExternalRecord | null;
        try {
            await this.rateLimit(config);
            ext = await config.connector.GetRecord({
                CompanyIntegration: config.companyIntegration,
                ObjectName: entityMap.ExternalObjectName,
                ExternalID: externalID,
                ContextUser: contextUser,
            });
        } catch {
            return unmerged; // re-fetch failed → don't block push
        }
        if (!ext) return unmerged;

        const policy = (entityMap.ConflictResolution as string) || 'DestWins';
        // MostRecent is a per-record decision: compare the MJ row's last update against the
        // external record's ModifiedAt once, up front. null = indeterminate (a timestamp is
        // missing/unparseable) → the conflict falls back to DestWins so it's never dropped.
        const mostRecentWinner = policy === 'MostRecent' ? this.resolveMostRecentWinner(change.Fields, ext) : null;
        // A mapped field the row does not carry is unknown, not cleared.
        const readField = CreateMJFieldReader(change.Fields);
        const mergeResult = ComputeThreeWayFieldMerge({
            Base: base,
            Ours: change.Fields,
            Theirs: ext.Fields,
            FieldMappings: pushFieldMaps.filter(fm => readField(fm.DestinationFieldName) !== undefined),
            ConflictResolution: policy,
            MostRecentWinner: mostRecentWinner,
            OutputKeyMode: 'source',
        });

        if (mergeResult.ConflictFields.length > 0) {
            logger?.emit('sync.record.conflict', {
                entity: entityMap.Entity,
                externalId: externalID,
                mjRecordId: change.RecordID,
                conflictFields: mergeResult.ConflictFields,
                policy,
                resolution: mergeResult.ResolutionSummary ?? 'mj-wins',
            });
            if (mergeResult.ManualConflict) {
                await this.markConflictOnMJRecord(change.RecordID, entityMap, mergeResult.ConflictFields, contextUser, logger);
                return { action: 'skip', attributes: {} };
            }
        }
        return { action: mergeResult.Action, attributes: mergeResult.MergedFields };
    }

    /** Loose value equality for conflict comparison across JSON/string/number/bool/null shapes. */
    private valuesEqual(a: unknown, b: unknown): boolean {
        return ValuesEqual(a, b);
    }

    /**
     * MostRecent conflict resolution: compares the MJ row's last-update time
     * (`__mj_UpdatedAt`) against the external record's `ModifiedAt`. Record-level recency
     * (most sources don't expose per-field timestamps), so the caller computes it once
     * and applies it to every conflicting field. Returns null when a timestamp is
     * missing/unparseable → caller falls back to DestWins (a conflict is never dropped).
     */
    private resolveMostRecentWinner(mjFields: Record<string, unknown>, ext: ExternalRecord): RecencyWinner | null {
        return mostRecentWinner(mjFields['__mj_UpdatedAt'], ext.ModifiedAt);
    }

    /** Marks an MJ mirror record in-conflict (Manual resolution) via its standard sync columns. Best-effort. */
    private async markConflictOnMJRecord(
        mjRecordID: string,
        entityMap: ICompanyIntegrationEntityMap,
        conflictFields: string[],
        contextUser: UserInfo,
        logger?: SyncLogger
    ): Promise<void> {
        try {
            const md = this.ProviderToUse;
            const entity = await md.GetEntityObject(entityMap.Entity, contextUser);
            const entityInfo = md.EntityByName(entityMap.Entity);
            const pkFields = entityInfo?.PrimaryKeys ?? [];
            const loaded = await entity.InnerLoad(this.buildEntityPrimaryKey(mjRecordID, pkFields));
            if (!loaded) return;
            const fields = entity.Fields ?? [];
            const hasField = (n: string) => fields.some(f => f.Name === n);
            if (hasField('__mj_integration_SyncStatus')) entity.Set('__mj_integration_SyncStatus', 'Conflict');
            if (hasField('__mj_integration_SyncMessage')) {
                entity.Set('__mj_integration_SyncMessage', `Bidirectional conflict: external changed ${conflictFields.join(', ')} since last sync; awaiting manual resolution.`);
            }
            // Surface a failed conflict-mark: the engine thinks the row is quarantined, but without the
            // marker the operator has no signal. A silent failure here leaves the record in limbo.
            const ok = await entity.Save(this.syncSaveOptions);
            if (!ok) {
                logger?.warning(
                    entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                    'CONFLICT_MARK_FAILED',
                    `Could not mark MJ record ${mjRecordID} in-conflict: ${entity.LatestResult?.CompleteMessage ?? 'Save() returned false'}`,
                    { mjRecordID, conflictFields },
                );
            }
        } catch (markErr) {
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                'CONFLICT_MARK_FAILED',
                `Could not mark MJ record ${mjRecordID} in-conflict: ${markErr instanceof Error ? markErr.message : String(markErr)}`,
                { mjRecordID, conflictFields },
            );
        }
    }

    /**
     * Full-sync orphan detection: finds MJ records that have a record map entry
     * but were NOT returned by the external system during this full pull.
     * These records were deleted externally and should be removed from MJ.
     */
    private async deleteOrphanedRecords(
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        fetchedExternalIDs: Set<string>,
        result: SyncResult,
        contextUser: UserInfo,
        logger?: SyncLogger,
        entityMapIndex = 0,
        totalEntityMaps = 1,
        onProgress?: OnProgressCallback
    ): Promise<void> {
        // Paged: an unpaged read is silently capped at the entity's UserViewMaxRows (1000 by
        // default). A tenant with 5,000 orphans would clear 1,000 per run and the operator would
        // see a clean run every time — the truncation was invisible, which is the actual bug.
        //
        // Streamed: the orphan test is per row and needs nothing from the rows that pass it, so each
        // page is filtered and dropped. What stays resident is the ORPHANS — normally a handful —
        // instead of every mapping the entity has (see loadAllRecordMaps' STREAMING note).
        const orphans: Array<RecordMapRow> = [];
        const allMaps = await this.loadAllRecordMaps(
            companyIntegration.ID, entityMap.EntityID, contextUser,
            page => {
                for (const m of page) {
                    if (!fetchedExternalIDs.has(m.ExternalSystemRecordID)) orphans.push(m);
                }
            },
        );

        if (!allMaps.Complete) {
            // Deleting against a partial map is the dangerous direction: rows we simply failed to
            // read are indistinguishable from rows the external system dropped. Skip the sweep and
            // say so, rather than archiving live records on incomplete evidence.
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'ORPHAN_SWEEP_SKIPPED',
                `Delete-detection was skipped for ${entityMap.Entity}: the record map could not be read completely ` +
                `(${allMaps.Error ?? 'unknown error'}) after ${allMaps.RowsRead} row(s). No records were deleted. ` +
                `Deleting on a partial map would archive live records.`,
                { rowsRead: allMaps.RowsRead },
            );
            return;
        }

        if (orphans.length === 0) return;

        // The sweep is a DELETE PATH and must answer to the same policy as every other delete.
        // It used to call entity.Delete() unconditionally — its own warning text promised
        // "archived/deleted" while the code only ever deleted, so a map configured SoftDelete
        // (or DoNothing) had its rows physically removed by full syncs. DoNothing short-circuits
        // the whole sweep: the policy says external deletions never touch MJ rows, and saying so
        // once beats detecting the same "orphans" forever.
        if (entityMap.DeleteBehavior === 'DoNothing') {
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'ORPHANS_POLICY_SKIPPED',
                `${orphans.length} record(s) exist in MJ but were not returned by the external system on this ` +
                `full sync. This map's DeleteBehavior is 'DoNothing', so none were touched.`,
                { orphanCount: orphans.length },
            );
            return;
        }

        console.log(`[IntegrationEngine] Orphan detection for ${entityMap.ExternalObjectName}: ${orphans.length} records in MJ not found in external system`);
        // Surface delete-detection in the structured stream (previously console-only). The orphan
        // COUNT is already in the run counts via RecordsDeleted, but a dedicated warning makes a
        // large/unexpected count visible over GraphQL — the early signal of an incomplete upstream
        // fetch silently archiving live records.
        logger?.warning(
            entityMap.ExternalObjectName ?? entityMap.ID,
            'ORPHANS_DETECTED',
            `${orphans.length} record(s) exist in MJ but were not returned by the external system on this full sync — ` +
            `they will be ${entityMap.DeleteBehavior === 'SoftDelete' ? 'archived (SoftDelete)' : 'deleted'} and their record-map rows pruned (delete-detection). ` +
            `A large or unexpected count can indicate an incomplete upstream fetch, so review before trusting the deletions.`,
            { orphanCount: orphans.length },
        );

        const md = this.ProviderToUse;
        const entityInfo = md.EntityByName(entityMap.Entity);
        const pkFields = entityInfo?.PrimaryKeys ?? [];

        let orphansProcessed = 0;
        for (const orphan of orphans) {
            try {
                const entity = await md.GetEntityObject(entityMap.Entity, contextUser);
                const loaded = await entity.InnerLoad(this.buildEntityPrimaryKey(orphan.EntityRecordID, pkFields));
                if (!loaded) {
                    console.log(`[IntegrationEngine] Orphan ${orphan.EntityRecordID} already deleted from MJ`);
                    // The map row outlived its record. Nothing anywhere else deletes record-map
                    // rows, so without this the same "orphan" is re-detected on EVERY subsequent
                    // full sync and ORPHANS_DETECTED becomes a cumulative counter of history
                    // rather than a signal about THIS run — observed live as a count that only
                    // ever grew, sync after sync.
                    await this.deleteRecordMapRow(orphan.ID, contextUser);
                    continue;
                }
                // #3528 — a row the integration ADOPTED (it existed before the sync matched it) is never
                // hard-deleted: a source deletion is no proof it may go. It is archived when the entity can
                // be archived, else left alone with a warning.
                const adopted = orphan.Origin === 'Adopted';
                if (entityMap.DeleteBehavior === 'SoftDelete' || adopted) {
                    // The MAP row goes once archived — the mapping's job is done, and keeping it would
                    // re-detect this orphan forever. A refused archive keeps both row and map.
                    const outcome = await this.archiveRecord(entity, entityMap, logger);
                    if (outcome === 'archived') {
                        result.RecordsDeleted++;
                        await this.deleteRecordMapRow(orphan.ID, contextUser);
                        console.log(`[IntegrationEngine] Archived orphan ${entityMap.Entity} ${orphan.EntityRecordID} (external ${orphan.ExternalSystemRecordID} no longer exists)`);
                    } else if (outcome === 'refused') {
                        result.RecordsSkipped++;
                        if (adopted && entityMap.DeleteBehavior === 'HardDelete') {
                            logger?.warning(
                                entityMap.ExternalObjectName ?? entityMap.ID,
                                'ADOPTED_ROW_KEPT',
                                `${entityMap.Entity} ${orphan.EntityRecordID} was not created by this integration (it was matched to an existing row), ` +
                                `so it is not hard-deleted, and the entity has no tombstone columns to archive it.`,
                                { entityRecordID: orphan.EntityRecordID, externalID: orphan.ExternalSystemRecordID },
                            );
                        }
                    } else {
                        const reason = entity.LatestResult?.CompleteMessage ?? 'unknown reason';
                        console.warn(`[IntegrationEngine] Orphan archive blocked for ${entityMap.Entity} ${orphan.EntityRecordID} — ${reason}`);
                    }
                    continue;
                }
                const deleted = await entity.Delete(this.syncDeleteOptions);
                if (deleted) {
                    result.RecordsDeleted++;
                    await this.deleteRecordMapRow(orphan.ID, contextUser);
                    console.log(`[IntegrationEngine] Deleted orphan ${entityMap.Entity} ${orphan.EntityRecordID} (external ${orphan.ExternalSystemRecordID} no longer exists)`);
                } else {
                    const reason = entity.LatestResult?.CompleteMessage ?? 'unknown reason';
                    console.warn(`[IntegrationEngine] Orphan delete blocked for ${entityMap.Entity} ${orphan.EntityRecordID} — ${reason}`);
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                console.warn(`[IntegrationEngine] Orphan delete failed for ${entityMap.Entity} ${orphan.EntityRecordID}: ${msg}`);
            }
            orphansProcessed++;
            if (onProgress && (orphansProcessed % this.MaxBatchSize === 0 || orphansProcessed === orphans.length)) {
                this.emitProgress(onProgress, entityMapIndex, totalEntityMaps, result.RecordsProcessed, result.RecordsProcessed, {
                    EntityMapID: entityMap.ID,
                    EntityName: entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                    Phase: 'Pull',
                    RecordsCreatedInCurrentMap: result.RecordsCreated,
                    RecordsUpdatedInCurrentMap: result.RecordsUpdated,
                    RecordsDeletedInCurrentMap: result.RecordsDeleted,
                    RecordsSkippedInCurrentMap: result.RecordsSkipped,
                    RecordsErroredInCurrentMap: result.RecordsErrored,
                });
            }
        }
    }

    /**
     * Removes one 'MJ: Company Integration Record Maps' row after delete-detection has handled
     * its orphan (deleted, archived, or found already gone). A failure here is logged and
     * swallowed: the orphan itself was handled, and the worst consequence of a surviving map
     * row is one redundant re-detection on the next full sync.
     */
    private async deleteRecordMapRow(mapRowID: string, contextUser: UserInfo, inWriteGroup = false): Promise<void> {
        try {
            const md = this.ProviderToUse;
            const mapRow = await md.GetEntityObject('MJ: Company Integration Record Maps', contextUser);
            const loaded = await mapRow.InnerLoad(CompositeKey.FromID(mapRowID));
            if (!loaded) return;
            // From the apply pass, the prune commits or rolls back with the row delete it follows.
            if (inWriteGroup) this.enrolInWriteGroup(mapRow);
            const ok = await mapRow.Delete();
            if (!ok) {
                console.warn(`[IntegrationEngine] Record-map prune blocked for ${mapRowID} — ${mapRow.LatestResult?.CompleteMessage ?? 'unknown reason'}`);
            }
        } catch (err) {
            console.warn(`[IntegrationEngine] Record-map prune failed for ${mapRowID}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /**
     * Strips field-name prefixes from a RecordChange.RecordID to get the raw entity record ID.
     * "hs_object_id|465950833372" → "465950833372"
     * "contact_id|123||deal_id|456" → "123|456"
     */
    private normalizeRecordChangeID(recordID: string): string {
        return recordID
            .split('||')
            .map(part => { const i = part.indexOf('|'); return i >= 0 ? part.substring(i + 1) : part; })
            .join('|');
    }


    /** Returns an empty SyncResult. */
    private emptyResult(): SyncResult {
        return {
            Success: true, RecordsProcessed: 0, RecordsCreated: 0, RecordsUpdated: 0,
            RecordsDeleted: 0, RecordsErrored: 0, RecordsSkipped: 0, Errors: [],
        };
    }

    /**
     * Applies one progress event to the run context's aggregator, refreshes the snapshot,
     * and persists it (throttled or forced) through RunOwnershipService.
     */
    private applyRunProgress(runCtx: EngineRunContext, progress: SyncProgress, forceWrite = false): void {
        runCtx.progressAggregator.Apply(progress);
        runCtx.progressAggregator.WriteInto(runCtx.progressSnapshot);
        void runCtx.ownership?.WriteProgress(JSON.stringify(runCtx.progressSnapshot), 5_000, forceWrite);
    }

    /**
     * Records internal map lifecycle progress directly against the active run context
     * without emitting redundant ticks to external onProgress callbacks.
     */
    private recordInternalProgress(progress: SyncProgress, forceWrite = false): void {
        const runCtx = this.currentRunContext;
        if (!runCtx) return;
        this.applyRunProgress(runCtx, progress, forceWrite);
    }

    /**
     * Emits a progress update via the callback.
     */
    private emitProgress(
        onProgress: OnProgressCallback,
        entityMapIndex: number,
        totalEntityMaps: number,
        processedInMap: number,
        totalInMap: number,
        details?: Partial<SyncProgress>
    ): void {
        const mapProgress = totalEntityMaps > 0 ? entityMapIndex / totalEntityMaps : 0;
        const inMapProgress = totalInMap > 0
            ? Math.min(1, processedInMap / totalInMap)
            : (details?.MapCompleted ? 1 : 0);
        const overallPercent = Math.round((mapProgress + inMapProgress / Math.max(1, totalEntityMaps)) * 100);

        const progress: SyncProgress = {
            ...details,
            EntityMapIndex: entityMapIndex,
            TotalEntityMaps: totalEntityMaps,
            RecordsProcessedInCurrentMap: processedInMap,
            TotalRecordsInCurrentMap: totalInMap,
            PercentComplete: Math.min(overallPercent, 100),
        };
        onProgress(progress);
    }

    /**
     * Loads active field maps for a given entity map.
     *
     * @throws FIELD_MAPS_UNREADABLE when the read fails. An empty answer would read as a map that
     *   HAS no field maps, which the pull path skips as a configuration error and the push path
     *   skips as having nothing to push: a transient read failure must not be reported as either.
     */
    private async loadFieldMaps(
        entityMapID: string,
        contextUser: UserInfo
    ): Promise<ICompanyIntegrationFieldMap[]> {
        const rv = new RunView();
        const result = await rv.RunView<ICompanyIntegrationFieldMap>({
            EntityName: 'MJ: Company Integration Field Maps',
            ExtraFilter: `EntityMapID='${EscapeSQLString(entityMapID)}' AND Status='Active'`,
            OrderBy: 'Priority ASC',
            ResultType: 'entity_object',
            BypassCache: true, // field maps drive value mapping; a sync must see freshly-applied maps
        }, contextUser);

        if (!result.Success) {
            throw new Error(
                `FIELD_MAPS_UNREADABLE: could not read the field maps of entity map ${entityMapID}: ` +
                `${result.ErrorMessage ?? 'unknown error'}`
            );
        }
        return result.Results;
    }

    /** Parses the entity map's Configuration JSON (best-effort) for engine-side feature toggles. */
    private parseEntityMapConfig(entityMap: ICompanyIntegrationEntityMap): EntityMapConfig | null {
        const raw = entityMap.Configuration;
        if (!raw) return null;
        try {
            const parsed: unknown = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as EntityMapConfig : null;
        } catch { return null; }
    }

    /** The entity map's record filter (`Configuration.recordFilter`); throws when it is malformed. */
    private resolveRecordFilter(entityMap: ICompanyIntegrationEntityMap): RecordFilterCondition[] {
        const parsed = ParseRecordFilter(this.parseEntityMapConfig(entityMap));
        if (parsed.Problems.length > 0) {
            throw new Error(`Entity map ${entityMap.ExternalObjectName} → ${entityMap.Entity}: ${parsed.Problems.join(' ')}`);
        }
        return parsed.Conditions;
    }

    /**
     * The destination fields to resolve from external to MJ ids (`Configuration.resolveReferences`),
     * each with the entity it points at (ID for the record-map read, name for error messages, both
     * looked up here once per map rather than per unresolved row). Throws when a field is not a foreign key on the target entity:
     * without a related entity there is no record map to resolve through.
     */
    private resolveReferenceFields(entityMap: ICompanyIntegrationEntityMap): ReferenceField[] {
        const fields = ParseReferenceFields(this.parseEntityMapConfig(entityMap));
        if (fields.length === 0) return [];
        const entityInfo = this.ProviderToUse.EntityByName(entityMap.Entity);
        if (!entityInfo) throw new Error(`Entity map ${entityMap.ExternalObjectName}: entity ${entityMap.Entity} not found in metadata.`);
        return fields.map(name => {
            const field = entityInfo.Fields.find(f => f.Name.toLowerCase() === name.toLowerCase());
            if (!field?.RelatedEntityID) {
                throw new Error(`Entity map ${entityMap.ExternalObjectName}: resolveReferences names ${name}, which is not a foreign key on ${entityMap.Entity}.`);
            }
            const relatedEntityName = field.RelatedEntity || this.ProviderToUse.EntityByID(field.RelatedEntityID)?.Name || 'parent';
            return { Field: field.Name, RelatedEntityID: field.RelatedEntityID, RelatedEntityName: relatedEntityName };
        });
    }

    /** Drops the source records the map's filter excludes; each one counts as skipped. */
    private applyRecordFilter(
        records: ExternalRecord[],
        conditions: readonly RecordFilterCondition[],
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        logger?: SyncLogger,
    ): ExternalRecord[] {
        const filtered = ApplyRecordFilter(records, conditions);
        if (filtered.Excluded > 0) {
            result.RecordsProcessed += filtered.Excluded;
            result.RecordsSkipped += filtered.Excluded;
            logger?.emit('sync.entity-map.filtered', {
                externalObjectName: entityMap.ExternalObjectName,
                excluded: filtered.Excluded,
                kept: filtered.Kept.length,
            });
        }
        return filtered.Kept;
    }

    /**
     * Swaps each configured reference's external id for the parent's MJ id, through this connection's
     * record maps. A record whose parent has no record map is reported as an error and not written.
     */
    private async resolveReferences(
        mapped: MappedRecord[],
        references: readonly ReferenceField[],
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo,
        logger?: SyncLogger,
    ): Promise<MappedRecord[]> {
        if (references.length === 0 || mapped.length === 0) return mapped;
        const lookups = await this.runWriteForMap(entityMap.ID, () =>
            LoadReferenceLookups(this.ProviderToUse, config.companyIntegration.ID, references, mapped, contextUser));
        const resolution = ApplyResolvedReferences(mapped, references.map(r => r.Field), lookups);
        for (const miss of resolution.Unresolved) {
            const parentName = references.find(r => r.Field === miss.Field)?.RelatedEntityName ?? 'parent';
            const message = DescribeUnresolvedReference(miss, parentName);
            result.RecordsProcessed++;
            result.RecordsErrored++;
            result.Errors.push({
                ExternalID: miss.Record.ExternalRecord.ExternalID,
                ChangeType: miss.Record.ChangeType,
                ErrorMessage: message,
                ErrorCode: 'MATCH_RESOLUTION_ERROR',
                Severity: 'Warning',
                ExternalRecord: miss.Record.ExternalRecord,
            });
            logger?.emit('sync.record.error', {
                phase: 'resolve-references',
                externalObjectName: entityMap.ExternalObjectName,
                externalID: miss.Record.ExternalRecord.ExternalID,
                error: message,
            });
        }
        return resolution.Resolved;
    }

    /**
     * #5202 — true when the source marks this record deleted: the entity map's Configuration names a
     * `sourceDeleteField` and the record's value for it equals `sourceDeleteValue` (both compared as
     * trimmed strings). Sources like NetForum flag deletions on a live row instead of dropping it.
     */
    private isSourceFlaggedDeleted(record: MappedRecord, entityMap: ICompanyIntegrationEntityMap): boolean {
        const flag = this.sourceDeleteFlag(entityMap);
        if (!flag) return false;
        const value = record.ExternalRecord.Fields?.[flag.Field];
        if (value === undefined || value === null) return false;
        return String(value).trim() === flag.Value;
    }

    /** The entity map's source delete flag (#5202), or null when its Configuration does not name one. */
    private sourceDeleteFlag(entityMap: ICompanyIntegrationEntityMap): { Field: string; Value: string } | null {
        const cfg = this.parseEntityMapConfig(entityMap);
        const field = typeof cfg?.sourceDeleteField === 'string' ? cfg.sourceDeleteField.trim() : '';
        if (!field || cfg?.sourceDeleteValue === undefined || cfg.sourceDeleteValue === null) return null;
        return { Field: field, Value: String(cfg.sourceDeleteValue).trim() };
    }

    /** True when the entity map's Configuration names a source delete flag (#5202). */
    private hasSourceDeleteFlag(entityMap: ICompanyIntegrationEntityMap): boolean {
        return this.sourceDeleteFlag(entityMap) !== null;
    }

    /** True when a loaded row already carries the tombstone: IsTombstoned, or SyncStatus 'Archived' without it. */
    private isArchived(entity: { Get(fieldName: string): unknown }, has: (name: string) => boolean): boolean {
        if (has('__mj_integration_IsTombstoned')) return entity.Get('__mj_integration_IsTombstoned') === true;
        if (has('__mj_integration_SyncStatus')) return entity.Get('__mj_integration_SyncStatus') === 'Archived';
        return true; // nothing to tombstone with — no write can change that
    }

    /**
     * #5202 under HardDelete — the source flags a matched record deleted. The record map's `Origin` decides,
     * the same way the orphan sweep does (#3528):
     * - `Created` (the sync inserted the row): delete it and prune its map, so later syncs that still see
     *   the flagged row skip it instead of matching a row that is gone. A row already gone counts as
     *   skipped and its map is pruned too.
     * - `Adopted`, or no map row (matched by key fields, so it existed before the sync): never hard-deleted.
     *   It is archived, or kept with `ADOPTED_ROW_KEPT` when the entity has no tombstone columns. Its map is
     *   kept, so a row already archived is skipped without a write and a cleared flag brings it back.
     */
    private async applySourceFlaggedHardDelete(
        record: MappedRecord,
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo,
        logger?: SyncLogger
    ): Promise<void> {
        if (!record.MatchedMJRecordID) {
            result.RecordsSkipped++;
            return;
        }
        const mapRow = await this.findRecordMapRow(companyIntegration.ID, entityMap.EntityID, record.ExternalRecord.ExternalID, contextUser);
        if (mapRow && mapRow.Origin !== 'Adopted') {
            const outcome = await this.deleteRecord(record, entityMap, contextUser, logger);
            if (outcome === 'deleted' || outcome === 'gone') {
                await this.deleteRecordMapRow(mapRow.ID, contextUser, true);
            }
            if (outcome === 'deleted') result.RecordsDeleted++;
            else if (outcome === 'gone' || outcome === 'refused') result.RecordsSkipped++;
            else result.RecordsErrored++;
            return;
        }

        const md = this.ProviderToUse;
        const entity = await md.GetEntityObject(record.MJEntityName, contextUser);
        this.enrolInWriteGroup(entity);
        const pkFields = md.EntityByName(record.MJEntityName)?.PrimaryKeys ?? [];
        const loaded = await entity.InnerLoad(this.buildEntityPrimaryKey(record.MatchedMJRecordID, pkFields));
        const fields = entity.Fields ?? [];
        if (!loaded || (CanArchive(fields) && this.isArchived(entity, n => fields.some(f => f.Name === n)))) {
            result.RecordsSkipped++;
            return;
        }
        const outcome = await this.archiveRecord(entity, entityMap, logger);
        if (outcome === 'archived') {
            result.RecordsDeleted++;
        } else if (outcome === 'refused') {
            result.RecordsSkipped++;
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.ID,
                'ADOPTED_ROW_KEPT',
                `${record.MJEntityName} ${record.MatchedMJRecordID} was not created by this integration (it was matched to an existing row), ` +
                `so it is not hard-deleted, and the entity has no tombstone columns to archive it.`,
                { entityRecordID: record.MatchedMJRecordID, externalID: record.ExternalRecord.ExternalID },
            );
        } else {
            result.RecordsErrored++;
            console.warn(`[IntegrationEngine] Archive of adopted ${record.MJEntityName} ${record.MatchedMJRecordID} failed — ${entity.LatestResult?.CompleteMessage ?? 'unknown reason'}`);
        }
    }

    /** The record map row for one external record, or null when there is none (or the read failed). */
    private async findRecordMapRow(
        companyIntegrationID: string,
        entityID: string,
        externalID: string,
        contextUser: UserInfo
    ): Promise<{ ID: string; Origin: string | null } | null> {
        const md = this.ProviderToUse;
        const quotedExternalID = md instanceof DatabaseProviderBase
            ? QuoteTextLiteral(externalID, md.Dialect)
            : `'${externalID.replace(/'/g, "''")}'`;
        const rv = new RunView();
        const existing = await rv.RunView<{ ID: string; Origin: string | null }>({
            EntityName: 'MJ: Company Integration Record Maps',
            ExtraFilter: `CompanyIntegrationID='${companyIntegrationID}' AND EntityID='${entityID}' AND ExternalSystemRecordID=${quotedExternalID}`,
            Fields: ['ID', 'Origin'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        }, contextUser);
        return existing.Success && existing.Results.length > 0 ? existing.Results[0] : null;
    }

    /** Opt-in partition (Merkle) reconcile flag from the entity map Configuration (GQL-managed). */
    private isPartitionReconcileEnabled(entityMap: ICompanyIntegrationEntityMap): boolean {
        return this.parseEntityMapConfig(entityMap)?.partitionReconcile === true;
    }

    /** Partition count for the reconcile (default 256), from the entity map Configuration if set. */
    private partitionReconcileCount(entityMap: ICompanyIntegrationEntityMap): number {
        const n = Number(this.parseEntityMapConfig(entityMap)?.partitionCount);
        return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 256;
    }

    /**
     * What a record contributes to its partition's rollup: its mapped fields, plus a marker when the source
     * says it is deleted. The delete flag (#5202) usually has no field map, so without the marker a record
     * that is flagged, or whose flag clears, and is otherwise unchanged would leave its partition "identical"
     * and never be tombstoned or revived. The marker names the record: with a plain one, a record being deleted
     * and an identical one being revived in the same partition would cancel out. A live record adds nothing.
     */
    private partitionHashBasis(record: MappedRecord, entityMap: ICompanyIntegrationEntityMap): Record<string, unknown> {
        const isDeleted = record.ChangeType === 'Delete' || this.isSourceFlaggedDeleted(record, entityMap);
        return isDeleted ? { ...record.MappedFields, [SOURCE_DELETED_HASH_KEY]: record.ExternalRecord.ExternalID } : record.MappedFields;
    }

    /**
     * Partition (Merkle) hash-diff reconcile (§7). Given ALL mapped records of a watermark-less object,
     * bucket them by stable identity, fold each bucket's content hashes into one order-independent rollup,
     * compare against last sync's rollups, and deep-apply (match + upsert) ONLY the partitions whose rollup
     * moved (changed/added). Partitions whose rollup matches are proven identical and skipped entirely
     * (counted as skipped — no match lookup, no write). The new snapshot is persisted ONLY after a clean
     * apply, so a failure re-reconciles from the prior snapshot next time. Deletes are handled by the
     * caller's orphan sweep over the full fetched-id set.
     *
     * MEMORY: this mode buffers the ENTIRE fetched set (`accumulatedMapped`) in RAM until this post-loop
     * apply, rather than streaming batch-by-batch — that's the cost of one complete cross-batch snapshot.
     * It is intended for watermark-less small/medium objects (the kind that re-fetch everything anyway,
     * e.g. a membership roster of tens of thousands). Don't enable it on a multi-million-row object; for
     * those, leave it off and rely on per-record content-hash (which streams).
     */
    private async applyViaPartitionReconcile(
        mappedRecords: MappedRecord[],
        config: RunConfiguration,
        entityMap: ICompanyIntegrationEntityMap,
        fieldMaps: ICompanyIntegrationFieldMap[],
        result: SyncResult,
        contextUser: UserInfo,
        logger: SyncLogger | undefined,
        partitionCount: number,
        entityMapIndex = 0,
        totalEntityMaps = 1,
        onProgress?: OnProgressCallback,
    ): Promise<void> {
        const entityMapID = entityMap.ID;
        const idOf = (r: MappedRecord) => r.ExternalRecord.ExternalID;
        const partitionOf = (r: MappedRecord) => PartitionKeyForIdentity(idOf(r), partitionCount);

        // Bucket + rollup the just-fetched full set.
        const buckets = PartitionRecords(mappedRecords, idOf, partitionOf);
        const newRollups = new Map<string, string>();
        const rollupPrefix = this.hasSourceDeleteFlag(entityMap) ? DELETE_AWARE_ROLLUP_PREFIX : '';
        for (const [partition, recs] of buckets) {
            // Content-hash basis: MAPPED fields only — an unmapped/custom key must never move a
            // partition rollup (its capture + promotion is handled out-of-band via CustomKeyStats).
            // The one exception is a deletion, which need not touch a mapped field (see partitionHashBasis).
            newRollups.set(partition, rollupPrefix + PartitionRollupHash(recs, r => this.partitionHashBasis(r, entityMap)));
        }

        // Diff against last sync's snapshot; only changed/added partitions need a deep apply. On a FORCED
        // FULL SYNC, treat the snapshot as empty so EVERY partition is re-applied: fullSync is the operator's
        // explicit "redo everything" — used to repair out-of-band drift (a manual DB edit, a changed field
        // map, a partition that failed to apply on a prior run). Honoring the snapshot on fullSync would
        // silently skip exactly the partitions the operator is trying to repair.
        const stored = config.fullSync
            ? new Map<string, string>()
            : await this.watermarkService.LoadPartitionRollups(entityMapID, contextUser);
        const diff = DiffPartitions(newRollups, stored);
        const toApply = new Set<string>([...diff.changed, ...diff.added]);

        let appliedRecords = 0;
        let skippedPartitions = 0;
        let skippedRecords = 0;
        try {
            for (const [partition, recs] of buckets) {
                if (!toApply.has(partition)) {
                    skippedPartitions++;
                    skippedRecords += recs.length;
                    // Count as processed-and-skipped so the run invariant holds
                    // (processed == created + updated + skipped + errored); these records never enter
                    // ApplyRecords, which is the only other place RecordsProcessed is incremented.
                    result.RecordsProcessed += recs.length;
                    result.RecordsSkipped += recs.length;
                    if (onProgress) {
                        this.emitProgress(onProgress, entityMapIndex, totalEntityMaps, result.RecordsProcessed, mappedRecords.length, {
                            EntityMapID: entityMap.ID,
                            EntityName: entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                            Phase: 'Pull',
                            RecordsCreatedInCurrentMap: result.RecordsCreated,
                            RecordsUpdatedInCurrentMap: result.RecordsUpdated,
                            RecordsDeletedInCurrentMap: result.RecordsDeleted,
                            RecordsSkippedInCurrentMap: result.RecordsSkipped,
                            RecordsErroredInCurrentMap: result.RecordsErrored,
                        });
                    }
                    continue;
                }
                // Partition boundary = a batch boundary: fence-check before this partition's writes.
                await this.assertOwnershipAtBoundary();

                // D3: serialize the match READ through the same write-mutex the non-partition path uses
                // (~line 1644). matchEngine.Resolve reads existing MJ rows on the SHARED provider
                // connection, so when streams run in parallel (syncConcurrency>1) it must not interleave
                // with another stream's open write transaction (else "Transaction in progress" / dirty read).
                const resolved = await this.runWriteForMap(entityMap.ID, () =>
                    this.matchEngine.Resolve(recs, entityMap, fieldMaps, contextUser, undefined, config.companyIntegration.InstanceCode)
                );
                await this.applyRecords(resolved, config.companyIntegration, entityMap, result, contextUser, logger, this.getSyncConcurrency(config) <= 1, this.getSyncConcurrency(config));
                appliedRecords += recs.length;
                if (onProgress) {
                    this.emitProgress(onProgress, entityMapIndex, totalEntityMaps, result.RecordsProcessed, mappedRecords.length, {
                        EntityMapID: entityMap.ID,
                        EntityName: entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                        Phase: 'Pull',
                        RecordsCreatedInCurrentMap: result.RecordsCreated,
                        RecordsUpdatedInCurrentMap: result.RecordsUpdated,
                        RecordsDeletedInCurrentMap: result.RecordsDeleted,
                        RecordsSkippedInCurrentMap: result.RecordsSkipped,
                        RecordsErroredInCurrentMap: result.RecordsErrored,
                    });
                }
            }
        } catch (applyErr) {
            if (applyErr instanceof SchemaNotGeneratedError) {
                result.Errors.push({ ExternalID: '', ChangeType: 'Create', ErrorMessage: applyErr.message, ErrorCode: 'CONFIGURATION_ERROR', Severity: 'Critical' });
                console.warn(`[IntegrationEngine] ${entityMap.ExternalObjectName} → ${entityMap.Entity}: ${applyErr.message} (partition reconcile aborted; snapshot not advanced)`);
                return; // do NOT persist the new rollups — next sync re-reconciles from the prior snapshot
            }
            throw applyErr;
        }

        // Persist the new snapshot only after a clean apply.
        await this.watermarkService.SavePartitionRollups(entityMapID, newRollups, contextUser);

        logger?.emit('sync.partition.reconcile', {
            externalObjectName: entityMap.ExternalObjectName,
            totalRecords: mappedRecords.length,
            totalPartitions: buckets.size,
            changedPartitions: diff.changed.length,
            addedPartitions: diff.added.length,
            removedPartitions: diff.removed.length,
            appliedRecords,
            skippedPartitions,
            skippedRecords,
        });
    }

    /**
     * Applies resolved records to MJ, handling each individually for error isolation.
     */
    private async applyRecords(
        records: MappedRecord[],
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo,
        logger?: SyncLogger,
        // OPT-IN concurrency (syncConcurrency>1): when false, the batch is applied WITHOUT a provider
        // transaction (per-record auto-commit on pooled connections). Rationale: the provider holds ONE
        // global transaction bound to one connection, so a held transaction makes every concurrent
        // stream's fetch-phase reads (credentials, etc.) collide on that connection. Running the
        // concurrent write transaction-free keeps the global transaction null → zero collisions. The
        // lost batch atomicity is absorbed by the engine's idempotency (upsert-by-identity + content
        // hash) and the safe-floor watermark (advances only on a clean batch). Default true = the
        // proven atomic serial path, unchanged.
        useTransaction: boolean = true,
        /**
         * Requested apply concurrency. Only consulted on the transaction-free path (the one
         * `useTransaction: false` selects), where records auto-commit independently and can
         * therefore overlap. Defaults to 1, so a caller that does not pass it keeps the serial
         * behaviour exactly.
         */
        concurrency: number = 1
    ): Promise<void> {
        // Batched application with per-record failure isolation (the "grace gap" fix).
        // Happy path: each batch of up to APPLY_BATCH_SIZE records commits as a single
        // transaction — small enough to avoid SQL Server lock escalation (~5000 rows) while
        // amortizing transaction overhead across the batch. When a batch transaction FAILS,
        // we roll it back, restore the per-batch counter snapshot, and RE-APPLY every record
        // in the batch in its OWN transaction so only the actually-failing record(s) error
        // out — the good siblings still get committed. One poison record no longer sinks up
        // to 500 healthy records.
        const APPLY_BATCH_SIZE = 500;
        const provider = this.ProviderToUse as DatabaseProviderBase;

        // One batched record-map writer for this entity map's whole apply pass. Every path that
        // used to spend three round trips per record establishing a mapping now queues into this
        // and the queue is flushed set-based once the batch has settled — the single largest cost
        // in a no-change sync.
        const recordMaps = new RecordMapBatch(
            this.ProviderToUse,
            companyIntegration.ID,
            contextUser,
            (ciID, extID, entID, recID, user, origin) => this.saveRecordMap(ciID, extID, entID, recID, user, origin),
        );

        for (let i = 0; i < records.length; i += APPLY_BATCH_SIZE) {
            const batch = records.slice(i, i + APPLY_BATCH_SIZE);
            const batchStartProcessed = result.RecordsProcessed;
            const batchStartCreated = result.RecordsCreated;
            const batchStartUpdated = result.RecordsUpdated;
            const batchStartDeleted = result.RecordsDeleted;
            const batchStartSkipped = result.RecordsSkipped;

            // One cheap read per batch fetches the stored content hashes for the rows we'd
            // otherwise load one-by-one. For a watermark-less re-sync where nothing changed,
            // this lets UpdateRecord skip every per-record load. Best-effort: undefined → the
            // existing dirty-flag path runs unchanged.
            // WHAT ACTUALLY NEEDS THE MUTEX.
            //
            // The shared provider connection holds one transaction at a time, so the section that
            // OWNS a transaction must be mutually exclusive. `BeginTransaction` + per-record
            // `Save()` owns one for the whole batch, and stays serialized exactly as before.
            //
            // A batched batch does not. A `TransactionGroup` is an in-memory list until `Submit()`:
            // enrolling an entity validates, checks row scope and renders the CRUD procedure call,
            // then parks it — no statement travels, no transaction is open. Only `Submit` touches
            // the connection. Holding the mutex across the whole apply block was therefore
            // serializing work that never needed it, and that is what made batching and concurrency
            // mutually exclusive: maps could not overlap on the part where the time actually goes
            // (fetch, paging, transform, enrolment) because they were queued behind each other's
            // writes.
            //
            // So the batched path takes the mutex only around the writes themselves. One
            // transaction is still in flight at a time — the invariant is unchanged — but maps
            // overlap everywhere else, and each keeps its OWN group, so a poison record fails the
            // map that owns it instead of every map that happened to be batching alongside it.
            // Deliberately NOT gated on `useTransaction`. That gate is
            // `getSyncConcurrency(config) <= 1`, so keeping it here would mean batching only ever
            // happened at concurrency 1 — the exact tradeoff this change exists to remove.
            // Batching is a property of how the writes TRAVEL; concurrency is a property of how
            // many maps fetch at once. They are independent.
            // Batching is a property of the ENTITY MAP, not only of the connection: a map whose
            // target's whole identity is server-assigned can never enrol a record, so batching it
            // would produce an empty group and a non-atomic batch reporting success. See
            // entityMapHasIdentityOnlyPK.
            const batchedWrites = this.readWriteMode(companyIntegration) === 'batched'
                && !this.entityMapHasIdentityOnlyPK(entityMap);

            // NEVER nest `runWriteExclusive`: the inner call waits on a chain that already contains
            // the outer one, which deadlocks. Under the outer mutex the writes are already
            // serialized, so they run inline; without it they take the mutex individually.
            const serializeWrite = batchedWrites
                ? <T,>(fn: () => Promise<T>): Promise<T> => this.runWriteForMap(entityMap.ID, fn)
                : <T,>(fn: () => Promise<T>): Promise<T> => fn();

            const applyOneBatch = async () => {
                const precheckHashes = await this.prefetchContentHashes(batch, contextUser);

                // PKs of records the content-hash fast path skipped this batch — still present and
                // confirmed-unchanged on the source. Collected so we can refresh LastReconciledAt for
                // all of them in ONE set-based touch after the batch (instead of a frozen-forever stamp).
                let reconciledSkipIds: string[] = [];

                // Batched writes make a batch atomic by construction — the group is one
                // transaction — so this branch is entered for them regardless of concurrency. At
                // concurrency > 1 the atomicity is per entity map, and a group failure still
                // degrades to the record-by-record retry below.
                if (useTransaction || batchedWrites) {
                    // Two ways to make this batch atomic, and they differ ONLY in how the writes
                    // travel. `BeginTransaction` + per-record `Save()` sends one statement per
                    // record; a TransactionGroup defers each `Save()` to `Submit()`, which sends
                    // them together. Everything `Save()` does either way — validation, row scope,
                    // the generated CRUD procedure, Record Changes, `OnAfterSaveExecute` — is
                    // identical, because the group defers the WRITE and nothing else.
                    //
                    // Opt-in per connection, and it fails closed: an absent, unparseable or
                    // unrecognised `writeMode` keeps the proven path, so the default never changes
                    // underneath an existing tenant.
                    const writeGroup = batchedWrites ? await provider.CreateTransactionGroup() : null;
                    if (writeGroup) {
                        // The batching itself (MJ#4087). Without this the group is atomic but still
                        // SERIAL — one round trip per item inside the transaction, which is exactly
                        // today's behaviour and why this PR was safe to land before the providers
                        // could honour it. With it, the whole group travels as one statement.
                        //
                        // Set here rather than at construction because it is a property of how THIS
                        // engine wants its batch submitted, not of the provider: any other caller
                        // creating a group still gets the sequential default.
                        writeGroup.BatchedSubmit = true;
                    }
                    const runCtx = this.currentRunContext;
                    // A batched batch REQUIRES a run context: the group is handed to
                    // ApplySingleRecord's frames through a nested scope of it, so without one
                    // every record would silently save unenrolled and Submit would commit an
                    // empty group — which returns true, so the batch would report success while
                    // having quietly run the per-record path. Every sync path enters a run
                    // context (RunSync and the adopted-run path both wrap their work in one), so
                    // this cannot happen today; stating it makes that a requirement rather than
                    // an accident, and turns a future regression into an error instead of a
                    // silent loss of the feature.
                    if (writeGroup && !runCtx) {
                        throw new Error(
                            'batched writes were requested but no run context is active — the write group cannot reach the record ' +
                            'frames, and an unenrolled batch would report success while saving per-record. This is a wiring bug.'
                        );
                    }
                    if (!writeGroup) await provider.BeginTransaction();

                    // EACH BATCH GETS ITS OWN GROUP, IN ITS OWN CONTEXT SCOPE.
                    //
                    // Assigning onto the shared run context would be a single slot: the moment two
                    // maps overlap — which narrowing the mutex now allows — the second would
                    // overwrite the first's group and enrol its records into the wrong batch.
                    // Entering a nested AsyncLocalStorage scope instead gives every concurrent
                    // batch its own `writeGroup`, inherited by the ApplySingleRecord frames below
                    // that actually construct the entities, and torn down with the scope.
                    //
                    // Per-batch groups are also what keeps failures isolated: a poison record fails
                    // the group its own map owns, and every other map in flight is untouched.
                    // OPT-IN ceiling on how many writes may sit deferred in one group.
                    //
                    // A group holds every enrolled record's rendered SQL and parameters until Submit,
                    // so peak memory for a batched apply is roughly (maps in flight x group size x row
                    // size). With wide rows that is the largest allocation a sync makes, and a box that
                    // has run out of heap has no way to trade a little throughput for headroom.
                    //
                    // Unset (the default) means NO mid-batch flush: the batch stays exactly one group
                    // and one transaction, as today. Setting it below the batch size splits the batch
                    // into several transactions, which is a real trade — an earlier flush stays
                    // committed if a later one fails — and is why it is off unless asked for. The
                    // per-record fallback that follows a failed batch is idempotent, so the split is
                    // recoverable; it is simply no longer all-or-nothing.
                    const flushAt = ReadFlushCeiling(process.env);
                    const runBatch = async () => {
                        let enrolledSinceFlush = 0;
                        for (const record of batch) {
                            result.RecordsProcessed++;
                            await this.applySingleRecord(record, companyIntegration, entityMap, result, contextUser, logger, precheckHashes, reconciledSkipIds, recordMaps);
                            if (flushAt === undefined) continue;
                            if (++enrolledSinceFlush < flushAt) continue;
                            enrolledSinceFlush = 0;
                            // Mutating the context object is what makes the swap visible: every frame
                            // below shares this same object through AsyncLocalStorage, so replacing the
                            // group here is what the next record's enrolment sees.
                            const ctx = this.currentRunContext;
                            const full = ctx?.writeGroup;
                            if (!full) continue;
                            const submitted = await serializeWrite(() => full.Submit());
                            if (!submitted) throw new Error('Batched write group did not commit');
                            const fresh = await provider.CreateTransactionGroup();
                            fresh.BatchedSubmit = true;
                            ctx.writeGroup = fresh;
                        }
                    };
                    try {
                        if (writeGroup) {
                            // Guarded above: a batched batch always has a run context to nest.
                            await IntegrationEngine.runContext.run({ ...runCtx!, writeGroup }, runBatch);
                        } else {
                            await runBatch();
                        }
                        if (writeGroup) {
                            // The group holds every deferred write; Submit is where they land, in
                            // one transaction. A false return means the group failed as a whole —
                            // routed into the same catch, so the fallback below is reached by both
                            // shapes rather than only by a throw.
                            //
                            // This is the ONLY part of a batched batch that touches the connection,
                            // so it is the only part that takes the write mutex.
                            const submitted = await serializeWrite(() => writeGroup.Submit());
                            if (!submitted) throw new Error('Batched write group did not commit');
                        } else {
                            await provider.CommitTransaction();
                        }
                    } catch (err) {
                        // No shared slot to clear: the group lived in the batch's own context
                        // scope, which has already unwound.
                        //
                        // A group that failed has already rolled itself back and there is no
                        // provider-level transaction open to roll back — calling it would throw
                        // over the real error.
                        if (!batchedWrites) await provider.RollbackTransaction();
                        // The batch transaction rolled back; the skip-IDs collected during the failed attempt
                        // never committed. Reset and let the per-record retry re-collect only what commits.
                        reconciledSkipIds = [];
                        // Same reasoning for the queued mappings — the records they point at were rolled
                        // back, so writing them would leave the map referencing rows that don't exist.
                        recordMaps.Discard();

                        // Roll back the in-memory counters that ApplySingleRecord bumped inside the failed batch
                        result.RecordsProcessed = batchStartProcessed;
                        result.RecordsCreated = batchStartCreated;
                        result.RecordsUpdated = batchStartUpdated;
                        result.RecordsDeleted = batchStartDeleted;
                        result.RecordsSkipped = batchStartSkipped;

                        // SchemaNotGeneratedError is per-entity-deterministic — every record in
                        // this object will fail the same way. Bubble it up so ProcessPullSync
                        // can fail-stop the entityMap with one log line instead of producing
                        // per-record duplicates. Rollback + counter restore above already ran.
                        if (err instanceof SchemaNotGeneratedError) {
                            throw err;
                        }

                        // Degrade to per-record application so the failure isolates to the poison
                        // record(s) and every good record in this batch still commits.
                        // A batched batch runs concurrently with other entity maps, so the
                        // per-record fallback must NOT open a provider transaction — that state
                        // is global to the shared provider. Auto-commit instead; see the
                        // `useProviderTransaction` doc on applyRecordsIndividually.
                        await this.applyRecordsIndividually(
                            batch, companyIntegration, entityMap, result, contextUser, logger, precheckHashes, reconciledSkipIds, recordMaps,
                            !batchedWrites
                        );
                    }
                } else {
                    // OPT-IN concurrent path (syncConcurrency>1): NO batch transaction. Each record
                    // auto-commits on its own pooled connection, so the global transaction is never
                    // held and concurrent streams' fetch-phase reads can't collide on the shared
                    // connection. Per-record error isolation: a poison record is logged + counted; the
                    // rest still commit; the idempotent re-sync + safe-floor watermark reconcile any
                    // partial batch (the atomicity the transactional path provides is not needed here).
                    // The records are independent and each auto-commits on its own pooled
                    // connection, so this is the one place in the apply path where the requested
                    // concurrency can actually be spent. Running them one at a time made
                    // syncConcurrency a fetch-only setting: the caller opted into concurrency, paid
                    // for it by giving up batch atomicity, and then still wrote serially.
                    //
                    // A fixed pool of workers pulling from a shared cursor, rather than
                    // Promise.all over the batch: 500 simultaneous saves would swamp the connection
                    // pool. The cap is the same knob the fetch side uses, clamped to a sane ceiling.
                    const applyLimit = Math.max(1, Math.min(16, Math.floor(concurrency) || 1));
                    let cursor = 0;
                    // Set by whichever worker sees it; every worker stops at the next pull and the
                    // error is rethrown after they settle. SchemaNotGeneratedError means the whole
                    // map cannot proceed, so finishing the remaining records would be wasted work
                    // against a table that does not exist.
                    let fatal: unknown;
                    const applyOne = async (record: MappedRecord): Promise<void> => {
                        result.RecordsProcessed++;
                        try {
                            // §10 — bounded inline retry for provably-transient save failures (auto-commit per
                            // record, so no transaction to manage); permanent errors throw straight to dead-letter.
                            await WithRetry(
                                () => this.applySingleRecord(record, companyIntegration, entityMap, result, contextUser, logger, precheckHashes, reconciledSkipIds, recordMaps),
                                undefined,
                                (e) => !(e instanceof SchemaNotGeneratedError) && IsRetryableError(ClassifyError(e).Code),
                                (attempt, e, delayMs) => logger?.emit('sync.record.retry', {
                                    phase: 'save',
                                    externalObjectName: entityMap.ExternalObjectName,
                                    externalId: record.ExternalRecord?.ExternalID ?? '',
                                    attempt, delayMs, errorCode: ClassifyError(e).Code,
                                }),
                            );
                        } catch (err) {
                            if (err instanceof SchemaNotGeneratedError) {
                                fatal ??= err;
                                return;
                            }
                            // §10 — permanent / retry-exhausted → dead-letter (count + log), move on; watermark advances regardless.
                            result.RecordsErrored++;
                            const classified = ClassifyError(err);
                            result.Errors.push({
                                ExternalID: record.ExternalRecord?.ExternalID ?? '',
                                ChangeType: record.ChangeType ?? 'Create',
                                ErrorMessage: err instanceof Error ? err.message : String(err),
                                ErrorCode: classified.Code,
                                Severity: classified.Severity,
                            });
                        }
                    };
                    // allSettled, not all: a worker must never reject, and the counters/dead-letter
                    // list are only coherent once every worker has stopped touching them.
                    await Promise.allSettled(
                        Array.from({ length: Math.min(applyLimit, batch.length) }, async () => {
                            for (;;) {
                                if (fatal !== undefined) return;
                                const next = cursor++;
                                if (next >= batch.length) return;
                                await applyOne(batch[next]);
                            }
                        }),
                    );
                    if (fatal !== undefined) throw fatal;
                }

                // After the batch settles (committed, or per-record retried), refresh
                // LastReconciledAt for every content-hash-skipped row in ONE set-based touch.
                // Best-effort — a touch failure must never break the sync.
                if (reconciledSkipIds.length > 0) {
                    await serializeWrite(() => this.touchLastReconciledAt(entityMap, reconciledSkipIds, contextUser, logger));
                }

                // Write the batch's record maps set-based, now that the records they point at are
                // committed. Deliberately AFTER the transaction rather than inside it: the mapping
                // is derived data that the next sync can re-establish by primary key, and keeping
                // it out of the write transaction keeps that transaction as short as possible.
                await serializeWrite(() => this.flushRecordMaps(recordMaps, entityMap, logger));
            };

            // Batched: overlap freely, serializing only the writes above. Otherwise: the whole
            // block stays under the mutex, because it owns a provider transaction throughout.
            if (batchedWrites) await applyOneBatch();
            else await this.runWriteExclusive(applyOneBatch);
        }
    }

    /**
     * Flushes the queued record maps and reports any that failed, per external ID.
     *
     * Failures here are warnings, not record errors: the record itself saved. A missing mapping
     * degrades orphan detection until the next sync re-establishes it by primary key, which is
     * worth telling the operator about but is not a reason to mark the record — or the run —
     * failed. Flushing itself never throws for the same reason.
     */
    private async flushRecordMaps(
        recordMaps: RecordMapBatch,
        entityMap: ICompanyIntegrationEntityMap,
        logger?: SyncLogger
    ): Promise<void> {
        try {
            await recordMaps.Flush();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[IntegrationEngine] Record-map flush failed for ${entityMap.ExternalObjectName}: ${msg}`);
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                'RECORD_MAP_FLUSH_FAILED', msg, {},
            );
        }

        for (const failure of recordMaps.TakeFailures()) {
            logger?.warning(
                entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                'RECORD_MAP_WRITE_FAILED',
                `Record map not written for external ID ${failure.ExternalID}: ${failure.ErrorMessage}`,
                { externalId: failure.ExternalID, entityId: failure.EntityID },
            );
        }
    }

    /**
     * Refreshes __mj_integration_LastReconciledAt = now for a set of records that the content-hash
     * fast path skipped (present + confirmed-unchanged on the source). Issues ONE set-based UPDATE
     * for the whole skip set so the optimization isn't defeated by per-row writes. No-op (and never
     * throws) when the entity lacks the column, has a composite PK, or the UPDATE fails — best-effort,
     * mirroring PrefetchContentHashes. Keeps the column's "last confirmed present" semantics honest so
     * future unseen-since-last-reconcile logic can't misclassify a still-present unchanged record.
     */
    private async touchLastReconciledAt(
        entityMap: ICompanyIntegrationEntityMap,
        recordIds: string[],
        contextUser: UserInfo,
        logger?: SyncLogger
    ): Promise<void> {
        try {
            const md = this.ProviderToUse;
            const entityInfo = md.EntityByName(entityMap.Entity ?? '');
            if (!entityInfo) return;
            const RECONCILED_COLUMN = '__mj_integration_LastReconciledAt';
            if (!entityInfo.Fields.some(f => f.Name === RECONCILED_COLUMN)) return;
            const pkFields = entityInfo.PrimaryKeys ?? [];
            if (pkFields.length === 0) return;
            if (!entityInfo.SchemaName || !entityInfo.BaseTable) return;

            const provider = md as DatabaseProviderBase;
            const dialect = provider.Dialect;
            const table = `${dialect.QuoteIdentifier(entityInfo.SchemaName)}.${dialect.QuoteIdentifier(entityInfo.BaseTable)}`;
            const col = dialect.QuoteIdentifier(RECONCILED_COLUMN);
            const uniqueIds = Array.from(new Set(recordIds));
            if (uniqueIds.length === 0) return;
            const whereClause = BuildContentHashPrefetchFilter(
                pkFields.map(f => f.Name),
                uniqueIds,
                dialect
            );
            const now = dialect.QuoteStringLiteral(new Date().toISOString());
            const sql = `UPDATE ${table} SET ${col} = ${now} WHERE ${whereClause}`;
            await provider.ExecuteSQL(sql, undefined, undefined, contextUser);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[IntegrationEngine] LastReconciledAt touch skipped for ${entityMap.ExternalObjectName}: ${msg}`);
            // Best-effort: surface in the structured stream as a non-fatal warning (a touch failure
            // must never break the sync). Uses the existing 'sync.warning' channel.
            logger?.warning('reconcile', 'LAST_RECONCILED_TOUCH_FAILED', msg, {
                externalObjectName: entityMap.ExternalObjectName,
                count: recordIds.length,
            });
        }
    }

    /**
     * Per-record fallback for a batch whose single transaction failed. Re-applies each
     * record in its OWN transaction so a failure isolates to that record only — good
     * siblings commit, the poison record(s) error out with their REAL per-record cause.
     *
     * Counters and the run-invariant are preserved: every record bumps RecordsProcessed
     * exactly once (so the chunk's processed total still equals chunk.length), good
     * records increment Created/Updated/Skipped via ApplySingleRecord, and each failure
     * increments RecordsErrored and pushes a SyncRecordError classified with the SAME
     * ClassifyError used by the connector path. A `sync.record.error` event is emitted
     * once PER failed record (phase:'save'), carrying that record's real ExternalID /
     * ChangeType — not a single batch-wide error.
     *
     * Begin/Commit/Rollback are always matched per record (no leaked open transaction).
     */
    private async applyRecordsIndividually(
        batch: MappedRecord[],
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo,
        logger: SyncLogger | undefined,
        precheckHashes: BatchPrecheck | undefined,
        reconciledSkipIds?: string[],
        recordMaps?: RecordMapBatch,
        // When false, each record is applied WITHOUT a provider transaction (auto-commit).
        //
        // The provider holds its transaction state — `_transactionDepth`, the active
        // `Transaction`, the savepoint counter — as SINGLE FIELDS on the one shared provider
        // instance. `BeginTransaction` from two concurrently-syncing entity maps therefore
        // races that counter: the second caller sees depth 2, issues `SAVE TRANSACTION` against
        // a transaction the first caller may have already committed, and the leaked depth then
        // fails every subsequent query on the connection with "Transaction has not begun".
        //
        // That is safe ONLY while the engine owns the provider exclusively, i.e. sequential
        // sync (`useTransaction === true`). The batched path is not sequential, and it does not
        // need a transaction here either: `ApplySingleRecord` performs exactly ONE write
        // (Create | Update | Delete — record-maps are queued into `RecordMapBatch` and flushed
        // set-based later), so there is nothing for a transaction to make atomic. A single
        // statement either commits or it does not, and `WithRetry`'s next attempt starts clean
        // without a rollback of a transaction that never held anything.
        //
        // This mirrors exactly what the concurrent non-batched path already does: it applies
        // records through the SAME `ApplySingleRecord` with no transaction at all, and has run
        // at concurrency > 1 in production.
        useProviderTransaction: boolean = true
    ): Promise<void> {
        const provider = this.ProviderToUse as DatabaseProviderBase;

        for (const record of batch) {
            result.RecordsProcessed++;
            try {
                // §10 — bounded inline retry for PROVABLY-TRANSIENT save failures
                // (NETWORK_TIMEOUT / RATE_LIMIT_EXCEEDED / DATABASE_ERROR per IsRetryableError).
                // A PERMANENT error (validation/FK/duplicate/config) is NOT retried — it throws
                // straight out to the dead-letter path below.
                await WithRetry(
                    async () => {
                        if (!useProviderTransaction) {
                            // Auto-commit: never touches shared provider transaction state, so
                            // concurrent entity maps cannot corrupt each other. See the parameter doc.
                            await this.applySingleRecord(record, companyIntegration, entityMap, result, contextUser, logger, precheckHashes, reconciledSkipIds, recordMaps);
                            return;
                        }
                        // Sequential path, unchanged: apply in its own transaction so a deadlock or
                        // momentary timeout rolls back and the next attempt starts clean.
                        await provider.BeginTransaction();
                        try {
                            await this.applySingleRecord(record, companyIntegration, entityMap, result, contextUser, logger, precheckHashes, reconciledSkipIds, recordMaps);
                            await provider.CommitTransaction();
                        } catch (e) {
                            await provider.RollbackTransaction();
                            throw e;
                        }
                    },
                    undefined,
                    (err) => !(err instanceof SchemaNotGeneratedError) && IsRetryableError(ClassifyError(err).Code),
                    (attempt, err, delayMs) => logger?.emit('sync.record.retry', {
                        phase: 'save',
                        externalObjectName: entityMap.ExternalObjectName,
                        externalId: record.ExternalRecord.ExternalID,
                        changeType: record.ChangeType,
                        attempt,
                        delayMs,
                        errorCode: ClassifyError(err).Code,
                    }),
                );
            } catch (recErr) {
                // A schema-not-generated failure on one record means EVERY record in this
                // object will fail identically — bubble it up so the entityMap fail-stops
                // once rather than emitting per-record duplicates for the whole batch.
                if (recErr instanceof SchemaNotGeneratedError) {
                    throw recErr;
                }

                // §10 — permanent (or retry-exhausted transient) failure → DEAD-LETTER: count it errored,
                // log it (queryable over GraphQL), and move on. The watermark is NOT held back (it advances
                // to max-seen regardless), so a permanently-bad record never poison-pills the stream; recovery
                // is an operator-triggered full sync. The run still reports Status='Failed' (RecordsErrored>0).
                const classified = ClassifyError(recErr);
                const msg = recErr instanceof Error ? recErr.message : String(recErr);
                result.RecordsErrored++;
                result.Errors.push({
                    ExternalID: record.ExternalRecord.ExternalID,
                    ChangeType: record.ChangeType,
                    ErrorMessage: msg,
                    ErrorCode: classified.Code,
                    Severity: classified.Severity,
                    ExternalRecord: record.ExternalRecord,
                });
                // Surface each save-side failure in the durable artifact (one event per
                // failed record) so isolated failures are visible over GraphQL.
                logger?.emit('sync.record.error', {
                    phase: 'save',
                    externalObjectName: entityMap.ExternalObjectName,
                    externalId: record.ExternalRecord.ExternalID,
                    changeType: record.ChangeType,
                    error: msg,
                    errorCode: classified.Code,
                });
            }
        }
    }

    /**
     * Applies a single record change (Create, Update, Delete, or Skip).
     */
    private async applySingleRecord(
        record: MappedRecord,
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo,
        logger?: SyncLogger,
        precheckHashes?: BatchPrecheck,
        reconciledSkipIds?: string[],
        recordMaps?: RecordMapBatch
    ): Promise<void> {
        logger?.emit('sync.record.decision', {
            externalId: record.ExternalRecord.ExternalID,
            objectType: record.ExternalRecord.ObjectType,
            entity: record.MJEntityName,
            changeType: record.ChangeType,
            matchedMJRecordID: record.MatchedMJRecordID ?? null,
        });

        // Capture counters so we can report the concrete per-record outcome in the log.
        const before = {
            c: result.RecordsCreated, u: result.RecordsUpdated,
            d: result.RecordsDeleted, s: result.RecordsSkipped,
        };

        // #5202 — the source flags this record deleted. DoNothing writes it as before; SoftDelete writes it
        // tombstoned (inserting it tombstoned when MJ has no row yet, so history stays queryable); HardDelete
        // removes an existing row the sync created, archives an adopted one, and skips the insert of a new one.
        if (record.ChangeType !== 'Delete' && record.ChangeType !== 'Skip' && this.isSourceFlaggedDeleted(record, entityMap)) {
            if (entityMap.DeleteBehavior === 'HardDelete') {
                await this.applySourceFlaggedHardDelete(record, companyIntegration, entityMap, result, contextUser, logger);
                return;
            }
            if (entityMap.DeleteBehavior === 'SoftDelete') {
                // Same rule as the orphan sweep: an entity with no tombstone columns cannot be archived, so
                // the row is written live and the map warns once per run instead of failing silently.
                if (CanArchive(this.ProviderToUse.EntityByName(record.MJEntityName)?.Fields)) {
                    record.SourceDeleted = true;
                } else {
                    this.warnSoftDeleteUnsupported(entityMap, logger);
                }
            }
        }

        try {
            switch (record.ChangeType) {
                case 'Create': {
                    const outcome = await this.createRecord(record, companyIntegration, entityMap, contextUser, recordMaps, logger, precheckHashes);
                    if (outcome === 'updated') result.RecordsUpdated++;
                    else if (outcome === 'skipped') result.RecordsSkipped++;
                    else result.RecordsCreated++;
                    break;
                }
                case 'Update':
                    await this.updateRecord(record, companyIntegration, entityMap, result, contextUser, precheckHashes, reconciledSkipIds, recordMaps, logger);
                    break;
                case 'Delete': {
                    const outcome = await this.deleteRecord(record, entityMap, contextUser, logger);
                    if (outcome === 'deleted') result.RecordsDeleted++;
                    else if (outcome === 'refused' || outcome === 'gone') result.RecordsSkipped++;
                    else result.RecordsErrored++;
                    break;
                }
                case 'Skip':
                    result.RecordsSkipped++;
                    break;
            }
        } catch (err) {
            // §29 — a value that doesn't fit its column type (string too wide, integer out of range) is a
            // per-RECORD skip, not a batch failure and not truncation/clamping. Surface it as a structured
            // SyncWarning (visible over GraphQL) and move on so the rest of the batch still commits. The
            // base ValueFitError is caught, so every family member is handled uniformly. Any other error
            // propagates (batch isolation handles it).
            if (err instanceof ValueFitError) {
                result.RecordsSkipped++;
                logger?.warning(
                    entityMap.ExternalObjectName ?? entityMap.Entity ?? entityMap.ID,
                    err.WarningCode,
                    `Record skipped — ${err.message}`,
                    { externalId: record.ExternalRecord.ExternalID, field: err.FieldName, ...err.Details() },
                );
            } else {
                throw err;
            }
        }

        if (logger) {
            const outcome =
                result.RecordsCreated > before.c ? 'created' :
                result.RecordsUpdated > before.u ? 'updated' :
                result.RecordsDeleted > before.d ? (entityMap.DeleteBehavior === 'SoftDelete' ? 'archived' : 'deleted') :
                result.RecordsSkipped > before.s ? 'skipped' : 'errored';
            logger.emit(outcome === 'archived' ? 'sync.record.archived' : 'sync.record.saved', {
                externalId: record.ExternalRecord.ExternalID,
                entity: record.MJEntityName,
                outcome,
                // The mirror row's __mj_integration_LastSyncedSnapshot is refreshed on create/update.
                snapshotWritten: outcome === 'created' || outcome === 'updated',
                matchedMJRecordID: record.MatchedMJRecordID ?? null,
            });
        }
    }

    /**
     * Upserts an MJ record BY PRIMARY KEY (and saves a record-map entry).
     *
     * This is the "unmatched" write path — reached when a record matched neither the RecordMap nor a
     * key-field lookup, so the caller assumed it was new. Historically it blindly `NewRecord()`+INSERTed,
     * which COLLIDED with a duplicate-key violation when the dest row already existed but no RecordMap
     * pointed at it. That happens for real: after the entity maps (and their record maps) are deleted while
     * the dest rows persist (a maps delete+re-add, or a partial cleanup), a content-changed record matches
     * neither the (gone) map nor a key field and lands here — over a live PK.
     *
     * Fix: load by the record's mapped PK first; only `NewRecord()` when the row does not already exist,
     * otherwise UPDATE it in place. This makes the create path idempotent on the PK (§7 "idempotent upserts
     * keyed on PK") and re-establishes the missing record map either way.
     *
     * @returns true if an existing row was updated, false if a new row was inserted (so the caller counts correctly).
     */
    private async createRecord(
        record: MappedRecord,
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        contextUser: UserInfo,
        recordMaps?: RecordMapBatch,
        /** Optional — lets the keyless-key guard below surface on the run's event stream. */
        keylessLogger?: SyncLogger,
        /** What the batch already proved about its destination rows, if anything. */
        precheck?: BatchPrecheck
    ): Promise<'created' | 'updated' | 'skipped'> {
        const md = this.ProviderToUse;
        const entity = await md.GetEntityObject(record.MJEntityName, contextUser);
        this.enrolInWriteGroup(entity);
        const entityInfo = md.EntityByName(record.MJEntityName);
        const pkFields = entityInfo?.PrimaryKeys ?? [];

        // Upsert-safe: if the record's mapped fields carry a PK (soft-PK dest tables key on the external
        // ID), check whether that row already exists before deciding INSERT vs UPDATE. A null mappedPK
        // (e.g. a server-assigned UUID PK not present in the mapped fields) means a genuinely new row.
        const mappedPK = this.extractMappedPrimaryKey(record, pkFields);

        // INVARIANT: a record destined for a SOFT-primary-key table must carry its key.
        //
        // A soft PK is INFERRED, not generated — it is the external system's own identifier, stored
        // as ordinary data with no PRIMARY KEY constraint, no identity, and no unique index (see
        // DDLGenerator: soft keys get a non-unique index only). So nothing at the database level
        // rejects a NULL key, and a row written without one can never be matched again: the next
        // sync's existence check misses it, and inserts another copy. Every pass therefore multiplies
        // the damage silently — the rows look fully populated, only the key column is empty.
        //
        // `mappedPK == null` is legitimate ONLY when the destination generates its own key (an
        // identity column or a server-assigned UUID), which is why the check is scoped to soft PKs
        // rather than applied to every table.
        const keyless = DecideKeylessRefusal(
            mappedPK,
            pkFields as ReadonlyArray<KeyFieldLike>,
            MissingKeyFieldNames(record.MappedFields, pkFields as ReadonlyArray<KeyFieldLike>, SerializeKeyValue),
        );
        if (keyless.Refuse) {
            const detail = DescribeKeylessRefusal(record.MJEntityName, keyless.KeyNames);
            keylessLogger?.emit('sync.record.error', {
                phase: 'write',
                externalObjectName: entityMap.ExternalObjectName,
                externalID: record.ExternalRecord?.ExternalID,
                error: `KEYLESS_RECORD_REFUSED: ${detail}`,
            });
            // Reported even without a logger — silence is the failure mode this guard exists to end.
            console.error(`[IntegrationEngine] KEYLESS_RECORD_REFUSED: ${detail}`);
            return 'skipped';
        }

        // The batch's prefetch may already have proved this row absent. When it did, the load below
        // is a SELECT * — every column including any NVARCHAR(MAX) — issued once per record, to
        // learn something the batch established in a single query. Skipping it is the whole point
        // of widening that prefetch to the create path.
        //
        // Only ever used to skip work when absence is PROVEN: the prefetch must have covered every
        // record in the batch, and this key must be missing from it. Anything less falls through to
        // the load, because a wrong "absent" turns an update into a duplicate insert.
        const provablyAbsent = this.isProvablyAbsent(mappedPK, precheck);

        const existed = mappedPK != null && !provablyAbsent
            ? await entity.InnerLoad(this.buildEntityPrimaryKey(mappedPK, pkFields))
            : false;

        if (existed) {
            // Content-hash fast path (the upsert-path complement to UpdateRecord's matched-path precheck):
            // if the existing row's STORED hash equals the recomputed hash of the incoming mapped fields,
            // the record is provably unchanged — re-establish the (possibly-cleared) record map and SKIP
            // the write. Without this, object-valued mapped fields (persisted as JSON strings) make MJ's
            // field-level dirty tracking fire spuriously on every re-sync, re-writing unchanged rows — the
            // PropFuel `opens` class of redundant write that UpdateRecord's content-hash skip already avoids
            // on the MATCHED path but the upsert (unmatched / soft-PK) path did not. .Get on the dynamic
            // integration column is the sanctioned access here — these runtime-created tables have no
            // generated entity type (the engine already .Set()s the same __mj_integration_* columns).
            const hasHashColumn = entityInfo?.Fields.some(f => f.Name === CONTENT_HASH_COLUMN) ?? false;
            // The hash covers mapped fields only, so it cannot see a source delete flag change (#5202).
            if (hasHashColumn && !this.hasSourceDeleteFlag(entityMap)) {
                const storedHash = entity.Get(CONTENT_HASH_COLUMN);
                if (typeof storedHash === 'string' && storedHash.length > 0
                    && storedHash === ComputeContentHash(record.MappedFields ?? {})) {
                    await this.queueRecordMap(
                        recordMaps, companyIntegration.ID, record.ExternalRecord.ExternalID, entityMap.EntityID,
                        entity.PrimaryKey.KeyValuePairs.map(kv => String(kv.Value)).join('|'), contextUser, 'Adopted',
                    );
                    return 'skipped';
                }
            }
            // Footprint-clean upsert: set only the BUSINESS fields first; if nothing actually changed
            // (dirty tracking after SetEntityFields, BEFORE the always-changing integration metadata),
            // re-establish the possibly-cleared record map and SKIP the write — leaving __mj_UpdatedAt
            // and the integration LastSynced columns untouched, exactly like the content-hash skip path.
            this.setEntityFields(entity, record.MappedFields);
            if (!entity.Dirty && !this.needsSyncStateRepair(entity, entityInfo, record)) {
                await this.queueRecordMap(
                    recordMaps, companyIntegration.ID, record.ExternalRecord.ExternalID, entityMap.EntityID,
                    entity.PrimaryKey.KeyValuePairs.map(kv => String(kv.Value)).join('|'), contextUser, 'Adopted',
                );
                return 'skipped';
            }
        } else {
            entity.NewRecord();
            this.setEntityFields(entity, record.MappedFields);
        }
        this.setStandardIntegrationFields(entity, record, companyIntegration.InstanceCode);

        // A5: Pre-write validation
        this.validateEntity(entity, record.MJEntityName);

        const saved = await entity.Save(this.syncSaveOptions);
        if (!saved) {
            const errMsg = entity.LatestResult?.CompleteMessage ?? 'unknown error';
            const schemaErr = DetectSchemaNotGenerated(record.MJEntityName, errMsg);
            if (schemaErr) throw schemaErr;
            throw new RecordWriteError(`Failed to ${existed ? 'update' : 'create'} ${record.MJEntityName} record: ${errMsg}`, entity.LatestResult?.ConstraintViolation);
        }

        // Use the entity's actual PK as the EntityRecordID in the record map, NOT the external ID.
        // Storing the external ID as EntityRecordID caused UpdateRecord to fail to load the entity
        // (UUID lookup with a HubSpot numeric ID) and fall back here, producing duplicates on every
        // incremental sync. SaveRecordMap is an upsert keyed on (CompanyIntegration, Entity, ExternalID),
        // so this also re-establishes a map that was previously cleared.
        const entityRecordID = entity.PrimaryKey.KeyValuePairs.map(kv => String(kv.Value)).join('|');
        // The prefetch's absence proof is only true until this process inserts the row. A mid-batch
        // flush (MJ_INTEGRATION_BATCH_FLUSH_AT) COMMITS part of a batch; if a later record then fails,
        // the per-record fallback re-applies the whole batch against the SAME precheck — and the
        // committed rows' keys, honestly absent at prefetch time, would still "prove" absent and
        // insert again. Recording the key the moment we create keeps the proof truthful for any
        // replay in this run. Deliberately unconditional on commit outcome: if the group later rolls
        // back, an over-included key merely costs that record one existence load on retry — while an
        // under-included key costs a duplicate row. Only ever err toward the load.
        if (!existed && mappedPK != null && precheck) {
            precheck.Present.add(mappedPK);
        }
        await this.queueRecordMap(
            recordMaps,
            companyIntegration.ID,
            record.ExternalRecord.ExternalID,
            entityMap.EntityID,
            entityRecordID,
            contextUser,
            existed ? 'Adopted' : 'Created'
        );
        return existed ? 'updated' : 'created';
    }

    /**
     * Builds the pipe-joined PK string for a record from its MAPPED fields (case-insensitively), or null
     * when any PK field is absent/blank — i.e. the PK is not carried by the mapped data (server-assigned),
     * so the record is genuinely new and must be inserted. Used by CreateRecord for PK-safe upsert.
     */
    private extractMappedPrimaryKey(record: MappedRecord, pkFields: Array<{ Name: string }>): string | null {
        if (!pkFields.length) return null;
        const fields = record.MappedFields ?? {};
        const lower = new Map<string, unknown>();
        for (const [k, v] of Object.entries(fields)) lower.set(k.toLowerCase(), v);
        const values: string[] = [];
        for (const pk of pkFields) {
            const v = (pk.Name in fields) ? fields[pk.Name] : lower.get(pk.Name.toLowerCase());
            // serializeKeyValue mirrors the write-side coercion (objects → JSON, not "[object Object]")
            // so the load key equals the value stored in the column for object-valued PKs.
            const s = SerializeKeyValue(v);
            if (s === '') return null;
            values.push(s);
        }
        return values.join('|');
    }

    /**
     * True ONLY when the batch prefetch PROVED this record's row does not exist: the prefetch covered
     * every record in the batch AND this key is missing from the rows it found. Anything less is
     * "unknown", and unknown must load — a wrong "absent" turns an update into a duplicate INSERT.
     *
     * `mappedPK` must be the '|'-joined key {@link extractMappedPrimaryKey} returns — the SAME shape
     * {@link PrefetchContentHashes} keys `Present` with (`pkNames.map(n => row[n] ?? '').join('|')`).
     * The first version of this check re-derived a key by indexing that string with PK field names,
     * which evaluates to `''` for every record — so "provably absent" was unconditionally true and
     * every upsert of an existing row became a blind duplicate INSERT. Kept as its own method so the
     * decision is testable against the real extractor's output rather than a re-implementation.
     */
    private isProvablyAbsent(
        mappedPK: string | null,
        precheck: { Present: Set<string>; CoversWholeBatch: boolean } | undefined
    ): boolean {
        return mappedPK != null
            && precheck?.CoversWholeBatch === true
            && !precheck.Present.has(mappedPK);
    }

    /**
     * Updates an existing MJ record with pre-write validation.
     * If the record cannot be loaded (e.g. it was deleted or never fully created),
     * falls back to CreateRecord (upsert behavior).
     */
    private async updateRecord(
        record: MappedRecord,
        companyIntegration: MJCompanyIntegrationEntity,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo,
        precheckHashes?: BatchPrecheck,
        reconciledSkipIds?: string[],
        recordMaps?: RecordMapBatch,
        /** Forwarded to CreateRecord's keyless-key guard on the upsert fallback paths. */
        logger?: SyncLogger
    ): Promise<void> {
        if (!record.MatchedMJRecordID) {
            // No matched ID — upsert by PK (insert; or update/skip if the PK already exists)
            const outcome = await this.createRecord(record, companyIntegration, entityMap, contextUser, recordMaps, logger, precheckHashes);
            if (outcome === 'updated') result.RecordsUpdated++;
            else if (outcome === 'skipped') result.RecordsSkipped++;
            else result.RecordsCreated++;
            return;
        }

        // Content-hash fast path (watermark-less change detection): if the batch
        // prefetch produced a stored hash for this record and it equals the freshly
        // computed hash of the incoming mapped fields, the record is provably
        // unchanged — skip the per-record DB load AND the write. The dirty-flag check
        // below is the fallback for entities without the hash column.
        // Not when the map has a source delete flag (#5202): the hash covers mapped fields only, so a flag
        // that was set or cleared with no mapped field changing would be skipped here.
        if (precheckHashes && !this.hasSourceDeleteFlag(entityMap)) {
            const stored = precheckHashes.Hashes.get(record.MatchedMJRecordID);
            if (stored && stored === ComputeContentHash(record.MappedFields ?? {})) {
                result.RecordsSkipped++;
                // Re-establish the external↔MJ record map even on the content-hash skip. A record can
                // reach UpdateRecord matched by KEY FIELDS / PK (MatchEngine.FindByKeyFields queries the
                // dest table directly, NOT the RecordMap) with NO map row pointing at it — e.g. after the
                // entity maps (and their cascaded record maps) were deleted while the dest rows persisted
                // (a maps delete+re-add, partial cleanup, or a fresh CompanyIntegration over pre-existing
                // rows). Skipping the write here without writing the map leaves the RecordMap empty for
                // every unchanged-but-matched record, so orphan/delete detection and the 1:1 completeness
                // invariant silently degrade. SaveRecordMap is an upsert keyed on
                // (CompanyIntegration, Entity, ExternalID) — idempotent for already-mapped records, and the
                // CreateRecord skip branches already do exactly this. MatchedMJRecordID IS the dest PK
                // (PrimaryKeys order, '|'-joined), which is the EntityRecordID the map stores.
                await this.queueRecordMap(
                    recordMaps, companyIntegration.ID, record.ExternalRecord.ExternalID, entityMap.EntityID,
                    record.MatchedMJRecordID, contextUser, 'Adopted',
                );
                // The record IS still present and confirmed-unchanged on the source — but skipping
                // the write here means SetStandardIntegrationFields never runs, so __mj_integration_
                // LastReconciledAt would freeze at first-sync time. Record the PK so the batch can
                // refresh LastReconciledAt in ONE set-based touch (keeps the skip optimization while
                // keeping the column's "last confirmed present" semantics honest for future
                // unseen-since-last-reconcile logic). No per-row write — see TouchLastReconciledAt.
                if (reconciledSkipIds) reconciledSkipIds.push(record.MatchedMJRecordID);
                return;
            }
        }

        const md = this.ProviderToUse;
        const entity = await md.GetEntityObject(record.MJEntityName, contextUser);
        this.enrolInWriteGroup(entity);
        const entityInfo = md.EntityByName(record.MJEntityName);
        const pkFields = entityInfo?.PrimaryKeys ?? [];
        const loaded = await entity.InnerLoad(this.buildEntityPrimaryKey(record.MatchedMJRecordID, pkFields));
        if (!loaded) {
            // Matched-ID row vanished — fall back to upsert by PK (insert; or update/skip if PK exists)
            const outcome = await this.createRecord(record, companyIntegration, entityMap, contextUser, recordMaps, logger, precheckHashes);
            if (outcome === 'updated') result.RecordsUpdated++;
            else if (outcome === 'skipped') result.RecordsSkipped++;
            else result.RecordsCreated++;
            return;
        }

        // Set only the BUSINESS fields first, and evaluate dirtiness BEFORE the integration
        // bookkeeping columns are stamped. This ordering is the whole point: several
        // __mj_integration_* columns (LastSyncedAt, LastReconciledAt) are set to `new Date()`
        // on every record, so stamping them first made `entity.Dirty` unconditionally true and
        // the check below dead — every matched record rewrote every column on every sync,
        // clobbering concurrent edits to untouched columns and fabricating a record-change row
        // each time. CreateRecord's upsert branch already orders it this way; this is the same
        // footprint-clean rule applied to the matched path.
        this.setEntityFields(entity, record.MappedFields);

        // Skip unchanged records — if no business field values actually changed, don't write.
        // Uses MJ's built-in dirty tracking (zero custom comparison logic). Critical for
        // connectors without server-side date filtering (e.g., YM) where every sync re-fetches
        // all records. Without this, 50k+ records get re-written every run.
        if (!entity.Dirty && !this.needsSyncStateRepair(entity, entityInfo, record)) {
            result.RecordsSkipped++;
            // Re-establish the record map even when the write is skipped — see the content-hash skip
            // above for the full rationale (a key-field/PK match can land here with no map row, and
            // dropping the map silently breaks the 1:1 completeness invariant + orphan detection).
            // The entity is loaded here, so use its actual PK as the EntityRecordID. Idempotent upsert.
            await this.queueRecordMap(
                recordMaps, companyIntegration.ID, record.ExternalRecord.ExternalID, entityMap.EntityID,
                entity.PrimaryKey.KeyValuePairs.map(kv => String(kv.Value)).join('|'), contextUser, 'Adopted',
            );
            // Same reasoning as the content-hash skip: the record IS confirmed present on the
            // source, so let the batch refresh LastReconciledAt in one set-based touch rather
            // than rewriting the row for a timestamp.
            if (reconciledSkipIds) reconciledSkipIds.push(record.MatchedMJRecordID);
            return;
        }

        this.setStandardIntegrationFields(entity, record, companyIntegration.InstanceCode);

        // A5: Pre-write validation
        this.validateEntity(entity, record.MJEntityName);

        const saved = await entity.Save(this.syncSaveOptions);
        if (!saved) {
            const errMsg = entity.LatestResult?.CompleteMessage ?? 'unknown error';
            const schemaErr = DetectSchemaNotGenerated(record.MJEntityName, errMsg);
            if (schemaErr) throw schemaErr;
            throw new RecordWriteError(`Failed to update ${record.MJEntityName} record ${record.MatchedMJRecordID}: ${errMsg}`, entity.LatestResult?.ConstraintViolation);
        }

        // Maintain the external↔MJ record map on UPDATE too, not just on CREATE. A record matched via
        // key fields (MatchEngine.FindByKeyFields queries the dest table directly, NOT the RecordMap)
        // would otherwise be updated with no map ever written — so the RecordMap drifts from the actual
        // rows and orphan/delete detection silently degrades. SaveRecordMap is an upsert keyed on
        // (CompanyIntegration, Entity, ExternalID), so this is idempotent for already-mapped records.
        const entityRecordID = entity.PrimaryKey.KeyValuePairs.map(kv => String(kv.Value)).join('|');
        await this.queueRecordMap(
            recordMaps,
            companyIntegration.ID,
            record.ExternalRecord.ExternalID,
            entityMap.EntityID,
            entityRecordID,
            contextUser,
            'Adopted'
        );
        result.RecordsUpdated++;
    }

    /**
     * Batch-loads the stored `__mj_integration_ContentHash` for the Update records in a
     * batch, keyed by matched MJ record ID. Returns undefined (→ no fast-path skip; the
     * dirty-flag path runs) when the optimization doesn't apply or can't be performed:
     *   - the target entity has no ContentHash column (predates the feature), or
     *   - the entity has a composite PK (we keep the '|'-split out of the fast path), or
     *   - nothing in the batch is an Update with a matched ID, or
     *   - the read fails (best-effort — a logging/optimization read must never break a sync).
     */
    private async prefetchContentHashes(
        batch: MappedRecord[],
        contextUser: UserInfo
    ): Promise<BatchPrecheck | undefined> {
        const entityName = batch[0].MJEntityName;
        const entityInfo = this.ProviderToUse.EntityByName(entityName);
        if (!entityInfo) return undefined;
        if (!entityInfo.Fields?.some(f => f.Name === CONTENT_HASH_COLUMN)) return undefined;
        const pkFields = entityInfo.PrimaryKeys ?? [];
        if (pkFields.length === 0) return undefined;

        // Matched rows contribute the key the matcher already resolved. Unmatched rows contribute
        // the key their MAPPED FIELDS carry (soft-PK tables key on the external id), which is the
        // same key CreateRecord is about to probe for one at a time. Asking for all of them in the
        // one query we are already issuing is what lets that per-record probe be skipped.
        const wanted = new Set<string>();
        let everyRecordCovered = true;
        for (const r of batch) {
            if (r.ChangeType === 'Update' && r.MatchedMJRecordID) {
                wanted.add(r.MatchedMJRecordID);
                continue;
            }
            const mappedPK = this.extractMappedPrimaryKey(r, pkFields);
            if (mappedPK == null) {
                // A destination-generated key (identity / server-assigned UUID) cannot be known
                // before the insert, so this record's existence is genuinely unknowable here.
                everyRecordCovered = false;
                continue;
            }
            // Already the '|'-joined key in pkFields order — add it as-is (see extractMappedPrimaryKey).
            wanted.add(mappedPK);
        }
        const ids = Array.from(wanted);
        if (ids.length === 0) return undefined;
        // Map keys must match `record.MatchedMJRecordID`, which is the PK value(s) joined by '|' in
        // PrimaryKeys order (single value for single-PK, "v1|v2" for composite — see MatchEngine).
        const pkNames = pkFields.map(f => f.Name);

        try {
            const rv = new RunView();
            // MJ#3047: quote the PK identifier(s) via the provider's dialect. A reserved-word PK column
            // (e.g. Zendesk `custom_objects.key`) otherwise produces `WHERE key IN (...)`, which throws
            // and — because this method is best-effort — silently disables the content-hash idempotent
            // skip, re-writing every unchanged record each sync. Dialect-aware (SS `[key]`, PG `"key"`)
            // so it stays valid on both targets (does NOT reintroduce the SS-brackets-break-PG problem).
            const dialect = (this.ProviderToUse as DatabaseProviderBase).Dialect;
            const extraFilter = BuildContentHashPrefetchFilter(pkNames, ids, dialect);
            const res = await rv.RunView<Record<string, string>>({
                EntityName: entityName,
                Fields: [...pkNames, CONTENT_HASH_COLUMN],
                ExtraFilter: extraFilter,
                ResultType: 'simple',
                // A plain RunView is NOT unbounded — it falls back to the entity's UserViewMaxRows
                // (default 1000). This result is what `CoversWholeBatch` absence proofs are judged
                // against, and coverage is computed from the REQUEST side, never reconciled with
                // res.Results.length: a silently truncated response would mark every existing row
                // beyond the cap "provably absent" and re-INSERT it as a duplicate on every sync.
                // Today the apply batch (500) sits under the default cap, so nothing fires — but a
                // 2x margin defended by nothing is not a guard. Same reasoning as baseEngine's own
                // IgnoreMaxRows use, and this file documents the identical trap on the push side.
                IgnoreMaxRows: true,
                // L4 — this prefetch runs once per batch and every batch's filter is unique, so the
                // provider's result cache keeps one entry per batch that is never hit again. Memory
                // then grows O(records processed) for the lifetime of the run, which is how a
                // ~500k-record drain killed a 3.8 GB box: the KERNEL oom-killed the process at
                // ~2.3 GB RSS, twice, BEFORE V8's own ceiling was reached — so no
                // --max-old-space-size value fixes it and box RAM is the binding constraint.
                // BypassCache makes the call O(batch), matching LoadAllRecordMaps below.
                BypassCache: true,
            }, contextUser);
            if (!res.Success) return undefined;
            const Hashes = new Map<string, string>();
            const Present = new Set<string>();
            for (const row of res.Results) {
                // Re-key by the same '|'-join the matcher produced, so the lookup in ApplySingleRecord hits.
                const key = pkNames.map(n => row[n] ?? '').join('|');
                // Presence is recorded for EVERY returned row. A row whose hash is NULL still exists,
                // and treating "no hash" as "no row" would turn an update into a duplicate insert.
                Present.add(key);
                const hash = row[CONTENT_HASH_COLUMN];
                if (typeof hash === 'string' && hash.length > 0) {
                    Hashes.set(key, hash);
                }
            }
            return { Hashes, Present, CoversWholeBatch: everyRecordCovered };
        } catch (err) {
            // MJ#3047 lesson: this best-effort catch was SILENT, so a failing prefetch (e.g. a reserved-word
            // PK producing an invalid WHERE) disabled the content-hash idempotent skip on EVERY sync with
            // nothing surfacing. Surface it at status level so the NEXT silent-degradation of this class is
            // visible in sync logs — the failure mode that let #3047 exist.
            LogStatusEx({ message: `[IntegrationEngine] content-hash prefetch for "${entityName}" failed — idempotent skip disabled this batch (best-effort, sync continues): ${err instanceof Error ? err.message : String(err)}` });
            return undefined; // best-effort — never break a sync over a prefetch failure
        }
    }

    /**
     * Runs Validate() on an entity if the method exists.
     * Throws a validation error with details if validation fails.
     */
    private validateEntity(
        entity: { Validate?: () => ValidationResult | null },
        entityName: string
    ): void {
        if (typeof entity.Validate !== 'function') return;

        const validationResult = entity.Validate();
        if (validationResult && !validationResult.Success) {
            const messages = validationResult.Errors?.map(e => e.Message).join('; ') ?? 'Validation failed';
            throw new Error(`Validation failed for ${entityName}: ${messages}`);
        }
    }

    /**
     * Deletes (or soft-deletes) an MJ record based on the entity map's DeleteBehavior.
     *
     * @returns `deleted` when the row was removed or archived; `refused` when SoftDelete cannot archive
     * because the entity has no tombstone columns (#3528 — reported once per map per run, not counted as a
     * delete); `gone` when the matched row no longer exists in MJ (already deleted — nothing to do, not an
     * error); `failed` otherwise (no map entry, DoNothing, or the write failed).
     */
    private async deleteRecord(
        record: MappedRecord,
        entityMap: ICompanyIntegrationEntityMap,
        contextUser: UserInfo,
        logger?: SyncLogger
    ): Promise<'deleted' | 'refused' | 'gone' | 'failed'> {
        if (!record.MatchedMJRecordID) {
            console.log(`[IntegrationEngine] Skipping delete for ${record.ExternalRecord.ObjectType} ExternalID=${record.ExternalRecord.ExternalID} — no MJ record map entry (record was never synced)`);
            return 'failed';
        }

        if (entityMap.DeleteBehavior === 'DoNothing') return 'failed';

        const md = this.ProviderToUse;
        const entity = await md.GetEntityObject(record.MJEntityName, contextUser);
        this.enrolInWriteGroup(entity);
        const entityInfo = md.EntityByName(record.MJEntityName);
        const pkFields = entityInfo?.PrimaryKeys ?? [];
        const loaded = await entity.InnerLoad(this.buildEntityPrimaryKey(record.MatchedMJRecordID, pkFields));
        if (!loaded) {
            console.log(`[IntegrationEngine] Skipping delete for ${record.MJEntityName} ${record.MatchedMJRecordID} — record not found in MJ DB (may have been deleted already)`);
            return 'gone';
        }

        // SoftDelete = mark the mirror row Archived and keep it; HardDelete physically removes it.
        if (entityMap.DeleteBehavior === 'SoftDelete') {
            const outcome = await this.archiveRecord(entity, entityMap, logger);
            if (outcome === 'failed') {
                const reason = entity.LatestResult?.CompleteMessage ?? 'unknown reason';
                console.warn(`[IntegrationEngine] Soft-delete (archive) failed for ${record.MJEntityName} ${record.MatchedMJRecordID} — ${reason}`);
            }
            return outcome === 'archived' ? 'deleted' : outcome;
        }

        const deleted = await entity.Delete(this.syncDeleteOptions);
        if (!deleted) {
            const reason = entity.LatestResult?.CompleteMessage ?? 'unknown reason';
            console.warn(`[IntegrationEngine] Delete blocked for ${record.MJEntityName} ${record.MatchedMJRecordID} — ${reason}`);
        }
        return deleted ? 'deleted' : 'failed';
    }

    /** Entity maps already warned this run that SoftDelete cannot archive (#3528). Reset per map at each pull. */
    private _softDeleteUnsupportedWarned?: Set<string>;
    private get softDeleteUnsupportedWarned(): Set<string> {
        return (this._softDeleteUnsupportedWarned ??= new Set<string>());
    }

    /**
     * Archives a loaded row: SyncStatus 'Archived', IsTombstoned, and DeletedDetectedAt stamped once (#3528).
     *
     * An entity with none of the tombstone columns cannot be archived — setting nothing and saving a clean
     * entity used to "succeed" and count a delete that never happened. Such a row is refused: no save, no
     * count, no record-map prune, and one `SOFT_DELETE_UNSUPPORTED` warning per map per run.
     */
    private async archiveRecord(
        entity: BaseEntity,
        entityMap: ICompanyIntegrationEntityMap,
        logger?: SyncLogger
    ): Promise<'archived' | 'refused' | 'failed'> {
        const fields = entity.Fields ?? [];
        if (!CanArchive(fields)) {
            this.warnSoftDeleteUnsupported(entityMap, logger);
            return 'refused';
        }
        const hasField = (n: string) => fields.some(f => f.Name === n);
        const now = new Date().toISOString();
        if (hasField('__mj_integration_SyncStatus')) entity.Set('__mj_integration_SyncStatus', 'Archived');
        if (hasField('__mj_integration_LastSyncedAt')) entity.Set('__mj_integration_LastSyncedAt', now);
        if (hasField('__mj_integration_IsTombstoned')) entity.Set('__mj_integration_IsTombstoned', true);
        if (hasField('__mj_integration_DeletedDetectedAt') && !entity.Get('__mj_integration_DeletedDetectedAt')) {
            entity.Set('__mj_integration_DeletedDetectedAt', now);
        }
        return (await entity.Save(this.syncSaveOptions)) ? 'archived' : 'failed';
    }

    private warnSoftDeleteUnsupported(entityMap: ICompanyIntegrationEntityMap, logger?: SyncLogger): void {
        if (this.softDeleteUnsupportedWarned.has(entityMap.ID)) return;
        this.softDeleteUnsupportedWarned.add(entityMap.ID);
        const message =
            `${entityMap.Entity} has no integration tombstone columns, so SoftDelete cannot archive its rows; ` +
            `nothing was deleted. Set DeleteBehavior to DoNothing or HardDelete, or add the columns.`;
        console.warn(`[IntegrationEngine] ${message}`);
        logger?.warning(entityMap.ExternalObjectName ?? entityMap.ID, 'SOFT_DELETE_UNSUPPORTED', message, { entity: entityMap.Entity });
    }

    /**
     * Builds a CompositeKey for a record lookup using the entity's PK field definitions.
     * Supports both single-PK and composite-PK entities. For composite PKs the recordID
     * is expected to be a '|'-delimited string of values in PK-field sequence order —
     * the same format written by BaseRESTIntegrationConnector.ToExternalRecord.
     */
    private buildEntityPrimaryKey(
        recordID: string,
        pkFields: Array<{ Name: string }>
    ): CompositeKey {
        const key = new CompositeKey();
        if (pkFields.length === 0) {
            // Never invent an `ID` column: MJ keys can have any name, and a load against a made-up
            // field fails with "Primary key ID not found in entity ..." — surface the real cause instead.
            throw new Error(`Cannot build a primary key for record '${recordID}': the entity has no primary key fields in metadata.`);
        }
        if (pkFields.length === 1) {
            key.KeyValuePairs.push({ FieldName: pkFields[0].Name, Value: recordID });
        } else {
            const parts = recordID.split('|');
            for (let i = 0; i < pkFields.length; i++) {
                key.KeyValuePairs.push({ FieldName: pkFields[i].Name, Value: parts[i] ?? '' });
            }
        }
        return key;
    }

    /**
     * The exact inverse of {@link BuildEntityPrimaryKey}: the '|'-joined value(s) of a data row's
     * primary-key column(s), in PK-field order — the shape CompanyIntegrationRecordMap.EntityRecordID
     * and a normalized RecordChange.RecordID carry. A single-column key is just its value.
     */
    private composeEntityRecordID(row: Record<string, unknown>, pkFields: Array<{ Name: string }>): string {
        return pkFields.map(pk => SerializeKeyValue(row[pk.Name])).join('|');
    }

    /**
     * Reports ACTIVE field maps whose MJ column does not exist, once per entity map per run.
     *
     * `BaseEntity.Set` no-ops on an unknown field — no throw, no log, no dirty flag — so a map
     * pointing at a column that was never applied (or was renamed) drops its value for every
     * record while the run reports those records as written. Checking it here costs one metadata
     * read and happens before the first fetch, so the warning arrives before the wasted work.
     */
    private warnOnUnbindableFieldMaps(
        entityMap: ICompanyIntegrationEntityMap,
        fieldMaps: ICompanyIntegrationFieldMap[],
        logger?: SyncLogger,
    ): void {
        const entityName = entityMap.Entity ?? '';
        // Diagnostics must never be able to fail a run: an unresolvable entity/provider is reported
        // by the paths that actually need it, and here it simply means there is nothing to check.
        let entityFieldNames: string[] = [];
        try {
            const entityInfo = entityName ? this.ProviderToUse?.EntityByName(entityName) : null;
            entityFieldNames = entityInfo?.Fields?.map(f => f.Name) ?? [];
        } catch {
            return;
        }
        const unbindable = FindUnbindableFieldMaps(fieldMaps, entityFieldNames);
        if (unbindable.length === 0) return;
        logger?.warning(
            entityMap.ExternalObjectName ?? entityMap.ID,
            'FIELD_MAP_DESTINATION_MISSING',
            DescribeUnbindableFieldMaps(unbindable, entityMap.ExternalObjectName ?? entityMap.ID, entityName),
            { fieldMaps: unbindable },
        );
    }

    /**
     * Sets fields on a BaseEntity instance from a field value map.
     */
    private setEntityFields(
        entity: {
            Set(fieldName: string, value: unknown): void;
            Fields?: Array<{ Name: string; EntityFieldInfo?: { Type?: string; AllowsNull?: boolean; MaxLength?: number }; Type?: string }>;
        },
        fields: Record<string, unknown>
    ): void {
        // Build a quick lookup of field types so we can coerce values correctly.
        // Empty strings and common "null sentinel" values from external systems
        // (e.g., Salesforce returns "" for unset lat/lon on some records) MUST
        // become JS null before hitting BaseEntity.Set() — otherwise MJ's SQL
        // provider passes "" into a DECIMAL/INT/DATE column and SQL Server
        // throws "Error converting data type nvarchar to decimal".
        const typeLookup = new Map<string, string>();
        const maxLenLookup = new Map<string, number>();
        for (const f of entity.Fields ?? []) {
            const rawType = f.EntityFieldInfo?.Type ?? f.Type;
            if (rawType) typeLookup.set(f.Name.toLowerCase(), rawType.toLowerCase());
            const ml = f.EntityFieldInfo?.MaxLength;   // already a CHARACTER count (nvarchar bytes→chars); 0 = unlimited
            if (typeof ml === 'number' && ml > 0) maxLenLookup.set(f.Name.toLowerCase(), ml);
        }

        for (const [fieldName, value] of Object.entries(fields)) {
            const key = fieldName.toLowerCase();
            const coerced = this.coerceIncomingValue(value, typeLookup.get(key));
            entity.Set(fieldName, this.enforceValueFit(coerced, typeLookup.get(key), maxLenLookup.get(key), fieldName));
        }
    }

    /**
     * §5/§10/§29 value-fit enforcement: a value that cannot fit its bounded destination column is NOT
     * truncated/clamped (silent corruption) and does NOT widen the column (space is the priority) —
     * instead it raises a {@link ValueFitError}, which ApplySingleRecord catches to SKIP that one record
     * and surface a structured SyncWarning. Two fit failures are enforced: a string wider than its column
     * ({@link StringOverflowError}) and an integer outside its column's range ({@link NumericOverflowError},
     * which would otherwise sink the whole batch at SQL bind time). Values that fit / unlimited columns /
     * non-enforced types pass through unchanged.
     */
    private enforceValueFit(value: unknown, targetType: string | undefined, maxLength: number | undefined, fieldName: string): unknown {
        if (typeof value === 'string' && maxLength !== undefined && value.length > maxLength) {
            throw new StringOverflowError(fieldName, value.length, maxLength);
        }
        if (typeof value === 'number' && Number.isFinite(value) && targetType) {
            const bound = INTEGER_SQL_BOUNDS[targetType.toLowerCase()];
            if (bound && (value < bound.min || value > bound.max)) {
                throw new NumericOverflowError(fieldName, value, targetType);
            }
        }
        return value;
    }

    /**
     * Coerce external values to something MJ's SQL provider can bind safely.
     * The external system has already done its best — this is only a safety
     * net for common edge cases (empty strings for numeric columns, etc.).
     */
    private coerceIncomingValue(value: unknown, targetType?: string): unknown {
        if (value == null) return value;

        // Reject NaN / Infinity for any numeric value before it hits the SQL
        // parameter binder. The mssql driver passes these straight through to
        // SQL Server as 'NaN' / 'Infinity' strings, which then fails decimal
        // conversion. Connectors occasionally surface NaN when the source API
        // returns a sentinel that JSON.parse coerces to NaN, or when arithmetic
        // on missing fields produces it. Better to null than crash the row.
        if (typeof value === 'number' && !Number.isFinite(value)) return null;

        // Structured values (objects/arrays — nested JSON fields from APIs like HubSpot, or the output of
        // ApplySplit/ApplyCustom) cannot bind to a SQL column and would throw at entity.Set(), sinking the
        // whole 500-record batch. Serialize to JSON and let the type handling below place it: a string/text
        // column gets the JSON text; a scalar column won't parse it and nulls it. Grace over a hard failure (§8).
        if (typeof value === 'object' && !(value instanceof Date)) {
            value = JSON.stringify(value);
        }

        // Non-string primitives pass through unchanged (numbers, booleans,
        // Dates, etc.). The mssql driver handles them natively.
        if (typeof value !== 'string') return value;
        const trimmed = value.trim();
        if (trimmed === '') {
            // Empty string → null for ALL types. If the column is non-string and
            // we pass an empty string, SQL Server's implicit conversion fails.
            // If the column IS a string and was nullable, null is still a
            // reasonable representation of "no value".
            return null;
        }
        if (targetType) {
            if (this.isNumericSqlType(targetType)) {
                // Strip common formatting that SI/SF/HubSpot occasionally
                // include in numeric-typed responses: thousands separators,
                // currency symbols, leading +. Trailing % stays as-is —
                // a percent column should be unformatted upstream.
                const cleaned = trimmed.replace(/^\+/, '').replace(/[,$£€¥]/g, '');
                const n = Number(cleaned);
                return Number.isFinite(n) ? n : null;
            }
            if (this.isBooleanSqlType(targetType)) {
                const lower = trimmed.toLowerCase();
                if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 't') return true;
                if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'f') return false;
                return null;
            }
            if (this.isDateSqlType(targetType)) {
                const d = new Date(trimmed);
                return Number.isNaN(d.getTime()) ? null : d;
            }
            return value;
        }
        // No target type info — this happens when the entity's Fields array
        // isn't enriched (e.g. freshly-RSU'd entities before the metadata cache
        // catches up). Without this branch, a SF field typed `double` in
        // describe but returned as "3.14" by the API flows through as an
        // nvarchar → SQL Server throws "Error converting data type nvarchar to
        // decimal". We can't be sure of the target column type here, but shape
        // sniffing is safer than silently handing SQL Server a string: if the
        // incoming value is unambiguously numeric or boolean we coerce,
        // otherwise leave it alone.
        return this.shapeSniffedCoerce(trimmed, value);
    }

    /**
     * Shape-based coercion used only when we have no target type info. Matches
     * JSON-safe number/boolean literals exactly so we don't accidentally coerce
     * legitimately string-shaped IDs that happen to contain digits.
     */
    private shapeSniffedCoerce(trimmed: string, original: string): unknown {
        // Boolean literal
        if (trimmed === 'true') return true;
        if (trimmed === 'false') return false;
        // Strict numeric literal — no leading/trailing characters, finite
        if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
            const n = Number(trimmed);
            if (Number.isFinite(n)) return n;
        }
        return original;
    }

    private isNumericSqlType(t: string): boolean {
        return /decimal|numeric|int|bigint|smallint|tinyint|float|double|real|money/.test(t);
    }

    private isBooleanSqlType(t: string): boolean {
        return /bit|bool/.test(t);
    }

    private isDateSqlType(t: string): boolean {
        return /date|time|timestamp/.test(t);
    }

    /**
     * True when a row whose BUSINESS fields are unchanged still has to be written because its
     * integration sync state is stale — it is tombstoned (the record reappeared on the source),
     * carries a prior error/conflict note, or is not marked Active.
     *
     * Without this, restoring UpdateRecord's dirty check would introduce a regression: before
     * the fix, an unchanged row was rewritten every sync (expensively) and so its tombstone /
     * error state was cleared as a side effect. Skipping the write must not freeze that state.
     * The cost is nil — the entity is already loaded at every call site.
     *
     * `.Get` on the dynamic `__mj_integration_*` columns is the sanctioned access here: these
     * runtime-created target tables have no generated entity type, which is why the engine
     * already `.Set()`s the very same columns in SetStandardIntegrationFields.
     */
    private needsSyncStateRepair(
        entity: { Get(fieldName: string): unknown },
        entityInfo: { Fields: Array<{ Name: string }> } | undefined,
        record?: MappedRecord
    ): boolean {
        if (!entityInfo) return false;
        const has = (name: string) => entityInfo.Fields.some(f => f.Name === name);
        // #5202 — a source-flagged row needs a write until it is tombstoned, and none once it is. This comes
        // first: the tombstone and SyncStatus checks below would otherwise rewrite it on every sync.
        if (record?.SourceDeleted) return !this.isArchived(entity, has);
        if (has('__mj_integration_IsTombstoned') && entity.Get('__mj_integration_IsTombstoned') === true) return true;
        if (has('__mj_integration_SyncMessage') && entity.Get('__mj_integration_SyncMessage') != null) return true;
        if (has('__mj_integration_SyncStatus') && entity.Get('__mj_integration_SyncStatus') !== 'Active') return true;
        // A STALE CONTENT HASH is repair-worthy for the same reason: skipping the write freezes it.
        //
        // The case that produces one is a source that stops sending a column. The mapper OMITS an
        // absent key rather than mapping it to null (a missing value is not a null value), so the
        // recomputed hash differs — but SetEntityFields never touches that column either, so the
        // entity is NOT dirty and the skip above fires. The stored hash is therefore never refreshed
        // and the mismatch is permanent: that row loses the content-hash fast path FOREVER, paying a
        // full load and field-by-field compare on every sync until some other field happens to
        // change. One repair write here re-converges it, and every later sync skips it cheaply.
        //
        // Deliberately NOT treated as "the column is gone" — absence in the data is not evidence of
        // absence in the schema (§ the same rule the field-level deactivation follows). The value is
        // left exactly as it is; only the hash is brought back in line with what we are actually
        // mapping.
        if (record && has(CONTENT_HASH_COLUMN)) {
            const storedHash = entity.Get(CONTENT_HASH_COLUMN);
            if (typeof storedHash === 'string' && storedHash.length > 0
                && storedHash !== ComputeContentHash(record.MappedFields ?? {})) {
                return true;
            }
        }
        return false;
    }

    /**
     * Sets standard integration columns (__mj_integration_*) on target entities.
     * Silently skips if the entity doesn't have these columns (e.g., __mj targets).
     */
    private setStandardIntegrationFields(
        entity: { Set(fieldName: string, value: unknown): void; Get(fieldName: string): unknown; Fields?: Array<{ Name: string }> },
        record: MappedRecord,
        instanceCode?: string | null
    ): void {
        const fieldNames = entity.Fields?.map(f => f.Name) ?? [];
        const hasField = (name: string) => fieldNames.includes(name);

        if (instanceCode?.trim() && hasField(INSTANCE_CODE_COLUMN)) {
            entity.Set(INSTANCE_CODE_COLUMN, instanceCode.trim());
        }
        if (hasField('__mj_integration_LastSyncedAt')) {
            entity.Set('__mj_integration_LastSyncedAt', new Date().toISOString());
        }
        if (hasField('__mj_integration_SyncStatus')) {
            entity.Set('__mj_integration_SyncStatus', 'Active');
        }
        // Snapshot the external values we just synced — the last-known external state,
        // kept independent of any later local edits to the mirror row. Powers
        // watermark-less change detection and the 3-way field-level merge (combine)
        // on bidirectional push (snapshot = common ancestor).
        if (hasField('__mj_integration_LastSyncedSnapshot')) {
            entity.Set('__mj_integration_LastSyncedSnapshot', JSON.stringify(record.MappedFields ?? {}));
        }
        // A clean sync clears any prior conflict/error note.
        if (hasField('__mj_integration_SyncMessage')) {
            entity.Set('__mj_integration_SyncMessage', null);
        }
        // Content hash of the MAPPED values only — the cheap change-detection key for
        // watermark-less sources. On the next sync, a record whose freshly-computed
        // hash equals the stored hash can be skipped without loading it (see
        // PrefetchContentHashes / UpdateRecord). No-op on tables predating the column.
        // Content-hash basis: unmapped/custom keys are EXCLUDED — a newly-appearing custom
        // column must not break the row match (its capture + stats ride CustomKeyStats;
        // promotion + the schema-change watermark reset backfill it properly). Rows whose
        // stored hash predates this basis (overflow folded in) mismatch ONCE, rewrite, and
        // converge on the new basis.
        if (hasField(CONTENT_HASH_COLUMN)) {
            entity.Set(CONTENT_HASH_COLUMN, ComputeContentHash(record.MappedFields ?? {}));
        }
        // Custom-overflow capture (gaps.md §2): park any source keys with no field map as JSON,
        // in THIS same row write (no extra round-trip → a customs-free sync stays byte-identical).
        // Only written when there ARE extras; when empty, this is the signal that no post-sync RSU
        // promotion is needed for this row. Backend staging only — never user-facing metadata until
        // a key is promoted to a real column. No-op on tables predating the column. See CustomOverflow.
        // U4 — reconcile the overflow to THIS record's CURRENT unmapped keys on every write, so a key
        // that vanished from the source is evicted the next time its row is synced instead of sticking
        // around forever (which also lets it be phantom-promoted, U3). reconcileOverflowValue returns
        // null when there are no extras, clearing a prior overflow; it stays byte-identical for a
        // customs-free row (Set(null) on an already-null column is a no-op under dirty tracking).
        if (hasField(CUSTOM_OVERFLOW_COLUMN)) {
            entity.Set(CUSTOM_OVERFLOW_COLUMN, ReconcileOverflowValue(record.UnmappedFields));
        }

        // ── Per-record sync ledger (plan §2.5) ───────────────────────────────────────
        // The external system's version token for optimistic-concurrency on bidirectional
        // push (detects "external changed since we last saw it"). HubSpot et al. expose this
        // as the modified timestamp; sources with no version token leave it null (honest gap).
        const externalVersion = record.ExternalRecord?.ModifiedAt
            ? new Date(record.ExternalRecord.ModifiedAt).toISOString()
            : null;
        if (hasField('__mj_integration_ExternalVersion')) {
            entity.Set('__mj_integration_ExternalVersion', externalVersion);
        }
        // The watermark value we observed for THIS record (per-record, vs the entity-map-level
        // CompanyIntegrationSyncWatermark) — lets a record carry its own last-seen change marker.
        if (hasField('__mj_integration_LastSeenModifiedValue')) {
            entity.Set('__mj_integration_LastSeenModifiedValue', externalVersion);
        }
        // Last time this record was confirmed against the source (every successful pull-apply
        // reconciles it). NOTE: currently updated on full AND incremental syncs; a full-only
        // refinement (to find records unseen since the last full reconcile) is a documented follow-up.
        if (hasField('__mj_integration_LastReconciledAt')) {
            entity.Set('__mj_integration_LastReconciledAt', new Date().toISOString());
        }
        // Which side last wrote this row. This is the pull-apply path → 'Pull'. (A bidirectional
        // push-back path sets 'Push'.) Lets conflict handling know the last writer direction.
        if (hasField('__mj_integration_LastWriterDirection')) {
            entity.Set('__mj_integration_LastWriterDirection', 'Pull');
        }
        // #5202 — the source flags this record deleted under SoftDelete: write it tombstoned, keeping the
        // first DeletedDetectedAt across syncs that still see the flag.
        if (record.SourceDeleted) {
            if (hasField('__mj_integration_SyncStatus')) entity.Set('__mj_integration_SyncStatus', 'Archived');
            if (hasField('__mj_integration_IsTombstoned')) entity.Set('__mj_integration_IsTombstoned', true);
            if (hasField('__mj_integration_DeletedDetectedAt') && !entity.Get('__mj_integration_DeletedDetectedAt')) {
                entity.Set('__mj_integration_DeletedDetectedAt', new Date().toISOString());
            }
            return;
        }
        // A live (non-deleted) record. The soft-delete path flips this to true + stamps
        // DeletedDetectedAt — an explicit, queryable tombstone instead of parsing SyncStatus text.
        // A row coming back to life also clears DeletedDetectedAt, so the tombstone reads as one fact.
        if (hasField('__mj_integration_IsTombstoned')) {
            entity.Set('__mj_integration_IsTombstoned', false);
        }
        if (hasField('__mj_integration_DeletedDetectedAt') && entity.Get('__mj_integration_DeletedDetectedAt')) {
            entity.Set('__mj_integration_DeletedDetectedAt', null);
        }
    }

    /**
     * Reads EVERY record-map row for a (CompanyIntegration, Entity) pair, in pages.
     *
     * A plain `RunView` with no `MaxRows` is NOT unbounded: it falls back to the entity's
     * `UserViewMaxRows`, which defaults to 1000. Both callers of this helper (full-push
     * "what already exists externally" and full-sync orphan detection) treat the result as
     * the complete picture, so a silent truncation at 1000 was a data bug in both directions —
     * duplicate creates on push, and an orphan sweep that cleared only the first 1000 while
     * reporting a clean run.
     *
     * `Complete` is the honest half: paging can still fail part-way, and callers must decide
     * what a partial read means for them rather than acting on it as if it were whole.
     *
     * Seek from the last ID so concurrent inserts before that ID cannot shift later pages.
     * A short page signals completion. Even a keyset read can trigger a separate full-filter
     * count on every full page, so explicitly skip totals and track RowsRead here.
     *
     * **STREAMING, when the caller can use it.** Paging bounds the QUERY, not the resident set: with
     * every page appended to one array, a table with a million mappings for one (CompanyIntegration,
     * Entity) pair holds a million row objects in the heap for the length of the sweep — and neither
     * caller wants the rows. The push path wants a `Map` of two of the three columns; the orphan
     * sweep wants the handful of rows whose external ID is missing from the fetched set. Pass
     * `onPage` and each page is handed over and dropped: `Rows` comes back EMPTY and `RowsRead`
     * carries the count. Omit it and the behaviour is exactly as before (rows accumulated), because
     * the honest reading of "give me everything" is that the caller intends to hold everything.
     */
    private async loadAllRecordMaps(
        companyIntegrationID: string,
        entityID: string,
        contextUser: UserInfo,
        onPage?: (rows: ReadonlyArray<RecordMapRow>) => void,
    ): Promise<{
        Rows: Array<RecordMapRow>;
        /** Rows READ, whether or not they were accumulated — the only row count a streaming caller has. */
        RowsRead: number;
        Complete: boolean;
        Error?: string;
    }> {
        const PAGE_SIZE = IntegrationEngine.RecordMapPageSize;
        // Backstop only: at the default page size this is 50M mappings for one
        // (CompanyIntegration, Entity) pair. It exists so a provider that ignores the seek key
        // cannot spin forever, not as a real limit anyone should reach.
        const MAX_PAGES = 5000;
        const filter = `CompanyIntegrationID='${companyIntegrationID}' AND EntityID='${entityID}'`;

        const rv = new RunView();
        const rows: Array<RecordMapRow> = [];
        let rowsRead = 0;
        let afterID: string | undefined;

        for (let pageNo = 0; pageNo < MAX_PAGES; pageNo++) {
            const page = await rv.RunView<{ ID: string; EntityRecordID: string; ExternalSystemRecordID: string }>({
                EntityName: 'MJ: Company Integration Record Maps',
                ExtraFilter: filter,
                Fields: ['ID', 'EntityRecordID', 'ExternalSystemRecordID', 'Origin'],
                // Keyset requires the sort to be on the PK alone; it is also what makes the seek
                // below well-defined.
                OrderBy: 'ID ASC',
                AfterKey: afterID ? CompositeKey.FromID(afterID) : undefined,
                // An explicit MaxRows already overrides the entity-level UserViewMaxRows cap on a keyset
                // read. Do NOT add IgnoreMaxRows: it drops MaxRows too, so the first "page" becomes the
                // whole record map.
                MaxRows: PAGE_SIZE,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true, // sync decisions must reflect committed record-map state
            }, contextUser);

            if (!page.Success) {
                return { Rows: rows, RowsRead: rowsRead, Complete: false, Error: page.ErrorMessage ?? 'RunView failed' };
            }

            rowsRead += page.Results.length;
            if (onPage) onPage(page.Results);
            // No spread: push(...rows) passes every row as a call argument and throws
            // "Maximum call stack size exceeded" past ~100k rows if a provider returns an oversized page.
            else for (const row of page.Results) rows.push(row);
            if (page.Results.length < PAGE_SIZE) return { Rows: rows, RowsRead: rowsRead, Complete: true };
            afterID = page.Results[page.Results.length - 1].ID;
        }

        // Fell out of the loop with full pages still coming: either a genuinely enormous map or a
        // provider that ignored the seek key. Either way we do NOT have the complete picture, and
        // saying so is the whole point of the Complete flag.
        return {
            Rows: rows,
            RowsRead: rowsRead,
            Complete: false,
            Error: `Record-map paging exceeded ${MAX_PAGES} pages (${rowsRead} rows read) without reaching the end.`,
        };
    }

    /**
     * Records an external↔MJ mapping — batched when the apply pass supplied a writer, direct
     * otherwise.
     *
     * The batched form exists because the per-record `SaveRecordMap`
     * below costs three round trips, paid for every record the sync touches including the ones it
     * decides not to change. The `recordMaps` parameter is optional so that callers outside the
     * batched apply pass (and every existing test) keep the original immediate-write behaviour.
     */
    private async queueRecordMap(
        recordMaps: RecordMapBatch | undefined,
        companyIntegrationID: string,
        externalID: string,
        entityID: string,
        entityRecordID: string,
        contextUser: UserInfo,
        origin: RecordMapOrigin
    ): Promise<void> {
        if (recordMaps) {
            // Queue only — the apply loop flushes after the batch transaction commits. Writing here
            // (or auto-flushing on a full chunk) would put map rows inside a transaction that
            // Discard() can no longer take back on rollback.
            recordMaps.Queue({ EntityID: entityID, ExternalID: externalID, EntityRecordID: entityRecordID, Origin: origin });
            return;
        }
        await this.saveRecordMap(companyIntegrationID, externalID, entityID, entityRecordID, contextUser, origin);
    }

    /**
     * Creates or updates a CompanyIntegrationRecordMap entry to track the external↔MJ mapping.
     */
    private async saveRecordMap(
        companyIntegrationID: string,
        externalID: string,
        entityID: string,
        entityRecordID: string,
        contextUser: UserInfo,
        origin: RecordMapOrigin
    ): Promise<void> {
        const md = this.ProviderToUse;
        const recordMap = await md.GetEntityObject<MJCompanyIntegrationRecordMapEntity>(
            'MJ: Company Integration Record Maps',
            contextUser
        );

        // Upsert by identity: one row per (CompanyIntegration, Entity, external record).
        // The prior always-NewRecord() behavior created a duplicate map row whenever a
        // record fell through to this path again (e.g. matching missed), which then made
        // every by-external-ID lookup ambiguous. Look up an existing mapping first.
        // Quoted the same way the batched read quotes it — this is `RecordMapBatch`'s fallback path,
        // so a value the batch would have found here must be found here too, or the fallback
        // re-creates the very duplicate the upsert exists to prevent.
        const quotedExternalID = md instanceof DatabaseProviderBase
            ? QuoteTextLiteral(externalID, md.Dialect)
            : `'${externalID.replace(/'/g, "''")}'`;
        const rv = new RunView();
        const existing = await rv.RunView<{ ID: string; EntityRecordID: string }>({
            EntityName: 'MJ: Company Integration Record Maps',
            ExtraFilter: `CompanyIntegrationID='${companyIntegrationID}' AND EntityID='${entityID}' AND ExternalSystemRecordID=${quotedExternalID}`,
            Fields: ['ID', 'EntityRecordID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true, // upsert-by-identity: a stale miss here re-creates a duplicate record map
        }, contextUser);

        if (existing.Success && existing.Results.length > 0) {
            // The row already says exactly this. On an incremental sync that is nearly every record
            // — mappings are stable — and the Load + Save this path used to do anyway were two more
            // round trips to change nothing, plus a meaningless __mj_UpdatedAt bump on every synced
            // record's map row. The batched writer (RecordMapBatch.flushChunk) has always skipped
            // this case; the per-record fallback now agrees with it.
            if (existing.Results[0].EntityRecordID === entityRecordID) return;
            const loaded = await recordMap.Load(existing.Results[0].ID);
            if (!loaded) {
                recordMap.NewRecord();
                recordMap.Origin = origin;
            }
        } else {
            recordMap.NewRecord();
            // An existing mapping keeps the origin it was written with (#3528).
            recordMap.Origin = origin;
        }

        recordMap.CompanyIntegrationID = companyIntegrationID;
        recordMap.ExternalSystemRecordID = externalID;
        recordMap.EntityID = entityID;
        recordMap.EntityRecordID = entityRecordID;

        // When a batch's write group is active, the map row travels in it with the entity saves
        // instead of paying its own round trip and commit. Its key is client-generated by
        // NewRecord(), so the "primary key exists before Submit" rule in enrolInWriteGroup holds.
        // Outside a group (every current caller) this is a no-op and the save is immediate.
        this.enrolInWriteGroup(recordMap);
        const saved = await recordMap.Save();
        if (!saved) {
            throw new RecordWriteError(
                `Failed to save record map for external ID ${externalID}: ${recordMap.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                recordMap.LatestResult?.ConstraintViolation,
            );
        }
    }

    /**
     * Creates a CompanyIntegrationRunDetail record for audit/reporting.
     */
    private async createRunDetail(
        run: MJCompanyIntegrationRunEntity,
        entityMap: ICompanyIntegrationEntityMap,
        result: SyncResult,
        contextUser: UserInfo
    ): Promise<void> {
        const md = this.ProviderToUse;
        const detail = await md.GetEntityObject<MJCompanyIntegrationRunDetailEntity>(
            'MJ: Company Integration Run Details',
            contextUser
        );
        detail.NewRecord();
        detail.CompanyIntegrationRunID = run.ID;
        detail.EntityID = entityMap.EntityID;
        // Stamp the EntityMapID (NOT just the EntityID) into the free-form RecordID so resume
        // can correlate completion per entity MAP. Two distinct maps can target the same MJ Entity
        // (CompanyIntegrationEntityMap has no unique (CompanyIntegrationID, EntityID) constraint),
        // so keying resume on EntityID alone could wrongly skip a second still-pending map sharing
        // that entity. Format: 'EntityMap:<id>|Processed:<n>'. ResumeOrphanedSyncs parses this.
        detail.RecordID = `EntityMap:${entityMap.ID}|Processed:${result.RecordsProcessed}`;
        detail.Action = result.RecordsCreated > 0 ? 'INSERT' : 'UPDATE';
        detail.IsSuccess = result.RecordsErrored === 0;

        // Retry: this row IS the per-entity-map audit trail the GraphQL GetRun API reads. A lost save
        // makes a working sync look like it processed zero maps. Retry transient failures before giving up.
        try {
            await WithRetry(
                async () => {
                    // Same rule as the record map: inside an active write group it travels with
                    // the batch; outside one (every current caller) it saves immediately.
                    this.enrolInWriteGroup(detail);
                    const ok = await detail.Save();
                    if (!ok) throw new Error(detail.LatestResult?.CompleteMessage ?? 'detail.Save() returned false');
                    return true;
                },
                { MaxAttempts: 3, InitialBackoffMs: 500, MaxBackoffMs: 5000, JitterFraction: 0.1 },
            );
        } catch (detailErr) {
            console.error(
                `[IntegrationEngine] Failed to save run detail for entity map ${entityMap.ID} after retries: ` +
                `${detailErr instanceof Error ? detailErr.message : String(detailErr)}. ` +
                `The run's per-map audit row is missing; GetRun will under-report processed maps.`
            );
        }
    }

    /**
     * Merges an entity-map-level result into the aggregate result.
     */
    /**
     * Warn on the run's own stream when the host is running out of memory or disk, and report
     * whether memory pressure is present so the caller can shed load.
     *
     * plan.md line 158 wants the user told, and the only moment that is useful is BEFORE the
     * failure. Emitted at an entity-map boundary because that is a natural checkpoint - the
     * measurement is cheap but not free, and per-record would be absurd.
     *
     * The WARNING is once per code per run - repeating it every map would bury the run's real
     * events, and the condition does not become more true by being restated. The RETURN VALUE is
     * not: it reports the CURRENT reading every time, because the AIMD cap has to keep being told.
     * Telling it once would cut concurrency a single step and then ramp straight back up into the
     * same wall.
     *
     * Measured even with no logger. A sync with nowhere to write warnings is still a sync that can
     * be killed, and the throttle is what keeps it alive.
     */
    private async warnOnResourcePressure(logger: SyncLogger | undefined, warned: Set<string>, governorShedding = false): Promise<boolean> {
        try {
            const findings = EvaluatePressure(await ReadResourcePressure());
            let memoryPressure = false;
            for (const f of findings) {
                const isMemory = f.Code === 'HOST_MEMORY_PRESSURE';
                if (isMemory) memoryPressure = true;
                if (!logger || warned.has(f.Code)) continue;
                warned.add(f.Code);
                // Carry what we DID, not only what we saw: a customer watching a sync get slower
                // should be able to tell that the slowdown and the warning are one event, not two
                // problems. Deliberately a field on the existing warning rather than a new event
                // type - SyncLogEvent is a closed union every client matches on.
                logger.warning('sync', f.Code, f.Message, {
                    fraction: f.Fraction,
                    ...(isMemory && !governorShedding ? { action: 'reduced-concurrency' } : {}),
                });
            }
            return memoryPressure;
        } catch {
            // Measuring headroom must never be the thing that ends a sync - and must never be the
            // thing that throttles it either, so an unreadable measurement reports no pressure.
            return false;
        }
    }

    private mergeResult(aggregate: SyncResult, mapResult: SyncResult): void {
        aggregate.RecordsProcessed += mapResult.RecordsProcessed;
        aggregate.RecordsCreated += mapResult.RecordsCreated;
        aggregate.RecordsUpdated += mapResult.RecordsUpdated;
        aggregate.RecordsDeleted += mapResult.RecordsDeleted;
        aggregate.RecordsErrored += mapResult.RecordsErrored;   // true count, always exact
        aggregate.RecordsSkipped += mapResult.RecordsSkipped;
        // Keep mergeResult pure: live snapshot totals are derived by SyncProgressAggregator
        // so single-map bidirectional pull+push merges never overwrite run-level progress.

        if (aggregate.Errors.length < MAX_AGGREGATE_ERRORS && mapResult.Errors.length > 0) {
            const room = MAX_AGGREGATE_ERRORS - aggregate.Errors.length;
            aggregate.Errors.push(...mapResult.Errors.slice(0, room));
        }

        // MJ-RUN-4: the per-map result is where an object is marked incomplete, and the run total is
        // what the completion message reads. Without this the list never left the map that set it.
        for (const name of mapResult.IncompleteObjects ?? []) this.markIncomplete(aggregate, name);

        if (mapResult.RecordsErrored > 0) {
            aggregate.Success = false;
        }

        // Merge custom-key stats (out-of-band candidates) by entity name. Two maps
        // targeting the SAME entity merge per-key: occurrences/totals sum, max length wins,
        // samples concat under the same bounded cap.
        if (mapResult.CustomKeyStats) {
            aggregate.CustomKeyStats ??= {};
            for (const [entityName, stats] of Object.entries(mapResult.CustomKeyStats)) {
                const existing = aggregate.CustomKeyStats[entityName];
                if (!existing) {
                    aggregate.CustomKeyStats[entityName] = stats;
                    continue;
                }
                const byKey = new Map(existing.map(s => [s.Key, s]));
                for (const s of stats) {
                    const prior = byKey.get(s.Key);
                    if (!prior) {
                        byKey.set(s.Key, s);
                    } else {
                        prior.Occurrences += s.Occurrences;
                        prior.TotalRecords += s.TotalRecords;
                        prior.MaxLength = Math.max(prior.MaxLength, s.MaxLength);
                        const room = 20 - prior.SampleValues.length;
                        if (room > 0) prior.SampleValues.push(...s.SampleValues.slice(0, room));
                    }
                }
                aggregate.CustomKeyStats[entityName] = [...byKey.values()].sort((a, b) => a.Key.localeCompare(b.Key));
            }
        }
    }

    /**
     * Builds a per-entity-map result summary from the entity map and its sync result.
     */
    private buildEntityMapResult(
        entityMap: ICompanyIntegrationEntityMap,
        mapResult: SyncResult,
        duration?: number
    ): EntityMapSyncResult {
        return {
            EntityMapID: entityMap.ID,
            ExternalObjectName: entityMap.ExternalObjectName ?? '',
            EntityName: entityMap.Entity ?? '',
            Success: mapResult.RecordsErrored === 0,
            RecordsProcessed: mapResult.RecordsProcessed,
            RecordsCreated: mapResult.RecordsCreated,
            RecordsUpdated: mapResult.RecordsUpdated,
            RecordsDeleted: mapResult.RecordsDeleted,
            RecordsErrored: mapResult.RecordsErrored,
            RecordsSkipped: mapResult.RecordsSkipped,
            Duration: duration,
        };
    }

    /**
     * Finalizes a successful run with aggregate totals and emits a completion notification.
     */
    private async finalizeRun(
        run: MJCompanyIntegrationRunEntity,
        result: SyncResult,
        contextUser: UserInfo,
        onNotification?: OnNotificationCallback,
        aborted?: boolean
    ): Promise<void> {
        run.EndedAt = new Date();
        run.TotalRecords = result.RecordsProcessed;
        run.AnalyticsJSON = result.Analytics ? JSON.stringify(result.Analytics) : null;
        // A cancelled run is neither a success nor a failure, and 'Cancelled' is now a first-class
        // value in the Status list — so record it as itself. Previously this had to be 'Failed' with
        // an explanatory ErrorLog, which meant every health/cadence consumer counted deliberate
        // cancellations as errors unless it string-matched that text. The ErrorLog is still written
        // (it carries the reason), and the durable progress artifact still carries
        // exitReason='aborted' (see finalizeSyncProgress).
        // Held in a local so the release below sends the SAME value. Deriving it there from
        // `run.Status` with a two-way test collapsed everything non-Success to 'Failed', which would
        // have overwritten 'Cancelled' in the release UPDATE — the sproc assigns Status = @FinalStatus,
        // so the row's carefully-set status would be undone one statement later.
        let terminalStatus: TerminalRunStatus;
        if (aborted) {
            terminalStatus = 'Cancelled';
            run.ErrorLog = result.ErrorMessage ?? 'Sync cancelled by user';
        } else {
            terminalStatus = RunFailed(result) ? 'Failed' : 'Success';
            if (result.Errors.length > 0) {
                run.ErrorLog = JSON.stringify(result.Errors.slice(0, 100));
            }
        }
        run.Status = terminalStatus;
        // The generated spUpdate writes EVERY column from the entity's in-memory state.
        // This run entity was loaded BEFORE the claim, so without a sync its ownership
        // columns (FenceToken 0, OwnerToken null, stale lease) would clobber the DB's live
        // values on save — silently un-fencing the run. Sync them to the service's
        // last-known-authoritative values first; Release() below then clears ownership
        // atomically (token-checked, so a stale holder's release no-ops).
        const ownership = this.currentRunContext?.ownership;
        const snap = this.currentRunContext?.progressSnapshot;
        const finalProgressJSON = snap ? JSON.stringify(snap) : undefined;
        if (ownership) {
            await ownership.FlushProgress();
            ownership.StopHeartbeat();
            ownership.SyncEntityOwnershipFields(run, finalProgressJSON);
        } else if (finalProgressJSON !== undefined) {
            run.ProgressJSON = finalProgressJSON;
        }

        // Retry the finalize save: a failed save leaves the run 'In Progress', which ResumeOrphanedSyncs
        // re-queues on next startup → the whole sync re-runs (re-fetch + re-apply). Worth a few retries to
        // make the terminal status durable. Both a thrown infra error and a `false` logical-failure retry.
        try {
            await WithRetry(
                async () => {
                    const ok = await run.Save();
                    if (!ok) throw new Error(run.LatestResult?.CompleteMessage ?? 'run.Save() returned false');
                    return true;
                },
                { MaxAttempts: 3, InitialBackoffMs: 500, MaxBackoffMs: 5000, JitterFraction: 0.1 },
            );
        } catch (saveErr) {
            console.error(
                `[IntegrationEngine] Failed to finalize run ${run.ID} after retries: ` +
                `${saveErr instanceof Error ? saveErr.message : String(saveErr)}. ` +
                `Run may remain 'In Progress' and be re-queued as orphaned on next startup.`
            );
        }

        // Terminal release: clear OwnerToken/LeaseExpiresAt and (re-)stamp the final status
        // in one token-checked statement, so the row is immediately claimable-clean.
        if (ownership) {
            try {
                await ownership.Release(terminalStatus);
            } catch (releaseErr) {
                console.warn(`[IntegrationEngine] Run ${run.ID} release failed (non-fatal — lease will simply expire): ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`);
            }
        }

        if (onNotification) {
            const notification = this.buildCompletionNotification(run, result);
            this.safeNotify(onNotification, notification);
        }

        // Retention: keep the run-history audit tables bounded (best-effort; never fails the sync).
        await this.pruneOldRunHistory(run, contextUser);
    }

    /**
     * Retention: prune old CompanyIntegrationRun + RunDetail rows for THIS connection so the audit
     * tables don't grow without bound (a row accumulates per sync forever otherwise — the unbounded-log
     * gap). Keeps the `MJ_INTEGRATION_MAX_RUNS_PER_CI` most-recent runs (default 100; <=0 disables).
     * Uses dialect-safe BULK DELETEs — NOT per-row BaseEntity.Delete, which would just shift the
     * unbounded growth into RecordChanges. Best-effort: a prune failure must NEVER fail a sync that
     * already landed data, and one bulk statement drains a large backlog in a single round-trip.
     */
    private async pruneOldRunHistory(run: MJCompanyIntegrationRunEntity, contextUser: UserInfo): Promise<void> {
        const keep = parseInt(process.env.MJ_INTEGRATION_MAX_RUNS_PER_CI ?? '100', 10);
        if (!Number.isFinite(keep) || keep <= 0) return; // retention disabled
        try {
            const md = this.ProviderToUse;
            const runInfo = run.EntityInfo;
            const detailInfo = md.EntityByName('MJ: Company Integration Run Details');
            const ciId = run.CompanyIntegrationID;
            if (!runInfo?.SchemaName || !runInfo.BaseTable || !runInfo.PrimaryKeys?.length) return;
            if (!detailInfo?.SchemaName || !detailInfo.BaseTable || !ciId) return;

            // Cutoff = StartedAt of the Nth-most-recent run for this CI. If there aren't MORE than
            // `keep` runs, there's nothing to prune. Reads `keep + 1` rows and counts them.
            const recent = await new RunView().RunView<{ StartedAt: Date | string }>({
                EntityName: runInfo.Name,
                ExtraFilter: `CompanyIntegrationID='${String(ciId).replace(/'/g, "''")}'`,
                OrderBy: 'StartedAt DESC',
                Fields: ['StartedAt'],
                MaxRows: keep + 1,
                ResultType: 'simple',
            }, contextUser);
            if (!recent.Success || (recent.Results?.length ?? 0) <= keep) return;
            const cutoffRaw = recent.Results[keep - 1]?.StartedAt;
            if (!cutoffRaw) return;

            const provider = md as DatabaseProviderBase;
            const d = provider.Dialect;
            const runTable = `${d.QuoteIdentifier(runInfo.SchemaName)}.${d.QuoteIdentifier(runInfo.BaseTable)}`;
            const detailTable = `${d.QuoteIdentifier(detailInfo.SchemaName)}.${d.QuoteIdentifier(detailInfo.BaseTable)}`;
            const runPk = d.QuoteIdentifier(runInfo.FirstPrimaryKey.Name); // first-pk-ok: runInfo is MJ: Company Integration Runs (core entity, single ID key), the FK target of Run Details.CompanyIntegrationRunID
            const ciCol = d.QuoteIdentifier('CompanyIntegrationID');
            const startedCol = d.QuoteIdentifier('StartedAt');
            const detailFk = d.QuoteIdentifier('CompanyIntegrationRunID');
            const ci = d.QuoteStringLiteral(String(ciId));
            const cut = d.QuoteStringLiteral(new Date(cutoffRaw).toISOString());
            const oldRuns = `SELECT ${runPk} FROM ${runTable} WHERE ${ciCol}=${ci} AND ${startedCol} < ${cut}`;

            // Details first (FK → run; these entities don't cascade-delete), then the runs.
            await provider.ExecuteSQL(`DELETE FROM ${detailTable} WHERE ${detailFk} IN (${oldRuns})`, undefined, undefined, contextUser);
            await provider.ExecuteSQL(`DELETE FROM ${runTable} WHERE ${ciCol}=${ci} AND ${startedCol} < ${cut}`, undefined, undefined, contextUser);
        } catch (err) {
            console.warn(`[IntegrationEngine] Run-history retention prune skipped: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /**
     * Marks a run as failed after an unrecoverable error and emits a failure notification.
     */
    private async failRun(
        run: MJCompanyIntegrationRunEntity,
        err: unknown,
        _contextUser: UserInfo,
        onNotification?: OnNotificationCallback
    ): Promise<void> {
        run.EndedAt = new Date();
        run.Status = 'Failed';
        run.ErrorLog = err instanceof Error ? err.message : String(err);
        // Same full-row-save hazard as FinalizeRun: sync the in-memory ownership columns to the
        // claim's live values before Save, then release (token-checked — a fenced-out holder no-ops).
        const ownership = this.currentRunContext?.ownership;
        const snap = this.currentRunContext?.progressSnapshot;
        const failProgressJSON = snap ? JSON.stringify(snap) : undefined;
        if (ownership) {
            await ownership.FlushProgress();
            ownership.StopHeartbeat();
            ownership.SyncEntityOwnershipFields(run, failProgressJSON);
        } else if (failProgressJSON !== undefined) {
            run.ProgressJSON = failProgressJSON;
        }
        await run.Save();
        if (ownership) {
            try { await ownership.Release('Failed'); } catch { /* non-fatal — lease will expire */ }
        }

        if (onNotification) {
            const failResult: SyncResult = {
                Success: false,
                RecordsProcessed: 0,
                RecordsCreated: 0,
                RecordsUpdated: 0,
                RecordsDeleted: 0,
                RecordsErrored: 0,
                RecordsSkipped: 0,
                Errors: [],
            };
            const notification = this.buildFailureNotification(run, err, failResult);
            this.safeNotify(onNotification, notification);
        }
    }

    /**
     * Builds a SyncNotification for a completed run (success or completed-with-errors).
     */
    private buildCompletionNotification(
        run: MJCompanyIntegrationRunEntity,
        result: SyncResult
    ): SyncNotification {
        const hasErrors = result.RecordsErrored > 0;
        const event = hasErrors ? 'SyncCompletedWithErrors' : 'SyncCompleted';
        const severity = hasErrors ? 'Warning' : 'Info';
        const integrationName = run.Get('Integration') ?? 'Unknown Integration';
        const subject = hasErrors
            ? `Integration Sync Completed with Errors: ${integrationName}`
            : `Integration Sync Completed: ${integrationName}`;

        const body = this.buildSyncResultBody(integrationName, result);

        return {
            Event: event,
            Severity: severity,
            CompanyIntegrationID: run.CompanyIntegrationID,
            RunID: run.ID,
            Subject: subject,
            Body: body,
            Result: result,
            OccurredAt: new Date(),
        };
    }

    /**
     * Builds a SyncNotification for a catastrophically failed run.
     */
    private buildFailureNotification(
        run: MJCompanyIntegrationRunEntity,
        err: unknown,
        result: SyncResult
    ): SyncNotification {
        const integrationName = run.Get('Integration') ?? 'Unknown Integration';
        const errorMessage = err instanceof Error ? err.message : String(err);
        const subject = `Integration Sync Failed: ${integrationName}`;
        const body = [
            `Integration: ${integrationName}`,
            `Status: Failed`,
            `Error: ${errorMessage}`,
            `Time: ${new Date().toISOString()}`,
        ].join('\n');

        return {
            Event: 'SyncFailed',
            Severity: 'Error',
            CompanyIntegrationID: run.CompanyIntegrationID,
            RunID: run.ID,
            Subject: subject,
            Body: body,
            Result: result,
            OccurredAt: new Date(),
        };
    }

    /**
     * Formats a human-readable sync result body for notification messages.
     */
    private buildSyncResultBody(integrationName: string, result: SyncResult): string {
        const lines = [
            `Integration: ${integrationName}`,
            `Status: ${result.RecordsErrored > 0 ? 'Completed with errors' : 'Success'}`,
            '',
            'Record Counts:',
            `  Processed:  ${result.RecordsProcessed}`,
            `  Created:    ${result.RecordsCreated}`,
            `  Updated:    ${result.RecordsUpdated}`,
            `  Deleted:    ${result.RecordsDeleted}`,
            `  Skipped:    ${result.RecordsSkipped}`,
        ];
        if (result.RecordsErrored > 0) {
            lines.push(`  Errors:     ${result.RecordsErrored}`);
            if (result.Errors.length > 0) {
                lines.push('', 'Error Summary (first 5):');
                for (const e of result.Errors.slice(0, 5)) {
                    lines.push(`  [${e.ErrorCode}] ${e.ExternalID}: ${e.ErrorMessage}`);
                }
            }
        }
        lines.push('', `Completed at: ${new Date().toISOString()}`);
        return lines.join('\n');
    }

    /**
     * Invokes the notification callback without propagating exceptions.
     */
    private safeNotify(callback: OnNotificationCallback, notification: SyncNotification): void {
        try {
            callback(notification);
        } catch (notifyErr) {
            console.warn('[IntegrationEngine] Notification callback threw:', notifyErr);
        }
    }

    /**
     * Invokes the post-sync custom-column promotion hook (gaps.md §2 / M2) without ever
     * propagating an exception into the sync — a promotion failure must never fail a sync that
     * already landed its data. Returns undefined when no hook is registered (a no-op host) or
     * the hook throws. The hook is self-gated: a customs-free sync does no work.
     */
    private async invokePostSyncPromotionSafe(
        companyIntegrationID: string,
        contextUser: UserInfo,
        result: SyncResult
    ): Promise<SchemaPromotionResult | undefined> {
        if (!this.postSyncSchemaPromotionCallback) return undefined;
        try {
            const syncedEntityNames = [
                ...new Set((result.EntityMapResults ?? []).map(r => r.EntityName).filter(Boolean)),
            ];
            return await this.postSyncSchemaPromotionCallback({
                CompanyIntegrationID: companyIntegrationID,
                ContextUser: contextUser,
                SyncedEntityNames: syncedEntityNames,
                Provider: this.currentRunContext?.provider,
                // The run's in-memory custom-key candidates — needed because the
                // overflow-column scan alone under-reports once the hash basis excludes
                // overflow (skipped rows never write their overflow JSON).
                CustomKeyStats: result.CustomKeyStats,
            });
        } catch (promoteErr) {
            console.warn('[IntegrationEngine] Post-sync schema promotion callback threw:', promoteErr);
            return undefined;
        }
    }

    // ── Composition: delegate metadata to IntegrationEngineBase ───────

    protected get Base(): IntegrationEngineBase {
        return IntegrationEngineBase.Instance;
    }

    /**
     * Configures the engine by loading all integration metadata.
     * Delegates to IntegrationEngineBase.Config().
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await IntegrationEngineBase.Instance.Config(forceRefresh ?? false, contextUser, provider);
    }

    // ── Metadata Accessors (delegated to Base) ────────────────────────

    public get Integrations(): MJIntegrationEntity[] {
        return this.Base.Integrations;
    }

    public get SourceTypes(): MJIntegrationSourceTypeEntity[] {
        return this.Base.SourceTypes;
    }

    public get CompanyIntegrations(): MJCompanyIntegrationEntity[] {
        return this.Base.CompanyIntegrations;
    }

    public get EntityMaps(): MJCompanyIntegrationEntityMapEntity[] {
        return this.Base.EntityMaps;
    }

    public get Watermarks(): MJCompanyIntegrationSyncWatermarkEntity[] {
        return this.Base.Watermarks;
    }

    // ── Convenience Lookups (delegated to Base) ───────────────────────

    public GetIntegrationByID(id: string): MJIntegrationEntity | undefined {
        return this.Base.GetIntegrationByID(id);
    }

    public GetIntegrationByName(name: string): MJIntegrationEntity | undefined {
        return this.Base.GetIntegrationByName(name);
    }

    public GetCompanyIntegrationByID(id: string): MJCompanyIntegrationEntity | undefined {
        return this.Base.GetCompanyIntegrationByID(id);
    }

    public GetCompanyIntegrationsByIntegrationID(integrationID: string): MJCompanyIntegrationEntity[] {
        return this.Base.GetCompanyIntegrationsByIntegrationID(integrationID);
    }

    public GetEntityMapsForCompanyIntegration(companyIntegrationID: string): MJCompanyIntegrationEntityMapEntity[] {
        return this.Base.GetEntityMapsForCompanyIntegration(companyIntegrationID);
    }

    public LoadFieldMapsForEntityMap(entityMapID: string, contextUser?: UserInfo): Promise<MJCompanyIntegrationFieldMapEntity[]> {
        return this.Base.LoadFieldMapsForEntityMap(entityMapID, contextUser);
    }

    public GetEnabledEntityMaps(companyIntegrationID: string): MJCompanyIntegrationEntityMapEntity[] {
        return this.Base.GetEnabledEntityMaps(companyIntegrationID);
    }

    public GetIntegrationForCompanyIntegration(companyIntegrationID: string): MJIntegrationEntity | undefined {
        return this.Base.GetIntegrationForCompanyIntegration(companyIntegrationID);
    }

    // ── Integration Object Metadata (delegated to Base) ──────────────

    public get IntegrationObjects(): MJIntegrationObjectEntity[] {
        return this.Base.IntegrationObjects;
    }

    public get IntegrationObjectFields(): MJIntegrationObjectFieldEntity[] {
        return this.Base.IntegrationObjectFields;
    }

    public GetIntegrationObjectsByIntegrationID(integrationID: string): MJIntegrationObjectEntity[] {
        return this.Base.GetIntegrationObjectsByIntegrationID(integrationID);
    }

    public GetIntegrationObject(integrationID: string, objectName: string): MJIntegrationObjectEntity | undefined {
        return this.Base.GetIntegrationObject(integrationID, objectName);
    }

    /** See {@link IntegrationEngineBase.GetSharedIntegrationObjectID}. */
    public GetSharedIntegrationObjectID(integrationID: string, objectName: string): string | null {
        return this.Base.GetSharedIntegrationObjectID(integrationID, objectName);
    }

    /** See {@link IntegrationEngineBase.GetDeclaredFieldsForDrift}. */
    public GetDeclaredFieldsForDrift(objectID: string): DeclaredDriftField[] {
        return this.Base.GetDeclaredFieldsForDrift(objectID);
    }

    public GetIntegrationObjectByID(objectID: string): MJIntegrationObjectEntity | undefined {
        return this.Base.GetIntegrationObjectByID(objectID);
    }

    public GetIntegrationObjectFields(objectID: string): MJIntegrationObjectFieldEntity[] {
        return this.Base.GetIntegrationObjectFields(objectID);
    }

    /** Delegates to IntegrationEngineBase.GetRelatedIntegrationObjectIDs — an object's FK parents. */
    public GetRelatedIntegrationObjectIDs(objectID: string): string[] {
        return this.Base.GetRelatedIntegrationObjectIDs(objectID);
    }

    /**
     * Source field names the connector declared as SyncDirective 'Exclude' for one
     * integration object, read from IntegrationObjectField.Configuration. Empty set
     * on any lookup miss (unknown object, no fields, no integration id) - a failed
     * lookup must never widen or narrow the sync beyond its declared behaviour.
     */
    public ResolveExcludedSourceNames(integrationID: string | null | undefined, externalObjectName: string): Set<string> {
        if (!integrationID || !externalObjectName) return new Set<string>();
        const obj = this.GetIntegrationObject(integrationID, externalObjectName);
        if (!obj) return new Set<string>();
        return ComputeExcludedSourceNames(this.GetIntegrationObjectFields(obj.ID));
    }

    public GetActiveIntegrationObjects(integrationID: string): MJIntegrationObjectEntity[] {
        return this.Base.GetActiveIntegrationObjects(integrationID);
    }

    public GetObjectsInDependencyOrder(integrationID: string): MJIntegrationObjectEntity[] {
        return this.Base.GetObjectsInDependencyOrder(integrationID);
    }

    // ── Singleton ─────────────────────────────────────────────────────

    public static get Instance(): IntegrationEngine {
        return IntegrationEngine.getInstance<IntegrationEngine>();
    }
}

/**
 * An entity map's `Configuration` JSON. The engine reads the keys it knows; the rest belong to
 * connectors and to the record filter / reference resolution parsers, which validate their own.
 */
type EntityMapConfig = Record<string, unknown> & EntityMapEngineConfig;

/**
 * The message a finished sync run is finalized with.
 *
 * MJ-RUN-4: a run that left objects INCOMPLETE says which, after anything the run already had to
 * say (an error count, for one), rather than in place of it. A cancelled run keeps its own message.
 */
export function BuildRunCompletionMessage(incomplete: ReadonlyArray<string>, errorMessage: string | undefined, aborted: boolean): string | undefined {
    if (aborted || incomplete.length === 0) return errorMessage;
    const names = `${incomplete.slice(0, 10).join(', ')}${incomplete.length > 10 ? ', …' : ''}`;
    return `${errorMessage ?? 'Sync run complete'} — ${incomplete.length} object(s) INCOMPLETE: ${names}`;
}

/** What each lever is called in the one sentence a customer reads. */
const LEVER_COPY: Record<string, string> = {
    HOLD_ADMISSIONS: 'not starting more tables for now',
    REDUCE_CONCURRENCY: 'syncing fewer tables at once',
    SHRINK_BATCH: 'reading smaller pages from your source',
    FLUSH_ACCUMULATOR: 'saving more often',
    DROP_HASH_PREFETCH: 'skipping an optimisation',
    PAUSE_OTHER_SYNC: 'pausing another sync'
};

/** Internal configuration bundle for a sync run */
interface RunConfiguration {
    companyIntegration: MJCompanyIntegrationEntity;
    entityMaps: ICompanyIntegrationEntityMap[];
    integration: MJIntegrationEntity;
    connector: BaseIntegrationConnector;
    fullSync: boolean;
    /** When set, overrides each entity map's own SyncDirection for this run. */
    syncDirection?: 'Pull' | 'Push' | 'Bidirectional';
    /**
     * This run's memory governor, when one is active.
     *
     * Threaded on the config because the batch loop is several frames below the layer runner that
     * owns the concurrency controller, and the decision has to be made where the batch is — a
     * table fetching twelve consecutive pages never reaches a between-tables checkpoint.
     */
    memoryControl?: RunMemoryControl;
    /** Collects what the connector does during this run. */
    recorder?: ConnectorRunRecorder;
}

/** Shape of a validation result from BaseEntity.Validate() */
interface ValidationResult {
    Success: boolean;
    Errors?: ValidationError[];
}

/** Shape of a single validation error */
interface ValidationError {
    Message: string;
}

/**
 * Returns true when a CompanyIntegrationRun.ConfigData JSON payload marks a direct
 * flat-file upload run (which cannot be resumed via a connector sync after lease expiry).
 */
function isDirectFlatFileRunConfig(configData: string | null | undefined): boolean {
    if (!configData || configData.trim().length === 0) {
        return false;
    }
    try {
        const parsed: unknown = JSON.parse(configData);
        return (
            parsed !== null &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            (parsed as Record<string, unknown>)['RunType'] === 'flat-file-direct'
        );
    } catch {
        return false;
    }
}
