/**
 * @fileoverview Runtime channel-policy, live pause-check, and durable `AgentChannelSafetyGuard`
 * enforcement helpers invoked by {@link UserRoutineDispatcherDriver} during `AgentWake` execution.
 *
 * Guarantees that stored channel policy rules, `DraftForApproval`, spend caps, thread turn
 * loop limits, and hourly reply caps are enforced at REAL execution time (halting at $0 AI cost
 * before any LLM invocation once a cap or pause switch is tripped).
 *
 * @module @memberjunction/scheduling-engine
 */
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    type AgentCapabilityEnvelope,
    AgentUserPolicyEngine,
    CAPABILITY_ENVELOPE_VERSION,
    ComputeCapabilityEnvelopeSignatureHash,
    IsDirectExternalSendActionName,
    ParseWakeCapabilityEnvelope,
} from '@memberjunction/ai-core-plus';
import {
    AgentChannelSafetyGuard,
    type AgentChannelSafetyLimits,
    type ChannelRateBucketType,
    type InboundChannelSafetyLimitsSnapshot,
} from '@memberjunction/ai-agents';
import { SafeJSONParse } from '@memberjunction/global';

export interface ActiveChannelSafetyContext {
    readonly Guard: AgentChannelSafetyGuard;
    readonly AgentID: string;
    readonly OwnerUserID: string;
    readonly ChannelKey: string;
    readonly ThreadKey: string;
    readonly SenderKey: string;
    readonly TurnID: string;
    readonly Limits: AgentChannelSafetyLimits;
}

export interface ChannelSafetyReservationOutcome {
    readonly Allowed: boolean;
    readonly Context?: ActiveChannelSafetyContext;
    readonly BlockedByBucket?: ChannelRateBucketType;
    readonly Reason?: string;
}

/**
 * Resolves the live `MJ: AI Agent User Policies` status for `(agentId, userId)` so pausing an
 * agent policy AFTER a wake was queued halts execution immediately.
 */
export async function ResolveLiveAgentPolicyStatus(
    agentId: string,
    userId: string,
    explicitStatus: string | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider | null | undefined
): Promise<string | undefined> {
    if (explicitStatus && explicitStatus.trim().toLowerCase() !== 'active') {
        return explicitStatus;
    }
    if (!provider) {
        return explicitStatus;
    }
    const cached = AgentUserPolicyEngine.Instance.GetCachedPolicy(agentId, userId, provider);
    if (cached?.Status) {
        return cached.Status;
    }
    if (provider.ProviderType !== 'Database') {
        return explicitStatus;
    }
    try {
        const lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
            agentId,
            userId,
            contextUser,
            { provider }
        );
        if (lookup.status === 'found' && lookup.policy?.Status) {
            return lookup.policy.Status;
        }
    } catch {
        // Non-fatal fallback to explicit wake status when policy engine lookup is unavailable in mocks.
    }
    return explicitStatus;
}

/**
 * Resolves the runtime `AgentCapabilityEnvelope` for a wake turn (fail-closed on corrupt payload),
 * preserving `AllowDraftForApproval: true` when `untrustedSendersPolicy === 'DraftForApproval'`.
 */
export function ResolveExecutionCapabilityEnvelope(
    resumeObj: Record<string, unknown>,
    isUntrustedWake: boolean
): AgentCapabilityEnvelope | undefined {
    const rawEnvelopeVal = resumeObj.capabilityEnvelope;
    if (rawEnvelopeVal !== undefined && rawEnvelopeVal !== null) {
        const parsedEnv = ParseWakeCapabilityEnvelope(rawEnvelopeVal);
        if (!parsedEnv.Ok || !parsedEnv.Envelope) {
            throw new Error(
                `Refusing wake run fail-closed: invalid capabilityEnvelope in wake state: ${parsedEnv.Error ?? 'empty'}`
            );
        }
        return parsedEnv.Envelope;
    }
    if (!isUntrustedWake) {
        return undefined;
    }
    const allowDraftForApproval = resumeObj.untrustedSendersPolicy === 'DraftForApproval';
    const baseUntrusted = {
        AllowedActionIDs: [] as string[],
        AllowedSubAgentIDs: [] as string[],
        AllowedSkillIDs: [] as string[],
        RequiresApproval: true,
        AllowExternalSend: false,
        ...(allowDraftForApproval ? { AllowDraftForApproval: true } : {}),
        IsRunTainted: true,
        IsolationMode: 'CleanContext' as const,
        MatchedRuleIDs: [] as string[],
    };
    return {
        Version: CAPABILITY_ENVELOPE_VERSION,
        ...baseUntrusted,
        MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(baseUntrusted),
        EnforcedReason: allowDraftForApproval
            ? 'Untrusted external wake enforced in CleanContext isolation with DraftForApproval enabled.'
            : 'Untrusted external wake enforced in CleanContext isolation.',
    };
}

