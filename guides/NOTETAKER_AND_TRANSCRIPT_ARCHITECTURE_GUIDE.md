# Notetaker, Transcript & Meeting Provider Architecture Guide

**Read this before building a meeting integration, adding a transcript source or conferencing provider driver, extending `BaseNotetaker`, or storing audio/transcript data on MemberJunction.**

- **Packages**:
  - [`@memberjunction/core-entities`](../packages/MJCoreEntities/package.json) — Generated entity classes and Zod schemas for the core transcript, notetaker, meeting-provider, and connected-account tables (`MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments`, `MJ: Notetaker Types`, `MJ: Notetaker Templates`, `MJ: Notetaker Sessions`, `MJ: Notetaker Session Participants`, `MJ: Notetaker Recording Shards`, `MJ: Notetaker Notes`, `MJ: Meeting Providers`, `MJ: User Connected Accounts`, `MJ: User Connected Account Tokens`)
  - [`@memberjunction/core-entities-server`](../packages/MJCoreEntitiesServer/package.json) — Server entity subclasses and security delegates (`MJNotetakerSessionEntityServer`, `MJNotetakerRecordingShardEntityServer`, `MJUserConnectedAccountEntityServer`, `MJUserConnectedAccountTokenEntityServer`, `NotetakerArtifactPermissionDelegate`)
  - [`@memberjunction/ai-core`](../packages/AI/Core/package.json) — `BaseSpeechToText` abstraction (`TranscribeAudio`, speaker diarization parameters and structured segments)
  - [`@memberjunction/ai-llamacpp`](../packages/AI/Providers/LlamaCpp/package.json) — `LocalWhisperSpeechToText` (`@RegisterClass(BaseSpeechToText, 'LocalWhisperSpeechToText')`) for local on-host speech-to-text transcription
  - [`@memberjunction/ai-agents`](../packages/AI/Agents/package.json) — Pluggable notetaker runtime (`BaseNotetaker`, `StandardNotetaker`, `NotetakerPolicyError`, `RunNotetakerAudioRetentionSweep`, `PurgeSessionRecordingShards`, `ComputeNotetakerFailedShardRetentionUntil`, `bridge-room-transcript-sink.ts`, `bridge-session-transcript-sink.ts`)
  - [`@memberjunction/core-actions`](../packages/Actions/CoreActions/package.json) — Transcript retrieval and conferencing provider layer (`BaseTranscriptSource`, `ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource`, `DefaultTranscriptPersistenceStore`, `GetMeetingTranscriptAction`, `BaseMeetingProvider`, `ZoomMeetingProvider`, `DefaultMeetingCredentialResolver`, `CreatePlatformMeetingAction`)
- **Companion Guides**:
  - **[Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md)** — Database-level enforcement, session stamping, and immutable ownership triggers protecting transcript, notetaker, and credential tables
  - **[MemberJunction Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md)** — Complete executive overview and technical reference for Chief of Staff, including how meeting outcomes, field suggestions, and background awareness surface into a user's Primary Thread
  - **[Realtime Session Capture & Recording Guide](REALTIME_SESSION_CAPTURE_GUIDE.md)** — Low-latency voice session recording and playback

---

## 1. Architecture Overview

MemberJunction separates **capture**, **speech-to-text**, **durable transcript storage**, **note generation**, and **external conferencing APIs** into one shared core substrate so every application (Tasks, Collaboration, CRM, Support) builds on the same schema, permissions, and provider registries without duplicating tables or OAuth plumbing.

