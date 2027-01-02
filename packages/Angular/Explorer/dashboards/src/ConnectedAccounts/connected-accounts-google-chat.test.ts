import { describe, expect, it, vi } from 'vitest';
import type { InboxChannelTypeLite } from '@memberjunction/connected-accounts-core';
import type { ConnectedAccountTypeCatalogItem } from './connected-accounts-helpers';
import { GroupAdminAccountTypeCards } from './connected-accounts-view-models';
import { FetchConnectedAccountProviders, SetInboxChannelTypeOrgEnabled } from './connected-accounts-api';

const GOOGLE_TYPE_ID = '152F51CD-B915-4F9A-8294-38B677A2BCBD';
const GMAIL_CHANNEL_ID = 'C260BFB6-136E-483A-AB12-48CEDFC22B3F';
const GCHAT_CHANNEL_ID = '843A7F09-9048-4042-8C0C-C3691E73B71E';

const GOOGLE_CATALOG_ITEM: ConnectedAccountTypeCatalogItem = {
    TypeId: GOOGLE_TYPE_ID,
    Name: 'Google',
    Code: 'google',
    Category: 'Productivity',
    Description: 'Google Workspace and Gmail',
    IconClass: 'fa-brands fa-google',
    LogoURL: null,
    AuthFlow: 'OAuth2 PKCE',
    AllowMultiplePerUser: true,
    EnabledForOrg: true,
    Configured: true,
    Available: true,
    PolicyAllowed: true,
    PolicyBlockedReason: null,
    ServerAvailabilityKnown: true,
    Status: 'Active',
    DefaultScopes: ['openid', 'email', 'profile'],
    AvailableScopes: [],
    FieldSchema: null,
    SetupHint: null,
};

const INBOX_CHANNEL_TYPES: InboxChannelTypeLite[] = [
    {
        ID: GMAIL_CHANNEL_ID,
        Name: 'GmailOAuth',
        DisplayName: 'Gmail',
        DriverClass: 'GmailOAuth',
        UserConnectedAccountTypeID: GOOGLE_TYPE_ID,
        IsActive: true,
    },
    {
        ID: GCHAT_CHANNEL_ID,
        Name: 'GoogleChat',
        DisplayName: 'Google Chat',
        DriverClass: 'GoogleChat',
        UserConnectedAccountTypeID: GOOGLE_TYPE_ID,
        IsActive: false,
    },
];

describe('Connected Accounts Admin Org Toggle for Google Chat', () => {
    it('attaches ONLY opt-in channels (GoogleChat, not Gmail) to the Google Organization Connector card', () => {
        const groups = GroupAdminAccountTypeCards([GOOGLE_CATALOG_ITEM], [], {
            SearchText: '',
            CategoryFilter: 'all',
            StatusFilter: 'all',
            InboxChannelTypes: INBOX_CHANNEL_TYPES,
        });
        expect(groups).toHaveLength(1);
        const googleCard = groups[0]!.Cards[0]!;
        expect(googleCard.Type.Code).toBe('google');
        expect(googleCard.InboxChannels.map((c) => ({ DriverClass: c.DriverClass, IsActive: c.IsActive }))).toEqual([
            { DriverClass: 'GoogleChat', IsActive: false },
        ]);
    });

    it('surfaces inboxChannelOrgEnabled from GET /oauth/connected-accounts/providers', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({
                    providers: [{ typeId: GOOGLE_TYPE_ID, code: 'google', enabledForOrg: true, available: true }],
                    inboxChannelOrgEnabled: { GoogleChat: true },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        );
        try {
            let capturedSettings: Record<string, boolean> = {};
            const map = await FetchConnectedAccountProviders(
                { BaseUrl: 'https://api.example.com', Token: 'jwt-token' },
                {
                    OnInboxChannelOrgSettings: (settings) => {
                        capturedSettings = settings;
                    },
                }
            );
            expect(map.Get(GOOGLE_TYPE_ID)?.code).toBe('google');
            expect(capturedSettings).toEqual({ GoogleChat: true });
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('calls POST /oauth/connected-accounts/:typeCode/inbox-channels/:channelTypeId/org-enabled cleanly', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({
                    success: true,
                    channelTypeId: GCHAT_CHANNEL_ID,
                    isActive: true,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        );
        try {
            const result = await SetInboxChannelTypeOrgEnabled(
                { BaseUrl: 'https://api.example.com', Token: 'jwt-token' },
                'google',
                GCHAT_CHANNEL_ID,
                'Google Chat',
                true
            );
            expect(result).toBe(true);
            expect(fetchSpy).toHaveBeenCalledWith(
                `https://api.example.com/oauth/connected-accounts/google/inbox-channels/${GCHAT_CHANNEL_ID}/org-enabled`,
                expect.objectContaining({
                    method: 'POST',
                    body: JSON.stringify({ enabled: true }),
                })
            );
        } finally {
            fetchSpy.mockRestore();
        }
    });
});
