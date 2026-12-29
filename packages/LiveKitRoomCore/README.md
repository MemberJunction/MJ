# @memberjunction/livekit-room-core

Framework-agnostic, pure-TypeScript core for the MJ-native realtime room UX. It wraps
[`livekit-client`](https://www.npmjs.com/package/livekit-client) into a single observable room controller
with a deep, **cancelable** event model — consumable from any framework (Angular, React, Vue) or plain TS.

This is **Layer A's engine** in the LiveKit room stack:

```
@memberjunction/livekit-room-core   ← you are here (pure TS, no UI)
        ▲
@memberjunction/ng-livekit-room      (portable Angular UI)
        ▲
@memberjunction/ng-mj-livekit-room   (MJ binding → realtime bridge)
```

## Why a core package?

The room logic — connect/disconnect, participant + track tracking, active speakers, audio metering,
device control, data-channel messages, cloud effects, E2EE — has nothing to do with Angular. Keeping it
here means the Angular widget (and any future React binding) is a thin view over a tested engine, and the
logic unit-tests with **no WebRTC, no browser, no network** via an injectable `Room` factory seam.

## Install

```bash
npm install @memberjunction/livekit-room-core livekit-client
# optional cloud effects:
npm install @livekit/krisp-noise-filter @livekit/track-processors
```

## Quick start

```typescript
import { LiveKitRoomController } from '@memberjunction/livekit-room-core';

const room = new LiveKitRoomController();

// Render from the observable snapshot
room.State$.subscribe((state) => renderParticipants(state.Remote));

// Cancelable Before-events (veto an action)
room.Events.On('beforeDisconnect', (e) => {
    if (!confirm('Leave the call?')) e.Cancel = true;
});

// Transform an outgoing chat message
room.Events.On('beforeSendData', (e) => { e.Text = e.Text.trim(); });

await room.Connect('wss://livekit.myorg.com', signedToken, { DisplayName: 'Jordan' });
await room.ToggleCamera();
await room.SendData('hello', 'mj.chat');
```

## What it gives you

| Capability | API |
|---|---|
| Connect / leave | `Connect(url, token, options)`, `Disconnect()` |
| Local media | `ToggleMicrophone()` / `ToggleCamera()` / `ToggleScreenShare()`, `Set*Enabled()` |
| Screen share, audio & content hints | `SetScreenShareEnabled(true, request?)`, `ChangeScreenShare(request?)`, `Track.Source.ScreenShareAudio`, `ContentHint` (`'detail' \| 'motion'`), `State.LocalMedia.ScreenShareAudioEnabled` (see below) |
| An agent's avatar | `ToMediaParticipant`, `LiveKitParticipantView.AvatarAudioOnly` (see below) |
| Devices | `ListDevices(kind)`, `SwitchDevice(kind, id)` |
| Data channel & text/byte streams | `SendData(text, topic?)`, `SendText(text, topic?)`, `StreamText(topic?)`, `SendFile(file, topic?)`, `TextStreams$`, `ByteStreams$` |
| Room RPC | `RegisterRpcMethod(name, handler)`, `UnregisterRpcMethod(name)`, `PerformRpc(destinationIdentity, method, payload, responseTimeoutMs?)` |
| Telemetry | `GetTelemetrySnapshot()`, `LiveKitRoomTelemetryTracker` (per-topic & per-RPC counters) |
| Canonical topics & attributes | `LIVEKIT_CANONICAL_TOPICS` (`mj.chat`, `mj.whiteboard`, `mj.handRaised`, `lk.agent.state`), `LIVEKIT_MODERATION_TOPIC` (`mj.moderation`), `NormalizeLiveKitTopic`, `ReadAgentStateAttribute` |
| Audio autoplay unblock | `StartAudio()` + `State.AudioPlaybackBlocked` |
| Krisp / RNNoise noise filter | `SetNoiseFilterEnabled(bool)` / `ApplyNoiseFilterWithFallback` |
| Background blur / virtual bg | `SetBackgroundEffect({ Kind: 'blur' \| 'image' \| 'none' })` |
| Device hot-swap recovery | `LiveKitDeviceHotSwapMonitor` (`navigator.mediaDevices` `devicechange`) |
| Muted-speech detection | `MutedSpeechDetector`, `EvaluateMutedSpeechRms(rms)`, `MUTED_SPEECH_ALERT_MESSAGE` |
| WebRTC connection diagnostics | `GetConnectionStats()` (`LiveKitConnectionStats`), `ParseRtcStatsReports` |
| End-to-end encryption | `Connect(..., { E2EE: { Passphrase, Worker } })` |
| PreJoin preview (room-free) | `LiveKitMediaPreview`, `LiveKitPreviewRoomController` |
| Host share policy & live annotations | `SetSharePolicy(policy)`, `SetAllowAnnotations(allow)`, `SendAnnotation(msg)`, `LIVEKIT_ANNOTATE_TOPIC` (`mj.annotate`), `LiveKitAnnotateMessage` |

## Canonical topics and attributes

`topic-registry.ts` defines the canonical wire identifiers shared across client and bridge runtimes:

- **Topics (`LIVEKIT_CANONICAL_TOPICS` & control/annotation topics)**: `mj.chat`, `mj.whiteboard`, `mj.handRaised`, `lk.agent.state`, `LIVEKIT_ROOM_STATE_TOPIC` (`mj.roomState`), `LIVEKIT_ANNOTATE_TOPIC` (`mj.annotate`), `LIVEKIT_REACTION_TOPIC` (`mj.reaction`), `LIVEKIT_MODERATION_TOPIC` (`mj.moderation` — targeted host/co-host moderation notices such as `RequestUnmute`), `LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC` (`mj.whiteboard.syncReq`), `LIVEKIT_VISION_ATTACHMENT_TOPIC` (`mj.vision.attachment`), and `LIVEKIT_TRANSCRIPTION_TOPIC` (`lk.transcription`).
- **Attributes (`LIVEKIT_CANONICAL_ATTRIBUTES`)**: `lk.agent.state`, `mj.agentAvatar`, `mj.agentCanSee`.
- **Backward-compatible reads**: `NormalizeLiveKitTopic`, `IsChatTopic`, `IsWhiteboardTopic`, and `IsAgentStateTopic` normalize legacy `lk-chat`, `lk-whiteboard`, and `lk-agent-state` names on inbound reads while outbound emissions use the canonical `mj.*` / `lk.*` identifiers.
- **Telemetry**: `LiveKitRoomTelemetryTracker` (`GetTelemetrySnapshot()`) tracks inbound/outbound message and byte counts per normalized topic and invocation/error/timeout counts per RPC method.

## Screen share

The controller shares through display capture (`RequestDisplayCapture` in `@memberjunction/ai-realtime-client/media`),
not LiveKit's own capture, and publishes the shared track with `publishTrack` as the participant's screen share.

- **Screen-share audio & content hints**: Passing `IncludeAudio: true` in `LiveKitScreenShareRequest` captures and publishes any shared tab/system audio track with `Track.Source.ScreenShareAudio` (rolling back cleanly if audio publication fails, and unpublishing both tracks on `Stop()`). Setting `ContentHint` (`'detail' | 'motion'`) tunes encoder priority for sharp slides/code or smooth video playback.
- **What to share.** `SetScreenShareEnabled(true, request)` and `ChangeScreenShare(request)` take the kind of surface the
  browser's picker offers first (`'screen'`, `'window'` or `'tab'`), or `/media`'s `DisplayCaptureOptions`. The options
  can name one element of the page to share alone (`Panel`; Chrome and Edge) and its name (`PanelLabel`). While a
  named panel is shared, `State.LocalMedia.ScreenSharePanelLabel` holds its name.
- **The cap.** The shared track is capped at 1920x1080 and 30 fps, LiveKit's own `ScreenSharePresets.h1080fps30`. These
  are maximums, so a small panel is not upscaled. A browser that refuses them shares at full size.
- **The picker.** Closing it shares nothing and is no error. A share the browser refuses is a `device` error whose
  `Cause` holds the picker's reason. The `RequestScreenShare` constructor option replaces the picker (default
  `RequestDisplayCapture`), so tests can pass a fake.

