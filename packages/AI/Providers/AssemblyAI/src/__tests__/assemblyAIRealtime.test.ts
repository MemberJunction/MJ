import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type {
    IRealtimeSession,
    RealtimeSessionParams,
    RealtimeSessionError,
    RealtimeToolCall,
    RealtimeToolDefinition,
    RealtimeTranscript,
    JSONObject,
} from '@memberjunction/ai';

import {
    AssemblyAIConnectArgs,
    AssemblyAIRealtime,
    AssemblyAIRealtimeSession,
    AssemblyAIRealtimeSocket,
    AssemblyAIServerEvent,
    ASSEMBLYAI_AGENT_WS_URL,
    ASSEMBLYAI_TOKEN_TTL_SECONDS,
    BuildAssemblyAITurnDetection,
} from '../assemblyAIRealtime';

/* ------------------------------------------------------------------ */
/*  Fake in-memory agent socket + token-mint surface                  */
/*                                                                    */
/*  Captures outbound frames / token mints and exposes the            */
/*  server-message callback so tests can drive AssemblyAI-shaped      */
/*  events with NO network.                                           */
/* ------------------------------------------------------------------ */

/** Parsed outbound frame shape (only the fields the tests inspect). */
interface ParsedFrame {
    type?: string;
    audio?: string;
    session?: {
        system_prompt?: string;
        greeting?: string;
        tools?: Array<{ type?: string; name?: string; description?: string; parameters?: JSONObject }>;
        output?: { voice?: string };
        input?: { turn_detection?: JSONObject; keyterms?: string[] };
    };
    session_id?: string;
    call_id?: string;
    result?: unknown;
    instructions?: string;
}

class FakeSocket implements AssemblyAIRealtimeSocket {
    public Sent: string[] = [];
    public Closed = false;

    public send(data: string): void {
        this.Sent.push(data);
    }
    public close(): void {
        this.Closed = true;
    }
    public SentFrames(): ParsedFrame[] {
        return this.Sent.map((s) => JSON.parse(s) as ParsedFrame);
    }
}

/**
 * Test subclass that swaps the transport / token seams for in-memory fakes, capturing all
 * calls so assertions can inspect the connect URL and the wire frames.
 */
class TestAssemblyAIRealtime extends AssemblyAIRealtime {
    public Socket = new FakeSocket();
    public LastConnectArgs: AssemblyAIConnectArgs | null = null;
    public TokenMints: number[] = [];
    public MintedToken = 'temp-token-abc';

    protected override async connectAgentSocket(args: AssemblyAIConnectArgs): Promise<AssemblyAIRealtimeSocket> {
        this.LastConnectArgs = args;
        return this.Socket;
    }
    protected override async mintClientToken(expiresInSeconds: number): Promise<string> {
        this.TokenMints.push(expiresInSeconds);
        return this.MintedToken;
    }

    /** Drives an inbound AssemblyAI server event through the registered callback. */
    public Emit(event: AssemblyAIServerEvent): void {
        this.LastConnectArgs?.OnMessage(event);
    }
}

/** Builds the minimal session params; callers override per test. */
function makeParams(overrides: Partial<RealtimeSessionParams> = {}): RealtimeSessionParams {
    return {
        Model: 'voice-agent',
        SystemPrompt: 'You are the session voice.',
        ...overrides,
    };
}

const WEATHER_TOOL: RealtimeToolDefinition = {
    Name: 'get_weather',
    Description: 'Get the weather for a city',
    ParametersSchema: { type: 'object', properties: { city: { type: 'string' } } },
};

function readyEvent(): AssemblyAIServerEvent {
    return { type: 'session.ready', session_id: 'sess_1' };
}

