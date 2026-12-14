import { describe, it, expect, beforeEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { ClientRealtimeSessionConfig } from '@memberjunction/ai';
import {
    BaseRealtimeClient,
    type RealtimeClientError,
    type RealtimeClientState,
    type RealtimeClientToolCall,
    type RealtimeClientTranscript,
    type RealtimeClientUsage,
} from '@memberjunction/ai-realtime-client';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    RealtimeSessionRuntime,
    type IRealtimeMediaHost,
    type RealtimeConnectionState,
    type StartRealtimeClientSessionResult,
} from '../index';

let lastThinkingDriver: ThinkingIndicatorTestClient | null = null;

@RegisterClass(BaseRealtimeClient, 'thinking-indicator-test-driver')
class ThinkingIndicatorTestClient extends BaseRealtimeClient {
    private stateHandler: ((s: RealtimeClientState) => void) | null = null;
    private toolCallHandler: ((c: RealtimeClientToolCall) => void) | null = null;
    public SentTexts: string[] = [];
    public ToolResults: Array<{ CallID: string; ResultJson: string }> = [];

    constructor() {
        super();
        lastThinkingDriver = this;
    }

    public override SendToolResult(callId: string, resultJson: string): void {
        this.ToolResults.push({ CallID: callId, ResultJson: resultJson });
    }

    public async Connect(_config: ClientRealtimeSessionConfig, _micStream: MediaStream): Promise<void> {
        this.stateHandler?.('listening');
    }

    public SendText(text: string): void {
        this.SentTexts.push(text);
    }

    public CancelActiveResponse(): void {}
    public SendContextNote(_text: string): void {}
    public RequestSpokenUpdate(_instructions: string): void {}
    public SetMuted(_muted: boolean): void {}

    public async Disconnect(): Promise<void> {
        this.stateHandler?.('closed');
    }

    public get IsBusy(): boolean {
        return false;
    }

    public get IsAudioPlaying(): boolean {
        return false;
    }

    public OnTranscript(_handler: (t: RealtimeClientTranscript) => void): void {}

    public OnToolCall(handler: (c: RealtimeClientToolCall) => void): void {
        this.toolCallHandler = handler;
    }

    public OnStateChange(handler: (s: RealtimeClientState) => void): void {
        this.stateHandler = handler;
    }

    public OnError(_handler: (e: RealtimeClientError) => void): void {}
    public OnInterruption(_handler: () => void): void {}
    public OnUserSpeechStart(_handler: (itemId?: string) => void): void {}
    public OnUsage(_handler: (u: RealtimeClientUsage) => void): void {}

    public EmitResponseActivity(active: boolean): void {
        this.emitResponseActivity(active);
    }

    public EmitToolCall(call: RealtimeClientToolCall): void {
        this.toolCallHandler?.(call);
    }
}

