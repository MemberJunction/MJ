import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    EntityPermissionType,
    GetDataHooks,
    GetServerSecurityPredicates,
    type IEntityDataProvider,
    type IMetadataProvider,
    type PreRunViewHook,
    type RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_IDS,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import * as mjCore from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    SERVER_MANAGED_TRANSCRIPT_FIELDS,
    type ServerManagedFieldState,
    ValidateTranscriptServerManagedFields,
} from '../custom/MJTranscriptEntityServer.server';
import {
    RegisterUserConnectedAccountBindingReadSecurityHook,
    ValidateUserConnectedAccountBindingMutation,
} from '../custom/MJUserConnectedAccountBindingEntityServer.server';
import {
    type ConnectedAccountFieldState,
    DisconnectUserConnectedAccounts,
    LoadConnectedAccountTokensForRevocation,
    MJUserConnectedAccountEntityServer,
    PurgeConnectedAccountTokens,
    RegisterConnectedAccountProviderRevoker,
    RegisterUserConnectedAccountReadSecurityHook,
    SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS,
    ValidateUserConnectedAccountClientMutation,
} from '../custom/MJUserConnectedAccountEntityServer.server';
import {
    IsConnectedAccountTokenAccessPermitted,
    MJUserConnectedAccountTokenEntityServer,
    RegisterUserConnectedAccountTokenReadSecurityHook,
} from '../custom/MJUserConnectedAccountTokenEntityServer.server';

const USER_A_ID = '11111111-1111-1111-1111-111111111111';
const USER_B_ID = '22222222-2222-2222-2222-222222222222';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

