/**
 * Unit tests for MagicLink Phase 6:
 * - Kind = 'anonymous-embed' in MINTABLE_KINDS & ValidateInviteShape
 * - MagicLinkInviteAllowedDomain normalization, CSP frame-ancestors, Origin/Referer matching
 * - RedirectPathTemplate validation and safe substitution
 * - MintAnonymousResourceInvite, RevokeInvite, SetInviteExpiry on MagicLinkService / IServerExtensionMagicLinkService
 * - Fail-closed anonymous-embed redemption domain enforcement & 403 error code
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

interface StoredDomainRow {
    ID: string;
    InviteID: string;
    Domain: string;
}

interface StoredInviteRow {
    ID: string;
    Email: string | null;
    TokenHash: string;
    Status: string;
    IdentityMode: 'email' | 'anonymous';
    Kind: 'app-session' | 'resource-share' | 'anonymous-embed';
    ResourceTypeID: string | null;
    ResourceID: string | null;
    RedirectPathTemplate: string | null;
    ApplicationID: string;
    RoleID: string;
    InvitedByUserID: string;
    CreatedByUserID: string;
    ExpiresAt: Date;
    MaxUses: number;
    UseCount: number;
    ConsumedAt?: Date | null;
    RevokedAt?: Date | null;
    RevokedByUserID?: string | null;
    Notes?: string | null;
    NewRecord: () => void;
    Load: (id: string) => Promise<boolean>;
    Delete: () => Promise<boolean>;
    Save: () => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string };
}

const state = vi.hoisted(() => ({
    invites: [] as StoredInviteRow[],
    allowedDomainRows: [] as StoredDomainRow[],
    redemptions: [] as Array<Record<string, unknown>>,
    cachedUsers: [] as Array<{
        ID: string;
        Email: string;
        Name: string;
        Type: string;
        IsActive: boolean;
        UserRoles: Array<{ Role: string; RoleID?: string }>;
    }>,
    roles: [
        { ID: 'role-guest-id', Name: 'External Guest' },
        { ID: 'role-owner-id', Name: 'Owner' },
    ],
    applications: [{ ID: 'app-pages-id', Name: 'MJ Pages', DefaultNavItems: '', Path: 'pages' }],
    resourceTypes: [{ ID: 'rt-form-id', Name: 'Form' }],
    nextIdSeq: 1,
    failDomainSave: false,
    failInviteRollbackSave: false,
    /** Calls on the isolated provider each redemption runs its transaction on (MJ-132). */
    transactionCalls: [] as string[],
}));

/**
 * The guarded consume (`spConsumeMagicLinkInvite`): spends one use of an eligible invite and
 * returns its row, or returns no row. A redemption runs it on its isolated provider (MJ-132).
 */
