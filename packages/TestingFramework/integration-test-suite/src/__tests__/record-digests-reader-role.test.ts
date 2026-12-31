import { describe, expect, it } from 'vitest';
import { EntityInfo, UserInfo, type IMetadataProvider, type RoleInfo } from '@memberjunction/core';
import { ResolveReaderRoleID } from '../checks/record-digests.checks';

const SYSTEM = { ID: '11111111-1111-4111-8111-111111111111', Name: 'System' };
const DENIED = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Denied' };
const READER = { ID: '33333333-3333-4333-8333-33333333aaaa', Name: 'Reader' };
const provider = { Roles: [SYSTEM, DENIED, READER] as RoleInfo[] } as Partial<IMetadataProvider> as IMetadataProvider;

const users = new EntityInfo({
    ID: '44444444-4444-4444-8444-444444444444',
    Name: 'MJ: Users',
    EntityPermissions: [
        { RoleID: DENIED.ID, CanRead: true, Type: 'Allow' },
        { RoleID: DENIED.ID, CanRead: true, Type: 'Deny' },
        { RoleID: READER.ID.toUpperCase(), CanRead: true, Type: 'Allow' },
    ],
});

function userWith(...roles: Array<{ ID: string; Name: string }>): UserInfo {
    const ID = '55555555-5555-4555-8555-555555555555';
    return new UserInfo(provider, { ID, Email: 'tester@example.com', UserRoles: roles.map((r) => ({ UserID: ID, RoleID: r.ID, Role: r.Name })) });
}

describe('ResolveReaderRoleID', () => {
    it('skips roles without read permission, and roles with a Deny row, that come first', () => {
        expect(ResolveReaderRoleID(userWith(SYSTEM, DENIED, READER), users, provider)).toBe(READER.ID);
    });

    it('skips a role the metadata does not know', () => {
        expect(ResolveReaderRoleID(userWith({ ID: '66666666-6666-4666-8666-666666666666', Name: 'Gone' }, READER), users, provider)).toBe(READER.ID);
    });

    it('names the user, the entity and the roles held when none may read it', () => {
        expect(() => ResolveReaderRoleID(userWith(SYSTEM, DENIED), users, provider)).toThrow(
            /No role of test user 'tester@example\.com' may read 'MJ: Users' \(roles held: System, Denied\)/,
        );
    });

    it('fails clearly for a user without roles', () => {
        expect(() => ResolveReaderRoleID(userWith(), users, provider)).toThrow('roles held: none');
    });
});
