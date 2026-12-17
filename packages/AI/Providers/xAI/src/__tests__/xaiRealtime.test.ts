import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock @memberjunction/global so @RegisterClass is a no-op decorator while keeping BaseSingleton intact.
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
        ToJSONSafe: (value: unknown) => value,
    };
});

// Mock @memberjunction/ai — the driver now subclasses the OpenAI provider's OpenAIRealtime, and
// importing `@memberjunction/ai-openai` evaluates that package's whole index (LLM, embeddings,
// TTS, image, realtime modules), so every base class those modules EXTEND at module-evaluation
// time must exist here alongside BaseModel/BaseRealtimeModel. The realtime type aliases
// (RealtimeSessionParams, etc.) are compile-time interfaces and need no runtime mock.
vi.mock('@memberjunction/ai', async () => {
    const { BaseModel } = await import('../../../../Core/src/generic/baseModel');
    const baseRealtime = await import('../../../../Core/src/generic/baseRealtime');
    const realtimeMemory = await import('../../../../Core/src/generic/realtimeConversationMemory');
    // Base classes the OpenAI provider's other modules extend during module evaluation.
    class BaseLLM extends BaseModel {}
    class BaseEmbeddings extends BaseModel {}
    class BaseAudioGenerator extends BaseModel {}
    class BaseTextToSpeech extends BaseModel {}
    class BaseSpeechToText extends BaseModel {}
    class BaseImageGenerator extends BaseModel {}
    class BaseDecision extends BaseModel {}
    class BaseSystemOneDecision extends BaseDecision {}
    class ErrorAnalyzer {
        public static analyzeError(): Record<string, never> {
            return {};
        }
    }
    const RealtimeDiagLog = () => { /* no-op in tests */ };
    const { IsTranscriptContinuation } = await import('../../../../Core/src/generic/transcriptContinuation');
    const { ResolveResponseDoneUsage, MapRealtimeUsageModalityDetail } = await import('../../../../Core/src/generic/realtimeUsage');
    const { NormalizeTurnDetectionSettings } = await import('../../../../Core/src/generic/turnDetectionSettings');
    const { RealtimeDroppedInputReporter } = await import('../../../../Core/src/generic/realtimeDroppedInputReporter');
    const realtimeConnectionSetup = await import('../../../../Core/src/generic/realtimeConnectionSetup');
    const realtimeEventProcessor = await import('../../../../Core/src/generic/baseRealtimeEventProcessor');
    return {
        BaseModel,
        ...baseRealtime,
        ...realtimeMemory,
        ...realtimeConnectionSetup,
        ...realtimeEventProcessor,
        BaseLLM,
        BaseEmbeddings,
        BaseAudioGenerator,
        BaseTextToSpeech,
        BaseSpeechToText,
        BaseImageGenerator,
        BaseDecision,
        BaseSystemOneDecision,
        ErrorAnalyzer,
        RealtimeDiagLog,
        IsTranscriptContinuation,
        ResolveResponseDoneUsage,
        MapRealtimeUsageModalityDetail,
        NormalizeTurnDetectionSettings,
        RealtimeDroppedInputReporter,
    };
});

// Mock the SDK WebSocket so importing the driver never touches the network. The driver's
// createConnection() is overridden in tests, so this constructor is never actually invoked.
vi.mock('openai/realtime/websocket', () => ({
    OpenAIRealtimeWebSocket: vi.fn(),
}));

// Capture the OpenAI constructor options so we can assert the xAI base URL redirection.
const openAICtor = vi.fn();
vi.mock('openai', () => ({
    OpenAI: vi.fn().mockImplementation(function (this: Record<string, unknown>, opts: Record<string, unknown>) {
        openAICtor(opts);
        return this;
    }),
}));

import { xAIRealtime, xAIRealtimeSession, IxAIRealtimeConnection } from '../models/xaiRealtime';
import type { OpenAIRealtimeError } from 'openai/realtime/index';
import type { RealtimeServerEvent, RealtimeClientEvent } from 'openai/resources/realtime/realtime';
import type { ClientSecretCreateParams, ClientSecretCreateResponse } from 'openai/resources/realtime/client-secrets';

/**
 * In-memory fake connection: records every outbound `send`, lets tests fire server events to all
 * `'event'` listeners (and SDK-level errors to `'error'` listeners), exposes a fake raw socket
 * whose `'close'` listeners tests can fire, and tracks open/closed state. No network, fully
 * deterministic.
 */
class FakeConnection implements IxAIRealtimeConnection {
    public Sent: RealtimeClientEvent[] = [];
    public Closed = false;
    /**
     * Behave like the real `OpenAIRealtimeWebSocket`: the socket is still CONNECTING when the driver gets it, a
     * `send` before it opens is dropped and reported as the SDK's 'could not send data' error, and the server's
     * `session.created` is the first frame after it opens.
     */
    public RequireOpen = false;
    private open = false;
    /** Fire `session.created` on its own once the session listens, as the real socket does once it opens. */
    public AutoSessionCreated = true;
    private listeners: Array<(event: RealtimeServerEvent) => void> = [];
    private errorListeners: Array<(error: OpenAIRealtimeError) => void> = [];
    private socketCloseListeners: Array<() => void> = [];

    /** Fake raw-socket surface (the driver only uses addEventListener('close', ...)). */
    public socket = {
        addEventListener: (_type: 'close', listener: () => void): void => {
            this.socketCloseListeners.push(listener);
        },
    };

