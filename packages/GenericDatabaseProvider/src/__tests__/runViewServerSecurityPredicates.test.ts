/**
 * Security unit tests for Findings 427, 439 & 441:
 * Verifies that server-authored security predicates attached via `AttachServerSecurityPredicate`
 * travel outside caller `ExtraFilter`, reach SQL across EVERY RunView execution path (data query
 * with keyset paging, `count_only`, coalesced count batch, aggregates, `buildWhereClauseForCacheCheck`),
 * isolate `LocalCacheManager` fingerprints, disable auto-caching (`shouldAutoCache` &
 * `runViewCacheEligible`), preserve caller `ExtraFilter` unchanged, reject external data sources,
 * and NEVER weaken `ValidateUserProvidedSQLClause` for caller-supplied `ExtraFilter`.
 */
import { describe, it, expect } from 'vitest';
import {
    AttachServerSecurityPredicate,
    CompositeKey,
    EntityInfo,
    GetServerSecurityPredicates,
    LocalCacheManager,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import { GetDialect } from '@memberjunction/sql-dialect';

const PG_RECURSIVE_PREDICATE =
    `EXISTS (WITH RECURSIVE "_sa_walk"("ID", "UserID") AS (` +
    `SELECT "ID", "UserID" FROM "__mj"."vwArtifacts" WHERE "ID" = "__mj"."vwArtifactVersions"."ArtifactID" ` +
    `UNION ALL ` +
    `SELECT "a"."ID", "a"."UserID" FROM "_sa_walk" "w" INNER JOIN "__mj"."vwArtifacts" "a" ON "a"."ID" = "w"."ID" WHERE 1 = 0` +
    `) SELECT 1 FROM "_sa_walk" WHERE "UserID" = '11111111-1111-4111-8111-111111111111')`;

class TestPgProvider extends GenericDatabaseProvider {
    public ExecutedSQL: string[] = [];
    private _seededEntities: EntityInfo[] = [];
    public override get PlatformKey(): 'postgresql' {
        return 'postgresql';
    }
    public override get Dialect() {
        return GetDialect('postgresql');
    }
    public QuoteIdentifier(name: string): string {
        return this.Dialect.QuoteIdentifier(name);
    }
    public QuoteSchemaAndView(schema: string, view: string): string {
        return this.Dialect.QuoteSchema(schema, view);
    }
    public override get TrustLocalCacheCompletely(): boolean {
        return true;
    }
    public override get Entities(): EntityInfo[] {
        return this._seededEntities;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        const lower = name.trim().toLowerCase();
        return this._seededEntities.find((e) => e.Name.toLowerCase() === lower);
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        const lower = id.trim().toLowerCase();
        return this._seededEntities.find((e) => e.ID.toLowerCase() === lower);
    }
    public async ExecuteSQL<T = Record<string, unknown>>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        if (sql.includes('BatchIndex')) {
            return [
                { BatchIndex: 0, TotalRowCount: 0 } as unknown as T,
                { BatchIndex: 1, TotalRowCount: 0 } as unknown as T,
            ];
        }
        if (sql.includes('TotalRowCount') || sql.includes('COUNT(*)')) {
            return [{ TotalRowCount: 0, cnt: 0 } as unknown as T];
        }
        return [];
    }
    public SeedEntities(entities: EntityInfo[]): void {
        this._seededEntities = entities;
    }
    public CheckRunViewCacheEligible(params: RunViewParams): boolean {
        return this.runViewCacheEligible(params);
    }
    public CheckShouldAutoCache(params: RunViewParams): boolean {
        return this.shouldAutoCache(params, {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
    }
    public async BuildCacheCheckWhere(params: RunViewParams, entity: EntityInfo, user: UserInfo): Promise<string> {
        return this.buildWhereClauseForCacheCheck(params, entity, user);
    }
}

const ROLE_UI = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID = '33333333-3333-4333-8333-333333333333';

function makeFixture(): { provider: TestPgProvider; entity: EntityInfo; user: UserInfo } {
    const provider = new TestPgProvider();
    const entity = new EntityInfo({
        ID: ENTITY_ID,
        Name: 'MJ: Artifact Versions',
        SchemaName: '__mj',
        BaseTable: 'ArtifactVersion',
        BaseView: 'vwArtifactVersions',
        AllowCaching: true,
        Fields: [
            { ID: 'f1', EntityID: ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: 'f2', EntityID: ENTITY_ID, Name: 'ArtifactID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
            { ID: 'f3', EntityID: ENTITY_ID, Name: 'Content', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
        ],
        Permissions: [
            { EntityID: ENTITY_ID, RoleID: ROLE_UI, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
        ],
    });
    provider.SeedEntities([entity]);
    const user = new UserInfo(undefined, {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'UI Reader',
        Email: 'ui@example.com',
        Type: 'User',
        UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: ROLE_UI, Role: 'UI' }],
    });
    return { provider, entity, user };
}

describe('RunView server security predicate channel (Findings 427, 439 & 441)', () => {
    it('applies PostgreSQL WITH RECURSIVE server security predicate on count_only while keeping caller ExtraFilter unchanged and rejecting caller UNION ALL', async () => {
        const { provider, user } = makeFixture();
        const callerFilter = "Content LIKE '%probe%'";
        const scopedParams = AttachServerSecurityPredicate(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: callerFilter,
                ResultType: 'count_only',
            },
            PG_RECURSIVE_PREDICATE,
        );
        // Caller's ExtraFilter is untouched
        expect(scopedParams.ExtraFilter).toBe(callerFilter);

        const res = await provider.InternalRunView(scopedParams, user);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('WITH RECURSIVE "_sa_walk"'))).toBe(true);

        // Caller-supplied WITH RECURSIVE ... UNION ALL in ExtraFilter is STILL refused
        provider.ExecutedSQL = [];
        const badRes = await provider.InternalRunView(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: PG_RECURSIVE_PREDICATE,
                ResultType: 'count_only',
            },
            user,
        );
        expect(badRes.Success).toBe(false);
        expect(badRes.ErrorMessage).toMatch(/forbidden keywords/i);
        expect(provider.ExecutedSQL).toHaveLength(0);

        // JSON round-trip cannot forge or carry the Symbol predicate
        const wireCopy = JSON.parse(JSON.stringify(scopedParams)) as RunViewParams;
        expect(GetServerSecurityPredicates(wireCopy)).toEqual([]);
    });

    it('Finding 441: applies server security predicate on data query with keyset paging (AfterKey), coalesced count batch, aggregates, and buildWhereClauseForCacheCheck', async () => {
        const { provider, entity, user } = makeFixture();

        // 1. Data query with keyset paging (AfterKey)
        provider.ExecutedSQL = [];
        const pagedParams = AttachServerSecurityPredicate(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: "Content LIKE '%x%'",
                OrderBy: 'ID ASC',
                MaxRows: 10,
                AfterKey: CompositeKey.FromID('00000000-0000-4000-8000-000000000001'),
                ResultType: 'simple',
            },
            PG_RECURSIVE_PREDICATE,
        );
        const pagedRes = await provider.InternalRunView(pagedParams, user);
        expect(pagedRes.Success).toBe(true);
        expect(provider.ExecutedSQL.length).toBeGreaterThan(0);
        for (const sql of provider.ExecutedSQL) {
            expect(sql).toContain('WITH RECURSIVE "_sa_walk"');
        }

        // 2. Coalesced count batch (Finding 441 & 464: InternalRunViews with 2 count_only queries sharing
        //    IDENTICAL ExtraFilter and distinct server security predicates MUST coalesce into ONE UNION ALL
        //    statement preserving BOTH predicates without dropping or conflating either branch).
        provider.ExecutedSQL = [];
        const predA = `${PG_RECURSIVE_PREDICATE} AND "ArtifactID" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`;
        const predB = `${PG_RECURSIVE_PREDICATE} AND "ArtifactID" = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'`;
        const batch1 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'count_only' },
            predA,
        );
        const batch2 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'count_only' },
            predB,
        );
        const batchRes = await provider.InternalRunViews([batch1, batch2], user);
        expect(batchRes.every((r) => r.Success)).toBe(true);
        // Proves the coalesced count batch path actually executed ONE combined UNION ALL query
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0]).toContain('BatchIndex');
        expect(provider.ExecutedSQL[0]).toContain('UNION ALL');
        expect(provider.ExecutedSQL[0]).toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
        expect(provider.ExecutedSQL[0]).toContain('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

        // 2b. Concurrent single-flight coalescing with identical ExtraFilter and DIFFERENT security
        //     predicates MUST NOT coalesce into one SQL execution (each predicate gets its own query).
        provider.ExecutedSQL = [];
        const sf1 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'simple' },
            predA,
        );
        const sf2 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'simple' },
            predB,
        );
        const [sfRes1, sfRes2] = await Promise.all([
            provider.InternalRunView(sf1, user),
            provider.InternalRunView(sf2, user),
        ]);
        expect(sfRes1.Success).toBe(true);
        expect(sfRes2.Success).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'))).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'))).toBe(true);

        // 3. Aggregates
        provider.ExecutedSQL = [];
        const aggParams = AttachServerSecurityPredicate(
            {
                EntityName: 'MJ: Artifact Versions',
                ResultType: 'count_only',
                Aggregates: [{ expression: 'COUNT(*)', alias: 'cnt' }],
            },
            PG_RECURSIVE_PREDICATE,
        );
        const aggRes = await provider.InternalRunView(aggParams, user);
        expect(aggRes.Success).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('WITH RECURSIVE "_sa_walk"'))).toBe(true);

        // 4. buildWhereClauseForCacheCheck
        const cacheWhere = await provider.BuildCacheCheckWhere(aggParams, entity, user);
        expect(cacheWhere).toContain('WITH RECURSIVE "_sa_walk"');
    });

    it('Finding 439 & 441: two different server security predicates produce two different cache fingerprints AND disable runViewCacheEligible / shouldAutoCache', () => {
        const { provider } = makeFixture();
        const base: RunViewParams = { EntityName: 'MJ: Artifact Versions', ResultType: 'simple' };
        const p1 = AttachServerSecurityPredicate(base, `"ArtifactID" = '11111111-1111-4111-8111-111111111111'`);
        const p2 = AttachServerSecurityPredicate(base, `"ArtifactID" = '22222222-2222-4222-8222-222222222222'`);

        const fpBase = LocalCacheManager.Instance.GenerateRunViewFingerprint(base, 'conn-1');
        const fp1 = LocalCacheManager.Instance.GenerateRunViewFingerprint(p1, 'conn-1');
        const fp2 = LocalCacheManager.Instance.GenerateRunViewFingerprint(p2, 'conn-1');
        expect(fp1).not.toBe(fpBase);
        expect(fp2).not.toBe(fpBase);
        expect(fp1).not.toBe(fp2);
        expect(fp1).toContain('sec:');
        expect(fp2).toContain('sec:');

        // Finding 439: predicate-scoped reads are never cache-eligible or auto-cached
        expect(provider.CheckRunViewCacheEligible(p1)).toBe(false);
        expect(provider.CheckShouldAutoCache(p1)).toBe(false);
    });
});
