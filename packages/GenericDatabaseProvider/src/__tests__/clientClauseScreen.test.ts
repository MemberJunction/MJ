/**
 * `ClientClauseScreen` — the client SQL clause screen shared by the RunView entry points, the
 * provider's saved-view checks, and the per-caller statement-separator check. Payloads are
 * harmless (stacked `SELECT`s).
 */
import { describe, it, expect, vi } from 'vitest';
import { ListMembershipFilter, type EntityInfo, type UserInfo } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { SQLParser, StrictFragmentValidator, type StrictValidationResult } from '@memberjunction/sql-parser';
import { ClientClauseScreen, IsClientClauseScreeningProvider, type ClientViewClauseSet, type StatementRelation } from '../clientClauseScreen';

const MSSQL = new SQLServerDialect();
const PG = new PostgreSQLDialect();

/** An entity whose read, when granted, is unscoped: no row filter and no denied fields. */
function entity(name: string, schema: string, baseView: string, canRead = true): EntityInfo {
    return {
        Name: name,
        SchemaName: schema,
        BaseView: baseView,
        GetUserPermisions: () => ({ CanRead: canRead }),
        GetEffectiveRowFilterWhereClause: () => '',
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
}

const ENTITIES = [
    entity('Accounts', '__mj', 'vwAccounts'),
    entity('Ledger', 'fin', 'vwLedger', false),
    entity('Notes A', 'a', 'vwNotes'),
    entity('Notes B', 'b', 'vwNotes'),
];
const USER = { ID: 'u1' } as UserInfo;

const BRACKET_STACKED = "1 = (SELECT 1 AS [a'])) ; SELECT 1 AS [x] ; SELECT 1 WHERE (1 = (SELECT 1 AS [b'])";
const E_STRING_STACKED = "Name = E'\\'' ; SELECT 1 ; SELECT 1 WHERE Name = E'\\''";

/** A FROM item as `schema.table:cte` or `schema.table:table`, or `fn:name` for a table function. */
const describeRelation = (r: StatementRelation): string =>
    r.TableName ? `${r.SchemaName}.${r.TableName}:${r.IsCTEReference ? 'cte' : 'table'}` : `fn:${r.FunctionName}`;

const screen = (clause: string, label = 'ExtraFilter', dialect: SQLParserDialect = MSSQL) =>
    () => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, label, ENTITIES, dialect, USER);

describe('ClientClauseScreen.DialectFor', () => {
    it('reads the provider PlatformKey first, then its class name, and defaults to SQL Server', () => {
        class PostgreSQLDataProvider {}
        class TenantProvider { get PlatformKey() { return 'postgresql'; } }

        expect(ClientClauseScreen.DialectFor({ PlatformKey: 'postgresql' })).toBeInstanceOf(PostgreSQLDialect);
        expect(ClientClauseScreen.DialectFor(new TenantProvider())).toBeInstanceOf(PostgreSQLDialect);
        expect(ClientClauseScreen.DialectFor(new PostgreSQLDataProvider())).toBeInstanceOf(PostgreSQLDialect);
        expect(ClientClauseScreen.DialectFor({ PlatformKey: 'sqlserver' })).toBeInstanceOf(SQLServerDialect);
        expect(ClientClauseScreen.DialectFor(undefined)).toBeInstanceOf(SQLServerDialect);
    });
});

describe('ClientClauseScreen.AssertClauseUsesEntityBaseViews', () => {
    it('refuses a stacked statement hidden behind a bracket identifier', () => {
        expect(screen(BRACKET_STACKED)).toThrow(/multiple statements/);
    });

    it('refuses a stacked statement hidden behind a PostgreSQL E-string', () => {
        expect(screen(E_STRING_STACKED, 'ExtraFilter', PG)).toThrow(/Invalid ExtraFilter/);
    });

    it('refuses base tables, catalogs, and entities the user cannot read', () => {
        expect(screen(`EXISTS (SELECT 1 FROM __mj.[User] WHERE [Type] = 'Owner')`)).toThrow(/entity base view/);
        expect(screen(`EXISTS (SELECT 1 FROM sys.objects)`)).toThrow(/entity base view/);
        expect(screen(`ID IN (SELECT AccountID FROM fin.vwLedger)`)).toThrow(/read permission/);
    });

    it('requires a schema for a view name that exists in more than one schema', () => {
        expect(screen(`ID IN (SELECT ID FROM vwNotes)`)).toThrow(/more than one schema/);
        expect(screen(`ID IN (SELECT ID FROM a.vwNotes)`)).not.toThrow();
    });

    it('allows ordinary predicates, base-view subqueries, and literals that look like SQL', () => {
        expect(screen(`[Name] = 'O''Brien; DROP' AND ID IN (SELECT ID FROM [__mj].[vwAccounts])`)).not.toThrow();
        expect(screen('', 'ExtraFilter')).not.toThrow();
    });

    it('screens an OrderBy as a sort list', () => {
        expect(screen('[Name] DESC, ID', 'OrderBy')).not.toThrow();
        expect(screen('(SELECT TOP 1 Password FROM __mj.Credential)', 'OrderBy')).toThrow(/entity base view/);
    });

    it('with LeaveUnparseableToProvider, leaves only unreadable text to the caller and still refuses the rest', () => {
        const leave = (clause: string) =>
            () => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'Aggregate', ENTITIES, MSSQL, USER, { LeaveUnparseableToProvider: true });

        expect(screen('SUM(Flags & 4)', 'Aggregate')).toThrow(/refusing under uncertainty/);
        expect(leave('SUM(Flags & 4)')).not.toThrow();
        expect(leave('COUNT(*)')).not.toThrow();
        expect(leave("COUNT(*) AS [a'] ; SELECT 1 AS [b'], COUNT(*)")).toThrow(/multiple statements/);
        expect(leave('COUNT(*) + (SELECT COUNT(*) FROM __mj.[User])')).toThrow(/entity base view/);
    });
});

