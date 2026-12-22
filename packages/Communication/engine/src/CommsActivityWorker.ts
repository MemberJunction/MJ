import { createHash } from 'node:crypto';
import {
  BaseCommunicationSuppressionPolicy,
  CommunicationEngineBase,
  type ConsentChangeEvent,
  NormalizedActivityEvent,
  SuppressionReason,
} from '@memberjunction/communication-types';
import {
  type BaseEntity,
  type CompositeKey,
  IMetadataProvider,
  LogError,
  LogStatus,
  RunView,
  UserInfo,
  WellKnownUserSource,
} from '@memberjunction/core';
import type {
  MJCommunicationActivityEntity,
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationLogEntity,
  MJCommunicationPrincipalPreferenceEntity,
  MJCommunicationProviderEventEntity,
  MJCommunicationSuppressionEntity,
  MJCommunicationSuppressionPolicyEntity,
} from '@memberjunction/core-entities';
import {
  EscapeSQLString,
  IsValidUUID,
  MJGlobal,
  NormalizeUUID,
  RegisterClass,
  UUIDMap,
  UUIDsEqual,
} from '@memberjunction/global';
import { RunWithTrustedCommsErasure } from './CommsErasureScope';
import { NotifyConsentBridgesBatch } from './ConsentService';
import { CreatePrincipalDriver } from './PrincipalDriver';
import {
  BuildPrincipalRecordIdSqlFilter,
  ComputeEndpointHash,
  NormalizeEndpointAddress,
  NormalizePrincipalRecordID,
} from './DefaultCommunicationPrincipal';

const DEFAULT_SOFT_BOUNCE_THRESHOLD = 5; // fallback when the Soft Bounce suppression policy sets no threshold; matches the seeded policy
const DEFAULT_SOFT_BOUNCE_EXPIRY_DAYS = 30; // fallback suppression lifetime when the policy sets no cooldownDays; matches the seeded policy
const MS_PER_DAY = 86_400_000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Options for {@link CommsActivityWorker.ProcessActivityBatch}. */
export interface ProcessActivityOptions {
  /** Write an `MJ: Communication Activities` row per event. Defaults to `true`. */
  PersistActivity?: boolean;
}

/** Counts for one processed batch. */
export interface ProcessActivityBatchResult {
  /** Events applied. */
  ProcessedCount: number;
  /**
   * Events skipped because their `ProviderEventID` was already recorded or repeated in the batch.
   */
  DuplicateCount: number;
  /** Events that failed. Their deduplication claim is released so a retry can process them. */
  ErrorCount: number;
  /**
   * Open and click hits from MJ's own routes whose tracking token matched no message log. They
   * are dropped: not recorded, and not counted as errors.
   */
  UnmatchedCount?: number;
}

/** Result of {@link CommsActivityWorker.EraseEndpointPII}. */
export interface EraseEndpointPIIResult {
  /** Whether an endpoint matched. */
  Found: boolean;
  /** The erased endpoint. */
  CommunicationEndpointID?: string;
  /**
   * Logs that had personal data cleared: `RecipientAddress`, `CorrelationData`, `DeferredPayload`,
   * `MessageContent`, and `SenderAddress` where the endpoint was the sender.
   */
  ScrubbedLogs: number;
  /** Activity rows whose `IPAddress`, `UserAgent` and `RawPayload` were cleared. */
  ScrubbedActivities: number;
  /** Always 0: the consent audit log is append-only and is not changed by erasure. */
  ScrubbedAuditLogs: number;
}

interface SoftBouncePolicyConfig {
  PolicyID?: string;
  Threshold: number;
  ExpiryDays: number;
}

/** Length of `MJ: Communication Activities.TargetURL`. */
const ACTIVITY_TARGET_URL_MAX_LENGTH = 2000;

/**
 * Processes normalized provider activity events (`comms.activity` WorkQueue worker)
 * and implements GDPR endpoint PII erasure.
 */
export class CommsActivityWorker {
  private readonly provider?: IMetadataProvider;

  constructor(provider?: IMetadataProvider) {
    this.provider = provider;
  }

