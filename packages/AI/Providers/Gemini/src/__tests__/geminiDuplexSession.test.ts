import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REALTIME_CONNECTION_SETUP_TIMEOUT_MS, type ClientRealtimeSessionConfig, type JSONObject } from '@memberjunction/ai';
import { GeminiDuplexSession, MintGeminiDuplexSession } from '../geminiDuplexSession';

const model = 'gemini-live-duplex-1';
const config: ClientRealtimeSessionConfig = {
    Provider: 'gemini-duplex', Model: model, EphemeralToken: 'auth_tokens/scoped',
    ExpiresAt: '2030-01-01T00:00:00Z', SessionConfig: { interactionId: 'live-id' },
};
const connect = { event_type: 'interaction.connect', id: 'live-id' };
const mic = { Kind: 'audio', Data: Uint8Array.of(1, 2).buffer } as const;
const audio = { event_type: 'input.audio.append', data: 'AQI=' };
const sockets: FakeSocket[] = [];
const finalUsage = { event_type: 'interaction.completed', usage: { total_audio_seconds: 7 } };

class FakeSocket {
    static readonly OPEN = 1; // WebSocket.OPEN
    readyState = 0;
    sent: JSONObject[] = [];
    onopen?: () => void;
    onclose?: () => void;
    onerror?: () => void;
    onmessage?: (event: { data: string | ArrayBuffer }) => void;

    constructor(readonly url: URL) { sockets.push(this); }
    send(json: string): void { this.sent.push(JSON.parse(json)); }
    close(): void { this.readyState = 2; }
    Closed(): void { this.readyState = 3; this.onclose?.(); }
    Open(): void { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
    Emit(frame: object): void { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

async function start(overrides: Partial<ClientRealtimeSessionConfig> = {}) {
    const opening = GeminiDuplexSession.Open({ ...config, ...overrides }, []);
    const socket = sockets[0];
    socket.Open();
    socket.Emit({ event_type: 'interaction.connected' });
    return { session: await opening, socket };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    sockets.length = 0;
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('MintGeminiDuplexSession', () => {
    it('binds a single silent history, greeting, custom functions and voice before issuing a bounded credential', async () => {
        const post = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ id: 'session/1' }))
            .mockResolvedValueOnce(Response.json({ auth_token: 'auth_tokens/scoped' }));
        vi.stubGlobal('fetch', post);
        const result = await MintGeminiDuplexSession('server-secret', {
            Model: model, SystemPrompt: 'Be brief.\n\nMemory', InitialContext: 'Memory', MaxSessionSeconds: 90,
            Config: { voice: ' Kore ', firstMessage: ' Hello! ', reasoning: { level: 'high' }, unused: 'discard' },
            Tools: [{ Name: 'lookup', Description: 'Lookup', ParametersSchema: { type: 'object' } }],
        });
        const [[url, create], [mintUrl, mint]] = post.mock.calls;
        expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
        expect(create?.headers).toMatchObject({ 'x-goog-api-key': 'server-secret' });
        expect(JSON.parse(String(create?.body))).toEqual({
            model, store: false, input: 'Memory', input_mode: 'silent',
            system_instruction: 'Be brief.\n\nAt the start of the session, greet the user with this exact line: "Hello!"',
            generation_config: { thinking_level: 'high', speech_config: [{ voice: 'Kore' }] },
            tools: [{ type: 'function', name: 'lookup', description: 'Lookup', parameters: { type: 'object' } }],
        });
        expect(mintUrl).toBe(url + '/session%2F1/auth_tokens');
        expect(JSON.parse(String(mint?.body))).toEqual({ expire_time: new Date(Date.now() + 90000).toISOString() });
        expect(result).toMatchObject({ EphemeralToken: 'auth_tokens/scoped', SessionMaxSeconds: 90, SessionConfig: { interactionId: 'session/1' } });
        expect(JSON.stringify(result)).not.toMatch(/server-secret|Memory|Be brief|lookup/);
    });

    it('defaults thinking_level to low when reasoning effort is omitted', async () => {
        const post = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ id: 'session/low' }))
            .mockResolvedValueOnce(Response.json({ auth_token: 'auth_tokens/scoped' }));
        vi.stubGlobal('fetch', post);
        await MintGeminiDuplexSession('server-secret', {
            Model: model,
            SystemPrompt: 'Be concise.',
        });
        const body = JSON.parse(String(post.mock.calls[0][1]?.body)) as { generation_config?: { thinking_level?: string } };
        expect(body.generation_config?.thinking_level).toBe('low');
    });

    it('preserves independent instructions and never forwards rejected credential responses', async () => {
        const post = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ id: 'id' }))
            .mockResolvedValueOnce(new Response('secret detail', { status: 403 }));
        vi.stubGlobal('fetch', post);
        await expect(MintGeminiDuplexSession('key', { Model: model, SystemPrompt: 'Guide', InitialContext: 'History' }))
            .rejects.toThrow(/^Gemini Duplex credential mint failed \(HTTP 403\)$/);
        expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toMatchObject({ system_instruction: 'Guide', input: 'History' });
    });
});

