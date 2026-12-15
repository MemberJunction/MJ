import { EntityInfo, Metadata, RunView, UserInfo, type IMetadataProvider, LogError } from '@memberjunction/core';
import {
  MessageRecipient,
  type CommunicationSendResult,
  type Message,
  type MessagePayload,
  type MessageResult,
  type ProviderCredentialsBase,
  type RecipientSendTarget,
  type SendingEnvelope,
} from '@memberjunction/communication-types';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import { AudienceResolver } from '@memberjunction/lists';
import type { AudienceSource } from '@memberjunction/lists-base';

import { CommunicationEngine } from './Engine';

/**
 * Reasons a record was excluded or skipped from a `SendToAudience` send.
 */
export type AudienceSkipReason =
  | 'MISSING_RECIPIENT_FIELD'
  | 'INVALID_RECIPIENT_FIELD'
  | 'EXCLUDED_BY_SOURCE';

export interface AudienceSkipDetail {
  RecordID: string;
  Reason: AudienceSkipReason;
  Message: string;
}

/**
 * Preview summary of one recipient resolved by `SendToAudience` when `PreviewOnly` is `true`.
 */
export interface SendToAudiencePreviewRecipient {
  RecordID: string;
  To: string;
  FullName?: string;
  CorrelationData?: Record<string, unknown>;
}

/**
 * Callback or record-ID map that computes per-recipient `CorrelationData` (for example Split Test
 * arm assignments, workflow enrollment IDs, or campaign member keys) to persist on each
 * `MJ: Communication Logs`.`CorrelationData` row.
 */
export type PerRecipientCorrelationProvider =
  | ((record: Record<string, unknown>, recordId: string) => Record<string, unknown> | undefined)
  | Record<string, Record<string, unknown>>;

/**
 * Result of a `SendToAudience` call. Mirrors the per-message
 * `MessageResult[]` from `SendMessages` and additionally surfaces the
 * audience-resolution metadata so callers can render an audience summary
 * or dry-run estimate without re-running resolution.
 */
export interface SendToAudienceResult {
  TotalAudienceSize: number;
  WillReceiveCount: number;
  SkippedCount: number;
  /** Number of source records removed by `ExcludeSources` (present when `ExcludeSources` is supplied). */
  ExcludedCount?: number;
  Skipped: AudienceSkipDetail[];
  Results: MessageResult[];
  /** Compliance-pipeline send result when dispatched using `Envelope` + `Payload`. */
  SendResult?: CommunicationSendResult;
  /** Resolved recipient preview details when `PreviewOnly` is `true`. */
  PreviewRecipients?: SendToAudiencePreviewRecipient[];
  /** When `PreviewOnly` is true, `Results` is empty and no messages were dispatched. */
  PreviewOnly: boolean;
}

/**
 * Arguments for `SendToAudience` / `CommunicationEngine.Instance.SendToAudience`.
 * Supports classic provider sends (`ProviderName` + `ProviderMessageTypeName` + `Message`),
 * compliance-pipeline sends (`Envelope` + `Payload`), holdout/suppression exclusions via
 * `ExcludeSources`, per-recipient `CorrelationData` injection via `PerRecipientCorrelation`,
 * and non-dispatching estimation via `PreviewOnly: true`.
 */
