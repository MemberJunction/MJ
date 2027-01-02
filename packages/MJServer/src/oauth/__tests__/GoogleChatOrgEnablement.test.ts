import { describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION } from '@memberjunction/core-entities';
import { ExecuteSetInboxChannelTypeEnabledForOrgFlow } from '../connectedAccountOperations.js';
import type { ConnectedAccountTypeDescriptor } from '../connectedAccountCatalog.js';
import type { IUserConnectedAccountOAuthStore } from '../UserConnectedAccountOAuthStore.js';

const GOOGLE_TYPE_ID = '152F51CD-B915-4F9A-8294-38B677A2BCBD';
const GOOGLE_CHAT_CHANNEL_TYPE_ID = '843A7F09-9048-4042-8C0C-C3691E73B71E';

const GOOGLE_TYPE: ConnectedAccountTypeDescriptor = {
    ID: GOOGLE_TYPE_ID,
    Name: 'Google',
    Code: 'google',
    Category: 'Productivity',
    Description: 'Google Workspace and Gmail',
    IconClass: 'fa-brands fa-google',
    LogoURL: null,
    AuthFlow: 'OAuth2 PKCE',
    OAuthConfig: null,
    FieldSchema: null,
    OrgAppCredentialID: null,
    AllowMultiplePerUser: true,
    IsEnabledForOrg: true,
    Status: 'Active',
};

function makeUser(type: 'Owner' | 'User', roleNames: string[] = []): UserInfo {
    return {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'Test User',
        Email: 'test@meridian.example',
        Type: type,
        UserRoles: roleNames.map((Role) => ({ Role })),
    } as unknown as UserInfo;
}

function makeStore(overrides?: Partial<IUserConnectedAccountOAuthStore>): IUserConnectedAccountOAuthStore {
    return {
        ListAccountTypes: vi.fn(async () => [GOOGLE_TYPE]),
        ResolveAccountType: vi.fn(async (code: string) => (code.toLowerCase() === 'google' ? GOOGLE_TYPE : null)),
        ResolveCredentialAppConfig: vi.fn(async () => null),
        UpsertConnectedAccountAndToken: vi.fn(async () => ({ ConnectedAccountId: 'acc-1' })),
        DisconnectUserAccount: vi.fn(async () => ({ DisconnectedCount: 0, PurgedTokenCount: 0 })),
        SetInboxChannelTypeEnabledForOrg: vi.fn(async (_accountTypeId, channelTypeId, enabled) => ({
            ChannelTypeId: channelTypeId,
            Name: 'GoogleChat',
            DisplayName: 'Google Chat',
            DriverClass: 'GoogleChat',
            IsActive: enabled,
        })),
        ...overrides,
    };
}

describe('Org-Level Google Chat Channel Enablement Flow', () => {
    it('allows an organization Owner to toggle Google Chat ON and OFF at the org level', async () => {
        const store = makeStore();
        const owner = makeUser('Owner');

        const enabledRes = await ExecuteSetInboxChannelTypeEnabledForOrgFlow({
            Store: store,
            RawTypeCode: 'google',
            ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
            User: owner,
            Enabled: true,
        });
        expect(enabledRes).toEqual({
            TypeId: GOOGLE_TYPE_ID,
            TypeCode: 'google',
            ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
            Name: 'GoogleChat',
            DisplayName: 'Google Chat',
            DriverClass: 'GoogleChat',
            IsActive: true,
        });
        expect(store.SetInboxChannelTypeEnabledForOrg).toHaveBeenCalledWith(
            GOOGLE_TYPE_ID,
            GOOGLE_CHAT_CHANNEL_TYPE_ID,
            true
        );

        const disabledRes = await ExecuteSetInboxChannelTypeEnabledForOrgFlow({
            Store: store,
            RawTypeCode: 'google',
            ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
            User: owner,
            Enabled: false,
        });
        expect(disabledRes.IsActive).toBe(false);
    });

    it('rejects regular users without Owner or Organization Connectors authorization with HTTP 403', async () => {
        const store = makeStore();
        const regularUser = makeUser('User', ['UI']);

        await expect(
            ExecuteSetInboxChannelTypeEnabledForOrgFlow({
                Store: store,
                RawTypeCode: 'google',
                ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
                User: regularUser,
                Enabled: true,
                AuthorizationMetadata: { Authorizations: [] },
            })
        ).rejects.toMatchObject({ HttpStatus: 403, ErrorCode: 'forbidden' });
        expect(store.SetInboxChannelTypeEnabledForOrg).not.toHaveBeenCalled();
    });

    it('allows a non-Owner user holding the Organization Connectors authorization', async () => {
        const store = makeStore();
        const delegatedAdmin = makeUser('User', ['ConnectorAdmin']);
        const authMetadata = {
            Authorizations: [
                {
                    Name: CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
                    IsActive: true,
                    UserCanExecute: () => true,
                },
            ],
        };

        const res = await ExecuteSetInboxChannelTypeEnabledForOrgFlow({
            Store: store,
            RawTypeCode: 'google',
            ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
            User: delegatedAdmin,
            Enabled: true,
            AuthorizationMetadata: authMetadata,
        });
        expect(res.IsActive).toBe(true);
    });

    it('rejects unknown connected account type codes with HTTP 404', async () => {
        const store = makeStore();
        await expect(
            ExecuteSetInboxChannelTypeEnabledForOrgFlow({
                Store: store,
                RawTypeCode: 'unknown-provider',
                ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
                User: makeUser('Owner'),
                Enabled: true,
            })
        ).rejects.toMatchObject({ HttpStatus: 404, ErrorCode: 'unsupported_type' });
    });
});
