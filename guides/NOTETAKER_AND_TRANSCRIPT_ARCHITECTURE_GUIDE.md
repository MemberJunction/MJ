# MemberJunction Notetaker & Unified Transcript Architecture Guide

This guide is the architectural reference for MemberJunction's **Normalized Transcript Substrate**, **Pluggable Notetaker Framework**, **Unified Meeting Provider Registry**, and **Cross-Platform Capture Surfaces** across Native Desktop, Native Mobile, and Web.

- **Two Active Capture & Ingestion Modes (Plus Future Bot-Join Scope)** — bot-free local OS audio capture (`DesktopApp`, `MobileApp`, `MJExplorer`), and zero-bot platform transcript retrieval across Zoom, Microsoft Teams, and Google Meet (`MJ: Meeting Providers` + `BaseTranscriptSource`). Silent bot-join capture through MJ's realtime meeting bridges is out of scope for this epic.
- **Horizontal MJ Core Data Model** — 3 universal transcript entities (`Transcript`, `TranscriptionRun`, `TranscriptSegment`) and 6 pluggable notetaker entities (`NotetakerType`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`) already merged in `MJ#7206`, plus 1 shared meeting platform registry (`MeetingProvider`) planned in `6-pre-sources`, all owned by `__mj` so every OpenApp links via real upward SQL foreign keys without duplicating transcript blobs or provider logic.
- **Native-First OS Capture UX (Planned — Wave 7)** — macOS top menu bar (`NSStatusItem`), Windows System Tray, Linux AppIndicator, always-on-top Floating Scratchpad HUD, iOS Live Activity / Dynamic Island, Android Foreground Service, and encrypted offline shard queuing.
- **Database-Enforced Privacy & Governance** — `Private` by default under Native Database Row-Level Security (SQL Server & PostgreSQL), mandatory SQL `CHECK`-enforced disclosure, base-class attendee verification for organization-wide platform credentials, immediate ephemeral audio shard purge, and reference-only evidence citations.

---

## Implementation Status

| Component | State | Target Wave / PR |
| :--- | :--- | :--- |
| Core 9-table Transcript & Notetaker schema (`Transcript*`, `Notetaker*`) + `sensitive` Native DB RLS + server-side guards | **Merged** | `6-pre-schema` (`MJ#7206`, `7ec5ef19c6`) |
| `MJ: Meeting Providers` registry, `Transcript.MeetingProviderID` / `ExternalTranscriptKey`, per-user connected accounts, `BaseTranscriptSource` + Zoom / Teams / Google Meet / Attached File providers + `Get Meeting Transcript` action | **Planned** | `6-pre-sources` |
| `bizapps-tasks` unified `MeetingTranscript` upward FKs, meeting-ended retrieval, private notes & task proposals | **Planned** | Wave 6 (`bizapps-tasks` Phases T1–T3) |
| `BaseSpeechToText` diarization + local Whisper, `MJOPUS1` dual-track audio capture & retention janitor, `BaseNotetaker` / `StandardNotetaker` / `TaskMeetingNotetaker`, `DesktopApp` OS menu-bar/tray + Floating HUD, `MobileApp` Live Activity / Foreground Service + offline queue, `MJExplorer` library & fallback | **Planned** | Wave 7 |
| `BaseMeetingProvider` + `ZoomMeetingProvider` + `MeetingProvider.MeetingDriverClass` (platform meeting create/update/cancel in Core) | **Planned** | Wave 8 |
| Silent bot-join capture through MJ realtime meeting bridges (`MJ: AI Bridge Providers`) | **Out of scope for this epic** | Deferred / future decision |

---

## 1. End-to-End System Architecture

```mermaid
flowchart TD
    subgraph Surfaces["Capture & Ingestion Surfaces"]
        Desktop["DesktopApp (Planned W7: macOS Menu Bar / Windows Tray / Linux AppIndicator + Floating HUD)"]
        Mobile["MobileApp (Planned W7: iOS Live Activity / Android Foreground Service + Offline Encrypted Queue)"]
        Web["MJExplorer (Planned W7: Notes Library, Scoped Search, Template Studio & Browser Fallback)"]
        PlatformAPI["Meeting Platform APIs (Planned 6-pre-sources: Zoom, Teams Graph, Google Meet REST + Ready Webhooks)"]
    end

    subgraph CoreRuntime["MJ Core Runtime & Base Classes (Planned)"]
        BaseNT["BaseNotetaker + StandardNotetaker (Session, Disclosure, MJOPUS1 Shards, Enhancement, Doc Publish)"]
        BaseTS["BaseTranscriptSource (Credentials, Attendee Authz, Capped Retry, Idempotent Upsert)"]
        STT["BaseSpeechToText + AISpeechToTextRunner (Cloud Diarization & Local Whisper Drivers)"]
        MP["MJ: Meeting Providers Registry (Per-User OAuth + Org-Wide Admin Credentials)"]
    end

    subgraph CoreDB["MJ Core Horizontal Schema (__mj — Merged MJ#7206, Native DB RLS 'sensitive' Set)"]
        T["Transcript / TranscriptionRun / TranscriptSegment"]
        NT["NotetakerType / NotetakerTemplate / NotetakerSession / Participant / Note"]
        Shard["NotetakerRecordingShard (Ephemeral MJOPUS1 — Strict-Deny UI/DB RLS, Immediate Purge)"]
    end

    subgraph Consumers["Chief of Staff & Pluggable OpenApps (Planned)"]
        CoS["Chief of Staff Home Thread & MJ Docs (IArtifactPermissionDelegate)"]
        Tasks["bizapps-tasks (TaskMeetingNotetaker, MeetingTranscript FK, Self-Maintaining Task Proposals)"]
        PeerApps["Peer OpenApps (Sales, Committees, ATS, Contact Center — BaseNotetaker Subclasses)"]
    end

    Desktop --> BaseNT
    Mobile --> BaseNT
    Web --> BaseNT
    PlatformAPI --> BaseTS
    MP --> BaseTS

    BaseNT --> Shard
    Shard --> STT
    STT --> T
    BaseTS --> T
    BaseNT --> NT
    T --> BaseNT

    NT --> CoS
    T --> Tasks
    NT --> Tasks
    NT --> PeerApps
```

---

## 2. Why Build This Horizontally in MemberJunction Core?

1. **One platform substrate instead of app silos:** Meeting audio, transcripts, and structured notes are needed by Chief of Staff, Tasks & Meetings (`bizapps-tasks`), Sales call coaching (`bizapps-sales`), Committee minutes (`bizapps-committees`), Recruiting interviews (`bizapps-ats`), and Contact Center interactions (`bizapps-contact-center`). Placing the schema and base drivers in MJ Core (`__mj`) lets every OpenApp reference transcripts with real SQL foreign keys—zero duplicated transcript storage, zero circular app dependencies, and zero duplicated provider auth logic.
2. **Human judgment anchored to ground truth:** During live capture, the user's own short bullets in the scratchpad are immutable to AI. Post-meeting enhancement expands and structures notes around what the user cared about, with clickable citations back to exact `TranscriptSegment` rows.
3. **Database-enforced privacy from day 1:** Transcripts and meeting notes are among the most sensitive data an organization holds. Shipping all runtime tables inside MJ's Native Database RLS (`sensitive`) tier guarantees privacy at SQL Server and PostgreSQL—even across stored queries, direct lookups, and privileged non-bypass roles—rather than relying solely on application hooks.
4. **Closed-loop ambient workflows:** Notes publish as permission-scoped MJ Docs, drive self-maintaining `FieldSuggestion` updates using reference-only citations, and surface in each user's Chief of Staff home thread with complete data sovereignty (including optional local on-device/on-prem Whisper transcription).

---

## 3. Capture & Ingestion Strategy

No single capture mechanism fits every real-world meeting. MemberJunction delivers **two complementary bot-free modes** in this epic that converge into the exact same normalized `Transcript`, `TranscriptionRun`, and `TranscriptSegment` tables, while explicitly deferring silent bot-join capture:

| Mode | Mechanism | Best Fit & Coverage | Speaker Identification & Auth | Delivery Scope |
| :--- | :--- | :--- | :--- | :--- |
| **1. Local Device Capture** *(Primary Personal, Bot-Free)* | OS-native dual-track audio (`Mic` + system loopback) on `DesktopApp` & `MobileApp` (+ browser fallback in `MJExplorer`) | Any conferencing tool (Zoom, Teams, Meet, Webex, phone calls) and **in-person** rooms; zero meeting bot; live scratchpad workflow | Owner's local `Mic` track maps deterministically to `OwnerUserID`; remote/room speakers diarized & mapped via `NotetakerSessionParticipant` | Schema merged (`MJ#7206`); runtime & native capture UX planned in **Wave 7** |
| **2. Platform Transcript Retrieval** *(Zero-Bot Cloud API)* | MJ Core `MJ: Meeting Providers` + `BaseTranscriptSource` (`ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource`) + ready webhooks via MJ Comms ingress | **Conference rooms**, non-app/mobile dial-ins, **meetings the user did not attend**, and tenant-hosted calls where platform transcription is enabled—still zero bot | Exact platform speaker names; supports **per-user OAuth** (preferred first) and **org-wide admin credentials** with mandatory base-class attendee verification | Core framework planned in **`6-pre-sources`** (polling first; webhooks after Wave 5); `BaseMeetingProvider` scheduling planned in **Wave 8** |
| **3. Realtime Meeting Bridge Bot Join** *(Deferred)* | MJ's existing realtime meeting bridges (`MJ: AI Bridge Providers`) exist for agents that actively participate in meetings; `MJ: AI Bridge Providers` is left untouched (with `MJ: Meeting Providers` shaped so bridge rows may reference it later) | Silent bot-join capture only to record a transcript is **out of scope for this epic** | N/A in this epic | **Out of scope for this epic** (deferred to a future decision) |

### Unified `MJ: Meeting Providers` & Dual-Credential Authorization *(Planned — `6-pre-sources` & Wave 8)*

- **One shared platform registry (`MJ: Meeting Providers`):** Seeded in `metadata/meeting-providers/` with fixed IDs for Zoom, Microsoft Teams, and Google Meet. Each row will hold credential type metadata, config schema, and capability columns (`TranscriptDriverClass` and `SupportsTranscriptReadyNotification` in `6-pre-sources`; `MeetingDriverClass` added in Wave 8 for creating/updating/cancelling meetings without a calendar event, while Teams/Meet calendar meetings remain on `CalendarEventLinks` with `IsOnlineMeeting`).
- **Per-user first, org-wide fallback:** Every meeting provider will support both a user's personal OAuth connection (always used first when present) and an administrator-configured organization credential (Zoom Server-to-Server OAuth, Microsoft Graph application permissions with an Application Access Policy, Google Workspace domain-wide delegation) so users never have to authenticate individually.
- **Mandatory base-class authorization:** Because an organization credential can technically read any user's meetings on the platform, `BaseTranscriptSource`—never a provider subclass—will verify against the platform's own meeting record that the requesting user was the host or an invited attendee before fetching, writing the transcript under that user's ownership (or the host's ownership for scheduled fetches with no interactive requester).
- **Idempotency:** `Transcript` will carry nullable `(MeetingProviderID, ExternalTranscriptKey)` constrained unique when both are set, ensuring repeated fetches or webhook retries update cleanly and never duplicate transcripts.

