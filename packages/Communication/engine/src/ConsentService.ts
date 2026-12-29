import { randomUUID } from 'node:crypto';
import {
  type IEntityDataProvider,
  type IMetadataProvider,
  LogError,
  Metadata,
  RunInEntityTransaction,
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
  type ExternalConsentDecision,
  type ExternalConsentEvalContext,
  type PrincipalRecordRef,
} from '@memberjunction/communication-types';
import { EscapeSQLString, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
  BuildPrincipalRecordIdSqlFilter,
  NormalizePrincipalRecordID,
  PrincipalRecordKey,
} from './DefaultCommunicationPrincipal';

/** Default concurrency ceiling for batched external consent bridge evaluations per send. */
const DEFAULT_BRIDGE_EVAL_CONCURRENCY = 10; // bounds concurrent external bridge I/O per send without serializing recipient-by-recipient

/** Default per-bridge evaluation timeout in milliseconds so a hung consent bridge cannot stall sends. */
export const DEFAULT_BRIDGE_EVAL_TIMEOUT_MS = 5_000; // 5s fail-closed fallback timeout per EvaluateExternalConsent call when TimeoutMs is unset

/** Default per-bridge notification timeout in milliseconds so a hung consent bridge cannot stall consent writers. */
export const DEFAULT_BRIDGE_NOTIFY_TIMEOUT_MS = 5_000; // 5s fallback timeout per OnConsentChanged call when timeoutMs is unset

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
  SkippedAsStale?: boolean;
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
  Reason?:
    | 'StaleTimestamp'
    | 'NoChange'
    | 'MissingOriginBridgeKey'
    | 'MissingPreferenceID'
    | 'InvalidConsentAt'
    | 'InvalidOptInMethod';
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

/** Result of discovering consent bridges for an entity, capturing any `AppliesToEntity` failures. */
export interface ConsentBridgeDiscoveryResult {
  Bridges: BaseCommunicationConsentBridge[];
  Errors: Array<{ BridgeKey: string; Message: string }>;
}

/**
 * Per-send / per-batch cache that instantiates registered `BaseCommunicationConsentBridge`
 * classes from `ClassFactory` once and caches per-entity `AppliesToEntity` filtering results
 * (including any errors thrown by `AppliesToEntity`) across recipients.
 */
export class ConsentBridgeDiscoveryCache {
  private readonly allBridges: BaseCommunicationConsentBridge[];
  private readonly instantiationErrors: Array<{ BridgeKey: string; Message: string }>;
  private readonly byEntity = new Map<string, ConsentBridgeDiscoveryResult>();

  constructor() {
    const instantiated = instantiateAllConsentBridgesSafe();
    this.allBridges = instantiated.Bridges;
    this.instantiationErrors = instantiated.Errors;
  }

  /** Returns applicable bridges and any instantiation or `AppliesToEntity` errors for `(entityID, entityName)`, cached per entity. */
  public GetForEntity(entityID: string, entityName?: string): ConsentBridgeDiscoveryResult {
    const cacheKey = entityID.trim().toLowerCase();
    const cached = this.byEntity.get(cacheKey);
    if (cached) {
      return cached;
    }
    const resolved = filterBridgesForEntitySafe(
      this.allBridges,
      entityID,
      entityName,
      this.instantiationErrors,
    );
    this.byEntity.set(cacheKey, resolved);
    return resolved;
  }
}

/** Options for {@link EvaluateConsentBridgesBatch}. */
export interface EvaluateConsentBridgesBatchOptions {
  /** Optional pre-created discovery cache shared across the send call. */
  DiscoveryCache?: ConsentBridgeDiscoveryCache;
  /** Maximum concurrent bridge evaluations across principals; defaults to 10. */
  Concurrency?: number;
  /** Per-bridge evaluation timeout in milliseconds; defaults to {@link DEFAULT_BRIDGE_EVAL_TIMEOUT_MS}. */
  TimeoutMs?: number;
}

/**
 * Discovers all ClassFactory-registered {@link BaseCommunicationConsentBridge} subclasses,
 * deduplicated by normalized `BridgeKey` (highest priority wins per key), optionally filtered
 * to those whose {@link BaseCommunicationConsentBridge.AppliesToEntity} matches `(entityID, entityName)`.
 * Any exception thrown by `AppliesToEntity` is caught and logged so discovery never aborts callers.
 */
export function DiscoverConsentBridges(
  entityID?: string,
  entityName?: string,
): BaseCommunicationConsentBridge[] {
  const instantiated = instantiateAllConsentBridgesSafe();
  if (!entityID) {
    return instantiated.Bridges;
  }
  return filterBridgesForEntitySafe(instantiated.Bridges, entityID, entityName, instantiated.Errors).Bridges;
}

/**
 * Evaluates all applicable ClassFactory-registered consent bridges for a principal.
 * Fails closed (`State: 'Opted Out'`) if an applicable bridge throws during instantiation,
 * `BridgeKey` access, `AppliesToEntity`, or `EvaluateExternalConsent`, or exceeds `timeoutMs`.
 */