class FakeGraphQLProvider {
    public readonly Entities: unknown[] = [];
    public readonly sessionId = 'thinking-indicator-session';
    public async ExecuteGQL(_query: string): Promise<unknown> {
        return {};
    }
    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

function makeMediaHost(): IRealtimeMediaHost {
    return {
        AcquireMicrophone: async () => ({
            getTracks: () => [],
            getAudioTracks: () => [],
        }) as unknown as MediaStream,
        ReleaseMicrophone: async () => undefined,
        CreateRecorder: () => null,
    };
}

function makeMintResult(): StartRealtimeClientSessionResult {
    return {
        AgentSessionId: '00000000-0000-0000-0000-000000000199',
        ConversationId: '00000000-0000-0000-0000-000000000198',
        Provider: 'thinking-indicator-test-driver',
        Model: 'gpt-realtime',
        EphemeralToken: 'ek_test',
        ExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        SessionConfigJson: JSON.stringify({ instructions: 'Listen quietly.' }),
        ModelName: 'GPT Realtime',
        NarrationInstructionsTemplate: null,
        PriorChannelStatesJson: null,
        OutputMode: 'listen-only',
        ToolPolicy: 'read-only',
    };
}

describe('RealtimeSessionRuntime internal thinking indicator', () => {
    beforeEach(() => {
        lastThinkingDriver = null;
    });

    function trackState(runtime: RealtimeSessionRuntime): { latest: () => RealtimeConnectionState; stop: () => void } {
        let current: RealtimeConnectionState = 'closed';
        const sub = runtime.ConnectionState$.subscribe((state) => {
            current = state;
        });
        return {
            latest: () => current,
            stop: () => sub.unsubscribe(),
        };
    }

    it('transitions ConnectionState$ to thinking on response activity and restores listening when done', async () => {
        const runtime = new RealtimeSessionRuntime(makeMediaHost());
        runtime.Provider = new FakeGraphQLProvider() as unknown as IMetadataProvider;
        const state = trackState(runtime);

        await runtime.StartRealtimeSessionFromResult(makeMintResult(), { outputMode: 'listen-only' });
        expect(state.latest()).toBe('listening');

        lastThinkingDriver?.EmitResponseActivity(true);
        expect(state.latest()).toBe('thinking');

        lastThinkingDriver?.EmitResponseActivity(false);
        expect(state.latest()).toBe('listening');

        state.stop();
        await runtime.EndRealtimeSession('explicit');
    });

    it('enters thinking immediately when SendText is invoked', async () => {
        const runtime = new RealtimeSessionRuntime(makeMediaHost());
        runtime.Provider = new FakeGraphQLProvider() as unknown as IMetadataProvider;
        const state = trackState(runtime);

        await runtime.StartRealtimeSessionFromResult(makeMintResult(), { outputMode: 'listen-only' });
        expect(state.latest()).toBe('listening');

        runtime.SendText('Check Q4 renewal dates');
        expect(lastThinkingDriver?.SentTexts).toEqual(['Check Q4 renewal dates']);
        expect(state.latest()).toBe('thinking');

        lastThinkingDriver?.EmitResponseActivity(false);
        expect(state.latest()).toBe('listening');

        state.stop();
        await runtime.EndRealtimeSession('explicit');
    });

    it('tracks in-flight client tools on InFlightClientTools$ and enters thinking while executing', async () => {
        const runtime = new RealtimeSessionRuntime(makeMediaHost());
        runtime.Provider = new FakeGraphQLProvider() as unknown as IMetadataProvider;
        const state = trackState(runtime);

        let resolveTool!: (val: string) => void;
        const toolPromise = new Promise<string>((resolve) => {
            resolveTool = resolve;
        });

        runtime.RegisterClientToolHandler('Cards_', async () => toolPromise);

        const observedTools: string[][] = [];
        const sub = runtime.InFlightClientTools$.subscribe((tools) => observedTools.push([...tools]));

        await runtime.StartRealtimeSessionFromResult(makeMintResult(), { outputMode: 'listen-only' });
        expect(state.latest()).toBe('listening');

        lastThinkingDriver?.EmitToolCall({
            CallID: 'call-1',
            ToolName: 'Cards_ShowCard',
            ArgumentsJson: JSON.stringify({ title: 'Test card' }),
        });

        expect(state.latest()).toBe('thinking');
        expect(observedTools[observedTools.length - 1]).toEqual(['Cards_ShowCard']);

        resolveTool(JSON.stringify({ ok: true }));
        await new Promise((r) => setTimeout(r, 0));

        expect(lastThinkingDriver?.ToolResults).toEqual([{ CallID: 'call-1', ResultJson: JSON.stringify({ ok: true }) }]);
        expect(observedTools[observedTools.length - 1]).toEqual([]);
        expect(state.latest()).toBe('listening');

        sub.unsubscribe();
        state.stop();
        await runtime.EndRealtimeSession('explicit');
    });
});
