import type {
  MeetingEmbedCardState,
  MeetingScheduleDraft,
} from '@memberjunction/livekit-room-core';

/**
 * Base class for cancelable L1 meeting widget events.
 *
 * A host listener may set `Cancel = true` (and an optional `CancelReason`) synchronously to veto
 * the default action; when canceled, the paired `After*` event is NOT emitted.
 */
export class CancellableMeetingWidgetEventArgs {
  public Cancel = false;
  public CancelReason?: string;
}

/** Fired BEFORE `<mj-meeting-scheduler-widget>` emits a validated schedule submission. */
export class BeforeScheduleMeetingEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(
    public readonly Draft: MeetingScheduleDraft,
    public readonly ResolvedStartUtc: Date,
    public readonly ResolvedEndUtc: Date,
  ) {
    super();
  }
}

/** Fired AFTER `<mj-meeting-scheduler-widget>` confirms a non-canceled schedule submission. */
export class AfterScheduleMeetingEventArgs {
  constructor(
    public readonly Draft: MeetingScheduleDraft,
    public readonly ResolvedStartUtc: Date,
    public readonly ResolvedEndUtc: Date,
  ) {}
}

/** Fired BEFORE a meeting widget exports or triggers a `.ics` calendar download. */
export class BeforeDownloadMeetingIcsEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(
    public readonly IcsContent: string,
    public readonly FileName: string,
    public readonly Title: string,
  ) {
    super();
  }
}

/** Fired AFTER a non-canceled `.ics` calendar export is dispatched. */
export class AfterDownloadMeetingIcsEventArgs {
  constructor(
    public readonly IcsContent: string,
    public readonly FileName: string,
    public readonly Title: string,
  ) {}
}

/** Fired BEFORE `<mj-meeting-card-widget>` requests starting or joining a meeting. */
export class BeforeJoinMeetingEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(
    public readonly MeetingID: string,
    public readonly JoinUrl: string | null,
    public readonly JoinCode: string | null,
    public readonly State: MeetingEmbedCardState,
  ) {
    super();
  }
}

/** Fired AFTER `<mj-meeting-card-widget>` emits a non-canceled join request. */
export class AfterJoinMeetingEventArgs {
  constructor(
    public readonly MeetingID: string,
    public readonly JoinUrl: string | null,
    public readonly JoinCode: string | null,
    public readonly State: MeetingEmbedCardState,
  ) {}
}

/** Fired BEFORE `<mj-meeting-card-widget>` copies a meeting guest link. */
export class BeforeCopyGuestLinkEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(
    public readonly MeetingID: string,
    public readonly JoinUrl: string,
    public readonly JoinCode: string | null,
  ) {
    super();
  }
}

/** Fired AFTER `<mj-meeting-card-widget>` confirms a non-canceled guest-link copy request. */
export class AfterCopyGuestLinkEventArgs {
  constructor(
    public readonly MeetingID: string,
    public readonly JoinUrl: string,
    public readonly JoinCode: string | null,
  ) {}
}

/** Fired BEFORE `<mj-meeting-card-widget>` requests opening a recorded meeting replay. */
export class BeforeOpenReplayEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(public readonly MeetingID: string) {
    super();
  }
}

/** Fired AFTER `<mj-meeting-card-widget>` confirms a non-canceled replay request. */
export class AfterOpenReplayEventArgs {
  constructor(public readonly MeetingID: string) {}
}

/** Fired BEFORE `<mj-quick-meet-widget>` initiates a 1-click instant meeting. */
export class BeforeMeetNowEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(public readonly DefaultTitle: string) {
    super();
  }
}

/** Fired AFTER `<mj-quick-meet-widget>` confirms a non-canceled instant meeting request. */
export class AfterMeetNowEventArgs {
  constructor(public readonly DefaultTitle: string) {}
}

/** Fired BEFORE `<mj-quick-meet-widget>` requests joining a room by join code. */
export class BeforeJoinByCodeEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(public readonly JoinCode: string) {
    super();
  }
}

/** Fired AFTER `<mj-quick-meet-widget>` confirms a non-canceled join-by-code request. */
export class AfterJoinByCodeEventArgs {
  constructor(public readonly JoinCode: string) {}
}

/** Fired BEFORE `<mj-quick-meet-widget>` opens the scheduling flow. */
export class BeforeQuickScheduleEventArgs extends CancellableMeetingWidgetEventArgs {
  constructor(public readonly Source: 'quick-meet' = 'quick-meet') {
    super();
  }
}

/** Fired AFTER `<mj-quick-meet-widget>` confirms a non-canceled schedule action. */
export class AfterQuickScheduleEventArgs {
  constructor(public readonly Source: 'quick-meet' = 'quick-meet') {}
}
