/**
 * @fileoverview `ExtensionSessionHandoffCoordinator` — Seamless Realtime Voice & Text Session
 * Handoff Coordinator for the MemberJunction Browser Extension.
 *
 * Extends {@link BaseSingleton} from `@memberjunction/global` and implements both session
 * continuity topologies defined in `plans/browser-extension-architecture.md`:
 * - **Topology A (`'topology-a-shared-daemon'`, Recommended Default):** The live `BaseRealtimeClient`
 *   WebRTC/WebSocket connection and microphone `AudioWorklet` reside inside the extension's persistent
 *   Side Panel / Offscreen Audio Document (`offscreen-audio.ts`). When the user is inside MJ Central
 *   or MJ Explorer, the web app attaches to the extension's shared daemon over `chrome.runtime.connect`.
 *   Navigating away to a third-party tab (`portal.azure.com`, `app.hubspot.com`, etc.) produces a
 *   **0ms zero-blip transition** — voice audio and conversation state never drop.
 * - **Topology B (`'topology-b-warm-resume'`, Fallback):** When a session started inside the web tab's
 *   own `RealtimeSessionService` and the user triggers "Continue in Side Panel & Open Portal ->",
 *   transfers an {@link ExtensionSessionHandoffPayload} carrying `SessionID`, `ConversationID`,
 *   `AgentID`, and `ActivePlaybook` so the Side Panel resumes with `LastSessionID` continuity in < 800ms.
 *
 * @module @memberjunction/browser-extension-core
 */

import { BaseSingleton } from '@memberjunction/global';
import { BehaviorSubject, type Observable } from 'rxjs';
import type {
    ExtensionBrandProfile,
    ExtensionRunPrivacyMode,
    ExtensionSessionHandoffAck,
    ExtensionSessionHandoffPayload,
    ExtensionSessionTopology,
} from '../types/extension-types.js';

/**
 * State of the active extension session daemon.
 */
export interface ExtensionDaemonSessionState {
    /** Active topology (`topology-a-shared-daemon` or `topology-b-warm-resume`). */
    Topology: ExtensionSessionTopology;
    /** Active `MJ: AI Agent Sessions` ID (or `LastSessionID` on warm resume). */
    SessionID: string | null;
    /** Resumed from prior session ID when Topology B warm resume occurred. */
    ResumedFromSessionID: string | null;
    /** Active `MJ: Conversations` ID. */
    ConversationID: string | null;
    /** Active `MJ: AI Agents` ID. */
    AgentID: string | null;
    /** Whether the Offscreen/SidePanel WebRTC voice transport is live and uninterrupted. */
    VoiceTransportLive: boolean;
    /** Connected host origin (e.g. `https://central.mycompany.com`) if attached. */
    AttachedHostOrigin: string | null;
    /** Privacy mode propagated to handoff and chat runs (`'EphemeralPayload'` by default). */
    RunPrivacyMode: ExtensionRunPrivacyMode;
    /** Active guided playbook state carried across handoff. */
    ActivePlaybook: ExtensionSessionHandoffPayload['ActivePlaybook'] | null;
    /** Timestamp of the latest handoff or state update. */
    UpdatedAtIso: string;
}

/**
 * Pluggable callback invoked when the Side Panel needs to open or resume a session.
 */
export interface IExtensionSidePanelOpener {
    OpenSidePanel(windowId?: number): Promise<boolean>;
    ResumeSessionWithContinuity?(payload: ExtensionSessionHandoffPayload): Promise<{ NewSessionID: string }>;
}

const INITIAL_DAEMON_STATE: ExtensionDaemonSessionState = {
    Topology: 'topology-a-shared-daemon',
    SessionID: null,
    ResumedFromSessionID: null,
    ConversationID: null,
    AgentID: null,
    VoiceTransportLive: false,
    AttachedHostOrigin: null,
    RunPrivacyMode: 'EphemeralPayload',
    ActivePlaybook: null,
    UpdatedAtIso: new Date().toISOString(),
};

function readRuntimeBrandConfig(): Partial<Pick<ExtensionBrandProfile, 'BrandSlug' | 'Version' | 'RunPrivacyMode'>> {
    const g = globalThis as Record<string, unknown>;
    const raw = g['__MJ_EXTENSION_BRAND_PROFILE__'];
    if (raw && typeof raw === 'object') {
        const record = raw as Record<string, unknown>;
        return {
            BrandSlug: typeof record['BrandSlug'] === 'string' ? record['BrandSlug'] : undefined,
            Version: typeof record['Version'] === 'string' ? record['Version'] : undefined,
            RunPrivacyMode:
                record['RunPrivacyMode'] === 'Standard' || record['RunPrivacyMode'] === 'EphemeralPayload'
                    ? record['RunPrivacyMode']
                    : undefined,
        };
    }
    return {};
}

/**
 * Coordinates Topology A (0ms shared daemon) and Topology B (warm session continuity resume)
 * between MemberJunction web apps and the Browser Extension.
 */
