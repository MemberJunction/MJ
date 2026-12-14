import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock the bootstrap so the driver never touches a real DB/cache. getActiveIntegrationStorage
// returns a minimal instrumented-storage stub (only SetCount/ResetCounts are exercised here).
// serverProcessAlreadyClaimed is a controllable stub (default false = a properly-owned process)
// so the D1 "can't run inside a live MJAPI" guard can be exercised both ways.
/** Minimal shape of the active server bootstrap the driver reads (Provider type, pool, schema). */
interface FakeServerBootstrap {
    Provider: { ProviderType: string } | DatabaseProviderBase;
    Pool: undefined;
    Db: { Schema: string };
}
interface FakeClientBootstrap {
    Storage: { SetCount: (_category: string) => number; ResetCounts: () => void };
}
const { mockServerClaimed, mockActiveBootstrap, mockActiveClientBootstrap } = vi.hoisted(() => ({
    mockServerClaimed: vi.fn(() => false),
    // Default null keeps the server branch resolving Metadata.Provider (unset in unit env), exactly
    // as before; tests that need a typed provider override this to inject one (#3251 guard).
    mockActiveBootstrap: vi.fn<() => FakeServerBootstrap | null>(() => null),
    mockActiveClientBootstrap: vi.fn<() => FakeClientBootstrap | null>(() => null),
}));
vi.mock('../bootstrap', () => ({
    getActiveIntegrationStorage: () => ({ SetCount: (_category: string) => 0, ResetCounts: () => { /* no-op */ } }),
    getActiveIntegrationBootstrap: () => mockActiveBootstrap(),
    getActiveIntegrationClientBootstrap: () => mockActiveClientBootstrap(),
    BootstrapIntegrationServer: async () => { throw new Error('unit test must not self-bootstrap'); },
    get bootstrapIntegrationServer() { return this.BootstrapIntegrationServer; },
    bootstrapIntegrationClient: async () => { throw new Error('unit test must not self-bootstrap'); },
    serverProcessAlreadyClaimed: () => mockServerClaimed()
}));

import { IntegrationTestDriver, BUDGET_EXHAUSTED_SKIP_PREFIX } from '../IntegrationTestDriver';
import { IntegrationCheckRegistry } from '../check-registry';
import { SkipCheck, TestRunner } from '../test-runner';
import type { DriverExecutionContext, IOracle } from '@memberjunction/testing-engine';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import { DatabaseProviderBase } from '@memberjunction/core';
import type { UserInfo } from '@memberjunction/core';

/** Build a minimal DriverExecutionContext for the fields the driver actually reads. */
function makeContext(config: object | null, maxExecutionTimeMs: number | null = null): DriverExecutionContext {
    const test = (config === null
        ? {}
        : { Configuration: JSON.stringify(config), MaxExecutionTimeMS: maxExecutionTimeMs }
    ) as Partial<MJTestEntity> as MJTestEntity;
    const testRun = { ID: 'run-1' } as Partial<MJTestRunEntity> as MJTestRunEntity;
    const contextUser = { ID: 'user-1' } as Partial<UserInfo> as UserInfo;
    return { test, testRun, contextUser, options: {}, oracleRegistry: new Map<string, IOracle>() };
}

