/**
 * An entity permission saved inside a transaction group records its (entity, role) pair, so a field
 * rule for that role enrolled later in the same group is accepted although the permission is not
 * written yet. A refused save must not leave the pair behind. Uses the real registry, not a mock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject } from 'rxjs';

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
import { HasPendingEntityPermission } from '@memberjunction/core-entities-server';
import { MJEntityPermissionEntityServer } from '../entitySubclasses/MJEntityPermissionEntityServer.server.js';

const ENTITY_ID = 'E0000000-0000-4000-8000-000000000001';
const ROLE_ID = 'A0000000-0000-4000-8000-000000000001';

/** A new entity permission enrolling in `group`, saved by an Owner. */
function newPermissionInGroup(group: object): MJEntityPermissionEntityServer {
    const row = Object.create(MJEntityPermissionEntityServer.prototype) as MJEntityPermissionEntityServer;
    const values: Record<string, unknown> = {
        EntityID: ENTITY_ID, RoleID: ROLE_ID, Dirty: true, IsSaved: false, TransactionGroup: group,
        CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false,
        ReadRLSFilterID: null, CreateRLSFilterID: null, UpdateRLSFilterID: null, DeleteRLSFilterID: null,
        ActiveUser: { ID: 'owner', Type: 'Owner' },
    };
    for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(row, key, { value, writable: true, configurable: true });
    }
    return row;
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('MJEntityPermissionEntityServer.Save in a transaction group', () => {
    it('records its (entity, role) pair for field rules later in the same group', async () => {
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const group = { TransactionNotifications$: new Subject<{ success: boolean }>() };

        expect(await newPermissionInGroup(group).Save()).toBe(true);

        expect(HasPendingEntityPermission(group, ENTITY_ID, ROLE_ID)).toBe(true);
        expect(HasPendingEntityPermission({}, ENTITY_ID, ROLE_ID)).toBe(false);
    });

    it('releases the pair when the save is refused, so no field rule can rely on it', async () => {
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(false);
        const group = { TransactionNotifications$: new Subject<{ success: boolean }>() };

        expect(await newPermissionInGroup(group).Save()).toBe(false);

        expect(HasPendingEntityPermission(group, ENTITY_ID, ROLE_ID)).toBe(false);
    });
});
