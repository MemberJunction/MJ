import { randomUUID } from 'node:crypto';
import {
  type IMetadataProvider,
  LogError,
  Metadata,
  RunView,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationPrincipalPreferenceEntity,
} from '@memberjunction/core-entities';
import {
  BaseCommunicationConsentBridge,
  CommunicationEngineBase,
  type ConsentChangeEvent,
  type ExternalConsentBridgeDecision,
  type ExternalConsentEvalContext,
  type PrincipalRecordRef,
} from '@memberjunction/communication-types';
import { EscapeSQLString, MJGlobal, UUIDsEqual } from '@memberjunction/global';

/** Input parameters for {@link InitiateDoubleOptIn}. */
export interface InitiateDoubleOptInParams {
  /** Principal record requesting double opt-in. */
  Principal: PrincipalRecordRef;
  /** `MJ: Communication Preferences` ID being opted into. */
  PreferenceID: string;
  /** Optional `MJ: Communication Senders` ID scope; `null` / omitted means sender-global. */
  SenderID?: string | null;
  /** Where consent was requested; defaults to `'Signup Form'`. */
  ConsentSource?: MJCommunicationPrincipalPreferenceEntity['ConsentSource'];
  /** Exact consent wording presented to the recipient. */
  ConsentText?: string | null;
  /** Optional consent expiry timestamp. */
  ExpiresAt?: Date | null;
  /** Optional `MJ: Communication Logs` ID associated with this request. */
  CommunicationLogID?: string | null;
  /** Client IP address of the signup request. */
  IPAddress?: string | null;
  /** Client user agent of the signup request. */
  UserAgent?: string | null;
  /** Optional MJ User ID if initiated on behalf of the principal. */
  ChangedByUserID?: string | null;
  /** Timestamp override for deterministic testing; defaults to current UTC time. */
  ConsentAt?: Date;
  /** Base URL used to build `ConfirmationURL` (`<base>/comms/confirm/<token>`). */
  ConfirmationBaseURL?: string;
  /** Re-issue a pending token even if already double-opted in. */
  Force?: boolean;
  /** Originating consent bridge key for echo-loop prevention. */
  OriginBridgeKey?: string;
  /** Optional multi-provider metadata scope. */
  Provider?: IMetadataProvider;
}

/** Result returned by {@link InitiateDoubleOptIn}. */
export interface InitiateDoubleOptInResult {
  Success: boolean;
  PrincipalPreferenceID?: string;
  ConfirmationToken?: string;
  ConfirmationURL?: string;
  State?: MJCommunicationPrincipalPreferenceEntity['State'];
  AlreadyConfirmed?: boolean;
  AuditLogID?: string;
  NotifiedBridgeKeys?: string[];
  ErrorMessage?: string;
}

/** Input parameters for {@link RecordPublicConsent}. */
export interface RecordPublicConsentParams {
  /** Principal record expressing consent. */
  Principal: PrincipalRecordRef;
  /** `MJ: Communication Preferences` ID. */
  PreferenceID: string;
  /** Target consent state (`'Opted In'` or `'Opted Out'`). */
  State: 'Opted In' | 'Opted Out';
  /** Optional `MJ: Communication Senders` ID scope. */
  SenderID?: string | null;
  /** When `true` and `State === 'Opted In'`, delegates to {@link InitiateDoubleOptIn}. */
  RequireDoubleOptIn?: boolean;
  /** Opt-in method; defaults to `'Single'` for direct opt-ins. */
  OptInMethod?: MJCommunicationPrincipalPreferenceEntity['OptInMethod'];
  /** Confirmation timestamp when already confirmed via double opt-in. */
  ConfirmedAt?: Date | null;
  /** Consent capture source; defaults to `'Signup Form'`. */
  ConsentSource?: MJCommunicationPrincipalPreferenceEntity['ConsentSource'];
  /** Exact consent wording presented to the recipient. */
  ConsentText?: string | null;
  /** Optional consent expiry timestamp. */
  ExpiresAt?: Date | null;
  /** Associated `MJ: Communication Logs` ID, when applicable. */
  CommunicationLogID?: string | null;
  /** Client IP address. */
  IPAddress?: string | null;
  /** Client user agent. */
  UserAgent?: string | null;
  /** Consent timestamp; defaults to current UTC time. */
  ConsentAt?: Date;
  /** Base URL for confirmation links when `RequireDoubleOptIn` is `true`. */
  ConfirmationBaseURL?: string;
  /** Bypass recency guard and force overwrite even if an existing row has a newer timestamp. */
  Force?: boolean;
  /** Originating consent bridge key for echo-loop prevention. */
  OriginBridgeKey?: string;
  /** Optional multi-provider metadata scope. */
  Provider?: IMetadataProvider;
}

