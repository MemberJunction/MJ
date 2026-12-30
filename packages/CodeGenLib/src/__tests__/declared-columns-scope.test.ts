/**
 * Declarations apply only in the schemas CodeGen manages (`excludeSchemas` / `includeSchemas`), on
 * the real classes of both passes. Everything is still known for sources and joins, but of an entity
 * out of scope only what is already applied to it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('mssql', () => ({}));
const logged = vi.hoisted(() => ({ errors: [] as string[], warnings: [] as string[], status: [] as string[] }));
vi.mock('../Misc/status_logging', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../Misc/status_logging')>()),
    logError: (m: string) => { logged.errors.push(String(m)); },
    LogWarning: (m: string) => { logged.warnings.push(String(m)); },
    logStatus: (m: string) => { logged.status.push(String(m)); },
}));

import { UserInfo, type EntityInfo } from '@memberjunction/core';
import { configInfo } from '../Config/config';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { EntitiesNotInExcludedSchemas } from '../Database/schema-filters';
import { ApplyFieldSettings, type DeclaredMetadataContext } from '../Database/declared-columns/metadata-pass';
import { SQLLogging } from '../Misc/sql_logging';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { fieldRow, foreignKey, idOf, record, recordWrite, restoreMetadata, useMetadata, type EntitySpec, type World } from './fixtures/declared-columns';

class TestCodeGen extends SQLCodeGenBase {
    public Prepare(pool: CodeGenConnection, entities: EntityInfo[]) { return this.PrepareDeclaredColumns(pool, entities, []); }
    public Sync(pool: CodeGenConnection, entities: EntityInfo[]) { return this.SyncDeclaredFields(pool, entities); }
    public get Failures() { return this.sqlPassFailures; }
    /** The steps of a whole pass that change views, tables and fields, as they ran. */
    public Steps: string[] = [];
    public TablesChange = true;
    protected override async FinishColumnMoves(...args: Parameters<SQLCodeGenBase['FinishColumnMoves']>) {
        this.Steps.push('tables');
        return await super.FinishColumnMoves(...args) && this.TablesChange;
    }
}

class TestManageMetadata extends ManageMetadataBase {
    public Context(pool: CodeGenConnection) { return this.createDeclaredMetadataContext(pool); }
    public Computed(context: DeclaredMetadataContext) { return this.applyDeclaredComputedColumns(context); }
    public Retract(pool: CodeGenConnection) { return this.retractRemovedConfigDeclarations(pool, null, []); }
}

/** Answers from the metadata in use, and records everything it is asked to run. */
class FakeConnection {
    public Queries: string[] = [];
    public Configurations: Array<Record<string, string | null>> = [];
    public FieldRows: Array<Record<string, unknown>> = [];

    constructor(world: World) {
        this.Configurations = world.Entities.filter(e => e.Configuration)
            .map(e => ({ Name: e.Name, SchemaName: e.SchemaName, BaseTable: e.BaseTable, Configuration: JSON.stringify(e.ConfigurationObject) }));
        this.FieldRows = world.Entities.flatMap(e => e.Fields.map(f =>
            fieldRow(f.Name, { EntityID: e.ID, Configuration: f.ConfigurationObject ? JSON.stringify(f.ConfigurationObject) : null })));
    }

    public async query(sql: string): Promise<CodeGenQueryResult> {
        this.Queries.push(sql);
        if (sql.includes('sys.columns')) return { recordset: [{ Name: 'Name', IsComputed: false, Type: 'nvarchar' }] };
        if (/FROM .*Entity\W? WHERE .*Configuration/.test(sql)) return { recordset: this.Configurations };
        if (/FROM .*EntityField\W? WHERE/.test(sql)) return { recordset: this.FieldRows.filter(r => sql.includes(String(r.EntityID))) };
        return { recordset: [] };
    }

    public get Pool(): CodeGenConnection {
        return this as unknown as CodeGenConnection;
    }

    public get Changes(): string[] {
        return this.Queries.filter(q => /^UPDATE|ALTER TABLE/.test(q));
    }
}

