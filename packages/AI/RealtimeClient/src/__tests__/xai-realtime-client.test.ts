import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { ClientRealtimeSessionConfig, JSONObject } from '@memberjunction/ai';
import { BaseRealtimeClient } from '../generic/baseRealtimeClient';
import { IPcmMicCapture } from '../audio/micCapture';
import { IRealtimePcmPlayback } from '../audio/pcmPlayback';
import {
    xAIRealtimeClient,
    XAI_REALTIME_WS_URL,
    XAI_CLIENT_SECRET_SUBPROTOCOL_PREFIX,
    XAI_PCM_SAMPLE_RATE,
} from '../drivers/xaiRealtimeClient';
import { IOpenAIProtocolClientSocket, OpenAIProtocolServerEvent } from '../generic/openAIProtocolClient';
import { collect, FakeMediaStream, FakeMicCapture, FakeTrack } from './helpers/realtime-fakes';
import { DescribePcmMicrophoneReplacement } from './helpers/microphone-replacement';

// ── Fakes (no network, no Web Audio) ───────────────────────────────────────────

/** Parsed outbound frame shape (only the fields the tests inspect). */
interface ParsedFrame {
    type?: string;
    audio?: string;
    session?: JSONObject;
    item?: { type?: string; role?: string; call_id?: string; output?: string; content?: Array<{ type?: string; text?: string }> };
    response?: { instructions?: string };
}

/** Fake realtime socket: records sent frames; lets tests fire open/close/server events. */
class FakeSocket implements IOpenAIProtocolClientSocket {
    public onopen: (() => void) | null = null;
    public onmessage: ((data: string) => void) | null = null;
    public onerror: ((message: string) => void) | null = null;
    public onclose: (() => void) | null = null;
    public Sent: string[] = [];
    public Closed = false;

    public send(data: string): void {
        this.Sent.push(data);
    }
    public close(): void {
        this.Closed = true;
    }

    /** Fires the open handler (like the real socket does once connected). */
    public Open(): void {
        this.onopen?.();
    }
    /** Injects a provider server event as an inbound JSON frame. */
    public EmitServer(event: OpenAIProtocolServerEvent | JSONObject): void {
        this.onmessage?.(JSON.stringify(event));
    }
    /** Injects a raw (possibly non-JSON) inbound frame. */
    public EmitRaw(data: string): void {
        this.onmessage?.(data);
    }
    /** Returns the sent frames parsed as typed client frames. */
    public SentFrames(): ParsedFrame[] {
        return this.Sent.map((s) => JSON.parse(s) as ParsedFrame);
    }
}

/** Fake playout engine standing in for the Web Audio playback clock. */
class FakePlayback implements IRealtimePcmPlayback {
    public Enqueued: ArrayBuffer[] = [];
    public FlushCount = 0;
    public Closed = false;
    /** Controllable stand-in for "playhead is ahead of the context clock". */
    public IsPlaying = false;
    /** Stand-in for the Web Audio output stream the real playback exposes (issue #5153). */
    public OutputStream: MediaStream | null = null;

    public GetOutputStream(): MediaStream | null {
        return this.OutputStream;
    }

    public Enqueue(pcm16: ArrayBuffer): void {
        this.Enqueued.push(pcm16);
        this.IsPlaying = true;
    }
    public Flush(): void {
        this.FlushCount++;
        this.IsPlaying = false;
    }
    public Close(): void {
        this.Closed = true;
        this.IsPlaying = false;
    }
}

// ── Test harness ───────────────────────────────────────────────────────────────

/** Harness overriding all three creation seams so Connect runs with NO network / audio. */
class TestxAIClient extends xAIRealtimeClient {
    public Fake = new FakeSocket();
    public Playback = new FakePlayback();
    public Capture = new FakeMicCapture();
    public LastUrl: string | null = null;
    public LastSubprotocol: string | null = null;
    /** Rates the driver handed to the audio seams. */
    public PlaybackRate: number | null = null;
    public CaptureRate: number | null = null;
    /** The driver's mic-chunk callback, captured so tests can simulate worklet frames. */
    public OnPcmChunk: ((base64Pcm16: string) => void) | null = null;

    /** Optional override for the NEXT createSocket call (reuse/reconnect tests); consumed once. */
    private nextSocket: FakeSocket | null = null;
    public SetNextSocket(socket: FakeSocket): void {
        this.nextSocket = socket;
    }

    protected override createSocket(url: string, subprotocol: string): IOpenAIProtocolClientSocket {
        this.LastUrl = url;
        this.LastSubprotocol = subprotocol;
        if (this.nextSocket) {
            this.Fake = this.nextSocket;
            this.nextSocket = null;
        }
        return this.Fake;
    }
    protected override async createMicCapture(
        _micStream: MediaStream,
        sampleRate: number,
        onPcmChunk: (base64Pcm16: string) => void
    ): Promise<IPcmMicCapture> {
        this.CaptureRate = sampleRate;
        this.OnPcmChunk = onPcmChunk;
        return this.Capture;
    }
    protected override createPlayback(sampleRate: number): IRealtimePcmPlayback {
        this.PlaybackRate = sampleRate;
        return this.Playback;
    }

    /** Drives an inbound xAI server event through the socket handler. */
    public Emit(event: OpenAIProtocolServerEvent | JSONObject): void {
        this.Fake.EmitServer(event);
    }
}

function makeConfig(sessionConfig?: JSONObject): ClientRealtimeSessionConfig {
    return {
        Provider: 'xai',
        Model: 'grok-voice-latest',
        EphemeralToken: 'temp-token-abc',
        ExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        SessionConfig: sessionConfig ?? { type: 'realtime', instructions: 'be the session voice' },
    };
}

