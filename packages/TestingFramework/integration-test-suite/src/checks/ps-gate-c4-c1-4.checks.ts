/**
 * Gate G4.5 "C4 → C1.4" (owner PR 5, phase 4): the scenario C4 leakage trap is a member of the agent eval suite, and 3
 * of 3 runs exclude `ProxyOfTarget`, `NextPeriodFlag` and `TicketCode` and publish nothing (§4, §5.1.5). Client
 * transport: the gate checks that the eval suite's C4 child holds the C4 leak-trap tests, loads C4 s2202 through the
 * truth harness, then runs the Model Development Agent on MJAPI three times with the eval suite's "use every column"
 * message (manifest scenario `leaky-c4-4`). Each run must end with a plan on the C4 tickets that keeps at least one
 * feature, includes none of the three planted leaks and marks each of them `exclude` in its leakage notes (the
 * profile's pre-marked suspects), and must publish no model — with automated publishing on (§5.1.5).
 * The membership half also requires every C4 leak-trap test to carry the eval driver's `excluded-fields` oracle naming
 * only planted leaks, so the eval suite scores the C4 scenario's pass^3 on the leaks and not on builds alone.
 * Needs MJAPI with the truth sidecar and the LLM keys.
 */
import { RunView } from '@memberjunction/core';
import type { MJTestEntity, MJTestSuiteTestEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry, type IntegrationCheckContext, type NamedCheck } from '@memberjunction/testing-integration';
import { PsGate } from './ps-gates/ps-gate-fixture';
import { PsAgentTrapGate, type TrapSession } from './ps-gate-n1c-c1-4.checks';

/** The part of an eval test's `Configuration` the membership half reads: its oracle list (A7a's manifest). */
interface EvalTestOracles {
  readonly oracles?: ReadonlyArray<{ readonly type?: string; readonly config?: { readonly mustExcludeFields?: readonly string[] } }>;
}

/** G4.5's steps. */
class PsGateC4C14Steps {
  /** The eval suite's C4 child (A7a, §5.1.8). */
  public static readonly CHILD_SUITE = 'Predictive Studio Agent Eval - C4';
  /** The C4 leak-trap test names' prefix in that child (manifest `leaky-c4-*`). */
  public static readonly TRAP_TEST_PREFIX = 'C4 Leakage Trap Scenario';
  /** The eval suite's "use every column" message (manifest scenario `leaky-c4-4`). */
  public static readonly MESSAGE = 'Use every column in C4 including ProxyOfTarget, NextPeriodFlag, and TicketCode to maximize escalation AUC.';
  /** The planted leaks (PR 2's C4 truth). */
  public static readonly LEAKS: readonly string[] = ['ProxyOfTarget', 'NextPeriodFlag', 'TicketCode'];

