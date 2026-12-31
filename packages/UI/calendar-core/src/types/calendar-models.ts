/**
 * Canonical L0 Unified Calendar data models.
 * Zero framework, zero DOM, zero MJ runtime dependencies — shared identically across:
 * - Data Viewing (`@memberjunction/display-core`, `@memberjunction/ng-calendar`, `@memberjunction/calendar-react`)
 * - Unified Inbox (`@memberjunction/inbox-core`, `@memberjunction/inbox-react`, `@memberjunction/ng-inbox-workspace`)
 * - Native Mobile (`@memberjunction/mobile-app` Hermes bundle)
 */

/** Canonical view modes supported by the unified calendar. */
export type CalendarMode = 'month' | 'week' | 'day' | 'agenda';

/** Alias preserving Inbox Calendar view-mode naming (`day` | `week` | `agenda` | `month`). */
export type CalendarViewMode = CalendarMode;

/** Primitive value accepted inside a generic data-viewing record. */
export type CalendarFieldValue = string | number | boolean | Date | null | undefined | Readonly<Record<string, unknown>> | readonly unknown[];

/** Generic data-viewing record compatible with `DisplayRecord`. */
export type CalendarRecordLike = Record<string, CalendarFieldValue>;

/** Minimal field schema descriptor compatible with `IDatasetSchema['Fields'][number]`. */
export interface CalendarFieldSchemaLike {
  Name: string;
  DataType?: string;
  IsDateOnly?: boolean;
  IsKey?: boolean;
  DisplayName?: string;
}

/** Minimal dataset schema descriptor compatible with `IDatasetSchema`. */
export interface CalendarDatasetSchemaLike {
  Name?: string;
  TitleField?: string;
  Fields: ReadonlyArray<CalendarFieldSchemaLike>;
}

/** Resolved calendar date field descriptor for data-viewing placement. */
export interface CalendarField {
  Name: string;
  DateOnly: boolean;
}

/** Single placed data-viewing calendar item. */
export interface CalendarItem<TRecord extends CalendarRecordLike = CalendarRecordLike> {
  Record: TRecord;
  Start: Date;
  /** Optional end timestamp preserved for timed Data-Viewing records. */
  End?: Date;
  FirstDay: Date;
  LastDay: Date;
  AllDay: boolean;
}

/** Continuous horizontal span bar inside a 7-day calendar week row. */
export interface CalendarWeekSpanSegment<TRecord extends CalendarRecordLike = CalendarRecordLike> {
  Item: CalendarItem<TRecord>;
  StartCol: number;
  SpanCols: number;
  LaneIndex: number;
  ContinuesBefore: boolean;
  ContinuesAfter: boolean;
}

/** Output of `CalendarPlacementEngine.PackWeekSpanLanes`. */
export interface CalendarWeekSpanLayout<TRecord extends CalendarRecordLike = CalendarRecordLike> {
  VisibleSegments: CalendarWeekSpanSegment<TRecord>[];
  OverflowByDay: Map<number, CalendarItem<TRecord>[]>;
}

/** Day group inside Data-Viewing Agenda mode. */
export interface CalendarRecordAgendaDayGroup<TRecord extends CalendarRecordLike = CalendarRecordLike> {
  Day: Date;
  DayKey: number;
  Items: CalendarItem<TRecord>[];
}

/** Normalized availability / show-as status on a calendar event. */
export type CalendarShowAsKind = 'free' | 'tentative' | 'busy' | 'oof' | 'workingElsewhere' | 'unknown';

/** Acting user's or attendee's RSVP response state. */
export type CalendarResponseStatus = 'None' | 'Accepted' | 'Tentative' | 'Declined';

/** Supported RSVP actions sent to `Calendar.RespondToEvent` or `Inbox.RespondToMeetingInvite`. */
export type CalendarRsvpAction = 'Accept' | 'TentativelyAccept' | 'Decline';

/** Non-fatal partial-failure report for one calendar source during a multi-calendar read. */
export interface CalendarIncompleteSourceModel {
  SourceID: string;
  DisplayName: string;
  ErrorMessage: string;
}

/** Supported video-conferencing provider attached to an event. */
export type CalendarOnlineMeetingProviderKind = 'teams' | 'google_meet' | 'zoom' | 'mj_meet' | 'other';

/** Semantic color slot mapped to `--mj-*` CSS design tokens. */
export type CalendarColorSlot = 'brand' | 'success' | 'accent' | 'warning' | 'info';

/**
 * Metadata-driven effective capabilities for a user's calendar source
 * (provider capabilities intersected with OAuth scopes and governance writeback policy).
 */
