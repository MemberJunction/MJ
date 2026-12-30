/**
 * @fileoverview Content-bound, single-use `MJ: AI Agent Requests` approvals: the in-process server
 * authority that creates and consumes them, and the `Validate()` rules that keep them intact.
 *
 * An approval request created by a user-scoped communication action carries a content-binding digest
 * (in `Request` and `Comments`); executing the approved operation marks it consumed in `ResponseData`.
 * Only server code may do either, so both run inside an `AsyncLocalStorage` scope that a remote caller
 * cannot enter (same pattern as `RunWithTrustedSessionConfigWrites` in `@memberjunction/core-entities-server`).
 * The scope lives in the global object store so a duplicated install shares one instance.
 *
 * @module @memberjunction/ai-agents
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { MJGlobal, UUIDsEqual, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/global';

/** What the active server authority frame allows. */
interface BoundApprovalAuthorityFrame {
    Operation: 'Create' | 'Consume';
    /** For `Consume`, the one request ID the frame may mark consumed. */
    TargetRecordId?: string;
}

const AUTHORITY_STORE_KEY = '___MJAIAgents___BoundApprovalRequestAuthority';

function authorityScope(): AsyncLocalStorage<BoundApprovalAuthorityFrame> {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    let scope = store[AUTHORITY_STORE_KEY] as AsyncLocalStorage<BoundApprovalAuthorityFrame> | undefined;
    if (!scope) {
        scope = new AsyncLocalStorage<BoundApprovalAuthorityFrame>();
        store[AUTHORITY_STORE_KEY] = scope;
    }
    return scope;
}

/** Runs `work` (server code only) with authority to create a content-bound approval request. */
export function RunInBoundApprovalCreateScope<T>(work: () => Promise<T>): Promise<T> {
    return authorityScope().run({ Operation: 'Create' }, work);
}

/** Runs `work` (server code only) with authority to mark approval request `requestId` consumed. */
export function RunInBoundApprovalConsumeScope<T>(requestId: string, work: () => Promise<T>): Promise<T> {
    if (!requestId?.trim()) {
        throw new Error('RunInBoundApprovalConsumeScope requires a request ID.');
    }
    return authorityScope().run({ Operation: 'Consume', TargetRecordId: requestId }, work);
}

/** True while inside {@link RunInBoundApprovalCreateScope}. */
export function IsInBoundApprovalCreateScope(): boolean {
    return authorityScope().getStore()?.Operation === 'Create';
}

/** True while inside {@link RunInBoundApprovalConsumeScope} for exactly `requestId`. */
export function IsInBoundApprovalConsumeScope(requestId: string | null | undefined): boolean {
    const frame = authorityScope().getStore();
    return Boolean(
        requestId && frame?.Operation === 'Consume' && frame.TargetRecordId && UUIDsEqual(frame.TargetRecordId, requestId)
    );
}

/** Returns `true` when `value` contains a content-binding tag or JSON binding digest marker. */
export function ContainsApprovalBindingMarker(value: unknown): boolean {
    if (typeof value !== 'string' || value.length === 0) {
        return false;
    }
    return (
        value.includes('[approval-binding:') ||
        value.includes('"ApprovalBinding"') ||
        value.includes('"BindingDigest"') ||
        value.includes('"bindingDigest"')
    );
}

/** Field-state surface needed by {@link ValidateBoundApprovalIntegrity}. */
export interface BoundApprovalFieldState {
    Dirty?: boolean;
    OldValue?: unknown;
}

/** Entity surface needed by {@link ValidateBoundApprovalIntegrity}. */
export interface BoundApprovalValidatableEntity {
    ID: string;
    IsSaved: boolean;
    Status: MJAIAgentRequestEntity['Status'];
    Request: string | null;
    Comments: string | null;
    ResponseData: string | null;
    ContextCurrentUser?: UserInfo | null;
    GetFieldByName(fieldName: string): BoundApprovalFieldState | null | undefined;
}

function refuse(result: ValidationResult, field: string, message: string, value: unknown): void {
    if (result.Errors.some((e) => e.Source === field)) {
        return;
    }
    result.Errors.push(new ValidationErrorInfo(field, message, value, ValidationErrorType.Failure));
}