describe('GeminiDuplexSession', () => {
    it('rejects incomplete interaction metadata before opening a socket', async () => {
        await expect(GeminiDuplexSession.Open({ ...config, SessionConfig: {} }, [])).rejects.toThrow('interaction ID');
        expect(sockets).toHaveLength(0);
    });

    it('waits for ACK, fills gaps with PCM silence and sends JPEG at most once a second', async () => {
        const opening = GeminiDuplexSession.Open(config, []);
        const socket = sockets[0];
        socket.Open();
        expect(socket.url.searchParams.get('auth_token')).toBe(config.EphemeralToken);
        await vi.advanceTimersByTimeAsync(500);
        expect(socket.sent).toEqual([connect]);
        socket.Emit({ event_type: 'interaction.connected' });
        const session = await opening;
        vi.advanceTimersByTime(50);
        session.SendInput(mic);
        vi.advanceTimersByTime(50);
        expect(socket.sent).toEqual([connect, audio]);
        vi.advanceTimersByTime(100);
        expect(socket.sent[2]).toEqual({ event_type: 'input.audio.append', data: Buffer.alloc(3200).toString('base64') });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        session.SendInput({ ...mic, MimeType: 'audio/pcm;rate=8000' });
        session.SendInput({ ...mic, Kind: 'video', MimeType: 'image/png' });
        expect(socket.sent).toHaveLength(3);
        const jpeg = { ...mic, Kind: 'video', MimeType: 'image/jpeg' } as const;
        session.SendInput(jpeg);
        vi.advanceTimersByTime(999);
        session.SendInput(jpeg);
        vi.advanceTimersByTime(1);
        session.SendInput(jpeg);
        const video = { event_type: 'input.video.append', mime_type: 'image/jpeg', data: 'AQI=' };
        expect(socket.sent.filter(f => f.event_type === video.event_type)).toEqual([video, video]);
        socket.Closed();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('holds speech and late tool results through a single drain without losing transcript or billing state', async () => {
        const { session, socket } = await start();
        const transcript = vi.fn(), usage = vi.fn(), tool = vi.fn(), output = vi.fn();
        session.OnTranscript(transcript);
        session.OnUsage(usage);
        session.OnToolCall(tool);
        session.OnOutput(output);
        socket.Emit({ event_type: 'output.transcript.start', transcript_id: 'm', source: 'model' });
        socket.Emit({ event_type: 'output.transcript.delta', transcript_id: 'm', text: 'Checking' });
        socket.Emit({ event_type: 'output.transcript.start', transcript_id: 'u', source: 'user' });
        socket.Emit({ event_type: 'output.transcript.delta', transcript_id: 'u', text: 'Thanks' });
        socket.Emit({ event_type: 'output.transcript.stop', transcript_id: 'u' });
        socket.Emit({ event_type: 'function_call', name: 'lookup', call_id: 'a', arguments: { city: 'Seattle' } });
        socket.Emit({ ...finalUsage, event_type: 'interaction.status_update' });
        expect(tool).toHaveBeenCalledTimes(1);
        expect(tool).toHaveBeenCalledWith({ CallID: 'a', ToolName: 'lookup', Arguments: '{"city":"Seattle"}' });
        expect(transcript).toHaveBeenLastCalledWith({ Role: 'user', Text: 'Thanks', IsFinal: true });
        expect(usage).toHaveBeenCalledWith(expect.objectContaining({ DurationSeconds: 7 }));
        socket.Emit({ event_type: 'interaction.requires_reconnection' });
        expect(socket.sent.at(-1)).toEqual({ event_type: 'interaction.disconnect' });
        session.SendInput(mic);
        expect(sockets).toHaveLength(1);
        socket.Closed();
        const second = sockets[1];
        expect(second.url.href).toBe(socket.url.href);
        second.Open();
        await session.SendToolResult('a', '{"sunny":true}');
        session.SendInput(mic);
        expect(second.sent).toEqual([connect]);
        second.Emit({ event_type: 'interaction.connected' });
        await vi.advanceTimersByTimeAsync(0);
        expect(second.sent).toEqual([connect, audio,
            { event_type: 'function_result', call_id: 'a', name: 'lookup', result: { sunny: true }, is_error: false }, audio]);
        socket.Emit({ event_type: 'error' });
        second.Emit({ event_type: 'output.transcript.stop', transcript_id: 'm' });
        expect(transcript).toHaveBeenLastCalledWith({ Role: 'assistant', Text: 'Checking', IsFinal: true });
        second.onmessage?.({ data: new TextEncoder().encode('{"event_type":"output.audio.append","data":"AQI="}').buffer });
        expect(output).toHaveBeenCalledWith(mic.Data);
        const closing = session.Close();
        expect(second.sent.at(-1)).toEqual({ event_type: 'interaction.complete' });
        second.Emit(finalUsage);
        await closing;
        expect(usage).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('survives malformed frames, suppresses listen-only audio and drains final usage on hangup', async () => {
        const { session, socket } = await start({ OutputMode: 'listen-only' });
        const errors = vi.fn(), output = vi.fn(), usage = vi.fn();
        session.OnError(errors);
        session.OnOutput(output);
        session.OnUsage(usage);
        socket.onmessage?.({ data: '{' });
        expect(errors).toHaveBeenCalledWith(expect.objectContaining({ Fatal: false }));
        socket.Emit({ event_type: 'output.audio.append', data: 'AQI=' });
        expect(output).not.toHaveBeenCalled();
        const closing = session.Close();
        socket.Emit(finalUsage);
        await closing;
        await session.Close();
        expect(usage).toHaveBeenCalledWith(expect.objectContaining({ DurationSeconds: 7 }));
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['timeout', 'error', 'failed', 'closed'])('releases an unconfirmed socket on %s', async reason => {
        const rejection = expect(GeminiDuplexSession.Open(config, [])).rejects.toThrow(/setup|connection/);
        const socket = sockets[0];
        socket.Open();
        if (reason === 'timeout') await vi.advanceTimersByTimeAsync(REALTIME_CONNECTION_SETUP_TIMEOUT_MS);
        if (reason === 'error') socket.onerror?.();
        if (reason === 'failed') socket.Emit({ event_type: 'interaction.status_update', status: 'failed' });
        if (reason === 'closed') socket.Closed();
        await rejection;
        expect(socket.readyState).toBeGreaterThan(FakeSocket.OPEN);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('closes once on a failed replacement leg without recursively opening another', async () => {
        const { session, socket } = await start();
        const closed = vi.fn(), errors = vi.fn();
        session.OnClose(closed);
        session.OnError(errors);
        socket.Emit({ event_type: 'interaction.requires_reconnection' });
        socket.Closed();
        sockets[1].Closed();
        await vi.advanceTimersByTimeAsync(0);
        expect(sockets).toHaveLength(2);
        expect(closed).toHaveBeenCalledTimes(1);
        expect(errors).toHaveBeenCalledWith(expect.objectContaining({ Fatal: true }));
        expect(vi.getTimerCount()).toBe(0);
    });
});
