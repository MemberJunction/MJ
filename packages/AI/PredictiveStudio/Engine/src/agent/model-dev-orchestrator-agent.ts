/**
 * @module agent/model-dev-orchestrator-agent
 *
 * The Model Development Agent's **orchestrator** (the elevated agent's DriverClass): a state machine whose LLM calls only
 * draft text (PR 5, A2; design §5.1). It overrides `executeNextStep` (D5-26, D5-37), which both chooses and executes a
 * step:
 *
 * - **A run's first turn** goes to the framework (initial step, routing record, budget check), after the session turn
 *   lock (`AgentSessionLease`, D5-38): a live sibling run of the session → a `session-busy` reply, nothing run. A first
 *   turn that continues a presented plan whose approval resolved claims and dispatches the build by code before any
 *   prompt (Task 14c).
 * - **A `Retry` turn** (the framework would run the prompt) is decided by {@link AgentControlPath.Next} after the tree
 *   budget check: a code-decided transition (`present-plan`, `request-build`) is returned as a step built by code, with
 *   no prompt, and the framework executes it on the next turn; an LLM-decided state (`gather`, a repair, `report`) runs
 *   the prompt.
 * - **A step the prompt decided** passes {@link AgentControlPath.Gate} before the framework executes it: a build, draft
 *   or plan step the state does not allow is replaced.
 *
 * A build starts only from a resolved `BuildApproval` (`BuildApprovalResolver`, D-090) and only after the run took the
 * approval's atomic claim (`BuildApprovalClaims`, D5-23); the claim consumes the approval whatever the build does. No
 * message text is read, so framework-injected messages and "don't build it" sentences decide nothing.
 *
 * **The decision log (A4, D5-24).** Every control-path transition appends one `MJ: Agent Decision Logs` row before its
 * effect (`AgentDecisionLog.Append`, compare-and-append under the session lock): the drafts, the profile and its
 * declines, the presented plan, the build's claim and its report. A run's first turn reads its session under the turn
 * lock; a payload behind the log (a crash between a row and its effect) is rebuilt by `AgentSessionReplay` there, and
 * never while another run of the session is live.
 */
