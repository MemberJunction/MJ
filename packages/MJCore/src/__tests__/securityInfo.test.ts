import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    UserInfo,
    UserRoleInfo,
    RoleInfo,
    RowLevelSecurityFilterInfo,
    AuthorizationInfo,
    AuthorizationRoleInfo,
    AuthorizationRoleType,
    AuditLogTypeInfo
} from '../generic/securityInfo';
import { Metadata } from '../generic/metadata';

describe('UserInfo', () => {
    it('should construct with default null values', () => {
        const user = new UserInfo();

        expect(user.ID).toBeNull();
        expect(user.Name).toBeNull();
        expect(user.Email).toBeNull();
        expect(user.IsActive).toBeNull();
    });

    it('should populate from initData', () => {
        const user = new UserInfo(null, {
            ID: 'u-123',
            Name: 'John Doe',
            Email: 'john@example.com',
            IsActive: true,
            Type: 'User'
        });

        expect(user.ID).toBe('u-123');
        expect(user.Name).toBe('John Doe');
        expect(user.Email).toBe('john@example.com');
        expect(user.IsActive).toBe(true);
    });

    it('should populate UserRoles from initData', () => {
        const user = new UserInfo(null, {
            ID: 'u-123',
            UserRoles: [
                { UserID: 'u-123', RoleID: 'r-1', Role: 'Admin' },
                { UserID: 'u-123', RoleID: 'r-2', Role: 'User' }
            ]
        });

        expect(user.UserRoles).toHaveLength(2);
    });

    it('should populate UserRoles from _UserRoles initData property', () => {
        const user = new UserInfo(null, {
            ID: 'u-123',
            _UserRoles: [
                { UserID: 'u-123', RoleID: 'r-1' }
            ]
        });

        expect(user.UserRoles).toHaveLength(1);
    });

    it('should have empty UserRoles when no initData', () => {
        const user = new UserInfo();

        expect(user.UserRoles).toEqual([]);
    });

    it('should store firstName and lastName', () => {
        const user = new UserInfo(null, {
            FirstName: 'Jane',
            LastName: 'Smith'
        });

        expect(user.FirstName).toBe('Jane');
        expect(user.LastName).toBe('Smith');
    });

    it('should store AnonymousVisitorID as a non-enumerable per-session property', () => {
        const user = new UserInfo(null, { ID: 'u-anon' });
        expect(user.AnonymousVisitorID).toBeUndefined();
        expect(Object.keys(new UserInfo())).not.toContain('AnonymousVisitorID');

        user.AnonymousVisitorID = 'sid-visitor-1';
        expect(user.AnonymousVisitorID).toBe('sid-visitor-1');
        expect(Object.keys(user)).not.toContain('AnonymousVisitorID');
    });
});

describe('UserRoleInfo', () => {
    it('should construct from initData', () => {
        const role = new UserRoleInfo({
            UserID: 'u-1',
            RoleID: 'r-1',
            User: 'John',
            Role: 'Admin'
        });

        expect(role.UserID).toBe('u-1');
        expect(role.RoleID).toBe('r-1');
        expect(role.User).toBe('John');
        expect(role.Role).toBe('Admin');
    });

    it('should default to null values', () => {
        const role = new UserRoleInfo({});

        expect(role.UserID).toBeNull();
        expect(role.RoleID).toBeNull();
    });
});

describe('RoleInfo', () => {
    it('should construct from initData', () => {
        const role = new RoleInfo({
            ID: 'r-1',
            Name: 'Admin',
            Description: 'Administrator role',
            SQLName: 'admin'
        });

        expect(role.ID).toBe('r-1');
        expect(role.Name).toBe('Admin');
        expect(role.Description).toBe('Administrator role');
        expect(role.SQLName).toBe('admin');
    });
});

