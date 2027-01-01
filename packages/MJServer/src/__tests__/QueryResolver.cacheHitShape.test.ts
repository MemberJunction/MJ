/**
 * Failing-first unit test for MUST FIX 3 through QueryResolver:
 * second call (cache hit) returns the same QueryName, AppliedParameters, PageNumber, and PageSize
 * as the first call (miss).
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
    LocalCacheManager,
    ProviderBase,
    ProviderType,
    type QueryCacheAuthorization,
    type RunQueryParams,
    type RunQueryResult,
    type RunViewResult,
    type EntityRecordNameInput,
    type EntityRecordNameResult,
    type PotentialDuplicateResponse,
    type DatasetResultType,
    type DatasetStatusResultType,
    type IMetadataProvider,
    type RecordDependency,
    type RecordMergeResult,
    type TransactionGroupBase,
    type CompositeKey,
    type QueryExecutionSpec,
    UserInfo,
} from '@memberjunction/core';

vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = ['Arg', 'Ctx', 'Field', 'InputType', 'Mutation', 'ObjectType', 'Query', 'Resolver', 'PubSub', 'Int', 'Float', 'Subscription', 'Root', 'Args', 'ArgsType', 'Authorized', 'Directive', 'Extensions', 'FieldResolver', 'Info', 'InterfaceType', 'UseMiddleware'];
    return { ...Object.fromEntries(exportNames.map((name) => [name, decoratorFactory])), registerEnumType: () => undefined, createUnionType: () => class {} };
});
vi.mock('graphql-type-json', () => ({ GraphQLJSONObject: {} }));

import { RunQueryResolver } from '../resolvers/QueryResolver.js';
import type { AppContext } from '../types.js';

const QUERY_ID = 'CCCCCCCC-1111-4111-8111-111111111111';
const QUERY_NAME = 'RevenueSummary';
const USER_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';

class MemoryStorage {
    private readonly map = new Map<string, string>();
    async GetItem(k: string): Promise<string | null> { return this.map.get(k) ?? null; }
    async SetItem(k: string, v: string): Promise<void> { this.map.set(k, v); }
    async Remove(k: string): Promise<void> { this.map.delete(k); }
    async Clear(): Promise<void> { this.map.clear(); }
    async GetAllKeys(): Promise<string[]> { return Array.from(this.map.keys()); }
}

class ResolverTestProvider extends ProviderBase {
    public Executions = 0;

    protected override get TrustLocalCacheCompletely(): boolean { return true; }
    protected override IsQueryCacheEnabledByMetadata(): boolean { return true; }
    protected override ResolveQueryCacheAuthorization(): QueryCacheAuthorization {
        return {
            resolvable: true,
            authorized: true,
            categoryPath: '/Finance',
            queryName: QUERY_NAME,
            queryId: QUERY_ID,
            defaultCacheTTLMs: 60_000,
        };
    }

    protected async InternalRunQuery(params: RunQueryParams): Promise<RunQueryResult> {
        this.Executions++;
        const paging = params.MaxRows != null && params.MaxRows > 0;
        return {
            QueryID: QUERY_ID,
            QueryName: QUERY_NAME,
            Success: true,
            Results: [{ Quarter: 'Q1', Amount: 500 }],
            RowCount: 1,
            TotalRowCount: 4,
            PageNumber: paging ? Math.floor((params.StartRow ?? 0) / params.MaxRows!) + 1 : undefined,
            PageSize: paging ? params.MaxRows! : undefined,
            ExecutionTime: 18,
            ErrorMessage: '',
            AppliedParameters: { Year: params.Parameters?.Year ?? 2026, Currency: 'USD' },
            CacheHit: false,
        };
    }

    public override get CurrentUser(): UserInfo {
        return new UserInfo(null as unknown as IMetadataProvider, { ID: USER_ID, Email: 'u@test.local', Name: 'U', UserRoles: [] });
    }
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

describe('MUST FIX 3: QueryResolver preserves AppliedParameters and paging on cache hit', () => {
    let provider: ResolverTestProvider;
    let resolver: RunQueryResolver;
    let context: AppContext;

    beforeEach(async () => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        await LocalCacheManager.Instance.Initialize(new MemoryStorage(), { enabled: true });
        provider = new ResolverTestProvider();
        resolver = new RunQueryResolver();
        vi.spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }, 'CheckAPIKeyScopeAuthorization').mockResolvedValue(undefined);
        vi.spyOn(resolver as unknown as { assertSavedQueryAllowedForImpersonation: () => Promise<void> }, 'assertSavedQueryAllowedForImpersonation').mockResolvedValue(undefined);
        context = {
            providers: [{ provider, type: 'Read-Write' }],
            userPayload: {
                userRecord: provider.CurrentUser,
                email: 'u@test.local',
            },
        } as unknown as AppContext;
    });

    afterEach(async () => {
        await LocalCacheManager.Instance.ClearAll();
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
    });

    it('returns the same AppliedParameters, PageNumber, PageSize, and QueryName on a second GetQueryData call', async () => {
        const first = await resolver.GetQueryData(
            QUERY_ID,
            context,
            undefined,
            '/Finance',
            { Year: 2025 },
            2,
            4
        );
        await new Promise(r => setTimeout(r, 0));
        const second = await resolver.GetQueryData(
            QUERY_ID,
            context,
            undefined,
            '/Finance',
            { Year: 2025 },
            2,
            4
        );

        expect(first.CacheHit).toBe(false);
        expect(second.CacheHit).toBe(true);
        expect(provider.Executions).toBe(1);
        expect(second.QueryName).toBe(first.QueryName);
        expect(second.AppliedParameters).toBe(first.AppliedParameters);
        expect(second.PageNumber).toBe(first.PageNumber);
        expect(second.PageSize).toBe(first.PageSize);
        expect(second.Results).toBe(first.Results);
    });
});
