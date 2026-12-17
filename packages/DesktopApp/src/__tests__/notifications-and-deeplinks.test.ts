import { describe, expect, it } from 'vitest';
import {
    DesktopDeepLinkRouter,
    DesktopNotificationManager,
    ExtractMjDeepLinkFromArgv,
    ParseMjDeepLink,
    type DesktopNotificationActionEvent,
    type ParsedMjDeepLink,
} from '../main/notifications-and-deeplinks.js';
import { FakeElectronAppHost, FakeNotificationFactory, FakeShellExternalHost } from './test-fakes.js';

describe('DesktopNotificationManager & mj:// Deep-Link Router', () => {
    it('delivers OS notifications with action buttons, updates badge count, and honors Do Not Disturb', () => {
        const notificationFactory = new FakeNotificationFactory();
        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.2');
        const actionEvents: DesktopNotificationActionEvent[] = [];

        const manager = new DesktopNotificationManager({
            NotificationFactory: notificationFactory,
            AppHost: appHost,
            AllowUrgentDuringDnd: true,
            OnAction: (evt) => {
                actionEvents.push(evt);
            },
        });

        const normalRes = manager.ShowNotification({
            Title: 'Approval Waiting',
            Body: 'Enterprise MSA requires sign-off',
            Tag: 'approval-1',
            IncrementBadge: true,
            ClickDeepLinkUrl: 'mj://approval/APPR-1',
            Actions: [
                { Label: 'Open Approval', DeepLinkUrl: 'mj://approval/APPR-1', ActionId: 'open' },
                { Label: 'Dismiss', ActionId: 'dismiss' },
            ],
        });
        expect(normalRes.Delivered).toBe(true);
        expect(normalRes.BadgeCount).toBe(1);
        expect(appHost.GetBadgeCount()).toBe(1);
        expect(notificationFactory.Created).toHaveLength(1);
        expect(notificationFactory.Created[0]?.Shown).toBe(true);

        notificationFactory.Created[0]?.TriggerAction(0);
        expect(actionEvents[0]?.DeepLinkUrl).toBe('mj://approval/APPR-1');
        expect(actionEvents[0]?.ActionItem?.ActionId).toBe('open');

        // Enable Do Not Disturb: non-urgent notifications suppressed, badge still increments
        notificationFactory.DoNotDisturb = true;
        const suppressedRes = manager.ShowNotification({
            Title: 'New chat message',
            Body: 'Alex replied',
            IncrementBadge: true,
        });
        expect(suppressedRes.Delivered).toBe(false);
        expect(suppressedRes.SuppressedReason).toBe('do-not-disturb');
        expect(suppressedRes.BadgeCount).toBe(2);

        // Urgent notifications override DND when AllowUrgentDuringDnd is enabled
        const urgentRes = manager.ShowNotification({
            Title: 'Security Alert',
            Body: 'Production pipeline failed',
            Urgent: true,
        });
        expect(urgentRes.Delivered).toBe(true);

        manager.ClearBadgeCount();
        expect(appHost.GetBadgeCount()).toBe(0);
    });

    it('parses valid mj:// deep links (chat, dashboard, record, approval) and rejects unsafe URLs', () => {
        expect(ParseMjDeepLink('mj://chat/conv-123')).toEqual({
            Kind: 'chat',
            RawUrl: 'mj://chat/conv-123',
            ConversationId: 'conv-123',
        });
        expect(ParseMjDeepLink('mj://dashboard/exec-ops?tearOff=true')).toEqual({
            Kind: 'dashboard',
            RawUrl: 'mj://dashboard/exec-ops?tearOff=true',
            DashboardId: 'exec-ops',
            TearOff: true,
        });
        expect(ParseMjDeepLink('mj://record/MJ%3A%20Tasks/TASK-42')).toEqual({
            Kind: 'record',
            RawUrl: 'mj://record/MJ%3A%20Tasks/TASK-42',
            EntityName: 'MJ: Tasks',
            RecordId: 'TASK-42',
        });
        expect(ParseMjDeepLink('mj://approval/APPR-99')).toEqual({
            Kind: 'approval',
            RawUrl: 'mj://approval/APPR-99',
            ApprovalId: 'APPR-99',
        });
        expect(ParseMjDeepLink('mj://app/acme-member-hub')).toEqual({
            Kind: 'app',
            RawUrl: 'mj://app/acme-member-hub',
            AppSlug: 'acme-member-hub',
        });

        // P1-2 regression: parse OAuth PKCE callback mj://auth/callback?code=...&state=... without dropping it
        expect(ParseMjDeepLink('mj://auth/callback?code=auth-code-123&state=csrf-nonce-456')).toEqual({
            Kind: 'auth',
            RawUrl: 'mj://auth/callback?code=auth-code-123&state=csrf-nonce-456',
            Code: 'auth-code-123',
            State: 'csrf-nonce-456',
        });
        expect(ParseMjDeepLink('mj://auth/callback?error=access_denied&error_description=User%20canceled&state=st-1')).toEqual({
            Kind: 'auth',
            RawUrl: 'mj://auth/callback?error=access_denied&error_description=User%20canceled&state=st-1',
            State: 'st-1',
            Error: 'access_denied',
            ErrorDescription: 'User canceled',
        });
        expect(ParseMjDeepLink('mj://auth/callback')).toBeNull();
        expect(ParseMjDeepLink('mj://auth/other?code=1&state=2')).toBeNull();

        // Reject invalid routes, foreign schemes, and traversal attempts
        expect(ParseMjDeepLink('https://evil.com/chat/1')).toBeNull();
        expect(ParseMjDeepLink('javascript:alert(1)')).toBeNull();
        expect(ParseMjDeepLink('mj://record/Tasks/../../etc/passwd')).toBeNull();
        expect(ParseMjDeepLink('mj://record/Tasks/%2e%2e/1')).toBeNull();
        expect(ParseMjDeepLink('mj://unknown/123')).toBeNull();
        expect(ParseMjDeepLink('mj://record/OnlyEntity')).toBeNull();
    });

    it('routes macOS open-url and Windows/Linux second-instance argv deep links', async () => {
        const appHost = new FakeElectronAppHost('win32', '6.3.0-edge.2');
        const shellExternal = new FakeShellExternalHost();
        const routed: ParsedMjDeepLink[] = [];

        const router = new DesktopDeepLinkRouter({
            AppHost: appHost,
            ShellExternalHost: shellExternal,
            OnRoute: (link) => {
                routed.push(link);
            },
        });
        expect(router.Register()).toBe(true);
        expect(appHost.RegisteredProtocols).toContain('mj');

        appHost.Emit('open-url', { Url: 'mj://chat/conv-77' });
        appHost.Emit('second-instance', {
            Argv: ['MemberJunction.exe', '--allow-file-access', 'mj://record/Accounts/ACC-5'],
        });

        await Promise.resolve();
        expect(routed).toHaveLength(2);
        expect(routed[0]?.Kind).toBe('chat');
        expect(routed[1]?.Kind).toBe('record');

        expect(ExtractMjDeepLinkFromArgv(['app.exe', 'mj://approval/APPR-3'])).toBe('mj://approval/APPR-3');
        expect(await router.OpenExternalSafeUrl('https://releases.memberjunction.org')).toBe(true);
        expect(await router.OpenExternalSafeUrl('javascript:alert(1)')).toBe(false);
        expect(shellExternal.OpenedUrls).toEqual(['https://releases.memberjunction.org']);

        router.Dispose();
    });
});
