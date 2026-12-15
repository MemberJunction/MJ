/**
 * @fileoverview Shared D62 owner-first conflict request and steward dispute escalation helpers.
 *
 * Enforces D62's routing contract across all detection points (Constraint approval/change time
 * and runtime `CanonContextResolver`):
 *   - First raises ONE deduplicated non-waking `MJ: AI Agent Requests` row of type
 *     `Canon Instance Constraint Conflict` addressed to `RequestForUserID = conflict.OwnerUserID`,
 *     owned by disabled `Canon Reviewer`, with `OriginatingAgentRunID = null` (never wakes an agent).
 *   - Raises ZERO requests to stewards until the instance owner explicitly responds with
 *     `decision: 'dispute'`, which raises ONE deduplicated non-waking `Canon Constraint Dispute Review`
 *     request (`RequestForUserID = null`) for stewards/approvers.
 *
 * @module @memberjunction/core-entities
 */

import {
    type IMetadataProvider,
    LogError,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type { MJAIAgentRequestEntity } from '../generated/entity_subclasses';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY,
    CANON_INSTANCE_CONFLICT_SCHEMA_KEY,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    IsServerCreatedCanonGovernanceSchema,
    StampServerCreatedCanonGovernanceSchema,
} from './CanonProposalLedger';
import type { AgentConstraintConflict, ApprovedConstraintKind } from './AgentConstraintConflictDetector';

/** Structured metadata embedded in `ResponseSchema` for an owner-first D62 conflict request. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface InstanceConstraintConflictSchemaPayload {
    readonly instanceAgentId: string;
    readonly instanceAgentName: string;
    readonly ownerUserId: string;
    readonly constraintKind: ApprovedConstraintKind;
    readonly constraintId: string;
    readonly constraintTitle: string | null;
    readonly graphId: string | null;
    readonly sourcePhase: 'ConstraintChange' | 'Runtime';
}

/** Structured metadata embedded in `ResponseSchema` for a D62 steward dispute escalation request. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ConstraintDisputeSchemaPayload {
    readonly conflictRequestId: string;
    readonly instanceAgentId: string;
    readonly instanceAgentName: string;
    readonly ownerUserId: string;
    readonly constraintKind: ApprovedConstraintKind;
    readonly constraintId: string;
    readonly constraintTitle: string | null;
    readonly graphId: string | null;
    readonly disputeReason: string;
}

/** Allowed owner response decisions on a `Canon Instance Constraint Conflict` request. */
export type OwnerConflictDecision = 'acknowledge' | 'update_instance' | 'dispute';

/** Result of raising (or deduplicating) a D62 owner-first conflict request. */
export interface RaiseConflictRequestResult {
    readonly RequestID: string;
    readonly Created: boolean;
}

const DEFAULT_CONFLICT_REQUEST_PRIORITY = 65; // Surfaces above routine 50 requests without paging emergency ops
const DEFAULT_DISPUTE_REQUEST_PRIORITY = 70; // Steward dispute escalations sit slightly above initial owner notices

/** Parses {@link InstanceConstraintConflictSchemaPayload} from a request's `ResponseSchema` JSON. */
export function ParseInstanceConstraintConflictSchema(
    responseSchema: string | null | undefined,
): InstanceConstraintConflictSchemaPayload | null {
    if (!responseSchema || responseSchema.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(responseSchema);
    const inner = parsed?.[CANON_INSTANCE_CONFLICT_SCHEMA_KEY];
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
        return null;
    }
    const obj = inner as Record<string, unknown>;
    if (
        typeof obj['instanceAgentId'] !== 'string' ||
        typeof obj['ownerUserId'] !== 'string' ||
        typeof obj['constraintId'] !== 'string' ||
        (obj['constraintKind'] !== 'AgentNote' && obj['constraintKind'] !== 'GraphConcept')
    ) {
        return null;
    }
    return {
        instanceAgentId: obj['instanceAgentId'],
        instanceAgentName: typeof obj['instanceAgentName'] === 'string' ? obj['instanceAgentName'] : '',
        ownerUserId: obj['ownerUserId'],
        constraintKind: obj['constraintKind'],
        constraintId: obj['constraintId'],
        constraintTitle: typeof obj['constraintTitle'] === 'string' ? obj['constraintTitle'] : null,
        graphId: typeof obj['graphId'] === 'string' ? obj['graphId'] : null,
        sourcePhase: obj['sourcePhase'] === 'ConstraintChange' ? 'ConstraintChange' : 'Runtime',
    };
}

