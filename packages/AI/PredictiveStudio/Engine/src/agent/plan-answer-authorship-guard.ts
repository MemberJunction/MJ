/**
 * @module agent/plan-answer-authorship-guard
 *
 * `PlanAnswerAuthorshipGuard` — who may write a plan card's approve answer into a conversation (PR 6, design §5.1). The
 * chat plan card's Approve saves a `Role='User'` `MJ: Conversation Details` row whose message is the card's form
 * response, and {@link ChatPlanAnswer} reads that row as the person's approval (D-090 rules 2–3). That entity keeps no
 * Record Changes, so who saved the row cannot be read afterwards; this `PreSave` guard decides it at save time.
 *
 * A save of a `Role='User'` detail whose new or changed message carries an approve answer, whose `plan` is the
 * presented text of an **open** (`Requested`) Model Development Agent Plan-step request of that conversation, is refused
 * unless it is the person's own client save ({@link BuildApprovalResolver.IsPersonSave}). Every other save returns
 * `true` synchronously (no read, no Promise): every message without an approve token — almost every chat save — pays
 * nothing. An approve answer that answers no open request is allowed: it approves nothing (`ChatPlanAnswer` matches by
 * plan text), and it is what the Agent Requests inbox's resume writes into the conversation, as server code, once the
 * request it answers is `Responded` (F-005, F-009) — even while another plan request of the conversation is open.
 * A save the guard cannot check (no provider, no system user, a failed read) is refused. The open requests are read as
 * the system user, never the saver: the check must see the requests the resolver will see, whatever the saver may read.
 * The guard runs on an insert and on any update that changes who or where the answer is (`Message`, `Role`, `UserID`,
 * `ConversationID`, `BranchID`).
 */
import { WellKnownUserSource, type BaseEntity, type PreSaveHook, type UserInfo } from '@memberjunction/core';
import { MJConversationDetailEntity } from '@memberjunction/core-entities';

import { GuardContexts } from '../registry/guard-context';
import { PreSaveHookRegistration } from '../registry/pre-save-hook-registration';
import type { RegistryContext } from '../registry/registry-context';
import { BuildApprovalResolver } from './build-approval-resolver';
import { ChatPlanAnswer } from './chat-plan-answer';
import { PlanApprovalAnswer, type PlanCardAnswer } from './plan-approval-answer';

/** Set once this copy of the module has registered (or found) its hook. */
let registered = false;

/** The save-time authorship rule of a chat plan answer. */
export class PlanAnswerAuthorshipGuard {
  /** The global mark of the guard. */
  public static readonly HookMark: symbol = Symbol.for('@memberjunction/predictive-studio:plan-answer-authorship-guard');
  /** The entity the guard watches. */
  public static readonly EntityName = 'MJ: Conversation Details';
  /** The fields whose change on an update re-runs the check (who wrote the answer, its text, and where it lives). */
  public static readonly WatchedFields: readonly string[] = ['Message', 'Role', 'UserID', 'ConversationID', 'BranchID'];

  /** Registers the guard once per process. */
  public static Register(): void {
    if (registered) return;
    registered = true;
    const hook: PreSaveHook = (entity, contextUser) => PlanAnswerAuthorshipGuard.Check(entity, contextUser);
    PreSaveHookRegistration.RegisterOnce(PlanAnswerAuthorshipGuard.HookMark, hook, [PlanAnswerAuthorshipGuard.EntityName]);
  }

  /** Removes the guard and resets the registered flag (for tests; nothing in production calls it). */
  public static Unregister(): boolean {
    registered = false;
    return PreSaveHookRegistration.Unregister(PlanAnswerAuthorshipGuard.HookMark);
  }

  /**
   * The guard's body: `true` synchronously unless the save writes an approve answer into a `Role='User'` detail; then
   * `true` for the person's own save or an answer to no open request, else the refusal.
   */
  protected static Check(entity: BaseEntity, contextUser: UserInfo | undefined): boolean | string | Promise<boolean | string> {
    if (entity.EntityInfo?.Name !== PlanAnswerAuthorshipGuard.EntityName || !(entity instanceof MJConversationDetailEntity)) return true;
    if (entity.Role !== 'User' || (entity.IsSaved && !PlanAnswerAuthorshipGuard.WatchedFields.some((f) => entity.GetFieldByName(f)?.Dirty))) return true;
    const answer = PlanApprovalAnswer.FromMessage(entity.Message);
    if (answer === null || answer.Decision !== PlanApprovalAnswer.APPROVE) return true;
    if (BuildApprovalResolver.IsPersonSave(entity.ContextCurrentUser)) return true;
    return PlanAnswerAuthorshipGuard.checkNonPersonApprove(entity, answer, contextUser);
  }

  /** A non-person approve save: refused when it answers an open plan request of the conversation (or cannot be checked). */
  private static async checkNonPersonApprove(entity: MJConversationDetailEntity, answer: PlanCardAnswer, contextUser: UserInfo | undefined): Promise<boolean | string> {
    const saving = GuardContexts.ForSave(entity.ProviderToUse, contextUser ?? entity.ContextCurrentUser);
    if (saving === null) return PlanAnswerAuthorshipGuard.refusal('the save has no metadata provider or user to check it with');
    try {
      const system = await WellKnownUserSource.Instance.GetSystemUser(saving.Provider);
      if (!system) return PlanAnswerAuthorshipGuard.refusal('the system user, which the open requests are read as, is not available');
      const ctx = { ContextUser: system, Provider: saving.Provider };
      return (await PlanAnswerAuthorshipGuard.answersOpenRequest(entity.ConversationID, answer, ctx))
        ? PlanAnswerAuthorshipGuard.refusal('only the person, saving it themselves, may approve a Predictive Studio plan in a conversation')
        : true;
    } catch (error) {
      return PlanAnswerAuthorshipGuard.refusal(`a read of the conversation's plan requests failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** True when an open Plan-step request of the orchestrator in the conversation presented the answer's plan. */
  private static async answersOpenRequest(conversationId: string, answer: PlanCardAnswer, ctx: RegistryContext): Promise<boolean> {
    const agentId = await ChatPlanAnswer.OrchestratorAgentID(ctx.Provider, ctx.ContextUser);
    if (!agentId || answer.Plan === null) return false;
    const plan = answer.Plan;
    const presenting = await ChatPlanAnswer.PresentingRequests(conversationId, agentId, ctx.Provider, ctx.ContextUser);
    return presenting.some((p) => p.Status === 'Requested' && ChatPlanAnswer.SameText(plan, p.PlanText));
  }

  private static refusal(why: string): string {
    return `Predictive Studio plan answer guard: the save of a ${PlanAnswerAuthorshipGuard.EntityName} approve answer is refused: ${why}.`;
  }
}
