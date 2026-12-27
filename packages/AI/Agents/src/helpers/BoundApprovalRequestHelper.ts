/**
 * @fileoverview Server-side validation and inline-card attachment helpers for content-bound,
 * single-use `MJ: AI Agent Requests` approvals (`P2`).
 *
 * @module @memberjunction/ai-agents
 */

import { ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import {
    type AgentResponseForm,
    BOUND_APPROVAL_REQUEST_ATTACH_OPERATION,
    BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
    BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
    type MJAIAgentRunEntityExtended,
} from '@memberjunction/ai-core-plus';
import {
    SafeJSONParse,
    UUIDsEqual,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/global';

/** Minimal field-state surface needed by {@link ValidateBoundApprovalIntegrity}. */
export interface BoundApprovalFieldState {
    Dirty?: boolean;
    OldValue?: unknown;
}

/** Minimal entity surface needed by {@link ValidateBoundApprovalIntegrity}. */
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

interface ParsedActionStepOutput {
    actionResult?: {
        resultCode?: unknown;
        parameters?: Array<{ Name?: unknown; Value?: unknown }>;
    };
}

const APPROVAL_BINDING_TAG_STRIP_PATTERN = /\s*\[(?:approval|reply)-binding:[0-9a-fA-F]{64}\]\s*/g;

/**
 * Returns `true` when `value` contains a content-binding tag or JSON binding digest marker.
 */
export function ContainsApprovalBindingMarker(value: unknown): boolean {
    if (typeof value !== 'string' || value.length === 0) {
        return false;
    }
    return (
        value.includes('[approval-binding:') ||
        value.includes('[reply-binding:') ||
        value.includes('"ApprovalBinding"') ||
        value.includes('"BindingDigest"') ||
        value.includes('"bindingDigest"')
    );
}

/**
 * Returns `true` when executing inside {@link BOUND_APPROVAL_REQUEST_CREATE_OPERATION}
 * under `ServerEngine` authority for `'MJ: AI Agent Requests'`.
 */
export function IsInBoundApprovalCreateScope(user: UserInfo | null | undefined): boolean {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [BOUND_APPROVAL_REQUEST_CREATE_OPERATION],
        'MJ: AI Agent Requests',
        user ?? undefined
    );
    return Boolean(frame && frame.source === 'ServerEngine');
}

/**
 * Returns `true` when executing inside {@link BOUND_APPROVAL_REQUEST_CONSUME_OPERATION}
 * under `ServerEngine` authority bound to `requestId`.
 */
export function IsInBoundApprovalConsumeScope(
    requestId: string | null | undefined,
    user: UserInfo | null | undefined
): boolean {
    if (!requestId) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [BOUND_APPROVAL_REQUEST_CONSUME_OPERATION],
        'MJ: AI Agent Requests',
        user ?? undefined
    );
    return Boolean(
        frame &&
            frame.source === 'ServerEngine' &&
            frame.targetRecordId != null &&
            UUIDsEqual(frame.targetRecordId, requestId)
    );
}

/**
 * Returns `true` when executing inside {@link BOUND_APPROVAL_REQUEST_ATTACH_OPERATION}
 * under `ServerEngine` authority bound to `requestId`.
 */
export function IsInBoundApprovalAttachScope(
    requestId: string | null | undefined,
    user: UserInfo | null | undefined
): boolean {
    if (!requestId) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [BOUND_APPROVAL_REQUEST_ATTACH_OPERATION],
        'MJ: AI Agent Requests',
        user ?? undefined
    );
    return Boolean(
        frame &&
            frame.source === 'ServerEngine' &&
            frame.targetRecordId != null &&
            UUIDsEqual(frame.targetRecordId, requestId)
    );
}

/** Optional context flags passed by {@link MJAIAgentRequestEntityServer} to {@link ValidateBoundApprovalIntegrity}. */
export interface BoundApprovalValidationOptions {
    /** True ONLY when `Save()` verified an authentic human-task provider response mark. */
    readonly AnsweredByHumanTaskProvider?: boolean;
}

