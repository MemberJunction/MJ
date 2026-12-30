import { EntitySaveOptions } from '@memberjunction/core';
import { describe, expect, it, vi } from 'vitest';
import { MJAPIKeyEntityServer } from '../custom/MJAPIKeyEntityServer.server.js';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

vi.mock('@memberjunction/core-entities', () => ({
    MJAPIKeyEntity: class {
        ValidateAsync() { return Promise.resolve({ Success: true, Errors: [] }); }
        async Save(options: { SkipAsyncValidation: boolean }) {
            return options.SkipAsyncValidation || (await this.ValidateAsync()).Success;
        }
        Delete() { return Promise.resolve(true); }
        RegisterResultHistoryEntry = vi.fn();
    },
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
    it('allows self-service creation, update and revocation', async () => {
        expect(await key(self.toUpperCase(), self, false).Save()).toBe(true);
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
        expect(await own.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
    });

    it('refuses creation for another account or a mismatched creator', async () => {
        expect(await key(other, self, false).Save()).toBe(false);
        const mismatched = key(self, self, false);
        mismatched.CreatedByUserID = other;
        expect(await mismatched.Save()).toBe(false);
    });

    it.each([[self, other], [other, self], [other, other]])('checks proposed and stored ownership (%#)', async (proposed, stored) => {
        const record = key(proposed, stored);
        record.Status = 'Revoked';
        expect(await record.Save(saveOptions({ SkipAsyncValidation: true }))).toBe(false);
        expect(await record.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
        expect(await record.Delete()).toBe(false);
    });

    it('requires an active, matching assignment target for Owners', async () => {
        const record = key(other, self, true, 'Owner');
        expect(await record.Save()).toBe(false);
        (record.ProviderToUse.GetEntityObject as ReturnType<typeof vi.fn>).mockResolvedValue({ ID: other, UserID: self, Load: async () => true, IsActive: true });
        expect(await record.Save()).toBe(true);
    });
});
