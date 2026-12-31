/**
 * Composing one declared expression into SQL and sources (design §4), and the plan and statements
 * for `Computed` columns. The real SQL parser is used throughout.
 */
import { describe, it, expect } from 'vitest';
import type { IColumnSource, IDeclaredColumn, IDeclaredColumnRecord, IDeclaredColumnSource } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import type { DeclaredColumnKind } from '@memberjunction/sql-parser';
import { DeclarationError, type ColumnPlatform } from '../Database/declared-columns/column-declaration';
import { ComposeColumnSQL, UniqueSources, type ColumnSQLContext, type SourceEntity, type ViewColumn } from '../Database/declared-columns/column-sql';
import { ColumnKindOf, EntityForTable, NamesView, SourceEntityOf } from '../Database/declared-columns/view-columns';
import {
    AlterStatements, ExpressionTypeSQL, PlanComputedColumns, TableColumnsSQL,
    type ColumnChange, type ComputedColumnInputs, type ExpressionOrigin,
} from '../Database/declared-columns/computed-columns';
import { restoreMetadata, useMetadata } from './fixtures/declared-columns';

const src = (Entity: string, Field: string): IColumnSource => ({ Entity, Field });
const otherRows = (Entity: string, Field: string): IDeclaredColumnSource => ({ Entity, Field, OtherRows: true });

function view(Name: string, SQL: string, Kind: DeclaredColumnKind, Sources: IColumnSource[] = [src('Cats', Name)]): [string, ViewColumn] {
    return [Name.toLowerCase(), { Name, SQL, Kind, Sources }];
}

function source(Name: string, columns: string[], IsView = false): SourceEntity {
    return { Name, IsView, PrimaryKey: 'ID', Columns: new Map(columns.map(c => [c.toLowerCase(), { Name: c, Kind: 'text' as const }])) };
}

const ENTITIES: Record<string, SourceEntity> = {
    Toy: source('Toys', ['ID', 'Name', 'CatID']),
    Cat: source('Cats', ['ID', 'Name']),
};

function context(platform: ColumnPlatform = 'sqlserver', extra: Partial<ColumnSQLContext> = {}): ColumnSQLContext {
    return {
        EntityName: 'Cats',
        Platform: platform,
        ViewColumns: new Map([
            view('ID', 'c.[ID]', 'other'),
            view('Name', 'c.[Name]', 'text'),
            view('Age', 'c.[Age]', 'integer'),
            view('Owner', 'appOwner_OwnerID.[Name]', 'text', [src('Cats', 'Owner'), src('Cats', 'OwnerID'), src('Owners', 'Name')]),
        ]),
        OwnDeclared: new Set(['label', 'other']),
        EntityForTable: table => ENTITIES[table.Table.replace(/^vw/, '')] ?? null,
        EntityByName: name => Object.values(ENTITIES).find(e => e.Name.toLowerCase() === name.toLowerCase()) ?? null,
        ...extra,
    };
}

function declared(sql: string, extra: Partial<IDeclaredColumn> = {}, platform: ColumnPlatform = 'sqlserver'): IDeclaredColumn {
    return { Name: 'Label', Expressions: [{ Platform: platform, SQL: sql }], ...extra };
}

const compose = (sql: string, extra: Partial<IDeclaredColumn> = {}, platform: ColumnPlatform = 'sqlserver') =>
    ComposeColumnSQL(declared(sql, extra, platform), context(platform));

