/**
 * A computed column leaving its table, or entering it from the view, step by step (design §4 and §5):
 * what stops it, what the views select meanwhile, when the table is changed, and when a removed
 * column's protection ends.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('mssql', () => ({}));
const logged = vi.hoisted(() => ({ errors: [] as string[], warnings: [] as string[] }));
vi.mock('../Misc/status_logging', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../Misc/status_logging')>()),
    logError: (m: string) => { logged.errors.push(String(m)); },
    LogWarning: (m: string) => { logged.warnings.push(String(m)); },
    logStatus: () => undefined,
}));

import type { EntityInfo, IDeclaredColumnRecord } from '@memberjunction/core';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLLogging } from '../Misc/sql_logging';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import type { ViewName } from '../Database/declared-columns/computed-columns';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { fieldRow, foreignKey, idOf, record, recordWrite, restoreMetadata, storedForm, useMetadata, type EntitySpec, type World } from './fixtures/declared-columns';

class TestCodeGen extends SQLCodeGenBase {
    public Rewritten: string[][] = [];
    public Prepare(pool: CodeGenConnection, entities: EntityInfo[]) { return this.PrepareDeclaredColumns(pool, entities.filter(e => e.IncludeInAPI), entities.filter(e => !e.IncludeInAPI)); }
    public Finish(pool: CodeGenConnection, entities: EntityInfo[]) { return this.FinishColumnMoves(pool, '', entities.filter(e => e.IncludeInAPI)); }
    public Sync(pool: CodeGenConnection, entities: EntityInfo[]) { return this.SyncDeclaredFields(pool, entities); }
    public ColumnsChanged(pool: CodeGenConnection, entity: EntityInfo) { return this.checkBaseViewColumnsChangedPG(pool, entity, entity.BaseView); }
    public Fail(entity: string) { this.viewFailedEntityNames.add(entity); }
    public FailSomething() { this.viewOutcomeUnknown = true; }
    public FailCustomRefresh() { this.customViewRefreshFailed = true; }
    public KeptFromPrune(entities: EntityInfo[]) { return this.EntitiesKeptFromFieldPrune(entities); }
    public get Failures() { return this.sqlPassFailures; }
    public override async GenerateAndExecuteEntitySQLToSeparateFiles(options: { entities: EntityInfo[] }) {
        this.Rewritten.push(options.entities.map(e => e.Name));
        return { Success: true, Files: [] };
    }
}

/** A database whose tables and views have the columns listed in `Columns`. */
class FakeConnection {
    public Queries: string[] = [];
    public Configurations: Array<Record<string, string>> = [];
    public FieldRows: Array<Record<string, unknown>> = [];
    public ViewColumns: string[] = [];
    public Columns: Record<string, Array<{ Name: string; IsComputed: boolean; Type: string; Expression: string | null }>> = {};

    public async query(sql: string): Promise<CodeGenQueryResult> {
        this.Queries.push(sql);
        if (sql.includes('information_schema.columns')) return { recordset: this.ViewColumns.map(column_name => ({ column_name })) };
        if (sql.includes('sys.columns')) return { recordset: Object.entries(this.Columns).find(([name]) => sql.includes(`[${name}]`))?.[1] ?? [] };
        if (/FROM .*Entity\W? WHERE .*Configuration/.test(sql)) return { recordset: this.Configurations };
        if (/FROM .*EntityField\W? WHERE/.test(sql)) return { recordset: this.FieldRows.filter(r => sql.includes(String(r.EntityID))) };
        return { recordset: [] };
    }

    public get Pool(): CodeGenConnection {
        return this as unknown as CodeGenConnection;
    }

    public get Writes(): string[] {
        return this.Queries.filter(q => q.startsWith('UPDATE'));
    }
}

const col = (Name: string, SQL: string, extra: Record<string, unknown> = {}) => ({ Name, Expressions: [{ Platform: 'sqlserver' as const, SQL }], ...extra });
const inTable = { IsVirtual: true, IsComputed: true };
const applied = (Name: string, extra: Record<string, unknown> = {}) =>
    ({ Name, ...inTable, Configuration: record([['Pets', 'Secret']], { Declaration: col(Name, 'Secret', { Computed: true }), DeclaredIn: 'Metadata' }), ...extra });
/** A computed column holds what `applied` declares, unless `SQL` says otherwise. */
const column = (Name: string, IsComputed = false, SQL = '[Secret]') => ({ Name, IsComputed, Type: 'nvarchar', Expression: IsComputed ? storedForm(SQL) : null });

