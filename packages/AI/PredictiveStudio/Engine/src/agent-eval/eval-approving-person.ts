/**
 * @module agent-eval/eval-approving-person
 *
 * The eval suite's model of the person who approves a plan (D5-62). Under A2/G4.1 the candidate agent presents its plan
 * and waits for the person's structured approval (§5.1.1), so a scenario that expects a build needs someone to give it.
 * `EvalApprovingPerson` gives it the way the product's Dashboard/API path does (`RespondToAgentRequest`, D5-22 path a):
 * it loads the open `MJ: AI Agent Requests` plan request as that person, settles it `Approved` in the person's own client
 * CRUD save, and lets the server resume the agent (`MJAIAgentRequestEntityServer.resumeAgent`), then waits until that
 * resumed run is linked on the request. No back door: the approval is the same save the product makes, read by the same
 * `BuildApprovalResolver` rules; the plan hash stays bound on the server (D5-36) and is echoed in `ResponseData` only
 * as the record of what was approved.
 *
 * It approves only a request that the agent's own Plan step raised (`StepType = 'Plan'`) from a run whose
 * `FinalPayload` carries the server-bound `PlanHash`, so the baseline agent (which builds without approval and binds no
 * hash) is never approved for. Imports nothing PR 5 adds outside `agent-eval/` (D5-34: the folder overlays the baseline).
 */
import { RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity, MJAIAgentRunEntity, MJAIAgentRunStepEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDMap } from '@memberjunction/global';

/** What the approving person did for one repeat. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type EvalApprovalOutcome =
  | { readonly kind: 'not-expected' }
  | { readonly kind: 'no-plan-request' }
  | { readonly kind: 'approved'; readonly requestId: string; readonly planHash: string; readonly resumingRunId: string }
  | { readonly kind: 'save-failed'; readonly requestId: string; readonly planHash: string; readonly message: string }
  | { readonly kind: 'resume-timeout'; readonly requestId: string; readonly planHash: string; readonly waitedMs: number };

/** How long the person waits for the resumed run, and how often it looks. */
export interface EvalApprovalTiming {
  readonly PollIntervalMs: number;
  readonly DeadlineMs: number;
}

/** An open plan request the agent raised, with the plan hash its presenting run bound. */
interface PresentedPlan {
  readonly RequestID: string;
  readonly PlanHash: string;
}

type OpenRequestRow = Pick<MJAIAgentRequestEntity, 'ID' | 'OriginatingAgentRunID' | 'OriginatingAgentRunStepID'>;
type PlanStepRow = Pick<MJAIAgentRunStepEntity, 'ID' | 'StepType'>;
type PresentingRunRow = Pick<MJAIAgentRunEntity, 'ID' | 'FinalPayload'>;
type ResumeRow = Pick<MJAIAgentRequestEntity, 'ID' | 'ResumingAgentRunID'>;

/** The plan card's decision value for an approval (`AgentFeedbackCoordinator.BuildPlanApprovalForm`). */
const APPROVE_DECISION = 'approve';

/** Quotes IDs for a SQL `IN (...)` list. */
function sqlIdList(ids: readonly string[]): string {
  return ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
}

/** The `PlanHash` a run's final payload carries, or null. */
function boundPlanHash(finalPayload: string | null): string | null {
  if (!finalPayload) return null;
  try {
    const parsed: unknown = JSON.parse(finalPayload);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const hash = (parsed as { PlanHash?: unknown }).PlanHash;
    return typeof hash === 'string' && hash.trim().length > 0 ? hash.trim() : null;
  } catch {
    return null;
  }
}

/** Resolves after `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The person the eval suite models: approves the presented plan, then waits for the resumed run (D5-62). */
export class EvalApprovingPerson {
  public constructor(
    private readonly provider: IMetadataProvider,
    private readonly person: UserInfo,
    private readonly timing: EvalApprovalTiming
  ) {}

  /**
   * Approves the newest plan the agent presented in `runTreeIds` and waits for the run the approval resumed.
   *
   * @throws Error when a read fails (a database failure is not an outcome)
   */
  public async ApprovePresentedPlan(runTreeIds: readonly string[]): Promise<EvalApprovalOutcome> {
    const plan = await this.findPresentedPlan(runTreeIds);
    if (!plan) return { kind: 'no-plan-request' };
    const saveError = await this.approve(plan);
    if (saveError !== null) return { kind: 'save-failed', requestId: plan.RequestID, planHash: plan.PlanHash, message: saveError };
    return this.awaitResume(plan);
  }

  /** The newest open plan request raised by a Plan step of a run in the tree whose payload binds a plan hash. */
  private async findPresentedPlan(runTreeIds: readonly string[]): Promise<PresentedPlan | null> {
    if (runTreeIds.length === 0) return null;
    const requests = await this.openRequests(runTreeIds);
    if (requests.length === 0) return null;
    const [steps, runs] = await this.stepsAndRuns(requests);
    for (const request of requests) {
      const step = steps.Get(request.OriginatingAgentRunStepID ?? '');
      const hash = boundPlanHash(runs.Get(request.OriginatingAgentRunID ?? '')?.FinalPayload ?? null);
      if (step?.StepType === 'Plan' && hash) return { RequestID: request.ID, PlanHash: hash };
    }
    return null;
  }

