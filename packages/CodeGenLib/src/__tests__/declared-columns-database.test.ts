/**
 * The database side of declared columns: merged schema info and field rows in ManageMetadata, view
 * and computed-column DDL in both providers, and altering a column that views read.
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

import type { QueryResult } from 'pg';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLLogging } from '../Misc/sql_logging';
import type { BaseViewGenerationContext, CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { AlterColumnUnderViews } from '../Database/providers/postgresql/viewFallback';
import type { PGQueryable } from '../Database/providers/postgresql/viewDependencyCapture';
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
        expect(c.Queries.some(q => q.startsWith('ALTER TABLE [app].[Cats] ADD [Label]'))).toBe(true);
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
        expect(c.Queries.some(q => q.startsWith('ALTER'))).toBe(false);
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
    it('SQL Server replaces the column in one logged transaction', async () => {
        const connection = new RecordingConnection();
        await new SQLServerCodeGenProvider().ApplyComputedColumnChange(connection.Pool, CHANGE, new Set());
        expect(connection.Queries).toHaveLength(1);
        expect(connection.Queries[0]).toContain('BEGIN TRANSACTION');
    });

    it.each([false, true])('PostgreSQL releases its connection and logs only a change that was made (refused: %s)', async refused => {
        const provider = new PostgreSQLCodeGenProvider();
        const release = vi.fn();
        const client = {
            query: async (sql: string) => {
                if (refused && sql.startsWith('ALTER TABLE')) throw new Error('generation expression is not immutable');
                return { rows: [], rowCount: 0 };
            },
            release,
        };
        vi.spyOn(provider as unknown as { acquireCodeGenClient(): Promise<typeof client> }, 'acquireCodeGenClient').mockResolvedValue(client);
        const append = vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockResolvedValue();
        const run = provider.ApplyComputedColumnChange(new RecordingConnection().Pool, CHANGE, new Set());
        if (refused) await expect(run).rejects.toThrow('not immutable');
        else await run;
        expect(release).toHaveBeenCalledOnce();
        expect(append).toHaveBeenCalledTimes(refused ? 0 : 1);
    });
});

interface FakeView {
    /** Views this one selects from. */
    From: string[];
    ReadsColumn: boolean;
    Definition: string;
    Owner: string;
    Comment: string | null;
    Grants: string[];
    Options: string[] | null;
}

const view = (extra: Partial<FakeView> = {}): FakeView =>
    ({ From: [], ReadsColumn: false, Definition: 'SELECT 1', Owner: 'owner', Comment: null, Grants: [], Options: null, ...extra });

/**
 * The parts of PostgreSQL the change touches: a column under views cannot be dropped, DROP CASCADE
 * takes dependents with it, and a failed statement aborts the transaction until a rollback to a
 * savepoint.
 */
class FakePostgres {
    public Views: Map<string, FakeView>;
    public Altered: string[] = [];
    public Log: string[] = [];
    public Unrestorable = new Set<string>();
    public UnrestorableFunction = false;
    public Functions = 0;
    private aborted = false;
    private saved: Array<Map<string, FakeView>> = [];

    constructor(views: Record<string, FakeView>, private readonly functionOn: string | null = null) {
        this.Views = new Map(Object.entries(views));
        this.Functions = functionOn ? 1 : 0;
    }

    private snapshot(): Map<string, FakeView> {
        return new Map([...this.Views].map(([k, v]) => [k, { ...v, Grants: [...v.Grants] }]));
    }

    private names(): string[] {
        return [...this.Views.keys()];
    }

