import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  DatabaseProviderBase,
  RunInEntityTransaction,
  RunView,
  ValidationErrorInfo,
  ValidationErrorType,
  WellKnownUserSource,
  type EntityDeleteOptions,
  type EntitySaveOptions,
  type IEntityDataProvider,
  type IMetadataProvider,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJInboxAccountEntity, type MJUserConnectedAccountEntity } from '@memberjunction/core-entities';
import { EnforceInboxZeroBypassDirectLoad } from '@memberjunction/core-entities-server';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';
import { IsInboxServerWriteAuthorized } from './inbox-server-scope.js';

/**
 * Single authoritative list of operational lease, sync cursor, health, reauth-notification,
 * config-revision, cooldown, and governed scheduling fields on `MJ: Inbox Accounts` enforced
 * uniformly across BOTH create and update for non-system / non-server-scoped callers (R2-H02).
 *
 * The 11 new background-sync/lease columns also carry `AllowUpdateAPI = 0` in EntityField
 * metadata so generated GraphQL Create/Update inputs and `spCreateInboxAccount`/`spUpdateInboxAccount`
 * never expose them as writable API parameters.
 */
export const SERVER_MANAGED_INBOX_ACCOUNT_FIELDS: ReadonlyArray<string> = [
  'SyncLeaseOwner',
  'SyncLeaseExpiresAt',
  'LastBackgroundSyncAt',
  'NextBackgroundSyncAt',
  'ConsecutiveSyncErrors',
  'ReauthNotifiedAt',
  'ReauthNotificationPending',
  'LastReauthEpisodeConnectedAt',
  'ReauthEpisodeID',
  'ReauthNotificationClaimExpiresAt',
  'SyncConfigRevision',
  'CursorResetRevision',
  'ProviderRetryAfterUntil',
  'BackgroundSyncIntervalMinutes',
  'HealthStatus',
  'LastSyncError',
  'LastSyncedAt',
  'SyncCursorJSON',
];

function isDefaultCreateValueForOperationalField(fieldName: string, value: unknown): boolean {
  if (value === null || value === undefined || value === '') {
    return true;
  }
  switch (fieldName) {
    case 'HealthStatus':
      return value === 'Healthy';
    case 'ConsecutiveSyncErrors':
    case 'SyncConfigRevision':
    case 'CursorResetRevision':
      return value === 0;
    case 'ReauthNotificationPending':
      return value === false || value === 0;
    default:
      return false;
  }
}

