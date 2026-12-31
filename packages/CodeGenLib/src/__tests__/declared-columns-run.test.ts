/**
 * The declared columns of one CodeGen pass: validation, name fields, records, view order, and the
 * database steps around them (design §4, §6).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

const warnings = vi.hoisted(() => [] as string[]);
vi.mock('../Misc/status_logging', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../Misc/status_logging')>()),
    LogWarning: (m: string) => { warnings.push(String(m)); },
}));

import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import type { ViewColumn } from '../Database/declared-columns/column-sql';
import type { ColumnChange, ExpressionToStore } from '../Database/declared-columns/computed-columns';
import { DeclaredColumnRun, type DeclaredColumnRunInputs } from '../Database/declared-columns/declared-column-run';
import {
    CombinedRecordStatements, EntitiesNeedingViewOrder, EntitiesWithFieldPlans, FieldPlanFor, FieldSyncStatements,
    LoadFieldRows, OrderSchemas, type FieldSyncState,
} from '../Database/declared-columns/declared-column-pass';
import {
    ApplyComputedColumns, ApplyFieldSettings, type DeclaredMetadataContext,
} from '../Database/declared-columns/metadata-pass';
import type { FieldRow } from '../Database/declared-columns/field-settings';
import { fieldRow, foreignKey, idOf, record, recordWrite, restoreMetadata, storedForm, useMetadata, type EntitySpec, type World } from './fixtures/declared-columns';

const SCHEMA = '__mj';
const tsql = new SQLServerDialect();
const lower = (s: string) => s.toLowerCase();

const col = (Name: string, SQL = 'Name', extra: Record<string, unknown> = {}) =>
    ({ Name, Expressions: [{ Platform: 'sqlserver', SQL }], ...extra });

const applied = (Name: string, extra: Record<string, unknown> = {}, DeclaredIn: 'Metadata' | 'File' = 'Metadata') => ({
    Name, IsVirtual: true, Configuration: record([['Cats', 'Name']], { Declaration: col(Name, 'Name', extra) as never, DeclaredIn }),
});

function run(specs: EntitySpec[], inputs: Partial<DeclaredColumnRunInputs> = {}): { run: DeclaredColumnRun; world: World } {
    const world = useMetadata(specs);
    return {
        world,
        run: new DeclaredColumnRun({ Entities: world.Entities, ExcludeSchemas: [], File: null, Platform: 'sqlserver', RetractRemovedFileColumns: false, ...inputs }),
    };
}

const cats = (Info?: Record<string, unknown>, extra: Partial<EntitySpec> = {}): EntitySpec =>
    ({ Name: 'Cats', Table: 'Cat', Fields: [{ Name: 'Name' }, { Name: 'Age', Type: 'int' }], Info, ...extra });

const messages = (r: DeclaredColumnRun) => r.Errors.map(e => e.message);

function viewColumns(entityName: string, ...names: string[]): Map<string, ViewColumn> {
    return new Map(names.map(Name => [lower(Name), { Name, SQL: `c.[${Name}]`, Kind: 'text' as const, Sources: [{ Entity: entityName, Field: Name }] }]));
}

afterEach(restoreMetadata);

describe('DeclaredColumnRun: resolving', () => {
    it('is empty when nothing is declared or recorded', () => {
        const { run: r } = run([cats()]);
        expect(r.IsEmpty).toBe(true);
        expect(r.Declaring).toEqual([]);
        expect(r.For('Cats')).toBeUndefined();
        expect(r.Platform).toBe('sqlserver');
    });

    it('a record with no declaration (a name copy) still gives it something to do', () => {
        const { run: r } = run([cats(undefined, { Fields: [{ Name: 'Owner', Configuration: record([['Owners', 'Label']]) }] })]);
        expect(r.IsEmpty).toBe(false);
        expect(r.Declaring).toEqual([]);
    });

    it('takes columns from Configuration and the file, and Fields with Configuration winning', () => {
        const file = { app: [{ TableName: 'Cat', NewColumns: [col('Mine')], Fields: [{ Name: 'age', Field: { Description: 'file' } }, { Name: 'Name', Field: { Description: 'file name' } }] }] };
        const { run: r } = run([cats({ NewColumns: [col('Label'), col('Stored', 'Name', { Computed: true })], Fields: [{ Name: 'Age', Field: { Description: 'core' } }] })], { File: file });
        expect(messages(r)).toEqual([]);
        expect(r.For('CATS')!.Columns.map(c => c.DeclaredIn)).toEqual(['Metadata', 'Metadata', 'File']);
        expect(r.For('Cats')!.Fields.map(f => f.Field.Description)).toEqual(['file name', 'core']);
        expect([...r.ViewColumnNames('Cats')]).toEqual(['label', 'mine']);
        expect([...r.ViewColumnNames('Dogs')]).toEqual([]);
    });

    it.each([
        ['a custom view', { BaseViewGenerated: false }],
        ['a virtual entity', { VirtualEntity: true }],
        ['an external entity', { ExternalDataSourceID: 'x' }],
    ])('refuses a view column on %s and says to add it to that view', (_what, Extra) => {
        const { run: r } = run([cats({ NewColumns: [col('Label')] }, { Extra })]);
        expect(messages(r)).toEqual(['Declared column "Label" on Cats: CodeGen does not write the view vwCat. Add the column to that view.']);
    });

    it('allows a layered view, and a computed column on a custom view', () => {
        const layered = run([cats({ NewColumns: [col('Label')] }, { Extra: { BaseViewGenerated: false, GeneratedBaseViewName: 'vwCatInner' } })]);
        expect(messages(layered.run)).toEqual([]);
        const computed = run([cats({ NewColumns: [col('Label', 'Name', { Computed: true })] }, { Extra: { BaseViewGenerated: false } })]);
        expect(messages(computed.run)).toEqual([]);
    });

    it('refuses a computed column where there is no table to hold it', () => {
        const { run: r } = run([cats({ NewColumns: [col('Label', 'Name', { Computed: true })] }, { Extra: { VirtualEntity: true } })]);
        expect(messages(r)).toHaveLength(1);
    });

    it('Fields may name a field, a declared column, or a foreign-key name about to be created', () => {
        const { run: r } = run([cats(
            { NewColumns: [col('Label')], Fields: [{ Name: 'label', Field: {} }, { Name: 'Owner', Field: {} }, { Name: 'Nope', Field: {} }] },
            { Fields: [{ Name: 'Name' }, { Name: 'OwnerID' }] },
        )]);
        expect(messages(r)).toEqual(['Declared column "Nope" on Cats: "Fields" names a field the entity does not have.']);
    });

    it('reports settings-only errors under the field\'s name', () => {
        const { run: r } = run([cats({ Fields: [{ Name: 'Nope', Field: {} }] })]);
        expect(r.Errors[0].ColumnName).toBe('Nope');
    });

    it.each<[string, Record<string, unknown>, string]>([
        ['NewColumns that is not a list', { NewColumns: {} }, '"NewColumns" must be a list.'],
        ['Fields that is not a list', { Fields: 'x' }, '"Fields" must be a list of { "Name", "Field" }.'],
        ['a Fields entry with no Field', { Fields: [{ Name: 'Age' }] }, '"Fields" must be a list of { "Name", "Field" }.'],
    ])('reports %s instead of crashing or dropping columns', (_what, info, reason) => {
        const { run: r } = run([cats(info, { Fields: [{ Name: 'Name' }, { Name: 'Age' }, applied('Old')] })]);
        expect(messages(r).some(m => m.endsWith(reason))).toBe(true);
        expect(r.For('Cats')?.Removed ?? []).toEqual([]);
    });

    it('NewColumns: null is read as missing, not as an empty list', () => {
        const { run: r } = run([cats({ NewColumns: null }, { Fields: [{ Name: 'Name' }, applied('Old')] })]);
        expect(r.For('Cats')!.Removed).toEqual([]);
        expect(r.For('Cats')!.Columns.map(c => c.Column.Name)).toEqual(['Old']);
        expect(r.Warnings[0]).toContain('not pushed yet');
    });

    it('never removes a file column when the file could not be read', () => {
        const fields = [{ Name: 'Name' }, applied('Mine', {}, 'File')];
        const unread = run([cats(undefined, { Fields: fields })], { RetractRemovedFileColumns: true, File: null });
        expect(unread.run.For('Cats')!.Removed).toEqual([]);
        const read = run([cats(undefined, { Fields: fields })], { RetractRemovedFileColumns: true, File: { app: [] } });
        expect(read.run.For('Cats')!.Removed).toEqual(['Mine']);
    });

    it('AppliedOnly takes the columns from the records alone: nothing new, changed, removed or invalid', () => {
        const Info = { NewColumns: [col('Label', 'Age'), col('Fresh'), { Name: 'Broken' }], Fields: [{ Name: 'Nope', Field: {} }] };
        const { run: r } = run([cats(Info, { Fields: [{ Name: 'Name' }, applied('Label'), applied('Dropped')] })], { AppliedOnly: true });
        expect(messages(r)).toEqual([]);
        expect(r.For('Cats')).toMatchObject({ Removed: [], Fields: [], Columns: [{ Column: col('Label') }, { Column: col('Dropped') }] });
    });

    it('collects the errors of every entry, and is not empty when every entry is bad', () => {
        const { run: r } = run([cats({ NewColumns: [{ Name: 'A' }, { Name: 'B' }] })]);
        expect(r.Errors).toHaveLength(2);
        expect(r.IsEmpty).toBe(false);
        r.AddError('Cats', 'C', 'x');
        r.AddError('Cats', 'C', 'x');
        expect(r.Errors).toHaveLength(3);
    });
});

describe('DeclaredColumnRun: name fields', () => {
    const named = (Name: string) => col(Name, 'Name', { Field: { IsNameField: true } });
    const pinned = { Name: 'Name', IsNameField: true, AutoUpdateIsNameField: false };

    it('refuses a second pinned name among declarations', () => {
        const { run: r } = run([cats({ NewColumns: [named('A')], Fields: [{ Name: 'Name', Field: { IsNameField: true } }] })]);
        expect(messages(r)).toEqual(['Declared column "A" on Cats: the entity would have two pinned name fields: A, Name.']);
    });

    it.each([
        ['a declared column', { NewColumns: [named('A')] }, 'A'],
        ['"Fields"', { Fields: [{ Name: 'Age', Field: { IsNameField: true } }] }, 'Age'],
    ])('a name pinned by hand stays the name beside one from %s, with a warning', (_what, info, declared) => {
        const { run: r, world } = run([cats(info, { Fields: [pinned, { Name: 'Age', Type: 'int' }] })]);
        expect(r.Errors).toEqual([]);
        expect(r.Warnings).toEqual([expect.stringContaining(`"Name" was made the name field of Cats by hand, so "${declared}" is not used as its name`)]);
        expect(r.NameFieldOverride(world.Entity('Cats'))).toEqual({ NameField: 'Name', IsVirtual: false, IsComputed: false });
    });

    it('Fields can take the mark off the name pinned by hand', () => {
        const { run: r, world } = run([cats({ NewColumns: [named('A')], Fields: [{ Name: 'Name', Field: { IsNameField: false } }] }, { Fields: [pinned] })]);
        expect([r.Errors, r.Warnings]).toEqual([[], []]);
        expect(r.NameFieldOverride(world.Entity('Cats'))?.NameField).toBe('A');
    });

    it('does not count a column being removed, or a guessed name', () => {
        const old = { ...applied('Old'), IsNameField: true, AutoUpdateIsNameField: false };
        const { run: r } = run([cats({ NewColumns: [named('A')] }, { Fields: [{ Name: 'Name', IsNameField: true }, old] })]);
        expect([r.Errors, r.Warnings]).toEqual([[], []]);
    });

    it('NameFieldOverride prefers the declared column, then a Fields setting', () => {
        const a = run([cats({ NewColumns: [col('A', 'Name', { Computed: true, Field: { IsNameField: true } })] })]);
        expect(a.run.NameFieldOverride(a.world.Entity('Cats'))).toEqual({ NameField: 'A', IsVirtual: true, IsComputed: true });
        const b = run([cats({ Fields: [{ Name: 'age', Field: { IsNameField: true } }] })]);
        expect(b.run.NameFieldOverride(b.world.Entity('Cats'))).toEqual({ NameField: 'Age', IsVirtual: false, IsComputed: false });
    });

    it('NameFieldOverride clears a removed name, and otherwise leaves the metadata\'s', () => {
        const old = { ...applied('Old'), IsNameField: true };
        const removed = run([cats({ NewColumns: [] }, { Fields: [{ Name: 'Name' }, old] })]);
        expect(removed.run.NameFieldOverride(removed.world.Entity('Cats'))).toEqual({ NameField: '', IsVirtual: false, IsComputed: false });
        const other = run([cats({ NewColumns: [col('A')] }), { Name: 'Dogs', Fields: [] }]);
        expect(other.run.NameFieldOverride(other.world.Entity('Cats'))).toBeNull();
        expect(other.run.NameFieldOverride(other.world.Entity('Dogs'))).toBeNull();
    });
});

/** Accounts declares Label; Contacts copies it and declares Card from the copy; Deals copies Card. */
const chain = (): EntitySpec[] => [
    { Name: 'Deals', Fields: [foreignKey('ContactID', 'Contacts')] },
    { Name: 'Contacts', Fields: [foreignKey('AccountID', 'Accounts'), { Name: 'Title' }], Info: { NewColumns: [col('Card', 'CONCAT(Account, Title)')] } },
    { Name: 'Accounts', Fields: [{ Name: 'Name' }], Info: { NewColumns: [col('Label')] } },
];

