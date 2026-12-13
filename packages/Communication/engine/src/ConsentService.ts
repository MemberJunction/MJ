import { randomUUID } from 'node:crypto';
import {
  BaseCommunicationConsentBridge,
  CommunicationEngineBase,
  ConsentBridgeEvaluationContext,
  ConsentChangedNotification,
  ExternalConsentEvaluationResult,
  MessageClass,
  PreferenceState,
  PrincipalRecordRef,
} from '@memberjunction/communication-types';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationPrincipalPreferenceEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, MJGlobal, UUIDsEqual } from '@memberjunction/global';

/** Source value derived from `MJ: Communication Principal Preferences`.`ConsentSource`. */
export type ConsentCaptureSource = MJCommunicationPrincipalPreferenceEntity['ConsentSource'];
/** Audit source derived from `MJ: Communication Consent Audit Logs`.`Source`. */
export type ConsentAuditSource = MJCommunicationConsentAuditLogEntity['Source'];
/** Opt-in method derived from `MJ: Communication Principal Preferences`.`OptInMethod`. */
export type ConsentOptInMethod = NonNullable<MJCommunicationPrincipalPreferenceEntity['OptInMethod']>;

/** Input to {@link ConsentService.InitiateDoubleOptIn}. */
export interface InitiateDoubleOptInParams {
  /** Principal `MJ: Entities` ID. */
  EntityID: string;
  /** Principal record primary key value. */
  RecordID: string;
  /** Target `MJ: Communication Preferences` ID. */
  CommunicationPreferenceID: string;
  /** Optional sender scope (`MJ: Communication Senders` ID), or `null` for global. */
  CommunicationSenderID?: string | null;
  /** Consent capture source (defaults to `'Preference Center'`). */
  Source?: ConsentCaptureSource;
  /** Request IP address for audit trail. */
  IPAddress?: string;
  /** Request User-Agent for audit trail. */
  UserAgent?: string;
  /** Optional originating `MJ: Communication Logs` ID. */
  CommunicationLogID?: string | null;
  /** Optional exact timestamp for deterministic testing (defaults to current UTC time). */
  ConsentAt?: Date;
  /** Exact consent text presented to the recipient. */
  ConsentText?: string | null;
  /** Acting user context. */
  ContextUser: UserInfo;
  /** Optional metadata provider override. */
  Provider?: IMetadataProvider;
  /** Optional bridge key when initiated by an external consent bridge (loop prevention). */
  OriginBridgeKey?: string;
}

/** Result returned by {@link ConsentService.InitiateDoubleOptIn}. */
export interface InitiateDoubleOptInResult {
  Success: boolean;
  PreferenceID: string;
  ConfirmationToken: string;
  Preference: MJCommunicationPrincipalPreferenceEntity;
  ErrorMessage?: string;
}

/** Input to {@link ConsentService.RecordPublicConsent}. */
export interface RecordPublicConsentParams {
  EntityID: string;
  RecordID: string;
  CommunicationPreferenceID: string;
  CommunicationSenderID?: string | null;
  State: 'Opted In' | 'Opted Out';
  OptInMethod?: ConsentOptInMethod;
  Source?: ConsentCaptureSource;
  IPAddress?: string;
  UserAgent?: string;
  CommunicationLogID?: string | null;
  ConsentAt?: Date;
  ConsentText?: string | null;
  ExpiresAt?: Date | null;
  ChannelID?: string | null;
  EntityName?: string;
  OriginBridgeKey?: string;
  ForceOverwrite?: boolean;
  SuppressBridgeBroadcast?: boolean;
  ContextUser: UserInfo;
  Provider?: IMetadataProvider;
}

/** Result returned by {@link ConsentService.RecordPublicConsent}. */
export interface RecordPublicConsentResult {
  Success: boolean;
  PreferenceID: string;
  State: PreferenceState;
  SkippedAsStale?: boolean;
  Preference: MJCommunicationPrincipalPreferenceEntity;
  ErrorMessage?: string;
}