/**
 * Enforces create-time, human-approval, and post-decision immutability invariants on `MJ: AI Agent Requests`:
 * - Refuses direct creation in `Approved` status.
 * - Requires {@link BOUND_APPROVAL_REQUEST_CREATE_OPERATION} to write binding markers on create or update.
 * - Freezes `Request` and `Comments` on content-bound requests after creation.
 * - Refuses `Requested -> Approved` on content-bound requests unless executed as a direct human client
 *   request ({@link ServerOperationScopeManager.IsInDirectClientCrud}) or a verified human-task provider
 *   response ({@link BoundApprovalValidationOptions.AnsweredByHumanTaskProvider}).
 * - Once `Status` has left `Requested`, freezes `Request`, `Comments`, `Status`, and `ResponseData`,
 *   permitting `ResponseData` updates solely inside {@link BOUND_APPROVAL_REQUEST_CONSUME_OPERATION}
 *   bound to the exact record ID while `Status` remains `Approved`.
 */
export function ValidateBoundApprovalIntegrity(
    entity: BoundApprovalValidatableEntity,
    storedStatus: MJAIAgentRequestEntity['Status'] | null,
    result: ValidationResult,
    options?: BoundApprovalValidationOptions
): void {
    const refuse = (field: string, message: string, value: unknown): void => {
        if (result.Errors.some((e) => e.Source === field)) {
            return;
        }
        result.Errors.push(new ValidationErrorInfo(field, message, value, ValidationErrorType.Failure));
    };

    if (!entity.IsSaved) {
        if (entity.Status === 'Approved') {
            refuse(
                'Status',
                'Agent requests cannot be created directly in Approved status; create in Requested status and approve after review.',
                entity.Status
            );
        }
        const hasBinding =
            ContainsApprovalBindingMarker(entity.Request) ||
            ContainsApprovalBindingMarker(entity.Comments) ||
            ContainsApprovalBindingMarker(entity.ResponseData);
        if (hasBinding && !IsInBoundApprovalCreateScope(entity.ContextCurrentUser)) {
            refuse(
                'Request',
                'Content-bound approval requests can only be created through server-authorized approval workflows.',
                entity.Request
            );
        }
        return;
    }

    const requestField = entity.GetFieldByName('Request');
    const commentsField = entity.GetFieldByName('Comments');
    const responseDataField = entity.GetFieldByName('ResponseData');
    const statusField = entity.GetFieldByName('Status');

    if (storedStatus != null && storedStatus !== 'Requested') {
        if (requestField?.Dirty) {
            refuse('Request', 'Request cannot be modified after a request has left Requested status.', entity.Request);
        }
        if (commentsField?.Dirty) {
            refuse('Comments', 'Comments cannot be modified after a request has left Requested status.', entity.Comments);
        }
        if (statusField?.Dirty && entity.Status !== storedStatus) {
            refuse('Status', 'Status cannot be changed after a request has left Requested status.', entity.Status);
        }
        if (responseDataField?.Dirty) {
            const canServerConsume =
                storedStatus === 'Approved' &&
                !statusField?.Dirty &&
                IsInBoundApprovalConsumeScope(entity.ID, entity.ContextCurrentUser);
            if (!canServerConsume) {
                refuse(
                    'ResponseData',
                    'ResponseData cannot be modified after a request has left Requested status.',
                    entity.ResponseData
                );
            }
        }
        return;
    }

    const storedReq = requestField?.OldValue ?? entity.Request;
    const storedComments = commentsField?.OldValue ?? entity.Comments;
    const wasBound = ContainsApprovalBindingMarker(storedReq) || ContainsApprovalBindingMarker(storedComments);
    if (wasBound && (requestField?.Dirty || commentsField?.Dirty)) {
        refuse(
            'Comments',
            'Content-bound approval requests cannot alter Request or Comments after creation.',
            entity.Comments
        );
    }
    if (wasBound && statusField?.Dirty && entity.Status === 'Approved') {
        const isHumanAct =
            ServerOperationScopeManager.Instance.IsInDirectClientCrud() ||
            Boolean(options?.AnsweredByHumanTaskProvider);
        if (!isHumanAct) {
            refuse(
                'Status',
                'Content-bound approval requests can only be approved by a direct human client request or a verified human-task provider response.',
                entity.Status
            );
        }
    }

    if (!IsInBoundApprovalCreateScope(entity.ContextCurrentUser)) {
        if (requestField?.Dirty && ContainsApprovalBindingMarker(entity.Request)) {
            refuse('Request', 'Request cannot add approval binding markers outside server-authorized creation.', entity.Request);
        }
        if (commentsField?.Dirty && ContainsApprovalBindingMarker(entity.Comments)) {
            refuse('Comments', 'Comments cannot add approval binding markers outside server-authorized creation.', entity.Comments);
        }
        if (responseDataField?.Dirty && ContainsApprovalBindingMarker(entity.ResponseData)) {
            refuse('ResponseData', 'ResponseData cannot add approval binding markers outside server-authorized creation.', entity.ResponseData);
        }
    }
}

