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
    ShutdownRegistry,
    UUIDMap,
    UUIDSet,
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
    CoreVisitorService,
    EvaluateVisitorConsent,
    HashVisitorKey,
    IsValidVisitorKeyHash,
    MAX_VISITOR_KEY_LENGTH,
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
    /** Request/client signals evaluated by {@link BotEventClassifier}. */
    BotSignals?: BotClassificationSignals;
    /** Explicit machine-event override; merged with `BotSignals`. */
    IsMachineEvent?: boolean;
}

/** Normalized, JSON-serializable engagement event carried inside `engagement.ingest` WorkQueue messages. */
export interface NormalizedEngagementEventItem {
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
    SkippedConsentOrErasedCount: number;
    ErrorCount: number;
    PersistedEventIDs: string[];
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
    /** When true (default), filters out machine/bot hits (`e.IsMachineEvent = 0`). */
    ExcludeMachineEvents?: boolean;
    /** When true (default), excludes erased visitors (`COALESCE(v.IsErased, 0) = 0`). */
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
        return trimmed.slice(0, MAX_PAGE_URL_LENGTH);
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

function resolvePair(
    entityID: string | null | undefined,
    recordID: string | null | undefined,
): { EntityID: string | null; RecordID: string | null } {
    const cleanEntity = typeof entityID === 'string' && entityID.trim() ? entityID.trim() : null;
    const cleanRecord = typeof recordID === 'string' && recordID.trim() ? recordID.trim() : null;
    if (cleanEntity && cleanRecord) {
        return { EntityID: cleanEntity, RecordID: cleanRecord };
    }
    return { EntityID: null, RecordID: null };
}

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

function createRunViewForProvider(provider: IMetadataProvider): RunView {
    if (typeof RunView.FromMetadataProvider === 'function' && hasRunViewProvider(provider)) {
        return RunView.FromMetadataProvider(provider);
    }
    return new RunView();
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
 */
export function BuildRetroactiveAttributionSQL(options: RetroactiveAttributionSQLOptions = {}): string {
    const schema = validateSchemaIdentifier(options.SchemaName ?? '__mj');
    const predicates: string[] = [];

    if (options.ExcludeMachineEvents !== false) {
        predicates.push('e.IsMachineEvent = 0');
    }
    if (options.ExcludeErasedVisitors !== false) {
        predicates.push('COALESCE(v.IsErased, 0) = 0');
    }
    if (options.PrincipalEntityID) {
        predicates.push(
            `COALESCE(e.PrincipalEntityID, v.PrincipalEntityID) = '${EscapeSQLString(options.PrincipalEntityID)}'`,
        );
    }
    if (options.PrincipalRecordID) {
        predicates.push(
            `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID) = '${EscapeSQLString(options.PrincipalRecordID)}'`,
        );
    }
    if (options.SplitTestID) {
        predicates.push(`e.SplitTestID = '${EscapeSQLString(options.SplitTestID)}'`);
    }
    if (options.SinceISO) {
        predicates.push(`e.OccurredAt >= '${EscapeSQLString(options.SinceISO)}'`);
    }

    const whereClause = predicates.length > 0 ? `\nWHERE ${predicates.join('\n  AND ')}` : '';
    return [
        'SELECT',
        '  e.ID,',
        '  e.VisitorID,',
        '  COALESCE(e.PrincipalEntityID, v.PrincipalEntityID) AS PrincipalEntityID,',
        '  COALESCE(e.PrincipalRecordID, v.PrincipalRecordID) AS PrincipalRecordID,',
        '  e.EventType,',
        '  e.Channel,',
        '  e.SourceEntityID,',
        '  e.SourceRecordID,',
        '  e.SplitTestID,',
        '  e.SplitTestVariantID,',
        '  e.CampaignCode,',
        '  e.UTMSource,',
        '  e.UTMMedium,',
        '  e.UTMCampaign,',
        '  e.PageURL,',
        '  e.IsMachineEvent,',
        '  e.OccurredAt',
        `FROM ${schema}.EngagementEvent AS e`,
        `LEFT JOIN ${schema}.Visitor AS v ON v.ID = e.VisitorID`,
    ].join('\n') + whereClause + '\nORDER BY e.OccurredAt ASC, e.ID ASC';
}

/**
 * Configures {@link EngagementEventService} to publish flushed batches onto the durable
 * `engagement.ingest` WorkQueue topic when `workQueueEnabled` is true.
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
        : undefined;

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

        const classification = BotEventClassifier.Classify({
            ...(input.BotSignals ?? {}),
            HintIsMachineEvent: input.IsMachineEvent === true || input.BotSignals?.HintIsMachineEvent === true,
        });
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
    public Flush(): Promise<void> {
        this.clearTimer();
        this.draining ??= this.drain().finally(() => {
            this.draining = undefined;
        });
        return this.draining;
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
    ): Promise<EngagementBatchProcessResult> {
        if (events.length === 0) {
            return { PersistedCount: 0, SkippedConsentOrErasedCount: 0, ErrorCount: 0, PersistedEventIDs: [] };
        }

        const visitorHashes = events
            .map((e) => e.VisitorKeyHash)
            .filter((h): h is string => Boolean(h && IsValidVisitorKeyHash(h)));
        const visitorsByHash = await CoreVisitorService.Instance.FindVisitorsByHashes(
            visitorHashes,
            contextUser,
            provider,
        );
        const jurisdictionCodesByID = await this.loadJurisdictionCodesForVisitors(
            Array.from(visitorsByHash.values()),
            contextUser,
            provider,
        );

        let persistedCount = 0;
        let skippedConsentOrErasedCount = 0;
        let errorCount = 0;
        const persistedEventIDs: string[] = [];

        for (const event of events) {
            try {
                const resolution = await this.resolveVisitorForEvent(
                    event,
                    visitorsByHash,
                    jurisdictionCodesByID,
                    contextUser,
                    provider,
                );
                if (!resolution.Allowed) {
                    skippedConsentOrErasedCount++;
                    continue;
                }
                const savedID = await this.persistSingleEvent(event, resolution.VisitorID, contextUser, provider);
                if (savedID) {
                    persistedCount++;
                    persistedEventIDs.push(savedID);
                } else {
                    errorCount++;
                }
            } catch (err) {
                errorCount++;
                LogError(
                    `[EngagementEventService] Failed processing engagement event '${event.EventType}': ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            }
        }

        return {
            PersistedCount: persistedCount,
            SkippedConsentOrErasedCount: skippedConsentOrErasedCount,
            ErrorCount: errorCount,
            PersistedEventIDs: persistedEventIDs,
        };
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
        const visitors = await CoreVisitorService.Instance.FindVisitorsForPrincipal(
            params.Principal,
            contextUser,
            provider,
        );
        const nonErasedVisitors = visitors.filter((v) => !v.IsErased);
        const visitorMap = new UUIDMap<MJVisitorEntity>();
        for (const v of nonErasedVisitors) {
            visitorMap.Set(v.ID, v);
        }

        const clauses: string[] = [];
        const directPrincipalClause =
            `(PrincipalEntityID = '${EscapeSQLString(params.Principal.EntityID)}' AND PrincipalRecordID = '${EscapeSQLString(params.Principal.RecordID)}')`;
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
            const effectiveEntityID =
                event.PrincipalEntityID ?? linkedVisitor?.PrincipalEntityID ?? params.Principal.EntityID;
            const effectiveRecordID =
                event.PrincipalRecordID ?? linkedVisitor?.PrincipalRecordID ?? params.Principal.RecordID;

            projected.push({
                EventID: event.ID,
                EventType: event.EventType,
                Channel: event.Channel,
                VisitorID: event.VisitorID,
                EventPrincipalEntityID: event.PrincipalEntityID,
                EventPrincipalRecordID: event.PrincipalRecordID,
                EffectivePrincipalEntityID: effectiveEntityID,
                EffectivePrincipalRecordID: effectiveRecordID,
                AttributedRetroactively: !event.PrincipalRecordID && Boolean(effectiveRecordID),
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
        let visitorKeyHash: string | null = null;
        if (input.RawVisitorKey?.trim()) {
            visitorKeyHash = HashVisitorKey(input.RawVisitorKey);
        } else if (input.VisitorKeyHash?.trim()) {
            const candidate = input.VisitorKeyHash.trim().toLowerCase();
            visitorKeyHash = IsValidVisitorKeyHash(candidate) ? candidate : null;
        }

        const principalPair = resolvePair(input.PrincipalEntityID, input.PrincipalRecordID);
        const sourcePair = resolvePair(input.SourceEntityID, input.SourceRecordID);
        const occurredAtDate =
            input.OccurredAt instanceof Date
                ? input.OccurredAt
                : input.OccurredAt
                    ? new Date(input.OccurredAt)
                    : new Date();
        const occurredAtISO = Number.isNaN(occurredAtDate.getTime())
            ? new Date().toISOString()
            : occurredAtDate.toISOString();

        return {
            EventType: input.EventType,
            Channel: channel,
            VisitorID: truncateString(input.VisitorID, MAX_SESSION_ID_LENGTH),
            VisitorKeyHash: visitorKeyHash,
            PrincipalEntityID: principalPair.EntityID,
            PrincipalRecordID: principalPair.RecordID,
            SourceEntityID: sourcePair.EntityID,
            SourceRecordID: sourcePair.RecordID,
            SplitTestID: truncateString(input.SplitTestID, MAX_SESSION_ID_LENGTH),
            SplitTestVariantID: truncateString(input.SplitTestVariantID, MAX_SESSION_ID_LENGTH),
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
            IsMachineEvent: isMachineEvent,
            Properties: serializeProperties(input.Properties),
            OccurredAt: occurredAtISO,
            JurisdictionCode: input.JurisdictionCode?.trim().toUpperCase() || null,
            GlobalPrivacyControl: input.GlobalPrivacyControl === true,
        };
    }

    private async resolveVisitorForEvent(
        event: NormalizedEngagementEventItem,
        visitorsByHash: Map<string, MJVisitorEntity>,
        jurisdictionCodesByID: UUIDMap<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ Allowed: boolean; VisitorID: string | null }> {
        let visitor: MJVisitorEntity | null = null;

        if (event.VisitorKeyHash) {
            visitor = visitorsByHash.get(event.VisitorKeyHash) ?? null;
            if (!visitor && this.autoCreateVisitors) {
                const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
                    {
                        VisitorKeyHash: event.VisitorKeyHash,
                        JurisdictionCode: event.JurisdictionCode,
                        GlobalPrivacyControl: event.GlobalPrivacyControl,
                        // Machine/bot hits never pollute human FirstTouch/LastTouch attribution snapshots
                        Attribution: event.IsMachineEvent ? null : buildAttributionFromEvent(event),
                        SeenAt: new Date(event.OccurredAt),
                    },
                    contextUser,
                    provider,
                );
                visitor = created.Visitor;
                visitorsByHash.set(event.VisitorKeyHash, visitor);
                if (!created.ConsentDecision.TrackingAllowed) {
                    return { Allowed: false, VisitorID: visitor.ID };
                }
                return { Allowed: true, VisitorID: visitor.ID };
            }
        } else if (event.VisitorID) {
            visitor = await CoreVisitorService.Instance.FindVisitorByID(event.VisitorID, contextUser, provider);
        }

        if (!visitor) {
            const anonymousConsent = EvaluateVisitorConsent({
                TrackingConsentState: 'Unknown',
                JurisdictionCode: event.JurisdictionCode,
                GlobalPrivacyControl: event.GlobalPrivacyControl,
                IsErased: false,
            });
            return { Allowed: anonymousConsent.TrackingAllowed, VisitorID: event.VisitorID };
        }

        const canonical = visitor.MergedIntoVisitorID
            ? await CoreVisitorService.Instance.ResolveCanonicalVisitor(visitor, contextUser, provider)
            : visitor;

        const config = parseVisitorConfiguration(canonical);
        if (canonical.JurisdictionID && !jurisdictionCodesByID.Has(canonical.JurisdictionID)) {
            const extraJurisdictions = await this.loadJurisdictionCodesForVisitors([canonical], contextUser, provider);
            const resolvedCode = extraJurisdictions.Get(canonical.JurisdictionID);
            if (resolvedCode) {
                jurisdictionCodesByID.Set(canonical.JurisdictionID, resolvedCode);
            }
        }
        const jurisdictionCode =
            event.JurisdictionCode ??
            (canonical.JurisdictionID ? jurisdictionCodesByID.Get(canonical.JurisdictionID) ?? null : null);

        const consentDecision = EvaluateVisitorConsent({
            TrackingConsentState: canonical.TrackingConsentState,
            JurisdictionCode: jurisdictionCode,
            GlobalPrivacyControl: event.GlobalPrivacyControl || config?.GlobalPrivacyControl === true,
            IsErased: canonical.IsErased || visitor.IsErased,
            ConsentCategories: config?.ConsentCategories ?? null,
        });
        if (!consentDecision.TrackingAllowed) {
            return { Allowed: false, VisitorID: canonical.ID };
        }

        const attribution = event.IsMachineEvent ? null : buildAttributionFromEvent(event);
        if (attribution) {
            const eventDate = new Date(event.OccurredAt);
            const existingLastMs = canonical.LastSeenAt instanceof Date
                ? canonical.LastSeenAt.getTime()
                : canonical.LastSeenAt
                    ? Date.parse(String(canonical.LastSeenAt))
                    : NaN;
            if (!Number.isFinite(existingLastMs) || eventDate.getTime() > existingLastMs) {
                canonical.LastSeenAt = eventDate;
            }
            if (!canonical.FirstTouchAttribution) {
                canonical.FirstTouchAttribution = JSON.stringify(attribution);
            }
            canonical.LastTouchAttribution = JSON.stringify(attribution);
            const canonicalSaved = await canonical.Save();
            if (!canonicalSaved) {
                LogError(
                    `[EngagementEventService] Failed updating attribution on visitor ${canonical.ID}: ${
                        canonical.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`,
                );
            }
        }

        return { Allowed: true, VisitorID: visitor.ID };
    }

    private async persistSingleEvent(
        event: NormalizedEngagementEventItem,
        resolvedVisitorID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const entity = await provider.GetEntityObject<MJEngagementEventEntity>(
            ENGAGEMENT_EVENTS_ENTITY,
            contextUser,
        );
        entity.NewRecord();
        entity.VisitorID = resolvedVisitorID;
        entity.PrincipalEntityID = event.PrincipalEntityID;
        entity.PrincipalRecordID = event.PrincipalRecordID;
        entity.EventType = event.EventType;
        entity.Channel = event.Channel;
        entity.SourceEntityID = event.SourceEntityID;
        entity.SourceRecordID = event.SourceRecordID;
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
                    return null;
                }
            }
            return this.insertEngagementEventDirect(entity, provider, contextUser);
        }

        const saved = await entity.Save();
        if (!saved) {
            LogError(
                `[EngagementEventService] Failed to save EngagementEvent '${event.EventType}': ${
                    entity.LatestResult?.CompleteMessage ?? 'unknown error'
                }`,
            );
            return null;
        }
        return entity.ID;
    }

    private async insertEngagementEventDirect(
        entity: MJEngagementEventEntity,
        provider: IMetadataProvider & DirectSqlInsertProvider,
        contextUser: UserInfo,
    ): Promise<string | null> {
        const recordId = entity.ID?.trim() || crypto.randomUUID();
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

        await provider.ExecuteSQL(sql, params, { isMutation: true }, contextUser);
        return recordId;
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
        if (result.Success && result.Results) {
            for (const row of result.Results) {
                if (row.ID && row.Code) {
                    map.Set(row.ID, row.Code.trim().toUpperCase());
                }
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

    private async drain(): Promise<void> {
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
    }
}

/**
 * Durable WorkQueue handler registered under `engagement.ingest`.
 * Consumes buffered batches published by {@link EngagementEventService} and persists them
 * via `EngagementEventService.Instance.ProcessIngestBatch(...)`.
 */
@RegisterClass(BaseWorkHandler, ENGAGEMENT_INGEST_HANDLER_KEY)
export class EngagementIngestWorkHandler extends BaseWorkHandler<EngagementIngestWorkPayload & WorkJson> {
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
        const result = await EngagementEventService.Instance.ProcessIngestBatch(
            payload.Events,
            this.ContextUser,
            this.Provider,
        );
        if (result.ErrorCount > 0) {
            const reason = `${result.ErrorCount} engagement event(s) failed to persist in batch ${payload.BatchID ?? 'unknown'}`;
            context.Log.Warn(reason);
            return Outcome.Retry(reason);
        }
        return Outcome.Complete();
    }
}
