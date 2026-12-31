/**
 * @fileoverview The camera and the screen share of one realtime session: what the user chooses to show the agent
 * besides the channels' own surfaces.
 *
 * A capture starts only when the user asks (a click in the host's UI) and in this order:
 * 0. the session's policy must allow it ({@link RealtimeCapturesOptions.Admit}: the runtime admits a capture only while
 *    the channel that fronts it is in the session and lets the agent see pixels);
 * 1. the model must be able to take it: an inbound video track is already live, or one is added now
 *    (`AddTrack`; a session never requests video before anyone shares, so it is not billed or limited for it);
 * 2. the device or surface is opened: the camera through the host's `ILocalMediaController`, a screen, window or
 *    tab through the host's `RequestDisplayCapture`;
 * 3. frames are sampled at the rate the track negotiated, by the host's sampler or the DOM default, and it becomes a
 *    source of the session's video source arbiter, which decides what the model sees and tells it when that changes.
 *    A sampler that cannot start fails the capture as `unsupported`: the capture does not report on, and the model is
 *    never told it can see it.
 *
 * With the camera check on ({@link RealtimeCapturesOptions.CameraCheck}), the first camera start waits between 2 and 3:
 * the camera is open for the user to look at, and becomes a source only once the user confirms
 * ({@link RealtimeCaptures.ConfirmCamera}).
 *
 * Stopping undoes all three. The track is removed again only when this class added it, no capture is left, and the
 * arbiter has no other source: a video track the session was minted with (a channel's) stays, and so does one a channel
 * started sending on while a capture was on. A camera that goes away (unplugged) or a share the user ends from the
 * browser's own bar stops the capture the same way.
 *
 * @module @memberjunction/realtime-runtime
 */

import { BehaviorSubject, type Observable, type Subscription } from 'rxjs';
import type { RealtimeTrackDescriptor } from '@memberjunction/ai';
import {
    FrameSampler,
    VideoSourceArbiter,
    type BaseRealtimeClient,
    type CapturedDisplaySurface,
    type DisplayCaptureFailure,
    type DisplayCaptureOptions,
    type FrameSamplerOptions,
    type ILocalMediaController,
    type LocalMediaState,
    type MediaDevice,
} from '@memberjunction/ai-realtime-client';
import type { IRealtimeFrameSampler, IRealtimeMediaHost } from '../hosts/IRealtimeMediaHost';

/** What the user can show the agent besides a channel's surface. */
export type RealtimeCaptureKind = 'camera' | 'screen';

/** Why a capture did not start. */
export type RealtimeCaptureFailure =
    /** There is no live session to show it to. */
    | 'no-session'
    /** The model takes no (more) video, or the host cannot open this kind of capture. */
    | 'unsupported'
    /** The user, the operating system or the page's permissions policy refused. */
    | 'denied'
    /** There is no camera, or not the one asked for. */
    | 'not-found'
    /** The camera exists, but another application is using it. */
    | 'in-use'
    /** The user closed the browser's share picker without choosing. */
    | 'cancelled'
    /** The call's policy does not allow it: the channel that fronts it is not in the call, or may not show the agent video. */
    | 'policy'
    /** Anything else; see the message. */
    | 'error';

/** One capture. */
export interface RealtimeCaptureState {
    Status: 'off' | 'starting' | 'on' | 'failed';
    /**
     * The camera is open for the user to check, and the agent sees nothing until {@link RealtimeCaptures.ConfirmCamera}.
     * Set only on a starting camera.
     */
    Checking?: boolean;
    /**
     * The live stream while on, or while the user checks the camera: the camera (show it mirrored) or the shared surface
     * (show it as is).
     */
    Stream?: MediaStream;
    /** What a screen share shows, while on. */
    Surface?: CapturedDisplaySurface;
    /**
     * The shared panel's name, while a share of one panel of the page is on and the host named it
     * (`DisplayCaptureOptions.PanelLabel`). The agent sees the share as "<name> (shared panel)".
     */
    PanelLabel?: string;
    /** The camera in use, while the camera is open (being checked or on). */
    DeviceID?: string;
    /**
     * The cameras the browser lists, while the camera is open: what {@link RealtimeCaptures.SwitchCamera} can move it to.
     * A browser gives their names only once the user has allowed the camera.
     */
    Devices?: MediaDevice[];
    /** Why the last start failed, while failed. */
    Failure?: RealtimeCaptureFailure;
    /** What to tell the user about the failure. */
    Message?: string;
}

