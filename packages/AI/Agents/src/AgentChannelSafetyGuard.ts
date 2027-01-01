import { ApplyAgentInboxOrgPolicyGate } from './helpers/AgentInboxOrgPolicyHelper';
/**
 * @fileoverview Durable multi-pod safety guard for Agent Inbox / Channel turns:
 * - Immediate kill-switch gate for paused agent policies (`Status !== 'Active'`),
 *   inactive agents, or deactivated owner users (mail stays stored; replies halt immediately).
 * - Durable DB loop-breaker (thread-lifetime `ThreadAgentTurns`), hourly thread reply caps,
 *   true org-wide / agent-wide / per-sender daily spend caps, and insert-only atomic 1/day
 *   polite-decline caps backed by `MJ: AI Agent Channel Rate Ledgers`.
 * - Atomic reservation (`TryReserveTurnSlot`) + atomic SQL increment (SQL Server & PostgreSQL)
 *   with optimistic-concurrency retry fallback and idempotent turn-level usage accounting.
 * - Throttled owner alert emission (at most 1 alert per cap/window, including zero-limit caps)
 *   when a ceiling trips at $0 further AI cost.
 *
 * @module @memberjunction/ai-agents
 */
import { type IMetadataProvider, type IRunViewProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentChannelRateLedgerEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import { type AtomicSqlCapableProvider, ExecuteAtomicChannelLedgerSqlIncrement, IsUniqueConstraintMessage } from './AgentChannelSafetyLedgerSql';

export type ChannelRateBucketType = MJAIAgentChannelRateLedgerEntity['BucketType'];

/** Strongly typed contract for `MJ: AI Agent Channel Rate Ledgers` entities (real or test doubles). */
export interface ChannelRateLedgerRecord {
    ID: string;
    AgentID: string;
    OwnerUserID: string;
    ChannelKey: string;
    BucketType: ChannelRateBucketType;
    BucketKey: string;
    WindowStart: Date;
    WindowEnd: Date;
    EventCount: number;
    SpendUSD: number;
    AlertSentAt: Date | null;
    __mj_UpdatedAt?: Date;
    NewRecord: () => void;
    Save: () => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string } | null;
}

export interface AgentChannelActivationInput {
    readonly AgentStatus: string | null | undefined;
    readonly PolicyStatus?: string | null | undefined;
    readonly OwnerUserIsActive: boolean | null | undefined;
}

export interface AgentChannelActivationDecision {
    readonly Allowed: boolean;
    readonly ReasonCode: 'ACTIVE' | 'AGENT_NOT_ACTIVE' | 'AGENT_PAUSED' | 'OWNER_USER_DEACTIVATED';
    readonly Message: string;
}

/**
 * Deterministic activation kill-switch gate evaluated BEFORE dispatching any agent channel reply/wake.
 * Inbound mail remains stored in the Unified Inbox while replies halt immediately.
 */
export function EvaluateAgentChannelActivationGate(
    input: AgentChannelActivationInput
): AgentChannelActivationDecision {
    if (input.OwnerUserIsActive === false) {
        return {
            Allowed: false,
            ReasonCode: 'OWNER_USER_DEACTIVATED',
            Message: 'Owner user account is deactivated; agent channel replies are halted while inbound mail remains stored.',
        };
    }
    const agentStatus = (input.AgentStatus ?? '').trim();
    if (agentStatus !== 'Active') {
        return {
            Allowed: false,
            ReasonCode: 'AGENT_NOT_ACTIVE',
            Message: `Agent status is '${agentStatus || 'Unknown'}'; agent channel replies are halted.`,
        };
    }
    if (input.PolicyStatus !== undefined && input.PolicyStatus !== null) {
        const policyStatus = input.PolicyStatus.trim();
        if (policyStatus !== 'Active') {
            return {
                Allowed: false,
                ReasonCode: 'AGENT_PAUSED',
                Message: `Agent user policy status is '${policyStatus}'; agent channel replies are paused while inbound mail remains stored.`,
            };
        }
    }
    return {
        Allowed: true,
        ReasonCode: 'ACTIVE',
        Message: 'Agent channel execution permitted.',
    };
}

export interface AgentChannelSafetyLimits {
    readonly MaxAgentTurnsPerThread?: number | null;
    readonly MaxRepliesPerThreadPerHour?: number | null;
    readonly PerSenderDailySpendCapUSD?: number | null;
    readonly AgentDailySpendCapUSD?: number | null;
    readonly OrgDailySpendCapUSD?: number | null;
}

export interface EvaluateChannelSafetyInput {
    readonly Provider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly AgentID: string;
    readonly OwnerUserID: string;
    readonly ChannelKey: string;
    readonly ThreadKey: string;
    readonly SenderKey: string;
    readonly Limits: AgentChannelSafetyLimits;
    /** Projected cost of this turn (e.g. 0 for pre-check against already-exhausted spend ceilings). */
    readonly EstimatedTurnCostUSD?: number;
    /** Optional unique turn identifier for idempotent reservation & usage reconciliation. */
    readonly TurnID?: string;
    /** Optional notification callback invoked once per window when a ceiling trips. */
    readonly OnOwnerCapAlert?: (alert: ChannelSafetyCapAlert) => Promise<void>;
    readonly Now?: Date;
}