/** Parses {@link ConstraintDisputeSchemaPayload} from a request's `ResponseSchema` JSON. */
export function ParseConstraintDisputeSchema(
    responseSchema: string | null | undefined,
): ConstraintDisputeSchemaPayload | null {
    if (!responseSchema || responseSchema.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(responseSchema);
    const inner = parsed?.[CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY];
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
        return null;
    }
    const obj = inner as Record<string, unknown>;
    if (
        typeof obj['conflictRequestId'] !== 'string' ||
        typeof obj['instanceAgentId'] !== 'string' ||
        typeof obj['ownerUserId'] !== 'string' ||
        typeof obj['constraintId'] !== 'string' ||
        (obj['constraintKind'] !== 'AgentNote' && obj['constraintKind'] !== 'GraphConcept')
    ) {
        return null;
    }
    return {
        conflictRequestId: obj['conflictRequestId'],
        instanceAgentId: obj['instanceAgentId'],
        instanceAgentName: typeof obj['instanceAgentName'] === 'string' ? obj['instanceAgentName'] : '',
        ownerUserId: obj['ownerUserId'],
        constraintKind: obj['constraintKind'],
        constraintId: obj['constraintId'],
        constraintTitle: typeof obj['constraintTitle'] === 'string' ? obj['constraintTitle'] : null,
        graphId: typeof obj['graphId'] === 'string' ? obj['graphId'] : null,
        disputeReason: typeof obj['disputeReason'] === 'string' ? obj['disputeReason'] : '',
    };
}

/**
 * Raises ONE deduplicated non-waking `Canon Instance Constraint Conflict` request addressed to
 * `conflict.OwnerUserID` (D62: goes to the instance's owner first, never to a steward).
 *
 * Returns `null` when `conflict.OwnerUserID` is absent or the `MJ: AI Agent Requests` entity is
 * unavailable on `provider`.
 */