describe('ComposeColumnSQL: parsed expressions', () => {
    const NAME = "NULLIF(CONCAT_WS(' · ', NULLIF(TRIM(Name), ''), NULLIF(TRIM(Owner), '')), '')";

    it('replaces each column with the SQL behind it, on SQL Server with N literals', () => {
        const result = compose(NAME);
        expect(result.SQL).toContain('c.[Name]');
        expect(result.SQL).toContain('appOwner_OwnerID.[Name]');
        expect(result.SQL).toContain("N' · '");
        expect(result.Sources).toEqual([src('Cats', 'Name'), src('Cats', 'Owner'), src('Cats', 'OwnerID'), src('Owners', 'Name')]);
        expect(result.OwnTableOnly).toBe(false);
    });

    it('writes a SQL Server entry out for PostgreSQL when every part means the same', () => {
        const result = ComposeColumnSQL(declared(NAME), context('postgresql'));
        expect(result.SQL).toContain("' · '");
        expect(result.SQL).not.toContain("N'");
    });

    it('refuses text joined with + on the other platform, naming the missing Platform', () => {
        const run = () => ComposeColumnSQL(declared("Name + ' ' + Name"), context('postgresql'));
        expect(run).toThrow(DeclarationError);
        expect(run).toThrow('Add a "postgresql" entry to "Expressions"');
    });

    it('uses the running platform\'s own entry', () => {
        const column = declared('Name', { Expressions: [{ Platform: 'sqlserver', SQL: "Name + 'x'" }, { Platform: 'postgresql', SQL: "Name || 'y'" }] });
        expect(ComposeColumnSQL(column, context('postgresql')).SQL).toContain("'y'");
        expect(ComposeColumnSQL(column, context('sqlserver')).SQL).toContain("N'x'");
    });

    it('an expression over the entity\'s own columns reads only its table', () => {
        expect(compose('UPPER(Name)')).toMatchObject({ OwnTableOnly: true, Sources: [src('Cats', 'Name')] });
    });

    it('works out what a subquery reads, resolving a bare name to the subquery\'s table', () => {
        const result = compose('(SELECT MAX(Name) FROM app.Toy WHERE CatID = Age)');
        expect(result.SQL).toContain('c.[Age]');
        expect(result.SQL).not.toContain('c.[Name]');
        expect(result.Sources).toEqual([src('Cats', 'Age'), src('Toys', 'CatID'), src('Toys', 'Name')]);
        expect(result.OwnTableOnly).toBe(false);
    });

    it('counting rows reads the entity\'s key', () => {
        expect(compose('(SELECT COUNT(*) FROM app.Toy)').Sources).toEqual([src('Toys', 'ID')]);
    });

    it('refuses a subquery alias the view already uses', () => {
        expect(() => compose('(SELECT MAX(appOwner_OwnerID.Name) FROM app.Toy AS appOwner_OwnerID WHERE appOwner_OwnerID.Name = Owner)'))
            .toThrow('which the view already uses');
    });

    it('a table that is no entity needs Sources, even empty', () => {
        const sql = '(SELECT COUNT(*) FROM app.Log)';
        expect(() => compose(sql)).toThrow('is not an entity\'s table or view');
        expect(compose(sql, { Sources: [] }).Sources).toEqual([]);
        expect(() => compose('(SELECT COUNT(*) FROM Log)')).toThrow('it reads "Log"');
    });

    it('a custom function needs Sources, and with them the columns CodeGen sees are added', () => {
        const sql = 'dbo.fnLabel(Name, 2)';
        expect(() => compose(sql)).toThrow('dbo.fnLabel, which CodeGen does not know');
        expect(compose(sql, { Sources: [] }).Sources).toEqual([src('Cats', 'Name')]);
        expect(compose(sql, { Sources: [src('toys', 'name'), src('cats', 'age')] }).Sources)
            .toEqual([otherRows('Cats', 'Age'), src('Cats', 'Name'), src('Toys', 'Name')]);
    });

    it('marks what a subquery on the entity itself reads: it comes from other rows', () => {
        const result = compose('CONCAT(Name, (SELECT MAX(o.Name) FROM app.Cat o WHERE o.ID <> ID))');
        expect(result.Sources).toEqual([otherRows('Cats', 'ID'), src('Cats', 'Name'), otherRows('Cats', 'Name')]);
        expect(compose('(SELECT COUNT(*) FROM app.Cat)').Sources).toEqual([otherRows('Cats', 'ID')]);
    });

    it('names each view a subquery reads, and refuses the entity\'s own, which cannot read itself', () => {
        const ctx = context('sqlserver', { EntityForTable: t => source(t.Table === 'vwToy' ? 'Toys' : 'Cats', ['ID', 'Name'], t.Table.startsWith('vw')) });
        const run = (sql: string) => ComposeColumnSQL(declared(sql), ctx);
        expect(run('(SELECT MAX(Name) FROM app.vwToy)').ViewsRead).toEqual(['Toys']);
        expect(run('(SELECT MAX(Name) FROM app.Cat)').ViewsRead).toEqual([]);
        expect(() => run('(SELECT MAX(Name) FROM app.vwCat)')).toThrow('own view, which cannot read itself. Read the table instead');
    });

    it('a column of unknown type is not written out for another database where the type matters', () => {
        const columns = new Map([view('Name', 'c.[Name]', 'text'), ['code', { Name: 'Code', SQL: 'c.[Code]', Kind: null, Sources: [src('Cats', 'Code')] }] as [string, ViewColumn]]);
        expect(() => ComposeColumnSQL(declared("CONCAT(Name, Code)"), context('postgresql', { ViewColumns: columns }))).toThrow('of unknown type');
        expect(ComposeColumnSQL(declared("CONCAT(Name, Code)"), context('sqlserver', { ViewColumns: columns })).SQL).toBe('CONCAT(c.[Name], c.[Code])');
    });

    it('a custom function is not written out for another database', () => {
        expect(() => ComposeColumnSQL(declared('dbo.fnLabel(Name)', { Sources: [] }), context('postgresql'))).toThrow('postgresql');
    });

    it.each([
        ['a missing entity', src('Nope', 'ID'), 'it reads "Nope.ID", which does not exist'],
        ['a missing field', src('Toys', 'Nope'), 'it reads "Toys.Nope", which does not exist'],
        ['a missing own field', src('Cats', 'Nope'), 'it reads "Cats.Nope", which does not exist'],
        ['a column declared on the same entity', src('Cats', 'Other'), 'a column declared on the same entity'],
    ])('refuses Sources naming %s', (_what, listed, message) => {
        expect(() => compose('Name', { Sources: [listed] })).toThrow(message);
    });

    it('refuses another column declared on the same entity', () => {
        expect(() => compose('UPPER(Other)')).toThrow('another column declared on the same entity');
    });

    it('refuses a column a subquery reads that the entity does not have', () => {
        const ctx = context('sqlserver', { EntityForTable: () => source('Toys', ['ID']) });
        // The parser is told the table's columns, so an unknown one never resolves.
        expect(() => ComposeColumnSQL(declared('(SELECT MAX(t.Nope) FROM app.Toy t)'), ctx)).toThrow(DeclarationError);
    });

    it.each([
        ['a statement', 'DELETE FROM app.Toy'],
        ['an unknown column', 'UPPER(Nope)'],
    ])('refuses %s', (_what, sql) => {
        expect(() => compose(sql)).toThrow(DeclarationError);
    });
});

