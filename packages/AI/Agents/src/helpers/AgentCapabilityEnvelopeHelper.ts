import { UUIDsEqual } from '@memberjunction/global';
import { EscapeSQLString, IsValidUUID } from '@memberjunction/global';
/**
 * @fileoverview Centralized runtime enforcement helper for server-persisted
 * `AgentCapabilityEnvelope` on `MJ: AI Agent Runs`.
 *
 * Guarantees:
 * - Monotonic intersection across parent runs, continued prior runs (`lastRunId`),
 *   checkpoint restores, and incoming caller envelopes.
 * - Envelope-wins merging of `BoundActionParams` (caller params can never override
 *   server-enforced envelope parameter bindings).
 * - Consistent propagation to `ctx.ActiveCapabilityEnvelope`, `params.CapabilityEnvelope`,
 *   `params.boundActionParams`, and `agentRun.CapabilityEnvelopeJSON`.
 * - Action and sub-agent refusal helpers that never attach the parent run as a child run.
 *
 * @module @memberjunction/ai-agents
 */
import {
    type AgentAction,
    type AgentCapabilityEnvelope,
    CAPABILITY_ENVELOPE_DENIED,
    type ExecuteAgentParams,
    type ExecuteAgentResult,
    IntersectCapabilityEnvelopes,
    IsActionAllowedByCapabilityEnvelope,
    IsDirectExternalSendActionName,
    IsDraftForApprovalActionName,
    IsSubAgentAllowedByCapabilityEnvelope,
    MergeEnvelopeBoundActionParams,
    ParseCapabilityEnvelopeJSON,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';

import { type ActionResult, IsReadOnlyAction, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { UUIDSet } from '@memberjunction/global';
import type { AgentRunContext } from './AgentRunContext';
import { POLICY_APPROVAL_REQUIRED_RESULT_CODE } from './base-agent-types';

export interface CapabilityEnvelopeCarrier {
    CapabilityEnvelopeJSON?: string | null;
    BoundActionParams?: string | null;
    SetServerBoundActionParams?: (json: string | null) => void;
}

/**
 * Resolves, monotonically intersects, and applies the effective `AgentCapabilityEnvelope`
 * from optional parent run, continued prior run, checkpointed run, and incoming params.
 * Fails closed on any corrupt persisted `CapabilityEnvelopeJSON`.
 */
export function ResolveAndApplyCapabilityEnvelope(options: {
    ctx: AgentRunContext;
    params: ExecuteAgentParams;
    targetRun: CapabilityEnvelopeCarrier;
    parentRunRaw?: string | null;
    priorRunRaw?: string | null;
    storedRunRaw?: string | null;
    conversationRaw?: string | null;
    contextLabel: 'run initialization' | 'checkpoint resume';
}): AgentCapabilityEnvelope | null {
    const { ctx, params, targetRun, parentRunRaw, priorRunRaw, storedRunRaw, conversationRaw, contextLabel } = options;
    let effective: AgentCapabilityEnvelope | null = params.CapabilityEnvelope ?? null;

    const parseAndIntersect = (raw: string | null | undefined, sourceLabel: string): void => {
        if (!raw) {
            return;
        }
        const parsed = ParseCapabilityEnvelopeJSON(raw);
        if (!parsed.Ok) {
            throw new Error(
                `Refusing ${contextLabel} fail-closed: invalid ${sourceLabel} CapabilityEnvelopeJSON: ${parsed.Error}`
            );
        }
        if (parsed.Envelope) {
            effective = effective
                ? IntersectCapabilityEnvelopes(parsed.Envelope, effective)
                : parsed.Envelope;
        }
    };

    parseAndIntersect(parentRunRaw, 'parent');
    parseAndIntersect(priorRunRaw, 'prior');
    parseAndIntersect(storedRunRaw, 'stored');
    parseAndIntersect(conversationRaw, 'conversation');

    if (effective) {
        ctx.ActiveCapabilityEnvelope = effective;
        const resolved = ctx.ActiveCapabilityEnvelope ?? effective;
        params.CapabilityEnvelope = resolved;
        if (resolved.BoundActionParams) {
            params.boundActionParams = MergeEnvelopeBoundActionParams(
                params.boundActionParams,
                resolved.BoundActionParams
            );
            if (params.boundActionParams) {
                const serializedBound = JSON.stringify(params.boundActionParams, (_k, v) =>
                    v === undefined ? null : v
                );
                if (typeof targetRun.SetServerBoundActionParams === 'function') {
                    targetRun.SetServerBoundActionParams(serializedBound);
                } else {
                    targetRun.BoundActionParams = serializedBound;
                }
            }
        }
        targetRun.CapabilityEnvelopeJSON = JSON.stringify(resolved);
        return resolved;
    }

    return ctx.ActiveCapabilityEnvelope ?? null;
}

/** Seeds run-level taint if the active CapabilityEnvelope marks the run as tainted. */
export function ApplyCapabilityEnvelopeTaint(
    ctx: AgentRunContext,
    params: ExecuteAgentParams
): AgentCapabilityEnvelope | null {
    const capEnv = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (capEnv?.IsRunTainted) {
        ctx.TaintedSources.push({
            stepNumber: 0,
            sourceName: 'capability-envelope',
            trustLevel: 'Untrusted',
        });
    }
    return capEnv;
}

/** Returns true if the active run is executing under `IsolationMode === 'CleanContext'`. */
export function IsCleanContextEnvelope(ctx: AgentRunContext, params: ExecuteAgentParams): boolean {
    const env = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    return env?.IsolationMode === 'CleanContext';
}

function actionHasExplicitApprovedRequestId(action?: AgentAction): boolean {
    const rawParams = action?.params;
    if (!rawParams || typeof rawParams !== 'object') {
        return false;
    }
    for (const [key, value] of Object.entries(rawParams)) {
        if (key.trim().toLowerCase() === 'approvedrequestid' && typeof value === 'string') {
            return IsValidUUID(value.trim());
        }
    }
    return false;
}

/** Enforces the active `CapabilityEnvelope` (allowlist, DraftForApproval, AllowExternalSend, RequiresApproval) before executing a single action. */
export function CheckActionCapabilityEnvelope(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    actionEntity: MJActionEntityExtended,
    contextUser?: UserInfo,
    action?: AgentAction
): ActionResult | null {
    const activeCapEnv = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (!activeCapEnv) {
        return null;
    }

    const refuse = (resultCode: string, message: string): ActionResult => ({
        Success: false,
        ResultCode: resultCode,
        Message: message,
        Params: [],
        RunParams: {
            Action: actionEntity,
            ContextUser: contextUser ?? params.contextUser,
            Params: [],
            Filters: [],
        },
    });

    if (!IsActionAllowedByCapabilityEnvelope(activeCapEnv, actionEntity.ID, actionEntity.Name)) {
        return refuse(
            CAPABILITY_ENVELOPE_DENIED,
            `Action '${actionEntity.Name}' is not permitted by this run's CapabilityEnvelope.`
        );
    }

    const normalizedName = (actionEntity.Name || action?.name || '').trim().toLowerCase();
    const isExplicitlyAllowedById = new UUIDSet(activeCapEnv.AllowedActionIDs).Has(actionEntity.ID);
    const hasApprovedRequestId = actionHasExplicitApprovedRequestId(action);
    const isDraftOnlyMode =
        activeCapEnv.AllowDraftForApproval === true &&
        IsDraftForApprovalActionName(normalizedName) &&
        (normalizedName === 'draft inbox reply' || !hasApprovedRequestId);

    // Draft-for-approval carve-out NEVER permits invoking Reply To Inbound Message with an ApprovedRequestID unless explicitly allowlisted
    if (!isExplicitlyAllowedById && !isDraftOnlyMode) {
        return refuse(
            CAPABILITY_ENVELOPE_DENIED,
            `Action '${actionEntity.Name}' is only permitted in unsent draft-for-approval mode under this run's CapabilityEnvelope.`
        );
    }

    // Enforce AllowExternalSend === false: direct external send actions are prohibited (draft-for-approval remains permitted)
    if (!activeCapEnv.AllowExternalSend && IsDirectExternalSendActionName(normalizedName) && !isDraftOnlyMode) {
        return refuse(
            CAPABILITY_ENVELOPE_DENIED,
            `Action '${actionEntity.Name}' is blocked because AllowExternalSend is false in this run's CapabilityEnvelope; create a draft for owner approval instead.`
        );
    }

    // Enforce RequiresApproval === true: read-only actions and safe unsent draft-for-approval creation remain permitted;
    // all other state-mutating / external actions require explicit owner approval.
    if (
        activeCapEnv.RequiresApproval &&
        !IsReadOnlyAction(actionEntity) &&
        !isDraftOnlyMode &&
        !hasApprovedRequestId
    ) {
        return refuse(
            POLICY_APPROVAL_REQUIRED_RESULT_CODE,
            `Action '${actionEntity.Name}' requires explicit owner approval under this run's CapabilityEnvelope.`
        );
    }

    return null;
}

/**
 * Enforces the active `CapabilityEnvelope` before spawning a sub-agent.
 * Never attaches the parent run as the refused child `agentRun`.
 */
export function CheckSubAgentCapabilityEnvelope<SR>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    subAgent: MJAIAgentEntityExtended,
    payload: unknown
): ExecuteAgentResult<SR> | null {
    const activeCapEnv = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (activeCapEnv && !IsSubAgentAllowedByCapabilityEnvelope(activeCapEnv, subAgent.ID)) {
        return {
            success: false,
            agentRun: undefined as unknown as ExecuteAgentResult<SR>['agentRun'],
            payload: payload as SR,
            errorMessage: `${CAPABILITY_ENVELOPE_DENIED}: Sub-agent '${subAgent.Name}' is not permitted by this run's CapabilityEnvelope.`,
        };
    }
    return null;
}

/**
 * Loads `MJ: Conversations.CapabilityEnvelopeJSON` when a run executes inside a conversation.
 *
 * Strictly distinguishes intentionally conversationless runs (`conversationId == null || ''`) from
 * conversation-linked runs: any invalid UUID, missing provider/user, query error, or missing
 * conversation row throws fail-closed so a conversation lock can never be silently skipped.
 */
export async function LoadConversationCapabilityEnvelopeRaw(
    provider: IMetadataProvider | null | undefined,
    contextUser: UserInfo | null | undefined,
    conversationId: string | null | undefined,
): Promise<string | null> {
    if (conversationId === null || conversationId === undefined || conversationId.trim().length === 0) {
        return null; // Intentionally conversationless run
    }
    const trimmed = conversationId.trim();
    if (!IsValidUUID(trimmed)) {
        throw new Error(`Refusing agent run fail-closed: invalid ConversationID '${trimmed}'.`);
    }
    if (!provider || !contextUser) {
        throw new Error(
            `Refusing agent run fail-closed: provider and contextUser are required to verify CapabilityEnvelopeJSON for conversation '${trimmed}'.`,
        );
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID?: string; CapabilityEnvelopeJSON?: string | null }>(
        {
            EntityName: 'MJ: Conversations',
            Fields: ['ID', 'CapabilityEnvelopeJSON'],
            ExtraFilter: `ID = '${EscapeSQLString(trimmed)}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `Refusing agent run fail-closed: failed to verify conversation CapabilityEnvelopeJSON for '${trimmed}': ${res.ErrorMessage || 'unknown error'}`,
        );
    }
    if (!res.Results || res.Results.length !== 1) {
        throw new Error(
            `Refusing agent run fail-closed: conversation '${trimmed}' could not be read to verify CapabilityEnvelopeJSON.`,
        );
    }
    const row = res.Results[0]!;
    if (!('CapabilityEnvelopeJSON' in row)) {
        throw new Error(
            `Refusing agent run fail-closed: CapabilityEnvelopeJSON projection missing for conversation '${trimmed}'.`,
        );
    }
    return row.CapabilityEnvelopeJSON ?? null;
}

/**
 * Returns `true` when `MJ: Conversations.CapabilityEnvelopeJSON` is non-empty OR on any lookup/
 * authorization/missing-row error (fail-closed) so realtime direct actions can never bypass a lock.
 */
export async function ConversationHasCapabilityEnvelope(
    conversationId: string | undefined,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | undefined,
): Promise<boolean> {
    if (!conversationId || conversationId.trim().length === 0) {
        return false; // Conversationless realtime session
    }
    try {
        const raw = await LoadConversationCapabilityEnvelopeRaw(provider, contextUser, conversationId);
        return typeof raw === 'string' && raw.trim().length > 0;
    } catch {
        return true; // Fail closed on invalid ID, missing provider/user, missing row, or DB error
    }
}

/**
 * Resolves the authoritative conversation ID for a realtime tool relay call and
 * checks whether the relay must be blocked due to either a conversation-ID conflict
 * or an active conversation capability envelope. Fails closed on read errors.
 */
export async function IsRealtimeRelayBlockedByCapabilityEnvelope(
    authoritativeSessionConversationId: string | undefined,
    suppliedConversationId: string | undefined,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
): Promise<{ Blocked: boolean; Reason?: string }> {
    if (
        authoritativeSessionConversationId &&
        suppliedConversationId &&
        !UUIDsEqual(authoritativeSessionConversationId, suppliedConversationId)
    ) {
        return { Blocked: true, Reason: 'mismatched conversation context' };
    }
    const effectiveConversationId = authoritativeSessionConversationId ?? suppliedConversationId;
    if (!effectiveConversationId) {
        return { Blocked: false };
    }
    const hasEnvelope = await ConversationHasCapabilityEnvelope(effectiveConversationId, contextUser, provider);
    return hasEnvelope
        ? { Blocked: true, Reason: "this conversation's capability envelope" }
        : { Blocked: false };
}
