/**
 * Failing-first unit tests for MUST FIX 3: RunQuery cache hits must match misses on every
 * field except CacheHit, CacheKey, and ExecutionTime, and rows must be mutable without
 * corrupting the cached slot.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { ProviderBase, QueryCacheAuthorization } from '../generic/providerBase';
import {
    RunViewResult,
    ProviderType,
    EntityRecordNameInput,
    EntityRecordNameResult,
    PotentialDuplicateResponse,
    DatasetResultType,
    DatasetStatusResultType,
    IMetadataProvider,
    RunQueryResult,
} from '../generic/interfaces';
import { RunQueryParams } from '../generic/runQuery';
import { QueryExecutionSpec } from '../generic/queryExecutionSpec';
import { CompositeKey } from '../generic/compositeKey';
import { UserInfo, RecordDependency } from '../generic/securityInfo';
import { RecordMergeRequest, RecordMergeResult } from '../generic/entityInfo';
import { TransactionGroupBase } from '../generic/transactionGroup';
import { LocalCacheManager } from '../generic/localCacheManager';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const QUERY_ID = 'BBBBBBBB-1111-4111-8111-111111111111';
const QUERY_NAME = 'SalesByRegion';
const ALICE_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';

function makeUser(id: string, email: string): UserInfo {
    return new UserInfo(null as unknown as IMetadataProvider, {
        ID: id,
        Email: email,
        Name: email,
        UserRoles: [],
    });
}

class HitShapeProvider extends ProviderBase {
    public Executions = 0;

    protected override get TrustLocalCacheCompletely(): boolean {
        return true;
    }

    protected override IsQueryCacheEnabledByMetadata(_params: RunQueryParams): boolean {
        return true;
    }

    protected override ResolveQueryCacheAuthorization(_params: RunQueryParams, _user?: UserInfo): QueryCacheAuthorization {
        return {
            resolvable: true,
            authorized: true,
            categoryPath: '/Analytics',
            queryName: QUERY_NAME,
            queryId: QUERY_ID,
            defaultCacheTTLMs: 60_000,
        };
    }

    protected async InternalRunQuery(params: RunQueryParams, _contextUser?: UserInfo): Promise<RunQueryResult> {
        this.Executions++;
        const requestedPaging = params.MaxRows != null && params.MaxRows > 0;
        return {
            QueryID: QUERY_ID,
            QueryName: QUERY_NAME,
            Success: true,
            Results: [
                { ID: '1', Region: params.Parameters?.Region ?? 'West', Total: 100 },
                { ID: '2', Region: params.Parameters?.Region ?? 'West', Total: 250 },
            ],
            RowCount: 2,
            TotalRowCount: 12,
            PageNumber: requestedPaging ? Math.floor((params.StartRow ?? 0) / params.MaxRows!) + 1 : undefined,
            PageSize: requestedPaging ? params.MaxRows! : undefined,
            ExecutionTime: 42,
            ErrorMessage: '',
            Fields: [
                { Name: 'ID', BaseType: 'nvarchar' },
                { Name: 'Region', BaseType: 'nvarchar' },
                { Name: 'Total', BaseType: 'int' },
            ],
            AppliedParameters: {
                Region: params.Parameters?.Region ?? 'West',
                IncludeInactive: false,
            },
            RenderedSQL: "SELECT ID, Region, Total FROM __mj.vwSales WHERE Region = 'West'",
            CacheHit: false,
        };
    }

    public override get CurrentUser(): UserInfo { return makeUser(ALICE_ID, 'alice@test.local'); }
    override get PlatformKey() { return 'sqlserver' as const; }
    protected get AllowRefresh(): boolean { return false; }
    public get ProviderType(): ProviderType { return ProviderType.Database; }
    public get DatabaseConnection(): object { return {}; }
    protected async InternalGetEntityRecordName(): Promise<string> { return ''; }
    protected async InternalGetEntityRecordNames(_info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> { return []; }
    public async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public async SetRecordFavoriteStatus(): Promise<void> {}
    protected async InternalRunView<T>(): Promise<RunViewResult<T>> { throw new Error('not used'); }
    protected async InternalRunViews<T>(): Promise<RunViewResult<T>[]> { throw new Error('not used'); }
    protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> { throw new Error('not used'); }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('not used'); }
    public async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { throw new Error('not used'); }
    public async MergeRecords(): Promise<RecordMergeResult> { throw new Error('not used'); }
    public async GetDatasetByName(): Promise<DatasetResultType> { throw new Error('not used'); }
    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('not used'); }
    public async GetEntityRecordName(): Promise<string> { return ''; }
    public async GetEntityRecordNames(_info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> { return []; }
    public async RecordLastUsed(): Promise<void> {}
    public async GetAllMetadata(): Promise<never> { throw new Error('not used'); }
    public async GetRecordChanges(): Promise<never> { throw new Error('not used'); }
    public async GetEntityObject(): Promise<never> { throw new Error('not used'); }
    public async LoadEntity(): Promise<never> { throw new Error('not used'); }
    public async SaveEntity(): Promise<never> { throw new Error('not used'); }
    public async DeleteEntity(): Promise<never> { throw new Error('not used'); }
    public async GetRecordFavoriteStatusForKey(_e: string, _k: CompositeKey): Promise<boolean> { return false; }
}

function stripCacheMeta(r: RunQueryResult): Omit<RunQueryResult, 'CacheHit' | 'CacheKey' | 'ExecutionTime'> {
    const { CacheHit: _ch, CacheKey: _ck, ExecutionTime: _et, ...rest } = r;
    return rest;
}

describe('MUST FIX 3: RunQuery cache hit matches miss shape & returns mutable rows', () => {
    let provider: HitShapeProvider;
    const alice = makeUser(ALICE_ID, 'alice@test.local');

    beforeEach(async () => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        await LocalCacheManager.Instance.Initialize(new MockCacheStorageProvider(), { enabled: true });
        provider = new HitShapeProvider();
    });

    afterEach(async () => {
        await LocalCacheManager.Instance.ClearAll();
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
    });

    it('matches miss on every field except CacheHit, CacheKey, and ExecutionTime when run by ID with params and paging', async () => {
        const params: RunQueryParams = {
            QueryID: QUERY_ID,
            Parameters: { Region: 'North' },
            StartRow: 10,
            MaxRows: 5,
        };

        const miss = await provider.RunQuery(params, alice);
        await new Promise(r => setTimeout(r, 0));
        const hit = await provider.RunQuery(params, alice);

        expect(miss.CacheHit).toBe(false);
        expect(hit.CacheHit).toBe(true);
        expect(hit.CacheKey).toBeTruthy();
        expect(provider.Executions).toBe(1);
        expect(stripCacheMeta(hit)).toEqual(stripCacheMeta(miss));
        expect(hit.QueryName).toBe(QUERY_NAME);
        expect(hit.AppliedParameters).toEqual({ Region: 'North', IncludeInactive: false });
        expect(hit.Fields).toEqual(miss.Fields);
        expect(hit.PageNumber).toBe(3);
        expect(hit.PageSize).toBe(5);
    });

    it('matches miss on every field except CacheHit, CacheKey, and ExecutionTime when run by Name with params and paging', async () => {
        const params: RunQueryParams = {
            QueryName: QUERY_NAME,
            CategoryPath: '/Analytics',
            Parameters: { Region: 'South' },
            StartRow: 0,
            MaxRows: 2,
        };

        const miss = await provider.RunQuery(params, alice);
        await new Promise(r => setTimeout(r, 0));
        const hit = await provider.RunQuery(params, alice);

        expect(hit.CacheHit).toBe(true);
        expect(provider.Executions).toBe(1);
        expect(stripCacheMeta(hit)).toEqual(stripCacheMeta(miss));
    });

    it('returns mutable rows on both miss and hit without corrupting subsequent cache hits', async () => {
        const params: RunQueryParams = {
            QueryID: QUERY_ID,
            Parameters: { Region: 'East' },
        };

        const miss = await provider.RunQuery(params, alice);
        await new Promise(r => setTimeout(r, 0));
        // Mutating miss rows must not throw and must not corrupt the cached slot
        (miss.Results[0] as Record<string, unknown>)['Region'] = 'MUTATED_MISS';

        const hit1 = await provider.RunQuery(params, alice);
        expect(hit1.CacheHit).toBe(true);
        expect((hit1.Results[0] as Record<string, unknown>)['Region']).toBe('East');

        // Mutating hit1 rows must not throw and must not corrupt hit2
        (hit1.Results[0] as Record<string, unknown>)['Region'] = 'MUTATED_HIT1';
        hit1.Results.push({ ID: '999', Region: 'EXTRA', Total: 0 });

        const hit2 = await provider.RunQuery(params, alice);
        expect(hit2.CacheHit).toBe(true);
        expect(hit2.Results).toHaveLength(2);
        expect((hit2.Results[0] as Record<string, unknown>)['Region']).toBe('East');
    });
});
