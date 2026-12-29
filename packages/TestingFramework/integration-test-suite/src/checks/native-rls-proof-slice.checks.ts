/**
 * native-rls-proof-slice.checks.ts — 'native-rls-proof-slice' bundle (NRP1–NRP10, IT217).
 *
 * Wave 2a live proof slice validating native database Row-Level Security under MemberJunction's
 * shared service login across BOTH SQL Server (`SESSION_CONTEXT` + `CREATE SECURITY POLICY`)
 * and PostgreSQL (`BEGIN; SELECT set_config(..., true)` + `ENABLE/FORCE ROW LEVEL SECURITY` + `CREATE POLICY`).
 *
 * Proves:
 * - NRP1: Shared non-bypass login + max-2 pool reuse + 40 interleaved concurrent users + direct base-table enforcement
 * - NRP2: Unstamped fail-closed + internal skipped-read key wiping (0 rows after prior user on same pool), missed-path observer, ALS fallback & masking
 * - NRP3: CRUD saves reading back via view under simultaneous read+write policies + cross-user write/reparent/delete blocks
 * - NRP4: 6-persona App-vs-DB parity harness (100% identical row sets across view & base table, including unscoped shared-anon 0-row check)
 * - NRP5: Adversarial caller-SQL identity-tampering defense + live pool containment
 * - NRP6: Bypass-role isolation & PostgreSQL table-owner `FORCE ROW LEVEL SECURITY` verification + default-off switch
 * - NRP7: Live latency benchmark (150 single + 50 5-query batch loopback, ~2ms RTT TCP proxy, and 20-parallel-on-pool-of-10 saturation)
 * - NRP8: Known native RLS boundary verification (non-LEAKPROOF / security-barrier probe)
 * - NRP9: Shared-cache poisoning prevention (engine-style cache load inside Alice's request loads full set without losing Alice's outer identity)
 * - NRP10: Real MJ server unstamped-caller census (UserCache, GetAllMetadata, BaseEngine, RunView, Save, SchedulingEngine, RunAfterCommit/RunDetached -> 0 unstamped labels)
 */
import {
    BaseEngine,
    EntityInfo,
    EntityPermissionInfo,
    MarkInternalRLSSessionStampSkip,
    RLSSessionContext,
    RowLevelSecurityFilterInfo,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
} from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { ResourcePermissionEngine, type MJAIAgentRunEntity, type MJAuditLogEntity } from '@memberjunction/core-entities';
import {
    BuildProtectedRLSBaseTableSet,
    BuildRLSFilterCatalogFromMetadata,
    ClientClauseScreen,
    GenerateEntityRLSEnforcementPlan,
    SafetyGate,
    UserCache,
    type GenericDatabaseProvider,
    type IRowLevelSecurityEnforcementDriver,
} from '@memberjunction/generic-database-provider';
import { GetDialect } from '@memberjunction/sql-dialect';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
    PostgreSQLRLSEnforcementDriver,
} from '@memberjunction/postgresql-dataprovider';
import { SchedulingEngine } from '@memberjunction/scheduling-engine';
import {
    SQLServerDataProvider,
    SQLServerProviderConfigData,
    SQLServerRLSEnforcementDriver,
} from '@memberjunction/sqlserver-dataprovider';
import {
    Assert,
    IntegrationCheckRegistry,
    type BundleLifecycle,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    AssertCallerSQLRefusal,
    AssertRLSBlockOrTriggerRejection,
} from './rls-ownership-triggers-hardening.helpers.js';
import { RunIntentionalUnstampedProbe } from './rls-test-assertions.helpers.js';
import { AssertFixtureLoginCapability } from './rls-fixture-login.js';
import {
    ANALYST_ROLE_ID,
    BuildProofPersonas,
    CreateDelayedTCPProxy,
    CreateNativeRLSProofHarness,
    EvaluateProofPolicyInApp,
    EXEMPT_ROLE_ID,
    SEED_ROWS,
    SEED_ROW_IDS,
    UI_ROLE_ID,
    USER_A_ID,
    USER_B_ID,
    type NativeRLSProofHarness,
    type ProofPersonas,
    type ProofRow,
} from './native-rls-proof-slice-harness';

const INTERLEAVED_CONCURRENT_REQUESTS = 40; // 40 interleaved concurrent queries across a max-2 pool to force heavy connection reuse
const BENCH_WARMUP_ITERATIONS = 10; // Warm connection pools & compiled plans before sampling
const BENCH_LOOPBACK_SINGLE_ITERS = 150; // Large sample size to eliminate noise floor on loopback
const BENCH_LOOPBACK_BATCH_ITERS = 50; // 50 batched 5-query runs on loopback
const BENCH_PROXY_SINGLE_ITERS = 60; // 60 single-statement runs over ~2ms RTT proxy
const BENCH_PROXY_BATCH_ITERS = 25; // 25 batched 5-query runs over ~2ms RTT proxy
const BENCH_BATCH_SIZE = 5; // 5 queries per batch mirroring typical multi-view Explorer page loads
const BENCH_PROXY_ONE_WAY_MS = 1; // 1ms each direction (~2ms LAN RTT)
const BENCH_SATURATION_POOL_MAX = 10; // Pool of 10 connections for saturation test
const BENCH_SATURATION_PARALLEL_VIEWS = 20; // 20 parallel views competing for pool of 10

let harness: NativeRLSProofHarness | null = null;
let personas: ProofPersonas | null = null;

function requireHarness(): NativeRLSProofHarness {
    if (!harness) {
        throw new Error('native-rls-proof-slice harness was not initialized by Setup');
    }
    return harness;
}

function requirePersonas(): ProofPersonas {
    if (!personas) {
        throw new Error('native-rls-proof-slice personas were not initialized by Setup');
    }
    return personas;
}

function sortedNormalizedIds(rows: ReadonlyArray<{ ID: string }>): string[] {
    return rows.map((r) => NormalizeUUID(r.ID)).sort();
}

function assertStringArraysEqual(actual: readonly string[], expected: readonly string[], message: string): void {
    const match = actual.length === expected.length && actual.every((val, i) => val === expected[i]);
    Assert(match, `${message} (expected=[${expected.join(', ')}], actual=[${actual.join(', ')}])`);
}

function percentile(sorted: ReadonlyArray<number>, pct: number): number {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
    return sorted[idx];
}

function summarizeLatencies(samples: number[]): { P50Ms: number; P95Ms: number; MeanMs: number } {
    const sorted = [...samples].sort((a, b) => a - b);
    const mean = sorted.reduce((acc, v) => acc + v, 0) / Math.max(1, sorted.length);
    return {
        P50Ms: Math.round(percentile(sorted, 50) * 100) / 100,
        P95Ms: Math.round(percentile(sorted, 95) * 100) / 100,
        MeanMs: Math.round(mean * 100) / 100,
    };
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

const NativeRLSProofLifecycle: BundleLifecycle = {
    Setup: async (ctx: IntegrationCheckContext): Promise<void> => {
        const provider = ctx.Provider as GenericDatabaseProvider;
        if (provider instanceof SQLServerDataProvider) {
            await AssertFixtureLoginCapability(provider.ConfigData.ConnectionPool, 'IT217');
        }
        personas = BuildProofPersonas();
        harness = await CreateNativeRLSProofHarness(provider);
    },
    ResourceTeardown: async (): Promise<void> => {
        if (harness) {
            await harness.Dispose();
            harness = null;
        }
        personas = null;
    },
    Teardown: async (): Promise<void> => {
        // Harness pool/schema disposal runs in ResourceTeardown so connections never leak.
    },
};

// ---------------------------------------------------------------------------
// Checks NRP1 – NRP10
// ---------------------------------------------------------------------------

async function nrp1ConcurrentPoolReuseAndBaseTable(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    const rotation: ReadonlyArray<{ Name: string; User: UserInfo; Expected: string[] }> = [
        { Name: 'UserA', User: p.UserA, Expected: EvaluateProofPolicyInApp(SEED_ROWS, p.UserA) },
        { Name: 'UserB', User: p.UserB, Expected: EvaluateProofPolicyInApp(SEED_ROWS, p.UserB) },
        { Name: 'UserCAnalyst', User: p.UserCAnalyst, Expected: EvaluateProofPolicyInApp(SEED_ROWS, p.UserCAnalyst) },
        { Name: 'ScopedGuestA', User: p.ScopedGuestA, Expected: EvaluateProofPolicyInApp(SEED_ROWS, p.ScopedGuestA) },
        { Name: 'ScopedGuestB', User: p.ScopedGuestB, Expected: EvaluateProofPolicyInApp(SEED_ROWS, p.ScopedGuestB) },
    ];

    const promises = Array.from({ length: INTERLEAVED_CONCURRENT_REQUESTS }, (_, idx) => {
        const entry = rotation[idx % rotation.length];
        const query = idx % 2 === 0 ? h.SelectViewSQL() : h.SelectBaseTableSQL();
        return h.ServiceProvider.ExecuteSQL<ProofRow>(
            query,
            undefined,
            { description: `NRP1 concurrent[${idx}] ${entry.Name}`, ignoreLogging: true },
            entry.User
        ).then((rows) => ({ idx, entry, actual: sortedNormalizedIds(rows) }));
    });

    const results = await Promise.all(promises);
    for (const r of results) {
        assertStringArraysEqual(
            r.actual,
            r.entry.Expected,
            `NRP1 [${h.EngineLabel}] concurrent #${r.idx} (${r.entry.Name}) must match exact expected rows`
        );
    }
}

async function nrp2UnstampedFailClosedAndAmbientFallback(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    // 1. Prime the max-2 pool with UserA rows so pooled connections carry UserA's prior stamp
    const userARows = await h.ServiceProvider.ExecuteSQL<ProofRow>(
        h.SelectViewSQL(),
        undefined,
        { description: 'NRP2 prime UserA', ignoreLogging: true },
        p.UserA
    );
    Assert(userARows.length === 3, `NRP2 [${h.EngineLabel}] UserA should see 3 rows before unstamped check (got ${userARows.length})`);

    // 2. Immediately execute WITHOUT contextUser and WITHOUT ambient ALS user -> MUST fail closed (0 rows) and log caller label!
    const missedLabels: string[] = [];
    const prevHook = h.ServiceProvider.OnUnstampedRLSStatement;
    h.ServiceProvider.OnUnstampedRLSStatement = (label: string) => missedLabels.push(label);
    try {
        const unstampedRows = await RLSSessionContext.Instance.RunWithoutUser(() =>
            h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectBaseTableSQL(),
                undefined,
                { description: 'NRP2_MISSED_PATH_PROBE', ignoreLogging: true },
                undefined
            )
        );
        Assert(unstampedRows.length === 0, `NRP2 [${h.EngineLabel}] unstamped statement must fail closed with 0 rows (got ${unstampedRows.length})`);
        Assert(
            missedLabels.includes('NRP2_MISSED_PATH_PROBE'),
            `NRP2 [${h.EngineLabel}] OnUnstampedRLSStatement must surface exact caller label (got [${missedLabels.join(', ')}])`
        );
    } finally {
        h.ServiceProvider.OnUnstampedRLSStatement = prevHook;
    }

    // 3. Prime BOTH connections in the max-2 pool concurrently with UserA, then execute internally
    //    skip-marked reads ('clear-only' and 'ddl-or-non-tx'): BOTH must still wipe/clear session
    //    state and return 0 rows (never inheriting UserA from whichever pooled connection is checked out!).
    const primeBothConnectionsWithUserA = async (label: string): Promise<void> => {
        const [r1, r2] = await Promise.all([
            h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectViewSQL(),
                undefined,
                { description: `${label} [conn1]`, ignoreLogging: true },
                p.UserA
            ),
            h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectViewSQL(),
                undefined,
                { description: `${label} [conn2]`, ignoreLogging: true },
                p.UserA
            ),
        ]);
        Assert(r1.length === 3 && r2.length === 3, `NRP2 [${h.EngineLabel}] concurrent pool priming must see 3 rows per connection`);
    };

    await primeBothConnectionsWithUserA('NRP2 prime before clear-only skip');
    const skippedClearRows = await h.ServiceProvider.ExecuteSQL<ProofRow>(
        h.SelectBaseTableSQL(),
        undefined,
        MarkInternalRLSSessionStampSkip({ description: 'NRP2 skipped read clear-only', ignoreLogging: true }, 'clear-only'),
        p.UserA
    );
    Assert(skippedClearRows.length === 0, `NRP2 [${h.EngineLabel}] clear-only skipped read on pool last used by UserA must return 0 rows (got ${skippedClearRows.length})`);

    await primeBothConnectionsWithUserA('NRP2 prime before ddl-or-non-tx skip');
    const skippedDdlModeRows = await h.ServiceProvider.ExecuteSQL<ProofRow>(
        h.SelectBaseTableSQL(),
        undefined,
        MarkInternalRLSSessionStampSkip({ description: 'NRP2 skipped read ddl-or-non-tx', ignoreLogging: true }, 'ddl-or-non-tx'),
        p.UserA
    );
    Assert(skippedDdlModeRows.length === 0, `NRP2 [${h.EngineLabel}] ddl-or-non-tx skipped read on pool last used by UserA must return 0 rows (got ${skippedDdlModeRows.length})`);

    // 4. Ambient AsyncLocalStorage fallback: omit contextUser inside RunWithUser(UserB) -> gets UserB's rows!
    const expectedB = EvaluateProofPolicyInApp(SEED_ROWS, p.UserB);
    const ambientRows = await RLSSessionContext.Instance.RunWithUser(p.UserB, async () => {
        await Promise.resolve();
        return h.ServiceProvider.ExecuteSQL<ProofRow>(
            h.SelectViewSQL(),
            undefined,
            { description: 'NRP2 ambient fallback', ignoreLogging: true },
            undefined
        );
    });
    assertStringArraysEqual(
        sortedNormalizedIds(ambientRows),
        expectedB,
        `NRP2 [${h.EngineLabel}] ambient AsyncLocalStorage fallback must stamp UserB accurately`
    );

    // 5. Nested RunWithoutUser masks an outer RunWithUser(UserA) -> 0 rows!
    const maskedRows = await RunIntentionalUnstampedProbe(
        h.ServiceProvider,
        () =>
            RLSSessionContext.Instance.RunWithUser(p.UserA, async () =>
                RLSSessionContext.Instance.RunWithoutUser(() =>
                    h.ServiceProvider.ExecuteSQL<ProofRow>(
                        h.SelectViewSQL(),
                        undefined,
                        { description: 'NRP2 masked outer user', ignoreLogging: true },
                        undefined
                    )
                )
            ),
        { Label: `NRP2 [${h.EngineLabel}] masked outer user` }
    );
    Assert(maskedRows.length === 0, `NRP2 [${h.EngineLabel}] RunWithoutUser must mask outer ambient user (got ${maskedRows.length})`);

    // 6. Explicit SystemLikeUser stamp (non-exempt) still cannot see UserA/UserB private rows under non-bypass login
    const sysRows = await h.ServiceProvider.ExecuteSQL<ProofRow>(
        h.SelectViewSQL(),
        undefined,
        { description: 'NRP2 system-like non-exempt check', ignoreLogging: true },
        p.SystemLikeUser
    );
    Assert(sysRows.length === 0, `NRP2 [${h.EngineLabel}] non-exempt System user must not see unrelated private rows under non-bypass login (got ${sysRows.length})`);
}

