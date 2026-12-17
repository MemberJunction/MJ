import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    CreateRestrictedRoleAndUser,
    GrantTemporaryEntityPermissions,
    type SecurityCleanupFn,
} from '../checks/canon-wave2-security.fixtures';

interface MockEntityRecord {
    ID: string;
    EntityName: string;
    Fields: Record<string, unknown>;
    Saved: boolean;
    Deleted: boolean;
    NewRecord(): void;
    Save(): Promise<boolean>;
    Delete(): Promise<boolean>;
    LatestResult: { CompleteMessage: string };
}

function makeFakeContext(options: {
    platformKey: 'sqlserver' | 'postgresql';
    entities: ReadonlyArray<{ ID: string; Name: string; EnableFieldLevelSecurity?: boolean }>;
}): {
    ctx: IntegrationCheckContext;
    executedSql: string[];
    entityOps: Array<{ entityName: string; op: 'save' | 'delete'; fields: Record<string, unknown> }>;
    refreshCalls: () => number;
} {
    const executedSql: string[] = [];
    const entityOps: Array<{ entityName: string; op: 'save' | 'delete'; fields: Record<string, unknown> }> = [];
    let refreshCount = 0;
    let nextId = 1;

    const entitiesByLower = new Map<string, EntityInfo>();
    for (const e of options.entities) {
        entitiesByLower.set(e.Name.toLowerCase(), {
            ID: e.ID,
            Name: e.Name,
            EnableFieldLevelSecurity: e.EnableFieldLevelSecurity ?? false,
        } as EntityInfo);
    }

    const provider = {
        PlatformKey: options.platformKey,
        Entities: Array.from(entitiesByLower.values()),
        EntityByName: (name: string) => entitiesByLower.get(name.toLowerCase()),
        Refresh: vi.fn(async () => {
            refreshCount++;
            return true;
        }),
        ExecuteSQL: vi.fn(async (sql: string) => {
            executedSql.push(sql);
            return [];
        }),
        GetEntityObject: vi.fn(async (entityName: string) => {
            const backing: Record<string, unknown> = {};
            const id = `00000000-0000-0000-0000-${String(nextId++).padStart(12, '0')}`;
            const record: MockEntityRecord = {
                ID: id,
                EntityName: entityName,
                Fields: backing,
                Saved: false,
                Deleted: false,
                LatestResult: { CompleteMessage: '' },
                NewRecord() {
                    backing.ID = id;
                },
                async Save() {
                    record.Saved = true;
                    entityOps.push({ entityName, op: 'save', fields: { ...backing } });
                    return true;
                },
                async Delete() {
                    record.Deleted = true;
                    entityOps.push({ entityName, op: 'delete', fields: { ...backing } });
                    return true;
                },
            };
            return new Proxy(record, {
                get(target, prop, receiver) {
                    if (prop in target) {
                        return Reflect.get(target, prop, receiver);
                    }
                    return backing[String(prop)];
                },
                set(target, prop, value, receiver) {
                    if (prop in target) {
                        return Reflect.set(target, prop, value, receiver);
                    }
                    backing[String(prop)] = value;
                    return true;
                },
            });
        }),
    };

    const ctx = {
        Schema: '__mj',
        Provider: provider as unknown as IntegrationCheckContext['Provider'],
        User: { ID: 'ADMIN-USER-ID', Name: 'Admin' } as UserInfo,
    } as IntegrationCheckContext;

    return {
        ctx,
        executedSql,
        entityOps,
        refreshCalls: () => refreshCount,
    };
}