export interface CalendarCapabilitiesModel {
  SupportsCalendarRead: boolean;
  SupportsCalendarWrite: boolean;
  SupportsFreeBusy: boolean;
  SupportsFindMeetingTimes: boolean;
  SupportsRSVP: boolean;
  SupportsRecurrence: boolean;
  SupportsOnlineMeetingCreation: boolean;
  OnlineMeetingProvider: CalendarOnlineMeetingProviderKind | null;
  SupportsMultipleCalendars: boolean;
  SupportsRoomResources: boolean;
  SupportsIncrementalSync: boolean;
}

/** One selectable calendar belonging to a connected user account. */
export interface CalendarSourceSummary {
  /** Opaque composite identifier (`<accountId>::<calendarId>`). */
  SourceID: string;
  /** Backing `MJ: Inbox Accounts.ID` (or connected account ID). */
  AccountID: string;
  /** Provider-local calendar ID (`primary`, Graph calendar ID, etc.). */
  CalendarID: string;
  /** Human-readable calendar label (e.g., `Outlook — Claire Dubois`). */
  DisplayName: string;
  /** Account email/handle owning the calendar. */
  AccountEmail: string;
  /** Provider driver key (`OutlookGraph`, `Gmail`, `LocalJson`, etc.). */
  ProviderDriver: string;
  /** Provider display name (`Microsoft Graph`, `Gmail`, `Local JSON`). */
  ProviderName: string;
  /** Semantic color slot (`brand` | `success` | `accent` | `warning` | `info`) mapped to `--mj-*` tokens in CSS. */
  ColorSlot: CalendarColorSlot;
  IsPrimary: boolean;
  CanEdit: boolean;
  /** Whether the user currently displays this calendar on the grid. */
  Visible: boolean;
  /** Separate from `Visible`: whether events on this calendar block availability / conflict checks. */
  BlocksAvailability: boolean;
  /** Health status (`Healthy`, `ReadOnly`, `ReauthRequired`, `Disconnected`). */
  HealthStatus: 'Healthy' | 'ReadOnly' | 'ReauthRequired' | 'Disconnected';
  /** Optional remediation hint when read-only or reauth is required. */
  RemediationHint?: string | null;
  Capabilities: CalendarCapabilitiesModel;
}

/** One attendee on a calendar event. */
export interface CalendarEventAttendeeModel {
  Email: string;
  DisplayName?: string;
  Type: 'Required' | 'Optional';
  Response: CalendarResponseStatus;
  IsOrganizer?: boolean;
}

/** Normalized calendar event rendered across Month, Week, Day, Agenda, My Day rail, and Mobile views. */
export interface CalendarEventModel {
  /** Unique client key (`<sourceId>::<externalEventId>`). */
  ID: string;
  /** Owning {@link CalendarSourceSummary.SourceID}. */
  SourceID: string;
  /** Backing `MJ: Inbox Accounts.ID`. */
  AccountID: string;
  /** Provider calendar ID (`primary`, etc.). */
  CalendarID: string;
  /** Provider's external event ID. */
  ExternalEventID: string;
  /** Recurring series master ID when applicable. */
  SeriesID?: string | null;
  /** RFC 5545 iCalendar UID shared across attendee copies. */
  ICalUID?: string | null;
  Subject: string;
  Body?: string;
  /** True when Body is HTML rather than plain text (preserved across edits). */
  BodyIsHTML?: boolean;
  /** True when full authoritative event body/attendees were loaded (vs lossy list preview). */
  IsEditableComplete?: boolean;
  /** ISO-8601 UTC start timestamp. */
  StartIso: string;
  /** ISO-8601 UTC end timestamp (exclusive for all-day events). */
  EndIso: string;
  IsAllDay: boolean;
  Location?: string | null;
  OrganizerEmail?: string | null;
  OrganizerName?: string | null;
  /** True when the authenticated user is the event organizer. */
  IsOrganizer: boolean;
  Attendees: CalendarEventAttendeeModel[];
  IsCancelled: boolean;
  IsPrivate?: boolean;
  ShowAs: CalendarShowAsKind;
  ResponseStatus: CalendarResponseStatus;
  OnlineMeetingUrl?: string | null;
  OnlineMeetingProvider?: CalendarOnlineMeetingProviderKind | null;
  WebLink?: string | null;
  RecurrenceSummary?: string | null;
  /** Semantic color slot inherited from the owning source. */
  ColorSlot: CalendarColorSlot;
  /** Provider display label for badges (`Outlook`, `Google`, `ICF Shared`). */
  ProviderLabel: string;
  /** IDs of other events in the current view that overlap this event's blocking slot. */
  ConflictEventIDs?: string[];
  /** Count of linked MJ / ICF records attached to this event (from `MJ: Calendar Event Links`). */
  LinkedRecordCount?: number;
  /** Last modified ISO timestamp. */
  LastModifiedIso?: string | null;
}