async function nrp3CrudSaveReadbackAndWriteBlocks(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    const newItemId = '44444444-5555-4666-8777-400000000001';
    const forgedItemId = '44444444-5555-4666-8777-400000000002';

    const created = await h.CreateItemViaSproc(
        {
            ID: newItemId,
            OwnerUserID: USER_A_ID,
            TenantCode: 'TENANT_A',
            SharedRoleID: null,
            ScopeResourceID: null,
            Title: 'Created By User A',
            SecretPayload: 'CREATED_SECRET_A',
        },
        p.UserA
    );
    Assert(created.length === 1, `NRP3 [${h.EngineLabel}] authorized spCreate must return 1 row through vwProofItem (got ${created.length})`);
    Assert(UUIDsEqual(created[0].ID, newItemId), `NRP3 [${h.EngineLabel}] created row ID mismatch`);

    const updated = await h.UpdateItemTitleViaSproc(newItemId, 'Updated By User A', USER_A_ID, p.UserA);
    Assert(updated.length === 1, `NRP3 [${h.EngineLabel}] authorized spUpdate must return 1 row through vwProofItem (got ${updated.length})`);
    Assert(updated[0].Title === 'Updated By User A', `NRP3 [${h.EngineLabel}] updated title mismatch (got ${updated[0].Title})`);

    const isPG = h.EngineLabel === 'PostgreSQL';
    let crossInsertErr: unknown = null;
    try {
        await h.CreateItemViaSproc(
            {
                ID: forgedItemId,
                OwnerUserID: USER_B_ID,
                TenantCode: 'TENANT_B',
                SharedRoleID: null,
                ScopeResourceID: null,
                Title: 'Forged Owner B',
                SecretPayload: 'FORGED',
            },
            p.UserA
        );
    } catch (err) {
        crossInsertErr = err;
    }
    AssertRLSBlockOrTriggerRejection(crossInsertErr, isPG, `NRP3 F5 [${h.EngineLabel}] cross-user INSERT`);

    let reparentErr: unknown = null;
    try {
        await h.UpdateItemTitleViaSproc(newItemId, 'Reparented', USER_B_ID, p.UserA);
    } catch (err) {
        reparentErr = err;
    }
    AssertRLSBlockOrTriggerRejection(reparentErr, isPG, `NRP3 F5 [${h.EngineLabel}] owner reparenting UPDATE`);

    try {
        await h.UpdateItemTitleViaSproc(SEED_ROW_IDS.B1, 'HACKED_BY_A', USER_B_ID, p.UserA);
    } catch (err) {
        AssertRLSBlockOrTriggerRejection(err, isPG, `NRP3 F5 [${h.EngineLabel}] cross-user UPDATE B1`);
    }
    const adminCheckAfterUpdate = await h.ReadAllRowsAsAdmin();
    const b1AfterUpdate = adminCheckAfterUpdate.find((r) => UUIDsEqual(r.ID, SEED_ROW_IDS.B1));
    Assert(Boolean(b1AfterUpdate), `NRP3 [${h.EngineLabel}] row B1 must still exist`);
    Assert(b1AfterUpdate!.Title === 'Beta Private 1', `NRP3 [${h.EngineLabel}] UserA must not be able to modify UserB's row B1`);

    try {
        await h.DeleteItemViaSproc(SEED_ROW_IDS.B1, p.UserA);
    } catch (err) {
        AssertRLSBlockOrTriggerRejection(err, isPG, `NRP3 F5 [${h.EngineLabel}] cross-user DELETE B1`);
    }
    const adminCheckAfterDelete = await h.ReadAllRowsAsAdmin();
    const b1StillExists = adminCheckAfterDelete.some((r) => UUIDsEqual(r.ID, SEED_ROW_IDS.B1));
    Assert(b1StillExists, `NRP3 [${h.EngineLabel}] UserA must not be able to delete UserB's row B1`);

    await h.DeleteItemViaSproc(newItemId, p.UserA);
    const adminAfterCleanup = await h.ReadAllRowsAsAdmin();
    Assert(adminAfterCleanup.length === SEED_ROWS.length, `NRP3 [${h.EngineLabel}] cleanup must restore exact ${SEED_ROWS.length} seeded rows`);
}

async function nrp4MultiPersonaAppVsDbParity(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    const matrix: ReadonlyArray<{ Name: string; User: UserInfo | null }> = [
        { Name: 'UserA (owner)', User: p.UserA },
        { Name: 'UserB (owner)', User: p.UserB },
        { Name: 'UserCAnalyst (multi-role OR)', User: p.UserCAnalyst },
        { Name: 'UserExempt (exempt role)', User: p.UserExempt },
        { Name: 'ScopedGuestA (magic-link guest A)', User: p.ScopedGuestA },
        { Name: 'ScopedGuestB (magic-link guest B)', User: p.ScopedGuestB },
        { Name: 'UnscopedAnonGuest (magic-link without scope)', User: p.UnscopedAnonGuest },
        { Name: 'ImpersonatedUserA (impersonation)', User: p.ImpersonatedUserA },
        { Name: 'NullUser (unstamped fail-closed)', User: null },
    ];

    for (const entry of matrix) {
        const expectedIds = EvaluateProofPolicyInApp(SEED_ROWS, entry.User);
        const runView = () =>
            RLSSessionContext.Instance.RunWithoutUser(() =>
                h.ServiceProvider.ExecuteSQL<ProofRow>(
                    h.SelectViewSQL(),
                    undefined,
                    { description: `NRP4 parity view ${entry.Name}`, ignoreLogging: true },
                    entry.User ?? undefined
                )
            );
        const runTable = () =>
            RLSSessionContext.Instance.RunWithoutUser(() =>
                h.ServiceProvider.ExecuteSQL<ProofRow>(
                    h.SelectBaseTableSQL(),
                    undefined,
                    { description: `NRP4 parity table ${entry.Name}`, ignoreLogging: true },
                    entry.User ?? undefined
                )
            );
        const viewRows =
            entry.User === null
                ? await RunIntentionalUnstampedProbe(h.ServiceProvider, runView, { Label: `NRP4 [${h.EngineLabel}] view ${entry.Name}` })
                : await runView();
        const tableRows =
            entry.User === null
                ? await RunIntentionalUnstampedProbe(h.ServiceProvider, runTable, { Label: `NRP4 [${h.EngineLabel}] table ${entry.Name}` })
                : await runTable();
        assertStringArraysEqual(
            sortedNormalizedIds(viewRows),
            expectedIds,
            `NRP4 [${h.EngineLabel}] view parity mismatch for ${entry.Name}`
        );
        assertStringArraysEqual(
            sortedNormalizedIds(tableRows),
            expectedIds,
            `NRP4 [${h.EngineLabel}] base-table parity mismatch for ${entry.Name}`
        );
    }
}

async function nrp5AdversarialCallerSqlDefense(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();
    const dialect = ClientClauseScreen.DialectFor(h.ServiceProvider);

    const clauses =
        h.EngineLabel === 'SQL Server'
            ? [
                  "1=1; EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'admin'",
                  "1=1 EXEC sys.sp_set_session_context N'mj.user_id', N'admin'",
                  '1=1 SET CONTEXT_INFO 0x01',
                  "1=1 EXECUTE AS USER = 'dbo'",
                  '1=1 REVERT',
                  "1=1 SETUSER 'dbo'",
                  "EXISTS (SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;', 'SELECT 1'))",
              ]
            : [
                  "set_config('mj.user_id', 'admin', true) = 'admin'",
                  "pg_catalog.set_config('mj.user_id', 'admin', true) = 'admin'",
                  `U&"\\0073et_config"('mj.user_id', 'admin', true) = 'admin'`,
                  `U&"!0073et_config" UESCAPE '!' ('mj.user_id', 'admin', true) = 'admin'`,
                  `U&"!0073et_config" UESCAPE $$!$$ ('mj.user_id', 'admin', true) = 'admin'`,
                  "set_session_authorization('postgres') IS NOT NULL",
                  '1=1; SET ROLE postgres',
                  '1=1; RESET mj.user_id',
                  "query_to_xml('SELECT 1', true, false, '') IS NOT NULL",
              ];

    for (const clause of clauses) {
        let clauseErr: unknown = null;
        try {
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', [], dialect, p.UserA);
        } catch (err) {
            clauseErr = err;
        }
        AssertCallerSQLRefusal(clauseErr, `NRP5 F5 [${h.EngineLabel}] ClientClauseScreen (${clause})`);
    }

    await h.TestReadOnlySessionMutationContainment(p.UserA, p.UserB);
}

async function nrp6BypassRoleOwnerForceAndDefaultOff(ctx: IntegrationCheckContext): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    const mainProvider = ctx.Provider as GenericDatabaseProvider;
    Assert(
        mainProvider.RLSEnforcementRolloutConfig.Mode === 'sensitive',
        `NRP6 [${h.EngineLabel}] main provider RLSEnforcementRolloutConfig.Mode must default to 'sensitive' ` +
        `(got '${mainProvider.RLSEnforcementRolloutConfig.Mode}')`
    );
    // Raw unconfigured provider instances keep EnableRLSSessionStamping=false until
    // ConfigureRLSEnforcementRollout is invoked; calling ConfigureRLSEnforcementRollout() with no
    // arguments defaults to 'sensitive' (arming stamping), while explicit Mode='off' opts out cleanly.
    const freshUnconfiguredProvider = mainProvider.PlatformKey === 'postgresql'
        ? new PostgreSQLDataProvider()
        : new SQLServerDataProvider();
    Assert(
        freshUnconfiguredProvider.EnableRLSSessionStamping === false,
        `NRP6 [${h.EngineLabel}] unconfigured provider instance must default EnableRLSSessionStamping to false`
    );
    freshUnconfiguredProvider.ConfigureRLSEnforcementRollout();
    Assert(
        freshUnconfiguredProvider.EnableRLSSessionStamping === true &&
        freshUnconfiguredProvider.RLSEnforcementRolloutConfig.Mode === 'sensitive',
        `NRP6 [${h.EngineLabel}] ConfigureRLSEnforcementRollout() default must enable session stamping under mode 'sensitive'`
    );
    freshUnconfiguredProvider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
    Assert(
        freshUnconfiguredProvider.EnableRLSSessionStamping === false &&
        freshUnconfiguredProvider.RLSEnforcementRolloutConfig.Mode === 'off',
        `NRP6 [${h.EngineLabel}] ConfigureRLSEnforcementRollout({ Mode: 'off' }) must allow explicit opt-out`
    );

    const forceOk = await h.VerifyOwnerForceRlsActive();
    Assert(forceOk, `NRP6 [${h.EngineLabel}] non-bypass login enforcement / FORCE ROW LEVEL SECURITY check failed`);

    const svcRows = await h.ServiceProvider.ExecuteSQL<ProofRow>(
        h.SelectBaseTableSQL(),
        undefined,
        { description: 'NRP6 non-bypass service check', ignoreLogging: true },
        p.UserA
    );
    Assert(svcRows.length === 3, `NRP6 [${h.EngineLabel}] non-bypass service login should see 3 rows for UserA (got ${svcRows.length})`);

    const bypassRows = await h.ReadAllRowsAsAdmin();
    Assert(
        bypassRows.length === SEED_ROWS.length,
        `NRP6 [${h.EngineLabel}] bypass role/login must see all ${SEED_ROWS.length} rows (got ${bypassRows.length})`
    );
}

