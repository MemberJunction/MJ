/**
 * What only a real database can show about computed columns: how it stores an expression, and what a
 * table change does when the table is in use. Set `MJ_TEST_PG_URL` (a URL) or `MJ_TEST_MSSQL_URL` (an
 * mssql connection string) to a scratch database to run it on that engine; otherwise it is skipped.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import * as sql from 'mssql';
import { DeclaredColumnRun } from '../Database/declared-columns/declared-column-run';
import { ApplyComputedColumns, type DeclaredMetadataContext } from '../Database/declared-columns/metadata-pass';
import { ReadTableState } from '../Database/declared-columns/table-state';
import { TABLE_IN_USE_REASON, type ExpressionToStore } from '../Database/declared-columns/computed-columns';
import type { FieldRow } from '../Database/declared-columns/field-settings';
import type { CodeGenConnection, CodeGenDatabaseProvider } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenConnection } from '../Database/providers/sqlserver/SQLServerCodeGenConnection';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenConnection } from '../Database/providers/postgresql/PostgreSQLCodeGenConnection';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { idOf, record, restoreMetadata, useMetadata, type FieldSpec } from './fixtures/declared-columns';

const S = '_mj_stored_expression_test';

interface Engine {
    Platform: 'sqlserver' | 'postgresql';
    Provider: CodeGenDatabaseProvider;
    Connection: () => CodeGenConnection;
    Open(): Promise<void>;
    Close(): Promise<void>;
    /** Holds a lock on the table that conflicts with a change, until the returned function is called. */
    Lock(table: string): Promise<() => Promise<void>>;
    /** Runs statements on one session, and gives the last result. */
    OnOneSession(statements: string[]): Promise<Record<string, unknown>[]>;
}

function postgres(url: string): Engine {
    const pool = new Pool({ connectionString: url, max: 4 });
    const session = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try { return await work(client); }
        finally { client.release(true); }
    };
    return {
        Platform: 'postgresql', Provider: new PostgreSQLCodeGenProvider(), Connection: () => new PostgreSQLCodeGenConnection(pool),
        Open: async () => { await pool.query('SELECT 1'); }, Close: () => pool.end(),
        Lock: async table => {
            const client = await pool.connect();
            await client.query(`BEGIN; SELECT * FROM ${table}`);
            return async () => { await client.query('ROLLBACK'); client.release(); };
        },
        OnOneSession: statements => session(async client => {
            let rows: Record<string, unknown>[] = [];
            for (const statement of statements) rows = (await client.query(statement)).rows;
            return rows;
        }),
    };
}

function sqlServer(url: string): Engine {
    const pool = new sql.ConnectionPool(url);
    return {
        Platform: 'sqlserver', Provider: new SQLServerCodeGenProvider(), Connection: () => new SQLServerCodeGenConnection(pool),
        Open: async () => { await pool.connect(); }, Close: () => pool.close(),
        Lock: async table => {
            const transaction = new sql.Transaction(pool);
            await transaction.begin();
            await new sql.Request(transaction).query(`SELECT * FROM ${table} WITH (TABLOCK, HOLDLOCK)`);
            return () => transaction.rollback();
        },
        OnOneSession: async statements => {
            const one = await new sql.ConnectionPool({ ...sql.ConnectionPool.parseConnectionString(url), pool: { max: 1 } }).connect();
            try {
                let rows: Record<string, unknown>[] = [];
                for (const statement of statements) rows = (await one.request().batch(statement)).recordset ?? [];
                return rows;
            }
            finally {
                await one.close();
            }
        },
    };
}

const { MJ_TEST_PG_URL, MJ_TEST_MSSQL_URL } = process.env;
const engines: Array<[string, Engine | null]> = [
    ['PostgreSQL', MJ_TEST_PG_URL ? postgres(MJ_TEST_PG_URL) : null],
    ['SQL Server', MJ_TEST_MSSQL_URL ? sqlServer(MJ_TEST_MSSQL_URL) : null],
];