export interface SendAudienceParams {
  /** Where the audience comes from — a List, View, or ad-hoc filter. */
  Source: AudienceSource;
  /**
   * Optional exclusion sources (for example Split Test holdout lists, recent-contact views, or
   * campaign suppression segments). Any record ID present in any exclude source is removed before
   * loading recipient fields or dispatching.
   */
  ExcludeSources?: AudienceSource[];
  /**
   * Name of the field on the audience entity that holds the recipient
   * address (e.g. `'Email'` for Contacts, `'PhoneNumber'` for SMS). Records
   * that don't have a non-empty value for this field are skipped and
   * surfaced in `Skipped`.
   */
  RecipientField: string;
  /** Optional name of a "full name" field, used to populate `MessageRecipient.FullName`. */
  FullNameField?: string;
  /** Optional additional fields to load from the audience entity (for `PerRecipientCorrelation` or templates). */
  AdditionalFields?: string[];
  /**
   * Optional per-recipient correlation metadata builder (function or record-ID map) injected into
   * each recipient's `CorrelationData` and persisted on `MJ: Communication Logs`.`CorrelationData`.
   */
  PerRecipientCorrelation?: PerRecipientCorrelationProvider;
  /** Provider name (e.g. `'SendGrid'`). Used on the classic `SendMessages` path. */
  ProviderName?: string;
  /** Provider message type name (e.g. `'SingleEmail'`). Used on the classic `SendMessages` path. */
  ProviderMessageTypeName?: string;
  /** Base message — `From`, subject/body, etc. `To` is overwritten per recipient on the classic path. */
  Message?: Message;
  /** Optional compliance-pipeline envelope; when supplied, dispatches via `CommunicationEngine.Send()`. */
  Envelope?: SendingEnvelope;
  /** Optional compliance-pipeline payload paired with `Envelope`. */
  Payload?: MessagePayload;
  /** Optional per-request credentials override. Forwarded to `SendMessages`. */
  Credentials?: ProviderCredentialsBase;
  /** When true, resolve + exclude + build recipient list and estimates without dispatching any messages. */
  PreviewOnly?: boolean;
  /** Context user — required, used for authorization on the underlying provider. */
  ContextUser: UserInfo;
  /** Optional multi-provider scope. Forwarded to the resolver + RunView. */
  Provider?: IMetadataProvider;
}

/** Backwards-compatible alias for {@link SendAudienceParams}. */
export type SendToAudienceParams = SendAudienceParams;

/**
 * Resolve an `AudienceSource` (minus any `ExcludeSources` holdouts) into concrete recipients,
 * inject optional `PerRecipientCorrelation`, and either return a `PreviewOnly` estimate or
 * fan out via `CommunicationEngine.Instance.Send()` / `SendMessages()`.
 */
