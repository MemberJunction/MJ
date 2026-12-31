/**
 * The recompile of base views at the start of a CodeGen run, before declarations are validated, run
 * against a live database: a view it writes again keeps the declared columns it has. Set
 * `MJ_TEST_PG_URL` (a URL) or `MJ_TEST_MSSQL_URL` (an mssql connection string) to a scratch database
 * to run it on that engine; otherwise it is skipped.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { Client } from 'pg';
import * as sql from 'mssql';
import { configInfo } from '../Config/config';
import {
    ResetBaseViewExclusionsPermitted, SetBaseViewExclusionsPermitted, type CodeGenConnection, type CodeGenDatabaseProvider,
} from '../Database/codeGenDatabaseProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { SQLUtilityBase } from '../Database/sql';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { foreignKey, record, restoreMetadata, useMetadata, type EntitySpec, type World } from './fixtures/declared-columns';

const S = '_mj_recompile_test';
const { MJ_TEST_PG_URL, MJ_TEST_MSSQL_URL } = process.env;

interface Engine {
    Platform: 'postgresql' | 'sqlserver';
    Provider(): CodeGenDatabaseProvider;
    Config(): Partial<typeof configInfo>;
    Run(sql: string): Promise<Record<string, unknown>[]>;
    Open(): Promise<void>;
    Close(): Promise<void>;
}

function postgres(url: string): Engine {
    const db = new Client({ connectionString: url });
    const at = new URL(url);
    return {
        Platform: 'postgresql', Provider: () => new PostgreSQLCodeGenProvider(),
        Config: () => ({
            dbHost: at.hostname, dbPort: Number(at.port || '5432'), dbDatabase: at.pathname.slice(1),
            codeGenLogin: decodeURIComponent(at.username), codeGenPassword: decodeURIComponent(at.password),
        }),
        Open: async () => { await db.connect(); }, Close: () => db.end(),
        Run: async text => (await db.query(text)).rows ?? [],
    };
}

function sqlServer(url: string): Engine {
    const at = sql.ConnectionPool.parseConnectionString(url);
    let pool: sql.ConnectionPool;
    return {
        Platform: 'sqlserver', Provider: () => new SQLServerCodeGenProvider(),
        Config: () => ({
            dbHost: at.server, dbPort: at.port ?? 1433, dbDatabase: at.database, codeGenLogin: at.user, codeGenPassword: at.password,
            dbTrustServerCertificate: 'Y',
        }),
        Open: async () => { pool = await new sql.ConnectionPool(url).connect(); }, Close: () => pool.close(),
        Run: async text => (await pool.request().batch(text)).recordset ?? [],
    };
}

const engines: Array<[string, Engine | null]> = [
    ['PostgreSQL', MJ_TEST_PG_URL ? postgres(MJ_TEST_PG_URL) : null],
    ['SQL Server', MJ_TEST_MSSQL_URL ? sqlServer(MJ_TEST_MSSQL_URL) : null],
];

const declaration = (SQL: string) => ({ Name: 'Label', Expressions: [{ Platform: 'sqlserver' as const, SQL }], Field: { IsNameField: true } });
const applied = (SQL: string) => record([['Owners', 'Name']], { Declaration: declaration(SQL), DeclaredIn: 'Metadata' });
/** The record of a computed column, which the table of Owners does not have. */
const computed = record([['Owners', 'Name']], { Declaration: { ...declaration('UPPER(Name)'), Computed: true }, DeclaredIn: 'Metadata' });

/** Owners is named by a declared column, and Cats copies that name through its foreign key. */
const specs = (declared: string, recorded = applied('UPPER(Name)')): EntitySpec[] => [
    {
        Name: 'Owners', Table: 'Owner', Schema: S,
        Fields: [{ Name: 'Name' }, { Name: 'Hidden' }, { Name: 'Label', IsVirtual: true, IsNameField: true, Configuration: recorded }],
        Info: { NewColumns: [declaration(declared)] },
    },
    {
        Name: 'Cats', Table: 'Cat', Schema: S,
        Fields: [
            { Name: 'Hidden' },
            foreignKey('OwnerID', 'Owners', { RelatedTable: 'Owner', RelatedEntitySchemaName: S, RelatedEntityNameFieldMap: 'Owner' }),
            { Name: 'Owner', IsVirtual: true, Configuration: record([['Owners', 'Label']]) },
        ],
    },
];

