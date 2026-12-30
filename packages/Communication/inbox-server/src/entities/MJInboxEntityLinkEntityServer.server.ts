import { SEMANTIC_SPAN_RESOLVER_ID } from '../registries/semantic-span-types.js';
import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  type EntityDeleteOptions,
  type EntitySaveOptions,
  ValidationErrorInfo,
  ValidationErrorType,
  type ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJInboxEntityLinkEntity } from '@memberjunction/core-entities';
import { IsInboxServerWriteAuthorized } from './inbox-server-scope.js';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';
import { EnforceInboxZeroBypassDirectLoad } from '@memberjunction/core-entities-server';

/**
 * Promotion, snapshot, anchor, and identity fields on `MJ: Inbox Entity Links` that may only
 * be written by authorized Inbox server operations (`Inbox.AttachToRecord`, ingestion pipeline,
 * `Inbox.SubmitLinkFeedback`), never via raw client or agent CRUD.
 */
const PROTECTED_LINK_FIELDS: ReadonlyArray<string> = [
  'LinkKind',
  'PromotionSinkID',
  'SinkRecordID',
  'RedactedSnapshotText',
  'RedactionsJSON',
  'PreflightWarningsJSON',
  'PromotedAt',
  'ResolvedForUserID',
  'ResolverID',
  'TextQuoteAnchorJSON',
  'ThreadID',
  'MessageID',
  'TargetEntityID',
  'TargetRecordID',
];

/**
 * Server-side `MJ: Inbox Entity Links` entity subclass preventing direct client or agent CRUD
 * from publishing unredacted `Shared Snapshot` rows, spoofing `PromotedAt` / `SinkRecordID`,
 * or retargeting links without live RLS/FLS verification.
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Entity Links')
export class MJInboxEntityLinkEntityServer extends MJInboxEntityLinkEntity {
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Entity Links' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Entity Links', () =>
      EnforceInboxZeroBypassDirectLoad(this, 'MJ: Inbox Entity Links', () =>
        super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
      ),
    );
  }

  public override Validate(): ValidationResult {
    const result = super.Validate();
    const violation = this.checkLinkIntegrity();
    if (violation) {
      result.Errors.push(violation);
      result.Success = false;
    }
    return result;
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Entity Links');
    const violation = this.checkLinkIntegrity();
    if (violation) {
      const result = new BaseEntityResult();
      result.Success = false;
      result.Type = this.IsSaved ? 'update' : 'create';
      result.Message = violation.Message;
      result.StartedAt = new Date();
      result.EndedAt = new Date();
      this.RegisterResultHistoryEntry(result);
      return false;
    }
    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Entity Links');
    if (!IsInboxServerWriteAuthorized('MJ: Inbox Entity Links', this.ContextCurrentUser) &&
        (this.LinkKind === 'Inline T0' || this.TextQuoteAnchorJSON)) return false;
    return super.Delete(options);
  }

  private checkLinkIntegrity(): ValidationErrorInfo | null {
    const actor = this.ContextCurrentUser;
    if (IsInboxServerWriteAuthorized('MJ: Inbox Entity Links', actor)) {
      return null;
    }

    if (!this.IsSaved && this.LinkKind === 'Shared Snapshot') {
      return this.failField(
        'LinkKind',
        'Direct creation of Shared Snapshot links is forbidden; invoke Inbox.AttachToRecord so preflight and redaction run.',
      );
    }
    // A caller can supply a resolver ID without its joined name. Protect the entire inline
    // tier, including deletion and state changes, even when the anchor was omitted.
    if (this.LinkKind === 'Inline T0' || this.TextQuoteAnchorJSON || UUIDsEqual(this.ResolverID, SEMANTIC_SPAN_RESOLVER_ID)) {
      return this.failField('TextQuoteAnchorJSON', 'Inline links are managed by Inbox ingestion and feedback.');
    }
    if (!this.IsSaved) {
      if (this.RedactedSnapshotText || this.PromotionSinkID || this.SinkRecordID || this.PromotedAt) {
        return this.failField(
          'RedactedSnapshotText',
          'Snapshot promotion fields can only be populated by Inbox.AttachToRecord.',
        );
      }
      if (this.ResolvedForUserID && actor?.ID && !UUIDsEqual(this.ResolvedForUserID, actor.ID)) {
        return this.failField(
          'ResolvedForUserID',
          'Cannot create an Inbox entity link for another user.',
        );
      }
      return null;
    }

    for (const fieldName of PROTECTED_LINK_FIELDS) {
      const field = this.GetFieldByName(fieldName);
      if (field?.Dirty && !valuesEqual(field.OldValue, field.Value)) {
        return this.failField(
          fieldName,
          `Field '${fieldName}' on MJ: Inbox Entity Links is server-controlled and cannot be modified directly.`,
        );
      }
    }
    return null;
  }

  private failField(fieldName: string, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo(fieldName, message, null, ValidationErrorType.Failure);
  }
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}
