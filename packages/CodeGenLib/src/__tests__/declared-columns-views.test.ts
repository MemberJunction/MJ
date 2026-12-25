/**
 * Declared columns in the generated base views, and the SQL pass around them (design §4).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('mssql', () => ({}));
const logged = vi.hoisted(() => ({ errors: [] as string[], warnings: [] as string[], status: [] as string[] }));
vi.mock('../Misc/status_logging', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../Misc/status_logging')>()),
    logError: (m: string) => { logged.errors.push(String(m)); },
    LogWarning: (m: string) => { logged.warnings.push(String(m)); },
    logStatus: (m: string) => { logged.status.push(String(m)); },
}));

import type { EntityInfo } from '@memberjunction/core';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLLogging } from '../Misc/sql_logging';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult, PhasedExecutionResult } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { foreignKey, idOf, record, recordWrite, restoreMetadata, useMetadata, type EntitySpec, type World } from './fixtures/declared-columns';

class TestCodeGen extends SQLCodeGenBase {
    public Prepare(pool: CodeGenConnection, entities: EntityInfo[]) { return this.PrepareDeclaredColumns(pool, entities.filter(e => e.IncludeInAPI), entities.filter(e => !e.IncludeInAPI)); }
    public Sync(pool: CodeGenConnection, entities: EntityInfo[]) { return this.SyncDeclaredFields(pool, entities); }
    public get Run() { return this.declaredColumns; }
    public get ViewFailed() { return this.viewFailedEntityNames; }
    public FailedViews() { return [...this.FailedViewEntityNames()]; }
    public get Failures() { return this.sqlPassFailures; }
}

/** Answers the two reads the pass makes, and records everything it is asked to run. */
class FakeConnection {
    public Queries: string[] = [];
    public Configurations: Array<Record<string, string>> = [];
    public FieldRows: Array<Record<string, string | boolean | null>> = [];