describe.each(engines)('recompiling base views on %s', (_name, engine) => {
    describe.runIf(engine !== null)('live', () => {
        const db = engine!;
        const original = { ...configInfo };
        let provider: CodeGenDatabaseProvider;
        const pool = (): CodeGenConnection => ({ Dialect: provider.Dialect, query: async (text: string) => ({ recordset: await db.Run(text) }) }) as unknown as CodeGenConnection;
        const table = (name: string) => provider.Dialect.QuoteSchema(S, name);
        const q = (name: string) => provider.Dialect.QuoteIdentifier(name);

        const columnsOf = async (view: string): Promise<unknown[]> =>
            (await db.Run(`SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = '${S}' AND TABLE_NAME = '${view}'`)).map(r => r.name);

        const cleanUp = async () => {
            for (const view of ['vwCat', 'vwOwner']) await db.Run(`DROP VIEW IF EXISTS ${table(view)}`);
            for (const name of ['Cat', 'Owner']) await db.Run(`DROP TABLE IF EXISTS ${table(name)}`);
            await db.Run(`DROP SCHEMA IF EXISTS ${q(S)}`);
        };

        /** The views as the last complete run left them. */
        const writeViews = async (world: World) => {
            const util = new SQLUtilityBase();
            util.DBProvider = provider;
            const codeGen = new SQLCodeGenBase();
            codeGen.DBProvider = provider;
            codeGen.UseAppliedDeclaredColumns([]);
            for (const entity of ['Owners', 'Cats']) {
                expect(await util.ExecuteSQLScript(pool(), await codeGen.GenerateAppliedBaseView(pool(), world.Entity(entity)), false)).toBe(true);
            }
        };

        const recompile = async (): Promise<boolean> => {
            const util = new SQLUtilityBase();
            util.DBProvider = provider;
            return util.RecompileAllBaseViews(pool(), [], false);
        };

        const addColumns = async () => {
            for (const name of ['Owner', 'Cat']) await db.Run(`ALTER TABLE ${table(name)} ADD ${q('Added')} int NULL`);
        };

        beforeAll(async () => {
            // The provider opens its own connections, to the database `configInfo` names. An excluded
            // field makes SQL Server's view list its columns, so a refresh cannot add the new one.
            Object.assign(configInfo, { dbPlatform: db.Platform, ...db.Config(), baseViewExcludedFields: ['Owners.Hidden', 'Cats.Hidden'] });
            provider = db.Provider();
            await db.Open();
        });

        beforeEach(async () => {
            SetBaseViewExclusionsPermitted(true);
            const id = db.Platform === 'postgresql' ? 'uuid' : 'uniqueidentifier';
            await cleanUp();
            await db.Run(`CREATE SCHEMA ${q(S)}`);
            await db.Run(`CREATE TABLE ${table('Owner')} (${q('ID')} ${id} NOT NULL PRIMARY KEY, ${q('Name')} varchar(50), ${q('Hidden')} varchar(50))`);
            await db.Run(`CREATE TABLE ${table('Cat')} (${q('ID')} ${id} NOT NULL PRIMARY KEY, ${q('Hidden')} varchar(50), ${q('OwnerID')} ${id})`);
            const key = 'a0000000-0000-0000-0000-000000000001';
            await db.Run(`INSERT INTO ${table('Owner')} (${q('ID')}, ${q('Name')}) VALUES ('${key}', 'Ann')`);
            await db.Run(`INSERT INTO ${table('Cat')} (${q('ID')}, ${q('OwnerID')}) VALUES ('${key}', '${key}')`);
        });

        afterEach(() => {
            ResetBaseViewExclusionsPermitted();
            SQLUtilityBase.RepairedBaseViewEntityNames.clear();
            vi.restoreAllMocks();
            restoreMetadata();
        });

        afterAll(async () => {
            await cleanUp();
            await db.Close();
            Object.assign(configInfo, original);
        });

        it.each([
            ['as declared', 'UPPER(Name)'],
            ['while the declaration is invalid', 'UPPER(NoSuchColumn)'],
        ])('keeps the declared column and the name that copies it, %s', async (_case, declared) => {
            await writeViews(useMetadata(specs(declared)));
            await addColumns();
            expect(await recompile()).toBe(true);
            for (const [view, name] of [['vwOwner', 'Label'], ['vwCat', 'Owner']]) {
                expect(await columnsOf(view)).toEqual(expect.arrayContaining(['Added', name]));
                expect(await db.Run(`SELECT ${q(name)} AS value FROM ${table(view)}`)).toEqual([{ value: 'ANN' }]);
            }
        });

        it.each([
            ['cannot be read', '{"DeclaredColumn":'],
            ['holds an expression that no longer works', applied('UPPER(Gone)')],
            // A run that stopped between dropping the column and updating its record leaves this.
            ['says the table has the column, which it does not', computed],
        ])('leaves the view alone when the record %s', async (_case, recorded) => {
            await writeViews(useMetadata(specs('UPPER(Name)')));
            const before = await columnsOf('vwOwner');
            await addColumns();
            useMetadata(specs('UPPER(Name)', recorded));
            expect(await recompile()).toBe(false);
            expect(await columnsOf('vwOwner')).toEqual(before);
            expect(SQLUtilityBase.RepairedBaseViewEntityNames.has('Owners')).toBe(false);
        });
    });
});
