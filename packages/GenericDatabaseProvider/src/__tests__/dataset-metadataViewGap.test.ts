import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import { SaveSQLResult, DeleteSQLResult, UserInfo, LocalCacheManager, EntityInfo, EntityFieldInfo } from '@memberjunction/core';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

/**
 * POSTGRESQL METADATA VIEWS THAT LACK A BASE-TABLE COLUMN (MJ#7228, line fix).
 *
 * On PostgreSQL this line's vwEntities does not return Entity.EnableFieldLevelSecurity, and
 * vwEntityFields does not return EntityField.RelatedEntityFilter / RelatedEntityOrderBy. The
 * MJ_Metadata load must read those values from the base tables, and must leave rows alone when
 * the view already returns the column (SQL Server, or a PostgreSQL database whose view was fixed).
 */
class TestProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return TestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return TestProvider._defaultPattern; }

    public QuoteIdentifier(name: string): string { return `"${name}"`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `LIMIT ${maxRows} OFFSET ${startRow}`;
    }

    public datasetItems: Record<string, unknown>[] = [];
    /** Rows returned for a SELECT against a base table, keyed by table name. */
    public tableRows: Record<string, Record<string, unknown>[]> = {};
    public executedSQL: string[] = [];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.executedSQL.push(sql);
        const table = Object.keys(this.tableRows).find(t => sql.includes(`FROM "__mj"."${t}"`));
        return (table ? this.tableRows[table] : this.datasetItems) as unknown as Array<T>;
    }

    public batchRows: Record<string, unknown>[][] = [];
    override async ExecuteSQLBatch(): Promise<Record<string, unknown>[][]> {
        return this.batchRows;
    }
    override get TrustLocalCacheCompletely(): boolean { return false; }
}

const mockUser: UserInfo = { ID: 'test-user-id', Name: 'Test User', Email: 'test@test.com' } as UserInfo;
const ENTITY_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const FIELD_ID = 'BBBBBBBB-0000-0000-0000-000000000001';

function item(code: string, entity: string, view: string): Record<string, unknown> {
    return {
        DatasetID: 'ds-001', Code: code, Entity: entity, EntityID: `ent-${code}`, EntitySchemaName: '__mj',
        EntityBaseView: view, WhereClause: null, DateFieldToCheck: '__mj_UpdatedAt',
        DatasetItemUpdatedAt: '2026-01-01T00:00:00.000Z', DatasetUpdatedAt: '2026-01-01T00:00:00.000Z', Columns: null,
    };
}

describe('MJ_Metadata load when a PostgreSQL metadata view lacks a base-table column (MJ#7228)', () => {
    let provider: TestProvider;

    beforeEach(() => {
        provider = new TestProvider();
        provider.datasetItems = [item('Entities', 'MJ: Entities', 'vwEntities'), item('EntityFields', 'MJ: Entity Fields', 'vwEntityFields')];
        provider.tableRows = {
            Entity: [{ ID: ENTITY_ID.toLowerCase(), EnableFieldLevelSecurity: true }],
            EntityField: [{ ID: FIELD_ID.toLowerCase(), RelatedEntityFilter: "Status = 'Active'", RelatedEntityOrderBy: 'Name' }],
        };
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(false);
    });
    afterEach(() => vi.restoreAllMocks());

    it('reads the missing values from the base tables, so EntityInfo carries the real flag', async () => {
        provider.batchRows = [
            [{ ID: ENTITY_ID, Name: 'Secret Things' }],
            [{ ID: FIELD_ID, EntityID: ENTITY_ID, Name: 'OwnerID' }],
        ];

        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(result.Success).toBe(true);
        const entityRow = result.Results.find(r => r.Code === 'Entities')!.Results[0];
        const fieldRow = result.Results.find(r => r.Code === 'EntityFields')!.Results[0];
        expect(entityRow['EnableFieldLevelSecurity']).toBe(true);
        expect(fieldRow['RelatedEntityFilter']).toBe("Status = 'Active'");
        expect(fieldRow['RelatedEntityOrderBy']).toBe('Name');

        expect(new EntityInfo(entityRow).EnableFieldLevelSecurity).toBe(true);
        expect(new EntityFieldInfo(fieldRow).RelatedEntityFilter).toBe("Status = 'Active'");
    });

    it('leaves rows alone and runs no extra query when the view already returns the columns', async () => {
        provider.batchRows = [
            [{ ID: ENTITY_ID, Name: 'Secret Things', EnableFieldLevelSecurity: false }],
            [{ ID: FIELD_ID, EntityID: ENTITY_ID, Name: 'OwnerID', RelatedEntityFilter: null, RelatedEntityOrderBy: null }],
        ];

        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, mockUser);

        expect(result.Results.find(r => r.Code === 'Entities')!.Results[0]['EnableFieldLevelSecurity']).toBe(false);
        expect(result.Results.find(r => r.Code === 'EntityFields')!.Results[0]['RelatedEntityFilter']).toBeNull();
        expect(provider.executedSQL.some(s => s.includes('"__mj"."Entity"') || s.includes('"__mj"."EntityField"'))).toBe(false);
    });

    it('does not touch datasets other than MJ_Metadata', async () => {
        provider.batchRows = [[{ ID: ENTITY_ID, Name: 'Secret Things' }], []];

        const result = await provider.GetDatasetByName('Some Other Dataset');

        expect(result.Success, result.Status).toBe(true);
        expect('EnableFieldLevelSecurity' in result.Results[0].Results[0]).toBe(false);
        expect(provider.executedSQL.some(s => s.includes('"__mj"."Entity"'))).toBe(false);
    });
});
