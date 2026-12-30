import { describe, expect, it } from 'vitest';
import { EntityInfo, UserInfo, type RunViewParams } from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';
import { RunWithReadLimitsBudget } from '../ReadLimits.js';
import { IsSystemUser, SystemUserID } from '../systemUser.js';

class PipelineProbeProvider extends GenericDatabaseProvider {
    public readonly ExecutedSQL: string[] = [];
    public RowsToReturn: unknown[] = [];
    private readonly dialectMode: 'sqlserver' | 'postgresql';
    private readonly entityList: EntityInfo[];

    public constructor(entities: EntityInfo[], dialectMode: 'sqlserver' | 'postgresql' = 'sqlserver') {
        super();
        this.entityList = entities;
        this.dialectMode = dialectMode;
    }

    public override get Entities(): EntityInfo[] { return this.entityList; }
    public override get PlatformKey(): 'sqlserver' | 'postgresql' { return this.dialectMode; }

    public override async ExecuteSQL<T>(sql: string): Promise<T[]> {
        this.ExecutedSQL.push(sql);
        return this.RowsToReturn as T[];
    }

    protected GenerateSaveSQL() { return { fullSQL: '' }; }
    protected GenerateDeleteSQL() { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL() { return null; }
    protected BuildSiblingDiscoverySQL() { return ''; }
    protected BuildChildDiscoverySQL() { return ''; }
    protected BuildSoftPKValue() { return ''; }
    protected GenerateRecordChangeSummary() { return ''; }
    public override QuoteIdentifier(name: string): string {
        return this.dialectMode === 'postgresql' ? `"${name}"` : `[${name}]`;
    }
    public override QuoteSchemaAndView(schema: string, view: string): string {
        return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(view)}`;
    }
    protected QuoteIdentifierImpl(name: string): string {
        return this.dialectMode === 'postgresql' ? `"${name}"` : `[${name}]`;
    }
    protected BuildTopClause(maxRows: number): string {
        return this.dialectMode === 'sqlserver' ? `TOP ${maxRows}` : '';
    }
    protected BuildNonPaginatedLimitSQL(maxRows: number): string {
        return this.dialectMode === 'postgresql' ? `LIMIT ${maxRows}` : '';
    }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return this.dialectMode === 'postgresql'
            ? `LIMIT ${maxRows} OFFSET ${startRow}`
            : `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }
}

function makeEntity(): EntityInfo {
    const idField = { Name: 'ID', CodeName: 'ID', TSType: 'string', IsVirtual: false, IsPrimaryKey: true };
    const nameField = { Name: 'Name', CodeName: 'Name', TSType: 'string', IsVirtual: false, IsPrimaryKey: false };
    const fields = [idField, nameField];
    return {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'Items',
        SchemaName: 'dbo',
        BaseView: 'vwItems',
        Fields: fields,
        PrimaryKeys: [idField],
        FirstPrimaryKey: idField,
        FieldByName: (n: string) => fields.find(f => f.Name.toLowerCase() === n.toLowerCase()),
        DatetimeFields: [],
        ExternalDataSourceID: null,
        UserViewMaxRows: 0,
        AuditViewRuns: false,
        GetUserPermisions: () => ({ CanRead: true }),
        GetUserRowLevelSecurityWhereClause: () => '',
    } as unknown as EntityInfo;
}

describe('ReadLimits end-to-end provider pipeline', () => {
    const caller = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Type: 'User' });
    const system = new UserInfo(null, { ID: SystemUserID, Type: 'Owner' });

    it.each([
        [50, true],
        [51, true],
        [100, true],
        [101, false],
    ])('enforces the 100-item batch ceiling once on %i uncached views (pass=%s)', async (count, shouldPass) => {
        const provider = new PipelineProbeProvider([makeEntity()]);
        const batch: RunViewParams[] = Array.from({ length: count }, (_, i) => ({
            EntityName: 'Items',
            ExtraFilter: `Name = 'item-${i}'`,
            BypassCache: true,
        }));
        const results = await RunWithReadLimitsBudget(() => provider.RunViews(batch, caller));
        expect(results).toHaveLength(count);
        expect(results.every(r => r.Success)).toBe(shouldPass);
    });

    it('does not double-charge a single BypassCache RunView under MaxBatchItems=1', async () => {
        const provider = new PipelineProbeProvider([makeEntity()]);
        const result = await RunWithReadLimitsBudget(
            () => provider.RunView({ EntityName: 'Items', BypassCache: true }, caller),
            { MaxViewRows: 100, MaxQueryRows: 100, MaxResultBytes: 1_000_000, MaxBatchItems: 1, MaxBatchBytes: 1_000_000, MaxVectorBatchSize: 100 }
        );
        expect(result.Success).toBe(true);
    });

    it('does not double-charge result bytes when RunView delegates through RunViews', async () => {
        const provider = new PipelineProbeProvider([makeEntity()]);
        provider.RowsToReturn = [{ ID: 'row-1', Name: 'x'.repeat(1000) }];
        const result = await RunWithReadLimitsBudget(
            () => provider.RunView({ EntityName: 'Items', BypassCache: true }, caller),
            { MaxViewRows: 100, MaxQueryRows: 100, MaxResultBytes: 1_500, MaxBatchItems: 1, MaxBatchBytes: 1_500, MaxVectorBatchSize: 100 }
        );
        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(1);
    });

    it.each(['sqlserver', 'postgresql'] as const)('preserves positive pagination page size for system user with IgnoreMaxRows=true on %s', async (dialect) => {
        expect(IsSystemUser(system)).toBe(true);
        const provider = new PipelineProbeProvider([makeEntity()], dialect);
        const result = await provider.RunView({
            EntityName: 'Items',
            IgnoreMaxRows: true,
            MaxRows: 25,
            StartRow: 50,
            BypassCache: true,
        }, system);
        expect(result.Success).toBe(true);
        const expectedPage = dialect === 'postgresql' ? 'LIMIT 25 OFFSET 50' : 'OFFSET 50 ROWS FETCH NEXT 25 ROWS ONLY';
        expect(provider.ExecutedSQL.some(sql => sql.includes(expectedPage))).toBe(true);
        expect(provider.ExecutedSQL.some(sql => sql.includes('LIMIT 0') || sql.includes('FETCH NEXT 0'))).toBe(false);
    });
});
