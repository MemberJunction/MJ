import express, { type NextFunction, type Request, type Response } from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ExecuteSetInboxChannelTypeEnabledForOrgFlow } from '../connectedAccountOperations.js';
import {
    CONNECTED_ACCOUNT_PROVIDER_CATALOG,
    type ConnectedAccountTypeDescriptor,
} from '../connectedAccountCatalog.js';
import { ResolveIncrementalOAuthScopes } from '../UserConnectedAccountOAuthHelpers.js';
import { CreateUserConnectedAccountOAuthRouters } from '../UserConnectedAccountOAuthRoutes.js';
import { UserConnectedAccountOAuthService } from '../UserConnectedAccountOAuthService.js';
import {
    DefaultUserConnectedAccountOAuthStore,
    OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER,
    type IUserConnectedAccountOAuthStore,
} from '../UserConnectedAccountOAuthStore.js';

const GOOGLE_TYPE_ID = '152F51CD-B915-4F9A-8294-38B677A2BCBD';
const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const GOOGLE_CHAT_CHANNEL_TYPE_ID = '843A7F09-9048-4042-8C0C-C3691E73B71E';
const GMAIL_CHANNEL_TYPE_ID = 'C260BFB6-136E-483A-AB12-48CEDFC22B3F';
const TEAMS_CHANNEL_TYPE_ID = 'F08096DE-3867-47A1-A9B4-9BE36850D729';
const TEST_HMAC_SECRET = 'google-chat-org-enablement-test-secret-32-chars-minimum';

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
    return new UserInfo(undefined, {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'Test User',
        Email: 'test@meridian.example',
        Type: type,
        UserRoles: roleNames.map((Role) => ({
            UserID: '11111111-1111-4111-8111-111111111111',
            Role,
        })),
    });
}