describe('ComposeColumnSQL: text the parser cannot read ({{…}} markers)', () => {
    const SQL = "{{Name}} COLLATE Latin1_General_CI_AS + '!'  FOR JSON PATH";

    it('needs Sources, even empty', () => {
        expect(() => compose(SQL)).toThrow('Mark each column as {{Name}}');
    });

    it('replaces each marker and records what it stands for', () => {
        const result = compose("{{Name}} + {{ Owner }} FOR JSON PATH", { Sources: [] });
        expect(result.SQL).toBe('c.[Name] + appOwner_OwnerID.[Name] FOR JSON PATH');
        expect(result.Sources).toEqual([src('Cats', 'Name'), src('Cats', 'Owner'), src('Cats', 'OwnerID'), src('Owners', 'Name')]);
        expect(result.OwnTableOnly).toBe(false);
    });

    it('refuses a column name that is neither marked nor listed, names it, and listing it clears the error', () => {
        const sql = "{{Name}} + 'age' FOR JSON PATH";
        expect(() => compose(sql, { Sources: [] })).toThrow('it contains Age without a {{…}} marker');
        const listed = compose(sql, { Sources: [src('Cats', 'Age')] });
        expect(listed.Sources).toEqual([otherRows('Cats', 'Age'), src('Cats', 'Name')]);
        expect(listed.OwnTableOnly).toBe(true);
    });

    it('refuses a marker that names no column', () => {
        expect(() => compose('{{Nope}} FOR JSON PATH', { Sources: [] })).toThrow(DeclarationError);
        expect(() => compose('[Cat].{{Name}} FOR JSON PATH', { Sources: [] })).toThrow('it puts a table name before a {{…}} marker');
    });

    it('is used for its own database only', () => {
        expect(() => ComposeColumnSQL(declared(SQL, { Sources: [] }), context('postgresql'))).toThrow('Add a "postgresql" entry');
    });
});

