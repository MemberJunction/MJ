/**
 * ExplainFieldAccess — the simulator's "why" engine.
 *
 * Pins the same aggregation semantics as EntityFieldInfo.AggregateFieldRulesForUser (any-Allow
 * minus any-Deny per verb, Read clamps Update/Create) while additionally naming WHICH roles
 * granted/denied and flagging clamp-vs-own-rules for write verbs.
 */
import { describe, it, expect } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { ExplainFieldAccess } from '../field-access-explainer';

const UI_ROLE = 'A0000000-0000-4000-8000-000000000001';
const RESTRICTED_ROLE = 'A0000000-0000-4000-8000-000000000002';
const FINANCE_ROLE = 'A0000000-0000-4000-8000-000000000003';

const ROLE_NAMES = new Map<string, string>([
    [UI_ROLE.toLowerCase(), 'UI'],
    [RESTRICTED_ROLE.toLowerCase(), 'FLS Demo Restricted'],
    [FINANCE_ROLE.toLowerCase(), 'FLS Demo Finance'],
]);

type Access = 'Allow' | 'Deny' | 'No Access';
function rule(roleID: string, read: Access, update: Access = 'No Access', create: Access = 'No Access') {
    return { RoleID: roleID, ReadAccess: read, UpdateAccess: update, CreateAccess: create };
}

function user(roleIDs: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: 'C0000000-0000-4000-8000-000000000001',
        Name: 'Taylor Reed',
        Email: 'taylor@example.com',
        IsActive: true,
        UserRoles: roleIDs.map((r) => ({ UserID: 'C0000000-0000-4000-8000-000000000001', RoleID: r, Role: r })),
    });
}

describe('ExplainFieldAccess', () => {
    it('names the denying and granting roles when a Deny beats an Allow', () => {
        const result = ExplainFieldAccess(
            [rule(UI_ROLE, 'Allow'), rule(RESTRICTED_ROLE, 'Deny')],
            user([UI_ROLE, RESTRICTED_ROLE]),
            ROLE_NAMES
        );
        expect(result.Read.Allowed).toBe(false);
        expect(result.Read.AllowRoleNames).toEqual(['UI']);
        expect(result.Read.DenyRoleNames).toEqual(['FLS Demo Restricted']);
        expect(result.FullyOpen).toBe(false);
    });

    it('ignores rules for roles the user does not hold', () => {
        const result = ExplainFieldAccess(
            [rule(UI_ROLE, 'Allow'), rule(RESTRICTED_ROLE, 'Deny')],
            user([UI_ROLE]), // does not hold the denying role
            ROLE_NAMES
        );
        expect(result.Read.Allowed).toBe(true);
        expect(result.Read.DenyRoleNames).toEqual([]);
    });

    it('is fully closed with no matching rules (No Access grants nothing)', () => {
        const result = ExplainFieldAccess([rule(FINANCE_ROLE, 'Allow')], user([UI_ROLE]), ROLE_NAMES);
        expect(result.Read.Allowed).toBe(false);
        expect(result.Read.AllowRoleNames).toEqual([]);
        expect(result.Read.DenyRoleNames).toEqual([]);
    });

    it('flags the cross-role clamp: write verb allowed by its own rules but Read denied', () => {
        // role A grants Read+Update; role B denies Read — each row legal, the combo clamps
        const result = ExplainFieldAccess(
            [rule(UI_ROLE, 'Allow', 'Allow'), rule(RESTRICTED_ROLE, 'Deny')],
            user([UI_ROLE, RESTRICTED_ROLE]),
            ROLE_NAMES
        );
        expect(result.Update.Allowed).toBe(false);
        expect(result.Update.Clamped).toBe(true); // its OWN rules said yes — Read took it away
        expect(result.Update.AllowRoleNames).toEqual(['UI']);
        expect(result.Create.Clamped).toBe(false); // never allowed by its own rules → not a clamp
    });

    it('reports FullyOpen only when all three verbs aggregate to allowed', () => {
        const open = ExplainFieldAccess([rule(FINANCE_ROLE, 'Allow', 'Allow', 'Allow')], user([FINANCE_ROLE]), ROLE_NAMES);
        expect(open.FullyOpen).toBe(true);
        const readOnly = ExplainFieldAccess([rule(FINANCE_ROLE, 'Allow')], user([FINANCE_ROLE]), ROLE_NAMES);
        expect(readOnly.FullyOpen).toBe(false);
        expect(readOnly.Read.Allowed).toBe(true);
    });

    it('folds unrecognized access values to neutral and unknown roles to a fallback name', () => {
        const weird = { RoleID: FINANCE_ROLE, ReadAccess: 'ALLOW ' as never, UpdateAccess: 'bogus' as never, CreateAccess: 'No Access' as const };
        const result = ExplainFieldAccess([weird, rule('deadbeef-0000-4000-8000-000000000009', 'Deny')], user([FINANCE_ROLE, 'deadbeef-0000-4000-8000-000000000009']), ROLE_NAMES);
        expect(result.Read.Allowed).toBe(false); // trimmed/case-folded Allow, but the unknown role's Deny wins
        expect(result.Read.DenyRoleNames).toEqual(['Unknown role']);
        expect(result.Update.AllowRoleNames).toEqual([]); // 'bogus' is neutral
    });
});

