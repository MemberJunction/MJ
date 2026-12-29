/**
 * @fileoverview `LiveKitBridge` — the **MJ-native multi-party room** Realtime Bridge driver. Unlike
 * every other bridge (which connects OUT to a 3rd-party meeting/telephony platform), LiveKit is a
 * **self-hosted WebRTC SFU that MJ runs itself** — the "MJ-native room"
 * (`/plans/realtime/realtime-bridges-architecture.md` §4c). The architecture treats a Zoom meeting and
 * an MJ-native LiveKit room **identically** — both are multi-party media transports — so this is
 * "*another bridge, not a special build*."
 *
 * Implements the {@link BaseRealtimeBridge} contract against an injectable {@link ILiveKitRoomSdk} seam
 * so it builds + unit-tests with NO network and NO real LiveKit SDK (the Zoom `SetSdkFactory`
 * testability pattern).
 *
 * LiveKit capability coverage (per the §4c / §8 seed row): on-demand join, audio in+out, camera and
 * screen in, video out as the agent's live avatar only (no raw video frames, no screen share out), and
 * per-participant diarization (`SpeakerDiarization`) — the SFU delivers tracks per participant, so speaker
 * labels come free. No scheduled/invite/telephony features. Those virtual base methods keep throwing
 * `BridgeCapabilityNotSupportedError`.
 *
 * ## Echo / self-audio
 * A LiveKit SFU **never delivers a participant its own published track back**, so the bot does not hear
 * its own voice — no echo gate is required (see {@link wireInboundAudio}). This is exactly the property
 * §4c relies on for putting **multiple agents in one room**: each agent hears the *others'* mixed audio
 * natively, not its own, so two agents converse without a transcript-relay hack.
 *
 * @module @memberjunction/ai-bridge-livekit
 * @author MemberJunction.com
 */

import { RegisterClass } from '@memberjunction/global';
import { LogError, LogStatus } from '@memberjunction/core';
import { IsAgentParticipantIdentity, UnnamedVideoSourceLabel } from '@memberjunction/ai';
import {
    BaseRealtimeBridge,
    BridgeAvatarFailure,
    BridgeConnectResult,
    BridgeDisconnectReason,
    BridgeMediaFrame,
    BridgeMediaTrackKind,
    BridgeParticipantInfo,
    BridgeParticipantRole,
    BridgeVideoSourceEnd,
    RealtimeBridgeContext,
    IBridgeMeetingControlsEventSource,
} from '@memberjunction/ai-bridge-base';
import {
    ILiveKitRoomSdk,
    LiveKitRoomSdkFactory,
    LiveKitParticipant,
    LiveKitParticipantRole,
    LiveKitAudioFrame,
    LiveKitAvatarStatus,
    LiveKitConnectArgs,
    LiveKitSdkDataMessage,
    LiveKitVideoFrame,
    LiveKitVideoSourceEnd,
    LiveKitVideoSourceKind,
} from './livekit-sdk';
import { LiveKitMeetingControlsEventSource } from './livekit-meeting-controls';
import {
    IsHandRaisedTopic,
    LIVEKIT_CANONICAL_ATTRIBUTES,
    LIVEKIT_CANONICAL_TOPICS,
    type LiveKitAgentState,
} from './topic-registry';

/**
 * The `DriverClass` key {@link LiveKitBridge} registers under. A `MJ: AI Bridge Providers` row with
 * `DriverClass = 'LiveKitBridge'` resolves to this driver via the `ClassFactory`.
 */
export const LIVEKIT_BRIDGE_DRIVER_CLASS = 'LiveKitBridge';

/**
 * Maps a LiveKit participant role to the bridge's {@link BridgeParticipantRole}. The bot (`IsLocal`) is
 * surfaced as `'Agent'`.
 */
function mapParticipantRole(role: LiveKitParticipantRole, isLocal: boolean | undefined): BridgeParticipantRole {
    if (isLocal) {
        return 'Agent';
    }
    switch (role) {
        case 'Host':
            return 'Host';
        case 'CoHost':
            return 'CoHost';
        default:
            return 'Participant';
    }
}