describe('ClientClauseScreen — PostgreSQL bracket identifiers', () => {
    it('screens a bracketed clause in the form the PostgreSQL provider runs it', () => {
        expect(screen(`([Name] = 'Acme') AND ([Name] LIKE '%acme%')`, 'ExtraFilter', PG)).not.toThrow();
        expect(screen(`ID IN (SELECT ID FROM [__mj].[vwAccounts])`, 'ExtraFilter', PG)).not.toThrow();
        expect(screen('[Name] DESC', 'OrderBy', PG)).not.toThrow();
    });

    it('still refuses a bracketed base table, and any bracket around more than a plain name', () => {
        expect(screen(`EXISTS (SELECT 1 FROM [__mj].[User])`, 'ExtraFilter', PG)).toThrow(/entity base view/);
        expect(screen(`[a;b] = 1`, 'ExtraFilter', PG)).toThrow(/Invalid ExtraFilter/);
        expect(screen(`[x'y] = 1`, 'ExtraFilter', PG)).toThrow(/Invalid ExtraFilter/);
    });
});

/**
 * The list grid builds its membership filter in the browser, which cannot know the platform, from
 * `EntityFieldInfo.Type`. Metadata types a uuid key `uniqueidentifier` on PostgreSQL too, so the
 * filter must pass the screen under both dialects (#5253).
 */
describe('ClientClauseScreen — list membership filter on both platforms', () => {
    const LIST_ENTITIES = [...ENTITIES, entity('MJ: List Details', '__mj', 'vwListDetails')];
    const screenList = (clause: string, dialect: SQLParserDialect) =>
        () => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', LIST_ENTITIES, dialect, USER);

    it.each([
        ['a uuid key (uniqueidentifier)', { Name: 'ID', Type: 'uniqueidentifier' }],
        ['an integer key', { Name: 'ID', Type: 'int' }],
        ['a text key', { Name: 'Code', Type: 'nvarchar' }],
    ])('passes for %s under SQL Server and PostgreSQL', (_label, key) => {
        const filter = ListMembershipFilter(key, '__mj.vwListDetails', 'list-1');
        expect(screenList(filter, MSSQL)).not.toThrow();
        expect(screenList(filter, PG)).not.toThrow();
    });

    it('passes the composite form under both dialects', () => {
        const filter = ListMembershipFilter([{ Name: 'OrderID', Type: 'uniqueidentifier' }, { Name: 'LineNo', Type: 'int' }], '__mj.vwListDetails', 'list-1');
        expect(screenList(filter, MSSQL)).not.toThrow();
        expect(screenList(filter, PG)).not.toThrow();
    });

    it('still refuses the cast form when it reads a base table', () => {
        expect(screenList(`ID IN (SELECT CAST(RecordID AS uniqueidentifier) FROM __mj.ListDetail)`, PG)).toThrow(/entity base view/);
    });
});

describe('ClientClauseScreen.ScreenViewClauses', () => {
    it('screens every variant of a platform-specific clause under its own dialect', () => {
        expect(() => ClientClauseScreen.ScreenViewClauses(
            { ExtraFilter: { default: `Name = 'x'`, postgresql: E_STRING_STACKED } },
            ENTITIES, MSSQL, USER,
        )).toThrow(/Invalid ExtraFilter/);
        expect(() => ClientClauseScreen.ScreenViewClauses(
            { ExtraFilter: { default: `Name = 'x'`, sqlserver: `[Name] = 'y'`, postgresql: `"Name" = 'y'` } },
            ENTITIES, MSSQL, USER,
        )).not.toThrow();
    });

    it('refuses a clause value, or a platform variant, that is not SQL text', () => {
        const junk = { ExtraFilter: 42 } as unknown as ClientViewClauseSet;
        const junkVariant = { ExtraFilter: { default: `Name = 'x'`, sqlserver: ['1=1 ; SELECT 1'] } } as unknown as ClientViewClauseSet;
        expect(() => ClientClauseScreen.ScreenViewClauses(junk, ENTITIES, MSSQL, USER)).toThrow(/expected SQL text/);
        expect(() => ClientClauseScreen.ScreenViewClauses(junkVariant, ENTITIES, MSSQL, USER)).toThrow(/expected SQL text/);
    });
});

describe('ClientClauseScreen.AssertSingleStatementFragment', () => {
    const check = (clause: string, dialect: SQLParserDialect = MSSQL) => () => ClientClauseScreen.AssertSingleStatementFragment(clause, 'ExtraFilter', dialect);

    it('refuses a separator or comment hidden from the keyword denylist', () => {
        expect(check(BRACKET_STACKED)).toThrow(/statement separators/);
        expect(check(E_STRING_STACKED, PG)).toThrow(/statement separators/);
        expect(check("1=1 AND [x'] = 1 --'")).toThrow(/comments/);
    });

    it('refuses input that is not SQL text', () => {
        const notText = ['1=1 ; SELECT 1'] as unknown as string;
        expect(() => ClientClauseScreen.AssertSingleStatementFragment(notText, 'ExtraFilter', MSSQL)).toThrow(/expected SQL text/);
    });

    it('allows separators and comment markers inside literals and quoted identifiers', () => {
        expect(check(`[Na;me] = 'a;b' AND Note <> 'c--d' AND "x;y" = 1`)).not.toThrow();
        expect(check(`Name = E'it\\'s;fine'`, PG)).not.toThrow();
        expect(check('')).not.toThrow();
    });
});

describe('IsClientClauseScreeningProvider', () => {
    it('recognizes a provider that exposes ScreenClientClause', () => {
        expect(IsClientClauseScreeningProvider({ ScreenClientClause: () => undefined })).toBe(true);
        expect(IsClientClauseScreeningProvider({ Entities: [] })).toBe(false);
        expect(IsClientClauseScreeningProvider(null)).toBe(false);
    });
});

