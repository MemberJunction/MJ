import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AsConfigRecord,
    BaseRealtimeSession,
    ExtractRealtimeTimingConfig,
    IRealtimeSession,
    type JSONValue,
    type RealtimeConfigRecord,
    type RealtimeConfigValue,
    RealtimeInputFrame,
    RealtimeReadinessGate,
    RealtimeSessionError,
    RealtimeToolCall,
    RealtimeToolDefinition,
    RealtimeTranscript,
    RealtimeUsage,
} from '../generic/baseRealtime';

class DeferredSession extends BaseRealtimeSession {
    public readonly EmittedErrors: RealtimeSessionError[] = [];

    constructor(deferred: boolean) {
        super();
        if (deferred) {
            this.deferReadiness();
        }
    }

    public SimulateReady(): void {
        this.markReady();
    }

    public SimulateFailure(error: Error | string): void {
        this.failReadiness(error);
    }

    public SimulateReconnectReset(): void {
        this.deferReadiness();
    }

    protected override emitSessionError(error: RealtimeSessionError): void {
        this.EmittedErrors.push(error);
    }

    public SendInput(_frame: RealtimeInputFrame): void {}
    public async RegisterTools(_tools: RealtimeToolDefinition[]): Promise<void> {}
    public OnOutput(_handler: (chunk: ArrayBuffer) => void): void {}
    public OnTranscript(_handler: (t: RealtimeTranscript) => void): void {}
    public OnToolCall(_handler: (call: RealtimeToolCall) => void): void {}
    public async SendToolResult(_callID: string, _output: string): Promise<void> {}
    public OnInterruption(_handler: () => void): void {}
    public OnError(_handler: (error: RealtimeSessionError) => void): void {}
    public OnUsage(_handler: (u: RealtimeUsage) => void): void {}
    public async Close(): Promise<void> {
        this.DisposeReconnectTimers();
    }
}

function createLegacySession(): IRealtimeSession {
    return {
        SendInput: () => undefined,
        RegisterTools: async () => undefined,
        SendToolResult: async () => undefined,
        OnOutput: () => undefined,
        OnTranscript: () => undefined,
        OnToolCall: () => undefined,
        OnInterruption: () => undefined,
        OnUsage: () => undefined,
        OnError: () => undefined,
        Close: async () => undefined,
    };
}

function abortedSignal(reason?: string | Error): AbortSignal {
    const controller = new AbortController();
    controller.abort(reason);
    return controller.signal;
}

describe('IRealtimeSession WaitForReady backward compatibility', () => {
    it('accepts existing IRealtimeSession implementations that omit WaitForReady', async () => {
        const legacy: IRealtimeSession = createLegacySession();
        expect(legacy.WaitForReady).toBeUndefined();
        await expect(Promise.resolve(legacy.WaitForReady?.(500))).resolves.toBeUndefined();
    });

    it('accepts IRealtimeSession implementations that provide WaitForReady(timeoutMs?, signal?)', async () => {
        const session: IRealtimeSession = new DeferredSession(false);
        expect(typeof session.WaitForReady).toBe('function');
        await expect(session.WaitForReady?.(1000, new AbortController().signal)).resolves.toBeUndefined();
    });
});

