import { createHmac } from 'crypto';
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
    ConstantTimeEqual,
    FetchChatJson,
    GetHeaderCaseInsensitive,
    INITIAL_CHAT_LOOKBACK_HOURS,
    MAX_CHAT_SYNC_PAGES,
    MAX_CHAT_TITLE_CHARS,
    MAX_DM_CONVERSATIONS_PER_SYNC,
    ParseChatCursorState,
} from './chat-surface-shared';
import {
    ParseWorkSurfaceSelectedChannels,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
} from './work-surface-types';

/** Slack Web API base URL. */
const SLACK_API_BASE = 'https://slack.com/api';
/** Slack webhook replay protection window (5 minutes, per Slack security spec). */
const SLACK_REPLAY_WINDOW_SECONDS = 300;

interface SlackApiResponseBase {
    ok?: boolean;
    error?: string;
    response_metadata?: { next_cursor?: string };
}

interface SlackMessage {
    ts?: string;
    thread_ts?: string;
    user?: string;
    bot_id?: string;
    subtype?: string;
    text?: string;
}

interface SlackHistoryResponse extends SlackApiResponseBase {
    messages?: SlackMessage[];
}

interface SlackConversationsListResponse extends SlackApiResponseBase {
    channels?: Array<{ id?: string; name?: string; is_im?: boolean; is_mpim?: boolean }>;
}

interface SlackChannelMembersResponse extends SlackApiResponseBase {
    members?: string[];
}

interface SlackUserInfoResponse extends SlackApiResponseBase {
    user?: {
        id?: string;
        is_bot?: boolean;
        real_name?: string;
        name?: string;
        profile?: { email?: string; display_name?: string; real_name?: string };
    };
}

interface SlackEventWebhookPayload {
    type?: string;
    event_id?: string;
    team_id?: string;
    event?: {
        type?: string;
        channel?: string;
        ts?: string;
    };
}

function parseSlackTimestampDate(ts: string | undefined): Date {
    if (!ts) {
        return new Date();
    }
    const seconds = Number(ts.split('.')[0]);
    return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
}

function mapSlackMessage(
    channelId: string,
    channelName: string | undefined,
    msg: SlackMessage,
    isDirectMessage: boolean,
    ownerSlackMentionHint?: string | null
): ObservedWorkSurfaceItem | null {
    const ts = msg.ts?.trim();
    if (!ts) {
        return null;
    }
    if (msg.subtype && msg.subtype !== 'thread_broadcast') {
        return null;
    }
    const text = (msg.text ?? '').trim();
    const senderId = msg.user?.trim() || msg.bot_id?.trim() || null;
    const isMention =
        !isDirectMessage &&
        Boolean(ownerSlackMentionHint && text.includes(`<@${ownerSlackMentionHint}>`));
    const participants: WorkActivityParticipant[] = senderId
        ? [{ name: senderId, address: senderId, role: 'from' }]
        : [];
    const label = channelName ? `#${channelName.replace(/^#/, '')}` : channelId;
    const titlePrefix = isDirectMessage ? 'Direct message' : `Message in ${label}`;

    return {
        ExternalItemKey: `${channelId}:${ts}`,
        ExternalThreadKey: msg.thread_ts?.trim() ? `${channelId}:${msg.thread_ts.trim()}` : null,
        ChannelOrFolderKey: channelId,
        ActivityKind: isDirectMessage ? 'Direct Message' : isMention ? 'Mention' : 'Chat Message',
        SubjectOrTitle: titlePrefix.slice(0, MAX_CHAT_TITLE_CHARS),
        Participants: participants,
        OccurredAt: parseSlackTimestampDate(ts),
        DeepLinkURL: `https://slack.com/app_redirect?channel=${encodeURIComponent(channelId)}&message_ts=${encodeURIComponent(ts)}`,
        SensitivityLabel: null,
        IsPrivate: false,
        IsDirectMessage: isDirectMessage,
        SenderAddress: senderId,
        FolderOrLabelKeys: [channelId, ...(channelName ? [channelName] : [])],
        SnippetForSummary: text || null,
    };
}

/**
 * Slack work surface driver (`SlackSurface`, Wave 10 / §8A).
 *
 * Uses strictly the owning user's own Slack OAuth token (`MJ: User Connected Accounts` with
 * `Provider = 'Slack'`), enforces per-channel selection (`SelectedChannelsJSON`) fail-closed,
 * keeps direct messages on a separate opt-in switch (`IncludeDirectMessages`), honors pre-write
 * exclusions before fetching or recording, and verifies Slack webhooks via HMAC-SHA256
 * (`X-Slack-Signature`) with a 5-minute timestamp replay window.
 */
