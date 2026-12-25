import {
  BaseEntity,
  BaseEntityResult,
  type EntityDeleteOptions,
  type EntitySaveOptions,
  ValidationErrorInfo,
  ValidationErrorType,
  type ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJInboxMessageEntity } from '@memberjunction/core-entities';
import { IsInboxServerWriteAuthorized } from './inbox-server-scope.js';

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

/** Content fields frozen whenever the stored `OutboxState` is not `'None'` or `'Cancelled'`. */
const CONTENT_FIELDS_FROZEN_OUTSIDE_DRAFT: ReadonlyArray<string> = [
  'Subject',
  'BodyPlainText',
  'BodyHTML',
  'RecipientsJSON',
  'MessageKind',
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
    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    if (!IsInboxServerWriteAuthorized('MJ: Inbox Messages', this.ContextCurrentUser)) {
      const stateField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('OutboxState') : undefined;
      const storedState = String(stateField?.Dirty ? stateField.OldValue ?? 'None' : this.OutboxState ?? 'None');
      if (storedState !== 'None' && storedState !== 'Cancelled') {
        this.recordRefusal(
          'delete',
          `Direct delete of MJ: Inbox Messages in state '${storedState}' is forbidden; use the Inbox server operations.`,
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
    if (this.OwnerUserID && actorUserId && !UUIDsEqual(this.OwnerUserID, actorUserId)) {
      return this.failField(
        'OwnerUserID',
        'Cannot create an Inbox message owned by another user.',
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
    if (storedOutboxState !== 'None' && storedOutboxState !== 'Cancelled') {
      for (const fieldName of CONTENT_FIELDS_FROZEN_OUTSIDE_DRAFT) {
        const field = this.GetFieldByName(fieldName);
        if (field?.Dirty && !valuesEqual(field.OldValue, field.Value)) {
          return this.failField(
            fieldName,
            `Field '${fieldName}' on MJ: Inbox Messages cannot be modified while OutboxState is '${storedOutboxState}'.`,
          );
        }
      }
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

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}
