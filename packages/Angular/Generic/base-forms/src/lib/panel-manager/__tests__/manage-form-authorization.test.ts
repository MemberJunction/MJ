import { describe, it, expect } from 'vitest';
import {
  AuthorizationInfo,
  AuthorizationRoleInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  MANAGE_FORM_AUTHORIZATION,
  UserCanManageForm,
} from '../manage-form-authorization';

const ROLE_DEV = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const ROLE_UI = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const AUTH_PARENT_ID = '11111111-1111-1111-1111-111111111111';
const AUTH_MANAGE_FORM_ID = 'AA5E5902-D546-464C-8AD4-D35B8065782E';

interface AuthFixtureSpec {
  id?: string;
  name?: string;
  isActive?: boolean;
  parentId?: string | null;
  roles?: Array<{ roleId: string; type: 'Allow' | 'Deny' }>;
}

function makeUser(opts: { type?: string; roleIds?: string[] }): UserInfo {
  return {
    ID: 'USER-1',
    Type: opts.type ?? 'User',
    UserRoles: (opts.roleIds ?? []).map((id) => ({ RoleID: id })),
  } as unknown as UserInfo;
}

function makeProvider(user: UserInfo | null, authSpecs: AuthFixtureSpec[]): IMetadataProvider {
  const authorizationRoles: AuthorizationRoleInfo[] = [];
  const authorizations: AuthorizationInfo[] = [];
  const provider = {
    CurrentUser: user,
    Authorizations: authorizations,
    AuthorizationRoles: authorizationRoles,
  } as unknown as IMetadataProvider;

  for (const spec of authSpecs) {
    const authId = spec.id ?? AUTH_MANAGE_FORM_ID;
    const auth = new AuthorizationInfo(
      {
        ID: authId,
        Name: spec.name ?? MANAGE_FORM_AUTHORIZATION,
        IsActive: spec.isActive ?? true,
        ParentID: spec.parentId ?? null,
      },
      provider,
    );
    authorizations.push(auth);
    for (const r of spec.roles ?? []) {
      authorizationRoles.push(
        new AuthorizationRoleInfo({
          AuthorizationID: authId,
          RoleID: r.roleId,
          Type: r.type,
        }),
      );
    }
  }
  return provider;
}

describe('UserCanManageForm', () => {
  it('fails closed when CurrentUser is missing', () => {
    const provider = makeProvider(null, [{ roles: [{ roleId: ROLE_DEV, type: 'Allow' }] }]);
    expect(UserCanManageForm(provider)).toBe(false);
  });

  it('allows Owner-type users even without an explicit role grant', () => {
    const provider = makeProvider(makeUser({ type: 'Owner', roleIds: [] }), []);
    expect(UserCanManageForm(provider)).toBe(true);
  });

  it('fails closed when the Forms: Manage Form authorization row is missing', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_DEV] }), []);
    expect(UserCanManageForm(provider)).toBe(false);
  });

  it('fails closed when the Forms: Manage Form authorization row is inactive', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_DEV] }), [
      { isActive: false, roles: [{ roleId: ROLE_DEV, type: 'Allow' }] },
    ]);
    expect(UserCanManageForm(provider)).toBe(false);
  });

  it('allows a user whose role holds Allow on Forms: Manage Form', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_DEV] }), [
      { roles: [{ roleId: ROLE_DEV, type: 'Allow' }] },
    ]);
    expect(UserCanManageForm(provider)).toBe(true);
  });

  it('denies a user whose roles do not include an Allow grant', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_UI] }), [
      { roles: [{ roleId: ROLE_DEV, type: 'Allow' }] },
    ]);
    expect(UserCanManageForm(provider)).toBe(false);
  });

  it('honours explicit Deny on the target authorization over Allow on another role', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_DEV, ROLE_UI] }), [
      {
        roles: [
          { roleId: ROLE_DEV, type: 'Allow' },
          { roleId: ROLE_UI, type: 'Deny' },
        ],
      },
    ]);
    expect(UserCanManageForm(provider)).toBe(false);
  });

  it('allows via an active ancestor authorization when no Deny exists', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_DEV] }), [
      { id: AUTH_PARENT_ID, name: 'Forms: Admin', roles: [{ roleId: ROLE_DEV, type: 'Allow' }] },
      { id: AUTH_MANAGE_FORM_ID, parentId: AUTH_PARENT_ID, roles: [] },
    ]);
    expect(UserCanManageForm(provider)).toBe(true);
  });

  it('honours explicit Deny on an ancestor even when child grants Allow', () => {
    const provider = makeProvider(makeUser({ roleIds: [ROLE_DEV, ROLE_UI] }), [
      { id: AUTH_PARENT_ID, name: 'Forms: Admin', roles: [{ roleId: ROLE_UI, type: 'Deny' }] },
      { id: AUTH_MANAGE_FORM_ID, parentId: AUTH_PARENT_ID, roles: [{ roleId: ROLE_DEV, type: 'Allow' }] },
    ]);
    expect(UserCanManageForm(provider)).toBe(false);
  });
});
