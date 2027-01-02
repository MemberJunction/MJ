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
        expect(await router.OpenExternalSafeUrl('msteams:/l/message/19:gen/100?groupId=t1')).toBe(true);
        expect(await router.OpenExternalSafeUrl('slack://channel?team=T1&id=C1&message=1767500001.000100')).toBe(true);
        expect(await router.OpenExternalSafeUrl('ms-outlook://emails/message?id=AAMk123')).toBe(true);
        expect(await router.OpenExternalSafeUrl('googlegmail:///mail/u/0/#all/18f0abc')).toBe(true);
        expect(await router.OpenExternalSafeUrl('gchat://room/AAAA123')).toBe(true);
        expect(await router.OpenExternalSafeUrl('javascript:alert(1)')).toBe(false);
        expect(await router.OpenExternalSafeUrl('file:///etc/passwd')).toBe(false);
        expect(await router.OpenExternalSafeUrl('cmd://exec?c=whoami')).toBe(false);
        expect(await router.OpenExternalSafeUrl('smb://internal/share')).toBe(false);
        expect(await router.OpenExternalSafeUrl('data:text/html,<h1>x</h1>')).toBe(false);
        expect(shellExternal.OpenedUrls).toEqual([
            'https://releases.memberjunction.org',
            'msteams:/l/message/19:gen/100?groupId=t1',
            'slack://channel?team=T1&id=C1&message=1767500001.000100',
            'ms-outlook://emails/message?id=AAMk123',
            'googlegmail:///mail/u/0/#all/18f0abc',
            'gchat://room/AAAA123',
        ]);

        router.Dispose();
    });

    it('parses valid mj://open/<webPath> and branded custom-scheme open deep links with optional query strings', async () => {
        expect(ParseMjDeepLink('mj://open/app/crm/records/Accounts/123')).toEqual({
            Kind: 'open',
            RawUrl: 'mj://open/app/crm/records/Accounts/123',
            WebPath: '/app/crm/records/Accounts/123',
        });

        expect(ParseMjDeepLink('mj://open/dashboards/exec-ops?tab=revenue&period=q4')).toEqual({
            Kind: 'open',
            RawUrl: 'mj://open/dashboards/exec-ops?tab=revenue&period=q4',
            WebPath: '/dashboards/exec-ops?tab=revenue&period=q4',
        });

        expect(ParseMjDeepLink('mj://open/record/MJ%3A%20Tasks/TASK-42?view=details')).toEqual({
            Kind: 'open',
            RawUrl: 'mj://open/record/MJ%3A%20Tasks/TASK-42?view=details',
            WebPath: '/record/MJ: Tasks/TASK-42?view=details',
        });

        // Trailing slash normalized cleanly
        expect(ParseMjDeepLink('mj://open/app/crm/')).toEqual({
            Kind: 'open',
            RawUrl: 'mj://open/app/crm/',
            WebPath: '/app/crm',
        });

        // Custom branded scheme support
        expect(ParseMjDeepLink('acme://open/members/42?section=billing', ['acme'])).toEqual({
            Kind: 'open',
            RawUrl: 'acme://open/members/42?section=billing',
            WebPath: '/members/42?section=billing',
        });
        expect(ParseMjDeepLink('acme://open/members/42')).toBeNull();

        // Argv extraction and router dispatch for open deep links
        expect(
            ExtractMjDeepLinkFromArgv(['Acme.exe', 'acme://open/members/42?section=billing'], ['acme'])
        ).toBe('acme://open/members/42?section=billing');

        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.2');
        const routed: ParsedMjDeepLink[] = [];
        const router = new DesktopDeepLinkRouter({
            AppHost: appHost,
            ProtocolScheme: 'acme',
            OnRoute: (link) => {
                routed.push(link);
            },
        });
        router.Register();
        expect(await router.HandleIncomingUrl('acme://open/app/crm?tab=overview')).toBe(true);
        expect(routed).toEqual([
            {
                Kind: 'open',
                RawUrl: 'acme://open/app/crm?tab=overview',
                WebPath: '/app/crm?tab=overview',
            },
        ]);
        router.Dispose();
    });

    it('strictly rejects malicious, empty, traversal, embedded-scheme, control-char, and auth/callback mj://open URLs', () => {
        const maliciousUrls = [
            // Empty / whitespace-only path
            'mj://open',
            'mj://open/',
            'mj://open?tab=1',
            'mj://open/%20',
            // Double leading slashes / protocol-relative / empty internal segments
            'mj://open//evil.com/phish',
            'mj://open///evil.com',
            'mj://open/app//foo',
            'mj://open/%2fevil.com',
            // Traversal & backslashes (raw, percent-encoded, double-encoded)
            'mj://open/..',
            'mj://open/app/../secret',
            'mj://open/app/%2e%2e/secret',
            'mj://open/app/%252e%252e/secret',
            'mj://open/app/.',
            'mj://open/app\\evil',
            'mj://open/app/%5cevil',
            'mj://open/app/view?q=..',
            'mj://open/app/view?q=%2e%2e',
            // Control characters (raw and percent-encoded in path or query)
            'mj://open/app\nfoo',
            'mj://open/app\0foo',
            'mj://open/app%00foo',
            'mj://open/app%0afoo',
            'mj://open/app/view?x=1%0d%0aSet-Cookie:a=b',
            // Embedded or dangerous schemes in path or query
            'mj://open/https://evil.com/phish',
            'mj://open/http://evil.com/phish',
            'mj://open/mj://chat/123',
            'mj://open/https%3A%2F%2Fevil.com',
            'mj://open/javascript:alert(1)',
            'mj://open/javascript%3Aalert(1)',
            'mj://open/data:text/html,<script>alert(1)</script>',
            'mj://open/vbscript:msgbox(1)',
            'mj://open/file:/etc/passwd',
            'mj://open/app/crm?next=https://evil.com',
            'mj://open/app/crm?next=https%3A%2F%2Fevil.com',
            'mj://open/app/crm?next=javascript:alert(1)',
            // Malformed percent encoding
            'mj://open/app/%ZZ',
            'mj://open/app/view?bad=%ZZ',
            // Must never leak auth/callback into open
            'mj://open/auth/callback',
            'mj://open/auth/callback?code=abc&state=xyz',
            'mj://open/AUTH/CALLBACK?code=abc&state=xyz',
            'mj://open/nested/auth/callback',
            'mj://open/auth%2Fcallback?code=abc&state=xyz',
            'mj://open/auth/callback%20?code=abc&state=xyz',
        ];

        for (const url of maliciousUrls) {
            expect(ParseMjDeepLink(url), `Expected rejection for: ${url}`).toBeNull();
        }
    });

    it('parses mj://inbox?notification=<id> and suppresses non-urgent OS notifications during screen share or pause (PR 3)', () => {
        expect(ParseMjDeepLink('mj://inbox?notification=11111111-1111-4111-8111-111111111111')).toEqual({
            Kind: 'inbox',
            RawUrl: 'mj://inbox?notification=11111111-1111-4111-8111-111111111111',
            NotificationId: '11111111-1111-4111-8111-111111111111',
        });
        expect(
            ParseMjDeepLink('mj://open/app/inbox?notification=11111111-1111-4111-8111-111111111111')
        ).toEqual({
            Kind: 'open',
            RawUrl: 'mj://open/app/inbox?notification=11111111-1111-4111-8111-111111111111',
            WebPath: '/app/inbox?notification=11111111-1111-4111-8111-111111111111',
        });

        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.8');
        const factory = new FakeNotificationFactory();
        let nowMs = 1_700_000_000_000;
        const manager = new DesktopNotificationManager({
            NotificationFactory: factory,
            AppHost: appHost,
            Now: () => nowMs,
        });

        // Screen-share shielding suppresses normal alerts but allows urgent alerts
        manager.SetScreenShareActive(true);
        expect(
            manager.ShowNotification({ Title: 'Normal', Body: 'Hidden during share' }).SuppressedReason
        ).toBe('screen-share');
        expect(
            manager.ShowNotification({ Title: 'Urgent', Body: 'Action needed', Urgent: true }).Delivered
        ).toBe(true);
        manager.SetScreenShareActive(false);

        // Pause window suppresses all alerts until expiry
        manager.SetPausedUntil(new Date(nowMs + 3_600_000).toISOString());
        expect(manager.IsPaused).toBe(true);
        expect(
            manager.ShowNotification({ Title: 'Paused', Body: 'Snoozed', Urgent: true }).SuppressedReason
        ).toBe('paused');

        nowMs += 3_600_001;
        expect(manager.IsPaused).toBe(false);
        expect(manager.ShowNotification({ Title: 'Resumed', Body: 'Delivered' }).Delivered).toBe(true);
    });
});
