/**
 * Failing-first regression tests for RunQuery CacheLocal guards in ProviderBase:
 * - Enrichment skips CacheLocal (neither reads nor writes)
 * - isCallerNarrowedForRLSCache covers APIKeyActingContext and non-anonymous MagicLinkScope
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
} from '../generic/interfaces';
import { RunQueryParams, RunQueryResult } from '../generic/runQuery';
import { QueryExecutionSpec } from '../generic/queryExecutionSpec';
import { CompositeKey } from '../generic/compositeKey';
import { UserInfo, RecordDependency } from '../generic/securityInfo';
import { RecordMergeRequest, RecordMergeResult } from '../generic/entityInfo';
import { TransactionGroupBase } from '../generic/transactionGroup';
import { LocalCacheManager } from '../generic/localCacheManager';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const QUERY_ID = 'AAAAAAAA-1111-4111-8111-111111111111';
const QUERY_NAME = 'EnrichedOrExternalQuery';
const ALICE_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';

function makeUser(id: string, email: string, mutate?: (u: UserInfo) => void): UserInfo {
    const u = new UserInfo(null as unknown as IMetadataProvider, {
        ID: id,
        Email: email,
        Name: email,
        UserRoles: [],
    });
    mutate?.(u);
    return u;
}

class Phase1CacheProvider extends ProviderBase {
    public Executions = 0;
    public ExternalMode = false;
    public MetadataCacheEnabled = false;
    public CallOrder: string[] = [];

    protected override get TrustLocalCacheCompletely(): boolean {
        return true;
    }

    protected override IsExternalQuery(_params: RunQueryParams): boolean {
        return this.ExternalMode;
    }

    protected override IsQueryCacheEnabledByMetadata(_params: RunQueryParams): boolean {
        return this.MetadataCacheEnabled;
    }

    protected override async PrepareQueryCache(_params: RunQueryParams, _user?: UserInfo): Promise<void> {
        this.CallOrder.push('PrepareQueryCache');
    }

    protected override ResolveQueryCacheAuthorization(params: RunQueryParams, _user?: UserInfo): QueryCacheAuthorization {
        this.CallOrder.push('ResolveQueryCacheAuthorization');
        return {
            resolvable: true,
            authorized: true,
            categoryPath: '/Test',
            queryName: params.QueryName ?? QUERY_NAME,
            queryId: params.QueryID ?? QUERY_ID,
        };
    }

    public ExposeQueryRequiresCallerRLSCacheScope(
        params: RunQueryParams,
        auth: QueryCacheAuthorization,
        callerUser: UserInfo | undefined,
        hasExplicitContextUser: boolean
    ): boolean {
        return this.QueryRequiresCallerRLSCacheScope(params, auth, callerUser, hasExplicitContextUser);
    }

    protected async InternalRunQuery(params: RunQueryParams, _contextUser?: UserInfo): Promise<RunQueryResult> {
        this.Executions++;
        return {
            Success: true,
            QueryID: params.QueryID ?? QUERY_ID,
            QueryName: params.QueryName ?? QUERY_NAME,
            Results: [{ Run: this.Executions, Enriched: Boolean(params.Enrichment?.EnricherKey) }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
        };
    }

    public override get CurrentUser(): UserInfo {
        return makeUser(ALICE_ID, 'alice@test.local');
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

describe('ProviderBase.RunQuery Phase 1 cache guards', () => {
    let storage: MockCacheStorageProvider;
    let provider: Phase1CacheProvider;

    beforeEach(async () => {
        const g = GetGlobalObjectStore();
        delete g['___SINGLETON__LocalCacheManager'];
        storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage, { enabled: true });
        provider = new Phase1CacheProvider();
    });

    afterEach(async () => {
        await LocalCacheManager.Instance.ClearAll();
        const g = GetGlobalObjectStore();
        delete g['___SINGLETON__LocalCacheManager'];
    });

    it('skips CacheLocal read and write when Enrichment is set', async () => {
        const alice = makeUser(ALICE_ID, 'alice@test.local');
        const params: RunQueryParams = {
            QueryID: QUERY_ID,
            QueryName: QUERY_NAME,
            CacheLocal: true,
            Enrichment: { EnricherKey: 'test-enricher' },
        };

        const first = await provider.RunQuery(params, alice);
        const second = await provider.RunQuery(params, alice);

        expect(first.Success).toBe(true);
        expect(second.Success).toBe(true);
        expect(second.CacheHit).not.toBe(true);
        expect(provider.Executions).toBe(2);

        // Also must not have polluted the non-enriched cache slot
        const plain = await provider.RunQuery({ QueryID: QUERY_ID, QueryName: QUERY_NAME, CacheLocal: true }, alice);
        expect(plain.CacheHit).not.toBe(true);
        expect(provider.Executions).toBe(3);
    });

    it('treats APIKeyActingContext as a narrowed caller requiring per-caller RLS scope even on external queries', () => {
        provider.ExternalMode = true;
        const actingUser = makeUser(ALICE_ID, 'svc@test.local', u => {
            u.APIKeyActingContext = { ActingOrganizationID: '11111111-1111-4111-8111-111111111111' };
        });
        const auth: QueryCacheAuthorization = { resolvable: true, authorized: true, queryId: QUERY_ID, queryName: QUERY_NAME };
        const scoped = provider.ExposeQueryRequiresCallerRLSCacheScope(
            { QueryID: QUERY_ID, CacheLocal: true },
            auth,
            actingUser,
            true
        );
        expect(scoped).toBe(true);
    });

    it('treats non-anonymous MagicLinkScope as a narrowed caller requiring per-caller RLS scope even on external queries', () => {
        provider.ExternalMode = true;
        const scopedUser = makeUser(ALICE_ID, 'alice@test.local', u => {
            u.IsMagicLinkAnonymous = false;
            u.MagicLinkScope = { ResourceID: 'res-123', ResourceType: 'Conversation' };
        });
        const auth: QueryCacheAuthorization = { resolvable: true, authorized: true, queryId: QUERY_ID, queryName: QUERY_NAME };
        const scoped = provider.ExposeQueryRequiresCallerRLSCacheScope(
            { QueryID: QUERY_ID, CacheLocal: true },
            auth,
            scopedUser,
            true
        );
        expect(scoped).toBe(true);
    });

    it('invokes PrepareQueryCache before ResolveQueryCacheAuthorization when query caching is engaged', async () => {
        const alice = makeUser(ALICE_ID, 'alice@test.local');
        await provider.RunQuery({ QueryID: QUERY_ID, QueryName: QUERY_NAME, CacheLocal: true }, alice);

        expect(provider.CallOrder).toEqual(['PrepareQueryCache', 'ResolveQueryCacheAuthorization']);
    });

    it('honors explicit CacheLocal: false opt-out even when query metadata sets CacheEnabled = true', async () => {
        provider.MetadataCacheEnabled = true;
        const alice = makeUser(ALICE_ID, 'alice@test.local');
        const setSpy = vi.spyOn(LocalCacheManager.Instance, 'SetRunQueryResult');

        const first = await provider.RunQuery({ QueryID: QUERY_ID, QueryName: QUERY_NAME, CacheLocal: false }, alice);
        const second = await provider.RunQuery({ QueryID: QUERY_ID, QueryName: QUERY_NAME, CacheLocal: false }, alice);

        expect(first.Success).toBe(true);
        expect(second.Success).toBe(true);
        expect(second.CacheHit).not.toBe(true);
        expect(provider.Executions).toBe(2);
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('applies the 5-minute default TTL when auto-engaged by metadata with blank CacheTTLMinutes and per-user fallback', async () => {
        provider.MetadataCacheEnabled = true;
        const alice = makeUser(ALICE_ID, 'alice@test.local');
        const setSpy = vi.spyOn(LocalCacheManager.Instance, 'SetRunQueryResult');

        await provider.RunQuery({ QueryID: QUERY_ID, QueryName: QUERY_NAME }, alice);

        expect(setSpy).toHaveBeenCalledTimes(1);
        expect(setSpy.mock.calls[0][6]).toBe(300_000);
    });
});