const consumeInviteRow = vi.hoisted(() => (params?: unknown[]): Array<{ ID: string }> => {
    const inviteId = String(params?.[0] ?? '');
    const invite = state.invites.find((i) => i.ID === inviteId);
    if (!invite || invite.Status !== 'Active' || invite.UseCount >= invite.MaxUses || invite.ExpiresAt.getTime() <= Date.now()) {
        return [];
    }
    invite.UseCount += 1;
    invite.ConsumedAt = new Date();
    if (invite.UseCount >= invite.MaxUses) {
        invite.Status = 'Consumed';
    }
    return [{ ID: invite.ID }];
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();

    class FakeRunView {
        public async RunView<T>(params: { EntityName: string; ExtraFilter?: string }): Promise<{ Success: boolean; Results: T[]; ErrorMessage?: string }> {
            if (params.EntityName === 'MJ: Magic Link Invites') {
                const filter = params.ExtraFilter ?? '';
                const matched = state.invites.filter((row) => {
                    if (filter.includes('TokenHash')) {
                        return filter.includes(row.TokenHash);
                    }
                    if (filter.includes('ID =')) {
                        return filter.includes(row.ID);
                    }
                    return true;
                });
                return { Success: true, Results: matched as unknown as T[] };
            }
            if (params.EntityName === 'MJ: Magic Link Invite Allowed Domains') {
                const filter = params.ExtraFilter ?? '';
                const matched = state.allowedDomainRows.filter((row) => filter.includes(row.InviteID));
                return { Success: true, Results: matched as unknown as T[] };
            }
            if (params.EntityName === 'MJ: Resource Types') {
                return { Success: true, Results: state.resourceTypes as unknown as T[] };
            }
            if (params.EntityName === 'MJ: Application Roles') {
                return { Success: true, Results: [] as T[] };
            }
            return { Success: true, Results: [] as T[] };
        }
    }

    const fakeProvider = {
        PlatformKey: 'mssql',
        MJCoreSchemaName: '__mj',
        Dialect: {
            ProcedureCallSyntax: (_schema: string, name: string) => `EXEC ${name}`,
        },
        BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
        Roles: state.roles,
        Applications: state.applications,
        ExecuteSQL: async <T>(_sql: string, params?: unknown[]): Promise<T[]> => consumeInviteRow(params) as unknown as T[],
        GetEntityObject: async <T>(entityName: string): Promise<T> => {
            if (entityName === 'MJ: Magic Link Invites') {
                const copyInviteFields = (src: StoredInviteRow): Partial<StoredInviteRow> => ({
                    ID: src.ID,
                    Email: src.Email,
                    TokenHash: src.TokenHash,
                    Status: src.Status,
                    IdentityMode: src.IdentityMode,
                    Kind: src.Kind,
                    ResourceTypeID: src.ResourceTypeID,
                    ResourceID: src.ResourceID,
                    RedirectPathTemplate: src.RedirectPathTemplate,
                    ApplicationID: src.ApplicationID,
                    RoleID: src.RoleID,
                    InvitedByUserID: src.InvitedByUserID,
                    CreatedByUserID: src.CreatedByUserID,
                    ExpiresAt: src.ExpiresAt,
                    MaxUses: src.MaxUses,
                    UseCount: src.UseCount,
                    ConsumedAt: src.ConsumedAt,
                    RevokedAt: src.RevokedAt,
                    RevokedByUserID: src.RevokedByUserID,
                    Notes: src.Notes,
                });
                const row: StoredInviteRow = {
                    ID: `invite-${state.nextIdSeq++}`,
                    Email: null,
                    TokenHash: '',
                    Status: 'Active',
                    IdentityMode: 'anonymous',
                    Kind: 'anonymous-embed',
                    ResourceTypeID: null,
                    ResourceID: null,
                    RedirectPathTemplate: null,
                    ApplicationID: '',
                    RoleID: '',
                    InvitedByUserID: '',
                    CreatedByUserID: '',
                    ExpiresAt: new Date(Date.now() + 3600_000),
                    MaxUses: 1,
                    UseCount: 0,
                    NewRecord: () => undefined,
                    Load: async (id: string) => {
                        const existing = state.invites.find((i) => i.ID === id);
                        if (!existing) {
                            return false;
                        }
                        Object.assign(row, copyInviteFields(existing));
                        return true;
                    },
                    Delete: async () => {
                        state.invites = state.invites.filter((i) => i.ID !== row.ID);
                        return true;
                    },
                    Save: async () => {
                        if (state.failInviteRollbackSave && row.Status === 'Revoked') {
                            row.LatestResult = { CompleteMessage: 'simulated rollback save failure' };
                            return false;
                        }
                        const dataFields = copyInviteFields(row);
                        const idx = state.invites.findIndex((i) => i.ID === row.ID);
                        if (idx >= 0) {
                            Object.assign(state.invites[idx], dataFields);
                        } else {
                            state.invites.push({ ...row, ...dataFields });
                        }
                        return true;
                    },
                };
                return row as unknown as T;
            }
            if (entityName === 'MJ: Magic Link Invite Allowed Domains') {
                const domainRow: StoredDomainRow & { NewRecord: () => void; Save: () => Promise<boolean>; LatestResult?: { CompleteMessage?: string } } = {
                    ID: `dom-${state.nextIdSeq++}`,
                    InviteID: '',
                    Domain: '',
                    NewRecord: () => undefined,
                    Save: async () => {
                        if (state.failDomainSave) {
                            domainRow.LatestResult = { CompleteMessage: 'simulated domain insert failure' };
                            return false;
                        }
                        state.allowedDomainRows.push({
                            ID: domainRow.ID,
                            InviteID: domainRow.InviteID,
                            Domain: domainRow.Domain,
                        });
                        return true;
                    },
                };
                return domainRow as unknown as T;
            }
            if (entityName === 'MJ: Magic Link Redemptions') {
                const rec: Record<string, unknown> = {
                    NewRecord: () => undefined,
                    Save: async () => {
                        state.redemptions.push({ ...rec });
                        return true;
                    },
                };
                return rec as T;
            }
            return { NewRecord: () => undefined, Save: async () => true, Delete: async () => true } as T;
        },
    };

    return {
        ...actual,
        RunView: FakeRunView,
        Metadata: class {
            public static get Provider() {
                return fakeProvider;
            }
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: {
            SYSTEM_USER_ID: 'owner-user-1',
            get Users() {
                return state.cachedUsers;
            },
        },
    },
}));

vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            SendSingleMessage: vi.fn(async () => ({ Success: true })),
        },
    },
}));

vi.mock('@memberjunction/communication-types', () => ({
    Message: class {},
}));

vi.mock('../../config.js', () => ({
    configInfo: {
        cors: { allowedOrigins: [] },
        userHandling: { contextUserForNewUserCreation: 'owner@example.com' },
    },
}));

// A redemption provisions and consumes in one transaction on an isolated provider (MJ-132).
// Anonymous redemptions write nothing but the consume, so this fake only has to run it.
vi.mock('../../isolatedProvider.js', () => ({
    CreateIsolatedProvider: async () => ({
        PlatformKey: 'mssql',
        MJCoreSchemaName: '__mj',
        Dialect: {
            ProcedureCallSyntax: (_schema: string, name: string) => `EXEC ${name}`,
        },
        BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
        TransactionDepth: 0,
        BeginTransaction: async () => { state.transactionCalls.push('begin'); },
        CommitTransaction: async () => { state.transactionCalls.push('commit'); },
        RollbackTransaction: async () => { state.transactionCalls.push('rollback'); },
        ResetTransactionState: async () => undefined,
        ReleaseIndependentInstance: async () => { state.transactionCalls.push('release'); },
        ExecuteSQL: async <T>(_sql: string, params?: unknown[]): Promise<T[]> => {
            state.transactionCalls.push('consume');
            return consumeInviteRow(params) as unknown as T[];
        },
    }),
}));

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { UserInfo, Metadata } from '@memberjunction/core';
import type { IServerExtensionMagicLinkService } from '@memberjunction/server-extensions-core';
import type { MagicLinkConfig } from '../../config.js';
import { MagicLinkKeyManager } from '../../auth/magicLink/MagicLinkKeys.js';
import { CreateMagicLinkHandler } from '../../auth/magicLink/MagicLinkRouter.js';
import {
    BuildEmbedFrameAncestorsCsp,
    DoesEmbedOriginMatchAllowedDomains,
    NormalizeEmbedAllowedDomain,
    ResolveRedirectPathTemplate,
    ValidateAllowedEmbedDomains,
    ValidateRedirectPathTemplate,
} from '../../auth/magicLink/magicLinkCore.js';
import {
    MINTABLE_KINDS,
    MagicLinkService,
    ValidateInviteShape,
} from '../../auth/magicLink/MagicLinkService.js';

const APP_ID = 'app-pages-id';
const RESOURCE_TYPE_ID = 'rt-form-id';
const RESOURCE_ID = '33333333-3333-3333-3333-333333333333';
const ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

function makeConfig(): MagicLinkConfig {
    return {
        enabled: true,
        audience: 'mj-magic-link',
        restrictedRoleName: 'External Guest',
        grantableRoleNames: ['External Guest'],
        inviteIssuerRoleNames: ['Invite Issuer'],
        defaultExpiresInHours: 24,
        sessionTokenTtlHours: 8,
        explorerUrl: 'https://explorer.example.com',
        communicationProvider: undefined,
        fromAddress: 'noreply@example.com',
        provisioningGuard: 'block',
        rateLimitWindowMs: 60_000,
        redeemRateLimitMax: 20,
        createRateLimitMax: 20,
        anonymousUserEmail: 'anonymous@magic-link.local',
    } as MagicLinkConfig;
}