`ToScreenShareCaptureOptions` is deprecated: nothing in MJ calls it. It stays for code that drives LiveKit's own
`setScreenShareEnabled`.

## An agent's avatar

An agent's bot publishes the agent's avatar as a camera track named `agent-avatar` (`REALTIME_AGENT_AVATAR_TRACK_NAME`
in `@memberjunction/ai`). `ToMediaParticipant` turns an agent's camera track by that name into the participant's avatar
video (`Video.avatar`), so `mj-media-tile` labels it "AI-generated video". A person's track by that name stays a camera.

The bot also sets the `mj.agentAvatar` attribute. When it reads `audio-only:<reason>`, the controller sets
`LiveKitParticipantView.AvatarAudioOnly` on that agent's view, reading the attribute with `ReadAgentAvatarAttribute`
from `@memberjunction/ai`. `AvatarAudioOnly.Reason` is set when the reason is one this version knows. The controller
rebuilds the state on every attribute change, so a change mid-meeting shows at once.

## Adaptive Media Defaults & Noise Cancellation

`DEFAULT_SPEECH_ROOM_OPTIONS` enables `adaptiveStream: true`, `dynacast: true`, 720p30 video capture defaults (`VideoPresets.h720.resolution`), dual-layer simulcast (`VideoPresets.h180` + `VideoPresets.h360`), 1080p screen-share encoding (`VideoPresets.h1080.encoding`), `backupCodec: true`, natural audio interruptions (`dtx: false`), RED packet-loss resilience, and `stopMicTrackOnMute: false` (preserving Bluetooth profiles and local muted-speech monitoring).

