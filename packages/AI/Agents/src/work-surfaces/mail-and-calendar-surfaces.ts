import { timingSafeEqual } from 'crypto';
import type { UserInfo } from '@memberjunction/core';
import type {
    MJUserWorkSurfacePreferenceEntity,
    WorkActivityParticipant,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { BaseWorkSurfaceSource } from './base-work-surface-source';
import type {
    ObservedWorkSurfaceItem,
    WorkSurfaceChangeBatch,
    WorkSurfaceNotificationVerificationResult,
    WorkSurfaceOAuthContext,
} from './work-surface-types';

/** Microsoft Graph REST API v1.0 base URL. */
const MS_GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0';
/** Gmail REST API v1 base URL. */
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1';
/** Google Calendar REST API v3 base URL. */
const GCAL_API_BASE = 'https://www.googleapis.com/calendar/v3';
/** Per-request HTTP timeout (15s) for external work-surface API calls. */
const SURFACE_HTTP_TIMEOUT_MS = 15000;
/** Default lookahead window (48 hours) for initial calendar sync passes. */
const CALENDAR_LOOKAHEAD_HOURS = 48;
/** Default lookback window (2 hours) for initial calendar sync passes. */
const CALENDAR_LOOKBACK_HOURS = 2;
/** Maximum characters retained from an upstream API error response. */
const SURFACE_ERROR_DETAIL_MAX_CHARS = 300;

function constantTimeStringEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return timingSafeEqual(bufA, bufB);
}

function assertTrustedHttpsUrl(rawUrl: string, allowedHosts: readonly string[]): string {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
        throw new Error(`Refusing non-HTTPS work-surface URL '${parsed.protocol}'.`);
    }
    const host = parsed.hostname.toLowerCase();
    const ok = allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
    if (!ok) {
        throw new Error(`Refusing to send OAuth credentials to untrusted host '${parsed.hostname}'.`);
    }
    return parsed.toString();
}

async function fetchJson<T>(
    url: string,
    accessToken: string,
    allowedHosts: readonly string[],
    label: string
): Promise<T> {
    const trusted = assertTrustedHttpsUrl(url, allowedHosts);
    const resp = await fetch(trusted, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
        },
        signal: AbortSignal.timeout(SURFACE_HTTP_TIMEOUT_MS),
    });
    if (!resp.ok) {
        const detail = await resp.text();
        throw new Error(`${label} failed (${resp.status}): ${detail.slice(0, SURFACE_ERROR_DETAIL_MAX_CHARS)}`);
    }
    return (await resp.json()) as T;
}

// =============================================================================
// 1. Microsoft 365 Mail Surface (Microsoft Graph)
// =============================================================================

interface GraphEmailAddress {
    name?: string;
    address?: string;
}

interface GraphRecipient {
    emailAddress?: GraphEmailAddress;
}

interface GraphMessage {
    id?: string;
    conversationId?: string;
    parentFolderId?: string;
    subject?: string;
    bodyPreview?: string;
    receivedDateTime?: string;
    webLink?: string;
    from?: GraphRecipient;
    toRecipients?: GraphRecipient[];
    ccRecipients?: GraphRecipient[];
    categories?: string[];
    sensitivity?: string;
}

interface GraphDeltaResponse<T> {
    value?: T[];
    '@odata.deltaLink'?: string;
    '@odata.nextLink'?: string;
}

interface GraphNotificationPayload {
    value?: Array<{
        subscriptionId?: string;
        clientState?: string;
        resourceData?: { id?: string };
    }>;
}

