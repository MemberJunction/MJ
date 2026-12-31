# MemberJunction Meetings Architecture Guide

> **Read this before adding a meeting table, wiring calendar or `/book` scheduling, extending MJ Meet, or building a vertical meeting subtype.**  
> This guide defines the authoritative **4-Tier Meetings Architecture** across MemberJunction Core (`__mj`) and downstream Open Apps (`bizapps-tasks`, `bizapps-common`, and vertical apps), including canonical correlation keys, zero-compile-coupling extension seams, IS-A / 1:1 extension authoring, and testing patterns.

---

## 1. Architectural Principles & Ownership Boundaries

Across a full enterprise MemberJunction deployment, a single real-world meeting spans **booking**, **external calendar sync**, **live video/audio conferencing**, **AI transcription & note-taking**, **structured agendas/decisions/follow-up tasks**, **CRM interaction timelines**, and **Record Digests**.

Rather than collapsing every concern into one monolithic table (which violates Open App layering and `PUBLISH_NO_BREAK_POLICY.md`) or leaving each subsystem disconnected (which creates duplicate invites, orphaned transcripts, and split task lists), MemberJunction separates meeting concerns into **four crisp tiers** connected by deterministic correlation keys and pluggable `MJGlobal.ClassFactory` seams:

| Tier | Owner & Schema | Primary Entities | Responsibility | Explicitly Does **NOT** Own |
|---|---|---|---|---|
| **Tier 1** | **MJ Core** (`__mj`) | `MJ: Calendar Event Links`, `MJ: Calendar Sync States`, `MJ: Calendar Availability *`, `MJ: Scheduling *`, `MJ: Meetings` (MJ Meet), `MJ: Meeting Providers`, `MJ: Notetaker *`, `MJ: Transcripts` | **Transport, Availability, `/book` Scheduling, LiveKit Video Room, Conferencing Providers, Audio Capture & Transcripts.** Domain-agnostic, zero compile dependency on any Open App. | Agendas, recurring business series, `Person`-backed CRM attendees, governance motions, or CRM timelines. |
| **Tier 2** | **`bizapps-tasks`** (`__mj_BizAppsTasks`) | `MJ_BizApps_Tasks: Meetings` + 10 sibling tables (`MeetingSeries`, `MeetingType`, `MeetingAgendaItem`, `MeetingAttendee`, `MeetingNote`, `MeetingDecision`, `MeetingTranscript`, `MeetingLink`, `MeetingSeriesAttendee`, `MeetingAgendaItemType`) | **Single Canonical Structured Business Meeting.** Owns recurring RRULE series, typed agenda trees, `Person`-backed attendance, private/shared notes, transcript-anchored decisions, polymorphic `MeetingLink` associations, and `TaskLink` follow-ups. | WebRTC media transport, raw calendar sync cursors, or CRM-wide cross-channel activity logs. |
| **Tier 3** | **`bizapps-common`** (`__mj_BizAppsCommon`) | `MJ_BizApps_Common: Activities` (`ActivityType = 'Meeting'`), `ActivityLink`, `ActivitySync*` | **Read-Optimized CRM Interaction Timeline Projection.** Unified engagement history across email, calls, notes, and meetings—deduplicated across synced mailboxes via canonical `ICalUID`. | Agendas, recurring series materialization, or live meeting moderation. |
| **Tier 4** | **Vertical Open Apps** (`bizapps-committees`, `bizapps-planning`, `bizapps-collaboration`, `bizapps-credentialing`, `bizapps-ats`, `bizapps-forms`, custom apps) | Thin 1:1 / IS-A extensions (`MeetingGovernance`, `HuddleSession`, `OralBoardSession`, `InterviewStage`, etc.) | **Domain-Specific Workflows & Governance** layered onto `bizapps-tasks.Meeting` (quorum, motions, EOS pulse scores, blinded review panels, hiring rubrics). | Re-implementing calendars, video join URLs, attendees, agendas, or transcripts. |

### Open App Dependency Invariants

