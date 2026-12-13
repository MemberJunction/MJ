/**
 * Live PostgreSQL integration tests for `PostgreSQLDataProvider`'s SQL Server `ISJSON` and
 * `JSON_VALUE` translation through `TransformExternalSQLClause` (Finding 170).
 *
 * Verifies real PostgreSQL execution semantics against SQL Server parity:
 * - `JSON_VALUE`: string/number/boolean scalars -> text; JSON `null`, JSON objects, JSON arrays,
 *   missing paths, and SQL `NULL` input -> SQL `NULL`.
 * - `ISJSON`: valid JSON object/array -> `1`; malformed JSON, plain string, empty string, and
 *   bare JSON scalars -> `0`; SQL `NULL` -> SQL `NULL`.
 *
 * Env-gated: skipped cleanly when no PostgreSQL connection environment variables are configured
 * (`DB_HOST`/`DB_DATABASE` or `PGHOST`/`PGDATABASE` with `DB_PLATFORM=postgresql` or `RUN_PG_JSON_TESTS=1`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { EntityInfo } from '@memberjunction/core';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

const DEFAULT_PG_PORT = 5432; // Standard PostgreSQL TCP port fallback when DB_PORT/PGPORT is unset

const PG_HOST = process.env.DB_HOST || process.env.PGHOST;
const PG_DATABASE = process.env.DB_DATABASE || process.env.PGDATABASE;
const PG_PORT = Number(process.env.DB_PORT || process.env.PGPORT || DEFAULT_PG_PORT);
const PG_USER = process.env.DB_USERNAME || process.env.PGUSER || 'postgres';
const PG_PASSWORD = process.env.DB_PASSWORD || process.env.PGPASSWORD || '';

const IS_PG_ENABLED = Boolean(
    PG_HOST &&
    PG_DATABASE &&
    (
        process.env.DB_PLATFORM === 'postgresql' ||
        process.env.RUN_PG_JSON_TESTS === '1' ||
        Boolean(process.env.PGHOST && process.env.PGDATABASE)
    ),
);

const describeIfPG = describe.skipIf(!IS_PG_ENABLED);

/** Subclass exposing protected `TransformExternalSQLClause` for direct SQL translation verification. */
class TestablePostgreSQLDataProvider extends PostgreSQLDataProvider {
    public TransformClause(clause: string, entityInfo: EntityInfo): string {
        return this.TransformExternalSQLClause(clause, entityInfo);
    }
}

function makeTestEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: '00000000-0000-0000-0000-000000000001',
        Name: 'JSONFunctionTestEntity',
        BaseTable: 'JSONFunctionTest',
        BaseView: 'vwJSONFunctionTest',
        SchemaName: '__mj',
        Fields: [
            {
                ID: '00000000-0000-0000-0000-000000000002',
                EntityID: '00000000-0000-0000-0000-000000000001',
                Name: 'Payload',
                Type: 'nvarchar',
                AllowsNull: true,
            },
        ],
    });
}

