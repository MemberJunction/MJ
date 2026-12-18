import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '@memberjunction/interactive-component-types';

interface MockSwClient {
    url: string;
    focused?: boolean;
    focus: ReturnType<typeof vi.fn>;
    navigate?: ReturnType<typeof vi.fn>;
    postMessage?: ReturnType<typeof vi.fn>;
}

interface MockPushEvent {
    data: { text: () => string };
    waitUntil: (promise: Promise<void>) => void;
}

interface MockClickEvent {
    action?: string;
    notification: { close: ReturnType<typeof vi.fn>; data: JsonObject };
    waitUntil: (promise: Promise<void>) => void;
}

function loadPushSwScript(clientsList: MockSwClient[] = []): {
    importScripts: ReturnType<typeof vi.fn>;
    showNotification: ReturnType<typeof vi.fn>;
    openWindow: ReturnType<typeof vi.fn>;
    dispatchPush: (rawText: string) => Promise<void>;
    dispatchClick: (notificationData: JsonObject, action?: string) => Promise<{ close: ReturnType<typeof vi.fn> }>;
} {
    const scriptSource = readFileSync(resolve(__dirname, '../../mj-push-sw.js'), 'utf8');
    const pushListeners: Array<(event: MockPushEvent) => void> = [];
    const clickListeners: Array<(event: MockClickEvent) => void> = [];
    const importScripts = vi.fn();
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn().mockResolvedValue(null);

    const swSelf = {
        location: { origin: 'https://portal.northstar-demo.example' },
        registration: { showNotification },
        clients: {
            matchAll: vi.fn().mockResolvedValue(clientsList),
            openWindow,
        },
        addEventListener: (
            type: 'push' | 'notificationclick',
            handler: ((event: MockPushEvent) => void) | ((event: MockClickEvent) => void)
        ) => {
            if (type === 'push') {
                pushListeners.push(handler as (event: MockPushEvent) => void);
            } else {
                clickListeners.push(handler as (event: MockClickEvent) => void);
            }
        },
    };

    runInNewContext(scriptSource, {
        self: swSelf,
        importScripts,
        URL,
    });

    return {
        importScripts,
        showNotification,
        openWindow,
        dispatchPush: async (rawText: string) => {
            const waitPromises: Array<Promise<void>> = [];
            for (const handler of pushListeners) {
                handler({
                    data: { text: () => rawText },
                    waitUntil: (p: Promise<void>) => waitPromises.push(p),
                });
            }
            await Promise.all(waitPromises);
        },
        dispatchClick: async (notificationData: JsonObject, action?: string) => {
            const close = vi.fn();
            const waitPromises: Array<Promise<void>> = [];
            for (const handler of clickListeners) {
                handler({
                    action,
                    notification: { close, data: notificationData },
                    waitUntil: (p: Promise<void>) => waitPromises.push(p),
                });
            }
            await Promise.all(waitPromises);
            return { close };
        },
    };
}

describe('mj-push-sw.js standalone entry script', () => {
    it('imports ngsw-worker.js, sanitizes unsafe icon/badge URLs, validates tag type, and forwards badge + actions', async () => {
        const harness = loadPushSwScript();
        expect(harness.importScripts).toHaveBeenCalledWith('./ngsw-worker.js');

        await harness.dispatchPush(
            JSON.stringify({
                Id: 'wp-90',
                Title: 'Approval Needed',
                Body: 'Please review Q4 budget.',
                IconUrl: '//evil.example/icon.png',
                BadgeUrl: '/assets/badge.png',
                Tag: 12345,
                DeepLink: { Route: '/app/approvals/90' },
                Actions: [
                    { Id: 'approve', Title: 'Approve', DeepLink: { Route: '/app/approvals/90?decision=yes' } },
                ],
            })
        );

        expect(harness.showNotification).toHaveBeenCalledTimes(1);
        const [title, options] = harness.showNotification.mock.calls[0] as [string, JsonObject];
        expect(title).toBe('Approval Needed');
        expect(options['icon']).toBeUndefined();
        expect(options['badge']).toBe('/assets/badge.png');
        expect(options['tag']).toBe('wp-90');
        expect(options['actions']).toEqual([{ action: 'approve', title: 'Approve' }]);
    });

    it('prefers focused same-origin client, applies action DeepLink override, and never hard-navigates a postMessage SPA client', async () => {
        const unfocusedClient: MockSwClient = {
            url: 'https://portal.northstar-demo.example/app/old',
            focused: false,
            focus: vi.fn().mockResolvedValue(undefined),
            navigate: vi.fn().mockResolvedValue(undefined),
            postMessage: vi.fn(),
        };
        const focusedClient: MockSwClient = {
            url: 'https://portal.northstar-demo.example/app/home',
            focused: true,
            focus: vi.fn().mockResolvedValue(undefined),
            navigate: vi.fn().mockResolvedValue(undefined),
            postMessage: vi.fn(),
        };

        const harness = loadPushSwScript([unfocusedClient, focusedClient]);
        const { close } = await harness.dispatchClick(
            {
                NotificationId: 'wp-91',
                DeepLink: { Url: 'mj://chat/conv-91' },
                Payload: {
                    Id: 'wp-91',
                    Title: 'Reply',
                    Body: 'New reply',
                    Actions: [
                        { Id: 'open-thread', Title: 'Open Thread', DeepLink: { Route: '/chat?conversationId=conv-91' } },
                    ],
                },
            },
            'open-thread'
        );

        expect(close).toHaveBeenCalledTimes(1);
        expect(focusedClient.focus).toHaveBeenCalledTimes(1);
        expect(unfocusedClient.focus).not.toHaveBeenCalled();
        expect(focusedClient.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'mj:os-notification-click',
                notificationId: 'wp-91',
                actionId: 'open-thread',
                deepLink: { Route: '/chat?conversationId=conv-91' },
            })
        );
        expect(focusedClient.navigate).not.toHaveBeenCalled();
        expect(harness.openWindow).not.toHaveBeenCalled();
    });

    it('opens a new window with safe URL fallback when no same-origin client exists', async () => {
        const harness = loadPushSwScript([]);
        await harness.dispatchClick({ Url: 'javascript:alert(1)' });
        expect(harness.openWindow).toHaveBeenCalledWith('/');

        await harness.dispatchClick({ DeepLink: { Route: '/app/dashboards/exec-2' } });
        expect(harness.openWindow).toHaveBeenLastCalledWith('/app/dashboards/exec-2');
    });
});
