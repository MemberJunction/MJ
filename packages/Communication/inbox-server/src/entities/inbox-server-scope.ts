import { AsyncLocalStorage } from 'node:async_hooks';
import {
  ServerOperationScopeManager,
  WellKnownUserSource,
  type AgentExecutionContextFrame,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import type {
  InboxTriageTriggerSource,
  InboxTriageWorkflowRuntimeState,
  InboxTriageWorkflowServiceRuntime,
} from '../engine/inbox-triage-workflow-types.js';

/**
 * Entities guarded by Inbox server entity subclasses (`MJInboxMessageEntityServer`,
 * `MJInboxEntityLinkEntityServer`, `MJInboxThreadEntityServer`).
 */
export type InboxServerGuardedEntityName =
  | 'MJ: Inbox Messages'
  | 'MJ: Inbox Entity Links'
  | 'MJ: Inbox Threads';

/**
 * Unforgeable in-process scope frame minted strictly by `InboxService` when executing a
 * resolved Inbox Message Triage Workflow for a single authorized `(UserID, WorkflowAgentID, AccountID, ThreadID)`.
 *
 * Security invariants (`#8324`):
 * - Lives in Node `AsyncLocalStorage`, never serialized into JSON or `params.Context` —
 *   no LLM output, GraphQL payload, or external `Execute Agent` call can forge it.
 * - Grants `#8324` Entity-Layer access strictly to `AccountID` ONLY for `WorkflowAgentID`
 *   acting for `UserID`. Sub-agents, other accounts of the same user, other users, and
 *   direct calls by unbound external agents remain unconditionally blocked.
 */
export interface InboxTriageWorkflowScopeFrame {
  readonly UserID: string;
  readonly WorkflowAgentID: string;
  readonly ThreadID: string;
  readonly AccountID: string;
  readonly MessageID: string | null;
  readonly TriggerSource: InboxTriageTriggerSource;
  readonly Provider: IMetadataProvider;
  readonly Service: InboxTriageWorkflowServiceRuntime;
  /**
   * Agent execution frame active immediately BEFORE `InboxService` started the triage workflow
   * (`null` for human UI or background sync runs; non-null when a bound agent initiated triage).
   * Used so rule-triggered automations run under the initiating principal instead of the triage
   * workflow's single-account `#8324` scope.
   */
  readonly InitiatingAgentFrame: AgentExecutionContextFrame | null;
  /**
   * Per-run server-only state bag holding sensitive thread/message context, evaluated rules,
   * AI classification, and per-run caches strictly in-memory so message content is NEVER copied
   * into unguarded `MJ: AI Agent Runs` / `Run Steps` / `Action Execution Logs`.
   */
  readonly State: InboxTriageWorkflowRuntimeState;
}

const TRIAGE_WORKFLOW_SCOPE_ALS_KEY = '__MJ_INBOX_TRIAGE_WORKFLOW_SCOPE_ALS__';

function getTriageWorkflowScopeStorage(): AsyncLocalStorage<InboxTriageWorkflowScopeFrame> {
  const store = GetGlobalObjectStore();
  if (store) {
    const existing = store[TRIAGE_WORKFLOW_SCOPE_ALS_KEY];
    if (existing instanceof AsyncLocalStorage) {
      return existing as AsyncLocalStorage<InboxTriageWorkflowScopeFrame>;
    }
    const created = new AsyncLocalStorage<InboxTriageWorkflowScopeFrame>();
    store[TRIAGE_WORKFLOW_SCOPE_ALS_KEY] = created;
    return created;
  }
  return new AsyncLocalStorage<InboxTriageWorkflowScopeFrame>();
}

/**
 * Execute `work` inside a narrow, user- and account-bound {@link InboxTriageWorkflowScopeFrame}.
 * Must only be invoked by `InboxService` AFTER verifying the caller's access and agent binding
 * for the target thread/account.
 */
export function RunInInboxTriageWorkflowScope<T>(
  frame: InboxTriageWorkflowScopeFrame,
  work: () => T,
): T {
  const frozen: InboxTriageWorkflowScopeFrame = Object.freeze({ ...frame });
  return getTriageWorkflowScopeStorage().run(frozen, work);
}

/** Returns the active server-minted {@link InboxTriageWorkflowScopeFrame}, or `null` if none. */
export function GetActiveInboxTriageWorkflowScope(): InboxTriageWorkflowScopeFrame | null {
  return getTriageWorkflowScopeStorage().getStore() ?? null;
}

/**
 * Returns the active {@link InboxTriageWorkflowScopeFrame} ONLY when the executing
 * `(AgentID, UserID)` — and optional `ThreadID` — match the server-authorized triage run.
 * Returns `null` on any mismatch so `#8324` falls through to strict binding enforcement.
 */
export function MatchActiveInboxTriageWorkflowScope(params: {
  AgentID?: string | null;
  UserID?: string | null;
  ThreadID?: string | null;
}): InboxTriageWorkflowScopeFrame | null {
  const scope = GetActiveInboxTriageWorkflowScope();
  if (!scope) {
    return null;
  }
  if (!params.AgentID || !UUIDsEqual(scope.WorkflowAgentID, params.AgentID)) {
    return null;
  }
  if (!params.UserID || !UUIDsEqual(scope.UserID, params.UserID)) {
    return null;
  }
  if (params.ThreadID && !UUIDsEqual(scope.ThreadID, params.ThreadID)) {
    return null;
  }
  return scope;
}

/**
 * Internal server-engine authority key required for privileged writes to
 * `MJ: Inbox Messages` send-control fields, `MJ: Inbox Threads` immutable identity/routing
 * fields, and `MJ: Inbox Entity Links` snapshot fields.
 * Direct client CRUD and generic agent `Update Record` / `Create Record` actions never
 * hold this frame and are refused by the server entity subclasses.
 */
export const INBOX_INTERNAL_WRITE_OPERATION_KEY = 'Inbox.InternalServerWrite';

/**
 * Prefix list permitted for `ProviderMessageID` when a direct client creates a draft
 * `MJ: Inbox Messages` row outside {@link INBOX_INTERNAL_WRITE_OPERATION_KEY}.
 * Every permitted prefix is a strict subset of {@link PLACEHOLDER_PROVIDER_MESSAGE_ID_PREFIXES}
 * so a direct create can never plant a real provider reply/forward target row.
 */
const DIRECT_CREATE_PROVIDER_MESSAGE_ID_PREFIXES: ReadonlyArray<string> = [
  'draft-',
  'pending-',
];

/**
 * All non-real placeholder prefixes recognized by Inbox server logic (`isRealProviderReplyTarget`,
 * `isRealSyncedThreadMessage`, and `boundReplySource` validation).
 */
const PLACEHOLDER_PROVIDER_MESSAGE_ID_PREFIXES: ReadonlyArray<string> = [
  ...DIRECT_CREATE_PROVIDER_MESSAGE_ID_PREFIXES,
  'ext-draft-',
  'graph-sent-',
];

/**
 * Return `true` only when `raw` is a server-recognised draft or pending placeholder
 * (`'draft-<non-empty>'` or `'pending-<non-empty>'`) with no surrounding whitespace.
 * Case-sensitive by design so mixed-case lookalikes cannot bypass placeholder exclusion.
 */
export function IsAllowedDirectCreateProviderMessageId(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string' || raw !== raw.trim()) {
    return false;
  }
  return DIRECT_CREATE_PROVIDER_MESSAGE_ID_PREFIXES.some(
    (prefix) => raw.startsWith(prefix) && raw.length > prefix.length,
  );
}