/**
 * Maps a LiveKit participant onto the bridge's {@link BridgeParticipantInfo}. A bridge knows only its OWN bot, through
 * `IsLocal`; OTHER agents in a multi-agent room are REMOTE participants, recognized by the identity the room coordinator
 * gives every bot (`IsAgentParticipantIdentity` in `@memberjunction/ai`). Without it every other agent reads as a
 * human, breaking turn-taking's agent exclusion (an agent treats another agent's speech as being addressed) AND the
 * "are any humans still present?" occupancy check the engine uses to auto-leave an empty room.
 */
function toBridgeParticipant(p: LiveKitParticipant): BridgeParticipantInfo {
    return {
        ExternalId: p.Identity,
        DisplayName: p.DisplayName,
        Role: mapParticipantRole(p.Role, p.IsLocal),
        // The local bot OR any remote agent bot (by identity convention) counts as an agent, not a human.
        IsAgent: p.IsLocal === true || IsAgentParticipantIdentity(p.Identity),
    };
}

/** The bridge track a participant's video source arrives on: a camera is `video-in`, a shared screen `screen-in`. */
export function VideoTrackOf(source: LiveKitVideoSourceKind): Extract<BridgeMediaTrackKind, 'video-in' | 'screen-in'> {
    return source === 'screen' ? 'screen-in' : 'video-in';
}

/**
 * The stable key of one participant's video source (`participant:<identity>:camera|screen`): the same while they keep
 * sharing, so the host can tell sources apart and notice a switch.
 */
export function VideoSourceIdOf(participantIdentity: string, source: LiveKitVideoSourceKind): string {
    return `participant:${participantIdentity}:${source}`;
}

/**
 * Whether an outbound `video-out` frame is a piece of an agent's live avatar (fragmented MP4, published by the room
 * client as a camera track with the voice) rather than a raw video frame.
 */
export function IsAvatarMediaFrame(frame: BridgeMediaFrame): boolean {
    return /^video\/mp4\b/i.test(frame.MimeType?.trim() ?? '');
}

/** The outbound tracks a frame can arrive on that the room has no publisher for (beyond an avatar on `video-out`). */
type UnpublishedOutboundTrack = Extract<BridgeMediaTrackKind, 'video-out' | 'screen-out'>;

/**
 * The name the model is given for a video source: "Ada's camera", "Ada's screen". A source whose person has no display
 * name gets the name for an unnamed source in `@memberjunction/ai` ("a participant's camera";
 * {@link UnnamedVideoSourceLabel}), the one the bridge engine gives a source its driver didn't name.
 */
export function VideoSourceLabelOf(displayName: string | undefined, source: LiveKitVideoSourceKind): string {
    const name = displayName?.trim();
    return name ? `${name}'s ${source}` : UnnamedVideoSourceLabel(source);
}

/**
 * Realtime Bridge driver for the **MJ-native LiveKit room**.
 *
 * Construct the driver with the default constructor (the engine's `ClassFactory` path) — it lazily
 * builds the LiveKit room SDK from the {@link sdkFactory} at {@link Connect} time. Tests inject a
 * `FakeLiveKitRoomSdk` by overriding the factory via {@link SetSdkFactory} (the creation seam) before
 * connecting.
 *
 * Registered via `@RegisterClass(BaseRealtimeBridge, 'LiveKitBridge')`.
 */
@RegisterClass(BaseRealtimeBridge, LIVEKIT_BRIDGE_DRIVER_CLASS)
export class LiveKitBridge extends BaseRealtimeBridge {
    /** The live LiveKit SDK seam for this session, created at {@link Connect}. */
    private sdk: ILiveKitRoomSdk | null = null;

    /** The bot's own participant identity in the joined room (set at {@link Connect}). */
    private botIdentity: string | null = null;

    /** The inbound-media handler registered via {@link OnMedia}; raw audio frames are forwarded to it. */
    private mediaHandler?: (frame: BridgeMediaFrame) => void;

    /** The roster-change handler registered via {@link OnParticipantChange}. */
    private participantHandler?: (participants: BridgeParticipantInfo[]) => void;

    /** The handler registered via {@link OnVideoSourceEnded}. */
    private videoSourceEndedHandler?: (source: BridgeVideoSourceEnd) => void;

    /** The handler registered via {@link OnAvatarUnavailable}. */
    private avatarUnavailableHandler?: (reason: BridgeAvatarFailure) => void;

    /** The Meeting Controls event source for this session (only when diarization is supported). */
    private meetingControls: LiveKitMeetingControlsEventSource | null = null;

