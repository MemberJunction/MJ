/**
 * The statement that replaces a computed column, run against a live SQL Server. Set `MJ_TEST_MSSQL_URL`
 * (an mssql connection string) to a scratch database to run it; without it every test here is skipped.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import * as sql from 'mssql';
import type { ColumnChange } from '../Database/declared-columns/computed-columns';
import { SQLServerColumnBlockerSQL, SQLServerColumnChangeSQL } from '../Database/providers/sqlserver/computedColumnChange';

const URL = process.env.MJ_TEST_MSSQL_URL;
const S = '_mj_computed_change_test';
const READER = '_mj_computed_change_reader';
const TARGET = { Schema: S, Table: 'Cat', Column: 'Label' };
const change = (SQL: string): ColumnChange => ({ ...TARGET, Drop: true, Add: { SQL } });
const LOWER = SQLServerColumnChangeSQL(change('LOWER([Name])'));

describe.runIf(Boolean(URL))('replacing a computed column on SQL Server', () => {
    let db: sql.ConnectionPool;
    const run = async (text: string) => (await db.request().batch(text)).recordset ?? [];

    const cleanUp = async (): Promise<void> => {
        await run(`DECLARE @drop nvarchar(max) = N'';
            SELECT @drop += N'DROP ' + CASE type WHEN 'V' THEN N'VIEW' WHEN 'IF' THEN N'FUNCTION' ELSE N'SYNONYM' END + N' ${S}.' + QUOTENAME(name) + N';'
            FROM sys.objects WHERE schema_id = SCHEMA_ID('${S}') AND type IN ('V', 'IF', 'SN') ORDER BY create_date DESC;
            EXEC (@drop);
            DROP TABLE IF EXISTS ${S}.Cat; DROP SCHEMA IF EXISTS ${S}; DROP USER IF EXISTS ${READER};`);
    };

    /** The table's columns, and what every view, function and grant in the schema looks like. */
    const snapshot = async (): Promise<string> => JSON.stringify([
        await run(`SELECT c.name, c.column_id, cc.definition FROM sys.columns c LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
            WHERE c.object_id = OBJECT_ID('${S}.Cat') ORDER BY c.column_id`),
        await others(),
    ]);
    const others = () => run(`SELECT o.name, m.definition,
            (SELECT STRING_AGG(CONCAT(c.column_id, c.name), ',') WITHIN GROUP (ORDER BY c.column_id) FROM sys.columns c WHERE c.object_id = o.object_id) AS columns,
            (SELECT STRING_AGG(CONCAT(p.state_desc, p.permission_name, USER_NAME(p.grantee_principal_id)), ',') FROM sys.database_permissions p WHERE p.class = 1 AND p.major_id = o.object_id) AS grants
        FROM sys.objects o JOIN sys.sql_modules m ON m.object_id = o.object_id WHERE o.schema_id = SCHEMA_ID('${S}') ORDER BY o.name`);

    beforeAll(async () => {
        db = await new sql.ConnectionPool(URL!).connect();
    });

    beforeEach(async () => {
        await cleanUp();
        for (const batch of [
            `CREATE SCHEMA ${S}`,
            `CREATE USER ${READER} WITHOUT LOGIN`,
            `CREATE TABLE ${S}.Cat (ID int NOT NULL PRIMARY KEY, Name nvarchar(50), Label AS (UPPER(Name)), Secret nvarchar(50))`,
            `INSERT ${S}.Cat (ID, Name, Secret) VALUES (1, 'Tom', 'hidden')`,
            `CREATE VIEW ${S}.vwCat AS SELECT c.*, 1 AS extra FROM ${S}.Cat c`,
            `CREATE FUNCTION ${S}.rows() RETURNS TABLE AS RETURN SELECT * FROM ${S}.vwCat`,
            `CREATE SYNONYM ${S}.alias FOR ${S}.vwCat`,
            `CREATE VIEW ${S}.[a cust'om] AS SELECT r.* FROM ${S}.rows() r`,
            `CREATE VIEW ${S}.bySynonym AS SELECT * FROM ${S}.alias`,
            `GRANT SELECT ON ${S}.[a cust'om] TO ${READER}`,
        ]) await run(batch);
    });

    afterAll(async () => {
        await cleanUp();
        await db.close();
    });

    it('keeps every value under its own name in every reader, inner ones first, with grants as they were', async () => {
        const definitions = (rows: Awaited<ReturnType<typeof others>>) => rows.map(r => [r.name, r.definition, r.grants]);
        const before = definitions(await others());
        await run(LOWER);
        const cat = { ID: 1, Name: 'Tom', Label: 'tom', Secret: 'hidden', extra: 1 };
        for (const reader of ['vwCat', 'rows()', "[a cust'om]", 'bySynonym']) expect(await run(`SELECT * FROM ${S}.${reader}`)).toEqual([cat]);
        expect(definitions(await others())).toEqual(before);
    });

    it("keeps the column's own descriptions", async () => {
        for (const name of ['MS_Description', 'Other']) await run(`EXEC sp_addextendedproperty N'${name}', N'Tom''s ${name}', N'SCHEMA', N'${S}', N'TABLE', N'Cat', N'COLUMN', N'Label'`);
        await run(LOWER);
        expect(await run(`SELECT p.name, CAST(p.value AS nvarchar(50)) AS value FROM sys.extended_properties p WHERE p.major_id = OBJECT_ID('${S}.Cat')
            AND p.minor_id = COLUMNPROPERTY(p.major_id, 'Label', 'ColumnId') ORDER BY p.name`)).toEqual([{ name: 'MS_Description', value: "Tom's MS_Description" }, { name: 'Other', value: "Tom's Other" }]);
    });

    it.each([
        ['an index', `CREATE INDEX ix ON ${S}.Cat (Label)`, 'index [ix]'],
        ['a constraint', `ALTER TABLE ${S}.Cat ADD CONSTRAINT uq UNIQUE (ID, Label)`, 'constraint [uq]'],
        ['statistics', `CREATE STATISTICS st ON ${S}.Cat (Label)`, 'statistics [st]'],
        ['a column grant', `GRANT SELECT ON ${S}.Cat (Label) TO ${READER}`, `grant select on the column for [${READER}]`],
        ['a schema-bound view', `CREATE VIEW ${S}.bound WITH SCHEMABINDING AS SELECT Label FROM ${S}.Cat`, `[${S}].[bound]`],
    ])('refuses %s, by name, and changes nothing', async (_what, setup, named) => {
        await run(setup);
        const before = await snapshot();
        await expect(run(LOWER)).rejects.toThrow(named);
        expect(await snapshot()).toBe(before);
    });

    it.each([
        ['the expression is refused', '', '[NoSuchColumn]', 'NoSuchColumn'],
        ['a view that reads the table no longer works', `CREATE VIEW ${S}.broken AS SELECT Name FROM ${S}.Gone UNION ALL SELECT Label FROM ${S}.vwCat`, 'LOWER([Name])', '[broken] cannot be refreshed'],
    ])('rolls everything back when %s', async (_what, setup, expression, named) => {
        if (setup) {
            await run(`SELECT Name INTO ${S}.Gone FROM ${S}.Cat`);
            await run(setup);
            await run(`DROP TABLE ${S}.Gone`);
        }
        const before = await snapshot();
        await expect(run(SQLServerColumnChangeSQL(change(expression)))).rejects.toThrow(named);
        expect(await snapshot()).toBe(before);
        expect(await run('SELECT @@TRANCOUNT AS open_transactions')).toEqual([{ open_transactions: 0 }]);
    });

    it('the blocker query names what still reads the column, and passes what only selects everything', async () => {
        const blocker = async (names: string[]): Promise<unknown> =>
            (await run(SQLServerColumnBlockerSQL(TARGET, names.map(Name => ({ Schema: S, Name })))))[0].Blocker;
        expect(await blocker(['vwCat'])).toBeNull();
        await run(`CREATE VIEW ${S}.names AS SELECT Label FROM ${S}.vwCat`);
        expect(await blocker(['vwCat'])).toBe(`view [${S}].[names]`);
        expect(await blocker(['vwCat', 'names'])).toBeNull();
    });
});
