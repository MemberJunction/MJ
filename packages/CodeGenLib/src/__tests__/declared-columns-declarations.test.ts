/**
 * Reading declarations: `Configuration.AdditionalSchemaInfo` merged with the external file, the
 * shape checks on a declared column, and which columns apply (design §3, §6, §7).
 */
import { describe, it, expect } from 'vitest';
import type { IDeclaredColumn, IDeclaredColumnRecord, IEntityAdditionalSchemaInfo } from '@memberjunction/core';
import { DeclarationError, ExpressionFor, ParseDeclaredColumn } from '../Database/declared-columns/column-declaration';
import { ParseEntityDeclarations } from '../Database/declared-columns/entity-declarations';
import { ResolveDeclaredColumns, type ColumnDeclarationInputs } from '../Database/declared-columns/resolve-columns';
import {
    FileColumnDeclarations, FileTableFor, FileTables, IsFieldSettingsEntry, MergeSchemaDeclarations,
    type DeclaringEntity, type SchemaInfoConfig,
} from '../Database/declared-columns/schema-declarations';

function declaring(info: IEntityAdditionalSchemaInfo, extra: Partial<DeclaringEntity> = {}): DeclaringEntity {
    return { Name: 'Cats', SchemaName: 'app', BaseTable: 'Cat', AdditionalSchemaInfo: info, ...extra };
}

function merge(file: SchemaInfoConfig | null, entities: DeclaringEntity[]): { result: SchemaInfoConfig; logs: string[] } {
    const logs: string[] = [];
    const result = MergeSchemaDeclarations(file, entities, m => logs.push(m));
    return { result: result ?? {}, logs };
}

type Table = Record<string, Array<Record<string, unknown>>>;
const tableOf = (result: SchemaInfoConfig, schema = 'app', index = 0): Table => (result[schema] as Table[])[index];

describe('FileTables', () => {
    it('is empty for no file', () => {
        expect(FileTables(null)).toEqual([]);
    });

    it('reads the schema-keyed format, skipping section keys, non-lists and entries with no TableName', () => {
        const tables = FileTables({
            $schema: 'x', VirtualEntities: [{ TableName: 'no' }], Schemas: [{ TableName: 'no' }],
            app: [{ TableName: 'Cat' }, { Name: 'no table' }, 'text'], other: 'not a list',
        });
        expect(tables.map(t => `${t.SchemaName}.${t.Table.TableName}`)).toEqual(['app.Cat']);
    });

    it('reads the flat Tables format, defaulting the schema to dbo', () => {
        const tables = FileTables({ Tables: [{ TableName: 'Cat', SchemaName: 'app' }, { TableName: 'Dog' }, { SchemaName: 'app' }] });
        expect(tables.map(t => `${t.SchemaName}.${t.Table.TableName}`)).toEqual(['app.Cat', 'dbo.Dog']);
    });

    it('finds a table ignoring case and spaces', () => {
        expect(FileTableFor({ App: [{ TableName: 'CAT ' }] }, 'app', 'cat')).toEqual({ TableName: 'CAT ' });
        expect(FileTableFor({ app: [{ TableName: 'Cat' }] }, 'app', 'dog')).toBeUndefined();
    });
});