export async function EvaluateConsentBridges(
  ctx: ExternalConsentEvalContext,
  contextUser: UserInfo,
  discoveryCache?: ConsentBridgeDiscoveryCache,
  timeoutMs: number = DEFAULT_BRIDGE_EVAL_TIMEOUT_MS,
): Promise<ExternalConsentBridgeDecision[]> {
  const entityName = ctx.EntityName ?? resolveEntityName(ctx.Principal.EntityID, ctx.Provider);
  let discovery: ConsentBridgeDiscoveryResult;
  if (discoveryCache) {
    discovery = discoveryCache.GetForEntity(ctx.Principal.EntityID, entityName);
  } else {
    const instantiated = instantiateAllConsentBridgesSafe();
    discovery = filterBridgesForEntitySafe(
      instantiated.Bridges,
      ctx.Principal.EntityID,
      entityName,
      instantiated.Errors,
    );
  }

  const decisions: ExternalConsentBridgeDecision[] = [];
  for (const err of discovery.Errors) {
    decisions.push({
      BridgeKey: err.BridgeKey,
      Principal: ctx.Principal,
      Decision: {
        State: 'Opted Out',
        ConsentAt: ctx.Now,
        Reason: `Consent bridge '${err.BridgeKey}' discovery error: ${err.Message}`,
        Source: err.BridgeKey,
      },
    });
  }

  if (discovery.Bridges.length === 0) {
    return decisions;
  }

  const evalCtx: ExternalConsentEvalContext = {
    ...ctx,
    EntityName: entityName,
  };
  const bridgeOutcomes = await Promise.all(
    discovery.Bridges.map(async (bridge): Promise<ExternalConsentBridgeDecision> => {
      try {
        const decision = await evaluateBridgeWithTimeout(bridge, evalCtx, contextUser, timeoutMs);
        return { BridgeKey: bridge.BridgeKey, Principal: ctx.Principal, Decision: decision };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`ConsentBridge '${bridge.BridgeKey}' EvaluateExternalConsent threw: ${msg}`);
        return {
          BridgeKey: bridge.BridgeKey,
          Principal: ctx.Principal,
          Decision: {
            State: 'Opted Out',
            ConsentAt: ctx.Now,
            Reason: `Consent bridge '${bridge.BridgeKey}' evaluation error: ${msg}`,
            Source: bridge.BridgeKey,
          },
        };
      }
    }),
  );
  decisions.push(...bridgeOutcomes);
  return decisions;
}

/**
 * Evaluates external consent bridges for a batch of principals concurrently with a bounded worker
 * pool, discovering and caching bridges once per entity via {@link ConsentBridgeDiscoveryCache}.
 * Returns a map keyed by {@link PrincipalRecordKey}.
 */
export async function EvaluateConsentBridgesBatch(
  contexts: ReadonlyArray<ExternalConsentEvalContext>,
  contextUser: UserInfo,
  options: EvaluateConsentBridgesBatchOptions = {},
): Promise<Map<string, ExternalConsentBridgeDecision[]>> {
  const results = new Map<string, ExternalConsentBridgeDecision[]>();
  if (contexts.length === 0) {
    return results;
  }
  const cache = options.DiscoveryCache ?? new ConsentBridgeDiscoveryCache();
  const concurrency = Math.max(1, options.Concurrency ?? DEFAULT_BRIDGE_EVAL_CONCURRENCY);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (nextIndex < contexts.length) {
      const idx = nextIndex++;
      const ctx = contexts[idx];
      const key = PrincipalRecordKey(ctx.Principal, ctx.Provider);
      const decisions = await EvaluateConsentBridges(ctx, contextUser, cache, options.TimeoutMs);
      results.set(key, decisions);
    }
  };

  const workerCount = Math.min(concurrency, contexts.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * Fans out a consent change event concurrently to all applicable ClassFactory-registered consent
 * bridges, strictly skipping the bridge whose `BridgeKey` matches `event.OriginBridgeKey` to
 * prevent echo loops. Each `OnConsentChanged` call is guarded by a per-bridge timeout (`timeoutMs`);
 * any error or timeout is logged and recorded in `Errors` without blocking sibling bridges.
 */
export async function NotifyConsentBridges(
  event: ConsentChangeEvent,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
  timeoutMs: number = DEFAULT_BRIDGE_NOTIFY_TIMEOUT_MS,
  discoveryCache?: ConsentBridgeDiscoveryCache,
): Promise<ConsentBridgeNotificationResult> {
  const entityName = event.EntityName ?? resolveEntityName(event.Principal.EntityID, provider);
  let discovery: ConsentBridgeDiscoveryResult;
  if (discoveryCache) {
    discovery = discoveryCache.GetForEntity(event.Principal.EntityID, entityName);
  } else {
    const instantiated = instantiateAllConsentBridgesSafe();
    discovery = filterBridgesForEntitySafe(
      instantiated.Bridges,
      event.Principal.EntityID,
      entityName,
      instantiated.Errors,
    );
  }
  const originKey = event.OriginBridgeKey?.trim().toLowerCase();
  const notified: string[] = [];
  const errors: Array<{ BridgeKey: string; Message: string }> = [];
  let skippedOrigin: string | undefined;

  for (const err of discovery.Errors) {
    if (originKey && err.BridgeKey.trim().toLowerCase() === originKey) {
      skippedOrigin = err.BridgeKey;
      continue;
    }
    errors.push(err);
  }

  const enrichedEvent: ConsentChangeEvent = {
    ...event,
    EntityName: entityName,
  };

  const targetBridges: BaseCommunicationConsentBridge[] = [];
  for (const bridge of discovery.Bridges) {
    if (originKey && bridge.BridgeKey.trim().toLowerCase() === originKey) {
      skippedOrigin = bridge.BridgeKey;
      continue;
    }
    targetBridges.push(bridge);
  }

  const outcomes = await Promise.all(
    targetBridges.map(async (bridge): Promise<{ BridgeKey: string; Error?: string }> => {
      try {
        await notifyBridgeWithTimeout(bridge, enrichedEvent, contextUser, timeoutMs);
        return { BridgeKey: bridge.BridgeKey };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`ConsentBridge '${bridge.BridgeKey}' OnConsentChanged failed: ${msg}`);
        return { BridgeKey: bridge.BridgeKey, Error: msg };
      }
    }),
  );

  for (const outcome of outcomes) {
    if (outcome.Error !== undefined) {
      errors.push({ BridgeKey: outcome.BridgeKey, Message: outcome.Error });
    } else {
      notified.push(outcome.BridgeKey);
    }
  }

  return {
    NotifiedBridgeKeys: notified,
    SkippedOriginBridgeKey: skippedOrigin,
    Errors: errors,
  };
}

