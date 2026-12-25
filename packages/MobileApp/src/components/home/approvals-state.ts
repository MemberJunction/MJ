/**
 * @fileoverview Pure L0 state helpers for the 1-Tap Pending Approvals Home card.
 *
 * Supports optimistic Approve / Reject transitions with clear per-item feedback and
 * clean rollback when an async server mutation rejects. Backed by the real
 * `'MJ: AI Agent Requests'` entity (`MJAIAgentRequestEntity`) — zero fabricated
 * production placeholder records.
 */

import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

/** Canonical MJ entity backing mobile 1-tap approval requests. */
export const MJ_APPROVALS_ENTITY_NAME = 'MJ: AI Agent Requests';

/** Decision outcome for an approval request. */
export type ApprovalDecision = 'approved' | 'rejected';

/** Lifecycle status of one pending approval card row. */
export type ApprovalItemStatus = 'pending' | 'saving' | 'approved' | 'rejected';

/** One compact approval request displayed on Mobile Home. */
export interface MobileApprovalItem {
    readonly ID: string;
    readonly Title: string;
    readonly Requester: string;
    readonly Summary: string;
    readonly AmountLabel?: string;
    readonly EntityName: string;
    readonly Status: ApprovalItemStatus;
    readonly FeedbackMessage?: string;
}

/** Narrow `RunView` simple-row projection of `MJ: AI Agent Requests`. */
export interface AgentRequestApprovalRow {
    readonly ID: string;
    readonly Agent?: string | null;
    readonly Request?: string | null;
    readonly Status?: MJAIAgentRequestEntity['Status'] | null;
    readonly Priority?: number | null;
    readonly RequestedAt?: Date | string | null;
    readonly RequestForUser?: string | null;
}

/** Maps a mobile approval decision to the strongly-typed `MJAIAgentRequestEntity['Status']` value. */
export function MapDecisionToAgentRequestStatus(
    decision: ApprovalDecision,
): MJAIAgentRequestEntity['Status'] {
    return decision === 'approved' ? 'Approved' : 'Rejected';
}

/** Maps a real `MJ: AI Agent Requests` row into a compact {@link MobileApprovalItem}. */
export function MapAgentRequestToApprovalItem(row: AgentRequestApprovalRow): MobileApprovalItem {
    const rawRequest = (row.Request ?? '').trim();
    const lines = rawRequest
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const title = lines[0]?.slice(0, 96) || 'Agent Approval Request';
    const summary = lines.slice(1).join(' ').slice(0, 140) || rawRequest.slice(0, 140) || 'Awaiting your decision';
    const agentLabel = (row.Agent ?? '').trim() || 'AI Agent';
    const priority = typeof row.Priority === 'number' && Number.isFinite(row.Priority) ? row.Priority : null;
    const priorityLabel =
        priority !== null && priority >= 76
            ? 'Critical'
            : priority !== null && priority >= 51
              ? 'High'
              : undefined;

    let status: ApprovalItemStatus = 'pending';
    switch (row.Status) {
        case 'Approved':
            status = 'approved';
            break;
        case 'Rejected':
            status = 'rejected';
            break;
        default:
            status = 'pending';
            break;
    }

    return {
        ID: row.ID,
        Title: title,
        Requester: agentLabel,
        Summary: summary,
        ...(priorityLabel ? { AmountLabel: priorityLabel } : {}),
        EntityName: MJ_APPROVALS_ENTITY_NAME,
        Status: status,
    };
}

/** Applies an optimistic Approve/Reject decision to one item. */
export function ApplyOptimisticApprovalDecision(
    items: readonly MobileApprovalItem[],
    approvalId: string,
    decision: ApprovalDecision,
): MobileApprovalItem[] {
    return items.map((item) => {
        if (!UUIDsEqual(item.ID, approvalId)) return item;
        return {
            ...item,
            Status: decision,
            FeedbackMessage: decision === 'approved' ? 'Approved' : 'Rejected',
        };
    });
}

/** Rolls back an optimistic decision if the backing mutation fails. */
export function RollbackApprovalDecision(
    items: readonly MobileApprovalItem[],
    approvalId: string,
    errorMessage: string,
): MobileApprovalItem[] {
    return items.map((item) => {
        if (!UUIDsEqual(item.ID, approvalId)) return item;
        return {
            ...item,
            Status: 'pending',
            FeedbackMessage: errorMessage,
        };
    });
}

/** Counts remaining pending approvals. */
export function CountPendingApprovals(items: readonly MobileApprovalItem[]): number {
    let count = 0;
    for (const item of items) {
        if (item.Status === 'pending' || item.Status === 'saving') {
            count += 1;
        }
    }
    return count;
}
