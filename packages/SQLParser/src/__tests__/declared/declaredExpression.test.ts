import { describe, expect, it } from 'vitest';
import { AnalyzeDeclaredExpression } from '../../index.js';
import { analyze, context, parsed, PLATFORMS, rejected, render, sqlOf } from './helpers.js';

const NAME = "NULLIF(CONCAT_WS(' · ', NULLIF(TRIM(Application), ''), NULLIF(TRIM(Role), '')), '')";

describe('the key example, from one sqlserver entry', () => {
    it('renders for SQL Server with N literals', () => {
        expect(sqlOf(NAME, 'sqlserver')).toBe("NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(e.[Application]), N''), NULLIF(TRIM(e.[Role]), N'')), N'')");
    });

    it('renders for PostgreSQL with no N and quoted names', () => {
        expect(sqlOf(NAME, 'sqlserver', 'postgresql')).toBe(`NULLIF(CONCAT_WS(' · ', NULLIF(TRIM(e."Application"), ''), NULLIF(TRIM(e."Role"), '')), '')`);
    });

    it('reports its columns and no custom function', () => {
        const result = parsed(NAME);
        expect(result.Status).toBe('known');
        expect(result.OuterColumns).toEqual(['Application', 'Role']);
        expect(result.CustomFunctions).toEqual([]);
        expect(result.Tables).toEqual([]);
    });

    it('spells columns as the entity does, and keeps → in a literal', () => {
        expect(sqlOf("CONCAT(application, ' → ', [ROLE])", 'sqlserver')).toBe("CONCAT(e.[Application], N' → ', e.[Role])");
        expect(sqlOf("CONCAT(application, ' → ', ROLE)", 'sqlserver', 'postgresql')).toBe(`CONCAT(e."Application", ' → ', e."Role")`);
    });
});

describe.each(PLATFORMS)('scalar shapes on %s', platform => {
    it.each([
        'CASE WHEN Qty = 1 THEN FirstName ELSE LastName END',
        "CASE Qty WHEN 1 THEN 'a' END",
        'CAST(Qty AS DECIMAL(10, 2))',
        'Qty BETWEEN 1 AND 2',
        'Qty NOT BETWEEN 1 AND 2',
        "Role NOT IN ('a', 'b')",
        'Role IS NOT NULL',
        "Role LIKE 'a%'",
        'NOT (Qty = 1)',
        'NOT Qty = 1',
        '- (Qty + 1)',
        '- -1',
        '1.50 * Qty',
        'Qty - (Qty - 1)',
        'Qty-(Qty-1)',
        '(Qty + 1) * 2',
        '((Qty)) + 1',
        'Qty = 1 AND Qty = 2 OR Qty = 3',
        'CURRENT_TIMESTAMP',
        'CURRENT_USER = FirstName',
        'ABS(Price)',
        "REPLACE(Role, 'a', 'b')",
        'EXISTS (SELECT * FROM roles WHERE roles.ID = RoleID)',
        'NOT EXISTS (SELECT * FROM roles WHERE roles.ID = RoleID)',
        'Role IN (SELECT Name FROM roles UNION ALL SELECT Name FROM apps)',
        '(SELECT MAX(x.n) FROM (SELECT Name AS n FROM roles) x)',
        '(SELECT Name AS n FROM roles ORDER BY n)',
        '(SELECT DISTINCT r.Name FROM roles r LEFT JOIN apps a ON a.ID = r.AppID)',
        '(SELECT r.Name FROM roles r, apps a)',
        '(SELECT COUNT(DISTINCT Rank) FROM roles GROUP BY AppID HAVING COUNT(*) > 1)',
    ])('reads %s', sql => {
        expect(analyze(sql, platform).Status).toBe('known');
    });

    it('keeps the author\'s precedence where the parser nests AND and OR wrongly', () => {
        const quote = (name: string) => (platform === 'sqlserver' ? `e.[${name}]` : `e."${name}"`);
        expect(sqlOf('Qty AND Price OR Role', platform)).toBe(`${quote('Qty')} AND ${quote('Price')} OR ${quote('Role')}`);
    });
});