/** Single entry supplied to {@link ConsentService.BulkImportConsent}. */
export interface BulkImportConsentItem {
  EntityID: string;
  RecordID: string;
  CommunicationPreferenceID: string;
  CommunicationSenderID?: string | null;
  State: PreferenceState;
  ConsentAt: Date | string;
  Source?: ConsentCaptureSource;
  OptInMethod?: ConsentOptInMethod;
  IPAddress?: string;
  UserAgent?: string;
  ConsentText?: string | null;
  ExpiresAt?: Date | null;
  ExternalReferenceID?: string;
}

/** Input to {@link ConsentService.BulkImportConsent}. */
export interface BulkImportConsentParams {
  Items: BulkImportConsentItem[];
  OriginBridgeKey?: string;
  SuppressBridgeBroadcast?: boolean;
  ContextUser: UserInfo;
  Provider?: IMetadataProvider;
}

/** Result returned by {@link ConsentService.BulkImportConsent}. */
export interface BulkImportConsentResult {
  Success: boolean;
  TotalCount: number;
  ImportedCount: number;
  AuditEntriesWritten: number;
  SkippedStaleCount: number;
  Errors: Array<{ Index: number; ErrorMessage: string }>;
}

/** Input to {@link ConsentService.SyncExternalConsent}. */
export interface SyncExternalConsentParams {
  Principal: PrincipalRecordRef;
  EntityName?: string;
  CommunicationPreferenceID?: string | null;
  CommunicationSenderID?: string | null;
  ChannelID?: string;
  MessageClass?: MessageClass;
  /**
   * Direction of sync:
   * - `'Inbound'`: reads registered bridges via `EvaluateExternalConsent` and applies newer
   *   authoritative decisions into MJ without echoing back to the originating bridge.
   * - `'Outbound'`: dispatches `Notification` to registered bridges whose `BridgeKey` !== `OriginBridgeKey`.
   * - `'Both'` (default): runs inbound evaluation first, then broadcasts changes if applicable.
   */
  Direction?: 'Inbound' | 'Outbound' | 'Both';
  /** Outbound change notification to propagate when `Direction` is `'Outbound'` or `'Both'`. */
  Notification?: ConsentChangedNotification;
  ContextUser: UserInfo;
  Provider?: IMetadataProvider;
}

/** Result returned by {@link ConsentService.SyncExternalConsent}. */
export interface SyncExternalConsentResult {
  Success: boolean;
  EvaluatedBridges: string[];
  NotifiedBridges: string[];
  SkippedOriginBridgeKey?: string;
  AppliedExternalChanges: number;
  SkippedStaleExternal: number;
  Errors: Array<{ BridgeKey: string; ErrorMessage: string }>;
}

/**
 * Discovers every registered {@link BaseCommunicationConsentBridge} implementation via
 * `MJGlobal.Instance.ClassFactory` without holding any schema- or domain-specific references.
 */
export function DiscoverRegisteredConsentBridges(
  entityID?: string,
  entityName?: string,
): BaseCommunicationConsentBridge[] {
  const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCommunicationConsentBridge);
  const seenKeys = new Set<string>();
  const bridges: BaseCommunicationConsentBridge[] = [];

  for (const reg of registrations) {
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationConsentBridge>(
      BaseCommunicationConsentBridge,
      reg.Key,
    );
    if (!instance || !instance.BridgeKey) continue;
    const normalizedKey = instance.BridgeKey.trim().toLowerCase();
    if (!normalizedKey || seenKeys.has(normalizedKey)) continue;
    if (entityID && !instance.AppliesToEntity(entityID, entityName)) continue;
    seenKeys.add(normalizedKey);
    bridges.push(instance);
  }

  return bridges;
}

/**
 * Coordinates double opt-in initiation, public consent capture, timestamp-ordered historical consent
 * bulk imports, and generic `BaseCommunicationConsentBridge` synchronization with `OriginBridgeKey`
 * loop prevention and recency enforcement.
 */
export class ConsentService {
  /**
   * Discovers registered consent bridges matching an entity via `ClassFactory`.
   */
  public DiscoverConsentBridges(
    entityID?: string,
    entityName?: string,
  ): BaseCommunicationConsentBridge[] {
    return DiscoverRegisteredConsentBridges(entityID, entityName);
  }