/** Extracts numeric channel safety limits from wake `resumeState` if configured. */
export function ExtractChannelSafetyLimits(
    resumeObj: Record<string, unknown>
): AgentChannelSafetyLimits | null {
    let raw: InboundChannelSafetyLimitsSnapshot | null = null;
    if (typeof resumeObj.channelSafetyLimitsJSON === 'string' && resumeObj.channelSafetyLimitsJSON.trim().length > 0) {
        raw = SafeJSONParse<InboundChannelSafetyLimitsSnapshot>(resumeObj.channelSafetyLimitsJSON) ?? null;
    } else if (resumeObj.channelSafetyLimits && typeof resumeObj.channelSafetyLimits === 'object') {
        raw = resumeObj.channelSafetyLimits as InboundChannelSafetyLimitsSnapshot;
    }
    if (!raw) {
        return null;
    }
    const limits: AgentChannelSafetyLimits = {
        ...(typeof raw.MaxAgentTurnsPerThread === 'number' && Number.isFinite(raw.MaxAgentTurnsPerThread)
            ? { MaxAgentTurnsPerThread: raw.MaxAgentTurnsPerThread }
            : {}),
        ...(typeof raw.MaxRepliesPerThreadPerHour === 'number' && Number.isFinite(raw.MaxRepliesPerThreadPerHour)
            ? { MaxRepliesPerThreadPerHour: raw.MaxRepliesPerThreadPerHour }
            : {}),
        ...(typeof raw.PerSenderDailySpendCapUSD === 'number' && Number.isFinite(raw.PerSenderDailySpendCapUSD)
            ? { PerSenderDailySpendCapUSD: raw.PerSenderDailySpendCapUSD }
            : {}),
        ...(typeof raw.AgentDailySpendCapUSD === 'number' && Number.isFinite(raw.AgentDailySpendCapUSD)
            ? { AgentDailySpendCapUSD: raw.AgentDailySpendCapUSD }
            : {}),
        ...(typeof raw.OrgDailySpendCapUSD === 'number' && Number.isFinite(raw.OrgDailySpendCapUSD)
            ? { OrgDailySpendCapUSD: raw.OrgDailySpendCapUSD }
            : {}),
    };
    const hasAnyLimit = Object.keys(limits).length > 0;
    return hasAnyLimit ? limits : null;
}

/**
 * Reserves a turn slot against `MJ: AI Agent Channel Rate Ledgers` before executing an agent wake.
 * When no safety limits are attached to the wake, returns `{ Allowed: true }` with no ledger write.
 */
