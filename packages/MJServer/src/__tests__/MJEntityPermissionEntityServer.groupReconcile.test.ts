/**
 * Saving an entity permission reconciles the entity's field rules. Inside a transaction group the
 * save only enrols the row, so the reconcile must wait until the group commits — run earlier, it
 * reads a database without the new permission and does nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject } from 'rxjs';

vi.mock('../config.js', () => ({
    ___codeGenAPIPort: 0,
    ___codeGenAPISubmissionDelay: 0,
    ___codeGenAPIURL: 'http://localhost',
}));
vi.mock('@memberjunction/core-entities-server', () => ({ ReconcileFieldPermissionsQuietly: vi.fn(), ReservePendingEntityPermission: vi.fn(() => null) }));
vi.mock('@memberjunction/network-utils', () => ({ HttpPost: vi.fn() }));

import { BaseEntity } from '@memberjunction/core';
import { MJEntityPermissionEntityServer } from '../entitySubclasses/MJEntityPermissionEntityServer.server.js';

type Notification = { success: boolean };
type ReconcileHost = { reconcileFieldPermissions(entityID: string): Promise<void> };

function newPermission(group: { TransactionNotifications$: Subject<Notification> } | null): MJEntityPermissionEntityServer {
    const row = Object.create(MJEntityPermissionEntityServer.prototype) as MJEntityPermissionEntityServer;
    const values: Record<string, unknown> = {
        EntityID: 'E1', RoleID: 'R1', Dirty: true, IsSaved: false, TransactionGroup: group,
        CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false,
        ReadRLSFilterID: null, CreateRLSFilterID: null, UpdateRLSFilterID: null, DeleteRLSFilterID: null,
    };
    for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(row, key, { value, writable: true, configurable: true });
    }
    // the metadata refresh that runs before a deferred reconcile
    Object.defineProperty(row, 'ProviderToUse', { value: { Refresh: vi.fn().mockResolvedValue(true) }, configurable: true });
    return row;
}

let reconcile: ReturnType<typeof vi.fn>;

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
    reconcile = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(MJEntityPermissionEntityServer.prototype as unknown as ReconcileHost, 'reconcileFieldPermissions').mockImplementation(reconcile);
});

describe('MJEntityPermissionEntityServer — field-rule reconcile in a transaction group', () => {
    it('reconciles right away when saved on its own', async () => {
        await newPermission(null).Save();
        expect(reconcile).toHaveBeenCalledWith('E1');
    });

    it('waits for the group to commit, then reconciles once', async () => {
        const notifications = new Subject<Notification>();
        await newPermission({ TransactionNotifications$: notifications }).Save();
        expect(reconcile).not.toHaveBeenCalled();

        notifications.next({ success: true });
        notifications.next({ success: true });
        await new Promise((r) => setTimeout(r, 0)); // the reconcile runs after an awaited metadata refresh
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(reconcile).toHaveBeenCalledWith('E1');
    });

    it('does not reconcile when the group is rolled back', async () => {
        const notifications = new Subject<Notification>();
        await newPermission({ TransactionNotifications$: notifications }).Save();
        notifications.next({ success: false });
        expect(reconcile).not.toHaveBeenCalled();
    });
});