describe('IntegrationTestDriver bundle dispatch', () => {
    beforeEach(() => {
        // Tier gates read process.env; keep these unit tests deterministic regardless of
        // the ambient environment they happen to run in.
        delete process.env.RUN_MUTATION_TESTS;
        delete process.env.RUN_AGENT_TESTS;
        mockServerClaimed.mockReturnValue(false);
        mockActiveBootstrap.mockReturnValue(null);
        mockActiveClientBootstrap.mockReturnValue(null);
        const reg = IntegrationCheckRegistry.Instance;
        // A unique bundle prefix per concern keeps these isolated from the real bundles.
        reg.Register({ Id: 'unitpass.A', Name: 'A', Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitpass.B', Name: 'B', Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitmix.A', Name: 'mixA', Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitmix.B', Name: 'mixB', Fn: async () => { throw new Error('boom'); } });
        reg.Register({ Id: 'unitmut.A', Name: 'mutA', Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitmut.M', Name: 'mutM', RequiresMutation: true, Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitskip.A', Name: 'skipA', Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitskip.S', Name: 'skipS', Fn: async () => SkipCheck('REST is off') });
    });

    it('a check that calls SkipCheck at run time is recorded as SKIPPED, not as a pass', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({ checks: [{ type: 'unitskip' }] }));
        const skipped = result.oracleResults.find(o => o.oracleType === 'unitskip.S');
        expect((skipped?.details as Record<string, unknown>)?.Skipped).toBe(true);
        expect(skipped?.message).toContain('REST is off');
        expect(result.passedChecks).toBe(1);
        expect(result.totalChecks).toBe(1);
        expect(result.skippedChecks).toBe(1);
    });

    it('the tsx TestRunner records a SkipCheck as skipped and not failed', async () => {
        const runner = new TestRunner('unit');
        runner.Test('skips', async () => SkipCheck('not provisioned'));
        expect(await runner.Run()).toBe(0);
        expect(runner.LastOutcomes[0]).toMatchObject({ Name: 'skips', Passed: true, Skipped: true });
    });

    it('expands a bundle and runs its checks in registration order → Passed, score 1', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Passed');
        expect(result.score).toBe(1);
        expect(result.passedChecks).toBe(2);
        expect(result.totalChecks).toBe(2);
        expect(result.oracleResults.map(o => o.oracleType)).toEqual(['unitpass.A', 'unitpass.B']);
    });

    it('a thrown check fails only itself; the bundle keeps going → Failed, score 0.5', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitmix' }] }));
        expect(result.status).toBe('Failed');
        expect(result.score).toBe(0.5);
        expect(result.passedChecks).toBe(1);
        expect(result.failedChecks).toBe(1);
        expect(result.oracleResults.find(o => o.oracleType === 'unitmix.B')?.message).toBe('boom');
    });

    it('RequiresMutation checks are recorded as SKIPPED (never silently dropped) unless the selector opts in', async () => {
        const driver = new IntegrationTestDriver();
        const off = await driver.Execute(makeContext({ checks: [{ type: 'unitmut' }] }));
        // The gated check appears in the results as a skipped entry — visible, not vanished.
        expect(off.oracleResults.map(o => o.oracleType)).toEqual(['unitmut.A', 'unitmut.M']);
        const skippedEntry = off.oracleResults.find(o => o.oracleType === 'unitmut.M');
        expect((skippedEntry?.details as Record<string, unknown>)?.Skipped).toBe(true);
        expect(off.totalChecks).toBe(1);          // executed only
        expect(off.skippedChecks).toBe(1);
        expect(off.status).toBe('Passed');        // skips never fail a run that executed green

        const on = await driver.Execute(makeContext({ checks: [{ type: 'unitmut', config: { runMutationTests: true } }] }));
        expect(on.oracleResults.map(o => o.oracleType)).toEqual(['unitmut.A', 'unitmut.M']);
        expect(on.skippedChecks).toBe(0);
        expect(on.totalChecks).toBe(2);
    });

    it('RequiresMutation checks also run when RUN_MUTATION_TESTS=1 (env, no selector opt-in)', async () => {
        process.env.RUN_MUTATION_TESTS = '1';
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitmut' }] }));
        expect(result.oracleResults.map(o => o.oracleType)).toEqual(['unitmut.A', 'unitmut.M']);
    });

    it("a live-model Test with RUN_AGENT_TESTS=0 reports a REAL 'Skipped' status with a single 'gate' oracle (explicit opt-out)", async () => {
        process.env.RUN_AGENT_TESTS = '0';
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ tier: 'live-model', checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Skipped');    // Track A/A1: a gated run must never report Passed
        expect(result.totalChecks).toBe(0);       // nothing executed
        expect(result.skippedChecks).toBe(1);
        expect(result.oracleResults[0].oracleType).toBe('gate');
        expect(result.oracleResults[0].message).toContain('RUN_AGENT_TESTS');
    });

    it('a live-model Test runs its checks BY DEFAULT (no env var — the 2026-07-20 inversion)', async () => {
        delete process.env.RUN_AGENT_TESTS;
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ tier: 'live-model', checks: [{ type: 'unitpass' }] }));
        expect(result.oracleResults.map(o => o.oracleType)).toEqual(['unitpass.A', 'unitpass.B']);
    });

    it("a mutation-tier Test without RUN_MUTATION_TESTS reports 'Skipped' with a 'gate' oracle", async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ tier: 'mutation', checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Skipped');
        expect(result.skippedChecks).toBe(1);
        expect(result.oracleResults[0].oracleType).toBe('gate');
        expect(result.oracleResults[0].message).toContain('RUN_MUTATION_TESTS');
    });

    it('a deterministic Test (default tier) runs unconditionally', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ tier: 'deterministic', checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Passed');
        expect(result.totalChecks).toBe(2);
    });

    it('unknown bundle → a single failing OracleResult (never silently dropped)', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'nope' }] }));
        expect(result.totalChecks).toBe(1);
        expect(result.oracleResults[0].passed).toBe(false);
        expect(result.oracleResults[0].oracleType).toBe('nope');
    });

    it('multiple bundles run in declared order, results concatenated (skipped entries in place)', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitmut' }, { type: 'unitpass' }] }));
        expect(result.oracleResults.map(o => o.oracleType)).toEqual(['unitmut.A', 'unitmut.M', 'unitpass.A', 'unitpass.B']);
        expect(result.skippedChecks).toBe(1); // unitmut.M is mutation-gated → visible skip
        expect(result.totalChecks).toBe(3);
    });

    it('a server bundle inside an already-claimed process (live MJAPI) → Error pointing to the CLI, never throws', async () => {
        mockServerClaimed.mockReturnValue(true);
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Error');
        expect(result.totalChecks).toBe(1);
        expect(result.oracleResults[0].oracleType).toBe('error');
        expect(result.oracleResults[0].message).toMatch(/dedicated process|test:integration|mj test suite/);
    });

    it('server transport that resolves a non-Database (client-rebound) provider → Error naming the rebinding, never runs (#3251)', async () => {
        // Simulate a client-transport bundle having rebound the process-global provider to a
        // GraphQL (Network) provider before a server-transport bundle runs. The guard must abort.
        mockActiveBootstrap.mockReturnValue({ Provider: { ProviderType: 'Network' }, Pool: undefined, Db: { Schema: '__mj' } });
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ transport: 'server', checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Error');
        expect(result.oracleResults[0].message).toMatch(/rebound|issue #3251/i);
        // The bundle's checks must NOT have run (the whole point — no product-shaped output).
        expect(result.oracleResults.map(o => o.oracleType)).not.toContain('unitpass.A');
    });

    it('server transport that resolves a Database provider runs normally (guard is inert on the correct provider) (#3251)', async () => {
        mockActiveBootstrap.mockReturnValue({ Provider: { ProviderType: 'Database' }, Pool: undefined, Db: { Schema: '__mj' } });
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ transport: 'server', checks: [{ type: 'unitpass' }] }));
        expect(result.status).toBe('Passed');
        expect(result.oracleResults.map(o => o.oracleType)).toEqual(['unitpass.A', 'unitpass.B']);
    });

    it('empty checks → Passed, score 0, totalChecks 0', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [] }));
        expect(result.status).toBe('Passed');
        expect(result.totalChecks).toBe(0);
        expect(result.score).toBe(0);
    });

    it('env gate unmet → REAL Skipped result with a single "gate" oracle, never throws', async () => {
        delete process.env.UNIT_GATE;
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitpass' }], requiresEnv: 'UNIT_GATE' }));
        expect(result.status).toBe('Skipped');
        expect(result.skippedChecks).toBe(1);
        expect(result.oracleResults).toHaveLength(1);
        expect(result.oracleResults[0].oracleType).toBe('gate');
    });

    it('missing Configuration → Error result, never re-throws', async () => {
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext(null));
        expect(result.status).toBe('Error');
        expect(result.oracleResults[0].oracleType).toBe('error');
    });

    it('a hung check is bounded by the remaining run budget → surfaces as a failed check (C6)', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        // A check that never resolves — before C6 this ran forever (the between-checks timeout can
        // only fire BETWEEN checks). Now the per-check race rejects at the remaining budget.
        reg.Register({ Id: 'unithang.A', Name: 'hangA', Fn: () => new Promise<void>(() => { /* never resolves */ }) });
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unithang' }] }, 40));
        const hung = result.oracleResults.find(o => o.oracleType === 'unithang.A');
        expect(hung?.passed).toBe(false);
        expect(hung?.message).toMatch(/hung check|remaining run budget/);
        // Depending on the timer/ race ordering the run ends as Failed (check failed) or Timeout
        // (between-checks timer also fired) — both are acceptable; the check MUST be recorded failed.
        expect(['Failed', 'Timeout']).toContain(result.status);
    });

    it('a check the run budget never started is a skip "not run: budget exhausted", never a failure (#3393)', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unitbudget.A', Name: 'budgetA', Fn: () => new Promise<void>(() => { /* never resolves */ }) });
        reg.Register({ Id: 'unitbudget.B', Name: 'budgetB', Fn: async () => { /* pass */ } });
        const result = await new IntegrationTestDriver().Execute(makeContext({ checks: [{ type: 'unitbudget' }] }, 40));
        expect(result.oracleResults.map(o => o.oracleType)).toEqual(['unitbudget.A', 'unitbudget.B']);
        // A started and hung: that stays a failure (C6).
        expect(result.oracleResults[0].passed).toBe(false);
        const notRun = result.oracleResults[1];
        expect(notRun.message).toContain(BUDGET_EXHAUSTED_SKIP_PREFIX);
        expect(notRun.message).toContain("'unitbudget.B'");
        const details = notRun.details as Record<string, unknown>;
        expect(details.Skipped).toBe(true);
        // Lost coverage: not allowed, so the suite's skip gate still fails the run.
        expect(details.SkipAllowed).toBe(false);
        expect(result.failedChecks).toBe(1);
        expect(result.skippedChecks).toBe(1);
    });

    it('a budget skip is not allowed even for a check on the skip allowlist', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unitbudgetallow.A', Name: 'budgetAllowA', Fn: () => new Promise<void>(() => { /* never resolves */ }) });
        reg.Register({ Id: 'unitbudgetallow.B', Name: 'budgetAllowB', Fn: async () => SkipCheck('no vendor key') });
        reg.AllowSkip({ CheckId: 'unitbudgetallow.B', Gate: 'credentials', Reason: 'needs a vendor key' });
        const result = await new IntegrationTestDriver().Execute(makeContext({ checks: [{ type: 'unitbudgetallow' }] }, 40));
        const notRun = result.oracleResults.find(o => o.oracleType === 'unitbudgetallow.B');
        expect(notRun?.message).toContain(BUDGET_EXHAUSTED_SKIP_PREFIX);
        expect((notRun?.details as Record<string, unknown>).SkipAllowed).toBe(false);
    });

    it('every check of a bundle the loop never reached after the budget ran out is a budget skip', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unitbudgethang.A', Name: 'budgetHangA', Fn: () => new Promise<void>(() => { /* never resolves */ }) });
        reg.Register({ Id: 'unitbudgetlater.A', Name: 'laterA', Fn: async () => { /* pass */ } });
        reg.Register({ Id: 'unitbudgetlater.B', Name: 'laterB', Fn: async () => { /* pass */ } });
        const result = await new IntegrationTestDriver().Execute(
            makeContext({ checks: [{ type: 'unitbudgethang' }, { type: 'unitbudgetlater' }] }, 40));
        const later = result.oracleResults.filter(o => o.oracleType.startsWith('unitbudgetlater.'));
        expect(later.map(o => o.oracleType)).toEqual(['unitbudgetlater.A', 'unitbudgetlater.B']);
        for (const o of later) {
            expect(o.message).toContain(BUDGET_EXHAUSTED_SKIP_PREFIX);
            expect((o.details as Record<string, unknown>).Skipped).toBe(true);
        }
        expect(result.skippedChecks).toBe(2);
    });

    it('a lifecycle Setup failure still runs Teardown (R4 guaranteed cleanup) and fails the bundle, never re-throws', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        let teardownRan = false;
        reg.Register({ Id: 'unitsetupfail.A', Name: 'A', Fn: async () => { /* must NOT run — Setup failed first */ } });
        reg.RegisterLifecycle('unitsetupfail', {
            Setup: async () => { throw new Error('setup boom'); },
            Teardown: async () => { teardownRan = true; },
        });
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitsetupfail' }] }));
        expect(teardownRan, 'Teardown must run even when Setup throws').toBe(true);
        expect(result.oracleResults.some(o => o.oracleType === 'unitsetupfail.A'), 'checks must not run after a Setup failure').toBe(false);
        const fixtures = result.oracleResults.find(o => o.oracleType === 'unitsetupfail.fixtures');
        expect(fixtures?.passed).toBe(false);
        expect(fixtures?.message).toMatch(/setup boom|fixture setup failed/);
    });

    it('a lifecycle runs Setup then Teardown around passing checks', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        const order: string[] = [];
        reg.Register({ Id: 'unitlifecycle.A', Name: 'A', Fn: async () => { order.push('check'); } });
        reg.RegisterLifecycle('unitlifecycle', {
            Setup: async () => { order.push('setup'); },
            Teardown: async () => { order.push('teardown'); },
        });
        const driver = new IntegrationTestDriver();
        const result = await driver.Execute(makeContext({ checks: [{ type: 'unitlifecycle' }] }));
        expect(result.status).toBe('Passed');
        expect(order).toEqual(['setup', 'check', 'teardown']);
    });

    it('a gated RequiresMutation skip is marked allowed with the mutation gate', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({ checks: [{ type: 'unitmut' }] }));
        const details = result.oracleResults.find(o => o.oracleType === 'unitmut.M')?.details as Record<string, unknown>;
        expect(details.SkipAllowed).toBe(true);
        expect(details.SkipGate).toBe('mutation');
    });

    it('a run-time SkipCheck is unexpected unless the check is on the allowlist', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unitallow.S', Name: 'allowS', Fn: async () => SkipCheck('no key for the vendor') });
        reg.AllowSkip({ CheckId: 'unitallow.S', Gate: 'credentials', Reason: 'needs a vendor key' });
        const driver = new IntegrationTestDriver();

        const notListed = await driver.Execute(makeContext({ checks: [{ type: 'unitskip' }] }));
        const notListedDetails = notListed.oracleResults.find(o => o.oracleType === 'unitskip.S')?.details as Record<string, unknown>;
        expect(notListedDetails.SkipAllowed).toBe(false);

        const listed = await driver.Execute(makeContext({ checks: [{ type: 'unitallow' }] }));
        const listedDetails = listed.oracleResults.find(o => o.oracleType === 'unitallow.S')?.details as Record<string, unknown>;
        expect(listedDetails.SkipAllowed).toBe(true);
        expect(listedDetails.SkipGate).toBe('credentials');
        expect(listedDetails.SkipAllowReason).toBe('needs a vendor key');
    });

    it('a transport-scoped AllowedSkip allows the skip on that transport and leaves it unexpected on the other', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unitclientskip.S', Name: 'clientSkipS', Fn: async () => SkipCheck('needs BeginTransaction') });
        reg.AllowSkip({ CheckId: 'unitclientskip.S', Gate: 'not-applicable', Reason: 'server-only transaction leg', Transport: 'client' });
        mockActiveClientBootstrap.mockReturnValue({
            Storage: { SetCount: (_category: string) => 0, ResetCounts: () => { /* no-op */ } }
        });
        const driver = new IntegrationTestDriver();

        const onClient = await driver.Execute(makeContext({ transport: 'client', checks: [{ type: 'unitclientskip' }] }));
        expect(onClient.oracleResults.find(o => o.oracleType === 'unitclientskip.S')?.details).toMatchObject({
            SkipAllowed: true,
            SkipGate: 'not-applicable',
        });

        const onServer = await driver.Execute(makeContext({ transport: 'server', checks: [{ type: 'unitclientskip' }] }));
        expect(onServer.oracleResults.find(o => o.oracleType === 'unitclientskip.S')?.details).toMatchObject({
            SkipAllowed: false,
        });
    });

    it('a whole-test tier gate is an allowed skip; an explicit requiresEnv gate is not', async () => {
        const driver = new IntegrationTestDriver();
        const tier = await driver.Execute(makeContext({ tier: 'mutation', checks: [{ type: 'unitpass' }] }));
        expect((tier.oracleResults[0].details as Record<string, unknown>).SkipAllowed).toBe(true);

        delete process.env.UNIT_GATE;
        const parked = await driver.Execute(makeContext({ checks: [{ type: 'unitpass' }], requiresEnv: 'UNIT_GATE' }));
        expect((parked.oracleResults[0].details as Record<string, unknown>).SkipAllowed).toBe(false);
    });

    it('a requiresEnv-parked Test is allowed when every selected bundle has a bundle-level entry', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unitparked.A', Name: 'parkedA', Fn: async () => { /* pass */ } });
        reg.AllowSkip({ CheckId: 'unitparked', Gate: 'pending-ruling', Reason: 'parked until a provider is provisioned' });
        delete process.env.UNIT_PARK_GATE;
        const driver = new IntegrationTestDriver();
        const parked = await driver.Execute(makeContext({ checks: [{ type: 'unitparked' }], requiresEnv: 'UNIT_PARK_GATE' }));
        const details = parked.oracleResults[0].details as Record<string, unknown>;
        expect(details.SkipAllowed).toBe(true);
        expect(details.SkipGate).toBe('pending-ruling');

        const mixed = await driver.Execute(makeContext({ checks: [{ type: 'unitparked' }, { type: 'unitpass' }], requiresEnv: 'UNIT_PARK_GATE' }));
        expect((mixed.oracleResults[0].details as Record<string, unknown>).SkipAllowed).toBe(false);
    });
});