```mermaid
flowchart TB
    subgraph Sources["Capture & Import Sources"]
        S1["External Meeting Providers<br/>(Zoom, Teams, Google Meet)"]
        S2["Local Device / Browser Capture<br/>(Audio Shards → NotetakerRecordingShard)"]
        S3["Attached Audio / VTT / SRT Files<br/>(AttachedFileTranscriptSource)"]
        S4["Realtime Voice & Bridge Sessions<br/>(bridge-session-transcript-sink)"]
    end

    subgraph Runtime["Pluggable Core Drivers"]
        STT["BaseSpeechToText<br/>(LocalWhisperSpeechToText / Cloud STT)"]
        TS["BaseTranscriptSource<br/>(Zoom / Teams / Google Meet / AttachedFile)"]
        NT["BaseNotetaker<br/>(StandardNotetaker / App Subclasses)"]
        MP["BaseMeetingProvider<br/>(ZoomMeetingProvider / App Providers)"]
    end

    subgraph Storage["Core Substrate (__mj.* — Native DB RLS)"]
        TR["MJ: Transcripts<br/>+ Transcription Runs + Transcript Segments"]
        NS["MJ: Notetaker Sessions<br/>+ Participants + Recording Shards + Notes"]
        CREDS["MJ: Meeting Providers<br/>+ User Connected Accounts + Tokens"]
    end

    S1 --> TS
    S2 --> NT
    S3 --> TS
    S4 --> TR
    NT --> STT --> TR
    TS --> TR
    NT --> NS
    MP <--> CREDS
    TS <--> CREDS
```

### Core Design Principles

1. **Private by default:** Every `MJ: Transcripts` and `MJ: Notetaker Sessions` record is owned by a single user (`OwnerUserID`) with `VisibilityScope` defaulting to `'Private'`. Neither transcripts nor notetaker sessions are readable by other users or administrators unless the owner explicitly broadens `VisibilityScope` (`'Participants'` or `'Shared'`) and grants access via `MJ: Resource Permissions`.
2. **Per-user OAuth custody:** External platform tokens are stored per user in `MJ: User Connected Accounts` and `MJ: User Connected Account Tokens` (strictly owner-only native DB RLS with zero administrator read path). Platform API calls run under the owning user's credentials unless an explicit org-level credential is configured on `MJ: Meeting Providers`.
3. **Ephemeral audio, durable text:** Raw audio recording shards (`MJ: Notetaker Recording Shards`) are treated as transient capture artifacts governed by a strict retention policy (`NotetakerAudioRetentionService`) and purged automatically after successful transcription or retention expiry.
4. **Polymorphic hosting:** Both `MJ: Transcripts` and `MJ: Notetaker Sessions` attach to any domain record (a meeting, support case, deal, or coaching session) via decorated polymorphic foreign keys (`HostEntityID` + `HostRecordID`), so core never depends on application schemas.

---

## 2. Core Data Model

### 2.1 Transcript Substrate

| Entity (`BaseTable`) | Purpose | Key Columns & Invariants |
|---|---|---|
| **`MJ: Transcripts`** (`Transcript`) | Canonical transcript header attached to any host record | `OwnerUserID` (immutable), `VisibilityScope` (`'Private' \| 'Participants' \| 'Shared'`, default `'Private'`), `SourceKind` (`'Notetaker' \| 'Telephony' \| 'LiveKit' \| 'AgentSession' \| 'ExternalImport' \| 'FileUpload' \| 'Other'`, default `'Notetaker'`), `HostEntityID` + `HostRecordID` (paired CHECK `CK_Transcript_HostPair`), `MeetingProviderID`, `ExternalTranscriptKey` (unique filtered index `UX_Transcript_MeetingProvider_ExternalKey` per `(MeetingProviderID, ExternalTranscriptKey)`), `ActiveTranscriptionRunID`, `WordCount`, `SegmentCount`, `DurationMs` |
| **`MJ: Transcription Runs`** (`TranscriptionRun`) | Immutable execution log for each STT or import pass against a transcript | `TranscriptID` (FK), `RunNumber`, `RunKind` (`'Initial' \| 'Retranscription' \| 'DiarizationRelabel' \| 'Import'`, default `'Initial'`), `ExecutionLocation` (`'Cloud' \| 'LocalDevice' \| 'LocalServer' \| 'ExternalProvider'`, default `'Cloud'`), `DiarizationMethod` (nullable: `'DualTrack' \| 'CloudDiarization' \| 'LocalDiarization' \| 'ProviderLabels' \| 'SingleSpeaker' \| 'None'`), `ProviderName`, `AIModelID`, `AIPromptRunID`, `Status` |
| **`MJ: Transcript Segments`** (`TranscriptSegment`) | Time-aligned utterances with speaker attribution | `TranscriptID`, `TranscriptionRunID`, `Sequence`, `StartMs`, `EndMs`, `AudioChannel`, `SpeakerKey`, `SpeakerLabel`, `SpeakerUserID`, `SpeakerEntityID` + `SpeakerRecordID` (paired polymorphic speaker resolution `CK_TranscriptSegment_SpeakerPair`), `Text`, `Confidence`, `WordsJSON`, `IsFinal` |