/** Pets has a computed column "Label" on its way out and "Slug", which nobody declared. Dogs is an IS-A child. */
const pets = (newColumns: Record<string, unknown>[] = [], fields: EntitySpec['Fields'] = []): EntitySpec[] => [
    { Name: 'Pets', Fields: [{ Name: 'Name' }, { Name: 'Secret' }, { Name: 'Slug', ...inTable }, applied('Label'), ...fields], Info: { NewColumns: newColumns } },
    { Name: 'Dogs', Fields: [{ Name: 'Breed' }], Extra: { ParentID: idOf('Pets') } },
    { Name: 'Other', Fields: [{ Name: 'Name' }] },
];
const petsTable = [column('ID'), column('Name'), column('Secret'), column('Slug', true), column('Label', true)];

interface Setup { gen: TestCodeGen; world: World; connection: FakeConnection; ok: boolean; Dropped: string[]; Written: () => readonly ViewName[] }

async function prepare(specs: EntitySpec[], options: { Table?: typeof petsTable; Blocker?: string; Provider?: CodeGenDatabaseProvider } = {}): Promise<Setup> {
    const world = useMetadata(specs);
    const connection = new FakeConnection();
    connection.Columns = { Pets: options.Table ?? petsTable };
    connection.Configurations = world.Entities.filter(e => e.Configuration)
        .map(e => ({ Name: e.Name, SchemaName: e.SchemaName, BaseTable: e.BaseTable, Configuration: JSON.stringify(e.ConfigurationObject) }));
    connection.FieldRows = world.Entities.flatMap(e => e.Fields.map(f => fieldRow(f.Name, { EntityID: e.ID, Configuration: f.ConfigurationObject ? JSON.stringify(f.ConfigurationObject) : null })));
    const provider = options.Provider ?? new SQLServerCodeGenProvider();
    const Dropped: string[] = [];
    const blocker = vi.spyOn(provider, 'FindComputedColumnBlocker').mockResolvedValue(options.Blocker ?? null);
    vi.spyOn(provider, 'ApplyComputedColumnChange').mockImplementation(async (_pool, change) => { Dropped.push(`${change.Table}.${change.Column}`); });
    vi.spyOn(provider, 'StoredExpression').mockImplementation(async (_pool, expression) => storedForm(expression.SQL));
    const gen = new TestCodeGen();
    gen.DBProvider = provider;
    const ok = await gen.Prepare(connection.Pool, world.Entities);
    return { gen, world, connection, ok, Dropped, Written: () => blocker.mock.calls[0][2] };
}

const viewOf = async (s: Setup, name: string) => (await s.gen.GenerateBaseViewPieces(s.connection.Pool, s.world.Entity(name))).viewSQL;
const writes = (s: Setup) => s.connection.Writes.filter(w => w.includes('[EntityField]')).map(recordWrite);
const sources = (...fields: string[]) => fields.map(Field => ({ Entity: 'Pets', Field }));
const cleared = (s: Setup) => writes(s).filter(w => w.Kind === 'clear').map(w => w.Field);

beforeEach(() => {
    logged.errors.length = 0;
    logged.warnings.length = 0;
    ManageMetadataBase.ModifiedEntityList = [];
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (ds, sql) => (await ds.query(sql)).recordset);
    vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockResolvedValue();
});

afterEach(() => {
    vi.restoreAllMocks();
    restoreMetadata();
    ManageMetadataBase.SetEntityDeclarations([]);
    ManageMetadataBase.PendingDeclaredFields = new Map();
    ManageMetadataBase.ModifiedEntityList = [];
});

describe('step 1: nothing else depends on the column', () => {
    it('asks about every view CodeGen writes', async () => {
        const s = await prepare(pets());
        expect(s.ok).toBe(true);
        expect(s.Written().map(v => v.Name)).toEqual(['vwPets', 'vwDogs', 'vwOther']);
    });

    it('stops and names what does, before anything is written', async () => {
        const s = await prepare(pets(), { Blocker: 'view [app].[vwCustom]' });
        expect(s.ok).toBe(false);
        expect(logged.errors.join()).toContain('Computed column "Label" on Pets cannot be removed from its table: view [app].[vwCustom] depends on it. Take the column out of that first, or drop it');
        expect(s.connection.Writes).toEqual([]);
    });
});

