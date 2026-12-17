import { RegisterClass } from '@memberjunction/global';
import { ClientRealtimeSessionConfig, JSONObject } from '@memberjunction/ai';
import { RealtimeAudioMeter } from '../audio/audioMeter';
import { BaseRealtimeClient, RealtimeClientReconnectContext, ToProviderSessionConfig } from '../generic/baseRealtimeClient';
import {
    OpenAIProtocolRealtimeClient,
    OpenAIProtocolClientEvent,
} from '../generic/openAIProtocolClient';

// ── Structural transport seams (typed subsets of the DOM WebRTC objects) ──────
// Real `RTCDataChannel` / `RTCPeerConnection` / `HTMLAudioElement` instances satisfy
// these structurally; unit tests implement them with fakes so NO network and NO
// WebRTC stack is required (mirrors the IOpenAIRealtimeConnection seam used by the
// server-side OpenAIRealtime driver tests).

/** The subset of `RTCDataChannel` this client uses. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IRealtimeDataChannel {
    /** The channel's connection state (`'open'` once usable). */
    readonly readyState: RTCDataChannelState;
    onopen: ((event: Event) => void) | null;
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: Event) => void) | null;
    onclose: ((event: Event) => void) | null;
    send(data: string): void;
    close(): void;
}

/** The subset of `RTCRtpSender` this client uses: moving a sender to another microphone track. */
export interface IRealtimeRtpSender {
    replaceTrack(track: MediaStreamTrack | null): Promise<void>; // case-violation-ok-legacy-back-compat: the platform's RTCRtpSender name, so a real sender satisfies this interface
}

/** The subset of `RTCPeerConnection` this client uses. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IRealtimePeerConnection {
    ontrack: ((event: RTCTrackEvent) => void) | null;
    /** The aggregate ICE/DTLS state; `'disconnected'` and `'failed'` are how a lost network path shows up. */
    readonly connectionState: RTCPeerConnectionState;
    onconnectionstatechange: ((event: Event) => void) | null;
    addTrack(track: MediaStreamTrack, stream: MediaStream): IRealtimeRtpSender;
    createDataChannel(label: string): IRealtimeDataChannel;
    createOffer(): Promise<RTCSessionDescriptionInit>;
    setLocalDescription(description: RTCSessionDescriptionInit): Promise<void>;
    setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void>;
    close(): void;
}

/** The subset of the hidden `<audio>` sink element this client uses. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IRealtimeAudioSink {
    srcObject: MediaProvider | null;
    remove(): void;
}

/**
 * OpenAI implementation of {@link BaseRealtimeClient}: a **browser-direct** WebRTC
 * connection to OpenAI's Realtime API, authenticated with the server-minted ephemeral
 * client secret.
 *
 * Registered with the ClassFactory under the key `'openai'` — the `Provider` string the
 * server's `OpenAIRealtime` driver stamps on its `ClientRealtimeSessionConfig` — so hosts
 * resolve it without referencing this class directly.
 *
 * The OpenAI-protocol brain (event translation, response state machine, narration-kind
 * tagging, tool-result queueing, the outbound actions) lives in the shared
 * {@link OpenAIProtocolRealtimeClient}; this class owns only the WebRTC transport:
 * - Connect: mic tracks → peer connection, remote audio → hidden `<audio>` sink, the
 *   `'oai-events'` data channel, and the GA SDP handshake (see {@link performSdpHandshake}).
 * - Audible-playback tracking ({@link IsAudioPlaying}) from the provider-managed
 *   `output_audio_buffer.*` events (this transport does NOT own playback — the peer
 *   connection plays the remote track).
 * - The remote-stream APIs a host uses to mix the agent's voice into a recording.
 */
@RegisterClass(BaseRealtimeClient, 'openai')
export class OpenAIRealtimeClient extends OpenAIProtocolRealtimeClient {
    /**
     * How long the peer connection may stay `'disconnected'` before the call is treated as lost. The state can heal on
     * its own (a short Wi-Fi blip), so it is not acted on at once; a network path that is really gone either stays
     * `'disconnected'` past this or turns `'failed'`, which is acted on at once.
     */
    public static readonly PEER_DISCONNECTED_GRACE_MS = 5_000;

