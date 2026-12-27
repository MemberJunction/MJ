# Realtime Session Capture & Recording Guide

How MemberJunction captures a realtime (voice) session: **per-turn transcript with start/end timing
and speaker identity**, and an optional **stored audio recording** that an evidence player can seek
against. Read this before touching `persistRealtimeTranscript`, the `RealtimeSessionRunner` recording
seam, or the `RealtimeRecordingController`.

## TL;DR

- Every realtime turn is persisted as a `MJ: Conversation Details` row with a **create-on-start /
  update-on-complete** lifecycle: an `In-Progress` row is created on the first interim transcript and
  updated to `Complete` on the final transcript. This gives each turn a real **start** (`__mj_CreatedAt`)
  and an immutable **end** (`TurnEndedAt`) — without relying on `__mj_UpdatedAt` (which moves on later edits).
- Speaker identity reuses the existing **`ConversationDetail.UserID`** (set on **user** turns only; an AI
  turn has no human speaker). No separate speaker column.
- When recording is active, each turn also carries media-relative offsets **`UtteranceStartMs` /
  `UtteranceEndMs`** (milliseconds from the recording `t0`) and `MediaType='Audio'`.
- Audio is mixed to a mono PCM16 **WAV** (a **seekable** RIFF/WAVE container — its header carries the
  exact duration and maps byte offset → time linearly, so HTTP-range seeking is exact) and stored via
  **MJStorage**; the session row holds `RecordingFileID` (→ `MJ: Files`), `RecordingMedia`, and
  `RecordingStartedAt` (the `t0`). Capture happens on **both** topologies: server-side (server-bridged)
  and **in the browser** (client-direct).
- A **capture-time waveform** (normalized `0..1` max-abs peaks) is computed cheaply *during* recording
  (server-bridged) or during server-side assembly (client-direct) and written as a **`peaks.json` sidecar**
  in the same storage folder as the WAV, so a player renders the waveform instantly without re-decoding the audio.
- Playback **streams** the recording over HTTP Range via `mj-storage-media-player` → the
  `CreateMediaAccessToken` mutation → the `GET /media/:fileId?token=` route (not a base64 download).
- Recording is **OFF by default**, resolved **runtime param > agent (`RecordingDefault`) > off**,
  **consent-gated**, and **fail-closed** (no storage provider or no consent ⇒ no capture).

## The pieces

| Concern | Where |
|---|---|
| Turn lifecycle persistence | `BaseAgent.persistRealtimeTranscript` (`packages/AI/Agents/src/base-agent.ts`) |
| Recording resolution + finalize (server-bridged) | `BaseAgent.resolveRealtimeRecording` / `finalizeRealtimeRecording` |
| Server-side audio accumulation + WAV encode | `RealtimeRecordingController` (`packages/AI/Agents/src/realtime/realtime-recording-capture.ts`) |
| Recording store + `peaks.json` sidecar write | `realtime-recording-store.ts` (`storeRealtimeRecording` / `writeRecordingPeaksSidecar`) |
| Session attach + finalize seam | `RealtimeSessionRunner` (`Recording` / `FinalizeRecording` deps) |
| Client-direct browser capture | `RealtimeAudioRecorder` + the Opus encoders in `services/recording/` (`packages/Angular/Generic/conversations/src/lib/services/`) |
| Client-direct delivery + server assembly | `RealtimeSessionRuntime` shard window/queue/IndexedDB store/transport (`packages/RealtimeRuntime/src/session/`), `RealtimeRecordingHandler` (`packages/MJServer/src/rest/`), `AssembleRealtimeRecordingFromLedger` (`packages/AI/Agents/src/realtime/realtime-recording-opus-assembly.ts`) |
| Streaming playback (server) | `CreateMediaAccessToken` mutation + `GET /media/:fileId` route (`packages/MJServer/src/rest/MediaStreamHandler.ts`, `peaksSidecar.ts`) |
| Streaming playback (client) | `mj-storage-media-player` (`@memberjunction/ng-media-player`) |
| Schema | `ConversationDetail.{TurnEndedAt,UtteranceStartMs,UtteranceEndMs,MediaType}`; `AIAgentSession.{RecordingMedia,RecordingStartedAt,RecordingFileID,RecordingStatus,RecordingExpectedShards,RecordingCapturedSamples,RecordingGaps,RecordingAssemblyVersion}`; `MJ: AI Agent Session Recording Shards`; `AIAgent.{RecordingDefault,RecordingStorageProviderID}` |