function mapGraphMessage(msg: GraphMessage): ObservedWorkSurfaceItem | null {
    const id = msg.id?.trim();
    if (!id) {
        return null;
    }
    const participants: WorkActivityParticipant[] = [];
    const fromAddr = msg.from?.emailAddress?.address?.trim() || null;
    if (fromAddr || msg.from?.emailAddress?.name) {
        participants.push({
            name: msg.from?.emailAddress?.name?.trim() || undefined,
            address: fromAddr || undefined,
            role: 'from',
        });
    }
    for (const r of msg.toRecipients ?? []) {
        if (r.emailAddress?.address || r.emailAddress?.name) {
            participants.push({
                name: r.emailAddress?.name?.trim() || undefined,
                address: r.emailAddress?.address?.trim() || undefined,
                role: 'to',
            });
        }
    }
    for (const r of msg.ccRecipients ?? []) {
        if (r.emailAddress?.address || r.emailAddress?.name) {
            participants.push({
                name: r.emailAddress?.name?.trim() || undefined,
                address: r.emailAddress?.address?.trim() || undefined,
                role: 'cc',
            });
        }
    }
    const sensitivity = msg.sensitivity?.trim() || null;
    return {
        ExternalItemKey: id,
        ExternalThreadKey: msg.conversationId?.trim() || null,
        ChannelOrFolderKey: msg.parentFolderId?.trim() || null,
        ActivityKind: 'Email',
        SubjectOrTitle: msg.subject?.trim() || null,
        Participants: participants,
        OccurredAt: msg.receivedDateTime ? new Date(msg.receivedDateTime) : new Date(),
        DeepLinkURL: msg.webLink?.trim() || null,
        SensitivityLabel: sensitivity,
        IsPrivate: sensitivity?.toLowerCase() === 'private',
        IsDirectMessage: false,
        SenderAddress: fromAddr,
        FolderOrLabelKeys: [
            ...(msg.parentFolderId ? [msg.parentFolderId] : []),
            ...(msg.categories ?? []),
        ],
        SnippetForSummary: msg.bodyPreview?.trim() || null,
    };
}

function verifyGraphClientStateNotification(
    rawBody: string,
    expectedSecret?: string
): WorkSurfaceNotificationVerificationResult {
    const payload = SafeJSONParse<GraphNotificationPayload>(rawBody);
    if (!payload || !Array.isArray(payload.value) || payload.value.length === 0) {
        return { Valid: false, Reason: 'Empty or malformed Graph notification payload.' };
    }
    const itemKeys: string[] = [];
    let subId: string | null = null;
    for (const notif of payload.value) {
        if (expectedSecret) {
            const actual = notif.clientState ?? '';
            if (!actual || !constantTimeStringEqual(actual, expectedSecret)) {
                return { Valid: false, Reason: 'Graph notification clientState mismatch.' };
            }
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

/** Microsoft 365 mailbox surface driver (`MicrosoftMailSurface`). */
@RegisterClass(BaseWorkSurfaceSource, 'MicrosoftMailSurface')
export class MicrosoftMailSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'MicrosoftMail';
    }

    protected override async ListChanges(
        oauth: WorkSurfaceOAuthContext,
        _preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const select = 'id,conversationId,parentFolderId,subject,bodyPreview,receivedDateTime,webLink,from,toRecipients,ccRecipients,categories,sensitivity';
        const url =
            cursor && cursor.startsWith('https://')
                ? cursor
                : `${MS_GRAPH_API_BASE}/me/mailFolders('Inbox')/messages/delta?$top=${maxItems}&$select=${select}`;
        const data = await fetchJson<GraphDeltaResponse<GraphMessage>>(
            url,
            oauth.AccessToken,
            ['graph.microsoft.com'],
            'Microsoft Graph mail delta'
        );
        const items = (data.value ?? [])
            .map(mapGraphMessage)
            .filter((x): x is ObservedWorkSurfaceItem => x !== null);
        return {
            Items: items,
            NextCursor: data['@odata.deltaLink'] ?? data['@odata.nextLink'] ?? cursor,
        };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const url = `${MS_GRAPH_API_BASE}/me/messages/${encodeURIComponent(externalItemKey)}`;
        const msg = await fetchJson<GraphMessage>(
            url,
            oauth.AccessToken,
            ['graph.microsoft.com'],
            'Microsoft Graph mail fetch'
        );
        return mapGraphMessage(msg);
    }

    public override async VerifyNotification(
        _headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        return verifyGraphClientStateNotification(rawBody, expectedSecret);
    }
}

// =============================================================================
// 2. Gmail Surface (Google Gmail REST API v1)
// =============================================================================

interface GmailListResponse {
    messages?: Array<{ id?: string; threadId?: string }>;
}

interface GmailHistoryResponse {
    historyId?: string;
    history?: Array<{
        messagesAdded?: Array<{ message?: { id?: string; threadId?: string } }>;
    }>;
}

interface GmailMessageResponse {
    id?: string;
    threadId?: string;
    historyId?: string;
    labelIds?: string[];
    snippet?: string;
    internalDate?: string;
    payload?: {
        headers?: Array<{ name?: string; value?: string }>;
    };
}

function parseEmailHeaderAddress(raw: string | undefined): { name?: string; address?: string } {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return {};
    }
    const angleMatch = /^(.*)<([^<>]+)>$/.exec(trimmed);
    if (angleMatch) {
        return {
            name: angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, '') || undefined,
            address: angleMatch[2].trim(),
        };
    }
    return { address: trimmed };
}