describe('CreateRestrictedRoleAndUser EntityPermission batching', () => {
    it('batches plain read-only EntityPermission rows into one PostgreSQL INSERT and one exact-ID DELETE', async () => {
        const { ctx, executedSql, entityOps, refreshCalls } = makeFakeContext({
            platformKey: 'postgresql',
            entities: [
                { ID: '11111111-1111-1111-1111-111111111111', Name: 'MJ: Graphs' },
                { ID: '22222222-2222-2222-2222-222222222222', Name: 'MJ: Artifacts' },
                { ID: '33333333-3333-3333-3333-333333333333', Name: 'MJ: Companies' },
            ],
        });

        const cleanups: SecurityCleanupFn[] = [];
        const fixture = await CreateRestrictedRoleAndUser(ctx, cleanups, {
            Tag: 'batch_pg_test',
            ReadEntities: ['MJ: Graphs', 'MJ: Artifacts', 'MJ: Companies'],
        });

        expect(entityOps.filter((op) => op.entityName === 'MJ: Entity Permissions')).toHaveLength(0);
        expect(refreshCalls()).toBe(1);

        const inserts = executedSql.filter((s) => s.startsWith('INSERT INTO "__mj"."EntityPermission"'));
        expect(inserts).toHaveLength(1);
        expect(inserts[0]).toContain("FALSE, TRUE, FALSE, FALSE, NULL, NULL, NULL, NULL, 'Allow'");
        expect(inserts[0]).toContain('11111111-1111-1111-1111-111111111111');
        expect(inserts[0]).toContain('22222222-2222-2222-2222-222222222222');
        expect(inserts[0]).toContain('33333333-3333-3333-3333-333333333333');
        expect(inserts[0]).toContain(fixture.RoleID);

        for (let i = cleanups.length - 1; i >= 0; i--) {
            await cleanups[i]();
        }

        const deletes = executedSql.filter((s) => s.startsWith('DELETE FROM "__mj"."EntityPermission" WHERE "ID" IN ('));
        expect(deletes).toHaveLength(1);
        expect(refreshCalls()).toBe(2);
    });

    it('uses SQL Server quoting and bit literals for batched EntityPermission grants', async () => {
        const { ctx, executedSql, entityOps } = makeFakeContext({
            platformKey: 'sqlserver',
            entities: [
                { ID: '11111111-1111-1111-1111-111111111111', Name: 'MJ: Graphs' },
                { ID: '22222222-2222-2222-2222-222222222222', Name: 'MJ: Artifacts' },
            ],
        });

        const cleanups: SecurityCleanupFn[] = [];
        await CreateRestrictedRoleAndUser(ctx, cleanups, {
            Tag: 'batch_mssql_test',
            ReadEntities: ['MJ: Graphs', 'MJ: Artifacts'],
        });

        expect(entityOps.filter((op) => op.entityName === 'MJ: Entity Permissions')).toHaveLength(0);
        const inserts = executedSql.filter((s) => s.startsWith('INSERT INTO [__mj].[EntityPermission]'));
        expect(inserts).toHaveLength(1);
        expect(inserts[0]).toContain("0, 1, 0, 0, NULL, NULL, NULL, NULL, 'Allow'");

        for (let i = cleanups.length - 1; i >= 0; i--) {
            await cleanups[i]();
        }

        const deletes = executedSql.filter((s) => s.startsWith('DELETE FROM [__mj].[EntityPermission] WHERE [ID] IN ('));
        expect(deletes).toHaveLength(1);
    });

    it('keeps the ORM EntityPermission path for FLS-enabled or RLS-filtered entities while batching plain entities', async () => {
        const { ctx, executedSql, entityOps } = makeFakeContext({
            platformKey: 'postgresql',
            entities: [
                { ID: '11111111-1111-1111-1111-111111111111', Name: 'MJ: Graphs', EnableFieldLevelSecurity: false },
                { ID: '22222222-2222-2222-2222-222222222222', Name: 'MJ: Employees', EnableFieldLevelSecurity: true },
                { ID: '33333333-3333-3333-3333-333333333333', Name: 'MJ: Artifacts', EnableFieldLevelSecurity: false },
            ],
        });

        const cleanups: SecurityCleanupFn[] = [];
        await CreateRestrictedRoleAndUser(ctx, cleanups, {
            Tag: 'mixed_path_test',
            ReadEntities: ['MJ: Graphs', 'MJ: Employees', 'MJ: Artifacts'],
            RlsFiltersByEntity: { 'MJ: Artifacts': '1 = 1' },
        });

        const ormPermSaves = entityOps.filter((op) => op.entityName === 'MJ: Entity Permissions' && op.op === 'save');
        expect(ormPermSaves).toHaveLength(2);
        expect(ormPermSaves.map((op) => op.fields.EntityID).sort()).toEqual([
            '22222222-2222-2222-2222-222222222222',
            '33333333-3333-3333-3333-333333333333',
        ]);

        const inserts = executedSql.filter((s) => s.startsWith('INSERT INTO "__mj"."EntityPermission"'));
        expect(inserts).toHaveLength(1);
        expect(inserts[0]).toContain('11111111-1111-1111-1111-111111111111');
        expect(inserts[0]).not.toContain('22222222-2222-2222-2222-222222222222');
        expect(inserts[0]).not.toContain('33333333-3333-3333-3333-333333333333');

        for (let i = cleanups.length - 1; i >= 0; i--) {
            await cleanups[i]();
        }

        const ormPermDeletes = entityOps.filter((op) => op.entityName === 'MJ: Entity Permissions' && op.op === 'delete');
        expect(ormPermDeletes).toHaveLength(2);
    });

    it('batches RLS-filtered and writable grants when UseOrmForRlsFiltered is false', async () => {
        const { ctx, executedSql, entityOps } = makeFakeContext({
            platformKey: 'postgresql',
            entities: [
                { ID: '11111111-1111-1111-1111-111111111111', Name: 'MJ: Graphs' },
                { ID: '22222222-2222-2222-2222-222222222222', Name: 'MJ: Graph Concepts' },
            ],
        });

        const cleanups: SecurityCleanupFn[] = [];
        await GrantTemporaryEntityPermissions(
            ctx,
            cleanups,
            'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
            [
                {
                    EntityName: 'MJ: Graphs',
                    CanRead: true,
                    ReadRLSFilterID: 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB',
                },
                {
                    EntityName: 'MJ: Graph Concepts',
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: true,
                    ReadRLSFilterID: 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC',
                    UpdateRLSFilterID: 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC',
                    DeleteRLSFilterID: 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC',
                },
            ],
            { RoleName: 'IT_w3a3', UseOrmForRlsFiltered: false },
        );

        expect(entityOps.filter((op) => op.entityName === 'MJ: Entity Permissions')).toHaveLength(0);
        const inserts = executedSql.filter((s) => s.startsWith('INSERT INTO "__mj"."EntityPermission"'));
        expect(inserts).toHaveLength(1);
        expect(inserts[0]).toContain("FALSE, TRUE, FALSE, FALSE, 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB', NULL, NULL, NULL, 'Allow'");
        expect(inserts[0]).toContain(
            "TRUE, TRUE, TRUE, TRUE, 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC', NULL, 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC', 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC', 'Allow'",
        );

        for (let i = cleanups.length - 1; i >= 0; i--) {
            await cleanups[i]();
        }
        expect(executedSql.filter((s) => s.startsWith('DELETE FROM "__mj"."EntityPermission" WHERE "ID" IN ('))).toHaveLength(1);
    });
});
