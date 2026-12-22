/**
 * Composed CTEs join the outer query's own WITH clause: one WITH, the dependencies first, and
 * `RECURSIVE` kept at the front on PostgreSQL when the outer query or a dependency needs it, and
 * each dependency CTE marked `NOT MATERIALIZED` on PostgreSQL.
 */
import { describe, it, expect } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { DatabasePlatform, QueryDependencySpec } from '@memberjunction/core';
import { QueryCompositionEngine } from '../queryCompositionEngine';
import { LexSQL, SignificantTokens, SplitLeadingCTEs } from '@memberjunction/sql-parser';
import { GetDialect } from '@memberjunction/sql-dialect';

const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Test', Email: 'test@example.com', Type: 'User', IsActive: true, UserRoles: [] });
const topN: QueryDependencySpec = { Name: 'TopN', CategoryPath: '/Lib/', SQL: 'SELECT a FROM t ORDER BY a DESC LIMIT 20' };
const deps: QueryDependencySpec[] = [
    { Name: 'Dep', CategoryPath: '/Lib/', SQL: 'SELECT a FROM t' },
    { Name: 'RecDep', CategoryPath: '/Lib/', SQL: 'WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 3) SELECT n FROM r' },
    { Name: 'Shadow', CategoryPath: '/Lib/', SQL: 'WITH ActiveMembers AS (SELECT a FROM t WHERE a > 0) SELECT a FROM ActiveMembers' },
    topN,
    { Name: 'TopNOwnCTE', CategoryPath: '/Lib/', SQL: 'WITH Best AS (SELECT a FROM t ORDER BY a DESC LIMIT 5) SELECT a FROM Best' },
    { Name: 'TopNDerived', CategoryPath: '/Lib/', SQL: 'SELECT d.a FROM (SELECT a FROM t ORDER BY a DESC FETCH FIRST 5 ROWS ONLY) d' },
    { Name: 'TopNWrapper', CategoryPath: '/Lib/', SQL: 'SELECT w.a FROM {{query:"Lib/TopN"}} w WHERE w.a > 0', Dependencies: [topN] },
    { Name: 'LimitInComment', CategoryPath: '/Lib/', SQL: '-- not a LIMIT 5\nSELECT a FROM t WHERE note = \'LIMIT 5\'' },
    { Name: 'TopSQLServer', CategoryPath: '/Lib/', SQL: 'SELECT TOP 20 a FROM t ORDER BY a DESC' }
];
const engine = new QueryCompositionEngine();
const resolve = (sql: string, platform: DatabasePlatform): string => engine.ResolveComposition(sql, platform, user, {}, deps).ResolvedSQL;

/** Number of top-level WITH keywords: a valid statement has at most one. */
function topLevelWiths(sql: string, platform: DatabasePlatform): number {
    return SignificantTokens(LexSQL(sql, GetDialect(platform))).filter(t => t.Depth === 0 && t.Text.toUpperCase() === 'WITH').length;
}

