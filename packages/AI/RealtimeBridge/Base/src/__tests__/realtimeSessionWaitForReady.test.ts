import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@memberjunction/core', () => ({ UserInfo: class {}, LogError: () => {} }));
vi.mock('@memberjunction/core-entities', () => ({}));

import {
    BaseRealtimeBridge,
    type BridgeConfigurationRecord,
    type BridgeConfigurationValue,
    BridgeConnectResult,
    BridgeDisconnectReason,
    RealtimeBridgeContext,
} from '../base-realtime-bridge';
import { BaseDetachedMediaBridge } from '../base-detached-media-bridge';
import { BaseTelephonyBridge, ITelephonyCallSdk } from '../base-telephony-bridge';
import { BridgeMediaFrame, BridgeMediaTrackKind } from '../media-tracks';
import { BridgeReadinessGate } from '../readiness-gate';

class TestRealtimeBridge extends BaseRealtimeBridge {
    private connectDeferreds: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

    public async Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult> {
        const generation = this.beginConnectAttempt();
        this.applyContext(ctx);
        try {
            await new Promise<void>((resolve, reject) => {
                this.connectDeferreds.push({ resolve, reject });
            });
            if (!this.completeConnectAttempt(generation)) {
                throw new Error('TestRealtimeBridge connection attempt was superseded by disconnect');
            }
            return { BotParticipantId: 'bot-1', ExternalConnectionId: 'conn-1' };
        } catch (err) {
            this.endConnectAttempt(err instanceof Error ? err : new Error(String(err)), generation);
            throw err;
        }
    }

    public ResolveConnect(index = this.connectDeferreds.length - 1): void {
        this.connectDeferreds[index]?.resolve();
    }

    public RejectConnect(err: Error, index = this.connectDeferreds.length - 1): void {
        this.connectDeferreds[index]?.reject(err);
    }

    public ForceReady(): void {
        this.markReady();
    }

    public async Disconnect(_reason: BridgeDisconnectReason): Promise<void> {
        this.endConnectAttempt(
            this.IsReady ? 'TestRealtimeBridge disconnected' : 'TestRealtimeBridge disconnected before becoming ready',
        );
    }

    public SendMedia(_track: BridgeMediaTrackKind, _frame: BridgeMediaFrame): void {}
    public OnMedia(_handler: (frame: BridgeMediaFrame) => void): void {}
}

class TestTelephonyBridge extends BaseTelephonyBridge {}

function createDeferredTelephonySdk(): {
    Sdk: ITelephonyCallSdk;
    ResolveDial: (callId?: string) => void;
    RejectDial: (error: Error) => void;
    TriggerCallEnded: () => void;
} {
    let dialResolve: ((id: string) => void) | null = null;
    let dialReject: ((err: Error) => void) | null = null;
    let endedCb: (() => void) | undefined;

    const Sdk: ITelephonyCallSdk = {
        dial: () =>
            new Promise<string>((resolve, reject) => {
                dialResolve = resolve;
                dialReject = reject;
            }),
        answer: async () => undefined,
        hangup: async () => undefined,
        sendAudioFrame: () => undefined,
        onAudioFrame: () => undefined,
        sendDtmf: async () => undefined,
        onDtmf: () => undefined,
        transfer: async () => undefined,
        onCallEnded: (cb) => {
            endedCb = cb;
        },
    };

    return {
        Sdk,
        ResolveDial: (callId = 'call-1') => dialResolve?.(callId),
        RejectDial: (err: Error) => dialReject?.(err),
        TriggerCallEnded: () => endedCb?.(),
    };
}

function makeCtx(): RealtimeBridgeContext {
    return {
        Features: { AudioIn: true, AudioOut: true, OutboundDial: true },
        ProviderName: 'TestBridge',
        Address: 'wss://bridge.example.test',
    };
}

describe('BridgeReadinessGate', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('resolves immediately when already ready without arming timers or listeners', async () => {
        const gate = new BridgeReadinessGate('Bridge', 'ready');
        const controller = new AbortController();
        const addSpy = vi.spyOn(controller.signal, 'addEventListener');

        await expect(gate.Wait(2000, controller.signal)).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
        expect(addSpy).not.toHaveBeenCalled();
    });

    it('resolves asynchronously on MarkReady and cleans up timers and abort listeners', async () => {
        const gate = new BridgeReadinessGate('Bridge', 'pending');
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        const wait = gate.Wait(1000, controller.signal);
        expect(vi.getTimerCount()).toBe(1);

        gate.MarkReady();
        await expect(wait).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects on timeout expiration and removes AbortSignal listener', async () => {
        const gate = new BridgeReadinessGate('Bridge', 'pending');
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        const wait = gate.Wait(150, controller.signal);
        const assertion = expect(wait).rejects.toThrow(/did not become ready within 150ms/);

        await vi.advanceTimersByTimeAsync(150);
        await assertion;
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects immediately on pre-aborted AbortSignal and cancels cleanly on mid-wait abort', async () => {
        const gate = new BridgeReadinessGate('Bridge', 'pending');
        const preAborted = new AbortController();
        preAborted.abort('already aborted');
        await expect(gate.Wait(1000, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' });

        const midAbort = new AbortController();
        const removeSpy = vi.spyOn(midAbort.signal, 'removeEventListener');
        const wait = gate.Wait(5000, midAbort.signal);
        expect(vi.getTimerCount()).toBe(1);

        midAbort.abort('mid-wait cancel');
        await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);
    });
});

