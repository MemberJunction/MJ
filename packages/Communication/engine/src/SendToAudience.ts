import { Metadata, RunView, UserInfo, type IMetadataProvider, LogError } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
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
import { AudienceResolver } from '@memberjunction/lists';
import type { AudienceSource } from '@memberjunction/lists-base';

import { CommunicationEngine } from './Engine';

/**
 * Reasons a record was excluded from a `SendToAudience` send. The set is
 * intentionally small — anything more granular belongs in the underlying
 * provider's bounce/return-path handling.
 */
export type AudienceSkipReason = 'MISSING_RECIPIENT_FIELD' | 'INVALID_RECIPIENT_FIELD';

export interface AudienceSkipDetail {
  RecordID: string;
  Reason: AudienceSkipReason;
  Message: string;
}

/**
 * Callback or record map providing per-recipient correlation metadata (e.g. split-test cell IDs or
 * campaign enrollment IDs) persisted onto `CommunicationLog.CorrelationData`.
 */
export type PerRecipientCorrelationResolver =
  | ((row: Record<string, unknown>, recordId: string) => Record<string, unknown> | undefined)
  | Record<string, Record<string, unknown>>;

/**
 * Result of a `SendToAudience` call. Mirrors the per-message
 * `MessageResult[]` from `SendMessages` and additionally surfaces the
 * audience-resolution metadata so the caller can render an "Audience
 * Summary" panel without re-running the resolve.
 */
export interface SendToAudienceResult {
  TotalAudienceSize: number;
  WillReceiveCount: number;
  SkippedCount: number;
  Skipped: AudienceSkipDetail[];
  Results: MessageResult[];
  /** When `PreviewOnly` is true, `Results` is empty and this flag indicates we never dispatched. */
  PreviewOnly: boolean;
  /** Count of primary-audience records removed via `ExcludeSources` (present when `ExcludeSources` is used). */
  ExcludedCount?: number;
  /** Present when dispatching through a compliance-gated `SendingEnvelope`. */
  ComplianceSendResult?: CommunicationSendResult;
}

/**
 * Args for `SendToAudience`. Kept separate from `Message` because the
 * audience layer adds its own dimensions (source, field mapping, holdouts, per-recipient correlation)
 * that don't belong on the underlying transport-level `Message` type.
 */
export interface SendToAudienceParams {
  /** Where the audience comes from — a List, View, or ad-hoc filter. */
  Source: AudienceSource;
  /** Optional holdout/suppression audience sources whose resolved record IDs are excluded from `Source`. */
  ExcludeSources?: AudienceSource[];
  /**
   * Name of the field on the audience entity that holds the recipient
   * address (e.g. `'Email'` for Contacts, `'PhoneNumber'` for SMS). Records
   * that don't have a non-empty value for this field are skipped and
   * surfaced in `Skipped` so the UI can show them to the sender.
   */
  RecipientField: string;
  /** Optional name of a "full name" field, used to populate `MessageRecipient.FullName`. */
  FullNameField?: string;
  /** Optional additional entity fields to fetch into `row` for templates and correlation resolution. */
  AdditionalFields?: string[];
  /** Provider name (e.g. `'SendGrid'`). Same value the underlying `SendMessages` takes. */
  ProviderName: string;
  /** Provider message type name (e.g. `'SingleEmail'`). */
  ProviderMessageTypeName: string;
  /** Base message — `From`, subject/body, etc. `To` is overwritten per recipient. */
  Message: Message;
  /** Optional compliance envelope; when provided, routes through `CommunicationEngine.Instance.Send()`. */
  Envelope?: SendingEnvelope;
  /** Optional send-wide correlation metadata merged beneath `PerRecipientCorrelation`. */
  CorrelationData?: Record<string, unknown>;
  /** Optional per-recipient correlation callback or lookup map keyed by record ID. */
  PerRecipientCorrelation?: PerRecipientCorrelationResolver;
  /** Optional per-request credentials override. Forwarded to `SendMessages`. */
  Credentials?: ProviderCredentialsBase;
  /** When true, resolve + build recipient list (including holdout subtraction) without dispatching. */
  PreviewOnly?: boolean;
  /** Context user — required, used for authorization on the underlying provider. */
  ContextUser: UserInfo;
  /** Optional multi-provider scope. Forwarded to the resolver + RunView. */
  Provider?: IMetadataProvider;
}

/** Alias for {@link SendToAudienceParams}. */
export type SendAudienceParams = SendToAudienceParams;

/**
 * Resolve an `AudienceSource` into concrete `MessageRecipient`s (subtracting any `ExcludeSources`
 * holdouts, injecting `PerRecipientCorrelation`, and optionally previewing without sending), then
 * fan out via `CommunicationEngine`.
 */