  /**
   * Creates or resets a `Pending` Double Opt-In `MJ: Communication Principal Preferences` record
   * with a fresh UUID `ConfirmationToken`, and records an entry in `MJ: Communication Consent Audit Logs`.
   */
  public async InitiateDoubleOptIn(params: InitiateDoubleOptInParams): Promise<InitiateDoubleOptInResult> {
    const md = this.resolveProvider(params.Provider);
    const now = params.ConsentAt ?? new Date();
    const token = randomUUID();
    const source: ConsentCaptureSource = params.Source ?? 'Preference Center';

    const existing = await this.findExistingPrincipalPreference(
      params.EntityID,
      params.RecordID,
      params.CommunicationPreferenceID,
      params.CommunicationSenderID ?? null,
      params.ContextUser,
      md,
    );

    const isUpdate = Boolean(existing);
    const previousSnapshot = existing
      ? JSON.stringify({
          State: existing.State,
          OptInMethod: existing.OptInMethod,
          ConsentAt: existing.ConsentAt?.toISOString() ?? null,
          ConfirmedAt: existing.ConfirmedAt?.toISOString() ?? null,
        })
      : null;

    const pref = existing ?? await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
      'MJ: Communication Principal Preferences',
      params.ContextUser,
    );

    pref.EntityID = params.EntityID;
    pref.RecordID = params.RecordID;
    pref.CommunicationPreferenceID = params.CommunicationPreferenceID;
    pref.CommunicationSenderID = params.CommunicationSenderID ?? null;
    pref.State = 'Pending';
    pref.OptInMethod = 'Double';
    pref.ConfirmationToken = token;
    pref.ConfirmedAt = null;
    pref.ConsentSource = source;
    pref.ConsentAt = now;
    pref.ConsentText = params.ConsentText ?? null;
    pref.CommunicationLogID = params.CommunicationLogID ?? null;
    pref.IPAddress = params.IPAddress ?? null;
    pref.UserAgent = params.UserAgent ?? null;
    pref.ChangedByUserID = null;

    if (!(await pref.Save())) {
      const err = pref.LatestResult?.CompleteMessage || 'Failed to save pending double opt-in preference';
      throw new Error(err);
    }

    await this.writePreferenceAuditLog(
      {
        PreferenceID: pref.ID,
        Action: isUpdate ? 'Updated' : 'Created',
        PreviousValue: previousSnapshot,
        NewValue: JSON.stringify({
          State: 'Pending',
          OptInMethod: 'Double',
          ConsentSource: source,
          ConsentAt: now.toISOString(),
        }),
        Source: source,
        CommunicationLogID: params.CommunicationLogID ?? null,
        IPAddress: params.IPAddress ?? null,
        UserAgent: params.UserAgent ?? null,
        ChangedAt: now,
      },
      params.ContextUser,
      md,
    );