describe('UniqueSources', () => {
    it('removes repeats ignoring case and orders them', () => {
        expect(UniqueSources([src('B', 'x'), src('a', 'Y'), src('A', 'y')])).toEqual([src('A', 'y'), src('B', 'x')]);
    });

    it('keeps a field read on the row itself apart from the same field read on other rows', () => {
        expect(UniqueSources([otherRows('A', 'x'), src('A', 'x'), otherRows('a', 'X')])).toEqual([src('A', 'x'), otherRows('a', 'X')]);
    });
});

describe('view column descriptions', () => {
    it.each<[string | null | undefined, DeclaredColumnKind | null]>([
        ['nvarchar', 'text'], [' Character Varying ', 'text'], ['int', 'integer'], ['INT8', 'integer'],
        ['decimal', 'number'], ['double precision', 'number'], ['uniqueidentifier', 'other'], ['bit', 'other'],
        [null, null], [undefined, null], ['char', null], ['nchar', null], ['money', null], ['sql_variant', null], ['MyPhoneType', null],
    ])('ColumnKindOf(%s) is %s', (type, kind) => {
        expect(ColumnKindOf(type)).toBe(kind);
    });

    it('SourceEntityOf adds declared columns that have no field yet, and keeps existing ones', () => {
        const world = useMetadata([{ Name: 'Cats', Fields: [{ Name: 'Name' }] }]);
        const described = SourceEntityOf(world.Entity('Cats'), ['Name', 'Label']);
        restoreMetadata();
        expect(described.PrimaryKey).toBe('ID');
        expect([...described.Columns.values()].map(c => `${c.Name}:${c.Kind}`)).toEqual(['ID:other', 'Name:text', 'Label:null']);
        expect(described.IsView).toBe(true);
    });

    it('SourceEntityOf the table leaves out what only the view has', () => {
        const world = useMetadata([{ Name: 'Cats', Fields: [{ Name: 'Name' }, { Name: 'Owner', IsVirtual: true }, { Name: 'Stored', IsVirtual: true, IsComputed: true }] }]);
        const table = SourceEntityOf(world.Entity('Cats'), ['New'], 'table');
        restoreMetadata();
        expect([...table.Columns.keys()]).toEqual(['id', 'name', 'stored', 'new']);
        expect(table.IsView).toBe(false);
    });

    it('NamesView tells the view from the table, and an entity built on a view has only a table', () => {
        const world = useMetadata([{ Name: 'Cats', Table: 'Cat', Fields: [] }]);
        const cats = world.Entity('Cats');
        restoreMetadata();
        expect(NamesView(cats, { Schema: null, Table: 'VWCAT' })).toBe(true);
        expect(NamesView(cats, { Schema: null, Table: 'Cat' })).toBe(false);
        expect(NamesView({ BaseTable: 'vwCat', BaseView: 'vwCat' } as typeof cats, { Schema: null, Table: 'vwCat' })).toBe(false);
    });

    it('EntityForTable matches a table or view, and needs a schema when the name is shared', () => {
        const world = useMetadata([
            { Name: 'Cats', Table: 'Cat', Fields: [] },
            { Name: 'Shop Cats', Table: 'Cat', Schema: 'shop', Fields: [] },
            { Name: 'Dogs', Table: 'Dog', Fields: [] },
        ]);
        restoreMetadata();
        expect(EntityForTable(world.Entities, { Schema: null, Table: 'vwdog' })?.Name).toBe('Dogs');
        expect(EntityForTable(world.Entities, { Schema: 'SHOP', Table: 'Cat' })?.Name).toBe('Shop Cats');
        expect(EntityForTable(world.Entities, { Schema: null, Table: 'Cat' })).toBeNull();
        expect(EntityForTable(world.Entities, { Schema: null, Table: 'Fish' })).toBeNull();
    });
});

