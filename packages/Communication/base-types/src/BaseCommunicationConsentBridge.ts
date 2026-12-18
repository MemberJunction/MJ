import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationPrincipalPreferenceEntity,
} from '@memberjunction/core-entities';
import type {
  CommunicationJsonObject,
  MessageClass,
  PrincipalRecordRef,
} from './DispatchTypes';

/**
 * Consent state returned by an external consent bridge.
 * `'Unknown'` defers to MemberJunction's native consent state.
 */
export type ExternalConsentState =
  | MJCommunicationPrincipalPreferenceEntity['State']
  | 'Unknown';

/**
 * Result returned by {@link BaseCommunicationConsentBridge.EvaluateExternalConsent}
 * when evaluating whether a principal is allowed to receive communication according to
 * an external system of record.
 */
export interface ExternalConsentDecision {
  /** Consent state in the external system. `'Unknown'` defers to MJ's native state. */
  State: ExternalConsentState;
  /** Timestamp when the external consent decision was captured (used for recency enforcement). */
  ConsentAt?: Date;
  /** Optional human-readable reason (for example external do-not-contact flag or unsubscribe). */
  Reason?: string;
  /** Optional external source label recorded in audit snapshots. */
  Source?: string;
  /** Optional structured metadata captured from the external system. */
  Metadata?: CommunicationJsonObject;
}

/**
 * External bridge decision tagged with the bridge's unique {@link BaseCommunicationConsentBridge.BridgeKey}
 * and the {@link PrincipalRecordRef} for which the decision was evaluated.
 */
export interface ExternalConsentBridgeDecision {
  /** Unique key of the bridge that produced {@link Decision}. */
  BridgeKey: string;
  /** Principal record whose external consent this decision applies to. */
  Principal?: PrincipalRecordRef;
  /** Consent decision returned by the bridge. */
  Decision: ExternalConsentDecision;
}

/**
 * Context passed to {@link BaseCommunicationConsentBridge.EvaluateExternalConsent}.
 */
export interface ExternalConsentEvalContext {
  /** Principal record whose external consent is being evaluated. */
  Principal: PrincipalRecordRef;
  /** Resolved MJ entity name for {@link Principal.EntityID}, when available. */
  EntityName?: string;
  /** `MJ: Communication Base Message Types` ID for the send channel, when applicable. */
  ChannelID?: string;
  /** `MJ: Communication Preferences` ID for the send topic, when applicable. */
  PreferenceID?: string;
  /** `MJ: Communication Senders` ID for the send, when applicable. */
  SenderID?: string;
  /** Compliance class of the outgoing message. */
  MessageClass: MessageClass;
  /** Deterministic evaluation timestamp for the current compliance check. */
  Now: Date;
  /** Active metadata provider for the current operation, when available. */
  Provider?: IMetadataProvider;
}

/**
 * Consent change event emitted to bridges via {@link BaseCommunicationConsentBridge.OnConsentChanged}
 * and accepted by `SyncExternalConsent` when external systems push consent updates into MJ.
 */
export interface ConsentChangeEvent {
  /** Principal record whose consent changed. */
  Principal: PrincipalRecordRef;
  /** Resolved MJ entity name for {@link Principal.EntityID}, when available. */
  EntityName?: string;
  /** `MJ: Communication Preferences` ID that changed, or `null` for global/all-preference changes. */
  PreferenceID?: string | null;
  /** `MJ: Communication Senders` ID scope, or `null` for sender-global scope. */
  SenderID?: string | null;
  /** `MJ: Communication Base Message Types` ID scope, or `null` for all channels. */
  ChannelID?: string | null;
  /** New consent state. */
  State: MJCommunicationPrincipalPreferenceEntity['State'];
  /** Timestamp when the consent change took effect (used for recency enforcement). */
  ConsentAt: Date;
  /** Origin source recorded on the preference and audit log rows. */
  Source: MJCommunicationConsentAuditLogEntity['Source'];
  /** Opt-in capture method, when applicable. */
  OptInMethod?: MJCommunicationPrincipalPreferenceEntity['OptInMethod'];
  /** Exact consent wording agreed to by the principal, when captured. */
  ConsentText?: string | null;
  /** Optional expiry timestamp for implied consent. */
  ExpiresAt?: Date | null;
  /** Client IP address of the request that made the change. */
  IPAddress?: string | null;
  /** Client user agent of the request that made the change. */
  UserAgent?: string | null;
  /** Associated `MJ: Communication Logs` ID, when triggered by a message link or event. */
  CommunicationLogID?: string | null;
  /**
   * Key of the bridge that originated this change when synchronized from an external system.
   * Loop prevention: MJ NEVER re-notifies a bridge whose {@link BaseCommunicationConsentBridge.BridgeKey}
   * matches `OriginBridgeKey`.
   */
  OriginBridgeKey?: string;
  /** Optional bridge-specific metadata carried alongside the consent event. */
  Metadata?: CommunicationJsonObject;
}

/**
 * Generic, pluggable base class for synchronizing communication consent between MemberJunction
 * and external entity schemas or third-party systems of record.
 *
 * Concrete bridges live in downstream packages or Open Apps and register dynamically via:
 * ```ts
 * @RegisterClass(BaseCommunicationConsentBridge, 'my-bridge-key')
 * export class MyConsentBridge extends BaseCommunicationConsentBridge { ... }
 * ```
 *
 * MemberJunction Core discovers registered bridges exclusively via `MJGlobal.Instance.ClassFactory`
 * and never hardcodes any external application schema.
 */
export abstract class BaseCommunicationConsentBridge {
  /**
   * Stable unique identifier for this bridge. Used for `ClassFactory` registration and
   * {@link ConsentChangeEvent.OriginBridgeKey} loop prevention.
   */
  public abstract get BridgeKey(): string;

  /**
   * Returns `true` when this bridge applies to the given entity (matched by `entityID` and/or `entityName`).
   */
  public abstract AppliesToEntity(entityID: string, entityName?: string): boolean;

  /**
   * Evaluates external consent state for a principal during compliance gate checks.
   * Return `{ State: 'Unknown' }` when the external system has no opinion.
   */
  public abstract EvaluateExternalConsent(
    ctx: ExternalConsentEvalContext,
    contextUser: UserInfo,
  ): Promise<ExternalConsentDecision>;

  /**
   * Called when MemberJunction records a consent change for an entity this bridge applies to.
   * Never invoked for the bridge whose `BridgeKey` matches `event.OriginBridgeKey`.
   */
  public abstract OnConsentChanged(
    event: ConsentChangeEvent,
    contextUser: UserInfo,
  ): Promise<void>;
}
