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
import type { BaseViewGenerationContext, CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import type { ColumnChange } from '../Database/declared-columns/computed-columns';
import type { DeclaredMetadataContext } from '../Database/declared-columns/metadata-pass';
import { BuildMetadataSupportObjectsSQL } from '../Database/providers/postgresql/metadataSupportObjects';
import { entity, idOf, record, restoreMetadata, useMetadata } from './fixtures/declared-columns';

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
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (ds, sql) => (await ds.query(sql)).recordset);
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    restoreMetadata();
    ManageMetadataBase.ModifiedEntityList = savedModified;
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
        expect(await manage().LoadEntityDeclarations(connection.Pool)).toBe(false);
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
    it('keeps the field of a column the external file declares, and only that one', () => {
        const pattern = /COALESCE\(ef\."Configuration", ''\) !~ '([^']+)'/.exec(BuildMetadataSupportObjectsSQL('__mj'))![1];
        const guard = new RegExp(pattern.replaceAll('[[:space:]]', '\\s'));
        expect(guard.test(record([], { DeclaredIn: 'File' }))).toBe(true);
        expect(guard.test(record([], { DeclaredIn: 'Metadata' }))).toBe(false);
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
        useMetadata([{ Name: 'Cats', Fields: [{ Name: 'Name' }], Info: { NewColumns: [computed('UPPER(Name)')] } }]);
        const md = manage();
        const c = connection();
        const context = (await md.Context(c.Pool))!;
        expect(await md.Computed(context)).toBe(true);
        expect(c.Queries.some(q => q.includes('ALTER TABLE [app].[Cats] ADD [Label]'))).toBe(true);
        const pending = ManageMetadataBase.PendingDeclaredFields.get(ManageMetadataBase.DeclaredFieldKey(idOf('Cats'), 'Label'));
        expect(JSON.parse(pending!.Configuration).DeclaredColumn.Sources).toEqual([{ Entity: 'Cats', Field: 'Name' }]);
        expect(ManageMetadataBase.ModifiedEntityList).toContain('Cats');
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
