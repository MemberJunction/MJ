import { BehaviorSubject, type Observable, type Subscription } from 'rxjs';
import { Track } from 'livekit-client';
import type { IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { RealtimeModelVoices } from '@memberjunction/graphql-dataprovider';
import {
    IsCallControlTopic,
    LiveKitRoomController,
    ParseCallControlMessage,
    ReadAgentStateAttribute,
    type ILiveKitRoomController,
    type LiveKitCaptionSegment,
    type LiveKitDataMessage,
    type LiveKitDisconnectReason,
    type LiveKitParticipantView,
    type LiveKitRoomError,
    type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import {
    IsAgentParticipantIdentity,
    MJLiveKitSessionBinding,
    MergeAgentsInRoom,
    type AgentInRoom,
    type MJLiveKitAddAgentRequest,
} from '@memberjunction/mj-livekit-core';
import { EnsureLiveKitGlobalsRegistered } from './livekit-globals';
import {
    ConfigureVoiceAudioSession,
    RequestCameraPermission,
    RequestMicrophonePermission,
    ResetVoiceAudioSession,
    SelectVoiceAudioRoute,
    SetVoiceRemoteAudioVolume,
    type MobileAudioRoute,
    type VoiceAudioSessionOptions,
} from './rn-audio-adapter';
import type { RealtimeAvatarNotice } from './avatar-notice-presenter';

/**
 * @fileoverview MobileApp's LiveKit-only realtime voice and MJ Meet room session controller (ADR-2).
 *
 * Replaces the legacy direct OpenAI WebRTC client path with MemberJunction's L0 LiveKit stack:
 * - {@link MJLiveKitSessionBinding} (`@memberjunction/mj-livekit-core`) handles `RealtimeBridge`
 *   GraphQL calls (`StartAgentRoomSession`, `MintClientToken`, `StopAgentRoomSession`, `EndRoom`,
 *   `GetRealtimeModelVoices`, `GetRoomAgents`).
 * - {@link LiveKitRoomController} (`@memberjunction/livekit-room-core`) manages the LiveKit room
 *   connection, local mic/camera tracks, remote participant audio/video subscriptions, active
 *   speakers, `lk.transcription` live captions, and data-channel messages.
 *
 * Because every agent voice provider (OpenAI Realtime, Gemini Live, Grok Voice, ElevenLabs,
 * AssemblyAI, etc.) is bridged server-side into LiveKit, MobileApp carries one unified audio/video
 * transport for both 1:1 agent voice calls and multi-person + agent MJ Meet rooms.
 */

/** High-level UI connection state for mobile voice calls and Meet rooms. */
export type MobileVoiceConnectionState =
    | 'idle'
    | 'connecting'
    | 'listening'
    | 'thinking'
    | 'speaking'
    | 'reconnecting'
    | 'closed'
    | 'error';

/** Whether the session is a 1:1 agent call (`'agent'`) or multi-person Meet room (`'join'`). */
export type MobileVoiceSessionMode = 'agent' | 'join';

/** One live or finalized speech caption entry surfaced to the mobile call UI. */
export interface MobileVoiceCaption {
    Id: string;
    Role: 'User' | 'Agent' | 'Participant';
    SpeakerName: string;
    Text: string;
    IsFinal: boolean;
    TimestampMs: number;
}

/** Instantaneous audio levels (`0..1`) derived from LiveKit participant voice activity. */
export interface MobileVoiceAudioActivity {
    InputLevel: number | null;
    OutputLevel: number | null;
}

/** Active realtime model and voice metadata resolved from the server catalog. */
export interface MobileVoiceModelInfo {
    ModelId: string | null;
    ModelName: string | null;
    VoiceId: string | null;
    VoiceName: string | null;
}

/** Parameters for starting a 1:1 server-bridged agent voice session over LiveKit. */
export interface MobileVoiceStartAgentOptions {
    /** Explicit Realtime co-agent ID; resolved from `AIEngineBase` catalog when omitted. */
    AgentID?: string | null;
    /** Target conversational agent ID (e.g. chosen in Profile or AgentPicker). */
    TargetAgentID?: string | null;
    /** Display name of the agent being addressed. */
    AgentName?: string | null;
    /** Optional existing `MJ: Conversations` ID to bind context and persist finalized voice transcripts into. */
    ConversationID?: string | null;
    /** Optional existing room name to bind to. */
    RoomName?: string | null;
    /** Local participant display name published into the LiveKit room. */
    DisplayName?: string | null;
    /** Optional explicit realtime model ID override. */
    RealtimeModelID?: string | null;
    /** Optional explicit realtime voice ID override. */
    RealtimeVoice?: string | null;
    /** Start with local microphone muted (default `false`). */
    StartMuted?: boolean;
    /** Initial spoken-response playout flag synced with `pref.voiceResponses` (default `true`). */
    VoiceResponsesEnabled?: boolean;
    /** Initial audio output route (default `'speaker'`). */
    AudioRoute?: MobileAudioRoute;
}

/** Parameters for joining a multi-person + agent MJ Meet room over LiveKit. */
export interface MobileVoiceJoinMeetOptions {
    /** LiveKit room name to join. */
    RoomName: string;
    /** Local participant display name published into the room. */
    DisplayName?: string | null;
    /** Pre-minted LiveKit server URL, skipping `MintClientToken` when paired with `PreMintedToken`. */
    PreMintedServerUrl?: string | null;
    /** Pre-minted LiveKit JWT, skipping `MintClientToken` when paired with `PreMintedServerUrl`. */
    PreMintedToken?: string | null;
    /** Whether the room uses E2EE. */
    E2EEEnabled?: boolean;
    /** Start with local microphone muted (default `false`). */
    StartMuted?: boolean;
    /** Start with local camera enabled (default `false` — audio-first). */
    EnableCamera?: boolean;
    /** Initial spoken-response playout flag synced with `pref.voiceResponses` (default `true`). */
    VoiceResponsesEnabled?: boolean;
    /** Initial audio output route (default `'speaker'`). */
    AudioRoute?: MobileAudioRoute;
}

/** Platform audio/permission adapter seam for deterministic unit testing. */
export interface MobileVoiceAudioAdapter {
    RequestMicrophonePermission(): Promise<boolean>;
    RequestCameraPermission(): Promise<boolean>;
    ConfigureAudioSession(call: object, options?: VoiceAudioSessionOptions): Promise<void>;
    ResetAudioSession(call: object): Promise<void>;
    SelectAudioRoute(route: MobileAudioRoute): Promise<void>;
    SetRemoteAudioVolume(volume: number): Promise<void>;
}

/** Injectable construction options for {@link MobileVoiceSession}. */
export interface MobileVoiceSessionOptions {
    /** Optional explicit L0 binding (defaults to a fresh `MJLiveKitSessionBinding`). */
    Binding?: MJLiveKitSessionBinding;
    /** Optional provider passed to default `MJLiveKitSessionBinding`. */
    Provider?: IMetadataProvider | null;
    /** Optional factory constructing the `ILiveKitRoomController` (tests inject `FakeLiveKitRoomSdk`). */
    RoomControllerFactory?: () => ILiveKitRoomController;
    /** Optional platform audio/permission adapter override for unit tests. */
    AudioAdapter?: MobileVoiceAudioAdapter;
    /** Optional initial `pref.voiceResponses` value (defaults to `true`). */
    InitialVoiceResponsesEnabled?: boolean;
    /** Optional initial audio route (defaults to `'speaker'`). */
    InitialAudioRoute?: MobileAudioRoute;
    /** Optional callback invoked when the agent/server ends the call via `mj.callControl` (`EndVoiceCall`). */
    OnCallEndedByAgent?: (reason?: string) => void;
}

/** Structural view of a LiveKit remote audio track that supports playout volume or track muting. */
interface AdjustableRemoteAudioTrack {
    setVolume?: (volume: number) => void;
    mediaStreamTrack?: { enabled: boolean };
}

/** Maximum caption entries retained in memory for the live scrolling transcript card. */
const MAX_MOBILE_CAPTIONS = 250;

/** Brief audio tail (ms) after the agent finishes speaking before agent-initiated hangup disconnects. */
const END_CALL_DRAIN_GRACE_MS = 350;
/** Poll interval (ms) while waiting for remote agent audio playout level to drop to silence. */
const END_CALL_AUDIO_POLL_MS = 100;
/** Bounded maximum wait (ms) for agent goodbye speech/playout before forcing EndVoiceCall teardown. */
const END_CALL_MAX_WAIT_MS = 4_500;
/** Remote audio level threshold above which the agent is considered still playing audio. */
const END_CALL_AUDIO_ACTIVE_THRESHOLD = 0.01; // Matches LiveKitRoomCore UpsertCaptionSegment default cap

const DEFAULT_AUDIO_ADAPTER: MobileVoiceAudioAdapter = {
    RequestMicrophonePermission,
    RequestCameraPermission,
    ConfigureAudioSession: ConfigureVoiceAudioSession,
    ResetAudioSession: ResetVoiceAudioSession,
    SelectAudioRoute: SelectVoiceAudioRoute,
    SetRemoteAudioVolume: SetVoiceRemoteAudioVolume,
};

const EMPTY_ROOM_STATE: LiveKitRoomState = {
    Status: 'idle',
    Remote: [],
    ActiveSpeakerIdentities: [],
    LocalMedia: {
        MicrophoneEnabled: false,
        CameraEnabled: false,
        ScreenShareEnabled: false,
    },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
};

const EMPTY_MODEL_INFO: MobileVoiceModelInfo = {
    ModelId: null,
    ModelName: null,
    VoiceId: null,
    VoiceName: null,
};

/**
 * Human-readable call-end explanation for a LiveKit disconnect reason, or `null` for a normal
 * client-initiated hangup.
 */
export function DescribeLiveKitDisconnect(reason: LiveKitDisconnectReason | undefined): string | null {
    switch (reason) {
        case 'client-initiated':
            return null;
        case 'server-shutdown':
            return 'The voice server restarted and ended this session. You can start a new call anytime.';
        case 'participant-removed':
            return 'You were removed from the room.';
        case 'room-deleted':
            return 'This room has ended.';
        case 'duplicate-identity':
            return 'This session was opened on another device.';
        case 'connection-lost':
            return 'Connection lost. Check your network and try again.';
        case 'unknown':
        default:
            return reason ? 'The voice session ended unexpectedly. Please try again.' : null;
    }
}

/**
 * MobileApp's unified LiveKit session controller for 1:1 agent voice calls and MJ Meet rooms.
 */
export class MobileVoiceSession {
    private readonly binding: MJLiveKitSessionBinding;
    private readonly roomControllerFactory: () => ILiveKitRoomController;
    private readonly audioAdapter: MobileVoiceAudioAdapter;
    private readonly onCallEndedByAgent?: (reason?: string) => void;

    private controller: ILiveKitRoomController | null = null;
    private subscriptions: Subscription[] = [];
    private eventUnsubscribers: Array<() => void> = [];
    private activeSessionBridgeId: string | null = null;
    private activeRoomName: string | null = null;
    private sessionMode: MobileVoiceSessionMode = 'agent';
    private activeAudioToken: object | null = null;
    private hasBeenConnected = false;
    private endingPromise: Promise<void> | null = null;
    private startEpoch = 0;
    private isSessionClosed = false;
    private pendingEndCall: {
        Epoch: number;
        Reason?: string;
        DrainTimer: ReturnType<typeof setTimeout> | null;
        MaxTimer: ReturnType<typeof setTimeout> | null;
        StateSub: Subscription | null;
    } | null = null;

    private lastStartError: Error | null = null;
    private lastSessionError: string | null = null;
    private modelVoicesCatalog: RealtimeModelVoices[] = [];

    private readonly connectionStateSubject = new BehaviorSubject<MobileVoiceConnectionState>('idle');
    private readonly roomStateSubject = new BehaviorSubject<LiveKitRoomState>(EMPTY_ROOM_STATE);
    private readonly captionsSubject = new BehaviorSubject<readonly MobileVoiceCaption[]>([]);
    private readonly avatarNoticeSubject = new BehaviorSubject<RealtimeAvatarNotice | null>(null);
    private readonly isMutedSubject = new BehaviorSubject<boolean>(false);
    private readonly isCameraEnabledSubject = new BehaviorSubject<boolean>(false);
    private readonly audioRouteSubject: BehaviorSubject<MobileAudioRoute>;
    private readonly voiceResponsesEnabledSubject: BehaviorSubject<boolean>;
    private readonly agentsInRoomSubject = new BehaviorSubject<readonly AgentInRoom[]>([]);
    private readonly modelInfoSubject = new BehaviorSubject<MobileVoiceModelInfo>(EMPTY_MODEL_INFO);

    constructor(options: MobileVoiceSessionOptions = {}) {
        this.binding = options.Binding ?? new MJLiveKitSessionBinding({ Provider: options.Provider ?? null });
        this.roomControllerFactory = options.RoomControllerFactory ?? (() => new LiveKitRoomController());
        this.audioAdapter = options.AudioAdapter ?? DEFAULT_AUDIO_ADAPTER;
        this.onCallEndedByAgent = options.OnCallEndedByAgent;
        this.audioRouteSubject = new BehaviorSubject<MobileAudioRoute>(options.InitialAudioRoute ?? 'speaker');
        this.voiceResponsesEnabledSubject = new BehaviorSubject<boolean>(options.InitialVoiceResponsesEnabled ?? true);
    }

    /** Normalized mobile voice connection state (`idle`, `connecting`, `listening`, `thinking`, `speaking`, etc.). */
    public get ConnectionState$(): Observable<MobileVoiceConnectionState> {
        return this.connectionStateSubject.asObservable();
    }

    /** Full LiveKit room state snapshot (local + remote participants, active speakers, media toggles). */
    public get RoomState$(): Observable<LiveKitRoomState> {
        return this.roomStateSubject.asObservable();
    }

    /** Live speech captions from `lk.transcription` and data-channel transcript envelopes. */
    public get Captions$(): Observable<readonly MobileVoiceCaption[]> {
        return this.captionsSubject.asObservable();
    }

    /** Audio-only avatar notice derived from the agent participant's `mj.agentAvatar` attribute. */
    public get AvatarNotice$(): Observable<RealtimeAvatarNotice | null> {
        return this.avatarNoticeSubject.asObservable();
    }

    /** Whether the local microphone is muted. */
    public get IsMuted$(): Observable<boolean> {
        return this.isMutedSubject.asObservable();
    }

    /** Whether the local camera is enabled (primarily used in MJ Meet rooms). */
    public get IsCameraEnabled$(): Observable<boolean> {
        return this.isCameraEnabledSubject.asObservable();
    }

    /** Active native audio output route (`'speaker'` or `'earpiece'`). */
    public get AudioRoute$(): Observable<MobileAudioRoute> {
        return this.audioRouteSubject.asObservable();
    }

    /** Whether spoken agent voice output is audible (`pref.voiceResponses`). */
    public get VoiceResponsesEnabled$(): Observable<boolean> {
        return this.voiceResponsesEnabledSubject.asObservable();
    }

    /** AI agents currently bridged into the active room. */
    public get AgentsInRoom$(): Observable<readonly AgentInRoom[]> {
        return this.agentsInRoomSubject.asObservable();
    }

    /** Active realtime model and voice metadata for display in the call header. */
    public get ModelInfo$(): Observable<MobileVoiceModelInfo> {
        return this.modelInfoSubject.asObservable();
    }

    /** Start failure captured during the most recent `StartAgentSession` / `JoinMeetRoom` call. */
    public get LastStartError(): Error | null {
        return this.lastStartError;
    }

    /** Mid-call error or non-user disconnect explanation, if any. */
    public get LastSessionError(): string | null {
        return this.lastSessionError;
    }

    /** Current session mode (`'agent'` for 1:1 agent voice, `'join'` for MJ Meet rooms). */
    public get SessionMode(): MobileVoiceSessionMode {
        return this.sessionMode;
    }

    /** Active LiveKit room name, once resolved. */
    public get RoomName(): string | null {
        return this.activeRoomName;
    }

    /** Server-side `SessionBridgeID` when this client started an agent session. */
    public get SessionBridgeID(): string | null {
        return this.activeSessionBridgeId;
    }

    /**
     * Starts a 1:1 server-bridged agent voice session over LiveKit.
     * Supports every RealtimeBridge voice provider (OpenAI, Gemini Live, Grok, ElevenLabs, AssemblyAI, etc.).
     */
    public async StartAgentSession(options: MobileVoiceStartAgentOptions = {}): Promise<boolean> {
        const epoch = this.prepareNewStart('agent', options.AudioRoute, options.VoiceResponsesEnabled);
        this.connectionStateSubject.next('connecting');

        const audioToken = await this.ensureMicrophoneReady(options.StartMuted ?? false, epoch);
        if (!audioToken) {
            return false;
        }

        const resolved = await this.binding.ResolveConnection({
            Mode: 'agent',
            AgentID: options.AgentID ?? undefined,
            TargetAgentID: options.TargetAgentID ?? undefined,
            AgentName: options.AgentName ?? undefined,
            ConversationID: options.ConversationID?.trim() || undefined,
            EnableCallControl: true,
            RoomName: options.RoomName ?? undefined,
            DisplayName: options.DisplayName ?? undefined,
            RealtimeModelID: options.RealtimeModelID ?? undefined,
            RealtimeVoice: options.RealtimeVoice ?? undefined,
        });

        const lateBridgeId = resolved.Success ? resolved.SessionStarted?.SessionBridgeID ?? null : null;
        if (!this.isCurrentEpoch(epoch)) {
            await this.abortCancelledStart(audioToken, lateBridgeId);
            return false;
        }

        if (!resolved.Success) {
            return this.failStart(new Error(resolved.ErrorMessage ?? 'Failed to start the agent voice session.'), epoch);
        }

        this.activeSessionBridgeId = lateBridgeId;
        this.activeRoomName = resolved.RoomName;
        if (resolved.InitialAgent) {
            this.agentsInRoomSubject.next([resolved.InitialAgent]);
        }

        const connected = await this.connectLiveKitRoom(
            resolved.ServerUrl,
            resolved.Token,
            {
                DisplayName: resolved.DisplayName ?? options.DisplayName ?? undefined,
                EnableMicrophone: !(options.StartMuted ?? false),
                EnableCamera: false,
            },
            epoch,
            audioToken,
            lateBridgeId,
        );

        if (connected && this.isCurrentEpoch(epoch)) {
            void this.RefreshModelInfo(options.RealtimeModelID ?? null, options.RealtimeVoice ?? null, epoch);
        }
        return connected;
    }

    /**
     * Joins a multi-person + agent MJ Meet room using the same LiveKit room controller.
     * Audio-first by default; optional camera video can be enabled at join or toggled mid-call.
     */
    public async JoinMeetRoom(options: MobileVoiceJoinMeetOptions): Promise<boolean> {
        const epoch = this.prepareNewStart('join', options.AudioRoute, options.VoiceResponsesEnabled);
        this.connectionStateSubject.next('connecting');

        const audioToken = await this.ensureMicrophoneReady(options.StartMuted ?? false, epoch);
        if (!audioToken) {
            return false;
        }

        const enableCamera = options.EnableCamera === true && (await this.audioAdapter.RequestCameraPermission());
        if (!this.isCurrentEpoch(epoch)) {
            await this.abortCancelledStart(audioToken, null);
            return false;
        }

        const resolved = await this.binding.ResolveConnection({
            Mode: 'join',
            RoomName: options.RoomName,
            DisplayName: options.DisplayName ?? undefined,
            PreMintedServerUrl: options.PreMintedServerUrl ?? undefined,
            PreMintedToken: options.PreMintedToken ?? undefined,
            E2EEEnabled: options.E2EEEnabled,
        });

        if (!this.isCurrentEpoch(epoch)) {
            await this.abortCancelledStart(audioToken, null);
            return false;
        }

        if (!resolved.Success) {
            return this.failStart(new Error(resolved.ErrorMessage ?? 'Failed to join the meeting room.'), epoch);
        }

        this.activeRoomName = resolved.RoomName ?? options.RoomName;
        const connected = await this.connectLiveKitRoom(
            resolved.ServerUrl,
            resolved.Token,
            {
                DisplayName: resolved.DisplayName ?? options.DisplayName ?? undefined,
                EnableMicrophone: !(options.StartMuted ?? false),
                EnableCamera: enableCamera,
            },
            epoch,
            audioToken,
            null,
        );

        if (connected && this.activeRoomName && this.isCurrentEpoch(epoch)) {
            void this.refreshAgentsInRoom(this.activeRoomName, epoch);
            void this.RefreshModelInfo(null, null, epoch);
        }
        return connected;
    }

    /** Enables or disables the local microphone track. */
    public async SetMicrophoneEnabled(enabled: boolean): Promise<void> {
        const controller = this.controller;
        if (!controller) {
            this.isMutedSubject.next(!enabled);
            return;
        }
        if (enabled) {
            const granted = await this.audioAdapter.RequestMicrophonePermission();
            if (!granted) {
                this.lastSessionError = 'Microphone permission was not granted.';
                return;
            }
            if (this.controller !== controller) {
                return;
            }
        }
        await controller.SetMicrophoneEnabled(enabled);
        if (this.controller === controller) {
            this.isMutedSubject.next(!controller.State.LocalMedia.MicrophoneEnabled);
        }
    }

    /** Toggles the local microphone mute state and returns the new muted flag (`true` = muted). */
    public async ToggleMicrophone(): Promise<boolean> {
        const currentlyMuted = this.isMutedSubject.value;
        await this.SetMicrophoneEnabled(currentlyMuted);
        return this.isMutedSubject.value;
    }

    /** Enables or disables the local camera track (for MJ Meet video). */
    public async SetCameraEnabled(enabled: boolean): Promise<void> {
        const controller = this.controller;
        if (!controller) {
            this.isCameraEnabledSubject.next(false);
            return;
        }
        if (enabled) {
            const granted = await this.audioAdapter.RequestCameraPermission();
            if (!granted || this.controller !== controller) {
                return;
            }
        }
        await controller.SetCameraEnabled(enabled);
        if (this.controller === controller) {
            this.isCameraEnabledSubject.next(controller.State.LocalMedia.CameraEnabled);
        }
    }

    /** Toggles the local camera and returns the new enabled state. */
    public async ToggleCamera(): Promise<boolean> {
        const next = !this.isCameraEnabledSubject.value;
        await this.SetCameraEnabled(next);
        return this.isCameraEnabledSubject.value;
    }

    /** Switches call audio output between `'speaker'` and `'earpiece'`. */
    public async SetAudioRoute(route: MobileAudioRoute): Promise<void> {
        this.audioRouteSubject.next(route);
        await this.audioAdapter.SelectAudioRoute(route);
    }

    /** Toggles audio output between `'speaker'` and `'earpiece'` and returns the new route. */
    public async ToggleAudioRoute(): Promise<MobileAudioRoute> {
        const next: MobileAudioRoute = this.audioRouteSubject.value === 'speaker' ? 'earpiece' : 'speaker';
        await this.SetAudioRoute(next);
        return next;
    }

    /**
     * Enables or mutes spoken agent audio responses (`pref.voiceResponses`).
     * Immediately updates remote agent audio track volume; in multi-person Meet rooms keeps
     * the global default remote track volume at 1 so human participants remain audible.
     */
    public async SetVoiceResponsesEnabled(enabled: boolean): Promise<void> {
        this.voiceResponsesEnabledSubject.next(enabled);
        const agentVolume = enabled ? 1 : 0;
        const defaultRemoteVolume = this.sessionMode === 'join' ? 1 : agentVolume;
        await this.audioAdapter.SetRemoteAudioVolume(defaultRemoteVolume);
        this.applyRemoteAudioVolumes(this.roomStateSubject.value, agentVolume);
    }

    /** Adds an AI agent into the active MJ Meet room via `MJLiveKitSessionBinding`. */
    public async AddAgentToRoom(request: Omit<MJLiveKitAddAgentRequest, 'RoomName'>): Promise<boolean> {
        if (!this.activeRoomName) {
            return false;
        }
        const result = await this.binding.AddAgentToRoom({
            ...request,
            RoomName: this.activeRoomName,
        });
        if (!result.Success || !result.Agent) {
            return false;
        }
        this.agentsInRoomSubject.next([...this.agentsInRoomSubject.value, result.Agent]);
        return true;
    }

    /** Sends a UTF-8 message over the active LiveKit room data channel. */
    public async SendDataMessage(text: string, topic?: string): Promise<boolean> {
        if (!this.controller) {
            return false;
        }
        return this.controller.SendData(text, topic);
    }

    /**
     * Fetches the workspace's active realtime model/voice catalog and updates {@link ModelInfo$}.
     * Best-effort: failures never disrupt an active call.
     */
    public async RefreshModelInfo(
        preferredModelId: string | null = null,
        preferredVoiceId: string | null = null,
        epoch?: number,
    ): Promise<void> {
        try {
            const models = await this.binding.GetRealtimeModelVoices();
            if (epoch !== undefined && !this.isCurrentEpoch(epoch)) {
                return;
            }
            this.modelVoicesCatalog = models;
            const resolved = this.resolveModelDisplayInfo(models, preferredModelId, preferredVoiceId);
            if (resolved) {
                this.modelInfoSubject.next(resolved);
            }
        } catch {
            // Best-effort metadata lookup — keep existing display info.
        }
    }

    /** Returns the cached realtime model/voice catalog fetched from the server. */
    public GetModelVoicesCatalog(): readonly RealtimeModelVoices[] {
        return this.modelVoicesCatalog;
    }

    /**
     * Returns current input/output audio activity (`0..1`) from the LiveKit room snapshot,
     * driving the voice waveform without requiring WebAudio `AudioContext`.
     */
    public GetAudioActivity(): MobileVoiceAudioActivity | null {
        const state = this.roomStateSubject.value;
        if (state.Status !== 'connected') {
            return null;
        }
        const localLevel = state.Local?.AudioLevel ?? 0;
        const remoteMax = state.Remote.reduce((max, p) => Math.max(max, p.AudioLevel ?? 0), 0);
        return {
            InputLevel: localLevel > 0 ? localLevel : null,
            OutputLevel: remoteMax > 0 ? remoteMax : null,
        };
    }

    /**
     * Clean, idempotent teardown: invalidates any in-flight start, stops any started 1:1 agent
     * bridge session, disconnects and disposes the LiveKit room controller, releases the native
     * audio session, and clears listeners.
     */
    public async EndSession(options: { EndRoomForEveryone?: boolean } = {}): Promise<void> {
        this.clearPendingEndCall();
        this.startEpoch += 1;
        this.isSessionClosed = true;
        if (this.endingPromise) {
            return this.endingPromise;
        }
        this.endingPromise = this.performEndSession(options);
        try {
            await this.endingPromise;
        } finally {
            this.endingPromise = null;
        }
    }

    private isCurrentEpoch(epoch: number): boolean {
        return epoch === this.startEpoch;
    }

    private prepareNewStart(
        mode: MobileVoiceSessionMode,
        route?: MobileAudioRoute,
        voiceResponses?: boolean,
    ): number {
        this.clearPendingEndCall();
        this.startEpoch += 1;
        this.isSessionClosed = false;
        this.teardownPriorResourcesBestEffort();
        this.sessionMode = mode;
        this.lastStartError = null;
        this.lastSessionError = null;
        this.hasBeenConnected = false;
        this.activeSessionBridgeId = null;
        this.activeRoomName = null;
        this.captionsSubject.next([]);
        this.avatarNoticeSubject.next(null);
        this.agentsInRoomSubject.next([]);
        if (route) {
            this.audioRouteSubject.next(route);
        }
        if (typeof voiceResponses === 'boolean') {
            this.voiceResponsesEnabledSubject.next(voiceResponses);
        }
        return this.startEpoch;
    }

    private teardownPriorResourcesBestEffort(): void {
        const priorCtrl = this.controller;
        const priorBridgeId = this.activeSessionBridgeId;
        const priorAudioToken = this.activeAudioToken;
        if (priorCtrl) {
            this.detachController();
            void this.disposeController(priorCtrl);
        }
        if (priorAudioToken) {
            this.activeAudioToken = null;
            void this.audioAdapter.ResetAudioSession(priorAudioToken);
        }
        if (priorBridgeId) {
            this.activeSessionBridgeId = null;
            void this.stopBridgeBestEffort(priorBridgeId);
        }
    }

    private async ensureMicrophoneReady(startMuted: boolean, epoch: number): Promise<object | null> {
        if (!startMuted) {
            const granted = await this.audioAdapter.RequestMicrophonePermission();
            if (!this.isCurrentEpoch(epoch)) {
                return null;
            }
            if (!granted) {
                await this.failStart(new Error('Microphone permission was not granted.'), epoch);
                return null;
            }
        }
        if (!this.isCurrentEpoch(epoch)) {
            return null;
        }
        const audioToken = {};
        this.activeAudioToken = audioToken;
        const defaultRemoteVolume = this.sessionMode === 'join' || this.voiceResponsesEnabledSubject.value ? 1 : 0;
        await this.audioAdapter.ConfigureAudioSession(audioToken, {
            DefaultRoute: this.audioRouteSubject.value,
            RemoteVolume: defaultRemoteVolume,
        });
        if (!this.isCurrentEpoch(epoch)) {
            await this.releaseAudioToken(audioToken);
            return null;
        }
        return audioToken;
    }

    private async connectLiveKitRoom(
        serverUrl: string,
        token: string,
        options: { DisplayName?: string; EnableMicrophone: boolean; EnableCamera: boolean },
        epoch: number,
        audioToken: object,
        bridgeId: string | null,
    ): Promise<boolean> {
        if (!this.isCurrentEpoch(epoch)) {
            await this.abortCancelledStart(audioToken, bridgeId);
            return false;
        }

        EnsureLiveKitGlobalsRegistered();
        this.detachController();

        const controller = this.roomControllerFactory();
        this.controller = controller;
        this.wireController(controller, epoch);

        try {
            // Connect with mic/camera initially off so a mid-Connect hangup (EndSession / agent
            // switch) can never race into enabling a hot microphone after teardown.
            await controller.Connect(serverUrl, token, {
                DisplayName: options.DisplayName,
                EnableMicrophone: false,
                EnableCamera: false,
            });
            if (!this.isCurrentEpoch(epoch)) {
                await this.abortCancelledConnect(controller, audioToken, bridgeId);
                return false;
            }
            if (options.EnableMicrophone) {
                await controller.SetMicrophoneEnabled(true);
                if (!this.isCurrentEpoch(epoch)) {
                    await this.abortCancelledConnect(controller, audioToken, bridgeId);
                    return false;
                }
            }
            if (options.EnableCamera) {
                await controller.SetCameraEnabled(true);
                if (!this.isCurrentEpoch(epoch)) {
                    await this.abortCancelledConnect(controller, audioToken, bridgeId);
                    return false;
                }
            }
            await this.audioAdapter.SelectAudioRoute(this.audioRouteSubject.value);
            if (!this.isCurrentEpoch(epoch)) {
                await this.abortCancelledConnect(controller, audioToken, bridgeId);
                return false;
            }
            this.hasBeenConnected = true;
            this.syncFromRoomState(controller.State);
            return true;
        } catch (err) {
            if (!this.isCurrentEpoch(epoch)) {
                await this.abortCancelledConnect(controller, audioToken, bridgeId);
                return false;
            }
            const error = err instanceof Error ? err : new Error(String(err));
            return this.failStart(error, epoch);
        }
    }

    private wireController(controller: ILiveKitRoomController, epoch: number): void {
        this.subscriptions.push(
            controller.State$.subscribe((state) => {
                if (this.isCurrentEpoch(epoch)) {
                    this.syncFromRoomState(state);
                }
            }),
        );

        if (controller.Captions$) {
            this.subscriptions.push(
                controller.Captions$.subscribe((segment) => {
                    if (this.isCurrentEpoch(epoch)) {
                        this.ingestCaptionSegment(segment);
                    }
                }),
            );
        }

        this.eventUnsubscribers.push(
            controller.Events.On('dataReceived', (msg) => {
                if (this.isCurrentEpoch(epoch)) {
                    this.handleDataMessage(msg);
                }
            }),
            controller.Events.On('error', (err) => {
                if (this.isCurrentEpoch(epoch)) {
                    this.handleRoomError(err);
                }
            }),
            controller.Events.On('disconnected', ({ Reason }) => {
                if (this.isCurrentEpoch(epoch)) {
                    this.handleRoomDisconnected(Reason);
                }
            }),
        );
    }

    private syncFromRoomState(state: LiveKitRoomState): void {
        this.roomStateSubject.next(state);
        this.isMutedSubject.next(!state.LocalMedia.MicrophoneEnabled);
        this.isCameraEnabledSubject.next(state.LocalMedia.CameraEnabled);

        if (state.Status === 'connected') {
            this.hasBeenConnected = true;
            this.applyRemoteAudioVolumes(state, this.voiceResponsesEnabledSubject.value ? 1 : 0);
            this.updateAvatarNoticeFromState(state);
        }

        const nextStatus = this.deriveConnectionState(state);
        if (nextStatus !== this.connectionStateSubject.value) {
            this.connectionStateSubject.next(nextStatus);
        }
    }

    private deriveConnectionState(state: LiveKitRoomState): MobileVoiceConnectionState {
        switch (state.Status) {
            case 'connecting':
                return 'connecting';
            case 'reconnecting':
                return 'reconnecting';
            case 'error':
                return 'error';
            case 'disconnected':
                return this.hasBeenConnected ? 'closed' : this.connectionStateSubject.value;
            case 'idle':
                return this.connectionStateSubject.value === 'connecting' ? 'connecting' : 'idle';
            case 'connected':
                return this.deriveConnectedAgentState(state);
        }
    }

    private deriveConnectedAgentState(state: LiveKitRoomState): MobileVoiceConnectionState {
        const agents = state.Remote.filter((p) => isAgentParticipant(p));
        for (const agent of agents) {
            const attrState = ReadAgentStateAttribute(agent.Attributes);
            if (attrState === 'speaking') return 'speaking';
            if (attrState === 'thinking') return 'thinking';
            if (agent.IsSpeaking) return 'speaking';
        }
        return 'listening';
    }

    private updateAvatarNoticeFromState(state: LiveKitRoomState): void {
        const audioOnlyAgent = state.Remote.find((p) => isAgentParticipant(p) && p.AvatarAudioOnly);
        if (!audioOnlyAgent?.AvatarAudioOnly) {
            return;
        }
        const nextNotice: RealtimeAvatarNotice = {
            Reason: audioOnlyAgent.AvatarAudioOnly.Reason ?? null,
        };
        if (this.avatarNoticeSubject.value?.Reason !== nextNotice.Reason) {
            this.avatarNoticeSubject.next(nextNotice);
        }
    }

    private ingestCaptionSegment(segment: LiveKitCaptionSegment): void {
        const text = segment.Text.trim();
        if (!text) {
            return;
        }
        const state = this.roomStateSubject.value;
        const role = resolveCaptionRole(segment.SpeakerIdentity, state);
        const speakerName = resolveCaptionSpeakerName(segment, role, state);
        const entry: MobileVoiceCaption = {
            Id: segment.SegmentId,
            Role: role,
            SpeakerName: speakerName,
            Text: text,
            IsFinal: segment.IsFinal,
            TimestampMs: segment.StartTimeMs,
        };
        this.upsertCaption(entry);
    }

    private handleDataMessage(msg: LiveKitDataMessage): void {
        if (IsCallControlTopic(msg.Topic)) {
            this.handleCallControlMessage(msg);
            return;
        }
        const trimmed = msg.Text.trim();
        if (!trimmed.startsWith('{')) {
            return;
        }
        try {
            const parsed = JSON.parse(trimmed) as {
                type?: string;
                kind?: string;
                text?: string;
                Text?: string;
                role?: string;
                Role?: string;
                isFinal?: boolean;
                IsFinal?: boolean;
                id?: string;
                SegmentId?: string;
            };
            const tag = (parsed.type ?? parsed.kind ?? '').toLowerCase();
            if (!tag.includes('transcript') && !tag.includes('caption')) {
                return;
            }
            const body = (parsed.text ?? parsed.Text ?? '').trim();
            if (!body) {
                return;
            }
            const rawRole = (parsed.role ?? parsed.Role ?? '').toLowerCase();
            const role: MobileVoiceCaption['Role'] =
                rawRole === 'user'
                    ? 'User'
                    : rawRole === 'agent' || rawRole === 'assistant'
                      ? 'Agent'
                      : resolveCaptionRole(msg.FromIdentity, this.roomStateSubject.value);
            this.upsertCaption({
                Id: parsed.id ?? parsed.SegmentId ?? `data-${msg.ReceivedAt}`,
                Role: role,
                SpeakerName: msg.FromDisplayName ?? (role === 'User' ? 'You' : 'Agent'),
                Text: body,
                IsFinal: parsed.isFinal ?? parsed.IsFinal ?? true,
                TimestampMs: msg.ReceivedAt,
            });
        } catch {
            // Non-JSON or unrelated data-channel payload.
        }
    }

    private handleCallControlMessage(msg: LiveKitDataMessage): void {
        // Security: only honor server-originated packets (empty FromIdentity) or agent bots;
        // never let another human participant spoof EndVoiceCall / StopCamera / StopScreenShare.
        const isAuthorized = !msg.FromIdentity || IsAgentParticipantIdentity(msg.FromIdentity);
        if (!isAuthorized) {
            return;
        }
        const command = ParseCallControlMessage(msg.Text);
        if (!command) {
            return;
        }
        switch (command.Action) {
            case 'EndVoiceCall':
                this.scheduleDeferredEndCall(command.Reason);
                break;
            case 'StopCamera':
                void this.SetCameraEnabled(false);
                break;
            case 'StopScreenShare':
                void this.controller?.SetScreenShareEnabled?.(false);
                break;
        }
    }

    private upsertCaption(incoming: MobileVoiceCaption): void {
        const current = this.captionsSubject.value;
        const idx = current.findIndex((item) => item.Id === incoming.Id);
        const updated =
            idx >= 0
                ? current.map((item, i) => (i === idx ? incoming : item))
                : [...current, incoming];
        const bounded =
            updated.length > MAX_MOBILE_CAPTIONS
                ? updated.slice(updated.length - MAX_MOBILE_CAPTIONS)
                : updated;
        this.captionsSubject.next(bounded);
    }

    private handleRoomError(err: LiveKitRoomError): void {
        if (err.Kind === 'connect') {
            this.lastSessionError = err.Message;
            this.connectionStateSubject.next('error');
        }
    }

    /**
     * Defers agent-initiated hangup until the agent finishes speaking its goodbye and remote audio
     * playout drains (+ {@link END_CALL_DRAIN_GRACE_MS}), bounded by {@link END_CALL_MAX_WAIT_MS}.
     * Cancelled immediately on manual {@link EndSession} or starting a new session.
     */
    private scheduleDeferredEndCall(reason?: string): void {
        if (this.pendingEndCall) {
            return;
        }
        const targetEpoch = this.startEpoch;
        const pending = {
            Epoch: targetEpoch,
            Reason: reason,
            DrainTimer: null as ReturnType<typeof setTimeout> | null,
            MaxTimer: null as ReturnType<typeof setTimeout> | null,
            StateSub: null as Subscription | null,
        };
        this.pendingEndCall = pending;

        let sawSpeaking = this.isAgentActivelySpeaking();

        const finish = (): void => {
            if (this.pendingEndCall !== pending || !this.isCurrentEpoch(targetEpoch)) {
                return;
            }
            this.clearPendingEndCall();
            void this.EndSession().then(() => {
                this.onCallEndedByAgent?.(reason);
            });
        };

        const waitForAudioDrain = (): void => {
            if (this.pendingEndCall !== pending || !this.isCurrentEpoch(targetEpoch)) {
                return;
            }
            if (this.isAgentActivelySpeaking()) {
                pending.DrainTimer = setTimeout(waitForAudioDrain, END_CALL_AUDIO_POLL_MS);
                return;
            }
            finish();
        };

        const evaluateSpeakingState = (): void => {
            if (this.pendingEndCall !== pending || !this.isCurrentEpoch(targetEpoch)) {
                return;
            }
            if (this.isAgentActivelySpeaking()) {
                sawSpeaking = true;
                if (pending.DrainTimer) {
                    clearTimeout(pending.DrainTimer);
                    pending.DrainTimer = null;
                }
            } else if (sawSpeaking && !pending.DrainTimer) {
                pending.DrainTimer = setTimeout(waitForAudioDrain, END_CALL_DRAIN_GRACE_MS);
            }
        };

        pending.StateSub = this.roomStateSubject.subscribe(() => {
            evaluateSpeakingState();
        });
        pending.MaxTimer = setTimeout(finish, END_CALL_MAX_WAIT_MS);
    }

    private isAgentActivelySpeaking(): boolean {
        const agents = this.roomStateSubject.value.Remote.filter((p) => isAgentParticipant(p));
        return agents.some((agent) => {
            if (ReadAgentStateAttribute(agent.Attributes) === 'speaking') {
                return true;
            }
            // Prefer the un-debounced livekit-client Raw.isSpeaking flag when present so
            // LiveKitRoomController's 1.5s visual ring hold does not delay hangup after silence.
            const liveSpeaking = agent.Raw ? Boolean(agent.Raw.isSpeaking) : agent.IsSpeaking;
            return liveSpeaking || (agent.AudioLevel ?? 0) > END_CALL_AUDIO_ACTIVE_THRESHOLD;
        });
    }

    private clearPendingEndCall(): void {
        const pending = this.pendingEndCall;
        if (!pending) {
            return;
        }
        this.pendingEndCall = null;
        if (pending.DrainTimer) {
            clearTimeout(pending.DrainTimer);
        }
        if (pending.MaxTimer) {
            clearTimeout(pending.MaxTimer);
        }
        pending.StateSub?.unsubscribe();
    }

    private handleRoomDisconnected(reason: LiveKitDisconnectReason): void {
        if (this.pendingEndCall) {
            const pendingReason = this.pendingEndCall.Reason;
            this.clearPendingEndCall();
            void this.EndSession().then(() => {
                this.onCallEndedByAgent?.(pendingReason);
            });
            return;
        }
        const explanation = DescribeLiveKitDisconnect(reason);
        if (explanation) {
            this.lastSessionError = explanation;
            this.connectionStateSubject.next('error');
        } else {
            this.connectionStateSubject.next('closed');
        }
        this.avatarNoticeSubject.next(null);
    }

    private applyRemoteAudioVolumes(state: LiveKitRoomState, agentVolume: number): void {
        for (const participant of state.Remote) {
            const targetVolume = isAgentParticipant(participant) ? agentVolume : 1;
            const pub = participant.Raw?.getTrackPublication?.(Track.Source.Microphone);
            const track = (pub?.audioTrack ?? pub?.track) as AdjustableRemoteAudioTrack | undefined;
            if (!track) {
                continue;
            }
            if (typeof track.setVolume === 'function') {
                track.setVolume(targetVolume);
            } else if (track.mediaStreamTrack) {
                track.mediaStreamTrack.enabled = targetVolume > 0;
            }
        }
    }

    private async refreshAgentsInRoom(roomName: string, epoch?: number): Promise<void> {
        try {
            const listed = await this.binding.GetRoomAgents(roomName);
            if (epoch !== undefined && !this.isCurrentEpoch(epoch)) {
                return;
            }
            this.agentsInRoomSubject.next(MergeAgentsInRoom(this.agentsInRoomSubject.value, listed));
        } catch {
            // Non-fatal in Meet mode; roster still reflects LiveKit participants.
        }
    }

    private resolveModelDisplayInfo(
        models: readonly RealtimeModelVoices[],
        preferredModelId: string | null,
        preferredVoiceId: string | null,
    ): MobileVoiceModelInfo | null {
        if (models.length === 0) {
            return null;
        }
        const matchedModel = preferredModelId
            ? models.find((m) => UUIDsEqual(m.ModelID, preferredModelId)) ?? models[0]
            : models[0];
        const matchedVoice = preferredVoiceId
            ? matchedModel.Voices.find((v) => v.ID.toLowerCase() === preferredVoiceId.toLowerCase()) ?? matchedModel.Voices[0]
            : matchedModel.Voices[0];
        return {
            ModelId: matchedModel.ModelID,
            ModelName: matchedModel.ModelName,
            VoiceId: matchedVoice?.ID ?? preferredVoiceId,
            VoiceName: matchedVoice?.Name ?? matchedVoice?.ID ?? preferredVoiceId,
        };
    }

    private async failStart(error: Error, epoch: number): Promise<boolean> {
        if (!this.isCurrentEpoch(epoch)) {
            return false;
        }
        const bridgeId = this.activeSessionBridgeId;
        this.activeSessionBridgeId = null;
        this.lastStartError = error;
        this.lastSessionError = error.message;
        await this.cleanupTransportAndAudio();
        if (bridgeId) {
            await this.stopBridgeBestEffort(bridgeId);
        }
        if (this.isCurrentEpoch(epoch)) {
            this.connectionStateSubject.next('error');
        }
        return false;
    }

    private async abortCancelledStart(audioToken: object, bridgeId: string | null): Promise<void> {
        await this.releaseAudioToken(audioToken);
        if (bridgeId) {
            await this.stopBridgeBestEffort(bridgeId);
        }
    }

    private async abortCancelledConnect(
        controller: ILiveKitRoomController,
        audioToken: object,
        bridgeId: string | null,
    ): Promise<void> {
        if (this.controller === controller) {
            this.detachController();
        }
        await this.disposeController(controller);
        await this.releaseAudioToken(audioToken);
        if (bridgeId && this.activeSessionBridgeId === bridgeId) {
            this.activeSessionBridgeId = null;
            await this.stopBridgeBestEffort(bridgeId);
        }
    }

    private async stopBridgeBestEffort(bridgeId: string): Promise<void> {
        try {
            await this.binding.StopAgentSession(bridgeId);
        } catch {
            // Best-effort server bridge teardown.
        }
    }

    private async disposeController(ctrl: ILiveKitRoomController): Promise<void> {
        try {
            await ctrl.Disconnect(true);
        } catch {
            // Ignore disconnect errors during teardown.
        }
        ctrl.Dispose();
    }

    private async releaseAudioToken(audioToken: object): Promise<void> {
        if (this.activeAudioToken === audioToken) {
            this.activeAudioToken = null;
        }
        await this.audioAdapter.ResetAudioSession(audioToken);
    }

    private async performEndSession(options: { EndRoomForEveryone?: boolean }): Promise<void> {
        const bridgeId = this.activeSessionBridgeId;
        const roomName = this.activeRoomName;
        const mode = this.sessionMode;
        this.activeSessionBridgeId = null;
        this.activeRoomName = null;

        await this.cleanupTransportAndAudio();

        if (options.EndRoomForEveryone && roomName) {
            try {
                await this.binding.EndMeetingOrRoom({ RoomName: roomName });
            } catch {
                // Best-effort server room cleanup on hangup.
            }
        } else if (mode === 'agent' && bridgeId) {
            await this.stopBridgeBestEffort(bridgeId);
        }

        this.avatarNoticeSubject.next(null);
        if (this.isSessionClosed && this.connectionStateSubject.value !== 'error') {
            this.connectionStateSubject.next('closed');
        }
    }

    private async cleanupTransportAndAudio(): Promise<void> {
        const ctrl = this.controller;
        this.detachController();
        if (ctrl) {
            await this.disposeController(ctrl);
        }
        if (this.activeAudioToken) {
            const token = this.activeAudioToken;
            this.activeAudioToken = null;
            await this.audioAdapter.ResetAudioSession(token);
        }
    }

    private detachController(): void {
        for (const sub of this.subscriptions) {
            sub.unsubscribe();
        }
        this.subscriptions = [];
        for (const off of this.eventUnsubscribers) {
            off();
        }
        this.eventUnsubscribers = [];
        this.controller = null;
    }
}

function isAgentParticipant(participant: LiveKitParticipantView): boolean {
    return participant.Role === 'agent' || IsAgentParticipantIdentity(participant.Identity);
}

function resolveCaptionRole(
    speakerIdentity: string | undefined,
    state: LiveKitRoomState,
): MobileVoiceCaption['Role'] {
    if (!speakerIdentity) {
        return 'Agent';
    }
    if (state.Local?.Identity && speakerIdentity === state.Local.Identity) {
        return 'User';
    }
    const remote = state.Remote.find((p) => p.Identity === speakerIdentity);
    if (remote) {
        return isAgentParticipant(remote) ? 'Agent' : 'Participant';
    }
    return IsAgentParticipantIdentity(speakerIdentity) ? 'Agent' : 'Participant';
}

function resolveCaptionSpeakerName(
    segment: LiveKitCaptionSegment,
    role: MobileVoiceCaption['Role'],
    state: LiveKitRoomState,
): string {
    if (role === 'User') {
        return 'You';
    }
    if (segment.SpeakerName && segment.SpeakerName.trim().length > 0) {
        return segment.SpeakerName.trim();
    }
    const remote = segment.SpeakerIdentity
        ? state.Remote.find((p) => p.Identity === segment.SpeakerIdentity)
        : undefined;
    if (remote?.DisplayName) {
        return remote.DisplayName;
    }
    return role === 'Agent' ? 'Agent' : 'Participant';
}
