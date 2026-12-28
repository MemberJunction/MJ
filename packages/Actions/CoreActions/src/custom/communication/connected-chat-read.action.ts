import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { GetSafeActiveExecutingAgentID } from '../ai/chief-of-staff-approval-helper';
import {
    ConnectedChatService,
    type ConnectedChatCallContext,
    type ConnectedChatServiceOptions,
} from './connected-chat.service';

const FORBIDDEN_CHAT_CREDENTIAL_PARAMS = new Set<string>([
    'accesstoken',
    'delegatedaccesstoken',
    'refreshtoken',
    'authorization',
    'credentials',
    'clientsecret',
    'clientid',
    'userid',
    'owneruserid',
]);

function checkNoForbiddenParams(params: RunActionParams): ActionResultSimple | null {
    for (const p of params.Params) {
        const norm = p.Name.trim().toLowerCase();
        if (!FORBIDDEN_CHAT_CREDENTIAL_PARAMS.has(norm)) {
            continue;
        }
        const hasVal = p.Value != null && (typeof p.Value !== 'string' || p.Value.trim().length > 0);
        if (hasVal) {
            return {
                Success: false,
                ResultCode: 'FORBIDDEN_PARAMETER_OVERRIDE',
                Message: `Parameter '${p.Name}' is forbidden because connected chat actions run strictly under the authenticated caller's own connected account.`,
            };
        }
    }
    return null;
}

function readOptionalStringParam(params: RunActionParams, name: string): string | null {
    const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!match || match.Value === null || match.Value === undefined) {
        return null;
    }
    const trimmed = String(match.Value).trim();
    return trimmed.length > 0 ? trimmed : null;
}

function readOptionalBooleanParam(params: RunActionParams, name: string): boolean | undefined {
    const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!match || match.Value === null || match.Value === undefined) {
        return undefined;
    }
    if (typeof match.Value === 'boolean') {
        return match.Value;
    }
    const lower = String(match.Value).trim().toLowerCase();
    if (lower.length === 0) {
        return undefined;
    }
    return lower === 'true' || lower === '1' || lower === 'yes';
}

function readOptionalNumberParam(params: RunActionParams, name: string): number | null {
    const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!match || match.Value === null || match.Value === undefined || match.Value === '') {
        return null;
    }
    const parsed = Number(match.Value);
    return Number.isFinite(parsed) ? parsed : null;
}

function resolveCallContext(params: RunActionParams): ConnectedChatCallContext {
    const ctx = params.Context as { AgentID?: unknown; ApplicationID?: unknown } | undefined;
    const contextAgentId =
        typeof ctx?.AgentID === 'string' && ctx.AgentID.trim().length > 0 ? ctx.AgentID.trim() : null;
    const activeAgentId = GetSafeActiveExecutingAgentID() ?? contextAgentId;
    const trustedAppId =
        typeof ctx?.ApplicationID === 'string' && ctx.ApplicationID.trim().length > 0
            ? ctx.ApplicationID.trim()
            : null;
    return {
        ContextUser: params.ContextUser,
        AgentId: activeAgentId,
        ApplicationId: trustedAppId,
        MetadataProvider: params.Provider,
    };
}

/**
 * Thin core Action wrapper (`List My Connected Chat Channels`) listing channels/spaces
 * (and optionally DMs when opted in) across the calling user's connected Microsoft Teams,
 * Slack, and/or Google Chat accounts strictly under `params.ContextUser`.
 */
@RegisterClass(BaseAction, 'List My Connected Chat Channels')
export class ListConnectedChatChannelsAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    private readonly serviceOptions?: ConnectedChatServiceOptions;

    constructor(serviceOptions?: ConnectedChatServiceOptions) {
        super();
        this.serviceOptions = serviceOptions;
    }

    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const forbidden = checkNoForbiddenParams(params);
        if (forbidden) {
            return forbidden;
        }
        if (!params.ContextUser || !params.ContextUser.ID?.trim()) {
            return {
                Success: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: 'An authenticated ContextUser is required to list connected chat channels.',
            };
        }

        const provider = readOptionalStringParam(params, 'Provider');
        const includeDMs = readOptionalBooleanParam(params, 'IncludeDirectMessages');
        const service = new ConnectedChatService(this.serviceOptions);
        const result = await service.ListChannels(resolveCallContext(params), {
            Provider: provider,
            IncludeDirectMessages: includeDMs,
        });

        const outputParams: ActionParam[] = [
            { Name: 'Channels', Value: result.Channels, Type: 'Output' },
            { Name: 'ChannelCount', Value: result.Channels.length, Type: 'Output' },
            { Name: 'ConnectedProviders', Value: result.ConnectedProviders, Type: 'Output' },
            { Name: 'Warnings', Value: result.Warnings, Type: 'Output' },
        ];
        if (result.ActionableCommand) {
            outputParams.push({
                Name: 'ActionableCommandJSON',
                Value: JSON.stringify(result.ActionableCommand),
                Type: 'Output',
            });
        }

        return {
            Success: result.Success,
            ResultCode: result.ResultCode,
            Message: result.Message,
            Params: outputParams,
        };
    }
}

/**
 * Thin core Action wrapper (`Read Connected Chat Messages`) reading recent messages or thread
 * replies from a Microsoft Teams, Slack, or Google Chat channel/space strictly under the calling
 * user's own connected account token, enforcing work-surface exclusions, DM opt-in gating, bounded
 * limits, linear-time prompt-injection sanitization, and `<untrusted_external_data>` wrapping.
 */
@RegisterClass(BaseAction, 'Read Connected Chat Messages')
export class ReadConnectedChatMessagesAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    private readonly serviceOptions?: ConnectedChatServiceOptions;

    constructor(serviceOptions?: ConnectedChatServiceOptions) {
        super();
        this.serviceOptions = serviceOptions;
    }

    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const forbidden = checkNoForbiddenParams(params);
        if (forbidden) {
            return forbidden;
        }
        if (!params.ContextUser || !params.ContextUser.ID?.trim()) {
            return {
                Success: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: 'An authenticated ContextUser is required to read connected chat messages.',
            };
        }

        const provider = readOptionalStringParam(params, 'Provider');
        const channelId = readOptionalStringParam(params, 'ChannelID');
        if (!provider || !channelId) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'Both Provider (teams, slack, or googlechat) and ChannelID are required.',
            };
        }

        const threadId = readOptionalStringParam(params, 'ThreadID');
        const limit = readOptionalNumberParam(params, 'Limit');
        const service = new ConnectedChatService(this.serviceOptions);
        const result = await service.ReadMessages(resolveCallContext(params), {
            Provider: provider,
            ChannelID: channelId,
            ThreadID: threadId,
            Limit: limit,
        });

        const outputParams: ActionParam[] = [
            { Name: 'Provider', Value: result.Provider, Type: 'Output' },
            { Name: 'ChannelID', Value: result.ChannelID, Type: 'Output' },
            { Name: 'Messages', Value: result.Messages, Type: 'Output' },
            { Name: 'MessageCount', Value: result.Messages.length, Type: 'Output' },
            { Name: 'UntrustedContentEnvelope', Value: result.UntrustedContentEnvelope, Type: 'Output' },
        ];
        if (result.ActionableCommand) {
            outputParams.push({
                Name: 'ActionableCommandJSON',
                Value: JSON.stringify(result.ActionableCommand),
                Type: 'Output',
            });
        }

        return {
            Success: result.Success,
            ResultCode: result.ResultCode,
            Message: result.Message,
            Params: outputParams,
        };
    }
}
