import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import { NamedQueryParameter, TypedQueryParameter } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

/**
 * PostgreSQL dialect of the batched IS-A child discovery statement
 * (`BuildChildDiscoveryBatchSQL`): double-quoted identifiers, `CAST(... AS TEXT)`, single-quoted
 * literals with doubled quotes, one SELECT per keyed child joined by UNION ALL.
 */

interface ProviderTestSurface {
    BuildChildDiscoveryBatchSQL(childEntities: EntityInfo[], recordPKValues: string[]): string;
    BuildChildDiscoveryParameterizedSQL(childEntities: EntityInfo[], recordPKValue: string): { sql: string; parameters?: unknown[] };
    FindISAChildEntities(entityInfo: EntityInfo, recordPKValue: string, contextUser?: UserInfo): Promise<{ ChildEntityName: string }[]>;
    ExecuteSQL(query: string, parameters?: unknown, options?: unknown, contextUser?: UserInfo): Promise<unknown>;
}

function child(name: string, baseView: string, pk: string | null, schema = '__mj'): EntityInfo {
    const pks = pk ? [{ Name: pk }] : [];
    return { Name: name, SchemaName: schema, BaseView: baseView, PrimaryKeys: pks, FirstPrimaryKey: pks[0] } as unknown as EntityInfo;
}

describe('PostgreSQLDataProvider.BuildChildDiscoveryBatchSQL', () => {
    const provider = new PostgreSQLDataProvider() as unknown as ProviderTestSurface;

    it('emits one SELECT per child joined by UNION ALL with pg quoting, a TEXT cast and a 1-based priority', () => {
        const sql = provider.BuildChildDiscoveryBatchSQL(
            [child('Meetings', 'vwMeetings', 'ID'), child('Publications', 'vwPublications', 'ID', 'sales')],
            ['a1', 'b2']
        );
        const parts = sql.split(' UNION ALL ');
        expect(parts).toHaveLength(2);
        expect(parts[0]).toBe(
            `SELECT 'Meetings' AS "EntityName", CAST("ID" AS TEXT) AS "RecordPK", 1 AS "Priority" FROM "__mj"."vwMeetings" WHERE "ID" IN ('a1', 'b2')`
        );
        expect(parts[1]).toContain('2 AS "Priority"');
        expect(parts[1]).toContain('FROM "sales"."vwPublications"');
    });

    it('escapes quotes in keys and names, skips children without a primary key, and returns empty for no keys', () => {
        const sql = provider.BuildChildDiscoveryBatchSQL(
            [child("O'Brien Types", 'vwOBrien', 'ID'), child('NoKey', 'vwNoKey', null)],
            ["x'y"]
        );
        expect(sql).not.toContain('UNION ALL');
        expect(sql).toContain(`'O''Brien Types' AS "EntityName"`);
        expect(sql).toContain(`IN ('x''y')`);
        expect(sql).not.toContain('vwNoKey');
        expect(provider.BuildChildDiscoveryBatchSQL([child('Meetings', 'vwMeetings', 'ID')], [])).toBe('');
    });
});

describe('PostgreSQLDataProvider single-record BuildChildDiscoveryParameterizedSQL', () => {
    it('binds one shared $1::UUID parameter across UNION ALL branches when PK metadata includes Type', async () => {
        const provider = new PostgreSQLDataProvider() as unknown as ProviderTestSurface;
        const executeSpy = vi.fn(async () => [{ EntityName: 'Meetings' }, { EntityName: 'Publications' }]);
        provider.ExecuteSQL = executeSpy as unknown as ProviderTestSurface['ExecuteSQL'];

        const uuid = '11111111-2222-4333-8444-555555555555';
        const typedChild = (name: string, baseView: string) => ({
            Name: name,
            SchemaName: '__mj',
            BaseView: baseView,
            PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', Length: 16, MaxLength: 16, Precision: 0, Scale: 0, NeedsQuotes: true }],
            FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier', Length: 16, MaxLength: 16, Precision: 0, Scale: 0, NeedsQuotes: true },
        }) as unknown as EntityInfo;
        const parentInfo = {
            Name: 'Products',
            ChildEntities: [typedChild('Meetings', 'vwMeetings'), typedChild('Publications', 'vwPublications')],
        } as unknown as EntityInfo;

        const found = await provider.FindISAChildEntities(parentInfo, uuid);
        expect(found).toEqual([{ ChildEntityName: 'Meetings' }, { ChildEntityName: 'Publications' }]);
        expect(executeSpy).toHaveBeenCalledTimes(1);
        const [sql, params] = executeSpy.mock.calls[0] as [string, unknown[]];
        expect(sql).toBe(
            `SELECT 'Meetings' AS "EntityName" FROM "__mj"."vwMeetings" WHERE "ID" = $1::UUID UNION ALL SELECT 'Publications' AS "EntityName" FROM "__mj"."vwPublications" WHERE "ID" = $1::UUID`
        );
        expect(params).toHaveLength(1);
        expect(params[0]).toBeInstanceOf(TypedQueryParameter);
        expect((params[0] as TypedQueryParameter).Value).toBe(uuid);
    });

    it('falls back to NamedQueryParameter when PK Type is absent', () => {
        const provider = new PostgreSQLDataProvider() as unknown as ProviderTestSurface;
        const built = provider.BuildChildDiscoveryParameterizedSQL([child('Meetings', 'vwMeetings', 'ID')], 'abc');
        expect(built.sql).toBe(`SELECT 'Meetings' AS "EntityName" FROM "__mj"."vwMeetings" WHERE "ID" = $1`);
        expect(built.parameters).toHaveLength(1);
        expect(built.parameters![0]).toBeInstanceOf(NamedQueryParameter);
        expect((built.parameters![0] as NamedQueryParameter).Value).toBe('abc');
    });
});