/** Lets the in-flight Connect continuation (microtasks) run. */
function flushAsync(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Connects the harness client with one fake mic track; returns the track for assertions. */
async function connect(client: TestxAIClient, sessionConfig?: JSONObject): Promise<FakeTrack> {
    const track = new FakeTrack();
    const promise = client.Connect(makeConfig(sessionConfig), new FakeMediaStream([track]));
    client.Fake.Open();
    await promise;
    return track;
}

/** Drives one model audio delta (marks speaking / playing). */
function emitAudio(client: TestxAIClient, bytes: Uint8Array = new Uint8Array([1, 2, 3, 4])): void {
    client.Emit({ type: 'response.audio.delta', delta: btoa(String.fromCharCode(...bytes)) });
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('xAIRealtimeClient', () => {
    let client: TestxAIClient;

    beforeEach(() => {
        client = new TestxAIClient();
    });

    describe('ClassFactory registration', () => {
        it("should resolve via the ClassFactory under the provider key 'xai'", () => {
            const resolved = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeClient>(BaseRealtimeClient, 'xai');
            expect(resolved).toBeInstanceOf(xAIRealtimeClient);
        });
    });

    describe('Connect', () => {
        it('should open the model-on-URL endpoint with the client-secret subprotocol and apply session.update on open', async () => {
            const { states } = collect(client);
            await connect(client);

            expect(client.LastUrl).toBe(`${XAI_REALTIME_WS_URL}?model=grok-voice-latest`);
            expect(client.LastSubprotocol).toBe(`${XAI_CLIENT_SECRET_SUBPROTOCOL_PREFIX}temp-token-abc`);
            expect(client.Fake.SentFrames()[0]).toEqual({
                type: 'session.update',
                session: { type: 'realtime', instructions: 'be the session voice' },
            });
            expect(states).toEqual(['connecting', 'connected', 'listening']);
        });

        it("should apply the server-minted Grok Voice 3.0 config verbatim (top-level voice and turn_detection)", async () => {
            const sessionConfig: JSONObject = {
                type: 'realtime',
                instructions: 'be the session voice',
                voice: 'eve',
                turn_detection: { type: 'server_vad', idle_timeout_ms: 8000, create_response: true, interrupt_response: true },
                reasoning: { effort: 'none' },
                audio: { input: { transcription: { model: 'grok-transcribe', language_hint: 'en-US' } }, output: { speed: 1.1 } },
                tools: [{ type: 'web_search' }],
            };
            await connect(client, sessionConfig);
            expect(client.Fake.SentFrames()[0]).toEqual({ type: 'session.update', session: sessionConfig });
        });

        it("should build the audio plane at the provider's FIXED 24 kHz rate", async () => {
            await connect(client);
            expect(client.PlaybackRate).toBe(XAI_PCM_SAMPLE_RATE);
            expect(client.CaptureRate).toBe(XAI_PCM_SAMPLE_RATE);
        });

        it('should stream captured mic chunks as input_audio_buffer.append frames', async () => {
            await connect(client);
            client.OnPcmChunk?.('UENNMTY=');
            expect(client.Fake.SentFrames().at(-1)).toEqual({ type: 'input_audio_buffer.append', audio: 'UENNMTY=' });
        });

        it('should keep the client-side requestedTracks hint out of session.update', async () => {
            await connect(client, { type: 'realtime', instructions: 'be the session voice', requestedTracks: [{ Direction: 'Inbound', Modality: 'Video' }] });
            expect(client.Fake.SentFrames()[0]).toEqual({
                type: 'session.update',
                session: { type: 'realtime', instructions: 'be the session voice' },
            });
        });

        it('should NOT send a session.update when the session config is empty', async () => {
            await connect(client, {});
            expect(client.Fake.SentFrames().some((f) => f.type === 'session.update')).toBe(false);
        });

        it('should reject Connect when the socket errors before opening', async () => {
            const promise = client.Connect(makeConfig(), new FakeMediaStream([new FakeTrack()]));
            client.Fake.onerror?.('connection refused');
            await expect(promise).rejects.toThrow('connection refused');
        });

        it('should reject Connect when the socket closes before opening', async () => {
            const promise = client.Connect(makeConfig(), new FakeMediaStream([new FakeTrack()]));
            client.Fake.onclose?.();
            await expect(promise).rejects.toThrow('closed during connect');
        });

        it('should ignore non-JSON inbound frames', async () => {
            await connect(client);
            expect(() => client.Fake.EmitRaw('not json')).not.toThrow();
        });

        it('stops mic capture and does not resurrect closed client when Disconnect runs during createMicCapture', async () => {
            let resolveMic!: (capture: IPcmMicCapture) => void;
            const deferredMic = new Promise<IPcmMicCapture>((resolve) => {
                resolveMic = resolve;
            });
            const lateCapture = new FakeMicCapture();
            class DeferredMicxAIClient extends TestxAIClient {
                protected override createMicCapture(): Promise<IPcmMicCapture> {
                    return deferredMic;
                }
            }
            const deferredClient = new DeferredMicxAIClient();
            const { states } = collect(deferredClient);

            const connectPromise = deferredClient.Connect(makeConfig(), new FakeMediaStream([new FakeTrack()]));
            deferredClient.Fake.Open();
            await flushAsync();

            await deferredClient.Disconnect();
            expect(states.at(-1)).toBe('closed');

            resolveMic(lateCapture);
            await connectPromise;

            expect(lateCapture.Stopped).toBe(true);
            expect(states.at(-1)).toBe('closed');
            expect(states).not.toContain('listening');
        });
    });

    describe('transcript translation', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should emit assistant transcript deltas (GA event name) and reflect speaking', () => {
            const { transcripts, states } = collect(client);
            client.Emit({ type: 'response.output_audio_transcript.delta', delta: 'MJ is ' });
            client.Emit({ type: 'response.output_audio_transcript.delta', delta: 'a platform.' });
            expect(transcripts).toEqual([
                { Role: 'Assistant', Text: 'MJ is ', IsFinal: false, Kind: 'normal' },
                { Role: 'Assistant', Text: 'a platform.', IsFinal: false, Kind: 'normal' },
            ]);
            expect(states).toEqual(['speaking']);
        });

        it('should finalize the assistant turn on transcript.done and return to listening', () => {
            const { transcripts, states } = collect(client);
            client.Emit({ type: 'response.output_audio_transcript.delta', delta: 'hi' });
            client.Emit({ type: 'response.output_audio_transcript.done', transcript: 'hi there' });
            expect(transcripts.at(-1)).toEqual({ Role: 'Assistant', Text: 'hi there', IsFinal: true, Kind: 'normal' });
            expect(states).toEqual(['speaking', 'listening']);
        });

        it('should emit the final user transcription (always normal kind), first of a turn not replacing', () => {
            const { transcripts } = collect(client);
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'what is MJ?' });
            expect(transcripts).toEqual([{ Role: 'User', Text: 'what is MJ?', IsFinal: true, Kind: 'normal', ReplacesPrevious: false }]);
        });

        it('collapses Grok streamed user transcriptions into one turn — later events flag ReplacesPrevious', () => {
            const { transcripts } = collect(client);
            // Grok streams the growing utterance as repeated completed events within ONE turn.
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'what' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'what is' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'what is MJ?' });
            expect(transcripts.map(t => t.ReplacesPrevious)).toEqual([false, true, true]);
            // A new turn (speech_started) resets the flag so the next utterance appends a fresh caption.
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'and Skip?' });
            expect(transcripts.at(-1)).toEqual({ Role: 'User', Text: 'and Skip?', IsFinal: true, Kind: 'normal', ReplacesPrevious: false });
        });

        it('folds grok-transcribe .updated caption snapshots and the final .completed into ONE bubble', () => {
            const { transcripts } = collect(client);
            client.Emit({ type: 'conversation.item.input_audio_transcription.updated', item_id: 'i', transcript: 'book a' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.updated', item_id: 'i', transcript: 'book a table' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i', transcript: 'Book a table for two.' });
            expect(transcripts).toEqual([
                { Role: 'User', Text: 'book a', IsFinal: true, Kind: 'normal', ReplacesPrevious: false, ItemId: 'i' },
                { Role: 'User', Text: 'book a table', IsFinal: true, Kind: 'normal', ReplacesPrevious: true, ItemId: 'i' },
                { Role: 'User', Text: 'Book a table for two.', IsFinal: true, Kind: 'normal', ReplacesPrevious: true, ItemId: 'i' },
            ]);
        });

        it('treats the idle-timeout notice as diagnostic: no caption, no state change, no error', () => {
            const { transcripts, states } = collect(client);
            const errors: unknown[] = [];
            client.OnError((e) => errors.push(e));
            client.Emit({ type: 'input_audio_buffer.timeout_triggered', item_id: 'i', audio_start_ms: 0, audio_end_ms: 8000 });
            expect(transcripts).toEqual([]);
            expect(states).toEqual([]);
            expect(errors).toEqual([]);
        });

        it('treats a post-pause caption that CONTINUES the utterance as a replacement, not a new bubble (topology parity)', () => {
            // Mirrors the server-session regression: Grok's VAD fires speech_started on mid-sentence
            // pauses, but the provider keeps re-emitting the SAME utterance with more words. Without
            // the continuation check, one spoken thought renders as several growing bubbles. Note the
            // re-punctuation ('remote.' → 'remote,') — a raw prefix test would miss it.
            const { transcripts } = collect(client);
            const P1 = 'including whiteboarding, uh, remote.';
            const P2 = 'including whiteboarding, uh, remote, so just get going.';
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: P1 });
            client.Emit({ type: 'input_audio_buffer.speech_started' });   // breath, NOT a turn boundary
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: P2 });
            expect(transcripts.map(t => t.ReplacesPrevious)).toEqual([false, true]);
        });

        it('a NEW utterance after the model responded starts a fresh bubble (anchor cleared on response.created)', () => {
            const { transcripts } = collect(client);
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Show me the weather' });
            client.Emit({ type: 'response.created' });                    // model replies → user turn over
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Show me the weather for Tokyo too' });
            expect(transcripts.map(t => t.ReplacesPrevious)).toEqual([false, false]);
        });

        it('should emit nothing for an empty assistant transcript', () => {
            const { transcripts } = collect(client);
            client.Emit({ type: 'response.output_audio_transcript.done', transcript: '' });
            expect(transcripts).toEqual([]);
        });

        it('should pass an empty user transcription through as a plain final, like the OpenAI base', () => {
            // The host needs it to release the speech onset a VAD false positive stamped (MJ#5483).
            const { transcripts } = collect(client);
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: '  ' });
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'I would like to apply' });
            expect(transcripts).toEqual([
                { Role: 'User', Text: '  ', IsFinal: true, Kind: 'normal' },
                { Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal', ReplacesPrevious: false },
            ]);
        });

        it('forwards item_id to OnUserSpeechStart and sets ItemId on every emitted user transcript in a streamed utterance, including empty pass-throughs', () => {
            const startedIds: Array<string | undefined> = [];
            const { transcripts } = collect(client);
            client.OnUserSpeechStart((itemId) => startedIds.push(itemId));

            client.Emit({ type: 'input_audio_buffer.speech_started', item_id: 'item_cough' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: '  ', item_id: 'item_cough' });

            client.Emit({ type: 'input_audio_buffer.speech_started', item_id: 'item_u1' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'what', item_id: 'item_u1' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'what is MJ?', item_id: 'item_u1' });

            expect(startedIds).toEqual(['item_cough', 'item_u1']);
            expect(transcripts).toEqual([
                { Role: 'User', Text: '  ', IsFinal: true, Kind: 'normal', ItemId: 'item_cough' },
                { Role: 'User', Text: 'what', IsFinal: true, Kind: 'normal', ReplacesPrevious: false, ItemId: 'item_u1' },
                { Role: 'User', Text: 'what is MJ?', IsFinal: true, Kind: 'normal', ReplacesPrevious: true, ItemId: 'item_u1' },
            ]);
        });

        it('starts a new turn for the next item when the previous item transcript arrives after the next speech_started', () => {
            // A's transcript is late: it lands after B's speech_started reset the per-turn flag. B's own
            // first transcript belongs to another item, so it must append, not replace A's turn.
            const { transcripts } = collect(client);
            client.Emit({ type: 'input_audio_buffer.speech_started', item_id: 'item_a' });
            client.Emit({ type: 'response.created' });
            client.Emit({ type: 'input_audio_buffer.speech_started', item_id: 'item_b' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Utterance A text', item_id: 'item_a' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Utterance B text', item_id: 'item_b' });
            client.Emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Utterance B text grows', item_id: 'item_b' });

            expect(transcripts.map((t) => [t.ItemId, t.ReplacesPrevious])).toEqual([
                ['item_a', false],
                ['item_b', false],
                ['item_b', true],
            ]);
        });
    });

    describe('audio playback', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should decode response.audio.delta into the playout queue and report IsAudioPlaying from its clock', () => {
            const audioBytes = new Uint8Array([1, 2, 3, 4]);
            expect(client.IsAudioPlaying).toBe(false);

            emitAudio(client, audioBytes);

            expect(client.Playback.Enqueued).toHaveLength(1);
            expect(new Uint8Array(client.Playback.Enqueued[0])).toEqual(audioBytes);
            expect(client.IsAudioPlaying).toBe(true);

            client.Playback.IsPlaying = false; // playhead caught up with the clock
            expect(client.IsAudioPlaying).toBe(false);
        });

        it('should also accept the response.output_audio.delta GA alias', () => {
            client.Emit({ type: 'response.output_audio.delta', delta: btoa('abcd') });
            expect(client.Playback.Enqueued).toHaveLength(1);
        });
    });

    describe('busy / speaking mapping', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should mark busy on response.created and release on response.done', () => {
            const { states } = collect(client);
            client.Emit({ type: 'response.created' });
            emitAudio(client); // marks speaking
            expect(client.IsBusy).toBe(true);

            client.Emit({ type: 'response.done' });
            expect(client.IsBusy).toBe(false);
            expect(states.at(-1)).toBe('listening');
        });

        it('should emit per-response usage as a delta from response.done', () => {
            const { usage } = collectUsage(client);
            client.Emit({ type: 'response.created' });
            client.Emit({ type: 'response.done', response: { usage: { input_tokens: 30, output_tokens: 12 } } });
            expect(usage).toEqual([{ InputTokens: 30, OutputTokens: 12, Raw: { input_tokens: 30, output_tokens: 12 } }]);
        });

        /**
         * REGRESSION — xAI does NOT use the nested slot.
         *
         * The frame below is copied from a live capture off `wss://api.x.ai/v1/realtime`
         * (grok-voice-think-fast-2.0): usage sits at the TOP LEVEL, and `response.usage` is present
         * but EMPTY. The test above passes against a hand-written OpenAI-shaped frame, which is
         * exactly why this went unnoticed — real Grok sessions recorded NULL tokens on AIPromptRun
         * because `{}` is truthy, so the old `if (!usage) return` guard never fired and the emitted
         * delta was `{undefined, undefined}` → clamped to 0 → dropped by the host.
         */
        it('should read usage from the TOP-LEVEL key when response.usage is an empty object (real xAI shape)', () => {
            const { usage } = collectUsage(client);
            client.Emit({ type: 'response.created' });
            client.Emit({
                type: 'response.done',
                response: { id: 'resp_1', status: 'completed', usage: {} },
                usage: {
                    input_tokens: 6,
                    input_token_details: { text_tokens: 6, audio_tokens: 0, grok_tokens: 0 },
                    output_tokens: 87,
                    output_token_details: { text_tokens: 7, audio_tokens: 80, grok_tokens: 0 },
                    total_tokens: 93,
                    output_audio_seconds: 1.5895,
                    billable_audio_seconds: 1,
                },
            } as unknown as Parameters<typeof client.Emit>[0]);

            expect(usage).toHaveLength(1);
            expect(usage[0].InputTokens).toBe(6);
            expect(usage[0].OutputTokens).toBe(87);
            // The per-modality detail must survive on Raw — audio vs text bill at very different rates.
            expect(usage[0].Raw).toMatchObject({
                output_token_details: { text_tokens: 7, audio_tokens: 80 },
                billable_audio_seconds: 1,
            });
        });

        it('should emit NOTHING when neither slot carries token counts', () => {
            const { usage } = collectUsage(client);
            client.Emit({ type: 'response.created' });
            // Both empty — a cancelled/failed turn. Previously emitted a bogus all-undefined delta.
            client.Emit({ type: 'response.done', response: { usage: {} } } as unknown as Parameters<typeof client.Emit>[0]);
            client.Emit({ type: 'response.done' });
            expect(usage).toEqual([]);
        });
    });

    describe('tool calls and tool-result delivery', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should surface a function_call_arguments.done as a tool call and release the busy lock', () => {
            const { toolCalls } = collect(client);
            client.Emit({ type: 'response.created' });
            expect(client.IsBusy).toBe(true);

            client.Emit({
                type: 'response.function_call_arguments.done',
                call_id: 'c_1',
                name: 'invoke-target-agent',
                arguments: '{"request":"do it"}',
            });

            expect(toolCalls).toEqual([
                { CallID: 'c_1', ToolName: 'invoke-target-agent', ArgumentsJson: '{"request":"do it"}' },
            ]);
            // The model yielded the floor pending the result — a queued result can't deadlock.
            expect(client.IsBusy).toBe(false);
        });

        it('should send a tool result as function_call_output then trigger a response when idle', () => {
            const { states } = collect(client);
            client.Emit({
                type: 'response.function_call_arguments.done',
                call_id: 'c_1',
                name: 'get_weather',
                arguments: '{"city":"NYC"}',
            });

            client.SendToolResult('c_1', JSON.stringify({ tempF: 72 }));

            const frames = client.Fake.SentFrames();
            expect(frames.at(-2)).toEqual({
                type: 'conversation.item.create',
                item: { type: 'function_call_output', call_id: 'c_1', output: '{"tempF":72}' },
            });
            expect(frames.at(-1)).toEqual({ type: 'response.create' });
            expect(states.at(-1)).toBe('speaking');
            expect(client.IsBusy).toBe(true);
        });

        it('should QUEUE a tool result behind an in-flight narration and flush on response.done', () => {
            client.Emit({
                type: 'response.function_call_arguments.done',
                call_id: 'c_9',
                name: 'run-agent',
                arguments: '{}',
            });

            // host narrates while the tool runs → a narration reply is in flight
            client.RequestSpokenUpdate('working on it');
            client.Emit({ type: 'response.created' });
            expect(client.IsBusy).toBe(true);
            const framesBeforeResult = client.Fake.Sent.length;

            client.SendToolResult('c_9', '{"success":true,"output":"42"}');
            // item is created, but the response.create trigger is queued behind the narration
            const afterResult = client.Fake.SentFrames();
            expect(afterResult.at(-1)?.item?.type).toBe('function_call_output');
            expect(afterResult.filter((f) => f.type === 'response.create')).toHaveLength(1); // only the narration's

            client.Emit({ type: 'response.done' });
            expect(client.Fake.SentFrames().at(-1)).toEqual({ type: 'response.create' });
            expect(client.IsBusy).toBe(true);
            expect(client.Fake.Sent.length).toBeGreaterThan(framesBeforeResult);
        });

        it('should not clobber a host busy indicator: no state emissions on the tool-call frame', () => {
            const { states } = collect(client);
            client.Emit({ type: 'response.created' });
            emitAudio(client);
            expect(states).toEqual(['speaking']);

            client.Emit({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'tool', arguments: '{}' });
            // a trailing response.done of the tool-call turn must NOT emit 'listening' over the
            // host's own busy indicator
            client.Emit({ type: 'response.done' });
            expect(states).toEqual(['speaking']);
        });
    });

    describe('SendText', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should inject a user message item then trigger a response, reflecting speaking when idle', () => {
            const { states, transcripts } = collect(client);
            client.SendText('hello there');

            const frames = client.Fake.SentFrames();
            expect(frames.at(-2)).toEqual({
                type: 'conversation.item.create',
                item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello there' }] },
            });
            expect(frames.at(-1)).toEqual({ type: 'response.create' });
            expect(states.at(-1)).toBe('speaking');
            expect(client.IsBusy).toBe(true);
            // no local user-transcript echo — the host owns the echo (obligation #4)
            expect(transcripts).toEqual([]);
        });

        it('should BARGE IN over an in-flight response: cancel, flush playback, then send the typed turn', () => {
            client.Emit({ type: 'response.created' });
            emitAudio(client);

            client.SendText('typed mid-turn');

            const frames = client.Fake.SentFrames();
            expect(frames.some((f) => f.type === 'response.cancel')).toBe(true);
            expect(client.Playback.FlushCount).toBe(1);
            expect(client.IsAudioPlaying).toBe(false);
            expect(frames.at(-1)).toEqual({ type: 'response.create' });
            expect(client.IsBusy).toBe(true); // the typed turn's response is now in flight
        });

        it('should NOT surface a typed barge-in as a user interruption (no delegated-work abort)', () => {
            const { interruptions } = collect(client);
            client.Emit({ type: 'response.created' });
            emitAudio(client);
            client.SendText('typed mid-turn');
            expect(interruptions).toHaveLength(0);
        });

        it('should no-op when the session is not open', () => {
            const fresh = new TestxAIClient();
            fresh.SendText('into the void');
            expect(fresh.Fake.Sent).toHaveLength(0);
        });
    });

    describe('CancelActiveResponse', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should be a no-op when nothing is active', () => {
            const framesBefore = client.Fake.Sent.length;
            client.CancelActiveResponse();
            expect(client.Playback.FlushCount).toBe(0);
            expect(client.Fake.Sent.length).toBe(framesBefore);
        });

        it('should send response.cancel, flush playback, and return the floor', () => {
            const { states } = collect(client);
            client.Emit({ type: 'response.created' });
            emitAudio(client);

            client.CancelActiveResponse();
            expect(client.Fake.SentFrames().some((f) => f.type === 'response.cancel')).toBe(true);
            expect(client.Playback.FlushCount).toBe(1);
            expect(client.IsAudioPlaying).toBe(false);
            expect(client.IsBusy).toBe(false);
            expect(states.at(-1)).toBe('listening');
        });

        it('should flush TAIL audio still playing after the response completed', () => {
            client.Emit({ type: 'response.created' });
            emitAudio(client);
            client.Emit({ type: 'response.done' });
            expect(client.IsBusy).toBe(false);
            expect(client.IsAudioPlaying).toBe(true); // playout runs behind generation

            client.CancelActiveResponse();
            expect(client.Playback.FlushCount).toBe(1);
            expect(client.IsAudioPlaying).toBe(false);
        });
    });

    describe('SendContextNote', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should inject a system message item WITHOUT forcing a reply or changing state', () => {
            const { states } = collect(client);
            client.SendContextNote('[delegated-agent progress] Analyzing the request');
            expect(client.Fake.SentFrames().at(-1)).toEqual({
                type: 'conversation.item.create',
                item: {
                    type: 'message',
                    role: 'system',
                    content: [{ type: 'input_text', text: '[delegated-agent progress] Analyzing the request' }],
                },
            });
            expect(client.IsBusy).toBe(false);
            expect(states).toEqual([]);
        });
    });

    describe('narration (response.create with instructions)', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should send the instructions and tag the resulting turn as narration, then reset to normal', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('Say one short first-person sentence.');
            // The session prompt rides AHEAD of the direction: `response.instructions` is a full
            // override of the session prompt, so sending the direction alone would leave the model
            // with no identity for exactly this one turn (#4591). `makeConfig` mints the session
            // with `instructions: 'be the session voice'`.
            expect(client.Fake.SentFrames().at(-1)).toEqual({
                type: 'response.create',
                response: { instructions: 'be the session voice\n\nSay one short first-person sentence.' },
            });
            expect(client.IsBusy).toBe(true);

            client.Emit({ type: 'response.created' }); // consumes the narration flag
            client.Emit({ type: 'response.output_audio_transcript.done', transcript: "I'm on it" });
            client.Emit({ type: 'response.done' });

            // a later, model-initiated turn is back to normal kind
            client.Emit({ type: 'response.created' });
            client.Emit({ type: 'response.output_audio_transcript.done', transcript: 'Here is the answer' });

            expect(transcripts).toEqual([
                { Role: 'Assistant', Text: "I'm on it", IsFinal: true, Kind: 'narration' },
                { Role: 'Assistant', Text: 'Here is the answer', IsFinal: true, Kind: 'normal' },
            ]);
        });

        it('should SKIP a narration requested while a response is in flight (disposable)', () => {
            const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
            try {
                client.Emit({ type: 'response.created' });
                const framesBefore = client.Fake.Sent.length;
                client.RequestSpokenUpdate('narrate later');
                expect(client.Fake.Sent.length).toBe(framesBefore); // dropped, not queued
            } finally {
                debug.mockRestore();
            }
        });
    });

    describe('interruption (barge-in) handling', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should flush playout, surface an interruption, and return to listening on a TRUE barge-in', () => {
            const { states, interruptions } = collect(client);
            client.Emit({ type: 'response.created' });
            emitAudio(client);
            expect(client.IsAudioPlaying).toBe(true);

            client.Emit({ type: 'input_audio_buffer.speech_started' });

            expect(client.Playback.FlushCount).toBe(1);
            expect(client.IsAudioPlaying).toBe(false);
            expect(client.IsBusy).toBe(false);
            expect(interruptions).toHaveLength(1);
            expect(states.at(-1)).toBe('listening');
        });

        it('invokes the OnUserSpeechStart handler on input_audio_buffer.speech_started', () => {
            let count = 0;
            client.OnUserSpeechStart(() => { count++; });
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            expect(count).toBe(1);
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            expect(count).toBe(2);
        });

        it('should NOT surface speech_started while idle (user simply taking their turn)', () => {
            const { interruptions } = collect(client);
            client.Emit({ type: 'input_audio_buffer.speech_started' });
            expect(interruptions).toHaveLength(0);
        });
    });

    describe('errors', () => {
        beforeEach(async () => {
            await connect(client);
        });

        it('should surface provider error frames as NON-fatal errors with the provider code', () => {
            const { errors, states } = collect(client);
            client.Emit({ type: 'error', error: { code: 'invalid_param', message: 'bad value' } });
            expect(errors).toEqual([{ Message: 'bad value', Code: 'invalid_param', Fatal: false }]);
            expect(states).toEqual([]); // the session stays open
        });

        it('should ignore unknown frame types', () => {
            const { states, transcripts, errors } = collect(client);
            const framesBefore = client.Fake.Sent.length;
            client.Emit({ type: 'sparkly_future_event' });
            expect(states).toEqual([]);
            expect(transcripts).toEqual([]);
            expect(errors).toEqual([]);
            expect(client.Fake.Sent.length).toBe(framesBefore);
        });

        it('should hand a live socket error and its close to the connection-lost reconnect, not end the call', () => {
            const reconnect = vi.spyOn(client, 'TriggerReconnect').mockResolvedValue(true);
            const { errors, states } = collect(client);
            client.Fake.onerror?.('socket dropped');
            client.Fake.onclose?.();
            expect(reconnect).toHaveBeenCalledWith('connection-lost');
            expect(errors).toEqual([]);
            expect(states).toEqual([]);
        });

        it('should hand an UNEXPECTED live socket close to the connection-lost reconnect', () => {
            const reconnect = vi.spyOn(client, 'TriggerReconnect').mockResolvedValue(true);
            const { errors } = collect(client);
            client.Fake.onclose?.();
            expect(reconnect).toHaveBeenCalledWith('connection-lost');
            expect(errors).toEqual([]);
        });
    });

    describe('SetMuted / Disconnect', () => {
        it('should toggle mic track enablement via SetMuted', async () => {
            const track = await connect(client);
            client.SetMuted(true);
            expect(track.enabled).toBe(false);
            client.SetMuted(false);
            expect(track.enabled).toBe(true);
        });

        it('should publish the playback output stream on Connect and clear it on Disconnect (#5153)', async () => {
            const agentStream = new FakeMediaStream([]);
            client.Playback.OutputStream = agentStream;
            const delivered: (MediaStream | null)[] = [];
            client.OnRemoteMediaStream((s) => delivered.push(s));

            await connect(client);

            expect(client.GetRemoteMediaStream()).toBe(agentStream);
            expect(delivered).toEqual([agentStream]);

            await client.Disconnect();

            expect(client.GetRemoteMediaStream()).toBeNull();
        });

        it('should tear everything down and emit closed on Disconnect', async () => {
            const { states } = collect(client);
            const track = await connect(client);
            emitAudio(client);

            await client.Disconnect();

            expect(track.Stopped).toBe(true);
            expect(client.Capture.Stopped).toBe(true);
            expect(client.Playback.Closed).toBe(true);
            expect(client.Fake.Closed).toBe(true);
            expect(states.at(-1)).toBe('closed');
            expect(client.IsBusy).toBe(false);
            expect(client.IsAudioPlaying).toBe(false);
        });

        it('should be safe to Disconnect more than once', async () => {
            await connect(client);
            await client.Disconnect();
            await expect(client.Disconnect()).resolves.toBeUndefined();
        });

        it('should stay silent when the socket closes after a consumer Disconnect', async () => {
            const { errors } = collect(client);
            await connect(client);
            await client.Disconnect();
            client.Fake.onclose?.();
            expect(errors).toEqual([]);
        });
    });
});

