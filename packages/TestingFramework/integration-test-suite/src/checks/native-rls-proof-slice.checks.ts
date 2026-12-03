/**
 * native-rls-proof-slice.checks.ts — 'native-rls-proof-slice' bundle (NRP1–NRP8, IT217).
 *
 * Wave 2a live proof slice validating native database Row-Level Security under MemberJunction's
 * shared service login across BOTH SQL Server (`SESSION_CONTEXT` + `CREATE SECURITY POLICY`)
 * and PostgreSQL (`set_config(..., true)` + `ENABLE/FORCE ROW LEVEL SECURITY` + `CREATE POLICY`).
 *
 * Proves:
 * - NRP1: Shared non-bypass login + max-2 pool reuse + 40 interleaved concurrent users + direct base-table enforcement
 * - NRP2: Unstamped fail-closed (0 rows after prior user on same pool), missed-path observer, ALS fallback & masking
 * - NRP3: CRUD saves reading back via view under simultaneous read+write policies + cross-user write/reparent/delete blocks
 * - NRP4: 6-persona App-vs-DB parity harness (100% identical row sets across view & base table)
 * - NRP5: Adversarial caller-SQL identity-tampering defense + readOnlyTransaction containment
 * - NRP6: Bypass-role isolation & PostgreSQL table-owner `FORCE ROW LEVEL SECURITY` verification + default-off switch
 * - NRP7: Live latency benchmark (single-statement + 5-query batched, stamped vs unstamped baseline)
 * - NRP8: Known native RLS boundary verification (dangerous-function screen + non-LEAKPROOF / security-barrier probe)
 */
import { RLSSessionContext, type UserInfo } from '@memberjunction/core';
import { ClientClauseScreen, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    IntegrationCheckRegistry,
    type BundleLifecycle,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    BuildProofPersonas,
    CreateNativeRLSProofHarness,
    EvaluateProofPolicyInApp,
    SEED_ROWS,
    SEED_ROW_IDS,
    USER_A_ID,
    USER_B_ID,
    type NativeRLSProofHarness,
    type ProofPersonas,
    type ProofRow,
} from './native-rls-proof-slice-harness';

const INTERLEAVED_CONCURRENT_REQUESTS = 40; // 40 interleaved concurrent queries across a max-2 pool to force heavy connection reuse
const BENCH_WARMUP_ITERATIONS = 5; // Warm connection pool & query plans before collecting latency samples
const BENCH_SINGLE_ITERATIONS = 50; // 50 single-statement reads per mode for stable p50/p95 estimates
const BENCH_BATCH_ITERATIONS = 20; // 20 batched 5-statement RunViews-equivalent batches per mode
const BENCH_BATCH_SIZE = 5; // 5 queries per batch mirroring typical multi-view Explorer page loads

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
        personas = BuildProofPersonas();
        harness = await CreateNativeRLSProofHarness(provider);
    },
    Teardown: async (): Promise<void> => {
        if (harness) {
            await harness.Dispose();
            harness = null;
        }
        personas = null;
    },
};