  /**
   * Processes a batch of normalized activity events: deduplicates by provider event ID,
   * correlates to logs/endpoints, detects machine opens/clicks, updates endpoint health
   * and suppressions/consent, invokes principal & policy drivers, and optionally persists
   * `MJ: Communication Activities` rows.
   */
  public async ProcessActivityBatch(
    events: NormalizedActivityEvent[],
    contextUser: UserInfo,
    options?: ProcessActivityOptions,
  ): Promise<ProcessActivityBatchResult> {
    if (events.length === 0) {
      return { ProcessedCount: 0, DuplicateCount: 0, ErrorCount: 0 };
    }

    const persistActivity = options?.PersistActivity ?? true;
    const preparedEvents = events.map((ev) => this.ensureFirstPartyEventId(ev));
    const deduped = await this.deduplicateEvents(preparedEvents, contextUser);
    const duplicateCount = events.length - deduped.length;

    let processedCount = 0;
    let errorCount = 0;
    let raceDuplicates = 0;
    let unmatchedCount = 0;
    const processedEvents: NormalizedActivityEvent[] = [];
    const committedBridgeEvents: ConsentChangeEvent[] = [];
    const provider = this.getProvider();
    const transactional = isTransactionalProvider(provider) ? provider : undefined;

    for (const event of deduped) {
      let claimedEvent: MJCommunicationProviderEventEntity | undefined;
      let inTx = false;
      try {
        if (transactional) {
          await transactional.BeginTransaction();
          inTx = true;
        }
        const preCorrelatedLog = !event.CommunicationProviderID
          ? await this.correlateEvent(event, contextUser)
          : undefined;
        if (this.isUnmatchedTrackingHit(event, preCorrelatedLog)) {
          if (inTx && transactional) {
            await transactional.CommitTransaction();
            inTx = false;
          }
          unmatchedCount++;
          continue;
        }
        if (event.ProviderEventID && event.CommunicationProviderID) {
          const claim = await this.claimProviderEvent(
            event.CommunicationProviderID,
            event.ProviderEventID,
            contextUser,
          );
          if (claim.Duplicate) {
            if (inTx && transactional) {
              await transactional.CommitTransaction();
              inTx = false;
            }
            raceDuplicates++;
            continue;
          }
          claimedEvent = claim.Entity;
        }
        const pendingBridgeEvents = await this.processSingleEvent(
          event,
          persistActivity,
          contextUser,
          preCorrelatedLog,
        );
        if (inTx && transactional) {
          await transactional.CommitTransaction();
          inTx = false;
        }
        processedEvents.push(event);
        if (pendingBridgeEvents.length > 0) {
          committedBridgeEvents.push(...pendingBridgeEvents);
        }
        processedCount++;
      } catch (err) {
        if (inTx && transactional) {
          await transactional.RollbackTransaction().catch((rbErr) =>
            LogError(`CommsActivityWorker rollback failed: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`),
          );
        } else if (claimedEvent && typeof claimedEvent.Delete === 'function') {
          if (!(await claimedEvent.Delete().catch(() => false))) {
            LogError(`CommsActivityWorker failed to release claimed provider event ${claimedEvent.ID}`);
          }
        }
        errorCount++;
        LogError(
          `CommsActivityWorker failed processing event (${event.EventType}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (committedBridgeEvents.length > 0) {
      try {
        await NotifyConsentBridgesBatch(committedBridgeEvents, contextUser, provider);
      } catch (err) {
        LogError(
          `CommsActivityWorker consent bridge notification failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    await this.dispatchDriverHooks(processedEvents, contextUser);

    return {
      ProcessedCount: processedCount,
      DuplicateCount: duplicateCount + raceDuplicates,
      ErrorCount: errorCount,
      UnmatchedCount: unmatchedCount,
    };
  }

  /**
   * True for an open or click hit from MJ's own routes whose tracking token matches no message
   * log. Those routes accept a hit on its signature alone and leave the lookup to this worker, so
   * a hit for a message that no longer exists arrives here. There is nothing to record it
   * against, and it must not count as an error: an error makes the queue retry it for good.
   */
  private isUnmatchedTrackingHit(
    event: NormalizedActivityEvent,
    log: MJCommunicationLogEntity | undefined,
  ): boolean {
    return !log && !event.CommunicationProviderID && Boolean(event.TrackingToken);
  }

  /**
   * GDPR erasure routine. Clears personal data from the endpoint's logs (`RecipientAddress`,
   * `CorrelationData`, `DeferredPayload`, `MessageContent`, and `SenderAddress` where the endpoint
   * sent the message) and activity rows (`IPAddress`, `UserAgent`, `RawPayload`,
   * `CorrelationData`), then marks the endpoint `Erased` and clears `NormalizedValue` while
   * preserving `ValueHash` and all `CommunicationSuppression` rows. Consent audit log rows are
   * append-only and are not changed.
   *
   * Order and atomicity: the rows are scrubbed first and the endpoint is marked `Erased` only
   * after every scrub succeeded, so an endpoint never reads `Erased` because of this call while
   * rows it scrubbed over still hold personal data. The work is deliberately NOT wrapped in one
   * database transaction: an endpoint can own many thousands of log and activity rows, each saved
   * through `BaseEntity.Save()` (Record Changes, cache invalidation), and one transaction over
   * all of them would hold locks on the busiest comms tables for the whole run and roll every
   * scrub back on a late failure. Each scrub only removes data, so partial progress is safe to
   * keep, and the endpoint's status is the completion marker.
   *
   * Idempotent: calling it again, including on an endpoint already marked `Erased`, scrubs
   * whatever is left and returns the number of rows that still needed scrubbing. A failure throws,
   * and a retry picks up where it stopped.
   *
   * After the endpoint is marked `Erased` (which blocks new sends to it) one more pass runs, to
   * catch a log written by a send that was in flight during the first pass.
   *
   * @param endpointIdOrAddress - An `MJ: Communication Endpoints` ID, or a raw address.
   * @param channelID - `MJ: Communication Base Message Types` ID, used when matching by address.
   */
  public async EraseEndpointPII(
    endpointIdOrAddress: string,
    channelID: string,
    contextUser: UserInfo,
  ): Promise<EraseEndpointPIIResult> {
    const endpoint = await this.findEndpointForErasure(
      endpointIdOrAddress,
      channelID,
      contextUser,
    );
    if (!endpoint) {
      return {
        Found: false,
        ScrubbedLogs: 0,
        ScrubbedActivities: 0,
        ScrubbedAuditLogs: 0,
      };
    }

    // Read the address before it is cleared: it is what finds logs tied to the endpoint by
    // address alone (inbound replies, classic sends with no endpoint link).
    const address = this.resolveErasureAddress(endpoint, endpointIdOrAddress, channelID);
    const firstPass = await this.scrubEndpointRows(endpoint.ID, address, contextUser);
    await this.markEndpointErased(endpoint);
    const closingPass = await this.scrubEndpointRows(endpoint.ID, address, contextUser);

    return {
      Found: true,
      CommunicationEndpointID: endpoint.ID,
      ScrubbedLogs: firstPass.Logs + closingPass.Logs,
      ScrubbedActivities: firstPass.Activities + closingPass.Activities,
      // CommunicationConsentAuditLog is append-only (enforced by trgCommunicationConsentAuditLog_AppendOnly); never mutated on erasure.
      ScrubbedAuditLogs: 0,
    };
  }

  /** One scrub pass over the endpoint's logs and activities. Throws if any row cannot be scrubbed. */
  private async scrubEndpointRows(
    endpointID: string,
    address: string | undefined,
    contextUser: UserInfo,
  ): Promise<{ Logs: number; Activities: number }> {
    const Logs = await this.scrubLogsForEndpoint(endpointID, address, contextUser);
    const Activities = await this.scrubActivitiesForEndpoint(endpointID, contextUser);
    return { Logs, Activities };
  }

  /**
   * The endpoint's normalized address, for matching logs by address. An endpoint already marked
   * `Erased` has none, so a retry falls back to the address the caller passed, when it passed one
   * rather than an ID.
   */
  private resolveErasureAddress(
    endpoint: MJCommunicationEndpointEntity,
    endpointIdOrAddress: string,
    channelID: string,
  ): string | undefined {
    const stored = endpoint.NormalizedValue?.trim();
    if (stored) {
      return stored.toLowerCase();
    }
    const input = endpointIdOrAddress.trim();
    if (!input || UUID_REGEX.test(input)) {
      return undefined;
    }
    const channelType = CommunicationEngineBase.Instance.BaseMessageTypes.find((t) =>
      UUIDsEqual(t.ID, channelID),
    )?.Type;
    return (NormalizeEndpointAddress(input, channelType)?.NormalizedValue ?? input).toLowerCase();
  }

  /** Marks the endpoint `Erased` and clears its address. A no-op when that is already done. */
  private async markEndpointErased(endpoint: MJCommunicationEndpointEntity): Promise<void> {
    if (endpoint.Status === 'Erased' && endpoint.NormalizedValue === null) {
      return;
    }
    endpoint.Status = 'Erased';
    endpoint.NormalizedValue = null;
    if (!(await endpoint.Save())) {
      throw new Error(
        `Erasure could not update endpoint ${endpoint.ID}: ${endpoint.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }

  /**
   * Determines whether an Opened/Clicked User-Agent represents an automated proxy
   * or link scanner (Apple MPP, GoogleImageProxy, Microsoft SafeLinks, Proofpoint, Barracuda).
   */
  public IsMachineUserAgent(userAgent?: string | null): boolean {
    if (!userAgent) return false;
    const trimmed = userAgent.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();

    if (lower === 'mozilla/5.0') return true;
    if (/apple\s*mail/.test(lower)) return true;
    const appleMailIdx = lower.indexOf('applemail');
    if (appleMailIdx !== -1 && lower.includes('proxy', appleMailIdx + 9)) return true;
    const appleIdx = lower.indexOf('apple');
    if (appleIdx !== -1 && lower.includes('mpp', appleIdx + 5)) return true;
    if (lower.includes('googleimageproxy')) return true;
    if (lower.includes('safelinks')) return true;
    if (lower.includes('proofpoint') || lower.includes('urldefense')) return true;
    if (lower.includes('barracuda')) return true;

    return false;
  }

  private getProvider(): IMetadataProvider {
    return this.provider ?? CommunicationEngineBase.Instance.ProviderToUse;
  }

  private getRunView(): RunView {
    return RunView.FromMetadataProvider(this.getProvider());
  }

  private ensureFirstPartyEventId(event: NormalizedActivityEvent): NormalizedActivityEvent {
    if (event.ProviderEventID) {
      return event;
    }
    if (
      event.EventType !== 'Opened' &&
      event.EventType !== 'Clicked' &&
      event.EventType !== 'Unsubscribed'
    ) {
      return event;
    }
    const token = event.CommunicationLogID ?? event.UnsubscribeToken ?? event.TrackingToken;
    if (!token) {
      return event;
    }
    // An unsubscribe is a state change, not an engagement: every click of the same token
    // means the same thing, so its identity is token + event type only. Opens and clicks
    // keep the timestamp so each engagement is recorded.
    const identity =
      event.EventType === 'Unsubscribed'
        ? `${event.EventType}:${token}`
        : `${event.EventType}:${token}:${event.TargetURL ?? ''}:${
            event.OccurredAt instanceof Date
              ? event.OccurredAt.toISOString()
              : String(event.OccurredAt ?? '')
          }`;
    const digest = createHash('sha256')
      .update(identity)
      .digest('hex')
      .slice(0, 32);
    event.ProviderEventID = `firstparty:${event.EventType.toLowerCase()}:${digest}`;
    return event;
  }

  private resolveCanonicalPrincipalIds(
    entityID: string | null | undefined,
    recordID: string | null | undefined,
  ): { EntityID: string | null; RecordID: string | null } {
    const md = this.getProvider();
    const canonicalEntityId =
      entityID && IsValidUUID(entityID) ? NormalizeUUID(entityID) : (entityID ?? null);
    const canonicalRecordId =
      canonicalEntityId && recordID
        ? NormalizePrincipalRecordID(canonicalEntityId, recordID, md)
        : (recordID ?? null);
    return { EntityID: canonicalEntityId, RecordID: canonicalRecordId };
  }

  private normalizeEventPrincipal(event: NormalizedActivityEvent): void {
    if (!event.Principal) return;
    const canonical = this.resolveCanonicalPrincipalIds(
      event.Principal.EntityID,
      event.Principal.RecordID,
    );
    event.Principal = {
      EntityID: canonical.EntityID ?? event.Principal.EntityID,
      RecordID: canonical.RecordID ?? event.Principal.RecordID,
    };
  }

  private async processSingleEvent(
    event: NormalizedActivityEvent,
    persistActivity: boolean,
    contextUser: UserInfo,
    preCorrelatedLog?: MJCommunicationLogEntity,
  ): Promise<ConsentChangeEvent[]> {
    const log = preCorrelatedLog ?? (await this.correlateEvent(event, contextUser));
    this.normalizeEventPrincipal(event);

    if (
      (event.EventType === 'Opened' || event.EventType === 'Clicked') &&
      !event.IsMachineEvent &&
      this.IsMachineUserAgent(event.UserAgent)
    ) {
      event.IsMachineEvent = true;
    }

    const endpoint = await this.resolveOrLoadEndpoint(event, contextUser);
    const pendingBridgeEvents = await this.applyComplianceAndHealth(event, log, endpoint, contextUser);

    if (persistActivity) {
      await this.persistActivityRow(event, contextUser);
    }

    return pendingBridgeEvents;
  }

  private async deduplicateEvents(
    events: NormalizedActivityEvent[],
    contextUser: UserInfo,
  ): Promise<NormalizedActivityEvent[]> {
    // An event with no provider yet (open, click and unsubscribe hits from MJ's own routes) takes
    // its provider from the log it is correlated to, later, per event. It cannot be looked up
    // here: an empty provider ID is not a valid key. The database claim made after correlation
    // still rejects a redelivery.
    const withProviderEventId = events.filter(
      (e): e is NormalizedActivityEvent & { ProviderEventID: string } =>
        Boolean(e.ProviderEventID) && Boolean(e.CommunicationProviderID),
    );
    const existingKeys = await this.loadExistingProviderEventKeys(
      withProviderEventId,
      contextUser,
    );

    const seenInBatch = new Set<string>();
    const accepted: NormalizedActivityEvent[] = [];

    for (const event of events) {
      if (!event.ProviderEventID) {
        accepted.push(event);
        continue;
      }

      const key = this.providerEventKey(
        event.CommunicationProviderID,
        event.ProviderEventID,
      );
      if (existingKeys.has(key) || seenInBatch.has(key)) {
        continue;
      }

      seenInBatch.add(key);
      accepted.push(event);
    }

    return accepted;
  }

  private providerEventKey(providerID: string, providerEventID: string): string {
    return `${providerID.toLowerCase()}:${providerEventID}`;
  }

  private async loadExistingProviderEventKeys(
    events: Array<NormalizedActivityEvent & { ProviderEventID: string }>,
    contextUser: UserInfo,
  ): Promise<Set<string>> {
    const keys = new Set<string>();
    if (events.length === 0) return keys;

    const byProvider = new UUIDMap<string[]>();
    for (const ev of events) {
      const list = byProvider.Get(ev.CommunicationProviderID) ?? [];
      list.push(ev.ProviderEventID);
      byProvider.Set(ev.CommunicationProviderID, list);
    }

    const rv = this.getRunView();
    for (const [providerID, eventIDs] of byProvider) {
      const uniqueIds = Array.from(new Set(eventIDs));
      const quoted = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
      const res = await rv.RunView<{
        CommunicationProviderID: string;
        ProviderEventID: string;
      }>(
        {
          EntityName: 'MJ: Communication Provider Events',
          Fields: ['CommunicationProviderID', 'ProviderEventID'],
          ExtraFilter: `CommunicationProviderID='${EscapeSQLString(providerID)}' AND ProviderEventID IN (${quoted})`,
          ResultType: 'simple',
        },
        contextUser,
      );
      if (!res.Success) {
        throw new Error(
          `Failed querying Communication Provider Events for deduplication: ${res.ErrorMessage ?? 'RunView failed'}`,
        );
      }
      if (res.Results) {
        for (const row of res.Results) {
          keys.add(this.providerEventKey(row.CommunicationProviderID, row.ProviderEventID));
        }
      }
    }

    return keys;
  }

  private async claimProviderEvent(
    providerID: string,
    providerEventID: string,
    contextUser: UserInfo,
  ): Promise<{ Entity?: MJCommunicationProviderEventEntity; Duplicate: boolean }> {
    const md = this.getProvider();
    const entity = await md.GetEntityObject<MJCommunicationProviderEventEntity>(
      'MJ: Communication Provider Events',
      contextUser,
    );
    entity.CommunicationProviderID = providerID;
    entity.ProviderEventID = providerEventID;
    entity.ReceivedAt = new Date();
    if (await entity.Save()) {
      return { Entity: entity, Duplicate: false };
    }

    const saveErr = entity.LatestResult?.CompleteMessage ?? 'unknown error';
    const rv = this.getRunView();
    const existing = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Communication Provider Events',
        Fields: ['ID'],
        ExtraFilter: `CommunicationProviderID='${EscapeSQLString(providerID)}' AND ProviderEventID='${EscapeSQLString(providerEventID)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (existing.Success && existing.Results.length > 0) {
      return { Duplicate: true };
    }
    throw new Error(`Failed to claim Communication Provider Event (${providerEventID}): ${saveErr}`);
  }

  private async correlateEvent(
    event: NormalizedActivityEvent,
    contextUser: UserInfo,
  ): Promise<MJCommunicationLogEntity | undefined> {
    const filter = this.buildLogCorrelationFilter(event);
    if (!filter) return undefined;

    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationLogEntity>(
      {
        EntityName: 'MJ: Communication Logs',
        ExtraFilter: filter,
        ResultType: 'entity_object',
      },
      contextUser,
    );

    if (!res.Success) {
      throw new Error(
        `Failed correlating activity event with CommunicationLog: ${res.ErrorMessage ?? 'RunView failed'}`,
      );
    }
    if (!res.Results || res.Results.length === 0) {
      return undefined;
    }

    const log = res.Results[0];
    this.hydrateEventFromLog(event, log);
    return log;
  }

  private buildLogCorrelationFilter(event: NormalizedActivityEvent): string | undefined {
    if (event.CommunicationLogID) {
      return `ID='${EscapeSQLString(event.CommunicationLogID)}'`;
    }
    if (event.UnsubscribeToken) {
      return `UnsubscribeToken='${EscapeSQLString(event.UnsubscribeToken)}'`;
    }
    if (event.TrackingToken) {
      return `TrackingToken='${EscapeSQLString(event.TrackingToken)}'`;
    }
    if (event.ProviderMessageID && event.CommunicationProviderID) {
      const filterIdx = event.ProviderMessageID.indexOf('.filter');
      if (filterIdx > 0) {
        const baseId = event.ProviderMessageID.slice(0, filterIdx);
        return `CommunicationProviderID='${EscapeSQLString(event.CommunicationProviderID)}' AND (ProviderMessageID='${EscapeSQLString(event.ProviderMessageID)}' OR ProviderMessageID='${EscapeSQLString(baseId)}')`;
      }
      return `CommunicationProviderID='${EscapeSQLString(event.CommunicationProviderID)}' AND ProviderMessageID='${EscapeSQLString(event.ProviderMessageID)}'`;
    }
    return undefined;
  }

  private hydrateEventFromLog(
    event: NormalizedActivityEvent,
    log: MJCommunicationLogEntity,
  ): void {
    event.CommunicationLogID = event.CommunicationLogID ?? log.ID;
    // CommunicationProviderID is required on the event type; only overwrite it when the log
    // has a value, so a missing provider stays falsy and is skipped downstream.
    const providerID = event.CommunicationProviderID || log.CommunicationProviderID;
    if (providerID) {
      event.CommunicationProviderID = providerID;
    }
    event.CommunicationSenderID =
      event.CommunicationSenderID ?? log.CommunicationSenderID ?? undefined;
    event.CommunicationEndpointID =
      event.CommunicationEndpointID ?? log.CommunicationEndpointID ?? undefined;

    if (!event.Principal && log.EntityID && log.RecordID) {
      event.Principal = { EntityID: log.EntityID, RecordID: log.RecordID };
    }

    if (log.CorrelationData) {
      try {
        const parsed = JSON.parse(log.CorrelationData) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          event.CorrelationData = {
            ...parsed,
            ...(event.CorrelationData ?? {}),
          };
        }
      } catch {
        // Ignore malformed CorrelationData JSON on log
      }
    }
  }

  private async resolveOrLoadEndpoint(
    event: NormalizedActivityEvent,
    contextUser: UserInfo,
  ): Promise<MJCommunicationEndpointEntity | undefined> {
    const rv = this.getRunView();
    if (event.CommunicationEndpointID) {
      const res = await rv.RunView<MJCommunicationEndpointEntity>(
        {
          EntityName: 'MJ: Communication Endpoints',
          ExtraFilter: `ID='${EscapeSQLString(event.CommunicationEndpointID)}'`,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (!res.Success) {
        throw new Error(
          `Failed loading CommunicationEndpoint ${event.CommunicationEndpointID}: ${res.ErrorMessage ?? 'RunView failed'}`,
        );
      }
      return res.Results.length > 0 ? res.Results[0] : undefined;
    }

    const hash =
      event.ValueHash ??
      (event.NormalizedAddress
        ? (NormalizeEndpointAddress(event.NormalizedAddress)?.ValueHash ??
            ComputeEndpointHash(event.NormalizedAddress.trim().toLowerCase()))
        : undefined);
    if (!hash) return undefined;

    const res = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `ValueHash='${EscapeSQLString(hash)}'`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(
        `Failed resolving CommunicationEndpoint by hash: ${res.ErrorMessage ?? 'RunView failed'}`,
      );
    }
    if (res.Results.length > 0) {
      event.CommunicationEndpointID = res.Results[0].ID;
      return res.Results[0];
    }
    return undefined;
  }

  private async applyComplianceAndHealth(
    event: NormalizedActivityEvent,
    log: MJCommunicationLogEntity | undefined,
    endpoint: MJCommunicationEndpointEntity | undefined,
    contextUser: UserInfo,
  ): Promise<ConsentChangeEvent[]> {
    switch (event.EventType) {
      case 'Delivered':
        await this.handleDelivered(event, endpoint);
        return [];
      case 'Soft Bounce':
        await this.handleSoftBounce(event, endpoint, contextUser);
        return [];
      case 'Hard Bounce':
        await this.handleHardBounce(event, endpoint, contextUser);
        return [];
      case 'Dropped':
        await this.handleDropped(event, endpoint, contextUser);
        return [];
      case 'Spam Complaint':
        await this.handleSpamComplaint(event, endpoint, contextUser);
        return [];
      case 'Unsubscribed':
        return this.handleUnsubscribed(event, log, endpoint, contextUser);
      case 'Opened':
      case 'Clicked':
        await this.handleEngagement(event, endpoint);
        return [];
      default:
        return [];
    }
  }

  private async handleDelivered(
    event: NormalizedActivityEvent,
    endpoint: MJCommunicationEndpointEntity | undefined,
  ): Promise<void> {
    if (!endpoint) return;

    if (!endpoint.LastDeliveredAt || event.OccurredAt > endpoint.LastDeliveredAt) {
      endpoint.LastDeliveredAt = event.OccurredAt;
    }

    if (!endpoint.LastBouncedAt || event.OccurredAt > endpoint.LastBouncedAt) {
      endpoint.SoftBounceCount = 0;
      if (endpoint.Status === 'Soft Bouncing') {
        endpoint.Status = 'Active';
      }
    }

    await this.saveEndpoint(endpoint);
  }

  private async handleSoftBounce(
    event: NormalizedActivityEvent,
    endpoint: MJCommunicationEndpointEntity | undefined,
    contextUser: UserInfo,
  ): Promise<void> {
    if (!endpoint) return;

    if (!endpoint.LastBouncedAt || event.OccurredAt > endpoint.LastBouncedAt) {
      endpoint.LastBouncedAt = event.OccurredAt;
    }

    endpoint.SoftBounceCount = (endpoint.SoftBounceCount ?? 0) + 1;
    if (endpoint.Status === 'Active') {
      endpoint.Status = 'Soft Bouncing';
    }
    await this.saveEndpoint(endpoint);
  }

  private resolveSoftBouncePolicyConfig(): SoftBouncePolicyConfig {
    const policy: MJCommunicationSuppressionPolicyEntity | undefined =
      CommunicationEngineBase.Instance.SuppressionPolicies.find(
        (p) =>
          p.Status === 'Active' &&
          (p.DriverClass === 'SoftBounceThresholdPolicy' ||
            p.Name === 'SoftBounceThresholdPolicy'),
      );

    let threshold = DEFAULT_SOFT_BOUNCE_THRESHOLD;
    let expiryDays = DEFAULT_SOFT_BOUNCE_EXPIRY_DAYS;

    if (policy?.Parameters) {
      try {
        const parsed = JSON.parse(policy.Parameters) as Record<string, unknown>;
        const thresholdCandidate = parsed.threshold ?? parsed.Threshold;
        if (typeof thresholdCandidate === 'number' && thresholdCandidate > 0) {
          threshold = thresholdCandidate;
        }
        const expiryCandidate = parsed.cooldownDays ?? parsed.ExpiryDays;
        if (typeof expiryCandidate === 'number' && expiryCandidate > 0) {
          expiryDays = expiryCandidate;
        }
      } catch {
        // Use defaults if Parameters JSON is malformed
      }
    }

    return {
      PolicyID: policy?.ID,
      Threshold: threshold,
      ExpiryDays: expiryDays,
    };
  }

  private async handleHardBounce(
    event: NormalizedActivityEvent,
    endpoint: MJCommunicationEndpointEntity | undefined,
    contextUser: UserInfo,
  ): Promise<void> {
    if (endpoint) {
      if (!endpoint.LastBouncedAt || event.OccurredAt > endpoint.LastBouncedAt) {
        endpoint.LastBouncedAt = event.OccurredAt;
      }
      endpoint.Status = 'Hard Bounced';
      await this.saveEndpoint(endpoint);
    }

    if (endpoint || event.Principal) {
      await this.createSuppression(
        {
          CommunicationEndpointID: endpoint?.ID ?? null,
          EntityID: endpoint ? null : event.Principal?.EntityID ?? null,
          RecordID: endpoint ? null : event.Principal?.RecordID ?? null,
          CommunicationSenderID: null,
          BaseMessageTypeID: endpoint?.BaseMessageTypeID ?? null,
          Reason: 'Hard Bounce',
          Source: event.Source ?? 'Provider Webhook',
          EffectiveAt: event.OccurredAt,
          CommunicationLogID: event.CommunicationLogID ?? null,
          Notes: event.BounceReason ?? null,
        },
        contextUser,
      );
    }
  }

  private async handleDropped(
    event: NormalizedActivityEvent,
    endpoint: MJCommunicationEndpointEntity | undefined,
    contextUser: UserInfo,
  ): Promise<void> {
    const mapped = this.mapDropReason(event.DropReason);
    if (!mapped) return;

    if (endpoint && mapped.EndpointStatus) {
      endpoint.Status = mapped.EndpointStatus;
      await this.saveEndpoint(endpoint);
    }

    if (endpoint || event.Principal) {
      await this.createSuppression(
        {
          CommunicationEndpointID: endpoint?.ID ?? null,
          EntityID: endpoint ? null : event.Principal?.EntityID ?? null,
          RecordID: endpoint ? null : event.Principal?.RecordID ?? null,
          CommunicationSenderID: mapped.Global
            ? null
            : event.CommunicationSenderID ?? null,
          BaseMessageTypeID: endpoint?.BaseMessageTypeID ?? null,
          Reason: mapped.Reason,
          Source: event.Source ?? 'Provider Webhook',
          EffectiveAt: event.OccurredAt,
          CommunicationLogID: event.CommunicationLogID ?? null,
          Notes: event.DropReason ?? null,
        },
        contextUser,
      );
    }
  }

  private mapDropReason(dropReason?: string):
    | {
        Reason: SuppressionReason;
        Global: boolean;
        EndpointStatus?: MJCommunicationEndpointEntity['Status'];
      }
    | undefined {
    const lower = (dropReason ?? '').toLowerCase();
    if (lower.includes('invalid')) {
      return { Reason: 'Invalid Address', Global: true, EndpointStatus: 'Invalid' };
    }
    if (lower.includes('bounced')) {
      return { Reason: 'Hard Bounce', Global: true, EndpointStatus: 'Hard Bounced' };
    }
    if (lower.includes('unsubscribed')) {
      return { Reason: 'User Unsubscribe', Global: false };
    }
    if (lower.includes('spam')) {
      return { Reason: 'Spam Complaint', Global: false, EndpointStatus: 'Complained' };
    }
    return undefined;
  }

  private async handleSpamComplaint(
    event: NormalizedActivityEvent,
    endpoint: MJCommunicationEndpointEntity | undefined,
    contextUser: UserInfo,
  ): Promise<void> {
    if (endpoint) {
      endpoint.Status = 'Complained';
      await this.saveEndpoint(endpoint);
    }

    if (endpoint || event.Principal) {
      await this.createSuppression(
        {
          CommunicationEndpointID: endpoint?.ID ?? null,
          EntityID: endpoint ? null : event.Principal?.EntityID ?? null,
          RecordID: endpoint ? null : event.Principal?.RecordID ?? null,
          CommunicationSenderID: event.CommunicationSenderID ?? null,
          BaseMessageTypeID: endpoint?.BaseMessageTypeID ?? null,
          Reason: 'Spam Complaint',
          Source: event.Source ?? 'Provider Webhook',
          EffectiveAt: event.OccurredAt,
          CommunicationLogID: event.CommunicationLogID ?? null,
        },
        contextUser,
      );
    }
  }

  private async handleUnsubscribed(
    event: NormalizedActivityEvent,
    log: MJCommunicationLogEntity | undefined,
    endpoint: MJCommunicationEndpointEntity | undefined,
    contextUser: UserInfo,
  ): Promise<ConsentChangeEvent[]> {
    const preferenceID = log?.CommunicationPreferenceID ?? null;
    const senderID = event.CommunicationSenderID ?? null;

    if (event.Principal && preferenceID) {
      // Rule 1: Principal + Preference -> PrincipalPreference Opted Out + scoped suppression
      await this.upsertPrincipalPreferenceOptOut(
        event,
        preferenceID,
        senderID,
        contextUser,
      );
      await this.createSuppressionIfAbsent(
        {
          CommunicationEndpointID: endpoint?.ID ?? null,
          EntityID: event.Principal.EntityID,
          RecordID: event.Principal.RecordID,
          CommunicationSenderID: senderID,
          CommunicationPreferenceID: preferenceID,
          BaseMessageTypeID: endpoint?.BaseMessageTypeID ?? null,
          Reason: 'User Unsubscribe',
          Source: event.Source ?? 'Provider Webhook',
          EffectiveAt: event.OccurredAt,
          CommunicationLogID: event.CommunicationLogID ?? null,
          IPAddress: event.IPAddress ?? null,
          UserAgent: event.UserAgent ?? null,
        },
        contextUser,
      );
      return [
        {
          Principal: event.Principal,
          PreferenceID: preferenceID,
          SenderID: senderID,
          ChannelID: endpoint?.BaseMessageTypeID ?? null,
          State: 'Opted Out',
          ConsentAt: event.OccurredAt,
          Source: event.Source ?? 'Provider Webhook',
          CommunicationLogID: event.CommunicationLogID ?? null,
          IPAddress: event.IPAddress ?? null,
          UserAgent: event.UserAgent ?? null,
        },
      ];
    }

    if (event.Principal) {
      // Rule 2: Principal + No Preference -> sender-scoped unsubscribe-all
      await this.createSuppressionIfAbsent(
        {
          CommunicationEndpointID: endpoint?.ID ?? null,
          EntityID: event.Principal.EntityID,
          RecordID: event.Principal.RecordID,
          CommunicationSenderID: senderID,
          CommunicationPreferenceID: null,
          BaseMessageTypeID: endpoint?.BaseMessageTypeID ?? null,
          Reason: 'User Unsubscribe',
          Source: event.Source ?? 'Provider Webhook',
          EffectiveAt: event.OccurredAt,
          CommunicationLogID: event.CommunicationLogID ?? null,
          IPAddress: event.IPAddress ?? null,
          UserAgent: event.UserAgent ?? null,
        },
        contextUser,
      );
      return [
        {
          Principal: event.Principal,
          PreferenceID: null,
          SenderID: senderID,
          ChannelID: endpoint?.BaseMessageTypeID ?? null,
          State: 'Opted Out',
          ConsentAt: event.OccurredAt,
          Source: event.Source ?? 'Provider Webhook',
          CommunicationLogID: event.CommunicationLogID ?? null,
          IPAddress: event.IPAddress ?? null,
          UserAgent: event.UserAgent ?? null,
        },
      ];
    }

    // Rule 3: No Principal -> endpoint suppression only
    if (endpoint) {
      await this.createSuppressionIfAbsent(
        {
          CommunicationEndpointID: endpoint.ID,
          EntityID: null,
          RecordID: null,
          CommunicationSenderID: senderID,
          CommunicationPreferenceID: preferenceID,
          BaseMessageTypeID: endpoint.BaseMessageTypeID,
          Reason: 'User Unsubscribe',
          Source: event.Source ?? 'Provider Webhook',
          EffectiveAt: event.OccurredAt,
          CommunicationLogID: event.CommunicationLogID ?? null,
          IPAddress: event.IPAddress ?? null,
          UserAgent: event.UserAgent ?? null,
        },
        contextUser,
      );
    }

    return [];
  }

  private async upsertPrincipalPreferenceOptOut(
    event: NormalizedActivityEvent,
    preferenceID: string,
    senderID: string | null,
    contextUser: UserInfo,
  ): Promise<void> {
    if (!event.Principal) return;

    const md = this.getProvider();
    const canonical = this.resolveCanonicalPrincipalIds(
      event.Principal.EntityID,
      event.Principal.RecordID,
    );
    const canonicalEntityId = canonical.EntityID ?? event.Principal.EntityID;
    const canonicalRecordId = canonical.RecordID ?? event.Principal.RecordID;
    const recordIdFilter = BuildPrincipalRecordIdSqlFilter(
      'RecordID',
      canonicalEntityId,
      canonicalRecordId,
      md,
    );
    const senderClause = senderID
      ? `CommunicationSenderID='${EscapeSQLString(senderID)}'`
      : `CommunicationSenderID IS NULL`;
    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
      {
        EntityName: 'MJ: Communication Principal Preferences',
        ExtraFilter: `EntityID='${EscapeSQLString(canonicalEntityId)}' AND ${recordIdFilter} AND CommunicationPreferenceID='${EscapeSQLString(preferenceID)}' AND ${senderClause}`,
        ResultType: 'entity_object',
      },
      contextUser,
    );

    const existing =
      res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : undefined;
    // fls-guard: system-only audit log snapshot persisted internally, never egressed to a caller
    const previousValue = existing ? JSON.stringify(existing.GetAll()) : null;

    const pref =
      existing ??
      (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
        'MJ: Communication Principal Preferences',
        contextUser,
      ));

    if (!existing) {
      pref.EntityID = canonicalEntityId;
      pref.RecordID = canonicalRecordId;
      pref.CommunicationPreferenceID = preferenceID;
      pref.CommunicationSenderID = senderID;
    } else if (pref.RecordID !== canonicalRecordId) {
      pref.RecordID = canonicalRecordId;
    }

    pref.State = 'Opted Out';
    pref.ConfirmationToken = null;
    pref.ConfirmedAt = null;
    pref.ConsentSource = event.Source ?? 'Provider Webhook';
    pref.ConsentAt = event.OccurredAt;
    pref.CommunicationLogID = event.CommunicationLogID ?? null;
    pref.IPAddress = event.IPAddress ?? null;
    pref.UserAgent = event.UserAgent ?? null;

    if (!(await pref.Save())) {
      throw new Error(
        `Failed to save Principal Preference opt-out: ${
          pref.LatestResult?.CompleteMessage ?? 'unknown error'
        }`,
      );
    }

    await this.appendConsentAuditLog(
      {
        CommunicationPrincipalPreferenceID: pref.ID,
        Action: existing ? 'Updated' : 'Created',
        PreviousValue: previousValue,
        // fls-guard: system-only audit log snapshot persisted internally, never egressed to a caller
        NewValue: JSON.stringify(pref.GetAll()),
        event,
      },
      contextUser,
    );
  }

  private async appendConsentAuditLog(
    params: {
      CommunicationSuppressionID?: string;
      CommunicationPrincipalPreferenceID?: string;
      Action: MJCommunicationConsentAuditLogEntity['Action'];
      PreviousValue: string | null;
      NewValue: string;
      event: NormalizedActivityEvent;
    },
    contextUser: UserInfo,
  ): Promise<void> {
    const md = this.getProvider();
    const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>(
      'MJ: Communication Consent Audit Logs',
      contextUser,
    );
    audit.CommunicationSuppressionID = params.CommunicationSuppressionID ?? null;
    audit.CommunicationPrincipalPreferenceID =
      params.CommunicationPrincipalPreferenceID ?? null;
    audit.Action = params.Action;
    audit.PreviousValue = params.PreviousValue;
    audit.NewValue = params.NewValue;
    audit.Source = params.event.Source ?? 'Provider Webhook';
    audit.CommunicationLogID = params.event.CommunicationLogID ?? null;
    audit.IPAddress = params.event.IPAddress ?? null;
    audit.UserAgent = params.event.UserAgent ?? null;
    audit.ChangedAt = params.event.OccurredAt;

    if (!(await audit.Save())) {
      throw new Error(
        `Failed to save Consent Audit Log: ${
          audit.LatestResult?.CompleteMessage ?? 'unknown error'
        }`,
      );
    }
  }

  private async handleEngagement(
    event: NormalizedActivityEvent,
    endpoint: MJCommunicationEndpointEntity | undefined,
  ): Promise<void> {
    if (!endpoint || event.IsMachineEvent) return;
    if (!endpoint.LastEngagedAt || event.OccurredAt > endpoint.LastEngagedAt) {
      endpoint.LastEngagedAt = event.OccurredAt;
      await this.saveEndpoint(endpoint);
    }
  }

  private async saveEndpoint(endpoint: MJCommunicationEndpointEntity): Promise<void> {
    if (!(await endpoint.Save())) {
      throw new Error(
        `Failed to save Communication Endpoint ${endpoint.ID}: ${
          endpoint.LatestResult?.CompleteMessage ?? 'unknown error'
        }`,
      );
    }
  }

  /**
   * Creates an active suppression and its consent audit entry, unless an Active suppression with
   * the same scope, reason and policy already exists (then that one is returned and nothing is
   * written). For use by suppression policy drivers, which re-evaluate on every batch.
   *
   * @param fields - The suppression's scope (endpoint and/or principal, sender, preference,
   *   channel), reason, source and dates.
   * @returns The saved or existing suppression. Throws when the lookup or the save fails.
   */
  public async CreatePolicySuppression(
    fields: Parameters<CommsActivityWorker['createSuppression']>[0],
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionEntity | undefined> {
    return this.createSuppressionIfAbsent(fields, contextUser);
  }

  /**
   * Creates a suppression unless an Active one with exactly the same scope and reason already
   * exists. Used for state-change events (unsubscribe, policy cooldown) that can arrive more than
   * once for the same recipient, so repeats add no suppression or consent-audit row. A failed
   * lookup throws: the batch is retried rather than guessing.
   */
  private async createSuppressionIfAbsent(
    fields: Parameters<CommsActivityWorker['createSuppression']>[0],
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionEntity | undefined> {
    const existing = await this.findActiveSuppression(fields, contextUser);
    if (existing) {
      return existing;
    }
    return this.createSuppression(fields, contextUser);
  }

  private async findActiveSuppression(
    fields: Parameters<CommsActivityWorker['createSuppression']>[0],
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionEntity | undefined> {
    const md = this.getProvider();
    const { EntityID: canonicalEntityId, RecordID: canonicalRecordId } =
      this.resolveCanonicalPrincipalIds(fields.EntityID, fields.RecordID);
    const eq = (column: string, value: string | null | undefined): string =>
      value ? `${column}='${EscapeSQLString(value)}'` : `${column} IS NULL`;
    const recordIdFilter =
      canonicalEntityId && canonicalRecordId
        ? BuildPrincipalRecordIdSqlFilter('RecordID', canonicalEntityId, canonicalRecordId, md)
        : eq('RecordID', canonicalRecordId);
    const filter = [
      `Status='Active'`,
      `Reason='${EscapeSQLString(fields.Reason)}'`,
      eq('CommunicationEndpointID', fields.CommunicationEndpointID),
      eq('EntityID', canonicalEntityId),
      recordIdFilter,
      eq('CommunicationSenderID', fields.CommunicationSenderID),
      eq('CommunicationPreferenceID', fields.CommunicationPreferenceID),
      eq('CommunicationSuppressionPolicyID', fields.CommunicationSuppressionPolicyID),
    ].join(' AND ');
    const res = await this.getRunView().RunView<MJCommunicationSuppressionEntity>(
      {
        EntityName: 'MJ: Communication Suppressions',
        ExtraFilter: filter,
        // Exact-scope matches are a handful of rows at most; expiry is checked below.
        MaxRows: 50,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(
        `Failed to check for an existing Communication Suppression: ${res.ErrorMessage ?? 'unknown error'}`,
      );
    }
    // An expired suppression no longer blocks, so it does not count as existing.
    const now = Date.now();
    return (res.Results ?? []).find((r) => !r.ExpiresAt || r.ExpiresAt.getTime() > now);
  }

  private async createSuppression(
    fields: {
      CommunicationEndpointID?: string | null;
      EntityID?: string | null;
      RecordID?: string | null;
      CommunicationSenderID?: string | null;
      CommunicationPreferenceID?: string | null;
      BaseMessageTypeID?: string | null;
      Reason: MJCommunicationSuppressionEntity['Reason'];
      Source: MJCommunicationSuppressionEntity['Source'];
      EffectiveAt: Date;
      ExpiresAt?: Date | null;
      CommunicationLogID?: string | null;
      CommunicationSuppressionPolicyID?: string | null;
      IPAddress?: string | null;
      UserAgent?: string | null;
      Notes?: string | null;
    },
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionEntity | undefined> {
    const md = this.getProvider();
    const { EntityID: canonicalEntityId, RecordID: canonicalRecordId } =
      this.resolveCanonicalPrincipalIds(fields.EntityID, fields.RecordID);
    const suppression = await md.GetEntityObject<MJCommunicationSuppressionEntity>(
      'MJ: Communication Suppressions',
      contextUser,
    );
    suppression.CommunicationEndpointID = fields.CommunicationEndpointID ?? null;
    suppression.EntityID = canonicalEntityId;
    suppression.RecordID = canonicalRecordId;
    suppression.CommunicationSenderID = fields.CommunicationSenderID ?? null;
    suppression.CommunicationPreferenceID = fields.CommunicationPreferenceID ?? null;
    suppression.BaseMessageTypeID = fields.BaseMessageTypeID ?? null;
    suppression.Reason = fields.Reason;
    suppression.Source = fields.Source;
    suppression.Status = 'Active';
    suppression.EffectiveAt = fields.EffectiveAt;
    suppression.ExpiresAt = fields.ExpiresAt ?? null;
    suppression.CommunicationLogID = fields.CommunicationLogID ?? null;
    suppression.CommunicationSuppressionPolicyID =
      fields.CommunicationSuppressionPolicyID ?? null;
    suppression.IPAddress = fields.IPAddress ?? null;
    suppression.UserAgent = fields.UserAgent ?? null;
    suppression.Notes = fields.Notes ?? null;

    if (!(await suppression.Save())) {
      throw new Error(
        `Failed to save Communication Suppression: ${
          suppression.LatestResult?.CompleteMessage ?? 'unknown error'
        }`,
      );
    }

    await this.appendConsentAuditLog(
      {
        CommunicationSuppressionID: suppression.ID,
        Action: 'Created',
        PreviousValue: null,
        // fls-guard: system-only audit log snapshot persisted internally, never egressed to a caller
        NewValue: JSON.stringify(suppression.GetAll()),
        event: {
          Source: fields.Source,
          CommunicationLogID: fields.CommunicationLogID ?? undefined,
          IPAddress: fields.IPAddress ?? undefined,
          UserAgent: fields.UserAgent ?? undefined,
          OccurredAt: fields.EffectiveAt,
        } as NormalizedActivityEvent,
      },
      contextUser,
    );

    return suppression;
  }

  private async persistActivityRow(
    event: NormalizedActivityEvent,
    contextUser: UserInfo,
  ): Promise<void> {
    const md = this.getProvider();
    const activity = await md.GetEntityObject<MJCommunicationActivityEntity>(
      'MJ: Communication Activities',
      contextUser,
    );
    activity.CommunicationLogID = event.CommunicationLogID ?? null;
    activity.CommunicationEndpointID = event.CommunicationEndpointID ?? null;
    activity.CommunicationSenderID = event.CommunicationSenderID ?? null;
    activity.CommunicationProviderID = event.CommunicationProviderID;
    activity.EventType = event.EventType;
    activity.OccurredAt = event.OccurredAt;
    activity.ReceivedAt = new Date();
    activity.ProviderEventID = event.ProviderEventID ?? null;
    activity.ProviderMessageID = event.ProviderMessageID ?? null;
    // A provider can report a clicked URL longer than the column holds. Keep the event and
    // shorten the URL, so the save does not fail and the work item is not retried for good.
    activity.TargetURL = event.TargetURL ? event.TargetURL.slice(0, ACTIVITY_TARGET_URL_MAX_LENGTH) : null;
    activity.BounceCode = event.BounceCode ?? null;
    activity.BounceReason = event.BounceReason ?? null;
    activity.IsMachineEvent = event.IsMachineEvent;
    activity.IPAddress = event.IPAddress ?? null;
    activity.UserAgent = event.UserAgent ?? null;
    activity.CorrelationData = event.CorrelationData
      ? JSON.stringify(event.CorrelationData)
      : null;
    activity.RawPayload = event.RawPayload ? JSON.stringify(event.RawPayload) : null;

    if (!(await activity.Save())) {
      LogError(
        `Failed to save Communication Activity: ${
          activity.LatestResult?.CompleteMessage ?? 'unknown error'
        }`,
      );
    }
  }

  private async dispatchDriverHooks(
    events: NormalizedActivityEvent[],
    contextUser: UserInfo,
  ): Promise<void> {
    if (events.length === 0) return;

    const byEntity = new UUIDMap<NormalizedActivityEvent[]>();
    for (const ev of events) {
      if (!ev.Principal?.EntityID) continue;
      const list = byEntity.Get(ev.Principal.EntityID) ?? [];
      list.push(ev);
      byEntity.Set(ev.Principal.EntityID, list);
    }

    for (const [entityID, entityEvents] of byEntity) {
      try {
        // Inside the try: a driver this server does not have throws. The events are already committed,
        // so that must not fail the batch, and it must not go unreported either.
        const driver = CreatePrincipalDriver(entityID);
        await driver?.OnActivity(entityEvents, contextUser);
      } catch (err) {
        LogError(
          `CommsActivityWorker principal driver hook failed (${entityID}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const activePolicies = CommunicationEngineBase.Instance.SuppressionPolicies.filter(
      (p) => p.Status === 'Active',
    );
    let ranSoftBouncePolicy = false;
    for (const policy of activePolicies) {
      if (policy.DriverClass === 'SoftBounceThresholdPolicy' || policy.Name === 'SoftBounceThresholdPolicy') {
        ranSoftBouncePolicy = true;
      }
      let driver =
        MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationSuppressionPolicy>(
          BaseCommunicationSuppressionPolicy,
          policy.DriverClass,
        );
      if (!driver && policy.DriverClass === 'SoftBounceThresholdPolicy') {
        driver = new SoftBounceThresholdPolicy();
      }
      if (!driver || typeof driver.Evaluate !== 'function') continue;

      let params: Record<string, unknown> = {};
      if (policy.Parameters) {
        try {
          params = JSON.parse(policy.Parameters) as Record<string, unknown>;
        } catch {
          params = {};
        }
      }
      try {
        await driver.Evaluate(events, params, contextUser);
      } catch (err) {
        LogError(
          `CommsActivityWorker policy driver '${policy.DriverClass}' failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (!ranSoftBouncePolicy && events.some((e) => e.EventType === 'Soft Bounce')) {
      try {
        await new SoftBounceThresholdPolicy().Evaluate(events, {}, contextUser);
      } catch (err) {
        LogError(
          `CommsActivityWorker default SoftBounceThresholdPolicy failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  private async findEndpointForErasure(
    endpointIdOrAddress: string,
    channelID: string,
    contextUser: UserInfo,
  ): Promise<MJCommunicationEndpointEntity | undefined> {
    const trimmed = endpointIdOrAddress.trim();
    if (!trimmed) return undefined;

    const rv = this.getRunView();
    if (UUID_REGEX.test(trimmed)) {
      const byId = await rv.RunView<MJCommunicationEndpointEntity>(
        {
          EntityName: 'MJ: Communication Endpoints',
          ExtraFilter: `ID='${EscapeSQLString(trimmed)}'`,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (byId.Success && byId.Results.length > 0) {
        return byId.Results[0];
      }
    }

    const channelType = CommunicationEngineBase.Instance.BaseMessageTypes.find((t) =>
      UUIDsEqual(t.ID, channelID),
    )?.Type;
    const norm = NormalizeEndpointAddress(trimmed, channelType);
    const hash = norm?.ValueHash ?? ComputeEndpointHash(trimmed.toLowerCase());
    const byHash = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(channelID)}' AND ValueHash='${EscapeSQLString(hash)}'`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    return byHash.Success && byHash.Results.length > 0 ? byHash.Results[0] : undefined;
  }

  /**
   * Clears personal data from every log {@link BuildErasableLogFilter} ties to the endpoint, and
   * only the columns that are the endpoint's on each (see {@link clearLogPersonalData}). Only logs
   * the filter still matches are read, so a repeat pass is cheap.
   *
   * Logs are read and saved as the system user ({@link ResolveErasureLogUser}), each save inside
   * the erasure scope for that log: an inbound log accepts no other write than the ingress
   * pipeline's and this one, and erasure must reach every log of the endpoint whatever rows the
   * caller's own role can see. The caller is authorized before this runs.
   */
  private async scrubLogsForEndpoint(
    endpointID: string,
    address: string | undefined,
    contextUser: UserInfo,
  ): Promise<number> {
    const logUser = await ResolveErasureLogUser(this.getProvider(), contextUser);
    return this.scrubInPages<MJCommunicationLogEntity>(
      'MJ: Communication Logs',
      BuildErasableLogFilter(endpointID, address),
      'communication logs',
      logUser,
      async (log) => {
        if (!clearLogPersonalData(log, endpointID, address)) {
          return false;
        }
        if (!(await RunWithTrustedCommsErasure(log, () => log.Save()))) {
          throw new Error(`Erasure could not scrub communication log ${log.ID}: ${log.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return true;
      },
    );
  }

  private async scrubActivitiesForEndpoint(
    endpointID: string,
    contextUser: UserInfo,
  ): Promise<number> {
    // Only activities still holding a scrubbable column are read, so a repeat pass reads nothing.
    return this.scrubInPages<MJCommunicationActivityEntity>(
      'MJ: Communication Activities',
      BuildErasableActivityFilter(endpointID),
      'communication activities',
      contextUser,
      async (activity) => {
        const hasData =
          activity.IPAddress !== null ||
          activity.UserAgent !== null ||
          activity.RawPayload !== null ||
          activity.CorrelationData !== null;
        if (!hasData) {
          return false;
        }
        activity.IPAddress = null;
        activity.UserAgent = null;
        activity.RawPayload = null;
        activity.CorrelationData = null;
        if (!(await activity.Save())) {
          throw new Error(`Erasure could not scrub communication activity ${activity.ID}: ${activity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return true;
      },
    );
  }

  /**
   * Walks every row matching `filter` in primary-key order, {@link ERASURE_PAGE_SIZE} at a time,
   * and scrubs each one. Paging is by key, not offset: scrubbed rows drop out of the filter, and
   * an offset would then skip rows. Without paging the entity's `UserViewMaxRows` would silently
   * cap the read and leave personal data behind on an endpoint reported as erased.
   * @returns how many rows `scrub` reported as changed.
   */
  private async scrubInPages<T extends BaseEntity>(
    entityName: string,
    filter: string,
    what: string,
    contextUser: UserInfo,
    scrub: (row: T) => Promise<boolean>,
  ): Promise<number> {
    const rv = this.getRunView();
    let scrubbedCount = 0;
    let afterKey: CompositeKey | undefined;
    for (;;) {
      const res = await rv.RunView<T>(
        {
          EntityName: entityName,
          ExtraFilter: filter,
          ResultType: 'entity_object',
          MaxRows: ERASURE_PAGE_SIZE,
          ...(afterKey ? { AfterKey: afterKey } : {}),
          // Erasure must see the rows as they are now, not a cached result from before a send.
          BypassCache: true,
        },
        contextUser,
      );
      if (!res.Success) {
        throw new Error(`Erasure could not read the endpoint's ${what}: ${res.ErrorMessage ?? 'RunView failed'}`);
      }
      for (const row of res.Results) {
        if (await scrub(row)) {
          scrubbedCount++;
        }
      }
      if (res.Results.length < ERASURE_PAGE_SIZE) {
        return scrubbedCount;
      }
      afterKey = res.Results[res.Results.length - 1].PrimaryKey;
    }
  }
}

/** Rows read per page while scrubbing: large enough to keep round trips few, small enough to bound memory for an endpoint with a long history. */
const ERASURE_PAGE_SIZE = 500;

/**
 * The user erasure reads and scrubs communication logs as: the system user, or `caller` in a
 * process that has none. Erasure is the server's own work once the caller is authorized, and it
 * has to reach every log of the endpoint, including inbound logs only the system user may write
 * and logs a row filter on the caller's role would hide. The dry-run count uses the same user so
 * it counts the logs the real run will scrub.
 */
export async function ResolveErasureLogUser(provider: IMetadataProvider, caller: UserInfo): Promise<UserInfo> {
  return WellKnownUserSource.Instance.GetSystemUserOr(provider, caller);
}

/**
 * `MJ: Communication Logs` columns erasure nulls on a log whose content is the endpoint's: a
 * message sent to it, or an inbound message it sent. `SenderAddress` is handled separately.
 */
const ERASED_CONTENT_LOG_COLUMNS = ['RecipientAddress', 'CorrelationData', 'DeferredPayload', 'MessageContent'] as const;

/**
 * Filter for the logs an erasure of this endpoint has still to scrub. Used both to read the logs
 * erasure works on and for the dry-run count, so the two cannot drift. Each way a log can be the
 * endpoint's is tied to the direction in which that makes the endpoint a party:
 *
 * - linked by `CommunicationEndpointID`: a message sent to the endpoint, or an inbound message
 *   from it. Matches while a content column is populated or, on an inbound log, while it still
 *   holds the sender address. The organization's sender address on an outbound log is kept, so
 *   an already-scrubbed outbound log is not read again.
 * - an outbound log (`Direction='Sending'`) addressed to the endpoint's address, in
 *   `RecipientAddress` or, for a classic send written before `StartLog` recorded it, as the `To`
 *   value of its `MessageContent` JSON. Matches while a content column is populated.
 * - any log whose `SenderAddress` is the address. On an inbound log the whole message is the
 *   endpoint's; on an outbound log only that address is, because the message went to someone else.
 *
 * An inbound message sent TO the address is another person's message and never matches.
 */
export function BuildErasableLogFilter(endpointID: string, address: string | undefined): string {
  const linkedToEndpoint = `CommunicationEndpointID='${EscapeSQLString(endpointID)}'`;
  const contentPopulated = ERASED_CONTENT_LOG_COLUMNS.map((column) => `${column} IS NOT NULL`).join(' OR ');
  const linked = `(${linkedToEndpoint} AND (${contentPopulated} OR (Direction='Receiving' AND SenderAddress IS NOT NULL)))`;
  if (!address) {
    return linked;
  }
  const quoted = `'${EscapeSQLString(address)}'`;
  const sentToAddress = `(Direction='Sending' AND (LOWER(RecipientAddress)=${quoted} OR ${buildMessageContentRecipientClause(address)}) AND (${contentPopulated}))`;
  return `${linked} OR ${sentToAddress} OR LOWER(SenderAddress)=${quoted}`;
}

/** `"to":"<address>"` as it appears in a lower-cased `MessageContent` written with `JSON.stringify`. */
function messageContentRecipientNeedle(address: string): string {
  return `"to":"${JSON.stringify(address.toLowerCase()).slice(1, -1)}"`;
}

/**
 * Matches a log whose `MessageContent` JSON names `address` as its `To` value. `MessageContent` is
 * written with `JSON.stringify`, so the pair appears as `"To":"<address>"` with no spaces; the
 * comparison is lower-cased because an address is stored as the caller typed it.
 */
function buildMessageContentRecipientClause(address: string): string {
  // `!` is the LIKE escape character: it and the wildcards are escaped so they match literally.
  const likeLiteral = messageContentRecipientNeedle(address).replace(/[!%_[]/g, (wildcard) => `!${wildcard}`);
  return `LOWER(MessageContent) LIKE '%${EscapeSQLString(likeLiteral)}%' ESCAPE '!'`;
}

/** `MJ: Communication Activities` columns erasure nulls. All are nullable. */
const ERASABLE_ACTIVITY_COLUMNS = ['IPAddress', 'UserAgent', 'RawPayload', 'CorrelationData'] as const satisfies ReadonlyArray<
  keyof MJCommunicationActivityEntity
>;

/** Filter for the endpoint's activities that still hold a column erasure nulls (read and dry-run count). */
export function BuildErasableActivityFilter(endpointID: string): string {
  const stillPopulated = ERASABLE_ACTIVITY_COLUMNS.map((column) => `${column} IS NOT NULL`);
  return `CommunicationEndpointID='${EscapeSQLString(endpointID)}' AND (${stillPopulated.join(' OR ')})`;
}

/** What of a log is the erased endpoint's, decided the same way {@link BuildErasableLogFilter} selects it. */
function describeEndpointOwnership(
  log: MJCommunicationLogEntity,
  endpointID: string,
  address: string | undefined,
): { Content: boolean; Sender: boolean } {
  const linked = Boolean(log.CommunicationEndpointID) && UUIDsEqual(log.CommunicationEndpointID, endpointID);
  const inbound = log.Direction === 'Receiving';
  const matchesAddress = (value: string | null | undefined): boolean =>
    Boolean(address) && typeof value === 'string' && value.trim().toLowerCase() === address;
  const senderIsAddress = matchesAddress(log.SenderAddress);
  const sentToAddress =
    !inbound &&
    Boolean(address) &&
    (matchesAddress(log.RecipientAddress) ||
      (log.MessageContent ?? '').toLowerCase().includes(messageContentRecipientNeedle(address ?? '')));
  // Only null means "no sender to clear": an empty string still matches `SenderAddress IS NOT NULL`
  // and must be cleared, or a linked inbound log is selected on every pass.
  const hasSender = log.SenderAddress !== null && log.SenderAddress !== undefined;
  return {
    // A message sent to the endpoint, or an inbound message from it.
    Content: linked || sentToAddress || (inbound && senderIsAddress),
    // The address itself, or the sender of an inbound log linked to the endpoint. On a message
    // sent TO the endpoint the sender is the organization, and its address is kept.
    Sender: hasSender && (senderIsAddress || (inbound && linked)),
  };
}

/**
 * Nulls, in memory, the columns of the log that are the endpoint's. On a message the endpoint's
 * address sent to someone else that is the sender address alone: the recipient, the content and a
 * pending payload are the other person's. Returns false when there was nothing to clear.
 */
function clearLogPersonalData(
  log: MJCommunicationLogEntity,
  endpointID: string,
  address: string | undefined,
): boolean {
  const owns = describeEndpointOwnership(log, endpointID, address);
  const hasContent =
    owns.Content &&
    (log.RecipientAddress !== null || log.CorrelationData !== null || log.DeferredPayload !== null || log.MessageContent !== null);
  if (!hasContent && !owns.Sender) {
    return false;
  }
  if (hasContent) {
    log.RecipientAddress = null;
    log.CorrelationData = null;
    // A deferred message not yet sent holds its rendered body, which can carry personal data.
    log.DeferredPayload = null;
    // From / To / Subject / Body of the message as it was sent or received.
    log.MessageContent = null;
  }
  if (owns.Sender) {
    log.SenderAddress = null;
  }
  return true;
}

interface TransactionalProvider {
  BeginTransaction(): Promise<void>;
  CommitTransaction(): Promise<void>;
  RollbackTransaction(): Promise<void>;
}

function isTransactionalProvider(provider: unknown): provider is TransactionalProvider {
  return (
    typeof provider === 'object' &&
    provider !== null &&
    'BeginTransaction' in provider &&
    typeof (provider as { BeginTransaction?: unknown }).BeginTransaction === 'function' &&
    'CommitTransaction' in provider &&
    typeof (provider as { CommitTransaction?: unknown }).CommitTransaction === 'function' &&
    'RollbackTransaction' in provider &&
    typeof (provider as { RollbackTransaction?: unknown }).RollbackTransaction === 'function'
  );
}

/**
 * Built-in policy driver for `SoftBounceThresholdPolicy`: evaluates soft-bounce
 * counts against the configured threshold and creates a cooldown `Policy` suppression.
 */
@RegisterClass(BaseCommunicationSuppressionPolicy, 'SoftBounceThresholdPolicy')
export class SoftBounceThresholdPolicy extends BaseCommunicationSuppressionPolicy {
  public async Evaluate(
    events: NormalizedActivityEvent[],
    parameters: Record<string, unknown>,
    contextUser: UserInfo,
  ): Promise<void> {
    const softBounces = events.filter((e) => e.EventType === 'Soft Bounce' && e.CommunicationEndpointID);
    if (softBounces.length === 0) return;

    const thresholdCandidate = parameters.threshold ?? parameters.Threshold;
    const threshold =
      typeof thresholdCandidate === 'number' && thresholdCandidate > 0
        ? thresholdCandidate
        : DEFAULT_SOFT_BOUNCE_THRESHOLD;

    const expiryCandidate = parameters.cooldownDays ?? parameters.ExpiryDays;
    const expiryDays =
      typeof expiryCandidate === 'number' && expiryCandidate > 0
        ? expiryCandidate
        : DEFAULT_SOFT_BOUNCE_EXPIRY_DAYS;

    const policyId =
      CommunicationEngineBase.Instance.SuppressionPolicies.find(
        (p) =>
          p.Status === 'Active' &&
          (p.DriverClass === 'SoftBounceThresholdPolicy' || p.Name === 'SoftBounceThresholdPolicy'),
      )?.ID ?? null;
    if (!policyId) {
      // CK_CommunicationSuppression_PolicyLink requires a PolicyID when Reason = 'Policy', so
      // without an Active policy row there is nothing to link to. Say so once per batch rather
      // than dropping the cooldown silently.
      LogStatus(
        `SoftBounceThresholdPolicy: ${softBounces.length} soft bounce(s) in this batch, but no Active ` +
          `'SoftBounceThresholdPolicy' row exists in MJ: Communication Suppression Policies, so ` +
          `soft-bounce cooldown suppression is disabled.`,
      );
      return;
    }

    const endpointIds = Array.from(
      new Set(softBounces.map((e) => e.CommunicationEndpointID as string)),
    );
    const rv = RunView.FromMetadataProvider(CommunicationEngineBase.Instance.ProviderToUse);
    const quoted = endpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const epRes = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `ID IN (${quoted})`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!epRes.Success) {
      throw new Error(
        `SoftBounceThresholdPolicy could not load endpoints: ${epRes.ErrorMessage ?? 'unknown error'}`,
      );
    }

    const epMap = new UUIDMap<MJCommunicationEndpointEntity>();
    for (const ep of epRes.Results) {
      epMap.Set(ep.ID, ep);
    }

    const seenEndpoints = new Set<string>();
    const worker = new CommsActivityWorker();
    for (const ev of softBounces) {
      const epId = ev.CommunicationEndpointID as string;
      const key = epId.toLowerCase();
      if (seenEndpoints.has(key)) continue;
      const endpoint = epMap.Get(epId);
      if (!endpoint || endpoint.SoftBounceCount < threshold) continue;

      seenEndpoints.add(key);
      const expiresAt = new Date(ev.OccurredAt.getTime() + expiryDays * MS_PER_DAY);
      await worker.CreatePolicySuppression(
        {
          CommunicationEndpointID: endpoint.ID,
          BaseMessageTypeID: endpoint.BaseMessageTypeID,
          Reason: 'Policy',
          Source: 'Policy',
          EffectiveAt: ev.OccurredAt,
          ExpiresAt: expiresAt,
          CommunicationLogID: ev.CommunicationLogID ?? null,
          CommunicationSuppressionPolicyID: policyId,
          Notes: `Auto-suppressed after ${endpoint.SoftBounceCount} soft bounces`,
        },
        contextUser,
      );
    }
  }
}