describe('RowLevelSecurityFilterInfo', () => {
    it('should construct from initData', () => {
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'rls-1',
            Name: 'OwnRecordsOnly',
            FilterText: "OwnerID = '{{UserID}}'",
            Description: 'Only see own records'
        });

        expect(filter.ID).toBe('rls-1');
        expect(filter.Name).toBe('OwnRecordsOnly');
        expect(filter.FilterText).toBe("OwnerID = '{{UserID}}'");
    });

    describe('MarkupFilterText', () => {
        it('should replace user tokens with actual values', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "OwnerID = '{{UserID}}' AND Department = '{{UserName}}'"
            });
            const user = new UserInfo(null, { ID: 'u-123', Name: 'Engineering' });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe("OwnerID = 'u-123' AND Department = 'Engineering'");
        });

        it('should handle missing user properties gracefully', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "OwnerID = '{{UserID}}' AND Team = '{{UserTeam}}'"
            });
            const user = new UserInfo(null, { ID: 'u-123' });

            const result = filter.MarkupFilterText(user);

            // UserTeam doesn't exist on user, so the token remains
            expect(result).toContain("OwnerID = 'u-123'");
            expect(result).toContain('{{UserTeam}}');
        });

        it('should handle null user', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "OwnerID = '{{UserID}}'"
            });

            const result = filter.MarkupFilterText(null as unknown as UserInfo);

            expect(result).toBe("OwnerID = '{{UserID}}'");
        });

        it('should replace all occurrences of a token', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "A = '{{UserID}}' OR B = '{{UserID}}'"
            });
            const user = new UserInfo(null, { ID: 'u-123' });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe("A = 'u-123' OR B = 'u-123'");
        });

        it('should replace numeric tokens like EmployeeID', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: 'EmployeeID = {{UserEmployeeID}}'
            });
            const user = new UserInfo(null, { EmployeeID: 42 });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe('EmployeeID = 42');
        });

        it('should replace boolean tokens', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: 'IsActive = {{UserIsActive}}'
            });
            const user = new UserInfo(null, { IsActive: true });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe('IsActive = true');
        });

        it('should replace mixed string and numeric tokens', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "UserID = '{{UserID}}' AND EmpID = {{UserEmployeeID}}"
            });
            const user = new UserInfo(null, { ID: 'uuid-1', EmployeeID: 7 });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe("UserID = 'uuid-1' AND EmpID = 7");
        });

        it('should skip null values leaving token unresolved', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "X = '{{UserID}}'"
            });
            const user = new UserInfo(null, { ID: null });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe("X = '{{UserID}}'");
        });

        it('should skip object values (arrays, dates) leaving token unresolved', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "X = '{{User__mj_CreatedAt}}'"
            });
            const user = new UserInfo(null, { __mj_CreatedAt: new Date() });

            const result = filter.MarkupFilterText(user);

            // Date is typeof 'object', so it should be skipped
            expect(result).toBe("X = '{{User__mj_CreatedAt}}'");
        });

        it('should skip undefined values leaving token unresolved, not stringify as "undefined"', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "X = '{{UserEmployeeID}}'"
            });
            const user = new UserInfo(null, { EmployeeID: undefined });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe("X = '{{UserEmployeeID}}'");
            expect(result).not.toContain('undefined');
        });

        it('should not become permissive on negation-shaped filters when a value is undefined', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "Status <> '{{UserEmployeeID}}'"
            });
            const user = new UserInfo(null, { EmployeeID: undefined });

            const result = filter.MarkupFilterText(user);

            // Previously this substituted the literal string 'undefined', which a <> comparison
            // would satisfy for virtually every row. It must stay unresolved instead.
            expect(result).toBe("Status <> '{{UserEmployeeID}}'");
        });

        it('should escape embedded single quotes in substituted values', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "LastName = '{{UserLastName}}'"
            });
            const user = new UserInfo(null, { LastName: "O'Brien'; DROP TABLE Users; --" });

            const result = filter.MarkupFilterText(user);

            expect(result).toBe("LastName = 'O''Brien''; DROP TABLE Users; --'");
        });
    });
});

