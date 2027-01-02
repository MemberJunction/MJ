/**
 * MemberJunction composable Service Worker entry point that layers Web Push
 * (`push` + `notificationclick`) handling on top of Angular's generated `ngsw-worker.js`.
 *
 * Consumer apps that enable Web Push can point `MJServiceWorkerModule.ForRoot({ scriptPath: 'mj-push-sw.js', enabled: true })`
 * at a copy of this script in their public output directory.
 */

/* global importScripts, self, URL */
importScripts('./ngsw-worker.js');

(function registerMjWebPushHandlers(swScope) {
    const DEFAULT_TITLE = 'MemberJunction';
    const DEFAULT_TARGET_PATH = '/';
    const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
    const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
    const AUTHORITY_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/\S/;
    const HTTP_SCHEME_RE = /^https?:\/\/\S/i;
    const DISALLOWED_SCHEMES = {
        javascript: true,
        data: true,
        vbscript: true,
        file: true,
        blob: true,
    };

    function isPlainObject(value) {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    function readString(obj, keys) {
        if (!isPlainObject(obj)) {
            return undefined;
        }
        for (let i = 0; i < keys.length; i++) {
            const val = obj[keys[i]];
            if (typeof val === 'string') {
                const trimmed = val.trim();
                if (trimmed.length > 0) {
                    return trimmed;
                }
            }
        }
        return undefined;
    }

    function readBoolean(obj, keys) {
        if (!isPlainObject(obj)) {
            return undefined;
        }
        for (let i = 0; i < keys.length; i++) {
            const val = obj[keys[i]];
            if (typeof val === 'boolean') {
                return val;
            }
        }
        return undefined;
    }

    function hasUnsafePrefix(trimmed) {
        return trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\');
    }

    function sanitizeRelativeOrHttpUrl(raw) {
        if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
            return undefined;
        }
        const trimmed = raw.trim();
        if (!trimmed || hasUnsafePrefix(trimmed)) {
            return undefined;
        }
        if (trimmed.startsWith('/')) {
            return trimmed;
        }
        if (HTTP_SCHEME_RE.test(trimmed)) {
            return trimmed;
        }
        return !SCHEME_RE.test(trimmed) ? trimmed : undefined;
    }

    function isSafeDeepLinkRoute(value) {
        if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
            return false;
        }
        const trimmed = value.trim();
        if (!trimmed || hasUnsafePrefix(trimmed)) {
            return false;
        }
        return !SCHEME_RE.test(trimmed);
    }

    function isSafeDeepLinkUrl(value) {
        if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
            return false;
        }
        const trimmed = value.trim();
        if (!trimmed || hasUnsafePrefix(trimmed)) {
            return false;
        }
        if (trimmed.startsWith('/')) {
            return true;
        }
        const match = AUTHORITY_SCHEME_RE.exec(trimmed);
        if (!match) {
            return false;
        }
        return !DISALLOWED_SCHEMES[match[1].toLowerCase()];
    }

    function sanitizeDeepLink(value) {
        if (!isPlainObject(value)) {
            return undefined;
        }
        const stringFields = ['ResourceTypeId', 'ResourceRecordId', 'EntityName'];
        for (let i = 0; i < stringFields.length; i++) {
            const field = stringFields[i];
            if (value[field] !== undefined && (typeof value[field] !== 'string' || !value[field].trim())) {
                return undefined;
            }
        }
        if (value.Route !== undefined && !isSafeDeepLinkRoute(value.Route)) {
            return undefined;
        }
        if (value.Url !== undefined && !isSafeDeepLinkUrl(value.Url)) {
            return undefined;
        }
        if (value.Config !== undefined && !isPlainObject(value.Config)) {
            return undefined;
        }
        const result = {};
        if (value.ResourceTypeId) result.ResourceTypeId = value.ResourceTypeId;
        if (value.ResourceRecordId) result.ResourceRecordId = value.ResourceRecordId;
        if (value.EntityName) result.EntityName = value.EntityName;
        if (value.Route) result.Route = value.Route;
        if (value.Url) result.Url = value.Url;
        if (value.Config) result.Config = value.Config;
        return result;
    }

    function parseActions(raw) {
        if (!Array.isArray(raw)) {
            return [];
        }
        const result = [];
        for (let i = 0; i < raw.length; i++) {
            const item = raw[i];
            if (!isPlainObject(item)) {
                continue;
            }
            const id = readString(item, ['Id', 'id', 'action']);
            const title = readString(item, ['Title', 'title']);
            if (!id || !title) {
                continue;
            }
            const deepLink = sanitizeDeepLink(item.DeepLink !== undefined ? item.DeepLink : item.deepLink);
            const actionObj = { Id: id, Title: title };
            if (deepLink) {
                actionObj.DeepLink = deepLink;
            }
            result.push(actionObj);
        }
        return result;
    }

    function resolveSafeHttpTargetUrlOrNull(rawUrl) {
        if (typeof rawUrl !== 'string') {
            return null;
        }
        const trimmed = rawUrl.trim();
        if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
            return null;
        }
        if (hasUnsafePrefix(trimmed)) {
            return null;
        }
        if (trimmed.startsWith('/')) {
            return trimmed;
        }
        if (!SCHEME_RE.test(trimmed)) {
            return '/' + trimmed;
        }
        const origin = swScope.location && swScope.location.origin;
        if (!origin) {
            return null;
        }
        try {
            const parsed = new URL(trimmed);
            if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin === origin) {
                return parsed.pathname + parsed.search + parsed.hash;
            }
        } catch {
            return null;
        }
        return null;
    }

    function parsePayload(pushEvent) {
        if (!pushEvent.data) {
            return null;
        }
        let rawText = '';
        try {
            rawText = pushEvent.data.text();
        } catch {
            return null;
        }
        const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
        if (!trimmed) {
            return null;
        }
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            return { Id: 'webpush-' + Date.now(), Title: DEFAULT_TITLE, Body: trimmed, Actions: [] };
        }
        if (!isPlainObject(parsed)) {
            return { Id: 'webpush-' + Date.now(), Title: DEFAULT_TITLE, Body: trimmed, Actions: [] };
        }

        const nested = isPlainObject(parsed.notification) ? parsed.notification : null;
        const id = readString(parsed, ['Id', 'id', 'notificationId']) || 'webpush-' + Date.now();
        const title = readString(parsed, ['Title', 'title']) || readString(nested, ['Title', 'title']) || DEFAULT_TITLE;
        const body = readString(parsed, ['Body', 'body', 'message']) || readString(nested, ['Body', 'body']) || '';
        const iconUrl = sanitizeRelativeOrHttpUrl(readString(parsed, ['IconUrl', 'icon']) || readString(nested, ['icon']));
        const badgeUrl = sanitizeRelativeOrHttpUrl(readString(parsed, ['BadgeUrl', 'badge']) || readString(nested, ['badge']));
        const tag = readString(parsed, ['Tag', 'tag']) || readString(nested, ['tag']);
        const silent = readBoolean(parsed, ['Silent', 'silent']);
        const action = readString(parsed, ['Action', 'action']);
        const unreadCount = typeof parsed.UnreadCount === 'number' && Number.isFinite(parsed.UnreadCount) && parsed.UnreadCount >= 0
            ? Math.floor(parsed.UnreadCount)
            : (typeof parsed.unreadCount === 'number' && Number.isFinite(parsed.unreadCount) && parsed.unreadCount >= 0
                ? Math.floor(parsed.unreadCount)
                : undefined);
        const requireInteraction = readBoolean(parsed, ['RequireInteraction', 'requireInteraction']);
        const data = isPlainObject(parsed.Data) ? parsed.Data : (isPlainObject(parsed.data) ? parsed.data : undefined);
        const rawDeepLink = parsed.DeepLink !== undefined
            ? parsed.DeepLink
            : (parsed.deepLink !== undefined
                ? parsed.deepLink
                : (data ? (data.DeepLink !== undefined ? data.DeepLink : data.deepLink) : undefined));
        const deepLink = sanitizeDeepLink(rawDeepLink);
        const targetUrl = readString(parsed, ['Url', 'url'])
            || readString(data, ['Url', 'url'])
            || (deepLink && (deepLink.Url || deepLink.Route));
        const actions = parseActions(parsed.Actions !== undefined ? parsed.Actions : parsed.actions);

        return {
            Id: id,
            Title: title,
            Body: body,
            IconUrl: iconUrl,
            BadgeUrl: badgeUrl,
            Tag: tag,
            Silent: silent,
            Action: action,
            UnreadCount: unreadCount,
            RequireInteraction: requireInteraction,
            TargetUrl: targetUrl,
            DeepLink: deepLink,
            Data: data,
            Actions: actions,
        };
    }

    function extractClickDeepLink(rawData, actionId) {
        if (!isPlainObject(rawData)) {
            return undefined;
        }
        if (actionId && isPlainObject(rawData.Payload) && Array.isArray(rawData.Payload.Actions)) {
            for (let i = 0; i < rawData.Payload.Actions.length; i++) {
                const item = rawData.Payload.Actions[i];
                if (isPlainObject(item) && readString(item, ['Id']) === actionId) {
                    const actionLink = sanitizeDeepLink(item.DeepLink);
                    if (actionLink) {
                        return actionLink;
                    }
                }
            }
        }
        return sanitizeDeepLink(rawData.DeepLink);
    }

    function selectBestWindowClient(windowClients) {
        const origin = swScope.location && swScope.location.origin;
        const matching = origin
            ? windowClients.filter(function (client) {
                try {
                    return new URL(client.url).origin === origin;
                } catch {
                    return false;
                }
            })
            : windowClients.slice();
        if (matching.length === 0) {
            return null;
        }
        for (let i = 0; i < matching.length; i++) {
            if (matching[i].focused) {
                return matching[i];
            }
        }
        return matching[0];
    }

    function syncAppBadge(unreadCount) {
        if (typeof unreadCount !== 'number' || !swScope.navigator) {
            return Promise.resolve();
        }
        try {
            if (unreadCount <= 0 && typeof swScope.navigator.clearAppBadge === 'function') {
                return Promise.resolve(swScope.navigator.clearAppBadge()).catch(function () { return undefined; });
            }
            if (typeof swScope.navigator.setAppBadge === 'function') {
                return Promise.resolve(swScope.navigator.setAppBadge(unreadCount)).catch(function () { return undefined; });
            }
        } catch {
            return Promise.resolve();
        }
        return Promise.resolve();
    }

    swScope.addEventListener('push', function (event) {
        const payload = parsePayload(event);
        if (!payload) {
            return;
        }

        // Silent cross-device dismissal (read/completed elsewhere): close matching OS notifications and sync badge.
        if (payload.Silent === true && payload.Action === 'clear') {
            const clearTag = payload.Tag || payload.Id;
            event.waitUntil(
                Promise.all([
                    typeof swScope.registration.getNotifications === 'function'
                        ? swScope.registration.getNotifications(clearTag ? { tag: clearTag } : undefined).then(function (list) {
                            for (let i = 0; i < list.length; i++) {
                                list[i].close();
                            }
                        })
                        : Promise.resolve(),
                    syncAppBadge(payload.UnreadCount),
                ])
            );
            return;
        }

        const serializedPayload = {
            Id: payload.Id,
            Title: payload.Title,
            Body: payload.Body,
        };
        if (payload.IconUrl) serializedPayload.IconUrl = payload.IconUrl;
        if (payload.Tag) serializedPayload.Tag = payload.Tag;
        if (payload.Silent !== undefined) serializedPayload.Silent = payload.Silent;
        if (payload.RequireInteraction !== undefined) serializedPayload.RequireInteraction = payload.RequireInteraction;
        if (payload.Data) serializedPayload.Data = payload.Data;
        if (payload.DeepLink) serializedPayload.DeepLink = payload.DeepLink;
        if (payload.Actions.length > 0) serializedPayload.Actions = payload.Actions;

        const notificationData = {
            NotificationId: payload.Id,
            Payload: serializedPayload,
        };
        if (payload.TargetUrl) notificationData.Url = payload.TargetUrl;
        if (payload.DeepLink) notificationData.DeepLink = payload.DeepLink;
        if (payload.Data) notificationData.Data = payload.Data;

        const options = {
            body: payload.Body,
            tag: payload.Tag || payload.Id,
            data: notificationData,
        };
        if (payload.IconUrl) options.icon = payload.IconUrl;
        if (payload.BadgeUrl) options.badge = payload.BadgeUrl;
        if (payload.Silent !== undefined) options.silent = payload.Silent;
        if (payload.RequireInteraction !== undefined) options.requireInteraction = payload.RequireInteraction;
        if (payload.Actions.length > 0) {
            options.actions = payload.Actions.map(function (a) {
                return { action: a.Id, title: a.Title };
            });
        }

        // Check active same-origin window clients: if any tab is focused, suppress duplicate OS
        // banner (live WebSocket toast handles foreground display) and notify the tab instead.
        event.waitUntil(
            swScope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (windowClients) {
                const sameOrigin = selectBestWindowClient(windowClients);
                if (sameOrigin && sameOrigin.focused) {
                    if (typeof sameOrigin.postMessage === 'function') {
                        sameOrigin.postMessage({
                            type: 'mj:webpush-received-while-focused',
                            notificationId: payload.Id,
                        });
                    }
                    return syncAppBadge(payload.UnreadCount);
                }
                return Promise.all([
                    swScope.registration.showNotification(payload.Title, options),
                    syncAppBadge(payload.UnreadCount),
                ]);
            })
        );
    });

    swScope.addEventListener('notificationclick', function (event) {
        event.notification.close();
        const rawData = event.notification && isPlainObject(event.notification.data)
            ? event.notification.data
            : null;
        const actionId = typeof event.action === 'string' && event.action.trim().length > 0
            ? event.action.trim()
            : undefined;
        const resolvedDeepLink = extractClickDeepLink(rawData, actionId);
        const rawTargetUrl = (resolvedDeepLink && (resolvedDeepLink.Url || resolvedDeepLink.Route))
            || readString(rawData, ['Url', 'url']);
        const safeNavTarget = resolveSafeHttpTargetUrlOrNull(rawTargetUrl);
        const targetUrl = safeNavTarget || DEFAULT_TARGET_PATH;
        const origin = swScope.location && swScope.location.origin;

        event.waitUntil(
            swScope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (windowClients) {
                const sameOrigin = selectBestWindowClient(windowClients);
                if (sameOrigin) {
                    return sameOrigin.focus().then(function () {
                        if (typeof sameOrigin.postMessage === 'function') {
                            const notificationId = readString(rawData, ['NotificationId']);
                            const clickMessage = { type: 'mj:os-notification-click' };
                            if (notificationId) clickMessage.notificationId = notificationId;
                            if (actionId) clickMessage.actionId = actionId;
                            if (resolvedDeepLink) clickMessage.deepLink = resolvedDeepLink;
                            if (rawData && isPlainObject(rawData.Payload)) clickMessage.payload = rawData.Payload;
                            sameOrigin.postMessage(clickMessage);
                            return undefined;
                        }
                        if (safeNavTarget && typeof sameOrigin.navigate === 'function') {
                            const fullTarget = origin ? origin + safeNavTarget : safeNavTarget;
                            if (sameOrigin.url !== fullTarget) {
                                return sameOrigin.navigate(safeNavTarget);
                            }
                        }
                        return undefined;
                    });
                }
                return swScope.clients.openWindow(targetUrl);
            })
        );
    });
})(self);
