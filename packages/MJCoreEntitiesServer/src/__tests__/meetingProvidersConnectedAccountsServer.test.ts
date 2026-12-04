import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    GetDataHooks,
    GetServerSecurityPredicates,
    type PreRunViewHook,
    type RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import {
    SERVER_MANAGED_TRANSCRIPT_FIELDS,
    type ServerManagedFieldState,
    ValidateTranscriptServerManagedFields,
} from '../custom/MJTranscriptEntityServer.server';
import {
    type ConnectedAccountFieldState,
    RegisterUserConnectedAccountReadSecurityHook,
    SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS,
    ValidateUserConnectedAccountClientMutation,
} from '../custom/MJUserConnectedAccountEntityServer.server';
import {
    IsConnectedAccountTokenAccessPermitted,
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
            providerDirty: true,
            status: 'Connected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(refusal).toContain('OAuth');
    });

    it('refuses non-System update of another user account or reassignment of UserID/Provider', () => {
        const otherUserRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_B_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            providerDirty: false,
            status: 'Disconnected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(otherUserRefusal).toContain('own connected accounts');

        const providerChangeRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            providerDirty: true,
            status: 'Disconnected',
            statusDirty: true,
            serverManagedFieldStates: makeAccountStates(),
        });
        expect(providerChangeRefusal).toContain('Provider');
    });

    it('refuses non-System client forgery of OAuth metadata fields or non-Disconnected status transitions', () => {
        const scopesRefusal = ValidateUserConnectedAccountClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: USER_A_ID,
            preSaveUserId: USER_A_ID,
            currentUserId: USER_A_ID,
            providerDirty: false,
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
            providerDirty: false,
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
                providerDirty: false,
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
                providerDirty: true,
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
