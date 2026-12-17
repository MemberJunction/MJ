import { describe, expect, it } from 'vitest';
import {
    ExtractDeepLinkFromNotificationData,
    ResolveMobileRouteFromDeepLink,
} from '@/data/services/notification-deep-link';

describe('Notification Tap Deep Link Routing (Slice 2B)', () => {
    it('routes nested OSNotificationDeepLink Route paths to chat, dashboard, record, and app screens', () => {
        const chatLink = ExtractDeepLinkFromNotificationData({
            DeepLink: { Route: '/chat/conv-101' },
        });
        expect(ResolveMobileRouteFromDeepLink(chatLink)).toEqual({
            Pathname: '/chat/[id]',
            Params: { Id: 'conv-101' },
        });

        const dashLink = ExtractDeepLinkFromNotificationData({
            deepLink: { Route: '/dashboard/dash-202' },
        });
        expect(ResolveMobileRouteFromDeepLink(dashLink)).toEqual({
            Pathname: '/explorer/dashboard/[id]',
            Params: { Id: 'dash-202' },
        });

        const recLink = ExtractDeepLinkFromNotificationData({
            DeepLink: { Route: '/record/rec-303?entity=Contacts' },
        });
        expect(ResolveMobileRouteFromDeepLink(recLink)).toEqual({
            Pathname: '/explorer/record/[id]',
            Params: { Id: 'rec-303', Entity: 'Contacts' },
        });

        const appLink = ExtractDeepLinkFromNotificationData({
            DeepLink: { Route: '/apps/app-404' },
        });
        expect(ResolveMobileRouteFromDeepLink(appLink)).toEqual({
            Pathname: '/apps/[appId]',
            Params: { AppId: 'app-404' },
        });
    });

    it('routes custom scheme (memberjunction://, mj://) and universal https:// URLs', () => {
        expect(
            ResolveMobileRouteFromDeepLink({ Url: 'memberjunction://chat/c-1' }),
        ).toEqual({ Pathname: '/chat/[id]', Params: { Id: 'c-1' } });

        expect(
            ResolveMobileRouteFromDeepLink({ Url: 'mj://dashboard/d-2' }),
        ).toEqual({ Pathname: '/explorer/dashboard/[id]', Params: { Id: 'd-2' } });

        expect(
            ResolveMobileRouteFromDeepLink({ Url: 'https://app.memberjunction.example/apps/northstar-ops' }),
        ).toEqual({ Pathname: '/apps/[appId]', Params: { AppId: 'northstar-ops' } });
    });

    it('extracts and routes flat NotificationEngine pushData payloads', () => {
        const convLink = ExtractDeepLinkFromNotificationData({
            notificationType: 'Agent Reply',
            resourceEntityName: 'MJ: Conversations',
            resourceRecordId: 'conv-abc',
        });
        expect(ResolveMobileRouteFromDeepLink(convLink)).toEqual({
            Pathname: '/chat/[id]',
            Params: { Id: 'conv-abc' },
        });

        const dashLink = ExtractDeepLinkFromNotificationData({
            resourceEntityName: 'MJ: Dashboards',
            resourceRecordId: 'dash-xyz',
        });
        expect(ResolveMobileRouteFromDeepLink(dashLink)).toEqual({
            Pathname: '/explorer/dashboard/[id]',
            Params: { Id: 'dash-xyz' },
        });

        const recordLink = ExtractDeepLinkFromNotificationData({
            resourceEntityName: 'Accounts',
            resourceRecordId: 'acct-99',
        });
        expect(ResolveMobileRouteFromDeepLink(recordLink)).toEqual({
            Pathname: '/explorer/record/[id]',
            Params: { Id: 'acct-99', Entity: 'Accounts' },
        });
    });

    it('rejects unsafe schemes, protocol-relative URLs, and malformed payloads fail-closed', () => {
        expect(ExtractDeepLinkFromNotificationData(null)).toBeNull();
        expect(ExtractDeepLinkFromNotificationData({ DeepLink: { Url: 'javascript:alert(1)' } })).toBeNull();
        expect(ExtractDeepLinkFromNotificationData({ DeepLink: { Url: 'data:text/html,hi' } })).toBeNull();
        expect(ExtractDeepLinkFromNotificationData({ DeepLink: { Route: '//attacker.example/chat/1' } })).toBeNull();
        expect(ResolveMobileRouteFromDeepLink({ Url: 'file:///etc/passwd' })).toBeNull();
    });
});
