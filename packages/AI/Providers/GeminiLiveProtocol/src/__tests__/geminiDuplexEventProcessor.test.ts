import { describe, expect, it, vi } from 'vitest';
import { GeminiDuplexEventProcessor } from '../index';

const frames = {
    ModelStart: { event_type: 'output.transcript.start', transcript_id: 'm', source: 'model' },
    ModelDelta: { event_type: 'output.transcript.delta', transcript_id: 'm', text: 'Checking' },
    ModelStop: { event_type: 'output.transcript.stop', transcript_id: 'm' },
    Tool: { event_type: 'function_call', name: 'lookup', call_id: 'a', arguments: { city: 'Seattle' } },
    Usage: {
        event_type: 'interaction.status_update',
        usage: {
            total_audio_seconds: 5, total_audio_video_seconds: 2, total_input_tokens: 18,
            total_output_tokens: 12, total_thought_tokens: 3, total_cached_tokens: 4,
        },
    },
};

function capture() {
    const handlers = { OnTranscript: vi.fn(), OnUsage: vi.fn(), OnToolCall: vi.fn(), OnError: vi.fn(), OnAudio: vi.fn() };
    const events = new GeminiDuplexEventProcessor(handlers);
    return { events, ...handlers, receive: (frame: object) => events.Receive(JSON.stringify(frame)) };
}