    public async query(sql: string): Promise<CodeGenQueryResult> {
        this.Queries.push(sql);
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

function generator(provider: CodeGenDatabaseProvider = new SQLServerCodeGenProvider()): TestCodeGen {
    const gen = new TestCodeGen();
    gen.DBProvider = provider;
    return gen;
}

const col = (Name: string, SQL: string, extra: Record<string, unknown> = {}) => ({ Name, Expressions: [{ Platform: 'sqlserver', SQL }], ...extra });
const named = (Name: string, SQL: string) => col(Name, SQL, { Field: { IsNameField: true } });

/** Application Roles names itself from two foreign-key names. */
const appRoles = (sql = "NULLIF(CONCAT_WS(' · ', NULLIF(TRIM(Application), ''), NULLIF(TRIM(Role), '')), '')"): EntitySpec[] => [
    { Name: 'Applications', Fields: [{ Name: 'Name', IsNameField: true }] },
    { Name: 'Roles', Fields: [{ Name: 'Name', IsNameField: true }] },
    {
        Name: 'AppRoles',
        Fields: [
            foreignKey('ApplicationID', 'Applications', { RelatedEntityNameFieldMap: 'Application' }),
            foreignKey('RoleID', 'Roles', { RelatedEntityNameFieldMap: 'Role' }),
        ],
        Info: { NewColumns: [named('RecordName', sql)] },
    },
];

const employees = (sql: string, fields: Array<{ Name: string } & Record<string, unknown>> = []): EntitySpec[] => [
    {
        Name: 'Employees',
        Fields: [{ Name: 'FirstName' }, { Name: 'LastName' }, foreignKey('SupervisorID', 'Employees', { RelatedEntityNameFieldMap: 'Supervisor' }), ...fields],
        Info: { NewColumns: [named('Label', sql)] },
    },
];

async function prepare(specs: EntitySpec[], provider?: CodeGenDatabaseProvider, connection = new FakeConnection()) {
    const world = useMetadata(specs);
    connection.Configurations = world.Entities.filter(e => e.Configuration)
        .map(e => ({ Name: e.Name, SchemaName: e.SchemaName, BaseTable: e.BaseTable, Configuration: JSON.stringify(e.ConfigurationObject) }));
    const gen = generator(provider);
    const ok = await gen.Prepare(connection.Pool, world.Entities);
    return { gen, world, connection, ok };
}

async function view(gen: TestCodeGen, world: World, name: string, connection = new FakeConnection()) {
    return gen.GenerateBaseViewPieces(connection.Pool, world.Entity(name));
}

beforeEach(() => {
    logged.errors.length = 0;
    logged.warnings.length = 0;
    logged.status.length = 0;
    ManageMetadataBase.ModifiedEntityList = [];
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (ds, sql) => (await ds.query(sql)).recordset);
    vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockResolvedValue();
});

afterEach(() => {
    vi.restoreAllMocks();
    restoreMetadata();
    ManageMetadataBase.ModifiedEntityList = [];
    ManageMetadataBase.SetEntityDeclarations([]);
    ManageMetadataBase.PendingDeclaredFields = new Map();
});

describe('the base view holds the declared expression inline', () => {
    it('SQL Server: joined names replaced by their SQL, one layer, previous view kept on rejection', async () => {
        const { gen, world, ok } = await prepare(appRoles());
        expect(ok).toBe(true);
        const { viewSQL, viewProbeSQL } = await view(gen, world, 'AppRoles');
        expect(viewSQL).toContain("N' · '");
        expect(viewSQL).toMatch(/appApplications_ApplicationID\.\[Name\].*appRoles_RoleID\.\[Name\]/s);
        expect(viewSQL).toContain('AS [RecordName]');
        expect(viewSQL.match(/\bSELECT\b/g)).toHaveLength(1);
        expect(viewSQL).toContain('CREATE OR ALTER VIEW [app].[vwAppRoles]');
        expect(viewSQL).not.toContain('DROP VIEW');
        expect(viewProbeSQL).toBeNull();
    });

    it('PostgreSQL: the same declaration with quoted names, and a zero-row probe of the body', async () => {
        const { gen, world } = await prepare(appRoles(), new PostgreSQLCodeGenProvider());
        const { viewSQL, viewProbeSQL } = await view(gen, world, 'AppRoles');
        expect(viewSQL).toContain('appApplications_ApplicationID."Name"');
        expect(viewSQL).toContain("' · '");
        expect(viewSQL).not.toContain("N' · '");
        expect(viewSQL).toContain('AS "RecordName"');
        expect(viewProbeSQL).toMatch(/^SELECT \* FROM \(SELECT[\s\S]*AS "RecordName"[\s\S]*\) AS probe LIMIT 0$/);
    });

    it.each<[string, () => CodeGenDatabaseProvider, string, string]>([
        ['SQL Server', () => new SQLServerCodeGenProvider(), "N' → · '", '.[Name]'],
        ['PostgreSQL', () => new PostgreSQLCodeGenProvider(), "' → · '", '."Name"'],
    ])('%s keeps mixed-case names and non-ASCII text', async (_name, make, literal, column) => {
        const { gen, world } = await prepare(appRoles("CONCAT_WS(' → · ', Application, Role)"), make());
        const { viewSQL } = await view(gen, world, 'AppRoles');
        expect(viewSQL).toContain(literal);
        expect(viewSQL).toContain(`appRoles_RoleID${column}`);
    });

    it('marks the entity modified for a new column and for changed SQL with the same sources, so the view is logged', async () => {
        await prepare(appRoles());
        expect(ManageMetadataBase.ModifiedEntityList).toEqual(['AppRoles']);
        const before = await prepare(appRoles('CONCAT(Application, Role)'));
        const Configuration = JSON.stringify({ DeclaredColumn: before.gen.Run!.Records().get('approles')!.get('recordname') });
        const second = new FakeConnection();
        second.FieldRows = [{ ID: 'r1', Name: 'RecordName', EntityID: idOf('AppRoles'), Configuration }];
        ManageMetadataBase.ModifiedEntityList = [];
        await prepare(appRoles('CONCAT(Role, Application)'), undefined, second);
        expect(ManageMetadataBase.ModifiedEntityList).toEqual(['AppRoles']);
    });

    it('a second run over the fields the first one wrote changes nothing', async () => {
        const first = new FakeConnection();
        const built = await prepare(appRoles(), undefined, first);
        ManageMetadataBase.ModifiedEntityList = [];
        ManageMetadataBase.PendingDeclaredFields = new Map(); // the metadata pass of the second run does this
        const row = { ID: 'r1', Name: 'RecordName', EntityID: idOf('AppRoles'), IsNameField: true, AutoUpdateIsNameField: false };
        const stored = JSON.stringify({ DeclaredColumn: built.gen.Run!.Records().get('approles')!.get('recordname') });
        const second = new FakeConnection();
        second.FieldRows = [{ ...row, Configuration: stored }];
        const specs = appRoles();
        specs[2].Fields.push({ Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false, Configuration: stored });
        const again = await prepare(specs, undefined, second);
        expect(again.ok).toBe(true);
        expect(ManageMetadataBase.ModifiedEntityList).toEqual([]);
        expect(await again.gen.Sync(second.Pool, again.world.Entities)).toBe(true);
        expect(second.Writes).toEqual([]);
    });

    it('a view with no declared SQL is dropped and created as before, with no probe', async () => {
        const { gen, world } = await prepare(appRoles(), new PostgreSQLCodeGenProvider());
        expect((await view(gen, world, 'Roles')).viewProbeSQL).toBeNull();
        gen.DBProvider = new SQLServerCodeGenProvider();
        const { viewSQL } = await view(gen, world, 'Roles');
        expect(viewSQL).toContain('DROP VIEW [app].[vwRoles]');
        expect(viewSQL).not.toContain('CREATE OR ALTER');
    });

    it('refuses a name matching a column the view already has', async () => {
        const specs = appRoles();
        specs[2].Info = { NewColumns: [col('Role', "'x'")] };
        const { ok, connection } = await prepare(specs);
        expect(ok).toBe(false);
        expect(logged.errors.join()).toContain('its name matches a column the view already has');
        expect(connection.Writes).toEqual([]);
    });

    it('reads an inherited field in an IS-A child; a parent\'s computed column arrives, its view column does not', async () => {
        const pets: EntitySpec = {
            Name: 'Pets',
            Fields: [{ Name: 'OwnerPhone' }, { Name: 'Tag', IsVirtual: true, IsComputed: true }, { Name: 'Display', IsVirtual: true }],
        };
        const children: EntitySpec = {
            Name: 'Dogs', Fields: [{ Name: 'Breed' }], Extra: { ParentID: idOf('Pets') },
            Info: { NewColumns: [col('Greeting', "CONCAT('Hi ', OwnerPhone, Tag)")] },
        };
        const { gen, world, ok } = await prepare([pets, children]);
        expect(ok).toBe(true);
        const { viewSQL } = await view(gen, world, 'Dogs');
        expect(viewSQL).toContain('__mj_isa_p1.[OwnerPhone]');
        expect(viewSQL).toContain('__mj_isa_p1.[Tag]');
        expect(viewSQL).not.toContain('[Display]');
        expect(gen.Run!.Records().get('dogs')!.get('greeting')!.Sources)
            .toEqual([{ Entity: 'Dogs', Field: 'OwnerPhone' }, { Entity: 'Dogs', Field: 'Tag' }]);
    });

    it('selects a declared column of another entity through RelatedEntityJoinFields before its field exists', async () => {
        const specs: EntitySpec[] = [
            { Name: 'Actions', Fields: [{ Name: 'Name', IsNameField: true }], Info: { NewColumns: [col('Label', 'UPPER(Name)')] } },
            { Name: 'Logs', Fields: [foreignKey('ActionID', 'Actions', { IncludeRelatedEntityNameFieldInBaseView: false, RelatedEntityJoinFields: JSON.stringify({ fields: [{ field: 'Label' }, { field: 'Nope' }] }) })] },
        ];
        const { gen, world } = await prepare(specs);
        const { viewSQL } = await view(gen, world, 'Logs');
        expect(viewSQL).toContain('appActions_ActionID.[Label] AS');
        expect(viewSQL).toContain('CREATE OR ALTER VIEW');
        expect(logged.errors.join()).toContain("Field 'Nope' not found");
    });

    it('joins the view for a view column, also beside a computed name the table has', async () => {
        const specs: EntitySpec[] = [
            { Name: 'Actions', Fields: [{ Name: 'Title' }], Info: { NewColumns: [col('Name', 'UPPER(Title)', { Computed: true, Field: { IsNameField: true } }), col('Label', 'LOWER(Title)')] } },
            { Name: 'Logs', Fields: [foreignKey('ActionID', 'Actions', { RelatedEntityJoinFields: JSON.stringify({ fields: [{ field: 'Label' }] }) })] },
        ];
        const { gen, world } = await prepare(specs);
        const { viewSQL } = await view(gen, world, 'Logs');
        expect(viewSQL).toContain('appActions_ActionID.[Name] AS [Action]');
        expect(viewSQL).toContain('appActions_ActionID.[Label] AS');
        expect(viewSQL).toMatch(/\[vwActions\] AS appActions_ActionID/);
    });
});

describe('an entity that links to itself', () => {
    it.each<[string, () => CodeGenDatabaseProvider, string]>([
        ['SQL Server', () => new SQLServerCodeGenProvider(), 'appEmployees_SupervisorID.[ID]'],
        ['PostgreSQL', () => new PostgreSQLCodeGenProvider(), 'appEmployees_SupervisorID."ID"'],
    ])('%s: calculates the name on the joined table, NULL without a supervisor', async (_name, make, key) => {
        const { gen, world, ok } = await prepare(employees("CONCAT(FirstName, ' ', LastName)"), make());
        expect(ok).toBe(true);
        const { viewSQL } = await view(gen, world, 'Employees');
        expect(viewSQL).toContain(`CASE WHEN ${key} IS NULL THEN NULL ELSE`);
        expect(viewSQL).toMatch(/END AS .?Supervisor/);
        expect(viewSQL).toMatch(/JOIN\s+\W?app\W?\.\W?Employees\W? AS appEmployees_SupervisorID/);
        expect(viewSQL).not.toMatch(/vwEmployees\W? AS appEmployees/);
    });

    it('records the self-link name as a copy of the declared column', async () => {
        const { gen } = await prepare(employees('UPPER(FirstName)'));
        expect(gen.Run!.Records().get('employees')!.get('supervisor')).toEqual({ Sources: [{ Entity: 'Employees', Field: 'Label' }] });
    });

    const others: EntitySpec = { Name: 'Notes', Table: 'Note', Fields: [{ Name: 'Body' }] };
    const readsOthers = "(SELECT MAX(Body) FROM app.Note)";

    it('refuses a name that reads other records when the view has the column, naming it', async () => {
        const specs = [...employees(readsOthers, [{ Name: 'Supervisor', IsVirtual: true }]), others];
        const { ok } = await prepare(specs);
        expect(ok).toBe(false);
        expect(logged.errors.join()).toContain('the view\'s "Supervisor" column, the name behind SupervisorID, would be removed');
    });

    it('skips the name, and says so, when there is nothing to lose', async () => {
        const { gen, world, ok } = await prepare([...employees(readsOthers), others]);
        expect(ok).toBe(true);
        const { viewSQL } = await view(gen, world, 'Employees');
        expect(viewSQL).not.toContain('appEmployees_SupervisorID');
        expect(logged.status.join()).toContain('a view cannot join itself');
    });

    it('keeps the explicit join fields when only the name is skipped', async () => {
        const specs = [...employees(readsOthers), others];
        specs[0].Fields = specs[0].Fields.map(f => f.Name === 'SupervisorID'
            ? { ...f, RelatedEntityJoinFields: JSON.stringify({ fields: [{ field: 'LastName', alias: 'BossLastName' }] }) } : f);
        const { gen, world } = await prepare(specs);
        const { viewSQL } = await view(gen, world, 'Employees');
        expect(viewSQL).toContain('appEmployees_SupervisorID.[LastName] AS [BossLastName]');
        expect(viewSQL).not.toContain('AS [Supervisor]');
    });

    it('leaves a computed declared name to the ordinary table join', async () => {
        const specs = employees('UPPER(FirstName)');
        specs[0].Info = { NewColumns: [col('Label', 'UPPER(FirstName)', { Computed: true, Field: { IsNameField: true } })] };
        const { gen, world } = await prepare(specs);
        const { viewSQL } = await view(gen, world, 'Employees');
        expect(viewSQL).toContain('appEmployees_SupervisorID.[Label] AS [Supervisor]');
        expect(viewSQL).not.toContain('CASE WHEN');
    });
});

describe('PrepareDeclaredColumns', () => {
    it('does nothing when nothing is declared', async () => {
        const { gen, ok, connection } = await prepare([{ Name: 'Roles', Fields: [] }]);
        expect(ok).toBe(true);
        expect(gen.Run).toBeNull();
        expect(connection.Queries).toHaveLength(1);
    });

    it('stops when a Configuration cannot be read', async () => {
        useMetadata([]);
        const connection = new FakeConnection();
        connection.Configurations = [{ Name: 'Bad', SchemaName: 'app', BaseTable: 'Bad', Configuration: '{' }];
        const gen = generator();
        expect(await gen.Prepare(connection.Pool, [])).toBe(false);
        expect(gen.Failures).toHaveLength(1);
        expect(logged.errors.join()).toContain('Entity Bad: Configuration is not valid JSON');
    });

    it('stops on an entity whose only entry is invalid', async () => {
        const specs = appRoles();
        specs[2].Info = { NewColumns: [{ Name: 'RecordName', Expressions: [] }] };
        const { ok } = await prepare(specs);
        expect(ok).toBe(false);
        expect(logged.errors.join()).toContain('"Expressions" is empty');
    });

    it('reports every problem before any view or row is written', async () => {
        const specs = appRoles('UPPER(Nope)');
        specs[0].Info = { NewColumns: [col('Label', 'UPPER(Missing)')] };
        const { ok, gen, connection } = await prepare(specs);
        expect(ok).toBe(false);
        expect(gen.Failures).toHaveLength(2);
        expect(connection.Writes).toEqual([]);
    });

    it('stops when two views need each other', async () => {
        const specs: EntitySpec[] = [
            { Name: 'As', Fields: [foreignKey('BID', 'Bs', { RelatedEntityNameFieldMap: 'B' })], Info: { NewColumns: [named('LabelA', 'UPPER(B)')] } },
            { Name: 'Bs', Fields: [foreignKey('AID', 'As', { RelatedEntityNameFieldMap: 'A' })], Info: { NewColumns: [named('LabelB', 'UPPER(A)')] } },
        ];
        const { ok } = await prepare(specs);
        expect(ok).toBe(false);
        expect(logged.errors.join()).toContain('These views need each other through declared columns');
        expect(logged.errors.join()).toContain('As, Bs');
    });

    it('composes a layered entity\'s inner view, so its record is saved first', async () => {
        const specs = appRoles();
        specs[2].Extra = { BaseViewGenerated: false, GeneratedBaseViewName: 'vwAppRolesInner' };
        const { gen, ok } = await prepare(specs);
        expect(ok).toBe(true);
        expect(gen.Run!.Records().get('approles')!.has('recordname')).toBe(true);
    });

    it('composes a computed column\'s sources from the table', async () => {
        const specs = appRoles();
        specs[2].Fields.push({ Name: 'Code' }, { Name: 'Upper', IsVirtual: true, IsComputed: true });
        specs[2].Info = { NewColumns: [col('Upper', 'UPPER(Code)', { Computed: true })] };
        const { gen } = await prepare(specs);
        expect(gen.Run!.Records().get('approles')!.get('upper')!.Sources).toEqual([{ Entity: 'AppRoles', Field: 'Code' }]);
    });

    it('saves both source lists for an existing field, and hands new fields their record and ID', async () => {
        const specs = appRoles();
        specs[2].Fields.push({ Name: 'RecordName', IsVirtual: true, Configuration: record([['AppRoles', 'Secret']]) });
        specs[2].Info = { NewColumns: [col('RecordName', 'UPPER(Role)', { Field: { ID: 'chosen-id', Configuration: { Clone: {} } } })] };
        const connection = new FakeConnection();
        connection.FieldRows = [{ ID: 'r1', Name: 'RecordName', EntityID: idOf('AppRoles'), Configuration: record([['AppRoles', 'Secret']]) }];
        const { ok } = await prepare(specs, undefined, connection);
        expect(ok).toBe(true);
        expect(connection.Writes).toHaveLength(1);
        // "Secret" stays because the statement adds to what is stored.
        const write = recordWrite(connection.Writes[0]);
        expect([write.Field, write.Kind]).toEqual(['RecordName', 'combine stored']);
        expect(write.Record?.Sources).toContainEqual({ Entity: 'Roles', Field: 'Name' });
        const pending = ManageMetadataBase.PendingDeclaredFields.get(ManageMetadataBase.DeclaredFieldKey(idOf('AppRoles'), 'RECORDNAME'))!;
        expect(pending.ID).toBe('chosen-id');
        expect(JSON.parse(pending.Configuration)).toMatchObject({ Clone: {}, DeclaredColumn: { DeclaredIn: 'Metadata' } });
    });

    it('warns when a declared name is applied to an entity with row filters', async () => {
        const specs = appRoles();
        specs[2].Permissions = [{ ID: 'p', ReadRLSFilterID: 'filter' }];
        specs[0].Permissions = [{ ID: 'q', ReadRLSFilterID: 'filter' }];
        await prepare(specs);
        expect(logged.warnings.filter(w => w.includes('has row filters and a declared name'))).toEqual([expect.stringContaining('AppRoles')]);
    });
});

describe('SyncDeclaredFields and failed views', () => {
    async function ready() {
        const connection = new FakeConnection();
        const built = await prepare(appRoles(), undefined, connection);
        connection.FieldRows = [{ ID: 'r1', Name: 'RecordName', EntityID: idOf('AppRoles'), IsNameField: false, AutoUpdateIsNameField: true, Configuration: null }];
        connection.Queries.length = 0;
        return built;
    }

    it('applies Field and the record after the views', async () => {
        const { gen, world, connection } = await ready();
        expect(await gen.Sync(connection.Pool, world.Entities)).toBe(true);
        expect(connection.Writes[0]).toContain('[IsNameField] = 1');
        expect(connection.Writes[0]).toContain('DeclaredColumn');
        expect(ManageMetadataBase.PendingDeclaredFields.size).toBe(0);
    });

    it('leaves the fields of a failed view alone', async () => {
        const { gen, world, connection } = await ready();
        gen.ViewFailed.add('AppRoles');
        expect(await gen.Sync(connection.Pool, world.Entities)).toBe(true);
        expect(connection.Writes).toEqual([]);
    });

    it('fails when a declared column got no field', async () => {
        const { gen, world, connection } = await ready();
        connection.FieldRows = [];
        expect(await gen.Sync(connection.Pool, world.Entities)).toBe(false);
        expect(JSON.stringify(gen.Failures[0])).toContain('has no field');
    });

    it('does nothing when nothing was declared', async () => {
        const gen = generator();
        const connection = new FakeConnection();
        expect(await gen.Sync(connection.Pool, [])).toBe(true);
        expect(connection.Queries).toEqual([]);
    });

    it.each([
        ['view-probe', true], ['view', true], ['functions', false],
    ] as const)('a failure in phase %s counts as a failed view: %s', async (phase, failed) => {
        const world = useMetadata(appRoles());
        const provider = new PostgreSQLCodeGenProvider();
        const result: PhasedExecutionResult = { success: false, phase, error: new Error('rejected') };
        const execute = vi.spyOn(provider, 'executeEntityPhased').mockResolvedValue(result);
        const gen = generator(provider);
        vi.spyOn(gen, 'GenerateSingleEntitySQLToSeparateFiles').mockResolvedValue({
            sql: '', permissionsSQL: '', files: [],
            phasedSQL: { TvfSQL: '', ViewSQL: 'v', CrudCreateSQL: '', CrudUpdateSQL: '', CrudDeleteSQL: '', FtsSQL: '', ViewPermSQL: '', ViewProbeSQL: 'probe' },
        });
        await gen.GenerateAndExecuteSingleEntitySQLToSeparateFiles({
            pool: new FakeConnection().Pool, entity: world.Entity('AppRoles'), directory: '/nonexistent', onlyPermissions: false, writeFiles: false, skipExecution: false,
        });
        expect(execute.mock.calls[0][0].viewProbeSQL).toBe('probe');
        expect(gen.FailedViews()).toEqual(failed ? ['AppRoles'] : []);
    });
});

describe('CaptureEntitySQL', () => {
    const capture = async (specs: EntitySpec[], configurations?: Array<Record<string, string>>) => {
        const world = useMetadata(specs);
        const connection = new FakeConnection();
        connection.Configurations = configurations ?? world.Entities.filter(e => e.Configuration)
            .map(e => ({ Name: e.Name, SchemaName: e.SchemaName, BaseTable: e.BaseTable, Configuration: JSON.stringify(e.ConfigurationObject) }));
        const gen = generator();
        const captured = () => gen.CaptureEntitySQL({
            pool: connection.Pool, entity: world.Entity('AppRoles'), directory: '',
            onlyPermissions: false, writeFiles: false, skipExecution: false,
        });
        return { gen, captured };
    };

    it('captures the view with the declared column, without a full run', async () => {
        const { captured } = await capture(appRoles());
        expect((await captured()).sql).toContain('AS [RecordName]');
    });

    it('throws when a Configuration cannot be read', async () => {
        const { captured } = await capture(appRoles(), [{ Name: 'Bad', SchemaName: 'app', BaseTable: 'Bad', Configuration: '{' }]);
        await expect(captured()).rejects.toThrow('could not be read');
    });

    it('throws rather than capturing a view without a column that cannot be applied', async () => {
        const { captured } = await capture(appRoles('UPPER(Nope)'));
        await expect(captured()).rejects.toThrow('Nope');
    });
});