    public on(event: 'event', listener: (event: RealtimeServerEvent) => void): void;
    public on(event: 'error', listener: (error: OpenAIRealtimeError) => void): void;
    public on(
        event: 'event' | 'error',
        listener: ((event: RealtimeServerEvent) => void) | ((error: OpenAIRealtimeError) => void)
    ): void {
        if (event === 'event') {
            const eventListener = listener as (event: RealtimeServerEvent) => void;
            this.listeners.push(eventListener);
            if (this.AutoSessionCreated) {
                // Each session on this (reused) fake hears its own session.created, as each real socket sends one.
                queueMicrotask(() => {
                    if (this.AutoSessionCreated && this.listeners.includes(eventListener)) {
                        this.open = true;
                        eventListener({ type: 'session.created', event_id: 'auto-created' } as RealtimeServerEvent);
                    }
                });
            }
        } else {
            this.errorListeners.push(listener as (error: OpenAIRealtimeError) => void);
        }
    }
    public off(event: 'event', listener: (event: RealtimeServerEvent) => void): void;
    public off(event: 'error', listener: (error: OpenAIRealtimeError) => void): void;
    public off(
        event: 'event' | 'error',
        listener: ((event: RealtimeServerEvent) => void) | ((error: OpenAIRealtimeError) => void)
    ): void {
        if (event === 'event') {
            this.listeners = this.listeners.filter((l) => l !== listener);
        } else {
            this.errorListeners = this.errorListeners.filter((l) => l !== listener);
        }
    }
    public send(event: RealtimeClientEvent): void {
        if (this.RequireOpen && !this.open) {
            this.FireError(makeSdkError('could not send data'));
            return;
        }
        this.Sent.push(event);
    }
    public close(): void {
        this.Closed = true;
    }
    /** Test helper: dispatch a server event to all registered listeners. */
    public Fire(event: RealtimeServerEvent): void {
        if (event.type === 'session.created') {
            this.open = true;
        }
        for (const l of [...this.listeners]) {
            l(event);
        }
    }
    /** Test helper: dispatch an SDK-level error to all registered error listeners. */
    public FireError(error: OpenAIRealtimeError): void {
        for (const l of this.errorListeners) {
            l(error);
        }
    }
    /** Test helper: fire the raw socket's close listeners. */
    public FireSocketClose(): void {
        for (const l of this.socketCloseListeners) {
            l();
        }
    }
    public get ListenerCount(): number {
        return this.listeners.length;
    }
    public get ErrorListenerCount(): number {
        return this.errorListeners.length;
    }
}

/** Builds a minimal OpenAIRealtimeError-shaped object (the class is just Error + two fields). */
function makeSdkError(message: string, providerError?: { code?: string | null }): OpenAIRealtimeError {
    const err = new Error(message) as OpenAIRealtimeError;
    if (providerError) {
        err.error = { message, type: 'invalid_request_error', code: providerError.code };
    }
    return err;
}

/** Driver subclass that injects the fake connection through the createConnection seam. */
class TestablexAIRealtime extends xAIRealtime {
    public Fake = new FakeConnection();
    protected override createConnection(): IxAIRealtimeConnection {
        return this.Fake;
    }
}

/** Driver subclass that captures the mint request + returns a fake ephemeral secret (no network). */
class ClientDirectTestablexAI extends xAIRealtime {
    public MintBody: ClientSecretCreateParams | null = null;
    protected override async mintClientSecret(body: ClientSecretCreateParams): Promise<ClientSecretCreateResponse> {
        this.MintBody = body;
        return {
            value: 'ephem-xai-123',
            expires_at: 1893456000,
            session: { type: 'realtime' } as ClientSecretCreateResponse['session'],
        };
    }
}

describe('xAIRealtime start config on a socket that is still connecting', () => {
    it('sends the start session.update only once the socket is open, so the config reaches xAI', async () => {
        const driver = new TestablexAIRealtime('xai-key');
        driver.Fake.RequireOpen = true;
        driver.Fake.AutoSessionCreated = false;
        const session = (await driver.StartSession({
            Model: 'grok-voice',
            SystemPrompt: 'sys',
            Config: { turnDetection: { Eagerness: 'high' } },
        })) as xAIRealtimeSession;
        const applied = session.WaitForConfigApplied();
        driver.Fake.Fire({ type: 'session.created', event_id: 'e1' } as RealtimeServerEvent);
        await expect(applied).resolves.toBeUndefined();
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        expect(update?.type === 'session.update' && update.session.type === 'realtime' ? update.session.audio?.input?.turn_detection : null)
            .toMatchObject({ type: 'server_vad', silence_duration_ms: 400 });
    });
});

describe('xAIRealtime construction', () => {
    beforeEach(() => {
        openAICtor.mockClear();
    });

    it('points the OpenAI SDK client at the xAI base URL so the realtime socket resolves to api.x.ai', () => {
        new TestablexAIRealtime('xai-key');
        expect(openAICtor).toHaveBeenCalledWith({ apiKey: 'xai-key', baseURL: 'https://api.x.ai/v1' });
    });

    it('advertises client-direct support (Grok Voice supports browser-direct WebSocket sessions)', () => {
        expect(new TestablexAIRealtime('k').SupportsClientDirect).toBe(true);
    });

    it('CreateClientSession mints a well-formed config (Provider xai, token, model, instructions, tools)', async () => {
        const driver = new ClientDirectTestablexAI('k');
        const cfg = await driver.CreateClientSession({
            Model: 'grok-voice',
            SystemPrompt: 'be the voice',
            Tools: [{ Name: 'invoke-target-agent', Description: 'run target', ParametersSchema: { type: 'object' } }],
        });
        expect(cfg.Provider).toBe('xai');
        expect(cfg.Model).toBe('grok-voice');
        expect(cfg.EphemeralToken).toBe('ephem-xai-123');
        expect(cfg.ExpiresAt).toBe(new Date(1893456000 * 1000).toISOString());
        const sc = cfg.SessionConfig as Record<string, unknown>;
        expect(sc.type).toBe('realtime');
        expect(sc.model).toBe('grok-voice');
        expect(sc.instructions).toBe('be the voice');
        expect(Array.isArray(sc.tools)).toBe(true);
        // User input transcription opted in so both sides of the conversation are captured.
        expect((sc.audio as Record<string, unknown>).input).toBeDefined();
        // The mint request carried the same server-controlled session config.
        expect((driver.MintBody?.session as Record<string, unknown> | undefined)?.instructions).toBe('be the voice');
    });

    it('CreateClientSession omits tools when none are provided', async () => {
        const cfg = await new ClientDirectTestablexAI('k').CreateClientSession({ Model: 'grok-voice', SystemPrompt: 'hi' });
        expect((cfg.SessionConfig as Record<string, unknown>).tools).toBeUndefined();
    });

    it('CreateClientSession carries the 7200s xAI cap as MaxSessionSeconds (not the OpenAI 3600)', async () => {
        const cfg = await new ClientDirectTestablexAI('k').CreateClientSession({ Model: 'grok-voice', SystemPrompt: 'hi' });
        expect(cfg.MaxSessionSeconds).toBe(7200);
        const host = await new ClientDirectTestablexAI('k').CreateClientSession({ Model: 'grok-voice', SystemPrompt: 'hi', MaxSessionSeconds: 900 });
        expect(host.MaxSessionSeconds).toBe(900);
    });
});

