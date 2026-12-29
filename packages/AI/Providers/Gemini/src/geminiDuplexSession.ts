import {
    AsConfigRecord, ClampSessionSecondsValue, ExtractRealtimeTimingConfig,
    IsPcmAudioMimeType, REALTIME_CONNECTION_SETUP_TIMEOUT_MS, RealtimeConnectionSetup, RealtimeDroppedInputReporter,
    type ClientRealtimeSessionConfig, type IRealtimeSession, type JSONObject, type RealtimeInputFrame,
    type RealtimeSessionCapabilities, type RealtimeSessionError, type RealtimeSessionParams, type RealtimeToolCall,
    type RealtimeToolDefinition, type RealtimeTranscript, type RealtimeUsage,
} from '@memberjunction/ai';
import { GeminiDuplexEventProcessor, type GeminiDuplexLifecycle } from '@memberjunction/ai-gemini-live-protocol';
import { ResolveGeminiLiveProfile, ResolveGeminiThinkingLevel } from './geminiLiveProfiles';

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
// A live interaction can last 24 hours. Its scoped auth token can cover at most 20 hours of reconnects.
const TOKEN_LIMIT_SECONDS = 20 * 60 * 60;
// A single transport leg drains at most an hour after connection, often earlier.
const CONNECTION_SECONDS = 60 * 60;
// The duplex stream must advance during pauses and tool calls. 100 ms of mono, signed PCM16 at 16 kHz.
const SILENCE_INTERVAL_MS = 100;
const SILENCE = Buffer.alloc(16000 * 2 * SILENCE_INTERVAL_MS / 1000).toString('base64');
// Give Google time to report cumulative usage on hangup without blocking teardown on an unresponsive socket.
const COMPLETION_WAIT_MS = 1500;

function thinkingLevel(params: RealtimeSessionParams): string {
    const config = params.Config;
    const reasoning = AsConfigRecord(config?.reasoning);
    const requested = AsConfigRecord(reasoning?.Remote)?.Effort ?? reasoning?.Level ?? reasoning?.level ??
        reasoning?.Effort ?? reasoning?.effort ?? config?.effortLevel ?? config?.reasoningEffort;
    const profile = ResolveGeminiLiveProfile(params.Model);
    const result = ResolveGeminiThinkingLevel(typeof requested === 'string' ? requested : undefined, profile);
    if (result.Warning) console.warn('[Gemini Duplex] ' + result.Warning);
    return result.Level ?? profile.DefaultThinkingLevel ?? 'low';
}

/** Deliberate allowlist. Bidi generation config, VAD, response scheduling and history_config are invalid here. */
function creationBody(params: RealtimeSessionParams): JSONObject {
    const voice = params.Config?.voice;
    const generation: JSONObject = { thinking_level: thinkingLevel(params) };
    if (typeof voice === 'string' && voice.trim()) generation.speech_config = [{ voice: voice.trim() }];
    const body: JSONObject = { model: params.Model, store: false, generation_config: generation };
    // Both MJ session hosts append memory as the last prompt section and also supply it as InitialContext.
    // Prefer silent input for that section. Preserve independent instructions and any distinct context.
    let prompt = params.SystemPrompt;
    if (params.InitialContext?.trim()) {
        const suffix = '\n\n' + params.InitialContext;
        if (prompt.endsWith(suffix)) prompt = prompt.slice(0, -suffix.length);
        body.input = params.InitialContext;
        body.input_mode = 'silent';
    }
    const greeting = params.Config?.firstMessage;
    if (typeof greeting === 'string' && greeting.trim()) {
        // Duplex has no mid-session text turns. A greeting must be requested before the first audio arrives.
        prompt = [prompt, 'At the start of the session, greet the user with this exact line: ' + JSON.stringify(greeting.trim())]
            .filter(Boolean).join('\n\n');
    }
    if (prompt) body.system_instruction = prompt;
    if (params.Tools?.length) {
        body.tools = params.Tools.map(tool => ({
            type: 'function', name: tool.Name, description: tool.Description, parameters: tool.ParametersSchema,
        }));
    }
    return body;
}

