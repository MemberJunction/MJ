/**
 * @fileoverview Built-in server plugin handler for `request:binding` actionable commands.
 *
 * Enforces:
 * - Fail-closed `enableBindingRequests` opt-in gate (default OFF; ON for Chief of Staff / Pepper & Sage).
 * - Anti-spoofing principal verification: ignores LLM-supplied `principalName`, defaults `principalId`
 *   to the executing agent's ID, resolves trusted display names from MJ metadata, and stamps
 *   `isCrossPrincipalRequest: true` + `requestingAgentName` whenever targeting another principal.
 * - Fail-closed OAuth scope sanitization (strips wildcards, prototype keys, oversized/malformed tokens).
 * - Deduplication & scope unioning by `(provider, principalType, principalId)`.
 * - Headless `HandleHeadless()` persistence via `BaseEntity.Save()` under `context.ContextUser`.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    BindingRequestStateHint,
    MJAIAgentEntityExtended,
    RequestBindingCommand,
} from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    Metadata,
    RunView,
    type IMetadataProvider,
} from '@memberjunction/core';
import type { MJUserConnectedAccountBindingEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { SafeResolveEffectiveAgentProperties } from '../helpers/AgentHelperResolver';
import {
    BaseServerActionableCommandHandler,
    type HeadlessActionableCommandResult,
    type ServerActionableCommandHeadlessContext,
    type ServerActionableCommandPromptContext,
    type ServerActionableCommandSanitizeContext,
} from './base-actionable-command-server-handler';

/** Maximum character length for a `request:binding` headline label. */
export const MAX_BINDING_REQUEST_LABEL_LENGTH = 120; // Keeps card headers & fallback buttons concise
/** Maximum character length for a `request:binding` plain-text rationale. */
export const MAX_BINDING_REQUEST_REASON_LENGTH = 240; // Caps LLM-supplied reason copy against prompt-injection walls
/** Maximum character length for an `onSuccessPrompt` follow-up cue. */
export const MAX_BINDING_REQUEST_FOLLOWUP_LENGTH = 400; // Caps auto-filled follow-up message length
/** Maximum number of explicit OAuth scopes per binding request (parity with backend). */
export const MAX_BINDING_REQUEST_SCOPES = 100; // Matches backend MAX_BINDING_SCOPES limit
/** Maximum single OAuth scope token length (parity with backend). */
export const MAX_BINDING_REQUEST_SCOPE_TOKEN_LENGTH = 255; // Matches backend MAX_SCOPE_TOKEN_LENGTH limit

const FORBIDDEN_SCOPE_KEYS: ReadonlySet<string> = new Set([
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'toLocaleString',
    'isPrototypeOf',
    'propertyIsEnumerable',
]);

const VALID_STATE_HINTS: ReadonlySet<BindingRequestStateHint> = new Set([
    'ready_to_bind',
    'expand_scopes',
    'reconnect_required',
    'connect_and_bind',
    'org_disabled',
]);

function parseAgentPromptParamsJson(raw: string | null | undefined): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'string' || !raw.trim()) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        // Ignore malformed JSON — fail closed
    }
    return null;
}

/**
 * Resolves whether `enableBindingRequests` is explicitly enabled (`=== true`) for an agent run.
 * Checks runtime override `runData.__agentTypePromptParams.enableBindingRequests` first, then
 * the agent's effective `AgentTypePromptParams` (including `BaseAgentID` inheritance for derived
 * personal agents such as Pepper). Defaults strictly to `false` (fail-closed).
 */
export function IsBindingRequestsEnabledForAgent(
    agent: MJAIAgentEntityExtended | null | undefined,
    runData?: Record<string, unknown> | null
): boolean {
    const runtimeParams = runData?.['__agentTypePromptParams'];
    if (runtimeParams && typeof runtimeParams === 'object' && !Array.isArray(runtimeParams)) {
        const record = runtimeParams as Record<string, unknown>;
        if (Object.prototype.hasOwnProperty.call(record, 'enableBindingRequests')) {
            return record['enableBindingRequests'] === true;
        }
    }

    if (!agent) {
        return false;
    }

    const effective = SafeResolveEffectiveAgentProperties(agent);
    const effectiveParams = parseAgentPromptParamsJson(effective?.AgentTypePromptParams);
    if (effectiveParams && Object.prototype.hasOwnProperty.call(effectiveParams, 'enableBindingRequests')) {
        return effectiveParams['enableBindingRequests'] === true;
    }

    const ownParams = parseAgentPromptParamsJson(agent.AgentTypePromptParams);
    return ownParams?.['enableBindingRequests'] === true;
}

