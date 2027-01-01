import { ToOpaqueSenderCandidates } from '../registries/base-entity-resolver.js';
import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  EntityField,
  LogError,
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
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';
import { EnforceInboxZeroBypassDirectLoad } from '@memberjunction/core-entities-server';
import {
  ExtractIndexedContentItemIdsFromMetadata,
  ExtractIndexedVectorIdsFromMetadata,
  ExtractPendingDeletionVectorIdsFromMetadata,
  ExtractVectorDatabaseByVectorIdFromMetadata,
  GetInboxSemanticVectorService,
} from '../search/inbox-semantic-search.js';

/**
 * Send-control, identity, sender, timestamp, and audit fields that direct client/agent CRUD
 * may NEVER write or mutate on any `MJ: Inbox Messages` row (draft or non-draft).
 * Only `InboxService`, `BaseInboxChannelProvider`, and Inbox server operations running inside
 * {@link INBOX_INTERNAL_WRITE_OPERATION_KEY} (or the verified System user) may modify these.
 */
const PROTECTED_UPDATE_FIELDS: ReadonlyArray<string> = [
  'ID',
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
  'SenderName',
  'SenderAddress',
  'ReceivedAt',
  'TrustState',
  'SanitizerStatus',
  'SanitizerSummaryJSON',
  'AgentHandledAt',
  'AgentHandledByRunID',
  'RuleEvaluationJSON',
];

/**
 * Content and dispatch-control fields frozen whenever the row is not an editable draft
 * (`OutboxState = 'None' && IsDraft = true`, or `OutboxState = 'Cancelled'`).
 * Checked explicitly in addition to {@link ALLOWED_NON_DRAFT_UPDATE_FIELDS} so partial mocks
 * that omit `Fields` are still guarded.
 */
const CONTENT_FIELDS_FROZEN_OUTSIDE_DRAFT: ReadonlyArray<string> = [
  'Subject',
  'BodyPlainText',
  'BodyHTML',
  'RecipientsJSON',
  'AttachmentsJSON',
  'MessageKind',
  'SourceChannelKind',
  'MetadataJSON',
];

/**
 * Lowercased allowlist of fields direct client/agent CRUD may update on non-draft
 * `MJ: Inbox Messages` rows (synced Inbound/Outbound, `Pending Approval`, `Queued Undo`,
 * `Sending`, `Sent`, `Failed`). Any other column — including future schema additions — is
 * refused fail-closed outside {@link INBOX_INTERNAL_WRITE_OPERATION_KEY}.
 */
const ALLOWED_NON_DRAFT_UPDATE_FIELDS = new Set<string>(['isread']);

/**
 * Lowercased allowlist of fields direct client/agent CRUD may update on an editable draft
 * (`OutboxState = 'None' && IsDraft = true`, or `OutboxState = 'Cancelled'`).
 * Every other column (identity, sender, timestamps, send-control/audit, and any future
 * schema additions) is refused fail-closed outside {@link INBOX_INTERNAL_WRITE_OPERATION_KEY}.
 */
const ALLOWED_DRAFT_UPDATE_FIELDS = new Set<string>([
  'isread',
  'subject',
  'bodyplaintext',
  'bodyhtml',
  'recipientsjson',
  'attachmentsjson',
  'messagekind',
  'sourcechannelkind',
  'metadatajson',
]);