describe('ExplainFieldAccess with entity-level permissions', () => {
    const gate = (over: Partial<{ CanRead: boolean; CanUpdate: boolean; CanCreate: boolean }> = {}) => ({
        CanRead: true,
        CanUpdate: true,
        CanCreate: true,
        CanDelete: true,
        DenyRoleNames: { Read: [], Update: [], Create: [], Delete: [] },
        ...over,
    });

    it('refuses a write the field rules allow when the entity level refuses it', () => {
        const result = ExplainFieldAccess([rule(UI_ROLE, 'Allow', 'Allow', 'Allow')], user([UI_ROLE]), ROLE_NAMES, {
            EntityGate: gate({ CanUpdate: false, CanCreate: false }),
        });
        expect(result.Read.Allowed).toBe(true);
        expect(result.Update).toMatchObject({ Allowed: false, EntityBlocked: true });
        expect(result.Create).toMatchObject({ Allowed: false, EntityBlocked: true });
        // the entity level is stated once for the entity, so the field itself takes nothing more away
        expect(result.FullyOpen).toBe(true);
    });

    it('still reports a field whose own rules narrow what the entity level allows', () => {
        const result = ExplainFieldAccess([rule(UI_ROLE, 'Allow'), rule(RESTRICTED_ROLE, 'Deny')], user([UI_ROLE, RESTRICTED_ROLE]), ROLE_NAMES, {
            EntityGate: gate(),
        });
        expect(result.Read).toMatchObject({ Allowed: false, EntityBlocked: false });
        expect(result.FullyOpen).toBe(false);
    });

    it('treats Update and Create as not applicable on a read-only field', () => {
        const result = ExplainFieldAccess([rule(UI_ROLE, 'Allow', 'Allow', 'Allow')], user([UI_ROLE]), ROLE_NAMES, {
            EntityGate: gate(),
            ReadOnly: true,
        });
        expect(result.Update).toMatchObject({ Allowed: false, NotApplicable: true });
        expect(result.Create).toMatchObject({ Allowed: false, NotApplicable: true });
        expect(result.FullyOpen).toBe(true);
    });

    it('leaves key and system columns open at field level, subject to the entity level', () => {
        const result = ExplainFieldAccess([], user([UI_ROLE]), ROLE_NAMES, {
            EntityGate: gate({ CanUpdate: false }),
            Unrestrictable: true,
        });
        expect(result.Read.Allowed).toBe(true);
        expect(result.Update).toMatchObject({ Allowed: false, EntityBlocked: true });
        expect(result.Create.Allowed).toBe(true);
    });
});
