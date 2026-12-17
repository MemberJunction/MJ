import {
    IsJsonObject,
    IsOSNotificationDeepLink,
    JsonObject,
    OSNotificationAction,
    OSNotificationDeepLink,
    OSNotificationPayload,
    RuntimeValue,
} from '@memberjunction/interactive-component-types';

/**
 * Minimal structural contract of a Web Push `PushMessageData` payload.
 */
export interface MJPushMessageDataLike {
    text(): string;
    json?(): RuntimeValue;
}

/**
 * Minimal structural contract of a Service Worker `PushEvent`.
 */
export interface MJPushEventLike {
    readonly data?: MJPushMessageDataLike | null;
    waitUntil(promise: Promise<void>): void;
}

/**
 * Minimal structural contract of a displayed Service Worker notification object.
 */
export interface MJServiceWorkerNotificationLike {
    readonly title?: string;
    readonly body?: string;
    readonly tag?: string;
    readonly data?: RuntimeValue;
    close(): void;
}

/**
 * Minimal structural contract of a Service Worker `NotificationEvent` (`notificationclick`).
 */
export interface MJNotificationClickEventLike {
    readonly action?: string;
    readonly notification: MJServiceWorkerNotificationLike;
    waitUntil(promise: Promise<void>): void;
}

/**
 * Minimal structural contract of a Service Worker `WindowClient`.
 */
export interface MJWindowClientLike {
    readonly url: string;
    readonly focused?: boolean;
    focus(): Promise<MJWindowClientLike | void>;
    navigate?(url: string): Promise<MJWindowClientLike | null | void>;
    postMessage?(message: JsonObject): void;
}

/**
 * Minimal structural contract of `ServiceWorkerGlobalScope.clients`.
 */
export interface MJServiceWorkerClientsLike {
    matchAll(options?: { type?: 'window' | 'worker' | 'sharedworker' | 'all'; includeUncontrolled?: boolean }): Promise<readonly MJWindowClientLike[]>;
    openWindow(url: string): Promise<MJWindowClientLike | null>;
}

/**
 * Minimal structural contract of `ServiceWorkerGlobalScope.registration`.
 */
export interface MJServiceWorkerRegistrationLike {
    showNotification(title: string, options?: MJShowNotificationOptions): Promise<void>;
}

/**
 * Notification options forwarded to `registration.showNotification`.
 */
export interface MJShowNotificationOptions {
    readonly body?: string;
    readonly icon?: string;
    readonly badge?: string;
    readonly tag?: string;
    readonly silent?: boolean;
    readonly requireInteraction?: boolean;
    readonly data?: JsonObject;
    readonly actions?: ReadonlyArray<{ readonly action: string; readonly title: string }>;
}

/**
 * Minimal structural contract of a Service Worker `self` global scope.
 */
export interface MJServiceWorkerScopeLike {
    readonly registration: MJServiceWorkerRegistrationLike;
    readonly clients: MJServiceWorkerClientsLike;
    readonly location?: { readonly origin: string };
    addEventListener(type: 'push', listener: (event: MJPushEventLike) => void): void;
    addEventListener(type: 'notificationclick', listener: (event: MJNotificationClickEventLike) => void): void;
    removeEventListener(type: 'push', listener: (event: MJPushEventLike) => void): void;
    removeEventListener(type: 'notificationclick', listener: (event: MJNotificationClickEventLike) => void): void;
}

/**
 * Normalized Web Push payload produced by {@link ParseWebPushPayload}.
 */
export interface MJWebPushNotificationPayload {
    readonly Id: string;
    readonly Title: string;
    readonly Body: string;
    readonly IconUrl?: string;
    readonly BadgeUrl?: string;
    readonly Tag?: string;
    readonly Silent?: boolean;
    readonly RequireInteraction?: boolean;
    readonly TargetUrl?: string;
    readonly DeepLink?: OSNotificationDeepLink;
    readonly Data?: JsonObject;
    readonly Actions?: readonly OSNotificationAction[];
}

const DEFAULT_NOTIFICATION_TITLE = 'MemberJunction';
const DEFAULT_TARGET_PATH = '/';
const ASCII_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/;
const SCHEME_PREFIX_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

/**
 * Parses a raw Web Push event payload (JSON object or plain text fallback) into a sanitized
 * {@link MJWebPushNotificationPayload}. Returns `null` for empty input.
 */