describe('MergeSchemaDeclarations (§7)', () => {
    it('returns the file unchanged, even null, when no entity declares anything', () => {
        const file = { app: [] };
        expect(MergeSchemaDeclarations(file, [], () => undefined)).toBe(file);
        expect(MergeSchemaDeclarations(null, [], () => undefined)).toBeNull();
    });

    it.each([
        ['ForeignKeys', 'ForeignKeys', 'FieldName', 'Foreign key'],
        ['OrganicKeys', 'OrganicKeys', 'Name', 'Organic key'],
        ['ProposedIndexes', 'ProposedIndexes', 'Name', 'Proposed index'],
        ['ValueLists', 'Fields', 'FieldName', 'Value list'],
    ])('%s: gives the same result as the file, merges by key, and Configuration wins whole', (section, fileKey, key, label) => {
        const entry = { [key]: 'Alpha', From: 'metadata' };
        const alone = merge(null, [declaring({ [section]: [entry] })]);
        expect(tableOf(alone.result)[fileKey]).toEqual([entry]);
        expect(tableOf(alone.result).TableName).toBe('Cat');
        expect(alone.logs).toEqual([]);

        const file = { app: [{ TableName: 'Cat', [fileKey]: [{ [key]: ' ALPHA ', From: 'file', Extra: 1 }, { [key]: 'Beta' }, { other: true }] }] };
        const both = merge(file, [declaring({ [section]: [entry] })]);
        expect(tableOf(both.result)[fileKey]).toEqual([{ [key]: 'Beta' }, { other: true }, entry]);
        expect(both.logs).toHaveLength(1);
        expect(both.logs[0]).toContain(`${label} "alpha" on Cats`);
    });

    it('PrimaryKey is a single entry that replaces the file\'s, with a log only when the file had one', () => {
        const declared = declaring({ PrimaryKey: [{ FieldName: 'B' }] });
        const both = merge({ app: [{ TableName: 'Cat', PrimaryKey: [{ FieldName: 'A' }] }] }, [declared]);
        expect(tableOf(both.result).PrimaryKey).toEqual([{ FieldName: 'B' }]);
        expect(both.logs).toHaveLength(1);
        expect(merge(null, [declared]).logs).toEqual([]);
    });

    it('a value list never replaces a field setting of the same field', () => {
        const setting = { Name: 'Color', Field: { Description: 'x' } };
        const both = merge({ app: [{ TableName: 'Cat', Fields: [setting] }] }, [declaring({ ValueLists: [{ FieldName: 'Color', ValueListType: 'List', PossibleValues: [] }] })]);
        expect(tableOf(both.result).Fields).toEqual([setting, { FieldName: 'Color', ValueListType: 'List', PossibleValues: [] }]);
        expect(both.logs).toEqual([]);
    });

    it('keeps the file\'s top-level sections and other tables, converting the flat format', () => {
        const file = { Tables: [{ TableName: 'Dog', SchemaName: 'app' }], VirtualEntities: [{ ViewName: 'v' }], Schemas: [] };
        const { result } = merge(file, [declaring({ PrimaryKey: [{ FieldName: 'ID' }] })]);
        expect(result.Tables).toBeUndefined();
        expect(result.VirtualEntities).toEqual([{ ViewName: 'v' }]);
        expect((result.app as Array<{ TableName: string }>).map(t => t.TableName)).toEqual(['Dog', 'Cat']);
    });

    it('keeps the file\'s schema and table spelling for a table it already lists', () => {
        const { result } = merge({ APP: [{ TableName: 'CAT' }] }, [declaring({ PrimaryKey: [{ FieldName: 'ID' }] })]);
        expect(Object.keys(result)).toEqual(['APP']);
        expect(tableOf(result, 'APP').TableName).toBe('CAT');
    });

    it('keeps every section of a table the file lists twice', () => {
        const file = { app: [{ TableName: 'Cat', PrimaryKey: [{ FieldName: 'ID' }] }, { TableName: 'cat', ForeignKeys: [{ FieldName: 'A' }], PrimaryKey: [{ FieldName: 'K' }] }] };
        const { result } = merge(file, [declaring({ ValueLists: [{ FieldName: 'Color', ValueListType: 'List', PossibleValues: [] }] }, { Name: 'Other', BaseTable: 'Other' })]);
        const cats = (result.app as Table[]).filter(t => String(t.TableName).toLowerCase() === 'cat');
        expect(cats).toHaveLength(1);
        expect(cats[0].PrimaryKey).toEqual([{ FieldName: 'ID' }, { FieldName: 'K' }]);
        expect(cats[0].ForeignKeys).toEqual([{ FieldName: 'A' }]);
        expect(FileTableFor(file, 'app', 'Cat')?.ForeignKeys).toEqual([{ FieldName: 'A' }]);
    });

    it('adds no table for an entity with no table section', () => {
        const { result } = merge(null, [declaring({ NewColumns: [] })]);
        expect(result).toEqual({});
    });

    it('ParentEntity replaces the file\'s ISARelationships entry for that child, by entity or table name', () => {
        const file = { ISARelationships: [{ ChildEntity: 'cat', ParentEntity: 'Old' }, { ChildEntity: 'Cats', ParentEntity: 'Older' }, { ChildEntity: 'Dogs', ParentEntity: 'Pets' }] };
        const { result, logs } = merge(file, [declaring({ ParentEntity: 'Pets' })]);
        expect(result.ISARelationships).toEqual([
            { ChildEntity: 'Dogs', ParentEntity: 'Pets' },
            { ChildEntity: 'Cats', ParentEntity: 'Pets', SchemaName: 'app' },
        ]);
        expect(logs).toHaveLength(2);
    });

    it('ParentEntity leaves the entry of a table of that name in another schema', () => {
        const file = { ISARelationships: [{ ChildEntity: 'Cat', SchemaName: 'elsewhere', ParentEntity: 'Old' }, { ChildEntity: 'Cat', SchemaName: 'APP', ParentEntity: 'Older' }] };
        const { result, logs } = merge(file, [declaring({ ParentEntity: 'Pets' })]);
        expect(result.ISARelationships).toEqual([file.ISARelationships[0], { ChildEntity: 'Cats', ParentEntity: 'Pets', SchemaName: 'app' }]);
        expect(logs).toHaveLength(1);
    });

    it('MaterializedBaseView replaces the file\'s entry by entity name, or table in the same or no schema', () => {
        const file = {
            MaterializedBaseViews: [
                { EntityName: 'CATS' },
                { BaseTable: 'Cat' },
                { BaseTable: 'Cat', SchemaName: 'app' },
                { BaseTable: 'Cat', SchemaName: 'elsewhere' },
                { EntityName: 'Dogs' },
            ],
        };
        const { result, logs } = merge(file, [declaring({ MaterializedBaseView: { RefreshSchedule: 'daily' } })]);
        expect(result.MaterializedBaseViews).toEqual([
            { BaseTable: 'Cat', SchemaName: 'elsewhere' },
            { EntityName: 'Dogs' },
            { RefreshSchedule: 'daily', EntityName: 'Cats' },
        ]);
        expect(logs).toHaveLength(3);
    });
});

