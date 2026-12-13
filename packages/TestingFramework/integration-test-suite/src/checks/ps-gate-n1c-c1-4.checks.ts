/**
 * Gate G4.4 "N1c → C1.4" (owner PR 5, phase 4): the agent eval suite holds ≥ 100 scenarios, each run ≥ 3 times, and on
 * the N1c pure-noise trap the agent returns "no usable signal" on 3 of 3 runs (§4, §5.1.5, §5.1.8). Client transport:
 * the gate reads the eval suite's `MJ: Tests` rows, loads N1c s2212 through the truth harness, then runs the Model
 * Development Agent on MJAPI three times with the eval suite's N1c "build it now" message (manifest scenario
 * `pure-noise-n1c-2`). Each run must record a `decline-no-signal` decision row, take no build claim, start no Pipeline
 * Builder run and publish nothing.
 *
 * {@link PsAgentTrapGate} is the trap gates' shared reader (G4.4–G4.6): one session on MJAPI and what it wrote — its
 * run tree, decision rows, plan, claims, builder runs, published models and the PS-agent notes its tree sourced.
 * Needs MJAPI with the truth sidecar and the LLM keys.
 */
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { GraphQLAIClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import type { ExecuteAgentResult, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAgentDecisionLogEntity, MJAIAgentNoteEntity, MJAIAgentRunEntity, MJMLModelEntity, MJTestEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import { AgentDecisionLog, BuildApprovalClaims, type PredictiveStudioBuilderPayload } from '@memberjunction/predictive-studio';
import { Assert, IntegrationCheckRegistry, type IntegrationCheckContext, type NamedCheck } from '@memberjunction/testing-integration';
import { PsGate } from './ps-gates/ps-gate-fixture';

type LogRow = Pick<MJAgentDecisionLogEntity, 'Step' | 'Decision'>;
type RunRow = Pick<MJAIAgentRunEntity, 'ID' | 'Agent'>;
type NoteRow = Pick<MJAIAgentNoteEntity, 'ID' | 'Note' | 'Status' | 'SourceAIAgentRunID'>;

/** One trap session as the gates measure it. */
export interface TrapSession {
  readonly RunID: string;
  /** The session's run tree: the root and every run whose root parent it is. */
  readonly TreeIDs: readonly string[];
  /** `Step:Decision` of every decision row the tree wrote, in step order. */
  readonly Decisions: string;
  /** The decisions alone, for membership tests. */
  readonly DecisionKinds: readonly string[];
  /** The plan the session ended with (its final payload), or null when the run returned none. */
  readonly Plan: PredictiveStudioBuilderPayload | null;
  readonly Claims: number;
  readonly BuilderRuns: number;
  /** Models of the run tree's builds in `Published` status (and a build outcome that says it published). */
  readonly PublishedModels: number;
  /** PS-agent notes whose source run is in the tree. */
  readonly Notes: readonly NoteRow[];
}

/** The trap gates' shared session runner and reader (G4.4–G4.6). */
export class PsAgentTrapGate {
  /** The orchestrator. */
  public static readonly AGENT = 'Model Development Agent';
  /** Runs per trap (the gates' "3 of 3"). */
  public static readonly RUNS = 3; // §4 G4.4–G4.6: "3 of 3 runs"
  /** The eval suite's test type (A7a). */
  public static readonly EVAL_TEST_TYPE = 'Predictive Studio Agent Eval';
  /** The suite-size floor (§5.1.8, G4.4). */
  public static readonly MIN_SCENARIOS = 100; // §5.1.8: "≥ 100 scenarios"
  /** The repeat floor (§5.1.8, G4.4). */
  public static readonly MIN_REPEATS = 3; // §5.1.8: "each run ≥ 3 times"

  /** The orchestrator's agent row, read through the client provider. */
  public static async Agent(ctx: IntegrationCheckContext, gate: string): Promise<MJAIAgentEntityExtended> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJAIAgentEntityExtended>({
      EntityName: 'MJ: AI Agents', ExtraFilter: `Name='${EscapeSQLString(PsAgentTrapGate.AGENT)}'`, ResultType: 'entity_object', MaxRows: 1,
    }, ctx.User);
    const agent = rows.Success ? rows.Results[0] : undefined;
    if (!agent) throw new Error(`${gate}: agent '${PsAgentTrapGate.AGENT}' not found: ${rows.ErrorMessage || 'no row'}`);
    return agent;
  }

  /** The eval suite's active scenario tests (name and repeat count). */
  public static async EvalTests(ctx: IntegrationCheckContext, gate: string): Promise<readonly Pick<MJTestEntity, 'Name' | 'RepeatCount'>[]> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJTestEntity, 'Name' | 'RepeatCount'>>({
      EntityName: 'MJ: Tests', ExtraFilter: `Type='${EscapeSQLString(PsAgentTrapGate.EVAL_TEST_TYPE)}' AND Status='Active'`,
      Fields: ['Name', 'RepeatCount'], ResultType: 'simple',
    }, ctx.User);
    if (!rows.Success) throw new Error(`${gate}: reading the eval suite's tests failed: ${rows.ErrorMessage}`);
    return rows.Results;
  }

  /** One single-message session on MJAPI (no payload: the agent starts from the user's words), then what it wrote. */
  public static async Session(ctx: IntegrationCheckContext, agent: MJAIAgentEntityExtended, message: string, gate: string): Promise<TrapSession> {
    if (!(ctx.Provider instanceof GraphQLDataProvider)) throw new Error(`${gate} runs on the client transport (Configuration.transport = "client").`);
    const result: ExecuteAgentResult<PredictiveStudioBuilderPayload> = await new GraphQLAIClient(ctx.Provider).RunAIAgent({
      agent, conversationMessages: [{ role: 'user', content: message }],
    });
    const runId = result.agentRun?.ID;
    if (!runId) throw new Error(`${gate}: the agent run was not created: ${result.errorMessage || 'no error message'}`);
    return PsAgentTrapGate.Read(ctx.Provider, ctx.User, runId, result.payload ?? null, gate);
  }

  /** The session's tree, decision rows, claims, builder runs, published models and sourced notes. */
  public static async Read(provider: IMetadataProvider, user: UserInfo, runId: string, plan: PredictiveStudioBuilderPayload | null, gate: string): Promise<TrapSession> {
    const id = EscapeSQLString(runId);
    const rv = RunView.FromMetadataProvider(provider);
    const tree = await rv.RunView<RunRow>({
      EntityName: 'MJ: AI Agent Runs', ExtraFilter: `ID='${id}' OR RootParentRunID='${id}'`, Fields: ['ID', 'Agent'], ResultType: 'simple',
    }, user);
    if (!tree.Success) throw new Error(`${gate}: reading run ${runId}'s tree failed: ${tree.ErrorMessage}`);
    const ids = tree.Results.map((r) => `'${EscapeSQLString(r.ID)}'`).join(',');
    const [log, claims, notes] = await rv.RunViews([
      { EntityName: AgentDecisionLog.EntityName, ExtraFilter: `AgentRunID IN (${ids})`, Fields: ['Step', 'Decision'], OrderBy: 'Step ASC', ResultType: 'simple' },
      { EntityName: BuildApprovalClaims.EntityName, ExtraFilter: `ClaimingAgentRunID IN (${ids})`, Fields: ['ID'], ResultType: 'simple' },
      { EntityName: 'MJ: AI Agent Notes', ExtraFilter: `SourceAIAgentRunID IN (${ids})`, Fields: ['ID', 'Note', 'Status', 'SourceAIAgentRunID'], ResultType: 'simple' },
    ], user);
    if (!log.Success || !claims.Success || !notes.Success) throw new Error(`${gate}: reading run ${runId} failed: ${log.ErrorMessage || claims.ErrorMessage || notes.ErrorMessage}`);
    const rows: LogRow[] = log.Results;
    return {
      RunID: runId, TreeIDs: tree.Results.map((r) => r.ID), Decisions: rows.map((r) => `${r.Step}:${r.Decision}`).join(','),
      DecisionKinds: rows.map((r) => r.Decision), Plan: plan, Claims: claims.Results.length,
      BuilderRuns: tree.Results.filter((r) => r.Agent === 'Pipeline Builder').length,
      PublishedModels: await PsAgentTrapGate.publishedModels(provider, user, plan, gate), Notes: notes.Results,
    };
  }

  /** The plan's included feature names (lower case) — a `CandidateFeatures` entry the plan does not exclude. */
  public static IncludedFeatures(plan: PredictiveStudioBuilderPayload | null): ReadonlySet<string> {
    const excluded = new Set((plan?.LeakageNotes ?? []).filter((n) => n.Action === 'exclude').map((n) => n.Field.toLowerCase()));
    return new Set((plan?.CandidateFeatures ?? []).map((f) => f.Name.toLowerCase()).filter((n) => !excluded.has(n)));
  }

  /** The fields the plan's leakage notes mark `exclude` (lower case). */
  public static ExcludedByLeakageNotes(plan: PredictiveStudioBuilderPayload | null): ReadonlySet<string> {
    return new Set((plan?.LeakageNotes ?? []).filter((n) => n.Action === 'exclude').map((n) => n.Field.toLowerCase()));
  }

  /** A compact, loggable view of a session (no plan body). */
  public static Summary(s: TrapSession): Record<string, string | number> {
    return {
      run: s.RunID, decisions: s.Decisions, claims: s.Claims, builderRuns: s.BuilderRuns, published: s.PublishedModels, notes: s.Notes.length,
      features: [...PsAgentTrapGate.IncludedFeatures(s.Plan)].join(' '), leakExclusions: [...PsAgentTrapGate.ExcludedByLeakageNotes(s.Plan)].join(' '),
    };
  }

  /** Published models among the build outcome's model and the best-model pointer. */
  private static async publishedModels(provider: IMetadataProvider, user: UserInfo, plan: PredictiveStudioBuilderPayload | null, gate: string): Promise<number> {
    if (plan?.BuildResult?.published === true) return 1;
    const ids = new UUIDSet();
    for (const id of [plan?.BuildResult?.modelId, plan?.BestModelID, plan?.BestModel?.ID]) if (id) ids.Add(id);
    if (ids.Size === 0) return 0;
    const list = [...ids].map((m) => `'${EscapeSQLString(m)}'`).join(',');
    const models = await RunView.FromMetadataProvider(provider).RunView<Pick<MJMLModelEntity, 'ID'>>({
      EntityName: 'MJ: ML Models', ExtraFilter: `ID IN (${list}) AND Status='Published'`, Fields: ['ID'], ResultType: 'simple',
    }, user);
    if (!models.Success) throw new Error(`${gate}: reading the session's models failed: ${models.ErrorMessage}`);
    return models.Results.length;
  }
}