function makeMockStore(overrides?: Partial<IUserConnectedAccountOAuthStore>): IUserConnectedAccountOAuthStore {
    return {
        ListAccountTypes: vi.fn(async () => [GOOGLE_TYPE]),
        ResolveAccountType: vi.fn(async (code: string) => (code.toLowerCase() === 'google' ? GOOGLE_TYPE : null)),
        ResolveCredentialAppConfig: vi.fn(async () => null),
        UpsertConnectedAccountAndToken: vi.fn(async () => ({ ConnectedAccountId: 'acc-1' })),
        DisconnectUserAccount: vi.fn(async () => ({ DisconnectedCount: 0, PurgedTokenCount: 0 })),
        GetOptInInboxChannelOrgSettings: vi.fn(async () => ({ GoogleChat: false })),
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

interface InMemorySettingRow {
    ID: string;
    ApplicationID: string | null;
    Name: string;
    Value: string;
    Comments: string | null;
}

function createInMemoryStoreMetadataProvider(options?: { SaveSettingFails?: boolean }) {
    const channelTypes = new Map<
        string,
        {
            ID: string;
            Name: string;
            DisplayName: string;
            DriverClass: string;
            UserConnectedAccountTypeID: string | null;
            IsActive: boolean;
        }
    >([
        [
            GOOGLE_CHAT_CHANNEL_TYPE_ID.toLowerCase(),
            {
                ID: GOOGLE_CHAT_CHANNEL_TYPE_ID,
                Name: 'GoogleChat',
                DisplayName: 'Google Chat',
                DriverClass: 'GoogleChat',
                UserConnectedAccountTypeID: GOOGLE_TYPE_ID,
                IsActive: true,
            },
        ],
        [
            GMAIL_CHANNEL_TYPE_ID.toLowerCase(),
            {
                ID: GMAIL_CHANNEL_TYPE_ID,
                Name: 'GmailOAuth',
                DisplayName: 'Gmail',
                DriverClass: 'GmailOAuth',
                UserConnectedAccountTypeID: GOOGLE_TYPE_ID,
                IsActive: true,
            },
        ],
        [
            TEAMS_CHANNEL_TYPE_ID.toLowerCase(),
            {
                ID: TEAMS_CHANNEL_TYPE_ID,
                Name: 'TeamsDelegatedChannels',
                DisplayName: 'Teams Channels',
                DriverClass: 'TeamsDelegatedChannels',
                UserConnectedAccountTypeID: M365_TYPE_ID,
                IsActive: true,
            },
        ],
    ]);

    const appSettings: InMemorySettingRow[] = [];
    let settingSeq = 0;

    const makeChannelEntity = () => {
        const entity: Record<string, unknown> = {
            ID: '',
            Name: '',
            DisplayName: '',
            DriverClass: '',
            UserConnectedAccountTypeID: null,
            IsActive: true,
            Load: async (id: string) => {
                const row = channelTypes.get(id.toLowerCase());
                if (!row) return false;
                Object.assign(entity, row);
                return true;
            },
            Save: vi.fn(async () => true),
        };
        return entity;
    };

    const makeSettingEntity = (existing?: InMemorySettingRow) => {
        const entity: Record<string, unknown> = {
            ID: existing?.ID ?? '',
            ApplicationID: existing?.ApplicationID ?? null,
            Name: existing?.Name ?? '',
            Value: existing?.Value ?? '',
            Comments: existing?.Comments ?? null,
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
                if (options?.SaveSettingFails) {
                    entity['LatestResult'] = { CompleteMessage: 'DB write blocked by test' };
                    return false;
                }
                if (!entity['ID']) {
                    settingSeq += 1;
                    entity['ID'] = `77777777-0000-4000-8000-${String(settingSeq).padStart(12, '0')}`;
                }
                const savedRow: InMemorySettingRow = {
                    ID: String(entity['ID']),
                    ApplicationID: entity['ApplicationID'] ? String(entity['ApplicationID']) : null,
                    Name: String(entity['Name']),
                    Value: String(entity['Value']),
                    Comments: entity['Comments'] ? String(entity['Comments']) : null,
                };
                const idx = appSettings.findIndex(
                    (r) => r.ApplicationID === savedRow.ApplicationID && r.Name.toLowerCase() === savedRow.Name.toLowerCase()
                );
                if (idx >= 0) appSettings[idx] = savedRow;
                else appSettings.push(savedRow);
                return true;
            },
        };
        return entity;
    };

    const provider = {
        CurrentUser: makeUser('Owner'),
        Entities: [],
        EntityByName: (name: string) => {
            if (name === 'MJ: Inbox Channel Types' || name === 'MJ: Application Settings') {
                return { ID: `entity-${name}`, Name: name };
            }
            return undefined;
        },
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Inbox Channel Types') return makeChannelEntity();
            if (entityName === 'MJ: Application Settings') return makeSettingEntity();
            throw new Error(`Unexpected entity requested: ${entityName}`);
        }),
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
            if (params.EntityName === 'MJ: Application Settings') {
                const filter = params.ExtraFilter ?? '';
                const matched = appSettings.filter((row) => {
                    if (filter.includes('ApplicationID IS NULL') && row.ApplicationID !== null) return false;
                    return filter.toLowerCase().includes(row.Name.toLowerCase());
                });
                if (params.ResultType === 'entity_object') {
                    return { Success: true, Results: matched.map((r) => makeSettingEntity(r)) };
                }
                return { Success: true, Results: matched.map((r) => ({ Name: r.Name, Value: r.Value })) };
            }
            return { Success: true, Results: [] };
        }),
    } as unknown as IMetadataProvider;

    return { provider, channelTypes, appSettings };
}