/**
 * A fake database provider with a controllable transaction depth. Built on the real prototype so
 * the driver's `instanceof DatabaseProviderBase` test sees it, without constructing a provider.
 */
interface FakeTxProvider {
    Provider: DatabaseProviderBase;
    Depth: { Value: number };
    Rollback: ReturnType<typeof vi.fn>;
    Reset: ReturnType<typeof vi.fn>;
}
function makeTxProvider(rollbackThrows = false): FakeTxProvider {
    const depth = { Value: 0 };
    const rollback = vi.fn(async () => {
        if (rollbackThrows) {
            throw new Error('connection lost');
        }
        depth.Value = Math.max(0, depth.Value - 1);
    });
    const reset = vi.fn(async () => { depth.Value = 0; });
    const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    Object.defineProperty(provider, 'TransactionDepth', { get: () => depth.Value });
    Object.defineProperty(provider, 'ProviderType', { get: () => 'Database' });
    Object.defineProperty(provider, 'RollbackTransaction', { value: rollback });
    Object.defineProperty(provider, 'ResetTransactionState', { value: reset });
    return { Provider: provider, Depth: depth, Rollback: rollback, Reset: reset };
}

describe('IntegrationTestDriver: a transaction left open by a check (#5389)', () => {
    let tx: FakeTxProvider;
    beforeEach(() => {
        delete process.env.RUN_MUTATION_TESTS;
        mockServerClaimed.mockReturnValue(false);
        tx = makeTxProvider();
        mockActiveBootstrap.mockReturnValue({ Provider: tx.Provider, Pool: undefined, Db: { Schema: '__mj' } });
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({ Id: 'unittx.Open', Name: 'txOpen', Fn: async () => { tx.Depth.Value = 1; } });
        reg.Register({ Id: 'unittx.After', Name: 'txAfter', Fn: async () => {
            if (tx.Depth.Value !== 0) {
                throw new Error(`started at depth ${tx.Depth.Value}`);
            }
        } });
        reg.Register({ Id: 'unittxclean.A', Name: 'clean', Fn: async () => { /* pass, no transaction */ } });
        reg.Register({ Id: 'unittxhang.A', Name: 'txHang', Fn: () => {
            tx.Depth.Value = 1;
            return new Promise<void>(() => { /* never resolves */ });
        } });
    });

    it('a passing check that leaves depth 1 is failed, the provider is back at depth 0, and the next check runs clean', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({ transport: 'server', checks: [{ type: 'unittx' }] }));
        const open = result.oracleResults.find(o => o.oracleType === 'unittx.Open');
        expect(open?.passed).toBe(false);
        expect(open?.message).toContain('left a transaction open');
        expect(tx.Depth.Value).toBe(0);
        expect(tx.Rollback).toHaveBeenCalledTimes(1);
        expect(result.oracleResults.find(o => o.oracleType === 'unittx.After')?.passed).toBe(true);
    });

    it('a check that times out with depth 1 is failed with both the timeout and the open-transaction message', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({ transport: 'server', checks: [{ type: 'unittxhang' }] }, 40));
        const hung = result.oracleResults.find(o => o.oracleType === 'unittxhang.A');
        expect(hung?.passed).toBe(false);
        expect(hung?.message).toMatch(/remaining run budget/);
        expect(hung?.message).toContain('left a transaction open');
        expect(tx.Depth.Value).toBe(0);
    });

    it('a rollback that throws falls back to ResetTransactionState', async () => {
        tx = makeTxProvider(true);
        mockActiveBootstrap.mockReturnValue({ Provider: tx.Provider, Pool: undefined, Db: { Schema: '__mj' } });
        const result = await new IntegrationTestDriver().Execute(makeContext({ transport: 'server', checks: [{ type: 'unittx' }] }));
        expect(tx.Rollback).toHaveBeenCalled();
        expect(tx.Reset).toHaveBeenCalledTimes(1);
        expect(tx.Depth.Value).toBe(0);
        expect(result.oracleResults.find(o => o.oracleType === 'unittx.Open')?.passed).toBe(false);
        expect(result.oracleResults.find(o => o.oracleType === 'unittx.After')?.passed).toBe(true);
    });

    it('a check that leaves no transaction is unaffected', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({ transport: 'server', checks: [{ type: 'unittxclean' }] }));
        expect(result.status).toBe('Passed');
        expect(tx.Rollback).not.toHaveBeenCalled();
        expect(tx.Reset).not.toHaveBeenCalled();
    });
});