async function post(apiKey: string, path: string, body: JSONObject): Promise<JSONObject> {
    const response = await fetch(INTERACTIONS_URL + path, {
        method: 'POST', redirect: 'error', headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(REALTIME_CONNECTION_SETUP_TIMEOUT_MS),
    });
    if (!response.ok) {
        const stage = path ? 'credential mint' : 'interaction creation';
        throw new Error(`Gemini Duplex ${stage} failed (HTTP ${response.status})`);
    }
    // Avoid surfacing excerpts of malformed credential responses in JSON parsing errors.
    try {
        return await response.json();
    } catch {
        throw new Error('Gemini Duplex returned an invalid response');
    }
}

/** Bind prompt, context, tools and voice at Google. Only an interaction-scoped token can leave the server. */
export async function MintGeminiDuplexSession(apiKey: string, params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
    const { id } = await post(apiKey, '', creationBody(params));
    if (typeof id !== 'string' || !id) throw new Error('Gemini Duplex creation returned no interaction ID');
    const timing = ExtractRealtimeTimingConfig(params.Config);
    const lifetime = ClampSessionSecondsValue(TOKEN_LIMIT_SECONDS, timing.SessionMaxSeconds, params.MaxSessionSeconds) ?? TOKEN_LIMIT_SECONDS;
    const expiry = new Date(Date.now() + lifetime * 1000).toISOString();
    const token = await post(apiKey, '/' + encodeURIComponent(id) + '/auth_tokens', { expire_time: expiry });
    if (typeof token.auth_token !== 'string' || !token.auth_token.startsWith('auth_tokens/')) {
        throw new Error('Gemini Duplex did not return an interaction credential');
    }
    return {
        Provider: 'gemini-duplex', Model: params.Model, EphemeralToken: token.auth_token,
        ExpiresAt: typeof token.expires_at === 'string' ? token.expires_at : expiry,
        SessionConfig: { interactionId: id, supportsInboundVideo: true, maxInboundVideoRate: 1, maxInboundVideoStreams: 1 },
        ConnectionMaxSeconds: ClampSessionSecondsValue(timing.ConnectionMaxSeconds, CONNECTION_SECONDS),
        SessionMaxSeconds: lifetime, MaxSessionSeconds: lifetime, TrustNativeResumption: true,
        OutputMode: params.OutputMode ?? (params.Config?.outputMode === 'listen-only' ? 'listen-only' : 'audio-and-text'),
        ListenOnly: params.ListenOnly,
    };
}

/**
 * Server bridge for Live Interactions. The browser instead uses WebRTC on the same interaction API.
 * Duplex never receives discrete text turns, manual activity markers or synthetic interruption events.
 */
