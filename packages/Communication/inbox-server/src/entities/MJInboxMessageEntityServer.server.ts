import {
  BaseEntity,
  BaseEntityResult,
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
import {
  MJInboxMessageEntity,
  type MJInboxAccountEntity,
  type MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  IsAllowedDirectCreateProviderMessageId,
  IsInboxServerWriteAuthorized,
} from './inbox-server-scope.js';

/**
 * Send-control, identity, and audit fields that direct client/agent CRUD may NEVER write or mutate.
 * Only `InboxService`, `BaseInboxChannelProvider`, and Inbox server operations running inside
 * {@link INBOX_INTERNAL_WRITE_OPERATION_KEY} (or the verified System user) may modify these.
 */
const PROTECTED_UPDATE_FIELDS: ReadonlyArray<string> = [
  'OutboxState',
  'OutboxSendsAt',
  'OutboxClaimedAt',
  'OutboxError',
  'IsDraft',
  'SendAuthorizedByUserID',
  'AuthoredBy',
  'InitiatedByAgentRunID',
  'ActionExecutionLogID',
  'ApprovalRequestID',
  'AudienceHash',
  'GovernanceDecisionJSON',
  'ExternalAcknowledged',
  'OwnerUserID',
  'AccountID',
  'ThreadID',
  'ProviderMessageID',
  'Direction',
  'CanonicalDigest',
  'SentAt',
];

/** Content and dispatch-control fields frozen whenever the stored `OutboxState` is not `'None'` or `'Cancelled'`. */
const CONTENT_FIELDS_FROZEN_OUTSIDE_DRAFT: ReadonlyArray<string> = [
  'Subject',
  'BodyPlainText',
  'BodyHTML',
  'RecipientsJSON',
  'MessageKind',
  'SourceChannelKind',
  'MetadataJSON',
];

/** Keys inside `MetadataJSON` that control outbound dispatch routing/behavior and are server-managed only. */
const SERVER_CONTROLLED_METADATA_KEYS: ReadonlyArray<string> = [
  'composeTarget',
  'calendarResponse',
  'boundThreadProviderId',
  'boundReplySource',
];

const ALLOWED_CREATE_AUTHORED_BY = new Set<string>(['Human', 'External Sender']);

/**
 * Server-side `MJ: Inbox Messages` entity subclass preventing direct client or agent CRUD
 * (for example via prompt-injected `Update Record` / `Create Record` calls) from bypassing
 * approval gates, spoofing `SendAuthorizedByUserID`, setting `OutboxState = 'Queued Undo'`,
 * forging `AudienceHash` / `GovernanceDecisionJSON`, or rewriting approved/queued message bodies.
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Messages')
export class MJInboxMessageEntityServer extends MJInboxMessageEntity {
  public override Validate(): ValidationResult {
    const result = super.Validate();
    const violation = this.checkSendControlIntegrity();
    if (violation) {
      result.Errors.push(violation);
      result.Success = false;
    }
    return result;
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    const violation = this.checkSendControlIntegrity();
    if (violation) {
      this.recordRefusal(this.IsSaved ? 'update' : 'create', violation.Message);
      return false;
    }
    const isAuthorized = IsInboxServerWriteAuthorized('MJ: Inbox Messages', this.ContextCurrentUser);
    if (!this.IsSaved && !isAuthorized) {
      const targetViolation = await this.checkCreateTargetIntegrity();
      if (targetViolation) {
        this.recordRefusal('create', targetViolation.Message);
        return false;
      }
    }
    if (this.IsSaved && !isAuthorized) {
      this.clearStaleBodyHtmlIfPlainTextEdited();
    }
    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    if (!IsInboxServerWriteAuthorized('MJ: Inbox Messages', this.ContextCurrentUser)) {
      const stateField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('OutboxState') : undefined;
      const storedState = String(stateField?.Dirty ? stateField.OldValue ?? 'None' : this.OutboxState ?? 'None');
      const isDraftField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('IsDraft') : undefined;
      const storedIsDraft = Boolean(isDraftField?.Dirty ? isDraftField.OldValue : this.IsDraft);
      const isDirectDeletable = (storedState === 'None' && storedIsDraft) || storedState === 'Cancelled';
      if (!isDirectDeletable) {
        this.recordRefusal(
          'delete',
          `Direct delete of MJ: Inbox Messages in state '${storedState}' (IsDraft=${storedIsDraft}) is forbidden; use the Inbox server operations.`,
        );
        return false;
      }
    }
    return super.Delete(options);
  }

  private checkSendControlIntegrity(): ValidationErrorInfo | null {
    const actor = this.ContextCurrentUser;
    if (IsInboxServerWriteAuthorized('MJ: Inbox Messages', actor)) {
      return null;
    }

    if (!this.IsSaved) {
      return this.checkCreateSendControls(actor?.ID);
    }
    return this.checkUpdateSendControls();
  }

  private checkCreateSendControls(actorUserId: string | undefined): ValidationErrorInfo | null {
    if (this.OutboxState && this.OutboxState !== 'None') {
      return this.failField(
        'OutboxState',
        `Direct creation of MJ: Inbox Messages with OutboxState='${this.OutboxState}' is forbidden; invoke Inbox.SendMessage or Inbox.ReplyToThread.`,
      );
    }
    if (this.AuthoredBy && !ALLOWED_CREATE_AUTHORED_BY.has(this.AuthoredBy)) {
      return this.failField(
        'AuthoredBy',
        `Direct creation of MJ: Inbox Messages with AuthoredBy='${this.AuthoredBy}' is forbidden.`,
      );
    }
    if (this.SendAuthorizedByUserID) {
      return this.failField(
        'SendAuthorizedByUserID',
        'SendAuthorizedByUserID can only be stamped by authorized Inbox server operations.',
      );
    }
    if (this.InitiatedByAgentRunID) {
      return this.failField(
        'InitiatedByAgentRunID',
        'InitiatedByAgentRunID can only be stamped by authorized Inbox server operations.',
      );
    }
    if (this.ActionExecutionLogID) {
      return this.failField(
        'ActionExecutionLogID',
        'ActionExecutionLogID can only be stamped by authorized Inbox server operations.',
      );
    }
    if (this.ApprovalRequestID) {
      return this.failField(
        'ApprovalRequestID',
        'ApprovalRequestID can only be stamped by authorized Inbox server operations.',
      );
    }
    if (this.AudienceHash) {
      return this.failField(
        'AudienceHash',
        'AudienceHash can only be computed by authorized Inbox server operations.',
      );
    }
    if (this.GovernanceDecisionJSON) {
      return this.failField(
        'GovernanceDecisionJSON',
        'GovernanceDecisionJSON can only be stamped by authorized Inbox server operations.',
      );
    }
    if (this.ExternalAcknowledged) {
      return this.failField(
        'ExternalAcknowledged',
        'ExternalAcknowledged can only be recorded by authorized Inbox server operations.',
      );
    }
    if (this.Direction === 'Inbound') {
      return this.failField(
        'Direction',
        'Direct creation of Inbound MJ: Inbox Messages is forbidden outside authorized Inbox server operations.',
      );
    }
    if (!this.IsDraft) {
      return this.failField(
        'IsDraft',
        'Direct creation of non-draft MJ: Inbox Messages is forbidden outside authorized Inbox server operations.',
      );
    }
    if (!IsAllowedDirectCreateProviderMessageId(this.ProviderMessageID)) {
      return this.failField(
        'ProviderMessageID',
        "Direct creation of MJ: Inbox Messages requires a server-recognised draft or pending ProviderMessageID placeholder ('draft-*' or 'pending-*').",
      );
    }
    if (this.OwnerUserID && actorUserId && !UUIDsEqual(this.OwnerUserID, actorUserId)) {
      return this.failField(
        'OwnerUserID',
        'Cannot create an Inbox message owned by another user.',
      );
    }
    const metadataViolation = this.checkDraftMetadataCreate(this.MetadataJSON);
    if (metadataViolation) {
      return metadataViolation;
    }
    return null;
  }

  /**
   * Async target integrity check for direct (outside server write scope) creates on
   * `MJ: Inbox Messages`. Refuses creating messages on an `Org Shared` account, inside
   * a thread belonging to a different `AccountID`, or inside an `Org Shared` thread
   * (failing closed if target account or thread cannot be verified as System).
   */
  private async checkCreateTargetIntegrity(): Promise<ValidationErrorInfo | null> {
    if (!this.AccountID) {
      return this.failField('AccountID', 'AccountID is required when creating an Inbox message.');
    }
    if (!this.ThreadID) {
      return this.failField('ThreadID', 'ThreadID is required when creating an Inbox message.');
    }
    const provider = this.ProviderToUse;
    if (!isMetadataProvider(provider)) {
      return this.failField(
        'AccountID',
        'Cannot verify target account and thread without a metadata provider.',
      );
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
      return this.failField(
        'AccountID',
        'Cannot verify target account and thread without system authorization context.',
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
        'Target Inbox account could not be verified for direct message creation.',
      );
    }
    const account = acctRes.Results[0];
    if (account.AccountScope === 'Org Shared') {
      return this.failField(
        'AccountID',
        'Direct creation of MJ: Inbox Messages on an Org Shared account is forbidden; use authorized Inbox server operations.',
      );
    }

    const threadRes = await rv.RunView<Pick<MJInboxThreadEntity, 'ID' | 'AccountID'>>(
      {
        EntityName: 'MJ: Inbox Threads',
        Fields: ['ID', 'AccountID'],
        ExtraFilter: `ID = '${EscapeSQLString(this.ThreadID)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!threadRes.Success || threadRes.Results.length === 0) {
      return this.failField(
        'ThreadID',
        'Target Inbox thread could not be verified for direct message creation.',
      );
    }
    const thread = threadRes.Results[0];
    if (!UUIDsEqual(thread.AccountID, this.AccountID)) {
      return this.failField(
        'ThreadID',
        'Message AccountID must match the target thread AccountID.',
      );
    }
    return null;
  }

  private checkUpdateSendControls(): ValidationErrorInfo | null {
    for (const fieldName of PROTECTED_UPDATE_FIELDS) {
      const field = this.GetFieldByName(fieldName);
      if (field?.Dirty && !valuesEqual(field.OldValue, field.Value)) {
        return this.failField(
          fieldName,
          `Field '${fieldName}' on MJ: Inbox Messages is server-controlled and cannot be modified directly.`,
        );
      }
    }

    const outboxField = this.GetFieldByName('OutboxState');
    const storedOutboxState = String(
      outboxField?.Dirty ? outboxField.OldValue ?? 'None' : this.OutboxState ?? 'None',
    );
    const isDraftField = this.GetFieldByName('IsDraft');
    const storedIsDraft = Boolean(isDraftField?.Dirty ? isDraftField.OldValue : this.IsDraft);
    const isEditableDraft =
      (storedOutboxState === 'None' && storedIsDraft) || storedOutboxState === 'Cancelled';
    if (!isEditableDraft) {
      for (const fieldName of CONTENT_FIELDS_FROZEN_OUTSIDE_DRAFT) {
        const field = this.GetFieldByName(fieldName);
        if (field?.Dirty && !valuesEqual(field.OldValue, field.Value)) {
          return this.failField(
            fieldName,
            `Field '${fieldName}' on MJ: Inbox Messages cannot be modified while OutboxState is '${storedOutboxState}' (IsDraft=${storedIsDraft}).`,
          );
        }
      }
      return null;
    }

    const metadataField = this.GetFieldByName('MetadataJSON');
    if (metadataField?.Dirty && !valuesEqual(metadataField.OldValue, metadataField.Value)) {
      return this.checkDraftMetadataUpdate(metadataField.OldValue, metadataField.Value);
    }
    return null;
  }

  private checkDraftMetadataCreate(rawMetadata: unknown): ValidationErrorInfo | null {
    const parsed = parseMetadataJsonStrict(rawMetadata);
    if (!parsed.Valid) {
      return this.failField('MetadataJSON', 'MetadataJSON must be a valid JSON object.');
    }
    for (const key of SERVER_CONTROLLED_METADATA_KEYS) {
      if (parsed.Object[key] !== undefined) {
        return this.failField(
          'MetadataJSON',
          `MetadataJSON key '${key}' on MJ: Inbox Messages is server-controlled and cannot be set directly.`,
        );
      }
    }
    return null;
  }

  private checkDraftMetadataUpdate(oldRaw: unknown, newRaw: unknown): ValidationErrorInfo | null {
    const oldParsed = parseMetadataJsonStrict(oldRaw);
    const newParsed = parseMetadataJsonStrict(newRaw);
    if (!newParsed.Valid) {
      return this.failField('MetadataJSON', 'MetadataJSON must be a valid JSON object.');
    }
    const oldObj = oldParsed.Valid ? oldParsed.Object : {};
    for (const key of SERVER_CONTROLLED_METADATA_KEYS) {
      if (!canonicalJsonValuesEqual(oldObj[key], newParsed.Object[key])) {
        return this.failField(
          'MetadataJSON',
          `MetadataJSON key '${key}' on MJ: Inbox Messages is server-controlled and cannot be modified directly.`,
        );
      }
    }
    return null;
  }

  /**
   * When a direct caller outside the Inbox server write scope edits `BodyPlainText`
   * on an editable draft without also updating `BodyHTML`, clear `BodyHTML` so a
   * later `SendDraft` can never dispatch stale HTML content.
   */
  private clearStaleBodyHtmlIfPlainTextEdited(): void {
    const bodyTextField = this.GetFieldByName('BodyPlainText');
    if (!bodyTextField?.Dirty || valuesEqual(bodyTextField.OldValue, bodyTextField.Value)) {
      return;
    }
    const bodyHtmlField = this.GetFieldByName('BodyHTML');
    if (!bodyHtmlField || bodyHtmlField.Dirty) {
      return;
    }
    if (bodyHtmlField.Value !== null && bodyHtmlField.Value !== undefined) {
      this.BodyHTML = null;
    }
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

function parseMetadataJsonStrict(
  raw: unknown,
): { Valid: true; Object: Record<string, unknown> } | { Valid: false } {
  if (raw === null || raw === undefined) {
    return { Valid: true, Object: {} };
  }
  if (typeof raw !== 'string') {
    return { Valid: false };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { Valid: true, Object: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { Valid: false };
    }
    return { Valid: true, Object: parsed as Record<string, unknown> };
  } catch {
    return { Valid: false };
  }
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        sorted[key] = canonicalizeJsonValue(record[key]);
      }
    }
    return sorted;
  }
  return value;
}

function canonicalJsonValuesEqual(left: unknown, right: unknown): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return JSON.stringify(canonicalizeJsonValue(left)) === JSON.stringify(canonicalizeJsonValue(right));
}
