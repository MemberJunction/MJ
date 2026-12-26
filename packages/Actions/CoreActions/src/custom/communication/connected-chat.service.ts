import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import {
    ExpandWorkSurfaceChannelMatchKeys,
    IsDirectMessageChannelId,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkSurfaceTypeEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import {
    AssertTrustedHttpsUrl,
    EscapeUntrustedDataTags,
    IsSafeTeamsPathSegment,
    IsVerifiedNonDmGoogleChatSpace,
    NormalizeGoogleChatSpaceName,
    ParseTeamsChannelRef,
    ParseWorkSurfaceExclusionRules,
    ParseWorkSurfaceSelectedChannels,
    SanitizeWorkSurfaceErrorMessage,
    StripHtmlTagsLinear,
    WrapUntrustedExternalData,
} from '@memberjunction/ai-agents';
import { type ActionableCommand } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BuildInvokeOAuthConsentCommand,
    BuildOpenConnectedAccountsCommand,
} from '../ai/communication-structured-error.helper';
import {
    DefaultUserDelegatedOAuthTokenResolver,
    InspectDelegatedAccountScopes,
    RedactOAuthSecrets,
    type DelegatedOAuthResolutionDecision,
    type DelegatedOAuthResolveOptions,
    type UserDelegatedOAuthToken,
} from '../ai/user-delegated-oauth-resolver';

/** Supported on-demand connected chat providers. */
export type ConnectedChatProvider = 'teams' | 'slack' | 'googlechat';

/** Normalized channel/space/DM kind returned by `List My Connected Chat Channels`. */
export type ConnectedChatChannelKind = 'channel' | 'space' | 'dm' | 'group_dm';

/** Normalized channel/space metadata returned across Teams, Slack, and Google Chat. */
export interface ConnectedChatChannel {
    Provider: ConnectedChatProvider;
    ChannelID: string;
    Name: string;
    Kind: ConnectedChatChannelKind;
    IsOptedIn: boolean;
    MemberCount?: number | null;
}

/** Normalized, sanitized chat message returned by `Read Connected Chat Messages`. */
export interface ConnectedChatMessage {
    Provider: ConnectedChatProvider;
    ChannelID: string;
    MessageID: string;
    ThreadID: string | null;
    SenderID: string | null;
    SenderName: string | null;
    SentAt: string;
    Text: string;
    DeepLinkURL: string | null;
}

/** Result returned by `ConnectedChatService.ListChannels`. */
export interface ListConnectedChatChannelsResult {
    Success: boolean;
    ResultCode:
        | 'SUCCESS'
        | 'NOT_AUTHORIZED'
        | 'INVALID_PARAMS'
        | 'NOT_CONNECTED'
        | 'INSUFFICIENT_SCOPES'
        | 'OPERATION_FAILED';
    Message: string;
    Channels: ConnectedChatChannel[];
    ConnectedProviders: ConnectedChatProvider[];
    Warnings: string[];
    ActionableCommand?: ActionableCommand | null;
}

/** Result returned by `ConnectedChatService.ReadMessages`. */
export interface ReadConnectedChatMessagesResult {
    Success: boolean;
    ResultCode:
        | 'SUCCESS'
        | 'NOT_AUTHORIZED'
        | 'INVALID_PARAMS'
        | 'NOT_CONNECTED'
        | 'INSUFFICIENT_SCOPES'
        | 'CHANNEL_EXCLUDED'
        | 'DIRECT_MESSAGES_DISABLED'
        | 'OPERATION_FAILED';
    Message: string;
    Provider: ConnectedChatProvider | null;
    ChannelID: string | null;
    Messages: ConnectedChatMessage[];
    UntrustedContentEnvelope: string | null;
    ActionableCommand?: ActionableCommand | null;
}

/** Caller authorization and scoping context for `ConnectedChatService`. */
export interface ConnectedChatCallContext {
    ContextUser: UserInfo;
    AgentId?: string | null;
    AgentName?: string | null;
    ApplicationId?: string | null;
    MetadataProvider?: IMetadataProvider;
}

/** Minimal token resolver interface for `ConnectedChatService` (injectable for unit testing). */
export interface IConnectedChatTokenResolver {
    ResolveTokenDecisionForAccountType(
        typeIdentifier: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<DelegatedOAuthResolutionDecision>;
}

/** Minimal preference loader interface for `ConnectedChatService` (injectable for unit testing). */
export interface IConnectedChatPreferenceLoader {
    LoadPreferenceForSurface(
        surfaceCode: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ConnectedChatSurfacePreferenceState>;
}

/** Evaluated per-user work-surface preference state (loaded strictly under `contextUser`). */
export interface ConnectedChatSurfacePreferenceState {
    IncludeDirectMessages: boolean;
    SelectedChannelKeys: ReadonlySet<string>;
    ExcludedChannelKeys: ReadonlySet<string>;
    ExcludedSenders: ReadonlySet<string>;
    ExcludedDomains: ReadonlySet<string>;
}

/** Injectable dependencies for `ConnectedChatService`. */
export interface ConnectedChatServiceOptions {
    TokenResolver?: IConnectedChatTokenResolver;
    PreferenceLoader?: IConnectedChatPreferenceLoader;
    FetchFn?: typeof fetch;
}

/** Default number of recent messages returned by `Read Connected Chat Messages`. */
export const DEFAULT_CHAT_READ_LIMIT = 25;
/** Hard upper bound on messages returned per call to protect context windows and upstream rate limits. */
export const MAX_CHAT_READ_LIMIT = 100;
/** Hard upper bound on characters retained per sanitized message body. */
export const MAX_CHAT_MESSAGE_CHARS = 2000;
/** Hard upper bound on characters retained for channel/space display names in list output. */
const MAX_CHANNEL_NAME_CHARS = 200;
/** Hard upper bound on characters retained for sanitized sender IDs and display names. */
const MAX_SENDER_FIELD_CHARS = 200;
/** Hard upper bound on validated HTTPS deep-link URLs returned on messages. */
const MAX_DEEPLINK_URL_CHARS = 1000;
/** Per-request HTTP timeout (15s) for upstream Teams / Slack / Google Chat REST calls. */
const CHAT_ACTION_HTTP_TIMEOUT_MS = 15_000;
/** Maximum Teams joined teams inspected during channel listing to bound fan-out latency. */
const MAX_TEAMS_LISTED = 20;
/** Maximum channels listed per provider in a single `List My Connected Chat Channels` call. */
const MAX_CHANNELS_PER_PROVIDER = 100;
/** Maximum DM conversations listed per provider when `IncludeDirectMessages` is enabled. */
const MAX_DMS_LISTED_PER_PROVIDER = 25;
/** Microsoft Graph `/messages` maximum `$top` page size per Graph API specification. */
const MAX_GRAPH_TOP = 50;
/** Hard upper bound on sanitized upstream provider error detail characters surfaced in diagnostics. */
const MAX_PROVIDER_ERROR_DETAIL_CHARS = 240;

const MS_GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0';
const SLACK_API_BASE = 'https://slack.com/api';
const GOOGLE_CHAT_API_BASE = 'https://chat.googleapis.com/v1';
const ALL_CHAT_PROVIDERS: readonly ConnectedChatProvider[] = ['teams', 'slack', 'googlechat'];
const SAFE_SLACK_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const SAFE_SLACK_TS_RE = /^\d{1,16}(?:\.\d{1,9})?$/;
const SAFE_GOOGLE_CHAT_THREAD_RE = /^[A-Za-z0-9._/-]{1,200}$/;

function assertExpectedGraphRoute(rawUrl: string, expectedPrefix: string, expectedSegments: number): string {
    const trusted = AssertTrustedHttpsUrl(rawUrl, ['graph.microsoft.com']);
    const parsed = new URL(trusted);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (!parsed.pathname.startsWith(expectedPrefix) || segments.length !== expectedSegments) {
        throw new Error('Refusing unexpected Microsoft Graph Teams request path.');
    }
    return trusted;
}

function sanitizeHttpsDeepLinkUrl(raw: string | null | undefined): string | null {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return null;
    }
    for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code < 32 || code === 127) {
            return null;
        }
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') {
            return null;
        }
        return parsed
            .toString()
            .replace(/[()[\]<>!"'`]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
            .slice(0, MAX_DEEPLINK_URL_CHARS);
    } catch {
        return null;
    }
}