describe('step 2: the views without the column', () => {
    it.each<[string, () => CodeGenDatabaseProvider, (n: string) => string]>([
        ['SQL Server', () => new SQLServerCodeGenProvider(), n => `[${n}]`],
        ['PostgreSQL', () => new PostgreSQLCodeGenProvider(), n => `"${n}"`],
    ])('%s: lists every other column, computed ones too, and an IS-A child leaves it out', async (_name, make, q) => {
        const s = await prepare(pets());
        s.gen.DBProvider = make();
        const own = await viewOf(s, 'Pets');
        for (const name of ['ID', 'Name', 'Secret', 'Slug']) expect(own).toContain(`p.${q(name)}`);
        expect(own).not.toContain(q('Label'));
        expect(own).not.toContain('p.*');
        const child = await viewOf(s, 'Dogs');
        expect(child).toContain(`__mj_isa_p1.${q('Slug')}`);
        expect(child).not.toContain(q('Label'));
        expect(await viewOf(s, 'Other')).toContain('o.*');
    });

    it('keeps the previous views when the new ones are rejected, and marks them to be written', async () => {
        const s = await prepare(pets());
        expect(await viewOf(s, 'Pets')).toContain('CREATE OR ALTER VIEW');
        expect(await viewOf(s, 'Dogs')).toContain('CREATE OR ALTER VIEW');
        expect(ManageMetadataBase.ModifiedEntityList.sort()).toEqual(['Dogs', 'Pets']);
    });

    it('calculates the column instead when only Computed was turned off', async () => {
        const s = await prepare(pets([col('Label', 'UPPER(Name)')]));
        expect(s.ok).toBe(true);
        const sql = await viewOf(s, 'Pets');
        expect(sql).toContain('UPPER(p.[Name]) AS [Label]');
        expect(sql).not.toContain('p.[Label]');
    });

    it('leaves the record with its Declaration, and both source lists when the column stays declared', async () => {
        expect((await prepare(pets())).connection.Writes).toEqual([]);
        // The stored declaration and sources stay, and the new source is added.
        expect(writes(await prepare(pets([col('Label', 'UPPER(Name)')])))).toEqual([{ Field: 'Label', Kind: 'combine stored', Record: expect.objectContaining({ Sources: sources('Name') }) }]);
    });
});

describe('the PostgreSQL check for a view to write again', () => {
    it('sees a parent\'s computed column the IS-A child\'s view lacks, unless it is leaving', async () => {
        const inherited = ['Name', 'Secret', 'Slug'];
        const s = await prepare(pets());
        s.connection.ViewColumns = ['ID', 'Breed', ...inherited];
        expect(await s.gen.ColumnsChanged(s.connection.Pool, s.world.Entity('Dogs'))).toBe(false);
        s.connection.ViewColumns = ['ID', 'Breed', 'Name', 'Secret'];
        expect(await s.gen.ColumnsChanged(s.connection.Pool, s.world.Entity('Dogs'))).toBe(true);
    });
});

describe('steps 3 and 4: the table, then the views in their normal form', () => {
    it('drops the column, writes the views again, then clears the record', async () => {
        const s = await prepare(pets());
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(true);
        expect(s.Dropped).toEqual(['Pets.Label']);
        expect(s.gen.Rewritten).toEqual([['Pets', 'Dogs']]);
        expect(await viewOf(s, 'Pets')).toContain('p.*');
        expect(await viewOf(s, 'Dogs')).not.toContain('[Label]');
        expect(cleared(s)).toEqual(['Label']);
    });

    it.each<[string, (gen: TestCodeGen) => void, string[]]>([
        ['its own view failed', gen => gen.Fail('Pets'), ['Dogs']],
        ['the view of an IS-A child failed', gen => gen.Fail('Dogs'), ['Pets']],
        ['something failed and nothing says what', gen => gen.FailSomething(), ['Pets', 'Dogs']],
    ])('keeps the column and its record, and puts it back in the views that lost it, when %s', async (_what, fail, rewritten) => {
        const s = await prepare(pets());
        fail(s.gen);
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(false);
        expect(s.Dropped).toEqual([]);
        expect(cleared(s)).toEqual([]);
        expect(s.gen.Rewritten).toEqual([rewritten]);
        expect(await viewOf(s, 'Pets')).toContain('p.*');
        expect(await viewOf(s, 'Dogs')).toContain('[Label]');
    });

    it('a failed drop puts a removed column back in the views, with its record, and names the cause', async () => {
        const s = await prepare(pets());
        vi.spyOn(s.gen.DBProvider, 'ApplyComputedColumnChange').mockRejectedValue(new Error('index IX depends on it'));
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(false);
        expect(logged.errors).toEqual(['Computed column "Label" on Pets stays in its table: index IX depends on it']);
        expect(s.gen.Failures).toHaveLength(1);
        expect(s.gen.Rewritten).toEqual([['Pets', 'Dogs']]);
        expect(await viewOf(s, 'Dogs')).toContain('[Label]');
        expect(cleared(s)).toEqual([]);
    });

    it('never writes a view that would lose a declared column when the kept one is back', async () => {
        // With Label out of the way, the text reads as SQL of its own. With Label back, it names a column nobody marked.
        const s = await prepare(pets([col('Shout', "CONCAT({{Secret}}, p.Label, '#')", { Sources: [{ Entity: 'Pets', Field: 'Secret' }] })]));
        expect(s.ok).toBe(true);
        vi.spyOn(s.gen.DBProvider, 'ApplyComputedColumnChange').mockRejectedValue(new Error('no'));
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(false);
        expect(s.gen.Rewritten).toEqual([['Dogs']]);
        expect(logged.errors).toEqual([expect.stringContaining('stays in its table'), expect.stringContaining('"Shout" on Pets')]);
    });

    it('a failed drop while turning Computed off leaves the views of step 2, and the record says Computed', async () => {
        const s = await prepare(pets([col('Label', 'UPPER(Name)')]));
        vi.spyOn(s.gen.DBProvider, 'ApplyComputedColumnChange').mockRejectedValue(new Error('no'));
        s.connection.Queries.length = 0;
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(false);
        expect(s.gen.Rewritten).toEqual([]);
        expect(await viewOf(s, 'Pets')).not.toContain('p.*');
        expect(await s.gen.Sync(s.connection.Pool, s.world.Entities)).toBe(true);
        expect(s.connection.Writes.filter(w => w.includes('DeclaredColumn'))).toEqual([]);
        expect(logged.errors).toHaveLength(1);
    });

    it('a dropped column is not listed by a view that still lists columns for another one', async () => {
        const s = await prepare(pets([col('Extra', 'UPPER(Name)')], [applied('Extra')]), { Table: [...petsTable, column('Extra', true)] });
        vi.spyOn(s.gen.DBProvider, 'ApplyComputedColumnChange').mockImplementation(async (_pool, c) => { if (c.Column === 'Extra') throw new Error('no'); });
        await s.gen.Finish(s.connection.Pool, s.world.Entities);
        const sql = await viewOf(s, 'Pets');
        expect(sql).not.toContain('p.*');
        expect(sql).not.toContain('[Label]');
        expect(sql).toContain('UPPER(p.[Name]) AS [Extra]');
    });

    it('reports a record it could not clear', async () => {
        const s = await prepare(pets());
        s.connection.FieldRows = [fieldRow('Label', { EntityID: idOf('Pets'), Configuration: '{bad' })];
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(false);
        expect(logged.errors.join()).toContain('Pets.Label: the record of the removed column was not cleared');
    });
});

