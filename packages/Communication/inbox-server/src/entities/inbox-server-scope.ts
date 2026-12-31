import { AsyncLocalStorage } from 'node:async_hooks';
import {
  DatabaseProviderBase,
  RunInEntityTransaction,
  ServerOperationScopeManager,
  WellKnownUserSource,
  type AgentExecutionContextFrame,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { MJInboxMessageEntity } from '@memberjunction/core-entities';
import { GetGlobalObjectStore, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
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
  | 'MJ: Inbox Threads'
  | 'MJ: Inbox Accounts';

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
const MESSAGE_METADATA_LOCKS_KEY = '__MJ_INBOX_MESSAGE_METADATA_LOCKS__';
const providerLockFallbackIds = new WeakMap<IMetadataProvider, string>();
let nextProviderLockFallbackId = 1;

function getSharedMessageMetadataLocks(): Map<string, Promise<unknown>> {
  const store = GetGlobalObjectStore();
  if (store) {
    const existing = store[MESSAGE_METADATA_LOCKS_KEY];
    if (existing instanceof Map) {
      return existing as Map<string, Promise<unknown>>;
    }
    const created = new Map<string, Promise<unknown>>();
    store[MESSAGE_METADATA_LOCKS_KEY] = created;
    return created;
  }
  return new Map<string, Promise<unknown>>();
}

/** Stable cross-request database key for per-message and per-thread locks (Astra R6-M12 / Opus R6-M3). */
export function ResolveInboxMetadataProviderLockKey(provider: IMetadataProvider): string {
  const conn = provider.InstanceConnectionString?.trim();
  if (conn) {
    return conn;
  }
  let id = providerLockFallbackIds.get(provider);
  if (!id) {
    id = `provider-${nextProviderLockFallbackId++}`;
    providerLockFallbackIds.set(provider, id);
  }
  return id;
}

/** Serializes concurrent in-process metadata/claim mutations for `(database, lockKey)` (Astra R6-M12 / R7-M14). */
export async function WithInboxMessageMetadataLock<T>(
  provider: IMetadataProvider,
  lockId: string,
  work: () => Promise<T>,
): Promise<T> {
  const locks = getSharedMessageMetadataLocks();
  const key = `${ResolveInboxMetadataProviderLockKey(provider)}::${lockId.trim().toLowerCase()}`;
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => work());
  locks.set(key, next);
  try {
    return await next;
  } finally {
    if (locks.get(key) === next) {
      locks.delete(key);
    }
  }
}

/** Return `true` when `provider` supports real provider-arbitrated entity transactions (`RunInEntityTransaction`). */
export function SupportsInboxEntityTransactions(provider: IMetadataProvider): boolean {
  return (
    'SupportsEntityTransactions' in provider &&
    (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
    'BeginEntityTransaction' in provider &&
    typeof (provider as { BeginEntityTransaction?: unknown }).BeginEntityTransaction === 'function'
  );
}

/** Opens a DB entity transaction when `provider` supports `RunInEntityTransaction` so row locks hold until commit/rollback. */
export async function RunInOptionalInboxMessageMetadataTx<T>(
  provider: IMetadataProvider,
  work: () => Promise<T>,
): Promise<T> {
  if (SupportsInboxEntityTransactions(provider)) {
    return RunInEntityTransaction(provider as Parameters<typeof RunInEntityTransaction>[0], work);
  }
  return work();
}

/** Acquires a cross-worker SQL row lock on `MJ: Inbox Messages` and returns the fresh `MetadataJSON` (Astra R7-M14). */
export async function LockFreshInboxMessageMetadataJson(
  provider: IMetadataProvider,
  user: UserInfo,
  msg: MJInboxMessageEntity,
  isSharedNonOwner: boolean,
): Promise<string | null> {
  if (provider instanceof DatabaseProviderBase && IsValidUUID(msg.ID)) {
    const entityInfo = provider.EntityByName?.('MJ: Inbox Messages');
    const schema = entityInfo?.SchemaName?.trim() || provider.ConfigData?.MJCoreSchemaName?.trim();
    const baseTable = entityInfo?.BaseTable?.trim();
    if (schema && baseTable) {
      const dialect = provider.Dialect;
      const p0 = dialect.ParameterPlaceholder(0);
      const tableRef = `${dialect.QuoteIdentifier(schema)}.${dialect.QuoteIdentifier(baseTable)}`;
      const idCol = dialect.QuoteIdentifier('ID');
      const metaCol = dialect.QuoteIdentifier('MetadataJSON');
      const lockSql = p0.startsWith('$')
        ? `SELECT ${metaCol} FROM ${tableRef} WHERE ${idCol} = ${p0} FOR UPDATE`
        : `SELECT ${metaCol} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${idCol} = ${p0}`;
      const rows = await provider.ExecuteSQL<{ MetadataJSON?: string | null }>(
        lockSql,
        [msg.ID],
        { isMutation: false, ignoreLogging: true },
        user,
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return rows[0]?.MetadataJSON ?? null;
      }
    }
  }
  if (!isSharedNonOwner && msg.ID && typeof provider.GetEntityObject === 'function') {
    try {
      const fresh = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
      if (fresh && typeof fresh.Load === 'function') {
        const loaded = await fresh.Load(msg.ID);
        if (loaded) {
          return fresh.MetadataJSON ?? null;
        }
      }
    } catch {
      // Fall back to caller's in-memory message snapshot in lightweight mock providers.
    }
  }
  return msg.MetadataJSON ?? null;
}

/** Acquires a cross-worker SQL row lock on `MJ: Inbox Threads` to serialize thread-scoped escalation claims (Astra R7-M12 / Opus R7-L5). */
export async function LockInboxThreadRow(
  provider: IMetadataProvider,
  user: UserInfo,
  threadId: string,
): Promise<void> {
  return lockInboxRow(provider, user, 'MJ: Inbox Threads', threadId);
}

/** Serialize target-wide dismissals with ingestion even across different threads and workers. */
export function LockSemanticOwnerRow(provider: IMetadataProvider, user: UserInfo): Promise<void> {
  return lockInboxRow(provider, user, 'MJ: Users', user.ID);
}

async function lockInboxRow(
  provider: IMetadataProvider, user: UserInfo, entityName: string, rowId: string,
): Promise<void> {
  if (!(provider instanceof DatabaseProviderBase) || !IsValidUUID(rowId)) {
    return;
  }
  const entityInfo = provider.EntityByName?.(entityName);
  const schema = entityInfo?.SchemaName?.trim() || provider.ConfigData?.MJCoreSchemaName?.trim();
  const baseTable = entityInfo?.BaseTable?.trim();
  if (!schema || !baseTable) {
    return;
  }
  const dialect = provider.Dialect;
  const p0 = dialect.ParameterPlaceholder(0);
  const tableRef = `${dialect.QuoteIdentifier(schema)}.${dialect.QuoteIdentifier(baseTable)}`;
  const idCol = dialect.QuoteIdentifier('ID');
  const lockSql = p0.startsWith('$')
    ? `SELECT ${idCol} FROM ${tableRef} WHERE ${idCol} = ${p0} FOR UPDATE`
    : `SELECT ${idCol} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${idCol} = ${p0}`;
  await provider.ExecuteSQL<{ ID?: string }>(
    lockSql,
    [rowId],
    { isMutation: false, ignoreLogging: true },
    user,
  );
}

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
 * `(AgentID, UserID, Provider)` — and optional `ThreadID` — match the server-authorized triage run.
 * Requiring exact `scope.Provider === params.Provider` prevents a workflow scope minted on Provider A
 * from granting `#8324` access or reusing runtime state on Provider B in multi-DB processes (Astra R5-H4).
 * Returns `null` on any mismatch so `#8324` falls through to strict binding enforcement.
 */
export function MatchActiveInboxTriageWorkflowScope(params: {
  AgentID?: string | null;
  UserID?: string | null;
  ThreadID?: string | null;
  Provider: IMetadataProvider | null | undefined;
}): InboxTriageWorkflowScopeFrame | null {
  const scope = GetActiveInboxTriageWorkflowScope();
  if (!scope) {
    return null;
  }
  if (!params.Provider || scope.Provider !== params.Provider) {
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
