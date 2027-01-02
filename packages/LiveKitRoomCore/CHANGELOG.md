# @memberjunction/livekit-room-core

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [ff750f8]
- Updated dependencies [84c62db]
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/ai-realtime-client@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 3360bec: Fix concurrency, lifecycle, and state-transition bugs across realtime bridge, LiveKit room, realtime client, meeting provider, realtime runtime, and telephony adapter packages:
  - Guard connect/disconnect races, worker restarts, late worker messages, avatar disposal callbacks, and audio/video clock segment synchronization in `@memberjunction/ai-bridge-livekit-native`.
  - Fix scheduled bridge row transitions, webhook replay-cache poisoning, bridge session teardown re-entrancy, transcript scribe transfer, room turn moderator exclusion, calendar watcher cursor advancement, and SIP connect/disconnect races in `@memberjunction/ai-bridge-server`.
  - Fix OpenAI realtime response-create queue and error-frame handling, ElevenLabs tool-result nudge timers and pending connect cancellation, and post-mic-capture disconnect leaks in `@memberjunction/ai-realtime-client`.
  - Guard room controller connect/disconnect ownership, device hot-swap listener lifecycle, and screen-share policy revocation in `@memberjunction/livekit-room-core`.
  - Add optimistic CAS updates for `RoomStateJSON` with sticky `E2EEEnabled` and synchronous dial-in rate-limit reservation in `@memberjunction/livekit-room-server`. Save every handoff offer status change through the entity, as the server identity and under a lock on the offer's row, so the first change wins, Record Changes and caches stay correct, and a user with only the `UI` role can accept or decline an offer made to them.
  - Refresh stale Zoom recording caches during transcript retry polling, let only one server resume a `Failed` transcript by saving its status under a lock on its row, and ensure atomic recording upload and `MJ: Files` registration in `@memberjunction/meeting-providers`.
  - Add `MetadataProviderCapabilities.RunWithRowLock`, which runs work in its own transaction under a lock on one row, in `@memberjunction/record-set-processor-base`.
  - Isolate per-start local media, external audio tap, and hardware microphone leases across session restarts, guard late driver callbacks, keep in-flight recording shards durable for keepalive flush and retry failed terminal ACKs, and harden `RealtimeSessionEventHub` reconnect/teardown fencing in `@memberjunction/realtime-runtime`.
  - Add pre-attach tombstones and `Dispose()` fencing in `CallLifecycleTracker`, epoch-fenced SIP room claims and `roomByBridge` cleanup in `LiveKitSipTelephonyService`, reference-counted shared `Interaction` ownership across handoffs and cold starts in `RoomCallSessionStarter`, and prevent outbound capacity lease leaks when provider resolution fails in `@memberjunction/telephony-adapters`.
- c693312: Port and harden LiveKit-only realtime voice and MJ Meet room support (`cpv1-2A`) onto `origin/next`, backed by `@livekit/react-native`, `@memberjunction/livekit-room-core`, and `@memberjunction/mj-livekit-core`. Pin `@livekit/react-native-expo-plugin` to `1.1.0` so peer ranges and native WebRTC imports match `@livekit/react-native@2.12.0` and `@livekit/react-native-webrtc@144.2.0`. Add canonical `mj.callControl` L0 call-control messaging (`EndVoiceCall`, `StopScreenShare`, `StopCamera`) with server-side bridge host tools, server-originated/agent-only client authorization, and composed local tool handlers. Forward optional `ConversationID` through `StartLiveKitAgentRoomSession`, `MJLiveKitSessionBinding`, `MobileVoiceSession`, and `app/voice-mode.tsx` with server-side ownership validation and `CreateBridgeSessionTranscriptSink` transcript persistence. Expand Metro bundle-diet rules and polyfill deduplication (`web-streams-polyfill`, `buffer`, `expo/virtual/streams`, ES built-in shims, unused `@livekit/react-native` and server-only transitive modules) so exported iOS and Android Hermes `.hbc` bundles remain below the 12.0 MB target.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [d0ba4d4]
- Updated dependencies [7e0a44c]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [077e75d]
- Updated dependencies [3360bec]
- Updated dependencies [37c534b]
- Updated dependencies [40bc8ae]
- Updated dependencies [f185101]
- Updated dependencies [bdff0b8]
- Updated dependencies [20727ed]
- Updated dependencies [4af179c]
- Updated dependencies [71607a5]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [5ff32e5]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/ai-realtime-client@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 1e799b1: Extract pure-TypeScript L0 packages `@memberjunction/dashboards-core` (Card Grid + Golden Layout config models, role-layout priority resolution, user override merging, part-type registry, and optional `./golden-layout-dom` host) and `@memberjunction/mj-livekit-core` (MemberJunction `RealtimeBridge` token minting, agent room session lifecycle, roster management, recording egress controls, agent catalog, and turn-state polling). Harden `@memberjunction/livekit-room-core` with runtime environment guards for React Native / Hermes / Node, and refactor `@memberjunction/ng-dashboard-viewer` and `@memberjunction/ng-mj-livekit-room` into thin Angular wrappers delegating to the L0 runtimes.
- Updated dependencies [ca889af]
- Updated dependencies [567e89a]
- Updated dependencies [1e799b1]
- Updated dependencies [8edf32e]
- Updated dependencies [19cfc3a]
- Updated dependencies [c514159]
- Updated dependencies [15b8d88]
- Updated dependencies [d25b154]
- Updated dependencies [5b7ece6]
- Updated dependencies [f122ec3]
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ai-realtime-client@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 4763f00: MJ Meet 2.0 redesign. Meet's tabs are now `Meetings` and `Library` (the Conversation Console and Operations resources stay registered for Contact Center / Telephony Operations).
  - `@memberjunction/livekit-room-core`: one local-timezone meeting timestamp formatter (`FormatMeetingTimestamp`, `FormatMeetingRange`, `FormatMeetingElapsed`), honest artifact readiness (`Video + Recap` / `Notes only` / `No recording`; replay only with playable media), AI co-host behavior presets (`On Cue` / `Silent Scribe` / `Co-Host` mapped onto turn-taking), a single overlay/drawer coordinator reducer, and the whiteboard↔meeting association convention.
  - `@memberjunction/ng-whiteboard` / `@memberjunction/ng-livekit-room`: full-bleed stage with a floating top bar, one dock, one coordinated right drawer (AI Memory / People & AI / Chat), an AI presence tile, Studio whiteboard mode, and `lkDrawerMemory` / `lkDrawerPeopleAi` / `lkMoreMenu` projection slots.
  - `@memberjunction/ng-mj-livekit-room`: the room binding drives the one overlay coordinator (`DispatchOverlay`), renders the real Invite People dialog (`InviteSender`), projects the AI Memory drawer (linked records, proposed actions, live notes) and People & AI (add agent with behavior + collapsible model/voice tuning, pause, tune, remove), explains recording availability (`RecordingAvailability`), forwards `ShowExplorerBack` / `ExplorerBackRequested` and `BehaviorMode`, and saves whiteboards linked to their `MeetingID`. Adds the green room, unified schedule/edit form, notes-only aware recap, and pure Meet Home row builders (`BuildMeetAgendaRows`, `BuildMeetMemoryRows`, `LoadMeetRecordingFlags`).
  - `@memberjunction/ng-base-application`: `MeetActiveSessionService` enforces single-call ownership: `RegisterSession(info, ownerToken, callbacks)` refuses a second owner, and `UpdateSession` / `SetImmersive` / `UnregisterSession` are no-ops for anyone but the owner (`ForceClearSession` on sign-out; `CreateMeetSessionOwnerToken` mints tokens). Also `ImmersiveModeActive$`, `ReturnToCall` (`RestoreCall` callback), and `AiAgentStatus` / `StageMode` on the snapshot. `StartSession` / `ClearSession` / `SetImmersiveModeActive` are replaced by the owner-scoped methods.
  - `@memberjunction/ng-ui-components`: `MJMenuTriggerDirective` exposes `IsOpen` and `Close()` so hosts can coordinate a menu with other overlays.
  - `@memberjunction/ng-realtime-media`: `<mj-media-controls>` emits `ShareMenuOpened` / `ShareMenuClosed` and offers `CloseShareMenu()`.
  - `@memberjunction/server` / `@memberjunction/graphql-dataprovider`: `StartMeeting` accepts optional `StartMeetingInput` (`AgentTurnMode` / `AgentTurnAddressing`, default `Active` / `Auto`); `UpdateMeeting` fails before removing agents when any participant save fails; recording-segment lookup failures propagate instead of reading as "no recording"; `StartLiveKitAgentRoomSession` returns the started bot's `AgentIdentity`.
  - `@memberjunction/ng-explorer-core` / `@memberjunction/ng-explorer-app`: immersive mode collapses the shell header and tab strip and suppresses the floating chat FAB during an on-screen call; the floating PiP is a compact audio-first pill (or compact video card); Meet Home has one launch bar (Start meeting → Green Room, Schedule, meeting code → Green Room), Today's Agenda and Recent Meeting Memory, a filterable Library, a schedule confirmation that never forces the Green Room, `← Explorer` minimize-to-PiP, and the post-call recap on leave.

  Reliability and honesty fixes:
  - `@memberjunction/core`: the Meet app's `Library` nav item now uses its own `MeetLibraryResource` driver class (`metadata/applications/.meet-application.json`).
  - `@memberjunction/server` / `@memberjunction/graphql-dataprovider`: `UpdateMeetingInput.RemoveAgentIDs` removes a replaced or cleared scheduled AI co-host; `CreateMeetingGuestInviteResult.EmailSent` reports whether the guest invite email was actually delivered.
  - `@memberjunction/ng-shared`: `NavigationService.ObserveTabActive(tabId)` and `FindNavItemByLabel` (with `LEGACY_NAV_ITEM_LABEL_ALIASES`, so saved `Meet Home` references land on `Meetings`).
  - `@memberjunction/livekit-room-core`: one exclusive overlay surface (`ReturnDrawer` restores the displaced drawer), `MJ_WHITEBOARD_ARTIFACT_TYPE_ID` + `IsWhiteboardArtifactForMeeting`, `CheckWallClockInTimeZone` (DST gap/overlap), `ResolveMeetPublicBaseUrl`, a `recording` error kind, and the honest `Voice muted` presence status.
  - `@memberjunction/ng-livekit-room` / `@memberjunction/ng-whiteboard`: `ShortcutsActive` (background/minimized rooms ignore Space/M/V and release push-to-talk on minimize, tab switch, blur and destroy), a room-owned `WhiteboardState` that survives Stage ↔ Whiteboard, `WhiteboardDirty`, local agent voice muting (`Muted` on participant audio, Silent Scribe muted), a single People & AI roster (`ProjectedAgentKeys`), floating top bar/dock and a full-width drawer sheet under 768px, token-only colours and a contrast-safe AI badge.
  - `@memberjunction/ng-mj-livekit-room`: no fake success — approval requires an executor's acknowledgement, the recap's Ask box requires an `AskAgentHandler`; inline agent Tune with a real restart; recording stop/pause resolves the server's active egress and never disconnects on failure; debounced whiteboard auto-save into one artifact with a flush before leave/end; invite dialog stale-match guard and honest delivery states; playable-only recap media with lookup-error and `loadedmetadata` autoplay; `Transcript Highlights` labelling; Library rows open board/chat-only meetings; schedule form agent reconciliation, DST validation and timer cleanup.
  - `@memberjunction/ng-explorer-core` / `@memberjunction/ng-base-application`: an immutable connected-call snapshot (`ConnectedCall`) so browsing never retargets the live room, join-attempt cancellation, unused instant meetings ended on abandonment, foreground-gated shortcuts, `MeetLibraryResource`, exact-tab PiP Return (`SourceTabId`), Green Room invite, `phase=schedule&meetingId` edit deep links, absolute shared links, `.ics` kept after edits, a real proposed-action executor (`MJ: Tasks`) and recap Ask handler.