describe('xAIRealtime', () => {
    let driver: TestablexAIRealtime;

    beforeEach(() => {
        openAICtor.mockClear();
        driver = new TestablexAIRealtime('test-key');
    });

    describe('StartSession config', () => {
        it('sends session.update with instructions on start', async () => {
            await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'be helpful' });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            expect(update).toBeDefined();
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                expect(update.session.instructions).toBe('be helpful');
            } else {
                throw new Error('expected realtime session.update');
            }
        });

        it('maps Tools into native function tools at start', async () => {
            await driver.StartSession({
                Model: 'grok-voice',
                SystemPrompt: 'sys',
                Tools: [{ Name: 'GetWeather', Description: 'weather', ParametersSchema: { type: 'object' } }],
            });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                const tools = update.session.tools ?? [];
                expect(tools).toHaveLength(1);
                expect(tools[0]).toMatchObject({
                    type: 'function',
                    name: 'GetWeather',
                    description: 'weather',
                    parameters: { type: 'object' },
                });
            } else {
                throw new Error('expected realtime session.update with tools');
            }
        });

        it('seeds InitialContext as a user text message', async () => {
            await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', InitialContext: 'prior chat' });
            const create = driver.Fake.Sent.find((e) => e.type === 'conversation.item.create');
            expect(create).toBeDefined();
            if (create?.type === 'conversation.item.create' && create.item.type === 'message') {
                expect(create.item.role).toBe('user');
                expect(create.item.content[0]).toMatchObject({ type: 'input_text', text: 'prior chat' });
            } else {
                throw new Error('expected conversation.item.create user message');
            }
        });

        it('opts into USER input transcription on the start session.update (both-role transcript parity)', async () => {
            await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                // input transcription (both-role parity) AND explicit server-VAD turn detection with
                // create_response, so Grok commits the user's turn and auto-replies (+ barge-in interrupt).
                expect(update.session.audio).toEqual({
                    input: {
                        transcription: { model: 'whisper-1' },
                        turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true },
                    },
                });
            } else {
                throw new Error('expected realtime session.update');
            }
        });

        it('merges a Config bag audio override into the default audio block (the bag leaf wins, built turn_detection survives)', async () => {
            await driver.StartSession({
                Model: 'grok-voice',
                SystemPrompt: 'sys',
                Config: { audio: { input: { transcription: { model: 'grok-transcribe' } } } },
            });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                expect(update.session.audio).toEqual({
                    input: {
                        transcription: { model: 'grok-transcribe' },
                        turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true },
                    },
                });
            } else {
                throw new Error('expected realtime session.update');
            }
        });

        it('a raw audio override merges into the required explicit server_vad block', async () => {
            await driver.StartSession({
                Model: 'grok-voice',
                SystemPrompt: 'sys',
                Config: { audio: { input: { turn_detection: { idle_timeout_ms: 5000 } } } },
            });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                expect(update.session.audio).toMatchObject({
                    input: {
                        turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true, idle_timeout_ms: 5000 },
                    },
                });
            } else {
                throw new Error('expected realtime session.update');
            }
        });

        it('merges Config bag into the session.update', async () => {
            await driver.StartSession({
                Model: 'grok-voice',
                SystemPrompt: 'sys',
                Config: { output_modalities: ['audio'] },
            });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                expect(update.session.output_modalities).toEqual(['audio']);
            } else {
                throw new Error('expected realtime session.update');
            }
        });
    });

    describe('outbound operations', () => {
        it('SendInput appends base64 PCM16 audio', async () => {
            const session = await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
            const bytes = new Uint8Array([1, 2, 3, 4]);
            session.SendInput({ Data: bytes.buffer, Kind: 'audio' });
            const append = driver.Fake.Sent.find((e) => e.type === 'input_audio_buffer.append');
            expect(append).toBeDefined();
            if (append?.type === 'input_audio_buffer.append') {
                expect(append.audio).toBe(Buffer.from(bytes).toString('base64'));
            }
        });

        it('SendInput drops a video frame instead of appending it as audio, reports it once, and still appends audio (#5091)', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const session = await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
                driver.Fake.Sent = [];
                const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
                session.SendInput({ Data: jpeg.buffer, Kind: 'video', MimeType: 'image/jpeg' });
                session.SendInput({ Data: jpeg.buffer, Kind: 'video', MimeType: 'image/jpeg' });

                expect(driver.Fake.Sent).toEqual([]);
                const drops = warn.mock.calls.filter((call) => String(call[0]).startsWith('[xaiRealtime] Dropped video input of type image/jpeg'));
                expect(drops).toHaveLength(1);

                const audio = new Uint8Array([1, 2, 3, 4]);
                session.SendInput({ Data: audio.buffer, Kind: 'audio' });
                expect(driver.Fake.Sent).toEqual([{ type: 'input_audio_buffer.append', audio: Buffer.from(audio).toString('base64') }]);
            } finally {
                warn.mockRestore();
            }
        });

        it('RegisterTools sends a session.update with mapped tools', async () => {
            const session = await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
            driver.Fake.Sent = [];
            await session.RegisterTools([
                { Name: 'Lookup', Description: 'desc', ParametersSchema: { type: 'object', properties: {} } },
            ]);
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                expect(update.session.tools?.[0]).toMatchObject({ type: 'function', name: 'Lookup' });
            } else {
                throw new Error('expected realtime session.update');
            }
        });

        it('RegisterTools with the SAME set supplied at connect time re-declares identical schemas (idempotent)', async () => {
            const tools = [{ Name: 'Lookup', Description: 'desc', ParametersSchema: { type: 'object' } }];
            const session = await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Tools: tools });
            const startUpdate = driver.Fake.Sent.find((e) => e.type === 'session.update');
            driver.Fake.Sent = [];
            await session.RegisterTools(tools);
            const reUpdate = driver.Fake.Sent.find((e) => e.type === 'session.update');
            // Same schema re-declared — a no-op-equivalent for the conversation (driver obligation: idempotency).
            if (
                startUpdate?.type === 'session.update' &&
                startUpdate.session.type === 'realtime' &&
                reUpdate?.type === 'session.update' &&
                reUpdate.session.type === 'realtime'
            ) {
                expect(reUpdate.session.tools).toEqual(startUpdate.session.tools);
            } else {
                throw new Error('expected realtime session.update on both registrations');
            }
        });

        it('SendToolResult sends function_call_output then response.create (tool result is always voiced)', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            driver.Fake.Sent = [];
            await session.SendToolResult('call_1', '{"temp":72}');
            const out = driver.Fake.Sent[0];
            const respond = driver.Fake.Sent[1];
            expect(out.type).toBe('conversation.item.create');
            if (out.type === 'conversation.item.create' && out.item.type === 'function_call_output') {
                expect(out.item.call_id).toBe('call_1');
                expect(out.item.output).toBe('{"temp":72}');
            } else {
                throw new Error('expected function_call_output item');
            }
            expect(respond.type).toBe('response.create');
        });

        it('SendContextNote injects a system-role input_text item without a response.create', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            driver.Fake.Sent = [];
            session.SendContextNote('[progress] delegated run gathering data');
            expect(driver.Fake.Sent).toHaveLength(1);
            const create = driver.Fake.Sent[0];
            expect(create.type).toBe('conversation.item.create');
            if (create.type === 'conversation.item.create' && create.item.type === 'message' && create.item.role === 'system') {
                expect(create.item.content[0]).toMatchObject({ type: 'input_text', text: '[progress] delegated run gathering data' });
            } else {
                throw new Error('expected conversation.item.create system message');
            }
            // No reply is forced — context notes never trigger generation.
            expect(driver.Fake.Sent.some((e) => e.type === 'response.create')).toBe(false);
        });

        it('RequestSpokenUpdate sends response.create with per-response instructions when idle', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            driver.Fake.Sent = [];
            session.RequestSpokenUpdate('Briefly say the report agent is drafting.');
            expect(driver.Fake.Sent).toHaveLength(1);
            const respond = driver.Fake.Sent[0];
            expect(respond.type).toBe('response.create');
            if (respond.type === 'response.create') {
                // The session prompt rides AHEAD of the direction: `response.instructions` is a full
                // override of the session prompt, so sending the direction alone would leave the model
                // with no identity for exactly this one turn (#4591). The session was started with
                // SystemPrompt 'sys', which xAIRealtimeSession inherits from OpenAIRealtimeSession.
                expect(respond.response?.instructions).toBe('sys\n\nBriefly say the report agent is drafting.');
            }
        });

        it('RequestSpokenUpdate is SKIPPED while a response is active and resumes after response.done', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            driver.Fake.Fire({ type: 'response.created', event_id: 'e', response: {} } as RealtimeServerEvent);
            driver.Fake.Sent = [];
            session.RequestSpokenUpdate('update 1');
            expect(driver.Fake.Sent).toHaveLength(0); // dropped — interim updates are disposable
            driver.Fake.Fire({ type: 'response.done', event_id: 'e', response: {} } as RealtimeServerEvent);
            session.RequestSpokenUpdate('update 2');
            expect(driver.Fake.Sent).toHaveLength(1);
            expect(driver.Fake.Sent[0].type).toBe('response.create');
        });

        it('RequestSpokenUpdate sets the active flag eagerly so back-to-back updates collapse to one', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            driver.Fake.Sent = [];
            session.RequestSpokenUpdate('first');
            session.RequestSpokenUpdate('second'); // before any response.created echo arrives
            const responds = driver.Fake.Sent.filter((e) => e.type === 'response.create');
            expect(responds).toHaveLength(1);
        });

        it('SendToolResult marks a response active so a trailing spoken update is skipped (deadlock/collision guard)', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            await session.SendToolResult('call_1', '{"ok":true}');
            driver.Fake.Sent = [];
            session.RequestSpokenUpdate('narrate'); // tool result already triggered a response
            expect(driver.Fake.Sent).toHaveLength(0);
        });
    });

    describe('inbound event translation', () => {
        let session: xAIRealtimeSession;

        beforeEach(async () => {
            session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
        });

        it('translates an audio delta to OnOutput with decoded bytes', () => {
            const received: ArrayBuffer[] = [];
            session.OnOutput((c) => received.push(c));
            const audio = Buffer.from(new Uint8Array([9, 8, 7])).toString('base64');
            driver.Fake.Fire({
                type: 'response.output_audio.delta',
                delta: audio,
                content_index: 0,
                event_id: 'e1',
                item_id: 'i1',
                output_index: 0,
                response_id: 'r1',
            } as RealtimeServerEvent);
            expect(received).toHaveLength(1);
            expect(Array.from(new Uint8Array(received[0]))).toEqual([9, 8, 7]);
        });

        it('translates assistant transcript delta (partial) and done (final)', () => {
            const transcripts: Array<{ Role: string; Text: string; IsFinal: boolean }> = [];
            session.OnTranscript((t) => transcripts.push(t));
            driver.Fake.Fire({
                type: 'response.output_audio_transcript.delta',
                delta: 'Hel',
                content_index: 0,
                event_id: 'e',
                item_id: 'i',
                output_index: 0,
                response_id: 'r',
            } as RealtimeServerEvent);
            driver.Fake.Fire({
                type: 'response.output_audio_transcript.done',
                transcript: 'Hello',
                content_index: 0,
                event_id: 'e',
                item_id: 'i',
                output_index: 0,
                response_id: 'r',
            } as RealtimeServerEvent);
            expect(transcripts).toEqual([
                { Role: 'assistant', Text: 'Hel', IsFinal: false, ReplacesPrevious: false },
                { Role: 'assistant', Text: 'Hello', IsFinal: true, ReplacesPrevious: false },
            ]);
        });

        it('translates user (input) transcription delta and completed', () => {
            const transcripts: Array<{ Role: string; Text: string; IsFinal: boolean }> = [];
            session.OnTranscript((t) => transcripts.push(t));
            driver.Fake.Fire({
                type: 'conversation.item.input_audio_transcription.delta',
                delta: 'wha',
                event_id: 'e',
                item_id: 'i',
            } as RealtimeServerEvent);
            driver.Fake.Fire({
                type: 'conversation.item.input_audio_transcription.completed',
                transcript: 'what is the weather',
                content_index: 0,
                event_id: 'e',
                item_id: 'i',
                usage: { type: 'tokens', input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            } as RealtimeServerEvent);
            expect(transcripts).toEqual([
                { Role: 'user', Text: 'wha', IsFinal: false, ReplacesPrevious: false },
                { Role: 'user', Text: 'what is the weather', IsFinal: true, ReplacesPrevious: false },
            ]);
        });

        it('flags Grok streamed user captions ReplacesPrevious (2nd+ completed of a turn) so they collapse to one row', () => {
            // Grok STREAMS input transcription — repeated completeds, each the full growing text. This is
            // the actual provider behavior the client driver (userTurnTranscribed) handles; the SERVER
            // session must stamp the same flag so the server-bridged persist path de-duplicates too.
            const transcripts: Array<{ Role: string; Text: string; IsFinal: boolean; ReplacesPrevious?: boolean }> = [];
            session.OnTranscript((t) => transcripts.push(t));
            const completed = (transcript: string) => driver.Fake.Fire({
                type: 'conversation.item.input_audio_transcription.completed', transcript, content_index: 0, event_id: 'e', item_id: 'i',
            } as RealtimeServerEvent);
            completed('what');
            completed('what is');
            completed('what is the weather');
            // A new user turn (speech_started) resets the per-turn flag so its first caption is a fresh
            // non-replacing final again — otherwise every subsequent turn would replace turn 1's row.
            driver.Fake.Fire({ type: 'input_audio_buffer.speech_started', audio_start_ms: 1, event_id: 'e', item_id: 'i' } as RealtimeServerEvent);
            completed('and the forecast');
            expect(transcripts.map((t) => t.ReplacesPrevious)).toEqual([false, true, true, false]);
        });

        it('a mid-sentence PAUSE does not split one Grok utterance into multiple turns (production regression)', () => {
            // Grok's VAD fires speech_started on ordinary breaths, which used to reset the per-turn flag
            // and split ONE spoken sentence into several persisted turns, each a longer copy of the last
            // (observed live: three rows for one sentence). The continuation check keeps them collapsed.
            // 'and the forecast' below is genuinely NEW text, so it correctly starts its own turn.
            const transcripts: Array<{ Text: string; ReplacesPrevious?: boolean }> = [];
            session.OnTranscript((t) => transcripts.push({ Text: t.Text, ReplacesPrevious: t.ReplacesPrevious }));
            const completed = (transcript: string) => driver.Fake.Fire({
                type: 'conversation.item.input_audio_transcription.completed', transcript, content_index: 0, event_id: 'e', item_id: 'i',
            } as RealtimeServerEvent);
            const pause = () => driver.Fake.Fire({ type: 'input_audio_buffer.speech_started', audio_start_ms: 1, event_id: 'e', item_id: 'i' } as RealtimeServerEvent);

            completed('what is the weather');
            pause();
            completed('what is the weather in Tokyo');       // same sentence, extended → replaces
            pause();
            completed('and the forecast');                   // genuinely new → its own turn
            expect(transcripts.map((t) => t.ReplacesPrevious)).toEqual([false, true, false]);
        });

        it('translates a function call to OnToolCall', () => {
            const calls: Array<{ CallID: string; ToolName: string; Arguments: string }> = [];
            session.OnToolCall((c) => calls.push(c));
            driver.Fake.Fire({
                type: 'response.function_call_arguments.done',
                call_id: 'call_42',
                name: 'GetWeather',
                arguments: '{"city":"NYC"}',
                event_id: 'e',
                item_id: 'i',
                output_index: 0,
                response_id: 'r',
            } as RealtimeServerEvent);
            expect(calls).toEqual([{ CallID: 'call_42', ToolName: 'GetWeather', Arguments: '{"city":"NYC"}' }]);
        });

        it('completes the full tool-call loop: call in, result out, model continues', () => {
            const calls: Array<{ CallID: string; ToolName: string; Arguments: string }> = [];
            session.OnToolCall((c) => calls.push(c));
            driver.Fake.Fire({
                type: 'response.function_call_arguments.done',
                call_id: 'call_loop',
                name: 'invoke-target-agent',
                arguments: '{"q":"sales"}',
                event_id: 'e',
                item_id: 'i',
                output_index: 0,
                response_id: 'r',
            } as RealtimeServerEvent);
            expect(calls).toHaveLength(1);
            driver.Fake.Sent = [];
            void session.SendToolResult(calls[0].CallID, '{"answer":"42"}');
            const out = driver.Fake.Sent[0];
            const respond = driver.Fake.Sent[1];
            if (out.type === 'conversation.item.create' && out.item.type === 'function_call_output') {
                expect(out.item.call_id).toBe('call_loop');
            } else {
                throw new Error('expected function_call_output item');
            }
            expect(respond.type).toBe('response.create');
        });

        it('fires OnInterruption on speech_started ONLY while a response is active (true barge-in)', () => {
            const fn = vi.fn();
            session.OnInterruption(fn);
            driver.Fake.Fire({ type: 'response.created', event_id: 'e', response: {} } as RealtimeServerEvent);
            driver.Fake.Fire({
                type: 'input_audio_buffer.speech_started',
                audio_start_ms: 100,
                event_id: 'e',
                item_id: 'i',
            } as RealtimeServerEvent);
            expect(fn).toHaveBeenCalledTimes(1);
        });

        it('does NOT fire OnInterruption on speech_started while the model is idle', () => {
            const fn = vi.fn();
            session.OnInterruption(fn);
            driver.Fake.Fire({
                type: 'input_audio_buffer.speech_started',
                audio_start_ms: 100,
                event_id: 'e',
                item_id: 'i',
            } as RealtimeServerEvent);
            expect(fn).not.toHaveBeenCalled();
        });

        it('does NOT fire OnInterruption for speech after the response completed (response.done clears)', () => {
            const fn = vi.fn();
            session.OnInterruption(fn);
            driver.Fake.Fire({ type: 'response.created', event_id: 'e', response: {} } as RealtimeServerEvent);
            driver.Fake.Fire({ type: 'response.done', event_id: 'e', response: {} } as RealtimeServerEvent);
            driver.Fake.Fire({
                type: 'input_audio_buffer.speech_started',
                audio_start_ms: 100,
                event_id: 'e',
                item_id: 'i',
            } as RealtimeServerEvent);
            expect(fn).not.toHaveBeenCalled();
        });

        it('translates response.done usage to OnUsage', () => {
            const usages: Array<{ InputTokens: number; OutputTokens: number }> = [];
            session.OnUsage((u) => usages.push(u));
            driver.Fake.Fire({
                type: 'response.done',
                event_id: 'e',
                response: { usage: { input_tokens: 11, output_tokens: 5 } },
            } as RealtimeServerEvent);
            expect(usages).toEqual([{ InputTokens: 11, OutputTokens: 5 }]);
        });

        it('ignores unhandled event types without throwing', () => {
            expect(() => driver.Fake.Fire({ type: 'session.created', event_id: 'e' } as RealtimeServerEvent)).not.toThrow();
        });
    });

    describe('errors and unexpected close (OnError / OnClose)', () => {
        let session: xAIRealtimeSession;

        beforeEach(async () => {
            session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
        });

        it('classifies a transport-level SDK error (no provider payload) as Fatal (e.g. credential expiry)', () => {
            const errors: Array<{ Message: string; Code?: string; Fatal: boolean }> = [];
            session.OnError((e) => errors.push(e));
            driver.Fake.FireError(makeSdkError('could not send data'));
            expect(errors).toEqual([{ Message: 'could not send data', Code: undefined, Fatal: true }]);
        });

        it('classifies a provider error frame (payload present) as non-fatal with its code', () => {
            const errors: Array<{ Message: string; Code?: string; Fatal: boolean }> = [];
            session.OnError((e) => errors.push(e));
            driver.Fake.FireError(makeSdkError('bad request', { code: 'invalid_value' }));
            expect(errors).toEqual([{ Message: 'bad request', Code: 'invalid_value', Fatal: false }]);
        });

        it('surfaces an UNEXPECTED socket close as a fatal error followed by OnClose', () => {
            const errors: Array<{ Message: string; Fatal: boolean }> = [];
            const closed = vi.fn();
            session.OnError((e) => errors.push({ Message: e.Message, Fatal: e.Fatal }));
            session.OnClose(closed);
            driver.Fake.FireSocketClose();
            expect(errors).toEqual([{ Message: 'xAI Grok Voice realtime connection closed unexpectedly', Fatal: true }]);
            expect(closed).toHaveBeenCalledTimes(1);
        });

        it('stays silent when the socket closes AFTER a consumer-initiated Close()', async () => {
            const onError = vi.fn();
            const onClose = vi.fn();
            session.OnError(onError);
            session.OnClose(onClose);
            await session.Close();
            driver.Fake.FireSocketClose(); // the socket closing is the expected consequence
            expect(onError).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
        });
    });

    describe('lifecycle', () => {
        it('Close removes the session\'s event + error listeners, leaves a no-op error guard, and closes the connection', async () => {
            const session = await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
            const onError = vi.fn();
            session.OnError(onError);
            expect(driver.Fake.ListenerCount).toBe(1);
            expect(driver.Fake.ErrorListenerCount).toBe(1);
            await session.Close();
            expect(driver.Fake.ListenerCount).toBe(0);
            // The guard keeps the SDK from turning a late socket error into an unhandled rejection; it reaches no one.
            expect(driver.Fake.ErrorListenerCount).toBe(1);
            driver.Fake.FireError(makeSdkError('closed before the connection was established'));
            expect(onError).not.toHaveBeenCalled();
            expect(driver.Fake.Closed).toBe(true);
        });

        it('does not dispatch events after Close', async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
            const fn = vi.fn();
            session.OnInterruption(fn);
            driver.Fake.Fire({ type: 'response.created', event_id: 'e', response: {} } as RealtimeServerEvent);
            await session.Close();
            driver.Fake.Fire({
                type: 'input_audio_buffer.speech_started',
                audio_start_ms: 1,
                event_id: 'e',
                item_id: 'i',
            } as RealtimeServerEvent);
            expect(fn).not.toHaveBeenCalled();
        });
    });
});

