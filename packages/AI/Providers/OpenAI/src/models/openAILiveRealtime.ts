import { OpenAILiveEventProcessor, type OpenAILiveUsage } from '@memberjunction/ai-openai-live-protocol';
import { randomUUID } from 'crypto';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseRealtimeModel,
    BaseRealtimeSession,
    AsConfigRecord,
    ResolveRealtimeTiming,
    ScrubRealtimeSharedConfigKeys,
    RealtimeDiagLog,
    RealtimeDroppedInputReporter,
    RealtimeDriverFactsOf,
    RenderRealtimeMemorySeedAsContextNote,
    RenderLateToolResultNote,
    type RealtimeDriverFacts,
    IRealtimeSession,
    RealtimeSessionCapabilities,
    RealtimeSessionParams,
    RealtimeToolDefinition,
    RealtimeTranscript,
    RealtimeToolCall,
    RealtimeUsage,
    RealtimeSessionError,
    RealtimeReasoningPlane,
    RealtimeRemoteReasoning,
    RealtimeInstantConnectTicket,
    RealtimeInstantConnectRefreshResult,
    ClientRealtimeSessionConfig,
    JSONObject,
    type RealtimeConfigRecord,
    RealtimeVoiceOption,
    RealtimeProxyRegistry,
    REALTIME_SDP_EXCHANGE_PATH,
    ResolveRealtimeProxyBaseHttpUrl,
    RealtimeToolBatchBarrier,
    ReadRealtimeTurnDetection,
    DescribeUnappliedTurnDetection,
    type RealtimeTurnDetectionSettings,
    type RealtimeInputFrame,
    type RealtimeReconnectContext,
    type RealtimeContextNoteOptions,
} from '@memberjunction/ai';

/**
 * Default backend reasoning/planning model used by OpenAI Live when in `responses` delegation mode
 * and no explicit `Reasoning.Remote.Ref` is configured on the model row.
 */
export const DEFAULT_OPENAI_LIVE_PLANNING_MODEL = 'gpt-5.6-terra';

/**
 * Structural interface for the underlying WebSocket transport (Node 22+ built-in or test mock).
 */
export interface ILiveWebSocketLike {
    addEventListener(type: 'open', listener: () => void): void;
    addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
    addEventListener(type: 'error', listener: (event: { message?: string; error?: unknown }) => void): void;
    addEventListener(type: 'close', listener: (event: { code?: number; reason?: string }) => void): void;
    send(data: string): void;
    close(code?: number, reason?: string): void;
}

/** OpenAI Live API `session.speech_eagerness` values. */
export type OpenAILiveSpeechEagerness = 'low' | 'medium' | 'high';

/**
 * Maps MJ's normalized `Eagerness` onto OpenAI Live's `session.speech_eagerness`.
 *
 * OpenAI Live accepts `'low' | 'medium' | 'high'` (default `'medium'`). MJ's normalized
 * vocabulary is `'low' | 'auto' | 'high'`, so `'auto'` maps to `'medium'` (matching
 * OpenAI's documented default).
 */
export function MapOpenAILiveSpeechEagerness(
    eagerness: RealtimeTurnDetectionSettings['Eagerness']
): OpenAILiveSpeechEagerness | undefined {
    switch (eagerness) {
        case 'low': return 'low';
        case 'auto': return 'medium';
        case 'high': return 'high';
        default: return undefined;
    }
}

/**
 * Resolves the requested OpenAI Live `session.speech_eagerness` value from a session config bag.
 * Explicit `speechEagerness` / `speech_eagerness` wins when valid; otherwise falls back to
 * normalized `turnDetection.Eagerness` via {@link MapOpenAILiveSpeechEagerness}.
 */
export function ResolveOpenAILiveSpeechEagerness(
    config: Record<string, unknown> | undefined
): OpenAILiveSpeechEagerness | undefined {
    if (!config) {
        return undefined;
    }
    const explicit = config['speechEagerness'] ?? config['speech_eagerness'];
    if (explicit === 'low' || explicit === 'medium' || explicit === 'high') {
        return explicit;
    }
    const requested = ReadRealtimeTurnDetection(config['turnDetection']);
    return MapOpenAILiveSpeechEagerness(requested?.Eagerness);
}

/**
 * Describes the normalized `turnDetection` settings a GPT-Live session cannot apply. OpenAI Live
 * supports `session.speech_eagerness` (mapped from `Eagerness`), while `Mode`, `Threshold`,
 * `SilenceDurationMs`, and `Coverage` have no wire equivalent and are left to the model's own turn-taking.
 *
 * @param config The session's config bag.
 * @returns The launch warning, or `undefined` when nothing unapplied was requested.
 */
export function DescribeOpenAILiveTurnDetection(config: Record<string, unknown> | undefined): string | undefined {
    const requested = ReadRealtimeTurnDetection(config?.['turnDetection']);
    if (!requested) {
        return undefined;
    }
    return DescribeUnappliedTurnDetection(
        'OpenAILiveRealtime',
        requested,
        ['Mode', 'Threshold', 'SilenceDurationMs', 'Coverage'],
        'the GPT-Live session configuration only supports speech_eagerness (mapped from Eagerness)'
    );
}

/** Wire client events for OpenAI Live Realtime API. */
export type LiveClientEvent =
    | {
          event_id: string;
          type: 'session.start';
          session: {
              model: string;
              instructions?: string;
              audio?: {
                  format?: { type: string; rate?: number };
                  output?: { voice?: string };
              };
              parallel_tool_calls?: boolean;
              speech_eagerness?: OpenAILiveSpeechEagerness;
              delegation?: {
                  type: 'client' | 'responses';
                  responses?: {
                      model: string;
                      reasoning?: {
                          effort?: string;
                      };
                      max_output_tokens?: number;
                      tools?: Array<{
                          type: 'function';
                          name: string;
                          description?: string;
                          parameters?: Record<string, unknown>;
                      }>;
                  };
              };
          };
      }
    | {
          event_id: string;
          type: 'session.input_audio.append';
          audio: string;
      }
    | {
          event_id: string;
          type: 'session.commentary.append';
          content: string;
          delegation_id: string | null;
      }
    | {
          event_id: string;
          type: 'session.thinking.append';
          content: string;
          delegation_id: string | null;
      }
    | {
          event_id: string;
          type: 'session.instructions.append';
          instructions: string;
      }
    | {
          event_id: string;
          type: 'response.item.create';
          item: {
              type: 'function_call_output';
              call_id: string;
              output: string;
          };
      }
    | {
          event_id: string;
          type: 'response.create';
      }
    | {
          event_id: string;
          type: 'session.close';
      };

/** Wire server events for OpenAI Live Realtime API. */
export interface LiveServerEvent {
    type: string;
    event_id?: string;
    session_id?: string;
    response_id?: string;
    delta?: string;
    audio?: string;
    start_ms?: number;
    end_ms?: number;
    usage?: {
        seconds?: number;
        input_tokens?: number;
        output_tokens?: number;
    };
    delegation_id?: string;
    reason?: string;
    error?: {
        message: string;
        code?: string;
        client_event_id?: string;
    };
    event?: {
        type: string;
        item?: {
            type?: string;
            name?: string;
            call_id?: string;
            arguments?: string;
        };
        response?: {
            id?: string;
            usage?: {
                input_tokens?: number;
                output_tokens?: number;
                input_token_details?: {
                    text_tokens?: number;
                    audio_tokens?: number;
                    cached_tokens?: number;
                };
                output_token_details?: {
                    text_tokens?: number;
                    audio_tokens?: number;
                };
            };
        };
    };
}