async function startRouteTestServer(params: {
    Store: IUserConnectedAccountOAuthStore;
    SessionUser: UserInfo | null;
}) {
    const service = new UserConnectedAccountOAuthService({
        Store: params.Store,
        HmacSecret: TEST_HMAC_SECRET,
    });
    const routers = CreateUserConnectedAccountOAuthRouters({
        Service: service,
        AllowedFrontendOrigins: ['http://localhost:4201'],
    });
    const app = express();
    app.use(express.json());
    app.use((req: Request, _res: Response, next: NextFunction) => {
        if (params.SessionUser) {
            (req as Request & { mjUser?: UserInfo }).mjUser = params.SessionUser;
        }
        next();
    });
    app.use('/oauth/connected-accounts', routers.AuthenticatedRouter);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    return {
        BaseUrl: `http://127.0.0.1:${addr.port}`,
        Close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

describe('Org-Level Google Chat Channel Enablement & OAuth Scopes', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('allows an organization Owner to toggle Google Chat ON and OFF and passes acting User.ID', async () => {
        const store = makeMockStore();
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
            true,
            owner.ID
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
        const store = makeMockStore();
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
        const store = makeMockStore();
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

    it('persists org opt-in strictly to MJ: Application Settings (immune to metadata sync) and rejects non-opt-in/mismatched/missing channels', async () => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(makeUser('Owner'));
        const { provider, appSettings } = createInMemoryStoreMetadataProvider();
        const store = new DefaultUserConnectedAccountOAuthStore(provider);

        // Fail-closed default when setting row does not exist
        expect(await store.GetOptInInboxChannelOrgSettings()).toEqual({ GoogleChat: false });

        // Enable GoogleChat -> writes global MJ: Application Settings row with actor ID in Comments
        const enabled = await store.SetInboxChannelTypeEnabledForOrg(
            GOOGLE_TYPE_ID,
            GOOGLE_CHAT_CHANNEL_TYPE_ID,
            true,
            'admin-user-99'
        );
        expect(enabled).toMatchObject({
            ChannelTypeId: GOOGLE_CHAT_CHANNEL_TYPE_ID,
            DriverClass: 'GoogleChat',
            IsActive: true,
        });
        expect(appSettings).toHaveLength(1);
        expect(appSettings[0]).toMatchObject({
            ApplicationID: null,
            Name: OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER['GoogleChat'],
            Value: 'true',
        });
        expect(appSettings[0]!.Comments).toContain('admin-user-99');
        expect(await store.GetOptInInboxChannelOrgSettings()).toEqual({ GoogleChat: true });

        // Disable updates existing row in place
        const disabled = await store.SetInboxChannelTypeEnabledForOrg(
            GOOGLE_TYPE_ID,
            GOOGLE_CHAT_CHANNEL_TYPE_ID,
            false,
            'admin-user-99'
        );
        expect(disabled.IsActive).toBe(false);
        expect(appSettings).toHaveLength(1);
        expect(appSettings[0]!.Value).toBe('false');
        expect(await store.GetOptInInboxChannelOrgSettings()).toEqual({ GoogleChat: false });

        // Non-opt-in channel (Gmail) is rejected with 400 channel_not_opt_in
        await expect(
            store.SetInboxChannelTypeEnabledForOrg(GOOGLE_TYPE_ID, GMAIL_CHANNEL_TYPE_ID, false)
        ).rejects.toMatchObject({ HttpStatus: 400, ErrorCode: 'channel_not_opt_in' });

        // Channel belonging to another connected account type is rejected with 400 channel_type_mismatch
        await expect(
            store.SetInboxChannelTypeEnabledForOrg(GOOGLE_TYPE_ID, TEAMS_CHANNEL_TYPE_ID, true)
        ).rejects.toMatchObject({ HttpStatus: 400, ErrorCode: 'channel_type_mismatch' });

        // Unknown channel UUID returns 404
        await expect(
            store.SetInboxChannelTypeEnabledForOrg(
                GOOGLE_TYPE_ID,
                '99999999-9999-4999-8999-999999999999',
                true
            )
        ).rejects.toMatchObject({ HttpStatus: 404, ErrorCode: 'unsupported_channel_type' });

        // Malformed UUID returns 400
        await expect(
            store.SetInboxChannelTypeEnabledForOrg(GOOGLE_TYPE_ID, 'not-a-uuid', true)
        ).rejects.toMatchObject({ HttpStatus: 400, ErrorCode: 'invalid_request' });

        // Save failure surfaces LatestResult message
        const failingCtx = createInMemoryStoreMetadataProvider({ SaveSettingFails: true });
        const failingStore = new DefaultUserConnectedAccountOAuthStore(failingCtx.provider);
        await expect(
            failingStore.SetInboxChannelTypeEnabledForOrg(GOOGLE_TYPE_ID, GOOGLE_CHAT_CHANNEL_TYPE_ID, true)
        ).rejects.toThrow(/DB write blocked by test/i);
    });

    it('enforces session auth, UUID/boolean validation, and Owner gating on the Express HTTP routes', async () => {
        // 1. Unauthenticated caller -> 401
        const unauthServer = await startRouteTestServer({ Store: makeMockStore(), SessionUser: null });
        try {
            const resp = await fetch(
                `${unauthServer.BaseUrl}/oauth/connected-accounts/google/inbox-channels/${GOOGLE_CHAT_CHANNEL_TYPE_ID}/org-enabled`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: true }),
                }
            );
            expect(resp.status).toBe(401);
        } finally {
            await unauthServer.Close();
        }

        // 2. Non-admin user -> 403
        const userServer = await startRouteTestServer({
            Store: makeMockStore({ GetAuthorizationMetadata: () => ({ Authorizations: [] }) }),
            SessionUser: makeUser('User', ['UI']),
        });
        try {
            const resp = await fetch(
                `${userServer.BaseUrl}/oauth/connected-accounts/google/inbox-channels/${GOOGLE_CHAT_CHANNEL_TYPE_ID}/org-enabled`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: true }),
                }
            );
            expect(resp.status).toBe(403);
        } finally {
            await userServer.Close();
        }

        // 3. Owner: invalid UUID -> 400, non-boolean enabled -> 400, valid -> 200, GET /providers includes inboxChannelOrgEnabled
        const store = makeMockStore({
            GetOptInInboxChannelOrgSettings: vi.fn(async () => ({ GoogleChat: true })),
        });
        const ownerServer = await startRouteTestServer({ Store: store, SessionUser: makeUser('Owner') });
        try {
            const badUuid = await fetch(
                `${ownerServer.BaseUrl}/oauth/connected-accounts/google/inbox-channels/not-a-uuid/org-enabled`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: true }),
                }
            );
            expect(badUuid.status).toBe(400);

            const badBody = await fetch(
                `${ownerServer.BaseUrl}/oauth/connected-accounts/google/inbox-channels/${GOOGLE_CHAT_CHANNEL_TYPE_ID}/org-enabled`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: 'yes' }),
                }
            );
            expect(badBody.status).toBe(400);

            const ok = await fetch(
                `${ownerServer.BaseUrl}/oauth/connected-accounts/google/inbox-channels/${GOOGLE_CHAT_CHANNEL_TYPE_ID}/org-enabled`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: true }),
                }
            );
            expect(ok.status).toBe(200);
            const okBody = (await ok.json()) as { success: boolean; isActive: boolean; driverClass: string };
            expect(okBody).toMatchObject({ success: true, isActive: true, driverClass: 'GoogleChat' });

            const providersResp = await fetch(`${ownerServer.BaseUrl}/oauth/connected-accounts/providers`);
            expect(providersResp.status).toBe(200);
            const providersBody = (await providersResp.json()) as {
                inboxChannelOrgEnabled?: Record<string, boolean>;
            };
            expect(providersBody.inboxChannelOrgEnabled).toEqual({ GoogleChat: true });
        } finally {
            await ownerServer.Close();
        }
    });

    it('includes all required Google Chat scopes in the fallback catalog and OAuth scope allowlist', () => {
        const googleCatalog = CONNECTED_ACCOUNT_PROVIDER_CATALOG.find((p) => p.Slug === 'google');
        expect(googleCatalog).toBeDefined();
        expect(googleCatalog!.AvailableScopes).toContain('https://www.googleapis.com/auth/chat.spaces.readonly');
        expect(googleCatalog!.AvailableScopes).toContain('https://www.googleapis.com/auth/chat.messages');
        expect(googleCatalog!.AvailableScopes).toContain('https://www.googleapis.com/auth/chat.messages.create');
        expect(googleCatalog!.AvailableScopes).toContain('https://www.googleapis.com/auth/chat.messages.reactions');
        expect(googleCatalog!.AvailableScopes).toContain('https://www.googleapis.com/auth/chat.memberships.readonly');

        const resolved = ResolveIncrementalOAuthScopes({
            TypeCode: 'google',
            DefaultScopes: googleCatalog!.DefaultScopes,
            RequestedScopes: [
                'https://www.googleapis.com/auth/chat.spaces.readonly',
                'https://www.googleapis.com/auth/chat.messages',
                'https://www.googleapis.com/auth/chat.messages.create',
                'https://www.googleapis.com/auth/chat.messages.reactions',
                'https://www.googleapis.com/auth/chat.memberships.readonly',
            ],
        });
        expect(resolved).toContain('https://www.googleapis.com/auth/chat.messages');
        expect(resolved).toContain('https://www.googleapis.com/auth/chat.messages.create');
        expect(resolved).toContain('https://www.googleapis.com/auth/chat.messages.reactions');
    });
});
