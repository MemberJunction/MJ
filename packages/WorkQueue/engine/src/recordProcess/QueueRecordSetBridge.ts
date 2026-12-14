/**
 * @fileoverview Work Queue ↔ Record Set Processing bridge (Content Pipeline substrate S4–S5).
 *
 * Provides:
 * - {@link QueueRecordSetSource}: claims pages from a Work Queue subscription, heartbeats every
 *   active claim on Work Queue's own cadence (`HeartbeatIntervalSeconds`), buffers per-record
 *   progress, maps lapsed/cancelled/hung claims to per-record abort signals, and supplies each
 *   record's attempt metadata.
 * - {@link QueueAwareProcessRunTracker}: wraps any `IProcessRunTracker`, persists durable
 *   `Process Run Detail` rows through the inner tracker, then settles each claim per record
 *   (Complete / Retry with Work Queue backoff / DeadLetter / AcknowledgeCancel).
 * - {@link RegisterQueueScope}: plugs `'Queue'` into `RecordProcessorRegistry` without creating a
 *   reverse dependency from Record Set Processing onto Work Queue.
 *
 * @module @memberjunction/work-queue-engine
 */

import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    IProcessRunTracker,
    IRecordSetSource,
    ProcessCursor,
    ProcessRunMeta,
    ProcessRunSummary,
    RecordBatch,
    RecordProcessorRegistry,
    RecordProgressReport,
    RecordRef,
    RecordResult,
    RecordScopeBuildContext,
    RecordScopeResolution,
    RunCounts,
    RunHandle,
    SourceDescriptor,
} from '@memberjunction/record-set-processor-base';
import {
    ComputeBackoffSeconds,
    HeartbeatIntervalSeconds,
    ITransportConsumer,
    ReceivedDelivery,
    SettleResult,
    SUBSCRIPTION_POLICY_DEFAULTS,
    SubscriptionPolicy,
    WorkProgress,
} from '@memberjunction/work-queue-core';
import { WorkQueueEngine } from '../WorkQueueEngine';

const MAX_PROGRESS_MESSAGE_CHARS = 500; // Delivery.Progress message cap per Content Pipeline spec §10.2
const MS_PER_SECOND = 1_000; // Convert Work Queue policy seconds to JavaScript timer milliseconds
const DEFAULT_RECEIVE_WAIT_SECONDS = 0; // Non-blocking claim by default so runs finish once the queue drains
const MIN_HEARTBEAT_INTERVAL_MS = 50; // Prevent zero/tight timer loops when a test configures sub-second leases
const MAX_CONSECUTIVE_MALFORMED_BATCHES = 10; // Bounds poison-batch drain loops inside a single NextBatch call

/** Lifecycle state of a claimed Work Queue delivery tracked by {@link QueueRecordSetSource}. */
export type DeliveryLifecycleState = 'Active' | 'Lost' | 'Cancelled';

/** In-flight delivery tracking entry passed to protected extension points on {@link QueueRecordSetSource}. */
export interface ActiveDelivery {
    Delivery: ReceivedDelivery;
    Controller: AbortController;
    State: DeliveryLifecycleState;
    LatestProgress?: WorkProgress;
    LastProgressAt: number;
}

/** Extracted entity/record identity from a Work Queue message payload. */
export interface QueuePayloadRecordIdentity {
    EntityID?: string;
    RecordID: string;
}

