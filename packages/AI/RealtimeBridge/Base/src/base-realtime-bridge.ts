import { MJAIBridgeProviderEntity_IBridgeProviderFeatures } from '@memberjunction/core-entities';
import { UserInfo } from '@memberjunction/core';
import { BridgeCapabilityNotSupportedError } from './capability-errors';
import { BridgeAvatarFailure, BridgeMediaFrame, BridgeMediaTrackKind, BridgeParticipantInfo, BridgeVideoSourceEnd } from './media-tracks';
import { IBridgeMeetingControlsEventSource } from './channel-plane';
import { BridgeReadinessGate, type BridgeReadinessState } from './readiness-gate';

/**
 * Closed configuration value accepted across the bridge driver boundary.
 */
export type BridgeConfigurationValue = string | number | boolean | object | null | undefined;

/**
 * Strongly-typed key/value configuration map passed from the engine to bridge drivers.
 */
export type BridgeConfiguration = Record<string, BridgeConfigurationValue>;

/**
 * Alias of {@link BridgeConfiguration} for bridge driver configuration maps.
 */
export type BridgeConfigurationRecord = BridgeConfiguration;

/**
 * Strongly-typed shape of a bridge provider's `SupportedFeatures` JSON.
 *
 * This is an **alias** of the CodeGen-generated `MJAIBridgeProviderEntity_IBridgeProviderFeatures`
 * (emitted from the `IBridgeProviderFeatures` JSONType interface bound to the
 * `MJ: AI Bridge Providers.SupportedFeatures` column). It is re-exported here under the
 * source-interface name so bridge code can refer to `IBridgeProviderFeatures` without importing the
 * verbose generated name. Per repo convention we do not re-export TYPES from other packages as a
 * dependency chain — this is a documented type alias of a generated entity shape for ergonomics,
 * and the canonical source remains `@memberjunction/core-entities`.
 */
export type IBridgeProviderFeatures = MJAIBridgeProviderEntity_IBridgeProviderFeatures;

/**
 * The set of host services a bridge driver sees while running.
 *
 * The engine (`AIBridgeEngine`, server package) constructs this and hands it to {@link
 * BaseRealtimeBridge.Connect}. It is deliberately small: a driver should depend only on what it
 * truly needs, and everything richer (the realtime session, the channel plane) is wired by the
 * engine AROUND the driver, not handed into it. This keeps drivers thin and platform-focused.
 */
export interface RealtimeBridgeContext {
    /**
     * The provider's `SupportedFeatures` — the capability flags the engine and the driver's
     * `RequireFeature` guard gate on. Sourced from the provider metadata row's typed
     * `SupportedFeaturesObject` accessor.
     */
    Features: IBridgeProviderFeatures;

    /**
     * The provider's display name (e.g. `'Zoom'`, `'Twilio'`), used in capability-error messages
     * and logging.
     */
    ProviderName: string;

    /**
     * The address the bridge connects to — a meeting join URL/ID for meeting bridges, or a phone
     * number for telephony bridges. Interpretation is driver-specific.
     */
    Address: string;

    /**
     * Opaque, provider-specific connection configuration (resolved credential references, region,
     * bot display name, …) as a parsed JSON object. Typed as {@link BridgeConfiguration} rather
     * than `any` so it stays inspectable without losing type-safety at the boundary; the driver
     * narrows the fields it understands. Never carries inline secrets — credentials resolve through
     * MJ's credential system upstream and arrive here already resolved or as references.
     */
    Configuration?: BridgeConfiguration;

    /**
     * The MJ user the bridge session runs as. Every bridge session is owned by a user and fully
     * audited; the driver uses this for any server-side operations that require a context user.
     */
    ContextUser?: UserInfo;
}

/**
 * The outcome of a {@link BaseRealtimeBridge.Connect} call.
 *
 * On success the driver returns the platform handle for its own bot participant plus the external
 * connection identifier, which the engine persists onto the `AIAgentSessionBridge` row.
 */
export interface BridgeConnectResult {
    /**
     * The platform-native identifier of the bot participant the bridge created on the endpoint
     * (Zoom participant id, call leg id, …). Persisted as `BotParticipantID`.
     */
    BotParticipantId: string;

    /**
     * The platform-native identifier of the connection itself (meeting id, call SID, …).
     * Persisted as `ExternalConnectionID`.
     */
    ExternalConnectionId: string;
}

/**
 * Why a bridge is being disconnected. A union (not an enum) mirroring the `CloseReason` values on
 * `AIAgentSessionBridge`, so the driver can react appropriately (e.g. skip a graceful-leave
 * handshake on `Error`).
 */