describe('R9 — composition into an outer query that has its own WITH clause', () => {
    for (const platform of ['sqlserver', 'postgresql'] as const) {
        it(`an outer query that starts with a comment, then WITH, gets one WITH clause (${platform})`, () => {
            const out = resolve('-- header\nWITH x AS (SELECT a FROM {{query:"Lib/Dep"}}) SELECT a FROM x', platform);
            expect(topLevelWiths(out, platform)).toBe(1);
            const split = SplitLeadingCTEs(out, GetDialect(platform))!;
            expect(split.Definitions).toHaveLength(2);
            expect(split.Definitions[1].Name).toBe('x');
            expect(split.Main).toBe('SELECT a FROM x');
        });
    }

    it('an outer WITH RECURSIVE keeps RECURSIVE at the front on PostgreSQL', () => {
        const out = resolve('WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 3) SELECT r.n FROM r JOIN {{query:"Lib/Dep"}} d ON d.a = r.n', 'postgresql');
        expect(out).toMatch(/^WITH RECURSIVE /);
        expect(out).not.toMatch(/,\s*RECURSIVE/i);
        expect(topLevelWiths(out, 'postgresql')).toBe(1);
    });

    it('a recursive dependency keeps its RECURSIVE on PostgreSQL', () => {
        const out = resolve('SELECT d.n FROM {{query:"Lib/RecDep"}} d', 'postgresql');
        expect(out).toMatch(/^WITH RECURSIVE r AS \(/);
        expect(topLevelWiths(out, 'postgresql')).toBe(1);
    });
});

describe('a dependency CTE named like one of the outer query\'s CTEs', () => {
    const outerSQL = 'WITH activemembers AS (SELECT a FROM t2) SELECT x.a FROM activemembers x JOIN {{query:"Lib/Shadow"}} d ON d.a = x.a';

    for (const platform of ['sqlserver', 'postgresql'] as const) {
        it(`is renamed inside the dependency, and the outer CTE keeps its name (${platform})`, () => {
            const out = resolve(outerSQL, platform);
            const split = SplitLeadingCTEs(out, GetDialect(platform))!;
            const names = split.Definitions.map(d => d.Name.toLowerCase());
            expect(new Set(names).size).toBe(names.length);

            const outerCTE = split.Definitions[split.Definitions.length - 1];
            expect(outerCTE.Text).toBe('activemembers AS (SELECT a FROM t2)');
            expect(split.Main).toMatch(/FROM activemembers x JOIN /);

            const innerCTE = split.Definitions[0];
            expect(innerCTE.Name.toLowerCase()).not.toBe('activemembers');
            expect(innerCTE.Body).toContain('WHERE a > 0');
            expect(split.Definitions[1].Body).toContain(`FROM ${innerCTE.Name}`);
        });
    }
});

describe('a composed dependency\'s CTE on PostgreSQL is NOT MATERIALIZED', () => {
    it('marks the dependency CTE, and keeps the dependency\'s own CTEs and the outer query\'s CTEs as written', () => {
        const out = resolve('WITH activemembers AS (SELECT a FROM t2) SELECT x.a FROM activemembers x JOIN {{query:"Lib/Shadow"}} d ON d.a = x.a', 'postgresql');
        const split = SplitLeadingCTEs(out, GetDialect('postgresql'))!;
        expect(split.Definitions).toHaveLength(3);
        expect(split.Definitions[0].Text).toMatch(/^\S+ AS \(SELECT a FROM t WHERE a > 0\)$/);
        expect(split.Definitions[1].Text).toMatch(/^"__cte_Shadow_\w+" AS NOT MATERIALIZED \(\n/);
        expect(split.Definitions[2].Text).toBe('activemembers AS (SELECT a FROM t2)');
    });

    it('marks the one CTE that two references with the same arguments share', () => {
        const out = resolve('SELECT x.a FROM {{query:"Lib/Dep"}} x WHERE EXISTS (SELECT 1 FROM {{query:"Lib/Dep"}} y WHERE y.a = x.a)', 'postgresql');
        expect(out.match(/"__cte_Dep_\w+" AS /g)).toHaveLength(1);
        expect(out).toMatch(/^WITH "__cte_Dep_\w+" AS NOT MATERIALIZED \(\nSELECT a FROM t\n\)\n/);
    });

    it('marks a recursive dependency\'s CTE and leaves its recursive CTE as written', () => {
        const out = resolve('SELECT d.n FROM {{query:"Lib/RecDep"}} d', 'postgresql');
        expect(out).toMatch(/^WITH RECURSIVE r AS \(SELECT 1 AS n UNION ALL SELECT n \+ 1 FROM r WHERE n < 3\),\n"__cte_RecDep_\w+" AS NOT MATERIALIZED \(\nSELECT n FROM r\n\)\n/);
    });

    it('leaves SQL Server output unmarked', () => {
        const out = resolve('SELECT x.a FROM {{query:"Lib/Dep"}} x WHERE EXISTS (SELECT 1 FROM {{query:"Lib/Dep"}} y WHERE y.a = x.a)', 'sqlserver');
        expect(out).toMatch(/^WITH \[__cte_Dep_\w+\] AS \(\nSELECT a FROM t\n\)\nSELECT x\.a FROM \[__cte_Dep_\w+\] x WHERE EXISTS/);
        expect(out).not.toMatch(/MATERIALIZED/i);
    });
});

/** The definition text of the CTE composed for `dependencyName`. */
function instanceText(sql: string, platform: DatabasePlatform, dependencyName: string): string {
    const definitions = SplitLeadingCTEs(sql, GetDialect(platform))!.Definitions;
    const found = definitions.find(d => d.Name.replace(/^["[]|["\]]$/g, '').startsWith(`__cte_${dependencyName}_`));
    if (!found) throw new Error(`No CTE composed for ${dependencyName} in:\n${sql}`);
    return found.Text;
}

describe('a composed dependency that caps its rows and is read more than once is MATERIALIZED on PostgreSQL', () => {
    const opener = (sql: string, name: string): string => instanceText(sql, 'postgresql', name).split('(')[0].trim();
    const readTwice = (name: string): string => `SELECT x.a FROM {{query:"Lib/${name}"}} x WHERE x.a IN (SELECT y.a FROM {{query:"Lib/${name}"}} y)`;

    it('marks a dependency with a top-level LIMIT, so two references see the same tied rows', () => {
        const out = resolve(readTwice('TopN'), 'postgresql');
        expect(opener(out, 'TopN')).toMatch(/^"__cte_TopN_\w+" AS MATERIALIZED$/);
    });

    it('marks a dependency whose own CTE caps rows, and leaves that CTE as written', () => {
        const out = resolve(readTwice('TopNOwnCTE'), 'postgresql');
        expect(opener(out, 'TopNOwnCTE')).toMatch(/ AS MATERIALIZED$/);
        expect(SplitLeadingCTEs(out, GetDialect('postgresql'))!.Definitions[0].Text).toBe('Best AS (SELECT a FROM t ORDER BY a DESC LIMIT 5)');
    });

    it('marks a dependency that caps rows in a derived table', () => {
        const out = resolve(readTwice('TopNDerived'), 'postgresql');
        expect(opener(out, 'TopNDerived')).toMatch(/ AS MATERIALIZED$/);
    });

    it('leaves a capped dependency read once inline, so the outer filters still reach its tables', () => {
        const out = resolve('SELECT x.a FROM {{query:"Lib/TopN"}} x WHERE x.a = 7', 'postgresql');
        expect(opener(out, 'TopN')).toMatch(/ AS NOT MATERIALIZED$/);
    });

    it('marks a capped dependency read once through a wrapper that is read twice, not the wrapper, and marks every instance on its own', () => {
        const out = resolve(`${readTwice('TopNWrapper')} AND EXISTS (SELECT 1 FROM {{query:"Lib/Dep"}} d WHERE d.a = x.a)`, 'postgresql');
        expect(opener(out, 'TopN')).toMatch(/ AS MATERIALIZED$/);
        expect(opener(out, 'TopNWrapper')).toMatch(/ AS NOT MATERIALIZED$/);
        expect(opener(out, 'Dep')).toMatch(/ AS NOT MATERIALIZED$/);
    });

    it('leaves a capped dependency inline when the wrapper that reads it is read once', () => {
        const out = resolve('SELECT w.a FROM {{query:"Lib/TopNWrapper"}} w', 'postgresql');
        expect(opener(out, 'TopN')).toMatch(/ AS NOT MATERIALIZED$/);
        expect(opener(out, 'TopNWrapper')).toMatch(/ AS NOT MATERIALIZED$/);
    });

    it('marks a capped dependency read once in a recursive statement, where a recursive term reads it on every step', () => {
        const out = resolve('WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT r.n + 1 FROM r JOIN {{query:"Lib/TopN"}} x ON x.a = r.n WHERE r.n < 3) SELECT n FROM r', 'postgresql');
        expect(opener(out, 'TopN')).toMatch(/ AS MATERIALIZED$/);
    });

    it('ignores LIMIT in a comment or a string literal', () => {
        const out = resolve(readTwice('LimitInComment'), 'postgresql');
        expect(opener(out, 'LimitInComment')).toMatch(/ AS NOT MATERIALIZED$/);
    });

    it('leaves a SQL Server TOP dependency unmarked', () => {
        const out = resolve(readTwice('TopSQLServer'), 'sqlserver');
        expect(out).toMatch(/^WITH \[__cte_TopSQLServer_\w+\] AS \(\nSELECT TOP 20 a FROM t ORDER BY a DESC\n\)\n/);
    });
});
