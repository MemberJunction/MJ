import { describe, it, expect } from 'vitest';
import { EntityPermissionInfo } from '@memberjunction/core';
import { MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { EntityPermissionMatrixComponent } from './entity-permission-matrix.component';

/**
 * DOM coverage for <mj-entity-permission-matrix>, the Entities form's role × CRUD Security matrix.
 * The point: a Deny row's checked operations are refusals and must never render as green grants.
 */

const ADMIN = 'aaaaaaaa-0000-0000-0000-000000000001';
const CONTRACTOR = 'aaaaaaaa-0000-0000-0000-000000000002';
const ROLES = [{ ID: ADMIN, Name: 'Admins' }, { ID: CONTRACTOR, Name: 'Contractors' }];

const permission = (over: Record<string, unknown>) =>
    new EntityPermissionInfo({
        ID: 'p-' + String(over['RoleID']),
        CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: false,
        ReadRLSFilterID: null, CreateRLSFilterID: null, UpdateRLSFilterID: null, DeleteRLSFilterID: null,
        ...over,
    });

const render = (Permissions: EntityPermissionInfo[]) =>
    renderComponentFixture(EntityPermissionMatrixComponent, {
        imports: [MJEmptyStateComponent],
        declarations: [EntityPermissionMatrixComponent],
        inputs: { Permissions, Roles: ROLES },
    });

/** The four CRUD cells of the row whose role cell contains `roleName`. */
const cellsFor = (f: ReturnType<typeof render>, roleName: string) => {
    const row = queryAll(f, 'tbody tr').find((r) => r.querySelector('th')?.textContent?.includes(roleName));
    return Array.from(row?.querySelectorAll('td.epm-center') ?? []);
};

describe('EntityPermissionMatrixComponent (DOM)', () => {
    const allow = permission({ RoleID: ADMIN, Type: 'Allow', CanRead: true, CanUpdate: true, ReadRLSFilterID: 'f1' });
    const deny = permission({ RoleID: CONTRACTOR, Type: 'Deny', CanDelete: true, ReadRLSFilterID: 'f2' });

    it('renders a Deny row\'s checked operation as denied, not as a grant', () => {
        const f = render([allow, deny]);
        const [create, read, update, del] = cellsFor(f, 'Contractors');
        expect(del.querySelector('i')?.className).toContain('epm-denied');
        expect(del.querySelector('i')?.className).toContain('fa-ban');
        expect(del.querySelector('i')?.className).not.toContain('epm-allowed');
        expect(del.textContent).toContain('Delete denied');
        for (const cell of [create, read, update]) {
            expect(cell.querySelector('i')?.className).toContain('epm-not-denied');
        }
        expect(queryAll(f, 'tbody tr')[1].querySelector('.epm-allowed')).toBeNull();
    });

    it('labels the Deny row and explains Deny in a legend', () => {
        const f = render([allow, deny]);
        const rows = queryAll(f, 'tbody tr');
        expect(rows[1].classList).toContain('epm-row-deny');
        expect(rows[1].querySelector('.epm-deny-pill')?.textContent?.trim()).toBe('Deny');
        expect(rows[0].querySelector('.epm-deny-pill')).toBeNull();
        expect(query(f, '.epm-legend')?.textContent).toContain('overriding Allow rows');
    });

    it('renders an Allow row as grants with accessible text, and its RLS filters', () => {
        const f = render([allow]);
        const [create, read] = cellsFor(f, 'Admins');
        expect(read.querySelector('i')?.className).toContain('epm-allowed');
        expect(read.textContent).toContain('Read allowed');
        expect(create.textContent).toContain('Create not granted');
        expect(query(f, '.epm-rls-badge')?.textContent).toBe('R');
        expect(query(f, '.epm-legend')).toBeNull();
    });

    it('says RLS does not apply to a Deny row instead of listing its filters', () => {
        const f = render([deny]);
        expect(query(f, '.epm-rls-badge')).toBeNull();
        expect(query(f, '.epm-rls')?.textContent).toContain('Not applicable');
    });

    it('shows the empty state when there are no permission rows', () => {
        const f = render([]);
        expect(query(f, 'mj-empty-state')).not.toBeNull();
    });
});