1. **Zero Core → Open App Compile Coupling:** Packages in `MemberJunction/MJ` **never** import `@mj-biz-apps/*` or `@memberjunction/bizapps-*`. All Core → BizApps interactions flow through:
   - Runtime entity metadata inspection (`provider.EntityByName(...)`, e.g. `meet-home-bizapps-merge.ts`), OR
   - Pluggable `MJGlobal.ClassFactory` extension seams (`@RegisterClassEx`), OR
   - `MJGlobal` event bus publications.
2. **Additive-Only Schema Evolution:** Within a published Open App era, schemas follow [`packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) — correlation columns (`CoreMeetingID`, `SchedulingBookingID`, `ICalUID`) are added additively and checked via metadata at runtime when optional.

---

## 2. 4-Tier Architecture & Pluggable Seams

```mermaid
flowchart TB
    subgraph T1["Tier 1: MJ Core (__mj) — Transport, Room, Booking & Capture"]
        CAL["CalendarEventLink & CalendarSyncState\nUniversal External Anchor: Provider + ExternalEventID + ICalUID"]
        SCHED["Unified Scheduling (/book)\nAvailabilityProjection, HostPool, EventType, SchedulingBooking"]
        MPROV["@memberjunction/meeting-providers\nZoom, Teams, Google Meet, AttachedFile, MJMeetProvider"]
        MEET["MJ Meet Live Room\n__mj.Meeting, Participants, WaitingRoom, RecordingSegments"]
        NT["Notetaker & Transcripts\nNotetakerSession, NotetakerNote, Transcript, Segments"]
        RD["MJ: Record Digests & Record Graph"]
    end

    subgraph SEAMS["Pluggable Core -> App Seams (MJGlobal.ClassFactory, Zero Compile Coupling)"]
        S1["BaseSchedulingBookingCreatedHandler\nOnBookingCreated / Rescheduled / Cancelled"]
        S2["BaseCalendarEventLinkHandler\nInbound RSVP & Time Sync"]
        S3["BaseNotetaker\nDomain Context & Note Mirroring"]
        S4["BaseMeetingFollowUpTaskWriter\nPriority-Ordered AI Memory Task Target"]
    end

    subgraph T2["Tier 2: bizapps-tasks (__mj_BizAppsTasks) — Canonical Structured Business Meeting"]
        TM["MJ_BizApps_Tasks: Meetings\nSeries, Type, AgendaItem, Attendee, Note, Decision, Transcript, Link"]
        TT["MJ_BizApps_Tasks: Tasks + TaskLink"]
    end

    subgraph T3["Tier 3: bizapps-common (__mj_BizAppsCommon) — CRM Timeline Projection"]
        ACT["Activity (Type = Meeting) + ActivityLink\nICalUID-Deduped Cross-Mailbox Timeline"]
    end

    subgraph T4["Tier 4: Vertical Open Apps — Thin 1:1 / IS-A Extensions"]
        V1["bizapps-committees: MeetingGovernance"]
        V2["bizapps-planning: Huddle & HuddleSession"]
        V3["bizapps-collaboration: Space Meetings & Transcript Sharing"]
        V4["Vertical Subtypes: Credentialing, ATS, Forms TimePoll"]
    end

    SCHED -->|"Writes CalendarEventLink + ICalUID"| CAL
    SCHED -->|"LocationMode = MJMeet"| MPROV
    MPROV -->|"Provisions Room"| MEET
    SCHED -->|"Dispatches"| S1
    CAL -->|"Dispatches"| S2
    NT -->|"Correlates via ICalUID"| CAL
    NT -->|"Invokes"| S3
    MEET -->|"AI Memory Action Approval"| S4

    S1 -->|"Materializes / Syncs"| TM
    S2 -->|"Updates Times & RSVPs"| TM
    S3 -->|"Mirrors Notes & Transcripts"| TM
    S4 -->|"Priority > 0 Target"| TT
    TM -->|"Outbound Calendar Sync"| CAL
    TM -->|"Provisions Conferencing"| MPROV
    TM -->|"Projects Summary by ICalUID"| ACT

    ACT -->|"common.party.activities"| RD
    TM -->|"tasks.party.meetings"| RD

    V1 --> TM
    V2 --> TM
    V3 --> TM
    V4 --> TM
```

---

## 3. End-to-End Meeting Lifecycle

When an external prospect books a discovery call via `/book/{profile}/{event}` configured with `LocationMode = 'MJMeet'`, Core provisions the room, writes the external calendar event and link, and invokes any installed downstream extensions without duplicate calendar invites or orphaned rooms:

```mermaid
sequenceDiagram
    autonumber
    participant Invitee as External Invitee (/book)
    participant Sched as BookingTransactionService
    participant MeetProv as MJMeetProvider (MJ: Meetings)
    participant ExtCal as Outlook / Google Calendar
    participant CalLink as MJ: Calendar Event Links
    participant Hooks as BaseSchedulingBookingCreatedHandler
    participant Tasks as bizapps-tasks: Meeting & Tasks (Optional App)
    participant Notetaker as Notetaker + Transcript
    participant CRM as bizapps-common: Activity & Digest (Optional App)

    Invitee->>Sched: CreatePublicHold -> VerifyHoldOtp -> ConfirmPublicHold
    Note over Sched: Acquires sorted DB host locks (sp_getapplock / pg_advisory_xact_lock)
    Sched->>MeetProv: LocationMode == MJMeet -> ProvisionMJMeetRoomForBooking()
    MeetProv-->>Sched: CoreMeetingID + validated absolute JoinUrl (/meet/JoinCode)
    Sched->>ExtCal: CreateHostOnlyEvent (Attendees = [], IsOnlineMeeting = false, Location = JoinUrl)
    ExtCal-->>Sched: ExternalEventID + canonical ICalUID
    Sched->>Sched: Commit MJ: Scheduling Bookings (Status = Confirmed)
    alt Verified / Host-Approved / Direct Booking (Non-Low-Risk)
        Sched->>ExtCal: PatchEventAttendees (Invitee + AdditionalGuests)
    else Low-Risk Public Booking
        Note over Sched,Invitee: Skips external attendee patching; sends neutral RFC 5545 ICS instead
    end
    Note over Sched: Serializes post-commit work per BookingID (process-wide) and checks current DB Revision
    Sched->>CalLink: UpsertBookingCalendarEventLink (Real external events only; Entity = Scheduling Bookings, ICalUID)
    CalLink-->>Sched: CalendarEventLinkID
    Sched->>Hooks: DispatchSchedulingBookingCreated (Minimal ID-only MJGlobal notice + organizer-scoped handlers)
    Hooks-->>Tasks: (When bizapps-tasks installed) Materialize MJ_BizApps_Tasks: Meeting + Attendees + MeetingLink
    Notetaker-->>Tasks: Capture audio -> Transcript -> Mirror shared notes & decisions
    Note over MeetProv,Tasks: AI Memory approval awaits ResolveMeetingFollowUpTaskWriterAsync -> Core MJ: Tasks or bizapps-tasks
    Tasks-->>CRM: (When bizapps-common projection wired) Upsert Activity (Type = Meeting, ICalUID) -> Record Digest
```

---

## 4. Canonical Correlation Keys

Every cross-tier lookup uses deterministic correlation keys—never title string matching or fuzzy timestamps:

| Correlation Key | Stored On | Format / Source | Purpose |
|---|---|---|---|
| **`ICalUID`** | `MJ: Scheduling Bookings`, `MJ: Calendar Event Links`, `bizapps-tasks.Meeting` (additive), `bizapps-common.Activity` (additive) | RFC 5545 global UID from Outlook / Google (or `<extId>@memberjunction.org` fallback) | **Universal cross-mailbox identity.** Prevents duplicate calendar invites when two internal hosts sync their calendars and enables `ActivitySyncEngine` to merge with `bizapps-tasks` projections. |
| **`CalendarEventLinkID`** | `MJ: Calendar Event Links.ID`, `MJ: Notetaker Sessions.CalendarEventLinkID` | UUID | Polymorphic anchor `(EntityID, RecordID, ExternalEventID, ICalUID)` connecting external calendar events to any MJ or BizApps record. |
| **`CoreMeetingID`** | `MJ: Meetings.ID`, `bizapps-tasks.Meeting.CoreMeetingID` (additive; legacy fallback `VideoMeetingID`) | UUID | Links a structured business meeting (or scheduling booking event) to its live MJ Meet WebRTC room, recordings, and chat archive. |
| **`SchedulingBookingID`** | `MJ: Scheduling Bookings.ID`, `bizapps-tasks.Meeting.SchedulingBookingID` (additive) | UUID | Links a structured business meeting or vertical record (e.g. ATS `InterviewStage`) back to its `/book` hold, OTP audit trail, and HMAC reschedule/cancel capability tokens. |
| **`SourceEntityID` / `SourceRecordID`** | `MJ: Meetings` | Polymorphic FK (`EntityIDFieldName = 'SourceEntityID'`) | Provenance pointer from a LiveKit MJ Meet room back to the owning record (`MJ: Scheduling Bookings`, `MJ_BizApps_Tasks: Meetings`, or a CRM record). |
| **`HostEntityID` / `HostRecordID`** | `MJ: Notetaker Sessions`, `MJ: Transcripts` | Polymorphic FK | Provenance pointer from audio capture & normalized transcripts back to the owning meeting record. |

---

## 5. Core Pluggable Extension Seams (Zero Compile Coupling)

### 5.1 Post-Booking Lifecycle Hook (`BaseSchedulingBookingCreatedHandler`)

Exported from `@memberjunction/inbox-server` (`packages/Communication/inbox-server/src/scheduling/scheduling-booking-hooks.ts`).

Whenever `BookingTransactionService` commits a booking (`ConfirmPublicHold`, `ApprovePendingBooking`, `DispatchDirectBooking`) or mutates one (`RescheduleOrCancelBooking`), post-commit lifecycle work executes inside a process-wide per-`BookingID` serial queue (serializing independent request-scoped providers on the same replica):
1. On initial confirmation (when the external calendar event was genuinely created, never for synthetic `mj-pending-*` / `mj-evt-*` fallbacks), checks the persisted booking revision state (`Current` vs `SupersededConfirmed` vs `Cancelled` vs `Unavailable` — cancelling a newly provisioned room **only** on a positively verified `Cancelled` state, and preserving the room on `SupersededConfirmed` or transient read failures for reconciliation) before upserting `MJ: Calendar Event Links` with canonical `ICalUID` (`UpsertBookingCalendarEventLink`). On **reschedule**, pre-write and post-write DB `Revision` checks fail closed to `ConferenceStatus = 'PendingRetry'` when revision verification is unavailable and trigger an immediate bounded single-pass external calendar repair to the latest committed DB booking if a cross-replica race superseded the revision while the external calendar write was in flight (because external calendar APIs lack compare-and-swap on MJ revision numbers); on **cancellation**, the sorted lock transaction validates the committed revision, external calendar cancellation failures persist `ConferenceStatus = 'PendingRetry'` (leaving `MJ: Calendar Event Links` untouched), and the organizer-scoped cancelled snapshot is verified before firing `OnBookingCancelled`. Active `MJ: Calendar Event Links` rows are updated only after the external calendar mutation succeeds (`SyncBookingCalendarEventLinkOnChange`),
2. Resolves an explicitly active, provider-scoped organizer principal with complete roles (`ResolveActiveProviderOrganizerUser`), loads the organizer-scoped booking snapshot, emits a **non-replayable, minimal internal-ID-only** `MJGlobal` notification (`MJ:Scheduling:BookingCreated` / `MJ:Scheduling:BookingRescheduled` / `MJ:Scheduling:BookingCancelled` containing only internal IDs and `Revision` — never `Title`, `Attendees`, `JoinUrl`, `ExternalEventID`, `ICalUID`, or `Origin`), and
3. Invokes every registered `BaseSchedulingBookingCreatedHandler` subclass in descending `priority` order with cloned per-handler event snapshots, per-handler error isolation, and bounded per-handler timeouts (`DEFAULT_BOOKING_HOOK_TIMEOUT_MS`). Post-commit external/hook failures are logged (and calendar update failures mark `ConferenceStatus = 'PendingRetry'`) without rolling back an already committed database booking.

```typescript
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClassEx } from '@memberjunction/global';
import {
  BaseSchedulingBookingCreatedHandler,
  type SchedulingBookingCancelledEvent,
  type SchedulingBookingCreatedEvent,
  type SchedulingBookingRescheduledEvent,
} from '@memberjunction/inbox-server';

