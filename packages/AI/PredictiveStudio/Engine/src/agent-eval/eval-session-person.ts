/**
 * D5-64: the eval suite's agent sessions, and the approvals the suite gives in them (D5-62), belong to a real person, as
 * they do in the product. The `mj test` CLI runs as the MJ system user, whose answering save the product's approval
 * rule refuses (`BuildApprovalResolver`, rule 3), so the driver runs every scenario's session as the D5-46 person
 * (`admin@memberjunction.org`, the user every PR 5 database that runs the CLI holds) and approves as that same person.
 * The person is never the system user: a missing person, or one that resolves to the system user, is refused before
 * any agent run.
 */
import type { UserInfo } from '@memberjunction/core';

/** The D5-46 person every PR 5 database that runs the CLI holds. */
export const EVAL_SESSION_PERSON_EMAIL = 'admin@memberjunction.org';

/** Why the driver refused to run a scenario's session (no agent run started). */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type EvalSessionPersonRefusal =
  | { readonly kind: 'person-missing'; readonly email: string }
  | { readonly kind: 'person-is-system'; readonly email: string; readonly userId: string };

/** The person a scenario's session runs as, or the typed refusal. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type EvalSessionPersonResult = { readonly kind: 'person'; readonly user: UserInfo } | EvalSessionPersonRefusal;

/** How the person is found: a user by email, and whether a user is the MJ system user. */
export interface EvalSessionPersonLookup {
  ByEmail(email: string): UserInfo | undefined;
  IsSystemUser(user: UserInfo): boolean;
}

/** Resolves the eval session's person (D5-64). */
export class EvalSessionPerson {
  /** The configured person, or the typed refusal (missing, or the system user). */
  public static Resolve(lookup: EvalSessionPersonLookup, email: string = EVAL_SESSION_PERSON_EMAIL): EvalSessionPersonResult {
    const user = lookup.ByEmail(email);
    if (!user) return { kind: 'person-missing', email };
    if (lookup.IsSystemUser(user)) return { kind: 'person-is-system', email, userId: user.ID };
    return { kind: 'person', user };
  }

  /** The refusal's message, for the test run's failure memo. */
  public static Describe(refusal: EvalSessionPersonRefusal): string {
    return refusal.kind === 'person-missing'
      ? `eval-person-refused: no user with email '${refusal.email}' (the D5-46 person); the eval never runs a session as the system user.`
      : `eval-person-refused: '${refusal.email}' resolves to the system user ${refusal.userId}; a session and its approval must belong to a person.`;
  }
}