function sanitizePlainText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const stripped = value
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    if (!stripped) {
        return undefined;
    }
    return stripped.length > maxLength ? stripped.slice(0, maxLength).trimEnd() : stripped;
}

function isSafeScopeToken(token: string): boolean {
    if (
        !token ||
        token.length > MAX_BINDING_REQUEST_SCOPE_TOKEN_LENGTH ||
        token === '*' ||
        /[\s,*]/.test(token) ||
        FORBIDDEN_SCOPE_KEYS.has(token)
    ) {
        return false;
    }
    return true;
}

/** Filters and deduplicates OAuth scopes fail-closed. */
export function SanitizeBindingRequestScopes(rawScopes: unknown): string[] {
    if (!Array.isArray(rawScopes)) {
        return [];
    }
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const item of rawScopes) {
        if (typeof item !== 'string') {
            continue;
        }
        const trimmed = item.trim();
        if (!isSafeScopeToken(trimmed)) {
            continue;
        }
        const lower = trimmed.toLowerCase();
        if (!seen.has(lower) && clean.length < MAX_BINDING_REQUEST_SCOPES) {
            seen.add(lower);
            clean.push(trimmed);
        }
    }
    return clean;
}

function resolveTrustedPrincipalName(
    principalType: 'agent' | 'application',
    principalId: string | undefined,
    executingAgent: MJAIAgentEntityExtended | null | undefined,
    metadataProvider?: IMetadataProvider | null
): string | undefined {
    if (principalType === 'agent') {
        if (executingAgent && (!principalId || UUIDsEqual(principalId, executingAgent.ID))) {
            return executingAgent.Name?.trim() || undefined;
        }
        if (principalId) {
            const matched = AIEngineBase.Instance.Agents?.find((a) => UUIDsEqual(a.ID, principalId));
            if (matched?.Name) {
                return matched.Name.trim();
            }
        }
        return undefined;
    }

    if (principalId) {
        const md = metadataProvider ?? Metadata.Provider;
        const app = md?.Applications?.find((a) => UUIDsEqual(a.ID, principalId));
        if (app?.Name) {
            return app.Name.trim();
        }
    }
    return undefined;
}

/**
 * Pure helper sanitizing, anti-spoofing, and deduplicating `request:binding` commands.
 * Exported so both {@link RequestBindingCommandHandler} and unit tests can invoke it directly.
 */
