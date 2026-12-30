/**
 * The database side of declared columns: merged schema info and field rows in ManageMetadata, view
 * and computed-column DDL in both providers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('mssql', () => ({}));
const logged = vi.hoisted(() => ({ errors: [] as string[] }));
vi.mock('../Misc/status_logging', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../Misc/status_logging')>()),
    logError: (m: string) => { logged.errors.push(String(m)); },
}));

import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLLogging } from '../Misc/sql_logging';
import { configInfo } from '../Config/config';
import type { BaseViewGenerationContext, CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import type { ColumnChange } from '../Database/declared-columns/computed-columns';
import { PlanFieldChanges } from '../Database/declared-columns/field-settings';
import type { DeclaredMetadataContext } from '../Database/declared-columns/metadata-pass';
import { BuildMetadataSupportObjectsSQL } from '../Database/providers/postgresql/metadataSupportObjects';
import { entity, fieldRow, idOf, record, restoreMetadata, useMetadata } from './fixtures/declared-columns';

/** Records every query; `Recordsets` answers by the first pattern that matches. */
class RecordingConnection {
    public Queries: string[] = [];
    public Recordsets: Array<[RegExp, Record<string, unknown>[]]> = [];
    public async query(sql: string): Promise<CodeGenQueryResult> {
        this.Queries.push(sql);
        return { recordset: this.Recordsets.find(([pattern]) => pattern.test(sql))?.[1] ?? [] };
    }
    public get Pool(): CodeGenConnection {
        return this as unknown as CodeGenConnection;
    }
}

class TestManageMetadata extends ManageMetadataBase {
    public Insert(n: Record<string, unknown>) { return this.getPendingEntityFieldINSERTSQL('new-id', n); }
    public Exclude(ids?: string[]) { return this.applyFieldPruneExclusions(ids); }
    public Prune(pool: CodeGenConnection, ids?: string[]) { return this.deleteUnneededEntityFields(pool, [], ids); }
    public ValueLists(config: Record<string, unknown>) { return this.extractFieldValueLists(config); }
    public Context(pool: CodeGenConnection) { return this.createDeclaredMetadataContext(pool); }
    public Computed(context: DeclaredMetadataContext) { return this.applyDeclaredComputedColumns(context); }
}

const manage = (provider: SQLServerCodeGenProvider | PostgreSQLCodeGenProvider = new SQLServerCodeGenProvider()) => {
    const md = new TestManageMetadata();
    (md as unknown as { _dbProvider: unknown })._dbProvider = provider;
    return md;
};

let savedModified: string[];

beforeEach(() => {
    logged.errors.length = 0;
    savedModified = ManageMetadataBase.ModifiedEntityList;
    ManageMetadataBase.ModifiedEntityList = [];
    ManageMetadataBase.EntitiesRequiringViewRegen.length = 0;
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (ds, sql) => (await ds.query(sql)).recordset);
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    restoreMetadata();
    ManageMetadataBase.ModifiedEntityList = savedModified;
    ManageMetadataBase.EntitiesRequiringViewRegen.length = 0;
    ManageMetadataBase.SetEntityDeclarations([]);
    ManageMetadataBase.InvalidateSoftPKFKConfigCache();
    ManageMetadataBase.PendingDeclaredFields = new Map();
    ManageMetadataBase.FieldPruneExcludedEntityNames = [];
});

