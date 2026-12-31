import { describe, it, expect } from 'vitest';
import { FindReferencedIdentifiers, PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { CheckAggregateExpression } from '../index.js';

const ss = new SQLServerDialect();
const pg = new PostgreSQLDialect();

const COLUMNS = ['ID', 'Name', 'Status', 'Type', 'Amount', 'Price', 'Quantity', 'Discount', 'StartDate', 'EndDate', '__mj_UpdatedAt', 'Total Amount', 'User'];

describe('CheckAggregateExpression — SQL Server', () => {
    it.each([
        'COUNT(*)',
        'count(*)',
        'COUNT(1)',
        'COUNT(DISTINCT Status)',
        'SUM(Amount)',
        'SUM([Amount])',
        'SUM(amount)',
        'MIN([Total Amount])',
        'MAX(__mj_UpdatedAt)',
        'MAX("Name")',
        'AVG(Price * Quantity)',
        'SUM(Quantity * Price * (1 - Discount/100))',
        "COUNT(CASE WHEN Status = 'Active' THEN 1 END)",
        "SUM(CASE WHEN Type = 'Credit' THEN Amount ELSE -Amount END)",
        "COUNT(CASE WHEN Status IN ('A', 'B') AND Amount BETWEEN 1 AND 5 THEN 1 END)",
        "COUNT(CASE WHEN Status IS NOT NULL AND Name LIKE 'A%' THEN 1 END)",
        'COUNT(CASE WHEN NOT (Amount > 1) THEN 1 END)',
        "COUNT(CASE Status WHEN 'A' THEN 1 END)",
        "COUNT(CASE WHEN Name = 'a;b -- c' THEN 1 END)",
        "COUNT(CASE WHEN Name = 'it''s' THEN 1 END)",
        "MAX(N'abc')",
        'SUM(ISNULL(Amount, 0))',
        'AVG(COALESCE(Amount, 0))',
        'MAX(IIF(Amount > 0, 1, 0))',
        'MAX(LEN(Name))',
        'MIN(YEAR(StartDate))',
        'AVG(DATEDIFF(day, StartDate, EndDate))',
        'MAX(DATEPART(yyyy, StartDate))',
        'AVG(DATEDIFF(day, StartDate, GETDATE()))',
        'SUM(CAST(Amount AS DECIMAL(18,2)))',
        "STRING_AGG(Name, ', ')",
        'STDEV(Amount)',
        'COUNT_BIG(Amount)',
        "MAX(REPLACE(Name, 'a', 'b'))",
        'SUM(1e3)',
        '  SUM(Amount)  ',
    ])('allows %s', (expression) => {
        const check = CheckAggregateExpression(expression, ss, COLUMNS);
        expect(check.IsAllowed).toBe(true);
        expect(check.Reason).toBeNull();
        expect(check.SQL).toEqual(expect.any(String));
    });

    it.each([
        ['', /empty/],
        ['   ', /empty/],
        ["COUNT(*) AS [a'] ; SELECT 1 AS [b'], COUNT(*)", /statement separator/],
        ['COUNT(*); SELECT 1', /statement separator/],
        ['COUNT(*);', /statement separator/],
        ['COUNT(*) -- trailing', /comment/],
        ['SUM(Amount /* x */)', /comment/],
        ["COUNT(CASE WHEN Name LIKE 'C:\\%' THEN 1 END)", /backslash/],
        ['MAX([a\\b])', /backslash/],
        ['SUM(Amount) + 1', /single aggregate function call/],
        ['COUNT(*), MAX(Name)', /single aggregate function call/],
        ['COUNT(*) AS Total', /single aggregate function call/],
        ['SUM(Amount) OVER ()', /single aggregate function call/],
        ['COUNT(*) FROM __mj.vwUsers', /single aggregate function call/],
        ['COUNT(*) + (SELECT COUNT(*) FROM __mj.[User])', /single aggregate function call/],
        ['(COUNT(*))', /single aggregate function call/],
        ['Amount', /single aggregate function call/],
        ['SUM(Amount))', /single aggregate function call/],
        ['ROUND(AVG(Amount), 2)', /ROUND is not an aggregate function/],
        ['MAX((SELECT TOP 1 Name FROM __mj.vwUsers))', /subquery/],
        ['SUM(Secret)', /"Secret".*not a column/],
        ["MAX([a'])", /not a column/],
        ['MAX(@x)', /not a column/],
        ['MAX(vwWidgets.Amount)', /qualified/],
        ['SUM(*)', /could not be parsed/],
        ['SUM(SUM(Amount))', /cannot be nested/],
        ['MAX(CONVERT(INT, Amount))', /CONVERT/],
        ['MAX(dbo.fnSecret(Amount))', /fnSecret/],
        ['MAX(USER_NAME())', /USER_NAME/],
        ['MAX(DATEPART(Secret, StartDate))', /"Secret".*not a column/],
        ['MAX(Amount COLLATE Latin1_General_CS_AS)', /not allow/],
        ['MAX(CAST(Amount AS VARBINARY(8)))', /VARBINARY/],
        ['MAX(@@VERSION)', /could not be parsed/],
    ])('refuses %s', (expression, reason) => {
        const check = CheckAggregateExpression(expression, ss, COLUMNS);
        expect(check.IsAllowed).toBe(false);
        expect(check.Reason).toMatch(reason);
        expect(check.SQL).toBeNull();
    });

    it('refuses a backslash inside a quoted string, where the parser and the database read the string differently', () => {
        // The parser and the database engines read backslashes inside plain string literals differently.
        const check = CheckAggregateExpression("MAX(LEN('\\' + (SELECT 1) + '--'\n))", ss, COLUMNS);
        expect(check).toEqual({ IsAllowed: false, Reason: expect.stringMatching(/backslash/), SQL: null });
    });

    it('matches columns case-insensitively and refuses every name outside the list', () => {
        expect(CheckAggregateExpression('SUM(AMOUNT)', ss, ['amount']).IsAllowed).toBe(true);
        expect(CheckAggregateExpression('SUM(Amount)', ss, []).IsAllowed).toBe(false);
    });

    it('refuses a non-string expression', () => {
        expect(CheckAggregateExpression(undefined as unknown as string, ss, COLUMNS)).toEqual({ IsAllowed: false, Reason: 'it is empty', SQL: null });
    });
});

describe('CheckAggregateExpression — PostgreSQL', () => {
    it.each([
        'COUNT(*)',
        'SUM(Amount)',
        'SUM("Amount")',
        'AVG("Price" * "Quantity")',
        `COUNT(CASE WHEN "Status" = 'Active' THEN 1 END)`,
        `COUNT(CASE WHEN "Status" IN ('a', 'b') AND "Name" IS NOT NULL THEN 1 END)`,
        'SUM(-"Amount")',
        'SUM("Amount"::numeric)',
        'SUM(CAST("Amount" AS numeric))',
        `STRING_AGG("Name", ',')`,
        'SUM(COALESCE("Amount", 0))',
        'MAX(LENGTH("Name"))',
        `AVG(DATE_PART('day', "EndDate"))`,
    ])('allows %s', (expression) => {
        const check = CheckAggregateExpression(expression, pg, COLUMNS);
        expect(check.IsAllowed).toBe(true);
        expect(check.Reason).toBeNull();
        expect(check.SQL).toEqual(expect.any(String));
    });

    it.each([
        ["COUNT(*) + LENGTH(E'\\'') ; SELECT 1 AS x, COUNT(E'\\'')", /statement separator/],
        ['COUNT(*); SELECT 1', /statement separator/],
        ["MAX(E'abc')", /not allow/],
        ['MAX($$abc$$)', /not allow/],
        [`COUNT(*) FILTER (WHERE "Amount" > 0)`, /single aggregate function call/],
        ['SUM("Secret")', /"Secret".*not a column/],
        ['SUM(*)', /"\*".*not a column/],
        [`MAX(pg_read_file('x'))`, /pg_read_file/],
        [`MAX("Name" -> 'a')`, /operator "->"/],
        [`COUNT(CASE WHEN "Name" LIKE 'a!%' ESCAPE '!' THEN 1 END)`, /ESCAPE/],
        ['AVG(EXTRACT(EPOCH FROM ("EndDate" - "StartDate")))', /not allow/],
    ])('refuses %s', (expression, reason) => {
        const check = CheckAggregateExpression(expression, pg, COLUMNS);
        expect(check.IsAllowed).toBe(false);
        expect(check.Reason).toMatch(reason);
        expect(check.SQL).toBeNull();
    });

    it('refuses a backslash inside a quoted string, where the parser and the database read the string differently', () => {
        // The parser and the database engines read backslashes inside plain string literals differently.
        const check = CheckAggregateExpression("MAX(LENGTH('\\' || (SELECT 1) || '--'\n))", pg, COLUMNS);
        expect(check).toEqual({ IsAllowed: false, Reason: expect.stringMatching(/backslash/), SQL: null });
    });
});

describe('CheckAggregateExpression — the SQL to run is rebuilt from the checked parse tree', () => {
    it.each([
        ['COUNT(*)', 'COUNT(*)'],
        ['count(*)', 'COUNT(*)'],
        ['COUNT(DISTINCT Status)', 'COUNT(DISTINCT [Status])'],
        ['sum(amount)', 'SUM([Amount])'],
        ['MIN([Total Amount])', 'MIN([Total Amount])'],
        ['MAX("Name")', 'MAX([Name])'],
        ['MAX(User)', 'MAX([User])'],
        ['SUM(Quantity * Price * (1 - Discount/100))', 'SUM(([Quantity] * [Price]) * (1 - ([Discount] / 100)))'],
        ["COUNT(CASE WHEN Status = 'Active' THEN 1 END)", "COUNT(CASE WHEN [Status] = 'Active' THEN 1 END)"],
        ["SUM(CASE WHEN Type = 'Credit' THEN Amount ELSE -Amount END)", "SUM(CASE WHEN [Type] = 'Credit' THEN [Amount] ELSE - [Amount] END)"],
        ["COUNT(CASE WHEN Status IN ('A', 'B') AND Amount BETWEEN 1 AND 5 THEN 1 END)", "COUNT(CASE WHEN ([Status] IN ('A', 'B')) AND ([Amount] BETWEEN 1 AND 5) THEN 1 END)"],
        ["COUNT(CASE WHEN Status IS NOT NULL AND Name LIKE 'A%' THEN 1 END)", "COUNT(CASE WHEN ([Status] IS NOT NULL) AND ([Name] LIKE 'A%') THEN 1 END)"],
        ['COUNT(CASE WHEN NOT (Amount > 1) THEN 1 END)', 'COUNT(CASE WHEN NOT ([Amount] > 1) THEN 1 END)'],
        ["COUNT(CASE Status WHEN 'A' THEN 1 ELSE 0 END)", "COUNT(CASE [Status] WHEN 'A' THEN 1 ELSE 0 END)"],
        ["COUNT(CASE WHEN Name = 'it''s -- x' THEN 1 END)", "COUNT(CASE WHEN [Name] = 'it''s -- x' THEN 1 END)"],
        ["MAX(N'abc')", "MAX(N'abc')"],
        ['SUM(ISNULL(Amount, 0))', 'SUM(ISNULL([Amount], 0))'],
        ['AVG(DATEDIFF(day, StartDate, GETDATE()))', 'AVG(DATEDIFF(day, [StartDate], GETDATE()))'],
        ['SUM(CAST(Amount AS DECIMAL(18,2)))', 'SUM(CAST([Amount] AS DECIMAL(18, 2)))'],
        ['MAX(CAST(Name AS NVARCHAR(MAX)))', 'MAX(CAST([Name] AS NVARCHAR(MAX)))'],
        ["STRING_AGG(Name, ', ')", "STRING_AGG([Name], ', ')"],
        ['STDEV(Amount)', 'STDEV([Amount])'],
        ['SUM(1.50)', 'SUM(1.50)'],
        ['COUNT(CASE WHEN (NOT (Amount > 1)) IS NULL THEN 1 END)', 'COUNT(CASE WHEN (NOT ([Amount] > 1)) IS NULL THEN 1 END)'],
        // A unary minus over a negative number keeps its space, so the rebuilt SQL never contains `--`.
        ['SUM(- -1)', 'SUM(- -1)'],
    ])('SQL Server: %s runs as %s', (expression, sql) => {
        expect(CheckAggregateExpression(expression, ss, COLUMNS).SQL).toBe(sql);
    });

    it.each([
        ['SUM(Amount)', 'SUM("Amount")'],
        ['MAX(user)', 'MAX("User")'],
        ['SUM("Amount"::numeric)', 'SUM(CAST("Amount" AS NUMERIC))'],
        [`COUNT(CASE WHEN "Status" = 'Active' THEN 1 END)`, `COUNT(CASE WHEN "Status" = 'Active' THEN 1 END)`],
        [`STRING_AGG("Name", ',')`, `STRING_AGG("Name", ',')`],
        [`AVG(DATE_PART('day', "EndDate"))`, `AVG(DATE_PART('day', "EndDate"))`],
        [`COUNT(CASE WHEN (NOT ("Amount" > 1)) IS NULL THEN 1 END)`, `COUNT(CASE WHEN (NOT ("Amount" > 1)) IS NULL THEN 1 END)`],
    ])('PostgreSQL: %s runs as %s', (expression, sql) => {
        expect(CheckAggregateExpression(expression, pg, COLUMNS).SQL).toBe(sql);
    });
});

/** Every BMP letter that has another case form, grouped with the letters it shares a one-character case form with. */
function caseGroups(): string[][] {
    const groupOf = new Map<string, Set<string>>();
    for (let code = 0; code <= 0xffff; code++) {
        if (code >= 0xd800 && code <= 0xdfff) continue;
        const letter = String.fromCharCode(code);
        const forms = [letter.toUpperCase(), letter.toLowerCase()].filter(form => form !== letter);
        if (forms.length === 0) continue;
        const group = groupOf.get(letter) ?? new Set([letter]);
        groupOf.set(letter, group);
        for (const form of forms.filter(f => f.length === 1)) {
            for (const member of groupOf.get(form) ?? [form]) {
                group.add(member);
                groupOf.set(member, group);
            }
        }
    }
    return [...new Set(groupOf.values())].map(group => [...group]);
}

/** A name as UTF-16 code units, so look-alike letters read apart in a failure message. */
function codeUnits(name: string): string {
    return Array.from(name, c => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join(' ');
}

describe('CheckAggregateExpression — column names resolve by the field-security gate\'s rule', () => {
    it.each([
        // U+212A KELVIN SIGN lower-cases to "k", but the field-security gate does not read it as "k".
        ['BankAccount', 'Ban\u212AAccount'],
        // Full Unicode case mapping equates each of these with a letter of the column name.
        ['Μισθός', 'Μισθόσ'],
        ['Dose\u03BCg', 'Dose\u00B5g'],
        ['Ставка', 'С\u1C84авка'],
    ])('does not resolve a look-alike spelling of the column %s', (column, lookAlike) => {
        const refused = { IsAllowed: false, Reason: expect.stringMatching(/not a column/), SQL: null };
        expect(CheckAggregateExpression(`MAX([${lookAlike}])`, ss, [column])).toEqual(refused);
        expect(CheckAggregateExpression(`MAX("${lookAlike}")`, pg, [column])).toEqual(refused);
    });

    it('resolves a column name written in another case', () => {
        expect(CheckAggregateExpression('MAX([BANKACCOUNT])', ss, ['BankAccount']).SQL).toBe('MAX([BankAccount])');
        expect(CheckAggregateExpression('MAX([ΜΙΣΘΌΣ])', ss, ['Μισθός']).SQL).toBe('MAX([Μισθός])');
    });

    it('prefers the exactly spelled column and refuses a reference that fits two columns', () => {
        expect(CheckAggregateExpression('SUM("Name")', pg, ['Name', 'NAME']).SQL).toBe('SUM("Name")');
        expect(CheckAggregateExpression('SUM("name")', pg, ['Name', 'NAME']).Reason).toMatch(/more than one column/);
    });

    it('never resolves a column that the field-security gate would not see in the expression', () => {
        const unseen: string[] = [];
        for (const group of caseGroups()) {
            for (const written of group) {
                for (const letter of group) {
                    for (const [reference, column] of [[`A${written}B`, `A${letter}B`], [`A${written}`, `A${letter}`]]) {
                        for (const [dialect, expression] of [[ss, `MAX([${reference}])`], [pg, `MAX("${reference}")`]] as const) {
                            const allowed = CheckAggregateExpression(expression, dialect, [column]).IsAllowed;
                            if (allowed && FindReferencedIdentifiers(expression, [column]).length === 0) {
                                unseen.push(`${dialect.PlatformKey}: ${codeUnits(reference)} resolved to ${codeUnits(column)}`);
                            }
                        }
                    }
                }
            }
        }
        expect(unseen).toEqual([]);
    });
});

describe('CheckAggregateExpression — CONCAT_WS and AND/OR grouping', () => {
    it('allows CONCAT_WS inside an aggregate', () => {
        expect(CheckAggregateExpression("MAX(CONCAT_WS(' ', Name, Status))", ss, COLUMNS).SQL).toBe("MAX(CONCAT_WS(' ', [Name], [Status]))");
    });

    // The parser nests `a AND b OR c` as `a AND (b OR c)`; the database must group it itself.
    it.each([ss, pg])('does not add parentheses the author did not write ($PlatformKey)', (dialect) => {
        const quote = (name: string) => dialect.QuoteIdentifier(name);
        const sql = CheckAggregateExpression('COUNT(CASE WHEN Status AND Type OR Name THEN 1 END)', dialect, COLUMNS).SQL;
        expect(sql).toBe(`COUNT(CASE WHEN ${quote('Status')} AND ${quote('Type')} OR ${quote('Name')} THEN 1 END)`);
    });

    it('keeps the parentheses the author did write', () => {
        const sql = CheckAggregateExpression('COUNT(CASE WHEN Status AND (Type OR Name) THEN 1 END)', ss, COLUMNS).SQL;
        expect(sql).toBe('COUNT(CASE WHEN [Status] AND ([Type] OR [Name]) THEN 1 END)');
    });
});