/**
 * Server-side `MJ: Inbox Accounts` entity subclass enforcing:
 * 1. The unbypassable Entity-Layer Agent Inbox Binding Guard across direct `Load`, `InnerLoad`, `Save`, and `Delete`.
 * 2. The unified server-only write boundary across Create and Update protecting atomic sync lease tokens,
 *    scheduling telemetry, reauth state, config revision, cooldowns, cursors, and interval overrides (R2-H02).
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Accounts')
export class MJInboxAccountEntityServer extends MJInboxAccountEntity {
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Accounts' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Accounts', () =>
      EnforceInboxZeroBypassDirectLoad(this, 'MJ: Inbox Accounts', () =>
        super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
      ),
    );
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Accounts');
    const isServerAuthorized = IsInboxServerWriteAuthorized('MJ: Inbox Accounts', this.ContextCurrentUser);
    const isAdmin = Boolean(this.ContextCurrentUser?.IsOwner);

    if (!isServerAuthorized && !isAdmin) {
      // Security (F-34 / M3 / M2 / L1): Guard CredentialID, AgentID, agent AddressOrHandle,
      // and UserConnectedAccountID ownership for all non-System/non-Admin callers.
      const securityViolation = this.checkClientAccountSecurityFields();
      if (securityViolation) {
        this.recordRefusal(this.IsSaved ? 'update' : 'create', securityViolation.FieldName, securityViolation.Message);
        return false;
      }
      const connectedAccountViolation = await this.verifyConnectedAccountOwnershipIfNeeded();
      if (connectedAccountViolation) {
        this.recordRefusal(
          this.IsSaved ? 'update' : 'create',
          connectedAccountViolation.FieldName,
          connectedAccountViolation.Message,
        );
        return false;
      }
    }

    const providerType = (this.ProviderToUse as { ProviderType?: string } | undefined)?.ProviderType;
    if (providerType === 'Database' && !isServerAuthorized) {
      const blocked = this.findForbiddenClientFieldMutations();
      if (blocked.length > 0) {
        const message = `Direct client mutation of server-managed MJ: Inbox Accounts field(s) is prohibited: ${blocked.join(', ')}.`;
        this.recordRefusal(this.IsSaved ? 'update' : 'create', blocked[0], message);
        return false;
      }
      if (!this.IsSaved) {
        const healthField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('HealthStatus') : undefined;
        if (healthField && (!healthField.Value || healthField.Value === '')) {
          this.HealthStatus = 'Healthy';
        }
      } else if (this.ID && this.ProviderToUse instanceof DatabaseProviderBase) {
        // R4-H07 / R5-M02: Guard generic updates atomically under a DB row lock so:
        //  1) Stale SyncPolicyJSON / IsActive edits fail closed when SyncConfigRevision has moved on.
        //  2) Stale unrelated saves (e.g. DisplayLabel-only edit) refresh live SyncPolicyJSON and
        //     IsActive from the locked row before spUpdateInboxAccount so newer config is NEVER
        //     silently reverted and SyncConfigRevision is NOT spuriously bumped!
        // Live HealthStatus preservation and SyncConfigRevision bumping remain enforced atomically
        // inside the database by TR_InboxAccount_GuardOperationalUpdate.
        return this.saveGenericUpdateWithConfigRevisionFence(this.ProviderToUse, options);
      }
    }
    return super.Save(options);
  }

  private async saveGenericUpdateWithConfigRevisionFence(
    provider: DatabaseProviderBase,
    options?: EntitySaveOptions,
  ): Promise<boolean> {
    const policyField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('SyncPolicyJSON') : undefined;
    const isActiveField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('IsActive') : undefined;
    const revField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('SyncConfigRevision') : undefined;
    const policyDirty = Boolean(policyField?.Dirty);
    const isActiveDirty = Boolean(isActiveField?.Dirty);
    const rawExpectedRev = revField?.OldValue ?? revField?.Value ?? this.SyncConfigRevision ?? 0;
    const expectedRev = Number.isFinite(Number(rawExpectedRev)) ? Number(rawExpectedRev) : 0;
    const conflictField = policyDirty ? 'SyncPolicyJSON' : 'IsActive';

    let conflictDetected = false;
    let innerSaveReturnedFalse = false;
    try {
      await withProviderInboxAccountLock(provider, this.ID, () =>
        RunInEntityTransaction(provider, async () => {
          const lockUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? this.ContextCurrentUser;
          const schema = provider.ConfigData?.MJCoreSchemaName?.trim() || '__mj';
          const isPg = provider.PlatformKey === 'postgresql';
          const lockSql = isPg
            ? `SELECT "SyncConfigRevision", "SyncPolicyJSON", "IsActive" FROM "${schema.replace(/"/g, '""')}"."InboxAccount" WHERE "ID" = $1 FOR UPDATE`
            : `SELECT [SyncConfigRevision], [SyncPolicyJSON], [IsActive] FROM [${schema.replace(/\]/g, ']]')}].[InboxAccount] WITH (UPDLOCK, ROWLOCK) WHERE [ID] = @p0`;
          const rows = await provider.ExecuteSQL<{
            SyncConfigRevision?: number | string | null;
            SyncPolicyJSON?: string | null;
            IsActive?: boolean | number | null;
          }>(
            lockSql,
            [this.ID],
            { isMutation: true, description: 'InboxAccount generic save config-revision row lock' },
            lockUser,
          );
          const liveRow = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
          if (liveRow) {
            const liveRev = Number(liveRow.SyncConfigRevision ?? 0);
            if ((policyDirty || isActiveDirty) && liveRev !== expectedRev) {
              conflictDetected = true;
              throw new InboxAccountConfigConflictError();
            }
            if (!policyDirty) {
              this.SyncPolicyJSON = liveRow.SyncPolicyJSON ?? null;
            }
            if (!isActiveDirty) {
              this.IsActive = liveRow.IsActive === true || liveRow.IsActive === 1;
            }
          }
          const saved = await super.Save(options);
          if (!saved) {
            innerSaveReturnedFalse = true;
            throw new InboxAccountInnerSaveFailedError();
          }
        }),
      );
      return true;
    } catch (err) {
      if (err instanceof InboxAccountConfigConflictError || conflictDetected) {
        this.recordRefusal(
          'update',
          conflictField,
          'This Inbox account configuration was updated concurrently (stale SyncConfigRevision). Reload the account and retry.',
        );
        return false;
      }
      if (err instanceof InboxAccountInnerSaveFailedError || innerSaveReturnedFalse) {
        return false;
      }
      throw err;
    }
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Accounts');
    return super.Delete(options);
  }

  private recordRefusal(type: 'create' | 'update' | 'delete', fieldName: string, message: string): void {
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = type;
    result.Message = message;
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    result.Errors = [new ValidationErrorInfo(fieldName, message, null, ValidationErrorType.Failure)];
    this.RegisterResultHistoryEntry(result);
  }

  private readFieldString(fieldName: string): string {
    const field =
      typeof this.GetFieldByName === 'function' ? this.GetFieldByName(fieldName) : undefined;
    if (field !== undefined) {
      return typeof field.Value === 'string' ? field.Value.trim() : '';
    }
    const own = Object.getOwnPropertyDescriptor(this, fieldName);
    if (own && typeof own.value === 'string') {
      return own.value.trim();
    }
    return '';
  }

  private checkClientAccountSecurityFields(): { FieldName: string; Message: string } | null {
    const getField = (name: string) =>
      typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name) : undefined;
    const isChanged = (fieldName: string): boolean => {
      const field = getField(fieldName);
      if (!field?.Dirty) {
        return false;
      }
      if (typeof field.OldValue === 'string' && typeof field.Value === 'string') {
        return fieldName === 'AddressOrHandle'
          ? field.OldValue.trim().toLowerCase() !== field.Value.trim().toLowerCase()
          : !UUIDsEqual(field.OldValue, field.Value);
      }
      return (field.OldValue ?? null) !== (field.Value ?? null);
    };

    const credValue = this.readFieldString('CredentialID');
    const accountScope = this.readFieldString('AccountScope');
    if (!this.IsSaved) {
      if (credValue) {
        return {
          FieldName: 'CredentialID',
          Message: 'Direct client assignment of CredentialID on MJ: Inbox Accounts is prohibited.',
        };
      }
    } else if (isChanged('CredentialID') || (accountScope === 'Personal' && credValue)) {
      return {
        FieldName: 'CredentialID',
        Message: 'Direct client assignment or mutation of CredentialID on MJ: Inbox Accounts is prohibited.',
      };
    }

    const agentValue = this.readFieldString('AgentID');
    const priorAgentValue =
      typeof getField('AgentID')?.OldValue === 'string' ? (getField('AgentID')!.OldValue as string).trim() : '';
    if (!this.IsSaved) {
      if (agentValue) {
        return {
          FieldName: 'AgentID',
          Message: 'Direct client assignment of AgentID on MJ: Inbox Accounts is prohibited.',
        };
      }
    } else if (isChanged('AgentID')) {
      return {
        FieldName: 'AgentID',
        Message: 'Field AgentID on MJ: Inbox Accounts is server-managed and cannot be modified directly.',
      };
    }

    if ((agentValue || priorAgentValue) && (!this.IsSaved || isChanged('AddressOrHandle'))) {
      return {
        FieldName: 'AddressOrHandle',
        Message: 'Field AddressOrHandle on an Agent Inbox account is server-managed and cannot be modified directly.',
      };
    }

    return null;
  }

  private async verifyConnectedAccountOwnershipIfNeeded(): Promise<{ FieldName: string; Message: string } | null> {
    const ucaId = this.readFieldString('UserConnectedAccountID');
    if (!ucaId) {
      return null;
    }
    if (this.IsSaved) {
      const ucaField =
        typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserConnectedAccountID') : undefined;
      if (!ucaField?.Dirty) {
        return null;
      }
      if (
        typeof ucaField.OldValue === 'string' &&
        typeof ucaField.Value === 'string' &&
        UUIDsEqual(ucaField.OldValue, ucaField.Value)
      ) {
        return null;
      }
    }

    const opaqueError = {
      FieldName: 'UserConnectedAccountID',
      Message: 'Referenced UserConnectedAccountID does not belong to the account owner.',
    };
    const actor = this.ContextCurrentUser;
    const expectedOwnerId = this.readFieldString('OwnerUserID') || (actor?.ID ?? '').trim();
    if (!actor?.ID || !expectedOwnerId || !UUIDsEqual(expectedOwnerId, actor.ID)) {
      return opaqueError;
    }
    const provider = this.ProviderToUse;
    if (!isInboxAccountMetadataProvider(provider)) {
      return opaqueError;
    }
    const queryUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? actor;
    const rv = RunView.FromMetadataProvider(provider);
    const ucaRes = await rv.RunView<Pick<MJUserConnectedAccountEntity, 'ID' | 'UserID'>>(
      {
        EntityName: 'MJ: User Connected Accounts',
        Fields: ['ID', 'UserID'],
        ExtraFilter: `ID = '${EscapeSQLString(ucaId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      queryUser,
    );
    const uca = ucaRes.Success ? ucaRes.Results?.[0] : undefined;
    if (!uca || !uca.UserID || !UUIDsEqual(uca.UserID, expectedOwnerId)) {
      return opaqueError;
    }
    return null;
  }

  private findForbiddenClientFieldMutations(): string[] {
    if (typeof this.GetFieldByName !== 'function') {
      return [];
    }
    const forbidden: string[] = [];
    for (const fieldName of SERVER_MANAGED_INBOX_ACCOUNT_FIELDS) {
      const field = this.GetFieldByName(fieldName);
      if (!field) continue;
      if (this.IsSaved) {
        if (field.Dirty) {
          forbidden.push(fieldName);
        }
      } else if (!isDefaultCreateValueForOperationalField(fieldName, field.Value)) {
        forbidden.push(fieldName);
      }
    }
    return forbidden;
  }
}

class InboxAccountConfigConflictError extends Error {
  constructor() {
    super('InboxAccount SyncConfigRevision conflict');
    this.name = 'InboxAccountConfigConflictError';
  }
}

class InboxAccountInnerSaveFailedError extends Error {
  constructor() {
    super('InboxAccount inner Save returned false');
    this.name = 'InboxAccountInnerSaveFailedError';
  }
}

function isInboxAccountMetadataProvider(
  p: IEntityDataProvider | null | undefined,
): p is IEntityDataProvider & IMetadataProvider {
  return Boolean(p && typeof (p as { RunView?: unknown }).RunView === 'function');
}

const INBOX_ACCOUNT_PROVIDER_LOCKS = new WeakMap<object, Map<string, Promise<void>>>();

async function withProviderInboxAccountLock<T>(
  provider: object,
  accountId: string,
  fn: () => Promise<T>,
): Promise<T> {
  let map = INBOX_ACCOUNT_PROVIDER_LOCKS.get(provider);
  if (!map) {
    map = new Map<string, Promise<void>>();
    INBOX_ACCOUNT_PROVIDER_LOCKS.set(provider, map);
  }
  const key = NormalizeUUID(accountId);
  const previous = map.get(key) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = previous.then(() => current);
  map.set(key, chained);
  await previous;
  try {
    return await fn();
  } finally {
    releaseCurrent();
    if (map.get(key) === chained) {
      map.delete(key);
    }
  }
}