    private oid(name: string): number {
        return name.split('').reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 1_000_003, 7);
    }

    private byOid(oid: unknown): string {
        return this.names().find(n => this.oid(n) === oid)!;
    }

    private dependents(target: string, depth = 1): Array<{ name: string; depth: number }> {
        return this.names().filter(n => this.Views.get(n)!.From.includes(target))
            .flatMap(n => [{ name: n, depth }, ...this.dependents(n, depth + 1)]);
    }

    private rows(rows: Record<string, unknown>[]) {
        return { rows, rowCount: rows.length };
    }

    public query = async (sql: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
        this.Log.push(sql);
        if (sql === 'ROLLBACK TO SAVEPOINT mj_restore') {
            this.Views = this.saved.pop()!;
            this.aborted = false;
            return this.rows([]);
        }
        if (sql === 'ROLLBACK') {
            this.Views = this.saved[0];
            this.Altered = [];
            this.aborted = false;
            return this.rows([]);
        }
        if (this.aborted) throw new Error('current transaction is aborted');
        try {
            return this.run(sql, params);
        }
        catch (e) {
            this.aborted = true;
            throw e;
        }
    };

    private run(sql: string, params: unknown[]): { rows: Record<string, unknown>[]; rowCount: number } {
        const named = () => sql.match(/"(\w+)"\."(\w+)"/)!.slice(1).join('.');
        if (sql === 'BEGIN' || sql.startsWith('SAVEPOINT')) this.saved.push(this.snapshot());
        else if (sql.startsWith('RELEASE')) this.saved.pop();
        else if (sql === 'COMMIT') this.saved = [];
        else if (sql.includes('a.attname = $2')) {
            return this.rows(this.names().filter(n => this.Views.get(n)!.ReadsColumn).map(n => ({ schema: n.split('.')[0], name: n.split('.')[1] })));
        }
        else if (sql.includes('WITH RECURSIVE deps')) {
            const found = this.dependents(this.byOid(params[0]));
            return this.rows(found.map(d => ({ schema: d.name.split('.')[0], name: d.name.split('.')[1], depth: d.depth, relkind: 'v', definition: this.Views.get(d.name)!.Definition })));
        }
        else if (sql.includes('c.oid::int AS oid')) {
            const key = `${params[0]}.${params[1]}`;
            return this.rows(this.Views.has(key) ? [{ oid: this.oid(key) }] : []);
        }
        else if (sql.includes('pg_get_viewdef($1')) return this.rows([{ definition: this.Views.get(this.byOid(params[0]))!.Definition }]);
        else if (sql.includes('role_table_grants')) {
            return this.rows(this.Views.get(`${params[0]}.${params[1]}`)!.Grants.map(g => ({ grantee: g, privilege_type: 'SELECT', is_grantable: g === 'admin' ? 'YES' : 'NO' })));
        }
        else if (sql.includes('pg_description')) {
            const found = this.Views.get(this.byOid(params[0]))!;
            return this.rows([{ owner: found.Owner, comment: found.Comment, reloptions: found.Options }]);
        }
        else if (sql.includes('pg_get_userbyid')) return this.rows([{ owner: this.Views.get(`${params[0]}.${params[1]}`)!.Owner }]);
        else if (sql.includes('pg_get_functiondef')) {
            const uses = this.functionOn && params[0] === this.oid(this.functionOn);
            return this.rows(uses ? [{ name: 'fn', schema: 'app', arg_types: '', definition: `CREATE OR REPLACE FUNCTION fn() RETURNS SETOF ${this.functionOn}` }] : []);
        }
        else if (sql.startsWith('DROP VIEW IF EXISTS')) {
            const target = named();
            for (const gone of [target, ...this.dependents(target).map(d => d.name)]) {
                if (gone === this.functionOn) this.Functions = 0;
                this.Views.delete(gone);
            }
        }
        else if (sql.startsWith('ALTER TABLE')) {
            if (sql.includes('DROP COLUMN') && [...this.Views.values()].some(v => v.ReadsColumn)) throw new Error('cannot drop column: other objects depend on it');
            this.Altered.push(sql);
        }
        else if (sql.startsWith('CREATE VIEW')) {
            const key = named();
            if (this.Unrestorable.has(key)) throw new Error(`column does not exist in ${key}`);
            this.Views.set(key, view({ Definition: sql.split(' AS ')[1], Owner: 'codegen' }));
        }
        else if (sql.startsWith('ALTER VIEW') && sql.includes(' SET (')) this.Views.get(named())!.Options = sql.match(/SET \((.*)\)/)![1].split(', ');
        else if (sql.includes('OWNER TO')) this.Views.get(named())!.Owner = sql.match(/OWNER TO "(.*)"/)![1];
        else if (sql.startsWith('COMMENT ON VIEW')) this.Views.get(named())!.Comment = sql.match(/IS '(.*)'$/)![1].replace(/''/g, "'");
        else if (sql.startsWith('GRANT')) this.Views.get(named())!.Grants.push(sql.match(/TO "?(\w+)"?/)![1]);
        else if (sql.startsWith('CREATE OR REPLACE FUNCTION')) {
            if (this.UnrestorableFunction) throw new Error('function body is invalid');
            this.Functions = 1;
        }
        else throw new Error(`unexpected statement: ${sql}`);
        return this.rows([]);
    }
}