---

## 4. Cross-Platform Capture Surfaces *(Planned — Wave 7)*

> **Status: Planned (Wave 7).** The classes, IPC hosts, and mobile/web capture workflows in this section are target architecture to be implemented in Wave 7 on top of the merged `MJ#7206` schema.

Real meeting capture happens outside browser tabs. MemberJunction will focus primary capture UX on our native Desktop and Mobile applications using OS-level shell integrations, with `MJExplorer` serving as the central library, template studio, and browser fallback.

### 4.1 Native Desktop App (`packages/DesktopApp`, `@memberjunction/desktop-app` — macOS, Windows & Linux) *(Planned — Wave 7)*

Will extend `@memberjunction/desktop-app`'s existing Electron host contracts (`src/contracts/electron-host.ts`) so production Electron wiring and headless CI Vitest suites execute identical business logic with zero native binary dependencies in CI:

- **OS System Toolbar / Menu Bar Extension:** Will extend `DesktopTrayController` (`ElectronTrayHost`, `surfaceKind: 'tray'`) into a persistent OS status item—**macOS top menu bar (`NSStatusItem`)**, **Windows System Tray / Taskbar notification area**, and **Linux AppIndicator / StatusNotifierItem**—displaying live capture state (idle icon, non-hideable active pulse + elapsed timer, audio level) and opening a one-click popover to start/stop capture, pick an upcoming calendar meeting, select `NotetakerType` / `NotetakerTemplate`, toggle mic/system sources, and confirm mandatory disclosure.
- **Always-On-Top Floating Scratchpad HUD & Global Shortcut:** Will extend `PinnedDesktopWidgetsManager` (`floating-hud` pin mode) and `DesktopShortcutManager` (`ElectronGlobalShortcutHost`) so a global hotkey summons a lightweight floating scratchpad over Zoom, Teams, Meet, or an in-person session without stealing focus. Every bullet will stamp its timestamp anchor into `ScratchpadAnchorsJSON`.
- **Meeting-Start Notifications & Safe Deep Links:** Will extend `DesktopNotificationManager` and `DesktopDeepLinkRouter` (`mj://notetaker/:sessionId`) with actionable OS notifications when a scheduled meeting starts (plus optional opt-in call detection reading **OS device-in-use metadata only**, off by default per user, shown in the tray, with zero pre-start audio buffering). Deep links and notifications will open the session/disclosure modal and **never** auto-start recording silently.
- **Dual-Track Bot-Free Audio Capture:** Will capture local microphone (`Mic` → deterministically mapped `SpeakerUserID = OwnerUserID`) and OS system loopback (`System` — macOS Core Audio Process Tap / ScreenCaptureKit audio, Windows WASAPI loopback, Linux PipeWire/PulseAudio monitor) behind a strongly typed `ElectronAudioCaptureHost` interface and allowlisted `DESKTOP_IPC_CHANNELS`, streaming `MJOPUS1` shards to `NotetakerRecordingShard`. Pausing will halt capture directly at the OS audio source.