describe('AuthorizationInfo', () => {
    function setupMockProvider(authRoles: Array<{ ID: string; AuthorizationID: string; RoleID: string; Type: string }>) {
        const arInfos = authRoles.map(r => new AuthorizationRoleInfo(r));
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            AuthorizationRoles: arInfos,
            Roles: [
                { ID: 'r-1', Name: 'Admin' },
                { ID: 'r-2', Name: 'User' }
            ]
        } as unknown as ReturnType<typeof Metadata.Provider>);
    }

    afterEach(() => vi.restoreAllMocks());

    it('should construct with correct field values (initData first arg)', () => {
        setupMockProvider([
            { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' }
        ]);
        const auth = new AuthorizationInfo({
            ID: 'auth-1',
            Name: 'CanEdit',
            IsActive: true,
        });

        expect(auth.ID).toBe('auth-1');
        expect(auth.Name).toBe('CanEdit');
        expect(auth.Roles).toHaveLength(1);
    });

    it('should return empty Roles when Metadata.Provider is null (graceful degradation)', () => {
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(null);
        const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
        expect(auth.Roles).toEqual([]);
    });

    describe('UserCanExecute', () => {
        it('should return true when user has matching role (Allow grant)', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
            const user = new UserInfo(null, {
                UserRoles: [{ UserID: 'u-1', RoleID: 'r-1' }]
            });

            expect(auth.UserCanExecute(user)).toBe(true);
        });

        it('should return false when a matching role is a Deny — Deny overrides Allow', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' },
                { ID: 'ar-2', AuthorizationID: 'auth-1', RoleID: 'r-2', Type: 'Deny' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
            const user = new UserInfo(null, {
                UserRoles: [
                    { UserID: 'u-1', RoleID: 'r-1' },
                    { UserID: 'u-1', RoleID: 'r-2' }
                ]
            });

            expect(auth.UserCanExecute(user)).toBe(false);
        });

        it('should return false when only matching roles are Deny', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Deny' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
            const user = new UserInfo(null, {
                UserRoles: [{ UserID: 'u-1', RoleID: 'r-1' }]
            });

            expect(auth.UserCanExecute(user)).toBe(false);
        });

        it('should return false when authorization is not active', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: false });
            const user = new UserInfo(null, {
                UserRoles: [{ UserID: 'u-1', RoleID: 'r-1' }]
            });

            expect(auth.UserCanExecute(user)).toBe(false);
        });

        it('should return false for user with no matching roles', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
            const user = new UserInfo(null, {
                UserRoles: [{ UserID: 'u-1', RoleID: 'r-999' }]
            });

            expect(auth.UserCanExecute(user)).toBe(false);
        });

        it('should return false for null user', () => {
            setupMockProvider([]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });

            expect(auth.UserCanExecute(null as unknown as UserInfo)).toBe(false);
        });
    });

    describe('RoleCanExecute', () => {
        it('should return true when role matches and auth is active', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
            const role = new RoleInfo({ ID: 'r-1', Name: 'Admin' });

            expect(auth.RoleCanExecute(role)).toBe(true);
        });

        it('should return false when the matching authorization-role is a Deny', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Deny' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: true });
            const role = new RoleInfo({ ID: 'r-1', Name: 'Admin' });

            expect(auth.RoleCanExecute(role)).toBe(false);
        });

        it('should return false when auth is not active', () => {
            setupMockProvider([
                { ID: 'ar-1', AuthorizationID: 'auth-1', RoleID: 'r-1', Type: 'Allow' }
            ]);
            const auth = new AuthorizationInfo({ ID: 'auth-1', IsActive: false });
            const role = new RoleInfo({ ID: 'r-1', Name: 'Admin' });

            expect(auth.RoleCanExecute(role)).toBe(false);
        });
    });
});