/** Both captures. */
export interface RealtimeCaptureStates {
    Camera: RealtimeCaptureState;
    Screen: RealtimeCaptureState;
}

/** Which captures a call offers the user: those it could start now. */
export interface RealtimeCaptureOffers {
    Camera: boolean;
    Screen: boolean;
}

/** Neither capture offered: what a host shows outside a call. */
export const REALTIME_CAPTURE_OFFERS_NONE: RealtimeCaptureOffers = Object.freeze({ Camera: false, Screen: false });

/**
 * Creates the sampler for one capture, as {@link IRealtimeMediaHost.CreateFrameSampler} does: the runtime passes the
 * host's; the default draws through the DOM; a test passes one that needs none.
 */
export type RealtimeFrameSamplerFactory = (stream: MediaStream, options: FrameSamplerOptions) => IRealtimeFrameSampler;

/**
 * The session's policy for one capture: refused with a reason for the user, or admitted with the channel it belongs to
 * and whether the agent may see it yet.
 */
export type RealtimeCaptureAdmission =
    | { Admitted: false; Message: string }
    | {
          Admitted: true;
          /** The channel that fronts the capture: the user's "agent can see" choice for it is kept under this key. */
          ChannelKey?: string;
          /** Whether the agent may see it now. When not, it runs for the user only until {@link RealtimeCaptures.SetVisibleToAgent}. */
          VisibleToAgent: boolean;
      };

export interface RealtimeCapturesOptions {
    /** The session's realtime client: the arbiter's sink and the owner of the video track. */
    Client: BaseRealtimeClient;
    /** The host's camera-and-microphone controller; without one there is no camera. */
    LocalMedia: ILocalMediaController | null;
    /** The host, for screen sharing (`RequestDisplayCapture`); without it there is no screen share. */
    Host: IRealtimeMediaHost;
    /**
     * Creates each capture's frame sampler: the host's ({@link IRealtimeMediaHost.CreateFrameSampler}), which the runtime
     * passes here. Defaults to a DOM {@link FrameSampler}, which cannot start without a DOM.
     */
    CreateSampler?: RealtimeFrameSamplerFactory;
    /** Asked before each start, before anything is added or opened. Default: admitted, visible, with no channel. */
    Admit?: (kind: RealtimeCaptureKind) => RealtimeCaptureAdmission;
    /** Only emitted for frames accepted by the connected driver. */
    OnFrameAccepted?: (kind: RealtimeCaptureKind) => void;
    /** Emitted when a sampled frame is intentionally skipped as unchanged (keeps stall detection from firing on idle screens). */
    OnFrameSkipped?: (kind: RealtimeCaptureKind) => void;
    /**
     * Desired sampling rate in frames per second for screen-share captures; still clamped by the provider's
     * negotiated `InboundVideoRate`. Defaults to {@link DEFAULT_SCREEN_CAPTURE_RATE} (1 fps, deduplicated on static screens).
     */
    ScreenCaptureRate?: number;
    /**
     * Cap on a shared screen frame's longer side, in pixels. Defaults to {@link DEFAULT_SCREEN_MAX_DIMENSION} (768 px).
     */
    ScreenMaxDimension?: number;
    /**
     * Interval in milliseconds after which an unchanged shared-screen frame is re-sent as a keepalive.
     * Defaults to {@link DEFAULT_SCREEN_KEEPALIVE_INTERVAL_MS} (18s). Pass `0` (or negative) to disable keepalives.
     */
    ScreenKeepaliveIntervalMs?: number;
    /**
     * Hold the first camera start for the user's check: the camera opens, and reaches the agent only after
     * {@link RealtimeCaptures.ConfirmCamera}. Later starts skip the check. Default: off.
     */
    CameraCheck?: boolean;
}

