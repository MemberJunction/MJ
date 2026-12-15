import type { BridgeConfiguration } from '@memberjunction/ai-bridge-base';

/**
 * The injectable **LiveKit room SDK seam** — the minimal set of operations
 * {@link import('./livekit-bridge').LiveKitBridge} needs from LiveKit, declared as an interface so the
 * driver builds and unit-tests against an in-memory fake with **no network and no real LiveKit SDK**.
 *
 * ## LiveKit is the MJ-NATIVE room (self-hosted), not a 3rd-party platform
 * Every OTHER bridge in this program connects **out** to a meeting hosted by someone else (Zoom,
 * Teams, Meet, Webex, Slack, Discord) or to a telephony carrier (Twilio, Vonage, RingCentral). LiveKit
 * is the opposite: it is an **open-source WebRTC SFU that MJ runs itself** — the "MJ-native room"
 * (`/plans/realtime/realtime-bridges-architecture.md` §4c). The architecture deliberately treats a Zoom
 * meeting, a Teams meeting, and an MJ-native LiveKit room **identically** — all are multi-party media
 * transports — so LiveKit is "*another bridge, not a special build*." The only practical differences:
 * - **We own the room.** No marketplace review, no per-platform bot-admission quirks; MJ mints the
 *   access token and the room exists because MJ stood up the SFU. An MJ-native multi-party experience
 *   (e.g. embedded in Explorer) is just *this* bridge.
 * - **`connect(roomUrl, token)`** takes a LiveKit room URL + a signed access token (minted upstream by
 *   MJ's credential/token layer — never inline secrets), rather than a join URL we were handed.
 *
 * ## Production binding (TODO at deployment)
 * In production this interface is bound to **`livekit-server-sdk`** (token minting / room admin) plus a
 * **room client** (the Node WebRTC participant — e.g. `@livekit/rtc-node`) so the bot can publish/
 * subscribe media. The named operations map to the SDK as follows:
 * - {@link connect} / {@link disconnect} → the room client `connect()` / `disconnect()` lifecycle.
 * - {@link publishAudioFrame} → publishing PCM on the bot's audio track (the agent's voice).
 * - {@link onAudioTrack} → subscribing each remote participant's audio track; LiveKit delivers tracks
 *   **per participant**, which is the native source of speaker labels for diarization (no extra mixer).
 * - {@link publishAvatarMedia} → publishing the agent's live avatar: its face on the bot's camera track and its voice
 *   on the audio track. That is the bot's only video out: it publishes no raw camera frames and no screen share.
 * - {@link onParticipantJoin} / {@link onParticipantLeave} / {@link getParticipants} → the room's
 *   `ParticipantConnected` / `ParticipantDisconnected` events + the participant list.
 * - {@link sendDataMessage} → the LiveKit **data channel** (reliable data publish) — used for chat.
 * - {@link onDisconnected} → the room `Disconnected` event (the SFU closed / the bot was removed).
 *
 * ## Echo / self-audio
 * A LiveKit SFU **never delivers a participant its own published track back** — the bot does not hear
 * its own voice, so no echo gate is needed here (documented in {@link onAudioTrack}). The bridge still
 * flags its own track via {@link LiveKitParticipant.IsLocal} defensively.
 *
 * Binding the real SDK is a thin adapter that implements this interface; the driver and its tests do
 * not change. **None of the SDK types leak into this package.**
 *
 * See `/plans/realtime/realtime-bridges-architecture.md` §4c and `/guides/REALTIME_BRIDGES_GUIDE.md`.
 */

/** The role a LiveKit participant holds, normalized to the bridge's participant roles. */
export type LiveKitParticipantRole = 'Host' | 'CoHost' | 'Participant';

/**
 * One LiveKit room participant as the seam reports it. Platform-native and minimal — the driver maps
 * this onto `BridgeParticipantInfo` / `BridgeMeetingParticipant`.
 */
export interface LiveKitParticipant {
    /** The LiveKit participant identity (stable, application-assigned — the SID's human-facing key). */
    Identity: string;
    /** The participant's display name as LiveKit reports it (the `name` attribute), when set. */
    DisplayName?: string;
    /** The participant's room role (derived from participant metadata / permissions by the adapter). */
    Role: LiveKitParticipantRole;
    /** Whether this participant is the bridge's own bot (LiveKit's local participant). */
    IsLocal?: boolean;
}

