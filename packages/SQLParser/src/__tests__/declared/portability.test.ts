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
        'ABS(Price) + CEILING(Price) * FLOOR(Price) - SIGN(Qty)',
        'Qty + 1',
        'Qty % 2 / 3',
        'Qty * (-1)',
        '2147483647 / 2',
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
        '(SELECT r.Name FROM roles r JOIN apps a ON a.ID = r.AppID WHERE r.ID = RoleID)',
        '(SELECT COUNT(DISTINCT Rank) FROM roles GROUP BY Rank)',
        '(SELECT Rank FROM roles UNION SELECT Rank FROM roles)',
        '(SELECT Name FROM roles UNION ALL SELECT Name FROM roles)',
    ])('translates %s', sql => {
        expect(render(sql, 'sqlserver', 'postgresql').IsValid).toBe(true);
    });

    it.each([
        ['CAST(Qty AS INT)', 'CAST(e."Qty" AS INTEGER)'],
        ['CAST(Qty AS BIGINT)', 'CAST(e."Qty" AS BIGINT)'],
        ['CAST(Price AS DECIMAL(10, 2))', 'CAST(e."Price" AS DECIMAL(10, 2))'],
        ['CAST(Qty AS NVARCHAR(20))', 'CAST(e."Qty" AS VARCHAR(20))'],
        ['CAST(FirstName AS NVARCHAR(10))', 'CAST(e."FirstName" AS VARCHAR(10))'],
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

describe('text that may be compared with empty', () => {
    it.each([
        "TRIM(FirstName) = ''",
        "'' <> UPPER(LTRIM(FirstName))",
        "NULLIF(TRIM(FirstName), '')",
        "NULLIF(CONCAT_WS(' - ', NULLIF(TRIM(FirstName), ''), NULLIF(TRIM(LastName), '')), '')",
        "NULLIF(CONCAT(TRIM(FirstName), TRIM(LastName)), '')",
        "COALESCE(NULLIF(TRIM(FirstName), ''), 'none') <> ''",
        "CASE WHEN Qty = 1 THEN 'a' ELSE TRIM(FirstName) END = ''",
        "CASE TRIM(FirstName) WHEN '' THEN 1 END",
        "TRIM(FirstName) IN ('')",
        "EXISTS (SELECT 1 FROM (SELECT TRIM(Name) AS n FROM roles) x WHERE x.n = '')",
    ])('translates %s', sql => {
        expect(render(sql, 'sqlserver', 'postgresql')).toMatchObject({ IsValid: true });
    });

    it.each([
        "FirstName = ''",
        "NULLIF(FirstName, '')",
        "' ' = TRIM(FirstName)",
        "TRIM(FirstName) > ''",
        "FirstName = 'x'",
        'FirstName = LastName',
        "FirstName IN ('x', 'y')",
        "FirstName BETWEEN 'a' AND 'b'",
        "CASE FirstName WHEN 'x' THEN 1 END",
        "COALESCE(TRIM(FirstName), LastName) = ''",
        "CASE WHEN Qty = 1 THEN ' ' ELSE '' END = ''",
        "CONCAT(TRIM(FirstName), ' ') = ''",
        "NULLIF(CONCAT_WS(' ', TRIM(FirstName), TRIM(LastName)), '')",
        "EXISTS (SELECT 1 FROM roles WHERE Name = '')",
    ])('refuses %s', sql => {
        expect(render(sql, 'sqlserver', 'postgresql')).toHaveProperty('Reason', expect.stringMatching(/comparing text/));
    });
});

describe('expressions that cannot be translated', () => {
    it.each([
        ["FirstName + ' ' + LastName", /\+ on a value that is text/],
        ['Qty + FirstName', /text/],
        ["Qty + 'a'", /text/],
        ['UPPER(Price) + 1', /text/],
        ['Qty + COALESCE(FirstName, 1)', /unknown type/],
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
        ["REPLACE(FirstName, 'a', 'b')", /REPLACE/],
        ['Qty / 1.5', /\/ on numbers that are not whole/],
        ['FLOOR(Price) / 2', /\/ on numbers that are not whole/],
        ['CEILING(Qty) / 2', /\/ on numbers that are not whole/],
        ['SIGN(Qty) / 2', /\/ on numbers that are not whole/],
        ['(SELECT SUM(Rank) FROM roles) / 2', /\/ on numbers that are not whole/],
        ['2147483648 / 2', /\/ on numbers that are not whole/],
        ['Qty * -Qty', /\* before a sign/],
        ['Qty % -1', /% before a sign/],
        ['CAST(Qty AS NVARCHAR(10))', /shorter than 20/],
        ["CONCAT(FirstName, COALESCE(FirstName, 1))", /unknown type/],
        ['(SELECT MAX(Name) FROM roles)', /MAX of a value that is text/],
        ['(SELECT MIN(Name) FROM roles)', /MIN of a value that is text/],
        ['(SELECT COUNT(DISTINCT Name) FROM roles)', /DISTINCT of a value that is text/],
        ['(SELECT DISTINCT Name FROM roles)', /DISTINCT of a value that is text/],
        ['(SELECT MAX(Rank) FROM roles GROUP BY Name)', /GROUP BY of a value that is text/],
        ['(SELECT Name FROM roles UNION SELECT Name FROM roles)', /UNION of a value that is text/],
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

describe('conditions, which SQL Server does not have as values', () => {
    it.each([
        '"Qty" > 0',
        '("Qty" > 0)',
        'NOT ("Qty" = 1)',
        '"Qty" IS NULL',
        '"Qty" IN (1, 2)',
        '"Qty" BETWEEN 1 AND 2',
        '"Qty" = 1 OR "Qty" = 2',
        'EXISTS (SELECT 1 FROM roles)',
        'NOT EXISTS (SELECT 1 FROM roles)',
        'CASE WHEN "Qty" = 1 THEN "Qty" > 0 END',
        'CASE WHEN "Qty" = 1 THEN 1 ELSE "Qty" > 0 END',
        'CASE "Qty" > 0 WHEN "Qty" = 1 THEN 1 END',
        'COALESCE("Qty" > 0, "Qty" = 1)',
        '(SELECT COUNT("Rank" > 0) FROM roles)',
        '("Qty" > 0) = ("Qty" > 1)',
        '("Qty" > 0) IS NULL',
        '(SELECT "Rank" > 0 FROM roles)',
        '(SELECT 1 FROM roles GROUP BY "Rank" > 0)',
        '(SELECT x.b FROM (SELECT "Rank" > 0 AS b FROM roles) x)',
    ])('refuses %s', sql => {
        const reason = 'a condition used as a value does not mean the same on sqlserver; add an expression for that platform';
        expect(render(sql, 'postgresql', 'sqlserver')).toMatchObject({ IsValid: false, Reason: reason });
    });

    it.each(['CASE WHEN "IsActive" THEN 1 END', 'CASE WHEN NOT "IsActive" THEN 1 END', 'CASE WHEN "Qty" = 1 AND "IsActive" THEN 1 END', '(SELECT COUNT(*) FROM roles WHERE "IsActive")'])(
        'refuses a value used as a condition: %s', sql => {
            expect(render(sql, 'postgresql', 'sqlserver')).toMatchObject({ IsValid: false, Reason: expect.stringContaining('a value used as a condition') });
        });

    it.each([
        ['CASE WHEN "Qty" > 0 THEN 1 ELSE 0 END', 'CASE WHEN e.[Qty] > 0 THEN 1 ELSE 0 END'],
        ['CASE WHEN "Qty" > 0 AND NOT ("Qty" = 5 OR "Qty" IS NULL) THEN 1 END', 'CASE WHEN e.[Qty] > 0 AND NOT (e.[Qty] = 5 OR e.[Qty] IS NULL) THEN 1 END'],
    ])('keeps %s', (sql, expected) => {
        expect(sqlOf(sql, 'postgresql', 'sqlserver')).toBe(expected);
    });

    it.each([
        '(SELECT COUNT(*) FROM roles r JOIN apps a ON a."ID" = r."AppID" WHERE r."Rank" > 0)',
        '(SELECT COUNT(*) FROM roles GROUP BY "Rank" HAVING COUNT(*) > 1)',
        'CASE WHEN EXISTS (SELECT * FROM roles WHERE "Rank" IN (1, 2)) THEN 1 END',
        'CASE WHEN NOT EXISTS (SELECT 1 FROM roles) THEN 1 END',
        'CASE "Qty" WHEN 1 THEN 2 END',
    ])('keeps conditions where they are conditions: %s', sql => {
        expect(render(sql, 'postgresql', 'sqlserver')).toMatchObject({ IsValid: true });
    });
});