function sanitizeOptionalSenderField(raw: string | null | undefined): string | null {
    const cleaned = SanitizeConnectedChatText(raw, MAX_SENDER_FIELD_CHARS);
    return cleaned.length > 0 ? cleaned : null;
}

interface ProviderSpec {
    Provider: ConnectedChatProvider;
    AccountTypeCode: 'microsoft365' | 'slack' | 'google';
    SurfaceCode: 'TeamsChat' | 'Slack' | 'GoogleChat';
    ListRequiredScopes: readonly string[];
    ReadRequiredScopes: readonly string[];
    DisplayName: string;
}

const PROVIDER_SPECS: Readonly<Record<ConnectedChatProvider, ProviderSpec>> = {
    teams: {
        Provider: 'teams',
        AccountTypeCode: 'microsoft365',
        SurfaceCode: 'TeamsChat',
        ListRequiredScopes: ['ChannelMessage.Read.All'],
        ReadRequiredScopes: ['ChannelMessage.Read.All'],
        DisplayName: 'Microsoft Teams',
    },
    slack: {
        Provider: 'slack',
        AccountTypeCode: 'slack',
        SurfaceCode: 'Slack',
        ListRequiredScopes: ['channels:read'],
        ReadRequiredScopes: ['channels:history'],
        DisplayName: 'Slack',
    },
    googlechat: {
        Provider: 'googlechat',
        AccountTypeCode: 'google',
        SurfaceCode: 'GoogleChat',
        ListRequiredScopes: ['https://www.googleapis.com/auth/chat.spaces.readonly'],
        ReadRequiredScopes: ['https://www.googleapis.com/auth/chat.messages.readonly'],
        DisplayName: 'Google Chat',
    },
};