const OFF: RealtimeCaptureState = { Status: 'off' };

/** What a capture gets when the session sets no policy. */
const ADMITTED: RealtimeCaptureAdmission = { Admitted: true, VisibleToAgent: true };

/** Both captures off: what a host shows outside a session. */
export const REALTIME_CAPTURES_OFF: RealtimeCaptureStates = Object.freeze({ Camera: OFF, Screen: OFF });

/**
 * The ids the camera and the screen share go by on the session's video source arbiter, and so on the runtime's
 * `VideoSources$`; prefixed so they never meet a channel's (`Key#instance`). A host or channel finds a capture's source
 * by its id there, to tell whether the model is being sent its frames (`Enabled` and `Active`).
 */
export const REALTIME_CAPTURE_SOURCE_IDS: Readonly<Record<RealtimeCaptureKind, string>> = Object.freeze({
    camera: 'capture:camera',
    screen: 'capture:screen',
});

/** Default cap on a camera frame's longer side, in pixels: faces read well at this size (matches LiveKitNative). */
export const DEFAULT_CAMERA_MAX_DIMENSION = 640;
/** Default cap on a shared screen's longer side, in pixels: legible for ambient context with ~64% fewer pixels than 1280px (on-demand vision planning captures its own 1280px frame). */
export const DEFAULT_SCREEN_MAX_DIMENSION = 768;
/** Default screen-share sampling rate (frames/sec): 1 fps for <= 1s responsiveness on real UI changes (static screens are deduplicated to 1 keepalive every 18s). */
export const DEFAULT_SCREEN_CAPTURE_RATE = 1;
/** Default keepalive interval (ms) for unchanged shared-screen frames so an idle screen re-sends at most every 18s. */
export const DEFAULT_SCREEN_KEEPALIVE_INTERVAL_MS = 18_000;

/** The names the model is told it is looking at, and the "agent can see" list shows. A shared panel goes by its own. */
const LABELS: Record<RealtimeCaptureKind, string> = { camera: 'Camera', screen: 'Shared screen' };

/** What the user is told when frames cannot be taken from a capture for the agent: its sampler could not start. */
const CANNOT_SAMPLE: Record<RealtimeCaptureKind, string> = {
    camera: 'This app cannot show the agent your camera.',
    screen: 'This app cannot show the agent your screen.',
};

/** What the model and the "agent can see" list call a capture: a named shared panel by its name, as "Whiteboard (shared panel)". */
function sourceLabel(kind: RealtimeCaptureKind, panelLabel: string | undefined): string {
    return panelLabel ? `${panelLabel} (shared panel)` : LABELS[kind];
}

/**
 * The inbound video track a capture needs. No rate: the model's own ceiling applies. The user's click is the
 * consent the track asks for.
 */
const CAPTURE_VIDEO_TRACK: RealtimeTrackDescriptor = {
    Modality: 'video',
    Direction: 'inbound',
    Encoding: 'image/jpeg',
    UsageBasis: ['tokens', 'frames'],
    RequiresConsent: true,
};

/** A device or surface that was opened, or why it was not. */
type Acquired =
    | { Status: 'started'; Stream: MediaStream; Surface?: CapturedDisplaySurface; PanelLabel?: string; Release: () => void }
    | { Status: 'failed'; Failure: RealtimeCaptureFailure; Message: string };

/** A capture whose device or surface is open: what has to be undone to stop it. */
interface LiveCapture {
    Stream: MediaStream;
    /** Samples it for the agent; `null` while the user checks the camera. */
    Sampler: IRealtimeFrameSampler | null;
    Release: () => void;
}

