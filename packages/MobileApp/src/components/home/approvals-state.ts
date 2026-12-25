/**
 * @fileoverview Pure L0 state helpers for the 1-Tap Pending Approvals Home card.
 *
 * Supports optimistic Approve / Reject transitions with clear per-item feedback and
 * clean rollback when an async server mutation rejects.
 */

import { UUIDsEqual } from '@memberjunction/global';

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
    readonly Status: ApprovalItemStatus;
    readonly FeedbackMessage?: string;
}

/** Default companion approval items displayed when no remote approval queue rows are hydrated yet. */
export const DEFAULT_PENDING_APPROVALS: readonly MobileApprovalItem[] = [
    {
        ID: 'appr-summit-av',
        Title: 'Keynote AV Production Contract',
        Requester: 'Operations · Sarah Lin',
        Summary: 'Stage lighting & livestream uplink for Annual Summit',
        AmountLabel: '$14,800',
        Status: 'pending',
    },
    {
        ID: 'appr-member-grant',
        Title: 'Chapter Scholarship Disbursement',
        Requester: 'Membership · David Okafor',
        Summary: 'Q3 continuing-education micro-grants (6 recipients)',
        AmountLabel: '$4,200',
        Status: 'pending',
    },
];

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