/** Options for configuring an OpenAILiveSession. */
export interface OpenAILiveSessionOptions {
    reasoningPlane?: RealtimeReasoningPlane;
    remoteSettings?: RealtimeRemoteReasoning;
    voice?: string;
    audioCodec?: 'pcm16' | 'g711_ulaw' | 'g711_alaw';
    sampleRate?: number;
    interruptionPolicy?: string;
    backchannelPolicy?: string;
    persona?: {
        StyleDescriptors?: string | Record<string, unknown> | null;
        StyleDescriptorsObject?: Record<string, unknown> | null;
        [key: string]: unknown;
    };
    styleDescriptors?: Record<string, unknown>;
}

/**
 * Live {@link IRealtimeSession} handle speaking the OpenAI Live wire protocol
 * (`wss://api.openai.com/v1/live/sessions`).
 */
export class OpenAILiveSession extends BaseRealtimeSession implements IRealtimeSession {
    public InputSampleRate: number;
    public OutputSampleRate: number;
    public AudioFormat?: { Codec: 'pcm16' | 'g711_ulaw' | 'g711_alaw'; SampleRate: number } | 'negotiated';
    public Capabilities: RealtimeSessionCapabilities;

    private _socket: ILiveWebSocketLike;
    private _pendingSocket: ILiveWebSocketLike | null = null;
    private _resolvePendingStart: (() => void) | null = null;
    private _rejectPendingStart: ((err: Error) => void) | null = null;
    private _socketFactory?: () => ILiveWebSocketLike;
    private _params: RealtimeSessionParams;
    private _options: OpenAILiveSessionOptions;
    private _tools: RealtimeToolDefinition[];
    private _appendedInstructions: string[] = [];
    private _latestToolPolicy: string | null = null;
    private _active = false;
    private _closed = false;
    private _closeRequested = false;
    private _trailingPcmBytes?: Uint8Array;
    private _lastReportedSeconds = 0;
    private _startPromise: Promise<void>;
    private _resolveStart!: () => void;
    private _rejectStart!: (err: Error) => void;
    private _closePromise?: Promise<void>;
    private _resolveClose?: () => void;
    private _currentTaskRevision = 0;
    private _toolBatchBarrier = new RealtimeToolBatchBarrier();
    private readonly events = new OpenAILiveEventProcessor({
        OnStarted: id => {
            RealtimeDiagLog(`[OpenAILiveSession][diag] session.started (id: ${id})`);
            this._active = true;
            this.ArmConnectionDurationTimer();
            this._resolveStart();
        },
        OnAudio: delta => this.handleAudio(delta),
        OnTranscript: transcript => this.handleTranscript(transcript),
        OnToolCall: call => this.handleToolCall(call, true),
        OnDelegation: call => {
            // In the remote reasoning plane this is only a lifecycle notice.
            if (this._options.reasoningPlane !== 'remote' && call) this.handleToolCall(call, false);
        },
        OnResponseCompleted: () => {
            this.events.Flush();
            this.NotifyTurnEnded();
            if (this._toolBatchBarrier.IsEmpty) this.events.EndToolBatch();
        },
        OnUsage: usage => this.handleUsage(usage),
        OnError: (message, code) => this.handleProviderError(message, code),
        OnClosed: reason => this.handleSessionClosed(reason),
    });

    /** Reports the frames {@link SendInput} drops, once per kind and type. */
    private readonly _droppedInput = new RealtimeDroppedInputReporter('OpenAILiveRealtime', 'this session sends audio only');

    private _outputHandlers: Array<(chunk: ArrayBuffer) => void> = [];
    private _transcriptHandlers: Array<(t: RealtimeTranscript) => void> = [];
    private _toolCallHandlers: Array<(call: RealtimeToolCall) => void> = [];
    private _errorHandlers: Array<(error: RealtimeSessionError) => void> = [];
    private _usageHandlers: Array<(usage: RealtimeUsage) => void> = [];
    private _interruptionHandlers: Array<() => void> = [];
    private _closeHandlers: Array<() => void> = [];

