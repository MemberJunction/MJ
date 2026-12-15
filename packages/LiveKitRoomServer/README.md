# @memberjunction/livekit-room-server

Server-side LiveKit support for MemberJunction: scoped **access-token minting**, the **agent-room
session-start coordinator**, and **recording (egress)** control. This is the seam between the MJ realtime
bridge and the browser LiveKit UI.

```
browser  ── GraphQL ──►  RealtimeBridgeResolver (MJServer)
                                   │
                                   ▼
        @memberjunction/livekit-room-server   ← you are here
        ├─ LiveKitTokenService          mint client + bot tokens (livekit-server-sdk)
        ├─ LiveKitAgentRoomCoordinator  open realtime session → AIBridgeEngine.StartBridgeSession
        └─ LiveKitEgressService         start/stop room recording
```

## Why it exists

The realtime bridge already joins the **agent bot** to a LiveKit room with an MJ-minted token. Two gaps
remained: (1) a **human** browser participant needs its own scoped token for the same room, and (2) nothing
outside the bridge package opened a realtime session and called `StartBridgeSession`. This package closes
both.

## Configuration

Credentials resolve from explicit config or environment variables (never inline secrets):

```bash
LIVEKIT_URL=wss://livekit.myorg.com
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
```

> **Where the LiveKit server comes from — see [`docker/livekit/README.md`](../../docker/livekit/README.md) (canonical setup guide):**
> - **Local dev:** spin up a throwaway LiveKit server with matching dev creds — Docker (`docker compose up -d`) for
>   browser-only testing, or native `livekit-server --config docker/livekit/livekit.yaml` for the agent-bot path on
>   macOS. Then `LIVEKIT_URL=ws://localhost:7880` / `LIVEKIT_API_KEY=devkey` / `LIVEKIT_API_SECRET=mj-local-dev-livekit-secret-0123456789`.
> - **Production / real-world:** use [**LiveKit Cloud**](https://cloud.livekit.io) — a hosted `wss://…livekit.cloud`
>   URL + API key + secret to drop into `.env`, no server to run (or a properly-networked self-host).

## Token minting, security boundaries, and server moderation

```typescript
import { LiveKitTokenService } from '@memberjunction/livekit-room-server';

const tokens = new LiveKitTokenService();              // reads env, or pass { ServerUrl, ApiKey, ApiSecret }
const human = await tokens.MintClientToken('support-42', 'user-abc', 'Amith');
// → { ServerUrl, Token, Identity, RoomName }  — hand Token to <mj-livekit-room>
```

- **Role-scoped metadata permissions**: `MintBotToken` grants `canUpdateOwnMetadata: true` selectively to agent bot tokens so bots can publish `lk.agent.state` (`initializing`, `listening`, `thinking`, `speaking`) and `mj.agentAvatar` attributes. Human participant, host, and guest client tokens omit `canUpdateOwnMetadata` (`false`) so browser clients cannot spoof participant attributes.
- **E2EE agent refusal**: Server-side AI bots do not hold client E2EE passphrases. `MintBotToken` (via `MintBotTokenOptions` with `E2EEEnabled: true` or room metadata inspection), `LiveKitParticipantService.IsRoomE2EE`, and `LiveKitAgentRoomCoordinator.StartAgentRoomSession` refuse agent joins into end-to-end encrypted rooms before opening a realtime model session.
- **Server-enforced participant moderation**: `LiveKitParticipantService` exposes authoritative LiveKit Server SDK moderation controls (`MuteParticipantAudio`, `MuteAllParticipantsAudio`, `StopParticipantVideo`, targeted `mj.moderation` `RequestParticipantUnmute` packets, `SetParticipantScreenSharePermission`, `UpdateRoomLockState`, and `RemoveParticipant`).
- **Guest identity & ban/lock room guards**: `GuestParticipantIdentity()` (`guest-<entryId>`) and `DirectGuestParticipantIdentity()` (`guest-direct-<participantId>`) stamp external guest LiveKit identities, while `RoomAuthorizationService.Instance.AuthorizeRoomAccess()` validates `BannedAt`, `InviteStatus`, and `LockState` (exempting active `Host` / `CoHost` participants) before permitting room entry.

## Agent-room session-start harness

`LiveKitAgentRoomCoordinator` is a `BaseSingleton`. It mints the bot token, opens the realtime model
session via an injectable factory seam, and bridges it into the room:

```typescript
import { LiveKitAgentRoomCoordinator } from '@memberjunction/livekit-room-server';

// At deployment/startup, bind the realtime-session factory (resolves a BaseRealtimeModel → IRealtimeSession):
LiveKitAgentRoomCoordinator.Instance.SetSessionFactory(async (ctx) => openRealtimeSession(ctx));

// Then, per request:
const session = await LiveKitAgentRoomCoordinator.Instance.StartAgentRoomSession({
    AgentSessionID, RoomName: 'support-42', AgentName: 'Sage', TurnMode: 'Passive', ContextUser,
});
```

The factory is a seam (like `LiveKitBridge.SetSdkFactory`) so this package carries no heavy agent-runtime
coupling and unit-tests with a stub session. The actual native room media client (`@livekit/rtc-node`) is
bound on the bridge driver at deployment, per the realtime-bridge buildout plan.

## Recording (egress)

```typescript
import { LiveKitEgressService } from '@memberjunction/livekit-room-server';

const egress = new LiveKitEgressService();
const rec = await egress.StartRoomRecording({
  RoomName: 'support-42',
  // Required: where the egress writes the MP4. 'S3' | 'GCP' | 'Azure' | 'ServerConfigured'
  Storage: { Kind: 'S3', Bucket: 'recordings', Region: 'us-east-1', AccessKey: '…', Secret: '…' },
});                                                                          // → { EgressID, Status }
const done = await egress.StopRecording(rec.EgressID);
// On stop/complete, RecordingInfo also surfaces the produced file:
//   done.OutputLocation    – the file's path/key in the egress sink
//   done.OutputSizeBytes   – byte count
//   done.OutputDurationMs  – duration in ms (normalized from the SDK's nanoseconds)
// These are what the server registers into MJStorage on the Meeting-Room Conversation
// (Conversation.RecordingFileID + EgressID). While recording is in progress they are undefined.
```

Every recording must name its storage sink (`Storage`). LiveKit resolves egress storage from the request first and
from the egress server's own config last, and **LiveKit Cloud has no server config**: a request without a sink is
refused there with `request has missing or invalid field: output`. Use `{ Kind: 'ServerConfigured' }` only for a
self-hosted egress server whose own config names storage.

In MJServer, `StartMeetingRoomRecording` (`packages/MJServer/src/resolvers/meetingRecordingStorage.ts`) builds the
sink for you from the MJStorage account of the meeting recording provider (below), so the egress writes to the
bucket, and under the object key, that registration later reads.

The composite recording includes every participant's video, an agent's avatar among them: the avatar is a
camera track (`agent-avatar`), so it is recorded as a participant tile, neither excluded nor badged. LiveKit's
default composite template hides participant names, so nothing in the file marks that video as synthetic.
Operators who deploy avatars in recorded rooms should tell participants that recordings include the agent's
synthetic video. See `plans/realtime/livekit-recording-governance.md` §5.

## Meeting-recording registration (egress → MJStorage → Conversation)

When the browser stops a room recording, MJServer's `RealtimeBridgeResolver.StopLiveKitRecording` calls
`registerMeetingRecordingFile` (`packages/MJServer/src/resolvers/meetingRecordingRegistration.ts`), which:

1. Resolves the room's **Meeting-Room Conversation** (by `EgressID`, then room name, else creates one).
2. Creates an **`MJ: Files`** row for the egress MP4 (`ProviderKey` = `OutputLocation`, `ContentType =
   video/mp4`, `Status = Uploaded`). **v1 points the Files row directly at the egress output — no byte
   copy** — so playback streams straight from the sink.
3. Stamps **`Conversation.RecordingFileID`** (+ `EgressID`) and returns the new file id on the result.

The egress sink and registration both use one MJStorage account: the first account of the provider named by

- `MJ_MEETING_RECORDING_STORAGE_PROVIDER=<MJ: File Storage Providers ID>`

The provider must be `AWS S3 Storage`, `Google Cloud Storage` or `Azure Blob Storage`, and the account's credential
must hold the bucket (or container) and keys, because the egress sink is built from it. A recording start fails
with a message naming what is missing. When the variable is unset, recordings go to the egress server's own storage
(self-hosted only; LiveKit Cloud refuses them) and are not registered.

Optional **copy-to-canonical** ("copy into Box") — set a *different* canonical provider via
`MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER` to read
the bytes out of the sink and re-upload them into a separate provider, pointing the Files row there. OFF by
default.

Registration is **best-effort**: a missing storage provider or any failure leaves `RecordingFileID` unset
and logs — the stop-recording mutation still succeeds. See
[REALTIME_SESSION_CAPTURE_GUIDE.md](../../guides/REALTIME_SESSION_CAPTURE_GUIDE.md#meeting-room-recording-livekit-egress--mjstorage)
for the full loop incl. Meet-app playback.

## Room audio player (hold music)

`RoomAudioPlayer` joins a room as a small **publish-only** bot and plays audio into it: contact-center hold
music, with spoken announcements ducked over the top. It reuses the agent bridge's plumbing: bot tokens from
`LiveKitTokenService` (the `LIVEKIT_*` env vars), the native room client at the same specifier the agent
coordinator uses (`LIVEKIT_NATIVE_MODULE`, default `@memberjunction/ai-bridge-livekit-native`), and the PCM16
resampler from `@memberjunction/ai-bridge-base`.

```typescript
import { RoomAudioPlayer } from '@memberjunction/livekit-room-server';

const hold = await RoomAudioPlayer.Instance.Start({
  RoomName: callRoom,
  Source: { Kind: 'File', FileID: queue.HoldMusicFileID },   // or { Kind: 'Url', Url }, { Kind: 'Pcm', Pcm, SampleRate }, { Kind: 'ComfortTone' }
  ContextUser: contextUser,
  // Loop: true (default), DisplayName: 'On hold' (default), Identity: 'hold-<playback id>' (default)
});

await hold.Announce({ Text: 'You are caller number three.' }); // music ducks, clip plays, music returns
hold.Pause(); hold.Resume();
await hold.Stop();                                              // idempotent; always disconnects the bot

RoomAudioPlayer.Instance.GetActive(callRoom);                   // live playbacks in a room
await RoomAudioPlayer.Instance.StopAllInRoom(callRoom);         // e.g. when an agent picks up
```

**Sources.** An `MJ: Files` row (loaded as `ContextUser`, bytes read through `@memberjunction/storage`), an
**https** URL (plain http is refused; fetched with `SafeFetch`, so every redirect hop is checked against
private/reserved addresses; 20 s timeout; 25 MB cap), caller-supplied mono PCM16, or the built-in
**comfort tone** — a procedurally generated 10 s loop of soft chord pads (no asset, nothing to license).

**Formats.** WAV (integer PCM 8/16/24/32-bit, IEEE float 32/64-bit, `WAVE_FORMAT_EXTENSIBLE`, any channel count —
downmixed to mono) and MP3 (decoded by `mpg123-decoder`, a WebAssembly build of libmpg123: no native build step).
Anything else (Ogg, FLAC, AAC/M4A, …) is refused with an error naming the format. Audio is limited to
**15 minutes**; hold music loops, so a few minutes is plenty.

**Playback.** Audio is resampled to 48 kHz and paced into the room in 20 ms frames against a monotonic clock,
about 150 ms ahead of real time — the native client's own outbound queue never holds more than that. A blocked
event loop drops the missed audio instead of bursting it. Decodes are cached by source (8 entries, 256 MB of PCM),
and concurrent starts of the same file share one download, so a busy queue reads its hold file once. The cache is
keyed by source, not by user: only the first load checks the reading user's access to the file.

**Lifecycle.** A playback whose bot is disconnected by the server stops and deregisters itself, and a verified
`room_finished` webhook (`LiveKitWebhookParser.Parse`) stops every playback in that room. A non-looping playback
leaves the room when its audio ends — after the audio already sent ahead of real time (about 150 ms) has played
out, so the tail is not cut off.

**Knowing it finished.** Every handle has `Ended: Promise<RoomAudioEndReason>`, which resolves once the bot has
left the room, and `EndReason` (`null` while live). Only `'Completed'` means the whole clip reached the room;
`'Stopped'` (Stop / StopAllInRoom), `'Failed'` (the outbound sink broke) and `'Disconnected'` (the server dropped
the bot) all mean it was cut short. The first reason wins. Use it to gate anything that must follow a full play:

```typescript
const disclosure = await RoomAudioPlayer.Instance.Start({
  RoomName: callRoom,
  Source: { Kind: 'File', FileID: disclosureFileID },
  Loop: false,
  DisplayName: 'Recording notice',
  ContextUser: contextUser,
});
if ((await disclosure.Ended) === 'Completed') {
  await startRecording();       // the caller has heard the whole notice
} else {
  // fail closed: do not record
}
```

A looping playback never completes on its own; its `Ended` resolves `'Stopped'` when it is stopped.

**Announcements and text-to-speech.** `Announce({ Pcm, SampleRate })` plays ready-made audio. `Announce({ Text })`
goes through the `IRoomSpeechSynthesizer` port, and **none is installed by default** — a voice is vendor-specific,
so the host chooses it. Without one, a text announcement returns `false` and the player logs the omission once.
To enable it, install the MJ-backed synthesizer (`AITextToSpeechRunner`: model selection, credentials, failover,
an `MJ: AI Prompt Runs` row) once at startup:

```typescript
import { MJRoomSpeechSynthesizer, RoomAudioPlayer } from '@memberjunction/livekit-room-server';

RoomAudioPlayer.Instance.SetSpeechSynthesizer(new MJRoomSpeechSynthesizer({ Voice: 'alloy', ModelID: ttsModelID }));
```

The host needs an active TTS model whose vendor offers that voice (pin `ModelID` — voices belong to a vendor)
and the carrier prompt `Default Text To Speech` (or pass `PromptID`). Any other implementation of
`IRoomSpeechSynthesizer` works too.

## GraphQL surface

These are exposed to the browser via MJServer's `RealtimeBridgeResolver`:
`MintLiveKitClientToken`, `StartLiveKitAgentRoomSession`, `StartLiveKitRecording`, `StartLiveKitRoomRecording`,
`PauseLiveKitRoomRecording`, `ResumeLiveKitRoomRecording`, `StopLiveKitRecording` (returns `RecordingFileID`,
`SegmentID`, and `SegmentIndex` once registered), and `RecordingStorageStatus`. Call them from the browser with
`GraphQLLiveKitClient` in `@memberjunction/graphql-dataprovider`.

## Multi-Segment Pause/Resume Recording, Audio-Only & E2EE Refusal (`LiveKitEgressService`)

- **`RecordingMode`**: Supports `'Composite'` (default audio+video `video/mp4`), `'AudioOnly'` (passes `audioOnly: true` to LiveKit `RoomCompositeEgress` and emits `audio/mp4`), and `'PerTrack'`.
- **Pause / Resume**: `PauseRecording()` stops the active egress cleanly while keeping the live room running and tracks the next segment index; `ResumeRecording()` launches the next ordered egress segment (`SegmentIndex + 1`).
- **E2EE Refusal (`E2EERecordingUnsupportedError`)**: Refuses starting or resuming server-side cloud recording with error code `E2EE_RECORDING_UNSUPPORTED` whenever E2EE is enabled on the meeting/room.
- **Storage Account Config Check (`LiveKitEgressService.GetRecordingStorageStatus`)**: Inspects `MJ_MEETING_RECORDING_STORAGE_PROVIDER` and verifies a LiveKit-egress-compatible MJStorage account (`AWS S3 Storage`, `Google Cloud Storage`, `Azure Blob Storage`) before hosts attempt to record.

## Signed Webhook Handling & Idempotent `egress_ended` Dispatch

`HandleLiveKitWebhookHttp` and `LiveKitWebhookDispatcher` provide a generic HTTP verification and
asynchronous event dispatch pipeline mounted in `@memberjunction/server` via `ApiRoute('/livekit/webhook')`:

- **Cryptographic verification**: Reads raw payload bytes and validates the LiveKit `Authorization` JWT + SHA-256 body digest via `LiveKitWebhookParser` (`WebhookReceiver`). Rejects non-raw JSON bodies with `400` and invalid/missing signatures with `401` before any dispatch occurs.
- **Fast acknowledgement**: Responds `200 OK` immediately upon valid verification before scheduling downstream handlers asynchronously.
- **Idempotent `egress_ended`**: Deduplicates webhook deliveries by `EventID` and `EgressID` (atomically backed by `LiveKitRoomRegistryService.TryClaimEgressProcessing`), invoking the registered `egress_ended` recording handler (`RegisterMeetingRecordingFile`) at most once per egress job and persisting failed egress outcomes in `RoomStateJSON`.
- **Decoupled consumers**: `SetSipHandler`, `SetEgressEndedHandler`, `SetRegistryHandler`, and `AddListener` allow optional modules (such as `@memberjunction/telephony-adapters`) to subscribe without owning the HTTP route.

## Multi-Instance Coordination (`LiveKitRoomRegistryService`)

`LiveKitRoomRegistryService` (backed by the dual-DB `LiveKitRoomRegistry` entity, SQL Server & PostgreSQL) replaces process-local in-memory maps for horizontal MJAPI deployments:

- **`TryClaimSipRoom` / `RenewSipLease` / `ReleaseSipClaim`**: Optimistic compare-and-set (CAS) leases with server-clock (`GETUTCDATE()` / `NOW()`) expiration bounds prevent split-brain duplicate inbound SIP agent joins.
- **`TryAcquireWatcherLease` / `RenewWatcherLease` / `ReleaseWatcherLease`**: Ensures at most one MJAPI instance acts as the fallback SIP room watcher using well-known registry key `LIVEKIT_SIP_WATCHER_LEASE_KEY`.
- **`AdjustSessionBridgeCount` / `UpsertRoomHost`**: Tracks active host instance IDs and agent session bridge counts across instances.
- **`SetTurnState` / `GetTurnState`**: Persists compact turn-taking snapshots (`TurnStateJSON`) for cross-instance fallback queries.

## Compact `mj.turn` Snapshot Push

`LiveKitParticipantService.SetParticipantTurnSnapshot` and `LiveKitAgentRoomCoordinator.PublishRoomTurnSnapshot` push compact JSON snapshots onto the host bot's `mj.turn` (`LIVEKIT_TURN_ATTRIBUTE_KEY`) participant attribute via native LiveKit room attribute events, eliminating 1-second GraphQL polling (`GetLiveKitRoomTurnState`, now deprecated for in-room viewers). `LiveKitParticipantService.RemoveParticipant` provides server-authoritative bot eviction during cross-instance session stops.

## Server Live Captions & WebVTT Sidecar (`LiveKitCaptionsScribeService`)

`LiveKitCaptionsScribeService` provides an opt-in server-side transcription scribe built on `BaseSpeechToText` from `@memberjunction/ai`:

- **Server-Driven STT & Broadcast**: `StartSession()`, `TranscribeAudioChunk()`, and `StopAndFinalize()` invoke server-configured `BaseSpeechToText` drivers and broadcast timed caption cues over LiveKit's `lk.transcription` topic (`LIVEKIT_TRANSCRIPTION_TOPIC`).
- **Transcript Persistence & WebVTT Sidecar**: `MJCaptionsScribePersistence` and `DefaultCreateWebVTTFileRecord()` persist finalized caption runs and segments to `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments`, generate an RFC-compliant WebVTT cue sheet via `FormatWebVTT` / `FormatWebVTTTimestamp`, store the `.vtt` file in `MJ: Files`, and link `Meeting.TranscriptID` and `Meeting.CaptionsFileID`.

## License

Business Source License 1.1 — see [LICENSE](../../LICENSE) for details.