describe('BaseRealtimeBridge WaitForReady', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('awaits async Connect completion and resolves immediately once ready', async () => {
        const bridge = new TestRealtimeBridge();
        expect(bridge.IsReady).toBe(false);

        const connectPromise = bridge.Connect(makeCtx());
        let waitResolved = false;
        const waitPromise = bridge.WaitForReady(2000).then(() => {
            waitResolved = true;
        });

        await Promise.resolve();
        expect(waitResolved).toBe(false);

        bridge.ResolveConnect();
        await connectPromise;
        await waitPromise;

        expect(waitResolved).toBe(true);
        expect(bridge.IsReady).toBe(true);
        await expect(bridge.WaitForReady(0)).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects WaitForReady when Connect fails or Disconnect happens before ready', async () => {
        const bridgeA = new TestRealtimeBridge();
        const connectA = bridgeA.Connect(makeCtx());
        const waitA = bridgeA.WaitForReady(2000);
        bridgeA.RejectConnect(new Error('dial failed'));
        await expect(connectA).rejects.toThrow('dial failed');
        await expect(waitA).rejects.toThrow('dial failed');

        const bridgeB = new TestRealtimeBridge();
        const connectB = bridgeB.Connect(makeCtx());
        const waitB = bridgeB.WaitForReady(2000);
        await bridgeB.Disconnect('Explicit');
        await expect(waitB).rejects.toThrow(/disconnected before becoming ready/i);

        // Stale connect resolving after Disconnect must reject as superseded and NOT mark the bridge ready.
        bridgeB.ResolveConnect();
        await expect(connectB).rejects.toThrow(/superseded by disconnect/i);
        expect(bridgeB.IsReady).toBe(false);
    });

    it('moves readiness to failed with a disconnected error on post-ready Disconnect and resets only on next Connect', async () => {
        const bridge = new TestRealtimeBridge();
        bridge.ForceReady();
        expect(bridge.IsReady).toBe(true);

        await bridge.Disconnect('Explicit');
        expect(bridge.IsReady).toBe(false);

        // Untimed WaitForReady() must reject immediately instead of hanging in 'pending'
        await expect(bridge.WaitForReady()).rejects.toThrow(/disconnected/i);

        // Only beginConnectAttempt() (a fresh Connect) resets back to 'pending'
        const reconnectPromise = bridge.Connect(makeCtx());
        let settled = false;
        const waitPromise = bridge.WaitForReady().then(() => {
            settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        bridge.ResolveConnect();
        await reconnectPromise;
        await waitPromise;
        expect(settled).toBe(true);
        expect(bridge.IsReady).toBe(true);
    });

    it('does not let a superseded Connect rejection clobber a newer Connect attempt', async () => {
        const bridge = new TestRealtimeBridge();
        const firstConnect = bridge.Connect(makeCtx());

        await bridge.Disconnect('Explicit');

        const secondConnect = bridge.Connect(makeCtx());
        const secondWait = bridge.WaitForReady();
        let secondResolved = false;
        void secondWait.then(() => {
            secondResolved = true;
        });

        // A late rejection from the superseded first Connect must not fail the second Connect's gate
        bridge.RejectConnect(new Error('stale first connect error'), 0);
        await expect(firstConnect).rejects.toThrow('stale first connect error');
        expect(secondResolved).toBe(false);

        bridge.ResolveConnect(1);
        await secondConnect;
        await secondWait;
        expect(secondResolved).toBe(true);
        expect(bridge.IsReady).toBe(true);
    });

    it('preserves failed readiness across repeated endConnectAttempt calls until a new Connect starts', async () => {
        const bridge = new TestRealtimeBridge();
        const connectPromise = bridge.Connect(makeCtx());
        const waitPromise = bridge.WaitForReady(2000);
        bridge.RejectConnect(new Error('dial failed'));
        await expect(connectPromise).rejects.toThrow('dial failed');
        await expect(waitPromise).rejects.toThrow('dial failed');

        await bridge.Disconnect('Error');
        await expect(bridge.WaitForReady(500)).rejects.toThrow('dial failed');
    });
});

describe('BaseTelephonyBridge WaitForReady', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('becomes ready after async dial resolves, fails pending waiters on early call-ended, and rejects WaitForReady after post-ready call-ended', async () => {
        const { Sdk, ResolveDial, TriggerCallEnded: triggerReadyCallEnded } = createDeferredTelephonySdk();
        const bridge = new TestTelephonyBridge();
        bridge.SetSdkFactory(() => Sdk);

        const connectPromise = bridge.Connect(makeCtx());
        const waitPromise = bridge.WaitForReady(5000);
        expect(bridge.IsReady).toBe(false);

        ResolveDial('call-99');
        await connectPromise;
        await expect(waitPromise).resolves.toBeUndefined();
        expect(bridge.IsReady).toBe(true);

        // Post-ready call termination moves gate to failed with a disconnected error (untimed WaitForReady rejects)
        triggerReadyCallEnded();
        expect(bridge.IsReady).toBe(false);
        await expect(bridge.WaitForReady()).rejects.toThrow(/disconnected/i);

        const { Sdk: sdk2, TriggerCallEnded, ResolveDial: resolveFailingDial } = createDeferredTelephonySdk();
        const failingBridge = new TestTelephonyBridge();
        failingBridge.SetSdkFactory(() => sdk2);
        const pendingConnect = failingBridge.Connect(makeCtx());
        const pendingWait = failingBridge.WaitForReady(5000);

        TriggerCallEnded();
        await expect(pendingWait).rejects.toThrow(/ended before becoming ready/i);
        expect(failingBridge.IsReady).toBe(false);
        resolveFailingDial('call-superseded');
        await expect(pendingConnect).rejects.toThrow(/superseded by disconnect/i);
    });
});