describe('xAIRealtime GA feature gating (profile-driven)', () => {
    let driver: TestablexAIRealtime;

    beforeEach(() => {
        driver = new TestablexAIRealtime('test-key');
    });

    it('scrubs reasoningEffort/parallelToolCalls/mcpTools from the Config bag WITHOUT translating them (unconfirmed on Grok Voice)', async () => {
        await driver.StartSession({
            Model: 'grok-voice',
            SystemPrompt: 'sys',
            Config: {
                reasoningEffort: 'high',
                parallelToolCalls: true,
                mcpTools: [{ type: 'mcp', server_label: 'kb', server_url: 'https://mcp.example.com' }],
            },
        });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const session = update.session as Record<string, unknown>;
            // Not translated (profile gates are OFF until xAI documents support)…
            expect(session.reasoning).toBeUndefined();
            expect(session.parallel_tool_calls).toBeUndefined();
            expect(session.tools).toBeUndefined();
            // …and never leaked raw (Grok would reject unknown fields).
            expect(session.reasoningEffort).toBeUndefined();
            expect(session.parallelToolCalls).toBeUndefined();
            expect(session.mcpTools).toBeUndefined();
        } else {
            throw new Error('expected realtime session.update');
        }
    });

    it('keeps Grok-required explicit turn detection (create_response) with the shared driver', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const turnDetection = (update.session.audio as { input?: { turn_detection?: Record<string, unknown> } })?.input?.turn_detection;
            expect(turnDetection).toMatchObject({ type: 'server_vad', create_response: true, interrupt_response: true });
        } else {
            throw new Error('expected realtime session.update');
        }
    });

    it('meeting mode: disableAutoResponse now flips create_response off while KEEPING detection', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { disableAutoResponse: true } });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const session = update.session as Record<string, unknown>;
            expect(session.disableAutoResponse).toBeUndefined();
            const turnDetection = (session.audio as { input?: { turn_detection?: Record<string, unknown> } })?.input?.turn_detection;
            expect(turnDetection).toMatchObject({ type: 'server_vad', create_response: false, interrupt_response: true });
        } else {
            throw new Error('expected realtime session.update');
        }
    });

    describe('Eagerness silence ladder (xAI has no eagerness knob)', () => {
        async function startTurnDetection(turnDetection: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
            await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { turnDetection, ...extra } });
            const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
            if (update?.type === 'session.update' && update.session.type === 'realtime') {
                const td = (update.session.audio as { input?: { turn_detection?: Record<string, unknown> } })?.input?.turn_detection;
                if (!td) throw new Error('expected turn_detection in session.update');
                expect(td).not.toHaveProperty('eagerness');
                return td;
            }
            throw new Error('expected realtime session.update');
        }

        it("Eagerness 'low' alone -> silence_duration_ms 1200", async () => {
            expect(await startTurnDetection({ Eagerness: 'low' })).toMatchObject({ type: 'server_vad', silence_duration_ms: 1200 });
        });

        it("Eagerness 'high' -> 400; 'auto' -> 700", async () => {
            expect(await startTurnDetection({ Mode: 'serverVad', Eagerness: 'high' })).toMatchObject({ silence_duration_ms: 400 });
            driver.Fake.Sent.length = 0;
            expect(await startTurnDetection({ Mode: 'serverVad', Eagerness: 'auto' })).toMatchObject({ silence_duration_ms: 700 });
        });

        it('explicit SilenceDurationMs 900 beats the ladder', async () => {
            expect(await startTurnDetection({ Mode: 'serverVad', Eagerness: 'low', SilenceDurationMs: 900 })).toMatchObject({ silence_duration_ms: 900 });
        });

        it('no Eagerness and no silence -> no silence_duration_ms', async () => {
            expect(await startTurnDetection({ Mode: 'serverVad', Threshold: 0.6 })).not.toHaveProperty('silence_duration_ms');
        });

        it('explicit SilenceDurationMs 900 with Eagerness and no Mode -> 900', async () => {
            expect(await startTurnDetection({ Eagerness: 'low', SilenceDurationMs: 900 })).toMatchObject({ type: 'server_vad', silence_duration_ms: 900 });
        });

        it('SilenceDurationMs 900 alone, no Mode -> 900', async () => {
            expect(await startTurnDetection({ SilenceDurationMs: 900 })).toMatchObject({ type: 'server_vad', silence_duration_ms: 900 });
        });

        it('a request with no tuning field is unchanged: plain floor block', async () => {
            const td = await startTurnDetection({});
            expect(td).toEqual({ type: 'server_vad', create_response: true, interrupt_response: true });
        });

        it("Mode 'semanticVad' + Eagerness -> today's fallback block, no ladder value", async () => {
            const td = await startTurnDetection({ Mode: 'semanticVad', Eagerness: 'low' });
            expect(td).toEqual({ type: 'server_vad', create_response: true, interrupt_response: true });
        });

        it("Reconfigure after a start with Eagerness 'high' carries silence_duration_ms 400", async () => {
            const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { turnDetection: { Eagerness: 'high' } } })) as xAIRealtimeSession;
            const before = driver.Fake.Sent.length;
            session.Reconfigure({ DisableAutoResponse: true });
            const frame = driver.Fake.Sent.slice(before)[0];
            if (frame.type === 'session.update' && frame.session.type === 'realtime') {
                const td = (frame.session.audio as { input?: { turn_detection?: Record<string, unknown> } }).input?.turn_detection;
                expect(td).toMatchObject({ create_response: false, silence_duration_ms: 400 });
                expect(td).not.toHaveProperty('eagerness');
            } else {
                throw new Error('expected realtime session.update from Reconfigure');
            }
        });

        it('the ladder keeps the meeting floor', async () => {
            const td = await startTurnDetection({ Mode: 'serverVad', Eagerness: 'high' }, { disableAutoResponse: true });
            expect(td).toMatchObject({ create_response: false, interrupt_response: true, silence_duration_ms: 400 });
        });
    });
});