/** Lets the in-flight StartSession continuation (microtasks) run. */
function flushAsync(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Starts a session and completes the session.ready handshake. */
async function startSession(
    driver: TestAssemblyAIRealtime,
    params: Partial<RealtimeSessionParams> = {}
): Promise<IRealtimeSession> {
    const promise = driver.StartSession(makeParams(params));
    await flushAsync();
    driver.Emit(readyEvent());
    return promise;
}

/** Collects every emission from a session into arrays for assertions. */
function collect(session: IRealtimeSession): {
    outputs: ArrayBuffer[];
    transcripts: RealtimeTranscript[];
    toolCalls: RealtimeToolCall[];
    errors: RealtimeSessionError[];
    interruptions: number[];
} {
    const outputs: ArrayBuffer[] = [];
    const transcripts: RealtimeTranscript[] = [];
    const toolCalls: RealtimeToolCall[] = [];
    const errors: RealtimeSessionError[] = [];
    const interruptions: number[] = [];
    session.OnOutput((chunk) => outputs.push(chunk));
    session.OnTranscript((t) => transcripts.push(t));
    session.OnToolCall((c) => toolCalls.push(c));
    session.OnError((e) => errors.push(e));
    session.OnInterruption(() => interruptions.push(interruptions.length + 1));
    return { outputs, transcripts, toolCalls, errors, interruptions };
}

/* ------------------------------------------------------------------ */
/*  Session-object construction                                        */
/* ------------------------------------------------------------------ */

describe('AssemblyAIRealtime session-object construction', () => {
    it('builds the minimal session object: system_prompt only', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(makeParams());
        expect(session).toEqual({ system_prompt: 'You are the session voice.' });
    });

    it('folds InitialContext into the system prompt under a "Prior context" heading', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(
            makeParams({ InitialContext: 'The user likes brevity.' })
        );
        expect(session['system_prompt']).toBe(
            'You are the session voice.\n\n## Prior context\nThe user likes brevity.'
        );
    });

    it('ignores a whitespace-only InitialContext', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(makeParams({ InitialContext: '   ' }));
        expect(session['system_prompt']).toBe('You are the session voice.');
    });

    it('maps Core tools to the provider function schema', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(makeParams({ Tools: [WEATHER_TOOL] }));
        expect(session['tools']).toEqual([
            {
                type: 'function',
                name: 'get_weather',
                description: 'Get the weather for a city',
                parameters: { type: 'object', properties: { city: { type: 'string' } } },
            },
        ]);
    });

    it('passes recognized Config keys to their wire slots (voice, greeting, turn_detection, keyterms)', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(
            makeParams({
                Config: {
                    voice: 'ivy',
                    greeting: 'Hello!',
                    turn_detection: { vad_threshold: 0.5, min_silence: 1400 },
                    keyterms: ['MemberJunction', 'CodeGen'],
                    unrelated: 'ignored',
                },
            })
        );
        expect(session['output']).toEqual({ voice: 'ivy' });
        expect(session['greeting']).toBe('Hello!');
        expect(session['input']).toEqual({
            turn_detection: { vad_threshold: 0.5, min_silence: 1400 },
            keyterms: ['MemberJunction', 'CodeGen'],
        });
        expect(session['unrelated']).toBeUndefined();
    });

    describe('normalized turnDetection', () => {
        let warn: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        });
        afterEach(() => {
            warn.mockRestore();
        });

        it('maps Threshold onto vad_threshold without a warning', () => {
            const session = AssemblyAIRealtime.BuildSessionObject(makeParams({ Config: { turnDetection: { Threshold: 0.6 } } }));
            expect(session['input']).toEqual({ turn_detection: { vad_threshold: 0.6 } });
            expect(session['turnDetection']).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
        });

        it('lets a raw turn_detection field win over the mapped one', () => {
            const result = BuildAssemblyAITurnDetection({ turnDetection: { Threshold: 0.6 }, turn_detection: { vad_threshold: 0.4, min_silence: 1400 } });
            expect(result.Block).toEqual({ vad_threshold: 0.4, min_silence: 1400 });
        });

        it('warns at launch for SilenceDurationMs, Eagerness, Mode and Coverage, which it cannot express', () => {
            const session = AssemblyAIRealtime.BuildSessionObject(
                makeParams({ Config: { turnDetection: { Mode: 'serverVad', Eagerness: 'low', Threshold: 0.5, SilenceDurationMs: 800, Coverage: 'audioActivityOnly' } } })
            );
            expect(session['input']).toEqual({ turn_detection: { vad_threshold: 0.5 } });
            expect(warn).toHaveBeenCalledTimes(1);
            const line = String(warn.mock.calls[0][0]);
            expect(line).toContain('[AssemblyAIRealtime]');
            expect(line).toContain('Mode="serverVad"');
            expect(line).toContain('Eagerness="low"');
            expect(line).toContain('SilenceDurationMs=800');
            expect(line).toContain('Coverage="audioActivityOnly"');
            expect(line).not.toContain('Threshold');
        });

        it('sends no turn_detection block when nothing maps', () => {
            expect(BuildAssemblyAITurnDetection({ turnDetection: { Eagerness: 'high' } }).Block).toBeUndefined();
            expect(BuildAssemblyAITurnDetection({}).Block).toBeUndefined();
            expect(BuildAssemblyAITurnDetection({}).Warning).toBeUndefined();
        });
    });

    it('accepts the neutral `firstMessage` key for the opening utterance (issue #3557)', () => {
        // `firstMessage` is the driver-family-neutral name a persona authors without knowing which
        // vendor will run; this driver's wire slot happens to be called `greeting`.
        const session = AssemblyAIRealtime.BuildSessionObject(
            makeParams({ Config: { firstMessage: 'Hi — thanks for making the time.' } })
        );
        expect(session['greeting']).toBe('Hi — thanks for making the time.');
    });

    it('prefers `firstMessage` over the legacy `greeting` key when a bag carries both', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(
            makeParams({ Config: { firstMessage: 'Neutral.', greeting: 'Legacy.' } })
        );
        expect(session['greeting']).toBe('Neutral.');
    });

    it.each([
        ['a blank string', '   '],
        ['an empty string', ''],
        ['a non-string', 42],
        ['null', null],
    ])('omits the greeting entirely when the first message is %s', (_label, firstMessage) => {
        // same trim-and-drop-blank rule the ElevenLabs driver applies, so one authored value means
        // the same thing whichever vendor ends up running
        const session = AssemblyAIRealtime.BuildSessionObject(makeParams({ Config: { firstMessage } }));

        expect(session['greeting']).toBeUndefined();
    });

    it('does NOT let a blank `firstMessage` suppress a valid legacy `greeting`', () => {
        // blank means "no opening utterance authored", not "an empty one" — so it must not win the
        // key over a legacy value that actually carries something
        const session = AssemblyAIRealtime.BuildSessionObject(
            makeParams({ Config: { firstMessage: '   ', greeting: 'Legacy.' } })
        );

        expect(session['greeting']).toBe('Legacy.');
    });

    it('trims a padded first message', () => {
        const session = AssemblyAIRealtime.BuildSessionObject(
            makeParams({ Config: { firstMessage: '  Hello there.  ' } })
        );

        expect(session['greeting']).toBe('Hello there.');
    });

    it('fingerprints tool sets order-insensitively', () => {
        const toolB: RealtimeToolDefinition = { Name: 'b_tool', Description: 'b', ParametersSchema: {} };
        expect(AssemblyAIRealtime.ToolSetFingerprint([WEATHER_TOOL, toolB])).toBe(
            AssemblyAIRealtime.ToolSetFingerprint([toolB, WEATHER_TOOL])
        );
        expect(AssemblyAIRealtime.ToolSetFingerprint([WEATHER_TOOL])).not.toBe(
            AssemblyAIRealtime.ToolSetFingerprint([toolB])
        );
    });
});