@RegisterClassEx(BaseSchedulingBookingCreatedHandler, {
  key: 'BizAppsTasksBookingHandler',
  priority: 100,
})
export class BizAppsTasksBookingHandler extends BaseSchedulingBookingCreatedHandler {
  public override async OnBookingCreated(
    event: SchedulingBookingCreatedEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void> {
    // Materialize MJ_BizApps_Tasks: Meetings using event.ICalUID,
    // event.CoreMeetingID, event.BookingID, event.CalendarEventLinkID,
    // event.OrganizerUserID, event.StartsAt, event.EndsAt, event.TimeZone,
    // event.Attendees, and event.JoinUrl.
  }

  public override async OnBookingRescheduled(
    event: SchedulingBookingRescheduledEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void> {
    // Keep the linked structured business meeting times synchronized.
  }

  public override async OnBookingCancelled(
    event: SchedulingBookingCancelledEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void> {
    // Transition the linked structured business meeting to Cancelled.
  }
}
```

### 5.2 MJ Meet AI Memory Follow-Up Task Writer (`BaseMeetingFollowUpTaskWriter`)

Exported from `@memberjunction/ng-explorer-core` (`packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/meet-ai-memory-operations.ts`).

Approving an AI-proposed follow-up action in MJ Meet invokes `ExecuteMeetProposedActionAsTask`, which awaits `ResolveMeetingFollowUpTaskWriterAsync(provider)` (probing `DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY` = `'BizAppsTasksFollowUpWriter'` via `ClassFactory.GetRegistrationAsync` so deferred Open App chunks load before selection, then ranking all registered writers):
- **Default (`CoreMeetingFollowUpTaskWriter`)**: Registered via `@RegisterClassEx` at effective priority `0`, saving to Core `MJ: Tasks`.
- **Open App Override (e.g. `bizapps-tasks`)**: Register a higher-priority subclass (`priority: 100`) under `DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY` that checks `provider.EntityByName('MJ_BizApps_Tasks: Tasks')` in `CanWrite(provider)` and writes to `MJ_BizApps_Tasks: Tasks` (plus `TaskLink` to the linked meeting). If an environment or secondary provider does not have `bizapps-tasks` installed, `CanWrite` returns `false` and resolution falls through to Core `MJ: Tasks` (whereas constructor or `CanWrite` exceptions propagate rather than masking a broken plugin).

```typescript
import { RunView, type BaseEntity, type IMetadataProvider } from '@memberjunction/core';
import { RegisterClassEx } from '@memberjunction/global';
import {
  BaseMeetingFollowUpTaskWriter,
  DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY,
  type MeetActionExecutionResult,
  type MeetingFollowUpTaskInput,
} from '@memberjunction/ng-explorer-core';

@RegisterClassEx(BaseMeetingFollowUpTaskWriter, {
  key: DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY,
  priority: 100,
})
export class BizAppsTasksFollowUpWriter extends BaseMeetingFollowUpTaskWriter {
  public override CanWrite(provider: IMetadataProvider): boolean {
    return Boolean(provider.EntityByName('MJ_BizApps_Tasks: Tasks'));
  }

  public override async WriteFollowUpTask(
    provider: IMetadataProvider,
    input: MeetingFollowUpTaskInput,
  ): Promise<MeetActionExecutionResult> {
    const user = provider.CurrentUser;
    if (!user) {
      return { Success: false, ErrorMessage: 'You must be signed in to create a follow-up task.' };
    }
    const typeRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
      { EntityName: 'MJ_BizApps_Tasks: Task Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
      user,
    );
    const typeID = typeRes.Success ? typeRes.Results[0]?.ID : undefined;
    if (!typeID) {
      return { Success: false, ErrorMessage: 'No MJ_BizApps_Tasks: Task Types record is configured.' };
    }
    const task = await provider.GetEntityObject<BaseEntity>('MJ_BizApps_Tasks: Tasks', user);
    task.NewRecord();
    await task.LoadFromData({
      Name: input.Action.Title.trim(),
      Description: input.Action.Detail?.trim() ?? null,
      TypeID: typeID,
    });
    if (!(await task.Save())) {
      return {
        Success: false,
        ErrorMessage: task.LatestResult?.CompleteMessage ?? 'Failed to save follow-up task.',
      };
    }
    const savedId = task.PrimaryKey.KeyValuePairs[0]?.Value;
    return {
      Success: true,
      TaskID: savedId != null ? String(savedId) : undefined,
      TargetEntityName: 'MJ_BizApps_Tasks: Tasks',
    };
  }
}
```

### 5.3 Meet Home Runtime BizApps Merge Shim (`meet-home-bizapps-merge.ts`)

MJ Explorer's **Meet Home** hub (`MeetingsResource`) merges Core `MJ: Meetings` rooms with optional `MJ_BizApps_Tasks: Meetings` rows using zero compile-time BizApps imports:
- Inspects `provider.EntityByName('MJ_BizApps_Tasks: Meetings')` at runtime and projects **only** declared canonical fields (`ID`, `Name`, `Description`, `Status`, `StartsAt`, `EndsAt`, `TimeZone`, `OrganizerPersonID`, `VideoMeetingID`, `VideoJoinURL`, and `CoreMeetingID` only when present in metadata).
- Filters active/upcoming BizApps meetings with `Status IN ('Scheduled', 'InProgress')` and orders by `StartsAt ASC`.
- Deduplicates cards by `CoreMeetingID` (case-insensitive UUID match via `UUIDsEqual`), falling back to `VideoMeetingID` (`ID` / `RoomName` / `JoinCode`) or `VideoJoinURL` (`/meet/<JoinCode>`).
- In `SaveCoreMeetingToBizApps()`, resolves `OrganizerPersonID` from `CurrentUser.LinkedEntityID`/`LinkedEntityRecordID` (walking the `MJ_BizApps_Common: People` IS-A hierarchy) or `People.LinkedUserID`, computes valid `StartsAt`/`EndsAt`/`TimeZone`/`LocationType`, avoids writing server-managed `VideoMeetingID` directly, and writes `CoreMeetingID` only when the column exists in metadata.

### 5.4 Calendar Sync & Notetaker Seams

- **`BaseCalendarEventLinkHandler`** (`@memberjunction/communication-engine`): Register with `@RegisterClass(BaseCalendarEventLinkHandler, '<Entity Name>')` to receive idempotent inbound delta updates from `CalendarEventLinks.SyncCalendar()`.
- **`BaseNotetaker`** (`@memberjunction/ai-agents` / Notetaker substrate): Extend to supply domain meeting context (agenda, attendees) before capture and mirror enhanced notes/transcripts after capture (see [Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)).

---

## 6. Boundary Discipline: What Must Stay Separate

Not every time-bounded event or conversation is a business meeting. Keep these bounded contexts strictly separate from `bizapps-tasks.Meeting`:

| Bounded Context | Examples | Why It Must Stay Separate | Permitted Integration |
|---|---|---|---|
| **Commercial & Association Events** | `bizapps-orders.EventProduct` / `EventOrderLine`, conferences, multi-track workshops, ticket tiers, check-in badges, abstract CFP clustering | Commerce SKUs, waitlists, seat capacity, sponsors, dietary/badge metadata, and thousands of registrants have an incompatible lifecycle from a 1:1 or team meeting. | Optional webinar session `VirtualMeetingUrl` pointing to an `MJ: Meetings` room. |
| **AI-Conducted Assessments & Synthetic Interviews** | `bizapps-caliber.AssessmentSession`, `bizapps-forms.FormInterview` | Rubric-scored AI agent interview runtimes, not human calendar invitations. | Already linked directly to `MJ: AI Agent Sessions` and `MJ: Transcripts`. |
| **Contact Center / Telephony Queues** | `MJ: Interactions`, `bizapps-contact-center.QueueEntry`, `BusinessHoursSchedule` | Real-time inbound/outbound PSTN call queuing, routing SLAs, and wrap-up codes. | Logs completed customer calls to `bizapps-common.Activity` (`ActivityType = 'Call'`). |
| **Referral Routing Capacity Windows** | `bizapps-referrals.ProfessionalAvailabilityWindow` | Multi-week `OnLeave` / `Paused` / `ReducedCapacity` routing overrides, not 30-minute calendar booking slots. | Optional read-only overlay when evaluating host date overrides. |

---

## 7. Step-by-Step Guide: Building a New IS-A / 1:1 Meeting Subtype

Follow the reference pattern established by **`bizapps-committees.MeetingGovernance`** and **`bizapps-planning.HuddleSession`** whenever a vertical Open App needs specialized meeting behavior:

### Step 1: Declare `bizapps-tasks` in `mj-app.json`
Ensure your Open App declares `mj-bizapps-tasks` in `mj-app.json` `dependencies` (if not already present) so `MJ_BizApps_Tasks: Meetings` and its schema exist before your migrations run.

### Step 2: Create a 1:1 Extension Table (or IS-A Subtype) Linked to `bizapps-tasks.Meeting`
Never duplicate `Name`, `StartsAt`, `EndsAt`, `TimeZone`, `Location`, `VideoJoinURL`, `Attendees`, or `Agenda`. Add **only** your domain-specific columns and a unique FK to `__mj_BizAppsTasks.Meeting`:

```sql
-- Example: 1:1 domain extension table (SQL Server; pair with PG migration via pg-migrate-v2)
CREATE TABLE [__mj_MyApp].[BoardReviewSession] (
    [ID] UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    [MeetingID] UNIQUEIDENTIFIER NOT NULL,
    [ReviewCycleID] UNIQUEIDENTIFIER NOT NULL,
    [QuorumRequired] INT NOT NULL DEFAULT 3,
    [QuorumMet] BIT NOT NULL DEFAULT 0,
    [IsBlinded] BIT NOT NULL DEFAULT 0,
    CONSTRAINT [PK_MyApp_BoardReviewSession] PRIMARY KEY ([ID]),
    CONSTRAINT [UQ_MyApp_BoardReviewSession_MeetingID] UNIQUE ([MeetingID]),
    CONSTRAINT [FK_MyApp_BoardReviewSession_Meeting]
        FOREIGN KEY ([MeetingID]) REFERENCES [__mj_BizAppsTasks].[Meeting] ([ID])
);
```

When choosing between the two supported extension topologies:
- **1:1 Extension Table (`MeetingID UNIQUE FK`, recommended for additive vertical modules):** Matches `bizapps-committees.MeetingGovernance` and `bizapps-planning.HuddleSession`. Seed a `MJ_BizApps_Tasks: Meeting Types` row with your default duration, visibility, and agenda template items, and associate your 1:1 extension record via `MeetingID`.
- **MJ IS-A Entity Subtype (`ParentID`):** Set the child table's PK `ID` as an FK directly to `__mj_BizAppsTasks.Meeting.ID` and configure `Entity.ParentID` in metadata — CodeGen mirrors parent `Meeting` fields onto the subtype entity and parent field-level security (FLS) rules apply to those mirrored fields, while entity-level CRUD permissions and any subtype-specific RLS/access policies must still be configured explicitly on the subtype entity.

### Step 3: Core & Tier-2 Capabilities Available on `bizapps-tasks.Meeting`
By building on `MJ_BizApps_Tasks: Meetings`, your subtype integrates with the shared Tier-1 and Tier-2 meeting stack (either out-of-the-box via `bizapps-tasks` or via explicit hook/adapter registration):
- **Calendar Sync:** Outbound/inbound Outlook & Google sync via `MeetingCalendarSyncService` & `MJ: Calendar Event Links` (`ICalUID`).
- **Conferencing:** Zoom, Microsoft Teams, Google Meet, and native **MJ Meet** room provisioning via `@memberjunction/meeting-providers`.
- **AI Note-Taker & Transcripts:** `TaskMeetingNotetaker` capture, diarized `MJ: Transcripts`, private/shared `MeetingNote`, and transcript-anchored `MeetingDecision`.
- **CRM Timeline & Record Digests:** Projected `bizapps-common.Activity` entries (when `bizapps-common` projection is wired) and `tasks.party.meetings` dossier evidence.
- **Follow-Up Tasks:** `TaskLink`-connected action items in `MJ_BizApps_Tasks: Tasks` (via registering a higher-priority `BaseMeetingFollowUpTaskWriter` plugin in `bizapps-tasks`).

### Step 4: Wire UI Composition (Layering Discipline)
Follow the [UI Layering Guide](UI_LAYERING_GUIDE.md) (and the Explorer shell package layers, e.g. `L5A` in `@memberjunction/ng-explorer-core`):
- Render your domain-specific panels (quorum badge, rubric panel, blinded reviewer controls) alongside the shared `bizapps-tasks` meeting header, agenda, attendees, notes, and transcript components.
- Link your owning domain record (e.g., Application, Committee, Deal, Space) via `MJ_BizApps_Tasks: Meeting Links` (`EntityID` + `RecordID`) so the meeting appears in both your app workspace and **My Meetings**.

---

## 8. Testing Patterns Across Tiers

Every meeting bridge and extension should ship deterministic unit tests **and** real-database dual-platform (SQL Server + PostgreSQL) integration coverage:

1. **Runtime Metadata Shim Tests (Failing-First):**
   - Test both **pre-migration** (optional `CoreMeetingID` absent from `EntityInfo.Fields`) and **post-migration** (`CoreMeetingID` present) metadata shapes so Core never emits SQL referencing an uninstalled column.
   - Verify exact canonical field names (`Name`, `StartsAt`, `EndsAt`, `TimeZone`, `OrganizerPersonID`) and status literals (`'InProgress'`, never `'In Progress'` or `'Live'`).
   - Reference: [`packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/meet-home-bizapps-merge.test.ts`](../packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/meet-home-bizapps-merge.test.ts).
2. **Pluggable Strategy & Priority Tests (`@RegisterClassEx`):**
   - Always clean up test-only `MJGlobal.Instance.ClassFactory` registrations in `afterEach` so tests stay isolated.
   - Verify higher-priority plugins beat Core defaults regardless of import/lazy-load order, verify `CanWrite(provider) === false` falls back gracefully, and verify throwing hook listeners are isolated without rolling back committed bookings.
   - References: [`meet-ai-memory-operations.test.ts`](../packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/meet-ai-memory-operations.test.ts) and [`scheduling-meetings-bridge.test.ts`](../packages/Communication/inbox-server/src/__tests__/scheduling-meetings-bridge.test.ts).
3. **Dual-Database Integration Checks (`SQL Server` + `PostgreSQL`):**
   - Extend `IT266` (`packages/TestingFramework/integration-test-suite/src/checks/unified-scheduling-booking.checks.ts`) or add a dedicated check verifying real `MJ: Scheduling Bookings` → `MJ: Meetings` (`MJMeetProvider`) → `MJ: Calendar Event Links` (`ICalUID`) → `BaseSchedulingBookingCreatedHandler` execution against both engines, cleaning up all disposable records in `finally`.

---

## 9. Related Guides

- **[MemberJunction Meet Guide](MJ_MEET_GUIDE.md)** — LiveKit room architecture (L0–L3), cloud recording segments, synchronized Replay, and Meet Home.
- **[Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)** — `BaseNotetaker`, `MJ: Transcripts`, `BaseMeetingProvider`, and per-user OAuth custody.
- **[Communications Guide](COMMUNICATIONS_GUIDE.md)** — `CommunicationEngine`, calendar providers, and compliance pipelines.
- **[Record Digests & Generic Record Processes Guide](RECORD_DIGESTS_GUIDE.md)** — Contributing Open App digest source plugins under builder ∩ reader RLS/FLS.
- **[UUID Comparison Guide](UUID_COMPARISON_GUIDE.md)** — Cross-platform SQL Server / PostgreSQL UUID matching (`UUIDsEqual`, `UUIDSet`, `UUIDMap`).