export function ParseWebPushPayload(rawText: string | null | undefined): MJWebPushNotificationPayload | null {
    if (typeof rawText !== 'string') {
        return null;
    }
    const trimmed = rawText.trim();
    if (!trimmed) {
        return null;
    }

    let parsed: RuntimeValue;
    try {
        parsed = JSON.parse(trimmed) as RuntimeValue;
    } catch {
        return {
            Id: `webpush-${Date.now()}`,
            Title: DEFAULT_NOTIFICATION_TITLE,
            Body: trimmed,
        };
    }

    if (!IsJsonObject(parsed)) {
        return {
            Id: `webpush-${Date.now()}`,
            Title: DEFAULT_NOTIFICATION_TITLE,
            Body: trimmed,
        };
    }

    return normalizeWebPushJsonObject(parsed);
}

/**
 * Resolves a notification click target URL strictly within the service worker's origin.
 * Rejects cross-origin redirects, protocol-relative URLs (`//evil.com`), control characters,
 * and dangerous schemes (`javascript:`, `data:`, `vbscript:`).
 */
export function ResolveSafeServiceWorkerTargetUrl(
    rawUrl: string | undefined,
    origin: string | undefined
): string {
    return resolveSafeHttpTargetUrlOrNull(rawUrl, origin) ?? DEFAULT_TARGET_PATH;
}

function resolveSafeHttpTargetUrlOrNull(
    rawUrl: string | undefined,
    origin: string | undefined
): string | null {
    if (!rawUrl || typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || ASCII_CONTROL_PATTERN.test(trimmed)) {
        return null;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
        return null;
    }
    if (trimmed.startsWith('/')) {
        return trimmed;
    }
    if (!SCHEME_PREFIX_PATTERN.test(trimmed)) {
        return `/${trimmed}`;
    }
    if (!origin) {
        return null;
    }
    try {
        const resolved = new URL(trimmed);
        if ((resolved.protocol === 'https:' || resolved.protocol === 'http:') && resolved.origin === origin) {
            return `${resolved.pathname}${resolved.search}${resolved.hash}`;
        }
    } catch {
        return null;
    }
    return null;
}

/**
 * Handles an incoming Service Worker `push` event: parses the JSON payload and displays
 * the OS notification via `scope.registration.showNotification(...)`.
 */
export async function HandleServiceWorkerPushEvent(
    scope: MJServiceWorkerScopeLike,
    event: MJPushEventLike
): Promise<boolean> {
    const rawText = readPushEventText(event);
    const payload = ParseWebPushPayload(rawText);
    if (!payload) {
        return false;
    }

    const notificationData: JsonObject = {
        NotificationId: payload.Id,
        ...(payload.TargetUrl ? { Url: payload.TargetUrl } : {}),
        ...(payload.DeepLink ? { DeepLink: serializeDeepLinkToJson(payload.DeepLink) } : {}),
        ...(payload.Data ? { Data: payload.Data } : {}),
        Payload: serializePayloadToJson(payload),
    };

    const options: MJShowNotificationOptions = {
        body: payload.Body,
        tag: payload.Tag ?? payload.Id,
        ...(payload.IconUrl ? { icon: payload.IconUrl } : {}),
        ...(payload.BadgeUrl ? { badge: payload.BadgeUrl } : {}),
        ...(payload.Silent !== undefined ? { silent: payload.Silent } : {}),
        ...(payload.RequireInteraction !== undefined ? { requireInteraction: payload.RequireInteraction } : {}),
        ...(payload.Actions && payload.Actions.length > 0
            ? { actions: payload.Actions.map((a) => ({ action: a.Id, title: a.Title })) }
            : {}),
        data: notificationData,
    };

    await scope.registration.showNotification(payload.Title, options);
    return true;
}

/**
 * Handles a Service Worker `notificationclick` event: closes the notification, focuses an
 * existing same-origin client window (posting a structured `mj:os-notification-click` message
 * and navigating when needed), or opens a new window at the validated target URL.
 */
