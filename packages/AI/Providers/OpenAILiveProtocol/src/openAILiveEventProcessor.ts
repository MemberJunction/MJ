import {
    BaseRealtimeEventProcessor,
    MapRealtimeUsageModalityDetail,
    type JSONObject,
    type JSONValue,
    type RealtimeToolCall,
    type RealtimeTranscript,
    type RealtimeUsage,
} from '@memberjunction/ai';

/** The two sources have different accounting rules. Session duration is a snapshot, response tokens are deltas. */
export interface OpenAILiveUsage extends RealtimeUsage {
    Source: 'session' | 'response';
    Raw?: JSONObject;
}

export interface OpenAILiveEventHandlers {
    OnTranscript(transcript: RealtimeTranscript): void;
    OnStarted?(sessionID?: string): void;
    OnClosed?(reason?: string): void;
    OnPaused?(): void;
    OnResumed?(): void;
    OnAudio?(base64: string): void;
    OnToolCall?(call: RealtimeToolCall): void;
    /** The host decides whether delegation is local work or just a remote lifecycle notice. */
    OnDelegation?(call?: RealtimeToolCall): void;
    OnResponseCompleted?(): void;
    OnUsage?(usage: OpenAILiveUsage): void;
    OnError?(message: string, code?: string): void;
}

function record(value?: JSONValue): JSONObject | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function text(value?: JSONValue): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

/**
 * One processor per GPT Live session. Only response.event carries Responses events.
 * Both transcripts are incremental, with the opposite speaker taking the floor as a boundary.
 * Hosts can also finish the assistant on a local playback drain, or discard it on cancellation.
 */
export class OpenAILiveEventProcessor extends BaseRealtimeEventProcessor<string> {
    private readonly countedResponses = new Set<string>();

    public constructor(private readonly handlers: OpenAILiveEventHandlers) {
        super(transcript => handlers.OnTranscript(transcript));
    }

    private static parse(raw: string): JSONObject | undefined {
        try {
            return record(JSON.parse(raw));
        } catch {
            return undefined;
        }
    }

    /** Probe a replacement connection without letting early events mutate the running session. */
    public static ReadHandshake(raw: string): { Started: true; SessionID?: string } | { Started: false; Error: string } | undefined {
        const event = this.parse(raw);
        if (event?.type === 'session.started') {
            return { Started: true, SessionID: text(event.session_id) ?? text(record(event.session)?.id) };
        }
        if (event?.type === 'error') return { Started: false, Error: text(record(event.error)?.message) || 'OpenAI Live reconnect error' };
        return undefined;
    }

    public override Receive(raw: string): void {
        const event = OpenAILiveEventProcessor.parse(raw);
        if (!event) return;
        switch (event.type) {
            case 'session.started':
                this.handlers.OnStarted?.(text(event.session_id) ?? text(record(event.session)?.id));
                break;
            case 'session.paused':
                this.handlers.OnPaused?.();
                break;
            case 'session.resumed':
                this.handlers.OnResumed?.();
                break;
            case 'session.input_transcript.delta':
            case 'session.output_transcript.delta':
                this.appendDelta(event.type === 'session.input_transcript.delta' ? 'user' : 'assistant',
                    text(event.delta) ?? text(event.text));
                break;
            case 'session.output_audio.delta':
                if (this.handlers.OnAudio && typeof event.delta === 'string' && event.delta) {
                    this.FinishTranscript('user');
                    this.handlers.OnAudio(event.delta);
                }
                break;
            case 'session.usage.updated':
                this.usage('session', record(event.usage));
                break;
            case 'session.delegation.created':
                this.delegation(text(event.delegation_id));
                break;
            case 'response.event':
                this.response(record(event.event));
                break;
            case 'error': {
                const error = record(event.error);
                this.handlers.OnError?.(text(error?.message) || 'Unknown OpenAI Live error', text(error?.code));
                break;
            }
            case 'session.closed':
                this.handlers.OnClosed?.(text(event.reason));
                break;
        }
    }

    private appendDelta(role: RealtimeTranscript['Role'], delta?: string): void {
        if (!delta) return;
        this.FinishTranscript(role === 'user' ? 'assistant' : 'user');
        this.StartTranscript(role, role);
        this.AppendTranscript(role, delta);
    }

    private response(event?: JSONObject): void {
        switch (event?.type) {
            case 'response.output_item.done': {
                const item = record(event.item);
                if (item?.type === 'function_call') this.toolCall(item);
                break;
            }
            case 'response.function_call_arguments.done':
                this.toolCall(event);
                break;
            case 'response.completed':
            case 'response.done':
                this.completeResponse(record(event.response) ?? event);
                break;
        }
    }

    private toolCall(item: JSONObject): void {
        const id = text(item.call_id);
        const name = text(item.name);
        // Both function_call_arguments.done and output_item.done can describe the same invocation.
        if (!id || !name || !this.TrackToolCall(id, name)) return;
        this.FinishAssistant();
        this.handlers.OnToolCall?.({ CallID: id, ToolName: name, Arguments: text(item.arguments) ?? '{}' });
    }

    private delegation(id?: string): void {
        this.handlers.OnDelegation?.(id ? {
            CallID: id,
            ToolName: 'backend_delegation',
            Arguments: JSON.stringify({ delegation_id: id }),
        } : undefined);
    }

    private completeResponse(response: JSONObject): void {
        const id = text(response.id);
        if (id && this.countedResponses.has(id)) return;
        if (id) this.countedResponses.add(id);
        this.FinishAssistant();
        this.handlers.OnResponseCompleted?.();
        // Some response.done events put the usage fields on the event itself.
        const inline = response.input_tokens !== undefined || response.output_tokens !== undefined ||
            response.input_token_details !== undefined || response.output_token_details !== undefined || response.seconds !== undefined;
        this.usage('response', record(response.usage) ?? (inline ? response : undefined));
    }

    private usage(source: OpenAILiveUsage['Source'], raw?: JSONObject): void {
        const input = source === 'response' && MapRealtimeUsageModalityDetail(raw?.input_token_details);
        const output = source === 'response' && MapRealtimeUsageModalityDetail(raw?.output_token_details);
        this.handlers.OnUsage?.({
            Source: source,
            Raw: raw,
            InputTokens: typeof raw?.input_tokens === 'number' ? raw.input_tokens : 0,
            OutputTokens: typeof raw?.output_tokens === 'number' ? raw.output_tokens : 0,
            DurationSeconds: typeof raw?.seconds === 'number' ? raw.seconds : undefined,
            ...(input ? { InputTokenDetails: input } : {}),
            ...(output ? { OutputTokenDetails: output } : {}),
        });
    }

    public get HasAssistantText(): boolean {
        return !!this.PendingText('assistant');
    }

    public FinishAssistant(): void {
        this.FinishTranscript('assistant');
    }

    public CancelAssistant(): void {
        this.DiscardTranscript('assistant');
    }

    /** Keep the IDs until the host drains or times out the entire batch, including across local cancellation. */
    public EndToolBatch(): void {
        this.ClearToolCalls();
    }

    public override Reset(): void {
        super.Reset();
        this.countedResponses.clear();
    }
}