    /** The outbound tracks whose dropped frames this session has already logged (one line per track per session). */
    private readonly loggedDrops = new Set<UnpublishedOutboundTrack>();

    /**
     * The SDK creation seam. Defaults to a factory that throws an explicit "bind the real LiveKit SDK"
     * error, since this package ships WITHOUT the real SDK adapter (a deployment concern). Production
     * sets a real factory via {@link SetSdkFactory}; tests inject a `FakeLiveKitRoomSdk`.
     */
    private sdkFactory: LiveKitRoomSdkFactory = () => {
        throw new Error(
            'LiveKitBridge has no LiveKit room SDK bound. Call LiveKitBridge.SetSdkFactory(...) with a factory ' +
                'that builds an ILiveKitRoomSdk over the real livekit-server-sdk + a room client, or inject a fake in tests.',
        );
    };

    /**
     * Sets the {@link LiveKitRoomSdkFactory} this driver uses to construct its SDK seam at connect — the
     * creation seam (mirroring Zoom's `SetSdkFactory`). Production binds the real LiveKit room SDK
     * adapter here; tests inject a `FakeLiveKitRoomSdk`.
     *
     * @param factory The factory that builds the {@link ILiveKitRoomSdk} for a session.
     */
    public SetSdkFactory(factory: LiveKitRoomSdkFactory): void {
        this.sdkFactory = factory;
    }

    // ── Abstract — every bridge MUST implement ───────────────────────────────────────

    /**
     * Awaits until the LiveKit bridge has finished connecting to the room and seeded its initial roster.
     *
     * Resolves immediately when already connected and ready; waits asynchronously while {@link Connect} is
     * in flight; rejects cleanly if `timeoutMs` expires, if `signal` (`AbortSignal`) cancels the wait, or
     * if the bridge disconnects or fails before becoming ready. Timers and `AbortSignal` listeners are always
     * cleaned up on settlement.
     *
     * @param timeoutMs Optional maximum wait duration in milliseconds.
     * @param signal Optional {@link AbortSignal} to cancel waiting early.
     * @returns A promise that resolves once the LiveKit room bridge is ready.
     */
    public override WaitForReady(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        return super.WaitForReady(timeoutMs, signal);
    }

    /**
     * Connects to the MJ-native LiveKit room and brings the bot online. Captures the capability context,
     * builds the SDK from the {@link sdkFactory}, wires the inbound per-participant audio path and
     * room-disconnected callback, connects, and (when the provider diarizes) constructs + seeds the
     * Meeting Controls event source.
     *
     * @param ctx The bridge context (features, provider name, the room URL as `Address`, config carrying
     *   the signed access token).
     * @returns The bot identity + room (external connection) identifiers, persisted by the engine.
     */
    public async Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult> {
        const generation = this.beginConnectAttempt();
        try {
            this.applyContext(ctx);
            this.RequireFeature('AudioIn'); // a LiveKit room bridge requires bidirectional audio at minimum
            this.RequireFeature('AudioOut');
            this.loggedDrops.clear();

            // The provider's directional video flags travel with the session configuration, so the room client reads only
            // the kinds of video this provider allows in.
            const sdk = this.sdkFactory({
                ...ctx.Configuration,
                VideoIn: this.features.VideoIn === true,
                ScreenIn: this.features.ScreenIn === true,
            });
            this.sdk = sdk;
            this.wireInboundAudio(sdk);
            this.wireInboundVideo(sdk);
            sdk.onAvatarStatus?.((status) => this.handleAvatarStatus(status));
            sdk.onDisconnected((reason) => this.handleRoomDisconnected(reason));

            // Roster diarization is native to LiveKit (per-participant tracks); only stand up the Meeting
            // Controls source when the provider advertises it (the engine also gates on this flag).
            if (this.features.SpeakerDiarization === true) {
                this.meetingControls = new LiveKitMeetingControlsEventSource(sdk);
            }
            // The driver owns the single SDK subscription set and fans out to BOTH its own roster handler
            // and the Meeting Controls source (the SDK seam is latest-handler-wins, so there is one owner).
            this.wireRoster(sdk);
            this.wireDataChannel(sdk);

            const result = await sdk.connect(this.buildConnectArgs(ctx));
            if (this.sdk !== sdk || !this.isCurrentConnectAttempt(generation)) {
                throw new Error('LiveKitBridge connection attempt was superseded by disconnect');
            }
            this.botIdentity = result.BotIdentity;
            await this.SetAgentState('initializing');

            // Seed the initial roster now that the bot has joined.
            await this.refreshRoster(sdk);
            if (this.sdk !== sdk || !this.isCurrentConnectAttempt(generation)) {
                throw new Error('LiveKitBridge connection attempt was superseded by disconnect');
            }
            await this.SetAgentState('listening');
            if (this.sdk !== sdk || !this.completeConnectAttempt(generation)) {
                throw new Error('LiveKitBridge connection attempt was superseded by disconnect');
            }

            return { BotParticipantId: result.BotIdentity, ExternalConnectionId: result.RoomName };
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            this.endConnectAttempt(error, generation);
            throw err;
        }
    }

