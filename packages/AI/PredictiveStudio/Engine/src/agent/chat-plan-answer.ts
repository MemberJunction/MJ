/**
 * @module agent/chat-plan-answer
 *
 * `ChatPlanAnswer` — the plan card's answer read from the conversation (PR 6, design §5.1 approach 4). The card's
 * Approve button in Chat (and in the PS "New prediction" panel, the same component) saves a `Role='User'`
 * `MJ: Conversation Details` row whose message is the card's form response; Explorer's chat sends no `lastRunId`, so
 * the request stays `Requested` and the answer lives only in that row. This module reads it:
 *
 * - {@link ChatPlanAnswer.ForRequest} — the person's approving answer to one request's card, or null;
 * - {@link ChatPlanAnswer.PresentingRequests} — every Plan-step request of the orchestrator in a conversation, newest
 *   first, with its presented plan text and whether it is claimed (how a turn with no `LastRunID` finds its session);
 * - {@link ChatPlanAnswer.MatchRequest} — which of those requests an answer answers, by its plan text (never "newest").
 *
 * The answering row's authorship is guaranteed at save time by `PlanAnswerAuthorshipGuard` (the entity keeps no Record
 * Changes), so a stored approve answer is a person's own save.
 */
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity, MJAIAgentRunEntity, MJAIAgentRunStepEntity, MJConversationDetailEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { JsonParse } from '@memberjunction/predictive-studio-core';

import { PlanApprovalAnswer, type PlanCardAnswer } from './plan-approval-answer';

/** The request columns {@link ChatPlanAnswer.ForRequest} reads. */
export type ChatAnswerableRequest = Pick<MJAIAgentRequestEntity, 'ID' | 'OriginatingAgentRunID' | 'RequestForUserID'> & { readonly __mj_CreatedAt: Date | string };

/** A person's approving answer to a plan card, saved as a conversation detail. */
export interface ChatPlanApproval {
  /** The `MJ: Conversation Details` row holding the answer. */
  readonly DetailID: string;
  /** The person who saved it (the request's `RequestForUserID`). */
  readonly UserID: string;
  /** When it was saved. */
  readonly RespondedAt: Date;
  /** The answer as the inbox would store it in `ResponseData`: `{ plan, decision, reason? }`. */
  readonly ResponseData: string;
}

/** One Plan-step request of the orchestrator in a conversation. */
export interface PresentingRequest {
  readonly RequestID: string;
  readonly Status: MJAIAgentRequestEntity['Status'];
  readonly OriginatingAgentRunID: string;
  /** The plan text the Plan step presented (`InputData.plan`). */
  readonly PlanText: string | null;
  /** True when a `MJ: ML Build Approval Claims` row exists for the request. */
  readonly HasClaim: boolean;
}

/** Which presenting request an answer answers, or why none. */
export type PlanAnswerMatch = { readonly RequestID: string } | { readonly Refusal: 'no-match' | 'ambiguous' };

/** The run columns read. */
type RunRow = Pick<MJAIAgentRunEntity, 'ID' | 'ConversationID' | 'ConversationDetailID'>;
/** The conversation detail columns read. */
type DetailRow = Pick<MJConversationDetailEntity, 'ID' | 'ConversationID' | 'Role' | 'UserID' | 'Message' | 'BranchID'> & { readonly __mj_CreatedAt: Date | string };
/** The request columns read. */
type RequestRow = Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'AgentID' | 'OriginatingAgentRunID' | 'OriginatingAgentRunStepID' | 'OriginatingTaskID'> & { readonly __mj_CreatedAt: Date | string };
/** The Plan step columns read. */
type StepRow = Pick<MJAIAgentRunStepEntity, 'ID' | 'StepName' | 'StepType' | 'InputData'>;

/** The chat answer of a plan card, as statics. */
export class ChatPlanAnswer {
  /** The orchestrator agent whose plan cards these are. */
  public static readonly ORCHESTRATOR_AGENT_NAME = 'Model Development Agent';
  /** The run step `BaseAgent.executePlanStep` writes for a presented plan. */
  public static readonly PLAN_STEP_NAME = 'Plan Presented for Approval';

