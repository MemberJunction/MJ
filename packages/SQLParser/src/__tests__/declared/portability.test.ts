import { describe, expect, it } from 'vitest';
import { render, sqlOf } from './helpers.js';

const toPostgres = (sql: string): string => sqlOf(sql, 'sqlserver', 'postgresql');

describe('expressions that mean the same on both platforms', () => {
    it.each([
        "CONCAT(FirstName, ' ', LastName)",
        "CONCAT_WS('-', FirstName, Qty, NULL)",
        'COALESCE(FirstName, LastName)',
        'UPPER(TRIM(FirstName))',
        'LOWER(LTRIM(RTRIM(FirstName)))',
        "REPLACE(FirstName, 'a', 'b')",
        'ABS(Price) + CEILING(Price) * FLOOR(Price) - SIGN(Qty)',
        'Qty + 1',
        'Qty % 2 / 1.5',
        '- Qty',
        'CASE WHEN Qty <> 1 AND Qty != 2 OR Qty >= 3 THEN FirstName ELSE LastName END',
        'CASE Qty WHEN 1 THEN 2 END + 1',
        'NOT (Qty = 1)',
        'FirstName IS NULL',
        'Qty IN (1, 2)',
        'Qty BETWEEN 1 AND 2',
        'EXISTS (SELECT 1 FROM roles WHERE roles.ID = RoleID)',
        'NOT EXISTS (SELECT * FROM roles WHERE roles.ID = RoleID)',
        '(SELECT COUNT(*) FROM roles) + (SELECT SUM(Rank) FROM roles) + (SELECT MAX(Rank) FROM roles)',
        '(SELECT x.n FROM (SELECT Rank AS n FROM roles) x) + 1',
        '(SELECT r.Name FROM roles r JOIN apps a ON a.ID = r.AppID WHERE r.ID = RoleID GROUP BY r.Name)',
    ])('translates %s', sql => {
        expect(render(sql, 'sqlserver', 'postgresql').IsValid).toBe(true);
    });

    it.each([
        ['CAST(Qty AS INT)', 'CAST(e."Qty" AS INTEGER)'],
        ['CAST(Qty AS BIGINT)', 'CAST(e."Qty" AS BIGINT)'],
        ['CAST(Price AS DECIMAL(10, 2))', 'CAST(e."Price" AS DECIMAL(10, 2))'],
        ['CAST(Qty AS NVARCHAR(10))', 'CAST(e."Qty" AS VARCHAR(10))'],
        ['CAST(FirstName AS VARCHAR(MAX))', 'CAST(e."FirstName" AS TEXT)'],
    ])('maps %s', (sql, expected) => {
        expect(toPostgres(sql)).toBe(expected);
    });

    it.each([
        ['"FirstName"::varchar(10)', 'CAST(e.[FirstName] AS NVARCHAR(10))'],
        ['CAST("FirstName" AS text)', 'CAST(e.[FirstName] AS NVARCHAR(MAX))'],
        ['CAST("Qty" AS integer)', 'CAST(e.[Qty] AS INT)'],
    ])('maps %s back to SQL Server', (sql, expected) => {
        expect(sqlOf(sql, 'postgresql', 'sqlserver')).toBe(expected);
    });
});

describe('expressions that cannot be translated', () => {
    it.each([
        ["FirstName + ' ' + LastName", /\+ on a value that is text/],
        ['Qty + FirstName', /text/],
        ["Qty + 'a'", /text/],
        ['UPPER(Price) + 1', /text/],
        ['Qty + COALESCE(FirstName, 1)', /text/],
        ['Qty + CASE WHEN Qty = 1 THEN FirstName END', /text/],
        ['Qty + (SELECT Name FROM roles)', /text/],
        ['Qty + (SELECT x.n FROM (SELECT Name AS n FROM roles) x)', /text/],
        ['Created + 1', /neither text nor a number/],
        ['Created - Created', /neither text nor a number/],
        ['- FirstName', /unary/],
        ['~ Qty', /operator ~/],
        ['Qty || Qty', /operator \|\|/],
        ["FirstName LIKE 'a%'", /LIKE/],
        ['ISNULL(FirstName, LastName)', /ISNULL/],
        ['LEN(FirstName)', /LEN/],
        ['GETDATE()', /GETDATE/],
        ['IIF(Qty = 1, 2, 3)', /IIF/],
        ['CURRENT_TIMESTAMP', /CURRENT_TIMESTAMP/],
        ['LEFT(FirstName, 1)', /LEFT/],
        ['(SELECT AVG(Rank) FROM roles)', /AVG/],
        ["(SELECT STRING_AGG(Name, ',') FROM roles)", /STRING_AGG/],
        ["TRIM(FirstName, 'x')", /TRIM with 2/],
        ["CONCAT(FirstName, IsActive)", /CONCAT of a value/],
        ['CONCAT(FirstName, Price)', /CONCAT of a value/],
        ['CONCAT(FirstName, 1.5)', /CONCAT of a value/],
        ['CAST(Price AS INT)', /CAST to INT of a value/],
        ['CAST(FirstName AS DECIMAL(10, 2))', /CAST to DECIMAL of a value/],
        ['CAST(Price AS NVARCHAR(10))', /CAST to NVARCHAR of a value/],
        ['CAST(Qty AS DECIMAL)', /precision/],
        ['CAST(FirstName AS TEXT)', /CAST to TEXT/],
        ["CONCAT_WS(FirstName, LastName, Role)", /separator that is not a constant/],
        ['CAST(Qty AS UNIQUEIDENTIFIER)', /UNIQUEIDENTIFIER/],
        ['CAST(Created AS DATE)', /CAST to DATE/],
        ['(SELECT Name FROM roles ORDER BY Name)', /ORDER BY/],
        ['(SELECT TOP 5 PERCENT Name FROM roles)', /PERCENT/],
    ])('refuses %s', (sql, reason) => {
        const result = render(sql, 'sqlserver', 'postgresql');
        expect(result).toEqual({ IsValid: false, SQL: null, Reason: expect.stringMatching(reason) });
    });

    it.each([
        ['"IsActive" = true', /TRUE/],
        ['"Qty" IS TRUE', /IS with anything but NULL/],
        ['(SELECT "Name" FROM roles LIMIT 1 OFFSET 2)', /OFFSET/],
        ['CAST("FirstName" AS varchar)', /without a length/],
    ])('refuses %s towards SQL Server', (sql, reason) => {
        expect(render(sql, 'postgresql', 'sqlserver')).toHaveProperty('Reason', expect.stringMatching(reason));
    });

    it('refuses + when a column kind is not known', () => {
        const result = render('Qty + 1', 'sqlserver', 'postgresql', () => null);
        expect(result).toHaveProperty('Reason', expect.stringContaining('unknown type'));
    });

    it('asks for the kind of a subquery column with its table', () => {
        const asked: string[] = [];
        render('(SELECT Rank FROM __mj.roles) + Qty', 'sqlserver', 'postgresql', column => {
            asked.push(`${column.Table?.Schema ?? '-'}.${column.Table?.Table ?? '-'}.${column.Column}`);
            return 'integer';
        });
        expect(asked).toEqual(['__mj.roles.Rank', '-.-.Qty']);
    });

    it('does not ask for column kinds on the same platform', () => {
        const result = render("FirstName + ' ' + LastName", 'sqlserver', 'sqlserver', () => { throw new Error('asked'); });
        expect(result).toEqual({ IsValid: true, Reason: null, SQL: "e.[FirstName] + N' ' + e.[LastName]" });
    });
});