### 4.2 Native Mobile App (`packages/MobileApp`, `@memberjunction/mobile-app` — iOS & Android) *(Planned — Wave 7)*

Will build on existing `expo-audio`, `expo-notifications`, and `@memberjunction/realtime-runtime`:

- **In-Person & On-the-Go Capture:** One-tap capture for boardrooms, client lunches, hallway conversations, and phone calls with mandatory disclosure confirmation, live scratchpad entry, and speaker diarization.
- **OS Background & Lock-Screen Controls:** **iOS Live Activity / Dynamic Island** + background audio session (`UIBackgroundModes: audio`) and **Android Foreground Service** (`microphone` type) will provide a non-hideable recording indicator and lock-screen Pause / Stop / Quick-Bookmark controls that survive screen lock and app switching.
- **Offline-Resilient Encrypted Shard Queue:** When offline or on unreliable cellular networks, `MJOPUS1` shards will be encrypted locally using a per-device OS Keychain/Keystore key (bounded by max queue age and size). Local session creation and disclosure timestamp will sync first; the server will enforce `DisclosurePostedAt <= firstShard.RecordedAt` before accepting shards. Local shards will wipe immediately upon server acknowledgement, sign-out, or session cancellation (verified by storage inspection tests).

### 4.3 Web Experience (`MJExplorer`) *(Planned — Wave 7)*