export async function SendToAudience(args: SendToAudienceParams): Promise<SendToAudienceResult> {
  // 1. Resolve primary audience and any holdout/exclusion sources.
  const resolver = new AudienceResolver(args.ContextUser, args.Provider);
  const resolved = await resolver.Resolve(args.Source);
  const total = resolved.RecordIds.length;
  const hasExcludeSources = Array.isArray(args.ExcludeSources) && args.ExcludeSources.length > 0;

  let excludedCount = 0;
  let includedIds = resolved.RecordIds;
  if (total > 0 && hasExcludeSources) {
    const excludeResults = await Promise.all(
      args.ExcludeSources!.map((source) => resolver.Resolve(source)),
    );
    const excludedIdSet = new Set<string>();
    const targetEntityLower = resolved.EntityName.toLowerCase();
    for (const ex of excludeResults) {
      if (!ex.EntityName || ex.EntityName.toLowerCase() === targetEntityLower) {
        for (const id of ex.RecordIds) {
          excludedIdSet.add(id.toLowerCase());
        }
      }
    }
    includedIds = resolved.RecordIds.filter((id) => !excludedIdSet.has(id.toLowerCase()));
    excludedCount = total - includedIds.length;
  }

  if (includedIds.length === 0) {
    const empty = emptyResult(args.PreviewOnly === true);
    empty.TotalAudienceSize = total;
    if (hasExcludeSources) {
      empty.ExcludedCount = excludedCount;
    }
    return empty;
  }

  // 2. Bulk-load the underlying records so we can extract the recipient field.
  const entityInfo = (args.Provider ?? new Metadata()).EntityByName(resolved.EntityName);
  if (!entityInfo) {
    throw new Error(`Entity '${resolved.EntityName}' not found in metadata`);
  }
  const pkFields = entityInfo.PrimaryKeys.map((pk) => pk.Name);
  const fields = unique([
    ...pkFields,
    args.RecipientField,
    ...(args.FullNameField ? [args.FullNameField] : []),
    ...(args.AdditionalFields ?? []),
  ]);

  const rv = args.Provider ? RunView.FromMetadataProvider(args.Provider) : new RunView();
  if (pkFields.length !== 1) {
    LogError(
      `SendToAudience: composite-PK entities ('${resolved.EntityName}', PK=${pkFields.join('+')}) are not yet supported. ` +
        'All records will be reported as skipped.',
    );
    return {
      TotalAudienceSize: total,
      WillReceiveCount: 0,
      SkippedCount: includedIds.length,
      Skipped: includedIds.map((id) => ({
        RecordID: id,
        Reason: 'INVALID_RECIPIENT_FIELD',
        Message: 'Composite-PK entities are not yet supported for SendToAudience',
      })),
      Results: [],
      PreviewOnly: args.PreviewOnly === true,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
    };
  }
  const pk = pkFields[0];
  const idList = includedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');

  const loadResult = await rv.RunView<Record<string, unknown>>({
    EntityName: resolved.EntityName,
    ExtraFilter: `${pk} IN (${idList})`,
    Fields: fields,
    ResultType: 'simple',
  }, args.ContextUser);

  if (!loadResult.Success) {
    throw new Error(`Failed to load audience records: ${loadResult.ErrorMessage}`);
  }

  // 3. Build recipients + collect skip reasons + inject per-recipient correlation metadata.
  const recipients: MessageRecipient[] = [];
  const skipped: AudienceSkipDetail[] = [];
  const targets: RecipientSendTarget[] = [];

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

    const perRecipientCorr = resolvePerRecipientCorrelation(args.PerRecipientCorrelation, row, recordId);
    const mergedCorrelation = mergeOptionalObjects(args.CorrelationData, perRecipientCorr);

    const recipient = new MessageRecipient();
    recipient.To = toStr;
    if (args.FullNameField && row[args.FullNameField] != null) {
      recipient.FullName = String(row[args.FullNameField]);
    }
    recipient.ContextData = row;
    if (mergedCorrelation) {
      recipient.CorrelationData = mergedCorrelation;
    }
    recipients.push(recipient);

    if (args.Envelope && entityInfo.ID) {
      targets.push({
        Principal: { EntityID: entityInfo.ID, RecordID: recordId, RecordData: row },
        Endpoint: { Address: toStr },
        CorrelationData: mergedCorrelation,
      });
    }
  }

  // 4. Either preview-only return, or fan out via the engine.
  if (args.PreviewOnly) {
    return {
      TotalAudienceSize: total,
      WillReceiveCount: recipients.length,
      SkippedCount: skipped.length,
      Skipped: skipped,
      Results: [],
      PreviewOnly: true,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
    };
  }

  if (args.Envelope && targets.length > 0) {
    const payload: MessagePayload = {
      Subject: args.Message.Subject,
      Body: args.Message.Body,
      HTMLBody: args.Message.HTMLBody,
      Headers: args.Message.Headers,
    };
    const mergedEnvelope: SendingEnvelope = args.CorrelationData
      ? {
          ...args.Envelope,
          CorrelationData: { ...(args.Envelope.CorrelationData ?? {}), ...args.CorrelationData },
        }
      : args.Envelope;
    const complianceRes = await CommunicationEngine.Instance.Send(
      {
        Envelope: mergedEnvelope,
        Payload: payload,
        Recipients: targets,
      },
      args.ContextUser,
    );
    return {
      TotalAudienceSize: total,
      WillReceiveCount: recipients.length,
      SkippedCount: skipped.length,
      Skipped: skipped,
      Results: [],
      PreviewOnly: false,
      ComplianceSendResult: complianceRes,
      ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
    };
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
    Skipped: skipped,
    Results: results,
    PreviewOnly: false,
    ...(hasExcludeSources ? { ExcludedCount: excludedCount } : {}),
  };
}

function resolvePerRecipientCorrelation(
  resolver: PerRecipientCorrelationResolver | undefined,
  row: Record<string, unknown>,
  recordId: string,
): Record<string, unknown> | undefined {
  if (!resolver) return undefined;
  if (typeof resolver === 'function') {
    return resolver(row, recordId);
  }
  return resolver[recordId] ?? resolver[recordId.toLowerCase()] ?? resolver[recordId.toUpperCase()];
}

function mergeOptionalObjects(
  base?: Record<string, unknown>,
  override?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!base && !override) return undefined;
  const merged = { ...(base ?? {}), ...(override ?? {}) };
  return Object.keys(merged).length > 0 ? merged : undefined;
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
