import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  RunView,
  ValidationErrorInfo,
  ValidationErrorType,
  WellKnownUserSource,
  type EntityDeleteOptions,
  type EntitySaveOptions,
  type IEntityDataProvider,
  type IMetadataProvider,
  type ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJInboxThreadEntity, type MJInboxAccountEntity } from '@memberjunction/core-entities';
import { IsInboxServerWriteAuthorized } from './inbox-server-scope.js';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';

/**
 * Identity and routing fields on `MJ: Inbox Threads` that direct client or agent CRUD
 * may NEVER modify once a thread has been created. Only `InboxService` and
 * `BaseInboxChannelProvider` running inside {@link INBOX_INTERNAL_WRITE_OPERATION_KEY}
 * (or the verified System user) may modify these (e.g. reconciling placeholder
 * `local-thr-*` / `graph-sent-*` thread IDs after outbound dispatch or sync).
 */
const IMMUTABLE_IDENTITY_FIELDS: ReadonlyArray<'ProviderThreadID' | 'AccountID' | 'OwnerUserID'> = [
  'ProviderThreadID',
  'AccountID',
  'OwnerUserID',
];

/**
 * Server-side `MJ: Inbox Threads` entity subclass preventing direct client or agent CRUD
 * (for example via prompt-injected `Update Record` calls) from rewriting `ProviderThreadID`,
 * `AccountID`, or `OwnerUserID` to redirect an approved or queued reply/RSVP onto another
 * calendar event, Slack channel, Teams chat, or account.
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Threads')
export class MJInboxThreadEntityServer extends MJInboxThreadEntity {
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Threads' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Threads', () =>
      super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
    );
  }

  public override Validate(): ValidationResult {
    const result = super.Validate();
    const violation = this.checkThreadIntegrity();
    if (violation) {
      result.Errors.push(violation);
      result.Success = false;
    }
    return result;
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Threads');
    const violation = this.checkThreadIntegrity();
    if (violation) {
      this.recordRefusal(this.IsSaved ? 'update' : 'create', violation.Message);
      return false;
    }
    const isAuthorized = IsInboxServerWriteAuthorized('MJ: Inbox Threads', this.ContextCurrentUser);
    if (!this.IsSaved && !isAuthorized) {
      const targetViolation = await this.checkCreateTargetIntegrity();
      if (targetViolation) {
        this.recordRefusal('create', targetViolation.Message);
        return false;
      }
    }
    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Threads');
    return super.Delete(options);
  }

  private checkThreadIntegrity(): ValidationErrorInfo | null {
    const actor = this.ContextCurrentUser;
    if (IsInboxServerWriteAuthorized('MJ: Inbox Threads', actor)) {
      return null;
    }

    if (!this.IsSaved) {
      if (this.OwnerUserID && actor?.ID && !UUIDsEqual(this.OwnerUserID, actor.ID)) {
        return this.failField('OwnerUserID', 'Cannot create an Inbox thread owned by another user.');
      }
      return null;
    }

    for (const fieldName of IMMUTABLE_IDENTITY_FIELDS) {
      const field = this.GetFieldByName(fieldName);
      if (!field?.Dirty) {
        continue;
      }
      const unchanged =
        fieldName === 'ProviderThreadID'
          ? valuesEqual(field.OldValue, field.Value)
          : uuidOrValuesEqual(field.OldValue, field.Value);
      if (!unchanged) {
        return this.failField(
          fieldName,
          `Field '${fieldName}' on MJ: Inbox Threads is server-controlled and cannot be modified directly.`,
        );
      }
    }
    return null;
  }

  /**
   * Async target integrity check for direct (outside server write scope) creates on
   * `MJ: Inbox Threads`. Refuses creating threads on an `Org Shared` account (defense in
   * depth alongside Create RLS) and fails closed if the target account cannot be verified.
   */
  private async checkCreateTargetIntegrity(): Promise<ValidationErrorInfo | null> {
    if (!this.AccountID) {
      return this.failField('AccountID', 'AccountID is required when creating an Inbox thread.');
    }
    const provider = this.ProviderToUse;
    if (!isMetadataProvider(provider)) {
      return this.failField(
        'AccountID',
        'Cannot verify target account without a metadata provider.',
      );
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
      return this.failField(
        'AccountID',
        'Cannot verify target account without system authorization context.',
      );
    }
    const rv = RunView.FromMetadataProvider(provider);
    const acctRes = await rv.RunView<Pick<MJInboxAccountEntity, 'ID' | 'AccountScope'>>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID', 'AccountScope'],
        ExtraFilter: `ID = '${EscapeSQLString(this.AccountID)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return this.failField(
        'AccountID',
        'Target Inbox account could not be verified for direct thread creation.',
      );
    }
    if (acctRes.Results[0].AccountScope === 'Org Shared') {
      return this.failField(
        'AccountID',
        'Direct creation of MJ: Inbox Threads on an Org Shared account is forbidden; use authorized Inbox server operations.',
      );
    }
    return null;
  }

  private failField(fieldName: string, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo(fieldName, message, null, ValidationErrorType.Failure);
  }

  private recordRefusal(type: 'create' | 'update' | 'delete', message: string): void {
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = type;
    result.Message = message;
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    this.RegisterResultHistoryEntry(result);
  }
}

function isMetadataProvider(
  p: IEntityDataProvider | null | undefined,
): p is IEntityDataProvider & IMetadataProvider {
  return Boolean(p && 'EntityByName' in p && typeof p.EntityByName === 'function');
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}

function uuidOrValuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return UUIDsEqual(a, b);
  }
  return valuesEqual(a, b);
}