/* ------------------------------------------------------------------ */
/*  Client-direct minting                                              */
/* ------------------------------------------------------------------ */

describe('AssemblyAIRealtime client-direct (CreateClientSession)', () => {
    let driver: TestAssemblyAIRealtime;

    beforeEach(() => {
        driver = new TestAssemblyAIRealtime('fake-api-key');
    });

    it('advertises client-direct support', () => {
        expect(driver.SupportsClientDirect).toBe(true);
    });

    it('mints a well-formed config: provider, model, one-time token, TTL-scoped expiry', async () => {
        const before = Date.now();
        const cfg = await driver.CreateClientSession(makeParams());
        const after = Date.now();

        expect(driver.TokenMints).toEqual([ASSEMBLYAI_TOKEN_TTL_SECONDS]);
        expect(cfg.Provider).toBe('assemblyai');
        expect(cfg.Model).toBe('voice-agent');
        expect(cfg.EphemeralToken).toBe('temp-token-abc');
        const expires = new Date(cfg.ExpiresAt).getTime();
        expect(expires).toBeGreaterThanOrEqual(before + ASSEMBLYAI_TOKEN_TTL_SECONDS * 1000);
        expect(expires).toBeLessThanOrEqual(after + ASSEMBLYAI_TOKEN_TTL_SECONDS * 1000);
    });

    it('packs the pact SessionConfig: wire-shaped session object + Config passthrough', async () => {
        const cfg = await driver.CreateClientSession(
            makeParams({ Tools: [WEATHER_TOOL], Config: { voice: 'ivy', appHint: 'warm' } })
        );

        expect(cfg.SessionConfig).toEqual({
            session: {
                system_prompt: 'You are the session voice.',
                tools: [
                    {
                        type: 'function',
                        name: 'get_weather',
                        description: 'Get the weather for a city',
                        parameters: { type: 'object', properties: { city: { type: 'string' } } },
                    },
                ],
                output: { voice: 'ivy' },
            },
            config: { voice: 'ivy', appHint: 'warm' },
        });
    });
});

/* ------------------------------------------------------------------ */
/*  Server-bridged session                                             */
/* ------------------------------------------------------------------ */

