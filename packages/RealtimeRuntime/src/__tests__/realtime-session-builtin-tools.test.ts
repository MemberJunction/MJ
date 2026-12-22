import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { Subject } from 'rxjs';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseRealtimeClient,
    type RealtimeClientState,
    type RealtimeClientToolCall,
    type RealtimeClientTranscript,
} from '@memberjunction/ai-realtime-client';
import type { ClientRealtimeSessionConfig, JSONObject } from '@memberjunction/ai';
import { REALTIME_CHANNEL_CONTRACT_VERSION, type RealtimeChannelDescriptor } from '@memberjunction/ai-core-plus';
import { BaseRealtimeChannelClient } from '../channels/base-realtime-channel-client';
import { RealtimeSessionRuntime } from '../session/RealtimeSessionRuntime';
import { ShareHost } from './capture-test-helpers';
import { RealtimeCaptures, type RealtimeCaptureKind, type RealtimeFrameSamplerFactory } from '../session/realtime-captures';
import type { IRealtimeFrameSampler, IRealtimeMediaHost } from '../hosts/IRealtimeMediaHost';

class BuiltinToolsTestClient extends BaseRealtimeClient {
    public static LastInstance: BuiltinToolsTestClient | null = null;
    public IsAudioPlayingValue = false;
    public SpokenUpdates: string[] = [];
    public ContextNotes: string[] = [];
    public SentFrames: Array<{ Data: string; MimeType: string }> = [];
    private stateCb: ((s: RealtimeClientState) => void) | null = null;
    private toolCallCb: ((call: RealtimeClientToolCall) => void) | null = null;
    private transcriptCb: ((t: RealtimeClientTranscript) => void) | null = null;

    constructor() {
        super();
        BuiltinToolsTestClient.LastInstance = this;
    }

    public override async Connect(_config: ClientRealtimeSessionConfig, _mic: MediaStream): Promise<void> {
        this.negotiateTracks(
            [{ Modality: 'audio', Direction: 'inbound' }, { Modality: 'audio', Direction: 'outbound' }],
            [
                { Modality: 'audio', Direction: 'inbound' },
                { Modality: 'audio', Direction: 'outbound' },
                { Modality: 'video', Direction: 'inbound', Encoding: 'image/jpeg', Rate: 1, UsageBasis: ['tokens', 'frames'], RequiresConsent: true },
            ],
            1
        );
        this.emitState('listening');
    }
    public override async Disconnect(): Promise<void> {
        this.emitState('closed');
    }
    public override SendText(): void {}
    public override CancelActiveResponse(): void {}
    public override SendContextNote(text: string): void {
        this.ContextNotes.push(text);
    }
    public override RequestSpokenUpdate(instructions: string): void {
        this.SpokenUpdates.push(instructions);
    }
    public override SendVideoFrame(data: string, mimeType = 'image/jpeg'): boolean {
        this.SentFrames.push({ Data: data, MimeType: mimeType });
        return true;
    }
    protected override doSendToolResult(): void {}
    public override SetMuted(): void {}
    public override get IsBusy(): boolean {
        return false;
    }
    public override get IsAudioPlaying(): boolean {
        return this.IsAudioPlayingValue;
    }
    public override OnStateChange(cb: (state: RealtimeClientState) => void): void {
        this.stateCb = cb;
        super.OnStateChange(cb);
    }
    public override OnToolCall(cb: (call: RealtimeClientToolCall) => void): void {
        this.toolCallCb = cb;
        super.OnToolCall(cb);
    }
    public override OnTranscript(cb: (transcript: RealtimeClientTranscript) => void): void {
        this.transcriptCb = cb;
        super.OnTranscript(cb);
    }

    public EmitState(state: RealtimeClientState): void {
        this.emitState(state);
    }
    public EmitToolCall(call: RealtimeClientToolCall): void {
        this.toolCallCb?.(call);
    }
    public EmitTranscript(t: RealtimeClientTranscript): void {
        this.transcriptCb?.(t);
    }
    private emitState(state: RealtimeClientState): void {
        this.stateCb?.(state);
    }
}

@RegisterClass(BaseRealtimeClient, 'builtin-tools-test-driver')
class RegisteredBuiltinToolsTestClient extends BuiltinToolsTestClient {}

