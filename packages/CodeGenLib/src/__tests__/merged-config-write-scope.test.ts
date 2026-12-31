/**
 * Settings from additionalSchemaInfo and from entity declarations are merged across all schemas, but
 * a run writes only in the schemas it manages: value lists and base-view materializations of an
 * entity outside `includeSchemas`, or inside `excludeSchemas`, change nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('mssql', () => ({}));

import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLLogging } from '../Misc/sql_logging';
import { configInfo } from '../Config/config';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { idOf, restoreMetadata, useMetadata, type EntitySpec, type World } from './fixtures/declared-columns';

class TestManageMetadata extends ManageMetadataBase {
    protected override get dbProvider() { return new SQLServerCodeGenProvider(); }
    protected override async materializedResultTableExists(): Promise<boolean> { return true; }
    protected override async loadAPIKeyRowFilterTargets(): Promise<void> { /* no API-key row filters */ }
    public ValueLists(pool: CodeGenConnection, exclude: string[]) { return this.applyValueListConfig(pool, exclude); }
    public Materialize(pool: CodeGenConnection, exclude: string[]) { return this.processBaseViewMaterializations(pool, exclude); }
}

/** Finds the entities and fields of the metadata in use; everything else is empty. */
class FakeConnection {
    constructor(private readonly world: World) {}
    public async query(sql: string): Promise<CodeGenQueryResult> {
        const table = /BaseTable = '(\w+)'/.exec(sql)?.[1];
        const found = this.world.Entities.find(e => e.BaseTable === table || sql.includes(e.ID));
        if (/FROM \[__mj\]\.\[Entity\] /.test(sql) && found) return { recordset: [{ ID: found.ID, Name: found.Name }] };
        if (/FROM \[__mj\]\.\[EntityField\] /.test(sql) && found) return { recordset: [{ ID: `${found.ID}-status`, Name: 'Status', ValueListType: 'None' }] };
        return { recordset: [] };
    }
    public async queryWithParams(sql: string): Promise<CodeGenQueryResult> { return this.query(sql); }
    public async beginTransaction() { return { commit: async () => undefined, rollback: async () => undefined, query: (sql: string) => this.query(sql) }; }
    public get Pool(): CodeGenConnection { return this as unknown as CodeGenConnection; }
}

const spec = (Name: string, Schema: string): EntitySpec => ({ Name, Schema, Fields: [{ Name: 'Status' }] });
const table = (TableName: string) => ({ TableName, Fields: [{ FieldName: 'Status', ValueListType: 'List', PossibleValues: ['Open', 'Closed'] }] });
const CONFIG = {
    app: [table('Orders')],
    archive: [table('Invoices')],
    MaterializedBaseViews: [{ EntityName: 'Orders' }, { EntityName: 'Invoices' }],
};

describe.each([
    ['includeSchemas leaves the schema out', { includeSchemas: ['app'] }, []],
    ['excludeSchemas names the schema', {}, ['archive']],
])('merged settings of an entity out of scope: %s', (_what, config, exclude: string[]) => {
    const original = { ...configInfo };
    let writes: string[];
    let pool: CodeGenConnection;

    beforeEach(() => {
        writes = [];
        Object.assign(configInfo, { includeSchemas: undefined, excludeSchemas: exclude }, config);
        pool = new FakeConnection(useMetadata([spec('Orders', 'app'), spec('Invoices', 'archive')])).Pool;
        vi.spyOn(ManageMetadataBase, 'getSoftPKFKConfig').mockReturnValue(CONFIG);
        vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (_pool, sql) => { writes.push(sql); return []; });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        restoreMetadata();
        Object.assign(configInfo, original);
    });

    it('value lists are written only in scope', async () => {
        expect(await new TestManageMetadata().ValueLists(pool, exclude)).toBe(true);
        expect(writes.join('\n')).toContain(idOf('Orders'));
        expect(writes.join('\n')).not.toContain(idOf('Invoices'));
    });

    it('base views are materialized only in scope', async () => {
        expect(await new TestManageMetadata().Materialize(pool, exclude)).toEqual({ success: true, processedCount: 1 });
        expect(writes.join('\n')).toContain('[app].[materialized_');
        expect(writes.join('\n')).not.toContain('archive');
    });
});
