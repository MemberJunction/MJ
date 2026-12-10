import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { SQLParser } from '../../sql-parser.js';
import { IsKeyword, LexSQL, SignificantTokens } from '../../sqlLexer.js';
import { StrictFragmentValidator } from '../../strict/strictFragmentValidator.js';
import type { StrictRelation } from '../../strict/strictTypes.js';

const SHIPPED_SQL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../metadata/queries/SQL');

const ss = new SQLServerDialect();
const pg = new PostgreSQLDialect();

/** A dialect without facets, read through its `ParserDialect` string alone. */
function legacyDialect(parserDialect: string): SQLParserDialect {
    return {
        ParserDialect: parserDialect,
        QuoteIdentifier: (name: string) => ss.QuoteIdentifier(name),
        AllowsOrderByInCTE: ss.AllowsOrderByInCTE,
        DefaultPagingOrderBy: ss.DefaultPagingOrderBy,
        SupportsEscapeStringLiterals: ss.SupportsEscapeStringLiterals,
        SupportsDollarQuotedStrings: ss.SupportsDollarQuotedStrings,
        QueryHintKeyword: ss.QueryHintKeyword,
        CallerSQLForbiddenFunctions: ss.CallerSQLForbiddenFunctions,
    };
}

/** A legacy dialect object that also carries a grammar facet. */
function dialectWithGrammar(parserDialect: string, grammar: string | null): SQLParserDialect & { Grammar: { ParserGrammar: string | null } } {
    return { ...legacyDialect(parserDialect), Grammar: { ParserGrammar: grammar } };
}

const describeRelation = (r: StrictRelation): string =>
    `${r.SchemaName}|${r.TableName}|${r.FunctionName}|${r.IsCTEReference ? 'cte' : 'table'}`;