export type BridgeDisconnectReason = 'Explicit' | 'HostEnded' | 'Janitor' | 'Error' | 'Shutdown';

/**
 * Abstract base class for a **Realtime Bridge** driver — a pluggable media transport that connects
 * the one realtime agent engine to an external endpoint (a Zoom/Teams/Slack/Meet/Webex/Discord
 * meeting, or a Twilio/Vonage/RingCentral/VOIP phone call).
 *
 * A concrete driver (`ZoomBridge`, `TwilioBridge`, …) implements only the irreducibly
 * platform-specific primitives; everything that can be done generically (session wiring, frame
 * normalization, turn-taking, participant bookkeeping, reconnect/teardown) lives in the engine
 * above. Drivers self-register with the MemberJunction `ClassFactory` exactly as realtime model
 * drivers do — e.g. `@RegisterClass(BaseRealtimeBridge, 'ZoomBridge')`. The base class itself is
 * abstract and unregistered; the engine resolves a driver via
 * `MJGlobal.ClassFactory.CreateInstance(BaseRealtimeBridge, provider.DriverClass)`.
 *
 * **Capability gating (two layers, defense-in-depth).** The engine FIRST checks a provider's
 * `SupportedFeatures` flag and never calls a driver method whose feature is off. The driver's own
 * virtual methods are the SECOND layer: every optional method throws
 * {@link BridgeCapabilityNotSupportedError} by default, so a driver that has not overridden a method
 * — or a metadata flag that lied — fails loudly rather than silently degrading. The protected
 * {@link BaseRealtimeBridge.RequireFeature} helper lets an overriding driver re-assert the flag at
 * the top of its implementation.
 *
 * **Media-agnostic.** {@link BaseRealtimeBridge.SendMedia} / {@link BaseRealtimeBridge.OnMedia}
 * carry typed, directional media frames — audio is just one track. Video and screen tracks ride the
 * same two methods, gated by the directional feature flags.
 *
 * See `/plans/realtime/realtime-bridges-architecture.md` §3 and §9 (Phase 0/1).
 *
 * @abstract
 */
export abstract class BaseRealtimeBridge {
    /**
     * The capability flags for the provider this bridge instance serves. Populated from the
     * {@link RealtimeBridgeContext} at {@link BaseRealtimeBridge.Connect} time (and may be set by
     * the engine immediately after construction). Drives {@link BaseRealtimeBridge.RequireFeature}.
     */
    protected features: IBridgeProviderFeatures = {};

    /**
     * The provider's display name for this bridge instance, used in capability-error messages.
     * Populated from the {@link RealtimeBridgeContext}; falls back to the driver class name.
     */
    protected providerName: string = '';

    /** Coordinates asynchronous connection readiness for {@link WaitForReady}. */
    private readonly readinessGate = new BridgeReadinessGate('Realtime bridge', 'pending');

    /** Monotonic connection generation counter preventing stale in-flight connects from marking ready after disconnect. */
    private connectGeneration = 0;

    /** Whether this bridge instance has finished connecting and is currently ready. */
    public get IsReady(): boolean {
        return this.readinessGate.IsReady;
    }

    /**
     * Current readiness lifecycle state (`'pending' | 'ready' | 'failed'`).
     * Legacy custom subclasses that never invoke readiness helpers remain `'pending'`; drivers that
     * connected and then ended/disconnected (or failed during connect) transition to `'failed'`.
     */
    public get ReadinessState(): BridgeReadinessState {
        return this.readinessGate.State;
    }

    /**
     * Awaits until the bridge connection has finished establishing and is ready to transport media.
     *
     * Resolves immediately when already ready; waits asynchronously while connection setup is in
     * progress; rejects cleanly on `timeoutMs` expiration, `signal` cancellation, or if the bridge
     * fails/disconnects before or after becoming ready (until a new `Connect` begins via
     * {@link beginConnectAttempt}). Timers and `AbortSignal` listeners are always cleaned up on
     * settlement.
     *
     * **Required Driver Obligation:** `BaseRealtimeBridge` starts in `'pending'` readiness, so every
     * concrete subclass MUST bracket `Connect`, `Disconnect`, and endpoint-ended handlers with
     * {@link beginConnectAttempt}, {@link completeConnectAttempt}, and {@link endConnectAttempt} (or
     * {@link markReady} / {@link failReady}).
     *
     * @param timeoutMs Optional maximum wait duration in milliseconds.
     * @param signal Optional {@link AbortSignal} to cancel waiting early.
     * @returns A promise that resolves once the bridge is ready.
     */
    public WaitForReady(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        return this.readinessGate.Wait(timeoutMs, signal);
    }