/** Normalizes caller-supplied provider names/aliases to `'teams' | 'slack' | 'googlechat'`, or `null` if unknown. */
export function NormalizeConnectedChatProvider(raw: string | null | undefined): ConnectedChatProvider | null {
    const compact = (raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (!compact) {
        return null;
    }
    if (
        compact === 'teams' ||
        compact === 'msteams' ||
        compact === 'microsoftteams' ||
        compact === 'teamschat' ||
        compact === 'microsoft365' ||
        compact === 'm365'
    ) {
        return 'teams';
    }
    if (compact === 'slack') {
        return 'slack';
    }
    if (compact === 'googlechat' || compact === 'gchat' || compact === 'google') {
        return 'googlechat';
    }
    return null;
}

/**
 * Clamps caller-requested `Limit` safely into `[1, MAX_CHAT_READ_LIMIT]` with `DEFAULT_CHAT_READ_LIMIT` fallback.
 */
export function ClampConnectedChatReadLimit(raw: number | null | undefined): number {
    if (raw == null || !Number.isFinite(raw)) {
        return DEFAULT_CHAT_READ_LIMIT;
    }
    return Math.min(MAX_CHAT_READ_LIMIT, Math.max(1, Math.floor(raw)));
}

/**
 * Linear-time `O(n)` prompt-injection & control-character sanitizer for untrusted external chat messages.
 * Strips HTML tags, removes ASCII control characters, escapes embedded `<untrusted_external_data>` tags,
 * and caps message length to `maxChars`.
 */
export function SanitizeConnectedChatText(
    raw: string | null | undefined,
    maxChars: number = MAX_CHAT_MESSAGE_CHARS
): string {
    if (!raw) {
        return '';
    }
    const stripped = StripHtmlTagsLinear(raw);
    let cleaned = '';
    for (let i = 0; i < stripped.length; i++) {
        const code = stripped.charCodeAt(i);
        if (code === 10 || code === 13 || code === 9) {
            cleaned += ' ';
        } else if (code >= 32 && code !== 127) {
            cleaned += stripped[i];
        }
    }
    const collapsed = cleaned.replace(/\s{2,}/g, ' ').trim();
    const escapedClose = EscapeUntrustedDataTags(collapsed);
    const escapedOpen = escapedClose.replace(/<\s*untrusted_external_data\b/gi, '&lt;untrusted_external_data');
    const boundedLimit = Math.max(1, Math.floor(maxChars));
    return escapedOpen.length > boundedLimit
        ? `${escapedOpen.slice(0, Math.max(1, boundedLimit - 3))}...`
        : escapedOpen;
}

function emptyPreferenceState(): ConnectedChatSurfacePreferenceState {
    return {
        IncludeDirectMessages: false,
        SelectedChannelKeys: new Set<string>(),
        ExcludedChannelKeys: new Set<string>(),
        ExcludedSenders: new Set<string>(),
        ExcludedDomains: new Set<string>(),
    };
}

function buildPreferenceStateFromEntity(
    pref: Pick<
        MJUserWorkSurfacePreferenceEntity,
        'IncludeDirectMessages' | 'SelectedChannelsJSON' | 'ExclusionsJSON'
    >
): ConnectedChatSurfacePreferenceState {
    const selectedKeys = new Set<string>();
    for (const ch of ParseWorkSurfaceSelectedChannels(pref.SelectedChannelsJSON)) {
        for (const key of ExpandWorkSurfaceChannelMatchKeys(ch.id)) {
            selectedKeys.add(key);
        }
    }
    const rules = ParseWorkSurfaceExclusionRules(pref.ExclusionsJSON);
    const excludedChannelKeys = new Set<string>();
    for (const rawChannel of rules.channels ?? []) {
        for (const key of ExpandWorkSurfaceChannelMatchKeys(rawChannel)) {
            excludedChannelKeys.add(key);
        }
        const trimmed = rawChannel.trim().toLowerCase();
        if (trimmed) {
            excludedChannelKeys.add(trimmed);
        }
    }
    const excludedSenders = new Set<string>(
        (rules.senders ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
    );
    const excludedDomains = new Set<string>(
        (rules.domains ?? []).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
    );
    return {
        IncludeDirectMessages: Boolean(pref.IncludeDirectMessages),
        SelectedChannelKeys: selectedKeys,
        ExcludedChannelKeys: excludedChannelKeys,
        ExcludedSenders: excludedSenders,
        ExcludedDomains: excludedDomains,
    };
}

function isChannelExcludedByPreference(
    channelId: string,
    channelName: string | undefined,
    pref: ConnectedChatSurfacePreferenceState
): boolean {
    if (pref.ExcludedChannelKeys.size === 0) {
        return false;
    }
    for (const key of ExpandWorkSurfaceChannelMatchKeys(channelId)) {
        if (pref.ExcludedChannelKeys.has(key)) {
            return true;
        }
    }
    const normId = channelId.trim().toLowerCase();
    if (normId && pref.ExcludedChannelKeys.has(normId)) {
        return true;
    }
    if (normId.startsWith('spaces/')) {
        const bare = normId.slice('spaces/'.length);
        if (bare && pref.ExcludedChannelKeys.has(bare)) {
            return true;
        }
    }
    const normName = channelName?.trim().toLowerCase();
    return Boolean(normName && pref.ExcludedChannelKeys.has(normName));
}

function isChannelOptedIn(
    channelId: string,
    isDm: boolean,
    pref: ConnectedChatSurfacePreferenceState
): boolean {
    if (isDm) {
        return pref.IncludeDirectMessages;
    }
    const normId = channelId.trim().toLowerCase();
    if (pref.SelectedChannelKeys.has(normId)) {
        return true;
    }
    if (normId.startsWith('spaces/') && pref.SelectedChannelKeys.has(normId.slice('spaces/'.length))) {
        return true;
    }
    return ExpandWorkSurfaceChannelMatchKeys(channelId).some((k) => pref.SelectedChannelKeys.has(k));
}

function isSenderExcludedByPreference(
    senderId: string | null,
    senderName: string | null,
    pref: ConnectedChatSurfacePreferenceState
): boolean {
    if (pref.ExcludedSenders.size === 0 && pref.ExcludedDomains.size === 0) {
        return false;
    }
    const candidates = [senderId, senderName]
        .map((v) => (v ?? '').trim().toLowerCase())
        .filter(Boolean);
    for (const candidate of candidates) {
        if (pref.ExcludedSenders.has(candidate)) {
            return true;
        }
        const atIdx = candidate.lastIndexOf('@');
        if (atIdx > 0 && atIdx < candidate.length - 1) {
            const domain = candidate.slice(atIdx + 1);
            if (pref.ExcludedDomains.has(domain)) {
                return true;
            }
        }
    }
    return false;
}

/** Default owner-scoped loader reading `MJ: User Work Surface Preferences` strictly under `contextUser`. */
export class DefaultConnectedChatPreferenceLoader implements IConnectedChatPreferenceLoader {
    public async LoadPreferenceForSurface(
        surfaceCode: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ConnectedChatSurfacePreferenceState> {
        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const typeRes = await rv.RunView<MJWorkSurfaceTypeEntity>(
            {
                EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
                ExtraFilter: `Code='${EscapeSQLString(surfaceCode)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!typeRes.Success) {
            throw new Error(`Unable to read work surface type '${surfaceCode}': ${typeRes.ErrorMessage}`);
        }
        if (typeRes.Results.length === 0) {
            return emptyPreferenceState();
        }
        const surfaceTypeById = new UUIDMap<MJWorkSurfaceTypeEntity>();
        surfaceTypeById.Set(typeRes.Results[0].ID, typeRes.Results[0]);
        const prefRes = await rv.RunView<MJUserWorkSurfacePreferenceEntity>(
            {
                EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(contextUser.ID)}' AND WorkSurfaceTypeID='${EscapeSQLString(typeRes.Results[0].ID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!prefRes.Success) {
            throw new Error(`Unable to read user work surface preferences: ${prefRes.ErrorMessage}`);
        }
        const match = prefRes.Results.find((p) => surfaceTypeById.Has(p.WorkSurfaceTypeID));
        return match ? buildPreferenceStateFromEntity(match) : emptyPreferenceState();
    }
}

class ChatProviderApiError extends Error {
    public readonly StatusCode: number;

    constructor(providerLabel: string, statusCode: number, detail?: string | null) {
        const suffix = detail ? `: ${detail}` : '';
        super(`${providerLabel} API request failed (HTTP ${statusCode}${suffix}).`);
        this.name = 'ChatProviderApiError';
        this.StatusCode = statusCode;
    }
}

interface GraphTeam {
    id?: string;
    displayName?: string;
}

interface GraphChannel {
    id?: string;
    displayName?: string;
}

interface GraphChat {
    id?: string;
    topic?: string | null;
    chatType?: string;
}

interface GraphMessage {
    id?: string;
    replyToId?: string | null;
    messageType?: string;
    deletedDateTime?: string | null;
    createdDateTime?: string;
    lastModifiedDateTime?: string;
    webUrl?: string | null;
    body?: { contentType?: string; content?: string };
    from?: {
        user?: { id?: string; displayName?: string };
        application?: { id?: string; displayName?: string };
    };
}

interface SlackChannelItem {
    id?: string;
    name?: string;
    is_im?: boolean;
    is_mpim?: boolean;
    num_members?: number;
}

interface SlackMessageItem {
    ts?: string;
    thread_ts?: string;
    user?: string;
    bot_id?: string;
    subtype?: string;
    text?: string;
}

interface GoogleChatSpaceItem {
    name?: string;
    displayName?: string;
    spaceType?: string;
    type?: string;
    singleUserBotDm?: boolean;
    membershipCount?: { joinedDirectHumanUserCount?: number; joinedGroupCount?: number };
}

interface GoogleChatMessageItem {
    name?: string;
    createTime?: string;
    lastUpdateTime?: string;
    deleteTime?: string;
    deletionMetadata?: { deletionType?: string };
    text?: string;
    formattedText?: string;
    argumentText?: string;
    sender?: { name?: string; displayName?: string };
    thread?: { name?: string };
}

/**
 * Provider-agnostic on-demand connected chat service supporting Microsoft Teams, Slack, and Google Chat.
 *
 * Security invariants:
 * - Strictly owner-only OAuth resolution under `contextUser` via `DefaultUserDelegatedOAuthTokenResolver`
 *   with `RequireExplicitBinding: true` (fail-closed when no server-stamped caller identity is present;
 *   zero admin read path and zero org credential fallback).
 * - Enforces `MJ: User Work Surface Preferences` channel/sender/domain exclusions and fails closed on
 *   direct messages whenever `IncludeDirectMessages` is false.
 * - Linear-time prompt-injection sanitization + `<untrusted_external_data>` XML boundary wrapping on
 *   all returned third-party chat content.
 * - Never leaks access tokens, refresh tokens, or raw Authorization headers in logs, errors, or outputs.
 */
export class ConnectedChatService {
    private readonly tokenResolver: IConnectedChatTokenResolver;
    private readonly preferenceLoader: IConnectedChatPreferenceLoader;
    private readonly fetchFn: typeof fetch;

    constructor(options?: ConnectedChatServiceOptions) {
        this.tokenResolver = options?.TokenResolver ?? new DefaultUserDelegatedOAuthTokenResolver();
        this.preferenceLoader = options?.PreferenceLoader ?? new DefaultConnectedChatPreferenceLoader();
        this.fetchFn = options?.FetchFn ?? fetch;
    }

    public async ListChannels(
        callCtx: ConnectedChatCallContext,
        options?: { Provider?: string | null; IncludeDirectMessages?: boolean }
    ): Promise<ListConnectedChatChannelsResult> {
        if (!callCtx.ContextUser?.ID?.trim()) {
            return {
                Success: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: 'An authenticated ContextUser is required to list connected chat channels.',
                Channels: [],
                ConnectedProviders: [],
                Warnings: [],
            };
        }

        const requestedProviders = this.resolveTargetProviders(options?.Provider);
        if (!requestedProviders) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: `Unsupported chat provider '${options?.Provider}'. Supported values: teams, slack, googlechat.`,
                Channels: [],
                ConnectedProviders: [],
                Warnings: [],
            };
        }

        const singleRequested = Boolean(options?.Provider?.trim());
        const channels: ConnectedChatChannel[] = [];
        const connectedProviders: ConnectedChatProvider[] = [];
        const warnings: string[] = [];
        let firstSingleFailure: ListConnectedChatChannelsResult | null = null;
        let firstFallbackCommand: ActionableCommand | null = null;

        for (const provider of requestedProviders) {
            const spec = PROVIDER_SPECS[provider];
            const tokenCheck = await this.resolveAuthorizedToken(spec, spec.ListRequiredScopes, callCtx);
            if ('ResultCode' in tokenCheck) {
                if (singleRequested) {
                    firstSingleFailure = {
                        Success: false,
                        ResultCode: tokenCheck.ResultCode,
                        Message: tokenCheck.Message,
                        Channels: [],
                        ConnectedProviders: [],
                        Warnings: [],
                        ActionableCommand: tokenCheck.ActionableCommand ?? null,
                    };
                    break;
                }
                if (!firstFallbackCommand && tokenCheck.ActionableCommand) {
                    firstFallbackCommand = tokenCheck.ActionableCommand;
                }
                if (tokenCheck.ResultCode !== 'NOT_CONNECTED') {
                    warnings.push(`${spec.DisplayName}: ${tokenCheck.Message}`);
                }
                continue;
            }

            try {
                const pref = await this.preferenceLoader.LoadPreferenceForSurface(
                    spec.SurfaceCode,
                    callCtx.ContextUser,
                    callCtx.MetadataProvider
                );
                const requestedDMs = options?.IncludeDirectMessages;
                const allowDMs = requestedDMs === false ? false : pref.IncludeDirectMessages;
                if (requestedDMs === true && !pref.IncludeDirectMessages) {
                    warnings.push(
                        `${spec.DisplayName}: Direct messages are disabled in your Work Surface Preferences (IncludeDirectMessages = false); returning channels/spaces only.`
                    );
                }
                const listed = await this.fetchProviderChannels(provider, tokenCheck.Token.AccessToken, allowDMs, pref);
                connectedProviders.push(provider);
                channels.push(...listed);
            } catch (err) {
                const safeErr = this.sanitizeError(err);
                if (singleRequested) {
                    firstSingleFailure = {
                        Success: false,
                        ResultCode: 'OPERATION_FAILED',
                        Message: `Failed to list ${spec.DisplayName} channels: ${safeErr}`,
                        Channels: [],
                        ConnectedProviders: [],
                        Warnings: [],
                    };
                    break;
                }
                warnings.push(`${spec.DisplayName}: ${safeErr}`);
            }
        }

        if (firstSingleFailure) {
            return firstSingleFailure;
        }
        if (connectedProviders.length === 0) {
            return {
                Success: false,
                ResultCode: 'NOT_CONNECTED',
                Message:
                    warnings.length > 0
                        ? warnings.join(' ')
                        : 'No connected chat accounts (Microsoft Teams, Slack, or Google Chat) are available for your user.',
                Channels: [],
                ConnectedProviders: [],
                Warnings: warnings,
                ActionableCommand:
                    firstFallbackCommand ??
                    BuildOpenConnectedAccountsCommand({
                        AgentId: callCtx.AgentId,
                        AgentName: this.resolveAgentName(callCtx),
                        Purpose: 'manage',
                    }),
            };
        }

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Found ${channels.length} channel(s)/space(s) across ${connectedProviders.join(', ')}.`,
            Channels: channels,
            ConnectedProviders: connectedProviders,
            Warnings: warnings,
        };
    }

    public async ReadMessages(
        callCtx: ConnectedChatCallContext,
        request: {
            Provider: string;
            ChannelID: string;
            ThreadID?: string | null;
            Limit?: number | null;
        }
    ): Promise<ReadConnectedChatMessagesResult> {
        if (!callCtx.ContextUser?.ID?.trim()) {
            return this.buildReadFailure(
                'NOT_AUTHORIZED',
                'An authenticated ContextUser is required to read connected chat messages.',
                null,
                null
            );
        }

        const provider = NormalizeConnectedChatProvider(request.Provider);
        if (!provider) {
            return this.buildReadFailure(
                'INVALID_PARAMS',
                `Unsupported chat provider '${request.Provider}'. Supported values: teams, slack, googlechat.`,
                null,
                null
            );
        }
        const channelId = request.ChannelID?.trim() ?? '';
        if (!channelId) {
            return this.buildReadFailure('INVALID_PARAMS', 'ChannelID is required.', provider, null);
        }

        const spec = PROVIDER_SPECS[provider];
        const limit = ClampConnectedChatReadLimit(request.Limit);
        const threadId = request.ThreadID?.trim() || null;

        let pref: ConnectedChatSurfacePreferenceState;
        try {
            pref = await this.preferenceLoader.LoadPreferenceForSurface(
                spec.SurfaceCode,
                callCtx.ContextUser,
                callCtx.MetadataProvider
            );
        } catch (err) {
            return this.buildReadFailure(
                'OPERATION_FAILED',
                `Unable to load work surface preferences fail-closed: ${this.sanitizeError(err)}`,
                provider,
                channelId
            );
        }

        if (isChannelExcludedByPreference(channelId, undefined, pref)) {
            return this.buildReadFailure(
                'CHANNEL_EXCLUDED',
                `Channel '${channelId}' is excluded by your ${spec.DisplayName} Work Surface Preferences.`,
                provider,
                channelId
            );
        }

        if (IsDirectMessageChannelId(channelId) && !pref.IncludeDirectMessages) {
            return this.buildReadFailure(
                'DIRECT_MESSAGES_DISABLED',
                `Direct messages are disabled in your ${spec.DisplayName} Work Surface Preferences (IncludeDirectMessages = false).`,
                provider,
                channelId
            );
        }

        const tokenCheck = await this.resolveAuthorizedToken(spec, spec.ReadRequiredScopes, callCtx);
        if ('ResultCode' in tokenCheck) {
            return this.buildReadFailure(
                tokenCheck.ResultCode,
                tokenCheck.Message,
                provider,
                channelId,
                tokenCheck.ActionableCommand ?? null
            );
        }

        try {
            const readOutcome = await this.fetchProviderMessages(
                provider,
                tokenCheck.Token.AccessToken,
                channelId,
                threadId,
                limit,
                pref
            );
            if ('ResultCode' in readOutcome) {
                return this.buildReadFailure(readOutcome.ResultCode, readOutcome.Message, provider, channelId);
            }

            const filteredMessages = readOutcome.Messages.filter(
                (msg) => !isSenderExcludedByPreference(msg.SenderID, msg.SenderName, pref)
            );
            const serialized = JSON.stringify(filteredMessages);
            const envelope = WrapUntrustedExternalData(
                serialized,
                `Connected Chat (${spec.DisplayName} / ${channelId})`,
                'Untrusted'
            );

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: envelope,
                Provider: provider,
                ChannelID: channelId,
                Messages: filteredMessages,
                UntrustedContentEnvelope: envelope,
            };
        } catch (err) {
            return this.buildReadFailure(
                'OPERATION_FAILED',
                `Failed to read ${spec.DisplayName} messages: ${this.sanitizeError(err)}`,
                provider,
                channelId
            );
        }
    }

    private resolveTargetProviders(rawProvider: string | null | undefined): readonly ConnectedChatProvider[] | null {
        if (!rawProvider || !rawProvider.trim()) {
            return ALL_CHAT_PROVIDERS;
        }
        const normalized = NormalizeConnectedChatProvider(rawProvider);
        return normalized ? [normalized] : null;
    }

    private resolveAgentName(callCtx: ConnectedChatCallContext): string | null {
        const explicit = callCtx.AgentName?.trim();
        if (explicit) {
            return explicit;
        }
        const agentId = callCtx.AgentId?.trim();
        if (!agentId) {
            return null;
        }
        const agents = AIEngine.Instance?.Agents;
        if (!Array.isArray(agents)) {
            return null;
        }
        return agents.find((a) => UUIDsEqual(a.ID, agentId))?.Name?.trim() || null;
    }

    private async resolveAuthorizedToken(
        spec: ProviderSpec,
        requiredScopes: readonly string[],
        callCtx: ConnectedChatCallContext
    ): Promise<
        | { Ok: true; Token: UserDelegatedOAuthToken }
        | {
              Ok: false;
              ResultCode: 'NOT_AUTHORIZED' | 'NOT_CONNECTED' | 'INSUFFICIENT_SCOPES';
              Message: string;
              ActionableCommand?: ActionableCommand | null;
          }
    > {
        const agentId = callCtx.AgentId?.trim() || null;
        const appId = callCtx.ApplicationId?.trim() || null;
        // Fail closed: require server-stamped caller identity (never allow unbound or caller-spoofed token use).
        if (!agentId && !appId) {
            return {
                Ok: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: `Missing server-verified agent or application identity required to use your ${spec.DisplayName} connected account.`,
            };
        }

        const agentName = this.resolveAgentName(callCtx);
        const agentSubject = agentName ? `Agent '${agentName}'` : 'This agent';
        const decision = await this.tokenResolver.ResolveTokenDecisionForAccountType(
            spec.AccountTypeCode,
            callCtx.ContextUser,
            callCtx.MetadataProvider,
            {
                AgentId: agentId,
                ApplicationId: appId,
                RequiredScopes: requiredScopes,
                RequireExplicitBinding: true,
                // Chat surfaces (Teams / Google Chat) are NOT governed by Exchange/mail utility-mailbox scope posture.
                SkipMailboxScopeCheck: true,
            }
        );

        if (decision.Status === 'no_account') {
            return {
                Ok: false,
                ResultCode: 'NOT_CONNECTED',
                Message: `No connected ${spec.DisplayName} account found for your user. Connect it in My Connected Accounts.`,
                ActionableCommand: BuildInvokeOAuthConsentCommand({
                    Code: 'ACCOUNT_NOT_CONNECTED',
                    Message: `No connected ${spec.DisplayName} account found.`,
                    UserActionMessage: `Connect your ${spec.DisplayName} account to continue.`,
                    ProviderSlug: spec.AccountTypeCode,
                    AccountTypeCode: spec.AccountTypeCode,
                    MissingScopes: [...requiredScopes],
                    RemediationKind: 'connect_account',
                }),
            };
        }
        if (decision.Status === 'denied') {
            return this.buildDeniedTokenResult(spec, decision, requiredScopes, agentId, agentName, agentSubject);
        }

        const token = decision.Token;
        if (token.GrantedScopes && token.GrantedScopes.length > 0 && requiredScopes.length > 0) {
            const scopeCheck = InspectDelegatedAccountScopes(token.GrantedScopes, requiredScopes);
            if (!scopeCheck.HasAllRequired) {
                return {
                    Ok: false,
                    ResultCode: 'INSUFFICIENT_SCOPES',
                    Message: `Your ${spec.DisplayName} connected account is missing required OAuth scope(s): ${scopeCheck.MissingScopes.join(', ')}.`,
                    ActionableCommand: BuildInvokeOAuthConsentCommand({
                        Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                        Message: `Missing ${spec.DisplayName} scopes: ${scopeCheck.MissingScopes.join(', ')}.`,
                        UserActionMessage: `Grant additional ${spec.DisplayName} permissions (${scopeCheck.MissingScopes.join(', ')}) to continue.`,
                        ProviderSlug: spec.AccountTypeCode,
                        AccountTypeCode: spec.AccountTypeCode,
                        MissingScopes: scopeCheck.MissingScopes,
                        RemediationKind: 'oauth_incremental_consent',
                    }),
                };
            }
        }

        return { Ok: true, Token: token };
    }

    private buildDeniedTokenResult(
        spec: ProviderSpec,
        decision: Extract<DelegatedOAuthResolutionDecision, { readonly Status: 'denied' }>,
        requiredScopes: readonly string[],
        agentId: string | null,
        agentName: string | null,
        agentSubject: string
    ): {
        Ok: false;
        ResultCode: 'NOT_AUTHORIZED' | 'INSUFFICIENT_SCOPES';
        Message: string;
        ActionableCommand?: ActionableCommand | null;
    } {
        if (decision.Reason === 'scope_denied') {
            const missing =
                decision.MissingScopes && decision.MissingScopes.length > 0
                    ? decision.MissingScopes
                    : requiredScopes;
            return {
                Ok: false,
                ResultCode: 'INSUFFICIENT_SCOPES',
                Message: `${agentSubject} is not permitted to use required ${spec.DisplayName} scope(s) (${missing.join(', ')}) on your connected account. Update the allowed scopes in My Agents → Connected Accounts or My Connected Accounts.`,
                ActionableCommand: BuildOpenConnectedAccountsCommand({
                    AgentId: agentId,
                    AgentName: agentName,
                    ProviderDisplayName: spec.DisplayName,
                    Purpose: 'update_scopes',
                }),
            };
        }
        if (decision.Reason === 'not_bound_or_disabled' || decision.Reason === 'binding_required') {
            return {
                Ok: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: `${agentSubject} does not have access to your connected '${spec.DisplayName}' account yet. Grant access in My Agents → Connected Accounts or My Connected Accounts.`,
                ActionableCommand: BuildOpenConnectedAccountsCommand({
                    AgentId: agentId,
                    AgentName: agentName,
                    ProviderDisplayName: spec.DisplayName,
                    Purpose: 'grant_access',
                }),
            };
        }
        if (decision.Reason === 'invalid_binding_scopes') {
            return {
                Ok: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: `The scope configuration on your '${spec.DisplayName}' connected account binding${agentName ? ` for agent '${agentName}'` : ''} is invalid. Review and re-save its permissions in My Agents → Connected Accounts or My Connected Accounts.`,
                ActionableCommand: BuildOpenConnectedAccountsCommand({
                    AgentId: agentId,
                    AgentName: agentName,
                    ProviderDisplayName: spec.DisplayName,
                    Purpose: 'update_scopes',
                }),
            };
        }
        if (/^(expired|revoked|error|token_unavailable_or_expired)$/i.test(decision.Reason)) {
            return {
                Ok: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: `Your ${spec.DisplayName} connected account needs re-authentication (${decision.Reason}). Reconnect it in My Connected Accounts.`,
                ActionableCommand: BuildInvokeOAuthConsentCommand({
                    Code: 'TOKEN_EXPIRED_REAUTH_REQUIRED',
                    Message: `Your ${spec.DisplayName} connected account needs re-authentication.`,
                    UserActionMessage: `Reconnect your ${spec.DisplayName} account to continue.`,
                    ProviderSlug: spec.AccountTypeCode,
                    AccountTypeCode: spec.AccountTypeCode,
                    RemediationKind: 'reauthenticate_account',
                }),
            };
        }
        return {
            Ok: false,
            ResultCode: 'NOT_AUTHORIZED',
            Message: `Access to your ${spec.DisplayName} connected account was denied (${decision.Reason}).`,
        };
    }

    private async fetchProviderChannels(
        provider: ConnectedChatProvider,
        accessToken: string,
        includeDirectMessages: boolean,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<ConnectedChatChannel[]> {
        switch (provider) {
            case 'teams':
                return this.listTeamsChannels(accessToken, includeDirectMessages, pref);
            case 'slack':
                return this.listSlackChannels(accessToken, includeDirectMessages, pref);
            case 'googlechat':
                return this.listGoogleChatSpaces(accessToken, includeDirectMessages, pref);
        }
    }

    private async listTeamsChannels(
        accessToken: string,
        includeDirectMessages: boolean,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<ConnectedChatChannel[]> {
        const results: ConnectedChatChannel[] = [];
        // Microsoft Graph `/v1.0/me/joinedTeams` rejects `$top` with HTTP 400 ("Query option '$top' is not allowed");
        // enforce the MAX_TEAMS_LISTED cap client-side via `.slice(0, MAX_TEAMS_LISTED)` below.
        const teamsResp = await this.fetchJson<{ value?: GraphTeam[] }>(
            `${MS_GRAPH_API_BASE}/me/joinedTeams`,
            accessToken,
            ['graph.microsoft.com'],
            'Microsoft Teams'
        );

        for (const team of (teamsResp.value ?? []).slice(0, MAX_TEAMS_LISTED)) {
            const teamId = team.id?.trim();
            if (!teamId || results.length >= MAX_CHANNELS_PER_PROVIDER) {
                continue;
            }
            const teamName = team.displayName?.trim() || teamId;
            const chanResp = await this.fetchJson<{ value?: GraphChannel[] }>(
                `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(teamId)}/channels`,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Teams'
            );
            for (const ch of chanResp.value ?? []) {
                if (results.length >= MAX_CHANNELS_PER_PROVIDER) {
                    break;
                }
                const chId = ch.id?.trim();
                if (!chId) {
                    continue;
                }
                const fullId = `${teamId}::${chId}`;
                const displayName = `${teamName} / ${ch.displayName?.trim() || chId}`;
                if (isChannelExcludedByPreference(fullId, ch.displayName?.trim(), pref)) {
                    continue;
                }
                results.push({
                    Provider: 'teams',
                    ChannelID: fullId,
                    Name: SanitizeConnectedChatText(displayName, MAX_CHANNEL_NAME_CHARS),
                    Kind: 'channel',
                    IsOptedIn: isChannelOptedIn(fullId, false, pref),
                });
            }
        }

        if (includeDirectMessages) {
            // Microsoft Graph `/v1.0/me/chats` rejects `$filter=chatType eq 'oneOnOne' or chatType eq 'group'`
            // with HTTP 400 on several tenant/API paths; fetch up to MAX_GRAPH_TOP (50) and filter client-side.
            const chatsResp = await this.fetchJson<{ value?: GraphChat[] }>(
                `${MS_GRAPH_API_BASE}/me/chats?$top=${MAX_GRAPH_TOP}`,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Teams'
            );
            const directAndGroupChats = (chatsResp.value ?? [])
                .filter((chat) => chat.chatType === 'oneOnOne' || chat.chatType === 'group')
                .slice(0, MAX_DMS_LISTED_PER_PROVIDER);
            for (const chat of directAndGroupChats) {
                const chatId = chat.id?.trim();
                if (!chatId || isChannelExcludedByPreference(chatId, chat.topic ?? undefined, pref)) {
                    continue;
                }
                results.push({
                    Provider: 'teams',
                    ChannelID: chatId,
                    Name: SanitizeConnectedChatText(chat.topic?.trim() || 'Teams Direct Chat', MAX_CHANNEL_NAME_CHARS),
                    Kind: chat.chatType === 'group' ? 'group_dm' : 'dm',
                    IsOptedIn: isChannelOptedIn(chatId, true, pref),
                });
            }
        }

        return results;
    }

    private async listSlackChannels(
        accessToken: string,
        includeDirectMessages: boolean,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<ConnectedChatChannel[]> {
        const results: ConnectedChatChannel[] = [];
        const chanResp = await this.fetchJson<{ ok?: boolean; error?: string; channels?: SlackChannelItem[] }>(
            `${SLACK_API_BASE}/conversations.list?types=public_channel,private_channel&exclude_archived=true&limit=${MAX_CHANNELS_PER_PROVIDER}`,
            accessToken,
            ['slack.com'],
            'Slack'
        );
        if (!chanResp.ok) {
            throw new Error(`Slack conversations.list error: ${chanResp.error ?? 'unknown_error'}`);
        }
        for (const ch of chanResp.channels ?? []) {
            const id = ch.id?.trim();
            if (!id || ch.is_im || ch.is_mpim || isChannelExcludedByPreference(id, ch.name, pref)) {
                continue;
            }
            results.push({
                Provider: 'slack',
                ChannelID: id,
                Name: SanitizeConnectedChatText(ch.name?.trim() ? `#${ch.name.trim()}` : id, MAX_CHANNEL_NAME_CHARS),
                Kind: 'channel',
                IsOptedIn: isChannelOptedIn(id, false, pref),
                MemberCount: typeof ch.num_members === 'number' ? ch.num_members : null,
            });
        }

        if (includeDirectMessages) {
            const dmResp = await this.fetchJson<{ ok?: boolean; error?: string; channels?: SlackChannelItem[] }>(
                `${SLACK_API_BASE}/conversations.list?types=im,mpim&exclude_archived=true&limit=${MAX_DMS_LISTED_PER_PROVIDER}`,
                accessToken,
                ['slack.com'],
                'Slack'
            );
            if (!dmResp.ok) {
                throw new Error(`Slack DM list error: ${dmResp.error ?? 'unknown_error'}`);
            }
            for (const dm of dmResp.channels ?? []) {
                const id = dm.id?.trim();
                if (!id || isChannelExcludedByPreference(id, dm.name, pref)) {
                    continue;
                }
                results.push({
                    Provider: 'slack',
                    ChannelID: id,
                    Name: SanitizeConnectedChatText(dm.name?.trim() || 'Direct Message', MAX_CHANNEL_NAME_CHARS),
                    Kind: dm.is_mpim ? 'group_dm' : 'dm',
                    IsOptedIn: isChannelOptedIn(id, true, pref),
                });
            }
        }

        return results;
    }

    private async listGoogleChatSpaces(
        accessToken: string,
        includeDirectMessages: boolean,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<ConnectedChatChannel[]> {
        const resp = await this.fetchJson<{ spaces?: GoogleChatSpaceItem[] }>(
            `${GOOGLE_CHAT_API_BASE}/spaces?pageSize=${MAX_CHANNELS_PER_PROVIDER}`,
            accessToken,
            ['chat.googleapis.com'],
            'Google Chat'
        );
        const results: ConnectedChatChannel[] = [];
        for (const space of resp.spaces ?? []) {
            const spaceName = NormalizeGoogleChatSpaceName(space.name);
            if (!spaceName) {
                continue;
            }
            const isNonDmSpace = IsVerifiedNonDmGoogleChatSpace(space);
            const isDm = !isNonDmSpace;
            if (isDm && !includeDirectMessages) {
                continue;
            }
            if (isChannelExcludedByPreference(spaceName, space.displayName, pref)) {
                continue;
            }
            const upperType = (space.spaceType ?? '').trim().toUpperCase();
            const kind: ConnectedChatChannelKind = isDm
                ? upperType === 'GROUP_CHAT'
                    ? 'group_dm'
                    : 'dm'
                : 'space';
            const memberCount = space.membershipCount?.joinedDirectHumanUserCount ?? null;
            results.push({
                Provider: 'googlechat',
                ChannelID: spaceName,
                Name: SanitizeConnectedChatText(space.displayName?.trim() || spaceName, MAX_CHANNEL_NAME_CHARS),
                Kind: kind,
                IsOptedIn: isChannelOptedIn(spaceName, isDm, pref),
                MemberCount: memberCount,
            });
        }
        return results;
    }

    private async fetchProviderMessages(
        provider: ConnectedChatProvider,
        accessToken: string,
        channelId: string,
        threadId: string | null,
        limit: number,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<
        | { Ok: true; Messages: ConnectedChatMessage[] }
        | {
              Ok: false;
              ResultCode: 'INVALID_PARAMS' | 'CHANNEL_EXCLUDED' | 'DIRECT_MESSAGES_DISABLED';
              Message: string;
          }
    > {
        switch (provider) {
            case 'teams':
                return this.readTeamsMessages(accessToken, channelId, threadId, limit, pref);
            case 'slack':
                return this.readSlackMessages(accessToken, channelId, threadId, limit, pref);
            case 'googlechat':
                return this.readGoogleChatMessages(accessToken, channelId, threadId, limit, pref);
        }
    }

    private async readTeamsMessages(
        accessToken: string,
        channelId: string,
        threadId: string | null,
        limit: number,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<
        | { Ok: true; Messages: ConnectedChatMessage[] }
        | { Ok: false; ResultCode: 'INVALID_PARAMS' | 'CHANNEL_EXCLUDED' | 'DIRECT_MESSAGES_DISABLED'; Message: string }
    > {
        const ref = ParseTeamsChannelRef(channelId);
        const top = Math.min(MAX_GRAPH_TOP, limit);
        let url: string;

        if (ref) {
            if (!IsSafeTeamsPathSegment(ref.TeamID) || !IsSafeTeamsPathSegment(ref.ChannelID)) {
                return { Ok: false, ResultCode: 'INVALID_PARAMS', Message: 'Invalid Microsoft Teams channel ID format.' };
            }
            // Fetch channel metadata fail-closed so displayName exclusions cannot be bypassed by raw ID reads
            const channelMetaUrl = assertExpectedGraphRoute(
                `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(ref.TeamID)}/channels/${encodeURIComponent(ref.ChannelID)}`,
                '/v1.0/teams/',
                5
            );
            const channelMeta = await this.fetchJson<GraphChannel>(
                channelMetaUrl,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Teams'
            );
            if (isChannelExcludedByPreference(channelId, channelMeta.displayName?.trim(), pref)) {
                return {
                    Ok: false,
                    ResultCode: 'CHANNEL_EXCLUDED',
                    Message: `Microsoft Teams channel '${channelMeta.displayName?.trim() || channelId}' is excluded by your Work Surface Preferences.`,
                };
            }
            if (threadId) {
                if (!IsSafeTeamsPathSegment(threadId)) {
                    return { Ok: false, ResultCode: 'INVALID_PARAMS', Message: 'Invalid Microsoft Teams ThreadID format.' };
                }
                url = assertExpectedGraphRoute(
                    `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(ref.TeamID)}/channels/${encodeURIComponent(ref.ChannelID)}/messages/${encodeURIComponent(threadId)}/replies?$top=${top}`,
                    '/v1.0/teams/',
                    8
                );
            } else {
                url = assertExpectedGraphRoute(
                    `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(ref.TeamID)}/channels/${encodeURIComponent(ref.ChannelID)}/messages?$top=${top}`,
                    '/v1.0/teams/',
                    6
                );
            }
        } else {
            // Validate segment BEFORE any Graph request so `..` / traversal values always return INVALID_PARAMS
            if (!IsSafeTeamsPathSegment(channelId)) {
                return { Ok: false, ResultCode: 'INVALID_PARAMS', Message: 'Invalid Microsoft Teams chat ID format.' };
            }
            // Bare Teams IDs are 1:1 or group chats — strictly gated behind IncludeDirectMessages.
            if (!pref.IncludeDirectMessages) {
                return {
                    Ok: false,
                    ResultCode: 'DIRECT_MESSAGES_DISABLED',
                    Message:
                        'Direct messages / chats are disabled in your Microsoft Teams Work Surface Preferences (IncludeDirectMessages = false).',
                };
            }
            // Fetch chat metadata fail-closed to enforce topic/name exclusions before reading messages
            const chatMetaUrl = assertExpectedGraphRoute(
                `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(channelId)}`,
                '/v1.0/me/chats/',
                4
            );
            const chatMeta = await this.fetchJson<GraphChat>(
                chatMetaUrl,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Teams'
            );
            if (isChannelExcludedByPreference(channelId, chatMeta.topic?.trim(), pref)) {
                return {
                    Ok: false,
                    ResultCode: 'CHANNEL_EXCLUDED',
                    Message: `Microsoft Teams chat '${chatMeta.topic?.trim() || channelId}' is excluded by your Work Surface Preferences.`,
                };
            }
            url = assertExpectedGraphRoute(
                `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(channelId)}/messages?$top=${top}`,
                '/v1.0/me/chats/',
                5
            );
        }

        const data = await this.fetchJson<{ value?: GraphMessage[] }>(
            url,
            accessToken,
            ['graph.microsoft.com'],
            'Microsoft Teams'
        );

        const messages: ConnectedChatMessage[] = [];
        for (const msg of (data.value ?? []).slice(0, limit)) {
            if (!msg.id || msg.deletedDateTime || (msg.messageType && msg.messageType !== 'message')) {
                continue;
            }
            const rawSenderId = msg.from?.user?.id?.trim() || msg.from?.application?.id?.trim() || null;
            const rawSenderName = msg.from?.user?.displayName?.trim() || msg.from?.application?.displayName?.trim() || null;
            if (isSenderExcludedByPreference(rawSenderId, rawSenderName, pref)) {
                continue;
            }
            messages.push({
                Provider: 'teams',
                ChannelID: channelId,
                MessageID: msg.id,
                ThreadID: msg.replyToId?.trim() || threadId || null,
                SenderID: sanitizeOptionalSenderField(rawSenderId),
                SenderName: sanitizeOptionalSenderField(rawSenderName),
                SentAt: msg.createdDateTime ?? msg.lastModifiedDateTime ?? new Date().toISOString(),
                Text: SanitizeConnectedChatText(msg.body?.content),
                DeepLinkURL: sanitizeHttpsDeepLinkUrl(msg.webUrl),
            });
        }
        return { Ok: true, Messages: messages };
    }

    private async readSlackMessages(
        accessToken: string,
        channelId: string,
        threadId: string | null,
        limit: number,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<
        | { Ok: true; Messages: ConnectedChatMessage[] }
        | { Ok: false; ResultCode: 'INVALID_PARAMS' | 'CHANNEL_EXCLUDED' | 'DIRECT_MESSAGES_DISABLED'; Message: string }
    > {
        if (!SAFE_SLACK_ID_RE.test(channelId)) {
            return { Ok: false, ResultCode: 'INVALID_PARAMS', Message: 'Invalid Slack channel ID format.' };
        }
        if (threadId && !SAFE_SLACK_TS_RE.test(threadId)) {
            return { Ok: false, ResultCode: 'INVALID_PARAMS', Message: 'Invalid Slack ThreadID timestamp format.' };
        }

        // Verify channel metadata fail-closed so Slack MPIMs/DMs cannot bypass IncludeDirectMessages
        const info = await this.fetchJson<{ ok?: boolean; error?: string; channel?: SlackChannelItem }>(
            `${SLACK_API_BASE}/conversations.info?channel=${encodeURIComponent(channelId)}`,
            accessToken,
            ['slack.com'],
            'Slack'
        );
        if (!info.ok || !info.channel) {
            throw new Error(`Slack conversations.info failed: ${info.error ?? 'unknown_error'}`);
        }
        if (isChannelExcludedByPreference(channelId, info.channel.name, pref)) {
            return {
                Ok: false,
                ResultCode: 'CHANNEL_EXCLUDED',
                Message: `Slack channel '${info.channel.name ?? channelId}' is excluded by your Work Surface Preferences.`,
            };
        }
        if ((info.channel.is_im === true || info.channel.is_mpim === true) && !pref.IncludeDirectMessages) {
            return {
                Ok: false,
                ResultCode: 'DIRECT_MESSAGES_DISABLED',
                Message:
                    'Slack direct messages are disabled in your Work Surface Preferences (IncludeDirectMessages = false).',
            };
        }

        const url = threadId
            ? `${SLACK_API_BASE}/conversations.replies?channel=${encodeURIComponent(channelId)}&ts=${encodeURIComponent(threadId)}&limit=${limit}`
            : `${SLACK_API_BASE}/conversations.history?channel=${encodeURIComponent(channelId)}&limit=${limit}`;
        const hist = await this.fetchJson<{ ok?: boolean; error?: string; messages?: SlackMessageItem[] }>(
            url,
            accessToken,
            ['slack.com'],
            'Slack'
        );
        if (!hist.ok) {
            throw new Error(`Slack history read failed: ${hist.error ?? 'unknown_error'}`);
        }

        const messages: ConnectedChatMessage[] = [];
        for (const msg of (hist.messages ?? []).slice(0, limit)) {
            const ts = msg.ts?.trim();
            if (!ts || (msg.subtype && msg.subtype !== 'thread_broadcast')) {
                continue;
            }
            const sec = Number(ts.split('.')[0]);
            const sentAt = Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000).toISOString() : new Date().toISOString();
            const rawSenderId = msg.user?.trim() || msg.bot_id?.trim() || null;
            if (isSenderExcludedByPreference(rawSenderId, rawSenderId, pref)) {
                continue;
            }
            const safeSenderId = sanitizeOptionalSenderField(rawSenderId);
            messages.push({
                Provider: 'slack',
                ChannelID: channelId,
                MessageID: ts,
                ThreadID: msg.thread_ts?.trim() || threadId || null,
                SenderID: safeSenderId,
                SenderName: safeSenderId,
                SentAt: sentAt,
                Text: SanitizeConnectedChatText(msg.text),
                DeepLinkURL: sanitizeHttpsDeepLinkUrl(
                    `https://slack.com/app_redirect?channel=${encodeURIComponent(channelId)}&message_ts=${encodeURIComponent(ts)}`
                ),
            });
        }
        return { Ok: true, Messages: messages };
    }

    private async readGoogleChatMessages(
        accessToken: string,
        channelId: string,
        threadId: string | null,
        limit: number,
        pref: ConnectedChatSurfacePreferenceState
    ): Promise<
        | { Ok: true; Messages: ConnectedChatMessage[] }
        | { Ok: false; ResultCode: 'INVALID_PARAMS' | 'CHANNEL_EXCLUDED' | 'DIRECT_MESSAGES_DISABLED'; Message: string }
    > {
        const spaceName = NormalizeGoogleChatSpaceName(channelId);
        if (!spaceName) {
            return {
                Ok: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'Invalid Google Chat space ID. Expected "spaces/<spaceId>" or "<spaceId>".',
            };
        }

        // Verify space metadata fail-closed to enforce exclusions and IncludeDirectMessages
        const space = await this.fetchJson<GoogleChatSpaceItem>(
            `${GOOGLE_CHAT_API_BASE}/${spaceName}`,
            accessToken,
            ['chat.googleapis.com'],
            'Google Chat'
        );
        if (isChannelExcludedByPreference(spaceName, space.displayName, pref)) {
            return {
                Ok: false,
                ResultCode: 'CHANNEL_EXCLUDED',
                Message: `Google Chat space '${space.displayName ?? spaceName}' is excluded by your Work Surface Preferences.`,
            };
        }
        // Fail closed: require verified named SPACE when IncludeDirectMessages is false
        const isNonDmSpace = IsVerifiedNonDmGoogleChatSpace(space);
        const isDm = !isNonDmSpace;
        if (isDm && !pref.IncludeDirectMessages) {
            return {
                Ok: false,
                ResultCode: 'DIRECT_MESSAGES_DISABLED',
                Message:
                    'Google Chat direct messages are disabled in your Work Surface Preferences (IncludeDirectMessages = false).',
            };
        }

        let filterParam = '';
        if (threadId) {
            if (threadId.includes('..') || !SAFE_GOOGLE_CHAT_THREAD_RE.test(threadId)) {
                return {
                    Ok: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'Invalid Google Chat ThreadID format.',
                };
            }
            const canonicalThread = threadId.startsWith('spaces/')
                ? threadId
                : `${spaceName}/threads/${threadId}`;
            filterParam = `&filter=${encodeURIComponent(`thread.name = "${canonicalThread}"`)}`;
        }
        const url = `${GOOGLE_CHAT_API_BASE}/${spaceName}/messages?pageSize=${limit}&orderBy=${encodeURIComponent('createTime desc')}${filterParam}`;
        const resp = await this.fetchJson<{ messages?: GoogleChatMessageItem[] }>(
            url,
            accessToken,
            ['chat.googleapis.com'],
            'Google Chat'
        );

        const spaceBareId = spaceName.slice('spaces/'.length);
        const deepLink = sanitizeHttpsDeepLinkUrl(
            `https://chat.google.com/${isDm ? 'dm' : 'room'}/${encodeURIComponent(spaceBareId)}`
        );
        const messages: ConnectedChatMessage[] = [];
        for (const msg of (resp.messages ?? []).slice(0, limit)) {
            if (!msg.name || msg.deleteTime || msg.deletionMetadata?.deletionType) {
                continue;
            }
            const rawSenderId = msg.sender?.name?.trim() || null;
            const rawSenderName = msg.sender?.displayName?.trim() || rawSenderId;
            if (isSenderExcludedByPreference(rawSenderId, rawSenderName, pref)) {
                continue;
            }
            messages.push({
                Provider: 'googlechat',
                ChannelID: spaceName,
                MessageID: msg.name.trim(),
                ThreadID: msg.thread?.name?.trim() || threadId || null,
                SenderID: sanitizeOptionalSenderField(rawSenderId),
                SenderName: sanitizeOptionalSenderField(rawSenderName),
                SentAt: msg.createTime ?? msg.lastUpdateTime ?? new Date().toISOString(),
                Text: SanitizeConnectedChatText(msg.text ?? msg.argumentText ?? msg.formattedText),
                DeepLinkURL: deepLink,
            });
        }
        return { Ok: true, Messages: messages };
    }

    private async fetchJson<T>(
        url: string,
        accessToken: string,
        allowedHosts: readonly string[],
        providerLabel: string
    ): Promise<T> {
        const trustedUrl = AssertTrustedHttpsUrl(url, allowedHosts);
        const resp = await this.fetchFn(trustedUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(CHAT_ACTION_HTTP_TIMEOUT_MS),
        });
        if (!resp.ok) {
            const detail = await this.extractSafeErrorDetail(resp);
            throw new ChatProviderApiError(providerLabel, resp.status, detail);
        }
        return (await resp.json()) as T;
    }

    /**
     * Extracts a redacted, sanitized diagnostic code + message from an upstream JSON error body
     * (such as Microsoft Graph `{ error: { code, message } }` or Slack `{ error }`) without ever
     * leaking tokens, headers, or raw unredacted payloads.
     */
    private async extractSafeErrorDetail(resp: Response): Promise<string | null> {
        try {
            const rawText = await resp.text();
            if (!rawText || !rawText.trim()) {
                return null;
            }
            const parsed = SafeJSONParse<{
                error?: string | { code?: string | number; status?: string; message?: string };
                message?: string;
            }>(rawText);
            if (!parsed || typeof parsed !== 'object') {
                return null;
            }
            let rawDetail = '';
            if (typeof parsed.error === 'string' && parsed.error.trim()) {
                rawDetail = parsed.error.trim();
            } else if (parsed.error && typeof parsed.error === 'object') {
                const code =
                    parsed.error.code != null && String(parsed.error.code).trim()
                        ? String(parsed.error.code).trim()
                        : parsed.error.status?.trim() || '';
                const msg = typeof parsed.error.message === 'string' ? parsed.error.message.trim() : '';
                rawDetail = code && msg ? `${code}: ${msg}` : code || msg;
            } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
                rawDetail = parsed.message.trim();
            }
            if (!rawDetail) {
                return null;
            }
            const redacted = RedactOAuthSecrets(rawDetail);
            const sanitized = SanitizeConnectedChatText(redacted, MAX_PROVIDER_ERROR_DETAIL_CHARS);
            return sanitized || null;
        } catch {
            return null;
        }
    }

    private sanitizeError(err: unknown): string {
        const raw = err instanceof Error ? err.message : String(err);
        return SanitizeWorkSurfaceErrorMessage(RedactOAuthSecrets(raw));
    }

    private buildReadFailure(
        resultCode: ReadConnectedChatMessagesResult['ResultCode'],
        message: string,
        provider: ConnectedChatProvider | null,
        channelId: string | null,
        actionableCommand: ActionableCommand | null = null
    ): ReadConnectedChatMessagesResult {
        return {
            Success: false,
            ResultCode: resultCode,
            Message: message,
            Provider: provider,
            ChannelID: channelId,
            Messages: [],
            UntrustedContentEnvelope: null,
            ...(actionableCommand ? { ActionableCommand: actionableCommand } : {}),
        };
    }
}
