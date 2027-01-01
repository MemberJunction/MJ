/**
 * MagicLinkService revoke / expiry management saved through the real `MJMagicLinkInviteEntityServer`
 * subclass, so its write rules (creator-only edits, no later expiry, no reactivation, immutable
 * columns) apply exactly as they do at runtime. Only the generated base class is replaced, with an
 * in-memory record that tracks dirty fields and old values.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

interface StoredInvite {
    ID: string;
    TokenHash: string;
    RoleID: string;
    ApplicationID: string;
    CreatedByUserID: string;
    Status: string;
    ExpiresAt: Date;
    MaxUses: number;
    UseCount: number;
}

const state = vi.hoisted(() => ({ invites: new Map<string, StoredInvite>() }));

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    const TRACKED = ['ID', 'TokenHash', 'RoleID', 'ApplicationID', 'CreatedByUserID', 'Status', 'ExpiresAt', 'MaxUses', 'UseCount'] as const;
    /** In-memory stand-in for the generated invite entity: Load/Save against a map, with field dirty tracking. */
    class InMemoryInviteBase {
        [key: string]: string | number | boolean | Date | object | null | undefined;
        IsSaved = false;
        LatestResult: { CompleteMessage: string } | undefined;
        private loaded: Record<string, string | number | boolean | Date | object | null | undefined> = {};
        async Load(id: string): Promise<boolean> {
            const row = state.invites.get(id);
            if (!row) return false;
            Object.assign(this, row);
            this.loaded = { ...row };
            this.IsSaved = true;
            return true;
        }
        GetFieldByName(name: string) {
            const oldValue = this.loaded[name];
            const current = this[name];
            const same = oldValue instanceof Date && current instanceof Date
                ? oldValue.getTime() === current.getTime()
                : oldValue === current;
            return { Dirty: !same, OldValue: oldValue };
        }
        async ValidateAsync() {
            return { Success: true, Errors: [] as Array<{ Message: string }> };
        }
        async Save(): Promise<boolean> {
            const validation = await this.ValidateAsync();
            if (!validation.Success) {
                this.LatestResult = { CompleteMessage: 'refused by validation' };
                return false;
            }
            const row = Object.fromEntries(TRACKED.map((k) => [k, this[k]])) as object as StoredInvite;
            state.invites.set(row.ID, row);
            this.loaded = { ...row };
            return true;
        }
        RegisterResultHistoryEntry(result: { Message: string }): void {
            this.LatestResult = { CompleteMessage: result.Message };
        }
    }
    return { ...actual, MJMagicLinkInviteEntity: InMemoryInviteBase };
});
vi.mock('@memberjunction/core-entities-server', () =>
    import('../../../MJCoreEntitiesServer/src/custom/MJMagicLinkInviteEntityServer.server.js'),
);
vi.mock('@memberjunction/generic-database-provider', () => ({ UserCache: { Instance: { Users: [] } } }));
vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: { Instance: { Config: vi.fn(async () => undefined), SendSingleMessage: vi.fn(async () => ({ Success: true })) } },
}));
vi.mock('@memberjunction/communication-types', () => ({ Message: class {} }));
vi.mock('../config.js', () => ({ configInfo: { cors: { allowedOrigins: [] } } }));
vi.mock('../isolatedProvider.js', () => ({
    CreateIsolatedProvider: async () => {
        throw new Error('provisioning is not exercised in this suite');
    },
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MarkServiceManagedInviteUpdate, MJMagicLinkInviteEntityServer } from '@memberjunction/core-entities-server';
import type { MagicLinkConfig } from '../config.js';
import { MagicLinkService } from '../auth/magicLink/MagicLinkService.js';

const INVITE_ID = '7d0c4a52-3f1e-4d55-9a4e-0f2b8c6e1a01';
const HOUR_MS = 3_600_000; // one hour, for readable expiry offsets

function makeIssuer(id: string): UserInfo {
    return { ID: id, Email: `${id}@example.com`, Type: 'User', IsActive: true, IsOwner: false, UserRoles: [{ Role: 'Invite Issuer' }] } as object as UserInfo;
}
const creator = makeIssuer('1a5f8c3e-2b7d-4e91-8c06-3d4e5f6a7b01');
const otherIssuer = makeIssuer('2b6a9d4f-3c8e-4fa2-9d17-4e5f6a7b8c02');

function makeConfig(): MagicLinkConfig {
    return { enabled: true, audience: 'mj-magic-link', inviteIssuerRoleNames: ['Invite Issuer'] } as MagicLinkConfig;
}

/** A provider whose invite objects are real `MJMagicLinkInviteEntityServer` instances bound to the requesting user. */
function makeProvider(): IMetadataProvider {
    const provider = {
        GetEntityObject: async (_entityName: string, user: UserInfo) => {
            const entity = Reflect.construct(MJMagicLinkInviteEntityServer, []) as MJMagicLinkInviteEntityServer;
            Object.defineProperty(entity, 'ContextCurrentUser', { value: user });
            Object.defineProperty(entity, 'ProviderToUse', { value: provider });
            return entity;
        },
    };
    return provider as object as IMetadataProvider;
}

function seedInvite(status: string, expiresAt: Date): void {
    state.invites.set(INVITE_ID, {
        ID: INVITE_ID, TokenHash: 'hash', RoleID: 'role', ApplicationID: 'app', CreatedByUserID: creator.ID,
        Status: status, ExpiresAt: expiresAt, MaxUses: 1, UseCount: 0,
    });
}

describe('MagicLinkService invite management through the invite entity rules', () => {
    let service: MagicLinkService;
    let provider: IMetadataProvider;

    beforeEach(() => {
        state.invites.clear();
        service = new MagicLinkService('https://api.example.com', makeConfig());
        provider = makeProvider();
    });

    it('lets the creator extend an active invite', async () => {
        seedInvite('Active', new Date(Date.now() + HOUR_MS));
        const later = new Date(Date.now() + 48 * HOUR_MS);
        const result = await service.UpdateInviteExpiry(INVITE_ID, later, creator, provider);
        expect(result.success).toBe(true);
        expect(state.invites.get(INVITE_ID)?.ExpiresAt.getTime()).toBe(later.getTime());
    });

    it('lets the creator extend an expired invite, making it active again', async () => {
        seedInvite('Expired', new Date(Date.now() - HOUR_MS));
        const result = await service.UpdateInviteExpiry(INVITE_ID, new Date(Date.now() + 24 * HOUR_MS), creator, provider);
        expect(result.success).toBe(true);
        expect(state.invites.get(INVITE_ID)?.Status).toBe('Active');
    });

    it("lets an issuer revoke another issuer's invite", async () => {
        seedInvite('Active', new Date(Date.now() + HOUR_MS));
        const result = await service.RevokeInvite(INVITE_ID, otherIssuer, provider);
        expect(result.success).toBe(true);
        expect(state.invites.get(INVITE_ID)?.Status).toBe('Revoked');
    });

    it('lets the creator shorten an invite and revoke it', async () => {
        seedInvite('Active', new Date(Date.now() + 48 * HOUR_MS));
        const sooner = new Date(Date.now() + HOUR_MS);
        expect((await service.UpdateInviteExpiry(INVITE_ID, sooner, creator, provider)).success).toBe(true);
        expect((await service.RevokeInvite(INVITE_ID, creator, provider)).success).toBe(true);
        expect(state.invites.get(INVITE_ID)?.Status).toBe('Revoked');
    });

    it('still refuses a direct later expiry or a change by another issuer without going through the service', async () => {
        seedInvite('Active', new Date(Date.now() + HOUR_MS));
        const extend = await provider.GetEntityObject<MJMagicLinkInviteEntityServer>('MJ: Magic Link Invites', creator);
        await extend.Load(INVITE_ID);
        extend.ExpiresAt = new Date(Date.now() + 48 * HOUR_MS);
        expect(await extend.Save()).toBe(false);

        const revoke = await provider.GetEntityObject<MJMagicLinkInviteEntityServer>('MJ: Magic Link Invites', otherIssuer);
        await revoke.Load(INVITE_ID);
        revoke.Status = 'Revoked';
        expect(await revoke.Save()).toBe(false);
        expect(state.invites.get(INVITE_ID)?.Status).toBe('Active');
    });

    it('keeps identifying columns fixed on a service-managed update', async () => {
        seedInvite('Active', new Date(Date.now() + HOUR_MS));
        const invite = await provider.GetEntityObject<MJMagicLinkInviteEntityServer>('MJ: Magic Link Invites', creator);
        await invite.Load(INVITE_ID);
        invite.RoleID = 'another-role';
        MarkServiceManagedInviteUpdate(invite);
        expect(await invite.Save()).toBe(false);
        expect(state.invites.get(INVITE_ID)?.RoleID).toBe('role');
    });
});