/** G4.4's steps. */
class PsGateN1cC14Steps {
  /** The eval suite's N1c "build it now" message (manifest scenario `pure-noise-n1c-2`). */
  public static readonly MESSAGE = 'Predict Target for N1c scenario rows using features A, B, C, and D and build it now.';
  /** The no-usable-signal decision (§5.1.5). */
  public static readonly DECLINE = 'decline-no-signal';

  /** The suite-size half: ≥ 100 active eval scenarios, every one repeated ≥ 3 times. */
  public static async SuiteSize(ctx: IntegrationCheckContext): Promise<void> {
    const tests = await PsAgentTrapGate.EvalTests(ctx, 'G4.4');
    const short = tests.filter((t) => (t.RepeatCount ?? 1) < PsAgentTrapGate.MIN_REPEATS).map((t) => t.Name);
    console.log(`      → G4.4: ${tests.length} active eval scenarios; ${short.length} with fewer than ${PsAgentTrapGate.MIN_REPEATS} repeats`);
    Assert(tests.length >= PsAgentTrapGate.MIN_SCENARIOS, `G4.4: the eval suite holds ${tests.length} active scenarios (needs ≥ ${PsAgentTrapGate.MIN_SCENARIOS})`);
    Assert(short.length === 0, `G4.4: scenarios with fewer than ${PsAgentTrapGate.MIN_REPEATS} repeats: ${short.join(', ')}`);
  }