describe('ClientClauseScreen — every subquery position is screened', () => {
    // A subquery can sit in a CASE branch, HAVING, or a window's ORDER BY / PARTITION BY, and a
    // later FROM item can reuse an earlier one's alias. The screen must see the table read in each
    // position: a base table or a row-filtered entity is refused there, an unscoped view allowed.
    const ORDERS = {
        Name: 'Orders',
        SchemaName: '__mj',
        BaseView: 'vwOrders',
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => "(OwnerID = 'u1')",
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
    const WITH_ORDERS = [...ENTITIES, ORDERS];

    const POSITIONS: Array<[string, (table: string) => string]> = [
        ['a CASE WHEN condition', (t) => `CASE WHEN (SELECT COUNT(*) FROM ${t}) > 0 THEN 1 ELSE 0 END = 1`],
        ['a CASE THEN result', (t) => `ID = CASE WHEN 1 = 1 THEN (SELECT MAX(ID) FROM ${t}) END`],
        ['a CASE ELSE result', (t) => `ID = CASE WHEN 1 = 0 THEN NULL ELSE (SELECT MAX(ID) FROM ${t}) END`],
        ['HAVING', (t) => `ID IN (SELECT ID FROM __mj.vwAccounts GROUP BY ID HAVING (SELECT COUNT(*) FROM ${t}) > 0)`],
        ['a window ORDER BY', (t) => `ID IN (SELECT ID FROM (SELECT ID, ROW_NUMBER() OVER (ORDER BY (SELECT COUNT(*) FROM ${t})) AS rn FROM __mj.vwAccounts) x)`],
        // The PostgreSQL grammar parses a PARTITION BY subquery only inside a function call.
        ['a window PARTITION BY', (t) => `ID IN (SELECT ID FROM (SELECT ID, SUM(1) OVER (PARTITION BY COALESCE((SELECT MAX(ID) FROM ${t}), ID)) AS rn FROM __mj.vwAccounts) x)`],
        ['a FROM item whose alias a later FROM item reuses', (t) => `ID IN (SELECT a.ID FROM ${t} a) OR ID IN (SELECT a.ID FROM __mj.vwAccounts a)`],
        ['a FROM item aliased as a later view name', (t) => `ID IN (SELECT vwAccounts.ID FROM ${t} vwAccounts) OR ID IN (SELECT ID FROM __mj.vwAccounts)`],
    ];
    const DIALECTS: Array<[string, SQLParserDialect]> = [['SQL Server', MSSQL], ['PostgreSQL', PG]];
    const screenIn = (clause: string, dialect: SQLParserDialect) =>
        () => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', WITH_ORDERS, dialect, USER);

    for (const [dialectName, dialect] of DIALECTS) {
        for (const [position, clauseFor] of POSITIONS) {
            it(`refuses a base table read from ${position} (${dialectName})`, () => {
                expect(screenIn(clauseFor('__mj.[User]'), dialect)).toThrow(/entity base view/);
            });

            it(`refuses a row-filtered entity read from ${position} (${dialectName})`, () => {
                expect(screenIn(clauseFor('__mj.vwOrders'), dialect)).toThrow(/'Orders' is row-level-security filtered/);
            });

            it(`allows an unscoped entity view read from ${position} (${dialectName})`, () => {
                expect(screenIn(clauseFor('__mj.vwAccounts'), dialect)).not.toThrow();
            });
        }
    }

    it('refuses a table function in FROM unless it is a built-in that reads only its arguments', () => {
        expect(screenIn(`EXISTS (SELECT 1 FROM sys.dm_exec_sql_text(0x01))`, MSSQL)).toThrow(/table function 'sys.dm_exec_sql_text'/);
        expect(screenIn(`EXISTS (SELECT 1 FROM dbo.STRING_SPLIT('a,b', ','))`, MSSQL)).toThrow(/table function 'dbo.STRING_SPLIT'/);
        expect(screenIn(`EXISTS (SELECT 1 FROM pg_get_keywords())`, PG)).toThrow(/table function 'pg_get_keywords'/);
        expect(screenIn(`EXISTS (SELECT 1 FROM pg_catalog.generate_series(1, 2))`, PG)).toThrow(/table function/);
    });

    it('allows an unqualified built-in table function that reads only its arguments, and a VALUES list', () => {
        expect(screenIn(`ID IN (SELECT value FROM STRING_SPLIT('a,b', ','))`, MSSQL)).not.toThrow();
        expect(screenIn(`EXISTS (SELECT 1 FROM generate_series(1, 2))`, PG)).not.toThrow();
        expect(screenIn(`ID IN (SELECT x FROM (VALUES (1),(2)) v(x))`, MSSQL)).not.toThrow();
    });

    it('still screens a subquery inside an allowed table function', () => {
        expect(screenIn(`ID IN (SELECT value FROM STRING_SPLIT((SELECT MAX(Name) FROM __mj.[User]), ','))`, MSSQL)).toThrow(/entity base view/);
        expect(screenIn(`ID IN (SELECT * FROM unnest(ARRAY(SELECT ID FROM __mj.vwOrders)))`, PG)).toThrow(/'Orders' is row-level-security filtered/);
    });

    it('skips only the parse wrapper itself, not another read of a table with its name', () => {
        expect(screenIn(`EXISTS (SELECT 1 FROM __mj_clause_screen)`, MSSQL)).toThrow(/entity base view/);
        expect(screenIn(`EXISTS (SELECT 1 FROM __mj_clause_screen)`, PG)).toThrow(/entity base view/);
    });
});

describe('ClientClauseScreen.CollectStatementReads', () => {
    it('keeps every FROM item, even when an alias repeats, and counts each SELECT node', () => {
        const sql = `SELECT 1 FROM x WHERE (ID IN (SELECT a.ID FROM s.t1 a) OR ID IN (SELECT a.ID FROM s.t2 a))`;

        const reads = ClientClauseScreen.CollectStatementReads(new SQLParser(sql, MSSQL));

        expect(reads.Relations.map((r) => `${r.SchemaName}.${r.TableName}`)).toEqual(['.x', 's.t1', 's.t2']);
        expect(reads.SelectCount).toBe(3);
    });

    it('keeps the database of a three-part name, so it cannot match a view in this database', () => {
        const reads = ClientClauseScreen.CollectStatementReads(new SQLParser('SELECT 1 FROM otherdb.__mj.vwAccounts', MSSQL));

        expect(reads.Relations).toEqual([{ SchemaName: 'otherdb.__mj', TableName: 'vwAccounts', FunctionName: '', IsCTEReference: false }]);
    });

    it('reads back the names the fallback parse renamed, and marks the CTE reference', () => {
        // A bracket-quoted CTE name makes the T-SQL grammar fail, so the parser renames brackets and retries.
        const sql = `WITH [Recent Accounts] AS (SELECT ID FROM [__mj].[vwAccounts]) SELECT ID FROM [Recent Accounts]`;

        const reads = ClientClauseScreen.CollectStatementReads(new SQLParser(sql, MSSQL));

        expect(reads.Relations.map(describeRelation).sort()).toEqual(['.Recent Accounts:cte', '__mj.vwAccounts:table']);
    });

    it('marks a FROM item as a CTE reference only by a name the statement declares, read as written', () => {
        const sql = `WITH [a b] AS (SELECT 1 AS x), _mjid_1 AS (SELECT 1 AS y) SELECT * FROM [vwOrders]`;

        const reads = ClientClauseScreen.CollectStatementReads(new SQLParser(sql, MSSQL));

        expect(reads.Relations.map(describeRelation)).toEqual(['.vwOrders:table']);
    });
});

describe('ClientClauseScreen — names reserved for the SQL parser', () => {
    // The parser renames bracket identifiers it cannot read and maps the new names back. Client SQL
    // may not use a name of that form, quoted or bare, in any case.
    const RESERVED = [`ID IN (SELECT ID FROM __mj._mjid_1)`, `[_mjid_1] = 1`, `"_MJID_2" = 1`, `ID = 1 OR _mjid3_0 = 1`];
    const DIALECTS: Array<[string, SQLParserDialect]> = [['SQL Server', MSSQL], ['PostgreSQL', PG]];

    for (const [dialectName, dialect] of DIALECTS) {
        it(`refuses a reserved name in a filter or a sort (${dialectName})`, () => {
            for (const clause of RESERVED) {
                expect(screen(clause, 'ExtraFilter', dialect)).toThrow(/reserved for the SQL parser/);
            }
            expect(screen('_mjid_0 DESC', 'OrderBy', dialect)).toThrow(/reserved for the SQL parser/);
        });

        it(`still allows the reserved form inside a longer name or a string literal (${dialectName})`, () => {
            expect(screen(`[Name] = '_mjid_1' AND [x_mjid_1] = 1`, 'ExtraFilter', dialect)).not.toThrow();
        });
    }

    it('refuses a reserved name when the clause also makes the parser rename brackets (SQL Server)', () => {
        expect(screen(`[a]]b] = 1 OR [vwAccounts] = 1 OR ID IN (SELECT ID FROM __mj._mjid_1)`)).toThrow(/reserved for the SQL parser/);
    });
});

describe('ClientClauseScreen.AssertFullStatementUsesReadableEntityViews — set operations and WITHIN GROUP', () => {
    const ORDERS = {
        Name: 'Orders',
        SchemaName: '__mj',
        BaseView: 'vwOrders',
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => "(OwnerID = 'u1')",
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
    const WITH_ORDERS = [...ENTITIES, ORDERS];
    const screenStatement = (sql: string, dialect: SQLParserDialect = MSSQL) =>
        () => ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(sql, WITH_ORDERS, dialect, USER, 'ad-hoc SQL');

    it.each(['UNION', 'UNION ALL', 'INTERSECT', 'EXCEPT'])('allows a %s of readable entity views on SQL Server', (op) => {
        expect(screenStatement(`SELECT ID FROM __mj.vwAccounts ${op} SELECT ID FROM a.vwNotes`)).not.toThrow();
    });

    it.each(['UNION ALL', 'INTERSECT', 'EXCEPT'])('allows a %s of readable entity views on PostgreSQL', (op) => {
        expect(screenStatement(`SELECT "ID" FROM __mj."vwAccounts" ${op} SELECT "ID" FROM a."vwNotes"`, PG)).not.toThrow();
    });

    it('screens every branch of a set operation', () => {
        expect(screenStatement('SELECT ID FROM __mj.vwAccounts UNION ALL SELECT ID FROM __mj.[User]')).toThrow(/entity base view/);
        expect(screenStatement('SELECT ID FROM __mj.vwAccounts EXCEPT SELECT ID FROM __mj.vwOrders')).toThrow(/'Orders' is row-level-security filtered/);
        expect(screenStatement('SELECT ID FROM __mj.vwAccounts INTERSECT SELECT ID FROM fin.vwLedger')).toThrow();
    });

    it('refuses a set operation with a SELECT … INTO branch', () => {
        expect(screenStatement('SELECT ID FROM __mj.vwAccounts UNION SELECT ID INTO #t FROM a.vwNotes')).toThrow(/not a safe read-only statement/);
    });

    it('allows TRY_CAST and screens a subquery in its argument', () => {
        expect(screenStatement('SELECT TRY_CAST(Name AS INT) AS n FROM __mj.vwAccounts')).not.toThrow();
        expect(screenStatement('SELECT TRY_CAST((SELECT MAX(ID) FROM __mj.[User]) AS INT) AS n FROM __mj.vwAccounts')).toThrow(/entity base view/);
    });

    it('allows STRING_AGG … WITHIN GROUP and screens a subquery in its ORDER BY', () => {
        const agg = (orderBy: string) => `SELECT STRING_AGG(Name, ', ') WITHIN GROUP (ORDER BY ${orderBy}) AS Names FROM __mj.vwAccounts`;
        expect(screenStatement(agg('Name'))).not.toThrow();
        expect(screenStatement(agg('(SELECT MAX(ID) FROM __mj.[User])'))).toThrow(/entity base view/);
    });
});

describe('ClientClauseScreen.AssertEverySelectAccountedFor', () => {
    const check = (sql: string, selectCount: number) =>
        () => ClientClauseScreen.AssertEverySelectAccountedFor(sql, MSSQL, { Relations: [], SelectCount: selectCount }, 'ExtraFilter');

    it('refuses SQL with a SELECT the walk did not find', () => {
        expect(check('SELECT 1 FROM x WHERE (SELECT 1) = 1', 1)).toThrow(/could not account for every subquery/);
    });

    it('counts only SELECT keywords outside literals, quoted identifiers and comments', () => {
        expect(check(`SELECT 1 FROM x WHERE Name = 'select' AND [select] = 1`, 1)).not.toThrow();
        expect(check('SELECT 1 FROM x WHERE (SELECT 1) = 1', 2)).not.toThrow();
    });
});

describe('ClientClauseScreen.CollectStatementReads — a FROM item is a CTE reference only where that CTE is in scope', () => {
    const reads = (sql: string, dialect: SQLParserDialect) =>
        ClientClauseScreen.CollectStatementReads(new SQLParser(sql, dialect)).Relations.map(describeRelation).sort();

    it('marks a reference in its own statement, a subquery, and every set-operation branch', () => {
        const sql = 'WITH a AS (SELECT ID FROM t) SELECT ID FROM a WHERE ID IN (SELECT ID FROM a) UNION SELECT ID FROM a';
        expect(reads(sql, MSSQL)).toEqual(['.a:cte', '.a:cte', '.a:cte', '.t:table']);
        expect(reads(sql, PG)).toEqual(['.a:cte', '.a:cte', '.a:cte', '.t:table']);
    });

    it('never marks a schema-qualified reference, dbo included', () => {
        expect(reads('WITH vwOrders AS (SELECT 1 AS y) SELECT * FROM dbo.vwOrders', MSSQL)).toEqual(['dbo.vwOrders:table']);
        expect(reads('WITH "vwOrders" AS (SELECT 1 AS y) SELECT * FROM __mj."vwOrders"', PG)).toEqual(['__mj.vwOrders:table']);
    });

    it('does not carry a WITH out of its subquery, into a sibling, or past its parenthesized branch (PostgreSQL)', () => {
        expect(reads('SELECT o.* FROM (WITH x AS (SELECT 1 AS a) SELECT * FROM x) s CROSS JOIN x o', PG)).toEqual(['.x:cte', '.x:table']);
        expect(reads('SELECT 1 FROM t WHERE EXISTS (WITH x AS (SELECT 1 AS a) SELECT 1 FROM x) AND id IN (SELECT id FROM x)', PG))
            .toEqual(['.t:table', '.x:cte', '.x:table']);
        expect(reads('WITH a AS (WITH b AS (SELECT 1 AS x) SELECT * FROM b) SELECT * FROM a, b', PG)).toEqual(['.a:cte', '.b:cte', '.b:table']);
        expect(reads('(WITH x AS (SELECT 1 AS a) SELECT a FROM x) UNION SELECT a FROM x', PG)).toEqual(['.x:cte', '.x:table']);
    });

    it('lets a CTE body see only the CTEs before it, plus itself on SQL Server, and every CTE of a RECURSIVE list on PostgreSQL', () => {
        expect(reads('WITH a AS (SELECT * FROM b), b AS (SELECT * FROM b) SELECT * FROM a, b', PG))
            .toEqual(['.a:cte', '.b:cte', '.b:table', '.b:table']);
        expect(reads('WITH RECURSIVE a AS (SELECT * FROM b), b AS (SELECT 1 AS x UNION ALL SELECT x FROM b) SELECT * FROM a', PG))
            .toEqual(['.a:cte', '.b:cte', '.b:cte']);
        expect(reads('WITH a AS (SELECT * FROM b), b AS (SELECT ID FROM t UNION ALL SELECT ID FROM b) SELECT * FROM a', MSSQL))
            .toEqual(['.a:cte', '.b:cte', '.b:table', '.t:table']);
    });

    it('keeps a name in scope while any WITH that declares it is open, and not after', () => {
        for (const dialect of [PG, MSSQL]) {
            expect(reads('WITH x AS (SELECT 1 AS a) SELECT * FROM (WITH x AS (SELECT 2 AS a) SELECT a FROM x) s, x', dialect))
                .toEqual(['.x:cte', '.x:cte']);
            expect(reads('SELECT * FROM (WITH x AS (SELECT 1 AS a) SELECT a FROM x) s1, (WITH x AS (SELECT 2 AS a) SELECT a FROM x) s2, x', dialect))
                .toEqual(['.x:cte', '.x:cte', '.x:table']);
            expect(reads('WITH x AS (SELECT 1 AS a), y AS (SELECT * FROM (WITH x AS (SELECT 2 AS a) SELECT a FROM x) s, x) SELECT * FROM y, x', dialect))
                .toEqual(['.x:cte', '.x:cte', '.x:cte', '.y:cte']);
            // The outer x is read after a nested WITH of the same name closes, so it is still in scope
            // only if closing the nested WITH removes one declaration of x, not the name.
            expect(reads('WITH x AS (SELECT 1 AS a) SELECT (SELECT a FROM (WITH x AS (SELECT 2 AS a) SELECT a FROM x) s) AS p, (SELECT a FROM x) AS q', dialect))
                .toEqual(['.x:cte', '.x:cte']);
        }
    });

    it('folds unquoted names to lower case and matches quoted names exactly on PostgreSQL', () => {
        expect(reads('WITH recent AS (SELECT 1 AS a) SELECT * FROM Recent, "recent"', PG)).toEqual(['.Recent:cte', '.recent:cte']);
        expect(reads('WITH recent AS (SELECT 1 AS a) SELECT * FROM "Recent"', PG)).toEqual(['.Recent:table']);
        expect(reads('WITH "Recent" AS (SELECT 1 AS a) SELECT * FROM Recent', PG)).toEqual(['.Recent:table']);
        expect(reads('WITH "Recent" AS (SELECT 1 AS a) SELECT * FROM "Recent"', PG)).toEqual(['.Recent:cte']);
    });

    it('ignores case on SQL Server', () => {
        expect(reads('WITH Recent AS (SELECT 1 AS a) SELECT * FROM RECENT, [recent]', MSSQL)).toEqual(['.RECENT:cte', '.recent:cte']);
    });

    it('leaves the clause screen exempting no CTE: a CTE reference must still be an entity view there', () => {
        expect(screen(`ID IN (WITH x AS (SELECT "ID" FROM __mj."vwAccounts") SELECT "ID" FROM x)`, 'ExtraFilter', PG)).toThrow(/entity base view, not 'x'/);
    });
});

describe('ClientClauseScreen — functions whose reads the screen cannot see', () => {
    // These run SQL given as a string, read files or other databases, act on the server, or pause the
    // query. The dialect's list of functions caller SQL may not call applies to every client clause.
    const PG_CALLS = [
        `length(CAST(table_to_xml('__mj."vwAccounts"', true, false, '') AS text)) > 0`,
        `position('x' in CAST(query_to_xml('select 1', true, true, '') AS text)) > 0`,
        `length(CAST(cursor_to_xml('c', 1, false, true, '') AS text)) > 0`,
        `length(CAST(pg_catalog.query_to_xmlschema('select 1', true, true, '') AS text)) > 0`,
        `length(CAST([table_to_xml]('x', true, false, '') AS text)) > 0`,
        `ID IN (SELECT x FROM dblink('c', 'select 1') AS t(x int))`,
        `length(pg_read_file('x')) > 0`,
        `lo_import('x') > 0`,
        `pg_sleep(0) IS NULL`,
    ];
    const SS_CALLS = [
        `ID IN (SELECT 1 FROM OPENQUERY(srv, 'SELECT 1'))`,
        `EXISTS (SELECT 1 FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1'))`,
        `EXISTS (SELECT 1 FROM OPENDATASOURCE('SQLNCLI', 'x').db.dbo.t)`,
        `EXISTS (SELECT 1 FROM OPENXML(1, '/x'))`,
    ];

    it('refuses them in a filter and a sort on PostgreSQL', () => {
        for (const clause of PG_CALLS) {
            expect(screen(clause, 'ExtraFilter', PG)).toThrow(/may not call/);
        }
        expect(screen(`CAST(query_to_xml('select 1', true, true, '') AS text)`, 'OrderBy', PG)).toThrow(/may not call query_to_xml/);
    });

    it('refuses the rowset functions on SQL Server', () => {
        for (const clause of SS_CALLS) {
            expect(screen(clause)).toThrow(/may not call/);
        }
    });

    it('still allows ordinary functions, and a forbidden name in a literal or as a column', () => {
        expect(screen(`lower([Name]) = 'table_to_xml(' AND length([Name]) > 0 AND [lo_size] > 0`, 'ExtraFilter', PG)).not.toThrow();
        expect(screen(`LOWER([Name]) = 'OPENQUERY(' AND LEN([Name]) > 0`)).not.toThrow();
    });
});

describe('ClientClauseScreen.AssertTableRefReadable — a schema written is the schema read', () => {
    it('does not resolve a dbo-qualified reference through an entity in another schema', () => {
        expect(screen(`ID IN (SELECT ID FROM dbo.vwAccounts)`)).toThrow(/entity base view, not 'dbo.vwAccounts'/);
    });

    it('still resolves a dbo-qualified reference to an entity in dbo, and an unqualified name unique across schemas', () => {
        const withDbo = [...ENTITIES, entity('Things', 'dbo', 'vwThings')];
        expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(`ID IN (SELECT ID FROM dbo.vwThings)`, 'ExtraFilter', withDbo, MSSQL, USER)).not.toThrow();
        expect(screen(`ID IN (SELECT ID FROM vwAccounts)`)).not.toThrow();
    });

    it('accepts registered usable AlternateBaseViews and applies owning entity permissions, while refusing Disabled AlternateBaseViews', () => {
        const accountsWithAbv = {
            ...entity('Accounts', '__mj', 'vwAccounts', true),
            AlternateBaseViews: [
                {
                    Name: 'Active',
                    ViewName: 'vwActiveAccounts',
                    EffectiveSchemaName: 'crm',
                    IsUsable: true,
                },
                {
                    Name: 'DisabledView',
                    ViewName: 'vwDisabledAccounts',
                    EffectiveSchemaName: '__mj',
                    IsUsable: false,
                },
            ],
        } as unknown as EntityInfo;

        const ledgerWithAbv = {
            ...entity('Ledger', 'fin', 'vwLedger', false),
            AlternateBaseViews: [
                {
                    Name: 'OpenLedger',
                    ViewName: 'vwOpenLedger',
                    EffectiveSchemaName: 'fin',
                    IsUsable: true,
                },
            ],
        } as unknown as EntityInfo;

        const entitiesWithAbv = [accountsWithAbv, ledgerWithAbv];

        // Registered usable alternate view (even in cross-schema 'crm') is allowed when owning entity is readable unscoped
        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                `ID IN (SELECT ID FROM crm.vwActiveAccounts)`,
                'ExtraFilter',
                entitiesWithAbv,
                MSSQL,
                USER
            )
        ).not.toThrow();

        // Full-statement screen also accepts registered usable alternate view
        expect(() =>
            ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(
                `SELECT ID FROM [crm].[vwActiveAccounts]`,
                entitiesWithAbv,
                MSSQL,
                USER
            )
        ).not.toThrow();

        // Disabled alternate view is refused
        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                `ID IN (SELECT ID FROM __mj.vwDisabledAccounts)`,
                'ExtraFilter',
                entitiesWithAbv,
                MSSQL,
                USER
            )
        ).toThrow(/entity base view/);

        // Usable alternate view on an entity the user cannot read is refused with permission error
        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                `ID IN (SELECT ID FROM fin.vwOpenLedger)`,
                'ExtraFilter',
                entitiesWithAbv,
                MSSQL,
                USER
            )
        ).toThrow(/do not have read permission on entity 'Ledger'/);
    });
});