export function SanitizeAndDeduplicateBindingRequestCommands(
    commands: readonly RequestBindingCommand[],
    context: ServerActionableCommandSanitizeContext
): RequestBindingCommand[] {
    if (!IsBindingRequestsEnabledForAgent(context.Agent, context.RunData)) {
        return [];
    }

    const byKey = new Map<string, RequestBindingCommand>();
    const keyOrder: string[] = [];

    for (const raw of commands) {
        if (!raw || raw.type !== 'request:binding') {
            continue;
        }
        const provider = sanitizePlainText(raw.provider, 80);
        if (!provider) {
            continue;
        }

        const principalType: 'agent' | 'application' =
            raw.principalType === 'application' ? 'application' : 'agent';

        const requestedPrincipalId = sanitizePlainText(raw.principalId, 128);
        const executingAgentId = context.Agent?.ID?.trim();
        const effectivePrincipalId =
            principalType === 'agent'
                ? requestedPrincipalId || executingAgentId
                : requestedPrincipalId;

        const isCrossPrincipal =
            principalType === 'application' ||
            Boolean(
                executingAgentId &&
                    effectivePrincipalId &&
                    !UUIDsEqual(effectivePrincipalId, executingAgentId)
            );

        // Anti-spoofing: ALWAYS resolve principalName from trusted MJ metadata, NEVER trust raw LLM principalName
        const trustedPrincipalName = resolveTrustedPrincipalName(
            principalType,
            effectivePrincipalId,
            context.Agent,
            context.MetadataProvider
        );

        const cleanScopes = SanitizeBindingRequestScopes(raw.requiredScopes);
        const cleanReason = sanitizePlainText(raw.reason, MAX_BINDING_REQUEST_REASON_LENGTH);
        const cleanFollowUp = sanitizePlainText(
            raw.onSuccessPrompt,
            MAX_BINDING_REQUEST_FOLLOWUP_LENGTH
        );
        const defaultLabel = trustedPrincipalName
            ? `Allow ${trustedPrincipalName} to access ${provider}`
            : `Connect ${provider}`;
        const cleanLabel =
            sanitizePlainText(raw.label, MAX_BINDING_REQUEST_LABEL_LENGTH) || defaultLabel;
        const cleanAccountId = sanitizePlainText(raw.connectedAccountId, 128);
        const cleanHint =
            raw.detectedStateHint && VALID_STATE_HINTS.has(raw.detectedStateHint)
                ? raw.detectedStateHint
                : undefined;
        const cleanOrigin: 'agent' | 'tool_error' =
            raw.origin === 'tool_error' ? 'tool_error' : 'agent';

        const sanitized: RequestBindingCommand = {
            type: 'request:binding',
            label: cleanLabel,
            provider,
            requiredScopes: cleanScopes,
            principalType,
            ...(effectivePrincipalId ? { principalId: effectivePrincipalId } : {}),
            ...(trustedPrincipalName ? { principalName: trustedPrincipalName } : {}),
            ...(cleanReason ? { reason: cleanReason } : {}),
            ...(cleanAccountId ? { connectedAccountId: cleanAccountId } : {}),
            ...(cleanHint ? { detectedStateHint: cleanHint } : {}),
            ...(cleanFollowUp ? { onSuccessPrompt: cleanFollowUp } : {}),
            origin: cleanOrigin,
            ...(isCrossPrincipal
                ? {
                      isCrossPrincipalRequest: true,
                      requestingAgentName: context.Agent?.Name?.trim() || 'Agent',
                  }
                : {}),
        };

        const dedupKey = `${provider.toLowerCase()}|${principalType}|${(effectivePrincipalId ?? '').toLowerCase()}`;
        const existing = byKey.get(dedupKey);
        if (!existing) {
            byKey.set(dedupKey, sanitized);
            keyOrder.push(dedupKey);
        } else {
            // Merge duplicate requests for the same (provider, principal) into one unified card
            const mergedScopes = SanitizeBindingRequestScopes([
                ...existing.requiredScopes,
                ...sanitized.requiredScopes,
            ]);
            const preferIncomingText = existing.origin === 'tool_error' && sanitized.origin === 'agent';
            byKey.set(dedupKey, {
                ...existing,
                requiredScopes: mergedScopes,
                label: preferIncomingText ? sanitized.label : existing.label,
                reason: preferIncomingText
                    ? sanitized.reason ?? existing.reason
                    : existing.reason ?? sanitized.reason,
                connectedAccountId: existing.connectedAccountId ?? sanitized.connectedAccountId,
                detectedStateHint: existing.detectedStateHint ?? sanitized.detectedStateHint,
                onSuccessPrompt: preferIncomingText
                    ? sanitized.onSuccessPrompt ?? existing.onSuccessPrompt
                    : existing.onSuccessPrompt ?? sanitized.onSuccessPrompt,
                origin:
                    existing.origin === 'agent' || sanitized.origin === 'agent'
                        ? 'agent'
                        : 'tool_error',
            });
        }
    }

    return keyOrder.map((k) => byKey.get(k)!);
}

/**
 * Built-in server handler registered for `'request:binding'` actionable commands.
 */
@RegisterClass(BaseServerActionableCommandHandler, 'request:binding')
export class RequestBindingCommandHandler extends BaseServerActionableCommandHandler<RequestBindingCommand> {
    public override Sanitize(
        commands: readonly RequestBindingCommand[],
        context: ServerActionableCommandSanitizeContext
    ): RequestBindingCommand[] {
        return SanitizeAndDeduplicateBindingRequestCommands(commands, context);
    }