describe('GeminiDuplexEventProcessor', () => {
    it('keeps simultaneous speakers separate, drops interim and echoed text and flushes once', () => {
        const { events, receive, OnTranscript } = capture();
        [
            frames.ModelStart, frames.ModelDelta,
            { event_type: 'output.transcript.start', transcript_id: 'u', source: 'user' },
            { event_type: 'output.transcript.delta', transcript_id: 'u', transcription_type: 'interim', text: 'no' },
            { event_type: 'step.created', text: 'echo' },
            { event_type: 'output.transcript.delta', transcript_id: 'u', text: 'yes' },
            frames.ModelStart, { ...frames.ModelDelta, text: ' now' },
            { event_type: 'output.transcript.stop', transcript_id: 'u' },
        ].forEach(receive);
        events.Flush();
        receive(frames.ModelStop);
        events.Flush();
        expect(OnTranscript.mock.calls.flat()).toEqual([
            { Role: 'assistant', Text: 'Checking', IsFinal: false },
            { Role: 'user', Text: 'yes', IsFinal: false },
            { Role: 'assistant', Text: ' now', IsFinal: false },
            { Role: 'user', Text: 'yes', IsFinal: true },
            { Role: 'assistant', Text: 'Checking now', IsFinal: true },
        ]);
    });

    it('turns partial cumulative counters into token deltas and duration snapshots without double billing', () => {
        const { receive, OnUsage } = capture();
        receive(frames.Usage);
        receive({ ...frames.Usage, usage: { total_output_tokens: 14, total_audio_seconds: 6 } });
        receive({ ...frames.Usage, usage: { total_input_tokens: -1, total_audio_seconds: 'invalid' } });
        receive({ ...frames.Usage, event_type: 'interaction.completed' });
        expect(OnUsage.mock.calls.flat()).toEqual([
            { InputTokens: 18, OutputTokens: 15, DurationSeconds: 7, InputTokenDetails: { CachedTokens: 4, VideoSeconds: 2 } },
            { InputTokens: 0, OutputTokens: 2, DurationSeconds: 8, InputTokenDetails: { CachedTokens: 0, VideoSeconds: 2 } },
        ]);
    });

    it('matches parallel results by ID exactly once and removes scheduling metadata', () => {
        const { events, receive, OnToolCall } = capture();
        receive(frames.Tool);
        receive(frames.Tool);
        receive({ ...frames.Tool, name: 'other', arguments: '{}', call_id: 'b' });
        expect(OnToolCall.mock.calls.flat()).toEqual([
            { CallID: 'a', ToolName: 'lookup', Arguments: '{"city":"Seattle"}' },
            { CallID: 'b', ToolName: 'other', Arguments: '{}' },
        ]);
        expect(JSON.parse(events.ToolResult('b', 'plain'))).toEqual({
            event_type: 'function_result', call_id: 'b', name: 'other', is_error: false, result: { output: 'plain' },
        });
        expect(JSON.parse(events.ToolResult('a', '{"Success":false,"__mj_scheduling":"SILENT"}'))).toEqual({
            event_type: 'function_result', call_id: 'a', name: 'lookup', is_error: true, result: { Success: false },
        });
        expect(() => events.ToolResult('a', '{}')).toThrow(/no matching call/);
    });

    it('distinguishes invalid JSON from fatal provider errors and hides token-bearing URLs', () => {
        const { events, receive, OnError } = capture();
        expect(events.Receive('{')).toBeUndefined();
        expect(OnError).toHaveBeenCalledWith(expect.objectContaining({ Fatal: false }));
        receive({ event_type: 'error', error: { code: 403, message: 'Invalid ?auth_token=secret' } });
        expect(OnError).toHaveBeenLastCalledWith({ Message: 'Gemini Live interaction failed', Code: '403', Fatal: true });
    });

    it('distinguishes attachment, drain and terminal events from ordinary data', () => {
        const { receive, OnAudio, OnUsage, OnError } = capture();
        expect(receive({ event_type: 'interaction.connected' })).toBe('connected');
        expect(receive({ event_type: 'output.audio.append', data: 'AQI=' })).toBeUndefined();
        expect(OnAudio).toHaveBeenCalledWith('AQI=');
        expect(receive({ event_type: 'interaction.requires_reconnection' })).toBe('reconnect');
        expect(receive({ ...frames.Usage, event_type: 'interaction.completed' })).toBe('ended');
        expect(OnUsage).toHaveBeenCalledOnce();
        expect(receive({ event_type: 'interaction.cancelled' })).toBe('ended');
        expect(receive({ event_type: 'step.delta' })).toBeUndefined();
        expect(OnError).not.toHaveBeenCalled();
    });

    it('encodes Gemini control, PCM and JPEG envelopes without transport state', () => {
        expect(JSON.parse(GeminiDuplexEventProcessor.Connect('live-id'))).toEqual({ event_type: 'interaction.connect', id: 'live-id' });
        expect(JSON.parse(GeminiDuplexEventProcessor.Disconnect())).toEqual({ event_type: 'interaction.disconnect' });
        expect(JSON.parse(GeminiDuplexEventProcessor.Complete())).toEqual({ event_type: 'interaction.complete' });
        expect(JSON.parse(GeminiDuplexEventProcessor.AppendAudio('AQI='))).toEqual({ event_type: 'input.audio.append', data: 'AQI=' });
        expect(JSON.parse(GeminiDuplexEventProcessor.AppendVideo('AAAA'))).toEqual({
            event_type: 'input.video.append', mime_type: 'image/jpeg', data: 'AAAA',
        });
    });

    it('retains transcript, tool and accounting state across a transport drain, then clears it on reset', () => {
        const { receive, events, OnTranscript, OnUsage } = capture();
        [frames.ModelStart, frames.ModelDelta, frames.Tool, frames.Usage,
            { event_type: 'interaction.requires_reconnection' }, { event_type: 'interaction.connected' },
            frames.Usage, frames.ModelStop].forEach(receive);
        expect(OnTranscript).toHaveBeenLastCalledWith({ Role: 'assistant', Text: 'Checking', IsFinal: true });
        expect(OnUsage).toHaveBeenCalledOnce();
        expect(JSON.parse(events.ToolResult('a', '{}')).name).toBe('lookup');
        receive({ ...frames.Tool, call_id: 'pending' });
        events.Reset();
        expect(() => events.ToolResult('pending', '{}')).toThrow(/no matching call/);
        receive(frames.Usage);
        expect(OnUsage).toHaveBeenCalledTimes(2);
    });
});
