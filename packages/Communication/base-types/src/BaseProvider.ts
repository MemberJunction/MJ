import { BaseEntity, UserInfo } from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";
import { MJCommunicationProviderEntity, MJCommunicationProviderMessageTypeEntity, MJCommunicationRunEntity, MJTemplateEntityExtended } from "@memberjunction/core-entities";
import { ProviderCredentialsBase } from "./CredentialUtils";
import type {
    CommunicationJsonObject,
    CreateDomainAuthParams,
    CreateDomainAuthResult,
    DeleteDomainAuthParams,
    MessageClass,
    NormalizedActivityEvent,
    VerifyDomainAuthParams,
    VerifyDomainAuthResult,
} from "./DispatchTypes";
import type {
    CalendarEventResult,
    CalendarAttendeeResponse,
    CalendarCapabilities,
    CalendarEventAttendee,
    CalendarOnlineMeetingProvider,
    CalendarShowAs,
    CalendarTarget,
    ListCalendarsParams,
    ListCalendarsResult,
    CancelEventParams,
    CreateEventParams,
    GetEventParams,
    SyncEventsParams,
    SyncEventsResult,
    UpdateEventParams
} from "./Calendar";
import type { CommunicationStructuredError } from "./StructuredError";

/**
 * Attachment payload supplied when composing, replying to, or forwarding an outbound message.
 */
export type OutboundMessageAttachment = {
    ID?: string;
    FileName: string;
    ContentType: string;
    ContentBase64: string;
    SizeBytes?: number;
};

/**
 * Information about a single recipient
 */
export class MessageRecipient {
    /**
     * The address is the "TO" field for the message and would be either an email, phone #, social handle, etc
     * it is provider-specific and can be anything that the provider supports as a recipient
     */
    public To: string;
    /**
     * The full name of the recipient, if available
     */
    public FullName?: string;

    /**
     * When using templates, this is the context data that is used to render the template for this recipient
     */
    public ContextData: any;

    /**
     * Optional per-recipient correlation metadata persisted on `MJ: Communication Logs`.`CorrelationData`.
     */
    public CorrelationData?: CommunicationJsonObject;
}


/**
 * Message class, holds information and functionality specific to a single message
 */
export class Message {
    /**
     * The type of message to send
     */
    public MessageType: MJCommunicationProviderMessageTypeEntity;

    /**
     * The sender of the message, typically an email address but can be anything that is provider-specific for example for a provider that is a social
     * media provider, it might be a user's social media handle
     */
    public From: string;

    /**
     * The name of the sender, typically the display name of the email address
     */
    public FromName?: string;

    /**
     * The recipient of the message, typically an email address but can be anything that is provider-specific for example for a provider that is a social
     * media provider, it might be a user's social media handle
     */
    public To: string;

    /**
     * Optional full list of primary `To` recipients when sending to multiple `To` addresses.
     * Providers that support multiple `To` recipients deliver to every address in this list
     * (falling back to `[To]` when unset or empty).
     */
    public ToRecipients?: string[];

    /**
     * Recipients to send a copy of the message to, typically an email address
     */
    public CCRecipients?: string[];

    /**
     * Recipients to send a copy of the message to without revealing their email addresses to the other recipients, typically an email address
     */
    public BCCRecipients?: string[];

    /**
     * Optional file attachments to include when dispatching the message.
     */
    public Attachments?: OutboundMessageAttachment[];

    /**
     * The date and time to send the message, if not provided the message will be sent immediately
     */
    public SendAt?: Date;

    /**
     * The body of the message, used if BodyTemplate is not provided.
     */
    public Body?: string;
    /**
     * Optional, when provided, Body is ignored and the template is used to render the message. In addition,
     * if BodyTemplate is provided it will be used to render the Body and if the template has HTML content it will
     * also be used to render the HTMLBody
     */
    public BodyTemplate?: MJTemplateEntityExtended;

    /**
     * The HTML body of the message
     */
    public HTMLBody?: string;
    /**
     * Optional, when provided, HTMLBody is ignored and the template is used to render the message. This OVERRIDES
     * the BodyTemplate's HTML content even if BodyTemplate is provided. This allows for flexibility in that you can
     * specify a completely different HTMLBodyTemplate and not just relay on the TemplateContent of the BodyTemplate having
     * an HTML option.
     */
    public HTMLBodyTemplate?: MJTemplateEntityExtended;

    /**
     * The subject line for the message, used if SubjectTemplate is not provided and only supported by some providers
     */
    public Subject?: string;
    /**
     * Optional, when provided, Subject is ignored and the template is used to render the message
     */
    public SubjectTemplate?: MJTemplateEntityExtended;

    /**
     * Optional, any context data that is needed to render the message template
     */
    public ContextData?: any;

    /**
     * Optional, any headers to add to the message
     */
    public Headers?: Record<string, string>;

    /**
     * Optional CommunicationLog ID for provider webhook correlation (e.g., SendGrid customArgs).
     */
    public CorrelationLogID?: string;

    /**
     * Optional caller correlation metadata persisted as JSON on `MJ: Communication Logs`.`CorrelationData`.
     */
    public CorrelationData?: CommunicationJsonObject;

    /**
     * When true, disables provider-side open/click tracking because MJ first-party tracking is active.
     */
    public DisableProviderTracking?: boolean;

    /**
     * Optional. When true, the send is a DRY RUN: the engine and the provider execute their FULL
     * pipeline — validation, credential resolution, addressing, template resolution/rendering and
     * provider-specific payload construction — but the provider MUST NOT contact its external
     * service (no email/SMS/push/API call leaves the process). The operation returns success with
     * the result's `DryRun` flag set to true so callers can distinguish a rehearsed send from a
     * real one, and the Communication Log written for the send carries a `DryRun: true` marker in
     * its MessageContent JSON.
     *
     * Distinct from the engine's `previewOnly` parameter: `previewOnly` stops right after template
     * processing (the provider is never invoked and no Communication Log is written), while
     * `DryRun` exercises the provider's preflight + payload construction AND the audit-log
     * lifecycle, stopping only at the external transport boundary.
     */
    public DryRun?: boolean;

    /**
     * True when the message body carries a secret, such as a sign-in link, a token or a one-time
     * code. The Communication Log for the send then keeps the addresses and subject but not the body.
     */
    public ContainsSecrets?: boolean;

    /**
     * Optional compliance message class (`Transactional`, `Operational`, or `Marketing`).
     * Used when direct sends (`SendSingleMessage` / `SendMessages`) run through the compliance gate; defaults to `Transactional` on
     * single sends and `Operational` on entity-communications bulk sends.
     */
    public MessageClass?: MessageClass;

    /**
     * Optional boolean opt-in on a {@link Message} to run endpoint-status and active-suppression
     * compliance checks during direct `SendSingleMessage` / `SendMessages` calls (invokes
     * `CommunicationEngine.CheckComplianceGateBatch()`). Can also be enabled globally with
     * `MJ_COMMS_COMPLIANCE_GATE=true`.
     */
    public CheckComplianceGate?: boolean;

    constructor(copyFrom?: Message) {
        // copy all properties from the message to us, used for copying a message
        if (copyFrom){
            Object.assign(this, copyFrom);
        }
    }
}

/**
 * This class is used to hold the results of a pre-processed message. This is used to hold the results of processing a message, for example, rendering a template.
 */
export abstract class ProcessedMessage extends Message {
    /**
     * The body of the message after processing
     */
    public ProcessedBody: string;

    /**
     * The HTML body of the message after processing
     */
    public ProcessedHTMLBody: string

    /**
     * The subject of the message after processing
     */
    public ProcessedSubject: string;


    public abstract Process(forceTemplateRefresh?: boolean, contextUser?: UserInfo): Promise<{Success: boolean, Message?: string}>
}

/**
 * MessageResult class, holds information and functionality specific to a single message result
 */
export class MessageResult {
    public Run?: MJCommunicationRunEntity;
    public Message: ProcessedMessage;
    public Success: boolean;
    public Error: string;
    /**
     * Provider-assigned message identifier (for example SendGrid X-Message-Id),
     * persisted to CommunicationLog.ProviderMessageID for webhook correlation.
     */
    public ProviderMessageID?: string;
    /**
     * Optional provider-assigned thread/conversation identifier (for example Microsoft Graph `conversationId`).
     */
    public ProviderThreadID?: string;
    /**
     * Optional RFC 5322 Message-ID (for example Microsoft Graph `internetMessageId`) captured at send time.
     */
    public InternetMessageID?: string;
    /**
     * ID of the `MJ: Communication Logs` row created for this send, when logging was performed.
     */
    public CommunicationLogID?: string;
    /**
     * True when the send was blocked by the Communications compliance gate prior to provider dispatch.
     */
    public ComplianceBlocked?: boolean;
    /**
     * True when the message failed local processing (template rendering, etc.) before any provider was contacted.
     * The same message would fail on every provider, so callers with a provider fallback chain should stop.
     */
    public ProcessingFailed?: boolean;
    /**
     * True when this result was produced by a dry-run send (`Message.DryRun` was true): the
     * provider ran its full preflight + payload construction and reported success WITHOUT
     * contacting its external service. Absent/false for real sends.
     */
    public DryRun?: boolean;
    /**
     * Optional standardized structured error details for permission, auth, policy, or provider failures.
     */
    public StructuredError?: CommunicationStructuredError;
    /**
     * Error details when writing or updating the `MJ: Communication Logs` audit row failed.
     * Populated without turning an accepted provider send into a failure or thrown error.
     */
    public AuditError?: string;
};

export type BaseMessageResult = {
    Success: boolean;
    ErrorMessage?: string;
    /**
     * Optional standardized structured error details for permission, auth, policy, or provider failures.
     */
    StructuredError?: CommunicationStructuredError;
}