- f0507b7: Add persistent public/DM/reply/file meeting chat (`MeetingChatMessage` with strict DB DM row-level security and `Meeting.ChatPolicy`), chronological FIFO raise-hand queues (`mj.handRaised`), floating emoji burst reactions (`mj.reaction`), opt-in server `BaseSpeechToText` live captions (`lk.transcription`) persisted to `MJ: Transcripts` and a WebVTT sidecar (`Meeting.TranscriptID`, `Meeting.CaptionsFileID`), and chunk-free `mj.whiteboard` Text Streams with late-joiner sync (`mj.whiteboard.syncReq`) and Save to MJ Artifact persistence.
- 303c70b: Add instant Meet Now rooms, unauthenticated standalone `/meet/:code` and Magic Link external guest routes backed by `GuestMeetingResolver` with fail-closed pre-JWT Waiting Room admission, dual-key passcode rate limiting, Host/Co-Host moderation controls, blocking Recording Consent modal and chime, and native SQL Server + PostgreSQL Row-Level Security filters across Meeting, MeetingParticipant, and MeetingWaitingRoomEntry.
- 94409e7: Add native `MJMeetProvider` and `MJMeetTranscriptSource` (`RequiresProviderCredentials = false`), seed `MJMeet` provider metadata and `MEETING_PROVIDER_IDS.MJ_MEET`, and ship the layered L0/L1/L2 MJ Meet scheduling, RFC-5545 `.ics`, dial-in (`tel:+1...,,PIN#`), embed card, quick-meet, and `BaseDashboardPart` dashboard widgets (`MeetQuickLaunchWidget`, `MeetUpcomingMeetingsWidget`).

### Patch Changes

