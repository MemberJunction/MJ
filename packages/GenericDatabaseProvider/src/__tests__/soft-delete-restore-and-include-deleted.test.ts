import { describe, it, expect, vi } from 'vitest';
import { CompositeKey, EntityInfo, UserInfo } from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import { ShouldIncludeFieldInParams } from '../crudSprocFieldRules';

const ssDialect = new SQLServerDialect();

function makeSoftEntity(overrides: Record<string, unknown> = {}, extraFields: Record<string, unknown>[] = []): EntityInfo {
    const id = (overrides.ID as string) ?? '10000000-0000-0000-0000-000000000010';
    return new EntityInfo({
        ID: id,
        Name: 'NF Customers',
        SchemaName: 'nf',
        BaseTable: 'co_customer',
        BaseTableCodeName: 'co_customer',
        BaseView: 'vwco_customers',
        BaseViewGenerated: true,
        DeleteType: 'Soft',
        TrackRecordChanges: true,
        EntityFields: [
            { ID: 'f-pk', EntityID: id, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowUpdateAPI: false, AllowsNull: false, Sequence: 1 },
            { ID: 'f-name', EntityID: id, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, AllowUpdateAPI: true, AllowsNull: true, Sequence: 2 },
            { ID: 'f-del', EntityID: id, Name: '__mj_DeletedAt', Type: 'datetimeoffset', IsPrimaryKey: false, AllowUpdateAPI: false, AllowsNull: true, Sequence: 100 },
            ...extraFields.map((f, i) => ({ EntityID: id, IsPrimaryKey: false, IsVirtual: false, AutoIncrement: false, AllowUpdateAPI: true, AllowsNull: false, Sequence: 10 + i, ...f })),
        ],
        EntityPermissions: [],
        ...overrides,
    });
}