- **Unified Notes Library & Scoped Search:** Browse and search private and explicitly shared notes across all capture modes under full Native DB RLS enforcement.
- **Synchronized Notes, Scratchpad & Transcript Editor:** Side-by-side enhanced Markdown notes, immutable original scratchpad, and speaker-diarized `TranscriptSegment` stream with click-to-jump citations.
- **Template Studio & Provider Settings:** Manage System, Organization, and Personal `NotetakerTemplate` blueprints and per-user or org-wide `MJ: Meeting Providers` connections.
- **Browser Capture Fallback:** Direct browser microphone and tab capture when neither `DesktopApp` nor `MobileApp` is installed.

---

## 5. Normalized MJ Core Data Model

The core 9-table transcript and notetaker schema is **merged** in `MJ#7206` (`V202612040600`, dual-DB SQL Server + PostgreSQL); `MJ: Meeting Providers` and the two nullable `Transcript` provider columns are **planned** in `6-pre-sources`:

### 5.1 Universal Transcript Layer (3 Tables — Merged `MJ#7206`)

| Entity (`Table`) | Purpose & Key Columns | Ownership & RLS |
| :--- | :--- | :--- |
| `MJ: Transcripts` (`Transcript`) | Source-agnostic header shared across Notetaker, platform imports, Telephony `Interaction`, LiveKit `__mj.Meeting`, `AIAgentSession`, and file uploads. Holds `SourceKind`, `OwnerUserID`, `VisibilityScope` (default `Private`), polymorphic `HostEntityID`/`HostRecordID`, `ActiveTranscriptionRunID` (non-destructive re-transcription/relabeling), and (planned `6-pre-sources`) unique `(MeetingProviderID, ExternalTranscriptKey)`. | Native DB RLS (`sensitive`); owner + explicit participants |
| `MJ: Transcription Runs` (`TranscriptionRun`) | Each STT or import pass (`RunKind`, `ExecutionLocation`: Cloud / LocalDevice / LocalServer / ExternalProvider, requested `AIModelID` for non-`AIPromptRun` local/external STT, `AIPromptRunID` link with zero duplicated prompt-run metrics, `DiarizationMethod`). | Inherits parent `Transcript` Native DB RLS |
| `MJ: Transcript Segments` (`TranscriptSegment`) | First-class queryable speaker-diarized utterances (`Sequence`, `StartMs`, `EndMs`, `AudioChannel`, `SpeakerKey`, `SpeakerLabel`, `SpeakerUserID`, polymorphic `SpeakerEntityID`/`SpeakerRecordID` binding to `bizapps-common.Person` when installed, `Text`, `Confidence`, `WordsJSON`, `IsFinal`). | Inherits parent `Transcript` Native DB RLS; cited by ID only |