describe('a run that finishes, or has nothing to do', () => {
    it('finishes a removal whose column is already out of the table', async () => {
        const s = await prepare(pets(), { Table: petsTable.filter(c => c.Name !== 'Label') });
        expect(s.ok).toBe(true);
        expect(await viewOf(s, 'Pets')).toContain('p.*');
        expect(await viewOf(s, 'Dogs')).not.toContain('[Label]');
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(true);
        expect([s.Dropped, s.gen.Rewritten, cleared(s)]).toEqual([[], [], ['Label']]);
    });

    it('never touches a computed column nobody declared, or a plain column of the same name', async () => {
        for (const Table of [petsTable.map(c => c.Name === 'Label' ? column('Label') : c), petsTable]) {
            const specs = pets();
            if (Table === petsTable) specs[0].Fields = specs[0].Fields.filter(f => f.Name !== 'Label').concat({ Name: 'Label', ...inTable });
            const s = await prepare(specs, { Table });
            await s.gen.Finish(s.connection.Pool, s.world.Entities);
            expect(s.Dropped).toEqual([]);
        }
    });

    it('clears a removed view column only after its view was written', async () => {
        const viewOnly = { Name: 'Label', IsVirtual: true, Configuration: record([['Pets', 'Secret']], { Declaration: col('Label', 'Secret'), DeclaredIn: 'Metadata' }) };
        const specs = () => { const s = pets(); s[0].Fields = s[0].Fields.map(f => f.Name === 'Label' ? viewOnly : f); return s; };
        const Table = petsTable.filter(c => c.Name !== 'Label');
        const failed = await prepare(specs(), { Table });
        expect(await viewOf(failed, 'Pets')).toContain('CREATE OR ALTER VIEW');
        failed.gen.Fail('Pets');
        await failed.gen.Finish(failed.connection.Pool, failed.world.Entities);
        expect(cleared(failed)).toEqual([]);
        const written = await prepare(specs(), { Table });
        await written.gen.Finish(written.connection.Pool, written.world.Entities);
        expect([written.Dropped, cleared(written)]).toEqual([[], ['Label']]);
    });

    it('a custom view keeps a removed column hidden while the view has it or could not be refreshed', async () => {
        const custom = async (viewColumns: string[], fail = false) => {
            const specs = pets();
            specs[0].Extra = { BaseViewGenerated: false };
            const s = await prepare(specs);
            s.connection.Columns.vwPets = viewColumns.map(n => column(n));
            if (fail) s.gen.FailCustomRefresh();
            await s.gen.Finish(s.connection.Pool, s.world.Entities);
            return cleared(s);
        };
        expect(await custom(['ID', 'Name'])).toEqual(['Label']);
        expect(await custom(['ID', 'Name'], true)).toEqual([]);
        expect(await custom(['ID', 'Label'])).toEqual([]);
        expect(logged.warnings.join()).toContain('CodeGen does not write the view vwPets, which still has it');
    });

    it('stops before any view when a computed column is not in the table as declared', async () => {
        const changed = await prepare(pets([col('Label', 'UPPER(Name)', { Computed: true })]));
        expect(changed.ok).toBe(false);
        expect(logged.errors.join()).toContain('its table does not have it as declared');
        expect(changed.connection.Writes).toEqual([]);
        const refused = await prepare(pets([col('Label', 'Secret', { Computed: true }), col('New', 'Secret', { Computed: true })]));
        expect(refused.ok).toBe(false);
        expect(logged.errors.join()).toContain('"New" on Pets: its table does not have it as declared');
        const right = await prepare(pets([col('Label', 'Secret', { Computed: true })]));
        expect(right.ok).toBe(true);
        // The record says the table has it as declared, and the table does not.
        const behind = await prepare(pets([col('Label', 'Secret', { Computed: true })]), { Table: petsTable.map(c => c.Name === 'Label' ? column('Label', true, 'UPPER([Name])') : c) });
        expect(behind.ok).toBe(false);
    });

    it('logs the record of a new column before the view, for a database that has the field', async () => {
        const s = await prepare(pets([col('Label', 'Secret', { Computed: true }), col('Fresh', 'UPPER(Name)', { Field: { Configuration: { Clone: {} } } })]));
        expect(writes(s)).toEqual([{ Field: 'Fresh', Kind: 'combine stored', Record: expect.objectContaining({ Sources: sources('Name') }) }]);
        expect(s.connection.Writes[0]).toContain(`'$."Clone"', JSON_QUERY('{}')`);
        expect(s.connection.Writes[0]).toContain(`WHERE [EntityID] = '${idOf('Pets')}' AND [Name] = 'Fresh'`);
        // The field was created with this very record. That database gets the statement that narrows it all the same.
        s.connection.FieldRows.push(fieldRow('Fresh', { EntityID: idOf('Pets'), Configuration: JSON.stringify({ Clone: {}, DeclaredColumn: writes(s)[0].Record }) }));
        s.connection.Queries.length = 0;
        expect(await s.gen.Sync(s.connection.Pool, s.world.Entities)).toBe(true);
        expect(writes(s).map(w => [w.Field, w.Kind])).toEqual([['Fresh', 'replace']]);
    });

    it('narrows the record of a computed column the metadata pass just added, for a database that has the field', async () => {
        const specs = pets([col('Label', 'Secret', { Computed: true })]);
        const again = async () => {
            const s = await prepare(specs);
            s.connection.Queries.length = 0;
            await s.gen.Sync(s.connection.Pool, s.world.Entities);
            return writes(s).map(w => w.Kind);
        };
        ManageMetadataBase.PendingDeclaredFields = new Map([[ManageMetadataBase.DeclaredFieldKey(idOf('Pets'), 'Label'), { Configuration: '{}' }]]);
        expect(await again()).toEqual(['replace']);
        expect(await again()).toEqual([]);
    });

    it.each<[string, (gen: TestCodeGen) => void, Record<string, unknown>]>([
        ['nothing says which view failed', gen => gen.FailSomething(), {}],
        ['a custom view could not be refreshed', gen => gen.FailCustomRefresh(), { BaseViewGenerated: false, GeneratedBaseViewName: 'vwPetsInner' }],
    ])('neither narrows sources nor prunes fields when %s', async (_what, fail, Extra) => {
        const specs = pets([col('Label', 'Secret', { Computed: true }), col('Extra', 'UPPER(Name)')], [{ Name: 'Extra', IsVirtual: true }]);
        specs[0].Extra = Extra;
        const s = await prepare(specs);
        s.connection.Queries.length = 0;
        fail(s.gen);
        expect(await s.gen.Sync(s.connection.Pool, s.world.Entities)).toBe(true);
        expect(s.connection.Writes).toEqual([]);
        expect(s.gen.KeptFromPrune(s.world.Entities)).toContain('Pets');
        const fine = await prepare(specs);
        fine.connection.Queries.length = 0;
        expect(await fine.gen.Sync(fine.connection.Pool, fine.world.Entities)).toBe(true);
        expect(writes(fine).map(w => w.Kind)).toEqual(['replace']);
        expect(fine.gen.KeptFromPrune(fine.world.Entities)).toEqual([]);
    });
});