function composedChain() {
    const built = run(chain());
    const { run: r, world } = built;
    const copy = (EntityName: string, Alias: string, RelatedEntityName: string, SourceField: string) =>
        r.AddJoinedColumn({ EntityName, Alias, RelatedEntityName, SourceField, JoinsView: true });
    copy('Deals', 'Contact', 'Contacts', 'Card');
    copy('Contacts', 'Account', 'Accounts', 'Label');
    r.Compose(world.Entity('Accounts'), r.For('Accounts')!.Columns[0], viewColumns('Accounts', 'Name'));
    r.Compose(world.Entity('Contacts'), r.For('Contacts')!.Columns[0], viewColumns('Contacts', 'Account', 'Title'));
    return built;
}

describe('DeclaredColumnRun: copies, records and order', () => {
    it('follows copies of declared columns through any number of links', () => {
        const { run: r } = composedChain();
        r.AddJoinedColumn({ EntityName: 'Deals', Alias: 'Plain', RelatedEntityName: 'Accounts', SourceField: 'Name', JoinsView: false });
        expect(r.CopiesOfDeclared().map(c => c.Alias).sort()).toEqual(['Account', 'Contact']);
        const records = r.Records();
        expect(records.get('deals')!.get('contact')).toEqual({ Sources: [{ Entity: 'Contacts', Field: 'Card' }] });
        expect(records.get('deals')!.has('plain')).toBe(false);
        expect(records.get('accounts')!.get('label')).toMatchObject({ DeclaredIn: 'Metadata', Sources: [{ Entity: 'Accounts', Field: 'Name' }] });
        expect(records.get('contacts')!.get('card')!.Declaration!.Name).toBe('Card');
    });

    it('writes each view after the ones it joins, in one run', () => {
        const { run: r, world } = composedChain();
        expect(EntitiesNeedingViewOrder(world.Entities, r.Dependencies()).map(e => e.Name)).toEqual(['Contacts', 'Deals']);
    });

    it('a subquery reading a declared column also orders the views; a join of an unknown entity does not', () => {
        const { run: r, world } = run([
            { Name: 'Sums', Fields: [], Info: { NewColumns: [col('Total', '(SELECT MAX(Label) FROM app.vwAccounts)')] } },
            ...chain(),
        ]);
        r.AddJoinedColumn({ EntityName: 'Sums', Alias: 'X', RelatedEntityName: 'Missing', SourceField: 'Name', JoinsView: true });
        r.Compose(world.Entity('Sums'), r.For('Sums')!.Columns[0], viewColumns('Sums', 'ID'));
        expect(messages(r)).toEqual([]);
        expect(new Set(r.Dependencies().map(d => JSON.stringify(d)))).toEqual(new Set([JSON.stringify({ From: idOf('Sums'), To: idOf('Accounts'), Declared: true })]));
    });

    it('a subquery on a view orders the views even when it reads only ordinary columns, and one on a table does not', () => {
        const compose = (sql: string) => {
            const { run: r, world } = run([{ Name: 'Sums', Fields: [], Info: { NewColumns: [col('Total', sql)] } }, { Name: 'Toys', Fields: [{ Name: 'Name' }] }]);
            r.Compose(world.Entity('Sums'), r.For('Sums')!.Columns[0], viewColumns('Sums', 'ID'));
            expect(messages(r)).toEqual([]);
            return r.Dependencies();
        };
        expect(compose('(SELECT MAX(Name) FROM app.vwToys)')).toEqual([{ From: idOf('Sums'), To: idOf('Toys'), Declared: true }]);
        expect(compose('(SELECT MAX(Name) FROM app.Toys)')).toEqual([]);
    });

    it('a subquery on a table cannot use a name only the view has: the database would read the outer row\'s', () => {
        const compose = (sql: string) => {
            const { run: r, world } = run([
                { Name: 'Sums', Fields: [], Info: { NewColumns: [col('Total', sql)] } },
                { Name: 'Toys', Fields: [{ Name: 'Name' }, { Name: 'Owner', IsVirtual: true }], Info: { NewColumns: [col('Stored', 'Name', { Computed: true }), col('Shown')] } },
            ]);
            r.Compose(world.Entity('Sums'), r.For('Sums')!.Columns[0], viewColumns('Sums', 'ID'));
            return messages(r);
        };
        expect(compose('(SELECT MAX(Owner) FROM app.Toys)')[0]).toContain('"Owner" is not a column');
        expect(compose('(SELECT MAX(Shown) FROM app.Toys)')[0]).toContain('"Shown" is not a column');
        expect(compose('(SELECT MAX(Stored) FROM app.Toys)')).toEqual([]);
        expect(compose('(SELECT MAX(Owner) FROM app.vwToys)')).toEqual([]);
        expect(compose('(SELECT MAX(Shown) FROM app.vwToys)')).toEqual([]);
    });

    it('a failed composition is kept once and records nothing', () => {
        const { run: r, world } = run([cats({ NewColumns: [col('A', 'Nope')] })]);
        const column = r.For('Cats')!.Columns[0];
        expect(r.Compose(world.Entity('Cats'), column, viewColumns('Cats', 'Name'))).toBeNull();
        expect(r.Compose(world.Entity('Cats'), column, viewColumns('Cats', 'Name'))).toBeNull();
        expect(r.Errors).toHaveLength(1);
        expect(r.Records().get('cats')).toBeUndefined();
    });

});

