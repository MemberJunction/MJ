import { describe, expect, it } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    CanUserManageOrganizationConnectors,
    CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
    type ConnectedAccountAuthorizationMetadata,
} from '../custom/connectedAccountAccess';

const ORG_AUTH_ID = '704098C7-E0A3-4A8D-A3B0-6C796DDEA62B';
const PARENT_AUTH_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ROLE_ID = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const UI_ROLE_ID = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const DENY_ROLE_ID = '99999999-9999-4999-8999-999999999999';

function makeUser(options: { id?: string; type?: string; roleIds?: string[] }): UserInfo {
    const id = options.id ?? 'user-1';
    return new UserInfo(null, {
        ID: id,
        Name: 'Test User',
        Email: 'user@example.com',
        Type: options.type ?? 'User',
        UserRoles: (options.roleIds ?? []).map((roleId) => ({ UserID: id, RoleID: roleId })),
    });
}

function makeMetadata(options: {
    authorizations?: AuthorizationInfo[];
    authorizationRoles?: AuthorizationRoleInfo[];
}): ConnectedAccountAuthorizationMetadata {
    return {
        Authorizations: options.authorizations ?? [],
        AuthorizationRoles: options.authorizationRoles ?? [],
    };
}

describe('CanUserManageOrganizationConnectors', () => {
    const orgAuth = new AuthorizationInfo({
        ID: ORG_AUTH_ID,
        Name: CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
        ParentID: null,
        IsActive: true,
    });

    it('fails closed when user or user ID is missing', () => {
        const meta = makeMetadata({
            authorizations: [orgAuth],
            authorizationRoles: [
                new AuthorizationRoleInfo({
                    ID: 'ar-1',
                    AuthorizationID: ORG_AUTH_ID,
                    RoleID: ADMIN_ROLE_ID,
                    Type: 'Allow',
                }),
            ],
        });
        expect(CanUserManageOrganizationConnectors(null, meta)).toBe(false);
        expect(CanUserManageOrganizationConnectors(makeUser({ id: '   ', type: 'Owner' }), meta)).toBe(false);
    });

    it('grants access to Owner users (including space-padded NCHAR values) even without authorization rows', () => {
        const emptyMeta = makeMetadata({});
        expect(
            CanUserManageOrganizationConnectors(makeUser({ type: 'Owner          ', roleIds: [] }), emptyMeta)
        ).toBe(true);
        expect(
            CanUserManageOrganizationConnectors(makeUser({ type: 'Owner', roleIds: [] }), null)
        ).toBe(true);
    });

    it('grants access to internal System user via WellKnownUserSource', () => {
        const systemUser = makeUser({ id: 'sys-1', type: 'User' });
        const orig = WellKnownUserSource.Instance.IsSystemUser;
        WellKnownUserSource.Instance.IsSystemUser = (u) => u?.ID === 'sys-1';
        try {
            expect(CanUserManageOrganizationConnectors(systemUser, makeMetadata({}))).toBe(true);
        } finally {
            WellKnownUserSource.Instance.IsSystemUser = orig;
        }
    });

    it('grants access to non-Owner user holding an explicit Allow grant (and denies non-holders)', () => {
        const meta = makeMetadata({
            authorizations: [orgAuth],
            authorizationRoles: [
                new AuthorizationRoleInfo({
                    ID: 'ar-1',
                    AuthorizationID: ORG_AUTH_ID,
                    RoleID: ADMIN_ROLE_ID,
                    Type: 'Allow',
                }),
            ],
        });

        expect(
            CanUserManageOrganizationConnectors(makeUser({ type: 'User', roleIds: [ADMIN_ROLE_ID] }), meta)
        ).toBe(true);
        expect(
            CanUserManageOrganizationConnectors(makeUser({ type: 'User', roleIds: [UI_ROLE_ID] }), meta)
        ).toBe(false);
        expect(CanUserManageOrganizationConnectors(makeUser({ type: 'User', roleIds: [] }), meta)).toBe(
            false
        );
    });

    it('walks active parent hierarchy and lets explicit Deny override ancestor Allow (fail-closed)', () => {
        const parent = new AuthorizationInfo({
            ID: PARENT_AUTH_ID,
            Name: 'Connected Accounts: Admin Root',
            ParentID: null,
            IsActive: true,
        });
        const child = new AuthorizationInfo({
            ID: ORG_AUTH_ID,
            Name: CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
            ParentID: PARENT_AUTH_ID,
            IsActive: true,
        });
        const meta = makeMetadata({
            authorizations: [parent, child],
            authorizationRoles: [
                new AuthorizationRoleInfo({
                    ID: 'ar-parent',
                    AuthorizationID: PARENT_AUTH_ID,
                    RoleID: ADMIN_ROLE_ID,
                    Type: 'Allow',
                }),
                new AuthorizationRoleInfo({
                    ID: 'ar-child-deny',
                    AuthorizationID: ORG_AUTH_ID,
                    RoleID: DENY_ROLE_ID,
                    Type: 'Deny',
                }),
            ],
        });

        expect(
            CanUserManageOrganizationConnectors(makeUser({ type: 'User', roleIds: [ADMIN_ROLE_ID] }), meta)
        ).toBe(true);
        expect(
            CanUserManageOrganizationConnectors(
                makeUser({ type: 'User', roleIds: [ADMIN_ROLE_ID, DENY_ROLE_ID] }),
                meta
            )
        ).toBe(false);

        const inactiveChild = new AuthorizationInfo({
            ID: ORG_AUTH_ID,
            Name: CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
            ParentID: PARENT_AUTH_ID,
            IsActive: false,
        });
        expect(
            CanUserManageOrganizationConnectors(
                makeUser({ type: 'User', roleIds: [ADMIN_ROLE_ID] }),
                makeMetadata({
                    authorizations: [parent, inactiveChild],
                    authorizationRoles: meta.AuthorizationRoles,
                })
            )
        ).toBe(false);
    });
});
