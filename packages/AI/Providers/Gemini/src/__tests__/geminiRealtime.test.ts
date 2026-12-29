import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    MediaModality,
    Modality,
    type AuthToken,
    type CreateAuthTokenParameters,
    type LiveConnectConfig,
    type LiveServerMessage,
    type Blob as GeminiBlob,
    type FunctionResponse,
    type Content,
} from '@google/genai';
import type {
    ClientRealtimeSessionConfig,
    IRealtimeSession,
    JSONValue,
    RealtimeSessionParams,
    RealtimeTranscript,
    RealtimeToolCall,
    RealtimeUsage,
} from '@memberjunction/ai';

import { GeminiRealtime, GEMINI_INTERACTION_IDLE_BACKSTOP_MS, type GeminiLiveSession, type GeminiConnectArgs } from '../geminiRealtime';
import { ResolveGeminiLiveProfile } from '../geminiLiveProfiles';
import { ConfirmGeminiSetup } from './live-session-test-helpers';

/* ------------------------------------------------------------------ */
/*  Fake in-memory Gemini Live session                                */
/*                                                                    */
/*  Captures outbound sends and exposes the server-message callback   */
/*  so tests can drive Gemini-shaped LiveServerMessages with NO       */
/*  network.                                                          */
/* ------------------------------------------------------------------ */
class FakeLiveSession implements GeminiLiveSession {
    public RealtimeInputs: Array<{ audio?: GeminiBlob; media?: GeminiBlob; text?: string; activityStart?: unknown; activityEnd?: unknown }> = [];
    public ClientContents: Array<{ turns?: Content[]; turnComplete?: boolean }> = [];
    public ToolResponses: Array<{ functionResponses: FunctionResponse[] | FunctionResponse }> = [];
    /** Every send, in the order Google receives them. */
    public Wire: Array<{ Method: 'sendRealtimeInput' | 'sendClientContent' | 'sendToolResponse'; Params: unknown }> = [];
    public Closed = false;

    /** The driver-supplied callback that translates inbound server messages. */
    public Emit: (message: LiveServerMessage) => void = () => {};

    public sendRealtimeInput(params: { audio?: GeminiBlob; media?: GeminiBlob; text?: string; activityStart?: unknown; activityEnd?: unknown }): void {
        this.RealtimeInputs.push(params);
        this.Wire.push({ Method: 'sendRealtimeInput', Params: params });
    }
    public sendClientContent(params: { turns?: Content[]; turnComplete?: boolean }): void {
        this.ClientContents.push(params);
        this.Wire.push({ Method: 'sendClientContent', Params: params });
    }
    public sendToolResponse(params: { functionResponses: FunctionResponse[] | FunctionResponse }): void {
        this.ToolResponses.push(params);
        this.Wire.push({ Method: 'sendToolResponse', Params: params });
    }
    public close(): void {
        this.Closed = true;
    }
}

/**
 * Test subclass that swaps the network seam for a {@link FakeLiveSession}, capturing the connect
 * args so assertions can inspect the resolved {@link import('@google/genai').LiveConnectConfig}.
 */
class TestGeminiRealtime extends GeminiRealtime {
    public Fake = new FakeLiveSession();
    public LastConnectArgs: GeminiConnectArgs | null = null;

    protected override async connectLiveSession(args: GeminiConnectArgs): Promise<GeminiLiveSession> {
        this.LastConnectArgs = args;
        this.Fake.Emit = args.OnMessage;
        ConfirmGeminiSetup(args);
        return this.Fake;
    }
}

/** Builds the minimal session params; callers override per test. */
function makeParams(overrides: Partial<RealtimeSessionParams> = {}): RealtimeSessionParams {
    return {
        Model: 'gemini-live-2.5-flash-preview',
        SystemPrompt: 'You are a helpful voice assistant.',
        ...overrides,
    };
}

/**
 * Driver subclass that captures the mint request and returns a fake ephemeral auth token —
 * no network. Mirrors the OpenAI driver's `ClientDirectTestable` mint-seam pattern.
 */
class ClientDirectTestable extends GeminiRealtime {
    public MintParams: CreateAuthTokenParameters | null = null;

    protected override async mintAuthToken(params: CreateAuthTokenParameters): Promise<AuthToken> {
        this.MintParams = params;
        return { name: 'auth_tokens/fake-ephemeral-token' };
    }
}

describe('GeminiRealtime client-direct (CreateClientSession)', () => {
    it.each(['minimal', 'low', 'medium', 'high'])('mints Gemini Live 1 with legal tools and history at %s thinking', async (level) => {
        const driver = new ClientDirectTestable('k');
        const { minted, warnings } = await mintWithWarnings(driver, makeParams({
            Model: 'gemini-live-1',
            Tools: [{ Name: 'lookup', Description: 'Look something up', ParametersSchema: { type: 'object' } }],
            Config: { reasoning: { Level: level }, toolBehavior: 'BLOCKING', historyConfig: {}, history_config: {} },
        }));
        const minimal = level === 'minimal';
        expect(warnings.some((warning) => warning.includes('NON_BLOCKING'))).toBe(!minimal);
        expect(driver.MintParams?.config?.liveConnectConstraints?.model).toBe('gemini-live-1');
        expect(minted.SessionConfig).toMatchObject({
            model: 'gemini-live-1',
            userOnlyHistory: true,
            idleSignal: minimal ? 'turnComplete' : 'interactionStatus',
            supportsBlocking: minimal,
            supportsScheduling: minimal,
            supportsInboundVideo: true,
            maxInboundVideoRate: 1,
            config: {
                thinkingConfig: { thinkingLevel: level.toUpperCase() },
                tools: [{ functionDeclarations: [{ name: 'lookup', behavior: minimal ? 'BLOCKING' : 'NON_BLOCKING' }] }],
            },
        });
        expect(minted.SessionConfig.config).not.toHaveProperty('historyConfig');
        expect(minted.SessionConfig.config).not.toHaveProperty('history_config');
    });

    it('advertises client-direct support', () => {
        expect(new ClientDirectTestable('k').SupportsClientDirect).toBe(true);
    });

    it('mints a well-formed config carrying provider, model, token, and expiry', async () => {
        const driver = new ClientDirectTestable('k');
        const before = Date.now();
        const cfg = await driver.CreateClientSession(makeParams());
        const after = Date.now();

        expect(cfg.Provider).toBe('gemini');
        expect(cfg.Model).toBe('gemini-live-2.5-flash-preview');
        expect(cfg.EphemeralToken).toBe('auth_tokens/fake-ephemeral-token');
        // Expiry is ~30 minutes out (token lifetime), expressed as ISO-8601.
        const expires = new Date(cfg.ExpiresAt).getTime();
        expect(expires).toBeGreaterThanOrEqual(before + 30 * 60 * 1000);
        expect(expires).toBeLessThanOrEqual(after + 30 * 60 * 1000);
    });

    it('carries the effective session cap: 1800 by default, the smaller host cap otherwise', async () => {
        const driver = new ClientDirectTestable('k');
        expect((await driver.CreateClientSession(makeParams())).MaxSessionSeconds).toBe(1800);
        expect((await driver.CreateClientSession(makeParams({ MaxSessionSeconds: 900 }))).MaxSessionSeconds).toBe(900);
        expect((await driver.CreateClientSession(makeParams({ MaxSessionSeconds: 5000 }))).MaxSessionSeconds).toBe(1800);
    });

    it('locks the server-built connect config into the token via liveConnectConstraints', async () => {
        const driver = new ClientDirectTestable('k');
        await driver.CreateClientSession(makeParams({
            Tools: [{
                Name: 'get_weather',
                Description: 'Get the weather for a city',
                ParametersSchema: { type: 'object', properties: { city: { type: 'string' } } },
            }],
        }));

        const mintConfig = driver.MintParams?.config;
        expect(mintConfig).toBeDefined();
        expect(mintConfig?.lockAdditionalFields).toEqual([]);
        expect(typeof mintConfig?.expireTime).toBe('string');
        // Gemini ends a Live connection after about 10 minutes, and the browser resumes on the SAME token, which Gemini
        // counts as a new session (live runs: a single-use token is refused "Token has been used too many times", a
        // 10-minute new-session window "new_session_expire_time deadline exceeded"). So the token must open new
        // sessions until it expires, and allow at least one connection per 10 minutes of the cap the mint reports.
        expect(mintConfig?.newSessionExpireTime).toBe(mintConfig?.expireTime);
        expect(mintConfig?.uses).toBeGreaterThanOrEqual(Math.ceil(1800 / 600));

        const constraints = mintConfig?.liveConnectConstraints;
        expect(constraints?.model).toBe('gemini-live-2.5-flash-preview');
        // Only the MASK-SAFE subset is locked into the token — systemInstruction / tools /
        // transcription keys 400 the mint ("field_mask is invalid for
        // BidiGenerateContentSetup"); they travel via SessionConfig instead.
        const locked = constraints?.config as LiveConnectConfig;
        expect(locked.responseModalities).toEqual([Modality.AUDIO]);
        expect(locked.systemInstruction).toBeUndefined();
        expect(locked.tools).toBeUndefined();
        expect(locked.inputAudioTranscription).toBeUndefined();
        expect(locked.outputAudioTranscription).toBeUndefined();
    });

    // The token is a credential the browser holds: it must not outlive the session cap the host set, or a guest with
    // a 5-minute cap could keep talking to Gemini directly for the token's full 30 minutes.
    it('bounds the token by the session cap: expiry and connection count follow a short host cap', async () => {
        const driver = new ClientDirectTestable('k');
        const before = Date.now();
        const cfg = await driver.CreateClientSession(makeParams({ MaxSessionSeconds: 300 }));
        const mintConfig = driver.MintParams!.config!;
        const expiresMs = new Date(mintConfig.expireTime!).getTime();
        expect(cfg.MaxSessionSeconds).toBe(300);
        expect(expiresMs).toBeLessThanOrEqual(Date.now() + (300 + 60) * 1000);
        expect(expiresMs).toBeGreaterThanOrEqual(before + 300 * 1000);
        expect(mintConfig.newSessionExpireTime).toBe(mintConfig.expireTime);
        expect(cfg.ExpiresAt).toBe(mintConfig.expireTime);
        expect(mintConfig.uses).toBeLessThan(6);
        expect(mintConfig.uses).toBeGreaterThanOrEqual(2);
    });

    // Each connection the browser opens spends one use, and it opens one per effective connection length (the catalog's
    // connectionMaxSeconds), not one per Gemini's 10-minute ceiling. Live: a 45 s cap ran out after 6 opens and the 7th
    // connection was refused "Token has been used too many times".
    it('sizes the token uses from the effective connection length, not the 10-minute provider ceiling', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams({ MaxSessionSeconds: 1800, Config: { connectionMaxSeconds: 45 } }));
        expect(cfg.ConnectionMaxSeconds).toBe(45);
        expect(driver.MintParams!.config!.uses).toBeGreaterThanOrEqual(Math.ceil(1800 / 45));
    });

    // The browser counts the opens it spends on the token and refreshes before the last one is gone, which covers what
    // no mint-time formula can bound (dropped connections, the 120 s uncompressed-video cap). It needs the minted count.
    it('tells the browser how many connections the token opens', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams({ Config: { connectionMaxSeconds: 45 } }));
        expect((cfg.SessionConfig as Record<string, unknown>)['tokenUses']).toBe(driver.MintParams!.config!.uses);
    });

    it('carries the same model + config in SessionConfig for the client to pass at connect', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams({
            Tools: [{ Name: 'lookup', Description: 'Look something up', ParametersSchema: { type: 'object' } }],
        }));

        const sc = cfg.SessionConfig as { model: string; config: Record<string, unknown> };
        expect(sc.model).toBe('gemini-live-2.5-flash-preview');
        expect(sc.config.systemInstruction).toBe('You are a helpful voice assistant.');
        expect(sc.config.responseModalities).toEqual(['AUDIO']);
        const tools = sc.config.tools as Array<{ functionDeclarations: Array<{ name: string }> }>;
        expect(tools[0].functionDeclarations[0].name).toBe('lookup');
        // The FULL config (incl. fields the token mask can't lock) rides SessionConfig;
        // the token constrains only the mask-safe subset of it.
        const lockedSubset = JSON.parse(JSON.stringify(driver.MintParams!.config!.liveConnectConstraints!.config));
        expect(sc.config).toMatchObject(lockedSubset);
        expect(sc.config.systemInstruction).toBeDefined();
        expect(sc.config.tools).toBeDefined();
    });

    it('carries sliding-window context compression in SessionConfig but does not lock it into the token', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams());

        const sc = cfg.SessionConfig as { config: LiveConnectConfig };
        expect(sc.config.contextWindowCompression).toEqual({ slidingWindow: {} });
        // Mask safety for this key is unverified, and a rejected mask fails every client-direct
        // session, so it must stay out of the token constraints.
        const locked = driver.MintParams!.config!.liveConnectConstraints!.config as LiveConnectConfig;
        expect(locked.contextWindowCompression).toBeUndefined();
    });

    it('requests session resumption and locks it into the token, as in Google\'s ephemeral-token example', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams());

        const sc = cfg.SessionConfig as { config: LiveConnectConfig };
        expect(sc.config.sessionResumption).toEqual({});
        const locked = driver.MintParams!.config!.liveConnectConstraints!.config as LiveConnectConfig;
        expect(locked.sessionResumption).toEqual({});
    });

    it('leaves session resumption out of both the config and the token for a zero-data-retention session', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams({ ZeroDataRetention: true }));

        const sc = cfg.SessionConfig as { config: LiveConnectConfig };
        expect(sc.config.sessionResumption).toBeUndefined();
        const locked = driver.MintParams!.config!.liveConnectConstraints!.config as LiveConnectConfig;
        expect(locked.sessionResumption).toBeUndefined();
    });

    it('throws when the mint returns no token name', async () => {
        class NoNameMint extends GeminiRealtime {
            protected override async mintAuthToken(): Promise<AuthToken> {
                return {};
            }
        }
        await expect(new NoNameMint('k').CreateClientSession(makeParams())).rejects.toThrow(/no token name/);
    });
});

