import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { BaseRealtimeClient, type RealtimeClientTranscript } from '@memberjunction/ai-realtime-client';
import type { IMetadataProvider } from '@memberjunction/core';
import { type StartRealtimeClientSessionResult } from '../index';
import { FakeRecordingHost, FakeRecordingRuntime, FakeRecordingTransport, FakeShardStore } from './recording-test-helpers';

/** A final-only driver (OpenAI Realtime shape): no user interims, one final user transcript per turn. */
@RegisterClass(BaseRealtimeClient, 'fake-final-only-provider')
class FakeFinalOnlyClient extends BaseRealtimeClient {
    public static Latest: FakeFinalOnlyClient | null = null;
    constructor(...args: ConstructorParameters<typeof BaseRealtimeClient>) {
        super(...args);
        FakeFinalOnlyClient.Latest = this;
    }
    public async Connect(): Promise<void> {}
    public SendText(): false | void {}
    public CancelActiveResponse(): void {}
    public SendContextNote(): void {}
    public RequestSpokenUpdate(): void {}
    public SendToolResult(): void {}
    public SetMuted(): void {}
    public async Disconnect(): Promise<void> {}
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }
    public Emit(transcript: RealtimeClientTranscript): void {
        this.emitTranscript(transcript);
    }
    /** The provider's VAD saw the user start to speak (OpenAI `input_audio_buffer.speech_started`). */
    public SpeechStart(itemId?: string): void {
        this.emitUserSpeechStart(itemId);
    }
    /** The call is live, so the runtime accepts typed turns ({@link RealtimeSessionRuntime.SendText}). */
    public GoLive(): void {
        this.emitStateChange('listening');
    }
}

interface RelayedTurn {
    role: string;
    utteranceStartMs: number | null;
    utteranceEndMs: number | null;
}

class GqlProvider {
    public CurrentUser: { ID: string } | null = { ID: 'user-a' };
    public Relayed: RelayedTurn[] = [];
    public readonly sessionId = 'transport-session-1';
    public async ExecuteGQL(query: string, variables?: Record<string, unknown>): Promise<unknown> {
        if (query.includes('RelayRealtimeTranscript') && variables) {
            this.Relayed.push({
                role: String(variables['role']),
                utteranceStartMs: variables['utteranceStartMs'] as number | null,
                utteranceEndMs: variables['utteranceEndMs'] as number | null,
            });
        }
        return {};
    }
    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

function mintedSession(): StartRealtimeClientSessionResult {
    return {
        AgentSessionId: 'session-1',
        ConversationId: 'conv-1',
        Provider: 'fake-final-only-provider',
        Model: 'model-1',
        EphemeralToken: 'token',
        ExpiresAt: '2030-01-01T00:00:00Z',
        SessionConfigJson: '{}',
        ModelName: 'Fake Realtime',
        NarrationInstructionsTemplate: null,
        PriorChannelStatesJson: null,
    };
}

async function startRecorded() {
    expect(FakeFinalOnlyClient).toBeDefined();
    const log: string[] = [];
    const host = new FakeRecordingHost();
    const runtime = new FakeRecordingRuntime(host, new FakeShardStore(log), new FakeRecordingTransport(log, []));
    const provider = new GqlProvider();
    runtime.Provider = provider as unknown as IMetadataProvider;
    await runtime.StartRealtimeSessionFromResult(mintedSession(), { recordingConsent: true });
    const recorder = host.recorder!;
    let now = 0;
    recorder.NowOffsetMs = () => now;
    const client = FakeFinalOnlyClient.Latest!;
    return { runtime, provider, client, advanceTo: (ms: number) => { now = ms; } };
}

/** One assistant turn (interim at 1351 ms, final at 5690 ms), so the user turn under test is not the first turn. */
function speakAssistantTurn(client: FakeFinalOnlyClient, advanceTo: (ms: number) => void): void {
    advanceTo(1351);
    client.Emit({ Role: 'Assistant', Text: 'Hello', IsFinal: false, Kind: 'normal' });
    advanceTo(5690);
    client.Emit({ Role: 'Assistant', Text: 'Hello there', IsFinal: true, Kind: 'normal' });
}

describe('RealtimeSessionRuntime per-turn timing for final-only user transcripts (MJ#5483)', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('keeps the active call and clock across minimize and clears both on explicit hangup', async () => {
        const clock = vi.spyOn(performance, 'now').mockReturnValue(1500);
        const { runtime } = await startRecorded();
        expect(runtime.ActiveConversationId).toBe('conv-1');
        clock.mockReturnValue(3200);
        runtime.SetMinimized(true);
        expect(runtime.ActiveSessionElapsedMs).toBe(1700);
        runtime.SetMinimized(false);
        clock.mockReturnValue(5500);
        expect(runtime.ActiveSessionElapsedMs).toBe(4000);
        expect(runtime.ActiveConversationId).toBe('conv-1');
        await runtime.EndRealtimeSession();
        expect(runtime.ActiveConversationId).toBeNull();
        expect(runtime.ActiveSessionElapsedMs).toBe(0);
    });

    it('relays utteranceStartMs as null, never 0, for a user turn whose start the driver did not signal', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(37122);
        client.Emit({ Role: 'User', Text: 'Hi, I would like to apply', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        const [assistant, user] = provider.Relayed;
        expect(assistant).toEqual({ role: 'assistant', utteranceStartMs: 1351, utteranceEndMs: 5690 });
        expect(user).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 37122 });
    });