describe('ManageMetadata: additionalSchemaInfo from both places', () => {
    let dir: string;
    const writeFile = (content: string) => {
        const file = path.join(dir, 'schema.json');
        fs.writeFileSync(file, content);
        vi.stubEnv('RSU_ADDITIONAL_SCHEMA_INFO_PATH', file);
        ManageMetadataBase.InvalidateSoftPKFKConfigCache();
    };
    const declare = () => ManageMetadataBase.SetEntityDeclarations([
        { Name: 'Cats', SchemaName: 'app', BaseTable: 'Cat', AdditionalSchemaInfo: { PrimaryKey: [{ FieldName: 'ID' }] } },
    ]);

    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'declared-')); });
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

    it('merges the file with the entity declarations, and re-merges when they change', () => {
        writeFile(JSON.stringify({ app: [{ TableName: 'Dog' }] }));
        const before = ManageMetadataBase.GetSoftPKFKConfig();
        expect(before).toEqual({ app: [{ TableName: 'Dog' }] });
        declare();
        const after = ManageMetadataBase.GetSoftPKFKConfig()!;
        expect((after.app as unknown[])).toHaveLength(2);
        expect(ManageMetadataBase.GetSoftPKFKConfig()).toBe(after);
        expect(ManageMetadataBase.EntityDeclarations).toHaveLength(1);
        expect(ManageMetadataBase.GetFileSchemaInfo()).toEqual(before);
    });

    it('declarations apply with no file, but a file that cannot be read is a failure', () => {
        vi.stubEnv('RSU_ADDITIONAL_SCHEMA_INFO_PATH', path.join(dir, 'missing.json'));
        ManageMetadataBase.InvalidateSoftPKFKConfigCache();
        declare();
        expect(ManageMetadataBase.GetSoftPKFKConfig()).toHaveProperty('app');
        writeFile('{ not json');
        expect(ManageMetadataBase.GetSoftPKFKConfig()).toBeNull();
    });

    it('field settings in the file are not read as value lists', () => {
        const lists = manage().ValueLists({ app: [
            { TableName: 'Cat', Fields: [{ Name: 'Color', Field: {} }, { FieldName: 'Kind', PossibleValues: ['a'] }] },
            { TableName: 'Dog', Fields: [{ Name: 'Color', Field: {} }] },
        ] });
        expect([...lists.keys()]).toEqual(['app.Cat']);
        expect(lists.get('app.Cat')!.map(f => f.FieldName)).toEqual(['Kind']);
    });

    it('LoadEntityDeclarations returns false, and names the entity, when a value cannot be read', async () => {
        const connection = new RecordingConnection();
        const row = (Name: string, Configuration: string) => ({ Name, SchemaName: 'app', BaseTable: Name, Configuration });
        connection.Recordsets = [[/Configuration/, [row('Good', '{"AdditionalSchemaInfo":{}}'), row('Bad', '{')]]];
        expect(await manage().LoadEntityDeclarations(connection.Pool, [])).toBe(false);
        expect(ManageMetadataBase.EntityDeclarations.map(e => e.Name)).toEqual(['Good']);
        expect(logged.errors[0]).toContain('Entity Bad');
    });
});

describe('ManageMetadata: field rows', () => {
    const pending = { EntityID: 'e1', EntityName: 'Cats', FieldName: 'Label', Type: 'nvarchar', Length: 10, AllowsNull: true, IsVirtual: true };

    it('inserts a declared column\'s field with its ID and record', () => {
        ManageMetadataBase.PendingDeclaredFields = new Map([[ManageMetadataBase.DeclaredFieldKey('E1', 'label'), { ID: "my'id", Configuration: `{"DeclaredColumn":{"a":"→'"}}` }]]);
        const sql = manage().Insert(pending);
        expect(sql).toContain('[Configuration]');
        expect(sql).toContain(`N'{"DeclaredColumn":{"a":"→''"}}'`);
        expect(sql).toContain("'my''id'");
        expect(sql).not.toContain('new-id');
    });

    it('PostgreSQL quotes the column and the literal', () => {
        ManageMetadataBase.PendingDeclaredFields = new Map([[ManageMetadataBase.DeclaredFieldKey('e1', 'Label'), { Configuration: '{}' }]]);
        const sql = manage(new PostgreSQLCodeGenProvider()).Insert(pending);
        expect(sql).toContain('"Configuration"');
        expect(sql).toContain('new-id');
    });

    it('leaves any other insert as it was', () => {
        expect(manage().Insert(pending)).not.toContain('Configuration');
    });

    it('keeps entities whose view failed out of the orphan-field prune', async () => {
        const world = useMetadata([{ Name: 'Cats', Fields: [] }, { Name: 'Dogs', Fields: [] }]);
        const md = manage();
        const [cats, dogs] = world.Entities.map(e => e.ID);
        expect(md.Exclude(undefined)).toBeUndefined();
        ManageMetadataBase.FieldPruneExcludedEntityNames = ['CATS'];
        expect(md.Exclude(undefined)).toEqual([dogs]);
        expect(md.Exclude([cats.toUpperCase(), dogs])).toEqual([dogs]);

        const connection = new RecordingConnection();
        expect(await md.Prune(connection.Pool, [cats])).toEqual({ success: true, prunedEntityNames: [] });
        expect(connection.Queries).toEqual([]);
        await md.Prune(connection.Pool);
        expect(connection.Queries.join()).toContain(dogs);
        expect(connection.Queries.join()).not.toContain(cats);
    });
});