describe('AssemblyAIRealtime server-bridged session (StartSession)', () => {
    let driver: TestAssemblyAIRealtime;

    beforeEach(() => {
        driver = new TestAssemblyAIRealtime('fake-api-key');
    });

    it('connects with the API key as the token query parameter', async () => {
        await startSession(driver);
        expect(driver.LastConnectArgs?.Url).toBe(`${ASSEMBLYAI_AGENT_WS_URL}?token=fake-api-key`);
    });

    it('sends session.update with the full session config before anything else', async () => {
        await startSession(driver, { Tools: [WEATHER_TOOL], Config: { voice: 'james' } });
        const first = driver.Socket.SentFrames()[0];
        expect(first.type).toBe('session.update');
        expect(first.session?.system_prompt).toBe('You are the session voice.');
        expect(first.session?.tools).toHaveLength(1);
        expect(first.session?.output).toEqual({ voice: 'james' });
    });

    it('resolves ONLY after session.ready confirms the session config is applied', async () => {
        let resolved = false;
        const promise = driver.StartSession(makeParams()).then((s) => {
            resolved = true;
            return s;
        });
        await flushAsync();
        expect(resolved).toBe(false); // socket open + session.update sent, but no ready yet

        driver.Emit(readyEvent());
        await promise;
        expect(resolved).toBe(true);
    });

    it('rejects StartSession when the transport dies before session.ready arrives', async () => {
        const promise = driver.StartSession(makeParams());
        await flushAsync();
        driver.LastConnectArgs?.OnClose(1011, 'server error');

        await expect(promise).rejects.toThrow('closed unexpectedly');
    });

    describe('event matrix', () => {
        let session: IRealtimeSession;

        beforeEach(async () => {
            session = await startSession(driver, { Tools: [WEATHER_TOOL] });
        });

        it('forwards reply.audio events as raw ArrayBuffers', () => {
            const { outputs } = collect(session);
            const bytes = new Uint8Array([1, 2, 3, 4]);
            driver.Emit({ type: 'reply.audio', data: Buffer.from(bytes).toString('base64') });

            expect(outputs).toHaveLength(1);
            expect(new Uint8Array(outputs[0])).toEqual(bytes);
        });

        it('emits transcript.user.delta as interim user deltas and transcript.user as FINAL', () => {
            const { transcripts } = collect(session);
            driver.Emit({ type: 'transcript.user.delta', text: 'what is' });
            driver.Emit({ type: 'transcript.user.delta', text: ' MJ?' });
            driver.Emit({ type: 'transcript.user', text: 'what is MJ?', item_id: 'item_1' });

            expect(transcripts).toEqual([
                { Role: 'user', Text: 'what is', IsFinal: false },
                { Role: 'user', Text: ' MJ?', IsFinal: false },
                { Role: 'user', Text: 'what is MJ?', IsFinal: true },
            ]);
        });

        it('emits transcript.agent as a FINAL assistant transcript (agent turns have no deltas)', () => {
            const { transcripts } = collect(session);
            driver.Emit({ type: 'transcript.agent', text: 'MJ is a platform.', reply_id: 'r1', item_id: 'i1', interrupted: false });
            expect(transcripts).toEqual([{ Role: 'assistant', Text: 'MJ is a platform.', IsFinal: true }]);
        });

        it('emits an interrupted transcript.agent as the authoritative truncated turn', () => {
            const { transcripts } = collect(session);
            driver.Emit({ type: 'transcript.agent', text: 'The full answer is', reply_id: 'r1', interrupted: true });
            expect(transcripts).toEqual([{ Role: 'assistant', Text: 'The full answer is', IsFinal: true }]);
        });

        it('surfaces tool.call with the parsed arguments re-stringified', () => {
            const { toolCalls } = collect(session);
            driver.Emit({ type: 'tool.call', call_id: 'c_1', name: 'get_weather', arguments: { city: 'NYC' } });
            expect(toolCalls).toEqual([{ CallID: 'c_1', ToolName: 'get_weather', Arguments: '{"city":"NYC"}' }]);
        });

        it("surfaces reply.done status 'interrupted' as a true barge-in", () => {
            const { interruptions } = collect(session);
            driver.Emit({ type: 'reply.started', reply_id: 'r1' });
            driver.Emit({ type: 'reply.done', status: 'interrupted' });
            expect(interruptions).toHaveLength(1);
        });

        it('does NOT surface a plain reply.done or raw input.speech.started as an interruption', () => {
            const { interruptions } = collect(session);
            driver.Emit({ type: 'reply.started', reply_id: 'r1' });
            driver.Emit({ type: 'reply.done' });
            driver.Emit({ type: 'input.speech.started' });
            driver.Emit({ type: 'input.speech.stopped' });
            expect(interruptions).toHaveLength(0);
        });

        it('surfaces session.error frames as NON-fatal errors with the provider code', () => {
            const { errors } = collect(session);
            driver.Emit({ type: 'session.error', code: 'invalid_param', message: 'bad turn_detection', param: 'vad_threshold' });
            expect(errors).toEqual([{ Message: 'bad turn_detection', Code: 'invalid_param', Fatal: false }]);
        });

        it('ignores session.updated, speech telemetry, and unknown frame types', () => {
            const { transcripts, errors } = collect(session);
            const framesBefore = driver.Socket.Sent.length;
            driver.Emit({ type: 'session.updated', session: {} });
            driver.Emit({ type: 'input.speech.started' });
            driver.Emit({ type: 'input.speech.stopped' });
            driver.Emit({ type: 'sparkly_future_event' });
            expect(transcripts).toEqual([]);
            expect(errors).toEqual([]);
            expect(driver.Socket.Sent.length).toBe(framesBefore);
        });
    });

    describe('outbound actions', () => {
        let session: IRealtimeSession;

        beforeEach(async () => {
            session = await startSession(driver, { Tools: [WEATHER_TOOL] });
        });

        it('streams client audio as base64 input.audio frames', () => {
            const bytes = new Uint8Array([9, 8, 7]);
            session.SendInput({ Data: bytes.buffer, Kind: 'audio' });
            expect(driver.Socket.SentFrames().at(-1)).toEqual({
                type: 'input.audio',
                audio: Buffer.from(bytes).toString('base64'),
            });
        });

        it('drops a video frame instead of sending it as audio, reports it once, and still sends audio (#5091)', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const framesBefore = driver.Socket.Sent.length;
                const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
                session.SendInput({ Data: jpeg.buffer, Kind: 'video', MimeType: 'image/jpeg' });
                session.SendInput({ Data: jpeg.buffer, Kind: 'video', MimeType: 'image/jpeg' });

                expect(driver.Socket.Sent.length).toBe(framesBefore);
                const drops = warn.mock.calls.filter((call) => String(call[0]).startsWith('[AssemblyAIRealtime] Dropped video input of type image/jpeg'));
                expect(drops).toHaveLength(1);

                const audio = new Uint8Array([9, 8, 7]);
                session.SendInput({ Data: audio.buffer, Kind: 'audio' });
                expect(driver.Socket.SentFrames().slice(framesBefore)).toEqual([
                    { type: 'input.audio', audio: Buffer.from(audio).toString('base64') },
                ]);
            } finally {
                warn.mockRestore();
            }
        });

        it('completes the tool round-trip: tool.call → tool.result with the JSON-string result', async () => {
            driver.Emit({ type: 'tool.call', call_id: 'c_1', name: 'get_weather', arguments: { city: 'NYC' } });

            await session.SendToolResult('c_1', JSON.stringify({ tempF: 72 }));

            expect(driver.Socket.SentFrames().at(-1)).toEqual({
                type: 'tool.result',
                call_id: 'c_1',
                result: '{"tempF":72}', // the wire slot wants a JSON STRING — passed through verbatim
            });
        });

        it('sends the tool result IMMEDIATELY even mid-reply (the provider owns the continuation)', async () => {
            driver.Emit({ type: 'reply.started', reply_id: 'r1' });
            await session.SendToolResult('c_external', '{"ok":true}');
            expect(driver.Socket.SentFrames().at(-1)?.type).toBe('tool.result');
        });

        it('appends context notes to the system prompt via session.update (non-interrupting emulation)', () => {
            driver.Emit({ type: 'reply.started', reply_id: 'r1' }); // response in flight
            session.SendContextNote?.('[delegated-agent progress] gathering data');
            expect(driver.Socket.SentFrames().at(-1)).toEqual({
                type: 'session.update',
                session: {
                    system_prompt:
                        'You are the session voice.\n\n## Background updates\n- [delegated-agent progress] gathering data',
                },
            });
        });

        it('accumulates successive context notes on the base prompt', () => {
            session.SendContextNote?.('note one');
            session.SendContextNote?.('note two');
            expect(driver.Socket.SentFrames().at(-1)?.session?.system_prompt).toBe(
                'You are the session voice.\n\n## Background updates\n- note one\n- note two'
            );
        });

        it('sends RequestSpokenUpdate as a NATIVE reply.create when idle', () => {
            session.RequestSpokenUpdate?.('Say one short progress sentence.');
            expect(driver.Socket.SentFrames().at(-1)).toEqual({
                type: 'reply.create',
                instructions: 'Say one short progress sentence.',
            });
        });

        it('QUEUES a spoken update behind an in-flight reply and flushes on reply.done', () => {
            driver.Emit({ type: 'reply.started', reply_id: 'r1' });
            const framesBefore = driver.Socket.Sent.length;

            session.RequestSpokenUpdate?.('working on it');
            expect(driver.Socket.Sent.length).toBe(framesBefore); // deferred — never collides

            driver.Emit({ type: 'reply.done' });
            expect(driver.Socket.SentFrames().at(-1)).toEqual({ type: 'reply.create', instructions: 'working on it' });
        });

        it('releases the busy flag on a tool.call frame WITHOUT draining queued narration (deadlock guard)', async () => {
            driver.Emit({ type: 'reply.started', reply_id: 'r1' });
            session.RequestSpokenUpdate?.('narrate later'); // queued behind the reply

            driver.Emit({ type: 'tool.call', call_id: 'c1', name: 'get_weather', arguments: {} });
            // the queued narration must NOT trigger a reply between the tool call and its result
            expect(driver.Socket.SentFrames().filter((f) => f.type === 'reply.create')).toHaveLength(0);

            // the tool result is never queued — the provider asked for it and owns the continuation
            await session.SendToolResult('c1', '{"ok":true}');
            expect(driver.Socket.SentFrames().at(-1)?.type).toBe('tool.result');

            // the narration drains at the next real reply boundary
            driver.Emit({ type: 'reply.done' });
            expect(driver.Socket.SentFrames().at(-1)).toEqual({ type: 'reply.create', instructions: 'narrate later' });
        });
    });

    describe('RegisterTools (mutable mid-session on this provider)', () => {
        it('no-ops silently for a set identical (order-insensitively) to the connect-time set', async () => {
            const toolB: RealtimeToolDefinition = { Name: 'b_tool', Description: 'b', ParametersSchema: {} };
            const session = await startSession(driver, { Tools: [WEATHER_TOOL, toolB] });
            const framesBefore = driver.Socket.Sent.length;

            await session.RegisterTools([toolB, WEATHER_TOOL]);
            expect(driver.Socket.Sent.length).toBe(framesBefore);
        });

        it('re-declares a DIFFERENT post-start set natively via session.update', async () => {
            const session = await startSession(driver, { Tools: [WEATHER_TOOL] });

            const toolB: RealtimeToolDefinition = { Name: 'b_tool', Description: 'b', ParametersSchema: {} };
            await session.RegisterTools([toolB]);

            expect(driver.Socket.SentFrames().at(-1)).toEqual({
                type: 'session.update',
                session: { tools: [{ type: 'function', name: 'b_tool', description: 'b', parameters: {} }] },
            });

            // and the NEW set is now the no-op baseline
            const framesAfter = driver.Socket.Sent.length;
            await session.RegisterTools([toolB]);
            expect(driver.Socket.Sent.length).toBe(framesAfter);
        });
    });

    describe('error fatality and close semantics', () => {
        it('surfaces a websocket error as a FATAL session error', async () => {
            const session = await startSession(driver);
            const { errors } = collect(session);

            driver.LastConnectArgs?.OnError('socket exploded');

            expect(errors).toEqual([{ Message: 'socket exploded', Fatal: true }]);
        });

        it('surfaces an UNEXPECTED close as a FATAL error with the close detail', async () => {
            const session = await startSession(driver);
            const { errors } = collect(session);

            driver.LastConnectArgs?.OnClose(4001, 'token expired');

            expect(errors).toEqual([
                { Message: 'AssemblyAI agent session closed unexpectedly (code 4001 — token expired)', Fatal: true },
            ]);
        });

        it('surfaces an unsolicited session.ended as a FATAL error', async () => {
            const session = await startSession(driver);
            const { errors } = collect(session);

            driver.Emit({ type: 'session.ended', session_duration_seconds: 12 });

            expect(errors).toEqual([{ Message: 'AssemblyAI agent session ended by the provider', Fatal: true }]);
        });

        it('Close() sends session.end BEFORE closing the socket (avoids the billable resume hold)', async () => {
            const session = await startSession(driver);
            await session.Close();

            expect(driver.Socket.SentFrames().at(-1)).toEqual({ type: 'session.end' });
            expect(driver.Socket.Closed).toBe(true);
        });

        it('stays silent when session.ended / close follow a consumer Close()', async () => {
            const session = await startSession(driver);
            const { errors } = collect(session);

            await session.Close();
            driver.LastConnectArgs?.OnMessage({ type: 'session.ended', session_duration_seconds: 12 });
            driver.LastConnectArgs?.OnClose(1000, 'bye');

            expect(errors).toEqual([]);
        });
    });
});