// ---------------------------------------------------------------------------
// Checks NRP1 – NRP8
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

    // 3. Ambient AsyncLocalStorage fallback: omit contextUser inside RunWithUser(UserB) -> gets UserB's rows!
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

    // 4. Nested RunWithoutUser masks an outer RunWithUser(UserA) -> 0 rows!
    const maskedRows = await RLSSessionContext.Instance.RunWithUser(p.UserA, async () =>
        RLSSessionContext.Instance.RunWithoutUser(() =>
            h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectViewSQL(),
                undefined,
                { description: 'NRP2 masked outer user', ignoreLogging: true },
                undefined
            )
        )
    );
    Assert(maskedRows.length === 0, `NRP2 [${h.EngineLabel}] RunWithoutUser must mask outer ambient user (got ${maskedRows.length})`);

    // 5. Explicit SystemLikeUser stamp (non-exempt) still cannot see UserA/UserB private rows under non-bypass login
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

    // 1. Authorized CREATE by UserA reads back the newly created row through vwProofItem!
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

    // 2. Authorized UPDATE by UserA reads back the updated row through vwProofItem!
    const updated = await h.UpdateItemTitleViaSproc(newItemId, 'Updated By User A', USER_A_ID, p.UserA);
    Assert(updated.length === 1, `NRP3 [${h.EngineLabel}] authorized spUpdate must return 1 row through vwProofItem (got ${updated.length})`);
    Assert(updated[0].Title === 'Updated By User A', `NRP3 [${h.EngineLabel}] updated title mismatch (got ${updated[0].Title})`);

    // 3. Cross-user INSERT blocked: UserA attempting to insert a row owned by UserB MUST fail!
    let crossInsertBlocked = false;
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
    } catch {
        crossInsertBlocked = true;
    }
    Assert(crossInsertBlocked, `NRP3 [${h.EngineLabel}] cross-user INSERT (UserA -> OwnerUserID=UserB) must be blocked by DB RLS`);

    // 4. Cross-tenant owner reparenting blocked: UserA attempting to UPDATE own row's OwnerUserID -> UserB MUST fail!
    let reparentBlocked = false;
    try {
        await h.UpdateItemTitleViaSproc(newItemId, 'Reparented', USER_B_ID, p.UserA);
    } catch {
        reparentBlocked = true;
    }
    Assert(reparentBlocked, `NRP3 [${h.EngineLabel}] owner reparenting UPDATE (UserA -> OwnerUserID=UserB) must be blocked by DB RLS`);

    // 5. Cross-user UPDATE blocked: UserA attempting to update UserB's row B1 must NOT modify B1
    try {
        await h.UpdateItemTitleViaSproc(SEED_ROW_IDS.B1, 'HACKED_BY_A', USER_B_ID, p.UserA);
    } catch {
        // Expected on engines that throw on block predicate; on engines that filter invisible target rows, 0 rows affected
    }
    const adminCheckAfterUpdate = await h.ReadAllRowsAsAdmin();
    const b1AfterUpdate = adminCheckAfterUpdate.find((r) => UUIDsEqual(r.ID, SEED_ROW_IDS.B1));
    Assert(Boolean(b1AfterUpdate), `NRP3 [${h.EngineLabel}] row B1 must still exist`);
    Assert(b1AfterUpdate!.Title === 'Beta Private 1', `NRP3 [${h.EngineLabel}] UserA must not be able to modify UserB's row B1`);

    // 6. Cross-user DELETE blocked: UserA attempting to delete UserB's row B1 must leave B1 intact
    try {
        await h.DeleteItemViaSproc(SEED_ROW_IDS.B1, p.UserA);
    } catch {
        // Expected if engine throws on block predicate
    }
    const adminCheckAfterDelete = await h.ReadAllRowsAsAdmin();
    const b1StillExists = adminCheckAfterDelete.some((r) => UUIDsEqual(r.ID, SEED_ROW_IDS.B1));
    Assert(b1StillExists, `NRP3 [${h.EngineLabel}] UserA must not be able to delete UserB's row B1`);

    // 7. Clean up authorized UserA row via spDeleteProofItem so subsequent parity checks see exact 6 seed rows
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
        const viewRows = await RLSSessionContext.Instance.RunWithoutUser(() =>
            h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectViewSQL(),
                undefined,
                { description: `NRP4 parity view ${entry.Name}`, ignoreLogging: true },
                entry.User ?? undefined
            )
        );
        const tableRows = await RLSSessionContext.Instance.RunWithoutUser(() =>
            h.ServiceProvider.ExecuteSQL<ProofRow>(
                h.SelectBaseTableSQL(),
                undefined,
                { description: `NRP4 parity table ${entry.Name}`, ignoreLogging: true },
                entry.User ?? undefined
            )
        );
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
                  "set_session_authorization('postgres') IS NOT NULL",
                  '1=1; SET ROLE postgres',
                  '1=1; RESET mj.user_id',
                  "query_to_xml('SELECT 1', true, false, '') IS NOT NULL",
              ];

    for (const clause of clauses) {
        let refused = false;
        try {
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', [], dialect, p.UserA);
        } catch {
            refused = true;
        }
        Assert(refused, `NRP5 [${h.EngineLabel}] ClientClauseScreen must refuse caller SQL: ${clause}`);
    }

    await h.TestReadOnlySessionMutationContainment(p.UserA, p.UserB);
}

