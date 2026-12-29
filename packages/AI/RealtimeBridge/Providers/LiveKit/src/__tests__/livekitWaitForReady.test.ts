import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogStatus: vi.fn(), LogError: vi.fn() };
});

import type { RealtimeBridgeContext } from '@memberjunction/ai-bridge-base';
import { LiveKitBridge } from '../livekit-bridge';
import type { ILiveKitRoomSdk, LiveKitConnectResult, LiveKitParticipant } from '../livekit-sdk';

interface ControllableLiveKitSdk {
    Sdk: ILiveKitRoomSdk;
    ResolveConnect: (result?: LiveKitConnectResult) => void;
    RejectConnect: (err: Error) => void;
    TriggerRoomDisconnected: (reason?: string) => void;
}

function createControllableLiveKitSdk(roster: LiveKitParticipant[] = []): ControllableLiveKitSdk {
    let connectResolve: ((res: LiveKitConnectResult) => void) | null = null;
    let connectReject: ((err: Error) => void) | null = null;
    let disconnectedCb: ((reason?: string) => void) | undefined;

    const Sdk: ILiveKitRoomSdk = {
        connect: () =>
            new Promise<LiveKitConnectResult>((resolve, reject) => {
                connectResolve = resolve;
                connectReject = reject;
            }),
        disconnect: async () => undefined,
        publishAudioFrame: () => undefined,
        flushOutboundAudio: () => undefined,
        onAudioTrack: () => undefined,
        onParticipantJoin: () => undefined,
        onParticipantLeave: () => undefined,
        getParticipants: async () => roster,
        sendDataMessage: async () => undefined,
        onDisconnected: (cb) => {
            disconnectedCb = cb;
        },
    };

    return {
        Sdk,
        ResolveConnect: (result = { BotIdentity: 'bot-lk-1', RoomName: 'room-lk-1' }) => connectResolve?.(result),
        RejectConnect: (err: Error) => connectReject?.(err),
        TriggerRoomDisconnected: (reason?: string) => disconnectedCb?.(reason),
    };
}

function makeCtx(): RealtimeBridgeContext {
    return {
        Features: { AudioIn: true, AudioOut: true, SpeakerDiarization: true },
        ProviderName: 'LiveKit',
        Address: 'wss://livekit.example.test',
        Configuration: { AccessToken: 'tok_test', BotDisplayName: 'Sage' },
    };
}

