import { ServerOperationScopeManager, WellKnownUserSource, type UserInfo } from '@memberjunction/core';

/**
 * Entities guarded by Inbox server entity subclasses (`MJInboxMessageEntityServer`,
 * `MJInboxEntityLinkEntityServer`, `MJInboxThreadEntityServer`).
 */
export type InboxServerGuardedEntityName =
  | 'MJ: Inbox Messages'
  | 'MJ: Inbox Entity Links'
  | 'MJ: Inbox Threads';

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