export async function ReserveChannelSafetySlotBeforeRun(params: {
    resumeObj: Record<string, unknown>;
    routineId: string;
    agentId: string;
    ownerUser: UserInfo;
    provider: IMetadataProvider | null | undefined;
    guard?: AgentChannelSafetyGuard;
    now?: Date;
}): Promise<ChannelSafetyReservationOutcome> {
    const limits = ExtractChannelSafetyLimits(params.resumeObj);
    if (!limits || !params.provider) {
        return { Allowed: true };
    }

    const channelKey =
        (typeof params.resumeObj.channelKey === 'string' && params.resumeObj.channelKey.trim()) ||
        (typeof params.resumeObj.channel === 'string' && params.resumeObj.channel.trim().toLowerCase()) ||
        'email';
    const threadKey =
        (typeof params.resumeObj.threadKey === 'string' && params.resumeObj.threadKey.trim()) ||
        (typeof params.resumeObj.messageID === 'string' && params.resumeObj.messageID.trim()) ||
        (typeof params.resumeObj.communicationLogID === 'string' && params.resumeObj.communicationLogID.trim()) ||
        (typeof params.resumeObj.homeConversationID === 'string' && params.resumeObj.homeConversationID.trim()) ||
        params.routineId;
    const senderKey =
        (typeof params.resumeObj.senderAddress === 'string' && params.resumeObj.senderAddress.trim().toLowerCase()) ||
        (typeof params.resumeObj.senderEmail === 'string' && params.resumeObj.senderEmail.trim().toLowerCase()) ||
        params.ownerUser.Email?.trim().toLowerCase() ||
        params.ownerUser.ID;

    const now = params.now ?? new Date();
    const turnId = `${params.routineId}:${now.getTime()}:${Math.random().toString(36).slice(2, 10)}`;
    const guard = params.guard ?? new AgentChannelSafetyGuard();

    const reservation = await guard.TryReserveTurnSlot({
        Provider: params.provider,
        ContextUser: params.ownerUser,
        AgentID: params.agentId,
        OwnerUserID: params.ownerUser.ID,
        ChannelKey: channelKey,
        ThreadKey: threadKey,
        SenderKey: senderKey,
        TurnID: turnId,
        Limits: limits,
        EstimatedTurnCostUSD: 0,
        Now: now,
    });

    if (!reservation.Allowed) {
        return {
            Allowed: false,
            BlockedByBucket: reservation.BlockedByBucket,
            Reason: reservation.Reason,
        };
    }

    return {
        Allowed: true,
        Context: {
            Guard: guard,
            AgentID: params.agentId,
            OwnerUserID: params.ownerUser.ID,
            ChannelKey: channelKey,
            ThreadKey: threadKey,
            SenderKey: senderKey,
            TurnID: turnId,
            Limits: limits,
        },
    };
}

/** Detects whether a completed agent run actually transmitted an external outbound reply (not a draft). */
export function DetectOutboundReplySentInAgentResult(result: {
    payload?: unknown;
    agentRun?: {
        Steps?: ReadonlyArray<{
            StepType?: string | null;
            StepName?: string | null;
            Success?: boolean | null;
            OutputData?: string | null;
        }>;
    } | null;
}): boolean {
    if (result.payload && typeof result.payload === 'object') {
        const rec = result.payload as Record<string, unknown>;
        if (rec.outboundReplySent === true) {
            return true;
        }
    }
    const steps = result.agentRun?.Steps;
    if (!Array.isArray(steps)) {
        return false;
    }
    for (const step of steps) {
        if (!step || step.Success !== true) continue;
        const name = (step.StepName ?? '').trim();
        if (!IsDirectExternalSendActionName(name)) continue;
        const out = typeof step.OutputData === 'string' ? step.OutputData : '';
        // Draft-only runs (DraftCreated / PendingApproval / ApprovalRequested) must not count as sent replies.
        if (/\b(DRAFT_CREATED|APPROVAL_REQUESTED|PENDING_APPROVAL)\b/i.test(out)) {
            continue;
        }
        return true;
    }
    return false;
}

/** Records durable post-run spend, turn count, and outbound reply usage into `MJ: AI Agent Channel Rate Ledgers`. */
export async function RecordChannelSafetyUsageAfterRun(params: {
    safetyContext: ActiveChannelSafetyContext | undefined;
    provider: IMetadataProvider | null | undefined;
    ownerUser: UserInfo;
    result: {
        payload?: unknown;
        agentRun?: {
            TotalCost?: number | null;
            Steps?: ReadonlyArray<{
                StepType?: string | null;
                StepName?: string | null;
                Success?: boolean | null;
                OutputData?: string | null;
            }>;
        } | null;
    };
    now?: Date;
}): Promise<void> {
    if (!params.safetyContext || !params.provider) {
        return;
    }
    const rawCost = params.result.agentRun?.TotalCost;
    const actualSpend = typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost > 0 ? rawCost : 0;
    const outboundReplySent = DetectOutboundReplySentInAgentResult(params.result);

    await params.safetyContext.Guard.RecordTurnUsage({
        Provider: params.provider,
        ContextUser: params.ownerUser,
        AgentID: params.safetyContext.AgentID,
        OwnerUserID: params.safetyContext.OwnerUserID,
        ChannelKey: params.safetyContext.ChannelKey,
        ThreadKey: params.safetyContext.ThreadKey,
        SenderKey: params.safetyContext.SenderKey,
        TurnID: params.safetyContext.TurnID,
        ActualSpendUSD: actualSpend,
        DidSendReply: outboundReplySent,
        TurnAlreadyReserved: true,
        Now: params.now ?? new Date(),
    });
}
