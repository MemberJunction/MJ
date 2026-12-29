/**
 * @fileoverview Deterministic Path B interceptor for connected-account action failures.
 *
 * When an action fails with `AGENT_NOT_BOUND`, `INSUFFICIENT_PROVIDER_SCOPES`,
 * `TOKEN_EXPIRED_REAUTH_REQUIRED`, `ACCOUNT_NOT_CONNECTED`, or a structured binding denial
 * (`PolicyField === 'ConnectedAccountBinding'`), this helper queues a `request:binding`
 * actionable command automatically when `enableBindingRequests === true` on the executing agent
 * (falling back to `open:resource` when binding requests are disabled).
 *
 * Never queues a binding request for org/governance policy blocks (`CommunicationProviderPolicy`,
 * `ConnectedAccountAccess`, or non-binding `CHANNEL_POLICY_BLOCKED`).
 *
 * @module @memberjunction/ai-agents
 */

import type { ActionResult } from '@memberjunction/actions-base';
import {
    IsRequestBindingCommand,
    type ActionableCommand,
    BindingRequestStateHint,
    ExecuteAgentParams,
    OpenResourceCommand,
    RequestBindingCommand,
} from '@memberjunction/ai-core-plus';
import type { AgentRunContext } from '../helpers/AgentRunContext';
import {
    IsBindingRequestsEnabledForAgent,
    SanitizeBindingRequestScopes,
} from './request-binding-command-handler';

const BINDING_REMEDIATION_CODES: ReadonlySet<string> = new Set([
    'AGENT_NOT_BOUND',
    'INSUFFICIENT_PROVIDER_SCOPES',
    'TOKEN_EXPIRED_REAUTH_REQUIRED',
    'ACCOUNT_NOT_CONNECTED',
]);

interface ParsedStructuredErrorShape {
    Code?: string;
    Message?: string;
    UserActionMessage?: string;
    ProviderSlug?: string;
    AccountTypeCode?: string;
    ConnectedAccountID?: string;
    MissingScopes?: string[];
    RequiredScopes?: string[];
    RemediationKind?: string;
    PolicyField?: string;
}

function readOutputParamString(result: ActionResult, name: string): string | null {
    const param = result.Params?.find(
        (p) => p.Name?.trim().toLowerCase() === name.toLowerCase()
    );
    if (!param || param.Value === null || param.Value === undefined) {
        return null;
    }
    return typeof param.Value === 'string' ? param.Value : JSON.stringify(param.Value);
}

