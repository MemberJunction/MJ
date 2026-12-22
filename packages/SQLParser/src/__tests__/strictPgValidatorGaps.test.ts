import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { RewriteGrammarGaps } from '../strict/grammarGapRewrites.js';
import { StrictFragmentValidator } from '../strict/strictFragmentValidator.js';
import type { StrictRelation } from '../strict/strictTypes.js';

const pg = new PostgreSQLDialect();
const ss = new SQLServerDialect();

const describeRelation = (r: StrictRelation): string =>
    `${r.SchemaName}|${r.TableName}|${r.FunctionName}|${r.IsCTEReference ? 'cte' : 'table'}`;

describe('StrictFragmentValidator — Issue #7602 PostgreSQL gaps', () => {
    describe('Gap 1: "dual"-prefixed CTE and table identifiers', () => {
        it('accepts a CTE named DualSummary and marks its reference as a CTE', () => {
            const sql = 'WITH DualSummary AS (SELECT COUNT(*) AS n FROM s.v t) SELECT d.n FROM DualSummary d';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Refusal).toBeNull();
            expect(result.ParsedSQL).toBe(sql);
            expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|v||table',
                '|dualsummary||cte',
            ]);
        });

        it('accepts unqualified dual_rates in FROM, JOIN, comma FROM, and parenthesized FROM', () => {
            for (const sql of [
                'SELECT d.n FROM dual_rates d',
                'SELECT a.id FROM s.a a JOIN dual_rates d ON d.a_id = a.id',
                'SELECT a.id FROM s.a a, dual_rates d',
                'SELECT a.id FROM (dual_rates d JOIN s.a a ON d.a_id = a.id)',
            ]) {
                const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
                expect(result.IsValid, sql).toBe(true);
                expect(result.Reads?.Relations.some(r => r.TableName === 'dual_rates' && !r.IsCTEReference), sql).toBe(true);
            }
        });

        it('accepts a dual-prefixed schema name and bare dual with an alias', () => {
            const schemaRes = StrictFragmentValidator.ValidateReadOnlyStatement('SELECT v.id FROM dual_schema.v v', pg, { CollectReads: true });
            expect(schemaRes.IsValid).toBe(true);
            expect(schemaRes.Reads?.Relations.map(describeRelation)).toEqual(['dual_schema|v||table']);

            const aliasRes = StrictFragmentValidator.ValidateReadOnlyStatement('SELECT d.id FROM dual d', pg, { CollectReads: true });
            expect(aliasRes.IsValid).toBe(true);
            expect(aliasRes.Reads?.Relations.map(describeRelation)).toEqual(['|dual||table']);
        });

        it('preserves PostgreSQL case-sensitivity when CTE is quoted mixed-case and ref is unquoted', () => {
            const sql = 'WITH "DualSummary" AS (SELECT COUNT(*) AS n FROM s.v t) SELECT d.n FROM DualSummary d';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Reads?.Relations.find(r => !r.SchemaName)?.IsCTEReference).toBe(false);
        });

        it('leaves CAST types, strings, comments, and SQL Server dual names alone', () => {
            expect(RewriteGrammarGaps('SELECT CAST(x AS dual_type), \'FROM dual_str\' FROM s.v -- FROM dual_cmt', pg))
                .toBe('SELECT CAST(x AS dual_type), \'FROM dual_str\' FROM s.v -- FROM dual_cmt');
            const sql = 'WITH DualSummary AS (SELECT COUNT(*) AS n FROM dbo.v t) SELECT d.n FROM DualSummary d';
            expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
        });
    });

    describe('Gap 2: SUBSTRING(x FROM ...) and SUBSTRING(x FROM a FOR b)', () => {
        it('accepts SUBSTRING(x FROM pattern) and SUBSTRING(x FROM a FOR b)', () => {
            for (const sql of [
                "SELECT SUBSTRING(t.code FROM '[0-9]+') AS n FROM s.v t",
                'SELECT SUBSTRING(t.code FROM 1 FOR 3) AS n FROM s.v t',
                'SELECT SUBSTRING(t.code FROM 2) AS n FROM s.v t',
                'SELECT SUBSTRING(t.code FOR 3) AS n FROM s.v t',
                "SELECT SUBSTRING(t.code FROM'[0-9]+') AS n FROM s.v t",
                'SELECT SUBSTRING(t.code, 1, 3) AS n FROM s.v t',
            ]) {
                const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
                expect(result.IsValid, sql).toBe(true);
                expect(result.Reads?.Relations.map(describeRelation), sql).toEqual(['s|v||table']);
            }
        });

        it('preserves subqueries inside SUBSTRING arguments and leaves inner EXTRACT FROM untouched', () => {
            const sql = 'SELECT SUBSTRING((SELECT x FROM s.u) FROM (SELECT y FROM s.w) FOR (SELECT z FROM s.z)) AS n FROM s.v t';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Reads?.SelectCount).toBe(4);
            expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|u||table',
                's|v||table',
                's|w||table',
                's|z||table',
            ]);

            expect(RewriteGrammarGaps('SELECT SUBSTRING(EXTRACT(DAY FROM d) FROM 1 FOR 2) FROM s.v', pg))
                .toBe('SELECT SUBSTRING(EXTRACT(DAY FROM d)  ,  1  ,  2) FROM s.v');
        });

        it('leaves SUBSTRING unchanged when SELECT sits directly at argument depth', () => {
            const sql = 'SELECT SUBSTRING(SELECT a FROM s.v) FROM s.v';
            expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
        });
    });

    describe('Gap 3: unparenthesized nested JOIN ... JOIN ... ON ... ON', () => {
        it('accepts unparenthesized nested JOIN ... ON ... ON and collects all three relations', () => {
            const sql = 'SELECT a.id FROM s.a a LEFT JOIN s.b b JOIN s.c c ON c.id = b.c_id ON b.a_id = a.id';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table',
                's|b||table',
                's|c||table',
            ]);
        });

        it('collects relations inside already-parenthesized joins as well', () => {
            const sql = 'SELECT a.id FROM s.a a LEFT JOIN (s.b b JOIN s.c c ON c.id = b.c_id) ON b.a_id = a.id';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table',
                's|b||table',
                's|c||table',
            ]);
        });

        it('handles 3-deep nested joins, chained inner joins, trailing joins, and USING', () => {
            const deepSql = 'SELECT a.id FROM s.a a LEFT JOIN s.b b LEFT JOIN s.c c JOIN s.d d ON d.id = c.d_id ON c.b_id = b.id ON b.a_id = a.id';
            const deep = StrictFragmentValidator.ValidateReadOnlyStatement(deepSql, pg, { CollectReads: true });
            expect(deep.IsValid).toBe(true);
            expect(deep.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table', 's|b||table', 's|c||table', 's|d||table',
            ]);

            const chainedSql = 'SELECT a.id FROM s.a a LEFT JOIN s.b b JOIN s.c c ON c.id = b.c_id JOIN s.d d ON d.id = b.d_id ON b.a_id = a.id';
            const chained = StrictFragmentValidator.ValidateReadOnlyStatement(chainedSql, pg, { CollectReads: true });
            expect(chained.IsValid).toBe(true);
            expect(chained.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table', 's|b||table', 's|c||table', 's|d||table',
            ]);

            const trailingSql = 'SELECT a.id FROM s.a a LEFT JOIN s.b b JOIN s.c c ON c.id = b.c_id ON b.a_id = a.id JOIN s.d d ON d.id = a.d_id';
            const trailing = StrictFragmentValidator.ValidateReadOnlyStatement(trailingSql, pg, { CollectReads: true });
            expect(trailing.IsValid).toBe(true);
            expect(trailing.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table', 's|b||table', 's|c||table', 's|d||table',
            ]);

            const usingSql = 'SELECT a.id FROM s.a a LEFT JOIN s.b b JOIN s.c c USING (c_id) ON b.a_id = a.id';
            const using = StrictFragmentValidator.ValidateReadOnlyStatement(usingSql, pg, { CollectReads: true });
            expect(using.IsValid).toBe(true);
            expect(using.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table', 's|b||table', 's|c||table',
            ]);
        });

        it('keeps CTE recognition inside a nested join', () => {
            const sql = 'WITH MyCte AS (SELECT k FROM s.v) SELECT a.id FROM s.a a LEFT JOIN MyCte b JOIN s.c c ON c.id = b.k ON b.k = a.id';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|a||table', 's|c||table', 's|v||table', '|MyCte||cte',
            ]);
        });

        it('leaves an unclosed paren on rewrite when outer ON is missing (direct parse still accepts via node-sql-parser)', () => {
            const sql = 'SELECT a.id FROM s.a a LEFT JOIN s.b b JOIN s.c c ON c.id = b.c_id';
            const rewritten = RewriteGrammarGaps(sql, pg);
            const opens = (rewritten.match(/\(/g) ?? []).length;
            const closes = (rewritten.match(/\)/g) ?? []).length;
            expect(opens).toBeGreaterThan(closes);

            // RewriteGrammarGaps only runs when the direct parse fails; node-sql-parser accepts
            // this malformed outer join directly, so ValidateReadOnlyStatement currently returns valid.
            const direct = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(direct.IsValid).toBe(true);
            // When the rewritten SQL itself is handed to the validator, the unclosed paren is refused.
            const rewrittenResult = StrictFragmentValidator.ValidateReadOnlyStatement(rewritten, pg, { CollectReads: true });
            expect(rewrittenResult.IsValid).toBe(false);
            expect(rewrittenResult.Refusal).toBe('Unparseable');
        });
    });

    describe('Gap 4: quoted column alias equal to a CTE name', () => {
        it('does not let a quoted column alias shadow a CTE reference in FROM', () => {
            const sql = 'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT COUNT(*) AS "A" FROM A) SELECT * FROM B';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual([
                's|v||table',
                '|A||cte',
                '|B||cte',
            ]);
        });

        it('handles mixed-case CTE names alongside matching quoted aliases and dot-qualified mentions', () => {
            for (const sql of [
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT COUNT(*) AS A FROM A) SELECT * FROM B',
                'WITH MyCte AS (SELECT t.k FROM s.v t), B AS (SELECT COUNT(*) AS "MyCte" FROM MyCte) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s."A" t), B AS (SELECT t.k FROM A) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t."A" FROM A t) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t.k FROM A AS "A") SELECT * FROM B',
            ]) {
                const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
                expect(result.IsValid, sql).toBe(true);
                const cteRead = result.Reads?.Relations.find(r => !r.SchemaName && r.TableName.toLowerCase() !== 'b');
                expect(cteRead?.IsCTEReference, sql).toBe(true);
            }
        });

        it('fails closed on non-AS, non-qualified mixed-spelling mentions', () => {
            for (const sql of [
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t.k FROM s.v "A", A) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT EXTRACT(DAY FROM "A") FROM A) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t.k FROM A WHERE "A" = t.k) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t.k FROM A ORDER BY "A") SELECT * FROM B',
            ]) {
                const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
                expect(result.IsValid, sql).toBe(true);
                expect(result.Reads?.Relations.filter(r => r.TableName === 'A').every(r => !r.IsCTEReference), sql).toBe(true);
            }
        });

        it('fails closed on qualify, u.values, u.set, and t.distinct FROM forms in comma and JOIN positions (F-1)', () => {
            for (const sql of [
                // qualify (identifier that looks like a clause ender)
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT qualify.k FROM A, s.u qualify, "A" y) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT qualify.k FROM A JOIN s.u qualify ON qualify.k = A.k JOIN "A" y ON y.k = A.k) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM (A x JOIN s.u u ON u.k = x.qualify), "A" y) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM A x JOIN s.u u ON u.k = x.qualify JOIN "A" y ON y.k = x.k) SELECT * FROM B',
                // u.values (dot-qualified column matching VALUES) and bare values alias
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM A x, s.u values, "A" y) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM (A x JOIN s.u u ON u.values = x.k), "A" y) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM A x JOIN s.u u ON u.values = x.k JOIN "A" y ON y.k = x.k) SELECT * FROM B',
                // u.set (dot-qualified column matching SET)
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM (A x JOIN s.u u ON u.set = x.k), "A" y) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT x.k FROM A x JOIN s.u u ON u.set = x.k JOIN "A" y ON y.k = x.k) SELECT * FROM B',
                // t.distinct FROM (dot-qualified column named distinct immediately before FROM)
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t.distinct FROM A, "A" y) SELECT * FROM B',
                'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT t.distinct FROM A JOIN "A" y ON y.k = A.k) SELECT * FROM B',
            ]) {
                const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
                expect(result.IsValid, sql).toBe(true);
                const aReads = result.Reads?.Relations.filter(r => r.TableName === 'A') ?? [];
                expect(aReads.length, sql).toBe(2);
                expect(aReads.every(r => !r.IsCTEReference), sql).toBe(true);
            }
        });

        it('still fails closed when a column named as precedes a real table reference', () => {
            const sql = 'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT u.as FROM A u, "A" y) SELECT * FROM B';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(true);
            const aReads = result.Reads?.Relations.filter(r => r.TableName === 'A') ?? [];
            expect(aReads.length).toBe(2);
            expect(aReads.every(r => !r.IsCTEReference)).toBe(true);
        });

        it('still refuses to treat ambiguous FROM A / JOIN "A" or case-mismatched CTEs as CTE references', () => {
            const ambiguous = 'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT COUNT(*) AS x FROM A JOIN "A" a2 ON a2.k = A.k) SELECT * FROM B';
            const ambRes = StrictFragmentValidator.ValidateReadOnlyStatement(ambiguous, pg, { CollectReads: true });
            expect(ambRes.IsValid).toBe(true);
            expect(ambRes.Reads?.Relations.filter(r => r.TableName === 'A').every(r => !r.IsCTEReference)).toBe(true);

            const quotedDefBareRef = 'WITH "A" AS (SELECT t.k FROM s.v t), B AS (SELECT COUNT(*) AS x FROM A) SELECT * FROM B';
            const qdRes = StrictFragmentValidator.ValidateReadOnlyStatement(quotedDefBareRef, pg, { CollectReads: true });
            expect(qdRes.Reads?.Relations.find(r => r.TableName === 'A')?.IsCTEReference).toBe(false);

            const bareDefQuotedRef = 'WITH A AS (SELECT t.k FROM s.v t), B AS (SELECT COUNT(*) AS x FROM "A") SELECT * FROM B';
            const bdRes = StrictFragmentValidator.ValidateReadOnlyStatement(bareDefQuotedRef, pg, { CollectReads: true });
            expect(bdRes.Reads?.Relations.find(r => r.TableName === 'A')?.IsCTEReference).toBe(false);
        });
    });

    describe('Refusal reasons distinguish Unparseable with stop location', () => {
        it('includes Unparseable and line/column + unexpected token on parse failures', () => {
            const sql = 'SELECT a,\n  b\nFROM s.v\nWHERE = 1';
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(false);
            expect(result.Refusal).toBe('Unparseable');
            expect(result.Reason).toMatch(/^Unparseable:/);
            expect(result.Reason).toContain('line 4');
            expect(result.Reason).toContain('column 7');
            expect(result.Reason).toContain('"="');
        });

        it('includes Unparseable and line/column on unterminated tokens', () => {
            const sql = "SELECT a\nFROM s.v\nWHERE b = 'unterminated";
            const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
            expect(result.IsValid).toBe(false);
            expect(result.Refusal).toBe('Unparseable');
            expect(result.Reason).toMatch(/^Unparseable:/);
            expect(result.Reason).toContain('line 3');
            expect(result.Reason).toContain('column 11');
        });

        it('prefixes each non-unparseable refusal reason with its refusal kind', () => {
            const write = StrictFragmentValidator.ValidateReadOnlyStatement('DELETE FROM s.v', pg);
            expect(write.Refusal).toBe('WriteStatement');
            expect(write.Reason).toMatch(/^WriteStatement:/);

            const selectInto = StrictFragmentValidator.ValidateReadOnlyStatement('SELECT * INTO t FROM s.v', pg);
            expect(selectInto.Refusal).toBe('NotPlainSelect');
            expect(selectInto.Reason).toMatch(/^NotPlainSelect:/);

            const nested = StrictFragmentValidator.ValidateReadOnlyStatement('WITH x AS (INSERT INTO t (a) VALUES (1) RETURNING *) SELECT * FROM x', pg);
            expect(nested.Refusal).toBe('NestedWrite');
            expect(nested.Reason).toMatch(/^NestedWrite:/);
        });
    });
});