export async function HandleServiceWorkerNotificationClickEvent(
    scope: MJServiceWorkerScopeLike,
    event: MJNotificationClickEventLike
): Promise<boolean> {
    event.notification.close();

    const origin = scope.location?.origin;
    const rawData = IsJsonObject(event.notification.data as RuntimeValue)
        ? (event.notification.data as JsonObject)
        : null;
    const actionId = typeof event.action === 'string' && event.action.trim().length > 0
        ? event.action.trim()
        : undefined;

    const resolvedDeepLink = extractClickDeepLink(rawData, actionId);
    const rawTargetUrl = resolvedDeepLink?.Url
        ?? resolvedDeepLink?.Route
        ?? readString(rawData, 'Url', 'url');
    const safeNavTarget = resolveSafeHttpTargetUrlOrNull(rawTargetUrl, origin);
    const targetUrl = safeNavTarget ?? DEFAULT_TARGET_PATH;

    const clients = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const sameOriginClient = selectBestWindowClient(clients, origin);

    if (sameOriginClient) {
        await sameOriginClient.focus();
        if (typeof sameOriginClient.postMessage === 'function') {
            const notificationId = readString(rawData, 'NotificationId');
            const clickMessage: JsonObject = {
                type: 'mj:os-notification-click',
                ...(notificationId ? { notificationId } : {}),
                ...(actionId ? { actionId } : {}),
                ...(resolvedDeepLink ? { deepLink: serializeDeepLinkToJson(resolvedDeepLink) } : {}),
                ...(rawData && IsJsonObject(rawData['Payload']) ? { payload: rawData['Payload'] } : {}),
            };
            sameOriginClient.postMessage(clickMessage);
            return true;
        }

        if (safeNavTarget && typeof sameOriginClient.navigate === 'function') {
            const fullTarget = origin ? `${origin}${safeNavTarget}` : safeNavTarget;
            if (sameOriginClient.url !== fullTarget) {
                await sameOriginClient.navigate(safeNavTarget);
            }
        }
        return true;
    }

    await scope.clients.openWindow(targetUrl);
    return true;
}

/**
 * Registers `push` and `notificationclick` listeners on a Service Worker global scope and
 * returns an idempotent unsubscribe handle.
 */
export function RegisterWebPushServiceWorkerListeners(scope: MJServiceWorkerScopeLike): () => void {
    const onPush = (event: MJPushEventLike): void => {
        event.waitUntil(HandleServiceWorkerPushEvent(scope, event).then(() => undefined));
    };
    const onNotificationClick = (event: MJNotificationClickEventLike): void => {
        event.waitUntil(HandleServiceWorkerNotificationClickEvent(scope, event).then(() => undefined));
    };

    scope.addEventListener('push', onPush);
    scope.addEventListener('notificationclick', onNotificationClick);

    let active = true;
    return () => {
        if (!active) {
            return;
        }
        active = false;
        scope.removeEventListener('push', onPush);
        scope.removeEventListener('notificationclick', onNotificationClick);
    };
}

function readPushEventText(event: MJPushEventLike): string | null {
    if (!event.data) {
        return null;
    }
    try {
        return event.data.text();
    } catch {
        return null;
    }
}

function normalizeWebPushJsonObject(obj: JsonObject): MJWebPushNotificationPayload {
    const nested = IsJsonObject(obj['notification']) ? obj['notification'] : null;
    const id = readString(obj, 'Id', 'id', 'notificationId') ?? `webpush-${Date.now()}`;
    const title = readString(obj, 'Title', 'title')
        ?? readString(nested, 'Title', 'title')
        ?? DEFAULT_NOTIFICATION_TITLE;
    const body = readString(obj, 'Body', 'body', 'message')
        ?? readString(nested, 'Body', 'body')
        ?? '';
    const iconUrl = sanitizeRelativeOrHttpUrl(readString(obj, 'IconUrl', 'icon') ?? readString(nested, 'icon'));
    const badgeUrl = sanitizeRelativeOrHttpUrl(readString(obj, 'BadgeUrl', 'badge') ?? readString(nested, 'badge'));
    const tag = readString(obj, 'Tag', 'tag') ?? readString(nested, 'tag');
    const silent = readBoolean(obj, 'Silent', 'silent');
    const requireInteraction = readBoolean(obj, 'RequireInteraction', 'requireInteraction');
    const data = IsJsonObject(obj['Data'])
        ? obj['Data']
        : (IsJsonObject(obj['data']) ? obj['data'] : undefined);

    const rawDeepLink = obj['DeepLink'] ?? obj['deepLink'] ?? (data ? data['DeepLink'] ?? data['deepLink'] : undefined);
    const deepLink = IsOSNotificationDeepLink(rawDeepLink) ? rawDeepLink : undefined;
    const targetUrl = readString(obj, 'Url', 'url')
        ?? readString(data ?? null, 'Url', 'url')
        ?? deepLink?.Url
        ?? deepLink?.Route;
    const actions = parseWebPushActions(obj['Actions'] ?? obj['actions']);

    return {
        Id: id,
        Title: title,
        Body: body,
        ...(iconUrl ? { IconUrl: iconUrl } : {}),
        ...(badgeUrl ? { BadgeUrl: badgeUrl } : {}),
        ...(tag ? { Tag: tag } : {}),
        ...(silent !== undefined ? { Silent: silent } : {}),
        ...(requireInteraction !== undefined ? { RequireInteraction: requireInteraction } : {}),
        ...(targetUrl ? { TargetUrl: targetUrl } : {}),
        ...(deepLink ? { DeepLink: deepLink } : {}),
        ...(data ? { Data: data } : {}),
        ...(actions.length > 0 ? { Actions: actions } : {}),
    };
}

