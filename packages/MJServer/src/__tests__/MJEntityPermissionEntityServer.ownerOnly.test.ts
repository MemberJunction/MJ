/**
 * Entity permissions are Owner-only to write: they decide which records each role can read,
 * create, update or delete, so a non-Owner who could write one could grant a role they hold access
 * they were never given. The rule itself lives in core-entities-server (ownerOnlyWrites); these
 * tests pin that this class — the one registered for MJ: Entity Permissions — applies it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../config.js', () => ({
    ___codeGenAPIPort: 0,
    ___codeGenAPISubmissionDelay: 0,
    ___codeGenAPIURL: 'http://localhost',
}));
vi.mock('@memberjunction/core-entities-server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities-server')>()),
    ReconcileFieldPermissionsQuietly: vi.fn(),
}));
vi.mock('@memberjunction/network-utils', () => ({ HttpPost: vi.fn() }));

import { BaseEntity } from '@memberjunction/core';
import { MJEntityPermissionEntityServer } from '../entitySubclasses/MJEntityPermissionEntityServer.server.js';

const DEVELOPER = { ID: '22222222-2222-2222-2222-222222222222', Type: 'User' };
const OWNER = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner          ' };

function permissionAs(caller: { ID: string; Type: string }, isSaved = true): MJEntityPermissionEntityServer {
    const row = Object.create(MJEntityPermissionEntityServer.prototype) as MJEntityPermissionEntityServer;
    Object.defineProperty(row, 'ID', { value: 'C0000000-0000-4000-8000-000000000001', configurable: true });
    Object.defineProperty(row, 'EntityID', { value: 'E1', configurable: true });
    Object.defineProperty(row, 'IsSaved', { value: isSaved, configurable: true });
    Object.defineProperty(row, 'ContextCurrentUser', { value: caller, configurable: true });
    Object.defineProperty(row, 'RegisterResultHistoryEntry', { value: vi.fn(), configurable: true });
    return row;
}

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Object.getPrototypeOf(MJEntityPermissionEntityServer.prototype), 'Validate').mockReturnValue({ Success: true, Errors: [] });
});

describe('MJEntityPermissionEntityServer — Owner-only writes', () => {
    it('refuses a non-Owner creating or changing an entity permission', () => {
        expect(JSON.stringify(permissionAs(DEVELOPER, false).Validate().Errors)).toContain('Only an Owner may create an entity permission');
        expect(JSON.stringify(permissionAs(DEVELOPER).Validate().Errors)).toContain('Only an Owner may change an entity permission');
    });

    it('lets an Owner change one (Type arrives space-padded)', () => {
        expect(permissionAs(OWNER).Validate().Success).toBe(true);
    });

    it('refuses a non-Owner delete and ReplayOnly save before either reaches the write', async () => {
        const deleteSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        expect(await permissionAs(DEVELOPER).Delete({})).toBe(false);
        expect(await permissionAs(DEVELOPER).Save({ ReplayOnly: true })).toBe(false);
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(saveSpy).not.toHaveBeenCalled();
    });
});
