# Getting More Out of LiveKit — Phase 0 Protocol & Defect Spec

**Status:** Phase 0 Technical Spec for PR [`#7041`](https://github.com/MemberJunction/MJ/pull/7041) (Audited 2026-12-10 against `origin/next` at `dea38d449a`; originally drafted 2026-11-29 against `4e832001f`).  
**Master Program Plan:** **[`mj-meet-zoom-parity-plan.md`](mj-meet-zoom-parity-plan.md)** — End-to-end architectural & SWF roadmap for turning MJ Meet into a regular **Zoom Meetings replacement (excluding Webinars)**. Read that doc first for Pre-Join, External Guests, Waiting Room, Adaptive A/V, Screen Annotations, Explorer Floating PiP, Unified Replay Hub, Calendar/`.ics`/`MJMeetProvider`, and Native Live Call Agent / Notetaker Studio integration.  
**Scope of This Doc:** the wire protocol, LiveKit SDK seams (`@memberjunction/livekit-room-core`, `@memberjunction/livekit-room-server`, `@memberjunction/ai-bridge-livekit-native`), room defects, Contact Center recording/barge, and rejected LiveKit features.  
**Related:** [`livekit-recording-governance.md`](livekit-recording-governance.md) (recording policy and consent), [`livekit-worker-model-transport.md`](livekit-worker-model-transport.md), [`channels-v2/`](channels-v2/), [`realtime-session-lifecycle-and-followups.md`](realtime-session-lifecycle-and-followups.md), [`../../guides/REALTIME_BRIDGES_GUIDE.md`](../../guides/REALTIME_BRIDGES_GUIDE.md) §9.

---

## 1. Summary

MJ uses LiveKit heavily, but mostly as a media pipe: tokens, audio and video tracks, one kind of
recording, and SIP. The parts of LiveKit that carry *meaning* between participants — RPC, text and
byte streams, the standard transcription and agent-state conventions, webhooks — are barely used, and
the little messaging we do have is half-wired. Reading the code turned up several defects that those
features fix more cheaply than bespoke code would.

This plan has three goals, in order:

1. **Fix what is broken today** (Phase 1). The agent bot cannot read anything browsers send it, browsers
   cannot read anything the bot sends, meeting-control mute is a no-op, the "agent state" signal is never
   sent, recordings may fail to register, and several room features break with more than one MJAPI
   instance.
2. **Add the features LiveKit makes cheap** (Phases 2–4): live captions, client tools inside rooms,
   chat and whiteboard without size limits, sharing images with the agent.
3. **Serve the apps built on rooms** (Phase 5): real call recording and supervisor listen/whisper for
   the Contact Center.

It also records what we decided **not** to adopt (the LiveKit Agents framework, agent dispatch, the
LiveKit turn detector, Ingress for now) and why, so the question does not get re-litigated.

**No package upgrade is needed.** The lockfile already resolves `livekit-client` 2.19.2,
`@livekit/rtc-node` 0.13.29 and `livekit-server-sdk` 2.15.4, and the published type definitions of all
three contain every API this plan uses (checked against the npm tarballs). Only the *declared* floors are
stale (§5.0).

---

## 2. What we have today

| Package | Uses |
|---|---|
| `@memberjunction/livekit-room-core` | `livekit-client`: room state, devices, active speaker, Krisp noise filter, background effects, E2EE, `publishData` with topics |
| `@memberjunction/ng-livekit-room` | Generic Angular room UI: grid/spotlight, controls, chat (`lk-chat`), whiteboard (`lk-whiteboard`), device pickers |
| `@memberjunction/ng-mj-livekit-room` | MJ binding: tokens and agent sessions over GraphQL, turn-state poller, recording toggle |
| `@memberjunction/livekit-room-server` | `livekit-server-sdk`: `AccessToken`, `EgressClient` (room composite -> MJ Storage via `MJ_MEETING_RECORDING_STORAGE_PROVIDER`), `RoomServiceClient` (`updateParticipant`, `listParticipants`, `removeParticipant`), `SipClient`, `WebhookReceiver`; agent room coordinator, room handoff, hold audio, `MeetingDialInService` |
| `@memberjunction/ai-bridge-livekit` / `-livekit-native` | The agent joins as a bot via `@livekit/rtc-node`, inside the MJAPI process (optionally a worker thread): hears each participant on their own track, speaks, publishes avatar video |
| `@memberjunction/telephony-adapters` | LiveKit SIP inbound/outbound calls, transfers |
| `bizapps-contact-center` | Queues, offers, transfers, hold, callbacks on top of the above |

LiveKit features **not used anywhere**: RPC (`registerRpcMethod` / `performRpc`), text and byte streams
(`sendText` / `streamText` / `sendFile`), the `lk.transcription` caption convention, the `lk.agent.state`
attribute, `IngressClient`, `AgentDispatchClient`, participant/track egress, `mutePublishedTrack`,
`updateSubscriptions`. Every one of these is present in the versions we already install.

---

## 3. What we found

Each item cites the code. **Confirmed** means read in the code; **inferred** means it follows from the
code but has not been reproduced — each inferred item gets a failing test before it is fixed.

### 3.1 Messaging between the agent and the room

| # | Finding | Status | Where |
|---|---|---|---|
| F1 | The bot registers no handler for incoming data, so it never sees room chat or the whiteboard | Confirmed | `LiveKitNative/src/livekit-rtc-node-room.ts` (event wiring ~908–1013 has no `DataReceived`) |
| F2 | The bot publishes data with **no topic**, and the browser only handles three topics, so anything the bot sends is dropped | Confirmed | `livekit-rtc-node-room.ts:818-825`; `ng-livekit-room` `livekit-room.component.ts:1219-1240` |
| F3 | The browser listens for `lk-agent-state` (idle/listening/thinking/speaking) but **no server code sends it** | Confirmed | `ng-livekit-room` `models.ts:63` is the only occurrence outside tests |
| F4 | Meeting Controls mute sends the text `__mj_mute:<id>` over the data channel; nothing handles it, so mute does nothing | Confirmed | `ai-bridge-livekit` `livekit-meeting-controls.ts:163-167` |
| F5 | Meeting Controls hand-raise is never fed (`IngestHandRaise` has no caller) | Confirmed | `livekit-meeting-controls.ts:10-13, 111` |
| F6 | The engine's `PostToChat` turn decision only logs a line — the agent cannot answer in chat | Confirmed | `ai-bridge-engine.ts:2303-2307` |
| F7 | **No browser-executed client tools exist in rooms.** `StartLiveKitAgentRoomSession` takes no client tools, so `ContextTool`, whiteboard and app tools work in 1:1 voice but not in a room | Confirmed | `graphQLLiveKitClient.ts:44-71`; coordinator tool list `livekit-agent-room-coordinator.ts:458-506` |
| F8 | The whiteboard sends the **whole board** as one JSON message; nothing checks its size against LiveKit's ~15 KiB reliable-packet limit | Confirmed (size cliff inferred) | `whiteboard-sync.ts:40-50` |
| F9 | Chat is plain text only; no files or images | Confirmed | `livekit-chat-panel.component.ts` |

### 3.2 Transcripts

| # | Finding | Status | Where |
|---|---|---|---|
| F10 | Rooms have **no live captions**. Captions exist only for 1:1 voice (`RealtimeSessionRuntime.Captions$`) | Confirmed | `RealtimeSessionRuntime.ts:231, 758` |
| F11 | The engine drops every partial transcript; only finals are persisted | Confirmed | `ai-bridge-engine.ts:1928` |
| F12 | The bridge engine still ignores `ReplacesPrevious`, `Kind:'narration'` and `IsThought` in `AIBridgeEngine` (partially wired in 1:1 client sessions, missing in bridge rooms) | Confirmed | `packages/AI/RealtimeBridge/Server/src/ai-bridge-engine.ts` |
| F13 | Room transcript rows carry **no timing**, so they cannot be aligned with a recording | Confirmed | `packages/AI/Agents/src/realtime/bridge-room-transcript-sink.ts:153-252` |
| F14 | Human lines are attributed to the *most recent* inbound speaker — a stated single-speaker approximation — and the row never gets a `UserID` | Confirmed | `ai-bridge-engine.ts:1316-1322, 2780` |
| F15 | A room with no agent gets no transcript at all | Confirmed | the scribe is always an agent session |

### 3.3 Server, webhooks, recording

| # | Finding | Status | Where |
|---|---|---|---|
| F16 | **The only LiveKit webhook route is mounted by the SIP extension**, so a Meet-only deployment has none; and it acts on three events only (SIP join/leave, `room_finished`) | Confirmed | `TelephonyAdapters/.../LiveKitSipExtension.ts:77`; `LiveKitSipTelephonyService.ts:183-222` |
| F17 | Recording storage wiring (`MJ_MEETING_RECORDING_STORAGE_PROVIDER` + auto-start on `StartMeeting`) landed in `#7091`, **but** registration still runs only inside `StopLiveKitRecording`, so async egress finalization (`fileResults` empty at stop time) and host tab-close fail to register. Nothing listens for `egress_ended` to retry | Confirmed | `livekit-egress-service.ts`; `meetingRecordingStorage.ts`; `meetingRecordingRegistration.ts` |
| F18 | Only room-composite egress is used (one MP4) | Confirmed | `livekit-egress-service.ts` |
| F19 | Contact Center "recording" only sets `Interaction.RecordingEnabled`; no egress is started | Confirmed | `TelephonyAdapters/.../interactionLifecycle.ts:286-305` |
| F20 | No supervisor listen / whisper / barge for Contact Center | Confirmed | none in code or docs |
| F21 | The docker dev stack runs only `livekit-server` — no egress, ingress, SIP, Redis, or `webhook:` section | Confirmed | `docker/livekit/` |

### 3.4 More than one MJAPI instance

The agent bot runs **inside** whichever MJAPI served the GraphQL call. Several things assume one process.

| # | Finding | Status | Where |
|---|---|---|---|
| F22 | Room turn state is served from in-process memory, so the 1 s browser poller gets `null` when the load balancer picks another instance | Inferred | `livekit-agent-room-coordinator.ts:372`; `turn-state-poller.ts` |
| F23 | Stopping an agent from another instance only marks the DB row Disconnected; the bot keeps running | Confirmed (code comment calls it "cross-host close") | `ai-bridge-engine.ts:1262`; `RealtimeBridgeResolver.ts:487-495` |
| F24 | Inbound SIP calls are claimed with a per-process `Set`, and a 1.5 s room-polling fallback runs on every instance, so two instances could each start an agent for one call | Inferred | `LiveKitSipTelephonyService.ts:623`; `LiveKitSipExtension.ts:115-181` |

### 3.5 Library facts that shape the design

- **RPC payload limit.** `livekit-client` 2.19.2 supports RPC v2, which carries large payloads over data
  streams. `@livekit/rtc-node` 0.13.29 shows no sign of v2, so **bot ↔ browser RPC must assume the v1
  limit of 15 KiB** (`MAX_V1_PAYLOAD_BYTES = 15360`) until rtc-node is verified (§5.0).
- **LiveKit reserves the `lk.` prefix** for its own topics and attributes. MJ's existing topics use
  `lk-` (hyphen), which does not collide, but is confusingly close. New MJ names use `mj.` (§4).
- **Every MJ token omits `canUpdateOwnMetadata`.** `LiveKitTokenService.buildGrant()` (`packages/LiveKitRoomServer/src/livekit-token-service.ts`) mints tokens with `roomJoin`, `room`, `canPublish`, `canSubscribe`, `canPublishData` only — including `MintBotToken()`. Today the server sets `mj.agentAvatar`, `mj.agentCanSee`, and `mj.agentWatches` through `LiveKitParticipantService` (`RoomServiceClient.updateParticipant`). This matters for `lk.agent.state` in §5.1.3.
- **Worker thread IPC seam (`MJ_LIVEKIT_WORKER_MEDIA=on`).** `LiveKitWorkerRoomClient` (`packages/AI/RealtimeBridge/Providers/LiveKitNative/src/livekit-worker-room-client.ts`) delegates WebRTC to a worker thread via `MediaWorkerCommand`/`MediaWorkerEvent` (`media-worker-types.ts`), falling back to in-process. Every new seam primitive must extend both `NativeRoomModule` and the worker IPC union.
- **E2EE rooms.** The browser supports E2EE with a passphrase; the bot is given no key, so in an E2EE room
  the agent cannot hear, captions cannot be produced server-side, and composite egress records noise.
  Every feature here must state its E2EE behaviour (§6.3).

---

## 4. Design principles

1. **Use LiveKit's conventions where one exists** (`lk.transcription`, `lk.agent.state`, RPC) so any
   LiveKit client — including LiveKit's own components and recordings — understands our rooms. Use our
   own names only for MJ concepts.
2. **One naming registry.** Every MJ topic, RPC method and attribute is a constant in one module in
   `@memberjunction/livekit-room-core` (browser) mirrored by one in `ai-bridge-livekit` (bot), under the
   `mj.` prefix: `mj.chat`, `mj.whiteboard`, `mj.tool.invoke`, `mj.handRaised`, … A test asserts the two
   lists match. Existing `lk-*` topics stay readable for one release (§6.5).
3. **State goes in attributes, events go in messages.** Anything a late joiner must see (agent state,
   raised hands, "recording") is a participant attribute. Anything that only matters as it happens (a
   chat line, a caption delta) is a message or stream.
4. **The room is the transport, not the authority.** Anything that changes server state (recording,
   mute, permissions) is still authorized on the server. A browser RPC can *ask*; the server decides.
5. **Fix multi-instance problems with LiveKit, not with affinity.** The LiveKit server already knows
   every participant, wherever its bot runs. Prefer `removeParticipant`, attributes and webhooks over
   routing a request to the "right" MJAPI.
6. **Everything behind the existing SDK seams.** `ILiveKitRoomSdk` (bot), `NativeRoomModule` (rtc-node),
   `LiveKitRoomController` (browser). Each gains the new primitives once; features use the seams, and the
   fakes keep the no-network unit tests possible.

---

## 5. Workstreams

### 5.0 Foundations — no behaviour change

1. **Declared floors.** Raise `livekit-client` to `^2.19.2` (LiveKitRoomCore, ng-livekit-room,
   ng-mj-livekit-room, MJExplorer) and `livekit-server-sdk` to `^2.15.4` (LiveKitRoomServer) to match the
   lockfile, so a host cannot resolve an older release that lacks streams or RPC. `@livekit/rtc-node`
   stays `^0.13.29`. `patch` changeset.
2. **Verify rtc-node.** Write a short spike test that runs two rtc-node participants against a dev
   server and checks: `registerRpcMethod`/`performRpc` (and whether payloads over 15 KiB work),
   `streamText`/`sendText`/`registerTextStreamHandler`, `sendFile`/`registerByteStreamHandler`,
   `setAttributes`, and interop with a `livekit-client` browser. Record results in this plan. Everything
   below that depends on an answer is marked **(needs 5.0.2)**.
3. **Extend the seams.**
   - `NativeRoomModule` / `livekit-rtc-node-room.ts`: add the hand-written interfaces for RPC, text and
     byte streams, `setAttributes`, and an inbound `DataReceived` event. These interfaces are already
     marked "VERIFY" against the real package; check each new one against the 0.13.29 `.d.ts`.
   - **Worker mode** (`MJ_LIVEKIT_WORKER_MEDIA=on`): `LiveKitWorkerRoomClient` runs the rtc-node room in a `worker_threads.Worker`, so every new call and event must cross `MediaWorkerCommand` / `MediaWorkerEvent` in `packages/AI/RealtimeBridge/Providers/LiveKitNative/src/media-worker-types.ts`. RPC handlers registered in the worker forward the invocation to the main thread and wait for the correlated answer honoring the RPC response timeout. Add these to the IPC protocol in one change, with tests.
   - `ILiveKitRoomSdk` and `FakeLiveKitRoomSdk`: the same primitives, so bridge features stay testable
     without a network.
   - `LiveKitRoomController` (browser): `RegisterRpcMethod`, `PerformRpc`, `SendText`, `StreamText`,
     `SendFile`, observable `TextStreams$` / `ByteStreams$`, each with the controller's usual cancelable
     `before*` event. The preview controller gets no-op versions.
4. **Naming registry** (§4.2) and its parity test.
5. **Generic LiveKit webhook route** (see 5.1.5) — listed here because later phases depend on it.

### 5.1 Phase 1 — fix what is broken

Each item starts with a failing test that reproduces the finding.

1. **Bot messaging (F1, F2).** The bot publishes with a topic and subscribes to incoming data and text
   streams. Unknown topics are ignored and logged once per topic per session (verbose only).
2. **Agent reads and writes chat (F6).** Room chat reaches the agent as a context note attributed to the
   sender (same shape the Meeting Controls channel already uses). `PostToChat` sends the agent's reply
   to chat as a text stream, so a long answer streams in as it is generated. Agents are told in their
   room instructions that chat exists. This is also the first real use of F1/F2's fix.
3. **Agent state as the standard attribute (F3).** The bot sets `lk.agent.state`
   (`initializing`/`listening`/`thinking`/`speaking`) on itself, which LiveKit's own components and any
   late joiner understand. The browser reads the attribute; the `lk-agent-state` message handler is
   removed after one release.
   - **Decision needed (D1):** the bot can only set its own attributes if its token has
     `canUpdateOwnMetadata`. Options: (a) grant it to **bot tokens only** (humans keep the current rule);
     (b) keep the rule and have the server call `updateParticipant` on every state change — several API
     calls a second per agent, which LiveKit rate-limits. **Recommend (a):** the bot is our own server
     code, and the current rule exists to stop *browsers* rewriting their identity.
4. **Turn state pushed, not polled (F22).** The bot already holds its room's turn state; it publishes a
   compact snapshot as an attribute (`mj.turn`) whenever it changes. The browser reads the attribute and
   stops polling. Keep `GetLiveKitRoomTurnState` for one release for non-room callers. Fixes the
   multi-instance `null` and removes one GraphQL request per second per viewer.
5. **Generic webhook route (F16, F21).** Move the webhook out of `LiveKitSipExtension` into `@memberjunction/livekit-room-server` / `@memberjunction/server`: mount one route exclusively via `ApiRoute('/livekit/webhook')` (`check:api-root` compliant — never `app.use('/x')`) whenever LiveKit is configured, signature checked with `WebhookReceiver`, answer 200 immediately, then dispatch idempotently to registered handlers. SIP becomes one handler. Handlers must be **idempotent**, because LiveKit retries and any MJAPI instance may receive any event. Add Redis, Egress, and a `webhook:` block to `docker/livekit/{docker-compose.yml,livekit.yaml}` plus a setup note for LiveKit Cloud.
6. **Register recordings when they are actually done (F17).** On `egress_ended`, look up the room's
   Conversation by `EgressID` and call `RegisterMeetingRecordingFile` if it has not run. Keep the
   stop-time attempt for deployments without webhooks, and make registration idempotent on `EgressID`.
   Handle `egress_ended` with a failed status by recording the error on the Conversation (no file row).
7. **Meeting Controls mute (F4).** Replace the `__mj_mute:` text with a server call to
   `RoomServiceClient.mutePublishedTrack` on the participant's microphone track. The bot runs in MJAPI,
   so it can call the server SDK directly — no data message. Authorization: decide in the PR which agents
   may mute (suggested: only one started by the meeting's host or organizer); for any other agent the tool
   is not advertised.
8. **Hand-raise (F5).** A raise-hand control in `ng-livekit-room` (gated by an `@Input`, like every
   control there) calls a GraphQL mutation that sets `mj.handRaised` on the caller through
   `updateParticipant` (humans cannot set their own attributes — see D1). The bot watches attribute
   changes and calls `IngestHandRaise`. Raised hands show in the participant list for everyone, including
   late joiners.
9. **Stop an agent from any instance (F23).** `StopLiveKitAgentRoomSession` on a non-owning instance calls
   `RoomServiceClient.removeParticipant(room, agentIdentity)`. The owning instance's bot sees a
   disconnect whose reason says it was removed (rtc-node passes a `DisconnectReason`; confirm the value in
   5.0.2) and closes its session immediately (today a disconnect
   waits for the 15 s empty-room grace). Room authorization runs **before** removal on every instance —
   today it is skipped when the bridge is not local (`RealtimeBridgeResolver.ts:487-495`), which must be
   fixed in the same change.
10. **One agent per inbound call (F24).** Replace the per-process `claimRoom` set with a cluster-wide
    claim. Reuse the compare-and-set pattern of `handoff-offer-registry.ts` rather than inventing one.
    Reproduce the double-start in a test with two simulated instances first.
11. **Transcript hygiene (F12).** Honour `ReplacesPrevious` (update the last row instead of adding one),
    never persist `IsThought`, persist `narration` with its kind. Small, separate PR.

### 5.2 Phase 2 — live captions

**What the user sees:** a captions toggle in the room (preference stored with `UserInfoEngine`, never
`localStorage`); captions under the speaker tile and in an optional transcript side panel; recordings
that can be played with captions.

1. **Agent speech — exact.** Each agent publishes its own speech on `lk.transcription` as LiveKit agents
   do: one text stream per segment, written as deltas, closed on the final, with attributes
   `lk.segment_id` (a new id per turn), `lk.transcribed_track_id` (the agent's audio track SID) and
   `lk.transcription_final`. Providers that send only finals (ElevenLabs) send one `sendText`.
   `ReplacesPrevious` (Grok) starts a new stream with the same segment id, so clients replace the text.
   Thoughts are never published. Hook: the partial branch in `AIBridgeEngine.wireTurnTaking`, through a
   new `PublishTranscription` method on the bridge (`ai-bridge-livekit` implements it; other bridges
   ignore it). **(needs 5.0.2)**
2. **Human speech — best effort.** The model transcribes all humans as one `user` stream, so the speaker
   is only known by the existing "most recent speaker" approximation (F14). Publish human captions from
   the **scribe only** (avoids one copy per agent), with `lk.transcribed_track_id` set to the
   approximated speaker's microphone track, behind a room option `CaptionHumanSpeech` that defaults to
   **on in rooms with one human, off otherwise** until 5.2.5 lands.
3. **Browser.** `LiveKitRoomController` exposes `Captions$`: it groups `lk.transcription` streams by
   segment, keeps the latest text per segment, and maps the track to a participant. `ng-livekit-room`
   renders it behind `ShowCaptions`. Reuse the caption presentation from `conversations`
   (`realtime-session-state.ts`) rather than writing a second one; if it cannot be reused as is, move it
   down a layer so both use it (see the UI layering guide).
4. **Timing, persistence and recordings (F13).** Fill `UtteranceStartMs`/`UtteranceEndMs` on room
   transcript rows (the columns exist; 1:1 sessions already use them) and store the speaker's MJ user ID
   when the identity is `user-<id>` (F14) — add a `ParseParticipantIdentity` helper next to the minting
   code. On `egress_ended` (5.1.6), build a WebVTT file from the rows, offset by the egress start time, and
   store it in the same storage as the recording. **Decision needed (D2):** how the VTT file is linked to
   the Conversation — a new `CaptionsFileID` column (migration, `minor` changeset) or the existing
   attachment mechanism. Recommend the attachment mechanism if it carries a type label; otherwise the
   column.
5. **Accurate per-speaker captions and agent-less rooms (F14, F15).** Optional, larger: a room scribe that
   subscribes to each human's track and runs `BaseSpeechToText` per participant. Gives true attribution
   and transcripts for rooms with no agent. Costs one STT stream per speaking human, so it is off by
   default and enabled per app or meeting. Only start after 5.2.1–5.2.4 have been used and someone asks.

### 5.3 Phase 3 — RPC and client tools in rooms (F7)

**What the user sees:** in a Meet room, "agent, open that record" or "agent, add this to the whiteboard"
works the way it does in 1:1 voice.

1. **Transport.** A small `RoomCall` helper over the 5.0.3 seams that does request/response between the
   bot and one browser: method name from the registry, JSON payload, explicit timeout, typed errors. If a
   payload is over 15 KiB (§3.5), the helper sends it as a text stream and passes its ID in the RPC
   instead — callers never see the limit. **(needs 5.0.2)**
2. **Declaring tools.** When a browser with client tools joins, it sends its tool declarations to each
   agent as a text stream (`mj.tools.declare`) — not an RPC, because the existing limits allow 64 tools and
   256,000 characters (`REALTIME_CO_AGENTS_GUIDE.md`), far over 15 KiB. The agent adds them to its tool
   list, namespaced by participant. When the participant leaves, its tools are removed.
3. **Calling tools.** The model's tool call becomes `RoomCall` → `mj.tool.invoke` on the owning
   participant's browser, which runs it through the same `ExecuteClientTool` path 1:1 sessions use. The
   timeout comes from the tool declaration (default 10 s; tools that open a confirmation dialog declare
   more).
4. **Security — the important part.** In a room, **the agent's audience is everyone in the room.** A
   client tool runs with *its* user's permissions, and the model may speak the result aloud. A tool in
   Alice's browser that reads Alice's data could therefore disclose it to Bob, which breaks the
   field-security principal rule ([`../../guides/FIELD_LEVEL_SECURITY_GUIDE.md`](../../guides/FIELD_LEVEL_SECURITY_GUIDE.md)). So:
   - Phase 3a: client tools are enabled **only while the room has exactly one human** (and the agent
     withdraws them when a second human joins, telling the user why).
   - Phase 3b, only after design review: a tool can be declared `RoomSafe` (acts on shared state such as
     the whiteboard, or returns nothing private). Only room-safe tools are offered in multi-human rooms.
   - Tool results are treated as untrusted input to the model, as in 1:1.
5. **What this does not replace.** The `CLIENT_TOOL_REQUEST` PubSub path for *async* agents
   (`ClientToolRequestManager`) is outside rooms and stays as it is.

### 5.4 Phase 4 — streams for chat, whiteboard and images

1. **Chat on text streams.** Chat moves from `publishData` on `lk-chat` to a text stream on `mj.chat`
   (or LiveKit components' `lk.chat` topic, if 5.0.2 confirms that convention and we want those
   components to interoperate — **decision D3**). Removes the size limit and lets the agent's chat replies
   stream. The browser listens on both the old and new topic for one release.
2. **Whiteboard (F8).** Send each snapshot as a text stream on `mj.whiteboard`, removing the size cliff
   without changing the sync model. Also send the current board to a participant when they join (today a
   late joiner waits for the next change).
3. **Images and files (F9).**
   - **Show the agent something:** a participant drops an image or screenshot into chat; it travels as a
     byte stream; the agent passes it to the model's vision input (same path as agent vision today) if the
     model supports images. Size cap configurable in `mj.config.cjs`.
   - **Share a file with people:** byte streams are ephemeral — late joiners never get them. Files that
     should outlive the meeting go through MJ Storage and are linked to the meeting Conversation, and chat
     carries a link. Byte streams are used only for "look at this now".

### 5.5 Phase 5 — apps on top of rooms

1. **Contact Center recording (F19).** Start egress when an interaction is recorded. Calls are
   audio-only, so use room-composite **audio-only** egress (much cheaper than video); register on
   `egress_ended` like meetings. The disclosure step already exists and fails closed. Policy and consent
   follow `livekit-recording-governance.md`.
2. **Supervisor listen / whisper / barge (F20).**
   - *Listen:* mint the supervisor a subscribe-only, hidden token.
   - *Whisper:* the supervisor publishes audio; the server turns off the caller's subscription to it with
     `updateSubscriptions`, so only the agent (human or AI) hears it.
   - *Barge:* turn the caller's subscription on.
   - Needs a check that `updateSubscriptions` works on SIP participants **(verify)**, and authorization
     through the Contact Center's supervisor role. Work lands in `bizapps-contact-center` on these MJ
     primitives.
3. **Per-participant / track egress (F18).** Already planned in `livekit-recording-governance.md` §5.
   Build it there, after the policy service, not here. Its first use is better transcripts (5.2.5).

### 5.6 Evaluated and not adopted now

| Feature | Decision | Why | Revisit when |
|---|---|---|---|
| **LiveKit Agents framework** | No | MJ's agent engine works across Zoom, Teams, phone and LiveKit through one bridge interface; adopting LiveKit's framework would fork the agent layer for one platform | Never as a replacement; borrow conventions only |
| **Agent dispatch** (`AgentDispatchClient`, token `roomConfig.agents`) | Not now | Dispatch hands a job to a registered *worker process*; MJ's bot runs inside MJAPI. Using it means a separate long-lived "room worker" service — a deployment change. Phase 1 items 4, 9 and 10 fix the multi-instance problems without it | If bots must survive MJAPI restarts, or room load needs its own scaling |
| **LiveKit turn detector** | No | Part of the Agents framework; MJ relies on provider VAD. The open 3+ agent problem is agents hearing each other, which a turn detector does not solve | If provider VAD proves the bottleneck in measurements |
| **Ingress** (RTMP / WHIP / URL into a room) | Not now | Real uses exist (an agent watching a webinar feed, playing a video to the room) but none is requested, and it needs an ingress service in self-hosted setups | A product asks for it; then a short design |

---

## 6. Cross-cutting

### 6.1 Testing
- Unit tests use the fake SDKs; every new seam method gets fake support in the same PR.
- 5.0.2's spike becomes a live test that runs against the dev LiveKit server (skipped when
  `LIVEKIT_URL` is unset), covering bot ↔ browser RPC, streams and attributes, in-process **and** worker
  mode.
- The multi-instance fixes (5.1.4, 5.1.9, 5.1.10) are tested with two MJAPI instances against one LiveKit
  server, following the existing live-test runbooks in `plans/complete/realtime/`.
- Browser features are proven in Explorer with Playwright, as the UI guides require.

### 6.2 Observability
Room telemetry (`room-telemetry.ts`) gains counters per topic and RPC method: sent, received, failed,
timed out, payload size. Verbose-only logging (`MJ_VERBOSE`) for message contents.

### 6.3 E2EE
In an E2EE room the bot has no key. Until it does, the room UI must say the agent cannot hear and
captions/recording are unavailable, and the server must refuse to start an agent or egress for a room
marked E2EE rather than fail silently. Giving the bot the key is a separate security design and is out of
scope.

### 6.4 Schema, metadata, and master program mapping
Nothing in core protocol fixes (Phases 0-A..0-C) requires a schema migration aside from `LiveKitRoomRegistry` (`P0-D`) and recording/captions linkage (`CaptionsFileID` or `MeetingRecordingSegment`). Dual-DB migrations (`migrations/v6/` + `pg-migrate-v2` `migrations-pg/v6/`) and declarative JSON metadata under `metadata/` ship cleanly with `minor` changesets; pure code PRs ship with `patch`.

**Master Roadmap Alignment ([`mj-meet-zoom-parity-plan.md`](mj-meet-zoom-parity-plan.md)):**
- §5.0 + §5.1 here map to **Phase 0 (`P0-A`–`P0-D`)** — Tier 1 Prerequisite.
- §5.2 (`lk.transcription` captions & VTT) maps to **Slices `P2-D` & `P4-B`** (with human-only room STT addressed via [`mj-meet-zoom-parity-plan.md` Open Decision D6](mj-meet-zoom-parity-plan.md#6-explicit-open-decisions--architectural-tradeoffs)).
- §5.4 (`mj.chat`, `mj.whiteboard`, `mj.vision.attachment` streams) feeds **Slices `P2-C` & `P2-D`**.
- §5.3 (`RoomCall` client tools) & §5.5 (Contact Center audio egress & supervisor barge) map to **Tier 2 Slice `P5-D`**.

### 6.5 Compatibility
`ng-livekit-room` is documented as usable in any Angular app, so third parties may depend on the `lk-*`
topics. For one release the browser accepts both old and new topics and the bot sends only the new ones;
the old handlers are then removed with a changeset that says so.

---

## 7. Order of work

| PR | Contents | Depends on |
|---|---|---|
| 1 | 5.0.1 floors, 5.0.2 spike results recorded here | — |
| 2 | 5.0.3 seams (incl. worker IPC), 5.0.4 registry, fakes | 1 |
| 3 | 5.1.1–5.1.2 bot messaging + chat | 2 |
| 4 | 5.1.3–5.1.4 agent state + turn state attributes (after D1) | 2 |
| 5 | 5.0.5 / 5.1.5–5.1.6 webhook route + recording registration | — |
| 6 | 5.1.7–5.1.8 mute + hand-raise | 2, 4 |
| 7 | 5.1.9–5.1.10 multi-instance stop + call claim | 5 |
| 8 | 5.1.11 transcript hygiene | — |
| 9 | 5.2.1–5.2.3 captions (agent, then best-effort human) + UI | 2, 8 |
| 10 | 5.2.4 timing, user IDs, VTT (after D2) | 5, 9 |
| 11 | 5.3 client tools in rooms (3a) | 2, 3 |
| 12 | 5.4 chat/whiteboard streams, images to agent (after D3) | 3 |
| 13 | 5.5.1–5.5.2 Contact Center recording + supervisor (MJ primitives here, app work in its repo) | 5 |

PRs 5 and 8 have no dependency and can start at once. Everything is additive within the 6.x line.

---

## 8. Decisions needed

- **D1** — let bot tokens set their own attributes (recommended), or keep the rule and pay a server call
  per agent state change?
- **D2** — link the captions VTT with a new column or the existing attachment mechanism?
- **D3** — our own `mj.chat` topic, or LiveKit components' `lk.chat` for interoperability?
- **D4** — is 5.2.5 (per-participant speech-to-text, transcripts without an agent) wanted? It is the one
  item with a running cost.
- **D5** — does the Contact Center want supervisor listen/whisper/barge now (5.5.2)?

## 9. Verify before building
- rtc-node 0.13.29: RPC (and its payload limit), text/byte streams, `setAttributes`, interop with
  `livekit-client` 2.19.2 (5.0.2).
- `egress_ended` carries the file location for every sink MJ supports (S3, GCS, Azure, LiveKit Cloud).
- `updateSubscriptions` on SIP participants (5.5.2).
- The `DisconnectReason` value rtc-node reports when the server removes the bot (5.1.9).
- LiveKit's `lk.chat` convention and how LiveKit components replace text for a reused segment id
  (5.2.1, D3).
- F12, F17, F22 and F24 reproduce in tests before their fixes are written.
