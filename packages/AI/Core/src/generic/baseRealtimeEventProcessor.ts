import type { RealtimeTranscript } from './baseRealtime';

interface TranscriptStream {
    Role: RealtimeTranscript['Role'];
    Text: string;
}

/**
 * Conversation state shared by realtime protocol adapters on the server and in the browser.
 * Use one processor per logical session. Retain it across a transport change that resumes
 * the same session. Each provider defines its own frame type and transcript boundaries.
 *
 * Speech can overlap. Starting one stream never finalizes another. A provider with no
 * stream identifiers can use a stable ID per speaker and explicitly end a previous stream.
 */
export abstract class BaseRealtimeEventProcessor<TFrame, TResult = void> {
    private readonly streams = new Map<string, TranscriptStream>();
    private readonly calls = new Map<string, string>();
    private readonly counters = new Map<string, number>();

    protected constructor(private readonly onTranscript: (transcript: RealtimeTranscript) => void) {}

    /** Translate a provider frame and optionally return a transport-specific signal. */
    public abstract Receive(frame: TFrame): TResult;

    /** Repeated start events on a resumed transport preserve the text already received. */
    protected StartTranscript(streamID: string, role: RealtimeTranscript['Role']): void {
        if (!this.streams.has(streamID)) {
            this.streams.set(streamID, { Role: role, Text: '' });
        }
    }

    /** Append a committed fragment. Ignore late fragments after a stream has ended. */
    protected AppendTranscript(streamID: string, delta: string): void {
        const stream = this.streams.get(streamID);
        if (!stream || !delta) return;
        stream.Text += delta;
        this.onTranscript({ Role: stream.Role, Text: delta, IsFinal: false });
    }

    protected PendingText(streamID: string): string {
        return this.streams.get(streamID)?.Text ?? '';
    }

    /** Remove the stream before invoking the callback so a reentrant flush cannot emit two finals. */
    protected FinishTranscript(streamID: string): void {
        const stream = this.streams.get(streamID);
        this.streams.delete(streamID);
        if (stream?.Text.trim()) {
            this.onTranscript({ Role: stream.Role, Text: stream.Text, IsFinal: true });
        }
    }

    /** Cancel one utterance without affecting overlapping speech or reporting a final. */
    protected DiscardTranscript(streamID: string): void {
        this.streams.delete(streamID);
    }

    /** Finalize open transcripts when no further text is expected for this interaction. */
    public Flush(): void {
        for (const streamID of [...this.streams.keys()]) {
            this.FinishTranscript(streamID);
        }
    }

    /** Remember a call once. The provider decides when its result or batch releases the ID. */
    protected TrackToolCall(callID: string, name: string): boolean {
        if (!callID || !name || this.calls.has(callID)) return false;
        this.calls.set(callID, name);
        return true;
    }

    protected ToolName(callID: string): string | undefined {
        return this.calls.get(callID);
    }

    protected ForgetToolCall(callID: string): void {
        this.calls.delete(callID);
    }

    protected ClearToolCalls(): void {
        this.calls.clear();
    }

    /**
     * Advance a cumulative counter. A partial, out-of-order or replayed snapshot cannot
     * double-charge an earlier increment. Providers reporting per-response deltas pass
     * those through directly. The caller chooses totals for duration and deltas for tokens.
     */
    protected UpdateCounter(key: string, value: number | undefined): { Total: number; Delta: number } {
        const previous = this.counters.get(key) ?? 0;
        if (value === undefined || !Number.isFinite(value) || value <= previous) {
            return { Total: previous, Delta: 0 };
        }
        this.counters.set(key, value);
        return { Total: value, Delta: value - previous };
    }

    /** Silently clear interaction state before reuse for a new session. */
    public Reset(): void {
        this.streams.clear();
        this.ClearToolCalls();
        this.counters.clear();
    }
}
