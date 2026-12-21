import { describe, it, expect, vi } from 'vitest';
import {
    IOSNotificationHostAdapter,
    IsOSNotificationAction,
    IsOSNotificationDeepLink,
    IsOSNotificationDispatchResult,
    IsOSNotificationHostAdapter,
    IsOSNotificationHostKind,
    IsOSNotificationPayload,
    IsOSNotificationPermission,
    IsOSNotificationSuppressionReason,
    NormalizeBadgeCount,
    OS_NOTIFICATION_HOST_KINDS,
    OS_NOTIFICATION_PERMISSIONS,
    OS_NOTIFICATION_SUPPRESSION_REASONS,
    OSNotificationClickEvent,
    OSNotificationClickListener,
    OSNotificationHostKind,
    OSNotificationPayload,
    OSNotificationPermission,
} from '../index';

function createSimulatedOSNotificationAdapter(
    hostKind: OSNotificationHostKind,
    initialPermission: OSNotificationPermission = 'default'
): {
    adapter: IOSNotificationHostAdapter;
    active: Map<string, OSNotificationPayload>;
    badgeCount: () => number;
    simulateClick: (id: string, actionId?: string) => void;
} {
    let permission: OSNotificationPermission = initialPermission;
    let badge = 0;
    const active = new Map<string, OSNotificationPayload>();
    const listeners = new Set<OSNotificationClickListener>();

    const adapter: IOSNotificationHostAdapter = {
        HostKind: hostKind,
        GetPermissionState: async () => permission,
        RequestPermission: async () => {
            if (permission === 'default') {
                permission = 'granted';
            }
            return permission;
        },
        Show: async (payload: OSNotificationPayload) => {
            if (permission === 'unsupported') {
                return { Delivered: false, SuppressedReason: 'unsupported' };
            }
            if (permission === 'denied') {
                return { Delivered: false, SuppressedReason: 'permission-denied' };
            }
            if (permission === 'default') {
                return { Delivered: false, SuppressedReason: 'permission-default' };
            }
            const key = payload.Tag ?? payload.Id;
            active.set(key, payload);
            return { Delivered: true, NotificationId: payload.Id };
        },
        Dismiss: async (idOrTag: string) => {
            active.delete(idOrTag);
            for (const [key, item] of active.entries()) {
                if (item.Id === idOrTag || item.Tag === idOrTag) {
                    active.delete(key);
                }
            }
        },
        SetBadgeCount: async (count: number) => {
            badge = NormalizeBadgeCount(count);
        },
        OnClick: (listener: OSNotificationClickListener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };

    const simulateClick = (id: string, actionId?: string): void => {
        const found = [...active.values()].find((p) => p.Id === id);
        if (!found) {
            return;
        }
        const matchedAction = actionId ? found.Actions?.find((a) => a.Id === actionId) : undefined;
        const event: OSNotificationClickEvent = {
            Payload: found,
            ActionId: actionId,
            DeepLink: matchedAction?.DeepLink ?? found.DeepLink,
        };
        for (const listener of listeners) {
            listener(event);
        }
    };

    return {
        adapter,
        active,
        badgeCount: () => badge,
        simulateClick,
    };
}

describe('Unified IOSNotificationHostAdapter contract (Slice 0B)', () => {
    it('exports canonical host kinds, permissions, and suppression reasons with type guards', () => {
        expect(OS_NOTIFICATION_HOST_KINDS).toEqual(['browser', 'electron', 'mobile']);
        expect(OS_NOTIFICATION_PERMISSIONS).toEqual(['default', 'granted', 'denied', 'unsupported']);
        expect(OS_NOTIFICATION_SUPPRESSION_REASONS).toEqual([
            'unsupported',
            'permission-denied',
            'permission-default',
            'do-not-disturb',
            'window-focused',
            'error',
        ]);

        for (const kind of OS_NOTIFICATION_HOST_KINDS) {
            expect(IsOSNotificationHostKind(kind)).toBe(true);
        }
        expect(IsOSNotificationHostKind('watchos')).toBe(false);

        for (const perm of OS_NOTIFICATION_PERMISSIONS) {
            expect(IsOSNotificationPermission(perm)).toBe(true);
        }
        expect(IsOSNotificationPermission('prompt')).toBe(false);

        for (const reason of OS_NOTIFICATION_SUPPRESSION_REASONS) {
            expect(IsOSNotificationSuppressionReason(reason)).toBe(true);
        }
        expect(IsOSNotificationSuppressionReason('unknown')).toBe(false);
    });

    it('normalizes badge counts to non-negative integers', () => {
        expect(NormalizeBadgeCount(0)).toBe(0);
        expect(NormalizeBadgeCount(5)).toBe(5);
        expect(NormalizeBadgeCount(3.9)).toBe(3);
        expect(NormalizeBadgeCount(-4)).toBe(0);
        expect(NormalizeBadgeCount(Number.NaN)).toBe(0);
        expect(NormalizeBadgeCount(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('validates deep links, actions, payloads, and dispatch results', () => {
        const validPayload: OSNotificationPayload = {
            Id: 'notif-100',
            Title: 'Agent Completed',
            Body: 'Your research report is ready.',
            Tag: 'agent-run-100',
            Silent: false,
            RequireInteraction: true,
            Urgent: false,
            Data: { runId: 'run-100', count: 2 },
            DeepLink: {
                ResourceTypeId: 'rt-conversations',
                ResourceRecordId: 'conv-42',
                Route: '/chat/conv-42',
                Config: { tab: 'artifacts' },
            },
            Actions: [
                { Id: 'open', Title: 'Open Report' },
                {
                    Id: 'approve',
                    Title: 'Approve',
                    DeepLink: { Url: 'mj://approval/req-7' },
                },
            ],
        };

        expect(IsOSNotificationPayload(validPayload)).toBe(true);
        expect(IsOSNotificationDeepLink(validPayload.DeepLink)).toBe(true);
        expect(IsOSNotificationAction(validPayload.Actions?.[0])).toBe(true);
        expect(IsOSNotificationDispatchResult({ Delivered: true, NotificationId: 'notif-100' })).toBe(true);
        expect(
            IsOSNotificationDispatchResult({
                Delivered: false,
                SuppressedReason: 'do-not-disturb',
            })
        ).toBe(true);

        // Negative validation cases
        expect(IsOSNotificationPayload({ Id: '', Title: 'Hello', Body: 'World' })).toBe(false);
        expect(IsOSNotificationPayload({ Id: '1', Title: '   ', Body: 'World' })).toBe(false);
        expect(IsOSNotificationPayload({ Id: '1', Title: 'Hello', Body: 123 })).toBe(false);
        expect(IsOSNotificationPayload({ Id: '1', Title: 'Hello', Body: 'Ok', Silent: 'yes' })).toBe(false);
        expect(IsOSNotificationPayload({ Id: '1', Title: 'Hello', Body: 'Ok', Actions: [{ Id: '', Title: 'Bad' }] })).toBe(
            false
        );
        expect(IsOSNotificationDeepLink({ Config: 'not-an-object' })).toBe(false);
        expect(IsOSNotificationDispatchResult({ Delivered: false, SuppressedReason: 'invalid' })).toBe(false);
    });

    it('exercises full permission, show, tag dedupe, dismiss, badge, and click lifecycle across all host kinds', async () => {
        for (const kind of OS_NOTIFICATION_HOST_KINDS) {
            const sim = createSimulatedOSNotificationAdapter(kind, 'default');
            expect(IsOSNotificationHostAdapter(sim.adapter)).toBe(true);

            // Suppressed before permission is granted
            expect(await sim.adapter.GetPermissionState()).toBe('default');
            const suppressed = await sim.adapter.Show({
                Id: 'n-1',
                Title: 'Hello',
                Body: 'Before grant',
            });
            expect(suppressed).toEqual({ Delivered: false, SuppressedReason: 'permission-default' });

            // Explicit user-gesture permission grant
            expect(await sim.adapter.RequestPermission()).toBe('granted');
            expect(await sim.adapter.GetPermissionState()).toBe('granted');

            // Dispatch with tag, deep link, and action buttons
            const delivered = await sim.adapter.Show({
                Id: 'n-2',
                Title: 'Approval Needed',
                Body: 'Review expense request',
                Tag: 'approval-req-9',
                Silent: true,
                DeepLink: { Route: '/approvals/req-9' },
                Actions: [{ Id: 'approve', Title: 'Approve', DeepLink: { Url: 'mj://approval/req-9' } }],
            });
            expect(delivered).toEqual({ Delivered: true, NotificationId: 'n-2' });
            expect(sim.active.size).toBe(1);

            // Click & action callback subscription
            const listener = vi.fn();
            const unsub = sim.adapter.OnClick(listener);
            sim.simulateClick('n-2', 'approve');
            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener.mock.calls[0][0].ActionId).toBe('approve');
            expect(listener.mock.calls[0][0].DeepLink).toEqual({ Url: 'mj://approval/req-9' });

            // Idempotent unsubscribe
            unsub();
            unsub();
            sim.simulateClick('n-2');
            expect(listener).toHaveBeenCalledTimes(1);

            // Badge count & clear
            await sim.adapter.SetBadgeCount(7);
            expect(sim.badgeCount()).toBe(7);
            await sim.adapter.SetBadgeCount(-3);
            expect(sim.badgeCount()).toBe(0);

            // Dismiss
            await sim.adapter.Dismiss('approval-req-9');
            expect(sim.active.size).toBe(0);
        }
    });

    it('rejects dangerous schemes and open-redirect prefixes in DeepLink.Url, DeepLink.Route, and Payload.IconUrl', () => {
        // Dangerous schemes in DeepLink.Url
        expect(IsOSNotificationDeepLink({ Url: 'javascript:alert(1)' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'JAVASCRIPT:alert(1)' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'javascript://comment/%0aalert(1)' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'data:text/html,<script>alert(1)</script>' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'vbscript:msgbox(1)' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'file:///etc/passwd' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'blob:https://example.com/1234' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: '//attacker.example/phish' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Url: 'https://example.com/\r\nX-Injected: 1' })).toBe(false);

        // Dangerous schemes and protocol-relative redirects in DeepLink.Route
        expect(IsOSNotificationDeepLink({ Route: '//attacker.example/phish' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Route: 'javascript:alert(1)' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Route: 'https://attacker.example/phish' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Route: 'file:///etc/passwd' })).toBe(false);
        expect(IsOSNotificationDeepLink({ Route: '/chat/\u0000evil' })).toBe(false);

        // Dangerous schemes and protocol-relative URLs in Payload.IconUrl
        expect(IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: 'javascript:alert(1)' })).toBe(
            false
        );
        expect(IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: 'vbscript:msgbox(1)' })).toBe(
            false
        );
        expect(IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: 'file:///etc/passwd' })).toBe(
            false
        );
        expect(
            IsOSNotificationPayload({
                Id: '1',
                Title: 'Hi',
                Body: 'Body',
                IconUrl: 'data:image/svg+xml,<svg onload=alert(1)>',
            })
        ).toBe(false);
        expect(
            IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: '//attacker.example/icon.png' })
        ).toBe(false);
        expect(
            IsOSNotificationPayload({
                Id: '1',
                Title: 'Hi',
                Body: 'Body',
                Actions: [{ Id: 'bad', Title: 'Bad', DeepLink: { Url: 'javascript:alert(1)' } }],
            })
        ).toBe(false);

        // Safe URLs, routes, and icon URLs continue to pass
        expect(IsOSNotificationDeepLink({ Url: 'mj://chat/123' })).toBe(true);
        expect(IsOSNotificationDeepLink({ Url: 'https://app.example.com/chat/123' })).toBe(true);
        expect(IsOSNotificationDeepLink({ Url: 'http://localhost:4201/chat/123' })).toBe(true);
        expect(IsOSNotificationDeepLink({ Url: '/chat/123' })).toBe(true);
        expect(IsOSNotificationDeepLink({ Route: '/chat/123' })).toBe(true);
        expect(IsOSNotificationDeepLink({ Route: 'app/conversations/123' })).toBe(true);
        expect(
            IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: 'https://cdn.example.com/icon.png' })
        ).toBe(true);
        expect(
            IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: 'http://localhost:4201/icon.png' })
        ).toBe(true);
        expect(
            IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: '/assets/icons/bell.png' })
        ).toBe(true);
        expect(
            IsOSNotificationPayload({ Id: '1', Title: 'Hi', Body: 'Body', IconUrl: 'assets/icons/bell.png' })
        ).toBe(true);
    });

    it('rejects incomplete objects in IsOSNotificationHostAdapter', () => {
        expect(IsOSNotificationHostAdapter(null)).toBe(false);
        expect(IsOSNotificationHostAdapter({})).toBe(false);
        expect(
            IsOSNotificationHostAdapter({
                HostKind: 'browser',
                GetPermissionState: () => Promise.resolve('granted'),
            })
        ).toBe(false);
    });
});
