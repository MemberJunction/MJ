import { describe, it, expect } from 'vitest';
import { AuthorizationInfo, UserInfo } from '@memberjunction/core';
import { UserCanViewConnectorAnalytics } from '../lib/connector-analytics-access';

function user(type: string): UserInfo {
    return Object.assign(Object.create(UserInfo.prototype), { ID: 'USER-1', Type: type });
}

function authorization(id: string, name: string, granted: boolean, parentID: string | null = null): AuthorizationInfo {
    return Object.assign(Object.create(AuthorizationInfo.prototype), {
        ID: id,
        Name: name,
        ParentID: parentID,
        UserCanExecute: () => granted,
    });
}

describe('UserCanViewConnectorAnalytics', () => {
    it('allows an Owner user with no authorization', () => {
        expect(UserCanViewConnectorAnalytics({ CurrentUser: user('Owner'), Authorizations: [] })).toBe(true);
    });

    it('allows a user who holds Diagnostics: Run Sessions', () => {
        const auths = [authorization('A1', 'Diagnostics: Run Sessions', true), authorization('A2', 'System Administrator', false)];
        expect(UserCanViewConnectorAnalytics({ CurrentUser: user('User'), Authorizations: auths })).toBe(true);
    });

    it('allows a user who holds System Administrator', () => {
        const auths = [authorization('A1', 'Diagnostics: Run Sessions', false), authorization('A2', 'System Administrator', true)];
        expect(UserCanViewConnectorAnalytics({ CurrentUser: user('User'), Authorizations: auths })).toBe(true);
    });

    it('allows a user who holds a parent of Diagnostics: Run Sessions', () => {
        const auths = [authorization('P1', 'Diagnostics', true), authorization('A1', 'Diagnostics: Run Sessions', false, 'P1')];
        expect(UserCanViewConnectorAnalytics({ CurrentUser: user('User'), Authorizations: auths })).toBe(true);
    });

    it('refuses a user who holds neither authorization', () => {
        const auths = [authorization('A1', 'Diagnostics: Run Sessions', false), authorization('A2', 'System Administrator', false)];
        expect(UserCanViewConnectorAnalytics({ CurrentUser: user('User'), Authorizations: auths })).toBe(false);
    });

    it('refuses when there is no current user', () => {
        expect(UserCanViewConnectorAnalytics({ CurrentUser: null, Authorizations: [] })).toBe(false);
    });
});