### 5.2 Pluggable Notetaker Layer (6 Tables — Merged `MJ#7206`)

| Entity (`Table`) | Purpose & Key Columns | Ownership & RLS |
| :--- | :--- | :--- |
| `MJ: Notetaker Types` (`NotetakerType`) | Metadata-seeded (`metadata/notetaker-types/`) driver registry (`Code`, `Name`, `DriverClass`, `TargetEntityID`, `EnhancementPromptID`, `LiveAssistPromptID`, `ConfigSchema`, `DefaultConfiguration`). | Metadata configuration |
| `MJ: Notetaker Templates` (`NotetakerTemplate`) | System, Organization, and Personal structured note blueprints (`SectionsJSON`, `ScratchpadPlaceholderMarkdown`, `PromptInstructions`). | Scoped by System / Org / Owner |
| `MJ: Notetaker Sessions` (`NotetakerSession`) | Capture + live scratchpad session (`OwnerUserID`, `NotetakerTypeID`, `TemplateID`, `CaptureSurface`, `Status`, polymorphic `HostEntityID`/`HostRecordID`, `CalendarEventLinkID`, `TranscriptID`, immutable-to-AI `ScratchpadMarkdown` + `ScratchpadAnchorsJSON`, DB-CHECK-enforced `DisclosureMethod`/`DisclosureNoticeText`/`DisclosurePostedAt`, audio retention lifecycle, `VisibilityScope` default `Private`). | Native DB RLS (`sensitive`); DB-CHECK disclosure gate |
| `MJ: Notetaker Session Participants` (`NotetakerSessionParticipant`) | Attendee records, `MappedSpeakerKey`, polymorphic `ParticipantEntityID`/`ParticipantRecordID`, and explicit `CanRead` sharing grants. | Native DB RLS (`sensitive`) |
| `MJ: Notetaker Recording Shards` (`NotetakerRecordingShard`) | Ephemeral dual-track (`Mic` / `System` / `Mixed`) `MJOPUS1` SQL staging reusing MJ Core's existing `MJOPUS1` wire format & Opus/PCM/WAV/peaks codecs (independent of `AIAgentSession`, which requires `AgentID NOT NULL`). | Zero `UI` SELECT grants; strict-deny DB RLS; purged immediately under default retention |
| `MJ: Notetaker Notes` (`NotetakerNote`) | 1:N AI-enhanced structured notes (`TemplateID`, `Kind`, `MarkdownBody`, `CitationsJSON` referencing `TranscriptSegment.ID` ranges, `AIPromptRunID`, `ArtifactID` → MJ Doc with `IArtifactPermissionDelegate`). | Native DB RLS (`sensitive`) + delegated Artifact permissions |