/** Configuration for {@link QueueRecordSetSource}. */
export interface QueueRecordSetSourceOptions {
    /** Default target entity ID (used when a message payload omits `EntityID`). */
    EntityID: string;
    /** Subscription ID to claim from (either `SubscriptionID` or `SubscriptionName`, or direct `Consumer`). */
    SubscriptionID?: string;
    /** Subscription name to claim from. */
    SubscriptionName?: string;
    /** Explicit subscription policy (required when injecting `Consumer` directly without `WorkQueueEngine`). */
    Policy?: SubscriptionPolicy;
    /** Optional pre-opened consumer (e.g. `InMemoryTransport` in unit tests). */
    Consumer?: ITransportConsumer;
    /** Optional long-poll wait seconds passed to `ITransportConsumer.Receive` (default 0). */
    MaxWaitSeconds?: number;
    /** Optional hung-record no-progress threshold in ms; aborts the record and stops renewing its claim when exceeded. */
    NoProgressTimeoutMs?: number;
    /** Optional heartbeat cadence override in ms (primarily for fast deterministic tests). */
    HeartbeatIntervalMs?: number;
    /** Optional custom extractor mapping a delivery payload to `{ EntityID?, RecordID }`. */
    ExtractRecordID?: (delivery: ReceivedDelivery) => QueuePayloadRecordIdentity | null;
}

/**
 * Record-set source backed by a Work Queue subscription. Claims one page per `NextBatch` call,
 * renews leases for all active claims in the background, and exposes {@link SettleDelivery} for
 * {@link QueueAwareProcessRunTracker}.
 */
export class QueueRecordSetSource implements IRecordSetSource {
    private readonly active = new Map<string, ActiveDelivery>();
    private readonly closeController = new AbortController();
    private consumer: ITransportConsumer | null;
    private ownsConsumer: boolean;
    private policy: SubscriptionPolicy | null;
    private subscriptionID: string | undefined;
    private subscriptionName: string | undefined;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private activeHeartbeat: Promise<void> | null = null;
    private closed = false;

    constructor(private readonly options: QueueRecordSetSourceOptions) {
        this.consumer = options.Consumer ?? null;
        this.ownsConsumer = !options.Consumer;
        this.policy = options.Policy ?? null;
        this.subscriptionID = options.SubscriptionID;
        this.subscriptionName = options.SubscriptionName ?? options.Policy?.SubscriptionName;
    }

    public Describe(): SourceDescriptor {
        return {
            SourceType: 'Queue',
            SourceID: this.subscriptionID,
            SourceFilter: this.subscriptionName ? `queue:${this.subscriptionName}` : undefined,
            EntityID: this.options.EntityID,
        };
    }

