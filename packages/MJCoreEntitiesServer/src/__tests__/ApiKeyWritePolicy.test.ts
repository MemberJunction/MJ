import { describe, expect, it, vi } from 'vitest';
import { MJAPIKeyEntityServer } from '../custom/MJAPIKeyEntityServer.server.js';
import { MarkServerMintedCredential } from '@memberjunction/core-entities';

const minted = new WeakSet<object>();

vi.mock('@memberjunction/core-entities', () => ({
    MJAPIKeyEntity: class {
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

const self = 'aaaaaaaa-0000-4000-8000-000000000001';
const other = 'bbbbbbbb-0000-4000-8000-000000000002';
const keyID = 'cccccccc-0000-4000-8000-000000000003';

function key(userID = self, stored = self, isSaved = true, type = 'User') {
    const entity: MJAPIKeyEntityServer = Reflect.construct(MJAPIKeyEntityServer, []);
    const original = { Status: 'Active', ExpiresAt: new Date('2030-01-01'), Hash: 'original', KeyPrefix: 'prefix' };
    return Object.assign(entity, {
        ...original, original,
        GetFieldByName: (name: keyof typeof original) => ({ OldValue: original[name] }),
        ID: keyID, IsSaved: isSaved, UserID: userID, CreatedByUserID: self,
        ContextCurrentUser: { ID: self, Type: type },
        ProviderToUse: { GetEntityObject: vi.fn(async () => ({
            ...original, ID: keyID, UserID: stored, IsActive: false, Load: async () => true,
        })) },
    });
}

describe('API key lifecycle', () => {
    it('allows server-minted self-service creation, update and revocation, and refuses unstamped create', async () => {
        // Direct unstamped create is refused
        expect(await key(self.toUpperCase(), self, false).Save()).toBe(false);
        // Server-minted create succeeds
        const mintedKey = key(self.toUpperCase(), self, false);
        MarkServerMintedCredential(mintedKey);
        expect(await mintedKey.Save()).toBe(true);
        const own = key();
        own.Status = 'Revoked';
        expect(await own.Save()).toBe(true);
        expect(await key().Delete()).toBe(true);
    });

    it('keeps revocations permanent and expiry changes one-way', async () => {
        const revoked = key();
        revoked.original.Status = 'Revoked';
        expect(await revoked.Save()).toBe(false);
        const own = key();
        Object.assign(own, { ExpiresAt: null });
        expect(await own.Save()).toBe(false);
        own.ExpiresAt = new Date('2031-01-01');
        expect(await own.Save()).toBe(false);
        own.ExpiresAt = new Date('2029-01-01');
        expect(await own.Save()).toBe(true);
    });

    it.each(['Hash', 'KeyPrefix'] as const)('refuses changes to %s', async field => {
        const own = key();
        own[field] = 'replacement';
        expect(await own.Save({ ReplayOnly: true })).toBe(false);
    });

    it('refuses creation for another account or a forged creator', async () => {
        expect(await key(other, self, false).Save()).toBe(false);
        const forged = key(self, self, false);
        forged.CreatedByUserID = other;
        expect(await forged.Save()).toBe(false);
    });

    it.each([[self, other], [other, self], [other, other]])('checks proposed and stored ownership (%#)', async (proposed, stored) => {
        const record = key(proposed, stored);
        record.Status = 'Revoked';
        expect(await record.Save({ SkipAsyncValidation: true })).toBe(false);
        expect(await record.Save({ ReplayOnly: true })).toBe(false);
        expect(await record.Delete()).toBe(false);
    });

    it('requires an active, matching assignment target for Owners on create, reassign, or reactivate, but allows revoking a deactivated user key', async () => {
        // Reassigning from self to inactive other user must fail
        const reassign = key(other, self, true, 'Owner');
        expect(await reassign.Save()).toBe(false);
        reassign.ProviderToUse.GetEntityObject.mockResolvedValue({ ID: other, UserID: self, Load: async () => true, IsActive: true });
        expect(await reassign.Save()).toBe(true);

        // Revoking an existing key belonging to a deactivated user must succeed
        const revokeDeactivated = key(other, other, true, 'Owner');
        revokeDeactivated.Status = 'Revoked';
        revokeDeactivated.ProviderToUse.GetEntityObject.mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: API Keys') {
                return { ID: keyID, UserID: other, Status: 'Active', Load: async () => true };
            }
            return { ID: other, IsActive: false, Load: async () => true };
        });
        expect(await revokeDeactivated.Save()).toBe(true);

        // Reactivating a revoked key belonging to a deactivated user must fail
        const reactivateDeactivated = key(other, other, true, 'Owner');
        reactivateDeactivated.original.Status = 'Revoked';
        reactivateDeactivated.Status = 'Active';
        reactivateDeactivated.ProviderToUse.GetEntityObject.mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: API Keys') {
                return { ID: keyID, UserID: other, Status: 'Revoked', Load: async () => true };
            }
            return { ID: other, IsActive: false, Load: async () => true };
        });
        expect(await reactivateDeactivated.Save()).toBe(false);
    });
});