    constructor(
        socket: ILiveWebSocketLike,
        params: RealtimeSessionParams,
        options: OpenAILiveSessionOptions = {},
        driverFacts: Readonly<RealtimeDriverFacts> = OpenAILiveRealtime.DriverFacts,
        model?: BaseRealtimeModel,
    ) {
        super(model, params.Config as Record<string, unknown> | undefined);
        this._socket = socket;
        this._params = params;
        this._options = options;
        this._tools = [...(params.Tools ?? [])];

        const codec = options.audioCodec ?? 'pcm16';
        const rate = options.sampleRate ?? (codec === 'g711_ulaw' || codec === 'g711_alaw' ? 8000 : 24000);
        this.InputSampleRate = rate;
        this.OutputSampleRate = rate;
        this.AudioFormat = { Codec: codec, SampleRate: rate };

        this.Capabilities = {
            ...driverFacts,
            CanReconfigureTurnMode: false,
            SupportedReasoningPlanes: ['local', 'remote'],
            CanReconfigureDelegationMode: false,
            FullDuplex: true,
            EmitsUserInterruptionSignal: false,
            EmitsProviderCutoffSignal: true,
            EmitsResponseComplete: false,
            UsageBases: ['seconds', 'tokens'],
            ProvidesInputTranscription: true,
            ProvidesOutputTranscription: true,
            SupportsParallelToolCalls: true,
            SupportsDynamicToolSet: OpenAILiveRealtime.SupportsDynamicToolSet,
        };

        this._startPromise = new Promise<void>((resolve, reject) => {
            this._resolveStart = resolve;
            this._rejectStart = reject;
        });

        this.wireSocket(this._socket);
    }

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return this.model?.DefaultCallDurationSeconds ?? 3600;
    }

    protected override get DefaultTrustsNativeResumption(): boolean {
        return false;
    }

    public SetSocketFactory(factory: () => ILiveWebSocketLike): void {
        this._socketFactory = factory;
    }

    /**
     * Current task revision counter for cancellation and supersede-and-discard.
     */
    public get CurrentTaskRevision(): number {
        return this._currentTaskRevision;
    }

    /**
     * Advances the task revision counter, causing in-flight tool results from prior revisions to be discarded.
     */
    public BumpTaskRevision(): number {
        this._toolBatchBarrier.Clear();
        this.events.EndToolBatch();
        return ++this._currentTaskRevision;
    }

    /**
     * Waits until the initial `session.started` confirmation frame arrives from the server.
     */
    public async WaitForStarted(): Promise<void> {
        return this._startPromise;
    }

    private wireSocket(socket: ILiveWebSocketLike): void {
        socket.addEventListener('open', () => {
            if (this._socket !== socket && this._pendingSocket !== socket) return;
            RealtimeDiagLog('[OpenAILiveSession][diag] Socket opened, sending session.start');
            this.sendSessionStart(socket);
        });

        socket.addEventListener('message', (event) => {
            if (this._pendingSocket === socket) {
                if (typeof event.data === 'string') {
                    const handshake = OpenAILiveEventProcessor.ReadHandshake(event.data);
                    if (handshake?.Started === true) {
                        RealtimeDiagLog(`[OpenAILiveSession][diag] Reconnect session.started (id: ${handshake.SessionID})`);
                        this._resolvePendingStart?.();
                    } else if (handshake?.Started === false) {
                        this._rejectPendingStart?.(new Error(handshake.Error));
                    }
                }
                return;
            }
            if (this._socket !== socket) return;
            if (typeof event.data === 'string') {
                this.events.Receive(event.data);
            }
        });

        socket.addEventListener('error', (event) => {
            const msg = event.message ?? 'OpenAI Live socket error';
            if (this._pendingSocket === socket) {
                this._rejectPendingStart?.(new Error(msg));
                return;
            }
            if (this._socket !== socket || this.IsReconnecting) return;
            RealtimeDiagLog(`[OpenAILiveSession][diag] Socket error: ${msg}`);
            if (!this._active) {
                this._rejectStart(new Error(msg));
            }
            this.dispatchError({
                Message: msg,
                Fatal: !this._active,
            });
        });

        socket.addEventListener('close', (event) => {
            const reason = event.reason || 'Socket closed';
            if (this._pendingSocket === socket) {
                this._rejectPendingStart?.(new Error(`Socket closed before session.started: ${reason}`));
                return;
            }
            if (this._socket !== socket || this.IsReconnecting) return;
            RealtimeDiagLog(`[OpenAILiveSession][diag] Socket closed: code=${event.code}, reason=${reason}`);
            this._closed = true;

            if (!this._active) {
                this._rejectStart(new Error(`Socket closed before session.started: ${reason}`));
            }

            if (this._closeRequested) {
                this._resolveClose?.();
            } else {
                for (const h of this._closeHandlers) {
                    h();
                }
                this.dispatchError({
                    Message: `OpenAI Live connection closed unexpectedly: ${reason}`,
                    Fatal: true,
                });
            }
        });
    }

    private sendSessionStart(targetSocket: ILiveWebSocketLike = this._socket): void {
        const config = this._params.Config as Record<string, unknown> | undefined;
        const turnDetectionWarning = DescribeOpenAILiveTurnDetection(config);
        if (turnDetectionWarning) {
            console.warn(turnDetectionWarning);
        }
        const speechEagerness = ResolveOpenAILiveSpeechEagerness(config);
        const compiledInstructions = this.buildInitialInstructions();
        const wireAudioFormat = this.resolveWireAudioFormat();
        const plane = this._options.reasoningPlane ?? 'local';

        const mappedTools = this._tools.map((t) => ({
            type: 'function' as const,
            name: t.Name,
            description: t.Description,
            parameters: t.ParametersSchema as Record<string, unknown> | undefined,
        }));
        const hasTools = mappedTools.length > 0;

        const rawParallelToolCalls = this._params.Config?.['parallelToolCalls'] ?? this._params.Config?.['parallel_tool_calls'];
        const parallelToolCalls = typeof rawParallelToolCalls === 'boolean' ? rawParallelToolCalls : undefined;

        const startFrame: LiveClientEvent = {
            event_id: randomUUID(),
            type: 'session.start',
            session: {
                model: this._params.Model || 'gpt-live-1',
                instructions: compiledInstructions,
                audio: {
                    format: wireAudioFormat,
                    output: {
                        voice: this._options.voice ?? 'alloy',
                    },
                },
                ...(typeof parallelToolCalls === 'boolean' ? { parallel_tool_calls: parallelToolCalls } : {}),
                ...(speechEagerness ? { speech_eagerness: speechEagerness } : {}),
                delegation: {
                    type: plane === 'remote' || hasTools ? 'responses' : 'client',
                    ...(plane === 'remote' || hasTools
                        ? {
                              responses: {
                                  model: (() => {
                                      const ref = this._options.remoteSettings?.Ref;
                                      if (!ref) {
                                          console.warn(
                                              `[OpenAILiveRealtime] No remote reasoning model configured (Reasoning.Remote.Ref is undefined). Falling back to default planning model: ${DEFAULT_OPENAI_LIVE_PLANNING_MODEL}`
                                          );
                                      }
                                      return ref ?? DEFAULT_OPENAI_LIVE_PLANNING_MODEL;
                                  })(),
                                  ...(this._options.remoteSettings?.Effort
                                      ? {
                                            reasoning: {
                                                effort: this._options.remoteSettings.Effort,
                                            },
                                        }
                                      : {}),
                                  ...(typeof this._options.remoteSettings?.MaxOutputTokens === 'number'
                                      ? {
                                            max_output_tokens: this._options.remoteSettings.MaxOutputTokens,
                                        }
                                      : {}),
                                  ...(hasTools ? { tools: mappedTools } : {}),
                              },
                          }
                        : {}),
                },
            },
        };

        try {
            targetSocket.send(JSON.stringify(startFrame));
        } catch (err) {
            RealtimeDiagLog(`[OpenAILiveSession][diag] Failed to send session.start frame: ${err}`);
        }
    }

    private resolveWireAudioFormat(): { type: string; rate?: number } {
        const codec = this.AudioFormat && typeof this.AudioFormat === 'object' ? this.AudioFormat.Codec : 'pcm16';
        if (codec === 'g711_ulaw') {
            return { type: 'audio/pcmu' };
        }
        if (codec === 'g711_alaw') {
            return { type: 'audio/pcma' };
        }
        return {
            type: 'audio/pcm',
            rate: this.InputSampleRate,
        };
    }

    private buildInitialInstructions(): string {
        const sections: string[] = [];
        if (this._params.SystemPrompt) {
            sections.push(this._params.SystemPrompt.trim());
        }
        if (this._params.InitialContext) {
            sections.push(this._params.InitialContext.trim());
        }
        const alreadyHasToolFraming = this._params.HasToolFraming ?? (
            !!this._params.SystemPrompt && (
                this._params.SystemPrompt.includes('invoke-target-agent') ||
                this._params.SystemPrompt.includes('Delegation policy') ||
                this._params.SystemPrompt.includes('Backend tools') ||
                this._params.SystemPrompt.includes('interactive-surface')
            )
        );
        if (!alreadyHasToolFraming && this._params.Tools && this._params.Tools.length > 0) {
            sections.push(this.compileDelegationPolicy(this._params.Tools));
        }
        const interruptionPolicy = this.resolveInterruptionPolicy();
        if (interruptionPolicy) {
            sections.push(`Interruption policy:\n${interruptionPolicy}`);
        }
        const backchannelPolicy = this.resolveBackchannelPolicy();
        if (backchannelPolicy) {
            sections.push(`Backchannel policy:\n${backchannelPolicy}`);
        }
        return sections.join('\n\n');
    }

    private extractPolicyFromConfig(policyKey: 'interruptionPolicy' | 'backchannelPolicy'): string | undefined {
        const direct = this._options[policyKey];
        if (typeof direct === 'string' && direct.trim().length > 0) {
            return direct.trim();
        }

        const fromStyle = this._options.styleDescriptors?.[policyKey];
        if (typeof fromStyle === 'string' && fromStyle.trim().length > 0) {
            return fromStyle.trim();
        }

        // options.persona has an inline structural shape, so it may receive a plain deserialized
        // object where StyleDescriptors is already parsed as an object (e.g. in test fixtures or
        // JSON configs) rather than the entity class instance where StyleDescriptors is a raw
        // JSON string and StyleDescriptorsObject is the parsed accessor.
        const personaStyleObj =
            this._options.persona?.StyleDescriptorsObject ??
            (typeof this._options.persona?.['StyleDescriptors'] === 'object' && this._options.persona?.['StyleDescriptors'] !== null
                ? (this._options.persona['StyleDescriptors'] as Record<string, unknown>)
                : undefined);
        const fromPersona = personaStyleObj?.[policyKey];
        if (typeof fromPersona === 'string' && fromPersona.trim().length > 0) {
            return fromPersona.trim();
        }

        const config = this._params.Config;
        if (config) {
            const configDirect = config[policyKey];
            if (typeof configDirect === 'string' && configDirect.trim().length > 0) {
                return configDirect.trim();
            }

            const configStyle = config['styleDescriptors'];
            if (configStyle && typeof configStyle === 'object' && policyKey in configStyle) {
                const val = (configStyle as Record<string, unknown>)[policyKey];
                if (typeof val === 'string' && val.trim().length > 0) {
                    return val.trim();
                }
            }

            const configPersona = config['persona'];
            if (configPersona && typeof configPersona === 'object') {
                const p = configPersona as Record<string, unknown>;
                const sdo = p['StyleDescriptorsObject'] ?? (typeof p['StyleDescriptors'] === 'object' ? p['StyleDescriptors'] : undefined);
                if (sdo && typeof sdo === 'object' && sdo !== null && policyKey in sdo) {
                    const val = (sdo as Record<string, unknown>)[policyKey];
                    if (typeof val === 'string' && val.trim().length > 0) {
                        return val.trim();
                    }
                }
            }
        }

        return undefined;
    }

    private resolveInterruptionPolicy(): string | undefined {
        return this.extractPolicyFromConfig('interruptionPolicy');
    }

    private resolveBackchannelPolicy(): string | undefined {
        return this.extractPolicyFromConfig('backchannelPolicy');
    }

    private compileDelegationPolicy(tools: RealtimeToolDefinition[]): string {
        return OpenAILiveRealtime.CompileDelegationPolicy(tools);
    }

    private handleAudio(delta: string): void {
        this.NotifyTurnStarted();
        const buf = Buffer.from(delta, 'base64');
        const audio = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        for (const handler of this._outputHandlers) handler(audio);
    }

    private handleTranscript(transcript: RealtimeTranscript): void {
        // Server consumers receive incremental text only. Complete utterances seed the next connection.
        if (transcript.IsFinal) {
            this.conversationMemory.Record({ Kind: transcript.Role, Text: transcript.Text });
            return;
        }
        if (transcript.Role === 'assistant') this.NotifyTurnStarted();
        for (const handler of this._transcriptHandlers) handler(transcript);
    }

    private handleToolCall(call: RealtimeToolCall, batched: boolean): void {
        this.events.Flush();
        this.pendingToolCallNames.set(call.CallID, call.ToolName);
        this.conversationMemory.Record({ Kind: 'toolCall', Name: call.ToolName, ArgumentsJson: call.Arguments });
        if (batched) {
            this._toolBatchBarrier.TrackPendingCall(call.CallID, () => {
                this.events.EndToolBatch();
                RealtimeDiagLog('[OpenAILiveSession][diag] Tool batch timed out with pending calls; flushing response.create');
                this.sendFrame({ event_id: randomUUID(), type: 'response.create' });
            });
        }
        const revisioned = { ...call, TaskRevision: this._currentTaskRevision };
        for (const handler of this._toolCallHandlers) handler(revisioned);
    }

    private handleUsage({ Source, Raw, ...usage }: OpenAILiveUsage): void {
        // On a socket, session.usage.updated owns duration and response.completed owns the token deltas.
        if (Source === 'session') {
            if (usage.DurationSeconds === undefined) return;
            this._lastReportedSeconds = usage.DurationSeconds;
            usage.InputTokens = 0;
            usage.OutputTokens = 0;
        } else if (!Raw) {
            return;
        }
        usage.DurationSeconds = this._lastReportedSeconds;
        for (const handler of this._usageHandlers) handler(usage);
    }

    private handleProviderError(message: string, code?: string): void {
        const fatal = !this._active || code === 'session_expired' || code === 'unauthorized';
        RealtimeDiagLog(`[OpenAILiveSession][diag] Provider error: code=${code}, msg=${message}`);
        if (code === 'moderation_cutoff' || code === 'provider_cutoff') {
            this.BumpTaskRevision();
            for (const handler of this._interruptionHandlers) handler();
        }
        this.dispatchError({ Message: message, Code: code, Fatal: fatal });
    }

    private handleSessionClosed(reason?: string): void {
        RealtimeDiagLog(`[OpenAILiveSession][diag] session.closed: reason=${reason}`);
        this._closed = true;
        if (this._closeRequested) {
            this._resolveClose?.();
        } else {
            for (const handler of this._closeHandlers) handler();
            this.dispatchError({ Message: `Session closed by server: ${reason ?? 'unknown'}`, Fatal: true });
        }
        try {
            this._socket.close(1000, 'Closed');
        } catch {
            // Ignore socket close failure on terminal frame.
        }
    }

    private dispatchError(error: RealtimeSessionError): void {
        for (const handler of this._errorHandlers) {
            handler(error);
        }
    }

    private sendFrame(event: LiveClientEvent): void {
        if (this._closed) {
            RealtimeDiagLog(`[OpenAILiveSession][diag] Attempted to send frame on closed session: ${event.type}`);
            return;
        }
        try {
            this._socket.send(JSON.stringify(event));
        } catch (err) {
            RealtimeDiagLog(`[OpenAILiveSession][diag] Failed to send frame: ${err}`);
        }
    }

    // ─── IRealtimeSession Implementation ──────────────────────────────────────────

    /**
     * @inheritdoc
     *
     * Appends an audio frame to the session's input audio (`session.input_audio.append`). The session sends audio only,
     * so a frame of another kind (a camera or screen frame) is dropped, never appended as audio, and reported once per
     * kind and type.
     */
    public SendInput(frame: RealtimeInputFrame): void {
        if (frame.Kind !== 'audio') {
            this._droppedInput.Report(frame);
            return;
        }
        const chunk = frame.Data;
        if (this._closed) {
            return;
        }

        const isG711 =
            this.AudioFormat &&
            typeof this.AudioFormat === 'object' &&
            (this.AudioFormat.Codec === 'g711_ulaw' || this.AudioFormat.Codec === 'g711_alaw');

        let bytes = new Uint8Array(chunk);
        if (!isG711) {
            if (this._trailingPcmBytes && this._trailingPcmBytes.length > 0) {
                const merged = new Uint8Array(this._trailingPcmBytes.length + bytes.length);
                merged.set(this._trailingPcmBytes, 0);
                merged.set(bytes, this._trailingPcmBytes.length);
                bytes = merged;
                this._trailingPcmBytes = undefined;
            }

            if (bytes.length % 2 !== 0) {
                this._trailingPcmBytes = bytes.slice(bytes.length - 1);
                bytes = bytes.slice(0, bytes.length - 1);
            }
        }

        if (bytes.length === 0) {
            return;
        }

        const b64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
        this.sendFrame({
            event_id: randomUUID(),
            type: 'session.input_audio.append',
            audio: b64,
        });
    }

    public async RegisterTools(tools: RealtimeToolDefinition[]): Promise<void> {
        this._tools = [...tools];
        this._params = { ...this._params, Tools: this._tools };
        const policy = this.compileDelegationPolicy(tools);
        this._latestToolPolicy = policy;
        if (this._active) {
            this.sendFrame({
                event_id: randomUUID(),
                type: 'session.instructions.append',
                instructions: policy,
            });
        }
    }

    public OnOutput(handler: (chunk: ArrayBuffer) => void): void {
        this._outputHandlers.push(handler);
    }

    public OnTranscript(handler: (t: RealtimeTranscript) => void): void {
        this._transcriptHandlers.push(handler);
    }

    public OnToolCall(handler: (call: RealtimeToolCall) => void): void {
        this._toolCallHandlers.push(handler);
    }

    public async SendToolResult(callID: string, output: string, taskRevision?: number): Promise<void> {
        if (taskRevision !== undefined && taskRevision !== this._currentTaskRevision) {
            RealtimeDiagLog(
                `[OpenAILiveSession][diag] Discarding stale tool result for ${callID}: revision ${taskRevision} vs current ${this._currentTaskRevision}`
            );
            return;
        }
        // During a reconnect the result waits for the new socket; it comes back here (revision checked again) then.
        if (this.holdToolResultDuringReconnect(callID, output, taskRevision)) {
            return;
        }

        const name = this.pendingToolCallNames.get(callID) ?? callID;
        this.conversationMemory.Record({
            Kind: 'toolResult',
            Name: name,
            OutputJson: output,
        });
        this.pendingToolCallNames.delete(callID);

        if (this.callsFromBeforeReseed.delete(callID)) {
            this.sendFrame({
                event_id: randomUUID(),
                type: 'session.commentary.append',
                content: RenderLateToolResultNote(name, output),
                delegation_id: null,
            });
            if (this.pendingToolCallNames.size === 0) {
                this.NotifyToolCallsDrained();
            }
            return;
        }

        if (this._options.reasoningPlane === 'remote') {
            // Trap 3: Appending a function result does not automatically continue the response:
            // response.create is a required separate step, and response.item.create has no success ack.
            // Requirement (§4.2): Exactly ONE response.create per batch, not per result.
            this.sendFrame({
                event_id: randomUUID(),
                type: 'response.item.create',
                item: {
                    type: 'function_call_output',
                    call_id: callID,
                    output,
                },
            });

            const isBatchComplete = this._toolBatchBarrier.RecordResult(callID);
            if (isBatchComplete) {
                this.events.EndToolBatch();
                this.sendFrame({
                    event_id: randomUUID(),
                    type: 'response.create',
                });
            }
        } else {
            this.sendFrame({
                event_id: randomUUID(),
                type: 'session.commentary.append',
                content: output,
                delegation_id: callID,
            });
        }
        if (this.pendingToolCallNames.size === 0) {
            this.NotifyToolCallsDrained();
        }
    }

    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        this.conversationMemory.Record({
            Kind: 'note',
            Text: text,
            ...options,
        });
        this.sendFrame({
            event_id: randomUUID(),
            type: 'session.thinking.append',
            content: text,
            delegation_id: null,
        });
    }

    public RequestSpokenUpdate(instructions: string): boolean {
        this.sendFrame({
            event_id: randomUUID(),
            type: 'session.commentary.append',
            content: instructions,
            delegation_id: null,
        });
        return true;
    }

    public async SendInstructions(instructions: string): Promise<void> {
        this._appendedInstructions.push(instructions);
        this.sendFrame({
            event_id: randomUUID(),
            type: 'session.instructions.append',
            instructions,
        });
    }

    protected override async Reconnect(context: RealtimeReconnectContext): Promise<void> {
        if (context.Abandoned) {
            throw new Error('[OpenAILiveSession] Reconnect attempt abandoned');
        }
        this.events.Flush();
        if (!this._socketFactory) {
            throw new Error('[OpenAILiveSession] No socket factory available for Reconnect');
        }
        const prevSocket = this._socket;
        const nextSocket = this._socketFactory();
        this._pendingSocket = nextSocket;
        const pendingStartPromise = new Promise<void>((resolve, reject) => {
            this._resolvePendingStart = resolve;
            this._rejectPendingStart = reject;
        });
        const onAbort = () => {
            if (this._pendingSocket === nextSocket) {
                this._pendingSocket = null;
                this._resolvePendingStart = null;
                this._rejectPendingStart = null;
            }
            try {
                nextSocket.close(1000, 'Reconnect timed out');
            } catch {
                // ignore
            }
        };
        context.Signal.addEventListener('abort', onAbort, { once: true });
        this.wireSocket(nextSocket);
        try {
            await pendingStartPromise;
        } catch (err) {
            context.Signal.removeEventListener('abort', onAbort);
            if (this._pendingSocket === nextSocket) {
                this._pendingSocket = null;
                this._resolvePendingStart = null;
                this._rejectPendingStart = null;
            }
            try {
                nextSocket.close(1000, 'Reconnect failed');
            } catch {
                // ignore
            }
            throw err;
        }
        context.Signal.removeEventListener('abort', onAbort);
        if (context.Abandoned || this.closedByConsumer) {
            if (this._pendingSocket === nextSocket) {
                this._pendingSocket = null;
                this._resolvePendingStart = null;
                this._rejectPendingStart = null;
            }
            try {
                nextSocket.close(1000, 'Reconnect abandoned');
            } catch {
                // ignore
            }
            throw new Error('[OpenAILiveSession] Reconnect attempt abandoned after handshake');
        }

        this._pendingSocket = null;
        this._resolvePendingStart = null;
        this._rejectPendingStart = null;
        this._socket = nextSocket;
        this._closed = false;
        this._active = true;
        this.ArmConnectionDurationTimer();

        if (this._latestToolPolicy !== null && (this._params.HasToolFraming === true)) {
            this.sendFrame({
                event_id: randomUUID(),
                type: 'session.instructions.append',
                instructions: this._latestToolPolicy,
            });
        }

        for (const instructions of this._appendedInstructions) {
            this.sendFrame({
                event_id: randomUUID(),
                type: 'session.instructions.append',
                instructions,
            });
        }

        if (context.ConversationSeed && context.ConversationSeed.Entries.length > 0) {
            const note = RenderRealtimeMemorySeedAsContextNote(context.ConversationSeed);
            if (note) {
                this.sendFrame({
                    event_id: randomUUID(),
                    type: 'session.thinking.append',
                    content: note,
                    delegation_id: null,
                });
            }
        }

        try {
            prevSocket.close(1000, 'Reconnected');
        } catch {
            // ignore
        }
    }

    protected override emitSessionError(error: RealtimeSessionError): void {
        if (this.closedByConsumer) {
            return;
        }
        this.dispatchError(error);
    }

    public OnInterruption(handler: () => void): void {
        this._interruptionHandlers.push(handler);
    }

    public OnError(handler: (error: RealtimeSessionError) => void): void {
        this._errorHandlers.push(handler);
    }

    public OnClose(handler: () => void): void {
        this._closeHandlers.push(handler);
    }

    public OnUsage(handler: (u: RealtimeUsage) => void): void {
        this._usageHandlers.push(handler);
    }

    /**
     * Drops all registered callback handlers and per-response bookkeeping so a closed session
     * can't keep the caller's dispatch/UI context reachable through a stale closure. Mirrors
     * `OpenAISession.clearHandlers()` in openAIRealtime.ts.
     */
    private clearHandlers(): void {
        this._outputHandlers = [];
        this._transcriptHandlers = [];
        this._toolCallHandlers = [];
        this._errorHandlers = [];
        this._usageHandlers = [];
        this._interruptionHandlers = [];
        this._closeHandlers = [];
        this.events.Reset();
    }

    public async Close(): Promise<void> {
        this.DisposeReconnectTimers();
        this._toolBatchBarrier.Clear();
        if (this._closed) {
            this.clearHandlers();
            return;
        }
        this._closeRequested = true;

        this._closePromise = new Promise<void>((resolve) => {
            this._resolveClose = resolve;
        });

        this.sendFrame({
            event_id: randomUUID(),
            type: 'session.close',
        });

        // Race graceful server close against safety timer (5s)
        let safetyTimer: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<void>((resolve) => {
            safetyTimer = setTimeout(() => {
                try {
                    this._socket.close(1000, 'Close timeout');
                } catch {
                    // Ignore error on close
                }
                resolve();
            }, 5000);
        });

        try {
            await Promise.race([this._closePromise, timeoutPromise]);
        } finally {
            // Don't leave the 5s safety timer armed (and pinning this session) once the graceful close won the race.
            clearTimeout(safetyTimer);
            this._closed = true;
            this.clearHandlers();
        }
    }
}

