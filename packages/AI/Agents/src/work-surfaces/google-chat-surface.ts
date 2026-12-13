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
    StripHtmlTagsLinear,
} from './chat-surface-shared';
import {
    ParseWorkSurfaceSelectedChannels,
    SanitizeObservedTextForHomeThread,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
} from './work-surface-types';

/** Google Chat REST API v1 base URL. */
const GOOGLE_CHAT_API_BASE = 'https://chat.googleapis.com/v1';
/** Allowed HTTPS hostnames for Google Chat REST API OAuth requests. */
const GOOGLE_CHAT_ALLOWED_HOSTS: readonly string[] = ['chat.googleapis.com'];
/** Compact watermark+drain prefix for `UserWorkSurfacePreference.SyncCursor` (well under NVARCHAR(1000)). */
const GOOGLE_CHAT_CURSOR_PREFIX = 'gchat-v1';
/** Google Chat API v1 maximum `pageSize` for space/message/member list calls (per Google Chat API docs). */
const MAX_GOOGLE_CHAT_PAGE_SIZE = 100;
/** Strict segment validator for Google Chat space and message IDs (prevents path traversal/injection). */
const SAFE_GOOGLE_CHAT_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

interface GoogleChatSpace {
    name?: string;
    type?: string;
    spaceType?: string;
    displayName?: string;
    singleUserBotDm?: boolean;
}

interface GoogleChatSpacesListResponse {
    spaces?: GoogleChatSpace[];
    nextPageToken?: string;
}

interface GoogleChatUser {
    name?: string;
    displayName?: string;
    type?: string;
    domainId?: string;
}

interface GoogleChatAnnotation {
    type?: string;
    userMention?: {
        user?: GoogleChatUser;
        type?: string;
    };
}

interface GoogleChatMessage {
    name?: string;
    createTime?: string;
    lastUpdateTime?: string;
    deleteTime?: string;
    deletionMetadata?: { deletionType?: string };
    text?: string;
    formattedText?: string;
    argumentText?: string;
    sender?: GoogleChatUser;
    thread?: { name?: string };
    space?: { name?: string; displayName?: string; spaceType?: string };
    annotations?: GoogleChatAnnotation[];
}

interface GoogleChatMessagesListResponse {
    messages?: GoogleChatMessage[];
    nextPageToken?: string;
}

interface GoogleChatMembership {
    name?: string;
    state?: string;
    role?: string;
    member?: GoogleChatUser;
}

interface GoogleChatMembershipsListResponse {
    memberships?: GoogleChatMembership[];
    nextPageToken?: string;
}

interface GoogleChatSyncTarget {
    key: string;
    spaceName: string;
    selectedKey: string;
    name?: string;
    isDirectMessage: boolean;
}

/**
 * Normalizes a Google Chat space reference (`"spaces/AAAA123"` or bare `"AAAA123"`) into
 * canonical `"spaces/<spaceId>"` form while rejecting empty or path-traversal values fail-closed.
 */
export function NormalizeGoogleChatSpaceName(rawSpaceRef: string | null | undefined): string | null {
    const trimmed = (rawSpaceRef ?? '').trim();
    if (!trimmed) {
        return null;
    }
    const bare = trimmed.startsWith('spaces/') ? trimmed.slice('spaces/'.length) : trimmed;
    if (!bare || bare === '.' || bare === '..' || bare.includes('..') || !SAFE_GOOGLE_CHAT_SEGMENT_RE.test(bare)) {
        return null;
    }
    return `spaces/${bare}`;
}

/**
 * Parses a Google Chat message resource key (`"spaces/<spaceId>/messages/<messageId>"`) fail-closed.
 */
