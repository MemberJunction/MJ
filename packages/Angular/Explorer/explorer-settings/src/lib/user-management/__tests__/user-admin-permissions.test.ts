import { describe, it, expect } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import {
  AdminActorFor,
  CanAssignRole,
  CanChangeIdentityFields,
  CanChangeUserAccount,
  CanCreateUsers,
  CanDeleteUsers,
  CanManageRoles,
  IsOwner,
  UserAdminActor,
} from '../user-admin-permissions';

const ROLE_UI = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const ROLE_DEV = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const OTHER_USER = '5B1E1A4C-8D1F-4A47-9F0E-2C7C9C1E0A11';

const owner: UserAdminActor = { ID: 'A1F1E2D3-0000-4000-8000-000000000001', IsOwner: true, RoleIDs: [] };
const admin: UserAdminActor = { ID: 'A1F1E2D3-0000-4000-8000-000000000002', IsOwner: false, RoleIDs: [ROLE_DEV] };

describe('user-admin-permissions', () => {
  it('treats a space-padded Owner type as an Owner', () => {
    // User.Type is NCHAR(15): the server hands it back space-padded.
    const signedIn = new UserInfo(undefined, { ID: owner.ID, Name: 'Owner', Email: 'owner@example.com', Type: 'Owner          ', IsActive: true, UserRoles: [] });
    expect(IsOwner(AdminActorFor(signedIn))).toBe(true);
    expect(IsOwner(admin)).toBe(false);
    expect(IsOwner(null)).toBe(false);
  });

  it('reserves user creation, deletion, identity fields and role management for Owners', () => {
    for (const check of [CanCreateUsers, CanDeleteUsers, CanChangeIdentityFields, CanManageRoles]) {
      expect(check(owner)).toBe(true);
      expect(check(admin)).toBe(false);
    }
  });

  it('lets a non-Owner change only their own account', () => {
    expect(CanChangeUserAccount(admin, admin.ID.toLowerCase())).toBe(true);
    expect(CanChangeUserAccount(admin, OTHER_USER)).toBe(false);
    expect(CanChangeUserAccount(owner, OTHER_USER)).toBe(true);
  });

  it('lets a non-Owner grant or remove only the roles they hold', () => {
    expect(CanAssignRole(admin, ROLE_DEV.toLowerCase())).toBe(true);
    expect(CanAssignRole(admin, ROLE_UI)).toBe(false);
    expect(CanAssignRole(owner, ROLE_UI)).toBe(true);
    expect(CanAssignRole(null, ROLE_DEV)).toBe(false);
  });
});