    it('relays the real start for a user turn whose start the driver signalled with the user-speech-start event', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart();
        advanceTo(37122);
        client.Emit({ Role: 'User', Text: 'Hi, I would like to apply', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 37122 });
    });

    it('keeps the first user-speech-start of a turn when the VAD fires again mid-sentence', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart();
        advanceTo(20000);
        client.SpeechStart();
        advanceTo(37122);
        client.Emit({ Role: 'User', Text: 'Hi, I paused, then went on', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[1].utteranceStartMs).toBe(8400);
    });
});

describe('RealtimeSessionRuntime per-turn timing: the user speech start keeps its own slot (MJ#5483)', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not give the user onset to the assistant turn when the user transcript arrives after the assistant final', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart();
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Sure', IsFinal: false, Kind: 'normal' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Sure, let us start', IsFinal: true, Kind: 'normal' });
        advanceTo(13000);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(3));

        expect(provider.Relayed[1]).toEqual({ role: 'assistant', utteranceStartMs: 9000, utteranceEndMs: 12000 });
        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 13000 });
    });

    it('keeps both starts when the user transcript arrives during the assistant reply', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart();
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Sure', IsFinal: false, Kind: 'normal' });
        advanceTo(9500);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Sure, let us start', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(3));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 9500 });
        expect(provider.Relayed[2]).toEqual({ role: 'assistant', utteranceStartMs: 9000, utteranceEndMs: 12000 });
    });

    it('does not move the assistant start for a VAD false positive with no user transcript', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart();
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Sure', IsFinal: false, Kind: 'normal' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Sure, let us start', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[1]).toEqual({ role: 'assistant', utteranceStartMs: 9000, utteranceEndMs: 12000 });
    });

    it('does not carry a VAD false positive onset into the next real user turn', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart(); // a cough: the provider sends an empty transcript, so nothing is relayed
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Sure', IsFinal: false, Kind: 'normal' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Sure, let us start', IsFinal: true, Kind: 'normal' });
        advanceTo(30000);
        client.SpeechStart(); // the user really speaks
        advanceTo(32000);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(3));

        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: 30000, utteranceEndMs: 32000 });
    });

    it('clears the user speech start on a continuation (replacesPrevious) so the next turn stamps its own', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8000);
        client.SpeechStart();
        advanceTo(10000);
        client.Emit({ Role: 'User', Text: 'I would like', IsFinal: true, Kind: 'normal' });
        advanceTo(11000);
        client.SpeechStart();
        advanceTo(12000);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal', ReplacesPrevious: true });
        advanceTo(20000);
        client.SpeechStart();
        advanceTo(25000);
        client.Emit({ Role: 'User', Text: 'For the nurse role', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(4));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 8000, utteranceEndMs: 10000 });
        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 12000 });
        expect(provider.Relayed[3]).toEqual({ role: 'user', utteranceStartMs: 20000, utteranceEndMs: 25000 });
    });

    it('keeps each start on a barge-in that cuts the assistant off', async () => {
        const { provider, client, advanceTo } = await startRecorded();

        advanceTo(1351);
        client.Emit({ Role: 'Assistant', Text: 'Hello', IsFinal: false, Kind: 'normal' });
        advanceTo(3000);
        client.SpeechStart();
        advanceTo(5690);
        client.Emit({ Role: 'Assistant', Text: 'Hello there', IsFinal: true, Kind: 'normal' });
        advanceTo(8000);
        client.Emit({ Role: 'User', Text: 'Sorry, one question', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[0]).toEqual({ role: 'assistant', utteranceStartMs: 1351, utteranceEndMs: 5690 });
        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 3000, utteranceEndMs: 8000 });
    });

    it('keeps a barge-in onset when the user pauses and resumes before the first transcript arrives', async () => {
        const { provider, client, advanceTo } = await startRecorded();

        advanceTo(1351);
        client.Emit({ Role: 'Assistant', Text: 'Hello, let me tell you about', IsFinal: false, Kind: 'normal' });
        advanceTo(3000);
        client.SpeechStart(); // the user cuts the assistant off
        advanceTo(3500);
        client.Emit({ Role: 'Assistant', Text: 'Hello, let me tell you about', IsFinal: true, Kind: 'normal' });
        advanceTo(5000);
        client.SpeechStart(); // the user resumes after a pause
        advanceTo(5600);
        client.Emit({ Role: 'User', Text: 'Sorry, one question', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 3000, utteranceEndMs: 5600 });
    });

    it('releases a VAD false positive onset on an empty user transcript, with no assistant turn between', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8000);
        client.SpeechStart(); // a cough
        advanceTo(8800);
        client.Emit({ Role: 'User', Text: '', IsFinal: true, Kind: 'normal' }); // the provider transcribed nothing
        advanceTo(20000);
        client.SpeechStart(); // the user really speaks
        advanceTo(24000);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 20000, utteranceEndMs: 24000 });
    });

    it('does not leave the recording-start 0 for a later unmeasured turn when the user speaks first', async () => {
        const { provider, client, advanceTo } = await startRecorded();

        advanceTo(2000);
        client.SpeechStart();
        advanceTo(4000);
        client.Emit({ Role: 'User', Text: 'Hello', IsFinal: true, Kind: 'normal' });
        advanceTo(37122);
        client.Emit({ Role: 'User', Text: 'Are you there?', IsFinal: true, Kind: 'normal' }); // no signalled onset
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[0]).toEqual({ role: 'user', utteranceStartMs: 2000, utteranceEndMs: 4000 });
        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 37122 });
    });

    it('does not give a typed turn the onset of a superseded VAD false positive', async () => {
        const { runtime, provider, client, advanceTo } = await startRecorded();
        client.GoLive();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart(); // a cough no transcript ever claims
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Sure', IsFinal: false, Kind: 'normal' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Sure, let us start', IsFinal: true, Kind: 'normal' });
        advanceTo(30000);
        runtime.SendText('I would like to apply');
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(3));

        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 30000 });
    });

    it('keeps listening and relays no user turn when a voice-only driver rejects typed input', async () => {
        const { runtime, provider, client } = await startRecorded();
        client.GoLive();
        const send = vi.spyOn(client, 'SendText').mockReturnValue(false);
        const states: string[] = [];
        const subscription = runtime.ConnectionState$.subscribe(state => states.push(state));
        runtime.SendText('Cannot be delivered');
        subscription.unsubscribe();

        expect(send).toHaveBeenCalledWith('Cannot be delivered');
        expect(states).toEqual(['listening']);
        expect(provider.Relayed).toEqual([]);
    });

    it('leaves a held onset for the spoken transcript when the user types in between', async () => {
        const { runtime, provider, client, advanceTo } = await startRecorded();
        client.GoLive();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart();
        advanceTo(9000);
        runtime.SendText('Typed note');
        advanceTo(11000);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(3));

        expect(provider.Relayed[1].utteranceStartMs).not.toBe(8400);
        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 11000 });
    });

    it('gives each user turn its own onset when a transcript arrives after the next onset', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart('item-a'); // utterance A
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Sure', IsFinal: false, Kind: 'normal' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Sure, let us start', IsFinal: true, Kind: 'normal' });
        advanceTo(12500);
        client.SpeechStart('item-b'); // utterance B, before A's transcript
        advanceTo(12700);
        client.Emit({ Role: 'Assistant', Text: 'Right', IsFinal: false, Kind: 'normal' }); // reply to B
        advanceTo(13000);
        client.Emit({ Role: 'User', Text: 'Utterance A text', IsFinal: true, Kind: 'normal', ItemId: 'item-a' });
        advanceTo(15000);
        client.Emit({ Role: 'User', Text: 'Utterance B text', IsFinal: true, Kind: 'normal', ItemId: 'item-b' });
        advanceTo(18000);
        client.Emit({ Role: 'Assistant', Text: 'Right, here is more detail', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(5));

        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 13000 });
        expect(provider.Relayed[3]).toEqual({ role: 'user', utteranceStartMs: 12500, utteranceEndMs: 15000 });
        expect(provider.Relayed[4]).toEqual({ role: 'assistant', utteranceStartMs: 12700, utteranceEndMs: 18000 });
    });

    it('keeps the first onset for an itemId when speech_started fires again for the same item after a pause', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart('item-a');
        advanceTo(10000);
        client.SpeechStart('item-a'); // mid-sentence resume with the same item id
        advanceTo(13000);
        client.Emit({ Role: 'User', Text: 'Paused then continued', IsFinal: true, Kind: 'normal', ItemId: 'item-a' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(2));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 13000 });
    });

    it('relays null for a keyed user transcript whose ItemId has no recorded onset, without reading the single slot or currentTurnStartMs', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8400);
        client.SpeechStart(); // unkeyed single-slot onset
        advanceTo(9000);
        client.Emit({ Role: 'Assistant', Text: 'Working', IsFinal: false, Kind: 'normal' }); // stamps currentTurnStartMs = 9000
        advanceTo(9500);
        client.Emit({ Role: 'User', Text: 'Keyed turn with unknown id', IsFinal: true, Kind: 'normal', ItemId: 'item-unknown' });
        advanceTo(12000);
        client.Emit({ Role: 'Assistant', Text: 'Working on that', IsFinal: true, Kind: 'normal' });
        advanceTo(14000);
        client.Emit({ Role: 'User', Text: 'Unkeyed turn claims single slot', IsFinal: true, Kind: 'normal' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(4));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 9500 });
        expect(provider.Relayed[2]).toEqual({ role: 'assistant', utteranceStartMs: 9000, utteranceEndMs: 12000 });
        expect(provider.Relayed[3]).toEqual({ role: 'user', utteranceStartMs: 8400, utteranceEndMs: 14000 });
    });

    it('deletes a keyed onset and relays null start on a ReplacesPrevious correction with an ItemId', async () => {
        const { provider, client, advanceTo } = await startRecorded();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8000);
        client.SpeechStart('item-1');
        advanceTo(10000);
        client.Emit({ Role: 'User', Text: 'I would like', IsFinal: true, Kind: 'normal', ItemId: 'item-1' });
        advanceTo(11000);
        client.SpeechStart('item-1'); // mid-sentence pause re-fires with same id
        advanceTo(12000);
        client.Emit({ Role: 'User', Text: 'I would like to apply', IsFinal: true, Kind: 'normal', ReplacesPrevious: true, ItemId: 'item-1' });
        advanceTo(15000);
        client.Emit({ Role: 'User', Text: 'Late duplicate of item-1', IsFinal: true, Kind: 'normal', ItemId: 'item-1' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(4));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: 8000, utteranceEndMs: 10000 });
        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 12000 });
        expect(provider.Relayed[3]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 15000 });
    });

    it('drops earlier unclaimed keyed onsets when a later keyed user turn is relayed, and ignores typed turns', async () => {
        const { runtime, provider, client, advanceTo } = await startRecorded();
        client.GoLive();
        speakAssistantTurn(client, advanceTo);

        advanceTo(8000);
        client.SpeechStart('item-stale'); // VAD false positive whose transcription failed
        advanceTo(10000);
        client.SpeechStart('item-real');
        advanceTo(11000);
        runtime.SendText('Typed in between');
        advanceTo(12000);
        client.Emit({ Role: 'User', Text: 'Real spoken question', IsFinal: true, Kind: 'normal', ItemId: 'item-real' });
        advanceTo(14000);
        client.Emit({ Role: 'User', Text: 'Stale item finally arrives', IsFinal: true, Kind: 'normal', ItemId: 'item-stale' });
        await vi.waitFor(() => expect(provider.Relayed).toHaveLength(4));

        expect(provider.Relayed[1]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 11000 });
        expect(provider.Relayed[2]).toEqual({ role: 'user', utteranceStartMs: 10000, utteranceEndMs: 12000 });
        expect(provider.Relayed[3]).toEqual({ role: 'user', utteranceStartMs: null, utteranceEndMs: 14000 });
    });
});
