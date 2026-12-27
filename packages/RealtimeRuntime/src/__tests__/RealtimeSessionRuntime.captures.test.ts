import { describe, it, expect, vi, afterEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { BaseRealtimeClient, type VideoSourceState } from '@memberjunction/ai-realtime-client';
import type { ClientRealtimeSessionConfig } from '@memberjunction/ai';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    REALTIME_CHANNEL_CONTRACT_VERSION,
    type RealtimeChannelDescriptor,
    type RealtimeChannelDisplayPolicy,
    type RealtimeSessionClientPolicy,
    type ResolvedRealtimeChannel,
} from '@memberjunction/ai-core-plus';
import {
    BaseRealtimeChannelClient,
    RealtimeSessionRuntime,
    REALTIME_CAPTURES_OFF,
    REALTIME_CAPTURE_OFFERS_NONE,
    REALTIME_CAPTURE_SOURCE_IDS,
    type RealtimeCaptureKind,
    type RealtimeCaptureOffers,
    type RealtimeCaptureStates,
    type RealtimeChannelContext,
    type IRealtimeMediaHost,
    type RealtimeSessionStartOptions,
    type StartRealtimeClientSessionResult,
} from '../index';
import { ShareHost, VideoClient } from './capture-test-helpers';

/** A video model's driver: it negotiates audio and inbound video when it connects. */
@RegisterClass(BaseRealtimeClient, 'capture-provider')
class CaptureProviderClient extends VideoClient {
    public override async Connect(_config: ClientRealtimeSessionConfig, _micStream: MediaStream): Promise<void> {
        this.Negotiate(true);
    }
}

/** An audio-only model's driver: it negotiates no video. */
@RegisterClass(BaseRealtimeClient, 'audio-only-provider')
class AudioOnlyProviderClient extends VideoClient {
    public override async Connect(_config: ClientRealtimeSessionConfig, _micStream: MediaStream): Promise<void> {
        this.Negotiate(false);
    }
}

/**
 * A video model's driver that reports the call live once connected, as a real driver does when its connection opens, so
 * a channel the agent opens mid-call is told the session started. Like the others it requests no video at connect: no
 * channel open at the start sources any.
 */
@RegisterClass(BaseRealtimeClient, 'live-capture-provider')
class LiveCaptureProviderClient extends VideoClient {
    public override async Connect(_config: ClientRealtimeSessionConfig, _micStream: MediaStream): Promise<void> {
        this.Negotiate(true);
        this.emitStateChange('listening');
    }
}

/** A chart the agent can look at, shown through the base class's visual perception; the agent opens it mid-call. */
class PictureChannel extends BaseRealtimeChannelClient {
    public Picture = 'picture-1';
    public get ChannelName(): string {
        return 'Picture';
    }
    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: 'Picture',
            Version: REALTIME_CHANNEL_CONTRACT_VERSION,
            DisplayName: 'Sales chart',
            Instructions: 'A chart the agent can look at.',
            Nouns: [],
            Verbs: [],
            DisplayPolicy: 'on-demand',
            DefaultAvailability: 'opt-in',
            MaxExposure: 'pixels',
        };
    }
    protected override OnInitialize(): void {
        this.EnableVisualPerception({ GetLatestFrame: async () => this.Picture });
    }
    /** The chart changed in front of the user. */
    public Show(picture: string): Promise<void> {
        this.Picture = picture;
        return this.NotifyVisualChange();
    }
    /** The session's client, as the channel reaches it. */
    public get SessionClient(): VideoClient {
        const client = this.Context?.Client;
        if (!(client instanceof VideoClient)) {
            throw new Error('the channel has no video client');
        }
        return client;
    }
}

