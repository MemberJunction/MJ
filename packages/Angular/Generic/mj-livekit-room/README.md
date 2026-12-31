# @memberjunction/ng-mj-livekit-room

The **MemberJunction binding** for the LiveKit room UI. `<mj-livekit-agent-room>` wraps the portable
[`@memberjunction/ng-livekit-room`](../livekit-room) component and connects it to MJ's realtime-bridge
infrastructure: it mints a scoped access token (and optionally starts an **agent room session**) via the
`RealtimeBridge` GraphQL surface, threads MJ user/provider context, and forwards every feature gate.

```
@memberjunction/ng-mj-livekit-room   ← you are here (MJ-aware, app-agnostic)
        ▲ wraps
@memberjunction/ng-livekit-room       (portable UI)
        ▲ calls
RealtimeBridgeResolver (MJServer) ──► @memberjunction/livekit-room-server
```

## Usage

```html
<!-- Start an agent in a room and join it -->
<mj-livekit-agent-room
    [Mode]="'agent'"
    [AgentID]="agentId"
    [AgentName]="'Sage'"
    [Provider]="Provider"
    [ShowAgentState]="true"
    [EnableRecording]="true"
    (SessionStarted)="onSessionStarted($event)"
></mj-livekit-agent-room>

<!-- Or just join an existing room -->
<mj-livekit-agent-room [Mode]="'join'" [RoomName]="'support-42'" [DisplayName]="'Jordan'"></mj-livekit-agent-room>
```

## What it adds over the generic component

- **Token resolution** — calls `GraphQLLiveKitClient.MintClientToken` / `StartAgentRoomSession`; you never
  handle LiveKit credentials in the browser.
- **Agent sessions** — `Mode="agent"` starts the agent's presence in the room via the realtime bridge and
  emits `SessionStarted` with the bridge id.
- **Server-authorized recording & meeting controls** — `EnableRecording` wires the record button to egress mutations, and `LiveKitMeetingControlsComponent` (`<mj-livekit-meeting-controls>`) emits canonical `mj.handRaised` packets, enforces host `SharePolicy` (`Everyone` | `HostOnly`) with a confirmation takeover dialog when replacing an active share, toggles screen-share audio & content hints (`detail` | `motion`), syncs normalized `mj.annotate` vector annotations, and actuates host mute through the server `MuteParticipantHandler` (`RoomServiceClient.mutePublishedTrack`).
- **Multi-provider** — extends `BaseAngularComponent`; pass `[Provider]` to scope to a specific MJ server.
- **Saved layout** — the user's layout of the room is saved per user (see [Saved layout](#saved-layout)).
- **Avatar notices** — when an agent's bot says the agent's avatar can't be shown, the room shows one info notice per
  agent per join, such as "Audio only for Sage: the avatar can't be shown in this meeting". The user can dismiss it; it
  also hides after 10 seconds or when the agent leaves, and doesn't show again in that join. A reconnect is the same
  join; a disconnect or "Try again" starts a new one. `AvatarNoticeLabels` (`AvatarNoticeOverrides` from
  `@memberjunction/ng-realtime-media`) gives a host's own line per reason, shown as written with `{Agent}` for the
  agent's name. A reason it leaves out, or one the room doesn't know, gets the stock line.

## Inputs

`Mode` (`agent` / `join` / `preview`), `AgentID`, `AgentName`, `RoomName`, `DisplayName`, `TurnMode`, `AutoStart`,
`AvatarNoticeLabels`, plus pass-through gates: `Layout`, `Title`, `ShowHeader`, `ShowControlBar`, `ShowChat`,
`ShowParticipantsPanel`, `EnablePinning`, `EnableLayoutSwitcher`, `EnableNoiseFilter` (default `true`),
`EnableBackgroundEffects` (default `true`), `EnableGalleryToolbar` (default `true`), `GalleryPageSize` (`9 | 16 | 25`),
`IsHost`, `PreferredMicrophoneDeviceId`, `PreferredCameraDeviceId`, `PreferredSpeakerDeviceId`, `InitialBackgroundEffect`,
`EnableScreenShareStage` (default `true`), `EnableAnnotations` (default `true`), `InitialSharePolicy` (`'Everyone' | 'HostOnly' | 'Disabled'`),
`ExplorerBaseUrl`, `ExternalInviteUrl`, `RecordingPolicy`, `InitialAllowAnnotations` (default `true`),
`ShowDiagnostics` (default `true`), `EnableShortcuts` (default `true`),
`ShowE2EEBanner` (default `true`), `ShowAgentState`, `ShowPreJoin`, `EnableRecording`, `StartWithMicrophone`,
`StartWithCamera`, `AgentAvatarUrl`, `E2EEPassphrase`, `E2EEWorker`, and the device-control gates.