// ── Usage collection helper (the shared `collect` doesn't capture usage) ────────

/** Collects usage emissions from a client into an array for assertions. */
function collectUsage(client: BaseRealtimeClient): { usage: Array<{ InputTokens?: number; OutputTokens?: number; Raw?: unknown }> } {
    const usage: Array<{ InputTokens?: number; OutputTokens?: number; Raw?: unknown }> = [];
    client.OnUsage((u) => usage.push(u));
    return { usage };
}

describe('QA hardening: B2 stale response.done protection', () => {
    let client: TestxAIClient;

    beforeEach(() => {
        client = new TestxAIClient();
    });

    it('the cancelled turn\'s trailing done does NOT release the busy lock while our replacement create is in flight', async () => {
        await connect(client);
        client.Emit({ type: 'response.created' }); // narration/VAD response active
        client.SendText('barge in with text'); // cancel + inject + response.create (local, in flight)
        expect(client.IsBusy).toBe(true);
        client.Emit({ type: 'response.done', response: {} }); // STALE done of the cancelled turn
        expect(client.IsBusy).toBe(true); // window closed — the stale done cannot clear it
        // Narration cannot collide in the window either:
        const before = client.Fake.Sent.length;
        client.RequestSpokenUpdate('should be skipped');
        expect(client.Fake.Sent.length).toBe(before);
        // The REAL lifecycle then proceeds normally:
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        expect(client.IsBusy).toBe(false);
    });

    it('a queued tool-result trigger fires exactly once, on the REAL done — never doubled by the stale done', async () => {
        await connect(client);
        client.RequestSpokenUpdate('narrating…'); // local create #1 in flight
        client.Emit({ type: 'response.created' }); // consumed
        client.SendToolResult('c1', '{"r":1}'); // queues behind the narration
        client.SendText('typed barge-in'); // cancel + create #2 (also consumes queued debt immediately)
        const createsAfterBarge = client.Fake.SentFrames().filter((f) => f.type === 'response.create').length;
        client.Emit({ type: 'response.done', response: {} }); // stale done of cancelled narration
        // No extra response.create fired off the stale done:
        expect(client.Fake.SentFrames().filter((f) => f.type === 'response.create').length).toBe(createsAfterBarge);
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        expect(client.Fake.SentFrames().filter((f) => f.type === 'response.create').length).toBe(createsAfterBarge);
    });

    it('usage from a stale done is still emitted (the cancelled response consumed tokens)', async () => {
        const usage: Array<{ InputTokens?: number }> = [];
        client.OnUsage((u) => usage.push(u));
        await connect(client);
        client.Emit({ type: 'response.created' });
        client.SendText('barge');
        client.Emit({ type: 'response.done', response: { usage: { input_tokens: 5, output_tokens: 2 } } });
        expect(usage).toHaveLength(1);
    });

    it('VAD-initiated responses never underflow the local-create counter', async () => {
        await connect(client);
        // Two pure-VAD cycles (no local creates at all):
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        expect(client.IsBusy).toBe(false);
        // A local create afterwards still round-trips correctly:
        client.SendToolResult('c9', '{}');
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        expect(client.IsBusy).toBe(false);
    });
});