  /**
   * The person's approving answer to `request`'s card: the newest `Role='User'` detail of the presenting run's
   * conversation, created after the request, on the presenting run's branch, by the request's user, that answers this
   * card (its `plan` is `presentedPlanText`) — when that answer says approve. Null otherwise (no answer, a reject, an
   * edited plan, another branch, another user, a run with no conversation).
   *
   * @throws Error when a read fails
   */
  public static async ForRequest(request: ChatAnswerableRequest, presentedPlanText: string | null, provider: IMetadataProvider, contextUser: UserInfo): Promise<ChatPlanApproval | null> {
    if (!request.OriginatingAgentRunID || !request.RequestForUserID || presentedPlanText === null) return null;
    const run = await ChatPlanAnswer.readRun(request.OriginatingAgentRunID, provider, contextUser);
    if (!run?.ConversationID) return null;
    const { branchId, details } = await ChatPlanAnswer.readConversation(run, request.__mj_CreatedAt, provider, contextUser);
    const forUser = request.RequestForUserID;
    const answers = details
      .filter((d) => d.Role === 'User' && !!d.UserID && UUIDsEqual(d.UserID, forUser) && ChatPlanAnswer.sameBranch(d.BranchID, branchId))
      .map((d) => ({ Detail: d, Answer: PlanApprovalAnswer.FromMessage(d.Message) }))
      .filter((a): a is { Detail: DetailRow; Answer: PlanCardAnswer } => a.Answer !== null && a.Answer.Plan !== null && ChatPlanAnswer.SameText(a.Answer.Plan, presentedPlanText))
      .sort((a, b) => new Date(b.Detail.__mj_CreatedAt).getTime() - new Date(a.Detail.__mj_CreatedAt).getTime());
    const newest = answers[0];
    if (!newest || newest.Answer.Decision !== PlanApprovalAnswer.APPROVE) return null;
    return ChatPlanAnswer.approvalOf(newest.Detail, newest.Answer, forUser);
  }

