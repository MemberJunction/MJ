/**
 * @fileoverview Real MemberJunction data service for 1-Tap Pending Approvals backed by
 * `'MJ: AI Agent Requests'` (`MJAIAgentRequestEntity`).
 *
 * Uses `RunView` (`ResultType: 'simple'` with narrow fields) to load pending requests and
 * `Metadata.GetEntityObject<MJAIAgentRequestEntity>` + `BaseEntity.Save()` (with explicit
 * boolean result check and `LatestResult?.CompleteMessage` reporting) to persist Approve/Reject.
 */

import {
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
    CanUserDecideAgentRequest,
    IsAgentRequestExpired,
    IsEligiblePendingApprovalRow,
    MJ_APPROVALS_ENTITY_NAME,
    MapAgentRequestToApprovalItem,
    MapDecisionToAgentRequestStatus,
    SupportsOneTapApprovalDecision,
    type AgentRequestApprovalRow,
    type ApprovalDecision,
    type MobileApprovalItem,
} from '@/components/home/approvals-state';

const MAX_PENDING_APPROVAL_ROWS = 25; // Bounds compact mobile Home approval queue fetch size

/** Result of loading pending approval items from MJ. */
export interface LoadPendingApprovalsResult {
    readonly Available: boolean;
    readonly Items: readonly MobileApprovalItem[];
    readonly Error: string | null;
}

/**
 * Builds the `RunView` `ExtraFilter` for pending mobile approval requests:
 * - Excludes `'Information'` requests (matching Explorer's Chief of Staff queue)
 * - Excludes expired rows (`ExpiresAt <= now`)
 * - Excludes unassigned rows unless the signed-in user is an `Owner`
 */
export function BuildPendingApprovalsExtraFilter(
    userId: string,
    isOwner: boolean,
    nowMs: number = Date.now(),
): string {
    const escapedUserId = EscapeSQLString(userId);
    const ownerClause = isOwner
        ? `(RequestForUserID='${escapedUserId}' OR RequestForUserID IS NULL)`
        : `RequestForUserID='${escapedUserId}'`;
    const nowIso = EscapeSQLString(new Date(nowMs).toISOString());
    return [
        "Status='Requested'",
        ownerClause,
        "(RequestType IS NULL OR RequestType <> 'Information')",
        `(ExpiresAt IS NULL OR ExpiresAt > '${nowIso}')`,
    ].join(' AND ');
}

/**
 * Loads pending (`Status = 'Requested'`) rows from `'MJ: AI Agent Requests'` scoped to the
 * signed-in user, excluding `'Information'` and expired rows, and tagging non-binary or
 * `ResponseSchema`-driven requests with `SupportsOneTap: false` so they open the detail screen.
 */
export async function LoadPendingApprovalsFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<LoadPendingApprovalsResult> {
    const md = provider ?? Metadata.Provider;
    const entityInfo = md?.EntityByName(MJ_APPROVALS_ENTITY_NAME);
    if (!md || !entityInfo) {
        return { Available: false, Items: [], Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return { Available: true, Items: [], Error: null };
    }

    const isOwner = user?.Type?.trim().toLowerCase() === 'owner';
    const extraFilter = BuildPendingApprovalsExtraFilter(userId, isOwner, nowMs);

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<AgentRequestApprovalRow>(
        {
            EntityName: MJ_APPROVALS_ENTITY_NAME,
            Fields: [
                'ID',
                'Agent',
                'Request',
                'Status',
                'Priority',
                'RequestedAt',
                'RequestForUser',
                'RequestForUserID',
                'RequestType',
                'ResponseSchema',
                'ExpiresAt',
            ],
            ExtraFilter: extraFilter,
            OrderBy: 'Priority DESC, RequestedAt DESC',
            MaxRows: MAX_PENDING_APPROVAL_ROWS,
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!result.Success) {
        return {
            Available: false,
            Items: [],
            Error: result.ErrorMessage?.trim() || 'Could not load pending approvals.',
        };
    }

    const rows = (result.Results ?? []).filter((row) =>
        IsEligiblePendingApprovalRow(row, user, nowMs),
    );
    return {
        Available: true,
        Items: rows.map(MapAgentRequestToApprovalItem),
        Error: null,
    };
}

/**
 * Persists a 1-tap Approve or Reject decision to `'MJ: AI Agent Requests'` via `BaseEntity.Save()`.
 * Re-validates `Status`, `ExpiresAt`, ownership, `RequestType`, and `ResponseSchema` after `Load()`
 * so expired, already-resolved, unassigned, Information, Choice, or schema-driven requests are
 * never silently approved with canned text.
 */
export async function SubmitApprovalDecisionToMJ(
    approvalId: string,
    decision: ApprovalDecision,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<void> {
    const cleanId = approvalId.trim();
    if (!cleanId) {
        throw new Error('Approval ID is required.');
    }

    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_APPROVALS_ENTITY_NAME)) {
        throw new Error(`Approvals entity "${MJ_APPROVALS_ENTITY_NAME}" is not available on this workspace.`);
    }

    const entity = await md.GetEntityObject<MJAIAgentRequestEntity>(MJ_APPROVALS_ENTITY_NAME, contextUser);
    const loaded = await entity.Load(cleanId);
    if (!loaded) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || `Approval request "${cleanId}" could not be loaded.`,
        );
    }

    if (entity.Status !== 'Requested') {
        throw new Error(
            `This approval request is already ${(entity.Status || 'resolved').toLowerCase()}.`,
        );
    }

    if (IsAgentRequestExpired(entity.ExpiresAt, nowMs)) {
        throw new Error(
            'This approval request has expired and can no longer be approved or rejected.',
        );
    }

    const user = contextUser ?? md.CurrentUser;
    if (!CanUserDecideAgentRequest(entity.RequestForUserID, user)) {
        throw new Error('You are not authorized to decide this approval request.');
    }

    if ((entity.RequestType ?? '').trim().toLowerCase() === 'information') {
        throw new Error(
            'Information requests cannot be approved or rejected with 1-tap; open the request details to respond.',
        );
    }

    if (
        !SupportsOneTapApprovalDecision({
            RequestType: entity.RequestType,
            ResponseSchema: entity.ResponseSchema,
        })
    ) {
        throw new Error(
            'This request requires structured input; open the request details screen to respond.',
        );
    }

    entity.Status = MapDecisionToAgentRequestStatus(decision);
    entity.Response = decision === 'approved' ? 'Approved via mobile' : 'Rejected via mobile';
    entity.RespondedAt = new Date(nowMs);
    entity.ResponseSource = 'API';
    if (user?.ID) {
        entity.ResponseByUserID = user.ID;
    }

    const saved = await entity.Save();
    if (!saved) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || 'Failed to save approval decision.',
        );
    }
}