/** The camera and the screen share of one session. Created once the session is connected; disposed at its end. */
export class RealtimeCaptures {
    private readonly states = new BehaviorSubject<RealtimeCaptureStates>(REALTIME_CAPTURES_OFF);
    private readonly live: Record<RealtimeCaptureKind, LiveCapture | null> = { camera: null, screen: null };
    /** Bumped by every Stop, so a start that resolves after it knows it was cancelled. */
    private readonly generation: Record<RealtimeCaptureKind, number> = { camera: 0, screen: 0 };
    /** Whether this class added the session's inbound video track, and so may remove it. */
    private addedVideoTrack = false;
    /** Whether the user has confirmed the camera check; later camera starts skip it. */
    private cameraChecked = false;
    /** Last sent screen-share frame and timestamp, used to skip redundant static frames until changed or keepalive elapses. */
    private screenDedup: { LastData: string; LastMimeType: string; LastSentAtMs: number } | null = null;
    /** Set synchronously during {@link ForceSendScreenFrame} so the forced frame bypasses unchanged-frame deduplication. */
    private forceNextScreenFrame = false;
    /** When true, periodic ambient screen-share frames are paused (e.g. while an autonomous desktop goal runs) while keeping the share live. */
    private screenAmbientPaused = false;
    /** Tracks whether the most recent synchronous forced screen capture was accepted by the arbiter. */
    private lastForcedScreenAccepted = false;
    private disposed = false;
    /** How each capture is shown to the agent: set at its start, kept up to date by {@link SetVisibleToAgent}. */
    private readonly showing: Record<RealtimeCaptureKind, { ChannelKey?: string; VisibleToAgent: boolean }> = {
        camera: { VisibleToAgent: true },
        screen: { VisibleToAgent: true },
    };

    constructor(private readonly options: RealtimeCapturesOptions) {}

    /** Both captures now. */
    public get States(): RealtimeCaptureStates {
        return this.states.value;
    }

    /** Both captures, now and on every change. Completes on {@link Dispose}. */
    public get States$(): Observable<RealtimeCaptureStates> {
        return this.states.asObservable();
    }

    /**
     * Starts a capture and shows it to the agent. Already starting or on, it returns where it is. Always resolves;
     * a failure is a state, with a message for the user. A camera that waits for the user's check resolves still
     * starting, with `Checking` set and the stream to preview.
     *
     * @param kind The camera or a screen share.
     * @param options The camera's device id, or what the share picker offers first (and a panel to share).
     */
    public Start(kind: 'camera', options?: { DeviceID?: string }): Promise<RealtimeCaptureState>;
    public Start(kind: 'screen', options?: DisplayCaptureOptions): Promise<RealtimeCaptureState>;
    public async Start(kind: RealtimeCaptureKind, options?: { DeviceID?: string } | DisplayCaptureOptions): Promise<RealtimeCaptureState> {
        const current = this.stateOf(kind);
        if (this.disposed || current.Status === 'starting' || current.Status === 'on') {
            return current;
        }
        const admission = this.options.Admit?.(kind) ?? ADMITTED;
        if (!admission.Admitted) {
            return this.fail(kind, 'policy', admission.Message);
        }
        if (this.options.Host.SupportsCapture?.(kind) === false) {
            return this.fail(kind, 'unsupported', 'This call cannot accept this capture.');
        }
        this.showing[kind] = { ChannelKey: admission.ChannelKey, VisibleToAgent: admission.VisibleToAgent };
        const generation = ++this.generation[kind];
        this.setState(kind, { Status: 'starting' });
        const refusal = this.ensureVideoTrack();
        if (refusal) {
            return this.fail(kind, 'unsupported', refusal);
        }
        const acquired = kind === 'camera' ? await this.openCamera(options as { DeviceID?: string } | undefined) : await this.openScreen(options as DisplayCaptureOptions | undefined);
        if (generation !== this.generation[kind]) {
            // Stopped (or disposed) while opening: let go of what just opened.
            if (acquired.Status === 'started') {
                acquired.Release();
            }
            return this.stateOf(kind);
        }
        if (acquired.Status === 'failed') {
            // Failed first, so this capture no longer counts as starting when the track is given back.
            const failed = this.fail(kind, acquired.Failure, acquired.Message);
            this.releaseVideoTrack();
            return failed;
        }
        if (kind === 'camera' && this.options.CameraCheck && !this.cameraChecked) {
            this.live.camera = { Stream: acquired.Stream, Sampler: null, Release: acquired.Release };
            return this.setState('camera', { Status: 'starting', Checking: true, Stream: acquired.Stream, ...this.cameraDevices() });
        }
        const sampler = this.showToAgent(kind, acquired.Stream, sourceLabel(kind, acquired.PanelLabel));
        if (!sampler) {
            return this.failToShow(kind, acquired.Release);
        }
        this.live[kind] = { Stream: acquired.Stream, Sampler: sampler, Release: acquired.Release };
        return this.setState(kind, {
            Status: 'on',
            Stream: acquired.Stream,
            ...(acquired.Surface ? { Surface: acquired.Surface } : {}),
            ...(acquired.PanelLabel ? { PanelLabel: acquired.PanelLabel } : {}),
            ...(kind === 'camera' ? this.cameraDevices() : {}),
        });
    }