    public override GetPromptInstructions(
        context: ServerActionableCommandPromptContext
    ): string | null {
        const enabled = context.PromptParams?.['enableBindingRequests'] === true;
        if (!enabled) {
            return null;
        }
        return [
            'When you need connected-account access (such as Microsoft 365, Google, or Slack) and lack an active binding or required OAuth scopes, emit a `request:binding` actionable command with the least-privilege `requiredScopes` and a concise plain-text `reason` instead of directing the user to Settings manually.',
        ].join('\n');
    }

    public override async HandleHeadless(
        command: RequestBindingCommand,
        responsePayload: Record<string, unknown>,
        context: ServerActionableCommandHeadlessContext
    ): Promise<HeadlessActionableCommandResult> {
        const action = typeof responsePayload['action'] === 'string' ? responsePayload['action'].trim() : 'approve';
        if (action === 'decline' || action === 'cancel') {
            return { Success: true, Message: 'Binding request declined by caller.' };
        }

        const connectedAccountId =
            typeof responsePayload['connectedAccountId'] === 'string'
                ? responsePayload['connectedAccountId'].trim()
                : command.connectedAccountId?.trim() ?? '';
        const principalId = command.principalId?.trim() ?? '';
        const principalType = command.principalType ?? 'agent';

        if (!connectedAccountId || !principalId) {
            return {
                Success: false,
                Message: 'Headless binding approval requires connectedAccountId and principalId.',
            };
        }

        const requestedScopes = Array.isArray(responsePayload['allowedScopes'])
            ? SanitizeBindingRequestScopes(responsePayload['allowedScopes'])
            : SanitizeBindingRequestScopes(command.requiredScopes);

        const md = context.MetadataProvider ?? Metadata.Provider;
        const targetEntityName = principalType === 'application' ? 'MJ: Applications' : 'MJ: AI Agents';
        const targetEntityInfo = md.EntityByName(targetEntityName);
        if (!targetEntityInfo) {
            return {
                Success: false,
                Message: `Target entity metadata "${targetEntityName}" not found.`,
            };
        }

        const rv = RunView.FromMetadataProvider(md);
        const existingResult = await rv.RunView<MJUserConnectedAccountBindingEntity>(
            {
                EntityName: 'MJ: User Connected Account Bindings',
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}' AND UserID='${EscapeSQLString(context.ContextUser.ID)}' AND TargetEntityID='${EscapeSQLString(targetEntityInfo.ID)}' AND TargetRecordID='${EscapeSQLString(principalId)}'`,
                ResultType: 'entity_object',
            },
            context.ContextUser
        );
        if (!existingResult.Success) {
            return {
                Success: false,
                Message: existingResult.ErrorMessage || 'Failed to inspect existing connected account bindings.',
            };
        }

        let binding = existingResult.Results[0];
        if (!binding) {
            binding = await md.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                'MJ: User Connected Account Bindings',
                context.ContextUser
            );
            binding.UserConnectedAccountID = connectedAccountId;
            binding.UserID = context.ContextUser.ID;
            binding.TargetEntityID = targetEntityInfo.ID;
            binding.TargetRecordID = principalId;
        }
        binding.IsEnabled = responsePayload['isEnabled'] === false ? false : true;
        if (requestedScopes.length > 0) {
            binding.AllowedScopesJSON = JSON.stringify(requestedScopes);
        }

        const saved = await binding.Save();
        if (!saved) {
            return {
                Success: false,
                Message: binding.LatestResult?.CompleteMessage ?? 'Failed to save connected account binding.',
            };
        }

        return {
            Success: true,
            Message: 'Connected account binding saved.',
            Data: {
                bindingId: binding.ID,
                connectedAccountId,
                principalId,
                principalType,
                allowedScopes: requestedScopes,
                isEnabled: binding.IsEnabled,
            },
        };
    }
}

/** Tree-shaking guard ensuring {@link RequestBindingCommandHandler} stays registered. */
export function LoadRequestBindingCommandHandler(): void {
    // Intentionally empty: referencing this function retains @RegisterClass registration.
}