describe('Soft-delete IncludeDeleted & Restore (#6805 D2, D3, D6, D8)', () => {
    it('D4: ShouldIncludeFieldInParams excludes DeleteIndicatorField for create/update/delete', () => {
        const entity = makeSoftEntity(
            { DeleteIndicatorFieldID: 'f-flag', DeleteIndicatorDeletedValue: '1', DeleteIndicatorLiveValue: '0' },
            [{ ID: 'f-flag', Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );
        const flag = entity.Fields.find(f => f.Name === 'cst_delete_flag')!;
        expect(ShouldIncludeFieldInParams(flag, 'create')).toBe(false);
        expect(ShouldIncludeFieldInParams(flag, 'update')).toBe(false);
        expect(ShouldIncludeFieldInParams(flag, 'delete')).toBe(false);
    });

    it('D6: resolveEffectiveBaseViewTarget routes IncludeDeleted=true to <GeneratedViewName>_All and rejects AlternateBaseView / Materialized', async () => {
        const entity = makeSoftEntity();
        const provider = Object.create(GenericDatabaseProvider.prototype) as {
            resolveEffectiveBaseViewTarget: (e: EntityInfo, params?: Record<string, unknown>) => Promise<{ schemaName: string; viewName: string }>;
        };

        expect(await provider.resolveEffectiveBaseViewTarget(entity, { IncludeDeleted: true })).toEqual({
            schemaName: 'nf',
            viewName: 'vwco_customers_All',
        });
        expect(await provider.resolveEffectiveBaseViewTarget(entity, {})).toEqual({
            schemaName: 'nf',
            viewName: 'vwco_customers',
        });
        await expect(
            provider.resolveEffectiveBaseViewTarget(entity, { IncludeDeleted: true, AlternateBaseView: 'vwCustom' })
        ).rejects.toThrow(/IncludeDeleted cannot be combined with AlternateBaseView/);
        await expect(
            provider.resolveEffectiveBaseViewTarget(entity, { IncludeDeleted: true, DataSource: 'Materialized' })
        ).rejects.toThrow(/IncludeDeleted cannot be combined with DataSource: 'Materialized'/);
    });

    it('D3: Restore refuses when caller lacks Delete permission', async () => {
        const entityInfo = makeSoftEntity();
        vi.spyOn(entityInfo, 'GetUserPermisions').mockReturnValue({ CanDelete: false } as ReturnType<EntityInfo['GetUserPermisions']>);

        const executeSQL = vi.fn();
        const provider = Object.create(GenericDatabaseProvider.prototype) as GenericDatabaseProvider & {
            ExecuteSQL: typeof executeSQL;
        };
        provider.ExecuteSQL = executeSQL;

        const fakeEntity = {
            EntityInfo: entityInfo,
            PrimaryKey: CompositeKey.FromID('aaaa-bbbb'),
            Get: vi.fn(),
        };

        await expect(
            provider.Restore(fakeEntity as never, { ID: 'u1', Email: 'u1@test.com' } as UserInfo)
        ).rejects.toThrow(/does not have Delete permission/);
        expect(executeSQL).not.toHaveBeenCalled();
    });

    it('D2: Restore clears __mj_DeletedAt, resets indicator column to live value, and logs RecordChange with Type=Update', async () => {
        const entityInfo = makeSoftEntity(
            { DeleteIndicatorFieldID: 'f-flag', DeleteIndicatorDeletedValue: '1', DeleteIndicatorLiveValue: '0' },
            [{ ID: 'f-flag', Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );
        vi.spyOn(entityInfo, 'GetUserPermisions').mockReturnValue({ CanDelete: true } as ReturnType<EntityInfo['GetUserPermisions']>);

        const executedSQL: string[] = [];
        const logRecordChange = vi.fn().mockResolvedValue(undefined);
        const provider = Object.create(GenericDatabaseProvider.prototype) as Record<string, unknown>;
        Object.defineProperty(provider, 'PlatformKey', { value: 'sqlserver' });
        Object.defineProperty(provider, 'Dialect', { value: ssDialect });
        provider.QuoteSchemaAndView = (s: string, t: string) => `[${s}].[${t}]`;
        provider.QuoteIdentifier = (n: string) => `[${n}]`;
        provider.ExecuteSQL = vi.fn(async (sql: string) => {
            executedSQL.push(sql);
            if (sql.startsWith('SELECT')) {
                return [{ ID: 'aaaa-bbbb', Name: 'Alice', __mj_DeletedAt: '2026-12-01T00:00:00Z', cst_delete_flag: '1' }];
            }
            return [];
        });
        provider.LogRecordChange = logRecordChange;
        provider.Load = vi.fn().mockResolvedValue({ ID: 'aaaa-bbbb', Name: 'Alice', __mj_DeletedAt: null, cst_delete_flag: '0' });

        const fakeEntity = {
            EntityInfo: entityInfo,
            PrimaryKey: CompositeKey.FromID('aaaa-bbbb'),
            Get: vi.fn(),
        };

        const ok = await GenericDatabaseProvider.prototype.Restore.call(
            provider,
            fakeEntity as never,
            { ID: 'u1', Email: 'u1@test.com' } as UserInfo
        );
        expect(ok).toBe(true);
        const updateSql = executedSQL.find(s => s.startsWith('UPDATE'))!;
        expect(updateSql).toContain('[__mj_DeletedAt] = NULL');
        expect(updateSql).toContain("[cst_delete_flag] = '0'");
        expect(updateSql).toContain('AND [__mj_DeletedAt] IS NOT NULL');
        expect(logRecordChange).toHaveBeenCalledTimes(1);
        expect(logRecordChange.mock.calls[0][5]).toBe('Update');
    });

    it('D8: Restore refuses when an IS-A Soft parent ancestor is still soft-deleted', async () => {
        const parent = makeSoftEntity({
            ID: '10000000-0000-0000-0000-000000000001',
            Name: 'Products',
            BaseTable: 'Product',
            BaseView: 'vwProducts',
        });
        const child = makeSoftEntity({
            ID: '10000000-0000-0000-0000-000000000002',
            Name: 'Meetings',
            BaseTable: 'Meeting',
            BaseView: 'vwMeetings',
            ParentID: parent.ID,
        });
        vi.spyOn(child, 'GetUserPermisions').mockReturnValue({ CanDelete: true } as ReturnType<EntityInfo['GetUserPermisions']>);
        Object.defineProperty(child, 'IsChildType', { value: true });
        Object.defineProperty(child, 'ParentChain', { value: [parent] });

        const executedSQL: string[] = [];
        const provider = Object.create(GenericDatabaseProvider.prototype) as Record<string, unknown>;
        Object.defineProperty(provider, 'PlatformKey', { value: 'sqlserver' });
        Object.defineProperty(provider, 'Dialect', { value: ssDialect });
        provider.QuoteSchemaAndView = (s: string, t: string) => `[${s}].[${t}]`;
        provider.QuoteIdentifier = (n: string) => `[${n}]`;
        provider.ExecuteSQL = vi.fn(async (sql: string) => {
            executedSQL.push(sql);
            // 0 rows matching `WHERE ID = ... AND __mj_DeletedAt IS NULL` => parent is soft-deleted
            if (sql.includes('[Product]')) return [];
            return [];
        });

        const fakeEntity = {
            EntityInfo: child,
            PrimaryKey: CompositeKey.FromID('aaaa-bbbb'),
            Get: vi.fn(),
        };

        await expect(
            GenericDatabaseProvider.prototype.Restore.call(
                provider,
                fakeEntity as never,
                { ID: 'u1', Email: 'u1@test.com' } as UserInfo
            )
        ).rejects.toThrow(/IS-A parent 'Products' is soft-deleted/);
        expect(executedSQL.some(s => s.startsWith('UPDATE'))).toBe(false);
    });
});