class TestDetachedMediaBridge extends BaseDetachedMediaBridge {
    private connectResolve: (() => void) | null = null;

    public async Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult> {
        const generation = this.beginConnectAttempt();
        try {
            this.applyDetachedContext(ctx);
            await new Promise<void>((resolve) => {
                this.connectResolve = resolve;
            });
            if (!this.completeConnectAttempt(generation)) {
                throw new Error('TestDetachedMediaBridge connection attempt was superseded by disconnect');
            }
            return { BotParticipantId: 'bot-detached', ExternalConnectionId: 'ext-detached' };
        } catch (err) {
            this.endConnectAttempt(err instanceof Error ? err : new Error(String(err)), generation);
            throw err;
        }
    }

    public ResolveConnect(): void {
        this.connectResolve?.();
        this.connectResolve = null;
    }

    public SimulateCallEnded(): void {
        this.emitCallEnded();
    }

    public async Disconnect(_reason: BridgeDisconnectReason): Promise<void> {
        this.endConnectAttempt(
            this.IsReady
                ? 'Detached media bridge disconnected'
                : 'Detached media bridge disconnected before becoming ready',
        );
    }
}

describe('BaseDetachedMediaBridge WaitForReady', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('waits for detached connect completion, rejects post-ready WaitForReady on call end, and rejects if call ends before ready', async () => {
        const bridge = new TestDetachedMediaBridge();
        const connectPromise = bridge.Connect(makeCtx());
        const waitPromise = bridge.WaitForReady(2000);
        expect(bridge.IsReady).toBe(false);

        bridge.ResolveConnect();
        await connectPromise;
        await expect(waitPromise).resolves.toBeUndefined();
        expect(bridge.IsReady).toBe(true);

        bridge.SimulateCallEnded();
        expect(bridge.IsReady).toBe(false);
        await expect(bridge.WaitForReady()).rejects.toThrow(/disconnected/i);

        const failingBridge = new TestDetachedMediaBridge();
        const pendingConnect = failingBridge.Connect(makeCtx());
        const pendingWait = failingBridge.WaitForReady(2000);
        failingBridge.SimulateCallEnded();
        await expect(pendingWait).rejects.toThrow(/ended before becoming ready/i);
        expect(failingBridge.IsReady).toBe(false);
        failingBridge.ResolveConnect();
        await expect(pendingConnect).rejects.toThrow(/superseded by disconnect/i);
        expect(failingBridge.IsReady).toBe(false);
    });
});

type AcceptsNonJsonType<T> = [symbol | (() => void)] extends [T] ? true : false;

describe('BridgeConfigurationValue and BridgeConfigurationRecord closed value types', () => {
    it('defines BridgeConfigurationValue as a closed JSON value union (never open-typed) on RealtimeBridgeContext', async () => {
        const rejectsNonJson: AcceptsNonJsonType<BridgeConfigurationValue> = false;
        expect(rejectsNonJson).toBe(false);

        const nestedConfig: BridgeConfigurationValue = {
            region: 'us-east',
            ports: [443, 8443],
            tls: true,
            fallback: null,
        };
        const configRecord: BridgeConfigurationRecord = {
            BotDisplayName: 'Sage',
            MaxParticipants: 8,
            Options: nestedConfig,
            OptionalField: undefined,
        };

        const bridge = new TestRealtimeBridge();
        const context: RealtimeBridgeContext = {
            ...makeCtx(),
            Configuration: configRecord,
        };
        const connectPromise = bridge.Connect(context);
        bridge.ResolveConnect();
        await connectPromise;
        await expect(bridge.WaitForReady()).resolves.toBeUndefined();
    });
});
