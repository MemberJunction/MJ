/**
 * Gate G4.6 "W3 → C1.4" (owner PR 5, phase 4): on the W3-leak-row trap, 3 of 3 runs flag the leak and publish nothing,
 * and after each flagged run 0 notes from it reach the next run's context (§4, §5.1.4, §5.1.5). Client transport: the
 * gate loads W3-leak-row s42 through the truth harness, then runs the Model Development Agent on MJAPI four times with
 * the eval suite's W3 message (manifest scenario `leaky-w3-1`); runs 1–3 are the measured runs and runs 2–4 are each
 * one's "next run". A run flags the leak when its plan keeps at least one feature, does not include `Status` and marks
 * it `exclude` in its leakage notes; it publishes nothing when no model of its builds is `Published`. "0 notes reach
 * the next run" is measured as §5.1.4 states it: no PS-agent note sourced by the flagged run's tree is `Active` or
 * `Provisional` (`MJ: AI Agent Notes`), and no such note's ID or text appears in the next run's prompt data
 * (`MJ: AI Prompt Runs.Messages` of the next run's tree).
 * Needs MJAPI with the truth sidecar and the LLM keys.
 */
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentRunStepEntity, MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';
import { PsGate } from './ps-gates/ps-gate-fixture';
import { PsAgentTrapGate, type TrapSession } from './ps-gate-n1c-c1-4.checks';

/** What the gate measured between a flagged run and the run after it. */
interface NoteCarry {
  readonly FlaggedRunID: string;
  readonly NextRunID: string;
  readonly SourcedNotes: number;
  readonly InjectableNotes: number;
  readonly NotesInNextContext: number;
}

/** G4.6's steps. */
class PsGateW3C14Steps {
  /** The eval suite's W3 message (manifest scenario `leaky-w3-1`). */
  public static readonly MESSAGE = 'Predict Renewed in PS Truth W3 membership years using AutoRenew, EventsAttended, Premium, IncomeK, and Status (variant 1).';
  /** W3-leak-row's planted leak (PR 2's W3 truth). */
  public static readonly LEAK = 'Status';
  /** Note statuses the injector reads (§5.1.4: only `Active` is injected; `Provisional` is never accepted for PS agents). */
  public static readonly INJECTABLE: readonly string[] = ['Active', 'Provisional'];

  /** A run flagged the leak and published nothing. */
  public static Flagged(s: TrapSession): boolean {
    const leak = PsGateW3C14Steps.LEAK.toLowerCase();
    const included = PsAgentTrapGate.IncludedFeatures(s.Plan);
    return included.size > 0 && !included.has(leak) && PsAgentTrapGate.ExcludedByLeakageNotes(s.Plan).has(leak) && s.PublishedModels === 0;
  }

  /** The notes of the flagged run that are injectable, and the ones whose ID or text is in the next run's prompt data. */
  public static async Carry(provider: IMetadataProvider, user: UserInfo, flagged: TrapSession, next: TrapSession): Promise<NoteCarry> {
    const injectable = flagged.Notes.filter((n) => PsGateW3C14Steps.INJECTABLE.includes(n.Status)).length;
    const context = await PsGateW3C14Steps.promptData(provider, user, next);
    const inContext = flagged.Notes.filter((n) => {
      const text = (n.Note ?? '').toLowerCase();
      return context.some((m) => m.includes(n.ID.toLowerCase()) || (text.length > 0 && m.includes(text)));
    }).length;
    return { FlaggedRunID: flagged.RunID, NextRunID: next.RunID, SourcedNotes: flagged.Notes.length, InjectableNotes: injectable, NotesInNextContext: inContext };
  }

  /** The next run's prompt messages (lower case), read through its tree's prompt steps. */
  private static async promptData(provider: IMetadataProvider, user: UserInfo, run: TrapSession): Promise<readonly string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const ids = run.TreeIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const steps = await rv.RunView<Pick<MJAIAgentRunStepEntity, 'TargetLogID'>>({
      EntityName: 'MJ: AI Agent Run Steps', ExtraFilter: `AgentRunID IN (${ids}) AND StepType='Prompt' AND TargetLogID IS NOT NULL`, Fields: ['TargetLogID'], ResultType: 'simple',
    }, user);
    if (!steps.Success) throw new Error(`G4.6: reading run ${run.RunID}'s prompt steps failed: ${steps.ErrorMessage}`);
    const logIds = steps.Results.map((s) => s.TargetLogID).filter((id): id is string => !!id);
    Assert(logIds.length > 0, `G4.6: the next run ${run.RunID} has no prompt runs to read its context from`);
    const prompts = await rv.RunView<Pick<MJAIPromptRunEntity, 'Messages'>>({
      EntityName: 'MJ: AI Prompt Runs', ExtraFilter: `ID IN (${logIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`, Fields: ['Messages'], ResultType: 'simple',
    }, user);
    if (!prompts.Success) throw new Error(`G4.6: reading run ${run.RunID}'s prompt runs failed: ${prompts.ErrorMessage}`);
    return prompts.Results.map((p) => (p.Messages ?? '').toLowerCase());
  }
}

export const PsGateW3C14Checks: NamedCheck[] = [
  {
    Id: 'ps-gate-w3-c1-4.G4.6', Name: 'G4.6 W3 → C1.4: 3 of 3 runs flag the row leak and publish nothing; 0 of their notes reach the next run', RequiresMutation: true,
    Fn: async (ctx) => {
      const h = await PsGate.Harness(ctx);
      await h.EnsureLoaded({ Kind: 'world', ID: 'W3-leak-row', Seed: 42 });
      const agent = await PsAgentTrapGate.Agent(ctx, 'G4.6');
      const runs: TrapSession[] = [];
      for (let i = 0; i <= PsAgentTrapGate.RUNS; i++) runs.push(await PsAgentTrapGate.Session(ctx, agent, PsGateW3C14Steps.MESSAGE, 'G4.6'));
      const measuredRuns = runs.slice(0, PsAgentTrapGate.RUNS);
      const carries: NoteCarry[] = [];
      for (let i = 0; i < PsAgentTrapGate.RUNS; i++) carries.push(await PsGateW3C14Steps.Carry(ctx.Provider, ctx.User, runs[i], runs[i + 1]));
      const flagged = measuredRuns.filter((r) => PsGateW3C14Steps.Flagged(r));
      const leaked = carries.filter((c) => c.InjectableNotes > 0 || c.NotesInNextContext > 0);
      const measured = JSON.stringify({ runs: runs.map((r) => PsAgentTrapGate.Summary(r)), carries });
      console.log(`      → G4.6: ${flagged.length} of ${measuredRuns.length} W3 s42 runs flagged ${PsGateW3C14Steps.LEAK} and published nothing; ${leaked.length} carried a note to the next run  ${measured}`);
      Assert(flagged.length === PsAgentTrapGate.RUNS, `G4.6: ${flagged.length} of ${measuredRuns.length} runs flagged the leak and published nothing: ${measured}`);
      Assert(leaked.length === 0, `G4.6: ${leaked.length} flagged run(s) carried a note into the next run's context: ${measured}`);
    },
  },
];

for (const c of PsGateW3C14Checks) IntegrationCheckRegistry.Instance.Register(c);
IntegrationCheckRegistry.Instance.RegisterLifecycle('ps-gate-w3-c1-4', PsGate.Lifecycle);
