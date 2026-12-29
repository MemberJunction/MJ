import { describe, expect, it, vi } from 'vitest';
import { AssertFixtureLoginCapability } from '../checks/rls-fixture-login.js';

function fixturePool(value: number | null) {
    return { query: vi.fn(async (_statement: string) => ({ recordset: [{ CanManageLogins: value }] })) };
}

describe('SQL Server RLS fixture login preflight', () => {
    it('shares one read-only check across bundles on the same pool', async () => {
        const pool = fixturePool(1);
        await Promise.all(['IT217', 'IT218', 'IT219', 'IT233'].map(id => AssertFixtureLoginCapability(pool, id)));
        expect(pool.query).toHaveBeenCalledExactlyOnceWith("SELECT HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN') AS CanManageLogins");
    });

    it('fails each affected bundle without sharing the failure with another pool', async () => {
        const pool = fixturePool(0);
        for (const id of ['IT217', 'IT219']) {
            await expect(AssertFixtureLoginCapability(pool, id)).rejects.toThrow(
                new RegExp(id + '.*lacks ALTER ANY LOGIN.*isolated SQL Server instance')
            );
        }
        expect(pool.query).toHaveBeenCalledTimes(1);
        await expect(AssertFixtureLoginCapability(fixturePool(1), 'IT219')).resolves.toBeUndefined();
    });

    it('distinguishes an indeterminate permission from a denial', async () => {
        await expect(AssertFixtureLoginCapability(fixturePool(null), 'IT218')).rejects.toThrow('could not verify ALTER ANY LOGIN');
    });

    it('allows a later setup to retry after a failed database request', async () => {
        const pool = fixturePool(1);
        pool.query.mockRejectedValueOnce(new Error('connection closed'));
        await expect(AssertFixtureLoginCapability(pool, 'IT233')).rejects.toThrow('IT233 SQL Server fixture could not check');
        await AssertFixtureLoginCapability(pool, 'IT233');
        expect(pool.query).toHaveBeenCalledTimes(2);
    });
});
