/**
 * `AuthorizeRenderedSQL` — the check ad-hoc SQL and test SQL (`TestQuerySQL`) pass before they run:
 * the render pipeline, then the full-statement screen. Valid read-only SQL the strict parser once
 * refused must pass it, every branch of a set operation must still be screened, and writes in any
 * form must still be refused.
 */
import 'reflect-metadata';

import { describe, it, expect, vi } from 'vitest';
import type { DatabaseProviderBase, EntityInfo, UserInfo } from '@memberjunction/core';

// See AdhocQueryResolver.dialect.test.ts: esbuild cannot emit the decorator metadata the real
// RunQueryResultType needs, and the resolver only uses it as a return-type marker.
vi.mock('../resolvers/QueryResolver.js', () => ({
    RunQueryResultType: class RunQueryResultType {},
}));
vi.mock('../config.js', () => ({ configInfo: { databaseSettings: { requestTimeout: 120_000 } } }));

import { AdhocQueryResolver } from '../resolvers/AdhocQueryResolver.js';

/** An entity whose read is granted and unscoped unless `rowFilter` is set. */
function entity(name: string, schema: string, baseView: string, rowFilter = ''): EntityInfo {
    return {
        Name: name,
        SchemaName: schema,
        BaseView: baseView,
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => rowFilter,
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
}

const PROVIDER = {
    PlatformKey: 'sqlserver',
    Entities: [
        entity('Members', 'AssociationDemo', 'vwMembers'),
        entity('Chapters', 'AssociationDemo', 'vwChapters'),
        entity('Chapter Memberships', 'AssociationDemo', 'vwChapterMemberships'),
        entity('Orders', 'AssociationDemo', 'vwOrders', "(OwnerID = 'u1')"),
    ],
} as unknown as DatabaseProviderBase;
const USER = { ID: 'u1', Name: 'Tester' } as unknown as UserInfo;

const authorize = (sql: string): string | null => new AdhocQueryResolver().AuthorizeRenderedSQL(sql, PROVIDER, USER);
const PG_PROVIDER = { ...PROVIDER, PlatformKey: 'postgresql' } as unknown as DatabaseProviderBase;
const authorizePG = (sql: string): string | null => new AdhocQueryResolver().AuthorizeRenderedSQL(sql, PG_PROVIDER, USER);

describe('AdhocQueryResolver.AuthorizeRenderedSQL — valid read-only syntax', () => {
    it.each([
        ['UNION ALL', 'SELECT m.ID FROM AssociationDemo.vwMembers m UNION ALL SELECT cm.MemberID FROM AssociationDemo.vwChapterMemberships cm'],
        ['INTERSECT', 'SELECT m.ID FROM AssociationDemo.vwMembers m INTERSECT SELECT cm.MemberID FROM AssociationDemo.vwChapterMemberships cm'],
        ['EXCEPT', 'SELECT m.ID FROM AssociationDemo.vwMembers m EXCEPT SELECT cm.MemberID FROM AssociationDemo.vwChapterMemberships cm'],
        [
            'SELECT DISTINCT branches with NOT EXISTS',
            `SELECT DISTINCT cm.MemberID, c.Name FROM AssociationDemo.vwChapterMemberships cm JOIN AssociationDemo.vwChapters c ON c.ID = cm.ChapterID
             UNION ALL
             SELECT DISTINCT m.ID, 'None' FROM AssociationDemo.vwMembers m
             WHERE NOT EXISTS (SELECT 1 FROM AssociationDemo.vwChapterMemberships cm WHERE cm.MemberID = m.ID)`,
        ],
        [
            'a CTE using STRING_AGG … WITHIN GROUP',
            `WITH MemberChapters AS (
                 SELECT cm.MemberID, STRING_AGG(c.Name, ', ') WITHIN GROUP (ORDER BY c.Name) AS ChapterNames
                 FROM AssociationDemo.vwChapterMemberships cm JOIN AssociationDemo.vwChapters c ON c.ID = cm.ChapterID
                 GROUP BY cm.MemberID)
             SELECT * FROM MemberChapters`,
        ],
        [
            'GROUPING SETS with subtotals and a grand total',
            `SELECT c.Name AS Chapter, cm.Status, COUNT(*) AS n
             FROM AssociationDemo.vwChapterMemberships cm JOIN AssociationDemo.vwChapters c ON c.ID = cm.ChapterID
             GROUP BY GROUPING SETS ((c.Name, cm.Status), (c.Name), ())`,
        ],
        [
            'GROUPING SETS in the outer query of a CTE',
            `WITH x AS (SELECT cm.ChapterID, cm.Status FROM AssociationDemo.vwChapterMemberships cm)
             SELECT ChapterID, Status, COUNT(*) AS n FROM x GROUP BY GROUPING SETS ((ChapterID, Status), (ChapterID), ())`,
        ],
    ])('authorizes %s', (_case, sql) => {
        expect(authorize(sql)).toBeNull();
    });

    it.each([
        ['a MATERIALIZED CTE', 'WITH x AS MATERIALIZED (SELECT "ID" FROM "AssociationDemo"."vwMembers") SELECT "ID" FROM x'],
        ['a NOT MATERIALIZED CTE', 'WITH x AS NOT MATERIALIZED (SELECT "ID" FROM "AssociationDemo"."vwMembers") SELECT "ID" FROM x'],
        ['FILTER … OVER', 'SELECT "ID", COUNT(*) FILTER (WHERE "ID" IS NOT NULL) OVER (PARTITION BY "ID") AS n FROM "AssociationDemo"."vwMembers"'],
        ['a CASE in PARTITION BY', 'SELECT "ID", ROW_NUMBER() OVER (PARTITION BY CASE WHEN "ID" IS NULL THEN 1 ELSE 0 END ORDER BY "ID") AS r FROM "AssociationDemo"."vwMembers"'],
        ['GROUPING SETS', 'SELECT "ID", COUNT(*) AS n FROM "AssociationDemo"."vwMembers" GROUP BY GROUPING SETS (("ID"), ())'],
    ])('authorizes %s on PostgreSQL', (_case, sql) => {
        expect(authorizePG(sql)).toBeNull();
    });
});

describe('AdhocQueryResolver.AuthorizeRenderedSQL — what stays refused', () => {
    it('screens every branch of a set operation', () => {
        expect(authorize('SELECT ID FROM AssociationDemo.vwMembers UNION SELECT name FROM sys.objects')).toMatch(/entity base view/);
        expect(authorize('SELECT ID FROM AssociationDemo.vwMembers EXCEPT SELECT ID FROM AssociationDemo.vwOrders')).toMatch(/row-level-security filtered/);
    });

    it('screens a subquery inside a grouping set', () => {
        expect(authorize('SELECT ID FROM AssociationDemo.vwMembers GROUP BY GROUPING SETS ((ID, (SELECT MAX(name) FROM sys.objects)), ())')).toMatch(/entity base view/);
        expect(authorize('SELECT ID FROM AssociationDemo.vwMembers GROUP BY GROUPING SETS ((ID, (SELECT MAX(ID) FROM AssociationDemo.vwOrders)), ())')).toMatch(/row-level-security filtered/);
    });

    it('screens a subquery inside a PostgreSQL FILTER clause and MATERIALIZED CTE', () => {
        expect(authorizePG('SELECT "ID", COUNT(*) FILTER (WHERE "ID" IN (SELECT "ID" FROM "AssociationDemo"."vwOrders")) OVER () AS n FROM "AssociationDemo"."vwMembers"')).toMatch(/row-level-security filtered/);
        expect(authorizePG('WITH x AS MATERIALIZED (SELECT "ID" FROM "AssociationDemo"."vwOrders") SELECT "ID" FROM x')).toMatch(/row-level-security filtered/);
    });

    it.each([
        ['SELECT … INTO in a later branch', 'SELECT ID FROM AssociationDemo.vwMembers UNION SELECT ID INTO #t FROM AssociationDemo.vwMembers'],
        ['a stacked write after a set operation', 'SELECT ID FROM AssociationDemo.vwMembers INTERSECT SELECT 1; DELETE FROM AssociationDemo.Member'],
    ])('refuses %s', (_case, sql) => {
        expect(authorize(sql)).not.toBeNull();
    });
});
