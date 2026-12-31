/**
 * Failing-first unit tests for MUST FIX 1 (hotfix-drift check on RefreshIfNeeded)
 * and Lower Priority (c) (recovery after a failed RLS runtime health verification).
 */
import { describe, it, expect, vi } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    DatabasePlatform,
    DatabaseProviderBase,
    DeleteSQLResult,
    EntityInfo,
    ProviderConfigDataBase,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { BuildRLSViewGraph, type RLSViewGraphRawData } from '../rlsViewGraph';

const TEST_SQL_DIALECT = new SQLServerDialect();

class RefreshProbeProvider extends GenericDatabaseProviderTestBase {
    override get PlatformKey(): DatabasePlatform { return 'sqlserver'; }
    override get Dialect(): SQLServerDialect { return TEST_SQL_DIALECT; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    public ExposeBindVerificationPool(pool: object): void {
        this.BindVerificationPool(pool);
    }

    public StampToReturn: string | null = 'stamp-v1';
    public GraphLoads = 0;
    public GraphLoadDelayMs = 0;
    public FailGraphLoad = false;
    public SharedGraphLoadCounter?: { count: number };
    public StampProbes = 0;
    public HealthChecks = 0;
    public LastHealthCheckBypassRole: string | undefined;
    public FailHealthCheck = false;
    public NeedsMetadataRefresh = false;

    private entities: EntityInfo[] = [];
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }

    protected override async LoadRLSCatalogStamp(): Promise<string | null> {
        this.StampProbes++;
        return this.StampToReturn;
    }

    protected override async LoadRLSViewGraph(): Promise<RLSViewGraphRawData | null> {
        this.GraphLoads++;
        if (this.SharedGraphLoadCounter) {
            this.SharedGraphLoadCounter.count++;
        }
        if (this.GraphLoadDelayMs > 0) {
            await new Promise(r => setTimeout(r, this.GraphLoadDelayMs));
        }
        if (this.FailGraphLoad) {
            throw new Error('simulated lock_timeout during graph load');
        }
        return {
            Platform: 'sqlserver',
            CatalogStamp: this.StampToReturn ?? 'stamp-v1',
            Edges: [
                { SrcSchema: '__mj', SrcObject: 'vwPublic', SrcType: 'V', RefSchema: '__mj', RefObject: 'Public', RefType: 'U' },
            ],
            Policies: [],
            Annotations: [],
        };
    }

    public async CallPrepareQueryCache(): Promise<void> {
        await this.PrepareQueryCache({ QueryID: 'q1' });
    }

    public override async CheckToSeeIfRefreshNeeded(): Promise<boolean> {
        return this.NeedsMetadataRefresh;
    }

    public override async VerifyRLSEnforcementRuntimeHealth(bypassRoleName?: string): Promise<never> {
        this.HealthChecks++;
        this.LastHealthCheckBypassRole = bypassRoleName;
        if (this.FailHealthCheck) {
            (this as unknown as { _verifiedRLSCatalogStamp: string | null })._verifiedRLSCatalogStamp = null;
            throw new Error('simulated DB hiccup during verification');
        }
        const preVerifyStamp = await this.LoadRLSCatalogStamp();
        const self = this as unknown as {
            _lastRLSEnforcementHealthReport: { Status: string } | null;
            _verifiedRLSCatalogStamp: string | null;
        };
        self._lastRLSEnforcementHealthReport = { Status: 'healthy' };
        self._verifiedRLSCatalogStamp = preVerifyStamp;
        return {} as never;
    }

    public ComputePostureKeyForTest(sql: string, user: UserInfo): string | undefined {
        const fakeQuery = {
            ExternalDataSourceID: null,
            QueryEntities: [],
        };
        return (this as unknown as {
            computeQueryRLSPostureKey(q: unknown, renderedSQL: string | undefined, u: UserInfo | undefined): string | undefined;
        }).computeQueryRLSPostureKey(fakeQuery, sql, user);
    }

