import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import { SaveSQLResult, DeleteSQLResult, UserInfo, LocalCacheManager, ExecuteSQLOptions, ProviderConfigDataBase, IMetadataProvider } from '@memberjunction/core';
import type { ExecuteSQLBatchOptions } from '../GenericDatabaseProvider';

vi.mock('sql-formatter', () => ({ format: (sql: string) => sql }));

/**
 * THE METADATA DATASET IS READ ON THE POOL, EVERY OTHER DATASET JOINS THE AMBIENT TRANSACTION (MJ#4514).
 *
 * The member-change refresh that loads MJ_Metadata is timer-driven, so it can be issued while the
 * same provider is committing a caller's transaction. Joining that transaction put the metadata
 * batch on its connection beside the COMMIT (tedious EINVALIDSTATE / ECLOSE). The reads for that one
 * dataset now carry `ignoreAmbientTransaction`; other datasets do not, because a caller that writes
 * and then loads inside one transaction expects to see its own rows.
 */
const user: UserInfo = { ID: 'u', Name: 'U', Email: 'u@test' } as UserInfo;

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
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `LIMIT ${maxRows} OFFSET ${startRow}`; }

    public datasetItems: Record<string, unknown>[] = [];
    public sqlOptions: Array<ExecuteSQLOptions | undefined> = [];
    public batchOptions: Array<ExecuteSQLBatchOptions | undefined> = [];
    public configCalls = 0;
    protected override get AllowRefresh(): boolean { return true; }

    /** The hard reload's dataset reads, without a full metadata build. RefreshWithinTransaction wraps this. */
    public override async Config(_data: ProviderConfigDataBase, _providerToUse?: IMetadataProvider): Promise<boolean> {
        this.configCalls++;
        await this.GetDatasetByName('MJ_Metadata', undefined, user);
        await this.GetDatasetStatusByName('MJ_Metadata', undefined, user);
        return true;
    }
    override async ExecuteSQL<T>(_sql?: string, _params?: unknown[], options?: ExecuteSQLOptions): Promise<Array<T>> {
        this.sqlOptions.push(options);
        return this.datasetItems as unknown as Array<T>;
    }
    override async ExecuteSQLBatch(queries: string[], _params?: unknown[][], options?: ExecuteSQLBatchOptions): Promise<Record<string, unknown>[][]> {
        this.batchOptions.push(options);
        return queries.map(() => [{ ID: 'row' }]);
    }
    override get TrustLocalCacheCompletely(): boolean { return false; }
}

const item = (code: string): Record<string, unknown> => ({
    DatasetID: 'ds', Code: code, Entity: `MJ: ${code}`, EntityID: `e-${code}`, EntitySchemaName: '__mj', EntityBaseView: `vw${code}`,
    WhereClause: null, DateFieldToCheck: '__mj_UpdatedAt', DatasetItemUpdatedAt: '2026-01-01T00:00:00.000Z', DatasetUpdatedAt: '2026-01-01T00:00:00.000Z', Columns: null,
});

