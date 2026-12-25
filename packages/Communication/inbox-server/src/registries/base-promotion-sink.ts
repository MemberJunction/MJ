import { RegisterClass, RequiresSubclass } from '@memberjunction/global';
import type { InboxPrincipalContext } from './base-agent-extension.js';
import type { PreflightWarning } from '../promotion/promotion-service.js';

/**
 * Immutable redacted snapshot handed to a {@link BaseInboxPromotionSink}.
 */
export interface ImmutablePromotedSnapshot {
  /** Persisted `MJ: Inbox Entity Links` ID backing this promotion. */
  LinkID: string;
  ThreadID: string;
  MessageID?: string | null;
  Subject?: string | null;
  RedactedText: string;
  Redactions: ReadonlyArray<{ StartOffset: number; EndOffset: number; ReplacementLabel: string }>;
  PreflightWarnings: ReadonlyArray<PreflightWarning>;
  PromotedAt: string;
}

/**
 * Target business record reference for an Attach-to-Record promotion.
 */
export interface PromotionTargetRef {
  EntityID: string;
  EntityName: string;
  RecordID: string;
}

/**
 * Axis 3 Plugin Base Class — Promotion Sinks for `Shared Snapshot` attachments.
 * Implementations MUST persist the snapshot to a real backing store and return
 * that persisted record's real ID — never fabricate placeholder IDs.
 */
@RequiresSubclass()
export abstract class BaseInboxPromotionSink {
  public abstract readonly DriverClass: string;

  public abstract WriteSnapshot(
    principal: InboxPrincipalContext,
    snapshot: ImmutablePromotedSnapshot,
    target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }>;

  public abstract RetractSnapshot(
    principal: InboxPrincipalContext,
    sinkRecordID: string,
    reason: string,
    underLegalHold: boolean,
  ): Promise<void>;
}

/**
 * Built-in core sink whose durable backing record is the persisted `MJ: Inbox Entity Links`
 * row itself (`RedactedSnapshotText`, `RedactionsJSON`, `PreflightWarningsJSON`, `PromotedAt`).
 * Returns the real persisted `LinkID` so no synthetic ID is ever emitted.
 */
@RegisterClass(BaseInboxPromotionSink, 'CoreInboxSnapshot')
export class CoreInboxSnapshotSink extends BaseInboxPromotionSink {
  public readonly DriverClass = 'CoreInboxSnapshot';

  public async WriteSnapshot(
    _principal: InboxPrincipalContext,
    snapshot: ImmutablePromotedSnapshot,
    _target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }> {
    if (!snapshot.LinkID || !snapshot.LinkID.trim()) {
      throw new Error('CoreInboxSnapshotSink requires a persisted MJ: Inbox Entity Links LinkID.');
    }
    return {
      SinkRecordID: snapshot.LinkID,
    };
  }

  public async RetractSnapshot(
    _principal: InboxPrincipalContext,
    _sinkRecordID: string,
    _reason: string,
    underLegalHold: boolean,
  ): Promise<void> {
    if (underLegalHold) {
      throw new Error('Cannot retract snapshot while thread is under Legal Hold.');
    }
  }
}

/**
 * Bridge sink for BizApps Activity Timelines.
 * Marked inactive in core metadata; downstream BizApps packages override this
 * ClassFactory key when installed. Fails explicitly rather than reporting fake success.
 */
@RegisterClass(BaseInboxPromotionSink, 'BizAppsActivity')
export class BizAppsActivitySink extends BaseInboxPromotionSink {
  public readonly DriverClass = 'BizAppsActivity';

  public async WriteSnapshot(
    _principal: InboxPrincipalContext,
    _snapshot: ImmutablePromotedSnapshot,
    _target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }> {
    throw new Error(
      'BizAppsActivity promotion sink is not installed in this deployment. Use CoreInboxSnapshot or install the BizApps Activity package.',
    );
  }

  public async RetractSnapshot(
    _principal: InboxPrincipalContext,
    _sinkRecordID: string,
    _reason: string,
    underLegalHold: boolean,
  ): Promise<void> {
    if (underLegalHold) {
      throw new Error('Cannot retract BizApps activity snapshot while under Legal Hold.');
    }
    throw new Error('BizAppsActivity promotion sink is not installed in this deployment.');
  }
}

/**
 * Bridge sink for BizApps Collaboration Spaces.
 * Marked inactive in core metadata; downstream BizApps packages override this
 * ClassFactory key when installed. Fails explicitly rather than reporting fake success.
 */
@RegisterClass(BaseInboxPromotionSink, 'BizAppsCollaboration')
export class BizAppsCollaborationSink extends BaseInboxPromotionSink {
  public readonly DriverClass = 'BizAppsCollaboration';

  public async WriteSnapshot(
    _principal: InboxPrincipalContext,
    _snapshot: ImmutablePromotedSnapshot,
    _target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }> {
    throw new Error(
      'BizAppsCollaboration promotion sink is not installed in this deployment. Use CoreInboxSnapshot or install the BizApps Collaboration package.',
    );
  }

  public async RetractSnapshot(
    _principal: InboxPrincipalContext,
    _sinkRecordID: string,
    _reason: string,
    underLegalHold: boolean,
  ): Promise<void> {
    if (underLegalHold) {
      throw new Error('Cannot retract BizApps collaboration snapshot while under Legal Hold.');
    }
    throw new Error('BizAppsCollaboration promotion sink is not installed in this deployment.');
  }
}
