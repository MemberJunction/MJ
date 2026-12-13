/**
 * @fileoverview Package-internal helpers for Canon governance request security in
 * {@link MJAIAgentRequestEntityServer} (Findings 476, 483, 494).
 *
 * INTENTIONALLY NOT EXPORTED from `packages/AI/Agents/src/index.ts` so external callers cannot
 * forge human-task provider marks (`MarkAgentRequestAnsweredByProvider`, Finding 494).
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type IEntityDataProvider,
    type IMetadataProvider,
} from '@memberjunction/core';
import {
    CanUserApproveGraph,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    GraphEngine,
    ParseConstraintDisputeSchema,
    type MJAIAgentRequestEntity,
    type OwnerConflictDecision,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION } from '../agent-request-human-task';

export { AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION };

/**
 * Returns the trusted `userId` from an active {@link GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION}
 * server scope frame for `'MJ: AI Agent Requests'`, or `null` outside that scope (Finding 541).
 */
export function GetActiveCanonGovernanceCreateUserId(): string | null {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION],
        'MJ: AI Agent Requests',
    );
    const uid = frame?.userId?.trim();
    return uid && uid.length > 0 ? uid : null;
}

/**
 * Returns the settling `userId` when closing a linked approval request inside direct
 * `SettleCanonProposal` (`GRAPH_PROPOSAL_SETTLEMENT_OPERATION` scoped to `requestId`), or `null`
 * otherwise (Findings 535 & 555).
 */
export function GetActiveDirectSettlementUserId(requestId: string | null | undefined): string | null {
    if (!requestId) return null;
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_SETTLEMENT_OPERATION],
        'MJ: AI Agent Requests',
    );
    const targetId = frame?.targetRecordId;
    const uid = frame?.userId?.trim();
    return targetId && uid && uid.length > 0 && UUIDsEqual(targetId, requestId) ? uid : null;
}

/** True only inside {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION} scoped to `requestId` (Findings 450 & 460). */
export function IsInCanonWithdrawScope(requestId: string | null | undefined): boolean {
    if (!requestId) return false;
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
        'MJ: AI Agent Requests',
    );
    return Boolean(frame?.targetRecordId && UUIDsEqual(frame.targetRecordId, requestId));
}

/** True only inside {@link GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION} scoped to `requestId` and `user` (Finding 590). */
export function IsInAutoPromotionCloseRequestScope(
    requestId: string | null | undefined,
    user: UserInfo | undefined,
): boolean {
    if (!requestId || !user) return false;
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION],
        'MJ: AI Agent Requests',
        user,
    );
    return Boolean(frame && frame.source === 'ServerEngine' && frame.targetRecordId != null && UUIDsEqual(frame.targetRecordId, requestId));
}

/** True only inside {@link AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION} bound to BOTH `user.ID` and `requestId` (Findings 515 & 530). */
export function IsInHumanTaskProviderClearScope(
    requestId: string | null | undefined,
    user: UserInfo | null | undefined,
): boolean {
    if (!requestId || !user?.ID) return false;
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION],
        'MJ: AI Agent Requests',
    );
    if (!frame?.userId || !frame.targetRecordId) return false;
    return UUIDsEqual(frame.userId, user.ID) && UUIDsEqual(frame.targetRecordId, requestId);
}

/**
 * Type guard narrowing an `IEntityDataProvider` to `IMetadataProvider` without structural casts
 * (Finding 513).
 */
export function IsMetadataProvider(
    provider: IEntityDataProvider | null | undefined,
): provider is IEntityDataProvider & IMetadataProvider {
    return Boolean(provider && 'GetEntityObject' in provider && typeof provider.GetEntityObject === 'function');
}

export function ResolveMetadataProvider(
    provider: IEntityDataProvider | null | undefined,
): (IEntityDataProvider & IMetadataProvider) | undefined {
    return IsMetadataProvider(provider) ? provider : undefined;
}

export function ResolveTransactionProvider(
    md: IMetadataProvider | undefined,
): Parameters<typeof RunInEntityTransaction>[0] {
    return md && 'SupportsEntityTransactions' in md && 'BeginEntityTransaction' in md
        ? (md as Parameters<typeof RunInEntityTransaction>[0])
        : undefined;
}