    public async NextBatch(
        cursor: ProcessCursor | undefined,
        batchSize: number,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordBatch> {
        if (this.closed || batchSize <= 0) {
            return { Records: [], NextCursor: cursor ?? {}, Exhausted: true };
        }
        const { consumer, policy } = await this.ResolveConsumer(contextUser, provider);
        const waitSeconds = this.options.MaxWaitSeconds ?? DEFAULT_RECEIVE_WAIT_SECONDS;

        // Loop past all-malformed batches so a poison page does not prematurely terminate a run while valid messages follow.
        for (let malformedBatches = 0; malformedBatches < MAX_CONSECUTIVE_MALFORMED_BATCHES; malformedBatches++) {
            const deliveries = await consumer.Receive(batchSize, waitSeconds, this.closeController.signal);
            if (deliveries.length === 0) {
                return { Records: [], NextCursor: cursor ?? {}, Exhausted: true };
            }

            const records: RecordRef[] = [];
            for (const delivery of deliveries) {
                const identity = this.ExtractIdentity(delivery);
                if (!identity) {
                    await this.DeadLetterMalformed(consumer, delivery);
                    continue;
                }
                const entry = this.registerDelivery(delivery);
                records.push(this.ToRecordRef(identity, entry, policy));
            }

            if (records.length > 0) {
                this.ensureHeartbeatTimer(policy);
                return {
                    Records: records,
                    NextCursor: cursor ?? {},
                    Exhausted: false,
                };
            }
        }
        LogError(
            `QueueRecordSetSource: stopped polling subscription '${policy.SubscriptionName}' after ` +
                `${MAX_CONSECUTIVE_MALFORMED_BATCHES} consecutive malformed-only batches; remaining queue items require operator inspection.`,
        );
        return { Records: [], NextCursor: cursor ?? {}, Exhausted: true };
    }

    /**
     * Settles one delivery according to Content Pipeline spec §6.6 priority order:
     * lapsed (no-op) → cancelled (AcknowledgeCancel) → Succeeded/Skipped (Complete) →
     * Fatal or final attempt (DeadLetter/DiscardExhausted) → Transient (Retry with backoff).
     */
    public async SettleDelivery(deliveryID: string, result: RecordResult): Promise<SettleResult | null> {
        const entry = this.active.get(deliveryID);
        if (!entry) {
            return null;
        }
        this.active.delete(deliveryID);
        this.stopHeartbeatIfIdle();

        if (entry.State === 'Lost' || !this.consumer || !this.policy) {
            return null;
        }
        if (entry.State === 'Cancelled') {
            return this.consumer.AcknowledgeCancel(entry.Delivery);
        }
        if (result.Status === 'Succeeded' || result.Status === 'Skipped') {
            return this.consumer.Complete(entry.Delivery);
        }
        return this.SettleFailure(this.consumer, this.policy, entry.Delivery, result);
    }

    /** Stops heartbeats (awaiting any in-flight pass), acknowledges cancelled claims, releases unsettled active claims, and closes owned consumers. */
    public async Close(): Promise<void> {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this.stopHeartbeatTimer();
        this.closeController.abort('Shutdown');
        if (this.activeHeartbeat) {
            await this.activeHeartbeat.catch(() => undefined);
        }

        const remaining = Array.from(this.active.values());
        this.active.clear();
        if (this.consumer) {
            for (const entry of remaining) {
                entry.Controller.abort('Shutdown');
                if (entry.State === 'Cancelled') {
                    await this.consumer.AcknowledgeCancel(entry.Delivery).catch((err: unknown) => {
                        LogError(`QueueRecordSetSource: AcknowledgeCancel failed for '${entry.Delivery.DeliveryID}': ${errorMessageOf(err)}`);
                    });
                } else if (entry.State === 'Active') {
                    await this.consumer.Release(entry.Delivery).catch((err: unknown) => {
                        LogError(`QueueRecordSetSource: Release failed for '${entry.Delivery.DeliveryID}': ${errorMessageOf(err)}`);
                    });
                }
            }
            if (this.ownsConsumer) {
                await this.consumer.Close().catch((err: unknown) => {
                    LogError(`QueueRecordSetSource: consumer.Close() failed: ${errorMessageOf(err)}`);
                });
            }
        }
    }

    /** Test/diagnostics seam: trigger one heartbeat pass immediately. */
    public async RunHeartbeatPass(): Promise<void> {
        if (this.closed || !this.consumer || !this.policy || this.activeHeartbeat || this.active.size === 0) {
            return;
        }
        const pass = this.renewActiveClaims(this.consumer, this.policy).finally(() => {
            if (this.activeHeartbeat === pass) {
                this.activeHeartbeat = null;
            }
        });
        this.activeHeartbeat = pass;
        await pass;
    }

    /** Settles a failed delivery (DeadLetter / DiscardExhausted on Fatal, RejectedInvalid, or final attempt, else Retry). Protected for subclass policy overrides. */
    protected async SettleFailure(
        consumer: ITransportConsumer,
        policy: SubscriptionPolicy,
        delivery: ReceivedDelivery,
        result: RecordResult,
    ): Promise<SettleResult> {
        const errorText = result.ErrorMessage ?? 'Record processing failed';
        const isTerminalFailure = result.FailureKind === 'Fatal' || result.FailureKind === 'RejectedInvalid';
        const isFinal = isTerminalFailure || delivery.Attempt >= policy.MaxAttempts;
        if (isFinal) {
            const reason =
                result.FailureKind === 'RejectedInvalid'
                    ? 'RejectedInvalid'
                    : result.FailureKind === 'Fatal'
                        ? 'FatalError'
                        : 'MaxAttemptsExhausted';
            if (policy.ExhaustionBehavior === 'Discard' && typeof consumer.DiscardExhausted === 'function') {
                return consumer.DiscardExhausted(delivery, reason, errorText);
            }
            return consumer.DeadLetter(delivery, reason, errorText);
        }
        const delaySeconds = ComputeBackoffSeconds(policy, delivery.Attempt, result.RetryDelaySeconds);
        return consumer.Retry(delivery, delaySeconds, errorText);
    }

    private async renewActiveClaims(consumer: ITransportConsumer, policy: SubscriptionPolicy): Promise<void> {
        const now = Date.now();
        const noProgressCap = this.options.NoProgressTimeoutMs;
        for (const entry of Array.from(this.active.values())) {
            if (this.closed) {
                break;
            }
            if (entry.State !== 'Active') {
                continue;
            }
            if (noProgressCap != null && noProgressCap > 0 && now - entry.LastProgressAt >= noProgressCap) {
                entry.State = 'Lost';
                entry.Controller.abort('NoProgress');
                continue;
            }
            try {
                const outcome = await consumer.ExtendLease(entry.Delivery, policy.LeaseSeconds, entry.LatestProgress);
                if (outcome === 'Lost') {
                    entry.State = 'Lost';
                    entry.Controller.abort('LeaseLost');
                } else if (outcome === 'Cancelled') {
                    entry.State = 'Cancelled';
                    entry.Controller.abort('Cancelled');
                }
            } catch (err) {
                LogError(`QueueRecordSetSource: ExtendLease failed for '${entry.Delivery.DeliveryID}': ${errorMessageOf(err)}`);
            }
        }
    }

    private registerDelivery(delivery: ReceivedDelivery): ActiveDelivery {
        const entry: ActiveDelivery = {
            Delivery: delivery,
            Controller: new AbortController(),
            State: 'Active',
            LastProgressAt: Date.now(),
        };
        this.active.set(delivery.DeliveryID, entry);
        return entry;
    }

    /** Maps a claimed delivery into the {@link RecordRef} handed to the processor. Protected so subclasses can attach custom fields. */
    protected ToRecordRef(
        identity: QueuePayloadRecordIdentity,
        entry: ActiveDelivery,
        policy: SubscriptionPolicy,
    ): RecordRef {
        return {
            EntityID: identity.EntityID ?? this.options.EntityID,
            RecordID: identity.RecordID,
            DeliveryID: entry.Delivery.DeliveryID,
            Attempt: entry.Delivery.Attempt,
            MaxAttempts: policy.MaxAttempts,
            Signal: entry.Controller.signal,
            ReportProgress: (progress: RecordProgressReport) => this.RecordProgress(entry, progress),
        };
    }

    /** Buffers per-record progress for the next lease heartbeat. Protected for custom progress mapping. */
    protected RecordProgress(entry: ActiveDelivery, progress: RecordProgressReport): void {
        entry.LastProgressAt = Date.now();
        const message = progress.Message != null ? progress.Message.slice(0, MAX_PROGRESS_MESSAGE_CHARS) : undefined;
        entry.LatestProgress = {
            ...(progress.Percent !== undefined ? { Percent: progress.Percent } : {}),
            ...(message !== undefined ? { Message: message } : {}),
            ...(progress.Data !== undefined ? { Checkpoint: progress.Data as Record<string, string | number | boolean | null> } : {}),
        };
    }

    /** Extracts `{ EntityID?, RecordID }` from a delivery payload. Protected for custom message schemas. */
    protected ExtractIdentity(delivery: ReceivedDelivery): QueuePayloadRecordIdentity | null {
        if (this.options.ExtractRecordID) {
            return this.options.ExtractRecordID(delivery);
        }
        const payload = delivery.Message.Payload;
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
            return null;
        }
        const obj = payload as Record<string, unknown>;
        const rawRecordID = obj.RecordID ?? obj.recordId ?? obj.ID ?? obj.id;
        if (typeof rawRecordID !== 'string' || rawRecordID.trim().length === 0) {
            return null;
        }
        const rawEntityID = obj.EntityID ?? obj.entityId;
        return {
            RecordID: rawRecordID.trim(),
            ...(typeof rawEntityID === 'string' && rawEntityID.trim().length > 0 ? { EntityID: rawEntityID.trim() } : {}),
        };
    }