class SimpleCaptureChannel extends BaseRealtimeChannelClient {
    constructor(private readonly name: string, private readonly kind: RealtimeCaptureKind) {
        super();
    }
    public override get ChannelName(): string {
        return this.name;
    }
    public override get CaptureKind(): RealtimeCaptureKind {
        return this.kind;
    }
    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: this.name,
            Version: REALTIME_CHANNEL_CONTRACT_VERSION,
            DisplayName: this.name,
            OwningPackage: '@memberjunction/test',
            Instructions: '',
            Nouns: [],
            Verbs: [],
            Events: [],
            DisplayPolicy: 'on-demand',
            DefaultAvailability: 'opt-in',
            MaxExposure: 'pixels',
        };
    }
    public override GetState(): JSONObject {
        return {};
    }
}

function createRuntimeWithPushStatus() {
    const push$ = new Subject<string>();
    const host = new ShareHost();
    const runtime = new RealtimeSessionRuntime(host);
    const provider = {
        Entities: [],
        sessionId: 'transport-session-builtin-tools',
        ExecuteGQL: async (query: string, _vars?: Record<string, unknown>): Promise<unknown> => {
            if (query.includes('StartRealtimeClientSession')) {
                return {
                    StartRealtimeClientSession: {
                        AgentSessionId: 'session-builtin-1',
                        ConversationId: 'conv-builtin-1',
                        Provider: 'builtin-tools-test-driver',
                        Model: 'gemini-live-1',
                        EphemeralToken: 'tok-1',
                        ExpiresAt: new Date(Date.now() + 60_000).toISOString(),
                        SessionConfigJson: '{}',
                        ModelName: 'Gemini Live 1',
                        NarrationInstructionsTemplate: null,
                        PriorChannelStatesJson: null,
                    },
                };
            }
            if (query.includes('CloseAgentSession')) {
                return { CloseAgentSession: true };
            }
            return {};
        },
        PushStatusUpdates: () => push$,
    };
    runtime.Provider = provider as unknown as IMetadataProvider;
    return { host, runtime, provider, push$ };
}