describe('GeminiRealtime', () => {
    let driver: TestGeminiRealtime;

    beforeEach(() => {
        driver = new TestGeminiRealtime('fake-api-key');
    });

    describe('StartSession / connect config', () => {
        it('builds an audio-modality config with transcription + system instruction', async () => {
            await driver.StartSession(makeParams());
            const config = driver.LastConnectArgs!.Config;
            expect(driver.LastConnectArgs!.Model).toBe('gemini-live-2.5-flash-preview');
            expect(config.responseModalities).toEqual([Modality.AUDIO]);
            expect(config.inputAudioTranscription).toBeDefined();
            expect(config.outputAudioTranscription).toBeDefined();
            expect(config.systemInstruction).toBe('You are a helpful voice assistant.');
            expect(config.tools).toBeUndefined();
        });

        it('maps params.Tools to Gemini functionDeclarations at connect time', async () => {
            await driver.StartSession(makeParams({
                Tools: [{
                    Name: 'get_weather',
                    Description: 'Get the weather for a city',
                    ParametersSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
                }],
            }));
            const tools = driver.LastConnectArgs!.Config.tools;
            expect(tools).toHaveLength(1);
            const decls = (tools![0] as { functionDeclarations?: unknown[] }).functionDeclarations!;
            expect(decls).toHaveLength(1);
            expect(decls[0]).toMatchObject({
                name: 'get_weather',
                description: 'Get the weather for a city',
                parametersJsonSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
            });
        });

        it('merges the provider-specific Config bag over the defaults', async () => {
            await driver.StartSession(makeParams({ Config: { temperature: 0.3, maxOutputTokens: 256 } }));
            const config = driver.LastConnectArgs!.Config;
            expect(config.temperature).toBe(0.3);
            expect(config.maxOutputTokens).toBe(256);
            // Defaults still present
            expect(config.responseModalities).toEqual([Modality.AUDIO]);
        });

        it('enables sliding-window context compression by default, so a session with video is not cut off at 2 minutes', async () => {
            await driver.StartSession(makeParams());
            expect(driver.LastConnectArgs!.Config.contextWindowCompression).toEqual({ slidingWindow: {} });
        });

        it('requests session resumption by default, so a session can outlive one ~10-minute connection', async () => {
            await driver.StartSession(makeParams());
            expect(driver.LastConnectArgs!.Config.sessionResumption).toEqual({});
        });

        it('leaves session resumption off a zero-data-retention session', async () => {
            await driver.StartSession(makeParams({ ZeroDataRetention: true }));
            expect(driver.LastConnectArgs!.Config.sessionResumption).toBeUndefined();
        });

        it('drops a config-bag sessionResumption on a zero-data-retention session and says why', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                await driver.StartSession(makeParams({ ZeroDataRetention: true, Config: { sessionResumption: { transparent: true } } }));
                expect(driver.LastConnectArgs!.Config.sessionResumption).toBeUndefined();
                expect(warn).toHaveBeenCalledWith(expect.stringContaining('zero data retention'));
            } finally {
                warn.mockRestore();
            }
        });

        it('gives each session its own compression object', async () => {
            await driver.StartSession(makeParams());
            const first = driver.LastConnectArgs!.Config.contextWindowCompression;
            await driver.StartSession(makeParams());
            expect(driver.LastConnectArgs!.Config.contextWindowCompression).not.toBe(first);
        });

        it('lets a config-bag contextWindowCompression object win over the default', async () => {
            const custom = { triggerTokens: '64000', slidingWindow: { targetTokens: '32000' } };
            await driver.StartSession(makeParams({ Config: { contextWindowCompression: custom } }));
            expect(driver.LastConnectArgs!.Config.contextWindowCompression).toEqual(custom);
        });

        it.each([
            ['a string', 'on', 'string'],
            ['an array', [], 'array'],
            ['null', null, 'null'],
        ])('replaces a config-bag contextWindowCompression that is %s with the default and reports it', async (_label, value, got) => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                await driver.StartSession(makeParams({ Config: { contextWindowCompression: value } }));
                expect(driver.LastConnectArgs!.Config.contextWindowCompression).toEqual({ slidingWindow: {} });
                expect(warn).toHaveBeenCalledWith(expect.stringContaining(`\`contextWindowCompression\` because it is not an object (got ${got})`));
            } finally {
                warn.mockRestore();
            }
        });

        it('seeds InitialContext as a non-complete client-content turn', async () => {
            await driver.StartSession(makeParams({ InitialContext: 'Prior conversation summary.' }));
            expect(driver.Fake.ClientContents).toHaveLength(1);
            const seeded = driver.Fake.ClientContents[0];
            expect(seeded.turnComplete).toBe(false);
            expect(seeded.turns![0]).toEqual({ role: 'user', parts: [{ text: 'Prior conversation summary.' }] });
        });

        it('does not seed when InitialContext is absent or blank', async () => {
            await driver.StartSession(makeParams({ InitialContext: '   ' }));
            expect(driver.Fake.ClientContents).toHaveLength(0);
        });

        it('meeting mode: translates the neutral disableAutoResponse flag to disabled automatic activity detection (and never sends it raw)', async () => {
            await driver.StartSession(makeParams({ Config: { disableAutoResponse: true } }));
            const config = driver.LastConnectArgs!.Config as Record<string, unknown> & {
                realtimeInputConfig?: { automaticActivityDetection?: { disabled?: boolean } };
            };
            // The host-neutral flag is consumed, NOT forwarded raw to the Gemini config.
            expect(config.disableAutoResponse).toBeUndefined();
            expect(config.realtimeInputConfig?.automaticActivityDetection?.disabled).toBe(true);
        });

        /**
         * Rewritten with the C4 turn-coverage work. This previously asserted that
         * `realtimeInputConfig` was ABSENT, using the whole object's absence as a proxy for "automatic
         * activity detection is not disabled, so the model auto-responds".
         *
         * That proxy no longer holds: MJ now always STATES turn coverage, so the object is always
         * present. The requirement is unchanged, so the assertion now tests it directly — which is the
         * better test either way, because it names the thing it cares about instead of an incidental
         * shape that happened to correlate with it.
         */
        it('1:1 call: automatic activity detection is NOT disabled when disableAutoResponse is absent (model auto-responds)', async () => {
            await driver.StartSession(makeParams());
            const config = driver.LastConnectArgs!.Config as {
                realtimeInputConfig?: { automaticActivityDetection?: { disabled?: boolean }; turnCoverage?: string };
            };
            expect(config.realtimeInputConfig?.automaticActivityDetection).toBeUndefined();
            // Coverage is stated on every session — that is the C4 guarantee, not a side effect.
            expect(config.realtimeInputConfig?.turnCoverage).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
        });

        it('capability: reports it CANNOT reconfigure turn mode mid-session (activity detection fixed at connect)', async () => {
            const session = await driver.StartSession(makeParams());
            expect(session.Capabilities?.CanReconfigureTurnMode).toBe(false);
            expect(session.Reconfigure).toBeUndefined(); // method omitted — container must not blind-call
        });
    });

    describe('meeting mode — manual activity signals', () => {
        let driver: TestGeminiRealtime;

        beforeEach(() => {
            driver = new TestGeminiRealtime('k');
        });

        it('opens an activity window lazily before the first audio, then commits the turn on RequestSpokenUpdate', async () => {
            const session = await driver.StartSession(makeParams({ Config: { disableAutoResponse: true } }));
            session.SendInput({ Data: new Uint8Array([1, 2, 3]).buffer, Kind: 'audio' });
            session.SendInput({ Data: new Uint8Array([4, 5, 6]).buffer, Kind: 'audio' });

            const inputs = driver.Fake.RealtimeInputs;
            // First send is the activityStart (opens the window), then the two audio chunks (no second start).
            expect(inputs[0].activityStart).toBeDefined();
            expect(inputs[1].audio).toBeDefined();
            expect(inputs[2].audio).toBeDefined();
            expect(inputs.filter((i) => i.activityStart).length).toBe(1);

            // RequestSpokenUpdate commits the turn (activityEnd) — the bridge is the sole trigger.
            session.RequestSpokenUpdate?.('');
            expect(driver.Fake.RealtimeInputs.some((i) => i.activityEnd)).toBe(true);

            // Next audio re-opens a fresh window.
            session.SendInput({ Data: new Uint8Array([7]).buffer, Kind: 'audio' });
            expect(driver.Fake.RealtimeInputs.filter((i) => i.activityStart).length).toBe(2);
        });

        it('1:1 call: streams audio with no activity markers and RequestSpokenUpdate sends a text nudge', async () => {
            const session = await driver.StartSession(makeParams());
            session.SendInput({ Data: new Uint8Array([1]).buffer, Kind: 'audio' });
            session.RequestSpokenUpdate?.('go');
            const inputs = driver.Fake.RealtimeInputs;
            expect(inputs.some((i) => i.activityStart || i.activityEnd)).toBe(false);
            expect(inputs.some((i) => i.text === 'go')).toBe(true);
        });
    });

    describe('inbound message translation', () => {
        let session: IRealtimeSession;

        beforeEach(async () => {
            session = await driver.StartSession(makeParams());
        });

        it('translates model audio parts to OnOutput ArrayBuffers', () => {
            const outputs: ArrayBuffer[] = [];
            session.OnOutput((chunk) => outputs.push(chunk));

            const audioBytes = new Uint8Array([1, 2, 3, 4]);
            const base64 = Buffer.from(audioBytes).toString('base64');
            driver.Fake.Emit({
                serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: base64, mimeType: 'audio/pcm;rate=24000' } }] } },
            } as LiveServerMessage);

            expect(outputs).toHaveLength(1);
            expect(new Uint8Array(outputs[0])).toEqual(audioBytes);
        });

        it('translates input transcription to a user RealtimeTranscript', () => {
            const transcripts: RealtimeTranscript[] = [];
            session.OnTranscript((t) => transcripts.push(t));

            driver.Fake.Emit({ serverContent: { inputTranscription: { text: 'what is the weather', finished: false } } } as LiveServerMessage);
            driver.Fake.Emit({ serverContent: { inputTranscription: { text: 'what is the weather today', finished: true } } } as LiveServerMessage);

            expect(transcripts).toEqual([
                { Role: 'user', Text: 'what is the weather', IsFinal: false },
                { Role: 'user', Text: 'what is the weather today', IsFinal: true },
            ]);
        });

        it('translates output transcription to an assistant RealtimeTranscript', () => {
            const transcripts: RealtimeTranscript[] = [];
            session.OnTranscript((t) => transcripts.push(t));

            driver.Fake.Emit({ serverContent: { outputTranscription: { text: 'It is sunny.', finished: true } } } as LiveServerMessage);

            expect(transcripts).toEqual([{ Role: 'assistant', Text: 'It is sunny.', IsFinal: true }]);
        });

        it('extracts thought parts as narration transcripts without emitting audio output', () => {
            const transcripts: RealtimeTranscript[] = [];
            const outputs: ArrayBuffer[] = [];
            session.OnTranscript((t) => transcripts.push(t));
            session.OnOutput((chunk) => outputs.push(chunk));

            // Emit a thought part and an audio part
            driver.Fake.Emit({
                serverContent: {
                    modelTurn: {
                        role: 'model',
                        parts: [
                            { text: 'Let me think about this step by step.', thought: true },
                            { inlineData: { data: Buffer.from('spoken audio').toString('base64'), mimeType: 'audio/pcm;rate=24000' } },
                        ],
                    },
                },
            } as LiveServerMessage);

            expect(transcripts).toEqual([
                { Role: 'assistant', Text: 'Let me think about this step by step.', IsFinal: false, Kind: 'narration', IsThought: true },
            ]);
            expect(outputs).toHaveLength(1);

            // Complete turn finalizes the narration transcript
            driver.Fake.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);

            expect(transcripts).toEqual([
                { Role: 'assistant', Text: 'Let me think about this step by step.', IsFinal: false, Kind: 'narration', IsThought: true },
                { Role: 'assistant', Text: 'Let me think about this step by step.', IsFinal: true, Kind: 'narration', IsThought: true },
            ]);
        });

        it('translates toolCall.functionCalls to RealtimeToolCalls with JSON-string args', () => {
            const calls: RealtimeToolCall[] = [];
            session.OnToolCall((c) => calls.push(c));

            driver.Fake.Emit({
                toolCall: { functionCalls: [{ id: 'call-1', name: 'get_weather', args: { city: 'Seattle' } }] },
            } as LiveServerMessage);

            expect(calls).toHaveLength(1);
            expect(calls[0]).toEqual({ CallID: 'call-1', ToolName: 'get_weather', Arguments: '{"city":"Seattle"}' });
        });

        it('translates usageMetadata to RealtimeUsage (prompt/response token counts)', () => {
            const usages: RealtimeUsage[] = [];
            session.OnUsage((u) => usages.push(u));

            driver.Fake.Emit({ usageMetadata: { promptTokenCount: 120, responseTokenCount: 45 } } as LiveServerMessage);

            expect(usages).toEqual([{ InputTokens: 120, OutputTokens: 45 }]);
        });

        it('keeps implicit cache hits and cached audio within the reported prompt total', () => {
            const usages: RealtimeUsage[] = [];
            session.OnUsage((usage) => usages.push(usage));
            driver.Fake.Emit({
                usageMetadata: {
                    promptTokenCount: 120,
                    promptTokensDetails: [{ modality: MediaModality.AUDIO, tokenCount: 90 }],
                    cachedContentTokenCount: 50,
                    cacheTokensDetails: [{ modality: MediaModality.AUDIO, tokenCount: 40 }],
                },
            } as LiveServerMessage);
            expect(usages).toEqual([{
                InputTokens: 120,
                OutputTokens: 0,
                InputTokenDetails: { AudioTokens: 90, CachedTokens: 50, CachedAudioTokens: 40 },
            }]);
        });

        it('reports the response split by modality as OutputTokenDetails, beside the prompt split', () => {
            const usages: RealtimeUsage[] = [];
            session.OnUsage((u) => usages.push(u));

            driver.Fake.Emit({
                usageMetadata: {
                    promptTokenCount: 120,
                    responseTokenCount: 45,
                    promptTokensDetails: [
                        { modality: MediaModality.AUDIO, tokenCount: 100 },
                        { modality: MediaModality.TEXT, tokenCount: 20 },
                    ],
                    responseTokensDetails: [
                        { modality: MediaModality.AUDIO, tokenCount: 40 },
                        { modality: MediaModality.TEXT, tokenCount: 5 },
                    ],
                },
            } as LiveServerMessage);

            expect(usages).toEqual([{
                InputTokens: 120,
                OutputTokens: 45,
                InputTokenDetails: { AudioTokens: 100, TextTokens: 20 },
                OutputTokenDetails: { AudioTokens: 40, TextTokens: 5 },
            }]);
        });

        it('sums a modality reported twice, and leaves OutputTokenDetails out when the response has no split', () => {
            const usages: RealtimeUsage[] = [];
            session.OnUsage((u) => usages.push(u));

            driver.Fake.Emit({
                usageMetadata: {
                    responseTokenCount: 33,
                    responseTokensDetails: [
                        { modality: MediaModality.AUDIO, tokenCount: 10 },
                        { modality: MediaModality.AUDIO, tokenCount: 20 },
                        { modality: MediaModality.IMAGE, tokenCount: 3 },
                    ],
                },
            } as LiveServerMessage);
            driver.Fake.Emit({ usageMetadata: { promptTokenCount: 7, responseTokenCount: 2 } } as LiveServerMessage);

            expect(usages).toEqual([
                { InputTokens: 0, OutputTokens: 33, OutputTokenDetails: { AudioTokens: 30, ImageTokens: 3 } },
                { InputTokens: 7, OutputTokens: 2 },
            ]);
        });

        it("reports VIDEO tokens as VideoTokens in both directions (a generated avatar's are the response's)", () => {
            const usages: RealtimeUsage[] = [];
            session.OnUsage((u) => usages.push(u));

            driver.Fake.Emit({
                usageMetadata: {
                    promptTokenCount: 300,
                    responseTokenCount: 6292,
                    promptTokensDetails: [{ modality: MediaModality.VIDEO, tokenCount: 300 }],
                    responseTokensDetails: [
                        { modality: MediaModality.AUDIO, tokenCount: 100 },
                        { modality: MediaModality.VIDEO, tokenCount: 6192 },
                    ],
                },
            } as LiveServerMessage);

            expect(usages).toEqual([{
                InputTokens: 300,
                OutputTokens: 6292,
                InputTokenDetails: { VideoTokens: 300 },
                OutputTokenDetails: { AudioTokens: 100, VideoTokens: 6192 },
            }]);
        });

        it('keeps no block for a report whose counts are all in modalities it does not map', () => {
            const usages: RealtimeUsage[] = [];
            session.OnUsage((u) => usages.push(u));

            driver.Fake.Emit({
                usageMetadata: {
                    promptTokenCount: 9,
                    promptTokensDetails: [{ modality: MediaModality.DOCUMENT, tokenCount: 9 }],
                },
            } as LiveServerMessage);

            expect(usages).toEqual([{ InputTokens: 9, OutputTokens: 0 }]);
        });

        it('fires OnInterruption when serverContent.interrupted is true', () => {
            const onInterrupt = vi.fn();
            session.OnInterruption(onInterrupt);

            driver.Fake.Emit({ serverContent: { interrupted: true } } as LiveServerMessage);

            expect(onInterrupt).toHaveBeenCalledTimes(1);
        });

        it('defaults missing transcript/usage fields safely', () => {
            const transcripts: RealtimeTranscript[] = [];
            const usages: RealtimeUsage[] = [];
            session.OnTranscript((t) => transcripts.push(t));
            session.OnUsage((u) => usages.push(u));

            driver.Fake.Emit({ serverContent: { inputTranscription: {} } } as LiveServerMessage);
            driver.Fake.Emit({ usageMetadata: {} } as LiveServerMessage);

            expect(transcripts).toEqual([{ Role: 'user', Text: '', IsFinal: false }]);
            expect(usages).toEqual([{ InputTokens: 0, OutputTokens: 0 }]);
        });
    });

    describe('outbound calls', () => {
        let session: IRealtimeSession;

        beforeEach(async () => {
            session = await driver.StartSession(makeParams());
        });

        it('SendInput streams audio as a base64 PCM blob', () => {
            const bytes = new Uint8Array([9, 8, 7]);
            session.SendInput({ Data: bytes.buffer, Kind: 'audio' });

            expect(driver.Fake.RealtimeInputs).toHaveLength(1);
            const sent = driver.Fake.RealtimeInputs[0].audio!;
            expect(sent.mimeType).toBe('audio/pcm;rate=16000');
            expect(sent.data).toBe(Buffer.from(bytes).toString('base64'));
        });

        it('RegisterTools with the connect-time set is a SILENT no-op (idempotency rule)', async () => {
            const tools = [
                { Name: 'lookup', Description: 'Look something up', ParametersSchema: { type: 'object' } },
                { Name: 'get_weather', Description: 'Get the weather', ParametersSchema: { type: 'object', properties: { city: { type: 'string' } } } },
            ];
            const freshDriver = new TestGeminiRealtime('fake-api-key');
            const toolSession = await freshDriver.StartSession(makeParams({ Tools: tools }));
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

            // identical set — including in a DIFFERENT order (comparison is order-insensitive)
            await toolSession.RegisterTools([tools[1], tools[0]]);

            expect(freshDriver.Fake.ClientContents).toHaveLength(0); // never injected as content
            expect(warnSpy).not.toHaveBeenCalled();
            warnSpy.mockRestore();
        });

        it('RegisterTools with an EMPTY set on a tool-less session is also a silent no-op', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            await session.RegisterTools([]); // session was started without Tools
            expect(driver.Fake.ClientContents).toHaveLength(0);
            expect(warnSpy).not.toHaveBeenCalled();
            warnSpy.mockRestore();
        });

        it('RegisterTools with a DIFFERENT set warns and does NOTHING (tool set is connect-bound)', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

            await session.RegisterTools([{
                Name: 'lookup', Description: 'Look something up', ParametersSchema: { type: 'object' },
            }]);

            // Never degraded into the conversation as content, never sent any other way…
            expect(driver.Fake.ClientContents).toHaveLength(0);
            expect(driver.Fake.ToolResponses).toHaveLength(0);
            // …but the caller is told clearly why nothing happened.
            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(String(warnSpy.mock.calls[0][0])).toMatch(/connect time/i);
            expect(String(warnSpy.mock.calls[0][0])).toMatch(/RealtimeSessionParams\.Tools/);
            warnSpy.mockRestore();
        });

        it('SendToolResult sends a matching functionResponse using the cached call name', async () => {
            // SendToolResult is now a first-class IRealtimeSession contract method carrying only
            // callID + JSON-string output. Gemini needs the function name, which it caches from the
            // originating tool call — so drive an inbound tool call first to populate the cache.
            driver.Fake.Emit({
                toolCall: { functionCalls: [{ id: 'call-1', name: 'get_weather', args: { city: 'NYC' } }] },
            } as LiveServerMessage);

            await session.SendToolResult('call-1', JSON.stringify({ tempF: 72 }));

            expect(driver.Fake.ToolResponses).toHaveLength(1);
            const responses = driver.Fake.ToolResponses[0].functionResponses as FunctionResponse[];
            expect(responses[0]).toEqual({ id: 'call-1', name: 'get_weather', response: { tempF: 72 } });
        });

        it('SendToolResult wraps non-JSON output as { result }', async () => {
            driver.Fake.Emit({
                toolCall: { functionCalls: [{ id: 'call-2', name: 'do_thing', args: {} }] },
            } as LiveServerMessage);

            await session.SendToolResult('call-2', 'plain text outcome');

            const responses = driver.Fake.ToolResponses[0].functionResponses as FunctionResponse[];
            expect(responses[0]).toEqual({ id: 'call-2', name: 'do_thing', response: { result: 'plain text outcome' } });
        });

        it('SendContextNote appends a user turn with turnComplete:false (no generation trigger)', () => {
            expect(session.SendContextNote).toBeDefined();
            session.SendContextNote?.('[progress] delegated run is gathering data');

            expect(driver.Fake.ClientContents).toHaveLength(1);
            const sent = driver.Fake.ClientContents[0];
            expect(sent.turnComplete).toBe(false);
            expect(sent.turns![0]).toEqual({ role: 'user', parts: [{ text: '[progress] delegated run is gathering data' }] });
        });

        it('RequestSpokenUpdate emulates per-response instructions as a realtime-text user turn', () => {
            expect(session.RequestSpokenUpdate).toBeDefined();
            session.RequestSpokenUpdate?.('Briefly say the report agent is drafting.');

            // realtime text, NOT clientContent: native-audio Live models only generate from
            // sendRealtimeInput mid-call (clientContent is history seeding).
            expect(driver.Fake.RealtimeInputs).toEqual([{ text: 'Briefly say the report agent is drafting.' }]);
            expect(driver.Fake.ClientContents).toHaveLength(0);
        });

        it('queues interim-update sends while a model turn is in flight and flushes on turnComplete', () => {
            // Model output marks a turn in flight (Gemini has no explicit "response started" frame).
            const base64 = Buffer.from(new Uint8Array([1])).toString('base64');
            driver.Fake.Emit({
                serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: base64, mimeType: 'audio/pcm;rate=24000' } }] } },
            } as LiveServerMessage);

            session.SendContextNote?.('note while busy');
            session.RequestSpokenUpdate?.('update while busy');
            expect(driver.Fake.ClientContents).toHaveLength(0); // deferred — mid-turn client content interrupts on Gemini
            expect(driver.Fake.RealtimeInputs).toHaveLength(0);

            driver.Fake.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);

            // Both flushed in order: the note (clientContent), then the update (realtime text).
            expect(driver.Fake.ClientContents).toHaveLength(1);
            expect(driver.Fake.ClientContents[0].turnComplete).toBe(false);
            expect((driver.Fake.ClientContents[0].turns![0].parts![0] as { text: string }).text).toBe('note while busy');
            expect(driver.Fake.RealtimeInputs).toEqual([{ text: 'update while busy' }]);
        });

        it('a flushed RequestSpokenUpdate starts a new turn, so later queued sends keep waiting', () => {
            const base64 = Buffer.from(new Uint8Array([1])).toString('base64');
            driver.Fake.Emit({
                serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: base64, mimeType: 'audio/pcm;rate=24000' } }] } },
            } as LiveServerMessage);

            session.RequestSpokenUpdate?.('first queued update');
            session.SendContextNote?.('note behind the update');

            driver.Fake.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);

            // The spoken update flushes and re-marks the turn active; the trailing note stays queued.
            expect(driver.Fake.RealtimeInputs).toEqual([{ text: 'first queued update' }]);
            expect(driver.Fake.ClientContents).toHaveLength(0);

            driver.Fake.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);
            expect(driver.Fake.ClientContents).toHaveLength(1);
            expect(driver.Fake.ClientContents[0].turnComplete).toBe(false);
        });

        it('an interruption (barge-in) also releases the queue', () => {
            const base64 = Buffer.from(new Uint8Array([1])).toString('base64');
            driver.Fake.Emit({
                serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: base64, mimeType: 'audio/pcm;rate=24000' } }] } },
            } as LiveServerMessage);
            session.SendContextNote?.('note while busy');
            expect(driver.Fake.ClientContents).toHaveLength(0);

            driver.Fake.Emit({ serverContent: { interrupted: true } } as LiveServerMessage);
            expect(driver.Fake.ClientContents).toHaveLength(1);
            expect(driver.Fake.ClientContents[0].turnComplete).toBe(false);
        });

        it('a tool-call frame clears the busy flag so fresh sends go out immediately', () => {
            const base64 = Buffer.from(new Uint8Array([1])).toString('base64');
            driver.Fake.Emit({
                serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: base64, mimeType: 'audio/pcm;rate=24000' } }] } },
            } as LiveServerMessage);
            driver.Fake.Emit({
                toolCall: { functionCalls: [{ id: 'call-1', name: 'get_weather', args: {} }] },
            } as LiveServerMessage);

            // Model yielded the floor pending the tool result — a new context note is not deferred.
            session.SendContextNote?.('context while tool executes');
            expect(driver.Fake.ClientContents).toHaveLength(1);
        });

        it('Close closes the live session', async () => {
            await session.Close();
            expect(driver.Fake.Closed).toBe(true);
        });

        it('throws if SendInput is used after Close', async () => {
            await session.Close();
            expect(() => session.SendInput({ Data: new Uint8Array([1]).buffer, Kind: 'audio' })).toThrow(/not open/);
        });
    });

    /**
     * A context note is client content with `turnComplete: false`, which tells Gemini more input is coming: Gemini then
     * holds all generation, the continuation after a tool result included, until a `turnComplete: true` closes the turn.
     */
    describe('a client turn a context note left open, after a tool result', () => {
        const NOTE = '[delegated agent] gathering the order history';
        const noteSent = { Method: 'sendClientContent', Params: { turns: [{ role: 'user', parts: [{ text: NOTE }] }], turnComplete: false } };
        const turnClosed = { Method: 'sendClientContent', Params: { turnComplete: true } };
        const resultSent = (id: string) => ({ Method: 'sendToolResponse', Params: { functionResponses: [{ id, name: 'invoke_agent', response: { done: true } }] } });
        const DONE = JSON.stringify({ done: true });

        let session: IRealtimeSession;

        /** Starts a session on `model`; returns where its sends start on the wire. */
        async function start(model: string): Promise<number> {
            session = await driver.StartSession(makeParams({ Model: model }));
            return driver.Fake.Wire.length;
        }

        /** The model calls a tool for each id: a delegation each. */
        function toolCalls(...ids: string[]): void {
            driver.Fake.Emit({ toolCall: { functionCalls: ids.map((id) => ({ id, name: 'invoke_agent', args: {} })) } } as LiveServerMessage);
        }

        it('closes it right after the tool result, so the model speaks the result: the note, the result, then turnComplete', async () => {
            const from = await start('gemini-3.8-live');
            toolCalls('call-1');
            session.SendContextNote?.(NOTE);
            await session.SendToolResult('call-1', DONE);
            expect(driver.Fake.Wire.slice(from)).toEqual([noteSent, resultSent('call-1'), turnClosed]);
        });

        it('adds no close when no note left the turn open', async () => {
            const from = await start('gemini-3.8-live');
            toolCalls('call-1');
            await session.SendToolResult('call-1', DONE);
            expect(driver.Fake.Wire.slice(from)).toEqual([resultSent('call-1')]);
        });

        it("adds no close once the model's turnComplete took the note in", async () => {
            const from = await start('gemini-3.8-live');
            session.SendContextNote?.(NOTE);
            driver.Fake.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);
            toolCalls('call-1');
            await session.SendToolResult('call-1', DONE);
            expect(driver.Fake.Wire.slice(from)).toEqual([noteSent, resultSent('call-1')]);
        });

        it('closes it once: a second result adds no second close', async () => {
            const from = await start('gemini-3.8-live');
            toolCalls('call-1', 'call-2');
            session.SendContextNote?.(NOTE);
            await session.SendToolResult('call-1', DONE);
            await session.SendToolResult('call-2', DONE);
            expect(driver.Fake.Wire.slice(from)).toEqual([noteSent, resultSent('call-1'), turnClosed, resultSent('call-2')]);
        });

        it("adds no close while the model is speaking, which the close would cut off: that turn's turnComplete takes the note in", async () => {
            const from = await start('gemini-3.8-live');
            toolCalls('call-1');
            session.SendContextNote?.(NOTE);
            const speech = Buffer.from(new Uint8Array([1])).toString('base64');
            driver.Fake.Emit({
                serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: speech, mimeType: 'audio/pcm;rate=24000' } }] } },
            } as LiveServerMessage);
            await session.SendToolResult('call-1', DONE);
            driver.Fake.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);
            expect(driver.Fake.Wire.slice(from)).toEqual([noteSent, resultSent('call-1')]);
        });

        it('adds no close on a model whose tools never block (Extended Thinking): it may still be reasoning, and the close would cut it off', async () => {
            const from = await start('gemini-3.8-live-extended-thinking');
            toolCalls('call-1');
            session.SendContextNote?.(NOTE);
            await session.SendToolResult('call-1', DONE);
            expect(driver.Fake.Wire.slice(from)).toEqual([noteSent, resultSent('call-1')]);
        });
    });
});