/**
 * One frame of raw per-participant audio the seam surfaces for diarization + the agent's "hearing".
 * Because LiveKit subscribes tracks **per participant**, every inbound frame is already attributed to a
 * single speaker — diarization comes free from the SFU.
 */
export interface LiveKitAudioFrame {
    /** Raw PCM audio bytes for this frame. */
    Pcm: ArrayBuffer;
    /** The LiveKit participant identity this audio came from (the diarization speaker label). */
    ParticipantIdentity: string;
    /** The participant's display name at capture time, when known. */
    DisplayName?: string;
    /** Optional epoch-ms capture timestamp. */
    TimestampMs?: number;
}

/** Which of a participant's video sources a frame comes from: their camera or a screen they share. */
export type LiveKitVideoSourceKind = 'camera' | 'screen';

/**
 * One sampled frame of a person's camera or shared screen, from someone who lets agents see them. Already encoded for
 * the model (JPEG) and paced to the model's rate by the room client.
 */
export interface LiveKitVideoFrame {
    /** The encoded image. */
    Bytes: ArrayBuffer;
    /** The image format. */
    MimeType: 'image/jpeg';
    /** The participant whose camera or screen this is. */
    ParticipantIdentity: string;
    /** Their display name, when known. */
    DisplayName?: string;
    /** Which of their sources this is. */
    Source: LiveKitVideoSourceKind;
    /** The encoded image's width in pixels. */
    Width: number;
    /** The encoded image's height in pixels. */
    Height: number;
    /** Epoch-ms capture timestamp. */
    TimestampMs: number;
}

/**
 * A camera or screen the room client stopped reading: the person opted out, left, stopped sharing or turned it off, or
 * the client moved the agent's view to another source.
 */
export interface LiveKitVideoSourceEnd {
    /** The participant whose source it was. */
    ParticipantIdentity: string;
    /** Their display name, when known. */
    DisplayName?: string;
    /** Which of their sources ended. */
    Source: LiveKitVideoSourceKind;
}

/**
 * One piece of the agent's live avatar for the room client to publish: fragmented MP4 (an init segment, or `moof` +
 * `mdat` fragments) whose video becomes the bot's camera track and whose audio is the agent's voice.
 */
export interface LiveKitAvatarMediaChunk {
    /** The piece's bytes. The room client may take ownership of the buffer (transfer it to another thread). */
    Bytes: ArrayBuffer;
    /** Its MIME type, for example `'video/mp4'`. */
    MimeType: string;
}

/** Why the room client can no longer show the agent's avatar: its decoders kept failing, or the room refused the track. */
export type LiveKitAvatarFailure = 'decoder-failed' | 'publish-failed';

/** A change in what the room client shows of the agent's avatar. */
export interface LiveKitAvatarStatus {
    /** `'on'`: the avatar's video track is published. `'audio-only'`: the avatar was taken down; the voice goes on. */
    State: 'on' | 'audio-only';
    /** Why, when {@link State} is `'audio-only'`. */
    Reason?: LiveKitAvatarFailure;
}

/** Arguments to {@link ILiveKitRoomSdk.connect} — what the bot needs to join an MJ-native room. */
export interface LiveKitConnectArgs {
    /** The LiveKit room server URL (e.g. `wss://livekit.myorg.com`). MJ-owned, self-hosted. */
    RoomUrl: string;
    /**
     * The signed LiveKit access token authorizing the bot to join a specific room as a participant.
     * Minted upstream by MJ's token/credential layer (it encodes the room name + grants). Never inline
     * secrets — this arrives already-signed.
     */
    AccessToken: string;
    /** The display name the bot appears as in the participant list. */
    BotDisplayName: string;
}

/** The handles the seam returns after a successful {@link ILiveKitRoomSdk.connect}. */
export interface LiveKitConnectResult {
    /** The bot's own participant identity in the joined room. */
    BotIdentity: string;
    /** The LiveKit room name the bot joined (the durable external connection id). */
    RoomName: string;
}