/**
 * Driver class for OpenAI GPT-Live 1 full-duplex realtime models.
 */
@RegisterClass(BaseRealtimeModel, 'OpenAILiveRealtime')
export class OpenAILiveRealtime extends BaseRealtimeModel {
    /** GPT-Live's session ceiling is not documented in-repo, so it stays unknown. */
    public static override readonly DriverFacts: Readonly<RealtimeDriverFacts> = {
        SupportedTurnSettings: { Eagerness: 'exact' },
    };

    public static override readonly SupportsDynamicToolSet = true;

    public override get DefaultCallDurationSeconds(): number | undefined {
        return 3600;
    }

    public override get TrustsNativeResumption(): boolean {
        return false;
    }

    private _endpoint: string;

    constructor(apiKey: string, endpoint?: string) {
        super(apiKey);
        this._endpoint = endpoint ?? 'wss://api.openai.com/v1/live/sessions';
    }

    public override get SupportedVoices(): RealtimeVoiceOption[] {
        return [
            { ID: 'alloy', Name: 'Alloy' },
            { ID: 'ash', Name: 'Ash' },
            { ID: 'ballad', Name: 'Ballad' },
            { ID: 'cedar', Name: 'Cedar' },
            { ID: 'coral', Name: 'Coral' },
            { ID: 'echo', Name: 'Echo' },
            { ID: 'marin', Name: 'Marin' },
            { ID: 'sage', Name: 'Sage' },
            { ID: 'shimmer', Name: 'Shimmer' },
            { ID: 'verse', Name: 'Verse' },
        ];
    }