## Turn lifecycle (always on, recording or not)

`persistRealtimeTranscript(params, transcript)` returns the **new row id** when a distinct turn is first
created, and `null` when an existing in-flight row is merely updated — the runner counts the former so
`TranscriptTurnCount` reflects turns, not the many interim+final events a turn emits.

- **Interim** (`IsFinal=false`): on the first delta for a role, create the row (`Status='In-Progress'`,
  `Message=delta`, `UserID` for user turns, `UtteranceStartMs` if recording). Later deltas are no-ops.
- **Final** (`IsFinal=true`): update that in-flight row to `Status='Complete'`, full `Message`,
  `TurnEndedAt`, `UtteranceEndMs`. If no interim was seen (some providers only emit final), the row is
  created and finalized in one step.

> **Consumer note:** mid-turn `In-Progress` rows now exist transiently. UIs reading `ConversationDetail`
> should honor `Status`/`HiddenToUser` (most streaming chat surfaces already do).

## Recording config resolution (per session)

`resolveRealtimeRecording` decides whether to record, fail-closed:

1. **Media** = runtime `params.data.recording.media` ▸ `AIAgent.RecordingDefault` ▸ `None`. `None` ⇒ off.
2. **Consent** must be explicit `params.data.recording.consent === true`; otherwise off (logged).
3. **Storage** = `AIAgent.RecordingStorageProviderID` ?? `AIAgent.AttachmentStorageProviderID`, resolved to
   that provider's first account via `FileStorageEngine.GetAccountsByProviderID`. No account ⇒ off.

Only when all three pass is a `RealtimeRecordingController` created. Finalize (`finalizeRealtimeRecording`)
encodes the WAV, `UploadFile`s it to the resolved account, writes the `peaks.json` sidecar beside it,
creates a `MJ: File Entity Record Links` row (EntityID = `MJ: AI Agent Sessions`, RecordID = session id),
and stamps `RecordingFileID/Media/StartedAt` on the session. Any failure is logged, never thrown — a
recording problem must not fail the session.

## Topology: where audio is captured

Recording works on **both** topologies; the difference is only *where* the audio is mixed.

**Server-bridged sessions** (LiveKit/Zoom/Teams/Twilio): the server-side `IRealtimeSession` carries the
media (`OnOutput` = model speech; `SendInput` = inbound), so the `RealtimeSessionRunner` attaches the
`RealtimeRecordingController` there — it taps `OnOutput`, wraps `SendInput`, mixes to a mono PCM16 WAV,
computes capture-time peaks, and finalizes on `Stop()`.

**Client-direct browser sessions** negotiate audio in the browser — the server never sees those frames —
so capture happens **in the browser** via `RealtimeAudioRecorder` (`@memberjunction/ng-conversations`):

- It mixes the user's microphone with the agent's remote-audio stream through the Web Audio API and
  captures Float32 frames off an `AudioWorkletNode` (preferred) or `ScriptProcessorNode` (fallback) at
  48 kHz (resampling when the browser will not give it a 48 kHz context), and feeds them to **one Opus
  encoder for the whole call** — WebCodecs `AudioEncoder` where it supports mono 48 kHz Opus, otherwise
  libopus WebAssembly in a Worker. Nothing is accumulated until the end.