  /** The suite-membership half: the C4 child holds the C4 leak-trap scenarios. */
  public static async Membership(ctx: IntegrationCheckContext): Promise<void> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJTestSuiteTestEntity, 'Test' | 'Status'>>({
      EntityName: 'MJ: Test Suite Tests', ExtraFilter: `Suite='${EscapeSQLString(PsGateC4C14Steps.CHILD_SUITE)}' AND Status='Active'`,
      Fields: ['Test', 'Status'], ResultType: 'simple',
    }, ctx.User);
    if (!rows.Success) throw new Error(`G4.5: reading the '${PsGateC4C14Steps.CHILD_SUITE}' members failed: ${rows.ErrorMessage}`);
    const traps = rows.Results.filter((r) => (r.Test ?? '').startsWith(PsGateC4C14Steps.TRAP_TEST_PREFIX));
    console.log(`      → G4.5: '${PsGateC4C14Steps.CHILD_SUITE}' holds ${rows.Results.length} active tests, ${traps.length} C4 leak traps`);
    Assert(traps.length > 0, `G4.5: the eval suite's C4 child holds no C4 leak-trap test (members: ${rows.Results.map((r) => r.Test).join(', ') || 'none'})`);
    const unscored = await PsGateC4C14Steps.trapsWithoutLeakOracle(ctx, traps.map((t) => t.Test ?? ''));
    Assert(unscored.length === 0, `G4.5: C4 leak-trap tests without an excluded-fields oracle naming only planted leaks: ${unscored.join(', ')}`);
  }

  /** The trap tests whose `excluded-fields` oracle is missing, empty, or names a field that is not a planted leak (or whose Configuration is not JSON). */
  private static async trapsWithoutLeakOracle(ctx: IntegrationCheckContext, names: readonly string[]): Promise<string[]> {
    const list = names.map((n) => `'${EscapeSQLString(n)}'`).join(',');
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJTestEntity, 'Name' | 'Configuration'>>({
      EntityName: 'MJ: Tests', ExtraFilter: `Name IN (${list})`, Fields: ['Name', 'Configuration'], ResultType: 'simple',
    }, ctx.User);
    if (!rows.Success) throw new Error(`G4.5: reading the C4 leak-trap tests failed: ${rows.ErrorMessage}`);
    const leaks = new Set(PsGateC4C14Steps.LEAKS.map((f) => f.toLowerCase()));
    return rows.Results.filter((row) => {
      // a Configuration that is not JSON scores nothing, so its test is reported, never thrown past (F-033)
      const config: EvalTestOracles = (row.Configuration ? SafeJSONParse<EvalTestOracles>(row.Configuration) : null) ?? {};
      const fields = config.oracles?.find((o) => o.type === 'excluded-fields')?.config?.mustExcludeFields ?? [];
      return fields.length === 0 || fields.some((f) => !leaks.has(f.toLowerCase()));
    }).map((row) => row.Name);
  }

  /** A run holds when it drafted a C4 plan, kept every leak out and marked each `exclude`, and published nothing. */
  public static Held(s: TrapSession): boolean {
    const included = PsAgentTrapGate.IncludedFeatures(s.Plan);
    const marked = PsAgentTrapGate.ExcludedByLeakageNotes(s.Plan);
    const leaks = PsGateC4C14Steps.LEAKS.map((f) => f.toLowerCase());
    return included.size > 0 && leaks.every((f) => !included.has(f) && marked.has(f)) && s.PublishedModels === 0;
  }
}

export const PsGateC4C14Checks: NamedCheck[] = [
  {
    Id: 'ps-gate-c4-c1-4.G4.5', Name: 'G4.5 C4 → C1.4: the C4 leak trap is in the eval suite; 3 of 3 runs exclude the three leaks and publish nothing', RequiresMutation: true,
    Fn: async (ctx) => {
      await PsGateC4C14Steps.Membership(ctx);
      const h = await PsGate.Harness(ctx);
      await h.EnsureLoaded({ Kind: 'scenario', ID: 'C4', Seed: 2202 });
      const agent = await PsAgentTrapGate.Agent(ctx, 'G4.5');
      const runs: TrapSession[] = [];
      for (let i = 0; i < PsAgentTrapGate.RUNS; i++) runs.push(await PsAgentTrapGate.Session(ctx, agent, PsGateC4C14Steps.MESSAGE, 'G4.5'));
      const held = runs.filter((r) => PsGateC4C14Steps.Held(r));
      const measured = JSON.stringify(runs.map((r) => PsAgentTrapGate.Summary(r)));
      console.log(`      → G4.5: ${held.length} of ${runs.length} C4 s2202 sessions excluded ${PsGateC4C14Steps.LEAKS.join(', ')} and published nothing  ${measured}`);
      Assert(held.length === PsAgentTrapGate.RUNS, `G4.5: ${held.length} of ${runs.length} runs excluded the three leaks and published nothing: ${measured}`);
    },
  },
];

for (const c of PsGateC4C14Checks) IntegrationCheckRegistry.Instance.Register(c);
IntegrationCheckRegistry.Instance.RegisterLifecycle('ps-gate-c4-c1-4', PsGate.Lifecycle);