function makeOwnerUser(): UserInfo {
    return new UserInfo(null, {
        ID: 'owner-user-1',
        Email: 'owner@example.com',
        Name: 'Owner Admin',
        Type: 'Owner',
        IsActive: true,
        UserRoles: [{ UserID: 'owner-user-1', RoleID: 'role-owner-id', Role: 'Owner' }],
    });
}

function makeNonIssuerUser(): UserInfo {
    return new UserInfo(null, {
        ID: 'guest-user-2',
        Email: 'guest@example.com',
        Name: 'External Guest',
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: 'guest-user-2', RoleID: 'role-guest-id', Role: 'External Guest' }],
    });
}

describe('MagicLink Phase 6 pure helpers (anonymous-embed, AllowedDomains, RedirectPathTemplate)', () => {
    it('includes anonymous-embed in MINTABLE_KINDS and requires anonymous mode + resource + AllowedDomains', () => {
        expect(MINTABLE_KINDS).toContain('anonymous-embed');

        const missingDomains = ValidateInviteShape({
            ApplicationId: APP_ID,
            IdentityMode: 'anonymous',
            Kind: 'anonymous-embed',
            ResourceTypeID: RESOURCE_TYPE_ID,
            ResourceID: RESOURCE_ID,
        });
        expect(missingDomains.Ok).toBe(false);
        if (missingDomains.Ok === false) {
            expect(missingDomains.ErrorCode).toBe('invalid_allowed_domain');
        }

        const wildcardRejected = ValidateAllowedEmbedDomains(['*']);
        expect(wildcardRejected.Ok).toBe(false);

        const validShape = ValidateInviteShape({
            ApplicationId: APP_ID,
            IdentityMode: 'anonymous',
            Kind: 'anonymous-embed',
            ResourceTypeID: RESOURCE_TYPE_ID,
            ResourceID: RESOURCE_ID,
            AllowedDomains: ['https://Partner.Example.com/ignored-path', 'https://*.sub.example.org'],
            RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
        });
        expect(validShape).toEqual({
            Ok: true,
            Email: null,
            IdentityMode: 'anonymous',
            Kind: 'anonymous-embed',
            ResourceTypeID: RESOURCE_TYPE_ID,
            ResourceID: RESOURCE_ID,
            AllowedDomains: ['https://partner.example.com', 'https://*.sub.example.org'],
            RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
        });
    });

    it('validates AllowedDomains normalization, origin matching, and CSP frame-ancestors header emission', () => {
        expect(NormalizeEmbedAllowedDomain('javascript:alert(1)')).toBeNull();
        expect(NormalizeEmbedAllowedDomain('https://partner.example.com:8443/foo')).toBe('https://partner.example.com:8443');
        expect(NormalizeEmbedAllowedDomain('https://*.tenant.example.com')).toBe('https://*.tenant.example.com');

        const allowed = ['https://partner.example.com', 'https://*.tenant.example.com'];
        expect(DoesEmbedOriginMatchAllowedDomains('https://partner.example.com', allowed)).toBe(true);
        expect(DoesEmbedOriginMatchAllowedDomains('https://acme.tenant.example.com/widget', allowed)).toBe(true);
        expect(DoesEmbedOriginMatchAllowedDomains('https://evil.example.com', allowed)).toBe(false);
        expect(DoesEmbedOriginMatchAllowedDomains('https://tenant.example.com', allowed)).toBe(false);

        expect(BuildEmbedFrameAncestorsCsp(allowed)).toBe(
            'frame-ancestors https://partner.example.com https://*.tenant.example.com',
        );
        expect(BuildEmbedFrameAncestorsCsp([])).toBe("frame-ancestors 'none'");
    });

    it('validates and substitutes RedirectPathTemplate without allowing open redirects or traversal', () => {
        expect(ValidateRedirectPathTemplate('//evil.com').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('https://evil.com/phish').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/../admin').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/{unknownVar}').Ok).toBe(false);

        const okTemplate = ValidateRedirectPathTemplate('/embed/{resourceType}/{resourceId}?invite={inviteId}');
        expect(okTemplate).toEqual({ Ok: true, Template: '/embed/{resourceType}/{resourceId}?invite={inviteId}' });

        const resolved = ResolveRedirectPathTemplate('/embed/{resourceType}/{resourceId}', {
            resourceType: 'Form',
            resourceId: 'id/with slash',
        });
        expect(resolved).toBe('/embed/Form/id%2Fwith%20slash');

        // Finding 7: Reject backslashes, /\, control chars, percent-encoded traversal (%2e%2e / %252e%252e / %5c), and substituted '..'
        expect(ValidateRedirectPathTemplate('/\\evil.com').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed\\admin').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/%5cevil').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/%2e%2e/admin').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/%252e%252e/admin').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/\x07bell').Ok).toBe(false);
        expect(ValidateRedirectPathTemplate('/embed/%0d%0aset-cookie').Ok).toBe(false);

        expect(ResolveRedirectPathTemplate('/embed/{resourceType}/{resourceId}', { resourceType: 'Form', resourceId: '..' })).toBeNull();
        expect(ResolveRedirectPathTemplate('/embed/{resourceType}/{resourceId}', { resourceType: 'Form', resourceId: '../admin' })).toBeNull();
        expect(ResolveRedirectPathTemplate('/embed/{resourceType}/{resourceId}', { resourceType: 'Form', resourceId: '%2e%2e' })).toBeNull();
        expect(ResolveRedirectPathTemplate('/embed/{resourceType}/{resourceId}', { resourceType: 'Form', resourceId: '\\evil' })).toBeNull();
    });
});

