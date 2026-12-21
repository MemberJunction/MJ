import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
import { MJEntityFieldPermissionEntityServer } from '../custom/MJEntityFieldPermissionEntityServer.server';

/**
 * Field permissions are Owner-only to write (ownerOnlyWrites.ts): they decide which columns a role
 * can read, update or create.
 */

function ruleAs(caller: { ID: string; Type: string }, isSaved = true): MJEntityFieldPermissionEntityServer {
    const rule = Object.create(MJEntityFieldPermissionEntityServer.prototype) as MJEntityFieldPermissionEntityServer;
    Object.defineProperty(rule, 'ID', { value: 'F0000000-0000-4000-8000-000000000001', configurable: true });
    Object.defineProperty(rule, 'RoleID', { value: 'R0000000-0000-4000-8000-000000000001', configurable: true });
    Object.defineProperty(rule, 'IsSaved', { value: isSaved, configurable: true });
    Object.defineProperty(rule, 'ContextCurrentUser', { value: caller, configurable: true });
    Object.defineProperty(rule, 'RegisterResultHistoryEntry', { value: vi.fn(), configurable: true });
    return rule;
}

const DEVELOPER = { ID: '22222222-2222-2222-2222-222222222222', Type: 'User' };
const OWNER = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner          ' };

beforeEach(() => {
    vi.restoreAllMocks();
    // Only the Owner rule is under test: the inherited checks and the rule's own field checks pass.
    vi.spyOn(Object.getPrototypeOf(MJEntityFieldPermissionEntityServer.prototype), 'Validate').mockReturnValue({ Success: true, Errors: [] });
    vi.spyOn(MJEntityFieldPermissionEntityServer.prototype as unknown as { resolveTarget: () => null }, 'resolveTarget').mockReturnValue(null);
    vi.spyOn(MJEntityFieldPermissionEntityServer, 'SystemUserRoleRejectionReason').mockReturnValue(null);
});

describe('MJEntityFieldPermissionEntityServer — Owner-only writes', () => {
    it('refuses a non-Owner creating or changing a field rule', () => {
        expect(JSON.stringify(ruleAs(DEVELOPER, false).Validate().Errors)).toContain('Only an Owner may create a field permission');
        expect(JSON.stringify(ruleAs(DEVELOPER).Validate().Errors)).toContain('Only an Owner may change a field permission');
    });

    it('lets an Owner change a field rule (Type arrives space-padded)', () => {
        expect(ruleAs(OWNER).Validate().Success).toBe(true);
    });

    it('refuses a non-Owner ReplayOnly save before it reaches the write', async () => {
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        expect(await ruleAs(DEVELOPER).Save({ ReplayOnly: true })).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it('refuses a non-Owner delete before it reaches the write', async () => {
        const deleteSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        expect(await ruleAs(DEVELOPER).Delete()).toBe(false);
        expect(deleteSpy).not.toHaveBeenCalled();
    });
});