describe('declared column pass', () => {
    const specs = (): EntitySpec[] => [
        cats({ NewColumns: [col('Label', 'Name', { Field: { Description: 'col' } })], Fields: [{ Name: 'Label', Field: { Description: 'field', DisplayName: 'L' } }] }),
        { Name: 'Copies', Schema: 'zoo', Fields: [{ Name: 'C', Configuration: record([['Cats', 'Label']]) }] },
        { Name: 'Plain', Fields: [] },
    ];

    it('plans the entities with declarations or records, Field winning over Fields', () => {
        const { run: r, world } = run(specs());
        expect(EntitiesWithFieldPlans(r, world.Entities).map(e => e.Name)).toEqual(['Cats', 'Copies']);
        const plan = FieldPlanFor(r, 'Cats');
        expect(plan.Settings.get('label')).toEqual({ Description: 'col', DisplayName: 'L' });
        expect(plan.Columns).toEqual(['Label']);
        expect(FieldPlanFor(r, 'Plain')).toMatchObject({ Columns: [], Records: new Map(), Settings: new Map() });
    });

    it('loads the field rows of the entities in one query, grouped by entity', async () => {
        const { world } = run(specs());
        const queries: string[] = [];
        const query = async (sql: string) => {
            queries.push(sql);
            return [{ EntityID: idOf('Cats').toUpperCase(), Name: 'a' }, { EntityID: idOf('Cats'), Name: 'b' }];
        };
        const rows = await LoadFieldRows(query, [world.Entity('Cats'), world.Entity('Plain')], SCHEMA, tsql);
        expect(queries).toEqual([`SELECT * FROM [__mj].[EntityField] WHERE [EntityID] IN ('${idOf('Cats')}', '${idOf('Plain')}')`]);
        expect([...rows.values()].map(v => v.length)).toEqual([2]);
        expect(await LoadFieldRows(query, [], SCHEMA, tsql)).toEqual(new Map());
        expect(queries).toHaveLength(1);
    });

    it('syncs only entities whose view was written', async () => {
        const { run: r, world } = run(specs());
        const rows = await LoadFieldRows(async () => [
            fieldRow('Label', { EntityID: idOf('Cats') }),
            fieldRow('C', { EntityID: idOf('Copies'), Configuration: record([['Cats', 'Label']]) }),
        ], world.Entities, SCHEMA, tsql);
        expect(CombinedRecordStatements(r, world.Entities, rows, SCHEMA, tsql)).toEqual([]);
        const state = (...failed: string[]): FieldSyncState =>
            ({ ViewWasWritten: e => !failed.includes(e.Name), Unfinished: () => new Set(), Created: () => new Set() });
        expect(FieldSyncStatements(r, world.Entities, state(), rows, SCHEMA, tsql).Statements).toHaveLength(2);
        expect(FieldSyncStatements(r, world.Entities, state('Cats', 'Copies', 'Plain'), rows, SCHEMA, tsql)).toEqual({ Statements: [], Failures: [] });
        const missing = FieldSyncStatements(r, world.Entities, state(), new Map(), SCHEMA, tsql);
        expect(missing.Failures).toHaveLength(1);
    });

    it('orders a schema after the schemas its views join', () => {
        const { world } = run(specs());
        const deps = [{ From: idOf('Cats'), To: idOf('Copies'), Declared: true }, { From: idOf('Plain'), To: idOf('Cats'), Declared: true }, { From: 'gone', To: idOf('Cats'), Declared: true }];
        expect(OrderSchemas(['app', 'zoo'], world.Entities, deps)).toEqual(['zoo', 'app']);
    });

    it('generates late only the views that need it, and their dependents', () => {
        const { world } = run(specs());
        const [cat, copy, plain] = [idOf('Cats'), idOf('Copies'), idOf('Plain')];
        expect(EntitiesNeedingViewOrder(world.Entities, [{ From: cat, To: copy, Declared: false }])).toEqual([]);
        const names = EntitiesNeedingViewOrder(world.Entities, [{ From: plain, To: cat, Declared: false }, { From: cat, To: copy, Declared: true }]);
        expect(names.map(e => e.Name)).toEqual(['Cats', 'Plain']);
    });
});