### 5.3 Base-Class & OpenApp Extension Pattern *(Planned — `6-pre-sources`, Waves 6–8)*

> **Status: Planned.** `BaseTranscriptSource` and its providers ship in `6-pre-sources`; `BaseNotetaker`, `StandardNotetaker`, and `TaskMeetingNotetaker` ship in Wave 7; `BaseMeetingProvider` ships in Wave 8.

Per MemberJunction's base-class-first principle, all shared orchestration will live in MJ Core base classes while OpenApp subclasses override only narrow domain hooks:

- **`BaseNotetaker` (`@RegisterClass`, Planned — Wave 7):** Will own session start, disclosure enforcement, `MJOPUS1` shard assembly, STT execution, immediate retention purge, email redaction, chunked scratchpad-anchored enhancement, MJ Doc publishing, and Chief of Staff wake.
  - **`StandardNotetaker`** (MJ Core, Planned — Wave 7): default general-purpose notetaker for any session.
  - **`TaskMeetingNotetaker`** (`bizapps-tasks`, Planned — Wave 7): will link sessions to `Meeting` via slim `MeetingTranscript` upward SQL FKs (`TranscriptID → __mj.Transcript`, `NotetakerSessionID → __mj.NotetakerSession`), attach `MeetingDecision.TranscriptSegmentID`, and trigger self-maintaining task extraction & `FieldSuggestion` proposals.
  - **Future Peer OpenApps:** Sales, Committees, ATS, and Contact Center will plug in via lightweight `BaseNotetaker` subclasses with zero core schema changes.
