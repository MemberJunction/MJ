/**
 * @fileoverview Server-only operation authority scope for verified inter-agent coordination
 * requests (`Send Inter-Agent Request` -> `MJAIAgentRequestEntityServer` ->
 * `AgentWakeTriggerService`).
 *
 * Prevents non-system/client callers from forging `Comments` JSON inter-agent envelopes on
 * self-created `MJ: AI Agent Requests` rows to remotely wake another user's Chief of Staff
 * (F-23 / H3).
 *
 * Uses `ServerOperationScopeManager` (`AsyncLocalStorage` backed on Node), so any outer frame
 * is automatically masked across `RunInClientCrudBoundary`.
 *
 * @module @memberjunction/ai-agents
 */

import {
    IsOwnerOrSystemUser,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

/** Server-only operation key authorizing creation and arrival wake of an inter-agent coordination request. */
export const INTER_AGENT_REQUEST_CREATE_OPERATION = 'AI.SendInterAgentRequest.Create';

const AGENT_REQUESTS_ENTITY_NAME = 'MJ: AI Agent Requests';

/** Verified sender and target user IDs stamped by server-authorized inter-agent dispatch. */
export interface VerifiedInterAgentRequestScope {
    readonly SenderUserID: string;
    readonly TargetUserID: string;
}

/**
 * Runs `fn` inside a server-only authority frame binding `senderUserID` and `targetUserID` for
 * `MJ: AI Agent Requests` creation and incoming inter-agent wake dispatch.
 */
export function RunWithInterAgentRequestScope<T>(
    senderUserID: string,
    targetUserID: string,
    fn: () => T
): T {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: INTER_AGENT_REQUEST_CREATE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY_NAME],
            userId: senderUserID,
            targetRecordId: targetUserID,
        },
        fn
    );
}

/**
 * Returns the active verified inter-agent request scope if and only if running inside
 * {@link RunWithInterAgentRequestScope} with no intervening client CRUD boundary, else `null`.
 */
export function GetActiveInterAgentRequestScope(): VerifiedInterAgentRequestScope | null {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [INTER_AGENT_REQUEST_CREATE_OPERATION],
        AGENT_REQUESTS_ENTITY_NAME
    );
    const sender = frame?.userId?.trim();
    const target = frame?.targetRecordId?.trim();
    if (!frame || frame.source !== 'ServerEngine' || !sender || !target) {
        return null;
    }
    return {
        SenderUserID: sender,
        TargetUserID: target,
    };
}

/** Parses a JSON object envelope from `Comments`, returning `null` for plain text or invalid JSON. */
function parseInterAgentCommentsEnvelope(raw: unknown): Record<string, unknown> | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

/** True when a parsed `Comments` JSON object claims to be an inter-agent coordination envelope. */
function isInterAgentEnvelopeObject(parsed: Record<string, unknown> | null): boolean {
    if (!parsed) {
        return false;
    }
    return (
        parsed['interAgentCoordination'] === true ||
        parsed['deliveryMode'] === 'InterAgent' ||
        parsed['deliveryMode'] === 'InterAgentCoS'
    );
}

/** Input contract for {@link ValidateInterAgentCommentsEnvelope}. */
export interface InterAgentCommentsValidationInput {
    readonly IsSaved: boolean;
    readonly Comments: string | null | undefined;
    readonly CommentsDirty: boolean;
    readonly OldComments: unknown;
    readonly RequestForUserID: string | null | undefined;
    readonly ContextCurrentUser: UserInfo | undefined;
}

/**
 * Prevents client-authored `Comments` JSON envelopes from forging inter-agent coordination
 * requests, overriding `RequestForUserID`, or spoofing `senderUserID` (F-23 / H3).
 */
export function ValidateInterAgentCommentsEnvelope(
    input: InterAgentCommentsValidationInput,
    result: ValidationResult
): void {
    const refuse = (message: string): void => {
        result.Errors.push(new ValidationErrorInfo('Comments', message, input.Comments, ValidationErrorType.Failure));
    };
    const currentEnv = parseInterAgentCommentsEnvelope(input.Comments);
    const currentIsInterAgent = isInterAgentEnvelopeObject(currentEnv);
    const scope = GetActiveInterAgentRequestScope();
    const isDirectClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
    const isOwnerOrSystem = IsOwnerOrSystemUser(input.ContextCurrentUser);

    if (!input.IsSaved) {
        if (!currentIsInterAgent) {
            return;
        }
        if (isDirectClientCrud || (!scope && !isOwnerOrSystem)) {
            refuse('Inter-agent coordination envelopes cannot be authored directly by clients; use Send Inter-Agent Request.');
            return;
        }
        const envTargetUserId = typeof currentEnv?.['targetUserID'] === 'string' ? currentEnv['targetUserID'].trim() : '';
        if (envTargetUserId && (!input.RequestForUserID || !UUIDsEqual(envTargetUserId, input.RequestForUserID))) {
            refuse('Inter-agent coordination envelope targetUserID must match RequestForUserID.');
            return;
        }
        if (scope) {
            if (!input.RequestForUserID || !UUIDsEqual(scope.TargetUserID, input.RequestForUserID)) {
                refuse('Inter-agent coordination request RequestForUserID does not match the authorized server scope.');
                return;
            }
            const envSenderUserId = typeof currentEnv?.['senderUserID'] === 'string' ? currentEnv['senderUserID'].trim() : '';
            if (envSenderUserId && !UUIDsEqual(envSenderUserId, scope.SenderUserID)) {
                refuse('Inter-agent coordination envelope senderUserID does not match the server-verified sender.');
                return;
            }
        }
        return;
    }

    if (!input.CommentsDirty) {
        return;
    }
    const storedEnv = parseInterAgentCommentsEnvelope(input.OldComments);
    const storedIsInterAgent = isInterAgentEnvelopeObject(storedEnv);
    if (!storedIsInterAgent && !currentIsInterAgent) {
        return;
    }
    if (isDirectClientCrud || !isOwnerOrSystem) {
        refuse('Inter-agent coordination envelopes in Comments are server-managed and cannot be injected or modified by clients.');
    }
}