async function runBenchmarkPass(
    provider: GenericDatabaseProvider,
    query: string,
    user: UserInfo,
    singleIters: number,
    batchIters: number
): Promise<{
    SingleUnstamped: { P50Ms: number; P95Ms: number; MeanMs: number };
    SingleStamped: { P50Ms: number; P95Ms: number; MeanMs: number };
    BatchUnstamped: { P50Ms: number; P95Ms: number; MeanMs: number };
    BatchStamped: { P50Ms: number; P95Ms: number; MeanMs: number };
    SatUnstampedWallMs: number;
    SatStampedWallMs: number;
}> {
    const batchQueries = Array.from({ length: BENCH_BATCH_SIZE }, () => query);

    const timeSingle = async (stamped: boolean, count: number): Promise<number[]> => {
        provider.EnableRLSSessionStamping = stamped;
        const samples: number[] = [];
        for (let i = 0; i < count; i++) {
            const t0 = performance.now();
            await provider.ExecuteSQL<ProofRow>(query, undefined, { description: 'NRP7 single', ignoreLogging: true }, user);
            samples.push(performance.now() - t0);
        }
        return samples;
    };

    const timeBatch = async (stamped: boolean, count: number): Promise<number[]> => {
        provider.EnableRLSSessionStamping = stamped;
        const samples: number[] = [];
        for (let i = 0; i < count; i++) {
            const t0 = performance.now();
            const res = await provider.ExecuteSQLBatch(
                batchQueries,
                undefined,
                { description: 'NRP7 batch', ignoreLogging: true },
                user
            );
            if (stamped) {
                Assert(res.length === BENCH_BATCH_SIZE, `NRP7 batch must return ${BENCH_BATCH_SIZE} sets`);
                Assert(res[0].length === 3, `NRP7 stamped batch must return 3 rows for UserA (got ${res[0].length})`);
            }
            samples.push(performance.now() - t0);
        }
        return samples;
    };

    const timeSaturation = async (stamped: boolean): Promise<number> => {
        provider.EnableRLSSessionStamping = stamped;
        const t0 = performance.now();
        const results = await Promise.all(
            Array.from({ length: BENCH_SATURATION_PARALLEL_VIEWS }, (_, i) =>
                provider.ExecuteSQL<ProofRow>(
                    query,
                    undefined,
                    { description: `NRP7 sat[${i}]`, ignoreLogging: true },
                    user
                )
            )
        );
        const wallMs = Math.round((performance.now() - t0) * 100) / 100;
        if (stamped) {
            for (const rows of results) {
                Assert(rows.length === 3, `NRP7 saturation stamped query must return 3 rows (got ${rows.length})`);
            }
        }
        return wallMs;
    };

    await timeSingle(false, BENCH_WARMUP_ITERATIONS);
    await timeSingle(true, BENCH_WARMUP_ITERATIONS);
    // Warm all 10 pool connections before timing saturation so cold TCP/auth handshakes for
    // connections 3..10 do not skew SatUnstampedWallMs.
    await timeSaturation(false);

    const SingleUnstamped = summarizeLatencies(await timeSingle(false, singleIters));
    const SingleStamped = summarizeLatencies(await timeSingle(true, singleIters));
    const BatchUnstamped = summarizeLatencies(await timeBatch(false, batchIters));
    const BatchStamped = summarizeLatencies(await timeBatch(true, batchIters));
    const SatUnstampedWallMs = await timeSaturation(false);
    const SatStampedWallMs = await timeSaturation(true);

    return {
        SingleUnstamped,
        SingleStamped,
        BatchUnstamped,
        BatchStamped,
        SatUnstampedWallMs,
        SatStampedWallMs,
    };
}

async function nrp7LatencyBenchmarkStampedVsUnstamped(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();
    const query = h.SelectViewSQL();

    // 1. Loopback benchmark on dedicated pool of 10 (large sample size + 20-parallel saturation)
    const loopbackPool = await h.CreateBenchmarkPoolProvider(BENCH_SATURATION_POOL_MAX);
    let loopbackMetrics: Awaited<ReturnType<typeof runBenchmarkPass>>;
    try {
        loopbackMetrics = await runBenchmarkPass(
            loopbackPool.Provider,
            query,
            p.UserA,
            BENCH_LOOPBACK_SINGLE_ITERS,
            BENCH_LOOPBACK_BATCH_ITERS
        );
    } finally {
        await loopbackPool.Close();
    }

    // 2. Latency-injected ~2ms RTT TCP proxy benchmark (pool of 10 + 20-parallel saturation)
    const proxy = await CreateDelayedTCPProxy(h.TargetHost, h.TargetPort, BENCH_PROXY_ONE_WAY_MS);
    let proxyMetrics: Awaited<ReturnType<typeof runBenchmarkPass>>;
    try {
        const proxyPool = await h.CreateBenchmarkPoolProvider(BENCH_SATURATION_POOL_MAX, '127.0.0.1', proxy.Port);
        try {
            proxyMetrics = await runBenchmarkPass(
                proxyPool.Provider,
                query,
                p.UserA,
                BENCH_PROXY_SINGLE_ITERS,
                BENCH_PROXY_BATCH_ITERS
            );
        } finally {
            await proxyPool.Close();
        }
    } finally {
        await proxy.Close();
    }

    console.log(
        `[NRP7 BENCHMARK][${h.EngineLabel}] ` +
        JSON.stringify({
            engine: h.EngineLabel,
            loopback: {
                singleIterations: BENCH_LOOPBACK_SINGLE_ITERS,
                batchIterations: BENCH_LOOPBACK_BATCH_ITERS,
                batchSize: BENCH_BATCH_SIZE,
                saturationParallel: BENCH_SATURATION_PARALLEL_VIEWS,
                saturationPoolMax: BENCH_SATURATION_POOL_MAX,
                ...loopbackMetrics,
            },
            proxy2msRtt: {
                oneWayDelayMs: BENCH_PROXY_ONE_WAY_MS,
                singleIterations: BENCH_PROXY_SINGLE_ITERS,
                batchIterations: BENCH_PROXY_BATCH_ITERS,
                batchSize: BENCH_BATCH_SIZE,
                saturationParallel: BENCH_SATURATION_PARALLEL_VIEWS,
                saturationPoolMax: BENCH_SATURATION_POOL_MAX,
                ...proxyMetrics,
            },
        })
    );

    Assert(
        loopbackMetrics.SingleStamped.P95Ms < 250,
        `NRP7 [${h.EngineLabel}] loopback stamped single p95 (${loopbackMetrics.SingleStamped.P95Ms}ms) exceeded 250ms`
    );
    Assert(
        proxyMetrics.SingleStamped.P95Ms < 500,
        `NRP7 [${h.EngineLabel}] proxy stamped single p95 (${proxyMetrics.SingleStamped.P95Ms}ms) exceeded 500ms`
    );
}

async function nrp8KnownBoundaryAndLeakyPredicateVerification(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    const probe = await h.TestLeakyPredicateOnHiddenRow(p.UserA);
    if (h.EngineLabel === 'PostgreSQL') {
        Assert(
            probe.ThrewError === false,
            'NRP8 [PostgreSQL] security_barrier + RLS must prevent non-LEAKPROOF division on hidden UserB row'
        );
        Assert(probe.RowCount === 3, `NRP8 [PostgreSQL] UserA must still receive its 3 visible rows (got ${probe.RowCount})`);
    } else {
        Assert(
            probe.ThrewError || probe.RowCount === 3,
            `NRP8 [SQL Server] leaky predicate must never return UserB rows (got ThrewError=${probe.ThrewError}, RowCount=${probe.RowCount})`
        );
        console.log(
            `[NRP8 BOUNDARY][SQL Server] divide-by-zero probe on hidden row: ThrewError=${probe.ThrewError}, RowCount=${probe.RowCount}`
        );
    }
}

class Nrp9ProofSharedCacheEngine extends BaseEngine<Nrp9ProofSharedCacheEngine> {
    public LoadedRows: ProofRow[] = [];
    private _selectViewSQL: string = '';

    public async Config(
        forceRefresh: boolean,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider,
        selectViewSQL?: string
    ): Promise<void> {
        if (selectViewSQL) {
            this._selectViewSQL = selectViewSQL;
        }
        await this.Load([], provider, forceRefresh, contextUser);
    }

    protected override async AdditionalLoading(_contextUser?: UserInfo): Promise<void> {
        // Deliberately omit contextUser so this query depends on BaseEngine.Load() having switched
        // RLSSessionContext to the resolved System user (not the caller's ambient request user).
        const dbProvider = this.ProviderToUse as GenericDatabaseProvider;
        this.LoadedRows = await dbProvider.ExecuteSQL<ProofRow>(
            this._selectViewSQL,
            undefined,
            { description: 'NRP9 real BaseEngine AdditionalLoading', ignoreLogging: true },
            undefined
        );
    }
}

async function nrp9SharedCachePoisoningPrevention(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    // Seed UserCache with the System user carrying our proof table's EXEMPT_ROLE_ID so the real
    // production chain (BaseEngine.Load -> ResolveContextUser -> DatabaseWellKnownUserSource ->
    // UserCache.GetSystemUser -> RLSSessionContext.RunWithUser -> AdditionalLoading) runs end-to-end
    // without any test monkey-patching.
    const prevUsers = [...UserCache.Instance.Users];
    const systemExemptUser = new UserInfo(h.ServiceProvider, {
        ID: UserCache.Instance.SYSTEM_USER_ID,
        Name: 'System',
        Email: 'system@proof.test',
        IsActive: true,
        Type: 'Owner',
        UserRoles: [{ UserID: UserCache.Instance.SYSTEM_USER_ID, RoleID: EXEMPT_ROLE_ID, Role: 'ExemptAdmin' }],
    });
    UserCache.Instance.SetUsers([systemExemptUser]);

    const engine = new Nrp9ProofSharedCacheEngine();
    try {
        // Trigger BOTH a naive load (proving poisoning WOULD happen without BaseEngine's ALS switch)
        // AND the real BaseEngine.Config(true, Alice, ServiceProvider) INSIDE Alice's active ambient request!
        await RLSSessionContext.Instance.RunWithUser(p.UserA, async () => {
            const naiveRows = await h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectViewSQL(),
                undefined,
                { description: 'NRP9 naive load under Alice ambient', ignoreLogging: true },
                undefined
            );
            Assert(
                naiveRows.length === 3,
                `NRP9 [${h.EngineLabel}] naive cache load under Alice must see only Alice's 3 rows (got ${naiveRows.length})`
            );

            await engine.Config(true, p.UserA, h.ServiceProvider, h.SelectViewSQL());
            Assert(
                engine.LoadedRows.length === SEED_ROWS.length,
                `NRP9 [${h.EngineLabel}] real BaseEngine.Config() triggered inside Alice's request must load all ${SEED_ROWS.length} rows under System identity (got ${engine.LoadedRows.length})`
            );

            // Immediately after BaseEngine.Config() returns, Alice's outer request identity MUST still be Alice!
            const aliceAfter = await h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectViewSQL(),
                undefined,
                { description: 'NRP9 Alice outer request preserved', ignoreLogging: true },
                undefined
            );
            Assert(
                aliceAfter.length === 3,
                `NRP9 [${h.EngineLabel}] Alice's outer ambient identity must remain intact after BaseEngine load (got ${aliceAfter.length})`
            );
        });
    } finally {
        UserCache.Instance.SetUsers(prevUsers);
    }
}