/**
 * Fans out a batch of consent change events across all applicable ClassFactory-registered consent
 * bridges. Discovers bridges once via {@link ConsentBridgeDiscoveryCache}, batches events per
 * bridge so distinct bridges run concurrently while each bridge receives its events in order,
 * enforces `OriginBridgeKey` loop prevention, and guards every `OnConsentChanged` call with a
 * per-bridge timeout (`timeoutMs`).
 */
export async function NotifyConsentBridgesBatch(
  events: ReadonlyArray<ConsentChangeEvent>,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
  timeoutMs: number = DEFAULT_BRIDGE_NOTIFY_TIMEOUT_MS,
): Promise<ConsentBridgeNotificationResult> {
  if (events.length === 0) {
    return { NotifiedBridgeKeys: [], Errors: [] };
  }

  const discoveryCache = new ConsentBridgeDiscoveryCache();
  const perBridge = new Map<
    string,
    { Bridge: BaseCommunicationConsentBridge; Events: ConsentChangeEvent[] }
  >();
  const errors: Array<{ BridgeKey: string; Message: string }> = [];
  const recordedDiscoveryErrors = new Set<string>();
  let skippedOrigin: string | undefined;

  for (const event of events) {
    const entityName = event.EntityName ?? resolveEntityName(event.Principal.EntityID, provider);
    const discovery = discoveryCache.GetForEntity(event.Principal.EntityID, entityName);
    const originKey = event.OriginBridgeKey?.trim().toLowerCase();

    for (const err of discovery.Errors) {
      if (originKey && err.BridgeKey.trim().toLowerCase() === originKey) {
        skippedOrigin = err.BridgeKey;
        continue;
      }
      const errDedupKey = `${err.BridgeKey.toLowerCase()}::${err.Message}`;
      if (!recordedDiscoveryErrors.has(errDedupKey)) {
        recordedDiscoveryErrors.add(errDedupKey);
        errors.push(err);
      }
    }

    const enrichedEvent: ConsentChangeEvent = { ...event, EntityName: entityName };
    for (const bridge of discovery.Bridges) {
      if (originKey && bridge.BridgeKey.trim().toLowerCase() === originKey) {
        skippedOrigin = bridge.BridgeKey;
        continue;
      }
      const key = bridge.BridgeKey.trim().toLowerCase();
      let entry = perBridge.get(key);
      if (!entry) {
        entry = { Bridge: bridge, Events: [] };
        perBridge.set(key, entry);
      }
      entry.Events.push(enrichedEvent);
    }
  }

  const notifiedSet = new Set<string>();
  await Promise.all(
    Array.from(perBridge.values()).map(async ({ Bridge, Events }) => {
      for (const ev of Events) {
        try {
          await notifyBridgeWithTimeout(Bridge, ev, contextUser, timeoutMs);
          notifiedSet.add(Bridge.BridgeKey);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          LogError(`ConsentBridge '${Bridge.BridgeKey}' OnConsentChanged failed: ${msg}`);
          errors.push({ BridgeKey: Bridge.BridgeKey, Message: msg });
        }
      }
    }),
  );

  return {
    NotifiedBridgeKeys: Array.from(notifiedSet),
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
  const now = params.ConsentAt !== undefined ? parseDateValue(params.ConsentAt) : new Date();
  if (!now) {
    return {
      Success: false,
      ErrorMessage: `Invalid ConsentAt date: ${String(params.ConsentAt)}`,
    };
  }
  if (params.ExpiresAt !== undefined && params.ExpiresAt !== null && !parseDateValue(params.ExpiresAt)) {
    return {
      Success: false,
      ErrorMessage: `Invalid ExpiresAt date: ${String(params.ExpiresAt)}`,
    };
  }

  const md = resolveProvider(params.Provider);
  const canonicalRecordId = NormalizePrincipalRecordID(
    params.Principal.EntityID,
    params.Principal.RecordID,
    md,
  );
  const canonicalPrincipal: PrincipalRecordRef = {
    ...params.Principal,
    RecordID: canonicalRecordId,
  };
  const existing = await findPrincipalPreference(
    md,
    canonicalPrincipal.EntityID,
    canonicalRecordId,
    params.PreferenceID,
    params.SenderID ?? null,
    contextUser,
  );

  if (existing && !params.Force) {
    if (existing.State === 'Opted In') {
      return {
        Success: true,
        PrincipalPreferenceID: existing.ID,
        ConfirmationToken: existing.ConfirmationToken ?? undefined,
        State: existing.State,
        AlreadyConfirmed: true,
        NotifiedBridgeKeys: [],
      };
    }
    const existingEffectiveAt = effectivePreferenceTimestamp(existing);
    if (isStrictlyNewer(existingEffectiveAt, now)) {
      return {
        Success: true,
        PrincipalPreferenceID: existing.ID,
        ConfirmationToken: existing.ConfirmationToken ?? undefined,
        State: existing.State,
        SkippedAsStale: true,
        NotifiedBridgeKeys: [],
      };
    }
  }

  const token = randomUUID();
  const source: MJCommunicationPrincipalPreferenceEntity['ConsentSource'] = params.ConsentSource ?? 'Signup Form';
  const prevValue = existing ? serializePreferenceAuditSnapshot(existing) : null;
  const priorSnapshot = existing ? capturePreferenceSnapshot(existing) : null;

  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = canonicalPrincipal.EntityID;
    pref.RecordID = canonicalRecordId;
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

  const saved = await savePreferenceWithAudit(
    md,
    pref,
    Boolean(existing),
    priorSnapshot,
    (preferenceId) => ({
      PrincipalPreferenceID: preferenceId,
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
    }),
    contextUser,
  );
  if (!saved.Success || !saved.Audit) {
    return {
      Success: false,
      ErrorMessage: saved.ErrorMessage ?? 'Failed to save consent preference',
    };
  }

  const bridgeResult = await NotifyConsentBridges(
    {
      Principal: canonicalPrincipal,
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
    AuditLogID: saved.Audit.ID,
    NotifiedBridgeKeys: bridgeResult.NotifiedBridgeKeys,
  };
}

/**
 * Records a public self-service consent decision (`'Opted In'` or `'Opted Out'`), enforcing
 * timestamp recency for opt-ins while always honoring public opt-outs, writing an immutable
 * `MJ: Communication Consent Audit Logs` entry atomically with the preference save, and
 * notifying applicable ClassFactory-registered consent bridges.
 */
export async function RecordPublicConsent(
  params: RecordPublicConsentParams,
  contextUser: UserInfo,
): Promise<RecordPublicConsentResult> {
  const consentAt = params.ConsentAt !== undefined ? parseDateValue(params.ConsentAt) : new Date();
  if (!consentAt) {
    return {
      Success: false,
      ErrorMessage: `Invalid ConsentAt date: ${String(params.ConsentAt)}`,
    };
  }
  if (params.ConfirmedAt !== undefined && params.ConfirmedAt !== null && !parseDateValue(params.ConfirmedAt)) {
    return {
      Success: false,
      ErrorMessage: `Invalid ConfirmedAt date: ${String(params.ConfirmedAt)}`,
    };
  }
  if (params.ExpiresAt !== undefined && params.ExpiresAt !== null && !parseDateValue(params.ExpiresAt)) {
    return {
      Success: false,
      ErrorMessage: `Invalid ExpiresAt date: ${String(params.ExpiresAt)}`,
    };
  }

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
        ConsentAt: consentAt,
        ConfirmationBaseURL: params.ConfirmationBaseURL,
        Force: params.Force,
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
      SkippedAsStale: doi.SkippedAsStale,
      NotifiedBridgeKeys: doi.NotifiedBridgeKeys,
      ErrorMessage: doi.ErrorMessage,
    };
  }

  const md = resolveProvider(params.Provider);
  const canonicalRecordId = NormalizePrincipalRecordID(
    params.Principal.EntityID,
    params.Principal.RecordID,
    md,
  );
  const canonicalPrincipal: PrincipalRecordRef = {
    ...params.Principal,
    RecordID: canonicalRecordId,
  };
  const source: MJCommunicationPrincipalPreferenceEntity['ConsentSource'] = params.ConsentSource ?? 'Signup Form';
  const existing = await findPrincipalPreference(
    md,
    canonicalPrincipal.EntityID,
    canonicalRecordId,
    params.PreferenceID,
    params.SenderID ?? null,
    contextUser,
  );

  // Public self-service opt-outs are ALWAYS applied so clock skew or earlier future-dated rows
  // can never silently drop a recipient's unsubscribe request.
  const existingEffectiveAt = effectivePreferenceTimestamp(existing);
  const isStaleExisting = Boolean(existing && isStrictlyNewer(existingEffectiveAt, consentAt));
  if (params.State !== 'Opted Out' && isStaleExisting && !params.Force) {
    return {
      Success: true,
      PrincipalPreferenceID: existing!.ID,
      State: existing!.State,
      SkippedAsStale: true,
      NotifiedBridgeKeys: [],
    };
  }

  const effectiveConsentAt =
    params.State === 'Opted Out' && isStaleExisting && existingEffectiveAt
      ? new Date(existingEffectiveAt.getTime())
      : consentAt;
  const clampedOptOut = effectiveConsentAt.getTime() !== consentAt.getTime();

  const prevValue = existing ? serializePreferenceAuditSnapshot(existing) : null;
  const priorSnapshot = existing ? capturePreferenceSnapshot(existing) : null;
  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = canonicalPrincipal.EntityID;
    pref.RecordID = canonicalRecordId;
    pref.CommunicationPreferenceID = params.PreferenceID;
    pref.CommunicationSenderID = params.SenderID ?? null;
  }

  const optInMethod: MJCommunicationPrincipalPreferenceEntity['OptInMethod'] =
    params.State === 'Opted In' ? (params.OptInMethod ?? 'Single') : (existing?.OptInMethod ?? null);
  pref.State = params.State;
  pref.OptInMethod = optInMethod;
  pref.ConfirmedAt =
    params.State === 'Opted In'
      ? (params.ConfirmedAt ?? (optInMethod === 'Double' ? effectiveConsentAt : null))
      : null;
  pref.ConfirmationToken = null;
  pref.ConsentSource = source;
  pref.ConsentAt = effectiveConsentAt;
  pref.ConsentText = params.ConsentText ?? null;
  pref.ExpiresAt = params.ExpiresAt ?? null;
  pref.CommunicationLogID = params.CommunicationLogID ?? null;
  pref.IPAddress = params.IPAddress ?? null;
  pref.UserAgent = params.UserAgent ?? null;
  pref.ChangedByUserID = null;

  const saved = await savePreferenceWithAudit(
    md,
    pref,
    Boolean(existing),
    priorSnapshot,
    (preferenceId) => ({
      PrincipalPreferenceID: preferenceId,
      Action: existing ? 'Updated' : 'Created',
      PreviousValue: prevValue,
      NewValue: JSON.stringify({
        State: pref.State,
        OptInMethod: pref.OptInMethod,
        ConsentSource: source,
        ConsentAt: effectiveConsentAt.toISOString(),
        ...(clampedOptOut ? { RequestedConsentAt: consentAt.toISOString() } : {}),
        ...(params.OriginBridgeKey ? { OriginBridgeKey: params.OriginBridgeKey } : {}),
      }),
      Source: source,
      CommunicationLogID: params.CommunicationLogID ?? null,
      IPAddress: params.IPAddress ?? null,
      UserAgent: params.UserAgent ?? null,
      ChangedByUserID: null,
      ChangedAt: effectiveConsentAt,
    }),
    contextUser,
  );
  if (!saved.Success || !saved.Audit) {
    return {
      Success: false,
      ErrorMessage: saved.ErrorMessage ?? 'Failed to save consent preference',
    };
  }

  const bridgeResult = await NotifyConsentBridges(
    {
      Principal: canonicalPrincipal,
      PreferenceID: params.PreferenceID,
      SenderID: params.SenderID ?? null,
      State: pref.State,
      ConsentAt: effectiveConsentAt,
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
    AuditLogID: saved.Audit.ID,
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
    if (item.State === 'Pending' && item.OptInMethod === 'Single') {
      errors.push({
        Index: i,
        Message: "Invalid OptInMethod 'Single' for State 'Pending'; Pending requires OptInMethod='Double'",
      });
      continue;
    }
    if (item.ConfirmedAt != null && !parseDateValue(item.ConfirmedAt)) {
      errors.push({ Index: i, Message: `Invalid ConfirmedAt value: ${String(item.ConfirmedAt)}` });
      continue;
    }
    if (item.ExpiresAt != null && !parseDateValue(item.ExpiresAt)) {
      errors.push({ Index: i, Message: `Invalid ExpiresAt value: ${String(item.ExpiresAt)}` });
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

  if (notifyBridges && finalEvents.size > 0) {
    await NotifyConsentBridgesBatch(Array.from(finalEvents.values()), contextUser, md);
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
  const consentAt = event.ConsentAt != null ? parseDateValue(event.ConsentAt) : null;
  if (!consentAt) {
    return {
      Success: false,
      Applied: false,
      Reason: 'InvalidConsentAt',
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: `SyncExternalConsent requires a valid ConsentAt date (received: ${String(event.ConsentAt)})`,
    };
  }
  if (event.ExpiresAt !== undefined && event.ExpiresAt !== null && !parseDateValue(event.ExpiresAt)) {
    return {
      Success: false,
      Applied: false,
      Reason: 'InvalidConsentAt',
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: `SyncExternalConsent received an invalid ExpiresAt date: ${String(event.ExpiresAt)}`,
    };
  }
  if (event.State === 'Pending' && event.OptInMethod === 'Single') {
    return {
      Success: false,
      Applied: false,
      Reason: 'InvalidOptInMethod',
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: "SyncExternalConsent cannot set State='Pending' with OptInMethod='Single'; Pending requires OptInMethod='Double'",
    };
  }

  const md = resolveProvider(options.Provider);
  const canonicalRecordId = NormalizePrincipalRecordID(
    event.Principal.EntityID,
    event.Principal.RecordID,
    md,
  );
  const canonicalPrincipal: PrincipalRecordRef = {
    ...event.Principal,
    RecordID: canonicalRecordId,
  };
  const existing = await findPrincipalPreference(
    md,
    canonicalPrincipal.EntityID,
    canonicalRecordId,
    event.PreferenceID,
    event.SenderID ?? null,
    contextUser,
  );

  const existingEffectiveAt = effectivePreferenceTimestamp(existing);
  if (existing && isStrictlyNewer(existingEffectiveAt, consentAt)) {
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
    existingEffectiveAt &&
    existingEffectiveAt.getTime() === consentAt.getTime()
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
  const priorSnapshot = existing ? capturePreferenceSnapshot(existing) : null;
  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = canonicalPrincipal.EntityID;
    pref.RecordID = canonicalRecordId;
    pref.CommunicationPreferenceID = event.PreferenceID;
    pref.CommunicationSenderID = event.SenderID ?? null;
  }

  pref.State = event.State;
  if (event.State === 'Pending') {
    pref.OptInMethod = 'Double';
    pref.ConfirmedAt = null;
    // Only InitiateDoubleOptIn mints an active MJ confirmation token; never reactivate a prior token.
    pref.ConfirmationToken = null;
  } else {
    pref.OptInMethod = event.OptInMethod ?? (event.State === 'Opted In' ? 'Single' : pref.OptInMethod ?? null);
    pref.ConfirmedAt = event.State === 'Opted In' && pref.OptInMethod === 'Double' ? consentAt : null;
    pref.ConfirmationToken = null;
  }
  pref.ConsentSource = prefSource;
  pref.ConsentAt = consentAt;
  pref.ConsentText = event.ConsentText ?? pref.ConsentText ?? null;
  pref.ExpiresAt = event.ExpiresAt ?? null;
  pref.CommunicationLogID = event.CommunicationLogID ?? null;
  pref.IPAddress = event.IPAddress ?? null;
  pref.UserAgent = event.UserAgent ?? null;
  pref.ChangedByUserID = contextUser.ID ?? null;

  const saved = await savePreferenceWithAudit(
    md,
    pref,
    Boolean(existing),
    priorSnapshot,
    (preferenceId) => ({
      PrincipalPreferenceID: preferenceId,
      Action: existing ? 'Updated' : 'Created',
      PreviousValue: prevValue,
      NewValue: JSON.stringify({
        State: pref.State,
        OptInMethod: pref.OptInMethod,
        ConsentSource: prefSource,
        ConsentAt: consentAt.toISOString(),
        OriginBridgeKey: originBridgeKey,
      }),
      Source: event.Source,
      CommunicationLogID: event.CommunicationLogID ?? null,
      IPAddress: event.IPAddress ?? null,
      UserAgent: event.UserAgent ?? null,
      ChangedByUserID: contextUser.ID ?? null,
      ChangedAt: consentAt,
    }),
    contextUser,
  );
  if (!saved.Success || !saved.Audit) {
    return {
      Success: false,
      Applied: false,
      NotifiedBridgeKeys: [],
      BridgeErrors: [],
      ErrorMessage: saved.ErrorMessage ?? 'Failed to save synced external consent',
    };
  }

  const fanout = await NotifyConsentBridges(
    {
      ...event,
      Principal: canonicalPrincipal,
      OptInMethod: pref.OptInMethod,
      ConsentAt: consentAt,
      OriginBridgeKey: originBridgeKey,
    },
    contextUser,
    md,
  );

  return {
    Success: true,
    Applied: true,
    PrincipalPreferenceID: pref.ID,
    AuditLogID: saved.Audit.ID,
    NotifiedBridgeKeys: fanout.NotifiedBridgeKeys,
    SkippedOriginBridgeKey: fanout.SkippedOriginBridgeKey,
    BridgeErrors: fanout.Errors,
  };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async function notifyBridgeWithTimeout(
  bridge: BaseCommunicationConsentBridge,
  event: ConsentChangeEvent,
  contextUser: UserInfo,
  timeoutMs: number,
): Promise<void> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_BRIDGE_NOTIFY_TIMEOUT_MS;
  let timerHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerHandle = setTimeout(() => {
      reject(new Error(`timed out after ${effectiveTimeoutMs}ms`));
    }, effectiveTimeoutMs);
    if (typeof timerHandle.unref === 'function') {
      timerHandle.unref();
    }
  });
  try {
    await Promise.race([
      bridge.OnConsentChanged(event, contextUser),
      timeoutPromise,
    ]);
  } finally {
    if (timerHandle !== undefined) {
      clearTimeout(timerHandle);
    }
  }
}

async function evaluateBridgeWithTimeout(
  bridge: BaseCommunicationConsentBridge,
  evalCtx: ExternalConsentEvalContext,
  contextUser: UserInfo,
  timeoutMs: number,
): Promise<ExternalConsentDecision> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_BRIDGE_EVAL_TIMEOUT_MS;
  let timerHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerHandle = setTimeout(() => {
      reject(new Error(`timed out after ${effectiveTimeoutMs}ms`));
    }, effectiveTimeoutMs);
    if (typeof timerHandle.unref === 'function') {
      timerHandle.unref();
    }
  });
  try {
    return await Promise.race([
      bridge.EvaluateExternalConsent(evalCtx, contextUser),
      timeoutPromise,
    ]);
  } finally {
    if (timerHandle !== undefined) {
      clearTimeout(timerHandle);
    }
  }
}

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
  provider?: IMetadataProvider,
): string {
  const principalKey = PrincipalRecordKey({ EntityID: entityID, RecordID: recordID }, provider);
  return `${principalKey}:${preferenceID.toLowerCase()}:${senderID ? senderID.toLowerCase() : 'null'}`;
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
  const recordClause = BuildPrincipalRecordIdSqlFilter('RecordID', entityID, recordID, md);
  const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
    {
      EntityName: 'MJ: Communication Principal Preferences',
      ExtraFilter: `EntityID='${EscapeSQLString(entityID)}' AND ${recordClause} AND CommunicationPreferenceID='${EscapeSQLString(preferenceID)}' AND ${senderClause}`,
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
  const canonicalRecordId = NormalizePrincipalRecordID(
    item.Principal.EntityID,
    item.Principal.RecordID,
    md,
  );
  const canonicalPrincipal: PrincipalRecordRef = {
    ...item.Principal,
    RecordID: canonicalRecordId,
  };
  const key = preferenceCacheKey(
    canonicalPrincipal.EntityID,
    canonicalRecordId,
    item.PreferenceID,
    senderID,
    md,
  );
  let existing = prefCache.get(key);
  if (existing === undefined) {
    existing = await findPrincipalPreference(
      md,
      canonicalPrincipal.EntityID,
      canonicalRecordId,
      item.PreferenceID,
      senderID,
      contextUser,
    );
    prefCache.set(key, existing);
  }

  const source: MJCommunicationPrincipalPreferenceEntity['ConsentSource'] = item.ConsentSource ?? 'Import';
  const confirmedAt = item.ConfirmedAt != null ? parseDateValue(item.ConfirmedAt) : null;
  const expiresAt = item.ExpiresAt != null ? parseDateValue(item.ExpiresAt) : null;
  if (item.ConfirmedAt != null && !confirmedAt) {
    throw new Error(`Invalid ConfirmedAt value: ${String(item.ConfirmedAt)}`);
  }
  if (item.ExpiresAt != null && !expiresAt) {
    throw new Error(`Invalid ExpiresAt value: ${String(item.ExpiresAt)}`);
  }
  if (item.State === 'Pending' && item.OptInMethod === 'Single') {
    throw new Error("Invalid OptInMethod 'Single' for State 'Pending'; Pending requires OptInMethod='Double'");
  }
  const effectiveOptInMethod: MJCommunicationPrincipalPreferenceEntity['OptInMethod'] =
    item.State === 'Pending'
      ? 'Double'
      : (item.OptInMethod ?? (item.State === 'Opted In' ? 'Single' : existing?.OptInMethod ?? null));

  const changeEvent: ConsentChangeEvent = {
    Principal: canonicalPrincipal,
    PreferenceID: item.PreferenceID,
    SenderID: senderID,
    State: item.State,
    ConsentAt: consentAt,
    Source: source,
    OptInMethod: effectiveOptInMethod,
    ConsentText: item.ConsentText ?? null,
    ExpiresAt: expiresAt,
    IPAddress: item.IPAddress ?? null,
    UserAgent: item.UserAgent ?? null,
    OriginBridgeKey: item.OriginBridgeKey,
  };

  if (existing && isStrictlyNewer(effectivePreferenceTimestamp(existing), consentAt)) {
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
  const priorSnapshot = existing ? capturePreferenceSnapshot(existing) : null;
  const pref = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
    'MJ: Communication Principal Preferences',
    contextUser,
  ));
  if (!existing) {
    pref.EntityID = canonicalPrincipal.EntityID;
    pref.RecordID = canonicalRecordId;
    pref.CommunicationPreferenceID = item.PreferenceID;
    pref.CommunicationSenderID = senderID;
  }

  pref.State = item.State;
  pref.OptInMethod = effectiveOptInMethod;
  if (item.State === 'Pending') {
    pref.ConfirmedAt = null;
    // Only InitiateDoubleOptIn mints an active MJ confirmation token; never reactivate a prior token.
    pref.ConfirmationToken = null;
  } else {
    pref.ConfirmedAt = confirmedAt;
    pref.ConfirmationToken = null;
  }
  pref.ConsentSource = source;
  pref.ConsentAt = consentAt;
  pref.ConsentText = item.ConsentText ?? null;
  pref.ExpiresAt = expiresAt;
  pref.IPAddress = item.IPAddress ?? null;
  pref.UserAgent = item.UserAgent ?? null;
  pref.ChangedByUserID = contextUser.ID ?? null;

  const saved = await savePreferenceWithAudit(
    md,
    pref,
    Boolean(existing),
    priorSnapshot,
    (preferenceId) => ({
      PrincipalPreferenceID: preferenceId,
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
    }),
    contextUser,
  );
  if (!saved.Success || !saved.Audit) {
    throw new Error(saved.ErrorMessage ?? 'Failed to save imported consent preference');
  }
  prefCache.set(key, pref);

  return { CacheKey: key, AppliedLive: true, AuditCreated: true, ChangeEvent: changeEvent };
}