/** A human-task provider's answer mark bound to one `MJAIAgentRequestEntity` instance for its next `Save()`. */
export interface ProviderAnswerMark {
    readonly ProviderKey: string;
    readonly RespondingUserID: string | null;
}

const providerAnswersByRequest = new WeakMap<object, ProviderAnswerMark>();

/**
 * Package-internal mark used ONLY by `AnswerAgentRequestFromProvider` (and package-internal tests)
 * to tag the next `Save()` as a registered human-task provider response (Finding 494).
 */
export function MarkAgentRequestAnsweredByProvider(
    request: MJAIAgentRequestEntity,
    providerKey: string,
    respondingUserID: string | null,
): void {
    providerAnswersByRequest.set(request, { ProviderKey: providerKey, RespondingUserID: respondingUserID });
}

/** Reads and clears the one-shot provider answer mark attached to `request`. */
export function ConsumeAgentRequestProviderAnswer(request: MJAIAgentRequestEntity): ProviderAnswerMark | null {
    const mark = providerAnswersByRequest.get(request) ?? null;
    providerAnswersByRequest.delete(request);
    return mark;
}

/**
 * True when `user` is an `Owner` (`MJUserSchema.shape.Type === 'Owner'`) or the server system user
 * (`WellKnownUserSource.Instance.IsSystemUser(user)`, Finding 518).
 */
export function IsOwnerOrSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) return false;
    return user.Type?.trim().toLowerCase() === 'owner' || WellKnownUserSource.Instance.IsSystemUser(user);
}

/** Parses an owner's decision from a D62 `Canon Instance Constraint Conflict` `ResponseData` payload. */
export function ParseOwnerConflictDecision(raw: unknown): OwnerConflictDecision | null {
    if (typeof raw !== 'string') return null;
    const norm = raw.trim().toLowerCase();
    if (norm === 'acknowledge' || norm === 'update_instance' || norm === 'dispute') {
        return norm;
    }
    return null;
}

interface RawUserRow {
    ID: string;
    Name: string | null;
    FirstName?: string | null;
    LastName?: string | null;
    Email: string | null;
    Type: string | null;
    IsActive: boolean | null;
}

interface RawUserRoleRow {
    UserID: string;
    RoleID: string;
    Role?: string | null;
    User?: string | null;
}

/**
 * Resolves the MJ `UserInfo` (with `UserRoles`) for `respondingUserID` from `UserCache` or
 * `MJ: Users` + `MJ: User Roles` via `RunView` as the system user (Finding 483).
 *
 * NEVER falls back to `ContextCurrentUser` — returns `null` when `respondingUserID` is missing,
 * invalid, inactive, or cannot be resolved so Canon governance authorization fails closed.
 */