function parseWebPushActions(raw: RuntimeValue): OSNotificationAction[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const result: OSNotificationAction[] = [];
    for (const item of raw) {
        if (!IsJsonObject(item)) {
            continue;
        }
        const id = readString(item, 'Id', 'id', 'action');
        const title = readString(item, 'Title', 'title');
        if (!id || !title) {
            continue;
        }
        const rawLink = item['DeepLink'] ?? item['deepLink'];
        const deepLink = IsOSNotificationDeepLink(rawLink) ? rawLink : undefined;
        result.push({
            Id: id,
            Title: title,
            ...(deepLink ? { DeepLink: deepLink } : {}),
        });
    }
    return result;
}

function extractClickDeepLink(
    rawData: JsonObject | null,
    actionId: string | undefined
): OSNotificationDeepLink | undefined {
    if (!rawData) {
        return undefined;
    }
    if (actionId && IsJsonObject(rawData['Payload']) && Array.isArray(rawData['Payload']['Actions'])) {
        for (const item of rawData['Payload']['Actions']) {
            if (IsJsonObject(item) && readString(item, 'Id') === actionId) {
                const actionLink = item['DeepLink'];
                if (IsOSNotificationDeepLink(actionLink)) {
                    return actionLink;
                }
            }
        }
    }
    if (IsOSNotificationDeepLink(rawData['DeepLink'])) {
        return rawData['DeepLink'];
    }
    return undefined;
}

function selectBestWindowClient(
    clients: readonly MJWindowClientLike[],
    origin: string | undefined
): MJWindowClientLike | null {
    const matching = origin
        ? clients.filter((client) => {
            try {
                return new URL(client.url).origin === origin;
            } catch {
                return false;
            }
        })
        : [...clients];
    if (matching.length === 0) {
        return null;
    }
    return matching.find((client) => client.focused) ?? matching[0];
}

function sanitizeRelativeOrHttpUrl(raw: string | undefined): string | undefined {
    if (!raw || ASCII_CONTROL_PATTERN.test(raw)) {
        return undefined;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
        return undefined;
    }
    if (trimmed.startsWith('/')) {
        return trimmed;
    }
    if (/^https?:\/\/\S/i.test(trimmed)) {
        return trimmed;
    }
    return !SCHEME_PREFIX_PATTERN.test(trimmed) ? trimmed : undefined;
}

function serializeDeepLinkToJson(link: OSNotificationDeepLink): JsonObject {
    const obj: JsonObject = {};
    if (link.ResourceTypeId) obj['ResourceTypeId'] = link.ResourceTypeId;
    if (link.ResourceRecordId) obj['ResourceRecordId'] = link.ResourceRecordId;
    if (link.EntityName) obj['EntityName'] = link.EntityName;
    if (link.Route) obj['Route'] = link.Route;
    if (link.Url) obj['Url'] = link.Url;
    if (link.Config) obj['Config'] = link.Config;
    return obj;
}

function serializePayloadToJson(payload: MJWebPushNotificationPayload): JsonObject {
    const obj: JsonObject = {
        Id: payload.Id,
        Title: payload.Title,
        Body: payload.Body,
    };
    if (payload.IconUrl) obj['IconUrl'] = payload.IconUrl;
    if (payload.Tag) obj['Tag'] = payload.Tag;
    if (payload.Silent !== undefined) obj['Silent'] = payload.Silent;
    if (payload.RequireInteraction !== undefined) obj['RequireInteraction'] = payload.RequireInteraction;
    if (payload.Data) obj['Data'] = payload.Data;
    if (payload.DeepLink) obj['DeepLink'] = serializeDeepLinkToJson(payload.DeepLink);
    if (payload.Actions && payload.Actions.length > 0) {
        obj['Actions'] = payload.Actions.map((a) => ({
            Id: a.Id,
            Title: a.Title,
            ...(a.DeepLink ? { DeepLink: serializeDeepLinkToJson(a.DeepLink) } : {}),
        }));
    }
    return obj;
}

function readString(obj: JsonObject | null, ...keys: string[]): string | undefined {
    if (!obj) {
        return undefined;
    }
    for (const key of keys) {
        const val = obj[key];
        if (typeof val === 'string') {
            const trimmed = val.trim();
            if (trimmed.length > 0) {
                return trimmed;
            }
        }
    }
    return undefined;
}

function readBoolean(obj: JsonObject | null, ...keys: string[]): boolean | undefined {
    if (!obj) {
        return undefined;
    }
    for (const key of keys) {
        const val = obj[key];
        if (typeof val === 'boolean') {
            return val;
        }
    }
    return undefined;
}