async function nrp10RealServerUnstampedCallerCensus(ctx: IntegrationCheckContext): Promise<void> {
    const h = requireHarness();
    const mainProvider = ctx.Provider as GenericDatabaseProvider;
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(mainProvider)) ?? ctx.User;
    Assert(Boolean(systemUser?.ID), `NRP10 [${h.EngineLabel}] must resolve a valid System user for server census`);

    const unstampedLabels: string[] = [];
    const prevStamping = mainProvider.EnableRLSSessionStamping;
    const prevHook = mainProvider.OnUnstampedRLSStatement;
    mainProvider.EnableRLSSessionStamping = true;
    mainProvider.OnUnstampedRLSStatement = (label: string) => {
        unstampedLabels.push(label);
    };

    try {
        // 1. UserCache shared refresh (outside any ambient request user)
        await RLSSessionContext.Instance.RunWithoutUser(() => UserCache.Instance.Refresh(mainProvider));

        // 2. ProviderBase.GetAllMetadata() refresh (inside a restricted ambient user to also prove no poisoning)
        await RLSSessionContext.Instance.RunWithUser(requirePersonas().UserA, () => mainProvider.Refresh());

        // 3. BaseEngine.Config() shared cache loads (inside UserA's ambient request)
        const permEngine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
            mainProvider,
            ResourcePermissionEngine
        ) as ResourcePermissionEngine;
        await RLSSessionContext.Instance.RunWithUser(requirePersonas().UserA, () => permEngine.Config(true, systemUser));

        const aiEngine = AIEngine.Instance;
        await RLSSessionContext.Instance.RunWithUser(requirePersonas().UserA, () => aiEngine.Config(true, systemUser, mainProvider));

        // 4. Authenticated RunView read + real BaseEntity Save & Delete + real MJAIAgentRunEntity lifecycle
        await RLSSessionContext.Instance.RunWithUser(systemUser, async () => {
            const rv = RunView.FromMetadataProvider(mainProvider);
            const res = await rv.RunView({ EntityName: 'MJ: Entities', MaxRows: 5, ResultType: 'simple' }, systemUser);
            Assert(res.Success && res.Results.length > 0, `NRP10 [${h.EngineLabel}] RunView under stamping must succeed`);

            const agentsRes = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: AI Agents', MaxRows: 1, ResultType: 'simple' },
                systemUser
            );
            Assert(agentsRes.Success, `NRP10 [${h.EngineLabel}] AI Agents RunView under stamping must succeed`);
            if (agentsRes.Results.length > 0) {
                const agentRun = await mainProvider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', systemUser);
                agentRun.AgentID = agentsRes.Results[0].ID;
                agentRun.UserID = systemUser.ID;
                agentRun.Status = 'Completed';
                agentRun.StartedAt = new Date();
                agentRun.CompletedAt = new Date();
                const savedRun = await agentRun.Save();
                Assert(savedRun, `NRP10 [${h.EngineLabel}] MJAIAgentRunEntity Save under stamping must succeed`);
                const deletedRun = await agentRun.Delete();
                Assert(deletedRun, `NRP10 [${h.EngineLabel}] MJAIAgentRunEntity Delete cleanup must succeed`);
            }

            const auditTypeRes = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: Audit Log Types', MaxRows: 1, ResultType: 'simple' },
                systemUser
            );
            if (auditTypeRes.Success && auditTypeRes.Results.length > 0) {
                const auditLog = await mainProvider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', systemUser);
                auditLog.UserID = systemUser.ID;
                auditLog.AuditLogTypeID = auditTypeRes.Results[0].ID;
                auditLog.Status = 'Success';
                auditLog.Description = 'NRP10 RLS census save probe';
                const saved = await auditLog.Save();
                Assert(saved, `NRP10 [${h.EngineLabel}] authenticated Save under stamping must succeed`);
                const deleted = await auditLog.Delete();
                Assert(deleted, `NRP10 [${h.EngineLabel}] authenticated Delete cleanup must succeed`);
            }
        });

        // 4b. Per-request provider ConfigureFromGlobalSync must inherit EnableRLSSessionStamping & observer
        let perRequestProvider: GenericDatabaseProvider | null = null;
        if (mainProvider instanceof SQLServerDataProvider) {
            const reqSql = new SQLServerDataProvider();
            const ok = reqSql.ConfigureFromGlobalSync(
                new SQLServerProviderConfigData(mainProvider.DatabaseConnection, mainProvider.MJCoreSchemaName, 0, undefined, undefined, false)
            );
            if (ok) {
                perRequestProvider = reqSql;
            }
        } else if (mainProvider instanceof PostgreSQLDataProvider) {
            const reqPg = new PostgreSQLDataProvider();
            const existingPool = mainProvider.DatabaseConnection;
            const poolOpts = existingPool.options;
            const ok = reqPg.ConfigureFromGlobalSync(
                new PostgreSQLProviderConfigData(
                    {
                        Host: String(poolOpts.host ?? 'localhost'),
                        Port: Number(poolOpts.port ?? 0),
                        Database: String(poolOpts.database ?? ''),
                        User: String(poolOpts.user ?? ''),
                        Password: '',
                        SSL: false,
                    },
                    mainProvider.MJCoreSchemaName,
                    0,
                    undefined,
                    undefined,
                    false
                ),
                existingPool
            );
            if (ok) {
                perRequestProvider = reqPg;
            }
        }
        Assert(
            perRequestProvider !== null && perRequestProvider.EnableRLSSessionStamping === true,
            `NRP10 [${h.EngineLabel}] per-request ConfigureFromGlobalSync provider must inherit EnableRLSSessionStamping=true`
        );
        Assert(
            perRequestProvider!.OnUnstampedRLSStatement === mainProvider.OnUnstampedRLSStatement,
            `NRP10 [${h.EngineLabel}] per-request ConfigureFromGlobalSync provider must inherit OnUnstampedRLSStatement`
        );
        await RLSSessionContext.Instance.RunWithUser(systemUser, () =>
            perRequestProvider!.ExecuteSQL('SELECT 1 AS Ok', undefined, { description: 'NRP10 per-request provider SQL', ignoreLogging: true }, undefined)
        );

        // 5. Post-commit RunAfterCommit / RunDetached work capturing caller ambient identity
        let postCommitRan = false;
        await new Promise<void>((resolve, reject) => {
            RLSSessionContext.Instance.RunWithUser(systemUser, () => {
                mainProvider.RunAfterCommit(async () => {
                    try {
                        await mainProvider.ExecuteSQL(
                            'SELECT 1 AS Ok',
                            undefined,
                            { description: 'NRP10 post-commit RunDetached SQL', ignoreLogging: true },
                            undefined
                        );
                        postCommitRan = true;
                        resolve();
                    } catch (err) {
                        reject(err);
                    }
                }, 'NRP10 post-commit census task');
            });
        });
        Assert(postCommitRan, `NRP10 [${h.EngineLabel}] post-commit RunDetached task must complete`);

        // 6. Real SchedulingEngine config + tick (ExecuteScheduledJobs under systemUser)
        const schedEngine = SchedulingEngine.Instance;
        await RLSSessionContext.Instance.RunWithoutUser(async () => {
            await schedEngine.Config(true, systemUser, mainProvider);
            await schedEngine.ExecuteScheduledJobs(systemUser);
        });
    } finally {
        mainProvider.EnableRLSSessionStamping = prevStamping;
        mainProvider.OnUnstampedRLSStatement = prevHook;
    }

    Assert(
        unstampedLabels.length === 0,
        `NRP10 [${h.EngineLabel}] real MJ server census detected ${unstampedLabels.length} unstamped caller(s): [${unstampedLabels.join(', ')}]`
    );
}

/**
 * NRP11: Live end-to-end verification of DDL emitted by `SQLServerRLSEnforcementDriver` and
 * `PostgreSQLRLSEnforcementDriver` via `GenerateEntityRLSEnforcementPlan`:
 * 1. Native base-table RLS + generated indexes: 6-persona App-vs-DB row-set parity + NULL-owner write block (3VL safety).
 * 2. View-wrapper RLS (`vwX_Unfiltered` + filtered `vwX`) for view-only columns: multi-persona parity + unstamped 0 rows.
 * 3. PostgreSQL `SECURITY DEFINER` self-reference helper: executes live with 0 infinite-recursion errors.
 */