## Outputs

`SessionStarted`, `Connected`, `StateChanged`, `Disconnected`, `ParticipantJoined`, `ParticipantLeft`, `DataReceived`,
`SharePolicyChanged`, `AllowAnnotationsChanged`, `ErrorOccurred`.

## Pre-Join Green Room (`<mj-meeting-lobby>`)

`MJMeetingLobbyComponent` embeds a live `<mj-camera-check>` hardware preview backed by `MediaPreview`, browser speaker
output selection with WebAudio verification tone playback (`TestSpeakerTone` via `setSinkId`), background effects
(`Off`, `Blur`, `Virtual BG` presets), noise filter toggles, iOS audio unlock prompts, and Screen Wake Lock cleanup.
All Green Room defaults are loaded and saved per user via `UserInfoEngine.Instance` (`mj.meet.greenRoom.defaults.v1`)
with zero browser `localStorage` or `sessionStorage` usage.

## Saved layout

The binding saves the user's room layout in `MJ: User Settings`, per user and for every room: where they moved
participants' tiles, where they put picture-in-picture boxes, and whether they hid their self-view. It loads the layout
when it starts, gives it to the room, and saves each change the room reports, through `MediaLayoutPrefs` from
`@memberjunction/ai-realtime-client/media`. The preview room (`Mode="preview"`) saves under its own keys, so trying it
never changes a meeting's layout.

| Saved | Meetings | Preview room |
|---|---|---|
| Tile moves | `mj.livekit.placement.v1` (`LIVEKIT_PLACEMENT_PREF_KEY`) | `mj.livekit.preview.placement.v1` (`LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY`) |
| Picture-in-picture boxes | `mj.livekit.pip.v1` (`LIVEKIT_PIP_PREF_KEY`) | `mj.livekit.preview.pip.v1` (`LIVEKIT_PREVIEW_PIP_PREF_KEY`) |
| Self-view hidden | `mj.livekit.selfView.hidden.v1` (`LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY`) | `mj.livekit.preview.selfView.hidden.v1` (`LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY`) |

Only a saved `true` hides the self-view; nothing saved, `false` or any other value shows it. Show and Reset layout save
`false`. When saving fails, the change still holds for the session.

## Persistent Chat, Captions & Whiteboard Artifacts

When bound to a `[MeetingID]`, `MJLiveKitRoomComponent` coordinates MemberJunction persistence automatically:

- **Archive Hydration & DM Isolation**: `HydrateChatArchive()` queries `MJ: Meeting Chat Messages` via `RunView` (`ResultType: 'simple'`), delegating sender/recipient DM isolation to database row-level security filters. Outbound public/DM messages, replies, file attachments, emoji reactions, and host `ChatPolicy` changes route through `GraphQLMeetingClient`.
- **Live Captions & WebVTT Sidecars**: `OnCaptionsToggled()` invokes `StartMeetingCaptions` / `StopMeetingCaptions`, tracking linked `TranscriptID` (`MJ: Transcripts`) and `CaptionsFileID` (`MJ: Files` WebVTT sidecar) fields on the meeting.
- **Whiteboard Artifacts**: `OnSaveWhiteboardArtifact()` saves whiteboard JSON snapshots as versioned `MJ: Artifacts` (`Whiteboard` type) and `MJ: Artifact Versions` (`ContentMode: 'Text'`) records.

## Instant Meetings, Pre-JWT Waiting Room, Moderation & Recording Consent