/** Inbound data-channel message surfaced across the SDK seam. */
export interface LiveKitSdkDataMessage {
    /** Decoded UTF-8 text payload. */
    Text: string;
    /** Optional raw payload bytes. */
    Bytes?: Uint8Array;
    /** Topic under which the message was published (e.g. `'mj.chat'`, `'mj.handRaised'`, `'lk-chat'`). */
    Topic?: string;
    /** Identity of the participant that published the message, if known. */
    SenderIdentity?: string;
}

/** Inbound completed text stream surfaced across the SDK seam. */
export interface LiveKitSdkTextStreamMessage {
    /** LiveKit stream identifier. */
    StreamId: string;
    /** Stream topic (e.g. `'mj.chat'`, `'lk.transcription'`). */
    Topic: string;
    /** Full UTF-8 stream text. */
    Text: string;
    /** Identity of the participant that opened the stream, if known. */
    SenderIdentity?: string;
    /** Custom attributes attached to the stream, if any. */
    Attributes?: Readonly<Record<string, string>>;
}

/** Inbound LiveKit RPC invocation request surfaced to a registered handler. */
export interface LiveKitSdkRpcRequest {
    /** Unique RPC request identifier. */
    RequestId: string;
    /** Identity of the participant that invoked the method. */
    CallerIdentity: string;
    /** Registered RPC method name. */
    Method: string;
    /** UTF-8 string payload sent by the caller. */
    Payload: string;
    /** Caller response timeout budget in milliseconds. */
    ResponseTimeoutMs: number;
}

/** Callback invoked when a remote participant calls a registered RPC method. */
export type LiveKitSdkRpcHandler = (request: LiveKitSdkRpcRequest) => Promise<string>;

/**
 * The minimal LiveKit room SDK surface the {@link import('./livekit-bridge').LiveKitBridge} depends on.
 * Production binds this to `livekit-server-sdk` + a room client; tests inject a `FakeLiveKitRoomSdk`.
 */