describe('subqueries', () => {
    const sql = '(SELECT TOP 1 r.Name FROM __mj.roles AS r INNER JOIN __mj.apps a ON a.ID = r.AppID WHERE r.ID = RoleID AND Code = Application)';

    it('reports each table and column read, with its schema', () => {
        const result = parsed(sql);
        expect(result.OuterColumns.sort()).toEqual(['Application', 'RoleID']);
        expect(result.Tables).toEqual([{ Schema: '__mj', Table: 'roles' }, { Schema: '__mj', Table: 'apps' }]);
        expect(result.TableColumns).toEqual(expect.arrayContaining([
            { Schema: '__mj', Table: 'roles', Column: 'Name' },
            { Schema: '__mj', Table: 'roles', Column: 'ID' },
            { Schema: '__mj', Table: 'roles', Column: 'AppID' },
            { Schema: '__mj', Table: 'apps', Column: 'ID' },
            { Schema: '__mj', Table: 'apps', Column: 'Code' },
        ]));
        expect(result.TableColumns).toHaveLength(5);
    });

    it('re-quotes tables, aliases and columns', () => {
        expect(sqlOf(sql, 'sqlserver')).toBe(
            '(SELECT TOP 1 [r].[Name] FROM [__mj].[roles] AS [r] INNER JOIN [__mj].[apps] AS [a] ON [a].[ID] = [r].[AppID] ' +
            'WHERE [r].[ID] = e.[RoleID] AND [a].[Code] = e.[Application])',
        );
    });

    it('writes TOP as LIMIT, and LIMIT as TOP, across platforms', () => {
        expect(sqlOf('(SELECT TOP 1 Name FROM roles)', 'sqlserver', 'postgresql')).toBe('(SELECT "roles"."Name" FROM "roles" LIMIT 1)');
        expect(sqlOf('(SELECT Name FROM __mj.roles LIMIT 1)', 'postgresql', 'sqlserver')).toBe('(SELECT TOP 1 [roles].[Name] FROM [__mj].[roles])');
    });

    it.each([
        ['a table with an alias', '(SELECT MAX(Rank) FROM roles r)', '(SELECT MAX([r].[Rank]) FROM [roles] AS [r])'],
        ['a subquery in FROM', '(SELECT MAX(n) FROM (SELECT Rank AS n FROM roles) x)', '(SELECT MAX([x].[n]) FROM (SELECT [roles].[Rank] AS [n] FROM [roles]) AS [x])'],
        ['a qualified column', '(SELECT MAX(roles.Rank) FROM roles)', '(SELECT MAX([roles].[Rank]) FROM [roles])'],
        ['a sort', '(SELECT TOP 1 Name FROM roles ORDER BY Rank)', '(SELECT TOP 1 [roles].[Name] FROM [roles] ORDER BY [roles].[Rank])'],
        ['a sort after a set operator, which takes only the name', '(SELECT Rank FROM roles UNION SELECT Rank FROM roles ORDER BY Rank)', '(SELECT [roles].[Rank] FROM [roles] UNION SELECT [roles].[Rank] FROM [roles] ORDER BY [Rank])'],
    ])('names the source of a bare column, so it can never be read from the outer row: %s', (_label, sql, expected) => {
        expect(sqlOf(sql, 'sqlserver')).toBe(expected);
    });

    it('keeps TOP (n), PERCENT, LIMIT with OFFSET and NULLS LAST for the same platform', () => {
        expect(sqlOf('(SELECT TOP (1) Name FROM roles)', 'sqlserver')).toBe('(SELECT TOP (1) [roles].[Name] FROM [roles])');
        expect(sqlOf('(SELECT TOP 5 PERCENT Name FROM roles)', 'sqlserver')).toBe('(SELECT TOP 5 PERCENT [roles].[Name] FROM [roles])');
        expect(sqlOf('(SELECT "Name" FROM "roles" ORDER BY "Name" ASC NULLS LAST LIMIT 1 OFFSET 2)', 'postgresql'))
            .toBe('(SELECT "roles"."Name" FROM "roles" ORDER BY "roles"."Name" ASC NULLS LAST LIMIT 1 OFFSET 2)');
    });

    it.each([
        ['FirstName', []],
        [sql, ['r', 'a']],
        ['(SELECT Name FROM __mj.roles)', ['roles']],
        ['(SELECT x.n FROM (SELECT Name AS n FROM roles e) x)', ['e', 'x']],
        ['EXISTS (SELECT 1 FROM apps e WHERE e.ID IN (SELECT ID FROM roles MJRole_RoleID))', ['e', 'MJRole_RoleID']],
        ['(SELECT COUNT(*) FROM roles) + (SELECT COUNT(*) FROM roles)', ['roles']],
    ])('reports the names the FROM items of %s go by', (text, aliases) => {
        expect(parsed(text).Aliases.sort()).toEqual([...aliases].sort());
    });

    it('reports a table it reads no column of', () => {
        expect(parsed('(SELECT COUNT(*) FROM apps)').Tables).toEqual([{ Schema: null, Table: 'apps' }]);
    });

    it('resolves a bare name in the nearest subquery that has it, then outward', () => {
        const result = parsed('(SELECT Name FROM roles WHERE ID IN (SELECT ID FROM apps WHERE Code = FirstName AND AppID = 1))');
        expect(result.TableColumns).toEqual(expect.arrayContaining([
            { Schema: null, Table: 'apps', Column: 'ID' },
            { Schema: null, Table: 'apps', Column: 'Code' },
            { Schema: null, Table: 'roles', Column: 'AppID' },
        ]));
        expect(result.OuterColumns).toEqual(['FirstName']);
    });

    it('qualifies a bare name of an outer subquery\'s table, when no nearer table has its name', () => {
        expect(sqlOf('(SELECT Name FROM apps x WHERE ID IN (SELECT y.ID FROM roles y WHERE Code = 1))', 'sqlserver')).toContain('[x].[Code] = 1');
        expect(sqlOf('(SELECT Name FROM apps x WHERE Code = 1 AND ID IN (SELECT x.ID FROM roles x))', 'sqlserver')).toContain('[x].[Code] = 1');
    });

    it('accepts a qualified name of a table whose columns are not known', () => {
        const result = parsed('(SELECT t.Title FROM dbo.other t WHERE t.ID = 1)');
        expect(result.TableColumns).toContainEqual({ Schema: 'dbo', Table: 'other', Column: 'Title' });
    });

    it('accepts table and schema.table qualifiers of an unaliased table', () => {
        expect(parsed('(SELECT dbo.other.Title FROM dbo.other)').TableColumns).toEqual([{ Schema: 'dbo', Table: 'other', Column: 'Title' }]);
        expect(parsed('(SELECT other.Title FROM dbo.other)').TableColumns).toHaveLength(1);
    });

    it('records what a derived table reads inside it', () => {
        expect(parsed('(SELECT x.n FROM (SELECT Name AS n FROM roles) x)').TableColumns).toEqual([{ Schema: null, Table: 'roles', Column: 'Name' }]);
    });

    it.each([
        ['(SELECT Title FROM dbo.other)', /must be qualified/],
        ['(SELECT Name FROM roles, dbo.other)', /must be qualified: the columns of other/],
        ['(SELECT Name FROM roles, apps)', /ambiguous/],
        ['(SELECT z.Name FROM roles r)', /names no table/],
        ['(SELECT roles.Name FROM roles r)', /names no table/],
        ['(SELECT r.Missing FROM roles r)', /not a column of roles/],
        ['(SELECT x.Missing FROM (SELECT Name FROM roles) x)', /not a column of x/],
        ['(SELECT roles.Name FROM dbo.roles, sales.roles)', /more than one table/],
        ['(SELECT Name FROM apps x WHERE ID IN (SELECT x.ID FROM roles x WHERE Code = 1))', /"Code" belongs to one of several tables named "x"; give each its own alias/],
        ['(SELECT Name FROM app.apps WHERE ID IN (SELECT ID FROM roles Apps WHERE Code = 1))', /several tables named "apps"/],
        ['(SELECT Missing FROM roles)', /not a column/],
        ['Missing', /not a column/],
        ['e.Application', /write outer columns bare/],
        ['(SELECT Name INTO x FROM roles)', /INTO/],
    ])('refuses %s', (sql, reason) => {
        rejected(sql, 'sqlserver', 'refused', reason);
    });

    it('refuses a substituted outer column that a subquery alias would capture', () => {
        const result = render('(SELECT e.Name FROM roles e WHERE e.ID = RoleID)', 'sqlserver');
        expect(result).toEqual({ IsValid: false, SQL: null, Reason: expect.stringContaining('rename the subquery') });
    });
});

