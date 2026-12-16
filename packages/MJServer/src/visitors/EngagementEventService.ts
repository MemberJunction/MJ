/**
 * @fileoverview High-throughput buffered `MJ: Engagement Events` ingestion service,
 * `engagement.ingest` WorkQueue handler, and retroactive attribution query helpers.
 *
 * Hot-path HTTP beacons never execute synchronous single-row database inserts:
 * 1. Incoming events are validated, classified for bot/scanner traffic via {@link BotEventClassifier},
 *    and have any raw `mj_vid` cookie hashed via SHA-256 (`VisitorKeyHash`) before buffering.
 * 2. Buffered batches flush onto the durable `engagement.ingest` WorkQueue topic.
 * 3. {@link EngagementIngestWorkHandler} processes each batch off the request path, enforcing
 *    visitor consent / GDPR erasure and persisting `MJ: Engagement Events` rows.
 * 4. Retroactive attribution joins `EngagementEvent e LEFT JOIN Visitor v ON v.ID = e.VisitorID`
 *    using `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)` so pre-signup anonymous events
 *    attribute automatically once a visitor resolves or merges onto a principal.
 *
 * @module @memberjunction/server/visitors
 */

import crypto from 'node:crypto';
import {
    BaseEntity,
    BaseEntityEvent,
    LogError,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJEngagementEventEntity,
    MJJurisdictionEntity,
    MJVisitorEntity,
} from '@memberjunction/core-entities';
import {
    BaseSingleton,
    EscapeSQLString,
    MJEventType,
    MJGlobal,
    IsValidUUID,
    NormalizeUUID,
    ShutdownRegistry,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
    type IShutdownable,
} from '@memberjunction/global';
import {
    Outcome,
    type WorkContext,
    type WorkJson,
    type WorkMessage,
    type WorkOutcome,
} from '@memberjunction/work-queue-core';
import { BaseWorkHandler, WorkQueueEngine } from '@memberjunction/work-queue-engine';
import { RegisterClass } from '@memberjunction/global';
import { GetActiveRequestImpersonationSession } from '../auth/impersonationGuard.js';
import {
    BotEventClassifier,
    type BotClassificationResult,
    type BotClassificationSignals,
} from './BotEventClassifier.js';
import {
    BuildVisitorPrincipalRecordIdSqlFilter,
    CoreVisitorService,
    EvaluateVisitorConsent,
    HashVisitorKey,
    InvalidateDirectSqlEntityCaches,
    IsCanonicalUuidPrincipalRecord,
    IsValidVisitorKeyHash,
    MAX_VISITOR_KEY_LENGTH,
    NormalizeVisitorPrincipalRecordID,
    VisitorPrincipalRecordIdsEqual,
    type PrincipalMetadataProvider,
    type ResolvedVisitorPrincipal,
    type VisitorAttributionSnapshot,
    type VisitorConfiguration,
} from './CoreVisitorService.js';

const ENGAGEMENT_EVENTS_ENTITY = 'MJ: Engagement Events';
const JURISDICTIONS_ENTITY = 'MJ: Jurisdictions';

/** WorkQueue topic name for buffered engagement event batches. */
export const ENGAGEMENT_INGEST_TOPIC = 'engagement.ingest';

/** WorkQueue handler registration key for `MJ: Work Queue Subscriptions.HandlerKey`. */
export const ENGAGEMENT_INGEST_HANDLER_KEY = 'engagement.ingest';

/** 1s flush cadence balancing batch efficiency with maximum acceptable crash-loss window. */
export const DEFAULT_ENGAGEMENT_FLUSH_INTERVAL_MS = 1000;

/** 250 events per WorkQueue publish batch to stay well under the 256 KB topic payload limit. */
export const DEFAULT_ENGAGEMENT_MAX_BATCH_SIZE = 250;

/** 50,000 buffered event backpressure ceiling so queue outages cannot exhaust server heap. */
export const DEFAULT_ENGAGEMENT_MAX_BUFFERED_EVENTS = 50_000;

/** 50 events max per single HTTP beacon POST to bound request parsing and payload size. */
export const DEFAULT_ENGAGEMENT_MAX_EVENTS_PER_REQUEST = 50;

/** 24-hour maximum historical clock skew accepted for client-supplied OccurredAt timestamps before falling back to server receipt time. */
export const DEFAULT_OCCURRED_AT_MAX_PAST_MS = 24 * 60 * 60 * 1000;

/** 5-minute maximum future clock skew accepted for client-supplied OccurredAt timestamps before falling back to server receipt time. */
export const DEFAULT_OCCURRED_AT_MAX_FUTURE_MS = 5 * 60 * 1000;

/** Column width ceiling for `EngagementEvent.PageURL` (nvarchar(1000)). */
const MAX_PAGE_URL_LENGTH = 1000;

/** Column width ceiling for `EngagementEvent.ReferrerHost` and `ClickID` (nvarchar(255)). */
const MAX_HOST_OR_CLICK_LENGTH = 255;

/** Column width ceiling for `EngagementEvent.CampaignCode` (nvarchar(100)). */
const MAX_CAMPAIGN_CODE_LENGTH = 100;

/** Column width ceiling for `EngagementEvent.UTMSource` / `UTMMedium` (nvarchar(150)). */
const MAX_UTM_SHORT_LENGTH = 150;

/** Column width ceiling for `EngagementEvent.UTMCampaign` / `UTMTerm` / `UTMContent` (nvarchar(200)). */
const MAX_UTM_LONG_LENGTH = 200;

/** Column width ceiling for `EngagementEvent.SessionID` (nvarchar(128)). */
const MAX_SESSION_ID_LENGTH = 128;

/** Derived entity value-list type for `EngagementEvent.EventType`. */
export type EngagementEventType = MJEngagementEventEntity['EventType'];

/** Derived entity value-list type for `EngagementEvent.Channel`. */
export type EngagementChannel = MJEngagementEventEntity['Channel'];

/** Allowed `EngagementEvent.EventType` values matching `CK_EngagementEvent_EventType`. */
export const VALID_ENGAGEMENT_EVENT_TYPES: ReadonlySet<EngagementEventType> = new Set<EngagementEventType>([
    'Page View',
    'Page CTA',
    'Form View',
    'Form Start',
    'Form Submit',
    'Checkout Start',
    'Checkout Complete',
    'Widget Open',
    'Tour Step',
    'Tour Complete',
    'Split Test Expose',
    'Split Test Goal',
    'Video Play',
    'Custom',
]);

/** Allowed `EngagementEvent.Channel` values matching `CK_EngagementEvent_Channel`. */
export const VALID_ENGAGEMENT_CHANNELS: ReadonlySet<EngagementChannel> = new Set<EngagementChannel>([
    'Web',
    'Email',
    'SMS',
    'Social',
    'Video',
    'Ad',
    'Product',
    'Agent',
    'Other',
]);

/** Input payload for a single engagement event before normalization and buffering. */
export interface IngestEngagementEventInput {
    EventType: EngagementEventType;
    Channel?: EngagementChannel;
    /** Known `MJ: Visitors.ID` when already resolved. */
    VisitorID?: string | null;
    /** Raw opaque `mj_vid` cookie secret (hashed via SHA-256 before buffering; never persisted). */
    RawVisitorKey?: string | null;
    /** Pre-hashed 64-character SHA-256 `VisitorKeyHash`. */
    VisitorKeyHash?: string | null;
    /** Optional resolved principal EntityID (must be paired with `PrincipalRecordID`). */
    PrincipalEntityID?: string | null;
    /** Optional resolved principal RecordID (must be paired with `PrincipalEntityID`). */
    PrincipalRecordID?: string | null;
    SourceEntityID?: string | null;
    SourceRecordID?: string | null;
    SplitTestID?: string | null;
    SplitTestVariantID?: string | null;
    CampaignCode?: string | null;
    UTMSource?: string | null;
    UTMMedium?: string | null;
    UTMCampaign?: string | null;
    UTMTerm?: string | null;
    UTMContent?: string | null;
    ClickID?: string | null;
    ReferrerHost?: string | null;
    PageURL?: string | null;
    SessionID?: string | null;
    Properties?: Record<string, unknown> | string | null;
    OccurredAt?: Date | string;
    /** Optional jurisdiction code detected at the public edge (e.g., from trusted CDN header). */
    JurisdictionCode?: string | null;
    /** Optional `Sec-GPC: 1` signal detected at the public edge. */
    GlobalPrivacyControl?: boolean;
    /**
     * Trusted edge policy flag: the public edge could not determine the caller's country and the beacon is
     * configured with `RequireOptInWhenJurisdictionUnknown`, so the worker must treat the event as an opt-in
     * jurisdiction (tracking only with an explicit `Granted` consent). Defaults to `false` for internal callers.
     */
    RequireOptIn?: boolean;
    /** Request/client signals evaluated by {@link BotEventClassifier}. */
    BotSignals?: BotClassificationSignals;
    /** Explicit machine-event override; merged with `BotSignals`. */
    IsMachineEvent?: boolean;
}

/** Normalized, JSON-serializable engagement event carried inside `engagement.ingest` WorkQueue messages. */
export interface NormalizedEngagementEventItem {
    /** Deterministic RFC 4122 UUID assigned at normalization time for idempotent WorkQueue persistence. */
    EventID?: string;
    EventType: EngagementEventType;
    Channel: EngagementChannel;
    VisitorID: string | null;
    VisitorKeyHash: string | null;
    PrincipalEntityID: string | null;
    PrincipalRecordID: string | null;
    SourceEntityID: string | null;
    SourceRecordID: string | null;
    SplitTestID: string | null;
    SplitTestVariantID: string | null;
    CampaignCode: string | null;
    UTMSource: string | null;
    UTMMedium: string | null;
    UTMCampaign: string | null;
    UTMTerm: string | null;
    UTMContent: string | null;
    ClickID: string | null;
    ReferrerHost: string | null;
    PageURL: string | null;
    SessionID: string | null;
    IsMachineEvent: boolean;
    Properties: string | null;
    OccurredAt: string;
    JurisdictionCode: string | null;
    GlobalPrivacyControl: boolean;
    /**
     * Unknown-edge-jurisdiction opt-in requirement carried from the public beacon to the worker. Optional so
     * payloads queued before this field existed still deserialize; absent is treated as `false`.
     */
    RequireOptIn?: boolean;
}

