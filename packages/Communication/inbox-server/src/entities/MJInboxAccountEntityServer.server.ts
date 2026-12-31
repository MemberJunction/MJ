import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  ValidationErrorInfo,
  ValidationErrorType,
  type EntityDeleteOptions,
  type EntitySaveOptions,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { EnforceInboxZeroBypassDirectLoad } from '@memberjunction/core-entities-server';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';
import { IsInboxServerWriteAuthorized } from './inbox-server-scope.js';

/**
 * Operational lease, sync cursor, health, reauth-notification, and governed scheduling fields
 * on `MJ: Inbox Accounts` that MUST NOT be mutated directly by ordinary non-system client saves (H04).
 * Mutations must flow through guarded lease sprocs, `InboxService` server write scopes, or `System`.
 */
export const SERVER_MANAGED_INBOX_ACCOUNT_FIELDS: ReadonlyArray<string> = [
  'SyncLeaseOwner',
  'SyncLeaseExpiresAt',
  'LastBackgroundSyncAt',
  'NextBackgroundSyncAt',
  'ConsecutiveSyncErrors',
  'ReauthNotifiedAt',
  'HealthStatus',
  'LastSyncError',
  'LastSyncedAt',
  'SyncCursorJSON',
  'BackgroundSyncIntervalMinutes',
];

/**
 * Server-side `MJ: Inbox Accounts` entity subclass enforcing:
 * 1. The unbypassable Entity-Layer Agent Inbox Binding Guard across direct `Load`, `InnerLoad`, `Save`, and `Delete`.
 * 2. The server-only write boundary protecting atomic sync lease tokens, scheduling telemetry,
 *    reauth notification timestamps, sync cursors, and governed interval overrides from direct client tampering (H04).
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
    const providerType = (this.ProviderToUse as { ProviderType?: string } | undefined)?.ProviderType;
    if (providerType === 'Database' && !IsInboxServerWriteAuthorized('MJ: Inbox Accounts', this.ContextCurrentUser)) {
      const blocked = this.findForbiddenClientFieldMutations();
      if (blocked.length > 0) {
        const message = `Direct client mutation of server-managed MJ: Inbox Accounts field(s) is prohibited: ${blocked.join(', ')}.`;
        this.recordRefusal(this.IsSaved ? 'update' : 'create', blocked[0], message);
        return false;
      }
    }
    return super.Save(options);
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

  private findForbiddenClientFieldMutations(): string[] {
    if (typeof this.GetFieldByName !== 'function') {
      return [];
    }
    const forbidden: string[] = [];
    if (this.IsSaved) {
      for (const fieldName of SERVER_MANAGED_INBOX_ACCOUNT_FIELDS) {
        const field = this.GetFieldByName(fieldName);
        if (field?.Dirty) {
          forbidden.push(fieldName);
        }
      }
      return forbidden;
    }
    // On initial client create, disallow forging active lease, reauth telemetry, or error counters
    const createProtected = [
      'SyncLeaseOwner',
      'SyncLeaseExpiresAt',
      'LastBackgroundSyncAt',
      'ReauthNotifiedAt',
      'BackgroundSyncIntervalMinutes',
    ];
    for (const fieldName of createProtected) {
      const field = this.GetFieldByName(fieldName);
      if (field && field.Value !== null && field.Value !== undefined && field.Value !== '') {
        forbidden.push(fieldName);
      }
    }
    const errField = this.GetFieldByName('ConsecutiveSyncErrors');
    if (errField && typeof errField.Value === 'number' && errField.Value > 0) {
      forbidden.push('ConsecutiveSyncErrors');
    }
    return forbidden;
  }
}
