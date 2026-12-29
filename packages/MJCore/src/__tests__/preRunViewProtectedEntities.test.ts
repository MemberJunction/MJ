import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    RegisterPreRunViewProtectedEntity,
    IsPreRunViewProtectedEntity,
    GetPreRunViewProtectedEntities,
    ClearPreRunViewProtectedEntities,
    RegisterPostRunViewProtectedEntity,
    ClearPostRunViewProtectedEntities,
    IsHookProtectedEntity,
    RegisterDataHook,
    ClearAllDataHooks,
} from '../generic/dataHooks';
import { UserReadsEveryRecord } from '../generic/recordReadability';
import { EntityInfo, EntityPermissionInfo, EntityPermissionType } from '../generic/entityInfo';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';

describe('PreRunViewProtectedEntities registry (SEC-02)', () => {
    let savedPre: string[];
    let savedPost: string[];

    beforeEach(() => {
        savedPre = Array.from(GetPreRunViewProtectedEntities());
        savedPost = [];
        ClearPreRunViewProtectedEntities();
        ClearPostRunViewProtectedEntities();
    });

    afterEach(() => {
        ClearPreRunViewProtectedEntities();
        ClearPostRunViewProtectedEntities();
        for (const name of savedPre) {
            RegisterPreRunViewProtectedEntity(name);
        }
        for (const name of savedPost) {
            RegisterPostRunViewProtectedEntity(name);
        }
        ClearAllDataHooks();
    });

    it('registers and matches entity names case-insensitively with trimming', () => {
        expect(IsPreRunViewProtectedEntity('Content Items')).toBe(false);

        RegisterPreRunViewProtectedEntity('Content Items');

        expect(IsPreRunViewProtectedEntity('Content Items')).toBe(true);
        expect(IsPreRunViewProtectedEntity('  content items  ')).toBe(true);
        expect(IsPreRunViewProtectedEntity('CONTENT ITEMS')).toBe(true);
        expect(IsPreRunViewProtectedEntity('Other Entity')).toBe(false);
    });

    it('deduplicates registrations and ignores blank names', () => {
        RegisterPreRunViewProtectedEntity('');
        RegisterPreRunViewProtectedEntity('   ');
        RegisterPreRunViewProtectedEntity('Orders');
        RegisterPreRunViewProtectedEntity('orders');
        RegisterPreRunViewProtectedEntity('  ORDERS  ');

        expect(GetPreRunViewProtectedEntities().size).toBe(1);
    });

    it('is reported by IsHookProtectedEntity alongside PostRunView-protected entities', () => {
        expect(IsHookProtectedEntity('Tenant Invoices')).toBe(false);
        RegisterPreRunViewProtectedEntity('Tenant Invoices');
        expect(IsHookProtectedEntity('Tenant Invoices')).toBe(true);

        RegisterPostRunViewProtectedEntity('MJ: Artifacts');
        expect(IsHookProtectedEntity('MJ: Artifacts')).toBe(true);
    });

    it('is preserved across ClearAllDataHooks()', () => {
        RegisterDataHook('PreRunView', (params: unknown) => params);
        RegisterPreRunViewProtectedEntity('Tenant Invoices');

        ClearAllDataHooks();

        expect(IsPreRunViewProtectedEntity('Tenant Invoices')).toBe(true);
    });

    it('causes UserReadsEveryRecord to return false even when CanRead is unfiltered by SQL RLS', () => {
        const roleId = 'role-ui';
        const entity = new EntityInfo({
            ID: 'ent-tenant-orders',
            Name: 'Tenant Orders',
            SchemaName: 'dbo',
            BaseTable: 'TenantOrder',
            BaseView: 'vwTenantOrders',
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: 'ent-tenant-orders',
                    RoleID: roleId,
                    CanRead: true,
                    ReadRLSFilterID: null,
                }),
            ],
        });
        const user = new UserInfo(null, {
            ID: 'user-1',
            Name: 'Regular User',
            Email: 'user@example.com',
            Type: 'User',
            UserRoles: [new UserRoleInfo({ UserID: 'user-1', RoleID: roleId })],
        });

        expect(entity.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '')).toBe('');
        expect(UserReadsEveryRecord(entity, user)).toBe(true);

        RegisterPreRunViewProtectedEntity('Tenant Orders');
        expect(UserReadsEveryRecord(entity, user)).toBe(false);
    });
});