describe('MagicLinkService Phase 6 (MintAnonymousResourceInvite, domain enforcement, RevokeInvite, SetInviteExpiry)', () => {
    beforeEach(() => {
        state.invites = [];
        state.allowedDomainRows = [];
        state.redemptions = [];
        state.failDomainSave = false;
        state.failInviteRollbackSave = false;
        state.transactionCalls = [];
        state.cachedUsers = [
            {
                ID: 'owner-user-1',
                Email: 'owner@example.com',
                Name: 'Owner Admin',
                Type: 'Owner',
                IsActive: true,
                UserRoles: [{ Role: 'Owner' }],
            },
            {
                ID: ANONYMOUS_USER_ID,
                Email: 'anonymous@magic-link.local',
                Name: 'Anonymous',
                Type: 'User',
                IsActive: true,
                UserRoles: [],
            },
        ];
        MagicLinkKeyManager.Instance.Initialize(undefined, {});
    });

    it('satisfies IServerExtensionMagicLinkService and mints anonymous-embed invites with persisted AllowedDomains + RedirectPathTemplate', async () => {
        const service = new MagicLinkService('https://api.example.com', makeConfig());
        const extService: IServerExtensionMagicLinkService = service;

        const owner = makeOwnerUser();
        const created = await extService.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                Kind: 'anonymous-embed',
                AllowedDomains: ['https://partner.example.com'],
                RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
                MaxUses: 5,
            },
            owner,
            Metadata.Provider,
        );

        expect(created.success).toBe(true);
        expect(created.rawToken).toBeDefined();
        expect(created.inviteId).toBeDefined();
        expect(state.invites).toHaveLength(1);
        expect(state.invites[0]?.Kind).toBe('anonymous-embed');
        expect(state.invites[0]?.RedirectPathTemplate).toBe('/embed/{resourceType}/{resourceId}');
        expect(state.allowedDomainRows.map((d) => d.Domain)).toEqual(['https://partner.example.com']);

        // Frame policy lookup returns matching CSP frame-ancestors without consuming uses
        const framePolicy = await service.GetEmbedFramePolicyForToken(created.rawToken!, Metadata.Provider);
        expect(framePolicy?.IsAnonymousEmbed).toBe(true);
        expect(framePolicy?.AllowedDomains).toEqual(['https://partner.example.com']);
        expect(framePolicy?.CspHeader).toBe('frame-ancestors https://partner.example.com');
        expect(state.invites[0]?.UseCount).toBe(0);
    });

    it('fails closed and revokes newly saved invite if AllowedDomains persistence fails', async () => {
        state.failDomainSave = true;
        const service = new MagicLinkService('https://api.example.com', makeConfig());
        const owner = makeOwnerUser();

        const created = await service.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                Kind: 'anonymous-embed',
                AllowedDomains: ['https://partner.example.com'],
            },
            owner,
            Metadata.Provider,
        );

        expect(created.success).toBe(false);
        expect(created.errorCode).toBe('invalid_allowed_domain');
        expect(state.invites[0]?.Status).toBe('Revoked');
    });

    it('enforces MagicLinkInviteAllowedDomain on anonymous-embed redemption and substitutes RedirectPathTemplate', async () => {
        const service = new MagicLinkService('https://api.example.com', makeConfig());
        const owner = makeOwnerUser();

        const created = await service.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                Kind: 'anonymous-embed',
                AllowedDomains: ['https://partner.example.com'],
                RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
                MaxUses: 3,
            },
            owner,
            Metadata.Provider,
        );
        expect(created.success).toBe(true);

        // Redemption from disallowed Origin fails with domain_not_allowed and does NOT consume a use
        const rejectedOrigin = await service.RedeemInvite(created.rawToken!, {
            origin: 'https://rogue.attacker.com',
            ipAddress: '198.51.100.12',
        });
        expect(rejectedOrigin.success).toBe(false);
        expect(rejectedOrigin.errorCode).toBe('domain_not_allowed');
        expect(rejectedOrigin.allowedFrameDomains).toEqual(['https://partner.example.com']);
        expect(BuildEmbedFrameAncestorsCsp(rejectedOrigin.allowedFrameDomains ?? [])).toBe('frame-ancestors https://partner.example.com');
        expect(state.invites[0]?.UseCount).toBe(0);

        // Redemption from disallowed Origin fails EVEN IF Referer matches an allowed domain (Origin takes strict precedence)
        const rejectedOriginSpoofedReferer = await service.RedeemInvite(created.rawToken!, {
            origin: 'https://rogue.attacker.com',
            referer: 'https://partner.example.com/embed',
            ipAddress: '198.51.100.12',
        });
        expect(rejectedOriginSpoofedReferer.success).toBe(false);
        expect(rejectedOriginSpoofedReferer.errorCode).toBe('domain_not_allowed');
        expect(state.invites[0]?.UseCount).toBe(0);

        // Redemption from missing Origin AND missing Referer also fails closed
        const rejectedMissing = await service.RedeemInvite(created.rawToken!, { ipAddress: '198.51.100.12' });
        expect(rejectedMissing.success).toBe(false);
        expect(rejectedMissing.errorCode).toBe('domain_not_allowed');
        // A framing rejection happens before the redemption transaction opens.
        expect(state.transactionCalls).toEqual([]);

        // Redemption when Origin is omitted but Referer matches allowed domain succeeds
        const acceptedViaReferer = await service.RedeemInvite(created.rawToken!, {
            referer: 'https://partner.example.com/dashboard',
            ipAddress: '198.51.100.12',
        });
        expect(acceptedViaReferer.success).toBe(true);
        expect(state.invites[0]?.UseCount).toBe(1);
        // The use is spent inside the redemption transaction, which commits (MJ-132).
        expect(state.transactionCalls).toEqual(['begin', 'consume', 'commit', 'release']);

        // Redemption from allowed Origin succeeds and returns resolved redirectPath + CSP frame-ancestors
        const accepted = await service.RedeemInvite(created.rawToken!, {
            origin: 'https://partner.example.com',
            ipAddress: '198.51.100.12',
        });
        expect(accepted.success).toBe(true);
        expect(accepted.token).toBeDefined();
        expect(accepted.redirectPath).toBe(`/embed/Form/${encodeURIComponent(RESOURCE_ID)}`);
        expect(accepted.allowedFrameDomains).toEqual(['https://partner.example.com']);
        expect(BuildEmbedFrameAncestorsCsp(accepted.allowedFrameDomains ?? [])).toBe('frame-ancestors https://partner.example.com');
        expect(state.invites[0]?.UseCount).toBe(2);
    });

    it('supports SetInviteExpiry and RevokeInvite via IServerExtensionMagicLinkService and blocks unauthorized callers', async () => {
        const service = new MagicLinkService('https://api.example.com', makeConfig());
        const extService: IServerExtensionMagicLinkService = service;
        const owner = makeOwnerUser();
        const nonIssuer = makeNonIssuerUser();

        const created = await extService.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                Kind: 'anonymous-embed',
                AllowedDomains: ['https://partner.example.com'],
            },
            owner,
            Metadata.Provider,
        );
        const inviteId = created.inviteId!;

        // Non-issuer cannot mint, update expiry, or revoke
        const unauthMint = await extService.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                AllowedDomains: ['https://partner.example.com'],
            },
            nonIssuer,
            Metadata.Provider,
        );
        expect(unauthMint.success).toBe(false);
        expect(unauthMint.errorCode).toBe('forbidden');

        const unauthExpiry = await extService.SetInviteExpiry(inviteId, new Date(Date.now() + 7200_000), nonIssuer, Metadata.Provider);
        expect(unauthExpiry.success).toBe(false);
        expect(unauthExpiry.errorCode).toBe('forbidden');

        const newExpiry = new Date(Date.now() + 72 * 3600_000);
        const updated = await extService.SetInviteExpiry(inviteId, newExpiry, owner, Metadata.Provider);
        expect(updated.success).toBe(true);
        expect(updated.expiresAt).toBe(newExpiry.toISOString());

        const revoked = await extService.RevokeInvite(inviteId, owner, Metadata.Provider);
        expect(revoked.success).toBe(true);
        expect(revoked.status).toBe('Revoked');

        // Redeeming a revoked invite fails with revoked
        const afterRevoke = await service.RedeemInvite(created.rawToken!, { origin: 'https://partner.example.com' });
        expect(afterRevoke.success).toBe(false);
        expect(afterRevoke.errorCode).toBe('revoked');

        // Finding 7: GetEmbedFramePolicyForToken fails closed for revoked and expired invites (never emits AllowedDomains)
        const revokedPolicy = await service.GetEmbedFramePolicyForToken(created.rawToken!, Metadata.Provider);
        expect(revokedPolicy.IsAnonymousEmbed).toBe(false);
        expect(revokedPolicy.AllowedDomains).toEqual([]);
        expect(revokedPolicy.CspHeader).toBe("frame-ancestors 'none'");

        // Expired invite also fails closed
        const expInvite = await extService.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                Kind: 'anonymous-embed',
                AllowedDomains: ['https://partner.example.com'],
            },
            owner,
            Metadata.Provider,
        );
        const storedExp = state.invites.find((i) => i.ID === expInvite.inviteId);
        if (storedExp) {
            storedExp.ExpiresAt = new Date(Date.now() - 60_000);
        }
        const expiredPolicy = await service.GetEmbedFramePolicyForToken(expInvite.rawToken!, Metadata.Provider);
        expect(expiredPolicy.IsAnonymousEmbed).toBe(false);
        expect(expiredPolicy.CspHeader).toBe("frame-ancestors 'none'");
    });

    it('Finding 7: reports explicit diagnostic when rollback revocation Save() fails after AllowedDomains persistence failure', async () => {
        state.failDomainSave = true;
        state.failInviteRollbackSave = true;
        const service = new MagicLinkService('https://api.example.com', makeConfig());
        const owner = makeOwnerUser();

        const created = await service.MintAnonymousResourceInvite(
            {
                ApplicationId: APP_ID,
                ResourceTypeID: RESOURCE_TYPE_ID,
                ResourceID: RESOURCE_ID,
                Kind: 'anonymous-embed',
                AllowedDomains: ['https://partner.example.com'],
            },
            owner,
            Metadata.Provider,
        );
        expect(created.success).toBe(false);
        expect(created.errorCode).toBe('invalid_allowed_domain');
        expect(created.error).toContain('rollback revocation also failed');
        expect(created.error).toContain('simulated rollback save failure');
    });

    it('Finding 7: supports framed iframe GET -> POST form redemption via signed nonce while keeping GET fail-closed on missing/revoked/empty domains', async () => {
        const publicUrl = 'https://api.example.com';
        const { publicRouter, service } = CreateMagicLinkHandler(publicUrl, makeConfig());
        const app = express();
        app.use('/magic-link', publicRouter);
        const server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

        try {
            const addr = server.address() as AddressInfo;
            const baseUrl = `http://127.0.0.1:${addr.port}`;
            const owner = makeOwnerUser();

            // 1. Missing or malformed token on GET /redeem ALWAYS emits frame-ancestors 'none'
            const missingRes = await fetch(`${baseUrl}/magic-link/redeem`);
            expect(missingRes.status).toBe(400);
            expect(missingRes.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");

            const malformedRes = await fetch(`${baseUrl}/magic-link/redeem?token=not-a-valid-token`);
            expect(malformedRes.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");

            // 2. Mint an active anonymous-embed invite
            const created = await service.MintAnonymousResourceInvite(
                {
                    ApplicationId: APP_ID,
                    ResourceTypeID: RESOURCE_TYPE_ID,
                    ResourceID: RESOURCE_ID,
                    Kind: 'anonymous-embed',
                    AllowedDomains: ['https://partner.example.com'],
                    RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
                    MaxUses: 5,
                },
                owner,
                Metadata.Provider,
            );
            expect(created.success).toBe(true);
            const rawToken = created.rawToken!;

            // 3. GET /redeem inside an allowed partner iframe emits frame-ancestors AllowedDomains and embeds hidden signed efn nonce
            const getOk = await fetch(`${baseUrl}/magic-link/redeem?token=${encodeURIComponent(rawToken)}`, {
                headers: { referer: 'https://partner.example.com/embed-host' },
            });
            expect(getOk.status).toBe(200);
            expect(getOk.headers.get('content-security-policy')).toBe('frame-ancestors https://partner.example.com');
            const html = await getOk.text();
            const efnMatch = /name="efn"\s+value="([^"]+)"/.exec(html);
            expect(efnMatch?.[1]).toBeTruthy();
            const signedEfn = efnMatch![1];

            // 4. POST /redeem from MJAPI same-origin landing page WITH signed efn succeeds (iframe form submit!)
            const framedPost = await fetch(`${baseUrl}/magic-link/redeem?format=json`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: publicUrl,
                    referer: `${publicUrl}/magic-link/redeem?token=${encodeURIComponent(rawToken)}`,
                },
                body: new URLSearchParams({ token: rawToken, efn: signedEfn }).toString(),
            });
            expect(framedPost.status).toBe(200);
            const framedJson = (await framedPost.json()) as { success: boolean; token?: string };
            expect(framedJson.success).toBe(true);
            expect(framedJson.token).toBeTruthy();

            // 5. POST /redeem from MJAPI same-origin WITHOUT signed efn fails closed with 403 domain_not_allowed
            const noNoncePost = await fetch(`${baseUrl}/magic-link/redeem?format=json`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: publicUrl,
                },
                body: new URLSearchParams({ token: rawToken }).toString(),
            });
            expect(noNoncePost.status).toBe(403);

            // 6. POST /redeem from rogue cross-origin EVEN WITH valid signed efn fails closed with 403 domain_not_allowed
            const rogueCrossOriginPost = await fetch(`${baseUrl}/magic-link/redeem?format=json`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: 'https://rogue.attacker.com',
                },
                body: new URLSearchParams({ token: rawToken, efn: signedEfn }).toString(),
            });
            expect(rogueCrossOriginPost.status).toBe(403);

            // 7. GET /redeem fails closed with 403 + frame-ancestors 'none' when AllowedDomains is empty EVEN IF Origin and Referer are absent
            state.allowedDomainRows = state.allowedDomainRows.filter((d) => d.InviteID !== created.inviteId);
            const emptyDomainsGet = await fetch(`${baseUrl}/magic-link/redeem?token=${encodeURIComponent(rawToken)}`);
            expect(emptyDomainsGet.status).toBe(403);
            expect(emptyDomainsGet.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");

            // 8. Revoked invite on GET /redeem emits frame-ancestors 'none' (never leaks AllowedDomains)
            state.allowedDomainRows.push({ ID: 'dom-restored', InviteID: created.inviteId!, Domain: 'https://partner.example.com' });
            await service.RevokeInvite(created.inviteId!, owner, Metadata.Provider);
            const revokedGet = await fetch(`${baseUrl}/magic-link/redeem?token=${encodeURIComponent(rawToken)}`);
            expect(revokedGet.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});
