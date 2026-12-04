/**
 * @module agent/plan-approval-answer
 *
 * `PlanApprovalAnswer` — whether an answer to the orchestrator's plan request approves the build. A request is answered
 * two ways: `RespondToAgentRequest` saves `Approved`; the Agent Requests inbox, which renders the request's plan card
 * (`AgentFeedbackCoordinator.BuildPlanApprovalForm`), saves `Responded` with the card's fields in `ResponseData`, its
 * `decision` field `approve` or `reject`. Both are a person's approval only when they say approve.
 */
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { JsonParse } from '@memberjunction/predictive-studio-core';

/** Reads the approving answer to the orchestrator's plan request, as statics. */
export class PlanApprovalAnswer {
  /** The plan card's decision field (`BuildPlanApprovalForm`'s question id). */
  public static readonly DECISION_FIELD = 'decision';
  /** The plan card's approving decision value. */
  public static readonly APPROVE = 'approve';

  /**
   * True when a request answered with `status` and `responseData` approves the build: `Approved`, or `Responded` with
   * `ResponseData.decision` = `approve`. Every other status, a reject, a missing decision or unreadable `ResponseData` is not.
   */
  public static IsApproval(status: MJAIAgentRequestEntity['Status'] | string | null, responseData: string | null): boolean {
    if (status === 'Approved') return true;
    if (status !== 'Responded' || !responseData) return false;
    const parsed = JsonParse.ParseJsonText(responseData, 'json');
    if (!parsed.Ok || !JsonParse.IsJsonObject(parsed.Value)) return false;
    return JsonParse.JsonString(parsed.Value, PlanApprovalAnswer.DECISION_FIELD) === PlanApprovalAnswer.APPROVE;
  }
}