describe('C6: cross-provider config-bag safety (shared-key scrubbing)', () => {
    it('scrubs OpenAI-family feature keys + transport keys before the Live SDK spread (with a warning)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({
                Config: {
                    effortLevel: 85,
                    reasoningEffort: 'high',
                    parallelToolCalls: true,
                    mcpTools: [{ type: 'mcp', server_label: 'kb' }],
                    inputTranscriptionModel: 'whisper-1',
                    endpoint: 'ws://x/v1/realtime',
                    sampleRate: 24000,
                    proxyBaseUrl: 'https://p',
                    brokerBaseUrl: 'https://b',
                    temperature: 0.4, // legit Gemini key — must survive
                },
            }));
            const cfg = driver.LastConnectArgs?.Config as Record<string, unknown>;
            for (const key of ['effortLevel', 'reasoningEffort', 'parallelToolCalls', 'mcpTools', 'inputTranscriptionModel', 'endpoint', 'sampleRate', 'proxyBaseUrl', 'brokerBaseUrl']) {
                expect(cfg[key], `key ${key} must be scrubbed`).toBeUndefined();
            }
            expect(cfg.temperature).toBe(0.4);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('Scrubbed non-Gemini config key'));
        } finally {
            warn.mockRestore();
        }
    });

    /**
     * `firstMessage` (issue #3557) is a neutral persona slot with no Gemini equivalent, filed onto
     * this driver like any other. The SDK's config converter is a path allowlist, so an unscrubbed
     * key would be dropped silently before the wire rather than erroring — harmless here, but the
     * same invisible class as #3721, and it is only harmless by luck of this SDK's behaviour.
     */
    it('scrubs the neutral firstMessage key, which Gemini has no equivalent for', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({ Config: { firstMessage: 'Good morning.', temperature: 0.4 } }));
            const cfg = driver.LastConnectArgs?.Config as Record<string, unknown>;
            expect(cfg.firstMessage).toBeUndefined();
            expect(cfg.temperature).toBe(0.4);
        } finally {
            warn.mockRestore();
        }
    });

    it('a clean Gemini-native bag produces no scrub warning', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({ Config: { temperature: 0.2 } }));
            expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Scrubbed non-Gemini config key'));
        } finally {
            warn.mockRestore();
        }
    });

    /*
     * Issue #5334. The driver applies `turnDetection`, `reasoning`, `effortLevel` and `reasoningEffort` itself, reading
     * them from the original bag after the merge, so the scrub line must not call them non-Gemini. Gemini 3.8 Live's
     * catalog rows set `turnDetection.Coverage`, which put the key in that line on every such session.
     */
    const scrubLines = (warnings: string[]): string[] => warnings.filter((line) => line.includes('Scrubbed non-Gemini config key'));
    const turnCoverageOf = (config: Record<string, unknown>): unknown => (config['realtimeInputConfig'] as Record<string, unknown> | undefined)?.['turnCoverage'];
    const thinkingConfigOf = (config: Record<string, unknown>): Record<string, unknown> | undefined => config['thinkingConfig'] as Record<string, unknown> | undefined;

    it('a session that sets turn coverage logs no scrub line and still sends that coverage, bridged and minted', async () => {
        const params = makeParams({ Model: 'gemini-3.8-live', Config: { turnDetection: { Coverage: 'audioActivityAndAllVideo' } } });
        const bridged = await startWithWarnings(new TestGeminiRealtime('k'), params);
        const minted = await mintWithWarnings(new ClientDirectTestable('k'), params);
        for (const [path, run] of [['bridged', bridged], ['minted', minted]] as const) {
            expect(scrubLines(run.warnings), path).toEqual([]);
            expect(turnCoverageOf(run.config), path).toBe('TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO');
            // Still kept out of the config itself: the driver reads the key from the bag, it is not a Live field.
            expect(run.config['turnDetection'], path).toBeUndefined();
        }
    });

    it("Extended Thinking's catalog bag logs no scrub line, and its reasoning and coverage are applied", async () => {
        // What the catalog projects for the model's Google row: Tooling, Reasoning and TurnDetection.
        const { config, warnings } = await startWithWarnings(new TestGeminiRealtime('k'), makeParams({
            Model: 'gemini-3.8-live-extended-thinking',
            Config: {
                tooling: { SupportsBlockingExecution: false, SupportsScheduling: false },
                reasoning: { IncludeThoughtSummaries: true, Level: 'high' },
                turnDetection: { Coverage: 'audioActivityAndAllVideo' },
            },
        }));
        expect(scrubLines(warnings)).toEqual([]);
        expect(thinkingConfigOf(config)).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
        expect(turnCoverageOf(config)).toBe('TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO');
        expect(config['reasoning']).toBeUndefined();
    });

    it('a named effort in effortLevel or reasoningEffort logs no scrub line and sets the thinking level', async () => {
        const viaEffortLevel = await startWithWarnings(new TestGeminiRealtime('k'), makeParams({ Model: 'gemini-3.8-live-extended-thinking', Config: { effortLevel: 'low' } }));
        const viaReasoningEffort = await startWithWarnings(new TestGeminiRealtime('k'), makeParams({ Model: 'gemini-3.8-live-extended-thinking', Config: { reasoningEffort: 'high' } }));
        expect(scrubLines([...viaEffortLevel.warnings, ...viaReasoningEffort.warnings])).toEqual([]);
        expect(thinkingConfigOf(viaEffortLevel.config)?.['thinkingLevel']).toBe('LOW');
        expect(thinkingConfigOf(viaReasoningEffort.config)?.['thinkingLevel']).toBe('HIGH');
    });

    it('a key Gemini Live does not apply still gets the scrub line, which names only the keys it does not apply', async () => {
        const { config, warnings } = await startWithWarnings(new TestGeminiRealtime('k'), makeParams({
            Model: 'gemini-3.8-live-extended-thinking',
            Config: {
                turnDetection: { Coverage: 'audioActivityAndAllVideo' },
                reasoning: { Level: 'low' },
                parallelToolCalls: true,
                mcpTools: [{ type: 'mcp', server_label: 'kb' }],
            },
        }));
        expect(scrubLines(warnings)).toEqual([
            '[GeminiRealtime] Scrubbed non-Gemini config key(s) from the session bag: parallelToolCalls, mcpTools — other realtime drivers use these; Gemini Live does not apply them.',
        ]);
        expect(config['parallelToolCalls']).toBeUndefined();
        expect(config['mcpTools']).toBeUndefined();
        expect(turnCoverageOf(config)).toBe('TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO');
        expect(thinkingConfigOf(config)?.['thinkingLevel']).toBe('LOW');
    });

    it('a value of a type the driver cannot read is named on its own line, not as a non-Gemini key', async () => {
        // A number is a valid MJ effort level (1-100) that the OpenAI drivers map; Gemini Live reads only a named effort.
        const { config, warnings } = await startWithWarnings(new TestGeminiRealtime('k'), makeParams({
            Model: 'gemini-3.8-live-extended-thinking',
            Config: { effortLevel: 85, turnDetection: 'semanticVad' },
        }));
        expect(scrubLines(warnings)).toEqual([]);
        expect(warnings.filter((line) => line.includes('Ignored the session config bag'))).toEqual([
            '[GeminiRealtime] Ignored the session config bag\'s `effortLevel` because it is not a named effort such as "medium" (got number).',
            '[GeminiRealtime] Ignored the session config bag\'s `turnDetection` because it is not an object (got string).',
        ]);
        expect(config['effortLevel']).toBeUndefined();
        expect(config['turnDetection']).toBeUndefined();
        // Neither applies, so the model's defaults stand.
        expect(thinkingConfigOf(config)?.['thinkingLevel']).toBe('MEDIUM');
        expect(turnCoverageOf(config)).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
    });

    it('reads null as unset: no line for a key the driver applies, and its default stands', async () => {
        // A config layer clears an inherited value with null (DeepMergeConfigs lets null replace).
        const { config, warnings } = await startWithWarnings(new TestGeminiRealtime('k'), makeParams({
            Model: 'gemini-3.8-live-extended-thinking',
            Config: { turnDetection: null, reasoning: null, effortLevel: null, reasoningEffort: null },
        }));
        expect(scrubLines(warnings)).toEqual([]);
        expect(warnings.filter((line) => line.includes('Ignored the session config bag'))).toEqual([]);
        expect(thinkingConfigOf(config)?.['thinkingLevel']).toBe('MEDIUM');
        expect(turnCoverageOf(config)).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
    });
});

