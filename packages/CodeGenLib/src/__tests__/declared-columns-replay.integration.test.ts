/**
 * The logged `EntityField` updates, replayed on rows another database could hold: other keys, other
 * sources, blank and invalid text. Set `MJ_TEST_PG_URL` (a URL) or `MJ_TEST_MSSQL_URL` (an mssql
 * connection string) to a scratch database to run it on that engine; otherwise it is skipped.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import * as sql from 'mssql';
import type { IDeclaredColumnRecord } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect, type SQLDialect } from '@memberjunction/sql-dialect';
import { UpdateFieldSQL, type ConfigurationPatch } from '../Database/declared-columns/field-update-sql';
import { NameClaim } from '../Database/declared-columns/name-field';

const S = '_mj_replay_test';
const KEY = { EntityID: 'e1', Name: "It's" };

interface Engine { Dialect: SQLDialect; Run(sql: string): Promise<Record<string, unknown>[]>; Open(): Promise<void>; Close(): Promise<void> }

function postgres(url: string): Engine {
    const db = new Client({ connectionString: url });
    return {
        Dialect: new PostgreSQLDialect(), Open: async () => { await db.connect(); }, Close: () => db.end(),
        Run: async text => (await db.query(text)).rows ?? [],
    };
}

function sqlServer(url: string): Engine {
    let pool: sql.ConnectionPool;
    return {
        Dialect: new SQLServerDialect(), Open: async () => { pool = await new sql.ConnectionPool(url).connect(); }, Close: () => pool.close(),
        Run: async text => (await pool.request().query(text)).recordset ?? [],
    };
}

const { MJ_TEST_PG_URL, MJ_TEST_MSSQL_URL } = process.env;
const engines: Array<[string, Engine | null]> = [
    ['PostgreSQL', MJ_TEST_PG_URL ? postgres(MJ_TEST_PG_URL) : null],
    ['SQL Server', MJ_TEST_MSSQL_URL ? sqlServer(MJ_TEST_MSSQL_URL) : null],
];

const declaration = (SQL: string) => ({ Name: 'Label', Expressions: [{ Platform: 'sqlserver' as const, SQL }] });
const source = (Field: string, Entity = 'Cats') => ({ Entity, Field });
const next: IDeclaredColumnRecord = { Declaration: declaration("UPPER('it''s → \\d \"q\"\nGO\n')"), DeclaredIn: 'Metadata', Sources: [source('New'), source('Both')] };
const theirs: IDeclaredColumnRecord = { Declaration: declaration('Old'), DeclaredIn: 'File', Sources: [source('Theirs'), source('BOTH', 'cats')] };
const other = { Hierarchy: { IsHierarchy: true, MaxDepth: 5 }, Clone: { Policy: 'Reset', Value: "it's →/" }, Unknown: [1, null, 'x'] };

const combine = (Declaration: 'stored' | 'next'): ConfigurationPatch => ({ Record: { Kind: 'combine', Record: next, Declaration } });
const replace: ConfigurationPatch = { Record: { Kind: 'replace', Record: next } };
const clear: ConfigurationPatch = { Record: { Kind: 'clear' } };
const both = [source('Theirs'), source('BOTH', 'cats'), source('New')];

describe.each(engines)('logged Configuration updates on %s', (name, engine) => {
    describe.runIf(engine !== null)('replayed', () => {
        const db = engine!;
        const table = db?.Dialect.QuoteSchema(S, 'EntityField');
        const q = (column: string) => db.Dialect.QuoteIdentifier(column);
        const text = name === 'PostgreSQL' ? 'text' : 'nvarchar(max)';
        const flag = name === 'PostgreSQL' ? 'boolean' : 'bit';
        const literal = (value: string | null): string => value === null ? 'NULL' : `${name === 'PostgreSQL' ? '' : 'N'}'${value.replace(/'/g, "''")}'`;

        /** Runs the statement twice, as a repeated migration would, and returns the value each time. */
        const replay = async (stored: string | null, patch: ConfigurationPatch, sets = {}): Promise<string | null> => {
            await db.Run(`DELETE FROM ${table}`);
            for (const field of [KEY.Name, 'Other']) {
                await db.Run(`INSERT INTO ${table} (${q('EntityID')}, ${q('Name')}, ${q('Configuration')}) VALUES ('e1', ${literal(field)}, ${literal(stored)})`);
            }
            const statement = UpdateFieldSQL(KEY, sets, S, db.Dialect, patch);
            const read = async (field: string) => (await db.Run(`SELECT ${q('Configuration')} AS c FROM ${table} WHERE ${q('Name')} = ${literal(field)}`))[0].c as string | null;
            await db.Run(statement);
            const first = await read(KEY.Name);
            await db.Run(statement);
            expect(await read(KEY.Name)).toBe(first);
            expect(await read('Other')).toBe(stored);
            return first;
        };
        const json = async (stored: string | null, patch: ConfigurationPatch) => JSON.parse((await replay(stored, patch))!) as unknown;

        const cleanUp = async () => {
            await db.Run(`DROP TABLE IF EXISTS ${table}`);
            await db.Run(`DROP SCHEMA IF EXISTS ${q(S)}`);
        };

        beforeAll(async () => {
            await db.Open();
            await cleanUp();
            await db.Run(`CREATE SCHEMA ${q(S)}`);
            await db.Run(`CREATE TABLE ${table} (${q('EntityID')} varchar(50), ${q('Name')} varchar(50), ${q('Description')} ${text}, ${q('Configuration')} ${text}, ` +
                `${q('IsNameField')} ${flag} DEFAULT ${db.Dialect.BooleanLiteral(false)}, ${q('AutoUpdateIsNameField')} ${flag} DEFAULT ${db.Dialect.BooleanLiteral(true)})`);
        });
        afterAll(async () => {
            await cleanUp();
            await db.Close();
        });

        it('before a view changes: keeps the stored declaration and sources, adds the new ones, and leaves other keys', async () => {
            expect(await json(JSON.stringify({ ...other, DeclaredColumn: theirs }), combine('stored'))).toEqual({ ...other, DeclaredColumn: { ...theirs, Sources: both } });
            expect(await json(JSON.stringify({ DeclaredColumn: { ...theirs, Sources: [] } }), combine('stored'))).toEqual({ DeclaredColumn: { ...theirs, Sources: next.Sources } });
        });

        it('after a table changed: takes the new declaration, still with both source lists', async () => {
            expect(await json(JSON.stringify({ ...other, DeclaredColumn: theirs }), combine('next'))).toEqual({ ...other, DeclaredColumn: { ...next, Sources: both } });
        });

        it('keeps a field read on the row itself apart from the same field read on other rows', async () => {
            const otherRows = { ...source('Both'), OtherRows: true };
            const patch: ConfigurationPatch = { Record: { Kind: 'combine', Record: { Sources: [otherRows, source('Theirs')] }, Declaration: 'stored' } };
            expect(await json(JSON.stringify({ DeclaredColumn: theirs }), patch)).toEqual({ DeclaredColumn: { ...theirs, Sources: [...theirs.Sources, otherRows] } });
        });

        it('after the view was written: the record is the new one alone', async () => {
            expect(await json(JSON.stringify({ ...other, DeclaredColumn: theirs }), replace)).toEqual({ ...other, DeclaredColumn: next });
        });

        it.each([[null], [''], [' \t\r\n '], ['{}']])('%j counts as empty', async stored => {
            for (const patch of [combine('stored'), combine('next'), replace]) expect(await json(stored, patch)).toEqual({ DeclaredColumn: next });
            expect(await replay(stored, clear)).toBeNull();
        });

        it.each([['{bad'], ['[]'], ['[{"DeclaredColumn":{}}]'], ['"x"'], ['7'], ['null'], ['{"a":1} trailing'], [' [1]']])('never overwrites %j, and still writes the other columns', async stored => {
            for (const patch of [combine('stored'), combine('next'), replace, clear, { Keys: { Clone: {} } }]) {
                expect(await replay(stored, patch, { Description: "it's" })).toBe(stored);
                expect((await db.Run(`SELECT ${q('Description')} AS d FROM ${table} WHERE ${q('Name')} = ${literal(KEY.Name)}`))[0].d).toBe("it's");
            }
        });

        it.each([[null], ['x'], [{ Declaration: theirs.Declaration }], [{ Sources: { Entity: 'x' } }]])('leaves a record it cannot read, %j, hidden until the view is written', async DeclaredColumn => {
            const stored = { ...other, DeclaredColumn };
            for (const mode of ['stored', 'next'] as const) expect(await json(JSON.stringify(stored), combine(mode))).toEqual(stored);
            expect(await json(JSON.stringify(stored), replace)).toEqual({ ...other, DeclaredColumn: next });
        });

        it('keeps a source entry it cannot read, so the record stays unreadable', async () => {
            const Sources = ['x', { Entity: 'Cats' }];
            expect(await json(JSON.stringify({ DeclaredColumn: { Sources } }), combine('stored'))).toEqual({ DeclaredColumn: { Sources: [...Sources, ...next.Sources] } });
        });

        it('clears the record alone, and gives NULL with the last key', async () => {
            expect(await json(JSON.stringify({ ...other, DeclaredColumn: theirs }), clear)).toEqual(other);
            expect(await replay(JSON.stringify({ DeclaredColumn: theirs }), clear)).toBeNull();
        });

        it('sets the keys a declaration names, of any kind, and no other', async () => {
            const Keys = { Clone: { Policy: 'Copy' }, 'Odd "key"': "it's →", Yes: true, No: false, Half: 1.5, Nothing: null, List: [1], Skipped: undefined, DeclaredColumn: {} };
            const { Skipped: _skipped, DeclaredColumn: _ignored, ...written } = Keys;
            const stored = { ...other, DeclaredColumn: theirs };
            expect(await json(JSON.stringify(stored), { Keys })).toEqual({ ...stored, ...written });
            expect(await json(null, { Keys, ...replace })).toEqual({ ...written, DeclaredColumn: next });
        });

        it.each([
            ['no other name', 'other', false, true, true],
            ['a guessed name', 'other', true, true, true],
            ['a name pinned by hand', 'other', true, false, false],
            ['a pinned field the declarations decide', 'DECIDED', true, false, true],
        ])('claims the name beside %s', async (_what, otherName, isName, autoUpdate, claims) => {
            const bit = (value: boolean) => db.Dialect.BooleanLiteral(value);
            const claim = { IsNameField: new NameClaim(KEY.EntityID, new Set([KEY.Name.toLowerCase(), 'decided'])), AutoUpdateIsNameField: false };
            for (const patch of [undefined, replace]) {
                await db.Run(`DELETE FROM ${table}`);
                await db.Run(`INSERT INTO ${table} (${q('EntityID')}, ${q('Name')}) VALUES ('e1', ${literal(KEY.Name)})`);
                await db.Run(`INSERT INTO ${table} (${['EntityID', 'Name', 'IsNameField', 'AutoUpdateIsNameField'].map(q).join(', ')}) VALUES ('e1', '${otherName}', ${bit(isName)}, ${bit(autoUpdate)}), ('e2', 'else', ${bit(true)}, ${bit(false)})`);
                for (let run = 0; run < 2; run++) await db.Run(UpdateFieldSQL(KEY, claim, S, db.Dialect, patch));
                const [row] = await db.Run(`SELECT ${q('IsNameField')} AS n, ${q('AutoUpdateIsNameField')} AS a FROM ${table} WHERE ${q('Name')} = ${literal(KEY.Name)}`);
                expect([Boolean(row.n), Boolean(row.a)]).toEqual([claims, false]);
            }
        });

        it('handles values longer than a short string of the database', async () => {
            const long = { ...next, Sources: Array.from({ length: 150 }, (_, i) => source(`Field${i}`, 'An entity with a long name')) };
            const patch: ConfigurationPatch = { Record: { Kind: 'combine', Record: long, Declaration: 'stored' } };
            expect(await json(JSON.stringify({ DeclaredColumn: theirs }), patch)).toEqual({ DeclaredColumn: { ...theirs, Sources: [...theirs.Sources, ...long.Sources] } });
        });
    });
});