    /**
     * Creation seam for the live WebSocket connection. Unit tests override this to return an in-memory mock.
     */
    protected createSocket(url: string, apiKey: string): ILiveWebSocketLike {
        // Node's native WebSocket accepts WebSocketInit in argument two. The DOM
        // declaration only lists subprotocols, and Node silently ignores a third argument.
        type NodeWebSocket = new (url: string, init: { headers: Record<string, string> }) => ILiveWebSocketLike;
        const WS = globalThis.WebSocket as typeof WebSocket & NodeWebSocket;

        if (!WS) {
            throw new Error('OpenAILiveRealtime requires Node 22+ or an environment with global WebSocket support.');
        }

        return new WS(url, {
            headers: {
                Authorization: `Bearer ${apiKey}`,
            },
        });
    }

    /**
     * Opens a duplex OpenAI Live session and awaits initialization.
     */
    public override async StartSession(params: RealtimeSessionParams): Promise<IRealtimeSession> {
        const socket = this.createSocket(this._endpoint, this.apiKey);

        const config = AsConfigRecord(params.Config);
        const reasoningConfig = config?.Reasoning as
            | {
                  Plane?: RealtimeReasoningPlane;
                  Remote?: RealtimeRemoteReasoning;
              }
            | undefined;

        let audioCodec: 'pcm16' | 'g711_ulaw' | 'g711_alaw' = 'pcm16';
        let sampleRate = 24000;

        if (config?.AudioFormat && typeof config.AudioFormat === 'object') {
            const af = config.AudioFormat as { Codec?: string; SampleRate?: number };
            if (af.Codec === 'g711_ulaw' || af.Codec === 'audio/pcmu') {
                audioCodec = 'g711_ulaw';
                sampleRate = af.SampleRate ?? 8000;
            } else if (af.Codec === 'g711_alaw' || af.Codec === 'audio/pcma') {
                audioCodec = 'g711_alaw';
                sampleRate = af.SampleRate ?? 8000;
            } else if (af.SampleRate) {
                sampleRate = af.SampleRate;
            }
        } else if (
            config?.AudioCodec === 'g711_ulaw' ||
            config?.AudioCodec === 'audio/pcmu' ||
            config?.audioCodec === 'g711_ulaw' ||
            config?.audioCodec === 'audio/pcmu'
        ) {
            audioCodec = 'g711_ulaw';
            sampleRate = 8000;
        } else if (
            config?.AudioCodec === 'g711_alaw' ||
            config?.AudioCodec === 'audio/pcma' ||
            config?.audioCodec === 'g711_alaw' ||
            config?.audioCodec === 'audio/pcma'
        ) {
            audioCodec = 'g711_alaw';
            sampleRate = 8000;
        }

        const options: OpenAILiveSessionOptions = {
            reasoningPlane: reasoningConfig?.Plane ?? 'local',
            remoteSettings: reasoningConfig?.Remote,
            voice: OpenAILiveRealtime.resolveVoice(config),
            audioCodec,
            sampleRate,
            persona: config?.['persona'] as OpenAILiveSessionOptions['persona'],
            styleDescriptors: config?.['styleDescriptors'] as OpenAILiveSessionOptions['styleDescriptors'],
            interruptionPolicy: typeof config?.['interruptionPolicy'] === 'string' ? config['interruptionPolicy'] : undefined,
            backchannelPolicy: typeof config?.['backchannelPolicy'] === 'string' ? config['backchannelPolicy'] : undefined,
        };

        const session = new OpenAILiveSession(socket, params, options, RealtimeDriverFactsOf(this), this);
        session.SetSocketFactory(() => this.createSocket(this._endpoint, this.apiKey));
        await session.WaitForStarted();
        return session;
    }

