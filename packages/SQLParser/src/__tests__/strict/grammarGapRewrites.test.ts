import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { RewriteGrammarGaps } from '../../strict/grammarGapRewrites.js';

const ss = new SQLServerDialect();
const pg = new PostgreSQLDialect();

describe('RewriteGrammarGaps — STRING_AGG … WITHIN GROUP', () => {
    it('bracket-quotes the name of a call that WITHIN GROUP follows, keeping its case', () => {
        expect(RewriteGrammarGaps("SELECT string_agg(Name, ', ') WITHIN GROUP (ORDER BY Name) FROM t", ss))
            .toBe("SELECT [string_agg](Name, ', ') WITHIN GROUP (ORDER BY Name) FROM t");
    });

    it('matches the closing parenthesis of the call, not one inside its arguments', () => {
        expect(RewriteGrammarGaps("SELECT STRING_AGG(CAST(ID AS VARCHAR(36)), ', ') WITHIN GROUP (ORDER BY ID) FROM t", ss))
            .toBe("SELECT [STRING_AGG](CAST(ID AS VARCHAR(36)), ', ') WITHIN GROUP (ORDER BY ID) FROM t");
    });

    it('allows a comment between the call and WITHIN GROUP', () => {
        expect(RewriteGrammarGaps('SELECT STRING_AGG(a, \',\') /* sorted */ WITHIN GROUP (ORDER BY a) FROM t', ss))
            .toBe('SELECT [STRING_AGG](a, \',\') /* sorted */ WITHIN GROUP (ORDER BY a) FROM t');
    });

    it.each([
        ['a call without WITHIN GROUP', "SELECT STRING_AGG(Name, ', ') FROM t"],
        ['a qualified name', "SELECT dbo.STRING_AGG(Name, ', ') WITHIN GROUP (ORDER BY Name) FROM t"],
        ['a name already quoted', "SELECT [STRING_AGG](Name, ', ') WITHIN GROUP (ORDER BY Name) FROM t"],
        ['the text inside a string literal', "SELECT 'STRING_AGG(x) WITHIN GROUP (ORDER BY x)' AS s FROM t"],
        ['the text inside a comment', 'SELECT 1 FROM t -- STRING_AGG(x) WITHIN GROUP (ORDER BY x)'],
        ['an aggregate the grammar reads with WITHIN GROUP', 'SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x) OVER () FROM t'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — set operators', () => {
    it('reads INTERSECT and EXCEPT as UNION, at any depth', () => {
        expect(RewriteGrammarGaps('SELECT a FROM t INTERSECT SELECT a FROM u WHERE a IN (SELECT a FROM v except SELECT a FROM w)', ss))
            .toBe('SELECT a FROM t UNION SELECT a FROM u WHERE a IN (SELECT a FROM v UNION SELECT a FROM w)');
    });

    it('leaves the words alone inside literals, quoted identifiers and comments', () => {
        const sql = "SELECT 'a EXCEPT b' AS [INTERSECT] FROM t /* EXCEPT */";
        expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — functions the grammar lacks', () => {
    it('reads a TRY_CAST call as CAST, with its arguments unchanged', () => {
        expect(RewriteGrammarGaps('SELECT try_cast((SELECT MAX(x) FROM u) AS INT) AS a FROM t', ss))
            .toBe('SELECT CAST((SELECT MAX(x) FROM u) AS INT) AS a FROM t');
    });

    it.each([
        ['a qualified name', 'SELECT dbo.TRY_CAST(a) FROM t'],
        ['a name that is not called', 'SELECT t.TRY_CAST FROM t'],
        ['a quoted name', 'SELECT [TRY_CAST](a) FROM t'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — clause keywords the grammar lacks', () => {
    it.each([
        ['COUNT_BIG(*) as COUNT(*)', 'SELECT COUNT_BIG(*) AS n FROM t', 'SELECT COUNT(*) AS n FROM t'],
        ['a RANGE frame as ROWS', 'SELECT SUM(x) OVER (ORDER BY d RANGE UNBOUNDED PRECEDING) FROM t', 'SELECT SUM(x) OVER (ORDER BY d ROWS UNBOUNDED PRECEDING) FROM t'],
        ['a RANGE BETWEEN frame as ROWS', 'SELECT SUM(x) OVER (ORDER BY d RANGE BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) FROM t', 'SELECT SUM(x) OVER (ORDER BY d ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) FROM t'],
        ['LIKE … ESCAPE without its escape literal', "SELECT a FROM t WHERE a LIKE CONCAT('%', b) ESCAPE '!' AND c = 1", "SELECT a FROM t WHERE a LIKE CONCAT('%', b)  AND c = 1"],
        ['TOP n PERCENT WITH TIES without WITH TIES', 'SELECT TOP 10 PERCENT WITH TIES a FROM t ORDER BY a', 'SELECT TOP 10 PERCENT  a FROM t ORDER BY a'],
        ['TOP (expr) WITH TIES without WITH TIES', 'SELECT TOP (5) WITH TIES a FROM t ORDER BY a', 'SELECT TOP (5)  a FROM t ORDER BY a'],
        ['leading semicolons dropped', ';;WITH a AS (SELECT 1 AS x) SELECT x FROM a', 'WITH a AS (SELECT 1 AS x) SELECT x FROM a'],
    ])('reads %s', (_case, sql, expected) => {
        expect(RewriteGrammarGaps(sql, ss)).toBe(expected);
    });

    it.each([
        ['a CTE named TIES', 'WITH TIES AS (SELECT 1 AS x) SELECT x FROM TIES'],
        ['a column named Range', 'SELECT [Range], Range FROM t WHERE Range > 1'],
        ['ESCAPE with no literal after it', 'SELECT Escape FROM t'],
        ['a semicolon after the statement', 'SELECT 1 FROM t;'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — row-limiting clauses', () => {
    it.each([
        ['OFFSET without FETCH', 'SELECT a FROM t ORDER BY a OFFSET 5 ROWS', 'SELECT a FROM t ORDER BY a '],
        ['OFFSET with FETCH FIRST', 'SELECT a FROM t ORDER BY a OFFSET 5 ROWS FETCH FIRST 3 ROWS ONLY', 'SELECT a FROM t ORDER BY a  '],
        ['singular ROW and no count', 'SELECT a FROM t ORDER BY a OFFSET 1 ROW FETCH NEXT ROW ONLY', 'SELECT a FROM t ORDER BY a  '],
        ['FETCH … WITH TIES', 'SELECT a FROM t ORDER BY a FETCH FIRST 3 ROWS WITH TIES', 'SELECT a FROM t ORDER BY a '],
    ])('drops %s on SQL Server', (_case, sql, expected) => {
        expect(RewriteGrammarGaps(sql, ss)).toBe(expected);
    });

    it.each([
        ['an OFFSET count that is an expression', 'SELECT a FROM t ORDER BY a OFFSET (SELECT 1) ROWS'],
        ['a FETCH count that is an expression', 'SELECT a FROM t ORDER BY a FETCH FIRST (SELECT 1) ROWS ONLY'],
        ['an OFFSET that PostgreSQL already reads', 'SELECT a FROM t ORDER BY a OFFSET 5'],
    ])('keeps %s', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — PostgreSQL', () => {
    it('reads a RANGE frame as ROWS and drops OFFSET … ROWS / FETCH … ONLY', () => {
        expect(RewriteGrammarGaps('SELECT COUNT(*) OVER (ORDER BY d RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS r FROM t ORDER BY d OFFSET 5 ROWS FETCH FIRST 3 ROWS ONLY', pg))
            .toBe('SELECT COUNT(*) OVER (ORDER BY d ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS r FROM t ORDER BY d  ');
    });

    it.each([
        ['INTERSECT, which its grammar reads', 'SELECT a FROM t INTERSECT SELECT a FROM u'],
        ['ESCAPE, which its grammar reads', "SELECT a FROM t WHERE a LIKE '%!_%' ESCAPE '!'"],
        ['a leading semicolon, which its grammar reads', ';SELECT 1'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — GROUPING SETS', () => {
    it.each([
        ['on SQL Server', ss],
        ['on PostgreSQL', pg],
    ])('reads GROUPING SETS as ROLLUP and each empty set as (NULL) %s', (_case, dialect) => {
        expect(RewriteGrammarGaps('SELECT a, b, COUNT(*) FROM t GROUP BY grouping sets ((a, b), (a), ( ))', dialect))
            .toBe('SELECT a, b, COUNT(*) FROM t GROUP BY ROLLUP ((a, b), (a), (NULL))');
    });

    it('keeps a subquery in a grouping set and the empty set that comes first', () => {
        expect(RewriteGrammarGaps('SELECT a FROM t GROUP BY GROUPING SETS ((), (a, (SELECT MAX(x) FROM u)))', ss))
            .toBe('SELECT a FROM t GROUP BY ROLLUP ((NULL), (a, (SELECT MAX(x) FROM u)))');
    });

    it.each([
        ['an empty call', 'SELECT GETDATE() AS d, a FROM t GROUP BY ROLLUP (a)'],
        ['the words inside a string literal', "SELECT 'GROUPING SETS (())' AS s FROM t"],
        ['a function named GROUPING', 'SELECT a, GROUPING(a) AS g FROM t GROUP BY ROLLUP (a)'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — PostgreSQL CTE materialization', () => {
    it('drops MATERIALIZED and NOT MATERIALIZED after a CTE AS', () => {
        expect(RewriteGrammarGaps('WITH x AS MATERIALIZED (SELECT a FROM t), y AS not materialized (SELECT a FROM u) SELECT a FROM x', pg))
            .toBe('WITH x AS  (SELECT a FROM t), y AS  (SELECT a FROM u) SELECT a FROM x');
    });

    it.each([
        ['a column aliased MATERIALIZED', 'SELECT a AS materialized FROM t'],
        ['the words inside a string literal', "SELECT 'x AS MATERIALIZED (' AS s FROM t"],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
    });

    it('leaves the keyword alone on SQL Server, whose grammar has no such gap listed', () => {
        const sql = 'WITH x AS MATERIALIZED (SELECT a FROM t) SELECT a FROM x';
        expect(RewriteGrammarGaps(sql, ss)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — PostgreSQL window clauses', () => {
    it.each([
        ['PARTITION BY with ORDER BY as one ORDER BY list', 'SELECT ROW_NUMBER() OVER (PARTITION BY CASE WHEN b > 0 THEN 1 END ORDER BY a) FROM t', 'SELECT ROW_NUMBER() OVER (ORDER BY CASE WHEN b > 0 THEN 1 END , a) FROM t'],
        ['PARTITION BY alone as ORDER BY', 'SELECT ROW_NUMBER() OVER (PARTITION BY a + 1) FROM t', 'SELECT ROW_NUMBER() OVER (ORDER BY a + 1) FROM t'],
        ['FILTER before OVER as OVER before FILTER', 'SELECT COUNT(*) FILTER (WHERE b > 0) OVER () AS n FROM t', 'SELECT COUNT(*) OVER () FILTER (WHERE b > 0) AS n FROM t'],
        [
            'nested FILTER … OVER pairs, inner and outer',
            'SELECT SUM(b) FILTER (WHERE b > (SELECT COUNT(*) FILTER (WHERE c) OVER (ORDER BY c) FROM u)) OVER (ORDER BY a) FROM t',
            'SELECT SUM(b) OVER (ORDER BY a) FILTER (WHERE b > (SELECT COUNT(*) OVER (ORDER BY c) FILTER (WHERE c) FROM u)) FROM t',
        ],
    ])('reads %s', (_case, sql, expected) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(expected);
    });

    it.each([
        ['PARTITION BY in a WINDOW definition', 'SELECT ROW_NUMBER() OVER w FROM t WINDOW w AS (PARTITION BY a + 1 ORDER BY b)', 'SELECT ROW_NUMBER() OVER w FROM t WINDOW w AS (ORDER BY a + 1 , b)'],
        ['a window refining a named one', 'SELECT ROW_NUMBER() OVER (w ORDER BY b), SUM(b) OVER (v) FROM t WINDOW w AS (PARTITION BY a), v AS (ORDER BY a)', 'SELECT ROW_NUMBER() OVER ( ORDER BY b), SUM(b) OVER () FROM t WINDOW w AS (ORDER BY a), v AS (ORDER BY a)'],
        ['FILTER before OVER <name>', 'SELECT COUNT(*) FILTER (WHERE b > 0) OVER w FROM t WINDOW w AS (ORDER BY a)', 'SELECT COUNT(*) OVER w FILTER (WHERE b > 0) FROM t WINDOW w AS (ORDER BY a)'],
    ])('reads %s', (_case, sql, expected) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(expected);
    });

    it.each([
        ['a window that starts with ROWS', 'SELECT SUM(b) OVER (ROWS UNBOUNDED PRECEDING) FROM t'],
        ['a CTE whose body is a query', 'WITH x AS (SELECT a FROM t ORDER BY a) SELECT a FROM x'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
    });

    it('keeps an ORDER BY inside a subquery of the partition list', () => {
        expect(RewriteGrammarGaps('SELECT ROW_NUMBER() OVER (PARTITION BY (SELECT MAX(x) FROM u ORDER BY 1)) FROM t', pg))
            .toBe('SELECT ROW_NUMBER() OVER (ORDER BY (SELECT MAX(x) FROM u ORDER BY 1)) FROM t');
    });

    it.each([
        ['FILTER without OVER', 'SELECT COUNT(*) FILTER (WHERE b > 0) AS n FROM t'],
        ['a statement ORDER BY', 'SELECT a FROM t ORDER BY a'],
        ['a window ORDER BY with no PARTITION BY', 'SELECT ROW_NUMBER() OVER (ORDER BY a) FROM t'],
    ])('leaves %s alone', (_case, sql) => {
        expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — TransactSQL FOR JSON / FOR XML scalar subqueries', () => {
    it('wraps a multi-column FOR JSON PATH scalar subquery in CASE WHEN EXISTS (…) THEN NULL END with space padding', () => {
        expect(RewriteGrammarGaps('SELECT (SELECT ar.ID, ar.Status FROM t ar ORDER BY ar.ID DESC FOR JSON PATH) AS J FROM u', ss))
            .toBe('SELECT  CASE WHEN EXISTS (SELECT ar.ID, ar.Status FROM t ar ORDER BY ar.ID DESC FOR JSON PATH) THEN NULL END  AS J FROM u');
    });

    it('wraps FOR XML PATH and nested/argument-wrapped FOR JSON subqueries without gluing adjacent tokens', () => {
        expect(RewriteGrammarGaps("SELECT ISNULL((SELECT a, b FROM t FOR JSON PATH), '[]'), (SELECT c, d FROM v FOR XML PATH('')) FROM u", ss))
            .toBe("SELECT ISNULL( CASE WHEN EXISTS (SELECT a, b FROM t FOR JSON PATH) THEN NULL END , '[]'),  CASE WHEN EXISTS (SELECT c, d FROM v FOR XML PATH('')) THEN NULL END  FROM u");
        expect(RewriteGrammarGaps('SELECT(SELECT a,b FROM t FOR JSON PATH)x FROM u', ss))
            .toBe('SELECT CASE WHEN EXISTS (SELECT a,b FROM t FOR JSON PATH) THEN NULL END x FROM u');
    });

    it('wraps only the inner FOR JSON subquery and not an enclosing plain scalar subquery', () => {
        expect(RewriteGrammarGaps('SELECT (SELECT (SELECT a, b FROM t FOR JSON PATH) FROM v) FROM u', ss))
            .toBe('SELECT (SELECT  CASE WHEN EXISTS (SELECT a, b FROM t FOR JSON PATH) THEN NULL END  FROM v) FROM u');
    });

    it.each([
        ['an EXISTS subquery', 'SELECT 1 FROM u WHERE EXISTS (SELECT a, b FROM t FOR JSON PATH)', ss],
        ['a plain scalar subquery without FOR JSON/XML', 'SELECT (SELECT MAX(a) FROM t) FROM u', ss],
        ['a non-SELECT parenthesized group with FOR JSON text', 'SELECT (a + b FOR JSON PATH) FROM u', ss],
        ['a FOR UPDATE / FOR BROWSE clause (not JSON/XML)', 'SELECT (SELECT a FROM t FOR BROWSE) FROM u', ss],
        ['the words inside a string literal', "SELECT '(SELECT a, b FROM t FOR JSON PATH)' FROM u", ss],
        ['FOR JSON scalar subquery on PostgreSQL (wrong dialect)', 'SELECT (SELECT a, b FROM t FOR JSON PATH) AS J FROM u', pg],
    ])('leaves %s alone', (_case, sql, dialect) => {
        expect(RewriteGrammarGaps(sql, dialect)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — PostgreSQL aggregate ORDER BY', () => {
    it('turns an aggregate call ORDER BY into extra arguments and drops direction/nulls keywords with space padding', () => {
        expect(
            RewriteGrammarGaps(
                'SELECT json_agg(json_build_object(\'ID\', ar."ID") ORDER BY CASE WHEN ar."ParentRunID" IS NULL THEN 0 ELSE 1 END ASC, ar."__mj_CreatedAt" DESC NULLS LAST)::text FROM t ar',
                pg,
            ),
        ).toBe(
            'SELECT json_agg(json_build_object(\'ID\', ar."ID")  ,  CASE WHEN ar."ParentRunID" IS NULL THEN 0 ELSE 1 END  , ar."__mj_CreatedAt"    )::text FROM t ar',
        );
    });

    it('keeps columns named desc/asc/nulls before ORDER BY and at the start of sort items, while dropping trailing direction/nulls keywords', () => {
        expect(RewriteGrammarGaps("SELECT string_agg(desc, ',' ORDER BY desc DESC, asc ASC, nulls DESC NULLS FIRST) FROM t", pg))
            .toBe("SELECT string_agg(desc, ','  ,  desc  , asc  , nulls    ) FROM t");
        expect(RewriteGrammarGaps("SELECT string_agg(nulls, ',' ORDER BY a + desc + 1, b NULLS + 1) FROM t", pg))
            .toBe("SELECT string_agg(nulls, ','  ,  a + desc + 1, b NULLS + 1) FROM t");
        expect(RewriteGrammarGaps("SELECT string_agg(a, ',' ORDER BY b NULLS FIRST + 1) FROM t", pg))
            .toBe("SELECT string_agg(a, ','  ,  b NULLS FIRST + 1) FROM t");
    });

    it('preserves ORDER BY inside a nested subquery or window OVER clause inside aggregate arguments', () => {
        expect(RewriteGrammarGaps('SELECT json_agg((SELECT MAX(x) FROM u ORDER BY 1)) FROM t', pg))
            .toBe('SELECT json_agg((SELECT MAX(x) FROM u ORDER BY 1)) FROM t');
        expect(RewriteGrammarGaps('SELECT json_agg(ROW_NUMBER() OVER (ORDER BY x DESC)) FROM t', pg))
            .toBe('SELECT json_agg(ROW_NUMBER() OVER (ORDER BY x DESC)) FROM t');
    });

    it.each([
        ['WITHIN GROUP (ORDER BY …)', 'SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY x DESC) FROM t', pg],
        ['OVER (ORDER BY …)', 'SELECT ROW_NUMBER() OVER (ORDER BY x DESC) FROM t', pg],
        ['a subquery ORDER BY', 'SELECT (SELECT x FROM u ORDER BY x DESC) FROM t', pg],
        ['ARRAY(SELECT … ORDER BY …)', 'SELECT ARRAY(SELECT x FROM u ORDER BY x DESC) FROM t', pg],
        ['ARRAY((SELECT …) UNION (SELECT …) ORDER BY …)', 'SELECT ARRAY((SELECT x FROM u) UNION (SELECT y FROM v) ORDER BY 1) FROM t', pg],
        ['LATERAL ((SELECT …) UNION (SELECT …) ORDER BY …)', 'SELECT * FROM t, LATERAL ((SELECT x FROM u) UNION (SELECT y FROM v) ORDER BY 1) s', pg],
        ['an unknown non-aggregate function call', 'SELECT my_custom_fn(x ORDER BY y DESC) FROM t', pg],
        ['a non-word paren before ORDER BY', 'SELECT (x ORDER BY y DESC) FROM t', pg],
        ['an aggregate with no argument before ORDER BY', 'SELECT json_agg(ORDER BY x DESC) FROM t', pg],
        ['an aggregate containing SELECT at argument depth', 'SELECT json_agg(SELECT x FROM u ORDER BY x DESC) FROM t', pg],
        ['an aggregate containing SELECT after an initial token at argument depth', 'SELECT json_agg(a, SELECT x FROM u ORDER BY x DESC) FROM t', pg],
        ['aggregate ORDER BY on SQL Server (wrong dialect)', 'SELECT json_agg(x ORDER BY y DESC) FROM t', ss],
    ])('leaves %s alone', (_case, sql, dialect) => {
        expect(RewriteGrammarGaps(sql, dialect)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — PostgreSQL AT keyword', () => {
    it('quotes bare at identifiers in lowercase and drops AT TIME ZONE string literals with space padding', () => {
        expect(
            RewriteGrammarGaps(
                'SELECT at."ID", AT."Name", t.at, date_trunc(\'day\', CAST(x AS TIMESTAMPTZ) AT TIME ZONE \'UTC\') AT TIME ZONE \'UTC\' FROM t at',
                pg,
            ),
        ).toBe(
            'SELECT  "at"."ID",  "at"."Name", t."at" , date_trunc(\'day\', CAST(x AS TIMESTAMPTZ)  )   FROM t  "at" ',
        );
    });

    it('does not glue tokens when AT or AT TIME ZONE has no surrounding whitespace', () => {
        expect(RewriteGrammarGaps('SELECT"x"at,at."ID" FROM t at WHERE x AT TIME ZONE\'UTC\'=y', pg))
            .toBe('SELECT"x" "at" , "at"."ID" FROM t  "at"  WHERE x  =y');
    });

    it.each([
        ['AT TIME ZONE with a non-literal expression', 'SELECT x AT TIME ZONE (SELECT tz FROM t) FROM u', pg],
        ['AT LOCAL', 'SELECT x AT LOCAL FROM u', pg],
        ['at on SQL Server', 'SELECT at.ID FROM t at', ss],
    ])('leaves %s alone', (_case, sql, dialect) => {
        expect(RewriteGrammarGaps(sql, dialect)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — unterminated literals and comments (F1)', () => {
    it.each([
        ['unterminated string after AT TIME ZONE on PostgreSQL', "SELECT x AT TIME ZONE 'UTC FROM secret", pg],
        ['unterminated escape string after AT TIME ZONE on PostgreSQL', "SELECT x AT TIME ZONE E'UTC FROM secret", pg],
        ['unterminated dollar-quoted string after AT TIME ZONE on PostgreSQL', 'SELECT x AT TIME ZONE $$UTC FROM secret', pg],
        ['unterminated string after ESCAPE on SQL Server', "SELECT a FROM t WHERE a LIKE '%' ESCAPE ' FROM secret", ss],
        ['unterminated block comment alongside FOR JSON on SQL Server', 'SELECT (SELECT a, b FROM t FOR JSON PATH) /* unclosed', ss],
        ['unterminated quoted identifier alongside bare at on PostgreSQL', 'SELECT at."ID", "unclosed FROM secret', pg],
    ])('refuses to rewrite %s', (_case, sql, dialect) => {
        expect(RewriteGrammarGaps(sql, dialect)).toBe(sql);
    });
});

describe('RewriteGrammarGaps — dialects', () => {
    it('returns the text unchanged for a dialect whose grammar reads both forms', () => {
        const sql = "SELECT a FROM t EXCEPT SELECT a FROM u";
        expect(RewriteGrammarGaps(sql, pg)).toBe(sql);
    });
});
