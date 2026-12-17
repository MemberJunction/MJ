import { BaseRealtimeEventProcessor, ExtractToolSchedulingHint } from '@memberjunction/ai';
import type { JSONObject, JSONValue, RealtimeSessionError, RealtimeToolCall, RealtimeTranscript, RealtimeUsage } from '@memberjunction/ai';

/** The JSON control channel is identical on the browser's WebRTC data channel and the bridge's WebSocket. */
export interface GeminiDuplexHandlers {
    OnTranscript: (transcript: RealtimeTranscript) => void;
    OnToolCall: (call: RealtimeToolCall) => void;
    OnUsage: (usage: RealtimeUsage) => void;
    OnError: (error: RealtimeSessionError) => void;
    OnAudio?: (data: string) => void;
}

/** Only these events require the host to change the state of its transport. */
export type GeminiDuplexLifecycle = 'connected' | 'reconnect' | 'ended';

function record(value: JSONValue | undefined): JSONObject | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

/**
 * One instance per Gemini Live Duplex interaction, retained over transport changes.
 * Google multiplexes speakers by transcript ID and repeats cumulative usage at shutdown.
 */
export class GeminiDuplexEventProcessor extends BaseRealtimeEventProcessor<string, GeminiDuplexLifecycle | undefined> {
    public constructor(private readonly handlers: GeminiDuplexHandlers) {
        super(handlers.OnTranscript);
    }

    /** Attach a socket to the interaction that was created and configured on the server. */
    public static Connect(interactionID: string): string {
        return JSON.stringify({ event_type: 'interaction.connect', id: interactionID });
    }

    /** Release this connection without terminating the interaction. */
    public static Disconnect(): string {
        return JSON.stringify({ event_type: 'interaction.disconnect' });
    }

    /** Request final usage and terminate the interaction. */
    public static Complete(): string {
        return JSON.stringify({ event_type: 'interaction.complete' });
    }

    /** Base64-encoded mono PCM16 at 16 kHz. Only socket bridges send audio as JSON. */
    public static AppendAudio(data: string): string {
        return JSON.stringify({ event_type: 'input.audio.append', data });
    }

    /** Camera and screen inputs share one JPEG stream. */
    public static AppendVideo(data: string): string {
        return JSON.stringify({ event_type: 'input.video.append', mime_type: 'image/jpeg', data });
    }

    /** Dispatch a provider event. The transport owns connection and completion acknowledgements. */
    public override Receive(json: string): GeminiDuplexLifecycle | undefined {
        let frame: JSONValue;
        try {
            frame = JSON.parse(json);
        } catch {
            return this.invalidFrame();
        }
        const event = record(frame);
        if (!event || typeof event.event_type !== 'string') return this.invalidFrame();
        const type = event.event_type;
        switch (type) {
            case 'interaction.connected':
                return 'connected';
            case 'interaction.requires_reconnection':
                return 'reconnect';
            case 'output.audio.append':
                if (typeof event.data === 'string' && event.data) this.handlers.OnAudio?.(event.data);
                break;
            case 'output.transcript.start':
            case 'output.transcript.delta':
            case 'output.transcript.stop':
                this.transcript(event);
                break;
            case 'function_call':
                this.toolCall(event);
                break;
            case 'interaction.completed':
            case 'interaction.cancelled':
            case 'interaction.status_update':
                this.reportUsage(record(event.usage));
                if (event.status === 'failed') this.reportError(record(event.error));
                return type === 'interaction.status_update' ? undefined : 'ended';
            case 'error':
                this.reportError(record(event.error));
                break;
            // step.* may echo user input or camera frames. Only transcript events are conversation text.
        }
        return undefined;
    }

    /** Create the response to exactly one pending function call. No turn commit or scheduling hint is legal. */
    public ToolResult(callID: string, outputJson: string): string {
        const name = this.ToolName(callID);
        if (!name) throw new Error('Gemini Duplex tool result has no matching call');
        let value: JSONValue;
        try {
            value = JSON.parse(outputJson);
        } catch {
            value = outputJson;
        }
        const result = record(value) ?? { output: value };
        ExtractToolSchedulingHint(result, name);
        this.ForgetToolCall(callID);
        return JSON.stringify({
            event_type: 'function_result', call_id: callID, name,
            is_error: result.success === false || result.Success === false || Boolean(result.error),
            result,
        });
    }

    private invalidFrame(): undefined {
        this.handlers.OnError({ Message: 'Malformed Gemini Live Interactions event', Fatal: false });
        return undefined;
    }

    private reportError(error?: JSONObject): void {
        this.handlers.OnError({
            // Never pass a credential-bearing provider URL or auth token to the conversation log.
            Message: typeof error?.message === 'string' && !/auth[_-]?token|api[_-]?key|[?&]key=/i.test(error.message)
                ? error.message : 'Gemini Live interaction failed',
            Code: typeof error?.code === 'number' || (typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code))
                ? String(error.code) : undefined,
            Fatal: true,
        });
    }

    private transcript(event: JSONObject): void {
        const id = event.transcript_id;
        if (typeof id !== 'string' || !id) return;
        if (event.event_type === 'output.transcript.start') {
            this.StartTranscript(id, event.source === 'user' ? 'user' : 'assistant');
        } else if (event.event_type === 'output.transcript.stop') {
            this.FinishTranscript(id);
        } else if (event.transcription_type !== 'interim' && typeof event.text === 'string' && event.text) {
            this.AppendTranscript(id, event.text);
        }
    }

    private toolCall(event: JSONObject): void {
        const { call_id: id, name } = event;
        if (typeof id !== 'string' || !id || typeof name !== 'string' || !name || !this.TrackToolCall(id, name)) return;
        this.handlers.OnToolCall({
            CallID: id, ToolName: name,
            Arguments: typeof event.arguments === 'string' ? event.arguments : JSON.stringify(event.arguments ?? {}),
        });
    }

    private reportUsage(usage?: JSONObject): void {
        if (!usage) return;
        // Audio-only and audiovisual seconds are disjoint. Google reports thought tokens separately.
        const input = this.counter(usage, 'total_input_tokens');
        const output = this.counter(usage, 'total_output_tokens');
        const thought = this.counter(usage, 'total_thought_tokens');
        const cached = this.counter(usage, 'total_cached_tokens');
        const audio = this.counter(usage, 'total_audio_seconds');
        const video = this.counter(usage, 'total_audio_video_seconds');
        if (![input, output, thought, cached, audio, video].some(counter => counter.Delta > 0)) return;
        this.handlers.OnUsage({
            InputTokens: input.Delta, OutputTokens: output.Delta + thought.Delta,
            DurationSeconds: audio.Total + video.Total,
            InputTokenDetails: { CachedTokens: cached.Delta, VideoSeconds: video.Total },
        });
    }

    private counter(usage: JSONObject, key: string) {
        const value = usage[key];
        return this.UpdateCounter(key, typeof value === 'number' ? value : undefined);
    }
}