    /** Dead-letters a malformed delivery whose payload lacked a valid record identity. */
    protected async DeadLetterMalformed(consumer: ITransportConsumer, delivery: ReceivedDelivery): Promise<void> {
        await consumer.DeadLetter(delivery, 'MalformedPayload', 'Work Queue payload is missing a non-empty RecordID').catch((err: unknown) => {
            LogError(`QueueRecordSetSource: DeadLetter failed for malformed delivery '${delivery.DeliveryID}': ${errorMessageOf(err)}`);
        });
    }

    /** Lazily opens the subscription's transport consumer via `WorkQueueEngine`. Protected for custom consumer resolution. */
    protected async ResolveConsumer(
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<{ consumer: ITransportConsumer; policy: SubscriptionPolicy }> {
        if (this.consumer && this.policy) {
            return { consumer: this.consumer, policy: this.policy };
        }
        const engine = WorkQueueEngine.Instance;
        await engine.Config(false, contextUser, provider);
        const sub = this.options.SubscriptionID
            ? engine.Subscriptions.find((s) => UUIDsEqual(s.ID, this.options.SubscriptionID))
            : this.options.SubscriptionName
                ? engine.GetSubscriptionByName(this.options.SubscriptionName)
                : undefined;
        if (!sub) {
            throw new Error(`QueueRecordSetSource: Work Queue subscription '${this.options.SubscriptionID ?? this.options.SubscriptionName ?? '(unspecified)'}' not found`);
        }
        const topic = engine.Metadata.TopicOf(sub);
        if (!topic) {
            throw new Error(`QueueRecordSetSource: topic for subscription '${sub.Name}' not found`);
        }
        const driver = await engine.GetDriver(topic.TransportID);
        const binding = engine.BuildSubscriptionBinding(sub, driver.Capabilities.Filters);
        this.subscriptionID = sub.ID;
        this.subscriptionName = sub.Name;
        this.policy = this.options.Policy ?? binding.Policy;
        this.consumer = driver.OpenConsumer(binding);
        this.ownsConsumer = true;
        return { consumer: this.consumer, policy: this.policy };
    }

    private ensureHeartbeatTimer(policy: SubscriptionPolicy): void {
        if (this.heartbeatTimer) {
            return;
        }
        const intervalMs = Math.max(
            MIN_HEARTBEAT_INTERVAL_MS,
            this.options.HeartbeatIntervalMs ?? Math.round(HeartbeatIntervalSeconds(policy) * MS_PER_SECOND),
        );
        this.heartbeatTimer = setInterval(() => {
            void this.RunHeartbeatPass();
        }, intervalMs);
        if (typeof this.heartbeatTimer.unref === 'function') {
            this.heartbeatTimer.unref();
        }
    }

    private stopHeartbeatIfIdle(): void {
        if (this.active.size === 0) {
            this.stopHeartbeatTimer();
        }
    }

    private stopHeartbeatTimer(): void {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }
}

/**
 * Tracker decorator that delegates run/detail persistence to the inner tracker, flushes any queued
 * detail writes when supported, and then settles each claimed Work Queue delivery per record through
 * its {@link QueueRecordSetSource}. Never settles deliveries when `DryRun` is enabled.
 */
export class QueueAwareProcessRunTracker implements IProcessRunTracker {
    private isDryRun = false;