/** Result returned by {@link RecordPublicConsent}. */
export interface RecordPublicConsentResult {
  Success: boolean;
  PrincipalPreferenceID?: string;
  State?: MJCommunicationPrincipalPreferenceEntity['State'];
  ConfirmationToken?: string;
  ConfirmationURL?: string;
  AuditLogID?: string;
  SkippedAsStale?: boolean;
  NotifiedBridgeKeys?: string[];
  ErrorMessage?: string;
}

/** One historical consent record in {@link BulkImportConsentParams.Items}. */
export interface BulkConsentImportItem {
  Principal: PrincipalRecordRef;
  PreferenceID: string;
  SenderID?: string | null;
  State: MJCommunicationPrincipalPreferenceEntity['State'];
  ConsentAt: Date | string;
  OptInMethod?: MJCommunicationPrincipalPreferenceEntity['OptInMethod'];
  ConfirmedAt?: Date | string | null;
  ConsentSource?: MJCommunicationPrincipalPreferenceEntity['ConsentSource'];
  ConsentText?: string | null;
  ExpiresAt?: Date | string | null;
  IPAddress?: string | null;
  UserAgent?: string | null;
  OriginBridgeKey?: string;
}

/** Input parameters for {@link BulkImportConsent}. */
export interface BulkImportConsentParams {
  /** Historical consent records to ingest (sorted chronologically by `ConsentAt` ascending). */
  Items: BulkConsentImportItem[];
  /** When `true` (default), older historical entries still append an immutable audit row without regressing live state. */
  RecordAuditForOlderEntries?: boolean;
  /** When `true` (default), notifies registered consent bridges for final effective state changes. */
  NotifyBridges?: boolean;
  /** Optional multi-provider metadata scope. */
  Provider?: IMetadataProvider;
}

/** Result returned by {@link BulkImportConsent}. */
export interface BulkImportConsentResult {
  Success: boolean;
  TotalProcessed: number;
  ImportedCount: number;
  AuditEntriesCreated: number;
  SkippedStaleCount: number;
  ErrorCount: number;
  Errors: Array<{ Index: number; Message: string }>;
}

/** Options for {@link SyncExternalConsent}. */
export interface SyncExternalConsentOptions {
  /** Optional multi-provider metadata scope. */
  Provider?: IMetadataProvider;
}

/** Result returned by {@link SyncExternalConsent}. */
export interface SyncExternalConsentResult {
  Success: boolean;
  Applied: boolean;
  Reason?: 'StaleTimestamp' | 'NoChange' | 'MissingOriginBridgeKey' | 'MissingPreferenceID';
  PrincipalPreferenceID?: string;
  AuditLogID?: string;
  NotifiedBridgeKeys: string[];
  SkippedOriginBridgeKey?: string;
  BridgeErrors: Array<{ BridgeKey: string; Message: string }>;
  ErrorMessage?: string;
}

/** Summary of outbound bridge notifications performed by {@link NotifyConsentBridges}. */
export interface ConsentBridgeNotificationResult {
  NotifiedBridgeKeys: string[];
  SkippedOriginBridgeKey?: string;
  Errors: Array<{ BridgeKey: string; Message: string }>;
}

/**
 * Discovers all ClassFactory-registered {@link BaseCommunicationConsentBridge} subclasses,
 * deduplicated by normalized `BridgeKey` (highest priority wins per key), optionally filtered
 * to those whose {@link BaseCommunicationConsentBridge.AppliesToEntity} matches `(entityID, entityName)`.
 */
export function DiscoverConsentBridges(
  entityID?: string,
  entityName?: string,
): BaseCommunicationConsentBridge[] {
  const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
    BaseCommunicationConsentBridge,
  );
  if (!registrations || registrations.length === 0) {
    return [];
  }

  const seenRegKeys = new Set<string>();
  const seenBridgeKeys = new Set<string>();
  const bridges: BaseCommunicationConsentBridge[] = [];
  for (const reg of registrations) {
    const regKey = reg.Key?.trim();
    if (!regKey) continue;
    const normalizedRegKey = regKey.toLowerCase();
    if (seenRegKeys.has(normalizedRegKey)) continue;
    seenRegKeys.add(normalizedRegKey);

    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationConsentBridge>(
      BaseCommunicationConsentBridge,
      regKey,
    );
    if (!instance || instance.constructor === BaseCommunicationConsentBridge) {
      continue;
    }
    const bridgeKey = instance.BridgeKey?.trim();
    if (!bridgeKey) continue;
    const normalizedBridgeKey = bridgeKey.toLowerCase();
    if (seenBridgeKeys.has(normalizedBridgeKey)) continue;
    seenBridgeKeys.add(normalizedBridgeKey);
    if (entityID && !instance.AppliesToEntity(entityID, entityName)) {
      continue;
    }
    bridges.push(instance);
  }
  return bridges;
}

/**
 * Evaluates all applicable ClassFactory-registered consent bridges for a principal.
 * Fails closed (`State: 'Opted Out'`) if an applicable bridge throws an unexpected error.
 */