export async function ResolveCanonGovernanceResponderUser(
    respondingUserID: string | null | undefined,
    provider: IMetadataProvider | undefined,
): Promise<UserInfo | null> {
    const trimmed = respondingUserID?.trim() ?? '';
    if (!trimmed || !IsValidUUID(trimmed)) {
        return null;
    }

    const cached = UserCache.Instance.UserByID(trimmed);
    if (cached) {
        return cached.IsActive === false ? null : cached;
    }

    if (!provider) {
        return null;
    }

    try {
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            return null;
        }
        const escapedId = EscapeSQLString(trimmed);
        const rv = RunView.FromMetadataProvider(provider);
        const [userRes, rolesRes] = await rv.RunViews(
            [
                {
                    EntityName: 'MJ: Users',
                    Fields: ['ID', 'Name', 'FirstName', 'LastName', 'Email', 'Type', 'IsActive'],
                    ExtraFilter: `ID='${escapedId}'`,
                    ResultType: 'simple',
                    MaxRows: 1,
                },
                {
                    EntityName: 'MJ: User Roles',
                    Fields: ['UserID', 'RoleID', 'Role', 'User'],
                    ExtraFilter: `UserID='${escapedId}'`,
                    ResultType: 'simple',
                },
            ],
            systemUser,
        );

        const userResults = userRes.Success ? (userRes.Results as RawUserRow[]) : [];
        if (!userRes.Success || userResults.length === 0) {
            return null;
        }
        const row = userResults[0];
        if (row.IsActive === false) {
            return null;
        }
        const roleRows = rolesRes.Success ? (rolesRes.Results as RawUserRoleRow[]) : [];
        const userRoles = roleRows.map((r) => new UserRoleInfo(r));
        return new UserInfo(provider, { ...row, UserRoles: userRoles });
    } catch (err: unknown) {
        LogError(
            `CanonGovernanceRequestHelpers: failed resolving provider responder '${trimmed}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

/**
 * Authorizes responding to Family C (`Canon Constraint Dispute Review`, D62) against `actingUser`:
 * Owner/System, graph `Approve` on `schema.graphId`, or global `Graph: Approve Edges`; blocks self-approval.
 */
export async function AuthorizeConstraintDisputeResponse(
    requestId: string,
    storedResponseSchema: string | null,
    actingUser: UserInfo | null | undefined,
    md: IMetadataProvider,
): Promise<string | null> {
    if (!actingUser) {
        return 'Resolving a Canon Constraint Dispute Review request requires an authenticated user.';
    }
    const schema = ParseConstraintDisputeSchema(storedResponseSchema);
    if (!schema) {
        return 'Canon Constraint Dispute Review request is missing valid dispute metadata in ResponseSchema.';
    }
    if (IsOwnerOrSystemUser(actingUser)) {
        return null;
    }
    if (UUIDsEqual(schema.ownerUserId, actingUser.ID)) {
        return 'The instance owner who disputed this Constraint cannot resolve or self-approve their own dispute.';
    }
    if (schema.graphId) {
        return (await GraphEngine.Instance.CanUserApproveGraph(actingUser, schema.graphId, md))
            ? null
            : `User '${actingUser.Name || actingUser.ID}' lacks Approve permission on graph '${schema.graphId}' to resolve Canon Constraint Dispute Review '${requestId}'.`;
    }
    return CanUserApproveGraph(actingUser, md?.Authorizations)
        ? null
        : `User '${actingUser.Name || actingUser.ID}' lacks Owner or "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization to resolve non-graph-scoped Canon Constraint Dispute Review '${requestId}'.`;
}

/** Extracts an optional target `graphId` from a D69 `Canon Judged Precision Audit` `ResponseSchema` JSON string. */
export function ExtractAuditTargetGraphId(storedResponseSchema: string | null): string | null {
    if (!storedResponseSchema || !storedResponseSchema.trim()) {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(storedResponseSchema);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const readGraphId = (obj: unknown): string | null => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return null;
        }
        const rec = obj as Record<string, unknown>;
        const raw = rec['graphId'] ?? rec['GraphID'];
        return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
    };
    return (
        readGraphId(parsed) ??
        readGraphId(parsed['canonAuditIdentity']) ??
        readGraphId(parsed['canonAudit']) ??
        null
    );
}

/**
 * Authorizes responding to Family D (`Canon Judged Precision Audit`, D69 / Finding 476):
 * requires Owner/System, `Approve` on target `graphId` when specified in `ResponseSchema`,
 * or global `Graph: Approve Edges` authorization when no `graphId` is specified.
 */
export async function AuthorizeCanonAuditResponse(
    requestId: string,
    storedResponseSchema: string | null,
    actingUser: UserInfo | null | undefined,
    md: IMetadataProvider,
): Promise<string | null> {
    if (!actingUser) {
        return 'Responding to a Canon Judged Precision Audit request requires an authenticated user.';
    }
    if (IsOwnerOrSystemUser(actingUser)) {
        return null;
    }
    const graphId = ExtractAuditTargetGraphId(storedResponseSchema);
    if (graphId) {
        return (await GraphEngine.Instance.CanUserApproveGraph(actingUser, graphId, md))
            ? null
            : `User '${actingUser.Name || actingUser.ID}' lacks Approve permission on graph '${graphId}' to respond to Canon Judged Precision Audit '${requestId}'.`;
    }
    return CanUserApproveGraph(actingUser, md?.Authorizations)
        ? null
        : `User '${actingUser.Name || actingUser.ID}' lacks Owner or "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization to respond to Canon Judged Precision Audit '${requestId}'.`;
}