/** A stand-in that answers each query from the catalog and field rows it holds. */
class FakeDatabase {
    public Executed: string[] = [];
    public Changes: ColumnChange[] = [];
    public Columns: FieldRow[] = [];
    public Rows: FieldRow[] = [];
    public Type: string | Error = 'text';
    public Refusal: Error | null = null;
    /** Refuses only this column's change when set. */
    public RefusedColumn: string | null = null;
    /** Every expression the database was asked to store. */
    public Stored: ExpressionToStore[] = [];
    /** What happened, in order: how a record was saved, with the sources, or the column changed. */
    public Journal: string[] = [];

    public async Query(sql: string): Promise<FieldRow[]> {
        if (sql.includes('pg_typeof')) {
            if (this.Type instanceof Error) throw this.Type;
            return [{ Type: this.Type }];
        }
        if (sql.includes('sys.columns') || sql.includes('pg_attribute')) return this.Columns;
        return this.Rows.filter(r => sql.includes(String(r.EntityID)));
    }

    public async Execute(sql: string): Promise<void> {
        this.Executed.push(sql);
        const { Field, Kind, Record } = recordWrite(sql);
        if (Record) this.Journal.push(`${Kind} ${Field}: ${Record.Sources.map(x => x.Field).join('+')}`);
    }