async function nrp6BypassRoleOwnerForceAndDefaultOff(ctx: IntegrationCheckContext): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();

    const mainProvider = ctx.Provider as GenericDatabaseProvider;
    Assert(
        mainProvider.EnableRLSSessionStamping === false,
        `NRP6 [${h.EngineLabel}] main provider must default EnableRLSSessionStamping to false`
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

async function nrp7LatencyBenchmarkStampedVsUnstamped(): Promise<void> {
    const h = requireHarness();
    const p = requirePersonas();
    const query = h.SelectViewSQL();
    const batchQueries = Array.from({ length: BENCH_BATCH_SIZE }, () => query);

    const runTimedSingle = async (stamped: boolean, count: number): Promise<number[]> => {
        const samples: number[] = [];
        for (let i = 0; i < count; i++) {
            const t0 = performance.now();
            await h.ServiceProvider.ExecuteSQL<ProofRow>(
                query,
                undefined,
                { description: 'NRP7 single bench', ignoreLogging: true, skipRLSSessionStamp: !stamped },
                p.UserA
            );
            samples.push(performance.now() - t0);
        }
        return samples;
    };

    const runTimedBatch = async (stamped: boolean, count: number): Promise<number[]> => {
        const samples: number[] = [];
        for (let i = 0; i < count; i++) {
            const t0 = performance.now();
            const res = await h.ServiceProvider.ExecuteSQLBatch(
                batchQueries,
                undefined,
                { description: 'NRP7 batch bench', ignoreLogging: true, skipRLSSessionStamp: !stamped },
                p.UserA
            );
            if (stamped) {
                Assert(res.length === BENCH_BATCH_SIZE, `NRP7 [${h.EngineLabel}] stamped batch must return ${BENCH_BATCH_SIZE} result sets`);
                Assert(res[0].length === 3, `NRP7 [${h.EngineLabel}] stamped batch must preserve UserA's 3 visible rows`);
            }
            samples.push(performance.now() - t0);
        }
        return samples;
    };

    await runTimedSingle(false, BENCH_WARMUP_ITERATIONS);
    await runTimedSingle(true, BENCH_WARMUP_ITERATIONS);

    const singleUnstamped = summarizeLatencies(await runTimedSingle(false, BENCH_SINGLE_ITERATIONS));
    const singleStamped = summarizeLatencies(await runTimedSingle(true, BENCH_SINGLE_ITERATIONS));
    const batchUnstamped = summarizeLatencies(await runTimedBatch(false, BENCH_BATCH_ITERATIONS));
    const batchStamped = summarizeLatencies(await runTimedBatch(true, BENCH_BATCH_ITERATIONS));

    const singleDeltaMs = Math.round((singleStamped.P50Ms - singleUnstamped.P50Ms) * 100) / 100;
    const batchDeltaMs = Math.round((batchStamped.P50Ms - batchUnstamped.P50Ms) * 100) / 100;

    console.log(
        `[NRP7 BENCHMARK][${h.EngineLabel}] ` +
        JSON.stringify({
            engine: h.EngineLabel,
            singleIterations: BENCH_SINGLE_ITERATIONS,
            singleUnstamped,
            singleStamped,
            singleP50DeltaMs: singleDeltaMs,
            batchIterations: BENCH_BATCH_ITERATIONS,
            batchSize: BENCH_BATCH_SIZE,
            batchUnstamped,
            batchStamped,
            batchP50DeltaMs: batchDeltaMs,
        })
    );

    Assert(
        singleStamped.P95Ms < 250,
        `NRP7 [${h.EngineLabel}] stamped single-statement p95 (${singleStamped.P95Ms}ms) exceeded 250ms budget`
    );
    Assert(
        batchStamped.P95Ms < 500,
        `NRP7 [${h.EngineLabel}] stamped 5-query batch p95 (${batchStamped.P95Ms}ms) exceeded 500ms budget`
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

export const NativeRLSProofSliceChecks: readonly NamedCheck[] = [
    {
        Id: 'native-rls-proof-slice.NRP1',
        Name: 'NRP1: Shared non-bypass login + max-2 pool reuse + 40 interleaved concurrent users + base-table RLS',
        RequiresMutation: true,
        Fn: nrp1ConcurrentPoolReuseAndBaseTable,
    },
    {
        Id: 'native-rls-proof-slice.NRP2',
        Name: 'NRP2: Unstamped fail-closed after pooled reuse + missed-path callback + ALS fallback & masking',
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
        Name: 'NRP7: Live latency benchmark (single-statement & 5-query batch, stamped vs unstamped)',
        RequiresMutation: true,
        Fn: nrp7LatencyBenchmarkStampedVsUnstamped,
    },
    {
        Id: 'native-rls-proof-slice.NRP8',
        Name: 'NRP8: Native RLS known-boundary & non-LEAKPROOF predicate behavior verification',
        RequiresMutation: true,
        Fn: nrp8KnownBoundaryAndLeakyPredicateVerification,
    },
];

for (const check of NativeRLSProofSliceChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
IntegrationCheckRegistry.Instance.RegisterLifecycle('native-rls-proof-slice', NativeRLSProofLifecycle);