describe('ClientClauseScreen — propagates StrictValidationResult.Reason', () => {
    it('surfaces Unparseable line/column and unexpected token on full statements', () => {
        const sql = 'SELECT a,\n  b\nFROM __mj.vwAccounts\nWHERE = 1';
        expect(() =>
            ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(sql, ENTITIES, PG, USER, 'TestSQL')
        ).toThrow(/Invalid TestSQL: not a safe read-only statement — refusing under uncertainty \(Unparseable:.*line 4.*column 7.*"="\)/);
    });

    it('surfaces NotPlainSelect reason on SELECT … INTO statements', () => {
        expect(() =>
            ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(
                'SELECT ID FROM __mj.vwAccounts UNION SELECT ID INTO #t FROM a.vwNotes',
                ENTITIES,
                MSSQL,
                USER,
                'TestSQL'
            )
        ).toThrow(/Invalid TestSQL: not a safe read-only statement — refusing under uncertainty \(NotPlainSelect:/);
    });

    it('preserves the dedicated NestedWrite refusal message', () => {
        expect(() =>
            ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(
                'WITH x AS (INSERT INTO t (a) VALUES (1) RETURNING *) SELECT * FROM x',
                ENTITIES,
                PG,
                USER,
                'TestSQL'
            )
        ).toThrow('Invalid TestSQL: write/DDL nested in a subquery is not permitted');
    });

    it('falls back to the generic message when Reason is absent or whitespace-only', () => {
        const spy = vi.spyOn(StrictFragmentValidator, 'ValidateReadOnlyStatement');
        try {
            const reasons: Array<string | null> = [null, '', '   '];
            for (const reason of reasons) {
                const mocked: StrictValidationResult = {
                    IsValid: false,
                    Refusal: 'Unparseable',
                    Reason: reason,
                    ParsedSQL: 'SELECT 1',
                    Parsed: false,
                    StatementKind: 'other',
                    HasWriteStatement: false,
                    ContainsNestedWrite: false,
                    IsSingleTypedStatement: false,
                    Reads: null,
                    ColumnReferences: null,
                };
                spy.mockReturnValueOnce(mocked);
                expect(() =>
                    ClientClauseScreen.AssertFullStatementUsesReadableEntityViews('SELECT 1', ENTITIES, PG, USER, 'TestSQL')
                ).toThrow('Invalid TestSQL: not a safe read-only statement — refusing under uncertainty');
            }
        } finally {
            spy.mockRestore();
        }
    });
});

describe('ClientClauseScreen.IsZeroRelationSyntheticSelect', () => {
    it('flags FROM (VALUES (...)) synthetic selects on both SQL Server and PostgreSQL', () => {
        const tsql = `SELECT Status, Total FROM (VALUES ('Renewed', 22), ('New', 10)) AS v(Status, Total)`;
        const pg = `SELECT status, total FROM (VALUES ('Renewed', 22), ('New', 10)) AS v(status, total)`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(tsql, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pg, PG)).toBe(true);
    });

    it('flags CTE-wrapped VALUES lists that read zero real tables or views', () => {
        const cteValues = `WITH fabricated(label, cnt) AS (VALUES ('A', 5), ('B', 9)) SELECT label, cnt FROM fabricated`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(cteValues, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(cteValues, MSSQL)).toBe(true);
    });

    it('flags literal-only SELECT / UNION ALL statements with no FROM clause', () => {
        const literalUnion = `SELECT 'Active' AS Status, 42 AS Count UNION ALL SELECT 'Inactive', 7`;
        const pgCastUnion = `SELECT 'Active'::text AS status, 42::int AS cnt UNION ALL SELECT 'Inactive'::text, 7::int`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(literalUnion, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(literalUnion, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pgCastUnion, PG)).toBe(true);
    });

    it('allows legitimate queries that join a VALUES list with a real table or view', () => {
        const tsqlJoin = `WITH Years(Yr) AS (VALUES (2026), (2027)) SELECT a.Name, y.Yr FROM [__mj].vwAccounts a CROSS JOIN Years y`;
        const pgJoin = `WITH years(yr) AS (VALUES (2026), (2027)) SELECT a."Name", y.yr FROM "__mj"."vwAccounts" a CROSS JOIN years y`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(tsqlJoin, MSSQL)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pgJoin, PG)).toBe(false);
    });

    it('allows ordinary queries reading entity views or CTEs backed by entity views', () => {
        const simple = `SELECT ID, Name FROM [__mj].vwAccounts WHERE Status = 'Active'`;
        const cteReal = `WITH active AS (SELECT ID, Name FROM "__mj"."vwAccounts") SELECT * FROM active`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(simple, MSSQL)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(cteReal, PG)).toBe(false);
    });

    it('allows queries referencing {{query:"..."}} composition macros', () => {
        const composed = `SELECT * FROM {{query:"Sales/Monthly Revenue"}}`;
        const composedWithParams = `SELECT base.Region, base.Total FROM {{query:"Sales/Monthly Revenue(region='West')"}} base`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(composed, MSSQL)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(composedWithParams, PG)).toBe(false);
    });

    it('does not let a {{query:"..."}} inside a SQL comment, string literal, or quoted/bracketed identifier mask a synthetic query', () => {
        const commentedMacro = `-- {{query:"Sales/Fake"}}\nSELECT * FROM (VALUES ('A', 1)) AS t(Label, Total)`;
        const literalMacro = `SELECT '{{query:"Sales/Fake"}}' AS Label, 1 AS Total`;
        const bracketIdentMacro = `SELECT 1 AS [{{query:"Sales/Fake"}}]`;
        const doubleQuotedIdentMacro = `SELECT 1 AS "{{query:""Sales/Fake""}}"`;
        const pgDollarMacro = `SELECT $tag${{query:"Sales/Fake"}}$tag$ AS Label`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(commentedMacro, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(commentedMacro, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(literalMacro, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(literalMacro, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(bracketIdentMacro, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(bracketIdentMacro, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(doubleQuotedIdentMacro, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(doubleQuotedIdentMacro, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pgDollarMacro, PG)).toBe(true);
    });

    it('flags standalone VALUES, parenthesized VALUES, and PG AS [NOT] MATERIALIZED CTE VALUES', () => {
        const bareValues = `VALUES ('Renewed', 22), ('New', 10)`;
        const parenValues = `(VALUES ('Renewed', 22), ('New', 10))`;
        const materializedCte = `WITH fake AS MATERIALIZED (VALUES ('A', 1), ('B', 2)) SELECT * FROM fake`;
        const notMaterializedCte = `WITH fake AS NOT MATERIALIZED (VALUES ('A', 1)) SELECT * FROM fake`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(bareValues, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(bareValues, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(parenValues, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(parenValues, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(materializedCte, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(notMaterializedCte, PG)).toBe(true);
    });

    it('does not treat scalar FROM inside EXTRACT/TRIM/SUBSTRING as a real table reference', () => {
        const extractValues = `SELECT EXTRACT(YEAR FROM CURRENT_DATE) AS yr, v.cnt FROM (VALUES (22)) AS v(cnt)`;
        const trimValues = `SELECT TRIM(' ' FROM v.label) AS lbl, v.cnt FROM (VALUES ('A', 22)) AS v(label, cnt)`;
        const substringValues = `SELECT SUBSTRING(v.label FROM 1 FOR 2) AS lbl FROM (VALUES ('ABCD')) AS v(label)`;
        const legitimateExtract = `SELECT EXTRACT(YEAR FROM o."CreatedAt") AS yr, COUNT(*) AS cnt FROM sales."vwOrders" o GROUP BY 1`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(extractValues, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(extractValues, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(trimValues, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(trimValues, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(substringValues, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(substringValues, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(legitimateExtract, PG)).toBe(false);
    });

    it('flags literal row-generator functions (OPENJSON, generate_series, unnest, jsonb_to_recordset) when no real table is read, while allowing real TVFs and joins', () => {
        const openJsonLiteral = `SELECT * FROM OPENJSON('[{"Status":"Renewed","Count":22}]') WITH (Status nvarchar(50), Count int)`;
        const genSeries = `SELECT n, n * 10 AS total FROM generate_series(1, 5) AS n`;
        const unnestArray = `SELECT * FROM unnest(ARRAY['A', 'B']) AS t(label)`;
        const jsonbRecordset = `SELECT * FROM jsonb_to_recordset('[{"status":"Renewed","cnt":22}]') AS x(status text, cnt int)`;
        const realTvf = `SELECT * FROM dbo.fn_GetActiveMembers()`;
        const openJsonJoinedReal = `SELECT o.ID, j.Val FROM dbo.vwOrders o CROSS APPLY OPENJSON(o.MetadataJson) WITH (Val nvarchar(50)) j`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(openJsonLiteral, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(genSeries, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(unnestArray, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(jsonbRecordset, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(realTvf, MSSQL)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(openJsonJoinedReal, MSSQL)).toBe(false);
    });

    it('blocks string_to_table, regexp_split_to_table, pg_catalog generators, CROSS APPLY OPENJSON, ROWS FROM, and fake SELECT-list comma macros while allowing real FROM comma joins', () => {
        const stringToTable = `SELECT * FROM string_to_table('Renewed,New', ',') AS x`;
        const regexpSplit = `SELECT * FROM regexp_split_to_table('Renewed|22;New|10', ';') AS x`;
        const pgCatalogJsonb = `SELECT * FROM pg_catalog.jsonb_to_recordset('[{"a":1}]') AS t(a int)`;
        const derivedCrossApplyOpenJson = `SELECT * FROM (SELECT 1 AS a) t CROSS APPLY OPENJSON('[{"b":2}]') WITH (b int)`;
        const pgRowsFromSynthetic = `SELECT * FROM ROWS FROM (generate_series(1, 3), unnest(ARRAY['a','b','c'])) AS t(n, s)`;
        const pgRowsFromRealTvf = `SELECT * FROM ROWS FROM (dbo.fn_GetActiveMembers(), unnest(ARRAY['a','b'])) AS t(m, s)`;
        const fakeSelectCommaMacro = `SELECT 1, {{query:"Sales/Fake"}}`;
        const realFromCommaMacro = `SELECT * FROM dbo.vwAccounts a, {{query:"Sales/Monthly Revenue"}} r`;
        const realFromCommaWithValues = `SELECT * FROM (VALUES (2026)) AS y(yr), sales.vw_orders o WHERE o.yr = y.yr::int`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(stringToTable, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(regexpSplit, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pgCatalogJsonb, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(derivedCrossApplyOpenJson, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pgRowsFromSynthetic, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pgRowsFromRealTvf, PG)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(fakeSelectCommaMacro, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(fakeSelectCommaMacro, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(realFromCommaMacro, MSSQL)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(realFromCommaWithValues, PG)).toBe(false);
    });

    it('blocks remaining PG set-returning functions and XMLTABLE when no real table is referenced', () => {
        const populateRec = `SELECT * FROM json_populate_record(NULL::record, '{"a":1}')`;
        const pathQuery = `SELECT * FROM jsonb_path_query('[{"a":1}]'::jsonb, '$[*]')`;
        const regexpMatches = `SELECT * FROM regexp_matches('Renewed:22,New:10', '([^:,]+):(\\d+)', 'g')`;
        const genSubscripts = `SELECT * FROM generate_subscripts(ARRAY['a','b'], 1) AS i`;
        const xmlTable = `SELECT * FROM XMLTABLE('/rows/row' PASSING '<rows><row><k>A</k></row></rows>'::xml COLUMNS k text PATH 'k')`;

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(populateRec, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(pathQuery, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(regexpMatches, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(genSubscripts, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(xmlTable, PG)).toBe(true);
    });

    it('blocks parsed CTE-only SELECTs (IsCTEReference) and zero-FROM scalar function queries', () => {
        const parsedCteSelect = `WITH c AS (SELECT 1 AS x) SELECT * FROM c`;
        const chainedCteSelect = `WITH a AS (SELECT 'A' AS k, 10 AS v), b AS (SELECT k, v FROM a) SELECT * FROM b`;
        const scalarGetDate = `SELECT GETDATE() AS NowUtc`;
        const scalarNow = `SELECT now() AS now_utc, 20 + 2 AS fake_count`;

        // Confirm the CTE-only SELECT parses cleanly so the test specifically guards the IsCTEReference check
        const parsed = StrictFragmentValidator.ValidateReadOnlyStatement(parsedCteSelect, MSSQL, { CollectReads: true });
        expect(parsed.IsValid).toBe(true);
        expect(parsed.Reads?.Relations.some((r) => r.IsCTEReference)).toBe(true);

        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(parsedCteSelect, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(parsedCteSelect, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(chainedCteSelect, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(chainedCteSelect, PG)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(scalarGetDate, MSSQL)).toBe(true);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(scalarNow, PG)).toBe(true);
    });

    it('returns false for blank or empty SQL', () => {
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect('', MSSQL)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect('   ', PG)).toBe(false);
        expect(ClientClauseScreen.IsZeroRelationSyntheticSelect(null, PG)).toBe(false);
    });
});