`ApplyNoiseFilterWithFallback` (used by `SetNoiseFilterEnabled`) automatically detects whether `@livekit/krisp-noise-filter` is licensed for the room's signaling URL (`*.livekit.cloud` / `*.livekit.run`, or an explicit `HasKrispLicense` override). On self-hosted LiveKit servers or when Krisp is unavailable, it falls back seamlessly to an open-source `RnnoiseAudioWorkletProcessor` paired with WebRTC `noiseSuppression: true` (and degrades to browser-native WebRTC `noiseSuppression` when `AudioWorklet` is unavailable).

## Hot-Swap Recovery, Muted-Speech Detection & Diagnostics

- **BT/USB Hot-Swap Recovery**: `LiveKitDeviceHotSwapMonitor` listens for `devicechange` events, switches to a healthy fallback device when an active microphone, camera, or speaker disconnects, restores the preferred device on reconnect, and emits `deviceHotSwap` events.
- **Local WebAudio RMS Muted-Speech Alert**: `MutedSpeechDetector` monitors local microphone RMS energy while muted and emits `mutedSpeechDetected` (updating `State.MutedSpeechDetected`) so UI layers can prompt `"You appear to be speaking — press Space to unmute"`.
- **WebRTC Diagnostics**: `controller.GetConnectionStats()` samples `RTCPeerConnection` and track stats reports to compute RTT (`ms`), packet loss `%`, jitter (`ms`), inbound/outbound/total bitrate (`kbps`), negotiated audio/video codecs, and ICE `Direct` vs. `Relay` transport status.

## Paginated Gallery & Host Spotlight (`mj.roomState`)

