import { ExtractToolSchedulingHint } from './baseRealtime';
import type { JSONObject, JSONValue, RealtimeSessionError, RealtimeToolCall, RealtimeTranscript, RealtimeUsage } from './baseRealtime';

/** The JSON control channel is identical on the browser's WebRTC data channel and the bridge's WebSocket. */
interface DuplexHandlers {
    OnTranscript: (transcript: RealtimeTranscript) => void;
    OnToolCall: (call: RealtimeToolCall) => void;
    OnUsage: (usage: RealtimeUsage) => void;
    OnError: (error: RealtimeSessionError) => void;
    OnAudio?: (data: string) => void;
}

interface TranscriptStream {
    role: RealtimeTranscript['Role'];
    text: string;
}

function record(value: JSONValue | undefined): JSONObject | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function count(value: JSONValue | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * One instance per Gemini Live Duplex interaction, retained over transport changes.
 * Google multiplexes speakers by transcript ID and repeats cumulative usage at shutdown.
 */
export class GeminiDuplexEvents {
    private readonly streams = new Map<string, TranscriptStream>();
    private readonly calls = new Map<string, string>();
    private totals = { input: 0, output: 0, cached: 0, audio: 0, video: 0, thought: 0 };

    constructor(private readonly handlers: DuplexHandlers) {}

    /** Dispatch a provider event. The transport owns connection and completion acknowledgements. */
    public Receive(json: string): string {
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
                break;
            case 'error':
                this.reportError(record(event.error));
                break;
            // step.* may echo user input or camera frames. Only transcript events are conversation text.
        }
        return type;
    }

    /** Finish open transcripts before a disconnect, even if the provider omitted the last stop. */
    public Flush(): void {
        for (const id of this.streams.keys()) this.finish(id);
    }

    /** Create the response to exactly one pending function call. No turn commit or scheduling hint is legal. */
    public ToolResult(callID: string, outputJson: string): string {
        const name = this.calls.get(callID);
        if (!name) throw new Error('Gemini Duplex tool result has no matching call');
        let value: JSONValue;
        try {
            value = JSON.parse(outputJson);
        } catch {
            value = outputJson;
        }
        const result = record(value) ?? { output: value };
        ExtractToolSchedulingHint(result, name);
        this.calls.delete(callID);
        return JSON.stringify({
            event_type: 'function_result', call_id: callID, name,
            is_error: result.success === false || result.Success === false || Boolean(result.error),
            result,
        });
    }

    private invalidFrame(): string {
        this.handlers.OnError({ Message: 'Malformed Gemini Live Interactions event', Fatal: false });
        return '';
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
        if (typeof id !== 'string') return;
        if (event.event_type === 'output.transcript.start') {
            if (this.streams.has(id)) return;
            this.streams.set(id, { role: event.source === 'user' ? 'user' : 'assistant', text: '' });
        } else if (event.event_type === 'output.transcript.stop') {
            this.finish(id);
        } else if (event.transcription_type !== 'interim' && typeof event.text === 'string' && event.text) {
            const stream = this.streams.get(id);
            if (!stream) return;
            stream.text += event.text;
            this.handlers.OnTranscript({ Role: stream.role, Text: event.text, IsFinal: false });
        }
    }

    private finish(id: string): void {
        const stream = this.streams.get(id);
        this.streams.delete(id);
        if (stream?.text.trim()) this.handlers.OnTranscript({ Role: stream.role, Text: stream.text, IsFinal: true });
    }

    private toolCall(event: JSONObject): void {
        const { call_id: id, name } = event;
        if (typeof id !== 'string' || !id || typeof name !== 'string' || !name || this.calls.has(id)) return;
        this.calls.set(id, name);
        this.handlers.OnToolCall({
            CallID: id, ToolName: name,
            Arguments: typeof event.arguments === 'string' ? event.arguments : JSON.stringify(event.arguments ?? {}),
        });
    }

    private reportUsage(usage?: JSONObject): void {
        if (!usage) return;
        const previous = this.totals;
        // Missing zeroes and replayed snapshots must never reset a counter. Audio-only and AV seconds are disjoint.
        const input = Math.max(previous.input, count(usage.total_input_tokens));
        const output = Math.max(previous.output, count(usage.total_output_tokens));
        const thought = Math.max(previous.thought, count(usage.total_thought_tokens));
        const cached = Math.max(previous.cached, count(usage.total_cached_tokens));
        const audio = Math.max(previous.audio, count(usage.total_audio_seconds));
        const video = Math.max(previous.video, count(usage.total_audio_video_seconds));
        if (input === previous.input && output === previous.output && cached === previous.cached && thought === previous.thought &&
            audio === previous.audio && video === previous.video) return;

        this.totals = { input, output, cached, audio, video, thought };
        this.handlers.OnUsage({
            InputTokens: input - previous.input, OutputTokens: output - previous.output + thought - previous.thought,
            DurationSeconds: audio + video,
            InputTokenDetails: { CachedTokens: cached - previous.cached, VideoSeconds: video },
        });
    }
}
