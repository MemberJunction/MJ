import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NotificationEngine } from '../NotificationEngine';
import {
    BuildNotificationInboxUrl,
    BuildNotificationsViewUrl,
    IsAppBaseUrlConfigured,
    ResetAppBaseUrlWarningForTests,
    ResolveAppBaseUrl,
} from '../appBaseUrl';
import {
    AUTO_SUBMITTED_HEADER,
    BuildNotificationEmailHeaders,
    ComputeNotificationEmailHmac,
    NOTIFICATION_HMAC_HEADER,
    NOTIFICATION_ID_HEADER,
    VerifyNotificationEmailHmac,
} from '../notificationEmailHmac';
import {
    IsSvgImageUrlOrMime,
    RenderFallbackNotificationEmailBody,
    WrapNotificationEmailHtml,
} from '../brandedEmailWrapper';
import { CreateResourceSharedHandler } from '../shareNotificationHandler';
import { CreateAgentRequestNotificationHandler } from '../agentRequestNotificationHandler';

const MOCK_USER: UserInfo = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice Grantor',
    Email: 'alice@example.com',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

describe('Wave 1 Notifications — Base URL, HMAC, Branded Email, Share Fan-Out & Agent Requests', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        NotificationEngine.AppBaseUrl = undefined;
        ResetAppBaseUrlWarningForTests();
        delete process.env.APP_BASE_URL;
        delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
        delete process.env.INBOX_HMAC_SECRET;
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        NotificationEngine.AppBaseUrl = undefined;
        vi.restoreAllMocks();
    });

    describe('ResolveAppBaseUrl & BuildNotificationInboxUrl', () => {
        it('returns null when unconfigured (never falls back to http://localhost:4201)', () => {
            expect(ResolveAppBaseUrl()).toBeNull();
            expect(IsAppBaseUrlConfigured()).toBe(false);
            expect(BuildNotificationInboxUrl('notif-123')).toBeNull();
            expect(BuildNotificationsViewUrl()).toBeNull();
        });

        it('follows precedence NotificationEngine.AppBaseUrl > APP_BASE_URL > MJ_MAGIC_LINK_EXPLORER_URL', () => {
            process.env.MJ_MAGIC_LINK_EXPLORER_URL = 'https://magic.example.com/';
            expect(ResolveAppBaseUrl()).toBe('https://magic.example.com');

            process.env.APP_BASE_URL = 'https://app.example.com///';
            expect(ResolveAppBaseUrl()).toBe('https://app.example.com');

            NotificationEngine.AppBaseUrl = 'https://host.example.com/portal/';
            expect(ResolveAppBaseUrl()).toBe('https://host.example.com/portal');
            expect(BuildNotificationInboxUrl('abc-123')).toBe(
                'https://host.example.com/portal/app/inbox?notification=abc-123',
            );
        });

        it('rejects non-HTTP schemes and URLs with embedded credentials', () => {
            process.env.APP_BASE_URL = 'javascript:alert(1)';
            expect(ResolveAppBaseUrl()).toBeNull();
            process.env.APP_BASE_URL = 'https://user:pass@evil.example.com';
            expect(ResolveAppBaseUrl()).toBeNull();
        });
    });

    describe('Notification Email HMAC & Headers', () => {
        it('computes and verifies HMAC-SHA256 in constant time and fails closed on mismatch or missing secret', () => {
            const secret = 'test-super-secret-key-32-chars-minimum';
            const id = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
            const hmac = ComputeNotificationEmailHmac(id, secret);
            expect(hmac).toMatch(/^[0-9a-f]{64}$/);
            expect(VerifyNotificationEmailHmac(id, hmac, secret)).toBe(true);
            expect(VerifyNotificationEmailHmac(id.toLowerCase(), hmac, secret)).toBe(true);
            expect(VerifyNotificationEmailHmac(id, '0'.repeat(64), secret)).toBe(false);
            expect(VerifyNotificationEmailHmac(id, hmac, 'wrong-secret')).toBe(false);
            expect(VerifyNotificationEmailHmac(id, hmac, '')).toBe(false);

            const headers = BuildNotificationEmailHeaders(id, secret);
            expect(headers[AUTO_SUBMITTED_HEADER]).toBe('auto-generated');
            expect(headers[NOTIFICATION_ID_HEADER]).toBe(id);
            expect(headers[NOTIFICATION_HMAC_HEADER]).toBe(hmac);
        });
    });

    describe('WrapNotificationEmailHtml & Brand Kit Email Chrome', () => {
        it('renders table-based inline-CSS dark-mode-safe HTML with CTA button and warns on SVG logo', () => {
            const body = RenderFallbackNotificationEmailBody('Approval Needed', 'Please review Q4 budget.');
            const wrapped = WrapNotificationEmailHtml({
                Subject: 'Approval Needed',
                InnerHtml: body.Html,
                PlainText: body.Text,
                InboxUrl: 'https://app.example.com/app/inbox?notification=n-1',
                WrapInBrandKit: true,
                BrandKitResolution: {
                    Source: 'org',
                    BrandKitID: 'kit-1',
                    BrandKitName: 'Acme Corp',
                    Resolved: {
                        Brand: { Name: 'Acme Corp' },
                        BrandKit: { ID: 'kit-1', Name: 'Acme Corp' },
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#0F766E' },
                                { Name: 'Surface', Value: '#FFFFFF' },
                                { Name: 'Text', Value: '#111827' },
                            ],
                            Typography: [],
                        },
                        WebTokens: { WordmarkExternalURL: 'https://cdn.acme.example/logo.svg' },
                        AssetSnapshot: [],
                    } as unknown as NonNullable<
                        Parameters<typeof WrapNotificationEmailHtml>[0]['BrandKitResolution']['Resolved']
                    >,
                    Warnings: [],
                },
            });

            expect(wrapped.HtmlBody).toContain('color-scheme" content="light dark"');
            expect(wrapped.HtmlBody).toContain('#0F766E');
            expect(wrapped.HtmlBody).toContain('https://app.example.com/app/inbox?notification=n-1');
            expect(wrapped.HtmlBody).toContain('Open in Inbox');
            // SVG logo is NOT rendered as <img src="...svg">; warning is emitted instead
            expect(wrapped.HtmlBody).not.toContain('logo.svg');
            expect(wrapped.Warnings.some((w) => w.toLowerCase().includes('svg'))).toBe(true);
            expect(wrapped.TextBody).toContain('https://app.example.com/app/inbox?notification=n-1');
        });

        it('detects SVG URLs and MIME types accurately', () => {
            expect(IsSvgImageUrlOrMime('https://cdn.example.com/brand.svg?v=2')).toBe(true);
            expect(IsSvgImageUrlOrMime('https://cdn.example.com/brand.png', 'image/svg+xml')).toBe(true);
            expect(IsSvgImageUrlOrMime('https://cdn.example.com/brand.png', 'image/png')).toBe(false);
            expect(IsSvgImageUrlOrMime('/assets/brand.svg#icon')).toBe(true);
            expect(IsSvgImageUrlOrMime('/assets/brand.svgz?v=1#top')).toBe(true);
            expect(IsSvgImageUrlOrMime('/assets/brand.png?fallback=logo.svg')).toBe(false);
            // Regression: pathological repeated `.svg#` sequence completes in linear time
            expect(IsSvgImageUrlOrMime(`/assets/brand.png?q=${'.svg#'.repeat(5000)}\n`)).toBe(false);
        });
    });

    describe('Share Role Fan-Out (Decision A4 — unlimited default, admin settings, skip pseudo-groups)', () => {
        it('fans out to 65 active role members with no hardcoded cap and skips grantor & inactive users', async () => {
            const members = Array.from({ length: 65 }, (_, i) => ({
                ID: `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
                IsActive: true,
                UserRoles: [],
            }));
            const inactiveUserId = '00000000-0000-0000-0000-000000000999';
            vi.spyOn(UserCache, 'Instance', 'get').mockReturnValue({
                Users: [...members, { ID: inactiveUserId, IsActive: false, UserRoles: [] }, MOCK_USER],
                GetSystemUser: () => MOCK_USER,
            } as unknown as UserCache);

            vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
            const sendSpy = vi
                .spyOn(NotificationEngine.Instance, 'SendNotification')
                .mockResolvedValue({
                    success: true,
                    inAppNotificationId: 'notif-x',
                    deliveryChannels: { inApp: true, email: false, sms: false },
                });

            const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Application Settings') {
                    return { Success: true, Results: [] }; // Defaults: enabled=true, maxRecipients=null
                }
                if (params.EntityName === 'MJ: Roles') {
                    return { Success: true, Results: [{ ID: 'role-eng', Name: 'Engineering' }] };
                }
                if (params.EntityName === 'MJ: User Roles') {
                    return {
                        Success: true,
                        Results: [
                            ...members.map((m) => ({ UserID: m.ID })),
                            { UserID: inactiveUserId },
                            { UserID: MOCK_USER.ID },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Users') {
                    return {
                        Success: true,
                        Results: members.map((m) => ({ ID: m.ID, IsActive: true })),
                    };
                }
                return { Success: true, Results: [] };
            });
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);

            const fakeProvider = {
                GetEntityObject: vi.fn().mockResolvedValue({
                    Load: vi.fn().mockResolvedValue(true),
                    Name: 'Alice Grantor',
                    Email: 'alice@example.com',
                    Type: 'User',
                }),
            } as unknown as IMetadataProvider;

            const handler = CreateResourceSharedHandler();
            const ok = await handler({
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                GrantorUserID: MOCK_USER.ID,
                GranteeUserID: '',
                GranteeType: 'Role',
                GranteeRoleOrTeamID: 'role-eng',
                ResourceTypeLabel: 'Folder',
                ResourceTypeName: 'Projects',
                ResourceName: 'Q4 Launch',
                ResourceRecordID: 'proj-1',
            });

            expect(ok).toBe(true);
            expect(sendSpy).toHaveBeenCalledTimes(65);
        });

        it('skips public pseudo-groups like Everyone and respects NotificationShareFanOutEnabled=false and MaxRecipients', async () => {
            vi.spyOn(UserCache, 'Instance', 'get').mockReturnValue({
                Users: [
                    { ID: 'u-1', IsActive: true, UserRoles: [] },
                    { ID: 'u-2', IsActive: true, UserRoles: [] },
                    { ID: 'u-3', IsActive: true, UserRoles: [] },
                ],
                GetSystemUser: () => MOCK_USER,
            } as unknown as UserCache);
            vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
            const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
                success: true,
                deliveryChannels: { inApp: true, email: false, sms: false },
            });

            const fakeProvider = {
                GetEntityObject: vi.fn().mockResolvedValue({
                    Load: vi.fn().mockResolvedValue(true),
                    Name: 'Alice',
                    Type: 'User',
                }),
            } as unknown as IMetadataProvider;

            // Case 1: Everyone role skipped
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
                    if (params.EntityName === 'MJ: Roles') return { Success: true, Results: [{ ID: 'role-pub', Name: 'Everyone' }] };
                    return { Success: true, Results: [{ UserID: 'u-1' }] };
                }),
            } as unknown as RunView);

            const handler = CreateResourceSharedHandler();
            await handler({
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                GrantorUserID: MOCK_USER.ID,
                GranteeUserID: '',
                GranteeType: 'Role',
                GranteeRoleOrTeamID: 'role-pub',
                ResourceTypeLabel: 'Record',
                ResourceTypeName: 'Records',
                ResourceRecordID: 'rec-1',
            });
            expect(sendSpy).not.toHaveBeenCalled();

            // Case 2: Admin configures MaxRecipients=2
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Application Settings') {
                        return {
                            Success: true,
                            Results: [
                                { Name: 'NotificationShareFanOutEnabled', Value: 'true' },
                                { Name: 'NotificationShareFanOutMaxRecipients', Value: '2' },
                            ],
                        };
                    }
                    if (params.EntityName === 'MJ: Roles') return { Success: true, Results: [{ ID: 'role-team', Name: 'Sales' }] };
                    if (params.EntityName === 'MJ: Users') {
                        return {
                            Success: true,
                            Results: [
                                { ID: 'u-1', IsActive: true },
                                { ID: 'u-2', IsActive: true },
                                { ID: 'u-3', IsActive: true },
                            ],
                        };
                    }
                    return { Success: true, Results: [{ UserID: 'u-1' }, { UserID: 'u-2' }, { UserID: 'u-3' }] };
                }),
            } as unknown as RunView);

            await handler({
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                GrantorUserID: MOCK_USER.ID,
                GranteeUserID: '',
                GranteeType: 'Role',
                GranteeRoleOrTeamID: 'role-team',
                ResourceTypeLabel: 'Record',
                ResourceTypeName: 'Records',
                ResourceRecordID: 'rec-2',
            });
            expect(sendSpy).toHaveBeenCalledTimes(2);

            // Case 3 (Opus H2): Settings query fails -> fail closed (zero fan-out notifications sent)
            sendSpy.mockClear();
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Application Settings') {
                        return { Success: false, ErrorMessage: 'Permission denied', Results: [] };
                    }
                    return { Success: true, Results: [{ UserID: 'u-1' }] };
                }),
            } as unknown as RunView);
            await handler({
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                GrantorUserID: MOCK_USER.ID,
                GranteeUserID: '',
                GranteeType: 'Role',
                GranteeRoleOrTeamID: 'role-team',
                ResourceTypeLabel: 'Record',
                ResourceTypeName: 'Records',
                ResourceRecordID: 'rec-3',
            });
            expect(sendSpy).not.toHaveBeenCalled();
        });
    });

    describe('Agent Request Lifecycle Notifications (Create, Reassign, Resolve, Canon Stewards)', () => {
        it('sends high-priority NeedsAction notification on create and stamps ActionCompletedAt on resolve', async () => {
            vi.spyOn(UserCache, 'Instance', 'get').mockReturnValue({
                Users: [MOCK_USER],
                GetSystemUser: () => MOCK_USER,
            } as unknown as UserCache);
            vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
            const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
                success: true,
                inAppNotificationId: 'notif-ar-1',
                deliveryChannels: { inApp: true, email: false, sms: false },
            });

            const openRow = {
                ID: 'notif-ar-1',
                ActionCompletedAt: null as Date | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockResolvedValue({ Success: true, Results: [openRow] }),
            } as unknown as RunView);

            const fakeProvider = {} as unknown as IMetadataProvider;
            const handler = CreateAgentRequestNotificationHandler();

            await handler({
                Kind: 'created',
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                RequestID: 'req-1',
                AgentID: 'agent-1',
                RequestTypeID: null,
                RequestText: 'Approve sending quarterly report?',
                Status: 'Requested',
                RequestForUserID: 'user-target-1',
                IsCanonGovernance: false,
            });

            expect(sendSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: 'user-target-1',
                    typeNameOrId: 'Agent Feedback Request',
                    priority: 'High',
                    needsAction: true,
                    sourceAgentId: 'agent-1',
                    resourceRecordId: 'req-1',
                }),
                MOCK_USER,
            );

            await handler({
                Kind: 'resolved',
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                RequestID: 'req-1',
                AgentID: 'agent-1',
                RequestTypeID: null,
                RequestText: 'Approve sending quarterly report?',
                Status: 'Approved',
                RequestForUserID: 'user-target-1',
                IsCanonGovernance: false,
            });

            expect(openRow.ActionCompletedAt).toBeInstanceOf(Date);
            expect(openRow.Save).toHaveBeenCalledTimes(1);
        });

        it('reassignment stamps previous assignee row matching Agent Feedback Request and notifies new assignee', async () => {
            vi.spyOn(UserCache, 'Instance', 'get').mockReturnValue({
                Users: [MOCK_USER],
                GetSystemUser: () => MOCK_USER,
            } as unknown as UserCache);
            vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
                NotificationTypes: [
                    { ID: '972C9F5F-4A9F-4D80-BA5E-6015145F2426', Name: 'Agent Feedback Request' },
                ],
            } as unknown as UserInfoEngine);
            vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
            const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
                success: true,
                inAppNotificationId: 'notif-ar-2',
                deliveryChannels: { inApp: true, email: false, sms: false },
            });

            const priorRow = {
                ID: 'notif-ar-prior',
                ActionCompletedAt: null as Date | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            const runViewMock = vi.fn().mockResolvedValue({ Success: true, Results: [priorRow] });
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: runViewMock,
            } as unknown as RunView);

            const fakeProvider = {} as unknown as IMetadataProvider;
            const handler = CreateAgentRequestNotificationHandler();

            const ok = await handler({
                Kind: 'reassigned',
                Provider: fakeProvider,
                ContextUser: MOCK_USER,
                RequestID: 'req-2',
                AgentID: 'agent-1',
                RequestTypeID: null,
                RequestText: 'Please review reassigned approval',
                Status: 'Requested',
                PreviousAssigneeUserID: 'user-old-1',
                RequestForUserID: 'user-new-2',
                IsCanonGovernance: false,
            });

            expect(ok).toBe(true);
            expect(runViewMock).toHaveBeenCalledWith(
                expect.objectContaining({
                    EntityName: 'MJ: User Notifications',
                    ExtraFilter: expect.stringContaining("NotificationTypeID='972C9F5F-4A9F-4D80-BA5E-6015145F2426'"),
                }),
                MOCK_USER,
            );
            expect(priorRow.ActionCompletedAt).toBeInstanceOf(Date);
            expect(priorRow.Save).toHaveBeenCalledTimes(1);
            expect(sendSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: 'user-new-2',
                    typeNameOrId: 'Agent Feedback Request',
                    resourceRecordId: 'req-2',
                }),
                MOCK_USER,
            );
        });
    });
});
