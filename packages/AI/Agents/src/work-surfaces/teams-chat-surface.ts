import type { UserInfo } from '@memberjunction/core';
import type {
    MJUserWorkSurfacePreferenceEntity,
    WorkActivityParticipant,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { BaseWorkSurfaceSource } from './base-work-surface-source';
import {
    BuildExcludedChannelSet,
    type ChatChannelMemberIdentity,
    ChatSurfaceHttpError,
    ConstantTimeEqual,
    FetchChatJson,
    INITIAL_CHAT_LOOKBACK_HOURS,
    MAX_CHAT_SYNC_PAGES,
    MAX_CHAT_TITLE_CHARS,
    MAX_DM_CONVERSATIONS_PER_SYNC,
    ParseChatCursorState,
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
    id?: string;
    userId?: string;
    displayName?: string;
    email?: string;
}

interface GraphTeamsNotificationPayload {
    value?: Array<{
        subscriptionId?: string;
        clientState?: string;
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

function mapGraphTeamsMessage(
    msg: GraphTeamsMessage,
    scopeKey: string,
    channelName: string | undefined,
    isDirectMessage: boolean,
    ownerExternalId: string | null,
    ownerDisplayName: string | null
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

    const ownerLower = ownerDisplayName?.trim().toLowerCase() ?? '';
    const isMention =
        !isDirectMessage &&
        (msg.mentions ?? []).some((m) => {
            const mentionedId = m.mentioned?.user?.id?.trim();
            const mentionedName = m.mentioned?.user?.displayName?.trim().toLowerCase();
            return (
                (Boolean(ownerExternalId) && mentionedId === ownerExternalId) ||
                (Boolean(ownerLower) && mentionedName === ownerLower)
            );
        });

    const subject =
        msg.subject?.trim() ||
        (isDirectMessage
            ? `Teams chat${channelName ? `: ${channelName}` : ''}`
            : `Teams message${channelName ? ` in ${channelName}` : ''}`);
    const occurredRaw = msg.createdDateTime ?? msg.lastModifiedDateTime;
    const occurredAt = occurredRaw ? new Date(occurredRaw) : new Date();

    const externalItemKey = isDirectMessage
        ? `chat:${scopeKey}:${id}`
        : `channel:${scopeKey}:${id}`;

    return {
        ExternalItemKey: externalItemKey,
        ExternalThreadKey: msg.replyToId?.trim() ? `${scopeKey}:${msg.replyToId.trim()}` : null,
        ChannelOrFolderKey: scopeKey,
        ActivityKind: isDirectMessage ? 'Direct Message' : isMention ? 'Mention' : 'Chat Message',
        SubjectOrTitle: subject.slice(0, MAX_CHAT_TITLE_CHARS),
        Participants: participants,
        OccurredAt: Number.isFinite(occurredAt.getTime()) ? occurredAt : new Date(),
        DeepLinkURL: msg.webUrl?.trim() || null,
        SensitivityLabel: null,
        IsPrivate: false,
        IsDirectMessage: isDirectMessage,
        SenderAddress: senderId ?? senderName,
        FolderOrLabelKeys: [scopeKey, ...(channelName ? [channelName] : [])],
        SnippetForSummary: plainText || null,
    };
}

/**
 * Microsoft Teams chat & channels work surface driver (`TeamsChatSurface`, Wave 10 / §8A).
 *
 * Uses strictly the owning user's own Microsoft 365 Graph OAuth token, enforces per-channel
 * selection (`SelectedChannelsJSON` with `"teamId::channelId"`) fail-closed, gates 1:1/group
 * chats behind the separate `IncludeDirectMessages` switch, recovers from 404/410 expired delta
 * cursors, and fails closed on webhook notifications missing `expectedSecret`.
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
        ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const includeDMs = Boolean(preference.IncludeDirectMessages);

        if (selectedChannels.length === 0 && !includeDMs) {
            return { Items: [], NextCursor: cursor };
        }

        const excludedChannels = BuildExcludedChannelSet(preference);
        const cursorState = ParseChatCursorState(cursor);
        const items: ObservedWorkSurfaceItem[] = [];
        const ownerExternalId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;
        const ownerDisplayName = ownerUser.Name?.trim() || null;
        const sinceIso = new Date(Date.now() - INITIAL_CHAT_LOOKBACK_HOURS * 3600000).toISOString();

        // 1. Sync explicitly selected Teams channels
        for (const ch of selectedChannels) {
            if (items.length >= maxItems) {
                break;
            }
            const ref = ParseTeamsChannelRef(ch.id);
            if (!ref) {
                continue;
            }
            const canonicalKey = `${ref.TeamID}::${ref.ChannelID}`;
            if (
                excludedChannels.has(canonicalKey.toLowerCase()) ||
                excludedChannels.has(ref.ChannelID.toLowerCase()) ||
                (ch.name && excludedChannels.has(ch.name.trim().toLowerCase()))
            ) {
                continue;
            }

            const existingCursor = cursorState.channels[canonicalKey] ?? null;
            const fetched = await this.fetchTeamsChannelDelta(
                oauth.AccessToken,
                ref.TeamID,
                ref.ChannelID,
                ch.name,
                existingCursor,
                sinceIso,
                maxItems - items.length,
                ownerExternalId,
                ownerDisplayName
            );
            items.push(...fetched.Items);
            if (fetched.NextCursor) {
                cursorState.channels[canonicalKey] = fetched.NextCursor;
            }
        }

        // 2. Sync 1:1 / group chats ONLY when IncludeDirectMessages is ON
        if (includeDMs && items.length < maxItems) {
            const chats = await this.listUserChats(oauth.AccessToken);
            for (const chat of chats.slice(0, MAX_DM_CONVERSATIONS_PER_SYNC)) {
                if (items.length >= maxItems) {
                    break;
                }
                if (excludedChannels.has(chat.id.toLowerCase())) {
                    continue;
                }
                const since = cursorState.dms[chat.id] ?? sinceIso;
                const fetched = await this.fetchChatMessages(
                    oauth.AccessToken,
                    chat.id,
                    chat.topic ?? undefined,
                    since,
                    maxItems - items.length,
                    ownerExternalId,
                    ownerDisplayName
                );
                items.push(...fetched.Items);
                if (fetched.LatestIso) {
                    cursorState.dms[chat.id] = fetched.LatestIso;
                }
            }
        }

        return {
            Items: items,
            NextCursor: JSON.stringify(cursorState),
        };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const ownerExternalId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;
        const ownerDisplayName = ownerUser.Name?.trim() || null;

        if (externalItemKey.startsWith('chat:')) {
            const rest = externalItemKey.slice('chat:'.length);
            const sep = rest.indexOf(':');
            if (sep <= 0 || sep === rest.length - 1) {
                return null;
            }
            const chatId = rest.slice(0, sep);
            const msgId = rest.slice(sep + 1);
            const msg = await FetchChatJson<GraphTeamsMessage>(
                `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(msgId)}`,
                oauth.AccessToken,
                ['graph.microsoft.com'],
                'Microsoft Graph Teams chat message fetch'
            );
            return mapGraphTeamsMessage(msg, chatId, undefined, true, ownerExternalId, ownerDisplayName);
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
            return mapGraphTeamsMessage(msg, scopeKey, undefined, false, ownerExternalId, ownerDisplayName);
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
            if (notif.resourceData?.id) {
                itemKeys.push(notif.resourceData.id);
            }
        }
        return { Valid: true, ExternalItemKeys: itemKeys, SubscriptionExternalID: subId };
    }

    /**
     * Lists members of a Microsoft Teams channel with emails so `bizapps-collaboration` channel
     * bindings can verify every member maps to an MJ user (suspending fail-closed when any member
     * is unmatched, per Collaboration D6/U3).
     */
    public async ListChannelMemberIdentities(
        oauth: WorkSurfaceOAuthContext,
        teamId: string,
        channelId: string
    ): Promise<ChatChannelMemberIdentity[]> {
        const cleanTeam = teamId.trim();
        const cleanChannel = channelId.trim();
        if (!cleanTeam || !cleanChannel) {
            return [];
        }
        const identities: ChatChannelMemberIdentity[] = [];
        let nextUrl: string | undefined =
            `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(cleanTeam)}/channels/${encodeURIComponent(cleanChannel)}/members`;
        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl; page++) {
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
                identities.push({
                    PlatformUserID: uid,
                    Email: m.email?.trim() || null,
                    DisplayName: m.displayName?.trim() || null,
                    IsBot: false,
                });
            }
            nextUrl = resp['@odata.nextLink'];
        }
        return identities;
    }

    private async fetchTeamsChannelDelta(
        accessToken: string,
        teamId: string,
        channelId: string,
        channelName: string | undefined,
        existingCursor: string | null,
        sinceIso: string,
        remainingLimit: number,
        ownerExternalId: string | null,
        ownerDisplayName: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; NextCursor: string | null }> {
        const scopeKey = `${teamId}::${channelId}`;
        const buildInitialUrl = (): string =>
            `${MS_GRAPH_API_BASE}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages/delta?$top=${Math.max(1, remainingLimit)}&$filter=${encodeURIComponent(`lastModifiedDateTime gt ${sinceIso}`)}`;

        const runDelta = async (startUrl: string): Promise<{ Items: ObservedWorkSurfaceItem[]; NextCursor: string | null }> => {
            const collected: ObservedWorkSurfaceItem[] = [];
            let nextUrl: string | undefined = startUrl;
            let nextCursor: string | null = null;
            for (let page = 0; page < MAX_CHAT_SYNC_PAGES && nextUrl && collected.length < remainingLimit; page++) {
                const data = await FetchChatJson<GraphPagedResponse<GraphTeamsMessage>>(
                    nextUrl,
                    accessToken,
                    ['graph.microsoft.com'],
                    'Microsoft Graph Teams channel delta'
                );
                for (const raw of data.value ?? []) {
                    if (collected.length >= remainingLimit) {
                        break;
                    }
                    const mapped = mapGraphTeamsMessage(
                        raw,
                        scopeKey,
                        channelName,
                        false,
                        ownerExternalId,
                        ownerDisplayName
                    );
                    if (mapped) {
                        collected.push(mapped);
                    }
                }
                if (data['@odata.deltaLink']) {
                    nextCursor = data['@odata.deltaLink'];
                    nextUrl = undefined;
                } else if (data['@odata.nextLink']) {
                    nextCursor = data['@odata.nextLink'];
                    nextUrl = data['@odata.nextLink'];
                } else {
                    nextUrl = undefined;
                }
            }
            return { Items: collected, NextCursor: nextCursor ?? existingCursor };
        };

        const initialUrl =
            existingCursor && existingCursor.startsWith('https://')
                ? existingCursor
                : buildInitialUrl();
        try {
            return await runDelta(initialUrl);
        } catch (err) {
            if (existingCursor && err instanceof ChatSurfaceHttpError && (err.StatusCode === 410 || err.StatusCode === 404)) {
                return runDelta(buildInitialUrl());
            }
            throw err;
        }
    }

    private async listUserChats(
        accessToken: string
    ): Promise<Array<{ id: string; topic?: string | null }>> {
        const url = `${MS_GRAPH_API_BASE}/me/chats?$top=${MAX_DM_CONVERSATIONS_PER_SYNC}&$filter=${encodeURIComponent("chatType eq 'oneOnOne' or chatType eq 'group'")}`;
        const data = await FetchChatJson<GraphPagedResponse<GraphTeamsChat>>(
            url,
            accessToken,
            ['graph.microsoft.com'],
            'Microsoft Graph Teams user chats'
        );
        return (data.value ?? [])
            .filter((c): c is { id: string; topic?: string | null } => Boolean(c.id && c.id.trim()))
            .map((c) => ({ id: c.id.trim(), topic: c.topic ?? null }));
    }

    private async fetchChatMessages(
        accessToken: string,
        chatId: string,
        topic: string | undefined,
        sinceIso: string,
        remainingLimit: number,
        ownerExternalId: string | null,
        ownerDisplayName: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; LatestIso: string | null }> {
        const url = `${MS_GRAPH_API_BASE}/me/chats/${encodeURIComponent(chatId)}/messages?$top=${Math.max(1, remainingLimit)}`;
        const data = await FetchChatJson<GraphPagedResponse<GraphTeamsMessage>>(
            url,
            accessToken,
            ['graph.microsoft.com'],
            'Microsoft Graph Teams chat messages'
        );
        const sinceMs = Date.parse(sinceIso);
        const collected: ObservedWorkSurfaceItem[] = [];
        let latestMs = Number.isFinite(sinceMs) ? sinceMs : 0;
        let latestIso: string | null = null;

        for (const raw of data.value ?? []) {
            const tsStr = raw.createdDateTime ?? raw.lastModifiedDateTime;
            const tsMs = tsStr ? Date.parse(tsStr) : NaN;
            if (Number.isFinite(sinceMs) && Number.isFinite(tsMs) && tsMs <= sinceMs) {
                continue;
            }
            if (Number.isFinite(tsMs) && tsMs > latestMs) {
                latestMs = tsMs;
                latestIso = new Date(tsMs).toISOString();
            }
            const mapped = mapGraphTeamsMessage(
                raw,
                chatId,
                topic,
                true,
                ownerExternalId,
                ownerDisplayName
            );
            if (mapped && collected.length < remainingLimit) {
                collected.push(mapped);
            }
        }
        return { Items: collected, LatestIso: latestIso };
    }
}