    /**
     * The provider's supported-feature flags for this bridge instance.
     *
     * Read-only accessor over the internally-held {@link BaseRealtimeBridge.features}. The engine
     * consults this (and the underlying provider metadata) to decide which optional methods are
     * safe to call; a driver consults it via {@link BaseRealtimeBridge.RequireFeature}.
     */
    public get Features(): IBridgeProviderFeatures {
        return this.features;
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // ABSTRACT — every bridge MUST implement these.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Joins the meeting / places or accepts the call and brings the bot participant online.
     *
     * The driver records the context (features, provider name) for later capability gating and
     * returns the platform handles the engine persists. Implementations must normalize the
     * provider's capability flags into {@link BaseRealtimeBridge.features} (typically by calling
     * `this.applyContext(ctx)` first).
     *
     * @param ctx The host services and connection parameters for this session.
     * @returns A promise resolving to the bot participant + external connection identifiers.
     */
    public abstract Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult>;

    /**
     * Leaves the meeting / hangs up the call cleanly and releases all platform resources.
     *
     * @param reason Why the disconnect is happening; drivers may shortcut graceful teardown on `Error`/`Shutdown`.
     * @returns A promise that resolves once the bot has fully left the endpoint.
     */
    public abstract Disconnect(reason: BridgeDisconnectReason): Promise<void>;

    /**
     * Sends an outbound media frame into the meeting/call — the agent's voice/video/screen
     * (fed from `IRealtimeSession.OnOutput`). Audio is just one track; the frame's
     * {@link BridgeMediaFrame.Track} selects which.
     *
     * @param track The outbound track the frame is destined for (must be an `*-out` kind).
     * @param frame The media frame to send.
     */
    public abstract SendMedia(track: BridgeMediaTrackKind, frame: BridgeMediaFrame): void;

    /**
     * Registers a handler for inbound media frames — what the agent hears/sees from the endpoint
     * (routed to `IRealtimeSession.SendInput`). When the provider diarizes, inbound audio frames
     * carry {@link BridgeMediaFrame.SpeakerLabel}.
     *
     * @param handler Invoked with each inbound media frame.
     */
    public abstract OnMedia(handler: (frame: BridgeMediaFrame) => void): void;

    /**
     * Flushes any outbound media the driver has queued for the endpoint — the agent's not-yet-played
     * voice. The engine calls this on a true barge-in (the user interrupts the agent) so the agent stops
     * talking immediately instead of draining already-buffered audio after the model was cut off.
     *
     * **No-op by default** (NOT capability-gated): a driver with no client-side outbound buffer simply has
     * nothing to flush, so calling this is always safe. Drivers that buffer outbound audio override it.
     */
    public FlushOutboundMedia(): void {
        // Default: nothing buffered to flush.
    }

    /**
     * Registers a handler invoked when an inbound camera or screen source the driver was sending stops: the person
     * stopped letting agents see them, left, stopped sharing or turned the camera off, or the driver moved the model's
     * view to another source. The engine tells the model, so it stops describing what it can no longer see.
     *
     * **No-op by default** (NOT capability-gated): a driver that sends no inbound video has no source to end, so
     * registering is always safe. Drivers that send camera or screen frames override it.
     *
     * @param _handler Invoked with each source that ended.
     */
    public OnVideoSourceEnded(_handler: (source: BridgeVideoSourceEnd) => void): void {
        // Default: this driver sends no inbound video, so no source ever ends.
    }

