/**
 * The text of the statements that change a computed column and the views over it. What they do is
 * checked against a live PostgreSQL in declared-columns-change.integration.test.ts.
 */
import { describe, it, expect } from 'vitest';
import type { ColumnChange } from '../Database/declared-columns/computed-columns';
import { SQLServerColumnBlockerSQL, SQLServerColumnChangeSQL } from '../Database/providers/sqlserver/computedColumnChange';
import { PostgreSQLColumnBlockerSQL, PostgreSQLColumnChangeSQL } from '../Database/providers/postgresql/computedColumnChange';

const TARGET = { Schema: 'app', Table: 'Cat', Column: 'Label' };
const REPLACE: ColumnChange = { ...TARGET, Drop: true, Add: { SQL: "CONCAT([Name], 'a')", Type: 'text' } };
const ADD: ColumnChange = { ...REPLACE, Drop: false };
const DROP: ColumnChange = { ...TARGET, Drop: true };

/** Fails unless every part is there, in this order. */
function expectInOrder(sql: string, parts: string[]): void {
    let from = 0;
    for (const part of parts) {
        const at = sql.indexOf(part, from);
        expect(at, `"${part}" after position ${from}`).toBeGreaterThanOrEqual(from);
        from = at + part.length;
    }
}

describe('SQLServerColumnChangeSQL', () => {
    it('checks, changes the table, finds the readers and refreshes them, in one transaction', () => {
        expectInOrder(SQLServerColumnChangeSQL(REPLACE), [
            'SET XACT_ABORT ON;', 'BEGIN TRY', 'BEGIN TRANSACTION;', 'IF @blocker IS NOT NULL',
            'ALTER TABLE [app].[Cat] DROP COLUMN [Label]', "ALTER TABLE [app].[Cat] ADD [Label] AS (CONCAT([Name], ''a''))",
            'sys.sql_expression_dependencies', 'sys.sp_refreshsqlmodule', 'COMMIT TRANSACTION;', 'BEGIN CATCH',
        ]);
    });

    it('a failure rolls back an open transaction, restores the setting and raises the name of the view', () => {
        expectInOrder(SQLServerColumnChangeSQL(REPLACE), [
            'BEGIN CATCH', "@current + N' cannot be refreshed: '", 'IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;',
            'IF @abortWasOn = 0 SET XACT_ABORT OFF;', "REPLACE(LEFT(@message, 1000), N'%', N'%%')", 'THROW 51000, @message, 1;',
        ]);
    });

    it('refreshes views after an add and a drop too; only a drop has anything to refuse', () => {
        for (const change of [ADD, DROP]) expect(SQLServerColumnChangeSQL(change)).toContain('sys.sp_refreshsqlmodule');
        expect(SQLServerColumnChangeSQL(DROP)).toContain('IF @blocker IS NOT NULL');
        expect(SQLServerColumnChangeSQL(ADD)).not.toContain('IF @blocker IS NOT NULL');
    });

    it('saves the column\'s extended properties before a replacement and adds them after', () => {
        expectInOrder(SQLServerColumnChangeSQL(REPLACE), [
            'BEGIN TRANSACTION;', 'INSERT @properties (Name, Value)', 'DROP COLUMN [Label]', 'ADD [Label] AS',
            'sys.sp_addextendedproperty', "@level1name = 'Cat'", "@level2name = 'Label'", 'COMMIT TRANSACTION;',
        ]);
        for (const change of [ADD, DROP]) expect(SQLServerColumnChangeSQL(change)).not.toContain('extendedproperty');
    });

    it.each([
        ['an index or unique constraint', 'sys.index_columns'],
        ['statistics', 's.user_created = 1'],
        ['a full-text index', 'sys.fulltext_index_columns'],
        ['a foreign key', 'sys.foreign_key_columns'],
        ['a check constraint or schema-bound view', 'd.referenced_minor_id = @columnId'],
        ['a grant', 'sys.database_permissions'],
    ])('looks for %s before a drop', (_what, catalog) => {
        expect(SQLServerColumnChangeSQL(DROP)).toContain(catalog);
        expect(SQLServerColumnBlockerSQL(TARGET, [])).toContain(catalog);
    });

    it('follows synonyms and inline functions, and skips schema-bound views', () => {
        const sql = SQLServerColumnChangeSQL(REPLACE);
        expect(sql).toContain("o.type IN ('V', 'IF')");
        expect(sql).toContain('FROM sys.synonyms s');
        expect(sql).toContain('WHEN m.is_schema_bound = 0 THEN 1');
    });

    it.each(['\nGO\n', '\r\n  go  \r\n', '\rGO\r'])('never has a line with only GO, whatever the expression holds (%j)', separator => {
        const sql = SQLServerColumnChangeSQL({ ...REPLACE, Add: { SQL: `CONCAT(Name, N'${separator}·')` } });
        expect(sql.split(/\r\n|\r|\n/).filter(line => /^\s*GO\s*$/i.test(line))).toEqual([]);
        expect(sql).toContain("+ N'·''))'");
        expect(sql).toContain(separator.includes('\n') ? 'NCHAR(10)' : 'NCHAR(13)');
    });

    it('quotes names inside literals', () => {
        expect(SQLServerColumnChangeSQL({ ...DROP, Table: "O'Cat]", Column: "It's" }))
            .toContain("ALTER TABLE [app].[O''Cat]]] DROP COLUMN [It''s]");
    });
});