/** WorkQueue payload published to topic `engagement.ingest`. */
export interface EngagementIngestWorkPayload {
    [key: string]: unknown;
    Events: NormalizedEngagementEventItem[];
    BatchID: string;
    EnqueuedAt: string;
}

/** Result of enqueueing a single event into the in-memory ingestion buffer. */
export interface EnqueueEngagementEventResult {
    Accepted: boolean;
    DroppedReason?: 'invalid_event_type' | 'invalid_channel' | 'invalid_visitor_key' | 'buffer_overflow';
    Classification?: BotClassificationResult;
    NormalizedEvent?: NormalizedEngagementEventItem;
}

/** Result of enqueueing a batch of events into the in-memory ingestion buffer. */
export interface EnqueueEngagementBatchResult {
    AcceptedCount: number;
    RejectedCount: number;
    MachineEventCount: number;
    OverflowDroppedCount: number;
}

/** Outcome summary returned by {@link EngagementEventService.ProcessIngestBatch}. */
export interface EngagementBatchProcessResult {
    PersistedCount: number;
    DuplicateSkippedCount: number;
    SkippedConsentOrErasedCount: number;
    PermanentErrorCount: number;
    TransientErrorCount: number;
    ErrorCount: number;
    PersistedEventIDs: string[];
    SettledIndexes: number[];
    RetryableIndexes: number[];
}

/** Optional per-batch tracking inputs for idempotent {@link EngagementEventService.ProcessIngestBatch} execution. */
export interface ProcessIngestBatchOptions {
    BatchID?: string;
    SkipIndexes?: ReadonlySet<number>;
    /** True on WorkQueue retries (`Attempt > 1`) so any event from an earlier failed post-insert scrub is anonymized. */
    IsRetry?: boolean;
}

/** Configuration options for {@link EngagementEventService.Configure}. */
export interface EngagementEventServiceConfig {
    FlushIntervalMs?: number;
    MaxBatchSize?: number;
    MaxBufferedEvents?: number;
    /** When true, unknown `VisitorKeyHash` values encountered during worker processing auto-create anonymous visitors. */
    AutoCreateVisitors?: boolean;
    /** Custom batch publisher (defaults to `WorkQueueEngine.Instance.Publish('engagement.ingest', ...)`). */
    PublishBatch?: (payload: EngagementIngestWorkPayload) => Promise<void>;
}

/** Parameters for building canonical retroactive attribution SQL. */
export interface RetroactiveAttributionSQLOptions {
    /** Database schema prefix (default `__mj`). */
    SchemaName?: string;
    /** Target SQL dialect (`'sqlserver'` default for backward compatibility, or `'postgresql'`). */
    Platform?: 'sqlserver' | 'postgresql';
    /** Optional provider whose `PlatformKey` selects the SQL dialect when `Platform` is omitted, and whose metadata inspects principal PK types. */
    Provider?: { readonly PlatformKey?: string } & PrincipalMetadataProvider;
    /** When true (default), filters out machine/bot hits (`e.IsMachineEvent = 0` or `e."IsMachineEvent" = FALSE`). */
    ExcludeMachineEvents?: boolean;
    /** When true (default), excludes erased visitors (`COALESCE(v.IsErased, 0) = 0` or `COALESCE(v."IsErased", FALSE) = FALSE`). */
    ExcludeErasedVisitors?: boolean;
    /** Optional `PrincipalEntityID` filter literal. */
    PrincipalEntityID?: string;
    /** Optional `PrincipalRecordID` filter literal. */
    PrincipalRecordID?: string;
    /** Optional `SplitTestID` filter literal. */
    SplitTestID?: string;
    /** Optional inclusive `OccurredAt` start ISO timestamp. */
    SinceISO?: string;
}

/** Parameters for provider-scoped retroactive attribution lookup. */
export interface RetroactiveAttributionQueryParams {
    Principal: ResolvedVisitorPrincipal;
    /** When true (default), excludes events with `IsMachineEvent === true`. */
    ExcludeMachineEvents?: boolean;
    /** Optional filter by `EventType`. */
    EventType?: EngagementEventType;
    /** Optional inclusive start date. */
    Since?: Date;
}

/** An engagement event projected with its retroactive effective principal resolution. */
export interface RetroactiveAttributedEvent {
    EventID: string;
    EventType: EngagementEventType;
    Channel: EngagementChannel;
    VisitorID: string | null;
    EventPrincipalEntityID: string | null;
    EventPrincipalRecordID: string | null;
    EffectivePrincipalEntityID: string | null;
    EffectivePrincipalRecordID: string | null;
    AttributedRetroactively: boolean;
    IsMachineEvent: boolean;
    PageURL: string | null;
    UTMSource: string | null;
    UTMMedium: string | null;
    UTMCampaign: string | null;
    CampaignCode: string | null;
    OccurredAt: Date;
}

/** Returns true when `value` is a valid `EngagementEvent.EventType`. */
export function IsValidEngagementEventType(value: unknown): value is EngagementEventType {
    return typeof value === 'string' && VALID_ENGAGEMENT_EVENT_TYPES.has(value as EngagementEventType);
}

/** Returns true when `value` is a valid `EngagementEvent.Channel`. */
export function IsValidEngagementChannel(value: unknown): value is EngagementChannel {
    return typeof value === 'string' && VALID_ENGAGEMENT_CHANNELS.has(value as EngagementChannel);
}

/**
 * Classifies a raw ingest input for bot/scanner/crawler traffic exactly as
 * {@link EngagementEventService.EnqueueEvent} does (request `BotSignals` merged with the explicit
 * `IsMachineEvent` override), so callers such as the public beacon can decide BEFORE buffering
 * whether a request carries any human traffic (e.g., before minting an `mj_vid` cookie).
 */
export function ClassifyIngestEngagementEventInput(input: IngestEngagementEventInput): BotClassificationResult {
    return BotEventClassifier.Classify({
        ...(input.BotSignals ?? {}),
        HintIsMachineEvent: input.IsMachineEvent === true || input.BotSignals?.HintIsMachineEvent === true,
    });
}

function truncateString(value: string | null | undefined, maxLength: number): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }
    return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/**
 * Sanitizes a page URL by validating http/https (or relative path), stripping credentials and
 * fragment secrets, and bounding length to the `PageURL` column width.
 */
export function SanitizePageURL(rawUrl: string | null | undefined): string | null {
    if (typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.startsWith('/')) {
        // Reject protocol-relative URLs (`//user:pass@host/path` or `/\host/path`) that would bypass URL validation.
        if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
            return null;
        }
        const hashIdx = trimmed.indexOf('#');
        const withoutFragment = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
        return withoutFragment.slice(0, MAX_PAGE_URL_LENGTH);
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        parsed.username = '';
        parsed.password = '';
        parsed.hash = '';
        return parsed.toString().slice(0, MAX_PAGE_URL_LENGTH);
    } catch {
        return null;
    }
}

/** Extracts and normalizes a hostname from a referrer URL or bare hostname. */
export function ExtractReferrerHost(referrer: string | null | undefined): string | null {
    if (typeof referrer !== 'string') {
        return null;
    }
    const trimmed = referrer.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL(`https://${trimmed}`);
        return parsed.hostname ? parsed.hostname.toLowerCase().slice(0, MAX_HOST_OR_CLICK_LENGTH) : null;
    } catch {
        return null;
    }
}

function serializeProperties(properties: Record<string, unknown> | string | null | undefined): string | null {
    if (properties == null) {
        return null;
    }
    if (typeof properties === 'string') {
        const trimmed = properties.trim();
        return trimmed || null;
    }
    try {
        return JSON.stringify(properties);
    } catch {
        return null;
    }
}

const DUPLICATE_KEY_ERROR_PATTERN =
    /duplicate key|primary key constraint|unique constraint|unique index|pk_engagementevent|\b2627\b|\b2601\b|\b23505\b/i;

const PERMANENT_PERSISTENCE_ERROR_PATTERN =
    /uniqueidentifier|invalid input syntax for type uuid|conversion failed|check constraint|foreign key constraint|violates foreign key|violates check constraint|not-null constraint|cannot insert the value null|string or binary data would be truncated|value too long|validation failed|\b8169\b|\b547\b|\b515\b|\b8152\b|\b2628\b|\b22p02\b|\b22001\b|\b23502\b|\b23503\b|\b23514\b/i;

const PERMANENT_ERROR_CODES: ReadonlySet<string> = new Set([
    '22P02',
    '22001',
    '23502',
    '23503',
    '23514',
    '8169',
    '245',
    '547',
    '515',
    '8152',
    '2628',
]);

/**
 * Bounds a client-supplied `OccurredAt` timestamp to `[now - 24h, now + 5min]`, falling back
 * to server receipt time (`nowMs`) when absent, unparseable, or outside the accepted skew window.
 */
export function BoundEventOccurredAt(
    rawOccurredAt: Date | string | null | undefined,
    nowMs: number = Date.now(),
): string {
    if (rawOccurredAt == null) {
        return new Date(nowMs).toISOString();
    }
    const parsedDate = rawOccurredAt instanceof Date ? rawOccurredAt : new Date(rawOccurredAt);
    const parsedMs = parsedDate.getTime();
    if (Number.isNaN(parsedMs)) {
        return new Date(nowMs).toISOString();
    }
    const minAllowedMs = nowMs - DEFAULT_OCCURRED_AT_MAX_PAST_MS;
    const maxAllowedMs = nowMs + DEFAULT_OCCURRED_AT_MAX_FUTURE_MS;
    if (parsedMs < minAllowedMs || parsedMs > maxAllowedMs) {
        return new Date(nowMs).toISOString();
    }
    return parsedDate.toISOString();
}