- The runtime uploads the packets as 5 s `MJOPUS1` shards during the call (IndexedDB-backed, so they
  survive reloads and network drops) and sends a `keepalive` terminal request with the final partial
  window on End, `pagehide` and when the tab is hidden. The **server** assembles `recording.wav` and
  computes `peaks.json` from the decoded PCM — the stored artifacts are the same WAV + sidecar as
  before. The delivery, ledger and assembly rules are in
  [REALTIME_CO_AGENTS_GUIDE.md §3, step 6](REALTIME_CO_AGENTS_GUIDE.md#client-direct-flow-the-shipped-path).
- **Agent-audio mixing:** the agent's WebRTC track usually lands *after* recording has already begun
  (mic-only). The recorder exposes `AttachRemoteStream(stream)`, and the session service subscribes to
  the client driver's `OnRemoteMediaStream(cb)` hook (`BaseRealtimeClient` / `OpenAIRealtimeClient`) so
  the agent stream is wired into the live mix the moment it arrives — capturing both sides, not just the
  mic. The recorder degrades gracefully (no `AudioContext` / no worklet+scriptprocessor / no remote
  stream ⇒ disable or mic-only) so a recording problem never blocks the live call.

## Playback: streaming the recording

Playback **streams** the stored WAV over HTTP Range rather than downloading it. The
`mj-storage-media-player` component (`@memberjunction/ng-media-player`) takes the recording's
`RecordingFileID` and:

1. Calls the **`CreateMediaAccessToken`** mutation, which runs a per-user permission check, mints a
   short-lived signed token, returns the authenticated `GET /media/:fileId?token=` streaming URL, and —
   when the `peaks.json` sidecar exists — returns the precomputed waveform peaks.
2. Hands the URL (and any peaks) to the generic `mj-media-player`, whose `<audio>` element streams the
   WAV natively over HTTP Range via the `/media` route (re-verifies the token, then range-streams from
   the storage provider through `FileStorageBase.GetObjectStream`). Supplied peaks render the real
   waveform instantly with no client-side decode.

The in-conversation **session-review overlay** (`realtime-session-overlay`) embeds
`mj-storage-media-player` directly, passing the recording file id + the `ConversationDetail` transcript
cues for click-to-seek + active-turn highlight. (The older `RealtimeEvidencePlaybackComponent` remains a
generic, input-driven time-aligned player for callers that already hold an audio URL, falling back to
`__mj_CreatedAt − RecordingStartedAt` when a turn has no precise `UtteranceStartMs`.)

## The Media channel (showing media during a call)

Separate from capture: `RealtimeMediaChannel` (client) + `MediaChannelServer` (server, a state validator)
let the agent show images/video/audio/PDF/web embeds during a conversation via `Media_*` tools, rendered
as **tabs**. It reuses `MJ: Files` + the channel `Config` state — no new entity. Registered via the
`MJ: AI Agent Channels` metadata row (`ServerPluginClass='MediaChannelServer'`,
`ClientPluginClass='RealtimeMediaChannel'`); `LoadMediaChannelServer()` is called from MJServer's
`agentSessions` static path to survive tree-shaking.

### Showing an MJStorage file (not just a public URL)

`Media_ShowMedia` accepts **either** a public `url` **or** an MJ `fileId` (one of the two is required;
neither ⇒ the tool rejects). A `fileId` points at an `MJ: Files` row, so the agent can put a
permission-gated, MJStorage-backed file on the surface without ever exposing a public URL. `MediaItem`
carries the optional `FileID` alongside `Url`, and the pure `RouteForMediaItem` helper centralizes the
render decision per item:

| Item | Route | Rendered by |
|---|---|---|
| `audio` / `video` with a `FileID` | `storage-player` | `<mj-storage-media-player [FileID]>` — HTTP-range, permission-gated, full transport + waveform |
| `audio` / `video` with only a `Url` | `url-player` | `<mj-media-player>` (replaces the old raw `<audio>`/`<video>`) |
| `image` / `pdf` / `web` (either source) | `iframe-or-img` | a `CreateMediaAccessToken` streaming URL for a `FileID`, or the `Url` directly, with loading + no-access states |

`FileID` wins over `Url` for audio/video (secure streaming is preferred). A file-backed item streams the
same way recordings do — through `CreateMediaAccessToken` → the `GET /media/:fileId?token=` route — so it
inherits the per-user permission check and HTTP-range streaming for free; there is **no** base64 download
and the model never sees a raw URL for a `fileId` item.

Because the storage player and the token mutation run server calls, the channel threads the **live
session `Provider`** through `RealtimeChannelContext` into the surface (`BindSurface`), so playback and
token-minting run under the session's authenticated provider — multi-provider safe. When the context's
`Provider` is `null`, the surface falls back to the global default.

## Meeting-Room recording (LiveKit egress → MJStorage)

> **Deployment configuration:** Setting `MJ_MEETING_RECORDING_STORAGE_PROVIDER` enables automatic
> registration of completed egress files into `MJ: Files` and playback in the Meet app. When unset,
> egress stops cleanly without registering a `MJ: Files` row.

The per-session recording above captures *one agent session's* audio. A LiveKit **meeting** is different:
it maps 1:1 to a **Meeting-Room Conversation** (`ApplicationScope='Application'`, so it stays out of normal
chat), and a single meeting can span **multiple** agent sessions. Room-level composite, audio-only, and
per-track LiveKit egress recordings can therefore be captured for the room and registered into `MJ: Files`:

- **Schema** (additive + nullable): `Conversation.RecordingFileID` (FK → `MJ: Files`, the composite egress
  recording) and `Conversation.EgressID` (the LiveKit egress session id — set when recording starts, used to
  stop the egress and correlate its completion result back to the conversation).
- **Pure Egress service** (`LiveKitEgressService`, `packages/LiveKitRoomServer/src/livekit-egress-service.ts`,
  zero `MJStorage` coupling):
  - `StartRoomRecording` starts a composite or audio-only egress (supporting canonical `RecordingMode?: MeetingRecordingMode` — `'Composite' | 'AudioOnly' | 'PerTrack'`, optional `FileType?: RecordingFileType` `'MP4' | 'OGG'`, `SegmentIndex?`, and E2EE refusal, alongside `PauseRecording` / `ResumeRecording` for multi-segment capture) written to the caller-supplied `Storage` sink (required: LiveKit Cloud refuses a request with no sink) and returns `{ EgressID, Status, RecordingMode, SegmentIndex, MimeType }`.
  - `StartTrackRecording(params: StartTrackRecordingParams)` starts a single-track direct file egress
    (`startTrackEgress` + `DirectFileOutput` with optional `Filepath` and `DisableManifest`) for raw
    single-track audio capture without compositing, returning `TrackRecordingInfo` (including `TrackID`).
  - On stop/complete, `RecordingInfo` surfaces the egress's **`OutputLocation`** (the file's path/key in
    the egress sink), **`OutputSizeBytes`**, and **`OutputDurationMs`** (normalized from the SDK's nanosecond
    duration), extracted from `EgressInfo.fileResults[0]`. While a recording is still in progress (no
    `fileResults` yet), those three fields are `undefined`.
