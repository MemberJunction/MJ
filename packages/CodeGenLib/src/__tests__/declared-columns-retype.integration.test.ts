/**
 * PostgreSQL's field refresh when the expression of a declared column gives another type. A view column
 * keeps the type its field row was created with, except when CodeGen composed the column itself. Set
 * `MJ_TEST_PG_URL` to a database with the MJ schema to run it; otherwise it is skipped. Everything is
 * rolled back.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import type { IDeclaredColumnRecord } from '@memberjunction/core';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { BuildMetadataSupportObjectsSQL } from '../Database/providers/postgresql/metadataSupportObjects';
import { PlanFieldChanges, type FieldRow } from '../Database/declared-columns/field-settings';

const { MJ_TEST_PG_URL } = process.env;
const LIVE_TIMEOUT_MS = 120_000; // the refresh reads the whole catalog
const S = 'zz_retype';
const ENTITY = 'dc000000-0000-4000-8000-0000000000e1';
const fieldID = (n: number) => `dc000000-0000-4000-8000-0000000000f${n}`;

const Sources = [{ Entity: 'ZZ Widgets', Field: 'Qty' }];
const declared: IDeclaredColumnRecord = { Declaration: { Name: 'Shown', Expressions: [{ Platform: 'postgresql', SQL: 'Qty' }] }, DeclaredIn: 'Metadata', Sources };

/** Each view column, the record its field holds, and whether the refresh takes the view's type and nullability. */
const COLUMNS: Array<{ Name: string; Configuration: string | null; Type: boolean; AllowsNull: boolean }> = [
    { Name: 'Shown', Configuration: JSON.stringify({ DeclaredColumn: declared }), Type: true, AllowsNull: true },
    // The name of a foreign key takes its nullability from the key, never from the view.
    { Name: 'Copied', Configuration: JSON.stringify({ DeclaredColumn: { Sources } }), Type: true, AllowsNull: false },
    { Name: 'Plain', Configuration: null, Type: false, AllowsNull: false },
    { Name: 'NotJSON', Configuration: '{"DeclaredColumn":{"Declaration":', Type: false, AllowsNull: false },
];

describe.runIf(MJ_TEST_PG_URL)('the PostgreSQL field refresh of a declared column', () => {
    const db = new Client({ connectionString: MJ_TEST_PG_URL });
    const view = async (expression: string) => {
        await db.query(`DROP VIEW IF EXISTS ${S}."vwWidgets"`);
        await db.query(`CREATE VIEW ${S}."vwWidgets" AS SELECT w."ID", w."Qty", ${COLUMNS.map(c => `${expression} AS "${c.Name}"`).join(', ')} FROM ${S}."Widget" w`);
    };
    const refresh = async (): Promise<string[]> => {
        const { rows } = await db.query<{ EntityFieldName: string }>(`SELECT * FROM __mj."spUpdateExistingEntityFieldsFromSchema"('', '${ENTITY}', '${S}') WHERE "IsMaterialChange"`);
        return rows.map(r => r.EntityFieldName).sort();
    };
    const fields = async (): Promise<Map<string, FieldRow>> => {
        const { rows } = await db.query<FieldRow>(`SELECT * FROM __mj."EntityField" WHERE "EntityID" = '${ENTITY}'`);
        return new Map(rows.map(r => [String(r.Name), r]));
    };

    beforeAll(async () => {
        await db.connect();
        await db.query('BEGIN');
        await db.query(BuildMetadataSupportObjectsSQL('__mj'));
        await db.query(`CREATE SCHEMA ${S}`);
        await db.query(`CREATE TABLE ${S}."Widget" ("ID" uuid PRIMARY KEY, "Qty" integer NOT NULL)`);
        await db.query(`INSERT INTO __mj."Entity" ("ID", "Name", "SchemaName", "BaseTable", "BaseView") VALUES ('${ENTITY}', 'ZZ Widgets', '${S}', 'Widget', 'vwWidgets')`);
        await view('w."Qty"');
        const rows = [['ID', 'uniqueidentifier', 16, false, null], ['Qty', 'int', 4, false, null], ...COLUMNS.map(c => [c.Name, 'int', 4, true, c.Configuration])];
        for (const [i, [name, type, length, virtual, configuration]] of rows.entries()) {
            await db.query(`INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "Configuration")
                VALUES ($1, $2, $3, $4, $5, $6, 0, 0, false, $7, $8)`, [fieldID(i), ENTITY, i + 1, name, type, length, virtual, configuration]);
        }
    }, LIVE_TIMEOUT_MS);

    afterAll(async () => {
        await db.query('ROLLBACK');
        await db.end();
    });

    it('takes the new type before the settings are checked, keeps the field, and then changes nothing', async () => {
        await refresh();
        const before = await fields();
        expect([before.get('Shown')?.Type, before.get('Shown')?.AllowsNull]).toEqual(['int', true]);

        await view('CAST(w."Qty" AS text)');
        expect(await refresh()).toEqual(['Copied', 'Shown']);

        const after = await fields();
        for (const [i, column] of COLUMNS.entries()) {
            const row = after.get(column.Name)!;
            expect([column.Name, row.ID, row.Type, row.Length]).toEqual([column.Name, fieldID(i + 2), column.Type ? 'nvarchar' : 'int', column.Type ? -1 : 4]);
            expect([column.Name, row.AllowsNull]).toEqual([column.Name, column.AllowsNull]);
        }
        expect(PlanFieldChanges(after.get('Shown')!, { Type: 'nvarchar' }).Mismatches).toEqual([]);
        expect(PlanFieldChanges(after.get('Shown')!, { Type: 'int' }).Mismatches).toHaveLength(1);
        expect(await refresh()).toEqual([]);
    }, LIVE_TIMEOUT_MS);

    it('leaves the nullability of a declared column alone when it is named like a foreign key', async () => {
        await db.query(`UPDATE __mj."EntityField" SET "Name" = 'ShownID', "RelatedEntityID" = '${ENTITY}' WHERE "ID" = '${fieldID(1)}'`);
        await db.query(`UPDATE __mj."EntityField" SET "AllowsNull" = true WHERE "ID" IN ('${fieldID(2)}', '${fieldID(4)}')`);
        await db.query(new PostgreSQLCodeGenProvider().getFixVirtualFieldNullabilitySQL('__mj'));
        expect((await fields()).get('Shown')?.AllowsNull).toBe(true);
        await db.query(`UPDATE __mj."EntityField" SET "Name" = 'PlainID' WHERE "ID" = '${fieldID(1)}'`);
        await db.query(new PostgreSQLCodeGenProvider().getFixVirtualFieldNullabilitySQL('__mj'));
        expect((await fields()).get('Plain')?.AllowsNull).toBe(false);
    });
});
