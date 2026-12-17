/**
 * @module agent/build-approval-resolver
 *
 * `BuildApprovalResolver` — the rule that decides whether a person approved a build (D-090; design §5.1.1). `Resolve`
 * reads, through the passed provider, the newest `MJ: AI Agent Requests` row of the session (the runs reached by walking
 * `LastRunID` from the current run, D5-24) and returns a {@link BuildApproval} only when all five rules hold, else the
 * first rule that fails as a typed refusal:
 *
 *  1. created by the session's own orchestrator Plan step (the request's `OriginatingAgentRunID` is a session run of this
 *     agent, its `OriginatingAgentRunStepID` that run's `Plan Presented for Approval` step, and it is that step's first
 *     request) — `not-agent-created`;
 *  2. created `Requested` with no responder and answered by a separate save (`MJ: Record Changes`) that approves it —
 *     `Approved`, or `Responded` with the plan card's `decision: approve` (the Agent Requests inbox's answer,
 *     {@link PlanApprovalAnswer}); a request that is neither is `not-approved`, one approved without such a save `not-two-step`;
 *  3. the answering save is the session person's own (`ResponseByUserID` = `RequestForUserID` = the run's user = the Record
 *     Change's user, not the MJ system user) — `not-human`. `ResponseSource` is never read;
 *  4. that person may create `MJ: ML Training Pipelines` and `MJ: ML Models` rows — `responder-not-permitted`;
 *  5. the plan is the one presented: the presenting run's stored `PlanHash` equals the current payload's, and the
 *     answering save's `ResponseData.plan`, when present, equals the presented text — `plan-changed`, `plan-edited`;
 *
 * plus consumption: a claim of the request exists — `consumed`, checked first (F-003), so a turn after a claim sees the
 * claim whatever the request's row says now. The approval is read from the answering save's Record
 * Change, never the current row, so a later save of `ResponseData`, `ResponseByUserID` or `ResumingAgentRunID` changes
 * nothing.
 *
 * **Chat (PR 6).** Explorer's chat sends no `lastRunId`, so a chat turn's run has no `LastRunID`: it joins the session of
 * its conversation's presenting run ({@link BuildApprovalResolver.SessionRuns}), its request is the one its plan-card
 * answer names ({@link ChatPlanAnswer.MatchRequest}), and rule 2's answer for a request still `Requested` is the
 * person's approving card answer in the conversation ({@link ChatPlanAnswer.ForRequest}), whose authorship
 * `PlanAnswerAuthorshipGuard` checks when it is saved.
 *
 * Rule 3 needs to know that a save was a person's: the answering-save hook (`CheckAnsweringSave`, a PS `PreSave` hook)
 * records an answer to the orchestrator's request made by anything else — an API-key session, the MJ system user, server
 * code acting as the person (an agent run's Update Record) — with no responder, so its Record Change says so.
 */