describe('C7: agnostic voice → Gemini speechConfig (issue #3721)', () => {
    it('maps the driver-neutral voice key to speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName (never raw)', async () => {
        const driver = new TestGeminiRealtime('k');
        await driver.StartSession(makeParams({ Config: { voice: 'Kore' } }));
        const config = driver.LastConnectArgs!.Config as LiveConnectConfig & Record<string, unknown>;
        expect(config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Kore');
        // The neutral key must be CONSUMED, not spread raw: LiveConnectConfig has no `voice`
        // property, and the SDK's allowlist config converter drops unknown keys silently — which
        // is exactly how an authored voice went missing before this mapping existed.
        expect(config.voice).toBeUndefined();
    });

    it('omits speechConfig ENTIRELY when no voice is authored', async () => {
        const driver = new TestGeminiRealtime('k');
        await driver.StartSession(makeParams({ Config: { temperature: 0.2 } }));
        // Pins the `if (speech.SpeechConfig)` guard in BuildConnectConfig and keeps the connect config
        // clean — writing `speechConfig: undefined` instead would fail this.
        //
        // It is NOT protecting against a token 400: an undefined value cannot reach the field mask
        // either way, because `BuildConstraintConfig` copies under `if (config.speechConfig)` and the
        // SDK converter guards with `fromSpeechConfig != null` before forwarding. Absence is asserted
        // because it is the honest contract, not because undefined is dangerous.
        expect('speechConfig' in driver.LastConnectArgs!.Config).toBe(false);
    });

    it('a raw speechConfig that already names a voice WINS over the neutral key — and says so', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({
                Config: {
                    voice: 'Kore',
                    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
                },
            }));
            const config = driver.LastConnectArgs!.Config;
            expect(config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Puck');
            // The more specific vendor-native value wins, but the discarded voice is NOT silent —
            // a silently-dropped voice is the whole bug class this maps around.
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('Kore'));
        } finally {
            warn.mockRestore();
        }
    });

    it('merges at the LEAF: a raw speechConfig that sets only languageCode still receives the authored voice', async () => {
        const driver = new TestGeminiRealtime('k');
        await driver.StartSession(makeParams({
            Config: { voice: 'Kore', speechConfig: { languageCode: 'en-US' } },
        }));
        const speechConfig = driver.LastConnectArgs!.Config.speechConfig;
        // Neither half may be lost. Block-level winner-takes-all would drop the voice here — the
        // same silent drop as #3721, just narrower.
        expect(speechConfig?.languageCode).toBe('en-US');
        expect(speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Kore');
    });

    it('never injects a voiceConfig alongside multiSpeakerVoiceConfig (mutually exclusive) or a replicated voice', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            // multiSpeakerVoiceConfig is mutually exclusive with voiceConfig, so a prebuilt voice is
            // not fabricated alongside it. (The SDK also rejects the key outright on Live — asserted
            // separately; that throw does not depend on this branch.)
            const multi = new TestGeminiRealtime('k');
            await multi.StartSession(makeParams({
                Config: { voice: 'Kore', speechConfig: { multiSpeakerVoiceConfig: { speakerVoiceConfigs: [] } } },
            }));
            expect(multi.LastConnectArgs!.Config.speechConfig?.voiceConfig).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('Kore'));

            // A replicated (cloned) voice is a voice decision too, so it stands.
            warn.mockClear();
            const replicated = new TestGeminiRealtime('k');
            await replicated.StartSession(makeParams({
                Config: { voice: 'Kore', speechConfig: { voiceConfig: { replicatedVoiceConfig: { voiceSample: {} } } } },
            }));
            const voiceConfig = replicated.LastConnectArgs!.Config.speechConfig?.voiceConfig;
            expect(voiceConfig?.replicatedVoiceConfig).toBeDefined();
            expect(voiceConfig?.prebuiltVoiceConfig).toBeUndefined();
            // Asserted on CONTENT, not call count: an exact count breaks whenever an unrelated
            // warning is added, which says nothing about whether the discard was reported.
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('Kore'));
        } finally {
            warn.mockRestore();
        }
    });

    it('treats a blank voice as absent rather than sending an empty voiceName — and SAYS so', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({ Config: { voice: '   ' } }));
            expect('speechConfig' in driver.LastConnectArgs!.Config).toBe(false);
            expect((driver.LastConnectArgs!.Config as Record<string, unknown>).voice).toBeUndefined();
            // Blank is the likeliest of the three malformed cases in practice — a cleared-but-not-
            // removed metadata field — so it must not be the one case that vanishes silently.
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('voice'));
        } finally {
            warn.mockRestore();
        }
    });

    it('reports a NON-STRING voice as malformed — not as a foreign provider key — and never sends it raw', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({ Config: { voice: 42 } }));
            expect((driver.LastConnectArgs!.Config as Record<string, unknown>).voice).toBeUndefined();
            expect('speechConfig' in driver.LastConnectArgs!.Config).toBe(false);
            // `voice` IS a Gemini-meaningful key, so the scrub message ("other realtime drivers use
            // these; Gemini Live does not apply them") would be a lie about a plain config typo.
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a string'));
            expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Scrubbed non-Gemini config key'));
        } finally {
            warn.mockRestore();
        }
    });

    it('client-direct: the voice is token-LOCKED and carried to the browser (both halves, one mapping)', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams({ Config: { voice: 'Kore' } }));

        // speechConfig is a generation-level field, so it IS mask-safe — the mint locks it under
        // lockAdditionalFields: [], making the server's voice authoritative even if a client tampers.
        const locked = driver.MintParams!.config!.liveConnectConstraints!.config as LiveConnectConfig;
        expect(locked.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Kore');

        // ...and the browser applies the server-built config verbatim, so this one mapping serves the
        // client-direct topology too — no second translation site.
        const sc = cfg.SessionConfig as { config: LiveConnectConfig & Record<string, unknown> };
        expect(sc.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Kore');
        expect(sc.config.voice).toBeUndefined();
    });

    it('consumes voice AND disableAutoResponse together — the only two keys sharing that mechanism', async () => {
        const driver = new TestGeminiRealtime('k');
        await driver.StartSession(makeParams({ Config: { voice: 'Kore', disableAutoResponse: true } }));
        const config = driver.LastConnectArgs!.Config as LiveConnectConfig & Record<string, unknown>;
        // Both translated, neither forwarded raw. Each is covered alone elsewhere; this pins the pair,
        // since both are consumed pre-merge and a future reorder could break one without the other.
        expect(config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Kore');
        expect(config.realtimeInputConfig?.automaticActivityDetection?.disabled).toBe(true);
        expect(config.voice).toBeUndefined();
        expect(config.disableAutoResponse).toBeUndefined();
    });

    it('warns that multiSpeakerVoiceConfig is unsupported on Live at all, not merely bypassed here', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            // The SDK's tLiveSpeechConfig throws on this key UNCONDITIONALLY for live sessions, on
            // both topologies (connect, and the token mint via liveConnectConstraintsToMldev). So
            // forwarding it silently hands the caller a guaranteed-dead session with no hint why.
            await driver.StartSession(makeParams({
                Config: { speechConfig: { multiSpeakerVoiceConfig: { speakerVoiceConfigs: [] } } },
            }));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('multiSpeakerVoiceConfig'));
        } finally {
            warn.mockRestore();
        }
    });

    it('ignores a non-OBJECT speechConfig instead of spreading it into garbage', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            // `speechConfig` arrives from an open JSON bag through an `as Partial<LiveConnectConfig>`
            // cast, so its declared type is unenforced — the same cast that hid #3721. Spreading a
            // string yields {0:'K',1:'o',…} and puts that on the wire.
            await driver.StartSession(makeParams({ Config: { voice: 'Kore', speechConfig: 'Puck' } }));
            const speechConfig = driver.LastConnectArgs!.Config.speechConfig as Record<string, unknown>;
            expect(speechConfig['0']).toBeUndefined();
            expect(speechConfig.voiceConfig).toEqual({ prebuiltVoiceConfig: { voiceName: 'Kore' } });
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('speechConfig'));
        } finally {
            warn.mockRestore();
        }
    });
});