export type GetMessagesParams<T = Record<string, any>> = {
    /**
     * The identifier to get messages for - an email address, mailbox ID, in the case of SMS, could be a 
     * phone number. In the case of other systems could be a User ID for FB Messenger/WhatsApp, etc.
     * 
     * This is optional if the provider supports getting messages based on credentials alone as some
     * credentials/providers can be scoped to a specific mailbox/user.
     */
    Identifier?: string;

    /**
     * The number of messages to return
     */
    NumMessages: number;
    /**
     * Optional. If true, only messages not marked as read will be returned
     */
    UnreadOnly?: boolean;
    /**
     * Optional, any provider-specific parameters that are needed to get messages
     */
    ContextData?: T;

    /**
     * Optional, include the headers in the response (defaults to false)
     */
    IncludeHeaders?: boolean;

    /**
     * Optional. Restrict results to messages received at or AFTER this instant.
     *
     * Inclusive, matching the underlying provider filters this maps onto (Graph `ge`). Callers doing
     * incremental sync should expect the boundary message back again and de-duplicate on their own
     * key; returning it twice is recoverable, skipping it silently is not.
     *
     * NOT every provider can honour this. Check `MessageRetrievalCapabilities.FilterByReceivedDate`
     * before relying on it, or read `GetMessagesResult.AppliedFilters` afterwards — a provider that
     * cannot filter by date returns unfiltered results rather than failing, so a caller that assumes
     * support and checks neither will silently process messages it asked to exclude.
     */
    ReceivedAfter?: Date;

    /**
     * Optional. Restrict results to messages received at or BEFORE this instant. Inclusive, and
     * subject to the same capability caveat as `ReceivedAfter`.
     */
    ReceivedBefore?: Date;

    /**
     * Optional. Restrict results to messages directly contained in one of the specified
     * folders or labels. Accepts well-known aliases (`'inbox'`, `'sent'`, `'drafts'`,
     * `'archive'`, `'trash'`, `'spam'`), custom folder/label display names (e.g. `'GitHub'`),
     * nested folder paths (e.g. `'Inbox/GitHub'`), or raw provider folder/label IDs.
     *
     * Matches messages directly in the named folder(s) — not arbitrary child subfolders unless
     * explicitly included. Subject to `MessageRetrievalCapabilities.FilterByFolder` and reported
     * via `GetMessagesResult.AppliedFilters.IncludeFolders`.
     */
    IncludeFolders?: string[];

    /**
     * Optional. Exclude messages belonging to any of the specified folders or labels
     * (e.g. `['GitHub', 'Deleted Items', 'Junk Email']`). Accepts well-known aliases,
     * custom display names, nested folder paths, or raw provider folder/label IDs.
     *
     * Subject to `MessageRetrievalCapabilities.FilterByFolder` and reported via
     * `GetMessagesResult.AppliedFilters.ExcludeFolders`.
     */
    ExcludeFolders?: string[];
};

/**
 * What a provider can actually do when asked to narrow a message read.
 *
 * This exists because `GetMessages` is abstract: there is no base implementation to fall back on, so
 * an unsupported filter is simply ignored by whichever provider received it. Ignoring a date bound
 * is not a cosmetic failure — the caller gets MORE messages than it asked for and has no way to tell
 * that from a mailbox that genuinely holds them. Declaring capability makes that knowable before the
 * call, and `GetMessagesResult.AppliedFilters` makes it checkable after.
 *
 * The base class declares everything FALSE. A provider opts in by overriding, so a provider that has
 * not considered the question is described accurately rather than optimistically.
 */
export type MessageRetrievalCapabilities = {
    /** Whether `ReceivedAfter` / `ReceivedBefore` are pushed to the provider rather than ignored. */
    FilterByReceivedDate: boolean;
    /** Whether `UnreadOnly` is pushed to the provider rather than ignored. */
    FilterByUnread: boolean;
    /** Whether `IncludeFolders` / `ExcludeFolders` are pushed to the provider rather than ignored. */
    FilterByFolder: boolean;
};

/**
 * Which of the requested narrowings the provider actually applied on this call.
 *
 * A field is true only when the provider pushed that constraint down to the underlying service. It
 * is false both when the caller did not ask and when the provider could not comply, so it answers
 * "is this result set narrowed" rather than "what did the caller request" — the former is what a
 * caller needs to decide whether to filter again itself.
 */
export type AppliedMessageFilters = {
    ReceivedAfter: boolean;
    ReceivedBefore: boolean;
    UnreadOnly: boolean;
    IncludeFolders?: boolean;
    ExcludeFolders?: boolean;
};


export type GetMessageMessage = {
    From: string;
    To: string,
    /**
     * All To recipients of the message, normalized to bare email addresses.
     * Unlike `To` — whose meaning is provider-specific for historical reasons
     * (MS Graph populates it from the first reply-to address; Gmail from the raw
     * `To:` header) — this is the actual recipient list as received. Optional:
     * providers that cannot supply it leave it undefined.
     */
    ToRecipients?: string[];
    /**
     * All CC recipients of the message, normalized to bare email addresses.
     * Optional: providers that cannot supply it leave it undefined.
     */
    CCRecipients?: string[];
    /**
     * All BCC recipients of the message, normalized to bare email addresses. Only a copy held by
     * the sending mailbox carries them. Optional: undefined means the provider does not say.
     */
    BCCRecipients?: string[];
    /**
     * Whether the mailbox being read sent the message (`Outbound`) or received it (`Inbound`).
     * A message sent on someone's behalf from this mailbox is `Outbound` even though its From is
     * the other person. Optional: undefined means the provider does not say.
     */
    Direction?: 'Inbound' | 'Outbound';
    Body: string;
    /**
     * Optional HTML body when the inbound transport delivers both plain text and HTML.
     */
    HTMLBody?: string;
    /**
     * RFC 5322 Message-ID header value (e.g. `<abc@example.com>`) when supplied by the transport.
     */
    InternetMessageID?: string;
    /**
     * RFC 5322 In-Reply-To header value for email reply threading.
     */
    InReplyTo?: string;
    /**
     * Ordered RFC 5322 References message-ID chain for email thread reconstruction.
     */
    References?: string[];
    /**
     * Parsed RFC 5322 headers (lower-cased keys; scalar or string[] for repeated headers).
     */
    Headers?: Record<string, string | string[]>;
    /**
     * In some providers, such as MS Graph, replies can be sent to multiple other recipients
     * rather than just the original sender
     */
    ReplyTo?: string[];
    Subject?: string;
    ExternalSystemRecordID?: string;
    /**
     * The ID of the thread the message belongs to
     */
    ThreadID?: string;
    /**
     * Provider folder or primary label ID containing the message, when available.
     */
    FolderID?: string;
    /**
     * Human-readable display name of the folder or primary label containing the message,
     * when resolved by the provider.
     */
    FolderName?: string;
    /**
     * Date and times associated with the message
     */
    CreatedAt?: Date;
    LastModifiedAt?: Date;
    ReceivedAt?: Date;
    SentAt?: Date;
};

export type GetMessagesResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * If populated, holds provider-specific data that is returned from the provider
     */
    SourceData?: T[];
    /**
     * Messages returned in a standardized format
     */
    Messages: GetMessageMessage[];
    /**
     * Which requested narrowings were actually pushed to the provider. Optional for backwards
     * compatibility: a provider that predates this field returns undefined, which a caller must read
     * as "unknown", NOT as "applied".
     */
    AppliedFilters?: AppliedMessageFilters;
};

/**
 * Calendar retrieval.
 *
 * SEPARATE FROM GetMessages RATHER THAN A MODE OF IT. A calendar read is bounded by a TIME WINDOW,
 * not by a count and a folder: "the next 200 messages" is a sensible request and "the next 200
 * events" is not — what a caller wants is "everything between these two instants". Folding that into
 * `GetMessagesParams` would have left `NumMessages` meaning something different depending on a flag.
 */
export type GetEventsParams<T = Record<string, any>> = {
    /**
     * Whose calendar to read - typically an email address. Optional for providers whose credentials
     * are already scoped to one calendar, matching `GetMessagesParams.Identifier`.
     */
    Identifier?: string;
    /**
     * Hard cap on events returned. A window can be far larger than a caller wants to process.
     *
     * A CAP, NOT A GUARANTEE OF COMPLETENESS. Providers are expected to translate this to their own
     * page-size parameter, so the result is bounded by ONE provider page and a value above the
     * provider's own maximum may be ignored, silently capped, or rejected — the behaviour is the
     * provider's, not this contract's. A caller that needs every event in a window must narrow the
     * window rather than raise this number.
     */
    NumEvents: number;
    /**
     * Start of the window.
     *
     * THE WINDOW SELECTS OVERLAP, NOT START TIMES. An event that began before `StartDateTime` and is
     * still running when the window opens is IN the result. Verified against Microsoft Graph
     * `/calendarView`, which is the reference implementation: an event starting 45 minutes before a
     * window boundary was returned by the window that opened mid-event.
     *
     * The consequence is for callers, so it is stated here rather than left to be discovered: an
     * event that straddles a boundary appears in BOTH adjacent windows. Incremental sync must dedupe
     * on the event id — advancing a watermark past the window end and assuming each event is seen
     * once will double-file every meeting that crosses it.
     *
     * SUPPLYING BOTH BOUNDS CHANGES WHAT YOU GET, and providers must say which they did via
     * `RecurrenceExpanded`. With a window, a provider that can expand recurrence returns one entry
     * per OCCURRENCE; without one it returns series masters, and a weekly stand-up is a single row
     * whose start time is months old. For logging what actually happened, occurrences are what you
     * want — so callers doing incremental sync should pass both.
     */
    StartDateTime?: Date;
    /** End of the window. See {@link GetEventsParams.StartDateTime}. */
    EndDateTime?: Date;
    /**
     * Whether to include events the organizer cancelled. Default false: a cancellation is normally
     * noise, but a system that logs history needs it, and it cannot be recovered after the fact.
     */
    IncludeCancelled?: boolean;
    /** Optional calendar ID within the mailbox/account; defaults to the primary calendar. */
    CalendarID?: string;
    /** Provider-specific escape hatch, matching `GetMessagesParams.ContextData`. */
    ContextData?: T;
};

