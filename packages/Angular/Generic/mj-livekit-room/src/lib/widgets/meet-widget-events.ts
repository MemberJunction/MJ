import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import type {
  MeetAgentBehaviorMode,
  MeetingScheduleDraft,
  MeetingScheduleInvitee,
} from '@memberjunction/livekit-room-core';

/**
 * The AI co-host chosen while scheduling. The agent is persisted as an `Agent` participant on the meeting; the
 * behavior preset has no column on `MJ: Meetings`, so hosts that want it to survive until the call starts persist it
 * themselves (e.g. as a per-meeting user setting) and seed the Green Room's `BehaviorMode` input from it.
 */
export interface MeetScheduleCoHostChoice {
  AgentID: string;
  BehaviorMode: MeetAgentBehaviorMode;
}

/**
 * Base class for cancelable L2 MJ Meet widget events.
 */
export class CancellableMeetWidgetEventArgs {
  public Cancel = false;
  public CancelReason?: string;
}

/** Fired BEFORE `<mj-meet-schedule-panel>` persists a new Core `MJ: Meetings` record. */
export class BeforeMeetSchedulePersistEventArgs extends CancellableMeetWidgetEventArgs {
  constructor(
    public readonly Draft: MeetingScheduleDraft,
    public readonly ResolvedStartUtc: Date,
    public readonly ResolvedEndUtc: Date,
    public readonly SourceEntityID: string | null,
    public readonly SourceRecordID: string | null,
  ) {
    super();
  }
}

/**
 * Fired AFTER `<mj-meet-schedule-panel>` / `<mj-meeting-schedule-form>` persists a Core `MJ: Meetings` record (create
 * or edit), generates its `.ics` invite and attempts invite delivery.
 */
export class AfterMeetSchedulePersistEventArgs {
  constructor(
    public readonly Meeting: MeetingInfo,
    public readonly IcsContent: string,
    public readonly InviteSent: boolean,
    public readonly SourceEntityID: string | null,
    public readonly SourceRecordID: string | null,
    /** The AI co-host chosen in the form, or `null` when none. */
    public readonly CoHost: MeetScheduleCoHostChoice | null = null,
  ) {}
}

/** Payload passed to an optional host/server `.ics` calendar invite delivery callback (e.g. CommunicationEngine). */
export interface MeetIcsInviteDeliveryRequest {
  Meeting: MeetingInfo;
  IcsContent: string;
  FileName: string;
  Recipients: readonly MeetingScheduleInvitee[];
}

/** Result returned by an optional `.ics` calendar invite sender callback. */
export interface MeetIcsInviteDeliveryResult {
  Success: boolean;
  ErrorMessage?: string;
}

/** Async callback allowing host applications to email `.ics` invites via MJ Communication providers. */
export type MeetIcsInviteSender = (
  request: MeetIcsInviteDeliveryRequest,
) => Promise<MeetIcsInviteDeliveryResult>;

/** Intent emitted when an L2 meeting widget asks its host to join or start a meeting room. */
export class MeetJoinRequestedEventArgs {
  constructor(
    public readonly MeetingID: string | null,
    public readonly JoinCode: string | null,
    public readonly JoinUrl: string | null,
  ) {}
}

/** Intent emitted when an L2 meeting widget asks its host to open a recorded meeting replay. */
export class MeetReplayRequestedEventArgs {
  constructor(public readonly MeetingID: string) {}
}

/** Intent emitted when `<mj-meet-embed-card>` has no linked meeting and the user asks to attach or schedule one. */
export class MeetAttachRequestedEventArgs {
  constructor(
    public readonly SourceEntityID: string | null,
    public readonly SourceRecordID: string | null,
  ) {}
}

/** Intent emitted when a dashboard quick-launch or upcoming-meetings widget asks its host to open the scheduler. */
export class MeetScheduleRequestedEventArgs {
  constructor(public readonly Source: 'quick-launch' | 'upcoming-meetings') {}
}

/** Triggers a browser file download for an RFC-5545 `.ics` calendar payload (safe no-op in SSR/DOMless environments). */
export function TriggerIcsFileDownload(icsContent: string, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return;
  }
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  if (typeof URL.createObjectURL !== 'function') {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName.endsWith('.ics') ? fileName : `${fileName}.ics`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}
