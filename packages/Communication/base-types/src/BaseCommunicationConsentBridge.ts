import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
  ConsentSource,
  MessageClass,
  PreferenceState,
  PrincipalRecordRef,
  SuppressionSource,
} from './DispatchTypes';

/**
 * Context passed to {@link BaseCommunicationConsentBridge.EvaluateExternalConsent} when
 * evaluating external consent or opt-out state for a recipient principal.
 */
export interface ConsentBridgeEvaluationContext {
  /** Target principal record (`EntityID` + `RecordID`). */
  Principal: PrincipalRecordRef;
  /** Entity name resolved for `Principal.EntityID`, when available. */
  EntityName?: string;
  /** `MJ: Communication Base Message Types` ID of the send or check, when known. */
  ChannelID?: string;
  /** `MJ: Communication Preferences` ID being evaluated, or `null` for global checks. */
  PreferenceID?: string | null;
  /** `MJ: Communication Senders` ID of the send or check, when known. */
  SenderID?: string | null;
  /** Compliance message class under evaluation (`Transactional` | `Operational` | `Marketing`). */
  MessageClass: MessageClass;
  /** Acting caller or system user context for external lookups. */
  ContextUser: UserInfo;
  /** Metadata provider in scope (for multi-provider database access). */
  Provider?: IMetadataProvider;
}

/**
 * External consent determination returned by {@link BaseCommunicationConsentBridge.EvaluateExternalConsent}.
 */
export interface ExternalConsentEvaluationResult {
  /** Whether the external store holds an authoritative consent or opt-out state for this principal. */
  HasExternalRecord: boolean;
  /** External consent state (`'Opted In'`, `'Opted Out'`, or `'Pending'`). */
  State?: PreferenceState;
  /** UTC timestamp of the external decision, used for recency comparison against local MJ consent. */
  ConsentAt?: Date;
  /** Machine-readable reason surfaced in compliance diagnostics when blocked or overridden. */
  Reason?: string;
  /** Human-readable explanation of the external state. */
  Detail?: string;
  /** External source record identifier for audit traceability. */
  ExternalRecordID?: string;
  /** Human-readable label of the external channel, list, or preference mapping. */
  SourceLabel?: string;
}

/**
 * Payload broadcast to registered {@link BaseCommunicationConsentBridge} implementations when
 * consent or suppression state changes inside MJ or via another bridge.
 */
export interface ConsentChangedNotification {
  /** Principal whose consent or suppression changed. */
  Principal: PrincipalRecordRef;
  /** Entity name resolved for `Principal.EntityID`, when available. */
  EntityName?: string;
  /** Resulting consent state (`'Opted In'`, `'Opted Out'`, or `'Pending'`). */
  State: PreferenceState;
  /** Preference ID affected, or `null` for a global unsubscribe / suppression. */
  CommunicationPreferenceID?: string | null;
  /** Sender ID affected, or `null` when global across senders. */
  CommunicationSenderID?: string | null;
  /** Channel ID (`MJ: Communication Base Message Types` ID), when channel-scoped. */
  ChannelID?: string | null;
  /** Timestamp when the consent change took effect. */
  ChangedAt: Date;
  /** Source of the change (`'Signup Form'`, `'Preference Center'`, `'API'`, `'Import'`, etc.). */
  Source?: ConsentSource | SuppressionSource;
  /**
   * Key of the bridge that originated this change (or `'mj-core'` when initiated directly in MJ).
   * Dispatchers skip invoking any bridge whose {@link BaseCommunicationConsentBridge.BridgeKey} equals
   * `OriginBridgeKey` to prevent bidirectional feedback loops.
   */
  OriginBridgeKey?: string;
  /** Acting caller or system user context for downstream persistence. */
  ContextUser: UserInfo;
  /** Metadata provider in scope. */
  Provider?: IMetadataProvider;
}

/**
 * Decision record paired with its originating {@link BaseCommunicationConsentBridge.BridgeKey} for
 * synchronous compliance-gate evaluation.
 */
export interface BridgeConsentDecision {
  /** Originating {@link BaseCommunicationConsentBridge.BridgeKey}. */
  BridgeKey: string;
  /** Evaluation result produced by the bridge. */
  Result: ExternalConsentEvaluationResult;
}

/**
 * Abstract base class for external consent bridges discovered dynamically via
 * `MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCommunicationConsentBridge)`.
 *
 * Host domains and extension packages register subclasses using
 * `@RegisterClass(BaseCommunicationConsentBridge, '<BridgeKey>')` so MemberJunction core
 * compliance gates and synchronization engines remain 100% generic with zero schema-specific coupling.
 */
export abstract class BaseCommunicationConsentBridge {
  /**
   * Unique identifier for this bridge. Used for {@link ConsentChangedNotification.OriginBridgeKey}
   * echo-loop prevention and audit attribution.
   */
  public abstract readonly BridgeKey: string;

  /**
   * Returns `true` if this bridge manages external consent for records of the given entity.
   *
   * @param entityID - `MJ: Entities` ID of the target principal record.
   * @param entityName - Optional entity name resolved for `entityID`.
   */
  public abstract AppliesToEntity(entityID: string, entityName?: string): boolean;

  /**
   * Evaluates authoritative external consent for a recipient principal.
   * Implementations should return `{ HasExternalRecord: false }` when the external store has no
   * matching rule or record for the target entity/channel.
   *
   * @param context - Principal, channel, preference, message class, user, and provider context.
   */
  public abstract EvaluateExternalConsent(
    context: ConsentBridgeEvaluationContext,
  ): Promise<ExternalConsentEvaluationResult>;

  /**
   * Propagates a consent or suppression change outward to the external store.
   * Core dispatchers skip calling any bridge whose {@link BridgeKey} matches
   * `notification.OriginBridgeKey`, and bridges should also enforce timestamp recency checks.
   *
   * @param notification - Normalized consent change event.
   */
  public abstract OnConsentChanged(notification: ConsentChangedNotification): Promise<void>;
}