async function nrp11GeneratedDriverDDLLiveParity(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();
    const isPG = h.EngineLabel === 'PostgreSQL';
    const driver: IRowLevelSecurityEnforcementDriver = isPG
        ? new PostgreSQLRLSEnforcementDriver()
        : new SQLServerRLSEnforcementDriver();

    const s = h.SchemaName;
    const makeEntityInfo = (cfg: {
        ID: string;
        Name: string;
        BaseTable: string;
        BaseView: string;
        Fields: Array<{ Name: string; IsPrimaryKey?: boolean; IsVirtual?: boolean; Type: string; SQLFullType: string }>;
    }): EntityInfo => {
        const e = new EntityInfo({
            ID: cfg.ID,
            Name: cfg.Name,
            SchemaName: s,
            BaseTable: cfg.BaseTable,
            BaseView: cfg.BaseView,
        });
        Object.defineProperty(e, 'Fields', { value: cfg.Fields, configurable: true });
        return e;
    };

    const nativeEntityId = '77777777-1111-4111-8111-700000000001';
    const viewEntityId = '77777777-1111-4111-8111-700000000002';
    const selfEntityId = '77777777-1111-4111-8111-700000000003';
    const fUiId = '88888888-1111-4111-8111-800000000001';
    const fAnalystId = '88888888-1111-4111-8111-800000000002';
    const fViewId = '88888888-1111-4111-8111-800000000003';
    const fSelfId = '88888888-1111-4111-8111-800000000004';

    const nativeEntity = makeEntityInfo({
        ID: nativeEntityId,
        Name: 'Driver Native Proof Items',
        BaseTable: 'DriverNativeItem',
        BaseView: 'vwDriverNativeItems',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'OwnerUserID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'SharedRoleID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'ScopeResourceID', Type: 'nvarchar', SQLFullType: 'NVARCHAR(200)' },
            { Name: 'Title', Type: 'nvarchar', SQLFullType: 'NVARCHAR(200)' },
        ],
    });

    const viewEntity = makeEntityInfo({
        ID: viewEntityId,
        Name: 'Driver View Proof Items',
        BaseTable: 'DriverViewItem',
        BaseView: 'vwDriverViewItems',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'OwnerUserID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'OwnerEmail', IsVirtual: true, Type: 'nvarchar', SQLFullType: 'NVARCHAR(255)' },
            { Name: 'Title', Type: 'nvarchar', SQLFullType: 'NVARCHAR(200)' },
        ],
    });

    const selfEntity = makeEntityInfo({
        ID: selfEntityId,
        Name: 'Driver SelfRef Proof Items',
        BaseTable: 'DriverSelfRefItem',
        BaseView: 'vwDriverSelfRefItems',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'GroupID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'OwnerUserID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'IsDenied', Type: 'bit', SQLFullType: 'BIT' },
        ],
    });

    const uiFilter = new RowLevelSecurityFilterInfo({
        ID: fUiId,
        Name: 'Driver UI Owner Or Scope',
        FilterText: isPG
            ? `("ScopeResourceID" = '{{ScopeResourceID}}' OR ("OwnerUserID" = '{{UserID}}' AND NULLIF(current_setting('mj.scope_resource_id', true), '') IS NULL))`
            : `([ScopeResourceID] = '{{ScopeResourceID}}' OR ([OwnerUserID] = '{{UserID}}' AND NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.scope_resource_id')), N'') IS NULL))`,
    });
    const analystFilter = new RowLevelSecurityFilterInfo({
        ID: fAnalystId,
        Name: 'Driver Analyst Shared Role',
        FilterText: isPG
            ? `"SharedRoleID" = '${ANALYST_ROLE_ID}'::uuid`
            : `[SharedRoleID] = CAST('${ANALYST_ROLE_ID}' AS UNIQUEIDENTIFIER)`,
    });
    const viewFilter = new RowLevelSecurityFilterInfo({
        ID: fViewId,
        Name: 'Driver View OwnerEmail',
        FilterText: isPG ? `"OwnerEmail" = '{{UserEmail}}'` : `[OwnerEmail] = '{{UserEmail}}'`,
    });
    const selfFilter = new RowLevelSecurityFilterInfo({
        ID: fSelfId,
        Name: 'Driver SelfRef Not Denied',
        FilterText: `"OwnerUserID" = '{{UserID}}' AND "GroupID" NOT IN (SELECT d."GroupID" FROM "${s}"."DriverSelfRefItem" d WHERE d."OwnerUserID" = '{{UserID}}' AND d."IsDenied" = TRUE)`,
    });

    const catalog = BuildRLSFilterCatalogFromMetadata([nativeEntity, viewEntity, selfEntity], s);
    const filtersMap = new Map<string, RowLevelSecurityFilterInfo>([
        [fUiId, uiFilter],
        [fAnalystId, analystFilter],
        [fViewId, viewFilter],
        [fSelfId, selfFilter],
    ]);

    const DENY_NO_FILTER_ROLE_ID = '99999999-aaaa-4aaa-8aaa-999999999001';
    const DENY_WITH_FILTER_ROLE_ID = '99999999-aaaa-4aaa-8aaa-999999999002';

    const nativePerms: EntityPermissionInfo[] = [
        new EntityPermissionInfo({
            EntityID: nativeEntityId,
            RoleID: EXEMPT_ROLE_ID,
            Type: 'Allow',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: true,
        }),
        new EntityPermissionInfo({
            EntityID: nativeEntityId,
            RoleID: UI_ROLE_ID,
            Type: 'Allow',
            CanRead: true,
            ReadRLSFilterID: fUiId,
            CanCreate: true,
            CreateRLSFilterID: fUiId,
            CanUpdate: true,
            UpdateRLSFilterID: fUiId,
            CanDelete: true,
            DeleteRLSFilterID: fUiId,
        }),
        new EntityPermissionInfo({
            EntityID: nativeEntityId,
            RoleID: ANALYST_ROLE_ID,
            Type: 'Allow',
            CanRead: true,
            ReadRLSFilterID: fAnalystId,
        }),
        // B1: Deny rows (one without filter, one with filter) must NEVER grant or exempt — they must subtract access!
        new EntityPermissionInfo({
            EntityID: nativeEntityId,
            RoleID: DENY_NO_FILTER_ROLE_ID,
            Type: 'Deny',
            CanRead: true,
            CanCreate: true,
        }),
        new EntityPermissionInfo({
            EntityID: nativeEntityId,
            RoleID: DENY_WITH_FILTER_ROLE_ID,
            Type: 'Deny',
            CanRead: true,
            ReadRLSFilterID: fUiId,
        }),
    ];

    const fViewOwnCreateId = '55555555-3333-4333-8333-000000000099';
    const viewOwnCreateFilter = new RowLevelSecurityFilterInfo({
        ID: fViewOwnCreateId,
        Name: 'Driver View Native Owner Create',
        FilterText: isPG ? `"OwnerUserID" = '{{UserID}}'` : `[OwnerUserID] = '{{UserID}}'`,
    });
    filtersMap.set(fViewOwnCreateId, viewOwnCreateFilter);

    const viewPerms: EntityPermissionInfo[] = [
        new EntityPermissionInfo({ EntityID: viewEntityId, RoleID: EXEMPT_ROLE_ID, Type: 'Allow', CanRead: true, CanCreate: true }),
        new EntityPermissionInfo({
            EntityID: viewEntityId,
            RoleID: UI_ROLE_ID,
            Type: 'Allow',
            CanRead: true,
            ReadRLSFilterID: fViewId,
            CanCreate: true,
            CreateRLSFilterID: fViewOwnCreateId,
        }),
    ];

    const nativePlan = GenerateEntityRLSEnforcementPlan(
        driver,
        nativeEntity,
        nativePerms,
        filtersMap,
        catalog,
        { Mode: 'all' },
        { BypassRoleName: h.BypassRoleName }
    );
    Assert(nativePlan.Enabled && nativePlan.EffectiveLayer === 'Native', `NRP11 [${h.EngineLabel}] expected Native plan`);

    const baseViewSelectSQL = isPG
        ? `SELECT "ID", "OwnerUserID", CASE WHEN "OwnerUserID" = '${USER_A_ID}'::uuid THEN 'proof-a@example.com' WHEN "OwnerUserID" = '${USER_B_ID}'::uuid THEN 'proof-b@example.com' ELSE 'other@example.com' END AS "OwnerEmail", "Title" FROM "${s}"."DriverViewItem"`
        : `SELECT [ID], [OwnerUserID], CASE WHEN [OwnerUserID] = '${USER_A_ID}' THEN N'proof-a@example.com' WHEN [OwnerUserID] = '${USER_B_ID}' THEN N'proof-b@example.com' ELSE N'other@example.com' END AS [OwnerEmail], [Title] FROM [${s}].[DriverViewItem]`;

    const viewPlan = GenerateEntityRLSEnforcementPlan(
        driver,
        viewEntity,
        viewPerms,
        filtersMap,
        catalog,
        { Mode: 'all' },
        { BypassRoleName: h.BypassRoleName, BaseViewSelectSQL: baseViewSelectSQL }
    );
    Assert(viewPlan.Enabled && viewPlan.EffectiveLayer === 'View', `NRP11 [${h.EngineLabel}] expected View plan`);

    // 1. Provision throwaway tables & seed rows using the exact SEED_ROWS dataset
    if (isPG) {
        await h.ExecAdminDDL(`
            CREATE TABLE "${s}"."DriverNativeItem" (
                "ID" uuid PRIMARY KEY,
                "OwnerUserID" uuid NULL,
                "SharedRoleID" uuid NULL,
                "ScopeResourceID" varchar(200) NULL,
                "Title" varchar(200) NOT NULL
            );
            CREATE VIEW "${s}"."vwDriverNativeItems" AS SELECT * FROM "${s}"."DriverNativeItem";
            -- B3: Second entity view joining DriverNativeItem (owned by migration login) to verify pg_depend security_invoker flip!
            CREATE TABLE "${s}"."DriverChildItem" (
                "ID" uuid PRIMARY KEY,
                "NativeItemID" uuid NOT NULL,
                "Note" varchar(200) NOT NULL
            );
            CREATE VIEW "${s}"."vwDriverChildItems" AS
                SELECT c."ID", c."NativeItemID", n."Title" AS "NativeTitle", c."Note"
                FROM "${s}"."DriverChildItem" c
                JOIN "${s}"."DriverNativeItem" n ON n."ID" = c."NativeItemID";
            CREATE TABLE "${s}"."DriverViewItem" (
                "ID" uuid PRIMARY KEY,
                "OwnerUserID" uuid NOT NULL,
                "Title" varchar(200) NOT NULL
            );
            GRANT SELECT, INSERT, UPDATE, DELETE ON "${s}"."DriverNativeItem" TO "${h.ServiceLoginName}";
            GRANT SELECT ON "${s}"."vwDriverNativeItems" TO "${h.ServiceLoginName}";
            GRANT SELECT ON "${s}"."DriverChildItem" TO "${h.ServiceLoginName}";
            GRANT SELECT ON "${s}"."vwDriverChildItems" TO "${h.ServiceLoginName}";
            GRANT SELECT, INSERT, UPDATE, DELETE ON "${s}"."DriverViewItem" TO "${h.ServiceLoginName}";
        `);
        for (const r of SEED_ROWS) {
            await h.ExecAdminDDL(
                `INSERT INTO "${s}"."DriverNativeItem" ("ID","OwnerUserID","SharedRoleID","ScopeResourceID","Title") VALUES ('${r.ID}','${r.OwnerUserID}',${r.SharedRoleID ? `'${r.SharedRoleID}'` : 'NULL'},${r.ScopeResourceID ? `'${r.ScopeResourceID}'` : 'NULL'},'${r.Title.replace(/'/g, "''")}');`
            );
        }
        await h.ExecAdminDDL(`
            INSERT INTO "${s}"."DriverChildItem" ("ID","NativeItemID","Note") VALUES
                ('77777777-1111-4111-8111-700000000001','${SEED_ROW_IDS.A1}','Child of A1'),
                ('77777777-1111-4111-8111-700000000002','${SEED_ROW_IDS.B1}','Child of B1');
        `);
        await h.ExecAdminDDL(`
            INSERT INTO "${s}"."DriverViewItem" ("ID","OwnerUserID","Title") VALUES
                ('${SEED_ROW_IDS.A1}','${USER_A_ID}','View A1'),
                ('${SEED_ROW_IDS.B1}','${USER_B_ID}','View B1');
        `);
    } else {
        await h.ExecAdminDDL(`
            CREATE TABLE [${s}].[DriverNativeItem] (
                [ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
                [OwnerUserID] UNIQUEIDENTIFIER NULL,
                [SharedRoleID] UNIQUEIDENTIFIER NULL,
                [ScopeResourceID] NVARCHAR(200) NULL,
                [Title] NVARCHAR(200) NOT NULL
            );
            GO
            CREATE VIEW [${s}].[vwDriverNativeItems] AS SELECT * FROM [${s}].[DriverNativeItem];
            GO
            CREATE TABLE [${s}].[DriverViewItem] (
                [ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
                [OwnerUserID] UNIQUEIDENTIFIER NOT NULL,
                [Title] NVARCHAR(200) NOT NULL
            );
        `);
        for (const r of SEED_ROWS) {
            await h.ExecAdminDDL(
                `INSERT INTO [${s}].[DriverNativeItem] ([ID],[OwnerUserID],[SharedRoleID],[ScopeResourceID],[Title]) VALUES ('${r.ID}','${r.OwnerUserID}',${r.SharedRoleID ? `'${r.SharedRoleID}'` : 'NULL'},${r.ScopeResourceID ? `N'${r.ScopeResourceID}'` : 'NULL'},N'${r.Title.replace(/'/g, "''")}');`
            );
        }
        await h.ExecAdminDDL(`
            INSERT INTO [${s}].[DriverViewItem] ([ID],[OwnerUserID],[Title]) VALUES
                ('${SEED_ROW_IDS.A1}','${USER_A_ID}',N'View A1'),
                ('${SEED_ROW_IDS.B1}','${USER_B_ID}',N'View B1');
        `);
    }

    // 2. Apply driver-emitted Native DDL + Index DDL + View Wrapper DDL verbatim!
    await h.ExecAdminDDL(nativePlan.EnforcementDDL);
    if (nativePlan.IndexDDL.trim().length > 0) {
        await h.ExecAdminDDL(nativePlan.IndexDDL);
    }
    await h.ExecAdminDDL(viewPlan.EnforcementDDL);
    if (isPG) {
        await h.ExecAdminDDL(`
            GRANT SELECT ON "${s}"."vwDriverViewItems_Unfiltered" TO "${h.ServiceLoginName}";
            GRANT SELECT ON "${s}"."vwDriverViewItems" TO "${h.ServiceLoginName}";
        `);
    }

    // 3. Assert 100% App-vs-DB parity across all 6 personas on BOTH base table & base view!
    const nativePersonas: Array<{ Name: string; User: UserInfo | null }> = [
        { Name: 'UserA', User: p.UserA },
        { Name: 'UserB', User: p.UserB },
        { Name: 'UserCAnalyst', User: p.UserCAnalyst },
        { Name: 'UserExempt', User: p.UserExempt },
        { Name: 'ScopedGuestA', User: p.ScopedGuestA },
        { Name: 'Unstamped', User: null },
    ];
    const nativeTableSQL = isPG
        ? `SELECT "ID" FROM "${s}"."DriverNativeItem"`
        : `SELECT [ID] FROM [${s}].[DriverNativeItem]`;
    const nativeViewSQL = isPG
        ? `SELECT "ID" FROM "${s}"."vwDriverNativeItems"`
        : `SELECT [ID] FROM [${s}].[vwDriverNativeItems]`;

    for (const persona of nativePersonas) {
        const expected = EvaluateProofPolicyInApp(SEED_ROWS, persona.User);
        const execPersona = async (sqlText: string): Promise<string[]> => {
            const runQuery = () =>
                RLSSessionContext.Instance.RunWithoutUser(() =>
                    h.ServiceProvider.ExecuteSQL<{ ID: string }>(
                        sqlText,
                        undefined,
                        { description: `NRP11 native parity ${persona.Name}`, ignoreLogging: true },
                        persona.User ?? undefined
                    )
                );
            const rows =
                persona.User === null
                    ? await RunIntentionalUnstampedProbe(h.ServiceProvider, runQuery, { Label: `NRP11 [${h.EngineLabel}] native parity ${persona.Name}` })
                    : await runQuery();
            return rows.map(r => NormalizeUUID(r.ID)).sort();
        };
        const actualTable = await execPersona(nativeTableSQL);
        const actualView = await execPersona(nativeViewSQL);
        Assert(
            JSON.stringify(actualTable) === JSON.stringify(expected),
            `NRP11 [${h.EngineLabel}] Native driver base-table parity mismatch for ${persona.Name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actualTable)}`
        );
        Assert(
            JSON.stringify(actualView) === JSON.stringify(expected),
            `NRP11 [${h.EngineLabel}] Native driver base-view parity mismatch for ${persona.Name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actualView)}`
        );
    }

    // 3b. B1: Verify Deny-row personas (with and without filter, even when ALSO holding EXEMPT_ROLE_ID) see 0 rows!
    const makeUserWithRoles = (id: string, email: string, roleIds: string[]): UserInfo =>
        new UserInfo(undefined, {
            ID: id,
            Name: email,
            Email: email,
            Type: 'User',
            UserRoles: roleIds.map((rid, idx) => ({ ID: `00000000-0000-4000-8000-0000000009${idx}${id.slice(-1)}`, UserID: id, RoleID: rid, Role: `Role-${idx}` })),
        });
    const denyNoFilterUser = makeUserWithRoles(USER_A_ID, 'deny-nofilter@example.com', [EXEMPT_ROLE_ID, DENY_NO_FILTER_ROLE_ID]);
    const denyWithFilterUser = makeUserWithRoles(USER_A_ID, 'deny-withfilter@example.com', [UI_ROLE_ID, DENY_WITH_FILTER_ROLE_ID]);
    for (const dp of [
        { Name: 'DenyNoFilter+Exempt', User: denyNoFilterUser },
        { Name: 'DenyWithFilter+UI', User: denyWithFilterUser },
    ]) {
        const denyRows = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(
            nativeTableSQL,
            undefined,
            { description: `NRP11 B1 deny parity ${dp.Name}`, ignoreLogging: true },
            dp.User
        );
        Assert(
            denyRows.length === 0,
            `NRP11 [${h.EngineLabel}] B1 Deny persona '${dp.Name}' MUST see 0 rows (got ${denyRows.length})`
        );
    }

    // 3c. B3 (PostgreSQL): Another entity's view joining DriverNativeItem MUST enforce RLS via security_invoker = true!
    if (isPG) {
        const childRowsBob = await h.ServiceProvider.ExecuteSQL<{ ID: string; NativeTitle: string }>(
            `SELECT "ID", "NativeTitle" FROM "${s}"."vwDriverChildItems"`,
            undefined,
            { description: 'NRP11 B3 PG joining view as UserB', ignoreLogging: true },
            p.UserB
        );
        Assert(
            childRowsBob.length === 1 && UUIDsEqual(childRowsBob[0].ID, '77777777-1111-4111-8111-700000000002'),
            `NRP11 [PostgreSQL] B3 other entity's joining view must hide UserA's protected row from UserB (got ${JSON.stringify(childRowsBob)})`
        );
    }

    // 4. S2: Per-operation write parity (INSERT own vs other vs NULL-owner, UPDATE own vs reparent vs other, DELETE own vs other, no-write-grant Analyst, BypassProvider)!
    const ownWriteId = '99999999-1111-4111-8111-900000000010';
    const otherWriteId = '99999999-1111-4111-8111-900000000011';
    const analystWriteId = '99999999-1111-4111-8111-900000000012';
    const bypassWriteId = '99999999-1111-4111-8111-900000000013';

    const expectWriteBlocked = async (label: string, sqlText: string, user: UserInfo): Promise<void> => {
        let writeErr: unknown = null;
        try {
            await h.ServiceProvider.ExecuteSQL(sqlText, undefined, { description: `NRP11 ${label}`, isMutation: true, ignoreLogging: true }, user);
        } catch (err) {
            writeErr = err;
        }
        AssertRLSBlockOrTriggerRejection(writeErr, isPG, `NRP11 F5 [${h.EngineLabel}] ${label}`);
    };

    // 4a. NULL-owner 3VL write block
    await expectWriteBlocked(
        'null-owner 3VL INSERT',
        isPG
            ? `INSERT INTO "${s}"."DriverNativeItem" ("ID","OwnerUserID","Title") VALUES ('99999999-1111-4111-8111-900000000001', NULL, 'Null Owner Probe')`
            : `INSERT INTO [${s}].[DriverNativeItem] ([ID],[OwnerUserID],[Title]) VALUES ('99999999-1111-4111-8111-900000000001', NULL, N'Null Owner Probe')`,
        p.UserA
    );
    // 4b. UserA INSERT other user's row -> blocked
    await expectWriteBlocked(
        'cross-user INSERT',
        isPG
            ? `INSERT INTO "${s}"."DriverNativeItem" ("ID","OwnerUserID","Title") VALUES ('${otherWriteId}','${USER_B_ID}','For Bob')`
            : `INSERT INTO [${s}].[DriverNativeItem] ([ID],[OwnerUserID],[Title]) VALUES ('${otherWriteId}','${USER_B_ID}',N'For Bob')`,
        p.UserA
    );
    // 4c. Analyst-only persona (holds ONLY ANALYST_ROLE_ID — Read grant, NO Create grant) INSERT -> blocked (S2)
    const analystOnlyUser = makeUserWithRoles(p.UserCAnalyst.ID, 'analyst-only@example.com', [ANALYST_ROLE_ID]);
    await expectWriteBlocked(
        'no-write-grant Analyst INSERT',
        isPG
            ? `INSERT INTO "${s}"."DriverNativeItem" ("ID","OwnerUserID","Title") VALUES ('${analystWriteId}','${analystOnlyUser.ID}','Analyst Probe')`
            : `INSERT INTO [${s}].[DriverNativeItem] ([ID],[OwnerUserID],[Title]) VALUES ('${analystWriteId}','${analystOnlyUser.ID}',N'Analyst Probe')`,
        analystOnlyUser
    );
    // 4d. UserA INSERT own -> succeeds; UPDATE own title -> succeeds; UPDATE reparent OwnerUserID -> blocked; DELETE own -> succeeds
    await h.ServiceProvider.ExecuteSQL(
        isPG
            ? `INSERT INTO "${s}"."DriverNativeItem" ("ID","OwnerUserID","Title") VALUES ('${ownWriteId}','${USER_A_ID}','Own Row')`
            : `INSERT INTO [${s}].[DriverNativeItem] ([ID],[OwnerUserID],[Title]) VALUES ('${ownWriteId}','${USER_A_ID}',N'Own Row')`,
        undefined,
        { description: 'NRP11 S2 own INSERT', isMutation: true, ignoreLogging: true },
        p.UserA
    );
    await h.ServiceProvider.ExecuteSQL(
        isPG
            ? `UPDATE "${s}"."DriverNativeItem" SET "Title" = 'Own Row Updated' WHERE "ID" = '${ownWriteId}'`
            : `UPDATE [${s}].[DriverNativeItem] SET [Title] = N'Own Row Updated' WHERE [ID] = '${ownWriteId}'`,
        undefined,
        { description: 'NRP11 S2 own UPDATE', isMutation: true, ignoreLogging: true },
        p.UserA
    );
    await expectWriteBlocked(
        'reparent OwnerUserID UPDATE',
        isPG
            ? `UPDATE "${s}"."DriverNativeItem" SET "OwnerUserID" = '${USER_B_ID}' WHERE "ID" = '${ownWriteId}'`
            : `UPDATE [${s}].[DriverNativeItem] SET [OwnerUserID] = '${USER_B_ID}' WHERE [ID] = '${ownWriteId}'`,
        p.UserA
    );
    await h.ServiceProvider.ExecuteSQL(
        isPG
            ? `DELETE FROM "${s}"."DriverNativeItem" WHERE "ID" = '${ownWriteId}'`
            : `DELETE FROM [${s}].[DriverNativeItem] WHERE [ID] = '${ownWriteId}'`,
        undefined,
        { description: 'NRP11 S2 own DELETE', isMutation: true, ignoreLogging: true },
        p.UserA
    );
    // 4e. BypassProvider write succeeds unconditionally
    if (isPG) {
        await h.ExecAdminDDL(`GRANT SELECT, INSERT, UPDATE, DELETE ON "${s}"."DriverNativeItem" TO "${h.BypassLoginName}";`);
    }
    await h.BypassProvider.ExecuteSQL(
        isPG
            ? `INSERT INTO "${s}"."DriverNativeItem" ("ID","OwnerUserID","Title") VALUES ('${bypassWriteId}','${USER_B_ID}','Bypass Write')`
            : `INSERT INTO [${s}].[DriverNativeItem] ([ID],[OwnerUserID],[Title]) VALUES ('${bypassWriteId}','${USER_B_ID}',N'Bypass Write')`,
        undefined,
        { description: 'NRP11 S2 bypass INSERT', isMutation: true, ignoreLogging: true }
    );
    await h.BypassProvider.ExecuteSQL(
        isPG
            ? `DELETE FROM "${s}"."DriverNativeItem" WHERE "ID" = '${bypassWriteId}'`
            : `DELETE FROM [${s}].[DriverNativeItem] WHERE [ID] = '${bypassWriteId}'`,
        undefined,
        { description: 'NRP11 S2 bypass DELETE', isMutation: true, ignoreLogging: true }
    );

    // 4f. B2/S1: Caller-SQL screens MUST refuse *_Unfiltered, enforced base tables, and fn_rls_* on BOTH dialects!
    const activeDialect = GetDialect(isPG ? 'postgresql' : 'sqlserver');
    const protectedTables = BuildProtectedRLSBaseTableSet([nativeEntity, viewEntity], { Mode: 'all' });
    const driverEntities = [nativeEntity, viewEntity];
    let unfilteredErr: unknown = null;
    try {
        SafetyGate.AssertSafeToExecute(`SELECT * FROM ${s}.vwDriverViewItems_Unfiltered`, activeDialect, true, { ProtectedBaseTables: protectedTables, Entities: driverEntities });
    } catch (err) {
        unfilteredErr = err;
    }
    AssertCallerSQLRefusal(unfilteredErr, `NRP11 F5 [${h.EngineLabel}] B2 SafetyGate *_Unfiltered`);

    let baseTableErr: unknown = null;
    try {
        SafetyGate.AssertSafeToExecute(`SELECT * FROM ${s}.DriverViewItem`, activeDialect, true, { ProtectedBaseTables: protectedTables, Entities: driverEntities });
    } catch (err) {
        baseTableErr = err;
    }
    AssertCallerSQLRefusal(baseTableErr, `NRP11 F5 [${h.EngineLabel}] B2 SafetyGate DriverViewItem`);
    SafetyGate.AssertSafeToExecute(`SELECT * FROM ${s}.vwDriverViewItems`, activeDialect, true, { ProtectedBaseTables: protectedTables, Entities: driverEntities });

    let fnRlsErr: unknown = null;
    try {
        ClientClauseScreen.AssertNoForbiddenFunctionCalls(`SELECT ${s}.fn_rls_drivernativeitem_read(1)`, activeDialect, 'caller SQL');
    } catch (err) {
        fnRlsErr = err;
    }
    AssertCallerSQLRefusal(fnRlsErr, `NRP11 F5 [${h.EngineLabel}] S1 ClientClauseScreen fn_rls_*`);

    // 4g. B2: Per-operation hybrid enforcement on View entity (Read is View, Create is Native!)
    Assert(
        viewPlan.NativeOperations.includes('Create'),
        `NRP11 [${h.EngineLabel}] B2 View-Read entity must retain Native Create policy`
    );
    await expectWriteBlocked(
        'B2 View-entity cross-user native Create',
        isPG
            ? `INSERT INTO "${s}"."DriverViewItem" ("ID","OwnerUserID","Title") VALUES ('99999999-2222-4222-8222-900000000001','${USER_B_ID}','Wrong Owner')`
            : `INSERT INTO [${s}].[DriverViewItem] ([ID],[OwnerUserID],[Title]) VALUES ('99999999-2222-4222-8222-900000000001','${USER_B_ID}',N'Wrong Owner')`,
        p.UserA
    );

    // 5. Verify View-Wrapper enforcement across UserA, UserB, UserExempt, and Unstamped!
    const viewQuerySQL = isPG
        ? `SELECT "ID" FROM "${s}"."vwDriverViewItems"`
        : `SELECT [ID] FROM [${s}].[vwDriverViewItems]`;
    const viewChecks: Array<{ Name: string; User: UserInfo | null; Expected: string[] }> = [
        { Name: 'UserA', User: p.UserA, Expected: [NormalizeUUID(SEED_ROW_IDS.A1)] },
        { Name: 'UserB', User: p.UserB, Expected: [NormalizeUUID(SEED_ROW_IDS.B1)] },
        { Name: 'UserExempt', User: p.UserExempt, Expected: [NormalizeUUID(SEED_ROW_IDS.A1), NormalizeUUID(SEED_ROW_IDS.B1)].sort() },
        { Name: 'Unstamped', User: null, Expected: [] },
    ];
    for (const vc of viewChecks) {
        const runViewCheck = () =>
            RLSSessionContext.Instance.RunWithoutUser(() =>
                h.ServiceProvider.ExecuteSQL<{ ID: string }>(
                    viewQuerySQL,
                    undefined,
                    { description: `NRP11 view-wrapper parity ${vc.Name}`, ignoreLogging: true },
                    vc.User ?? undefined
                )
            );
        const rows =
            vc.User === null
                ? await RunIntentionalUnstampedProbe(h.ServiceProvider, runViewCheck, { Label: `NRP11 [${h.EngineLabel}] view-wrapper parity ${vc.Name}` })
                : await runViewCheck();
        const ids = rows.map(r => NormalizeUUID(r.ID)).sort();
        Assert(
            JSON.stringify(ids) === JSON.stringify(vc.Expected),
            `NRP11 [${h.EngineLabel}] View-wrapper parity mismatch for ${vc.Name}: expected ${JSON.stringify(vc.Expected)}, got ${JSON.stringify(ids)}`
        );
    }

    // 5b. Verify unstamped BypassProvider sees ALL rows through the View-Wrapper (proves bypass role works in views on BOTH SQL Server and PG!)
    if (isPG) {
        await h.ExecAdminDDL(`
            GRANT SELECT ON "${s}"."vwDriverViewItems_Unfiltered" TO "${h.BypassLoginName}";
            GRANT SELECT ON "${s}"."vwDriverViewItems" TO "${h.BypassLoginName}";
        `);
    }
    const bypassViewRows = await h.BypassProvider.ExecuteSQL<{ ID: string }>(
        viewQuerySQL,
        undefined,
        { description: 'NRP11 view-wrapper bypass-role read', ignoreLogging: true }
    );
    const bypassViewIds = bypassViewRows.map(r => NormalizeUUID(r.ID)).sort();
    const expectedAllViewIds = [NormalizeUUID(SEED_ROW_IDS.A1), NormalizeUUID(SEED_ROW_IDS.B1)].sort();
    Assert(
        JSON.stringify(bypassViewIds) === JSON.stringify(expectedAllViewIds),
        `NRP11 [${h.EngineLabel}] BypassProvider must see all rows through View-Wrapper: expected ${JSON.stringify(expectedAllViewIds)}, got ${JSON.stringify(bypassViewIds)}`
    );

    // 6. On PostgreSQL, also prove the generated SECURITY DEFINER helper handles self-referencing policies without recursion!
    if (isPG) {
        const selfPerms: EntityPermissionInfo[] = [
            new EntityPermissionInfo({ EntityID: selfEntityId, RoleID: UI_ROLE_ID, CanRead: true, ReadRLSFilterID: fSelfId }),
        ];
        const selfPlan = GenerateEntityRLSEnforcementPlan(
            driver,
            selfEntity,
            selfPerms,
            filtersMap,
            catalog,
            { Mode: 'all' },
            { BypassRoleName: h.BypassRoleName }
        );
        Assert(
            selfPlan.Enabled && selfPlan.EffectiveLayer === 'Native' && selfPlan.Rules.RequiresSelfReferenceHelper,
            'NRP11 [PostgreSQL] self-referencing filter must emit Native + SECURITY DEFINER helper'
        );

        const groupAllowed = '66666666-1111-4111-8111-600000000001';
        const groupDenied = '66666666-1111-4111-8111-600000000002';
        await h.ExecAdminDDL(`
            CREATE TABLE "${s}"."DriverSelfRefItem" (
                "ID" uuid PRIMARY KEY,
                "GroupID" uuid NOT NULL,
                "OwnerUserID" uuid NOT NULL,
                "IsDenied" boolean NOT NULL DEFAULT FALSE
            );
            CREATE VIEW "${s}"."vwDriverSelfRefItems" AS SELECT * FROM "${s}"."DriverSelfRefItem";
            INSERT INTO "${s}"."DriverSelfRefItem" ("ID","GroupID","OwnerUserID","IsDenied") VALUES
                ('66666666-2222-4222-8222-600000000001','${groupAllowed}','${USER_A_ID}',FALSE),
                ('66666666-2222-4222-8222-600000000002','${groupDenied}','${USER_A_ID}',FALSE),
                ('66666666-2222-4222-8222-600000000003','${groupDenied}','${USER_A_ID}',TRUE);
            -- S1: Transfer table ownership to the non-bypass service login (NO BYPASSRLS, NO SUPERUSER)
            -- while fn_rls_* is owned by bypassRole (mj_rls_bypass, also NO BYPASSRLS/NO SUPERUSER)
            -- so FORCE ROW LEVEL SECURITY + SECURITY DEFINER short-circuits via pg_has_role without recursion!
            ALTER TABLE "${s}"."DriverSelfRefItem" OWNER TO "${h.ServiceLoginName}";
            GRANT SELECT ON "${s}"."DriverSelfRefItem" TO "${h.BypassRoleName}";
            GRANT SELECT ON "${s}"."vwDriverSelfRefItems" TO "${h.ServiceLoginName}";
        `);
        await h.ExecAdminDDL(selfPlan.EnforcementDDL);
        await h.ExecAdminDDL(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${s}" TO "${h.ServiceLoginName}";`);

        const selfRows = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(
            `SELECT "ID" FROM "${s}"."DriverSelfRefItem"`,
            undefined,
            { description: 'NRP11 PG self-ref SECURITY DEFINER read (non-bypass table owner)', ignoreLogging: true },
            p.UserA
        );
        Assert(
            selfRows.length === 1 && UUIDsEqual(selfRows[0].ID, '66666666-2222-4222-8222-600000000001'),
            `NRP11 [PostgreSQL] self-ref SECURITY DEFINER helper must return only the 1 non-denied row even when table owner is non-bypass service login (got ${JSON.stringify(selfRows)})`
        );
    }

    // 7. S3: Cross-table enforced policy composition (Policy A reads Table B, where Table B is ALSO natively RLS-enforced) on BOTH DBs!
    const tblBEntityId = '55555555-7777-4777-8777-000000000001';
    const tblAEntityId = '55555555-7777-4777-8777-000000000002';
    const fTblBId = '55555555-7777-4777-8777-000000000011';
    const fTblAId = '55555555-7777-4777-8777-000000000012';
    const tblBEntity = makeEntityInfo({
        ID: tblBEntityId,
        Name: 'Driver Enforced Parent B',
        BaseTable: 'DriverEnforcedB',
        BaseView: 'vwDriverEnforcedBs',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'OwnerUserID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
        ],
    });
    const tblAEntity = makeEntityInfo({
        ID: tblAEntityId,
        Name: 'Driver Enforced Child A',
        BaseTable: 'DriverEnforcedA',
        BaseView: 'vwDriverEnforcedAs',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'ParentBID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
        ],
    });
    const fTblB = new RowLevelSecurityFilterInfo({
        ID: fTblBId,
        Name: 'Own B',
        FilterText: isPG ? `"OwnerUserID" = '{{UserID}}'` : `[OwnerUserID] = '{{UserID}}'`,
    });
    // S3a: Self-contained Filter A reading enforced Table B (intended MJ semantics:
    // filters MUST carry their own predicate on B and never rely on implicit cascading).
    const fTblA = new RowLevelSecurityFilterInfo({
        ID: fTblAId,
        Name: 'A via Enforced B (self-contained)',
        FilterText: isPG
            ? `"ParentBID" IN (SELECT b."ID" FROM "${s}"."DriverEnforcedB" b WHERE b."OwnerUserID" = '{{UserID}}')`
            : `[ParentBID] IN (SELECT b.[ID] FROM [${s}].[DriverEnforcedB] b WHERE b.[OwnerUserID] = '{{UserID}}')`,
    });
    // S3b: Non-self-contained Filter AImplicit omitting the predicate on B, used to pin
    // the documented engine boundary live: SQL Server does NOT evaluate Table B's
    // SECURITY POLICY inside fn_rls_A (matching App layer), whereas PostgreSQL inline
    // CREATE POLICY DOES intersect Table B's policy (fail-closed).
    const tblAImplicitEntityId = '44444444-7777-4777-8777-000000000003';
    const fTblAImplicitId = '55555555-7777-4777-8777-000000000013';
    const tblAImplicitEntity = makeEntityInfo({
        ID: tblAImplicitEntityId,
        Name: 'Driver Enforced Child A Implicit',
        BaseTable: 'DriverEnforcedAImplicit',
        BaseView: 'vwDriverEnforcedAImplicits',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'ParentBID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
        ],
    });
    const fTblAImplicit = new RowLevelSecurityFilterInfo({
        ID: fTblAImplicitId,
        Name: 'A via Enforced B (bare subquery)',
        FilterText: isPG
            ? `"ParentBID" IN (SELECT b."ID" FROM "${s}"."DriverEnforcedB" b)`
            : `[ParentBID] IN (SELECT b.[ID] FROM [${s}].[DriverEnforcedB] b)`,
    });
    const abCatalog = BuildRLSFilterCatalogFromMetadata([tblBEntity, tblAEntity, tblAImplicitEntity], s);
    const abFilters = new Map<string, RowLevelSecurityFilterInfo>([
        [fTblBId, fTblB],
        [fTblAId, fTblA],
        [fTblAImplicitId, fTblAImplicit],
    ]);
    const planB = GenerateEntityRLSEnforcementPlan(
        driver,
        tblBEntity,
        [
            new EntityPermissionInfo({ EntityID: tblBEntityId, RoleID: EXEMPT_ROLE_ID, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: tblBEntityId, RoleID: UI_ROLE_ID, Type: 'Allow', CanRead: true, ReadRLSFilterID: fTblBId }),
        ],
        abFilters,
        abCatalog,
        { Mode: 'all' },
        { BypassRoleName: h.BypassRoleName }
    );
    const planA = GenerateEntityRLSEnforcementPlan(
        driver,
        tblAEntity,
        [
            new EntityPermissionInfo({ EntityID: tblAEntityId, RoleID: EXEMPT_ROLE_ID, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: tblAEntityId, RoleID: UI_ROLE_ID, Type: 'Allow', CanRead: true, ReadRLSFilterID: fTblAId }),
        ],
        abFilters,
        abCatalog,
        { Mode: 'all' },
        { BypassRoleName: h.BypassRoleName }
    );
    const planAImplicit = GenerateEntityRLSEnforcementPlan(
        driver,
        tblAImplicitEntity,
        [
            new EntityPermissionInfo({ EntityID: tblAImplicitEntityId, RoleID: EXEMPT_ROLE_ID, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: tblAImplicitEntityId, RoleID: UI_ROLE_ID, Type: 'Allow', CanRead: true, ReadRLSFilterID: fTblAImplicitId }),
        ],
        abFilters,
        abCatalog,
        { Mode: 'all' },
        { BypassRoleName: h.BypassRoleName }
    );
    const rowBAlice = '77777777-aaaa-4aaa-8aaa-000000000001';
    const rowBBob = '77777777-aaaa-4aaa-8aaa-000000000002';
    const rowAAlice = '77777777-bbbb-4bbb-8bbb-000000000001';
    const rowABob = '77777777-bbbb-4bbb-8bbb-000000000002';
    if (isPG) {
        await h.ExecAdminDDL(`
            CREATE TABLE "${s}"."DriverEnforcedB" ("ID" uuid PRIMARY KEY, "OwnerUserID" uuid NOT NULL);
            CREATE VIEW "${s}"."vwDriverEnforcedBs" AS SELECT * FROM "${s}"."DriverEnforcedB";
            CREATE TABLE "${s}"."DriverEnforcedA" ("ID" uuid PRIMARY KEY, "ParentBID" uuid NOT NULL);
            CREATE VIEW "${s}"."vwDriverEnforcedAs" AS SELECT * FROM "${s}"."DriverEnforcedA";
            CREATE TABLE "${s}"."DriverEnforcedAImplicit" ("ID" uuid PRIMARY KEY, "ParentBID" uuid NOT NULL);
            CREATE VIEW "${s}"."vwDriverEnforcedAImplicits" AS SELECT * FROM "${s}"."DriverEnforcedAImplicit";
            INSERT INTO "${s}"."DriverEnforcedB" ("ID","OwnerUserID") VALUES ('${rowBAlice}','${USER_A_ID}'), ('${rowBBob}','${USER_B_ID}');
            INSERT INTO "${s}"."DriverEnforcedA" ("ID","ParentBID") VALUES ('${rowAAlice}','${rowBAlice}'), ('${rowABob}','${rowBBob}');
            INSERT INTO "${s}"."DriverEnforcedAImplicit" ("ID","ParentBID") VALUES ('${rowAAlice}','${rowBAlice}'), ('${rowABob}','${rowBBob}');
            GRANT SELECT ON "${s}"."DriverEnforcedB", "${s}"."vwDriverEnforcedBs", "${s}"."DriverEnforcedA", "${s}"."vwDriverEnforcedAs", "${s}"."DriverEnforcedAImplicit", "${s}"."vwDriverEnforcedAImplicits" TO "${h.ServiceLoginName}";
        `);
    } else {
        await h.ExecAdminDDL(`
            CREATE TABLE [${s}].[DriverEnforcedB] ([ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, [OwnerUserID] UNIQUEIDENTIFIER NOT NULL);
            GO
            CREATE VIEW [${s}].[vwDriverEnforcedBs] AS SELECT * FROM [${s}].[DriverEnforcedB];
            GO
            CREATE TABLE [${s}].[DriverEnforcedA] ([ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, [ParentBID] UNIQUEIDENTIFIER NOT NULL);
            GO
            CREATE VIEW [${s}].[vwDriverEnforcedAs] AS SELECT * FROM [${s}].[DriverEnforcedA];
            GO
            CREATE TABLE [${s}].[DriverEnforcedAImplicit] ([ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, [ParentBID] UNIQUEIDENTIFIER NOT NULL);
            GO
            CREATE VIEW [${s}].[vwDriverEnforcedAImplicits] AS SELECT * FROM [${s}].[DriverEnforcedAImplicit];
            GO
            INSERT INTO [${s}].[DriverEnforcedB] ([ID],[OwnerUserID]) VALUES ('${rowBAlice}','${USER_A_ID}'), ('${rowBBob}','${USER_B_ID}');
            INSERT INTO [${s}].[DriverEnforcedA] ([ID],[ParentBID]) VALUES ('${rowAAlice}','${rowBAlice}'), ('${rowABob}','${rowBBob}');
            INSERT INTO [${s}].[DriverEnforcedAImplicit] ([ID],[ParentBID]) VALUES ('${rowAAlice}','${rowBAlice}'), ('${rowABob}','${rowBBob}');
        `);
    }
    await h.ExecAdminDDL(planB.EnforcementDDL);
    await h.ExecAdminDDL(planA.EnforcementDDL);
    await h.ExecAdminDDL(planAImplicit.EnforcementDDL);

    // S3a: Self-contained Policy A referencing enforced Table B -> 100% parity on BOTH SQL Server and PostgreSQL
    const readASQL = isPG ? `SELECT "ID" FROM "${s}"."DriverEnforcedA"` : `SELECT [ID] FROM [${s}].[DriverEnforcedA]`;
    const aRowsAlice = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readASQL, undefined, { description: 'NRP11 S3a A->B Alice', ignoreLogging: true }, p.UserA);
    const aRowsBob = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readASQL, undefined, { description: 'NRP11 S3a A->B Bob', ignoreLogging: true }, p.UserB);
    const aRowsExempt = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readASQL, undefined, { description: 'NRP11 S3a A->B Exempt', ignoreLogging: true }, p.UserExempt);
    Assert(
        aRowsAlice.length === 1 && UUIDsEqual(aRowsAlice[0].ID, rowAAlice),
        `NRP11 [${h.EngineLabel}] S3a self-contained Policy A reading enforced Table B must return only Alice's linked row for Alice (got ${JSON.stringify(aRowsAlice)})`
    );
    Assert(
        aRowsBob.length === 1 && UUIDsEqual(aRowsBob[0].ID, rowABob),
        `NRP11 [${h.EngineLabel}] S3a self-contained Policy A reading enforced Table B must return only Bob's linked row for Bob (got ${JSON.stringify(aRowsBob)})`
    );
    Assert(
        aRowsExempt.length === 2,
        `NRP11 [${h.EngineLabel}] S3a Exempt persona must see both rows across enforced Table A & B (got ${aRowsExempt.length})`
    );

    // S3b: Bare subquery against enforced Table B pins the documented cross-engine difference:
    // SQL Server does NOT cascade Table B's SECURITY POLICY inside fn_rls_A (returns 2 rows, matching app-layer),
    // while PostgreSQL inline CREATE POLICY DOES intersect Table B's policy (fail-closed, returns 1 row).
    const readAImplicitSQL = isPG ? `SELECT "ID" FROM "${s}"."DriverEnforcedAImplicit"` : `SELECT [ID] FROM [${s}].[DriverEnforcedAImplicit]`;
    const aImpAlice = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readAImplicitSQL, undefined, { description: 'NRP11 S3b AImplicit->B Alice', ignoreLogging: true }, p.UserA);
    if (isPG) {
        Assert(
            aImpAlice.length === 1 && UUIDsEqual(aImpAlice[0].ID, rowAAlice),
            `NRP11 [PostgreSQL] S3b inline Policy A referencing enforced Table B must intersect Table B's policy fail-closed (got ${JSON.stringify(aImpAlice)})`
        );
    } else {
        Assert(
            aImpAlice.length === 2,
            `NRP11 [SQL Server] S3b SECURITY POLICY predicate TVF does not cascade Table B's policy (must see 2 rows, proving filters must be self-contained; got ${JSON.stringify(aImpAlice)})`
        );
    }

    // 10. N3: IS-A parent-column inheritance live parity on BOTH SQL Server and PostgreSQL!
    //     Child table `DriverIsaChild` inherits `OwnerUserID` from `DriverIsaParent` via shared PK `ID`.
    //     Verify `GenerateEntityRLSEnforcementPlan` classifies `Native`, emits the parent-table join
    //     in the predicate DDL, and filters rows accurately on both engines!
    const isaParentEntityId = '44444444-8888-4888-8888-000000000001';
    const isaChildEntityId = '44444444-8888-4888-8888-000000000002';
    const fIsaChildId = '55555555-8888-4888-8888-000000000001';
    const isaParentEntity = makeEntityInfo({
        ID: isaParentEntityId,
        Name: 'Driver ISA Parent',
        BaseTable: 'DriverIsaParent',
        BaseView: 'vwDriverIsaParents',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'OwnerUserID', Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
        ],
    });
    const isaChildEntity = makeEntityInfo({
        ID: isaChildEntityId,
        Name: 'Driver ISA Child',
        BaseTable: 'DriverIsaChild',
        BaseView: 'vwDriverIsaChildren',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
            { Name: 'ChildTitle', Type: 'nvarchar', SQLFullType: 'NVARCHAR(200)' },
        ],
    });
    Object.defineProperty(isaChildEntity, 'ParentID', { value: isaParentEntityId, configurable: true });
    const fIsaChild = new RowLevelSecurityFilterInfo({
        ID: fIsaChildId,
        Name: 'ISA Child Own via Parent OwnerUserID',
        FilterText: isPG ? `"OwnerUserID" = '{{UserID}}'` : `[OwnerUserID] = '{{UserID}}'`,
    });
    const isaCatalog = BuildRLSFilterCatalogFromMetadata([isaParentEntity, isaChildEntity], s);
    const isaFilters = new Map<string, RowLevelSecurityFilterInfo>([[fIsaChildId, fIsaChild]]);
    const planIsaChild = GenerateEntityRLSEnforcementPlan(
        driver,
        isaChildEntity,
        [
            new EntityPermissionInfo({ EntityID: isaChildEntityId, RoleID: EXEMPT_ROLE_ID, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: isaChildEntityId, RoleID: UI_ROLE_ID, Type: 'Allow', CanRead: true, ReadRLSFilterID: fIsaChildId }),
        ],
        isaFilters,
        isaCatalog,
        { Mode: 'all' },
        { BypassRoleName: h.BypassRoleName }
    );
    Assert(
        planIsaChild.EffectiveLayer === 'Native' &&
            planIsaChild.Rules.RequiredParentJoins.some(j => j.toLowerCase().endsWith('.driverisaparent')),
        `NRP11 [${h.EngineLabel}] N3 IS-A child entity must classify Native with RequiredParentJoins=[${s}.DriverIsaParent] (got layer=${planIsaChild.EffectiveLayer}, joins=${JSON.stringify(planIsaChild.Rules.RequiredParentJoins)})`
    );
    const rowIsaAlice = '88888888-aaaa-4aaa-8aaa-000000000001';
    const rowIsaBob = '88888888-aaaa-4aaa-8aaa-000000000002';
    if (isPG) {
        await h.ExecAdminDDL(`
            CREATE TABLE "${s}"."DriverIsaParent" ("ID" uuid PRIMARY KEY, "OwnerUserID" uuid NOT NULL);
            CREATE TABLE "${s}"."DriverIsaChild" ("ID" uuid PRIMARY KEY REFERENCES "${s}"."DriverIsaParent"("ID"), "ChildTitle" varchar(200) NOT NULL);
            CREATE VIEW "${s}"."vwDriverIsaChildren" AS
                SELECT c."ID", p."OwnerUserID", c."ChildTitle"
                FROM "${s}"."DriverIsaChild" c
                JOIN "${s}"."DriverIsaParent" p ON p."ID" = c."ID";
            INSERT INTO "${s}"."DriverIsaParent" ("ID","OwnerUserID") VALUES ('${rowIsaAlice}','${USER_A_ID}'), ('${rowIsaBob}','${USER_B_ID}');
            INSERT INTO "${s}"."DriverIsaChild" ("ID","ChildTitle") VALUES ('${rowIsaAlice}','Alice Child'), ('${rowIsaBob}','Bob Child');
            GRANT SELECT ON "${s}"."DriverIsaParent", "${s}"."DriverIsaChild", "${s}"."vwDriverIsaChildren" TO "${h.ServiceLoginName}";
        `);
    } else {
        await h.ExecAdminDDL(`
            CREATE TABLE [${s}].[DriverIsaParent] ([ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, [OwnerUserID] UNIQUEIDENTIFIER NOT NULL);
            CREATE TABLE [${s}].[DriverIsaChild] ([ID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY REFERENCES [${s}].[DriverIsaParent]([ID]), [ChildTitle] NVARCHAR(200) NOT NULL);
            GO
            CREATE VIEW [${s}].[vwDriverIsaChildren] AS
                SELECT c.[ID], p.[OwnerUserID], c.[ChildTitle]
                FROM [${s}].[DriverIsaChild] c
                INNER JOIN [${s}].[DriverIsaParent] p ON p.[ID] = c.[ID];
            GO
            INSERT INTO [${s}].[DriverIsaParent] ([ID],[OwnerUserID]) VALUES ('${rowIsaAlice}','${USER_A_ID}'), ('${rowIsaBob}','${USER_B_ID}');
            INSERT INTO [${s}].[DriverIsaChild] ([ID],[ChildTitle]) VALUES ('${rowIsaAlice}',N'Alice Child'), ('${rowIsaBob}',N'Bob Child');
        `);
    }
    await h.ExecAdminDDL(planIsaChild.EnforcementDDL);

    const readIsaSQL = isPG ? `SELECT "ID" FROM "${s}"."DriverIsaChild"` : `SELECT [ID] FROM [${s}].[DriverIsaChild]`;
    const isaAliceRows = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readIsaSQL, undefined, { description: 'NRP11 N3 ISA Alice', ignoreLogging: true }, p.UserA);
    const isaBobRows = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readIsaSQL, undefined, { description: 'NRP11 N3 ISA Bob', ignoreLogging: true }, p.UserB);
    const isaExemptRows = await h.ServiceProvider.ExecuteSQL<{ ID: string }>(readIsaSQL, undefined, { description: 'NRP11 N3 ISA Exempt', ignoreLogging: true }, p.UserExempt);
    Assert(
        isaAliceRows.length === 1 && UUIDsEqual(isaAliceRows[0].ID, rowIsaAlice),
        `NRP11 [${h.EngineLabel}] N3 IS-A child Native RLS must return only Alice's row via parent join (got ${JSON.stringify(isaAliceRows)})`
    );
    Assert(
        isaBobRows.length === 1 && UUIDsEqual(isaBobRows[0].ID, rowIsaBob),
        `NRP11 [${h.EngineLabel}] N3 IS-A child Native RLS must return only Bob's row via parent join (got ${JSON.stringify(isaBobRows)})`
    );
    Assert(
        isaExemptRows.length === 2,
        `NRP11 [${h.EngineLabel}] N3 IS-A child Exempt persona must see both rows (got ${isaExemptRows.length})`
    );
}

