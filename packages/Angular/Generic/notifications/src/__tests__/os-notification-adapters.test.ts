// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import type {
    JsonObject,
    JsonValue,
    OSNotificationClickEvent,
    OSNotificationPayload,
} from '@memberjunction/interactive-component-types';
import {
    BrowserOSNotificationAdapter,
    CreateOSNotificationHostAdapter,
    DesktopPreloadNotificationsApi,
    DetectDesktopNotificationsBridge,
    ElectronOSNotificationAdapter,
    FormatConversationNotificationTag,
    UnsupportedOSNotificationAdapter,
} from '../lib/os-notification-adapters';

function createMockDocument(viewOverrides: Record<string, unknown> = {}): Document {
    const doc = document.implementation.createHTMLDocument('os-notif-test');
    Object.defineProperty(doc, 'defaultView', {
        value: {
            focus: vi.fn(),
            ...viewOverrides,
        },
        configurable: true,
    });
    return doc;
}

describe('OS Notification Host Adapters', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('CreateOSNotificationHostAdapter auto-selection', () => {
        it('selects ElectronOSNotificationAdapter when window.mjDesktopBridge.Notifications is present', () => {
            const bridge: DesktopPreloadNotificationsApi = {
                Show: vi.fn().mockResolvedValue(undefined),
                SetBadgeCount: vi.fn().mockResolvedValue(undefined),
                OnActionClicked: vi.fn(() => () => undefined),
            };
            const doc = createMockDocument({
                mjDesktopBridge: { Notifications: bridge },
                Notification: class {},
            });

            expect(DetectDesktopNotificationsBridge(doc)).toBe(bridge);
            const adapter = CreateOSNotificationHostAdapter(doc);
            expect(adapter).toBeInstanceOf(ElectronOSNotificationAdapter);
            expect(adapter.HostKind).toBe('electron');
        });

        it('selects BrowserOSNotificationAdapter when Browser Notification API is available without desktop bridge', () => {
            class FakeNotification {
                public static permission = 'default';
            }
            const doc = createMockDocument({ Notification: FakeNotification });

            expect(DetectDesktopNotificationsBridge(doc)).toBeNull();
            const adapter = CreateOSNotificationHostAdapter(doc);
            expect(adapter).toBeInstanceOf(BrowserOSNotificationAdapter);
            expect(adapter.HostKind).toBe('browser');
        });

        it('selects UnsupportedOSNotificationAdapter when Notification is unavailable or Document is null (SSR)', async () => {
            const ssrAdapter = CreateOSNotificationHostAdapter(null);
            expect(ssrAdapter).toBeInstanceOf(UnsupportedOSNotificationAdapter);
            expect(await ssrAdapter.GetPermissionState()).toBe('unsupported');
            expect(await ssrAdapter.RequestPermission()).toBe('unsupported');
            expect(await ssrAdapter.Show({ Id: '1', Title: 'Hi', Body: 'Test' })).toEqual({
                Delivered: false,
                SuppressedReason: 'unsupported',
            });

            const noNotifDoc = createMockDocument({});
            const browserUnsupported = CreateOSNotificationHostAdapter(noNotifDoc);
            expect(browserUnsupported).toBeInstanceOf(UnsupportedOSNotificationAdapter);
        });
    });

    describe('ElectronOSNotificationAdapter', () => {
        it('serializes OSNotificationPayload to desktop IPC, updates normalized badge count, and correlates click events', async () => {
            let capturedHandler: ((payload: JsonValue | undefined) => void) | null = null;
            const bridgeUnsub = vi.fn();
            const showSpy = vi.fn().mockResolvedValue(undefined);
            const badgeSpy = vi.fn().mockResolvedValue(undefined);
            const bridge: DesktopPreloadNotificationsApi = {
                Show: showSpy,
                SetBadgeCount: badgeSpy,
                OnActionClicked: vi.fn((listener) => {
                    capturedHandler = listener;
                    return bridgeUnsub;
                }),
            };
            const focusSpy = vi.fn();
            const doc = createMockDocument({ focus: focusSpy });
            const adapter = new ElectronOSNotificationAdapter(bridge, doc);

            expect(await adapter.GetPermissionState()).toBe('granted');
            expect(await adapter.RequestPermission()).toBe('granted');

            const payload: OSNotificationPayload = {
                Id: 'notif-1',
                Title: 'Agent Completed',
                Body: 'Quarterly summary is ready.',
                Tag: 'conv-42',
                Urgent: true,
                DeepLink: {
                    EntityName: 'MJ: Conversations',
                    ResourceRecordId: 'conv-42',
                    Url: 'mj://chat/conv-42',
                },
                Actions: [
                    {
                        Id: 'open-chat',
                        Title: 'Open Chat',
                        DeepLink: { Url: 'mj://chat/conv-42' },
                    },
                ],
            };

            const res = await adapter.Show(payload);
            expect(res).toEqual({ Delivered: true, NotificationId: 'notif-1' });
            expect(showSpy).toHaveBeenCalledWith({
                Title: 'Agent Completed',
                Body: 'Quarterly summary is ready.',
                Tag: 'conv-42',
                Urgent: true,
                ClickDeepLinkUrl: 'mj://chat/conv-42',
                Actions: [{ Label: 'Open Chat', ActionId: 'open-chat', DeepLinkUrl: 'mj://chat/conv-42' }],
            });

            // Badge count normalization (negative and fractional values)
            await adapter.SetBadgeCount(-5);
            expect(badgeSpy).toHaveBeenLastCalledWith(0);
            await adapter.SetBadgeCount(7.9);
            expect(badgeSpy).toHaveBeenLastCalledWith(7);

            // Click correlation focuses window and delivers original payload + action deep link
            const clicks: OSNotificationClickEvent[] = [];
            const unsub = adapter.OnClick((event) => clicks.push(event));
            expect(capturedHandler).not.toBeNull();

            const desktopEvent: JsonObject = {
                Tag: 'conv-42',
                ActionItem: { Label: 'Open Chat', ActionId: 'open-chat', DeepLinkUrl: 'mj://chat/conv-42' },
                DeepLinkUrl: 'mj://chat/conv-42',
            };
            capturedHandler!(desktopEvent);

            expect(focusSpy).toHaveBeenCalledTimes(1);
            expect(clicks).toHaveLength(1);
            expect(clicks[0].Payload).toEqual(payload);
            expect(clicks[0].ActionId).toBe('open-chat');
            expect(clicks[0].DeepLink).toEqual({
                Url: 'mj://chat/conv-42',
            });

            // Idempotent unsubscribe detaches IPC subscription when last listener leaves
            unsub();
            unsub();
            expect(bridgeUnsub).toHaveBeenCalledTimes(1);
        });

        it('rejects invalid payloads fail-closed and reports bridge errors cleanly', async () => {
            const bridge: DesktopPreloadNotificationsApi = {
                Show: vi.fn().mockRejectedValue(new Error('IPC unavailable')),
                SetBadgeCount: vi.fn().mockResolvedValue(undefined),
                OnActionClicked: vi.fn(() => () => undefined),
            };
            const adapter = new ElectronOSNotificationAdapter(bridge);

            const invalidRes = await adapter.Show({
                Id: '',
                Title: 'Bad',
                Body: 'Missing Id',
            });
            expect(invalidRes.Delivered).toBe(false);
            expect(invalidRes.SuppressedReason).toBe('error');

            const errorRes = await adapter.Show({
                Id: 'n-2',
                Title: 'Valid',
                Body: 'Body',
            });
            expect(errorRes).toEqual({
                Delivered: false,
                SuppressedReason: 'error',
                ErrorMessage: 'IPC unavailable',
            });
        });

        it('delivers payloads with Route or relative Url on Electron without tripping DesktopIpcRouter mj:// validation', async () => {
            let capturedHandler: ((payload: JsonValue | undefined) => void) | null = null;
            const strictBridge: DesktopPreloadNotificationsApi = {
                Show: vi.fn(async (ipcPayload: JsonObject) => {
                    const clickUrl = ipcPayload['ClickDeepLinkUrl'];
                    if (clickUrl !== undefined && (typeof clickUrl !== 'string' || !clickUrl.startsWith('mj://'))) {
                        throw new Error('Invalid IPC payload: "ClickDeepLinkUrl" must be a valid mj:// deep link.');
                    }
                    const actions = ipcPayload['Actions'];
                    if (Array.isArray(actions)) {
                        for (const item of actions) {
                            if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
                                const actionUrl = (item as JsonObject)['DeepLinkUrl'];
                                if (actionUrl !== undefined && (typeof actionUrl !== 'string' || !actionUrl.startsWith('mj://'))) {
                                    throw new Error('Invalid IPC payload: "Actions[i].DeepLinkUrl" must be a valid mj:// link.');
                                }
                            }
                        }
                    }
                }),
                SetBadgeCount: vi.fn().mockResolvedValue(undefined),
                OnActionClicked: vi.fn((listener) => {
                    capturedHandler = listener;
                    return () => undefined;
                }),
            };
            const adapter = new ElectronOSNotificationAdapter(strictBridge);
            const clicks: OSNotificationClickEvent[] = [];
            const unsub = adapter.OnClick((event) => clicks.push(event));

            const routeRes = await adapter.Show({
                Id: 'n-route',
                Title: 'Briefing Ready',
                Body: 'Morning summary completed.',
                Tag: 'brief-1',
                DeepLink: { Route: '/app/chat/conv-9' },
                Actions: [{ Id: 'open', Title: 'Open', DeepLink: { Route: '/app/routines/r-1' } }],
            });
            expect(routeRes).toEqual({ Delivered: true, NotificationId: 'n-route' });

            const relUrlRes = await adapter.Show({
                Id: 'n-rel',
                Title: 'Routine Ready',
                Body: 'Run completed.',
                Tag: 'routine-1',
                DeepLink: { Url: '/app/routines/r-1' },
            });
            expect(relUrlRes).toEqual({ Delivered: true, NotificationId: 'n-rel' });

            // Inbox notification URLs translate to mj://open/app/inbox?notification=<id> for Desktop deep-link routing
            const inboxRes = await adapter.Show({
                Id: 'notif-inbox-1',
                Title: 'Approval Needed',
                Body: 'Please review Q4 budget',
                Tag: 'mj-notif:notif-inbox-1',
                DeepLink: { Url: '/app/inbox?notification=notif-inbox-1' },
            });
            expect(inboxRes).toEqual({ Delivered: true, NotificationId: 'notif-inbox-1' });
            expect(strictBridge.Show).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    ClickDeepLinkUrl: 'mj://open/app/inbox?notification=notif-inbox-1',
                })
            );

            // Click correlation still restores cached Route deep link when IPC omits ClickDeepLinkUrl
            capturedHandler!({ Tag: 'brief-1' });
            expect(clicks).toHaveLength(1);
            expect(clicks[0].DeepLink).toEqual({ Route: '/app/chat/conv-9' });

            // Dismiss cleans up cached payload by Id even when Tag differs
            await adapter.Dismiss('n-rel');
            capturedHandler!({ Tag: 'routine-1' });
            expect(clicks).toHaveLength(2);
            expect(clicks[1].Payload.Title).toBe('Notification');

            unsub();
        });
    });

    describe('BrowserOSNotificationAdapter', () => {
        it('handles permission transitions, direct Notification display, click focus/deep-link, dismiss, and badge API', async () => {
            const createdInstances: Array<{
                title: string;
                options?: NotificationOptions;
                onclick: (() => void) | null;
                onclose: (() => void) | null;
                close: ReturnType<typeof vi.fn>;
            }> = [];

            class FakeNotification {
                public static permission: NotificationPermission = 'default';
                public static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
                    FakeNotification.permission = 'granted';
                    return 'granted';
                });
                public onclick: (() => void) | null = null;
                public onclose: (() => void) | null = null;
                public close = vi.fn(() => {
                    this.onclose?.();
                });
                constructor(public readonly title: string, public readonly options?: NotificationOptions) {
                    createdInstances.push(this);
                }
            }

            const focusSpy = vi.fn();
            const setAppBadge = vi.fn().mockResolvedValue(undefined);
            const clearAppBadge = vi.fn().mockResolvedValue(undefined);
            const doc = createMockDocument({
                Notification: FakeNotification,
                focus: focusSpy,
                navigator: { setAppBadge, clearAppBadge },
            });

            const adapter = new BrowserOSNotificationAdapter(doc);
            expect(await adapter.GetPermissionState()).toBe('default');

            // Suppressed while permission is default
            const beforeGrant = await adapter.Show({ Id: 'n-0', Title: 'Blocked', Body: 'Not yet granted' });
            expect(beforeGrant).toEqual({ Delivered: false, SuppressedReason: 'permission-default' });

            // Explicit permission request transitions to granted
            expect(await adapter.RequestPermission()).toBe('granted');

            const clicks: OSNotificationClickEvent[] = [];
            const unsub = adapter.OnClick((event) => clicks.push(event));

            const payload: OSNotificationPayload = {
                Id: 'n-1',
                Title: 'Briefing Ready',
                Body: 'Morning summary completed.',
                Tag: 'brief-1',
                DeepLink: { Route: '/app/chat/conv-9' },
            };
            const shown = await adapter.Show(payload);
            expect(shown).toEqual({ Delivered: true, NotificationId: 'n-1' });
            expect(createdInstances).toHaveLength(1);
            expect(createdInstances[0].title).toBe('Briefing Ready');
            expect(createdInstances[0].options?.body).toBe('Morning summary completed.');
            expect(createdInstances[0].options?.tag).toBe('brief-1');

            // Clicking focuses tab, closes notification, and emits click event
            createdInstances[0].onclick?.();
            expect(focusSpy).toHaveBeenCalledTimes(1);
            expect(createdInstances[0].close).toHaveBeenCalledTimes(1);
            expect(clicks).toHaveLength(1);
            expect(clicks[0].DeepLink).toEqual({ Route: '/app/chat/conv-9' });

            // Dismiss closes active tracked notifications
            await adapter.Show({ Id: 'n-2', Title: 'Second', Body: 'Body', Tag: 'tag-2' });
            await adapter.Dismiss('tag-2');
            expect(createdInstances[1].close).toHaveBeenCalledTimes(1);

            // Badge updates
            await adapter.SetBadgeCount(4);
            expect(setAppBadge).toHaveBeenCalledWith(4);
            await adapter.SetBadgeCount(0);
            expect(clearAppBadge).toHaveBeenCalledTimes(1);

            unsub();
        });

        it('uses active Service Worker registration.showNotification when available and bridges SW click messages', async () => {
            class FakeNotification {
                public static permission: NotificationPermission = 'granted';
            }
            const showNotification = vi.fn().mockResolvedValue(undefined);
            const swListeners = new Set<(event: MessageEvent) => void>();
            const focusSpy = vi.fn();

            const doc = createMockDocument({
                Notification: FakeNotification,
                focus: focusSpy,
                navigator: {
                    serviceWorker: {
                        getRegistration: vi.fn().mockResolvedValue({
                            active: {},
                            showNotification,
                            getNotifications: vi.fn().mockResolvedValue([]),
                        }),
                        addEventListener: (_type: string, fn: (event: MessageEvent) => void) => swListeners.add(fn),
                        removeEventListener: (_type: string, fn: (event: MessageEvent) => void) => swListeners.delete(fn),
                    },
                },
            });

            const adapter = new BrowserOSNotificationAdapter(doc);
            const payload: OSNotificationPayload = {
                Id: 'sw-1',
                Title: 'Routine Complete',
                Body: '3 highlights available.',
                DeepLink: { Url: '/app/routines/r-1' },
                Actions: [{ Id: 'view', Title: 'View' }],
            };

            const res = await adapter.Show(payload);
            expect(res).toEqual({ Delivered: true, NotificationId: 'sw-1' });
            expect(showNotification).toHaveBeenCalledWith(
                'Routine Complete',
                expect.objectContaining({
                    body: '3 highlights available.',
                    actions: [{ action: 'view', title: 'View' }],
                })
            );

            const clicks: OSNotificationClickEvent[] = [];
            const unsub = adapter.OnClick((event) => clicks.push(event));
            for (const listener of swListeners) {
                listener(
                    new MessageEvent('message', {
                        data: {
                            type: 'mj:os-notification-click',
                            notificationId: 'sw-1',
                            actionId: 'view',
                            deepLink: { Url: '/app/routines/r-1' },
                            payload,
                        },
                    })
                );
            }

            expect(focusSpy).toHaveBeenCalledTimes(1);
            expect(clicks).toHaveLength(1);
            expect(clicks[0].ActionId).toBe('view');
            expect(clicks[0].DeepLink).toEqual({ Url: '/app/routines/r-1' });

            unsub();
            expect(swListeners.size).toBe(0);
        });

        it('returns permission-denied without throwing when browser permission is denied', async () => {
            class DeniedNotification {
                public static permission: NotificationPermission = 'denied';
            }
            const doc = createMockDocument({ Notification: DeniedNotification });
            const adapter = new BrowserOSNotificationAdapter(doc);

            const res = await adapter.Show({ Id: 'n-denied', Title: 'Denied', Body: 'Blocked' });
            expect(res).toEqual({ Delivered: false, SuppressedReason: 'permission-denied' });
        });

        it('dismisses an active notification by payload.Id even when payload.Tag differs', async () => {
            const closeSpy = vi.fn();
            class FakeNotification {
                public static permission: NotificationPermission = 'granted';
                public onclick: (() => void) | null = null;
                public onclose: (() => void) | null = null;
                public close = closeSpy;
                constructor(public title: string, public options?: NotificationOptions) {}
            }
            const doc = createMockDocument({ Notification: FakeNotification });
            const adapter = new BrowserOSNotificationAdapter(doc);

            await adapter.Show({ Id: 'notif-123', Title: 'Alert', Body: 'Body', Tag: 'notification:notif-123' });
            await adapter.Dismiss('notif-123');
            expect(closeSpy).toHaveBeenCalledTimes(1);
        });

        it('dismisses browser and Service Worker notifications by normalized conversation tag regardless of UUID case', async () => {
            const closeDirect = vi.fn();
            const closeSw = vi.fn();
            class FakeNotification {
                public static permission: NotificationPermission = 'granted';
                public onclick: (() => void) | null = null;
                public onclose: (() => void) | null = null;
                public close = closeDirect;
                constructor(public title: string, public options?: NotificationOptions) {}
            }

            const swNotification = {
                tag: 'notification:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                data: {
                    NotificationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    Data: { conversationId: '33333333-3333-4333-8333-333333333333' },
                },
                close: closeSw,
            };

            const doc = createMockDocument({
                Notification: FakeNotification,
                navigator: {
                    serviceWorker: {
                        getRegistration: vi.fn().mockResolvedValue({
                            active: {},
                            showNotification: vi.fn().mockResolvedValue(undefined),
                            getNotifications: vi.fn().mockResolvedValue([swNotification]),
                        }),
                    },
                },
            });

            const directDoc = createMockDocument({ Notification: FakeNotification });
            const directAdapter = new BrowserOSNotificationAdapter(directDoc);
            await directAdapter.Show({
                Id: 'notif-conv-1',
                Title: 'Reply',
                Body: 'New message',
                Tag: FormatConversationNotificationTag('33333333-3333-4333-8333-333333333333'),
                Data: { conversationId: '33333333-3333-4333-8333-333333333333' },
            });
            // Dismiss with uppercase SQL Server UUID formatted via FormatConversationNotificationTag
            await directAdapter.Dismiss(FormatConversationNotificationTag('33333333-3333-4333-8333-333333333333'.toUpperCase()));
            expect(closeDirect).toHaveBeenCalledTimes(1);

            const swAdapter = new BrowserOSNotificationAdapter(doc);
            await swAdapter.Dismiss(FormatConversationNotificationTag('33333333-3333-4333-8333-333333333333'.toUpperCase()));
            expect(closeSw).toHaveBeenCalledTimes(1);
        });
    });
});
