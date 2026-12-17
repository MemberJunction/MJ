# MemberJunction Meet — Architecture, Recording, Replay & Home Hub Guide

MemberJunction Meet (`MJ Meet`) provides native audio/video conferencing, AI agent rooms, multi-segment cloud recording, synchronized post-meeting replay, and a unified **Meet Home** hub across SQL Server and PostgreSQL.

## 1. Strict UI Layering (L0 → L1 → L2 → L3)

MJ Meet adheres strictly to [`guides/UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md):

| Layer | Package | Responsibilities | Hard Prohibitions |
|---|---|---|---|
| **L0 Runtime** | `@memberjunction/livekit-room-core` | Pure TypeScript helpers (`.ics` RFC-5545 generation, `tel:` dial-in formatting, layout/state helpers) | Zero Angular, zero MJ providers |
| **L1 Widgets** | `@memberjunction/ng-livekit-room-ui` | Pure visual widgets (`<mj-meeting-card-widget>`, `<mj-meeting-scheduler-widget>`, `<mj-camera-check>`, `<mj-waiting-room-lobby>`, `<mj-recording-consent-modal>`) | Zero MJ data providers, zero `@angular/router` |
| **L2 Composites** | `@memberjunction/ng-livekit-room` (`mjUILayer: "widgets"`) | MJ-connected room & replay surfaces (`<mj-livekit-agent-room>`, `<mj-meeting-lobby>`, `<mj-meeting-replay>`, `<mj-meet-schedule-panel>`, `<mj-meet-embed-card>`, `MeetQuickLaunchWidgetComponent`, `MeetUpcomingMeetingsWidgetComponent`) | Zero `@angular/router`, zero `@memberjunction/ng-shared` / Explorer imports; all data access via `ProviderToUse` / `GraphQLMeetingClient` / `GraphQLLiveKitClient` |
| **L3 Explorer Surface** | `@memberjunction/ng-explorer-core` | Unified **Meet Home** resource (`MeetingsResource`, default nav item `"Meet Home"`), `LiveKitRoomResource` (deep-link alias), `PublicMeetingGuestComponent`, `MeetFloatingPipComponent`, `NavigationService` routing, and runtime BizApps merge | No domain logic duplicated from L0–L2; zero compile-time `@memberjunction/bizapps-*` imports |

## 2. Multi-Segment Cloud Recording (`MJ: Meeting Recording Segments`)

### Schema & Native Database RLS (SQL Server + PostgreSQL)

`__mj.MeetingRecordingSegment` (`MJ: Meeting Recording Segments`) stores ordered cloud recording segments for each meeting:

- **Ordered segments**: `SegmentIndex` (`>= 1`) with unique constraint `UQ_MeetingRecordingSegment_MeetingID_SegmentIndex`.
- **Idempotent webhooks**: Unique constraint `UQ_MeetingRecordingSegment_EgressID` guarantees duplicate `egress_ended` webhooks never create duplicate segment or `MJ: Files` rows.
- **Modes & lifecycle**: `RecordingMode` (`'Composite'`, `'AudioOnly'`, `'PerTrack'`) and `Status` (`'Recording'`, `'Processing'`, `'Ready'`, `'Failed'`).
- **Native Database RLS**: Enrolled in `SENSITIVE_RLS_ENTITY_NAMES` with `AllowCaching = 0`, read-only permissions for `UI` / `Developer` / `Integration` roles guarded by `UI: Meeting Recording Segments - Readable Rows` (`HostUserID` or unbanned `MeetingParticipant`), and `System`-only writes (`sp_rls_MeetingRecordingSegment` on SQL Server, `pol_rls_meetingrecordingsegment_{select,insert,update,delete}` with `FORCE ROW LEVEL SECURITY` on PostgreSQL).

### Pause / Resume, Audio-Only & E2EE Refusal

- **Pause (`PauseLiveKitRoomRecording`)**: Stops the active egress cleanly while keeping the live room running, transitions the active segment to `Processing` (or `Ready` when output is already present), and broadcasts `RecordingPaused` on `mj.moderation`.
- **Resume (`ResumeLiveKitRoomRecording`)**: Computes `MAX(SegmentIndex) + 1`, starts a fresh LiveKit egress run, persists the next `MeetingRecordingSegment` row, and broadcasts `RecordingResumed` on `mj.moderation`.
- **Audio-Only Mode**: Passing `RecordingMode: 'AudioOnly'` configures LiveKit `RoomCompositeEgress` with `audioOnly: true` and registers output as `audio/mp4`.
- **E2EE Refusal (`E2EE_RECORDING_UNSUPPORTED`)**: Whenever End-to-End Encryption is active on a meeting/room, `LiveKitEgressService` and `RealtimeBridgeResolver` refuse starting or resuming cloud recording with error code `E2EE_RECORDING_UNSUPPORTED` without launching an unreadable server egress.
- **Storage Account Config Check (`RecordingStorageStatus`)**: Inspects `MJ_MEETING_RECORDING_STORAGE_PROVIDER` and verifies an active `MJ: File Storage Accounts` entry backed by a LiveKit-egress-compatible driver (`AWS S3 Storage`, `Google Cloud Storage`, or `Azure Blob Storage`). When unconfigured, `MJLiveKitRoomComponent` surfaces an inline warning banner before hosts attempt to record.

### Idempotent `egress_ended` Webhook Registration

`CreateLiveKitWebhookRouter()` (`ApiRoute('/livekit/webhook')`) verifies raw-body LiveKit webhook signatures and dispatches `egress_ended` events into `RegisterMeetingRecordingFile()`:

1. Looks up `MJ: Meeting Recording Segments` by `EgressID`.
2. If the segment is already `Status = 'Ready'` with `FileID` set, returns the existing `RecordingFileID` and `SegmentID` immediately without creating duplicate rows.
3. On failure (`IsFailed`), transitions the segment to `Status = 'Failed'` with `ErrorMessage`.
4. On completion, creates one `MJ: Files` row (`video/mp4` or `audio/mp4`), links `FileID`, records `DurationSeconds` / `FileSizeBytes` / `MimeType`, and marks `Status = 'Ready'`.

## 3. Synchronized Post-Meeting Replay (`<mj-meeting-replay>`)

Exported from `@memberjunction/ng-livekit-room`, `<mj-meeting-replay>` (`MJMeetingReplayComponent`) provides a strict L2 replay workspace:

- **Access Control**: Calls `GraphQLMeetingClient.MeetingRecordingSegments(meetingId)` and checks host / unbanned-participant membership before fetching signed media URLs, transcripts, chat archives, or saved whiteboards. Unauthorized callers receive an access-denied state and zero media URLs.
- **Multi-Segment Playlist**: Loads `Ready` segments ordered by `SegmentIndex ASC`, renders segment switcher pills with `Video` / `Audio Only` mode badges and durations, auto-advances from Segment `N` to `N + 1` on `ended`, and computes cumulative timeline offsets.
- **Synced Clickable Transcript**: Loads `MJ: Transcript Segments` via `Meeting.TranscriptID`, highlights the active cue during playback, and clicking any timestamp (e.g. `00:42`) seeks directly to the corresponding segment and intra-segment offset.
- **WebVTT Closed Captions**: Toggleable CC track supporting persisted `Meeting.CaptionsFileID` (`.vtt`) with automatic fallback WebVTT generation from loaded transcript cues.
- **Tabbed Companion Drawer**: Searchable **Transcript**, **Chat Archive** (`MJ: Meeting Chat Messages`), and **Saved Whiteboards** (`MJ: Artifacts` with `@Output() OpenWhiteboardRequested`).

## 4. Unified Meet Home Hub & Zero-Compile-Dep BizApps Integration

- **Nav Disambiguation**: The Meet application (`metadata/applications/.meet-application.json`) names its default navigation item **`"Meet Home"`** (routed to `MeetingsResource`), avoiding collision with BizApps Tasks' `"Meetings"` surface.
- **Composable Hub**: `MeetingsResource` composes `<mj-meet-quick-launch-widget>` (with optional AI agent picker), `<mj-meet-schedule-panel>`, `<mj-meet-embed-card>`, and `<mj-meeting-replay>` (`phase === 'replay'`).
- **Runtime BizApps Merge & Deduplication (`meet-home-bizapps-merge.ts`)**:
  - At runtime only, inspects `Metadata.EntityByName('MJ_BizApps_Tasks: Meetings')` with **zero compile-time imports** of any BizApps package.
  - When installed, loads upcoming BizApps meetings via `RunView` (`ResultType: 'simple'`), merges them with Core `MJ: Meetings`, and deduplicates by `CoreMeetingID === coreMeeting.ID` (with `VideoMeetingID` fallback for legacy rows) so no duplicate meeting tiles appear.
  - Exposes 1-click **Open Business Meeting** (via `NavigationService.OpenEntityRecord`) and 1-click **Save to BizApps Meetings** for ad-hoc Core MJ Meet calls.
- **Mobile Responsiveness (`< 768px`)**: Stacked mobile layout and tab bar enforcing `>= 44px` interactive touch targets (`min-height: 44px; min-width: 44px`) with zero horizontal overflow at `390x844`.

## 5. MJ Meet 2.0 Surface Gallery

Real screenshots of the polished MJ Meet 2.0 surfaces (captured with synthetic demo data across Light and Dark themes):

### Meet Home — Today's Agenda & Recent Meeting Memory
![MJ Meet Home](assets/meet-polish/after-meetings-dark.png)

### Pre-Join Green Room — Device Check & AI Co-Host Setup
![MJ Meet Green Room](assets/meet-polish/after-greenroom-dark.png)

### Live Stage (Focus Mode) & Coordinated `People & AI` Drawer
![MJ Meet Live Stage and People & AI Drawer](assets/meet-polish/after-people-drawer-dark.png)

### Expandable Studio Whiteboard — Live AI Context & Artifact Persistence
![MJ Meet Studio Whiteboard](assets/meet-polish/after-whiteboard-light.png)