@RegisterClass(BaseWorkSurfaceSource, 'SlackSurface')
export class SlackSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'Slack';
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

        // Fail closed: if neither channels nor DMs are opted in, make zero upstream API calls.
        if (selectedChannels.length === 0 && !includeDMs) {
            return { Items: [], NextCursor: cursor };
        }

        const excludedChannels = BuildExcludedChannelSet(preference);
        const cursorState = ParseChatCursorState(cursor);
        const defaultOldestSec = String(
            Math.floor((Date.now() - INITIAL_CHAT_LOOKBACK_HOURS * 3600000) / 1000)
        );
        const items: ObservedWorkSurfaceItem[] = [];
        const ownerSlackId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;

        // 1. Sync explicitly selected Slack channels (honoring channel exclusions before fetching)
        for (const ch of selectedChannels) {
            if (items.length >= maxItems) {
                break;
            }
            const channelId = ch.id.trim();
            if (
                !channelId ||
                excludedChannels.has(channelId.toLowerCase()) ||
                (ch.name && excludedChannels.has(ch.name.trim().toLowerCase()))
            ) {
                continue;
            }
            const oldest = cursorState.channels[channelId] ?? defaultOldestSec;
            const fetched = await this.fetchChannelHistory(
                oauth.AccessToken,
                channelId,
                ch.name,
                oldest,
                maxItems - items.length,
                false,
                ownerSlackId
            );
            items.push(...fetched.Items);
            if (fetched.LatestTs) {
                cursorState.channels[channelId] = fetched.LatestTs;
            }
        }

        // 2. Sync direct messages ONLY when the separate IncludeDirectMessages switch is ON
        if (includeDMs && items.length < maxItems) {
            const dmChannels = await this.listDirectMessageChannels(oauth.AccessToken);
            for (const dm of dmChannels.slice(0, MAX_DM_CONVERSATIONS_PER_SYNC)) {
                if (items.length >= maxItems) {
                    break;
                }
                if (excludedChannels.has(dm.id.toLowerCase())) {
                    continue;
                }
                const oldest = cursorState.dms[dm.id] ?? defaultOldestSec;
                const fetched = await this.fetchChannelHistory(
                    oauth.AccessToken,
                    dm.id,
                    dm.name,
                    oldest,
                    maxItems - items.length,
                    true,
                    ownerSlackId
                );
                items.push(...fetched.Items);
                if (fetched.LatestTs) {
                    cursorState.dms[dm.id] = fetched.LatestTs;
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
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const sep = externalItemKey.indexOf(':');
        if (sep <= 0 || sep === externalItemKey.length - 1) {
            return null;
        }
        const channelId = externalItemKey.slice(0, sep).trim();
        const ts = externalItemKey.slice(sep + 1).trim();
        const url = `${SLACK_API_BASE}/conversations.history?channel=${encodeURIComponent(channelId)}&latest=${encodeURIComponent(ts)}&inclusive=true&limit=1`;
        const data = await FetchChatJson<SlackHistoryResponse>(
            url,
            oauth.AccessToken,
            ['slack.com'],
            'Slack message fetch'
        );
        if (!data.ok) {
            throw new Error(`Slack message fetch error: ${data.error ?? 'unknown_error'}`);
        }
        const msg = data.messages?.[0];
        if (!msg) {
            return null;
        }
        const isDm = channelId.startsWith('D');
        return mapSlackMessage(channelId, undefined, msg, isDm, oauth.ConnectedAccount.ExternalAccountID);
    }

    /**
     * Verifies a Slack Events API request using `X-Slack-Request-Timestamp` (5-minute replay
     * window) and `X-Slack-Signature` (`v0=<hex HMAC-SHA256>` of `v0:<timestamp>:<rawBody>`).
     * Strictly fails closed when signing secret, timestamp, or signature is missing or invalid.
     */
    public override async VerifyNotification(
        headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        const secret = expectedSecret?.trim() ?? '';
        if (!secret) {
            return { Valid: false, Reason: 'Slack signing secret is not configured.' };
        }
        const timestampRaw = GetHeaderCaseInsensitive(headers, 'x-slack-request-timestamp').trim();
        const signature = GetHeaderCaseInsensitive(headers, 'x-slack-signature').trim();
        if (!timestampRaw || !signature) {
            return { Valid: false, Reason: 'Missing X-Slack-Request-Timestamp or X-Slack-Signature header.' };
        }
        const tsSec = Number(timestampRaw);
        if (!Number.isFinite(tsSec) || tsSec <= 0) {
            return { Valid: false, Reason: 'Malformed X-Slack-Request-Timestamp header.' };
        }
        const nowSec = Math.floor(Date.now() / 1000);
        if (Math.abs(nowSec - tsSec) > SLACK_REPLAY_WINDOW_SECONDS) {
            return { Valid: false, Reason: 'Slack webhook timestamp outside 5-minute replay window.' };
        }

        const expectedSig = `v0=${createHmac('sha256', secret).update(`v0:${timestampRaw}:${rawBody}`, 'utf8').digest('hex')}`;
        if (!ConstantTimeEqual(signature, expectedSig)) {
            return { Valid: false, Reason: 'Slack webhook signature mismatch.' };
        }

        const payload = SafeJSONParse<SlackEventWebhookPayload>(rawBody);
        const itemKeys: string[] = [];
        if (payload?.event?.channel && payload?.event?.ts) {
            itemKeys.push(`${payload.event.channel}:${payload.event.ts}`);
        }
        return {
            Valid: true,
            ExternalItemKeys: itemKeys,
            SubscriptionExternalID: payload?.team_id ?? null,
        };
    }

    /**
     * Lists members of a Slack channel with resolved profile emails so `bizapps-collaboration`
     * channel bindings can verify every member maps to an MJ user (suspending fail-closed when
     * any non-bot member cannot be matched, per Collaboration D6/U3).
     */
    public async ListChannelMemberIdentities(
        oauth: WorkSurfaceOAuthContext,
        channelId: string
    ): Promise<ChatChannelMemberIdentity[]> {
        const cleanId = channelId.trim();
        if (!cleanId) {
            return [];
        }
        const memberIds: string[] = [];
        let pageCursor: string | undefined;
        for (let page = 0; page < MAX_CHAT_SYNC_PAGES; page++) {
            const cursorParam = pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : '';
            const url = `${SLACK_API_BASE}/conversations.members?channel=${encodeURIComponent(cleanId)}&limit=200${cursorParam}`;
            const resp = await FetchChatJson<SlackChannelMembersResponse>(
                url,
                oauth.AccessToken,
                ['slack.com'],
                'Slack conversations.members'
            );
            if (!resp.ok) {
                throw new Error(`Slack conversations.members failed: ${resp.error ?? 'unknown_error'}`);
            }
            for (const uid of resp.members ?? []) {
                if (uid.trim()) {
                    memberIds.push(uid.trim());
                }
            }
            const next = resp.response_metadata?.next_cursor?.trim();
            if (!next) {
                break;
            }
            pageCursor = next;
        }

        const identities: ChatChannelMemberIdentity[] = [];
        for (const uid of memberIds) {
            const infoResp = await FetchChatJson<SlackUserInfoResponse>(
                `${SLACK_API_BASE}/users.info?user=${encodeURIComponent(uid)}`,
                oauth.AccessToken,
                ['slack.com'],
                'Slack users.info'
            );
            if (!infoResp.ok || !infoResp.user) {
                identities.push({
                    PlatformUserID: uid,
                    Email: null,
                    DisplayName: null,
                    IsBot: false,
                });
                continue;
            }
            identities.push({
                PlatformUserID: uid,
                Email: infoResp.user.profile?.email?.trim() || null,
                DisplayName:
                    infoResp.user.profile?.display_name?.trim() ||
                    infoResp.user.real_name?.trim() ||
                    infoResp.user.name?.trim() ||
                    null,
                IsBot: Boolean(infoResp.user.is_bot),
            });
        }
        return identities;
    }

    private async fetchChannelHistory(
        accessToken: string,
        channelId: string,
        channelName: string | undefined,
        oldestTs: string,
        remainingLimit: number,
        isDirectMessage: boolean,
        ownerSlackId: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; LatestTs: string | null }> {
        const collected: ObservedWorkSurfaceItem[] = [];
        let pageCursor: string | undefined;
        let latestTs: string | null = null;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && collected.length < remainingLimit; page++) {
            const limit = Math.max(1, remainingLimit - collected.length);
            const cursorParam = pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : '';
            const url = `${SLACK_API_BASE}/conversations.history?channel=${encodeURIComponent(channelId)}&oldest=${encodeURIComponent(oldestTs)}&limit=${limit}${cursorParam}`;
            const data = await FetchChatJson<SlackHistoryResponse>(
                url,
                accessToken,
                ['slack.com'],
                'Slack conversations.history'
            );
            if (!data.ok) {
                throw new Error(`Slack conversations.history (${channelId}) failed: ${data.error ?? 'unknown_error'}`);
            }
            for (const msg of data.messages ?? []) {
                const ts = msg.ts?.trim();
                if (ts && (!latestTs || Number(ts) > Number(latestTs))) {
                    latestTs = ts;
                }
                const mapped = mapSlackMessage(channelId, channelName, msg, isDirectMessage, ownerSlackId);
                if (mapped && collected.length < remainingLimit) {
                    collected.push(mapped);
                }
            }
            const next = data.response_metadata?.next_cursor?.trim();
            if (!next) {
                break;
            }
            pageCursor = next;
        }

        return { Items: collected, LatestTs: latestTs };
    }

    private async listDirectMessageChannels(
        accessToken: string
    ): Promise<Array<{ id: string; name?: string }>> {
        const url = `${SLACK_API_BASE}/conversations.list?types=im,mpim&exclude_archived=true&limit=${MAX_DM_CONVERSATIONS_PER_SYNC}`;
        const data = await FetchChatJson<SlackConversationsListResponse>(
            url,
            accessToken,
            ['slack.com'],
            'Slack conversations.list (DM)'
        );
        if (!data.ok) {
            throw new Error(`Slack conversations.list failed: ${data.error ?? 'unknown_error'}`);
        }
        return (data.channels ?? [])
            .filter((c): c is { id: string; name?: string } => Boolean(c.id && c.id.trim()))
            .map((c) => ({ id: c.id.trim(), name: c.name?.trim() }));
    }
}