    public async StoredExpression(expression: ExpressionToStore): Promise<string | null> {
        this.Stored.push(expression);
        return storedForm(expression.SQL);
    }

    public async ApplyColumnChange(change: ColumnChange): Promise<void> {
        if (this.Refusal && (this.RefusedColumn ?? change.Column) === change.Column) throw this.Refusal;
        this.Changes.push(change);
        this.Journal.push(`table ${change.Column}`);
    }
}

/** A computed column holds what `applied` declares, unless `SQL` says otherwise. */
const tableColumn = (Name: string, IsComputed: boolean | number = false, Type = 'nvarchar', SQL = '[Name]'): FieldRow =>
    ({ Name, IsComputed, Type, Expression: IsComputed ? storedForm(SQL) : null });

function context(specs: EntitySpec[], platform: 'sqlserver' | 'postgresql' = 'sqlserver'): { context: DeclaredMetadataContext; db: FakeDatabase } {
    const { run: r } = run(specs, { Platform: platform });
    const db = new FakeDatabase();
    db.Columns = [tableColumn('ID', 0, 'uniqueidentifier'), tableColumn('Name'), tableColumn('Age', false, 'int')];
    return { db, context: { Run: r, Database: db, Schema: SCHEMA, Dialect: platform === 'sqlserver' ? tsql : new PostgreSQLDialect() } };
}

const computed = (SQL: string, extra: Record<string, unknown> = {}) => col('Label', SQL, { Computed: true, ...extra });