describe('xAIRealtime edge coverage (shared-driver surface)', () => {
    let driver: TestablexAIRealtime;

    beforeEach(() => {
        driver = new TestablexAIRealtime('test-key');
    });

    it('holds the start config until session.created, then resolves WaitForConfigApplied', async () => {
        driver.Fake.AutoSessionCreated = false;
        const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
        // Nothing on the socket before the server's first frame: a send there would be dropped on a connecting socket.
        expect(driver.Fake.Sent.some((e) => e.type === 'session.update')).toBe(false);
        driver.Fake.Fire({ type: 'session.created', event_id: 'e' } as RealtimeServerEvent);
        await expect(session.WaitForConfigApplied()).resolves.toBeUndefined();
        expect(driver.Fake.Sent[0]?.type).toBe('session.update');
    });

    it('honors a per-session inputTranscriptionModel override from the Config bag', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { inputTranscriptionModel: 'whisper-large' } });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const audio = update.session.audio as { input?: { transcription?: { model?: string } } };
            expect(audio.input?.transcription?.model).toBe('whisper-large');
        } else {
            throw new Error('expected realtime session.update');
        }
    });

    it('scrubs the MJ-normalized effortLevel key too (not just reasoningEffort) while gates are off', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { effortLevel: 85 } });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const session = update.session as Record<string, unknown>;
            expect(session.reasoning).toBeUndefined();
            expect(session.effortLevel).toBeUndefined();
        } else {
            throw new Error('expected realtime session.update');
        }
    });

    it('keeps voice output OFF for Grok even when a voice is configured (unconfirmed on the endpoint)', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { voice: 'sage' } });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const session = update.session as Record<string, unknown>;
            const audio = session.audio as { output?: unknown };
            expect(audio.output).toBeUndefined();
            expect(session.voice).toBeUndefined(); // scrubbed, never raw
        } else {
            throw new Error('expected realtime session.update');
        }
    });

    it('client-direct: meeting mode flips create_response off in the minted turn detection', async () => {
        const cd = new ClientDirectTestablexAI('k');
        const cfg = await cd.CreateClientSession({ Model: 'grok-voice', SystemPrompt: 'sys', Config: { disableAutoResponse: true } });
        const sc = cfg.SessionConfig as Record<string, unknown>;
        const td = (sc.audio as { input?: { turn_detection?: Record<string, unknown> } }).input?.turn_detection;
        expect(td).toMatchObject({ type: 'server_vad', create_response: false, interrupt_response: true });
        expect(sc.disableAutoResponse).toBeUndefined();
    });

    it('seeds InitialContext as a separate user item (fold-context is OFF for Grok)', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', InitialContext: 'Earlier chat.' });
        const seed = driver.Fake.Sent.find((e) => e.type === 'conversation.item.create');
        expect(seed).toBeDefined();
        if (seed?.type === 'conversation.item.create' && seed.item.type === 'message') {
            expect(seed.item.role).toBe('user');
            expect(seed.item.content[0]).toMatchObject({ type: 'input_text', text: 'Earlier chat.' });
        }
    });

    it('inherits the blank-safe RequestSpokenUpdate: a blank value never overrides the session prompt', async () => {
        const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
        const before = driver.Fake.Sent.length;
        expect(session.RequestSpokenUpdate('   ')).toBe(true);
        const frame = driver.Fake.Sent.slice(before)[0];
        expect(frame.type).toBe('response.create');
        if (frame.type === 'response.create') {
            expect(frame.response).toBeUndefined(); // plain create — the session prompt governs
        }
    });

    it('inherits live Reconfigure with the Grok transcription model', async () => {
        const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
        // The session carries xAI's own ceiling, not the OpenAI parent's.
        expect(session.Capabilities).toEqual({
            ProviderMaxSessionSeconds: 7200,
            SupportedTurnSettings: { Mode: 'exact', Eagerness: 'approximate', SilenceDurationMs: 'exact', Threshold: 'exact' },
            CanReconfigureTurnMode: true,
            SupportsDynamicToolSet: true,
            SupportsTextOnlyOutput: true,
            SupportsSilentAudioMode: true,
        });
        expect(session.Capabilities?.ProviderMaxSessionSeconds).toBe(xAIRealtime.DriverFacts.ProviderMaxSessionSeconds);
        expect(xAIRealtime.SupportsDynamicToolSet).toBe(true);
        const before = driver.Fake.Sent.length;
        session.Reconfigure({ DisableAutoResponse: true });
        const frame = driver.Fake.Sent.slice(before)[0];
        if (frame.type === 'session.update' && frame.session.type === 'realtime') {
            const audio = frame.session.audio as { input?: { transcription?: { model?: string }; turn_detection?: Record<string, unknown> } };
            expect(audio.input?.transcription?.model).toBe('whisper-1');
            expect(audio.input?.turn_detection).toMatchObject({ create_response: false });
        } else {
            throw new Error('expected realtime session.update from Reconfigure');
        }
    });

    it('sends resumption: { enabled: true } in session.update on the socket unless ZeroDataRetention is true, while omitting it from the REST client_secrets mint (#12)', async () => {
        await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
        const update = driver.Fake.Sent.find((e) => e.type === 'session.update');
        if (update?.type === 'session.update' && update.session.type === 'realtime') {
            const session = update.session as Record<string, unknown>;
            expect(session['resumption']).toEqual({ enabled: true });
        } else {
            throw new Error('expected realtime session.update');
        }

        const zdrDriver = new TestablexAIRealtime('test-key');
        await zdrDriver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys', ZeroDataRetention: true });
        const zdrUpdate = zdrDriver.Fake.Sent.find((e) => e.type === 'session.update');
        if (zdrUpdate?.type === 'session.update' && zdrUpdate.session.type === 'realtime') {
            const session = zdrUpdate.session as Record<string, unknown>;
            expect(session['resumption']).toBeUndefined();
        } else {
            throw new Error('expected realtime session.update for ZDR');
        }

        const cd = new ClientDirectTestablexAI('k');
        await cd.CreateClientSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
        const mintSession = cd.LastSecretParams?.session as Record<string, unknown> | undefined;
        expect(mintSession?.['resumption']).toBeUndefined();
    });
});