describe('AuthorizationRoleInfo', () => {
    it('should construct from initData', () => {
        const ar = new AuthorizationRoleInfo({
            ID: 'ar-1',
            AuthorizationID: 'auth-1',
            RoleID: 'r-1',
            Type: 'Allow'
        });

        expect(ar.ID).toBe('ar-1');
        expect(ar.AuthorizationID).toBe('auth-1');
        expect(ar.RoleID).toBe('r-1');
        expect(ar.Type).toBe('Allow');
    });

    describe('AuthorizationType', () => {
        it('should return Allow for allow type', () => {
            const ar = new AuthorizationRoleInfo({ Type: 'Allow' });

            expect(ar.AuthorizationType()).toBe(AuthorizationRoleType.Allow);
        });

        it('should return Deny for deny type', () => {
            const ar = new AuthorizationRoleInfo({ Type: 'Deny' });

            expect(ar.AuthorizationType()).toBe(AuthorizationRoleType.Deny);
        });

        it('should handle case-insensitive comparison', () => {
            const ar = new AuthorizationRoleInfo({ Type: '  allow  ' });

            expect(ar.AuthorizationType()).toBe(AuthorizationRoleType.Allow);
        });
    });

    describe('RoleInfo getter', () => {
        it('should return null by default', () => {
            const ar = new AuthorizationRoleInfo({ Type: 'Allow' });

            expect(ar.RoleInfo).toBeNull();
        });

        it('should return set role after _setRole', () => {
            const ar = new AuthorizationRoleInfo({ Type: 'Allow' });
            const role = new RoleInfo({ ID: 'r-1', Name: 'Admin' });

            ar._setRole(role);

            expect(ar.RoleInfo).toBe(role);
            expect(ar.RoleInfo!.Name).toBe('Admin');
        });
    });
});

describe('AuthorizationRoleType', () => {
    it('should have Allow and Deny constants', () => {
        expect(AuthorizationRoleType.Allow).toBe('Allow');
        expect(AuthorizationRoleType.Deny).toBe('Deny');
    });
});

describe('AuditLogTypeInfo', () => {
    it('should construct from initData', () => {
        const info = new AuditLogTypeInfo({
            ID: 'alt-1',
            Name: 'EntityRead',
            Description: 'Entity was read',
            ParentID: null
        });

        expect(info.ID).toBe('alt-1');
        expect(info.Name).toBe('EntityRead');
        expect(info.Description).toBe('Entity was read');
    });
});

// ─── `$` in substituted values (issue #3171) ───────────────────────────

/**
 * `String.prototype.replace` expands `$$`, `$&`, `` $` `` and `$'` inside a
 * *string* replacement. Every token substitution below feeds runtime data into
 * an RLS predicate, so a `$` in that data used to rewrite the predicate itself —
 * the exact outcome the `'`-escaping on these lines exists to prevent.
 */