    /**
     * Disconnects from the LiveKit room and releases all SDK resources. Tolerant of teardown errors.
     *
     * @param _reason Why the disconnect happened (LiveKit teardown is uniform; the bot simply leaves).
     */
    public async Disconnect(_reason: BridgeDisconnectReason): Promise<void> {
        this.endConnectAttempt(
            this.IsReady ? 'LiveKitBridge disconnected' : 'LiveKitBridge disconnected before becoming ready',
        );
        const sdk = this.sdk;
        this.sdk = null;
        this.botIdentity = null;
        this.meetingControls = null;
        this.mediaHandler = undefined;
        this.participantHandler = undefined;
        this.videoSourceEndedHandler = undefined;
        this.avatarUnavailableHandler = undefined;
        if (sdk) {
            try {
                await sdk.disconnect();
            } catch (err) {
                LogError(`[LiveKitBridge] disconnect() failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    }

    /** Flushes the agent's queued outbound voice on barge-in (the user interrupted the agent). */
    public override FlushOutboundMedia(): void {
        this.sdk?.flushOutboundAudio();
    }

    /**
     * Sends an outbound media frame into the room: the agent's voice on `audio-out`, and on `video-out` the pieces of its
     * live avatar (fragmented MP4), which the room client decodes and publishes with the voice. The avatar is the bot's
     * only video: the room has no publisher for a raw video frame or a `screen-out` frame, so each is dropped, with one log
     * line per track per session when the provider allows that track. Video and screen are gated by the directional
     * capability flags (`VideoOut`, `ScreenOut`).
     *
     * @param track The outbound track the frame targets.
     * @param frame The media frame to send.
     */
    public SendMedia(track: BridgeMediaTrackKind, frame: BridgeMediaFrame): void {
        if (!this.sdk) {
            return; // not connected — drop
        }
        const bytes = this.framePcm(frame);
        if (!bytes) {
            return;
        }
        switch (track) {
            case 'audio-out':
                this.sdk.publishAudioFrame(bytes);
                break;
            case 'video-out':
                this.sendVideoOut(this.sdk, frame, bytes);
                break;
            case 'screen-out':
                if (this.features.ScreenOut === true) {
                    this.logDroppedOnce('screen-out', 'a screen-share frame');
                }
                break;
            default:
                // An inbound track was passed to SendMedia — ignore (defensive).
                break;
        }
    }

    /**
     * Publishes a piece of the agent's avatar when the provider allows video out. Any other video frame has no publisher
     * in the room: it is dropped, and the first one is logged.
     */
    private sendVideoOut(sdk: ILiveKitRoomSdk, frame: BridgeMediaFrame, bytes: ArrayBuffer): void {
        if (this.features.VideoOut !== true) {
            return;
        }
        if (IsAvatarMediaFrame(frame)) {
            // An agent's live avatar: the room client decodes it and publishes the face and the voice together.
            sdk.publishAvatarMedia?.({ Bytes: bytes, MimeType: frame.MimeType ?? 'video/mp4' });
            return;
        }
        this.logDroppedOnce('video-out', `a video frame that is not an avatar's MP4 (type ${frame.MimeType?.trim() || 'none'})`);
    }

    /** Logs a dropped outbound frame once per track per session; later drops on that track are silent. */
    private logDroppedOnce(track: UnpublishedOutboundTrack, what: string): void {
        if (this.loggedDrops.has(track)) {
            return;
        }
        this.loggedDrops.add(track);
        LogStatus(
            `[LiveKitBridge] Dropped ${what} on ${track}: the room publishes only the agent's avatar. ` +
                `Later ${track} frames in this session are dropped without a log line.`,
        );
    }

    /**
     * Registers the inbound-media handler. The driver forwards each raw per-participant audio frame
     * (with its speaker identity) to this handler; the engine routes it to `IRealtimeSession.SendInput`.
     *
     * @param handler Invoked with each inbound media frame.
     */
    public OnMedia(handler: (frame: BridgeMediaFrame) => void): void {
        this.mediaHandler = handler;
    }

    /**
     * Registers the handler for a camera or screen the room client stopped reading (the person opted out, left, stopped
     * sharing or turned it off, or the client moved the agent's view to another source), so the engine can tell the model.
     *
     * @param handler Invoked with each source that ended.
     */
    public override OnVideoSourceEnded(handler: (source: BridgeVideoSourceEnd) => void): void {
        this.videoSourceEndedHandler = handler;
    }

    /**
     * Registers the handler for an avatar the room client took down (its decoders kept failing, or the room refused the
     * camera track), so the engine can replace the model session with an audio-only one.
     *
     * @param handler Invoked with why the avatar can no longer be shown.
     */
    public override OnAvatarUnavailable(handler: (reason: BridgeAvatarFailure) => void): void {
        this.avatarUnavailableHandler = handler;
    }

    // ── Capability-gated virtuals LiveKit supports (gated by SupportedFeatures) ───────

    /**
     * Returns the current LiveKit participant roster (gated by `SpeakerDiarization`). Re-asserts the
     * flag (defense-in-depth) so even an engine-bypassing caller cannot pull a roster a disabled
     * provider forbids.
     *
     * @returns The current participants.
     * @throws {BridgeCapabilityNotSupportedError} when diarization is not enabled for the provider.
     */
    public override async GetParticipants(): Promise<BridgeParticipantInfo[]> {
        this.RequireFeature('SpeakerDiarization');
        if (!this.sdk) {
            return [];
        }
        const participants = await this.sdk.getParticipants();
        return participants.map(toBridgeParticipant);
    }

    /**
     * Registers a roster-change handler (gated by `SpeakerDiarization`). The driver fires it from the
     * SDK's participant join/leave stream with the full current roster.
     *
     * @param handler Invoked with the updated participant list on each change.
     * @throws {BridgeCapabilityNotSupportedError} when diarization is not enabled.
     */
    public override OnParticipantChange(handler: (participants: BridgeParticipantInfo[]) => void): void {
        this.RequireFeature('SpeakerDiarization');
        this.participantHandler = handler;
    }

    /**
     * Returns the LiveKit Meeting Controls event source for this session (roster · speaking · mute), or
     * `null` when diarization is off (no roster to facilitate). The engine wires the Meeting Controls
     * channel from this.
     */
    public override GetMeetingControlsEventSource(): IBridgeMeetingControlsEventSource | null {
        return this.meetingControls;
    }

    // ── LiveKit-native surfaces (used by the channel plane / turn-taking) ────────────

    /**
     * Sends a message on the LiveKit data channel — the room-native "chat". Exposed for the channel
     * plane / turn-taking hybrid mode (the social-cost-free "raise hand"). Best-effort — a failure is
     * logged, never fatal.
     *
     * @param text The data/chat message to send.
     */
    public async SendDataMessage(text: string, topic: string = LIVEKIT_CANONICAL_TOPICS.Chat): Promise<void> {
        if (!this.sdk) {
            return;
        }
        try {
            await this.sdk.sendDataMessage(text, topic);
        } catch (err) {
            LogError(`[LiveKitBridge] sendDataMessage failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Publishes a chat turn message onto the canonical `mj.chat` LiveKit data channel. */
    public override async SendChatMessage(text: string): Promise<boolean> {
        if (!this.sdk) {
            return false;
        }
        await this.SendDataMessage(text, LIVEKIT_CANONICAL_TOPICS.Chat);
        return true;
    }

    /** Updates the bot participant's `lk.agent.state` attribute (`initializing` / `listening` / `thinking` / `speaking` / `idle`). */
    public override async SetAgentState(state: LiveKitAgentState): Promise<void> {
        if (!this.sdk?.setAttributes) {
            return;
        }
        try {
            await this.sdk.setAttributes({ [LIVEKIT_CANONICAL_ATTRIBUTES.AgentState]: state });
        } catch (err) {
            LogError(`[LiveKitBridge] setAttributes failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** The bot's participant identity in the joined room (or `null` before {@link Connect}). */
    public get BotIdentity(): string | null {
        return this.botIdentity;
    }

    // ── internals ────────────────────────────────────────────────────────────────────

    /**
     * Wires the SDK's inbound per-participant audio callback to a diarized inbound
     * {@link BridgeMediaFrame}. The SFU never echoes the bot's own audio, so no self-audio gate is
     * needed; the frame's `SpeakerLabel` is the source participant identity.
     */
    private wireInboundAudio(sdk: ILiveKitRoomSdk): void {
        sdk.onAudioTrack((frame: LiveKitAudioFrame) => {
            // Mark the speaking participant on the Meeting Controls source for who's-speaking perception.
            this.meetingControls?.NotifySpeaking([frame.ParticipantIdentity]);
            this.mediaHandler?.({
                Track: 'audio-in',
                Bytes: frame.Pcm,
                SpeakerLabel: frame.ParticipantIdentity,
                TimestampMs: frame.TimestampMs ?? Date.now(),
            });
        });
    }

    /**
     * Wires the SDK's sampled camera and screen frames (only people who let agents see them; the room client decides)
     * to inbound `video-in` / `screen-in` frames carrying the source's key and name, the image's size, and the key-frame
     * flag every JPEG gets (it decodes on its own), and its ended sources to {@link OnVideoSourceEnded}'s handler. Each
     * frame re-checks the provider's directional flag, as {@link SendMedia} does for outbound video. Optional on the SDK
     * seam: an SDK without inbound video wires nothing.
     */
    private wireInboundVideo(sdk: ILiveKitRoomSdk): void {
        sdk.onVideoTrack?.((frame: LiveKitVideoFrame) => {
            const track = VideoTrackOf(frame.Source);
            if (!this.allowsVideoIn(track)) {
                return;
            }
            this.mediaHandler?.({
                Track: track,
                Bytes: frame.Bytes,
                MimeType: frame.MimeType,
                Width: frame.Width,
                Height: frame.Height,
                KeyFrame: true,
                SourceID: VideoSourceIdOf(frame.ParticipantIdentity, frame.Source),
                SourceLabel: VideoSourceLabelOf(frame.DisplayName, frame.Source),
                TimestampMs: frame.TimestampMs,
            });
        });
        sdk.onVideoSourceEnded?.((source: LiveKitVideoSourceEnd) => {
            this.videoSourceEndedHandler?.({
                Track: VideoTrackOf(source.Source),
                SourceID: VideoSourceIdOf(source.ParticipantIdentity, source.Source),
                SourceLabel: VideoSourceLabelOf(source.DisplayName, source.Source),
            });
        });
    }

    /** Whether the provider lets this kind of video in: cameras need `VideoIn`, shared screens `ScreenIn`. */
    private allowsVideoIn(track: Extract<BridgeMediaTrackKind, 'video-in' | 'screen-in'>): boolean {
        return track === 'screen-in' ? this.features.ScreenIn === true : this.features.VideoIn === true;
    }

    /**
     * Wires the SDK's participant join/leave streams ONCE (the driver is the single owner; the SDK seam
     * is latest-handler-wins). Each roster change fans out to both the driver's own roster-change
     * handler and the Meeting Controls source.
     */
    private wireRoster(sdk: ILiveKitRoomSdk): void {
        sdk.onParticipantJoin(() => void this.refreshRoster(sdk));
        sdk.onParticipantLeave(() => void this.refreshRoster(sdk));
    }

    /** Pulls the current roster from the SDK and fans it out to both the participant handler + Meeting Controls. */
    private async refreshRoster(sdk: ILiveKitRoomSdk): Promise<void> {
        try {
            const participants = await sdk.getParticipants();
            this.participantHandler?.(participants.map(toBridgeParticipant));
            this.meetingControls?.IngestRoster(participants);
        } catch (err) {
            LogError(`[LiveKitBridge] roster refresh failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Handles a change in what the room client shows of the avatar: a take-down goes to the engine; publishing is logged. */
    private handleAvatarStatus(status: LiveKitAvatarStatus): void {
        if (status.State === 'on') {
            LogStatus("[LiveKitBridge] the agent's avatar is published in the room");
            return;
        }
        LogStatus(`[LiveKitBridge] the agent's avatar was taken down (${status.Reason ?? 'unknown'}); the agent goes on audio only`);
        if (status.Reason) {
            this.avatarUnavailableHandler?.(status.Reason);
        }
    }

    /** Handles the SDK's room-disconnected signal: update readiness and surface an empty roster so the engine sees everyone gone. */
    private handleRoomDisconnected(reason?: string): void {
        const suffix = reason ? ` (${reason})` : '';
        this.endConnectAttempt(
            this.IsReady
                ? `LiveKit room disconnected${suffix}`
                : `LiveKit room disconnected before becoming ready${suffix}`,
        );
        LogStatus(`[LiveKitBridge] room disconnected${reason ? ` (${reason})` : ''}`);
        this.participantHandler?.([]);
        this.meetingControls?.IngestRoster([]);
    }

    /** Routes inbound data-channel topics (`mj.handRaised`) to the bridge's meeting-controls surface. */
    private wireDataChannel(sdk: ILiveKitRoomSdk): void {
        sdk.onDataReceived?.((msg: LiveKitSdkDataMessage) => {
            if (!IsHandRaisedTopic(msg.Topic)) {
                return;
            }
            const parsed = parseHandRaisePayload(msg.Text, msg.SenderIdentity);
            if (!parsed) {
                return;
            }
            this.meetingControls?.IngestHandRaise(parsed.ParticipantId, parsed.Raised);
        });
    }

    /** Builds the SDK connect args from the bridge context (Address is the room URL; token from config). */
    private buildConnectArgs(ctx: RealtimeBridgeContext): LiveKitConnectArgs {
        const config = ctx.Configuration ?? {};
        return {
            RoomUrl: ctx.Address,
            AccessToken: typeof config.AccessToken === 'string' ? config.AccessToken : '',
            BotDisplayName: typeof config.BotDisplayName === 'string' ? config.BotDisplayName : `${ctx.ProviderName} Agent`,
        };
    }

    /** Returns the bytes of an outbound media frame, preferring the binary payload. */
    private framePcm(frame: BridgeMediaFrame): ArrayBuffer | undefined {
        if (frame.Bytes) {
            return frame.Bytes;
        }
        if (frame.Base64) {
            return this.decodeBase64(frame.Base64);
        }
        return undefined;
    }

    /** Decodes a base64 payload to an `ArrayBuffer` (Node `Buffer` fast path, `atob` fallback). */
    private decodeBase64(base64: string): ArrayBuffer {
        if (typeof Buffer !== 'undefined') {
            const buf = Buffer.from(base64, 'base64');
            const out = new Uint8Array(buf.byteLength);
            out.set(buf);
            return out.buffer;
        }
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }
}

/**
 * Tree-shaking-prevention loader. Modern bundlers cannot see the `@RegisterClass` dynamic registration
 * of {@link LiveKitBridge} and may eliminate it. Import and call this no-op from a static code path
 * (the package entry point does) so the `ClassFactory` can resolve `'LiveKitBridge'`.
 */
export function LoadLiveKitBridge(): void {
    // Intentionally empty — referencing the module is what prevents tree-shaking.
}

interface HandRaiseJsonPayload {
    participantId?: string;
    ParticipantId?: string;
    identity?: string;
    raised?: boolean;
    Raised?: boolean;
}

function parseHandRaisePayload(
    rawText: string,
    senderIdentity?: string,
): { ParticipantId: string; Raised: boolean } | null {
    const trimmed = rawText.trim();
    if (!trimmed) {
        return senderIdentity ? { ParticipantId: senderIdentity, Raised: true } : null;
    }
    try {
        const parsed = JSON.parse(trimmed) as HandRaiseJsonPayload;
        const idRaw = parsed.participantId ?? parsed.ParticipantId ?? parsed.identity ?? senderIdentity;
        if (typeof idRaw !== 'string' || idRaw.trim().length === 0) {
            return null;
        }
        const raisedRaw = parsed.raised ?? parsed.Raised;
        const raised = typeof raisedRaw === 'boolean' ? raisedRaw : true;
        return { ParticipantId: idRaw.trim(), Raised: raised };
    } catch {
        if (!senderIdentity) {
            return null;
        }
        return { ParticipantId: senderIdentity, Raised: trimmed.toLowerCase() !== 'false' };
    }
}