    /**
     * Registers a handler invoked when the driver can no longer show the agent's avatar (see {@link BridgeAvatarFailure}):
     * it has taken the avatar's video down and told the room. The engine then replaces the model session with one that
     * renders no avatar, so the model stops generating (and billing) video nobody sees.
     *
     * **No-op by default** (NOT capability-gated): a driver that publishes no avatar never loses one, so registering is
     * always safe. Drivers that publish an agent's avatar override it.
     *
     * @param _handler Invoked once, with why the avatar can no longer be shown.
     */
    public OnAvatarUnavailable(_handler: (reason: BridgeAvatarFailure) => void): void {
        // Default: this driver publishes no avatar, so none is ever lost.
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // VIRTUAL / capability-gated — throw NotSupported unless a driver overrides.
    // The engine gates each on the matching SupportedFeatures flag first.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Returns the current participant roster for the endpoint.
     *
     * Capability-gated by `SupportedFeatures.SpeakerDiarization` (roster + diarization mapping).
     * Throws {@link BridgeCapabilityNotSupportedError} unless a driver overrides it.
     *
     * @returns A promise resolving to the current participants.
     * @throws {BridgeCapabilityNotSupportedError} when not overridden by a roster-capable driver.
     */
    public GetParticipants(): Promise<BridgeParticipantInfo[]> {
        return Promise.reject(this.notSupported('GetParticipants'));
    }

    /**
     * Registers a handler invoked when the endpoint's roster changes (join / leave / role change).
     *
     * Capability-gated by `SupportedFeatures.SpeakerDiarization`. Throws unless overridden.
     *
     * @param _handler Invoked with the updated participant list on each change.
     * @throws {BridgeCapabilityNotSupportedError} when not overridden.
     */
    public OnParticipantChange(_handler: (participants: BridgeParticipantInfo[]) => void): void {
        throw this.notSupported('OnParticipantChange');
    }

    /**
     * Sends DTMF tones on a telephony bridge.
     *
     * Capability-gated by `SupportedFeatures.DTMF`. Throws unless overridden by a telephony driver.
     *
     * @param _digits The DTMF digit string to send (e.g. `'1234#'`).
     * @returns A promise that resolves once the tones have been sent.
     * @throws {BridgeCapabilityNotSupportedError} when not overridden.
     */
    public SendDTMF(_digits: string): Promise<void> {
        return Promise.reject(this.notSupported('DTMF'));
    }

    /**
     * Registers a handler for inbound DTMF tones on a telephony bridge.
     *
     * Capability-gated by `SupportedFeatures.DTMF`. Throws unless overridden.
     *
     * @param _handler Invoked with each received DTMF digit string.
     * @throws {BridgeCapabilityNotSupportedError} when not overridden.
     */
    public OnDTMF(_handler: (digits: string) => void): void {
        throw this.notSupported('DTMF');
    }

    /**
     * Transfers the call to another party on a telephony bridge.
     *
     * Capability-gated by `SupportedFeatures.CallTransfer`. Throws unless overridden.
     *
     * @param _target The transfer target (a phone number or platform endpoint identifier).
     * @returns A promise that resolves once the transfer has been initiated.
     * @throws {BridgeCapabilityNotSupportedError} when not overridden.
     */
    public TransferCall(_target: string): Promise<void> {
        return Promise.reject(this.notSupported('CallTransfer'));
    }

    /**
     * Requests that the platform begin recording the session.
     *
     * Capability-gated by `SupportedFeatures.Recording` (and subject to per-jurisdiction consent
     * handling upstream). Throws unless overridden.
     *
     * @returns A promise that resolves once recording has started.
     * @throws {BridgeCapabilityNotSupportedError} when not overridden.
     */
    public StartRecording(): Promise<void> {
        return Promise.reject(this.notSupported('Recording'));
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Channel-plane contribution — optional, NOT a throwing capability gate.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Returns a **Meeting Controls** event source adapting this driver's native participant / speaking
     * / hand-raise stream into the server-side channel plane, or `null` when the driver contributes no
     * such surface. Unlike the capability-gated virtuals above this does **not** throw by default — it
     * is a contribution hook, and most drivers (and all telephony drivers) legitimately contribute
     * nothing. The engine wires the Meeting Controls channel only for drivers that return a non-null
     * source, so the base default of `null` means "no facilitator surface".
     *
     * A meeting driver (e.g. `ZoomBridge`) overrides this to return an {@link IBridgeMeetingControlsEventSource}
     * fed by its roster/speaking/hand-raise events; the engine hands it to the channel plane's
     * `MeetingControlsChannelServer` so the agent gains the facilitator tool vocabulary + perception.
     * Typically only meaningful when the provider also has `SpeakerDiarization` (a roster to facilitate).
     *
     * @returns The driver's Meeting Controls event source, or `null` (the default — no facilitator surface).
     */
    public GetMeetingControlsEventSource(): IBridgeMeetingControlsEventSource | null {
        return null;
    }

    /**
     * Publishes a chat message into the connected bridge room when supported by the driver.
     * Returns `true` when sent, or `false` by default for non-chat transports.
     */
    public async SendChatMessage(_text: string): Promise<boolean> {
        return false;
    }

    /**
     * Advertises the agent participant's conversational state (`idle`, `initializing`, `listening`,
     * `thinking`, `speaking`) onto the transport when supported. Default no-op.
     */
    public async SetAgentState(_state: 'idle' | 'initializing' | 'listening' | 'thinking' | 'speaking'): Promise<void> {
        // Default: transport does not carry participant state attributes.
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Protected helpers for driver authors.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Captures the connection context onto the instance so {@link BaseRealtimeBridge.Features},
     * {@link BaseRealtimeBridge.RequireFeature}, and capability-error messages have the provider's
     * flags and name. A concrete {@link BaseRealtimeBridge.Connect} should call this first.
     *
     * @param ctx The bridge context handed to `Connect`.
     */
    protected applyContext(ctx: RealtimeBridgeContext): void {
        this.features = ctx.Features ?? {};
        this.providerName = ctx.ProviderName || this.constructor.name;
    }

    /**
     * Defense-in-depth guard: asserts a `SupportedFeatures` flag is enabled before the driver
     * performs a capability-gated action, throwing {@link BridgeCapabilityNotSupportedError} if it
     * is false/omitted. An overriding driver method should call this at its top so that even a
     * direct (engine-bypassing) caller cannot run an action the metadata says is off.
     *
     * @param featureName The `IBridgeProviderFeatures` flag to require.
     * @throws {BridgeCapabilityNotSupportedError} when the flag is not enabled.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected RequireFeature(featureName: keyof IBridgeProviderFeatures): void {
        if (this.features[featureName] !== true) {
            throw new BridgeCapabilityNotSupportedError(
                String(featureName),
                this.providerName || this.constructor.name,
            );
        }
    }

    /**
     * Builds the standard {@link BridgeCapabilityNotSupportedError} for an un-overridden virtual
     * method or a failed feature requirement, stamped with this bridge's provider name.
     *
     * @param featureName The feature / method name to report.
     * @returns The error to throw or reject with.
     */
    protected notSupported(featureName: string): BridgeCapabilityNotSupportedError {
        return new BridgeCapabilityNotSupportedError(
            featureName,
            this.providerName || this.constructor.name,
        );
    }

    /**
     * Begins a new connection attempt, resetting readiness to `'pending'` and returning a monotonic
     * generation token for {@link completeConnectAttempt}. This is the ONLY lifecycle hook that
     * transitions readiness back to `'pending'`.
     */
    protected beginConnectAttempt(): number {
        this.connectGeneration += 1;
        this.readinessGate.Reset();
        return this.connectGeneration;
    }

    /**
     * Returns whether `generation` is still the active connection attempt (no intervening disconnect,
     * failure, or newer `Connect` call has superseded it).
     */
    protected isCurrentConnectAttempt(generation: number): boolean {
        return generation === this.connectGeneration;
    }

    /**
     * Completes a connection attempt if `generation` is still active (no intervening disconnect or
     * newer connect occurred), marking the bridge ready. Returns `true` when marked ready, or `false`
     * when the attempt was superseded (callers should throw a `'superseded by disconnect'` error rather
     * than returning a success result).
     */
    protected completeConnectAttempt(generation: number): boolean {
        if (generation !== this.connectGeneration) {
            return false;
        }
        this.readinessGate.MarkReady();
        return true;
    }

    /**
     * Marks a pending or active connection attempt as failed/disconnected, moving the readiness gate to
     * `'failed'` (rejecting any pending and subsequent {@link WaitForReady} callers) and advancing the
     * connection generation so stale connects cannot subsequently mark ready.
     *
     * When `generation` is supplied (from a `Connect` `catch` block), this call is ignored if a
     * disconnect or newer `Connect` attempt has already superseded `generation`.
     *
     * When the gate is already `'failed'`, the original failure error is preserved until
     * {@link beginConnectAttempt} resets readiness for a new connection attempt.
     */
    protected endConnectAttempt(reason?: Error | string, generation?: number): void {
        if (generation !== undefined && generation !== this.connectGeneration) {
            return;
        }
        this.connectGeneration += 1;
        if (this.readinessGate.State === 'pending') {
            this.readinessGate.Fail(reason ?? new Error(`${this.providerName || this.constructor.name} disconnected before becoming ready`));
            return;
        }
        if (this.readinessGate.State === 'ready') {
            this.readinessGate.Fail(reason ?? new Error(`${this.providerName || this.constructor.name} disconnected`));
        }
    }

    /** Marks the bridge as ready and resolves any pending {@link WaitForReady} callers. */
    protected markReady(): void {
        this.readinessGate.MarkReady();
    }

    /** Marks the bridge readiness gate as failed and rejects any pending {@link WaitForReady} callers. */
    protected failReady(error: Error | string): void {
        this.readinessGate.Fail(error);
    }

    /** Resets readiness back to `'pending'`. */
    protected resetReadiness(): void {
        this.readinessGate.Reset();
    }
}