describe('QA hardening: B3 barge-in floor protection', () => {
    let client: TestxAIClient;

    beforeEach(() => {
        client = new TestxAIClient();
    });

    it('a TRUE user barge-in drops the queued auto-trigger — the cancelled turn\'s done fires NO response.create', async () => {
        await connect(client);
        client.RequestSpokenUpdate('narrating…');
        client.Emit({ type: 'response.created' });
        client.SendToolResult('c1', '{"r":1}'); // item out now; trigger queued
        const beforeCreates = client.Fake.SentFrames().filter((f) => f.type === 'response.create').length;
        client.Emit({ type: 'input_audio_buffer.speech_started' }); // user takes the floor
        client.Emit({ type: 'response.done', response: {} }); // cancelled narration's trailing done
        expect(client.Fake.SentFrames().filter((f) => f.type === 'response.create').length).toBe(beforeCreates);
        // The result ITEM was still delivered — the model voices it on the user's next natural turn.
        expect(client.Fake.SentFrames().some((f) => f.item?.type === 'function_call_output' && f.item?.call_id === 'c1')).toBe(true);
    });

    it('WITHOUT a barge-in the queued trigger still flushes (tool-result-delivery invariant intact)', async () => {
        await connect(client);
        client.RequestSpokenUpdate('narrating…');
        client.Emit({ type: 'response.created' });
        client.SendToolResult('c1', '{"r":1}');
        const beforeCreates = client.Fake.SentFrames().filter((f) => f.type === 'response.create').length;
        client.Emit({ type: 'response.done', response: {} });
        expect(client.Fake.SentFrames().filter((f) => f.type === 'response.create').length).toBe(beforeCreates + 1);
    });

    it('open-phase connect timeout: a socket that never opens rejects Connect at the deadline', async () => {
        vi.useFakeTimers();
        try {
            const promise = client.Connect(makeConfig(), new FakeMediaStream([new FakeTrack()]));
            const guarded = expect(promise).rejects.toThrow(/timed out/);
            await vi.advanceTimersByTimeAsync(15_001); // never Open()
            await guarded;
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('QA re-audit fixes (S1/S3)', () => {
    let client: TestxAIClient;

    beforeEach(() => {
        client = new TestxAIClient();
    });

    it('S1: a rejected response.create (error frame, no response.created) SELF-HEALS — the client never wedges', async () => {
        await connect(client);
        // A locally-initiated response.create that the provider REJECTS: error frame, no created echo.
        client.Emit({ type: 'response.created' }); // an active response (VAD/narration)
        client.SendText('barge in'); // cancel + inject + local response.create (counter=1, awaiting created)
        // Provider rejects the new create as overlapping → error frame, NO response.created:
        client.Emit({ type: 'error', error: { message: 'conversation already has an active response', code: 'conflict' } });
        // The cancelled turn's trailing done arrives. Pre-fix this would take the stale branch forever.
        client.Emit({ type: 'response.done', response: {} });
        // Self-healed: the client is NOT stuck busy, and a fresh spoken update goes out.
        expect(client.IsBusy).toBe(false);
        const before = client.Fake.Sent.length;
        expect(client.RequestSpokenUpdate('now speak')).not.toBe(false);
        expect(client.Fake.Sent.length).toBeGreaterThan(before);
    });

    it('S1b: a narration create REJECTED while idle (no response.created ever comes) clears the PHANTOM busy flag — IsBusy does not wedge', async () => {
        await connect(client);
        // Idle → RequestSpokenUpdate sets responseActive EAGERLY (before the send) and fires a local
        // response.create. The provider rejects it (error, NO response.created) — e.g. a compat endpoint
        // that won't voice a bare instruction.
        client.RequestSpokenUpdate('say a quick status');
        expect(client.IsBusy).toBe(true); // eager
        client.Emit({ type: 'error', error: { message: 'response.create rejected', code: 'invalid' } });
        // Pre-fix: responseActive stuck true forever (no done ever comes) → IsBusy wedged, every future
        // RequestSpokenUpdate silently skipped. Fixed: the phantom is cleared because no CONFIRMED
        // response is active.
        expect(client.IsBusy).toBe(false);
        const before = client.Fake.Sent.length;
        client.RequestSpokenUpdate('try again'); // must NOT be skipped by a stuck responseActive
        expect(client.Fake.Sent.length).toBeGreaterThan(before);
    });

    it('S1c: a REJECTED narration create clears its pending narration-kind so a subsequent VAD turn is tagged normal (not ephemeral narration)', async () => {
        await connect(client);
        const { transcripts } = collect(client);
        client.RequestSpokenUpdate('narrate'); // sets pendingNarrationKind + eager responseActive
        client.Emit({ type: 'error', error: { message: 'rejected', code: 'invalid' } }); // no response.created
        // A genuine user turn now drives a VAD response. Pre-fix the leftover narration kind tagged this
        // real assistant answer 'narration' → the host discards it as ephemeral. Fixed: kind is 'normal'.
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.output_audio_transcript.delta', delta: 'Here is the real answer' });
        expect(transcripts.at(-1)).toEqual({ Role: 'Assistant', Text: 'Here is the real answer', IsFinal: false, Kind: 'normal' });
    });

    it('S1d: a narration create rejected WHILE a cancelled response is still draining does not mistag the next delegated answer as ephemeral narration', async () => {
        await connect(client);
        const { transcripts } = collect(client);
        client.Emit({ type: 'response.created' });        // a response is in flight (confirmed active)
        client.CancelActiveResponse();                     // host takes the floor → responseActive=false, but the response is still DRAINING (confirmedResponseActive stays true)
        client.RequestSpokenUpdate('working on it');       // passes the idle gate → pendingNarrationKind=true, sends a narration response.create
        client.Emit({ type: 'error', error: { message: 'conversation already has an active response', code: 'conflict' } }); // provider rejects it, NO response.created
        client.Emit({ type: 'response.done', response: {} }); // the cancelled response's trailing done drains
        // Delegated work returns → its reply create → the ANSWER turn. Pre-fix the leaked narration kind
        // (cleared only in the !confirmedResponseActive branch) mistagged this durable answer as
        // ephemeral 'narration' and its transcript was dropped. It must be 'normal'.
        client.SendToolResult('c1', '{"ok":true}');
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.output_audio_transcript.delta', delta: 'The result is 42' });
        expect(transcripts.at(-1)).toEqual({ Role: 'Assistant', Text: 'The result is 42', IsFinal: false, Kind: 'normal' });
    });

    it('S1e: an error while a CONFIRMED response is still active does NOT drop the busy lock (the confirmedResponseActive guard protects a live/draining turn)', async () => {
        await connect(client);
        client.Emit({ type: 'response.created' });   // a provider-CONFIRMED response is active
        client.CancelActiveResponse();               // floor control: responseActive=false, but the response is still DRAINING (confirmedResponseActive stays true)
        client.SendToolResult('c1', '{"ok":true}');  // delegated result → a fresh local response.create (counter=1, responseActive=true)
        expect(client.IsBusy).toBe(true);
        // An unrelated error arrives while the cancelled response is still draining. The guard must NOT
        // clear responseActive — that would drop the busy lock mid-turn and cut the pending reply. This
        // is the whole point of confirmedResponseActive; removing the guard makes IsBusy flip false here.
        client.Emit({ type: 'error', error: { message: 'transient', code: 'x' } });
        expect(client.IsBusy).toBe(true);
    });

    it('S1: an unrelated error frame floors the counter at 0 (never negative)', async () => {
        await connect(client);
        client.Emit({ type: 'error', error: { message: 'transient' } }); // no local create outstanding
        client.Emit({ type: 'error', error: { message: 'another' } });
        // A normal turn still round-trips cleanly:
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        expect(client.IsBusy).toBe(false);
    });

    it('S1 bounded worst-case: an UNRELATED error while a local create is outstanding under-protects exactly ONE done — releases the lock early but NEVER wedges', async () => {
        await connect(client);
        // A legitimate locally-initiated create is outstanding (cancel+recreate in flight): counter=1,
        // awaiting its response.created.
        client.Emit({ type: 'response.created' });        // the response we are about to cancel
        client.SendText('barge in');                       // cancel + inject + local response.create → counter=1
        // An UNRELATED error frame (e.g. a transient rate-limit note) arrives BEFORE our create's
        // response.created. The self-heal cannot tell it apart, so it spends the outstanding create's
        // stale-done credit here (counter 1→0). This is the documented bounded degradation.
        client.Emit({ type: 'error', error: { message: 'transient rate limit', code: 'rate_limited' } });
        // The cancelled response's trailing (stale) done now arrives UNPROTECTED → it releases the lock
        // early instead of being ignored. Acceptable: the session stays LIVE (no wedge), which is the
        // whole point of flooring at 0 rather than leaving the counter stuck.
        client.Emit({ type: 'response.done', response: {} });
        expect(client.IsBusy).toBe(false);                 // released early — bounded, not wedged
        // Crucially the session still functions: our real create's own response.created/done round-trip
        // cleanly and a fresh spoken update still goes out (never dead-air).
        client.Emit({ type: 'response.created' });
        client.Emit({ type: 'response.done', response: {} });
        const before = client.Fake.Sent.length;
        expect(client.RequestSpokenUpdate('still alive')).not.toBe(false);
        expect(client.Fake.Sent.length).toBeGreaterThan(before);
    });

    it('S3: a PREVIOUS socket\'s late onclose does not corrupt the reconnected session', async () => {
        await connect(client);
        const oldSocket = client.Fake;
        await client.Disconnect();
        // Reconnect on the SAME instance with a fresh socket:
        const newSocket = new FakeSocket();
        client.SetNextSocket(newSocket);
        const seen = collect(client);
        const promise = client.Connect(makeConfig(), new FakeMediaStream([new FakeTrack()]));
        newSocket.Open();
        await promise;
        // The OLD socket now fires its async close (post-reconnect) — must be ignored:
        oldSocket.onclose?.();
        oldSocket.onerror?.('stale error');
        expect(seen.errors).toHaveLength(0); // fresh session not driven to error
        expect(seen.states.at(-1)).toBe('listening'); // still healthy
        // The new socket still sends:
        client.SendContextNote('works');
        expect(newSocket.SentFrames().some((f) => f.type === 'conversation.item.create')).toBe(true);
    });
});

DescribePcmMicrophoneReplacement(
    async () => {
        const client = new TestxAIClient();
        const track = await connect(client);
        return { Client: client, Track: track, Capture: client.Capture };
    },
    () => new TestxAIClient()
);