/** Keys inside `MetadataJSON` that control outbound dispatch routing/behavior and are server-managed only. */
const SERVER_CONTROLLED_METADATA_KEYS: ReadonlyArray<string> = [
  'composeTarget',
  'calendarResponse',
  'boundThreadProviderId',
  'boundReplySource',
  'extraHeaders',
  'outboundAttachments',
  'senderCandidates',
  'senderDisambiguationReason',
  'indexedVectorIds',
  'indexedContentItemIds',
  'indexGenerationByVectorId',
  'pendingDeletionVectorIds',
  'vectorDatabaseByVectorId',
  'draftSourceManifest',
  'triageProvenance',
  'executedAutomationKeys',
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
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Messages' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Messages', () =>
      EnforceInboxZeroBypassDirectLoad(this, 'MJ: Inbox Messages', () =>
        super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
      ),
    );
  }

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
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Messages');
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
    // Strip any business-record snapshots from MetadataJSON.senderCandidates before persistence (R1-C3).
    this.sanitizeOpaqueSenderCandidatesInMetadata();

    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Messages');
    if (!IsInboxServerWriteAuthorized('MJ: Inbox Messages', this.ContextCurrentUser)) {
      const { StoredOutboxState, StoredIsDraft, IsEditableDraft } = this.resolveStoredDraftState();
      if (!IsEditableDraft) {
        this.recordRefusal(
          'delete',
          `Direct delete of MJ: Inbox Messages in state '${StoredOutboxState}' (IsDraft=${StoredIsDraft}) is forbidden; use the Inbox server operations.`,
        );
        return false;
      }
    }
    const messageId = this.ID;
    const ownerUserId = this.OwnerUserID;
    // Retrieve trusted committed cleanup inventory independently of in-memory caller mutations (R3-C1, R2-H7).
    const providerForInventory = this.ProviderToUse as unknown as IMetadataProvider | null;
    let committedMetadataJson: string | null | undefined = undefined;
    let committedAccountId: string | null | undefined = this.AccountID;
    const metaField = this.GetFieldByName('MetadataJSON');
    if (metaField && typeof metaField.OldValue === 'string') {
      committedMetadataJson = metaField.OldValue;
    } else if (metaField && metaField.OldValue === null) {
      committedMetadataJson = null;
    }
    if (
      messageId &&
      providerForInventory &&
      typeof providerForInventory.EntityByName === 'function' &&
      providerForInventory.EntityByName('MJ: Inbox Messages') &&
      ('RunView' in providerForInventory || 'InternalRunView' in providerForInventory) &&
      this.ContextCurrentUser
    ) {
      try {
        const rv = RunView.FromMetadataProvider(providerForInventory);
        const persistedRes = await rv.RunView<{ MetadataJSON?: string | null; AccountID?: string | null }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
            Fields: ['MetadataJSON', 'AccountID'],
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'simple',
          },
          this.ContextCurrentUser,
        );
        if (persistedRes.Success && persistedRes.Results?.[0]) {
          committedMetadataJson = persistedRes.Results[0].MetadataJSON ?? null;
          if (persistedRes.Results[0].AccountID) {
            committedAccountId = persistedRes.Results[0].AccountID;
          }
        }
      } catch {
        // Fall back to committed OldValue snapshot if direct lookup is unavailable.
      }
    }
    // Include BOTH active and pending-deletion vector IDs so hard-deleting a previously soft-deleted
    // message upgrades queued SoftDelete cleanup to HardDelete rather than stranding pending vectors!
    const durableVectorIds = Array.from(
      new Set([
        ...ExtractIndexedVectorIdsFromMetadata(committedMetadataJson),
        ...ExtractPendingDeletionVectorIdsFromMetadata(committedMetadataJson),
      ]),
    );
    const durableContentItemIds = ExtractIndexedContentItemIdsFromMetadata(committedMetadataJson);
    const durableVectorDbByVid = ExtractVectorDatabaseByVectorIdFromMetadata(committedMetadataJson);
    const deleted = await super.Delete(options);
    if (deleted && messageId) {
      try {
        const semSvc = GetInboxSemanticVectorService();
        if (semSvc.IsConfigured || durableVectorIds.length > 0 || durableContentItemIds.length > 0) {
          const cleanup = await semSvc.DeleteMessageVector(messageId, ownerUserId, durableVectorIds, {
            Provider: providerForInventory,
            User: this.ContextCurrentUser,
            AccountID: committedAccountId ?? undefined,
            ContentItemIDs: durableContentItemIds,
            DeletionKind: 'HardDelete',
            VectorDatabaseByVectorId: durableVectorDbByVid,
          });
          if (!cleanup.Success) {
            LogError(
              `MJInboxMessageEntityServer.Delete: self-contained vector cleanup failed for message '${messageId}': ${cleanup.ErrorMessage}`,
            );
          }
        }
      } catch (err) {
        LogError(
          `MJInboxMessageEntityServer.Delete: self-contained vector cleanup failed for message '${messageId}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return deleted;
  }

  private sanitizeOpaqueSenderCandidatesInMetadata(): void {
    const raw = this.MetadataJSON;
    if (!raw || !raw.trim()) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const obj = parsed as Record<string, unknown>;
      if (!Array.isArray(obj['senderCandidates'])) return;
      const cleaned = ToOpaqueSenderCandidates(
        obj['senderCandidates']
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            EntityID: typeof item['EntityID'] === 'string' ? item['EntityID'].trim() : '',
            EntityName: typeof item['EntityName'] === 'string' ? item['EntityName'].trim() : '',
            RecordID: typeof item['RecordID'] === 'string' ? item['RecordID'].trim() : '',
            MatchedBy: (
              item['MatchedBy'] === 'ExactEmail'
                ? 'ExactEmail'
                : item['MatchedBy'] === 'Domain'
                  ? 'Domain'
                  : 'DisplayName'
            ) as 'ExactEmail' | 'DisplayName' | 'Domain',
          }))
          .filter((c) => Boolean(c.EntityID && c.RecordID)),
      );
      obj['senderCandidates'] = cleaned;
      this.MetadataJSON = JSON.stringify(obj);
    } catch {
      // Leave unparseable JSON untouched; validation handles schema issues.
    }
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
    const serverStampedViolation = this.checkServerStampedCreateFields();
    if (serverStampedViolation) {
      return serverStampedViolation;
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
    return this.checkDraftMetadataCreate(this.MetadataJSON);
  }

  private checkServerStampedCreateFields(): ValidationErrorInfo | null {
    const serverStampedChecks: ReadonlyArray<{ Name: string; Present: boolean; Verb: string }> = [
      { Name: 'SendAuthorizedByUserID', Present: Boolean(this.SendAuthorizedByUserID), Verb: 'stamped' },
      { Name: 'InitiatedByAgentRunID', Present: Boolean(this.InitiatedByAgentRunID), Verb: 'stamped' },
      { Name: 'ActionExecutionLogID', Present: Boolean(this.ActionExecutionLogID), Verb: 'stamped' },
      { Name: 'ApprovalRequestID', Present: Boolean(this.ApprovalRequestID), Verb: 'stamped' },
      { Name: 'AudienceHash', Present: Boolean(this.AudienceHash), Verb: 'computed' },
      { Name: 'GovernanceDecisionJSON', Present: Boolean(this.GovernanceDecisionJSON), Verb: 'stamped' },
      { Name: 'ExternalAcknowledged', Present: Boolean(this.ExternalAcknowledged), Verb: 'recorded' },
      { Name: 'OutboxSendsAt', Present: Boolean(this.OutboxSendsAt), Verb: 'stamped' },
      { Name: 'OutboxClaimedAt', Present: Boolean(this.OutboxClaimedAt), Verb: 'stamped' },
      { Name: 'OutboxError', Present: Boolean(this.OutboxError), Verb: 'stamped' },
      { Name: 'SentAt', Present: Boolean(this.SentAt), Verb: 'stamped' },
      { Name: 'CanonicalDigest', Present: Boolean(this.CanonicalDigest), Verb: 'computed' },
    ];
    for (const check of serverStampedChecks) {
      if (check.Present) {
        return this.failField(
          check.Name,
          `${check.Name} can only be ${check.Verb} by authorized Inbox server operations.`,
        );
      }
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
      if (field && isFieldMutated(field)) {
        return this.failField(
          fieldName,
          `Field '${fieldName}' on MJ: Inbox Messages is server-controlled and cannot be modified directly.`,
        );
      }
    }

    const { StoredOutboxState, StoredIsDraft, IsEditableDraft } = this.resolveStoredDraftState();
    if (!IsEditableDraft) {
      return this.checkNonDraftUpdateControls(StoredOutboxState, StoredIsDraft);
    }

    const draftAllowlistViolation = this.checkAllowlistedFields(
      ALLOWED_DRAFT_UPDATE_FIELDS,
      (fieldName) =>
        `Field '${fieldName}' on MJ: Inbox Messages is server-controlled and cannot be modified directly.`,
    );
    if (draftAllowlistViolation) {
      return draftAllowlistViolation;
    }

    const metadataField = this.GetFieldByName('MetadataJSON');
    if (metadataField && isFieldMutated(metadataField)) {
      return this.checkDraftMetadataUpdate(metadataField.OldValue, metadataField.Value);
    }
    return null;
  }

  private checkNonDraftUpdateControls(
    storedOutboxState: string,
    storedIsDraft: boolean,
  ): ValidationErrorInfo | null {
    const buildNonDraftError = (fieldName: string): string =>
      `Field '${fieldName}' on MJ: Inbox Messages cannot be modified while OutboxState is '${storedOutboxState}' (IsDraft=${storedIsDraft}).`;

    for (const fieldName of CONTENT_FIELDS_FROZEN_OUTSIDE_DRAFT) {
      const field = this.GetFieldByName(fieldName);
      if (field && isFieldMutated(field)) {
        return this.failField(fieldName, buildNonDraftError(fieldName));
      }
    }

    return this.checkAllowlistedFields(ALLOWED_NON_DRAFT_UPDATE_FIELDS, buildNonDraftError);
  }

  private checkAllowlistedFields(
    allowedLowerNames: ReadonlySet<string>,
    buildMessage: (fieldName: string) => string,
  ): ValidationErrorInfo | null {
    for (const field of this.getEntityFields()) {
      if (!isFieldMutated(field)) {
        continue;
      }
      if (!allowedLowerNames.has(field.Name.trim().toLowerCase())) {
        return this.failField(field.Name, buildMessage(field.Name));
      }
    }
    return null;
  }

  private resolveStoredDraftState(): {
    StoredOutboxState: string;
    StoredIsDraft: boolean;
    IsEditableDraft: boolean;
  } {
    const outboxField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('OutboxState') : undefined;
    const isDraftField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('IsDraft') : undefined;
    const outboxNotLoaded = Boolean(outboxField instanceof EntityField && outboxField.NotLoaded);
    const isDraftNotLoaded = Boolean(isDraftField instanceof EntityField && isDraftField.NotLoaded);
    const storedOutboxState = outboxNotLoaded
      ? 'Unknown'
      : String(outboxField?.Dirty ? outboxField.OldValue ?? 'None' : this.OutboxState ?? 'None');
    const storedIsDraft = isDraftNotLoaded
      ? false
      : Boolean(isDraftField?.Dirty ? isDraftField.OldValue : this.IsDraft);
    const isEditableDraft =
      !outboxNotLoaded &&
      !isDraftNotLoaded &&
      ((storedOutboxState === 'None' && storedIsDraft) || storedOutboxState === 'Cancelled');
    return {
      StoredOutboxState: storedOutboxState,
      StoredIsDraft: storedIsDraft,
      IsEditableDraft: isEditableDraft,
    };
  }

  private getEntityFields(): ReadonlyArray<EntityField> {
    const fields = this.Fields;
    return Array.isArray(fields) ? fields : [];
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
    if (!bodyTextField || !isFieldMutated(bodyTextField)) {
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

function isFieldMutated(
  field: Pick<EntityField, 'Dirty' | 'OldValue' | 'Value'>,
): boolean {
  if (!field.Dirty) {
    return false;
  }
  if (field instanceof EntityField) {
    // EntityField.Dirty already handles ReadOnly, NotLoaded, Date timestamps, null/undefined,
    // and returns true for blind writes onto NotLoaded fields (even writing null).
    return true;
  }
  return !valuesEqual(field.OldValue, field.Value);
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