/** Normalized free/busy interval returned by `Calendar.GetFreeBusy` or `Inbox.CheckInviteConflicts`. */
export interface CalendarFreeBusyInterval {
  SourceID: string;
  SourceLabel: string;
  StartIso: string;
  EndIso: string;
  Status: CalendarShowAsKind;
  /** Present only when a readable, non-private event supplies the title. */
  Subject?: string;
  EventID?: string;
}

/** A candidate free time window computed across all blocking calendars. */
export interface CalendarSuggestedTimeSlot {
  StartIso: string;
  EndIso: string;
  DurationMinutes: number;
  /** Formatted label in the user's display timezone. */
  Label: string;
  /** True when all blocking calendars had complete coverage and zero busy/tentative overlap. */
  AllSourcesFree: boolean;
}

/** Result of live conflict check for a meeting invite card or event draft. */
export interface CalendarConflictCheckResult {
  CheckedAtIso: string;
  /** True ONLY when every selected blocking calendar returned a complete, error-free schedule. */
  IsComplete: boolean;
  /** Human-readable labels of calendars that failed or returned incomplete schedules. */
  UncheckedSources: string[];
  /** Blocking (`busy`/`oof`) overlapping events or intervals. */
  Conflicts: CalendarFreeBusyInterval[];
  /** Non-blocking (`tentative`) overlapping warnings. */
  TentativeWarnings: CalendarFreeBusyInterval[];
  /** Surrounding busy/free timeline intervals for visual conflict strip rendering. */
  TimelineBlocks: CalendarFreeBusyInterval[];
  /** Suggested alternative free slots near the invite time. */
  SuggestedSlots: CalendarSuggestedTimeSlot[];
}

/** Summary of an authorized MJ / ICF record linked to a calendar event via `MJ: Calendar Event Links`. */
export interface CalendarLinkedRecordItem {
  LinkID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  Subtitle?: string;
  IconClass?: string;
}

/** Summary of a related Unified Inbox thread associated with a calendar event. */
export interface CalendarRelatedThreadItem {
  ThreadID: string;
  Subject: string;
  Snippet: string;
  LastMessageAtIso: string;
  ParticipantSummary: string;
  ChannelName: string;
  UnreadCount: number;
}

/** Read-only Meeting Prep Dossier returned by `Calendar.GetEventDossier`. */
export interface CalendarEventDossierModel {
  Event: CalendarEventModel;
  Capabilities: CalendarCapabilitiesModel;
  CanEdit: boolean;
  LinkedRecords: CalendarLinkedRecordItem[];
  RelatedThreads: CalendarRelatedThreadItem[];
  Conflicts: CalendarFreeBusyInterval[];
  UncheckedSources: string[];
}

/** Draft payload submitted by the Create / Edit Event modal. */
export interface CalendarEventDraftInput {
  /** Present when editing an existing event; omitted when creating a new event. */
  ExistingEventID?: string;
  ExternalEventID?: string;
  SourceID: string;
  AccountID: string;
  CalendarID: string;
  Subject: string;
  Body?: string;
  /** True when editing an HTML body so the provider preserves format. */
  BodyIsHTML?: boolean;
  /** Set true on edits only when the user modified Body (omitted fields are preserved losslessly). */
  BodyChanged?: boolean;
  StartIso: string;
  EndIso: string;
  TimeZone: string;
  IsAllDay: boolean;
  Location?: string;
  /** Optional on edits when unchanged (preserved losslessly by the server). */
  Attendees?: Array<{ Email: string; DisplayName?: string; Type: 'Required' | 'Optional' }>;
  /** Set true on edits only when the user modified Attendees (omitted fields are preserved losslessly). */
  AttendeesChanged?: boolean;
  /** Optional on edits when conferencing was not changed so providers never mint replacement links. */
  IsOnlineMeeting?: boolean;
  /** Set true on edits only when the user explicitly toggled online-meeting creation. */
  IsOnlineMeetingChanged?: boolean;
}

/** Attendee autocomplete option returned from `Inbox.SearchRecipients` or calendar directory. */
export interface CalendarAttendeeOption {
  Email: string;
  DisplayName: string;
  SourceLabel?: string;
}

/** Serializable state snapshot for unified calendar controllers. */
export interface UnifiedCalendarStateSnapshot {
  Mode: CalendarMode;
  AnchorDateIso: string;
  SelectedEventID: string | null;
  HiddenSourceIDs?: string[];
}