/** Returns the trimmed UUID string when `value` matches canonical UUID format, otherwise `null`. */
export function NormalizeUuidOrNull(value: string | null | undefined): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return IsValidUUID(trimmed) ? trimmed : null;
}

function resolvePair(
    entityID: string | null | undefined,
    recordID: string | null | undefined,
    provider?: PrincipalMetadataProvider,
): { EntityID: string | null; RecordID: string | null } {
    const cleanEntity = NormalizeUuidOrNull(entityID);
    const cleanRecord = typeof recordID === 'string' && recordID.trim() ? recordID.trim() : null;
    if (cleanEntity && cleanRecord) {
        return {
            EntityID: cleanEntity,
            RecordID: NormalizeVisitorPrincipalRecordID(cleanEntity, cleanRecord, provider),
        };
    }
    return { EntityID: null, RecordID: null };
}

function deriveDeterministicEventID(
    event: NormalizedEngagementEventItem,
    batchID: string | undefined,
    index: number,
): string {
    const existing = NormalizeUuidOrNull(event.EventID);
    if (existing) {
        return existing;
    }
    const seed = [
        batchID ?? '',
        String(index),
        event.EventType,
        event.Channel,
        event.VisitorKeyHash ?? event.VisitorID ?? '',
        event.OccurredAt,
        event.PageURL ?? '',
    ].join('|');
    const digest = crypto.createHash('sha256').update(seed, 'utf8').digest();
    digest[6] = (digest[6] & 0x0f) | 0x50;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    const hex = digest.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function extractErrorDetails(err: unknown): { Message: string; Code: string } {
    if (err instanceof Error) {
        const coded = err as Error & { code?: unknown; number?: unknown };
        const code = coded.code != null
            ? String(coded.code)
            : coded.number != null
                ? String(coded.number)
                : '';
        return { Message: err.message, Code: code };
    }
    return { Message: String(err), Code: '' };
}

function isDuplicateKeyError(message: string, code: string = ''): boolean {
    return (
        code === '23505' ||
        code === '2627' ||
        code === '2601' ||
        DUPLICATE_KEY_ERROR_PATTERN.test(message)
    );
}

function isPermanentEventError(message: string, code: string = ''): boolean {
    return PERMANENT_ERROR_CODES.has(code.toUpperCase()) || PERMANENT_PERSISTENCE_ERROR_PATTERN.test(message);
}

const UNHYDRATED_ENGAGEMENT_EVENT_FIELDS: readonly string[] = [
    '__mj_CreatedAt',
    '__mj_UpdatedAt',
    'PrincipalEntity',
    'SourceEntity',
    'SplitTest',
    'SplitTestVariant',
];

/**
 * Emits a standard BaseEntity `save`/`create` event on `MJGlobal` after a direct-SQL
 * `MJ: Engagement Events` insert (when `AllowCreateAPI === false`) has passed all post-insert
 * consent/erasure checks. Marks unhydrated virtual/DB-timestamp fields as not-loaded so
 * `LocalCacheManager` invalidates cleanly instead of upserting a partial `NewRecord()` row.
 */
export function EmitDirectEngagementEventCreated(
    entity: MJEngagementEventEntity,
    recordId: string,
    provider: IMetadataProvider,
): void {
    if (!entity.ID?.trim()) {
        entity.ID = recordId;
    }
    if (typeof entity.GetFieldByName === 'function') {
        for (const fieldName of UNHYDRATED_ENGAGEMENT_EVENT_FIELDS) {
            entity.GetFieldByName(fieldName)?.ClearAsNotLoaded();
        }
    }
    const eventArgs = Object.assign(new BaseEntityEvent(), {
        type: 'save' as const,
        saveSubType: 'create' as const,
        baseEntity: entity,
        provider,
        payload: null,
    });
    MJGlobal.Instance.RaiseEvent({
        component: entity,
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: eventArgs,
    });
}

type SingleEventPersistOutcome =
    | { Status: 'persisted'; EventID: string; DirectInsertedEntity?: MJEngagementEventEntity }
    | { Status: 'duplicate'; EventID: string }
    | { Status: 'permanent_error'; Message: string }
    | { Status: 'transient_error'; Message: string };

function hasRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'RunView' in provider &&
        typeof provider.RunView === 'function'
    );
}

interface DirectSqlInsertProvider {
    ConfigData?: { MJCoreSchemaName?: string };
    QuoteSchemaAndView(schemaName: string, objectName: string): string;
    QuoteIdentifier(name: string): string;
    BuildParameterPlaceholder(index: number): string;
    ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        parameters?: unknown[],
        options?: { isMutation?: boolean },
        contextUser?: UserInfo,
    ): Promise<T[]>;
}

function hasDirectSqlInsertProvider(provider: IMetadataProvider): provider is IMetadataProvider & DirectSqlInsertProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'ExecuteSQL' in provider &&
        typeof provider.ExecuteSQL === 'function' &&
        'QuoteSchemaAndView' in provider &&
        typeof provider.QuoteSchemaAndView === 'function' &&
        'QuoteIdentifier' in provider &&
        typeof provider.QuoteIdentifier === 'function' &&
        'BuildParameterPlaceholder' in provider &&
        typeof provider.BuildParameterPlaceholder === 'function'
    );
}

/**
 * Binds a {@link RunView} to the caller-supplied provider. Throws instead of silently falling back to the
 * process-global provider when `provider` cannot run views.
 */
function createRunViewForProvider(provider: IMetadataProvider): RunView {
    if (!hasRunViewProvider(provider)) {
        throw new Error('[EngagementEventService] The supplied metadata provider does not implement RunView.');
    }
    return RunView.FromMetadataProvider(provider);
}

/** Hashes a raw `mj_vid` (or validates a pre-hashed key) into the normalized `VisitorKeyHash`, else `null`. */
function resolveNormalizedVisitorKeyHash(input: IngestEngagementEventInput): string | null {
    if (input.RawVisitorKey?.trim()) {
        return HashVisitorKey(input.RawVisitorKey);
    }
    if (input.VisitorKeyHash?.trim()) {
        const candidate = input.VisitorKeyHash.trim().toLowerCase();
        return IsValidVisitorKeyHash(candidate) ? candidate : null;
    }
    return null;
}

/** Campaign / UTM / click / referrer / page / session fields of a normalized event. */
type NormalizedEngagementAttributionFields = Pick<
    NormalizedEngagementEventItem,
    | 'CampaignCode'
    | 'UTMSource'
    | 'UTMMedium'
    | 'UTMCampaign'
    | 'UTMTerm'
    | 'UTMContent'
    | 'ClickID'
    | 'ReferrerHost'
    | 'PageURL'
    | 'SessionID'
>;

/** Truncates and sanitizes campaign / UTM / referrer / page / session fields to their column widths. */
function normalizeAttributionFields(input: IngestEngagementEventInput): NormalizedEngagementAttributionFields {
    return {
        CampaignCode: truncateString(input.CampaignCode, MAX_CAMPAIGN_CODE_LENGTH),
        UTMSource: truncateString(input.UTMSource, MAX_UTM_SHORT_LENGTH),
        UTMMedium: truncateString(input.UTMMedium, MAX_UTM_SHORT_LENGTH),
        UTMCampaign: truncateString(input.UTMCampaign, MAX_UTM_LONG_LENGTH),
        UTMTerm: truncateString(input.UTMTerm, MAX_UTM_LONG_LENGTH),
        UTMContent: truncateString(input.UTMContent, MAX_UTM_LONG_LENGTH),
        ClickID: truncateString(input.ClickID, MAX_HOST_OR_CLICK_LENGTH),
        ReferrerHost: ExtractReferrerHost(input.ReferrerHost),
        PageURL: SanitizePageURL(input.PageURL),
        SessionID: truncateString(input.SessionID, MAX_SESSION_ID_LENGTH),
    };
}

/** Consent decision for an event with no resolvable visitor row (anonymous / visitor-less persistence). */
function evaluateVisitorlessEventConsent(event: NormalizedEngagementEventItem): boolean {
    return EvaluateVisitorConsent({
        TrackingConsentState: 'Unknown',
        JurisdictionCode: event.JurisdictionCode,
        RequireOptIn: event.RequireOptIn === true,
        GlobalPrivacyControl: event.GlobalPrivacyControl,
        IsErased: false,
    }).TrackingAllowed;
}

/** Outcome of processing one worker event (persistence outcome, or skipped for consent / erasure). */
type BatchEventOutcome = SingleEventPersistOutcome | { Status: 'consent_skipped' };

/** Visitors and jurisdiction codes preloaded once per worker batch. */
interface BatchVisitorContext {
    VisitorsByHash: Map<string, MJVisitorEntity>;
    JurisdictionCodesByID: UUIDMap<string>;
}

function createEmptyBatchProcessResult(): EngagementBatchProcessResult {
    return {
        PersistedCount: 0,
        DuplicateSkippedCount: 0,
        SkippedConsentOrErasedCount: 0,
        PermanentErrorCount: 0,
        TransientErrorCount: 0,
        ErrorCount: 0,
        PersistedEventIDs: [],
        SettledIndexes: [],
        RetryableIndexes: [],
    };
}

/** Tallies one event outcome: everything except a transient error settles; transient errors stay retryable. */
function recordBatchEventOutcome(result: EngagementBatchProcessResult, outcome: BatchEventOutcome, index: number): void {
    switch (outcome.Status) {
        case 'persisted':
            result.PersistedCount++;
            result.PersistedEventIDs.push(outcome.EventID);
            break;
        case 'duplicate':
            result.DuplicateSkippedCount++;
            break;
        case 'consent_skipped':
            result.SkippedConsentOrErasedCount++;
            break;
        case 'permanent_error':
            result.PermanentErrorCount++;
            break;
        default:
            result.TransientErrorCount++;
            result.RetryableIndexes.push(index);
            return;
    }
    result.SettledIndexes.push(index);
}