/** A channel that fronts a capture, as the Camera and Screen Share channels do. */
class CaptureChannel extends BaseRealtimeChannelClient {
    public Opened = 0;
    constructor(
        private readonly key: string,
        private readonly kind: RealtimeCaptureKind,
        private readonly display: RealtimeChannelDisplayPolicy = 'on-demand'
    ) {
        super();
    }
    public get ChannelName(): string {
        return this.key;
    }
    public override get CaptureKind(): RealtimeCaptureKind {
        return this.kind;
    }
    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: this.key,
            Version: REALTIME_CHANNEL_CONTRACT_VERSION,
            DisplayName: this.key,
            Instructions: `Shows the agent the user's ${this.kind}.`,
            Nouns: [],
            Verbs: [],
            DisplayPolicy: this.display,
            DefaultAvailability: 'opt-in',
            MaxExposure: 'pixels',
        };
    }
    protected override OnOpen(): void {
        this.Opened++;
    }
    public get ContextForTest(): RealtimeChannelContext | null {
        return this.Context;
    }
}

/** Answers the mint with the capture provider and, when set, a server policy. */
class MintProvider {
    public readonly sessionId = 'transport-session-1';
    public readonly Entities: unknown[] = [];
    public Policy: RealtimeSessionClientPolicy | null = null;
    /** The realtime driver the mint names. */
    public Driver = 'capture-provider';
    public async ExecuteGQL(query: string): Promise<unknown> {
        if (!query.includes('mutation StartRealtimeClientSession')) {
            return {};
        }
        const result: StartRealtimeClientSessionResult = {
            AgentSessionId: 'session-1',
            ConversationId: 'conv-1',
            Provider: this.Driver,
            Model: 'video-model',
            EphemeralToken: 'token',
            ExpiresAt: '2030-01-01T00:00:00Z',
            SessionConfigJson: '{}',
            ModelName: 'Video Model',
            NarrationInstructionsTemplate: null,
            PriorChannelStatesJson: null,
        };
        if (this.Policy && query.includes('ClientPolicyJson')) {
            result.ClientPolicyJson = JSON.stringify(this.Policy);
        }
        return { StartRealtimeClientSession: result };
    }
    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

/** The server's resolved entry for a capture channel. */
function resolved(key: string, overrides: Partial<ResolvedRealtimeChannel> = {}): ResolvedRealtimeChannel {
    return { Key: key, DisplayPolicy: 'on-demand', MaxExposure: 'pixels', Exposure: 'pixels', Source: 'host', ...overrides };
}

/**
 * A session with the given channels. The host is a {@link ShareHost} (camera and screen sharing) unless the test gives
 * the runtime another one, built on the same fakes.
 */
function build(channels: BaseRealtimeChannelClient[] = [], mediaHost?: (host: ShareHost) => IRealtimeMediaHost) {
    const host = new ShareHost();
    const runtime = new RealtimeSessionRuntime(mediaHost ? mediaHost(host) : host);
    const provider = new MintProvider();
    runtime.Provider = provider as unknown as IMetadataProvider;
    const captures: RealtimeCaptureStates[] = [];
    runtime.Captures$.subscribe((c) => captures.push(c));
    let sources: readonly VideoSourceState[] = [];
    runtime.VideoSources$.subscribe((s) => (sources = s));
    const used: string[] = [];
    runtime.ChannelActivity$.subscribe((c) => used.push(c.ChannelName));
    const offers: RealtimeCaptureOffers[] = [];
    runtime.CaptureOffers$.subscribe((o) => offers.push(o));
    const start = (options: RealtimeSessionStartOptions = {}) =>
        runtime.StartRealtimeSession('agent-1', null, null, 'Sage', null, null, null, null, false, null, null, null, {
            HostChannels: channels.map((channel) => ({ Create: () => channel })),
            ...options,
        });
    return { host, runtime, provider, captures, used, offers, start, sources: () => sources };
}

describe('RealtimeSessionRuntime camera and screen share', () => {
    afterEach(() => vi.restoreAllMocks());

    it('has neither outside a session, and says so when asked to start one', async () => {
        const { runtime, captures } = build();
        expect(captures).toEqual([REALTIME_CAPTURES_OFF]);
        expect(await runtime.StartCamera()).toEqual({ Status: 'failed', Failure: 'no-session', Message: 'There is no call to share with.' });
        expect(await runtime.StartScreenShare()).toMatchObject({ Status: 'failed', Failure: 'no-session' });
    });

    it('starts the camera through the host controller and lists it as its channel\'s source', async () => {
        const camera = new CaptureChannel('Camera', 'camera');
        const { host, runtime, captures, start, sources } = build([camera]);
        await start();
        const controller = host.Controllers[0];
        const state = await runtime.StartCamera('cam-1');
        expect(state).toEqual({ Status: 'on', Stream: controller.CameraStream, DeviceID: 'cam-1', Devices: [] });
        expect(captures[captures.length - 1].Camera.Status).toBe('on');
        expect(controller.StartCalls).toContainEqual(['camera', 'cam-1']);
        expect(sources().map((s) => ({ SourceID: s.SourceID, ChannelKey: s.ChannelKey, Enabled: s.Enabled }))).toEqual([
            { SourceID: 'capture:camera', ChannelKey: 'Camera', Enabled: true },
        ]);
        await runtime.EndRealtimeSession();
    });

    it('moves the camera to another device through the host controller, and moves nothing outside a call', async () => {
        const { host, runtime, start } = build([new CaptureChannel('Camera', 'camera')]);
        expect(await runtime.SwitchCamera('cam-2')).toMatchObject({ Status: 'failed', Failure: 'no-session' });
        await start();
        await runtime.StartCamera('cam-1');
        expect(await runtime.SwitchCamera('cam-2')).toMatchObject({ Status: 'on', DeviceID: 'cam-2' });
        expect(host.Controllers[0].SwitchCalls).toEqual(['cam-2']);
        await runtime.EndRealtimeSession();
    });

    it('shares a screen through the host, and stops it on request', async () => {
        const { host, runtime, captures, start } = build([new CaptureChannel('ScreenShare', 'screen')]);
        await start();
        expect(await runtime.StartScreenShare({ PreferredSurface: 'tab' })).toMatchObject({ Status: 'on', Surface: 'window' });
        expect(host.Requests).toEqual([{ PreferredSurface: 'tab' }]);
        runtime.StopScreenShare();
        expect(captures[captures.length - 1].Screen).toEqual({ Status: 'off' });
        await runtime.EndRealtimeSession();
    });

    it('lets the user pick the source the agent sees, and lets the call decide again', async () => {
        const { runtime, start, sources } = build([new CaptureChannel('Camera', 'camera'), new CaptureChannel('ScreenShare', 'screen')]);
        expect(runtime.SelectVideoSource('capture:camera')).toBe(false);
        await start();
        await runtime.StartCamera();
        await runtime.StartScreenShare();
        const seen = () => sources().filter((s) => s.Active).map((s) => s.SourceID);
        expect(seen()).toEqual(['capture:screen']);
        expect(runtime.SelectVideoSource('capture:camera')).toBe(true);
        expect(seen()).toEqual(['capture:camera']);
        expect(sources().find((s) => s.SourceID === 'capture:camera')?.Picked).toBe(true);
        expect(runtime.SelectVideoSource(null)).toBe(true);
        expect(seen()).toEqual(['capture:screen']);
        expect(sources().some((s) => s.Picked)).toBe(false);
        expect(runtime.SelectVideoSource('ghost')).toBe(false);
        await runtime.EndRealtimeSession();
    });

    it('stops both when the session ends, before releasing the controller', async () => {
        const { host, runtime, captures, start, sources } = build([new CaptureChannel('Camera', 'camera'), new CaptureChannel('ScreenShare', 'screen')]);
        await start();
        await runtime.StartCamera();
        await runtime.StartScreenShare();
        const controller = host.Controllers[0];
        await runtime.EndRealtimeSession();
        expect(captures[captures.length - 1]).toEqual(REALTIME_CAPTURES_OFF);
        expect(controller.StopCalls).toContain('camera');
        expect(controller.Disposed).toBe(true);
        expect(sources()).toEqual([]);
        expect(await runtime.StartCamera()).toMatchObject({ Failure: 'no-session' });
    });

    describe('what the call offers', () => {
        const both = () => [new CaptureChannel('Camera', 'camera'), new CaptureChannel('ScreenShare', 'screen')];

        it('offers the camera and a share while the call is on, its channels are in it and the model takes video', async () => {
            const { runtime, offers, start } = build(both());
            expect(offers).toEqual([REALTIME_CAPTURE_OFFERS_NONE]);
            await start();
            expect(offers.at(-1)).toEqual({ Camera: true, Screen: true });
            await runtime.EndRealtimeSession();
            expect(offers.at(-1)).toEqual(REALTIME_CAPTURE_OFFERS_NONE);
        });

        it('advertises a temporary client action only for the lifetime of its grant', async () => {
            const { runtime, start } = build(both());
            await start();
            runtime.RegisterAppClientTools([{ Name: 'Internal', Handler: vi.fn() }]);
            runtime.RegisterAppClientTools([{
                Name: 'Granted', Description: 'During consent', Handler: vi.fn(), IncludeInSurfaceSnapshot: true,
            }], 'grant');
            expect(runtime.GetSurfaceSnapshot().SessionActions).toContainEqual({ Name: 'Granted', Description: 'During consent' });
            runtime.UnregisterAppClientTools('grant');
            expect(runtime.GetSurfaceSnapshot().SessionActions ?? []).not.toContainEqual({ Name: 'Granted', Description: 'During consent' });
            await runtime.EndRealtimeSession();
        });

        it('offers neither without its channel', async () => {
            const { runtime, offers, start } = build([new CaptureChannel('Camera', 'camera')]);
            await start();
            expect(offers.at(-1)).toEqual({ Camera: true, Screen: false });
            expect(runtime.GetSurfaceSnapshot()).not.toHaveProperty('ScreenShare');
            await runtime.EndRealtimeSession();
        });

        it('offers a tour a single screen request without starting capture or overriding a declined request', async () => {
            const { runtime, start, captures } = build(both());
            await start();
            expect(runtime.GetSurfaceSnapshot().ScreenShare).toEqual({ ChannelKey: 'ScreenShare', CanRequest: true, IsSending: false });
            await runtime.OpenChannel('ScreenShare', { reason: 'Follow this tour' });
            expect(captures.at(-1)?.Screen.Status).toBe('off');
            expect(runtime.GetSurfaceSnapshot().ScreenShare).toMatchObject({ CanRequest: false, IsSending: false });
            await runtime.EndRealtimeSession();
            expect(runtime.GetSurfaceSnapshot()).not.toHaveProperty('ScreenShare');
        });

        it('reports screen visibility only when the arbiter and user allow it', async () => {
            const { runtime, start, host } = build(both());
            await start();
            await runtime.StartCamera();
            expect(runtime.GetSurfaceSnapshot().ScreenShare).toMatchObject({ CanRequest: false, IsSending: false });
            await runtime.StartScreenShare();
            expect(runtime.GetSurfaceSnapshot().ScreenShare).toMatchObject({ CanRequest: false, IsSending: false });
            host.Samplers[1].Push('pixels');
            expect(runtime.GetSurfaceSnapshot().ScreenShare).toMatchObject({ CanRequest: false, IsSending: true });
            runtime.SelectVideoSource(REALTIME_CAPTURE_SOURCE_IDS.camera);
            expect(runtime.GetSurfaceSnapshot().ScreenShare).toMatchObject({ CanRequest: false, IsSending: false });
            runtime.SetUserChannelExposure('ScreenShare', 'state');
            expect(runtime.GetSurfaceSnapshot()).not.toHaveProperty('ScreenShare');
            await runtime.EndRealtimeSession();
        });

        it('tracks accepted frames, stalls and recovery without exposing frame content', async () => {
            const { runtime, start, host, sources } = build(both());
            await start();
            vi.useFakeTimers();
            try {
                await runtime.StartScreenShare();
                expect(sources()[0]).toMatchObject({ Delivery: 'waiting', FramesSent: 0 });
                const sampler = host.Samplers[0];
                sampler.Push('private-frame');
                expect(sources()[0]).toMatchObject({ Delivery: 'transmitting', FramesSent: 1 });
                vi.advanceTimersByTime(6000);
                expect(runtime.GetSurfaceSnapshot().Media).toMatchObject({ Screen: 'stalled' });
                expect(runtime.GetSurfaceSnapshot().ScreenShare).toMatchObject({ IsSending: false });
                sampler.Push('private-frame-2');
                expect(sources()[0]).toMatchObject({ Delivery: 'transmitting', FramesSent: 2 });
                expect(JSON.stringify(runtime.GetSurfaceSnapshot())).not.toContain('private-frame');
                runtime.SetUserChannelExposure('ScreenShare', 'state');
                runtime.SetUserChannelExposure('ScreenShare', 'pixels');
                expect(sources()[0]).toMatchObject({ Delivery: 'waiting' });
            } finally {
                vi.useRealTimers();
                await runtime.EndRealtimeSession();
            }
        });

        it('keeps screen delivery transmitting across skipped unchanged frames and sends immediately on ForceSendScreenFrame', async () => {
            const { runtime, start, host, sources } = build(both());
            await start();
            vi.useFakeTimers();
            try {
                await runtime.StartScreenShare();
                const sampler = host.Samplers[0];
                sampler.NextFrame = 'idle-frame';
                sampler.Push('idle-frame');
                expect(sources()[0]).toMatchObject({ Delivery: 'transmitting', FramesSent: 1 });
                const firstFrameAt = sources()[0].LastFrameAt;

                vi.advanceTimersByTime(3000);
                sampler.Push('idle-frame');
                vi.advanceTimersByTime(3000);
                sampler.Push('idle-frame');
                expect(sources()[0]).toMatchObject({ Delivery: 'transmitting', FramesSent: 1, LastFrameAt: firstFrameAt });

                expect(runtime.ForceSendScreenFrame()).toBe(true);
                expect(sources()[0]).toMatchObject({ Delivery: 'transmitting', FramesSent: 2 });
            } finally {
                vi.useRealTimers();
                await runtime.EndRealtimeSession();
            }
        });

        it('honors a platform probe even when the host implements the picker', async () => {
            const { runtime, start, offers } = build(both(), host => Object.assign(host, { SupportsCapture: () => false }));
            await start();
            expect(offers.at(-1)).toEqual(REALTIME_CAPTURE_OFFERS_NONE);
            expect(await runtime.StartScreenShare()).toMatchObject({ Failure: 'unsupported' });
            expect(runtime.GetSurfaceSnapshot()).not.toHaveProperty('ScreenShare');
            await runtime.EndRealtimeSession();
        });

        it('offers nothing on a model that takes no video', async () => {
            const { runtime, provider, offers, start } = build(both());
            provider.Driver = 'audio-only-provider';
            await start();
            expect(offers).toEqual([REALTIME_CAPTURE_OFFERS_NONE]);
            await runtime.EndRealtimeSession();
        });

        it('offers no share on a host that cannot share a screen', async () => {
            const cameraOnly = (host: ShareHost): IRealtimeMediaHost => ({
                AcquireMicrophone: () => host.AcquireMicrophone(),
                CreateLocalMediaController: () => host.CreateLocalMediaController(),
            });
            const { runtime, offers, start } = build(both(), cameraOnly);
            await start();
            expect(offers.at(-1)).toEqual({ Camera: true, Screen: false });
            await runtime.EndRealtimeSession();
        });

        it("offers no capture the server's policy refuses", async () => {
            const { runtime, provider, offers, start } = build(both());
            provider.Policy = {
                Version: 1,
                Channels: [resolved('Camera', { Exposure: 'state' }), resolved('ScreenShare')],
            };
            await start();
            expect(offers.at(-1)).toEqual({ Camera: false, Screen: true });
            await runtime.EndRealtimeSession();
        });
    });

    describe("the capture's channel", () => {
        it('refuses a capture whose channel is not in the call, before asking for the camera or a screen', async () => {
            const { host, runtime, start } = build();
            await start();
            expect(await runtime.StartCamera()).toEqual({ Status: 'failed', Failure: 'policy', Message: 'The camera is not part of this call.' });
            expect(await runtime.StartScreenShare()).toEqual({ Status: 'failed', Failure: 'policy', Message: 'Screen sharing is not part of this call.' });
            expect(host.Controllers[0].StartCalls.filter(([kind]) => kind === 'camera')).toEqual([]);
            expect(host.Requests).toEqual([]);
            await runtime.EndRealtimeSession();
        });

        it('opens an on-demand channel when its capture starts, so its surface shows, and once only', async () => {
            const camera = new CaptureChannel('Camera', 'camera');
            const { runtime, used, start } = build([camera]);
            await start();
            expect(runtime.AdvertisedChannels).toEqual([camera]);
            await runtime.StartCamera();
            expect(runtime.ActiveChannels).toEqual([camera]);
            expect(camera.Opened).toBe(1);
            expect(used).toEqual(['Camera']);
            await runtime.StartCamera();
            expect(camera.Opened).toBe(1);
            await runtime.EndRealtimeSession();
        });

        it('counts an open channel as used when its capture starts', async () => {
            const screen = new CaptureChannel('ScreenShare', 'screen', 'open-on-start');
            const { runtime, used, start } = build([screen]);
            await start();
            expect(runtime.ActiveChannels).toEqual([screen]);
            await runtime.StartScreenShare();
            expect(used).toEqual(['ScreenShare']);
            await runtime.EndRealtimeSession();
        });

        it("refuses a capture the server's policy keeps from the agent, with its reason, and leaves its channel closed", async () => {
            const camera = new CaptureChannel('Camera', 'camera');
            const { host, runtime, provider, used, start } = build([camera]);
            provider.Policy = {
                Version: 1,
                Channels: [
                    resolved('Camera', {
                        Exposure: 'state',
                        ExposureLimits: [{ Source: 'zero-data-retention', Level: 'state', Reason: 'the model for this session does not declare zero data retention' }],
                    }),
                ],
            };
            await start();
            expect(await runtime.StartCamera()).toEqual({
                Status: 'failed',
                Failure: 'policy',
                Message: 'This call cannot show the agent your camera: the model for this session does not declare zero data retention.',
            });
            expect(host.Controllers[0].StartCalls.filter(([kind]) => kind === 'camera')).toEqual([]);
            expect(runtime.AdvertisedChannels).toEqual([camera]);
            expect(camera.Opened).toBe(0);
            expect(used).toEqual([]);
            await runtime.EndRealtimeSession();
        });

        it("starts the camera when the user has hidden the channel from the agent, but sends no frames until they show it", async () => {
            const { runtime, start, sources } = build([new CaptureChannel('Camera', 'camera')]);
            await start();
            runtime.SetUserChannelExposure('Camera', 'state');
            expect(await runtime.StartCamera()).toMatchObject({ Status: 'on' });
            expect(sources()[0]).toMatchObject({ SourceID: 'capture:camera', Enabled: false });
            expect(runtime.SetVideoSourceEnabled('capture:camera', true)).toBe(true);
            expect(sources()[0].Enabled).toBe(true);
            expect(runtime.GetChannelExposure('Camera')).toBe('pixels');
            await runtime.EndRealtimeSession();
        });

        it("gives a capture channel the captures, and the user's clicks on its surface, through its context", async () => {
            const camera = new CaptureChannel('Camera', 'camera', 'open-on-start');
            const { runtime, start } = build([camera]);
            await start();
            const ctx = camera.ContextForTest;
            const seen: string[] = [];
            ctx?.Captures$?.subscribe((c) => seen.push(c.Camera.Status));
            expect(await ctx?.StartCapture?.('camera')).toMatchObject({ Status: 'on' });
            ctx?.StopCapture?.('camera');
            expect(seen).toEqual(['off', 'starting', 'on', 'off']);
            expect(await ctx?.StartCapture?.('screen')).toMatchObject({ Status: 'failed', Failure: 'policy' });
            await runtime.EndRealtimeSession();
        });

        it("gives a capture channel the session's video sources through its context, with the ones the model is sent (#5373)", async () => {
            const camera = new CaptureChannel('Camera', 'camera', 'open-on-start');
            const { runtime, start } = build([camera, new CaptureChannel('ScreenShare', 'screen')]);
            await start();
            let sent: string[] = [];
            camera.ContextForTest?.VideoSources$?.subscribe((sources) => (sent = sources.filter((s) => s.Enabled && s.Active).map((s) => s.SourceID)));
            expect(sent).toEqual([]);
            await runtime.StartCamera();
            expect(sent).toEqual([REALTIME_CAPTURE_SOURCE_IDS.camera]);
            // The test model takes one video stream: a screen share started after the camera is the one it is sent.
            await runtime.StartScreenShare();
            expect(sent).toEqual([REALTIME_CAPTURE_SOURCE_IDS.screen]);
            runtime.SelectVideoSource(REALTIME_CAPTURE_SOURCE_IDS.camera);
            expect(sent).toEqual([REALTIME_CAPTURE_SOURCE_IDS.camera]);
            await runtime.EndRealtimeSession();
        });

        it('names the captures on the video sources by fixed ids', () => {
            expect(REALTIME_CAPTURE_SOURCE_IDS).toEqual({ camera: 'capture:camera', screen: 'capture:screen' });
            expect(Object.isFrozen(REALTIME_CAPTURE_SOURCE_IDS)).toBe(true);
        });

        it("hides a running capture from the agent when the user lowers its channel's exposure, and keeps it running", async () => {
            const { runtime, start, sources, captures } = build([new CaptureChannel('Camera', 'camera')]);
            await start();
            await runtime.StartCamera();
            runtime.SetUserChannelExposure('Camera', 'state');
            expect(sources()[0].Enabled).toBe(false);
            expect(captures[captures.length - 1].Camera.Status).toBe('on');
            runtime.SetUserChannelExposure('Camera', undefined);
            expect(sources()[0].Enabled).toBe(true);
            await runtime.EndRealtimeSession();
        });
    });

    describe("the host's camera check", () => {
        it("holds the call's first camera start for the user's check, with its channel open, and shows the agent the camera on confirm", async () => {
            const camera = new CaptureChannel('Camera', 'camera');
            const { host, runtime, captures, start, sources } = build([camera]);
            await start({ CameraCheck: true });
            const controller = host.Controllers[0];
            expect(await runtime.StartCamera('cam-1')).toEqual({ Status: 'starting', Checking: true, Stream: controller.CameraStream, DeviceID: 'cam-1', Devices: [] });
            expect(controller.StartCalls).toContainEqual(['camera', 'cam-1']);
            expect(camera.Opened).toBe(1);
            expect(sources()).toEqual([]);
            expect(runtime.ConfirmCamera()).toEqual({ Status: 'on', Stream: controller.CameraStream, DeviceID: 'cam-1', Devices: [] });
            expect(captures.at(-1)?.Camera.Status).toBe('on');
            expect(sources().map((s) => s.SourceID)).toEqual(['capture:camera']);
            runtime.StopCamera();
            expect(await runtime.StartCamera()).toMatchObject({ Status: 'on' });
            await runtime.EndRealtimeSession();
        });

        it('checks again in the next call, and never in a call started without it', async () => {
            const { runtime, start } = build();
            const withCamera = (options: RealtimeSessionStartOptions = {}) =>
                start({ HostChannels: [{ Create: () => new CaptureChannel('Camera', 'camera') }], ...options });
            await withCamera({ CameraCheck: true });
            await runtime.StartCamera();
            runtime.ConfirmCamera();
            await runtime.EndRealtimeSession();
            await withCamera({ CameraCheck: true });
            expect(await runtime.StartCamera()).toMatchObject({ Status: 'starting', Checking: true });
            await runtime.EndRealtimeSession();
            await withCamera();
            expect(await runtime.StartCamera()).toMatchObject({ Status: 'on' });
            await runtime.EndRealtimeSession();
        });

        it('confirms nothing outside a call', () => {
            const { runtime } = build();
            expect(runtime.ConfirmCamera()).toEqual({ Status: 'failed', Failure: 'no-session', Message: 'There is no call to share with.' });
        });
    });

    describe("the host's frame sampler", () => {
        it("samples the camera with the host's sampler at the negotiated rate, and its frames reach the model", async () => {
            const camera = new CaptureChannel('Camera', 'camera');
            const { host, runtime, start } = build([camera]);
            await start();
            await runtime.StartCamera();
            expect(host.Samplers).toHaveLength(1);
            expect(host.Samplers[0]).toMatchObject({ Stream: host.Controllers[0].CameraStream, Rate: 2, Running: true });
            host.Samplers[0].Push('camera-1');
            const client = camera.ContextForTest?.Client;
            expect(client instanceof VideoClient ? client.Frames : null).toEqual(['camera-1']);
            runtime.StopCamera();
            expect(host.Samplers[0].Running).toBe(false);
            await runtime.EndRealtimeSession();
        });

        it("fails a capture as unsupported, listing no source, when the host's sampler cannot start", async () => {
            const { host, runtime, start, sources } = build([new CaptureChannel('Camera', 'camera')]);
            host.SamplersStart = false;
            await start();
            expect(await runtime.StartCamera()).toEqual({ Status: 'failed', Failure: 'unsupported', Message: 'This app cannot show the agent your camera.' });
            expect(sources()).toEqual([]);
            expect(host.Controllers[0].StopCalls).toContain('camera');
            await runtime.EndRealtimeSession();
        });

        it('on a host with no sampler and no DOM, a capture fails as unsupported rather than reporting on with no frames', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const noSampler = (host: ShareHost): IRealtimeMediaHost => ({
                AcquireMicrophone: () => host.AcquireMicrophone(),
                CreateLocalMediaController: () => host.CreateLocalMediaController(),
                RequestDisplayCapture: (options) => host.RequestDisplayCapture(options),
            });
            const { runtime, start, sources } = build([new CaptureChannel('Camera', 'camera'), new CaptureChannel('ScreenShare', 'screen')], noSampler);
            await start();
            expect(await runtime.StartCamera()).toMatchObject({ Status: 'failed', Failure: 'unsupported' });
            expect(await runtime.StartScreenShare()).toMatchObject({ Status: 'failed', Failure: 'unsupported' });
            expect(sources()).toEqual([]);
            await runtime.EndRealtimeSession();
        });
    });

    describe('a visual channel the agent opens mid-call, with no video track negotiated at connect', () => {
        afterEach(() => vi.useRealTimers());

        /** A live call on a one-stream video model, with the chart and the camera on demand, and a clock the test moves. */
        async function liveCall() {
            vi.useFakeTimers({ toFake: ['Date'] });
            let now = Date.now();
            const picture = new PictureChannel();
            const call = build([picture, new CaptureChannel('Camera', 'camera')]);
            call.provider.Driver = 'live-capture-provider';
            await call.start();
            // Past the pacing interval, so the next frame is not held back as too soon after the last.
            const later = () => vi.setSystemTime((now += 5000));
            const open = async () => {
                expect((await call.runtime.OpenChannel('Picture')).Success).toBe(true);
            };
            return { ...call, picture, later, open };
        }

        it('keeps sending frames after the camera stops, when it was opened before the camera', async () => {
            const { host, runtime, picture, later, open } = await liveCall();
            await open();
            const client = picture.SessionClient;
            expect(client.IsTrackEstablished('video', 'inbound')).toBe(true);
            await picture.Show('picture-1');
            later();
            await runtime.StartCamera();
            host.Samplers[0].Push('camera-1');

            later();
            runtime.StopCamera();
            await vi.waitFor(() => expect(client.Frames).toHaveLength(3));
            expect(client.Notes).toContain('[You can now see: Sales chart]');
            expect(client.IsTrackEstablished('video', 'inbound')).toBe(true);
            later();
            await picture.Show('picture-2');
            expect(client.Frames).toEqual(['picture-1', 'camera-1', 'picture-1', 'picture-2']);
            await runtime.EndRealtimeSession();
        });

        it('keeps sending frames after the camera stops, when it was opened while the camera was on', async () => {
            const { host, runtime, picture, later, open } = await liveCall();
            await runtime.StartCamera();
            host.Samplers[0].Push('camera-1');
            later();
            await open();
            const client = picture.SessionClient;
            // The camera has the model's only stream: the chart's frame is held back, and nothing says it was sent.
            await picture.Show('picture-1');
            expect(client.Frames).toEqual(['camera-1']);

            later();
            runtime.StopCamera();
            await vi.waitFor(() => expect(client.Frames).toEqual(['camera-1', 'picture-1']));
            expect(client.Notes).toContain('[You can now see: Sales chart]');
            expect(client.IsTrackEstablished('video', 'inbound')).toBe(true);
            later();
            await picture.Show('picture-2');
            expect(client.Frames).toEqual(['camera-1', 'picture-1', 'picture-2']);
            await runtime.EndRealtimeSession();
        });
    });
});