    /**
     * Whether this driver can mint an ephemeral, server-scoped client credential for a
     * **client-direct** realtime session (the browser opens its own provider socket).
     */
    public override get SupportsClientDirect(): boolean {
        return true;
    }

    /**
     * Compiles the delegation policy block informing GPT-Live about available backend tools
     * and when to delegate to the reasoning model.
     */
    public static CompileDelegationPolicy(tools: RealtimeToolDefinition[]): string {
        const toolBullets = tools
            .map((t) => `- ${t.Name}: ${t.Description || 'Execute backend capability'}`)
            .join('\n');

        return (
            'Delegation policy:\n' +
            'Backend tools:\n' +
            toolBullets +
            '\n\n' +
            'Delegate to the backend when:\n' +
            '- The user asks for assistance or changes requiring backend capabilities.\n\n' +
            'Do not delegate to the backend when:\n' +
            '- The user greets you or asks you to repeat a result already provided.\n\n' +
            'Delegate before giving an answer that depends on backend work.\n' +
            'Do not guess the result while waiting, but brief spoken holding phrases while backend work proceeds are permitted.'
        );
    }

    /**
     * Compiles the delegation policy block informing GPT-Live about available backend tools
     * in browser-direct / standalone sessions where spoken holding phrases must NOT be used.
     *
     * Note: This policy is only appended for standalone / bare-tool sessions that lack co-agent companion
     * framing. On co-agent sessions (where `hasToolFraming: true` or `invoke-target-agent` is present),
     * the companion prompt itself defines tool guidance (`BuildRealtimeAgentFraming`), so this block is
     * omitted to prevent contradictory instructions and holding phrase stalls.
     */
    public static CompileBrowserDelegationPolicy(tools: RealtimeToolDefinition[]): string {
        const toolBullets = tools
            .map((t) => `- ${t.Name}: ${t.Description || 'Execute backend capability'}`)
            .join('\n');

        return (
            'Delegation policy:\n' +
            'Backend tools:\n' +
            toolBullets +
            '\n\n' +
            'Delegate to the backend when:\n' +
            '- The user asks for assistance or changes requiring backend capabilities.\n\n' +
            'Do not delegate to the backend when:\n' +
            '- The user greets you or asks you to repeat a result already provided.\n\n' +
            'Delegate before giving an answer that depends on backend work.\n' +
            'Do not guess the result while waiting.'
        );
    }