describe('PlanComputedColumns', () => {
    const column = (Name: string, sql = 'Name', Computed: boolean | undefined = true): IDeclaredColumn =>
        ({ ...declared(sql), Name, ...(Computed === undefined ? {} : { Computed }) });
    const applied = (c: IDeclaredColumn): [string, IDeclaredColumnRecord] => [c.Name, { Declaration: c, Sources: [] }];
    const table = (Name: string, IsComputed = true) => ({ Name, IsComputed, Type: 'nvarchar', Expression: IsComputed ? '(x)' : null });
    const origin = (value: ExpressionOrigin) => new Map([['label', value]]);
    const plan = (inputs: Partial<ComputedColumnInputs>) => PlanComputedColumns({
        EntityName: 'Cats', Platform: 'sqlserver', Declared: [], TableColumns: [], Origins: new Map(), Records: new Map(), ...inputs,
    });

    it('adds a column the table does not have; a view column is not the table\'s concern', () => {
        const label = column('Label');
        expect(plan({ Declared: [label, column('InView', 'Name', false)] }).Actions).toEqual([{ Kind: 'add', Column: label }]);
    });

    it('leaves an unchanged column alone, whatever the case of the names', () => {
        const label = column('Label');
        expect(plan({ Declared: [label], TableColumns: [table('LABEL')], Origins: origin('declared'), Records: new Map([applied({ ...label, Name: 'label' })]) }))
            .toEqual({ Actions: [], Errors: [] });
    });

    it('replaces a column whose expression changed', () => {
        const next = column('Label', 'UPPER(Name)');
        expect(plan({ Declared: [next], TableColumns: [table('Label')], Origins: origin('recorded'), Records: new Map([applied(column('Label'))]) }).Actions)
            .toEqual([{ Kind: 'replace', Column: next }]);
    });

    it('replaces a column the table does not hold as declared, even when the record says it does', () => {
        const label = column('Label');
        expect(plan({ Declared: [label], TableColumns: [table('Label')], Origins: origin('other'), Records: new Map([applied(label)]) }).Actions)
            .toEqual([{ Kind: 'replace', Column: label }]);
    });

    it.each<[string, ComputedColumnInputs['Records']]>([
        ['it has no record of', new Map()],
        ['whose record is of a view column', new Map([applied(column('Label', 'Name', false))])],
    ])('accepts a computed column %s when it holds the declared expression', (_what, Records) => {
        const label = column('Label');
        expect(plan({ Declared: [label], TableColumns: [table('Label')], Origins: origin('declared'), Records })).toEqual({ Actions: [{ Kind: 'adopt', Column: label }], Errors: [] });
    });

    it.each(['declared', 'recorded'] as const)('makes the change again when an earlier run stopped before its record said Computed (%s)', value => {
        const label = column('Label');
        const [name, record] = applied(column('Label', 'Name', false));
        expect(plan({ Declared: [label], TableColumns: [table('Label')], Origins: origin(value), Records: new Map([[name, { ...record, EnteringTable: true }]]) }))
            .toEqual({ Actions: [{ Kind: 'replace', Column: label }], Errors: [] });
    });

    it.each<[string, Partial<ComputedColumnInputs>]>([
        ['a plain column', { TableColumns: [table('Label', false)] }],
        ['a plain column, though the record says Computed', { TableColumns: [table('Label', false)], Records: new Map([applied(column('Label'))]) }],
        ['someone else\'s computed column', { TableColumns: [table('Label')], Origins: origin('other') }],
        ['someone else\'s computed column, beside a record of a view column', { TableColumns: [table('Label')], Origins: origin('other'), Records: new Map([applied(column('Label', 'Name', false))]) }],
        ['someone else\'s computed column with the expression of a view column\'s record', { TableColumns: [table('Label')], Origins: origin('recorded'), Records: new Map([applied(column('Label', 'Name', false))]) }],
        ['someone else\'s computed column, beside the record of a stopped add', { TableColumns: [table('Label')], Origins: origin('other'), Records: new Map([['Label', { ...applied(column('Label', 'Name', false))[1], EnteringTable: true }]]) }],
        ['someone else\'s computed column, beside a record of a name copy', { TableColumns: [table('Label')], Origins: origin('other'), Records: new Map([['Label', { Sources: [] }]]) }],
    ])('refuses a name that matches %s', (_what, inputs) => {
        const result = plan({ Declared: [column('Label')], ...inputs });
        expect(result.Actions).toEqual([]);
        expect(result.Errors[0].message).toContain('matches a column the table already has');
    });
});