    /**
     * The user checked the camera and turned it on: it is shown to the agent from now on, and later camera starts skip the
     * check. Returns the camera's state; unless the camera is waiting for its check, nothing changes. When frames cannot be
     * taken from the camera, it fails as `unsupported` and the camera is released.
     */
    public ConfirmCamera(): RealtimeCaptureState {
        const live = this.live.camera;
        if (!live || !this.States.Camera.Checking) {
            return this.States.Camera;
        }
        const sampler = this.showToAgent('camera', live.Stream, LABELS.camera);
        if (!sampler) {
            this.live.camera = null;
            return this.failToShow('camera', live.Release);
        }
        this.cameraChecked = true;
        live.Sampler = sampler;
        return this.setState('camera', { Status: 'on', Stream: live.Stream, ...this.cameraDevices() });
    }

    /**
     * Moves the open camera (being checked or on) to another of its {@link RealtimeCaptureState.Devices}. The stream stays
     * the same, so the preview and the agent's frames carry on from the new camera. When the new camera cannot open, the
     * host's controller goes back to the one in use; when that fails too, the camera stops. Resolves with the camera's
     * state; nothing changes while the camera is not open.
     */
    public async SwitchCamera(deviceId: string): Promise<RealtimeCaptureState> {
        const controller = this.options.LocalMedia;
        if (this.live.camera && controller) {
            await controller.SwitchDevice('camera', deviceId);
        }
        return this.States.Camera;
    }

    /**
     * Lets the agent see a capture, or hides it from the agent while it keeps running for the user (the policy of the
     * channel that fronts it changed). Applies to a capture that is still starting too. Quiet: the channel tells the model.
     */
    public SetVisibleToAgent(kind: RealtimeCaptureKind, visible: boolean): void {
        this.showing[kind] = { ...this.showing[kind], VisibleToAgent: visible };
        if (this.live[kind]) {
            VideoSourceArbiter.ForSink(this.options.Client).SetSourceEnabled(REALTIME_CAPTURE_SOURCE_IDS[kind], visible, false);
        }
    }

    /**
     * Pauses or resumes periodic ambient screen-share frames without stopping the active display
     * capture. Forced frames ({@link ForceSendScreenFrame}) still send immediately while paused.
     */
    public SetScreenAmbientPaused(paused: boolean): void {
        this.screenAmbientPaused = paused;
    }

    /**
     * Immediately captures and sends one fresh screen-share frame without waiting for the next 3s
     * interval tick, bypassing unchanged-frame deduplication (still subject to provider rate pacing).
     *
     * @returns `true` if a frame was accepted by the arbiter; `false` if screen sharing is off or the sampler lacks `CaptureNow`.
     */
    public ForceSendScreenFrame(): boolean {
        const sampler = this.live.screen?.Sampler;
        if (this.disposed || !sampler?.CaptureNow) {
            return false;
        }
        this.forceNextScreenFrame = true;
        this.lastForcedScreenAccepted = false;
        try {
            sampler.CaptureNow();
            return this.lastForcedScreenAccepted;
        } finally {
            this.forceNextScreenFrame = false;
        }
    }

    /** Stops a capture: no more frames, out of the arbiter, the device or share released. Safe when it is off. */
    public Stop(kind: RealtimeCaptureKind): void {
        this.generation[kind]++;
        if (kind === 'screen') {
            this.screenDedup = null;
            this.screenAmbientPaused = false;
        }
        const live = this.live[kind];
        this.live[kind] = null;
        if (live) {
            live.Sampler?.Stop();
            VideoSourceArbiter.ForSink(this.options.Client).UnregisterSource(REALTIME_CAPTURE_SOURCE_IDS[kind]);
            live.Release();
        }
        if (this.stateOf(kind).Status !== 'off') {
            this.setState(kind, OFF);
        }
        this.releaseVideoTrack();
    }