### 2.2 Notetaker Substrate

| Entity (`BaseTable`) | Purpose | Key Columns & Invariants |
|---|---|---|
| **`MJ: Notetaker Types`** (`NotetakerType`) | Registry of pluggable notetaker drivers (e.g. `Standard`, app-specific types) | `Code` (unique), `Name` (unique), `DriverClass` (`@RegisterClass(BaseNotetaker, ...)`), `TargetEntityID`, `EnhancementPromptID`, `LiveAssistPromptID`, `ConfigSchema`, `DefaultConfiguration`, `IsActive` |
| **`MJ: Notetaker Templates`** (`NotetakerTemplate`) | Prompt and output-structure definitions for generated meeting notes | `Name`, `Scope` (CHECK `CK_NotetakerTemplate_Scope`), `OwnerUserID` (nullable for org-shared templates, enforced by `CK_NotetakerTemplate_PersonalOwner`), `NotetakerTypeID`, `SectionsJSON`, `ScratchpadPlaceholderMarkdown`, `PromptInstructions`, `IsDefault`, `IsActive` |
| **`MJ: Notetaker Sessions`** (`NotetakerSession`) | Lifecycle record for a single capture-and-note-generation session | `OwnerUserID` (immutable), `NotetakerTypeID`, `TemplateID`, `CaptureSurface`, `Status`, `HostEntityID` + `HostRecordID` (`CK_NotetakerSession_HostPair`), `CalendarEventLinkID`, `TranscriptID`, `ScratchpadMarkdown`, `ScratchpadAnchorsJSON`, `DisclosureMethod` + `DisclosureNoticeText` + `DisclosurePostedAt` (`CK_NotetakerSession_MandatoryDisclosure`), `AudioRetentionPolicy`, `AudioFileID`, `AudioDeleteAfterAt`, `ShardsPurgedAt`, `FailedShardRetentionUntil`, `VisibilityScope` (`'Private' \| 'Participants' \| 'Shared'`) |
| **`MJ: Notetaker Session Participants`** (`NotetakerSessionParticipant`) | Resolved attendees and read permissions for a session | `NotetakerSessionID`, `UserID`, `ParticipantEntityID` + `ParticipantRecordID` (`CK_NotetakerSessionParticipant_EntityPair`), `DisplayName`, `Email`, `Role`, `MappedSpeakerKey`, `CanRead` |
| **`MJ: Notetaker Recording Shards`** (`NotetakerRecordingShard`) | Ordered uploaded audio chunks awaiting assembly/transcription and subsequent purge | `NotetakerSessionID`, `AudioChannel`, `ShardIndex` (unique per `(NotetakerSessionID, AudioChannel, ShardIndex)`), `StartSample`, `SampleCount`, `Bytes`, `Sha256`, `Data`, `RecordedAt`, `ReceivedAt` |
| **`MJ: Notetaker Notes`** (`NotetakerNote`) | Structured versioned notes produced from a session's transcript | `NotetakerSessionID`, `TemplateID`, `Kind` (CHECK `CK_NotetakerNote_Kind`), `Title`, `MarkdownBody`, `CitationsJSON`, `AIPromptRunID`, `ArtifactID` (`MJ: Artifacts`), `VersionNumber`, `IsCurrent` |

### 2.3 Meeting Providers & Per-User Connected Accounts

