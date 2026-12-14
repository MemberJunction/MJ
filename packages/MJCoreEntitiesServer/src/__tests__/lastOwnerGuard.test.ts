import { describe, it, expect, vi, beforeEach } from 'vitest';

import { UserCache } from '@memberjunction/sqlserver-dataprovider';

// The real ID with no user cache loaded: the system user must be recognized on a cold cache.
const SYSTEM_ID = UserCache.Instance.SYSTEM_USER_ID.toLowerCase();
const ALICE = '22222222-2222-2222-2222-222222222222';
const BOB = '33333333-3333-3333-3333-333333333333';

const runViewResult: { Success: boolean; Results: Array<{ ID: string; Type: string; IsActive: boolean }> } = { Success: true, Results: [] };

vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    RunView: class {
        public async RunView(): Promise<typeof runViewResult> {
            return runViewResult;
        }
    },
}));

import { LAST_OWNER_REFUSED, LAST_OWNER_UNVERIFIABLE, LastOwnerRefusal, LeavesActiveOwners } from '../custom/lastOwnerGuard.js';

const activeOwner = { Type: 'Owner          ', IsActive: true };

describe('lastOwnerGuard', () => {
    beforeEach(() => {
        runViewResult.Success = true;
        runViewResult.Results = [];
    });

    it('treats demotion, deactivation and deletion of an active Owner as leaving the Owner set', () => {
        expect(LeavesActiveOwners(ALICE, activeOwner, { Type: 'User', IsActive: true })).toBe(true);
        expect(LeavesActiveOwners(ALICE, activeOwner, { Type: 'Owner', IsActive: false })).toBe(true);
        expect(LeavesActiveOwners(ALICE, activeOwner, null)).toBe(true);
    });

    it('ignores writes that keep an Owner active, users who were not active Owners, and the system user', () => {
        expect(LeavesActiveOwners(ALICE, activeOwner, { Type: 'Owner', IsActive: true })).toBe(false);
        expect(LeavesActiveOwners(ALICE, { Type: 'User', IsActive: true }, null)).toBe(false);
        expect(LeavesActiveOwners(ALICE, { Type: 'Owner', IsActive: false }, null)).toBe(false);
        expect(LeavesActiveOwners(SYSTEM_ID.toUpperCase(), activeOwner, null)).toBe(false);
    });

    it('refuses when the only other active Owner is the system user', async () => {
        runViewResult.Results = [{ ID: SYSTEM_ID, Type: 'Owner', IsActive: true }, { ID: BOB, Type: 'User', IsActive: true }];
        expect(await LastOwnerRefusal(ALICE, null, null)).toBe(LAST_OWNER_REFUSED);
    });

    it('allows the change when another active human Owner exists', async () => {
        runViewResult.Results = [{ ID: SYSTEM_ID, Type: 'Owner', IsActive: true }, { ID: BOB, Type: 'Owner          ', IsActive: true }];
        expect(await LastOwnerRefusal(ALICE, null, null)).toBeNull();
    });

    it('fails closed when the Owner count cannot be read', async () => {
        runViewResult.Success = false;
        expect(await LastOwnerRefusal(ALICE, null, null)).toBe(LAST_OWNER_UNVERIFIABLE);
    });
});