export async function EvaluateConsentBridges(
  ctx: ExternalConsentEvalContext,
  contextUser: UserInfo,
): Promise<ExternalConsentBridgeDecision[]> {
  const entityName = ctx.EntityName ?? resolveEntityName(ctx.Principal.EntityID, ctx.Provider);
  const bridges = DiscoverConsentBridges(ctx.Principal.EntityID, entityName);
  if (bridges.length === 0) {
    return [];
  }

  const evalCtx: ExternalConsentEvalContext = {
    ...ctx,
    EntityName: entityName,
  };
  const decisions: ExternalConsentBridgeDecision[] = [];
  for (const bridge of bridges) {
    try {
      const decision = await bridge.EvaluateExternalConsent(evalCtx, contextUser);
      decisions.push({ BridgeKey: bridge.BridgeKey, Decision: decision });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`ConsentBridge '${bridge.BridgeKey}' EvaluateExternalConsent threw: ${msg}`);
      decisions.push({
        BridgeKey: bridge.BridgeKey,
        Decision: {
          State: 'Opted Out',
          ConsentAt: ctx.Now,
          Reason: `Consent bridge '${bridge.BridgeKey}' evaluation error: ${msg}`,
          Source: bridge.BridgeKey,
        },
      });
    }
  }
  return decisions;
}

/**
 * Fans out a consent change event to all applicable ClassFactory-registered consent bridges,
 * strictly skipping the bridge whose `BridgeKey` matches `event.OriginBridgeKey` to prevent echo loops.
 */
export async function NotifyConsentBridges(
  event: ConsentChangeEvent,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
): Promise<ConsentBridgeNotificationResult> {
  const entityName = event.EntityName ?? resolveEntityName(event.Principal.EntityID, provider);
  const bridges = DiscoverConsentBridges(event.Principal.EntityID, entityName);
  const originKey = event.OriginBridgeKey?.trim().toLowerCase();
  const notified: string[] = [];
  const errors: Array<{ BridgeKey: string; Message: string }> = [];
  let skippedOrigin: string | undefined;

  const enrichedEvent: ConsentChangeEvent = {
    ...event,
    EntityName: entityName,
  };

  for (const bridge of bridges) {
    if (originKey && bridge.BridgeKey.trim().toLowerCase() === originKey) {
      skippedOrigin = bridge.BridgeKey;
      continue;
    }
    try {
      await bridge.OnConsentChanged(enrichedEvent, contextUser);
      notified.push(bridge.BridgeKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`ConsentBridge '${bridge.BridgeKey}' OnConsentChanged failed: ${msg}`);
      errors.push({ BridgeKey: bridge.BridgeKey, Message: msg });
    }
  }

  return {
    NotifiedBridgeKeys: notified,
    SkippedOriginBridgeKey: skippedOrigin,
    Errors: errors,
  };
}

/**
 * Initiates a double opt-in flow for a principal and preference:
 * persists a `Pending` `MJ: Communication Principal Preferences` row with `OptInMethod = 'Double'`
 * and a random UUIDv4 `ConfirmationToken`, appends an immutable `MJ: Communication Consent Audit Logs`
 * record, and notifies applicable consent bridges.
 */