export interface ChannelSafetyCapAlert {
    readonly AgentID: string;
    readonly OwnerUserID: string;
    readonly ChannelKey: string;
    readonly BlockedByBucket: ChannelRateBucketType;
    readonly BucketKey: string;
    readonly Reason: string;
}

export interface EvaluateChannelSafetyResult {
    readonly Allowed: boolean;
    readonly BlockedByBucket?: ChannelRateBucketType;
    readonly ShouldAlertOwner: boolean;
    readonly Reason: string;
}

export interface RecordChannelTurnUsageInput {
    readonly Provider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly AgentID: string;
    readonly OwnerUserID: string;
    readonly ChannelKey: string;
    readonly ThreadKey: string;
    readonly SenderKey: string;
    readonly ActualSpendUSD?: number;
    readonly ActualCostUSD?: number;
    readonly DidSendReply?: boolean;
    readonly SentReply?: boolean;
    /** Unique turn identifier to guarantee idempotent accounting on retries. */
    readonly TurnID?: string;
    /** Set true when `TryReserveTurnSlot` already incremented `ThreadAgentTurns` for this turn. */
    readonly TurnAlreadyReserved?: boolean;
    /** Estimated USD previously reserved by `TryReserveTurnSlot` for this turn (deducted on settle so spend is never double-counted). */
    readonly ReservedSpendUSD?: number;
    readonly Now?: Date;
}

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
/** Bounded retry ceiling for concurrent unique-key collisions on initial ledger row creation across pods. */
const MAX_OPTIMISTIC_RETRIES = 6;
/** FIFO ring size bounding in-memory TurnID idempotency entries to prevent unbounded heap growth on long-lived workers. */
const MAX_TRACKED_TURN_IDS = 5000;

/** Stable lifetime window for cumulative per-thread agent-turn loop caps (never resets at UTC midnight). */
const THREAD_LIFETIME_WINDOW = {
    start: new Date(Date.UTC(1970, 0, 1, 0, 0, 0, 0)),
    end: new Date(Date.UTC(9999, 11, 31, 23, 59, 59, 0)),
} as const;

function normalizeLedgerKey(raw: string): string {
    return raw.trim().normalize('NFC').toLowerCase();
}

function utcDayWindow(now: Date): { start: Date; end: Date; keySuffix: string } {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
    const end = new Date(start.getTime() + ONE_DAY_MS);
    const keySuffix = start.toISOString().slice(0, 10);
    return { start, end, keySuffix };
}

function utcHourWindow(now: Date): { start: Date; end: Date; keySuffix: string } {
    const start = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), 0, 0, 0)
    );
    const end = new Date(start.getTime() + ONE_HOUR_MS);
    const keySuffix = start.toISOString().slice(0, 13);
    return { start, end, keySuffix };
}

/**
 * Durable DB-backed safety guard enforcing per-thread loop limits, hourly reply limits,
 * true org-wide / agent-wide / per-sender daily spend ceilings, and insert-only atomic
 * 1/day polite-decline limits across pods.
 */
export class AgentChannelSafetyGuard {
    private static readonly ENTITY_NAME = 'MJ: AI Agent Channel Rate Ledgers';

    /** Per-key in-process mutex chain preventing concurrent read-modify-write races within a single pod. */
    private static readonly scopeLocks = new Map<string, Promise<void>>();

    /** Idempotency registry tracking completed bucket writes per `TurnID` (bounded FIFO). */
    private static readonly completedTurnBuckets = new Map<string, Set<string>>();
    /** Tracks estimated USD reserved by `TryReserveTurnSlot` per `TurnID` for reconciliation on settle. */
    private static readonly reservedSpendByTurnId = new Map<string, number>();