export class GeminiDuplexSession implements IRealtimeSession {
    public readonly InputSampleRate = 16000;
    public readonly OutputSampleRate = 24000;
    public readonly Capabilities: RealtimeSessionCapabilities = {
        CanReconfigureTurnMode: false, FullDuplex: true, EmitsUserInterruptionSignal: false,
        EmitsProviderCutoffSignal: false, EmitsResponseComplete: false, UsageBases: ['seconds', 'tokens', 'frames'],
        ProvidesInputTranscription: true, ProvidesOutputTranscription: true, SupportsAsynchronousReasoning: true,
        SupportsParallelToolCalls: true, SupportsDynamicToolSet: true, SupportsSilentAudioMode: true,
        SupportedInboundTracks: [
            { Modality: 'audio', Direction: 'inbound', Encoding: 'audio/pcm;rate=16000' },
            { Modality: 'video', Direction: 'inbound', Encoding: 'image/jpeg', Rate: 1, RequiresConsent: true },
        ],
        SupportedOutboundTracks: [{ Modality: 'audio', Direction: 'outbound', Encoding: 'audio/pcm;rate=24000' }],
        MaxInboundVideoStreams: 1,
    };
    private socket?: WebSocket;
    private interval?: ReturnType<typeof setInterval>;
    private lastAudio = 0;
    private lastVideo?: number;
    private ended = false;
    private draining = false;
    private readonly completed = new RealtimeConnectionSetup();
    private readonly pendingFrames: string[] = [];
    private setup?: RealtimeConnectionSetup;
    private readonly dropped = new RealtimeDroppedInputReporter('Gemini Duplex', 'expected 16 kHz PCM or one JPEG per second');
    private output?: (chunk: ArrayBuffer) => void;
    private transcript?: (t: RealtimeTranscript) => void;
    private tool?: (call: RealtimeToolCall) => void;
    private usage?: (usage: RealtimeUsage) => void;
    private error?: (error: RealtimeSessionError) => void;
    private closeHandler?: () => void;
    private readonly events = new GeminiDuplexEventProcessor({
        OnAudio: data => {
            if (this.config.OutputMode !== 'listen-only' && this.output) {
                const pcm = Buffer.from(data, 'base64');
                this.output(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
            }
        },
        OnTranscript: t => this.transcript?.(t),
        OnToolCall: call => this.tool?.(call),
        OnUsage: usage => this.usage?.(usage),
        OnError: error => {
            if (error.Fatal) this.fail(error.Message, error.Code);
            else this.error?.(error);
        },
    });

    private constructor(private readonly config: ClientRealtimeSessionConfig, private readonly tools: RealtimeToolDefinition[]) {}

    /** Resolve only after Google acknowledges the configured interaction. */
    public static async Open(config: ClientRealtimeSessionConfig, tools: RealtimeToolDefinition[]): Promise<GeminiDuplexSession> {
        const session = new GeminiDuplexSession(config, tools);
        await session.connect();
        return session;
    }

    private async connect(): Promise<void> {
        const id = this.config.SessionConfig.interactionId;
        if (typeof id !== 'string' || !id) throw new Error('Gemini Duplex requires an interaction ID');
        const url = new URL('wss://generativelanguage.googleapis.com/v1beta/interactions/live');
        url.searchParams.set('auth_token', this.config.EphemeralToken);
        const socket = new WebSocket(url);
        this.socket = socket;
        socket.binaryType = 'arraybuffer';
        const setup = new RealtimeConnectionSetup();
        this.setup = setup;
        socket.onopen = () => {
            if (this.socket !== socket || this.ended) return;
            socket.send(GeminiDuplexEventProcessor.Connect(id));
        };
        socket.onmessage = event => {
            if (this.socket !== socket) return;
            const data: string | ArrayBuffer = event.data;
            const signal = this.events.Receive(typeof data === 'string' ? data : new TextDecoder().decode(data));
            this.lifecycle(signal, setup);
        };
        socket.onerror = () => {
            if (this.socket !== socket) return;
            if (setup.IsConfirmed) this.fail('Gemini Duplex WebSocket connection failed');
            else setup.Fail(new Error('Gemini Duplex WebSocket connection failed'));
        };
        socket.onclose = () => {
            setup.Fail(new Error('Gemini Duplex closed before confirming setup'));
            if (this.socket === socket && setup.IsConfirmed) this.disconnected();
        };
        try {
            await setup.Wait();
            if (this.ended || this.socket !== socket) throw new Error('Gemini Duplex closed during connection');
            this.draining = false;
            for (const frame of this.pendingFrames.splice(0)) socket.send(frame);
            this.startSilence();
        } catch (error) {
            this.release();
            throw error;
        }
    }

    private lifecycle(signal: GeminiDuplexLifecycle | undefined, setup: RealtimeConnectionSetup): void {
        if (signal === 'connected') setup.Confirm();
        if (signal === 'reconnect' && !this.ended && !this.draining && setup.IsConfirmed) {
            this.draining = true;
            this.stopSilence();
            this.socket?.send(GeminiDuplexEventProcessor.Disconnect());
            this.socket?.close();
        }
        if (signal === 'ended') {
            this.completed.Confirm();
            if (!this.ended) this.fail('Gemini Duplex interaction ended');
        }
    }

    private disconnected(): void {
        this.stopSilence();
        if (this.ended) {
            this.completed.Confirm();
        } else if (this.draining) {
            // At most one transport can attach. Wait for the previous socket's close callback before reconnecting.
            void this.connect().catch(() => this.fail('Could not resume Gemini Duplex interaction'));
        } else {
            this.fail('Gemini Duplex connection lost');
        }
    }

    private startSilence(): void {
        this.lastAudio = Date.now();
        this.interval = setInterval(() => {
            if (Date.now() - this.lastAudio >= SILENCE_INTERVAL_MS && this.socket?.readyState === WebSocket.OPEN) {
                this.sendAudio(SILENCE);
            }
        }, SILENCE_INTERVAL_MS);
    }

    private sendAudio(data: string): void {
        this.lastAudio = Date.now();
        this.sendOrQueue(GeminiDuplexEventProcessor.AppendAudio(data));
    }

    /** The interaction survives an orderly drain. Hold speech and asynchronous results until the next ACK. */
    private sendOrQueue(frame: string): void {
        if (this.draining) this.pendingFrames.push(frame);
        else this.socket?.send(frame);
    }

    private stopSilence(): void {
        clearInterval(this.interval);
        this.interval = undefined;
    }

    public SendInput(frame: RealtimeInputFrame): void {
        if (this.ended) return;
        const mime = frame.MimeType?.trim().toLowerCase();
        if (frame.Kind === 'audio') {
            if (mime && (!IsPcmAudioMimeType(mime) || (/rate=/.test(mime) && !/rate=16000(?:;|$)/.test(mime)))) {
                return this.dropped.Report(frame);
            }
            this.sendAudio(Buffer.from(frame.Data).toString('base64'));
        } else if (frame.Kind === 'video' && mime === 'image/jpeg') {
            // Camera frames go stale during a drain. Resume with the latest live frame.
            if (this.draining || this.socket?.readyState !== WebSocket.OPEN) return;
            const now = Date.now();
            if (this.lastVideo !== undefined && now - this.lastVideo < 1000) return;
            this.lastVideo = now;
            this.socket.send(GeminiDuplexEventProcessor.AppendVideo(Buffer.from(frame.Data).toString('base64')));
        } else {
            this.dropped.Report(frame);
        }
    }

    public async RegisterTools(tools: RealtimeToolDefinition[]): Promise<void> {
        if (JSON.stringify(tools) !== JSON.stringify(this.tools)) {
            console.warn('Gemini Duplex scoped credentials bind the tool set at interaction creation.');
        }
    }

    public async SendToolResult(callID: string, output: string): Promise<void> {
        if (this.ended) throw new Error('Gemini Duplex interaction has ended');
        const result = this.events.ToolResult(callID, output);
        this.sendOrQueue(result);
    }

    public OnOutput(handler: (chunk: ArrayBuffer) => void): void { this.output = handler; }
    public OnTranscript(handler: (t: RealtimeTranscript) => void): void { this.transcript = handler; }
    public OnToolCall(handler: (call: RealtimeToolCall) => void): void { this.tool = handler; }
    public OnUsage(handler: (usage: RealtimeUsage) => void): void { this.usage = handler; }
    public OnError(handler: (error: RealtimeSessionError) => void): void { this.error = handler; }
    public OnClose(handler: () => void): void { this.closeHandler = handler; }
    public OnInterruption(_handler: () => void): void { /* Speech overlaps. Google emits no discrete interruption. */ }

    private fail(message: string, code?: string): void {
        if (this.ended) return;
        this.ended = true;
        this.release();
        this.error?.({ Message: message, Code: code, Fatal: true });
        this.closeHandler?.();
    }

    private release(): void {
        this.stopSilence();
        this.setup?.Fail(new Error('Gemini Duplex closed before confirming setup'));
        this.pendingFrames.length = 0;
        this.events.Flush();
        this.events.Reset();
        const socket = this.socket;
        this.socket = undefined;
        socket?.close();
    }

    public async Close(): Promise<void> {
        if (this.ended) return;
        this.ended = true;
        this.stopSilence();
        try {
            if (this.socket?.readyState === WebSocket.OPEN && !this.draining) {
                this.socket.send(GeminiDuplexEventProcessor.Complete());
                await this.completed.Wait(COMPLETION_WAIT_MS).catch(() => undefined);
            }
        } finally {
            this.release();
        }
    }
}