/* ------------------------------------------------------------------ */
/*  Token-mint REST seam                                               */
/* ------------------------------------------------------------------ */

describe('AssemblyAIRealtime token mint (production seam)', () => {
    /** Exposes the protected seam for direct testing against a stubbed global fetch. */
    class SeamProbe extends AssemblyAIRealtime {
        public Mint(seconds: number): Promise<string> {
            return this.mintClientToken(seconds);
        }
    }

    it('GETs the token endpoint with a Bearer key and returns the minted token', async () => {
        const calls: Array<{ url: string; init: { method: string; headers: Record<string, string> } }> = [];
        const fetchStub = vi.fn(async (url: string, init: { method: string; headers: Record<string, string> }) => {
            calls.push({ url, init });
            return { ok: true, status: 200, json: async () => ({ token: 'minted-xyz' }) };
        });
        vi.stubGlobal('fetch', fetchStub);
        try {
            const token = await new SeamProbe('fake-api-key').Mint(300);
            expect(token).toBe('minted-xyz');
            expect(calls).toHaveLength(1);
            expect(calls[0].url).toBe('https://agents.assemblyai.com/v1/token?expires_in_seconds=300');
            expect(calls[0].init.method).toBe('GET');
            expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer fake-api-key' });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('throws on a non-OK response and on a token-less body', async () => {
        vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));
        try {
            await expect(new SeamProbe('bad-key').Mint(300)).rejects.toThrow('HTTP 401');
        } finally {
            vi.unstubAllGlobals();
        }

        vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({}) }));
        try {
            await expect(new SeamProbe('fake-api-key').Mint(300)).rejects.toThrow('no token');
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

/* ------------------------------------------------------------------ */
/*  Session guard rails                                                */
/* ------------------------------------------------------------------ */

describe('AssemblyAIRealtimeSession guard rails', () => {
    it('throws on sends when no socket was ever attached', () => {
        const session = new AssemblyAIRealtimeSession({ system_prompt: 'p' });
        expect(() => session.SendInput({ Data: new Uint8Array([1]).buffer, Kind: 'audio' })).toThrow('not open');
    });

    it('reconnects in place with a fresh socket, strips greeting, and preserves memory seed across SendContextNote (#2, #7, #13, #21, #28)', async () => {
        const driver = new TestAssemblyAIRealtime('fake-api-key');
        const session = (await startSession(driver, {
            SystemPrompt: 'Base prompt.',
            Config: { firstMessage: 'Welcome!' },
        })) as AssemblyAIRealtimeSession;
        const socket1 = driver.Socket;
        const { errors } = collect(session);

        driver.Emit({ type: 'transcript.user', text: 'Hello agent', item_id: 'u1' });
        driver.Emit({ type: 'transcript.agent', text: 'Hi caller', reply_id: 'r1', item_id: 'a1', interrupted: false });

        const socket2 = new FakeSocket();
        driver.Socket = socket2;
        const reconnectPromise = session.TriggerReconnect('duration-expiry');
        await flushAsync();

        // Before session.ready on socket2, socket1 has not been closed yet, and an error on socket1 is ignored
        expect(socket1.Closed).toBe(false);
        socket1.ConnectArgs?.OnError('old socket error during handshake');
        expect(errors).toEqual([]);

        driver.Emit(readyEvent());
        expect(await reconnectPromise).toBe(true);

        expect(socket1.Closed).toBe(true);
        expect(errors).toEqual([]);
        const updateFrame = socket2.SentFrames().find((f) => f.type === 'session.update');
        expect(updateFrame?.session?.system_prompt).toContain('Base prompt.');
        expect(updateFrame?.session?.system_prompt).toContain('Hello agent');
        expect(updateFrame?.session?.system_prompt).toContain('Hi caller');
        expect(updateFrame?.session?.greeting).toBeUndefined();

        // A subsequent SendContextNote after reconnect must preserve the seeded conversation history
        session.SendContextNote('Order 99 shipped');
        const noteUpdate = socket2.SentFrames().at(-1);
        expect(noteUpdate?.session?.system_prompt).toContain('Hello agent');
        expect(noteUpdate?.session?.system_prompt).toContain('Order 99 shipped');
    });

    it('sends a tool result that arrives while the new socket opens to that socket, once, as a late-result note', async () => {
        const driver = new TestAssemblyAIRealtime('fake-api-key');
        const session = (await startSession(driver, { SystemPrompt: 'Base prompt.' })) as AssemblyAIRealtimeSession;
        const socket1 = driver.Socket;
        driver.Emit({ type: 'tool.call', call_id: 'c_1', name: 'get_weather', arguments: { city: 'NYC' } });

        const socket2 = new FakeSocket();
        driver.Socket = socket2;
        const reconnectPromise = session.TriggerReconnect('duration-expiry');
        await flushAsync();
        await session.SendToolResult('c_1', '{"status":"shipped"}');
        driver.Emit(readyEvent());
        expect(await reconnectPromise).toBe(true);

        const carrying = (socket: FakeSocket) => socket.SentFrames().filter((f) => JSON.stringify(f).includes('shipped'));
        expect(carrying(socket1)).toEqual([]);
        expect(carrying(socket2)).toHaveLength(1);
        expect(carrying(socket2)[0].type).toBe('session.update'); // the late-result note rides the system prompt
        await session.Close();
    });

    it('replaces StateKey notes in system_prompt (using MemoryText) and omits Ephemeral progress notes across reconnects', async () => {
        const driver = new TestAssemblyAIRealtime('fake-api-key');
        const session = (await startSession(driver, { SystemPrompt: 'Base prompt.' })) as AssemblyAIRealtimeSession;

        session.SendContextNote('[app-context]\nlocation: Explorer › Screen 1', {
            StateKey: 'app-context',
            MemoryText: '[app-context]\nlocation: Explorer › Screen 1\nsections: Home, Accounts',
        });
        session.SendContextNote('[app-context]\nlocation: Explorer › Screen 2', {
            StateKey: 'app-context',
            MemoryText: '[app-context]\nlocation: Explorer › Screen 2\nsections: Home, Screen 1',
        });
        session.SendContextNote('[delegated-agent progress] step 1', { Ephemeral: true });
        session.SendContextNote('[delegated-agent progress] step 2', { Ephemeral: true });

        const livePrompt = String(driver.Socket.SentFrames().at(-1)?.session?.system_prompt ?? '');
        expect(livePrompt).toContain('Screen 2');
        expect(livePrompt).not.toContain('Explorer › Screen 1\n');
        expect(livePrompt).toContain('step 2');
        expect(livePrompt).not.toContain('step 1');

        const socket2 = new FakeSocket();
        driver.Socket = socket2;
        const reconnectPromise = session.TriggerReconnect('duration-expiry');
        await flushAsync();
        driver.Emit(readyEvent());
        expect(await reconnectPromise).toBe(true);

        const resumedPrompt = String(socket2.SentFrames().find((f) => f.type === 'session.update')?.session?.system_prompt ?? '');
        expect(resumedPrompt).toContain('Screen 2');
        expect(resumedPrompt).not.toContain('step 2');
        await session.Close();
    });

    describe('WaitForReady(timeoutMs, signal) contract', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('rejects with timeout when session.ready does not arrive within timeoutMs and cleans up timer', async () => {
            const session = new AssemblyAIRealtimeSession({ system_prompt: 'p' });
            const controller = new AbortController();
            const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

            const waitPromise = session.WaitForReady(200, controller.signal);
            const assertion = expect(waitPromise).rejects.toThrow(/within 200ms/);

            await vi.advanceTimersByTimeAsync(200);
            await assertion;
            expect(vi.getTimerCount()).toBe(0);
            expect(removeSpy).toHaveBeenCalledTimes(1);
        });

        it('rejects immediately on pre-aborted AbortSignal and cancels cleanly on mid-wait abort', async () => {
            const session = new AssemblyAIRealtimeSession({ system_prompt: 'p' });
            const preAborted = new AbortController();
            preAborted.abort('cancelled upfront');

            await expect(session.WaitForReady(5000, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
            expect(vi.getTimerCount()).toBe(0);

            const midAbort = new AbortController();
            const removeSpy = vi.spyOn(midAbort.signal, 'removeEventListener');
            const waitPromise = session.WaitForReady(5000, midAbort.signal);
            expect(vi.getTimerCount()).toBe(1);

            midAbort.abort('cancelled mid-wait');
            await expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
            expect(vi.getTimerCount()).toBe(0);
            expect(removeSpy).toHaveBeenCalledTimes(1);
        });

        it('resolves when session.ready arrives and resolves immediately on subsequent WaitForReady(0)', async () => {
            const socket = new FakeSocket();
            const session = new AssemblyAIRealtimeSession({ system_prompt: 'p' });
            session.AttachSocket(socket);
            session.SendSessionUpdate();

            const controller = new AbortController();
            const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
            const waitPromise = session.WaitForReady(5000, controller.signal);
            expect(vi.getTimerCount()).toBe(1);

            session.HandleServerEvent(readyEvent(), socket);
            await expect(waitPromise).resolves.toBeUndefined();
            expect(vi.getTimerCount()).toBe(0);
            expect(removeSpy).toHaveBeenCalledTimes(1);

            await expect(session.WaitForReady(0)).resolves.toBeUndefined();
            await session.Close();
        });

        it('rejects in-flight and subsequent WaitForReady when sendFrame throws during Reconnect', async () => {
            vi.useRealTimers();
            const driver = new TestAssemblyAIRealtime('fake-api-key');
            const session = (await startSession(driver, { SystemPrompt: 'Base prompt.' })) as AssemblyAIRealtimeSession;

            const brokenSocket = new FakeSocket();
            brokenSocket.send = () => {
                throw new Error('socket send exploded during reconnect');
            };
            driver.Socket = brokenSocket;

            let inFlightWait: Promise<void> | null = null;
            brokenSocket.send = () => {
                // Capture an untimed WaitForReady() right while Reconnect has deferred readiness
                inFlightWait = session.WaitForReady();
                inFlightWait.catch(() => undefined);
                throw new Error('socket send exploded during reconnect');
            };

            const reconnectPromise = session.TriggerReconnect('duration-expiry');
            await flushAsync();
            expect(inFlightWait).not.toBeNull();
            await expect(inFlightWait!).rejects.toThrow(/socket send exploded during reconnect/);
            await expect(session.WaitForReady()).rejects.toThrow(/socket send exploded during reconnect/);
            expect(brokenSocket.Closed).toBe(true);
            await session.Close();
            await expect(reconnectPromise).resolves.toBe(false);
        });
    });
});