const col = (Name: string, SQL: string, extra: Record<string, unknown> = {}) => ({ Name, Expressions: [{ Platform: 'sqlserver' as const, SQL }], ...extra });
const isName = { Field: { IsNameField: true } };
const plainName = { Name: 'Name', IsNameField: true, AutoUpdateIsNameField: false };

/** A core entity with two pinned name fields, which is an error where CodeGen manages it. */
const twoNames: EntitySpec = {
    Name: 'CoreBad', Schema: '__mj', Fields: [plainName], Info: { NewColumns: [col('Label', 'UPPER(Name)', isName)], Fields: [{ Name: 'Name', Field: { IsNameField: true } }] },
};
const cats: EntitySpec = { Name: 'Cats', Fields: [plainName], Info: { NewColumns: [col('Shout', 'UPPER(Name)')] } };

const manage = (provider: CodeGenDatabaseProvider = new SQLServerCodeGenProvider()): TestManageMetadata => {
    const md = new TestManageMetadata();
    (md as unknown as { _dbProvider: CodeGenDatabaseProvider })._dbProvider = provider;
    return md;
};

function sqlPass(specs: EntitySpec[], provider: CodeGenDatabaseProvider = new SQLServerCodeGenProvider()) {
    const world = useMetadata(specs);
    const connection = new FakeConnection(world);
    const gen = new TestCodeGen();
    gen.DBProvider = provider;
    // The entities the pass is given are the ones it generates: those in scope.
    const entities = EntitiesNotInExcludedSchemas(world.Entities, configInfo.excludeSchemas);
    return { gen, world, connection, prepare: () => gen.Prepare(connection.Pool, entities), sync: () => gen.Sync(connection.Pool, entities) };
}

let saved: { exclude: string[]; include: string[] | undefined };

beforeEach(() => {
    saved = { exclude: configInfo.excludeSchemas, include: configInfo.includeSchemas };
    configInfo.excludeSchemas = ['sys', '__MJ'];
    configInfo.includeSchemas = undefined;
    for (const list of Object.values(logged)) list.length = 0;
    ManageMetadataBase.ModifiedEntityList = [];
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (ds, sql) => (await ds.query(sql)).recordset);
    vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockResolvedValue();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    restoreMetadata();
    configInfo.excludeSchemas = saved.exclude;
    configInfo.includeSchemas = saved.include;
    ManageMetadataBase.ModifiedEntityList = [];
    ManageMetadataBase.SetEntityDeclarations([]);
    ManageMetadataBase.InvalidateSoftPKFKConfigCache();
    ManageMetadataBase.PendingDeclaredFields = new Map();
    ManageMetadataBase.FieldPruneExcludedEntityNames = [];
});