- **Storage & Registration (`packages/MJServer/src/resolvers/meetingRecordingStorage.ts` and
  `meetingRecordingRegistration.ts`, invoked from `RealtimeBridgeResolver`)**:
  - **On start**: `StartMeetingRoomRecording` (supports `StartMeetingRecordingOptions`: `RecordingMode?: MeetingRecordingMode`, `FileType?`, `Layout?`, `E2EEEnabled?`, plus `PauseMeetingRoomRecording` and `ResumeMeetingRoomRecording`), `StartAudioOnlyRoomRecording`, and `StartTrackEgressRecording` (all re-exported from `@memberjunction/server`) build the egress sink and driver-aligned object keys from the configured recording storage account (below) so egress writes under the exact key that account's MJStorage driver reads. Best-effort `CorrelateRecordingStart(roomName, egressID)` stamps `Conversation.EgressID` onto the room's Meeting-Room Conversation *if it exists* for room recordings (`StartMeetingRoomRecording` / `StartAudioOnlyRoomRecording`), skipping silently if the conversation does not exist yet; `StartTrackEgressRecording` never correlates onto the Conversation so per-track egress starts never clear `Conversation.RecordingFileID`. Recording start never fails on correlation.
  - **On stop / completion (`StopAndRegisterEgressRecording` / `RegisterEgressRecordingFile` /
    `RegisterMeetingRecordingFile`)**:
    1. `RegisterEgressRecordingFile(egress: EgressRecordingResult, contextUser, options?)` is the shared
       canonical registration path across `'Composite'`, `'AudioOnly'`, and `'PerTrack'`
       (`MeetingRecordingMode`) egress outputs. It resolves the target `MJStorage` account, looks up any
       existing `MJ: Files` row by `(ProviderID, ProviderKey)` for retry safety (and validates any explicit
       `options.ConversationID` before creating a file row), creates the `MJ: Files` row if absent
       (`ProviderID`, `ProviderKey` = `OutputLocation`, `Status = 'Uploaded'`, MIME type inferred via
       `ResolveRecordingContentType` — `'video/mp4'`, `'audio/ogg'`, `'audio/mp4'`, or explicit
       `ContentType` — pointing directly at the egress output with no byte copy by default), and returns
       `EgressRecordingRegistrationResult` (`Success`, `RecordingFileID`, `ConversationID`, `ProviderID`,
       `ProviderKey`, `ContentType`).
    2. For room recordings (`'Composite'` / `'AudioOnly'`), when `options.ConversationID` is supplied or
       `options.ResolveMeetingConversation` is `true`, it stamps `RecordingFileID` (and `EgressID`) onto
       the target `MJ: Conversations` row — resolving by `EgressID`, falling back to room name (`ExternalID`
       + `Type='Meeting Room'`), or creating one scoped `Application` — and maintains `MJ: Meeting Recording
       Segments` rows when a parent meeting exists. Per-track (`'PerTrack'`) egresses **never** stamp
       `MJ: Conversations` and **never** create or mutate `MJ: Meeting Recording Segments`.
    3. `RegisterMeetingRecordingFile` (invoked by `RealtimeBridgeResolver.StopLiveKitRecording`) delegates
       directly to `RegisterEgressRecordingFile` with `ResolveMeetingConversation: true`, surfacing
       `LiveKitRecordingResult.RecordingFileID`.
  - **All best-effort** — wrapped in try/catch, returning a non-throwing failure result with a clear message
    (missing config, no account, save failure) and logging via `LogError`. A failed registration never crashes
    the stop-recording mutation; the recording still stops cleanly.