function validateNewRequest(entity: BoundApprovalValidatableEntity, result: ValidationResult): void {
    if (entity.Status === 'Approved') {
        refuse(
            result,
            'Status',
            'Agent requests cannot be created directly in Approved status; create in Requested status and approve after review.',
            entity.Status
        );
    }
    const hasBinding =
        ContainsApprovalBindingMarker(entity.Request) ||
        ContainsApprovalBindingMarker(entity.Comments) ||
        ContainsApprovalBindingMarker(entity.ResponseData);
    if (hasBinding && !IsInBoundApprovalCreateScope()) {
        refuse(
            result,
            'Request',
            'Content-bound approval requests can only be created through server-authorized approval workflows.',
            entity.Request
        );
    }
}

function validateDecidedRequest(
    entity: BoundApprovalValidatableEntity,
    storedStatus: MJAIAgentRequestEntity['Status'],
    result: ValidationResult
): void {
    const statusField = entity.GetFieldByName('Status');
    if (entity.GetFieldByName('Request')?.Dirty) {
        refuse(result, 'Request', 'Request cannot be modified after a request has left Requested status.', entity.Request);
    }
    if (entity.GetFieldByName('Comments')?.Dirty) {
        refuse(result, 'Comments', 'Comments cannot be modified after a request has left Requested status.', entity.Comments);
    }
    if (statusField?.Dirty && entity.Status !== storedStatus) {
        refuse(result, 'Status', 'Status cannot be changed after a request has left Requested status.', entity.Status);
    }
    if (entity.GetFieldByName('ResponseData')?.Dirty) {
        const canServerConsume = storedStatus === 'Approved' && !statusField?.Dirty && IsInBoundApprovalConsumeScope(entity.ID);
        if (!canServerConsume) {
            refuse(result, 'ResponseData', 'ResponseData cannot be modified after a request has left Requested status.', entity.ResponseData);
        }
    }
}

function validatePendingRequest(entity: BoundApprovalValidatableEntity, result: ValidationResult): void {
    const requestField = entity.GetFieldByName('Request');
    const commentsField = entity.GetFieldByName('Comments');
    const responseDataField = entity.GetFieldByName('ResponseData');
    const storedReq = requestField?.OldValue ?? entity.Request;
    const storedComments = commentsField?.OldValue ?? entity.Comments;
    const wasBound = ContainsApprovalBindingMarker(storedReq) || ContainsApprovalBindingMarker(storedComments);
    if (wasBound && (requestField?.Dirty || commentsField?.Dirty)) {
        refuse(result, 'Comments', 'Content-bound approval requests cannot alter Request or Comments after creation.', entity.Comments);
    }
    if (IsInBoundApprovalCreateScope()) {
        return;
    }
    if (requestField?.Dirty && ContainsApprovalBindingMarker(entity.Request)) {
        refuse(result, 'Request', 'Request cannot add approval binding markers outside server-authorized creation.', entity.Request);
    }
    if (commentsField?.Dirty && ContainsApprovalBindingMarker(entity.Comments)) {
        refuse(result, 'Comments', 'Comments cannot add approval binding markers outside server-authorized creation.', entity.Comments);
    }
    if (responseDataField?.Dirty && ContainsApprovalBindingMarker(entity.ResponseData)) {
        refuse(result, 'ResponseData', 'ResponseData cannot add approval binding markers outside server-authorized creation.', entity.ResponseData);
    }
}

/**
 * Enforces create-time and post-decision immutability invariants on `MJ: AI Agent Requests`:
 * - Refuses direct creation in `Approved` status.
 * - Requires {@link RunInBoundApprovalCreateScope} to write binding markers on create or update.
 * - Freezes `Request` and `Comments` on content-bound requests after creation.
 * - Once `Status` has left `Requested`, freezes `Request`, `Comments`, `Status`, and `ResponseData`,
 *   permitting `ResponseData` updates solely inside {@link RunInBoundApprovalConsumeScope} bound to the
 *   exact record ID while `Status` remains `Approved`.
 *
 * @param storedStatus the pre-save `Status` (null for a new record)
 */
export function ValidateBoundApprovalIntegrity(
    entity: BoundApprovalValidatableEntity,
    storedStatus: MJAIAgentRequestEntity['Status'] | null,
    result: ValidationResult
): void {
    if (!entity.IsSaved) {
        validateNewRequest(entity, result);
        return;
    }
    if (storedStatus != null && storedStatus !== 'Requested') {
        validateDecidedRequest(entity, storedStatus, result);
        return;
    }
    validatePendingRequest(entity, result);
}
