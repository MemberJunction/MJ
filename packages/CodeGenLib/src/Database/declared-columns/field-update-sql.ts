/**
 * The update of one `EntityField` row. It is logged as a migration, so what it does to
 * `Configuration` is worked out from the value in the database it runs on: only the `DeclaredColumn`
 * key and the keys the declaration sets change, because that row can hold settings and sources this
 * database does not have.
 */
import type { IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { DoBlockSQL } from './do-block';
import type { FieldValue } from './field-settings';
import { NameClaim } from './name-field';

export function SQLLiteral(value: FieldValue, dialect: SQLDialect): string {
    if (value === null) return 'NULL';
    if (typeof value === 'boolean') return dialect.BooleanLiteral(value);
    if (typeof value === 'number') return String(value);
    const text = value instanceof Date ? value.toISOString() : value;
    return `${dialect.StringLiteralPrefix(text)}${dialect.QuoteStringLiteral(text)}`;
}

/** Names an `EntityField` row the same way on every database. */
export interface FieldKey {
    EntityID: string;
    Name: string;
}

/**
 * What to do with the stored `DeclaredColumn` record. `combine` adds the sources of `Record` to those
 * stored, and keeps the declaration that `Declaration` names; a stored record whose sources cannot be
 * read is left alone, since the server hides that column from everyone. `replace` writes `Record` as
 * it is, which is right only once nothing gives the values of an earlier expression any more.
 */
export type RecordChange =
    | { Kind: 'combine'; Record: IDeclaredColumnRecord; Declaration: 'stored' | 'next' }
    | { Kind: 'replace'; Record: IDeclaredColumnRecord }
    | { Kind: 'clear' };

/** A change of `EntityField.Configuration` that leaves every other key as it is. */
export interface ConfigurationPatch {
    /** Other keys the declaration sets. `DeclaredColumn` among them is ignored. */
    Keys?: Record<string, unknown> | null;
    /** Left out when the record stays as it is. */
    Record?: RecordChange;
}

/** The keys a patch sets, as name and JSON text. */
function keysOf(patch: ConfigurationPatch): Array<[string, unknown]> {
    return Object.entries(patch.Keys ?? {}).filter(([key, value]) => key !== 'DeclaredColumn' && value !== undefined);
}

/** `document` with one key set. `JSON_MODIFY` deletes a key it is given NULL for, so null takes two steps. */
function setKeyTSQL(document: string, key: string, value: unknown, dialect: SQLDialect): string {
    const path = SQLLiteral(`$.${JSON.stringify(key)}`, dialect);
    if (value === null) return `JSON_MODIFY(JSON_MODIFY(${document}, ${path}, ''), ${SQLLiteral(`strict $.${JSON.stringify(key)}`, dialect)}, NULL)`;
    if (typeof value === 'boolean') return `JSON_MODIFY(${document}, ${path}, CAST(${value ? 1 : 0} AS bit))`;
    if (typeof value === 'object') return `JSON_MODIFY(${document}, ${path}, JSON_QUERY(${SQLLiteral(JSON.stringify(value), dialect)}))`;
    return `JSON_MODIFY(${document}, ${path}, ${typeof value === 'number' ? value : SQLLiteral(String(value), dialect)})`;
}

/** The stored sources `r.Sources` and those of `next` that are missing there, as one JSON array. */
const combinedSourcesTSQL = (next: string): string => `LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(${next}, '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'`;

/** `k.Doc`, the document with its keys set, with the record changed as well. */
function recordTSQL(change: RecordChange | undefined, dialect: SQLDialect): string {
    if (!change) return 'k.Doc';
    if (change.Kind === 'clear') return `JSON_MODIFY(k.Doc, '$.DeclaredColumn', NULL)`;
    const next = SQLLiteral(JSON.stringify(change.Record), dialect);
    if (change.Kind === 'replace') return `JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(${next}))`;
    return `CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(${change.Declaration === 'stored' ? 'r.Record' : next}, '$.Sources', JSON_QUERY(${combinedSourcesTSQL(next)}))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(${next}))
        ELSE k.Doc END`;
}

/**
 * The new value as a T-SQL expression. `ISJSON` also accepts a list, and the test for an object is
 * newer than SQL Server 2019, so the first character decides. Everything reads `d.Doc`, which is NULL
 * for text that is no object, because SQL Server may calculate a condition's parts in any order.
 */
function configurationTSQL(patch: ConfigurationPatch, dialect: SQLDialect): string {
    const stored = dialect.QuoteIdentifier('Configuration');
    const trimmed = `LTRIM(REPLACE(REPLACE(REPLACE(${stored}, NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' '))`;
    const withKeys = keysOf(patch).reduce((document, [key, value]) => setKeyTSQL(document, key, value, dialect), 'd.Doc');
    const reads = patch.Record?.Kind === 'combine'
        ? `\n    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r`
        : '';
    return `(SELECT CASE WHEN d.Doc IS NULL THEN ${stored} WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(${trimmed}, N'') = N'' THEN N'{}' WHEN ISJSON(${stored}) = 1 AND LEFT(${trimmed}, 1) = N'{' THEN ${stored} END AS Doc) d
    CROSS APPLY (SELECT ${withKeys} AS Doc) k${reads}
    CROSS APPLY (SELECT ${recordTSQL(patch.Record, dialect)} AS Doc) p)`;
}

/** The statements that change the record inside the document `v_doc`. */
function recordPLpgSQL(change: RecordChange | undefined, dialect: SQLDialect): string {
    if (!change) return '';
    if (change.Kind === 'clear') return `v_doc := v_doc - 'DeclaredColumn';`;
    const next = `${SQLLiteral(JSON.stringify(change.Record), dialect)}::jsonb`;
    if (change.Kind === 'replace') return `v_doc := v_doc || jsonb_build_object('DeclaredColumn', ${next});`;
    return `v_record := v_doc -> 'DeclaredColumn';
        IF v_record IS NULL THEN
            v_doc := v_doc || jsonb_build_object('DeclaredColumn', ${next});
        ELSIF jsonb_typeof(v_record -> 'Sources') = 'array' THEN
            v_doc := v_doc || jsonb_build_object('DeclaredColumn', ${change.Declaration === 'stored' ? 'v_record' : next} || jsonb_build_object('Sources', v_record -> 'Sources' || (
                SELECT COALESCE(jsonb_agg(n), '[]') FROM jsonb_array_elements(${next} -> 'Sources') n
                WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_record -> 'Sources') s
                    WHERE lower(s ->> 'Entity') = lower(n ->> 'Entity') AND lower(s ->> 'Field') = lower(n ->> 'Field')
                        AND COALESCE(s ->> 'OtherRows', 'false') = COALESCE(n ->> 'OtherRows', 'false')))));
        END IF;`;
}

/**
 * The whole update as a `DO` block: before version 16, PostgreSQL can only tell whether text is JSON
 * by trying to read it.
 */
function patchPLpgSQL(table: string, where: string, assignments: string[], patch: ConfigurationPatch, dialect: SQLDialect): string {
    const stored = dialect.QuoteIdentifier('Configuration');
    const keys = keysOf(patch);
    const setKeys = keys.length > 0 ? `v_doc := v_doc || ${SQLLiteral(JSON.stringify(Object.fromEntries(keys)), dialect)}::jsonb;\n        ` : '';
    const declarations = ['v_text text;', 'v_doc jsonb;', ...(patch.Record?.Kind === 'combine' ? ['v_record jsonb;'] : [])];
    return DoBlockSQL('mj_field', declarations.join('\n    '), `SELECT ${stored} INTO v_text FROM ${table} WHERE ${where} FOR UPDATE;
    BEGIN
        v_doc := COALESCE(NULLIF(btrim(v_text, E' \\t\\r\\n'), ''), '{}')::jsonb;
    EXCEPTION WHEN data_exception OR program_limit_exceeded THEN
        NULL;
    END;
    IF jsonb_typeof(v_doc) = 'object' THEN
        ${setKeys}${recordPLpgSQL(patch.Record, dialect)}
        v_text := NULLIF(v_doc, '{}')::text;
    END IF;
    UPDATE ${table} SET ${[...assignments, `${stored} = v_text`].join(', ')} WHERE ${where};`);
}

/**
 * Takes the name mark from a field CodeGen only guessed. The statement is logged as a migration, and
 * on another database the same field can be the name a person chose, so it tests that there too.
 */
export function ReleaseGuessedNameSQL(field: FieldKey, schema: string, dialect: SQLDialect): string {
    return `${UpdateFieldSQL(field, { IsNameField: false }, schema, dialect)} AND ${dialect.QuoteIdentifier('AutoUpdateIsNameField')} = ${dialect.BooleanLiteral(true)}`;
}

/**
 * An update of one field row, found by entity and name: the statement is logged as a migration, and
 * another database can have the same field under another ID. A stored `Configuration` that is not a
 * JSON object is left as it is, and the other columns are still written.
 */
export function UpdateFieldSQL(field: FieldKey, sets: Record<string, FieldValue | NameClaim>, schema: string, dialect: SQLDialect, configuration?: ConfigurationPatch): string {
    const table = dialect.QuoteSchema(schema, 'EntityField');
    const where = `${dialect.QuoteIdentifier('EntityID')} = ${SQLLiteral(field.EntityID, dialect)} AND ${dialect.QuoteIdentifier('Name')} = ${SQLLiteral(field.Name, dialect)}`;
    const assignments = Object.entries(sets).map(([column, value]) => `${dialect.QuoteIdentifier(column)} = ${value instanceof NameClaim ? value.SQL(table, dialect) : SQLLiteral(value, dialect)}`);
    if (configuration && dialect.PlatformKey === 'postgresql') return patchPLpgSQL(table, where, assignments, configuration, dialect);
    if (configuration) assignments.push(`${dialect.QuoteIdentifier('Configuration')} = ${configurationTSQL(configuration, dialect)}`);
    return `UPDATE ${table} SET ${assignments.join(', ')} WHERE ${where}`;
}