import {
  CompositeKey, RunView, ServerOperationScopeManager, WellKnownUserSource,
  type BaseEntity, type IMetadataProvider, type PreSaveHook, type UserInfo,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJAIAgentRequestEntity, type MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { JsonParse, type BuildApproval, type BuildApprovalPermissionEntity, type JsonObject } from '@memberjunction/predictive-studio-core';

import { PreSaveHookRegistration } from '../registry/pre-save-hook-registration';
import { BuildApprovalClaims } from './build-approval-claims';
import { ChatPlanAnswer, type ChatPlanApproval, type PresentingRequest } from './chat-plan-answer';
import { PlanApprovalAnswer } from './plan-approval-answer';
import type { AgentBuildApprovalRefusal } from './control-path';

/** The run columns the session walk reads. */
export type SessionRun = Pick<MJAIAgentRunEntity, 'ID' | 'AgentID' | 'LastRunID' | 'UserID' | 'Status' | 'StartedAt' | 'LastHeartbeatAt' | 'FinalPayload'>;

/** The request columns the rule reads. */
type RequestRow = Pick<MJAIAgentRequestEntity,
  'ID' | 'Status' | 'RequestForUserID' | 'OriginatingAgentRunID' | 'OriginatingAgentRunStepID' | 'RespondedAt'> & { readonly __mj_CreatedAt: Date | string };

/** The Plan step columns the rule reads. */
interface PlanStepRow { readonly ID: string; readonly AgentRunID: string; readonly StepName: string; readonly StepType: string; readonly InputData: string | null }

/** A Record Change of the request, as stored. */
interface RequestChangeRow { readonly Type: string; readonly UserID: string; readonly ChangedAt: Date | string; readonly FullRecordJSON: string | null }

/** The save that answered the request: who made it and the row as it saved it (for a chat answer, its detail). */
interface AnsweringSave { readonly UserID: string; readonly Row: JsonObject; readonly ChangedAt: Date | string; readonly DetailID?: string }

/** The request rows of a session and what the rules read beside them. */
interface RequestEvidence {
  readonly Step: PlanStepRow | null;
  readonly Changes: readonly RequestChangeRow[];
}

/** The request a turn answers, with its session's runs and requests (oldest first). */
interface SelectedRequest {
  readonly Session: SessionRun[];
  readonly Requests: RequestRow[];
  readonly Request: RequestRow;
}

/** Set once this copy of the module has registered (or found) its hook. */
let registered = false;

/** The approval rule (D-090 rules 1–5 and consumption), as statics. */
export class BuildApprovalResolver {
  /** The orchestrator agent whose Plan-step requests the rule reads (and the hook guards). */
  public static readonly ORCHESTRATOR_AGENT_NAME = ChatPlanAnswer.ORCHESTRATOR_AGENT_NAME;
  /** The run step `BaseAgent.executePlanStep` writes for a presented plan. */
  public static readonly PLAN_STEP_NAME = ChatPlanAnswer.PLAN_STEP_NAME;
  /** The global mark of the answering-save hook. */
  public static readonly HookMark: symbol = Symbol.for('@memberjunction/predictive-studio:agent-request-answer-guard');
  /** The entities a responder must be able to create rows of (D-090 rule 4). */
  public static readonly PERMISSION_ENTITIES: readonly BuildApprovalPermissionEntity[] = ['MJ: ML Training Pipelines', 'MJ: ML Models'];
  /** The statuses that answer a request. */
  private static readonly answeredStatuses: readonly MJAIAgentRequestEntity['Status'][] = ['Approved', 'Rejected', 'Responded'];
  /** The statuses an approving answer leaves the request in ({@link PlanApprovalAnswer}). */
  private static readonly approvingStatuses: readonly MJAIAgentRequestEntity['Status'][] = ['Approved', 'Responded'];

  /**
   * The approval the session holds for the plan whose hash is `planHash` (the current payload's), or why it holds none.
   *
   * @throws Error when a read fails (a database failure is not a refusal)
   */
  public static async Resolve(run: MJAIAgentRunEntity, planHash: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<BuildApproval | AgentBuildApprovalRefusal> {
    const selected = await BuildApprovalResolver.selectRequest(run, provider, contextUser);
    if ('kind' in selected) return selected;
    const { Session: session, Requests: requests, Request: request } = selected;
    const claimId = await BuildApprovalResolver.NotClaimed(request.ID, provider, contextUser);
    if (claimId !== null) return { kind: 'consumed', claimId };
    const evidence = await BuildApprovalResolver.evidenceFor(request, provider, contextUser);
    if (!BuildApprovalResolver.CreatedByOrchestratorRun(request, requests, session, evidence.Step, run)) return { kind: 'not-agent-created', requestId: request.ID };
    const answer = await BuildApprovalResolver.answerOf(request, evidence, provider, contextUser);
    if ('kind' in answer) return answer;
    const notHuman = BuildApprovalResolver.ResponderIsSessionPerson(answer, request, run);
    if (notHuman !== null) return { kind: 'not-human', userId: notHuman };
    const responder = UserCache.Instance.UserByID(answer.UserID);
    if (!responder) return { kind: 'not-human', userId: answer.UserID };
    const missing = BuildApprovalResolver.ResponderMayBuild(responder, provider);
    if (missing !== null) return { kind: 'responder-not-permitted', userId: responder.ID, entity: missing };
    const presenting = session.find((r) => UUIDsEqual(r.ID, request.OriginatingAgentRunID ?? ''));
    const planRefusal = BuildApprovalResolver.PlanHashMatches(presenting?.FinalPayload ?? null, planHash, answer, evidence.Step, request.ID);
    if (planRefusal !== null) return planRefusal;
    return BuildApprovalResolver.approvalOf(request, answer, presenting?.FinalPayload ?? null, planHash, run);
  }

  /**
   * The request the turn of `run` answers, with its session's runs and requests. A turn continuing a session
   * (`LastRunID`) and a chat turn whose newest user message is not a plan-card answer take the session's newest request,
   * as before. A chat turn (no `LastRunID`) whose newest user message answers a plan card takes the request that card
   * presented ({@link ChatPlanAnswer.MatchRequest}, by plan text, never the newest), and that request's session;
   * a card that matches several is `not-approved` (Review Focus 1), one that matches none is `plan-edited` when a request
   * is open (the card's plan is not the presented text: edited, or an older plan's card), else `not-approved`.
   */
  protected static async selectRequest(run: MJAIAgentRunEntity, provider: IMetadataProvider, contextUser: UserInfo): Promise<SelectedRequest | AgentBuildApprovalRefusal> {
    const answer = !run.LastRunID ? await ChatPlanAnswer.TurnAnswer(run, provider, contextUser) : null;
    if (answer === null || !run.ConversationID) {
      const session = await BuildApprovalResolver.SessionRuns(run, provider, contextUser);
      const requests = await BuildApprovalResolver.sessionRequests(session, provider, contextUser);
      const request = requests[requests.length - 1];
      return request ? { Session: session, Requests: requests, Request: request } : { kind: 'no-request' };
    }
    const presenting = await ChatPlanAnswer.PresentingRequests(run.ConversationID, run.AgentID, provider, contextUser);
    const match = ChatPlanAnswer.MatchRequest(presenting, answer);
    if ('Refusal' in match) return BuildApprovalResolver.unmatchedAnswer(presenting, match.Refusal);
    const matched = presenting.find((p) => UUIDsEqual(p.RequestID, match.RequestID));
    const session = await BuildApprovalResolver.sessionThrough(run, matched?.OriginatingAgentRunID ?? null, provider, contextUser);
    const requests = await BuildApprovalResolver.sessionRequests(session, provider, contextUser);
    const request = requests.find((r) => UUIDsEqual(r.ID, match.RequestID));
    return request ? { Session: session, Requests: requests, Request: request } : { kind: 'no-request' };
  }

  /** The refusal of a card answer that matches no request, or several. */
  private static unmatchedAnswer(presenting: readonly PresentingRequest[], refusal: 'no-match' | 'ambiguous'): AgentBuildApprovalRefusal {
    if (presenting.length === 0) return { kind: 'no-request' };
    const open = presenting.find((p) => p.Status === 'Requested');
    if (refusal === 'no-match' && open) return { kind: 'plan-edited', requestId: open.RequestID };
    return { kind: 'not-approved', status: 'Requested' };
  }

  /**
   * The session's runs: the current run, then each `LastRunID` predecessor in turn (D5-24). Each hop's ID is known only
   * once the previous run is read, so the walk reads one run at a time; a repeated ID ends it. A run with no `LastRunID`
   * in a conversation (a chat turn: Explorer's chat sends no `lastRunId`) joins the session of the conversation's
   * presenting run — the originating run of the newest Plan-step request of this agent there that is `Requested` or
   * claimed (a request closed by `RecordChatAnswer` still links, F-015) — and that run's own `LastRunID` chain.
   */
  public static async SessionRuns(run: MJAIAgentRunEntity, provider: IMetadataProvider, contextUser: UserInfo): Promise<SessionRun[]> {
    if (run.LastRunID || !run.ConversationID) return BuildApprovalResolver.sessionThrough(run, run.LastRunID, provider, contextUser);
    const presenting = await ChatPlanAnswer.PresentingRequests(run.ConversationID, run.AgentID, provider, contextUser);
    const newest = presenting.find((p) => p.Status === 'Requested' || p.HasClaim);
    return BuildApprovalResolver.sessionThrough(run, newest?.OriginatingAgentRunID ?? null, provider, contextUser);
  }

  /** `run`, then `first` and each `LastRunID` predecessor of it; a repeated ID (or `run` itself) ends the walk. */
  private static async sessionThrough(run: MJAIAgentRunEntity, first: string | null, provider: IMetadataProvider, contextUser: UserInfo): Promise<SessionRun[]> {
    const runs: SessionRun[] = [run];
    const seen = new UUIDSet([run.ID]);
    let next = first;
    while (next && !seen.Has(next)) {
      seen.Add(next);
      const found = await BuildApprovalResolver.readRun(next, provider, contextUser);
      if (!found) break;
      runs.push(found);
      next = found.LastRunID;
    }
    return runs;
  }

  /**
   * Rule 2's answer: the request's own answering save (an `Approved` or approving `Responded` request, read from its
   * Record Changes — the inbox and `RespondToAgentRequest`), or, for a request still `Requested`, the person's approving
   * plan-card answer in the conversation ({@link ChatPlanAnswer.ForRequest}; its authorship is checked at save time by
   * `PlanAnswerAuthorshipGuard`). Neither → the refusal.
   */
  private static async answerOf(request: RequestRow, evidence: RequestEvidence, provider: IMetadataProvider, contextUser: UserInfo): Promise<AnsweringSave | AgentBuildApprovalRefusal> {
    if (request.Status === 'Requested') {
      const chat = await ChatPlanAnswer.ForRequest(request, ChatPlanAnswer.PlanTextOf(evidence.Step?.InputData ?? null), provider, contextUser);
      return chat ? BuildApprovalResolver.chatAnswer(chat) : { kind: 'not-approved', status: request.Status };
    }
    if (!BuildApprovalResolver.approvingStatuses.includes(request.Status)) return { kind: 'not-approved', status: request.Status };
    const answer = BuildApprovalResolver.AnsweredInSeparateSave(evidence.Changes);
    if (answer) return answer;
    return request.Status === 'Approved' ? { kind: 'not-two-step', requestId: request.ID } : { kind: 'not-approved', status: request.Status };
  }

  /** A chat approval as the answering save the rules read: the person, the card's answer and when it was saved. */
  private static chatAnswer(chat: ChatPlanApproval): AnsweringSave {
    const respondedAt = chat.RespondedAt.toISOString();
    return {
      UserID: chat.UserID,
      Row: { Status: 'Responded', ResponseByUserID: chat.UserID, ResponseData: chat.ResponseData, RespondedAt: respondedAt },
      ChangedAt: respondedAt,
      DetailID: chat.DetailID,
    };
  }

  /** True when the agent named on a request is the orchestrator (the request view's `Agent` name). */
  public static IsOrchestratorAgent(agentId: string, agentName?: string | null): boolean {
    return Boolean(agentId) && agentName === BuildApprovalResolver.ORCHESTRATOR_AGENT_NAME;
  }

  /** Registers the answering-save hook once per process. */
  public static Register(): void {
    if (registered) return;
    registered = true;
    const hook: PreSaveHook = (entity) => BuildApprovalResolver.CheckAnsweringSave(entity);
    PreSaveHookRegistration.RegisterOnce(BuildApprovalResolver.HookMark, hook, ['MJ: AI Agent Requests']);
  }

  /**
   * The answering-save hook's body. A save that answers the orchestrator's request keeps its responder only when it is
   * the person's own client save (inside a client CRUD boundary, not the MJ system user, not an API-key session); any
   * other answering save is recorded with no responder (rule 3 then refuses it). Always allows the save.
   */
  public static async CheckAnsweringSave(entity: BaseEntity): Promise<boolean> {
    if (entity.EntityInfo?.Name !== 'MJ: AI Agent Requests' || !(entity instanceof MJAIAgentRequestEntity)) return true;
    if (entity.OriginatingTaskID != null || !BuildApprovalResolver.IsOrchestratorAgent(entity.AgentID, entity.Agent)) return true;
    if (!BuildApprovalResolver.answers(entity)) return true;
    if (!BuildApprovalResolver.IsPersonSave(entity.ContextCurrentUser)) entity.ResponseByUserID = null;
    return true;
  }

  /** True when the code running now is `user`'s own client save: a person, not a key, not the MJ system user. */
  public static IsPersonSave(user: UserInfo | null | undefined): boolean {
    if (!user || WellKnownUserSource.Instance.IsSystemUser(user)) return false;
    if (user.APIKeyRowFilters !== undefined) return false;
    return ServerOperationScopeManager.Instance.IsInDirectClientCrud();
  }

  /** Rule 1: the request is the first one the session's orchestrator Plan step raised. */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static CreatedByOrchestratorRun(request: RequestRow, requests: readonly RequestRow[], session: readonly SessionRun[], step: PlanStepRow | null, run: MJAIAgentRunEntity): boolean {
    const origin = session.find((r) => UUIDsEqual(r.ID, request.OriginatingAgentRunID ?? ''));
    if (!origin || !UUIDsEqual(origin.AgentID, run.AgentID) || !step) return false;
    if (!UUIDsEqual(step.AgentRunID, origin.ID) || step.StepName !== BuildApprovalResolver.PLAN_STEP_NAME || step.StepType !== 'Plan') return false;
    const first = requests.find((r) => UUIDsEqual(r.OriginatingAgentRunStepID ?? '', step.ID));
    return first !== undefined && UUIDsEqual(first.ID, request.ID);
  }

  /**
   * Rule 2: the request's Record Changes open with a create of a `Requested` row with no responder, and a later update
   * moved it to an approving answer ({@link PlanApprovalAnswer.IsApproval}). Returns the newest such update (the answering
   * save), or null.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static AnsweredInSeparateSave(changes: readonly RequestChangeRow[]): AnsweringSave | null {
    const ordered = [...changes].sort((a, b) => new Date(a.ChangedAt).getTime() - new Date(b.ChangedAt).getTime());
    const create = ordered[0];
    const created = create ? BuildApprovalResolver.rowOf(create) : null;
    if (!create || create.Type !== 'Create' || !created || created.Status !== 'Requested' || created.ResponseByUserID) return null;
    let approved = false;
    let answer: AnsweringSave | null = null;
    for (const change of ordered.slice(1)) {
      const row = BuildApprovalResolver.rowOf(change);
      if (!row || change.Type !== 'Update') continue;
      const approves = PlanApprovalAnswer.IsApproval(JsonParse.JsonString(row, 'Status'), JsonParse.JsonString(row, 'ResponseData'));
      if (approves && !approved) answer = { UserID: change.UserID, Row: row, ChangedAt: change.ChangedAt };
      approved = approves;
    }
    return answer;
  }

  /** Rule 3: null when the answering save is the session person's own, else the user it names (or the saver). */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static ResponderIsSessionPerson(answer: AnsweringSave, request: RequestRow, run: MJAIAgentRunEntity): string | null {
    const responder = JsonParse.JsonString(answer.Row, 'ResponseByUserID');
    if (!responder) return answer.UserID;
    const person = request.RequestForUserID;
    const sameUser = Boolean(person) && UUIDsEqual(responder, person ?? '') && UUIDsEqual(responder, answer.UserID) && UUIDsEqual(responder, run.UserID ?? '');
    if (!sameUser) return responder;
    const user = UserCache.Instance.UserByID(responder);
    return user && !WellKnownUserSource.Instance.IsSystemUser(user) ? null : responder;
  }

  /** Rule 4: null when `user` may create rows of both entities, else the first one it may not. */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static ResponderMayBuild(user: UserInfo, provider: IMetadataProvider): BuildApprovalPermissionEntity | null {
    for (const name of BuildApprovalResolver.PERMISSION_ENTITIES) {
      const entity = provider.EntityByName(name);
      if (!entity || !entity.GetUserPermisions(user).CanCreate) return name;
    }
    return null;
  }

  /** Rule 5: null when the presented plan is the current one and the card was not edited, else the refusal. */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static PlanHashMatches(finalPayload: string | null, planHash: string, answer: AnsweringSave, step: PlanStepRow | null, requestId: string): AgentBuildApprovalRefusal | null {
    const presented = BuildApprovalResolver.jsonObject(finalPayload);
    const approvedHash = presented ? JsonParse.JsonString(presented, 'PlanHash') ?? '' : '';
    if (approvedHash !== planHash) return { kind: 'plan-changed', approvedHash, currentHash: planHash };
    const answered = BuildApprovalResolver.jsonObject(JsonParse.JsonString(answer.Row, 'ResponseData'));
    const editedPlan = answered ? JsonParse.JsonString(answered, 'plan') : null;
    if (editedPlan === null) return null;
    const stepInput = BuildApprovalResolver.jsonObject(step?.InputData ?? null);
    const presentedText = stepInput ? JsonParse.JsonString(stepInput, 'plan') : null;
    return ChatPlanAnswer.SameText(editedPlan, presentedText) ? null : { kind: 'plan-edited', requestId };
  }

  /** Consumption: the ID of the request's claim, or null when it is unclaimed. */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static async NotClaimed(requestId: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<string | null> {
    return (await BuildApprovalClaims.ForRequest(requestId, provider, contextUser))?.ID ?? null;
  }

  /** The approval of a request that met every rule. */
  private static approvalOf(request: RequestRow, answer: AnsweringSave, finalPayload: string | null, planHash: string, run: MJAIAgentRunEntity): BuildApproval {
    const presented = BuildApprovalResolver.jsonObject(finalPayload);
    const respondedAt = JsonParse.JsonString(answer.Row, 'RespondedAt');
    return {
      planId: (presented ? JsonParse.JsonString(presented, 'PlanId') : null) || request.OriginatingAgentRunID || request.ID,
      planHash,
      approvedBy: { kind: 'human', userId: JsonParse.JsonString(answer.Row, 'ResponseByUserID') ?? answer.UserID },
      conversationDetailId: answer.DetailID ?? run.ConversationDetailID ?? null,
      approvedAt: new Date(respondedAt ?? answer.ChangedAt).toISOString(),
      requestId: request.ID,
    };
  }

  /** The session's requests (not a workflow step's), oldest first. */
  private static async sessionRequests(session: readonly SessionRun[], provider: IMetadataProvider, contextUser: UserInfo): Promise<RequestRow[]> {
    const ids = session.map((r) => `'${EscapeSQLString(r.ID)}'`).join(', ');
    const result = await RunView.FromMetadataProvider(provider).RunView<RequestRow>({
      EntityName: 'MJ: AI Agent Requests',
      ExtraFilter: `OriginatingAgentRunID IN (${ids}) AND OriginatingTaskID IS NULL`,
      Fields: ['ID', 'Status', 'RequestForUserID', 'OriginatingAgentRunID', 'OriginatingAgentRunStepID', 'RespondedAt', '__mj_CreatedAt'],
      OrderBy: '__mj_CreatedAt ASC',
      ResultType: 'simple',
      BypassCache: true,
    }, contextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading the session's agent requests failed: ${result.ErrorMessage || 'unknown error'}`);
    return [...result.Results].sort((a, b) => new Date(a.__mj_CreatedAt).getTime() - new Date(b.__mj_CreatedAt).getTime());
  }

  /** The request's Plan step and Record Changes, in one batch. */
  private static async evidenceFor(request: RequestRow, provider: IMetadataProvider, contextUser: UserInfo): Promise<RequestEvidence> {
    const requestEntity = provider.EntityByName('MJ: AI Agent Requests');
    if (!requestEntity) throw new Error('Predictive Studio: the MJ: AI Agent Requests entity is not in this provider\'s metadata');
    const recordId = CompositeKey.FromID(request.ID).ToURLSegment(); // 'MJ: AI Agent Requests' — Record Changes store the prefixed segment
    const [steps, changes] = await RunView.FromMetadataProvider(provider).RunViews([
      {
        EntityName: 'MJ: AI Agent Run Steps',
        ExtraFilter: `ID='${EscapeSQLString(request.OriginatingAgentRunStepID ?? '00000000-0000-0000-0000-000000000000')}'`,
        Fields: ['ID', 'AgentRunID', 'StepName', 'StepType', 'InputData'],
        ResultType: 'simple',
        BypassCache: true,
      },
      {
        EntityName: 'MJ: Record Changes',
        ExtraFilter: `EntityID='${EscapeSQLString(requestEntity.ID)}' AND RecordID='${EscapeSQLString(recordId)}'`,
        Fields: ['Type', 'UserID', 'ChangedAt', 'FullRecordJSON'],
        OrderBy: 'ChangedAt ASC',
        ResultType: 'simple',
        BypassCache: true,
      },
    ], contextUser);
    if (!steps.Success || !changes.Success) throw new Error(`Predictive Studio: reading request ${request.ID}'s plan step and record changes failed: ${steps.ErrorMessage || changes.ErrorMessage || 'unknown error'}`);
    const step = (steps.Results as PlanStepRow[]).find((s) => UUIDsEqual(s.ID, request.OriginatingAgentRunStepID ?? '')) ?? null;
    return { Step: step, Changes: changes.Results as RequestChangeRow[] };
  }

  /** One run of the session walk, or null when it is not found. */
  private static async readRun(id: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<SessionRun | null> {
    const result = await RunView.FromMetadataProvider(provider).RunView<SessionRun>({
      EntityName: 'MJ: AI Agent Runs',
      ExtraFilter: `ID='${EscapeSQLString(id)}'`,
      Fields: ['ID', 'AgentID', 'LastRunID', 'UserID', 'Status', 'StartedAt', 'LastHeartbeatAt', 'FinalPayload'],
      ResultType: 'simple',
      MaxRows: 1,
      BypassCache: true,
    }, contextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading agent run ${id} failed: ${result.ErrorMessage || 'unknown error'}`);
    return result.Results[0] ?? null;
  }

  /** Whether the save moves the request into an answered status (a create included). */
  private static answers(entity: MJAIAgentRequestEntity): boolean {
    if (!BuildApprovalResolver.answeredStatuses.includes(entity.Status)) return false;
    return !entity.IsSaved || entity.GetFieldByName('Status')?.OldValue !== entity.Status;
  }

  /** A Record Change's stored row, or null when it holds none. */
  private static rowOf(change: RequestChangeRow): JsonObject | null {
    return BuildApprovalResolver.jsonObject(change.FullRecordJSON);
  }

  /** A JSON object column's value, or null. */
  private static jsonObject(text: string | null): JsonObject | null {
    if (!text) return null;
    const parsed = JsonParse.ParseJsonText(text, 'json');
    return parsed.Ok && JsonParse.IsJsonObject(parsed.Value) ? parsed.Value : null;
  }
}
