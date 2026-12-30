/**
 * Unit tests verifying caller/RLS isolation for ProviderBase.RunQuery CacheLocal / Redis
 * and LocalCacheManager.GenerateRunQueryFingerprint (#7528 §8).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { ProviderBase, QueryCacheAuthorization } from '../generic/providerBase';
import { EntityInfo } from '../generic/entityInfo';
import { QueryEntityInfo, QueryInfo } from '../generic/queryInfo';
import {
    RunViewResult,
    ProviderType,
    EntityRecordNameInput,
    EntityRecordNameResult,
    PotentialDuplicateResponse,
    DatasetResultType,
    DatasetStatusResultType,
    ILocalStorageProvider,
    IMetadataProvider,
} from '../generic/interfaces';
import { RunQueryParams, RunQueryResult } from '../generic/runQuery';
import { QueryExecutionSpec } from '../generic/queryExecutionSpec';
import { CompositeKey } from '../generic/compositeKey';
import { UserInfo, RecordDependency } from '../generic/securityInfo';
import { RecordMergeRequest, RecordMergeResult } from '../generic/entityInfo';
import { TransactionGroupBase } from '../generic/transactionGroup';
import { LocalCacheManager } from '../generic/localCacheManager';
import {
    ComputeRunQueryRLSScopeKey,
    IRLSRequestIdentityTracker,
    RLSSessionContext,
    SHARED_ANONYMOUS_USER_ID,
} from '../generic/rlsSessionIdentity';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

class NodeAsyncTestIdentityTracker implements IRLSRequestIdentityTracker {
    public readonly IsAsyncSafe = true;
    private readonly _als = new AsyncLocalStorage<UserInfo | null>();

    public RunWithUser<T>(user: UserInfo | null, fn: () => T): T {
        return this._als.run(user, fn);
    }

    public RunWithoutUser<T>(fn: () => T): T {
        return this._als.run(null, fn);
    }

    public GetAmbientUser(): UserInfo | null {
        return this._als.getStore() ?? null;
    }
}

const QUERY_ID = 'BBBBBBBB-0000-0000-0000-000000000001';
const QUERY_NAME = 'PrivateConversationSummary';
const ROLE_USER = '11111111-1111-4111-8111-111111111111';
const ROLE_ANALYST = '22222222-2222-4222-8222-222222222222';
const ALICE_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const BOB_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';

function makeUser(
    id: string,
    email: string,
    roleIds: string[],
    mutate?: (u: UserInfo) => void
): UserInfo {
    const u = new UserInfo(null as unknown as IMetadataProvider, {
        ID: id,
        Email: email,
        Name: email,
        UserRoles: roleIds.map((rid) => ({ UserID: id, RoleID: rid, Role: rid })),
    });
    mutate?.(u);
    return u;
}

class ServerIsolationTestProvider extends ProviderBase {
    public Executions: Array<{ userId: string | null }> = [];

    constructor(
        private readonly connectionKey: string = 'shared-cluster-db',
        private readonly currentUserValue: UserInfo | undefined = undefined
    ) {
        super();
    }

    protected override get TrustLocalCacheCompletely(): boolean {
        return true;
    }

    protected override ResolveQueryCacheAuthorization(params: RunQueryParams, _user?: UserInfo): QueryCacheAuthorization {
        const matches =
            (params.QueryID && params.QueryID.toLowerCase() === QUERY_ID.toLowerCase()) ||
            (!params.QueryID && params.QueryName === QUERY_NAME);
        if (!matches) {
            return { resolvable: false, authorized: false };
        }
        return {
            resolvable: true,
            authorized: true,
            categoryPath: '/Analytics',
            queryName: QUERY_NAME,
            queryId: QUERY_ID,
        };
    }

    protected async InternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        const effective = RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? null;
        this.Executions.push({ userId: effective?.ID ?? null });
        return {
            Success: true,
            QueryID: params.QueryID ?? QUERY_ID,
            QueryName: params.QueryName ?? QUERY_NAME,
            Results: [{ OwnerID: effective?.ID ?? 'unstamped', Secret: `secret-for-${effective?.Email ?? 'none'}` }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
        };
    }

    public override get CurrentUser(): UserInfo {
        return (this.currentUserValue ?? new UserInfo(null as unknown as IMetadataProvider, {})) as UserInfo;
    }

    override get PlatformKey() {
        return 'sqlserver' as const;
    }
    protected get AllowRefresh(): boolean {
        return false;
    }
    public get ProviderType(): ProviderType {
        return ProviderType.Database;
    }
    public get DatabaseConnection(): object {
        return {};
    }
    protected async InternalGetEntityRecordName(): Promise<string> {
        return '';
    }
    protected async InternalGetEntityRecordNames(_info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> {
        return [];
    }
    public async GetRecordFavoriteStatus(): Promise<boolean> {
        return false;
    }
    public async SetRecordFavoriteStatus(): Promise<void> {
        /* noop */
    }
    protected async InternalRunView<T>(): Promise<RunViewResult<T>> {
        throw new Error('not used');
    }
    protected async InternalRunViews<T>(): Promise<RunViewResult<T>[]> {
        throw new Error('not used');
    }
    protected async InternalRunQueries(): Promise<RunQueryResult[]> {
        return [];
    }
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        throw new Error('not used');
    }
    protected async GetCurrentUser(): Promise<UserInfo> {
        return this.CurrentUser;
    }
    public async GetRecordDependencies(): Promise<RecordDependency[]> {
        return [];
    }
    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        return { EntityName: '', PrimaryKey: new CompositeKey(), DuplicateRunDetailMatchRecords: [] };
    }
    public async MergeRecords(): Promise<RecordMergeResult> {
        return {
            Success: false,
            OverallStatus: 'Error',
            RecordMergeLogID: '',
            RecordStatus: [],
            Request: {} as RecordMergeRequest,
            KeyValueOfSurvivingRecord: new CompositeKey(),
        };
    }
    public async GetDatasetByName(): Promise<DatasetResultType> {
        return { Success: false, Status: 'Error', Results: [], LatestUpdateDate: new Date(), EntityUpdateDates: [] };
    }
    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        return { Success: false, Status: 'Error', LatestUpdateDate: new Date(), EntityUpdateDates: [] };
    }
    public get InstanceConnectionString(): string {
        return this.connectionKey;
    }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        return {} as TransactionGroupBase;
    }
    get LocalStorageProvider(): ILocalStorageProvider {
        return { GetItem: async () => null, SetItem: async () => {}, Remove: async () => {} } as ILocalStorageProvider;
    }
    protected get Metadata(): IMetadataProvider {
        return this as unknown as IMetadataProvider;
    }
}