describe('C8: transcriptionLanguages → caption language hints', () => {
    it('hints both caption streams and consumes the neutral key without a scrub warning', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({ Config: { transcriptionLanguages: [' en-US ', ''] } }));
            const config = driver.LastConnectArgs!.Config as LiveConnectConfig & Record<string, unknown>;
            expect(config.inputAudioTranscription).toEqual({ languageCodes: ['en-US'] });
            expect(config.outputAudioTranscription).toEqual({ languageCodes: ['en-US'] });
            expect(config.transcriptionLanguages).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it('lets a provider-native transcription config in the bag win', async () => {
        const driver = new TestGeminiRealtime('k');
        await driver.StartSession(makeParams({
            Config: { transcriptionLanguages: ['en-US'], inputAudioTranscription: { languageCodes: ['fr-FR'] } },
        }));
        const config = driver.LastConnectArgs!.Config as LiveConnectConfig;
        expect(config.inputAudioTranscription).toEqual({ languageCodes: ['fr-FR'] });
        expect(config.outputAudioTranscription).toEqual({ languageCodes: ['en-US'] });
    });

    it('warns on a value with no codes and keeps auto-detection', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const driver = new TestGeminiRealtime('k');
            await driver.StartSession(makeParams({ Config: { transcriptionLanguages: 'en-US' } }));
            const config = driver.LastConnectArgs!.Config as LiveConnectConfig & Record<string, unknown>;
            expect(config.inputAudioTranscription).toEqual({});
            expect(config.outputAudioTranscription).toEqual({});
            expect(config.transcriptionLanguages).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('holds no language codes'));
        } finally {
            warn.mockRestore();
        }
    });

    it('keeps the hint out of the token lock (transcription keys 400 the mint) but in SessionConfig', async () => {
        const driver = new ClientDirectTestable('k');
        const cfg = await driver.CreateClientSession(makeParams({ Config: { transcriptionLanguages: ['en-US'] } }));
        const locked = driver.MintParams?.config?.liveConnectConstraints?.config as LiveConnectConfig;
        expect(locked.inputAudioTranscription).toBeUndefined();
        expect(locked.outputAudioTranscription).toBeUndefined();
        const sessionConfig = (cfg.SessionConfig as { config: LiveConnectConfig & Record<string, unknown> }).config;
        expect(sessionConfig.inputAudioTranscription).toEqual({ languageCodes: ['en-US'] });
    });
});

/**
 * From @google/genai 2.11, `live.connect` resolves only on the server's setupComplete frame and never
 * rejects when the socket closes first. These drive the REAL connect seam with a fake SDK client.
 */
describe('C9: connect fails fast when the socket closes during setup', () => {
    type FakeCallbacks = {
        onmessage: (m: LiveServerMessage) => void;
        onclose: (e: { code: number; reason: string }) => void;
        onerror: (e: { message: string }) => void;
    };
    const withClient = (connect: (p: { callbacks: FakeCallbacks }) => Promise<unknown>): GeminiRealtime =>
        Object.assign(new GeminiRealtime('k'), { geminiClient: { live: { connect } } });

    it('rejects with the close code and reason instead of hanging', async () => {
        const driver = withClient(({ callbacks }) => {
            setTimeout(() => callbacks.onclose({ code: 1008, reason: 'model not found' }));
            return new Promise(() => undefined); // what the SDK does: never settles
        });
        await expect(driver.StartSession(makeParams())).rejects.toThrow('closed during setup (code 1008: model not found)');
    });

    it('rejects on a websocket error before setup completes', async () => {
        const driver = withClient(({ callbacks }) => {
            setTimeout(() => callbacks.onerror({ message: 'boom' }));
            return new Promise(() => undefined);
        });
        await expect(driver.StartSession(makeParams())).rejects.toThrow('connection failed: boom');
    });

    it('a close after a successful connect reaches the session, not the connect', async () => {
        let callbacks: FakeCallbacks | null = null;
        const driver = withClient((p) => {
            callbacks = p.callbacks;
            ConfirmGeminiSetup({ OnMessage: p.callbacks.onmessage });
            return Promise.resolve(new FakeLiveSession());
        });
        const session = await driver.StartSession(makeParams());
        const errors: string[] = [];
        session.OnError((e) => errors.push(e.Message));
        callbacks!.onclose({ code: 1011, reason: 'server restart' });
        expect(errors.length).toBe(1);
    });
});

