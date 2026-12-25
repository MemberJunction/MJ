/**
 * The statement that replaces a computed column, run against a live PostgreSQL. Set `MJ_TEST_PG_URL`
 * to a scratch database to run it; without it every test here is skipped.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { Client } from 'pg';
import type { ColumnChange } from '../Database/declared-columns/computed-columns';
import { PostgreSQLColumnBlockerSQL, PostgreSQLColumnChangeSQL } from '../Database/providers/postgresql/computedColumnChange';

const PG_URL = process.env.MJ_TEST_PG_URL;
const S = '_mj_computed_change_test';
const READER = '_mj_computed_change_reader';
const BY_DEFAULT = '_mj_computed_change_default';
const TARGET = { Schema: S, Table: 'Cat', Column: 'Label' };
const change = (SQL: string, Type: string): ColumnChange => ({ ...TARGET, Drop: true, Add: { SQL, Type } });
const LOWER = PostgreSQLColumnChangeSQL(change('lower("Name")', 'text'));

describe.runIf(Boolean(PG_URL))('replacing a computed column on PostgreSQL', () => {
    let db: Client;

    const cleanUp = async (): Promise<void> => {
        await db.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`);
        for (const role of [READER, BY_DEFAULT]) await db.query(`DROP ROLE IF EXISTS ${role}`);
    };

    /** Everything the change could lose or alter, as text. */
    const snapshot = async (): Promise<string> => JSON.stringify((await db.query(
        `SELECT c.oid::regclass::text AS name, c.relowner::regrole::text AS owner, c.reloptions::text AS options, obj_description(c.oid, 'pg_class') AS comment, pg_get_viewdef(c.oid) AS definition,
                (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) x) AS access
           FROM pg_class c WHERE c.relnamespace = '${S}'::regnamespace AND c.relkind = 'v'
         UNION ALL
         SELECT p.oid::regprocedure::text, p.proowner::regrole::text, NULL, obj_description(p.oid, 'pg_proc'), pg_get_functiondef(p.oid),
                (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) x)
           FROM pg_proc p WHERE p.pronamespace = '${S}'::regnamespace
         UNION ALL
         SELECT a.attname, NULL, a.attacl::text, NULL, pg_get_expr(d.adbin, d.adrelid), a.attnum::text
           FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = '${S}."Cat"'::regclass AND a.attnum > 0
         ORDER BY 1`)).rows);

    const withoutTable = (text: string): string[] => (JSON.parse(text) as { name: string }[]).filter(o => o.name.startsWith(`${S}.`)).map(o => JSON.stringify(o));

    beforeAll(async () => {
        db = new Client({ connectionString: PG_URL });
        await db.connect();
    });

    beforeEach(async () => {
        await cleanUp();
        await db.query(`CREATE ROLE ${READER}; CREATE ROLE ${BY_DEFAULT}; CREATE SCHEMA ${S};
            ALTER DEFAULT PRIVILEGES IN SCHEMA ${S} GRANT SELECT ON TABLES TO ${BY_DEFAULT};
            CREATE TABLE ${S}."Cat" ("ID" int PRIMARY KEY, "Name" text, "Label" text GENERATED ALWAYS AS (upper("Name")) STORED, "Secret" text);
            INSERT INTO ${S}."Cat" ("ID", "Name", "Secret") VALUES (1, 'Tom', 'hidden');
            CREATE VIEW ${S}."vwCat" AS SELECT c.*, 1 AS extra FROM ${S}."Cat" c;
            CREATE FUNCTION ${S}.rows() RETURNS SETOF ${S}."vwCat" LANGUAGE sql SECURITY DEFINER AS 'SELECT * FROM ${S}."vwCat"';
            REVOKE ALL ON FUNCTION ${S}.rows() FROM PUBLIC; GRANT EXECUTE ON FUNCTION ${S}.rows() TO ${READER}; COMMENT ON FUNCTION ${S}.rows() IS 'rows';
            CREATE VIEW ${S}."Cus tom" WITH (security_invoker = true, security_barrier = true) AS SELECT r."Label", r."Secret" FROM ${S}.rows() r;
            COMMENT ON VIEW ${S}."Cus tom" IS 'Tom''s'; REVOKE ALL ON ${S}."Cus tom" FROM ${BY_DEFAULT}; GRANT SELECT ON ${S}."Cus tom" TO ${READER} WITH GRANT OPTION;
            ALTER VIEW ${S}."Cus tom" OWNER TO ${READER};`);
    });

    afterAll(async () => {
        await cleanUp();
        await db.end();
    });

    it('keeps every value under its own name, and every view and function as it was', async () => {
        const before = await snapshot();
        await db.query(LOWER);
        expect(withoutTable(await snapshot())).toEqual(withoutTable(before));
        expect((await db.query(`SELECT * FROM ${S}."vwCat"`)).rows).toEqual([{ ID: 1, Name: 'Tom', Label: 'tom', Secret: 'hidden', extra: 1 }]);
        expect((await db.query(`SELECT "Label", "Secret" FROM ${S}.rows()`)).rows).toEqual([{ Label: 'tom', Secret: 'hidden' }]);
    });

    it("keeps the column's own comment", async () => {
        await db.query(`COMMENT ON COLUMN ${S}."Cat"."Label" IS 'Tom''s label'`);
        await db.query(LOWER);
        const { rows } = await db.query(`SELECT col_description(a.attrelid, a.attnum) AS comment, attnum FROM pg_attribute a WHERE a.attrelid = '${S}."Cat"'::regclass AND a.attname = 'Label'`);
        expect(rows).toEqual([{ comment: "Tom's label", attnum: 5 }]);
    });

    it.each([
        ['an index', `CREATE INDEX ix ON ${S}."Cat" ("Label")`, 'index'],
        ['a two-column UNIQUE', `ALTER TABLE ${S}."Cat" ADD CONSTRAINT uq UNIQUE ("ID", "Label")`, 'constraint uq'],
        ['a column grant', `GRANT SELECT ("Label") ON ${S}."Cat" TO ${READER}`, `grant on the column to ${READER}`],
        ['statistics', `CREATE STATISTICS ${S}.st ON "ID", "Label" FROM ${S}."Cat"`, 'statistics object'],
        ['a materialized view', `CREATE MATERIALIZED VIEW ${S}.mv AS SELECT * FROM ${S}."vwCat"`, 'materialized view'],
        ['a view rule', `CREATE RULE ru AS ON INSERT TO ${S}."vwCat" DO INSTEAD NOTHING`, 'rule ru'],
        ['a view column grant', `GRANT SELECT ("ID") ON ${S}."vwCat" TO ${READER}`, 'grant on column "ID"'],
        ['a table typed by a view', `CREATE TABLE ${S}.typed (x ${S}."vwCat")`, 'column x of table'],
    ])('refuses %s, by name, and changes nothing', async (_what, setup, named) => {
        await db.query(setup);
        const before = await snapshot();
        await expect(db.query(LOWER)).rejects.toThrow(named);
        expect(await snapshot()).toBe(before);
    });

    it.each([
        ['view', `CREATE VIEW ${S}.up AS SELECT upper("Label") AS u FROM ${S}."vwCat"`],
        ['function', `CREATE FUNCTION ${S}.up(v ${S}."vwCat") RETURNS text LANGUAGE sql AS 'SELECT upper(v."Label")'`],
    ])('rolls everything back when a type change breaks a %s', async (_what, setup) => {
        await db.query(setup);
        const before = await snapshot();
        await expect(db.query(PostgreSQLColumnChangeSQL(change('"ID" + 1', 'integer')))).rejects.toThrow(/up\S* cannot be put back/);
        expect(await snapshot()).toBe(before);
    });

    it('a drop is refused while a view reads the column', async () => {
        const before = await snapshot();
        await expect(db.query(PostgreSQLColumnChangeSQL({ ...TARGET, Drop: true }))).rejects.toThrow('vwCat');
        expect(await snapshot()).toBe(before);
    });

    it('the blocker query names what the written views leave', async () => {
        const blocker = async (names: string[]): Promise<unknown> =>
            (await db.query(PostgreSQLColumnBlockerSQL(TARGET, names.map(Name => ({ Schema: S, Name }))))).rows[0].Blocker;
        expect(await blocker(['vwCat', 'Cus tom'])).toBeNull();
        expect(await blocker(['vwCat'])).toContain('Cus tom');
        expect(await blocker(['Cus tom'])).toContain('vwCat');
        await db.query(`CREATE VIEW ${S}.outer_view AS SELECT * FROM ${S}."vwCat"`);
        expect(await blocker(['vwCat', 'Cus tom'])).toContain('outer_view');
        expect(await blocker(['vwCat', 'Cus tom', 'outer_view'])).toBeNull();
    });
});
