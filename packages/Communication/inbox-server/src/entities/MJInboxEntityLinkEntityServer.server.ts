import { SEMANTIC_SPAN_RESOLVER_ID } from '../registries/semantic-span-types.js';
import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  RunView,
  type EntityDeleteOptions,
  type EntitySaveOptions,
  type IEntityDataProvider,
  type IMetadataProvider,
  ValidationErrorInfo,
  ValidationErrorType,
  type ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  MJInboxEntityLinkEntity,
  type MJInboxMessageEntity,
  type MJInboxThreadEntity,
} from '@memberjunction/core-entities';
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
      this.recordRefusal(this.IsSaved ? 'update' : 'create', violation.Message);
      return false;
    }
    if (!IsInboxServerWriteAuthorized('MJ: Inbox Entity Links', this.ContextCurrentUser)) {
      const targetViolation = await this.checkLinkTargetIntegrity();
      if (targetViolation) {
        this.recordRefusal(this.IsSaved ? 'update' : 'create', targetViolation.Message);
        return false;
      }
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
      if (
        this.RedactedSnapshotText ||
        this.RedactionsJSON ||
        this.PreflightWarningsJSON ||
        this.PromotionSinkID ||
        this.SinkRecordID ||
        this.PromotedAt
      ) {
        const offendingField = this.PreflightWarningsJSON
          ? 'PreflightWarningsJSON'
          : this.RedactionsJSON
            ? 'RedactionsJSON'
            : this.PromotionSinkID
              ? 'PromotionSinkID'
              : this.SinkRecordID
                ? 'SinkRecordID'
                : this.PromotedAt
                  ? 'PromotedAt'
                  : 'RedactedSnapshotText';
        return this.failField(
          offendingField,
          'Snapshot promotion, redaction, and preflight fields can only be populated by server-authorized Inbox operations.',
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

  /**
   * Async target integrity check (`F-15` / `L5`) verifying the caller owns/can read the
   * referenced `ThreadID`, optional `MessageID`, and target `(TargetEntityID, TargetRecordID)`
   * before persisting a direct `MJ: Inbox Entity Links` create/update.
   */
  private async checkLinkTargetIntegrity(): Promise<ValidationErrorInfo | null> {
    const opaqueError = 'Referenced Inbox thread, message, or target record is not accessible.';
    const actor = this.ContextCurrentUser;
    const provider = this.ProviderToUse;
    if (!actor?.ID || !isMetadataProvider(provider) || !this.ThreadID) {
      return this.failField('ThreadID', opaqueError);
    }

    const rv = RunView.FromMetadataProvider(provider);
    const threadRes = await rv.RunView<Pick<MJInboxThreadEntity, 'ID' | 'OwnerUserID'>>(
      {
        EntityName: 'MJ: Inbox Threads',
        Fields: ['ID', 'OwnerUserID'],
        ExtraFilter: `ID = '${EscapeSQLString(this.ThreadID)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      actor,
    );
    const thread = threadRes.Success ? threadRes.Results?.[0] : undefined;
    if (!thread || !thread.OwnerUserID || !UUIDsEqual(thread.OwnerUserID, actor.ID)) {
      return this.failField('ThreadID', opaqueError);
    }

    if (this.MessageID) {
      const msgRes = await rv.RunView<Pick<MJInboxMessageEntity, 'ID' | 'ThreadID' | 'OwnerUserID'>>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ID', 'ThreadID', 'OwnerUserID'],
          ExtraFilter: `ID = '${EscapeSQLString(this.MessageID)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        actor,
      );
      const msg = msgRes.Success ? msgRes.Results?.[0] : undefined;
      if (
        !msg ||
        !UUIDsEqual(msg.ThreadID, this.ThreadID) ||
        !msg.OwnerUserID ||
        !UUIDsEqual(msg.OwnerUserID, actor.ID)
      ) {
        return this.failField('MessageID', opaqueError);
      }
    }

    if (!this.TargetEntityID || !this.TargetRecordID?.trim()) {
      return this.failField('TargetRecordID', opaqueError);
    }
    const targetEntity =
      (typeof provider.EntityByID === 'function' ? provider.EntityByID(this.TargetEntityID) : undefined) ??
      provider.Entities.find((e) => UUIDsEqual(e.ID, this.TargetEntityID));
    if (!targetEntity || !targetEntity.GetUserPermisions(actor).CanRead) {
      return this.failField('TargetEntityID', opaqueError);
    }
    if (!Array.isArray(targetEntity.PrimaryKeys) || targetEntity.PrimaryKeys.length === 0) {
      return this.failField('TargetRecordID', opaqueError);
    }
    // P1-8: Parse and verify TargetRecordID strictly 1:1 against targetEntity.PrimaryKeys
    // inside try/catch so malformed segments or arbitrary non-PK columns fail closed.
    let targetKey: CompositeKey;
    try {
      targetKey = CompositeKey.FromURLSegment(targetEntity, this.TargetRecordID.trim());
    } catch {
      return this.failField('TargetRecordID', opaqueError);
    }
    if (!targetKey.HasValue || targetKey.KeyValuePairs.length !== targetEntity.PrimaryKeys.length) {
      return this.failField('TargetRecordID', opaqueError);
    }
    const pkByLowerName = new Map(
      targetEntity.PrimaryKeys.map((pk) => [pk.Name.trim().toLowerCase(), pk] as const),
    );
    const seenPkNames = new Set<string>();
    for (const kv of targetKey.KeyValuePairs) {
      const lowerName = (kv.FieldName ?? '').trim().toLowerCase();
      const pkInfo = lowerName ? pkByLowerName.get(lowerName) : undefined;
      if (!pkInfo || seenPkNames.has(lowerName)) {
        return this.failField('TargetRecordID', opaqueError);
      }
      if (kv.Value === null || kv.Value === undefined) {
        return this.failField('TargetRecordID', opaqueError);
      }
      const strVal = String(kv.Value).trim();
      if (strVal.length === 0) {
        return this.failField('TargetRecordID', opaqueError);
      }
      const sqlType = (pkInfo.Type ?? '').trim().toLowerCase();
      if ((sqlType === 'uniqueidentifier' || sqlType === 'uuid') && !IsValidUUID(strVal)) {
        return this.failField('TargetRecordID', opaqueError);
      }
      seenPkNames.add(lowerName);
    }
    if (seenPkNames.size !== pkByLowerName.size) {
      return this.failField('TargetRecordID', opaqueError);
    }
    let whereClause: string;
    try {
      whereClause = targetKey.ToWhereClause();
    } catch {
      return this.failField('TargetRecordID', opaqueError);
    }
    const pkFields = targetEntity.PrimaryKeys.map((pk) => pk.Name);
    const targetRes = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: targetEntity.Name,
        Fields: pkFields,
        ExtraFilter: whereClause,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      actor,
    );
    if (!targetRes.Success || !targetRes.Results || targetRes.Results.length === 0) {
      return this.failField('TargetRecordID', opaqueError);
    }
    return null;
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

  private failField(fieldName: string, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo(fieldName, message, null, ValidationErrorType.Failure);
  }
}

function isMetadataProvider(
  p: IEntityDataProvider | null | undefined,
): p is IEntityDataProvider & IMetadataProvider {
  return Boolean(p && 'EntityByName' in p && typeof p.EntityByName === 'function' && 'Entities' in p);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}