describe('ApplyComputedColumns', () => {
    it('adds the column to the table with its sources recorded', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })]);
        const result = await ApplyComputedColumns(c);
        expect(c.Run.Errors).toEqual([]);
        expect(db.Changes).toEqual([{ Schema: 'app', Table: 'Cat', Column: 'Label', Drop: false, Add: { SQL: 'UPPER([Name])', Type: undefined } }]);
        expect(result?.Records[0].Entity.Name).toBe('Cats');
        expect(result?.Records[0].Record).toMatchObject({ DeclaredIn: 'Metadata', Sources: [{ Entity: 'Cats', Field: 'Name' }] });
    });

    it('asks PostgreSQL for the type, and replaces a changed column', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] }, { Fields: [{ Name: 'Name' }, applied('Label', { Computed: true })] })], 'postgresql');
        db.Columns.push(tableColumn('Label', true));
        await ApplyComputedColumns(c);
        expect(db.Changes).toEqual([{ Schema: 'app', Table: 'Cat', Column: 'Label', Drop: true, Add: { SQL: 'UPPER("Name")', Type: 'text' } }]);
    });

    it('leaves a removed column, and one that is no longer Computed, in the table: their views go first', async () => {
        const { context: c, db } = context([cats({ NewColumns: [col('Moved')] }, { Fields: [{ Name: 'Name' }, applied('Label', { Computed: true }), applied('Moved', { Computed: true })] })]);
        db.Columns.push(tableColumn('Label', 1), tableColumn('Moved', 1));
        expect(await ApplyComputedColumns(c)).toEqual({ Records: [] });
        expect(db.Journal).toEqual([]);
    });

    it('leaves a column the view calculates now to the SQL pass, which writes the view first', async () => {
        const moving = (Extra: Record<string, unknown> = {}, Fields = [{ Name: 'Name' }, applied('Label')]) =>
            context([cats({ NewColumns: [computed('UPPER(Name)')] }, { Fields, Extra })]);
        const { context: c, db } = moving();
        expect(await ApplyComputedColumns(c)).toEqual({ Records: [] });
        expect(db.Journal).toEqual([]);
        // The same when an earlier run stopped right after the table changed.
        const marked = { Name: 'Label', IsVirtual: true, Configuration: record([['Cats', 'Name']], { Declaration: col('Label', 'Name') as never, DeclaredIn: 'Metadata', EnteringTable: true }) };
        const stopped = moving({}, [{ Name: 'Name' }, marked]);
        stopped.db.Columns.push(tableColumn('Label', 1));
        expect(await ApplyComputedColumns(stopped.context)).toEqual({ Records: [] });
        expect(messages(stopped.context.Run)).toEqual([]);
        // The SQL pass writes no view for these, so they cannot wait for it.
        for (const extra of [{ IncludeInAPI: false }, { BaseViewGenerated: false }]) {
            const now = moving(extra);
            await ApplyComputedColumns(now.context);
            expect(now.db.Changes.map(x => x.Column)).toEqual(['Label']);
        }
        const bad = context([cats({ NewColumns: [computed('UPPER(Nope)')] }, { Fields: [{ Name: 'Name' }, applied('Label')] })]);
        expect(await ApplyComputedColumns(bad.context)).toBeNull();
    });

    it('never takes over a computed column it has no record of', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] }, { Fields: [{ Name: 'Name' }, { Name: 'Label', IsVirtual: true, IsComputed: true }] })]);
        db.Columns.push(tableColumn('Label', 1));
        expect(await ApplyComputedColumns(c)).toBeNull();
        expect(messages(c.Run)[0]).toContain('matches a column the table already has. If a CodeGen run that stopped added it, drop it from the table and run again.');
        expect(db.Journal).toEqual([]);
    });

    it.each<[string, EntitySpec['Fields']]>([
        ['with no field yet', []],
        ['with a field that has no record', [{ Name: 'Label', IsVirtual: true, IsComputed: true }]],
    ])('accepts a computed column %s when it holds the declared expression, and only records it', async (_what, fields) => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] }, { Fields: [{ Name: 'Name' }, ...fields] })]);
        db.Columns.push(tableColumn('Label', 1, 'nvarchar', 'UPPER([Name])'));
        db.Rows = fields.map(f => fieldRow(f.Name, { EntityID: idOf('Cats') }));
        warnings.length = 0;
        const result = await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual([]);
        expect(warnings).toEqual([expect.stringContaining("this run's log does not add it")]);
        expect(db.Journal).toEqual([`combine ${fields.length ? 'next' : 'stored'} Label: Name`]);
        expect(result?.Records.map(r => r.Record.Declaration?.Computed)).toEqual([true]);
    });

    it('puts the declared expression back when a run stopped after the table changed and the declaration was reverted', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('Name')] }, { Fields: [{ Name: 'Name' }, { Name: 'Age' }, applied('Label', { Computed: true })] })]);
        db.Columns.push(tableColumn('Label', 1, 'nvarchar', 'UPPER([Age])'));
        db.Rows = [fieldRow('Label', { EntityID: idOf('Cats'), Configuration: record([['Cats', 'Age'], ['Cats', 'Name']], { Declaration: computed('Name') as never, DeclaredIn: 'Metadata' }) })];
        await ApplyComputedColumns(c);
        expect(db.Journal).toEqual(['combine stored Label: Name', 'table Label', 'combine next Label: Name']);
        expect(db.Changes[0]).toMatchObject({ Drop: true, Add: { SQL: '[Name]' } });
    });

    it('before a column enters the table, marks its record, so a stopped run is recognized', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] }, { Fields: [{ Name: 'Name' }, applied('Label')], Extra: { IncludeInAPI: false } })]);
        const row = fieldRow('Label', { EntityID: idOf('Cats'), Configuration: applied('Label').Configuration });
        db.Rows = [row];
        await ApplyComputedColumns(c);
        const [before, after] = db.Executed.map(recordWrite);
        expect([before.Kind, before.Record?.Declaration, before.Record?.EnteringTable]).toEqual(['combine next', col('Label', 'UPPER(Name)'), true]);
        expect([after.Kind, after.Record?.Declaration?.Computed, after.Record?.EnteringTable]).toEqual(['combine next', true, undefined]);
        // The next run, with another expression declared since.
        const stopped = { ...applied('Label'), Configuration: JSON.stringify({ DeclaredColumn: before.Record }) };
        const next = context([cats({ NewColumns: [computed('LOWER(Name)')] }, { Fields: [{ Name: 'Name' }, stopped], Extra: { IncludeInAPI: false } })]);
        next.db.Columns.push(tableColumn('Label', 1, 'nvarchar', 'UPPER([Name])'));
        await ApplyComputedColumns(next.context);
        expect(messages(next.context.Run)).toEqual([]);
        expect(next.db.Changes).toEqual([expect.objectContaining({ Drop: true, Add: { SQL: 'LOWER([Name])', Type: undefined } })]);
    });

    it.each([['refused', false], ['refused, and the record cannot be saved either', true]])('takes the mark off the record when the table change is %s', async (_what, saveFails) => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] }, { Fields: [{ Name: 'Name' }, applied('Label')], Extra: { IncludeInAPI: false } })]);
        db.Rows = [fieldRow('Label', { EntityID: idOf('Cats'), Configuration: applied('Label').Configuration })];
        const execute = c.Database.Execute.bind(c.Database);
        c.Database.ApplyColumnChange = async () => {
            if (saveFails) c.Database.Execute = async () => { throw new Error('gone'); };
            throw new Error('no.');
        };
        c.Database.Execute = execute;
        warnings.length = 0;
        await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual([expect.stringContaining('no.')]);
        const records = db.Executed.map(recordWrite).map(w => [w.Record?.EnteringTable, w.Record?.Declaration?.Computed]);
        expect(records).toEqual(saveFails ? [[true, undefined]] : [[true, undefined], [undefined, undefined]]);
        expect(warnings).toEqual(saveFails ? [expect.stringContaining('still describes the table change that was refused')] : []);
    });

    it('asks how an expression is stored only for a computed column that is declared or recorded', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })]);
        db.Columns.push(tableColumn('Theirs', 1));
        await ApplyComputedColumns(c);
        expect(db.Stored).toEqual([]);
    });

    it('replaces its column when the recorded declaration can no longer be composed, without reporting that one', async () => {
        const Configuration = record([['Cats', 'Gone']], { Declaration: computed('UPPER(Gone)') as never, DeclaredIn: 'Metadata' });
        const { context: c, db } = context([cats({ NewColumns: [computed('LOWER(Name)')] }, { Fields: [{ Name: 'Name' }, { Name: 'Label', IsVirtual: true, IsComputed: true, Configuration }] })]);
        db.Columns.push(tableColumn('Label', 1, 'nvarchar', 'UPPER([Gone])'));
        await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual([]);
        expect(db.Changes).toEqual([expect.objectContaining({ Drop: true })]);
    });

    it('does not take a refused expression for one the login may not read', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })]);
        db.Columns.push({ ...tableColumn('Label', 1), Expression: null });
        db.StoredExpression = async () => null;
        expect(await ApplyComputedColumns(c)).toBeNull();
        expect(messages(c.Run)[0]).toContain('matches a column the table already has');
    });

    it('changes nothing when the database cannot say how it stores the expression', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })]);
        db.Columns.push(tableColumn('Label', 1));
        db.StoredExpression = async () => { throw new Error('connection lost'); };
        await expect(ApplyComputedColumns(c)).rejects.toThrow('connection lost');
        expect(db.Journal).toEqual([]);
    });

    it('saves both source lists before the table changes, and the new declaration after', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Age)')] }, { Fields: [{ Name: 'Name' }, { Name: 'Age' }, applied('Label', { Computed: true })] })]);
        db.Columns.push(tableColumn('Label', 1));
        const stored = applied('Label', { Computed: true }).Configuration;
        db.Rows = [fieldRow('Label', { EntityID: idOf('Cats'), Configuration: stored })];
        await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual([]);
        expect(db.Journal).toEqual(['combine stored Label: Age', 'table Label', 'combine next Label: Age']);
        expect(recordWrite(db.Executed[1]).Record?.Declaration?.Expressions[0].SQL).toBe('UPPER(Age)');
    });

    it('saves a new column\'s record first too, for a database that already has the field', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })]);
        await ApplyComputedColumns(c);
        expect(db.Journal).toEqual(['combine stored Label: Name', 'table Label']);
    });

    it('a failed change keeps its old declaration and does not stop the others', async () => {
        const changed = (Name: string) => col(Name, 'UPPER(Age)', { Computed: true });
        const { context: c, db } = context([cats({ NewColumns: [changed('A'), changed('B'), changed('C')] },
            { Fields: [{ Name: 'Name' }, { Name: 'Age' }, ...['A', 'B', 'C'].map(n => applied(n, { Computed: true }))] })]);
        db.Columns.push(...['A', 'B', 'C'].map(n => tableColumn(n, 1)));
        db.Rows = ['A', 'B', 'C'].map(n => fieldRow(n, { EntityID: idOf('Cats'), Configuration: applied(n, { Computed: true }).Configuration }));
        [db.Refusal, db.RefusedColumn] = [new Error('no'), 'B'];
        const result = await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual([expect.stringContaining('"B" on Cats: no')]);
        expect(db.Journal).toEqual(['combine stored A: Age', 'table A', 'combine next A: Age', 'combine stored B: Age', 'combine stored C: Age', 'table C', 'combine next C: Age']);
        expect(result?.Records.map(r => r.Field)).toEqual(['A', 'C']);
    });

    it('does not change a table whose record could not be saved', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })]);
        db.Execute = async () => { throw new Error('read-only'); };
        await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual([expect.stringContaining('read-only')]);
        expect(db.Changes).toEqual([]);
    });

    it('leaves the table alone when the declaration is merely missing', async () => {
        const { context: c, db } = context([cats(undefined, { Fields: [{ Name: 'Name' }, applied('Label', { Computed: true })] })]);
        db.Columns.push(tableColumn('Label', true));
        await ApplyComputedColumns(c);
        expect(c.Run.Errors).toEqual([]);
        expect(db.Changes).toEqual([]);
    });

    it.each([
        ['reads another table', '(SELECT COUNT(*) FROM app.Cat)'],
        ['names a column the table does not have', 'UPPER(Owner)'],
    ])('refuses an expression that %s, saying to drop Computed, and changes no table', async (_what, sql) => {
        const { context: c, db } = context([
            { Name: 'Dogs', Table: 'Dog', Fields: [{ Name: 'Name' }], Info: { NewColumns: [computed('Name')] } },
            cats({ NewColumns: [computed(sql)] }),
        ]);
        expect(await ApplyComputedColumns(c)).toBeNull();
        expect(messages(c.Run)).toHaveLength(1);
        expect(messages(c.Run)[0]).toContain('Remove "Computed"');
        expect(db.Changes).toEqual([]);
    });

    it('does not read another computed column', async () => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Other)')] })]);
        db.Columns.push(tableColumn('Other', true));
        await ApplyComputedColumns(c);
        expect(c.Run.Errors).toHaveLength(1);
    });

    it('reports a name the table already has, naming the entity once', async () => {
        const { context: c, db } = context([{ ...cats({ NewColumns: [computed('UPPER(Age)')] }), Name: 'MJ: Cats' }]);
        db.Columns.push(tableColumn('Label'));
        await ApplyComputedColumns(c);
        expect(messages(c.Run)).toEqual(['Declared column "Label" on MJ: Cats: its name matches a column the table already has.']);
    });

    it.each<[string, (db: FakeDatabase) => void, 'sqlserver' | 'postgresql']>([
        ['PostgreSQL cannot type the expression', db => { db.Type = new Error('bad type'); }, 'postgresql'],
        ['the database refuses the column', db => { db.Refusal = new Error('not immutable'); }, 'sqlserver'],
    ])('reports it when %s', async (_what, arrange, platform) => {
        const { context: c, db } = context([cats({ NewColumns: [computed('UPPER(Name)')] })], platform);
        arrange(db);
        const result = await ApplyComputedColumns(c);
        expect(messages(c.Run)[0]).toMatch(/(bad type|not immutable) Remove "Computed"/);
        expect(result?.Records ?? []).toEqual([]);
    });

    it('asks nothing of a virtual entity or one with only field settings', async () => {
        const { context: c, db } = context([cats({ Fields: [{ Name: 'Age', Field: {} }] })]);
        db.Query = async () => { throw new Error('no query expected'); };
        await expect(ApplyComputedColumns(c)).resolves.toEqual({ Records: [] });
    });
});