function mapGmailMessage(msg: GmailMessageResponse): ObservedWorkSurfaceItem | null {
    const id = msg.id?.trim();
    if (!id) {
        return null;
    }
    const headerMap = new Map<string, string>();
    for (const h of msg.payload?.headers ?? []) {
        if (h.name && h.value) {
            headerMap.set(h.name.toLowerCase(), h.value);
        }
    }
    const fromParsed = parseEmailHeaderAddress(headerMap.get('from'));
    const participants: WorkActivityParticipant[] = [];
    if (fromParsed.address || fromParsed.name) {
        participants.push({ ...fromParsed, role: 'from' });
    }
    for (const field of ['to', 'cc'] as const) {
        const rawList = headerMap.get(field);
        if (rawList) {
            for (const part of rawList.split(',')) {
                const parsed = parseEmailHeaderAddress(part);
                if (parsed.address || parsed.name) {
                    participants.push({ ...parsed, role: field });
                }
            }
        }
    }
    const occurredMs = msg.internalDate ? Number(msg.internalDate) : NaN;
    return {
        ExternalItemKey: id,
        ExternalThreadKey: msg.threadId?.trim() || null,
        ChannelOrFolderKey: msg.labelIds?.[0] ?? 'INBOX',
        ActivityKind: 'Email',
        SubjectOrTitle: headerMap.get('subject')?.trim() || null,
        Participants: participants,
        OccurredAt: Number.isFinite(occurredMs) ? new Date(occurredMs) : new Date(),
        DeepLinkURL: `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(id)}`,
        SensitivityLabel: null,
        IsPrivate: false,
        IsDirectMessage: false,
        SenderAddress: fromParsed.address ?? null,
        FolderOrLabelKeys: msg.labelIds ?? [],
        SnippetForSummary: msg.snippet?.trim() || null,
    };
}