describe('StrictFragmentValidator.ValidateFilter', () => {
    it('accepts a plain predicate and reports a plain SELECT', () => {
        const result = StrictFragmentValidator.ValidateFilter("Status = 'Active' AND Amount > 5", ss);
        expect(result).toMatchObject({
            IsValid: true,
            Refusal: null,
            Reason: null,
            Parsed: true,
            StatementKind: 'select',
            HasWriteStatement: false,
            ContainsNestedWrite: false,
            IsSingleTypedStatement: true,
            Reads: null,
            ColumnReferences: null,
        });
        expect(result.ParsedSQL).toBe("SELECT 1 FROM __mj_clause_screen WHERE (Status = 'Active' AND Amount > 5)");
    });

    it('collects the subquery reads and leaves out the parse wrapper', () => {
        const result = StrictFragmentValidator.ValidateFilter('ID IN (SELECT AccountID FROM __mj.vwAccounts)', ss, { CollectReads: true });
        expect(result.IsValid).toBe(true);
        expect(result.Reads?.Relations.map(describeRelation)).toEqual(['__mj|vwAccounts||table']);
        expect(result.Reads?.SelectCount).toBe(2);
    });

    it('refuses a fragment that breaks out into a set operation', () => {
        const result = StrictFragmentValidator.ValidateFilter('1=1) UNION SELECT Name FROM Users WHERE (1=1', ss);
        expect(result.Parsed).toBe(true);
        expect(result.IsValid).toBe(false);
        expect(result.Refusal).toBe('NotPlainSelect');
        expect(result.Reads).toBeNull();
    });

    it.each(['INTERSECT', 'EXCEPT'])('refuses a fragment that breaks out into %s, which a whole statement may use', (op) => {
        const result = StrictFragmentValidator.ValidateFilter(`1=1) ${op} SELECT Name FROM Users WHERE (1=1`, ss);
        expect(result).toMatchObject({ Parsed: true, IsValid: false, Refusal: 'NotPlainSelect', Reads: null });
    });

    it('refuses text the grammar cannot read', () => {
        const result = StrictFragmentValidator.ValidateFilter('Status = = ', ss);
        expect(result).toMatchObject({ IsValid: false, Parsed: false, Refusal: 'Unparseable', StatementKind: 'other' });
        expect(result.Reason).toBeTruthy();
    });

    it('places the fragment as written when asked, so unbalanced parentheses do not parse', () => {
        const fragment = 'a = 1) OR (b = 2';
        expect(StrictFragmentValidator.ValidateFilter(fragment, ss).Parsed).toBe(true);
        const asWritten = StrictFragmentValidator.ValidateFilter(fragment, ss, { Placement: 'AsWritten' });
        expect(asWritten.Refusal).toBe('Unparseable');
        expect(asWritten.ParsedSQL).toBe('SELECT 1 FROM __mj_clause_screen WHERE a = 1) OR (b = 2');
    });

    it('collects WHERE column references in the order first met, each once', () => {
        const result = StrictFragmentValidator.ValidateFilter(
            "Status = 'A' AND t.Name LIKE 'x%' OR UPPER(Code) = 'Y' OR Status IN ('B', 'C') OR CASE WHEN Kind = 1 THEN Amount ELSE 0 END > 2",
            ss,
            { Placement: 'AsWritten', AllowFallbackParse: false, CollectColumnReferences: true },
        );
        expect(result.Parsed).toBe(true);
        // A CASE branch's WHEN condition is not walked; its THEN and ELSE results are.
        expect(result.ColumnReferences).toEqual(['Status', 't.Name', 'Code', 'Amount']);
    });

    it.each([
        "Status = 'Active'",
        'a = 1) OR (b = 2',
        'Status = = 1',
        "Name LIKE 'A%' ORDER BY Name",
        'ID IN (SELECT ID FROM t2) AND [Total Amount] > 3',
        'x = 1; DROP TABLE y',
        "CreatedAt > DATEADD(day, -7, GETDATE())",
    ])('parses an as-written filter exactly when the bare WHERE parses directly: %s', (filter) => {
        const direct = SQLParser.ParseSQL(`SELECT * FROM t WHERE ${filter}`, ss) !== null;
        const result = StrictFragmentValidator.ValidateFilter(filter, ss, { Placement: 'AsWritten', AllowFallbackParse: false });
        expect(result.Parsed).toBe(direct);
    });

    it('reports a nested write without collecting reads', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(
            'WITH x AS (INSERT INTO t (a) VALUES (1) RETURNING *) SELECT * FROM x',
            pg,
            { CollectReads: true },
        );
        expect(result.Parsed).toBe(true);
        expect(result.HasWriteStatement).toBe(false);
        expect(result.ContainsNestedWrite).toBe(true);
        expect(result.Refusal).toBe('NestedWrite');
        expect(result.Reads).toBeNull();
    });
});

describe('StrictFragmentValidator.ValidateOrderBy', () => {
    it('accepts a sort list', () => {
        const result = StrictFragmentValidator.ValidateOrderBy('Name DESC, ID', ss);
        expect(result.IsValid).toBe(true);
        expect(result.ParsedSQL).toBe('SELECT 1 FROM __mj_clause_screen ORDER BY Name DESC, ID');
    });

    it('refuses a sort list that the grammar cannot read', () => {
        expect(StrictFragmentValidator.ValidateOrderBy('Name DESC DESC', ss).Refusal).toBe('Unparseable');
    });
});

