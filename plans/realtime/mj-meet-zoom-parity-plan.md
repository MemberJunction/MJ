# MJ Meet: World-Class Regular Zoom Meetings Replacement — Unified Architecture & SWF Plan

**Status:** Approved & Locked SWF Architecture & Implementation Plan (PR [`#7041`](https://github.com/MemberJunction/MJ/pull/7041)) — Ready for SWF Epic Launch  
**Date / Baseline:** Audited 2026-12-10 against `origin/next` (`dea38d449a`); locked 2026-12-11 with Option A + `bizapps-tasks.Meeting.CoreMeetingID` FK + L0/L1/L2 Reusable Scheduling & Embed Widget Suite  
**Target Product Scope:** Regular 1:1, internal team, and external-guest **interactive meetings (2–50 participants + AI Co-Agents / Notetaker)**  
**Explicit Non-Goal:** **Webinars / Broadcasts** (100+ view-only attendees, moderated Q&A stage, registration landing funnels) are out of scope.  
**Related Guides & Plans:** [`livekit-recording-governance.md`](livekit-recording-governance.md) · [`realtime-session-lifecycle-and-followups.md`](realtime-session-lifecycle-and-followups.md) · [`livekit-worker-model-transport.md`](livekit-worker-model-transport.md) · [`channels-v2/`](channels-v2/) · [`../../guides/REALTIME_BRIDGES_GUIDE.md`](../../guides/REALTIME_BRIDGES_GUIDE.md) · [`../../guides/UI_LAYERING_GUIDE.md`](../../guides/UI_LAYERING_GUIDE.md) · [`../../guides/NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md`](../../guides/NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md) · [`../../guides/MAGIC_LINK_GUIDE.md`](../../guides/MAGIC_LINK_GUIDE.md) · [`../../guides/FIELD_LEVEL_SECURITY_GUIDE.md`](../../guides/FIELD_LEVEL_SECURITY_GUIDE.md)

---

## 1. Executive Summary & Zoom Parity Scorecard

MemberJunction already owns a surprisingly deep realtime media and AI substrate — `livekit-client` `2.19.2`, `livekit-server-sdk` `2.15.4`, `@livekit/rtc-node` `0.13.29`, reusable media UI primitives (`@memberjunction/ng-realtime-media`), conferencing room tables (`MJ: Meetings`, `MJ: Meeting Participants`), Egress-to-Storage (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`), SIP phone dial-in (`LiveKitSipExtension`, `MeetingDialInService`), external conferencing provider abstractions (`@memberjunction/meeting-providers`), normalized `MJ: Transcripts`, and newly shipped **Live Call Agent / Notetaker Studio** intelligence.

Yet today, **MJ Meet cannot replace Zoom Meetings for everyday internal calls or client/partner meetings**. Our codebase audit revealed four structural root causes:

1. **Fragmented Meet UX & broken LiveKit wire primitives:** Meet ships as two disconnected UIs (`MeetingsResource` vs. `LiveKitRoomResource`). `MeetingsResource` opens `mj-meeting-lobby` — which renders a **fake camera placeholder (`Camera is enabled` text box)** instead of live `<mj-camera-check>` — and joins in `Mode="join"`, omitting whiteboard, recording, noise filter, background effects, copy-link, and agent management. `LiveKitRoomResource` forces users to pick an AI agent before starting a room. Meanwhile, core LiveKit room wiring (`F1`–`F24`) has critical gaps: bot ignores `DataReceived`, bot publishes untopicked packets dropped by browser, `__mj_mute:` is a no-op, `lk-agent-state` is never sent, recording registration races async egress completion (`egress_ended` missing), webhook routes exist only in SIP, and cross-host `StopLiveKitAgentRoomSession` / `claimRoom` break with `>1` MJAPI instance.
2. **External guests & Calendar/BizApps interoperability are missing:** `MeetingResolver` refuses all scope-limited principals (`@RefuseScopeLimitedPrincipals()`), `RoomAuthorizationService` requires an authenticated `MJ: Users` participant row, there is no unauthenticated `/meet/:code` or pre-JWT Waiting Room admit/deny gate, Core `MJ: Meetings` lacks Native DB RLS on `UI` role reads, and **`MJ: Meeting Providers` has Zoom/Teams/Google Meet but zero `MJMeetProvider`** — preventing `bizapps-tasks` (the canonical business meeting owner across BizApps) from provisioning MJ Meet rooms natively.
3. **Missing daily-driver meeting ergonomics & hardware reliability:** `DEFAULT_SPEECH_ROOM_OPTIONS` omits `adaptiveStream`, `dynacast`, video `simulcast`, and `screenShareEncoding`; screen sharing leaves `IncludeAudio: false` (`Track.Source.ScreenShareAudio` unused) and has no annotations; Gallery View lacks pagination (`9/16/25`), speaker-first p1 promotion, hide-non-video, and host spotlight; navigating to another MJ Explorer tab tears down or strands the call without a persistent floating Picture-in-Picture mini-window; and rooms lack live captions, reaction bursts, ordered raise-hand queue, persistent file/DM chat, Bluetooth hot-swap recovery, or host mute/lock/ban controls.
4. **Live Call Agent & Notetaker Studio aren't natively plugged into Meet rooms:** Notetaker Studio currently relies on fragile desktop screen/tab audio loopback taps rather than consuming MJ Meet's own room transcript directly, and `realtime-session-lifecycle-and-followups.md` #1 open blocker (3+-agent echo spiral) needs the diarized peer-echo damper.

### Scope Tiers for Approval (`Decision D8`)

- **Tier 1 — Daily-Driver Zoom Replacement (`Phases 0–4`):** Recommended initial SWF Epic launch. Everything needed for Northstar Industrial / MJ teams to uninstall Zoom for internal 1:1s, standups, external client demos, cloud recording replay, and `bizapps-tasks` / `.ics` scheduling.
- **Tier 2 — MJ's Unfair AI Advantage & Extensions (`Phase 5`):** Native zero-tap **Live Call Agent / Notetaker Studio** bridge inside Meet (`P5-A`), **"Catch me up"** + auto-tasks + **3+-agent echo damper** (`P5-B`), lightweight **Live Polls & Breakout Rooms** (`P5-C`), and **Contact Center audio-only egress, supervisor listen/whisper/barge, & room browser client-tool RPC** (`P5-D`).  
  > **Approval Option:** Alex may optionally promote **`P5-A` + `P5-B`** (Native Live Call Agent / Notetaker Bridge + 3+ Echo Damper) directly into **Tier 1** if AI companion inside MJ Meet is desired on Day 1.

### Parity Scorecard Across All 9 Dimensions

| # | Dimension | Current Reality on `next` | Target State | Tier | Phase |
|---|---|---|---|---|---|
| 1 | **LiveKit Wire & Multi-Instance Core** | Unwired bot `DataReceived`, untopicked bot data, no-op `__mj_mute:`, SIP-only webhook, stop-time egress race, per-process SIP/stop state | Canonical `lk.*`/`mj.*` streams & attributes, `ApiRoute('/livekit/webhook')`, `egress_ended` retry, cross-host stop & cluster `LiveKitRoomRegistry` | Tier 1 | **Phase 0** |
| 2 | **Pre-Join, Guest Join & Waiting Room** | Fake `mj-meeting-lobby`, no device memory, `ScopeLimited` blocked, no `/meet/:code`, no Waiting Room, no `MJ: Meetings` DB RLS, no `MJMeetProvider` | Unified `<mj-camera-check>` + speaker test + `UserInfoEngine` prefs; anonymous `MagicLink` `/meet/:code`; pre-JWT Waiting Room; DB RLS; `.ics` + `MJMeetProvider` | Tier 1 | **Phase 1 & 3** |
| 3 | **A/V Quality & Reliability** | Audio-only presets; no simulcast/dynacast/adaptiveStream; noise filter off; no Bluetooth hot-swap recovery or WebRTC stats drawer | Adaptive 720p simulcast + dynacast; Krisp Cloud / OSS RNNoise fallback; auto-reconnect + BT hot-swap recovery; RTT/loss HUD + "speaking while muted" alert | Tier 1 | **Phase 1** |
| 4 | **Layouts & Explorer Floating PiP** | Unpaginated CSS grid, local pin only; leaving Meet tab tears down or hides UI; in-stage PiP only | 9/16/25 paginated Gallery, speaker-first p1, hide non-video, host spotlight, keyboard shortcuts, **L3 Explorer floating PiP + optional Document PiP** | Tier 1 | **Phase 1** |
| 5 | **Screen Share & Live Annotations** | `IncludeAudio: false`; no content hints, zoom/fit, host share policy, or live drawing overlay | Tab/system audio (`ScreenShareAudio`), text-vs-motion hints, zoom/fit, host share policy/takeover, **vector SVG Annotations & Laser Pointer** (`mj.annotate`) | Tier 1 | **Phase 2** |
| 6 | **Chat, Reactions, Captions & Whiteboard** | Plain ephemeral `lk-chat`; no DMs/replies/files; no reactions/raise-hand UI; 15 KiB whiteboard cliff; no room captions or agent-less transcripts | Persistent `MeetingChatMessage` (Everyone/DMs/replies/reactions/MJ Storage files); FIFO Raise-Hand + floating emoji; `lk.transcription` + `MJ: Transcripts`; chunk-free whiteboard + Save Artifact | Tier 1 | **Phase 2** |
| 7 | **Host, Co-Host & Security Controls** | Only `StartMeeting`/`EndMeeting` host check; no mute/request-unmute/stop-video/kick/ban/lock/co-host/passcode; no recording consent modal | Full moderation suite via LiveKit `RoomServiceClient`, targeted "Request Unmute", Kick+Ban, Lock Meeting, Passcode rate-limiter, consent modal + audio chime | Tier 1 | **Phase 3** |
| 8 | **Cloud Recording & Replay Hub** | Stop-time-only egress registration (`fileResults` race); no pause/resume or audio-only option; split History dashboards | `egress_ended` webhook guaranteed registration, Pause/Resume (`MeetingRecordingSegment`), Composite/Audio-only, unified **Meet Home** with synced Video+VTT+Chat replay | Tier 1 | **Phase 4** |
| 9 | **Native AI Companion & Extensions** | Live Call Agent & Notetaker Studio capture via browser audio tap (`NotetakerStudio`); 3+ agent echo spiral; no Polls, Breakout Rooms, or CC barge | Zero-tap Meet → Notetaker/Live Call Agent bridge, 1-click "Add Notetaker", Catch Me Up, 3+ echo damper, Polls, Breakout Rooms, Contact Center barge & RPC Client Tools | Tier 2 *(P5-A/B opt. T1)* | **Phase 5** |

---

## 2. Verified Current-State Reality Audit (`next` @ `dea38d449a`)

Every file path, package version, entity schema, and symbol below was directly inspected in the codebase at `origin/next`.

### 2.1 LiveKit & Media Stack Inventory

| Package | Resolved Lockfile Version | Package Minimums Status | Capabilities Verified Available |
|---|---|---|---|
| `livekit-client` | `2.19.2` | Stale `^2.7.4` in `LiveKitRoomCore`, `ng-livekit-room`, `ng-mj-livekit-room`, `MJExplorer` — raise to `^2.19.2` (`P0-A`) | Simulcast, dynacast, `adaptiveStream`, RPC v2, `sendText`/`streamText`, `sendFile`, Document PiP |
| `livekit-server-sdk` | `2.15.4` | Stale `^2.9.7` in `LiveKitRoomServer` — raise to `^2.15.4` (`P0-A`) | `RoomServiceClient` (`mutePublishedTrack`, `updateParticipant`, `updateSubscriptions`, `removeParticipant`, `updateRoomMetadata`), `EgressClient`, `WebhookReceiver` |
| `@livekit/rtc-node` | `0.13.29` | Match `^0.13.29` in `AI/RealtimeBridge/Providers/LiveKitNative` | Verify RPC v1 vs v2 payload limit, `sendText`/`streamText`/`sendFile`, `setAttributes`, `DisconnectReason` in **Slice P0-A** spike |
| `@livekit/krisp-noise-filter` | `0.4.3` | Aligned | Enhanced Krisp noise filter (LiveKit Cloud license-gated) |
| `@livekit/track-processors` | `0.7.2` | Aligned | `BackgroundBlur`, `VirtualBackground` video track pipeline |

**LiveKit capabilities NOT used anywhere today:** RPC (`registerRpcMethod` / `performRpc`), text and byte streams (`sendText` / `streamText` / `sendFile`), `lk.transcription` captions, `lk.agent.state` attribute, participant/track egress (`AudioOnly` / per-track), `mutePublishedTrack`, `updateSubscriptions`. Every one is already shipped in the installed versions above.

### 2.2 What Already Works Well (Do Not Rebuild)

- **Core Conferencing Room & Dial-In Infrastructure (`V202610032200`):**
  - Core entities `MJ: Meetings` (`__mj.Meeting`) and `MJ: Meeting Participants` (`__mj.MeetingParticipant`) exist (`packages/MJServer/src/resolvers/MeetingResolver.ts`, `meetings/{meetingQueries,meetingMutations,meetingHelpers,meetingTypes}.ts`, `GraphQLMeetingClient` in `@memberjunction/graphql-dataprovider`, `RoomAuthorizationService` in `packages/LiveKitRoomServer/src/room-authorization.ts`).
  - `MeetingDialInService` (`packages/LiveKitRoomServer/src/meeting-dial-in-service.ts`) generates 6-digit CSPRNG PINs with dual IP + caller-number rate limiting.
  - `LiveKitSipTelephonyService` & `LiveKitSipExtension` (`packages/TelephonyAdapters/src/`) handle inbound/outbound SIP trunks and transfers.
- **Storage-Backed Recording Infrastructure (`#7091`):**
  - `packages/MJServer/src/resolvers/meetingRecordingStorage.ts` (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`) resolves S3/GCS/Azure storage accounts from `FileStorageEngine` and builds LiveKit Egress sinks via `driver.GetStorageKey(...)`.
  - `packages/MJServer/src/resolvers/meetingRecordingRegistration.ts` (`RegisterMeetingRecordingFile`) registers `MJ: Files` and stamps `Conversation.RecordingFileID` + `EgressID`.
  - `ExecuteStartMeeting` (`packages/MJServer/src/resolvers/meetings/meetingMutations.ts`) initiates automatic recording when `RecordingPolicy === 'Automatic'`.
- **Canonical Transcript & Notetaker Substrate (`V202612040600`):**
  - `MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments` (`StartMs`, `EndMs`, `AudioChannel`, `SpeakerKey`, `SpeakerLabel`, `SpeakerUserID`, `SpeakerEntityID`, `SpeakerRecordID`, `WordsJSON`, `IsFinal`, `VisibilityScope` RLS), plus `MJ: Notetaker Sessions`, `MJ: Notetaker Notes`, and `MJ: Notetaker Templates` exist in SQL Server & PostgreSQL.
  - **Live Call Agent (`#7477`–`#7491`) & Web Notetaker Studio (`#7400`):** `packages/AI/Agents/src/notetaker/{notetaker-live-agent-cards.ts,notetaker-live-transcript-fastpath.ts}`, `NotetakerStudioComponent`, `NotetakerLiveAgentRailComponent`, `NotetakerActiveSessionService` (`packages/Angular/Explorer/base-application/src/lib/notetaker-active-session.service.ts`), and global header `<mj-notetaker-recording-pill>` (`packages/Angular/Explorer/explorer-core/src/lib/shell/components/header/notetaker-recording-pill.component.ts`).
- **L0/L1 Reusable Media Primitives (`@memberjunction/ai-realtime-client/media`, `@memberjunction/ng-realtime-media`):**
  - `MediaStageComponent` (spotlight, draggable/resizable in-stage PiP, draggable split-view), `CameraCheckComponent` (live webcam preview + live mic meter + device pickers), `MediaControlsComponent`, `MediaTileComponent`, `SharePreviewComponent`, `SharePanelDirective`, and `MediaLayoutPrefs` (via `UserInfoEngine`).
  - **AI Vision & Avatar Attributes (`@memberjunction/ai`):** `packages/AI/Core/src/generic/{realtimeAgentVision.ts,realtimeAgentAvatar.ts}` already define `mj.agentCanSee`, `mj.agentWatches`, and `mj.agentAvatar` pushed server-side via `LiveKitParticipantService`.
- **External Guest Resource-Share Precedent (`MagicLinkService` + `/guest/artifact`):**
  - `packages/MJServer/src/auth/magicLink/MagicLinkService.ts` provides `CreateResourceShareInvite` (`Kind: 'resource-share'`, `IdentityMode: 'anonymous'`).
  - `packages/MJServer/src/operations/ArtifactGuestShareServerOperations.ts` (`ResolveGuestArtifactSnapshotForSession`) demonstrates fail-closed scope-limited anonymous JWT validation, active-inviter enforcement, per-IP/invite rate limiting, and zero leakage outside the pinned resource.
  - `STANDALONE_ROUTE_PATHS` (`packages/Angular/Explorer/explorer-app/src/lib/standalone-routes.ts`) + `PublicArtifactGuestComponent` (`packages/Angular/Explorer/explorer-core/src/app-routing.module.ts`) prove unauthenticated Explorer routes work cleanly alongside `AuthGuard`.
- **Unified Meeting Provider Registry (`#7504`, `@memberjunction/meeting-providers`):**
  - `packages/MeetingProviders/` (`MeetingProviderEngine`, `BaseMeetingProvider`, `BaseTranscriptSource`, `MeetingRecordingSyncService`) drives `ZoomMeetingProvider`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, and `AttachedFileTranscriptSource`, integrated cleanly with `bizapps-tasks` (`MeetingEntityServer.ts`) and `CalendarEventLinks` (`V202610231220`).

### 2.3 LiveKit Protocol, Webhook & Multi-Instance Defect Ledger (`F1`–`F24`)

Findings audited against `origin/next` (`dea38d449a`). Items marked **Confirmed** were directly inspected; items marked **Inferred** must open with a failing reproduction test before implementation.

#### 2.3.1 Messaging Between Agent & Room

| ID | Finding | Status | Verified Location |
|---|---|---|---|
| **F1** | Bot registers no `DataReceived` or `TextStream` listener — never sees room chat or whiteboard | Confirmed | `packages/AI/RealtimeBridge/Providers/LiveKitNative/src/livekit-rtc-node-room.ts` (`wireRoomEvents`) |
| **F2** | Bot calls `publishData(bytes, { reliable: true })` with **no topic**; browser drops untopicked packets | Confirmed | `livekit-rtc-node-room.ts`; `ng-livekit-room` `livekit-room.component.ts` |
| **F3** | Browser checks `LIVEKIT_AGENT_STATE_TOPIC` (`'lk-agent-state'`) in `models.ts`, but no server code sends it or sets `lk.agent.state` | Confirmed | `packages/Angular/Generic/livekit-room/src/lib/models.ts` |
| **F4** | Meeting Controls mute writes `__mj_mute:<id>` text to data channel; nothing handles it (mute is a no-op) | Confirmed | `packages/AI/RealtimeBridge/Providers/LiveKit/src/livekit-meeting-controls.ts` |
| **F5** | Meeting Controls hand-raise (`IngestHandRaise`) has no caller and no UI button | Confirmed | `livekit-meeting-controls.ts` |
| **F6** | Engine's `PostToChat` turn decision only logs a status line — agent cannot answer in chat | Confirmed | `packages/AI/RealtimeBridge/Server/src/ai-bridge-engine.ts` |
| **F7** | No browser-executed client tools exist in rooms (`StartLiveKitAgentRoomSession` accepts no client tool declarations) | Confirmed | `LiveKitAgentRoomCoordinator` (`packages/LiveKitRoomServer/src/livekit-agent-room-coordinator.ts`) |
| **F8** | Whiteboard sends full JSON board via `SendData` with no size check past ~15 KiB packet limit and no late-join initial sync | Confirmed (cliff inferred) | `packages/Angular/Generic/livekit-room/src/lib/whiteboard-sync.ts` |
| **F9** | Chat is ephemeral plain text only — no DMs, replies, reactions, files/images, or persistence | Confirmed | `packages/Angular/Generic/livekit-room/src/lib/components/livekit-chat-panel.component.ts` |

#### 2.3.2 Room Transcripts & Captions

| ID | Finding | Status | Verified Location |
|---|---|---|---|
| **F10** | Rooms have no live `lk.transcription` captions (captions exist only for 1:1 sessions via `RealtimeSessionRuntime`) | Confirmed | `RealtimeSessionRuntime` (`@memberjunction/ai-realtime-client`) |
| **F11** | Bridge engine drops partial transcripts; only finals persist or reach captions | Confirmed | `packages/AI/RealtimeBridge/Server/src/ai-bridge-engine.ts` |
| **F12** | Bridge engine still ignores `ReplacesPrevious`, `Kind: 'narration'`, and `IsThought` (partially wired in 1:1 client sessions, still missing in bridge rooms) | Confirmed | `packages/AI/RealtimeBridge/Server/src/ai-bridge-engine.ts` |
| **F13** | Room transcript rows carry **no timing** (`UtteranceStartMs`/`EndMs` unset), preventing video/recording alignment | Confirmed | `packages/AI/Agents/src/realtime/bridge-room-transcript-sink.ts` |
| **F14** | Human speech is attributed to the *most recent* inbound speaker without populating MJ `UserID` | Confirmed | `ai-bridge-engine.ts`; `bridge-room-transcript-sink.ts` |
| **F15** | A room with no AI agent captures no transcript at all | Confirmed | Scribe is always an AI agent session |

#### 2.3.3 Server, Webhooks, Recording & Contact Center

| ID | Finding | Status | Verified Location |
|---|---|---|---|
| **F16** | **Only LiveKit webhook route is mounted inside `LiveKitSipExtension`** (`POST <rootPath>/webhook`); Meet-only deployments have none, and it handles SIP/room_finished only | Confirmed | `packages/TelephonyAdapters/src/server-extensions/LiveKitSipExtension.ts`; `LiveKitSipTelephonyService.ts` |
| **F17** | Recording storage (`MJ_MEETING_RECORDING_STORAGE_PROVIDER` + `Automatic` trigger on `StartMeeting`) landed in `#7091`, **but** `RegisterMeetingRecordingFile` STILL runs only inside `StopLiveKitRecording`. Async egress finalization (`fileResults` empty at stop time) and host tab-close fail silently with no `egress_ended` handler | Confirmed | `livekit-egress-service.ts`; `meetingRecordingStorage.ts`; `meetingRecordingRegistration.ts` |
| **F18** | Only room-composite MP4 egress is supported (no audio-only M4A or per-track egress) | Confirmed | `packages/LiveKitRoomServer/src/livekit-egress-service.ts` |
| **F19** | Contact Center "recording" only toggles `Interaction.RecordingEnabled` bit — starts no egress | Confirmed | `packages/TelephonyAdapters/src/telephony/interactionLifecycle.ts` |
| **F20** | No Contact Center supervisor listen / whisper / barge capability | Confirmed | Absent across server & telephony |
| **F21** | Docker dev stack (`docker/livekit/`) runs bare `livekit-server` with no `webhook:` config, Redis, or Egress container | Confirmed | `docker/livekit/{docker-compose.yml,livekit.yaml}` |

#### 2.3.4 Multi-Instance MJAPI Correctness

| ID | Finding | Status | Verified Location |
|---|---|---|---|
| **F22** | `GetLiveKitRoomTurnState` reads in-process memory (`roomRosters`), returning `null` when LB routes 1s browser polls to another MJAPI | Inferred | `livekit-agent-room-coordinator.ts` |
| **F23** | `StopLiveKitAgentRoomSession` checks in-process `GetRoomForBridge` *before* `AuthorizeRoomAccess` (skipping auth cross-host!) and only marks DB `Disconnected` without removing the live bot from LiveKit | Confirmed | `packages/MJServer/src/resolvers/RealtimeBridgeResolver.ts`; `ai-bridge-engine.ts` |
| **F24** | Inbound SIP `claimRoom` uses an in-process `Set`, and a 1.5s polling loop runs on every instance, allowing two MJAPIs to double-start agents on one call | Inferred | `LiveKitSipTelephonyService.ts`; `LiveKitSipExtension.ts` |

#### 2.3.5 LiveKit SDK Library Facts & Audit Corrections

- **RPC v1 Payload Ceiling:** `livekit-client` `2.19.2` supports RPC v2 over streams, while `@livekit/rtc-node` `0.13.29` shows no confirmed v2 support; bot ↔ browser RPC assumes `MAX_V1_PAYLOAD_BYTES = 15360` (15 KiB) with transparent text-stream spill until verified in **Slice P0-A**.
- **`lk.` vs `mj.` Namespace:** LiveKit reserves `lk.*`; legacy MJ topics use `lk-*` (hyphen). All new MJ names live under `mj.*`; browsers read both `lk-*` and `mj.*` for one release.
- **`canUpdateOwnMetadata` Grant Policy:** `LiveKitTokenService.buildGrant()` (`packages/LiveKitRoomServer/src/livekit-token-service.ts`) mints **all** tokens (including `MintBotToken`) without `canUpdateOwnMetadata`, pushing `mj.agentAvatar` / `mj.agentCanSee` / `mj.agentWatches` server-side via `RoomServiceClient.updateParticipant`. Setting `lk.agent.state` on every speech transition requires selective bot-only `canUpdateOwnMetadata` (`Decision D7`) or rate-safe updates.
- **Worker Thread Media Plane (`MJ_LIVEKIT_WORKER_MEDIA=on`):** `LiveKitWorkerRoomClient` (`packages/AI/RealtimeBridge/Providers/LiveKitNative/src/livekit-worker-room-client.ts`) runs the native room in a `worker_threads.Worker`. **Every new `NativeRoomModule` method and event must cross `MediaWorkerCommand` / `MediaWorkerEvent`** (`media-worker-types.ts`), including correlated worker → main-thread RPC invocation forwarding that respects RPC timeouts.
- **E2EE Passphrase Rooms:** Server bots and composite Egress lack the client-only passphrase. In E2EE rooms, UI must disclose that AI agents, server captions, and cloud recording are unavailable, and the server must refuse agent/egress joins cleanly rather than processing noise.

### 2.4 UX, Guest Access, Reliability & AI Silo Gaps

1. **Split Entry & Fake Pre-Join (`MeetingsResource` vs `LiveKitRoomResource` vs `LiveKitPreJoinComponent`):**
   - `metadata/applications/.meet-application.json` lists `"Meetings"` (`MeetingsResource`) and `"Live Room"` (`LiveKitRoomResource`).
   - `MeetingsResource` renders `mj-meeting-lobby` (`packages/Angular/Generic/mj-livekit-room/src/lib/meetings/meeting-lobby.component.ts`), which draws a **static placeholder saying `"Camera is enabled"`** instead of `<mj-camera-check>`, omits speaker test, device selectors, and `UserInfoEngine` persistence, and passes `Mode="join"` into `mj-livekit-agent-room` (which hides `EnableAgentManagement` via `@if (Mode === 'agent' && ...)` and leaves `ShowWhiteboard`, `EnableRecording`, `EnableNoiseFilter`, `EnableBackgroundEffects` at `false`).
   - `LiveKitRoomResource` refuses to start an ad-hoc human call without selecting an AI agent first.
2. **External Guest Lockout & Missing Core `MJ: Meetings` DB RLS:**
   - `MeetingResolver` enforces `@RefuseScopeLimitedPrincipals()`; `RoomAuthorizationService` Rule 1 rejects non-`MJ: Users`.
   - Crucially, **`V202610032200` granted the `UI` role `CanRead = 1` on `MJ: Meetings` and `MJ: Meeting Participants` with ZERO Native DB RLS filter** — relying solely on `MeetingResolver` `MyMeetings` checks (`Data Explorer` / raw `RunView` leaks rows across users today!).
3. **Media Presets, Reliability & Ergonomics:**
   - `DEFAULT_SPEECH_ROOM_OPTIONS` (`LiveKitRoomCore/src/livekit-room-controller.ts`) omits `adaptiveStream: true`, `dynacast: true`, video `simulcast: true` / 720p30 capture defaults, and `screenShareEncoding`.
   - `LiveKitScreenShare` (`livekit-screen-share.ts`) defaults `IncludeAudio: false` (`ScreenShareAudio` never captured), sets no `contentHint`, and has no annotation/zoom support.
   - Missing: `ondevicechange` Bluetooth disconnect recovery, `getStats()` diagnostics HUD, local muted-speech RMS detector, focus-guarded shortcuts, Gallery pagination (9/16/25), Hide Non-Video, Host Spotlight, and L3 Explorer-wide Floating PiP.
4. **BizApps Interop & AI Companion Silos:**
   - `MJ: Meeting Providers` (`metadata/meeting-providers/.meeting-providers.json`) lacks `MJMeetProvider`, preventing `bizapps-tasks` / `bizapps-collaboration` / `bizapps-committees` from creating MJ Meet links natively.
   - Live Call Agent & Notetaker Studio depend on local screen-tap audio capture instead of consuming live MJ Meet room transcripts natively.

---

## 3. Core MJ (`__mj.Meeting`) vs. `bizapps-tasks` (`__mj_BizAppsTasks.Meeting`) Schema Architecture

### 3.1 Cross-Repo Schema Reality Audit

Two distinct `Meeting` entities exist in the MemberJunction ecosystem today, serving fundamentally different bounded contexts:

| Aspect | Core `__mj.Meeting` (`"MJ: Meetings"`, `V202610032200`) | BizApps Tasks `__mj_BizAppsTasks.Meeting` (`"MJ_BizApps_Tasks: Meetings"`, `v1.14`–`v1.18`) |
|---|---|---|
| **Package / Layer** | Core MJ Platform (`__mj`, v6.2+) — ships with every MJ install (no BizApps required) | `bizapps-tasks` OpenApp (`__mj_BizAppsTasks`) — depends downward on `mj-bizapps-common` & Core `__mj` |
| **Core Purpose** | **LiveKit Video/Voice Conferencing Room & Call Bridge** (`RoomName`, `HostUserID`, `AllowPhoneDialIn`, `DialInPhoneNumberID`, `DialInCode`, `RecordingPolicy`, `ConversationID`, `Participant`: `User`\|`AIAgent`\|`ExternalEmail/Phone`) | **Business & Calendar Meeting Record** (`MeetingType`, `MeetingSeries` RRULE recurrence, `TimeZone`, `LocationType`, `OrganizerPersonID`, `Visibility` `Standard`\|`Private` RLS, `MeetingAttendee` RSVP + Attendance, `MeetingAgendaItem`, `MeetingNote`, `MeetingDecision`, polymorphic `MeetingLink`, `MeetingCalendarSyncService` → `__mj.CalendarEventLink`, `TaskMeetingNotetaker`, `MeetingTaskSuggestionService`) |
| **Downstream Dependents** | `MeetingResolver`, `RoomAuthorizationService`, `MeetingDialInService`, `MeetingsResource`, `realtime-deterministic.checks.ts` | `bizapps-committees` (`V202611281200` **dropped `Committees.Meeting`** to build `MeetingGovernance` 1:1 over `Tasks.Meeting`), `bizapps-collaboration` (`space-meetings.ts` + Space chats), Chief of Staff wake & task suggestions |
| **Upward Core Convergence (`#7139`)** | Already sits in Core `__mj` alongside `Interaction`, `PhoneNumber`, `Conversation`, `Transcript` | Already dropped local `VideoProvider` (`V202612051000`) and local `TranscriptFileID` (`V202612031600`) to point upward at Core `__mj.MeetingProvider`, `__mj.Transcript`, and `__mj.NotetakerSession` |
| **Current Security Posture** | `UI` role has `CanRead = 1` with **NO Native DB RLS filter** (gap!) | Strict attendee-only Native DB RLS (`Tasks: Visible Meetings`) enforcing `Visibility = 'Private'` |

**Governing Constraints:**
1. **OpenApp Dependency Rule:** Core MJ must run cleanly standalone with **zero dependency** on `bizapps-tasks` or `bizapps-common` (`Person`, `Organization`).
2. **`PUBLISH_NO_BREAK_POLICY.md` (`packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`):** Both Core MJ `v6.x` and `bizapps-tasks` `v6.x` are published major eras. Dropping or renaming either `Meeting` table/entity/column is **forbidden within v6.x** (additive changes + metadata deprecation only).

### 3.2 Schema Options Compared

| Option | Architectural Model | Tradeoffs | Verdict |
|---|---|---|---|
| **Option A: Clean Two-Layer Split ("Conferencing Room" in Core vs. "Business Meeting" in `bizapps-tasks`) + Nullable `CoreMeetingID` FK** | **Core `__mj.Meeting`** = Zoom-the-Video-Room (ad-hoc/simple scheduled LiveKit rooms, `/meet/<code>`, waiting room, passcode, dial-in, moderation, egress recordings, transcripts).<br>**`bizapps-tasks.Meeting`** = Canonical Business/Calendar Meeting (RRULE series, agendas, notes, decisions, task links, calendar delta sync) with an **immediate additive nullable FK `CoreMeetingID UNIQUEIDENTIFIER NULL REFERENCES __mj.Meeting(ID)`**.<br>**Single Bridge:** **`MJMeetProvider`** inside Core `MJ: Meeting Providers`. | **Zero schema duplication** (no Core agendas/series/tasks); respects OpenApp dependency boundaries; enforces real DB referential integrity for `0..1` optional room attachment without forcing `IS-A` phantom LiveKit rooms on InPerson/Phone/Zoom/Teams rows; obeys `PUBLISH_NO_BREAK_POLICY.md`. Paired with L0/L1/L2 embeddable widgets for tight UI tie-in. | **LOCKED / APPROVED (`D10`)** |
| **Option B: Promote Business Meetings into Core `__mj` & deprecate `bizapps-tasks.Meeting`** | Move series, agendas, notes, decisions into `__mj` during v6.x. | Core cannot foreign-key `bizapps-common.Person` or `bizapps-tasks.Task`; forces churn across 3 BizApps repos that just converged onto `Tasks.Meeting`; `v6.x` forbids dropping `Tasks.Meeting` anyway, leaving two overlapping business schemas alive for years. | Reject |
| **Option C: Move All Meet Rooms into `bizapps-tasks` & deprecate Core `__mj.Meeting`** | Require `bizapps-tasks` for MJ Meet calls. | Violates OpenApp layering (`MeetingResolver`, `LiveKitRoomServer`, SIP dial-in, and Contact Center are Core MJ); breaks `PUBLISH_NO_BREAK_POLICY.md`; forces `Person` setup for casual calls/guest knocks. | Reject |

### 3.3 The Locked Option A Two-Layer Contract (`CoreMeetingID` Nullable FK + Zero Drift)

> **Why Nullable FK (`CoreMeetingID`) instead of MJ `IS-A` (`ParentID`) Inheritance:** In MemberJunction, `IS-A` (`ParentID`) is mandatory 1:1 PK-sharing inheritance (`Child.ID = Parent.ID`). Making `bizapps-tasks.Meeting` an `IS-A` child of `__mj.Meeting` cannot be optional — every In-Person, Phone, Zoom, Teams, or Google Meet row would be forced to mint a phantom `__mj.Meeting` LiveKit room row, and retrofitting `ParentID` onto a published `v6.x` table violates `PUBLISH_NO_BREAK_POLICY.md`. Adding nullable **`bizapps-tasks.Meeting.CoreMeetingID UNIQUEIDENTIFIER NULL REFERENCES __mj.Meeting(ID)`** models optional `0..1` composition cleanly, stays 100% additive, enforces true database referential integrity, and integrates directly into the UI.

To lock Option A cleanly across `#7041` so SWF builders never drift into rebuilding `bizapps-tasks`:

1. **Strict Scope Fence on Core `__mj.Meeting` (Conferencing Room Only):**
   - Core `__mj.Meeting` **ONLY** gains live LiveKit room-transport & Zoom-call columns: `JoinCode`, `AccessPolicy`, `WaitingRoomEnabled`, `PasscodeHash`, `ChatPolicy`, `ScreenSharePolicy`, `LockState`, `TranscriptID`, `CaptionsFileID`, and optional nullable provenance (`SourceEntityID`, `SourceRecordID` — populated when provisioned upstream by `bizapps-tasks` or another app!).
   - Core MJ **DOES NOT** build `MeetingSeries` (RRULE recurrence), `MeetingAgendaItem`, `MeetingNote`, `MeetingDecision`, `MeetingLink`, or two-way `CalendarSyncState` delta sync. For standalone MJ Core deployments without `bizapps-tasks`, Core Meet provides *Meet Now*, *Join by Code*, simple single-slot *Schedule / Book a Room* (via the reusable L0/L1/L2 scheduling widget), and a stateless RFC-5545 `.ics` invite download / email attachment.
2. **Immediate Companion Schema Addition in `bizapps-tasks` (`CoreMeetingID` FK) + `MJMeetProvider` (`P3-E`):**
   - **Immediate Additive Migration in `bizapps-tasks` (`migrations/v6/` + `pg-migrate-v2` `migrations-pg/v6/`):** Add **`CoreMeetingID UNIQUEIDENTIFIER NULL REFERENCES __mj.Meeting(ID)`** (plus filtered nonclustered index `IX_Meeting_CoreMeetingID` `WHERE CoreMeetingID IS NOT NULL`) to `__mj_BizAppsTasks.Meeting`, regenerate CodeGen ORM properties (`CoreMeetingID`, `CoreMeeting`), and expose the typed relationship in Explorer & BizApps forms.
   - Seed `MJMeet` (`Code: 'MJMeet'`, `MeetingDriverClass: 'MJMeetProvider'`, `TranscriptDriverClass: 'MJMeetTranscriptSource'`) in `metadata/meeting-providers/.meeting-providers.json` and `MEETING_PROVIDER_IDS.MJ_MEET` (`packages/MJCoreEntities/src/custom/meetingProviderConstants.ts`).
   - Extend `BaseMeetingProvider` (`packages/MeetingProviders/src/base/base-meeting-provider.ts`) with `public get RequiresProviderCredentials(): boolean { return true; }` (mirroring `BaseTranscriptSource.RequiresProviderCredentials`, already used by `AttachedFileTranscriptSource`), so `MJMeetProvider` returns `false` and never demands external OAuth tokens to create an internal LiveKit room! (`ConnectedAccountProvider` on `__mj.MeetingProvider` is already nullable.)
   - **End-to-End Bidirectional Sync:**
     - Scheduling/updating/cancelling a meeting (or recurring series occurrence) in **`bizapps-tasks`** (or `bizapps-collaboration` / `bizapps-committees`) with `MeetingProvider = MJ Meet` invokes `MeetingEntityServer` → `MJMeetProvider.CreateMeeting/UpdateMeeting/DeleteMeeting`, which creates/updates/cancels Core `__mj.Meeting` (stamping `SourceEntityID`/`SourceRecordID` back to `MJ_BizApps_Tasks: Meetings`) and stamps **`CoreMeetingID = coreMeeting.ID`**, `VideoMeetingID = coreMeeting.ID` (backward-compat string provider ID), `VideoJoinURL = https://<app>/meet/<joinCode>`, and `DialInDetails`.
     - Post-meeting, `MJMeetTranscriptSource` hands Core `__mj.Transcript` and MJ Storage recording URLs back to `bizapps-tasks` (`MeetingTranscript` → `MeetingNote` → `MeetingDecision` → `FieldSuggestion` task proposals) with zero OAuth polling errors.
3. **Tight Bidirectional UI Tie-In & Deduplicated Discovery (`Meet` ↔ `bizapps-tasks` & Any App):**
   - **Inside `bizapps-tasks` (and `bizapps-committees` / `bizapps-collaboration`):** Whenever `CoreMeetingID` is populated on a Business Meeting, its detail/form surface embeds the reusable L2 **`<mj-meet-embed-card>`** (`P3-F`) displaying live room status (`Scheduled` / `Live Now` / `Recording Ready`), 1-click **"Start / Join MJ Meet"**, **"Copy Guest Link"**, dial-in pill, and 1-click **"Open Synced Replay"** after the call ends; when no room is attached yet, offer a 1-click **"Attach MJ Meet Room"** action backed by `<mj-meet-schedule-panel>`.
   - **Inside Core MJ Meet Home (`P4-C`):** If `bizapps-tasks` is installed (checked safely via metadata entity existence, zero compile-time BizApps dependency!), upcoming scheduled meetings merge Core rooms + `bizapps-tasks` MJ Meet calls deduplicated cleanly by `coreMeeting.ID === bizappsMeeting.CoreMeetingID` (falling back to `VideoMeetingID` for legacy rows) — never showing two tiles for one call — and render an **"Open Business Meeting (Agenda & Notes)"** jump link whenever `SourceEntityID`/`SourceRecordID` is set.
   - During or after an ad-hoc MJ Meet call when `bizapps-tasks` is installed, offer a 1-click **"Save to BizApps Meetings (Add Agenda / Follow-ups)"** action creating a linked `MJ_BizApps_Tasks: Meetings` row with `CoreMeetingID = coreMeeting.ID` and `VideoMeetingID = coreMeeting.ID`.
4. **Core Security Hardening & Explorer Nav Disambiguation:**
   - **Close `V202610032200` RLS Gap:** Add Native DB RLS filters (`HostUserID = '{{UserID}}'` OR participant `UserID = '{{UserID}}'`) on `__mj.Meeting`, `__mj.MeetingParticipant`, `MeetingWaitingRoomEntry`, `MeetingChatMessage`, and `MeetingRecordingSegment` so confidential meetings are protected identically across `MeetingResolver`, `RunView`, and Data Explorer.
   - **App Nav Naming:** Update `metadata/applications/.meet-application.json` default nav item label from `"Meetings"` → **`"Meet Home"`** (`MeetingsResource`) so users never confuse the conferencing client (**Meet → Meet Home**) with BizApps' calendar/agenda app (**Meetings**, `14C40AAC-D873-4206-9735-8EC26A72FADF`). *(Physical table rename `Meeting` → `ConferencingRoom` is cleanly deferred to the `v7.0` era boundary per `PUBLISH_NO_BREAK_POLICY.md`.)*

---

## 4. End-to-End Technical Architecture & Layering Blueprint

### 4.1 UI Layering Compliance (`L0 → L1 → L2 → L3`)

Per [`guides/UI_LAYERING_GUIDE.md`](../../guides/UI_LAYERING_GUIDE.md), all UI and runtime code obeys strict layer boundaries:

| Layer | Packages | Strict Rules & Responsibilities |
|---|---|---|
| **L0: Pure Logic, Transport & Embeddable Scheduling/Card Primitives** | `@memberjunction/livekit-room-core`<br>`@memberjunction/ai-realtime-client/media`<br>`@memberjunction/ai-bridge-livekit` | Zero Angular, zero `@angular/router`, zero MJ entity/GraphQL imports (directly consumable by Angular, React/JSX `MJ: Components` / Skip `ComponentSpec`, and AI agents). Owns `LiveKitRoomController`, canonical `mj.*` wire registry, adaptive `RoomOptions` presets, `GetConnectionStats()` WebRTC reader, `RoomCall` 15 KiB spill RPC helper, chunked `TextStream`/`ByteStream` helpers, normalized SVG annotation geometry (`0..1`), paginated/speaker-first tile sorting, `RaiseHand` timestamped queue state, WebAudio mute-speech RMS monitor & speaker test tone generator, focus-guarded shortcut bindings, **AND the reusable Meeting Scheduling & Embed Engine (`P3-F`)**: `MeetingScheduleDraft` validation, timezone/slot/duration builders, passcode & `/meet/:code` invite formatters, RFC-5545 `.ics` builder (`BuildMeetingIcs()`), one-tap `tel:` dial-in formatter, and pure `MeetingEmbedCardViewModel` state resolver (`Scheduled` \| `StartingSoon` \| `Live` \| `Ended` \| `RecordingReady`). |
| **L1: Generic Room, Scheduling & Embed Widgets** | `@memberjunction/ng-realtime-media`<br>`@memberjunction/ng-livekit-room` | Angular UI only — NO `@memberjunction/core`, NO `@memberjunction/ng-shared`, NO `@angular/router`. Communicates strictly via `@Input()` state and cancelable `Before*` / `After*` `@Output()` events (100% design-token & `mjButton` compliant). Owns in-call room widgets (`<mj-camera-check>`, `<mj-media-stage>`, `<mj-media-annotation-overlay>`, `<mj-livekit-chat-panel>`, `<mj-livekit-participants-panel>`, `<mj-livekit-captions-panel>`, `<mj-livekit-diagnostics-drawer>`, Recording Consent Modal) **AND Reusable Scheduling & Embed Widgets (`P3-F`)**:<br>• **`<mj-meeting-scheduler-widget>`** — drop-in scheduling form/drawer/popover (title, date/time/timezone, duration chips, access/waiting-room/passcode/recording/dial-in policies, guest invitees, instant vs scheduled mode, `.ics` download).<br>• **`<mj-meeting-card-widget>`** — compact or expanded embeddable meeting info card (live status pill, countdown, participant count, host/attendees, copy `/meet/:code` link, dial-in chip, primary `Start` / `Join` / `Watch Replay` CTA).<br>• **`<mj-quick-meet-widget>`** — compact 1-card/1-bar launcher (`Meet Now`, `Join by Code`, `Schedule`) embeddable in sidebars, record headers, channels, or dashboards.<br>Preserves `lk-*` read compat for 1 release. |
| **L2: MJ-Bound Composites & Dashboard Parts** | `@memberjunction/ng-mj-livekit-room`<br>`@memberjunction/ng-conversations` | Connects L1 widgets to MJ GraphQL (`GraphQLMeetingClient`, `GraphQLLiveKitClient`), `UserInfoEngine.Instance` (`MJ: User Settings`, never `localStorage`), `FileStorageEngine` chat attachments, `MJ: Transcripts`, and Notetaker/Live Call Agent Cards Rail (`mj-notetaker-live-agent-rail`). All data methods accept `[Provider]="ProviderToUse"`. **Unifies `mj-meeting-lobby` to wrap `<mj-camera-check>` + real `MediaPreview`**, deleting the fake placeholder. Provides `<mj-meeting-replay>` (`MJStorageMediaPlayerComponent` + synced transcript/VTT/chat/whiteboards) **AND MJ-Bound Scheduling/Embed Composites (`P3-F`)**:<br>• **`<mj-meet-schedule-panel>`** — wraps `<mj-meeting-scheduler-widget>`, persists Core `__mj.Meeting`, optionally stamps `SourceEntityID`/`SourceRecordID` (and links `bizapps-tasks.Meeting.CoreMeetingID`), and dispatches `.ics` invites via `CommunicationEngine`.<br>• **`<mj-meet-embed-card>`** — wraps `<mj-meeting-card-widget>` bound to `MeetingID`/`CoreMeetingID` with live room status & 1-click Start/Join/Copy Link/Replay actions (used in Meet Home, `bizapps-tasks`, CRM, Committees, Collaboration, Chat).<br>• **Dashboard / Home Parts (`@RegisterClass(BaseDashboardPart, ...)` with string literals + `MJ: Components`):** `MeetQuickLaunchWidget` and `MeetUpcomingMeetingsWidget` drop cleanly into the MJ Home Card Grid, Golden Layout dashboards, and Skip-generated `ComponentSpec` dashboards! |
| **L3: Explorer Surface & Shell** | `@memberjunction/ng-base-application`<br>`@memberjunction/ng-explorer-core`<br>`@memberjunction/ng-explorer-app`<br>`metadata/applications/.meet-application.json` | Owns routes, `NavigationService`, and Explorer chrome. **1)** Consolidates Meet landing into unified **Meet Home** (`MeetingsResource` composed directly out of the L2 `<mj-meet-schedule-panel>`, `<mj-meet-embed-card>`, `<mj-quick-meet-widget>`, Upcoming deduplicated w/ BizApps via `CoreMeetingID`, and Replay Hub; `LiveKitRoomResource` routed cleanly into it). **2)** Mounts unauthenticated standalone routes `/meet/:code` and `/guest/meet` in `STANDALONE_ROUTE_PATHS` outside `AuthGuard`. **3)** Provides **`MeetActiveSessionService`** (`@memberjunction/ng-base-application`, mirroring `NotetakerActiveSessionService`) + global **`<mj-meet-floating-pip>`** in `shell.component.html` + optional `documentPictureInPicture` browser popout so calls stay alive when browsing Data Explorer, CRM, or Tasks! |

### 4.2 Design Principles & Canonical LiveKit Wire Contract

**Six Design Principles:**
1. **Use LiveKit's standards where one exists** (`lk.transcription`, `lk.agent.state`, RPC) so LiveKit tooling and recordings interoperate natively; reserve `mj.*` for MJ-specific semantics.
2. **Single naming registry:** Every topic, RPC method, and attribute is a constant in `@memberjunction/livekit-room-core` mirrored by `@memberjunction/ai-bridge-livekit`, enforced identical by a parity unit test. Legacy `lk-*` topics stay readable for 1 minor release with a deprecation changeset on later removal.
3. **State goes in attributes, events go in streams/messages:** Anything a late joiner must immediately converge to (agent state, raised hands, spotlight, lock, recording banner, turn state) lives in Participant/Room attributes. Ephemeral events and unbounded text (chat deltas, captions, annotations, whiteboard snapshots) travel as streams/messages.
4. **The room is the transport, not the authority:** Recording, mute, lock, waiting room admission, and co-host promotion are strictly authorized server-side in MJServer against verified `UserInfo` — browsers *request*; the server decides.
5. **Fix multi-instance state via LiveKit & DB leases, never sticky load balancing:** Use `RoomServiceClient.removeParticipant`, LiveKit attributes, idempotent webhooks, and `LiveKitRoomRegistry` CAS claims.
6. **Everything behind SDK seams:** `ILiveKitRoomSdk` / `FakeLiveKitRoomSdk` (bot), `NativeRoomModule` + `MediaWorkerCommand`/`Event` (rtc-node worker IPC), and `LiveKitRoomController` (browser + preview controller no-ops) keep unit tests network-free.

**Canonical Protocol Table:**

| Mechanism | Wire Name / Attribute | Producer → Consumer | Purpose & E2EE Behavior |
|---|---|---|---|
| **LiveKit Text Stream** | `lk.transcription` | Server Bot / STT Scribe → Browsers | Live captions (`lk.segment_id`, `lk.transcribed_track_id`, `lk.transcription_final`). **Disabled in E2EE** with disclosure. |
| **LiveKit Attr** | `lk.agent.state` | AI Bot (or Server) → Browsers | `initializing` \| `listening` \| `thinking` \| `speaking` (late-join visible). |
| **MJ Text Stream** | `mj.chat` | Any Participant / Bot ↔ Room | Unbounded streaming chat envelope `{ id, scope: 'everyone'\|'dm', toIdentity?, replyToId?, text, fileRefs?, reaction? }`. Mirrored to `MeetingChatMessage`. Encrypted in E2EE. |
| **MJ Text Stream** | `mj.whiteboard` | Browser / Bot ↔ Room | Unbounded snapshot & `mj.whiteboard.syncReq` late-join sync (removes 15 KiB limit). |
| **MJ Text Stream / Data** | `mj.annotate` | Authorized Annotator ↔ Room | Normalized `0..1` SVG strokes & auto-fading laser pointer tied to active screen share SID. |
| **MJ Data Packet** | `mj.reaction` | Any Participant → Room | Ephemeral floating emoji burst `{ emoji, id, sentAt }`. |
| **MJ Text Stream** | `mj.tools.declare` | Browser → Bot | Tool declarations (`<= 64` tools / `256 KB` exceeding 15 KiB RPC limit). |
| **LiveKit RPC (`RoomCall`)** | `mj.tool.invoke` | Bot → Owning Browser | Executes local client tool via `ExecuteClientTool`; payloads `> 15 KiB` spill transparently to a correlated text stream. |
| **Participant Attr** | `mj.handRaised` | Server (`updateParticipant`) → Room | Empty or ISO-8601 timestamp enabling exact FIFO Raise-Hand Queue ordering across peers & late joiners. |
| **Participant Attrs** | `mj.coHost`, `mj.agentCanSee`, `mj.agentWatches`, `mj.agentAvatar` | Server (`updateParticipant`) → Room | Co-host privilege indicator & AI vision/avatar status (`agent*` already live in `@memberjunction/ai`). |
| **Participant Attr** | `mj.turn` | Bot → Browser | Compact multi-agent floor state snapshot replacing the 1s `GetLiveKitRoomTurnState` GraphQL poller (`F22`). |
| **Room Metadata** | `mj.roomState` | Server (`updateRoomMetadata`) → Room | `{ recording, recordingKind, lockState, sharePolicy, allowAnnotations, chatPolicy, spotlightIdentities, waitingCount }`. |
| **Byte Stream** | `mj.vision.attachment` | Participant → AI Agent | Ephemeral image/screenshot drop directly to model vision input (`mj.config.cjs` size cap). Persistent files upload to `MJ: Files`. |
| **Text Stream** *(Tier 2)* | `mj.poll`, `mj.broadcast` | Host Server/Client → Room(s) | Live poll events and host cross-breakout-room announcements. |

### 4.3 External Guest Join, Pre-JWT Waiting Room & RLS Security Model

Zoom's benchmark external guest flow is: *click `/meet/<code>` → test cam/mic → enter display name → wait in Waiting Room → admit → join call with zero workspace leakage*. Security rule: **an un-admitted guest must NEVER possess a LiveKit `roomJoin` JWT for the active room**, and an **admitted guest must NEVER pass `IsScopeLimitedPrincipal()` checks on internal GraphQL resolvers**.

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

**Security Invariants (`../../guides/FIELD_LEVEL_SECURITY_GUIDE.md`):**
1. **`MeetingResolver` stays locked:** `@RefuseScopeLimitedPrincipals()` stays intact on internal `MeetingResolver`.
2. **Dedicated Guest Operations (`GuestMeetingResolver`):** Modeled strictly on `ResolveGuestArtifactSnapshotForSession` (`packages/MJServer/src/operations/ArtifactGuestShareServerOperations.ts`): validates `sessionUser.IsMagicLinkAnonymous === true`, `MagicLinkScope.ResourceType === 'MJ: Meetings'`, exact `UUIDsEqual(scope.ResourceID, meetingID)`, non-ephemeral production signing keys, active inviter status, `!LockState`, `BannedAt == null`, and strictly server-derived `HostUserID`.
3. **Host-Only Server Authority:** `MuteParticipant`, `MuteAll`, `RequestUnmute`, `StopParticipantVideo`, `RemoveAndBanParticipant`, `PromoteToCoHost`, `LockMeeting`, `AdmitWaitingRoomEntry`, `DenyWaitingRoomEntry`, `EndMeeting`, and `StartLiveKitRecording` all verify `IsUserHostOrCoHost(meeting, callerUser)` server-side.
4. **Waiting Room Isolation:** While `Status === 'Waiting'`, the guest holds only a Guest Session JWT and cannot touch LiveKit media, captions, or room chat (receiving only Host lobby replies).

### 4.4 Adaptive Media, Cloud Egress Recording & Transcript Unification

- **Adaptive Media Defaults & Reliability:** Upgrade `DEFAULT_SPEECH_ROOM_OPTIONS` (`LiveKitRoomCore/src/livekit-room-controller.ts`) with `adaptiveStream: true`, `dynacast: true`, 720p30 capture defaults, `simulcast: true` (`h180` + `h360` layers), `screenShareEncoding: VideoPresets.h1080.encoding`, `backupCodec: true`, `stopMicTrackOnMute: false`. Pair with Krisp-to-OSS-RNNoise automatic fallback (`livekit-effects.ts`), `ondevicechange` Bluetooth disconnect fallback + toast, local muted-speech RMS detection, and on-demand `GetConnectionStats()` HUD.
- **Webhook & Guaranteed Recording (`ApiRoute('/livekit/webhook')`):** Extract webhook from `LiveKitSipExtension` into `@memberjunction/livekit-room-server` / `@memberjunction/server` mounted exclusively via `ApiRoute()` (`check:api-root` compliant). Validate signature with `WebhookReceiver`, return HTTP `200` immediately, and dispatch idempotently to SIP, `LiveKitRoomRegistry`, and Recording handlers. `egress_ended` calls `RegisterMeetingRecordingFile` idempotently on `EgressID` (fixing `F17`) or logs failed egress errors.
- **Pause/Resume via `MeetingRecordingSegment` & Recording Consent:** Clicking Pause cleanly stops the active egress (`Status = 'Paused'`) and Resume starts a new `SegmentIndex`, playing sequentially as a continuous playlist with chapter markers in Replay Hub (no heavy FFmpeg concatenation pipeline needed in v1). Enforce `RecordingPolicyService` + `mj.roomState.recording` consent modal/chime per [`livekit-recording-governance.md`](livekit-recording-governance.md).
- **Canonical Transcript Unification (`MJ: Transcripts` + `MJ: Transcript Segments`):** Stamp `UtteranceStartMs`/`EndMs` relative to room start, map `SpeakerUserID` via `ParseParticipantIdentity`, persist to `MJ: Transcripts` (`SourceKind = 'LiveKit'`) + `MJ: Transcript Segments` (keeping `Conversation Details` synchronized where linked), and emit a `.vtt` WebVTT sidecar to `MJ: Files` on `egress_ended`.

### 4.5 Native AI Companion & Contact Center Primitives

- **Zero-Tap Notetaker & Live Call Agent Bridge:** Rather than opening fragile browser tab audio loopback (`getDisplayMedia`) inside MJ Meet, MJ Meet streams attributed room transcripts directly into `NotetakerLiveAgentCards` Two-Level Cards Rail (`packages/AI/Agents/src/notetaker/`) + optional opt-in server `BaseSpeechToText` scribe (`Decision D6`) when no voice agent is in the room, enabling 1-click **"Add AI Notetaker"**, private **"Catch me up"** late-joiner summary, and automatic post-meeting recap artifact + `bizapps-tasks` follow-up task creation.
- **Diarized Peer-Echo Damper (`realtime-session-lifecycle-and-followups.md` #1):** Gate `AIBridgeEngine.evaluateUserTurnForAgent` so agents absorb peer `agent-*` context and respect barge-in without auto-responding to each other, preventing 3+-agent echo cascades.
- **Contact Center (`F19`, `F20`, `F18`):** Wire `interactionLifecycle.ts` automatic audio-only M4A egress; implement Supervisor **Listen** (hidden subscribe-only token), **Whisper** (`updateSubscriptions` unsubscribing caller from supervisor audio), and **Barge** (`updateSubscriptions` enabling caller hear-supervisor) primitives in LiveKit for `bizapps-contact-center`.
- **Browser Client-Tool RPC Security (`F7`):** `RoomCall` wraps RPC + >15 KiB text-stream spill. Because model speech is heard by **everyone in the room**, local browser tools (running with one user's privileges) are offered **only while the room has `<= 1` human** (auto-withdrawn with notification when a 2nd human joins), expanding later only to explicitly declared `RoomSafe` shared-state tools (`../../guides/FIELD_LEVEL_SECURITY_GUIDE.md`).

### 4.6 Dual-DB Schema Evolution (`migrations/v6/` + `migrations-pg/v6/`)

All migrations obey SQL Server (`migrations/v6/`) + **`pg-migrate-v2`** (`migrations-pg/v6/`) parity, `NEWSEQUENTIALID()`, explicit constraint names, `mj sync push` before `mj codegen`, zero literal `Sequence` values in `EntityField` INSERTs, and strict **Option A scoping** (`PUBLISH_NO_BREAK_POLICY.md`):

| Target | Additive Columns / Entities | Purpose | Phase |
|---|---|---|---|
| `LiveKitRoomRegistry` *(new)* | `ID`, `RoomName` *(UQ)*, `HostInstanceID`, `OwnerUserID`, `SessionBridgeCount`, `SipClaimedBy`, `SipClaimExpiresAt`, `TurnStateJSON`, `RoomStateJSON`, `UpdatedAt` | Cluster-wide SIP CAS leasing (`F24`), push turn/room state (`F22`), cross-host state | **Phase 0 (`P0-D`)** |
| `Meeting` *(additive columns, Core `__mj`)* | `JoinCode` *(NVARCHAR(32) UQ indexed)*, `AccessPolicy` *(`WorkspaceOnly`\|`InvitedOnly`\|`AnyoneWithLink`\|`WaitingRoom`)*, `WaitingRoomEnabled` *(BIT)*, `PasscodeHash` *(NVARCHAR(128))*, `ChatPolicy` *(`Everyone`\|`HostOnly`\|`Disabled`)*, `ScreenSharePolicy` *(`Everyone`\|`HostOnly`)*, `LockState` *(BIT)*, `TranscriptID` *(FK → `Transcript.ID`)*, `CaptionsFileID` *(FK → `File.ID`, per `D9`)*, `SourceEntityID` *(nullable FK → `Entity.ID`)*, `SourceRecordID` *(nullable NVARCHAR(450))* + **Native DB RLS filter** | Clean `/meet/:code` links, access & moderation policies, passcode verification, canonical transcript/VTT link, upstream `bizapps-tasks` provenance, and **DB RLS hardening** (`HostUserID` or participant `UserID`) | **Phase 2 & 3** |
| `MeetingParticipant` *(additive)* | `CanShareScreen` *(BIT)*, `PromotedToCoHostAt` *(DATETIMEOFFSET)*, `BannedAt` *(DATETIMEOFFSET)*; `Role` CHECK admits `'Guest'` alongside `'Host'\|'CoHost'\|'Attendee'\|'Agent'` + **Native DB RLS filter** | Co-host authorization, explicit screen-share overrides, kick+ban enforcement, and DB RLS protection | **Phase 3** |
| `MeetingWaitingRoomEntry` *(new)* | `ID`, `MeetingID` *(FK)*, `GuestSessionKeyHash`, `DisplayName`, `Email`, `Status` *(`Waiting`\|`Admitted`\|`Denied`\|`Expired`)*, `LobbyMessagesJSON`, `RequestedAt`, `DecidedAt`, `DecidedByUserID` + RLS | Pre-JWT Waiting Room knock queue + host admit/deny audit + lobby chat | **Phase 3 (`P3-C`)** |
| `MeetingChatMessage` *(new)* | `ID`, `MeetingID` *(FK)*, `SenderUserID` *(nullable FK)*, `SenderIdentity`, `SenderDisplayName`, `RecipientIdentity` *(nullable DM)*, `ParentMessageID` *(nullable FK)*, `Body`, `AttachmentsJSON` *(`MJ: Files` IDs)*, `ReactionsJSON`, `SentAt` + RLS | Persistent Everyone + DM chat, threaded replies, reactions, file attachments, archive (strict DM & guest RLS) | **Phase 2 (`P2-C`)** |
| `MeetingRecordingSegment` *(new)* | `ID`, `MeetingID` *(FK)*, `ConversationID` *(nullable FK)*, `EgressID` *(UQ)*, `SegmentIndex`, `FileID` *(nullable FK → `File.ID`)*, `Kind` *(`Composite`\|`AudioOnly`\|`PerTrack`)*, `Status` *(`Starting`\|`Active`\|`Paused`\|`Finalizing`\|`Ready`\|`Failed`)*, `StartedByUserID`, `StartedAt`, `EndedAt`, `DurationMs`, `ErrorMessage` + RLS | Reliable async `egress_ended` recording registration (`F17`), Pause/Resume multi-segment playlists (`P4-A`), audio-only & per-track assets | **Phase 0 & 4** |
| `__mj_BizAppsTasks.Meeting` *(companion `bizapps-tasks` additive column)* | `CoreMeetingID` *(UNIQUEIDENTIFIER NULL FK → `__mj.Meeting(ID)`)* + filtered index `IX_Meeting_CoreMeetingID` *(`WHERE CoreMeetingID IS NOT NULL`)* | Immediate optional `0..1` referential link from Business Meetings to Core MJ Meet conferencing rooms (100% additive under `PUBLISH_NO_BREAK_POLICY.md`), powering 1-click Start/Join/Replay `<mj-meet-embed-card>` & deduplication | **Phase 3 (`P3-E`)** |
| `MeetingPoll` & `MeetingPollVote` *(new — Tier 2)* | `ID`, `MeetingID`, `Question`, `OptionsJSON`, `AllowMultiple`, `IsAnonymous`, `Status`, `CreatedByUserID`; votes unique on `(PollID, VoterIdentity, OptionIndex)` | In-meeting polls & archived results | **Phase 5 (`P5-C`)** |

### 4.7 Cross-Cutting Telemetry, E2EE & Wire Compatibility Rules

- **Observability:** Extend `packages/AI/RealtimeBridge/Providers/LiveKitNative/src/room-telemetry.ts` with counters per topic and RPC method (`sent`, `received`, `failed`, `timedOut`, `payloadBytes`), keeping payload contents strictly behind `MJ_VERBOSE`.
- **E2EE Guard:** Whenever a room sets `LiveKitE2EEOptions`, `LiveKitRoomController` emits a visible warning banner (`"End-to-end encrypted — AI agents, server captions, and cloud recording are disabled"`) and MJServer refuses agent/egress joins.
- **1-Release Compatibility:** `ng-livekit-room` accepts both legacy `lk-*` topics (`lk-chat`, `lk-whiteboard`, `lk-agent-state`) and canonical `mj.*`/`lk.*` names for one minor release while bots/servers emit canonical names immediately; old handlers deprecate cleanly in the following minor release.

---

## 5. SWF-Ready Phased Implementation Roadmap (`Phases 0–5`)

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
    P0B --> P3D["P3-D: Host Moderation, DB RLS Hardening & Consent"]
    P3A --> P3E["P3-E: .ics, MJMeetProvider & bizapps-tasks CoreMeetingID FK"]
    P3A --> P3F["P3-F: L0/L1/L2 Reusable Scheduling, Embed Card & Quick-Meet Widgets"]
    P0C --> P4A["P4-A: Multi-Segment Pause/Resume & Audio-Only Egress"]
    P2C --> P4B["P4-B: Synced Replay Hub (Video + Transcript + VTT + Chat)"]
    P2D --> P4B
    P4A --> P4B
    P1D --> P4C["P4-C: Unified Meet Home Hub (Rename + BizApps Dedup)"]
    P3E --> P4C
    P3F --> P4C
    P4B --> P4C
    P2D --> P5A["P5-A: Native AI Notetaker & Live Call Agent Bridge"]
    P5A --> P5B["P5-B: Catch Me Up, Recap Tasks & 3+ Echo Damper"]
    P3D --> P5C["P5-C: Polls & Breakout Rooms (Tier 2)"]
    P0C --> P5D["P5-D: Contact Center Barge & Room Client-Tool RPC (Tier 2)"]
```

**Parallel Execution Waves:**
- **Wave 1 (Immediate Parallel Start):** `P0-A`, `P0-C` (and `P0-B` immediately after `P0-A`).
- **Wave 2 (Core Media, Stage & Messaging):** `P0-D`, `P1-A`, `P1-B`, `P1-C`, `P1-D`, `P2-A`, `P2-C`, `P2-D`.
- **Wave 3 (External Guests, Security, Widgets & Annotations):** `P2-B`, `P3-A` → `P3-B` → `P3-C`, `P3-D`, `P3-E`, `P3-F`.
- **Wave 4 (Recording Hub & Unified Meet Home):** `P4-A`, `P4-B`, `P4-C` *(MVP Tier 1 Daily-Driver Complete Gate)*.
- **Wave 5 (AI Superpowers & Tier 2 Extensions):** `P5-A` → `P5-B` *(optional promotion into Tier 1)*, `P5-C`, `P5-D`.

---

### Phase 0: LiveKit Protocol, Webhook & Multi-Instance Foundation `[Tier 1 — Prerequisite]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P0-A: Dependency Floors, `rtc-node` Spike & L0/Worker Seams** | — | Raise declared floors (`livekit-client@^2.19.2`, `livekit-server-sdk@^2.15.4`, `@livekit/rtc-node@^0.13.29`); execute 2-peer `rtc-node` + browser spike verifying RPC payload ceiling, streams, `setAttributes`, `DisconnectReason`; extend `NativeRoomModule`, `MediaWorkerCommand`/`MediaWorkerEvent` (`packages/AI/RealtimeBridge/Providers/LiveKitNative/src/media-worker-types.ts`, incl. timeout-honoring worker→main RPC forwarding), `ILiveKitRoomSdk` + `FakeLiveKitRoomSdk`, `LiveKitRoomController` (`RegisterRpcMethod`, `PerformRpc`, `SendText`, `StreamText`, `SendFile`, `TextStreams$`/`ByteStreams$` + cancelable `Before*` hooks + preview no-ops), `room-telemetry.ts` per-topic/RPC counters, and shared `mj.*` naming registry + browser/bot parity unit test. | Live spike results recorded; unit tests pass across `LiveKitRoomCore`, `ai-bridge-livekit`, and `ai-bridge-livekit-native` (in-process AND worker-thread mode); parity test asserts identical registry constants. |
| **P0-B: Bot/Browser Messaging, Controls & Transcript Hygiene (`F1`–`F6`, `F11`–`F14`)** | `P0-A` | Wire bot `DataReceived` & `TextStream` listeners (log unknown topic once per session behind `MJ_VERBOSE`); publish bot data with topics (`mj.chat` stream for `PostToChat` + agent room instructions); emit `lk.agent.state` (`initializing`/`listening`/`thinking`/`speaking`); replace `__mj_mute:` no-op in `livekit-meeting-controls.ts` with authorized server `RoomServiceClient.mutePublishedTrack`; wire `mj.handRaised` → `IngestHandRaise`; fix `ReplacesPrevious`, never persist `IsThought`, preserve `Kind: 'narration'`, fill `UtteranceStartMs`/`EndMs`, and resolve `UserID` via `ParseParticipantIdentity` (`packages/AI/Agents/src/realtime/bridge-room-transcript-sink.ts`). Maintain `lk-*` read compat for 1 release. | Failing reproduction tests pass first for every finding (`F1`–`F6`, `F11`–`F14`); browser receives streaming bot chat + `lk.agent.state`, mutes peer audio cleanly, and records timed diarized utterances with `UserID`. |
| **P0-C: Generic Webhook Route, Async `egress_ended` & Dev Docker Stack (`F16`, `F17`, `F21`)** | — | Move webhook out of `LiveKitSipExtension` into `@memberjunction/livekit-room-server` / `@memberjunction/server` mounted exclusively via `ApiRoute('/livekit/webhook')` (`check:api-root` compliant); verify `WebhookReceiver` signature, answer `200` fast, dispatch idempotently; make SIP one subscriber; handle `egress_ended` (lookup `EgressID` → idempotently invoke `RegisterMeetingRecordingFile`, or stamp error on failure; keep stop-time fallback); add Redis, Egress, and `webhook:` config to `docker/livekit/{docker-compose.yml,livekit.yaml}` + LiveKit Cloud setup guide. | Invalid signature returns `401`; valid `egress_ended` arriving 10s post-stop idempotently registers `MJ: Files` + stamps `Conversation.RecordingFileID`; local Docker Compose stack runs live MP4 egress end-to-end. |
| **P0-D: Multi-Instance Room State & SIP Claim Lease (`F22`–`F24`)** | `P0-A`, `P0-C` | Dual-DB migration (`migrations/v6/` + `pg-migrate-v2` `migrations-pg/v6/`) adding `LiveKitRoomRegistry`; push compact `mj.turn` attribute snapshot (deprecate 1s `GetLiveKitRoomTurnState` poll for in-room viewers); fix `StopLiveKitAgentRoomSession` (`RealtimeBridgeResolver.ts`) to run `AuthorizeRoomAccess` on **every** instance before calling `RoomServiceClient.removeParticipant(room, botIdentity)` (immediate close on removal); move `LiveKitSipTelephonyService.claimRoom` (`F24`) and `LiveKitSipExtension` polling lease onto `LiveKitRoomRegistry` CAS (matching `handoff-offer-registry.ts`). | Two-MJAPI simulated integration test proves zero duplicate agent starts on inbound SIP call, non-owning cross-host `StopLiveKitAgentRoomSession` enforces auth + evicts bot immediately, and turn UI updates without GraphQL polling. |

---

### Phase 1: Core A/V Reliability, Unified Pre-Join, Layouts & Explorer Floating PiP `[Tier 1 — Daily-Driver Core]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P1-A: Adaptive Media, Noise Cancellation & Virtual Backgrounds** | `P0-A` | Update `DEFAULT_SPEECH_ROOM_OPTIONS` (`LiveKitRoomCore/src/livekit-room-controller.ts`) with `adaptiveStream: true`, `dynacast: true`, 720p30 capture defaults, `simulcast: true` (`h180` + `h360`), `screenShareEncoding: VideoPresets.h1080.encoding`, `backupCodec: true`, `stopMicTrackOnMute: false`; enhance `livekit-effects.ts` with Krisp-to-OSS RNNoise AudioWorklet fallback on self-hosted LiveKit (`D1`); default `EnableNoiseFilter` & `EnableBackgroundEffects` to `true` across Meet components. | Unit tests verify room options and OSS RNNoise fallback when Krisp reports unsupported; Chromium fake-media test verifies simulcast multi-layer tracks publish cleanly. |
| **P1-B: Unified Green Room & `UserInfoEngine` Preferences** | `P0-B` | Replace `mj-meeting-lobby` fake `"Camera is enabled"` box (`packages/Angular/Generic/mj-livekit-room/src/lib/meetings/meeting-lobby.component.ts`) with live `<mj-camera-check>` + `MediaPreview` (`@memberjunction/ai-realtime-client/media`); add Speaker Output selector + WebAudio `"Test Speaker"` tone (`setSinkId()`), Background Blur / Virtual BG toggle, Noise Suppression toggle, and Join Mic/Cam Defaults; persist preferences via `UserInfoEngine.Instance` (`MJ: User Settings`, zero `localStorage`), including iOS Safari audio-unlock prompt & Wake Lock API. | DOM tests verify live `<video>` stream + animated audio meter + device switches + complete removal of fake camera box; settings hydrate identically across reloads via `UserInfoEngine`. |
| **P1-C: Auto-Reconnect, Hardware Hot-Swap, Diagnostics HUD & Shortcuts** | `P1-A` | Handle `navigator.mediaDevices.ondevicechange` to recover detached Bluetooth/USB mics/speakers automatically to OS defaults + toast notification; add local WebAudio RMS muted-speech monitor (`"You appear to be speaking — press Space to unmute"`); add `GetConnectionStats()` in `LiveKitRoomController` driving collapsible `<mj-livekit-diagnostics-drawer>` (RTT, packet loss %, jitter, send/recv bitrate, codec, Direct vs Relay); add focus-guarded keyboard shortcuts (`M`, `V`, hold-`Space` PTT, `H`, `S`, `C`, `?`). | Unit tests simulate missing mic/cam `ondevicechange` hot-swap recovery and assert hotkeys never fire while focus is inside chat/search inputs; Playwright test asserts live WebRTC telemetry rows populate. |
| **P1-D: Paginated Gallery, Host Spotlight & Explorer Floating PiP** | `P1-A` | Upgrade `@memberjunction/livekit-room-core` sorting & `<mj-media-stage>` (`@memberjunction/ng-realtime-media`) with Gallery Page Size (`9`/`16`/`25`), Prev/Next pagination, speaker-first sticky page-1 bubbling, **Hide Self-View**, and **Hide Non-Video** toggle; add Host **Spotlight** synced via `mj.roomState` (distinct from local Pin). Add `MeetActiveSessionService` (`@memberjunction/ng-base-application`, mirroring `NotetakerActiveSessionService`) + global **`<mj-meet-floating-pip>`** (`explorer-core/src/lib/shell/shell.component.html`) + optional Chrome/Edge `documentPictureInPicture` popout button. | DOM tests verify 30 simulated peers paginate cleanly (`<= 16`/page), hide non-video drops zero-video tiles, and spotlight overrides remote layout; Playwright test navigates Meet → Data Explorer confirming active call renders in `<mj-meet-floating-pip>` with live Mute/Cam/Expand controls. |

---

### Phase 2: Screen Share Excellence, Live Annotations, Persistent Chat, Reactions & Captions `[Tier 1 — Daily-Driver Core]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P2-A: Screen Share Audio, Content Hints, Zoom & Policy** | `P0-B` | Update `LiveKitScreenShare` + `RequestDisplayCapture` (`ai-realtime-client/media`) to support `Track.Source.ScreenShareAudio` (`Share tab/system audio` toggle), `mediaStreamTrack.contentHint` (`detail` vs `motion`), Zoom/Fit (`fit` / `100% pan`) controls on `<mj-media-stage>`, and Host Share Policy (`mj.roomState.sharePolicy`: `Everyone` \| `HostOnly`) + Takeover confirmation dialog. | Unit & DOM tests verify dual screen video + `ScreenShareAudio` publication, `HostOnly` gating, and zoom/pan transforms. |
| **P2-B: Live Vector Screen Annotations & Laser Pointer** | `P2-A` | Build L1 `<mj-media-annotation-overlay>` in `@memberjunction/ng-realtime-media` projecting normalized `0..1` coordinates over the active share frame; support pen, highlighter, arrow, box, auto-fading **Laser Pointer**, undo, clear mine / clear all, and host `allowAnnotations` lock over `mj.annotate` (`LiveKitRoomController`). | Multi-peer Playwright test draws stroke & laser pointer from `1280x720` viewer onto `1920x1080` sharer confirming pixel-proportional alignment and remote clear. |
| **P2-C: Persistent DM/File Chat (`MeetingChatMessage`) & Archive** | `P0-B` | Dual-DB migration adding `MeetingChatMessage` + strict DM/participant RLS; add `GraphQLMeetingClient` & `MeetingResolver` endpoints for persisted public messages, private 1:1 DMs, replies, reactions, and `MJ: Files` drops (`ChatPolicy`: `Everyone` \| `HostOnly` \| `Disabled`); upgrade `<mj-livekit-chat-panel>` to stream `mj.chat` (`lk-chat` fallback) + hydrate authorized history on join. Note: ephemeral "Show the agent something" screenshots without persistence travel as `mj.vision.attachment` byte streams (`F9`). | Two-peer test sends public msg, reply, DM (verified invisible to 3rd peer at DB RLS & GraphQL!), reaction, and `MJ: Files` image drop; late-joining peer hydrates public archive cleanly. |
| **P2-D: Raise-Hand Queue, Emoji Reactions, Live Captions & Whiteboard** | `P0-B` | Wire chronological FIFO Raise-Hand Queue (`mj.handRaised` timestamps + Host Lower/Lower All); add floating emoji reaction overlay (`mj.reaction`); build `LiveKitRoomController.Captions$` consuming `lk.transcription` streams + `<mj-livekit-captions-panel>` (live bar + searchable scrolling transcript, reusing `ng-conversations` caption presentation moved cleanly down a layer if needed) + persist timed segments into `MJ: Transcripts` / `MJ: Transcript Segments`; convert `whiteboard-sync.ts` to `mj.whiteboard` Text Streams + late-join `syncReq` + **"Save to MJ Artifact"**. | Multi-peer Playwright verifies 2 raised hands render in exact chronological order, reactions float & decay, captions stream live & persist into `MJ: Transcript Segments`, and `>50 KiB` whiteboards sync to late joiners. |

---

### Phase 3: External Guests, Waiting Room, Core Security & `MJMeetProvider` `[Tier 1 — External Client Meetings Blocker]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P3-A: Instant "Meet Now" & Clean `/meet/:code` Short Links** | `P1-B` | Dual-DB additive column `Meeting.JoinCode` (unique indexed 10-char slug); add 1-click `CreateInstantMeeting` mutation (zero required AI agent, instant host JWT + copyable `/meet/:code` URL); ungate Copy Link / Invite buttons in `mj-livekit-room.component.ts` so they work in all modes (not hidden when `Mode === 'join'`). | Logged-in user launches instant call from Meet Home in 1 click and copies clean `/meet/:code` URL; unit + integration tests cover collision-safe slug generation. |
| **P3-B: Frictionless External Guest Join (`/guest/meet` + MagicLink)** | `P3-A` | Register `/meet/:code` & `/guest/meet` in `STANDALONE_ROUTE_PATHS` (`explorer-app`) + `explorer-core/src/app-routing.module.ts`; build fail-closed `GuestMeetingResolver` (`ResolveGuestMeetingPreview`, `StartGuestMeetingSession`) issuing anonymous `MagicLinkScope: { ResourceType: 'MJ: Meetings', ResourceID: meeting.ID }` modeled on `ArtifactGuestShareServerOperations.ts`, plus minimalist Guest Green Room & Room shell (no Explorer chrome, zero `MJ: Users` queries). `@RefuseScopeLimitedPrincipals()` stays enforced on `MeetingResolver`. | Unauthenticated incognito browser joins via `/meet/:code`, displays guest name, enters LiveKit call, and fails closed (`AuthorizationError`) if probing `MyMeetings`, `MJ: Users`, or any other `MeetingID`. |
| **P3-C: Pre-JWT Waiting Room, Lobby Chat & Passcode Gate** | `P3-B` | Dual-DB migration adding `MeetingWaitingRoomEntry` + `Meeting.{AccessPolicy, WaitingRoomEnabled, PasscodeHash}`; implement `RequestWaitingRoomAdmission`, `PollGuestAdmissionStatus`, `PostWaitingRoomLobbyMessage`, `AdmitWaitingRoomEntry`, `AdmitAllWaitingRoom`, `DenyWaitingRoomEntry` + dual-key passcode rate limiter (`MeetingDialInService` pattern). Enforce zero LiveKit `roomJoin` JWT minted while `Status === 'Waiting'`; wire Host Waiting Room chime, badge, lobby chat & admit controls. | Integration security test proves waiting guest session cannot connect to LiveKit while `Status = 'Waiting'`; Playwright proves guest waits cleanly, exchanges lobby message, gets admitted, and joins audio/video live. |
| **P3-D: Host Moderation, Core DB RLS Hardening & Recording Consent** | `P0-B` | Dual-DB migration adding `Meeting.{ChatPolicy, ScreenSharePolicy, LockState}` + `MeetingParticipant.{CanShareScreen, PromotedToCoHostAt, BannedAt}` + `'Guest'` Role + **Native DB RLS filters** (`HostUserID` or participant `UserID`) on `Meeting` and `MeetingParticipant` (closing `V202610032200` `UI` read hole!); implement server-checked `PromoteToCoHost`, `HostMuteParticipant`, `HostMuteAll`, `RequestParticipantUnmute` (polite RPC toast), `StopParticipantVideo`, `RemoveAndBanParticipant`, `LockMeeting`, and **Host Reclaim**; wire `RecordingPolicyService` + blocking Recording Consent Modal & tone (`livekit-recording-governance.md`). | RLS test verifies `UI` user cannot `RunView` another user's private `MJ: Meetings` row; non-host moderation fails `403`; banned guest cannot rejoin; request-unmute prompts without forcing remote mic unmute. |
| **P3-E: Standalone `.ics`, `MJMeetProvider` & Immediate `bizapps-tasks.Meeting.CoreMeetingID` Bridge** | `P3-A` | **Core MJ:** Add `Meeting.{SourceEntityID, SourceRecordID}` provenance + stateless RFC-5545 `.ics` download/email generator (`CommunicationEngine`, zero duplicated RRULE series or calendar delta sync in Core!). Extend `BaseMeetingProvider` with `RequiresProviderCredentials` (default `true`); register **`MJMeet`** (`MEETING_PROVIDER_IDS.MJ_MEET`, `MJMeetProvider` + `MJMeetTranscriptSource`) in `metadata/meeting-providers/.meeting-providers.json` & `@memberjunction/meeting-providers` returning `RequiresProviderCredentials = false`; polish dial-in one-tap `tel:+1...,,PIN#` & SIP Waiting Room UX.<br>**Companion `bizapps-tasks` PR (immediate):** Ship additive SQL Server + `pg-migrate-v2` PostgreSQL migration adding **`CoreMeetingID UNIQUEIDENTIFIER NULL REFERENCES __mj.Meeting(ID)`** + filtered index `IX_Meeting_CoreMeetingID`, regenerate CodeGen ORM, wire `MeetingEntityServer.ts` to populate `CoreMeetingID` alongside `VideoMeetingID`/`VideoJoinURL`, and embed `<mj-meet-embed-card>` + 1-click **"Attach / Start / Join MJ Meet"** directly in the `bizapps-tasks` Meeting form/detail UI! | `.ics` unit tests validate RFC-5545 `UID`/`SEQUENCE`/`METHOD`; integration test provisions/updates/cancels a Core `MJ: Meetings` room via `CreatePlatformMeeting({ MeetingProviderCode: 'MJMeet' })`, verifies `bizapps-tasks.Meeting.CoreMeetingID` FK linkage + `SourceEntityID`/`SourceRecordID` back-reference, pulls transcript cleanly via `MJMeetTranscriptSource`, and Playwright verifies `<mj-meet-embed-card>` Start/Join/Replay inside `bizapps-tasks`. |
| **P3-F: Reusable L0/L1/L2 Meeting Scheduling, Embed Card & Quick-Meet Widget Suite** | `P3-A` | **L0 (`@memberjunction/livekit-room-core`):** Pure framework-agnostic `MeetingScheduleDraft` state/validator, timezone/duration/access-policy builders, passcode + invite-text + RFC-5545 `.ics` builders, and `MeetingEmbedCardViewModel` state machine (usable from Angular, React/JSX `MJ: Components` / Skip `ComponentSpec`, and AI agents).<br>**L1 (`@memberjunction/ng-livekit-room`):** Generic zero-MJ-core Angular widgets (`<mj-meeting-scheduler-widget>`, `<mj-meeting-card-widget>`, `<mj-quick-meet-widget>`) with strict `@Input()`/`Before*`/`After*` `@Output()`, semantic design tokens, and `mjButton`.<br>**L2 (`@memberjunction/ng-mj-livekit-room`):** MJ-bound `<mj-meet-schedule-panel>` (persisting Core `__mj.Meeting` + optional `SourceEntityID`/`SourceRecordID` & `CoreMeetingID` linking + `.ics` email invite), `<mj-meet-embed-card>` (live room status + Start/Join/Copy Link/Replay), and `BaseDashboardPart`-registered **`MeetQuickLaunchWidget`** & **`MeetUpcomingMeetingsWidget`** (string-literal `@RegisterClass` keys for lazy loading + `MJ: Components` metadata) embeddable in Home Card Grid, Golden Layout, Meet Home, `bizapps-tasks`, CRM, Committees, Collaboration, and Chat! | L0 unit tests cover timezone/duration/passcode/`.ics`/view-model state transitions with zero Angular/MJ imports; L1 `.dom.test.ts` covers `<mj-meeting-scheduler-widget>`, `<mj-meeting-card-widget>`, `<mj-quick-meet-widget>`; `npm run check:standards` (`ui-layers`) + `npm run check:ui` pass; Playwright verifies scheduling, embedding, and launching a meeting from both **Meet Home** and a **Home Card Grid Dashboard widget**! |

---

### Phase 4: Cloud Recording, Synced Replay & Unified Meet Home Hub `[Tier 1 — Core Business Value]`

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P4-A: Multi-Segment Pause/Resume, Audio-Only & Storage Admin UI** | `P0-C`, `P3-D` | Dual-DB migration adding `MeetingRecordingSegment` (`Composite`\|`AudioOnly`\|`PerTrack`, discrete `SegmentIndex`); add `PauseRecording` / `ResumeRecording` to `LiveKitEgressService` & `RealtimeBridgeResolver` cleanly closing/starting egress runs and registering each segment to `MJ: Files` on `egress_ended` (`D4`); add Storage Account config UI/admin check for `MJ_MEETING_RECORDING_STORAGE_PROVIDER`. | Integration test executes Start → Pause → Resume → Stop + webhook finalization creating 2 ordered `Ready` `MeetingRecordingSegment` rows in `MJ: Files`. |
| **P4-B: Synchronized Post-Meeting Replay Workspace** | `P2-C`, `P2-D`, `P4-A` | Build `<mj-meeting-replay>` (`ng-mj-livekit-room` / `ng-conversations`) pairing `MJStorageMediaPlayerComponent` (`@memberjunction/ng-media-player`) with clickable timestamped `MJ: Transcript Segments`, WebVTT closed captions track, segmented recording playlist switcher, searchable Chat Archive tab, Saved Whiteboards tab, and strict Meeting participant/host access check (never exposing recordings across non-participants). | Playwright & DOM tests load multi-segment replay, click transcript line @ `00:42` to seek media player, toggle `.vtt` captions, switch Chat/Whiteboard tabs, and verify restricted guest/non-participant access rules. |
| **P4-C: Unified Meet Home Hub & Nav Disambiguation** | `P1-D`, `P3-E`, `P3-F`, `P4-B` | Rename `.meet-application.json` default nav item `"Meetings"` → **`"Meet Home"`** (`MeetingsResource`, avoiding collision with BizApps' `"Meetings"` app); consolidate `LiveKitRoomResource` into unified **Meet Home** composed cleanly from the reusable L2 widgets (`<mj-quick-meet-widget>`, `<mj-meet-schedule-panel>`, `<mj-meet-embed-card>`): **Meet Now** (instant room, optional agent), **Join by Code**, **Schedule / Book a Room** (+ download `.ics`), **Upcoming** (dynamically merges & deduplicates `bizapps-tasks` MJ Meet calls by `CoreMeetingID === coreMeeting.ID` with `VideoMeetingID` fallback when BizApps Tasks is installed, zero compile dep!, showing 1-click **"Open Business Meeting"** link when `SourceEntityID`/`SourceRecordID` is set), **1-click "Save to BizApps Meetings"** on ad-hoc calls, and **Past Recordings & Replay**. Full mobile responsive sheet & 44px+ touch targets (`< 768px`). | Playwright responsive checks (`1440x900` & `390x844`) verify all Meet entry flows, zero duplicate upcoming cards when both Core & BizApps rooms match on `CoreMeetingID`/`VideoMeetingID`, and passing `npm run check:ui`. |

---

### Phase 5: MJ's Unfair AI Advantage & Tier 2 Extensions `[Tier 2 — Superpowers & Extensions]`

> **Optional Scope Upgrade (`D8`):** Slices `P5-A` and `P5-B` may be promoted into Tier 1 if Alex wants native Live Call Agent + Notetaker Studio superpowers inside MJ Meet from initial rollout.

| Slice | Deps | Key Deliverables & Packages Touched | Acceptance Criteria & Verification |
|---|---|---|---|
| **P5-A: Zero-Tap Native AI Notetaker & Live Call Agent Bridge** | `P2-D` | Connect MJ Meet rooms directly to `NotetakerStudio` / `NotetakerLiveAgentRailComponent` (`packages/AI/Agents/src/notetaker/` + `ng-conversations` + `ng-mj-livekit-room`) via native `MJ: Transcript Segments` & `lk.transcription` streaming (using opt-in server `BaseSpeechToText` scribe per `D6` when no voice agent is active — zero `getDisplayMedia` audio loopback tap!): add 1-click **"Add AI Notetaker"** & **"Open AI Companion"** drawer driving Two-Level Cards Rail with visible `lk.agent.state`. | Multi-peer + AI integration test clicks "Add AI Notetaker", shows `lk.agent.state` roster badge, and renders Two-Level Cards live from spoken utterances without screen-share audio tap. |
| **P5-B: "Catch Me Up", Recap Tasks & 3+-Agent Peer-Echo Damper** | `P5-A` | **1)** Implement **"Catch me up"** late-joiner private digest summarizing `TranscriptSegment`s up to join timestamp. **2)** Auto-generate post-meeting Notetaker Doc Artifact + optional action-item suggestions into `bizapps-tasks` / Chief of Staff. **3)** Ship **Diarized Peer-Echo Damper** (`AIBridgeEngine.evaluateUserTurnForAgent`: never auto-respond when `LastInboundSpeaker` starts with `agent-`, preserving context & barge-in) resolving `realtime-session-lifecycle-and-followups.md` #1 open blocker. | Live/simulation test with 3 concurrent voiced agents + 1 human proves zero cross-agent auto-reply spiral across 60s of speech while direct human address works cleanly; late-joiner "Catch me up" returns pre-join summary only. |
| **P5-C: Lightweight Live Polls & Breakout Rooms** | `P3-D` | **Polls:** Migration (`MeetingPoll`, `MeetingPollVote`) + `mj.poll` stream + instant bar results. **Breakout Rooms:** Server orchestration spawning child LiveKit rooms (`meeting-<id>-br-<n>`), manual/auto/self-select assign, host hopping (`MintToken`), cross-room `mj.broadcast` banner, and timed countdown recall back to main room. | Integration test assigns 4 peers across 2 breakout rooms, sends host broadcast, triggers 10s countdown, and verifies all 4 return smoothly to main room tracks. |
| **P5-D: Contact Center Audio Egress, Supervisor Barge & Room Client-Tool RPC (`F7`, `F19`, `F20`)** | `P0-B`, `P0-C` | **Contact Center:** wire `interactionLifecycle.ts` audio-only M4A egress; implement Supervisor **Listen** (hidden subscribe-only token), **Whisper** (`updateSubscriptions` unsubscribing caller from supervisor audio), and **Barge** (`updateSubscriptions` enabling caller hear-supervisor) primitives in `LiveKitRoomServer`/`TelephonyAdapters` (app UI in `bizapps-contact-center`). **Room Client Tools (`RoomCall`):** implement `mj.tools.declare` + `mj.tool.invoke` RPC with 15 KiB text-stream spill; strictly enforce single-human gate first (auto-withdrawing with notice when 2nd human joins), then opt-in `RoomSafe` allowlist (`FIELD_LEVEL_SECURITY_GUIDE.md`). | Live/integration verification confirms SIP caller hears agent + barge supervisor (and never whisper supervisor), and client tool withdraws cleanly when a 2nd human enters a room. |

---

## 6. Verification Strategy, Quality Gates & Pre-Build Checklist

### 6.1 4-Tier Definition of Done (Required for Every Slice PR)

1. **Unit Tests (`vitest`):** Zero-network tests extending `FakeLiveKitRoomSdk`, mock `MediaPreview`, mock `MagicLinkService`, mock `MeetingEntityServer`, and Angular `.dom.test.ts` harnesses in the same PR.
2. **Deterministic + Live-Model Integration Suites:**
   - `pnpm run test:integration` (`Integration Tests — Deterministic`) after every migration + `mj sync push` + `mj codegen`.
   - `MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"` for `P0`, `P2-D`, and `P5` AI flows.
   - 2-MJAPI cluster harness against shared LiveKit (`P0-D`, `P3-C`, `F22`–`F24`).
3. **Playwright Multi-Peer Browser Verification (`e2e/`):**
   - Chromium `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream` running Host + Internal Peer + Incognito Anonymous Guest verifying: Green Room live video/meter, pre-JWT Waiting Room admit/deny, Screen Share + normalized SVG Annotations across mismatched viewports, Public + DM Chat + file drop, Captions, Gallery Pagination, Explorer Floating PiP navigation, Replay seek sync, and Responsive Mobile width (`390x844`).
4. **Repo Standards, Security & Dual-DB Gates:**
   - `npm run check:guards`, `npm run check:standards` (incl. `ui-layers`), `npm run check:ui` (semantic tokens + `mjButton`), `npm run check:api-root` (`ApiRoute()`), `npm run check:claude-md`, `npm run check:changeset` (`minor` ONLY for migrations/metadata, else `patch`).
   - Every SQL Server migration (`migrations/v6/`) MUST ship its fresh PostgreSQL counterpart (`migrations-pg/v6/*.pg.sql`) generated and verified via **`pg-migrate-v2`**.

### 6.2 Pre-Build Verification Checklist (Must Clear Before Implementation Slices)

- [ ] **P0-A Spike:** Confirm `@livekit/rtc-node@0.13.29` RPC (15 KiB v1 vs v2 behavior), `sendText`/`streamText`, `sendFile`, `setAttributes`, interop with `livekit-client@2.19.2`, worker-thread IPC forwarding, and the exact `DisconnectReason` emitted on server `removeParticipant`.
- [ ] **P0-C Sink Check:** Verify `egress_ended` carries final file locations across all configured MJ Storage backends (S3, GCS, Azure, LiveKit Cloud).
- [ ] **P5-D SIP Check:** Verify `RoomServiceClient.updateSubscriptions` works reliably on LiveKit SIP participant tracks (Listen/Whisper/Barge).
- [ ] **Bug Reproduction First:** Write failing reproduction tests for `F12`, `F17`, `F22`, and `F24` prior to applying fixes.

---

## 7. Evaluated & Not Adopted LiveKit Capabilities

| Feature | Decision | Why | Revisit Trigger |
|---|---|---|---|
| **LiveKit Agents framework** | **No** | MJ's realtime agent engine spans Zoom, Teams, phone, and LiveKit through one `AIBridgeEngine` seam; adopting LiveKit's framework would fork the agent runtime for one platform. | Never as replacement; borrow wire conventions (`lk.agent.state`, `lk.transcription`) only. |
| **Agent Dispatch (`AgentDispatchClient`)** | **Not now** | Routes jobs to standalone external worker processes rather than MJAPI's coordinated rooms; `P0-D` fixes multi-instance stop/claim state cleanly without adding a separate worker fleet. | If bots must survive MJAPI restarts or scale on isolated media nodes. |
| **LiveKit Turn Detector** | **No** | Coupled to LiveKit Agents framework; MJ relies on provider VAD + diarization, and the 3+-agent echo problem is solved by the **diarized peer-echo damper (`P5-B`)**. | If provider VAD latency/false-trigger metrics ever bottleneck calls. |
| **LiveKit Ingress (RTMP / WHIP / URL)** | **Not now** | Needs extra self-hosted Ingress container & zero regular-meeting customer request exists (primarily webinar/broadcast ingest). | If a product requires RTMP camera feeds or pre-recorded video playback into calls. |

---

## 8. Architecture Decisions (`D1`–`D10`) — Locked for SWF Kickoff

| # | Decision | Options Considered | Locked Decision / Approved Default | Reversible? |
|---|---|---|---|---|
| **D1** | **Noise Cancellation on Self-Hosted vs Cloud LiveKit** | **A.** Cloud-only `@livekit/krisp-noise-filter`<br>**B.** Krisp on Cloud + automatic OSS RNNoise AudioWorklet fallback on self-hosted | **Option B:** Auto-detect Krisp license; fall back seamlessly to WASM RNNoise + WebRTC `noiseSuppression: true` on self-hosted setups. | High |
| **D2** | **Production LiveKit Hosting** | **A.** LiveKit Cloud primary SaaS<br>**B.** Self-hosted `livekit-server` + Redis + Egress K8s stack | **Option A + Full Parity:** Ship full Redis+Egress in `docker/livekit/` for dev/on-prem HIPAA, and recommend **LiveKit Cloud** as primary production SaaS (managed TURN/Krisp/Egress). | High |
| **D3** | **Waiting Room Mechanism** | **A.** Pre-JWT HTTP/PubSub Knock Queue (LiveKit `roomJoin` JWT minted ONLY on Admit)<br>**B.** Separate LiveKit "Lobby Room" | **Option A:** Zero LiveKit SFU seats or WebRTC churn for un-admitted strangers; local green room preview stays live while waiting. | Medium |
| **D4** | **Recording Pause / Resume Storage** | **A.** Discrete `MeetingRecordingSegment` rows stitched seamlessly in UI Replay playlist<br>**B.** Server-side FFmpeg concat into one MP4 | **Option A (MVP):** Instant segment availability on `egress_ended` webhook + automatic chapter markers; optional async stitch job only if single-file export is requested later. | High |
| **D5** | **External Guest Join Link UX** | **A.** Clean `/meet/<code>` + Waiting Room / Passcode<br>**B.** Per-invite `?token=` email MagicLinks only | **Hybrid A+B:** Universal `/meet/:code` (`WaitingRoom` ON by default for external guests, optional Passcode) + personal `?invite=` MagicLinks for VIP auto-admit. | High |
| **D6** | **Agent-Less Room Transcription Policy** | **A.** Chrome-proprietary WebSpeech client relay<br>**B.** Opt-in server `BaseSpeechToText` scribe | **Option B (Opt-In):** Server `BaseSpeechToText` scribe runs only when "Record & Transcribe", "Add Notetaker", or tenant policy enables it — true `SpeakerUserID` attribution without runaway STT spend on casual calls. | High |
| **D7** | **Bot `lk.agent.state` Attribute Updates** | **A.** Selective `canUpdateOwnMetadata: true` in `MintBotToken()` only<br>**B.** Keep off; call `RoomServiceClient.updateParticipant` per state flip | **Option A (Verify in P0-A spike):** Avoids REST rate limits in multi-agent rooms while keeping human/guest tokens strictly locked down. | High |
| **D8** | **Tier 1 Scope Cut & AI Bridge Timing** | **A.** Tier 1 = `Phases 0–4`; Tier 2 = `Phase 5`<br>**B.** Promote `P5-A` + `P5-B` (Live Call Agent / Notetaker Bridge + 3+ Echo Damper) into Tier 1 | **Option A Default** *(fast path to replace Zoom)*, **with `P5-A` + `P5-B` ready for immediate Tier 1 promotion** if Alex wants native Live Call Agent superpowers on Day 1. | High |
| **D9** | **WebVTT Captions Linkage** | **A.** Typed attachment record on Conversation/Meeting<br>**B.** Dedicated `CaptionsFileID` column on `Meeting` (`P2-D`) | **Dedicated `CaptionsFileID` FK** (alongside `TranscriptID` on `Meeting` in the same Phase 2/3 dual-DB migration) so Replay Hub resolves video segments + WebVTT in one query. | Medium |
| **D10** | **Schema Split, `bizapps-tasks.Meeting.CoreMeetingID` & Reusable L0–L2 Widgets** | **A.** Option A Two-Layer Split + immediate additive nullable FK `bizapps-tasks.Meeting.CoreMeetingID` + L0/L1/L2 reusable scheduling/embed/quick-launch widgets (`P3-E`, `P3-F`)<br>**B.** `IS-A` inheritance or deferred loose string-only link | **LOCKED — Option A + Immediate `CoreMeetingID` Nullable FK + L0/L1/L2 Widget Suite (Approved by Alex, 2026-12-11):** Preserves clean optional `0..1` room composition & `PUBLISH_NO_BREAK_POLICY.md`, ties `bizapps-tasks` UI tightly to MJ Meet rooms/replays, and makes scheduling/embedding/launching meetings reusable across Core Meet, Home Dashboards, BizApps, and Skip `ComponentSpec`. | Medium |