export interface ILiveKitRoomSdk {
    /**
     * Connects to the MJ-native LiveKit room as a bot participant and brings the bot online. Returns
     * the bot's identity + the room name.
     *
     * @param args Connect parameters (room URL, signed access token, bot name).
     * @returns The bot identity + room handles.
     */
    connect(args: LiveKitConnectArgs): Promise<LiveKitConnectResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /** Disconnects from the room and releases SDK resources. */
    disconnect(): Promise<void>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Publishes one raw PCM audio frame on the bot's audio track (the agent's voice into the room).
     *
     * @param pcm The PCM audio bytes to publish.
     */
    publishAudioFrame(pcm: ArrayBuffer): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Flushes all pending/queued outbound audio (the agent's voice). Called on barge-in so the agent
     * stops talking immediately instead of draining already-buffered audio after the model is cut off.
     */
    flushOutboundAudio(): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Subscribes inbound per-participant audio frames (what the agent hears, carrying the speaker
     * identity for diarization). "Latest handler wins." The SFU never echoes the bot's own published
     * audio back, so frames here are always from OTHER participants.
     *
     * @param cb Invoked with each inbound, per-participant audio frame.
     */
    onAudioTrack(cb: (frame: LiveKitAudioFrame) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Subscribes sampled camera and screen frames from people who let agents see them (what the agent SEES). Only fires
     * when the session's configuration asked the room client to watch. Optional: an SDK without inbound video omits it.
     * "Latest handler wins."
     *
     * @param cb Invoked with each sampled frame.
     */
    onVideoTrack?(cb: (frame: LiveKitVideoFrame) => void): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Subscribes the end of a camera or screen the room client was reading. Optional, like {@link onVideoTrack}.
     * "Latest handler wins."
     *
     * @param cb Invoked with each source that ended.
     */
    onVideoSourceEnded?(cb: (source: LiveKitVideoSourceEnd) => void): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Publishes one piece of the agent's live avatar: the room client decodes it, publishes the face on the bot's camera
     * track (at its first frame) and the voice on its audio track, lip-synced. This is the bot's only video out. Optional:
     * an SDK without avatar publishing omits it, and the avatar's pieces are dropped.
     *
     * @param chunk The avatar piece.
     */
    publishAvatarMedia?(chunk: LiveKitAvatarMediaChunk): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Subscribes changes in what the room client shows of the avatar (published, or taken down with a reason). Optional,
     * like {@link publishAvatarMedia}. "Latest handler wins."
     *
     * @param cb Invoked with each change.
     */
    onAvatarStatus?(cb: (status: LiveKitAvatarStatus) => void): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Registers a callback fired when a participant connects. "Latest handler wins."
     *
     * @param cb Invoked with the participant who joined.
     */
    onParticipantJoin(cb: (participant: LiveKitParticipant) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Registers a callback fired when a participant disconnects. "Latest handler wins."
     *
     * @param cb Invoked with the participant identity that left.
     */
    onParticipantLeave(cb: (participantIdentity: string) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Returns the current participant list (including the bot).
     *
     * @returns The current participants.
     */
    getParticipants(): Promise<LiveKitParticipant[]>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Sends a text message on the LiveKit data channel (reliable publish to all participants) — the
     * room-native "chat" or control topic.
     *
     * @param text The chat/data message text.
     * @param topic Optional topic (for example `'mj.chat'`).
     */
    sendDataMessage(text: string, topic?: string): Promise<void>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Publishes a text message over LiveKit's TextStream API (`sendText`). Optional for mocks/adapters.
     *
     * @param text The text body to send.
     * @param topic Optional topic identifier (for example `'mj.chat'`).
     * @param attributes Optional stream metadata attributes.
     */
    sendText?(text: string, topic?: string, attributes?: Record<string, string>): Promise<void>;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Updates the bot participant's own attributes (`lk.agent.state`, etc.). Optional for mocks/adapters.
     *
     * @param attributes Attribute key/value map to merge onto the local participant.
     */
    setAttributes?(attributes: Record<string, string>): Promise<void>;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Subscribes inbound data-channel messages (`mj.chat`, `mj.handRaised`, legacy `lk-*`). Optional.
     *
     * @param cb Invoked with each inbound data message.
     */
    onDataReceived?(cb: (message: LiveKitSdkDataMessage) => void): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Subscribes inbound completed text streams. Optional.
     *
     * @param cb Invoked with each received text stream.
     */
    onTextStream?(cb: (stream: LiveKitSdkTextStreamMessage) => void): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Registers an incoming RPC method handler on the bot's participant. Optional.
     *
     * @param method RPC method name.
     * @param handler Handler returning the string response payload.
     */
    registerRpcMethod?(method: string, handler: LiveKitSdkRpcHandler): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Unregisters a previously registered RPC method handler. Optional.
     *
     * @param method RPC method name.
     */
    unregisterRpcMethod?(method: string): void;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Invokes an RPC method on another participant in the room. Optional.
     *
     * @param destinationIdentity Target participant identity.
     * @param method Registered RPC method name.
     * @param payload UTF-8 string payload.
     * @param responseTimeoutMs Optional response timeout in milliseconds.
     */
    performRpc?(destinationIdentity: string, method: string, payload: string, responseTimeoutMs?: number): Promise<string>;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Actuates a server-backed audio mute for a participant (via `RoomServiceClient.mutePublishedTrack`).
     * Optional for minimal test fakes.
     *
     * @param participantId Identity of the participant whose published audio track should be muted.
     */
    muteParticipant?(participantId: string): Promise<void>;  // case-violation-ok-legacy-back-compat: a new member of this lower-case seam; the seam's other members are lower-case, and an interface has no runtime carrier for a stub

    /**
     * Registers a callback fired when the room disconnects the bot (SFU closed / bot removed). "Latest
     * handler wins."
     *
     * @param cb Invoked when the room has disconnected.
     */
    onDisconnected(cb: (reason?: string) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * A factory that constructs an {@link ILiveKitRoomSdk} for a session — the creation seam (mirroring
 * Zoom's `ZoomMeetingSdkFactory`). Production supplies a factory that builds the real LiveKit adapter
 * (`livekit-server-sdk` + a room client) from resolved config; tests supply one that returns a
 * `FakeLiveKitRoomSdk`.
 *
 * @param config The resolved provider/session configuration (room URL, region, credential refs already
 *   resolved upstream into a signed token).
 * @returns The LiveKit room SDK instance to drive the room with.
 */
export type LiveKitRoomSdkFactory = (config?: BridgeConfiguration) => ILiveKitRoomSdk;