/* ------------------------------------------------------------------ */
/*  Per-model Live legality (plan §6 tasks C1-C4)                     */
/*                                                                    */
/*  Every rule here fails at SESSION MINT when broken — upstream of   */
/*  all UI code — so each is pinned per model rather than trusted.     */
/* ------------------------------------------------------------------ */
describe('per-model Live legality', () => {
    const connectConfig = (d: TestGeminiRealtime) => (d.LastConnectArgs?.Config ?? {}) as Record<string, unknown>;
    const realtimeInput = (d: TestGeminiRealtime) =>
        (connectConfig(d).realtimeInputConfig ?? {}) as Record<string, unknown>;
    const thinkingOf = (d: TestGeminiRealtime) => connectConfig(d).thinkingConfig as Record<string, unknown> | undefined;

    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    describe('C1 — affective dialogue is removed from the 3.8 API', () => {
        it('drops enableAffectiveDialog for gemini-3.8-live, with a warning', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(makeParams({ Model: 'gemini-3.8-live', Config: { enableAffectiveDialog: true } }));
            expect(connectConfig(d).enableAffectiveDialog).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('enableAffectiveDialog'));
        });

        it('keeps it for the 3.1 preview, where it is still valid', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({ Model: 'gemini-3.1-flash-live-preview', Config: { enableAffectiveDialog: true } })
            );
            expect(connectConfig(d).enableAffectiveDialog).toBe(true);
        });
    });

    describe('C2 — proactive audio is permanently on for 3.8', () => {
        it('drops proactivity.proactiveAudio:false rather than sending an error', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({ Model: 'gemini-3.8-live', Config: { proactivity: { proactiveAudio: false } } })
            );
            expect(connectConfig(d).proactivity).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('proactiveAudio'));
        });

        it('leaves proactiveAudio:true alone — only the illegal value is removed', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({ Model: 'gemini-3.8-live', Config: { proactivity: { proactiveAudio: true } } })
            );
            expect(connectConfig(d).proactivity).toEqual({ proactiveAudio: true });
        });
    });

    describe('full-duplex capability — what a room\'s floor gate keys on', () => {
        it('reports the 3.8 models as full-duplex (proactive audio is permanently on)', async () => {
            const session = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: 'gemini-3.8-live' }));
            expect(session.Capabilities?.FullDuplex).toBe(true);
        });

        it('reports the 3.1 preview as turn-based', async () => {
            const session = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: 'gemini-3.1-flash-live-preview' }));
            expect(session.Capabilities?.FullDuplex).toBe(false);
        });

        it('keeps Live 1 turn-based despite proactive audio and preserves Gemini 4 Live behavior', async () => {
            for (const model of ['gemini-live-1', 'gemini-4-live']) {
                const session = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: model }));
                expect(ResolveGeminiLiveProfile(model).ProactiveAudioAlwaysOn).toBe(true);
                expect(session.Capabilities?.FullDuplex).toBe(model === 'gemini-4-live');
                await session.Close();
            }
        });

        it('reports a 3.8 session in MEETING mode as turn-based: its activity detection is off, so the bridge drives turns', async () => {
            const session = await new TestGeminiRealtime('k').StartSession(
                makeParams({ Model: 'gemini-3.8-live', Config: { disableAutoResponse: true } })
            );
            expect(session.Capabilities?.FullDuplex).toBe(false);
        });
    });

    describe('C3 — thinking level per model', () => {
        it('omits thinkingConfig ENTIRELY for gemini-3.8-live, as its model page instructs', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({ Model: 'gemini-3.8-live', Config: { reasoning: { Remote: { Effort: 'high' } } } })
            );
            expect(thinkingOf(d)).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('does not accept'));
        });

        it('sends low/medium/high for Extended Thinking', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live-extended-thinking',
                    Config: { reasoning: { Remote: { Effort: 'medium' } } },
                })
            );
            expect(thinkingOf(d)?.thinkingLevel).toBe('MEDIUM');
        });

        it('refuses minimal on Extended Thinking without killing the session, falling back to default medium', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live-extended-thinking',
                    Config: { reasoning: { Remote: { Effort: 'minimal' } } },
                })
            );
            expect(thinkingOf(d)?.thinkingLevel).toBe('MEDIUM');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('accepts only'));
        });

        it('accepts minimal on the 3.1 preview, which allows it', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.1-flash-live-preview',
                    Config: { reasoning: { Remote: { Effort: 'minimal' } } },
                })
            );
            expect(thinkingOf(d)?.thinkingLevel).toBe('MINIMAL');
        });

        it('honours the flat legacy effortLevel bag key so existing configs keep working', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({ Model: 'gemini-3.8-live-extended-thinking', Config: { reasoningEffort: 'low' } })
            );
            expect(thinkingOf(d)?.thinkingLevel).toBe('LOW');
        });

        it('sets includeThoughts only when asked, and only where supported', async () => {
            const d1 = new TestGeminiRealtime('k');
            await d1.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live-extended-thinking',
                    Config: { reasoning: { IncludeThoughtSummaries: true } },
                })
            );
            expect(thinkingOf(d1)?.includeThoughts).toBe(true);

            const d2 = new TestGeminiRealtime('k');
            await d2.StartSession(
                makeParams({ Model: 'gemini-3.8-live', Config: { reasoning: { IncludeThoughtSummaries: true } } })
            );
            expect(thinkingOf(d2)).toBeUndefined();
        });

        it('defaults to medium thinkingLevel on Extended Thinking when none specified', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(makeParams({ Model: 'gemini-3.8-live-extended-thinking' }));
            expect(thinkingOf(d)?.thinkingLevel).toBe('MEDIUM');
        });
    });

    describe('C4 — turn coverage is stated, never inherited', () => {
        it('defaults to audio-only, so billed video frames are never inherited', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(makeParams({ Model: 'gemini-3.8-live' }));
            expect(realtimeInput(d).turnCoverage).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
        });

        it('includes all video only when the catalog explicitly asks', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live',
                    Config: { turnDetection: { Coverage: 'audioActivityAndAllVideo' } },
                })
            );
            expect(realtimeInput(d).turnCoverage).toBe('TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO');
        });

        it('states coverage even on the legacy model, so behaviour never depends on a provider default', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(makeParams({ Model: 'gemini-3.1-flash-live-preview' }));
            expect(realtimeInput(d).turnCoverage).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
        });

        it('preserves an existing automaticActivityDetection alongside coverage', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(makeParams({ Model: 'gemini-3.8-live', Config: { disableAutoResponse: true } }));
            const ri = realtimeInput(d);
            expect(ri.turnCoverage).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
            expect((ri.automaticActivityDetection as Record<string, unknown>)?.disabled).toBe(true);
        });
    });

    describe('C5 — refuse BLOCKING locally for Extended Thinking', () => {
        const testTools = [
            {
                Name: 'search_docs',
                Description: 'Search documentation',
                ParametersSchema: { type: 'object', properties: { query: { type: 'string' } } },
            },
        ];

        it('defaults tool declarations to behavior: NON_BLOCKING', () => {
            const decls = GeminiRealtime.MapToolsToFunctionDeclarations(testTools);
            expect(decls).toHaveLength(1);
            expect(decls[0].behavior).toBe('NON_BLOCKING');
        });

        it('permits BLOCKING on gemini-3.8-live where blocking is supported', () => {
            const decls = GeminiRealtime.MapToolsToFunctionDeclarations(testTools, 'gemini-3.8-live', 'BLOCKING');
            expect(decls).toHaveLength(1);
            expect(decls[0].behavior).toBe('BLOCKING');
        });

        it('permits BLOCKING on legacy 3.1 preview where blocking is supported', () => {
            const decls = GeminiRealtime.MapToolsToFunctionDeclarations(
                testTools,
                'gemini-3.1-flash-live-preview',
                'BLOCKING'
            );
            expect(decls).toHaveLength(1);
            expect(decls[0].behavior).toBe('BLOCKING');
        });

        it('forces NON_BLOCKING and warns when BLOCKING is requested on gemini-3.8-live-extended-thinking', () => {
            const decls = GeminiRealtime.MapToolsToFunctionDeclarations(
                testTools,
                'gemini-3.8-live-extended-thinking',
                'BLOCKING'
            );
            expect(decls).toHaveLength(1);
            expect(decls[0].behavior).toBe('NON_BLOCKING');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('blocking tool execution is not supported'));
        });

        it('refuses BLOCKING in StartSession for Extended Thinking when passed via Config bag', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live-extended-thinking',
                    Tools: testTools,
                    Config: { tooling: { Behavior: 'BLOCKING' } },
                })
            );
            const tools =
                (connectConfig(d).tools as Array<{
                    functionDeclarations?: Array<{ name: string; behavior?: string }>;
                }>) ?? [];
            expect(tools[0].functionDeclarations![0].behavior).toBe('NON_BLOCKING');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('blocking tool execution is not supported'));
        });

        it('cleanses any BLOCKING functionDeclaration in applyModelLegality for Extended Thinking', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live-extended-thinking',
                    Config: {
                        tools: [
                            {
                                functionDeclarations: [{ name: 'injected_tool', behavior: 'BLOCKING' }],
                            },
                        ],
                    },
                })
            );
            const tools =
                (connectConfig(d).tools as Array<{
                    functionDeclarations?: Array<{ name: string; behavior?: string }>;
                }>) ?? [];
            expect(tools[0].functionDeclarations![0].behavior).toBe('NON_BLOCKING');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('blocking tool execution is not supported'));
        });
    });

    describe('Phase D — D6 function scheduling gating and SessionConfig profile fields', () => {
        it('stamps idleSignal, supportsScheduling, supportsBlocking in SessionConfig for Extended Thinking', async () => {
            const driver = new ClientDirectTestable('k');
            const cfg = await driver.CreateClientSession(makeParams({ Model: 'gemini-3.8-live-extended-thinking' }));
            const sc = cfg.SessionConfig as Record<string, unknown>;
            expect(sc['idleSignal']).toBe('interactionStatus');
            expect(sc['supportsScheduling']).toBe(false);
            expect(sc['supportsBlocking']).toBe(false);
        });

        it('stamps idleSignal, supportsScheduling, supportsBlocking in SessionConfig for plain 3.8 Live', async () => {
            const driver = new ClientDirectTestable('k');
            const cfg = await driver.CreateClientSession(makeParams({ Model: 'gemini-3.8-live' }));
            const sc = cfg.SessionConfig as Record<string, unknown>;
            expect(sc['idleSignal']).toBe('turnComplete');
            expect(sc['supportsScheduling']).toBe(true);
            expect(sc['supportsBlocking']).toBe(true);
        });

        it('mints the inbound video stream count: one for the 3.8 video models, zero for a model without video', async () => {
            const driver = new ClientDirectTestable('k');
            for (const [model, expected] of [
                ['gemini-3.8-live', 1],
                ['gemini-3.8-live-extended-thinking', 1],
                ['gemini-3.1-flash-live-preview', 0],
                ['some-unknown-live-model', 0],
            ] as const) {
                const cfg = await driver.CreateClientSession(makeParams({ Model: model }));
                const sc = cfg.SessionConfig as Record<string, unknown>;
                expect(sc['maxInboundVideoStreams'], model).toBe(expected);
            }
        });

        it('reports MaxInboundVideoStreams in the session capabilities, consistent with the inbound video track', async () => {
            const d = new TestGeminiRealtime('k');
            const video = await d.StartSession(makeParams({ Model: 'gemini-3.8-live' }));
            expect(video.Capabilities?.MaxInboundVideoStreams).toBe(1);
            expect(video.Capabilities?.SupportedInboundTracks?.some((t) => t.Modality === 'video')).toBe(true);
            const audioOnly = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: 'gemini-3.1-flash-live-preview' }));
            expect(audioOnly.Capabilities?.MaxInboundVideoStreams).toBe(0);
        });

        it("declares the inbound video track's rate from the model's profile, not a literal", async () => {
            const profile = ResolveGeminiLiveProfile('gemini-3.8-live');
            const declared = profile.MaxInboundVideoRate;
            profile.MaxInboundVideoRate = 2;
            try {
                const session = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: 'gemini-3.8-live' }));
                const track = session.Capabilities?.SupportedInboundTracks?.find((t) => t.Modality === 'video');
                expect(track?.Rate).toBe(2);
            } finally {
                profile.MaxInboundVideoRate = declared;
            }
        });

        it('attaches scheduling on SendToolResult when model supports scheduling (gemini-3.8-live)', async () => {
            const d = new TestGeminiRealtime('k');
            const session = await d.StartSession(makeParams({ Model: 'gemini-3.8-live' }));
            // Simulate incoming tool call to cache the name
            d.Fake.Emit({
                toolCall: { functionCalls: [{ id: 'call-1', name: 'lookup', args: {} }] },
            } as LiveServerMessage);

            await session.SendToolResult('call-1', JSON.stringify({ result: 'data', scheduling: 'WHEN_IDLE' }));
            expect(d.Fake.ToolResponses).toHaveLength(1);
            const resp = d.Fake.ToolResponses[0].functionResponses;
            const item = Array.isArray(resp) ? resp[0] : resp;
            expect(item.scheduling).toBe('WHEN_IDLE');
        });

        it('drops scheduling with a warning when model does NOT support scheduling (Extended Thinking)', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const d = new TestGeminiRealtime('k');
                const session = await d.StartSession(makeParams({ Model: 'gemini-3.8-live-extended-thinking' }));
                d.Fake.Emit({
                    toolCall: { functionCalls: [{ id: 'call-1', name: 'lookup', args: {} }] },
                } as LiveServerMessage);

                await session.SendToolResult('call-1', JSON.stringify({ result: 'data', scheduling: 'SILENT' }));
                expect(d.Fake.ToolResponses).toHaveLength(1);
                const resp = d.Fake.ToolResponses[0].functionResponses;
                const item = Array.isArray(resp) ? resp[0] : resp;
                expect(item.scheduling).toBeUndefined();
                expect(warn).toHaveBeenCalledWith(expect.stringContaining('not supported by this session'));
                expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('only supported on gemini-3.8-live'));
            } finally {
                warn.mockRestore();
            }
        });

        it('supports __mj_scheduling, accepts INTERRUPTED, and strips scheduling keys from payload', async () => {
            const d = new TestGeminiRealtime('k');
            const session = await d.StartSession(makeParams({ Model: 'gemini-3.8-live' }));
            d.Fake.Emit({
                toolCall: { functionCalls: [{ id: 'call-2', name: 'lookup', args: {} }] },
            } as LiveServerMessage);

            await session.SendToolResult('call-2', JSON.stringify({ result: 'ok', __mj_scheduling: 'INTERRUPTED' }));
            expect(d.Fake.ToolResponses).toHaveLength(1);
            const resp = d.Fake.ToolResponses[0].functionResponses;
            const item = Array.isArray(resp) ? resp[0] : resp;
            expect(item.scheduling).toBe('INTERRUPT');
            const payload = item.response as Record<string, unknown>;
            expect(payload['result']).toBe('ok');
            expect(payload['__mj_scheduling']).toBeUndefined();
            expect(payload['scheduling']).toBeUndefined();
        });

        it('warns on unrecognized scheduling value', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const parsed: Record<string, unknown> = { key: 'val', scheduling: 'INVALID_SCHED' };
                const res = GeminiRealtime.ExtractAndResolveScheduling(parsed, true, 'testTool');
                expect(res).toBeUndefined();
                expect(parsed['key']).toBe('val');
                expect(parsed['scheduling']).toBeUndefined();
                expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unrecognized function scheduling value "INVALID_SCHED"'));
            } finally {
                warn.mockRestore();
            }
        });

        it('states behavior on bag tools without behavior (C5a) and warns on unrecognized behavior (C5b)', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const d = new TestGeminiRealtime('k');
                await d.StartSession(
                    makeParams({
                        Model: 'gemini-3.8-live',
                        Config: {
                            tools: [
                                {
                                    functionDeclarations: [
                                        { name: 'bare_tool' },
                                        { name: 'typo_tool', behavior: 'BLOKING' as Behavior },
                                    ],
                                },
                            ],
                        },
                    })
                );
                const tools = (connectConfig(d).tools as Array<{
                    functionDeclarations?: Array<{ name: string; behavior?: string }>;
                }>) ?? [];
                const decls = tools[0].functionDeclarations!;
                expect(decls[0].name).toBe('bare_tool');
                expect(decls[0].behavior).toBe('NON_BLOCKING');
                expect(decls[1].name).toBe('typo_tool');
                expect(decls[1].behavior).toBe('NON_BLOCKING');
                expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unrecognized behavior value "BLOKING"'));
            } finally {
                warn.mockRestore();
            }
        });

        it('scrubs tooling, toolBehavior, and functionCallingBehavior from vendor config bag (C5c)', async () => {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(
                makeParams({
                    Model: 'gemini-3.8-live',
                    Config: {
                        tooling: { Behavior: 'NON_BLOCKING' },
                        toolBehavior: 'BLOCKING',
                        functionCallingBehavior: 'BLOCKING',
                    },
                })
            );
            const cfg = connectConfig(d) as Record<string, unknown>;
            expect(cfg['tooling']).toBeUndefined();
            expect(cfg['toolBehavior']).toBeUndefined();
            expect(cfg['functionCallingBehavior']).toBeUndefined();
        });
    });

    it('an unknown Live model still mints a working session rather than failing', async () => {
        const d = new TestGeminiRealtime('k');
        await d.StartSession(makeParams({ Model: 'gemini-9.9-live-future' }));
        expect(realtimeInput(d).turnCoverage).toBe('TURN_INCLUDES_ONLY_ACTIVITY');
        expect(thinkingOf(d)).toBeUndefined();
    });
});

/** The base driver as if it served Gemini Enterprise, for the avatar rule (the real Enterprise driver arrives later). */
class EnterpriseClientDirect extends ClientDirectTestable {
    protected override get Endpoint(): 'enterprise' {
        return 'enterprise';
    }
}

/** A bridged (server-side) session driver on Gemini Enterprise. */
class EnterpriseBridged extends TestGeminiRealtime {
    protected override get Endpoint(): 'enterprise' {
        return 'enterprise';
    }
}

const BEN: RealtimeSessionParams['Avatar'] = { AvatarID: 'Ben', PersonaName: 'Ben', Source: 'persona' };

/** The connect config a client-direct mint carried, and the warnings it logged. */
async function mintWithWarnings(
    driver: ClientDirectTestable,
    params: RealtimeSessionParams,
): Promise<{ sc: Record<string, unknown>; config: Record<string, unknown>; warnings: string[]; minted: ClientRealtimeSessionConfig }> {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
        const cfg = await driver.CreateClientSession(params);
        const sc = cfg.SessionConfig as Record<string, unknown>;
        return { sc, config: sc['config'] as Record<string, unknown>, warnings: warn.mock.calls.map((c) => String(c[0])), minted: cfg };
    } finally {
        warn.mockRestore();
    }
}

/** The connect config a bridged (server-side) session opened with, and the warnings it logged. */
async function startWithWarnings(driver: TestGeminiRealtime, params: RealtimeSessionParams): Promise<{ config: Record<string, unknown>; warnings: string[] }> {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
        await driver.StartSession(params);
        return { config: (driver.LastConnectArgs?.Config ?? {}) as Record<string, unknown>, warnings: warn.mock.calls.map((c) => String(c[0])) };
    } finally {
        warn.mockRestore();
    }
}