    /** Stops both captures and completes {@link States$}. */
    public Dispose(): void {
        if (this.disposed) {
            return;
        }
        this.Stop('camera');
        this.Stop('screen');
        this.disposed = true;
        this.states.complete();
    }

    private stateOf(kind: RealtimeCaptureKind): RealtimeCaptureState {
        return kind === 'camera' ? this.states.value.Camera : this.states.value.Screen;
    }

    private setState(kind: RealtimeCaptureKind, state: RealtimeCaptureState): RealtimeCaptureState {
        if (!this.disposed) {
            this.states.next(kind === 'camera' ? { ...this.states.value, Camera: state } : { ...this.states.value, Screen: state });
        }
        return state;
    }

    private fail(kind: RealtimeCaptureKind, failure: RealtimeCaptureFailure, message: string): RealtimeCaptureState {
        return this.setState(kind, { Status: 'failed', Failure: failure, Message: message });
    }

    /**
     * Fails a capture whose device or share opened but whose frames cannot be taken for the agent (its sampler could not
     * start): lets go of what opened, reports `unsupported`, and gives the track back.
     */
    private failToShow(kind: RealtimeCaptureKind, release: () => void): RealtimeCaptureState {
        release();
        // Failed first, so this capture no longer counts as starting when the track is given back.
        const failed = this.fail(kind, 'unsupported', CANNOT_SAMPLE[kind]);
        this.releaseVideoTrack();
        return failed;
    }

    /** The camera in use and the cameras to choose from, as the host's controller reports them now. */
    private cameraDevices(): CameraDevices {
        return cameraDevicesOf(this.options.LocalMedia?.State);
    }

    /**
     * Keeps the open camera's device and list current as the controller reports them: a switch, a camera plugged in or
     * removed, names that appear once the user allows the camera. While a switch is under way the device in use stays.
     */
    private followCamera(media: LocalMediaState): void {
        const current = this.States.Camera;
        const next = cameraDevicesOf(media, current.DeviceID);
        if (next.DeviceID !== current.DeviceID || !sameDevices(next.Devices, current.Devices ?? [])) {
            this.setState('camera', { ...current, ...next });
        }
    }

    /**
     * Makes sure an inbound video track is live: the one the session already has, or one added now.
     *
     * @returns Why the model cannot take video, or `null` when it can.
     */
    private ensureVideoTrack(): string | null {
        const client = this.options.Client;
        if (client.IsTrackEstablished('video', 'inbound')) {
            return null;
        }
        const track = client.AddTrack(CAPTURE_VIDEO_TRACK);
        if (!track || track.State !== 'live') {
            return track?.Reason ?? 'This model cannot see video.';
        }
        this.addedVideoTrack = true;
        return null;
    }

    /**
     * Removes the video track this class added, once no capture is on or starting and the arbiter has no other source.
     * A channel that started sending on the track while a capture was on (one opened mid-call before it had a track of its
     * own) is such a source: removing the track would leave it sending nothing, right after the model was told it can see
     * that channel. The track then stays for the session, as a channel's own does.
     */
    private releaseVideoTrack(): void {
        const busy = [this.states.value.Camera, this.states.value.Screen].some((s) => s.Status === 'on' || s.Status === 'starting');
        if (!this.addedVideoTrack || busy || VideoSourceArbiter.ForSink(this.options.Client).GetSources().length > 0) {
            return;
        }
        this.addedVideoTrack = false;
        this.options.Client.RemoveTrack(CAPTURE_VIDEO_TRACK);
    }