describe('the PostgreSQL orphan-field prune', () => {
    const sql = BuildMetadataSupportObjectsSQL('__mj');

    it('keeps the field of every declared column, wherever it is declared', () => {
        expect(sql).toContain(`"Configuration"::json #> '{DeclaredColumn,Declaration}') = 'object'`);
        expect(sql).toContain('AND ef."ID" <> ALL (v_declared);');
        expect(sql).not.toContain('DeclaredIn');
    });

    it('reads text that is not JSON as no record', () => {
        expect(sql).toMatch(/BEGIN\s+IF json_typeof[\s\S]*?END IF;\s+EXCEPTION\s+WHEN invalid_text_representation THEN\s+NULL;/);
    });

    it('keeps the field when PostgreSQL cannot look into its JSON, and matches the shipped repeatable migration', () => {
        const loop = (text: string) => /FOR v_field IN[\s\S]*?END LOOP;/.exec(text)?.[0];
        expect(loop(sql)).toMatch(/WHEN untranslatable_character THEN[\s\S]*v_declared := v_declared \|\| v_field."ID";\s+END;/);
        expect(loop(sql)).toBe(loop(fs.readFileSync(new URL('../../../../migrations-pg/v5/R__RefreshMetadata.pg-only.sql', import.meta.url), 'utf8')));
    });
});

