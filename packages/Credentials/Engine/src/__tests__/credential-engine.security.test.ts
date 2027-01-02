/**
 * Security regression tests for CredentialEngine:
 * - F-14: Deactivated (`IsActive === false`) credentials rejected centrally on both by-ID and by-name
 *   lookups BEFORE Values are parsed/decrypted, unless `allowInactive: true` is explicitly supplied.
 * - F-05: `expectedCredentialType` / `expectedCredentialTypes` validated BEFORE Values are parsed,
 *   and `requireCallerAuthorization` blocks unprivileged, anonymous, and impersonated callers while
 *   permitting System/Owner principals, callers with `MJ: Credentials` Read permission, and 3LO owners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImpersonationEntityPolicy, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity, MJCredentialTypeEntity } from '@memberjunction/core-entities';
import { CredentialEngine } from '../CredentialEngine';
import {
    CredentialAccessDeniedError,
    CredentialExpiredError,
    CredentialInactiveError,
    CredentialOwnerMismatchError,
    CredentialTypeMismatchError,
} from '../expiration';

const API_KEY_TYPE_ID = '00000000-0000-0000-0000-000000000101';
const GITHUB_APP_TYPE_ID = '00000000-0000-0000-0000-000000000102';
const MCP_OAUTH_TYPE_ID = '00000000-0000-0000-0000-000000000103';

const ACTIVE_GITHUB_CRED_ID = '11111111-1111-4111-8111-111111111111';
const INACTIVE_CRED_ID = '22222222-2222-4222-8222-222222222222';
const MCP_CRED_ID = '33333333-3333-4333-8333-333333333333';
const DELEGATED_CRED_ID = '44444444-4444-4444-8444-444444444444';

const ALICE_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const BOB_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const OWNER_ID = 'cccccccc-3333-4333-8333-333333333333';
const SYSTEM_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

const uiUser = {
    ID: ALICE_ID,
    Name: 'Alice UI',
    Email: 'alice@contoso.com',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const otherUiUser = {
    ID: BOB_ID,
    Name: 'Bob UI',
    Email: 'bob@contoso.com',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const ownerUser = {
    ID: OWNER_ID,
    Name: 'Org Owner',
    Email: 'owner@contoso.com',
    Type: 'Owner',
    IsOwner: true,
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const systemUser = {
    ID: SYSTEM_ID,
    Name: 'System',
    Email: 'not.set@nowhere.com',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const impersonatedOwner = {
    ID: OWNER_ID,
    Name: 'Org Owner (Impersonated)',
    Email: 'owner@contoso.com',
    Type: 'Owner',
    IsOwner: true,
    IsActive: true,
    ImpersonationContext: {
        ActorUserID: BOB_ID,
        TargetUserID: OWNER_ID,
        APIKeyID: 'key-1',
        Mode: 'ActAs',
    },
    UserRoles: [],
} as unknown as UserInfo;

const anonymousUser = {
    ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
    Name: 'Anonymous',
    Email: 'anonymous@magic-link.local',
    Type: 'User',
    IsActive: true,
    IsMagicLinkAnonymous: true,
    UserRoles: [],
} as unknown as UserInfo;

interface EngineInternals {
    _loaded: boolean;
    _isLoaded: boolean;
    _provider: IMetadataProvider | undefined;
    _credentials: MJCredentialEntity[];
    _credentialTypes: MJCredentialTypeEntity[];
    logAccess: () => Promise<void>;
    updateLastUsedAt: () => Promise<void>;
}

function seedEngine(options: { canReadUsers?: Set<string> } = {}) {
    const engine = CredentialEngine.Instance;
    const internals = engine as unknown as EngineInternals;
    const canReadUsers = options.canReadUsers ?? new Set<string>();
    const provider: IMetadataProvider = {
        Entities: [
            {
                ID: 'cred-entity-id',
                Name: 'MJ: Credentials',
                CheckPermissions: (u: UserInfo) => canReadUsers.has(u.ID),
            },
        ],
        EntityByName: (name: string) =>
            name.trim().toLowerCase() === 'mj: credentials'
                ? {
                      ID: 'cred-entity-id',
                      Name: 'MJ: Credentials',
                      CheckPermissions: (u: UserInfo) => canReadUsers.has(u.ID),
                  }
                : undefined,
    };

    internals._loaded = true;
    internals._isLoaded = true;
    internals._provider = provider;
    Object.defineProperty(engine, 'ProviderToUse', { configurable: true, get: () => provider });

    internals._credentialTypes = [
        { ID: API_KEY_TYPE_ID, Name: 'API Key' } as unknown as MJCredentialTypeEntity,
        { ID: GITHUB_APP_TYPE_ID, Name: 'GitHub App' } as unknown as MJCredentialTypeEntity,
        { ID: MCP_OAUTH_TYPE_ID, Name: 'MCP OAuth Token' } as unknown as MJCredentialTypeEntity,
    ];

    internals._credentials = [
        {
            ID: ACTIVE_GITHUB_CRED_ID,
            Name: 'Org GitHub App',
            CredentialTypeID: GITHUB_APP_TYPE_ID,
            Values: JSON.stringify({ appId: '100', installationId: '200', privateKey: 'pem' }),
            IsActive: true,
            IsDefault: true,
            ExpiresAt: null,
        } as unknown as MJCredentialEntity,
        {
            ID: INACTIVE_CRED_ID,
            Name: 'Revoked API Key',
            CredentialTypeID: API_KEY_TYPE_ID,
            // Deliberately unparseable/ciphertext to prove inactive check fails BEFORE parsing Values.
            Values: '$ENC$$key$AES-256-GCM$iv$tag$revoked-secret',
            IsActive: false,
            IsDefault: false,
            ExpiresAt: null,
        } as unknown as MJCredentialEntity,
        {
            ID: MCP_CRED_ID,
            Name: 'Victim MCP Token',
            CredentialTypeID: MCP_OAUTH_TYPE_ID,
            Values: JSON.stringify({ accessToken: 'mcp-secret-token' }),
            IsActive: true,
            IsDefault: false,
            ExpiresAt: null,
        } as unknown as MJCredentialEntity,
        {
            ID: DELEGATED_CRED_ID,
            Name: `UserOAuth3LO:GitHub:${ALICE_ID.toLowerCase()}`,
            CredentialTypeID: MCP_OAUTH_TYPE_ID,
            Values: JSON.stringify({ ownerUserId: ALICE_ID, accessToken: 'alice-3lo-token' }),
            IsActive: true,
            IsDefault: false,
            ExpiresAt: null,
        } as unknown as MJCredentialEntity,
    ];

    internals.logAccess = async () => undefined;
    internals.updateLastUsedAt = async () => undefined;
    return engine;
}

describe('CredentialEngine F-14 — Inactive credential enforcement', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects a deactivated (IsActive = false) credential on by-ID lookup BEFORE parsing Values', async () => {
        const engine = seedEngine();
        const parseSpy = vi.spyOn(
            engine as unknown as { parseCredentialValues: (c: MJCredentialEntity) => Record<string, string> },
            'parseCredentialValues'
        );

        await expect(
            engine.GetCredential('Revoked API Key', {
                credentialId: INACTIVE_CRED_ID,
                contextUser: systemUser,
            })
        ).rejects.toBeInstanceOf(CredentialInactiveError);

        expect(parseSpy).not.toHaveBeenCalled();
    });

    it('rejects a deactivated credential on by-name lookup with CredentialInactiveError', async () => {
        const engine = seedEngine();
        await expect(
            engine.GetCredential('Revoked API Key', { contextUser: systemUser })
        ).rejects.toBeInstanceOf(CredentialInactiveError);
    });

    it('allows resolving an inactive credential ONLY when allowInactive: true is explicitly passed', async () => {
        const engine = seedEngine();
        const internals = engine as unknown as EngineInternals;
        const inactiveRow = internals._credentials.find((c) => c.ID === INACTIVE_CRED_ID)!;
        inactiveRow.Values = JSON.stringify({ apiKey: 'rotated-old-key' });

        const resolved = await engine.GetCredential<{ apiKey: string }>('Revoked API Key', {
            credentialId: INACTIVE_CRED_ID,
            contextUser: systemUser,
            allowInactive: true,
        });
        expect(resolved.values.apiKey).toBe('rotated-old-key');
    });
});

describe('CredentialEngine F-05 — Expected credential type & caller authorization', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects expectedCredentialType / expectedCredentialTypes mismatch BEFORE parsing Values', async () => {
        const engine = seedEngine();
        const parseSpy = vi.spyOn(
            engine as unknown as { parseCredentialValues: (c: MJCredentialEntity) => Record<string, string> },
            'parseCredentialValues'
        );

        await expect(
            engine.GetCredential('Victim MCP Token', {
                credentialId: MCP_CRED_ID,
                contextUser: systemUser,
                expectedCredentialTypes: ['GitHub App', 'GitHub Personal Access Token'],
            })
        ).rejects.toBeInstanceOf(CredentialTypeMismatchError);

        expect(parseSpy).not.toHaveBeenCalled();
    });

    it('accepts a credential matching expectedCredentialType by name (case-insensitive) or type UUID', async () => {
        const engine = seedEngine();

        const byName = await engine.GetCredential('Org GitHub App', {
            credentialId: ACTIVE_GITHUB_CRED_ID,
            contextUser: systemUser,
            expectedCredentialType: 'github app',
        });
        expect(byName.values.appId).toBe('100');

        const byId = await engine.GetCredential('Org GitHub App', {
            credentialId: ACTIVE_GITHUB_CRED_ID,
            contextUser: systemUser,
            expectedCredentialTypes: [GITHUB_APP_TYPE_ID],
        });
        expect(byId.values.appId).toBe('100');
    });

    it('rejects an unprivileged UI user when requireCallerAuthorization is true', async () => {
        const engine = seedEngine();
        const parseSpy = vi.spyOn(
            engine as unknown as { parseCredentialValues: (c: MJCredentialEntity) => Record<string, string> },
            'parseCredentialValues'
        );

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: uiUser,
                requireCallerAuthorization: true,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        expect(parseSpy).not.toHaveBeenCalled();
    });

    it('rejects missing, anonymous, and impersonated callers when requireCallerAuthorization is true', async () => {
        const engine = seedEngine();

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                requireCallerAuthorization: true,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: anonymousUser,
                requireCallerAuthorization: true,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: impersonatedOwner,
                requireCallerAuthorization: true,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);
    });

    it('permits System, Owner, and callers with MJ: Credentials Read permission when requireCallerAuthorization is true', async () => {
        const engine = seedEngine({ canReadUsers: new Set([ALICE_ID]) });

        const asSystem = await engine.GetCredential('Org GitHub App', {
            credentialId: ACTIVE_GITHUB_CRED_ID,
            contextUser: systemUser,
            requireCallerAuthorization: true,
        });
        expect(asSystem.values.appId).toBe('100');

        const asOwner = await engine.GetCredential('Org GitHub App', {
            credentialId: ACTIVE_GITHUB_CRED_ID,
            contextUser: ownerUser,
            requireCallerAuthorization: true,
        });
        expect(asOwner.values.appId).toBe('100');

        const asAuthorizedReader = await engine.GetCredential('Org GitHub App', {
            credentialId: ACTIVE_GITHUB_CRED_ID,
            contextUser: uiUser,
            requireCallerAuthorization: true,
        });
        expect(asAuthorizedReader.values.appId).toBe('100');
    });

    it('allows a user to resolve their own 3LO delegated credential while blocking other users and impersonation', async () => {
        const engine = seedEngine();

        const own = await engine.GetCredential('UserOAuth3LO:GitHub:alice', {
            credentialId: DELEGATED_CRED_ID,
            contextUser: uiUser,
            requireCallerAuthorization: true,
        });
        expect(own.values.accessToken).toBe('alice-3lo-token');

        await expect(
            engine.GetCredential('UserOAuth3LO:GitHub:alice', {
                credentialId: DELEGATED_CRED_ID,
                contextUser: otherUiUser,
                requireCallerAuthorization: true,
            })
        ).rejects.toBeInstanceOf(CredentialOwnerMismatchError);

        const impersonatedAlice = {
            ...uiUser,
            ImpersonationContext: {
                ActorUserID: BOB_ID,
                TargetUserID: ALICE_ID,
                APIKeyID: 'key-2',
                Mode: 'ActAs',
            },
        } as unknown as UserInfo;
        await expect(
            engine.GetCredential('UserOAuth3LO:GitHub:alice', {
                credentialId: DELEGATED_CRED_ID,
                contextUser: impersonatedAlice,
            })
        ).rejects.toBeInstanceOf(CredentialOwnerMismatchError);
    });
});

describe('CredentialEngine P1-2 — Malformed UserOAuth3LO:, ALS Impersonation, 3LO Writes & ValidateCredential', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        ImpersonationEntityPolicy.Instance.Clear();
    });

    afterEach(() => {
        ImpersonationEntityPolicy.Instance.Clear();
    });

    it('fails closed on malformed UserOAuth3LO: credential names (missing owner or trailing colon) even with requireCallerAuthorization', async () => {
        const engine = seedEngine();
        const internals = engine as unknown as EngineInternals;
        const malformedIds = [
            { id: '55555555-5555-4555-8555-555555555501', name: 'UserOAuth3LO:google' },
            { id: '55555555-5555-4555-8555-555555555502', name: 'UserOAuth3LO:google:' },
            { id: '55555555-5555-4555-8555-555555555503', name: `UserOAuth3LO::${ALICE_ID}` },
        ];
        for (const item of malformedIds) {
            internals._credentials.push({
                ID: item.id,
                Name: item.name,
                CredentialTypeID: MCP_OAUTH_TYPE_ID,
                Values: JSON.stringify({ accessToken: 'secret-should-never-leak' }),
                IsActive: true,
                IsDefault: false,
                ExpiresAt: null,
            } as unknown as MJCredentialEntity);
        }

        const parseSpy = vi.spyOn(
            engine as unknown as { parseCredentialValues: (c: MJCredentialEntity) => Record<string, string> },
            'parseCredentialValues'
        );

        for (const item of malformedIds) {
            await expect(
                engine.GetCredential(item.name, {
                    credentialId: item.id,
                    contextUser: uiUser,
                    requireCallerAuthorization: true,
                })
            ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

            await expect(
                engine.GetCredential(item.name, {
                    credentialId: item.id,
                    contextUser: ownerUser,
                    requireCallerAuthorization: false,
                })
            ).rejects.toBeInstanceOf(CredentialAccessDeniedError);
        }

        expect(parseSpy).not.toHaveBeenCalled();
    });

    it('blocks ALS-impersonated sessions (ImpersonationEntityPolicy) even without UserInfo.ImpersonationContext', async () => {
        const engine = seedEngine({ canReadUsers: new Set([ALICE_ID]) });
        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => u.ID === ALICE_ID || u.ID === OWNER_ID,
            IsForbiddenEntity: () => true,
        });

        // Shared credential with requireCallerAuthorization
        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: ownerUser,
                requireCallerAuthorization: true,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        // User-delegated 3LO credential
        await expect(
            engine.GetCredential('UserOAuth3LO:GitHub:alice', {
                credentialId: DELEGATED_CRED_ID,
                contextUser: uiUser,
            })
        ).rejects.toBeInstanceOf(CredentialOwnerMismatchError);

        // Non-3LO credential carrying ownerUserId in Values is also blocked before parsing Values
        const internals = engine as unknown as EngineInternals;
        internals._credentials.push({
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'Owner-Bound Key',
            CredentialTypeID: API_KEY_TYPE_ID,
            Values: JSON.stringify({ ownerUserId: ALICE_ID, apiKey: 'alice-secret' }),
            IsActive: true,
            IsDefault: false,
            ExpiresAt: null,
        } as unknown as MJCredentialEntity);

        await expect(
            engine.GetCredential('Owner-Bound Key', {
                credentialId: '66666666-6666-4666-8666-666666666666',
                contextUser: uiUser,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);
    });

    it('rejects impersonated (direct + ALS) and anonymous principals in StoreUserDelegatedCredential, GetUserDelegatedCredential, and RevokeUserDelegatedCredential', async () => {
        const engine = seedEngine();
        const impersonatedAlice = {
            ...uiUser,
            ImpersonationContext: {
                ActorUserID: BOB_ID,
                TargetUserID: ALICE_ID,
                APIKeyID: 'key-3',
                Mode: 'ActAs',
            },
        } as unknown as UserInfo;

        const storeOpts = {
            providerName: 'GitHub',
            ownerUserId: ALICE_ID,
            principalEmail: 'alice@contoso.com',
            accessToken: 'tok-123',
        };

        // Direct impersonation
        await expect(engine.StoreUserDelegatedCredential(storeOpts, impersonatedAlice)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        await expect(engine.GetUserDelegatedCredential('GitHub', impersonatedAlice)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        await expect(engine.RevokeUserDelegatedCredential('GitHub', impersonatedAlice)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );

        // Anonymous principal
        await expect(
            engine.StoreUserDelegatedCredential({ ...storeOpts, ownerUserId: anonymousUser.ID }, anonymousUser)
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);
        await expect(engine.GetUserDelegatedCredential('GitHub', anonymousUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        await expect(engine.RevokeUserDelegatedCredential('GitHub', anonymousUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );

        // ALS impersonation
        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => u.ID === ALICE_ID,
            IsForbiddenEntity: () => true,
        });
        await expect(engine.StoreUserDelegatedCredential(storeOpts, uiUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        await expect(engine.GetUserDelegatedCredential('GitHub', uiUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        await expect(engine.RevokeUserDelegatedCredential('GitHub', uiUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
    });

    it('ValidateCredential enforces RBAC, direct + ALS impersonation, anonymous, IsActive, ExpiresAt, and owner checks', async () => {
        const engine = seedEngine({ canReadUsers: new Set([ALICE_ID]) });
        const internals = engine as unknown as EngineInternals;
        const expiredId = '77777777-7777-4777-8777-777777777777';
        internals._credentials.push({
            ID: expiredId,
            Name: 'Expired API Key',
            CredentialTypeID: API_KEY_TYPE_ID,
            Values: JSON.stringify({ apiKey: 'expired-secret' }),
            IsActive: true,
            IsDefault: false,
            ExpiresAt: new Date(Date.now() - 86_400_000),
        } as unknown as MJCredentialEntity);

        // Anonymous rejected
        await expect(engine.ValidateCredential(ACTIVE_GITHUB_CRED_ID, anonymousUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );

        // Direct impersonation rejected
        await expect(engine.ValidateCredential(ACTIVE_GITHUB_CRED_ID, impersonatedOwner)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );

        // Unprivileged UI user lacking MJ: Credentials Read rejected
        await expect(engine.ValidateCredential(ACTIVE_GITHUB_CRED_ID, otherUiUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );

        // Inactive credential rejected
        await expect(engine.ValidateCredential(INACTIVE_CRED_ID, ownerUser)).rejects.toBeInstanceOf(
            CredentialInactiveError
        );

        // Expired credential rejected
        await expect(engine.ValidateCredential(expiredId, ownerUser)).rejects.toBeInstanceOf(
            CredentialExpiredError
        );

        // Another user's 3LO credential: unprivileged UI caller fails with CredentialAccessDeniedError
        // (same as non-existent ID — no existence/type oracle), while an Owner hits CredentialOwnerMismatchError
        await expect(engine.ValidateCredential(DELEGATED_CRED_ID, otherUiUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        await expect(engine.ValidateCredential(DELEGATED_CRED_ID, ownerUser)).rejects.toBeInstanceOf(
            CredentialOwnerMismatchError
        );

        // Non-existent credential ID: unprivileged UI caller gets CredentialAccessDeniedError (no oracle),
        // while authorized Owner gets "Credential not found"
        const nonExistentId = '99999999-9999-4999-8999-999999999999';
        await expect(engine.ValidateCredential(nonExistentId, otherUiUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        const missingResult = await engine.ValidateCredential(nonExistentId, ownerUser);
        expect(missingResult.isValid).toBe(false);
        expect(missingResult.errors).toEqual(['Credential not found']);

        // ALS impersonation rejected
        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => u.ID === OWNER_ID,
            IsForbiddenEntity: () => true,
        });
        await expect(engine.ValidateCredential(ACTIVE_GITHUB_CRED_ID, ownerUser)).rejects.toBeInstanceOf(
            CredentialAccessDeniedError
        );
        ImpersonationEntityPolicy.Instance.Clear();

        // Authorized reader succeeds for valid active non-expired credential
        const ok = await engine.ValidateCredential(ACTIVE_GITHUB_CRED_ID, uiUser);
        expect(ok.isValid).toBe(true);

        // Owner of 3LO credential succeeds
        const okOwn = await engine.ValidateCredential(DELEGATED_CRED_ID, uiUser);
        expect(okOwn.isValid).toBe(true);
    });
});

describe('CredentialEngine P2-1 — Unconditional impersonation rejection, Write guards & Missing ownerUserId fail-closed', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        ImpersonationEntityPolicy.Instance.Clear();
    });

    afterEach(() => {
        ImpersonationEntityPolicy.Instance.Clear();
    });

    it('rejects direct and ALS impersonation unconditionally in GetCredential even when requireCallerAuthorization is false (before parsing Values)', async () => {
        const engine = seedEngine({ canReadUsers: new Set([OWNER_ID, ALICE_ID]) });
        const parseSpy = vi.spyOn(
            engine as unknown as { parseCredentialValues: (c: MJCredentialEntity) => Record<string, string> },
            'parseCredentialValues'
        );

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: impersonatedOwner,
                requireCallerAuthorization: false,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: impersonatedOwner,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => u.ID === OWNER_ID,
            IsForbiddenEntity: () => true,
        });

        await expect(
            engine.GetCredential('Org GitHub App', {
                credentialId: ACTIVE_GITHUB_CRED_ID,
                contextUser: ownerUser,
                requireCallerAuthorization: false,
            })
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        expect(parseSpy).not.toHaveBeenCalled();
    });

    it('rejects direct and ALS impersonation in StoreCredential and UpdateCredential', async () => {
        const engine = seedEngine({ canReadUsers: new Set([OWNER_ID]) });

        // Direct impersonation
        await expect(
            engine.StoreCredential('API Key', 'New Key', { apiKey: 'k' }, {}, impersonatedOwner)
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        await expect(
            engine.UpdateCredential(ACTIVE_GITHUB_CRED_ID, { apiKey: 'k2' }, impersonatedOwner)
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        // ALS impersonation
        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => u.ID === OWNER_ID,
            IsForbiddenEntity: () => true,
        });

        await expect(
            engine.StoreCredential('API Key', 'New Key', { apiKey: 'k' }, {}, ownerUser)
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);

        await expect(
            engine.UpdateCredential(ACTIVE_GITHUB_CRED_ID, { apiKey: 'k2' }, ownerUser)
        ).rejects.toBeInstanceOf(CredentialAccessDeniedError);
    });

    it('fails closed in StoreUserDelegatedCredential (assertDelegatedOwner) and RevokeUserDelegatedCredential when stored ownerUserId is missing or blank', async () => {
        const engine = seedEngine();
        const internals = engine as unknown as EngineInternals;

        // Tamper Alice's 3LO row to drop ownerUserId from Values
        const delegated = internals._credentials.find((c) => c.ID === DELEGATED_CRED_ID)!;
        delegated.Values = JSON.stringify({ accessToken: 'orphaned-token' });

        await expect(
            engine.StoreUserDelegatedCredential(
                {
                    providerName: 'GitHub',
                    ownerUserId: ALICE_ID,
                    principalEmail: 'alice@contoso.com',
                    accessToken: 'new-token',
                },
                uiUser
            )
        ).rejects.toBeInstanceOf(CredentialOwnerMismatchError);

        await expect(engine.RevokeUserDelegatedCredential('GitHub', uiUser)).rejects.toBeInstanceOf(
            CredentialOwnerMismatchError
        );

        // Whitespace-only ownerUserId must also fail closed
        delegated.Values = JSON.stringify({ ownerUserId: '   ', accessToken: 'orphaned-token' });

        await expect(
            engine.StoreUserDelegatedCredential(
                {
                    providerName: 'GitHub',
                    ownerUserId: ALICE_ID,
                    principalEmail: 'alice@contoso.com',
                    accessToken: 'new-token',
                },
                uiUser
            )
        ).rejects.toBeInstanceOf(CredentialOwnerMismatchError);

        await expect(engine.RevokeUserDelegatedCredential('GitHub', uiUser)).rejects.toBeInstanceOf(
            CredentialOwnerMismatchError
        );
    });
});
