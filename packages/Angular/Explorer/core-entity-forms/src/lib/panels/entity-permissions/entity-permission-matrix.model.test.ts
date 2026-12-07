import { describe, it, expect } from 'vitest';
import { BuildEntityPermissionMatrixRows, DescribeEntityPermissionCell } from './entity-permission-matrix.model';

const flags = { CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: true };

describe('DescribeEntityPermissionCell', () => {
    it.each([
        [false, true, 'allowed', 'Delete allowed'],
        [false, false, 'not-granted', 'Delete not granted'],
        [true, true, 'denied', 'Delete denied'],
        [true, false, 'not-denied', 'Delete not affected by this Deny row'],
    ])('IsDeny=%s, flag=%s → %s', (IsDeny, CanDelete, state, label) => {
        const cell = DescribeEntityPermissionCell({ ...flags, IsDeny, CanDelete }, 'Delete');
        expect(cell.State).toBe(state);
        expect(cell.Label).toBe(label);
    });
});

describe('BuildEntityPermissionMatrixRows', () => {
    const base = {
        ID: 'p1', RoleID: 'R1', ...flags,
        ReadRLSFilterID: 'f1', CreateRLSFilterID: '', UpdateRLSFilterID: '', DeleteRLSFilterID: 'f4',
    };

    it('names the role case-insensitively and lists an Allow row\'s RLS filters', () => {
        const [row] = BuildEntityPermissionMatrixRows([{ ...base, IsDeny: false }], [{ ID: 'r1', Name: 'Admins' }]);
        expect(row.RoleName).toBe('Admins');
        expect(row.RlsBadges.map((b) => b.Code)).toEqual(['R', 'D']);
        expect(row.Cells.map((c) => c.State)).toEqual(['not-granted', 'not-granted', 'not-granted', 'allowed']);
    });

    it('omits RLS filters on a Deny row and marks its set flags denied', () => {
        const [row] = BuildEntityPermissionMatrixRows([{ ...base, IsDeny: true }], []);
        expect(row.RoleName).toBe('Unknown');
        expect(row.IsDeny).toBe(true);
        expect(row.RlsBadges).toEqual([]);
        expect(row.Cells.map((c) => c.State)).toEqual(['not-denied', 'not-denied', 'not-denied', 'denied']);
    });
});