/** Per-event worker visitor resolution: whether the event may persist, and the visitor it links to. */
interface EventVisitorResolution {
    Allowed: boolean;
    VisitorID: string | null;
    IsErased?: boolean;
    CanonicalVisitor?: MJVisitorEntity;
}

function parseVisitorConfiguration(visitor: MJVisitorEntity): VisitorConfiguration | null {
    if (visitor.ConfigurationObject) {
        return visitor.ConfigurationObject;
    }
    if (!visitor.Configuration) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(visitor.Configuration);
        return typeof parsed === 'object' && parsed !== null ? (parsed as VisitorConfiguration) : null;
    } catch {
        return null;
    }
}

function buildAttributionFromEvent(event: NormalizedEngagementEventItem): VisitorAttributionSnapshot | null {
    if (
        !event.PageURL &&
        !event.ReferrerHost &&
        !event.CampaignCode &&
        !event.UTMSource &&
        !event.UTMMedium &&
        !event.UTMCampaign &&
        !event.UTMTerm &&
        !event.UTMContent &&
        !event.ClickID
    ) {
        return null;
    }
    return {
        CapturedAt: event.OccurredAt,
        ...(event.PageURL ? { PageURL: event.PageURL } : {}),
        ...(event.ReferrerHost ? { ReferrerHost: event.ReferrerHost } : {}),
        ...(event.CampaignCode ? { CampaignCode: event.CampaignCode } : {}),
        ...(event.UTMSource ? { UTMSource: event.UTMSource } : {}),
        ...(event.UTMMedium ? { UTMMedium: event.UTMMedium } : {}),
        ...(event.UTMCampaign ? { UTMCampaign: event.UTMCampaign } : {}),
        ...(event.UTMTerm ? { UTMTerm: event.UTMTerm } : {}),
        ...(event.UTMContent ? { UTMContent: event.UTMContent } : {}),
        ...(event.ClickID ? { ClickID: event.ClickID } : {}),
    };
}

function validateSchemaIdentifier(schemaName: string): string {
    const trimmed = schemaName.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
        throw new Error(`Invalid SQL schema identifier '${schemaName}'.`);
    }
    return trimmed;
}

/**
 * Builds the canonical retroactive attribution SQL query joining `EngagementEvent` with `Visitor`
 * using `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)` and
 * `COALESCE(e.PrincipalEntityID, v.PrincipalEntityID)`.
 *
 * Emits SQL Server syntax by default; when `Platform === 'postgresql'` (or `Provider.PlatformKey === 'postgresql'`),
 * emits double-quoted identifiers and PostgreSQL `FALSE` boolean predicates.
 */
export function BuildRetroactiveAttributionSQL(options: RetroactiveAttributionSQLOptions = {}): string {
    const schema = validateSchemaIdentifier(options.SchemaName ?? '__mj');
    const isPg =
        options.Platform === 'postgresql' ||
        (options.Platform === undefined && options.Provider?.PlatformKey === 'postgresql');
    const q = (ident: string): string => (isPg ? `"${ident}"` : ident);
    const boolFalse = isPg ? 'FALSE' : '0';
    const predicates = buildRetroactiveAttributionPredicates(options, q, boolFalse, isPg);
    const whereClause = predicates.length > 0 ? `\nWHERE ${predicates.join('\n  AND ')}` : '';
    return [
        'SELECT',
        `  e.${q('ID')},`,
        `  e.${q('VisitorID')},`,
        `  COALESCE(e.${q('PrincipalEntityID')}, v.${q('PrincipalEntityID')}) AS ${q('PrincipalEntityID')},`,
        `  COALESCE(e.${q('PrincipalRecordID')}, v.${q('PrincipalRecordID')}) AS ${q('PrincipalRecordID')},`,
        `  e.${q('EventType')},`,
        `  e.${q('Channel')},`,
        `  e.${q('SourceEntityID')},`,
        `  e.${q('SourceRecordID')},`,
        `  e.${q('SplitTestID')},`,
        `  e.${q('SplitTestVariantID')},`,
        `  e.${q('CampaignCode')},`,
        `  e.${q('UTMSource')},`,
        `  e.${q('UTMMedium')},`,
        `  e.${q('UTMCampaign')},`,
        `  e.${q('PageURL')},`,
        `  e.${q('IsMachineEvent')},`,
        `  e.${q('OccurredAt')}`,
        `FROM ${q(schema)}.${q('EngagementEvent')} AS e`,
        `LEFT JOIN ${q(schema)}.${q('Visitor')} AS v ON v.${q('ID')} = e.${q('VisitorID')}`,
    ].join('\n') + whereClause + `\nORDER BY e.${q('OccurredAt')} ASC, e.${q('ID')} ASC`;
}

function buildRetroactiveAttributionPredicates(
    options: RetroactiveAttributionSQLOptions,
    q: (ident: string) => string,
    boolFalse: string,
    isPg: boolean,
): string[] {
    const predicates: string[] = [];
    if (options.ExcludeMachineEvents !== false) {
        predicates.push(`e.${q('IsMachineEvent')} = ${boolFalse}`);
    }
    if (options.ExcludeErasedVisitors !== false) {
        predicates.push(`COALESCE(v.${q('IsErased')}, ${boolFalse}) = ${boolFalse}`);
    }
    if (options.PrincipalEntityID) {
        predicates.push(
            `COALESCE(e.${q('PrincipalEntityID')}, v.${q('PrincipalEntityID')}) = '${EscapeSQLString(options.PrincipalEntityID)}'`,
        );
    }
    if (options.PrincipalRecordID) {
        const coalescedExpr = `COALESCE(e.${q('PrincipalRecordID')}, v.${q('PrincipalRecordID')})`;
        if (
            isPg &&
            IsCanonicalUuidPrincipalRecord(options.PrincipalEntityID, options.PrincipalRecordID, options.Provider)
        ) {
            predicates.push(
                `LOWER(${coalescedExpr}) = '${EscapeSQLString(NormalizeUUID(options.PrincipalRecordID))}'`,
            );
        } else {
            predicates.push(
                BuildVisitorPrincipalRecordIdSqlFilter(
                    coalescedExpr,
                    options.PrincipalEntityID,
                    options.PrincipalRecordID,
                    options.Provider,
                ),
            );
        }
    }
    if (options.SplitTestID) {
        predicates.push(`e.${q('SplitTestID')} = '${EscapeSQLString(options.SplitTestID)}'`);
    }
    if (options.SinceISO) {
        predicates.push(`e.${q('OccurredAt')} >= '${EscapeSQLString(options.SinceISO)}'`);
    }
    return predicates;
}

/**
 * Configures {@link EngagementEventService} to publish flushed batches onto the durable
 * `engagement.ingest` WorkQueue topic when `workQueueEnabled` is `true`.
 *
 * When `workQueueEnabled` is `false`, installs an explicit no-op `PublishBatch` handler so
 * buffered batches drain cleanly without invoking `WorkQueueEngine.Instance.Publish`.
 */
export function ConfigureEngagementWorkQueue(
    workQueueEnabled: boolean = true,
    options?: Omit<EngagementEventServiceConfig, 'PublishBatch'>,
): void {
    const publishBatch = workQueueEnabled
        ? async (payload: EngagementIngestWorkPayload): Promise<void> => {
            if (GetActiveRequestImpersonationSession()) {
                throw new Error(
                    `Enqueueing asynchronous work-queue task '${ENGAGEMENT_INGEST_TOPIC}' is prohibited during user impersonation sessions.`,
                );
            }
            const results = await WorkQueueEngine.Instance.Publish(ENGAGEMENT_INGEST_TOPIC, [
                { Payload: payload as WorkJson },
            ]);
            const rejected = results.find((r) => r.Status === 'Rejected');
            if (rejected) {
                throw new Error(
                    `WorkQueue publish rejected for '${ENGAGEMENT_INGEST_TOPIC}' (${rejected.Error?.Code ?? 'Unknown'}): ${
                        rejected.Error?.Message ?? ''
                    }`,
                );
            }
        }
        : async (_payload: EngagementIngestWorkPayload): Promise<void> => {
            // WorkQueue disabled: explicit no-op publisher drains buffered batches without publishing.
        };

    EngagementEventService.Instance.Configure({
        ...options,
        PublishBatch: publishBatch,
    });
}

/**
 * High-throughput buffered engagement event ingestion and retroactive attribution service.
 * Registers with `ShutdownRegistry` so graceful shutdown flushes buffered events before exit.
 */
export class EngagementEventService extends BaseSingleton<EngagementEventService> implements IShutdownable {
    public readonly ShutdownName = 'EngagementEventService';

    private flushIntervalMs = DEFAULT_ENGAGEMENT_FLUSH_INTERVAL_MS;
    private maxBatchSize = DEFAULT_ENGAGEMENT_MAX_BATCH_SIZE;
    private maxBufferedEvents = DEFAULT_ENGAGEMENT_MAX_BUFFERED_EVENTS;
    private autoCreateVisitors = true;
    private publishBatch: ((payload: EngagementIngestWorkPayload) => Promise<void>) | undefined;
    private pending: NormalizedEngagementEventItem[] = [];
    private timer: ReturnType<typeof setTimeout> | undefined;
    private draining: Promise<void> | undefined;
    private drainSequence = 0;
    private overflowDroppedCount = 0;
    private batchSequence = 0;

    public constructor() {
        super();
        ShutdownRegistry.Instance.Register(this);
    }

    /** Returns the process-global singleton instance backed by `BaseSingleton`. */
    public static get Instance(): EngagementEventService {
        return EngagementEventService.getInstance<EngagementEventService>();
    }