export function ParseGoogleChatMessageKey(
    rawKey: string | null | undefined
): { SpaceName: string; SpaceID: string; MessageID: string; FullName: string } | null {
    const trimmed = (rawKey ?? '').trim();
    const parts = trimmed.split('/');
    if (parts.length !== 4 || parts[0] !== 'spaces' || parts[2] !== 'messages') {
        return null;
    }
    const spaceId = parts[1];
    const messageId = parts[3];
    if (
        !spaceId ||
        !messageId ||
        spaceId.includes('..') ||
        messageId.includes('..') ||
        !SAFE_GOOGLE_CHAT_SEGMENT_RE.test(spaceId) ||
        !SAFE_GOOGLE_CHAT_SEGMENT_RE.test(messageId)
    ) {
        return null;
    }
    return {
        SpaceName: `spaces/${spaceId}`,
        SpaceID: spaceId,
        MessageID: messageId,
        FullName: `spaces/${spaceId}/messages/${messageId}`,
    };
}

/**
 * Classifies whether a Google Chat space is a direct message or unnamed group chat
 * (gated strictly behind `IncludeDirectMessages`).
 */
export function IsGoogleChatDirectMessageSpace(space: {
    spaceType?: string | null;
    type?: string | null;
    singleUserBotDm?: boolean | null;
}): boolean {
    if (space.singleUserBotDm === true) {
        return true;
    }
    const spaceType = (space.spaceType ?? '').trim().toUpperCase();
    if (spaceType === 'DIRECT_MESSAGE' || spaceType === 'GROUP_CHAT') {
        return true;
    }
    const legacyType = (space.type ?? '').trim().toUpperCase();
    return legacyType === 'DM';
}

/**
 * Strict allowlist verifying that a Google Chat space is an explicit named `'SPACE'`
 * (or legacy `'ROOM'`) and NOT a direct message, group chat, bot DM, or missing/unspecified type.
 * Always use this allowlist when enforcing fail-closed DM gating (`!IncludeDirectMessages`).
 */
export function IsVerifiedNonDmGoogleChatSpace(space: {
    spaceType?: string | null;
    type?: string | null;
    singleUserBotDm?: boolean | null;
} | null | undefined): boolean {
    if (!space || space.singleUserBotDm === true) {
        return false;
    }
    const spaceType = (space.spaceType ?? '').trim().toUpperCase();
    if (spaceType) {
        return spaceType === 'SPACE';
    }
    const legacyType = (space.type ?? '').trim().toUpperCase();
    return legacyType === 'ROOM';
}