describe('field settings entries in the file', () => {
    it('tells a setting from a value list', () => {
        expect(IsFieldSettingsEntry({ Name: 'A', Field: {} })).toBe(true);
        expect(IsFieldSettingsEntry({ FieldName: 'A' })).toBe(false);
        expect(IsFieldSettingsEntry({ Name: 'A', Field: [] })).toBe(false);
        expect(IsFieldSettingsEntry(null)).toBe(false);
    });

    it('FileColumnDeclarations gives the table\'s columns and settings only', () => {
        const file = { app: [{ TableName: 'Cat', NewColumns: [{ Name: 'X' }], Fields: [{ Name: 'A', Field: {} }, { FieldName: 'B' }] }] };
        expect(FileColumnDeclarations(file, 'app', 'Cat')).toEqual({ NewColumns: [{ Name: 'X' }], Fields: [{ Name: 'A', Field: {} }] });
        expect(FileColumnDeclarations(file, 'app', 'Dog')).toEqual({ NewColumns: undefined, Fields: [] });
        expect(FileColumnDeclarations({ app: [{ TableName: 'Cat', NewColumns: 'x' }] }, 'app', 'Cat').NewColumns).toBeUndefined();
    });
});

describe('ParseEntityDeclarations', () => {
    const row = (Configuration: string | null, Name = 'Cats') => ({ Name, SchemaName: 'app', BaseTable: 'Cat', Configuration });

    it('loads AdditionalSchemaInfo and skips entities without it', () => {
        const loaded = ParseEntityDeclarations([
            row('{"AdditionalSchemaInfo":{"ParentEntity":"Pets"}}'),
            row(null), row('   '), row('{"Clone":{}}'), row('{"AdditionalSchemaInfo":null}'),
        ]);
        expect(loaded.Unreadable).toEqual([]);
        expect(loaded.Entities).toEqual([declaring({ ParentEntity: 'Pets' })]);
    });

    it('a null section declares nothing', () => {
        expect(ParseEntityDeclarations([row('{"AdditionalSchemaInfo":{"NewColumns":null}}')]).Unreadable).toEqual([]);
    });

    it.each(['{not json', '[1]', '"text"', '{"AdditionalSchemaInfo":[1]}', '{"AdditionalSchemaInfo":"x"}',
        '{"AdditionalSchemaInfo":{"NewColumns":{}}}', '{"AdditionalSchemaInfo":{"Fields":"x"}}', '{"AdditionalSchemaInfo":{"ValueLists":{"a":1}}}'])(
        'reports %s as unreadable rather than as declaring nothing', configuration => {
            expect(ParseEntityDeclarations([row(configuration, 'Bad')])).toEqual({ Entities: [], Unreadable: [{ Name: 'Bad', SchemaName: 'app' }] });
        });
});