/** Gmail mailbox surface driver (`GmailSurface`). */
@RegisterClass(BaseWorkSurfaceSource, 'GmailSurface')
export class GmailSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'Gmail';
    }

    protected override async ListChanges(
        oauth: WorkSurfaceOAuthContext,
        _preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        let messageIds: string[] = [];
        let nextCursor: string | null = cursor;

        if (cursor && /^\d+$/.test(cursor.trim())) {
            const historyUrl = `${GMAIL_API_BASE}/users/me/history?startHistoryId=${encodeURIComponent(cursor.trim())}&historyTypes=messageAdded&maxResults=${maxItems}`;
            const hist = await fetchJson<GmailHistoryResponse>(
                historyUrl,
                oauth.AccessToken,
                ['gmail.googleapis.com'],
                'Gmail history list'
            );
            const seen = new Set<string>();
            for (const h of hist.history ?? []) {
                for (const added of h.messagesAdded ?? []) {
                    const id = added.message?.id?.trim();
                    if (id && !seen.has(id)) {
                        seen.add(id);
                        messageIds.push(id);
                    }
                }
            }
            if (hist.historyId) {
                nextCursor = hist.historyId;
            }
        } else {
            const listUrl = `${GMAIL_API_BASE}/users/me/messages?maxResults=${maxItems}&labelIds=INBOX`;
            const list = await fetchJson<GmailListResponse>(
                listUrl,
                oauth.AccessToken,
                ['gmail.googleapis.com'],
                'Gmail messages list'
            );
            messageIds = (list.messages ?? [])
                .map((m) => m.id?.trim() ?? '')
                .filter(Boolean)
                .slice(0, maxItems);
        }

        const items: ObservedWorkSurfaceItem[] = [];
        for (const id of messageIds.slice(0, maxItems)) {
            const msgResp = await fetchJson<GmailMessageResponse>(
                `${GMAIL_API_BASE}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`,
                oauth.AccessToken,
                ['gmail.googleapis.com'],
                'Gmail message metadata'
            );
            if (msgResp.historyId && (!nextCursor || Number(msgResp.historyId) > Number(nextCursor))) {
                nextCursor = msgResp.historyId;
            }
            const mapped = mapGmailMessage(msgResp);
            if (mapped) {
                items.push(mapped);
            }
        }
        void ownerUser;
        return { Items: items, NextCursor: nextCursor };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const msgResp = await fetchJson<GmailMessageResponse>(
            `${GMAIL_API_BASE}/users/me/messages/${encodeURIComponent(externalItemKey)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`,
            oauth.AccessToken,
            ['gmail.googleapis.com'],
            'Gmail message fetch'
        );
        return mapGmailMessage(msgResp);
    }

    public override async VerifyNotification(
        headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        if (expectedSecret) {
            const token = headers['x-mj-pubsub-token'] ?? headers['X-MJ-PubSub-Token'] ?? '';
            if (!token || !constantTimeStringEqual(token, expectedSecret)) {
                return { Valid: false, Reason: 'Gmail Pub/Sub verification token mismatch.' };
            }
        }
        const parsed = SafeJSONParse<{ message?: { data?: string; messageId?: string } }>(rawBody);
        if (!parsed?.message?.data) {
            return { Valid: false, Reason: 'Missing Pub/Sub message.data in Gmail notification.' };
        }
        return {
            Valid: true,
            ExternalItemKeys: parsed.message.messageId ? [parsed.message.messageId] : [],
        };
    }
}

// =============================================================================
// 3. Microsoft 365 Calendar Surface (Microsoft Graph)
// =============================================================================

interface GraphEvent {
    id?: string;
    iCalUId?: string;
    subject?: string;
    bodyPreview?: string;
    start?: { dateTime?: string; timeZone?: string };
    webLink?: string;
    sensitivity?: string;
    organizer?: GraphRecipient;
    attendees?: Array<{ emailAddress?: GraphEmailAddress; type?: string }>;
    categories?: string[];
}

