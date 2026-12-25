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

/**
 * Request types whose semantics can be safely answered with a bare Approve / Reject
 * decision when no structured `ResponseSchema` form is attached.
 */
const ONE_TAP_APPROVAL_REQUEST_TYPES = new Set<string>([
    'approval',
    'plan approval',
    'criteria change',
    'budget increase',
    'merge approval',
]);

/** Decision outcome for an approval request. */
export type ApprovalDecision = 'approved' | 'rejected';

/** Lifecycle status of one pending approval card row. */
export type ApprovalItemStatus = 'pending' | 'saving' | 'approved' | 'rejected';

/** Minimal user identity shape checked when deciding request ownership. */
export interface ApprovalActingUser {
    readonly ID?: string | null;
    readonly Type?: string | null;
}

/** One compact approval request displayed on Mobile Home. */
export interface MobileApprovalItem {
    readonly ID: string;
    readonly Title: string;
    readonly Requester: string;
    readonly Summary: string;
    readonly AmountLabel?: string;
    readonly RequestType?: string;
    /** `true` when bare 1-tap Approve/Reject is safe; `false` routes to the detail screen. */
    readonly SupportsOneTap?: boolean;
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
    readonly RequestForUserID?: string | null;
    readonly RequestType?: string | null;
    readonly ResponseSchema?: string | null;
    readonly ExpiresAt?: Date | string | null;
}

/** Returns `true` when `expiresAt` is set and at or before `nowMs`. */
export function IsAgentRequestExpired(
    expiresAt: Date | string | null | undefined,
    nowMs: number = Date.now(),
): boolean {
    if (expiresAt == null) return false;
    const ms = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt));
    if (!Number.isFinite(ms)) return false;
    return ms <= nowMs;
}

/**
 * Returns `true` when `responseSchema` defines structured response fields/questions
 * (or contains unparseable non-empty content, failing closed to the detail screen).
 */
export function HasStructuredResponseSchema(responseSchema: string | null | undefined): boolean {
    if (typeof responseSchema !== 'string') return false;
    const trimmed = responseSchema.trim();
    if (!trimmed) return false;
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed !== 'object' || parsed === null) {
            return true;
        }
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj['questions']) && obj['questions'].length > 0) {
            return true;
        }
        if (typeof obj['properties'] === 'object' && obj['properties'] !== null && Object.keys(obj['properties'] as Record<string, unknown>).length > 0) {
            return true;
        }
        if (Array.isArray(obj['fields']) && obj['fields'].length > 0) {
            return true;
        }
        if (Array.isArray(obj['options']) && obj['options'].length > 0) {
            return true;
        }
        return false;
    } catch {
        // Fail closed: unrecognized/corrupt schema must be handled on the detail screen.
        return true;
    }
}

/**
 * Returns `true` when `user` is permitted to decide a request addressed to `requestForUserId`.
 * Unassigned requests (`RequestForUserID == null`) are reserved for `Owner`-type users.
 */
export function CanUserDecideAgentRequest(
    requestForUserId: string | null | undefined,
    user: ApprovalActingUser | null | undefined,
): boolean {
    const isOwner = user?.Type?.trim().toLowerCase() === 'owner';
    const targetUserId = requestForUserId?.trim() || '';
    if (!targetUserId) {
        return isOwner;
    }
    if (isOwner) {
        return true;
    }
    const actingUserId = user?.ID?.trim() || '';
    if (!actingUserId) {
        return false;
    }
    return UUIDsEqual(targetUserId, actingUserId);
}

/**
 * Returns `true` when a bare 1-tap Approve/Reject decision is safe for this request.
 * Choice, Custom, Review, Information, untyped, and ResponseSchema-driven requests return `false`
 * so users are routed to the detail screen instead of accidentally answering with canned text.
 */
export function SupportsOneTapApprovalDecision(
    row: Pick<AgentRequestApprovalRow, 'RequestType' | 'ResponseSchema'>,
): boolean {
    const normalizedType = (row.RequestType ?? '').trim().toLowerCase();
    if (!ONE_TAP_APPROVAL_REQUEST_TYPES.has(normalizedType)) {
        return false;
    }
    return !HasStructuredResponseSchema(row.ResponseSchema);
}

/**
 * Determines whether a row from `'MJ: AI Agent Requests'` belongs in the Mobile Home
 * pending queue: open (`Requested`), non-expired, non-`Information`, and decidable by `user`.
 */
export function IsEligiblePendingApprovalRow(
    row: AgentRequestApprovalRow,
    user: ApprovalActingUser | null | undefined,
    nowMs: number = Date.now(),
): boolean {
    if (row.Status !== 'Requested') {
        return false;
    }
    if ((row.RequestType ?? '').trim().toLowerCase() === 'information') {
        return false;
    }
    if (IsAgentRequestExpired(row.ExpiresAt, nowMs)) {
        return false;
    }
    return CanUserDecideAgentRequest(row.RequestForUserID, user);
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
    const requestType = row.RequestType?.trim() || undefined;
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
        ...(requestType ? { RequestType: requestType } : {}),
        SupportsOneTap: SupportsOneTapApprovalDecision(row),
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