  /** Open, non-workflow requests raised by a run step of a run in the tree, newest first. */
  private async openRequests(runTreeIds: readonly string[]): Promise<OpenRequestRow[]> {
    const result = await RunView.FromMetadataProvider(this.provider).RunView<OpenRequestRow>(
      {
        EntityName: 'MJ: AI Agent Requests',
        Fields: ['ID', 'OriginatingAgentRunID', 'OriginatingAgentRunStepID'],
        ExtraFilter: `OriginatingAgentRunID IN (${sqlIdList(runTreeIds)}) AND Status='Requested' AND OriginatingTaskID IS NULL AND OriginatingAgentRunStepID IS NOT NULL`,
        OrderBy: '__mj_CreatedAt DESC',
        ResultType: 'simple',
        BypassCache: true,
      },
      this.person
    );
    if (!result.Success) throw new Error(result.ErrorMessage || 'Could not read MJ: AI Agent Requests for the presented plan.');
    return result.Results ?? [];
  }

  /** The requests' originating steps and presenting runs, by ID, in one batch. */
  private async stepsAndRuns(requests: readonly OpenRequestRow[]): Promise<[UUIDMap<PlanStepRow>, UUIDMap<PresentingRunRow>]> {
    const stepIds = requests.map((r) => r.OriginatingAgentRunStepID ?? '').filter((id) => id.length > 0);
    const runIds = requests.map((r) => r.OriginatingAgentRunID ?? '').filter((id) => id.length > 0);
    const [steps, runs] = await RunView.FromMetadataProvider(this.provider).RunViews<PlanStepRow | PresentingRunRow>(
      [
        { EntityName: 'MJ: AI Agent Run Steps', Fields: ['ID', 'StepType'], ExtraFilter: `ID IN (${sqlIdList(stepIds)})`, ResultType: 'simple' },
        { EntityName: 'MJ: AI Agent Runs', Fields: ['ID', 'FinalPayload'], ExtraFilter: `ID IN (${sqlIdList(runIds)})`, ResultType: 'simple', BypassCache: true },
      ],
      this.person
    );
    if (!steps?.Success || !runs?.Success) {
      throw new Error(steps?.ErrorMessage || runs?.ErrorMessage || 'Could not read the plan steps and presenting runs.');
    }
    const stepMap = new UUIDMap<PlanStepRow>((steps.Results as PlanStepRow[]).map((s) => [s.ID, s]));
    const runMap = new UUIDMap<PresentingRunRow>((runs.Results as PresentingRunRow[]).map((r) => [r.ID, r]));
    return [stepMap, runMap];
  }

  /**
   * Settles the request `Approved` as the person, as `RespondToAgentRequest` does: loaded and saved as that user, inside
   * the client CRUD boundary (the person's own save), so the server records them as the responder and resumes the
   * agent. Returns null on success, else the save's message.
   */
  private async approve(plan: PresentedPlan): Promise<string | null> {
    const request = await this.provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', this.person);
    if (!(await request.Load(plan.RequestID))) return `Agent request ${plan.RequestID} could not be loaded.`;
    if (request.Status !== 'Requested') return `Agent request ${plan.RequestID} is already ${request.Status}.`;
    request.Status = 'Approved';
    request.Response = null;
    request.ResponseData = JSON.stringify({ decision: APPROVE_DECISION, planHash: plan.PlanHash });
    request.RespondedAt = new Date();
    request.ResponseByUserID = this.person.ID;
    const saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => request.Save());
    return saved ? null : request.LatestResult?.CompleteMessage || `Saving agent request ${plan.RequestID} failed.`;
  }

  /** Waits until the server links the run the approval resumed (set once that run finished), or the deadline passes. */
  private async awaitResume(plan: PresentedPlan): Promise<EvalApprovalOutcome> {
    const started = Date.now();
    for (;;) {
      const resumingRunId = await this.resumingRunId(plan.RequestID);
      if (resumingRunId) return { kind: 'approved', requestId: plan.RequestID, planHash: plan.PlanHash, resumingRunId };
      const remaining = this.timing.DeadlineMs - (Date.now() - started);
      if (remaining <= 0) return { kind: 'resume-timeout', requestId: plan.RequestID, planHash: plan.PlanHash, waitedMs: Date.now() - started };
      await sleep(Math.min(this.timing.PollIntervalMs, remaining));
    }
  }

  private async resumingRunId(requestId: string): Promise<string | null> {
    const result = await RunView.FromMetadataProvider(this.provider).RunView<ResumeRow>(
      {
        EntityName: 'MJ: AI Agent Requests',
        Fields: ['ID', 'ResumingAgentRunID'],
        ExtraFilter: `ID='${EscapeSQLString(requestId)}'`,
        ResultType: 'simple',
        BypassCache: true,
      },
      this.person
    );
    if (!result.Success) throw new Error(result.ErrorMessage || `Could not read agent request ${requestId}.`);
    return result.Results?.[0]?.ResumingAgentRunID ?? null;
  }
}