| Entity (`BaseTable`) | Purpose | Key Columns & Invariants |
|---|---|---|
| **`MJ: Meeting Providers`** (`MeetingProvider`) | Registry of supported conferencing platforms (Zoom, Microsoft Teams, Google Meet, custom) | `Code` (unique), `Name` (unique), `ConnectedAccountProvider`, `UserCredentialTypeID`, `OrgCredentialTypeID`, `OrgCredentialID`, `TranscriptDriverClass` (`@RegisterClass(BaseTranscriptSource, ...)`), `MeetingDriverClass` (`@RegisterClass(BaseMeetingProvider, ...)`), `SupportsTranscriptReadyNotification`, `IsActive`, `DefaultConfiguration` |
| **`MJ: User Connected Accounts`** (`UserConnectedAccount`) | Per-user OAuth account linkage to an external provider | `UserID` (immutable; unique per `(UserID, Provider)`), `Provider`, `ExternalAccountID`, `ExternalEmail`, `DisplayName`, `TenantID`, `GrantedScopes`, `Status`, `ConnectedAt`, `LastRefreshedAt`, `ExpiresAt`, `LastError`, `DisconnectedAt` |
| **`MJ: User Connected Account Tokens`** (`UserConnectedAccountToken`) | Encrypted OAuth access/refresh token payload owned by a `UserConnectedAccount` | `UserConnectedAccountID` (immutable unique FK), `EncryptedTokenJSON`, `TokenType`, `RefreshCount`, `LastRefreshedAt` — **owner-only native DB RLS, zero admin read path, `AllowAllRowsAPI = 0`** |

---

## 3. Pluggable Drivers & Extension Points

### 3.1 Speech-to-Text (`BaseSpeechToText`)

Implementations extend `BaseSpeechToText` from `@memberjunction/ai-core` and register via `@RegisterClass(BaseSpeechToText, '<DriverKey>')`.

- **`LocalWhisperSpeechToText`** (`packages/AI/Providers/LlamaCpp/src/models/local-whisper.ts`): Runs local Whisper-family transcription against a configured local inference server or binary without sending raw audio to external cloud providers. Returns normalized time-stamped segments compatible with `MJ: Transcript Segments`.
- Cloud STT drivers plug into the same `BaseSpeechToText` contract and are selectable per `TranscriptionRun` / `NotetakerType` policy (`ExecutionLocation`).

### 3.2 Transcript Sources (`BaseTranscriptSource`)

Drivers that pull existing transcripts from external platforms or files extend `BaseTranscriptSource` (`packages/Actions/CoreActions/src/custom/meetings/base-transcript-source.ts`) and register via `@RegisterClass(BaseTranscriptSource, '<DriverKey>')`:

- `ZoomTranscriptSource` — Fetches Zoom cloud recording VTT transcripts using `DefaultMeetingCredentialResolver`. Under org credentials, scheduled invitee authorization includes `meeting_invitees`, `alternative_hosts`, and manually approved registrants (`approval_type === 1`; auto-approved `approval_type === 0` self-registrants, PMI rooms, and unpinned recurring series are excluded).
- `TeamsTranscriptSource` — Fetches Microsoft Teams online-meeting transcripts via Microsoft Graph.
- `GoogleMeetTranscriptSource` — Fetches Google Meet transcript entries via Google Meet REST API. Under Google Workspace Domain-Wide Delegation (DWD), the delegation subject for Meet API calls is always derived server-side from `contextUser`'s verified email/connected account (never from caller-supplied `OrganizerEmail`). To authorize invited attendees who did not join, grant the optional `https://www.googleapis.com/auth/calendar.events.readonly` DWD scope; the driver queries verified joined participants' calendars within a ±2-hour occurrence window (requiring matching Meet code and non-cancelled/non-declined status). Because Google Meet REST API v2 scopes conference record visibility to participants/organizers of the space, organizer-private spaces that do not expose conference records to unjoined invitees can be retrieved asynchronously under the host's identity via `RunHostOwnedScheduledTranscriptFetch`.
- `AttachedFileTranscriptSource` — Parses VTT, SRT, or plain-text files stored in `MJ: Files` (`TranscriptFileID` and `InlineContent` are mutually exclusive).
- **Host-Owned Scheduled Fetch (`RunHostOwnedScheduledTranscriptFetch`):** Exported from `@memberjunction/core-actions` as a reusable library entry point ready for scheduled-job wiring (no built-in scheduled job driver invokes it yet). Each batch executes strictly under the owning `hostUser`'s authenticated identity.
- Downstream applications can register additional sources (for example, `MJNotetakerTranscriptSource` in `bizapps-tasks` to surface locally captured `MJ: Notetaker Sessions` transcripts through the exact same action contract).

