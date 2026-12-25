import { RegisterClass, RequiresSubclass } from '@memberjunction/global';
import type { InboxPrincipalContext } from './base-agent-extension.js';
import type { PreflightWarning } from '../promotion/promotion-service.js';

/**
 * Immutable redacted snapshot handed to a {@link BaseInboxPromotionSink}.
 */
export interface ImmutablePromotedSnapshot {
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
 * Built-in core sink that persists snapshot identity back onto the `MJ: Inbox Entity Links` row.
 */
@RegisterClass(BaseInboxPromotionSink, 'CoreInboxSnapshot')
export class CoreInboxSnapshotSink extends BaseInboxPromotionSink {
  public readonly DriverClass = 'CoreInboxSnapshot';

  public async WriteSnapshot(
    _principal: InboxPrincipalContext,
    snapshot: ImmutablePromotedSnapshot,
    target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }> {
    return {
      SinkRecordID: `core-snapshot:${target.EntityID}:${target.RecordID}:${snapshot.ThreadID}`,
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
 * Bridge sink for BizApps Activity Timelines (emits deterministic sink correlation keys;
 * downstream BizApps packages override this ClassFactory key when installed).
 */
@RegisterClass(BaseInboxPromotionSink, 'BizAppsActivity')
export class BizAppsActivitySink extends BaseInboxPromotionSink {
  public readonly DriverClass = 'BizAppsActivity';

  public async WriteSnapshot(
    _principal: InboxPrincipalContext,
    snapshot: ImmutablePromotedSnapshot,
    target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }> {
    return {
      SinkRecordID: `bizapps-activity:${target.EntityName}:${target.RecordID}:${snapshot.ThreadID}`,
    };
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
  }
}

/**
 * Bridge sink for BizApps Collaboration Spaces (downstream BizApps packages override
 * this ClassFactory key when installed).
 */
@RegisterClass(BaseInboxPromotionSink, 'BizAppsCollaboration')
export class BizAppsCollaborationSink extends BaseInboxPromotionSink {
  public readonly DriverClass = 'BizAppsCollaboration';

  public async WriteSnapshot(
    _principal: InboxPrincipalContext,
    snapshot: ImmutablePromotedSnapshot,
    target: PromotionTargetRef,
  ): Promise<{ SinkRecordID: string }> {
    return {
      SinkRecordID: `bizapps-collab:${target.EntityName}:${target.RecordID}:${snapshot.ThreadID}`,
    };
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
  }
}