export async function RaiseDeduplicatedInstanceConstraintConflictRequest(
    conflict: AgentConstraintConflict,
    sourcePhase: 'ConstraintChange' | 'Runtime',
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RaiseConflictRequestResult | null> {
    const ownerUserId = conflict.OwnerUserID?.trim();
    if (!ownerUserId || !provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        return null;
    }

    const writeUser = (await resolveSystemUserOrFallback(provider, contextUser)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseSchema'>>(
        {
            EntityName: AGENT_REQUESTS_ENTITY,
            Fields: ['ID', 'ResponseSchema'],
            ExtraFilter:
                `[RequestTypeID] = '${EscapeSQLString(CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID)}' ` +
                `AND [RequestForUserID] = '${EscapeSQLString(ownerUserId)}' ` +
                `AND [Status] = 'Requested'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        writeUser,
    );
    if (!existingRes.Success) {
        throw new Error(`Failed checking existing D62 instance constraint conflict requests: ${existingRes.ErrorMessage}`);
    }
    for (const row of existingRes.Results ?? []) {
        // Finding 541: ignore any un-stamped/forged row that lacks `serverCreated: true`.
        if (!IsServerCreatedCanonGovernanceSchema(row.ResponseSchema)) {
            continue;
        }
        const meta = ParseInstanceConstraintConflictSchema(row.ResponseSchema);
        if (
            meta &&
            UUIDsEqual(meta.instanceAgentId, conflict.InstanceAgentID) &&
            UUIDsEqual(meta.constraintId, conflict.ConstraintID)
        ) {
            return { RequestID: row.ID, Created: false };
        }
    }

    const schemaPayload: InstanceConstraintConflictSchemaPayload = {
        instanceAgentId: conflict.InstanceAgentID,
        instanceAgentName: conflict.InstanceAgentName,
        ownerUserId,
        constraintKind: conflict.ConstraintKind,
        constraintId: conflict.ConstraintID,
        constraintTitle: conflict.IsConstraintHidden ? null : conflict.ConstraintTitle,
        graphId: conflict.GraphID,
        sourcePhase,
    };

    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, writeUser);
    req.NewRecord();
    req.AgentID = CANON_REVIEWER_AGENT_ID;
    req.RequestTypeID = CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID;
    req.RequestedAt = new Date();
    req.RequestForUserID = ownerUserId;
    req.Status = 'Requested';
    req.Priority = DEFAULT_CONFLICT_REQUEST_PRIORITY;
    req.OriginatingAgentRunID = null;
    req.OriginatingAgentRunStepID = null;
    req.OriginatingTaskID = null;
    if (conflict.IsConstraintHidden) {
        req.Request =
            `Your personal agent instance "${conflict.InstanceAgentName}" has instructions that conflict ` +
            `with an approved organizational Constraint. ` +
            `At run time the Approved Constraint takes precedence. Respond with decision "acknowledge", "update_instance", or "dispute" (to escalate to a Canon steward).`;
    } else {
        const titlePart = conflict.ConstraintTitle ? `"${conflict.ConstraintTitle}"` : `(${conflict.ConstraintKind})`;
        req.Request =
            `Your personal agent instance "${conflict.InstanceAgentName}" has instructions ("${conflict.ConflictingClause}") ` +
            `that conflict with approved Constraint ${titlePart}: "${conflict.ConstraintText}". ` +
            `At run time the Approved Constraint takes precedence. Respond with decision "acknowledge", "update_instance", or "dispute" (to escalate to a Canon steward).`;
    }
    req.ResponseSchema = StampServerCreatedCanonGovernanceSchema(
        JSON.stringify({
            type: 'object',
            properties: {
                decision: { type: 'string', enum: ['acknowledge', 'update_instance', 'dispute'] },
                reason: { type: 'string' },
            },
            required: ['decision'],
            [CANON_INSTANCE_CONFLICT_SCHEMA_KEY]: schemaPayload,
        }),
        writeUser.ID,
    );

    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: writeUser.ID,
        },
        () => req.Save(),
    );
    if (!saved) {
        const msg = `Failed creating D62 owner conflict request for instance '${conflict.InstanceAgentID}': ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    return { RequestID: req.ID, Created: true };
}

/**
 * Raises ONE deduplicated non-waking `Canon Constraint Dispute Review` request addressed to
 * stewards (`RequestForUserID = null`) ONLY when an instance owner explicitly disputes an approved
 * Constraint (D62).
 */
export async function RaiseDeduplicatedConstraintDisputeRequest(
    payload: ConstraintDisputeSchemaPayload,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RaiseConflictRequestResult | null> {
    if (!provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        return null;
    }

    const writeUser = (await resolveSystemUserOrFallback(provider, contextUser)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseSchema'>>(
        {
            EntityName: AGENT_REQUESTS_ENTITY,
            Fields: ['ID', 'ResponseSchema'],
            ExtraFilter:
                `[RequestTypeID] = '${EscapeSQLString(CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID)}' ` +
                `AND [Status] = 'Requested'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        writeUser,
    );
    if (!existingRes.Success) {
        throw new Error(`Failed checking existing D62 steward dispute requests: ${existingRes.ErrorMessage}`);
    }
    for (const row of existingRes.Results ?? []) {
        // Finding 541: ignore any un-stamped/forged row that lacks `serverCreated: true`.
        if (!IsServerCreatedCanonGovernanceSchema(row.ResponseSchema)) {
            continue;
        }
        const meta = ParseConstraintDisputeSchema(row.ResponseSchema);
        if (
            meta &&
            UUIDsEqual(meta.conflictRequestId, payload.conflictRequestId)
        ) {
            return { RequestID: row.ID, Created: false };
        }
    }

    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, writeUser);
    req.NewRecord();
    req.AgentID = CANON_REVIEWER_AGENT_ID;
    req.RequestTypeID = CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID;
    req.RequestedAt = new Date();
    req.RequestForUserID = null; // Unassigned steward queue — any eligible approver/steward may resolve
    req.Status = 'Requested';
    req.Priority = DEFAULT_DISPUTE_REQUEST_PRIORITY;
    req.OriginatingAgentRunID = null;
    req.OriginatingAgentRunStepID = null;
    req.OriginatingTaskID = null;
    const titlePart = payload.constraintTitle ? `"${payload.constraintTitle}"` : `(${payload.constraintKind} ${payload.constraintId})`;
    req.Request =
        `Steward review requested: owner of personal agent instance "${payload.instanceAgentName}" ` +
        `disputed approved Constraint ${titlePart}. Owner dispute reason: ${payload.disputeReason || '(none provided)'}.`;
    req.ResponseSchema = StampServerCreatedCanonGovernanceSchema(
        JSON.stringify({
            type: 'object',
            properties: {
                decision: { type: 'string', enum: ['uphold_constraint', 'revise_constraint'] },
                notes: { type: 'string' },
            },
            required: ['decision'],
            [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: payload,
        }),
        contextUser.ID,
    );

    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: contextUser.ID,
        },
        () => req.Save(),
    );
    if (!saved) {
        const msg = `Failed creating D62 steward dispute request for conflict '${payload.conflictRequestId}': ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    return { RequestID: req.ID, Created: true };
}

async function resolveSystemUserOrFallback(
    provider: IMetadataProvider,
    fallback: UserInfo,
): Promise<UserInfo | null> {
    try {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        return sys ?? fallback;
    } catch (err: unknown) {
        LogError(`AgentConstraintConflictRequests: failed resolving system user: ${err instanceof Error ? err.message : String(err)}`);
        return fallback;
    }
}
