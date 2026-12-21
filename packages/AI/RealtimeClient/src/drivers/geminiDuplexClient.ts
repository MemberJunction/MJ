import {
    DEFAULT_REALTIME_AUDIO_TRACKS,
    RealtimeConnectionSetup,
    type ClientRealtimeSessionConfig,
    type RealtimeReconnectFailureCode,
    type RealtimeSessionError,
    type RealtimeTranscript,
} from '@memberjunction/ai';
import { GeminiDuplexEventProcessor } from '@memberjunction/ai-gemini-live-protocol';
import { RegisterClass } from '@memberjunction/global';
import { RealtimeAudioMeter } from '../audio/audioMeter';
import {
    BaseRealtimeClient,
    REQUESTED_TRACKS_SESSION_KEY,
    type RealtimeClientReconnectContext,
    type RealtimeClientTokenRefreshCallback,
} from '../generic/baseRealtimeClient';
import { MinVideoFrameSpacingMs } from '../media/videoPacing';
import { ReadGeminiRequestedTracks, StartGeminiCamera } from './geminiVideoInput';
import type { IRealtimeAudioSink, IRealtimeDataChannel, IRealtimePeerConnection, IRealtimeRtpSender } from '../generic/realtimeWebRTC';

interface DuplexPeer extends IRealtimePeerConnection {
    ondatachannel?: ((event: RTCDataChannelEvent) => void) | null;
    readonly localDescription?: RTCSessionDescriptionInit | null;
    readonly iceGatheringState?: RTCIceGatheringState;
    onicegatheringstatechange?: ((event: Event) => void) | null;
    readonly sctp?: { readonly maxMessageSize: number } | null;
}

/** The provider keeps one interaction across a series of single-use peer connections. */
interface Interaction {
    id: string;
    token: string;
    events: GeminiDuplexEventProcessor;
    microphone: MediaStream;
    camera?: MediaStream;
}

interface Connection {
    peer: DuplexPeer;
    sender: IRealtimeRtpSender;
    channel: IRealtimeDataChannel & { binaryType?: BinaryType };
    channels: Set<Connection['channel']>;
    setup: RealtimeConnectionSetup;
    complete: RealtimeConnectionSetup;
    abort: AbortController;
    audio?: IRealtimeAudioSink;
    draining?: boolean;
}

// Google's WebRTC guide specifies a 64 KiB fallback until the negotiated SCTP limit is available.
const SCTP_FALLBACK_BYTES = 64 * 1024;
// Reserve headroom inside the SCTP limit beyond the JSON envelope produced by AppendVideo.
const VIDEO_ENVELOPE_SAFETY_MARGIN_BYTES = 256;
// ASCII byte length of the AppendVideo JSON envelope with an empty base64 payload.
const VIDEO_ENVELOPE_OVERHEAD_BYTES = GeminiDuplexEventProcessor.AppendVideo('').length;
// Throttle oversize-frame warnings so a 1 fps feed does not spam the console every second.
const OVERSIZE_VIDEO_WARN_INTERVAL_MS = 10_000;
// Allow terminal usage to arrive on hangup, but never leave a stuck peer holding the call open.
const COMPLETION_WAIT_MS = 1500;

/**
 * Gemini Live Duplex 1 uses Live Interactions. MJAPI has already bound prompt, tools,
 * voice and initial history to this interaction. The peer carries continuous RTP audio
 * (including silence), while the events channel carries control messages and JPEG frames.
 */
@RegisterClass(BaseRealtimeClient, 'gemini-duplex')
export class GeminiDuplexClient extends BaseRealtimeClient {
    private interaction?: Interaction;
    private connection?: Connection;
    private stopCamera?: () => void;
    private readonly pendingResults: string[] = [];
    private lastVideoAt?: number;
    private lastOversizeWarnAt?: number;
    private speaking = false;
    private cancelled = false;
    private closing = false;

    /**
     * Maximum base64 payload bytes that fit inside the current WebRTC SCTP message limit
     * (falling back to 64 KiB until negotiated), minus the `AppendVideo` JSON envelope and safety margin.
     */
    public override get MaxInboundVideoFrameBytes(): number {
        const sctpLimit = this.connection?.peer.sctp?.maxMessageSize || SCTP_FALLBACK_BYTES;
        return Math.max(0, sctpLimit - VIDEO_ENVELOPE_OVERHEAD_BYTES - VIDEO_ENVELOPE_SAFETY_MARGIN_BYTES);
    }