async function flushCacheWrites(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('RunQuery CacheLocal / Redis caller isolation (#7528 §8)', () => {
    let storage: MockCacheStorageProvider;

    beforeEach(async () => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        delete GetGlobalObjectStore()['___SINGLETON__RLSSessionContext'];
        RLSSessionContext.Instance.SetTracker(new NodeAsyncTestIdentityTracker());
        storage = new MockCacheStorageProvider();
        await LocalCacheManager.Instance.Initialize(storage);
    });

    afterEach(() => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        delete GetGlobalObjectStore()['___SINGLETON__RLSSessionContext'];
    });

    it('never collides GenerateRunQueryFingerprint across users, roles, widget guests, magic-link scopes, or acting contexts', () => {
        const cache = LocalCacheManager.Instance;
        const alice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER]);
        const bob = makeUser(BOB_ID, 'bob@example.com', [ROLE_USER]);
        const aliceExtraRole = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER, ROLE_ANALYST]);
        const aliceReorderedRoles = makeUser(ALICE_ID, 'alice@example.com', [ROLE_ANALYST, ROLE_USER]);
        const widgetA = makeUser(SHARED_ANONYMOUS_USER_ID, 'guest@example.com', [ROLE_USER], (u) => {
            u.WidgetGuestContext = { WidgetID: 'widget-a' };
        });
        const widgetB = makeUser(SHARED_ANONYMOUS_USER_ID, 'guest@example.com', [ROLE_USER], (u) => {
            u.WidgetGuestContext = { WidgetID: 'widget-b' };
        });
        const anonScope1 = makeUser(SHARED_ANONYMOUS_USER_ID, 'anon@example.com', [ROLE_USER], (u) => {
            u.IsMagicLinkAnonymous = true;
            u.MagicLinkScope = { ResourceType: 'Conversation', ResourceID: 'conv-1' };
        });
        const anonVisitor2 = makeUser(SHARED_ANONYMOUS_USER_ID, 'anon@example.com', [ROLE_USER], (u) => {
            u.IsMagicLinkAnonymous = true;
            u.AnonymousVisitorID = 'visitor-2';
        });
        const unscopedAnon = makeUser(SHARED_ANONYMOUS_USER_ID, 'anon@example.com', [ROLE_USER], (u) => {
            u.IsMagicLinkAnonymous = true;
        });

        const fp = (u: UserInfo | undefined) =>
            cache.GenerateRunQueryFingerprint(QUERY_ID, QUERY_NAME, {}, 'conn', '/Analytics', ComputeRunQueryRLSScopeKey(u));

        // Same-role users with different IDs MUST produce distinct fingerprints
        expect(fp(alice)).not.toBe(fp(bob));
        // Role additions/removals MUST produce distinct fingerprints, while role ordering is canonical
        expect(fp(aliceExtraRole)).not.toBe(fp(alice));
        expect(fp(aliceExtraRole)).toBe(fp(aliceReorderedRoles));
        // Widget guests on different widgets sharing SHARED_ANONYMOUS_USER_ID MUST NOT collide
        expect(fp(widgetA)).not.toBe(fp(widgetB));
        // Anonymous magic-link sessions with different scopes/visitor IDs MUST NOT collide
        expect(fp(anonScope1)).not.toBe(fp(anonVisitor2));
        // Unscoped anonymous fails closed to 'unstamped'
        expect(fp(unscopedAnon)).toBe(fp(undefined));
        // Omitting callerScope keeps legacy format unchanged (single-user client compatibility)
        const legacy = cache.GenerateRunQueryFingerprint(QUERY_ID, QUERY_NAME, {}, 'conn', '/Analytics');
        expect(legacy).not.toContain('|rls:');
        expect(fp(alice)).toContain('|rls:');
    });

    it('isolates CacheLocal hits across two callers sharing both a single server provider and a shared Redis-backed store', async () => {
        const serverNode1 = new ServerIsolationTestProvider('prod-db');
        const serverNode2 = new ServerIsolationTestProvider('prod-db');

        const alice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER]);
        const bob = makeUser(BOB_ID, 'bob@example.com', [ROLE_USER]);

        const a1 = await serverNode1.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, alice);
        await flushCacheWrites();
        expect(a1.Results).toEqual([{ OwnerID: ALICE_ID, Secret: 'secret-for-alice@example.com' }]);

        // Same process, User B requests the exact same CacheLocal query — MUST NOT receive User A's rows!
        const bSameNode = await serverNode1.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, bob);
        await flushCacheWrites();
        expect(bSameNode.CacheHit).not.toBe(true);
        expect(bSameNode.Results).toEqual([{ OwnerID: BOB_ID, Secret: 'secret-for-bob@example.com' }]);

        // Second server node sharing the same storage (simulating Redis) MUST miss for User B until Bob warms,
        // and MUST serve Alice's slot only to Alice (never to Bob or another role set)
        const aliceOtherRole = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER, ROLE_ANALYST]);
        const aHitOnNode2 = await serverNode2.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, alice);
        expect(aHitOnNode2.CacheHit).toBe(true);
        expect(aHitOnNode2.Results).toEqual([{ OwnerID: ALICE_ID, Secret: 'secret-for-alice@example.com' }]);

        const aChangedRoles = await serverNode2.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, aliceOtherRole);
        await flushCacheWrites();
        expect(aChangedRoles.CacheHit).not.toBe(true);

        // Ambient RLSSessionContext user isolation when contextUser is omitted
        const ambientBob = await RLSSessionContext.Instance.RunWithUser(bob, () =>
            serverNode1.RunQuery({ QueryID: QUERY_ID, CacheLocal: true })
        );
        expect(ambientBob.CacheHit).toBe(true);
        expect(ambientBob.Results).toEqual([{ OwnerID: BOB_ID, Secret: 'secret-for-bob@example.com' }]);

        // API key row filter difference MUST also split cache slots
        const bobWithApiFilter = makeUser(BOB_ID, 'bob@example.com', [ROLE_USER], (u) => {
            u.APIKeyRowFilters = [
                {
                    EntityID: '33333333-3333-4333-8333-333333333333',
                    PermissionType: 'Read',
                    FilterID: '44444444-4444-4444-8444-444444444444',
                },
            ];
        });
        const bobFiltered = await serverNode1.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, bobWithApiFilter);
        expect(bobFiltered.CacheHit).not.toBe(true);
    });

    it('matches ResolveStampForExecution caller resolution on Case 1 (omitted caller vs privileged CurrentUser) and Case 2 (blank ID + ambient user)', async () => {
        const systemUser = makeUser('ECAFCCAC-69B1-48ED-9C12-B570F4F5C762', 'system@memberjunction.org', [ROLE_USER]);
        const alice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER]);
        const bob = makeUser(BOB_ID, 'bob@example.com', [ROLE_USER]);
        const provider = new ServerIsolationTestProvider('shared-cluster-db', systemUser);

        // Case 1: System user warms CacheLocal explicitly, then an unstamped call omits contextUser
        // with no ambient user. Even though provider.CurrentUser === systemUser, the unstamped call
        // MUST resolve to 'unstamped' (matching ResolveStampForExecution) and MUST NOT hit system's slot!
        const sysRun = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, systemUser);
        await flushCacheWrites();
        expect(sysRun.Results).toEqual([{ OwnerID: systemUser.ID, Secret: 'secret-for-system@memberjunction.org' }]);

        const unstampedRun = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true });
        await flushCacheWrites();
        expect(unstampedRun.CacheHit).not.toBe(true);
        expect(unstampedRun.Results).toEqual([{ OwnerID: 'unstamped', Secret: 'secret-for-none' }]);

        // Case 2: Blank-ID contextUser while ambient user is Bob -> SQL stamps Bob, so cache key MUST resolve Bob (never 'unstamped')!
        await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, bob);
        await flushCacheWrites();
        const blankIdUser = makeUser('   ', 'blank@example.com', [ROLE_USER]);
        const blankWhileBobAmbient = await RLSSessionContext.Instance.RunWithUser(bob, () =>
            provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, blankIdUser)
        );
        expect(blankWhileBobAmbient.CacheHit).toBe(true);
        expect(blankWhileBobAmbient.Results).toEqual([{ OwnerID: BOB_ID, Secret: 'secret-for-bob@example.com' }]);

        // Confirm Alice cannot hit Bob's ambient-populated slot either
        const blankWhileAliceAmbient = await RLSSessionContext.Instance.RunWithUser(alice, () =>
            provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, blankIdUser)
        );
        expect(blankWhileAliceAmbient.CacheHit).not.toBe(true);
        expect(blankWhileAliceAmbient.Results).toEqual([{ OwnerID: ALICE_ID, Secret: 'secret-for-alice@example.com' }]);
    });

    it('isolates CacheLocal hits across same-role callers even for queries over unprotected views (e.g. vwAPIKeyScopes joining APIKey), while external data sources can share slots', async () => {
        const API_KEY_SCOPES_QUERY_ID = 'CCCCCCCC-0000-0000-0000-000000000001';
        const API_KEY_SCOPES_ENTITY_ID = 'DDDDDDDD-0000-0000-0000-000000000001';
        const EXT_QUERY_ID = 'EEEEEEEE-0000-0000-0000-000000000001';
        // vwAPIKeyScopes itself has NO entity-level RLS filter/policy, yet its SQL view joins APIKey (which HAS RLS).
        const apiKeyScopesEntity = new EntityInfo({
            ID: API_KEY_SCOPES_ENTITY_ID,
            Name: 'MJ: API Key Scopes',
            BaseTable: 'APIKeyScope',
            BaseView: 'vwAPIKeyScopes',
            Permissions: [{ EntityID: API_KEY_SCOPES_ENTITY_ID, RoleID: ROLE_USER, Type: 'Allow', CanRead: true }],
        });
        const apiKeyScopesQuery = new QueryInfo({
            ID: API_KEY_SCOPES_QUERY_ID,
            Name: 'APIKeyScopesLookup',
            CategoryPath: '/Security',
            SQL: 'SELECT ID, APIKeyLabel FROM vwAPIKeyScopes',
            Status: 'Approved',
        });

        class CatalogProbeProvider extends ServerIsolationTestProvider {
            public override get LoadsQueryMetadata(): boolean {
                return true;
            }
            public override get Entities(): EntityInfo[] {
                return [apiKeyScopesEntity];
            }
            public override get Queries(): QueryInfo[] {
                return [apiKeyScopesQuery];
            }
            public override get QueryEntities(): QueryEntityInfo[] {
                return [new QueryEntityInfo({ QueryID: API_KEY_SCOPES_QUERY_ID, EntityID: API_KEY_SCOPES_ENTITY_ID, Entity: 'MJ: API Key Scopes' })];
            }
            protected override IsExternalQuery(params: RunQueryParams): boolean {
                return params.QueryID === EXT_QUERY_ID;
            }
            public ProbeRequiresCallerScope(params: RunQueryParams, callerUser: UserInfo | undefined): boolean {
                return this.QueryRequiresCallerRLSCacheScope(
                    params,
                    { resolvable: true, authorized: true, queryId: params.QueryID },
                    callerUser,
                    callerUser != null
                );
            }
            protected override ResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
                if (params.QueryID === API_KEY_SCOPES_QUERY_ID) {
                    return {
                        resolvable: true,
                        authorized: !user || user.UserRoles.length > 0,
                        categoryPath: '/Security',
                        queryName: 'APIKeyScopesLookup',
                        queryId: API_KEY_SCOPES_QUERY_ID,
                    };
                }
                return super.ResolveQueryCacheAuthorization(params, user);
            }
        }

        const provider = new CatalogProbeProvider('prod-db');
        const alice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER]);
        const bob = makeUser(BOB_ID, 'bob@example.com', [ROLE_USER]);

        // Unprotected view on MJ DB: MUST partition by caller scope (never share Alice's rows with Bob)
        const aliceRes = await provider.RunQuery({ QueryID: API_KEY_SCOPES_QUERY_ID, CacheLocal: true }, alice);
        await flushCacheWrites();
        const aliceHit = await provider.RunQuery({ QueryID: API_KEY_SCOPES_QUERY_ID, CacheLocal: true }, alice);
        expect(aliceHit.CacheHit).toBe(true);

        const bobRes = await provider.RunQuery({ QueryID: API_KEY_SCOPES_QUERY_ID, CacheLocal: true }, bob);
        await flushCacheWrites();
        expect(bobRes.CacheHit).not.toBe(true);
        expect(aliceRes.Results).not.toEqual(bobRes.Results);

        const bobHit = await provider.RunQuery({ QueryID: API_KEY_SCOPES_QUERY_ID, CacheLocal: true }, bob);
        expect(bobHit.CacheHit).toBe(true);
        expect(aliceHit.CacheKey).toContain('|rls:');
        expect(bobHit.CacheKey).toContain('|rls:');
        expect(aliceHit.CacheKey).not.toBe(bobHit.CacheKey);
        expect(provider.Executions).toHaveLength(2);

        // External data source queries share slots for un-narrowed callers, while narrowed callers still isolate
        expect(provider.ProbeRequiresCallerScope({ QueryID: EXT_QUERY_ID }, alice)).toBe(false);
        const scopedAlice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER], (u) => {
            u.TenantContext = { TenantID: 't-1' };
        });
        expect(provider.ProbeRequiresCallerScope({ QueryID: EXT_QUERY_ID }, scopedAlice)).toBe(true);
    });

    it('shares CacheLocal slots when ResolveQueryCacheAuthorization supplies matching rlsPostureKey and isolates differing postures', async () => {
        const postureByUser = new Map<string, string | undefined>();
        class PostureTestProvider extends ServerIsolationTestProvider {
            protected override ResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
                const base = super.ResolveQueryCacheAuthorization(params, user);
                return {
                    ...base,
                    rlsPostureKey: user ? postureByUser.get(user.ID) : undefined,
                };
            }
        }

        const provider = new PostureTestProvider('prod-db');
        const alice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER]);
        const bob = makeUser(BOB_ID, 'bob@example.com', [ROLE_USER]);

        // Same posture key ('exempt-everywhere|stamp:v1'): Alice and Bob share one slot
        postureByUser.set(ALICE_ID, 'exempt-everywhere|stamp:v1');
        postureByUser.set(BOB_ID, 'exempt-everywhere|stamp:v1');
        const aliceWarm = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, alice);
        await flushCacheWrites();
        const aliceHit = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, alice);
        const bobShared = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, bob);
        expect(aliceWarm.Success).toBe(true);
        expect(aliceHit.CacheHit).toBe(true);
        expect(bobShared.Success).toBe(true);
        expect(bobShared.CacheHit).toBe(true);
        expect(bobShared.CacheKey).toBe(aliceHit.CacheKey);
        expect(provider.Executions).toHaveLength(1);

        // Different posture key (no-grant '(1=0)' vs exempt): Bob misses and never gets Alice's rows
        postureByUser.set(BOB_ID, 'filtered|[["MJ: Artifacts","(1=0)"]]|stamp:v1');
        const bobDenied = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, bob);
        await flushCacheWrites();
        const bobDeniedHit = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, bob);
        expect(bobDenied.CacheHit).not.toBe(true);
        expect(bobDeniedHit.CacheHit).toBe(true);
        expect(bobDeniedHit.CacheKey).not.toBe(aliceHit.CacheKey);
        expect(provider.Executions).toHaveLength(2);
    });

    it('never serves a TTL cache hit without a resolved caller identity (closes no-user TTL bypass)', async () => {
        const provider = new ServerIsolationTestProvider('prod-db');
        const unstampedFp = LocalCacheManager.Instance.GenerateRunQueryFingerprint(
            QUERY_ID,
            QUERY_NAME,
            { __maxRows: -1, __startRow: 0 },
            'prod-db',
            '/Analytics',
            'unstamped'
        );
        await LocalCacheManager.Instance.SetRunQueryResult(
            unstampedFp,
            QUERY_NAME,
            [{ Secret: 'leaked-slot-without-auth' }],
            '',
            1,
            QUERY_ID
        );

        const res = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true });
        expect(res.CacheHit).not.toBe(true);
        expect(res.Results).toEqual([{ OwnerID: 'unstamped', Secret: 'secret-for-none' }]);
        expect(provider.Executions).toHaveLength(1);
    });

    it('partitions CacheLocal RunQuery slots by OrderBy while keeping empty OrderBy identical to omitted OrderBy (MJ#8310)', async () => {
        const provider = new ServerIsolationTestProvider('prod-db');
        const alice = makeUser(ALICE_ID, 'alice@example.com', [ROLE_USER]);

        // Unsorted and empty OrderBy share the same slot
        const first = await provider.RunQuery({ QueryID: QUERY_ID, CacheLocal: true }, alice);
        const emptyOrder = await provider.RunQuery({ QueryID: QUERY_ID, OrderBy: [], CacheLocal: true }, alice);
        expect(first.CacheHit).not.toBe(true);
        expect(emptyOrder.CacheHit).toBe(true);
        expect(provider.Executions).toHaveLength(1);

        // Distinct OrderBy clauses miss the unsorted slot and miss each other
        const asc = await provider.RunQuery(
            { QueryID: QUERY_ID, OrderBy: [{ Field: 'Name', Direction: 'ASC' }], CacheLocal: true },
            alice,
        );
        const desc = await provider.RunQuery(
            { QueryID: QUERY_ID, OrderBy: [{ Field: 'Name', Direction: 'DESC' }], CacheLocal: true },
            alice,
        );
        const ascRepeat = await provider.RunQuery(
            { QueryID: QUERY_ID, OrderBy: [{ Field: ' Name ', Direction: 'ASC' }], CacheLocal: true },
            alice,
        );
        expect(asc.CacheHit).not.toBe(true);
        expect(desc.CacheHit).not.toBe(true);
        expect(ascRepeat.CacheHit).toBe(true);
        expect(provider.Executions).toHaveLength(3);
    });
});