describe('StrictFragmentValidator.ValidateReadOnlyStatement', () => {
    it('accepts a read and reports its relations, CTE references marked', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(
            'WITH a AS (SELECT ID FROM __mj.vwUsers) SELECT * FROM a JOIN dbo.vwOrders o ON o.UserID = a.ID',
            ss,
            { CollectReads: true },
        );
        expect(result.IsValid).toBe(true);
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['__mj|vwUsers||table', 'dbo|vwOrders||table', '|a||cte']);
    });

    it('refuses a top-level write', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement('DELETE FROM Users WHERE ID = 1', ss);
        expect(result).toMatchObject({ IsValid: false, Refusal: 'WriteStatement', HasWriteStatement: true, StatementKind: 'mutation' });
    });

    it('refuses SELECT … INTO', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement('SELECT * INTO NewTable FROM Users', ss);
        expect(result).toMatchObject({ IsValid: false, Refusal: 'NotPlainSelect', StatementKind: 'select-into' });
    });

    it.each([
        ['UNION', 'SELECT ID FROM dbo.vwUsers UNION SELECT UserID FROM dbo.vwOrders'],
        ['UNION ALL', 'SELECT ID FROM dbo.vwUsers UNION ALL SELECT UserID FROM dbo.vwOrders'],
        ['INTERSECT', 'SELECT ID FROM dbo.vwUsers INTERSECT SELECT UserID FROM dbo.vwOrders'],
        ['EXCEPT', 'SELECT ID FROM dbo.vwUsers EXCEPT SELECT UserID FROM dbo.vwOrders'],
    ])('accepts a %s of reads on SQL Server and reports the reads of every branch', (_op, sql) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, Refusal: null, StatementKind: 'set-op' });
        expect(result.ParsedSQL).toBe(sql);
        expect(result.Reads?.Relations.map(describeRelation)).toEqual(['dbo|vwUsers||table', 'dbo|vwOrders||table']);
        expect(result.Reads?.SelectCount).toBe(2);
    });

    it.each(['UNION ALL', 'INTERSECT', 'EXCEPT'])('accepts a %s of reads on PostgreSQL', (op) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(`SELECT id FROM public.users ${op} SELECT user_id FROM public.orders`, pg, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, StatementKind: 'set-op' });
        expect(result.Reads?.SelectCount).toBe(2);
    });

    it('accepts a set operation inside a CTE and reads every branch', () => {
        const sql = 'WITH x AS (SELECT ID FROM dbo.vwUsers EXCEPT SELECT UserID FROM dbo.vwOrders) SELECT * FROM x';
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result.IsValid).toBe(true);
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['dbo|vwOrders||table', 'dbo|vwUsers||table', '|x||cte']);
    });

    it('refuses a set operation one of whose branches is a SELECT … INTO', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement('SELECT ID FROM dbo.vwUsers UNION SELECT ID INTO #t FROM dbo.vwOrders', ss);
        expect(result).toMatchObject({ IsValid: false, Refusal: 'NotPlainSelect' });
    });

    it('refuses a set operation that hides a write behind INTERSECT or EXCEPT', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement('SELECT ID FROM dbo.vwUsers EXCEPT SELECT 1; DELETE FROM dbo.Users', ss);
        expect(result).toMatchObject({ IsValid: false, Refusal: 'WriteStatement' });
    });

    it('accepts STRING_AGG … WITHIN GROUP and reads a subquery in its ORDER BY', () => {
        const sql = "SELECT UserID, STRING_AGG(Name, ', ') WITHIN GROUP (ORDER BY (SELECT MAX(ID) FROM dbo.vwOrders)) AS Names FROM dbo.vwUsers GROUP BY UserID";
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, StatementKind: 'select', ParsedSQL: sql });
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['dbo|vwOrders||table', 'dbo|vwUsers||table']);
        expect(result.Reads?.SelectCount).toBe(2);
    });

    it('accepts TRY_CAST and reads a subquery in its argument', () => {
        const sql = 'SELECT TRY_CAST((SELECT MAX(ID) FROM dbo.vwOrders) AS INT) AS MaxOrder, TRY_CAST(Code AS INT) AS CodeNumber FROM dbo.vwUsers';
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, StatementKind: 'select', ParsedSQL: sql });
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['dbo|vwOrders||table', 'dbo|vwUsers||table']);
        expect(result.Reads?.SelectCount).toBe(2);
    });

    it.each([
        ['COUNT_BIG(*)', 'SELECT COUNT_BIG(*) AS n, (SELECT MAX(ID) FROM dbo.vwOrders) AS m FROM dbo.vwUsers'],
        ['a RANGE frame', 'SELECT SUM(Amount) OVER (ORDER BY ID RANGE UNBOUNDED PRECEDING) AS s, (SELECT MAX(ID) FROM dbo.vwOrders) AS m FROM dbo.vwUsers'],
        ['LIKE … ESCAPE', "SELECT ID FROM dbo.vwUsers WHERE Email LIKE '%!_%' ESCAPE '!' AND ID IN (SELECT UserID FROM dbo.vwOrders)"],
        ['TOP n PERCENT WITH TIES', 'SELECT TOP 10 PERCENT WITH TIES ID, (SELECT MAX(ID) FROM dbo.vwOrders) AS m FROM dbo.vwUsers ORDER BY ID'],
        ['a leading semicolon', ';WITH x AS (SELECT ID FROM dbo.vwUsers) SELECT * FROM x WHERE ID IN (SELECT UserID FROM dbo.vwOrders)'],
    ])('accepts %s and reads every relation', (_case, sql) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        const tables = result.Reads?.Relations.filter(r => !r.IsCTEReference).map(describeRelation).sort();
        expect(tables).toEqual(['dbo|vwOrders||table', 'dbo|vwUsers||table']);
    });

    it.each([
        ['OFFSET … ROWS without FETCH', 'SELECT ID FROM dbo.vwUsers WHERE ID IN (SELECT UserID FROM dbo.vwOrders) ORDER BY ID OFFSET 10 ROWS'],
        ['OFFSET … FETCH FIRST', 'SELECT ID FROM dbo.vwUsers WHERE ID IN (SELECT UserID FROM dbo.vwOrders) ORDER BY ID OFFSET 10 ROWS FETCH FIRST 5 ROWS ONLY'],
    ])('accepts %s on SQL Server and reads every relation', (_case, sql) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['dbo|vwOrders||table', 'dbo|vwUsers||table']);
    });

    it.each([
        ['a RANGE frame', 'SELECT id, COUNT(*) OVER (ORDER BY created RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS n, (SELECT MAX(id) FROM public.orders) AS m FROM public.users'],
        ['OFFSET … ROWS FETCH FIRST … ROWS ONLY', 'SELECT id, (SELECT MAX(id) FROM public.orders) AS m FROM public.users ORDER BY id OFFSET 5 ROWS FETCH FIRST 3 ROWS ONLY'],
    ])('accepts %s on PostgreSQL and reads every relation', (_case, sql) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['public|orders||table', 'public|users||table']);
    });

    it.each([
        ['on SQL Server', ss, 'dbo.vwUsers', 'dbo.vwOrders', ['dbo|vwOrders||table', 'dbo|vwUsers||table']],
        ['on PostgreSQL', pg, 'public.users', 'public.orders', ['public|orders||table', 'public|users||table']],
    ])('accepts GROUPING SETS with an empty set %s and reads a subquery in a set', (_case, dialect, users, orders, expected) => {
        const sql = `SELECT Region, Stage, COUNT(*) AS n FROM ${users} GROUP BY GROUPING SETS ((Region, Stage), (Region, (SELECT MAX(ID) FROM ${orders})), ())`;
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, dialect, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, StatementKind: 'select', ParsedSQL: sql });
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(expected);
        expect(result.Reads?.SelectCount).toBe(2);
    });

    it('accepts GROUPING SETS in the outer query of a CTE on SQL Server', () => {
        const sql = 'WITH c AS (SELECT Region, Stage FROM dbo.vwUsers) SELECT Region, COUNT(*) AS n FROM c GROUP BY GROUPING SETS ((Region, Stage), (Region), ())';
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        expect(result.Reads?.Relations.filter(r => !r.IsCTEReference).map(describeRelation)).toEqual(['dbo|vwUsers||table']);
    });

    it.each([
        ['a MATERIALIZED CTE', 'WITH x AS MATERIALIZED (SELECT id FROM public.users) SELECT id, (SELECT MAX(id) FROM public.orders) AS m FROM x'],
        ['a NOT MATERIALIZED CTE', 'WITH x AS NOT MATERIALIZED (SELECT id FROM public.users) SELECT id FROM x WHERE id IN (SELECT user_id FROM public.orders)'],
        ['FILTER … OVER', 'SELECT id, COUNT(*) FILTER (WHERE id IN (SELECT user_id FROM public.orders)) OVER (PARTITION BY region) AS n FROM public.users'],
        ['an expression in PARTITION BY', 'SELECT id, ROW_NUMBER() OVER (PARTITION BY CASE WHEN id > (SELECT MAX(id) FROM public.orders) THEN 1 ELSE 0 END ORDER BY id) AS r FROM public.users'],
        ['an expression in a WINDOW clause PARTITION BY', 'SELECT id, ROW_NUMBER() OVER w AS r FROM public.users WINDOW w AS (PARTITION BY id > (SELECT MAX(id) FROM public.orders) ORDER BY id)'],
        ['FILTER … OVER a named window refined in OVER (…)', 'SELECT id, COUNT(*) FILTER (WHERE id IN (SELECT user_id FROM public.orders)) OVER w AS n, ROW_NUMBER() OVER (w ORDER BY id) AS r FROM public.users WINDOW w AS (PARTITION BY id % 2)'],
        ['FILTER, PARTITION BY an expression and a RANGE frame together', 'SELECT id, SUM(id) FILTER (WHERE id > 0) OVER (PARTITION BY id % 2 ORDER BY id RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS s, (SELECT MAX(id) FROM public.orders) AS m FROM public.users'],
    ])('accepts %s on PostgreSQL and reads every relation', (_case, sql) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        const tables = result.Reads?.Relations.filter(r => !r.IsCTEReference).map(describeRelation).sort();
        expect(tables).toEqual(['public|orders||table', 'public|users||table']);
    });

    it('still refuses a write inside a MATERIALIZED CTE on PostgreSQL', () => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement('WITH x AS MATERIALIZED (DELETE FROM public.users RETURNING id) SELECT id FROM x', pg);
        expect(result.IsValid).toBe(false);
    });

    it('accepts a multi-column FOR JSON PATH scalar subquery on SQL Server, preserving SelectCount and inner reads', () => {
        const sql = 'SELECT u.ID, (SELECT ar.ID, ar.Status FROM dbo.vwAIAgentRuns ar WHERE ar.UserID = u.ID ORDER BY ar.ID DESC FOR JSON PATH) AS RunsJSON FROM dbo.vwUsers u';
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        expect(result.Reads?.SelectCount).toBe(2);
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['dbo|vwAIAgentRuns||table', 'dbo|vwUsers||table']);
    });

    it('still refuses a SELECT INTO inside a FOR JSON PATH scalar subquery on SQL Server', () => {
        const sql = 'SELECT (SELECT a, b INTO #tmp FROM dbo.vwUsers FOR JSON PATH) AS J FROM dbo.vwAccounts';
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        expect(result.IsValid).toBe(false);
    });

    it('accepts PostgreSQL aggregate ORDER BY (including subqueries), bare at aliases, and AT TIME ZONE literals', () => {
        const sql =
            'SELECT at."ID", json_agg(at."Name" ORDER BY (SELECT MAX(o."ID") FROM public.orders o) DESC NULLS LAST)::text ' +
            'FROM public.artifact_types at WHERE at."CreatedAt" >= CAST(\'2026-01-01\' AS TIMESTAMPTZ) AT TIME ZONE \'UTC\'';
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, pg, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: true, ParsedSQL: sql });
        expect(result.Reads?.SelectCount).toBe(2);
        expect(result.Reads?.Relations.map(describeRelation).sort()).toEqual(['public|artifact_types||table', 'public|orders||table']);
    });

    it('accepts no-whitespace FOR JSON and PostgreSQL AT / AT TIME ZONE forms without gluing tokens', () => {
        const tsSql = 'SELECT(SELECT a,b FROM dbo.vwAIAgentRuns FOR JSON PATH)x FROM dbo.vwUsers';
        const tsRes = StrictFragmentValidator.ValidateReadOnlyStatement(tsSql, ss, { CollectReads: true });
        expect(tsRes).toMatchObject({ IsValid: true, ParsedSQL: tsSql });
        expect(tsRes.Reads?.Relations.map(describeRelation).sort()).toEqual(['dbo|vwAIAgentRuns||table', 'dbo|vwUsers||table']);

        const pgSql = 'SELECT "ID"at,at."Name" FROM public.artifact_types at WHERE at."CreatedAt">=CAST(\'2026-01-01\' AS TIMESTAMPTZ)AT TIME ZONE\'UTC\'';
        const pgRes = StrictFragmentValidator.ValidateReadOnlyStatement(pgSql, pg, { CollectReads: true });
        expect(pgRes).toMatchObject({ IsValid: true, ParsedSQL: pgSql });
        expect(pgRes.Reads?.Relations.map(describeRelation).sort()).toEqual(['public|artifact_types||table']);
    });

    it.each([
        ['unterminated AT TIME ZONE string on PostgreSQL', "SELECT 1 AT TIME ZONE 'UTC FROM public.secret", pg],
        ['unterminated AT TIME ZONE string after FROM on PostgreSQL', "SELECT a FROM public.ok WHERE a = x AT TIME ZONE 'UTC UNION SELECT s FROM public.secret", pg],
        ['unterminated ESCAPE string on SQL Server', "SELECT a FROM dbo.ok WHERE a LIKE '%' ESCAPE ' UNION SELECT s FROM dbo.secret", ss],
        ['unterminated block comment with FOR JSON on SQL Server', 'SELECT (SELECT a, b FROM dbo.ok FOR JSON PATH) /* FROM dbo.secret', ss],
    ])('refuses %s instead of dropping trailing SQL (F1)', (_case, sql, dialect) => {
        const result = StrictFragmentValidator.ValidateReadOnlyStatement(sql, dialect, { CollectReads: true });
        expect(result).toMatchObject({ IsValid: false, Parsed: false, Refusal: 'Unparseable', Reads: null });
    });

    it.each([
        ['get-conversation-complete.sql', 'get-conversation-complete.pg.sql'],
        ['get-conversation-artifacts-for-agent.sql', 'get-conversation-artifacts-for-agent.pg.sql'],
        ['get-conversations-for-memory-manager.sql', 'get-conversations-for-memory-manager.pg.sql'],
        ['get-artifact-versions-by-id.sql', 'get-artifact-versions-by-id.pg.sql'],
    ])('validates shipped query pair (%s / %s) with identical non-CTE tables and exact SelectCount', (tsFile, pgFile) => {
        const render = (file: string): string =>
            readFileSync(resolve(SHIPPED_SQL_DIR, file), 'utf8')
                .replace(/\{%[\s\S]*?%\}/g, '')
                .replace(/\{\{[^}]+\}\}/g, "'00000000-0000-0000-0000-000000000000'");
        const tsSql = render(tsFile);
        const pgSql = render(pgFile);
        const tsRes = StrictFragmentValidator.ValidateReadOnlyStatement(tsSql, ss, { CollectReads: true });
        const pgRes = StrictFragmentValidator.ValidateReadOnlyStatement(pgSql, pg, { CollectReads: true });
        expect(tsRes.IsValid).toBe(true);
        expect(pgRes.IsValid).toBe(true);
        const countSelects = (s: string, d: SQLParserDialect): number =>
            SignificantTokens(LexSQL(s, d)).filter((t) => IsKeyword(t, 'SELECT')).length;
        expect(tsRes.Reads?.SelectCount).toBe(countSelects(tsSql, ss));
        expect(pgRes.Reads?.SelectCount).toBe(countSelects(pgSql, pg));
        const tablesOf = (rels: readonly StrictRelation[] | undefined): string[] =>
            [...new Set((rels ?? []).filter((r) => !r.IsCTEReference).map((r) => `${r.SchemaName}.${r.TableName}`))].sort();
        expect(tablesOf(pgRes.Reads?.Relations)).toEqual(tablesOf(tsRes.Reads?.Relations));
    });

    it('reports the same facts with and without the fallback parse for text that parses directly', () => {
        const sql = 'SELECT ID FROM dbo.vwUsers WHERE Name IN (SELECT Name FROM dbo.vwPeople)';
        const withFallback = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true });
        const direct = StrictFragmentValidator.ValidateReadOnlyStatement(sql, ss, { CollectReads: true, AllowFallbackParse: false });
        expect(direct).toEqual(withFallback);
    });
});