    /** Number of normalized events currently waiting in the in-memory flush buffer. */
    public get PendingCount(): number {
        return this.pending.length;
    }

    /** Total events dropped due to buffer backpressure since last reset/flush. */
    public get OverflowDroppedCount(): number {
        return this.overflowDroppedCount;
    }

    /** Configures buffer sizing, flush cadence, and WorkQueue batch publisher. */
    public Configure(config: EngagementEventServiceConfig): void {
        if (config.FlushIntervalMs !== undefined) {
            this.flushIntervalMs = Math.max(10, config.FlushIntervalMs);
        }
        if (config.MaxBatchSize !== undefined) {
            this.maxBatchSize = Math.max(1, config.MaxBatchSize);
        }
        if (config.MaxBufferedEvents !== undefined) {
            this.maxBufferedEvents = Math.max(this.maxBatchSize, config.MaxBufferedEvents);
        }
        if (config.AutoCreateVisitors !== undefined) {
            this.autoCreateVisitors = config.AutoCreateVisitors;
        }
        if ('PublishBatch' in config) {
            this.publishBatch = config.PublishBatch;
        }
    }

    /** Resets in-memory buffer and counters (intended for deterministic unit test isolation). */
    public ResetBufferForTesting(): void {
        this.clearTimer();
        this.pending = [];
        this.overflowDroppedCount = 0;
        this.drainSequence++;
        this.draining = undefined;
        this.batchSequence = 0;
    }

    /**
     * Normalizes, classifies via {@link BotEventClassifier}, hashes any raw `mj_vid` cookie,
     * and buffers a single event for asynchronous WorkQueue batch publishing.
     * Synchronous and non-blocking on the hot public beacon path.
     */
    public EnqueueEvent(input: IngestEngagementEventInput): EnqueueEngagementEventResult {
        if (!IsValidEngagementEventType(input.EventType)) {
            return { Accepted: false, DroppedReason: 'invalid_event_type' };
        }
        const channel: EngagementChannel = input.Channel ?? 'Web';
        if (!IsValidEngagementChannel(channel)) {
            return { Accepted: false, DroppedReason: 'invalid_channel' };
        }
        if (typeof input.RawVisitorKey === 'string' && input.RawVisitorKey.trim().length > MAX_VISITOR_KEY_LENGTH) {
            return { Accepted: false, DroppedReason: 'invalid_visitor_key' };
        }
        if (this.pending.length >= this.maxBufferedEvents) {
            this.overflowDroppedCount++;
            return { Accepted: false, DroppedReason: 'buffer_overflow' };
        }

        const classification = ClassifyIngestEngagementEventInput(input);
        const normalized = this.normalizeEvent(input, channel, classification.IsMachineEvent);
        this.pending.push(normalized);

        if (this.pending.length >= this.maxBatchSize) {
            void this.Flush();
        } else {
            this.armTimer();
        }

        return {
            Accepted: true,
            Classification: classification,
            NormalizedEvent: normalized,
        };
    }

    /** Buffers a batch of engagement events without performing any synchronous database I/O. */
    public EnqueueBatch(inputs: ReadonlyArray<IngestEngagementEventInput>): EnqueueEngagementBatchResult {
        let acceptedCount = 0;
        let rejectedCount = 0;
        let machineEventCount = 0;
        let overflowDroppedCount = 0;

        for (const item of inputs) {
            const res = this.EnqueueEvent(item);
            if (res.Accepted) {
                acceptedCount++;
                if (res.NormalizedEvent?.IsMachineEvent) {
                    machineEventCount++;
                }
            } else if (res.DroppedReason === 'buffer_overflow') {
                overflowDroppedCount++;
            } else {
                rejectedCount++;
            }
        }

        return {
            AcceptedCount: acceptedCount,
            RejectedCount: rejectedCount,
            MachineEventCount: machineEventCount,
            OverflowDroppedCount: overflowDroppedCount,
        };
    }

    /** Immediately publishes all buffered events onto `engagement.ingest`. Never rejects. */
    public async Flush(): Promise<void> {
        this.clearTimer();
        while (this.pending.length > 0 || this.draining) {
            this.clearTimer();
            const activeDrain = this.draining ?? this.startDrain();
            await activeDrain;
        }
    }

    /** Flushes pending buffered events during graceful process shutdown. */
    public Shutdown(): Promise<void> {
        return this.Flush();
    }

    /**
     * Worker-side batch persistence called by {@link EngagementIngestWorkHandler}.
     * Resolves visitor hashes in bulk, enforces jurisdiction consent & GDPR erasure,
     * updates visitor touch attribution, and saves `MJ: Engagement Events` entities.
     */
    public async ProcessIngestBatch(
        events: ReadonlyArray<NormalizedEngagementEventItem>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: ProcessIngestBatchOptions,
    ): Promise<EngagementBatchProcessResult> {
        const result = createEmptyBatchProcessResult();
        if (events.length === 0) {
            return result;
        }
        const visitorContext = await this.preloadBatchVisitors(events, contextUser, provider, options?.SkipIndexes);
        for (let i = 0; i < events.length; i++) {
            const outcome: BatchEventOutcome = options?.SkipIndexes?.has(i)
                ? { Status: 'duplicate', EventID: events[i].EventID ?? '' }
                : await this.processBatchEvent(events[i], i, visitorContext, contextUser, provider, options);
            recordBatchEventOutcome(result, outcome, i);
        }
        result.ErrorCount = result.PermanentErrorCount + result.TransientErrorCount;
        return result;
    }

    /** Bulk-loads the batch's visitors (by key hash) and their jurisdiction codes before per-event processing. */
    private async preloadBatchVisitors(
        events: ReadonlyArray<NormalizedEngagementEventItem>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        skipIndexes: ReadonlySet<number> | undefined,
    ): Promise<BatchVisitorContext> {
        const visitorHashes = events
            .filter((_, idx) => !skipIndexes?.has(idx))
            .map((e) => e.VisitorKeyHash)
            .filter((h): h is string => Boolean(h && IsValidVisitorKeyHash(h)));
        const visitorsByHash = await CoreVisitorService.Instance.FindVisitorsByHashes(visitorHashes, contextUser, provider);
        const jurisdictionCodesByID = await this.loadJurisdictionCodesForVisitors(
            Array.from(visitorsByHash.values()),
            contextUser,
            provider,
        );
        return { VisitorsByHash: visitorsByHash, JurisdictionCodesByID: jurisdictionCodesByID };
    }

    /** Enforces consent / erasure for one event and persists it; classifies thrown failures as permanent or transient. */
    private async processBatchEvent(
        event: NormalizedEngagementEventItem,
        index: number,
        visitorContext: BatchVisitorContext,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options: ProcessIngestBatchOptions | undefined,
    ): Promise<BatchEventOutcome> {
        try {
            const eventID = deriveDeterministicEventID(event, options?.BatchID, index);
            const resolution = await this.resolveVisitorForEvent(
                event,
                visitorContext.VisitorsByHash,
                visitorContext.JurisdictionCodesByID,
                contextUser,
                provider,
            );
            if (!resolution.Allowed) {
                if (event.VisitorKeyHash || resolution.VisitorID) {
                    const blockKind = await this.assessVisitorBlockStateFresh(
                        event,
                        resolution.VisitorID,
                        visitorContext.JurisdictionCodesByID,
                        contextUser,
                        provider,
                    );
                    const isErased = resolution.IsErased || blockKind === 'erased';
                    await CoreVisitorService.Instance.AnonymizeEngagementEventIDs([eventID], contextUser, provider, {
                        ClearVisitorLink: !isErased,
                    });
                }
                return { Status: 'consent_skipped' };
            }
            // `/forget` or `/consent` opt-out may have committed after batch preload: re-check committed state.
            const preInsertBlock = await this.assessVisitorBlockStateFresh(
                event,
                resolution.VisitorID,
                visitorContext.JurisdictionCodesByID,
                contextUser,
                provider,
            );
            if (preInsertBlock !== 'allowed') {
                await CoreVisitorService.Instance.AnonymizeEngagementEventIDs([eventID], contextUser, provider, {
                    ClearVisitorLink: preInsertBlock === 'opted_out',
                });
                return { Status: 'consent_skipped' };
            }
            if (resolution.CanonicalVisitor) {
                const stillActive = await this.applyEventTouchAttribution(resolution.CanonicalVisitor, event, contextUser, provider);
                if (!stillActive) {
                    const attrBlock = await this.assessVisitorBlockStateFresh(
                        event,
                        resolution.VisitorID,
                        visitorContext.JurisdictionCodesByID,
                        contextUser,
                        provider,
                    );
                    await CoreVisitorService.Instance.AnonymizeEngagementEventIDs([eventID], contextUser, provider, {
                        ClearVisitorLink: attrBlock !== 'erased',
                    });
                    return { Status: 'consent_skipped' };
                }
            }
            const outcome = await this.persistSingleEvent(event, eventID, resolution.VisitorID, contextUser, provider);
            const finalOutcome = await this.scrubEventIfDisallowedDuringInsert(
                event,
                resolution.VisitorID,
                outcome,
                visitorContext.JurisdictionCodesByID,
                contextUser,
                provider,
            );
            if (finalOutcome.Status === 'persisted' && finalOutcome.DirectInsertedEntity) {
                EmitDirectEngagementEventCreated(finalOutcome.DirectInsertedEntity, finalOutcome.EventID, provider);
            }
            return finalOutcome;
        } catch (err) {
            const details = extractErrorDetails(err);
            LogError(`[EngagementEventService] Failed processing engagement event '${event.EventType}': ${details.Message}`);
            return isPermanentEventError(details.Message, details.Code)
                ? { Status: 'permanent_error', Message: details.Message }
                : { Status: 'transient_error', Message: details.Message };
        }
    }

