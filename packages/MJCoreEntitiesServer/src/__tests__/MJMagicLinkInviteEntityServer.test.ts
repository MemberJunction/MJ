import { describe, expect, it, vi } from 'vitest';
import { MarkServerMintedCredential } from '@memberjunction/core-entities';
import { MarkServiceManagedInviteUpdate, MJMagicLinkInviteEntityServer } from '../custom/MJMagicLinkInviteEntityServer.server.js';

const minted = new WeakSet<object>();

vi.mock('@memberjunction/core-entities', () => ({
    MJMagicLinkInviteEntity: class {
        ValidateAsync() { return Promise.resolve({ Success: true, Errors: [] }); }
        async Save(options: { SkipAsyncValidation: boolean }) {
            return options.SkipAsyncValidation || (await this.ValidateAsync()).Success;
        }
        Delete() { return Promise.resolve(true); }
        RegisterResultHistoryEntry = vi.fn();
    },
    MarkServerMintedCredential: (entity: object) => { minted.add(entity); },
    HasServerMintedCredential: (entity: object) => minted.has(entity),
    ConsumeServerMintedCredential: (entity: object) => minted.delete(entity),
}));

const creatorId = 'aaaaaaaa-0000-4000-8000-000000000001';
const otherId = 'bbbbbbbb-0000-4000-8000-000000000002';
const inviteId = 'cccccccc-0000-4000-8000-000000000003';

function makeInvite(opts: {
    callerId?: string;
    isOwner?: boolean;
    storedCreatorId?: string;
    isSaved?: boolean;
    dirtyCols?: string[];
    storedStatus?: string;
    oldStatus?: string;
    status?: string;
    storedExpires?: Date;
    expiresAt?: Date;
} = {}) {
    const entity = Reflect.construct(MJMagicLinkInviteEntityServer, []) as MJMagicLinkInviteEntityServer;
    const dirtySet = new Set(opts.dirtyCols ?? []);
    const storedStatus = opts.storedStatus ?? 'Active';
    const oldStatus = opts.oldStatus ?? storedStatus;
    const storedExpires = opts.storedExpires ?? new Date('2030-01-01');
    return Object.assign(entity, {
        ID: inviteId,
        IsSaved: opts.isSaved ?? true,
        Status: opts.status ?? storedStatus,
        ExpiresAt: opts.expiresAt ?? storedExpires,
        CreatedByUserID: opts.storedCreatorId ?? creatorId,
        GetFieldByName: (name: string) => ({
            Dirty: dirtySet.has(name),
            OldValue: name === 'Status' ? oldStatus : name === 'ExpiresAt' ? storedExpires : undefined,
        }),
        ContextCurrentUser: { ID: opts.callerId ?? creatorId, IsOwner: opts.isOwner ?? false, IsActive: true },
        ProviderToUse: {
            GetEntityObject: vi.fn(async () => ({
                ID: inviteId,
                CreatedByUserID: opts.storedCreatorId ?? creatorId,
                Status: storedStatus,
                ExpiresAt: storedExpires,
                Load: async () => true,
            })),
        },
    });
}

describe('MJMagicLinkInviteEntityServer', () => {
    it('refuses direct unstamped create and allows server-minted create', async () => {
        const direct = makeInvite({ isSaved: false });
        expect(await direct.Save()).toBe(false);

        const stamped = makeInvite({ isSaved: false });
        MarkServerMintedCredential(stamped);
        expect(await stamped.Save()).toBe(true);
    });

    it('refuses ReplayOnly for non-system callers', async () => {
        const own = makeInvite({ status: 'Revoked' });
        expect(await own.Save({ ReplayOnly: true })).toBe(false);
    });

    it('allows creator revocation but refuses immutable field edits, reactivation, expiry extension, and foreign edits', async () => {
        const revoke = makeInvite({ status: 'Revoked' });
        expect(await revoke.Save()).toBe(true);

        const changeRole = makeInvite({ dirtyCols: ['RoleID'] });
        expect(await changeRole.Save()).toBe(false);

        const reactivate = makeInvite({ storedStatus: 'Revoked', oldStatus: 'Revoked', status: 'Active' });
        expect(await reactivate.Save()).toBe(false);

        const extendExpiry = makeInvite({ expiresAt: new Date('2031-01-01') });
        expect(await extendExpiry.Save()).toBe(false);

        const foreign = makeInvite({ callerId: otherId, storedCreatorId: creatorId, status: 'Revoked' });
        expect(await foreign.Save()).toBe(false);
        expect(await foreign.Delete()).toBe(false);

        const ownerRevoke = makeInvite({ callerId: otherId, isOwner: true, storedCreatorId: creatorId, status: 'Revoked' });
        expect(await ownerRevoke.Save()).toBe(true);
    });

    it('allows a service-managed update to extend, reactivate, or change another issuer\'s invite, once', async () => {
        const extend = makeInvite({ callerId: otherId, storedCreatorId: creatorId, expiresAt: new Date('2031-01-01') });
        MarkServiceManagedInviteUpdate(extend);
        expect(await extend.Save()).toBe(true);
        expect(await extend.Save()).toBe(false);

        const reactivate = makeInvite({ storedStatus: 'Expired', oldStatus: 'Expired', status: 'Active', expiresAt: new Date('2031-01-01') });
        MarkServiceManagedInviteUpdate(reactivate);
        expect(await reactivate.Save()).toBe(true);

        const changeRole = makeInvite({ dirtyCols: ['RoleID'] });
        MarkServiceManagedInviteUpdate(changeRole);
        expect(await changeRole.Save()).toBe(false);
    });
});