describe('turning Computed on for a column the view calculates', () => {
    const calculated = { Name: 'Label', IsVirtual: true, Configuration: record([['Pets', 'Secret']], { Declaration: col('Label', 'Secret'), DeclaredIn: 'Metadata' }) };
    const plainTable = petsTable.filter(c => c.Name !== 'Label');
    const on = (SQL = 'UPPER(Name)', Extra: Record<string, unknown> = {}): EntitySpec[] => {
        const specs = pets([col('Label', SQL, { Computed: true })]);
        specs[0].Fields = specs[0].Fields.map(f => f.Name === 'Label' ? calculated : f);
        specs[0].Extra = Extra;
        return specs;
    };
    /** Runs the last steps, noting the table change among the writes, and how the views read right then. */
    const finish = async (s: Setup, refusal?: Error) => {
        const during: string[] = [];
        s.connection.Queries.length = 0;
        const change = vi.spyOn(s.gen.DBProvider, 'ApplyComputedColumnChange').mockImplementation(async () => {
            during.push(await viewOf(s, 'Pets'));
            s.connection.Queries.push('UPDATE the table');
            if (refusal) throw refusal;
        });
        const ok = await s.gen.Finish(s.connection.Pool, s.world.Entities);
        return { ok, during, changes: change.mock.calls.map(c => c[1]) };
    };

    it.each<[string, () => CodeGenDatabaseProvider, (n: string) => string]>([
        ['SQL Server', () => new SQLServerCodeGenProvider(), n => `[${n}]`],
        ['PostgreSQL', () => new PostgreSQLCodeGenProvider(), n => `"${n}"`],
    ])('%s: the view first calculates it beside a list of the table\'s other columns', async (_name, make, q) => {
        const s = await prepare(on(), { Table: plainTable });
        expect([s.ok, s.Dropped]).toEqual([true, []]);
        s.gen.DBProvider = make();
        const sql = await viewOf(s, 'Pets');
        for (const name of ['ID', 'Name', 'Secret', 'Slug']) expect(sql).toContain(`p.${q(name)}`);
        expect(sql).not.toContain('p.*');
        expect(sql).not.toContain(`p.${q('Label')}`);
        expect(sql).toMatch(/UPPER\(p\..Name.\) AS .Label./i);
        expect(await viewOf(s, 'Dogs')).not.toContain(q('Label'));
        expect([...ManageMetadataBase.ModifiedEntityList].sort()).toEqual(['Dogs', 'Pets']);
    });

    it('saves both source lists before anything changes, and does not say Computed', async () => {
        expect(writes(await prepare(on(), { Table: plainTable }))).toEqual([{ Field: 'Label', Kind: 'combine stored', Record: {
            Declaration: col('Label', 'UPPER(Name)'), DeclaredIn: 'Metadata', Sources: sources('Name'),
        } }]);
    });

    it('then adds it to the table, records that, and writes the views in their normal form', async () => {
        const s = await prepare(on(), { Table: plainTable });
        const { ok, during, changes } = await finish(s);
        expect(ok).toBe(true);
        expect(changes).toEqual([{ Schema: 'app', Table: 'Pets', Column: 'Label', Drop: false, Add: { SQL: 'UPPER([Name])', Type: undefined } }]);
        expect(during[0]).not.toContain('p.*');
        const writes = s.connection.Writes;
        const at = writes.indexOf('UPDATE the table');
        expect(writes.slice(0, at).join()).not.toContain('"Computed":true');
        expect(writes[at + 1]).toContain('"Computed":true');
        expect(s.gen.Rewritten).toEqual([['Pets', 'Dogs']]);
        const own = await viewOf(s, 'Pets');
        expect(own).toContain('p.*');
        expect(own).not.toContain('[Label]');
        expect(await viewOf(s, 'Dogs')).toContain('__mj_isa_p1.[Label]');
        expect(await s.gen.Sync(s.connection.Pool, s.world.Entities)).toBe(true);
        expect(s.connection.Writes.at(-1)).toMatch(/"Computed":true.*"Sources":\[\{"Entity":"Pets","Field":"Name"\}\]/);
    });

    it('writes the views that show it through a foreign key again too, so the next run changes nothing', async () => {
        const named = on();
        named[0].Info = { NewColumns: [col('Label', 'UPPER(Name)', { Computed: true, Field: { IsNameField: true } })] };
        const joins = (field: string) => foreignKey('PetID', 'Pets', { IncludeRelatedEntityNameFieldInBaseView: false, RelatedEntityJoinFields: JSON.stringify({ fields: [{ field }] }) });
        const s = await prepare([...named,
            { Name: 'Visits', Fields: [foreignKey('PetID', 'Pets')] },
            { Name: 'Bills', Fields: [joins('Label')] },
            { Name: 'Toys', Fields: [joins('Name')] },
            { Name: 'Broken', Fields: [foreignKey('PetID', 'Pets')] },
        ], { Table: plainTable });
        for (const name of ['Visits', 'Bills', 'Toys', 'Broken']) expect(await viewOf(s, name)).toMatch(name === 'Toys' ? /\[Pets\] AS/ : /\[vwPets\] AS/);
        s.gen.Fail('Broken');
        expect((await finish(s)).ok).toBe(true);
        expect(s.gen.Rewritten).toEqual([['Pets', 'Dogs', 'Visits', 'Bills']]);
        for (const name of ['Visits', 'Bills']) expect(await viewOf(s, name)).toMatch(/\[Pets\] AS/);
    });

    it('a refused add leaves the view as it is, with a record that says what the view does', async () => {
        const s = await prepare(on(), { Table: plainTable });
        const { ok } = await finish(s, new Error('the database says no.'));
        expect(ok).toBe(false);
        expect(logged.errors).toEqual(['Declared column "Label" on Pets: the database says no. Remove "Computed" to calculate it in the view instead.']);
        expect(s.gen.Failures).toHaveLength(1);
        expect(s.gen.Rewritten).toEqual([]);
        expect(await viewOf(s, 'Pets')).toContain('UPPER(p.[Name]) AS [Label]');
        expect(await s.gen.Sync(s.connection.Pool, s.world.Entities)).toBe(true);
        expect(s.connection.Writes.join()).not.toContain('Computed');
        expect(s.connection.Writes.at(-1)).toMatch(/UPPER\(Name\).*"Sources":\[\{"Entity":"Pets","Field":"Name"\}\]/);
    });

    it.each<[string, (gen: TestCodeGen) => void]>([
        ['its own view failed', gen => gen.Fail('Pets')],
        ['the view of an IS-A child failed', gen => gen.Fail('Dogs')],
        ['something failed and nothing says what', gen => gen.FailSomething()],
    ])('does not touch the table when %s', async (_what, fail) => {
        const s = await prepare(on(), { Table: plainTable });
        fail(s.gen);
        const { ok, changes } = await finish(s);
        expect([ok, changes, s.gen.Rewritten]).toEqual([false, [], []]);
        expect(logged.warnings.join()).toContain('Computed column "Label" on Pets is not in its table yet, because these views were not written');
    });

    /** The specs as a run leaves them that stopped right after it changed the table. */
    const stopped = (specs: EntitySpec[]): EntitySpec[] => {
        specs[0].Fields = specs[0].Fields.map(f => {
            if (f.Name !== 'Label') return f;
            const { DeclaredColumn } = JSON.parse(String(f.Configuration)) as { DeclaredColumn: IDeclaredColumnRecord };
            return { ...f, Configuration: JSON.stringify({ DeclaredColumn: { ...DeclaredColumn, EnteringTable: true } }) };
        });
        return specs;
    };

    it('finishes a move that stopped after the table changed, replacing what is there', async () => {
        for (const SQL of ['UPPER([Name])', '[Secret]']) {
            const s = await prepare(stopped(on()), { Table: [...plainTable, column('Label', true, SQL)] });
            expect(s.ok).toBe(true);
            expect(await viewOf(s, 'Pets')).not.toContain('p.[Label]');
            const { ok, changes } = await finish(s);
            expect(ok).toBe(true);
            expect(changes).toEqual([expect.objectContaining({ Column: 'Label', Drop: true })]);
        }
    });

    it.each<[string, Record<string, unknown>[], boolean]>([
        ['Computed is off again', [col('Label', 'Secret')], true],
        ['the declaration is gone', [], false],
    ])('takes the column of a stopped move out of the table when %s, and an author\'s never', async (_what, declared, stays) => {
        const specs = on();
        specs[0].Info = { NewColumns: declared };
        specs[0].Fields = specs[0].Fields.map(f => f.Name === 'Label' ? { ...f, IsComputed: true } : f);
        const unmarked = await prepare(specs, { Table: petsTable });
        await unmarked.gen.Finish(unmarked.connection.Pool, unmarked.world.Entities);
        expect(unmarked.Dropped).toEqual([]);
        expect([unmarked.ok, logged.errors]).toEqual(stays ? [false, ['Declared column "Label" on Pets: its name matches a column the view already has.']] : [true, []]);
        expect(cleared(unmarked)).toEqual(stays ? [] : ['Label']);
        stopped(specs);
        const s = await prepare(specs, { Table: petsTable });
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(true);
        expect([s.Dropped, cleared(s)]).toEqual([['Pets.Label'], stays ? [] : ['Label']]);
        const theirs = await prepare(specs, { Table: [...plainTable, column('Label', true, 'lower([Name])')] });
        await theirs.gen.Finish(theirs.connection.Pool, theirs.world.Entities);
        expect(theirs.Dropped).toEqual([]);
    });

    it.each<[string, (s: Setup) => Promise<unknown>]>([
        ['its replacement is refused', s => finish(s, new Error('in use'))],
        ['the view of an IS-A child failed', s => { s.gen.Fail('Dogs'); return finish(s); }],
    ])('keeps the mark of a stopped move when %s, so that a later removal still drops the column', async (_what, fail) => {
        const s = await prepare(stopped(on()), { Table: petsTable });
        await fail(s);
        await s.gen.Sync(s.connection.Pool, s.world.Entities);
        const last = writes(s).filter(w => w.Field === 'Label' && w.Kind !== 'combine stored').at(-1)?.Record;
        // The table still has the earlier expression, so that is what a later run must find in the record.
        if (last) expect([last.EnteringTable, last.Declaration?.Expressions?.[0].SQL]).toEqual([true, 'Secret']);

        const gone = stopped(on());
        gone[0].Info = { NewColumns: [] };
        const next = await prepare(gone, { Table: petsTable });
        await next.gen.Finish(next.connection.Pool, next.world.Entities);
        expect([next.Dropped, cleared(next)]).toEqual([['Pets.Label'], ['Label']]);
    });

    it('keeps the mark when the table has the column but its record could not be saved', async () => {
        const s = await prepare(on(), { Table: plainTable });
        vi.spyOn(s.gen.DBProvider, 'ApplyComputedColumnChange').mockImplementation(async () => {
            s.connection.Columns.Pets = [...plainTable, column('Label', true, 'UPPER([Name])')];
            throw new Error('connection lost');
        });
        s.connection.Queries.length = 0;
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(false);
        await s.gen.Sync(s.connection.Pool, s.world.Entities);
        expect(writes(s).filter(w => w.Field === 'Label').map(w => w.Record?.EnteringTable)).toEqual([true]);
    });

    it('stops before any view when the table cannot hold the expression', async () => {
        const s = await prepare(on('(SELECT COUNT(*) FROM app.Other)'), { Table: plainTable });
        expect(s.ok).toBe(false);
        expect(logged.errors.join()).toContain('Remove "Computed"');
        expect(s.connection.Writes).toEqual([]);
    });

    it('goes together with a removal on the same table: one more write of the views', async () => {
        const specs = on();
        specs[0].Fields.push(applied('Old'));
        const s = await prepare(specs, { Table: [...plainTable, column('Old', true)] });
        const { ok, during, changes } = await finish(s);
        expect(ok).toBe(true);
        expect(changes.map(c => [c.Column, c.Drop])).toEqual([['Old', true], ['Label', false]]);
        for (const sql of during) expect(sql).not.toMatch(/p\.\*|p\.\[(Old|Label)\]/);
        expect(s.gen.Rewritten).toEqual([['Pets', 'Dogs']]);
    });
});