/** Driver whose every connection is a fresh fake: the first opens on its own, later ones answer only what a test fires. */
class ReconnectingxAIRealtime extends xAIRealtime {
    public readonly Connections: FakeConnection[] = [];
    public readonly ResumptionHandlesUsed: Array<string | undefined> = [];
    protected override createConnection(_model: string, resumptionHandle?: string): IxAIRealtimeConnection {
        const conn = new FakeConnection();
        conn.AutoSessionCreated = this.Connections.length === 0;
        this.Connections.push(conn);
        this.ResumptionHandlesUsed.push(resumptionHandle);
        return conn;
    }
}

describe('xAIRealtime reconnect keeps the frames that come with session.created', () => {
    const conversationCreated = (id: string): RealtimeServerEvent =>
        ({ type: 'conversation.created', event_id: 'e', conversation: { id, object: 'realtime.conversation' } }) as RealtimeServerEvent;

    it.each([
        ['an explicit native resumption', true],
        ['a default lossless reseed', false],
    ])('records the conversation.created that arrives with the new connection\'s session.created, after %s', async (_move, explicitNative) => {
        const driver = new ReconnectingxAIRealtime('xai-key');
        const session = (await driver.StartSession({
            Model: 'grok-voice',
            SystemPrompt: 'sys',
            ...(explicitNative ? { Config: { trustNativeResumption: true } } : {}),
        })) as xAIRealtimeSession;
        await session.WaitForConfigApplied();
        driver.Connections[0].Fire(conversationCreated('conv_1'));
        expect(session.ResumptionHandle).toBe('conv_1');

        const reconnect = session.TriggerReconnect('connection-lost');
        const second = driver.Connections[1];
        // One burst, as xAI sends them: both frames arrive before the reconnect's wait for session.created resumes.
        second.Fire({ type: 'session.created', event_id: 'e2' } as RealtimeServerEvent);
        second.Fire(conversationCreated('conv_2'));
        expect(await reconnect).toBe(true);

        expect(driver.ResumptionHandlesUsed[1]).toBe(explicitNative ? 'conv_1' : undefined);
        expect(session.ResumptionHandle).toBe('conv_2');
        await session.Close();
    });

    it('defaults TrustsNativeResumption to false across server and client-direct xAI sessions and preserves full memory across drop + subsequent reconnects', async () => {
        const driver = new ReconnectingxAIRealtime('xai-key');
        expect(driver.TrustsNativeResumption).toBe(false);

        const cd = new ClientDirectTestablexAI('k');
        const minted = await cd.CreateClientSession({ Model: 'grok-voice', SystemPrompt: 'sys' });
        expect(minted.TrustNativeResumption).toBe(false);

        const session = (await driver.StartSession({ Model: 'grok-voice', SystemPrompt: 'sys' })) as xAIRealtimeSession;
        expect(session.TrustsNativeResumption).toBe(false);
        await session.WaitForConfigApplied();

        // Initial conversation conv_1 receives spoken turns, screen context notes, and ephemeral progress
        driver.Connections[0].Fire(conversationCreated('conv_1'));
        driver.Connections[0].Fire({
            type: 'conversation.item.input_audio_transcription.completed',
            transcript: 'Remember my launch code is 7788.',
            content_index: 0,
            event_id: 'e_u1',
            item_id: 'item_u1',
        } as RealtimeServerEvent);
        driver.Connections[0].Fire({
            type: 'response.output_audio_transcript.done',
            transcript: 'Noted — launch code 7788.',
            content_index: 0,
            event_id: 'e_a1',
            item_id: 'item_a1',
            output_index: 0,
            response_id: 'r1',
        } as RealtimeServerEvent);
        session.SendContextNote('[app-context]\nlocation: Explorer › Old Screen', { StateKey: 'app-context' });
        session.SendContextNote('[app-context]\nlocation: Explorer › Current Screen', { StateKey: 'app-context' });
        session.SendContextNote('[delegated-agent progress] running step 1', { Ephemeral: true });

        // Network drop -> recovers onto conv_2 via text seeding (NOT ?conversation_id=conv_1)
        const r1 = session.TriggerReconnect('connection-lost');
        driver.Connections[1].Fire({ type: 'session.created', event_id: 's2' } as RealtimeServerEvent);
        driver.Connections[1].Fire(conversationCreated('conv_2'));
        expect(await r1).toBe(true);

        // Next planned reconnect -> recovers onto conv_3 via text seeding (NOT ?conversation_id=conv_2)
        const r2 = session.TriggerReconnect('duration-expiry');
        driver.Connections[2].Fire({ type: 'session.created', event_id: 's3' } as RealtimeServerEvent);
        driver.Connections[2].Fire(conversationCreated('conv_3'));
        expect(await r2).toBe(true);

        expect(driver.ResumptionHandlesUsed).toEqual([undefined, undefined, undefined]);
        for (const conn of [driver.Connections[1], driver.Connections[2]]) {
            const seededText = JSON.stringify(conn.Sent.filter((e) => e.type === 'conversation.item.create'));
            expect(seededText).toContain('Remember my launch code is 7788.');
            expect(seededText).toContain('Noted — launch code 7788.');
            expect(seededText).toContain('Current Screen');
            expect(seededText).not.toContain('Old Screen');
            expect(seededText).not.toContain('delegated-agent progress');
        }
        await session.Close();
    });
});
