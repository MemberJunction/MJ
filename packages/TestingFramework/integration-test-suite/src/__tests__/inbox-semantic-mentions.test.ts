import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { StorageAccessEvaluator } from '@memberjunction/storage';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import { GrantRevocableStorageRead } from '../checks/inbox-semantic-mentions.checks.js';
import type { AccountFixture } from '../checks/storage.checks.js';

it('IT254.SM2 keeps the baseline grant through owner revocation so the account never reopens', async () => {
    const owner = { ID: randomUUID(), UserRoles: [] } as UserInfo;
    const ctx = {
        User: { ID: randomUUID(), UserRoles: [] } as UserInfo,
        Provider: { GetEntityObject: async () => ({ NewRecord: vi.fn(), Save: async () => true, Delete: async () => true }) },
    } as IntegrationCheckContext;
    const fixture = { Account: { ID: randomUUID() }, Permissions: [], CreatedCredential: null } as AccountFixture;
    const evaluator = StorageAccessEvaluator.Instance;
    const read = vi.spyOn(evaluator, 'UserCanAccessAccount').mockImplementation(async (_, user, access) =>
        evaluator.GrantsAccess(fixture.Permissions, user, access));
    try {
        // An account with no grants is closed to everyone but Owners and the system user.
        expect(evaluator.GrantsAccess([], owner, 'Read')).toBe(false);
        const revoke = await GrantRevocableStorageRead(ctx, fixture, owner);
        expect(evaluator.GrantsAccess(fixture.Permissions, owner, 'Read')).toBe(true);
        await revoke();
        expect(read).toHaveBeenCalledWith(fixture.Account.ID, owner, 'Read', ctx.Provider);
        expect(evaluator.GrantsAccess(fixture.Permissions, owner, 'Read')).toBe(false);
        expect(fixture.Permissions).toMatchObject([{ UserID: ctx.User.ID, CanRead: true, CanWrite: false }]);
    } finally {
        read.mockRestore();
    }
});