    return {
      Success: true,
      PreferenceID: pref.ID,
      ConfirmationToken: token,
      Preference: pref,
    };
  }

  /**
   * Records an explicit public or API consent decision (`Opted In` or `Opted Out`) cleanly into
   * `MJ: Communication Principal Preferences` and `MJ: Communication Consent Audit Logs`, enforcing
   * timestamp recency and notifying external bridges (while honoring `OriginBridgeKey` loop exclusion).
   */
  public async RecordPublicConsent(params: RecordPublicConsentParams): Promise<RecordPublicConsentResult> {
    const md = this.resolveProvider(params.Provider);
    const consentAt = params.ConsentAt ?? new Date();
    const source: ConsentCaptureSource = params.Source ?? 'Signup Form';
    const optInMethod: ConsentOptInMethod = params.OptInMethod ?? 'Single';

    const existing = await this.findExistingPrincipalPreference(
      params.EntityID,
      params.RecordID,
      params.CommunicationPreferenceID,
      params.CommunicationSenderID ?? null,
      params.ContextUser,
      md,
    );

    if (
      existing &&
      !params.ForceOverwrite &&
      existing.ConsentAt &&
      existing.ConsentAt.getTime() > consentAt.getTime()
    ) {
      return {
        Success: true,
        PreferenceID: existing.ID,
        State: existing.State,
        SkippedAsStale: true,
        Preference: existing,
      };
    }

    const isUpdate = Boolean(existing);
    const previousSnapshot = existing
      ? JSON.stringify({
          State: existing.State,
          OptInMethod: existing.OptInMethod,
          ConsentSource: existing.ConsentSource,
          ConsentAt: existing.ConsentAt?.toISOString() ?? null,
          ConfirmedAt: existing.ConfirmedAt?.toISOString() ?? null,
        })
      : null;

    const pref = existing ?? await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
      'MJ: Communication Principal Preferences',
      params.ContextUser,
    );

    pref.EntityID = params.EntityID;
    pref.RecordID = params.RecordID;
    pref.CommunicationPreferenceID = params.CommunicationPreferenceID;
    pref.CommunicationSenderID = params.CommunicationSenderID ?? null;
    pref.State = params.State;
    pref.OptInMethod = optInMethod;
    pref.ConfirmationToken = null;
    pref.ConfirmedAt = params.State === 'Opted In' ? consentAt : null;
    pref.ConsentSource = source;
    pref.ConsentAt = consentAt;
    pref.ConsentText = params.ConsentText ?? null;
    pref.ExpiresAt = params.ExpiresAt ?? null;
    pref.CommunicationLogID = params.CommunicationLogID ?? null;
    pref.IPAddress = params.IPAddress ?? null;
    pref.UserAgent = params.UserAgent ?? null;
    pref.ChangedByUserID = null;

    if (!(await pref.Save())) {
      const err = pref.LatestResult?.CompleteMessage || 'Failed to save public consent preference';
      throw new Error(err);
    }

    await this.writePreferenceAuditLog(
      {
        PreferenceID: pref.ID,
        Action: isUpdate ? 'Updated' : 'Created',
        PreviousValue: previousSnapshot,
        NewValue: JSON.stringify({
          State: params.State,
          OptInMethod: optInMethod,
          ConsentSource: source,
          ConsentAt: consentAt.toISOString(),
          OriginBridgeKey: params.OriginBridgeKey ?? null,
        }),
        Source: source,
        CommunicationLogID: params.CommunicationLogID ?? null,
        IPAddress: params.IPAddress ?? null,
        UserAgent: params.UserAgent ?? null,
        ChangedAt: consentAt,
      },
      params.ContextUser,
      md,
    );

    if (!params.SuppressBridgeBroadcast) {
      await this.broadcastConsentChanged(
        {
          Principal: { EntityID: params.EntityID, RecordID: params.RecordID },
          EntityName: params.EntityName,
          State: params.State,
          CommunicationPreferenceID: params.CommunicationPreferenceID,
          CommunicationSenderID: params.CommunicationSenderID ?? null,
          ChannelID: params.ChannelID ?? null,
          ChangedAt: consentAt,
          Source: source,
          OriginBridgeKey: params.OriginBridgeKey ?? 'mj-core',
          ContextUser: params.ContextUser,
          Provider: md,
        },
      );
    }

    return {
      Success: true,
      PreferenceID: pref.ID,
      State: pref.State,
      Preference: pref,
    };
  }

  /**
   * Ingests historical consent decisions in strict ascending timestamp order into
   * `MJ: Communication Consent Audit Logs`, updating `MJ: Communication Principal Preferences` so
   * the latest authoritative state wins without losing prior historical transitions.
   */
  public async BulkImportConsent(params: BulkImportConsentParams): Promise<BulkImportConsentResult> {
    const md = this.resolveProvider(params.Provider);
    const errors: Array<{ Index: number; ErrorMessage: string }> = [];
    let importedCount = 0;
    let auditEntriesWritten = 0;
    let skippedStaleCount = 0;

    // Sort all items chronologically while tracking original index for error reporting
    const ordered = params.Items
      .map((item, originalIndex) => {
        const parsedDate = item.ConsentAt instanceof Date ? item.ConsentAt : new Date(item.ConsentAt);
        return { item, originalIndex, timestampMs: parsedDate.getTime(), consentDate: parsedDate };
      })
      .sort((a, b) => a.timestampMs - b.timestampMs || a.originalIndex - b.originalIndex);

    for (const entry of ordered) {
      const { item, originalIndex, consentDate } = entry;
      if (!Number.isFinite(entry.timestampMs)) {
        errors.push({ Index: originalIndex, ErrorMessage: `Invalid ConsentAt date on bulk import item ${originalIndex}` });
        continue;
      }

      const source: ConsentCaptureSource = item.Source ?? 'Import';
      const optInMethod: ConsentOptInMethod = item.OptInMethod ?? 'Single';

      try {
        const existing = await this.findExistingPrincipalPreference(
          item.EntityID,
          item.RecordID,
          item.CommunicationPreferenceID,
          item.CommunicationSenderID ?? null,
          params.ContextUser,
          md,
        );

        const existingTimeMs = existing?.ConsentAt ? existing.ConsentAt.getTime() : -Infinity;
        if (existing && existingTimeMs > entry.timestampMs) {
          // Record historical event in audit log without regressing the newer current preference state
          await this.writePreferenceAuditLog(
            {
              PreferenceID: existing.ID,
              Action: 'Updated',
              PreviousValue: JSON.stringify({
                State: existing.State,
                ConsentAt: existing.ConsentAt?.toISOString() ?? null,
                HistoricalBackfillPreservedNewerState: true,
              }),
              NewValue: JSON.stringify({
                State: item.State,
                OptInMethod: optInMethod,
                ConsentSource: source,
                ConsentAt: consentDate.toISOString(),
                ExternalReferenceID: item.ExternalReferenceID ?? null,
              }),
              Source: source,
              IPAddress: item.IPAddress ?? null,
              UserAgent: item.UserAgent ?? null,
              ChangedAt: consentDate,
              ChangedByUserID: params.ContextUser.ID,
            },
            params.ContextUser,
            md,
          );
          auditEntriesWritten++;
          skippedStaleCount++;
          continue;
        }

        const isUpdate = Boolean(existing);
        const previousSnapshot = existing
          ? JSON.stringify({
              State: existing.State,
              OptInMethod: existing.OptInMethod,
              ConsentSource: existing.ConsentSource,
              ConsentAt: existing.ConsentAt?.toISOString() ?? null,
            })
          : null;

        const pref = existing ?? await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
          'MJ: Communication Principal Preferences',
          params.ContextUser,
        );

        pref.EntityID = item.EntityID;
        pref.RecordID = item.RecordID;
        pref.CommunicationPreferenceID = item.CommunicationPreferenceID;
        pref.CommunicationSenderID = item.CommunicationSenderID ?? null;
        pref.State = item.State;
        pref.OptInMethod = optInMethod;
        pref.ConfirmationToken = null;
        pref.ConfirmedAt = item.State === 'Opted In' ? consentDate : null;
        pref.ConsentSource = source;
        pref.ConsentAt = consentDate;
        pref.ConsentText = item.ConsentText ?? null;
        pref.ExpiresAt = item.ExpiresAt ?? null;
        pref.IPAddress = item.IPAddress ?? null;
        pref.UserAgent = item.UserAgent ?? null;
        pref.ChangedByUserID = params.ContextUser.ID;

        if (!(await pref.Save())) {
          errors.push({
            Index: originalIndex,
            ErrorMessage: pref.LatestResult?.CompleteMessage ?? 'Failed to save imported consent preference',
          });
          continue;
        }

        await this.writePreferenceAuditLog(
          {
            PreferenceID: pref.ID,
            Action: isUpdate ? 'Updated' : 'Created',
            PreviousValue: previousSnapshot,
            NewValue: JSON.stringify({
              State: item.State,
              OptInMethod: optInMethod,
              ConsentSource: source,
              ConsentAt: consentDate.toISOString(),
              ExternalReferenceID: item.ExternalReferenceID ?? null,
            }),
            Source: source,
            IPAddress: item.IPAddress ?? null,
            UserAgent: item.UserAgent ?? null,
            ChangedAt: consentDate,
            ChangedByUserID: params.ContextUser.ID,
          },
          params.ContextUser,
          md,
        );

        importedCount++;
        auditEntriesWritten++;
      } catch (err) {
        errors.push({
          Index: originalIndex,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      Success: errors.length === 0,
      TotalCount: params.Items.length,
      ImportedCount: importedCount,
      AuditEntriesWritten: auditEntriesWritten,
      SkippedStaleCount: skippedStaleCount,
      Errors: errors,
    };
  }

  /**
   * Runs inbound/outbound external consent synchronization using dynamically discovered
   * {@link BaseCommunicationConsentBridge} implementations. Enforces timestamp recency and
   * `OriginBridgeKey` echo-loop prevention.
   */
  public async SyncExternalConsent(params: SyncExternalConsentParams): Promise<SyncExternalConsentResult> {
    const md = this.resolveProvider(params.Provider);
    const direction = params.Direction ?? 'Both';
    const evaluatedBridges: string[] = [];
    const notifiedBridges: string[] = [];
    const errors: Array<{ BridgeKey: string; ErrorMessage: string }> = [];
    let appliedExternalChanges = 0;
    let skippedStaleExternal = 0;

    const bridges = this.DiscoverConsentBridges(params.Principal.EntityID, params.EntityName);

    if (direction === 'Inbound' || direction === 'Both') {
      const evalCtx: ConsentBridgeEvaluationContext = {
        Principal: params.Principal,
        EntityName: params.EntityName,
        ChannelID: params.ChannelID,
        PreferenceID: params.CommunicationPreferenceID ?? null,
        SenderID: params.CommunicationSenderID ?? null,
        MessageClass: params.MessageClass ?? 'Marketing',
        ContextUser: params.ContextUser,
        Provider: md,
      };

      const evaluations: Array<{ BridgeKey: string; Result: ExternalConsentEvaluationResult }> = [];
      for (const bridge of bridges) {
        evaluatedBridges.push(bridge.BridgeKey);
        try {
          const result = await bridge.EvaluateExternalConsent(evalCtx);
          if (result.HasExternalRecord && result.State) {
            evaluations.push({ BridgeKey: bridge.BridgeKey, Result: result });
          }
        } catch (err) {
          errors.push({ BridgeKey: bridge.BridgeKey, ErrorMessage: err instanceof Error ? err.message : String(err) });
        }
      }

      // Apply the newest authoritative external evaluation when PreferenceID is given and State is Opted In / Opted Out
      if (params.CommunicationPreferenceID && evaluations.length > 0) {
        const sorted = [...evaluations].sort((a, b) => {
          const aTime = a.Result.ConsentAt ? a.Result.ConsentAt.getTime() : 0;
          const bTime = b.Result.ConsentAt ? b.Result.ConsentAt.getTime() : 0;
          return bTime - aTime;
        });
        const winner = sorted[0];
        if (winner.Result.State === 'Opted In' || winner.Result.State === 'Opted Out') {
          const existing = await this.findExistingPrincipalPreference(
            params.Principal.EntityID,
            params.Principal.RecordID,
            params.CommunicationPreferenceID,
            params.CommunicationSenderID ?? null,
            params.ContextUser,
            md,
          );
          const extMs = winner.Result.ConsentAt ? winner.Result.ConsentAt.getTime() : Date.now();
          const localMs = existing?.ConsentAt ? existing.ConsentAt.getTime() : -Infinity;

          if (localMs > extMs) {
            skippedStaleExternal++;
          } else if (!existing || existing.State !== winner.Result.State || localMs < extMs) {
            await this.RecordPublicConsent({
              EntityID: params.Principal.EntityID,
              RecordID: params.Principal.RecordID,
              EntityName: params.EntityName,
              CommunicationPreferenceID: params.CommunicationPreferenceID,
              CommunicationSenderID: params.CommunicationSenderID ?? null,
              ChannelID: params.ChannelID ?? null,
              State: winner.Result.State,
              Source: 'API',
              ConsentAt: winner.Result.ConsentAt ?? new Date(),
              OriginBridgeKey: winner.BridgeKey,
              ContextUser: params.ContextUser,
              Provider: md,
            });
            appliedExternalChanges++;
          }
        }
      }
    }

    if (direction === 'Outbound' || direction === 'Both') {
      const notification = params.Notification;
      if (notification) {
        const broadcastResult = await this.broadcastConsentChanged({
          ...notification,
          Provider: notification.Provider ?? md,
          ContextUser: notification.ContextUser ?? params.ContextUser,
        });
        notifiedBridges.push(...broadcastResult.NotifiedBridges);
        errors.push(...broadcastResult.Errors);
      }
    }

    return {
      Success: errors.length === 0,
      EvaluatedBridges: evaluatedBridges,
      NotifiedBridges: notifiedBridges,
      SkippedOriginBridgeKey: params.Notification?.OriginBridgeKey,
      AppliedExternalChanges: appliedExternalChanges,
      SkippedStaleExternal: skippedStaleExternal,
      Errors: errors,
    };
  }

  /**
   * Broadcasts an MJ consent change to all applicable registered bridges except the bridge matching
   * `notification.OriginBridgeKey`.
   */
  private async broadcastConsentChanged(
    notification: ConsentChangedNotification,
  ): Promise<{ NotifiedBridges: string[]; Errors: Array<{ BridgeKey: string; ErrorMessage: string }> }> {
    const bridges = this.DiscoverConsentBridges(notification.Principal.EntityID, notification.EntityName);
    const notifiedBridges: string[] = [];
    const errors: Array<{ BridgeKey: string; ErrorMessage: string }> = [];

    for (const bridge of bridges) {
      if (
        notification.OriginBridgeKey &&
        bridge.BridgeKey.trim().toLowerCase() === notification.OriginBridgeKey.trim().toLowerCase()
      ) {
        // Loop prevention: never echo back to the bridge that originated this change
        continue;
      }
      try {
        await bridge.OnConsentChanged(notification);
        notifiedBridges.push(bridge.BridgeKey);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`ConsentService.broadcastConsentChanged failed for bridge '${bridge.BridgeKey}': ${msg}`);
        errors.push({ BridgeKey: bridge.BridgeKey, ErrorMessage: msg });
      }
    }

    return { NotifiedBridges: notifiedBridges, Errors: errors };
  }

  private resolveProvider(provider?: IMetadataProvider): IMetadataProvider {
    const md = provider ?? CommunicationEngineBase.Instance.ProviderToUse;
    if (!md) {
      throw new Error('Metadata provider is not initialized on CommunicationEngineBase');
    }
    return md;
  }

  private async findExistingPrincipalPreference(
    entityID: string,
    recordID: string,
    preferenceID: string,
    senderID: string | null,
    contextUser: UserInfo,
    md: IMetadataProvider,
  ): Promise<MJCommunicationPrincipalPreferenceEntity | undefined> {
    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
      {
        EntityName: 'MJ: Communication Principal Preferences',
        ExtraFilter: `EntityID='${EscapeSQLString(entityID)}' AND RecordID='${EscapeSQLString(recordID)}' AND CommunicationPreferenceID='${EscapeSQLString(preferenceID)}'`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to look up principal preference');
    }
    if (senderID) {
      return res.Results.find(
        (r) => r.CommunicationSenderID !== null && UUIDsEqual(r.CommunicationSenderID, senderID),
      );
    }
    return res.Results.find((r) => r.CommunicationSenderID === null);
  }

  private async writePreferenceAuditLog(
    input: {
      PreferenceID: string;
      Action: MJCommunicationConsentAuditLogEntity['Action'];
      PreviousValue: string | null;
      NewValue: string;
      Source: ConsentAuditSource;
      CommunicationLogID?: string | null;
      IPAddress?: string | null;
      UserAgent?: string | null;
      ChangedAt?: Date;
      ChangedByUserID?: string | null;
    },
    contextUser: UserInfo,
    md: IMetadataProvider,
  ): Promise<void> {
    const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>(
      'MJ: Communication Consent Audit Logs',
      contextUser,
    );
    audit.CommunicationPrincipalPreferenceID = input.PreferenceID;
    audit.CommunicationSuppressionID = null;
    audit.Action = input.Action;
    audit.PreviousValue = input.PreviousValue;
    audit.NewValue = input.NewValue;
    audit.Source = input.Source;
    audit.CommunicationLogID = input.CommunicationLogID ?? null;
    audit.IPAddress = input.IPAddress ?? null;
    audit.UserAgent = input.UserAgent ?? null;
    audit.ChangedAt = input.ChangedAt ?? new Date();
    audit.ChangedByUserID = input.ChangedByUserID ?? null;
    if (!(await audit.Save())) {
      throw new Error(audit.LatestResult?.CompleteMessage || 'Failed to save consent audit log entry');
    }
  }
}