function mapGraphEvent(ev: GraphEvent): ObservedWorkSurfaceItem | null {
    const id = ev.id?.trim();
    if (!id) {
        return null;
    }
    const participants: WorkActivityParticipant[] = [];
    const orgAddr = ev.organizer?.emailAddress?.address?.trim() || null;
    if (orgAddr || ev.organizer?.emailAddress?.name) {
        participants.push({
            name: ev.organizer?.emailAddress?.name?.trim() || undefined,
            address: orgAddr || undefined,
            role: 'organizer',
        });
    }
    for (const att of ev.attendees ?? []) {
        if (att.emailAddress?.address || att.emailAddress?.name) {
            participants.push({
                name: att.emailAddress?.name?.trim() || undefined,
                address: att.emailAddress?.address?.trim() || undefined,
                role: att.type?.toLowerCase() || 'attendee',
            });
        }
    }
    const sensitivity = ev.sensitivity?.trim() || null;
    const isPrivate = sensitivity?.toLowerCase() === 'private';
    const startRaw = ev.start?.dateTime;
    const occurredAt = startRaw
        ? new Date(startRaw.endsWith('Z') ? startRaw : `${startRaw}Z`)
        : new Date();

    return {
        ExternalItemKey: id,
        ExternalThreadKey: ev.iCalUId?.trim() || null,
        ChannelOrFolderKey: 'primary',
        ActivityKind: 'Calendar Event',
        SubjectOrTitle: ev.subject?.trim() || null,
        Participants: participants,
        OccurredAt: Number.isFinite(occurredAt.getTime()) ? occurredAt : new Date(),
        DeepLinkURL: ev.webLink?.trim() || null,
        SensitivityLabel: sensitivity,
        IsPrivate: isPrivate,
        IsDirectMessage: false,
        SenderAddress: orgAddr,
        FolderOrLabelKeys: ev.categories ?? [],
        SnippetForSummary: ev.bodyPreview?.trim() || null,
    };
}

/** Microsoft 365 calendar surface driver (`MicrosoftCalendarSurface`). */
@RegisterClass(BaseWorkSurfaceSource, 'MicrosoftCalendarSurface')
export class MicrosoftCalendarSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'MicrosoftCalendar';
    }

    protected override async ListChanges(
        oauth: WorkSurfaceOAuthContext,
        _preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const now = Date.now();
        const startIso = new Date(now - CALENDAR_LOOKBACK_HOURS * 3600000).toISOString();
        const endIso = new Date(now + CALENDAR_LOOKAHEAD_HOURS * 3600000).toISOString();
        const url =
            cursor && cursor.startsWith('https://')
                ? cursor
                : `${MS_GRAPH_API_BASE}/me/calendarView/delta?startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$top=${maxItems}`;
        const data = await fetchJson<GraphDeltaResponse<GraphEvent>>(
            url,
            oauth.AccessToken,
            ['graph.microsoft.com'],
            'Microsoft Graph calendar delta'
        );
        const items = (data.value ?? [])
            .map(mapGraphEvent)
            .filter((x): x is ObservedWorkSurfaceItem => x !== null);
        return {
            Items: items,
            NextCursor: data['@odata.deltaLink'] ?? data['@odata.nextLink'] ?? cursor,
        };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const url = `${MS_GRAPH_API_BASE}/me/events/${encodeURIComponent(externalItemKey)}`;
        const ev = await fetchJson<GraphEvent>(
            url,
            oauth.AccessToken,
            ['graph.microsoft.com'],
            'Microsoft Graph event fetch'
        );
        return mapGraphEvent(ev);
    }

    public override async VerifyNotification(
        _headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        return verifyGraphClientStateNotification(rawBody, expectedSecret);
    }
}

// =============================================================================
// 4. Google Calendar Surface (Google Calendar REST API v3)
// =============================================================================

interface GoogleCalendarEvent {
    id?: string;
    recurringEventId?: string;
    summary?: string;
    description?: string;
    htmlLink?: string;
    visibility?: string;
    start?: { dateTime?: string; date?: string };
    organizer?: { email?: string; displayName?: string };
    attendees?: Array<{ email?: string; displayName?: string }>;
}

interface GoogleCalendarEventsResponse {
    items?: GoogleCalendarEvent[];
    nextSyncToken?: string;
    nextPageToken?: string;
}

