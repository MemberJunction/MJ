import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    AssertEntityEligibleForRLSEnforcement,
    BuildRLSSessionStamp,
    ComputeRLSSessionStampKey,
    DatabaseProviderBase,
    EMPTY_RLS_SESSION_STAMP,
    FormatRLSBooleanSessionValue,
    IsSharedAnonymousUserID,
    RLS_SESSION_KEYS,
    RLSSessionContext,
    UserInfo,
    ValidateRLSSessionStampLengths,
    WellKnownUserSource,
    type BaseEntity,
    type EntityDeleteOptions,
    type EntitySaveOptions,
    type IRLSRequestIdentityTracker,
} from '../index';

function makeUser(overrides: Partial<{
    ID: string;
    Email: string;
    Name: string;
    UserRoles: Array<{ RoleID: string; Role: string }>;
    MagicLinkScope: { ResourceID: string; ResourceType: string; ScopeType?: string };
    IsMagicLinkAnonymous: boolean;
    AnonymousVisitorID: string;
    APIKeyActingContext: {
        ActingOrganizationID?: string | null;
        ActingPersonID?: string | null;
        ActingScopeID?: string | null;
    };
}> = {}): UserInfo {
    const user = new UserInfo(undefined, {
        ID: overrides.ID ?? '11111111-1111-1111-1111-111111111111',
        Email: overrides.Email ?? 'Alice@Example.COM',
        Name: overrides.Name ?? 'Alice',
        UserRoles: overrides.UserRoles ?? [
            { RoleID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', Role: 'UI' },
        ],
    });
    if (overrides.MagicLinkScope) {
        user.MagicLinkScope = overrides.MagicLinkScope as UserInfo['MagicLinkScope'];
    }
    if (overrides.IsMagicLinkAnonymous !== undefined) {
        user.IsMagicLinkAnonymous = overrides.IsMagicLinkAnonymous;
    }
    if (overrides.AnonymousVisitorID !== undefined) {
        user.AnonymousVisitorID = overrides.AnonymousVisitorID;
    }
    if (overrides.APIKeyActingContext) {
        user.APIKeyActingContext = overrides.APIKeyActingContext as UserInfo['APIKeyActingContext'];
    }
    return user;
}

describe('BuildRLSSessionStamp', () => {
    it('returns fail-closed EMPTY_RLS_SESSION_STAMP when user is null, undefined, or has blank ID', () => {
        expect(BuildRLSSessionStamp(null)).toBe(EMPTY_RLS_SESSION_STAMP);
        expect(BuildRLSSessionStamp(undefined)).toBe(EMPTY_RLS_SESSION_STAMP);

        const blankIdUser = makeUser({ ID: '   ' });
        expect(BuildRLSSessionStamp(blankIdUser)).toBe(EMPTY_RLS_SESSION_STAMP);

        expect(EMPTY_RLS_SESSION_STAMP.UserID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.RoleIDs).toEqual([]);
        expect(EMPTY_RLS_SESSION_STAMP.RoleIDsCSV).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.UserEmail).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.ScopeResourceID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.ScopeResourceType).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.ActingOrganizationID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.ActingPersonID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.ActingScopeID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.SupportScopeUserID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.SupportScopeConversationID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.IsAnonymous).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.IsSystemUser).toBe(false);
        expect(EMPTY_RLS_SESSION_STAMP.Source).toBe('unstamped');
    });

    it('normalizes UUIDs, deduplicates roles, lowercases email, and freezes output', () => {
        const user = makeUser({
            ID: '11111111-2222-3333-4444-555555555555',
            Email: '  Alice.Smith@Example.COM  ',
            UserRoles: [
                { RoleID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', Role: 'UI' },
                { RoleID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Role: 'UI duplicate' },
                { RoleID: 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB', Role: 'Analyst' },
                { RoleID: '   ', Role: 'Blank' },
            ],
        });

        const stamp = BuildRLSSessionStamp(user, 'explicit');
        expect(stamp.UserID).toBe('11111111-2222-3333-4444-555555555555');
        expect(stamp.RoleIDs).toEqual([
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        ]);
        expect(stamp.RoleIDsCSV).toBe(
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa,bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
        );
        expect(stamp.UserEmail).toBe('alice.smith@example.com');
        expect(stamp.IsAnonymous).toBe(false);
        expect(stamp.Source).toBe('explicit');
        expect(Object.isFrozen(stamp)).toBe(true);
        expect(Object.isFrozen(stamp.RoleIDs)).toBe(true);
    });

    it('captures MagicLinkScope and only falls back to AnonymousVisitorID for anonymous magic-link users', () => {
        const scopedUser = makeUser({
            MagicLinkScope: { ResourceID: 'conv-123', ResourceType: 'Conversation' },
        });
        const scopedStamp = BuildRLSSessionStamp(scopedUser);
        expect(scopedStamp.ScopeResourceID).toBe('conv-123');
        expect(scopedStamp.ScopeResourceType).toBe('Conversation');

        const anonGuest = makeUser({
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'visitor-abc',
        });
        const anonGuestStamp = BuildRLSSessionStamp(anonGuest);
        expect(anonGuestStamp.ScopeResourceID).toBe('visitor-abc');
        expect(anonGuestStamp.IsAnonymous).toBe(true);

        const widgetGuest = makeUser({});
        widgetGuest.WidgetGuestContext = {
            WidgetID: 'widget-1',
            PinnedAgentID: 'agent-1',
        } as UserInfo['WidgetGuestContext'];
        expect(BuildRLSSessionStamp(widgetGuest).IsAnonymous).toBe(true);

        const regularWithStaleVisitor = makeUser({
            IsMagicLinkAnonymous: false,
            AnonymousVisitorID: 'should-not-leak',
        });
        expect(BuildRLSSessionStamp(regularWithStaleVisitor).ScopeResourceID).toBeNull();

        // Unscoped anonymous magic-link user MUST fail closed (never stamp shared anonymous UserID)
        const unscopedAnon = makeUser({
            ID: '99999999-9999-4999-8999-999999999999',
            IsMagicLinkAnonymous: true,
        });
        expect(BuildRLSSessionStamp(unscopedAnon)).toBe(EMPTY_RLS_SESSION_STAMP);
    });

    it('rejects role IDs containing commas and lowercases non-UUID role IDs', () => {
        const user = makeUser({
            UserRoles: [
                { RoleID: 'ValidRole', Role: 'Custom' },
                { RoleID: 'evil,aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Role: 'Injected' },
                { RoleID: 'VALIDROLE', Role: 'DuplicateCase' },
            ],
        });
        const stamp = BuildRLSSessionStamp(user);
        expect(stamp.RoleIDs).toEqual(['validrole']);
        expect(stamp.RoleIDsCSV).toBe('validrole');
    });

    it('captures APIKeyActingContext fields and normalizes blank strings to null', () => {
        const actingUser = makeUser({
            APIKeyActingContext: {
                ActingOrganizationID: ' org-1 ',
                ActingPersonID: 'person-2',
                ActingScopeID: '   ',
            },
        });
        const stamp = BuildRLSSessionStamp(actingUser);
        expect(stamp.ActingOrganizationID).toBe('org-1');
        expect(stamp.ActingPersonID).toBe('person-2');
        expect(stamp.ActingScopeID).toBeNull();
    });

    it('marks IsSystemUser accurately via WellKnownUserSource', () => {
        const sysUser = makeUser({ ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E', Email: 'system@memberjunction.org' });
        const original = WellKnownUserSource.Instance.IsSystemUser.bind(WellKnownUserSource.Instance);
        const regularUser = makeUser({ ID: '22222222-2222-2222-2222-222222222222' });
        expect(BuildRLSSessionStamp(regularUser).IsSystemUser).toBe(original(regularUser));
        expect(BuildRLSSessionStamp(sysUser).IsSystemUser).toBe(original(sysUser));
    });

    it('exposes all 11 canonical mj.* session key names', () => {
        expect(Object.values(RLS_SESSION_KEYS)).toEqual([
            'mj.user_id',
            'mj.role_ids',
            'mj.user_email',
            'mj.scope_resource_id',
            'mj.scope_resource_type',
            'mj.acting_organization_id',
            'mj.acting_person_id',
            'mj.acting_scope_id',
            'mj.support_scope_user_id',
            'mj.support_scope_conversation_id',
            'mj.is_anonymous',
        ]);
        expect(FormatRLSBooleanSessionValue(null)).toBeNull();
        expect(FormatRLSBooleanSessionValue(false)).toBe('0');
        expect(FormatRLSBooleanSessionValue(true)).toBe('1');
    });
});

describe('RLSSessionContext', () => {
    let originalTracker: IRLSRequestIdentityTracker | null = null;

    beforeEach(() => {
        // Exercise the default sync fallback tracker directly via a clean test tracker
        originalTracker = null;
    });

    afterEach(() => {
        if (originalTracker) {
            RLSSessionContext.Instance.SetTracker(originalTracker);
        }
    });

    it('prefers explicit user over ambient user and falls back cleanly', () => {
        const alice = makeUser({ ID: '11111111-1111-1111-1111-111111111111', Email: 'alice@example.com' });
        const bob = makeUser({ ID: '22222222-2222-2222-2222-222222222222', Email: 'bob@example.com' });

        RLSSessionContext.Instance.RunWithUser(alice, () => {
            expect(RLSSessionContext.Instance.GetAmbientUser()).toBe(alice);

            // Explicit wins over ambient
            const explicitStamp = RLSSessionContext.Instance.ResolveStampForExecution(bob);
            expect(explicitStamp.UserID).toBe('22222222-2222-2222-2222-222222222222');
            expect(explicitStamp.Source).toBe('explicit');

            // Missing explicit falls back to ambient
            const ambientStamp = RLSSessionContext.Instance.ResolveStampForExecution(undefined);
            expect(ambientStamp.UserID).toBe('11111111-1111-1111-1111-111111111111');
            expect(ambientStamp.Source).toBe('ambient-request');

            // allowAmbientFallback: false forces fail-closed unstamped
            const missedLabels: string[] = [];
            const noFallbackStamp = RLSSessionContext.Instance.ResolveStampForExecution(undefined, {
                allowAmbientFallback: false,
                callerLabel: 'strict-check',
                onUnstamped: (label) => missedLabels.push(label),
            });
            expect(noFallbackStamp).toBe(EMPTY_RLS_SESSION_STAMP);
            expect(missedLabels).toEqual(['strict-check']);

            // RunWithoutUser masks the outer ambient user
            RLSSessionContext.Instance.RunWithoutUser(() => {
                expect(RLSSessionContext.Instance.GetAmbientUser()).toBeNull();
                const maskedLabels: string[] = [];
                const maskedStamp = RLSSessionContext.Instance.ResolveStampForExecution(undefined, {
                    callerLabel: 'masked-op',
                    onUnstamped: (label) => maskedLabels.push(label),
                });
                expect(maskedStamp).toBe(EMPTY_RLS_SESSION_STAMP);
                expect(maskedLabels).toEqual(['masked-op']);
            });

            // Outer ambient user restored after RunWithoutUser
            expect(RLSSessionContext.Instance.GetAmbientUser()).toBe(alice);
        });

        expect(RLSSessionContext.Instance.GetAmbientUser()).toBeNull();
    });

    it('fires onUnstamped with default label when callerLabel is omitted and never escalates to system', () => {
        const missed: string[] = [];
        const stamp = RLSSessionContext.Instance.ResolveStampForExecution(undefined, {
            onUnstamped: (label) => missed.push(label),
        });
        expect(stamp).toBe(EMPTY_RLS_SESSION_STAMP);
        expect(stamp.IsSystemUser).toBe(false);
        expect(missed).toEqual(['unnamed-sql-statement']);
    });

    it('restores ambient user even if the wrapped callback throws', () => {
        const alice = makeUser({ ID: '11111111-1111-1111-1111-111111111111' });
        expect(() =>
            RLSSessionContext.Instance.RunWithUser(alice, () => {
                throw new Error('boom');
            })
        ).toThrow('boom');
        expect(RLSSessionContext.Instance.GetAmbientUser()).toBeNull();
    });

    it('ValidateRLSSessionStampLengths fails closed with userId and email when a key exceeds maxChars', () => {
        const roles = Array.from({ length: 110 }, (_, idx) => ({
            RoleID: `aaaaaaaa-bbbb-4ccc-8ddd-${String(idx).padStart(12, '0')}`,
            Role: `Role${idx}`,
        }));
        const user = makeUser({
            ID: '11111111-2222-3333-4444-555555555555',
            Email: 'manyroles@example.com',
            UserRoles: roles,
        });
        const stamp = BuildRLSSessionStamp(user);
        expect(() => ValidateRLSSessionStampLengths(stamp, 4000)).toThrow(
            /userId=11111111-2222-3333-4444-555555555555, email=manyroles@example\.com.*4000.*~108 UUID roles/
        );
    });

    it('AssertEntityEligibleForRLSEnforcement blocks MJ: Users and MJ: User Roles unless AllowBootstrapEntities is true', () => {
        expect(() => AssertEntityEligibleForRLSEnforcement('MJ: Users')).toThrow(/bootstrap entity 'MJ: Users'/i);
        expect(() => AssertEntityEligibleForRLSEnforcement('MJ: User Roles')).toThrow(/bootstrap entity 'MJ: User Roles'/i);
        expect(() => AssertEntityEligibleForRLSEnforcement('MJ: Users', { AllowBootstrapEntities: true })).not.toThrow();
        expect(() => AssertEntityEligibleForRLSEnforcement('MJ: User Roles', { AllowBootstrapEntities: true })).not.toThrow();
        expect(() => AssertEntityEligibleForRLSEnforcement('MJ: Conversations')).not.toThrow();
    });

    it('DatabaseProviderBase.Save and Delete always bind the explicit user over a differing ambient user and restore outer scope', async () => {
        const storage = new AsyncLocalStorage<UserInfo | null>();
        const asyncTracker: IRLSRequestIdentityTracker = {
            IsAsyncSafe: true,
            RunWithUser: <T>(user: UserInfo | null, fn: () => T): T => storage.run(user, fn),
            RunWithoutUser: <T>(fn: () => T): T => storage.run(null, fn),
            GetAmbientUser: (): UserInfo | null => storage.getStore() ?? null,
        };
        RLSSessionContext.Instance.SetTracker(asyncTracker);

        const alice = makeUser({ ID: '11111111-1111-4111-8111-111111111111', Email: 'alice@example.com' });
        const system = makeUser({ ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', Email: 'system@example.com' });
        const observedAmbientDuringOp: Array<string | null> = [];

        const fakeProto = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            saveWithBoundContext: (e: BaseEntity, u: UserInfo, o: EntitySaveOptions) => Promise<{}>;
            deleteWithBoundContext: (e: BaseEntity, o: EntityDeleteOptions, u: UserInfo) => Promise<boolean>;
        };
        fakeProto.saveWithBoundContext = async () => {
            await Promise.resolve();
            observedAmbientDuringOp.push(RLSSessionContext.Instance.GetAmbientUser()?.ID ?? null);
            return {};
        };
        fakeProto.deleteWithBoundContext = async () => {
            await Promise.resolve();
            observedAmbientDuringOp.push(RLSSessionContext.Instance.GetAmbientUser()?.ID ?? null);
            return true;
        };

        // System-inside-user Save & Delete
        await RLSSessionContext.Instance.RunWithUser(alice, async () => {
            await fakeProto.Save({} as BaseEntity, system, {} as EntitySaveOptions);
            expect(RLSSessionContext.Instance.GetAmbientUser()?.ID).toBe(alice.ID);
            await fakeProto.Delete({} as BaseEntity, {} as EntityDeleteOptions, system);
            expect(RLSSessionContext.Instance.GetAmbientUser()?.ID).toBe(alice.ID);
        });

        // User-inside-System Save & Delete
        await RLSSessionContext.Instance.RunWithUser(system, async () => {
            await fakeProto.Save({} as BaseEntity, alice, {} as EntitySaveOptions);
            expect(RLSSessionContext.Instance.GetAmbientUser()?.ID).toBe(system.ID);
            await fakeProto.Delete({} as BaseEntity, {} as EntityDeleteOptions, alice);
            expect(RLSSessionContext.Instance.GetAmbientUser()?.ID).toBe(system.ID);
        });

        expect(observedAmbientDuringOp).toEqual([system.ID, system.ID, alice.ID, alice.ID]);
    });
});

describe('ComputeRLSSessionStampKey', () => {
    it('produces distinct keys when stamps share UserID but differ in IsAnonymous or SupportScope*', () => {
        const regularStamp = BuildRLSSessionStamp(
            makeUser({ ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', Email: 'guest@example.com' })
        );
        const widgetGuestUser = makeUser({ ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', Email: 'guest@example.com' });
        widgetGuestUser.WidgetGuestContext = { WidgetID: 'w-1', PinnedAgentID: 'a-1' } as UserInfo['WidgetGuestContext'];
        const widgetGuestStamp = BuildRLSSessionStamp(widgetGuestUser);

        expect(regularStamp.UserID).toBe(widgetGuestStamp.UserID);
        expect(regularStamp.IsAnonymous).toBe(false);
        expect(widgetGuestStamp.IsAnonymous).toBe(true);
        expect(ComputeRLSSessionStampKey(regularStamp)).not.toBe(ComputeRLSSessionStampKey(widgetGuestStamp));

        const supportUserA = makeUser({ ID: '11111111-1111-1111-1111-111111111111' });
        supportUserA.SupportAccessScope = { ConversationID: '44444444-4444-4444-8444-444444444441' };
        const supportUserB = makeUser({ ID: '11111111-1111-1111-1111-111111111111' });
        supportUserB.SupportAccessScope = { ConversationID: '44444444-4444-4444-8444-444444444442' };

        expect(ComputeRLSSessionStampKey(BuildRLSSessionStamp(supportUserA))).not.toBe(
            ComputeRLSSessionStampKey(BuildRLSSessionStamp(supportUserB))
        );
    });
});

describe('IsSharedAnonymousUserID', () => {
    it('recognises the shared Anonymous user in any letter case', () => {
        expect(IsSharedAnonymousUserID('273910DF-28F1-45C1-A8F8-6E9AD8E5F008')).toBe(true);
        expect(IsSharedAnonymousUserID('273910df-28f1-45c1-a8f8-6e9ad8e5f008')).toBe(true);
    });

    it('is false for any other user and for a missing ID', () => {
        expect(IsSharedAnonymousUserID('ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')).toBe(false);
        expect(IsSharedAnonymousUserID('')).toBe(false);
        expect(IsSharedAnonymousUserID(null)).toBe(false);
        expect(IsSharedAnonymousUserID(undefined)).toBe(false);
    });
});
