/**
 * MemberJunction composable Service Worker entry point that layers Web Push
 * (`push` + `notificationclick`) handling on top of Angular's generated `ngsw-worker.js`.
 *
 * Consumer apps that enable Web Push can point `MJServiceWorkerModule.ForRoot({ scriptPath: 'mj-push-sw.js', enabled: true })`
 * at a copy of this script in their public output directory.
 */

/* global importScripts, self, clients, URL */
importScripts('./ngsw-worker.js');

(function registerMjWebPushHandlers(swScope) {
    const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
    const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

    function resolveSafeUrl(rawUrl) {
        if (typeof rawUrl !== 'string') {
            return '/';
        }
        const trimmed = rawUrl.trim();
        if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
            return '/';
        }
        if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
            return '/';
        }
        if (trimmed.startsWith('/')) {
            return trimmed;
        }
        if (!SCHEME_RE.test(trimmed)) {
            return '/' + trimmed;
        }
        try {
            const parsed = new URL(trimmed);
            if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin === swScope.location.origin) {
                return parsed.pathname + parsed.search + parsed.hash;
            }
        } catch {
            return '/';
        }
        return '/';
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
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
            }
        } catch {
            return { Title: 'MemberJunction', Body: trimmed };
        }
        return { Title: 'MemberJunction', Body: trimmed };
    }

    swScope.addEventListener('push', function (event) {
        const parsed = parsePayload(event);
        if (!parsed) {
            return;
        }
        const title = (parsed.Title || parsed.title || 'MemberJunction').toString();
        const body = (parsed.Body || parsed.body || parsed.message || '').toString();
        const tag = parsed.Tag || parsed.tag || parsed.Id || parsed.id || undefined;
        const icon = parsed.IconUrl || parsed.icon || undefined;
        const targetUrl = parsed.Url || parsed.url || (parsed.DeepLink && (parsed.DeepLink.Url || parsed.DeepLink.Route)) || '/';

        event.waitUntil(
            swScope.registration.showNotification(title, {
                body,
                tag,
                icon,
                silent: typeof parsed.Silent === 'boolean' ? parsed.Silent : parsed.silent,
                requireInteraction: typeof parsed.RequireInteraction === 'boolean' ? parsed.RequireInteraction : parsed.requireInteraction,
                data: {
                    NotificationId: parsed.Id || parsed.id || parsed.notificationId,
                    Url: targetUrl,
                    DeepLink: parsed.DeepLink || parsed.deepLink,
                    Payload: parsed,
                },
            })
        );
    });

    swScope.addEventListener('notificationclick', function (event) {
        event.notification.close();
        const data = event.notification && event.notification.data && typeof event.notification.data === 'object'
            ? event.notification.data
            : {};
        const rawUrl = (data.DeepLink && (data.DeepLink.Url || data.DeepLink.Route)) || data.Url || '/';
        const targetUrl = resolveSafeUrl(rawUrl);

        event.waitUntil(
            swScope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (windowClients) {
                const sameOrigin = windowClients.find(function (client) {
                    try {
                        return new URL(client.url).origin === swScope.location.origin;
                    } catch {
                        return false;
                    }
                });
                if (sameOrigin) {
                    return sameOrigin.focus().then(function () {
                        if (typeof sameOrigin.postMessage === 'function') {
                            sameOrigin.postMessage({
                                type: 'mj:os-notification-click',
                                notificationId: data.NotificationId,
                                actionId: event.action || undefined,
                                deepLink: data.DeepLink,
                                payload: data.Payload,
                            });
                        }
                        if (rawUrl && rawUrl !== '/' && typeof sameOrigin.navigate === 'function') {
                            return sameOrigin.navigate(targetUrl);
                        }
                        return undefined;
                    });
                }
                return swScope.clients.openWindow(targetUrl);
            })
        );
    });
})(self);
