import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  RunView,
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
    const providerType = (this.ProviderToUse as { ProviderType?: string } | undefined)?.ProviderType;
    if (providerType === 'Database' && !IsInboxServerWriteAuthorized('MJ: Inbox Accounts', this.ContextCurrentUser)) {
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
      } else if (this.ID && this.ContextCurrentUser) {
        // R3-M02: Preserve live HealthStatus on generic non-operational updates (e.g. DisplayLabel edit
        // from a stale snapshot) so a concurrent background sync health transition is never clobbered.
        await this.preserveLiveHealthStatusOnStaleUpdate();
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

  private async preserveLiveHealthStatusOnStaleUpdate(): Promise<void> {
    if (!this.ID || !this.ContextCurrentUser || !this.RunViewProviderToUse) return;
    try {
      const safeId = this.ID.replace(/'/g, "''");
      const rv = new RunView(this.RunViewProviderToUse);
      const res = await rv.RunView<{ HealthStatus?: MJInboxAccountEntity['HealthStatus'] }>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `ID = '${safeId}'`,
          Fields: ['HealthStatus'],
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        this.ContextCurrentUser,
      );
      const liveHealth = res.Success ? res.Results[0]?.HealthStatus : undefined;
      if (liveHealth && liveHealth !== this.HealthStatus) {
        this.HealthStatus = liveHealth;
      }
    } catch {
      // Non-fatal: caller retains existing snapshot value if live probe is unavailable
    }
  }
}
