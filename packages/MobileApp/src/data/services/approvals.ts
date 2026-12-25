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
    MJ_APPROVALS_ENTITY_NAME,
    MapAgentRequestToApprovalItem,
    MapDecisionToAgentRequestStatus,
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
 * Loads pending (`Status = 'Requested'`) rows from `'MJ: AI Agent Requests'` scoped to the
 * signed-in user (or unassigned general requests). Returns `Available: false` when the entity
 * is absent from metadata or the query fails.
 */
export async function LoadPendingApprovalsFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<LoadPendingApprovalsResult> {
    const md = provider ?? Metadata.Provider;
    const entityInfo = md?.EntityByName(MJ_APPROVALS_ENTITY_NAME);
    if (!md || !entityInfo) {
        return { Available: false, Items: [], Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    const extraFilter = userId
        ? `Status='Requested' AND (RequestForUserID IS NULL OR RequestForUserID='${EscapeSQLString(userId)}')`
        : "Status='Requested'";

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<AgentRequestApprovalRow>(
        {
            EntityName: MJ_APPROVALS_ENTITY_NAME,
            Fields: ['ID', 'Agent', 'Request', 'Status', 'Priority', 'RequestedAt', 'RequestForUser'],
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

    const rows = result.Results ?? [];
    return {
        Available: true,
        Items: rows.map(MapAgentRequestToApprovalItem),
        Error: null,
    };
}

/**
 * Persists an Approve or Reject decision to `'MJ: AI Agent Requests'` via `BaseEntity.Save()`.
 * Throws with `entity.LatestResult?.CompleteMessage` whenever Load or Save returns `false`.
 */
export async function SubmitApprovalDecisionToMJ(
    approvalId: string,
    decision: ApprovalDecision,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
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

    const user = contextUser ?? md.CurrentUser;
    entity.Status = MapDecisionToAgentRequestStatus(decision);
    entity.Response = decision === 'approved' ? 'Approved via mobile' : 'Rejected via mobile';
    entity.RespondedAt = new Date();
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