export class ExtensionSessionHandoffCoordinator extends BaseSingleton<ExtensionSessionHandoffCoordinator> {
    private readonly stateSubject = new BehaviorSubject<ExtensionDaemonSessionState>(INITIAL_DAEMON_STATE);
    private sidePanelOpener: IExtensionSidePanelOpener | null = null;
    private extensionVersion = readRuntimeBrandConfig().Version ?? '';
    private brandSlug = readRuntimeBrandConfig().BrandSlug ?? '';
    private defaultRunPrivacyMode: ExtensionRunPrivacyMode =
        readRuntimeBrandConfig().RunPrivacyMode ?? 'EphemeralPayload';
    private handoffGeneration = 0;

    protected constructor() {
        super();
    }

    /**
     * Singleton instance of `ExtensionSessionHandoffCoordinator`.
     */
    public static get Instance(): ExtensionSessionHandoffCoordinator {
        return super.getInstance<ExtensionSessionHandoffCoordinator>();
    }

    /**
     * Observable stream of the active daemon session state.
     */
    public get State$(): Observable<ExtensionDaemonSessionState> {
        return this.stateSubject.asObservable();
    }

    /**
     * Current synchronous snapshot of the daemon session state.
     */
    public get CurrentState(): ExtensionDaemonSessionState {
        return this.stateSubject.getValue();
    }

    /**
     * Configures the Side Panel opener and extension identity metadata.
     */
    public Configure(options: {
        SidePanelOpener?: IExtensionSidePanelOpener | null;
        ExtensionVersion?: string;
        BrandSlug?: string;
        DefaultRunPrivacyMode?: ExtensionRunPrivacyMode;
    }): void {
        if (options.SidePanelOpener !== undefined) {
            this.sidePanelOpener = options.SidePanelOpener;
        }
        if (options.ExtensionVersion) {
            this.extensionVersion = options.ExtensionVersion;
        }
        if (options.BrandSlug) {
            this.brandSlug = options.BrandSlug;
        }
        if (options.DefaultRunPrivacyMode) {
            this.defaultRunPrivacyMode = options.DefaultRunPrivacyMode;
        }
    }

    /**
     * Reserves a monotonic handoff generation token prior to asynchronous initialization work
     * (such as `EnsureAudioDaemonHost`) so superseded requests cannot overwrite newer handoffs.
     */
    public ReserveHandoffGeneration(): number {
        this.handoffGeneration += 1;
        return this.handoffGeneration;
    }

    /**
     * Returns true when `generation` is still the latest reserved or active handoff generation.
     */
    public IsHandoffGenerationCurrent(generation: number): boolean {
        return generation === this.handoffGeneration;
    }

    /**
     * Starts or registers a Topology A shared session daemon inside the Extension's Offscreen/SidePanel host.
     * When the user navigates away from MJ Central/Explorer to an external site, the WebRTC/WebSocket
     * audio connection stays 100% live with 0ms interruption.
     */
    public StartTopologyASharedDaemon(
        params: {
            SessionID: string;
            ConversationID: string;
            AgentID: string;
            HostOrigin?: string;
            VoiceTransportLive?: boolean;
            RunPrivacyMode?: ExtensionRunPrivacyMode;
        },
        options?: { ExpectedGeneration?: number }
    ): ExtensionDaemonSessionState {
        if (options?.ExpectedGeneration !== undefined) {
            if (options.ExpectedGeneration !== this.handoffGeneration) {
                return this.CurrentState;
            }
        } else {
            this.handoffGeneration += 1;
        }
        const privacyMode: ExtensionRunPrivacyMode = params.RunPrivacyMode ?? this.defaultRunPrivacyMode;
        const next: ExtensionDaemonSessionState = {
            Topology: 'topology-a-shared-daemon',
            SessionID: params.SessionID,
            ResumedFromSessionID: null,
            ConversationID: params.ConversationID,
            AgentID: params.AgentID,
            VoiceTransportLive: params.VoiceTransportLive ?? true,
            AttachedHostOrigin: params.HostOrigin ?? null,
            RunPrivacyMode: privacyMode,
            ActivePlaybook: this.CurrentState.ActivePlaybook,
            UpdatedAtIso: new Date().toISOString(),
        };
        this.stateSubject.next(next);
        return next;
    }

