import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ResolverBase } from '../generic/ResolverBase';
import type { UserPayload } from '../types';

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

class TestConnectedAccountResolver extends ResolverBase {
    public runCheckReadPermissions(entityName: string, userPayload: UserPayload, provider: IMetadataProvider): void {
        this.CheckUserReadPermissions(entityName, userPayload, provider);
    }

    public runGetRlsWhereClause(
        provider: DatabaseProviderBase,
        entityName: string,
        userPayload: UserPayload,
        type: EntityPermissionType,
        prefix: string
    ): string {
        return this.getRowLevelSecurityWhereClause(provider, entityName, userPayload, type, prefix);
    }

    public runArrayMap(
        entityName: string,
        rows: Record<string, string>[],
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<Record<string, string>[]> {
        return this.ArrayMapFieldNamesToCodeNames(entityName, rows, contextUser, provider) as Promise<
            Record<string, string>[]
        >;
    }
}

class StubPermissiveEntityInfo extends EntityInfo {
    constructor(name: string) {
        super({ ID: '00000000-0000-4000-8000-000000000099', Name: name });
    }

    public override GetUserPermisions(): {
        CanCreate: boolean;
        CanRead: boolean;
        CanUpdate: boolean;
        CanDelete: boolean;
    } {
        return { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false };
    }

    public override GetEffectiveRowFilterWhereClause(): string {
        return '';
    }
}

function makeUser(id: string, email: string, type: 'User' | 'Owner', roles: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: email,
        Email: email,
        Type: type,
        UserRoles: roles.map((role, idx) => ({
            ID: `00000000-0000-0000-0000-00000000000${idx + 1}`,
            UserID: id,
            RoleID: `00000000-0000-0000-0000-00000000001${idx + 1}`,
            Role: role,
        })),
    });
}

function makeStubProvider(entities: EntityInfo[]): DatabaseProviderBase {
    const stub = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    Object.defineProperty(stub, 'Entities', { value: entities, configurable: true });
    stub.EntityByName = (name: string) =>
        entities.find(e => e.Name.trim().toLowerCase() === name.trim().toLowerCase());
    stub.QuoteIdentifier = (col: string) => `[${col}]`;
    return stub;
}

describe('ADV-2: ResolverBase direct by-ID GraphQL guards for Connected Accounts and Token Vault', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('throws AuthorizationError in CheckUserReadPermissions for non-System callers on MJ: User Connected Account Tokens even if metadata grants CanRead', () => {
        const resolver = new TestConnectedAccountResolver();
        const uiUser = makeUser(USER_A_ID, 'usera@example.test', 'User', ['UI']);
        const ownerDev = makeUser('22222222-2222-4222-8222-222222222222', 'admin@example.test', 'Owner', ['Developer', 'UI']);
        const sysUser = makeUser(SYSTEM_USER_ID, 'system@example.test', 'Owner', ['System']);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => u.ID.toUpperCase() === SYSTEM_USER_ID
        );

        const tokenEntity = new StubPermissiveEntityInfo('MJ: User Connected Account Tokens');
        const provider = makeStubProvider([tokenEntity]);

        expect(() =>
            resolver.runCheckReadPermissions(
                'MJ: User Connected Account Tokens',
                { email: uiUser.Email, userRecord: uiUser },
                provider
            )
        ).toThrow(/restricted to System/);

        expect(() =>
            resolver.runCheckReadPermissions(
                'MJ: User Connected Account Tokens',
                { email: ownerDev.Email, userRecord: ownerDev },
                provider
            )
        ).toThrow(/restricted to System/);

        expect(() =>
            resolver.runCheckReadPermissions(
                'MJ: User Connected Account Tokens',
                { email: sysUser.Email, userRecord: sysUser },
                provider
            )
        ).not.toThrow();
    });

    it('forces (1 = 0) on tokens and owner-only UserID filter on connected accounts in getRowLevelSecurityWhereClause even before metadata RLS binding', () => {
        const resolver = new TestConnectedAccountResolver();
        const uiUser = makeUser(USER_A_ID, 'usera@example.test', 'User', ['UI']);
        const sysUser = makeUser(SYSTEM_USER_ID, 'system@example.test', 'Owner', ['System']);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            u => u.ID.toUpperCase() === SYSTEM_USER_ID
        );

        const tokenEntity = new StubPermissiveEntityInfo('MJ: User Connected Account Tokens');
        const accountEntity = new StubPermissiveEntityInfo('MJ: User Connected Accounts');
        const provider = makeStubProvider([tokenEntity, accountEntity]);

        const tokenWhere = resolver.runGetRlsWhereClause(
            provider,
            'MJ: User Connected Account Tokens',
            { email: uiUser.Email, userRecord: uiUser },
            EntityPermissionType.Read,
            'AND'
        );
        expect(tokenWhere).toBe('AND (1 = 0)');

        const accountWhere = resolver.runGetRlsWhereClause(
            provider,
            'MJ: User Connected Accounts',
            { email: uiUser.Email, userRecord: uiUser },
            EntityPermissionType.Read,
            'AND'
        );
        expect(accountWhere).toBe(`AND ([UserID] = '${USER_A_ID}')`);

        const sysTokenWhere = resolver.runGetRlsWhereClause(
            provider,
            'MJ: User Connected Account Tokens',
            { email: sysUser.Email, userRecord: sysUser },
            EntityPermissionType.Read,
            'AND'
        );
        expect(sysTokenWhere).toBe('');
    });

    it('returns empty array from ArrayMapFieldNamesToCodeNames for MJ: User Connected Account Tokens', async () => {
        const resolver = new TestConnectedAccountResolver();
        const uiUser = makeUser(USER_A_ID, 'usera@example.test', 'User', ['UI']);
        const provider = makeStubProvider([]);
        const result = await resolver.runArrayMap(
            'MJ: User Connected Account Tokens',
            [{ ID: '44444444-4444-4444-8444-444444444444', EncryptedTokenJSON: '$ENC$secret' }],
            uiUser,
            provider
        );
        expect(result).toEqual([]);
    });
});