    constructor(
        private readonly inner: IProcessRunTracker,
        private readonly source: QueueRecordSetSource,
    ) {}

    public BeginRun(meta: ProcessRunMeta, contextUser: UserInfo, provider?: IMetadataProvider): Promise<RunHandle> {
        this.isDryRun = meta.DryRun === true;
        return this.inner.BeginRun(meta, contextUser, provider);
    }

    public async RecordResult(
        handle: RunHandle,
        record: RecordRef,
        result: RecordResult,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<void> {
        await this.inner.RecordResult(handle, record, result, contextUser, provider);
        if (this.isDryRun) {
            return;
        }
        if ('FlushPendingDetails' in this.inner && typeof (this.inner as { FlushPendingDetails?: unknown }).FlushPendingDetails === 'function') {
            await (this.inner as { FlushPendingDetails(): Promise<void> }).FlushPendingDetails();
        }
        const deliveryID = result.DeliveryID ?? record.DeliveryID;
        if (deliveryID) {
            await this.source.SettleDelivery(deliveryID, result);
        }
    }

    public Checkpoint(
        handle: RunHandle,
        cursor: ProcessCursor,
        counts: RunCounts,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        return this.inner.Checkpoint(handle, cursor, counts, contextUser, provider);
    }

    public CompleteRun(
        handle: RunHandle,
        summary: ProcessRunSummary,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<void> {
        return this.inner.CompleteRun(handle, summary, contextUser, provider);
    }

    public LoadResumeCursor(
        handle: RunHandle,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<ProcessCursor | undefined> {
        return this.inner.LoadResumeCursor(handle, contextUser, provider);
    }
}

interface QueueScopeConfigShape {
    SubscriptionID?: string;
    SubscriptionName?: string;
    MaxWaitSeconds?: number;
    NoProgressTimeoutMs?: number;
}

/** Build a {@link QueueRecordSetSource} + {@link QueueAwareProcessRunTracker} wrapper for a registered `'Queue'` scope. */
export function BuildQueueScopeResolution(context: RecordScopeBuildContext): RecordScopeResolution {
    const override = (context.ScopeOverride ?? {}) as QueueScopeConfigShape;
    const config = context.Configuration ? SafeJSONParse<QueueScopeConfigShape>(context.Configuration) ?? {} : {};
    const subscriptionID = override.SubscriptionID ?? config.SubscriptionID;
    const subscriptionName = override.SubscriptionName ?? config.SubscriptionName;
    if (!subscriptionID && !subscriptionName) {
        throw new Error(
            `Record Process '${context.RecordProcessName ?? context.RecordProcessID ?? '(unnamed)'}': ` +
                `Queue scope requires SubscriptionID or SubscriptionName in Scope override or Configuration`,
        );
    }
    const source = new QueueRecordSetSource({
        EntityID: context.EntityID,
        SubscriptionID: subscriptionID,
        SubscriptionName: subscriptionName,
        MaxWaitSeconds: override.MaxWaitSeconds ?? config.MaxWaitSeconds,
        NoProgressTimeoutMs: override.NoProgressTimeoutMs ?? config.NoProgressTimeoutMs,
    });
    return {
        Source: source,
        WrapTracker: (inner: IProcessRunTracker) => new QueueAwareProcessRunTracker(inner, source),
    };
}

/** Register the `'Queue'` scope with `RecordProcessorRegistry`, with an optional custom factory override. */
export function RegisterQueueScope(
    factory: (context: RecordScopeBuildContext) => RecordScopeResolution | null | undefined = BuildQueueScopeResolution,
): void {
    RecordProcessorRegistry.Instance.RegisterScope('Queue', factory);
}

/** Default policy helper for tests constructing an in-memory queue source without metadata rows. */
export function DefaultQueueSubscriptionPolicy(subscriptionName: string, topicName: string): SubscriptionPolicy {
    return {
        ...SUBSCRIPTION_POLICY_DEFAULTS,
        SubscriptionName: subscriptionName,
        TopicName: topicName,
    };
}

function errorMessageOf(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