describe('C4 on each endpoint: a session sends only a turn coverage its endpoint accepts', () => {
    const ALL_VIDEO = 'TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO';
    const ONLY_ACTIVITY = 'TURN_INCLUDES_ONLY_ACTIVITY';
    const ENTERPRISE_LINE =
        '[GeminiRealtime] Turn coverage "audioActivityAndAllVideo" is not one Gemini Enterprise accepts for gemini-3.8-live ' +
        '(it accepts audioActivityOnly); sent "audioActivityOnly" (TURN_INCLUDES_ONLY_ACTIVITY) instead.';

    /** Session params whose catalog coverage (the bag's `turnDetection.Coverage`) is `coverage`. */
    const asks = (coverage: string, extra: Record<string, JSONValue> = {}): RealtimeSessionParams =>
        makeParams({ Model: 'gemini-3.8-live', Config: { turnDetection: { Coverage: coverage }, ...extra } });
    const coverageOf = (config: Record<string, unknown>): unknown => (config['realtimeInputConfig'] as Record<string, unknown> | undefined)?.['turnCoverage'];
    const coverageLines = (warnings: string[]): string[] => warnings.filter((line) => line.includes('Turn coverage'));

    it('a bridged Gemini Enterprise session that asks for all video sends only activity, and one line names both', async () => {
        const { config, warnings } = await startWithWarnings(new EnterpriseBridged('k'), asks('audioActivityAndAllVideo'));
        expect(coverageOf(config)).toBe(ONLY_ACTIVITY);
        expect(coverageLines(warnings)).toEqual([ENTERPRISE_LINE]);
    });

    it('a Gemini Enterprise mint does the same', async () => {
        const { config, warnings } = await mintWithWarnings(new EnterpriseClientDirect('k'), asks('audioActivityAndAllVideo'));
        expect(coverageOf(config)).toBe(ONLY_ACTIVITY);
        expect(coverageLines(warnings)).toEqual([ENTERPRISE_LINE]);
    });

    it('never puts TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO in a Gemini Enterprise config, however it is asked for', async () => {
        const requests: Array<[string, RealtimeSessionParams]> = [
            ['the catalog coverage, padded', asks(' audioActivityAndAllVideo ')],
            ['a raw realtimeInputConfig in the bag', makeParams({ Model: 'gemini-3.8-live', Config: { realtimeInputConfig: { turnCoverage: ALL_VIDEO } } })],
            ['both, in a meeting', asks('audioActivityAndAllVideo', { realtimeInputConfig: { turnCoverage: ALL_VIDEO }, disableAutoResponse: true })],
            ['Extended Thinking', { ...asks('audioActivityAndAllVideo'), Model: 'gemini-3.8-live-extended-thinking' }],
            ['an unknown model', { ...asks('audioActivityAndAllVideo'), Model: 'gemini-9.9-live-future' }],
            ['an avatar published into a room', { ...asks('audioActivityAndAllVideo'), Avatar: { AvatarID: 'Ben', PersonaName: 'Ben', Delivery: 'room' } }],
        ];
        for (const [label, params] of requests) {
            const bridged = await startWithWarnings(new EnterpriseBridged('k'), params);
            const minted = await mintWithWarnings(new EnterpriseClientDirect('k'), params);
            for (const [path, config] of [['bridged', bridged.config], ['minted', minted.config]] as const) {
                expect(coverageOf(config), `${label}, ${path}`).toBe(ONLY_ACTIVITY);
                expect(JSON.stringify(config), `${label}, ${path}`).not.toContain(ALL_VIDEO);
            }
        }
    });

    it('the Developer API still sends TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO when the catalog asks, bridged and minted, with no line', async () => {
        const bridged = await startWithWarnings(new TestGeminiRealtime('k'), asks('audioActivityAndAllVideo'));
        const minted = await mintWithWarnings(new ClientDirectTestable('k'), asks('audioActivityAndAllVideo'));
        expect(coverageOf(bridged.config)).toBe(ALL_VIDEO);
        expect(coverageOf(minted.config)).toBe(ALL_VIDEO);
        expect(coverageLines([...bridged.warnings, ...minted.warnings])).toEqual([]);
    });

    it('logs nothing on either endpoint when the session asks for nothing or for audioActivityOnly', async () => {
        for (const driver of [new TestGeminiRealtime('k'), new EnterpriseBridged('k')]) {
            for (const params of [makeParams({ Model: 'gemini-3.8-live' }), asks('audioActivityOnly')]) {
                const { config, warnings } = await startWithWarnings(driver, params);
                expect(coverageOf(config)).toBe(ONLY_ACTIVITY);
                expect(coverageLines(warnings)).toEqual([]);
            }
        }
    });

    it('sends only activity for a value that is not a coverage, on the Developer API too, and names it', async () => {
        const { config, warnings } = await startWithWarnings(new TestGeminiRealtime('k'), asks('allInput'));
        expect(coverageOf(config)).toBe(ONLY_ACTIVITY);
        expect(coverageLines(warnings)).toEqual([
            '[GeminiRealtime] Turn coverage "allInput" is not one the Gemini Developer API accepts for gemini-3.8-live ' +
                '(it accepts audioActivityOnly, audioActivityAndAllVideo); sent "audioActivityOnly" (TURN_INCLUDES_ONLY_ACTIVITY) instead.',
        ]);
    });

    it('quotes the configured value as JSON, so a quote or a line break in it cannot split the log line', async () => {
        const { warnings } = await startWithWarnings(new EnterpriseBridged('k'), asks('all"video\nnext'));
        const [line] = coverageLines(warnings);
        expect(line).toContain('Turn coverage "all\\"video\\nnext" is not one Gemini Enterprise accepts');
        expect(line).not.toContain('\n');
    });
});

describe('live avatars: the driver asks for one only where the endpoint renders it', () => {
    it('stays audio-only on the Developer API, logging why, with no avatar block in the mint', async () => {
        const { sc, config, warnings } = await mintWithWarnings(new ClientDirectTestable('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        expect(config['responseModalities']).toEqual(['AUDIO']);
        expect(config['avatarConfig']).toBeUndefined();
        expect(sc['avatar']).toBeUndefined();
        expect(warnings.filter((w) => w.includes('Reason: endpoint'))).toHaveLength(1);
        expect(warnings.find((w) => w.includes('Reason: endpoint'))).toContain('Avatar "Ben" (persona Ben) not used: gemini-3.8-live on the Gemini Developer API renders no avatar');
    });

    it('names Gemini Enterprise in that line for a model that renders no avatar there', async () => {
        const { warnings } = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live-extended-thinking', Avatar: BEN }));
        expect(warnings.find((w) => w.includes('Reason: endpoint'))).toContain('not used: gemini-3.8-live-extended-thinking on Gemini Enterprise renders no avatar');
    });

    it('asks for video and the avatar at 2 Mbps on Enterprise 3.8 Live, and mints the avatar block', async () => {
        const { sc, config, warnings } = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        expect(config['responseModalities']).toEqual(['VIDEO']);
        expect(config['avatarConfig']).toEqual({ avatarName: 'Ben', videoBitrateBps: 2_000_000 });
        expect(sc['avatar']).toEqual({ output: true, encoding: 'video/mp4; codecs="avc1.42c01f, mp4a.40.2"', audioMuxed: true });
        expect(warnings.filter((w) => w.includes('Avatar "Ben"'))).toEqual([]);
    });

    it('asks for the bitrate MJ_GEMINI_AVATAR_VIDEO_BITRATE_BPS names, leaves the field out for 0, and uses 2 Mbps for a bad value', async () => {
        const key = 'MJ_GEMINI_AVATAR_VIDEO_BITRATE_BPS';
        const saved = process.env[key];
        const avatarFor = async (value: string): Promise<unknown> => {
            process.env[key] = value;
            return (await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }))).config['avatarConfig'];
        };
        try {
            expect(await avatarFor('750000')).toEqual({ avatarName: 'Ben', videoBitrateBps: 750_000 });
            expect(await avatarFor('0')).toEqual({ avatarName: 'Ben' });
            expect(await avatarFor('two million')).toEqual({ avatarName: 'Ben', videoBitrateBps: 2_000_000 });
        } finally {
            if (saved === undefined) delete process.env[key];
            else process.env[key] = saved;
        }
    });

    it('never puts the avatar into the token lock', async () => {
        const driver = new EnterpriseClientDirect('k');
        await mintWithWarnings(driver, makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        const constraints = driver.MintParams?.config?.liveConnectConstraints?.config as Record<string, unknown> | undefined;
        expect(constraints?.['avatarConfig']).toBeUndefined();
    });

    it('stays audio-only for a custom avatar, an empty avatar id, or a model without avatars, with the reason', async () => {
        const custom = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: { AvatarID: 'Mine', Kind: 'custom' } }));
        expect(custom.config['avatarConfig']).toBeUndefined();
        expect(custom.warnings.some((w) => w.includes('Reason: custom-disabled'))).toBe(true);

        const blank = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: { AvatarID: '  ' } }));
        expect(blank.config['responseModalities']).toEqual(['AUDIO']);
        expect(blank.warnings.some((w) => w.includes('Reason: unknown-avatar'))).toBe(true);

        const et = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live-extended-thinking', Avatar: BEN }));
        expect(et.config['avatarConfig']).toBeUndefined();
        expect(et.sc['avatar']).toBeUndefined();
        expect(et.warnings.some((w) => w.includes('Reason: endpoint'))).toBe(true);
    });

    it('a server-side (bridged) session never asks for video, even on Enterprise', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const d = new EnterpriseBridged('k');
            await d.StartSession(makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
            const config = d.LastConnectArgs!.Config as Record<string, unknown>;
            expect(config['responseModalities']).toEqual(['AUDIO']);
            expect(config['avatarConfig']).toBeUndefined();
            expect(warn.mock.calls.map((c) => String(c[0])).filter((w) => w.includes('Reason: bridged'))).toHaveLength(1);
        } finally {
            warn.mockRestore();
        }
    });

    it('removes video output and an avatarConfig that arrive through the config bag', async () => {
        const { config, warnings } = await mintWithWarnings(
            new EnterpriseClientDirect('k'),
            makeParams({ Model: 'gemini-3.8-live', Config: { responseModalities: ['VIDEO'], avatarConfig: { avatarName: 'Ben' } } }),
        );
        expect(config['responseModalities']).toEqual(['AUDIO']);
        expect(config['avatarConfig']).toBeUndefined();
        expect(warnings.some((w) => w.includes('Dropped `avatarConfig`'))).toBe(true);
        expect(warnings.some((w) => w.includes('Dropped the VIDEO response modality'))).toBe(true);
    });

    it('changes nothing for a session without an avatar request', async () => {
        const { sc, config, warnings } = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live' }));
        expect(config['responseModalities']).toEqual(['AUDIO']);
        expect(sc['avatar']).toBeUndefined();
        expect(warnings.filter((w) => /avatar|VIDEO/i.test(w))).toEqual([]);
    });
});

/** Exposes the protected pact builder on the Enterprise endpoint, as a relay-backed driver uses it. */
class PactProbe extends EnterpriseClientDirect {
    public Pact(model: string, config: LiveConnectConfig, browserConfig?: LiveConnectConfig): Record<string, unknown> {
        return this.SessionPactFor(model, config, browserConfig) as Record<string, unknown>;
    }
    public Config(params: RealtimeSessionParams): LiveConnectConfig {
        return this.BuildConnectConfig(params);
    }
}

describe('SessionPactFor: the pact a client-direct mint returns', () => {
    it('is what CreateClientSession mints: the full config by default, with the model facts (plus the token uses)', async () => {
        const driver = new PactProbe('k');
        const params = makeParams({ Model: 'gemini-3.8-live', Avatar: BEN });
        const { tokenUses, ...minted } = (await driver.CreateClientSession(params)).SessionConfig as Record<string, unknown>;
        expect(typeof tokenUses).toBe('number');
        expect(driver.Pact('gemini-3.8-live', driver.Config(params))).toEqual(minted);
    });

    it("carries a smaller browser config when given one; the avatar block and the model facts still follow the session's config", () => {
        const driver = new PactProbe('k');
        const config = driver.Config(makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        const pact = driver.Pact('gemini-3.8-live', config, { responseModalities: config.responseModalities });
        expect(pact['config']).toEqual({ responseModalities: ['VIDEO'] });
        expect(pact['avatar']).toEqual({ output: true, encoding: 'video/mp4; codecs="avc1.42c01f, mp4a.40.2"', audioMuxed: true });
        expect(pact).toMatchObject({ model: 'gemini-3.8-live', idleSignal: 'turnComplete', supportsInboundVideo: true });
        expect(JSON.stringify(pact)).not.toContain('You are a helpful voice assistant.');
    });

    it('is plain JSON that shares nothing with the config', () => {
        const driver = new PactProbe('k');
        const config = driver.Config(makeParams({ Model: 'gemini-3.8-live' }));
        const pact = driver.Pact('gemini-3.8-live', config);
        (pact['config'] as Record<string, unknown>)['responseModalities'] = ['TEXT'];
        expect(config.responseModalities).toEqual(['AUDIO']);
    });
});

describe("live avatars: the mint says whether the avatar shows, and why not", () => {
    it('on the Developer API: asked for, not granted, the endpoint renders none', async () => {
        const { minted } = await mintWithWarnings(new ClientDirectTestable('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        expect(minted.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'endpoint' });
    });

    it('on Enterprise 3.8 Live: granted', async () => {
        const { minted } = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        expect(minted.AvatarStatus).toEqual({ Requested: true, Granted: true });
    });

    it('a custom avatar, an empty id and a model without avatars each carry their reason', async () => {
        const custom = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: { AvatarID: 'Mine', Kind: 'custom' } }));
        expect(custom.minted.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'custom-disabled' });
        const blank = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: { AvatarID: '  ' } }));
        expect(blank.minted.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'unknown-avatar' });
        const et = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live-extended-thinking', Avatar: BEN }));
        expect(et.minted.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'endpoint' });
    });

    it('says nothing when the session asked for no avatar, even when the config bag asks for video', async () => {
        const plain = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live' }));
        expect('AvatarStatus' in plain.minted).toBe(false);
        const bag = await mintWithWarnings(
            new EnterpriseClientDirect('k'),
            makeParams({ Model: 'gemini-3.8-live', Config: { responseModalities: ['VIDEO'], avatarConfig: { avatarName: 'Ben' } } }),
        );
        expect('AvatarStatus' in bag.minted).toBe(false);
    });

    it('keeps the status out of the driver pact', async () => {
        const { sc, config } = await mintWithWarnings(new EnterpriseClientDirect('k'), makeParams({ Model: 'gemini-3.8-live', Avatar: BEN }));
        for (const key of ['AvatarStatus', 'avatarStatus', 'Requested', 'Granted', 'Reason']) {
            expect(sc[key], key).toBeUndefined();
            expect(config[key], key).toBeUndefined();
        }
    });

    it('renders avatars only for 3.8 Live on Enterprise', () => {
        const enterprise = new EnterpriseClientDirect('k');
        const developer = new ClientDirectTestable('k');
        expect(enterprise.SupportsAvatarOutput('gemini-3.8-live')).toBe(true);
        expect(enterprise.SupportsAvatarOutput('gemini-3.8-live-extended-thinking')).toBe(false);
        expect(enterprise.SupportsAvatarOutput('gemini-3.1-flash-live-preview')).toBe(false);
        expect(developer.SupportsAvatarOutput('gemini-3.8-live')).toBe(false);
        expect(developer.SupportsAvatarOutput('gemini-3.1-flash-live-preview')).toBe(false);
    });
});