  /**
   * Every Plan-step request (`OriginatingTaskID IS NULL`, raised by a `Plan Presented for Approval` step) of `agentId`
   * whose originating run is in `conversationId`, newest first, whatever its status, with its presented plan text and
   * whether it is claimed.
   *
   * @throws Error when a read fails
   */
  public static async PresentingRequests(conversationId: string, agentId: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<PresentingRequest[]> {
    const runIds = await ChatPlanAnswer.conversationRunIds(conversationId, agentId, provider, contextUser);
    if (runIds.length === 0) return [];
    const requests = await ChatPlanAnswer.readRequests(runIds, agentId, provider, contextUser);
    if (requests.length === 0) return [];
    const { steps, claimed } = await ChatPlanAnswer.readStepsAndClaims(requests, provider, contextUser);
    const stepById = IndexByUUID(steps);
    return requests
      .map((r) => ({ Request: r, Step: r.OriginatingAgentRunStepID ? stepById.Get(r.OriginatingAgentRunStepID) : undefined }))
      .filter((x): x is { Request: RequestRow; Step: StepRow } => x.Step !== undefined && x.Step.StepType === 'Plan' && x.Step.StepName === ChatPlanAnswer.PLAN_STEP_NAME)
      .sort((a, b) => new Date(b.Request.__mj_CreatedAt).getTime() - new Date(a.Request.__mj_CreatedAt).getTime())
      .map(({ Request, Step }) => ({
        RequestID: Request.ID, Status: Request.Status, OriginatingAgentRunID: Request.OriginatingAgentRunID ?? '',
        PlanText: ChatPlanAnswer.PlanTextOf(Step.InputData), HasClaim: claimed.Has(Request.ID),
      }));
  }

  /**
   * The request `answer` answers, by the presented plan text: an open (`Requested`) request first — after a failed build
   * the plan is re-presented with the same text, and the person's approve answers the new card, not the claimed one —
   * and a claimed request only when no open request presents that text (a follow-up turn after the claim). Several at
   * the chosen level → `ambiguous`; none (or an answer with no plan) → `no-match`.
   */
  public static MatchRequest(presenting: readonly PresentingRequest[], answer: PlanCardAnswer): PlanAnswerMatch {
    const plan = answer.Plan;
    if (plan === null) return { Refusal: 'no-match' };
    const sameText = presenting.filter((p) => ChatPlanAnswer.SameText(plan, p.PlanText));
    const open = sameText.filter((p) => p.Status === 'Requested');
    const matches = open.length > 0 ? open : sameText.filter((p) => p.HasClaim);
    if (matches.length > 1) return { Refusal: 'ambiguous' };
    return matches[0] ? { RequestID: matches[0].RequestID } : { Refusal: 'no-match' };
  }

  /**
   * The plan card's answer the turn of `run` carries: the newest `Role='User'` detail of the run's conversation on the
   * run's branch, when it is a plan-card answer (any decision). Null for a run with no conversation, or when the newest
   * user message is not a card answer (typed text).
   *
   * @throws Error when a read fails
   */
  public static async TurnAnswer(run: Pick<MJAIAgentRunEntity, 'ConversationID' | 'ConversationDetailID'>, provider: IMetadataProvider, contextUser: UserInfo): Promise<PlanCardAnswer | null> {
    if (!run.ConversationID) return null;
    const { branchId, details } = await ChatPlanAnswer.readConversation({ ID: '', ConversationID: run.ConversationID, ConversationDetailID: run.ConversationDetailID }, null, provider, contextUser);
    const newest = details
      .filter((d) => d.Role === 'User' && ChatPlanAnswer.sameBranch(d.BranchID, branchId))
      .sort((a, b) => new Date(b.__mj_CreatedAt).getTime() - new Date(a.__mj_CreatedAt).getTime())[0];
    return newest ? PlanApprovalAnswer.FromMessage(newest.Message) : null;
  }

  /** The orchestrator agent's ID in this provider's metadata, or null when it is not there. */
  public static async OrchestratorAgentID(provider: IMetadataProvider, contextUser: UserInfo): Promise<string | null> {
    const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>({
      EntityName: 'MJ: AI Agents',
      ExtraFilter: `Name='${EscapeSQLString(ChatPlanAnswer.ORCHESTRATOR_AGENT_NAME)}'`,
      Fields: ['ID'],
      ResultType: 'simple',
      MaxRows: 1,
    }, contextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading the ${ChatPlanAnswer.ORCHESTRATOR_AGENT_NAME} agent failed: ${result.ErrorMessage || 'unknown error'}`);
    return result.Results[0]?.ID ?? null;
  }

  /** The presented plan text a Plan step's `InputData` holds (`{ plan }`), or null. */
  public static PlanTextOf(inputData: string | null): string | null {
    if (!inputData) return null;
    const parsed = JsonParse.ParseJsonText(inputData, 'json');
    return parsed.Ok && JsonParse.IsJsonObject(parsed.Value) ? JsonParse.JsonString(parsed.Value, 'plan') : null;
  }

  /** Two plan texts are the same when they differ only in line endings and surrounding whitespace. */
  public static SameText(a: string, b: string | null): boolean {
    const norm = (s: string): string => s.replace(/\r\n/g, '\n').trim();
    return b !== null && norm(a) === norm(b);
  }

  /** The approval of an approving detail. */
  private static approvalOf(detail: DetailRow, answer: PlanCardAnswer, userId: string): ChatPlanApproval {
    const data: Record<string, string> = { plan: answer.Plan ?? '', decision: answer.Decision ?? '' };
    if (answer.Reason) data.reason = answer.Reason;
    return { DetailID: detail.ID, UserID: userId, RespondedAt: new Date(detail.__mj_CreatedAt), ResponseData: JSON.stringify(data) };
  }

  /** Two branch IDs are the same branch (null is the main line). */
  private static sameBranch(a: string | null, b: string | null): boolean {
    return a === null || b === null ? a === b : UUIDsEqual(a, b);
  }

  /** The presenting run's row, or null. */
  private static async readRun(runId: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<RunRow | null> {
    const result = await RunView.FromMetadataProvider(provider).RunView<RunRow>({
      EntityName: 'MJ: AI Agent Runs',
      ExtraFilter: `ID='${EscapeSQLString(runId)}'`, // pk-filter-ok: MJ core entity keyed by ID
      Fields: ['ID', 'ConversationID', 'ConversationDetailID'],
      ResultType: 'simple',
      MaxRows: 1,
      BypassCache: true,
    }, contextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading agent run ${runId} failed: ${result.ErrorMessage || 'unknown error'}`);
    return result.Results.find((r) => UUIDsEqual(r.ID, runId)) ?? null;
  }

  /** The run's branch and the conversation's user details (created after `after`, when given), in one batch. */
  private static async readConversation(run: RunRow, after: Date | string | null, provider: IMetadataProvider, contextUser: UserInfo): Promise<{ branchId: string | null; details: DetailRow[] }> {
    const since = after === null ? null : new Date(after);
    const conversationId = run.ConversationID ?? '';
    const fields: (keyof DetailRow)[] = ['ID', 'ConversationID', 'Role', 'UserID', 'Message', 'BranchID', '__mj_CreatedAt'];
    const [presenting, users] = await RunView.FromMetadataProvider(provider).RunViews([
      {
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: `ID='${EscapeSQLString(run.ConversationDetailID ?? '00000000-0000-0000-0000-000000000000')}'`, // pk-filter-ok: MJ core entity keyed by ID
        Fields: ['ID', 'BranchID'], ResultType: 'simple', BypassCache: true,
      },
      {
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: `ConversationID='${EscapeSQLString(conversationId)}' AND Role='User'${since ? ` AND __mj_CreatedAt > '${since.toISOString()}'` : ''}`,
        Fields: fields, ResultType: 'simple', BypassCache: true,
      },
    ], contextUser);
    if (!presenting.Success || !users.Success) throw new Error(`Predictive Studio: reading conversation ${conversationId}'s messages failed: ${presenting.ErrorMessage || users.ErrorMessage || 'unknown error'}`);
    const presentingRow = (presenting.Results as Pick<DetailRow, 'ID' | 'BranchID'>[]).find((d) => UUIDsEqual(d.ID, run.ConversationDetailID ?? ''));
    const details = (users.Results as DetailRow[]).filter((d) => UUIDsEqual(d.ConversationID, conversationId) && (since === null || new Date(d.__mj_CreatedAt).getTime() > since.getTime()));
    return { branchId: presentingRow?.BranchID ?? null, details };
  }

  /** The IDs of `agentId`'s runs in the conversation. */
  private static async conversationRunIds(conversationId: string, agentId: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<string[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJAIAgentRunEntity, 'ID' | 'ConversationID' | 'AgentID'>>({
      EntityName: 'MJ: AI Agent Runs',
      ExtraFilter: `ConversationID='${EscapeSQLString(conversationId)}' AND AgentID='${EscapeSQLString(agentId)}'`,
      Fields: ['ID', 'ConversationID', 'AgentID'],
      ResultType: 'simple',
      BypassCache: true,
    }, contextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading conversation ${conversationId}'s agent runs failed: ${result.ErrorMessage || 'unknown error'}`);
    return result.Results.filter((r) => UUIDsEqual(r.ConversationID ?? '', conversationId) && UUIDsEqual(r.AgentID, agentId)).map((r) => r.ID);
  }

  /** The agent's requests (not a workflow step's) raised by `runIds`. */
  private static async readRequests(runIds: readonly string[], agentId: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<RequestRow[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<RequestRow>({
      EntityName: 'MJ: AI Agent Requests',
      ExtraFilter: `OriginatingAgentRunID IN (${ChatPlanAnswer.inList(runIds)}) AND OriginatingTaskID IS NULL AND AgentID='${EscapeSQLString(agentId)}'`,
      Fields: ['ID', 'Status', 'AgentID', 'OriginatingAgentRunID', 'OriginatingAgentRunStepID', 'OriginatingTaskID', '__mj_CreatedAt'],
      ResultType: 'simple',
      BypassCache: true,
    }, contextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading the conversation's agent requests failed: ${result.ErrorMessage || 'unknown error'}`);
    const runs = new UUIDSet(runIds);
    return result.Results.filter((r) => r.OriginatingTaskID == null && runs.Has(r.OriginatingAgentRunID ?? '') && UUIDsEqual(r.AgentID, agentId));
  }

  /** The requests' Plan steps and which requests are claimed, in one batch. */
  private static async readStepsAndClaims(requests: readonly RequestRow[], provider: IMetadataProvider, contextUser: UserInfo): Promise<{ steps: StepRow[]; claimed: UUIDSet }> {
    const stepIds = requests.map((r) => r.OriginatingAgentRunStepID).filter((id): id is string => !!id);
    const requestIds = requests.map((r) => r.ID);
    const [steps, claims] = await RunView.FromMetadataProvider(provider).RunViews([
      { EntityName: 'MJ: AI Agent Run Steps', ExtraFilter: `ID IN (${ChatPlanAnswer.inList(stepIds.length ? stepIds : ['00000000-0000-0000-0000-000000000000'])})`, Fields: ['ID', 'StepName', 'StepType', 'InputData'], ResultType: 'simple', BypassCache: true },
      { EntityName: 'MJ: ML Build Approval Claims', ExtraFilter: `AgentRequestID IN (${ChatPlanAnswer.inList(requestIds)})`, Fields: ['ID', 'AgentRequestID'], ResultType: 'simple', BypassCache: true },
    ], contextUser);
    if (!steps.Success || !claims.Success) throw new Error(`Predictive Studio: reading the requests' plan steps and claims failed: ${steps.ErrorMessage || claims.ErrorMessage || 'unknown error'}`);
    const wanted = new UUIDSet(requestIds);
    const claimed = new UUIDSet((claims.Results as { AgentRequestID: string }[]).map((c) => c.AgentRequestID).filter((id) => wanted.Has(id)));
    return { steps: steps.Results as StepRow[], claimed };
  }

  /** A quoted, escaped SQL IN list. */
  private static inList(ids: readonly string[]): string {
    return ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  }
}