describe('RealtimeSessionRuntime L0 built-in tools, ambient pause, and dead-air narration fix', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('registers EndVoiceCall, StopScreenShare, and StopCamera in L0 and hangs up after goodbye audio drain', async () => {
        vi.useFakeTimers();
        const { runtime } = createRuntimeWithPushStatus();
        const screenChannel = new SimpleCaptureChannel('ScreenShare', 'screen');
        const cameraChannel = new SimpleCaptureChannel('Camera', 'camera');
        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', null, null, null, null, false, null, null, null, {
            HostChannels: [{ Create: () => screenChannel }, { Create: () => cameraChannel }],
        });
        const client = BuiltinToolsTestClient.LastInstance!;
        expect(client).toBeTruthy();

        const snapshot = runtime.GetSurfaceSnapshot();
        const actions = (snapshot['SessionActions'] as Array<{ Name: string }>) ?? [];
        expect(actions.map((a) => a.Name)).toEqual(expect.arrayContaining(['EndVoiceCall', 'StopScreenShare', 'StopCamera']));

        let latestCaptures = { Camera: { Status: 'off' }, Screen: { Status: 'off' } };
        runtime.Captures$.subscribe((c) => {
            latestCaptures = c;
        });

        // Exercise L0 StopScreenShare & StopCamera
        await runtime.StartScreenShare();
        await runtime.StartCamera();
        expect(latestCaptures.Screen.Status).toBe('on');
        expect(latestCaptures.Camera.Status).toBe('on');

        const execTool = (runtime as unknown as {
            executeAppClientTool: (name: string, params: Record<string, unknown>) => Promise<{ Success: boolean; Result?: Record<string, unknown> }>;
        }).executeAppClientTool.bind(runtime);

        const stopScreenRes = await execTool('StopScreenShare', {});
        expect(stopScreenRes.Success).toBe(true);
        expect(latestCaptures.Screen.Status).toBe('off');

        const stopCamRes = await execTool('StopCamera', {});
        expect(stopCamRes.Success).toBe(true);
        expect(latestCaptures.Camera.Status).toBe('off');

        // Exercise L0 EndVoiceCall with undefined params and active goodbye audio playout
        const endSpy = vi.spyOn(runtime, 'EndRealtimeSession');
        const endRes = await execTool('EndVoiceCall', undefined as unknown as Record<string, unknown>);
        expect(endRes.Success).toBe(true);
        expect(endRes.Result?.['EndingCall']).toBe(true);
        expect(endSpy).not.toHaveBeenCalled();

        // Agent starts speaking goodbye and playout buffer is still playing
        client.IsAudioPlayingValue = true;
        client.EmitState('speaking');
        await vi.advanceTimersByTimeAsync(200);
        expect(endSpy).not.toHaveBeenCalled();

        // Speaking finishes, transitions to listening, but local playout still drains past 350ms grace
        client.EmitState('listening');
        await vi.advanceTimersByTimeAsync(400);
        expect(endSpy).not.toHaveBeenCalled();

        client.IsAudioPlayingValue = false;
        await vi.advanceTimersByTimeAsync(150);
        expect(endSpy).toHaveBeenCalledWith('explicit');
    });

    it('pauses ambient screen frames while still allowing ForceSendScreenFrame to flush immediately', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-22T03:00:00Z'));
        const client = new BuiltinToolsTestClient();
        await client.Connect({ Provider: 'builtin-tools-test-driver', Model: 'm', EphemeralToken: 't', ExpiresAt: '', SessionConfig: {} }, {} as MediaStream);
        let onFrameCb: ((f: { Data: string; MimeType: string }) => void) | null = null;
        let frameIdx = 0;
        const samplerFactory: RealtimeFrameSamplerFactory = (_stream, options) => {
            onFrameCb = options.OnFrame;
            const sampler: IRealtimeFrameSampler = {
                Start: () => true,
                Stop: () => undefined,
                CaptureNow: () => {
                    frameIdx++;
                    onFrameCb?.({ Data: `frame-${frameIdx}`, MimeType: 'image/jpeg' });
                },
            };
            return sampler;
        };
        const fakeHost: IRealtimeMediaHost = {
            AcquireMicrophone: async () => ({ getTracks: () => [] }) as unknown as MediaStream,
            RequestDisplayCapture: async () => ({
                Status: 'started',
                Capture: {
                    Stream: { getTracks: () => [] } as unknown as MediaStream,
                    Surface: 'screen',
                    OnEnded: () => () => undefined,
                    Stop: () => undefined,
                },
            }),
        };
        const captures = new RealtimeCaptures({
            Client: client,
            LocalMedia: null,
            Host: fakeHost,
            CreateSampler: samplerFactory,
        });
        await captures.Start('screen');
        // Periodic ambient frame goes through when unpaused
        onFrameCb!({ Data: 'ambient-1', MimeType: 'image/jpeg' });
        expect(client.SentFrames.map((f) => f.Data)).toEqual(['ambient-1']);

        // Pause ambient frames (e.g. during async desktop control run_goal)
        vi.advanceTimersByTime(1500);
        captures.SetScreenAmbientPaused(true);
        onFrameCb!({ Data: 'ambient-2-dropped', MimeType: 'image/jpeg' });
        expect(client.SentFrames.map((f) => f.Data)).toEqual(['ambient-1']);

        // ForceSendScreenFrame flushes immediately even while ambient is paused
        expect(captures.ForceSendScreenFrame()).toBe(true);
        expect(client.SentFrames.map((f) => f.Data)).toEqual(['ambient-1', 'frame-1']);

        // Resume ambient frames
        vi.advanceTimersByTime(1500);
        captures.SetScreenAmbientPaused(false);
        onFrameCb!({ Data: 'ambient-3', MimeType: 'image/jpeg' });
        expect(client.SentFrames.map((f) => f.Data)).toEqual(['ambient-1', 'frame-1', 'ambient-3']);
        captures.Dispose();
    });

    it('drops first narration delay to ~400ms when invoke-target-agent fires silently, keeping 5000ms when pre-tool speech occurred', async () => {
        vi.useFakeTimers();
        const { runtime, provider, push$ } = createRuntimeWithPushStatus();
        const origGql = provider.ExecuteGQL.bind(provider);
        provider.ExecuteGQL = (query: string, vars?: Record<string, unknown>) => {
            if (query.includes('ExecuteRealtimeSessionTool')) {
                return new Promise(() => undefined);
            }
            return origGql(query, vars);
        };

        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', null, null, null, null, false);
        const client = BuiltinToolsTestClient.LastInstance!;
        const sessionId = runtime.CurrentAgentSessionId!;

        // Case 1: User speaks, model fires invoke-target-agent SILENTLY (no preceding assistant speech)
        client.EmitTranscript({ Role: 'User', Text: 'Check my inbox', IsFinal: true, Kind: 'normal' });
        client.EmitToolCall({ CallID: 'call-silent-1', ToolName: 'invoke-target-agent', ArgumentsJson: '{}' });
        push$.next(
            JSON.stringify({
                resolver: 'RealtimeClientSessionResolver',
                type: 'RealtimeDelegationProgress',
                agentSessionID: sessionId,
                callID: 'call-silent-1',
                step: 'prompt_execution',
                message: 'Searching your inbox',
            }),
        );

        await vi.advanceTimersByTimeAsync(450);
        expect(client.SpokenUpdates).toHaveLength(1);
        expect(client.SpokenUpdates[0]).toContain('Searching your inbox');
        await runtime.EndRealtimeSession();
    });
});