describe('the SQL Server orphan-field prune', () => {
    const sql = fs.readFileSync(new URL('../../../../migrations/R__RefreshMetadata.sql', import.meta.url), 'utf8');

    it('keeps the field of every declared column, reading JSON only inside CASE', () => {
        expect(sql).toContain("CASE WHEN ISJSON(ef.Configuration) = 1 THEN JSON_QUERY(ef.Configuration, '$.DeclaredColumn.Declaration') END IS NULL");
        expect(sql.match(/JSON_(VALUE|QUERY)\(/g)).toHaveLength(1);
        expect(sql).not.toContain('DeclaredIn');
    });
});

describe('ManageMetadata: the step before fields are read', () => {
    const computed = (SQL: string) => ({ Name: 'Label', Computed: true, Expressions: [{ Platform: 'sqlserver', SQL }] });
    const connection = () => {
        const c = new RecordingConnection();
        c.Recordsets = [[/sys\.columns/, [{ Name: 'Name', IsComputed: false, Type: 'nvarchar' }]]];
        return c;
    };

    it('has nothing to do when nothing is declared', async () => {
        useMetadata([{ Name: 'Cats', Fields: [] }]);
        expect(await manage().Context(connection().Pool)).toBeNull();
    });

    it('adds computed columns, queues their records and marks the entity modified', async () => {
        useMetadata([
            { Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [computed('UPPER(Name)')] } },
            { Name: 'Lions', Fields: [], Extra: { ParentID: idOf('Cats') } }, { Name: 'Dogs', Fields: [] },
        ]);
        const md = manage();
        const c = connection();
        const context = (await md.Context(c.Pool))!;
        expect(await md.Computed(context)).toBe(true);
        expect(c.Queries.some(q => q.includes('ALTER TABLE [app].[Cats] ADD [Label]'))).toBe(true);
        const pending = ManageMetadataBase.PendingDeclaredFields.get(ManageMetadataBase.DeclaredFieldKey(idOf('Cats'), 'Label'));
        expect(JSON.parse(pending!.Configuration).DeclaredColumn.Sources).toEqual([{ Entity: 'Cats', Field: 'Name' }]);
        expect([...ManageMetadataBase.ModifiedEntityList].sort()).toEqual(['Cats', 'Lions']);
        expect(ManageMetadataBase.EntitiesRequiringViewRegen).toEqual([]);
    });

    it('creates the field of a computed column with its declared ID and Configuration, once', async () => {
        const Field = { ID: 'b0000000-0000-0000-0000-000000000001', Configuration: { Clone: { Policy: 'Copy' } } };
        useMetadata([{ Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [{ ...computed('UPPER(Name)'), Field }] } }]);
        const md = manage();
        expect(await md.Computed((await md.Context(connection().Pool))!)).toBe(true);
        const row = { EntityID: idOf('Cats'), EntityName: 'Cats', FieldName: 'Label', Type: 'nvarchar', Length: 10, AllowsNull: true, IsVirtual: true };
        const insert = md.Insert(row);
        expect(insert).toContain(Field.ID);
        expect(insert).not.toContain('new-id');
        expect(insert).toContain('"Clone":{"Policy":"Copy"}');

        // The next run finds the field and its record, and queues nothing that could give it another ID.
        const pending = ManageMetadataBase.PendingDeclaredFields.get(ManageMetadataBase.DeclaredFieldKey(idOf('Cats'), 'Label'));
        const stored = fieldRow('Label', { ID: Field.ID, Configuration: pending!.Configuration });
        expect(PlanFieldChanges(stored, Field)).toEqual({ Sets: {}, Mismatches: [] });
    });

    it('on PostgreSQL, writes an IS-A child\'s view again once the parent has the new field', async () => {
        useMetadata([
            { Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [{ ...computed('x'), Expressions: [{ Platform: 'postgresql', SQL: 'upper("Name")' }] }] } },
            { Name: 'Lions', Fields: [], Extra: { ParentID: idOf('Cats') } }, { Name: 'Tigers', Schema: 'elsewhere', Fields: [], Extra: { ParentID: idOf('Cats') } },
        ]);
        const excluded = configInfo.excludeSchemas;
        configInfo.excludeSchemas = ['Elsewhere'];
        try {
            const md = manage(new PostgreSQLCodeGenProvider());
            const c = connection();
            c.Recordsets = [[/pg_typeof/, [{ Type: 'text' }]], [/pg_attribute/, [{ Name: 'Name', IsComputed: false, Type: 'text' }]]];
            expect(await md.Computed((await md.Context(c.Pool))!)).toBe(true);
            expect(logged.errors).toEqual([]);
            expect(ManageMetadataBase.EntitiesRequiringViewRegen).toEqual([{ EntityName: 'Lions', Reason: 'InheritedComputedColumn' }]);
        }
        finally {
            configInfo.excludeSchemas = excluded;
        }
    });

    it('goes on after a refused table change, so the other columns get their field rows', async () => {
        useMetadata([{ Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [computed('UPPER(Name)')] } }]);
        const md = manage();
        const c = connection();
        const context = (await md.Context(c.Pool))!;
        context.Database.ApplyColumnChange = async () => { throw new Error('refused'); };
        expect(await md.Computed(context)).toBe(true);
        expect(context.Run.Errors).toHaveLength(1);
        expect(logged.errors.join()).toContain('refused');
        expect(ManageMetadataBase.PendingDeclaredFields.size).toBe(0);
    });

    it('returns false with every problem logged, and alters nothing', async () => {
        useMetadata([{ Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [computed('UPPER(Nope)')] } }]);
        const md = manage();
        const c = connection();
        expect(await md.Computed((await md.Context(c.Pool))!)).toBe(false);
        expect(logged.errors).toHaveLength(1);
        expect(c.Queries.some(q => q.includes('ALTER TABLE'))).toBe(false);
    });
});

describe('view DDL', () => {
    const context = (EmbedsDeclaredSQL: boolean): BaseViewGenerationContext => ({
        entity: entity({ Name: 'Cats', Table: 'Cat', Fields: [{ Name: '__mj_DeletedAt' }], Extra: { DeleteType: 'Soft' } }),
        relatedFieldsSelect: '', relatedFieldsJoins: '', parentFieldsSelect: '', parentJoins: '', rootFieldsSelect: '', rootJoins: '', EmbedsDeclaredSQL,
    });

    it('SQL Server keeps the previous view when the new one is rejected, and never probes', () => {
        const provider = new SQLServerCodeGenProvider();
        const sql = provider.generateBaseView(context(true));
        expect(sql).toMatch(/GO\s+CREATE OR ALTER VIEW \[app\]\.\[vwCat\]/);
        expect(sql).not.toContain('DROP VIEW');
        expect(provider.generateBaseView(context(false))).toContain('DROP VIEW [app].[vwCat]');
        expect(provider.GenerateDeclaredViewProbeSQL(context(true))).toBeNull();
    });

    it('the PostgreSQL probe runs the view body, soft-delete filter included, and returns no rows', () => {
        const probe = new PostgreSQLCodeGenProvider().GenerateDeclaredViewProbeSQL(context(true))!;
        expect(probe).toMatch(/^SELECT \* FROM \(SELECT\s[\s\S]*"__mj_DeletedAt" IS NULL\s*\) AS probe LIMIT 0$/);
    });

    it.each([
        ['rejected', true],
        ['accepted', false],
    ])('PostgreSQL: a %s probe decides whether the view is touched', async (_what, rejected) => {
        const ran: string[] = [];
        const provider = new PostgreSQLCodeGenProvider();
        const client = {
            query: async (sql: string) => {
                ran.push(sql);
                if (rejected && sql === 'PROBE') throw new Error('operator does not exist');
                return { rows: [], rowCount: 0 };
            },
            release: () => undefined,
        };
        vi.spyOn(provider as unknown as { acquireCodeGenClient(): Promise<typeof client> }, 'acquireCodeGenClient').mockResolvedValue(client);
        const result = await provider.executeEntityPhased({
            entity: context(true).entity, tvfSQL: '', viewSQL: 'VIEW', crudCreateSQL: '', crudUpdateSQL: '', crudDeleteSQL: '', ftsSQL: '', viewPermSQL: '', viewProbeSQL: 'PROBE',
        });
        expect(ran[0]).toBe('PROBE');
        expect(result.success).toBe(!rejected);
        expect(result.phase).toBe(rejected ? 'view-probe' : null);
        expect(ran.includes('VIEW')).toBe(!rejected);
    });
});