#### Required storage configuration

One MJStorage account serves both sides: the egress sink is built from it when recording starts, and the
`MJ: Files` row is registered against it when recording stops. It is the first account of the provider named by:

- **env**: `MJ_MEETING_RECORDING_STORAGE_PROVIDER=<MJ: File Storage Providers ID>`

| Provider (`ServerDriverKey`) | Egress sink | Credential values the sink needs |
|---|---|---|
| `AWS S3 Storage` | S3 | `defaultBucket`, `region`, `accessKeyID`, `secretAccessKey` |
| `Google Cloud Storage` | GCS | `defaultBucket`, `keyJSON` |
| `Azure Blob Storage` | Azure Blob | `accountName`, `accountKey`, `defaultContainer` |

The values must be on the account's credential (or the provider's `Configuration`): the driver's `STORAGE_*`
environment fallbacks are not used for the egress sink. Any other provider, or a missing value, fails the
recording **start** with a message naming the problem. The object key comes from the account's driver itself, so an
S3 key prefix applies wherever the driver reads it from (credential, `mj.config`, or `STORAGE_AWS_KEY_PREFIX`).

When the variable is unset, recordings go to the egress server's own storage, as they did before this setting:
that works only on a self-hosted egress server configured with storage (LiveKit Cloud refuses it), and the file is
not registered.

#### Point-at-sink (default) vs. copy-to-canonical ("copy into Box")

- **Default (point-at-sink)** — the Files row's `ProviderKey` IS the egress `OutputLocation` in the sink
  provider. No bytes are moved; playback streams from the sink. Use when the egress sink (S3/Azure/MinIO/GCS)
  is itself an MJStorage-readable provider.
- **Optional (copy-to-canonical)** — set a **different** canonical provider via
  `MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER`. When
  set and different from the sink, `copyEgressOutputToCanonical(...)` reads the bytes via the sink driver's
  `GetObject({ fullPath })` and re-uploads them into the canonical provider (e.g. **Box**) via
  `FileStorageEngine.UploadFile`, then points the Files row there. **OFF by default.**

#### Meet app playback

The Meet UI (`mj-livekit-agent-room`, `packages/Angular/Generic/mj-livekit-room/`) renders a dismissable
**"Meeting recording"** panel with `<mj-storage-media-player [FileID]="recordingFileId" [Provider]="Provider">`
whenever the room has a recording. `recordingFileId` is set two ways: (a) when the user **stops** a
recording, `StopRecording` returns the freshly-registered `RecordingFileID`; (b) on **join/start**, the
component resolves any prior recording for the room from its Meeting-Room Conversation
(`ExternalID` + `Type='Meeting Room'`, `RecordingFileID IS NOT NULL`). Playback streams over HTTP Range via
the same `mj-storage-media-player` pipeline used for per-session recordings.

---

## Related Guides & Package References

- [MemberJunction Meet Guide](MJ_MEET_GUIDE.md) — Meeting recording, replay, and Home Hub integration
- [Notetaker & Transcript Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md) — Transcript capture, retention, and meeting providers
- [Realtime Bridges Guide](REALTIME_BRIDGES_GUIDE.md) — Media track routing and bridge providers
- [Realtime Channels Guide](REALTIME_CHANNELS_GUIDE.md) — Live session channels and overlays
- [Real-Time Co-Agents Guide](REALTIME_CO_AGENTS_GUIDE.md) — Co-agent lifecycle and `pagehide` recording termination
- [`@memberjunction/realtime-runtime` README](../packages/RealtimeRuntime/README.md) — Realtime session runtime and dispatch
- [`@memberjunction/meeting-providers` README](../packages/MeetingProviders/README.md) — Meeting provider and transcript source abstractions
- [`@memberjunction/ng-livekit-room` README](../packages/Angular/Generic/livekit-room/README.md) — LiveKit room Angular component