- 88aa27f: Upgrade LiveKit adaptive simulcast media defaults, add Krisp-to-OSS RNNoise AudioWorklet noise-cancellation fallback, BT/USB device hot-swap recovery, local WebAudio RMS muted-speech detection, collapsible L1 WebRTC connection diagnostics drawer, E2EE disclosure warning banner, and focus-guarded meeting keyboard shortcuts.
- d8116b5: Upgrade LiveKit client/server SDK dependency floors (`livekit-client@^2.19.2`, `livekit-server-sdk@^2.15.4`), add canonical `mj.*/lk.*` topic/attribute registries with legacy `lk-*` read compatibility, extend L0 room controller and media-worker RPC/stream/telemetry seams, enforce selective bot metadata permissions and E2EE room refusal, wire server-backed participant audio mute, chat/hand-raise routing, and bridge transcript sink fidelity (`ReplacesPrevious`, `IsThought` exclusion, `narration` hiding, utterance timing, and `UserID` resolution).
- e3eb91a: Upgrade MJ Meet pre-join Green Room with live camera/speaker testing, effect toggles, iOS audio unlock, Screen Wake Lock, and UserInfoEngine persistence; add 9/16/25 paginated gallery with speaker bubbling and Host Spotlight (`mj.roomState`); and add Explorer-wide `MeetActiveSessionService` + global Floating PiP & Document PiP support.
- 2b49e09: Apply real live Blur and Virtual Background processing to the MJ Meet Green Room camera preview. New `LiveKitPreviewBackgroundEffects` wraps the pre-join camera track in a user-provided `LocalVideoTrack`, runs `@livekit/track-processors` on it (serialized, superseding stale requests), and releases MediaPipe/WebGL resources via `stopProcessor(false)` without stopping the host-owned camera. `ApplyBackgroundEffect` now switches an existing `BackgroundProcessor` in place (`switchTo`) and rasterizes SVG data-URI backdrops to PNG before `VirtualBackground` loads them. `MJMeetingLobbyComponent` feeds the processed stream into `<mj-camera-check>`, re-applies on camera switch/saved preference, tears down on Join/Back/destroy/camera-off, and shows a non-blocking hint when background processors are unsupported.
- 0a6bfe6: Add screen-share tab/system audio capture (`Track.Source.ScreenShareAudio`), `detail`/`motion` `contentHint` hints, host `SharePolicy` (`Everyone`/`HostOnly`) with takeover confirmation, `<mj-media-stage>` fit/100% zoom & pan, and normalized `0..1` live SVG vector annotations (`<mj-media-annotation-overlay>` over `mj.annotate`).
- Updated dependencies [e8f3172]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [e3eb91a]
- Updated dependencies [0a6bfe6]
- Updated dependencies [57a3e8c]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-realtime-client@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [7bb2acf]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/ai-realtime-client@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- 0107be8: Meet / LiveKit fixes (#7091): every room recording names its storage sink, built from the meeting-recording MJStorage account (object key from that account's driver, new `FileStorageBase.GetStorageKey`), so recording works on LiveKit Cloud; with `MJ_MEETING_RECORDING_STORAGE_PROVIDER` unset, recordings still go to the egress server's own storage as before. `StartMeeting` checks the LiveKit config before it writes, and on a meeting that is already Live it only rejoins. Explorer's Meetings screen starts the meeting when the host joins and ends it on "End meeting for everyone" (a failed end still stops the agents and is shown). The meeting agent picker offers every active agent, searchable.
- Updated dependencies [23f0b1d]
- Updated dependencies [0a2afc0]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [590017c]
- Updated dependencies [9745fa2]
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/ai-realtime-client@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/ai-realtime-client@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [3c70bf7]
- Updated dependencies [60b406c]
- Updated dependencies [d635ec5]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/ai-realtime-client@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [1351528]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [c51c6f3]
- Updated dependencies [9d82caa]
- Updated dependencies [2b4969f]
- Updated dependencies [6ea73e6]
- Updated dependencies [ce32cbf]
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/ai-realtime-client@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [03bb8b6]
- Updated dependencies [31cc053]
- Updated dependencies [0693b9b]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
- Updated dependencies [5c4fa7c]
- Updated dependencies [7ace3ee]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/ai-realtime-client@6.3.0-edge.0

## 6.2.0

### Patch Changes

- 7ada797: The participant attributes that say who an agent may see in a meeting now live in `@memberjunction/ai`, so the browser's room, the server that records a person's choice, and an agent's bot share one definition: `REALTIME_AGENT_CAN_SEE_ATTRIBUTE` (`mj.agentCanSee`), `REALTIME_AGENT_WATCHES_ATTRIBUTE` (`mj.agentWatches`), and the readers `AllowsAgentVision` and `IsAgentWatching` (only the value `'true'` counts). `@memberjunction/livekit-room-core` reads them through these and no longer exports its own `LIVEKIT_AGENT_CAN_SEE_ATTRIBUTE` / `LIVEKIT_AGENT_WATCHES_ATTRIBUTE`, added earlier in this release.
- 435a69b: The meeting room shares a screen through `/media` display capture, so it can share one panel of the page as the call does. `LiveKitRoomController` asks the browser's picker through `RequestDisplayCapture` (a constructor option, `RequestScreenShare`, lets a test pass its own), caps the shared track at 1080p and 30 fps with `applyConstraints`, as LiveKit caps its own capture, and publishes it with `publishTrack(track, { source: ScreenShare })`; stopping unpublishes it and releases the capture, and leaving releases it too. A share stopped, or ended in the browser, while the picker was open or the track was publishing is withdrawn. A picker the user closes shares nothing and is no longer reported as an error; a share the browser refuses is a `device` error with the picker's reason. `ILiveKitRoomController.SetScreenShareEnabled` and `ChangeScreenShare` take a surface as before or the capture's options (`DisplayCaptureSurface | DisplayCaptureOptions`), so one panel can be shared with its name, and `LiveKitLocalMediaState.ScreenSharePanelLabel` carries the name while it is shared; the preview room takes the same request. `ToScreenShareCaptureOptions` is deprecated. In `ng-livekit-room`, the control bar's Share menu lists panels under "This panel" (`SharePanels`, `PanelShareRequested`); `mj-livekit-room` marks its whiteboard as a panel (`mjSharePanel="Whiteboard"`), lists the panels on screen that do not hold the room, shares the picked one, names it in the share preview ("Sharing a panel: Whiteboard"), and stops the share when the shared panel goes away. The room's whiteboard shows its board again: its surface set `display: block` on the board host, which overrode the host's flex column and left the board with no height.
- b09fe34: The meeting room shows an agent's avatar. The room core maps the camera track an agent's bot publishes the avatar on (`REALTIME_AGENT_AVATAR_TRACK_NAME`, `agent-avatar`, now shared by the bot's publisher) to the participant's avatar instead of a camera, so its tile carries the "AI-generated video" label, and reads the bot's `mj.agentAvatar` attribute (`ReadAgentAvatarAttribute`) into `LiveKitParticipantView.AvatarAudioOnly`. `mj-media-tile` now shows an avatar whole, the full portrait with bars, in every tile: meeting tiles, and the call's avatar on the stage and in picture-in-picture. Its new `AvatarVideoFit` (default `'contain'`) lets a host fill the tile with `'cover'` instead; other video still fills its tile. When an agent's bot says audio only, the MJ room shows everyone one info notice per agent per join ("Audio only for Sage: the avatar can't be shown in this meeting"), dismissible and hiding itself after 10 seconds; `AvatarNoticeLabels` lets a host word it. Its words come from `ng-realtime-media`'s `AvatarNoticeText`, which gains an options argument (`{ NameAgent: true }` names the agent on a call's lines, for meetings; calls are unchanged) and takes `null` for a reason it doesn't know, giving the new `AVATAR_NOTICE_UNKNOWN_REASON_TEXT`.
- 5b2c8a8: The meeting room's chat marks a message that fails to send "Not sent", with a Retry. Before, `<mj-livekit-room>` showed the user's message at once and kept showing it as sent when it never went out; the failure reached only `ErrorOccurred`, which nothing in the room showed. The message still shows at once. When it does not go out (the send failed, a `BeforeSendData` handler canceled it, or there is no room), a "Not sent" line with a Retry button appears under it; Retry removes it and sends the text again as a new message at the end of the chat, where the others will see it. If the chat panel was closed by then, the chat button's unread badge counts the failure. A message that goes out looks as before. `ChatMessage` now reports the user's own message once it has gone out, and not at all when it does not. `LiveKitChatMessage.NotSent` marks such a message, and the chat panel has a `Retry` output. In `livekit-room-core`, `ILiveKitRoomController.SendData` resolves `true` when the message went out and `false` when it did not; `LiveKitRoomController` still raises a failed publish as an `error` of kind `data`, and the preview room resolves `false` only for a canceled message or outside the room.
- 33d4f4f: The meeting room says when a share, camera, microphone or the room's sound fails while it is connected. Before, these errors reached only the room's connection overlay, which is hidden while connected, so a share the browser refused looked like a click that did nothing. `<mj-livekit-agent-room>` shows the latest device error as a dismissible error notice in its notice stack, after the notice about what the agent sees, worded as "Couldn't <what the user asked for>: <the reason given>": "Couldn't start sharing: To share only the panel, choose this tab in the browser's picker." for a "This panel" share where the user picked another surface, "Couldn't turn on your camera: Could not start video source" for a camera that won't start. A share picker the user closes is still no error and shows nothing. The notice goes when the user dismisses it, asks for another change to their devices (the room's `BeforeMediaToggle` or `BeforeDeviceSwitch`), leaves, or joins again; device errors before the room connects are left to its connection overlay, and every error is still re-emitted on `ErrorOccurred`. In `livekit-room-core`, a `device` error says which device it is about and what the user asked of it: `LiveKitRoomError.Device`, a new `LiveKitErrorDevice` with `Media` (`'microphone' | 'camera' | 'screen' | 'speaker'`) and `Change` (`'on' | 'off' | 'switch'`, absent when the room can't tell). `LiveKitRoomController` sets it when turning the microphone, camera or share on or off, switching a device, or starting the room's sound fails, and on LiveKit's `MediaDevicesError` (the device kind only); the preview room sets it for a share or a camera or microphone that fails to start. A device error about no one device (listing the devices) has none. Error messages are unchanged.
- 4ee3b59: A microphone or camera that fails while joining a LiveKit meeting no longer fails the join. `LiveKitRoomController.Connect` turned the devices on inside the same `try` as the connection, so a microphone the browser refused set the room to "Connection failed: Failed to connect to the room." although LiveKit had connected, and "Try again" failed the same way. The devices now start once the connection is made, each on its own: one that fails is left off and reported as a `device` error (`Failed to enable microphone.` with `Device: { Media: 'microphone', Change: 'on' }`, after LiveKit's own report), the other still starts, and the join completes. `<mj-livekit-agent-room>` then shows its device notice over the connected room ("Couldn't turn on your microphone: Permission denied"), and the user can turn the device on from the control bar. Only a failed connection fails the join: `Connect` rejects, the status is `'error'` and a `connect` error is emitted. If the user leaves while a device starts (the browser's permission prompt can stay open a while), no other device starts and no `connected` is emitted.
- efe4738: New package `@memberjunction/ng-realtime-media`: provider-neutral media UI that renders the `/media` models of `@memberjunction/ai-realtime-client`. It holds the participant tile (`mj-media-tile`), the audio meter (`mj-audio-meter`), the agent-state indicator (`mj-agent-state`), the connection overlay (`mj-connection-overlay`) and the device menu (`mj-media-device-menu`), moved out of `ng-livekit-room` so the realtime overlay and the meeting room share one implementation. A tile never plays audio, and text over video stays light in dark mode.

  `ng-livekit-room` renders the new components. Each remote voice now plays from a hidden player outside the layouts (`mj-livekit-participant-audio`), so split view and the whiteboard no longer silence participants without a tile. The old `mj-livekit-participant-tile`, `-audio-meter`, `-agent-state`, `-connection-overlay` and `-device-menu` components stay as deprecated wrappers around the new ones, with the same inputs and outputs.

  `livekit-room-core` adds `ToMediaParticipant`, `ToMediaDevice` and `ToLiveKitDeviceKind`, which map LiveKit views to the `/media` models (memoized, so a tile never reattaches its video), and exports the meter's `AUDIO_METER_ATTACK` and `AUDIO_METER_DECAY`. The `/media` model gains `MediaAgentState`, `MediaConnectionStatus`, `MediaDisconnectReason`, `MediaConnectionQuality`, `MediaDeviceSelection`, a `speaker` device kind, and the tile's optional participant fields (`PreferredVideo`, `IsMuted`, `ConnectionQuality`, `GetAudioLevel`).

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- a16b39d: `LiveKitPreviewRoomController` is a meeting-room controller that needs no LiveKit server, for trying the room UI: `mj-livekit-room` runs on it through `LIVEKIT_ROOM_CONTROLLER_FACTORY`. Your camera, microphone and screen share are real (the camera and microphone on the shared `MediaPreview`, the share through the browser's picker); the other people are simulated (by default an agent and three participants, `LIVEKIT_PREVIEW_PEOPLE`) and take turns speaking. Nothing is sent anywhere. A participant view can now carry media from outside LiveKit (`LiveKitParticipantView.Media`), which `ToMediaParticipant` shows in place of the participant's LiveKit tracks and level; `ToMediaDeviceKind` maps a LiveKit device kind to a `/media` one.
- aee2d53: Full-duplex realtime models improvements, speech-tuned Meet room options, audio telemetry, and disconnect reason handling:
  - **FullDuplex metadata**: Added `FullDuplex?: boolean` to Realtime section of `IAIModelConfiguration` with cascaded metadata resolution and helper `ResolveIsModelFullDuplex`. Seeded metadata for full-duplex models (Gemini 3.8 Live family, GPT-Live 1).
  - **Coordinator turn-taking tools & ResolveHostTools seam**: Withhold turn-taking tools (`turnTakingTools = []`) when model is full-duplex. Added `ResolveHostTools` callback seam to `PrepareClientSessionInput` allowing dynamic resolution of host tools based on resolved model/vendor/driver before session startup.
  - **Energy gate bypass**: Bypassed `FullDuplexTurnGate` and `HumanSpeechDetector` for full-duplex models by default unless `MJ_REALTIME_MODERATOR_MODE=on`.
  - **Speech-tuned Meet RoomOptions**: Configured speech defaults (`dtx: false`, `red: true`, `audioPreset: AudioPresets.speech`, `audioCaptureDefaults`) overridable via `RoomOptions` input.
  - **Audio telemetry**: Added inbound inter-frame gap histogram per participant, outbound `queuedDuration` and underrun tracking, event-loop delay p99 (`perf_hooks.monitorEventLoopDelay`) with 30s rolling window, and speech-to-audio latency logging.
  - **LiveKit disconnect reason**: Mapped `null`/`undefined` disconnect reason from `livekit-client` to `'connection-lost'` rather than `'client-initiated'`.
  - **Interaction lifecycle**: Added optional `Status` override on `CloseInteractionParams`.

- 5e1e343: `mj-media-controls` (ng-realtime-media) is a call's microphone, camera and Share buttons, drawn as round `mjButton`s. Share is a split button: its main part asks the browser's picker with no preference, or stops sharing; its arrow opens a menu that asks for an entire screen, a window or a browser tab first and, when the host lists `SharePanels`, offers "This panel" with one of them. The arrow hides while the user shares. It emits `MicrophoneToggled`, `CameraToggled`, `ShareRequested` (`MediaShareRequest`) and `StopShareRequested`.

  The LiveKit room's control bar renders it for its media buttons, and its other buttons become round `mjButton`s. The bar gains `EnableShareMenu` (off by default) and `ScreenShareRequested`; the room turns the menu on and starts the share with `LiveKitRoomController.SetScreenShareEnabled(true, surface)`, which now takes the kind of surface to offer first and passes it to LiveKit as `displaySurface` (`ToScreenShareCaptureOptions`). The chat and participants buttons are named with the counts their badges show.

  `mj-menu-item` shows an arrow after its label when it opens a submenu.

- f1fb411: `mj-self-view` (ng-realtime-media) is the user's own tile, as `mj-media-tile` draws it with the camera mirrored, with an "Agent can see this" badge ("Agents can see this" with more than one agent) while the host says frames reach an agent, and a Hide button (`HideRequested`). `mj-share-preview` shows what the user shares, whole and not mirrored, labelled by the kind of surface ("Sharing a window"), with Stop sharing and Change (`StopRequested`, `ChangeRequested`). `mj-media-tile` gains `Mirror`, which mirrors the camera only.

  The LiveKit room draws the user's own tile with them in every layout: their self-view, or their share preview while they share. Hide (in the grid and filmstrip) leaves a "Self-view hidden · Show" chip in the stage's top-left corner for the session; the camera stays on. Your own tile no longer has a pin button. `LiveKitRoomController.ChangeScreenShare(preferredSurface?)` stops a share and asks the browser's picker again, and `LiveKitLocalMediaState.ScreenShareSurface` says what is shared. `/media` exports `CapturedSurfaceOf(track)`, which reads the kind of surface from any captured display track.

- d853bf8: A channel's frames sent through its context's `SendVideoFrame` (`RealtimeChannelContext`, `@memberjunction/realtime-runtime`) now go through the session's `VideoSourceArbiter` as the channel's own source, under the id its frame bridge uses (`<channel key>#<instance>`): they reach the model only while the arbiter picks that source, the model is told when it switches, and nothing is sent while the channel's exposure is below pixels. Before, they went straight to the model. The member is deprecated in favour of `ChannelInboundVideoBridge`; the context's `Client` still writes past the arbiter, as does the runtime's own `SendVideoFrame`, whose TSDoc now says so.

  Deprecated, with nothing reading them: `RealtimeVideoConfig.provider` and `providers` (`@memberjunction/ai-agents`). The model is chosen with `realtime.modelPreference`, or with `realtime.video.enabled` the first model that shows an avatar; an avatar's settings are its persona binding's `VendorSettings.Avatar`. A session whose configuration sets either key logs one line per agent naming them, and `FindDeprecatedRealtimeVideoKeys` reports them as data. The TSDoc of `enabled` and `avatarId` now says what they do: `enabled` asks for an avatar and does not start the camera, and `avatarId` names one of the model's Video persona bindings.

  Also deprecated: `BaseRealtimeModel.SupportsVideo` (`@memberjunction/ai`), which no driver overrides and nothing reads (video is declared by `Capabilities.SupportedInboundTracks` / `SupportedOutboundTracks` and `SupportsAvatarOutput`); `LiveKitAudioMeter` and `LiveKitAudioMeterFrame` (`@memberjunction/livekit-room-core`) in favour of `AudioLevelSmoother`, which gives the same frames with the room's settings (the `AUDIO_METER_*` constants stay); and `CreateCameraCapture` (`@memberjunction/ai-realtime-client`) in favour of `LocalMediaController` and `FrameSampler`.

  Removed, since no release shipped it: `ToScreenShareCaptureOptions` from `@memberjunction/livekit-room-core`.

- dcc5a44: The meeting room lets each person choose whether an agent sees their camera and shared screen. Two LiveKit participant attributes carry it: `mj.agentCanSee` (the person allows it; the server sets it, since a participant's token can't change its own attributes) and `mj.agentWatches` (an agent's bot watches). `LiveKitRoomController` reads them into `LiveKitRoomState.AgentWatching`, `LiveKitLocalMediaState.AgentVisionOn` and each participant view's `AgentCanSee`, which the tiles show as "Agent can see" ("Agents can see" in a room with more than one agent). `mj-livekit-room` offers the "Let the agent see me" switch only while an agent watches (`EnableAgentVisionControl` turns it off) and reports the person's choice through `AgentVisionChange`; the room changes nothing itself. The preview room simulates it: its agent watches, Ada allows it, and `LiveKitPreviewRoomController.SetAgentVision` records your choice at once, which `mj-livekit-agent-room` does in preview mode.
- d3cfd90: In a meeting, `mj-livekit-agent-room` now asks MJAPI to record the user's choice of whether agents may see their camera and shared screen (`GraphQLLiveKitClient.SetAgentVision`); the room shows the change once LiveKit reports it. When MJAPI can't record it, a dismissible notice over the room says why ("Couldn't change what the agent sees: …"), the room stays open, and `ErrorOccurred` reports it with the new `LiveKitRoomError` kind `'agent-vision'`. The preview room still records the choice itself.
- a96c392: `LiveKitRoomController` clears the state's `Local` and `RoomName` when the user leaves or the connection ends, as the preview room does (#5391). Its reset merged an initial state that left both out over the current state, so both kept their values: after leaving, the state still named the room and held the user's own participant view, which the meeting room lists among its participants. A `beforeDisconnect` handler still reads both, and the disconnect reason still outlasts the reset; `stateChanged` and `disconnected` handlers now get the state without them, and joining again sets them once connected. The reset's type now requires every state field but `DisconnectReason`, so a field added to `LiveKitRoomState` later can't be left out of it.
- 6eec932: The meeting room runs on any room controller. `ILiveKitRoomController` in `@memberjunction/livekit-room-core` is what `mj-livekit-room` drives: the connection, local media, the data channel, effects, devices, and the room's state and events. `LiveKitRoomController` implements it and stays the default. `LIVEKIT_ROOM_CONTROLLER_FACTORY` and the room's `Controller` are now typed to the interface, so a host can provide its own controller; code that assigns `Controller` to a variable typed `LiveKitRoomController` should type it `ILiveKitRoomController` instead.
- d09f068: The meeting room's lobby runs on the shared `MediaPreview` and renders `mj-camera-check` itself, instead of the deprecated `mj-livekit-prejoin` wrapper and its `LiveKitMediaPreview`. The lobby starts the microphone and camera as the room's `StartWithMicrophone` and `StartWithCamera` say (the wrapper always started the microphone), lets the user pick devices, frees them before the room connects with the name and devices chosen, and frees them if the room goes away first. `LOCAL_MEDIA_CONTROLLER_FACTORY` in `@memberjunction/ng-realtime-media` makes the camera-and-microphone controller a component runs on (the browser's `LocalMediaController` by default; a test provides a fake). `LiveKitMediaPreview` in `@memberjunction/livekit-room-core` is deprecated in favor of `MediaPreview`; `mj-livekit-prejoin` stays exported, deprecated.
- Updated dependencies [0d81c53]
- Updated dependencies [1419ba7]
- Updated dependencies [d17de94]
- Updated dependencies [c8409ce]
- Updated dependencies [7ada797]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [293c316]
- Updated dependencies [b518dfa]
- Updated dependencies [ecf36eb]
- Updated dependencies [709de1a]
- Updated dependencies [155aa45]
- Updated dependencies [4412e85]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [15a4333]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [a4b23b7]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [5da3ad2]
- Updated dependencies [8f370b3]
- Updated dependencies [81aea34]
- Updated dependencies [e1dd673]
- Updated dependencies [f3c6161]
- Updated dependencies [5148534]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [ce1a5c3]
- Updated dependencies [4283a82]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [4c0eaec]
- Updated dependencies [1d43161]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [318084b]
- Updated dependencies [69bf67c]
- Updated dependencies [29b6ec3]
- Updated dependencies [1141164]
- Updated dependencies [230cdad]
- Updated dependencies [efe4738]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [a610c6e]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [d9da1ad]
- Updated dependencies [4e4c82d]
- Updated dependencies [c5472d2]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [ca2791b]
- Updated dependencies [1ea4085]
- Updated dependencies [22c9074]
- Updated dependencies [7f243eb]
- Updated dependencies [a3fcce8]
- Updated dependencies [a08ed58]
- Updated dependencies [2bc4677]
- Updated dependencies [42f8016]
- Updated dependencies [6b587b3]
- Updated dependencies [891dc77]
- Updated dependencies [98dbb78]
- Updated dependencies [0a952ee]
- Updated dependencies [6b0de38]
- Updated dependencies [cb1e602]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [84a0c60]
- Updated dependencies [5acbec6]
- Updated dependencies [6c8798b]
- Updated dependencies [3977917]
- Updated dependencies [20d1f4a]
- Updated dependencies [f1fb411]
- Updated dependencies [4ef13d6]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [72dd65c]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [7fb8598]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [44428b5]
- Updated dependencies [1b8791e]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [afe9eb4]
- Updated dependencies [c9e1891]
- Updated dependencies [4d647e6]
- Updated dependencies [bea2386]
- Updated dependencies [17a4137]
- Updated dependencies [36a3f9e]
- Updated dependencies [d2cb42e]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [cf50330]
- Updated dependencies [cbddadb]
- Updated dependencies [c4645bc]
- Updated dependencies [72e082b]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [e962151]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [f00d5fc]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [fc3da91]
  - @memberjunction/ai@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/ai-realtime-client@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [59e32e0]
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/ai-realtime-client@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [4283a82]
- Updated dependencies [4c0eaec]
- Updated dependencies [c018cb9]
- Updated dependencies [6b0de38]
- Updated dependencies [84a0c60]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [b0b2cc9]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7
  - @memberjunction/ai-realtime-client@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [4c6a28b]
- Updated dependencies [709de1a]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [914e6ff]
- Updated dependencies [1141164]
- Updated dependencies [a610c6e]
- Updated dependencies [cb1e602]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ai-realtime-client@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [0d81c53]
- Updated dependencies [3080e83]
- Updated dependencies [81aea34]
- Updated dependencies [2274f42]
- Updated dependencies [230cdad]
- Updated dependencies [4e4c82d]
- Updated dependencies [72dd65c]
- Updated dependencies [7fb8598]
- Updated dependencies [17a4137]
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ai-realtime-client@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- 7ada797: The participant attributes that say who an agent may see in a meeting now live in `@memberjunction/ai`, so the browser's room, the server that records a person's choice, and an agent's bot share one definition: `REALTIME_AGENT_CAN_SEE_ATTRIBUTE` (`mj.agentCanSee`), `REALTIME_AGENT_WATCHES_ATTRIBUTE` (`mj.agentWatches`), and the readers `AllowsAgentVision` and `IsAgentWatching` (only the value `'true'` counts). `@memberjunction/livekit-room-core` reads them through these and no longer exports its own `LIVEKIT_AGENT_CAN_SEE_ATTRIBUTE` / `LIVEKIT_AGENT_WATCHES_ATTRIBUTE`, added earlier in this release.
- 435a69b: The meeting room shares a screen through `/media` display capture, so it can share one panel of the page as the call does. `LiveKitRoomController` asks the browser's picker through `RequestDisplayCapture` (a constructor option, `RequestScreenShare`, lets a test pass its own), caps the shared track at 1080p and 30 fps with `applyConstraints`, as LiveKit caps its own capture, and publishes it with `publishTrack(track, { source: ScreenShare })`; stopping unpublishes it and releases the capture, and leaving releases it too. A share stopped, or ended in the browser, while the picker was open or the track was publishing is withdrawn. A picker the user closes shares nothing and is no longer reported as an error; a share the browser refuses is a `device` error with the picker's reason. `ILiveKitRoomController.SetScreenShareEnabled` and `ChangeScreenShare` take a surface as before or the capture's options (`DisplayCaptureSurface | DisplayCaptureOptions`), so one panel can be shared with its name, and `LiveKitLocalMediaState.ScreenSharePanelLabel` carries the name while it is shared; the preview room takes the same request. `ToScreenShareCaptureOptions` is deprecated. In `ng-livekit-room`, the control bar's Share menu lists panels under "This panel" (`SharePanels`, `PanelShareRequested`); `mj-livekit-room` marks its whiteboard as a panel (`mjSharePanel="Whiteboard"`), lists the panels on screen that do not hold the room, shares the picked one, names it in the share preview ("Sharing a panel: Whiteboard"), and stops the share when the shared panel goes away. The room's whiteboard shows its board again: its surface set `display: block` on the board host, which overrode the host's flex column and left the board with no height.
- b09fe34: The meeting room shows an agent's avatar. The room core maps the camera track an agent's bot publishes the avatar on (`REALTIME_AGENT_AVATAR_TRACK_NAME`, `agent-avatar`, now shared by the bot's publisher) to the participant's avatar instead of a camera, so its tile carries the "AI-generated video" label, and reads the bot's `mj.agentAvatar` attribute (`ReadAgentAvatarAttribute`) into `LiveKitParticipantView.AvatarAudioOnly`. `mj-media-tile` now shows an avatar whole, the full portrait with bars, in every tile: meeting tiles, and the call's avatar on the stage and in picture-in-picture. Its new `AvatarVideoFit` (default `'contain'`) lets a host fill the tile with `'cover'` instead; other video still fills its tile. When an agent's bot says audio only, the MJ room shows everyone one info notice per agent per join ("Audio only for Sage: the avatar can't be shown in this meeting"), dismissible and hiding itself after 10 seconds; `AvatarNoticeLabels` lets a host word it. Its words come from `ng-realtime-media`'s `AvatarNoticeText`, which gains an options argument (`{ NameAgent: true }` names the agent on a call's lines, for meetings; calls are unchanged) and takes `null` for a reason it doesn't know, giving the new `AVATAR_NOTICE_UNKNOWN_REASON_TEXT`.
- 5b2c8a8: The meeting room's chat marks a message that fails to send "Not sent", with a Retry. Before, `<mj-livekit-room>` showed the user's message at once and kept showing it as sent when it never went out; the failure reached only `ErrorOccurred`, which nothing in the room showed. The message still shows at once. When it does not go out (the send failed, a `BeforeSendData` handler canceled it, or there is no room), a "Not sent" line with a Retry button appears under it; Retry removes it and sends the text again as a new message at the end of the chat, where the others will see it. If the chat panel was closed by then, the chat button's unread badge counts the failure. A message that goes out looks as before. `ChatMessage` now reports the user's own message once it has gone out, and not at all when it does not. `LiveKitChatMessage.NotSent` marks such a message, and the chat panel has a `Retry` output. In `livekit-room-core`, `ILiveKitRoomController.SendData` resolves `true` when the message went out and `false` when it did not; `LiveKitRoomController` still raises a failed publish as an `error` of kind `data`, and the preview room resolves `false` only for a canceled message or outside the room.
- 33d4f4f: The meeting room says when a share, camera, microphone or the room's sound fails while it is connected. Before, these errors reached only the room's connection overlay, which is hidden while connected, so a share the browser refused looked like a click that did nothing. `<mj-livekit-agent-room>` shows the latest device error as a dismissible error notice in its notice stack, after the notice about what the agent sees, worded as "Couldn't <what the user asked for>: <the reason given>": "Couldn't start sharing: To share only the panel, choose this tab in the browser's picker." for a "This panel" share where the user picked another surface, "Couldn't turn on your camera: Could not start video source" for a camera that won't start. A share picker the user closes is still no error and shows nothing. The notice goes when the user dismisses it, asks for another change to their devices (the room's `BeforeMediaToggle` or `BeforeDeviceSwitch`), leaves, or joins again; device errors before the room connects are left to its connection overlay, and every error is still re-emitted on `ErrorOccurred`. In `livekit-room-core`, a `device` error says which device it is about and what the user asked of it: `LiveKitRoomError.Device`, a new `LiveKitErrorDevice` with `Media` (`'microphone' | 'camera' | 'screen' | 'speaker'`) and `Change` (`'on' | 'off' | 'switch'`, absent when the room can't tell). `LiveKitRoomController` sets it when turning the microphone, camera or share on or off, switching a device, or starting the room's sound fails, and on LiveKit's `MediaDevicesError` (the device kind only); the preview room sets it for a share or a camera or microphone that fails to start. A device error about no one device (listing the devices) has none. Error messages are unchanged.
- 4ee3b59: A microphone or camera that fails while joining a LiveKit meeting no longer fails the join. `LiveKitRoomController.Connect` turned the devices on inside the same `try` as the connection, so a microphone the browser refused set the room to "Connection failed: Failed to connect to the room." although LiveKit had connected, and "Try again" failed the same way. The devices now start once the connection is made, each on its own: one that fails is left off and reported as a `device` error (`Failed to enable microphone.` with `Device: { Media: 'microphone', Change: 'on' }`, after LiveKit's own report), the other still starts, and the join completes. `<mj-livekit-agent-room>` then shows its device notice over the connected room ("Couldn't turn on your microphone: Permission denied"), and the user can turn the device on from the control bar. Only a failed connection fails the join: `Connect` rejects, the status is `'error'` and a `connect` error is emitted. If the user leaves while a device starts (the browser's permission prompt can stay open a while), no other device starts and no `connected` is emitted.
- efe4738: New package `@memberjunction/ng-realtime-media`: provider-neutral media UI that renders the `/media` models of `@memberjunction/ai-realtime-client`. It holds the participant tile (`mj-media-tile`), the audio meter (`mj-audio-meter`), the agent-state indicator (`mj-agent-state`), the connection overlay (`mj-connection-overlay`) and the device menu (`mj-media-device-menu`), moved out of `ng-livekit-room` so the realtime overlay and the meeting room share one implementation. A tile never plays audio, and text over video stays light in dark mode.

  `ng-livekit-room` renders the new components. Each remote voice now plays from a hidden player outside the layouts (`mj-livekit-participant-audio`), so split view and the whiteboard no longer silence participants without a tile. The old `mj-livekit-participant-tile`, `-audio-meter`, `-agent-state`, `-connection-overlay` and `-device-menu` components stay as deprecated wrappers around the new ones, with the same inputs and outputs.

  `livekit-room-core` adds `ToMediaParticipant`, `ToMediaDevice` and `ToLiveKitDeviceKind`, which map LiveKit views to the `/media` models (memoized, so a tile never reattaches its video), and exports the meter's `AUDIO_METER_ATTACK` and `AUDIO_METER_DECAY`. The `/media` model gains `MediaAgentState`, `MediaConnectionStatus`, `MediaDisconnectReason`, `MediaConnectionQuality`, `MediaDeviceSelection`, a `speaker` device kind, and the tile's optional participant fields (`PreferredVideo`, `IsMuted`, `ConnectionQuality`, `GetAudioLevel`).

- a16b39d: `LiveKitPreviewRoomController` is a meeting-room controller that needs no LiveKit server, for trying the room UI: `mj-livekit-room` runs on it through `LIVEKIT_ROOM_CONTROLLER_FACTORY`. Your camera, microphone and screen share are real (the camera and microphone on the shared `MediaPreview`, the share through the browser's picker); the other people are simulated (by default an agent and three participants, `LIVEKIT_PREVIEW_PEOPLE`) and take turns speaking. Nothing is sent anywhere. A participant view can now carry media from outside LiveKit (`LiveKitParticipantView.Media`), which `ToMediaParticipant` shows in place of the participant's LiveKit tracks and level; `ToMediaDeviceKind` maps a LiveKit device kind to a `/media` one.
- aee2d53: Full-duplex realtime models improvements, speech-tuned Meet room options, audio telemetry, and disconnect reason handling:
  - **FullDuplex metadata**: Added `FullDuplex?: boolean` to Realtime section of `IAIModelConfiguration` with cascaded metadata resolution and helper `ResolveIsModelFullDuplex`. Seeded metadata for full-duplex models (Gemini 3.8 Live family, GPT-Live 1).
  - **Coordinator turn-taking tools & ResolveHostTools seam**: Withhold turn-taking tools (`turnTakingTools = []`) when model is full-duplex. Added `ResolveHostTools` callback seam to `PrepareClientSessionInput` allowing dynamic resolution of host tools based on resolved model/vendor/driver before session startup.
  - **Energy gate bypass**: Bypassed `FullDuplexTurnGate` and `HumanSpeechDetector` for full-duplex models by default unless `MJ_REALTIME_MODERATOR_MODE=on`.
  - **Speech-tuned Meet RoomOptions**: Configured speech defaults (`dtx: false`, `red: true`, `audioPreset: AudioPresets.speech`, `audioCaptureDefaults`) overridable via `RoomOptions` input.
  - **Audio telemetry**: Added inbound inter-frame gap histogram per participant, outbound `queuedDuration` and underrun tracking, event-loop delay p99 (`perf_hooks.monitorEventLoopDelay`) with 30s rolling window, and speech-to-audio latency logging.
  - **LiveKit disconnect reason**: Mapped `null`/`undefined` disconnect reason from `livekit-client` to `'connection-lost'` rather than `'client-initiated'`.
  - **Interaction lifecycle**: Added optional `Status` override on `CloseInteractionParams`.

- 5e1e343: `mj-media-controls` (ng-realtime-media) is a call's microphone, camera and Share buttons, drawn as round `mjButton`s. Share is a split button: its main part asks the browser's picker with no preference, or stops sharing; its arrow opens a menu that asks for an entire screen, a window or a browser tab first and, when the host lists `SharePanels`, offers "This panel" with one of them. The arrow hides while the user shares. It emits `MicrophoneToggled`, `CameraToggled`, `ShareRequested` (`MediaShareRequest`) and `StopShareRequested`.

  The LiveKit room's control bar renders it for its media buttons, and its other buttons become round `mjButton`s. The bar gains `EnableShareMenu` (off by default) and `ScreenShareRequested`; the room turns the menu on and starts the share with `LiveKitRoomController.SetScreenShareEnabled(true, surface)`, which now takes the kind of surface to offer first and passes it to LiveKit as `displaySurface` (`ToScreenShareCaptureOptions`). The chat and participants buttons are named with the counts their badges show.

  `mj-menu-item` shows an arrow after its label when it opens a submenu.

- f1fb411: `mj-self-view` (ng-realtime-media) is the user's own tile, as `mj-media-tile` draws it with the camera mirrored, with an "Agent can see this" badge ("Agents can see this" with more than one agent) while the host says frames reach an agent, and a Hide button (`HideRequested`). `mj-share-preview` shows what the user shares, whole and not mirrored, labelled by the kind of surface ("Sharing a window"), with Stop sharing and Change (`StopRequested`, `ChangeRequested`). `mj-media-tile` gains `Mirror`, which mirrors the camera only.

  The LiveKit room draws the user's own tile with them in every layout: their self-view, or their share preview while they share. Hide (in the grid and filmstrip) leaves a "Self-view hidden · Show" chip in the stage's top-left corner for the session; the camera stays on. Your own tile no longer has a pin button. `LiveKitRoomController.ChangeScreenShare(preferredSurface?)` stops a share and asks the browser's picker again, and `LiveKitLocalMediaState.ScreenShareSurface` says what is shared. `/media` exports `CapturedSurfaceOf(track)`, which reads the kind of surface from any captured display track.

- d853bf8: A channel's frames sent through its context's `SendVideoFrame` (`RealtimeChannelContext`, `@memberjunction/realtime-runtime`) now go through the session's `VideoSourceArbiter` as the channel's own source, under the id its frame bridge uses (`<channel key>#<instance>`): they reach the model only while the arbiter picks that source, the model is told when it switches, and nothing is sent while the channel's exposure is below pixels. Before, they went straight to the model. The member is deprecated in favour of `ChannelInboundVideoBridge`; the context's `Client` still writes past the arbiter, as does the runtime's own `SendVideoFrame`, whose TSDoc now says so.

  Deprecated, with nothing reading them: `RealtimeVideoConfig.provider` and `providers` (`@memberjunction/ai-agents`). The model is chosen with `realtime.modelPreference`, or with `realtime.video.enabled` the first model that shows an avatar; an avatar's settings are its persona binding's `VendorSettings.Avatar`. A session whose configuration sets either key logs one line per agent naming them, and `FindDeprecatedRealtimeVideoKeys` reports them as data. The TSDoc of `enabled` and `avatarId` now says what they do: `enabled` asks for an avatar and does not start the camera, and `avatarId` names one of the model's Video persona bindings.

  Also deprecated: `BaseRealtimeModel.SupportsVideo` (`@memberjunction/ai`), which no driver overrides and nothing reads (video is declared by `Capabilities.SupportedInboundTracks` / `SupportedOutboundTracks` and `SupportsAvatarOutput`); `LiveKitAudioMeter` and `LiveKitAudioMeterFrame` (`@memberjunction/livekit-room-core`) in favour of `AudioLevelSmoother`, which gives the same frames with the room's settings (the `AUDIO_METER_*` constants stay); and `CreateCameraCapture` (`@memberjunction/ai-realtime-client`) in favour of `LocalMediaController` and `FrameSampler`.

  Removed, since no release shipped it: `ToScreenShareCaptureOptions` from `@memberjunction/livekit-room-core`.

- dcc5a44: The meeting room lets each person choose whether an agent sees their camera and shared screen. Two LiveKit participant attributes carry it: `mj.agentCanSee` (the person allows it; the server sets it, since a participant's token can't change its own attributes) and `mj.agentWatches` (an agent's bot watches). `LiveKitRoomController` reads them into `LiveKitRoomState.AgentWatching`, `LiveKitLocalMediaState.AgentVisionOn` and each participant view's `AgentCanSee`, which the tiles show as "Agent can see" ("Agents can see" in a room with more than one agent). `mj-livekit-room` offers the "Let the agent see me" switch only while an agent watches (`EnableAgentVisionControl` turns it off) and reports the person's choice through `AgentVisionChange`; the room changes nothing itself. The preview room simulates it: its agent watches, Ada allows it, and `LiveKitPreviewRoomController.SetAgentVision` records your choice at once, which `mj-livekit-agent-room` does in preview mode.
- d3cfd90: In a meeting, `mj-livekit-agent-room` now asks MJAPI to record the user's choice of whether agents may see their camera and shared screen (`GraphQLLiveKitClient.SetAgentVision`); the room shows the change once LiveKit reports it. When MJAPI can't record it, a dismissible notice over the room says why ("Couldn't change what the agent sees: …"), the room stays open, and `ErrorOccurred` reports it with the new `LiveKitRoomError` kind `'agent-vision'`. The preview room still records the choice itself.
- a96c392: `LiveKitRoomController` clears the state's `Local` and `RoomName` when the user leaves or the connection ends, as the preview room does (#5391). Its reset merged an initial state that left both out over the current state, so both kept their values: after leaving, the state still named the room and held the user's own participant view, which the meeting room lists among its participants. A `beforeDisconnect` handler still reads both, and the disconnect reason still outlasts the reset; `stateChanged` and `disconnected` handlers now get the state without them, and joining again sets them once connected. The reset's type now requires every state field but `DisconnectReason`, so a field added to `LiveKitRoomState` later can't be left out of it.
- 6eec932: The meeting room runs on any room controller. `ILiveKitRoomController` in `@memberjunction/livekit-room-core` is what `mj-livekit-room` drives: the connection, local media, the data channel, effects, devices, and the room's state and events. `LiveKitRoomController` implements it and stays the default. `LIVEKIT_ROOM_CONTROLLER_FACTORY` and the room's `Controller` are now typed to the interface, so a host can provide its own controller; code that assigns `Controller` to a variable typed `LiveKitRoomController` should type it `ILiveKitRoomController` instead.
- d09f068: The meeting room's lobby runs on the shared `MediaPreview` and renders `mj-camera-check` itself, instead of the deprecated `mj-livekit-prejoin` wrapper and its `LiveKitMediaPreview`. The lobby starts the microphone and camera as the room's `StartWithMicrophone` and `StartWithCamera` say (the wrapper always started the microphone), lets the user pick devices, frees them before the room connects with the name and devices chosen, and frees them if the room goes away first. `LOCAL_MEDIA_CONTROLLER_FACTORY` in `@memberjunction/ng-realtime-media` makes the camera-and-microphone controller a component runs on (the browser's `LocalMediaController` by default; a test provides a fake). `LiveKitMediaPreview` in `@memberjunction/livekit-room-core` is deprecated in favor of `MediaPreview`; `mj-livekit-prejoin` stays exported, deprecated.
- Updated dependencies [d17de94]
- Updated dependencies [c8409ce]
- Updated dependencies [7ada797]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [4412e85]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [a4b23b7]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [318084b]
- Updated dependencies [69bf67c]
- Updated dependencies [efe4738]
- Updated dependencies [8bac4d6]
- Updated dependencies [d9da1ad]
- Updated dependencies [c5472d2]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [ca2791b]
- Updated dependencies [1ea4085]
- Updated dependencies [22c9074]
- Updated dependencies [7f243eb]
- Updated dependencies [a3fcce8]
- Updated dependencies [a08ed58]
- Updated dependencies [2bc4677]
- Updated dependencies [42f8016]
- Updated dependencies [6b587b3]
- Updated dependencies [891dc77]
- Updated dependencies [98dbb78]
- Updated dependencies [0a952ee]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [6c8798b]
- Updated dependencies [20d1f4a]
- Updated dependencies [f1fb411]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [25f7b82]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [44428b5]
- Updated dependencies [1b8791e]
- Updated dependencies [afe9eb4]
- Updated dependencies [c9e1891]
- Updated dependencies [d2cb42e]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [cf50330]
- Updated dependencies [cbddadb]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [f00d5fc]
- Updated dependencies [6b487b8]
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/ai-realtime-client@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [dfe40a4]
  - @memberjunction/global@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [4d647e6]
  - @memberjunction/global@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [80905a1]
  - @memberjunction/global@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [1940a4d]
- Updated dependencies [a5f92d2]
- Updated dependencies [cefc302]
- Updated dependencies [080f4cd]
- Updated dependencies [be0bdb2]
- Updated dependencies [48ff99f]
- Updated dependencies [23c2521]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [1bd9674]
- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- Updated dependencies [197fdf8]
  - @memberjunction/global@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [1940a4d]
- Updated dependencies [23c2521]
  - @memberjunction/global@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [4586215]
- Updated dependencies [a5f92d2]
  - @memberjunction/global@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [cefc302]
- Updated dependencies [be0bdb2]
- Updated dependencies [f5ec13b]
- Updated dependencies [1bd9674]
  - @memberjunction/global@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [080f4cd]
- Updated dependencies [48ff99f]
- Updated dependencies [de343b5]
  - @memberjunction/global@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [9c07270]
  - @memberjunction/global@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [c1f2d3d]
  - @memberjunction/global@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [5396d90]
  - @memberjunction/global@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
  - @memberjunction/global@5.43.0

## 5.42.0

### Minor Changes

- 5fde509: Add the LiveKit room UX stack — a full-featured, framework-portable LiveKit client plus the MJ realtime-bridge binding, server token/egress support, and an Explorer surface.
  - **`@memberjunction/livekit-room-core`** (new): framework-agnostic pure-TS room controller over `livekit-client` — observable room state, participants, active speakers, audio meters, device control, data-channel messages, audio-autoplay unblock, Krisp noise filter, background blur/virtual background, E2EE, room-free media preview, and a deep **cancelable event architecture** (`event.Cancel = true`).
  - **`@memberjunction/ng-livekit-room`** (new): super-featured portable Angular UI (`mj-livekit-room`) — gallery / active-speaker / **split-view (draggable splitter)** / audio-only layouts with a live switcher, A/V/screen controls, data-channel chat, device + settings menu (noise filter / background blur), **PreJoin lobby**, **StartAudio** unblock, click-to-pin, **agent-state visualizer**, **collaborative whiteboard** (reuses `@memberjunction/ng-whiteboard`, synced over the data channel — agent co-authoring supported), recording control, and E2EE. Every feature gated by a PascalCase `@Input`; core events re-surfaced as `@Output`s. MJ design tokens with fallbacks.
  - **`@memberjunction/livekit-room-server`** (new): scoped client/bot token minting (`livekit-server-sdk`), `LiveKitAgentRoomCoordinator` session-start harness (opens a realtime session → `AIBridgeEngine.StartBridgeSession`), and `LiveKitEgressService` recording.
  - **`@memberjunction/ng-mj-livekit-room`** (new): MJ binding (`mj-livekit-agent-room`) resolving tokens / starting agent sessions / recording via the RealtimeBridge GraphQL surface.
  - **`@memberjunction/graphql-dataprovider`**: adds `GraphQLLiveKitClient` (mint token, start agent room session, start/stop recording).
  - **`@memberjunction/server`**: adds `RealtimeBridgeResolver` (`MintLiveKitClientToken`, `StartLiveKitAgentRoomSession`, `StartLiveKitRecording`, `StopLiveKitRecording`).
  - **`@memberjunction/ng-explorer-core`**: registers a `LiveKitRoomResource` so the room can be opened as an Explorer tab.

  Tests: 74 unit tests across the stack (core 22, server 15, ng-livekit-room 26, GraphQL client 6, resolver 5). No migrations. The agent-talking path additionally requires the deployment to bind a realtime-session factory on `LiveKitAgentRoomCoordinator.Instance` and the LiveKit native room client (`@livekit/rtc-node`) — the documented deployment seams.

- 4ec1732: Make the Meet app's LiveKit Live Room work end-to-end (default agent resolution, realtime model fallback, real backing session row, bridge-driver registration, connect timeout, and active device selection), then build it into a multi-party experience: a pre-join agent picker, threading a target agent so the co-agent actually responds, in-room add/remove of agents, and shareable human invite links. Also improves Entity Vector Sync with a concise per-document summary, verbose-gated pipeline logging, and a batched Entity Record Document existence read that replaces an N+1 query storm.

### Patch Changes

- Updated dependencies [0fa3cbc]
  - @memberjunction/global@5.42.0
