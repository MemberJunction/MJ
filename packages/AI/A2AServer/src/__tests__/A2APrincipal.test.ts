import { describe, it, expect } from 'vitest';
import { ANONYMOUS_USER_EMAIL, ANONYMOUS_USER_ID, SYSTEM_USER_EMAIL, SYSTEM_USER_ID, UserInfo } from '@memberjunction/core';
import { IsAllowedA2APrincipal, ResolveA2ARequestUser } from '../A2APrincipal';

function makeUser(fields: { ID: string; Email: string; IsActive: boolean }): UserInfo {
    return new UserInfo(undefined, { ...fields, Name: fields.Email });
}

const active = makeUser({ ID: '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d701', Email: 'person@example.com', IsActive: true });
const inactive = makeUser({ ID: '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d702', Email: 'former@example.com', IsActive: false });
const system = makeUser({ ID: SYSTEM_USER_ID, Email: SYSTEM_USER_EMAIL, IsActive: true });
const anonymous = makeUser({ ID: ANONYMOUS_USER_ID, Email: ANONYMOUS_USER_EMAIL, IsActive: true });

describe('IsAllowedA2APrincipal', () => {
    it('allows an active ordinary user', () => {
        expect(IsAllowedA2APrincipal(active)).toBe(true);
    });

    it.each([
        ['an inactive user', inactive],
        ['the System user', system],
        ['the Anonymous user', anonymous],
    ])('refuses %s', (_label, user) => {
        expect(IsAllowedA2APrincipal(user)).toBe(false);
    });
});

describe('ResolveA2ARequestUser', () => {
    const noCache = (): UserInfo | undefined => undefined;

    it('runs an API key request as the cached copy of an active user', () => {
        const cached = makeUser({ ID: active.ID, Email: active.Email, IsActive: true });
        expect(ResolveA2ARequestUser(active, () => cached)).toBe(cached);
        expect(ResolveA2ARequestUser(active, noCache)).toBe(active);
    });

    it.each([
        ['an inactive user', inactive],
        ['the System user', system],
        ['the Anonymous user', anonymous],
    ])('refuses an API key bound to %s', (_label, user) => {
        expect(ResolveA2ARequestUser(user, noCache)).toBeNull();
    });

    it('refuses when the cached copy shows the user has been deactivated', () => {
        const deactivated = makeUser({ ID: active.ID, Email: active.Email, IsActive: false });
        expect(ResolveA2ARequestUser(active, () => deactivated)).toBeNull();
    });
});
