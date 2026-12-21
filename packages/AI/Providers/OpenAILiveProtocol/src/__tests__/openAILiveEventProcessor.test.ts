import { describe, expect, it, vi } from 'vitest';
import { OpenAILiveEventProcessor } from '../index';

function fixture() {
    const handlers = {
        OnTranscript: vi.fn(), OnToolCall: vi.fn(), OnDelegation: vi.fn(), OnUsage: vi.fn(),
        OnAudio: vi.fn(), OnResponseCompleted: vi.fn(), OnError: vi.fn(),
    };
    const processor = new OpenAILiveEventProcessor(handlers);
    const receive = (event: object) => processor.Receive(JSON.stringify(event));
    const response = (event: object) => receive({ type: 'response.event', event });
    return { ...handlers, processor, receive, response };
}

describe('OpenAILiveEventProcessor', () => {
    it('delivers incremental text and finalizes each speaker exactly once on a floor change or flush', () => {
        const { processor, receive, OnTranscript } = fixture();
        receive({ type: 'session.input_transcript.delta', text: 'Hello' });
        receive({ type: 'session.input_transcript.delta', delta: ' there' });
        receive({ type: 'session.output_transcript.delta', delta: 'Hi' });
        processor.Flush();
        processor.Flush();
        expect(OnTranscript.mock.calls).toEqual([
            [{ Role: 'user', Text: 'Hello', IsFinal: false }],
            [{ Role: 'user', Text: ' there', IsFinal: false }],
            [{ Role: 'user', Text: 'Hello there', IsFinal: true }],
            [{ Role: 'assistant', Text: 'Hi', IsFinal: false }],
            [{ Role: 'assistant', Text: 'Hi', IsFinal: true }],
        ]);
    });

    it('finishes input before forwarding socket audio, without decoding the audio', () => {
        const { receive, OnAudio, OnTranscript } = fixture();
        receive({ type: 'session.input_transcript.delta', delta: 'question' });
        receive({ type: 'session.output_audio.delta', delta: 'AA==' });
        expect(OnTranscript).toHaveBeenLastCalledWith({ Role: 'user', Text: 'question', IsFinal: true });
        expect(OnAudio).toHaveBeenCalledWith('AA==');
        expect(OnTranscript.mock.invocationCallOrder[1]).toBeLessThan(OnAudio.mock.invocationCallOrder[0]);
    });

    it('discards cancelled assistant text and preserves deduplication until the batch drains', () => {
        const { processor, receive, response, OnTranscript, OnToolCall } = fixture();
        const item = { type: 'function_call', name: 'lookup', call_id: 'c', arguments: '{"key":1}' };
        response({ type: 'response.output_item.done', item });
        receive({ type: 'session.output_transcript.delta', delta: 'partial' });
        processor.CancelAssistant();
        response({ ...item, type: 'response.function_call_arguments.done' });
        processor.Flush();
        expect(OnTranscript).toHaveBeenCalledTimes(1);
        expect(OnToolCall).toHaveBeenCalledExactlyOnceWith({ CallID: 'c', ToolName: 'lookup', Arguments: item.arguments });
        processor.EndToolBatch();
        response({ ...item, type: 'response.function_call_arguments.done' });
        expect(OnToolCall).toHaveBeenCalledTimes(2);
    });

    it('keeps backend delegation distinct from a function call with the same ID', () => {
        const { receive, response, OnDelegation, OnToolCall } = fixture();
        receive({ type: 'session.delegation.created', delegation_id: 'd' });
        response({ type: 'response.function_call_arguments.done', call_id: 'd', name: 'lookup' });
        expect(OnDelegation).toHaveBeenCalledWith({ CallID: 'd', ToolName: 'backend_delegation', Arguments: '{"delegation_id":"d"}' });
        expect(OnToolCall).toHaveBeenCalledWith({ CallID: 'd', ToolName: 'lookup', Arguments: '{}' });
    });

    it('counts each completed response once without closing the next turn on a replay', () => {
        const { processor, receive, response, OnUsage, OnResponseCompleted } = fixture();
        receive({ type: 'session.usage.updated', usage: { seconds: 20 } });
        const payload = { id: 'r', usage: { input_tokens: 4, output_tokens: 2, input_token_details: { audio_tokens: 3 } } };
        response({ type: 'response.completed', response: payload });
        receive({ type: 'session.output_transcript.delta', delta: 'another turn' });
        response({ type: 'response.done', response: payload });
        expect(OnUsage).toHaveBeenCalledTimes(2);
        expect(OnUsage).toHaveBeenNthCalledWith(1, expect.objectContaining({ DurationSeconds: 20, Source: 'session' }));
        expect(OnUsage).toHaveBeenNthCalledWith(2, expect.objectContaining({
            InputTokens: 4, OutputTokens: 2, InputTokenDetails: { AudioTokens: 3 }, Source: 'response',
        }));
        expect(OnResponseCompleted).toHaveBeenCalledTimes(1);
        expect(processor.HasAssistantText).toBe(true);
        processor.Reset();
        expect(processor.HasAssistantText).toBe(false);
        response({ type: 'response.done', response: payload });
        expect(OnUsage).toHaveBeenCalledTimes(3);
    });

    it('ignores malformed frames, unwrapped Responses events and incomplete function calls', () => {
        const { processor, receive, response, OnToolCall, OnTranscript } = fixture();
        for (const raw of ['null', '[1]', '{', '"test"']) processor.Receive(raw);
        receive({ type: 'session.output_transcript.delta', delta: 2 });
        receive({ type: 'response.function_call_arguments.done', call_id: 'a', name: 'invalid' });
        response({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'b' } });
        expect(OnToolCall).not.toHaveBeenCalled();
        expect(OnTranscript).not.toHaveBeenCalled();
    });

    it('reads only the pending handshake without ingesting another session’s transcript', () => {
        const read = (event: object) => OpenAILiveEventProcessor.ReadHandshake(JSON.stringify(event));
        expect(read({ type: 'session.started', session_id: 's' })).toEqual({ Started: true, SessionID: 's' });
        expect(read({ type: 'session.started', session: { id: 'live_webrtc_1' } })).toEqual({ Started: true, SessionID: 'live_webrtc_1' });
        expect(read({ type: 'error', error: { message: 'not ready' } })).toEqual({ Started: false, Error: 'not ready' });
        expect(read({ type: 'session.output_transcript.delta', delta: 'early' })).toBeUndefined();
    });

    it('dispatches session.paused, session.resumed, and nested session.id on session.started', () => {
        const OnStarted = vi.fn();
        const OnPaused = vi.fn();
        const OnResumed = vi.fn();
        const processor = new OpenAILiveEventProcessor({ OnTranscript: vi.fn(), OnStarted, OnPaused, OnResumed });
        processor.Receive(JSON.stringify({ type: 'session.started', session: { id: 'live_42' } }));
        processor.Receive(JSON.stringify({ type: 'session.paused' }));
        processor.Receive(JSON.stringify({ type: 'session.resumed' }));
        expect(OnStarted).toHaveBeenCalledWith('live_42');
        expect(OnPaused).toHaveBeenCalledTimes(1);
        expect(OnResumed).toHaveBeenCalledTimes(1);
    });
});