describe('the metadata pass', () => {
    const computed = (Name: string, Schema: string): EntitySpec => ({
        Name, Schema, Fields: [{ Name: 'Name' }],
        Info: { NewColumns: [col('Label', 'UPPER(Name)', { Computed: true })], Fields: [{ Name: 'Name', Field: { Description: `of ${Name}` } }] },
    });

    it('alters no table and writes no row in an excluded schema', async () => {
        const connection = new FakeConnection(useMetadata([computed('Cats', 'app'), computed('Core', '__mj')]));
        const md = manage();
        const context = (await md.Context(connection.Pool))!;
        expect(await md.Computed(context)).toBe(true);
        expect(await ApplyFieldSettings(context)).toEqual(['Cats']);
        const changes = connection.Changes.join('\n');
        expect(changes).toContain('ALTER TABLE [app].[Cats] ADD [Label]');
        expect(changes).toContain('of Cats');
        expect(changes).not.toContain('[__mj].[Core]');
        expect(changes).not.toContain(idOf('Core'));
        expect([...ManageMetadataBase.PendingDeclaredFields.keys()]).toEqual([ManageMetadataBase.DeclaredFieldKey(idOf('Cats'), 'Label')]);
        expect(ManageMetadataBase.ModifiedEntityList).toEqual(['Cats']);
    });

    it('an error in an excluded schema neither stops it nor is reported', async () => {
        const connection = new FakeConnection(useMetadata([computed('Cats', 'app'), twoNames]));
        const md = manage();
        expect(await md.Computed((await md.Context(connection.Pool))!)).toBe(true);
        expect(logged.errors).toEqual([]);
        expect(connection.Changes.join()).toContain('ALTER TABLE [app].[Cats]');
    });

    it('an unreadable Configuration fails the load only in a schema CodeGen manages', async () => {
        const connection = new FakeConnection(useMetadata([cats]));
        connection.Configurations.push({ Name: 'CoreBad', SchemaName: '__mj', BaseTable: 'CoreBad', Configuration: '{' });
        expect(await manage().LoadEntityDeclarations(connection.Pool, configInfo.excludeSchemas)).toBe(true);
        expect(logged.errors).toEqual([]);
        expect(await manage().LoadEntityDeclarations(connection.Pool, ['sys'])).toBe(false);
        expect(logged.errors).toEqual([expect.stringContaining('Entity CoreBad')]);
    });

    it('an unreadable Configuration in an excluded schema still stops the removal of file declarations', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'declared-scope-'));
        try {
            fs.writeFileSync(path.join(dir, 'schema.json'), JSON.stringify({ app: [{ TableName: 'Cats' }] }));
            vi.stubEnv('RSU_ADDITIONAL_SCHEMA_INFO_PATH', path.join(dir, 'schema.json'));
            ManageMetadataBase.InvalidateSoftPKFKConfigCache();
            const connection = new FakeConnection(useMetadata([cats]));
            connection.Configurations.push({ Name: 'CoreBad', SchemaName: '__mj', BaseTable: 'CoreBad', Configuration: '{' });
            const md = manage();
            await md.LoadEntityDeclarations(connection.Pool, configInfo.excludeSchemas);
            connection.Queries.length = 0;
            expect(await md.Retract(connection.Pool)).toBe(true);
            expect(connection.Queries).toEqual([]);
            expect(logged.status.join()).toContain('the Configuration of CoreBad cannot be read');
        }
        finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('the SQL pass', () => {
    const viewOf = async (s: ReturnType<typeof sqlPass>, name: string) => (await s.gen.GenerateBaseViewPieces(s.connection.Pool, s.world.Entity(name))).viewSQL;

    it('an error, a warning and an unreadable value in an excluded schema do not stop the customer\'s own', async () => {
        const undeclared = { Name: 'Old', IsVirtual: true, Configuration: record([['CoreOld', 'Name']], { Declaration: col('Old', 'Name'), DeclaredIn: 'Metadata' }) };
        const s = sqlPass([cats, twoNames, { Name: 'CoreOld', Schema: '__mj', Fields: [{ Name: 'Name' }, undeclared] }]);
        s.connection.Configurations.push({ Name: 'CoreUnread', SchemaName: '__mj', BaseTable: 'CoreUnread', Configuration: '{' });
        expect(await s.prepare()).toBe(true);
        expect([logged.errors, logged.warnings, s.gen.Failures]).toEqual([[], [], []]);
        expect(await viewOf(s, 'Cats')).toContain('UPPER(c.[Name]) AS [Shout]');
    });

    it('the same error in a schema it manages stops it', async () => {
        configInfo.excludeSchemas = ['sys'];
        const s = sqlPass([cats, twoNames]);
        expect(await s.prepare()).toBe(false);
        expect(logged.errors).toEqual([expect.stringContaining('two pinned name fields')]);
    });

    it('includeSchemas, once resolved, limits it the same way', async () => {
        configInfo.excludeSchemas = ['sys'];
        configInfo.includeSchemas = ['APP'];
        const s = sqlPass([cats, twoNames]);
        const schemas = { recordset: [{ SchemaName: 'app' }, { SchemaName: '__mj' }] };
        expect(await manage().ResolveIncludeSchemaScope({ query: async () => schemas } as unknown as CodeGenConnection)).toBe(true);
        expect(await s.prepare()).toBe(true);
        expect(logged.errors).toEqual([]);
    });

    it('reads a source in an excluded schema, but not a column that is only declared there', async () => {
        const count = (Column: string): EntitySpec[] => [
            { Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [col('Best', `(SELECT MAX(u.${Column}) FROM __mj.CoreUser u WHERE u.Name IS NOT NULL)`)] } },
            { Name: 'CoreUser', Schema: '__mj', Fields: [{ Name: 'Name' }], Info: { NewColumns: [col('Label', 'UPPER(Name)')] } },
        ];
        const reads = sqlPass(count('Name'));
        expect(await reads.prepare()).toBe(true);
        expect(await viewOf(reads, 'Cats')).toContain('AS [Best]');
        const unapplied = sqlPass(count('Label'));
        expect(await unapplied.prepare()).toBe(false);
        expect(logged.errors).toEqual([expect.stringContaining('"Best" on Cats: "Label" is not a column of CoreUser')]);
    });

    /** Cats belong to a core entity whose name field is `nameField`, with `label` declared as its name. */
    const owned = (label: EntitySpec['Fields'], nameField: Record<string, unknown> = {}): EntitySpec[] => [
        { Name: 'Cats', Fields: [foreignKey('OwnerID', 'CoreOwner', { RelatedEntitySchemaName: '__mj' }), { Name: 'Owner', IsVirtual: true }] },
        {
            Name: 'CoreOwner', Schema: '__mj', Fields: [{ Name: 'Name', ...nameField }, ...label],
            Info: { NewColumns: [col('Label', 'UPPER(Name)', isName)] },
        },
    ];
    const applied = {
        Name: 'Label', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false,
        Configuration: record([['CoreOwner', 'Name']], { Declaration: col('Label', 'UPPER(Name)', isName), DeclaredIn: 'Metadata' }),
    };

    it('joins a declared name that an excluded schema already has, with a record of what it copies', async () => {
        const s = sqlPass(owned([applied]));
        expect(await s.prepare()).toBe(true);
        expect(await viewOf(s, 'Cats')).toMatch(/\.\[Label\] AS \[Owner\][\s\S]*JOIN\s+\[__mj\]\.\[vwCoreOwner\]/);
        expect(await s.sync()).toBe(true);
        expect(s.connection.Changes).toEqual([expect.stringContaining('"Sources":[{"Entity":"CoreOwner","Field":"Label"}]'),
            expect.stringContaining('"Sources":[{"Entity":"CoreOwner","Field":"Label"}]')]);
        expect(s.connection.Changes.join()).not.toContain(idOf('CoreOwner'));
    });

    it('does not join a name that is declared there and not in the view yet', async () => {
        const s = sqlPass(owned([], { IsNameField: true }));
        expect(await s.prepare()).toBe(true);
        const sql = await viewOf(s, 'Cats');
        expect(sql).toContain('.[Name] AS [Owner]');
        expect(sql).not.toContain('Label');
    });

    it('keeps the record of a name copied from a copy, and clears one that no longer copies a declared column', async () => {
        const copyOf = (entity: string) => record([[entity, 'Owner']]);
        const specs = (upstream: string | null): EntitySpec[] => [
            { Name: 'Toys', Fields: [foreignKey('CatID', 'CoreCats', { RelatedEntitySchemaName: '__mj' }), { Name: 'Cat', IsVirtual: true, Configuration: copyOf('CoreCats') }] },
            { Name: 'CoreCats', Schema: '__mj', Fields: [{ Name: 'Owner', IsVirtual: true, IsNameField: true, Configuration: upstream }] },
        ];
        const kept = sqlPass(specs(record([['CoreOwner', 'Label']])));
        expect(await kept.prepare()).toBe(true);
        expect(await kept.sync()).toBe(true);
        expect(kept.connection.Changes).toEqual([]);

        const stale = sqlPass(specs(null));
        expect(await stale.prepare()).toBe(true);
        expect(await stale.sync()).toBe(true);
        expect(stale.connection.Changes).toEqual([expect.stringContaining(`WHERE [EntityID] = '${idOf('Toys')}' AND [Name] = 'Cat'`)]);
        expect(stale.connection.Changes.map(recordWrite)).toEqual([{ Field: 'Cat', Kind: 'clear' }]);
    });

    it('in a schema it manages, a leftover record does not make a column declared', async () => {
        const leftover = { IsVirtual: true, Configuration: record([['Gone', 'Label']]) };
        const s = sqlPass([
            { Name: 'Toys', Fields: [foreignKey('CatID', 'Cats'), { Name: 'Cat', ...leftover }] },
            { Name: 'Cats', Fields: [{ Name: 'Owner', IsNameField: true, ...leftover }] },
        ]);
        expect(await s.prepare()).toBe(true);
        expect(await s.sync()).toBe(true);
        expect(s.connection.Changes.map(recordWrite)).toEqual([{ Field: 'Cat', Kind: 'clear' }, { Field: 'Owner', Kind: 'clear' }]);
    });

    it('leaves the records of an excluded schema as they are, also for a column nobody declares any more', async () => {
        const gone = { ...applied, Name: 'Gone', IsNameField: false };
        const s = sqlPass([cats, { Name: 'CoreOwner', Schema: '__mj', Fields: [{ Name: 'Name' }, gone], Info: { NewColumns: [] } }]);
        expect(await s.prepare()).toBe(true);
        expect(await s.sync()).toBe(false); // Shout has no field row here
        expect(s.connection.Queries.join()).not.toContain(idOf('CoreOwner'));
    });
});