describeIfPG('PostgreSQLDataProvider ISJSON & JSON_VALUE — live PostgreSQL parity (Findings 170 & 182)', () => {
    let pool: pg.Pool;
    let client: pg.PoolClient;
    let nextRowId = 1;
    const provider = new TestablePostgreSQLDataProvider();
    const entityInfo = makeTestEntityInfo();

    /**
     * Evaluates a translated clause directly against a real PostgreSQL table column (no CTE
     * or `MATERIALIZED` workaround — Finding 182).
     */
    async function evalTranslatedClause<T>(clause: string, payload: string | null): Promise<T | null> {
        const translated = provider.TransformClause(clause, entityInfo);
        const rowId = nextRowId++;
        await client.query(`INSERT INTO pg_json_eval_rows ("ID", "Payload") VALUES ($1, $2)`, [rowId, payload]);
        const res = await client.query<{ Result: T | null }>(
            `SELECT ${translated} AS "Result" FROM pg_json_eval_rows WHERE "ID" = $1`,
            [rowId],
        );
        return res.rows[0]?.Result ?? null;
    }

    beforeAll(async () => {
        pool = new pg.Pool({
            host: PG_HOST,
            port: PG_PORT,
            database: PG_DATABASE,
            user: PG_USER,
            password: PG_PASSWORD,
        });
        client = await pool.connect();
        const ver = await client.query<{ server_version_num: string }>('SHOW server_version_num');
        const major = Math.floor(Number.parseInt(ver.rows[0].server_version_num, 10) / 10000); // PostgreSQL encodes server_version_num as major * 10000 + minor
        expect(major).toBeGreaterThanOrEqual(16);
        await client.query(`CREATE TEMP TABLE pg_json_eval_rows ("ID" int PRIMARY KEY, "Payload" text)`);
    });

    afterAll(async () => {
        client?.release();
        await pool?.end();
    });

    describe('JSON_VALUE scalar-only parity with SQL Server', () => {
        it('returns text for string scalars (single-key and nested paths)', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.name')`, `{"name":"hello"}`),
            ).toBe('hello');
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.a.b')`, `{"a":{"b":"deep-value"}}`),
            ).toBe('deep-value');
        });

        it('returns text for number scalars', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.count')`, `{"count":42}`),
            ).toBe('42');
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.nested.ratio')`, `{"nested":{"ratio":3.14}}`),
            ).toBe('3.14');
        });

        it('returns "true" / "false" text for boolean scalars', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.enabled')`, `{"enabled":true}`),
            ).toBe('true');
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.enabled')`, `{"enabled":false}`),
            ).toBe('false');
        });

        it('returns SQL NULL for JSON null', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.val')`, `{"val":null}`),
            ).toBeNull();
        });

        it('returns SQL NULL for JSON object at target path (SQL Server parity)', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.val')`, `{"val":{"nested":1}}`),
            ).toBeNull();
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.a.b')`, `{"a":{"b":{"nested":1}}}`),
            ).toBeNull();
        });

        it('returns SQL NULL for JSON array at target path (SQL Server parity)', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.val')`, `{"val":[1,2]}`),
            ).toBeNull();
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.a.b')`, `{"a":{"b":[1,2]}}`),
            ).toBeNull();
        });

        it('returns SQL NULL for missing path', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.missing')`, `{"other":"x"}`),
            ).toBeNull();
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.a.missing')`, `{"a":{"other":"x"}}`),
            ).toBeNull();
        });

        it('returns SQL NULL for SQL NULL input', async () => {
            expect(
                await evalTranslatedClause<string>(`JSON_VALUE(Payload, '$.val')`, null),
            ).toBeNull();
        });
    });

    describe('ISJSON parity with SQL Server (PostgreSQL 16+ pg_input_is_valid)', () => {
        it('returns 1 for valid JSON object', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `{"a":1}`)).toBe(1);
        });

        it('returns 1 for valid JSON array', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `[1,2]`)).toBe(1);
        });

        it('returns 0 for malformed JSON', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `{oops`)).toBe(0);
        });

        it('returns 0 for plain string', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `not-json`)).toBe(0);
        });

        it('returns 0 for empty string', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, ``)).toBe(0);
        });

        it('returns 0 for bare JSON scalar', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `42`)).toBe(0);
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `true`)).toBe(0);
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `"quoted"`)).toBe(0);
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, `null`)).toBe(0);
        });

        it('returns SQL NULL for SQL NULL input', async () => {
            expect(await evalTranslatedClause<number>(`ISJSON(Payload)`, null)).toBeNull();
        });
    });

    describe('combined ISJSON-guarded JSON_VALUE filter', () => {
        const guardedClause = `CASE WHEN ISJSON(Payload) = 1 THEN JSON_VALUE(Payload, '$.GraphOverlay.Enabled') ELSE NULL END`;

        it('extracts scalar when valid and safely returns SQL NULL on malformed JSON, objects, arrays, or NULL', async () => {
            expect(
                await evalTranslatedClause<string>(guardedClause, `{"GraphOverlay":{"Enabled":true}}`),
            ).toBe('true');
            expect(
                await evalTranslatedClause<string>(guardedClause, `{oops`),
            ).toBeNull();
            expect(
                await evalTranslatedClause<string>(guardedClause, `{"GraphOverlay":{"Enabled":{"nested":1}}}`),
            ).toBeNull();
            expect(
                await evalTranslatedClause<string>(guardedClause, `{"GraphOverlay":{"Enabled":[1,2]}}`),
            ).toBeNull();
            expect(
                await evalTranslatedClause<string>(guardedClause, null),
            ).toBeNull();
        });

        it('filters a real table with malformed/non-scalar rows directly in WHERE across CASE WHEN, unguarded AND, and standalone JSON_VALUE without throwing (Finding 182)', async () => {
            await client.query(`CREATE TEMP TABLE pg_json_parity_test ("ID" int PRIMARY KEY, "Payload" text)`);
            await client.query(
                `INSERT INTO pg_json_parity_test ("ID", "Payload") VALUES
                    (1, '{"GraphOverlay":{"Enabled":"true","Tag":"alpha"}}'),
                    (2, '{"GraphOverlay":{"Enabled":true}}'),
                    (3, '{"GraphOverlay":{"Enabled":false}}'),
                    (4, '{"GraphOverlay":{"Enabled":42}}'),
                    (5, '{"GraphOverlay":{"Enabled":{"nested":true}}}'),
                    (6, '{"GraphOverlay":{"Enabled":[true]}}'),
                    (7, '{"GraphOverlay":{"Enabled":null}}'),
                    (8, '{"Other":{"Key":"val"}}'),
                    (9, '{oops'),
                    (10, 'not-json'),
                    (11, ''),
                    (12, '[1, 2, 3]'),
                    (13, '42'),
                    (14, NULL)`,
            );

            // 1. Guarded CASE WHEN ISJSON(...) = 1 THEN JSON_VALUE(...) ELSE NULL END = 'true'
            const caseWhere = provider.TransformClause(
                `CASE WHEN ISJSON(Payload) = 1 THEN JSON_VALUE(Payload, '$.GraphOverlay.Enabled') ELSE NULL END = 'true'`,
                entityInfo,
            );
            const caseRes = await client.query<{ ID: number }>(
                `SELECT "ID" FROM pg_json_parity_test WHERE ${caseWhere} ORDER BY "ID"`,
            );
            expect(caseRes.rows.map((r) => r.ID)).toEqual([1, 2]);

            // 2. Unguarded AND shape (planner may reorder AND predicates) — must NEVER throw on malformed rows!
            const andWhere = provider.TransformClause(
                `ISJSON(Payload) = 1 AND JSON_VALUE(Payload, '$.GraphOverlay.Enabled') = 'true'`,
                entityInfo,
            );
            const andRes = await client.query<{ ID: number }>(
                `SELECT "ID" FROM pg_json_parity_test WHERE ${andWhere} ORDER BY "ID"`,
            );
            expect(andRes.rows.map((r) => r.ID)).toEqual([1, 2]);

            // 3. Standalone JSON_VALUE against malformed rows — number scalar = '42' and NULL parity for object/array/json-null/missing/malformed/SQL-NULL
            const numWhere = provider.TransformClause(`JSON_VALUE(Payload, '$.GraphOverlay.Enabled') = '42'`, entityInfo);
            const numRes = await client.query<{ ID: number }>(
                `SELECT "ID" FROM pg_json_parity_test WHERE ${numWhere} ORDER BY "ID"`,
            );
            expect(numRes.rows.map((r) => r.ID)).toEqual([4]);

            const nullWhere = provider.TransformClause(`JSON_VALUE(Payload, '$.GraphOverlay.Enabled') IS NULL`, entityInfo);
            const nullRes = await client.query<{ ID: number }>(
                `SELECT "ID" FROM pg_json_parity_test WHERE ${nullWhere} ORDER BY "ID"`,
            );
            expect(nullRes.rows.map((r) => r.ID)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
        });
    });
});