describe.each(engines)('computed columns in the catalog of %s', (_name, engine) => {
    describe.runIf(engine !== null)('live', () => {
        const db = engine!;
        const pg = db?.Platform === 'postgresql';
        const q = (name: string): string => db.Provider.Dialect.QuoteIdentifier(name);
        const cat = (): string => db.Provider.Dialect.QuoteSchema(S, 'Cat');
        const run = async (text: string) => (await db.Connection().query(text)).recordset;
        const computed = (name: string, expression: string, type = 'text'): string => pg
            ? `ALTER TABLE ${cat()} ADD COLUMN ${q(name)} ${type} GENERATED ALWAYS AS (${expression}) STORED`
            : `ALTER TABLE ${cat()} ADD ${q(name)} AS (${expression})`;

        const cleanUp = async (): Promise<void> => {
            if (pg) return void await run(`DROP SCHEMA IF EXISTS ${q(S)} CASCADE`);
            await run(`DROP TABLE IF EXISTS ${cat()}`);
            await run(`DROP TYPE IF EXISTS ${q(S)}.NameType`);
            await run(`DROP SCHEMA IF EXISTS ${q(S)}`);
        };

        beforeAll(async () => {
            await db.Open();
        });
        beforeEach(async () => {
            await cleanUp();
            await run(`CREATE SCHEMA ${q(S)}`);
            await run(pg ? `CREATE DOMAIN ${q(S)}.NameType AS varchar(50)` : `CREATE TYPE ${q(S)}.NameType FROM nvarchar(50)`);
            await run(`CREATE TABLE ${cat()} (${q('ID')} int NOT NULL PRIMARY KEY, ${q('Name')} ${q(S)}.NameType, ${q('Age')} int)`);
        });
        afterAll(async () => {
            await cleanUp();
            await db.Close();
            restoreMetadata();
        });

        const declaration = (SQL: string, Computed = true) => ({ Name: 'Label', Expressions: [{ Platform: db.Platform, SQL }], ...(Computed ? { Computed } : {}) });

        /** The metadata pass over the real table, with the field row and record given. */
        function context(declared: Record<string, unknown>[], fields: FieldSpec[] = []): DeclaredMetadataContext & { Executed: string[] } {
            const world = useMetadata([{ Name: 'Cats', Table: 'Cat', Schema: S, Fields: [{ Name: 'Name' }, { Name: 'Age', Type: 'int' }, ...fields], Info: { NewColumns: declared }, Extra: { IncludeInAPI: false } }]);
            const rows = world.Entity('Cats').Fields.map((f): FieldRow => ({ EntityID: idOf('Cats'), Name: f.Name, Configuration: f.ConfigurationObject ? JSON.stringify(f.ConfigurationObject) : null }));
            const Executed: string[] = [];
            return {
                Executed, Schema: '__mj', Dialect: db.Provider.Dialect,
                Run: new DeclaredColumnRun({ Entities: world.Entities, ExcludeSchemas: [], File: null, Platform: db.Platform, RetractRemovedFileColumns: false }),
                Database: {
                    Query: async text => text.includes('EntityField') ? rows : await run(text) as FieldRow[],
                    Execute: async text => { Executed.push(text); },
                    ApplyColumnChange: async change => { await db.Connection().query(db.Provider.ComputedColumnChangeSQL(change)); },
                    StoredExpression: expression => db.Provider.StoredExpression(db.Connection(), expression),
                },
            };
        }
        const state = async (c: DeclaredMetadataContext) => {
            const { Columns, Origins } = await ReadTableState(c, c.Run.For('Cats')!);
            return { InTable: Columns.some(x => x.Name === 'Label'), Origin: Origins.get('label') };
        };
        /** The same text on both databases; PostgreSQL allows no CONCAT in a generated column. */
        const own = pg ? `'it''s ' || upper(Name)` : "CONCAT(N'it''s ', UPPER(Name))";
        const quoted = (expression: string): string => expression.replace(/\bName\b/g, q('Name')).replace(/\bAge\b/g, q('Age'));

        it('recognizes the expression it added, over an alias type, whatever the database makes of the text', async () => {
            const c = context([declaration(own)]);
            await ApplyComputedColumns(c);
            expect(c.Run.Errors).toEqual([]);
            expect(await state(context([declaration(own)]))).toEqual({ InTable: true, Origin: 'declared' });
            expect(await state(context([declaration(own.toLowerCase().replace(/\bname\b/g, 'Name').replace('upper', 'UPPER'))]))).toEqual({ InTable: true, Origin: 'declared' });
            expect((await state(context([declaration('Age + 1')]))).Origin).toBe('other');
        });

        it('accepts an author\'s column with the declared expression, and refuses one with another, without touching it', async () => {
            await run(computed('Label', quoted(own)));
            const same = context([declaration(own)]);
            expect((await ApplyComputedColumns(same))?.Records).toHaveLength(1);
            expect(same.Executed).toHaveLength(1);
            const other = context([declaration('LOWER(Name)')]);
            expect(await ApplyComputedColumns(other)).toBeNull();
            expect(other.Run.Errors[0].message).toContain('its name matches a column the table already has');
            expect(other.Executed).toEqual([]);
            expect((await state(same)).Origin).toBe('declared');
        });

        it('ends right after a run that stopped between the table change and the record', async () => {
            // The record was saved first, not yet Computed, and the table changed after it.
            await run(computed('Label', quoted('UPPER(Name)')));
            const stopped = { Name: 'Label', IsVirtual: true, Configuration: record([['Cats', 'Name']], { Declaration: declaration('UPPER(Name)', false), DeclaredIn: 'Metadata', EnteringTable: true }) };
            const changed = context([declaration('LOWER(Name)')], [stopped]);
            expect((await state(changed)).Origin).toBe('recorded');
            await ApplyComputedColumns(changed);
            expect(changed.Run.Errors).toEqual([]);
            expect((await state(changed)).Origin).toBe('declared');
        });

        it('leaves an author\'s column alone though the record of a view column has its expression', async () => {
            await run(computed('Label', quoted('UPPER(Name)')));
            const calculated = { Name: 'Label', IsVirtual: true, Configuration: record([['Cats', 'Name']], { Declaration: declaration('UPPER(Name)', false), DeclaredIn: 'Metadata' }) };
            const changed = context([declaration('LOWER(Name)')], [calculated]);
            expect(await ApplyComputedColumns(changed)).toBeNull();
            expect(changed.Run.Errors[0].message).toContain('its name matches a column the table already has');
            expect(await state(changed)).toEqual({ InTable: true, Origin: 'recorded' });
        });

        it('gives null for a refused expression, and leaves nothing behind', async () => {
            const ask = (SQL: string, extra: Partial<ExpressionToStore> = {}) =>
                db.Provider.StoredExpression(db.Connection(), { Schema: S, Table: 'Cat', Columns: ['ID', 'Name', 'Age'], SQL, ...extra });
            expect(await ask('NoSuchColumn + 1')).toBeNull();
            expect(await ask('((')).toBeNull();
            expect(await ask(quoted('Age + 1'))).toMatch(/Age/);
            await expect(ask('1', { Table: 'Gone' })).rejects.toThrow();
            await expect(ask('1', { Columns: ['Gone'], Table: pg ? 'Gone' : 'Cat' })).rejects.toThrow();
            // A transaction left open on a pooled connection would take later work with it.
            if (!pg) expect((await run('SELECT @@TRANCOUNT AS t, @@LOCK_TIMEOUT AS l, @@OPTIONS & 16384 AS x'))[0]).toEqual({ t: 0, l: -1, x: 0 });
            const { recordset } = await db.Connection().query(`SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = '${S}' OR table_name LIKE '%mj_expression%'`);
            expect(Number(recordset[0].n)).toBe(1);
        });

        it('does not wait for a table in use past the limit of the session, and says so', async () => {
            await run(computed('Label', q('Name')));
            const before = await state(context([declaration('Name')]));
            const release = await db.Lock(cat());
            try {
                const limit = pg ? `SET lock_timeout = '300ms'` : 'SET LOCK_TIMEOUT 300';
                const Add = { SQL: q('Age'), Type: 'int' };
                for (const change of [{ Column: 'More', Drop: false, Add }, { Column: 'Label', Drop: true }, { Column: 'Label', Drop: true, Add }]) {
                    const text = db.Provider.ComputedColumnChangeSQL({ Schema: S, Table: 'Cat', ...change });
                    await expect(db.OnOneSession([limit, text])).rejects.toThrow(TABLE_IN_USE_REASON);
                }
            }
            finally {
                await release();
            }
            expect(before).toEqual({ InTable: true, Origin: pg ? 'other' : 'declared' });
            expect(await state(context([declaration('Name')]))).toEqual(before);
        });

        it.each([['no limit', null], ['a limit of its own', 4321]])('leaves the session with %s as it was', async (_what, limit) => {
            const change = (Drop: boolean): string => db.Provider.ComputedColumnChangeSQL({ Schema: S, Table: 'Cat', Column: 'Label', Drop, Add: { SQL: q('Age'), Type: 'int' } });
            const set = limit === null ? [] : [pg ? `SET lock_timeout = '${limit}ms'` : `SET LOCK_TIMEOUT ${limit}`];
            const read = pg ? `SELECT setting::int AS t FROM pg_settings WHERE name = 'lock_timeout'` : 'SELECT @@LOCK_TIMEOUT AS t';
            const rows = await db.OnOneSession([...set, ...(pg ? ['BEGIN'] : []), change(false), change(true), read]);
            expect(rows[0].t).toBe(limit ?? (pg ? 0 : -1));
        });
    });
});