describe('CaptureEntitySQL (the PostgreSQL migration bake)', () => {
    const capture = (specs: EntitySpec[], name: string, unreadable?: string) => {
        const s = sqlPass(specs);
        if (unreadable) s.connection.Configurations.push({ Name: 'Unread', SchemaName: unreadable, BaseTable: 'Unread', Configuration: '{' });
        return s.gen.CaptureEntitySQL({ pool: s.connection.Pool, entity: s.world.Entity(name), directory: '', onlyPermissions: false, writeFiles: false, skipExecution: false });
    };

    it('is not stopped by an excluded schema', async () => {
        expect((await capture([cats, twoNames], 'Cats', '__mj')).sql).toContain('AS [Shout]');
    });

    it('resolves includeSchemas itself, and leaves the configuration as it was', async () => {
        configInfo.excludeSchemas = ['sys'];
        await expect(capture([cats, twoNames], 'Cats')).rejects.toThrow('two pinned name fields');
        configInfo.includeSchemas = ['app'];
        expect((await capture([cats, twoNames], 'Cats')).sql).toContain('AS [Shout]');
        expect(configInfo.excludeSchemas).toEqual(['sys']);
    });

    it('manages the schema of the entity it captures, so an excluded one keeps its columns and its errors', async () => {
        const core: EntitySpec = { ...cats, Name: 'CoreCats', Schema: '__mj' };
        expect((await capture([core], 'CoreCats')).sql).toContain('AS [Shout]');
        await expect(capture([core], 'CoreCats', '__mj')).rejects.toThrow('could not be read');
        await expect(capture([twoNames], 'CoreBad')).rejects.toThrow('two pinned name fields');
    });

    it('manages only that schema when a "%" pattern excludes it along with others', async () => {
        configInfo.excludeSchemas = ['a%', '__M%'];
        const also: EntitySpec = { ...twoNames, Name: 'AlsoBad', Schema: 'archive' };
        expect((await capture([cats, twoNames, also], 'Cats')).sql).toContain('AS [Shout]');
        await expect(capture([cats, also], 'AlsoBad')).rejects.toThrow('two pinned name fields');
    });
});