/**
 * One calendar event, normalized.
 *
 * Deliberately thin. `SourceData` on the result carries the provider's own payload verbatim, and a
 * caller that needs fidelity should read that — the same split `GetMessagesResult` makes, and for
 * the same reason: normalizing is lossy and the losses differ per provider.
 */
export type GetEventsEvent = {
    /** Provider's stable id for this event or occurrence. The de-duplication key. */
    ExternalSystemRecordID: string;
    /** The series this occurrence belongs to, when the provider distinguishes them. */
    SeriesID?: string | null;
    Subject: string;
    Body?: string;
    /** Null when the provider supplied a start that could not be interpreted - never silently "now". */
    StartTime: Date | null;
    EndTime: Date | null;
    Location?: string | null;
    Organizer?: string;
    /** Bare addresses, organizer excluded. */
    Attendees: string[];
    IsCancelled: boolean;
    /** Calendar ID within the account that owns this occurrence, when known. */
    CalendarID?: string;
    /** True when the event spans whole calendar days (date-only bounds). */
    IsAllDay?: boolean;
    /** RFC 5545 iCalendar UID shared across attendee copies. */
    ICalUID?: string | null;
    /** Online meeting join URL (Teams, Google Meet, Zoom, MJ Meet). */
    OnlineMeetingUrl?: string | null;
    /** Normalized online meeting provider kind when known. */
    OnlineMeetingProvider?: CalendarOnlineMeetingProvider | null;
    /** Availability status (free/tentative/busy/oof/workingElsewhere/unknown). */
    ShowAs?: CalendarShowAs;
    /** Acting user's response status on this event. */
    ResponseStatus?: CalendarAttendeeResponse;
    /** Organizer display name when reported by the provider. */
    OrganizerName?: string;
    /** Full attendee records with display names, required/optional flags, and RSVP status. */
    AttendeeDetails?: CalendarEventAttendee[];
    /** Deep link to view the event in the provider's web client. */
    WebLink?: string | null;
    /** True when the event is marked private or confidential by the provider. */
    IsPrivate?: boolean;
    /** Human-readable recurrence summary when the event is part of a recurring series. */
    RecurrenceSummary?: string | null;
    /** Last modified timestamp reported by the provider. */
    LastModified?: Date | null;
};

export type GetEventsResult<T = Record<string, any>> = BaseMessageResult & {
    /** The provider's own payloads, verbatim. */
    SourceData?: T[];
    /** Normalized events. */
    Events: GetEventsEvent[];
    /**
     * Whether recurring series were expanded into individual occurrences.
     *
     * Reported rather than assumed because it silently changes what the caller received, and the two
     * are indistinguishable by inspection: a series master and a single occurrence look alike. A
     * caller logging attendance needs occurrences; one listing "what meetings exist" may not.
     */
    RecurrenceExpanded?: boolean;
    /** True when additional pages/events exist beyond the returned slice (coverage is truncated). */
    HasMore?: boolean;
};

/**
 * Normalized free/busy slot within a schedule window.
 */
export type FreeBusyScheduleSlot = {
    StartTime: Date;
    EndTime: Date;
    Status: 'Free' | 'Tentative' | 'Busy' | 'OutOfOffice' | 'WorkingElsewhere' | 'Unknown';
    Subject?: string;
};

export type GetFreeBusyParams<T = Record<string, unknown>> = {
    /** Acting user mailbox identifier (e.g., contextUser.Email). */
    Identifier?: string;
    /** Target email addresses whose schedules should be queried. */
    Schedules: string[];
    StartDateTime: Date;
    EndDateTime: Date;
    /** Interval granularity in minutes (defaults to 30). */
    AvailabilityViewIntervalMinutes?: number;
    ContextData?: T;
};

export type GetFreeBusyResult<T = Record<string, unknown>> = BaseMessageResult & {
    Schedules: Array<{
        ScheduleID: string;
        AvailabilityView?: string;
        Slots: FreeBusyScheduleSlot[];
        Error?: string;
    }>;
    SourceData?: T[];
};

export type MeetingTimeSuggestion = {
    StartTime: Date;
    EndTime: Date;
    Confidence: number;
    OrganizerAvailability?: string;
    AttendeeAvailability: Array<{ Email: string; Availability: string }>;
    SuggestionReason?: string;
};

export type FindMeetingTimesParams<T = Record<string, unknown>> = {
    /** Organizer mailbox identifier (e.g., contextUser.Email). */
    Identifier?: string;
    Attendees: Array<{ Email: string; Required?: boolean }>;
    StartDateTime: Date;
    EndDateTime: Date;
    DurationMinutes: number;
    MaxCandidates?: number;
    MinimumAttendeePercentage?: number;
    ContextData?: T;
};

export type FindMeetingTimesResult<T = Record<string, unknown>> = BaseMessageResult & {
    Suggestions: MeetingTimeSuggestion[];
    EmptySuggestionsReason?: string;
    SourceData?: T;
};

export type CreateCalendarEventParams<T = Record<string, unknown>> = {
    /** Organizer mailbox identifier (e.g., contextUser.Email). */
    Identifier?: string;
    Subject: string;
    Body?: string;
    IsHTML?: boolean;
    StartTime: Date;
    EndTime: Date;
    TimeZone?: string;
    Location?: string;
    Attendees?: Array<{ Email: string; Name?: string; Required?: boolean }>;
    IsOnlineMeeting?: boolean;
    /** When true, validates and builds the payload without calling the external provider API. */
    DryRun?: boolean;
    ContextData?: T;
};

export type CreateCalendarEventResult<T = Record<string, unknown>> = BaseMessageResult & {
    Event?: GetEventsEvent;
    OnlineMeetingUrl?: string | null;
    DryRun?: boolean;
    SourceData?: T;
};

export type UpdateCalendarEventParams<T = Record<string, unknown>> = {
    /** Organizer mailbox identifier (e.g., contextUser.Email). */
    Identifier?: string;
    EventID: string;
    Subject?: string;
    Body?: string;
    IsHTML?: boolean;
    StartTime?: Date;
    EndTime?: Date;
    TimeZone?: string;
    Location?: string;
    Attendees?: Array<{ Email: string; Name?: string; Required?: boolean }>;
    DryRun?: boolean;
    ContextData?: T;
};

export type UpdateCalendarEventResult<T = Record<string, unknown>> = BaseMessageResult & {
    Event?: GetEventsEvent;
    DryRun?: boolean;
    SourceData?: T;
};

export type RespondToCalendarEventParams<T = Record<string, unknown>> = {
    /** Attendee mailbox identifier (e.g., contextUser.Email). */
    Identifier?: string;
    /** Optional specific calendar ID when responding to an event on a secondary/shared calendar. */
    CalendarID?: string;
    EventID: string;
    Response: 'Accept' | 'TentativelyAccept' | 'Decline';
    Comment?: string;
    SendResponse?: boolean;
    DryRun?: boolean;
    ContextData?: T;
};

export type RespondToCalendarEventResult = BaseMessageResult & {
    DryRun?: boolean;
};

export type CancelCalendarEventParams<T = Record<string, unknown>> = {
    /** Organizer mailbox identifier (e.g., contextUser.Email). */
    Identifier?: string;
    EventID: string;
    Comment?: string;
    DryRun?: boolean;
    ContextData?: T;
};

export type CancelCalendarEventResult = BaseMessageResult & {
    DryRun?: boolean;
};

/**
 * Parameters for probing whether the configured enterprise credential has permission
 * to read mail and/or calendar for a specific user mailbox (Exchange RBAC / Workspace scope check).
 */
export type VerifyMailboxAccessParams = {
    Identifier: string;
    CheckMailRead?: boolean;
    CheckCalendarRead?: boolean;
};

export type VerifyMailboxAccessResult = BaseMessageResult & {
    Identifier: string;
    CanReadMail: boolean;
    CanReadCalendar: boolean;
    MailErrorMessage?: string;
    CalendarErrorMessage?: string;
};

export type ForwardMessageParams = {
    /**
     * The ID of the message to forward
     */
    MessageID: string;
    /**
     * An optional message to go along with the forwarded message
     */
    Message?: string;
    /**
     * Optional HTML message body to prepend when forwarding.
     */
    HTMLMessage?: string;
    /**
     * Optional subject override for the forwarded message.
     */
    Subject?: string;
    /*
    * The recipients to forward the message to
    */
    ToRecipients: string[];

    /*
    * The recipients to send a copy of the forwarded message to
    */
    CCRecipients?: string[];

    /*
    * The recipients to send a blind copy of the forwarded message to
    */
    BCCRecipients?: string[];

    /**
     * Optional file attachments to include on the forwarded message.
     */
    Attachments?: OutboundMessageAttachment[];

    /**
     * Provider-specific context data, as on the other message operations. MS Graph reads
     * `ContextData.Email` as the mailbox to forward from.
     */
    ContextData?: Record<string, unknown>;
};

export type ForwardMessageResult<T = Record<string, any>> = BaseMessageResult & {
    Result?: T;
};

export type ReplyToMessageParams<T = Record<string, any>> = {
    /**
     * The ID of the message to reply to
     */
    MessageID: string;
    /**
     * The message to send as a reply
     */
    Message: ProcessedMessage;

    /*
    * Provider-specific context data
    */
    ContextData?: T
};

export type ReplyToMessageResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * If populated, holds provider-specific result of replying to the message
     */
    Result?: T;
};

export type CreateDraftParams = {
    /**
     * The message to save as a draft
     */
    Message: ProcessedMessage;

    /**
     * Optional provider-specific context data
     */
    ContextData?: Record<string, any>;
};

export type CreateDraftResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The ID of the created draft in the provider's system
     */
    DraftID?: string;

    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

// ============================================================================
// NEW OPTIONAL OPERATIONS - Types for extended provider capabilities
// These operations are optional and providers return "not supported" by default
// ============================================================================

/**
 * Parameters for getting a single message by ID
 */