describe('SQLServerColumnBlockerSQL', () => {
    it('leaves out the written views, and treats a view it cannot read as in the way', () => {
        const sql = SQLServerColumnBlockerSQL(TARGET, [{ Schema: 'app', Name: "vw'Cat" }]);
        expect(sql).toContain("UPDATE @nodes SET Done = 1 WHERE ID IN (OBJECT_ID('[app].[vw''Cat]', N'V'));");
        expect(sql).toContain('MAX(CAST(e.is_incomplete AS int)) = 0');
        expect(sql).toContain('IF @named IS NULL SET @blocker');
        expect(SQLServerColumnBlockerSQL(TARGET, [])).not.toContain('ID IN ()');
    });
});

describe('PostgreSQLColumnChangeSQL', () => {
    it('an add is the plain ALTER TABLE', () => {
        expect(PostgreSQLColumnChangeSQL(ADD)).toBe(`ALTER TABLE "app"."Cat" ADD COLUMN "Label" text GENERATED ALWAYS AS (CONCAT([Name], 'a')) STORED`);
    });

    it('a replacement refuses first, then saves, drops, changes and restores, in one DO block', () => {
        const sql = PostgreSQLColumnChangeSQL(REPLACE);
        expect(sql).toMatch(/^DO \$mj_column\$\n[\s\S]*\nEND \$mj_column\$$/);
        expectInOrder(sql, [
            'LOCK TABLE "app"."Cat" IN ACCESS EXCLUSIVE MODE;', "attgenerated <> ''", 'aclexplode(cols.attacl)', 'dependent_objects_still_exist',
            'WITH RECURSIVE', 'a.attacl', 'dependent_objects_still_exist', 'These need each other', 'pg_get_viewdef', 'pg_get_functiondef',
            "format('DROP %s %s'", 'EXECUTE \'ALTER TABLE "app"."Cat" DROP COLUMN "Label"\'', 'GENERATED ALWAYS AS', 'OWNER TO', 'REVOKE ALL ON', "-> 'Grants'",
            "-> 'Access'", 'lanvalidator', 'EXCEPTION WHEN OTHERS', 'cannot be put back',
        ]);
    });

    it('saves the column\'s comment before a replacement and restores it after', () => {
        expectInOrder(PostgreSQLColumnChangeSQL(REPLACE), ['INTO v_comments', 'DROP COLUMN "Label"', 'ADD COLUMN "Label"', 'FOREACH v_sql IN ARRAY v_comments']);
        for (const change of [ADD, DROP]) expect(PostgreSQLColumnChangeSQL(change)).not.toContain('v_comments');
    });

    it('never drops with CASCADE', () => {
        for (const change of [REPLACE, DROP]) expect(PostgreSQLColumnChangeSQL(change)).not.toMatch(/\bCASCADE\b(?!:)/);
    });

    it('a drop refuses every dependent, views included, and restores nothing', () => {
        const sql = PostgreSQLColumnChangeSQL(DROP);
        expectInOrder(sql, ['LOCK TABLE', 'FROM deps WHERE TRUE', 'dependent_objects_still_exist', 'DROP COLUMN "Label"']);
        expect(sql).not.toContain('pg_get_viewdef');
        expect(PostgreSQLColumnChangeSQL(REPLACE)).toContain('FROM deps WHERE view_oid IS NULL');
    });

    it('uses a quoting tag the expression does not contain', () => {
        const sql = PostgreSQLColumnChangeSQL({ ...REPLACE, Add: { SQL: "'$mj_column$ $mj_column_$'", Type: 'text' } });
        expect(sql.startsWith('DO $mj_column__$\n')).toBe(true);
        expect(sql.endsWith('END $mj_column__$')).toBe(true);
    });
});

describe('PostgreSQLColumnBlockerSQL', () => {
    it('leaves out the written views, but not what reads the column through them', () => {
        const sql = PostgreSQLColumnBlockerSQL(TARGET, [{ Schema: 'app', Name: 'vwCat' }]);
        expect(sql).toContain(`view_oid <> ALL (ARRAY[to_regclass('"app"."vwCat"')]::oid[])`);
        expect(sql).toContain(`a.attrelid = ANY (ARRAY[to_regclass('"app"."vwCat"')]::oid[]) AND a.attname = 'Label'`);
    });
});