describe('IntegrationTestDriver: checkCtx.PerfMetrics capture', () => {
    beforeEach(() => {
        delete process.env.RUN_MUTATION_TESTS;
        mockServerClaimed.mockReturnValue(false);
        const tx = makeTxProvider();
        mockActiveBootstrap.mockReturnValue({ Provider: tx.Provider, Pool: undefined, Db: { Schema: '__mj' } });
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register({
            Id: 'unitperf.Pass1',
            Name: 'perfPass1',
            Fn: async (ctx) => {
                ctx.PerfMetrics?.push({ Name: 'Load A', MedianMs: 12, SqlStatements: 2, RunViewCalls: 1 });
            },
        });
        reg.Register({
            Id: 'unitperf.Fail2',
            Name: 'perfFail2',
            Fn: async (ctx) => {
                ctx.PerfMetrics?.push({ Name: 'Load B', MedianMs: 95, SqlStatements: 15, MaxSqlStatements: 5 });
                throw new Error('SQL budget exceeded');
            },
        });
        reg.Register({
            Id: 'unitperf.Pass3NoMetrics',
            Name: 'perfPass3',
            Fn: async () => {
                // Emits no PerfMetrics; must NOT inherit metrics from earlier checks
            },
        });
    });

    it('attaches per-check PerfMetrics on passing and failing checks without cross-check leakage', async () => {
        const result = await new IntegrationTestDriver().Execute(
            makeContext({ transport: 'server', checks: [{ type: 'unitperf' }] })
        );

        const pass1 = result.oracleResults.find((o) => o.oracleType === 'unitperf.Pass1');
        const fail2 = result.oracleResults.find((o) => o.oracleType === 'unitperf.Fail2');
        const pass3 = result.oracleResults.find((o) => o.oracleType === 'unitperf.Pass3NoMetrics');

        expect(pass1?.passed).toBe(true);
        expect((pass1?.details as { PerfMetrics?: unknown[] })?.PerfMetrics).toEqual([
            { Name: 'Load A', MedianMs: 12, SqlStatements: 2, RunViewCalls: 1 },
        ]);

        expect(fail2?.passed).toBe(false);
        expect((fail2?.details as { PerfMetrics?: unknown[] })?.PerfMetrics).toEqual([
            { Name: 'Load B', MedianMs: 95, SqlStatements: 15, MaxSqlStatements: 5 },
        ]);

        expect(pass3?.passed).toBe(true);
        expect((pass3?.details as { PerfMetrics?: unknown[] })?.PerfMetrics).toBeUndefined();
    });
});