export type GetSingleMessageParams<T = Record<string, any>> = {
    /**
     * The ID of the message to retrieve
     */
    MessageID: string;
    /**
     * Optional, include the headers in the response (defaults to false)
     */
    IncludeHeaders?: boolean;
    /**
     * Optional, include attachments metadata in the response (defaults to false)
     */
    IncludeAttachments?: boolean;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of getting a single message
 */
export type GetSingleMessageResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The retrieved message in standardized format
     */
    Message?: GetMessageMessage;
    /**
     * If populated, holds provider-specific data that is returned from the provider
     */
    SourceData?: T;
};

/** Per-message failure detail returned when a batch mailbox operation partially fails. */
export type BatchMessageOperationFailure = {
    MessageID: string;
    ErrorMessage: string;
};

/**
 * Parameters for deleting one or more messages
 */
export type DeleteMessageParams<T = Record<string, any>> = {
    /**
     * The ID of a single message to delete (backwards-compatible single-message form).
     * Supply `MessageID`, `MessageIDs`, or both.
     */
    MessageID?: string;
    /**
     * Optional array of message IDs to delete in a single batch call.
     */
    MessageIDs?: string[];
    /**
     * If true, permanently delete the message(s). If false, move to trash (if supported).
     * Defaults to false.
     */
    PermanentDelete?: boolean;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of deleting one or more messages
 */
export type DeleteMessageResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * Count of messages successfully deleted/trashed.
     */
    DeletedCount?: number;
    /**
     * Per-message failures when operating on a batch.
     */
    FailedMessageIDs?: BatchMessageOperationFailure[];
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Parameters for moving one or more messages to a different folder/label
 */
export type MoveMessageParams<T = Record<string, any>> = {
    /**
     * The ID of a single message to move (backwards-compatible single-message form).
     * Supply `MessageID`, `MessageIDs`, or both.
     */
    MessageID?: string;
    /**
     * Optional array of message IDs to move in a single batch call.
     */
    MessageIDs?: string[];
    /**
     * The ID of the destination folder/label. Optional when `DestinationFolderName` is supplied.
     */
    DestinationFolderID?: string;
    /**
     * Optional display name or path (e.g. `'Low Priority'` or `'Projects/Alpha'`) of the destination
     * folder/label, automatically resolved via `ListFolders`.
     */
    DestinationFolderName?: string;
    /**
     * When `true` and `DestinationFolderName` does not yet exist, automatically creates the folder/label
     * via `CreateFolder` before moving messages. Defaults to `false`.
     */
    CreateFolderIfMissing?: boolean;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of moving one or more messages
 */
export type MoveMessageResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The new message ID after moving (some providers assign new IDs; populated for single-message moves)
     */
    NewMessageID?: string;
    /**
     * Count of messages successfully moved.
     */
    MovedCount?: number;
    /**
     * Resolved destination folder/label metadata when available.
     */
    DestinationFolder?: MessageFolder;
    /**
     * Per-message failures when operating on a batch.
     */
    FailedMessageIDs?: BatchMessageOperationFailure[];
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Parameters for creating a mail folder (MS Graph) or label (Gmail)
 */
export type CreateFolderParams<T = Record<string, unknown>> = {
    /**
     * Display name of the folder or label to create.
     */
    FolderName: string;
    /**
     * Optional ID of the parent folder/label for nested creation.
     */
    ParentFolderID?: string;
    /**
     * Optional display name of the parent folder/label for nested creation.
     */
    ParentFolderName?: string;
    /**
     * When `true` (default), checks whether a matching folder/label already exists and returns it
     * with `AlreadyExisted: true` instead of failing on duplicate creation.
     */
    IfNotExists?: boolean;
    /**
     * Optional target mailbox email address (for app-only providers).
     */
    MailboxEmail?: string;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of creating a mail folder or label
 */
export type CreateFolderResult<T = Record<string, unknown>> = BaseMessageResult & {
    /**
     * Created or existing folder metadata.
     */
    Folder?: MessageFolder;
    /**
     * True when `IfNotExists` matched an existing folder instead of creating a new one.
     */
    AlreadyExisted?: boolean;
    /**
     * Standardized structured error details (mirrors `StructuredError` for ergonomic access).
     */
    ErrorInfo?: CommunicationStructuredError;
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Represents a folder/mailbox in the provider's system
 */
export type MessageFolder = {
    /**
     * The unique ID of the folder
     */
    ID: string;
    /**
     * The display name of the folder
     */
    Name: string;
    /**
     * The ID of the parent folder, if any
     */
    ParentFolderID?: string;
    /**
     * The number of messages in the folder (if available)
     */
    MessageCount?: number;
    /**
     * The number of unread messages in the folder (if available)
     */
    UnreadCount?: number;
    /**
     * Whether this is a system folder (Inbox, Sent, Drafts, etc.)
     */
    IsSystemFolder?: boolean;
    /**
     * The type of system folder if IsSystemFolder is true
     */
    SystemFolderType?: 'inbox' | 'sent' | 'drafts' | 'trash' | 'spam' | 'archive' | 'other';
};

/**
 * Parameters for listing folders
 */
export type ListFoldersParams<T = Record<string, any>> = {
    /**
     * Optional, the ID of the parent folder to list children of.
     * If not provided, lists root-level folders.
     */
    ParentFolderID?: string;
    /**
     * Optional, include message counts in the response (defaults to false)
     */
    IncludeCounts?: boolean;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of listing folders
 */
export type ListFoldersResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The list of folders
     */
    Folders?: MessageFolder[];
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Parameters for marking message(s) as read or unread
 */
export type MarkAsReadParams<T = Record<string, any>> = {
    /**
     * The ID(s) of the message(s) to mark
     */
    MessageIDs: string[];
    /**
     * Whether to mark as read (true) or unread (false)
     */
    IsRead: boolean;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of marking message(s) as read/unread
 */
export type MarkAsReadResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * Count of messages successfully updated.
     */
    UpdatedCount?: number;
    /**
     * Per-message failures when operating on a batch.
     */
    FailedMessageIDs?: BatchMessageOperationFailure[];
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Parameters for archiving one or more messages
 */
export type ArchiveMessageParams<T = Record<string, any>> = {
    /**
     * The ID of a single message to archive (backwards-compatible single-message form).
     * Supply `MessageID`, `MessageIDs`, or both.
     */
    MessageID?: string;
    /**
     * Optional array of message IDs to archive in a single batch call.
     */
    MessageIDs?: string[];
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of archiving one or more messages
 */
export type ArchiveMessageResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * Count of messages successfully archived.
     */
    ArchivedCount?: number;
    /**
     * Per-message failures when operating on a batch.
     */
    FailedMessageIDs?: BatchMessageOperationFailure[];
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Parameters for searching messages
 */
export type SearchMessagesParams<T = Record<string, any>> = {
    /**
     * The search query string
     */
    Query: string;
    /**
     * Maximum number of results to return
     */
    MaxResults?: number;
    /**
     * Optional folder ID to limit search scope
     */
    FolderID?: string;
    /**
     * Optional date range start
     */
    FromDate?: Date;
    /**
     * Optional date range end
     */
    ToDate?: Date;
    /**
     * Optional, search only in specific fields
     */
    SearchIn?: ('subject' | 'body' | 'from' | 'to' | 'all')[];
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of searching messages
 */
export type SearchMessagesResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * Messages matching the search criteria
     */
    Messages?: GetMessageMessage[];
    /**
     * Total number of matches (may be greater than returned results)
     */
    TotalCount?: number;
    /**
     * If populated, holds provider-specific result data
     */
    SourceData?: T[];
};

/**
 * Represents an attachment on a message
 */
export type MessageAttachment = {
    /**
     * The unique ID of the attachment
     */
    ID: string;
    /**
     * The filename of the attachment
     */
    Filename: string;
    /**
     * The MIME type of the attachment
     */
    ContentType: string;
    /**
     * The size of the attachment in bytes
     */
    Size: number;
    /**
     * Whether this is an inline attachment (embedded in message body)
     */
    IsInline?: boolean;
    /**
     * Content ID for inline attachments
     */
    ContentID?: string;
};

/**
 * Parameters for listing attachments on a message
 */
export type ListAttachmentsParams<T = Record<string, any>> = {
    /**
     * The ID of the message to list attachments for
     */
    MessageID: string;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of listing attachments
 */
export type ListAttachmentsResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The list of attachments
     */
    Attachments?: MessageAttachment[];
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

/**
 * Parameters for downloading an attachment
 */
export type DownloadAttachmentParams<T = Record<string, any>> = {
    /**
     * The ID of the message containing the attachment
     */
    MessageID: string;
    /**
     * The ID of the attachment to download
     */
    AttachmentID: string;
    /**
     * Optional, provider-specific context data
     */
    ContextData?: T;
};

/**
 * Result of downloading an attachment
 */
export type DownloadAttachmentResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The attachment content as a Buffer
     */
    Content?: Buffer;
    /**
     * The attachment content as a base64-encoded string
     */
    ContentBase64?: string;
    /**
     * The filename of the attachment
     */
    Filename?: string;
    /**
     * The MIME type of the attachment
     */
    ContentType?: string;
    /**
     * If populated, holds provider-specific result data
     */
    Result?: T;
};

// ============================================================================
// PUSH-NOTIFICATION SUBSCRIPTIONS - Types for provider-agnostic push support
// These operations are optional and providers return "not supported" by default.
// Providers stay stateless: they know HOW to create/renew/delete a subscription with
// the remote service and HOW to parse an inbound notification, but never store state.
// ============================================================================

/**
 * The kinds of change a subscription can watch. Providers support a subset (discover
 * via {@link SubscriptionCapabilities.SupportedChangeTypes}).
 */
export type SubscriptionChangeType = 'created' | 'updated' | 'deleted';

/**
 * Parameters for creating a push-notification subscription with a remote messaging
 * service (e.g. Microsoft Graph change notifications).
 */
export type CreateSubscriptionParams<T = Record<string, any>> = {
    /**
     * What to watch - same semantics as {@link GetMessagesParams.Identifier}: an email
     * address/mailbox for email providers, a phone number for SMS, etc. Optional when
     * the credential itself is scoped to one mailbox/number.
     */
    Identifier?: string;
    /**
     * Which changes to watch, e.g. ['created']. The provider validates these against
     * what the remote service supports.
     */
    ChangeTypes: SubscriptionChangeType[];
    /**
     * Public HTTPS endpoint the remote service will call when a matching change occurs.
     */
    NotificationUrl: string;
    /**
     * Consumer-generated opaque secret the remote service echoes back in every
     * notification (Graph `clientState`). The consumer uses it to authenticate inbound
     * notifications. Providers pass it through; they do not store it.
     */
    ClientState: string;
    /**
     * Requested expiration. Providers clamp to the service maximum (Graph mail:
     * 4230 minutes). Ignored by services whose registrations don't expire.
     */
    RequestedExpiration?: Date;
    /**
     * Optional secondary endpoint for lifecycle events (Graph
     * `lifecycleNotificationUrl` - reauthorization required, subscription removed, etc.).
     */
    LifecycleNotificationUrl?: string;
    /**
     * Provider-specific extras (e.g. Graph: `{ folderName }` or `{ folderId }`;
     * Gmail: Pub/Sub topic).
     */
    ContextData?: T;
};

/**
 * Result of creating or renewing a subscription.
 */
export type SubscriptionResult<T = Record<string, any>> = BaseMessageResult & {
    /**
     * The remote service's subscription ID. The consumer must persist this to renew or
     * delete the subscription later.
     */
    SubscriptionID?: string;
    /**
     * When the subscription expires and must be renewed. `undefined` = never expires.
     */
    ExpiresAt?: Date;
    /**
     * If populated, holds provider-specific result data (matches the existing
     * `XResult<T>` convention across this file).
     */
    Result?: T;
};

/**
 * Parameters for renewing an existing subscription before it expires.
 */
export type RenewSubscriptionParams<T = Record<string, any>> = {
    /**
     * The remote service's subscription ID returned from {@link CreateSubscriptionParams}.
     */
    SubscriptionID: string;
    /**
     * Requested new expiration. Providers clamp to the service maximum.
     */
    RequestedExpiration?: Date;
    /**
     * Optional, provider-specific context data.
     */
    ContextData?: T;
};

/**
 * Parameters for deleting an existing subscription.
 */
export type DeleteSubscriptionParams<T = Record<string, any>> = {
    /**
     * The remote service's subscription ID to delete.
     */
    SubscriptionID: string;
    /**
     * Optional, provider-specific context data.
     */
    ContextData?: T;
};

/**
 * Provider metadata describing its subscription capabilities, so consumers can schedule
 * renewals and validate change types generically. Returned by
 * {@link BaseCommunicationProvider.GetSubscriptionCapabilities}; `undefined` there means
 * subscriptions are not supported.
 */
export type SubscriptionCapabilities = {
    /**
     * The maximum lifetime the remote service allows, in minutes. `undefined` = the
     * service's subscriptions do not expire.
     */
    MaxLifetimeMinutes?: number;
    /**
     * The change types this provider/service supports watching.
     */
    SupportedChangeTypes: SubscriptionChangeType[];
    /**
     * True when the remote service validates the notification endpoint at create time
     * (Graph performs a synchronous handshake requiring the endpoint to echo a token).
     */
    RequiresEndpointValidation: boolean;
    /**
     * True when the provider can programmatically create/delete the inbound registration
     * with the remote service ({@link BaseCommunicationProvider.CreateSubscription} /
     * {@link BaseCommunicationProvider.DeleteSubscription} are implemented). When false, the
     * provider only PARSES inbound notifications ({@link BaseCommunicationProvider.ParseNotification})
     * and the registration is managed out-of-band (DNS/console).
     *
     * Note {@link BaseCommunicationProvider.RenewSubscription} is independent: a provider may
     * support management but have no renewal concept (its registrations don't expire -
     * {@link SubscriptionCapabilities.MaxLifetimeMinutes} `undefined`), e.g. Twilio/SendGrid.
     * Only providers with a finite `MaxLifetimeMinutes` implement `RenewSubscription`.
     */
    SupportsSubscriptionManagement: boolean;
    /**
     * True when {@link BaseCommunicationProvider.ParseNotification} returns the full message
     * inline in {@link NormalizedNotification.Message} (SendGrid Inbound Parse, Twilio SMS),
     * so consumers need not re-fetch. False for HINT-mode providers (Graph, Gmail) where the
     * notification only carries {@link NormalizedNotification.MessageIDs} to pull with.
     */
    DeliversPayloadInline: boolean;
};

/**
 * Transport-neutral capture of an inbound webhook call. The consumer owns the HTTP
 * server and builds this from the raw request; base-types stays web-framework-free.
 *
 * DECODING CONTRACT: `Headers` and `QueryParams` contain framework-DECODED values
 * (what Express/Fastify hand you). Providers use them verbatim and never URL-decode
 * again. `RawBody` is the exact raw body string, byte-for-byte - required for
 * signature-verification schemes.
 */
export type WebhookNotificationInput = {
    /**
     * HTTP headers with header names lower-cased; values already framework-decoded.
     */
    Headers: Record<string, string>;
    /**
     * Query-string parameters; values already framework-decoded - providers must not
     * decode again.
     */
    QueryParams: Record<string, string>;
    /**
     * The exact raw body string, byte-for-byte.
     */
    RawBody: string;
    /**
     * Optional raw request body bytes (preserving binary multipart payloads without UTF-8 coercion).
     * Providers parsing multipart/form-data MUST prefer this over `RawBody` when supplied.
     */
    RawBodyBuffer?: Uint8Array;
    /**
     * The full public URL the notification was received on (used by signature schemes
     * such as Twilio's, which sign the URL plus params).
     */
    RequestUrl?: string;
    /**
     * The HTTP method of the inbound request.
     */
    Method?: string;
};

/**
 * A single normalized notification parsed from an inbound webhook payload.
 *
 * ## Two delivery modes: HINT vs. INLINE PAYLOAD
 *
 * A notification is a HINT by default: it signals that something changed and the consumer
 * re-fetches content through the authenticated pull methods
 * ({@link BaseCommunicationProvider.GetMessages} / {@link BaseCommunicationProvider.GetSingleMessage}),
 * addressed by {@link NormalizedNotification.MessageIDs}. This is the safest mode - a forged
 * notification is harmless (worst case: one extra empty sweep) because the real content only
 * ever comes from an authenticated pull.
 *
 * Some transports, however, deliver the FULL message inline in the webhook body itself
 * (SendGrid Inbound Parse posts the entire parsed email; Twilio posts the SMS body). For
 * those, re-fetching is wasteful or impossible (SendGrid has no inbound-retrieval API at
 * all). Such providers populate {@link NormalizedNotification.Message} with the parsed
 * content, and the consumer uses it directly instead of pulling. A provider signals which
 * mode it uses via {@link SubscriptionCapabilities.DeliversPayloadInline}.
 *
 * This inline-OR-pointer shape mirrors the established MJ duality (`FileOutputRef`'s
 * `fileData?` vs `fileId?`, `ArtifactVersion.ContentMode` 'Text' vs 'File', `MediaOutput`'s
 * `data?` vs `url?`): exactly one of the two carries the content for a given provider.
 *
 * SECURITY NOTE for inline mode: because the payload IS the data path, a provider that sets
 * {@link NormalizedNotification.Message} MUST also authenticate the notification
 * ({@link ParseNotificationResult.SignatureValid}) - or the consumer must - since a forged
 * inline notification is no longer harmless. Providers whose inbound transport is unsigned
 * (SendGrid Inbound Parse) rely on the consumer's URL secret / network controls; this is
 * documented per-provider.
 */
/**
 * Ephemeral binary attachment extracted during inbound webhook parsing (e.g. SendGrid Inbound Parse).
 * Ingress handlers persist these bytes to file storage and strip them before queueing work items.
 */
export type InboundBinaryAttachment = {
    /** Original filename reported by the MIME Content-Disposition header. */
    FileName: string;
    /** Declared MIME content type (e.g. `application/pdf`). */
    ContentType: string;
    /** Exact raw attachment bytes without UTF-8 decoding. */
    ContentBytes: Uint8Array;
    /** Optional Content-ID for inline MIME parts. */
    ContentID?: string;
    /** Optional multipart form field name (e.g. `attachment1`). */
    FieldName?: string;
};

/**
 * Opaque storage reference for an inbound attachment persisted to MJ File Storage at ingress.
 * Placed on `NormalizedNotification.StoredAttachments` so queued payloads stay compact and binary-free.
 */
export type StoredInboundAttachmentRef = {
    /** `MJ: Files` ID when persisted to FileStorageEngine, or null when blocked/unpersisted. */
    FileID: string | null;
    /** Sanitized filename safe for display and storage paths. */
    FileName: string;
    /** Safe MIME content type (active HTML/SVG forced to `application/octet-stream`). */
    ContentType: string;
    /** Exact byte length of the attachment. */
    SizeBytes: number;
    /** Lowercase SHA-256 hex digest of the raw binary bytes. */
    Sha256Hex: string;
    /** Optional Content-ID for inline MIME parts. */
    ContentID?: string;
    /** True when attachment was rejected by count, size, or blocked executable/MIME policy. */
    Blocked?: boolean;
    /** Diagnostic reason when Blocked is true or storage was unavailable. */
    BlockedReason?: string;
};

export type NormalizedNotification = {
    /**
     * `'message'` for a content-change notification, `'lifecycle'` for a subscription
     * lifecycle event (see {@link NormalizedNotification.LifecycleEvent}), or `'activity'`
     * for normalized delivery/engagement webhook events.
     */
    Kind: 'message' | 'lifecycle' | 'activity';
    /**
     * The remote subscription ID this notification concerns, when the service includes
     * it (Graph does).
     */
    SubscriptionID?: string;
    /**
     * Echo of {@link CreateSubscriptionParams.ClientState}. The consumer MUST verify it
     * (constant-time) against the secret stored alongside the subscription.
     */
    ClientState?: string;
    /**
     * Which mailbox / phone number this concerns, when derivable from the payload.
     */
    Identifier?: string;
    /**
     * The kind of change, when the service reports it.
     */
    ChangeType?: SubscriptionChangeType;
    /**
     * Provider message IDs when the notification carries them (Graph `resourceData.id`,
     * Twilio `MessageSid`). An empty array means "something changed; do a targeted
     * {@link BaseCommunicationProvider.GetMessages}". This is the HINT/pointer path; for
     * inline-payload providers it may still be populated (e.g. Twilio's `MessageSid`) so a
     * consumer CAN re-fetch, but {@link NormalizedNotification.Message} is present and
     * authoritative.
     */
    MessageIDs: string[];
    /**
     * The fully parsed inbound message, present ONLY when the provider's transport delivers
     * the content inline (see {@link SubscriptionCapabilities.DeliversPayloadInline}).
     * When set, the consumer uses this directly and does NOT need to re-fetch via
     * {@link BaseCommunicationProvider.GetMessages}. `undefined` for HINT-mode providers
     * (Graph, Gmail), where the content must be pulled using {@link NormalizedNotification.MessageIDs}.
     */
    Message?: GetMessageMessage;
    /**
     * For `Kind: 'lifecycle'`: which lifecycle event occurred.
     */
    LifecycleEvent?: 'subscriptionRemoved' | 'missed' | 'reauthorizationRequired';
    /**
     * For `Kind: 'activity'`: normalized delivery and engagement events extracted from the webhook payload.
     */
    ActivityEvents?: NormalizedActivityEvent[];
    /**
     * All SMTP delivery recipient addresses (e.g. SendGrid `envelope.to`) normalized to bare emails.
     * Used for multi-recipient agent routing while preserving RFC 5322 `To`/`CC` headers on `Message`.
     */
    DeliveryRecipients?: string[];
    /**
     * Ephemeral binary attachments extracted from `WebhookNotificationInput.RawBodyBuffer`.
     * Stripped by HTTP ingress after persisting into MJ File Storage as `StoredAttachments`.
     */
    BinaryAttachments?: InboundBinaryAttachment[];
    /**
     * Opaque MJ File Storage references for persisted inbound attachments (safe for WorkQueue JSON).
     */
    StoredAttachments?: StoredInboundAttachmentRef[];
    /**
     * The raw provider payload for this item, for consumer needs beyond the normalized
     * fields above.
     */
    RawData?: unknown;
};

/**
 * Result of parsing an inbound push notification via
 * {@link BaseCommunicationProvider.ParseNotification}.
 */
export type ParseNotificationResult = BaseMessageResult & {
    /**
     * Endpoint-validation handshake (Graph `validationToken`). When set, the consumer
     * MUST send exactly this response and process nothing else.
     */
    Handshake?: {
        /** The HTTP status to respond with (Graph handshake: 200). */
        ResponseStatus: number;
        /** The exact body to respond with (the validation token). */
        ResponseBody: string;
        /** The Content-Type to respond with (Graph handshake: 'text/plain'). */
        ResponseContentType: string;
    };
    /**
     * Cryptographic signature-verification outcome, where the provider has a scheme
     * (Twilio HMAC, SendGrid ECDSA). `undefined` = no signature scheme exists (Graph) -
     * the consumer authenticates via {@link NormalizedNotification.ClientState} instead.
     */
    SignatureValid?: boolean;
    /**
     * The normalized notifications extracted from the payload (one per item in the
     * service's batch). Empty for handshake and malformed-input results.
     */
    Notifications: NormalizedNotification[];
    /**
     * The HTTP status the consumer should respond with after accepting (Graph expects a
     * fast 202).
     */
    SuggestedResponseStatus: number;
};

/**
 * Enumeration of all supported provider operations.
 * Use with getSupportedOperations() to discover provider capabilities.
 */
export type ProviderOperation =
    | 'SendSingleMessage'
    | 'GetMessages'
    | 'GetSingleMessage'
    | 'ForwardMessage'
    | 'ReplyToMessage'
    | 'CreateDraft'
    | 'DeleteMessage'
    | 'MoveMessage'
    | 'ListFolders'
    | 'CreateFolder'
    | 'MarkAsRead'
    | 'ArchiveMessage'
    | 'SearchMessages'
    | 'ListAttachments'
    | 'DownloadAttachment'
    | 'CreateSubscription'
    | 'RenewSubscription'
    | 'DeleteSubscription'
    | 'ParseNotification'
    | 'GetEvents'
    | 'ListCalendars'
    | 'CreateEvent'
    | 'UpdateEvent'
    | 'CancelEvent'
    | 'GetEvent'
    | 'SyncEvents'
    | 'GetFreeBusy'
    | 'FindMeetingTimes'
    | 'CreateCalendarEvent'
    | 'UpdateCalendarEvent'
    | 'RespondToCalendarEvent'
    | 'CancelCalendarEvent'
    | 'VerifyMailboxAccess'
    | 'CreateDomainAuthentication'
    | 'VerifyDomainAuthentication'
    | 'DeleteDomainAuthentication';


/**
 * Base class for all communication providers. Each provider sub-classes this base class and implements functionality specific to the provider.
 *
 * @remarks
 * All methods accept an optional `credentials` parameter that allows per-request credential overrides.
 * When credentials are provided, they take precedence over environment variables.
 * Set `credentials.disableEnvironmentFallback = true` to disable environment variable fallback.
 *
 * Each provider defines its own credential interface that extends `ProviderCredentialsBase`.
 * For example, `SendGridCredentials`, `MSGraphCredentials`, etc.
 *
 * @example
 * ```typescript
 * // Use environment credentials (default behavior)
 * await provider.SendSingleMessage(message);
 *
 * // Override with request credentials
 * await provider.SendSingleMessage(message, { apiKey: 'SG.xxx' });
 *
 * // Require explicit credentials (no env fallback)
 * await provider.SendSingleMessage(message, {
 *     apiKey: 'SG.xxx',
 *     disableEnvironmentFallback: true
 * });
 * ```
 */
export abstract class BaseCommunicationProvider {
    /**
     * What this provider can narrow on when reading messages. See `MessageRetrievalCapabilities`.
     *
     * Deliberately declares nothing supported. A provider that can push a filter down overrides this
     * and says so; one that has not been updated keeps describing itself accurately instead of
     * promising a filter it silently ignores.
     */
    public get MessageRetrieval(): MessageRetrievalCapabilities {
        return { FilterByReceivedDate: false, FilterByUnread: false, FilterByFolder: false };
    }

    /**
     * Sends a single message using the provider
     * @param message - The processed message to send
     * @param credentials - Optional credentials override for this request.
     *                      Provider-specific credential interface (e.g., SendGridCredentials).
     *                      If not provided, uses environment variables.
     * @returns Promise<MessageResult> - Result of the send operation
     */
    public abstract SendSingleMessage(
        message: ProcessedMessage,
        credentials?: ProviderCredentialsBase
    ): Promise<MessageResult>

    /**
     * Fetches messages using the provider
     * @param params - Parameters for fetching messages
     * @param credentials - Optional credentials override for this request
     * @returns Promise<GetMessagesResult> - Retrieved messages
     */
    public abstract GetMessages(
        params: GetMessagesParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetMessagesResult>

    /**
     * Forwards a message to another client using the provider
     * @param params - Parameters for forwarding the message
     * @param credentials - Optional credentials override for this request
     * @returns Promise<ForwardMessageResult> - Result of the forward operation
     */
    public abstract ForwardMessage(
        params: ForwardMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ForwardMessageResult>

    /**
     * Replies to a message using the provider
     * @param params - Parameters for replying to the message
     * @param credentials - Optional credentials override for this request
     * @returns Promise<ReplyToMessageResult> - Result of the reply operation
     */
    public abstract ReplyToMessage(
        params: ReplyToMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ReplyToMessageResult>

    /**
     * Creates a draft message using the provider.
     * Providers that don't support drafts should return Success: false
     * with an appropriate error message.
     * @param params - Parameters for creating the draft
     * @param credentials - Optional credentials override for this request
     * @returns Promise<CreateDraftResult> - Result containing draft ID if successful
     */
    public abstract CreateDraft(
        params: CreateDraftParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CreateDraftResult>

    // ========================================================================
    // OPTIONAL OPERATIONS - Override in subclasses to provide implementation
    // Default implementations return "not supported" error
    // ========================================================================

    /**
     * Returns the name of this provider for use in error messages.
     * Override in subclasses to provide a more descriptive name.
     */
    protected get ProviderName(): string {
        return this.constructor.name;
    }

    /**
     * Returns the list of operations supported by this provider.
     * Override in subclasses to accurately reflect capabilities.
     * Default implementation returns only the core abstract methods.
     */
    public getSupportedOperations(): ProviderOperation[] {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return ['SendSingleMessage', 'GetMessages', 'ForwardMessage', 'ReplyToMessage', 'CreateDraft'];
    }

    /**
     * Checks if this provider supports a specific operation.
     * @param operation - The operation to check
     * @returns true if the operation is supported
     */
    public SupportsOperation(operation: ProviderOperation): boolean {
        return this.getSupportedOperations().includes(operation);
    }

    /** @deprecated Use {@link SupportsOperation}. */
    public supportsOperation(operation: ProviderOperation): boolean {
        return this.SupportsOperation(operation);
    }

    /**
     * Gets a single message by ID.
     * Override in subclasses that support this operation.
     * @param params - Parameters for retrieving the message
     * @param credentials - Optional credentials override for this request
     * @returns Promise<GetSingleMessageResult> - The retrieved message
     */
    public async GetSingleMessage(
        params: GetSingleMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetSingleMessageResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support GetSingleMessage (MessageID: ${params.MessageID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Deletes a message.
     * Override in subclasses that support this operation.
     * @param params - Parameters for deleting the message
     * @param credentials - Optional credentials override for this request
     * @returns Promise<DeleteMessageResult> - Result of the delete operation
     */
    public async DeleteMessage(
        params: DeleteMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<DeleteMessageResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support DeleteMessage (MessageID: ${params.MessageID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Moves a message to a different folder.
     * Override in subclasses that support this operation.
     * @param params - Parameters for moving the message
     * @param credentials - Optional credentials override for this request
     * @returns Promise<MoveMessageResult> - Result of the move operation
     */
    public async MoveMessage(
        params: MoveMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<MoveMessageResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support MoveMessage (MessageID: ${params.MessageID}, DestinationFolderID: ${params.DestinationFolderID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Reads calendar events for one identifier.
     *
     * CONCRETE, NOT ABSTRACT, and deliberately so: making it abstract would break every existing
     * provider at compile time for a capability most of them will never have. A provider that
     * supports it overrides this and adds 'GetEvents' to getSupportedOperations(); everything else
     * inherits a refusal that NAMES ITSELF, so a caller learns which provider declined rather than
     * receiving an empty list it cannot distinguish from an empty calendar.
     *
     * That distinction is the whole reason this returns Success:false rather than `{Events: []}`.
     * "This provider cannot look" and "there was nothing in the window" are different facts, and a
     * caller advancing a watermark must not treat the first as the second.
     *
     * @param params - which calendar, what window, how many
     * @param credentials - optional per-request credentials override
     */
    /**
     * Declares the provider's metadata-driven calendar capabilities.
     * Subclasses with calendar support should override this to expose provider-specific capabilities
     * (e.g., Teams vs Google Meet creation, room resources, multi-calendar listing).
     */
    public GetCalendarCapabilities(): CalendarCapabilities {
        return {
            SupportsCalendarRead: this.SupportsOperation('GetEvents'),
            SupportsCalendarWrite:
                this.SupportsOperation('CreateCalendarEvent') || this.SupportsOperation('CreateEvent'),
            SupportsFreeBusy: this.SupportsOperation('GetFreeBusy'),
            SupportsFindMeetingTimes: this.SupportsOperation('FindMeetingTimes'),
            SupportsRSVP: this.SupportsOperation('RespondToCalendarEvent'),
            SupportsRecurrence: this.SupportsOperation('GetEvents'),
            SupportsOnlineMeetingCreation: false,
            OnlineMeetingProvider: null,
            SupportsMultipleCalendars: this.SupportsOperation('ListCalendars'),
            SupportsRoomResources: false,
            SupportsIncrementalSync: this.SupportsOperation('SyncEvents'),
        };
    }

    /**
     * Lists calendars accessible to the mailbox/account. Providers that support multi-calendar
     * discovery override this and include `'ListCalendars'` in `getSupportedOperations()`.
     */
    public async ListCalendars(
        params: ListCalendarsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ListCalendarsResult> {
        return {
            Success: false,
            Calendars: [],
            ErrorMessage: `${this.ProviderName} does not support ListCalendars (Identifier: ${params.Identifier || 'none'}, credentials provided: ${!!credentials})`,
        };
    }

    public async GetEvents(
        params: GetEventsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetEventsResult> {
        return {
            Success: false,
            Events: [],
            ErrorMessage: `${this.ProviderName} does not support GetEvents (Identifier: ${params.Identifier || 'none'}, credentials provided: ${!!credentials})`
        };
    }

    // ========================================================================
    // CALENDAR EVENTS - create, update, cancel, read one, sync (see Calendar.ts)
    // Concrete for the same reason GetEvents is: a provider without a calendar inherits a refusal
    // that names itself and the operation, instead of failing to compile. A provider that supports
    // them overrides each one, lists it in getSupportedOperations(), and runs CalendarTargetError
    // first: these operations never act on a default account.
    // ========================================================================

    /**
     * Creates an event in the target calendar. With attendees, the provider sends the invitations.
     * @param params - the calendar (required) and the event
     * @param credentials - optional per-request credentials override
     */
    public async CreateEvent(params: CreateEventParams, credentials?: ProviderCredentialsBase): Promise<CalendarEventResult> {
        return { Success: false, ErrorMessage: this.calendarRefusal('CreateEvent', params.Target, credentials) };
    }

    /**
     * Changes the given fields of an event. A changed attendee list replaces the old one.
     * @param params - the calendar (required), the event's ID in it, and the changes
     * @param credentials - optional per-request credentials override
     */
    public async UpdateEvent(params: UpdateEventParams, credentials?: ProviderCredentialsBase): Promise<CalendarEventResult> {
        return { Success: false, ErrorMessage: this.calendarRefusal('UpdateEvent', params.Target, credentials) };
    }

    /**
     * Cancels an event. An event that is already gone counts as cancelled.
     * @param params - the calendar (required), the event's ID in it, and an optional comment
     * @param credentials - optional per-request credentials override
     */
    public async CancelEvent(params: CancelEventParams, credentials?: ProviderCredentialsBase): Promise<BaseMessageResult> {
        return { Success: false, ErrorMessage: this.calendarRefusal('CancelEvent', params.Target, credentials) };
    }

    /**
     * Reads one event, with each attendee's response.
     * @param params - the calendar (required) and the event's ID in it
     * @param credentials - optional per-request credentials override
     */
    public async GetEvent(params: GetEventParams, credentials?: ProviderCredentialsBase): Promise<CalendarEventResult> {
        return { Success: false, ErrorMessage: this.calendarRefusal('GetEvent', params.Target, credentials) };
    }

    /**
     * Reads what changed in a calendar since a sync token, or the whole window when there is none.
     * @param params - the calendar (required), the token from the last sync, and the window for a full sync
     * @param credentials - optional per-request credentials override
     */
    public async SyncEvents(params: SyncEventsParams, credentials?: ProviderCredentialsBase): Promise<SyncEventsResult> {
        return { Success: false, Changes: [], ErrorMessage: this.calendarRefusal('SyncEvents', params.Target, credentials) };
    }

    /** The message every calendar operation a provider does not override returns. */
    private calendarRefusal(operation: string, target: CalendarTarget | undefined, credentials?: ProviderCredentialsBase): string {
        return `${this.ProviderName} does not support ${operation} (Identifier: ${target?.Identifier || 'none'}, credentials provided: ${!!credentials})`;
    }

    /**
     * Queries free/busy schedule slots for one or more email addresses.
     * Override in subclasses that support this operation.
     */
    public async GetFreeBusy(
        params: GetFreeBusyParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetFreeBusyResult> {
        return {
            Success: false,
            Schedules: [],
            ErrorMessage: `${this.ProviderName} does not support GetFreeBusy (Schedules: ${params.Schedules?.length ?? 0}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Suggests optimal meeting times across attendees within a time window.
     * Override in subclasses that support this operation.
     */
    public async FindMeetingTimes(
        params: FindMeetingTimesParams,
        credentials?: ProviderCredentialsBase
    ): Promise<FindMeetingTimesResult> {
        return {
            Success: false,
            Suggestions: [],
            ErrorMessage: `${this.ProviderName} does not support FindMeetingTimes (Identifier: ${params.Identifier || 'none'}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Creates a new calendar event and optionally sends invitations or creates an online meeting link.
     * Override in subclasses that support this operation.
     */
    public async CreateCalendarEvent(
        params: CreateCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CreateCalendarEventResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support CreateCalendarEvent (Subject: ${params.Subject}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Updates an existing calendar event.
     * Override in subclasses that support this operation.
     */
    public async UpdateCalendarEvent(
        params: UpdateCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<UpdateCalendarEventResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support UpdateCalendarEvent (EventID: ${params.EventID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Responds to a calendar invitation (Accept, TentativelyAccept, or Decline).
     * Override in subclasses that support this operation.
     */
    public async RespondToCalendarEvent(
        params: RespondToCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<RespondToCalendarEventResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support RespondToCalendarEvent (EventID: ${params.EventID}, Response: ${params.Response}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Cancels a calendar event organized by the target mailbox.
     * Override in subclasses that support this operation.
     */
    public async CancelCalendarEvent(
        params: CancelCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CancelCalendarEventResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support CancelCalendarEvent (EventID: ${params.EventID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Probes whether the configured enterprise credential is authorized to read mail and/or
     * calendar for a specific mailbox (Exchange RBAC / Workspace scope preflight check).
     */
    public async VerifyMailboxAccess(
        params: VerifyMailboxAccessParams,
        credentials?: ProviderCredentialsBase
    ): Promise<VerifyMailboxAccessResult> {
        return {
            Success: false,
            Identifier: params.Identifier,
            CanReadMail: false,
            CanReadCalendar: false,
            ErrorMessage: `${this.ProviderName} does not support VerifyMailboxAccess (Identifier: ${params.Identifier}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Lists folders/mailboxes available in the provider.
     * Override in subclasses that support this operation.
     * @param params - Parameters for listing folders
     * @param credentials - Optional credentials override for this request
     * @returns Promise<ListFoldersResult> - The list of folders
     */
    public async ListFolders(
        params: ListFoldersParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ListFoldersResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support ListFolders (ParentFolderID: ${params.ParentFolderID || 'root'}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Creates a mail folder or label in the provider.
     * Override in subclasses that support folder/label creation.
     * @param params - Parameters for creating the folder/label
     * @param credentials - Optional credentials override for this request
     * @returns Promise<CreateFolderResult> - The created or existing folder metadata
     */
    public async CreateFolder(
        params: CreateFolderParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CreateFolderResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support CreateFolder (FolderName: ${params.FolderName}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Marks message(s) as read or unread.
     * Override in subclasses that support this operation.
     * @param params - Parameters for marking messages
     * @param credentials - Optional credentials override for this request
     * @returns Promise<MarkAsReadResult> - Result of the operation
     */
    public async MarkAsRead(
        params: MarkAsReadParams,
        credentials?: ProviderCredentialsBase
    ): Promise<MarkAsReadResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support MarkAsRead (MessageIDs: ${params.MessageIDs.length} message(s), IsRead: ${params.IsRead}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Archives a message.
     * Override in subclasses that support this operation.
     * @param params - Parameters for archiving the message
     * @param credentials - Optional credentials override for this request
     * @returns Promise<ArchiveMessageResult> - Result of the archive operation
     */
    public async ArchiveMessage(
        params: ArchiveMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ArchiveMessageResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support ArchiveMessage (MessageID: ${params.MessageID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Searches messages using a query string.
     * Override in subclasses that support this operation.
     * @param params - Parameters for searching messages
     * @param credentials - Optional credentials override for this request
     * @returns Promise<SearchMessagesResult> - Messages matching the search criteria
     */
    public async SearchMessages(
        params: SearchMessagesParams,
        credentials?: ProviderCredentialsBase
    ): Promise<SearchMessagesResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support SearchMessages (Query: ${params.Query}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Lists attachments on a message.
     * Override in subclasses that support this operation.
     * @param params - Parameters for listing attachments
     * @param credentials - Optional credentials override for this request
     * @returns Promise<ListAttachmentsResult> - The list of attachments
     */
    public async ListAttachments(
        params: ListAttachmentsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ListAttachmentsResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support ListAttachments (MessageID: ${params.MessageID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Downloads an attachment from a message.
     * Override in subclasses that support this operation.
     * @param params - Parameters for downloading the attachment
     * @param credentials - Optional credentials override for this request
     * @returns Promise<DownloadAttachmentResult> - The attachment content
     */
    public async DownloadAttachment(
        params: DownloadAttachmentParams,
        credentials?: ProviderCredentialsBase
    ): Promise<DownloadAttachmentResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support DownloadAttachment (MessageID: ${params.MessageID}, AttachmentID: ${params.AttachmentID}, credentials provided: ${!!credentials})`
        };
    }

    // ========================================================================
    // PUSH-NOTIFICATION SUBSCRIPTIONS - Override in subclasses to provide push support
    // Default implementations return "not supported". Providers stay stateless: they
    // create/renew/delete subscriptions with the remote service and parse inbound
    // notifications, but never persist subscription state. See the type docs above.
    //
    // TWO PUSH SHAPES (a provider is one or the other, never neither-when-SupportsPush):
    //   • Subscription-managed (Graph, Gmail): the provider programmatically creates the
    //     registration (CreateSubscription), the service delivers HINT notifications, the
    //     consumer re-fetches via GetMessages. May expire (RenewSubscription).
    //   • Inbound-parse (SendGrid, Twilio): the notification carries the payload inline;
    //     ParseNotification populates NormalizedNotification.Message. Management may exist
    //     (Twilio SmsUrl, SendGrid Parse Settings) but there is no expiry/renewal.
    //
    // CAPABILITY GATE: SupportsPush === (GetSubscriptionCapabilities() !== undefined). The
    // default SupportsPush getter derives from capabilities, so a provider "opts in" simply
    // by returning capabilities - no separate flag to keep in sync (avoids the drift a hand-
    // maintained boolean invites). Any push provider MUST implement ParseNotification and
    // list it in getSupportedOperations(). Whether it ALSO implements Create/Renew/Delete is
    // expressed by SubscriptionCapabilities.SupportsSubscriptionManagement + MaxLifetimeMinutes,
    // and those ops must appear in getSupportedOperations() when implemented.
    // ========================================================================

    /**
     * Convenience gate: `true` when this provider supports inbound push in ANY form
     * (subscription-managed or inbound-parse), `false` otherwise. Lets callers cleanly
     * short-circuit — `if (provider.SupportsPush) { ... }` — instead of probing individual
     * operations.
     *
     * Derived from {@link GetSubscriptionCapabilities} so it stays in lockstep with actual
     * capability: providers that support push return capabilities and thereby report
     * `SupportsPush === true` for free; providers that don't return `undefined` and report
     * `false`. Subclasses normally do NOT override this — override
     * {@link GetSubscriptionCapabilities} instead.
     */
    public get SupportsPush(): boolean {
        return this.GetSubscriptionCapabilities() !== undefined;
    }

    /**
     * Creates a push-notification subscription with the remote messaging service.
     * Override in subclasses that support this operation.
     * @param params - Parameters describing what to watch and where to notify
     * @param credentials - Optional credentials override for this request
     * @returns Promise<SubscriptionResult> - The created subscription's ID and expiration
     */
    public async CreateSubscription(
        params: CreateSubscriptionParams,
        credentials?: ProviderCredentialsBase
    ): Promise<SubscriptionResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support CreateSubscription (Identifier: ${params.Identifier}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Renews an existing subscription before it expires. The caller MUST pass credentials
     * for the same account/app registration used to create the subscription.
     * Override in subclasses that support this operation.
     * @param params - Parameters identifying the subscription and the new expiration
     * @param credentials - Optional credentials override for this request
     * @returns Promise<SubscriptionResult> - The renewed subscription's expiration
     */
    public async RenewSubscription(
        params: RenewSubscriptionParams,
        credentials?: ProviderCredentialsBase
    ): Promise<SubscriptionResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support RenewSubscription (SubscriptionID: ${params.SubscriptionID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Deletes an existing subscription. The caller MUST pass credentials for the same
     * account/app registration used to create the subscription. Implementations should
     * treat "already gone" (e.g. 404) as success - deletion is idempotent from the
     * consumer's perspective.
     * Override in subclasses that support this operation.
     * @param params - Parameters identifying the subscription to delete
     * @param credentials - Optional credentials override for this request
     * @returns Promise<BaseMessageResult> - Result of the delete operation
     */
    public async DeleteSubscription(
        params: DeleteSubscriptionParams,
        credentials?: ProviderCredentialsBase
    ): Promise<BaseMessageResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support DeleteSubscription (SubscriptionID: ${params.SubscriptionID}, credentials provided: ${!!credentials})`
        };
    }

    /**
     * Parses and validates an inbound push notification. This is a pure operation: no
     * network calls. It MUST be safe on hostile/garbage input - never throw on malformed
     * payloads; return `Success: false` with `SuggestedResponseStatus: 400` instead.
     *
     * When the result carries a {@link ParseNotificationResult.Handshake}, the consumer
     * must send exactly that response and process nothing else (endpoint validation).
     * Override in subclasses that support this operation.
     * @param input - Transport-neutral capture of the inbound webhook request
     * @param credentials - Optional credentials override (for schemes that verify signatures)
     * @returns Promise<ParseNotificationResult> - Normalized notifications and/or handshake
     */
    public async ParseNotification(
        input: WebhookNotificationInput,
        credentials?: ProviderCredentialsBase
    ): Promise<ParseNotificationResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support ParseNotification (body length: ${input.RawBody?.length ?? 0}, credentials provided: ${!!credentials})`,
            Notifications: [],
            SuggestedResponseStatus: 400
        };
    }

    /**
     * Returns this provider's subscription capabilities, or `undefined` when subscriptions
     * are not supported. Consumers use this to schedule renewals and validate change types
     * generically. Override in subclasses that support subscriptions.
     *
     * INVARIANT: returning a defined value here REQUIRES the four subscription operations
     * to appear in {@link getSupportedOperations}.
     * @returns SubscriptionCapabilities when supported, otherwise undefined
     */
    public GetSubscriptionCapabilities(): SubscriptionCapabilities | undefined {
        return undefined;
    }

    /**
     * Registers a sending domain with the provider and returns required SPF/DKIM DNS records.
     */
    public async CreateDomainAuthentication(
        params: CreateDomainAuthParams,
        credentials?: ProviderCredentialsBase,
    ): Promise<CreateDomainAuthResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support CreateDomainAuthentication (Domain: ${params.Domain}, credentials provided: ${!!credentials})`,
            DNSRecords: [],
        };
    }

    /**
     * Validates DNS propagation for a previously registered sending domain.
     */
    public async VerifyDomainAuthentication(
        params: VerifyDomainAuthParams,
        credentials?: ProviderCredentialsBase,
    ): Promise<VerifyDomainAuthResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support VerifyDomainAuthentication (Domain: ${params.Domain}, credentials provided: ${!!credentials})`,
            Verified: false,
            DNSRecords: [],
        };
    }

    /**
     * Removes a sending domain authentication registration from the provider.
     */
    public async DeleteDomainAuthentication(
        params: DeleteDomainAuthParams,
        credentials?: ProviderCredentialsBase,
    ): Promise<BaseMessageResult> {
        return {
            Success: false,
            ErrorMessage: `${this.ProviderName} does not support DeleteDomainAuthentication (ProviderDomainID: ${params.ProviderDomainID}, credentials provided: ${!!credentials})`,
        };
    }

}

@RegisterClass(BaseEntity, 'MJ: Communication Providers') // sub-class to extend the properties of the base entity
export class MJCommunicationProviderEntityExtended extends MJCommunicationProviderEntity {
    private _providerMessageTypes: MJCommunicationProviderMessageTypeEntity[];
    public get MessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
        return this._providerMessageTypes;
    }
    public set MessageTypes(value: MJCommunicationProviderMessageTypeEntity[]) {
        this._providerMessageTypes = value;
    }
}
/** Ambiguous authentication evidence must fail closed, even with different header casing. */
export function CollectInboundHeaders(entries: readonly { name?: string | null; value?: string | null }[]): Record<string, string> {
    const headers: Record<string, string> = Object.create(null);
    for (const entry of entries) {
        const name = entry.name?.trim().toLowerCase();
        if (!name) continue;
        if (name === 'authentication-results' && name in headers) {
            headers[name] = '';
        } else if (!(name in headers)) {
            headers[name] = entry.value ?? '';
        }
    }
    return headers;
}

export interface InboundSenderAuthentication {
    readonly Verified: boolean;
    readonly Detail?: string;
}