export async function InitiateDoubleOptIn(
  params: InitiateDoubleOptInParams,
  contextUser: UserInfo,
): Promise<InitiateDoubleOptInResult> {
  const md = resolveProvider(params.Provider);
  const existing = await findPrincipalPreference(
    md,
    params.Principal.EntityID,
    params.Principal.RecordID,
    params.PreferenceID,
    params.SenderID ?? null,
    contextUser,
  );

  if (existing && existing.State === 'Opted In' && existing.OptInMethod === 'Double' && existing.ConfirmedAt && !params.Force) {
    return {
      Success: true,
      PrincipalPreferenceID: existing.ID,
      ConfirmationToken: existing.ConfirmationToken ?? undefined,
      State: existing.State,
      AlreadyConfirmed: true,
    };
  }

  const now = params.ConsentAt ?? new Date();
  const token = randomUUID();
  const source: MJCommunicationPrincipalPreferenceEntity['ConsentSource'] = params.ConsentSource ?? 'Signup Form';
  const prevValue = existing ? serializePreferenceAuditSnapshot(existing) : null;

  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = params.Principal.EntityID;
    pref.RecordID = params.Principal.RecordID;
    pref.CommunicationPreferenceID = params.PreferenceID;
    pref.CommunicationSenderID = params.SenderID ?? null;
  }
  pref.State = 'Pending';
  pref.OptInMethod = 'Double';
  pref.ConfirmedAt = null;
  pref.ConfirmationToken = token;
  pref.ConsentSource = source;
  pref.ConsentAt = now;
  pref.ConsentText = params.ConsentText ?? null;
  pref.ExpiresAt = params.ExpiresAt ?? null;
  pref.CommunicationLogID = params.CommunicationLogID ?? null;
  pref.IPAddress = params.IPAddress ?? null;
  pref.UserAgent = params.UserAgent ?? null;
  pref.ChangedByUserID = params.ChangedByUserID ?? null;

  if (!(await pref.Save())) {
    return {
      Success: false,
      ErrorMessage: pref.LatestResult?.CompleteMessage ?? 'Failed to save pending double opt-in preference',
    };
  }

  const audit = await appendPreferenceAuditLog(
    md,
    {
      PrincipalPreferenceID: pref.ID,
      Action: existing ? 'Updated' : 'Created',
      PreviousValue: prevValue,
      NewValue: JSON.stringify({
        State: 'Pending',
        OptInMethod: 'Double',
        HasConfirmationToken: true,
        ConsentSource: source,
        ConsentAt: now.toISOString(),
        ...(params.OriginBridgeKey ? { OriginBridgeKey: params.OriginBridgeKey } : {}),
      }),
      Source: source,
      CommunicationLogID: params.CommunicationLogID ?? null,
      IPAddress: params.IPAddress ?? null,
      UserAgent: params.UserAgent ?? null,
      ChangedByUserID: params.ChangedByUserID ?? null,
      ChangedAt: now,
    },
    contextUser,
  );

  const bridgeResult = await NotifyConsentBridges(
    {
      Principal: params.Principal,
      PreferenceID: params.PreferenceID,
      SenderID: params.SenderID ?? null,
      State: 'Pending',
      ConsentAt: now,
      Source: source,
      OptInMethod: 'Double',
      ConsentText: params.ConsentText ?? null,
      IPAddress: params.IPAddress ?? null,
      UserAgent: params.UserAgent ?? null,
      CommunicationLogID: params.CommunicationLogID ?? null,
      OriginBridgeKey: params.OriginBridgeKey,
    },
    contextUser,
    md,
  );

  const persistedToken = pref.ConfirmationToken ?? token;
  return {
    Success: true,
    PrincipalPreferenceID: pref.ID,
    ConfirmationToken: persistedToken,
    ConfirmationURL: buildConfirmationUrl(params.ConfirmationBaseURL, persistedToken),
    State: 'Pending',
    AuditLogID: audit.ID,
    NotifiedBridgeKeys: bridgeResult.NotifiedBridgeKeys,
  };
}

/**
 * Records a public self-service consent decision (`'Opted In'` or `'Opted Out'`), enforcing
 * timestamp recency, writing an immutable `MJ: Communication Consent Audit Logs` entry, and
 * notifying applicable ClassFactory-registered consent bridges.
 */