    // ── Transport ──────────────────────────────────────────────────────────────
    private peerConnection: IRealtimePeerConnection | null = null;
    /** The senders carrying the mic tracks, kept so {@link ReplaceMicrophone} can move them to a new track. */
    private micSenders: IRealtimeRtpSender[] = [];
    /** Protected so test subclasses can inspect/inject; production code treats it as private. */
    protected dataChannel: IRealtimeDataChannel | null = null;
    private remoteAudioEl: IRealtimeAudioSink | null = null;
    /**
     * The server-built session config applied verbatim via `session.update` when the data
     * channel opens. Protected so test subclasses can seed it without a full Connect.
     */
    protected sessionConfig: JSONObject | null = null;
    /**
     * True while the model's audio is audibly PLAYING in the browser (WebRTC
     * `output_audio_buffer` started/stopped). Distinct from `responseActive` —
     * generation finishes ahead of playback.
     */
    private audioPlaying = false;
    /** Running while the current peer connection is `'disconnected'`; see {@link PEER_DISCONNECTED_GRACE_MS}. */
    private disconnectedGraceTimer: ReturnType<typeof setTimeout> | null = null;

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return 3600;
    }

    // ── BaseRealtimeClient: connection lifecycle ───────────────────────────────

    /**
     * Opens the client-direct OpenAI Realtime WebRTC connection: mic tracks onto a peer
     * connection, a hidden remote-audio sink, the `'oai-events'` data channel, and the SDP
     * handshake. `config.SessionConfig` is applied verbatim via `session.update` once the
     * data channel opens; the client reports `'listening'` at that point.
     */
    public async Connect(config: ClientRealtimeSessionConfig, micStream: MediaStream): Promise<void> {
        this.AssertTransportSupported(config);
        this.ApplySessionConfigTiming(config);
        this.sessionConfig = config.SessionConfig;
        this.micStream = micStream;
        this.setState('connecting');

        const pc = this.createPeerConnection();
        this.peerConnection = pc;
        pc.onconnectionstatechange = () => this.handlePeerConnectionState(pc);
        this.attachMicrophone(pc, micStream);
        this.attachRemoteAudio(pc);
        this.adoptDataChannel(pc.createDataChannel('oai-events'));
        // Audio-activity capability (base obligation #9): user side meters the mic stream
        // now; the agent side attaches when the remote track arrives (attachRemoteAudio's
        // ontrack). Null-safe — no-WebAudio environments leave the session un-metered.
        this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));

        await this.performSdpHandshake(pc, config.EphemeralToken);
        this.setState('connected');
    }

    /**
     * Moves the mic senders and the input meter to the stream's current tracks (obligation #10).
     * `replaceTrack` needs no renegotiation, so the call carries on.
     */
    public async ReplaceMicrophone(micStream: MediaStream): Promise<void> {
        if (this.micSenders.length === 0) {
            return;
        }
        const tracks = micStream.getAudioTracks();
        if (tracks.length === 0) {
            throw new Error('The microphone stream has no audio track.');
        }
        await Promise.all(this.micSenders.map((sender, index) => sender.replaceTrack(tracks[index] ?? null)));
        this.micStream = micStream;
        this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));
    }

    /**
     * Tears down the channel, peer connection, mic tracks, and audio sink, resets the
     * response state machine, and emits a final `'closed'` (unless already `'error'`).
     */
    public async Disconnect(): Promise<void> {
        this.DisposeReconnectTimers();
        this.clearDisconnectedGrace();
        this.closeAudioMeters();
        this.micStream?.getTracks().forEach((t) => t.stop());
        this.micStream = null;
        this.micSenders = [];

        if (this.dataChannel) {
            try { this.dataChannel.close(); } catch { /* already closing */ }
            this.dataChannel = null;
        }
        if (this.peerConnection) {
            this.peerConnection.onconnectionstatechange = null;
            try { this.peerConnection.close(); } catch { /* already closing */ }
            this.peerConnection = null;
        }
        if (this.remoteAudioEl) {
            this.remoteAudioEl.srcObject = null;
            this.remoteAudioEl.remove();
            this.remoteAudioEl = null;
        }
        // Drops the stream and the session-scoped host handlers (must not survive a reused instance).
        this.clearRemoteMediaStream();

        this.sessionConfig = null;
        this.resetResponseState();
        this.audioPlaying = false;
        if (this.currentState !== 'error') {
            this.setState('closed');
        }
    }

    /**
     * Performs an in-place WebRTC peer-connection and data-channel swap on duration expiry
     * while preserving the existing `micStream` and hidden `<audio>` sink.
     */
    protected override async Reconnect(context: RealtimeClientReconnectContext): Promise<void> {
        if (!this.micStream) {
            throw new Error('OpenAIRealtimeClient: cannot reconnect without an active microphone stream');
        }
        if (context.Abandoned) {
            throw new Error('OpenAIRealtimeClient: reconnect attempt abandoned');
        }
        if (context.Credential.SessionConfig !== undefined) {
            this.sessionConfig = context.Credential.SessionConfig;
        }

        const prevPc = this.peerConnection;
        const prevDc = this.dataChannel;

        const nextPc = this.createPeerConnection();
        const nextSenders = this.micStream.getAudioTracks().map((track) => nextPc.addTrack(track, this.micStream!));
        if (!this.IsListenOnly && !this.remoteAudioEl) {
            this.remoteAudioEl = this.createAudioSink();
        }
        let pendingRemoteStream: MediaStream | null = null;
        nextPc.ontrack = (e: RTCTrackEvent) => {
            if (this.IsListenOnly || context.Abandoned || !e.streams[0]) {
                return;
            }
            if (this.peerConnection === nextPc && this.remoteAudioEl) {
                this.remoteAudioEl.srcObject = e.streams[0];
                this.publishRemoteMediaStream(e.streams[0]);
                this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(e.streams[0]));
            } else {
                pendingRemoteStream = e.streams[0];
            }
        };

        const nextDc = nextPc.createDataChannel('oai-events');
        let openDc: (() => void) | null = null;
        let failDc: ((error: Error) => void) | null = null;
        const dcOpened = new Promise<void>((resolve, reject) => {
            openDc = resolve;
            failDc = reject;
        });
        dcOpened.catch(() => undefined);

        const onAbort = () => {
            failDc?.(new Error('OpenAIRealtimeClient: reconnect attempt aborted'));
            try { nextDc.close(); } catch { /* ignore */ }
            try { nextPc.close(); } catch { /* ignore */ }
        };
        if (context.Signal.aborted) {
            onAbort();
            throw new Error('OpenAIRealtimeClient: reconnect attempt aborted');
        }
        context.Signal.addEventListener('abort', onAbort, { once: true });

        nextDc.onopen = () => {
            openDc?.();
        };
        nextDc.onmessage = (e: MessageEvent) => {
            if (this.dataChannel === nextDc) {
                this.handleProtocolMessage(String(e.data));
            }
        };
        // Each handler fails this attempt while it is in flight, and once the swap adopts the new transport it is the
        // live call's transport, so a later loss goes through the same handling as the first connection's.
        nextDc.onerror = (e: Event) => {
            failDc?.(new Error(`Data channel error: ${String(e)}`));
            this.handleChannelError(nextDc, e);
        };
        nextDc.onclose = () => {
            failDc?.(new Error('OpenAI data channel closed during reconnect'));
            this.handleChannelClose(nextDc);
        };
        nextPc.onconnectionstatechange = () => {
            if (nextPc.connectionState === 'failed') {
                failDc?.(new Error('OpenAI peer connection failed during reconnect'));
            }
            this.handlePeerConnectionState(nextPc);
        };

        try {
            await this.performSdpHandshake(nextPc, context.Credential.EphemeralToken);
            if (nextDc.readyState !== 'open') {
                await dcOpened;
            }
            if (context.Abandoned) {
                throw new Error('OpenAIRealtimeClient: reconnect attempt abandoned after open');
            }
        } catch (err) {
            nextDc.onopen = null;
            nextDc.onmessage = null;
            nextDc.onerror = null;
            nextDc.onclose = null;
            nextPc.ontrack = null;
            nextPc.onconnectionstatechange = null;
            try { nextDc.close(); } catch { /* ignore */ }
            try { nextPc.close(); } catch { /* ignore */ }
            throw err;
        } finally {
            context.Signal.removeEventListener('abort', onAbort);
        }

        if (prevDc) {
            prevDc.onopen = null;
            prevDc.onmessage = null;
            prevDc.onerror = null;
            prevDc.onclose = null;
        }
        if (prevPc) {
            prevPc.ontrack = null;
            prevPc.onconnectionstatechange = null;
        }
        // A grace timer still running belongs to the old peer connection.
        this.clearDisconnectedGrace();

        this.peerConnection = nextPc;
        this.dataChannel = nextDc;
        this.micSenders = nextSenders;
        if (pendingRemoteStream && this.remoteAudioEl) {
            this.remoteAudioEl.srcObject = pendingRemoteStream;
            this.publishRemoteMediaStream(pendingRemoteStream);
            this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(pendingRemoteStream));
            pendingRemoteStream = null;
        }
        const answerWasInFlight = this.resetResponseStateForNewConnection();
        this.audioPlaying = false;

        try { prevDc?.close(); } catch { /* already closing */ }
        try { prevPc?.close(); } catch { /* already closing */ }

        this.applySessionConfig(nextDc);
        this.seedConversationAfterMove(context, answerWasInFlight, true);
        this.setState('listening');
    }

    // ── Brain seam implementations (WebRTC transport) ──────────────────────────

    /** @inheritdoc — events flow over the `'oai-events'` data channel once it is open. */
    protected canSendEvents(): boolean {
        return this.dataChannel !== null && this.dataChannel.readyState === 'open';
    }

    /**
     * @inheritdoc
     *
     * Also a peer connection that has not lost its network path: the data channel can read `'open'` long after the
     * path is gone (SCTP keeps waiting), so input sent into it then is lost.
     */
    protected override isTransportUsable(): boolean {
        const state = this.peerConnection?.connectionState;
        return super.isTransportUsable() && state !== 'disconnected' && state !== 'failed' && state !== 'closed';
    }

    /** @inheritdoc */
    protected sendProtocolEvent(event: OpenAIProtocolClientEvent): void {
        this.dataChannel?.send(JSON.stringify(event));
    }

    /**
     * @inheritdoc
     *
     * This transport does NOT own playback (the peer connection plays the remote track), so a
     * cancel asks the provider to stop + clear its managed output buffer via the WebRTC-only
     * `output_audio_buffer.clear` client event — sent only when audio is audibly playing.
     */
    protected stopAudioOutput(): void {
        if (this.audioPlaying) {
            this.sendEvent({ type: 'output_audio_buffer.clear' });
            this.audioPlaying = false;
        }
    }

    /** @inheritdoc — provider-managed playback started (ignored in listen-only mode). */
    protected override onOutputAudioBufferStarted(): void {
        if (this.IsListenOnly) {
            this.audioPlaying = false;
            return;
        }
        this.audioPlaying = true;
    }

    /** @inheritdoc — provider-managed playback stopped/cleared. */
    protected override onOutputAudioBufferStopped(): void {
        this.audioPlaying = false;
        if (this.currentState === 'speaking' && !this.responseActive) {
            this.setState('listening');
        }
    }

    /** @inheritdoc */
    public get IsAudioPlaying(): boolean {
        return this.audioPlaying;
    }

    // ── Overridable creation seams (tests inject fakes — no network / WebRTC) ──

    /** Creates the peer connection. Production returns a real `RTCPeerConnection`. */
    protected createPeerConnection(): IRealtimePeerConnection {
        return new RTCPeerConnection();
    }

    /** Creates a hidden `<audio>` element to play the model's audio output. */
    protected createAudioSink(): IRealtimeAudioSink {
        const el = document.createElement('audio');
        el.autoplay = true;
        el.style.display = 'none';
        document.body.appendChild(el);
        return el;
    }

    /**
     * POSTs the raw SDP offer to OpenAI's Realtime WebRTC endpoint and returns the answer SDP.
     *
     * GA browser flow (confirmed against the OpenAI Realtime WebRTC guide): POST to
     * `https://api.openai.com/v1/realtime/calls` with **no** query params and **no**
     * `OpenAI-Beta` header. The ephemeral client secret already encodes the model + session
     * config (set server-side at mint), so the browser must not specify the model — passing
     * `?model=` returns an empty 400. The answer comes back as raw `application/sdp`.
     *
     * @param offerSdp The local SDP offer.
     * @param ephemeralToken The server-minted ephemeral client secret.
     * @returns The answer SDP.
     */
    protected async postSdpOffer(offerSdp: string, ephemeralToken: string): Promise<string> {
        const response = await fetch('https://api.openai.com/v1/realtime/calls', {
            method: 'POST',
            body: offerSdp,
            headers: {
                Authorization: `Bearer ${ephemeralToken}`,
                'Content-Type': 'application/sdp',
            },
        });

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`OpenAI WebRTC handshake failed (${response.status}): ${detail}`);
        }
        return response.text();
    }

    // ── Connection internals ───────────────────────────────────────────────────

    /** Streams the mic tracks to the provider, keeping their senders. */
    private attachMicrophone(pc: IRealtimePeerConnection, micStream: MediaStream): void {
        this.micSenders = micStream.getAudioTracks().map((track) => pc.addTrack(track, micStream));
    }

    /** Routes the provider's audio track into the hidden `<audio>` sink (skipped in listen-only mode). */
    private attachRemoteAudio(pc: IRealtimePeerConnection): void {
        if (this.IsListenOnly) {
            this.remoteAudioEl = null;
            return;
        }
        this.remoteAudioEl = this.createAudioSink();
        pc.ontrack = (e: RTCTrackEvent) => {
            if (this.remoteAudioEl && e.streams[0]) {
                this.remoteAudioEl.srcObject = e.streams[0];
                // Publish the agent's remote stream so a host can mix it into a recording
                // (see GetRemoteMediaStream) — the track typically lands AFTER recording already
                // began. Playback still flows through the <audio> element.
                this.publishRemoteMediaStream(e.streams[0]);
                // Agent-side audio meter taps the remote stream (obligation #9). The
                // analyser sinks nowhere — playback still flows through the <audio> element.
                this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(e.streams[0]));
            }
        };
    }

    /**
     * Adopts + wires the events data channel: applies the session config and reports
     * `'listening'` on open; translates inbound frames through the shared protocol brain;
     * reports transport errors / closure. Protected so test subclasses can inject a fake
     * channel directly.
     */
    protected adoptDataChannel(channel: IRealtimeDataChannel): void {
        this.dataChannel = channel;
        channel.onopen = () => {
            this.applySessionConfig(channel);
            this.ArmConnectionDurationTimer();
            this.setState('listening');
        };
        channel.onmessage = (e: MessageEvent) => {
            this.handleProtocolMessage(String(e.data));
        };
        channel.onerror = (e: Event) => this.handleChannelError(channel, e);
        channel.onclose = () => this.handleChannelClose(channel);
    }

    /**
     * A data-channel error. Ignored for a channel that is no longer current (the user's End or a swap already let go
     * of it). During a live call it starts the `connection-lost` reconnect, or goes to the reconnect already running;
     * otherwise it is fatal.
     */
    private handleChannelError(channel: IRealtimeDataChannel, e: Event): void {
        if (this.dataChannel !== channel) {
            return;
        }
        if (this.recoverLostTransport(`data channel error: ${String(e)}`)) {
            return;
        }
        this.emitError({ Message: `Data channel error: ${String(e)}`, Fatal: true });
        this.setState('error');
    }

    /**
     * A data-channel close the consumer did not ask for (Disconnect and the swap drop the channel before closing it,
     * so the identity check filters both). During a live call it starts the `connection-lost` reconnect, or goes to the
     * reconnect already running; a channel that closes before the call went live ends the session as `'closed'`.
     */
    private handleChannelClose(channel: IRealtimeDataChannel): void {
        if (this.dataChannel !== channel || this.currentState === 'error') {
            return;
        }
        if (this.recoverLostTransport('data channel closed')) {
            return;
        }
        this.setState('closed');
    }

    /**
     * Watches the current peer connection's state. A lost network path often never closes the data channel (SCTP
     * keeps waiting), so the peer connection's ICE consent checks are the liveness signal: `'failed'` is a loss at
     * once, `'disconnected'` is one once it outlasts {@link PEER_DISCONNECTED_GRACE_MS}, and `'connected'` (healed)
     * or a local `'closed'` stops the grace timer.
     */
    private handlePeerConnectionState(pc: IRealtimePeerConnection): void {
        if (this.peerConnection !== pc) {
            return;
        }
        switch (pc.connectionState) {
            case 'failed':
                this.clearDisconnectedGrace();
                this.handlePeerConnectionLost('peer connection failed');
                break;
            case 'disconnected':
                this.disconnectedGraceTimer ??= setTimeout(() => {
                    this.disconnectedGraceTimer = null;
                    if (this.peerConnection === pc && pc.connectionState === 'disconnected') {
                        this.handlePeerConnectionLost(
                            `peer connection disconnected for ${OpenAIRealtimeClient.PEER_DISCONNECTED_GRACE_MS} ms`
                        );
                    }
                }, OpenAIRealtimeClient.PEER_DISCONNECTED_GRACE_MS);
                break;
            case 'connected':
            case 'closed':
                this.clearDisconnectedGrace();
                break;
            default:
                // 'new' / 'connecting': still setting up (or re-checking candidates), so a running grace timer stays.
                break;
        }
    }

    /**
     * The peer connection lost its network path. During a live call this starts the `connection-lost` reconnect;
     * before that (or when the driver cannot reconnect) the session is unusable, so it ends as a fatal error instead
     * of sitting silent on a dead transport.
     */
    private handlePeerConnectionLost(detail: string): void {
        if (this.recoverLostTransport(detail)) {
            return;
        }
        if (this.currentState === 'error' || this.currentState === 'closed') {
            return;
        }
        this.emitError({ Message: `OpenAI WebRTC ${detail}`, Fatal: true });
        this.setState('error');
    }

    private clearDisconnectedGrace(): void {
        if (this.disconnectedGraceTimer !== null) {
            clearTimeout(this.disconnectedGraceTimer);
            this.disconnectedGraceTimer = null;
        }
    }

    /** Performs the offer/answer SDP exchange (POST seam: {@link postSdpOffer}). */
    private async performSdpHandshake(pc: IRealtimePeerConnection, ephemeralToken: string): Promise<void> {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const answerSdp = await this.postSdpOffer(offer.sdp ?? '', ephemeralToken);
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    }

    /**
     * @inheritdoc
     *
     * This transport keeps the pact in {@link sessionConfig} rather than in the protocol
     * client's `sessionObject` — WebRTC applies it over the data channel, so the base field is
     * never populated here. Without this override a spoken update would find no identity to
     * carry and would send the caller's direction alone, which is the defect the base method
     * documents (#397).
     */
    protected override currentSessionInstructions(): string | null {
        return OpenAIProtocolRealtimeClient.readInstructions(this.sessionConfig);
    }

    /**
     * Sends the server-controlled session config (instructions + tools) as a
     * `session.update` so the co-agent's identity and tool set apply. Skipped when the
     * host supplied no config (e.g. it failed to parse the server payload — the host
     * already logged that; sending an EMPTY `session.update` would be wrong).
     */
    private applySessionConfig(channel: IRealtimeDataChannel): void {
        if (!this.sessionConfig || Object.keys(this.sessionConfig).length === 0) {
            return;
        }
        if (channel.readyState === 'open') {
            channel.send(JSON.stringify({ type: 'session.update', session: ToProviderSessionConfig(this.sessionConfig) }));
        }
    }
}

/**
 * Tree-shaking prevention: bundlers cannot see that {@link OpenAIRealtimeClient} is
 * instantiated dynamically through the ClassFactory, so a consumer must call this no-op
 * to create a static code path that keeps the `@RegisterClass` side effect alive.
 */
export function LoadOpenAIRealtimeClient(): void {
    // intentional no-op — the static import of this module is the point
}