    /**
     * Fresh (`BypassCache`) erasure AND consent check across the event's key hash, resolved visitor, and canonical
     * merge target. Lookup failures throw (fail closed -> event is retried, never persisted blind).
     */
    private async assessVisitorBlockStateFresh(
        event: NormalizedEngagementEventItem,
        visitorID: string | null,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<'allowed' | 'erased' | 'opted_out'> {
        const service = CoreVisitorService.Instance;
        const options = { BypassCache: true };
        const byHash = event.VisitorKeyHash
            ? await service.FindVisitorByHash(event.VisitorKeyHash, contextUser, provider, options)
            : null;
        if (byHash) {
            const state = await this.assessSingleVisitorBlockState(
                event,
                byHash,
                jurisdictionCodesByID,
                contextUser,
                provider,
            );
            if (state !== 'allowed') {
                return state;
            }
        }
        const byID = visitorID ? await service.FindVisitorByID(visitorID, contextUser, provider, options) : null;
        if (byID) {
            return this.assessSingleVisitorBlockState(event, byID, jurisdictionCodesByID, contextUser, provider);
        }
        return 'allowed';
    }

    private async assessSingleVisitorBlockState(
        event: NormalizedEngagementEventItem,
        visitor: MJVisitorEntity,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<'allowed' | 'erased' | 'opted_out'> {
        if (visitor.IsErased) {
            return 'erased';
        }
        const canonical = visitor.MergedIntoVisitorID
            ? await CoreVisitorService.Instance.ResolveCanonicalVisitor(visitor, contextUser, provider, {
                  BypassCache: true,
              })
            : visitor;
        if (canonical.IsErased) {
            return 'erased';
        }
        const config = parseVisitorConfiguration(canonical);
        const jurisdictionCode =
            event.JurisdictionCode ??
            (await this.resolveCanonicalJurisdictionCode(canonical, jurisdictionCodesByID, contextUser, provider));
        const decision = EvaluateVisitorConsent({
            TrackingConsentState: canonical.TrackingConsentState,
            JurisdictionCode: jurisdictionCode,
            RequireOptIn: event.RequireOptIn === true,
            GlobalPrivacyControl: event.GlobalPrivacyControl || config?.GlobalPrivacyControl === true,
            IsErased: canonical.IsErased || visitor.IsErased,
            ConsentCategories: config?.ConsentCategories ?? null,
        });
        return decision.TrackingAllowed ? 'allowed' : 'opted_out';
    }

    /**
     * Closes the TOCTOU window between the pre-insert erasure/consent check and INSERT: if `/forget` or an opt-out
     * committed meanwhile, anonymizes the event's PII (unlinking `VisitorID` when opted-out) and skips; fails closed.
     */
    private async scrubEventIfDisallowedDuringInsert(
        event: NormalizedEngagementEventItem,
        visitorID: string | null,
        outcome: SingleEventPersistOutcome,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<BatchEventOutcome> {
        const stored = outcome.Status === 'persisted' || outcome.Status === 'duplicate';
        if (!stored || (!event.VisitorKeyHash && !visitorID)) {
            return outcome;
        }
        let blockState: 'allowed' | 'erased' | 'opted_out';
        try {
            blockState = await this.assessVisitorBlockStateFresh(
                event,
                visitorID,
                jurisdictionCodesByID,
                contextUser,
                provider,
            );
        } catch (err) {
            await CoreVisitorService.Instance.AnonymizeEngagementEventIDs([outcome.EventID], contextUser, provider);
            throw err;
        }
        if (blockState === 'allowed') {
            return outcome;
        }
        await CoreVisitorService.Instance.AnonymizeEngagementEventIDs([outcome.EventID], contextUser, provider, {
            ClearVisitorLink: blockState === 'opted_out',
        });
        return { Status: 'consent_skipped' };
    }

    /**
     * Queries engagement events retroactively attributed to a resolved principal using the
     * canonical `EngagementEvent LEFT JOIN Visitor` / `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)`
     * semantics across merged visitor chains, excluding machine events by default.
     */
    public async QueryRetroactiveAttribution(
        params: RetroactiveAttributionQueryParams,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RetroactiveAttributedEvent[]> {
        const normalizedEntityID = params.Principal?.EntityID?.trim() ?? '';
        const rawRecordID = params.Principal?.RecordID?.trim() ?? '';
        if (!normalizedEntityID || !rawRecordID || !IsValidUUID(normalizedEntityID)) {
            return [];
        }
        const normalizedRecordID = NormalizeVisitorPrincipalRecordID(normalizedEntityID, rawRecordID, provider);
        const normalizedPrincipal: ResolvedVisitorPrincipal = {
            EntityID: normalizedEntityID,
            RecordID: normalizedRecordID,
        };
        const visitors = await CoreVisitorService.Instance.FindVisitorsForPrincipal(
            normalizedPrincipal,
            contextUser,
            provider,
        );
        const nonErasedVisitors = visitors.filter((v) => !v.IsErased);
        const visitorMap = new UUIDMap<MJVisitorEntity>();
        for (const v of nonErasedVisitors) {
            visitorMap.Set(v.ID, v);
        }

        const clauses: string[] = [];
        const recordIdFilter = BuildVisitorPrincipalRecordIdSqlFilter(
            'PrincipalRecordID',
            normalizedEntityID,
            normalizedRecordID,
            provider,
        );
        const directPrincipalClause =
            `(PrincipalEntityID = '${EscapeSQLString(normalizedEntityID)}' AND ${recordIdFilter})`;
        if (nonErasedVisitors.length > 0) {
            const visitorIDList = nonErasedVisitors.map((v) => `'${EscapeSQLString(v.ID)}'`).join(', ');
            clauses.push(`(${directPrincipalClause} OR VisitorID IN (${visitorIDList}))`);
        } else {
            clauses.push(directPrincipalClause);
        }

        if (params.ExcludeMachineEvents !== false) {
            clauses.push('IsMachineEvent = 0');
        }
        if (params.EventType) {
            clauses.push(`EventType = '${EscapeSQLString(params.EventType)}'`);
        }
        if (params.Since) {
            clauses.push(`OccurredAt >= '${EscapeSQLString(params.Since.toISOString())}'`);
        }

        const rv = createRunViewForProvider(provider);
        const result = await rv.RunView<MJEngagementEventEntity>(
            {
                EntityName: ENGAGEMENT_EVENTS_ENTITY,
                ExtraFilter: clauses.join(' AND '),
                OrderBy: 'OccurredAt ASC, ID ASC',
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!result.Success || !result.Results) {
            LogError(`[EngagementEventService] QueryRetroactiveAttribution failed: ${result.ErrorMessage}`);
            return [];
        }

        const seenEventIDs = new UUIDSet();
        const projected: RetroactiveAttributedEvent[] = [];
        for (const event of result.Results) {
            if (seenEventIDs.Has(event.ID)) {
                continue;
            }
            seenEventIDs.Add(event.ID);
            if (params.ExcludeMachineEvents !== false && event.IsMachineEvent) {
                continue;
            }
            const linkedVisitor = event.VisitorID ? visitorMap.Get(event.VisitorID) ?? null : null;
            const eventEntityID = event.PrincipalEntityID?.trim() || null;
            const eventRecordID = event.PrincipalRecordID?.trim() || null;
            const matchesDirectPrincipal =
                eventEntityID !== null &&
                eventRecordID !== null &&
                UUIDsEqual(eventEntityID, normalizedEntityID) &&
                VisitorPrincipalRecordIdsEqual(normalizedEntityID, eventRecordID, normalizedRecordID, provider);
            const hasStampedPrincipal = eventEntityID !== null || eventRecordID !== null;
            // Re-verify entity-aware RecordID match (case-insensitive for single-UUID PKs, exact for non-UUID/composite PKs)
            // and never surface a visitor-linked event whose stamped principal conflicts with the queried principal.
            if (!matchesDirectPrincipal && !(linkedVisitor !== null && !hasStampedPrincipal)) {
                continue;
            }
            const effectiveEntityID =
                eventEntityID ?? linkedVisitor?.PrincipalEntityID?.trim() ?? normalizedEntityID;
            const rawEffectiveRecordID =
                eventRecordID ?? linkedVisitor?.PrincipalRecordID?.trim() ?? normalizedRecordID;
            const effectiveRecordID = NormalizeVisitorPrincipalRecordID(
                effectiveEntityID,
                rawEffectiveRecordID,
                provider,
            );

            projected.push({
                EventID: event.ID,
                EventType: event.EventType,
                Channel: event.Channel,
                VisitorID: event.VisitorID,
                EventPrincipalEntityID: event.PrincipalEntityID,
                EventPrincipalRecordID: event.PrincipalRecordID,
                EffectivePrincipalEntityID: effectiveEntityID,
                EffectivePrincipalRecordID: effectiveRecordID,
                AttributedRetroactively: !eventRecordID && Boolean(effectiveRecordID),
                IsMachineEvent: event.IsMachineEvent,
                PageURL: event.PageURL,
                UTMSource: event.UTMSource,
                UTMMedium: event.UTMMedium,
                UTMCampaign: event.UTMCampaign,
                CampaignCode: event.CampaignCode,
                OccurredAt: event.OccurredAt instanceof Date ? event.OccurredAt : new Date(event.OccurredAt),
            });
        }
        return projected;
    }

    private normalizeEvent(
        input: IngestEngagementEventInput,
        channel: EngagementChannel,
        isMachineEvent: boolean,
    ): NormalizedEngagementEventItem {
        const principalPair = resolvePair(input.PrincipalEntityID, input.PrincipalRecordID);
        const sourcePair = resolvePair(input.SourceEntityID, input.SourceRecordID);
        return {
            EventID: crypto.randomUUID(),
            EventType: input.EventType,
            Channel: channel,
            VisitorID: NormalizeUuidOrNull(input.VisitorID),
            VisitorKeyHash: resolveNormalizedVisitorKeyHash(input),
            PrincipalEntityID: principalPair.EntityID,
            PrincipalRecordID: principalPair.RecordID,
            SourceEntityID: sourcePair.EntityID,
            SourceRecordID: sourcePair.RecordID,
            SplitTestID: NormalizeUuidOrNull(input.SplitTestID),
            SplitTestVariantID: NormalizeUuidOrNull(input.SplitTestVariantID),
            ...normalizeAttributionFields(input),
            IsMachineEvent: isMachineEvent,
            Properties: serializeProperties(input.Properties),
            OccurredAt: BoundEventOccurredAt(input.OccurredAt),
            JurisdictionCode: input.JurisdictionCode?.trim().toUpperCase() || null,
            GlobalPrivacyControl: input.GlobalPrivacyControl === true,
            RequireOptIn: input.RequireOptIn === true,
        };
    }

    /**
     * Resolves the visitor for one worker event and enforces consent / erasure:
     * a known key hash (including an erasure tombstone) goes through the canonical-visitor check, an unknown
     * human key may auto-create a visitor, and everything else is evaluated as a visitor-less event.
     */
    private async resolveVisitorForEvent(
        event: NormalizedEngagementEventItem,
        visitorsByHash: Map<string, MJVisitorEntity>,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<EventVisitorResolution> {
        let visitor: MJVisitorEntity | null = null;
        if (event.VisitorKeyHash) {
            visitor = visitorsByHash.get(event.VisitorKeyHash) ?? null;
            // Machine/bot/crawler/scanner hits never auto-create `MJ: Visitors` rows: they fall through to the
            // visitor-less path so automated traffic cannot inflate visitor counts.
            if (!visitor && this.autoCreateVisitors && !event.IsMachineEvent) {
                return this.autoCreateVisitorForEvent(event, event.VisitorKeyHash, visitorsByHash, contextUser, provider);
            }
        } else if (event.VisitorID) {
            visitor = await CoreVisitorService.Instance.FindVisitorByID(event.VisitorID, contextUser, provider);
        }
        if (!visitor) {
            return { Allowed: evaluateVisitorlessEventConsent(event), VisitorID: event.VisitorID };
        }
        return this.evaluateExistingVisitorForEvent(event, visitor, jurisdictionCodesByID, contextUser, provider);
    }

    /**
     * Evaluates jurisdiction opt-in, `RequireOptIn`, and Global Privacy Control BEFORE creating any Visitor row
     * so unconsented visitors leave zero visitor records, then creates (or adopts a concurrently created /
     * tombstoned) visitor for the key hash.
     */
    private async autoCreateVisitorForEvent(
        event: NormalizedEngagementEventItem,
        visitorKeyHash: string,
        visitorsByHash: Map<string, MJVisitorEntity>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<EventVisitorResolution> {
        if (!evaluateVisitorlessEventConsent(event)) {
            return { Allowed: false, VisitorID: null };
        }
        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                VisitorKeyHash: visitorKeyHash,
                JurisdictionCode: event.JurisdictionCode,
                GlobalPrivacyControl: event.GlobalPrivacyControl,
                RequireOptIn: event.RequireOptIn === true,
                Attribution: buildAttributionFromEvent(event),
                SeenAt: new Date(event.OccurredAt),
            },
            contextUser,
            provider,
        );
        visitorsByHash.set(visitorKeyHash, created.Visitor);
        const allowed = !created.IsErased && created.ConsentDecision.TrackingAllowed;
        return { Allowed: allowed, VisitorID: created.Visitor.ID, IsErased: created.IsErased };
    }

    /** Consent / erasure check against the canonical visitor (following merges), then touch attribution. */
    private async evaluateExistingVisitorForEvent(
        event: NormalizedEngagementEventItem,
        visitor: MJVisitorEntity,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<EventVisitorResolution> {
        const canonical = visitor.MergedIntoVisitorID
            ? await CoreVisitorService.Instance.ResolveCanonicalVisitor(visitor, contextUser, provider)
            : visitor;
        const config = parseVisitorConfiguration(canonical);
        const jurisdictionCode =
            event.JurisdictionCode ??
            (await this.resolveCanonicalJurisdictionCode(canonical, jurisdictionCodesByID, contextUser, provider));
        const consentDecision = EvaluateVisitorConsent({
            TrackingConsentState: canonical.TrackingConsentState,
            JurisdictionCode: jurisdictionCode,
            RequireOptIn: event.RequireOptIn === true,
            GlobalPrivacyControl: event.GlobalPrivacyControl || config?.GlobalPrivacyControl === true,
            IsErased: canonical.IsErased || visitor.IsErased,
            ConsentCategories: config?.ConsentCategories ?? null,
        });
        const isErased = canonical.IsErased || visitor.IsErased;
        if (!consentDecision.TrackingAllowed) {
            return { Allowed: false, VisitorID: canonical.ID, IsErased: isErased };
        }
        return { Allowed: true, VisitorID: visitor.ID, IsErased: false, CanonicalVisitor: canonical };
    }

    /** Looks up the canonical visitor's persisted jurisdiction code, caching it in `jurisdictionCodesByID`. */
    private async resolveCanonicalJurisdictionCode(
        canonical: MJVisitorEntity,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (!canonical.JurisdictionID) {
            return null;
        }
        if (!jurisdictionCodesByID.Has(canonical.JurisdictionID)) {
            const extraJurisdictions = await this.loadJurisdictionCodesForVisitors([canonical], contextUser, provider);
            const resolvedCode = extraJurisdictions.Get(canonical.JurisdictionID);
            if (resolvedCode) {
                jurisdictionCodesByID.Set(canonical.JurisdictionID, resolvedCode);
            }
        }
        return jurisdictionCodesByID.Get(canonical.JurisdictionID) ?? null;
    }

    /** Applies first/last touch attribution conditionally so a concurrent `/forget` is never overwritten. */
    private async applyEventTouchAttribution(
        canonical: MJVisitorEntity,
        event: NormalizedEngagementEventItem,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const attribution = event.IsMachineEvent ? null : buildAttributionFromEvent(event);
        if (!attribution) {
            return true;
        }
        return CoreVisitorService.Instance.ApplyTouchAttributionIfNotErased(
            canonical.ID,
            attribution,
            new Date(event.OccurredAt),
            contextUser,
            provider,
            {
                JurisdictionCode: event.JurisdictionCode,
                RequireOptIn: event.RequireOptIn === true,
            },
        );
    }

    private async persistSingleEvent(
        event: NormalizedEngagementEventItem,
        eventID: string,
        resolvedVisitorID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SingleEventPersistOutcome> {
        const entity = await provider.GetEntityObject<MJEngagementEventEntity>(
            ENGAGEMENT_EVENTS_ENTITY,
            contextUser,
        );
        entity.NewRecord();
        entity.ID = eventID;
        entity.VisitorID = resolvedVisitorID;
        entity.PrincipalEntityID = event.PrincipalEntityID;
        entity.PrincipalRecordID =
            event.PrincipalEntityID && event.PrincipalRecordID
                ? NormalizeVisitorPrincipalRecordID(event.PrincipalEntityID, event.PrincipalRecordID, provider)
                : event.PrincipalRecordID;
        entity.EventType = event.EventType;
        entity.Channel = event.Channel;
        entity.SourceEntityID = event.SourceEntityID;
        entity.SourceRecordID =
            event.SourceEntityID && event.SourceRecordID
                ? NormalizeVisitorPrincipalRecordID(event.SourceEntityID, event.SourceRecordID, provider)
                : event.SourceRecordID;
        entity.SplitTestID = event.SplitTestID;
        entity.SplitTestVariantID = event.SplitTestVariantID;
        entity.CampaignCode = event.CampaignCode;
        entity.UTMSource = event.UTMSource;
        entity.UTMMedium = event.UTMMedium;
        entity.UTMCampaign = event.UTMCampaign;
        entity.UTMTerm = event.UTMTerm;
        entity.UTMContent = event.UTMContent;
        entity.ClickID = event.ClickID;
        entity.ReferrerHost = event.ReferrerHost;
        entity.PageURL = event.PageURL;
        entity.SessionID = event.SessionID;
        entity.IsMachineEvent = event.IsMachineEvent;
        entity.Properties = event.Properties;
        entity.OccurredAt = new Date(event.OccurredAt);

        // MJ: Engagement Events intentionally disables AllowCreateAPI (and TrackRecordChanges)
        // to block direct client GraphQL mutations while allowing high-throughput server-side
        // WorkQueue ingestion via dialect-neutral parameterized ExecuteSQL after BaseEntity validation.
        if (entity.EntityInfo?.AllowCreateAPI === false && hasDirectSqlInsertProvider(provider)) {
            if (typeof entity.Validate === 'function') {
                const validation = entity.Validate();
                if (!validation.Success) {
                    const details = validation.Errors.map((e) => e.Message).join('; ') || 'validation failed';
                    LogError(`[EngagementEventService] Validation failed for EngagementEvent '${event.EventType}': ${details}`);
                    return { Status: 'permanent_error', Message: details };
                }
            }
            return this.insertEngagementEventDirect(entity, eventID, provider, contextUser);
        }

        try {
            const saved = await entity.Save();
            if (saved) {
                return { Status: 'persisted', EventID: entity.ID?.trim() || eventID };
            }
            const message = entity.LatestResult?.CompleteMessage ?? 'unknown error';
            if (isDuplicateKeyError(message)) {
                return { Status: 'duplicate', EventID: eventID };
            }
            LogError(`[EngagementEventService] Failed to save EngagementEvent '${event.EventType}': ${message}`);
            if (isPermanentEventError(message)) {
                return { Status: 'permanent_error', Message: message };
            }
            return { Status: 'transient_error', Message: message };
        } catch (err) {
            const details = extractErrorDetails(err);
            if (isDuplicateKeyError(details.Message, details.Code)) {
                return { Status: 'duplicate', EventID: eventID };
            }
            LogError(`[EngagementEventService] Failed to save EngagementEvent '${event.EventType}': ${details.Message}`);
            if (isPermanentEventError(details.Message, details.Code)) {
                return { Status: 'permanent_error', Message: details.Message };
            }
            return { Status: 'transient_error', Message: details.Message };
        }
    }

    private async insertEngagementEventDirect(
        entity: MJEngagementEventEntity,
        eventID: string,
        provider: IMetadataProvider & DirectSqlInsertProvider,
        contextUser: UserInfo,
    ): Promise<SingleEventPersistOutcome> {
        const recordId = NormalizeUuidOrNull(eventID) ?? entity.ID?.trim() ?? crypto.randomUUID();
        const schema = entity.EntityInfo?.SchemaName || provider.ConfigData?.MJCoreSchemaName || '__mj';
        const baseTable = entity.EntityInfo?.BaseTable || 'EngagementEvent';
        const tableRef = provider.QuoteSchemaAndView(schema, baseTable);
        const columns: ReadonlyArray<[string, string | boolean | Date | null]> = [
            ['ID', recordId],
            ['VisitorID', entity.VisitorID ?? null],
            ['PrincipalEntityID', entity.PrincipalEntityID ?? null],
            ['PrincipalRecordID', entity.PrincipalRecordID ?? null],
            ['EventType', entity.EventType],
            ['Channel', entity.Channel],
            ['SourceEntityID', entity.SourceEntityID ?? null],
            ['SourceRecordID', entity.SourceRecordID ?? null],
            ['SplitTestID', entity.SplitTestID ?? null],
            ['SplitTestVariantID', entity.SplitTestVariantID ?? null],
            ['CampaignCode', entity.CampaignCode ?? null],
            ['UTMSource', entity.UTMSource ?? null],
            ['UTMMedium', entity.UTMMedium ?? null],
            ['UTMCampaign', entity.UTMCampaign ?? null],
            ['UTMTerm', entity.UTMTerm ?? null],
            ['UTMContent', entity.UTMContent ?? null],
            ['ClickID', entity.ClickID ?? null],
            ['ReferrerHost', entity.ReferrerHost ?? null],
            ['PageURL', entity.PageURL ?? null],
            ['SessionID', entity.SessionID ?? null],
            ['IsMachineEvent', Boolean(entity.IsMachineEvent)],
            ['Properties', entity.Properties ?? null],
            ['OccurredAt', entity.OccurredAt instanceof Date ? entity.OccurredAt : new Date(entity.OccurredAt)],
        ];

        const colSql = columns.map(([name]) => provider.QuoteIdentifier(name)).join(', ');
        const placeholders = columns.map((_, idx) => provider.BuildParameterPlaceholder(idx)).join(', ');
        const params = columns.map(([, value]) => value);
        const sql = `INSERT INTO ${tableRef} (${colSql}) VALUES (${placeholders})`;

        try {
            await provider.ExecuteSQL(sql, params, { isMutation: true }, contextUser);
        } catch (err) {
            const details = extractErrorDetails(err);
            if (isDuplicateKeyError(details.Message, details.Code)) {
                return { Status: 'duplicate', EventID: recordId };
            }
            LogError(`[EngagementEventService] Direct insert failed for EngagementEvent '${entity.EventType}': ${details.Message}`);
            if (isPermanentEventError(details.Message, details.Code)) {
                return { Status: 'permanent_error', Message: details.Message };
            }
            return { Status: 'transient_error', Message: details.Message };
        }
        await InvalidateDirectSqlEntityCaches(ENGAGEMENT_EVENTS_ENTITY, provider);
        return { Status: 'persisted', EventID: recordId, DirectInsertedEntity: entity };
    }

    private async loadJurisdictionCodesForVisitors(
        visitors: ReadonlyArray<MJVisitorEntity>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<UUIDMap<string>> {
        const map = new UUIDMap<string>();
        const ids = new UUIDSet();
        for (const v of visitors) {
            if (v.JurisdictionID) {
                ids.Add(v.JurisdictionID);
            }
        }
        const idList = Array.from(ids);
        if (idList.length === 0) {
            return map;
        }
        const rv = createRunViewForProvider(provider);
        const inClause = idList.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const result = await rv.RunView<MJJurisdictionEntity>(
            {
                EntityName: JURISDICTIONS_ENTITY,
                ExtraFilter: `ID IN (${inClause})`,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!result.Success) {
            // Fail closed: a missing jurisdiction code would silently drop opt-in (e.g. EU) consent requirements.
            throw new Error(`[EngagementEventService] jurisdiction lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
        }
        for (const row of result.Results ?? []) {
            if (row.ID && row.Code) {
                map.Set(row.ID, row.Code.trim().toUpperCase());
            }
        }
        return map;
    }

    private armTimer(): void {
        if (this.timer || this.pending.length === 0) {
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.Flush();
        }, this.flushIntervalMs);
        this.timer.unref?.();
    }

    private clearTimer(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }

    private startDrain(): Promise<void> {
        const drainRun = ++this.drainSequence;
        let completed = false;
        const promise = this.drain(drainRun, () => {
            completed = true;
        });
        if (!completed && this.drainSequence === drainRun) {
            this.draining = promise;
        }
        return promise;
    }

    private async drain(drainRun: number, markCompleted: () => void): Promise<void> {
        try {
            while (this.pending.length > 0) {
                const batch = this.pending.splice(0, this.maxBatchSize);
                this.batchSequence++;
                const payload: EngagementIngestWorkPayload = {
                    Events: batch,
                    BatchID: `eng-${Date.now()}-${this.batchSequence}`,
                    EnqueuedAt: new Date().toISOString(),
                };
                try {
                    if (this.publishBatch) {
                        await this.publishBatch(payload);
                    } else {
                        const results = await WorkQueueEngine.Instance.Publish(ENGAGEMENT_INGEST_TOPIC, [
                            { Payload: payload as WorkJson },
                        ]);
                        const rejected = results.find((r) => r.Status === 'Rejected');
                        if (rejected) {
                            throw new Error(
                                `WorkQueue publish rejected (${rejected.Error?.Code ?? 'Unknown'}): ${
                                    rejected.Error?.Message ?? ''
                                }`,
                            );
                        }
                    }
                } catch (err) {
                    LogError(
                        `[EngagementEventService] Dropped ${batch.length} engagement event(s); WorkQueue publish failed: ${
                            err instanceof Error ? err.message : String(err)
                        }`,
                    );
                }
            }
            if (this.overflowDroppedCount > 0) {
                LogError(
                    `[EngagementEventService] Dropped ${this.overflowDroppedCount} engagement event(s) due to buffer backpressure.`,
                );
                this.overflowDroppedCount = 0;
            }
        } finally {
            markCompleted();
            if (this.drainSequence === drainRun) {
                this.draining = undefined;
            }
        }
    }
}

/**
 * Durable WorkQueue handler registered under `engagement.ingest`.
 * Consumes buffered batches published by {@link EngagementEventService} and persists them
 * via `EngagementEventService.Instance.ProcessIngestBatch(...)`.
 */
@RegisterClass(BaseWorkHandler, ENGAGEMENT_INGEST_HANDLER_KEY)
export class EngagementIngestWorkHandler extends BaseWorkHandler<EngagementIngestWorkPayload & WorkJson> {
    /** 15-minute TTL for per-batch settled-index tracking, exceeding WorkQueue retry backoff windows without an arbitrary count cap. */
    private static readonly BATCH_SETTLED_TTL_MS = 15 * 60 * 1000;

    private readonly settledIndexesByBatch = new Map<string, { Indexes: Set<number>; UpdatedAtMs: number }>();

    public async Handle(
        message: WorkMessage<EngagementIngestWorkPayload & WorkJson>,
        context: WorkContext,
    ): Promise<WorkOutcome> {
        const payload = message.Payload;
        if (!payload || !Array.isArray(payload.Events)) {
            return Outcome.DeadLetter('Invalid engagement.ingest payload: missing Events array');
        }
        if (payload.Events.length === 0) {
            return Outcome.Complete();
        }

        const nowMs = Date.now();
        this.pruneExpiredBatchTracking(nowMs);
        const batchKey = `${message.MessageID ?? ''}::${payload.BatchID ?? ''}`;
        const existingEntry = this.settledIndexesByBatch.get(batchKey);
        const settledIndexes = existingEntry?.Indexes ?? new Set<number>();

        const result = await EngagementEventService.Instance.ProcessIngestBatch(
            payload.Events,
            this.ContextUser,
            this.Provider,
            {
                BatchID: payload.BatchID,
                SkipIndexes: settledIndexes,
                IsRetry: context.Attempt > 1,
            },
        );

        for (const idx of result.SettledIndexes) {
            settledIndexes.add(idx);
        }
        this.settledIndexesByBatch.set(batchKey, { Indexes: settledIndexes, UpdatedAtMs: nowMs });

        if (result.TransientErrorCount > 0) {
            const reason = `${result.TransientErrorCount} engagement event(s) transiently failed in batch ${payload.BatchID ?? 'unknown'}`;
            context.Log.Warn(reason);
            return Outcome.Retry(reason);
        }
        if (result.PermanentErrorCount > 0) {
            const reason = `${result.PermanentErrorCount} engagement event(s) permanently failed validation/persistence in batch ${payload.BatchID ?? 'unknown'}`;
            context.Log.Error(reason);
            if (
                result.PersistedCount === 0 &&
                result.DuplicateSkippedCount === 0 &&
                result.SkippedConsentOrErasedCount === 0
            ) {
                return Outcome.DeadLetter(reason);
            }
        }
        return Outcome.Complete();
    }

    private pruneExpiredBatchTracking(nowMs: number): void {
        const cutoff = nowMs - EngagementIngestWorkHandler.BATCH_SETTLED_TTL_MS;
        for (const [key, entry] of this.settledIndexesByBatch.entries()) {
            if (entry.UpdatedAtMs < cutoff) {
                this.settledIndexesByBatch.delete(key);
            }
        }
    }
}
