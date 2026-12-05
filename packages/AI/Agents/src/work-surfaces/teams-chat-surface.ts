import { LogError, type UserInfo } from '@memberjunction/core';
import type {
    MJUserWorkSurfacePreferenceEntity,
    WorkActivityParticipant,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { BaseWorkSurfaceSource } from './base-work-surface-source';
import {
    BuildExcludedChannelSet,
    ChannelMembershipTruncatedError,
    type ChatChannelMemberIdentity,
    ConstantTimeEqual,
    FetchChatJson,
    FormatCompactWatermarkCursor,
    INITIAL_CHAT_LOOKBACK_HOURS,
    MAX_CHANNEL_MEMBER_PAGES,
    MAX_CHAT_SYNC_PAGES,
    MAX_CHAT_TITLE_CHARS,
    MAX_DM_CONVERSATIONS_PER_SYNC,
    MAX_GRAPH_TEAMS_TOP,
    ParseCompactWatermarkCursor,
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
/** Compact watermark prefix for `UserWorkSurfacePreference.SyncCursor` (always < 40 chars). */
const TEAMS_CURSOR_PREFIX = 'teams-v1';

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
        return {
            TeamID: trimmed.slice(0, doubleColon).trim(),
            ChannelID: trimmed.slice(doubleColon + 2).trim(),
        };
    }
    const slash = trimmed.indexOf('/');
    if (slash > 0 && slash + 1 < trimmed.length) {
        return {
            TeamID: trimmed.slice(0, slash).trim(),
            ChannelID: trimmed.slice(slash + 1).trim(),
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
        // Preserve the user's raw selected channel key so BaseWorkSurfaceSource's selection check
        // matches regardless of whether the user stored `teamId::channelId` or `teamId/channelId`.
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
 * persists a compact single-ISO watermark cursor (`teams-v1:<iso>`, always < 40 chars — never
 * overflowing `SyncCursor NVARCHAR(1000)`), holds the cursor if any channel/chat is truncated
 * or fails, clamps Graph `$top <= 50`, and fails closed on notifications missing `expectedSecret`.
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
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const includeDMs = Boolean(preference.IncludeDirectMessages);

        if (selectedChannels.length === 0 && !includeDMs) {
            return { Items: [], NextCursor: cursor };
        }

        const excludedChannels = BuildExcludedChannelSet(preference);
        const priorIso = ParseCompactWatermarkCursor(cursor, TEAMS_CURSOR_PREFIX);
        const sinceIso =
            priorIso ?? new Date(Date.now() - INITIAL_CHAT_LOOKBACK_HOURS * 3600000).toISOString();
        const sinceMs = Date.parse(sinceIso);

        const items: ObservedWorkSurfaceItem[] = [];
        const ownerExternalId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;
        let maxObservedMs = Number.isFinite(sinceMs) ? sinceMs : 0;
        let maxObservedIso: string | null = priorIso;
        let incomplete = false;
        let attemptedTargets = 0;
        let succeededTargets = 0;
        let firstError: Error | null = null;

        // 1. Sync explicitly selected Teams channels
        for (const ch of selectedChannels) {
            if (items.length >= maxItems) {
                incomplete = true;
                break;
            }
            const ref = ParseTeamsChannelRef(ch.id);
            if (!ref) {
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

            attemptedTargets++;
            try {
                const fetched = await this.fetchTeamsChannelMessages(
                    oauth.AccessToken,
                    ref.TeamID,
                    ref.ChannelID,
                    rawSelectionKey,
                    ch.name,
                    sinceMs,
                    maxItems - items.length,
                    ownerExternalId
                );
                succeededTargets++;
                items.push(...fetched.Items);
                if (fetched.Truncated) {
                    incomplete = true;
                }
                if (fetched.LatestMs > maxObservedMs) {
                    maxObservedMs = fetched.LatestMs;
                    maxObservedIso = new Date(fetched.LatestMs).toISOString();
                }
            } catch (err) {
                incomplete = true;
                const errorObj = err instanceof Error ? err : new Error(String(err));
                if (!firstError) {
                    firstError = errorObj;
                }
                LogError(`TeamsChatSurface: channel '${canonicalKey}' sync failed (holding cursor): ${errorObj.message}`);
            }
        }

        // 2. Sync 1:1 / group chats ONLY when IncludeDirectMessages is ON
        if (includeDMs && items.length < maxItems) {
            const chatList = await this.listUserChats(oauth.AccessToken);
            if (chatList.HasMore) {
                incomplete = true;
            }
            for (const chat of chatList.Chats) {
                if (items.length >= maxItems) {
                    incomplete = true;
                    break;
                }
                if (excludedChannels.has(chat.id.toLowerCase())) {
                    continue;
                }
                attemptedTargets++;
                try {
                    const fetched = await this.fetchChatMessages(
                        oauth.AccessToken,
                        chat.id,
                        chat.topic ?? undefined,
                        sinceMs,
                        maxItems - items.length,
                        ownerExternalId
                    );
                    succeededTargets++;
                    items.push(...fetched.Items);
                    if (fetched.Truncated) {
                        incomplete = true;
                    }
                    if (fetched.LatestMs > maxObservedMs) {
                        maxObservedMs = fetched.LatestMs;
                        maxObservedIso = new Date(fetched.LatestMs).toISOString();
                    }
                } catch (err) {
                    incomplete = true;
                    const errorObj = err instanceof Error ? err : new Error(String(err));
                    if (!firstError) {
                        firstError = errorObj;
                    }
                    LogError(`TeamsChatSurface: chat '${chat.id}' sync failed (holding cursor): ${errorObj.message}`);
                }
            }
        } else if (includeDMs && items.length >= maxItems) {
            incomplete = true;
        }

        if (attemptedTargets > 0 && succeededTargets === 0 && firstError) {
            throw firstError;
        }

        const nextCursor =
            !incomplete && maxObservedIso
                ? FormatCompactWatermarkCursor(TEAMS_CURSOR_PREFIX, maxObservedIso)
                : cursor;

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
            // Teams chat IDs themselves contain ':' (e.g. `19:...@thread.v2`), while the trailing
            // message ID is separated by the final ':'.
            const lastSep = rest.lastIndexOf(':');
            if (lastSep <= 0 || lastSep === rest.length - 1) {
                return null;
            }
            const chatId = rest.slice(0, lastSep);
            const msgId = rest.slice(lastSep + 1);
            const msg = await FetchChatJson<GraphTeamsMessage>(
                `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(msgId)}`,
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
            if (!ref) {
                return null;
            }
            const msg = await FetchChatJson<GraphTeamsMessage>(
                `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(ref.TeamID)}/channels/${encodeURIComponent(ref.ChannelID)}/messages/${encodeURIComponent(msgId)}`,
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
     * Fails closed by throwing on blank IDs or if pagination exceeds the cap.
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
        for (let page = 0; page < MAX_CHANNEL_MEMBER_PAGES && nextUrl; page++) {
            const resp = await FetchChatJson<GraphPagedResponse<GraphTeamsChannelMember>>(
                nextUrl,
                oauth.AccessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams channel members'
            );
            for (const m of resp.value ?? []) {
                const uid = m.userId?.trim() || m.id?.trim();
                if (!uid) {
                    continue;
                }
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

    private async fetchTeamsChannelMessages(
        accessToken: string,
        teamId: string,
        channelId: string,
        selectedChannelKey: string,
        channelName: string | undefined,
        sinceMs: number,
        remainingLimit: number,
        ownerExternalId: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; LatestMs: number; Truncated: boolean }> {
        const canonicalScopeKey = `${teamId}::${channelId}`;
        const top = Math.min(MAX_GRAPH_TEAMS_TOP, Math.max(1, remainingLimit));
        let nextUrl: string | undefined =
            `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages?$top=${top}`;

        const collected: ObservedWorkSurfaceItem[] = [];
        let latestMs = Number.isFinite(sinceMs) ? sinceMs : 0;
        let truncated = false;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl; page++) {
            const data = await FetchChatJson<GraphPagedResponse<GraphTeamsMessage>>(
                nextUrl,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams channel messages'
            );
            let sawOlderThanSince = false;
            for (const raw of data.value ?? []) {
                const tsStr = raw.lastModifiedDateTime ?? raw.createdDateTime;
                const tsMs = tsStr ? Date.parse(tsStr) : NaN;
                if (Number.isFinite(sinceMs) && Number.isFinite(tsMs) && tsMs <= sinceMs) {
                    sawOlderThanSince = true;
                    continue;
                }
                const mapped = mapGraphTeamsMessage(
                    raw,
                    canonicalScopeKey,
                    selectedChannelKey,
                    channelName,
                    false,
                    ownerExternalId
                );
                if (!mapped) {
                    continue;
                }
                if (collected.length >= remainingLimit) {
                    truncated = true;
                    break;
                }
                collected.push(mapped);
                if (Number.isFinite(tsMs) && tsMs > latestMs) {
                    latestMs = tsMs;
                }
            }
            if (sawOlderThanSince || !data['@odata.nextLink']) {
                nextUrl = undefined;
                break;
            }
            if (truncated || collected.length >= remainingLimit || page === MAX_CHAT_SYNC_PAGES - 1) {
                truncated = true;
                break;
            }
            nextUrl = data['@odata.nextLink'];
        }

        return { Items: collected, LatestMs: latestMs, Truncated: truncated };
    }

    private async listUserChats(
        accessToken: string
    ): Promise<{ Chats: Array<{ id: string; topic?: string | null }>; HasMore: boolean }> {
        const chats: Array<{ id: string; topic?: string | null }> = [];
        let nextUrl: string | undefined =
            `${MS_GRAPH_API_BASE}/me/chats?$top=${Math.min(MAX_GRAPH_TEAMS_TOP, MAX_DM_CONVERSATIONS_PER_SYNC)}&$filter=${encodeURIComponent("chatType eq 'oneOnOne' or chatType eq 'group'")}`;
        let hasMore = false;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl && chats.length < MAX_DM_CONVERSATIONS_PER_SYNC; page++) {
            const data = await FetchChatJson<GraphPagedResponse<GraphTeamsChat>>(
                nextUrl,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams user chats'
            );
            for (const c of data.value ?? []) {
                if (c.id && c.id.trim() && chats.length < MAX_DM_CONVERSATIONS_PER_SYNC) {
                    chats.push({ id: c.id.trim(), topic: c.topic ?? null });
                }
            }
            const next = data['@odata.nextLink'];
            if (!next) {
                break;
            }
            if (chats.length >= MAX_DM_CONVERSATIONS_PER_SYNC || page === MAX_CHAT_SYNC_PAGES - 1) {
                hasMore = true;
                break;
            }
            nextUrl = next;
        }

        return { Chats: chats, HasMore: hasMore };
    }

    private async fetchChatMessages(
        accessToken: string,
        chatId: string,
        topic: string | undefined,
        sinceMs: number,
        remainingLimit: number,
        ownerExternalId: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; LatestMs: number; Truncated: boolean }> {
        const top = Math.min(MAX_GRAPH_TEAMS_TOP, Math.max(1, remainingLimit));
        let nextUrl: string | undefined =
            `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(chatId)}/messages?$top=${top}`;

        const collected: ObservedWorkSurfaceItem[] = [];
        let latestMs = Number.isFinite(sinceMs) ? sinceMs : 0;
        let truncated = false;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl; page++) {
            const data = await FetchChatJson<GraphPagedResponse<GraphTeamsMessage>>(
                nextUrl,
                accessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams chat messages'
            );
            let sawOlderThanSince = false;
            for (const raw of data.value ?? []) {
                const tsStr = raw.lastModifiedDateTime ?? raw.createdDateTime;
                const tsMs = tsStr ? Date.parse(tsStr) : NaN;
                if (Number.isFinite(sinceMs) && Number.isFinite(tsMs) && tsMs <= sinceMs) {
                    sawOlderThanSince = true;
                    continue;
                }
                const mapped = mapGraphTeamsMessage(
                    raw,
                    chatId,
                    chatId,
                    topic,
                    true,
                    ownerExternalId
                );
                if (!mapped) {
                    continue;
                }
                if (collected.length >= remainingLimit) {
                    truncated = true;
                    break;
                }
                collected.push(mapped);
                if (Number.isFinite(tsMs) && tsMs > latestMs) {
                    latestMs = tsMs;
                }
            }
            if (sawOlderThanSince || !data['@odata.nextLink']) {
                nextUrl = undefined;
                break;
            }
            if (truncated || collected.length >= remainingLimit || page === MAX_CHAT_SYNC_PAGES - 1) {
                truncated = true;
                break;
            }
            nextUrl = data['@odata.nextLink'];
        }

        return { Items: collected, LatestMs: latestMs, Truncated: truncated };
    }
}