- **Instant Meetings & Ungated Invite Links**: `MJMeetingListComponent` surfaces a **Meet Now** CTA (`CreateInstantMeeting`), while `MJLiveKitRoomComponent` renders **Copy link** / **Invite people** across both `agent` and `join` modes and prefers standalone `/meet/:code` URLs when `JoinCode` is present.
- **Schedule Access & Policy Controls (`MJMeetingScheduleFormComponent`)**: Exposes `AccessPolicy` (`AuthenticatedOnly`, `InvitedOnly`, `Passcode`, `MagicLink`, `Open`), `ScreenSharePolicy` (`Everyone`, `HostOnly`, `Disabled`), `WaitingRoomEnabled`, and `Passcode` configuration when creating or editing meetings.
- **Pre-JWT Waiting Room (`<mj-waiting-room-lobby>`)**: Displays the external guest pre-admission lobby with two-way lobby messaging and polling without mounting `<mj-livekit-room>` or holding a LiveKit JWT until the host admits the entry; hosts and co-hosts also access a live Waiting Room queue inside `MJLiveKitRoomComponent` (`Admit`, `Admit All`, `Deny`, `Ban`).
- **Blocking Recording Consent (`RecordingPolicyService` & `<mj-recording-consent-modal>`)**: Plays a WebAudio notice chime and presents an accessible ARIA consent modal before starting recording or entering `Automatic`-policy recorded meetings.
- **Host/Co-Host Moderation (`<mj-livekit-meeting-controls>`)**: Mounted directly in `MJLiveKitRoomComponent` when `IsHost` / `IsCoHost` and `MeetingID` are present, providing server-backed **Mute All**, **Lock/Unlock Meeting**, per-participant **Mute**, **Ask Unmute** (`mj.moderation`), **Stop Video**, **Co-Host** promotion, and **Remove & Ban** actions.

## In Explorer

`@memberjunction/ng-explorer-core` registers a `LiveKitRoomResource` (`DriverClass = 'LiveKitRoomResource'`)
that hosts this component as a tab — add a nav item with that driver class to surface it in an app.

## License

## Reusable L2 Meeting Widgets & Dashboard Parts

Strict L2 MJ-connected Angular widgets (`mjUILayer: "widgets"`, zero `@angular/router`, zero `@memberjunction/ng-shared`, data access exclusively via `ProviderToUse` / `GraphQLMeetingClient` / `RunView.FromMetadataProvider`):

- **`<mj-meet-schedule-panel>`** (`MJMeetSchedulePanelComponent`): Wraps `<mj-meeting-scheduler-widget>`, persists Core `MJ: Meetings` (preserving optional `SourceEntityID` / `SourceRecordID` provenance), generates RFC-5545 `.ics` invites via `BuildMeetingIcs()`, supports `.ics` download and optional `InviteSender` delivery, and emits cancelable `BeforeSchedule` / `AfterSchedule`.
- **`<mj-meet-embed-card>`** (`MJMeetEmbedCardComponent`): Wraps `<mj-meeting-card-widget>`, loads Core `MJ: Meetings` by `MeetingID` (or accepts preloaded `Meeting`), handles Copy Guest Link and `.ics` download, renders an unattached empty state emitting `AttachMeetingRequested`, and emits `JoinRequested` / `ReplayRequested`.
- **`<mj-meeting-replay>`** (`MJMeetingReplayComponent`): Strict L2 synchronized post-meeting replay workspace featuring multi-segment seamless playlist playback (`SegmentIndex ASC` auto-advance with `Video` / `Audio Only` badges), synced clickable transcript seek (`MJ: Transcript Segments`), WebVTT closed captions toggle (`Meeting.CaptionsFileID` or cue-generated `.vtt`), tabbed companion drawer (**Transcript**, **Chat Archive**, **Saved Whiteboards** with `OpenWhiteboardRequested`), and strict host/unbanned-participant access enforcement.
- **Multi-Segment Live Recording Controls**: `MJLiveKitRoomComponent` supports **Pause / Resume** recording, an **Audio-Only** mode toggle, server-originated `RecordingPaused`/`RecordingResumed` notifications, E2EE refusal messaging (`E2EE_RECORDING_UNSUPPORTED`), and a pre-recording **Storage Account unconfigured** warning banner backed by `GetRecordingStorageStatus()`.
- **`MeetQuickLaunchWidgetComponent`** (`@RegisterClass(BaseDashboardPart, 'MeetQuickLaunchWidget')`): Compiled Home/Dashboard/Tray widget providing 1-click **Meet Now**, **Join by Code**, and **Schedule Meeting** via `BaseDashboardPart.RequestOpenNavItem` and `PartEvent`.
- **`MeetUpcomingMeetingsWidgetComponent`** (`@RegisterClass(BaseDashboardPart, 'MeetUpcomingMeetingsWidget')`): Compiled Home/Dashboard/Tray widget querying live and upcoming `MJ: Meetings` via `RunView` (`ResultType: 'simple'`) and rendering compact `<mj-meeting-card-widget>` cards.
- **`LoadMeetDashboardWidgets()`**: Tree-shaking retention helper for both `BaseDashboardPart` widgets.

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.