describe('RowLevelSecurityFilterInfo — $ in substituted values (#3171)', () => {
    // `$` followed by an ordinary character is NOT special, which is why casual
    // testing with a `$` value passes; the four metacharacter forms are the bug.
    const HOSTILE = ['ac$$me', 'ac$&me', 'ac$`me', "ac$'me", 'ac$1me', 'ac$me'];

    /**
     * The contract is "substituted verbatim, *after* SQL quote-escaping" — the
     * `'`-doubling is deliberate and must survive; only the `$` expansion is the bug.
     */
    const sqlEscape = (s: string) => s.replace(/'/g, "''");

    describe('MarkupFilterText user tokens', () => {
        for (const value of HOSTILE) {
            it(`substitutes ${JSON.stringify(value)} verbatim`, () => {
                const filter = new RowLevelSecurityFilterInfo({
                    FilterText: "OwnerID = '{{UserID}}' AND TenantID = '{{UserName}}'"
                });
                const user = new UserInfo(null, { ID: 'u-123', Name: value });

                expect(filter.MarkupFilterText(user)).toBe(
                    `OwnerID = 'u-123' AND TenantID = '${sqlEscape(value)}'`
                );
            });
        }
    });

    describe('MagicLinkScope tokens', () => {
        for (const value of HOSTILE) {
            it(`substitutes ResourceID ${JSON.stringify(value)} verbatim`, () => {
                const filter = new RowLevelSecurityFilterInfo({
                    FilterText: "ID = '{{ScopeResourceID}}'"
                });
                const user = new UserInfo(null, { ID: 'u-1' });
                user.MagicLinkScope = { ResourceID: value, ResourceType: 'Report' };

                expect(filter.MarkupFilterText(user)).toBe(`ID = '${sqlEscape(value)}'`);
            });
        }
    });

    describe('Acting* tokens', () => {
        for (const value of HOSTILE) {
            it(`substitutes ActingOrganizationID ${JSON.stringify(value)} verbatim`, () => {
                const filter = new RowLevelSecurityFilterInfo({
                    FilterText: "OrgID = '{{ActingOrganizationID}}'"
                });
                const user = new UserInfo(null, { ID: 'u-1' });
                user.APIKeyActingContext = { ActingOrganizationID: value };

                expect(filter.MarkupFilterText(user)).toBe(`OrgID = '${sqlEscape(value)}'`);
            });
        }

        it('renders an ActingCompanyIDs list containing $ verbatim', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: 'CompanyID IN ({{ActingCompanyIDs}})'
            });
            const user = new UserInfo(null, { ID: 'u-1' });
            user.APIKeyActingContext = { ActingCompanyIDs: ['a$&b', 'c$`d'] };

            expect(filter.MarkupFilterText(user)).toBe("CompanyID IN ('a$&b','c$`d')");
        });
    });

    describe('Unified empty-identity rule (B4.7)', () => {
        it('substitutes SQL NULL for empty UserEmail and absent ScopeResourceID so negation predicates fail closed like native RLS', () => {
            const emailFilter = new RowLevelSecurityFilterInfo({
                FilterText: "Email <> '{{UserEmail}}'",
            });
            const emptyEmailUser = new UserInfo(null, { ID: 'u-1', Email: '' });
            expect(emailFilter.MarkupFilterText(emptyEmailUser)).toBe('Email <> NULL');

            const scopeFilter = new RowLevelSecurityFilterInfo({
                FilterText: "ID <> '{{ScopeResourceID}}'",
            });
            const noScopeUser = new UserInfo(null, { ID: 'u-1', Email: 'a@example.com' });
            expect(scopeFilter.MarkupFilterText(noScopeUser)).toBe('ID <> NULL');

            const bound: Array<{ token: string; value: string }> = [];
            const binder = {
                Bind: (token: string, value: string): string => {
                    bound.push({ token, value });
                    return `@p${bound.length - 1}`;
                },
            };
            expect(emailFilter.MarkupFilterParameterized(emptyEmailUser, binder)).toBe('Email <> NULL');
            expect(scopeFilter.MarkupFilterParameterized(noScopeUser, binder)).toBe('ID <> NULL');
            expect(bound).toEqual([]);
        });

        it('does not break out of larger string literals containing escaped quotes around empty tokens', () => {
            const likeFilter = new RowLevelSecurityFilterInfo({
                FilterText: "Notes LIKE '%''{{ScopeResourceID}}''%'",
            });
            const noScopeUser = new UserInfo(null, { ID: 'u-1', Email: 'a@example.com' });
            expect(likeFilter.MarkupFilterText(noScopeUser)).toBe("Notes LIKE '%''''%'");
        });

        it('binds whole-literal tokens inside PostgreSQL ARRAY[...] expressions', () => {
            const pgArrayFilter = new RowLevelSecurityFilterInfo({
                FilterText: `OwnerID = ANY(ARRAY['{{UserID}}']::uuid[])`,
            });
            const user = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111' });
            const bound: Array<{ token: string; value: string }> = [];
            const binder = {
                Bind: (token: string, value: string): string => {
                    bound.push({ token, value });
                    return `$${bound.length}`;
                },
            };
            expect(pgArrayFilter.MarkupFilterParameterized(user, binder, { platform: 'postgresql' }))
                .toBe('OwnerID = ANY(ARRAY[$1]::uuid[])');
            expect(bound).toEqual([{ token: 'UserID', value: '11111111-1111-4111-8111-111111111111' }]);
        });

        it('N1: pins the documented behavioral change for empty-string checks on {{ScopeResourceID}} (now SQL NULL instead of empty string)', () => {
            // Previously `'{{ScopeResourceID}}' = ''` rendered `'' = ''` (TRUE when unscoped).
            // Under the unified fail-closed NULL rule, it renders `NULL = ''` (SQL UNKNOWN, fail-closed);
            // filters checking for absent scope should use `'{{ScopeResourceID}}' IS NULL`.
            const legacyIdiomFilter = new RowLevelSecurityFilterInfo({
                FilterText: "'{{ScopeResourceID}}' = '' OR OwnerID = '{{UserID}}'",
            });
            const unscopedUser = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111' });
            expect(legacyIdiomFilter.MarkupFilterText(unscopedUser))
                .toBe("NULL = '' OR OwnerID = '11111111-1111-4111-8111-111111111111'");

            const recommendedFilter = new RowLevelSecurityFilterInfo({
                FilterText: "'{{ScopeResourceID}}' IS NULL OR ExternalID = '{{ScopeResourceID}}'",
            });
            expect(recommendedFilter.MarkupFilterText(unscopedUser))
                .toBe('NULL IS NULL OR ExternalID = NULL');
        });

        it('resolves {{IsAnonymous}} to 0 for regular users, 1 for scoped magic-link/widget guests, and NULL when ID is blank or magic-link guest is unscoped', () => {
            const filter = new RowLevelSecurityFilterInfo({
                FilterText: "OwnerID = '{{UserID}}' AND '{{IsAnonymous}}' <> '1'",
            });

            const regular = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111' });
            expect(filter.MarkupFilterText(regular)).toBe("OwnerID = '11111111-1111-4111-8111-111111111111' AND '0' <> '1'");

            const scopedAnonGuest = new UserInfo(null, { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' });
            scopedAnonGuest.IsMagicLinkAnonymous = true;
            scopedAnonGuest.MagicLinkScope = { ResourceType: 'Conversation', ResourceID: '33333333-3333-4333-8333-333333333333' } as UserInfo['MagicLinkScope'];
            expect(filter.MarkupFilterText(scopedAnonGuest)).toBe("OwnerID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' AND '1' <> '1'");

            const visitorAnonGuest = new UserInfo(null, { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' });
            visitorAnonGuest.IsMagicLinkAnonymous = true;
            visitorAnonGuest.AnonymousVisitorID = 'visitor-1';
            expect(filter.MarkupFilterText(visitorAnonGuest)).toBe("OwnerID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' AND '1' <> '1'");

            // Unscoped IsMagicLinkAnonymous without ScopeResourceID or AnonymousVisitorID fails closed
            // identically to BuildRLSSessionStamp (EMPTY_RLS_SESSION_STAMP -> all identity tokens NULL).
            const unscopedAnonGuest = new UserInfo(null, { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' });
            unscopedAnonGuest.IsMagicLinkAnonymous = true;
            expect(filter.MarkupFilterText(unscopedAnonGuest)).toBe("OwnerID = NULL AND NULL <> '1'");

            const scopeFilter = new RowLevelSecurityFilterInfo({
                FilterText: "VisitorID = '{{ScopeResourceID}}'",
            });
            expect(scopeFilter.MarkupFilterText(visitorAnonGuest)).toBe("VisitorID = 'visitor-1'");
            expect(scopeFilter.MarkupFilterText(unscopedAnonGuest)).toBe("VisitorID = NULL");
            const regularWithStaleVisitor = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111' });
            regularWithStaleVisitor.AnonymousVisitorID = 'stale-visitor';
            expect(scopeFilter.MarkupFilterText(regularWithStaleVisitor)).toBe("VisitorID = NULL");

            const widgetGuest = new UserInfo(null, { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' });
            widgetGuest.WidgetGuestContext = { WidgetID: 'w-1' };
            expect(filter.MarkupFilterText(widgetGuest)).toBe("OwnerID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' AND '1' <> '1'");

            const blankUser = new UserInfo(null, { ID: '' });
            expect(filter.MarkupFilterText(blankUser)).toBe("OwnerID = NULL AND NULL <> '1'");
        });
    });

    describe('UserInfo LinkedEntityID and LinkedEntityRecordID typing', () => {
        it('accepts UUID strings and null on LinkedEntityID and LinkedEntityRecordID', () => {
            const linkedEntityId: string | null = '11111111-1111-1111-1111-111111111111';
            const linkedRecordId: string | null = '22222222-2222-2222-2222-222222222222';
            const user = new UserInfo(null, {
                ID: 'u-linked',
                LinkedEntityID: linkedEntityId,
                LinkedEntityRecordID: linkedRecordId,
            });

            const readEntityId: string = user.LinkedEntityID;
            const readRecordId: string = user.LinkedEntityRecordID;
            expect(readEntityId).toBe(linkedEntityId);
            expect(readRecordId).toBe(linkedRecordId);
        });
    });
});