function mapGoogleCalendarEvent(ev: GoogleCalendarEvent): ObservedWorkSurfaceItem | null {
    const id = ev.id?.trim();
    if (!id) {
        return null;
    }
    const participants: WorkActivityParticipant[] = [];
    const orgAddr = ev.organizer?.email?.trim() || null;
    if (orgAddr || ev.organizer?.displayName) {
        participants.push({
            name: ev.organizer?.displayName?.trim() || undefined,
            address: orgAddr || undefined,
            role: 'organizer',
        });
    }
    for (const att of ev.attendees ?? []) {
        if (att.email || att.displayName) {
            participants.push({
                name: att.displayName?.trim() || undefined,
                address: att.email?.trim() || undefined,
                role: 'attendee',
            });
        }
    }
    const visibility = ev.visibility?.trim() || null;
    const isPrivate = visibility?.toLowerCase() === 'private';
    const startRaw = ev.start?.dateTime ?? ev.start?.date;
    const occurredAt = startRaw ? new Date(startRaw) : new Date();

    return {
        ExternalItemKey: id,
        ExternalThreadKey: ev.recurringEventId?.trim() || null,
        ChannelOrFolderKey: 'primary',
        ActivityKind: 'Calendar Event',
        SubjectOrTitle: ev.summary?.trim() || null,
        Participants: participants,
        OccurredAt: Number.isFinite(occurredAt.getTime()) ? occurredAt : new Date(),
        DeepLinkURL: ev.htmlLink?.trim() || null,
        SensitivityLabel: visibility,
        IsPrivate: isPrivate,
        IsDirectMessage: false,
        SenderAddress: orgAddr,
        FolderOrLabelKeys: ['primary'],
        SnippetForSummary: ev.description?.trim() || null,
    };
}

/** Google Calendar surface driver (`GoogleCalendarSurface`). */
@RegisterClass(BaseWorkSurfaceSource, 'GoogleCalendarSurface')
export class GoogleCalendarSurface extends BaseWorkSurfaceSource {
    public override get SurfaceCode(): string {
        return 'GoogleCalendar';
    }

    protected override async ListChanges(
        oauth: WorkSurfaceOAuthContext,
        _preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        let url: string;
        if (cursor && cursor.trim().length > 0) {
            url = `${GCAL_API_BASE}/calendars/primary/events?syncToken=${encodeURIComponent(cursor.trim())}&maxResults=${maxItems}`;
        } else {
            const now = Date.now();
            const timeMin = new Date(now - CALENDAR_LOOKBACK_HOURS * 3600000).toISOString();
            const timeMax = new Date(now + CALENDAR_LOOKAHEAD_HOURS * 3600000).toISOString();
            url = `${GCAL_API_BASE}/calendars/primary/events?singleEvents=true&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=${maxItems}`;
        }

        const data = await fetchJson<GoogleCalendarEventsResponse>(
            url,
            oauth.AccessToken,
            ['www.googleapis.com'],
            'Google Calendar events list'
        );
        const items = (data.items ?? [])
            .map(mapGoogleCalendarEvent)
            .filter((x): x is ObservedWorkSurfaceItem => x !== null);
        return {
            Items: items,
            NextCursor: data.nextSyncToken ?? cursor,
        };
    }

    protected override async FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const url = `${GCAL_API_BASE}/calendars/primary/events/${encodeURIComponent(externalItemKey)}`;
        const ev = await fetchJson<GoogleCalendarEvent>(
            url,
            oauth.AccessToken,
            ['www.googleapis.com'],
            'Google Calendar event fetch'
        );
        return mapGoogleCalendarEvent(ev);
    }

    public override async VerifyNotification(
        headers: Readonly<Record<string, string | undefined>>,
        _rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        const channelId = headers['x-goog-channel-id'] ?? headers['X-Goog-Channel-ID'] ?? null;
        if (expectedSecret) {
            const actualToken = headers['x-goog-channel-token'] ?? headers['X-Goog-Channel-Token'] ?? '';
            if (!actualToken || !constantTimeStringEqual(actualToken, expectedSecret)) {
                return { Valid: false, Reason: 'Google Calendar X-Goog-Channel-Token mismatch.' };
            }
        }
        return {
            Valid: true,
            ExternalItemKeys: [],
            SubscriptionExternalID: channelId,
        };
    }
}