describe('ApplyFieldSettings', () => {
    const row = (name: string, extra: FieldRow = {}) => fieldRow(name, { EntityID: idOf('Cats'), ...extra });

    it('applies Fields to existing rows before the views are written, once', async () => {
        const { context: c, db } = context([cats({ Fields: [
            { Name: 'age', Field: { Description: 'd', Type: 'int' } },
            { Name: 'Name', Field: { Description: 'same' } },
        ] })]);
        db.Rows = [row('Age', { Type: 'int' }), row('Name', { Description: 'same', AutoUpdateDescription: false })];
        expect(await ApplyFieldSettings(c)).toEqual(['Cats']);
        expect(db.Executed).toEqual([`UPDATE [__mj].[EntityField] SET [Description] = N'd', [AutoUpdateDescription] = 0 WHERE [EntityID] = '${idOf('Cats')}' AND [Name] = 'Age'`.replace("N'd'", "'d'")]);
    });

    it('finds the row whatever the case of its ID', async () => {
        const { context: c, db } = context([cats({ Fields: [{ Name: 'Age', Field: { Description: 'd' } }] })]);
        db.Query = async () => [row('Age', { EntityID: idOf('Cats').toUpperCase() })];
        expect(await ApplyFieldSettings(c)).toEqual(['Cats']);
    });

    it('waits for a field that does not exist yet', async () => {
        const { context: c, db } = context([cats({ Fields: [{ Name: 'Owner', Field: { Description: 'd' } }] }, { Fields: [{ Name: 'OwnerID' }] })]);
        expect(await ApplyFieldSettings(c)).toEqual([]);
        expect(db.Executed).toEqual([]);
    });
});