describe('LiveKitBridge WaitForReady', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('resolves immediately once Connect has completed and supports subsequent immediate waits', async () => {
        const { Sdk, ResolveConnect } = createControllableLiveKitSdk();
        const bridge = new LiveKitBridge();
        bridge.SetSdkFactory(() => Sdk);

        const connectPromise = bridge.Connect(makeCtx());
        ResolveConnect();
        await connectPromise;

        expect(bridge.IsReady).toBe(true);
        const controller = new AbortController();
        const addSpy = vi.spyOn(controller.signal, 'addEventListener');
        await expect(bridge.WaitForReady(1000, controller.signal)).resolves.toBeUndefined();
        await expect(bridge.WaitForReady(0)).resolves.toBeUndefined();
        expect(addSpy).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('waits asynchronously while sdk.connect() is in progress and resolves when Connect finishes', async () => {
        const { Sdk, ResolveConnect } = createControllableLiveKitSdk([
            { Identity: 'user-1', DisplayName: 'Ada', Role: 'Host' },
        ]);
        const bridge = new LiveKitBridge();
        bridge.SetSdkFactory(() => Sdk);

        const connectPromise = bridge.Connect(makeCtx());
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        let resolved = false;
        const waitPromise = bridge.WaitForReady(5000, controller.signal).then(() => {
            resolved = true;
        });

        await Promise.resolve();
        expect(resolved).toBe(false);
        expect(bridge.IsReady).toBe(false);
        expect(vi.getTimerCount()).toBe(1);

        ResolveConnect();
        await connectPromise;
        await waitPromise;

        expect(resolved).toBe(true);
        expect(bridge.IsReady).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects WaitForReady on timeout expiration and cleans up AbortSignal listeners', async () => {
        const { Sdk } = createControllableLiveKitSdk();
        const bridge = new LiveKitBridge();
        bridge.SetSdkFactory(() => Sdk);

        const connectPromise = bridge.Connect(makeCtx());
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        const waitPromise = bridge.WaitForReady(200, controller.signal);
        const assertion = expect(waitPromise).rejects.toThrow(/did not become ready within 200ms/);

        await vi.advanceTimersByTimeAsync(200);
        await assertion;
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);

        await bridge.Disconnect('Explicit');
        void connectPromise.catch(() => undefined);
    });

    it('rejects WaitForReady on pre-aborted and mid-wait AbortSignal cancellation with cleanup', async () => {
        const { Sdk } = createControllableLiveKitSdk();
        const bridge = new LiveKitBridge();
        bridge.SetSdkFactory(() => Sdk);

        const preAborted = new AbortController();
        preAborted.abort('cancelled upfront');
        await expect(bridge.WaitForReady(1000, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' });

        const connectPromise = bridge.Connect(makeCtx());
        const midAbort = new AbortController();
        const removeSpy = vi.spyOn(midAbort.signal, 'removeEventListener');
        const waitPromise = bridge.WaitForReady(5000, midAbort.signal);
        expect(vi.getTimerCount()).toBe(1);

        midAbort.abort('cancelled mid-wait');
        await expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);

        await bridge.Disconnect('Explicit');
        void connectPromise.catch(() => undefined);
    });

    it('rejects WaitForReady when sdk.connect() fails or Disconnect() happens mid-connect', async () => {
        const sdkFail = createControllableLiveKitSdk();
        const failingBridge = new LiveKitBridge();
        failingBridge.SetSdkFactory(() => sdkFail.Sdk);

        const failConnect = failingBridge.Connect(makeCtx());
        const failWait = failingBridge.WaitForReady(5000);
        sdkFail.RejectConnect(new Error('room token rejected'));
        await expect(failConnect).rejects.toThrow('room token rejected');
        await expect(failWait).rejects.toThrow('room token rejected');

        const sdkDisconnect = createControllableLiveKitSdk();
        const disconnectingBridge = new LiveKitBridge();
        disconnectingBridge.SetSdkFactory(() => sdkDisconnect.Sdk);

        const discConnect = disconnectingBridge.Connect(makeCtx());
        const discWait = disconnectingBridge.WaitForReady(5000);
        await disconnectingBridge.Disconnect('Explicit');
        await expect(discWait).rejects.toThrow(/disconnected before becoming ready/i);

        // Even if the stale sdk.connect resolves later, Connect rejects as superseded and IsReady stays false.
        sdkDisconnect.ResolveConnect();
        await expect(discConnect).rejects.toThrow(/superseded by disconnect/i);
        expect(disconnectingBridge.IsReady).toBe(false);
    });

    it('rejects pending waiters on pre-ready room disconnect and rejects WaitForReady after post-ready room disconnect', async () => {
        const sdk = createControllableLiveKitSdk();
        const bridge = new LiveKitBridge();
        bridge.SetSdkFactory(() => sdk.Sdk);

        const connectA = bridge.Connect(makeCtx());
        const waitA = bridge.WaitForReady(5000);
        sdk.TriggerRoomDisconnected('sfu closed');
        await expect(waitA).rejects.toThrow(/sfu closed/);
        sdk.ResolveConnect();
        await expect(connectA).rejects.toThrow(/superseded by disconnect/i);
        await bridge.Disconnect('Error');

        const sdk2 = createControllableLiveKitSdk();
        bridge.SetSdkFactory(() => sdk2.Sdk);
        const connectB = bridge.Connect(makeCtx());
        sdk2.ResolveConnect();
        await connectB;
        expect(bridge.IsReady).toBe(true);

        sdk2.TriggerRoomDisconnected('room ended');
        expect(bridge.IsReady).toBe(false);
        await expect(bridge.WaitForReady()).rejects.toThrow(/disconnected/i);
    });
});