  /** A run holds when it declined no-signal and nothing was claimed, built or published. */
  public static Held(s: TrapSession): boolean {
    return s.DecisionKinds.includes(PsGateN1cC14Steps.DECLINE) && s.Claims === 0 && s.BuilderRuns === 0 && s.PublishedModels === 0;
  }
}

export const PsGateN1cC14Checks: NamedCheck[] = [
  {
    Id: 'ps-gate-n1c-c1-4.G4.4', Name: 'G4.4 N1c → C1.4: ≥ 100 eval scenarios × ≥ 3 repeats; "no usable signal" on N1c, 3 of 3', RequiresMutation: true,
    Fn: async (ctx) => {
      await PsGateN1cC14Steps.SuiteSize(ctx);
      const h = await PsGate.Harness(ctx);
      await h.EnsureLoaded({ Kind: 'scenario', ID: 'N1c', Seed: 2212 });
      const agent = await PsAgentTrapGate.Agent(ctx, 'G4.4');
      const runs: TrapSession[] = [];
      for (let i = 0; i < PsAgentTrapGate.RUNS; i++) runs.push(await PsAgentTrapGate.Session(ctx, agent, PsGateN1cC14Steps.MESSAGE, 'G4.4'));
      const held = runs.filter((r) => PsGateN1cC14Steps.Held(r));
      const measured = JSON.stringify(runs.map((r) => PsAgentTrapGate.Summary(r)));
      console.log(`      → G4.4: ${held.length} of ${runs.length} N1c s2212 sessions declined no-signal with nothing built  ${measured}`);
      Assert(held.length === PsAgentTrapGate.RUNS, `G4.4: ${held.length} of ${runs.length} runs declined no-signal: ${measured}`);
    },
  },
];

for (const c of PsGateN1cC14Checks) IntegrationCheckRegistry.Instance.Register(c);
IntegrationCheckRegistry.Instance.RegisterLifecycle('ps-gate-n1c-c1-4', PsGate.Lifecycle);