describe('PostgreSQL :: casts, which the grammar returns in two shapes', () => {
    it.each([
        ['"FirstName"::varchar(10)', 'e."FirstName"::VARCHAR(10)'],
        ['FirstName::text', 'e."FirstName"::TEXT'],
        ['(SELECT "Name"::text FROM roles)', '(SELECT "roles"."Name"::TEXT FROM "roles")'],
        ['(SELECT "Name"::text AS n FROM roles)', '(SELECT "roles"."Name"::TEXT AS "n" FROM "roles")'],
    ])('reads %s', (sql, expected) => {
        expect(sqlOf(sql, 'postgresql')).toBe(expected);
    });
});

describe('outer column names that differ only in case', () => {
    const withBoth = { ...context('postgresql'), OuterColumns: ['Code', 'CODE'] };

    it('takes the exact spelling', () => {
        expect(AnalyzeDeclaredExpression('"CODE"', withBoth)).toMatchObject({ Status: 'known', OuterColumns: ['CODE'] });
    });

    it('refuses any other spelling', () => {
        expect(AnalyzeDeclaredExpression('code', withBoth)).toEqual({ Status: 'refused', Reason: '"code" matches more than one column' });
    });
});

describe('doubled parentheses', () => {
    it.each([
        ['((Qty)) + 1', '(e.[Qty]) + 1'],
        ['ABS((SELECT MAX(Rank) FROM roles))', 'ABS((SELECT MAX([roles].[Rank]) FROM [roles]))'],
        ['(((SELECT MAX(Rank) FROM roles)))', '(SELECT MAX([roles].[Rank]) FROM [roles])'],
    ])('reads %s', (sql, expected) => {
        expect(sqlOf(sql, 'sqlserver')).toBe(expected);
    });
});