export async function SendToAudience(args: SendAudienceParams): Promise<SendToAudienceResult> {
  const resolver = new AudienceResolver(args.ContextUser, args.Provider);
  const resolved = await resolver.Resolve(args.Source);
  const total = resolved.RecordIds.length;
  const hasExcludeSources = Array.isArray(args.ExcludeSources) && args.ExcludeSources.length > 0;

  if (total === 0) {
    return emptyResult(args.PreviewOnly === true);
  }

  // 1. Resolve entity metadata up front so ExcludeSources and correlation lookup know whether
  //    the entity's primary key is a UUID (case-insensitive via NormalizeUUID) or case-sensitive.
  const md = args.Provider ?? Metadata.Provider;
  const entityInfo = md ? md.EntityByName(resolved.EntityName) : new Metadata().EntityByName(resolved.EntityName); // global-provider-ok: fallback when args.Provider and Metadata.Provider are unset in isolated unit test mocks
  if (!entityInfo) {
    throw new Error(`Entity '${resolved.EntityName}' not found in metadata`);
  }
  const isUuidPk = isSingleUuidPrimaryKey(entityInfo);

  // 2. Apply ExcludeSources (e.g. Split Test holdout lists) before loading recipient rows.
  const skipped: AudienceSkipDetail[] = [];
  let candidateIds = resolved.RecordIds;
  let excludedCount = 0;

  if (hasExcludeSources) {
    const excludedIdSet = await resolveExcludedRecordIds(
      resolver,
      args.ExcludeSources!,
      resolved.EntityName,
      isUuidPk,
    );
    const remaining: string[] = [];
    for (const id of resolved.RecordIds) {
      if (excludedIdSet.has(normalizeAudienceRecordId(id, isUuidPk))) {
        excludedCount++;
        skipped.push({
          RecordID: id,
          Reason: 'EXCLUDED_BY_SOURCE',
          Message: 'Record excluded by ExcludeSources',
        });
      } else {
        remaining.push(id);
      }
    }
    candidateIds = remaining;
  }

  if (candidateIds.length === 0) {
    return {
      TotalAudienceSize: total,
      WillReceiveCount: 0,
      SkippedCount: skipped.length,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
      Skipped: skipped,
      Results: [],
      ...(args.PreviewOnly ? { PreviewRecipients: [] } : {}),
      PreviewOnly: args.PreviewOnly === true,
    };
  }

  // 3. Bulk-load the underlying records so we can extract the recipient field.
  const pkFields = entityInfo.PrimaryKeys.map((pk) => pk.Name);
  const fields = unique([
    ...pkFields,
    args.RecipientField,
    ...(args.FullNameField ? [args.FullNameField] : []),
    ...(args.AdditionalFields ?? []),
  ]);

  if (pkFields.length !== 1) {
    LogError(
      `SendToAudience: composite-PK entities ('${resolved.EntityName}', PK=${pkFields.join('+')}) are not yet supported. ` +
        'All records will be reported as skipped.',
    );
    for (const id of candidateIds) {
      skipped.push({
        RecordID: id,
        Reason: 'INVALID_RECIPIENT_FIELD',
        Message: 'Composite-PK entities are not yet supported for SendToAudience',
      });
    }
    return {
      TotalAudienceSize: total,
      WillReceiveCount: 0,
      SkippedCount: skipped.length,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
      Skipped: skipped,
      Results: [],
      PreviewOnly: args.PreviewOnly === true,
    };
  }

  const pk = pkFields[0];
  const idList = candidateIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
  const rv = args.Provider ? RunView.FromMetadataProvider(args.Provider) : new RunView();
  const loadResult = await rv.RunView<Record<string, unknown>>(
    {
      EntityName: resolved.EntityName,
      ExtraFilter: `${pk} IN (${idList})`,
      Fields: fields,
      ResultType: 'simple',
    },
    args.ContextUser,
  );

  if (!loadResult.Success) {
    throw new Error(`Failed to load audience records: ${loadResult.ErrorMessage}`);
  }

  // 3. Build recipients, inject PerRecipientCorrelation, and collect skip reasons.
  const recipients: MessageRecipient[] = [];
  const complianceTargets: RecipientSendTarget[] = [];
  const previewRecipients: SendToAudiencePreviewRecipient[] = [];

  for (const row of loadResult.Results ?? []) {
    const recordId = String(row[pk]);
    const to = row[args.RecipientField];
    const toStr = to == null ? '' : String(to).trim();
    if (toStr.length === 0) {
      skipped.push({
        RecordID: recordId,
        Reason: 'MISSING_RECIPIENT_FIELD',
        Message: `Record has no ${args.RecipientField} value`,
      });
      continue;
    }

    const correlationData = computeRecipientCorrelation(
      args.PerRecipientCorrelation,
      row,
      recordId,
      isUuidPk,
    );
    const fullName =
      args.FullNameField && row[args.FullNameField] != null
        ? String(row[args.FullNameField])
        : undefined;

    const recipient = new MessageRecipient();
    recipient.To = toStr;
    if (fullName !== undefined) {
      recipient.FullName = fullName;
    }
    recipient.ContextData = row;
    if (correlationData) {
      recipient.CorrelationData = correlationData;
    }
    recipients.push(recipient);

    complianceTargets.push({
      Principal: entityInfo.ID
        ? { EntityID: entityInfo.ID, RecordID: recordId, RecordData: row }
        : undefined,
      Endpoint: { Address: toStr },
      ...(correlationData ? { CorrelationData: correlationData } : {}),
    });

    previewRecipients.push({
      RecordID: recordId,
      To: toStr,
      ...(fullName !== undefined ? { FullName: fullName } : {}),
      ...(correlationData ? { CorrelationData: correlationData } : {}),
    });
  }

  // 4. Preview-only dry-run estimation (no dispatch).
  if (args.PreviewOnly) {
    return {
      TotalAudienceSize: total,
      WillReceiveCount: recipients.length,
      SkippedCount: skipped.length,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
      Skipped: skipped,
      Results: [],
      PreviewRecipients: previewRecipients,
      PreviewOnly: true,
    };
  }

  // 5. Compliance V2 send path when Envelope is provided.
  if (args.Envelope) {
    const sendResult = await CommunicationEngine.Instance.Send(
      {
        Envelope: args.Envelope,
        Payload: args.Payload,
        Recipients: complianceTargets,
      },
      args.ContextUser,
    );
    return {
      TotalAudienceSize: total,
      WillReceiveCount: recipients.length,
      SkippedCount: skipped.length,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
      Skipped: skipped,
      Results: [],
      SendResult: sendResult,
      PreviewOnly: false,
    };
  }

  if (!args.ProviderName || !args.ProviderMessageTypeName || !args.Message) {
    throw new Error(
      'SendToAudience requires either Envelope (compliance pipeline) or ProviderName, ProviderMessageTypeName, and Message',
    );
  }

  const results = await CommunicationEngine.Instance.SendMessages(
    args.ProviderName,
    args.ProviderMessageTypeName,
    args.Message,
    recipients,
    false,
    args.Credentials,
    args.ContextUser,
  );

  return {
    TotalAudienceSize: total,
    WillReceiveCount: recipients.length,
    SkippedCount: skipped.length,
    ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
    Skipped: skipped,
    Results: results,
    PreviewOnly: false,
  };
}

