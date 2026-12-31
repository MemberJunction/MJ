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
import { type ActionResult, IsReadOnlyAction, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { IsValidUUID, UUIDSet } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';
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
    contextLabel: 'run initialization' | 'checkpoint resume';
}): AgentCapabilityEnvelope | null {
    const { ctx, params, targetRun, parentRunRaw, priorRunRaw, storedRunRaw, contextLabel } = options;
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