- **Tile Sorting & Pagination (`SortAndPaginateGalleryTiles`)**: Pure tile pipeline supporting configurable page sizes (`GALLERY_PAGE_SIZES`: `9`, `16`, `25`), active-speaker & recent-speaker Page-1 bubbling, `HideSelfView` / `HideNonVideo` filters, and spotlight precedence (`HostSpotlightIdentity` overrides `LocalPinnedIdentity`).
- **Host Spotlight, Share Policy & Annotation Lock Sync (`LIVEKIT_ROOM_STATE_TOPIC = 'mj.roomState'`)**: `controller.SetHostSpotlight(identity)` publishes structured `mj.roomState` payloads via `SendData`. `controller.SetSharePolicy('Everyone' | 'HostOnly')` restricts screen sharing to hosts and stops active non-host shares when tightened, while `controller.SetAllowAnnotations(allow)` controls whether non-host participants can draw screen-share annotations. `LiveKitRoomConnectOptions.SpeakerDeviceId` also applies saved audio-output device routing on connect.
- **Live Screen-Share Vector Annotations (`LIVEKIT_ANNOTATE_TOPIC = 'mj.annotate'`)**: `annotation-sync.ts` provides `SerializeAnnotateMessage`, `ParseAnnotateMessage`, `ApplyAnnotateMessage`, `NormalizeAnnotationPoints`, `ClampNormalizedCoord`, and `PruneExpiredLasers` for normalized `0..1` coordinate strokes (`pen`, `highlighter`, `arrow`, `box`, and auto-fading `laser`) alongside `undo`, `clear-mine`, and host `clear-all` operations via `controller.SendAnnotation(message)`.

## The cancelable event architecture

`controller.Events` is a typed `LiveKitRoomEventBus`. **Before-events** run synchronously and may be
vetoed (`event.Cancel = true`) or mutated; **notification events** report what happened.

- Cancelable: `beforeConnect`, `beforeDisconnect`, `beforeMediaToggle`, `beforeSendData`, `beforeSendText`, `beforeSendFile`, `beforePerformRpc`, `beforeDeviceSwitch`
- Notifications: `connected`, `disconnected`, `reconnecting`, `reconnected`, `participantJoined`,
  `participantLeft`, `activeSpeakersChanged`, `dataReceived`, `textStreamReceived`, `byteStreamReceived`,
  `localMediaChanged`, `stateChanged`, `audioPlaybackChanged`, `noiseFilterChanged`,
  `backgroundEffectChanged`, `deviceHotSwap`, `mutedSpeechDetected`, `error`

## Collaborative Streams: Raise-Hand Queue, Reactions, Live Captions & Whiteboard Sync

`LiveKitRoomController` coordinates structured real-time collaboration channels over native LiveKit streams and attributes:

- **Chronological FIFO Raise-Hand Queue (`mj.handRaised`)**: `RaiseHand()`, `LowerHand()`, and `LowerAllHands()` timestamp raised hands (`RaisedAt`), sort attendees strictly FIFO (`SortRaisedHandsFIFO`), and project the live ordered queue onto `State.RaisedHands`.
- **Floating Emoji Reactions (`mj.reaction`)**: `SendReaction(emoji, targetMessageId?)` and `Reactions$` exchange lightweight, non-blocking reaction bursts alongside chat reactions.
- **Live Captions (`lk.transcription`)**: `Captions$` subscribes to LiveKit transcription text streams and attributes (`lk.segment_id`, `lk.transcribed_track_id`, `lk.transcription_final`) via `ParseTranscriptionTextStream` and `UpsertCaptionSegment`.
- **Chunk-Free Whiteboard & Late-Joiner Sync (`mj.whiteboard`, `mj.whiteboard.syncReq`, `lk-whiteboard` fallback)**: `SendWhiteboardSnapshot()` transfers complete whiteboard snapshots over LiveKit Text Streams without manual chunking, while `RequestWhiteboardSync()` requests current board state for late joiners.
- **Ephemeral Vision Byte Streams (`mj.vision.attachment`)**: `SendVisionAttachment()` sends image/document byte streams directly to participating AI agents without persisting them as chat attachments.

## L0 Scheduling, RFC-5545 `.ics`, Dial-In & Embed Card Models

Zero-Angular, zero-`@memberjunction/core` pure TypeScript helpers for meeting scheduling, invites, and embeddable cards:

- **One-Tap Dial-In Formatters** (`meeting-dial-in.ts`): `FormatDialInTelUri(phoneNumber, pin)` produces `tel:+1...,,PIN#` URIs and `FormatDialInDisplay(phoneNumber, pin)` formats human-readable labels.
- **Meeting Scheduling Draft & Validation** (`meeting-schedule-draft.ts`): `MeetingScheduleDraft`, `CreateDefaultMeetingScheduleDraft()`, `ValidateMeetingScheduleDraft()`, `ComputeNextMeetingSlot()`, `IsValidIanaTimeZone()`, `FormatMeetingJoinUrl()`, and `FormatMeetingInviteText()`.
- **RFC-5545 iCalendar Builder** (`meeting-ics.ts`): `BuildMeetingIcs(input)` emits compliant `VCALENDAR`/`VEVENT` payloads with CRLF (`\r\n`) endings, 75-octet UTF-8 line folding (`FoldIcsLine`), RFC-5545 text escaping (`EscapeIcsText`), UTC timestamps (`FormatIcsUtcTimestamp`), and `METHOD:REQUEST | CANCEL`.
- **Embed Card View Model** (`meeting-embed-card.ts`): `ResolveMeetingEmbedCardViewModel(input, now?)` computes deterministic state badges (`Scheduled`, `StartingSoon`, `Live`, `Ended`, `RecordingReady`, `NotesReady`), countdown copy, dial-in `tel:` URI, and CTA enablement flags. Artifact readiness is honest: `ArtifactBadgeKind` (`video_recap` / `notes_only` / `processing` / `no_recording`) comes from `ResolveMeetingArtifactReadiness`, and `CanOpenReplay` / `Open Replay` are reserved for playable recording media — a notes/summary/transcript/whiteboard-only meeting resolves to `NotesReady` with `CanOpenRecap` and a `View Recap` action.
- **Meeting timestamps** (`meeting-timestamp-format.ts`): `FormatMeetingTimestamp(date, { TimeZone?, Style? })`, `FormatMeetingRange(start, end, timeZone?)` and `FormatMeetingElapsed(ms)` are the one formatter every Meet surface uses. An omitted or invalid zone resolves to the viewer's local zone — never a silent UTC fallback.

## MJ Meet 2.0 room primitives

- **AI co-host behavior presets** (`meet-agent-behavior.ts`): `MeetAgentBehaviorMode` (`on_cue` — speaks when named, the default; `silent_scribe` — notes & tasks only, voice muted; `co_host` — proactive partner) with `MapMeetAgentBehaviorToTurnSettings` onto the bridge's `TurnMode` / `TurnAddressing`, and `ResolveMeetAgentPresenceStatus` for the AI tile / presence pill.
- **Overlay coordinator** (`meet-overlay-coordinator.ts`): `MeetOverlayCoordinatorState` (`ActiveDrawer`, `ActivePopover`, `ActiveModal`, `StageMode`) advanced by the pure `ReduceMeetOverlayState`. One right drawer whose tabs swap, at most one popover, at most one modal (a popover closes modals and vice versa), and `Escape` closes the top-most layer.
- **Whiteboard ↔ meeting association** (`meeting-whiteboard-association.ts`): saved whiteboard artifacts carry the meeting id structurally in the version `Configuration` JSON (`meetMeetingID`) and as a LIKE-safe `meet-meeting-id:<id>` marker in the artifact description, so the recap queries by meeting first and falls back to the legacy room-name description.

## Testability

Inject a fake `Room`, custom `ILiveKitRoomSdk`, or `FakeLiveKitRoomSdk` via the `RoomFactory` seam — no WebRTC needed:

```typescript
const controller = new LiveKitRoomController({ RoomFactory: () => new FakeLiveKitRoomSdk() });
```

See `src/__tests__/` for the in-memory fake used by the package's unit test suite.

## License

Business Source License 1.1 — see [LICENSE](../../LICENSE) for details.