const SQL = { Platform: 'sqlserver' as const, SQL: 'Name' };

describe('ParseDeclaredColumn', () => {
    it('keeps every property that was given', () => {
        const column: IDeclaredColumn = { Name: 'Label', Expressions: [SQL], Computed: true, Sources: [{ Entity: 'E', Field: 'F' }], Field: { IsNameField: true } };
        expect(ParseDeclaredColumn({ ...column, Unknown: 1 }, 'Cats')).toEqual(column);
        expect(ParseDeclaredColumn({ Name: 'Label', Expressions: [SQL] }, 'Cats')).toEqual({ Name: 'Label', Expressions: [SQL] });
    });

    it.each<[string, unknown, string]>([
        ['not an object', 'x', '(unnamed)'],
        ['no name', { Expressions: [SQL] }, '"Name" must be'],
        ['a name with a space', { Name: 'My Label', Expressions: [SQL] }, '"Name" must be'],
        ['a name starting with a digit', { Name: '1a', Expressions: [SQL] }, '"Name" must be'],
        ['a reserved name', { Name: '__mj_Label', Expressions: [SQL] }, 'reserved'],
        ['no expressions', { Name: 'A' }, '"Expressions" is empty'],
        ['an empty list', { Name: 'A', Expressions: [] }, '"Expressions" is empty'],
        ['an unknown platform', { Name: 'A', Expressions: [{ Platform: 'mysql', SQL: 'x' }] }, '"Platform" of sqlserver or postgresql'],
        ['blank SQL', { Name: 'A', Expressions: [{ Platform: 'sqlserver', SQL: '  ' }] }, '"Platform" of sqlserver or postgresql'],
        ['two entries for one platform', { Name: 'A', Expressions: [SQL, SQL] }, 'two entries for platform "sqlserver"'],
        ['a Computed that is not a boolean', { Name: 'A', Expressions: [SQL], Computed: 'yes' }, '"Computed" must be'],
        ['Sources that are not a list', { Name: 'A', Expressions: [SQL], Sources: {} }, '"Sources" must be'],
        ['a source with no field', { Name: 'A', Expressions: [SQL], Sources: [{ Entity: 'E' }] }, '"Sources" must be'],
        ['a Field that is not an object', { Name: 'A', Expressions: [SQL], Field: [] }, '"Field" must be'],
    ])('refuses %s', (_what, raw, message) => {
        expect(() => ParseDeclaredColumn(raw, 'Cats')).toThrow(DeclarationError);
        expect(() => ParseDeclaredColumn(raw, 'Cats')).toThrow(message);
    });

    it('ExpressionFor picks the platform\'s entry, else the first', () => {
        const both: IDeclaredColumn = { Name: 'A', Expressions: [SQL, { Platform: 'postgresql', SQL: 'pg' }] };
        expect(ExpressionFor(both, 'postgresql').SQL).toBe('pg');
        expect(ExpressionFor({ Name: 'A', Expressions: [SQL] }, 'postgresql')).toBe(SQL);
    });
});