function parseJsonSafe<T>(raw: string | null): T | null {
    if (!raw || !raw.trim()) {
        return null;
    }
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

function mapCodeToStateHint(
    code: string,
    remediationKind?: string,
    policyField?: string
): BindingRequestStateHint | undefined {
    if (code === 'AGENT_NOT_BOUND' || policyField === 'ConnectedAccountBinding') {
        return 'ready_to_bind';
    }
    if (code === 'INSUFFICIENT_PROVIDER_SCOPES' || remediationKind === 'oauth_incremental_consent') {
        return 'expand_scopes';
    }
    if (code === 'TOKEN_EXPIRED_REAUTH_REQUIRED' || remediationKind === 'reauthenticate_account') {
        return 'reconnect_required';
    }
    if (code === 'ACCOUNT_NOT_CONNECTED' || remediationKind === 'connect_account') {
        return 'connect_and_bind';
    }
    return undefined;
}

function buildFallbackOpenConnectedAccountsCommand(
    agentId: string | undefined,
    provider: string
): OpenResourceCommand {
    return {
        type: 'open:resource',
        label: `Configure ${provider} in Connected Accounts`,
        icon: 'fa-solid fa-plug',
        resourceType: 'NavItem',
        resourceId: 'Connected Accounts',
        ...(agentId ? { parameters: { agentId, provider } } : {}),
    };
}

function extractRequestBindingFromFailure(
    params: ExecuteAgentParams,
    result: ActionResult
): { Command: RequestBindingCommand; IsBindingOnlyDenial: boolean } | null {
    const resultCode = (result.ResultCode ?? '').trim();
    const structuredError = parseJsonSafe<ParsedStructuredErrorShape>(
        readOutputParamString(result, 'StructuredErrorJSON')
    );
    const rawCommand = parseJsonSafe<Record<string, unknown>>(
        readOutputParamString(result, 'ActionableCommandJSON')
    );

    // Never emit binding request cards for org/governance policy blocks
    if (
        structuredError?.Code === 'CHANNEL_POLICY_BLOCKED' &&
        structuredError.PolicyField !== 'ConnectedAccountBinding'
    ) {
        return null;
    }
    if (
        structuredError?.PolicyField === 'CommunicationProviderPolicy' ||
        structuredError?.PolicyField === 'ConnectedAccountAccess'
    ) {
        return null;
    }

    const effectiveCode = structuredError?.Code?.trim() || resultCode;
    const isBindingOnlyDenial =
        effectiveCode === 'AGENT_NOT_BOUND' ||
        structuredError?.PolicyField === 'ConnectedAccountBinding';

    // 1. Already a request:binding command from the action
    if (rawCommand && rawCommand['type'] === 'request:binding' && typeof rawCommand['provider'] === 'string') {
        const cmd: RequestBindingCommand = {
            type: 'request:binding',
            label:
                typeof rawCommand['label'] === 'string' && rawCommand['label'].trim()
                    ? rawCommand['label'].trim()
                    : `Allow ${params.agent.Name} to access ${rawCommand['provider']}`,
            provider: rawCommand['provider'].trim(),
            requiredScopes: SanitizeBindingRequestScopes(rawCommand['requiredScopes']),
            reason:
                typeof rawCommand['reason'] === 'string'
                    ? rawCommand['reason']
                    : structuredError?.UserActionMessage ?? structuredError?.Message,
            connectedAccountId:
                typeof rawCommand['connectedAccountId'] === 'string'
                    ? rawCommand['connectedAccountId']
                    : structuredError?.ConnectedAccountID,
            principalType: 'agent',
            principalId: params.agent.ID,
            detectedStateHint:
                (rawCommand['detectedStateHint'] as BindingRequestStateHint | undefined) ??
                mapCodeToStateHint(effectiveCode, structuredError?.RemediationKind, structuredError?.PolicyField),
            onSuccessPrompt:
                typeof rawCommand['onSuccessPrompt'] === 'string'
                    ? rawCommand['onSuccessPrompt']
                    : undefined,
            origin: 'tool_error',
        };
        return { Command: cmd, IsBindingOnlyDenial: isBindingOnlyDenial };
    }

    // 2. Upgrade invoke:handler ('connected-accounts:oauth-consent') or synthesize from StructuredError/ResultCode
    const isOAuthConsentHandler =
        rawCommand &&
        rawCommand['type'] === 'invoke:handler' &&
        rawCommand['handler'] === 'connected-accounts:oauth-consent';

    if (!isOAuthConsentHandler && !BINDING_REMEDIATION_CODES.has(effectiveCode) && !isBindingOnlyDenial) {
        return null;
    }

    const handlerParams =
        rawCommand && typeof rawCommand['params'] === 'object' && rawCommand['params'] !== null
            ? (rawCommand['params'] as Record<string, unknown>)
            : undefined;

    const provider =
        (typeof handlerParams?.['accountTypeCode'] === 'string' && handlerParams['accountTypeCode'].trim()) ||
        structuredError?.AccountTypeCode?.trim() ||
        structuredError?.ProviderSlug?.trim() ||
        '';
    if (!provider) {
        return null;
    }

    const scopes = SanitizeBindingRequestScopes(
        handlerParams?.['requestedScopes'] ??
            structuredError?.MissingScopes ??
            structuredError?.RequiredScopes ??
            []
    );

    const stateHint = mapCodeToStateHint(
        effectiveCode,
        typeof handlerParams?.['remediationKind'] === 'string'
            ? handlerParams['remediationKind']
            : structuredError?.RemediationKind,
        structuredError?.PolicyField
    );

    const onSuccessPrompt =
        typeof rawCommand?.['onSuccessPrompt'] === 'string' && rawCommand['onSuccessPrompt'].trim()
            ? rawCommand['onSuccessPrompt'].trim()
            : `Access to ${provider} is ready — please retry the action now.`;

    const cmd: RequestBindingCommand = {
        type: 'request:binding',
        label:
            typeof rawCommand?.['label'] === 'string' && rawCommand['label'].trim()
                ? rawCommand['label'].trim()
                : `Allow ${params.agent.Name} to access ${provider}`,
        provider,
        requiredScopes: scopes,
        reason: structuredError?.UserActionMessage ?? structuredError?.Message ?? result.Message,
        ...(structuredError?.ConnectedAccountID
            ? { connectedAccountId: structuredError.ConnectedAccountID }
            : {}),
        principalType: 'agent',
        principalId: params.agent.ID,
        ...(stateHint ? { detectedStateHint: stateHint } : {}),
        onSuccessPrompt,
        origin: 'tool_error',
    };

    return { Command: cmd, IsBindingOnlyDenial: isBindingOnlyDenial };
}

/**
 * Deterministic Path B hook called immediately after each action dispatch.
 *
 * - On failure: queues a `request:binding` command (when `enableBindingRequests === true`),
 *   or falls back to `open:resource` for `AGENT_NOT_BOUND` when binding requests are disabled.
 * - On success: prunes any superseded `origin: 'tool_error'` `request:binding` commands for
 *   the same provider so transient failures solved later in the same run never show stale cards.
 */
export function RecordDeterministicBindingRequestFromAction(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    result: ActionResult
): void {
    if (!Array.isArray(ctx.QueuedActionableCommands)) {
        ctx.QueuedActionableCommands = [];
    }

    if (result.Success) {
        // Prune superseded tool_error binding requests when a retry for the same provider succeeds
        const providerParam =
            readOutputParamString(result, 'AccountTypeCode') ??
            readOutputParamString(result, 'Provider');
        if (providerParam && ctx.QueuedActionableCommands.length > 0) {
            const norm = providerParam.trim().toLowerCase();
            ctx.QueuedActionableCommands = ctx.QueuedActionableCommands.filter(
                (cmd) =>
                    !(
                        IsRequestBindingCommand(cmd) &&
                        cmd.origin === 'tool_error' &&
                        cmd.provider.trim().toLowerCase() === norm
                    )
            );
        }
        return;
    }

    const extracted = extractRequestBindingFromFailure(params, result);
    if (!extracted) {
        return;
    }

    const bindingRequestsEnabled = IsBindingRequestsEnabledForAgent(params.agent, params.data);
    if (bindingRequestsEnabled) {
        ctx.QueuedActionableCommands.push(extracted.Command);
        return;
    }

    // Fallback when binding requests are disabled for this agent: preserve existing open:resource
    // behavior for AGENT_NOT_BOUND so users still get a navigation button.
    if (extracted.IsBindingOnlyDenial) {
        const fallback: ActionableCommand = buildFallbackOpenConnectedAccountsCommand(
            params.agent?.ID,
            extracted.Command.provider
        );
        ctx.QueuedActionableCommands.push(fallback);
    }
}