export async function RecordPublicConsent(
  params: RecordPublicConsentParams,
  contextUser: UserInfo,
): Promise<RecordPublicConsentResult> {
  if (params.RequireDoubleOptIn && params.State === 'Opted In') {
    const doi = await InitiateDoubleOptIn(
      {
        Principal: params.Principal,
        PreferenceID: params.PreferenceID,
        SenderID: params.SenderID,
        ConsentSource: params.ConsentSource,
        ConsentText: params.ConsentText,
        ExpiresAt: params.ExpiresAt,
        CommunicationLogID: params.CommunicationLogID,
        IPAddress: params.IPAddress,
        UserAgent: params.UserAgent,
        ConsentAt: params.ConsentAt,
        ConfirmationBaseURL: params.ConfirmationBaseURL,
        OriginBridgeKey: params.OriginBridgeKey,
        Provider: params.Provider,
      },
      contextUser,
    );
    return {
      Success: doi.Success,
      PrincipalPreferenceID: doi.PrincipalPreferenceID,
      State: doi.State,
      ConfirmationToken: doi.ConfirmationToken,
      ConfirmationURL: doi.ConfirmationURL,
      AuditLogID: doi.AuditLogID,
      NotifiedBridgeKeys: doi.NotifiedBridgeKeys,
      ErrorMessage: doi.ErrorMessage,
    };
  }

  const md = resolveProvider(params.Provider);
  const consentAt = params.ConsentAt ?? new Date();
  const source: MJCommunicationPrincipalPreferenceEntity['ConsentSource'] = params.ConsentSource ?? 'Signup Form';
  const existing = await findPrincipalPreference(
    md,
    params.Principal.EntityID,
    params.Principal.RecordID,
    params.PreferenceID,
    params.SenderID ?? null,
    contextUser,
  );

  if (existing && !params.Force && isStrictlyNewer(existing.ConsentAt, consentAt)) {
    return {
      Success: true,
      PrincipalPreferenceID: existing.ID,
      State: existing.State,
      SkippedAsStale: true,
      NotifiedBridgeKeys: [],
    };
  }

  const prevValue = existing ? serializePreferenceAuditSnapshot(existing) : null;
  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = params.Principal.EntityID;
    pref.RecordID = params.Principal.RecordID;
    pref.CommunicationPreferenceID = params.PreferenceID;
    pref.CommunicationSenderID = params.SenderID ?? null;
  }

  const optInMethod: MJCommunicationPrincipalPreferenceEntity['OptInMethod'] =
    params.State === 'Opted In' ? (params.OptInMethod ?? 'Single') : (existing?.OptInMethod ?? null);
  pref.State = params.State;
  pref.OptInMethod = optInMethod;
  pref.ConfirmedAt =
    params.State === 'Opted In'
      ? (params.ConfirmedAt ?? (optInMethod === 'Double' ? consentAt : null))
      : null;
  if (params.State === 'Opted Out') {
    pref.ConfirmationToken = null;
  }
  pref.ConsentSource = source;
  pref.ConsentAt = consentAt;
  pref.ConsentText = params.ConsentText ?? null;
  pref.ExpiresAt = params.ExpiresAt ?? null;
  pref.CommunicationLogID = params.CommunicationLogID ?? null;
  pref.IPAddress = params.IPAddress ?? null;
  pref.UserAgent = params.UserAgent ?? null;
  pref.ChangedByUserID = null;

  if (!(await pref.Save())) {
    return {
      Success: false,
      ErrorMessage: pref.LatestResult?.CompleteMessage ?? 'Failed to save public consent preference',
    };
  }

  const audit = await appendPreferenceAuditLog(
    md,
    {
      PrincipalPreferenceID: pref.ID,
      Action: existing ? 'Updated' : 'Created',
      PreviousValue: prevValue,
      NewValue: JSON.stringify({
        State: pref.State,
        OptInMethod: pref.OptInMethod,
        ConsentSource: source,
        ConsentAt: consentAt.toISOString(),
        ...(params.OriginBridgeKey ? { OriginBridgeKey: params.OriginBridgeKey } : {}),
      }),
      Source: source,
      CommunicationLogID: params.CommunicationLogID ?? null,
      IPAddress: params.IPAddress ?? null,
      UserAgent: params.UserAgent ?? null,
      ChangedByUserID: null,
      ChangedAt: consentAt,
    },
    contextUser,
  );

  const bridgeResult = await NotifyConsentBridges(
    {
      Principal: params.Principal,
      PreferenceID: params.PreferenceID,
      SenderID: params.SenderID ?? null,
      State: pref.State,
      ConsentAt: consentAt,
      Source: source,
      OptInMethod: pref.OptInMethod,
      ConsentText: params.ConsentText ?? null,
      ExpiresAt: params.ExpiresAt ?? null,
      IPAddress: params.IPAddress ?? null,
      UserAgent: params.UserAgent ?? null,
      CommunicationLogID: params.CommunicationLogID ?? null,
      OriginBridgeKey: params.OriginBridgeKey,
    },
    contextUser,
    md,
  );

  return {
    Success: true,
    PrincipalPreferenceID: pref.ID,
    State: pref.State,
    AuditLogID: audit.ID,
    NotifiedBridgeKeys: bridgeResult.NotifiedBridgeKeys,
  };
}

/**
 * Ingests historical consent records in ascending `ConsentAt` timestamp order into
 * `MJ: Communication Principal Preferences` and `MJ: Communication Consent Audit Logs`.
 * Enforces timestamp recency so older events never overwrite newer current preference state.
 */