    public SeedInitialGraph(stamp: string): void {
        const graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: stamp,
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwPublic', SrcType: 'V', RefSchema: '__mj', RefObject: 'Public', RefType: 'U' },
                ],
                Policies: [],
                Annotations: [],
            },
            this.entities
        );
        (this as unknown as { _rlsViewGraph: unknown })._rlsViewGraph = graph;
    }

    public async SimulateConfigRefresh(): Promise<void> {
        // Spy on DatabaseProviderBase.prototype.Config so GenericDatabaseProvider.Config's
        // post-super hook runs without hitting a real DB.
        const spy = vi.spyOn(DatabaseProviderBase.prototype, 'Config').mockResolvedValueOnce(true);
        try {
            await this.Config(new ProviderConfigDataBase({}, '__mj'));
        } finally {
            spy.mockRestore();
        }
    }
}

describe('MUST FIX 1: RefreshIfNeeded hotfix-drift probe & verification re-run', () => {
    it('probes catalog stamp when base RefreshIfNeeded reports no refresh needed (returns true)', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedInitialGraph('stamp-v1');
        provider.NeedsMetadataRefresh = false;
        provider.StampToReturn = 'stamp-v2';

        const ok = await provider.RefreshIfNeeded();
        expect(ok).toBe(true);
        // 1 probe in RefreshRLSViewGraphIfCatalogChanged + 1 pre-verify stamp capture in VerifyRLSEnforcementRuntimeHealth
        expect(provider.StampProbes).toBe(2);
        expect(provider.GraphLoads).toBe(1);
        expect(provider.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v2');
    });

    it('re-runs VerifyRLSEnforcementRuntimeHealth when catalog stamp moves on a hotfix', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedInitialGraph('stamp-v1');
        provider.StampToReturn = 'stamp-v2';

        const reloaded = await provider.RefreshRLSViewGraphIfCatalogChanged();
        expect(reloaded).toBe(true);
        expect(provider.GraphLoads).toBe(1);
        expect(provider.HealthChecks).toBe(1);
    });

    it('Lower Priority (c): still re-attempts VerifyRLSEnforcementRuntimeHealth on refresh after an earlier failure', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);

        // Simulate a first verification that failed and left _verifiedNativeOpsByEntityRef = null
        (provider as unknown as { _rlsHealthVerificationAttempted?: boolean })._rlsHealthVerificationAttempted = true;
        (provider as unknown as { _verifiedNativeOpsByEntityRef: unknown })._verifiedNativeOpsByEntityRef = null;

        await provider.SimulateConfigRefresh();
        expect(provider.HealthChecks).toBe(1);
    });

    it('preserves custom bypassRoleName across catalog-stamp and Config re-verifications', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedInitialGraph('stamp-v1');
        provider.StampToReturn = 'stamp-v2';

        // Simulate startup having recorded a custom bypass role name
        (provider as unknown as { _lastRLSBypassRoleName?: string })._lastRLSBypassRoleName = 'custom_rls_bypass_role';

        await provider.RefreshRLSViewGraphIfCatalogChanged();
        expect(provider.HealthChecks).toBe(1);
        expect(provider.LastHealthCheckBypassRole).toBe('custom_rls_bypass_role');
    });

    it('does not load RLS view graph eagerly in Config() and does not probe stamp when graph was never loaded', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);

        await provider.SimulateConfigRefresh();
        expect(provider.GraphLoads).toBe(0);
        expect(provider.GetRLSViewGraph()).toBeNull();

        await provider.RefreshIfNeeded();
        expect(provider.StampProbes).toBe(0);
    });

    it('shares one RLS view graph and single-flight load across concurrent per-request providers copied from a root provider', async () => {
        const counter = { count: 0 };
        const root = new RefreshProbeProvider();
        root.EnableRLSSessionStamping = true;
        root.SharedGraphLoadCounter = counter;
        root.GraphLoadDelayMs = 20;
        root.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);

        // Simulate 5 concurrent per-request providers built via CopyRLSSessionStampingConfigFrom(root)
        const requestProviders = Array.from({ length: 5 }, () => {
            const p = new RefreshProbeProvider();
            p.SharedGraphLoadCounter = counter;
            p.GraphLoadDelayMs = 20;
            p.SeedEntities(root.Entities);
            p.CopyRLSSessionStampingConfigFrom(root);
            return p;
        });

        await Promise.all(requestProviders.map(p => p.CallPrepareQueryCache()));

        // Exactly ONE load across all 5 concurrent requests, and root now holds the graph
        expect(counter.count).toBe(1);
        expect(root.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');

        // A 6th per-request provider created afterward reuses the shared graph with 0 loads
        const nextReq = new RefreshProbeProvider();
        nextReq.SharedGraphLoadCounter = counter;
        nextReq.SeedEntities(root.Entities);
        nextReq.CopyRLSSessionStampingConfigFrom(root);
        await nextReq.CallPrepareQueryCache();
        expect(counter.count).toBe(1);
        expect(nextReq.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');
    });

    it('backs off briefly after a failed RLS view graph load instead of retrying on every request', async () => {
        const counter = { count: 0 };
        const root = new RefreshProbeProvider();
        root.EnableRLSSessionStamping = true;
        root.SharedGraphLoadCounter = counter;
        root.FailGraphLoad = true;

        const req1 = new RefreshProbeProvider();
        req1.SharedGraphLoadCounter = counter;
        req1.FailGraphLoad = true;
        req1.CopyRLSSessionStampingConfigFrom(root);

        const req2 = new RefreshProbeProvider();
        req2.SharedGraphLoadCounter = counter;
        req2.FailGraphLoad = true;
        req2.CopyRLSSessionStampingConfigFrom(root);

        await req1.CallPrepareQueryCache();
        await req2.CallPrepareQueryCache();

        expect(counter.count).toBe(1);
        expect(root.GetRLSViewGraph()).toBeNull();
    });

    it('does not share RLS view graph state across providers bound to different physical pools', async () => {
        const rootCounter = { count: 0 };
        const roCounter = { count: 0 };
        const rwPool = { name: 'rw-pool' };
        const roPool = { name: 'ro-pool' };

        const root = new RefreshProbeProvider();
        root.EnableRLSSessionStamping = true;
        root.SharedGraphLoadCounter = rootCounter;
        root.ExposeBindVerificationPool(rwPool);

        const roProvider = new RefreshProbeProvider();
        roProvider.SharedGraphLoadCounter = roCounter;
        roProvider.ExposeBindVerificationPool(roPool);
        roProvider.CopyRLSSessionStampingConfigFrom(root);

        await root.CallPrepareQueryCache();
        await roProvider.CallPrepareQueryCache();

        expect(rootCounter.count).toBe(1);
        expect(roCounter.count).toBe(1);
    });

    it('Review Item 4: policy change between startup verification and first cached query fails closed until re-verified, and RefreshIfNeeded re-verifies even when graph is current', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);
        const user = new UserInfo(provider, { ID: 'u-1', Name: 'User A', Email: 'a@test.local', Type: 'User', UserRoles: [] });

        // Startup verification runs at stamp-v1 (graph not loaded yet)
        provider.StampToReturn = 'stamp-v1';
        await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(provider.HealthChecks).toBe(1);

        // Policy changes before the first cached query
        provider.StampToReturn = 'stamp-v2';
        await provider.CallPrepareQueryCache();
        expect(provider.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v2');

        // Stamp mismatch (verified at stamp-v1, graph at stamp-v2) → MUST fail closed to per-user (undefined)
        expect(provider.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toBeUndefined();

        // RefreshIfNeeded sees graph is already stamp-v2, but verification was at stamp-v1 → MUST re-verify
        provider.NeedsMetadataRefresh = false;
        await provider.RefreshIfNeeded();
        expect(provider.HealthChecks).toBe(2);
        // Once verified at stamp-v2, sharing resumes
        expect(provider.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toContain('stamp-v2');
    });

    it('Review Item 4: failed graph reload followed by policy change fails closed until re-verified, and open requests fail closed when root updates graph', async () => {
        const pool = { name: 'shared-pool' };
        const root = new RefreshProbeProvider();
        root.EnableRLSSessionStamping = true;
        root.ExposeBindVerificationPool(pool);
        root.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);
        const user = new UserInfo(root, { ID: 'u-1', Name: 'User A', Email: 'a@test.local', Type: 'User', UserRoles: [] });

        // Startup at stamp-v1: verify + load graph
        root.StampToReturn = 'stamp-v1';
        await root.VerifyRLSEnforcementRuntimeHealth();
        await root.CallPrepareQueryCache();
        expect(root.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toContain('stamp-v1');

        // Open request copies pool verification at stamp-v1
        const openReq = new RefreshProbeProvider();
        openReq.ExposeBindVerificationPool(pool);
        openReq.SeedEntities(root.Entities);
        openReq.CopyRLSSessionStampingConfigFrom(root);
        expect(openReq.ReusePoolVerificationFrom(root)).toBe(true);
        expect(openReq.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toContain('stamp-v1');

        // Case A: failed reload clears the graph (simulating PG 100ms lock timeout)
        root.FailGraphLoad = true;
        await root.RefreshRLSViewGraph();
        expect(root.GetRLSViewGraph()).toBeNull();
        expect(openReq.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toBeUndefined();

        // Policy changes to stamp-v2, then reload succeeds on root (before verification updates openReq)
        root.FailGraphLoad = false;
        root.StampToReturn = 'stamp-v2';
        await root.RefreshRLSViewGraph();
        expect(root.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v2');
        // Both root (not yet re-verified) and openReq (still carrying stamp-v1) MUST fail closed
        expect(root.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toBeUndefined();
        expect(openReq.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toBeUndefined();

        // Root re-verifies at stamp-v2: root resumes sharing, while openReq (copied at stamp-v1) stays fail-closed
        await root.VerifyRLSEnforcementRuntimeHealth();
        expect(root.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toContain('stamp-v2');
        expect(openReq.ComputePostureKeyForTest('SELECT ID FROM __mj.vwPublic', user)).toBeUndefined();
    });

    it('ignores an older RefreshRLSViewGraph load that finishes after a full metadata refresh', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);
        provider.StampToReturn = 'stamp-old';
        provider.GraphLoadDelayMs = 40;

        // Start a slow graph load
        const slowLoad = provider.RefreshRLSViewGraph();
        // While it is in flight, a full metadata refresh increments generation and clears the graph
        await new Promise(r => setTimeout(r, 10));
        await provider.Config(new ProviderConfigDataBase());
        await slowLoad;

        // The stale load must NOT have written stamp-old into the provider's graph
        expect(provider.GetRLSViewGraph()).toBeNull();
    });

    it('clears the previously loaded RLS view graph when a reload fails', async () => {
        const provider = new RefreshProbeProvider();
        provider.EnableRLSSessionStamping = true;
        provider.SeedEntities([
            new EntityInfo({ ID: 'e1', Name: 'MJ: Public', SchemaName: '__mj', BaseTable: 'Public', BaseView: 'vwPublic' }),
        ]);
        provider.SeedInitialGraph('stamp-v1');
        expect(provider.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');

        provider.FailGraphLoad = true;
        const result = await provider.RefreshRLSViewGraph();
        expect(result).toBeNull();
        expect(provider.GetRLSViewGraph()).toBeNull();
    });

    it('retries loading the RLS view graph once the 10-second failure back-off window expires', async () => {
        const counter = { count: 0 };
        const root = new RefreshProbeProvider();
        root.EnableRLSSessionStamping = true;
        root.SharedGraphLoadCounter = counter;
        root.FailGraphLoad = true;

        let nowMs = 1_000_000;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
        try {
            // First attempt fails and arms the 10s back-off
            await root.CallPrepareQueryCache();
            expect(counter.count).toBe(1);
            expect(root.GetRLSViewGraph()).toBeNull();

            // Within back-off window (5s later): skipped
            nowMs += 5_000;
            root.FailGraphLoad = false;
            await root.CallPrepareQueryCache();
            expect(counter.count).toBe(1);
            expect(root.GetRLSViewGraph()).toBeNull();

            // After back-off expires (>10s later): retries and succeeds
            nowMs += 6_000;
            await root.CallPrepareQueryCache();
            expect(counter.count).toBe(2);
            expect(root.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('resets the RLS view graph when a provider switches to a different physical pool without clearing the original root', async () => {
        const poolA = { name: 'pool-a' };
        const poolB = { name: 'pool-b' };

        const root = new RefreshProbeProvider();
        root.EnableRLSSessionStamping = true;
        root.ExposeBindVerificationPool(poolA);
        await root.CallPrepareQueryCache();
        expect(root.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');

        const child = new RefreshProbeProvider();
        child.ExposeBindVerificationPool(poolA);
        child.CopyRLSSessionStampingConfigFrom(root);
        expect(child.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');

        // Switching child to poolB must clear child's graph while leaving root's graph intact
        child.ExposeBindVerificationPool(poolB);
        expect(child.GetRLSViewGraph()).toBeNull();
        expect(root.GetRLSViewGraph()?.CatalogStamp).toBe('stamp-v1');
    });
});