const CHANGE: ColumnChange = { Schema: 'app', Table: 'Cat', Column: 'Label', Drop: true, Add: { SQL: 'upper("Name")', Type: 'text' } };

describe('ApplyComputedColumnChange', () => {
    const apply = async (provider: SQLServerCodeGenProvider | PostgreSQLCodeGenProvider, refused: boolean) => {
        const events: string[] = [];
        const append = vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockImplementation(async contents => { events.push(`log ${contents}`); });
        const connection = new RecordingConnection();
        const answer = connection.query.bind(connection);
        vi.spyOn(connection, 'query').mockImplementation(async sql => {
            events.push(`run ${sql}`);
            if (refused) throw new Error('refused by the database');
            return answer(sql);
        });
        const run = provider.ApplyComputedColumnChange(connection.Pool, CHANGE);
        if (refused) await expect(run).rejects.toThrow('refused by the database');
        else await run;
        return { events, append };
    };

    it.each([
        ['SQL Server', new SQLServerCodeGenProvider(), 'GO'],
        ['PostgreSQL', new PostgreSQLCodeGenProvider(), ''],
    ])('%s runs one statement, then logs the same text in a batch of its own', async (_engine, provider, separator) => {
        const { events, append } = await apply(provider, false);
        const sql = provider.ComputedColumnChangeSQL(CHANGE);
        expect(events).toEqual([`run ${sql}`, `log ${sql}`]);
        expect(append).toHaveBeenCalledWith(sql, 'SQL text for declared computed column app.Cat.Label', false, true, separator);
    });

    it.each([
        ['SQL Server', new SQLServerCodeGenProvider()],
        ['PostgreSQL', new PostgreSQLCodeGenProvider()],
    ])('%s logs nothing when the change is refused', async (_engine, provider) => {
        expect((await apply(provider, true)).append).not.toHaveBeenCalled();
    });
});

describe('FindComputedColumnBlocker', () => {
    const target = { Schema: 'app', Table: 'Cat', Column: 'Label' };

    it.each([
        ['index [IX]', 'index [IX]'],
        [null, null],
    ])('returns what the database names (%s)', async (Blocker, expected) => {
        for (const provider of [new SQLServerCodeGenProvider(), new PostgreSQLCodeGenProvider()]) {
            const connection = new RecordingConnection();
            connection.Recordsets = [[/Blocker/, [{ Blocker }]]];
            expect(await provider.FindComputedColumnBlocker(connection.Pool, target, [{ Schema: 'app', Name: 'vwCat' }])).toBe(expected);
            expect(connection.Queries).toEqual([provider.ComputedColumnBlockerSQL(target, [{ Schema: 'app', Name: 'vwCat' }])]);
        }
    });

    it('fails when the query fails, instead of reporting that nothing is in the way', async () => {
        const connection = new RecordingConnection();
        vi.spyOn(connection, 'query').mockRejectedValue(new Error('timeout'));
        await expect(new SQLServerCodeGenProvider().FindComputedColumnBlocker(connection.Pool, target, [])).rejects.toThrow('timeout');
    });
});