interface PreferenceSnapshot {
  State: MJCommunicationPrincipalPreferenceEntity['State'];
  OptInMethod: MJCommunicationPrincipalPreferenceEntity['OptInMethod'];
  ConfirmedAt: Date | null;
  ConfirmationToken: string | null;
  ConsentSource: MJCommunicationPrincipalPreferenceEntity['ConsentSource'];
  ConsentAt: Date;
  ConsentText: string | null;
  ExpiresAt: Date | null;
  CommunicationLogID: string | null;
  IPAddress: string | null;
  UserAgent: string | null;
  ChangedByUserID: string | null;
}

function instantiateAllConsentBridgesSafe(): ConsentBridgeDiscoveryResult {
  const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
    BaseCommunicationConsentBridge,
  );
  if (!registrations || registrations.length === 0) {
    return { Bridges: [], Errors: [] };
  }

  const seenRegKeys = new Set<string>();
  const seenBridgeKeys = new Set<string>();
  const bridges: BaseCommunicationConsentBridge[] = [];
  const errors: Array<{ BridgeKey: string; Message: string }> = [];
  for (const reg of registrations) {
    const regKey = reg.Key?.trim();
    if (!regKey) continue;
    const normalizedRegKey = regKey.toLowerCase();
    if (seenRegKeys.has(normalizedRegKey)) continue;
    seenRegKeys.add(normalizedRegKey);

    let instance: BaseCommunicationConsentBridge | null;
    try {
      instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationConsentBridge>(
        BaseCommunicationConsentBridge,
        regKey,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`ConsentBridge registration '${regKey}' CreateInstance threw: ${msg}`);
      errors.push({ BridgeKey: regKey, Message: `CreateInstance failed: ${msg}` });
      continue;
    }

    if (!instance || instance.constructor === BaseCommunicationConsentBridge) {
      continue;
    }

    let bridgeKey: string | undefined;
    try {
      bridgeKey = instance.BridgeKey?.trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`ConsentBridge registration '${regKey}' BridgeKey getter threw: ${msg}`);
      errors.push({ BridgeKey: regKey, Message: `BridgeKey getter failed: ${msg}` });
      continue;
    }

    if (!bridgeKey) continue;
    const normalizedBridgeKey = bridgeKey.toLowerCase();
    if (seenBridgeKeys.has(normalizedBridgeKey)) continue;
    seenBridgeKeys.add(normalizedBridgeKey);
    bridges.push(instance);
  }
  return { Bridges: bridges, Errors: errors };
}

