import { LogError, type UserInfo } from '@memberjunction/core';
import {
    IsDirectMessageChannelId,
    type MJUserWorkSurfacePreferenceEntity,
    type WorkActivityParticipant,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { BaseWorkSurfaceSource } from './base-work-surface-source';
import {
    AssertTrustedHttpsUrl,
    BuildExcludedChannelSet,
    ChannelMembershipTruncatedError,
    type ChatChannelMemberIdentity,
    ChatSurfaceHttpError,
    CompareTargetKeys,
    ConstantTimeEqual,
    FetchChatJson,
    FormatCompactDrainCursor,
    INITIAL_CHAT_LOOKBACK_HOURS,
    IsPermanentChatTargetError,
    MAX_CHANNEL_MEMBER_PAGES,
    MAX_CHAT_SYNC_PAGES,
    MAX_CHAT_TITLE_CHARS,
    MAX_DM_CONVERSATIONS_PER_SYNC,
    MAX_GRAPH_TEAMS_TOP,
    ParseCompactDrainCursor,
    StripHtmlTagsLinear,
} from './chat-surface-shared';
import {
    ParseWorkSurfaceSelectedChannels,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
} from './work-surface-types';

/** Microsoft Graph REST API v1.0 base URL. */
const MS_GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0';
/** Compact watermark+drain prefix for `UserWorkSurfacePreference.SyncCursor` (well under NVARCHAR(1000)). */
const TEAMS_CURSOR_PREFIX = 'teams-v3';
/** Prefix encoding a validated Graph `@odata.nextLink` resume token inside `CompactDrainCursorState.Drain.Before`. */
const TEAMS_NEXTLINK_TOKEN_PREFIX = 'next:';
/** Maximum encoded `nextLink` token length so full `SyncCursor` stays safely inside `NVARCHAR(1000)`. */
const MAX_TEAMS_NEXTLINK_TOKEN_CHARS = 780;
/** Strict single-segment allowlist for Teams team/channel/chat/message path parameters. */
const SAFE_TEAMS_PATH_SEGMENT_RE = /^[A-Za-z0-9._:@-]+$/;

/**
 * Validates that a Teams Graph URL path parameter is a safe single segment (rejects `.`, `..`,
 * any `..` substring, path separators `/`/`\`, query/fragment chars, and whitespace).
 */
export function IsSafeTeamsPathSegment(raw: string | null | undefined): boolean {
    const trimmed = (raw ?? '').trim();
    if (
        !trimmed ||
        trimmed === '.' ||
        trimmed === '..' ||
        trimmed.includes('..') ||
        trimmed.includes('/') ||
        trimmed.includes('\\')
    ) {
        return false;
    }
    return SAFE_TEAMS_PATH_SEGMENT_RE.test(trimmed);
}

function assertTeamsGraphRoute(rawUrl: string, expectedPrefix: string, expectedSegmentCount: number): string {
    const trusted = AssertTrustedHttpsUrl(rawUrl, ['graph.microsoft.com']);
    const parsed = new URL(trusted);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (!parsed.pathname.startsWith(expectedPrefix) || segments.length !== expectedSegmentCount) {
        throw new Error('Refusing unexpected Microsoft Graph Teams request path.');
    }
    return trusted;
}

function encodeTeamsChannelNextLinkToken(baseEndpoint: string, nextLink: string): string | null {
    const trusted = AssertTrustedHttpsUrl(nextLink, ['graph.microsoft.com']);
    const prefixWithQuery = `${baseEndpoint}?`;
    const token = trusted.startsWith(prefixWithQuery)
        ? `${TEAMS_NEXTLINK_TOKEN_PREFIX}?${trusted.slice(prefixWithQuery.length)}`
        : `${TEAMS_NEXTLINK_TOKEN_PREFIX}${trusted}`;
    if (token.length > MAX_TEAMS_NEXTLINK_TOKEN_CHARS) {
        LogError(
            `TeamsChatSurface: @odata.nextLink token (${token.length} chars) exceeds safe SyncCursor budget (${MAX_TEAMS_NEXTLINK_TOKEN_CHARS} chars); omitting resume token.`
        );
        return null;
    }
    return token;
}

function decodeTeamsChannelNextLinkToken(baseEndpoint: string, token: string): string | null {
    if (!token.startsWith(TEAMS_NEXTLINK_TOKEN_PREFIX)) {
        return null;
    }
    const payload = token.slice(TEAMS_NEXTLINK_TOKEN_PREFIX.length).trim();
    if (!payload) {
        return null;
    }
    const rawUrl = payload.startsWith('?') ? `${baseEndpoint}${payload}` : payload;
    return AssertTrustedHttpsUrl(rawUrl, ['graph.microsoft.com']);
}

interface GraphTeamsMessage {
    id?: string;
    replyToId?: string | null;
    messageType?: string;
    deletedDateTime?: string | null;
    createdDateTime?: string;
    lastModifiedDateTime?: string;
    subject?: string | null;
    webUrl?: string | null;
    body?: { contentType?: string; content?: string };
    from?: {
        user?: { id?: string; displayName?: string; userIdentityType?: string };
        application?: { id?: string; displayName?: string };
    };
    mentions?: Array<{
        mentionText?: string;
        mentioned?: { user?: { id?: string; displayName?: string } };
    }>;
    channelIdentity?: { teamId?: string; channelId?: string };
    chatId?: string;
}

interface GraphPagedResponse<T> {
    value?: T[];
    '@odata.deltaLink'?: string;
    '@odata.nextLink'?: string;
}

interface GraphTeamsChat {
    id?: string;
    topic?: string | null;
    chatType?: string;
}

interface GraphTeamsChannelMember {
    '@odata.type'?: string;
    id?: string;
    userId?: string;
    displayName?: string;
    email?: string;
    roles?: string[];
}

interface GraphTeamsNotificationPayload {
    value?: Array<{
        subscriptionId?: string;
        clientState?: string;
        resource?: string;
        resourceData?: { id?: string };
    }>;
}

/**
 * Parses a Teams channel selection ID (`"<teamId>::<channelId>"` or `"<teamId>/<channelId>"`).
 * Returns `null` when the reference does not identify both a team and a channel.
 */
export function ParseTeamsChannelRef(
    rawId: string
): { TeamID: string; ChannelID: string } | null {
    const trimmed = rawId.trim();
    if (!trimmed) {
        return null;
    }
    const doubleColon = trimmed.indexOf('::');
    if (doubleColon > 0 && doubleColon + 2 < trimmed.length) {
        const teamId = trimmed.slice(0, doubleColon).trim();
        const channelId = trimmed.slice(doubleColon + 2).trim();
        if (!IsSafeTeamsPathSegment(teamId) || !IsSafeTeamsPathSegment(channelId)) {
            return null;
        }
        return {
            TeamID: teamId,
            ChannelID: channelId,
        };
    }
    const slash = trimmed.indexOf('/');
    if (slash > 0 && slash + 1 < trimmed.length) {
        const teamId = trimmed.slice(0, slash).trim();
        const channelId = trimmed.slice(slash + 1).trim();
        if (!IsSafeTeamsPathSegment(teamId) || !IsSafeTeamsPathSegment(channelId)) {
            return null;
        }
        return {
            TeamID: teamId,
            ChannelID: channelId,
        };
    }
    return null;
}

/**
 * Extracts a `FetchItem`-resolvable key from a Microsoft Graph Teams notification `resource` path
 * such as `teams('t1')/channels('c1')/messages('m1')`, `teams/t1/channels/c1/messages/m1`,
 * `chats('19:abc@thread.v2')/messages('m1')`, or `chats/19:abc@thread.v2/messages/m1`.
 */
function parseTeamsNotificationResourceKey(
    resource: string | undefined,
    fallbackId: string | undefined
): string | null {
    if (!resource) {
        return null;
    }
    const clean = resource.replace(/^\/+/, '');
    const extractSegment = (source: string, name: string): string | null => {
        const parenPrefix = `${name}('`;
        const pIdx = source.indexOf(parenPrefix);
        if (pIdx >= 0) {
            const start = pIdx + parenPrefix.length;
            const end = source.indexOf("')", start);
            if (end > start) {
                return source.slice(start, end);
            }
        }
        const slashPrefix = `${name}/`;
        const sIdx = source.indexOf(slashPrefix);
        if (sIdx >= 0) {
            const start = sIdx + slashPrefix.length;
            const end = source.indexOf('/', start);
            const val = end > start ? source.slice(start, end) : source.slice(start);
            return val.trim() || null;
        }
        return null;
    };

    const teamId = extractSegment(clean, 'teams');
    const channelId = extractSegment(clean, 'channels');
    const msgId = extractSegment(clean, 'messages') ?? fallbackId?.trim() ?? null;
    if (teamId && channelId && msgId) {
        return `channel:${teamId}::${channelId}:${msgId}`;
    }

    const chatId = extractSegment(clean, 'chats');
    if (chatId && msgId) {
        return `chat:${chatId}:${msgId}`;
    }

    return null;
}

function mapGraphTeamsMessage(
    msg: GraphTeamsMessage,
    canonicalScopeKey: string,
    selectedChannelKey: string,
    channelName: string | undefined,
    isDirectMessage: boolean,
    ownerExternalId: string | null
): ObservedWorkSurfaceItem | null {
    const id = msg.id?.trim();
    if (!id || msg.deletedDateTime) {
        return null;
    }
    if (msg.messageType && msg.messageType !== 'message') {
        return null;
    }
    const rawContent = msg.body?.content ?? '';
    const plainText =
        msg.body?.contentType?.toLowerCase() === 'html'
            ? StripHtmlTagsLinear(rawContent)
            : rawContent.trim();

    const senderName =
        msg.from?.user?.displayName?.trim() ||
        msg.from?.application?.displayName?.trim() ||
        null;
    const senderId =
        msg.from?.user?.id?.trim() ||
        msg.from?.application?.id?.trim() ||
        null;

    const participants: WorkActivityParticipant[] = [];
    if (senderName || senderId) {
        participants.push({
            name: senderName || undefined,
            address: senderId || undefined,
            role: 'from',
        });
    }

    // Match mentions strictly by immutable user ID (never spoofable displayName).
    const isMention =
        !isDirectMessage &&
        Boolean(ownerExternalId) &&
        (msg.mentions ?? []).some((m) => m.mentioned?.user?.id?.trim() === ownerExternalId);

    const subject =
        msg.subject?.trim() ||
        (isDirectMessage
            ? `Teams chat${channelName ? `: ${channelName}` : ''}`
            : `Teams message${channelName ? ` in ${channelName}` : ''}`);
    const occurredRaw = msg.createdDateTime ?? msg.lastModifiedDateTime;
    const occurredAt = occurredRaw ? new Date(occurredRaw) : new Date();

    const externalItemKey = isDirectMessage
        ? `chat:${canonicalScopeKey}:${id}`
        : `channel:${canonicalScopeKey}:${id}`;

    return {
        ExternalItemKey: externalItemKey,
        ExternalThreadKey: msg.replyToId?.trim() ? `${canonicalScopeKey}:${msg.replyToId.trim()}` : null,
        ChannelOrFolderKey: selectedChannelKey,
        ActivityKind: isDirectMessage ? 'Direct Message' : isMention ? 'Mention' : 'Chat Message',
        SubjectOrTitle: subject.slice(0, MAX_CHAT_TITLE_CHARS),
        Participants: participants,
        OccurredAt: Number.isFinite(occurredAt.getTime()) ? occurredAt : new Date(),
        DeepLinkURL: msg.webUrl?.trim() || null,
        SensitivityLabel: null,
        IsPrivate: false,
        IsDirectMessage: isDirectMessage,
        SenderAddress: senderId ?? senderName,
        FolderOrLabelKeys: [
            selectedChannelKey,
            ...(canonicalScopeKey !== selectedChannelKey ? [canonicalScopeKey] : []),
            ...(channelName ? [channelName] : []),
        ],
        SnippetForSummary: plainText || null,
    };
}

/**
 * Microsoft Teams chat & channels work surface driver (`TeamsChatSurface`, Wave 10 / §8A).
 *
 * Uses strictly the owning user's own Microsoft 365 Graph OAuth token, enforces per-channel
 * selection (`SelectedChannelsJSON` supporting `"teamId::channelId"` and `"teamId/channelId"`)
 * fail-closed, gates 1:1/group chats behind the separate `IncludeDirectMessages` switch,
 * freezes `passEnd` at pass start, keys multi-pass backlog drains by stable sorted `TargetKey`
 * using Graph server-side `$filter` window bounds (so deep backlogs resume directly below
 * `Before` without wasting page budget), retries transient errors via drain checkpointing
 * while isolating permanent errors, clamps `$top <= 50`, and fails closed on webhooks missing
 * `expectedSecret`.
 */
@RegisterClass(BaseWorkSurfaceSource, 'TeamsChatSurface')
export class TeamsChatSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'TeamsChat';
    }

    protected override async ListChanges(
        oauth: WorkSurfaceOAuthContext,
        preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo,
        now?: Date
    ): Promise<WorkSurfaceChangeBatch> {
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const includeDMs = Boolean(preference.IncludeDirectMessages);

        if (selectedChannels.length === 0 && !includeDMs) {
            return { Items: [], NextCursor: cursor };
        }

        const effectiveNow = now ?? new Date();
        const effectiveNowMs = effectiveNow.getTime();
        const excludedChannels = BuildExcludedChannelSet(preference);
        const cursorState = ParseCompactDrainCursor(cursor, TEAMS_CURSOR_PREFIX);
        const passEndIso = cursorState.Drain?.PassEnd ?? effectiveNow.toISOString();
        const windowStartIso =
            cursorState.Watermark ??
            new Date(effectiveNowMs - INITIAL_CHAT_LOOKBACK_HOURS * 3600000).toISOString();
        const resumeKey = cursorState.Drain?.TargetKey ?? null;

        const items: ObservedWorkSurfaceItem[] = [];
        const ownerExternalId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;
        let attemptedTargets = 0;
        let succeededTargets = 0;
        let firstError: Error | null = null;
        let nextDrain: { PassEnd: string; TargetKey: string; Before: string | null } | undefined;

        const channelTargets: Array<{
            key: string;
            endpoint: string;
            canonicalKey: string;
            selectedKey: string;
            name?: string;
            isDirectMessage: boolean;
        }> = [];
        for (const ch of selectedChannels) {
            // F13: refuse direct-message/group-chat IDs placed in SelectedChannelsJSON fail-closed
            if (IsDirectMessageChannelId(ch.id)) {
                continue;
            }
            const ref = ParseTeamsChannelRef(ch.id);
            if (!ref || IsDirectMessageChannelId(ref.ChannelID)) {
                continue;
            }
            const canonicalKey = `${ref.TeamID}::${ref.ChannelID}`;
            const rawSelectionKey = ch.id.trim();
            if (
                excludedChannels.has(rawSelectionKey.toLowerCase()) ||
                excludedChannels.has(canonicalKey.toLowerCase()) ||
                excludedChannels.has(ref.ChannelID.toLowerCase()) ||
                (ch.name && excludedChannels.has(ch.name.trim().toLowerCase()))
            ) {
                continue;
            }
            channelTargets.push({
                key: `c:${canonicalKey}`,
                endpoint: assertTeamsGraphRoute(
                    `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(ref.TeamID)}/channels/${encodeURIComponent(ref.ChannelID)}/messages/delta`,
                    '/v1.0/teams/',
                    7
                ),
                canonicalKey,
                selectedKey: rawSelectionKey,
                name: ch.name,
                isDirectMessage: false,
            });
        }
        channelTargets.sort((a, b) => CompareTargetKeys(a.key, b.key));

        const processTarget = async (target: {
            key: string;
            endpoint: string;
            canonicalKey: string;
            selectedKey: string;
            name?: string;
            isDirectMessage: boolean;
        }): Promise<boolean> => {
            if (resumeKey && target.key < resumeKey) {
                return true;
            }
            const hasBefore = Boolean(resumeKey && target.key === resumeKey && cursorState.Drain?.Before);
            const rawBefore = hasBefore ? (cursorState.Drain?.Before as string) : null;
            const channelResumeUrl =
                !target.isDirectMessage && rawBefore
                    ? decodeTeamsChannelNextLinkToken(target.endpoint, rawBefore)
                    : null;
            const upperIso = target.isDirectMessage && rawBefore ? rawBefore : passEndIso;
            const upperExclusive = target.isDirectMessage && Boolean(rawBefore);
            if (items.length >= maxItems) {
                nextDrain = {
                    PassEnd: passEndIso,
                    TargetKey: target.key,
                    Before: rawBefore,
                };
                return false;
            }

            attemptedTargets++;
            try {
                const fetched = await this.fetchTeamsMessagesWindow(
                    oauth.AccessToken,
                    target.endpoint,
                    target.canonicalKey,
                    target.selectedKey,
                    target.name,
                    target.isDirectMessage,
                    windowStartIso,
                    upperIso,
                    upperExclusive,
                    channelResumeUrl,
                    maxItems - items.length,
                    ownerExternalId
                );
                succeededTargets++;
                items.push(...fetched.Items);
                if (fetched.HasMoreOlder && fetched.ResumeBefore) {
                    nextDrain = {
                        PassEnd: passEndIso,
                        TargetKey: target.key,
                        Before: fetched.ResumeBefore,
                    };
                    return false;
                }
            } catch (err) {
                const errorObj = err instanceof Error ? err : new Error(String(err));
                if (!firstError) {
                    firstError = errorObj;
                }
                // ADV-20: If a persisted Graph @odata.nextLink expires or is rejected (400/410), clear the stale
                // resume token and checkpoint from the start of the channel window instead of looping forever.
                const isExpiredChannelNextLink =
                    Boolean(channelResumeUrl) &&
                    err instanceof ChatSurfaceHttpError &&
                    (err.StatusCode === 400 || err.StatusCode === 410);
                if (isExpiredChannelNextLink) {
                    LogError(`TeamsChatSurface: persisted @odata.nextLink expired for '${target.canonicalKey}' (${err.StatusCode}); resetting channel drain to pass start.`);
                    nextDrain = {
                        PassEnd: passEndIso,
                        TargetKey: target.key,
                        Before: null,
                    };
                    return false;
                }
                if (IsPermanentChatTargetError(err)) {
                    LogError(`TeamsChatSurface: permanent failure on '${target.canonicalKey}' (skipping broken target): ${errorObj.message}`);
                    return true;
                }
                LogError(`TeamsChatSurface: transient failure on '${target.canonicalKey}' (checkpointing for retry): ${errorObj.message}`);
                nextDrain = {
                    PassEnd: passEndIso,
                    TargetKey: target.key,
                    Before: rawBefore,
                };
                return false;
            }
            return true;
        };

        // 1. Sync explicitly selected Teams channels in stable sorted TargetKey order
        let keepGoing = true;
        for (const target of channelTargets) {
            keepGoing = await processTarget(target);
            if (!keepGoing) {
                break;
            }
        }

        // 2. Sync 1:1 / group chats ONLY when IncludeDirectMessages is ON (stable sorted order)
        if (keepGoing && includeDMs) {
            const chatTargets = (await this.listUserChats(oauth.AccessToken))
                .filter((chat) => IsSafeTeamsPathSegment(chat.id) && !excludedChannels.has(chat.id.toLowerCase()))
                .map((chat) => ({
                    key: `d:${chat.id}`,
                    endpoint: assertTeamsGraphRoute(
                        `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(chat.id)}/messages`,
                        '/v1.0/me/chats/',
                        5
                    ),
                    canonicalKey: chat.id,
                    selectedKey: chat.id,
                    name: chat.topic ?? undefined,
                    isDirectMessage: true,
                }))
                .sort((a, b) => CompareTargetKeys(a.key, b.key));
            for (const chat of chatTargets) {
                keepGoing = await processTarget(chat);
                if (!keepGoing) {
                    break;
                }
            }
        }

        if (attemptedTargets > 0 && succeededTargets === 0 && firstError) {
            throw firstError;
        }

        const nextCursor = nextDrain
            ? FormatCompactDrainCursor(TEAMS_CURSOR_PREFIX, {
                  Watermark: windowStartIso,
                  Drain: nextDrain,
              })
            : FormatCompactDrainCursor(TEAMS_CURSOR_PREFIX, {
                  Watermark: passEndIso,
              });

        return {
            Items: items,
            NextCursor: nextCursor,
        };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const ownerExternalId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;

        if (externalItemKey.startsWith('chat:')) {
            const rest = externalItemKey.slice('chat:'.length);
            const lastSep = rest.lastIndexOf(':');
            if (lastSep <= 0 || lastSep === rest.length - 1) {
                return null;
            }
            const chatId = rest.slice(0, lastSep);
            const msgId = rest.slice(lastSep + 1);
            if (!IsSafeTeamsPathSegment(chatId) || !IsSafeTeamsPathSegment(msgId)) {
                return null;
            }
            const chatMsgUrl = assertTeamsGraphRoute(
                `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(msgId)}`,
                '/v1.0/me/chats/',
                6
            );
            const msg = await FetchChatJson<GraphTeamsMessage>(
                chatMsgUrl,
                oauth.AccessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams chat message fetch'
            );
            return mapGraphTeamsMessage(msg, chatId, chatId, undefined, true, ownerExternalId);
        }

        if (externalItemKey.startsWith('channel:')) {
            const rest = externalItemKey.slice('channel:'.length);
            const lastSep = rest.lastIndexOf(':');
            if (lastSep <= 0 || lastSep === rest.length - 1) {
                return null;
            }
            const scopeKey = rest.slice(0, lastSep);
            const msgId = rest.slice(lastSep + 1);
            const ref = ParseTeamsChannelRef(scopeKey);
            if (!ref || !IsSafeTeamsPathSegment(msgId)) {
                return null;
            }
            const channelMsgUrl = assertTeamsGraphRoute(
                `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(ref.TeamID)}/channels/${encodeURIComponent(ref.ChannelID)}/messages/${encodeURIComponent(msgId)}`,
                '/v1.0/teams/',
                7
            );
            const msg = await FetchChatJson<GraphTeamsMessage>(
                channelMsgUrl,
                oauth.AccessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams channel message fetch'
            );
            return mapGraphTeamsMessage(msg, scopeKey, scopeKey, undefined, false, ownerExternalId);
        }

        return null;
    }

    public override async VerifyNotification(
        _headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        const secret = expectedSecret?.trim() ?? '';
        if (!secret) {
            return { Valid: false, Reason: 'Teams Graph notification clientState verification secret is not configured.' };
        }
        const payload = SafeJSONParse<GraphTeamsNotificationPayload>(rawBody);
        if (!payload || !Array.isArray(payload.value) || payload.value.length === 0) {
            return { Valid: false, Reason: 'Empty or malformed Teams Graph notification payload.' };
        }
        const itemKeys: string[] = [];
        let subId: string | null = null;
        for (const notif of payload.value) {
            const actual = notif.clientState ?? '';
            if (!actual || !ConstantTimeEqual(actual, secret)) {
                return { Valid: false, Reason: 'Teams Graph notification clientState mismatch.' };
            }
            if (notif.subscriptionId && !subId) {
                subId = notif.subscriptionId;
            }
            const resolvedKey = parseTeamsNotificationResourceKey(notif.resource, notif.resourceData?.id);
            if (resolvedKey) {
                itemKeys.push(resolvedKey);
            } else if (notif.resourceData?.id) {
                itemKeys.push(notif.resourceData.id);
            }
        }
        return { Valid: true, ExternalItemKeys: itemKeys, SubscriptionExternalID: subId };
    }

    /**
     * Lists ALL members of a Microsoft Teams channel with emails so `bizapps-collaboration`
     * channel bindings can verify every member maps to an MJ user (Collaboration D6/U3).
     * Fails closed by throwing on blank IDs or if pagination exceeds the cap, and preserves
     * member rows lacking IDs as unmatched entries so they are never silently dropped.
     */
    public async ListChannelMemberIdentities(
        oauth: WorkSurfaceOAuthContext,
        teamId: string,
        channelId: string
    ): Promise<ChatChannelMemberIdentity[]> {
        const cleanTeam = teamId.trim();
        const cleanChannel = channelId.trim();
        if (!cleanTeam || !cleanChannel) {
            throw new Error('Teams ListChannelMemberIdentities requires non-empty teamId and channelId.');
        }
        const identities: ChatChannelMemberIdentity[] = [];
        let nextUrl: string | undefined =
            `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(cleanTeam)}/channels/${encodeURIComponent(cleanChannel)}/members`;
        let unknownCounter = 0;
        for (let page = 0; page < MAX_CHANNEL_MEMBER_PAGES && nextUrl; page++) {
            const resp = await FetchChatJson<GraphPagedResponse<GraphTeamsChannelMember>>(
                nextUrl,
                oauth.AccessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams channel members'
            );
            for (const m of resp.value ?? []) {
                const uid = m.userId?.trim() || m.id?.trim() || `unidentified-member-${++unknownCounter}`;
                const odataType = (m['@odata.type'] ?? '').toLowerCase();
                const rolesLower = (m.roles ?? []).map((r) => r.toLowerCase());
                const isBot =
                    rolesLower.includes('bot') ||
                    (odataType.length > 0 && !odataType.includes('aaduserconversationmember'));
                identities.push({
                    PlatformUserID: uid,
                    Email: m.email?.trim() || null,
                    DisplayName: m.displayName?.trim() || null,
                    IsBot: isBot,
                });
            }
            nextUrl = resp['@odata.nextLink'];
        }

        if (nextUrl) {
            throw new ChannelMembershipTruncatedError('Teams', `${cleanTeam}::${cleanChannel}`, identities.length);
        }

        return identities;
    }

    private async fetchTeamsMessagesWindow(
        accessToken: string,
        baseEndpoint: string,
        canonicalScopeKey: string,
        selectedChannelKey: string,
        channelName: string | undefined,
        isDirectMessage: boolean,
        sinceIso: string,
        upperBoundIso: string,
        upperExclusive: boolean,
        resumeNextLinkUrl: string | null,
        remainingLimit: number,
        ownerExternalId: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; ResumeBefore: string | null; HasMoreOlder: boolean }> {
        const sinceMs = Date.parse(sinceIso);
        const upperBoundMs = Date.parse(upperBoundIso);
        const pageTop = Math.min(MAX_GRAPH_TEAMS_TOP, Math.max(1, remainingLimit));
        // Use strictly documented Microsoft Graph $filter operators:
        // - Chats (`/me/chats/{id}/messages`): `gt` and `lt` with `$orderby=lastModifiedDateTime desc`
        //   (never `le`; add +1ms when inclusive so passEnd messages are included).
        // - Channels (`/teams/{t}/channels/{c}/messages/delta`): documented single lower bound
        //   `lastModifiedDateTime gt <since>` with passEnd enforced in-memory and Graph `@odata.nextLink`
        //   persisted as the multi-pass drain token so deep backlogs resume directly without re-scanning
        //   or hitting any page-depth cap (ADV-19).
        let nextUrl: string | undefined;
        if (isDirectMessage) {
            const upperLtIso =
                !upperExclusive && Number.isFinite(upperBoundMs)
                    ? new Date(upperBoundMs + 1).toISOString()
                    : upperBoundIso;
            const filterExpr = `lastModifiedDateTime gt ${sinceIso} and lastModifiedDateTime lt ${upperLtIso}`;
            nextUrl = `${baseEndpoint}?$top=${pageTop}&$filter=${encodeURIComponent(filterExpr)}&$orderby=lastModifiedDateTime%20desc`;
        } else if (resumeNextLinkUrl) {
            nextUrl = resumeNextLinkUrl;
        } else {
            const filterExpr = `lastModifiedDateTime gt ${sinceIso}`;
            nextUrl = `${baseEndpoint}?$top=${pageTop}&$filter=${encodeURIComponent(filterExpr)}`;
        }

        const collected: ObservedWorkSurfaceItem[] = [];
        let oldestRawMs: number | null = null;
        let hasMoreOlder = false;
        let nextChannelResumeToken: string | null = null;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl; page++) {
            const data = await FetchChatJson<GraphPagedResponse<GraphTeamsMessage>>(
                nextUrl,
                accessToken,
                ['graph.microsoft.com'],
                isDirectMessage ? 'Microsoft Graph Teams chat messages' : 'Microsoft Graph Teams channel messages'
            );
            let sawOlderThanSince = false;
            let stoppedEarlyInPage = false;

            for (const raw of data.value ?? []) {
                const tsStr = raw.lastModifiedDateTime ?? raw.createdDateTime;
                const tsMs = tsStr ? Date.parse(tsStr) : NaN;
                if (Number.isFinite(tsMs)) {
                    if (Number.isFinite(upperBoundMs)) {
                        if (upperExclusive ? tsMs >= upperBoundMs : tsMs > upperBoundMs) {
                            continue;
                        }
                    }
                    if (Number.isFinite(sinceMs) && tsMs <= sinceMs) {
                        sawOlderThanSince = true;
                        continue;
                    }
                }
                const mapped = mapGraphTeamsMessage(
                    raw,
                    canonicalScopeKey,
                    selectedChannelKey,
                    channelName,
                    isDirectMessage,
                    ownerExternalId
                );
                if (!mapped) {
                    // Track oldest raw ts for skipped/unmappable messages so filtered DM pages advance
                    if (Number.isFinite(tsMs) && (oldestRawMs === null || tsMs < oldestRawMs)) {
                        oldestRawMs = tsMs;
                    }
                    continue;
                }
                // For DMs (newest-first ordered), check budget BEFORE advancing oldestRawMs so the
                // boundary message is never dropped (ADV-17). For channel delta pages, complete the
                // current page (sized <= remainingLimit via $top) so resuming at @odata.nextLink
                // never drops any message from the current page.
                if (isDirectMessage && collected.length >= remainingLimit) {
                    stoppedEarlyInPage = true;
                    break;
                }
                collected.push(mapped);
                if (Number.isFinite(tsMs) && (oldestRawMs === null || tsMs < oldestRawMs)) {
                    oldestRawMs = tsMs;
                }
            }

            if (isDirectMessage && sawOlderThanSince) {
                break;
            }
            if (stoppedEarlyInPage) {
                hasMoreOlder = true;
                break;
            }
            const rawNextLink = data['@odata.nextLink']?.trim();
            if (!rawNextLink) {
                break;
            }
            if (!isDirectMessage) {
                const remainingAfterPage = remainingLimit - collected.length;
                if (
                    collected.length >= remainingLimit ||
                    remainingAfterPage < pageTop ||
                    page === MAX_CHAT_SYNC_PAGES - 1
                ) {
                    nextChannelResumeToken = encodeTeamsChannelNextLinkToken(baseEndpoint, rawNextLink);
                    hasMoreOlder = true;
                    break;
                }
            } else if (collected.length >= remainingLimit || page === MAX_CHAT_SYNC_PAGES - 1) {
                hasMoreOlder = true;
                break;
            }
            nextUrl = rawNextLink;
        }

        const resumeBefore = isDirectMessage
            ? oldestRawMs !== null
                ? new Date(oldestRawMs).toISOString()
                : null
            : nextChannelResumeToken;

        return {
            Items: collected,
            ResumeBefore: resumeBefore,
            HasMoreOlder: hasMoreOlder,
        };
    }

    private async listUserChats(
        accessToken: string
    ): Promise<Array<{ id: string; topic?: string | null }>> {
        const chats: Array<{ id: string; topic?: string | null }> = [];
        // Omit `$filter` on `/me/chats` (unsupported `chatType` filter returns HTTP 400 on Graph);
        // filter `oneOnOne` and `group` chats client-side instead.
        let nextUrl: string | undefined = `${MS_GRAPH_API_BASE}/me/chats?$top=${MAX_GRAPH_TEAMS_TOP}`;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl && chats.length < MAX_DM_CONVERSATIONS_PER_SYNC; page++) {
            const data = await FetchChatJson<GraphPagedResponse<GraphTeamsChat>>(
                nextUrl,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams user chats'
            );
            for (const c of data.value ?? []) {
                const isDirectOrGroup = !c.chatType || c.chatType === 'oneOnOne' || c.chatType === 'group';
                if (isDirectOrGroup && c.id && c.id.trim() && chats.length < MAX_DM_CONVERSATIONS_PER_SYNC) {
                    chats.push({ id: c.id.trim(), topic: c.topic ?? null });
                }
            }
            nextUrl = data['@odata.nextLink'];
        }

        return chats;
    }
}
