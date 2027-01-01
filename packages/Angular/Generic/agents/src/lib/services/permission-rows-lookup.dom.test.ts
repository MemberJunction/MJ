/**
 * Pins the grantee lookup in both permission services' row building: users and roles are indexed
 * once per build and matched case-insensitively, `Type` decides the grantee kind (falling back to
 * whichever ID is set when `Type` was not loaded), and an `Everyone` row is named as such rather
 * than as a missing role.
 */
import { describe, it, expect } from 'vitest';
import { AgentPermissionsService } from './agent-permissions.service';
import { SkillPermissionsService } from './skill-permissions.service';

const U1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const R1 = 'bbbbbbbb-0000-0000-0000-000000000002';
type RowBuilder = { buildRows(): Array<{ GrantedToName: string; GrantType: string }> };

function rows<T extends object>(proto: T) {
    const s = Object.create(proto) as RowBuilder & Record<string, unknown>;
    s['users'] = [{ ID: U1, Name: 'Ada' }];
    s['roles'] = [{ ID: R1, Name: 'Reviewers' }];
    s['permissions'] = [
        { ID: 'p1', Type: 'User', UserID: U1.toUpperCase(), RoleID: null },
        { ID: 'p2', Type: 'Role', UserID: null, RoleID: R1.toUpperCase() },
        { ID: 'p3', Type: 'User', UserID: 'missing-user', RoleID: null },
        { ID: 'p4', Type: 'Role', UserID: null, RoleID: 'missing-role' },
        { ID: 'p5', Type: 'Everyone', UserID: null, RoleID: null },
        { ID: 'p6', UserID: U1, RoleID: null },
    ];
    return s.buildRows().map(r => [r.GrantType, r.GrantedToName]);
}

const expected = [
    ['user', 'Ada'],
    ['role', 'Reviewers'],
    ['user', 'Unknown User'],
    ['role', 'Unknown Role'],
    ['everyone', 'Everyone (all signed-in users)'],
    ['user', 'Ada'],
];

describe('permission row grantee names', () => {
    it('AgentPermissionsService resolves users and roles case-insensitively, with fallbacks', () => {
        expect(rows(AgentPermissionsService.prototype)).toEqual(expected);
    });
    it('SkillPermissionsService resolves users and roles case-insensitively, with fallbacks', () => {
        expect(rows(SkillPermissionsService.prototype)).toEqual(expected);
    });
});
