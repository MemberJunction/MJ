import { timingSafeEqual } from 'crypto';
import type { UserInfo } from '@memberjunction/core';
import {
    DEFAULT_EXCLUDED_SENSITIVITY_LABELS,
    type MJUserWorkSurfacePreferenceEntity,
    type WorkActivityParticipant,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { BaseWorkSurfaceSource } from './base-work-surface-source';
import {
    ExtractSafeHttpErrorCode,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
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
/** Default lookback window (24 hours) for initial mail sync passes to avoid walking full mailbox history. */
const INITIAL_MAIL_LOOKBACK_HOURS = 24;
/** Maximum pagination hops followed in a single surface sync pass. */
const MAX_SYNC_PAGES = 5;
/**
 * Microsoft Graph sensitivity values excluded by default on mail and calendar surfaces (F11):
 * `private`, `confidential`, and `personal`. Note: Microsoft Purview MIP extended sensitivity
 * labels are not fetched by the standard Graph Mail/Calendar REST endpoints.
 */
export const DEFAULT_EXCLUDED_GRAPH_SENSITIVITIES: readonly string[] = DEFAULT_EXCLUDED_SENSITIVITY_LABELS;

class WorkSurfaceHttpError extends Error {
    public readonly StatusCode: number;

    constructor(label: string, statusCode: number, detail: string) {
        // F13: never embed raw upstream response bodies in error messages; extract at most a safe error code.
        const safeCode = ExtractSafeHttpErrorCode(detail);
        super(safeCode ? `${label} failed (HTTP ${statusCode}: ${safeCode})` : `${label} failed (HTTP ${statusCode})`);
        this.name = 'WorkSurfaceHttpError';
        this.StatusCode = statusCode;
    }
}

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
        throw new WorkSurfaceHttpError(label, resp.status, detail);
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
    // F11: Graph `private`, `confidential`, and `personal` sensitivities are preserved in
    // SensitivityLabel and dropped by default in EvaluateWorkSurfaceExclusion before summarization.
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
    const secret = expectedSecret?.trim() ?? '';
    if (!secret) {
        return { Valid: false, Reason: 'Graph notification clientState verification secret is not configured.' };
    }
    const payload = SafeJSONParse<GraphNotificationPayload>(rawBody);
    if (!payload || !Array.isArray(payload.value) || payload.value.length === 0) {
        return { Valid: false, Reason: 'Empty or malformed Graph notification payload.' };
    }
    const itemKeys: string[] = [];
    let subId: string | null = null;
    for (const notif of payload.value) {
        const actual = notif.clientState ?? '';
        if (!actual || !constantTimeStringEqual(actual, secret)) {
            return { Valid: false, Reason: 'Graph notification clientState mismatch.' };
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
        _ownerUser: UserInfo,
        now?: Date
    ): Promise<WorkSurfaceChangeBatch> {
        const select = 'id,conversationId,parentFolderId,subject,bodyPreview,receivedDateTime,webLink,from,toRecipients,ccRecipients,categories,sensitivity';
        const buildInitialUrl = (): string => {
            const effectiveNowMs = (now ?? new Date()).getTime();
            const sinceIso = new Date(effectiveNowMs - INITIAL_MAIL_LOOKBACK_HOURS * 3600000).toISOString();
            return `${MS_GRAPH_API_BASE}/me/mailFolders('Inbox')/messages/delta?$top=${maxItems}&$select=${select}&$filter=${encodeURIComponent(`receivedDateTime ge ${sinceIso}`)}`;
        };

        const runDelta = async (startUrl: string): Promise<WorkSurfaceChangeBatch> => {
            const items: ObservedWorkSurfaceItem[] = [];
            let nextUrl: string | undefined = startUrl;
            let nextCursor: string | null = null;
            for (let page = 0; page < MAX_SYNC_PAGES && nextUrl && items.length < maxItems; page++) {
                const data = await fetchJson<GraphDeltaResponse<GraphMessage>>(
                    nextUrl,
                    oauth.AccessToken,
                    ['graph.microsoft.com'],
                    'Microsoft Graph mail delta'
                );
                for (const raw of data.value ?? []) {
                    if (items.length >= maxItems) {
                        break;
                    }
                    const mapped = mapGraphMessage(raw);
                    if (mapped) {
                        items.push(mapped);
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
            return { Items: items, NextCursor: nextCursor ?? cursor };
        };

        const initialUrl = cursor && cursor.startsWith('https://') ? cursor : buildInitialUrl();
        try {
            return await runDelta(initialUrl);
        } catch (err) {
            if (cursor && err instanceof WorkSurfaceHttpError && (err.StatusCode === 410 || err.StatusCode === 404)) {
                return runDelta(buildInitialUrl());
            }
            throw err;
        }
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
    nextPageToken?: string;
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
    const ltIdx = trimmed.lastIndexOf('<');
    if (ltIdx >= 0 && trimmed.endsWith('>')) {
        const inner = trimmed.slice(ltIdx + 1, -1).trim();
        if (inner.length > 0 && !inner.includes('<') && !inner.includes('>')) {
            const rawName = trimmed.slice(0, ltIdx).trim().replace(/^["']+|["']+$/g, '').trim();
            return {
                name: rawName || undefined,
                address: inner,
            };
        }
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
        ownerUser: UserInfo,
        _now?: Date
    ): Promise<WorkSurfaceChangeBatch> {
        let messageIds: string[] = [];
        let nextCursor: string | null = cursor;
        let usedFallbackList = false;

        const fetchRecentList = async (): Promise<void> => {
            usedFallbackList = true;
            nextCursor = null;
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
        };

        if (cursor && /^\d+$/.test(cursor.trim())) {
            try {
                const seen = new Set<string>();
                let pageToken: string | undefined;
                let latestHistoryId: string | null = null;
                let allPagesCompleted = false;
                for (let page = 0; page < MAX_SYNC_PAGES; page++) {
                    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
                    const historyUrl = `${GMAIL_API_BASE}/users/me/history?startHistoryId=${encodeURIComponent(cursor.trim())}&historyTypes=messageAdded&maxResults=${maxItems}${tokenParam}`;
                    const hist = await fetchJson<GmailHistoryResponse>(
                        historyUrl,
                        oauth.AccessToken,
                        ['gmail.googleapis.com'],
                        'Gmail history list'
                    );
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
                        latestHistoryId = hist.historyId;
                    }
                    if (!hist.nextPageToken || messageIds.length >= maxItems) {
                        allPagesCompleted = !hist.nextPageToken;
                        break;
                    }
                    pageToken = hist.nextPageToken;
                }
                if (allPagesCompleted && latestHistoryId) {
                    nextCursor = latestHistoryId;
                }
            } catch (err) {
                if (err instanceof WorkSurfaceHttpError && err.StatusCode === 404) {
                    // Expired Gmail startHistoryId — recover cleanly with a bounded inbox resync
                    await fetchRecentList();
                } else {
                    throw err;
                }
            }
        } else {
            await fetchRecentList();
        }

        const items: ObservedWorkSurfaceItem[] = [];
        for (const id of messageIds.slice(0, maxItems)) {
            const msgResp = await fetchJson<GmailMessageResponse>(
                `${GMAIL_API_BASE}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`,
                oauth.AccessToken,
                ['gmail.googleapis.com'],
                'Gmail message metadata'
            );
            if (usedFallbackList && msgResp.historyId && (!nextCursor || Number(msgResp.historyId) > Number(nextCursor))) {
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
        const secret = expectedSecret?.trim() ?? '';
        if (!secret) {
            return { Valid: false, Reason: 'Gmail Pub/Sub verification secret is not configured.' };
        }
        const token = headers['x-mj-pubsub-token'] ?? headers['X-MJ-PubSub-Token'] ?? '';
        if (!token || !constantTimeStringEqual(token, secret)) {
            return { Valid: false, Reason: 'Gmail Pub/Sub verification token mismatch.' };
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
    isCancelled?: boolean;
    '@removed'?: { reason?: string };
    organizer?: GraphRecipient;
    attendees?: Array<{ emailAddress?: GraphEmailAddress; type?: string }>;
    categories?: string[];
}

function mapGraphEvent(ev: GraphEvent): ObservedWorkSurfaceItem | null {
    if (ev.isCancelled || ev['@removed']) {
        return null;
    }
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
        _ownerUser: UserInfo,
        now?: Date
    ): Promise<WorkSurfaceChangeBatch> {
        const buildInitialUrl = (): string => {
            const effectiveNowMs = (now ?? new Date()).getTime();
            const startIso = new Date(effectiveNowMs - CALENDAR_LOOKBACK_HOURS * 3600000).toISOString();
            const endIso = new Date(effectiveNowMs + CALENDAR_LOOKAHEAD_HOURS * 3600000).toISOString();
            return `${MS_GRAPH_API_BASE}/me/calendarView/delta?startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$top=${maxItems}`;
        };

        const runDelta = async (startUrl: string): Promise<WorkSurfaceChangeBatch> => {
            const items: ObservedWorkSurfaceItem[] = [];
            let nextUrl: string | undefined = startUrl;
            let nextCursor: string | null = null;
            for (let page = 0; page < MAX_SYNC_PAGES && nextUrl && items.length < maxItems; page++) {
                const data = await fetchJson<GraphDeltaResponse<GraphEvent>>(
                    nextUrl,
                    oauth.AccessToken,
                    ['graph.microsoft.com'],
                    'Microsoft Graph calendar delta'
                );
                for (const raw of data.value ?? []) {
                    if (items.length >= maxItems) {
                        break;
                    }
                    const mapped = mapGraphEvent(raw);
                    if (mapped) {
                        items.push(mapped);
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
            return { Items: items, NextCursor: nextCursor ?? cursor };
        };

        const initialUrl = cursor && cursor.startsWith('https://') ? cursor : buildInitialUrl();
        try {
            return await runDelta(initialUrl);
        } catch (err) {
            if (cursor && err instanceof WorkSurfaceHttpError && (err.StatusCode === 410 || err.StatusCode === 404)) {
                return runDelta(buildInitialUrl());
            }
            throw err;
        }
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
    status?: string;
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
    if (ev.status?.toLowerCase() === 'cancelled') {
        return null;
    }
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
        _ownerUser: UserInfo,
        now?: Date
    ): Promise<WorkSurfaceChangeBatch> {
        const buildBaseUrl = (activeCursor: string | null): string => {
            if (activeCursor && activeCursor.trim().length > 0) {
                return `${GCAL_API_BASE}/calendars/primary/events?syncToken=${encodeURIComponent(activeCursor.trim())}&maxResults=${maxItems}`;
            }
            const effectiveNowMs = (now ?? new Date()).getTime();
            const timeMin = new Date(effectiveNowMs - CALENDAR_LOOKBACK_HOURS * 3600000).toISOString();
            const timeMax = new Date(effectiveNowMs + CALENDAR_LOOKAHEAD_HOURS * 3600000).toISOString();
            return `${GCAL_API_BASE}/calendars/primary/events?singleEvents=true&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=${maxItems}`;
        };

        const runPaged = async (activeCursor: string | null): Promise<WorkSurfaceChangeBatch> => {
            const baseUrl = buildBaseUrl(activeCursor);
            const items: ObservedWorkSurfaceItem[] = [];
            let pageToken: string | undefined;
            let nextSyncToken: string | null = null;
            for (let page = 0; page < MAX_SYNC_PAGES; page++) {
                const url = pageToken
                    ? `${baseUrl}&pageToken=${encodeURIComponent(pageToken)}`
                    : baseUrl;
                const data = await fetchJson<GoogleCalendarEventsResponse>(
                    url,
                    oauth.AccessToken,
                    ['www.googleapis.com'],
                    'Google Calendar events list'
                );
                for (const raw of data.items ?? []) {
                    if (items.length >= maxItems) {
                        break;
                    }
                    const mapped = mapGoogleCalendarEvent(raw);
                    if (mapped) {
                        items.push(mapped);
                    }
                }
                if (data.nextSyncToken) {
                    nextSyncToken = data.nextSyncToken;
                }
                if (!data.nextPageToken || items.length >= maxItems) {
                    break;
                }
                pageToken = data.nextPageToken;
            }
            return {
                Items: items,
                NextCursor: nextSyncToken ?? activeCursor,
            };
        };

        try {
            return await runPaged(cursor);
        } catch (err) {
            if (cursor && err instanceof WorkSurfaceHttpError && err.StatusCode === 410) {
                // Expired Google Calendar syncToken — clear cursor and run bounded fresh sync
                return runPaged(null);
            }
            throw err;
        }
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
        const secret = expectedSecret?.trim() ?? '';
        if (!secret) {
            return { Valid: false, Reason: 'Google Calendar X-Goog-Channel-Token verification secret is not configured.' };
        }
        const channelId = headers['x-goog-channel-id'] ?? headers['X-Goog-Channel-ID'] ?? null;
        const actualToken = headers['x-goog-channel-token'] ?? headers['X-Goog-Channel-Token'] ?? '';
        if (!actualToken || !constantTimeStringEqual(actualToken, secret)) {
            return { Valid: false, Reason: 'Google Calendar X-Goog-Channel-Token mismatch.' };
        }
        return {
            Valid: true,
            ExternalItemKeys: [],
            SubscriptionExternalID: channelId,
        };
    }
}
