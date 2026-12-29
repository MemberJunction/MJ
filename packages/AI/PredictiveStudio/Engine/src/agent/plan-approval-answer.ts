/**
 * @module agent/plan-approval-answer
 *
 * `PlanApprovalAnswer` — whether an answer to the orchestrator's plan request approves the build. A request is answered
 * two ways: `RespondToAgentRequest` saves `Approved`; the Agent Requests inbox, which renders the request's plan card
 * (`AgentFeedbackCoordinator.BuildPlanApprovalForm`), saves `Responded` with the card's fields in `ResponseData`, its
 * `decision` field `approve` or `reject`. Both are a person's approval only when they say approve. In Chat the card's
 * answer is a `Role='User'` conversation message holding the card's form response ({@link PlanApprovalAnswer.FromMessage}).
 */
import { ConversationUtility, type FormResponseContent } from '@memberjunction/ai-core-plus';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { JsonParse } from '@memberjunction/predictive-studio-core';

/** A plan card's answer as a conversation message carries it: its `decision`, `plan` and `reason` fields. */
export interface PlanCardAnswer {
  readonly Decision: string | null;
  readonly Plan: string | null;
  readonly Reason: string | null;
}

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

  /**
   * The plan card's answer a conversation message carries: the first form response token
   * (`ConversationUtility.CreateFormResponse`, what the card and the inbox resume write) that has a `decision` field.
   * Null for a message with none.
   */
  public static FromMessage(message: string | null): PlanCardAnswer | null {
    if (!message || !message.includes('@{')) return null;
    for (const token of ConversationUtility.ParseSpecialContent(message)) {
      const content = token.content;
      if (token.mode !== 'form' || !('fields' in content) || !Array.isArray(content.fields)) continue;
      const fields = content.fields;
      const decision = PlanApprovalAnswer.fieldText(fields, PlanApprovalAnswer.DECISION_FIELD);
      if (decision === null) continue;
      return { Decision: decision, Plan: PlanApprovalAnswer.fieldText(fields, 'plan'), Reason: PlanApprovalAnswer.fieldText(fields, 'reason') };
    }
    return null;
  }

  /** A form field's value as text, or null when the field is absent or empty. */
  private static fieldText(fields: FormResponseContent['fields'], name: string): string | null {
    const field = fields.find((f) => f && f.name === name);
    if (!field || field.value === null || field.value === undefined) return null;
    const value: string | number | boolean | object = field.value;
    const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return text === '' ? null : text;
  }
}
