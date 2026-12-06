import { createHmac } from 'crypto';
import { LogError, type UserInfo } from '@memberjunction/core';
import {
    IsDirectMessageChannelId,
    type MJUserWorkSurfacePreferenceEntity,
    type WorkActivityParticipant,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { BaseWorkSurfaceSource } from './base-work-surface-source';
import {
    BuildExcludedChannelSet,
    ChannelMembershipTruncatedError,
    type ChatChannelMemberIdentity,
    ChatSurfaceHttpError,
    CompareTargetKeys,
    ConstantTimeEqual,
    FetchChatJson,
    FormatCompactDrainCursor,
    GetHeaderCaseInsensitive,
    INITIAL_CHAT_LOOKBACK_HOURS,
    IsPermanentChatTargetError,
    MAX_CHANNEL_MEMBER_PAGES,
    MAX_CHAT_SYNC_PAGES,
    MAX_CHAT_TITLE_CHARS,
    MAX_DM_CONVERSATIONS_PER_SYNC,
    ParseCompactDrainCursor,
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
/** Compact watermark+drain prefix for `UserWorkSurfacePreference.SyncCursor` (well under NVARCHAR(1000)). */
const SLACK_CURSOR_PREFIX = 'slack-v3';
/** Slack webhook replay protection window (5 minutes, per Slack security spec). */
const SLACK_REPLAY_WINDOW_SECONDS = 300;

interface SlackApiResponseBase {
    ok?: boolean;
    error?: string;
    has_more?: boolean;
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

function parseSlackNumericTs(ts: string | null | undefined): number | null {
    if (!ts) {
        return null;
    }
    const n = Number(ts);
    return Number.isFinite(n) && n > 0 ? n : null;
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
 * exclusions before fetching or recording, freezes `passEnd` at pass start (preventing mid-pass
 * race skips), keys multi-pass backlog drains by stable sorted `TargetKey` (surviving channel/DM
 * list churn), retries transient per-channel errors via drain checkpointing while isolating
 * permanent errors, and verifies Slack webhooks via HMAC-SHA256 (`X-Slack-Signature`) with a
 * 5-minute replay window.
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
        _ownerUser: UserInfo,
        now?: Date
    ): Promise<WorkSurfaceChangeBatch> {
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const includeDMs = Boolean(preference.IncludeDirectMessages);

        // Fail closed: if neither channels nor DMs are opted in, make zero upstream API calls.
        if (selectedChannels.length === 0 && !includeDMs) {
            return { Items: [], NextCursor: cursor };
        }

        const excludedChannels = BuildExcludedChannelSet(preference);
        const cursorState = ParseCompactDrainCursor(cursor, SLACK_CURSOR_PREFIX);
        const effectiveNowMs = (now ?? new Date()).getTime();
        const passEndSec = cursorState.Drain?.PassEnd ?? (effectiveNowMs / 1000).toFixed(6);
        const windowStartSec =
            cursorState.Watermark ??
            String(Math.floor((effectiveNowMs - INITIAL_CHAT_LOOKBACK_HOURS * 3600000) / 1000));
        const resumeKey = cursorState.Drain?.TargetKey ?? null;

        const items: ObservedWorkSurfaceItem[] = [];
        const ownerSlackId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;
        let attemptedTargets = 0;
        let succeededTargets = 0;
        let firstError: Error | null = null;
        let nextDrain: { PassEnd: string; TargetKey: string; Before: string | null } | undefined;

        const channelTargets: Array<{ key: string; id: string; name?: string; isDirectMessage: boolean }> = [];
        for (const ch of selectedChannels) {
            const channelId = ch.id.trim();
            // F13: refuse direct-message IDs placed in SelectedChannelsJSON fail-closed
            if (
                !channelId ||
                IsDirectMessageChannelId(channelId) ||
                excludedChannels.has(channelId.toLowerCase()) ||
                (ch.name && excludedChannels.has(ch.name.trim().toLowerCase()))
            ) {
                continue;
            }
            channelTargets.push({ key: `c:${channelId}`, id: channelId, name: ch.name, isDirectMessage: false });
        }
        channelTargets.sort((a, b) => CompareTargetKeys(a.key, b.key));

        const processTarget = async (target: {
            key: string;
            id: string;
            name?: string;
            isDirectMessage: boolean;
        }): Promise<boolean> => {
            if (resumeKey && target.key < resumeKey) {
                return true;
            }
            const upperBoundTs =
                resumeKey && target.key === resumeKey && cursorState.Drain?.Before
                    ? cursorState.Drain.Before
                    : passEndSec;
            if (items.length >= maxItems) {
                nextDrain = {
                    PassEnd: passEndSec,
                    TargetKey: target.key,
                    Before: resumeKey && target.key === resumeKey ? cursorState.Drain?.Before ?? null : null,
                };
                return false;
            }

            attemptedTargets++;
            try {
                // I3 (F13): Slack group DMs (MPIMs) use `G...`/`C...` IDs indistinguishable from channels
                // by prefix alone. Verify every SelectedChannelsJSON target via `conversations.info` and
                // skip fail-closed if `is_im || is_mpim` or metadata is unavailable.
                if (!target.isDirectMessage) {
                    const isVerifiedNonDm = await this.verifySelectedChannelIsNotDm(
                        oauth.AccessToken,
                        target.id
                    );
                    if (!isVerifiedNonDm) {
                        succeededTargets++;
                        return true;
                    }
                }
                const fetched = await this.fetchChannelHistory(
                    oauth.AccessToken,
                    target.id,
                    target.name,
                    windowStartSec,
                    upperBoundTs,
                    maxItems - items.length,
                    target.isDirectMessage,
                    ownerSlackId
                );
                succeededTargets++;
                items.push(...fetched.Items);
                if (fetched.HasMoreOlder && fetched.OldestRawTs) {
                    nextDrain = {
                        PassEnd: passEndSec,
                        TargetKey: target.key,
                        Before: fetched.OldestRawTs,
                    };
                    return false;
                }
            } catch (err) {
                const errorObj = err instanceof Error ? err : new Error(String(err));
                if (!firstError) {
                    firstError = errorObj;
                }
                if (IsPermanentChatTargetError(err)) {
                    LogError(`SlackSurface: permanent failure on '${target.id}' (skipping broken target): ${errorObj.message}`);
                    return true;
                }
                // Transient error (429 / 5xx / timeout / ratelimited): checkpoint AT this target so
                // the next pass retries it rather than advancing the shared watermark past its window.
                LogError(`SlackSurface: transient failure on '${target.id}' (checkpointing for retry): ${errorObj.message}`);
                nextDrain = {
                    PassEnd: passEndSec,
                    TargetKey: target.key,
                    Before: resumeKey && target.key === resumeKey ? cursorState.Drain?.Before ?? null : null,
                };
                return false;
            }
            return true;
        };

        // 1. Sync explicitly selected Slack channels first (in stable sorted TargetKey order)
        let keepGoing = true;
        for (const target of channelTargets) {
            keepGoing = await processTarget(target);
            if (!keepGoing) {
                break;
            }
        }

        // 2. Sync direct messages ONLY when IncludeDirectMessages is ON (stable sorted order)
        if (keepGoing && includeDMs) {
            const dmTargets = (await this.listDirectMessageChannels(oauth.AccessToken))
                .filter((dm) => !excludedChannels.has(dm.id.toLowerCase()))
                .map((dm) => ({ key: `d:${dm.id}`, id: dm.id, name: dm.name, isDirectMessage: true }))
                .sort((a, b) => CompareTargetKeys(a.key, b.key));
            for (const dm of dmTargets) {
                keepGoing = await processTarget(dm);
                if (!keepGoing) {
                    break;
                }
            }
        }

        if (attemptedTargets > 0 && succeededTargets === 0 && firstError) {
            throw firstError;
        }

        const nextCursor = nextDrain
            ? FormatCompactDrainCursor(SLACK_CURSOR_PREFIX, {
                  Watermark: windowStartSec,
                  Drain: nextDrain,
              })
            : FormatCompactDrainCursor(SLACK_CURSOR_PREFIX, {
                  Watermark: passEndSec,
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
        const sep = externalItemKey.indexOf(':');
        if (sep <= 0 || sep === externalItemKey.length - 1) {
            return null;
        }
        const channelId = externalItemKey.slice(0, sep).trim();
        const ts = externalItemKey.slice(sep + 1).trim();
        const url = `${SLACK_API_BASE}/conversations.history?channel=${encodeURIComponent(channelId)}&oldest=${encodeURIComponent(ts)}&latest=${encodeURIComponent(ts)}&inclusive=true&limit=1`;
        const data = await FetchChatJson<SlackHistoryResponse>(
            url,
            oauth.AccessToken,
            ['slack.com'],
            'Slack message fetch'
        );
        if (!data.ok) {
            throw new Error(`Slack message fetch error: ${data.error ?? 'unknown_error'}`);
        }
        const msg = (data.messages ?? []).find((m) => m.ts?.trim() === ts);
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
     * Lists ALL members of a Slack channel with resolved profile emails so `bizapps-collaboration`
     * channel bindings can verify every member maps to an MJ user (Collaboration D6/U3).
     * Fails closed by throwing on blank `channelId` or if pagination exceeds the cap.
     */
    public async ListChannelMemberIdentities(
        oauth: WorkSurfaceOAuthContext,
        channelId: string
    ): Promise<ChatChannelMemberIdentity[]> {
        const cleanId = channelId.trim();
        if (!cleanId) {
            throw new Error('Slack ListChannelMemberIdentities requires a non-empty channelId.');
        }
        const memberIds: string[] = [];
        let pageCursor: string | undefined;
        for (let page = 0; page < MAX_CHANNEL_MEMBER_PAGES; page++) {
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
                pageCursor = undefined;
                break;
            }
            pageCursor = next;
        }

        if (pageCursor) {
            throw new ChannelMembershipTruncatedError('Slack', cleanId, memberIds.length);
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

    /**
     * Verifies via Slack `conversations.info` that a channel ID listed in `SelectedChannelsJSON`
     * is neither a 1:1 DM (`is_im`) nor a multi-person group DM (`is_mpim`) (I3 / F13).
     * Fails closed (returns `false`) when Slack reports `is_im`, `is_mpim`, or missing metadata.
     * Transient HTTP / rate-limit errors propagate to the caller's drain-checkpoint retry handler.
     */
    private async verifySelectedChannelIsNotDm(
        accessToken: string,
        channelId: string
    ): Promise<boolean> {
        const params = new URLSearchParams({ channel: channelId });
        const url = `${SLACK_API_BASE}/conversations.info?${params.toString()}`;
        const data = await FetchChatJson<{
            ok?: boolean;
            error?: string;
            channel?: { id?: string; is_im?: boolean; is_mpim?: boolean };
        }>(url, accessToken, ['slack.com'], 'Slack conversations.info');
        if (!data.ok || !data.channel) {
            if (data.error === 'ratelimited') {
                throw new ChatSurfaceHttpError('Slack conversations.info', 429, data.error);
            }
            return false;
        }
        return data.channel.is_im !== true && data.channel.is_mpim !== true;
    }

    private async fetchChannelHistory(
        accessToken: string,
        channelId: string,
        channelName: string | undefined,
        oldestTs: string,
        latestTs: string,
        remainingLimit: number,
        isDirectMessage: boolean,
        ownerSlackId: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; OldestRawTs: string | null; HasMoreOlder: boolean }> {
        const collected: ObservedWorkSurfaceItem[] = [];
        let pageCursor: string | undefined;
        let oldestRawTs: string | null = null;
        let hasMoreOlder = false;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES; page++) {
            if (collected.length >= remainingLimit) {
                hasMoreOlder = true;
                break;
            }
            const limit = Math.min(200, Math.max(1, remainingLimit - collected.length));
            const cursorParam = pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : '';
            const url = `${SLACK_API_BASE}/conversations.history?channel=${encodeURIComponent(channelId)}&oldest=${encodeURIComponent(oldestTs)}&latest=${encodeURIComponent(latestTs)}&inclusive=false&limit=${limit}${cursorParam}`;
            const data = await FetchChatJson<SlackHistoryResponse>(
                url,
                accessToken,
                ['slack.com'],
                'Slack conversations.history'
            );
            if (!data.ok) {
                throw new Error(`Slack conversations.history (${channelId}) failed: ${data.error ?? 'unknown_error'}`);
            }
            const rawMessages = data.messages ?? [];
            let stoppedEarlyInPage = false;
            for (const msg of rawMessages) {
                const ts = msg.ts?.trim();
                const mapped = mapSlackMessage(channelId, channelName, msg, isDirectMessage, ownerSlackId);
                if (!mapped) {
                    // Track oldest raw ts even for skipped subtype messages so consecutive filtered pages still advance
                    if (ts) {
                        const tsNum = parseSlackNumericTs(ts);
                        const oldestNum = parseSlackNumericTs(oldestRawTs);
                        if (tsNum !== null && (oldestNum === null || tsNum < oldestNum)) {
                            oldestRawTs = ts;
                        }
                    }
                    continue;
                }
                if (collected.length >= remainingLimit) {
                    stoppedEarlyInPage = true;
                    break;
                }
                collected.push(mapped);
                if (ts) {
                    const tsNum = parseSlackNumericTs(ts);
                    const oldestNum = parseSlackNumericTs(oldestRawTs);
                    if (tsNum !== null && (oldestNum === null || tsNum < oldestNum)) {
                        oldestRawTs = ts;
                    }
                }
            }
            const next = data.response_metadata?.next_cursor?.trim();
            if (stoppedEarlyInPage || Boolean(next) || Boolean(data.has_more)) {
                if (collected.length >= remainingLimit || page === MAX_CHAT_SYNC_PAGES - 1 || !next) {
                    hasMoreOlder = true;
                    break;
                }
                pageCursor = next;
            } else {
                break;
            }
        }

        return { Items: collected, OldestRawTs: oldestRawTs, HasMoreOlder: hasMoreOlder };
    }

    private async listDirectMessageChannels(
        accessToken: string
    ): Promise<Array<{ id: string; name?: string }>> {
        const channels: Array<{ id: string; name?: string }> = [];
        let pageCursor: string | undefined;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && channels.length < MAX_DM_CONVERSATIONS_PER_SYNC; page++) {
            const remaining = MAX_DM_CONVERSATIONS_PER_SYNC - channels.length;
            const cursorParam = pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : '';
            const url = `${SLACK_API_BASE}/conversations.list?types=im,mpim&exclude_archived=true&limit=${remaining}${cursorParam}`;
            const data = await FetchChatJson<SlackConversationsListResponse>(
                url,
                accessToken,
                ['slack.com'],
                'Slack conversations.list (DM)'
            );
            if (!data.ok) {
                throw new Error(`Slack conversations.list failed: ${data.error ?? 'unknown_error'}`);
            }
            for (const c of data.channels ?? []) {
                if (c.id && c.id.trim() && channels.length < MAX_DM_CONVERSATIONS_PER_SYNC) {
                    channels.push({ id: c.id.trim(), name: c.name?.trim() });
                }
            }
            const next = data.response_metadata?.next_cursor?.trim();
            if (!next) {
                break;
            }
            pageCursor = next;
        }

        return channels;
    }
}