function isSingleUuidPrimaryKey(entityInfo: Pick<EntityInfo, 'PrimaryKeys'>): boolean {
  if (entityInfo.PrimaryKeys.length !== 1) {
    return false;
  }
  return entityInfo.PrimaryKeys.every((pkField) => {
    if (typeof pkField.IsUniqueIdentifier === 'boolean') {
      return pkField.IsUniqueIdentifier;
    }
    const typeName = typeof pkField.Type === 'string' ? pkField.Type.trim().toLowerCase() : '';
    return typeName === 'uniqueidentifier' || typeName === 'uuid';
  });
}

function normalizeAudienceRecordId(recordId: string, isUuidPk: boolean): string {
  return isUuidPk ? NormalizeUUID(recordId) : recordId;
}

async function resolveExcludedRecordIds(
  resolver: AudienceResolver,
  excludeSources: ReadonlyArray<AudienceSource>,
  expectedEntityName: string,
  isUuidPk: boolean,
): Promise<Set<string>> {
  const excluded = new Set<string>();
  const resolvedSets = await Promise.all(excludeSources.map((src) => resolver.Resolve(src)));
  for (const set of resolvedSets) {
    if (
      set.RecordIds.length > 0 &&
      set.EntityName &&
      set.EntityName.toLowerCase() !== expectedEntityName.toLowerCase()
    ) {
      throw new Error(
        `ExcludeSources entity mismatch: audience is '${expectedEntityName}' but exclusion source resolved '${set.EntityName}'`,
      );
    }
    for (const id of set.RecordIds) {
      excluded.add(normalizeAudienceRecordId(id, isUuidPk));
    }
  }
  return excluded;
}

function computeRecipientCorrelation(
  provider: PerRecipientCorrelationProvider | undefined,
  row: Record<string, unknown>,
  recordId: string,
  isUuidPk: boolean,
): Record<string, unknown> | undefined {
  if (!provider) {
    return undefined;
  }
  let raw: Record<string, unknown> | undefined;
  if (typeof provider === 'function') {
    raw = provider(row, recordId);
  } else if (Object.prototype.hasOwnProperty.call(provider, recordId)) {
    raw = provider[recordId];
  } else if (isUuidPk) {
    const normalized = NormalizeUUID(recordId);
    const matchedKey = Object.keys(provider).find((k) => NormalizeUUID(k) === normalized);
    raw = matchedKey ? provider[matchedKey] : undefined;
  }
  if (!raw || Object.keys(raw).length === 0) {
    return undefined;
  }
  return raw;
}

function emptyResult(previewOnly: boolean): SendToAudienceResult {
  return {
    TotalAudienceSize: 0,
    WillReceiveCount: 0,
    SkippedCount: 0,
    Skipped: [],
    Results: [],
    PreviewOnly: previewOnly,
  };
}

function unique<T>(items: readonly T[]): T[] {
  return Array.from(new Set(items));
}
