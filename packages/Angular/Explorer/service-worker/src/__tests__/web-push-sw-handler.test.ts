import { describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '@memberjunction/interactive-component-types';
import {
    HandleServiceWorkerNotificationClickEvent,
    HandleServiceWorkerPushEvent,
    MJNotificationClickEventLike,
    MJPushEventLike,
    MJServiceWorkerScopeLike,
    MJWindowClientLike,
    ParseWebPushPayload,
    RegisterWebPushServiceWorkerListeners,
    ResolveSafeServiceWorkerTargetUrl,
} from '../lib/web-push-sw-handler';

function createMockScope(clientsList: MJWindowClientLike[] = []): {
    scope: MJServiceWorkerScopeLike;
    showNotification: ReturnType<typeof vi.fn>;
    openWindow: ReturnType<typeof vi.fn>;
    pushListeners: Set<(event: MJPushEventLike) => void>;
    clickListeners: Set<(event: MJNotificationClickEventLike) => void>;
} {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn().mockResolvedValue(null);
    const pushListeners = new Set<(event: MJPushEventLike) => void>();
    const clickListeners = new Set<(event: MJNotificationClickEventLike) => void>();

    function addEventListener(type: 'push', listener: (event: MJPushEventLike) => void): void;
    function addEventListener(type: 'notificationclick', listener: (event: MJNotificationClickEventLike) => void): void;
    function addEventListener(
        type: 'push' | 'notificationclick',
        listener: ((event: MJPushEventLike) => void) | ((event: MJNotificationClickEventLike) => void)
    ): void {
        if (type === 'push') {
            pushListeners.add(listener as (e: MJPushEventLike) => void);
        } else {
            clickListeners.add(listener as (e: MJNotificationClickEventLike) => void);
        }
    }

    function removeEventListener(type: 'push', listener: (event: MJPushEventLike) => void): void;
    function removeEventListener(type: 'notificationclick', listener: (event: MJNotificationClickEventLike) => void): void;
    function removeEventListener(
        type: 'push' | 'notificationclick',
        listener: ((event: MJPushEventLike) => void) | ((event: MJNotificationClickEventLike) => void)
    ): void {
        if (type === 'push') {
            pushListeners.delete(listener as (e: MJPushEventLike) => void);
        } else {
            clickListeners.delete(listener as (e: MJNotificationClickEventLike) => void);
        }
    }

    const scope: MJServiceWorkerScopeLike = {
        location: { origin: 'https://portal.northstar-demo.example' },
        registration: { showNotification },
        clients: {
            matchAll: vi.fn().mockResolvedValue(clientsList),
            openWindow,
        },
        addEventListener,
        removeEventListener,
    };

    return { scope, showNotification, openWindow, pushListeners, clickListeners };
}

describe('Web Push Service Worker Handlers', () => {
    describe('ParseWebPushPayload', () => {
        it('parses structured JSON payloads and sanitizes unsafe icon URLs', () => {
            const parsed = ParseWebPushPayload(
                JSON.stringify({
                    id: 'wp-1',
                    title: 'New Approval Request',
                    body: 'Alex Rivera requested approval on Deal #42',
                    icon: 'javascript:alert(1)',
                    tag: 'approval-42',
                    deepLink: {
                        Route: '/app/approvals/42',
                    },
                    actions: [{ id: 'approve', title: 'Approve' }],
                })
            );

            expect(parsed).toMatchObject({
                Id: 'wp-1',
                Title: 'New Approval Request',
                Body: 'Alex Rivera requested approval on Deal #42',
                Tag: 'approval-42',
                DeepLink: { Route: '/app/approvals/42' },
                Actions: [{ Id: 'approve', Title: 'Approve' }],
            });
            expect(parsed?.IconUrl).toBeUndefined();
        });

        it('falls back to plain text body and returns null on empty input', () => {
            expect(ParseWebPushPayload('')).toBeNull();
            expect(ParseWebPushPayload(null)).toBeNull();

            const plain = ParseWebPushPayload('System update completed');
            expect(plain?.Title).toBe('MemberJunction');
            expect(plain?.Body).toBe('System update completed');
        });
    });

    describe('ResolveSafeServiceWorkerTargetUrl', () => {
        const origin = 'https://portal.northstar-demo.example';

        it('allows same-origin relative paths and matching origin URLs', () => {
            expect(ResolveSafeServiceWorkerTargetUrl('/app/chat/123?tab=1', origin)).toBe('/app/chat/123?tab=1');
            expect(ResolveSafeServiceWorkerTargetUrl('app/dashboards/7', origin)).toBe('/app/dashboards/7');
            expect(ResolveSafeServiceWorkerTargetUrl(`${origin}/resource/records/9`, origin)).toBe('/resource/records/9');
        });

        it('rejects cross-origin redirects, protocol-relative URLs, and unsafe schemes fail-closed', () => {
            expect(ResolveSafeServiceWorkerTargetUrl('javascript:alert(1)', origin)).toBe('/');
            expect(ResolveSafeServiceWorkerTargetUrl('data:text/html,hi', origin)).toBe('/');
            expect(ResolveSafeServiceWorkerTargetUrl('//evil.example/phish', origin)).toBe('/');
            expect(ResolveSafeServiceWorkerTargetUrl('https://evil.example/phish', origin)).toBe('/');
        });
    });

    describe('HandleServiceWorkerPushEvent', () => {
        it('displays notification via registration.showNotification with structured data and actions', async () => {
            const { scope, showNotification } = createMockScope();
            const pushEvent: MJPushEventLike = {
                data: {
                    text: () =>
                        JSON.stringify({
                            Id: 'push-101',
                            Title: 'Briefing Complete',
                            Body: 'Weekly operations brief is ready.',
                            Tag: 'brief-101',
                            DeepLink: { Route: '/app/chat/conv-101' },
                            Actions: [{ Id: 'open', Title: 'Open' }],
                        }),
                },
                waitUntil: vi.fn(),
            };

            const handled = await HandleServiceWorkerPushEvent(scope, pushEvent);
            expect(handled).toBe(true);
            expect(showNotification).toHaveBeenCalledWith(
                'Briefing Complete',
                expect.objectContaining({
                    body: 'Weekly operations brief is ready.',
                    tag: 'brief-101',
                    actions: [{ action: 'open', title: 'Open' }],
                })
            );
        });
    });

    describe('HandleServiceWorkerNotificationClickEvent', () => {
        it('closes notification, focuses existing same-origin SPA client, and posts click message without hard-navigating', async () => {
            const focus = vi.fn().mockResolvedValue(undefined);
            const navigate = vi.fn().mockResolvedValue(undefined);
            const postMessage = vi.fn();
            const existingClient: MJWindowClientLike = {
                url: 'https://portal.northstar-demo.example/home',
                focused: false,
                focus,
                navigate,
                postMessage,
            };
            const { scope, openWindow } = createMockScope([existingClient]);
            const close = vi.fn();

            const clickEvent: MJNotificationClickEventLike = {
                action: 'open-item',
                notification: {
                    close,
                    data: {
                        NotificationId: 'n-55',
                        Url: '/app/chat/conv-55',
                        DeepLink: { Route: '/app/chat/conv-55' },
                        Payload: {
                            Id: 'n-55',
                            Title: 'Mention',
                            Body: 'Check this thread',
                            Actions: [
                                {
                                    Id: 'open-item',
                                    Title: 'Open Thread',
                                    DeepLink: { Route: '/app/chat/conv-55?msg=9' },
                                },
                            ],
                        },
                    } as JsonObject,
                },
                waitUntil: vi.fn(),
            };

            await HandleServiceWorkerNotificationClickEvent(scope, clickEvent);

            expect(close).toHaveBeenCalledTimes(1);
            expect(focus).toHaveBeenCalledTimes(1);
            expect(postMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: 'mj:os-notification-click',
                    notificationId: 'n-55',
                    actionId: 'open-item',
                    deepLink: { Route: '/app/chat/conv-55?msg=9' },
                })
            );
            expect(navigate).not.toHaveBeenCalled();
            expect(openWindow).not.toHaveBeenCalled();
        });

        it('does not hard-navigate an open SPA client to "/" when clicking an mj:// deep-link notification', async () => {
            const navigate = vi.fn().mockResolvedValue(undefined);
            const postMessage = vi.fn();
            const existingClient: MJWindowClientLike = {
                url: 'https://portal.northstar-demo.example/app/home',
                focused: false,
                focus: vi.fn().mockResolvedValue(undefined),
                navigate,
                postMessage,
            };
            const { scope } = createMockScope([existingClient]);
            await HandleServiceWorkerNotificationClickEvent(scope, {
                notification: {
                    close: vi.fn(),
                    data: { NotificationId: 'n-88', DeepLink: { Url: 'mj://chat/conv-88' } },
                },
                waitUntil: vi.fn(),
            });
            expect(postMessage).toHaveBeenCalledTimes(1);
            expect(navigate).not.toHaveBeenCalled();
        });

        it('uses navigate() fallback only when client lacks postMessage and URL resolves to a safe same-origin path', async () => {
            const navigate = vi.fn().mockResolvedValue(undefined);
            const legacyClient: MJWindowClientLike = {
                url: 'https://portal.northstar-demo.example/app/home',
                focused: true,
                focus: vi.fn().mockResolvedValue(undefined),
                navigate,
            };
            const { scope } = createMockScope([legacyClient]);

            // Rejected non-HTTP scheme (mj://) must NOT navigate legacy client to "/"
            await HandleServiceWorkerNotificationClickEvent(scope, {
                notification: {
                    close: vi.fn(),
                    data: { NotificationId: 'n-mj', DeepLink: { Url: 'mj://chat/conv-88' } },
                },
                waitUntil: vi.fn(),
            });
            expect(navigate).not.toHaveBeenCalled();

            // Safe relative path navigates when postMessage is unavailable
            await HandleServiceWorkerNotificationClickEvent(scope, {
                notification: {
                    close: vi.fn(),
                    data: { NotificationId: 'n-rel', DeepLink: { Route: '/app/chat/conv-55' } },
                },
                waitUntil: vi.fn(),
            });
            expect(navigate).toHaveBeenCalledWith('/app/chat/conv-55');
        });

        it('opens a new window at validated target URL when no same-origin client window is open', async () => {
            const foreignClient: MJWindowClientLike = {
                url: 'https://other.example/tab',
                focus: vi.fn().mockResolvedValue(undefined),
            };
            const { scope, openWindow } = createMockScope([foreignClient]);
            const close = vi.fn();

            await HandleServiceWorkerNotificationClickEvent(scope, {
                notification: {
                    close,
                    data: { Url: '/app/dashboards/exec-1' },
                },
                waitUntil: vi.fn(),
            });

            expect(close).toHaveBeenCalledTimes(1);
            expect(openWindow).toHaveBeenCalledWith('/app/dashboards/exec-1');
        });
    });

    describe('RegisterWebPushServiceWorkerListeners', () => {
        it('wires push and notificationclick via waitUntil and unsubscribes idempotently', async () => {
            const { scope, showNotification, openWindow, pushListeners, clickListeners } = createMockScope();
            const unsub = RegisterWebPushServiceWorkerListeners(scope);

            expect(pushListeners.size).toBe(1);
            expect(clickListeners.size).toBe(1);

            const waitPromises: Promise<void>[] = [];
            const pushHandler = [...pushListeners][0];
            pushHandler({
                data: { text: () => JSON.stringify({ Title: 'Ping', Body: 'Pong' }) },
                waitUntil: (p) => waitPromises.push(p),
            });

            const clickHandler = [...clickListeners][0];
            clickHandler({
                notification: { close: vi.fn(), data: { Url: '/app/home' } },
                waitUntil: (p) => waitPromises.push(p),
            });

            await Promise.all(waitPromises);
            expect(showNotification).toHaveBeenCalledTimes(1);
            expect(openWindow).toHaveBeenCalledWith('/app/home');

            unsub();
            unsub();
            expect(pushListeners.size).toBe(0);
            expect(clickListeners.size).toBe(0);
        });
    });
});
