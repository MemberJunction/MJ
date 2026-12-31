/**
 * The metadata refresh every `mj migrate` ends with, run as shipped against a migrated database: it
 * keeps the field and the permission rules of a declared column whose view does not have it yet, and
 * text that is not JSON in another field's Configuration does not stop it. Set `MJ_TEST_PG_URL` (a URL)
 * or `MJ_TEST_MSSQL_URL` (an mssql connection string) to a database with the MJ schema to run it on
 * that engine; otherwise it is skipped. Everything is rolled back.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import * as sql from 'mssql';
import { PostgreSQLDialect, SQLServerDialect, type SQLDialect } from '@memberjunction/sql-dialect';

const { MJ_TEST_PG_URL, MJ_TEST_MSSQL_URL } = process.env;
const LIVE_TIMEOUT_MS = 300_000; // the SQL Server refresh recompiles every procedure of the schema

interface Engine {
    Dialect: SQLDialect;
    Run(text: string): Promise<Record<string, unknown>[]>;
    /** Connects and opens the transaction. */
    Open(): Promise<void>;
    /** Rolls back and disconnects. */
    Close(): Promise<void>;
    /** The refresh script, in the parts the engine runs one by one. */
    Refresh(): string[];
}

const script = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8').replace(/\$\{flyway:defaultSchema\}/g, '__mj');

function postgres(url: string): Engine {
    const db = new Client({ connectionString: url });
    return {
        Dialect: new PostgreSQLDialect(),
        Open: async () => { await db.connect(); await db.query('BEGIN'); },
        Close: async () => { await db.query('ROLLBACK'); await db.end(); },
        Run: async text => (await db.query(text)).rows ?? [],
        Refresh: () => [script('migrations-pg/v5/R__RefreshMetadata.pg-only.sql')],
    };
}

function sqlServer(url: string): Engine {
    let pool: sql.ConnectionPool;
    let transaction: sql.Transaction;
    return {
        Dialect: new SQLServerDialect(),
        Open: async () => {
            pool = await new sql.ConnectionPool({ ...sql.ConnectionPool.parseConnectionString(url), requestTimeout: LIVE_TIMEOUT_MS }).connect();
            transaction = new sql.Transaction(pool);
            await transaction.begin();
        },
        Close: async () => { await transaction.rollback(); await pool.close(); },
        Run: async text => (await new sql.Request(transaction).batch(text)).recordset ?? [],
        Refresh: () => script('migrations/R__RefreshMetadata.sql').split(/^GO\s*$/m).filter(part => part.trim()),
    };
}

const engines: Array<[string, Engine | null]> = [
    ['PostgreSQL', MJ_TEST_PG_URL ? postgres(MJ_TEST_PG_URL) : null],
    ['SQL Server', MJ_TEST_MSSQL_URL ? sqlServer(MJ_TEST_MSSQL_URL) : null],
];

const id = (n: number) => `dc000000-0000-4000-8000-00000000000${n}`;
const FIELDS = {
    Declared: JSON.stringify({ DeclaredColumn: { DeclaredIn: 'Metadata', Sources: [], Declaration: { Name: 'ZZ_Declared', Expressions: [{ Platform: 'sqlserver', SQL: "''" }] } } }),
    // CodeGen has finished removing this column: the record is there, its declaration is not.
    Removed: JSON.stringify({ DeclaredColumn: { DeclaredIn: 'Metadata', Sources: [] } }),
    NotJSON: '{"DeclaredColumn":{"Declaration":',
    Plain: null,
};

describe.each(engines)('the metadata refresh of a migration on %s', (_name, engine) => {
    describe.runIf(engine !== null)('live', () => {
        const db = engine!;
        const table = (name: string) => db.Dialect.QuoteSchema('__mj', name);
        const q = (column: string) => db.Dialect.QuoteIdentifier(column);
        const insert = (into: string, row: Record<string, string | number | null>) => db.Run(
            `INSERT INTO ${table(into)} (${Object.keys(row).map(q).join(', ')}) VALUES (${Object.values(row)
                .map(v => v === null ? 'NULL' : typeof v === 'number' ? v : `'${v.replace(/'/g, "''")}'`).join(', ')})`);
        const namesOf = async (text: string) => (await db.Run(text)).map(r => r.Name);

        beforeAll(() => db.Open(), LIVE_TIMEOUT_MS);
        afterAll(() => db.Close(), LIVE_TIMEOUT_MS);

        it('keeps a declared column the view does not have, with its permission rules, and prunes the rest', async () => {
            const [entity] = await db.Run(`SELECT ${q('ID')} FROM ${table('Entity')} WHERE ${q('Name')} = 'MJ: Users'`);
            const [role] = await db.Run(`SELECT ${q('ID')} FROM ${table('Role')} WHERE ${q('Name')} = 'UI'`);
            for (const [i, [name, Configuration]] of Object.entries(FIELDS).entries()) {
                await insert('EntityField', { ID: id(i), EntityID: String(entity.ID), Sequence: 9000 + i, Name: `ZZ_${name}`, Type: 'nvarchar', Configuration });
                await insert('EntityFieldPermission', { ID: id(i), EntityFieldID: id(i), RoleID: String(role.ID), ReadAccess: 'Deny' });
            }

            for (const part of db.Refresh()) await db.Run(part);

            expect(await namesOf(`SELECT ${q('Name')} FROM ${table('EntityField')} WHERE ${q('Name')} LIKE 'ZZ[_]%' OR ${q('Name')} LIKE 'ZZ\\_%'`)).toEqual(['ZZ_Declared']);
            expect(await namesOf(`SELECT ${q('ReadAccess')} AS ${q('Name')} FROM ${table('EntityFieldPermission')} WHERE ${q('EntityFieldID')} = '${id(0)}'`)).toEqual(['Deny']);
        }, LIVE_TIMEOUT_MS);
    });
});