describe('the whole SQL pass', () => {
    const user = new UserInfo(undefined, { ID: idOf('User'), Name: 'Test', Email: 'test@example.com' });

    /** Runs the whole pass, with the steps that need a real database or files replaced. */
    async function run(gen: TestCodeGen, world: World, connection: FakeConnection, viewsWork: boolean, refreshWorks = true, drift = { entities: [] as string[], probeFailed: false }) {
        const nothing = (): Promise<void> => Promise.resolve();
        const steps = gen as unknown as Record<'loadExistingRoutines' | 'loadExistingBaseViews' | 'loadExistingIndexes' | 'markEntitiesForCascadeDeleteRegeneration' |
            'prepareFieldSecurityRunContext' | 'validateAlternateBaseViewsForEntities', () => Promise<void>>;
        for (const step of ['loadExistingRoutines', 'loadExistingBaseViews', 'loadExistingIndexes', 'markEntitiesForCascadeDeleteRegeneration',
            'prepareFieldSecurityRunContext', 'validateAlternateBaseViewsForEntities'] as const) vi.spyOn(steps, step).mockImplementation(nothing);
        vi.spyOn(gen, 'RunCustomSQLScripts').mockResolvedValue(true);
        vi.spyOn(gen, 'DeleteGeneratedEntityFiles').mockReturnValue(undefined);
        vi.spyOn(gen, 'GenerateAndExecuteEntitySQLToSeparateFiles').mockResolvedValue({ Success: true, Files: [] });
        vi.spyOn(gen, 'CreateCombinedEntitySQLFiles').mockReturnValue([]);
        vi.spyOn(gen, 'RefreshCustomBaseViewsLive').mockResolvedValue(refreshWorks);
        vi.spyOn(gen, 'ApplyPermissions').mockResolvedValue(true);
        vi.spyOn(gen, 'WarnOnOutOfScopeISAChildDrift').mockResolvedValue([]);
        // What runs from here on is what follows the views.
        vi.spyOn(gen.SQLUtilityObject, 'executeSQLFiles').mockImplementation(async () => {
            connection.Queries.length = 0;
            gen.Steps.push('views');
            return viewsWork;
        });
        vi.spyOn(gen.DBProvider, 'SQLObjectFailures', 'get').mockReturnValue(viewsWork ? [] : [{ File: 'f.sql', Object: 'CREATE VIEW [app].[vwCats]', Message: 'rejected' }]);
        vi.spyOn(ManageMetadataBase.prototype, 'FindPass2DriftEntities').mockResolvedValue(drift);
        const excluded: string[][] = [];
        const scopes: Array<string[] | undefined> = [];
        vi.spyOn(ManageMetadataBase.prototype, 'manageEntityFields').mockImplementation(async (...args) => {
            scopes.push(args[7]);
            gen.Steps.push('fields');
            excluded.push([...ManageMetadataBase.FieldPruneExcludedEntityNames]);
            return true;
        });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'declared-pass-'));
        try {
            return { ok: await gen.ManageSQLScriptsAndExecution(connection.Pool, world.Entities, dir, user), excluded, scopes };
        }
        finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }

    it.each([[true], [false]])('changes the tables between the views and the field prune, and reports that step: %s', async (tablesChange) => {
        const s = sqlPass([cats]);
        s.gen.TablesChange = tablesChange;
        s.connection.FieldRows.push(fieldRow('Shout', { EntityID: idOf('Cats') }));
        const { ok } = await run(s.gen, s.world, s.connection, true);
        expect([ok, logged.errors]).toEqual([tablesChange, []]);
        expect(s.gen.Steps).toEqual(['views', 'tables', 'fields']);
    });

    it('syncs the fields of drifted entities and of those with declarations, or of all when the drift probe fails', async () => {
        const plain: EntitySpec = { Name: 'Plain', Fields: [{ Name: 'Name' }] };
        for (const [probeFailed, expected] of [[false, ['Cats', 'Owls']], [true, undefined]] as const) {
            ManageMetadataBase.ModifiedEntityList = [];
            const s = sqlPass([cats, plain, { ...plain, Name: 'Owls' }]);
            s.connection.FieldRows.push(fieldRow('Shout', { EntityID: idOf('Cats') }));
            const { scopes } = await run(s.gen, s.world, s.connection, true, true, { entities: probeFailed ? [] : ['Owls'], probeFailed });
            expect(scopes.map(scope => scope && [...scope].sort())).toEqual([expected]);
        }
    });

    it('keeps an entity whose view failed in a SQL Server batch file out of the field prune, and its field rows as they were', async () => {
        const dogs: EntitySpec = { ...cats, Name: 'Dogs' };
        const s = sqlPass([cats, dogs]);
        s.connection.FieldRows.push(...['Cats', 'Dogs'].map(name => fieldRow('Shout', { EntityID: idOf(name) })));
        expect(await run(s.gen, s.world, s.connection, false)).toMatchObject({ ok: false, excluded: [['Cats']] });
        expect(s.connection.Changes.join()).toContain(idOf('Dogs'));
        expect(s.connection.Changes.join()).not.toContain(idOf('Cats'));
    });

    it('keeps an entity with a custom view out of the field prune when those views could not be refreshed', async () => {
        const custom: EntitySpec = { Name: 'Owls', Fields: [{ Name: 'Name' }], Extra: { BaseViewGenerated: false } };
        const outside: EntitySpec = { Name: 'Rats', Fields: [{ Name: 'Name' }], Extra: { BaseViewGenerated: false, IncludeInAPI: false } };
        for (const refreshWorks of [true, false]) {
            const s = sqlPass([cats, custom, outside]);
            s.connection.FieldRows.push(fieldRow('Shout', { EntityID: idOf('Cats') }));
            const { ok, excluded } = await run(s.gen, s.world, s.connection, true, refreshWorks);
            expect([ok, excluded]).toEqual([refreshWorks, [refreshWorks ? [] : ['Owls', 'Rats']]]);
        }
    });
});