/**
 * Inspects `agentRun.Steps` backwards from before `currentStepId` (stopping at any prior `Chat` step)
 * to locate a pending `ApprovalRequestID` emitted by an immediately preceding `Actions` step with
 * `ResultCode === 'APPROVAL_REQUIRED'`.
 */
export function FindPendingBoundApprovalRequestId(
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    currentStepId: string | null | undefined
): string | null {
    const steps = agentRun?.Steps;
    if (!Array.isArray(steps) || steps.length === 0) {
        return null;
    }

    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i];
        if (!step) {
            continue;
        }
        if (currentStepId && step.ID && UUIDsEqual(step.ID, currentStepId)) {
            continue;
        }
        if (step.StepType === 'Chat') {
            break;
        }
        if (step.StepType !== 'Actions' || !step.OutputData) {
            continue;
        }
        const parsed = SafeJSONParse<ParsedActionStepOutput>(step.OutputData);
        const actionResult = parsed?.actionResult;
        if (actionResult?.resultCode !== 'APPROVAL_REQUIRED' || !Array.isArray(actionResult.parameters)) {
            continue;
        }
        const approvalParam = actionResult.parameters.find(
            (p) => typeof p?.Name === 'string' && p.Name.trim().toLowerCase() === 'approvalrequestid'
        );
        if (typeof approvalParam?.Value === 'string' && approvalParam.Value.trim().length > 0) {
            return approvalParam.Value.trim();
        }
    }

    return null;
}

/**
 * Removes technical `[approval-binding:<hex>]` / `[reply-binding:<hex>]` suffixes from a
 * server-created `MJ: AI Agent Requests.Request` string for clean user display on inline cards.
 */
export function StripApprovalBindingTagsForDisplay(requestText: string | null | undefined): string {
    if (typeof requestText !== 'string') {
        return '';
    }
    return requestText.replace(APPROVAL_BINDING_TAG_STRIP_PATTERN, ' ').trim();
}

/**
 * Surfaces the authoritative server-bound action summary onto an inline approval `AgentResponseForm`
 * so the reviewing user sees the exact bound parameters they are approving.
 */
export function EnrichApprovalFormWithServerSummary(
    form: AgentResponseForm | undefined,
    serverSummary: string
): AgentResponseForm | undefined {
    const cleaned = StripApprovalBindingTagsForDisplay(serverSummary);
    if (!form || !cleaned || form.variant !== 'approval') {
        return form;
    }
    return {
        ...form,
        approval: {
            ...(form.approval ?? {}),
            targetSummary: cleaned,
        },
    };
}