    /**
     * Mints a client session config for the browser-direct WebRTC topology.
     *
     * In the OpenAI Live WebRTC topology, the browser exchanges its offer SDP with the
     * trusted server broker (via {@link ExchangeWebRtcSdp}); the project API key stays server-side.
     * WebRTC omits audio.format entirely (negotiated via SDP).
     */
    public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        const config = AsConfigRecord(params.Config);
        const reasoningConfig = config?.Reasoning as
            | {
                  Plane?: RealtimeReasoningPlane;
                  Remote?: RealtimeRemoteReasoning;
              }
            | undefined;

        const plane = reasoningConfig?.Plane ?? 'local';
        const turnDetectionWarning = DescribeOpenAILiveTurnDetection(config);
        if (turnDetectionWarning) {
            console.warn(turnDetectionWarning);
        }
        const speechEagerness = ResolveOpenAILiveSpeechEagerness(config);
        const mappedTools = params.Tools?.map((t) => ({
            type: 'function' as const,
            name: t.Name,
            description: t.Description,
            parameters: t.ParametersSchema,
        }));

        const hasTools = !!(mappedTools && mappedTools.length > 0);
        const delegationType = plane === 'remote' || hasTools ? 'responses' : 'client';

        const rawParallelToolCalls = config?.['parallelToolCalls'] ?? config?.['parallel_tool_calls'];
        const parallelToolCalls = typeof rawParallelToolCalls === 'boolean' ? rawParallelToolCalls : undefined;

        const sections: string[] = [];
        if (params.SystemPrompt) {
            sections.push(params.SystemPrompt.trim());
        }
        if (params.InitialContext) {
            sections.push(params.InitialContext.trim());
        }
        // Check if the system prompt already provides its own tool framing (e.g. companion prompt
        // instructing the model to operate interactive surfaces directly or prohibiting invoke-target-agent).
        //
        // NOTE: An alternative of scoping the interactive surface prohibition to named tools only
        // was rejected because CompileDelegationPolicy still fundamentally conflicts with companion prompt
        // instructions ("operated by YOU directly... NEVER route an interactive-surface request through invoke-target-agent")
        // and re-introduces the holding phrase stall. When tool framing is already present in SystemPrompt,
        // we omit appending a redundant and conflicting delegation policy altogether.
        const alreadyHasToolFraming = params.HasToolFraming ?? (
            !!params.SystemPrompt && (
                params.SystemPrompt.includes('invoke-target-agent') ||
                params.SystemPrompt.includes('Delegation policy') ||
                params.SystemPrompt.includes('Backend tools') ||
                params.SystemPrompt.includes('interactive-surface')
            )
        );
        if (!alreadyHasToolFraming && hasTools && params.Tools && params.Tools.length > 0) {
            sections.push(OpenAILiveRealtime.CompileBrowserDelegationPolicy(params.Tools));
        }
        const compiledInstructions = sections.join('\n\n');

        // WebRTC session config: omit audio.format entirely (negotiated via SDP)
        const sessionPayload: JSONObject = {
            model: params.Model || 'gpt-live-1',
            instructions: compiledInstructions,
            audio: {
                output: {
                    voice: OpenAILiveRealtime.resolveVoice(config),
                },
            },
            ...(typeof parallelToolCalls === 'boolean' ? { parallel_tool_calls: parallelToolCalls } : {}),
            ...(speechEagerness ? { speech_eagerness: speechEagerness } : {}),
            delegation: {
                type: delegationType,
                ...(delegationType === 'responses'
                    ? {
                          responses: {
                              model: (() => {
                                  const ref = reasoningConfig?.Remote?.Ref;
                                  if (!ref) {
                                      console.warn(
                                          `[OpenAILiveRealtime] No remote reasoning model configured (Reasoning.Remote.Ref is undefined). Falling back to default planning model: ${DEFAULT_OPENAI_LIVE_PLANNING_MODEL}`
                                      );
                                  }
                                  return ref ?? DEFAULT_OPENAI_LIVE_PLANNING_MODEL;
                              })(),
                              ...(reasoningConfig?.Remote?.Effort
                                  ? {
                                        reasoning: {
                                            effort: reasoningConfig.Remote.Effort,
                                        },
                                    }
                                  : {}),
                              ...(typeof reasoningConfig?.Remote?.MaxOutputTokens === 'number'
                                  ? {
                                        max_output_tokens: reasoningConfig.Remote.MaxOutputTokens,
                                    }
                                  : {}),
                              ...(hasTools ? { tools: mappedTools } : {}),
                          },
                      }
                    : {}),
            },
        };

