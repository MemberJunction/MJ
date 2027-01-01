import { describe, it, expect } from 'vitest';
import {
    SYSTEM_USER_ID,
    SYSTEM_USER_EMAIL,
    ANONYMOUS_USER_ID,
    ANONYMOUS_USER_EMAIL,
    IsSystemUserIdentity,
    IsAnonymousUserIdentity,
    IsOwnerOrSystemUser,
} from '../generic/wellKnownUserSource';
import { UserInfo } from '../generic/securityInfo';

describe('Well-known principal identity helpers', () => {
    it('identifies System user by ID, email, case-insensitively, and via extra emails', () => {
        expect(IsSystemUserIdentity(SYSTEM_USER_ID)).toBe(true);
        expect(IsSystemUserIdentity(SYSTEM_USER_ID.toLowerCase())).toBe(true);
        expect(IsSystemUserIdentity(SYSTEM_USER_EMAIL)).toBe(true);
        expect(IsSystemUserIdentity('  NOT.SET@NOWHERE.COM  ')).toBe(true);
        expect(IsSystemUserIdentity('custom-sys@example.com', ['custom-sys@example.com'])).toBe(true);
        expect(IsSystemUserIdentity('regular@example.com')).toBe(false);
        expect(IsSystemUserIdentity(null)).toBe(false);

        const sysUser = new UserInfo();
        sysUser.ID = SYSTEM_USER_ID.toLowerCase();
        sysUser.Email = 'renamed@example.com';
        expect(IsSystemUserIdentity(sysUser)).toBe(true);
    });

    it('identifies Anonymous user by ID and email', () => {
        expect(IsAnonymousUserIdentity(ANONYMOUS_USER_ID)).toBe(true);
        expect(IsAnonymousUserIdentity(ANONYMOUS_USER_ID.toLowerCase())).toBe(true);
        expect(IsAnonymousUserIdentity(ANONYMOUS_USER_EMAIL)).toBe(true);
        expect(IsAnonymousUserIdentity('ANONYMOUS@MAGIC-LINK.LOCAL')).toBe(true);
        expect(IsAnonymousUserIdentity('regular@example.com')).toBe(false);

        const anonUser = new UserInfo();
        anonUser.ID = 'other-id';
        anonUser.Email = ANONYMOUS_USER_EMAIL;
        expect(IsAnonymousUserIdentity(anonUser)).toBe(true);
    });

    it('evaluates IsOwnerOrSystemUser accurately', () => {
        const owner = new UserInfo();
        owner.ID = 'owner-1';
        owner.Type = 'Owner';
        expect(IsOwnerOrSystemUser(owner)).toBe(true);

        const sys = new UserInfo();
        sys.ID = SYSTEM_USER_ID;
        sys.Type = 'User';
        expect(IsOwnerOrSystemUser(sys)).toBe(true);

        const regular = new UserInfo();
        regular.ID = 'user-1';
        regular.Type = 'User';
        expect(IsOwnerOrSystemUser(regular)).toBe(false);
        expect(IsOwnerOrSystemUser(undefined)).toBe(false);
    });
});
