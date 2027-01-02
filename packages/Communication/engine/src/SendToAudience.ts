import { Metadata, RunView, UserInfo, type IMetadataProvider, LogError } from '@memberjunction/core';
import {
  CommunicationEngineBase,
  MessageRecipient,
  type CommunicationJsonObject,
  type CommunicationRecordData,
  type CommunicationSendResult,
  type Message,
  type MessagePayload,
  type MessageResult,
  type PrincipalEligibilityContext,
  type PrincipalRecordRef,
  type ProviderCredentialsBase,
  type RecipientSendTarget,
  type SendingEnvelope,
} from '@memberjunction/communication-types';
import type {
  MJCommunicationEndpointEntity,
  MJCommunicationEndpointPrincipalEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AudienceResolver } from '@memberjunction/lists';
import type { AudienceSource } from '@memberjunction/lists-base';

import {
  ComputeEndpointHash,
  IsSingleUuidPrimaryKeyEntity,
  NormalizeEndpointAddress,
  NormalizePrincipalRecordID,
  PrincipalRecordKey,
} from './DefaultCommunicationPrincipal';
import { CommunicationEngine } from './Engine';
import { FindTemplateReferencedNames, ResolveMessageTemplate } from './PayloadTemplateRenderer';
import {
  EvaluatePrincipalEligibilityBatch,
  FormatPrincipalEligibilityErrorDetail,
  PrincipalEligibilityCheckError,
} from './PrincipalEligibility';

const ENDPOINT_UPSERT_BATCH_SIZE = 200; // chunk size for batching IN-clause endpoint and endpoint-principal queries
const LAST_SEEN_REFRESH_INTERVAL_MS = 86_400_000; // 24 hours between LastSeenAt refreshes on existing endpoint-principal links

/** `MJ: Communication Base Message Types`.`Type` of the channel an audience send uses when none is named. */
const DEFAULT_AUDIENCE_CHANNEL_TYPE = 'Email';

/**
 * A `SendToAudience` input the caller got wrong (an unknown template, a template on the classic
 * path). `ParameterName` names the offending input so a boundary such as an Action can report it
 * as an invalid parameter instead of an unexpected failure.
 */
export class SendToAudienceInputError extends Error {
  constructor(
    public readonly ParameterName: string,
    message: string,
  ) {
    super(message);
    this.name = 'SendToAudienceInputError';
  }
}

/** Input to {@link ResolveAudienceChannelID}. */
export interface ResolveAudienceChannelParams {
  /** An explicit `MJ: Communication Base Message Types` ID. Returned as given when set. */
  ChannelID?: string;
  /** `MJ: Communication Provider Message Types`.`Name` whose base message type is the channel. */
  ProviderMessageTypeName?: string;
  /** `MJ: Communication Providers` ID, to pick between providers that share a message type name. */
  ProviderID?: string;
  ContextUser: UserInfo;
  Provider?: IMetadataProvider;
}

/**
 * Works out the channel (`MJ: Communication Base Message Types` ID) for a compliance-pipeline
 * audience send from the communication engine's cached metadata: the explicit `ChannelID`, else
 * the base type of the named provider message type, else the `Email` base type. Returns
 * `undefined` when none of those resolves.
 */
export async function ResolveAudienceChannelID(args: ResolveAudienceChannelParams): Promise<string | undefined> {
  if (args.ChannelID) {
    return args.ChannelID;
  }
  await CommunicationEngine.Instance.Config(false, args.ContextUser, args.Provider);
  const engine = CommunicationEngineBase.Instance;

  const typeName = args.ProviderMessageTypeName?.trim().toLowerCase();
  if (typeName) {
    const match = engine.ProviderMessageTypes.find(
      (pmt) =>
        pmt.Name.trim().toLowerCase() === typeName &&
        (!args.ProviderID || UUIDsEqual(pmt.CommunicationProviderID, args.ProviderID)),
    );
    if (match?.CommunicationBaseMessageTypeID) {
      return match.CommunicationBaseMessageTypeID;
    }
  }
  return engine.BaseMessageTypes.find(
    (t) => t.Type.trim().toLowerCase() === DEFAULT_AUDIENCE_CHANNEL_TYPE.toLowerCase(),
  )?.ID;
}

/**
 * Checks a templated audience send before any audience work: a template is only supported on the
 * compliance pipeline (it is rendered per recipient at dispatch), and it must exist, be active and
 * have Text or HTML content.
 */
/** The template a send names, whether through `TemplateID` or inside its `Payload`. */
function audienceTemplateID(args: SendAudienceParams): string | undefined {
  return args.TemplateID?.trim() || args.Payload?.TemplateID?.trim() || undefined;
}