function makeUser(id: string, type: 'User' | 'Owner', roles: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id.slice(0, 8)}`,
        Email: `${id.slice(0, 8)}@example.test`,
        Type: type,
        UserRoles: roles.map((role, idx) => ({
            ID: `00000000-0000-0000-0000-00000000000${idx + 1}`,
            UserID: id,
            RoleID: `00000000-0000-0000-0000-00000000001${idx + 1}`,
            Role: role,
        })),
    });
}

function makeTranscriptStates(
    overrides?: Record<string, { value?: ServerManagedFieldState['Value']; dirty?: boolean }>
): ServerManagedFieldState[] {
    return SERVER_MANAGED_TRANSCRIPT_FIELDS.map(name => ({
        Name: name,
        Value: overrides?.[name]?.value ?? null,
        Dirty: overrides?.[name]?.dirty ?? false,
    }));
}

function makeAccountStates(
    overrides?: Record<string, { value?: ConnectedAccountFieldState['Value']; dirty?: boolean }>
): ConnectedAccountFieldState[] {
    return SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS.map(name => ({
        Name: name,
        Value: overrides?.[name]?.value ?? null,
        Dirty: overrides?.[name]?.dirty ?? false,
    }));
}

describe('MEETING_PROVIDER_IDS constants', () => {
    it('exports the fixed seeded UUIDs for Zoom, Microsoft Teams, and Google Meet', () => {
        expect(MEETING_PROVIDER_IDS.ZOOM).toBe('4F9E3C12-7A4D-4B8E-91C5-2E8A6D104F01');
        expect(MEETING_PROVIDER_IDS.MICROSOFT_TEAMS).toBe('8B2C5E41-3D9A-4F62-A7E1-5C4B9E207A02');
        expect(MEETING_PROVIDER_IDS.GOOGLE_MEET).toBe('D17A9B34-6E2F-4C18-8B53-9F1E4A308C03');
    });
});

describe('MJTranscriptEntityServer server-managed provider deduplication columns', () => {
    it('rejects non-System client setting MeetingProviderID or ExternalTranscriptKey on create', () => {
        const providerRefusal = ValidateTranscriptServerManagedFields({
            isSaved: false,
            isSystemUser: false,
            serverManagedFieldStates: makeTranscriptStates({
                MeetingProviderID: { value: MEETING_PROVIDER_IDS.ZOOM, dirty: true },
            }),
        });
        expect(providerRefusal).toContain('MeetingProviderID');

        const keyRefusal = ValidateTranscriptServerManagedFields({
            isSaved: false,
            isSystemUser: false,
            serverManagedFieldStates: makeTranscriptStates({
                ExternalTranscriptKey: { value: 'zoom:meeting:123', dirty: true },
            }),
        });
        expect(keyRefusal).toContain('ExternalTranscriptKey');
    });

    it('rejects non-System client mutating MeetingProviderID or ExternalTranscriptKey on update', () => {
        const keyRefusal = ValidateTranscriptServerManagedFields({
            isSaved: true,
            isSystemUser: false,
            serverManagedFieldStates: makeTranscriptStates({
                ExternalTranscriptKey: { value: 'forged-key', dirty: true },
            }),
        });
        expect(keyRefusal).toContain('ExternalTranscriptKey');
    });

    it('permits non-System client when neither server-managed field is set or dirty', () => {
        expect(
            ValidateTranscriptServerManagedFields({
                isSaved: false,
                isSystemUser: false,
                serverManagedFieldStates: makeTranscriptStates(),
            })
        ).toBeNull();
        expect(
            ValidateTranscriptServerManagedFields({
                isSaved: true,
                isSystemUser: false,
                serverManagedFieldStates: makeTranscriptStates(),
            })
        ).toBeNull();
    });

    it('permits System to set and update both fields', () => {
        expect(
            ValidateTranscriptServerManagedFields({
                isSaved: false,
                isSystemUser: true,
                serverManagedFieldStates: makeTranscriptStates({
                    MeetingProviderID: { value: MEETING_PROVIDER_IDS.MICROSOFT_TEAMS, dirty: true },
                    ExternalTranscriptKey: { value: 'teams:transcript:abc', dirty: true },
                }),
            })
        ).toBeNull();
    });
});

describe('MJUserConnectedAccountEntityServer mutation and read-security rules', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('refuses non-System direct create (OAuth callback must run as System)', () => {
        const refusal = ValidateUserConnectedAccountClientMutation({
            isSaved: false,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            typeIdDirty: true,
            status: 'Connected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(refusal).toContain('OAuth');
    });

    it('refuses non-System update of another user account or reassignment of UserID/TypeID', () => {
        const otherUserRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_B_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            typeIdDirty: false,
            status: 'Disconnected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(otherUserRefusal).toContain('own connected accounts');

        const typeIdChangeRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            typeIdDirty: true,
            status: 'Disconnected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(typeIdChangeRefusal).toContain('TypeID');
    });

    it('refuses non-System client forgery of OAuth metadata fields or non-Disconnected status transitions', () => {
        const scopesRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            typeIdDirty: false,
            status: 'Connected',
            statusDirty: false,
            serverManagedFieldStates: makeAccountStates({
                GrantedScopes: { value: 'OnlineMeetingTranscript.Read.All', dirty: true },
            }),
        });
        expect(scopesRefusal).toContain('GrantedScopes');

        const statusRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            typeIdDirty: false,
            status: 'Connected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(statusRefusal).toContain('disconnect');
    });

    it('permits owner transitioning Status to Disconnected and permits System all mutations', () => {
        expect(
            ValidateUserConnectedAccountClientMutation({
                isSaved: true,
                isSystemUser: false,
                contextUserId: USER_A_ID,
                preSaveUserId: USER_A_ID,
                currentUserId: USER_A_ID,
                typeIdDirty: false,
                status: 'Disconnected',
                statusDirty: true,
                serverManagedFieldStates: makeAccountStates(),
            })
        ).toBeNull();

        expect(
            ValidateUserConnectedAccountClientMutation({
                isSaved: false,
                isSystemUser: true,
                contextUserId: SYSTEM_USER_ID,
                preSaveUserId: USER_A_ID,
                currentUserId: USER_A_ID,
                typeIdDirty: true,
                status: 'Connected',
                statusDirty: true,
                serverManagedFieldStates: makeAccountStates({
                    ExternalEmail: { value: 'usera@example.com', dirty: true },
                }),
            })
        ).toBeNull();
    });

    it('PreRunView hook scopes non-System queries to contextUser.ID and fails closed without a user', () => {
        RegisterUserConnectedAccountReadSecurityHook();
        const hooks = GetDataHooks<PreRunViewHook>('PreRunView');
        const uiUser = makeUser(USER_A_ID, 'User', ['UI']);
        const ownerAdminUser = makeUser(USER_B_ID, 'Owner', ['Developer', 'UI']);
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => u.ID.toUpperCase() === SYSTEM_USER_ID
        );

        let uiParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME };
        for (const h of hooks) {
            uiParams = h(uiParams, uiUser) as RunViewParams;
        }
        const uiPredicates = GetServerSecurityPredicates(uiParams);
        expect(uiPredicates.some(p => p.includes(USER_A_ID))).toBe(true);

        // Human Owner/Developer admin still gets scoped to their own UserID (zero admin read bypass)
        let adminParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME };
        for (const h of hooks) {
            adminParams = h(adminParams, ownerAdminUser) as RunViewParams;
        }
        const adminPredicates = GetServerSecurityPredicates(adminParams);
        expect(adminPredicates.some(p => p.includes(USER_B_ID))).toBe(true);

        // Unauthenticated fails closed with 1 = 0
        let anonParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME };
        for (const h of hooks) {
            anonParams = h(anonParams, undefined) as RunViewParams;
        }
        expect(GetServerSecurityPredicates(anonParams)).toContain('1 = 0');

        // System passes unrestricted
        let sysParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME };
        for (const h of hooks) {
            sysParams = h(sysParams, systemUser) as RunViewParams;
        }
        expect(GetServerSecurityPredicates(sysParams)).toHaveLength(0);
    });
});

describe('MJUserConnectedAccountTokenEntityServer strict System-only access and PreRunView deny hook', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('denies UI, Developer, Integration, human Owner/admin, and unauthenticated callers; permits System only', () => {
        const uiUser = makeUser(USER_A_ID, 'User', ['UI']);
        const devUser = makeUser(USER_B_ID, 'Owner', ['Developer']);
        const intUser = makeUser('33333333-3333-3333-3333-333333333333', 'User', ['Integration']);
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => u.ID.toUpperCase() === SYSTEM_USER_ID
        );

        expect(IsConnectedAccountTokenAccessPermitted(undefined)).toBe(false);
        expect(IsConnectedAccountTokenAccessPermitted(null)).toBe(false);
        expect(IsConnectedAccountTokenAccessPermitted(uiUser)).toBe(false);
        expect(IsConnectedAccountTokenAccessPermitted(devUser)).toBe(false);
        expect(IsConnectedAccountTokenAccessPermitted(intUser)).toBe(false);
        expect(IsConnectedAccountTokenAccessPermitted(systemUser)).toBe(true);
    });

    it('PreRunView hook forces 1 = 0 for all non-System roles and leaves System unrestricted', () => {
        RegisterUserConnectedAccountTokenReadSecurityHook();
        const hooks = GetDataHooks<PreRunViewHook>('PreRunView');
        const uiUser = makeUser(USER_A_ID, 'User', ['UI']);
        const devOwnerUser = makeUser(USER_B_ID, 'Owner', ['Developer', 'Integration', 'UI']);
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => u.ID.toUpperCase() === SYSTEM_USER_ID
        );

        for (const caller of [undefined, uiUser, devOwnerUser]) {
            let params: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME };
            for (const h of hooks) {
                params = h(params, caller) as RunViewParams;
            }
            expect(GetServerSecurityPredicates(params)).toContain('1 = 0');
        }

        let sysParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME };
        for (const h of hooks) {
            sysParams = h(sysParams, systemUser) as RunViewParams;
        }
        expect(GetServerSecurityPredicates(sysParams)).toHaveLength(0);
    });
});

describe('ADV-3: PurgeConnectedAccountTokens fails closed when System user cannot be resolved', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects immediately instead of falling back to the calling user when GetSystemUser returns null', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(undefined);

        const stubProvider = { ProviderType: 'Database' } as IMetadataProvider;
        await expect(
            PurgeConnectedAccountTokens(stubProvider, '33333333-3333-4333-8333-333333333333')
        ).rejects.toThrow(/Unable to resolve System user context/);
    });
});

describe('ADV-1: Both SQL Server and PostgreSQL migrations revoke all non-System grants on token vault', () => {
    it('contains explicit REVOKE statements for cdp_UI, cdp_Developer, and cdp_Integration on SQL Server and PostgreSQL', () => {
        const repoRoot = resolve(__dirname, '../../../..');
        const ssSql = readFileSync(
            resolve(repoRoot, 'migrations/v6/V202612041000__v6.3.x__Meeting_Providers_And_Connected_Accounts.sql'),
            'utf8'
        );
        const pgSql = readFileSync(
            resolve(repoRoot, 'migrations-pg/v6/V202612041000__v6.3.x__Meeting_Providers_And_Connected_Accounts.pg.sql'),
            'utf8'
        );

        expect(ssSql).toContain(
            'REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];'
        );
        expect(ssSql).toContain(
            'REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];'
        );
        expect(ssSql).toContain(
            'REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];'
        );
        expect(ssSql).toContain(
            'REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];'
        );
        expect(ssSql).toContain(
            'REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer], [cdp_Integration];'
        );

        expect(pgSql).toContain(
            'REVOKE SELECT ON __mj."vwUserConnectedAccountTokens" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";'
        );
        expect(pgSql).toContain(
            "EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM \"cdp_UI\", \"cdp_Developer\", \"cdp_Integration\", PUBLIC', r.sig);"
        );
        expect(pgSql).toContain(
            'REVOKE SELECT ON __mj."vwUserConnectedAccounts" FROM "cdp_Developer", "cdp_Integration";'
        );
    });
});

describe('MJUserConnectedAccountBindingEntityServer owner-only mutation and RLS rules', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('exports deterministic built-in USER_CONNECTED_ACCOUNT_TYPE_IDS', () => {
        expect(USER_CONNECTED_ACCOUNT_TYPE_IDS.MICROSOFT_365).toBe('48AB30EF-A276-4296-A6CB-2FDE7DADFA85');
        expect(USER_CONNECTED_ACCOUNT_TYPE_IDS.GOOGLE).toBe('152F51CD-B915-4F9A-8294-38B677A2BCBD');
        expect(USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK).toBe('5BD74A9F-AE6B-4B41-91C6-CEB34763F983');
        expect(USER_CONNECTED_ACCOUNT_TYPE_IDS.ZOOM).toBe('9AEDAB74-7EAD-4151-9057-54B126A7CE7D');
    });

    it('refuses creating or updating bindings for another user or with mismatched parent account owner', () => {
        const crossUser = ValidateUserConnectedAccountBindingMutation({
            isSaved: false,
            isSystemUser: false,
            contextUserId: USER_B_ID,
            preSaveUserId: null,
            currentUserId: USER_A_ID,
            parentAccountUserId: USER_A_ID,
            accountIdDirty: true,
            targetEntityIdDirty: true,
            targetRecordIdDirty: true,
            allowedScopesJson: null,
        });
        expect(crossUser).toContain('own');

        const parentMismatch = ValidateUserConnectedAccountBindingMutation({
            isSaved: false,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: null,
            currentUserId: USER_A_ID,
            parentAccountUserId: USER_B_ID,
            accountIdDirty: true,
            targetEntityIdDirty: true,
            targetRecordIdDirty: true,
            allowedScopesJson: null,
        });
        expect(parentMismatch).toContain('owner UserID');
    });

    it('rejects immutable key reassignment on update and malformed AllowedScopesJSON', () => {
        const immutableTarget = ValidateUserConnectedAccountBindingMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            parentAccountUserId: USER_A_ID,
            accountIdDirty: false,
            targetEntityIdDirty: false,
            targetRecordIdDirty: true,
            allowedScopesJson: null,
        });
        expect(immutableTarget).toContain('immutable');

        const badScopes = ValidateUserConnectedAccountBindingMutation({
            isSaved: false,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: null,
            currentUserId: USER_A_ID,
            parentAccountUserId: USER_A_ID,
            accountIdDirty: true,
            targetEntityIdDirty: true,
            targetRecordIdDirty: true,
            allowedScopesJson: '{"not":"an-array"}',
        });
        expect(badScopes).toContain('AllowedScopesJSON');

        expect(
            ValidateUserConnectedAccountBindingMutation({
                isSaved: false,
                isSystemUser: false,
                contextUserId: USER_A_ID,
                preSaveUserId: null,
                currentUserId: USER_A_ID,
                parentAccountUserId: USER_A_ID,
                accountIdDirty: true,
                targetEntityIdDirty: true,
                targetRecordIdDirty: true,
                allowedScopesJson: '["Mail.ReadWrite","Calendars.ReadWrite"]',
            })
        ).toBeNull();
    });

    it('PreRunView hook scopes non-System binding queries to contextUser.ID and fails closed without user', () => {
        RegisterUserConnectedAccountBindingReadSecurityHook();
        const hooks = GetDataHooks<PreRunViewHook>('PreRunView');
        const uiUser = makeUser(USER_A_ID, 'User', ['UI']);
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => u.ID.toUpperCase() === SYSTEM_USER_ID
        );

        let uiParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME };
        for (const h of hooks) {
            uiParams = h(uiParams, uiUser) as RunViewParams;
        }
        expect(GetServerSecurityPredicates(uiParams).some(p => p.includes(USER_A_ID))).toBe(true);

        let anonParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME };
        for (const h of hooks) {
            anonParams = h(anonParams, undefined) as RunViewParams;
        }
        expect(GetServerSecurityPredicates(anonParams)).toContain('1 = 0');

        let sysParams: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME };
        for (const h of hooks) {
            sysParams = h(sysParams, systemUser) as RunViewParams;
        }
        expect(GetServerSecurityPredicates(sysParams)).toHaveLength(0);
    });
});

describe('N2: DisconnectUserConnectedAccounts canonical single disconnect operation', () => {
    afterEach(() => {
        RegisterConnectedAccountProviderRevoker(null);
        vi.restoreAllMocks();
    });

    it('invokes registered provider revoker before deleting tokens, survives revoker failure, and refuses cross-user disconnects', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        const aliceUser = makeUser(USER_A_ID, 'User', ['UI']);
        const bobUser = makeUser(USER_B_ID, 'User', ['UI']);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => Boolean(u && u.ID.toUpperCase() === SYSTEM_USER_ID)
        );

        let tokenDeleted = false;
        let accountSavedDisconnected = false;
        const callOrder: string[] = [];

        const accountEntity = {
            ID: '33333333-3333-4333-8333-333333333333',
            UserID: USER_A_ID,
            TypeID: USER_CONNECTED_ACCOUNT_TYPE_IDS.GOOGLE,
            Type: 'Google',
            Status: 'Connected',
            DisconnectedAt: null as Date | null,
            LastError: 'stale' as string | null,
            Save: vi.fn(async () => {
                accountSavedDisconnected = true;
                callOrder.push('save_disconnected');
                return true;
            }),
        };
        const tokenEntity = {
            ID: '44444444-4444-4444-8444-444444444444',
            UserConnectedAccountID: accountEntity.ID,
            EncryptedTokenJSON: JSON.stringify({ access_token: 'g-access', refresh_token: 'g-refresh' }),
            Delete: vi.fn(async () => {
                tokenDeleted = true;
                callOrder.push('delete_token');
                return true;
            }),
        };

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return { Success: true, TotalRowCount: 1, Results: [accountEntity] };
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                    const remaining = tokenDeleted ? [] : [tokenEntity];
                    return { Success: true, TotalRowCount: remaining.length, Results: remaining };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        RegisterConnectedAccountProviderRevoker(async ({ Provider, Tokens }) => {
            callOrder.push(`revoke:${Provider}:${Tokens.length}`);
            expect(tokenDeleted).toBe(false);
            throw new Error('upstream revocation transient failure');
        });

        // Cross-user disconnect attempt by Bob MUST fail closed before any purge or revoke
        await expect(
            DisconnectUserConnectedAccounts(provider, bobUser, { UserID: USER_A_ID, Provider: 'Google' })
        ).rejects.toThrow(/own connected accounts/i);

        // Self-disconnect by Alice invokes registered revoker BEFORE purging token, ignores revoker error, and saves Disconnected
        const result = await DisconnectUserConnectedAccounts(provider, aliceUser, { Provider: 'Google' });
        expect(result.Success).toBe(true);
        expect(result.DisconnectedCount).toBe(1);
        expect(result.PurgedTokenCount).toBe(1);
        expect(result.RevocationAttempted).toBe(true);
        expect(tokenDeleted).toBe(true);
        expect(accountSavedDisconnected).toBe(true);
        expect(accountEntity.Status).toBe('Disconnected');
        expect(accountEntity.LastError).toBeNull();
        expect(callOrder).toEqual(['revoke:Google:1', 'delete_token', 'save_disconnected']);
    });

    it('invokes registered provider revoker BEFORE token purge on direct entity Save() disconnect and Delete(), and logs failed token reads', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        const aliceUser = makeUser(USER_A_ID, 'User', ['UI']);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => Boolean(u && u.ID.toUpperCase() === SYSTEM_USER_ID)
        );
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        vi.spyOn(MJUserConnectedAccountEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(MJUserConnectedAccountEntity.prototype, 'Delete').mockResolvedValue(true);

        let tokenDeleted = false;
        const callOrder: string[] = [];
        const makeTokenRow = () => ({
            ID: '44444444-4444-4444-8444-444444444445',
            UserConnectedAccountID: '33333333-3333-4333-8333-333333333334',
            EncryptedTokenJSON: JSON.stringify({ access_token: 'sl-access', refresh_token: 'sl-refresh' }),
            Delete: vi.fn(async () => {
                tokenDeleted = true;
                callOrder.push('delete_token');
                return true;
            }),
        });
        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                    const remaining = tokenDeleted ? [] : [makeTokenRow()];
                    return { Success: true, TotalRowCount: remaining.length, Results: remaining };
                }
                if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        RegisterConnectedAccountProviderRevoker(async ({ Provider }) => {
            callOrder.push(`revoke:${Provider}`);
            expect(tokenDeleted).toBe(false);
        });

        const buildDirectAccount = (statusDirty: boolean): MJUserConnectedAccountEntityServer => {
            const inst = Object.create(MJUserConnectedAccountEntityServer.prototype) as MJUserConnectedAccountEntityServer;
            Object.defineProperties(inst, {
                ProviderToUse: { value: provider, configurable: true },
                ContextCurrentUser: { value: aliceUser, configurable: true },
                IsSaved: { value: true, configurable: true },
                ID: { value: '33333333-3333-4333-8333-333333333334', configurable: true },
                UserID: { value: USER_A_ID, configurable: true },
                TypeID: { value: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK, configurable: true },
                Type: { value: 'Slack', configurable: true },
                Status: { value: 'Disconnected', configurable: true },
                DisconnectedAt: { value: null, writable: true, configurable: true },
            });
            vi.spyOn(inst, 'GetFieldByName').mockImplementation((name: string) => {
                type FieldReturn = ReturnType<MJUserConnectedAccountEntityServer['GetFieldByName']>;
                if (name === 'Status') {
                    return { Name: 'Status', Value: 'Disconnected', OldValue: 'Connected', Dirty: statusDirty } as unknown as FieldReturn;
                }
                if (name === 'UserID') {
                    return { Name: 'UserID', Value: USER_A_ID, OldValue: USER_A_ID, Dirty: false } as unknown as FieldReturn;
                }
                if (name === 'TypeID') {
                    return { Name: 'TypeID', Value: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK, OldValue: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK, Dirty: false } as unknown as FieldReturn;
                }
                return { Name: name, Value: null, Dirty: false } as unknown as FieldReturn;
            });
            return inst;
        };

        // 1. Direct entity Save() transitioning Status to 'Disconnected' MUST revoke before purging tokens
        const saveAcct = buildDirectAccount(true);
        expect(await saveAcct.Save()).toBe(true);
        expect(callOrder).toEqual(['revoke:Slack', 'delete_token']);

        // 2. Direct entity Delete() MUST revoke before purging tokens
        tokenDeleted = false;
        callOrder.length = 0;
        const delAcct = buildDirectAccount(false);
        expect(await delAcct.Delete()).toBe(true);
        expect(callOrder).toEqual(['revoke:Slack', 'delete_token']);

        // 3. LoadConnectedAccountTokensForRevocation MUST log redacted error when RunView fails
        const failingProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => ({
                Success: false,
                ErrorMessage: 'db fail refresh_token=rt_secret_9',
                Results: [],
            })),
        } as unknown as IMetadataProvider;
        const failedTokens = await LoadConnectedAccountTokensForRevocation(failingProvider, 'acct-err-1');
        expect(failedTokens).toEqual([]);
        expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('[REDACTED]'));
        expect(logErrorSpy.mock.calls.flat().join(' ')).not.toContain('rt_secret_9');
    });

    it('keeps MJ: User Connected Account Tokens Save/Delete functional for System while preserving System-only EntityPermissions and server subclass guards', async () => {
        const repoRoot = resolve(__dirname, '../../../..');
        const entityMeta = JSON.parse(
            readFileSync(resolve(repoRoot, 'metadata/entities/.cos-meeting-providers-connected-accounts.json'), 'utf8')
        ) as Array<{
            fields: {
                Name: string;
                IncludeInAPI?: boolean;
                AllowAllRowsAPI?: boolean;
                AllowCreateAPI?: boolean;
                AllowUpdateAPI?: boolean;
                AllowDeleteAPI?: boolean;
                AllowUserSearchAPI?: boolean;
                AllowCaching?: boolean;
                TrackRecordChanges?: boolean;
            };
        }>;
        const tokenEntityMeta = entityMeta.find((e) => e.fields.Name === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME);
        expect(tokenEntityMeta?.fields).toMatchObject({
            Name: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            IncludeInAPI: true,
            AllowAllRowsAPI: false,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            AllowUserSearchAPI: false,
            AllowCaching: false,
            TrackRecordChanges: false,
        });

        const perms = JSON.parse(
            readFileSync(
                resolve(repoRoot, 'metadata/entity-permissions/.meeting-providers-connected-accounts-permissions.json'),
                'utf8'
            )
        ) as Array<{
            fields: {
                EntityID: string;
                RoleID: string;
                CanRead: boolean;
                CanCreate: boolean;
                CanUpdate: boolean;
                CanDelete: boolean;
            };
        }>;
        const tokenPerms = perms.filter((p) => p.fields.EntityID.includes(USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME));
        expect(tokenPerms).toHaveLength(4);
        for (const perm of tokenPerms) {
            const isSystemRole = perm.fields.RoleID.includes('Roles.Name=System');
            expect(perm.fields.CanRead).toBe(isSystemRole);
            expect(perm.fields.CanCreate).toBe(isSystemRole);
            expect(perm.fields.CanUpdate).toBe(isSystemRole);
            expect(perm.fields.CanDelete).toBe(isSystemRole);
        }

        const ss1500 = readFileSync(
            resolve(repoRoot, 'migrations/v6/V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.sql'),
            'utf8'
        );
        const pg1500 = readFileSync(
            resolve(
                repoRoot,
                'migrations-pg/v6/V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.pg.sql'
            ),
            'utf8'
        );
        expect(ss1500).toContain('[AllowCreateAPI] = 1');
        expect(ss1500).toContain('[AllowUpdateAPI] = 1');
        expect(ss1500).toContain('[AllowDeleteAPI] = 1');
        expect(ss1500).toContain('[AllowAllRowsAPI] = 0');
        expect(pg1500).toContain('"AllowCreateAPI" = TRUE');
        expect(pg1500).toContain('"AllowUpdateAPI" = TRUE');
        expect(pg1500).toContain('"AllowDeleteAPI" = TRUE');
        expect(pg1500).toContain('"AllowAllRowsAPI" = FALSE');

        // Base generated subclass no longer overrides Save()/Delete() to throw statically
        expect(Object.prototype.hasOwnProperty.call(MJUserConnectedAccountTokenEntity.prototype, 'Save')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(MJUserConnectedAccountTokenEntity.prototype, 'Delete')).toBe(false);

        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        const ownerAdminUser = makeUser(USER_B_ID, 'Owner', ['Developer', 'UI']);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID.toUpperCase() === SYSTEM_USER_ID)
        );
        const baseSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const baseDeleteSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);

        const tokenEntityInfo = new EntityInfo({
            ID: '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD',
            Name: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            Status: 'Active',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [],
        });

        const buildTokenServer = (
            user: UserInfo,
            providerType: 'Database' | 'GraphQL'
        ): MJUserConnectedAccountTokenEntityServer => {
            const inst = new MJUserConnectedAccountTokenEntityServer(tokenEntityInfo, {
                ProviderType: providerType,
                CurrentUser: user,
            } as unknown as IEntityDataProvider);
            Object.defineProperty(inst, 'ContextCurrentUser', { value: user, configurable: true });
            return inst;
        };

        // Human Owner/Developer still fails closed on CheckPermissions, InnerLoad, Save, and Delete
        const ownerInst = buildTokenServer(ownerAdminUser, 'Database');
        expect(ownerInst.CheckPermissions(EntityPermissionType.Create, false)).toBe(false);
        expect(() => ownerInst.CheckPermissions(EntityPermissionType.Read, true)).toThrow(/exclusively to System/i);
        expect(await ownerInst.InnerLoad(new CompositeKey([{ FieldName: 'ID', Value: 'tok-1' }]))).toBe(false);
        expect(await ownerInst.Save()).toBe(false);
        expect(await ownerInst.Delete()).toBe(false);
        expect(baseSaveSpy).not.toHaveBeenCalled();
        expect(baseDeleteSpy).not.toHaveBeenCalled();

        // System on non-Database provider still fails closed
        const sysRemoteInst = buildTokenServer(systemUser, 'GraphQL');
        expect(await sysRemoteInst.Save()).toBe(false);
        expect(await sysRemoteInst.Delete()).toBe(false);
        expect(baseSaveSpy).not.toHaveBeenCalled();
        expect(baseDeleteSpy).not.toHaveBeenCalled();

        // System on Database provider passes through cleanly to BaseEntity.Save()/Delete()
        const sysDbInst = buildTokenServer(systemUser, 'Database');
        expect(sysDbInst.CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
        expect(await sysDbInst.Save()).toBe(true);
        expect(await sysDbInst.Delete()).toBe(true);
        expect(baseSaveSpy).toHaveBeenCalledTimes(1);
        expect(baseDeleteSpy).toHaveBeenCalledTimes(1);
    });

    it('routes MJUserConnectedAccountEntityServer disconnect, revoke, and delete through DisconnectUserConnectedAccounts inside an atomic entity transaction', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner', ['System']);
        const aliceUser = makeUser(USER_A_ID, 'User', ['UI']);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID.toUpperCase() === SYSTEM_USER_ID)
        );
        vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);

        const events: string[] = [];
        let tokenDeleted = false;
        let saveShouldSucceed = true;
        let deleteShouldSucceed = true;

        vi.spyOn(MJUserConnectedAccountEntity.prototype, 'Save').mockImplementation(async () => {
            events.push('super_save');
            return saveShouldSucceed;
        });
        vi.spyOn(MJUserConnectedAccountEntity.prototype, 'Delete').mockImplementation(async () => {
            events.push('super_delete');
            return deleteShouldSucceed;
        });

        const makeTokenRow = () => ({
            ID: '44444444-4444-4444-8444-444444444499',
            UserConnectedAccountID: '33333333-3333-4333-8333-333333333399',
            EncryptedTokenJSON: JSON.stringify({ access_token: 'tok-a', refresh_token: 'tok-r' }),
            Delete: vi.fn(async () => {
                tokenDeleted = true;
                events.push('delete_token');
                return true;
            }),
        });

        let txDepth = 0;
        const txProvider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => {
                txDepth++;
                const depth = txDepth;
                if (depth === 1) {
                    events.push('tx_begin');
                }
                return {
                    Commit: vi.fn(async () => {
                        if (depth === 1) {
                            events.push('tx_commit');
                        }
                        txDepth--;
                    }),
                    Rollback: vi.fn(async () => {
                        if (depth === 1) {
                            events.push('tx_rollback');
                        }
                        txDepth--;
                    }),
                };
            }),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                    const remaining = tokenDeleted ? [] : [makeTokenRow()];
                    return { Success: true, TotalRowCount: remaining.length, Results: remaining };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        RegisterConnectedAccountProviderRevoker(async ({ Provider }) => {
            events.push(`revoke:${Provider}`);
        });

        const buildAccount = (
            user: UserInfo,
            status: MJUserConnectedAccountEntity['Status'],
            statusDirty: boolean
        ): MJUserConnectedAccountEntityServer => {
            const inst = Object.create(MJUserConnectedAccountEntityServer.prototype) as MJUserConnectedAccountEntityServer;
            Object.defineProperties(inst, {
                ProviderToUse: { value: txProvider, configurable: true },
                ContextCurrentUser: { value: user, configurable: true },
                IsSaved: { value: true, configurable: true },
                ID: { value: '33333333-3333-4333-8333-333333333399', configurable: true },
                UserID: { value: USER_A_ID, configurable: true },
                TypeID: { value: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK, configurable: true },
                Type: { value: 'Slack', configurable: true },
                Status: { value: status, writable: true, configurable: true },
                DisconnectedAt: { value: null, writable: true, configurable: true },
                LastError: { value: null, writable: true, configurable: true },
                RegisterResultHistoryEntry: { value: vi.fn(), configurable: true },
            });
            vi.spyOn(inst, 'GetFieldByName').mockImplementation((name: string) => {
                type FieldReturn = ReturnType<MJUserConnectedAccountEntityServer['GetFieldByName']>;
                if (name === 'Status') {
                    return { Name: 'Status', Value: status, OldValue: 'Connected', Dirty: statusDirty } as unknown as FieldReturn;
                }
                if (name === 'UserID') {
                    return { Name: 'UserID', Value: USER_A_ID, OldValue: USER_A_ID, Dirty: false } as unknown as FieldReturn;
                }
                if (name === 'TypeID') {
                    return { Name: 'TypeID', Value: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK, OldValue: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK, Dirty: false } as unknown as FieldReturn;
                }
                return { Name: name, Value: null, Dirty: false } as unknown as FieldReturn;
            });
            return inst;
        };

        // 1. Direct Save() disconnect: revoke BEFORE tx_begin, purge + super.Save INSIDE tx, then tx_commit
        const disconnectAcct = buildAccount(aliceUser, 'Disconnected', true);
        expect(await disconnectAcct.Save()).toBe(true);
        expect(events).toEqual(['revoke:Slack', 'tx_begin', 'delete_token', 'super_save', 'tx_commit']);
        expect(disconnectAcct.DisconnectedAt).toBeInstanceOf(Date);

        // 2. Direct Save() revoke under SystemUser: rolls back entire tx when super.Save() returns false
        events.length = 0;
        tokenDeleted = false;
        saveShouldSucceed = false;
        const failingRevokeAcct = buildAccount(systemUser, 'Revoked', true);
        expect(await failingRevokeAcct.Save()).toBe(false);
        expect(events).toEqual(['revoke:Slack', 'tx_begin', 'delete_token', 'super_save', 'tx_rollback']);
        expect(failingRevokeAcct.Status).toBe('Revoked');

        // 3. Direct Delete(): revoke BEFORE tx_begin, purge + super.Delete INSIDE tx, then tx_commit
        events.length = 0;
        tokenDeleted = false;
        saveShouldSucceed = true;
        deleteShouldSucceed = true;
        const deleteAcct = buildAccount(aliceUser, 'Connected', false);
        expect(await deleteAcct.Delete()).toBe(true);
        expect(events).toEqual(['revoke:Slack', 'tx_begin', 'delete_token', 'super_delete', 'tx_commit']);

        // 4. Direct Delete(): rolls back entire tx when super.Delete() returns false
        events.length = 0;
        tokenDeleted = false;
        deleteShouldSucceed = false;
        const failingDeleteAcct = buildAccount(aliceUser, 'Connected', false);
        expect(await failingDeleteAcct.Delete()).toBe(false);
        expect(events).toEqual(['revoke:Slack', 'tx_begin', 'delete_token', 'super_delete', 'tx_rollback']);
    });
});