**Action Entry Point:** `GetMeetingTranscriptAction` (`'Get Meeting Transcript'`) resolves the registered `BaseTranscriptSource` for the requested provider, enforces caller authorization (`TranscriptAuthorizationError` fail-closed), parses utterances via `transcript-parsing.ts`, and persists idempotently through `DefaultTranscriptPersistenceStore`.

### 3.3 Conferencing Platform Providers (`BaseMeetingProvider`)

Drivers that create, update, or cancel external video meetings extend `BaseMeetingProvider` (`packages/Actions/CoreActions/src/custom/meetings/base-meeting-provider.ts`) and register via `@RegisterClass(BaseMeetingProvider, '<DriverKey>')`:

- **`ZoomMeetingProvider`** (`@RegisterClass(BaseMeetingProvider, 'ZoomMeetingProvider')`): Creates, updates, and cancels Zoom meetings via Zoom REST APIs using per-user OAuth tokens resolved by `DefaultMeetingCredentialResolver` (or explicit admin-delegated org credentials when configured on `MJ: Meeting Providers`).
- **Action Entry Point:** `CreatePlatformMeetingAction` (`'Create Platform Meeting'`) looks up the enabled `MJ: Meeting Providers` row, instantiates `MeetingDriverClass` via `MJGlobal.ClassFactory`, and returns the platform join URL, meeting ID, and dial-in details.

### 3.4 Pluggable Notetaker Runtime (`BaseNotetaker`)

Applications extend `BaseNotetaker` (`packages/AI/Agents/src/notetaker/BaseNotetaker.ts`) to specialize note generation, domain record extraction, and post-session hooks while inheriting lease safety, policy checks, and retention enforcement:

- **`StandardNotetaker`** (`@RegisterClass(BaseNotetaker, 'StandardNotetaker')`): Built-in general-purpose notetaker that acquires a session lease (`notetaker-lease.ts`), transcribes uploaded shards or binds an existing transcript, executes the configured `NotetakerTemplate`, persists `MJ: Notetaker Notes` (with optional `MJ: Artifacts` backing protected by `NotetakerArtifactPermissionDelegate`), and schedules shard cleanup.
- **Server Remote Operations (`Notetaker.*`):** All capture and lifecycle transitions are exposed as typed `BaseRemotableOperation` classes (`Notetaker.StartSession`, `Notetaker.IngestShard`, `Notetaker.AppendScratchpadAnchor`, `Notetaker.FinalizeAndTranscribe`, `Notetaker.GenerateEnhancedNotes`, `Notetaker.PublishNoteToArtifact`) requiring authenticated active users (`DisallowMagicLinkScope = true`, `RequiredScope = 'entity:update'`). Because `OwnerUserID` is strictly server-managed, `Notetaker.StartSession` is the sole create path for new sessions; non-System CRUD updates remain limited to owner-writable fields (`Title`, `ScratchpadMarkdown`, or setting `Status = 'Cancelled'`). Note that `Paused` status currently has no dedicated `Notetaker.PauseSession` / `ResumeSession` operation (kept valid in `IngestShard` for future pause/resume wiring), and `NotetakerBrowserCaptureSession` (`@memberjunction/realtime-runtime`) defines `IBrowserNotetakerTransport` mapping 1:1 to these operations (MJExplorer transport wiring is follow-up UI work).
- **Policy Enforcement (`NotetakerPolicyError`):** Every session checks org-level and participant consent policies before capturing or transcribing audio. Policy denials fail closed and record the reason on `NotetakerSession`.

