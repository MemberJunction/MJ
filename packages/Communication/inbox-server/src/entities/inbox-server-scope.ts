import { ServerOperationScopeManager, WellKnownUserSource, type UserInfo } from '@memberjunction/core';

/**
 * Internal server-engine authority key required for privileged writes to
 * `MJ: Inbox Messages` send-control fields and `MJ: Inbox Entity Links` snapshot fields.
 * Direct client CRUD and generic agent `Update Record` / `Create Record` actions never
 * hold this frame and are refused by the server entity subclasses.
 */
export const INBOX_INTERNAL_WRITE_OPERATION_KEY = 'Inbox.InternalServerWrite';

/**
 * Run `work` inside a narrow, user-bound {@link ServerOperationScopeManager} authority frame
 * permitting mutations on the specified Inbox entities.
 */
export function RunInInboxServerWriteScope<T>(
  userId: string | undefined,
  allowedEntities: ReadonlyArray<'MJ: Inbox Messages' | 'MJ: Inbox Entity Links'>,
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
  entityName: 'MJ: Inbox Messages' | 'MJ: Inbox Entity Links',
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