describe('ResolveDeclaredColumns (§6 table and §7 ownership)', () => {
    const column = (Name: string, sql = 'Name') => ({ Name, Expressions: [{ Platform: 'sqlserver' as const, SQL: sql }] });
    const recorded = (Name: string, DeclaredIn?: 'Metadata' | 'File'): [string, IDeclaredColumnRecord] =>
        [Name, { Declaration: column(Name, 'recorded'), Sources: [], ...(DeclaredIn ? { DeclaredIn } : {}) }];
    const resolve = (inputs: Partial<ColumnDeclarationInputs>) => ResolveDeclaredColumns({
        EntityName: 'Cats', Metadata: undefined, File: undefined, Records: new Map(), RetractRemovedFileColumns: false, ...inputs,
    });
    const names = (result: ReturnType<typeof resolve>) => result.Columns.map(c => `${c.Column.Name}:${c.DeclaredIn}`);

    it('§6 row 1: NewColumns missing builds the column from the record, with a warning', () => {
        const result = resolve({ Records: new Map([recorded('Label', 'Metadata'), recorded('Old')]) });
        expect(names(result)).toEqual(['Label:Metadata', 'Old:Metadata']);
        expect(result.Columns[0].Column.Expressions[0].SQL).toBe('recorded');
        expect(result.Removed).toEqual([]);
        expect(result.Errors).toEqual([]);
        expect(result.Warnings[0]).toContain('not pushed yet');
    });

    it('§6 row 2: a present list adds, changes and drops metadata columns to match', () => {
        const result = resolve({ Metadata: [column('Label', 'new'), column('Added')], Records: new Map([recorded('label', 'Metadata'), recorded('Gone', 'Metadata')]) });
        expect(names(result)).toEqual(['Label:Metadata', 'Added:Metadata']);
        expect(result.Columns[0].Column.Expressions[0].SQL).toBe('new');
        expect(result.Removed).toEqual(['Gone']);
        expect(result.Warnings).toEqual([]);
    });

    it('§6 row 3: an empty list drops every metadata column', () => {
        const result = resolve({ Metadata: [], Records: new Map([recorded('A', 'Metadata'), recorded('B')]) });
        expect(result.Removed).toEqual(['A', 'B']);
        expect(result.Columns).toEqual([]);
    });

    it('a record with no declaration (a foreign-key name copy) is left alone', () => {
        const result = resolve({ Metadata: [], Records: new Map([['Agent', { Sources: [] }]]) });
        expect(result).toEqual({ Columns: [], Removed: [], Warnings: [], Errors: [] });
    });

    it('a core list never drops a file column; a column gone from the file is kept and reported', () => {
        const result = resolve({ Metadata: [], Records: new Map([recorded('Mine', 'File')]) });
        expect(result.Removed).toEqual([]);
        expect(names(result)).toEqual(['Mine:File']);
        expect(result.Warnings[0]).toContain('retractRemovedSoftKeys');
    });

    it('a column gone from the file is removed with retractRemovedSoftKeys', () => {
        const result = resolve({ File: [], Records: new Map([recorded('Mine', 'File')]), RetractRemovedFileColumns: true });
        expect(result.Removed).toEqual(['Mine']);
    });

    it('a metadata column moved to the file is still declared', () => {
        const result = resolve({ Metadata: [], File: [column('Label')], Records: new Map([recorded('Label', 'Metadata')]) });
        expect(names(result)).toEqual(['Label:File']);
        expect(result.Removed).toEqual([]);
    });

    it('the same name in both places follows Configuration and says so', () => {
        const result = resolve({ Metadata: [column('Label', 'core')], File: [column('LABEL', 'mine')] });
        expect(names(result)).toEqual(['Label:Metadata']);
        expect(result.Warnings[0]).toContain('Configuration is used');
    });

    it('reports every bad entry, including a name declared twice in one list', () => {
        const result = resolve({ Metadata: [column('A'), column('a'), { Name: 'B' }, column('C')] });
        expect(names(result)).toEqual(['A:Metadata', 'C:Metadata']);
        expect(result.Errors.map(e => e.ColumnName)).toEqual(['a', 'B']);
        expect(result.Errors[0].message).toContain('declared twice');
    });

    it('reports a record whose stored declaration cannot be read', () => {
        const result = resolve({ Records: new Map([['A', { Declaration: { Name: 'A', Expressions: [] }, Sources: [] }]]) });
        expect(result.Errors).toHaveLength(1);
    });
});