describe('AlterColumnUnderViews', () => {
    const alter = (db: FakePostgres, Regenerated: string[] = []) => AlterColumnUnderViews({
        Client: db as unknown as PGQueryable, Schema: 'app', Table: 'Cat', Column: 'Label',
        Statements: ['ALTER TABLE app."Cat" DROP COLUMN "Label"'], Regenerated: new Set(Regenerated),
    });
    const views = () => ({
        'app.vwCat': view({ ReadsColumn: false, From: [], Definition: 'SELECT c', Owner: 'alice', Comment: "Tom's", Grants: ['PUBLIC', 'admin'], Options: ['security_invoker=true'] }),
        'app.custom': view({ From: ['app.vwCat'], Definition: 'SELECT d' }),
    });
    const reading = () => {
        const all = views();
        all['app.vwCat'].ReadsColumn = true;
        return all;
    };

    const database = (functionOn: string | null = null) => new FakePostgres(reading(), functionOn);

    it('drops the readers, alters, and puts views, grants, owner, comment, options and functions back', async () => {
        const db = database('app.vwCat');
        await alter(db);
        expect(db.Altered).toHaveLength(1);
        expect([...db.Views.keys()]).toEqual(['app.vwCat', 'app.custom']);
        expect(db.Views.get('app.vwCat')).toMatchObject({ Owner: 'alice', Comment: "Tom's", Grants: ['PUBLIC', 'admin'], Options: ['security_invoker=true'] });
        expect(db.Log).toContain('GRANT SELECT ON "app"."vwCat" TO "admin" WITH GRANT OPTION');
        expect(db.Functions).toBe(1);
        expect(db.Log.at(-1)).toBe('COMMIT');
    });

    it('lets a view the run writes again fail to come back', async () => {
        const db = database();
        db.Unrestorable.add('app.vwCat');
        db.Unrestorable.add('app.custom');
        await alter(db, ['app.vwCat', 'app.custom']);
        expect(db.Views.size).toBe(0);
        expect(db.Altered).toHaveLength(1);
        expect(db.Log.at(-1)).toBe('COMMIT');
    });

    it('rolls everything back when a view the run does not write cannot come back', async () => {
        const db = database();
        db.Unrestorable.add('app.custom');
        await expect(alter(db, ['app.vwCat'])).rejects.toThrow('column does not exist in app.custom');
        expect(db.Views.size).toBe(2);
        expect(db.Altered).toEqual([]);
        expect(db.Log.at(-1)).toBe('ROLLBACK');
    });

    it.each([
        [[] as string[], false],
        [['app.vwCat'], true],
    ])('a function that cannot come back fails the change unless it reads a regenerated view (%j)', async (regenerated, succeeds) => {
        const db = database('app.vwCat');
        db.UnrestorableFunction = true;
        if (succeeds) await alter(db, regenerated);
        else await expect(alter(db, regenerated)).rejects.toThrow('function body is invalid');
        expect(db.Log.at(-1)).toBe(succeeds ? 'COMMIT' : 'ROLLBACK');
    });

    it('rolls back when the column change itself is refused, and runs it alone when no view reads it', async () => {
        const db = new FakePostgres(views());
        await alter(db);
        expect(db.Log.filter(s => s.startsWith('DROP VIEW'))).toEqual([]);
        expect(db.Altered).toHaveLength(1);
        const refused = { query: async (sql: string): Promise<Partial<QueryResult>> => {
            if (sql.startsWith('ALTER')) throw new Error('refused');
            return { rows: [], rowCount: 0 };
        } };
        await expect(AlterColumnUnderViews({
            Client: refused as unknown as PGQueryable, Schema: 'app', Table: 'Cat', Column: 'Label', Statements: ['ALTER x'], Regenerated: new Set(),
        })).rejects.toThrow('refused');
    });
});