describe('StrictFragmentValidator grammar choice', () => {
    it('refuses a dialect whose grammar facet names no grammar', () => {
        const result = StrictFragmentValidator.ValidateFilter('a = 1', dialectWithGrammar('TransactSQL', null));
        expect(result).toMatchObject({ IsValid: false, Parsed: false, Refusal: 'NoGrammar' });
    });

    it('reads with the grammar facet ahead of the ParserDialect string', () => {
        const sql = 'SELECT TOP 1 a FROM t';
        expect(StrictFragmentValidator.ValidateReadOnlyStatement(sql, legacyDialect('PostgresQL')).Parsed).toBe(false);
        expect(StrictFragmentValidator.ValidateReadOnlyStatement(sql, dialectWithGrammar('PostgresQL', 'TransactSQL')).IsValid).toBe(true);
    });

    it('reads a dialect without facets with its ParserDialect string', () => {
        expect(StrictFragmentValidator.ValidateReadOnlyStatement('SELECT TOP 1 a FROM t', legacyDialect('TransactSQL')).IsValid).toBe(true);
    });
});

describe('StrictFragmentValidator.ValidateAggregateExpression', () => {
    it('rebuilds an allowed aggregate with the dialect quoting', () => {
        expect(StrictFragmentValidator.ValidateAggregateExpression('sum(amount)', ss, ['Amount'])).toEqual({
            IsValid: true,
            Reason: null,
            SQL: 'SUM([Amount])',
        });
        expect(StrictFragmentValidator.ValidateAggregateExpression('SUM(Amount)', pg, ['Amount']).SQL).toBe('SUM("Amount")');
    });

    it('refuses anything outside a single aggregate call', () => {
        const result = StrictFragmentValidator.ValidateAggregateExpression('SUM(Amount) + 1', ss, ['Amount']);
        expect(result.IsValid).toBe(false);
        expect(result.SQL).toBeNull();
        expect(result.Reason).toMatch(/single aggregate function call/);
    });

    it('refuses a dialect whose grammar facet names no grammar', () => {
        const result = StrictFragmentValidator.ValidateAggregateExpression('SUM(Amount)', dialectWithGrammar('TransactSQL', null), ['Amount']);
        expect(result).toEqual({ IsValid: false, Reason: 'the dialect has no grammar to check it with', SQL: null });
    });
});