export async function BulkImportConsent(
  params: BulkImportConsentParams,
  contextUser: UserInfo,
): Promise<BulkImportConsentResult> {
  const md = resolveProvider(params.Provider);
  const recordAuditForOlder = params.RecordAuditForOlderEntries !== false;
  const notifyBridges = params.NotifyBridges !== false;

  const parsed: Array<{ Index: number; Item: BulkConsentImportItem; ConsentAt: Date }> = [];
  const errors: Array<{ Index: number; Message: string }> = [];

  for (let i = 0; i < params.Items.length; i++) {
    const item = params.Items[i];
    const dt = parseDateValue(item.ConsentAt);
    if (!dt) {
      errors.push({ Index: i, Message: `Invalid ConsentAt value: ${String(item.ConsentAt)}` });
      continue;
    }
    parsed.push({ Index: i, Item: item, ConsentAt: dt });
  }

  // Chronological ascending replay so audit history preserves exact historical order.
  parsed.sort((a, b) => a.ConsentAt.getTime() - b.ConsentAt.getTime() || a.Index - b.Index);

  const prefCache = new Map<string, MJCommunicationPrincipalPreferenceEntity | null>();
  const finalEvents = new Map<string, ConsentChangeEvent>();
  let importedCount = 0;
  let auditEntriesCreated = 0;
  let skippedStaleCount = 0;

  for (const entry of parsed) {
    try {
      const outcome = await applyBulkImportEntry(
        md,
        entry.Item,
        entry.ConsentAt,
        prefCache,
        recordAuditForOlder,
        contextUser,
      );
      auditEntriesCreated += outcome.AuditCreated ? 1 : 0;
      if (outcome.AppliedLive) {
        importedCount++;
        finalEvents.set(outcome.CacheKey, outcome.ChangeEvent);
      } else {
        skippedStaleCount++;
      }
    } catch (err) {
      errors.push({
        Index: entry.Index,
        Message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (notifyBridges) {
    for (const event of finalEvents.values()) {
      await NotifyConsentBridges(event, contextUser, md);
    }
  }

  return {
    Success: errors.length === 0,
    TotalProcessed: params.Items.length,
    ImportedCount: importedCount,
    AuditEntriesCreated: auditEntriesCreated,
    SkippedStaleCount: skippedStaleCount,
    ErrorCount: errors.length,
    Errors: errors,
  };
}

/**
 * Synchronizes an external consent change pushed from a registered
 * {@link BaseCommunicationConsentBridge} into MemberJunction, enforcing timestamp recency
 * and echo-loop prevention (`OriginBridgeKey` is never re-notified).
 */
export async function SyncExternalConsent(
  event: ConsentChangeEvent,
  contextUser: UserInfo,
  options: SyncExternalConsentOptions = {},
): Promise<SyncExternalConsentResult> {
  const originBridgeKey = event.OriginBridgeKey?.trim();
  if (!originBridgeKey) {
    return {
      Success: false,
      Applied: false,
      Reason: 'MissingOriginBridgeKey',
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: 'SyncExternalConsent requires a non-empty OriginBridgeKey for loop prevention',
    };
  }
  if (!event.PreferenceID) {
    return {
      Success: false,
      Applied: false,
      Reason: 'MissingPreferenceID',
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: 'SyncExternalConsent requires PreferenceID',
    };
  }

  const md = resolveProvider(options.Provider);
  const existing = await findPrincipalPreference(
    md,
    event.Principal.EntityID,
    event.Principal.RecordID,
    event.PreferenceID,
    event.SenderID ?? null,
    contextUser,
  );

  if (existing && isStrictlyNewer(existing.ConsentAt, event.ConsentAt)) {
    return {
      Success: true,
      Applied: false,
      Reason: 'StaleTimestamp',
      PrincipalPreferenceID: existing.ID,
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
    };
  }

  if (
    existing &&
    existing.State === event.State &&
    existing.ConsentAt &&
    existing.ConsentAt.getTime() === event.ConsentAt.getTime()
  ) {
    return {
      Success: true,
      Applied: false,
      Reason: 'NoChange',
      PrincipalPreferenceID: existing.ID,
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
    };
  }

  const prefSource = mapAuditSourceToPreferenceSource(event.Source);
  const prevValue = existing ? serializePreferenceAuditSnapshot(existing) : null;
  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = event.Principal.EntityID;
    pref.RecordID = event.Principal.RecordID;
    pref.CommunicationPreferenceID = event.PreferenceID;
    pref.CommunicationSenderID = event.SenderID ?? null;
  }

  pref.State = event.State;
  pref.OptInMethod = event.OptInMethod ?? (event.State === 'Opted In' ? 'Single' : pref.OptInMethod ?? null);
  pref.ConfirmedAt = event.State === 'Opted In' && pref.OptInMethod === 'Double' ? event.ConsentAt : null;
  pref.ConsentSource = prefSource;
  pref.ConsentAt = event.ConsentAt;
  pref.ConsentText = event.ConsentText ?? pref.ConsentText ?? null;
  pref.ExpiresAt = event.ExpiresAt ?? null;
  pref.CommunicationLogID = event.CommunicationLogID ?? null;
  pref.IPAddress = event.IPAddress ?? null;
  pref.UserAgent = event.UserAgent ?? null;
  pref.ChangedByUserID = contextUser.ID ?? null;

  if (!(await pref.Save())) {
    return {
      Success: false,
      Applied: false,
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: pref.LatestResult?.CompleteMessage ?? 'Failed to save synced external consent',
    };
  }

  const audit = await appendPreferenceAuditLog(
    md,
    {
      PrincipalPreferenceID: pref.ID,
      Action: existing ? 'Updated' : 'Created',
      PreviousValue: prevValue,
      NewValue: JSON.stringify({
        State: pref.State,
        OptInMethod: pref.OptInMethod,
        ConsentSource: prefSource,
        ConsentAt: event.ConsentAt.toISOString(),
        OriginBridgeKey: originBridgeKey,
      }),
      Source: event.Source,
      CommunicationLogID: event.CommunicationLogID ?? null,
      IPAddress: event.IPAddress ?? null,
      UserAgent: event.UserAgent ?? null,
      ChangedByUserID: contextUser.ID ?? null,
      ChangedAt: event.ConsentAt,
    },
    contextUser,
  );

  const fanout = await NotifyConsentBridges(
    { ...event, OriginBridgeKey: originBridgeKey },
    contextUser,
    md,
  );

  return {
    Success: true,
    Applied: true,
    PrincipalPreferenceID: pref.ID,
    AuditLogID: audit.ID,
    NotifiedBridgeKeys: fanout.NotifiedBridgeKeys,
    SkippedOriginBridgeKey: fanout.SkippedOriginBridgeKey,
    BridgeErrors: fanout.Errors,
  };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function resolveProvider(provider?: IMetadataProvider): IMetadataProvider {
  const md = provider ?? CommunicationEngineBase.Instance.ProviderToUse ?? Metadata.Provider;
  if (!md) {
    throw new Error('Metadata provider is not initialized');
  }
  return md;
}

function resolveEntityName(entityID: string, provider?: IMetadataProvider): string | undefined {
  const md = provider ?? CommunicationEngineBase.Instance.ProviderToUse ?? Metadata.Provider;
  return md?.Entities?.find((e) => UUIDsEqual(e.ID, entityID))?.Name;
}

function preferenceCacheKey(
  entityID: string,
  recordID: string,
  preferenceID: string,
  senderID: string | null,
): string {
  return `${entityID.toLowerCase()}:${recordID}:${preferenceID.toLowerCase()}:${senderID ? senderID.toLowerCase() : 'null'}`;
}

async function findPrincipalPreference(
  md: IMetadataProvider,
  entityID: string,
  recordID: string,
  preferenceID: string,
  senderID: string | null,
  contextUser: UserInfo,
): Promise<MJCommunicationPrincipalPreferenceEntity | null> {
  const rv = RunView.FromMetadataProvider(md);
  const senderClause = senderID
    ? `CommunicationSenderID='${EscapeSQLString(senderID)}'`
    : 'CommunicationSenderID IS NULL';
  const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
    {
      EntityName: 'MJ: Communication Principal Preferences',
      ExtraFilter: `EntityID='${EscapeSQLString(entityID)}' AND RecordID='${EscapeSQLString(recordID)}' AND CommunicationPreferenceID='${EscapeSQLString(preferenceID)}' AND ${senderClause}`,
      MaxRows: 1,
      ResultType: 'entity_object',
    },
    contextUser,
  );
  if (!res.Success) {
    throw new Error(`Failed loading principal preference: ${res.ErrorMessage ?? 'RunView failed'}`);
  }
  return res.Results.length > 0 ? res.Results[0] : null;
}

async function applyBulkImportEntry(
  md: IMetadataProvider,
  item: BulkConsentImportItem,
  consentAt: Date,
  prefCache: Map<string, MJCommunicationPrincipalPreferenceEntity | null>,
  recordAuditForOlder: boolean,
  contextUser: UserInfo,
): Promise<{ CacheKey: string; AppliedLive: boolean; AuditCreated: boolean; ChangeEvent: ConsentChangeEvent }> {
  const senderID = item.SenderID ?? null;
  const key = preferenceCacheKey(item.Principal.EntityID, item.Principal.RecordID, item.PreferenceID, senderID);
  let existing = prefCache.get(key);
  if (existing === undefined) {
    existing = await findPrincipalPreference(
      md,
      item.Principal.EntityID,
      item.Principal.RecordID,
      item.PreferenceID,
      senderID,
      contextUser,
    );
    prefCache.set(key, existing);
  }

  const source: MJCommunicationPrincipalPreferenceEntity['ConsentSource'] = item.ConsentSource ?? 'Import';
  const confirmedAt = item.ConfirmedAt != null ? parseDateValue(item.ConfirmedAt) : null;
  const expiresAt = item.ExpiresAt != null ? parseDateValue(item.ExpiresAt) : null;

  const changeEvent: ConsentChangeEvent = {
    Principal: item.Principal,
    PreferenceID: item.PreferenceID,
    SenderID: senderID,
    State: item.State,
    ConsentAt: consentAt,
    Source: source,
    OptInMethod: item.OptInMethod ?? null,
    ConsentText: item.ConsentText ?? null,
    ExpiresAt: expiresAt,
    IPAddress: item.IPAddress ?? null,
    UserAgent: item.UserAgent ?? null,
    OriginBridgeKey: item.OriginBridgeKey,
  };

  if (existing && isStrictlyNewer(existing.ConsentAt, consentAt)) {
    let auditCreated = false;
    if (recordAuditForOlder) {
      await appendPreferenceAuditLog(
        md,
        {
          PrincipalPreferenceID: existing.ID,
          Action: 'Updated',
          PreviousValue: null,
          NewValue: JSON.stringify({
            State: item.State,
            ConsentSource: source,
            ConsentAt: consentAt.toISOString(),
            HistoricalImportOnly: true,
          }),
          Source: source,
          CommunicationLogID: null,
          IPAddress: item.IPAddress ?? null,
          UserAgent: item.UserAgent ?? null,
          ChangedByUserID: contextUser.ID ?? null,
          ChangedAt: consentAt,
        },
        contextUser,
      );
      auditCreated = true;
    }
    return { CacheKey: key, AppliedLive: false, AuditCreated: auditCreated, ChangeEvent: changeEvent };
  }

  const prevValue = existing ? serializePreferenceAuditSnapshot(existing) : null;
  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = item.Principal.EntityID;
    pref.RecordID = item.Principal.RecordID;
    pref.CommunicationPreferenceID = item.PreferenceID;
    pref.CommunicationSenderID = senderID;
  }

  pref.State = item.State;
  pref.OptInMethod = item.OptInMethod ?? (item.State === 'Opted In' ? 'Single' : pref.OptInMethod ?? null);
  pref.ConfirmedAt = confirmedAt;
  pref.ConsentSource = source;
  pref.ConsentAt = consentAt;
  pref.ConsentText = item.ConsentText ?? null;
  pref.ExpiresAt = expiresAt;
  pref.IPAddress = item.IPAddress ?? null;
  pref.UserAgent = item.UserAgent ?? null;
  pref.ChangedByUserID = contextUser.ID ?? null;

  if (!(await pref.Save())) {
    throw new Error(pref.LatestResult?.CompleteMessage ?? 'Failed to save imported consent preference');
  }
  prefCache.set(key, pref);

  await appendPreferenceAuditLog(
    md,
    {
      PrincipalPreferenceID: pref.ID,
      Action: existing ? 'Updated' : 'Created',
      PreviousValue: prevValue,
      NewValue: JSON.stringify({
        State: pref.State,
        OptInMethod: pref.OptInMethod,
        ConsentSource: source,
        ConsentAt: consentAt.toISOString(),
      }),
      Source: source,
      CommunicationLogID: null,
      IPAddress: item.IPAddress ?? null,
      UserAgent: item.UserAgent ?? null,
      ChangedByUserID: contextUser.ID ?? null,
      ChangedAt: consentAt,
    },
    contextUser,
  );

  return { CacheKey: key, AppliedLive: true, AuditCreated: true, ChangeEvent: changeEvent };
}

interface AppendAuditInput {
  PrincipalPreferenceID: string;
  Action: MJCommunicationConsentAuditLogEntity['Action'];
  PreviousValue: string | null;
  NewValue: string;
  Source: MJCommunicationConsentAuditLogEntity['Source'];
  CommunicationLogID: string | null;
  IPAddress: string | null;
  UserAgent: string | null;
  ChangedByUserID: string | null;
  ChangedAt: Date;
}

async function appendPreferenceAuditLog(
  md: IMetadataProvider,
  input: AppendAuditInput,
  contextUser: UserInfo,
): Promise<MJCommunicationConsentAuditLogEntity> {
  const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>(
    'MJ: Communication Consent Audit Logs',
    contextUser,
  );
  audit.CommunicationSuppressionID = null;
  audit.CommunicationPrincipalPreferenceID = input.PrincipalPreferenceID;
  audit.Action = input.Action;
  audit.PreviousValue = input.PreviousValue;
  audit.NewValue = input.NewValue;
  audit.Source = input.Source;
  audit.CommunicationLogID = input.CommunicationLogID;
  audit.IPAddress = input.IPAddress;
  audit.UserAgent = input.UserAgent;
  audit.ChangedByUserID = input.ChangedByUserID;
  audit.ChangedAt = input.ChangedAt;

  if (!(await audit.Save())) {
    throw new Error(
      `Failed to save Communication Consent Audit Log: ${audit.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }
  return audit;
}

function serializePreferenceAuditSnapshot(pref: MJCommunicationPrincipalPreferenceEntity): string {
  return JSON.stringify({
    State: pref.State,
    OptInMethod: pref.OptInMethod,
    ConsentSource: pref.ConsentSource,
    ConsentAt: pref.ConsentAt instanceof Date ? pref.ConsentAt.toISOString() : pref.ConsentAt,
    ConfirmedAt: pref.ConfirmedAt instanceof Date ? pref.ConfirmedAt.toISOString() : pref.ConfirmedAt,
  });
}

function buildConfirmationUrl(baseUrl: string | undefined, token: string): string | undefined {
  if (!baseUrl || !baseUrl.trim()) {
    return undefined;
  }
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  const prefix = trimmed.toLowerCase().endsWith('/comms') ? trimmed : `${trimmed}/comms`;
  return `${prefix}/confirm/${token}`;
}

function isStrictlyNewer(existingAt: Date | null | undefined, candidateAt: Date): boolean {
  if (!existingAt) return false;
  const existingMs = existingAt instanceof Date ? existingAt.getTime() : Date.parse(String(existingAt));
  return Number.isFinite(existingMs) && existingMs > candidateAt.getTime();
}

function parseDateValue(value: Date | string): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function mapAuditSourceToPreferenceSource(
  source: MJCommunicationConsentAuditLogEntity['Source'],
): MJCommunicationPrincipalPreferenceEntity['ConsentSource'] {
  if (source === 'Policy' || source === 'System') {
    return 'API';
  }
  return source;
}