        const ticket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: this._endpoint,
            UpstreamAuthHeader: this.apiKey,
            DriverClass: 'OpenAILiveRealtime',
            UserID: params.UserID,
            SessionConfig: { ...sessionPayload },
            TTLSeconds: 60,
        });

        const brokerUrl = this.resolveBrokerUrl(params, ticket.ID);
        const timing = ResolveRealtimeTiming({
            Config: params.Config,
            DriverDefaultConnectionSeconds: this.DefaultCallDurationSeconds,
            DriverDefaultBufferSeconds: this.ReconnectBufferSeconds,
            DefaultTrustNativeResumption: this.ClientSessionTrustsNativeResumption('direct'),
            ZeroDataRetention: params.ZeroDataRetention,
        });
        const maxSessionSeconds = this.ClampSessionSeconds(
            RealtimeDriverFactsOf(this).ProviderMaxSessionSeconds,
            params.MaxSessionSeconds
        );

        return {
            Provider: 'openai-live',
            Model: params.Model || 'gpt-live-1',
            EphemeralToken: brokerUrl,
            ExpiresAt: ticket.ExpiresAt,
            SessionConfig: { ...sessionPayload },
            MaxSessionSeconds: maxSessionSeconds,
            ...(timing.ConnectionMaxSeconds !== undefined ? { ConnectionMaxSeconds: timing.ConnectionMaxSeconds } : {}),
            ReconnectBufferSeconds: timing.ReconnectBufferSeconds,
            TrustNativeResumption: timing.TrustNativeResumption,
        };
    }

    /**
     * Resolves the configured voice name from `params.Config`, accepting either lowercase `voice`
     * (the driver-neutral standard) or uppercase `Voice`, defaulting to `'alloy'`.
     */
    private static resolveVoice(config: RealtimeConfigRecord | undefined): string {
        const raw = config?.['voice'] ?? config?.['Voice'];
        return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'alloy';
    }

    /**
     * Resolves the browser-facing URL of MJAPI's WebRTC SDP broker for one ticket:
     * `<MJAPI origin>/realtime/sdp-exchange?ticket=<id>`.
     *
     * The origin comes from the shared {@link ResolveRealtimeProxyBaseHttpUrl} (`@memberjunction/ai`), so this driver
     * finds MJAPI the way the relay and proxy drivers do: an explicit `Config.proxyBaseUrl`, else this driver's own
     * `Config.brokerBaseUrl`, then `MJAPI_PUBLIC_URL`, then `GRAPHQL_BASE_URL` + `GRAPHQL_PORT`. With nothing set
     * that is `http://localhost:4000`, MJAPI's default port. Only the origin is kept, because MJAPI serves the broker
     * at its root, not under the GraphQL path.
     */
    protected resolveBrokerUrl(params: RealtimeSessionParams, ticketId: string): string {
        const override = [params.Config?.['proxyBaseUrl'], params.Config?.['brokerBaseUrl']].find(
            (value) => typeof value === 'string' && value.trim().length > 0
        );
        const baseUrl = ResolveRealtimeProxyBaseHttpUrl({ Config: override === undefined ? {} : { proxyBaseUrl: override } });
        return `${baseUrl}${REALTIME_SDP_EXCHANGE_PATH}?ticket=${encodeURIComponent(ticketId)}`;
    }

    /**
     * Exchanges a client WebRTC offer SDP for an answer SDP via OpenAI's `POST /v1/live/sessions`,
     * using the server's project API key.
     *
     * In the OpenAI Live WebRTC topology, the browser never contacts api.openai.com directly;
     * the trusted application server exchanges the offer for an answer and starts the session.
     * Note: creating a WebRTC session pre-bills 15 seconds of voice duration.
     *
     * @param offerSdp The local SDP offer generated by the browser.
     * @param sessionConfig The session configuration to initialize the session with.
     * @returns The answer SDP, provider session ID, and the 15-second pre-bill accounting.
     */
    public async ExchangeWebRtcSdp(
        offerSdp: string,
        sessionConfig?: Record<string, unknown>
    ): Promise<{ answerSdp: string; sessionId: string; prebillSeconds: number }> {
        const scrubbedSessionConfig = sessionConfig ? ScrubRealtimeSharedConfigKeys(sessionConfig) : undefined;
        const payload = {
            session: scrubbedSessionConfig ?? { model: 'gpt-live-1' },
            transport: {
                type: 'webrtc',
                sdp: offerSdp,
            },
        };

        const res = await this.postLiveSessions(payload);
        return {
            answerSdp: res.transport.sdp,
            sessionId: res.id,
            prebillSeconds: 15,
        };
    }

    /**
     * HTTP POST seam for `/v1/live/sessions` (unit tests override this to mock the HTTP call).
     */
    protected async postLiveSessions(payload: unknown): Promise<{ id: string; transport: { type: string; sdp: string } }> {
        const res = await fetch('https://api.openai.com/v1/live/sessions', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });

        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`OpenAI Live WebRTC session exchange failed (${res.status}): ${text}`);
        }

        const data = (await res.json()) as { id: string; transport: { type: string; sdp: string } };
        return data;
    }

    /**
     * Creates a pre-negotiated WebRTC Instant Connect connection ticket via `POST /v1/live/connections`.
     *
     * Unlike {@link ExchangeWebRtcSdp} (`POST /v1/live/sessions`), creating or refreshing a connection
     * ticket does NOT start inference or incur the 15-second pre-bill until the browser applies the saved
     * SDP answer and ICE checks activate the ticket. The ticket carries no `session.id`; read `session.id`
     * from the `session.started` event on the data channel once connected.
     */
    public override async CreateInstantConnectTicket(
        offerSdp: string,
        sessionConfig?: Record<string, unknown>,
        appMetadata?: Record<string, unknown>
    ): Promise<RealtimeInstantConnectTicket> {
        const payload = this.buildInstantConnectPayload(offerSdp, sessionConfig, appMetadata);
        const res = await this.postLiveConnections(payload);
        return {
            TicketId: res.id,
            ExpiresAt: res.expires_at,
            AnswerSdp: res.transport.sdp,
        };
    }

    /**
     * Refreshes an existing WebRTC Instant Connect connection ticket via `POST /v1/live/connections/{id}`.
     *
     * - HTTP `200 OK`: returns `Status: 'kept'`; keep the original peer connection, ticket ID, and answer SDP.
     * - HTTP `201 Created`: returns `Status: 'replaced'` with the new `TicketId`, `ExpiresAt`, and `AnswerSdp`.
     */
    public override async RefreshInstantConnectTicket(
        ticketId: string,
        offerSdp: string,
        sessionConfig?: Record<string, unknown>,
        appMetadata?: Record<string, unknown>
    ): Promise<RealtimeInstantConnectRefreshResult> {
        const payload = this.buildInstantConnectPayload(offerSdp, sessionConfig, appMetadata);
        const { status, data } = await this.postLiveConnectionRefresh(ticketId, payload);
        if (status === 201 && data.transport?.sdp) {
            return {
                Status: 'replaced',
                TicketId: data.id,
                ExpiresAt: data.expires_at,
                AnswerSdp: data.transport.sdp,
            };
        }
        return {
            Status: 'kept',
            TicketId: data.id ?? ticketId,
            ExpiresAt: data.expires_at,
        };
    }

    private buildInstantConnectPayload(
        offerSdp: string,
        sessionConfig?: Record<string, unknown>,
        appMetadata?: Record<string, unknown>
    ): Record<string, unknown> {
        const scrubbedSessionConfig = sessionConfig ? ScrubRealtimeSharedConfigKeys(sessionConfig) : undefined;
        return {
            transport: {
                type: 'webrtc',
                sdp: offerSdp,
            },
            ...(scrubbedSessionConfig !== undefined ? { session: scrubbedSessionConfig } : {}),
            ...(appMetadata !== undefined ? { app: appMetadata } : {}),
        };
    }

    /**
     * HTTP POST seam for `/v1/live/connections` (unit tests override this to mock the HTTP call).
     */
    protected async postLiveConnections(
        payload: unknown
    ): Promise<{ id: string; expires_at: number; transport: { type: string; sdp: string } }> {
        const res = await fetch('https://api.openai.com/v1/live/connections', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });

        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`OpenAI Live Instant Connect ticket creation failed (${res.status}): ${text}`);
        }

        const data = (await res.json()) as {
            id: string;
            expires_at: number;
            transport: { type: string; sdp: string };
        };
        return data;
    }

    /**
     * HTTP POST seam for `/v1/live/connections/{id}` refresh (unit tests override this to mock the HTTP call).
     */
    protected async postLiveConnectionRefresh(
        ticketId: string,
        payload: unknown
    ): Promise<{ status: number; data: { id: string; expires_at: number; transport?: { type: string; sdp?: string } } }> {
        const res = await fetch(`https://api.openai.com/v1/live/connections/${encodeURIComponent(ticketId)}`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });

        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`OpenAI Live Instant Connect ticket refresh failed (${res.status}): ${text}`);
        }

        const data = (await res.json()) as {
            id: string;
            expires_at: number;
            transport?: { type: string; sdp?: string };
        };
        return { status: res.status, data };
    }
}
