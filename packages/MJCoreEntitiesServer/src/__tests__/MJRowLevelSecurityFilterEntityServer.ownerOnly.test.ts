import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
import { MJRowLevelSecurityFilterEntityServer } from '../custom/MJRowLevelSecurityFilterEntityServer.server';

/**
 * Row-level security filters are Owner-only to write (ownerOnlyWrites.ts): a filter's text decides
 * which rows every role it is assigned to can read or change, so a non-Owner who could edit one
 * could unrestrict it for everyone.
 */

function filterAs(caller: { ID: string; Type: string }, isSaved = true): MJRowLevelSecurityFilterEntityServer {
    const filter = Object.create(MJRowLevelSecurityFilterEntityServer.prototype) as MJRowLevelSecurityFilterEntityServer;
    Object.defineProperty(filter, 'ID', { value: 'B0000000-0000-4000-8000-000000000001', configurable: true });
    Object.defineProperty(filter, 'IsSaved', { value: isSaved, configurable: true });
    Object.defineProperty(filter, 'ContextCurrentUser', { value: caller, configurable: true });
    Object.defineProperty(filter, 'RegisterResultHistoryEntry', { value: vi.fn(), configurable: true });
    return filter;
}

const DEVELOPER = { ID: '22222222-2222-2222-2222-222222222222', Type: 'User' };
const OWNER = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner' };

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Object.getPrototypeOf(MJRowLevelSecurityFilterEntityServer.prototype), 'Validate').mockReturnValue({ Success: true, Errors: [] });
});

describe('MJRowLevelSecurityFilterEntityServer — Owner-only writes', () => {
    it('refuses a non-Owner creating or changing a filter', () => {
        expect(JSON.stringify(filterAs(DEVELOPER, false).Validate().Errors)).toContain('Only an Owner may create a row-level security filter');
        expect(JSON.stringify(filterAs(DEVELOPER).Validate().Errors)).toContain('Only an Owner may change a row-level security filter');
    });

    it('lets an Owner change a filter', () => {
        expect(filterAs(OWNER).Validate().Success).toBe(true);
    });

    it('refuses a non-Owner ReplayOnly save before it reaches the write', async () => {
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        expect(await filterAs(DEVELOPER).Save({ ReplayOnly: true })).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it('refuses a non-Owner delete before it reaches the write, and lets an Owner delete', async () => {
        const deleteSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        expect(await filterAs(DEVELOPER).Delete()).toBe(false);
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(await filterAs(OWNER).Delete()).toBe(true);
        expect(deleteSpy).toHaveBeenCalledOnce();
    });
});