describe('a subquery on an entity with no primary key', () => {
    const keyless = (SQL: string, extra: Record<string, unknown> = {}): EntitySpec[] => [
        { ...cats, Info: { NewColumns: [col('Total', SQL, extra)] } },
        { Name: 'Log Lines', Table: 'LogLine', Fields: [{ Name: 'Text' }, { Name: 'Unkeyed', IsPrimaryKey: true }] },
    ];
    const withoutKey = (s: ReturnType<typeof sqlPass>) => { for (const f of s.world.Entity('Log Lines').Fields) f.IsPrimaryKey = false; return s; };

    it.each([
        ['naming no column', '(SELECT COUNT(*) FROM app.LogLine)'],
        ['naming one', '(SELECT MAX(l.Text) FROM app.LogLine l)'],
    ])('is an error that names the declaration and the entity, when %s', async (_what, sql) => {
        const s = withoutKey(sqlPass(keyless(sql)));
        expect(await s.prepare()).toBe(false);
        expect(logged.errors).toEqual([expect.stringMatching(/"Total" on Cats: .*"app\.LogLine".*the entity "Log Lines" has no primary key/)]);
    });

    it('may still be listed in "Sources"', async () => {
        const s = withoutKey(sqlPass(keyless('app.fnTotal(Name)', { Sources: [{ Entity: 'Log Lines', Field: 'Text' }] })));
        expect(await s.prepare()).toBe(true);
        expect(logged.errors).toEqual([]);
    });
});

describe('PostgreSQL', () => {
    it('leaves an excluded schema alone in the same way', async () => {
        const pg = (spec: EntitySpec): EntitySpec => ({ ...spec, Info: { NewColumns: [{ Name: 'Shout', Expressions: [{ Platform: 'postgresql', SQL: 'upper("Name")' }] }] } });
        const s = sqlPass([pg(cats), twoNames], new PostgreSQLCodeGenProvider());
        expect(await s.prepare()).toBe(true);
        expect(logged.errors).toEqual([]);
        expect((await s.gen.GenerateBaseViewPieces(s.connection.Pool, s.world.Entity('Cats'))).viewSQL).toContain('AS "Shout"');
    });
});