---

## 4. Security, Privacy & Retention Invariants

1. **Native DB RLS + Immutable Ownership:** All 10 user-scoped entities in this domain (`Transcript`, `TranscriptionRun`, `TranscriptSegment`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`, `UserConnectedAccount`, `UserConnectedAccountToken`) are enrolled in `SENSITIVE_RLS_ENTITY_NAMES`. Database triggers (`trg*_ImmutableOwnership`) on the 9 row-owned tables (`Transcript`, `TranscriptionRun`, `TranscriptSegment`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`, `UserConnectedAccount`, `UserConnectedAccountToken`) block changing `OwnerUserID` / `UserID` / parent foreign keys after creation except under `mj_rls_bypass`, `db_owner`, or the Administrator role (`NotetakerTemplate` supports nullable `OwnerUserID` for org-shared templates and is governed by RLS and `CK_NotetakerTemplate_PersonalOwner`).
2. **Artifact Delegation (`NotetakerArtifactPermissionDelegate`):** Any `MJ: Artifacts` row linked from a `NotetakerNote` delegates read/write authorization back to its parent `NotetakerSession` via `DelegateEntityID` + `DelegateRecordID`, preventing artifact-layer leaks of private meeting notes.
3. **Deliberate Owner-Only Sharing:** Sharing a transcript or notetaker note with another user or into a collaborative space requires explicit action by the owner. Read access is mediated through `MJ: Resource Permissions` (`View`, `Approved`) paired with `VisibilityScope = 'Shared'`.
4. **Audio Shard Retention (`NotetakerAudioRetentionService`):**
   - `PurgeSessionRecordingShards` deletes uploaded `MJ: Notetaker Recording Shards` rows and stamps `NotetakerSession.ShardsPurgedAt` immediately upon transcription completion when `AudioRetentionPolicy` is ephemeral.
   - `ComputeNotetakerFailedShardRetentionUntil` populates `NotetakerSession.FailedShardRetentionUntil` so un-transcribed audio shards cannot linger indefinitely.
   - `RunNotetakerAudioRetentionSweep` sweeps expired recording shards and session audio files (`AudioDeleteAfterAt`) in bounded batches (`DEFAULT_NOTETAKER_RETENTION_BATCH_SIZE = 200`).

---

## 5. Safe-by-Default Configuration

- `NotetakerType.IsActive` and `MeetingProvider.IsActive` default to `1` in schema DDL, while external platform calls remain safely inactive until an administrator supplies OAuth app credentials on `MJ: Meeting Providers` and individual users opt in by connecting their own `MJ: User Connected Accounts` entry.
- Disconnecting a `UserConnectedAccount` revokes tokens and stops background polling immediately.
- `Transcript.VisibilityScope` and `NotetakerSession.VisibilityScope` always default to `'Private'`.

---

## Related Guides & Package References

- [MemberJunction Meet Guide](MJ_MEET_GUIDE.md) — Meeting recording, replay, and Home Hub integration
- [Realtime Session Capture & Recording Guide](REALTIME_SESSION_CAPTURE_GUIDE.md) — Media recording lifecycle and HTTP Range playback
- [Realtime Channels Guide](REALTIME_CHANNELS_GUIDE.md) — Live room channels and UI overlays
- [Real-Time Co-Agents Guide](REALTIME_CO_AGENTS_GUIDE.md) — Live voice/session co-agents in meetings
- [Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md) — Chief of Staff integration with transcripts and action items
- [MJ Docs, Comments & Quick Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — Turning transcripts into collaborative notes and docs
- [`@memberjunction/meeting-providers` README](../packages/MeetingProviders/README.md) — Meeting provider and transcript source abstractions
- [`@memberjunction/realtime-runtime` README](../packages/RealtimeRuntime/README.md) — Realtime session runtime and dispatch
- [`@memberjunction/ng-livekit-room` README](../packages/Angular/Generic/livekit-room/README.md) — LiveKit room Angular component