describe('custom functions', () => {
    it.each(PLATFORMS)('reports them and their column arguments on %s', platform => {
        const result = parsed('dbo.fnLabel(Application, 2)', platform);
        expect(result.Status).toBe('custom');
        expect(result.CustomFunctions).toEqual(['dbo.fnLabel']);
        expect(result.OuterColumns).toEqual(['Application']);
    });

    it('renders them for their own platform, keeping quotes', () => {
        expect(sqlOf('[dbo].[fnLabel](Application)', 'sqlserver')).toBe('[dbo].[fnLabel](e.[Application])');
        expect(sqlOf('"My"."Fn"("Application")', 'postgresql')).toBe('"My"."Fn"(e."Application")');
    });

    it.each(['ISNULL(Role, 1)', 'LEN(Role)', 'GETDATE()'])('treats %s as unknown on PostgreSQL only', sql => {
        expect(parsed(sql, 'sqlserver').Status).toBe('known');
        expect(parsed(sql, 'postgresql').Status).toBe('custom');
    });

    it('treats a quoted built-in name as custom', () => {
        expect(parsed('"upper"(Role)', 'postgresql').Status).toBe('custom');
    });

    it('cannot translate them', () => {
        const result = render('dbo.fnLabel(Application)', 'sqlserver', 'postgresql');
        expect(result).toHaveProperty('Reason', expect.stringContaining('dbo.fnLabel'));
    });

    it('reads SQL Server date parts as keywords, not columns', () => {
        expect(sqlOf('DATEDIFF(day, Created, GETDATE())', 'sqlserver')).toBe('DATEDIFF(day, e.[Created], GETDATE())');
    });

    it.each(['DATENAME(month, Created)', 'DATETRUNC(month, Created)', 'DATEDIFF_BIG(month, Created, Created)', 'DATE_BUCKET(month, 1, Created)'])(
        'reads the date part of %s, a function CodeGen does not know, as a keyword too', sql => {
            expect(parsed(sql)).toMatchObject({ Status: 'custom', OuterColumns: ['Created'] });
            expect(sqlOf(sql, 'sqlserver')).toContain('(month, ');
        });

    it.each(['VAR', 'STDEV'])('PostgreSQL has no %s, so there it is a function of the author\'s', name => {
        expect(parsed(`(SELECT ${name}(Rank) FROM roles)`, 'postgresql').Status).toBe('custom');
        expect(parsed(`(SELECT ${name}(Rank) FROM roles)`, 'sqlserver').Status).toBe('known');
    });
});

describe('text that is not one expression', () => {
    it.each([
        ['', /empty/],
        ['   ', /empty/],
        ['SELECT 1', /statement \(SELECT\)/],
        ['WITH x AS (SELECT 1) SELECT 1', /statement/],
        ['SET @a = 1', /statement/],
        ['UPDATE roles SET Name = 1', /UPDATE/],
        ['1 DROP TABLE roles', /DROP/],
        ['(DELETE FROM roles)', /DELETE/],
        ['EXEC xp_cmdshell', /EXEC/],
        ['CREATE TABLE x (a int)', /CREATE/],
        ['Role; DROP TABLE x', /separator/],
        ['Role;', /separator/],
        ['Role -- x', /comment/],
        ['Role /* x */', /comment/],
        ["'abc", /unterminated/],
        ['FirstName, LastName', /several items/],
        ['FirstName AS n', /alias/],
        ['FirstName n', /alias/],
        ['1) FROM roles WHERE (1', /balance|FROM/],
        ['(Role', /balance/],
        ['Role FROM roles', /FROM clause/],
        ['1 WHERE 1 = 1', /WHERE/],
        ['1 UNION SELECT 2', /UNION|SELECT/],
        ['Role ORDER BY 1', /ORDER/],
        ['*', /\*/],
        ['SUM(Qty)', /aggregate SUM/],
        ['COUNT(*)', /aggregate COUNT/],
        ['1 + MAX(Qty)', /aggregate MAX/],
        ['STDEV(Qty)', /aggregate STDEV/],
    ])('refuses %j', (sql, reason) => {
        rejected(sql, 'sqlserver', 'refused', reason);
    });

    it('allows IS DISTINCT FROM, the one top-level FROM', () => {
        expect(analyze('Qty IS DISTINCT FROM 1', 'postgresql').Status).not.toBe('refused');
    });
});