/** The record fields, out of `fieldNames`, that the send's template references. */
async function findTemplateRecordFields(
  templateID: string,
  fieldNames: ReadonlyArray<string>,
  args: SendAudienceParams,
): Promise<string[]> {
  const template = await ResolveMessageTemplate(templateID, args.ContextUser, args.Provider);
  return FindTemplateReferencedNames(template, fieldNames);
}

async function assertAudienceTemplate(args: SendAudienceParams): Promise<void> {
  const templateID = audienceTemplateID(args);
  if (!templateID) {
    return;
  }
  if (!args.Envelope) {
    throw new SendToAudienceInputError(
      'TemplateID',
      "'TemplateID' requires the compliance pipeline: supply an Envelope",
    );
  }
  try {
    await ResolveMessageTemplate(templateID, args.ContextUser, args.Provider);
  } catch (err) {
    throw new SendToAudienceInputError('TemplateID', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Reasons a record was excluded or skipped from a `SendToAudience` send.
 */
export type AudienceSkipReason =
  | 'MISSING_RECIPIENT_FIELD'
  | 'INVALID_RECIPIENT_FIELD'
  | 'EXCLUDED_BY_SOURCE'
  | 'PRINCIPAL_INELIGIBLE';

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
  CorrelationData?: CommunicationJsonObject;
}

/**
 * Callback or record-ID map that computes per-recipient `CorrelationData` (for example Split Test
 * arm assignments, workflow enrollment IDs, or campaign member keys) to persist on each
 * `MJ: Communication Logs`.`CorrelationData` row.
 */
export type PerRecipientCorrelationProvider =
  | ((record: CommunicationRecordData, recordId: string) => CommunicationJsonObject | undefined)
  | Record<string, CommunicationJsonObject>;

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
  /**
   * `MJ: Templates` ID for the message content, on the compliance pipeline (`Envelope`) only.
   * Each recipient's message is rendered from it at dispatch, with that recipient's full audience
   * record (as readable by `ContextUser`) as the template data; see `MessagePayload.TemplateID`.
   * A `Body` / `HTMLBody` in `Payload` replaces the matching part of the template. An unknown,
   * inactive or empty template throws {@link SendToAudienceInputError} before anything is sent.
   */
  TemplateID?: string;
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
  await assertAudienceTemplate(args);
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
  const isUuidPk = IsSingleUuidPrimaryKeyEntity(entityInfo);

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

  // 2b. Check principal eligibility BEFORE loading recipient rows, PreviewOnly output,
  //     resolveAndUpsertAudienceEndpoints (creating zero endpoints for ineligible principals),
  //     or classic SendMessages dispatch.
  if (entityInfo.ID) {
    const refs: PrincipalRecordRef[] = candidateIds.map((id) => ({
      EntityID: entityInfo.ID,
      RecordID: normalizeAudienceRecordId(id, isUuidPk),
    }));
    const eligibilityContext: PrincipalEligibilityContext = {
      ChannelID: args.Envelope?.ChannelID,
      SenderID: args.Envelope?.SenderID,
      PreferenceID: args.Envelope?.PreferenceID,
      MessageClass: args.Envelope?.MessageClass ?? args.Message?.MessageClass,
    };
    const eligibility = await EvaluatePrincipalEligibilityBatch(
      refs,
      eligibilityContext,
      args.ContextUser,
      md,
    );
    const entityErr = eligibility.EntityErrors.get(entityInfo.ID.toLowerCase());
    if (entityErr) {
      throw new PrincipalEligibilityCheckError(
        entityErr.Kind,
        `${FormatPrincipalEligibilityErrorDetail(entityErr)} for entity '${resolved.EntityName}'`,
        [entityInfo.ID],
      );
    }
    if (eligibility.Decisions.size > 0) {
      const eligibleIds: string[] = [];
      for (let i = 0; i < candidateIds.length; i++) {
        const rawId = candidateIds[i];
        const ref = refs[i];
        const dec = eligibility.Decisions.get(PrincipalRecordKey(ref, md));
        if (dec && !dec.Eligible) {
          skipped.push({
            RecordID: rawId,
            Reason: 'PRINCIPAL_INELIGIBLE',
            Message: dec.Detail ?? dec.ReasonCode ?? 'Principal is not eligible to receive communications',
          });
        } else {
          eligibleIds.push(rawId);
        }
      }
      candidateIds = eligibleIds;
    }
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
  // A templated send also loads the record fields its template references, and only those: each
  // row becomes the recipient's TemplateData, which is stored on the log of a deferred message.
  // It is read as ContextUser, so field-level security already limits it to what that user may see.
  const templateID = audienceTemplateID(args);
  const rendersTemplate = Boolean(templateID) && !args.PreviewOnly;
  const loadFields =
    rendersTemplate && templateID
      ? unique([...fields, ...(await findTemplateRecordFields(templateID, entityInfo.Fields.map((f) => f.Name), args))])
      : fields;
  const loadResult = await rv.RunView<CommunicationRecordData>(
    {
      EntityName: resolved.EntityName,
      ExtraFilter: `${pk} IN (${idList})`,
      Fields: loadFields,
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
    const recordId = normalizeAudienceRecordId(String(row[pk]), isUuidPk);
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

    // Omit column-projected `row` from Principal.RecordData so DefaultCommunicationPrincipal
    // loads configured Jurisdiction and PrincipalAttributes slots from the database instead of
    // treating the partial row projection as complete record data.
    complianceTargets.push({
      Principal: entityInfo.ID
        ? { EntityID: entityInfo.ID, RecordID: recordId }
        : undefined,
      Endpoint: { Address: toStr },
      ...(rendersTemplate ? { PayloadOverride: { TemplateData: row } } : {}),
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
    const resolvedTargets = await resolveAndUpsertAudienceEndpoints(
      complianceTargets,
      args.Envelope.ChannelID,
      entityInfo.ID,
      args.ContextUser,
      args.Provider,
    );
    const sendResult = await CommunicationEngine.Instance.Send(
      {
        Envelope: args.Envelope,
        Payload: audienceTemplateID(args) ? { ...args.Payload, TemplateID: audienceTemplateID(args) } : args.Payload,
        Recipients: resolvedTargets,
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
  row: CommunicationRecordData,
  recordId: string,
  isUuidPk: boolean,
): CommunicationJsonObject | undefined {
  if (!provider) {
    return undefined;
  }
  let raw: CommunicationJsonObject | undefined;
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

interface NormalizedAudienceAddress {
  NormalizedValue: string;
  ValueHash: string;
  Domain?: string;
}

/**
 * Batch-resolves and upserts missing `MJ: Communication Endpoints` rows (and
 * `MJ: Communication Endpoint Principals` links when `entityID` is present) for
 * compliance-pipeline `SendToAudience` targets before dispatching via `CommunicationEngine.Send`.
 */
async function resolveAndUpsertAudienceEndpoints(
  targets: RecipientSendTarget[],
  channelID: string,
  entityID: string | undefined,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
): Promise<RecipientSendTarget[]> {
  if (targets.length === 0) {
    return targets;
  }

  const writeProvider = provider ?? CommunicationEngineBase?.Instance?.ProviderToUse ?? Metadata.Provider;
  if (!writeProvider || typeof writeProvider.GetEntityObject !== 'function') {
    return targets;
  }

  const baseTypes = CommunicationEngineBase?.Instance?.BaseMessageTypes ?? [];
  const channelType = baseTypes.find((t) => UUIDsEqual(t.ID, channelID))?.Type;
  const normalizedByHash = new Map<string, NormalizedAudienceAddress>();
  const targetHashes = new Map<number, string>();

  for (let i = 0; i < targets.length; i++) {
    const rawAddress = targets[i].Endpoint?.Address;
    if (!rawAddress) continue;
    const norm = NormalizeEndpointAddress(rawAddress, channelType);
    if (!norm) continue;
    const hash = ComputeEndpointHash(norm.NormalizedValue);
    targetHashes.set(i, hash);
    if (!normalizedByHash.has(hash)) {
      normalizedByHash.set(hash, {
        NormalizedValue: norm.NormalizedValue,
        ValueHash: hash,
        Domain: norm.Domain,
      });
    }
  }

  if (normalizedByHash.size === 0) {
    return targets;
  }

  const rv = RunView.FromMetadataProvider(writeProvider);
  const writeUser = CommunicationEngineBase?.Instance?.ContextUser ?? contextUser;
  const endpointsByHash = await upsertAudienceEndpoints(
    channelID,
    normalizedByHash,
    rv,
    writeProvider,
    contextUser,
    writeUser,
  );

  if (entityID && endpointsByHash.size > 0) {
    await upsertAudienceEndpointPrincipals(
      targets,
      targetHashes,
      endpointsByHash,
      rv,
      writeProvider,
      contextUser,
      writeUser,
    );
  }

  return targets.map((target, index) => {
    const hash = targetHashes.get(index);
    const ep = hash ? endpointsByHash.get(hash) : undefined;
    if (!ep || !target.Endpoint?.Address) {
      return target;
    }
    return {
      ...target,
      Endpoint: {
        CommunicationEndpointID: ep.ID,
        Address: target.Endpoint.Address,
      },
    };
  });
}

async function upsertAudienceEndpoints(
  channelID: string,
  normalizedByHash: Map<string, NormalizedAudienceAddress>,
  rv: RunView,
  writeProvider: IMetadataProvider,
  contextUser: UserInfo,
  writeUser: UserInfo,
): Promise<Map<string, MJCommunicationEndpointEntity>> {
  const byHash = new Map<string, MJCommunicationEndpointEntity>();
  const hashes = Array.from(normalizedByHash.keys());

  for (let i = 0; i < hashes.length; i += ENDPOINT_UPSERT_BATCH_SIZE) {
    const batch = hashes.slice(i, i + ENDPOINT_UPSERT_BATCH_SIZE);
    const quoted = batch.map((h) => `'${EscapeSQLString(h)}'`).join(',');
    const res = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(channelID)}' AND ValueHash IN (${quoted})`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (res.Success && res.Results) {
      for (const ep of res.Results) {
        if (ep.ValueHash) {
          byHash.set(ep.ValueHash, ep);
        }
      }
    }
  }

  for (const [hash, addr] of normalizedByHash) {
    if (byHash.has(hash)) continue;
    const entity = await writeProvider.GetEntityObject<MJCommunicationEndpointEntity>(
      'MJ: Communication Endpoints',
      writeUser,
    );
    entity.BaseMessageTypeID = channelID;
    entity.NormalizedValue = addr.NormalizedValue;
    entity.ValueHash = hash;
    entity.Domain = addr.Domain ?? null;
    entity.Status = 'Active';
    entity.SoftBounceCount = 0;
    if (await entity.Save()) {
      byHash.set(hash, entity);
      continue;
    }

    // Re-read on duplicate-key race with a concurrent writer on (BaseMessageTypeID, ValueHash).
    const reread = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(channelID)}' AND ValueHash='${EscapeSQLString(hash)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      contextUser,
    );
    if (reread.Success && reread.Results.length > 0) {
      byHash.set(hash, reread.Results[0]);
    } else {
      LogError(
        `SendToAudience: failed to upsert Communication Endpoint: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }

  return byHash;
}

async function upsertAudienceEndpointPrincipals(
  targets: ReadonlyArray<RecipientSendTarget>,
  targetHashes: Map<number, string>,
  endpointsByHash: Map<string, MJCommunicationEndpointEntity>,
  rv: RunView,
  writeProvider: IMetadataProvider,
  contextUser: UserInfo,
  writeUser: UserInfo,
): Promise<void> {
  const endpointIds = Array.from(new UUIDSet(Array.from(endpointsByHash.values()).map((e) => e.ID)));
  if (endpointIds.length === 0) {
    return;
  }

  const existingLinks = new Map<string, MJCommunicationEndpointPrincipalEntity>();
  for (let i = 0; i < endpointIds.length; i += ENDPOINT_UPSERT_BATCH_SIZE) {
    const batch = endpointIds.slice(i, i + ENDPOINT_UPSERT_BATCH_SIZE);
    const quoted = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await rv.RunView<MJCommunicationEndpointPrincipalEntity>(
      {
        EntityName: 'MJ: Communication Endpoint Principals',
        ExtraFilter: `CommunicationEndpointID IN (${quoted})`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (res.Success && res.Results) {
      for (const link of res.Results) {
        existingLinks.set(
          `${NormalizeUUID(link.CommunicationEndpointID)}:${PrincipalRecordKey({ EntityID: link.EntityID, RecordID: link.RecordID }, writeProvider)}`,
          link,
        );
      }
    }
  }

  const now = new Date();
  for (let i = 0; i < targets.length; i++) {
    const principal = targets[i].Principal;
    const hash = targetHashes.get(i);
    if (!principal || !hash) continue;
    const ep = endpointsByHash.get(hash);
    if (!ep) continue;

    const canonicalRecordId = NormalizePrincipalRecordID(principal.EntityID, principal.RecordID, writeProvider);
    const linkKey = `${NormalizeUUID(ep.ID)}:${PrincipalRecordKey(principal, writeProvider)}`;
    const existing = existingLinks.get(linkKey);
    if (existing) {
      if (existing.LastSeenAt instanceof Date && now.getTime() - existing.LastSeenAt.getTime() >= LAST_SEEN_REFRESH_INTERVAL_MS) {
        existing.LastSeenAt = now;
        if (!(await existing.Save())) {
          LogError(
            `SendToAudience: failed to update LastSeenAt on endpoint-principal link ${existing.ID}: ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
      }
      continue;
    }

    const link = await writeProvider.GetEntityObject<MJCommunicationEndpointPrincipalEntity>(
      'MJ: Communication Endpoint Principals',
      writeUser,
    );
    link.CommunicationEndpointID = ep.ID;
    link.EntityID = principal.EntityID;
    link.RecordID = canonicalRecordId;
    link.FirstSeenAt = now;
    link.LastSeenAt = now;
    if (await link.Save()) {
      existingLinks.set(linkKey, link);
    }
  }
}