describe('StrictFragmentValidator tree helpers', () => {
    it('collects the reads of an already-parsed statement', () => {
        const reads = StrictFragmentValidator.CollectStatementReads(new SQLParser('SELECT 1 FROM otherdb.__mj.vwAccounts', ss));
        expect(reads.Relations.map(describeRelation)).toEqual(['otherdb.__mj|vwAccounts||table']);
        expect(reads.SelectCount).toBe(1);
    });

    it('finds a write node at any depth of a parse tree', () => {
        const nested = new SQLParser('WITH x AS (INSERT INTO t (a) VALUES (1) RETURNING *) SELECT * FROM x', pg);
        expect(StrictFragmentValidator.ContainsWriteNode(nested.AST)).toBe(true);
        expect(StrictFragmentValidator.ContainsWriteNode(new SQLParser('SELECT [update] FROM t', ss).AST)).toBe(false);
        expect(StrictFragmentValidator.ContainsWriteNode(null)).toBe(false);
    });
});

describe('StrictFragmentValidator unterminated tokens', () => {
    /** Tails that open a token and never close it, by dialect. */
    const unterminatedTails: ReadonlyArray<[string, SQLParserDialect, string]> = [
        ['SQL Server string', ss, "'x FROM other"],
        ['SQL Server N-string', ss, "N'x FROM other"],
        ['SQL Server quoted identifier', ss, '"x FROM other'],
        ['SQL Server bracket identifier', ss, '[x FROM other'],
        ['SQL Server block comment', ss, '/* x FROM other'],
        ['PostgreSQL string', pg, "'x FROM other"],
        ['PostgreSQL escape string', pg, "E'x FROM other"],
        ['PostgreSQL quoted identifier', pg, '"x FROM other'],
        ['PostgreSQL block comment', pg, '/* x FROM other'],
        ['PostgreSQL dollar quote', pg, '$$x FROM other'],
        ['PostgreSQL tagged dollar quote', pg, '$q$x FROM other'],
    ];

    const refused = { IsValid: false, Parsed: false, Refusal: 'Unparseable' };

    it.each(unterminatedTails)('refuses a whole statement ending in an unterminated %s', (_label, dialect, tail) => {
        const sql = `SELECT a FROM t WHERE b = ${tail}`;
        expect(StrictFragmentValidator.ValidateReadOnlyStatement(sql, dialect, { CollectReads: true })).toMatchObject(refused);
        expect(StrictFragmentValidator.ValidateReadOnlyStatement(sql, dialect, { CollectReads: true, AllowFallbackParse: false })).toMatchObject(refused);
    });

    it.each(unterminatedTails)('refuses a filter ending in an unterminated %s', (_label, dialect, tail) => {
        expect(StrictFragmentValidator.ValidateFilter(`b = ${tail}`, dialect, { CollectReads: true })).toMatchObject(refused);
        expect(StrictFragmentValidator.ValidateFilter(`b = ${tail}`, dialect, { CollectReads: true, Placement: 'AsWritten' })).toMatchObject(refused);
    });

    it.each(unterminatedTails)('refuses an ORDER BY ending in an unterminated %s', (_label, dialect, tail) => {
        expect(StrictFragmentValidator.ValidateOrderBy(`b, ${tail}`, dialect, { CollectReads: true })).toMatchObject(refused);
    });

    it.each([
        ['SQL Server', ss],
        ['PostgreSQL', pg],
    ] as const)('still accepts %s text ending in a line comment', (_label, dialect) => {
        expect(StrictFragmentValidator.ValidateReadOnlyStatement('SELECT a FROM t -- note', dialect).IsValid).toBe(true);
        expect(StrictFragmentValidator.ValidateFilter('b = 1 -- note', dialect, { Placement: 'AsWritten' }).IsValid).toBe(true);
        expect(StrictFragmentValidator.ValidateOrderBy('b -- note', dialect).IsValid).toBe(true);
    });

    it('still accepts closed tokens of every kind', () => {
        expect(StrictFragmentValidator.ValidateReadOnlyStatement("SELECT [a b], N'x', 'y' FROM t /* c */", ss).IsValid).toBe(true);
        expect(StrictFragmentValidator.ValidateReadOnlyStatement(`SELECT "a b", E'x\\'y', $q$z$q$ FROM t /* c */`, pg).IsValid).toBe(true);
    });
});
