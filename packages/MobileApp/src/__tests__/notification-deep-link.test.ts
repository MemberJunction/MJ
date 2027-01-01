import { describe, expect, it } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
    ExtractDeepLinkFromNotificationData,
    ResolveMobileRouteFromDeepLink,
} from '@/data/services/notification-deep-link';
import {
    BaseMobileModulePlugin,
    type MobileDeepLinkHandler,
} from '@/host/BaseMobileModulePlugin';

@RegisterClass(BaseMobileModulePlugin, 'PushExtraDriverPlugin')
class PushExtraDriverPlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return 'PushExtraDriverPlugin';
    }
    public get DisplayName(): string {
        return 'Push Extra Driver';
    }
    public get ApplicationSlug(): string {
        return 'push-extra-driver';
    }
    public override get EnabledByDefault(): boolean {
        return false;
    }
    public override get ExtraResourceDriverClasses(): readonly string[] {
        return ['PushExtraDriverResource'];
    }
    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'push-extra/:itemId',
                ResolveRoute: (params) => ({
                    Route: '/plugin/[slug]',
                    Params: { slug: 'push-surface', itemId: params['itemId'] ?? '' },
                    DriverClass: 'PushExtraDriverResource',
                }),
            },
        ];
    }
}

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

    describe('P1-2 notification deep-link edge cases & server contract parity', () => {
        it('fails closed (null) instead of throwing URIError on malformed percent-encoding', () => {
            expect(() => ResolveMobileRouteFromDeepLink({ Route: '/chat/%E0%A4%A' })).not.toThrow();
            expect(ResolveMobileRouteFromDeepLink({ Route: '/chat/%E0%A4%A' })).toBeNull();
            expect(ResolveMobileRouteFromDeepLink({ Url: 'mj://chat/%ZZ' })).toBeNull();
        });

        it('rejects path traversal and null-byte segments fail-closed', () => {
            expect(ResolveMobileRouteFromDeepLink({ Route: '/chat/..' })).toBeNull();
            expect(ResolveMobileRouteFromDeepLink({ Route: '/chat/%2e%2e' })).toBeNull();
            expect(ResolveMobileRouteFromDeepLink({ Route: '/record/Contacts/rec%001' })).toBeNull();
        });

        it('routes /app/<appId> and memberjunction://app/<appId>', () => {
            expect(ResolveMobileRouteFromDeepLink({ Route: '/app/northstar-ops' })).toEqual({
                Pathname: '/apps/[appId]',
                Params: { AppId: 'northstar-ops' },
            });
            expect(ResolveMobileRouteFromDeepLink({ Url: 'memberjunction://app/northstar-ops' })).toEqual({
                Pathname: '/apps/[appId]',
                Params: { AppId: 'northstar-ops' },
            });
            expect(ResolveMobileRouteFromDeepLink({ Route: '/app/chat/conv-55' })).toEqual({
                Pathname: '/chat/[id]',
                Params: { Id: 'conv-55' },
            });
            expect(
                ResolveMobileRouteFromDeepLink({ Route: '/app/chat/conversations?conversationId=conv-88' }),
            ).toEqual({
                Pathname: '/chat/[id]',
                Params: { Id: 'conv-88' },
            });
        });

        it('routes canonical 2-segment mj://record/<EntityName>/<RecordID> and /record/<Entity>/<Id>', () => {
            expect(ResolveMobileRouteFromDeepLink({ Url: 'mj://record/Contacts/rec-303' })).toEqual({
                Pathname: '/explorer/record/[id]',
                Params: { Id: 'rec-303', Entity: 'Contacts' },
            });
            expect(ResolveMobileRouteFromDeepLink({ Route: '/record/Contacts/rec-303' })).toEqual({
                Pathname: '/explorer/record/[id]',
                Params: { Id: 'rec-303', Entity: 'Contacts' },
            });
            expect(
                ResolveMobileRouteFromDeepLink({ Route: '/resource/record/MJ%3A%20Lists/list-42' }),
            ).toEqual({
                Pathname: '/explorer/record/[id]',
                Params: { Id: 'list-42', Entity: 'MJ: Lists' },
            });
        });

        it('routes NotificationEngine share payloads carrying resourceTypeId + ResourceTypeName or Config.Entity', () => {
            const dashLink = ExtractDeepLinkFromNotificationData({
                resourceTypeId: 'rt-dashboards',
                resourceRecordId: 'dash-77',
                resourceConfiguration: { ResourceTypeName: 'Dashboards' },
            });
            expect(ResolveMobileRouteFromDeepLink(dashLink)).toEqual({
                Pathname: '/explorer/dashboard/[id]',
                Params: { Id: 'dash-77' },
            });

            const domainDashLink = ExtractDeepLinkFromNotificationData({
                resourceTypeId: 'rt-dashboards',
                resourceRecordId: 'dash-88',
                resourceConfiguration: { DomainName: 'Dashboard' },
            });
            expect(ResolveMobileRouteFromDeepLink(domainDashLink)).toEqual({
                Pathname: '/explorer/dashboard/[id]',
                Params: { Id: 'dash-88' },
            });

            const recordShareLink = ExtractDeepLinkFromNotificationData({
                resourceTypeId: 'rt-records',
                resourceRecordId: 'rec-99',
                resourceConfiguration: { Entity: 'Contacts' },
            });
            expect(ResolveMobileRouteFromDeepLink(recordShareLink)).toEqual({
                Pathname: '/explorer/record/[id]',
                Params: { Id: 'rec-99', Entity: 'Contacts' },
            });

            const unknownResourceType = ExtractDeepLinkFromNotificationData({
                resourceTypeId: 'rt-unknown',
                resourceRecordId: 'x-1',
            });
            expect(ResolveMobileRouteFromDeepLink(unknownResourceType)).toBeNull();
        });

        it('forwards ExtraResourceDriverClasses DriverClass on push notification taps for both Route and Url (F-3)', () => {
            expect(PushExtraDriverPlugin).toBeDefined();

            const routeLink = ExtractDeepLinkFromNotificationData({
                DeepLink: { Route: '/push-extra/item-77' },
            });
            expect(
                ResolveMobileRouteFromDeepLink(routeLink, ['PushExtraDriverPlugin']),
            ).toEqual({
                IsPluginRoute: true,
                Pathname: '/plugin/[slug]',
                Params: {
                    slug: 'push-surface',
                    itemId: 'item-77',
                    driverClass: 'PushExtraDriverResource',
                },
            });

            const urlLink = ExtractDeepLinkFromNotificationData({
                DeepLink: { Url: 'memberjunction://push-extra/item-88' },
            });
            expect(
                ResolveMobileRouteFromDeepLink(urlLink, ['PushExtraDriverPlugin']),
            ).toEqual({
                IsPluginRoute: true,
                Pathname: '/plugin/[slug]',
                Params: {
                    slug: 'push-surface',
                    itemId: 'item-88',
                    driverClass: 'PushExtraDriverResource',
                },
            });

            // Disabled plugin does not match
            expect(ResolveMobileRouteFromDeepLink(urlLink, [])).toBeNull();
        });

        it('routes /app/inbox?notification=<id>, memberjunction://inbox?notification=<id>, and flat notificationId push payloads straight to Mobile Inbox (PR 4)', () => {
            const notifId = '11111111-1111-4111-8111-111111111111';
            expect(
                ResolveMobileRouteFromDeepLink({ Url: `https://app.example.com/app/inbox?notification=${notifId}` }),
            ).toEqual({
                Pathname: '/(tabs)/(inbox)/inbox',
                Params: { NotificationId: notifId },
            });
            expect(
                ResolveMobileRouteFromDeepLink({ Route: `/app/inbox?notification=${notifId}` }),
            ).toEqual({
                Pathname: '/(tabs)/(inbox)/inbox',
                Params: { NotificationId: notifId },
            });
            expect(
                ResolveMobileRouteFromDeepLink({ Url: `memberjunction://inbox?notification=${notifId}` }),
            ).toEqual({
                Pathname: '/(tabs)/(inbox)/inbox',
                Params: { NotificationId: notifId },
            });
            expect(
                ResolveMobileRouteFromDeepLink({ Route: `/app/inbox/thr-42?notification=${notifId}` }),
            ).toEqual({
                Pathname: '/(tabs)/(inbox)/inbox',
                Params: { NotificationId: notifId, ThreadKey: 'thr-42' },
            });
            const flatInbox = ExtractDeepLinkFromNotificationData({
                notificationId: notifId,
                inboxUrl: `https://app.example.com/app/inbox?notification=${notifId}`,
            });
            expect(ResolveMobileRouteFromDeepLink(flatInbox)).toEqual({
                Pathname: '/(tabs)/(inbox)/inbox',
                Params: { NotificationId: notifId },
            });
            const idOnly = ExtractDeepLinkFromNotificationData({
                notificationId: notifId,
            });
            expect(ResolveMobileRouteFromDeepLink(idOnly)).toEqual({
                Pathname: '/(tabs)/(inbox)/inbox',
                Params: { NotificationId: notifId },
            });
        });

        it('P1-1 regression: Full-privacy payloads with resourceEntityName + resourceRecordId + inboxUrl still route to /chat/[id] or /explorer/record/[id], not Inbox', () => {
            const notifId = '33333333-3333-4333-8333-333333333333';
            const convWithInboxFallback = ExtractDeepLinkFromNotificationData({
                notificationId: notifId,
                notificationType: 'Agent Completion',
                resourceEntityName: 'MJ: Conversations',
                resourceRecordId: 'conv-42',
                inboxUrl: `https://app.example.com/app/inbox?notification=${notifId}`,
            });
            expect(ResolveMobileRouteFromDeepLink(convWithInboxFallback)).toEqual({
                Pathname: '/chat/[id]',
                Params: { Id: 'conv-42' },
            });

            const recordWithInboxFallback = ExtractDeepLinkFromNotificationData({
                notificationId: notifId,
                resourceEntityName: 'Accounts',
                resourceRecordId: 'acct-7',
                inboxUrl: `/app/inbox?notification=${notifId}`,
            });
            expect(ResolveMobileRouteFromDeepLink(recordWithInboxFallback)).toEqual({
                Pathname: '/explorer/record/[id]',
                Params: { Id: 'acct-7', Entity: 'Accounts' },
            });

            // Unsafe inboxUrl fails closed when no resource fields exist
            const unsafeInboxUrl = ExtractDeepLinkFromNotificationData({
                inboxUrl: 'javascript:alert(1)',
            });
            expect(ResolveMobileRouteFromDeepLink(unsafeInboxUrl)).toBeNull();
        });
    });
});