describe('dataset reads and the ambient transaction (MJ#4514)', () => {
    let provider: TestProvider;
    beforeEach(() => {
        provider = new TestProvider();
        provider.datasetItems = [item('Entities'), item('Roles')];
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(false);
    });
    afterEach(() => vi.restoreAllMocks());

    it('MJ_Metadata: the items read and the data batch both run on the pool', async () => {
        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, user);
        expect(result.Success).toBe(true);
        expect(provider.sqlOptions.map(o => o?.ignoreAmbientTransaction)).toEqual([true]);
        expect(provider.batchOptions.map(o => o?.ignoreAmbientTransaction)).toEqual([true]);
    });

    it('MJ_Metadata: the status read runs on the pool too', async () => {
        await provider.GetDatasetStatusByName('MJ_Metadata', undefined, user);
        expect(provider.sqlOptions.map(o => o?.ignoreAmbientTransaction)).toEqual([true]);
        expect(provider.batchOptions.map(o => o?.ignoreAmbientTransaction)).toEqual([true]);
    });

    it('loads only the definition fields needed for each live status check', async () => {
        const definitions = vi.spyOn(provider, 'ExecuteSQL');
        const aggregates = vi.spyOn(provider, 'ExecuteSQLBatch');
        for (let call = 0; call < 2; call++) {
            await provider.GetDatasetStatusByName('MJ_Metadata', undefined, user);
        }
        expect(definitions).toHaveBeenCalledTimes(2);
        expect(aggregates).toHaveBeenCalledTimes(2);
        const [sql, values] = definitions.mock.calls[0];
        const projection = sql?.split(' FROM ')[0];
        expect(values).toEqual(['MJ_Metadata']);
        expect(projection).not.toContain('*');
        for (const field of ['DatasetID', 'EntityID', 'Entity', 'Code', 'WhereClause', 'DateFieldToCheck']) {
            expect(projection).toContain(`di."${field}"`);
        }
        expect(projection).toContain('d."__mj_UpdatedAt" AS "DatasetUpdatedAt"');
        expect(projection).toContain('di."__mj_UpdatedAt" AS "DatasetItemUpdatedAt"');
        expect(projection).toContain('e."SchemaName" AS "EntitySchemaName"');
        expect(projection).toContain('e."BaseView" AS "EntityBaseView"');
    });

    it('any other dataset keeps joining the ambient transaction', async () => {
        // No context user: this covers transaction routing, not per-user scope (dataset-caller-scope.test.ts).
        await provider.GetDatasetByName('AI_Metadata', undefined, undefined);
        await provider.GetDatasetStatusByName('AI_Metadata', undefined, undefined);
        expect(provider.batchOptions).toHaveLength(2);
        expect(provider.sqlOptions.every(o => !o?.ignoreAmbientTransaction)).toBe(true);
        expect(provider.batchOptions.every(o => !o?.ignoreAmbientTransaction)).toBe(true);
    });

    it('RefreshWithinTransaction reads MJ_Metadata inside the transaction (MJ#4836)', async () => {
        await provider.RefreshWithinTransaction();
        expect(provider.configCalls).toBe(1);
        expect(provider.sqlOptions.length).toBeGreaterThan(0);
        expect(provider.batchOptions.length).toBeGreaterThan(0);
        expect(provider.sqlOptions.every(o => o?.ignoreAmbientTransaction === false)).toBe(true);
        expect(provider.batchOptions.every(o => o?.ignoreAmbientTransaction === false)).toBe(true);

        provider.sqlOptions = [];
        provider.batchOptions = [];
        await provider.GetDatasetByName('MJ_Metadata', undefined, user);
        await provider.GetDatasetStatusByName('MJ_Metadata', undefined, user);
        expect(provider.sqlOptions.every(o => o?.ignoreAmbientTransaction === true)).toBe(true);
        expect(provider.batchOptions.every(o => o?.ignoreAmbientTransaction === true)).toBe(true);
    });

    it('PeerMetadataNoticeMustWait stays false during an unrelated ambient transaction while MetadataMemberRefreshMustWait stays true', () => {
        const inspect = provider as unknown as {
            CurrentTransactionDepth: number;
            MetadataMemberRefreshMustWait: boolean;
            PeerMetadataNoticeMustWait: boolean;
            _metadataReadsJoinTransaction: boolean;
        };
        vi.spyOn(provider, 'CurrentTransactionDepth', 'get').mockReturnValue(1);
        expect(inspect.MetadataMemberRefreshMustWait).toBe(true);
        expect(inspect.PeerMetadataNoticeMustWait).toBe(false);

        // When MetadataReadsJoinTransaction is active, peer notices must wait too.
        inspect._metadataReadsJoinTransaction = true;
        expect(inspect.PeerMetadataNoticeMustWait).toBe(true);
        inspect._metadataReadsJoinTransaction = false;
    });
});