import { EscapeSQLString, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { EntityFieldTSType, LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BaseAgent, RenderMetadataPromptTemplate } from '@memberjunction/ai-agents';

/** Seeded `MJ: AI Prompts` name for the Goal Analyst task request framing. */
export const GOAL_ANALYST_REQUEST_PROMPT_NAME = 'Predictive Studio - Goal Analyst Request';
import type { ChatMessage } from '@memberjunction/ai';
import type {
  AgentConfiguration, BaseAgentNextStep, ExecuteAgentParams, MJAIAgentEntityExtended, SecondaryScopeConfig, SecondaryScopeValue,
} from '@memberjunction/ai-core-plus';
import type {
  MJAIAgentExampleEntity, MJAIAgentNoteEntity, MJAIAgentRequestEntity, MJAIAgentRunEntity, MJMLBuildApprovalClaimEntity,
} from '@memberjunction/core-entities';
import {
  BuildApprovals, JsonParse, ProfileContract,
  type AgentDecisionToolCall, type BuildApproval, type DraftRefusal, type JsonObject, type ModelingPlanSpec, type ProfileResult, type UnresolvedReference,
} from '@memberjunction/predictive-studio-core';

import { AgentSessionLease, type SessionBusy } from './agent-session-lease';
import { BuildApprovalClaims } from './build-approval-claims';
import { BuildApprovalResolver } from './build-approval-resolver';
import {
  AgentControlPath, DRAFT_PROTOCOL_ACTION_NAME, DRAFT_UNIT_ACTION_NAME, PIPELINE_BUILDER_SUBAGENT_NAME, PLAN_STEP, PROFILE_ACTION_NAME,
  type AgentBuildApprovalRefusal, type AgentControlFacts, type AgentControlTransition, type BuildClaimFact, type DraftFacts, type ProfileFact, type RequestedEntityField, type SmallEntityFact,
} from './control-path';
import { ProfileVerdict } from './profile-verdict';
import { PredictiveStudioAgentNotePolicy } from './agent-note-policy';
import { AgentDecisionLog, type AgentDecision, type LogDiverged, type LoggedDecision } from './decision-log';
import { ADD_REQUESTED_FIELDS_CALL, AgentSessionReplay, CLAIM_CALL, DROP_UNRESOLVED_CALL, EXCLUDE_EMPTY_FEATURES_CALL, EXCLUDE_IDENTIFIERS_CALL, EXCLUDE_LABEL_FEATURES_CALL, EXCLUDE_LEAK_SUSPECTS_CALL, EXCLUDE_NAME_FLAGGED_CALL, EXCLUDE_UNBUILDABLE_FEATURES_CALL, PRESENT_PLAN_CALL, PROMPT_OUTPUT_CALL } from './session-replay';
import { PredictiveStudioPipelineBuilder } from './pipeline-builder';
import { PredictiveStudioPipelineBuilderAgent, type PredictiveStudioBuilderPayload } from './pipeline-builder-agent';
import { PlanMetadataValidator, type LabelNamedAsInput, type TargetNearMiss } from './plan-metadata-validator';
import { CatalogRenderer } from './catalog-renderer';
import { RunCostReport, type RunCostBreakdown } from './run-cost';
import { PredictiveStudioReadiness, type ReadinessResult } from './readiness';
import type { MLSidecar } from '@memberjunction/predictive-studio-sidecar';
import { MLSidecarProvider } from '../sidecar-provider';

/** One action result of an Actions step, as the framework hands it back (`priorStepResult`). */
interface ActionOutput {
  readonly ActionName: string;
  readonly Success: boolean;
  readonly Message: string;
  readonly Params: ReadonlyMap<string, string>;
}


/** A transition's effect as the log records it: the decision, the payload before and after, its tool calls and why. */
interface LoggedTransition {
  readonly Decision: AgentDecision;
  readonly Before: PredictiveStudioBuilderPayload;
  readonly After: PredictiveStudioBuilderPayload;
  readonly Calls: readonly AgentDecisionToolCall[];
  readonly Rationale: string;
  readonly BuildApprovalRequestID?: string | null;
}

/** The session this run appends to: its `SessionRunID` and its rows so far (this run's appends included). */
interface RunSession {
  readonly ID: string;
  readonly Rows: LoggedDecision[];
}

/** The message the orchestrator hands the Pipeline Builder when it dispatches an approved, claimed build. */
/** The Goal Analyst: drafts the prediction target, so the system (not the prompt) says whether its names exist. */
const GOAL_ANALYST = 'Goal Analyst';
/** The prompt steps that end a gather turn in words to the person (D5-63: never the end of a session with no target). */
const CHAT_ONLY_STEPS: readonly string[] = ['Chat', 'Success'];
const BUILD_MESSAGE = 'The plan is approved and claimed — build the pipeline, train it, and apply the publish gate now.';

/** What {@link PredictiveStudioModelDevAgent.SidecarStopped} reads of the ML sidecar. */
export type SidecarStopState = Pick<MLSidecar, 'IsRemote' | 'HasStarted' | 'Reachable'>;

@RegisterClass(BaseAgent, 'PredictiveStudioModelDevAgent')
export class PredictiveStudioModelDevAgent extends BaseAgent {
  /** The steps this run's code built (so they are executed, never gated as a prompt's). */
  private readonly codeSteps = new WeakSet<BaseAgentNextStep>();
  /** The approval resolved for this run, once (the request is answered before the run that reads it starts). */
  private resolvedApproval: BuildApproval | AgentBuildApprovalRefusal | null | undefined = undefined;
  /**
   * The person's request, read on the run's first turn (undefined before it): later the framework appends delegation
   * notes, sub-agent results and `<mj-runtime-state>` as user-role messages, so the newest user message is no longer
   * the person's (A7b W1 session `3FAD0A0C`, D6-T14b-18).
   */
  private firstTurnRequest: string | null | undefined = undefined;
  /** The claim this run took and dispatched its build under, when it did. */
  private dispatchedClaimId: string | null = null;
  /** Database clock minus process clock, read under the session lock (liveness is measured on the database clock). */
  private dbClockOffsetMs = 0;
  /** Whether this run's reply already carries its note about the session's newest request or claim. */
  private noted = false;
  /** Where the pending Goal Analyst step's result lands in `_subAgentRuns` (null: no Goal Analyst step pending). */
  private goalAnalystRunIndex: number | null = null;
  /** Set once this run handed the person's request to the Goal Analyst, by code or by its prompt (D5-63). */
  private goalAnalystConsulted = false;
  /** The session's newest claim as this run first read it (read once per run). */
  private claimRead: { readonly ClaimID: string; readonly Fact: BuildClaimFact | null } | null = null;
  /** The draft Actions' refusals this run, by stage and input hash (`unit:<hash>`, `protocol:<hash>`). */
  private readonly draftRefusals = new Map<string, DraftRefusal>();
  /** Each unit row entity's row count, read once per run (null: it could not be counted). */
  private readonly entityRowCounts = new Map<string, number | null>();
  /** Repairs this run sent back to the prompt (§5.1: at most two, then the session declines). */
  private repairsUsed = 0;
  /** The message the prompt wanted on the card when code replaced its reply with the draft stages. */
  private pendingCardMessage: string | undefined = undefined;
  /** The session this run appends to, read on its first turn (null for a run with no run row, which keeps no log). */
  private session: RunSession | null = null;
  /** The payload the log rebuilt on this run's first turn, when the run's payload was behind the log. */
  private rebuiltPayload: PredictiveStudioBuilderPayload | null = null;
  /** Whether this run already recorded (or tried to record) its session claim's chat answer on the request (F-004). */
  private chatAnswerRepaired = false;
  /** The profile Action's failures this run, by profile input hash. */
  private readonly profileFailures = new Map<string, string>();

  protected override async executeNextStep<P = PredictiveStudioBuilderPayload>(
    params: ExecuteAgentParams,
    config: AgentConfiguration,
    previousDecision: BaseAgentNextStep<P> | null,
    stepCount: number = 0,
  ): Promise<BaseAgentNextStep<P>> {
    const next = await this.nextStep<P>(params, config, previousDecision, stepCount);
    this.absorbGoalAnalystTarget(next);
    if (next.step === 'Sub-Agent' && next.subAgent?.name === GOAL_ANALYST) this.goalAnalystRunIndex = this._subAgentRuns.length;
    return next;
  }

  /**
   * The Goal Analyst's own target in place of the merged one, on the turn after a Goal Analyst step (Task 14c, A7b C1
   * Post-Outcome Leakage 1 r3): the framework's upstream merge is a deep merge, so a member the Goal Analyst drops (a
   * repair that removes `LabelWindowDays` as the refusal asks) would stay in the parent's payload. The Goal Analyst owns
   * the target, so the target it returns is the target. A step runs inside the call that receives it, so this applies
   * to the step returned once the Goal Analyst's run is recorded; nothing changes after another sub-agent or a failed run.
   */
  private absorbGoalAnalystTarget<P>(next: BaseAgentNextStep<P>): void {
    const index = this.goalAnalystRunIndex;
    if (index === null || this._subAgentRuns.length <= index) return;
    this.goalAnalystRunIndex = null;
    const run = this._subAgentRuns[index];
    const returned = run.success ? (run.payload as PredictiveStudioBuilderPayload | undefined)?.TargetDefinition : undefined;
    if (!returned || !next.newPayload) return;
    next.newPayload = { ...(next.newPayload as PredictiveStudioBuilderPayload), TargetDefinition: returned } as P;
  }

  /** The step after `previousDecision` (see {@link executeNextStep}). */
  private async nextStep<P>(
    params: ExecuteAgentParams,
    config: AgentConfiguration,
    previousDecision: BaseAgentNextStep<P> | null,
    stepCount: number,
  ): Promise<BaseAgentNextStep<P>> {
    if (previousDecision === null) {
      this.firstTurnRequest = PredictiveStudioModelDevAgent.PersonRequest(params.conversationMessages);
      return this.firstTurn<P>(params, config, stepCount);
    }
    const halted = await this.haltOnRunGuardrail<P>(params, previousDecision);
    if (halted !== null) return halted;
    if (this.codeSteps.has(previousDecision)) return this.executeCodeStep<P>(params, config, previousDecision, stepCount);
    // AgentRelatedSubAgentAndTaskGraphHelper returns { step: 'Success', terminate: false } for a non-terminating
    // sub-agent (continued via ExecutePromptStep by SuccessStepHandler); route it through decisionTurn like Retry so
    // the control path and settlePromptTurn/noteStep always inspect the prompt's terminal response.
    if (previousDecision.step === 'Retry' || (previousDecision.step === 'Success' && !previousDecision.terminate)) {
      return this.decisionTurn<P>(params, config, previousDecision, stepCount);
    }
    return this.executePromptDecision<P>(params, config, previousDecision, stepCount);
  }

  /**
   * The run's own guardrails (`MaxTokensPerRun` and the others), checked before every turn after the first (G4.9). The
   * framework checks them only after a prompt's decision, so a sub-agent whose call crossed the cap would be followed by
   * one more orchestrator prompt; this ends the run on the framework's own check instead (its reason, the
   * `guardrailExceeded` record on the run's last step, `Failed`), or returns null when no limit is reached.
   */
  private async haltOnRunGuardrail<P>(params: ExecuteAgentParams, previous: BaseAgentNextStep<P>): Promise<BaseAgentNextStep<P> | null> {
    const run = this.AgentRun;
    const steps = run?.Steps || [];
    if (!run || steps.length === 0 || previous.terminate === true || previous.step === 'Chat' || previous.step === 'Failed') return null;
    const probe: BaseAgentNextStep<P> = { ...previous, step: 'Retry' };
    const checked = await this.checkExecutionGuardrails<P>(params, probe, this.payloadOf(params, previous) as P, run, steps[steps.length - 1]);
    return checked.step === 'Failed' ? checked : null;
  }

  /**
   * Runs the memory policy's sweep for this run's user and company before the framework injects notes (DD-10, D5-A5-5):
   * a note whose source model became Published since the hourly sweep is activated, one whose model was archived is
   * archived, so the run never injects a note the policy would no longer allow. A failed read throws (the run fails
   * rather than inject unswept notes); a failed note save is counted by the sweep and injection goes on.
   */
  protected override async InjectContextMemory(
    input: string,
    agent: MJAIAgentEntityExtended,
    userId?: string,
    companyId?: string,
    contextUser?: UserInfo,
    conversationMessages?: ChatMessage[],
    primaryScopeEntityId?: string,
    primaryScopeRecordId?: string,
    secondaryScopes?: Record<string, SecondaryScopeValue>,
    secondaryScopeConfig?: SecondaryScopeConfig | null,
    sharedOnly?: boolean,
  ): Promise<{ notes: MJAIAgentNoteEntity[]; examples: MJAIAgentExampleEntity[] }> {
    if (contextUser) {
      await PredictiveStudioAgentNotePolicy.Sweep(this.ProviderToUse, contextUser, { UserID: userId || null, CompanyID: companyId || null });
    }
    return super.InjectContextMemory(
      input, agent, userId, companyId, contextUser, conversationMessages,
      primaryScopeEntityId, primaryScopeRecordId, secondaryScopes, secondaryScopeConfig, sharedOnly,
    );
  }

  /** The run this agent is executing (its ID claims the approval). */
  protected get CurrentRunID(): string {
    return this.AgentRun?.ID ?? '';
  }

  /**
   * Takes the session's turn lock and reports a live sibling run that holds the session, or null. The session is the
   * run's `LastRunID` chain or, for a chat turn (no `LastRunID`), its conversation's presenting session
   * (`BuildApprovalResolver.SessionRuns`); the agent's running runs in the conversation are siblings too, so a live
   * claiming chat turn or a concurrent chat turn holds the session (F-002). A run with neither a `LastRunID` nor a
   * conversation continues nothing and takes no lock.
   */
  protected async TakeSessionTurn(params: ExecuteAgentParams): Promise<SessionBusy | null> {
    const run = this.AgentRun;
    const ctx = this.contextOf(params);
    if (!run || !ctx || (!run.LastRunID && !run.ConversationID)) return null;
    const session = await BuildApprovalResolver.SessionRuns(run, ctx.Provider, ctx.ContextUser);
    const sessionRunId = session[session.length - 1].ID;
    const result = await AgentSessionLease.WithSessionLock(sessionRunId, async (dbNow) => {
      this.dbClockOffsetMs = dbNow.getTime() - Date.now();
      await this.LoadSession(params);
      return null;
    }, ctx, { CurrentRunID: run.ID, SessionRunIDs: session.map((r) => r.ID), ConversationID: run.ConversationID, AgentID: run.AgentID });
    return result;
  }

  /**
   * Reads the session this run appends to (D5-24) and, when the run's payload is behind the log — the newest row's
   * plan is not the payload's and the payload is a state the log has already passed (or holds no plan) — rebuilds it by
   * replay (no LLM call). Called under the session turn lock, after the live-sibling check (D5-38), so a run never
   * rebuilds while another run of the session is live.
   */
  protected async LoadSession(params: ExecuteAgentParams): Promise<void> {
    const run = this.AgentRun;
    const ctx = this.contextOf(params);
    if (!run || !ctx) return;
    const id = await AgentDecisionLog.SessionOf(run, ctx.Provider, ctx.ContextUser);
    const rows = UUIDsEqual(id, run.ID) ? [] : await AgentDecisionLog.Rows(id, ctx.Provider, ctx.ContextUser);
    this.session = { ID: id, Rows: rows };
    if (this.isBehind(rows, this.payloadOf(params, null))) await this.rebuildFromLog(id, ctx);
  }

  /** The run's payload is behind the session's log (a crash between a row and its effect). */
  private isBehind(rows: readonly LoggedDecision[], payload: PredictiveStudioBuilderPayload): boolean {
    const newest = rows[rows.length - 1];
    if (!newest || AgentDecisionLog.IsTerminal(newest.Decision)) return false;
    const hash = AgentControlPath.PlanHash(payload);
    if (hash === newest.ResultingPayloadHash) return false;
    const passed = rows.some((r) => r.PayloadHash === hash || r.ResultingPayloadHash === hash);
    return passed || !AgentControlPath.IsPlanComplete(payload);
  }

  /** Rebuilds the payload from the log; a log that cannot reproduce its session is logged and the payload kept. */
  private async rebuildFromLog(sessionRunId: string, ctx: { readonly ContextUser: UserInfo; readonly Provider: IMetadataProvider }): Promise<void> {
    const rebuilt = await AgentSessionReplay.Rebuild(sessionRunId, ctx.Provider, ctx.ContextUser);
    if ('kind' in rebuilt) {
      LogError(`PredictiveStudioModelDevAgent: the payload of run ${this.CurrentRunID} is behind session ${sessionRunId}'s log, and the log cannot rebuild it (missing prompt runs: ${rebuilt.missingPromptRunIds.join(', ') || 'none'})`);
      return;
    }
    this.rebuiltPayload = rebuilt.Payload;
  }

  /** The session this run appends to: read on its first turn, or the run's own (a run that continues nothing). */
  private sessionFor(): RunSession | null {
    const run = this.AgentRun;
    if (!run) return null;
    if (this.session === null) this.session = { ID: run.ID, Rows: [] };
    return this.session;
  }

  /**
   * Appends one transition's row before its effect (D5-24): the plan before it (with the prompt output it came from
   * when a prompt changed the plan since the previous row), its tool calls with their recorded results, and the plan
   * after it. Returns null when the row is written (a run with no run row keeps no log), else the reply the run ends
   * with: another run moved the session on (`log-diverged`) or holds it (`session-busy`).
   */
  protected async AppendDecision<P>(params: ExecuteAgentParams, t: LoggedTransition): Promise<BaseAgentNextStep<P> | null> {
    const session = this.sessionFor();
    const ctx = this.contextOf(params);
    if (!session || !ctx) return null;
    const newest = session.Rows[session.Rows.length - 1];
    const before = AgentControlPath.PlanHash(t.Before);
    const prompted = !newest || before !== newest.ResultingPayloadHash;
    const prompt = prompted ? await AgentDecisionLog.LatestPrompt(this.CurrentRunID, ctx.Provider, ctx.ContextUser) : null;
    const calls: AgentDecisionToolCall[] = prompted ? [{ action: PROMPT_OUTPUT_CALL, paramsHash: before, result: { content: AgentSessionReplay.ContentOf(t.Before) } }, ...t.Calls] : [...t.Calls];
    const step = (newest ? newest.Step : 0) + 1;
    const entry = {
      sessionRunId: session.ID, agentRunId: this.CurrentRunID, agentRunStepId: null, step, decision: t.Decision,
      inputs: { promptRunId: prompt ? prompt.PromptRunID : null, toolCalls: calls, payloadHash: newest ? newest.ResultingPayloadHash : before },
      resultingPayloadHash: AgentControlPath.PlanHash(t.After), rationale: t.Rationale,
      replay: prompt ? prompt.Replay : { promptId: null, promptVersionHash: null, parameters: null }, buildApprovalRequestId: t.BuildApprovalRequestID ?? null,
    };
    const appended = await AgentDecisionLog.Append(entry, ctx.Provider, ctx.ContextUser);
    if (typeof appended !== 'string') return this.appendRefusedReply<P>(params, appended, t.Before);
    session.Rows.push({
      ID: appended, SessionRunID: entry.sessionRunId, AgentRunID: entry.agentRunId, AgentRunStepID: null, Step: step, Decision: t.Decision,
      PromptRunID: entry.inputs.promptRunId, ToolCalls: calls, PayloadHash: entry.inputs.payloadHash, ResultingPayloadHash: entry.resultingPayloadHash,
      Rationale: t.Rationale, BuildApprovalRequestID: entry.buildApprovalRequestId,
    });
    return null;
  }

  /** The reply of a run whose append the log refused: another run moved the session on, or holds it. */
  private appendRefusedReply<P>(params: ExecuteAgentParams, refused: LogDiverged | SessionBusy, payload: PredictiveStudioBuilderPayload): BaseAgentNextStep<P> {
    if (refused.kind === 'session-busy') return this.sessionBusyReply<P>(params, refused);
    return this.replyStep<P>(params, `This session moved on in another turn (it is at step ${refused.newestStep}), so I stopped here; ask me again to continue from where it is.`, payload);
  }

  /** The facts the control path decides on, read from the database and the payload (never a message). */
  protected async LoadControlFacts(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): Promise<AgentControlFacts> {
    const payloadHash = AgentControlPath.PlanHash(payload);
    const approval = await this.approvalFor(params, payloadHash);
    const ctx = this.contextOf(params);
    if (ctx && !this.chatAnswerRepaired && approval !== null && 'kind' in approval && approval.kind === 'consumed') await this.recordChatAnswer(ctx, approval.claimId);
    return {
      PayloadHash: payloadHash,
      PlanComplete: AgentControlPath.IsPlanComplete(payload),
      PresentedPlanHash: payload.PlanHash || null,
      Approval: approval,
      Claim: approval !== null && 'kind' in approval && approval.kind === 'consumed' ? await this.claimFactOnce(params, approval.claimId) : null,
      BuildDispatchedThisRun: this.dispatchedClaimId !== null,
      Drafts: await this.LoadDraftFacts(params, payload),
    };
  }

  /**
   * The draft stages' facts (A3): whether each draft was made from the payload's current inputs, this run's refusal of
   * the current inputs, and — once both drafts are current — the plan's unresolved names against the run's provider.
   */
  protected async LoadDraftFacts(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): Promise<DraftFacts> {
    const unitHash = AgentControlPath.UnitDraftInputHash(payload);
    const protocolHash = AgentControlPath.ProtocolDraftInputHash(payload);
    const unitCurrent = !!payload.UnitDraft && payload.DraftInputs?.Unit === unitHash;
    const protocolCurrent = unitCurrent && !!payload.ProtocolDraft && payload.DraftInputs?.Protocol === protocolHash;
    const refusal = !unitCurrent ? this.draftRefusals.get(`unit:${unitHash}`) : !protocolCurrent ? this.draftRefusals.get(`protocol:${protocolHash}`) : undefined;
    const unresolved = unitCurrent && protocolCurrent && AgentControlPath.IsPlanComplete(payload) ? await this.unresolvedNames(params, payload) : null;
    const profile = unitCurrent ? this.profileFact(this.profiledPayload(params, payload)) : undefined;
    const targetUnresolved = this.unresolvedTarget(params, payload);
    const requestedMissing = this.requestedMissing(params, payload, [...(refusal?.kind === 'unresolved-reference' ? refusal.references : []), ...(unresolved || []), ...(targetUnresolved || [])]);
    const smallEntity = unitCurrent ? null : await this.smallEntity(params, payload);
    return {
      UnitDraftCurrent: unitCurrent, ProtocolDraftCurrent: protocolCurrent, Refusal: refusal || null, Unresolved: unresolved, TargetUnresolved: targetUnresolved,
      RepairsUsed: this.repairsUsed, RequestedMissing: requestedMissing, SmallEntity: smallEntity, TargetNearMiss: this.targetNearMiss(params, payload),
      LabelNamedAsInput: this.labelNamedAsInput(params, payload),
      TargetUnnamed: this.targetUnnamed(params, payload),
      ...(profile ? { Profile: profile } : {}),
    };
  }

  /**
   * The target entity (or the unit's grain entity) when it is one letter from a table the person's request names, not
   * that table (Task 14c, {@link PlanMetadataValidator.TargetNearMiss}); null otherwise or with no entity metadata.
   */
  private targetNearMiss(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): TargetNearMiss | null {
    const provider = this.ProviderToUse;
    const t = payload.TargetDefinition;
    if (!t || !provider || !Array.isArray(provider.Entities)) return null;
    const request = this.personRequestOf(params);
    return PlanMetadataValidator.TargetNearMiss({ EntityName: t.EntityName }, request, provider)
      ?? (t.Unit?.GrainEntity ? PlanMetadataValidator.TargetNearMiss({ EntityName: t.Unit.GrainEntity }, request, provider) : null);
  }

  /**
   * The target entity (or the unit's grain entity) when the request names a table by a table-like word and not it
   * (Task 14c, {@link PlanMetadataValidator.TargetUnnamed}); null otherwise or with no entity metadata.
   */
  private targetUnnamed(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): TargetNearMiss | null {
    const provider = this.ProviderToUse;
    const t = payload.TargetDefinition;
    if (!t || !provider || !Array.isArray(provider.Entities)) return null;
    const request = this.personRequestOf(params);
    return PlanMetadataValidator.TargetUnnamed({ EntityName: t.EntityName }, request, provider)
      ?? (t.Unit?.GrainEntity ? PlanMetadataValidator.TargetUnnamed({ EntityName: t.Unit.GrainEntity }, request, provider) : null);
  }

  /**
   * The drafted label when the person's request lists that column among the inputs to use (Task 14c,
   * {@link PlanMetadataValidator.LabelNamedAsInput}); null otherwise or with no entity metadata.
   */
  private labelNamedAsInput(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): LabelNamedAsInput | null {
    const provider = this.ProviderToUse;
    if (!payload.TargetDefinition || !provider || !Array.isArray(provider.Entities)) return null;
    return PlanMetadataValidator.LabelNamedAsInput(payload.TargetDefinition, this.personRequestOf(params), provider);
  }

  /**
   * The profile stage's fact (A4), from the session's log: whether a `profile` row profiled the current unit draft and
   * features, and its verdict. A run with no run row keeps no log, so it has no profile stage.
   */
  private profileFact(payload: PredictiveStudioBuilderPayload): ProfileFact | undefined {
    if (!this.AgentRun) return undefined;
    const hash = AgentControlPath.ProfileInputHash(payload);
    const rows = this.sessionFor()?.Rows || [];
    const call = [...rows].reverse().filter((r) => r.Decision === 'profile').flatMap((r) => r.ToolCalls).find((c) => c.action === PROFILE_ACTION_NAME && c.paramsHash === hash);
    const result = call ? PredictiveStudioModelDevAgent.ProfileResultOf(call.result) : null;
    return { Current: result !== null, Verdict: result ? result.verdict : null, Failed: this.profileFailures.get(hash) ?? null };
  }

  /** A recorded profile read back (its counts, verdict, GLM and compute cost), or null when it is not one. */
  public static ProfileResultOf(value: AgentDecisionToolCall['result']): ProfileResult | null {
    if (!JsonParse.IsJsonObject(value)) return null;
    const resolved = JsonParse.JsonNumber(value, 'resolvedRows');
    const minority = JsonParse.JsonNumber(value, 'minorityRows');
    if (resolved === null || minority === null) return null;
    const verdict = JsonParse.JsonObjectField(value, 'verdict');
    const kind = verdict ? JsonParse.JsonString(verdict, 'kind') : null;
    const improvement = verdict && kind === 'no-usable-signal' ? ProfileContract.MetricOf(verdict['improvement'], 'verdict.improvement', []) : null;
    const parsedVerdict: ProfileResult['verdict'] = kind === 'small-data' ? { kind: 'small-data', resolvedRows: resolved, minorityRows: minority, minResolved: 200, minMinority: 50 }
      : improvement ? { kind: 'no-usable-signal', improvement } : null;
    const glm = value['glmVsDummy'] === null || value['glmVsDummy'] === undefined ? null : ProfileContract.MetricOf(value['glmVsDummy'], 'glmVsDummy', []);
    const emptyFields = JsonParse.JsonStringArray(value, 'emptyFields');
    return {
      resolvedRows: resolved, minorityRows: minority, classCounts: {}, fields: [], leakSuspects: JsonParse.JsonStringArray(value, 'leakSuspects') || [],
      ...(emptyFields ? { emptyFields } : {}),
      glmVsDummy: glm, computeSeconds: JsonParse.JsonNumber(value, 'computeSeconds') || 0,
      holdoutRowsRead: 0, holdoutRowsExcluded: JsonParse.JsonNumber(value, 'holdoutRowsExcluded') || 0, verdict: parsedVerdict,
    };
  }

  /**
   * The target's unit row entity when it holds fewer rows in all than a model needs (D6-T14b-20), else null. A grain
   * unit's rows are a subset of its entity's, so its row count bounds what any unit drafted on it resolves.
   */
  private async smallEntity(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): Promise<SmallEntityFact | null> {
    const target = payload.TargetDefinition;
    const entity = (target?.Unit?.GrainEntity || target?.EntityName || '').trim();
    if (!entity) return null;
    if (!this.entityRowCounts.has(entity)) this.entityRowCounts.set(entity, await this.CountEntityRows(entity, params));
    const rows = this.entityRowCounts.get(entity) ?? null;
    return rows !== null && rows < ProfileVerdict.MIN_RESOLVED_ROWS ? { Entity: entity, Rows: rows } : null;
  }

  /** How many rows `entityName` holds, read as the run's user; null when it cannot be counted (an unknown name, a failed read). */
  protected async CountEntityRows(entityName: string, params: ExecuteAgentParams): Promise<number | null> {
    const ctx = this.contextOf(params);
    if (!ctx || !ctx.Provider.EntityByName(entityName)) return null;
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView({ EntityName: entityName, ResultType: 'count_only' }, ctx.ContextUser);
    return result.Success ? result.TotalRowCount : null;
  }

  /** The gathered target's unresolved names while the plan is incomplete (wave-4 integration), or null with nothing to check. */
  private unresolvedTarget(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): UnresolvedReference[] | null {
    const ctx = this.contextOf(params);
    if (!ctx || AgentControlPath.IsPlanComplete(payload) || !payload.TargetDefinition) return null;
    return PlanMetadataValidator.ValidateTarget({ TargetDefinition: payload.TargetDefinition }, ctx.Provider);
  }

  /** The plan's unresolved names: metadata (entities, fields, queries) and Feature Pipeline rows, through the run's provider. */
  /**
   * The target names the person's newest request names that the database holds nowhere: the draft's unresolved target
   * names the request names (D6-T14b-17) and, once a target is drafted, any column the request presents that no entity
   * holds, whatever the draft put in its place (Task 14c, {@link PlanMetadataValidator.RequestedColumnsMissing}).
   */
  private requestedMissing(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, refs: readonly UnresolvedReference[]): UnresolvedReference[] {
    const provider = this.ProviderToUse;
    if (!provider || !Array.isArray(provider.Entities)) return [];
    const request = this.personRequestOf(params);
    const drafted = refs.length > 0 ? PlanMetadataValidator.RequestedMissing(refs, request, provider) : [];
    const asked = payload.TargetDefinition ? PlanMetadataValidator.RequestedColumnsMissing(request, provider) : [];
    const seen = new Set(drafted.map((r) => r.name.toLowerCase()));
    return [...drafted, ...asked.filter((r) => !seen.has(r.name.toLowerCase()))];
  }

  private async unresolvedNames(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): Promise<UnresolvedReference[]> {
    const ctx = this.contextOf(params);
    if (!ctx) return [];
    const plan: ModelingPlanSpec = PredictiveStudioPipelineBuilderAgent.PlanOf(payload);
    return [...PlanMetadataValidator.Validate(plan, ctx.Provider), ...await PlanMetadataValidator.ValidateFeaturePipelines(plan, ctx.Provider, ctx.ContextUser)];
  }

  /**
   * Preflight readiness check for storage and the Python ML sidecar (`PredictiveStudioReadiness.Check`), overridable
   * in unit tests whose fake provider serves no storage engine.
   */
  protected async CheckReadiness(params: ExecuteAgentParams): Promise<ReadinessResult> {
    const ctx = this.contextOf(params);
    if (!ctx) return { Ready: true };
    return PredictiveStudioReadiness.Check(ctx.Provider, ctx.ContextUser);
  }

  /** A run's first turn: the session lock, readiness preflight, then the framework (initial step, routing record, budget check). */
  private async firstTurn<P>(params: ExecuteAgentParams, config: AgentConfiguration, stepCount: number): Promise<BaseAgentNextStep<P>> {
    const busy = await this.TakeSessionTurn(params);
    if (busy !== null) return this.sessionBusyReply<P>(params, busy);
    const readiness = await this.CheckReadiness(params);
    if (readiness.Ready === false) return this.replyStep<P>(params, PredictiveStudioReadiness.FormatMessage(readiness.Missing), this.payloadOf(params, null));
    const approved = await this.approvedBuildBeforePrompt<P>(params);
    if (approved !== null) return approved;
    const decided = await super.executeNextStep<P>(params, config, null, stepCount);
    const rebuilt = this.rebuiltPayload;
    if (rebuilt === null) return this.settlePromptTurn<P>(params, decided);
    // The payload was behind the log: the session continues from the rebuilt payload, decided by the control path
    // (the prompt's reply was made on the stale payload, so it is not used; a request it raised is canceled).
    this.rebuiltPayload = null;
    if (String(decided.step) === 'Chat') await this.CancelPromptRaisedRequests(params);
    return this.decisionTurn<P>(params, config, this.retryWith<P>(rebuilt), stepCount);
  }

  /**
   * The approval turn waits on no prompt (Task 14c): when the run continues a presented plan (its payload is complete and
   * carries the hash it was presented with) and the control path's transition is `request-build`, the approval is claimed
   * and the build dispatched on the first turn, before the framework runs any prompt. A framework prompt with no time
   * bound (`Loop Agent Type: System Prompt`) held A7b approval turns 6–16 minutes before code reached `request-build`.
   * Any other transition returns null and the facts read here are dropped, so the turn goes on exactly as before. A spent
   * tree budget is left to the framework's own check.
   */
  private async approvedBuildBeforePrompt<P>(params: ExecuteAgentParams): Promise<BaseAgentNextStep<P> | null> {
    const payload = this.rebuiltPayload ?? this.payloadOf(params, null);
    const presentedHash = payload.PlanHash || null;
    if (!presentedHash || !AgentControlPath.IsPlanComplete(payload) || AgentControlPath.PlanHash(payload) !== presentedHash) return null;
    if (this.checkTreeBudgetLimit(params).exceeded) return null;
    const facts = await this.LoadControlFacts(params, payload);
    const transition = AgentControlPath.Next(AgentControlPath.StateOf(facts), facts);
    if (transition.Kind !== 'request-build') {
      this.resolvedApproval = undefined;
      return null;
    }
    this.rebuiltPayload = null;
    return this.requestBuildStep<P>(params, payload, this.retryWith<P>(payload), transition.Approval, facts.PayloadHash);
  }

  /** A `Retry` step carrying `payload` (the turn the control path decides on). */
  private retryWith<P>(payload: PredictiveStudioBuilderPayload): BaseAgentNextStep<P> {
    // The framework's generic `P` is this agent's payload; see `codeStep`.
    return { step: 'Retry', terminate: false, previousPayload: payload as P, newPayload: payload as P };
  }

  /**
   * A `Retry` turn: the budget check, then the control path. A code-decided transition becomes a code step (no prompt);
   * an LLM-decided state runs the prompt.
   */
  private async decisionTurn<P>(params: ExecuteAgentParams, config: AgentConfiguration, previous: BaseAgentNextStep<P>, stepCount: number): Promise<BaseAgentNextStep<P>> {
    if (this.checkTreeBudgetLimit(params).exceeded) return super.executeNextStep<P>(params, config, previous, stepCount);
    const payload = this.payloadOf(params, previous);
    const facts = await this.LoadControlFacts(params, payload);
    const transition = AgentControlPath.Next(AgentControlPath.StateOf(facts), facts);
    const code = await this.codeStepFor<P>(params, payload, previous, transition, facts);
    if (code !== null) return code;
    const decided = await super.executeNextStep<P>(params, config, previous, stepCount);
    return this.settlePromptTurn<P>(params, decided);
  }

  /**
   * The code-built step of a code-decided transition (the draft Actions, a repair, the plan, the build, a decline), or
   * null for a transition the prompt decides (`prompt`, `advance`).
   */
  private async codeStepFor<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, previous: BaseAgentNextStep<P>, t: AgentControlTransition, facts: AgentControlFacts): Promise<BaseAgentNextStep<P> | null> {
    switch (t.Kind) {
      case 'present-plan': return this.presentPlanStep<P>(params, payload, previous, this.takeCardMessage());
      case 'request-build': return this.requestBuildStep<P>(params, payload, previous, t.Approval, facts.PayloadHash);
      case 'draft-unit': return this.draftActionStep<P>(DRAFT_UNIT_ACTION_NAME, { TargetDefinition: JSON.stringify(payload.TargetDefinition) }, previous, payload);
      case 'draft-protocol': return this.draftActionStep<P>(DRAFT_PROTOCOL_ACTION_NAME, { UnitDraft: JSON.stringify(payload.UnitDraft), Protocol: JSON.stringify(payload.TargetDefinition?.Protocol || {}) }, previous, payload);
      case 'profile': return this.draftActionStep<P>(PROFILE_ACTION_NAME, { UnitDraft: JSON.stringify(payload.UnitDraft), Features: JSON.stringify(AgentControlPath.FeatureNames(this.profiledPayload(params, payload))) }, previous, payload);
      case 'repair': return this.repairStep<P>(t.Owner, t.Reason, previous, payload);
      case 'decline-unresolved-reference':
        return this.declineStep<P>(params, payload, 'decline-unresolved-reference', AgentControlPath.DeclineUnresolvedMessage(t.References), { kind: 'unresolved-reference', references: t.References });
      case 'decline-draft-refused': return this.declineStep<P>(params, payload, 'report', AgentControlPath.DeclineDraftMessage(t.Refusal), t.Refusal);
      case 'decline-small-data': return this.declineStep<P>(params, payload, 'decline-small-data', AgentControlPath.DeclineSmallDataMessage(t.Refusal, t.Entity), t.Refusal);
      case 'decline-no-signal': return this.declineStep<P>(params, payload, 'decline-no-signal', AgentControlPath.DeclineNoSignalMessage(t.Refusal), t.Refusal);
      case 'profile-failed': return this.declineStep<P>(params, payload, 'report', AgentControlPath.ProfileFailedMessage(t.Reason), { reason: t.Reason });
      default: return null;
    }
  }

  /** A terminal decline: its row (with the refusal recorded), then the reply; the session ends with it. */
  private async declineStep<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, decision: AgentDecision, message: string, refusal: object): Promise<BaseAgentNextStep<P>> {
    const refused = await this.AppendDecision<P>(params, { Decision: decision, Before: payload, After: payload, Calls: [{ action: 'refusal', paramsHash: null, result: AgentSessionReplay.ToJson(refusal) }], Rationale: message });
    return refused ?? this.replyStep<P>(params, message, payload);
  }

  /**
   * A repair (§5.1): a code Sub-Agent step handing the owning planning sub-agent the exact error (with the catalog), so
   * it corrects its slice; the next turn drafts and validates again. Counted, so the session declines after the last.
   */
  private repairStep<P>(owner: string, reason: string, previous: BaseAgentNextStep<P>, payload: PredictiveStudioBuilderPayload): BaseAgentNextStep<P> {
    this.repairsUsed++;
    const step = this.codeStep<P>({
      step: 'Sub-Agent', terminate: false, subAgent: { name: owner, message: reason, terminateAfter: false },
      previousPayload: previous.newPayload ?? previous.previousPayload,
    }, payload);
    return this.withCatalog<P>(payload, step, step);
  }

  /** A code Actions step running one draft Action on the payload's inputs. */
  private draftActionStep<P>(action: string, actionParams: Record<string, string>, previous: BaseAgentNextStep<P>, payload: PredictiveStudioBuilderPayload): BaseAgentNextStep<P> {
    return this.codeStep<P>({
      step: 'Actions', terminate: false, actions: [{ name: action, params: actionParams }],
      previousPayload: previous.newPayload ?? previous.previousPayload,
    }, payload);
  }

  /** The prompt's message held for the card, once. */
  private takeCardMessage(): string | undefined {
    const message = this.pendingCardMessage;
    this.pendingCardMessage = undefined;
    return message;
  }

  /** A step the prompt decided: gated, noted, then executed by the framework. */
  private async executePromptDecision<P>(params: ExecuteAgentParams, config: AgentConfiguration, prompted: BaseAgentNextStep<P>, stepCount: number): Promise<BaseAgentNextStep<P>> {
    const decided = AgentControlPath.WithPersonRequest<P>(AgentControlPath.KeepRunAfterSubAgent<P>(prompted), this.personRequestOf(params));
    const payload = this.payloadOf(params, decided);
    const facts = await this.LoadControlFacts(params, payload);
    const state = AgentControlPath.StateOf(facts);
    if (decided.step === 'Sub-Agent' && decided.subAgent?.name === GOAL_ANALYST) this.goalAnalystConsulted = true;
    // A gathered target naming what does not exist is repaired, then declined, by code whatever the prompt chose
    // (D5-W4-1): after a sub-agent turn the framework runs the prompt, whose reply would otherwise end the turn.
    const gathered = state === 'gather' ? AgentControlPath.Next(state, facts) : null;
    if (gathered !== null && gathered.Kind !== 'prompt') {
      const code = await this.codeStepFor<P>(params, payload, decided, gathered, facts);
      if (code !== null) return code;
    }
    const consult = this.goalAnalystInPlaceOfChat<P>(params, payload, decided, facts);
    if (consult !== null) return consult;
    // A complete plan not yet presented with this hash is presented by code whatever the prompt chose to say; the
    // prompt's message goes on the card.
    if (AgentControlPath.CODE_STATES.includes(state) && AgentControlPath.PRESENTABLE_STEPS.includes(String(decided.step))) {
      const code = await this.codeTransitionInPlaceOf<P>(params, payload, decided, facts);
      if (code !== null) return code;
    }
    const gated = this.withCatalog<P>(payload, AgentControlPath.Gate(state, decided, payload), decided);
    if (gated !== decided && String(decided.step) === String(PLAN_STEP) && facts.PlanComplete) return this.presentPlanStep<P>(params, payload, decided, decided.message);
    // A replaced step goes to the control path, not back to the prompt (D5-A2-7): executing the gate's Retry here would
    // run the prompt inside the framework, so a `request-build` state would never reach its code-decided transition.
    if (gated !== decided && gated.step === 'Retry') return this.decisionTurn<P>(params, config, gated, stepCount);
    const noted = await this.noteStep<P>(params, gated, facts);
    if (this.codeSteps.has(noted)) return noted;
    return super.executeNextStep<P>(params, config, noted, stepCount);
  }

  /**
   * The code step that replaces a prompt's presentable reply (asking, finishing, presenting) while the plan is complete
   * but not presented: the next draft Action, a repair, the plan, or a decline. The prompt's message is kept for the
   * card. Null when the transition is the prompt's.
   */
  private async codeTransitionInPlaceOf<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, decided: BaseAgentNextStep<P>, facts: AgentControlFacts): Promise<BaseAgentNextStep<P> | null> {
    if (decided.message) this.pendingCardMessage = decided.message;
    return this.codeStepFor<P>(params, payload, decided, AgentControlPath.Next(AgentControlPath.StateOf(facts), facts), facts);
  }

  /**
   * A planning sub-agent call with the compact entity catalog in its template parameters (DD-2): the Data Scout and the
   * Goal Analyst get the fields of the entities within two hops of the target once the plan names one
   * (`CatalogRenderer.ForSubAgent`), the entity list before that. The catalog is added to
   * the prompt's own sub-agent request (the step the gate let through is the step executed); a replaced step, and every
   * other step, is returned as it is.
   */
  private withCatalog<P>(payload: PredictiveStudioBuilderPayload, gated: BaseAgentNextStep<P>, decided: BaseAgentNextStep<P>): BaseAgentNextStep<P> {
    const sub = gated.subAgent;
    const provider = this.ProviderToUse;
    if (gated !== decided || !sub || !provider) return gated;
    // A provider that carries no entity metadata has no catalog to render; the call goes ahead without one.
    if (!Array.isArray(provider.Entities)) return gated;
    const catalog = CatalogRenderer.ForSubAgent(sub.name, provider.Entities, payload.TargetDefinition?.EntityName || null);
    if (catalog === null) return gated;
    sub.templateParameters = { ...(sub.templateParameters || {}), [CatalogRenderer.DATA_KEY]: catalog };
    return gated;
  }

  /**
   * A step this run's code built, executed by the framework. The build dispatch settles its claim with the builder's
   * outcome as soon as the sub-agent returns.
   */
  private async executeCodeStep<P>(params: ExecuteAgentParams, config: AgentConfiguration, step: BaseAgentNextStep<P>, stepCount: number): Promise<BaseAgentNextStep<P>> {
    const result = await super.executeNextStep<P>(params, config, step, stepCount);
    if (step.step === 'Sub-Agent' && this.dispatchedClaimId !== null) {
      await this.settleClaim(params, this.dispatchedClaimId, result);
      const reported = await this.reportBuild<P>(params, this.dispatchedClaimId, result);
      if (reported !== null) return reported;
      if (this.payloadOf(params, result).BuildResult?.success !== true) {
        const stopped = await this.sidecarStoppedStep<P>(params, result, 'build', false);
        if (stopped !== null) return stopped;
      }
    }
    if (step.step === 'Actions' && step.actions?.[0]?.name === PROFILE_ACTION_NAME) return this.absorbProfile<P>(params, result);
    if (step.step === 'Actions') return this.absorbDraft<P>(params, step, result);
    return result;
  }

  /**
   * After a draft Action ran: its validated draft goes into the payload (with the hash of the inputs it was made from),
   * after its `draft-unit`/`draft-protocol` row is appended; or its refusal is held for the inputs it refused, so the
   * next turn repairs instead of drafting the same inputs again. The payload is changed here, by code, through the
   * effect replay re-applies (`AgentSessionReplay.ApplyCall`): no prompt and no sub-agent may write the drafts (D5-25).
   */
  private async absorbDraft<P>(params: ExecuteAgentParams, step: BaseAgentNextStep<P>, result: BaseAgentNextStep<P>): Promise<BaseAgentNextStep<P>> {
    const payload = this.payloadOf(params, result);
    const action = step.actions?.[0]?.name || '';
    const output = PredictiveStudioModelDevAgent.ActionOutputsOf(result.priorStepResult).find((o) => o.ActionName === action);
    const isUnit = action === DRAFT_UNIT_ACTION_NAME;
    const inputHash = isUnit ? AgentControlPath.UnitDraftInputHash(payload) : AgentControlPath.ProtocolDraftInputHash(payload);
    const json = output ? PredictiveStudioModelDevAgent.jsonParam(output, isUnit ? 'UnitDraft' : 'ProtocolDraft') : null;
    const call: AgentDecisionToolCall | null = json ? { action, paramsHash: inputHash, result: { [isUnit ? 'UnitDraft' : 'ProtocolDraft']: json } } : null;
    const drafted = call ? AgentSessionReplay.ApplyCall(payload, call) : payload;
    if (call === null || drafted === payload) {
      this.draftRefusals.set(`${isUnit ? 'unit' : 'protocol'}:${inputHash}`, PredictiveStudioModelDevAgent.RefusalOf(output));
      return result;
    }
    const refused = await this.AppendDecision<P>(params, { Decision: isUnit ? 'draft-unit' : 'draft-protocol', Before: payload, After: drafted, Calls: [call], Rationale: output?.Message || `${action} drafted` });
    if (refused !== null) return refused;
    // The framework's generic `P` is this agent's payload; see `codeStep`.
    return { ...result, newPayload: drafted as P };
  }

  /**
   * After the profile Action ran (A4): its result is recorded on a `profile` row (counts, field associations, leak
   * suspects, verdict, compute cost); the next turn declines on a verdict or drafts the protocol. A failed profile is
   * held for its inputs, so the session ends with the reason rather than profiling again.
   */
  private async absorbProfile<P>(params: ExecuteAgentParams, result: BaseAgentNextStep<P>): Promise<BaseAgentNextStep<P>> {
    const before = this.payloadOf(params, result);
    // The request-named fields the plan left out were profiled with it (G4.5): the row adds them first, then screens them.
    const added = this.requestedFieldsCall(params, before);
    const payload = added ? AgentSessionReplay.ApplyCall(before, added) : before;
    const hash = AgentControlPath.ProfileInputHash(payload);
    const output = PredictiveStudioModelDevAgent.ActionOutputsOf(result.priorStepResult).find((o) => o.ActionName === PROFILE_ACTION_NAME);
    const json = output ? PredictiveStudioModelDevAgent.jsonParam(output, 'ProfileResult') : null;
    const profile = json ? PredictiveStudioModelDevAgent.ProfileResultOf(json) : null;
    if (json === null || profile === null) {
      this.profileFailures.set(hash, output ? output.Message || 'the profile Action returned no profile' : 'the profile Action did not run');
      return (await this.sidecarStoppedStep<P>(params, result, 'profile', true)) ?? result;
    }
    const verdict = profile.verdict ? ` Verdict: ${profile.verdict.kind}.` : '';
    const labels = profile.verdict ? [] : AgentControlPath.LabelFeatures(payload);
    const identifiers = profile.verdict ? [] : AgentControlPath.IdentifierFeatures(payload, PredictiveStudioModelDevAgent.NearUniqueFieldsOf(json)).filter((f) => !labels.includes(f));
    const leaks = profile.verdict ? [] : AgentControlPath.LeakSuspectFeatures(payload, PredictiveStudioModelDevAgent.StrongLeakFieldsOf(json)).filter((f) => !labels.includes(f));
    const named = profile.verdict ? [] : AgentControlPath.NameFlaggedFeatures(payload, this.personRequestOf(params)).filter((f) => !labels.includes(f) && !identifiers.includes(f) && !leaks.includes(f));
    // A kind training cannot read is named as such before the empty screen, which would otherwise claim it (F-025).
    const unbuildable = profile.verdict ? [] : AgentControlPath.UnbuildableFeatures(payload).filter((f) => !labels.includes(f) && !identifiers.includes(f) && !leaks.includes(f) && !named.includes(f));
    const empty = profile.verdict ? [] : this.targetEmptyFeatures(payload, profile.emptyFields || []).filter((f) => !labels.includes(f) && !identifiers.includes(f) && !leaks.includes(f) && !named.includes(f) && !unbuildable.includes(f));
    const excluded = (labels.length > 0 ? ` Excluded as the label itself: ${labels.join(', ')}.` : '')
      + (identifiers.length > 0 ? ` Excluded as identifiers (a distinct value on nearly every row): ${identifiers.join(', ')}.` : '')
      + (leaks.length > 0 ? ` Excluded as leaks (implausibly strong alone): ${leaks.join(', ')}.` : '')
      + (named.length > 0 ? ` Excluded as leakage suspects by name (future or outcome information): ${named.join(', ')}.` : '')
      + (empty.length > 0 ? ` Excluded as empty on every development row: ${empty.join(', ')}.` : '')
      + (unbuildable.length > 0 ? ` Excluded as kinds training cannot read (no Feature Pipeline persists them): ${unbuildable.join(', ')}.` : '');
    const rationale = `Profiled ${profile.resolvedRows} resolved development rows (${profile.minorityRows} in the smaller class, 0 holdout rows read), ${profile.computeSeconds.toFixed(2)} s of sidecar compute.${verdict}${excluded}`;
    const calls: AgentDecisionToolCall[] = [...(added ? [added] : []), { action: PROFILE_ACTION_NAME, paramsHash: hash, result: json }];
    if (labels.length > 0) calls.push({ action: EXCLUDE_LABEL_FEATURES_CALL, paramsHash: hash, result: { Fields: labels } });
    if (identifiers.length > 0) calls.push({ action: EXCLUDE_IDENTIFIERS_CALL, paramsHash: hash, result: { Fields: identifiers } });
    if (leaks.length > 0) calls.push({ action: EXCLUDE_LEAK_SUSPECTS_CALL, paramsHash: hash, result: { Fields: leaks } });
    if (named.length > 0) calls.push({ action: EXCLUDE_NAME_FLAGGED_CALL, paramsHash: hash, result: { Fields: named } });
    if (empty.length > 0) calls.push({ action: EXCLUDE_EMPTY_FEATURES_CALL, paramsHash: hash, result: { Fields: empty } });
    if (unbuildable.length > 0) calls.push({ action: EXCLUDE_UNBUILDABLE_FEATURES_CALL, paramsHash: hash, result: { Fields: unbuildable } });
    // The exclusions are effects replay re-applies (`AgentSessionReplay.ApplyCall`); the changed features are profiled again.
    const excludedPlan = calls.reduce((p, c) => AgentSessionReplay.ApplyCall(p, c), before);
    const phantoms = profile.verdict ? [] : AgentControlPath.DroppableReferences(await this.unresolvedNames(params, excludedPlan));
    if (phantoms.length > 0) calls.push({ action: DROP_UNRESOLVED_CALL, paramsHash: hash, result: { References: phantoms.map((r) => ({ path: r.path, name: r.name, kind: r.kind })) } });
    const dropped = phantoms.length > 0 ? ` Left out, naming nothing the database holds: ${[...new Set(phantoms.map((r) => r.name))].join(', ')}.` : '';
    const after = phantoms.length > 0 ? AgentControlPath.DropUnresolvedNames(excludedPlan, phantoms) : excludedPlan;
    const addedNames = AgentControlPath.FeatureNames(payload).filter((n) => !AgentControlPath.FeatureNames(before).includes(n));
    const addedNote = addedNames.length > 0 ? ` Added from the request to be screened: ${addedNames.join(', ')}.` : '';
    const refused = await this.AppendDecision<P>(params, { Decision: 'profile', Before: before, After: after, Calls: calls, Rationale: rationale + addedNote + dropped });
    if (refused !== null) return refused;
    // The framework's generic `P` is this agent's payload; see `codeStep`.
    return after === before ? result : { ...result, newPayload: after as P };
  }

  /**
   * Empty fields from the profile whose CandidateFeature resolves to the target entity (`ResolveEntity` + `UUIDsEqual`).
   * Related-entity features look empty on the target row because the profile only reads target rows, so they stay.
   */
  private targetEmptyFeatures(payload: PredictiveStudioBuilderPayload, emptyFields: readonly string[]): string[] {
    if (emptyFields.length === 0) return [];
    const provider = this.ProviderToUse;
    const targetName = payload.TargetDefinition?.EntityName;
    const target = provider && targetName ? PredictiveStudioPipelineBuilder.ResolveEntity(targetName, provider) : undefined;
    if (!provider || !target) return [];
    const emptySet = new Set(emptyFields.map((n) => n.trim().toLowerCase()));
    return (payload.CandidateFeatures || [])
      .filter((f) => {
        if (!emptySet.has(f.Name.trim().toLowerCase())) return false;
        const source = f.SourceRef ? PredictiveStudioPipelineBuilder.ResolveEntity(f.SourceRef, provider) : undefined;
        return source !== undefined && UUIDsEqual(source.ID, target.ID);
      })
      .map((f) => f.Name);
  }

  /** The payload the profile profiles: `payload` with the request-named fields it left out added ({@link requestedFieldsCall}). */
  private profiledPayload(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): PredictiveStudioBuilderPayload {
    const call = this.requestedFieldsCall(params, payload);
    return call ? AgentSessionReplay.ApplyCall(payload, call) : payload;
  }

  /**
   * The recorded call adding the target entity's fields the person's request names that the plan neither uses nor
   * notes (G4.5, {@link AgentControlPath.RequestedFieldsAbsent}); null when there are none or no entity metadata.
   */
  private requestedFieldsCall(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): AgentDecisionToolCall | null {
    const entityName = payload.TargetDefinition?.EntityName;
    const entity = entityName ? this.ProviderToUse?.EntityByName(entityName) : undefined;
    if (!entity) return null;
    const fields: RequestedEntityField[] = entity.Fields
      .filter((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'))
      .map((f) => ({ Name: f.Name, Numeric: f.TSType === EntityFieldTSType.Number }));
    const absent = AgentControlPath.RequestedFieldsAbsent(payload, this.personRequestOf(params), fields);
    if (absent.length === 0) return null;
    return { action: ADD_REQUESTED_FIELDS_CALL, paramsHash: null, result: { SourceRef: entity.Name, Fields: absent.map((f) => ({ Name: f.Name, Kind: f.Kind })) } };
  }

  /** The field names a recorded profile marks near-unique (`fields[].nearUnique`). */
  public static NearUniqueFieldsOf(json: JsonObject): string[] {
    return (JsonParse.JsonArrayField(json, 'fields') || []).flatMap((f) => {
      if (!JsonParse.IsJsonObject(f) || JsonParse.JsonBoolean(f, 'nearUnique') !== true) return [];
      const name = JsonParse.JsonString(f, 'name');
      return name === null ? [] : [name];
    });
  }

  /** The field names a recorded profile marks leak suspects by strength alone (`leakSuspect` and not `nearUnique`). */
  public static StrongLeakFieldsOf(json: JsonObject): string[] {
    return (JsonParse.JsonArrayField(json, 'fields') || []).flatMap((f) => {
      if (!JsonParse.IsJsonObject(f) || JsonParse.JsonBoolean(f, 'leakSuspect') !== true || JsonParse.JsonBoolean(f, 'nearUnique') === true) return [];
      const name = JsonParse.JsonString(f, 'name');
      return name === null ? [] : [name];
    });
  }

  /** The refusal an Action output carries; an Action that failed or returned neither is `draft-invalid` with its message. */
  public static RefusalOf(output: ActionOutput | undefined): DraftRefusal {
    const json = output ? PredictiveStudioModelDevAgent.jsonParam(output, 'Refusal') : null;
    const parsed = json === null ? null : AgentControlPath.ParseDraftRefusal(json);
    return parsed || { kind: 'draft-invalid', problems: [output ? output.Message || 'the draft Action returned no draft' : 'the draft Action did not run'] };
  }

  /** The framework's action results (`priorStepResult` of an Actions step), read through guards. */
  public static ActionOutputsOf(priorStepResult: unknown): ActionOutput[] {
    if (!Array.isArray(priorStepResult)) return [];
    return priorStepResult.flatMap((r: unknown) => {
      if (typeof r !== 'object' || r === null || !('actionName' in r) || typeof r.actionName !== 'string') return [];
      const params = 'params' in r && Array.isArray(r.params) ? r.params : [];
      const values = new Map<string, string>();
      for (const p of params) {
        if (typeof p === 'object' && p !== null && 'Name' in p && typeof p.Name === 'string' && 'Value' in p) values.set(p.Name, typeof p.Value === 'string' ? p.Value : JSON.stringify(p.Value));
      }
      const message = 'message' in r && typeof r.message === 'string' ? r.message : '';
      return [{ ActionName: r.actionName, Success: 'success' in r && r.success === true, Message: message, Params: values }];
    });
  }

  /** An output param parsed as JSON, or null. */
  private static jsonParam(output: ActionOutput, name: string): JsonObject | null {
    const text = output.Params.get(name);
    const parsed = text ? JsonParse.ParseJsonText(text, name) : null;
    return parsed && parsed.Ok && JsonParse.IsJsonObject(parsed.Value) ? parsed.Value : null;
  }


  /**
   * The code Plan step: the plan rendered from the payload, its hash and id written into the payload (D5-36), after its
   * `present-plan` row (whose `ResultingPayloadHash` is the presented plan's hash) is appended.
   */
  private async presentPlanStep<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, previous: BaseAgentNextStep<P>, message?: string): Promise<BaseAgentNextStep<P>> {
    const readiness = await this.CheckReadiness(params);
    if (readiness.Ready === false) return this.replyStep<P>(params, PredictiveStudioReadiness.FormatMessage(readiness.Missing), payload);
    const planId = payload.PlanId || this.CurrentRunID || payload.PlanHash || '';
    const call: AgentDecisionToolCall = { action: PRESENT_PLAN_CALL, paramsHash: AgentControlPath.PlanHash(payload), result: { PlanId: planId } };
    const presented = AgentSessionReplay.ApplyCall({ ...payload, PlanId: planId }, call);
    const refused = await this.AppendDecision<P>(params, { Decision: 'present-plan', Before: payload, After: presented, Calls: [call], Rationale: 'The plan is complete, drafted and resolves every name: presented for approval.' });
    if (refused !== null) return refused;
    return this.codeStep<P>({
      step: PLAN_STEP,
      terminate: false,
      message: message || 'Here is the plan. Approve it to build it, or reject it with a note and I will revise it.',
      planDetails: { plan: AgentControlPath.RenderPlan(payload) },
      previousPayload: previous.newPayload ?? previous.previousPayload,
    }, presented);
  }

  /**
   * Records a chat approval on its request once the claim is taken (`BuildApprovalClaims.RepairChatAnswer`: a request
   * still `Requested` whose approval is the person's card answer is saved `Responded` for the claiming run), so the
   * Agent Requests inbox shows it answered and no second run starts. A failure is logged: the build goes on under its
   * claim, and the next turn that finds the claim repairs the record (F-004).
   */
  private async recordChatAnswer(ctx: { readonly ContextUser: UserInfo; readonly Provider: IMetadataProvider }, claimId: string): Promise<void> {
    this.chatAnswerRepaired = true;
    try {
      await BuildApprovalClaims.RepairChatAnswer(claimId, ctx.Provider, ctx.ContextUser);
    } catch (e) {
      LogError(`PredictiveStudioModelDevAgent: recording the chat approval of claim ${claimId} failed (a later turn retries): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Claims the approval, then dispatches the Pipeline Builder with the claim named in the payload (D5-39 order). */
  private async requestBuildStep<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, previous: BaseAgentNextStep<P>, approval: BuildApproval, planHash: string): Promise<BaseAgentNextStep<P>> {
    const ctx = this.contextOf(params);
    if (!ctx) return this.replyStep<P>(params, 'I cannot build: this run has no user or provider to claim the approval with.', payload);
    const claim = await BuildApprovalClaims.Claim(approval.requestId, this.CurrentRunID, planHash, ctx.Provider, ctx.ContextUser);
    if (!('Claimed' in claim)) {
      this.resolvedApproval = claim;
      return this.replyStep<P>(params, 'That approval was already used by another build; another build needs a new approval of the plan.', payload);
    }
    // D5-39 + PR 6: claim → the chat answer recorded on its request → request-build row (with the claim) → dispatch → settle.
    await this.recordChatAnswer(ctx, claim.ClaimID);
    const call: AgentDecisionToolCall = { action: CLAIM_CALL, paramsHash: null, result: { claimId: claim.ClaimID, requestId: approval.requestId } };
    const claimed = AgentSessionReplay.ApplyCall(payload, call);
    const refused = await this.AppendDecision<P>(params, {
      Decision: 'request-build', Before: payload, After: claimed, Calls: [call], BuildApprovalRequestID: approval.requestId,
      Rationale: `The person approved the presented plan (request ${approval.requestId}); the approval is claimed (${claim.ClaimID}) and the Pipeline Builder is dispatched.`,
    });
    if (refused !== null) return this.unstartedClaimReply<P>(params, claim.ClaimID, payload);
    this.dispatchedClaimId = claim.ClaimID;
    return this.codeStep<P>({
      step: 'Sub-Agent',
      terminate: false,
      subAgent: { name: PIPELINE_BUILDER_SUBAGENT_NAME, message: BUILD_MESSAGE, terminateAfter: false },
      previousPayload: previous.newPayload ?? previous.previousPayload,
    }, claimed);
  }

  /**
   * The log refused the `request-build` row after the approval was claimed (another run moved the session on, or holds
   * it): no build starts, so the claim is settled `failed` now — never left `claimed` with no row (F-028) — and the
   * reply says what is true: the approval is used up and another build needs a new approval. A failure to settle is
   * logged; the claim then reads as a build that did not start (D5-39), which asks for a new approval too.
   */
  private async unstartedClaimReply<P>(params: ExecuteAgentParams, claimId: string, payload: PredictiveStudioBuilderPayload): Promise<BaseAgentNextStep<P>> {
    const ctx = this.contextOf(params);
    try {
      if (ctx) await BuildApprovalClaims.Settle(claimId, 'failed', null, ctx.Provider, ctx.ContextUser);
    } catch (e) {
      LogError(`PredictiveStudioModelDevAgent: settling unstarted build approval claim ${claimId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return this.replyStep<P>(params, 'This session moved on in another turn before the build started, so nothing was built. That approval is used up, so building this plan needs a new approval.', payload);
  }

  /**
   * The `report` row of a dispatched build, once it settled: its outcome and the session's `RunCost` so far with the
   * stored parts it sums (§5.1.7, G4.9; the report text follows from the prompt). A failed build (unless the ML sidecar
   * stopped) re-presents the plan in the same turn so re-approving is one click.
   */
  private async reportBuild<P>(params: ExecuteAgentParams, claimId: string, result: BaseAgentNextStep<P>): Promise<BaseAgentNextStep<P> | null> {
    const payload = this.payloadOf(params, result);
    const outcome = payload.BuildResult;
    const built = outcome?.success === true;
    const rationale = built ? `The approved build finished (pipeline ${outcome?.pipelineId || 'unknown'}).` : `The approved build failed${outcome?.errorMessage ? `: ${outcome.errorMessage}` : '.'}`;
    const cost = await this.runCostOf(params);
    const refused = await this.AppendDecision<P>(params, {
      Decision: 'report', Before: payload, After: payload, Rationale: rationale,
      Calls: [{ action: 'build', paramsHash: null, result: { claimId, outcome: built ? 'built' : 'failed', pipelineId: outcome?.pipelineId || null, runCost: cost } }],
    });
    if (refused !== null || built) return refused;
    const stopped = await this.sidecarStoppedStep<P>(params, result, 'build', false);
    if (stopped !== null) return stopped;
    const failureNote = `The build failed${outcome?.errorMessage ? `: ${outcome.errorMessage}` : '.'} That approval is used up — here is the plan again if you want to approve another build, or reject with a note to change it.`;
    return this.presentPlanStep<P>(params, payload, result, failureNote);
  }

  /**
   * This run's `RunCost` as the report row records it: the cost, its budget and the stored parts it sums, with the
   * run's in-memory totals (its own row is still being written). A failed read is logged and recorded as its error.
   */
  private async runCostOf(params: ExecuteAgentParams): Promise<JsonObject> {
    const ctx = this.contextOf(params);
    const run = this.AgentRun;
    if (!ctx || !run) return { error: 'the run has no row or no user to read its cost as' };
    try {
      const parts = await RunCostReport.Breakdown(run.ID, ctx.Provider, ctx.ContextUser, { TotalTokensUsed: run.TotalTokensUsed, TotalCost: run.TotalCost });
      return PredictiveStudioModelDevAgent.RunCostJson(parts);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`PredictiveStudioModelDevAgent: reading the cost of run ${run.ID} failed: ${message}`);
      return { error: message };
    }
  }

  /** A cost breakdown as the decision row's JSON. */
  public static RunCostJson(parts: RunCostBreakdown): JsonObject {
    const c = parts.Cost;
    return {
      computeSeconds: c.computeSeconds, tokens: c.tokens, usd: c.usd, stoppedByBudget: c.stoppedByBudget,
      budget: { maxComputeSeconds: c.budget.maxComputeSeconds, maxTokens: c.budget.maxTokens, maxCandidates: c.budget.maxCandidates, hardStop: c.budget.hardStop },
      promptTokens: parts.PromptTokens, iterationTokens: parts.IterationTokens, promptUsd: parts.PromptUsd, computeUsd: parts.ComputeUsd,
      trainingRunIds: [...parts.TrainingRunIDs],
    };
  }

  /**
   * True when the process's ML sidecar stopped (G4.8): it is remote, or this process started it, and it no longer
   * answers its health probe. A managed sidecar this process never started did not stop — the failure (a refusal before
   * `Start()`, on a cold MJAPI) keeps its own reason (F-031). Overridable so a test substitutes the sidecar.
   */
  protected async SidecarHasStopped(): Promise<boolean> {
    return PredictiveStudioModelDevAgent.SidecarStopped(MLSidecarProvider.Instance.GetSidecar());
  }

  /** {@link SidecarHasStopped} over a sidecar's state; the probe runs only for a sidecar that could have stopped. */
  public static async SidecarStopped(sidecar: SidecarStopState): Promise<boolean> {
    if (!sidecar.IsRemote && !sidecar.HasStarted) return false;
    return !(await sidecar.Reachable());
  }

  /**
   * After a profile or build that failed: when the sidecar no longer answers, the turn ends `Failed` (G4.8) — a stopped
   * sidecar is not a verdict on the plan, so it is not declined as one. The profile's failure gets its `report` row
   * here; a build's already has one. Null when the sidecar answers (the failure was the profile's or the build's own).
   */
  private async sidecarStoppedStep<P>(params: ExecuteAgentParams, result: BaseAgentNextStep<P>, stage: 'profile' | 'build', logReport: boolean): Promise<BaseAgentNextStep<P> | null> {
    if (!(await this.SidecarHasStopped())) return null;
    const payload = this.payloadOf(params, result);
    const message = `The ML sidecar stopped during the ${stage}, so this turn failed. Start the sidecar and ask again.`;
    if (logReport) {
      const refused = await this.AppendDecision<P>(params, {
        Decision: 'report', Before: payload, After: payload, Rationale: message, Calls: [{ action: 'sidecar', paramsHash: null, result: { outcome: 'sidecar-stopped', stage } }],
      });
      if (refused !== null) return refused;
    }
    return this.codeStep<P>({ step: 'Failed', terminate: true, message, errorMessage: message }, payload);
  }

  /** Records the dispatched build's outcome on its claim (a failure to record is logged; the claim stays consumed). */
  private async settleClaim<P>(params: ExecuteAgentParams, claimId: string, result: BaseAgentNextStep<P>): Promise<void> {
    const ctx = this.contextOf(params);
    if (!ctx) return;
    const outcome = this.payloadOf(params, result).BuildResult;
    try {
      await BuildApprovalClaims.Settle(claimId, outcome?.success === true ? 'built' : 'failed', outcome?.pipelineId || null, ctx.Provider, ctx.ContextUser);
    } catch (e) {
      LogError(`PredictiveStudioModelDevAgent: settling build approval claim ${claimId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * The approval of this run, resolved once. A run that continues nothing — no `LastRunID` and no conversation — holds
   * none; a chat turn resolves through its conversation (`BuildApprovalResolver.Resolve`).
   */
  private async approvalFor(params: ExecuteAgentParams, payloadHash: string): Promise<BuildApproval | AgentBuildApprovalRefusal | null> {
    if (this.resolvedApproval !== undefined) return this.resolvedApproval;
    const run = this.AgentRun;
    const ctx = this.contextOf(params);
    this.resolvedApproval = !run || !ctx || (!run.LastRunID && !run.ConversationID)
      ? { kind: 'no-request' }
      : await BuildApprovalResolver.Resolve(run, payloadHash, ctx.Provider, ctx.ContextUser);
    return this.resolvedApproval;
  }

  /** {@link claimFact}, read once per run. */
  private async claimFactOnce(params: ExecuteAgentParams, claimId: string): Promise<BuildClaimFact | null> {
    if (this.claimRead === null || !UUIDsEqual(this.claimRead.ClaimID, claimId)) this.claimRead = { ClaimID: claimId, Fact: await this.claimFact(params, claimId) };
    return this.claimRead.Fact;
  }

  /** What the turn after a claim sees of it: its outcome, whether its run is live, whether it dispatched, its error. */
  private async claimFact(params: ExecuteAgentParams, claimId: string): Promise<BuildClaimFact | null> {
    const ctx = this.contextOf(params);
    if (!ctx) return null;
    const claim = await ctx.Provider.GetEntityObject<MJMLBuildApprovalClaimEntity>(BuildApprovalClaims.EntityName, ctx.ContextUser);
    if (!(await claim.Load(claimId))) return null;
    const runs = await this.claimingRuns(claim.ClaimingAgentRunID, ctx.Provider, ctx.ContextUser);
    const claiming = runs.find((r) => UUIDsEqual(r.ID, claim.ClaimingAgentRunID));
    const dbNow = new Date(Date.now() + this.dbClockOffsetMs);
    return {
      Outcome: claim.Outcome,
      ClaimingRunLive: claiming ? AgentSessionLease.IsLive(claiming, dbNow) : false,
      BuildStarted: runs.some((r) => r.ParentRunID !== null && UUIDsEqual(r.ParentRunID, claim.ClaimingAgentRunID)) || this.claimLogged(claimId),
      ErrorMessage: claiming ? this.buildErrorOf(claiming.FinalPayload) : null,
    };
  }

  /** True when the session's log holds the `request-build` row of `claimId` (the build was dispatched, D5-39). */
  private claimLogged(claimId: string): boolean {
    const logged = new UUIDSet((this.session?.Rows || []).filter((r) => r.Decision === 'request-build').flatMap((r) => r.ToolCalls)
      .flatMap((c) => (c.action === CLAIM_CALL && JsonParse.IsJsonObject(c.result) ? [JsonParse.JsonString(c.result, 'claimId') || ''] : [])));
    return logged.Has(claimId);
  }

  /** The claiming run and its child runs (a child is the dispatched Pipeline Builder), read fresh. */
  private async claimingRuns(runId: string, provider: IMetadataProvider, user: UserInfo): Promise<Pick<MJAIAgentRunEntity, 'ID' | 'ParentRunID' | 'Status' | 'StartedAt' | 'LastHeartbeatAt' | 'FinalPayload'>[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJAIAgentRunEntity, 'ID' | 'ParentRunID' | 'Status' | 'StartedAt' | 'LastHeartbeatAt' | 'FinalPayload'>>({
      EntityName: 'MJ: AI Agent Runs',
      ExtraFilter: `ID='${EscapeSQLString(runId)}' OR (ParentRunID='${EscapeSQLString(runId)}' AND Agent='${EscapeSQLString(PIPELINE_BUILDER_SUBAGENT_NAME)}')`,
      Fields: ['ID', 'ParentRunID', 'Status', 'StartedAt', 'LastHeartbeatAt', 'FinalPayload'],
      ResultType: 'simple',
      BypassCache: true,
    }, user);
    if (!result.Success) throw new Error(`Predictive Studio: reading the claiming run ${runId} failed: ${result.ErrorMessage || 'unknown error'}`);
    return result.Results;
  }

  /** The failed build's error message stored in a run's final payload, or null. */
  private buildErrorOf(finalPayload: string | null): string | null {
    const parsed = finalPayload ? JsonParse.ParseJsonText(finalPayload, 'FinalPayload') : null;
    if (!parsed || !parsed.Ok || !JsonParse.IsJsonObject(parsed.Value)) return null;
    const build = parsed.Value.BuildResult;
    return JsonParse.IsJsonObject(build) ? JsonParse.JsonString(build, 'errorMessage') : null;
  }

  /**
   * "Never only in chat text" (D5-W4-4, D5-63): a gather turn whose prompt ends in words to the person with no target
   * drafted — asking which table holds the data, deciding in chat that the data is too small or does not exist, offering
   * to set things up — is not the end of the session. Code hands the person's request, verbatim, to the Goal Analyst
   * once per run, so the system decides with names and counts: a target naming what the database does not hold ends in
   * `decline-unresolved-reference` (repaired, then declined, by {@link executePromptDecision}), a resolved one goes on to
   * the drafts and the profile (`decline-small-data`, `decline-no-signal`). Code reads nothing in the message; it only
   * forwards it. A prompt question after the Goal Analyst drafted no target (the message names no outcome) stands.
   * Null when the rule does not apply.
   */
  private goalAnalystInPlaceOfChat<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, decided: BaseAgentNextStep<P>, facts: AgentControlFacts): BaseAgentNextStep<P> | null {
    if (this.goalAnalystConsulted || !CHAT_ONLY_STEPS.includes(String(decided.step))) return null;
    if (payload.TargetDefinition || AgentControlPath.StateOf(facts) !== 'gather') return null;
    const request = this.personRequestOf(params);
    if (!request) return null;
    this.goalAnalystConsulted = true;
    const message =
      RenderMetadataPromptTemplate(GOAL_ANALYST_REQUEST_PROMPT_NAME, { personRequest: request }) ??
      AgentControlPath.GoalAnalystRequest(request);
    const step = this.codeStep<P>({
      step: 'Sub-Agent', terminate: false,
      subAgent: { name: GOAL_ANALYST, message, terminateAfter: false },
      previousPayload: decided.newPayload ?? decided.previousPayload,
    }, payload);
    return this.withCatalog<P>(payload, step, step);
  }

  /** The text of the person's newest message, or null (a run with no user message has nothing to hand over). */
  /** The person's request: the one read on this run's first turn, else the newest user message (a run with no first turn here). */
  private personRequestOf(params: ExecuteAgentParams): string | null {
    return this.firstTurnRequest !== undefined ? this.firstTurnRequest : PredictiveStudioModelDevAgent.PersonRequest(params.conversationMessages);
  }

  public static PersonRequest(messages: readonly ChatMessage[] | undefined): string | null {
    const newest = [...(messages || [])].reverse().find((m) => m.role === 'user');
    if (!newest) return null;
    const text = typeof newest.content === 'string'
      ? newest.content
      : newest.content.filter((b) => b.type === 'text').map((b) => b.content).join('\n');
    return text.trim() || null;
  }

  /**
   * The step a prompt turn returned (the framework's `executeNextStep` for a first or `Retry` turn). A complete plan not
   * yet presented with its hash is presented by code in place of a presentable step, the prompt's message on the card:
   * the framework ends the run on a terminal `Chat` or `Success` without asking this agent again, so this is the only
   * place such a step can be replaced (D5-A2-7). Otherwise a terminal step gets this run's note (when it has one).
   */
  private async settlePromptTurn<P>(params: ExecuteAgentParams, decided: BaseAgentNextStep<P>): Promise<BaseAgentNextStep<P>> {
    if (!AgentControlPath.PRESENTABLE_STEPS.includes(String(decided.step))) return decided;
    const payload = this.payloadOf(params, decided);
    const facts = await this.LoadControlFacts(params, payload);
    if (AgentControlPath.CODE_STATES.includes(AgentControlPath.StateOf(facts))) {
      const code = await this.codeTransitionInPlaceOf<P>(params, payload, decided, facts);
      if (code !== null) {
        // The framework already raised a request for the prompt's Chat (BaseAgent.executePromptStep); the code steps
        // end in the Plan step that raises the one the person answers, so the prompt's is canceled, not left beside it.
        if (String(decided.step) === 'Chat') await this.CancelPromptRaisedRequests(params);
        return code;
      }
    }
    const consult = this.goalAnalystInPlaceOfChat<P>(params, payload, decided, facts);
    if (consult !== null) {
      // The framework raised a request for the prompt's Chat; the session goes on, so it is canceled.
      if (String(decided.step) === 'Chat') await this.CancelPromptRaisedRequests(params);
      return consult;
    }
    const resumed = await this.silentChatMidPlan<P>(params, payload, decided, facts);
    if (resumed !== null) return resumed;
    if (!decided.terminate || this.noted) return decided;
    return this.noteStep<P>(params, decided, facts);
  }

  /**
   * A prompt Chat that asks the person nothing while a started plan is incomplete, in `gather` (Task 14c, A7b N1c Pure
   * Noise 1 r2: "Now, I'm calling the Data Scout" as a terminal Chat, no call): the gate's Retry naming the missing
   * slices, so the prompt decides again, and the request the framework raised for the Chat is canceled. Null otherwise.
   */
  private async silentChatMidPlan<P>(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload, decided: BaseAgentNextStep<P>, facts: AgentControlFacts): Promise<BaseAgentNextStep<P> | null> {
    if (String(decided.step) !== 'Chat' || AgentControlPath.StateOf(facts) !== 'gather') return null;
    const gated = AgentControlPath.Gate('gather', decided, payload);
    if (gated === decided || gated.step !== 'Retry') return null;
    await this.CancelPromptRaisedRequests(params);
    return gated as BaseAgentNextStep<P>;
  }

  /**
   * Cancels this run's open requests, called just before the code Plan step runs: each was raised by this run's prompt
   * (or by a plan the new one supersedes), so the person is left one card to answer. A failed save is logged; the Plan
   * step's request is the session's newest either way, and the approval rule reads only that one.
   */
  protected async CancelPromptRaisedRequests(params: ExecuteAgentParams): Promise<void> {
    const ctx = this.contextOf(params);
    const runId = this.CurrentRunID;
    if (!ctx || !runId) return;
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJAIAgentRequestEntity>({
      EntityName: 'MJ: AI Agent Requests',
      ExtraFilter: `OriginatingAgentRunID='${EscapeSQLString(runId)}' AND Status='Requested'`,
      ResultType: 'entity_object',
      BypassCache: true,
    }, ctx.ContextUser);
    if (!result.Success) {
      LogError(`PredictiveStudioModelDevAgent: reading run ${runId}'s prompt-raised requests failed: ${result.ErrorMessage || 'unknown error'}`);
      return;
    }
    for (const request of result.Results) {
      request.Status = 'Canceled';
      if (!(await request.Save())) LogError(`PredictiveStudioModelDevAgent: canceling request ${request.ID} failed: ${request.LatestResult?.CompleteMessage || 'unknown error'}`);
    }
  }

  /**
   * `step` with the note about the session's newest claim or unusable answer appended to its message, once per run. A
   * claim whose build did not start or did not finish (its run is not live) is also the session's `report` row (D5-39).
   */
  private async noteStep<P>(params: ExecuteAgentParams, step: BaseAgentNextStep<P>, facts: AgentControlFacts): Promise<BaseAgentNextStep<P>> {
    if (this.noted || !['Chat', 'Success'].includes(String(step.step))) return step;
    if (facts.BuildDispatchedThisRun && step.terminate) {
      const outcome = this.payloadOf(params, step).BuildResult;
      if (outcome?.success && !outcome.published && outcome.modelId) {
        const registryUrl = PredictiveStudioPipelineBuilderAgent.RegistryUrl(outcome.modelId);
        if (!step.message?.includes(registryUrl)) {
          const linkNote = PredictiveStudioPipelineBuilderAgent.RegistryNextStepNote(outcome);
          if (linkNote) {
            this.noted = true;
            return { ...step, message: step.message ? `${step.message}\n\n${linkNote}` : linkNote };
          }
        }
      }
    }
    const note = facts.Claim ? AgentControlPath.ClaimNote(facts.Claim)
      : facts.Approval !== null && !BuildApprovals.IsApproval(facts.Approval) ? AgentControlPath.RefusalNote(facts.Approval) : null;
    if (!note) return step;
    this.noted = true;
    if (facts.Claim && facts.Claim.Outcome === 'claimed' && !facts.Claim.ClaimingRunLive) {
      const refused = await this.reportUnfinished<P>(params, step, note);
      if (refused !== null) return refused;
    }
    const message = step.message ? `${step.message}\n\n${note}` : note;
    return { ...step, message };
  }

  /** The `report` row of a claim whose run died before the build settled, unless the session already ended. */
  private async reportUnfinished<P>(params: ExecuteAgentParams, step: BaseAgentNextStep<P>, note: string): Promise<BaseAgentNextStep<P> | null> {
    const newest = this.sessionFor()?.Rows.slice(-1)[0];
    if (newest && AgentDecisionLog.IsTerminal(newest.Decision)) return null;
    const payload = this.payloadOf(params, step);
    return this.AppendDecision<P>(params, { Decision: 'report', Before: payload, After: payload, Rationale: note, Calls: [{ action: 'build', paramsHash: null, result: { outcome: 'unfinished' } }] });
  }

  /** The reply of a run whose session another live run holds: nothing is run or written. */
  private sessionBusyReply<P>(params: ExecuteAgentParams, busy: SessionBusy): BaseAgentNextStep<P> {
    const message = `I'm already working on this in another turn (run ${busy.liveRunId}); please wait for it to finish, then try again.`;
    return this.replyStep<P>(params, message, this.payloadOf(params, null));
  }

  /** A terminal reply carrying `payload` unchanged. */
  private replyStep<P>(params: ExecuteAgentParams, message: string, payload: PredictiveStudioBuilderPayload): BaseAgentNextStep<P> {
    void params;
    return this.codeStep<P>({ step: 'Chat', terminate: true, message }, payload);
  }

  /** Marks a step as this run's code's own and sets its payload. */
  private codeStep<P>(step: Omit<BaseAgentNextStep<P>, 'newPayload'>, payload: PredictiveStudioBuilderPayload): BaseAgentNextStep<P> {
    // The framework's generic `P` is this agent's payload, the builder payload; TypeScript cannot relate a type
    // parameter to a concrete type without this one assertion (as `PredictiveStudioPipelineBuilderAgent.codeStep` does).
    const built: BaseAgentNextStep<P> = { ...step, newPayload: payload as P };
    this.codeSteps.add(built);
    return built;
  }

  /** The payload a step carries, or the run's. */
  private payloadOf<P>(params: ExecuteAgentParams, step: BaseAgentNextStep<P> | null): PredictiveStudioBuilderPayload {
    // The framework's generic `P` is this agent's payload; it is read back through the object guard, not cast.
    const carried: unknown = step?.newPayload ?? step?.previousPayload ?? params.payload;
    if (PredictiveStudioModelDevAgent.IsPayload(carried)) return carried;
    // `ExecuteAgentParams` carries the framework's untyped payload; this agent's payload is the builder payload.
    const initial: PredictiveStudioBuilderPayload = params.payload || {};
    return initial;
  }

  /** True for a payload object (the framework stores an agent's payload as a JSON object). */
  public static IsPayload(value: unknown): value is PredictiveStudioBuilderPayload {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /** The user and provider this run reads and writes as. */
  private contextOf(params: ExecuteAgentParams): { readonly ContextUser: UserInfo; readonly Provider: IMetadataProvider } | null {
    const user = params.contextUser;
    const provider = this.ProviderToUse;
    return user && provider ? { ContextUser: user, Provider: provider } : null;
  }
}

/** Tree-shaking anchor so the @RegisterClass side effect survives bundling. */
export function LoadPredictiveStudioModelDevAgent(): void {
  /* no-op */
}
