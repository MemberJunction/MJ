# MemberJunction Meet — Architecture, Recording, Replay & Home Hub Guide

MemberJunction Meet (`MJ Meet`) provides native audio/video conferencing, AI agent rooms, multi-segment cloud recording, synchronized post-meeting replay, and a unified **Meet Home** hub across SQL Server and PostgreSQL.

---

## 1. Strict UI Layering (L0 → L1 → L2 → L3)

MJ Meet follows the layered architecture defined in [UI Layering Guide](UI_LAYERING_GUIDE.md), separating pure WebRTC/LiveKit room state from portable Angular UI, MJ-connected room composites, and Explorer navigation:

```mermaid
flowchart TB
    L0["L0: @memberjunction/livekit-room-core (pure TS room controller, .ics, dial-in, sync helpers)"]
    L1["L1: @memberjunction/ng-livekit-room (portable Angular UI, zero MJ providers, zero Router)"]
    L2["L2: @memberjunction/ng-mj-livekit-room (MJ token minting, agent rooms, replay, widgets)"]
    L3["L3: @memberjunction/ng-explorer-core (Meet Home resource, routing, PiP, BizApps merge)"]
    SRV["RealtimeBridgeResolver & LiveKitEgressService (MJServer)"]
    L0 --> L1 --> L2 --> L3
    L2 --> SRV
```

| Layer | Package | Responsibilities | Hard Prohibitions |
|---|---|---|---|
| **L0 Runtime** | [`@memberjunction/livekit-room-core`](../packages/LiveKitRoomCore/README.md) | Pure TypeScript `LiveKitRoomController`, `.ics` RFC-5545 generation (`meeting-ics.ts`), `tel:` dial-in formatting (`meeting-dial-in.ts`), reactions/raise-hand/annotation sync, fake SDK seam for DB-free unit tests | Zero Angular, zero MJ providers |
| **L1 Portable UI** | [`@memberjunction/ng-livekit-room`](../packages/Angular/Generic/livekit-room/README.md) | Framework-portable `<mj-livekit-room>` with grid/spotlight/split/audio-only layouts, A/V/screen controls, data-channel chat, whiteboard sync, PreJoin lobby, noise filter/background effects, E2EE banner | Zero MJ data providers, zero `@angular/router` |
| **L2 MJ Binding** | [`@memberjunction/ng-mj-livekit-room`](../packages/Angular/Generic/mj-livekit-room/README.md) | `<mj-livekit-agent-room>`, `<mj-livekit-meeting-controls>`, `<mj-meeting-replay>`, meetings & widgets modules connected via `GraphQLLiveKitClient` / `GraphQLMeetingClient` | Zero `@angular/router`, zero Explorer imports |
| **L3 Explorer Surface** | [`@memberjunction/ng-explorer-core`](../packages/Angular/Explorer/explorer-core/README.md) | Unified **Meet Home** resource (`MeetingsResource`, default nav item `"Meet Home"`), `LiveKitRoomResource` (deep-link alias), `PublicMeetingGuestComponent`, `MeetFloatingPipComponent`, `NavigationService` routing, and runtime BizApps merge | No domain logic duplicated from L0–L2; zero compile-time `@memberjunction/bizapps-*` imports |

### Minimal Embedding Recipe

```html
<!-- L2: Start an AI agent room and join it via MJ's realtime bridge -->
<mj-livekit-agent-room
    [Mode]="'agent'"
    [AgentID]="agentId"
    [AgentName]="'Sage'"
    [Provider]="Provider"
    [ShowAgentState]="true"
    [EnableRecording]="true"
    (SessionStarted)="onSessionStarted($event)"
></mj-livekit-agent-room>
```

---

## 2. Multi-Segment Cloud Recording (`MJ: Meeting Recording Segments`)

### Schema & Native Database RLS (SQL Server + PostgreSQL)

`__mj.MeetingRecordingSegment` (`MJ: Meeting Recording Segments`) stores ordered cloud recording segments for each meeting:

- **Ordered segments**: `SegmentIndex` (`>= 1`) with unique constraint `UQ_MeetingRecordingSegment_MeetingID_SegmentIndex`.
- **Idempotent webhooks**: Unique constraint `UQ_MeetingRecordingSegment_EgressID` guarantees duplicate `egress_ended` webhooks never create duplicate segment or `MJ: Files` rows.
- **Modes & lifecycle**: `RecordingMode` (`'Composite'`, `'AudioOnly'`, `'PerTrack'`) and `Status` (`'Recording'`, `'Processing'`, `'Ready'`, `'Failed'`).
- **Native Database RLS**: Enrolled in `SENSITIVE_RLS_ENTITY_NAMES` with `AllowCaching = 0`, read-only permissions for `UI` / `Developer` / `Integration` roles guarded by `UI: Meeting Recording Segments - Readable Rows` (`HostUserID` or unbanned `MeetingParticipant`), and `System`-only writes (`sp_rls_MeetingRecordingSegment` on SQL Server, `pol_rls_meetingrecordingsegment_{select,insert,update,delete}` with `FORCE ROW LEVEL SECURITY` on PostgreSQL). See [Native RLS Guide](NATIVE_RLS_GUIDE.md).

### Pause / Resume, Audio-Only & E2EE Refusal

- **Pause (`PauseLiveKitRoomRecording`)**: Stops the active egress cleanly while keeping the live room running, transitions the active segment to `Processing` (or `Ready` when output is already present), and broadcasts `RecordingPaused` on `mj.moderation`.
- **Resume (`ResumeLiveKitRoomRecording`)**: Computes `MAX(SegmentIndex) + 1`, starts a fresh LiveKit egress run, persists the next `MeetingRecordingSegment` row, and broadcasts `RecordingResumed` on `mj.moderation`.
- **Audio-Only Mode**: Passing `RecordingMode: 'AudioOnly'` configures LiveKit `RoomCompositeEgress` with `audioOnly: true` and registers output as `audio/mp4`.
- **E2EE Refusal (`E2EE_RECORDING_UNSUPPORTED`)**: Whenever End-to-End Encryption is active on a meeting/room, `LiveKitEgressService` and `RealtimeBridgeResolver` refuse starting or resuming cloud recording with error code `E2EE_RECORDING_UNSUPPORTED` without launching an unreadable server egress.
- **Storage Account Config Check (`RecordingStorageStatus`)**: Inspects `MJ_MEETING_RECORDING_STORAGE_PROVIDER` and verifies an active `MJ: File Storage Accounts` entry backed by a LiveKit-egress-compatible driver (`AWS S3 Storage`, `Google Cloud Storage`, or `Azure Blob Storage`). When unconfigured, `MJLiveKitRoomComponent` surfaces an inline warning banner before hosts attempt to record.

### Idempotent `egress_ended` Webhook Registration

```mermaid
sequenceDiagram
    participant LK as LiveKit Server
    participant WH as CreateLiveKitWebhookRouter (ApiRoute '/livekit/webhook')
    participant DB as MJ: Meeting Recording Segments
    participant FS as MJ: Files

    LK->>WH: POST egress_ended (signed raw body)
    WH->>WH: Verify webhook signature
    WH->>DB: Lookup by EgressID
    alt Already Ready with FileID
        DB-->>WH: Return existing SegmentID & RecordingFileID (no-op)
    else IsFailed
        WH->>DB: Update Status = 'Failed', ErrorMessage
    else Completed
        WH->>FS: Create 1 MJ: Files row (video/mp4 or audio/mp4)
        WH->>DB: Link FileID, DurationSeconds, FileSizeBytes, MimeType, Status = 'Ready'
    end
```

---

## 3. Synchronized Post-Meeting Replay (`<mj-meeting-replay>`)

Exported from `@memberjunction/ng-mj-livekit-room`, `<mj-meeting-replay>` (`MJMeetingReplayComponent`) provides a strict L2 replay workspace:

- **Access Control**: Calls `GraphQLMeetingClient.MeetingRecordingSegments(meetingId)` and checks host / unbanned-participant membership before fetching signed media URLs, transcripts, chat archives, or saved whiteboards. Unauthorized callers receive an access-denied state and zero media URLs.
- **Multi-Segment Playlist**: Loads `Ready` segments ordered by `SegmentIndex ASC`, renders segment switcher pills with `Video` / `Audio Only` mode badges and durations, auto-advances from Segment `N` to `N + 1` on `ended`, and computes cumulative timeline offsets.
- **Synced Clickable Transcript**: Loads `MJ: Transcript Segments` via `Meeting.TranscriptID`, highlights the active cue during playback, and clicking any timestamp (e.g. `00:42`) seeks directly to the corresponding segment and intra-segment offset.
- **WebVTT Closed Captions**: Toggleable CC track supporting persisted `Meeting.CaptionsFileID` (`.vtt`) with automatic fallback WebVTT generation from loaded transcript cues.
- **Tabbed Companion Drawer**: Searchable **Transcript**, **Chat Archive** (`MJ: Meeting Chat Messages`), and **Saved Whiteboards** (`MJ: Artifacts` with `@Output() OpenWhiteboardRequested`).

---

## 4. Unified Meet Home Hub & Zero-Compile-Dep BizApps Integration

- **Nav Disambiguation**: The Meet application (`metadata/applications/.meet-application.json`) names its default navigation item **`"Meet Home"`** (routed to `MeetingsResource`), avoiding collision with BizApps Tasks' `"Meetings"` surface.
- **Composable Hub**: `MeetingsResource` composes the quick-launch widget (with optional AI agent picker), schedule panel, embed card, and `<mj-meeting-replay>` (`phase === 'replay'`).
- **Runtime BizApps Merge & Deduplication (`meet-home-bizapps-merge.ts`)**:
  - At runtime only, inspects `Metadata.EntityByName('MJ_BizApps_Tasks: Meetings')` with **zero compile-time imports** of any BizApps package.
  - When installed, loads upcoming BizApps meetings via `RunView` (`ResultType: 'simple'`), merges them with Core `MJ: Meetings`, and deduplicates by `CoreMeetingID === coreMeeting.ID` (with `VideoMeetingID` fallback for legacy rows) so no duplicate meeting tiles appear.
  - Exposes 1-click **Open Business Meeting** (via `NavigationService.OpenEntityRecord`) and 1-click **Save to BizApps Meetings** for ad-hoc Core MJ Meet calls.
- **Mobile Responsiveness (`< 768px`)**: Stacked mobile layout and tab bar enforcing `>= 44px` interactive touch targets (`min-height: 44px; min-width: 44px`) with zero horizontal overflow at `390x844`.

---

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

---

## Related Guides & Package References

- [UI Layering Guide](UI_LAYERING_GUIDE.md) — L0 → L1 → L2 → L3 dependency boundaries enforced across Meet
- [Realtime Bridges Guide](REALTIME_BRIDGES_GUIDE.md) — Server bridge routing for AI agent room sessions
- [Realtime Co-Agents Guide](REALTIME_CO_AGENTS_GUIDE.md) — Multi-participant AI agent behavior inside live rooms
- [Realtime Session Capture Guide](REALTIME_SESSION_CAPTURE_GUIDE.md) — Recording, transcripts, and session artifacts
- [Notetaker and Transcript Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md) — `MJ: Transcript Segments` backing synchronized replay
- [Native RLS Guide](NATIVE_RLS_GUIDE.md) — Database-enforced row security for `MJ: Meeting Recording Segments`
- [Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — `NavigationService` deep-linking for `MeetingsResource`
- [`packages/LiveKitRoomCore/README.md`](../packages/LiveKitRoomCore/README.md) — Pure-TS `LiveKitRoomController` and event model
- [`packages/Angular/Generic/livekit-room/README.md`](../packages/Angular/Generic/livekit-room/README.md) — Portable `<mj-livekit-room>` Angular component
- [`packages/Angular/Generic/mj-livekit-room/README.md`](../packages/Angular/Generic/mj-livekit-room/README.md) — MJ-bound `<mj-livekit-agent-room>`, meeting controls, and replay
- [`packages/Angular/Generic/whiteboard/README.md`](../packages/Angular/Generic/whiteboard/README.md) — Collaborative whiteboard synced over the LiveKit data channel