- **`BaseTranscriptSource` (`@RegisterClass`, Planned — `6-pre-sources`):** Will own credential resolution (user first, org fallback), join-link/calendar lookup (reusing realtime bridges' join-link resolver), host/attendee authorization, capped retry, segment normalization, idempotent persistence, and "transcript ready" webhook lifecycle; subclasses (`ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource`) will supply only platform API specifics.

---

## 6. Transcription, Diarization & Audio Retention *(Planned — Wave 7)*

> **Status: Planned (Wave 7).** The STT diarization extensions and audio retention janitor described here will be implemented in Wave 7 on top of the merged `TranscriptionRun` and `NotetakerRecordingShard` tables.

- **Unified STT Contract:** `BaseSpeechToText` and `AISpeechToTextRunner` will be extended in place with `diarize`, `speakerCountHint`, and structured `Segments`, supporting both cloud diarization providers and **local Whisper-class drivers** for organizations requiring zero external audio egress.
- **Audio Retention Lifecycle:**
  - Default mode will be **`Delete After Transcription`**: `NotetakerRecordingShard` rows (and mobile offline encrypted shard caches) will be purged immediately upon transcription completion without ever writing permanent audio files.
  - Optional retained-audio mode will write to MJ Storage (`MJ: Files`) with a mandatory `AudioDeleteAfterAt` expiration enforced by a scheduled janitor job.

---

## 7. Security, Disclosure & Indicative Native DB RLS Performance

1. **Mandatory Disclosure Always On:** Enforced at the schema layer by SQL `CHECK` (`Status IN ('Preparing', 'Cancelled') OR (DisclosurePostedAt IS NOT NULL AND DisclosureMethod IS NOT NULL)`, merged in `MJ#7206`) and reinforced by `BaseNotetaker.StartSession` (Wave 7). `DisclosureMethod` uses explicit values distinguishing posted meeting notices from owner-confirmed spoken disclosure (`Posted To Meeting`, `Spoken Notice Confirmed By Owner`, etc.); organizations may restrict weaker methods, never disable disclosure.
2. **Never Auto-Starts Silently *(Planned — Wave 7)*:** Deep links (`mj://notetaker/:sessionId`) and OS notifications will open the app UI only; capture will always require an explicit in-app click plus disclosure confirmation.
3. **Visible Non-Hideable Indicator & True Source Pause *(Planned — Wave 7)*:** Active recording will always display an OS-level indicator (desktop menu-bar pulse, iOS Live Activity, Android Foreground Service), and Pause will halt capture at the OS hardware audio source.
4. **Reference-Only Evidence Citations:** `FieldSuggestion` and downstream task/decision proposals store polymorphic `(EvidenceEntityID, EvidenceRecordID)` references pointing to `TranscriptSegment` rows—never copied raw quotes—so excerpts render strictly for callers authorized to read the underlying transcript.
5. **Indicative Native DB RLS Performance (Single-Run Local Snapshot, 2026-12-04):**
   *Measured on 2026-12-04 during `MJ#7206` verification on local macOS ARM64 Docker containers (SQL Server 2022 & PostgreSQL 16), `rlsEnforcement.mode = 'sensitive'`, non-bypass login, 5,000 owner segments + 2,000 other-owner rows, 10 runs per query. These figures are indicative local measurements, not a continuous CI benchmark.*

| Database | Query (`vwTranscriptSegments` / `vwTranscripts`) | Rows Returned | Median | p95 |
| :--- | :--- | ---: | ---: | ---: |
| SQL Server 2022 | Owner read (`vwTranscriptSegments`) | 5,000 | 10.09 ms | 11.37 ms |
| SQL Server 2022 | Participant (`CanRead = 1`) read (`vwTranscriptSegments`) | 5,000 | 22.46 ms | 30.01 ms |
| PostgreSQL 16 | Owner read (`vwTranscriptSegments`) | 5,000 | 6.76 ms | 7.24 ms |
| PostgreSQL 16 | Participant (`CanRead = 1`) read (`vwTranscriptSegments`) | 5,000 | 9.57 ms | 13.14 ms |
| PostgreSQL 16 | Participant (`CanRead = 1`) header read (`vwTranscripts`) | 1 | 2.00 ms | 2.65 ms |

*Negative controls observed in the same 2026-12-04 run on both SQL Server 2022 and PostgreSQL 16: `Private` non-owner = `0` rows, `Participants` with `CanRead = 0` = `0` rows, unstamped database session = `0` rows.*

---

## 8. Related Guides & Plans

- **Master Epic Plan:** `plans/chief-of-staff-home-thread/README.md` (Section 8 & Wave table)
- **Native Database RLS Guide:** `guides/NATIVE_RLS_GUIDE.md`
- **Docs, Slides, Sheets & Library Architecture:** `guides/DOCS_SLIDES_SHEETS_ARCHITECTURE.md`
- **Tasks & Meetings Integration Plan:** `MemberJunction/bizapps-tasks` (`plans/chief-of-staff-home-thread.md`)