    /**
     * Samples the capture at the negotiated rate and registers it with the arbiter under `label`, as its channel's and as
     * visible as the policy allows. The sampler starts first: one that cannot start (no DOM, and no sampler from the host)
     * leaves nothing registered, so the model is never told it can see a capture that would send it nothing.
     *
     * @returns The running sampler, or `null` when sampling could not start.
     */
    private showToAgent(kind: RealtimeCaptureKind, stream: MediaStream, label: string): IRealtimeFrameSampler | null {
        const arbiter = VideoSourceArbiter.ForSink(this.options.Client);
        const sourceId = REALTIME_CAPTURE_SOURCE_IDS[kind];
        const create = this.options.CreateSampler ?? createDomSampler;
        const generation = this.generation[kind];
        const maxDimension = kind === 'screen' ? this.resolveScreenMaxDimension() : DEFAULT_CAMERA_MAX_DIMENSION;
        const rate = kind === 'screen' ? this.resolveScreenRate() : (this.options.Client.InboundVideoRate ?? 1);
        const sampler = create(stream, {
            Rate: rate,
            MaxDimension: maxDimension,
            MaxFrameBytes: () => this.options.Client.MaxInboundVideoFrameBytes,
            OnFrame: (frame) => this.handleSampledFrame(kind, generation, arbiter, sourceId, frame.Data, frame.MimeType),
        });
        if (!sampler.Start()) {
            sampler.Stop();
            return null;
        }
        const { ChannelKey, VisibleToAgent } = this.showing[kind];
        arbiter.RegisterSource({ SourceID: sourceId, Label: label, Kind: kind, Enabled: VisibleToAgent, ...(ChannelKey ? { ChannelKey } : {}) });
        return sampler;
    }

    /** Handles a sampled frame, applying unchanged-frame deduplication + keepalive to screen shares. */
    private handleSampledFrame(
        kind: RealtimeCaptureKind,
        generation: number,
        arbiter: VideoSourceArbiter,
        sourceId: string,
        data: string,
        mimeType: string
    ): void {
        if (this.generation[kind] !== generation) {
            return;
        }
        if (kind === 'screen' && this.screenAmbientPaused && !this.forceNextScreenFrame) {
            this.options.OnFrameSkipped?.(kind);
            return;
        }
        const now = Date.now();
        if (kind === 'screen' && this.shouldSkipUnchangedScreenFrame(data, mimeType, now)) {
            this.options.OnFrameSkipped?.(kind);
            return;
        }
        const accepted = arbiter.PushFrame(sourceId, data, mimeType);
        if (kind === 'screen' && this.forceNextScreenFrame) {
            this.lastForcedScreenAccepted = accepted;
        }
        if (accepted) {
            if (kind === 'screen') {
                this.screenDedup = { LastData: data, LastMimeType: mimeType, LastSentAtMs: now };
            }
            this.options.OnFrameAccepted?.(kind);
        }
    }

    /** True when a screen-share frame matches the last sent frame inside the keepalive window and is not forced. */
    private shouldSkipUnchangedScreenFrame(data: string, mimeType: string, now: number): boolean {
        if (this.forceNextScreenFrame || !this.screenDedup) {
            return false;
        }
        if (this.screenDedup.LastMimeType !== mimeType || this.screenDedup.LastData !== data) {
            return false;
        }
        const keepaliveMs = this.resolveScreenKeepaliveMs();
        return keepaliveMs <= 0 || now - this.screenDedup.LastSentAtMs < keepaliveMs;
    }

    /** Resolves screen-share fps: caller override or default (1/3 fps), always clamped by negotiated InboundVideoRate. */
    private resolveScreenRate(): number {
        const negotiated = this.options.Client.InboundVideoRate;
        const hasNegotiated = typeof negotiated === 'number' && Number.isFinite(negotiated) && negotiated > 0;
        const override = this.options.ScreenCaptureRate;
        const desired =
            typeof override === 'number' && Number.isFinite(override) && override > 0
                ? override
                : DEFAULT_SCREEN_CAPTURE_RATE;
        return hasNegotiated ? Math.min(desired, negotiated) : desired;
    }

    /** Resolves the max dimension cap for screen-share frames. */
    private resolveScreenMaxDimension(): number {
        const override = this.options.ScreenMaxDimension;
        return typeof override === 'number' && Number.isFinite(override) && override > 0
            ? override
            : DEFAULT_SCREEN_MAX_DIMENSION;
    }