    /**
     * Handles an incoming `externally_connectable` handoff or ping request from MJ Central or MJ Explorer.
     */
    public async HandleExternalHandoffRequest(
        payload: ExtensionSessionHandoffPayload,
        options?: { ExpectedGeneration?: number }
    ): Promise<ExtensionSessionHandoffAck> {
        const runtimeConfig = readRuntimeBrandConfig();
        const effectiveBrandSlug = this.brandSlug || runtimeConfig.BrandSlug || '';
        const effectiveVersion = this.extensionVersion || runtimeConfig.Version || '';
        const privacyMode: ExtensionRunPrivacyMode = payload.RunPrivacyMode ?? this.defaultRunPrivacyMode;
        const normalizedPayload: ExtensionSessionHandoffPayload = {
            ...payload,
            RunPrivacyMode: privacyMode,
        };

        let generation: number;
        if (options?.ExpectedGeneration !== undefined) {
            if (options.ExpectedGeneration !== this.handoffGeneration) {
                return {
                    Accepted: false,
                    ActiveTopology: normalizedPayload.Topology,
                    ZeroBlipGuaranteed: false,
                    ExtensionVersion: effectiveVersion,
                    BrandSlug: effectiveBrandSlug,
                    RunPrivacyMode: privacyMode,
                    ErrorMessage: 'Session handoff superseded by a newer request.',
                };
            }
            generation = options.ExpectedGeneration;
        } else {
            generation = ++this.handoffGeneration;
        }

        if (this.sidePanelOpener) {
            await this.sidePanelOpener.OpenSidePanel();
            if (generation !== this.handoffGeneration) {
                return {
                    Accepted: false,
                    ActiveTopology: normalizedPayload.Topology,
                    ZeroBlipGuaranteed: false,
                    ExtensionVersion: effectiveVersion,
                    BrandSlug: effectiveBrandSlug,
                    RunPrivacyMode: privacyMode,
                    ErrorMessage: 'Session handoff superseded by a newer request.',
                };
            }
        }

        const current = this.CurrentState;

        // Case 1: Topology A (0ms Zero-Blip Transition)
        // If the session is already running in the extension's shared daemon (or requested as Topology A),
        // keep the existing WebRTC/WebSocket voice stream alive without reconnecting!
        if (
            normalizedPayload.Topology === 'topology-a-shared-daemon' ||
            (current.VoiceTransportLive && current.SessionID === normalizedPayload.SessionID)
        ) {
            const nextState: ExtensionDaemonSessionState = {
                Topology: 'topology-a-shared-daemon',
                SessionID: normalizedPayload.SessionID,
                ResumedFromSessionID: null,
                ConversationID: normalizedPayload.ConversationID,
                AgentID: normalizedPayload.AgentID,
                VoiceTransportLive: true,
                AttachedHostOrigin: normalizedPayload.HostOrigin,
                RunPrivacyMode: privacyMode,
                ActivePlaybook: normalizedPayload.ActivePlaybook ?? current.ActivePlaybook,
                UpdatedAtIso: new Date().toISOString(),
            };
            this.stateSubject.next(nextState);

            return {
                Accepted: true,
                ActiveTopology: 'topology-a-shared-daemon',
                ZeroBlipGuaranteed: true,
                ExtensionVersion: effectiveVersion,
                BrandSlug: effectiveBrandSlug,
                RunPrivacyMode: privacyMode,
            };
        }

        // Case 2: Topology B (Warm Session Continuity Handoff via LastSessionID)
        let resumedSessionId = normalizedPayload.SessionID;
        if (this.sidePanelOpener?.ResumeSessionWithContinuity) {
            const resumed = await this.sidePanelOpener.ResumeSessionWithContinuity(normalizedPayload);
            if (generation !== this.handoffGeneration) {
                return {
                    Accepted: false,
                    ActiveTopology: 'topology-b-warm-resume',
                    ZeroBlipGuaranteed: false,
                    ExtensionVersion: effectiveVersion,
                    BrandSlug: effectiveBrandSlug,
                    RunPrivacyMode: privacyMode,
                    ErrorMessage: 'Session handoff superseded by a newer request.',
                };
            }
            resumedSessionId = resumed.NewSessionID;
        }

        const nextState: ExtensionDaemonSessionState = {
            Topology: 'topology-b-warm-resume',
            SessionID: resumedSessionId,
            ResumedFromSessionID: normalizedPayload.SessionID,
            ConversationID: normalizedPayload.ConversationID,
            AgentID: normalizedPayload.AgentID,
            VoiceTransportLive: true,
            AttachedHostOrigin: normalizedPayload.HostOrigin,
            RunPrivacyMode: privacyMode,
            ActivePlaybook: normalizedPayload.ActivePlaybook ?? null,
            UpdatedAtIso: new Date().toISOString(),
        };
        this.stateSubject.next(nextState);

        return {
            Accepted: true,
            ActiveTopology: 'topology-b-warm-resume',
            ZeroBlipGuaranteed: false,
            ExtensionVersion: effectiveVersion,
            BrandSlug: effectiveBrandSlug,
            RunPrivacyMode: privacyMode,
        };
    }

    /**
     * Resets the daemon session state (used on session close or unit test teardown).
     */
    public Reset(): void {
        this.handoffGeneration += 1;
        const runtimeConfig = readRuntimeBrandConfig();
        this.brandSlug = runtimeConfig.BrandSlug ?? '';
        this.extensionVersion = runtimeConfig.Version ?? '';
        this.defaultRunPrivacyMode = runtimeConfig.RunPrivacyMode ?? 'EphemeralPayload';
        this.stateSubject.next({
            ...INITIAL_DAEMON_STATE,
            UpdatedAtIso: new Date().toISOString(),
        });
    }
}