function doesGoogleChatMentionOwner(
    annotations: readonly GoogleChatAnnotation[] | undefined,
    ownerExternalId: string | null
): boolean {
    if (!ownerExternalId || !annotations || annotations.length === 0) {
        return false;
    }
    const normalizedOwner = ownerExternalId.replace(/^users\//i, '').trim().toLowerCase();
    if (!normalizedOwner) {
        return false;
    }
    return annotations.some((ann) => {
        if ((ann.type ?? '').toUpperCase() !== 'USER_MENTION') {
            return false;
        }
        const mentionedName = (ann.userMention?.user?.name ?? '').replace(/^users\//i, '').trim().toLowerCase();
        return mentionedName === normalizedOwner;
    });
}

function buildGoogleChatDeepLink(spaceName: string, isDirectMessage: boolean): string | null {
    const spaceId = spaceName.startsWith('spaces/') ? spaceName.slice('spaces/'.length) : spaceName;
    if (!spaceId) {
        return null;
    }
    const pathSegment = isDirectMessage ? 'dm' : 'room';
    return `https://chat.google.com/${pathSegment}/${encodeURIComponent(spaceId)}`;
}

function mapGoogleChatMessage(
    msg: GoogleChatMessage,
    spaceName: string,
    selectedChannelKey: string,
    spaceDisplayName: string | undefined,
    isDirectMessage: boolean,
    ownerExternalId: string | null
): ObservedWorkSurfaceItem | null {
    const fullName = msg.name?.trim();
    if (!fullName || msg.deleteTime || msg.deletionMetadata?.deletionType) {
        return null;
    }
    const rawBody = msg.text ?? msg.argumentText ?? msg.formattedText ?? '';
    const plainText = StripHtmlTagsLinear(rawBody);

    const senderId = msg.sender?.name?.trim() || null;
    const senderName = msg.sender?.displayName?.trim() || null;
    const participants: WorkActivityParticipant[] = [];
    if (senderName || senderId) {
        participants.push({
            name: senderName || undefined,
            address: senderId || undefined,
            role: 'from',
        });
    }

    const isMention = !isDirectMessage && doesGoogleChatMentionOwner(msg.annotations, ownerExternalId);
    const cleanSpaceLabel = SanitizeObservedTextForHomeThread(spaceDisplayName);
    const titlePrefix = isDirectMessage
        ? `Google Chat DM${cleanSpaceLabel ? `: ${cleanSpaceLabel}` : ''}`
        : `Google Chat message${cleanSpaceLabel ? ` in ${cleanSpaceLabel}` : ''}`;

    const occurredRaw = msg.createTime ?? msg.lastUpdateTime;
    const occurredAt = occurredRaw ? new Date(occurredRaw) : new Date();
    const spaceBareId = spaceName.startsWith('spaces/') ? spaceName.slice('spaces/'.length) : spaceName;

    return {
        ExternalItemKey: fullName,
        ExternalThreadKey: msg.thread?.name?.trim() || null,
        ChannelOrFolderKey: selectedChannelKey,
        ActivityKind: isDirectMessage ? 'Direct Message' : isMention ? 'Mention' : 'Chat Message',
        SubjectOrTitle: titlePrefix.slice(0, MAX_CHAT_TITLE_CHARS),
        Participants: participants,
        OccurredAt: Number.isFinite(occurredAt.getTime()) ? occurredAt : new Date(),
        DeepLinkURL: buildGoogleChatDeepLink(spaceName, isDirectMessage),
        SensitivityLabel: null,
        IsPrivate: false,
        IsDirectMessage: isDirectMessage,
        SenderAddress: senderId ?? senderName,
        FolderOrLabelKeys: [
            selectedChannelKey,
            ...(spaceName !== selectedChannelKey ? [spaceName] : []),
            ...(spaceBareId !== selectedChannelKey ? [spaceBareId] : []),
            ...(spaceDisplayName ? [spaceDisplayName] : []),
        ],
        SnippetForSummary: plainText || null,
    };
}

/**
 * Google Chat work surface driver (`GoogleChatSurface`).
 *
 * Uses strictly the owning user's own Google OAuth token (`MJ: User Connected Accounts` with
 * `Provider = 'Google'`), enforces explicit `SelectedChannelsJSON` opt-in fail-closed (refusing
 * `DIRECT_MESSAGE` / `GROUP_CHAT` spaces unless `IncludeDirectMessages = true`), honors pre-write
 * exclusions before fetching or recording, freezes `passEnd` at pass start, keys multi-pass backlog
 * drains by stable UTF-16 code-unit sorted `TargetKey`, retries transient per-space errors via
 * bounded compact drain cursors (`SyncCursor NVARCHAR(1000)`) while isolating permanent errors, and
 * exposes bounded fail-closed `ListChannelMemberIdentities`.
 */
@RegisterClass(BaseWorkSurfaceSource, 'GoogleChatSurface')
export class GoogleChatSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'GoogleChat';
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

        // Fail closed: if neither spaces nor DMs are opted in, make zero upstream API calls.
        if (selectedChannels.length === 0 && !includeDMs) {
            return { Items: [], NextCursor: cursor };
        }

        const effectiveNow = now ?? new Date();
        const excludedChannels = BuildExcludedChannelSet(preference);
        const cursorState = ParseCompactDrainCursor(cursor, GOOGLE_CHAT_CURSOR_PREFIX);
        const passEndIso = cursorState.Drain?.PassEnd ?? effectiveNow.toISOString();
        const windowStartIso =
            cursorState.Watermark ??
            new Date(effectiveNow.getTime() - INITIAL_CHAT_LOOKBACK_HOURS * 3600000).toISOString();
        const resumeKey = cursorState.Drain?.TargetKey ?? null;

        const spaceTargets = this.buildSelectedSpaceTargets(selectedChannels, excludedChannels);
        const ownerExternalId = oauth.ConnectedAccount.ExternalAccountID?.trim() || null;

        const state = {
            items: [] as ObservedWorkSurfaceItem[],
            attemptedTargets: 0,
            succeededTargets: 0,
            firstError: null as Error | null,
            nextDrain: undefined as { PassEnd: string; TargetKey: string; Before: string | null } | undefined,
        };

        let keepGoing = true;
        for (const target of spaceTargets) {
            keepGoing = await this.processSyncTarget(
                target,
                oauth.AccessToken,
                windowStartIso,
                passEndIso,
                resumeKey,
                cursorState.Drain?.Before ?? null,
                maxItems,
                ownerExternalId,
                excludedChannels,
                state
            );
            if (!keepGoing) {
                break;
            }
        }

        if (keepGoing && includeDMs) {
            const dmTargets = await this.listDirectMessageSpaceTargets(oauth.AccessToken, excludedChannels);
            for (const dmTarget of dmTargets) {
                keepGoing = await this.processSyncTarget(
                    dmTarget,
                    oauth.AccessToken,
                    windowStartIso,
                    passEndIso,
                    resumeKey,
                    cursorState.Drain?.Before ?? null,
                    maxItems,
                    ownerExternalId,
                    excludedChannels,
                    state
                );
                if (!keepGoing) {
                    break;
                }
            }
        }

        if (state.attemptedTargets > 0 && state.succeededTargets === 0 && state.firstError) {
            throw state.firstError;
        }

        const nextCursor = state.nextDrain
            ? FormatCompactDrainCursor(GOOGLE_CHAT_CURSOR_PREFIX, {
                  Watermark: windowStartIso,
                  Drain: state.nextDrain,
              })
            : FormatCompactDrainCursor(GOOGLE_CHAT_CURSOR_PREFIX, {
                  Watermark: passEndIso,
              });

        return {
            Items: state.items,
            NextCursor: nextCursor,
        };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const parsed = ParseGoogleChatMessageKey(externalItemKey);
        if (!parsed) {
            return null;
        }
        const msg = await FetchChatJson<GoogleChatMessage>(
            `${GOOGLE_CHAT_API_BASE}/${parsed.FullName}`,
            oauth.AccessToken,
            GOOGLE_CHAT_ALLOWED_HOSTS,
            'Google Chat message fetch'
        );
        // Fail closed: treat spaces lacking verified `spaceType === 'SPACE'` as direct messages
        const isDm = !IsVerifiedNonDmGoogleChatSpace(msg.space);
        return mapGoogleChatMessage(
            msg,
            parsed.SpaceName,
            parsed.SpaceName,
            msg.space?.displayName,
            isDm,
            oauth.ConnectedAccount.ExternalAccountID?.trim() || null
        );
    }

    /**
     * Verifies a Google Chat push notification using constant-time token comparison against
     * `X-MJ-GoogleChat-Token`. Fails closed when secret or token is missing or mismatched.
     */
    public override async VerifyNotification(
        headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        const secret = expectedSecret?.trim() ?? '';
        if (!secret) {
            return { Valid: false, Reason: 'Google Chat notification verification secret is not configured.' };
        }
        const token = GetHeaderCaseInsensitive(headers, 'x-mj-googlechat-token').trim();
        if (!token || !ConstantTimeEqual(token, secret)) {
            return { Valid: false, Reason: 'Google Chat notification verification token mismatch.' };
        }
        const payload = SafeJSONParse<{
            message?: { name?: string; data?: string };
            subscription?: string;
        }>(rawBody);
        const itemKeys: string[] = [];
        if (payload?.message?.name && ParseGoogleChatMessageKey(payload.message.name)) {
            itemKeys.push(payload.message.name.trim());
        } else if (payload?.message?.data) {
            const decoded = SafeJSONParse<{ message?: { name?: string } }>(
                Buffer.from(payload.message.data, 'base64').toString('utf8')
            );
            if (decoded?.message?.name && ParseGoogleChatMessageKey(decoded.message.name)) {
                itemKeys.push(decoded.message.name.trim());
            }
        }
        return {
            Valid: true,
            ExternalItemKeys: itemKeys,
            SubscriptionExternalID: payload?.subscription?.trim() || null,
        };
    }

    /**
     * Lists ALL members of a Google Chat space fail-closed.
     * Throws on blank/invalid space reference or if pagination exceeds `MAX_CHANNEL_MEMBER_PAGES`,
     * and preserves member entries lacking user IDs as synthetic unidentified entries so they are
     * never silently dropped.
     */
    public async ListChannelMemberIdentities(
        oauth: WorkSurfaceOAuthContext,
        spaceIdOrName: string
    ): Promise<ChatChannelMemberIdentity[]> {
        const spaceName = NormalizeGoogleChatSpaceName(spaceIdOrName);
        if (!spaceName) {
            throw new Error('GoogleChat ListChannelMemberIdentities requires a valid spaceId or space name.');
        }

        const identities: ChatChannelMemberIdentity[] = [];
        let pageToken: string | undefined;
        let unknownCounter = 0;

        for (let page = 0; page < MAX_CHANNEL_MEMBER_PAGES; page++) {
            const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const url = `${GOOGLE_CHAT_API_BASE}/${spaceName}/members?pageSize=${MAX_GOOGLE_CHAT_PAGE_SIZE}${tokenParam}`;
            const resp = await FetchChatJson<GoogleChatMembershipsListResponse>(
                url,
                oauth.AccessToken,
                GOOGLE_CHAT_ALLOWED_HOSTS,
                'Google Chat spaces.members.list'
            );
            for (const membership of resp.memberships ?? []) {
                const member = membership.member;
                const uid = member?.name?.trim() || membership.name?.trim() || `unidentified-member-${++unknownCounter}`;
                const isBot = (member?.type ?? '').trim().toUpperCase() === 'BOT';
                identities.push({
                    PlatformUserID: uid,
                    Email: null,
                    DisplayName: member?.displayName?.trim() || null,
                    IsBot: isBot,
                });
            }
            const next = resp.nextPageToken?.trim();
            if (!next) {
                pageToken = undefined;
                break;
            }
            pageToken = next;
        }

        if (pageToken) {
            throw new ChannelMembershipTruncatedError('GoogleChat', spaceName, identities.length);
        }

        return identities;
    }

    private buildSelectedSpaceTargets(
        selectedChannels: ReadonlyArray<{ id: string; name?: string }>,
        excludedChannels: ReadonlySet<string>
    ): GoogleChatSyncTarget[] {
        const targets: GoogleChatSyncTarget[] = [];
        for (const ch of selectedChannels) {
            const rawId = ch.id.trim();
            if (!rawId || IsDirectMessageChannelId(rawId)) {
                continue;
            }
            const spaceName = NormalizeGoogleChatSpaceName(rawId);
            if (!spaceName) {
                continue;
            }
            const bareId = spaceName.slice('spaces/'.length);
            if (
                excludedChannels.has(rawId.toLowerCase()) ||
                excludedChannels.has(spaceName.toLowerCase()) ||
                excludedChannels.has(bareId.toLowerCase()) ||
                (ch.name && excludedChannels.has(ch.name.trim().toLowerCase()))
            ) {
                continue;
            }
            targets.push({
                key: `c:${spaceName}`,
                spaceName,
                selectedKey: rawId,
                name: ch.name,
                isDirectMessage: false,
            });
        }
        targets.sort((a, b) => CompareTargetKeys(a.key, b.key));
        return targets;
    }

    private async processSyncTarget(
        target: GoogleChatSyncTarget,
        accessToken: string,
        windowStartIso: string,
        passEndIso: string,
        resumeKey: string | null,
        drainBefore: string | null,
        maxItems: number,
        ownerExternalId: string | null,
        excludedChannels: ReadonlySet<string>,
        state: {
            items: ObservedWorkSurfaceItem[];
            attemptedTargets: number;
            succeededTargets: number;
            firstError: Error | null;
            nextDrain?: { PassEnd: string; TargetKey: string; Before: string | null };
        }
    ): Promise<boolean> {
        if (resumeKey && target.key < resumeKey) {
            return true;
        }
        const rawBefore = resumeKey && target.key === resumeKey && drainBefore ? drainBefore : null;
        if (state.items.length >= maxItems) {
            state.nextDrain = { PassEnd: passEndIso, TargetKey: target.key, Before: rawBefore };
            return false;
        }

        state.attemptedTargets++;
        try {
            let effectiveName = target.name;
            if (!target.isDirectMessage) {
                const verification = await this.verifySelectedSpaceIsNotDm(accessToken, target.spaceName);
                if (!verification.Allowed) {
                    state.succeededTargets++;
                    return true;
                }
                effectiveName = effectiveName ?? verification.DisplayName;
                // Re-check channel exclusions against the live API displayName before reading messages
                if (
                    (effectiveName && excludedChannels.has(effectiveName.trim().toLowerCase())) ||
                    (verification.DisplayName &&
                        excludedChannels.has(verification.DisplayName.trim().toLowerCase()))
                ) {
                    state.succeededTargets++;
                    return true;
                }
            }

            const upperIso = rawBefore ?? passEndIso;
            const upperExclusive = Boolean(rawBefore);
            const fetched = await this.fetchSpaceMessagesWindow(
                accessToken,
                target.spaceName,
                target.selectedKey,
                effectiveName,
                target.isDirectMessage,
                windowStartIso,
                upperIso,
                upperExclusive,
                maxItems - state.items.length,
                ownerExternalId
            );
            state.succeededTargets++;
            state.items.push(...fetched.Items);
            if (fetched.HasMoreOlder && fetched.ResumeBefore) {
                state.nextDrain = {
                    PassEnd: passEndIso,
                    TargetKey: target.key,
                    Before: fetched.ResumeBefore,
                };
                return false;
            }
        } catch (err) {
            const errorObj = err instanceof Error ? err : new Error(String(err));
            if (!state.firstError) {
                state.firstError = errorObj;
            }
            if (IsPermanentChatTargetError(err)) {
                LogError(
                    `GoogleChatSurface: permanent failure on '${target.spaceName}' (skipping broken target): ${errorObj.message}`
                );
                return true;
            }
            LogError(
                `GoogleChatSurface: transient failure on '${target.spaceName}' (checkpointing for retry): ${errorObj.message}`
            );
            state.nextDrain = {
                PassEnd: passEndIso,
                TargetKey: target.key,
                Before: rawBefore,
            };
            return false;
        }
        return true;
    }

    /**
     * Verifies via `GET /v1/spaces/{space}` that a space listed in `SelectedChannelsJSON` is a
     * named `'SPACE'` and NOT a `'DIRECT_MESSAGE'`, `'GROUP_CHAT'`, or bot DM (fail-closed).
     */
    private async verifySelectedSpaceIsNotDm(
        accessToken: string,
        spaceName: string
    ): Promise<{ Allowed: boolean; DisplayName?: string }> {
        const space = await FetchChatJson<GoogleChatSpace>(
            `${GOOGLE_CHAT_API_BASE}/${spaceName}`,
            accessToken,
            GOOGLE_CHAT_ALLOWED_HOSTS,
            'Google Chat spaces.get'
        );
        if (!IsVerifiedNonDmGoogleChatSpace(space)) {
            return { Allowed: false };
        }
        return {
            Allowed: true,
            DisplayName: space.displayName?.trim() || undefined,
        };
    }

    private async fetchSpaceMessagesWindow(
        accessToken: string,
        spaceName: string,
        selectedChannelKey: string,
        spaceDisplayName: string | undefined,
        isDirectMessage: boolean,
        sinceIso: string,
        upperBoundIso: string,
        upperExclusive: boolean,
        remainingLimit: number,
        ownerExternalId: string | null
    ): Promise<{ Items: ObservedWorkSurfaceItem[]; ResumeBefore: string | null; HasMoreOlder: boolean }> {
        const sinceMs = Date.parse(sinceIso);
        const upperBoundMs = Date.parse(upperBoundIso);
        const pageSize = Math.min(MAX_GOOGLE_CHAT_PAGE_SIZE, Math.max(1, remainingLimit));
        const upperOp = upperExclusive ? '<' : '<=';
        const filterExpr = `createTime > "${sinceIso}" AND createTime ${upperOp} "${upperBoundIso}"`;

        const collected: ObservedWorkSurfaceItem[] = [];
        let pageToken: string | undefined;
        let oldestRawMs: number | null = null;
        let hasMoreOlder = false;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES; page++) {
            const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const url =
                `${GOOGLE_CHAT_API_BASE}/${spaceName}/messages?pageSize=${pageSize}` +
                `&orderBy=${encodeURIComponent('createTime desc')}` +
                `&filter=${encodeURIComponent(filterExpr)}${tokenParam}`;

            const data = await FetchChatJson<GoogleChatMessagesListResponse>(
                url,
                accessToken,
                GOOGLE_CHAT_ALLOWED_HOSTS,
                'Google Chat spaces.messages.list'
            );

            let stoppedEarlyInPage = false;
            let sawOlderThanSince = false;

            for (const raw of data.messages ?? []) {
                const tsStr = raw.createTime ?? raw.lastUpdateTime;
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
                const mapped = mapGoogleChatMessage(
                    raw,
                    spaceName,
                    selectedChannelKey,
                    spaceDisplayName,
                    isDirectMessage,
                    ownerExternalId
                );
                if (!mapped) {
                    if (Number.isFinite(tsMs) && (oldestRawMs === null || tsMs < oldestRawMs)) {
                        oldestRawMs = tsMs;
                    }
                    continue;
                }
                if (collected.length >= remainingLimit) {
                    stoppedEarlyInPage = true;
                    break;
                }
                collected.push(mapped);
                if (Number.isFinite(tsMs) && (oldestRawMs === null || tsMs < oldestRawMs)) {
                    oldestRawMs = tsMs;
                }
            }

            if (sawOlderThanSince) {
                break;
            }
            const nextToken = data.nextPageToken?.trim();
            if (stoppedEarlyInPage || (Boolean(nextToken) && (collected.length >= remainingLimit || page === MAX_CHAT_SYNC_PAGES - 1))) {
                hasMoreOlder = true;
                break;
            }
            if (!nextToken) {
                break;
            }
            pageToken = nextToken;
        }

        return {
            Items: collected,
            ResumeBefore: oldestRawMs !== null ? new Date(oldestRawMs).toISOString() : null,
            HasMoreOlder: hasMoreOlder,
        };
    }

    private async listDirectMessageSpaceTargets(
        accessToken: string,
        excludedChannels: ReadonlySet<string>
    ): Promise<GoogleChatSyncTarget[]> {
        const targets: GoogleChatSyncTarget[] = [];
        let pageToken: string | undefined;

        for (let page = 0; page < MAX_CHAT_SYNC_PAGES && targets.length < MAX_DM_CONVERSATIONS_PER_SYNC; page++) {
            const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const url = `${GOOGLE_CHAT_API_BASE}/spaces?pageSize=${MAX_GOOGLE_CHAT_PAGE_SIZE}${tokenParam}`;
            const data = await FetchChatJson<GoogleChatSpacesListResponse>(
                url,
                accessToken,
                GOOGLE_CHAT_ALLOWED_HOSTS,
                'Google Chat spaces.list (DM)'
            );
            for (const space of data.spaces ?? []) {
                if (targets.length >= MAX_DM_CONVERSATIONS_PER_SYNC) {
                    break;
                }
                if (!IsGoogleChatDirectMessageSpace(space)) {
                    continue;
                }
                const spaceName = NormalizeGoogleChatSpaceName(space.name);
                if (!spaceName) {
                    continue;
                }
                const bareId = spaceName.slice('spaces/'.length);
                if (
                    excludedChannels.has(spaceName.toLowerCase()) ||
                    excludedChannels.has(bareId.toLowerCase()) ||
                    (space.displayName && excludedChannels.has(space.displayName.trim().toLowerCase()))
                ) {
                    continue;
                }
                targets.push({
                    key: `d:${spaceName}`,
                    spaceName,
                    selectedKey: spaceName,
                    name: space.displayName?.trim() || undefined,
                    isDirectMessage: true,
                });
            }
            const nextToken = data.nextPageToken?.trim();
            if (!nextToken) {
                break;
            }
            pageToken = nextToken;
        }

        targets.sort((a, b) => CompareTargetKeys(a.key, b.key));
        return targets;
    }
}