function filterBridgesForEntitySafe(
  allBridges: ReadonlyArray<BaseCommunicationConsentBridge>,
  entityID: string,
  entityName?: string,
  instantiationErrors: ReadonlyArray<{ BridgeKey: string; Message: string }> = [],
): ConsentBridgeDiscoveryResult {
  const applicable: BaseCommunicationConsentBridge[] = [];
  const errors: Array<{ BridgeKey: string; Message: string }> = [...instantiationErrors];
  for (const bridge of allBridges) {
    try {
      if (bridge.AppliesToEntity(entityID, entityName)) {
        applicable.push(bridge);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`ConsentBridge '${bridge.BridgeKey}' AppliesToEntity threw for entity '${entityID}': ${msg}`);
      errors.push({ BridgeKey: bridge.BridgeKey, Message: `AppliesToEntity failed: ${msg}` });
    }
  }
  return { Bridges: applicable, Errors: errors };
}

function capturePreferenceSnapshot(pref: MJCommunicationPrincipalPreferenceEntity): PreferenceSnapshot {
  return {
    State: pref.State,
    OptInMethod: pref.OptInMethod,
    ConfirmedAt: pref.ConfirmedAt,
    ConfirmationToken: pref.ConfirmationToken,
    ConsentSource: pref.ConsentSource,
    ConsentAt: pref.ConsentAt,
    ConsentText: pref.ConsentText,
    ExpiresAt: pref.ExpiresAt,
    CommunicationLogID: pref.CommunicationLogID,
    IPAddress: pref.IPAddress,
    UserAgent: pref.UserAgent,
    ChangedByUserID: pref.ChangedByUserID,
  };
}

