/**
 * A field rule needs its role to have an entity permission on the entity. In a transaction group
 * the entity permission and the field rule are checked as they enrol and written together, so a
 * new entity permission enrolled earlier in the same group must satisfy the field rule's check.
 */
import { describe, it, expect } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { HasPendingEntityPermission, ReservePendingEntityPermission } from '../custom/pendingEntityPermissions';
import { MJEntityFieldPermissionEntityServer } from '../custom/MJEntityFieldPermissionEntityServer.server';

const ENTITY_ID = 'E0000000-0000-4000-8000-000000000001';
const ROLE_ID = 'A0000000-0000-4000-8000-000000000001';
const OTHER_ROLE_ID = 'A0000000-0000-4000-8000-000000000002';

/** An entity with no stored entity permissions, as loaded metadata would describe it. */
const entityWithoutPermissions = { ID: ENTITY_ID, Name: 'Widgets', Permissions: [] } as unknown as EntityInfo;

describe('pending entity permissions in a transaction group', () => {
    it('records a pair for its group only, matching IDs regardless of case', () => {
        const group = {};
        ReservePendingEntityPermission(group, ENTITY_ID, ROLE_ID);
        expect(HasPendingEntityPermission(group, ENTITY_ID.toLowerCase(), ROLE_ID.toLowerCase())).toBe(true);
        expect(HasPendingEntityPermission(group, ENTITY_ID, OTHER_ROLE_ID)).toBe(false);
        expect(HasPendingEntityPermission({}, ENTITY_ID, ROLE_ID)).toBe(false);
    });

    it('forgets a pair whose enrolment was refused', () => {
        const group = {};
        const release = ReservePendingEntityPermission(group, ENTITY_ID, ROLE_ID);
        release?.();
        expect(HasPendingEntityPermission(group, ENTITY_ID, ROLE_ID)).toBe(false);
    });

    it('records nothing outside a group', () => {
        expect(ReservePendingEntityPermission(null, ENTITY_ID, ROLE_ID)).toBeNull();
    });
});

describe('MJEntityFieldPermissionEntityServer.EntityPermissionRequiredRejectionReason', () => {
    it('refuses a field rule for a role with no entity permission', () => {
        expect(MJEntityFieldPermissionEntityServer.EntityPermissionRequiredRejectionReason(entityWithoutPermissions, ROLE_ID)).toMatch(
            /no entity permission/
        );
    });

    it('accepts it when the same group enrolled an entity permission for that role first', () => {
        const group = {};
        ReservePendingEntityPermission(group, ENTITY_ID, ROLE_ID);
        expect(MJEntityFieldPermissionEntityServer.EntityPermissionRequiredRejectionReason(entityWithoutPermissions, ROLE_ID, group)).toBeNull();
    });

    it('still refuses when the pending entity permission is for another role or another group', () => {
        const group = {};
        ReservePendingEntityPermission(group, ENTITY_ID, OTHER_ROLE_ID);
        expect(MJEntityFieldPermissionEntityServer.EntityPermissionRequiredRejectionReason(entityWithoutPermissions, ROLE_ID, group)).not.toBeNull();
        expect(MJEntityFieldPermissionEntityServer.EntityPermissionRequiredRejectionReason(entityWithoutPermissions, ROLE_ID, {})).not.toBeNull();
    });
});