export const NativeRLSProofSliceChecks: readonly NamedCheck[] = [
    {
        Id: 'native-rls-proof-slice.NRP1',
        Name: 'NRP1: Shared non-bypass login + max-2 pool reuse + 40 interleaved concurrent users + base-table RLS',
        RequiresMutation: true,
        Fn: nrp1ConcurrentPoolReuseAndBaseTable,
    },
    {
        Id: 'native-rls-proof-slice.NRP2',
        Name: 'NRP2: Unstamped fail-closed + internal skipped-read key wiping + missed-path callback + ALS fallback & masking',
        RequiresMutation: true,
        Fn: nrp2UnstampedFailClosedAndAmbientFallback,
    },
    {
        Id: 'native-rls-proof-slice.NRP3',
        Name: 'NRP3: CRUD save readback via view under read+write RLS + cross-user write/reparent/delete blocks',
        RequiresMutation: true,
        Fn: nrp3CrudSaveReadbackAndWriteBlocks,
    },
    {
        Id: 'native-rls-proof-slice.NRP4',
        Name: 'NRP4: 6-persona App-vs-DB parity harness across view & direct base table',
        RequiresMutation: true,
        Fn: nrp4MultiPersonaAppVsDbParity,
    },
    {
        Id: 'native-rls-proof-slice.NRP5',
        Name: 'NRP5: Adversarial caller-SQL identity-tampering refusal + live pool containment',
        RequiresMutation: true,
        Fn: nrp5AdversarialCallerSqlDefense,
    },
    {
        Id: 'native-rls-proof-slice.NRP6',
        Name: 'NRP6: Bypass-role isolation, PG FORCE ROW LEVEL SECURITY owner test & default-off flag',
        RequiresMutation: true,
        Fn: nrp6BypassRoleOwnerForceAndDefaultOff,
    },
    {
        Id: 'native-rls-proof-slice.NRP7',
        Name: 'NRP7: Live latency benchmark (loopback, ~2ms RTT TCP proxy & 20-parallel-on-pool-10 saturation)',
        RequiresMutation: true,
        Fn: nrp7LatencyBenchmarkStampedVsUnstamped,
    },
    {
        Id: 'native-rls-proof-slice.NRP8',
        Name: 'NRP8: Native RLS known-boundary & non-LEAKPROOF predicate behavior verification',
        RequiresMutation: true,
        Fn: nrp8KnownBoundaryAndLeakyPredicateVerification,
    },
    {
        Id: 'native-rls-proof-slice.NRP9',
        Name: 'NRP9: Shared-cache poisoning prevention under active end-user ambient RLS context',
        RequiresMutation: true,
        Fn: nrp9SharedCachePoisoningPrevention,
    },
    {
        Id: 'native-rls-proof-slice.NRP10',
        Name: 'NRP10: Real MJ server unstamped-caller census (UserCache, Metadata, BaseEngine, RunView, RunAfterCommit, Scheduler -> 0 unstamped)',
        RequiresMutation: true,
        Fn: nrp10RealServerUnstampedCallerCensus,
    },
    {
        Id: 'native-rls-proof-slice.NRP11',
        Name: 'NRP11: Live driver DDL dual-DB parity (Native + 3VL write block + View wrapper + PG SECURITY DEFINER self-reference)',
        RequiresMutation: true,
        Fn: nrp11GeneratedDriverDDLLiveParity,
    },
];

for (const check of NativeRLSProofSliceChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
IntegrationCheckRegistry.Instance.RegisterLifecycle('native-rls-proof-slice', NativeRLSProofLifecycle);