    /** Resolves the keepalive interval (ms) for unchanged screen-share frames (`<= 0` disables keepalives). */
    private resolveScreenKeepaliveMs(): number {
        const override = this.options.ScreenKeepaliveIntervalMs;
        return typeof override === 'number' && Number.isFinite(override)
            ? override
            : DEFAULT_SCREEN_KEEPALIVE_INTERVAL_MS;
    }

    /** Opens the camera through the host's controller, and stops the capture if the camera goes away. */
    private async openCamera(options: { DeviceID?: string } | undefined): Promise<Acquired> {
        const controller = this.options.LocalMedia;
        if (!controller) {
            return { Status: 'failed', Failure: 'unsupported', Message: 'This app cannot open a camera.' };
        }
        const result = await controller.Start('camera', options?.DeviceID);
        if (result.Status === 'failed') {
            return { Status: 'failed', Failure: result.Reason, Message: result.Message };
        }
        const watch: Subscription = controller.State$.subscribe((state) => {
            if (state.Camera.Status === 'off' || state.Camera.Status === 'failed') {
                this.Stop('camera');
            } else if (this.live.camera) {
                this.followCamera(state);
            }
        });
        return {
            Status: 'started',
            Stream: result.Stream,
            Release: () => {
                watch.unsubscribe();
                controller.Stop('camera');
            },
        };
    }

    /** Asks the host for a screen, window, tab or panel, and stops the capture when the share ends. */
    private async openScreen(options: DisplayCaptureOptions | undefined): Promise<Acquired> {
        const host = this.options.Host;
        if (!host.RequestDisplayCapture) {
            return { Status: 'failed', Failure: 'unsupported', Message: 'This app cannot share a screen.' };
        }
        const result = await host.RequestDisplayCapture(options);
        if (result.Status === 'cancelled') {
            return { Status: 'failed', Failure: 'cancelled', Message: 'Sharing was cancelled.' };
        }
        if (result.Status === 'failed') {
            return { Status: 'failed', Failure: screenFailure(result.Reason), Message: result.Message };
        }
        const capture = result.Capture;
        const stopWatching = capture.OnEnded(() => this.Stop('screen'));
        return {
            Status: 'started',
            Stream: capture.Stream,
            Surface: capture.Surface,
            ...(capture.PanelLabel ? { PanelLabel: capture.PanelLabel } : {}),
            Release: () => {
                stopWatching();
                capture.Stop();
            },
        };
    }
}

/** What an open camera's state says about its devices. */
type CameraDevices = { DeviceID?: string; Devices: MediaDevice[] };

/**
 * The camera in use and the cameras among the devices, as a controller reports them. The camera in use is known while
 * the controller reports it on; otherwise it is `inUse`, the one the capture already names.
 */
function cameraDevicesOf(media: LocalMediaState | undefined, inUse?: string): CameraDevices {
    const deviceId = (media?.Camera.Status === 'on' ? media.Camera.DeviceID : undefined) ?? inUse;
    return { ...(deviceId ? { DeviceID: deviceId } : {}), Devices: media?.Devices.filter((d) => d.Kind === 'camera') ?? [] };
}

/** Whether two lists name the same devices in the same order. */
function sameDevices(a: readonly MediaDevice[], b: readonly MediaDevice[]): boolean {
    return a.length === b.length && a.every((d, i) => d.DeviceID === b[i].DeviceID && d.Label === b[i].Label);
}

/** The default sampler: a DOM {@link FrameSampler}, whose `Start()` returns `false` without a DOM. */
function createDomSampler(stream: MediaStream, options: FrameSamplerOptions): IRealtimeFrameSampler {
    return new FrameSampler(stream, options);
}

/** A share failure as a capture failure: a panel the browser cannot narrow to is unsupported; a wrong one an error. */
function screenFailure(reason: DisplayCaptureFailure): RealtimeCaptureFailure {
    switch (reason) {
        case 'unsupported':
        case 'panel-unsupported':
            return 'unsupported';
        case 'denied':
            return 'denied';
        default:
            return 'error';
    }
}