/* ------------------------------------------------------------------ */
/*  Gemini 4 Live: legality that depends on the thinking level         */
/*                                                                    */
/*  Probed live 2026-12-02: BLOCKING + thinkingLevel HIGH closes the   */
/*  setup with 1007; above minimal the server marks idle with          */
/*  interactionStatus, and its first turnComplete is not idle.         */
/* ------------------------------------------------------------------ */
describe('Gemini 4 Live: the session follows its thinking level', () => {
    const lookup = { Name: 'lookup', Description: 'Look something up', ParametersSchema: { type: 'object' } };
    const behaviorsOf = (config: LiveConnectConfig): unknown[] =>
        (config.tools ?? []).flatMap((group) => ('functionDeclarations' in group ? (group.functionDeclarations ?? []).map((fn) => fn.behavior) : []));

    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('sends the configured thinking level, forces NON_BLOCKING above minimal, and mints interactionStatus', () => {
        const driver = new PactProbe('k');
        const config = driver.Config(makeParams({ Model: 'gemini-4-live', Tools: [lookup], Config: { reasoning: { Level: 'high' }, toolBehavior: 'BLOCKING' } }));
        expect(config.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' });
        expect(behaviorsOf(config)).toEqual(['NON_BLOCKING']);
        expect(driver.Pact('gemini-4-live', config)).toMatchObject({ idleSignal: 'interactionStatus', supportsBlocking: false, supportsScheduling: false });
    });

    it('at the default thinking level keeps BLOCKING and turnComplete, as 3.8 Live did', () => {
        const driver = new PactProbe('k');
        const config = driver.Config(makeParams({ Model: 'gemini-4-live', Tools: [lookup], Config: { toolBehavior: 'BLOCKING' } }));
        expect(config.thinkingConfig).toBeUndefined();
        expect(behaviorsOf(config)).toEqual(['BLOCKING']);
        expect(driver.Pact('gemini-4-live', config)).toMatchObject({
            idleSignal: 'turnComplete',
            supportsBlocking: true,
            toolsNonBlocking: false,
            supportsInboundVideo: true,
        });
    });

    it('emits toolsNonBlocking: true on gemini-live-1 when tools carry Behavior.NON_BLOCKING by default', () => {
        const driver = new PactProbe('k');
        const config = driver.Config(makeParams({ Model: 'gemini-live-1', Tools: [lookup] }));
        expect(behaviorsOf(config)).toEqual(['NON_BLOCKING']);
        expect(driver.Pact('gemini-live-1', config)).toMatchObject({
            idleSignal: 'turnComplete',
            supportsBlocking: true,
            supportsScheduling: true,
            toolsNonBlocking: true,
        });
        const noToolsConfig = driver.Config(makeParams({ Model: 'gemini-live-1', Tools: [] }));
        expect(driver.Pact('gemini-live-1', noToolsConfig)['toolsNonBlocking']).toBeUndefined();
    });

    it('a server-bridged session reports asynchronous reasoning when it thinks above minimal', async () => {
        const deep = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: 'gemini-4-live', Config: { reasoning: { Level: 'low' } } }));
        const shallow = await new TestGeminiRealtime('k').StartSession(makeParams({ Model: 'gemini-4-live' }));
        expect(deep.Capabilities?.SupportsAsynchronousReasoning).toBe(true);
        expect(shallow.Capabilities?.SupportsAsynchronousReasoning).toBe(false);
    });
});

describe('Gemini Live 1 transcript boundaries', () => {
    async function listen(model = 'gemini-live-1') {
        const driver = new TestGeminiRealtime('k');
        const session = await driver.StartSession(makeParams({ Model: model, Config: { reasoning: { Level: 'low' } } }));
        const events: RealtimeTranscript[] = [];
        session.OnTranscript((event) => events.push(event));
        return { session, emit: driver.Fake.Emit, events, finals: () => events.filter((event) => event.IsFinal) };
    }

    it('finalizes both speakers once when a tool call and speech boundaries arrive without finished flags', async () => {
        const { session, emit, finals } = await listen();
        emit({ serverContent: { inputTranscription: { text: 'Weather in' } } } as LiveServerMessage);
        emit({ serverContent: { inputTranscription: { text: ' Seattle?' } } } as LiveServerMessage);
        emit({ toolCall: { functionCalls: [{ id: 'c1', name: 'get_weather', args: {} }] } } as LiveServerMessage);
        expect(finals()).toEqual([{ Role: 'user', Text: 'Weather in Seattle?', IsFinal: true }]);
        await session.SendToolResult('c1', '{"weather":"sunny"}');
        emit({ serverContent: { outputTranscription: { text: 'It is' } } } as LiveServerMessage);
        emit({ serverContent: { outputTranscription: { text: ' sunny.' } } } as LiveServerMessage);
        emit({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } } as LiveServerMessage);
        expect(finals()[1]).toEqual({ Role: 'assistant', Text: 'It is sunny.', IsFinal: true });
        emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } } as LiveServerMessage);
        await session.Close();
        expect(finals()).toHaveLength(2);
    });

    it('preserves deltas and emits complete finals once with explicit finishes, interruption and close', async () => {
        const { session, emit, events, finals } = await listen();
        emit({ serverContent: { inputTranscription: { text: 'Hi' } } } as LiveServerMessage);
        emit({ serverContent: { inputTranscription: { text: 'Hi there', finished: true } } } as LiveServerMessage);
        emit({ serverContent: { outputTranscription: { text: 'Hello' } } } as LiveServerMessage);
        emit({ serverContent: { outputTranscription: { text: '!', finished: true } } } as LiveServerMessage);
        emit({ serverContent: { outputTranscription: { finished: true }, interrupted: true } } as LiveServerMessage);
        emit({ serverContent: { inputTranscription: { text: 'Goodbye' } } } as LiveServerMessage);
        await session.Close();
        expect(events[0]).toEqual({ Role: 'user', Text: 'Hi', IsFinal: false });
        expect(finals()).toEqual([
            { Role: 'user', Text: 'Hi there', IsFinal: true },
            { Role: 'assistant', Text: 'Hello!', IsFinal: true },
            { Role: 'user', Text: 'Goodbye', IsFinal: true },
        ]);
    });

    it('keeps legacy Bidi sessions on provider-supplied transcript finishes', async () => {
        const { session, emit, finals } = await listen('gemini-4-live');
        emit({ serverContent: { inputTranscription: { text: 'Hello' } } } as LiveServerMessage);
        emit({ serverContent: { outputTranscription: { text: 'Hi!' } } } as LiveServerMessage);
        emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } } as LiveServerMessage);
        await session.Close();
        expect(finals()).toEqual([]);
    });
});

describe('keys no current Live model accepts never reach Google', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('drops enableAffectiveDialog for a model the profile table does not know', async () => {
        const d = new TestGeminiRealtime('k');
        await d.StartSession(makeParams({ Model: 'gemini-9-live', Config: { enableAffectiveDialog: true } }));
        expect((d.LastConnectArgs?.Config as LiveConnectConfig).enableAffectiveDialog).toBeUndefined();
    });

    it('drops proactiveAudio:false on every model: a no-op where proactive audio is opt-in, a 1007 where it is always on', async () => {
        for (const model of ['gemini-3.1-flash-live-preview', 'gemini-9-live']) {
            const d = new TestGeminiRealtime('k');
            await d.StartSession(makeParams({ Model: model, Config: { proactivity: { proactiveAudio: false } } }));
            expect((d.LastConnectArgs?.Config as LiveConnectConfig).proactivity).toBeUndefined();
        }
    });
});

/* ------------------------------------------------------------------ */
/*  Review of PR #7155: the server-bridged session's idle signal,      */
/*  tool mapping at a thinking level, and kept proactivity keys.       */
/* ------------------------------------------------------------------ */
describe('a server-bridged session ends a turn on the idle signal its thinking level uses', () => {
    const audio = { serverContent: { modelTurn: { role: 'model', parts: [{ inlineData: { data: Buffer.from(new Uint8Array([1])).toString('base64'), mimeType: 'audio/pcm;rate=24000' } }] } } } as LiveServerMessage;
    const turnComplete = (interactionStatus?: 'IN_PROGRESS' | 'IDLE'): LiveServerMessage =>
        ({ serverContent: { turnComplete: true, ...(interactionStatus ? { interactionStatus } : {}) } }) as LiveServerMessage;

    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('holds the turn at turnComplete + IN_PROGRESS and ends it at IDLE (deep thinking)', async () => {
        const d = new TestGeminiRealtime('k');
        const session = await d.StartSession(makeParams({ Model: 'gemini-4-live', Config: { reasoning: { Level: 'high' } } }));
        d.Fake.Emit(audio);
        session.SendContextNote?.('note while the model works');

        d.Fake.Emit(turnComplete('IN_PROGRESS'));
        expect(d.Fake.ClientContents).toHaveLength(0); // Google is still working: a send now would interrupt it

        d.Fake.Emit(turnComplete('IDLE'));
        expect(d.Fake.ClientContents).toHaveLength(1);
    });

    it('also ends a held turn when IDLE comes without turnComplete', async () => {
        const d = new TestGeminiRealtime('k');
        const session = await d.StartSession(makeParams({ Model: 'gemini-4-live', Config: { reasoning: { Level: 'low' } } }));
        d.Fake.Emit(audio);
        session.SendContextNote?.('note');
        d.Fake.Emit(turnComplete('IN_PROGRESS'));
        d.Fake.Emit({ serverContent: { interactionStatus: 'IDLE' } } as LiveServerMessage);
        expect(d.Fake.ClientContents).toHaveLength(1);
    });

    it('releases a held turn after the backstop when IDLE never comes', async () => {
        vi.useFakeTimers();
        try {
            const d = new TestGeminiRealtime('k');
            const session = await d.StartSession(makeParams({ Model: 'gemini-4-live', Config: { reasoning: { Level: 'high' } } }));
            d.Fake.Emit(audio);
            session.SendContextNote?.('note');
            d.Fake.Emit(turnComplete('IN_PROGRESS'));
            vi.advanceTimersByTime(GEMINI_INTERACTION_IDLE_BACKSTOP_MS - 1);
            expect(d.Fake.ClientContents).toHaveLength(0);
            vi.advanceTimersByTime(1);
            expect(d.Fake.ClientContents).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a tool call on a held turn restarts the wait for IDLE', async () => {
        vi.useFakeTimers();
        try {
            const d = new TestGeminiRealtime('k');
            const session = await d.StartSession(makeParams({ Model: 'gemini-4-live', Config: { reasoning: { Level: 'high' } } }));
            d.Fake.Emit(audio);
            session.SendContextNote?.('note');
            d.Fake.Emit(turnComplete('IN_PROGRESS'));
            vi.advanceTimersByTime(GEMINI_INTERACTION_IDLE_BACKSTOP_MS - 1000);
            d.Fake.Emit({ toolCall: { functionCalls: [{ id: 'c1', name: 'lookup', args: {} }] } } as LiveServerMessage);
            vi.advanceTimersByTime(GEMINI_INTERACTION_IDLE_BACKSTOP_MS - 1000);
            expect(d.Fake.ClientContents).toHaveLength(0); // the model is still working: the tool call says so
        } finally {
            vi.useRealTimers();
        }
    });

    it('at minimal thinking still ends the turn at turnComplete', async () => {
        const d = new TestGeminiRealtime('k');
        const session = await d.StartSession(makeParams({ Model: 'gemini-4-live' }));
        d.Fake.Emit(audio);
        session.SendContextNote?.('note');
        d.Fake.Emit(turnComplete());
        expect(d.Fake.ClientContents).toHaveLength(1);
    });
});

describe('MapToolsToFunctionDeclarations at a thinking level', () => {
    const lookup = { Name: 'lookup', Description: 'Look something up', ParametersSchema: { type: 'object' } };

    it('forces NON_BLOCKING on gemini-4-live above minimal thinking, and keeps BLOCKING at minimal', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(GeminiRealtime.MapToolsToFunctionDeclarations([lookup], 'gemini-4-live', 'BLOCKING', 'high')[0].behavior).toBe('NON_BLOCKING');
        expect(GeminiRealtime.MapToolsToFunctionDeclarations([lookup], 'gemini-4-live', 'BLOCKING', 'minimal')[0].behavior).toBe('BLOCKING');
    });
});

describe('dropping proactiveAudio:false keeps the other proactivity keys', () => {
    it('sends proactiveVideo on when the bag asks for it beside proactiveAudio:false', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const d = new TestGeminiRealtime('k');
        await d.StartSession(makeParams({ Model: 'gemini-4-live', Config: { proactivity: { proactiveAudio: false, proactiveVideo: true } } }));
        expect(d.LastConnectArgs?.Config.proactivity).toEqual({ proactiveVideo: true });
    });
});