describe('text the parser cannot read exactly', () => {
    it.each([
        ['sqlserver', 'CONCAT({{Application}}, 1)', /markers/],
        ['sqlserver', 'foo bar baz', /parser cannot read/],
        ['sqlserver', 'TRY_CAST(Qty AS INT)', /parser cannot read/],
        ['sqlserver', 'Role COLLATE Latin1_General_CI_AS', /COLLATE/],
        ['sqlserver', 'SUM(Qty) OVER (PARTITION BY Role)', /OVER|aggregate/],
        ['sqlserver', 'CONVERT(NVARCHAR(10), Qty)', /CONVERT/],
        ['sqlserver', "Role.value('(/a)[1]', 'int')", /method/],
        ['sqlserver', 'Role::text', /misread/],
        ['sqlserver', 'IsActive = true', /no TRUE/],
        ['sqlserver', '@v', /misread/],
        ['sqlserver', "'a\\b'", /backslash/],
        ['sqlserver', '(SELECT Name FROM roles WITH (NOLOCK))', /./],
        ['sqlserver', "(SELECT Name FROM roles FOR XML PATH(''))", /./],
        ['sqlserver', '(SELECT x.Name FROM (SELECT * FROM roles) x)', /\*/],
        ['sqlserver', '(SELECT Name FROM db.__mj.roles)', /database/],
        ['sqlserver', '(SELECT Name FROM dbo.fnRoles(1))', /./],
        ['sqlserver', '(SELECT Name FROM roles NATURAL JOIN apps)', /NATURAL/],
        ['sqlserver', 'db.dbo.roles.Name', /./],
        ['sqlserver', '123456789.123456789123', /exactly/],
        ['sqlserver', '(SELECT Name FROM (VALUES (1)) v)', /not a table or a subquery/],
        ['sqlserver', '(SELECT Name FROM roles LIMIT 1, 2)', /LIMIT with two values/],
        ['postgresql', '(SELECT Name FROM roles LIMIT ALL)', /LIMIT that is not a number/],
        ['sqlserver', '(SELECT SQL_CALC_FOUND_ROWS Name FROM roles)', /SELECT options/],
        ['sqlserver', '(SELECT Name FROM roles CROSS APPLY (SELECT 1 a) x)', /CROSS APPLY/],
        ['postgresql', '(SELECT DISTINCT ON (Name) Name FROM roles)', /COLUMNS/],
        ['postgresql', 'CAST(Qty AS timestamp with time zone)', /type suffix/],
        ['postgresql', "Role ~ 'a'", /operator ~/],
        ['postgresql', "Role @> 'a'", /operator @>/],
        ['sqlserver', '(SELECT ARRAY_AGG(Name) FROM roles)', /aggregate ARRAY_AGG/],
        ['sqlserver', 'Qty = ANY(SELECT ID FROM roles)', /exactly/],
        ['postgresql', 'Qty = SOME(SELECT "ID" FROM roles)', /exactly/],
        ['postgresql', '(SELECT TOP (1) Name FROM roles)', /TOP/],
        ['postgresql', "Role AT TIME ZONE 'UTC'", /./],
        ['postgresql', "TRIM(BOTH 'x' FROM Role)", /./],
        ['postgresql', 'count_it(roles.*)', /\*/],
        ['sqlserver', '(SELECT COUNT(r.*) FROM roles r)', /./],
        ['postgresql', 'EXISTS (SELECT to_json(roles) FROM roles)', /whole row/],
        ['postgresql', '(SELECT Name FROM roles CROSS JOIN apps)', /CROSS/],
    ] as const)('on %s: %s', (platform, sql, reason) => {
        const result = analyze(sql, platform);
        expect(result.Status, sql).toBe('unreadable');
        expect(result).toHaveProperty('Reason', expect.stringMatching(reason));
    });

    it('lets an error from the table lookup through', () => {
        const failing = { ...context('sqlserver'), TableColumns: (): string[] => { throw new Error('lookup failed'); } };
        expect(() => AnalyzeDeclaredExpression('(SELECT Name FROM roles)', failing)).toThrow('lookup failed');
    });
});