describe('computed column statements', () => {
    const tsql = new SQLServerDialect();
    const pg = new PostgreSQLDialect();
    const change: ColumnChange = { Schema: 'app', Table: 'Cat', Column: 'Label', Drop: true, Add: { SQL: "N'a'", Type: 'text' } };

    it('SQL Server drops and adds a computed column', () => {
        expect(AlterStatements(change, 'sqlserver', tsql)).toEqual([
            'ALTER TABLE [app].[Cat] DROP COLUMN [Label]',
            "ALTER TABLE [app].[Cat] ADD [Label] AS (N'a')",
        ]);
    });

    it('PostgreSQL adds a stored generated column of the given type', () => {
        expect(AlterStatements({ ...change, Drop: false }, 'postgresql', pg)).toEqual([
            `ALTER TABLE "app"."Cat" ADD COLUMN "Label" text GENERATED ALWAYS AS (N'a') STORED`,
        ]);
    });

    it('a drop alone adds nothing', () => {
        expect(AlterStatements({ ...change, Add: undefined }, 'sqlserver', tsql)).toEqual(['ALTER TABLE [app].[Cat] DROP COLUMN [Label]']);
    });

    it('reads the catalog of each database, escaping the table name', () => {
        expect(TableColumnsSQL('app', "O'Cat", 'sqlserver', tsql)).toContain("OBJECT_ID('[app].[O''Cat]')");
        expect(TableColumnsSQL('app', 'Cat', 'postgresql', pg)).toContain(`to_regclass('"app"."Cat"')`);
        expect(TableColumnsSQL('app', 'Cat', 'postgresql', pg)).toContain('a.attgenerated');
        expect(TableColumnsSQL('app', 'Cat', 'sqlserver', tsql)).toContain('cc.definition AS [Expression]');
        expect(TableColumnsSQL('app', 'Cat', 'postgresql', pg)).toContain('pg_get_expr(d.adbin, d.adrelid)');
    });

    it('asks PostgreSQL for the type of the expression', () => {
        expect(ExpressionTypeSQL('app', 'Cat', 'upper("Name")', pg)).toBe(`SELECT pg_typeof((SELECT (upper("Name")) FROM "app"."Cat" LIMIT 1))::text AS "Type"`);
    });
});