    private static async withScopeLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
        const previous = AgentChannelSafetyGuard.scopeLocks.get(lockKey) ?? Promise.resolve();
        let release!: () => void;
        const current = new Promise<void>((resolve) => {
            release = resolve;
        });
        const chained = previous.then(() => current);
        AgentChannelSafetyGuard.scopeLocks.set(lockKey, chained);
        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (AgentChannelSafetyGuard.scopeLocks.get(lockKey) === chained) {
                AgentChannelSafetyGuard.scopeLocks.delete(lockKey);
            }
        }
    }

    private static getOrCreateTurnBucketSet(turnId: string): Set<string> {
        let set = AgentChannelSafetyGuard.completedTurnBuckets.get(turnId);
        if (!set) {
            if (AgentChannelSafetyGuard.completedTurnBuckets.size >= MAX_TRACKED_TURN_IDS) {
                const oldestKey = AgentChannelSafetyGuard.completedTurnBuckets.keys().next().value;
                if (oldestKey !== undefined) {
                    AgentChannelSafetyGuard.completedTurnBuckets.delete(oldestKey);
                }
            }
            set = new Set<string>();
            AgentChannelSafetyGuard.completedTurnBuckets.set(turnId, set);
        }
        return set;
    }

    /**
     * Checks all configured loop, hourly-rate, and daily spend caps BEFORE invoking any LLM.
     * Fails closed on DB error so a storage outage never causes runaway AI spend or email loops.
     */
    public async EvaluatePreTurnCaps(input: EvaluateChannelSafetyInput): Promise<EvaluateChannelSafetyResult> {
        return this.evaluateCapsInternal(input, false);
    }

    /**
     * Atomically checks all configured caps AND reserves a `ThreadAgentTurns` slot (plus optional
     * estimated spend) BEFORE starting a turn so concurrent workers cannot overshoot a cap.
     * Fails closed on DB error.
     */
    public async TryReserveTurnSlot(input: EvaluateChannelSafetyInput): Promise<EvaluateChannelSafetyResult> {
        const normalizedChannel = normalizeLedgerKey(input.ChannelKey);
        const normalizedThread = normalizeLedgerKey(input.ThreadKey);
        const lockKey =
            typeof input.Limits.OrgDailySpendCapUSD === 'number'
                ? 'reserve:org'
                : typeof input.Limits.AgentDailySpendCapUSD === 'number'
                  ? `reserve:agent:${NormalizeUUID(input.AgentID)}`
                  : `reserve:${NormalizeUUID(input.AgentID)}:${normalizedChannel}:${normalizedThread}`;
        return AgentChannelSafetyGuard.withScopeLock(lockKey, () => this.evaluateCapsInternal(input, true));
    }

    private async evaluateCapsInternal(
        input: EvaluateChannelSafetyInput,
        reserveTurnSlot: boolean
    ): Promise<EvaluateChannelSafetyResult> {
        const now = input.Now ?? new Date();

        const orgGate = await ApplyAgentInboxOrgPolicyGate(input.Provider, input.ContextUser, input.Limits);
        if (orgGate.BlockedResult) return orgGate.BlockedResult;
        input = { ...input, Limits: orgGate.EffectiveLimits };
        const dayWin = utcDayWindow(now);
        const hourWin = utcHourWindow(now);
        const estimated = Math.max(0, input.EstimatedTurnCostUSD ?? 0);
        const normalizedChannel = normalizeLedgerKey(input.ChannelKey);
        const normalizedThread = normalizeLedgerKey(input.ThreadKey);
        const normalizedSender = normalizeLedgerKey(input.SenderKey);

        interface CheckSpec {
            bucketType: ChannelRateBucketType;
            bucketKey: string;
            windowStart: Date;
            windowEnd: Date;
            kind: 'count' | 'spend';
            limit: number;
            scopeMode: 'exact' | 'agentWide' | 'orgWide';
            label: string;
        }

        const checks: CheckSpec[] = [];
        if (typeof input.Limits.MaxAgentTurnsPerThread === 'number') {
            checks.push({
                bucketType: 'ThreadAgentTurns',
                bucketKey: normalizedThread,
                windowStart: THREAD_LIFETIME_WINDOW.start,
                windowEnd: THREAD_LIFETIME_WINDOW.end,
                kind: 'count',
                limit: input.Limits.MaxAgentTurnsPerThread,
                scopeMode: 'exact',
                label: `MaxAgentTurnsPerThread (${input.Limits.MaxAgentTurnsPerThread})`,
            });
        }
        if (typeof input.Limits.MaxRepliesPerThreadPerHour === 'number') {
            checks.push({
                bucketType: 'ThreadHourlyReplies',
                bucketKey: `${normalizedThread}:${hourWin.keySuffix}`,
                windowStart: hourWin.start,
                windowEnd: hourWin.end,
                kind: 'count',
                limit: input.Limits.MaxRepliesPerThreadPerHour,
                scopeMode: 'exact',
                label: `MaxRepliesPerThreadPerHour (${input.Limits.MaxRepliesPerThreadPerHour})`,
            });
        }
        if (typeof input.Limits.PerSenderDailySpendCapUSD === 'number') {
            checks.push({
                bucketType: 'SenderDailySpend',
                bucketKey: normalizedSender,
                windowStart: dayWin.start,
                windowEnd: dayWin.end,
                kind: 'spend',
                limit: input.Limits.PerSenderDailySpendCapUSD,
                scopeMode: 'exact',
                label: `PerSenderDailySpendCapUSD ($${input.Limits.PerSenderDailySpendCapUSD.toFixed(4)})`,
            });
        }
        if (typeof input.Limits.AgentDailySpendCapUSD === 'number') {
            checks.push({
                bucketType: 'AgentDailySpend',
                bucketKey: `agent:${NormalizeUUID(input.AgentID)}`,
                windowStart: dayWin.start,
                windowEnd: dayWin.end,
                kind: 'spend',
                limit: input.Limits.AgentDailySpendCapUSD,
                scopeMode: 'agentWide',
                label: `AgentDailySpendCapUSD ($${input.Limits.AgentDailySpendCapUSD.toFixed(4)})`,
            });
        }
        if (typeof input.Limits.OrgDailySpendCapUSD === 'number') {
            checks.push({
                bucketType: 'OrgDailySpend',
                bucketKey: 'org',
                windowStart: dayWin.start,
                windowEnd: dayWin.end,
                kind: 'spend',
                limit: input.Limits.OrgDailySpendCapUSD,
                scopeMode: 'orgWide',
                label: `OrgDailySpendCapUSD ($${input.Limits.OrgDailySpendCapUSD.toFixed(4)})`,
            });
        }

        for (const check of checks) {
            const loaded = await this.loadBucketAggregate({
                provider: input.Provider,
                contextUser: input.ContextUser,
                agentId: input.AgentID,
                ownerUserId: input.OwnerUserID,
                channelKey: normalizedChannel,
                bucketType: check.bucketType,
                bucketKey: check.bucketKey,
                windowStart: check.windowStart,
                scopeMode: check.scopeMode,
            });
            if (!loaded.Ok) {
                return {
                    Allowed: false,
                    BlockedByBucket: check.bucketType,
                    ShouldAlertOwner: false,
                    Reason: `Safety ledger lookup failed (fail-closed) for ${check.bucketType}: ${loaded.Error}`,
                };
            }

            const breached =
                check.kind === 'count'
                    ? loaded.TotalEventCount >= check.limit
                    : loaded.TotalSpendUSD >= check.limit || loaded.TotalSpendUSD + estimated > check.limit;

            if (breached) {
                const reason =
                    check.kind === 'count'
                        ? `Channel safety cap reached: ${check.label} (current=${loaded.TotalEventCount}).`
                        : `Channel spend cap reached: ${check.label} (current=$${loaded.TotalSpendUSD.toFixed(4)}, est=$${estimated.toFixed(4)}).`;

                const shouldAlert = !loaded.AnyAlertSent;
                if (shouldAlert) {
                    const marked = await this.markAlertSentDurable({
                        provider: input.Provider,
                        contextUser: input.ContextUser,
                        existingRow: loaded.PrimaryRow,
                        agentId: input.AgentID,
                        ownerUserId: input.OwnerUserID,
                        channelKey: normalizedChannel,
                        bucketType: check.bucketType,
                        bucketKey: check.bucketKey,
                        windowStart: check.windowStart,
                        windowEnd: check.windowEnd,
                        now,
                    });
                    if (marked && input.OnOwnerCapAlert) {
                        try {
                            await input.OnOwnerCapAlert({
                                AgentID: input.AgentID,
                                OwnerUserID: input.OwnerUserID,
                                ChannelKey: normalizedChannel,
                                BlockedByBucket: check.bucketType,
                                BucketKey: check.bucketKey,
                                Reason: reason,
                            });
                        } catch {
                            // Alert notification failure must never bypass cap enforcement.
                        }
                    }
                    return {
                        Allowed: false,
                        BlockedByBucket: check.bucketType,
                        ShouldAlertOwner: marked,
                        Reason: reason,
                    };
                }

                return {
                    Allowed: false,
                    BlockedByBucket: check.bucketType,
                    ShouldAlertOwner: false,
                    Reason: reason,
                };
            }
        }

        if (reserveTurnSlot) {
            const turnCap =
                typeof input.Limits.MaxAgentTurnsPerThread === 'number'
                    ? input.Limits.MaxAgentTurnsPerThread
                    : undefined;
            const turnId = input.TurnID?.trim();
            const turnSet = turnId ? AgentChannelSafetyGuard.getOrCreateTurnBucketSet(turnId) : null;
            if (!turnSet || !turnSet.has('ThreadAgentTurns')) {
                const reserved = await this.atomicIncrementOrReserve({
                    provider: input.Provider,
                    contextUser: input.ContextUser,
                    agentId: input.AgentID,
                    ownerUserId: input.OwnerUserID,
                    channelKey: normalizedChannel,
                    bucketType: 'ThreadAgentTurns',
                    bucketKey: normalizedThread,
                    windowStart: THREAD_LIFETIME_WINDOW.start,
                    windowEnd: THREAD_LIFETIME_WINDOW.end,
                    eventDelta: 1,
                    spendDelta: 0,
                    maxEventCap: turnCap,
                });
                if (!reserved.Ok) {
                    return {
                        Allowed: false,
                        BlockedByBucket: 'ThreadAgentTurns',
                        ShouldAlertOwner: false,
                        Reason: reserved.CapExceeded
                            ? `Channel safety cap reached concurrently: MaxAgentTurnsPerThread (${turnCap}).`
                            : `Failed to reserve turn slot (fail-closed): ${reserved.Error}`,
                    };
                }
                if (turnSet) {
                    turnSet.add('ThreadAgentTurns');
                }
            }
            if (estimated > 0) {
                const spendBuckets: Array<{ tag: string; bucketType: ChannelRateBucketType; bucketKey: string }> = [
                    { tag: 'ReserveSenderDailySpend', bucketType: 'SenderDailySpend', bucketKey: normalizedSender },
                    { tag: 'ReserveAgentDailySpend', bucketType: 'AgentDailySpend', bucketKey: `agent:${NormalizeUUID(input.AgentID)}` },
                    { tag: 'ReserveOrgDailySpend', bucketType: 'OrgDailySpend', bucketKey: 'org' },
                ];
                for (const sb of spendBuckets) {
                    if (turnSet && turnSet.has(sb.tag)) continue;
                    const sRes = await this.atomicIncrementOrReserve({
                        provider: input.Provider,
                        contextUser: input.ContextUser,
                        agentId: input.AgentID,
                        ownerUserId: input.OwnerUserID,
                        channelKey: normalizedChannel,
                        bucketType: sb.bucketType,
                        bucketKey: sb.bucketKey,
                        windowStart: dayWin.start,
                        windowEnd: dayWin.end,
                        eventDelta: 0,
                        spendDelta: estimated,
                    });
                    if (!sRes.Ok) {
                        return {
                            Allowed: false,
                            BlockedByBucket: sb.bucketType,
                            ShouldAlertOwner: false,
                            Reason: `Failed to reserve estimated spend in ${sb.bucketType} (fail-closed): ${sRes.Error}`,
                        };
                    }
                    if (turnSet) turnSet.add(sb.tag);
                }
                if (turnId) {
                    AgentChannelSafetyGuard.reservedSpendByTurnId.set(turnId, estimated);
                }
            }
        }

        return {
            Allowed: true,
            ShouldAlertOwner: false,
            Reason: reserveTurnSlot ? 'All channel safety caps within limits; turn slot reserved.' : 'All channel safety caps within limits.',
        };
    }

    /**
     * Records a completed agent channel turn's count and actual LLM spend durably across
     * thread, hourly reply, per-sender, agent-wide, and org-wide buckets.
     * Supports idempotency via `TurnID` and wraps writes in a DB transaction when supported.
     */
    public async RecordTurnUsage(input: RecordChannelTurnUsageInput): Promise<void> {
        const turnIdForLock = input.TurnID?.trim();
        if (turnIdForLock) {
            return AgentChannelSafetyGuard.withScopeLock(`turn:${turnIdForLock}`, () =>
                this.recordTurnUsageInternal(input)
            );
        }
        return this.recordTurnUsageInternal(input);
    }

    private async recordTurnUsageInternal(input: RecordChannelTurnUsageInput): Promise<void> {
        const now = input.Now ?? new Date();
        const dayWin = utcDayWindow(now);
        const hourWin = utcHourWindow(now);
        const rawSpend = input.ActualSpendUSD ?? input.ActualCostUSD ?? 0;
        const totalSpend = Math.max(0, Number.isFinite(rawSpend) ? rawSpend : 0);
        const turnIdForReserved = input.TurnID?.trim();
        const reservedSpend =
            typeof input.ReservedSpendUSD === 'number' && Number.isFinite(input.ReservedSpendUSD)
                ? Math.max(0, input.ReservedSpendUSD)
                : turnIdForReserved
                  ? (AgentChannelSafetyGuard.reservedSpendByTurnId.get(turnIdForReserved) ?? 0)
                  : 0;
        const spend = Math.max(0, totalSpend - reservedSpend);
        const normalizedChannel = normalizeLedgerKey(input.ChannelKey);
        const normalizedThread = normalizeLedgerKey(input.ThreadKey);
        const normalizedSender = normalizeLedgerKey(input.SenderKey);
        const turnId = input.TurnID?.trim();
        const completedSet = turnId ? AgentChannelSafetyGuard.getOrCreateTurnBucketSet(turnId) : null;

        interface BucketWrite {
            tag: string;
            bucketType: ChannelRateBucketType;
            bucketKey: string;
            windowStart: Date;
            windowEnd: Date;
            eventDelta: number;
            spendDelta: number;
        }

        const writes: BucketWrite[] = [];
        if (!input.TurnAlreadyReserved) {
            writes.push({
                tag: 'ThreadAgentTurns',
                bucketType: 'ThreadAgentTurns',
                bucketKey: normalizedThread,
                windowStart: THREAD_LIFETIME_WINDOW.start,
                windowEnd: THREAD_LIFETIME_WINDOW.end,
                eventDelta: 1,
                spendDelta: spend,
            });
        }
        if (input.DidSendReply || input.SentReply) {
            writes.push({
                tag: 'ThreadHourlyReplies',
                bucketType: 'ThreadHourlyReplies',
                bucketKey: `${normalizedThread}:${hourWin.keySuffix}`,
                windowStart: hourWin.start,
                windowEnd: hourWin.end,
                eventDelta: 1,
                spendDelta: 0,
            });
        }
        if (spend > 0) {
            writes.push(
                {
                    tag: 'SenderDailySpend',
                    bucketType: 'SenderDailySpend',
                    bucketKey: normalizedSender,
                    windowStart: dayWin.start,
                    windowEnd: dayWin.end,
                    eventDelta: 1,
                    spendDelta: spend,
                },
                {
                    tag: 'AgentDailySpend',
                    bucketType: 'AgentDailySpend',
                    bucketKey: `agent:${NormalizeUUID(input.AgentID)}`,
                    windowStart: dayWin.start,
                    windowEnd: dayWin.end,
                    eventDelta: 1,
                    spendDelta: spend,
                },
                {
                    tag: 'OrgDailySpend',
                    bucketType: 'OrgDailySpend',
                    bucketKey: 'org',
                    windowStart: dayWin.start,
                    windowEnd: dayWin.end,
                    eventDelta: 1,
                    spendDelta: spend,
                }
            );
        }

        const pendingWrites = completedSet ? writes.filter((w) => !completedSet.has(w.tag)) : writes;
        if (pendingWrites.length === 0) {
            return;
        }

        const sqlCapable = input.Provider as unknown as AtomicSqlCapableProvider;
        const canTransact =
            typeof sqlCapable.BeginTransaction === 'function' &&
            typeof sqlCapable.CommitTransaction === 'function' &&
            typeof sqlCapable.RollbackTransaction === 'function';

        if (canTransact) {
            await sqlCapable.BeginTransaction!();
            try {
                for (const w of pendingWrites) {
                    const res = await this.atomicIncrementOrReserve({
                        provider: input.Provider,
                        contextUser: input.ContextUser,
                        agentId: input.AgentID,
                        ownerUserId: input.OwnerUserID,
                        channelKey: normalizedChannel,
                        bucketType: w.bucketType,
                        bucketKey: w.bucketKey,
                        windowStart: w.windowStart,
                        windowEnd: w.windowEnd,
                        eventDelta: w.eventDelta,
                        spendDelta: w.spendDelta,
                    });
                    if (!res.Ok) {
                        throw new Error(res.Error ?? `Failed to increment ledger bucket ${w.bucketType}`);
                    }
                }
                await sqlCapable.CommitTransaction!();
                if (completedSet) {
                    for (const w of pendingWrites) {
                        completedSet.add(w.tag);
                    }
                }
            } catch (err) {
                try {
                    await sqlCapable.RollbackTransaction!();
                } catch {
                    // Preserve original error
                }
                throw err;
            }
            return;
        }

        // Non-transactional provider path: record per-bucket completion for idempotent retry safety.
        for (const w of pendingWrites) {
            const res = await this.atomicIncrementOrReserve({
                provider: input.Provider,
                contextUser: input.ContextUser,
                agentId: input.AgentID,
                ownerUserId: input.OwnerUserID,
                channelKey: normalizedChannel,
                bucketType: w.bucketType,
                bucketKey: w.bucketKey,
                windowStart: w.windowStart,
                windowEnd: w.windowEnd,
                eventDelta: w.eventDelta,
                spendDelta: w.spendDelta,
            });
            if (!res.Ok) {
                throw new Error(res.Error ?? `Failed to increment ledger bucket ${w.bucketType}`);
            }
            if (completedSet) {
                completedSet.add(w.tag);
            }
        }
    }

    /**
     * Atomically claims the 1/day/sender/agent polite-decline slot using an **insert-only** claim
     * backed by `UQ_AIAgentChannelRateLedger_Scope`. Never increments an existing row, so
     * concurrent workers can NEVER both return `true`. Fails closed on DB error.
     */
    public async TryClaimDailyPoliteDecline(input: {
        readonly Provider: IMetadataProvider;
        readonly ContextUser: UserInfo;
        readonly AgentID: string;
        readonly OwnerUserID: string;
        readonly ChannelKey: string;
        readonly SenderKey: string;
        readonly Now?: Date;
    }): Promise<boolean> {
        const now = input.Now ?? new Date();
        const dayWin = utcDayWindow(now);
        const normalizedChannel = normalizeLedgerKey(input.ChannelKey);
        const normalizedSender = normalizeLedgerKey(input.SenderKey);
        const lockKey = `decline:${NormalizeUUID(input.AgentID)}:${NormalizeUUID(input.OwnerUserID)}:${normalizedChannel}:${normalizedSender}:${dayWin.keySuffix}`;

        return AgentChannelSafetyGuard.withScopeLock(lockKey, async () => {
            try {
                // Fast-path check: if already claimed today, do not insert.
                const existing = await this.loadBucketAggregate({
                    provider: input.Provider,
                    contextUser: input.ContextUser,
                    agentId: input.AgentID,
                    ownerUserId: input.OwnerUserID,
                    channelKey: normalizedChannel,
                    bucketType: 'PoliteDeclineDaily',
                    bucketKey: normalizedSender,
                    windowStart: dayWin.start,
                    scopeMode: 'exact',
                });
                if (!existing.Ok || existing.TotalEventCount >= 1) {
                    return false;
                }

                // Insert-only atomic claim: unique index UQ_AIAgentChannelRateLedger_Scope guarantees at most 1 winner across all pods.
                const record = (await input.Provider.GetEntityObject(
                    AgentChannelSafetyGuard.ENTITY_NAME,
                    input.ContextUser
                )) as unknown as ChannelRateLedgerRecord;
                record.NewRecord();
                record.AgentID = input.AgentID;
                record.OwnerUserID = input.OwnerUserID;
                record.ChannelKey = normalizedChannel;
                record.BucketType = 'PoliteDeclineDaily';
                record.BucketKey = normalizedSender;
                record.WindowStart = dayWin.start;
                record.WindowEnd = dayWin.end;
                record.EventCount = 1;
                record.SpendUSD = 0;
                const saved = await record.Save();
                return saved === true;
            } catch {
                // Unique constraint race or DB error -> fail closed (do not send duplicate polite decline).
                return false;
            }
        });
    }

    private async loadBucketAggregate(params: {
        provider: IMetadataProvider;
        contextUser: UserInfo;
        agentId: string;
        ownerUserId: string;
        channelKey: string;
        bucketType: ChannelRateBucketType;
        bucketKey: string;
        windowStart: Date;
        scopeMode: 'exact' | 'agentWide' | 'orgWide';
    }): Promise<{
        Ok: boolean;
        TotalEventCount: number;
        TotalSpendUSD: number;
        AnyAlertSent: boolean;
        PrimaryRow: ChannelRateLedgerRecord | null;
        Error?: string;
    }> {
        try {
            const rv = new RunView(params.provider as unknown as IRunViewProvider);
            const clauses: string[] = [
                `BucketType='${EscapeSQLString(params.bucketType)}'`,
                `BucketKey='${EscapeSQLString(params.bucketKey)}'`,
                `WindowStart='${EscapeSQLString(params.windowStart.toISOString())}'`,
            ];
            if (params.scopeMode === 'exact') {
                clauses.unshift(
                    `AgentID='${EscapeSQLString(params.agentId)}'`,
                    `OwnerUserID='${EscapeSQLString(params.ownerUserId)}'`,
                    `ChannelKey='${EscapeSQLString(params.channelKey)}'`
                );
            } else if (params.scopeMode === 'agentWide') {
                clauses.unshift(`AgentID='${EscapeSQLString(params.agentId)}'`);
            }
            const res = await rv.RunView<ChannelRateLedgerRecord>(
                {
                    EntityName: AgentChannelSafetyGuard.ENTITY_NAME,
                    ExtraFilter: clauses.join(' AND '),
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                params.contextUser
            );
            if (!res.Success) {
                return {
                    Ok: false,
                    TotalEventCount: 0,
                    TotalSpendUSD: 0,
                    AnyAlertSent: false,
                    PrimaryRow: null,
                    Error: res.ErrorMessage || 'RunView returned Success=false',
                };
            }
            const rows = res.Results ?? [];
            let totalEvents = 0;
            let totalSpend = 0;
            let anyAlert = false;
            let primary: ChannelRateLedgerRecord | null = null;
            const normAgent = NormalizeUUID(params.agentId);
            const normOwner = NormalizeUUID(params.ownerUserId);

            for (const row of rows) {
                totalEvents += Number(row.EventCount ?? 0);
                totalSpend += Number(row.SpendUSD ?? 0);
                if (row.AlertSentAt) {
                    anyAlert = true;
                }
                if (
                    !primary &&
                    NormalizeUUID(row.AgentID) === normAgent &&
                    NormalizeUUID(row.OwnerUserID) === normOwner &&
                    normalizeLedgerKey(row.ChannelKey) === params.channelKey
                ) {
                    primary = row;
                }
            }
            if (!primary && rows.length > 0) {
                primary = rows[0];
            }
            return {
                Ok: true,
                TotalEventCount: totalEvents,
                TotalSpendUSD: totalSpend,
                AnyAlertSent: anyAlert,
                PrimaryRow: primary,
            };
        } catch (err) {
            return {
                Ok: false,
                TotalEventCount: 0,
                TotalSpendUSD: 0,
                AnyAlertSent: false,
                PrimaryRow: null,
                Error: err instanceof Error ? err.message : String(err),
            };
        }
    }

    private async markAlertSentDurable(params: {
        provider: IMetadataProvider;
        contextUser: UserInfo;
        existingRow: ChannelRateLedgerRecord | null;
        agentId: string;
        ownerUserId: string;
        channelKey: string;
        bucketType: ChannelRateBucketType;
        bucketKey: string;
        windowStart: Date;
        windowEnd: Date;
        now: Date;
    }): Promise<boolean> {
        const alertLockKey = `alert:${NormalizeUUID(params.agentId)}:${params.bucketType}:${params.bucketKey}:${params.windowStart.toISOString()}`;
        return AgentChannelSafetyGuard.withScopeLock(alertLockKey, async () => {
        try {
            // Re-read fresh state inside the lock so concurrent pre-lock snapshots never emit duplicate alerts.
            const fresh = await this.loadBucketAggregate({
                provider: params.provider,
                contextUser: params.contextUser,
                agentId: params.agentId,
                ownerUserId: params.ownerUserId,
                channelKey: params.channelKey,
                bucketType: params.bucketType,
                bucketKey: params.bucketKey,
                windowStart: params.windowStart,
                scopeMode: 'exact',
            });
            if (fresh.Ok && fresh.AnyAlertSent) {
                return false;
            }
            const targetRow = (fresh.Ok ? fresh.PrimaryRow : null) ?? params.existingRow;
            if (targetRow) {
                if (targetRow.AlertSentAt) {
                    return false;
                }
                targetRow.AlertSentAt = params.now;
                return (await targetRow.Save()) === true;
            }
            // Zero-limit or pre-first-write breach: insert an alert-marker row so subsequent checks don't double-alert.
            const record = (await params.provider.GetEntityObject(
                AgentChannelSafetyGuard.ENTITY_NAME,
                params.contextUser
            )) as unknown as ChannelRateLedgerRecord;
            record.NewRecord();
            record.AgentID = params.agentId;
            record.OwnerUserID = params.ownerUserId;
            record.ChannelKey = params.channelKey;
            record.BucketType = params.bucketType;
            record.BucketKey = params.bucketKey;
            record.WindowStart = params.windowStart;
            record.WindowEnd = params.windowEnd;
            record.EventCount = 0;
            record.SpendUSD = 0;
            record.AlertSentAt = params.now;
            return (await record.Save()) === true;
        } catch {
            return false;
        }
        });
    }

    private async atomicIncrementOrReserve(params: {
        provider: IMetadataProvider;
        contextUser: UserInfo;
        agentId: string;
        ownerUserId: string;
        channelKey: string;
        bucketType: ChannelRateBucketType;
        bucketKey: string;
        windowStart: Date;
        windowEnd: Date;
        eventDelta: number;
        spendDelta: number;
        maxEventCap?: number;
    }): Promise<{ Ok: boolean; CapExceeded?: boolean; Error?: string }> {
        // 1. Prefer true database-atomic SQL UPSERT/UPDATE when backed by a SQL database provider.
        const sqlCapable = params.provider as unknown as AtomicSqlCapableProvider;
        if (typeof sqlCapable.ExecuteSQL === 'function') {
            return ExecuteAtomicChannelLedgerSqlIncrement(sqlCapable, params);
        }

        // 2. Fallback for entity-only providers (e.g. GraphQL client or unit-test mocks):
        //    serialize per scope within process + bounded collision retry.
        const lockKey = `inc:${NormalizeUUID(params.agentId)}:${NormalizeUUID(params.ownerUserId)}:${params.channelKey}:${params.bucketType}:${params.bucketKey}:${params.windowStart.toISOString()}`;
        return AgentChannelSafetyGuard.withScopeLock(lockKey, async () => {
            let lastError = 'Unknown save failure';
            for (let attempt = 0; attempt < MAX_OPTIMISTIC_RETRIES; attempt++) {
                const loaded = await this.loadBucketAggregate({
                    provider: params.provider,
                    contextUser: params.contextUser,
                    agentId: params.agentId,
                    ownerUserId: params.ownerUserId,
                    channelKey: params.channelKey,
                    bucketType: params.bucketType,
                    bucketKey: params.bucketKey,
                    windowStart: params.windowStart,
                    scopeMode: 'exact',
                });
                if (!loaded.Ok) {
                    return { Ok: false, Error: loaded.Error };
                }

                if (params.maxEventCap !== undefined && loaded.TotalEventCount + params.eventDelta > params.maxEventCap) {
                    return { Ok: false, CapExceeded: true };
                }

                try {
                    if (loaded.PrimaryRow) {
                        loaded.PrimaryRow.EventCount = Number(loaded.PrimaryRow.EventCount ?? 0) + params.eventDelta;
                        loaded.PrimaryRow.SpendUSD = Number(loaded.PrimaryRow.SpendUSD ?? 0) + params.spendDelta;
                        const saved = await loaded.PrimaryRow.Save();
                        if (saved) {
                            return { Ok: true };
                        }
                        lastError = loaded.PrimaryRow.LatestResult?.CompleteMessage ?? 'Save returned false';
                    } else {
                        const record = (await params.provider.GetEntityObject(
                            AgentChannelSafetyGuard.ENTITY_NAME,
                            params.contextUser
                        )) as unknown as ChannelRateLedgerRecord;
                        record.NewRecord();
                        record.AgentID = params.agentId;
                        record.OwnerUserID = params.ownerUserId;
                        record.ChannelKey = params.channelKey;
                        record.BucketType = params.bucketType;
                        record.BucketKey = params.bucketKey;
                        record.WindowStart = params.windowStart;
                        record.WindowEnd = params.windowEnd;
                        record.EventCount = params.eventDelta;
                        record.SpendUSD = params.spendDelta;
                        const saved = await record.Save();
                        if (saved) {
                            return { Ok: true };
                        }
                        lastError = record.LatestResult?.CompleteMessage ?? 'Insert Save returned false';
                    }
                    if (!IsUniqueConstraintMessage(lastError)) {
                        return { Ok: false, Error: lastError };
                    }
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    lastError = msg;
                    if (!IsUniqueConstraintMessage(msg)) {
                        return { Ok: false, Error: msg };
                    }
                }
            }
            return { Ok: false, Error: `Exceeded retry limit (${MAX_OPTIMISTIC_RETRIES}): ${lastError}` };
        });
    }
}