function restorePreferenceSnapshot(
  pref: MJCommunicationPrincipalPreferenceEntity,
  snap: PreferenceSnapshot,
): void {
  pref.State = snap.State;
  pref.OptInMethod = snap.OptInMethod;
  pref.ConfirmedAt = snap.ConfirmedAt;
  pref.ConfirmationToken = snap.ConfirmationToken;
  pref.ConsentSource = snap.ConsentSource;
  pref.ConsentAt = snap.ConsentAt;
  pref.ConsentText = snap.ConsentText;
  pref.ExpiresAt = snap.ExpiresAt;
  pref.CommunicationLogID = snap.CommunicationLogID;
  pref.IPAddress = snap.IPAddress;
  pref.UserAgent = snap.UserAgent;
  pref.ChangedByUserID = snap.ChangedByUserID;
}

function asTransactionalProvider(
  provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
  return isTransactionalProvider(provider) ? provider : undefined;
}

function isTransactionalProvider(
  provider: object,
): provider is Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> {
  return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

interface SavePreferenceWithAuditResult {
  Success: boolean;
  Audit?: MJCommunicationConsentAuditLogEntity;
  ErrorMessage?: string;
}

async function savePreferenceWithAudit(
  md: IMetadataProvider,
  pref: MJCommunicationPrincipalPreferenceEntity,
  isExisting: boolean,
  priorSnapshot: PreferenceSnapshot | null,
  buildAuditInput: (preferenceId: string) => AppendAuditInput,
  contextUser: UserInfo,
): Promise<SavePreferenceWithAuditResult> {
  const txProvider = asTransactionalProvider(md);
  const hasRealTransaction = Boolean(txProvider?.SupportsEntityTransactions);

  try {
    const audit = await RunInEntityTransaction(txProvider, async () => {
      if (!(await pref.Save())) {
        throw new Error(pref.LatestResult?.CompleteMessage ?? 'Failed to save principal preference');
      }
      try {
        return await appendPreferenceAuditLog(md, buildAuditInput(pref.ID), contextUser);
      } catch (auditErr) {
        if (!hasRealTransaction) {
          await compensateFailedAudit(pref, isExisting, priorSnapshot);
        }
        throw auditErr;
      }
    });
    return { Success: true, Audit: audit };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    LogError(`ConsentService.savePreferenceWithAudit: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

async function compensateFailedAudit(
  pref: MJCommunicationPrincipalPreferenceEntity,
  isExisting: boolean,
  priorSnapshot: PreferenceSnapshot | null,
): Promise<void> {
  try {
    if (isExisting && priorSnapshot) {
      restorePreferenceSnapshot(pref, priorSnapshot);
      await pref.Save();
    } else if (!isExisting && typeof pref.Delete === 'function') {
      await pref.Delete();
    }
  } catch (rollbackErr) {
    LogError(
      `ConsentService: compensating rollback after audit failure failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
    );
  }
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
  const rawTrimmed = baseUrl.trim();
  let end = rawTrimmed.length;
  while (end > 0 && rawTrimmed[end - 1] === '/') {
    end--;
  }
  const trimmed = end === rawTrimmed.length ? rawTrimmed : rawTrimmed.slice(0, end);
  const prefix = trimmed.toLowerCase().endsWith('/comms') ? trimmed : `${trimmed}/comms`;
  return `${prefix}/confirm/${token}`;
}

function effectivePreferenceTimestamp(
  pref: Pick<MJCommunicationPrincipalPreferenceEntity, 'ConsentAt' | 'ConfirmedAt'> | null | undefined,
): Date | null {
  if (!pref) return null;
  const consentDate = pref.ConsentAt != null ? parseDateValue(pref.ConsentAt) : null;
  const confirmedDate = pref.ConfirmedAt != null ? parseDateValue(pref.ConfirmedAt) : null;
  if (consentDate && confirmedDate) {
    return confirmedDate.getTime() >= consentDate.getTime() ? confirmedDate : consentDate;
  }
  return confirmedDate ?? consentDate;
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