/**
 * Return `true` when `raw` is empty/blank or uses any server-recognised non-real
 * `ProviderMessageID` placeholder prefix (`draft-*`, `pending-*`, `ext-draft-*`, `graph-sent-*`).
 */
export function IsPlaceholderProviderMessageId(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') {
    return true;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return true;
  }
  return PLACEHOLDER_PROVIDER_MESSAGE_ID_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * Run `work` inside a narrow, user-bound {@link ServerOperationScopeManager} authority frame
 * permitting mutations on the specified Inbox entities.
 */
export function RunInInboxServerWriteScope<T>(
  userId: string | undefined,
  allowedEntities: ReadonlyArray<InboxServerGuardedEntityName>,
  work: () => T,
): T {
  const scopeManager = ServerOperationScopeManager?.Instance;
  if (scopeManager && typeof scopeManager.RunWithAuthority === 'function') {
    return scopeManager.RunWithAuthority(
      {
        operationKey: INBOX_INTERNAL_WRITE_OPERATION_KEY,
        source: 'ServerEngine',
        allowedEntities,
        userId,
      },
      work,
    );
  }
  return work();
}

/**
 * Return `true` when the active call stack is authorized to mutate server-controlled
 * fields on `entityName` for `actor` (either inside {@link INBOX_INTERNAL_WRITE_OPERATION_KEY}
 * or running as the verified System user).
 */
export function IsInboxServerWriteAuthorized(
  entityName: InboxServerGuardedEntityName,
  actor: UserInfo | undefined,
): boolean {
  if (actor && WellKnownUserSource.Instance.IsSystemUser(actor)) {
    return true;
  }
  const scopeManager = ServerOperationScopeManager?.Instance;
  if (!scopeManager || typeof scopeManager.IsOperationActive !== 'function') {
    return false;
  }
  return scopeManager.IsOperationActive([INBOX_INTERNAL_WRITE_OPERATION_KEY], entityName, actor);
}
