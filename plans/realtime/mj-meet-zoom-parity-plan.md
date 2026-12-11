# MJ Meet: World-Class Regular Zoom Meetings Replacement — Master Architecture & SWF Plan

**Status:** Architectural & SWF Implementation Plan (PR [`#7041`](https://github.com/MemberJunction/MJ/pull/7041))  
**Date / Baseline:** Audited 2026-12-10 against `origin/next` (`dea38d449a`)  
**Target Product Scope:** Regular 1:1, internal team, and external-guest **interactive meetings (2–50 participants + AI Co-Agents / Notetaker)**  
**Explicit Non-Goal:** **Webinars / Broadcasts** (100+ view-only attendees, moderated Q&A stage, registration landing funnels) are out of scope.  
**Companion Phase 0 Spec:** [`livekit-capability-adoption.md`](livekit-capability-adoption.md) (verified LiveKit wire protocol, SDK seam, webhook, recording & multi-instance defect spec)  
**Related Guides & Plans:** [`livekit-recording-governance.md`](livekit-recording-governance.md) · [`realtime-session-lifecycle-and-followups.md`](realtime-session-lifecycle-and-followups.md) · [`../../guides/UI_LAYERING_GUIDE.md`](../../guides/UI_LAYERING_GUIDE.md) · [`../../guides/NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md`](../../guides/NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md) · [`../../guides/MAGIC_LINK_GUIDE.md`](../../guides/MAGIC_LINK_GUIDE.md) · [`../../guides/FIELD_LEVEL_SECURITY_GUIDE.md`](../../guides/FIELD_LEVEL_SECURITY_GUIDE.md)

---

## 1. Executive Summary & Zoom Parity Scorecard

MemberJunction already owns a surprisingly deep realtime media and AI stack — `livekit-client` `2.19.2`, `livekit-server-sdk` `2.15.4`, `@livekit/rtc-node` `0.13.29`, reusable media UI primitives (`@memberjunction/ng-realtime-media`), meeting persistence (`MJ: Meetings`, `MJ: Meeting Participants`), Egress-to-Storage (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`), SIP phone dial-in (`LiveKitSipExtension`, `MeetingDialInService`), external provider abstractions (`@memberjunction/meeting-providers`), normalized `MJ: Transcripts`, and newly shipped **Live Call Agent / Notetaker Studio** intelligence.

Yet today, **MJ Meet cannot replace Zoom Meetings for everyday internal calls or client/partner meetings**. Our codebase audit revealed three root causes:

1. **Fragmented UX & broken half-wired LiveKit primitives:** Meet ships as two split experiences (`MeetingsResource` vs. `LiveKitRoomResource`). `MeetingsResource` opens `mj-meeting-lobby` — which renders a **fake camera placeholder (`Camera is enabled` text box)** instead of `<mj-camera-check>` — and joins in `Mode="join"`, omitting whiteboard, recording, noise filter, background effects, copy-link, and agent management. Meanwhile `LiveKitRoomResource` forces users to pick an AI agent before starting a room, and half of LiveKit's messaging/controls (`__mj_mute:`, `lk-agent-state`, bot `DataReceived`, untopicked `publishData`, cross-host `StopLiveKitAgentRoomSession`, `egress_ended` async registration) are broken or unwired.
2. **External guests & Calendar/BizApps cannot use MJ Meet:** `MeetingResolver` refuses all scope-limited principals (`@RefuseScopeLimitedPrincipals()`), `RoomAuthorizationService` requires an authenticated `MJ: Users` participant row, there is no unauthenticated `/meet/:code` or Waiting Room admit/deny gate, no `.ics` invite generation, and **`MJ: Meeting Providers` has Zoom/Teams/Google Meet but zero `MJMeetProvider`** — preventing `bizapps-tasks` or Chief of Staff workflows from creating MJ Meet links natively.
3. **Missing daily-driver meeting ergonomics & reliability guards:** `DEFAULT_SPEECH_ROOM_OPTIONS` omits `adaptiveStream`, `dynacast`, video `simulcast`, and `screenShareEncoding`; screen sharing omits system/tab audio (`Track.Source.ScreenShareAudio`) and screen annotations; Gallery View lacks pagination, speaker-first sorting, hide-non-video, and host spotlight; navigating to another MJ Explorer tab closes or strands the call without a floating Picture-in-Picture mini-window; and rooms have no live captions, reaction bursts, raise-hand queue, persistent file/DM chat, or host mute/lock/ban moderation.

### Scope Tiering for Approval

- **Tier 1 — Daily-Driver Zoom Replacement (`Phases 0–4`):** Everything required for Blue Cypress / MJ teams to uninstall Zoom for internal 1:1s, standups, client demos, partner meetings, cloud recording playback, and Calendar/BizApps scheduling.
- **Tier 2 — World-Class AI Superpowers & Optional Extensions (`Phase 5`):** Native Live Call Agent / Notetaker Studio bridge inside Meet rooms (zero brittle desktop audio loopback taps), "Catch me up" for late joiners, 3+-agent echo damping, live polls, breakout rooms, Contact Center audio-only egress/supervisor barge, and browser client-tool RPC inside multi-human rooms.

### Parity Scorecard Across All 9 Dimensions

| # | Dimension | Current Reality on `next` | Target State | Tier | Phase |
|---|---|---|---|---|---|
| 1 | **LiveKit Wire & Multi-Instance Core** | Unwired `DataReceived`, untopicked bot data, no-op `__mj_mute:`, no webhook outside SIP, async egress miss, per-process SIP/stop state | Canonical `lk.*`/`mj.*` streams & attributes, `ApiRoute('/livekit/webhook')`, `egress_ended` retry, cross-host removal & cluster SIP claim | Tier 1 | **Phase 0** |
| 2 | **Pre-Join, Guest Join & Waiting Room** | Fake `mj-meeting-lobby`, no device memory, `ScopeLimited` blocked, no `/meet/:code`, no Waiting Room, no `.ics` or `MJMeetProvider` | Unified `<mj-camera-check>` + speaker test + `UserInfoEngine` prefs; anonymous `MagicLink` `/meet/:code`; pre-JWT Waiting Room; `.ics` + `MJMeetProvider` | Tier 1 | **Phase 1 & 3** |
| 3 | **A/V Quality & Reliability** | Audio-only presets; no simulcast/dynacast/adaptiveStream; noise filter off; no Bluetooth hot-swap recovery or WebRTC stats drawer | Adaptive 720p simulcast + dynacast; Krisp/RNNoise fallback; auto-reconnect + BT hot-swap recovery; RTT/loss HUD + "speaking while muted" alert | Tier 1 | **Phase 1** |
| 4 | **Layouts & Explorer Floating PiP** | Unpaginated CSS grid, local pin only; leaving Meet tab tears down or hides UI; in-stage PiP only | 9/16/25 paginated Gallery, speaker-first p1, hide non-video, host spotlight, keyboard shortcuts, **L3 Explorer floating PiP + Document PiP** | Tier 1 | **Phase 1** |
| 5 | **Screen Share & Live Annotations** | `IncludeAudio: false`; no content hints, zoom/fit, host share policy, or live drawing overlay | Tab/system audio (`ScreenShareAudio`), text-vs-motion hints, zoom/fit, host share policy/takeover, **vector SVG Annotations & Laser Pointer** (`mj.annotate`) | Tier 1 | **Phase 2** |
| 6 | **Chat, Reactions, Captions & Whiteboard** | Plain ephemeral `lk-chat`; no DMs/replies/files; no reactions/raise-hand UI; 15 KiB whiteboard cliff; no room captions or agent-less transcripts | Persistent `MeetingChatMessage` (Everyone/DMs/replies/reactions/MJ Storage files); FIFO Raise-Hand + floating emoji; `lk.transcription` + `MJ: Transcripts`; chunk-free whiteboard + Save Artifact | Tier 1 | **Phase 2** |
| 7 | **Host, Co-Host & Security Controls** | Only `StartMeeting`/`EndMeeting` host check; no mute/request-unmute/stop-video/kick/ban/lock/co-host/passcode; no recording consent modal | Full moderation suite via LiveKit `RoomServiceClient`, targeted "Request Unmute", Kick+Ban, Lock Meeting, Passcode rate-limiter, consent modal + audio chime | Tier 1 | **Phase 3** |
| 8 | **Cloud Recording & Replay Hub** | Stop-time-only egress registration (`fileResults` race); no pause/resume or audio-only option; split History dashboards | `egress_ended` webhook guaranteed registration, Pause/Resume (`MeetingRecordingSegment`), Composite/Audio-only, unified Meet Hub with synced Video+VTT+Chat replay | Tier 1 | **Phase 4** |
| 9 | **Native AI Companion & Extensions** | Live Call Agent & Notetaker Studio capture via browser audio tap (`NotetakerStudio`); 3+ agent echo spiral; no Breakout Rooms or Polls | Native zero-tap Meet → Notetaker/Live Call Agent bridge, 1-click "Add Notetaker", Catch Me Up, 3+ agent echo damper, Polls, Breakout Rooms, Contact Center barge & RPC Client Tools | Tier 2 | **Phase 5** |

---

## 2. Verified Current-State Reality Audit (`next` @ `dea38d449a`)

Every file path and symbol below was directly inspected in the repository at the `origin/next` merge commit.

### 2.1 Dependency Inventory (Verified in `package.json` vs `pnpm-lock.yaml`)

| Package | Resolved Lockfile Version | Package Minimums Need Alignment? | Key Capabilities Verified Available |
|---|---|---|---|
| `livekit-client` | `2.19.2` | Yes (`^2.7.4` in `LiveKitRoomCore`, `ng-livekit-room`, `ng-mj-livekit-room`, `MJExplorer`) | Simulcast, dynacast, `adaptiveStream`, RPC v2, `sendText`/`streamText`, `sendFile`, `DocumentPiP` interop |
| `livekit-server-sdk` | `2.15.4` | Yes (`^2.9.7` in `LiveKitRoomServer`) | `RoomServiceClient` (`mutePublishedTrack`, `updateParticipant`, `updateSubscriptions`, `removeParticipant`), `EgressClient`, `WebhookReceiver` |
| `@livekit/rtc-node` | `0.13.29` | Match `^0.13.29` (`AI/RealtimeBridge/Providers/LiveKitNative`) | Verify RPC v1 vs v2, text/byte streams, `setAttributes` in **Slice P0-A** live spike |
| `@livekit/krisp-noise-filter` | `0.4.3` | Keep aligned (optional/cloud-gated behavior documented in §5) | Enhanced Krisp noise filter for LiveKit Cloud |
| `@livekit/track-processors` | `0.7.2` | Keep aligned | `BackgroundBlur`, `VirtualBackground` pipeline |

### 2.2 What Already Works Well (Do Not Rebuild)

- **Meeting Data Model & Server CRUD (`V202610032200`, `V202606261623`):**
  - Core entities `MJ: Meetings` and `MJ: Meeting Participants` exist (`packages/MJServer/src/resolvers/MeetingResolver.ts`, `meetings/meetingQueries.ts`, `meetings/meetingMutations.ts`, `meetings/meetingHelpers.ts`, `meetings/meetingTypes.ts`) along with client helper `GraphQLMeetingClient` (`@memberjunction/graphql-dataprovider`).
  - `MeetingDialInService` (`packages/LiveKitRoomServer/src/meeting-dial-in-service.ts`) generates 6-digit CSPRNG PINs (`RoomName` routing, dual IP + CallerNumber rate limiter).
  - `LiveKitSipTelephonyService` & `LiveKitSipExtension` (`packages/TelephonyAdapters/src/`) handle inbound/outbound SIP trunks and transfers.
- **Storage-Backed Recording Infrastructure (`#7091`):**
  - `packages/MJServer/src/resolvers/meetingRecordingStorage.ts` (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`) resolves S3/GCS/Azure storage accounts from `FileStorageEngine` and passes structured egress sinks + `driver.GetStorageKey(...)`.
  - `packages/MJServer/src/resolvers/meetingRecordingRegistration.ts` (`RegisterMeetingRecordingFile`) registers `MJ: Files` and stamps `Conversation.RecordingFileID` + `EgressID`.
  - `ExecuteStartMeeting` (`packages/MJServer/src/resolvers/meetings/meetingMutations.ts`) already initiates automatic recording when `RecordingPolicy === 'Automatic'`.
- **Canonical Transcript & Notetaker Substrate (`V202612040600`):**
  - `MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments` (with `StartMs`, `EndMs`, `AudioChannel`, `SpeakerKey`, `SpeakerLabel`, `SpeakerUserID`, `SpeakerEntityID`, `SpeakerRecordID`, `WordsJSON`, `IsFinal`, `VisibilityScope` RLS), plus `MJ: Notetaker Sessions`, `MJ: Notetaker Notes`, and `MJ: Notetaker Templates` already exist in SQL Server & PostgreSQL!
  - **Live Call Agent (`#7477`–`#7491`) & Web Notetaker Studio (`#7400`):** `packages/AI/Agents/src/notetaker/notetaker-live-agent-cards.ts`, `notetaker-live-transcript-fastpath.ts`, Explorer's `NotetakerStudioComponent`, `NotetakerLiveAgentRailComponent`, `NotetakerActiveSessionService` (`packages/Angular/Explorer/base-application/src/lib/notetaker-active-session.service.ts`), and global header `<mj-notetaker-recording-pill>` (`packages/Angular/Explorer/explorer-core/src/lib/shell/components/header/notetaker-recording-pill.component.ts`).
- **L0/L1 Reusable Media Primitives (`@memberjunction/ai-realtime-client/media`, `@memberjunction/ng-realtime-media`):**
  - `MediaStageComponent` (spotlight, draggable/resizable in-stage PiP, draggable split-view), `CameraCheckComponent` (live webcam preview + live mic audio meter + mic/camera pickers), `MediaControlsComponent`, `MediaTileComponent`, `SharePreviewComponent`, `SharePanelDirective` (`Element`/`Region` panel capture), and `MediaLayoutPrefs` (persisting via `UserInfoEngine`).
  - **Already-present AI Vision & Avatar Attributes:** `@memberjunction/ai` (`packages/AI/Core/src/generic/realtimeAgentVision.ts`, `realtimeAgentAvatar.ts`) already defines `mj.agentCanSee`, `mj.agentWatches`, and `mj.agentAvatar` handled server-side by `LiveKitParticipantService`.
- **External Guest Resource-Share Precedent (`MagicLinkService` + `/guest/artifact`):**
  - `packages/MJServer/src/auth/magicLink/MagicLinkService.ts` exposes `CreateResourceShareInvite` (`Kind: 'resource-share'`, `IdentityMode: 'anonymous'`).
  - `packages/MJServer/src/operations/ArtifactGuestShareServerOperations.ts` (`ResolveGuestArtifactSnapshotForSession`) demonstrates fail-closed scope-limited anonymous JWT validation, invite creator active-user verification, per-IP/invite rate limiting, and zero leakage outside the pinned resource.
  - `packages/Angular/Explorer/explorer-app/src/lib/standalone-routes.ts` (`STANDALONE_ROUTE_PATHS`) and `packages/Angular/Explorer/explorer-core/src/app-routing.module.ts` (`PublicArtifactGuestComponent`) prove unauthenticated Explorer standalone routes work cleanly without bypassing `AuthGuard` for the main shell.
- **External Meeting Provider Registry (`#7504`, `@memberjunction/meeting-providers`):**
  - `packages/MeetingProviders/` (`MeetingProviderEngine`, `BaseMeetingProvider`, `BaseTranscriptSource`) integrates with `bizapps-tasks` (`MeetingEntityServer.ts` + `CalendarEventLinks`) for Zoom/Teams/Google Meet.

### 2.3 Confirmed Gaps & Broken Wiring Blocking Zoom Replacement

1. **Split Meet UI & Fake Pre-Join Lobby:**
   - `metadata/applications/.meet-application.json` registers **two disconnected room entries**: `MeetingsResource` (`Meetings`, default) and `LiveKitRoomResource` (`Live Room`).
   - `MeetingsResource` (`packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/meetings-resource.component.ts`) mounts `mj-meeting-lobby` (`packages/Angular/Generic/mj-livekit-room/src/lib/meetings/meeting-lobby.component.ts`), which renders a **static HTML box saying `"Camera is enabled"`** instead of live `<mj-camera-check>` video or audio meter, has zero camera/mic/speaker device selection, and does not read/write `UserInfoEngine` preferences.
   - Then `MeetingsResource` mounts `<mj-livekit-agent-room Mode="join">`, where `@if (Mode === 'agent' && ...)` hides in-room agent management (`packages/Angular/Generic/mj-livekit-room/src/lib/mj-livekit-room.component.ts`), and `MeetingsResource` omits `[ShowWhiteboard]`, `[EnableRecording]`, `[EnableNoiseFilter]`, `[EnableBackgroundEffects]`, `[EnablePinning]`, and `[EnableScreenShareControl]` config continuity.
   - `LiveKitRoomResource` forces choosing an AI agent before starting a room — impossible to start a 1-click instant human Zoom meeting without an agent.
   - `LiveKitPreJoinComponent` (`packages/Angular/Generic/livekit-room/src/lib/components/livekit-prejoin.component.ts`) is `@deprecated` and lacks speaker output selection/test tone, noise/background toggles, and `UserInfoEngine` persistence.
2. **Protocol, Webhook & Multi-Instance Defects (verified still open on `next`):**
   - Full line-by-line inventory in [`livekit-capability-adoption.md` §3](livekit-capability-adoption.md#3-what-we-found) (`F1`–`F24`): bot ignores `DataReceived`; bot publishes untopicked packets dropped by browser; `__mj_mute:` noop; `IngestHandRaise` unwired; `PostToChat` logs only; `lk-agent-state` never sent; whiteboard 15 KiB packet limit with no late-join snapshot; `packages/AI/Agents/src/realtime/bridge-room-transcript-sink.ts` lacks `UtteranceStartMs`/`EndMs` and human `UserID`; `ReplacesPrevious`/`IsThought` still ignored in `ai-bridge-engine.ts`; webhook exists only inside `LiveKitSipExtension` (`POST <rootPath>/webhook` for SIP); `RegisterMeetingRecordingFile` runs only at `StopLiveKitRecording` (missing async `egress_ended` retry); `docker/livekit/` ships bare `livekit-server` without Redis/Egress/`webhook:`; `StopLiveKitAgentRoomSession` skips `AuthorizeRoomAccess` on cross-host calls and leaves remote bot alive; `LiveKitSipTelephonyService.claimRoom` uses an in-memory `Set`; `GetLiveKitRoomTurnState` reads per-process memory.
   - **Audit Corrections Applied vs. Original Nov 29 `#7041`:**
     - `#7091` already shipped `MJ_MEETING_RECORDING_STORAGE_PROVIDER` and `Automatic` recording trigger inside `ExecuteStartMeeting` — `egress_ended` retry & multi-segment/governance remain open.
     - `LiveKitTokenService.buildGrant()` (`packages/LiveKitRoomServer/src/livekit-token-service.ts`) intentionally omits `canUpdateOwnMetadata` (even on `MintBotToken`) and uses `RoomServiceClient.updateParticipant` for `mj.agentAvatar`; any self-published `lk.agent.state` requires either bot-only `canUpdateOwnMetadata` or verified server attribute cadence.
     - `LiveKitWorkerRoomClient` (`packages/AI/RealtimeBridge/Providers/LiveKitNative/src/livekit-worker-room-client.ts`) runs the native room inside a worker thread when `MJ_LIVEKIT_WORKER_MEDIA=on` (`media-worker-types.ts`), so every new seam primitive (RPC, text/byte streams, `setAttributes`, `DataReceived`) MUST extend the worker IPC union cleanly.
3. **A/V Defaults & Hardware Reliability Gaps:**
   - `DEFAULT_SPEECH_ROOM_OPTIONS` (`packages/LiveKitRoomCore/src/livekit-room-controller.ts`) omits `adaptiveStream: true`, `dynacast: true`, video `simulcast: true`, `videoCaptureDefaults`, and `screenShareEncoding`.
   - `LiveKitScreenShare` (`packages/LiveKitRoomCore/src/livekit-screen-share.ts`) calls `RequestDisplayCapture` with `IncludeAudio` defaulting to `false`, never sets `mediaStreamTrack.contentHint`, and has no zoom/pan or annotation layer.
   - Zero handling of `navigator.mediaDevices.ondevicechange` mid-call Bluetooth headset disconnects or WebRTC `getStats()` connection diagnostics.
4. **External Guest, Waiting Room, Moderation & Interop Gaps:**
   - `MeetingResolver` (`packages/MJServer/src/resolvers/MeetingResolver.ts`) blocks all scope-limited principals at class level; `RoomAuthorizationService` Rule 1 rejects anyone without an internal `MJ: Users` participant/host row.
   - No shareable short link `/meet/:code`, no passcode enforcement, no pre-JWT Waiting Room (`WaitingRoomEntry`), no host controls (Mute/Mute All, Request Unmute, Stop Video, Lock, Kick/Ban, Co-Host promotion, Share/Chat policy), no recording consent modal/audio cue.
   - No `.ics` generation or `CalendarEventLinks` sync on `MJ: Meetings`, and no `MJMeetProvider` in `packages/MeetingProviders/src/providers/`.
5. **AI & Recording Replay Silos:**
   - Live Call Agent & Notetaker Studio only attach to MJ Meet rooms via fragile local browser screen/tab capture (`NotetakerStudioComponent`) instead of subscribing natively to the room's attributed transcript stream.
   - No unified post-meeting workspace synchronizing `MJStorageMediaPlayerComponent` (`@memberjunction/ng-media-player`), clickable `MJ: Transcript Segments`, `.vtt` captions, saved whiteboards, chat logs, and Notetaker Doc artifacts in one place.

---

## 3. End-to-End Architecture & Layering Blueprint

### 3.1 UI Layering Compliance (`L0 → L1 → L2 → L3`)

Per [`guides/UI_LAYERING_GUIDE.md`](../../guides/UI_LAYERING_GUIDE.md), all new UI and controller logic obeys strict dependency boundaries:

| Layer | Packages | Strict Rules & Responsibilities |
|---|---|---|
| **L0: Pure Logic & Transport** | `@memberjunction/livekit-room-core`<br>`@memberjunction/ai-realtime-client/media`<br>`@memberjunction/ai-bridge-livekit` | Zero Angular, zero `@angular/router`, zero MJ entity/GraphQL imports. Owns `LiveKitRoomController`, `mj.*` naming registry, adaptive `RoomOptions` presets, `getStats()` diagnostics reader, chunked `TextStream`/`ByteStream` helpers, normalized SVG annotation geometry (`0..1`), paginated/speaker-first tile sorting, `RaiseHand` queue state, WebAudio mute-speech RMS monitor & test tone generator, and keyboard shortcut bindings map. |
| **L1: Generic Room Widgets** | `@memberjunction/ng-realtime-media`<br>`@memberjunction/ng-livekit-room` | Angular UI only — NO `@memberjunction/core`, NO `@memberjunction/ng-shared`, NO `@angular/router`. Communicates strictly via `@Input()` state and cancelable `Before*` / `After*` `@Output()` events. Owns: `<mj-camera-check>` (extended with speaker picker + test tone + blur/noise toggles + display name), `<mj-media-stage>` (with paginated Gallery 9/16/25, Hide Non-Video, Host Spotlight banner, SVG Annotation Canvas overlay, floating Emoji burst overlay), `<mj-livekit-chat-panel>` (Everyone/DMs/replies/reactions/attachment drop), `<mj-livekit-participants-panel>` (Waiting Room queue, ordered Raised Hands, Host Moderation menu), `<mj-livekit-captions-panel>` (live captions + searchable transcript), `<mj-livekit-diagnostics-drawer>`, and Recording Consent Modal + Chime. |
| **L2: MJ-Bound Composites** | `@memberjunction/ng-mj-livekit-room`<br>`@memberjunction/ng-conversations` | Connects L1 widgets to MJ GraphQL (`GraphQLMeetingClient`, `GraphQLLiveKitClient`), `UserInfoEngine` preferences (`SelectedMic`, `SelectedCam`, `SelectedSpeaker`, `NoiseSuppression`, `BgEffect`, `CaptionsOn`, `HideSelfView`), `FileStorageEngine` chat attachments, `MJ: Transcripts`, and Notetaker/Live Call Agent Cards Rail (`mj-notetaker-live-agent-rail`). All data methods accept `[Provider]="ProviderToUse"` (`Metadata`/`RunView` isolation). **Unifies `mj-meeting-lobby` to wrap `<mj-camera-check>` + real `MediaPreview`**, eliminating the fake placeholder completely. |
| **L3: Explorer Surface & Shell** | `@memberjunction/ng-explorer-core`<br>`@memberjunction/ng-explorer-app`<br>`metadata/applications/.meet-application.json` | Owns routes, `NavigationService`, and Explorer chrome. **1)** Consolidates Meet landing into a unified `MeetHomeResource` (evolved `MeetingsResource`: Meet Now, Join by Code, Schedule, Upcoming, Replay/Recordings Hub, with optional AI Co-Agent drawer). **2)** Mounts unauthenticated standalone routes `/meet/:code` and `/guest/meet` (`STANDALONE_ROUTE_PATHS`) outside `AuthGuard`. **3)** Provides **`MeetActiveSessionService` + global floating PiP overlay `<mj-meet-floating-pip>`** in `shell.component.html` (alongside `<mj-notetaker-recording-pill>`) + optional Chrome/Edge Document PiP window so active calls stay visible and interactive while browsing CRM, Data Explorer, or Tasks! |

### 3.2 Canonical LiveKit Protocol & Naming Contract

All wire names live in a single shared registry in `@memberjunction/livekit-room-core` and `@memberjunction/ai-bridge-livekit` (enforced equal by a unit parity test). Legacy `lk-*` topics (`lk-chat`, `lk-whiteboard`, `lk-agent-state`) remain readable for one minor release before deprecation removal.

| Channel Mechanism | Wire Name / Attribute | Producer → Consumer | Purpose & E2EE Behavior |
|---|---|---|---|
| **LiveKit Standard Text Stream** | `lk.transcription` | Server Bot / Transcript Relay → Browsers | Real-time captions (`lk.segment_id`, `lk.transcribed_track_id`, `lk.transcription_final`). **Disabled in E2EE** with explicit disclosure banner. |
| **LiveKit Standard Attr** | `lk.agent.state` | AI Bot / Server → Browsers | `initializing` \| `listening` \| `thinking` \| `speaking` (state lives on participant so late joiners see it immediately). |
| **MJ Text Stream** | `mj.chat` | Any Participant / Bot ↔ Room | JSON envelope `{ id, scope: 'everyone' \| 'dm', toIdentity?, replyToId?, text, fileRefs?, reaction? }`. Persistent mirror saved to `MeetingChatMessage`. Works in E2EE (data channel encrypted if room E2EE enabled). |
| **MJ Text Stream** | `mj.whiteboard` | Browser / Bot ↔ Room | Unbounded whiteboard state & snapshot sync; host/first peer responds to `mj.whiteboard.syncReq` on late join. |
| **MJ Text Stream / Data** | `mj.annotate` | Screen-Sharing Peer / Allowed Annotator ↔ Room | Normalized SVG stroke/laser events `{ id, op: 'add'\|'update'\|'clear'\|'laser', kind, color, pts: [x,y][], expiresAt? }` anchored to active share track SID. |
| **MJ Data Packet (Unreliable/Reliable)** | `mj.reaction` | Any Participant → Room | Ephemeral `{ emoji, id, sentAt }` floating reactions burst (rate-limited client & UI). |
| **MJ Text Stream** | `mj.tools.declare` | Browser (single-human or `RoomSafe`) → Bot | Declares local client tools exceeding 15 KiB RPC limit. |
| **LiveKit RPC** | `mj.tool.invoke` | Bot → Owning Browser | Invokes client tool with payload-over-text-stream spill > 15 KiB (`RoomCall` wrapper). |
| **Participant Attributes** | `mj.handRaised` | Server (`updateParticipant`) → Room | Empty or ISO timestamp string (`2026-12-10T21:15:02.123Z`) enabling exact FIFO Raise-Hand Queue ordering even on late join. |
| **Participant Attributes** | `mj.coHost`, `mj.agentCanSee`, `mj.agentWatches`, `mj.agentAvatar` | Server (`updateParticipant`) → Room | Authoritative co-host badge & AI vision/avatar status (`agent*` already in `@memberjunction/ai`). |
| **Participant Attribute** | `mj.turn` | Bot / Server → Browser | Compact multi-agent floor snapshot replacing the 1s `GetLiveKitRoomTurnState` GraphQL poller. |
| **Room Metadata / Attr** | `mj.roomState` (or Room metadata JSON) | Server (`RoomServiceClient.updateRoomMetadata`) → Room | `{ recording: boolean, recordingKind?, lockState: boolean, sharePolicy: 'everyone'\|'hostOnly', chatPolicy: 'everyone'\|'hostOnly'\|'disabled', spotlightIdentities: string[], waitingCount: number }` so every late joiner converges immediately. |
| **Byte Stream** | `mj.vision.attachment` | Participant → AI Agent | Ephemeral image/screenshot drop directly to multimodal model vision input (size-capped in `mj.config.cjs`). Persistent files upload via `MJ: Files`. |

### 3.3 External Guest Join, Pre-JWT Waiting Room & RLS Security Model

Zoom's killer external experience is: *click link → test mic/cam → type name → knock in waiting room → get admitted → zero corporate data exposure*. In MemberJunction, **an un-admitted guest must NEVER possess a LiveKit `roomJoin` JWT for the live room**, and an **admitted guest must NEVER pass `IsScopeLimitedPrincipal()` guards on internal GraphQL resolvers**.

```mermaid
sequenceDiagram
    participant G as "External Guest Browser (/meet/code)"
    participant API as "MJServer Guest Endpoints & Auth"
    participant DB as "MJ DB (RLS + WaitingRoom)"
    participant H as "Host Browser (Admitted in Room)"
    participant LK as "LiveKit SFU"

    G->>API: "1. GET/POST ResolveGuestMeetingPreview(joinCode)"
    API->>DB: "Lookup Meeting by JoinCode (Active/Scheduled/Live)"
    DB-->>API: "Title, HostDisplayName, AccessPolicy, PasscodeRequired"
    API-->>G: "Safe Public Preview (Zero internal user emails/notes)"

    G->>API: "2. POST StartGuestMeetingSession(joinCode, displayName, passcode?, inviteToken?)"
    Note over API: "Dual rate-limit passcode & IP; verify MagicLink if InvitedOnly"
    API->>API: "Mint Anonymous MagicLink JWT (Scope=MJ:Meetings, ID=meeting.ID)"
    alt "WaitingRoomEnabled === true (and not Co-Host/pre-invited bypass)"
        API->>DB: "Insert MeetingWaitingRoomEntry (Status=Waiting)"
        API-->>G: "Guest Session JWT + WaitingRoomEntryID (NO LiveKit JWT yet!)"
        API-->>H: "PubSub/Event: Guest Knocking + Optional Lobby Chat"
        H->>API: "3. AdmitWaitingRoomParticipant(meetingID, entryID)"
        API->>DB: "Verify Host/CoHost; Update Status=Admitted"
        API->>LK: "Mint Scoped LiveKit JWT (guest-entryID, ttl=4h)"
        API-->>G: "Push Admission + LiveKit ServerUrl & JWT"
    else "Open / Passcode Verified / Valid Direct Invite"
        API->>LK: "Mint Scoped LiveKit JWT immediately"
        API-->>G: "Guest Session JWT + LiveKit ServerUrl & JWT"
    end
    G->>LK: "4. Connect WebRTC with LiveKit JWT"
```

**Security Invariants (Verified Against [`../../guides/FIELD_LEVEL_SECURITY_GUIDE.md`](../../guides/FIELD_LEVEL_SECURITY_GUIDE.md)):**
1. **`MeetingResolver` stays protected:** `@RefuseScopeLimitedPrincipals()` remains intact on `MeetingResolver` so generic internal queries (`MyMeetings`, participant CRM fields, host calendar links) stay completely inaccessible to guests.
2. **Dedicated Guest Operations (`GuestMeetingResolver` or Explicit Allowlisted Guest Mutations):** Modeled strictly on `ResolveGuestArtifactSnapshotForSession` (`packages/MJServer/src/operations/ArtifactGuestShareServerOperations.ts`), every guest call verifies:
   - `sessionUser.IsMagicLinkAnonymous === true`
   - `sessionUser.MagicLinkScope?.ResourceType === 'MJ: Meetings'` and `UUIDsEqual(scope.ResourceID, requestedMeetingID)`
   - Production non-ephemeral signing key check (`MagicLinkKeyManager.Instance.IsEphemeral === false` outside dev)
   - Meeting is not `Cancelled` / `Ended` / `LockState === true` and guest is not `BannedAt != null`
   - `HostUserID` / `OwnerUserID` is strictly immutable and server-derived.
3. **Host-Only Room Actions:** `MuteParticipant`, `MuteAll`, `RequestUnmute`, `StopParticipantVideo`, `RemoveAndBanParticipant`, `PromoteToCoHost`, `LockMeeting`, `AdmitWaitingRoomEntry`, `DenyWaitingRoomEntry`, `EndMeeting`, and `StartLiveKitRecording` all check `IsUserHostOrCoHost(meeting, callerUser)` server-side (using the host's real `MJ: Users` identity, never client-supplied role flags).
4. **Waiting Room Isolation:** While `Status === 'Waiting'`, the guest cannot connect to LiveKit, cannot subscribe to live room media/captions/chat, and receives only Host-sent lobby replies (`PollGuestAdmissionStatus` + Redis PubSub/subscription).
5. **E2EE Degradation Guard:** When a client marks a room E2EE with a local passphrase (`LiveKitE2EEOptions`), the UI surfaces an explicit disclosure pill and the server blocks starting server-side AI bots or composite Egress on that room rather than silently recording scrambled noise.

### 3.4 Adaptive Media, Cloud Egress Recording & Transcripts Unification

- **Audio/Video Reliability & Bandwidth Efficiency (`@memberjunction/livekit-room-core`):**
  - Replace bare `AudioPresets.speech` room defaults with balanced Meeting defaults: `adaptiveStream: true`, `dynacast: true`, `videoCaptureDefaults: { resolution: VideoPresets.h720.resolution, frameRate: 30 }`, `publishDefaults: { simulcast: true, videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360], screenShareEncoding: VideoPresets.h1080.encoding, audioPreset: AudioPresets.speech, red: true, backupCodec: true, stopMicTrackOnMute: false }`.
  - Add a **Noise Suppression Provider Chain**: try `@livekit/krisp-noise-filter` when permitted/Cloud-backed → gracefully fall back to OSS AudioWorklet RNNoise WASM + WebRTC `noiseSuppression: true` on self-hosted LiveKit (zero silent failure).
  - Add **Hardware Hot-Swap & Spoken-While-Muted Monitor**: listen to `navigator.mediaDevices.ondevicechange` to seamlessly rebind disconnected USB/Bluetooth headsets to OS defaults + toast notification; sample local mic input RMS locally when muted to show `"You're muted — hold Space to talk"` (configurable toggle); poll `room.engine` WebRTC `getStats()` on demand for the live Diagnostics Drawer.
- **Guaranteed Egress → MJ Storage & Multi-Segment Recording (`packages/MJServer` + `packages/LiveKitRoomServer`):**
  - Mount generic `ApiRoute('/livekit/webhook')` in `@memberjunction/livekit-room-server` / `@memberjunction/server` core routes using `WebhookReceiver`. Verify signature always; return HTTP `200` fast; dispatch idempotently to registered handlers (SIP Extension, Recording Registration, Room State Cleanup).
  - `egress_ended` handler resolves `MeetingRecordingSegment` (or `Conversation.EgressID`) and idempotently invokes `RegisterMeetingRecordingFile`, solving the race where `fileResults` is empty at `StopLiveKitRecording` time and handling cases where hosts close tabs without clicking Stop.
  - **Pause / Resume cleanly modeled as `MeetingRecordingSegment`:** clicking Pause stops the current egress cleanly (status `'Paused'`, `SegmentIndex = 1`) and Resume starts a new egress (`SegmentIndex = 2`), each registered to `MJ: Files` on `egress_ended`. The Replay Hub plays segments seamlessly back-to-back in a synchronized playlist without fragile server-side FFmpeg transcoding!
  - **Recording Governance Alignment:** integrates [`livekit-recording-governance.md`](livekit-recording-governance.md) (`RecordingPolicyService` server gate + `mj.roomState.recording` + localized chime + blocking consent modal for external/all-party compliance modes).
- **Canonical Transcript Unification (`MJ: Transcripts` + `MJ: Transcript Segments`):**
  - Fill `UtteranceStartMs` / `UtteranceEndMs` relative to room start / recording start AND resolve `SpeakerUserID` via `ParseParticipantIdentity` (`user-<id>` vs `guest-<id>` vs `agent-<id>`).
  - Mirror finalized room utterances into `MJ: Transcripts` (`SourceKind = 'LiveKit'`, `HostEntityID = Entities('MJ: Meetings')`, `HostRecordID = meeting.ID`) + `MJ: Transcript Segments` so MJ Meet recordings share the **exact same canonical transcript schema and clickable player** built for Notetaker Studio and Zoom/Teams imports!
  - Emit a `.vtt` WebVTT sidecar into `MJ: Files` on `egress_ended` aligned to segment `StartedAt` offsets.

### 3.5 Native AI Meeting Companion & Calendar / BizApps Interoperability

```mermaid
flowchart LR
    subgraph MeetRoom["MJ Meet Live Room (LiveKit + MJServer)"]
        Media["Human Audio + Screen Share + Chat"]
        Captions["lk.transcription + Diarized Identity"]
        Egress["Egress MP4/M4A -> MJ: Files"]
    end

    subgraph AI["MJ Native AI Companion (Zero Screen-Tap Bots)"]
        Scribe["Live Transcript Relay -> MJ: Transcripts"]
        Cards["NotetakerLiveAgentCards (Two-Level Cards Rail)"]
        CoAgent["Voice / Chat AI Co-Agent (lk.agent.state + Echo Damper)"]
        CatchUp["Catch Me Up Late-Joiner Digest"]
        Recap["Post-Meeting Notetaker Doc + Task Sync"]
    end

    subgraph Interop["Calendar & BizApps Ecosystem"]
        Provider["MJMeetProvider (MJ: Meeting Providers)"]
        ICS[".ics Generator + CalendarEventLinks (Google / M365)"]
        Tasks["bizapps-tasks MeetingEntityServer & Chief of Staff"]
    end

    Media --> Captions --> Scribe
    Scribe --> Cards
    Scribe --> CoAgent
    Scribe --> CatchUp
    Scribe --> Recap
    Egress --> Recap
    Provider --> Tasks
    Provider --> ICS
    Tasks --> MeetRoom
```

1. **Zero-Hack Notetaker & Live Call Agent Bridge:** Today `NotetakerStudioComponent` needs desktop `getDisplayMedia` audio loopback taps (`INotetakerAudioTap`) to hear a Zoom/Meet call. Inside **MJ Meet**, clicking **"Add AI Notetaker"** or **"Live Call Coach"** opens a direct server/UI subscription to the room's attributed `MJ: Transcripts` / `lk.transcription` feed (plus optional server passive STT worker when no voice agent is active), driving `NotetakerLiveAgentCards`, live decision/action-item extraction, verified entity links, and a private **"Catch me up"** card for anyone joining late — without launching a screen-share audio loopback hack!
2. **Diarized Peer-Echo Damper (`realtime-session-lifecycle-and-followups.md` #1):** Before turning on free-for-all multi-agent rooms for real meetings, gate `AIBridgeEngine.evaluateUserTurnForAgent` so an agent still absorbs context from peer `agent-*` turns and honors barge-in, **without auto-responding to another agent's voice**, ending the 3+-agent echo spiral.
3. **First-Class `MJ: Meeting Providers` Integration:** Seed `MJMeet` (`Code: 'MJMeet'`, new deterministic UUID in `metadata/meeting-providers/.meeting-providers.json` and `MEETING_PROVIDER_IDS.MJ_MEET` in `packages/MJCoreEntities/src/custom/meetingProviderConstants.ts`) backed by `MJMeetProvider` & `MJMeetTranscriptSource` in `packages/MeetingProviders/src/providers/mj-meet/`. This lets `bizapps-tasks` (`MeetingEntityServer.ts`) and any scheduler create/update/cancel MJ Meet rooms + calendar events through the exact same `BaseMeetingProvider` seam as Zoom, Teams, and Google Meet, complete with `.ics` MIME calendar invites (`CommunicationEngine`) and `CalendarEventLinks` synchronization.

### 3.6 Dual-DB Schema Evolution (`migrations/v6/` + `migrations-pg/v6/`)

All schema changes are strictly **additive**, follow SQL Server (`migrations/v6/`) + **`pg-migrate-v2`** (`migrations-pg/v6/`) dual-database rules, use `NEWSEQUENTIALID()` / explicit constraint names, avoid literal `Sequence` values in any CodeGen `EntityField` scripts, and require `mj sync push` before `mj codegen`:

| Target | Additive Columns / Entities | Purpose | Phase |
|---|---|---|---|
| `LiveKitRoomRegistry` *(new table)* | `ID`, `RoomName` *(UQ)*, `HostInstanceID`, `OwnerUserID`, `SessionBridgeCount`, `SipClaimedBy`, `SipClaimExpiresAt`, `TurnStateJSON`, `RoomStateJSON`, `UpdatedAt` | Cluster-wide SIP claim leasing (`F24`), multi-instance turn/room state (`F22`), and webhook idempotency without sticky LB affinity | **Phase 0** |
| `Meeting` *(additive columns)* | `JoinCode` *(NVARCHAR(32) UQ indexed)*, `AccessPolicy` *(`WorkspaceOnly` \| `InvitedOnly` \| `AnyoneWithLink` \| `WaitingRoom`)*, `WaitingRoomEnabled` *(BIT)*, `PasscodeHash` *(NVARCHAR(128))*, `ChatPolicy` *(`Everyone` \| `HostOnly` \| `Disabled`)*, `ScreenSharePolicy` *(`Everyone` \| `HostOnly`)*, `LockState` *(BIT)*, `TranscriptID` *(FK → `Transcript.ID`)*, `CaptionsFileID` *(FK → `File.ID`)* | Clean `/meet/:code` links, access & moderation policies, passcode verification, canonical transcript & WebVTT link | **Phase 2 & 3** |
| `MeetingParticipant` *(additive columns & role constraint)* | `CanShareScreen` *(BIT)*, `PromotedToCoHostAt` *(DATETIMEOFFSET)*, `BannedAt` *(DATETIMEOFFSET)*; ensure `Role` CHECK admits `'Guest'` alongside `'Host' \| 'CoHost' \| 'Participant' \| 'Agent'` | Co-host authorization, explicit screen-share overrides, kick+ban enforcement | **Phase 3** |
| `MeetingWaitingRoomEntry` *(new table)* | `ID`, `MeetingID` *(FK)*, `GuestSessionKeyHash`, `DisplayName`, `Email`, `Status` *(`Waiting` \| `Admitted` \| `Denied` \| `Expired`)*, `LobbyMessagesJSON`, `RequestedAt`, `DecidedAt`, `DecidedByUserID` | Pre-JWT Waiting Room knock queue + host admit/deny audit + lobby chat | **Phase 3** |
| `MeetingChatMessage` *(new table)* | `ID`, `MeetingID` *(FK)*, `SenderUserID` *(nullable FK)*, `SenderIdentity`, `SenderDisplayName`, `RecipientIdentity` *(nullable for DMs)*, `ParentMessageID` *(nullable FK)*, `Body`, `AttachmentsJSON` *(`MJ: Files` IDs)*, `ReactionsJSON`, `SentAt` | Persistent Everyone + DM chat, threaded replies, emoji reactions, file attachments, post-meeting archive (RLS + guest isolation) | **Phase 2** |
| `MeetingRecordingSegment` *(new table)* | `ID`, `MeetingID` *(FK)*, `ConversationID` *(nullable FK)*, `EgressID` *(UQ)*, `SegmentIndex`, `FileID` *(nullable FK → `File.ID`)*, `Kind` *(`Composite` \| `AudioOnly` \| `PerTrack`)*, `Status` *(`Starting` \| `Active` \| `Paused` \| `Finalizing` \| `Ready` \| `Failed`)*, `StartedByUserID`, `StartedAt`, `EndedAt`, `DurationMs`, `ErrorMessage` | Reliable async `egress_ended` recording registration, Pause/Resume multi-segment playlists, audio-only & per-track assets | **Phase 0 & 4** |
| `MeetingPoll` & `MeetingPollVote` *(new tables — Tier 2)* | `ID`, `MeetingID`, `Question`, `OptionsJSON`, `AllowMultiple`, `IsAnonymous`, `Status`, `CreatedByUserID`; votes uniquely keyed by `(PollID, VoterIdentity, OptionIndex)` | In-meeting polls & archived poll results | **Phase 5** |

---

## 4. SWF-Ready Phased Implementation Roadmap

### Execution Dependency DAG

```mermaid
flowchart LR
    P0A["P0-A: Versions, rtc-node Spike & L0/Worker Seams"] --> P0B["P0-B: Data/Stream Contract & Control Fixes"]
    P0C["P0-C: Generic Webhook, egress_ended & Docker Stack"] --> P0D["P0-D: Multi-Instance Room State & SIP Claim Lease"]
    P0A --> P0D
    P0A --> P1A["P1-A: Adaptive Media, Noise Suppression & Blur"]
    P0B --> P1B["P1-B: Unified Pre-Join Green Room + UserInfoEngine"]
    P1A --> P1C["P1-C: Auto-Reconnect, BT Hot-Swap, Stats & Shortcuts"]
    P1A --> P1D["P1-D: Paginated Gallery, Host Spotlight & Explorer PiP"]
    P0B --> P2A["P2-A: Screen Share Audio, Content Hints & Policy"]
    P2A --> P2B["P2-B: Vector Annotations & Laser Pointer"]
    P0B --> P2C["P2-C: Persistent DM/File Chat & Archive"]
    P0B --> P2D["P2-D: Raise-Hand, Reactions, Live Captions & Whiteboard"]
    P1B --> P3A["P3-A: Instant Meet Now + /meet/code Short Links"]
    P3A --> P3B["P3-B: External Guest MagicLink + /guest/meet"]
    P3B --> P3C["P3-C: Pre-JWT Waiting Room & Passcode Gate"]
    P0B --> P3D["P3-D: Host/Co-Host Moderation & Recording Consent"]
    P3A --> P3E["P3-E: .ics Invites, Calendar Links & MJMeetProvider"]
    P0C --> P4A["P4-A: Multi-Segment Pause/Resume & Audio-Only Egress"]
    P2C --> P4B["P4-B: Synced Replay Hub (Video + Transcript + VTT + Chat)"]
    P2D --> P4B
    P4A --> P4B
    P1D --> P4C["P4-C: Unified Meet Home Hub"]
    P4B --> P4C
    P2D --> P5A["P5-A: Native AI Notetaker & Live Call Agent Bridge"]
    P5A --> P5B["P5-B: Catch Me Up, Recap Tasks & 3+ Echo Damper"]
    P3D --> P5C["P5-C: Polls & Breakout Rooms (Tier 2)"]
    P0C --> P5D["P5-D: Contact Center Barge & Room Client-Tool RPC (Tier 2)"]
```

**Parallel Execution Waves:**
- **Wave 1 (Foundations, can start immediately in parallel):** `P0-A`, `P0-C`, `P0-B` *(once `P0-A` L0 seams land)*.
- **Wave 2 (Core Media, Stage & Messaging):** `P0-D`, `P1-A`, `P1-B`, `P1-C`, `P1-D`, `P2-A`, `P2-C`, `P2-D`.
- **Wave 3 (External Guests, Security & Annotations):** `P2-B`, `P3-A` → `P3-B` → `P3-C`, `P3-D`, `P3-E`.
- **Wave 4 (Recording Hub & Replay Unification):** `P4-A`, `P4-B`, `P4-C` *(MVP Tier 1 Daily-Driver Complete Gate!)*.
- **Wave 5 (AI Superpowers & Tier 2 Extensions):** `P5-A` → `P5-B`, `P5-C`, `P5-D`.

---

### Phase 0: LiveKit Protocol, Webhook & Multi-Instance Foundation `[Tier 1 — Prerequisite]`

> Full line-by-line engineering specification in [`livekit-capability-adoption.md`](livekit-capability-adoption.md).

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P0-A: Dependency Floors, `rtc-node` Spike & L0/Worker Seams** | — | Align `package.json` floors (`livekit-client@^2.19.2`, `livekit-server-sdk@^2.15.4`, `@livekit/rtc-node@^0.13.29`); execute 2-peer `rtc-node` + browser spike verifying RPC payload limits, streams, `setAttributes`, `DisconnectReason`; extend `NativeRoomModule`, `MediaWorkerCommand`/`Event` (`packages/AI/RealtimeBridge/Providers/LiveKitNative/src/media-worker-types.ts`), `ILiveKitRoomSdk` + `FakeLiveKitRoomSdk`, `LiveKitRoomController` (`RegisterRpcMethod`, `PerformRpc`, `SendText`, `StreamText`, `SendFile`, `TextStreams$`/`ByteStreams$` + cancelable `Before*` hooks), and shared `mj.*` naming registry + parity unit test. | Spike results recorded in [`livekit-capability-adoption.md`](livekit-capability-adoption.md); unit tests pass in `LiveKitRoomCore`, `ai-bridge-livekit`, `ai-bridge-livekit-native` (both in-process & worker-thread mode). |
| **P0-B: Bot/Browser Messaging, Controls & Transcript Hygiene** | `P0-A` | Wire bot `DataReceived` + `TextStream` handlers and topic'd publishing (`mj.chat`); implement `PostToChat` (`ai-bridge-engine.ts`); emit `lk.agent.state` (`initializing`/`listening`/`thinking`/`speaking`); replace `__mj_mute:` noop with server `RoomServiceClient.mutePublishedTrack`; wire `mj.handRaised` → `IngestHandRaise`; fix `ReplacesPrevious`, `IsThought`, `narration`, `UtteranceStartMs`/`EndMs`, and `ParseParticipantIdentity` → `UserID` in `packages/AI/Agents/src/realtime/bridge-room-transcript-sink.ts`. Keep `lk-*` read compatibility for 1 release. | Failing reproduction tests pass for every defect (`F1`–`F6`, `F11`–`F14`); browser receives bot chat + agent state and mutes via LiveKit SFU; bridge transcripts carry timing & resolved `UserID`. |
| **P0-C: Generic Webhook Route, Async `egress_ended` & Dev Docker Stack** | — | Move LiveKit webhook from `LiveKitSipExtension` to `@memberjunction/livekit-room-server` / `@memberjunction/server` mounted once via `ApiRoute('/livekit/webhook')` (`check:api-root` compliant); SIP subscribes as handler; handle `egress_ended` to idempotently call `RegisterMeetingRecordingFile` (and record failure errors on failed egress); update `docker/livekit/{docker-compose.yml,livekit.yaml}` with Redis, Egress container, and `webhook:`. | Webhook rejects invalid signatures (`401`), acks valid payloads (`200`), and registers recordings arriving 10s after `StopLiveKitRecording`; local `docker/livekit` records MP4 egress end-to-end. |
| **P0-D: Multi-Instance Room State & SIP Claim Lease** | `P0-A`, `P0-C` | Migration (`migrations/v6/` + `pg-migrate-v2` `migrations-pg/v6/`) adding `LiveKitRoomRegistry`; push `mj.turn` attribute instead of 1s `GetLiveKitRoomTurnState` polling; fix `StopLiveKitAgentRoomSession` (`RealtimeBridgeResolver.ts`) to run `AuthorizeRoomAccess` on **all** instances and call `RoomServiceClient.removeParticipant` cross-host; move `LiveKitSipTelephonyService.claimRoom` (`F24`) & `LiveKitSipExtension` polling lease to DB/cluster CAS. | Two-instance simulated MJAPI test proves zero double-agent starts on inbound SIP call, successful cross-host agent teardown with auth enforcement, and live turn-state push without polling. |

---

### Phase 1: Core Audio/Video Reliability, Unified Pre-Join, Layouts & Explorer PiP `[Tier 1 — Daily-Driver Core]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P1-A: Adaptive Media, Noise Cancellation & Virtual Backgrounds** | `P0-A` | Update `DEFAULT_SPEECH_ROOM_OPTIONS` (`LiveKitRoomCore/src/livekit-room-controller.ts`) with `adaptiveStream: true`, `dynacast: true`, 720p30 capture defaults, `simulcast: true` (`h180`+`h360` layers), `screenShareEncoding`, `backupCodec: true`, `stopMicTrackOnMute: false`; enhance `livekit-effects.ts` with cloud Krisp + automatic OSS RNNoise AudioWorklet fallback on self-hosted LiveKit; enable `EnableNoiseFilter` & `EnableBackgroundEffects` by default across `MJLiveKitRoomComponent` & `MeetingsResource`. | Unit tests verify room options & fallback processor initialization when Krisp reports unsupported (self-hosted); Chromium fake-media test confirms simulcast layers publish and noise toggle survives mute/unmute. |
| **P1-B: Unified Green Room & `UserInfoEngine` Preferences** | `P0-B` | Replace fake `mj-meeting-lobby` camera box (`packages/Angular/Generic/mj-livekit-room/src/lib/meetings/meeting-lobby.component.ts`) with `<mj-camera-check>` + live `MediaPreview` (`@memberjunction/ai-realtime-client/media`); add Speaker Output selector + WebAudio `"Test Speaker"` tone button, Background Blur / Virtual BG quick toggle, Noise Suppression toggle, and Mic/Cam Join Defaults; persist all preferences in `UserInfoEngine.Instance` (`MJ: User Settings` — zero `localStorage`), hydrating cleanly on re-entry. Add iOS Safari audio-unlock prompt + Wake Lock support. | Component DOM tests verify live `<video>` preview + real audio meter + device switch + zero `Camera is enabled` fake placeholder; settings round-trip across reloads via `UserInfoEngine`. |
| **P1-C: Auto-Reconnect, Hardware Hot-Swap, Diagnostics HUD & Shortcuts** | `P1-A` | Add `navigator.mediaDevices.ondevicechange` hot-swap recovery (detached Bluetooth/USB fallback to OS default + dismissible device-switch toast); add local WebAudio RMS muted-speech monitor (`"You're muted — hold Space to talk"` toast); add `GetConnectionStats()` in `LiveKitRoomController` exposing RTT, packet loss %, jitter, bitrate, active codec, ICE path (Direct vs Relay) in new `<mj-livekit-diagnostics-drawer>` (`ng-livekit-room`); add focus-guarded keyboard shortcuts (`M`, `V`, hold-`Space` PTT, `H`, `S`, `C`, `?`). | Unit tests simulate missing mic/cam `ondevicechange` removal and focus-input suppression for hotkeys (`textarea`/`input` ignores `M`/`Space`); live stats render non-zero WebRTC metrics in Playwright Chrome test. |
| **P1-D: Paginated Gallery, Host Spotlight & Explorer Floating PiP** | `P1-A` | Upgrade `@memberjunction/livekit-room-core` sorting & `@memberjunction/ng-realtime-media` `<mj-media-stage>` with configurable Gallery Page Size (`9`/`16`/`25`), Next/Prev pagination bar, speaker-first sticky page-1 promotion, **Hide Self-View**, and **Hide Non-Video Participants**; add Host **Spotlight** backed by `mj.roomState` attribute (distinguished from local Pin). Add `MeetActiveSessionService` in `@memberjunction/ng-base-application` (mirroring `NotetakerActiveSessionService`) + `<mj-meet-floating-pip>` at L3 (`@memberjunction/ng-explorer-core` `shell.component.html`) keeping live room audio/video running across CRM/Data Explorer/Tasks tab navigation + optional browser `documentPictureInPicture` popout button. | DOM tests verify 30 simulated participants paginate cleanly (max 16/page), hidden non-video removes zero-video tiles, and spotlight promotes target for remote peers; Playwright test navigates from Meet → Data Explorer and confirms call audio/video stays connected inside `<mj-meet-floating-pip>` and restores back to full stage on click. |

---

### Phase 2: Screen Share Excellence, Live Annotations, Persistent Chat, Reactions & Captions `[Tier 1 — Daily-Driver Core]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P2-A: Screen Share System Audio, Content Hints, Zoom & Policy** | `P0-B` | Extend `LiveKitScreenShare` + `RequestDisplayCapture` (`ai-realtime-client/media`) to request `audio: true` (`Track.Source.ScreenShareAudio`) with UI toggle (`Share tab/system audio`), apply `mediaStreamTrack.contentHint` (`detail` vs `motion`), add Zoom/Fit (`fit` / `100% pan`) controls in `<mj-media-stage>`, and enforce Host Share Policy (`mj.roomState.sharePolicy`: `Everyone` \| `HostOnly`) + polite Takeover confirmation modal. | Unit + DOM tests cover `ScreenShareAudio` publication alongside `ScreenShare` video, `HostOnly` policy blocking non-host share button, and Zoom/Fit transforms. |
| **P2-B: Live Vector Screen Annotations & Laser Pointer** | `P2-A` | Create `<mj-media-annotation-overlay>` in `@memberjunction/ng-realtime-media` with normalized `0..1` coordinate projection over the active screen share element; implement pen, highlighter, arrow, rectangle, auto-fading **Laser Pointer**, undo, clear mine / clear all, and host `AllowAnnotations` toggle wired over `mj.annotate` (`LiveKitRoomController`). Keep annotations strictly L1 (MJ-free). | Multi-peer Playwright test draws stroke & laser pointer from viewer to sharer viewport across mismatched window aspect ratios (`1280x720` vs `1920x1080`) verifying aligned normalized coordinates & clearing. |
| **P2-C: Persistent Chat (DMs, Replies, Reactions, Files) & Archive** | `P0-B` | Migration (`migrations/v6/` + `pg-migrate-v2`) adding `MeetingChatMessage` + RLS; add `GraphQLMeetingClient` & `MeetingResolver` mutations/queries for persisting room messages, emoji reactions, threaded replies, and attachments uploaded to `MJ: Files` (respecting `ChatPolicy`: `Everyone` \| `HostOnly` \| `Disabled` and `AllowDMs`); upgrade `<mj-livekit-chat-panel>` to consume `mj.chat` text streams (with `lk-chat` fallback) + hydrate prior messages on join (for permitted participants/DMs). | Two-peer test sends public message, reply, DM (invisible to 3rd peer!), reaction, and image upload (`MJ: Files`); third late-joining authorized participant loads public archive cleanly; RLS & unit tests enforce DM privacy. |
| **P2-D: Raise-Hand Queue, Emoji Reactions, Live Captions & Whiteboard** | `P0-B` | Wire FIFO ordered Raise-Hand queue (`mj.handRaised` timestamps + Host Lower Hand / Lower All); add floating burst emoji reactions (`mj.reaction`) + bar picker; implement `lk.transcription` caption consumer in `LiveKitRoomController.Captions$` + `<mj-livekit-captions-panel>` (live captions bar + searchable scrolling transcript drawer) + persist utterances to `MJ: Transcripts`/`MJ: Transcript Segments` (`UtteranceStartMs`/`EndMs`, resolved speaker ID); upgrade `whiteboard-sync.ts` to `mj.whiteboard` Text Streams + late-join initial sync (`mj.whiteboard.syncReq`) + **"Save to MJ Artifact"**. | Multi-peer Playwright verifies 2 raised hands render in exact chronological raise order, emoji reaction animates & clears, captions update live & appear in `MJ: Transcript Segments`, and whiteboard over 50 KiB syncs cleanly to a late joiner. |

---

### Phase 3: External Guests, Waiting Room, Moderation & Calendar/BizApps Parity `[Tier 1 — External Client Meetings Blocker]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P3-A: Instant "Meet Now" & Clean `/meet/:code` Short Links** | `P1-B` | Add `JoinCode` (`V6` additive column on `Meeting`, unique 10-char URL-safe code generator) and **1-Click "Meet Now"** mutation (`CreateInstantMeeting` — zero required AI agent, instant host JWT + copyable `/meet/:code` link). Add "Copy Invite Link" button to control bar & pre-join (`Enabled` in all modes, not gated on `Mode === 'agent'`). | Logged-in user clicks "Meet Now" from Meet landing or Explorer and enters live video room with working `/meet/:code` copy link in < 2 clicks; unit + integration tests cover unique code generation & collision retry. |
| **P3-B: Frictionless External Guest Join (`/guest/meet` + MagicLink)** | `P3-A` | Register `/meet/:code` & `/guest/meet` in `STANDALONE_ROUTE_PATHS` (`packages/Angular/Explorer/explorer-app/src/lib/standalone-routes.ts`) + `explorer-core/src/app-routing.module.ts`; implement `GuestMeetingResolver` + fail-closed `ResolveGuestMeetingPreview` / `RedeemGuestMeetingSession` minting `MagicLinkScope: { ResourceType: 'MJ: Meetings', ResourceID: meeting.ID }` (`IdentityMode: 'anonymous'`, modeled on `ArtifactGuestShareServerOperations.ts`). Build minimalist Guest Green Room & Room shell (no Explorer sidebar, no `MJ: Users` queries, no workspace leakage). Verify `@RefuseScopeLimitedPrincipals()` still blocks `MeetingResolver` and every non-meeting resolver! | Anonymous browser (incognito, zero MJ auth) opens `/meet/:code`, previews only meeting title/host name, enters display name, joins call, and **fails closed (`AuthorizationError`)** if probing `MyMeetings`, `RunView` on `MJ: Users`, or any other meeting ID. Integration tests verify RLS isolation. |
| **P3-C: Pre-JWT Waiting Room, Lobby Chat & Passcode Gate** | `P3-B` | Migration adding `MeetingWaitingRoomEntry` + `Meeting.{AccessPolicy, WaitingRoomEnabled, PasscodeHash}`; implement `RequestWaitingRoomAdmission`, `PollGuestAdmissionStatus`, `PostWaitingRoomLobbyMessage`, `AdmitWaitingRoomEntry`, `AdmitAllWaitingRoom`, `DenyWaitingRoomEntry`; dual-key rate-limit passcode attempts (via `MeetingDialInService` pattern). Guarantee waiting guests receive **zero LiveKit `roomJoin` JWT** until host admits; add Host Waiting Room toast + participant drawer controls. | Security integration test proves waiting guest token **cannot** mint or connect to LiveKit room while `Status='Waiting'`; Playwright test shows guest knocking, host hearing chime + chatting in lobby + clicking "Admit", and guest smoothly entering the live call. |
| **P3-D: Host/Co-Host Moderation Suite & Recording Consent** | `P0-B` | Migration adding `Meeting.{ChatPolicy, ScreenSharePolicy, LockState}` + `MeetingParticipant.{CanShareScreen, PromotedToCoHostAt, BannedAt}` + `'Guest'` role support; implement server-authorized `PromoteToCoHost`, `HostMuteParticipant`, `HostMuteAll` (with allow-self-unmute flag), `RequestParticipantUnmute` (polite RPC toast), `StopParticipantVideo`, `RemoveAndBanParticipant`, `LockMeeting`, and **Host Reclaim** when original organizer rejoins; wire `RecordingPolicyService` + blocking Recording Consent Modal + audible WebAudio tone on record start (`livekit-recording-governance.md`). | Permission tests verify non-hosts get `403`/error on all moderation mutations; host "Request Unmute" opens consent prompt without unmuting peer mic directly; banned guest (`BannedAt` set) cannot rejoin even with valid invite/code. |
| **P3-E: Calendar `.ics`, Email Invites, `MJMeetProvider` & Dial-In Polish** | `P3-A` | Add `.ics` RFC-5545 generator + `CommunicationEngine` invite emails (`CreateMeeting`/`UpdateMeeting`/`CancelMeeting`); wire `CalendarEventLinks` synchronization for Google Calendar & Microsoft 365; add `MJMeet` (`Code: 'MJMeet'`, `MEETING_PROVIDER_IDS.MJ_MEET`) in `metadata/meeting-providers/.meeting-providers.json` + `MJMeetProvider` & `MJMeetTranscriptSource` in `packages/MeetingProviders/src/providers/mj-meet/`; surface clickable one-tap dial-in (`tel:+1...,,PIN#`) & SIP waiting-room admission UX. | Unit tests validate RFC-5545 `.ics` fields (`UID`, `SEQUENCE`, `METHOD:REQUEST/CANCEL`); integration test schedules a meeting in `bizapps-tasks` pattern selecting `MJMeetProvider` and confirms `MJ: Meetings` room + join URL populate cleanly; `.meeting-providers.json` passes `mj sync push` / metadata checks. |

---

### Phase 4: Cloud Recording Extensions, Replay Workspace & Unified Meet Hub `[Tier 1 — Core Business Value]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P4-A: Multi-Segment Pause/Resume, Audio-Only & Storage Config UI** | `P0-C`, `P3-D` | Migration adding `MeetingRecordingSegment`; extend `LiveKitEgressService` with `AudioOnly` (M4A) and segment lifecycle (`PauseRecording` stops active egress cleanly + marks `'Paused'`, `ResumeRecording` spawns next `SegmentIndex`, both finalized via `egress_ended` webhook → `MJ: Files`); add Admin/App storage account selector for `MJ_MEETING_RECORDING_STORAGE_PROVIDER` (default account fallback + clear unconfigured banner). | Integration test mocks `LiveKitEgressService` + webhook across Start → Pause → Resume → Stop producing 2 ordered `Ready` `MeetingRecordingSegment` rows linked to `MJ: Files`. |
| **P4-B: Synchronized Post-Meeting Replay Workspace** | `P2-C`, `P2-D`, `P4-A` | Build `<mj-meeting-replay>` (`@memberjunction/ng-mj-livekit-room` / `@memberjunction/ng-conversations`) embedding `MJStorageMediaPlayerComponent` synchronized with clickable speaker-attributed `MJ: Transcript Segments`, WebVTT closed captions track, segmented recording switcher, searchable Chat Archive tab, and Saved Whiteboard Artifacts list (with strict permission check so participants/guests only see recordings they are authorized to view per `RecordingPolicy` / Meeting membership). | DOM + Playwright test loads completed meeting replay, clicks transcript segment @ `00:42`, seeks video player to `42s`, switches chat & whiteboard tabs, and passes FLS/permission audit. |
| **P4-C: Unified Meet Home Hub (`Meet` Application Unification)** | `P1-D`, `P4-B` | Consolidate fragmented `MeetingsResource` + `LiveKitRoomResource` into unified **MJ Meet Hub** (`MeetHomeResource` keeping `@RegisterClass(BaseResourceComponent, 'MeetingsResource')` backward-compatible and updating `.meet-application.json` nav cleanly): 1-click **Meet Now**, **Join by Code**, **Schedule Meeting** (optional AI Co-Agent & Notetaker toggles), **Upcoming & Calendar**, and **Past Meetings & Recordings** (`LiveKitRoomResource` remains routable or redirects cleanly into Meet Hub with optional Co-Agent preset). Full mobile responsive drawer pass (`< 768px`, 44px touch targets). | Playwright responsive suite (`1440x900` desktop + `390x844` mobile) verifies every Meet entry flow (Meet Now, Join by Code, Schedule with External Guest, History Replay) from one unified landing with zero design-token/button lint violations (`npm run check:ui`). |

---

### Phase 5: MJ's Unfair Advantage — Native AI Companion & Tier 2 Extensions `[Tier 2 — Superpowers & Polish]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P5-A: Native AI Notetaker & Live Call Agent Bridge (Zero Tap Hack)** | `P2-D` | Bridge MJ Meet rooms natively into `NotetakerStudio` / `NotetakerLiveAgentRailComponent` (`packages/AI/Agents/src/notetaker/` + `ng-conversations` + `ng-mj-livekit-room`): add 1-click **"Add AI Notetaker"** & **"Open AI Companion"** drawer in meeting toolbar; stream room `MJ: Transcript Segments` (using lightweight STT worker when no voice agent is active, or existing scribe agent transcript directly) into Live Call Agent **Two-Level Cards Rail** (real-time verified entity lookups, decisions, open questions, human-approved proposed actions) with clear `lk.agent.state` disclosure badge. | Multi-peer + AI integration test invokes "Add AI Notetaker" mid-meeting, sees `lk.agent.state` join banner, sees real-time Two-Level Agent Cards populate from conversation utterances without opening `getDisplayMedia`. |
| **P5-B: "Catch Me Up", Recap Tasks & 3+-Agent Peer-Echo Damper** | `P5-A` | **1)** Implement **"Catch me up"** late-joiner action summarizing `TranscriptSegment`s `[0..joinedAt]` in a private ephemeral card. **2)** Post-meeting Notetaker Doc artifact + optional action-item export into `bizapps-tasks` / Chief of Staff. **3)** Implement the **Diarized Peer-Echo Damper** (`AIBridgeEngine.evaluateUserTurnForAgent`: never auto-respond when `LastInboundSpeaker` starts with `agent-`, while preserving context & barge-in) solving `realtime-session-lifecycle-and-followups.md` #1 open blocker. | Simulation test with 3 concurrent voiced agents + 1 human proves zero cross-agent auto-reply cascade across 60s of speech while direct human address works normally; late-joiner "Catch me up" returns summary scoped strictly to pre-join transcript. |
| **P5-C: Lightweight Live Polls & Breakout Rooms** | `P3-D` | **Polls:** Migration (`MeetingPoll`, `MeetingPollVote`) + `mj.poll` stream + live voting & instant bar results (host can share results or save to summary). **Breakout Rooms:** Server orchestration spawning child LiveKit rooms (`meeting-<id>-br-<n>`), manual/auto/self-select assignment, host room-hopping (`MintToken` swap), `mj.broadcast` announcement banner across all child rooms, and countdown timer with automatic recall back to main room. | Integration test splits 4 peers into 2 breakout rooms, broadcasts message from host, triggers 10s countdown recall, and confirms all 4 peers smoothly return to main room tracks. |
| **P5-D: Contact Center Audio Egress, Supervisor Barge & Room Client-Tool RPC** | `P0-C`, `P0-B` | **Contact Center:** wire `interactionLifecycle.ts` automatic audio-only M4A egress + `SupervisorListen` / `SupervisorWhisper` (`updateSubscriptions` gating caller audio) / `SupervisorBarge` (`updateSubscriptions` enabling caller hear-supervisor). **Room Client Tools:** build `RoomCall` RPC + `mj.tools.declare` (`mj.tool.invoke`) in `@memberjunction/livekit-room-core` / `ai-bridge-livekit`, enforcing single-human isolation first and explicit `RoomSafe` allowlist in multi-human rooms (`FIELD_LEVEL_SECURITY_GUIDE.md`). | Live/integration tests verify SIP caller hears agent + barge supervisor (and never whisper supervisor), and client tool withdraws automatically with user explanation when a 2nd human enters a room. |

---

## 5. Verification Strategy & Quality Gates (Definition of Done Per Phase)

Every slice PR MUST clear all four verification tiers before merge:

1. **Package Unit Tests (`vitest`):** Zero-network tests using fake SDKs (`FakeLiveKitRoomSdk`, mock `MediaPreview`, mock `MagicLinkService`, `vitest` DOM tests in `.dom.test.ts`). Every new L0/L1 seam method gets fake coverage in the same PR.
2. **Deterministic + Live-Model Integration Tiers:**
   - `pnpm run test:integration` (`Integration Tests — Deterministic`) after every migration + `mj sync push` + `mj codegen`.
   - `MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"` for Phase 0 & Phase 5 AI companion / 3-agent damper validation.
   - Multi-instance simulation harness (2 MJAPI processes + 1 LiveKit server) for Phase 0-D (`F22`–`F24`) & Phase 3-C (`WaitingRoom`).
3. **Playwright Multi-Peer & E2E Browser Verification (`e2e/`):**
   - Headless Chromium using `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream` opening 2–3 isolated contexts (Host, Authenticated User, Anonymous Incognito External Guest) testing: Green Room device preview, Waiting Room knock/admit, Screen Share + Annotation coordinate parity, Public + DM Chat + file upload, Live Captions, Gallery Pagination, Explorer Floating PiP navigation, and Replay sync.
4. **Repo Standards, Dual-DB & Security Gates:**
   - `npm run check:guards`, `npm run check:standards` (incl. `ui-layers`), `npm run check:ui` (tokens + `mjButton`), `npm run check:api-root` (strict `ApiRoute()` compliance), `npm run check:claude-md`, `npm run check:changeset` (`minor` ONLY for PRs shipping migrations/metadata, else `patch`).
   - Mandatory **`pg-migrate-v2`** conversion & fresh PostgreSQL apply+parity proof for every SQL Server migration (`migrations/v6/` → `migrations-pg/v6/`).

---

## 6. Explicit Open Decisions & Architectural Tradeoffs

| # | Decision | Options Considered | Tradeoff Analysis | Carbon's Recommendation | Reversible? |
|---|---|---|---|---|---|
| **D1** | **Noise Cancellation on Self-Hosted vs Cloud LiveKit** | **A.** Require LiveKit Cloud (`@livekit/krisp-noise-filter` only)<br>**B.** Krisp on Cloud + OSS WebAudio RNNoise WASM fallback on self-hosted | Krisp client SDK fails license validation against self-hosted OSS `livekit-server`; without a fallback, self-hosted deployments lose Zoom-level keyboard/fan noise suppression. | **Option B:** Auto-detect Krisp capability on connect; seamlessly load OSS RNNoise AudioWorklet + `noiseSuppression: true` fallback when self-hosted. | High (L0 media processor pluggable) |
| **D2** | **Production LiveKit Infrastructure (Cloud vs Self-Hosted Docker/K8s)** | **A.** LiveKit Cloud as recommended production SaaS<br>**B.** Self-hosted `livekit-server` + Redis + Egress + SIP on K8s | LiveKit Cloud gives TURN relays, multi-region SFU, Krisp, managed Egress, and zero Chrome-headless container maintenance; self-hosted is vital for air-gapped / HIPAA-on-prem enterprises. | **Support both identically** via `LIVEKIT_URL` + `ApiRoute('/livekit/webhook')`, ship full Redis+Egress in `docker/livekit/` for dev/on-prem, and **recommend LiveKit Cloud** for managed SaaS/Blue Cypress daily use. | High (env config only) |
| **D3** | **Pre-Admission Waiting Room Mechanism** | **A.** Pre-JWT HTTP/GraphQL + PubSub Knock Queue (mint LiveKit token ONLY on Admit)<br>**B.** Separate LiveKit "Lobby Room" before moving to Main Room | A second LiveKit room consumes SFU seats/minutes for unauthenticated strangers and doubles WebRTC teardown/reconnect churn on admission. Pre-JWT keeps strangers completely off SFU media until admitted. | **Option A:** Zero LiveKit JWT minted until Host clicks Admit; green-room preview remains live locally during waiting. | Medium (API contract internal to lobby) |
| **D4** | **Recording Pause / Resume Storage Model** | **A.** Discrete `MeetingRecordingSegment` rows per Start/Pause/Resume interval played as a seamless playlist<br>**B.** Post-egress server-side FFmpeg concat/stitch into single MP4 | Server FFmpeg stitching adds large compute containers, temp disk pressure, and delayed availability after meetings end; segmented playback is instant upon each `egress_ended` webhook and naturally creates chapters. | **Option A (MVP):** Discrete segments via `MeetingRecordingSegment` with continuous playlist & chapter markers in Replay Hub; add optional async stitch job later only if single-MP4 download is requested. | High (additive merge job later) |
| **D5** | **External Guest Join Link UX** | **A.** Clean memorable `/meet/abc-defg-hij` (+ optional Passcode or Waiting Room) backed by server anonymous session exchange<br>**B.** Long cryptographic per-recipient `?token=` email MagicLinks only | Zoom daily usage depends on pasting one short link in Slack/Calendar (`https://.../meet/abc-defg-hij`) without pre-knowing every attendee's email. Named invitees can still get personal `?invite=` tokens that auto-skip Waiting Room! | **Hybrid A+B:** Universal short URL `/meet/:code` guarded by `AccessPolicy` (`WaitingRoom` default ON for external guests, or Passcode), PLUS optional `?invite=` personal MagicLinks for VIP auto-admit! | High |
| **D6** | **Human-Only Room Transcription (No AI Co-Agent)** | **A.** Browser WebSpeech / Client-side audio caption upload<br>**B.** Lightweight Server STT Room Scribe (`BaseSpeechToText` / Deepgram LiveKit subscriber) opted in per meeting/tenant | Browser WebSpeech is Chrome-proprietary, unattributable, inconsistent on Safari/Firefox, and pauses when tabs background. Server STT costs metered STT minutes (`~$0.004–$0.01/min`) so it shouldn't run silently unless enabled. | **Option B (Opt-In Policy):** Server-side `BaseSpeechToText` scribe activated when "Record & Transcribe" or "Add Notetaker" or tenant Auto-Transcribe is ON — zero browser quirkiness and true per-track `SpeakerUserID` diarization. | High |
| **D7** | **Bot `lk.agent.state` Attribute Updates** *(inherited from [`livekit-capability-adoption.md`](livekit-capability-adoption.md) D1)* | **A.** Grant `canUpdateOwnMetadata: true` selectively on **Bot tokens only**<br>**B.** Keep grant false and call `RoomServiceClient.updateParticipant` per state flip | Server calls per `thinking`/`speaking`/`listening` edge hit LiveKit REST rate limits across busy multi-agent rooms; bots are MJ server processes, not untrusted browsers. | **Option A (Verify in P0-A spike):** Enable `canUpdateOwnMetadata` ONLY inside `MintBotToken()` while keeping human/guest tokens strictly locked down. | High |
| **D8** | **Breakout Rooms & Live Polls Timing** | **A.** Ship Breakout Rooms & Polls in Tier 1 MVP<br>**B.** Defer to Tier 2 (`Phase 5-C`) | 90% of daily 1:1/team/client Zoom calls never use Breakout Rooms, whereas reliable A/V, Waiting Room, Screen Annotations, Captions, Recording & Native AI Companion are used on every single call. | **Option B (`Phase 5-C`):** Keep Tier 1 laser-focused on daily-driver perfection first; ship Polls & Breakout Rooms cleanly in Wave 5 once core Meet replaces Zoom! | High |