describe('an entity outside the API, whose view this pass does not write', () => {
    const outside = (fields: EntitySpec['Fields'] = [], columns: Record<string, unknown>[] = []): EntitySpec[] => {
        const specs = pets(columns, fields);
        specs[0].Extra = { IncludeInAPI: false };
        return specs;
    };

    it('drops a removed computed column nothing reads, and clears its record', async () => {
        const s = await prepare(outside());
        expect(s.ok).toBe(true);
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(true);
        expect([s.Dropped, cleared(s)]).toEqual([['Pets.Label'], ['Label']]);
        expect(s.gen.Rewritten.flat()).not.toContain('Pets');
    });

    it('names what still reads the column, keeps column and record, and lets the run go on', async () => {
        const s = await prepare(outside(), { Blocker: 'view [app].[vwPets]' });
        expect(s.ok).toBe(true);
        expect(await s.gen.Finish(s.connection.Pool, s.world.Entities)).toBe(true);
        expect([s.Dropped, cleared(s), logged.errors]).toEqual([[], [], []]);
        expect(logged.warnings.join()).toContain('Computed column "Label" on Pets cannot be removed from its table: view [app].[vwPets] depends on it.');
    });

    it('clears a removed view column once the old view is without it', async () => {
        const seen = { Name: 'Seen', IsVirtual: true, Configuration: record([['Pets', 'Secret']], { Declaration: col('Seen', 'Secret'), DeclaredIn: 'Metadata' }) };
        const s = await prepare(outside([seen]));
        s.connection.Columns.vwPets = [column('ID'), column('Seen')];
        await s.gen.Finish(s.connection.Pool, s.world.Entities);
        expect(cleared(s)).toEqual(['Label']);
        expect(logged.warnings.join()).toContain('Removed column "Seen" on Pets stays hidden, because CodeGen does not write the view vwPets, which still has it.');
        const gone = await prepare(outside([seen]));
        await gone.gen.Finish(gone.connection.Pool, gone.world.Entities);
        expect(cleared(gone).sort()).toEqual(['Label', 'Seen']);
    });

    it('leaves a column that only lost "Computed" in the table, because no view would calculate it', async () => {
        const s = await prepare(outside([], [col('Label', 'UPPER(Name)')]));
        await s.gen.Finish(s.connection.Pool, s.world.Entities);
        expect([s.ok, s.Dropped, cleared(s)]).toEqual([true, [], []]);
    });
});