    public get IsBusy(): boolean {
        return this.speaking;
    }

    public get IsAudioPlaying(): boolean {
        return this.speaking && !this.IsListenOnly;
    }

    /** A fresh mint creates a different interaction. This scoped credential is reusable on the original one. */
    public override SetTokenRefreshCallback(_callback: RealtimeClientTokenRefreshCallback | null): void {}

    protected override get DefaultTrustsNativeResumption(): boolean {
        return true;
    }

    public async Connect(config: ClientRealtimeSessionConfig, micStream: MediaStream, cameraStream?: MediaStream): Promise<void> {
        this.AssertTransportSupported(config);
        if (this.interaction) throw new Error('Gemini Duplex is already connected');
        const id = config.SessionConfig?.interactionId;
        if (typeof id !== 'string' || !id || !config.EphemeralToken?.startsWith('auth_tokens/')) {
            throw new Error('Gemini Duplex requires an interaction ID and scoped auth token');
        }
        this.ApplySessionConfigTiming(config);
        const interaction: Interaction = {
            id, token: config.EphemeralToken, microphone: micStream, camera: cameraStream,
            events: new GeminiDuplexEventProcessor({
                OnTranscript: transcript => this.onTranscript(transcript),
                OnToolCall: call => {
                    if (this.closing) return;
                    // Yield without a listening event that would mask the host's busy indicator.
                    this.speaking = false;
                    this.emitToolCall({ CallID: call.CallID, ToolName: call.ToolName, ArgumentsJson: call.Arguments });
                },
                OnUsage: usage => this.emitUsage(usage),
                OnError: error => this.onProviderError(error),
            }),
        };
        this.interaction = interaction;
        this.emitStateChange('connecting');
        this.negotiateTracks(ReadGeminiRequestedTracks(config.SessionConfig[REQUESTED_TRACKS_SESSION_KEY]), [
            ...DEFAULT_REALTIME_AUDIO_TRACKS,
            { Modality: 'video', Direction: 'inbound', Encoding: 'image/jpeg', Rate: 1, RequiresConsent: true, UsageBasis: ['seconds', 'frames'] },
        ], 1);
        try {
            this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));
            await this.open(interaction);
            if (this.interaction === interaction && cameraStream && this.IsTrackEstablished('video', 'inbound')) {
                // Google recommends 640 px camera frames to stay within the data channel message limit.
                this.stopCamera = StartGeminiCamera(this, cameraStream, 640);
            }
        } catch (error) {
            if (this.interaction === interaction && !this.closing) this.release('error');
            throw error;
        }
    }

    /** Overridable WebRTC seam for in-memory tests. */
    protected CreatePeer(): DuplexPeer {
        return new RTCPeerConnection();
    }

    /** The remote audio stream also feeds MJ's recorder and output meter. */
    protected CreateAudioSink(): IRealtimeAudioSink {
        const audio = document.createElement('audio');
        audio.autoplay = true;
        audio.hidden = true;
        document.body.appendChild(audio);
        return audio;
    }

    private createConnection(track: MediaStreamTrack, stream: MediaStream): Connection {
        const peer = this.CreatePeer();
        try {
            return {
                peer, sender: peer.addTrack(track, stream), channel: peer.createDataChannel('events'), channels: new Set(),
                setup: new RealtimeConnectionSetup(), complete: new RealtimeConnectionSetup(), abort: new AbortController(),
            };
        } catch (error) {
            peer.close();
            throw error;
        }
    }

    private async open(interaction: Interaction, signal?: AbortSignal): Promise<void> {
        const track = interaction.microphone.getAudioTracks()[0];
        if (!track) throw new Error('Gemini Duplex requires a microphone audio track');
        const link = this.createConnection(track, interaction.microphone);
        this.connection = link;
        this.wire(link, interaction);
        const abort = () => this.closePeer(link);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            // Bound the entire negotiation including stalled signaling and missing provider acknowledgment.
            void this.negotiate(link, interaction).catch(error => link.setup.Fail(error));
            await link.setup.Wait();
            if (this.connection !== link || this.closing) throw new Error('Gemini Duplex connection closed');
            this.RecordResumptionHandle(interaction.id);
            while (this.pendingResults.length) {
                link.channel.send(this.pendingResults[0]);
                this.pendingResults.shift();
            }
            this.emitStateChange('listening');
        } catch (error) {
            this.closePeer(link);
            throw error;
        } finally {
            signal?.removeEventListener('abort', abort);
        }
    }

    private async negotiate(link: Connection, interaction: Interaction): Promise<void> {
        const { peer, abort } = link;
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        if (abort.signal.aborted) return;
        // Non-trickle ICE. Use the final local description, which includes the gathered candidates.
        if (peer.iceGatheringState && peer.iceGatheringState !== 'complete') {
            await new Promise<void>(resolve => {
                peer.onicegatheringstatechange = () => {
                    if (peer.iceGatheringState === 'complete') resolve();
                };
                abort.signal.addEventListener('abort', () => resolve(), { once: true });
            });
        }
        if (abort.signal.aborted) return;
        const sdp = peer.localDescription?.sdp ?? offer.sdp;
        if (!sdp) throw new Error('Gemini Duplex WebRTC offer is empty');
        const answer = await this.exchangeOffer(interaction, sdp, abort.signal);
        if (abort.signal.aborted) return;
        await peer.setRemoteDescription({ type: 'answer', sdp: answer });
        if (this.connection === link && !link.setup.IsConfirmed) this.emitStateChange('connected');
    }

    private async exchangeOffer(interaction: Interaction, sdp: string, signal: AbortSignal): Promise<string> {
        const url = new URL('https://generativelanguage.googleapis.com/v1beta/interactions/' + encodeURIComponent(interaction.id) + ':webrtc');
        url.searchParams.set('auth_token', interaction.token);
        const response = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ offer_sdp: sdp }), signal, redirect: 'error',
        }).catch(() => { throw new Error('Gemini Duplex WebRTC signaling failed'); });
        if (!response.ok) {
            // A rejected scoped credential cannot be replaced by opening a different interaction.
            const message = `Gemini Duplex WebRTC handshake failed (HTTP ${response.status})`;
            if (!signal.aborted && (response.status === 401 || response.status === 403)) {
                this.onProviderError({ Fatal: true, Message: message });
            }
            throw new Error(message);
        }
        const answer: { answer_sdp?: string } | null = await response.json().catch(() => null);
        if (!answer?.answer_sdp || typeof answer.answer_sdp !== 'string') throw new Error('Gemini Duplex returned no SDP answer');
        return answer.answer_sdp;
    }

    private wire(link: Connection, interaction: Interaction): void {
        const { peer, channel } = link;
        peer.ontrack = event => {
            if (this.connection !== link || this.closing || this.IsListenOnly || event.track.kind !== 'audio') return;
            const stream = event.streams[0] ?? new MediaStream([event.track]);
            link.audio ??= this.CreateAudioSink();
            link.audio.srcObject = stream;
            this.publishRemoteMediaStream(stream);
            this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(stream));
        };
        const lost = () => {
            if (this.connection !== link) return;
            link.complete.Confirm();
            if (!link.setup.IsConfirmed) link.setup.Fail(new Error('Gemini Duplex connection failed before setup'));
            else if (!this.closing) {
                link.draining = true;
                void this.TriggerReconnect('connection-lost');
            }
        };
        // The offer needs a local channel for SCTP. Google can open a second "events"
        // channel and deliver the attachment acknowledgment and all events there.
        this.attachChannel(link, interaction, channel, lost);
        peer.ondatachannel = event => {
            if (this.connection !== link || event.channel.label !== 'events') return;
            this.attachChannel(link, interaction, event.channel, lost);
        };
        peer.onconnectionstatechange = () => {
            if (peer.connectionState === 'failed' || peer.connectionState === 'closed') lost();
        };
    }

    private attachChannel(link: Connection, interaction: Interaction, channel: Connection['channel'], lost: () => void): void {
        link.channels.add(channel);
        channel.onclose = channel.onerror = () => {
            if (link.channel === channel) lost();
        };
        channel.binaryType = 'arraybuffer';
        channel.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
            if (this.connection !== link) return;
            const json = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
            const signal = interaction.events.Receive(json);
            if (signal === 'connected') {
                link.channel = channel;
                link.setup.Confirm();
            }
            if (signal === 'ended') {
                link.complete.Confirm();
                if (!this.closing) this.onProviderError({ Fatal: true, Message: 'Gemini Duplex interaction ended' });
            }
            if (signal === 'reconnect' && !this.closing) {
                link.draining = true;
                void this.TriggerReconnect('connection-ending');
            }
        };
    }

    private onProviderError(error: RealtimeSessionError): void {
        if (this.closing) return;
        if (error.Fatal) {
            this.connection?.setup.Fail(new Error(error.Message));
            this.release('error');
        }
        this.emitError(error);
    }

    private onTranscript(transcript: RealtimeTranscript): void {
        const assistant = transcript.Role === 'assistant';
        this.emitTranscript({ ...transcript, Role: assistant ? 'Assistant' : 'User', Kind: 'normal' });
        // The RTP stream never stops, even in silence. Only the model's own caption indicates speech.
        if (!assistant || this.closing || this.IsListenOnly) return;
        if (this.cancelled) {
            if (transcript.IsFinal) this.restoreAudio();
            return;
        }
        const speaking = !transcript.IsFinal;
        if (this.speaking !== speaking) {
            this.speaking = speaking;
            this.emitStateChange(this.speaking ? 'speaking' : 'listening');
        }
    }

    /** Detach first. Google permits only one attached peer per interaction. */
    protected override async Reconnect(context: RealtimeClientReconnectContext): Promise<void> {
        const interaction = this.interaction;
        if (!interaction || this.closing || context.Abandoned) return;
        if (this.connection) {
            const link = this.connection;
            try {
                if (link.channel.readyState === 'open') link.channel.send(GeminiDuplexEventProcessor.Disconnect());
            } catch {
                // A lost connection cannot be detached on the wire.
            }
            this.closePeer(link);
        }
        if (this.isCredentialNearExpiry(0)) {
            this.onProviderError({ Fatal: true, Message: 'Gemini Duplex interaction token expired' });
            return;
        }
        await this.open(interaction, context.Signal);
    }

    protected override onReconnectFailed(error: Error, code: RealtimeReconnectFailureCode): void {
        this.onProviderError({ Fatal: true, Message: error.message, Code: code });
    }

    protected override doSendToolResult(callID: string, outputJson: string): boolean {
        if (!this.interaction || this.closing) return false;
        let result: string;
        try {
            result = this.interaction.events.ToolResult(callID, outputJson);
        } catch {
            return false; // Unknown or duplicate tool result.
        }
        const link = this.connection;
        if (link?.setup.IsConfirmed && !link.draining && link.channel.readyState === 'open') {
            try {
                link.channel.send(result);
                return true;
            } catch {
                // A result can race the transport closing. Retry it on the same interaction's new peer.
                link.draining = true;
                void this.TriggerReconnect('connection-lost');
            }
        }
        this.pendingResults.push(result);
        return true;
    }

    public override SendVideoFrame(data: string, mimeType = 'image/jpeg'): boolean {
        const link = this.connection;
        if (!link?.setup.IsConfirmed || link.draining || this.closing || link.channel.readyState !== 'open' ||
            !this.IsTrackEstablished('video', 'inbound') || mimeType !== 'image/jpeg' || !data) return false;
        const now = Date.now();
        if (this.lastVideoAt != null && now - this.lastVideoAt < MinVideoFrameSpacingMs(this.InboundVideoRate)) return false;
        const frame = GeminiDuplexEventProcessor.AppendVideo(data);
        // Base64 and the JSON envelope are ASCII. Reserve the channel for tool replies on oversized frames.
        const maxMessageBytes = link.peer.sctp?.maxMessageSize || SCTP_FALLBACK_BYTES;
        if (frame.length > maxMessageBytes) {
            this.warnOversizeVideoFrame(now, frame.length, maxMessageBytes);
            return false;
        }
        try {
            link.channel.send(frame);
        } catch {
            return false; // Drop a stale frame under transport backpressure. Never queue video.
        }
        this.lastVideoAt = now;
        return true;
    }

    private warnOversizeVideoFrame(now: number, frameBytes: number, maxMessageBytes: number): void {
        if (this.lastOversizeWarnAt != null && now - this.lastOversizeWarnAt < OVERSIZE_VIDEO_WARN_INTERVAL_MS) {
            return;
        }
        this.lastOversizeWarnAt = now;
        console.warn(
            `[GeminiDuplexClient] Dropped video frame (${frameBytes} bytes) exceeding SCTP maxMessageSize (${maxMessageBytes} bytes).`
        );
    }

    /** Typed turns are part of the standard driver contract. Voice-only drivers must opt out. */
    public override get SupportsTextInput(): boolean {
        return false;
    }

    /** Duplex accepts silent history at creation only. No discrete user turns are legal on a running interaction. */
    public SendText(_text: string): false {
        this.emitError({ Fatal: false, Message: 'Gemini Live Duplex 1 accepts voice input only. Use Gemini Live 1 for typed messages.' });
        return false;
    }

    /** No mid-call prompt edits or text triggers on an interaction-scoped credential. */
    public SendContextNote(_text: string): void {}
    public RequestSpokenUpdate(_instructions: string): void {}

    /** Local stop only. Duplex handles natural overlapping speech without an interruption message. */
    public CancelActiveResponse(): void {
        if (!this.speaking || !this.connection) return;
        this.cancelled = true;
        this.speaking = false;
        if (this.connection.audio) this.connection.audio.srcObject = null;
        this.emitStateChange('listening');
    }

    private restoreAudio(): void {
        this.cancelled = false;
        if (this.connection?.audio) this.connection.audio.srcObject = this.GetRemoteMediaStream();
    }

    public SetMuted(muted: boolean): void {
        this.interaction?.microphone.getAudioTracks().forEach(track => { track.enabled = !muted; });
    }

    public override async ReplaceMicrophone(stream: MediaStream): Promise<void> {
        if (!this.interaction) return;
        const track = stream.getAudioTracks()[0];
        if (!track) throw new Error('The microphone stream has no audio track.');
        const interaction = this.interaction;
        if (interaction.microphone.getAudioTracks()[0]?.enabled === false) track.enabled = false;
        await this.connection?.sender.replaceTrack(track);
        if (this.interaction === interaction && !this.closing) {
            interaction.microphone = stream;
            this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(stream));
        }
    }

    /** Stop capture immediately, but drain the terminal usage snapshot before releasing the data channel. */
    public async Disconnect(): Promise<void> {
        if (!this.interaction || this.closing) return;
        this.closing = true;
        this.DisposeReconnectTimers();
        const link = this.connection;
        this.stopCapture();
        try {
            if (link?.setup.IsConfirmed && link.channel.readyState === 'open') {
                link.channel.send(GeminiDuplexEventProcessor.Complete());
                await link.complete.Wait(COMPLETION_WAIT_MS);
            }
        } catch {
            // A severed transport cannot acknowledge the terminal message.
        } finally {
            this.release('closed');
        }
    }

    private closePeer(link: Connection): void {
        if (this.connection !== link) return;
        this.connection = undefined;
        this.lastOversizeWarnAt = undefined;
        this.cancelled = this.speaking = false;
        link.setup.Fail(new Error('Gemini Duplex connection closed'));
        link.abort.abort();
        link.peer.onicegatheringstatechange = link.peer.onconnectionstatechange = link.peer.ontrack = null;
        link.peer.ondatachannel = null;
        for (const channel of link.channels) {
            channel.onmessage = channel.onclose = channel.onerror = null;
            channel.close();
        }
        link.channels.clear();
        link.peer.close();
        if (link.audio) {
            link.audio.srcObject = null;
            link.audio.remove();
        }
        this.publishRemoteMediaStream(null);
        this.attachOutputAudioMeter(null);
    }

    private stopCapture(): void {
        this.stopCamera?.();
        this.stopCamera = undefined;
        this.interaction?.microphone.getTracks().forEach(track => track.stop());
        this.interaction?.camera?.getTracks().forEach(track => track.stop());
        this.closeAudioMeters();
    }

    private release(state: 'closed' | 'error'): void {
        if (!this.closing) this.stopCapture();
        this.closing = true;
        this.interaction?.events.Flush();
        this.interaction = undefined;
        if (this.connection) this.closePeer(this.connection);
        this.clearRemoteMediaStream();
        this.pendingResults.length = 0;
        this.lastVideoAt = undefined;
        this.lastOversizeWarnAt = undefined;
        this.closing = false;
        this.emitStateChange(state);
    }
}

/** Keep the registration when hosts load Gemini clients through their existing loader. */
export function LoadGeminiDuplexClient(): void {
    // The static import retains the decorator.
}