describe('BaseRealtimeSession WaitForReady', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('resolves immediately by default so legacy BaseRealtimeSession subclasses stay ready', async () => {
        const session = new DeferredSession(false);
        await expect(session.WaitForReady()).resolves.toBeUndefined();
        await expect(session.WaitForReady(0)).resolves.toBeUndefined();
    });

    it('rejects immediately when passed a pre-aborted AbortSignal even if session is ready', async () => {
        const session = new DeferredSession(false);
        await expect(session.WaitForReady(1000, abortedSignal('caller cancelled'))).rejects.toMatchObject({
            name: 'AbortError',
        });
    });

    it('supports deferred readiness until markReady() is called', async () => {
        const session = new DeferredSession(true);
        let settled = false;
        const waiting = session.WaitForReady(5000).then(() => {
            settled = true;
        });

        await Promise.resolve();
        expect(settled).toBe(false);

        session.SimulateReady();
        await waiting;
        expect(settled).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects pending WaitForReady callers when Close() disposes an unready session', async () => {
        const session = new DeferredSession(true);
        const waiting = session.WaitForReady(5000);
        await session.Close();
        await expect(waiting).rejects.toThrow(/closed before becoming ready/i);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not produce unhandled rejections when Close() disposes an unready session with no waiters', async () => {
        const session = new DeferredSession(true);
        await expect(session.Close()).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('waits again after deferReadiness() is called for a reconnect', async () => {
        const session = new DeferredSession(false);
        await expect(session.WaitForReady()).resolves.toBeUndefined();

        session.SimulateReconnectReset();
        let ready = false;
        const waiting = session.WaitForReady(1000).then(() => {
            ready = true;
        });

        await Promise.resolve();
        expect(ready).toBe(false);
        session.SimulateReady();
        await waiting;
        expect(ready).toBe(true);
    });
});

describe('RealtimeReadinessGate', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('resolves immediately when already ready without arming timers or attaching abort listeners', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'ready');
        const controller = new AbortController();
        const addSpy = vi.spyOn(controller.signal, 'addEventListener');

        await expect(gate.Wait(5000, controller.signal)).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
        expect(addSpy).not.toHaveBeenCalled();
    });

    it('rejects immediately on pre-aborted AbortSignal without arming timers or attaching listeners', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'pending');
        const controller = new AbortController();
        const addSpy = vi.spyOn(controller.signal, 'addEventListener');
        controller.abort('stop');

        await expect(gate.Wait(5000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(vi.getTimerCount()).toBe(0);
        expect(addSpy).not.toHaveBeenCalled();
    });

    it('resolves all concurrent waiters when MarkReady is called and cleans up timers and listeners', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'pending');
        const controllerA = new AbortController();
        const controllerB = new AbortController();
        const removeA = vi.spyOn(controllerA.signal, 'removeEventListener');
        const removeB = vi.spyOn(controllerB.signal, 'removeEventListener');

        const waitA = gate.Wait(2000, controllerA.signal);
        const waitB = gate.Wait(3000, controllerB.signal);
        expect(vi.getTimerCount()).toBe(2);

        gate.MarkReady();
        await Promise.all([waitA, waitB]);

        expect(vi.getTimerCount()).toBe(0);
        expect(removeA).toHaveBeenCalledTimes(1);
        expect(removeB).toHaveBeenCalledTimes(1);
    });

    it('rejects on timeout expiration and cleans up AbortSignal listener', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'pending');
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        const waiting = gate.Wait(250, controller.signal);
        const assertion = expect(waiting).rejects.toThrow(/did not become ready within 250ms/);

        await vi.advanceTimersByTimeAsync(250);
        await assertion;
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects immediately when pending and timeoutMs <= 0, throws RangeError on NaN, and waits cleanly on Infinity', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'pending');
        await expect(gate.Wait(0)).rejects.toThrow(/within 0ms/);
        await expect(gate.Wait(-10)).rejects.toThrow(/within -10ms/);
        await expect(gate.Wait(Number.NEGATIVE_INFINITY)).rejects.toThrow(/within -Infinityms/);
        await expect(gate.Wait(Number.NaN)).rejects.toBeInstanceOf(RangeError);
        expect(vi.getTimerCount()).toBe(0);

        const infiniteWait = gate.Wait(Number.POSITIVE_INFINITY);
        expect(vi.getTimerCount()).toBe(0);
        gate.MarkReady();
        await expect(infiniteWait).resolves.toBeUndefined();
    });

    it('cancels on mid-wait AbortSignal, clears timer, and leaves sibling waiters intact', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'pending');
        const controllerA = new AbortController();
        const controllerB = new AbortController();
        const removeA = vi.spyOn(controllerA.signal, 'removeEventListener');
        const removeB = vi.spyOn(controllerB.signal, 'removeEventListener');

        const waitA = gate.Wait(5000, controllerA.signal);
        const waitB = gate.Wait(5000, controllerB.signal);
        expect(vi.getTimerCount()).toBe(2);

        controllerA.abort('cancelled A');
        await expect(waitA).rejects.toMatchObject({ name: 'AbortError' });
        expect(removeA).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(1);

        gate.MarkReady();
        await expect(waitB).resolves.toBeUndefined();
        expect(removeB).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects existing and subsequent callers when Fail is called and cleans up timers/listeners', async () => {
        const gate = new RealtimeReadinessGate('TestSession', 'pending');
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        const wait = gate.Wait(5000, controller.signal);
        gate.Fail('handshake failed');

        await expect(wait).rejects.toThrow('handshake failed');
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy).toHaveBeenCalledTimes(1);

        await expect(gate.Wait(1000)).rejects.toThrow('handshake failed');
    });
});

type AcceptsNonJsonType<T> = [symbol | (() => void)] extends [T] ? true : false;

describe('RealtimeConfigValue and RealtimeConfigRecord closed value types', () => {
    it('defines RealtimeConfigValue as a closed JSONValue union (never open-typed) and supports AsConfigRecord narrowing', () => {
        const rejectsNonJson: AcceptsNonJsonType<RealtimeConfigValue> = false;
        expect(rejectsNonJson).toBe(false);

        const sampleValue: RealtimeConfigValue = {
            nested: ['ok', 42, true, null],
        };
        const jsonValue: JSONValue = sampleValue;
        expect(jsonValue).toEqual(sampleValue);

        const record: RealtimeConfigRecord = {
            connectionMaxSeconds: 120,
            trustNativeResumption: true,
            metadata: sampleValue,
            optionalUnset: undefined,
        };
        const narrowed = AsConfigRecord(record);
        expect(narrowed).toBe(record);
        expect(ExtractRealtimeTimingConfig(narrowed)).toEqual({
            ConnectionMaxSeconds: 120,
            TrustNativeResumption: true,
        });
        expect(AsConfigRecord(['not-a-record'])).toBeUndefined();
        expect(AsConfigRecord(null)).toBeUndefined();
    });
});
