import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { VisualPerceptionPump, type VisualFrameReason, type VisualPerceptionPumpHost } from '../channels/channel-visual-pump';

function makeHarness(overrides: Partial<VisualPerceptionPumpHost> = {}) {
    const pushed: string[] = [];
    /** Frames the sink refused: another source had the model's stream, or the source was off. */
    const refused: string[] = [];
    const reports: Array<{ frame: string; reason: VisualFrameReason; changeId: number }> = [];
    const notes: number[] = [];
    const errors: string[] = [];
    const captures = { count: 0 };
    const state = { frame: 'f1', videoUp: true, changeId: 1, cadence: 1000, sink: true, accepts: true };
    const host: VisualPerceptionPumpHost = {
        GetSink: () =>
            state.sink
                ? {
                      PushFrame: (f: string) => {
                          (state.accepts ? pushed : refused).push(f);
                          return state.accepts;
                      },
                  }
                : null,
        IsInboundVideoEstablished: () => state.videoUp,
        GetCadenceMs: () => state.cadence,
        CaptureFrame: async () => {
            captures.count++;
            return state.frame;
        },
        GetChangeId: () => state.changeId,
        OnFramePushed: (frame, reason, changeId) => reports.push({ frame, reason, changeId }),
        SendConfirmationNote: (changeId) => notes.push(changeId),
        OnError: (context) => errors.push(context),
        ...overrides,
    };
    return { host, state, pushed, refused, reports, notes, errors, captures, pump: new VisualPerceptionPump(host) };
}

describe('VisualPerceptionPump', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('pushes the first change immediately (leading edge) and tags it with the change id', async () => {
        vi.setSystemTime(10_000);
        const h = makeHarness();
        await h.pump.OnChange();
        expect(h.pushed).toEqual(['f1']);
        expect(h.reports).toEqual([{ frame: 'f1', reason: 'change', changeId: 1 }]);
    });

    it('is inert without a sink or without an established inbound video track', async () => {
        const noSink = makeHarness();
        noSink.state.sink = false;
        await noSink.pump.OnChange();
        const noVideo = makeHarness();
        noVideo.state.videoUp = false;
        await noVideo.pump.OnChange();
        await noVideo.pump.Confirm();
        expect(noSink.pushed).toHaveLength(0);
        expect(noVideo.pushed).toHaveLength(0);
        expect(noVideo.notes).toHaveLength(0);
    });

    it('paces changes inside the cooldown into ONE trailing settle that shows the resting state', async () => {
        vi.setSystemTime(10_000);
        const h = makeHarness();
        await h.pump.OnChange(); // leading edge
        h.state.frame = 'f2';
        h.state.changeId = 2;
        await h.pump.OnChange();
        h.state.frame = 'f3';
        h.state.changeId = 3;
        await h.pump.OnChange();
        expect(h.pushed).toEqual(['f1']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.pushed).toEqual(['f1', 'f3']);
        expect(h.reports[1]).toEqual({ frame: 'f3', reason: 'settle', changeId: 3 });
    });

    it('drops a frame identical to the last one sent', async () => {
        vi.setSystemTime(10_000);
        const h = makeHarness();
        await h.pump.OnChange();
        vi.setSystemTime(12_000);
        await h.pump.OnChange(); // same frame, cadence elapsed
        expect(h.pushed).toEqual(['f1']);
    });

    it('Confirm pushes one confirmation frame, cancels a pending settle, and sends the do-not-narrate note', async () => {
        vi.setSystemTime(10_000);
        const h = makeHarness();
        await h.pump.OnChange();
        h.state.frame = 'f2';
        h.state.changeId = 2;
        await h.pump.OnChange(); // arms a trailing settle
        h.state.frame = 'f3';
        h.state.changeId = 3;
        await h.pump.Confirm();
        expect(h.pushed).toEqual(['f1', 'f3']);
        expect(h.reports[1].reason).toBe('confirmation');
        expect(h.notes).toEqual([3]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.pushed).toEqual(['f1', 'f3']); // the cancelled settle did not push a duplicate
    });

    it('Confirm sends no note when nothing could be captured', async () => {
        const h = makeHarness({ CaptureFrame: async () => null });
        await h.pump.Confirm();
        expect(h.pushed).toHaveLength(0);
        expect(h.notes).toHaveLength(0);
    });

    it('never throws into callers: a capture failure is reported through OnError', async () => {
        const h = makeHarness({
            CaptureFrame: async () => {
                throw new Error('render failed');
            },
        });
        await expect(h.pump.OnChange()).resolves.toBeUndefined();
        await expect(h.pump.Confirm()).resolves.toBeUndefined();
        expect(h.errors).toEqual(['change', 'confirmation']);
    });

    describe('a frame the sink refuses (another source has the model, or this one is off)', () => {
        it('is not sent: no frame_pushed, and no confirmation note after an agent edit', async () => {
            vi.setSystemTime(10_000);
            const h = makeHarness();
            h.state.accepts = false;
            await h.pump.OnChange();
            vi.setSystemTime(12_000);
            h.state.frame = 'f2';
            h.state.changeId = 2;
            await h.pump.Confirm();
            expect(h.refused).toEqual(['f1', 'f2']);
            expect(h.pushed).toEqual([]);
            expect(h.reports).toEqual([]);
            expect(h.notes).toEqual([]);
        });

        it('is not the dedupe frame: the same picture goes out once the sink takes frames again', async () => {
            vi.setSystemTime(10_000);
            const h = makeHarness();
            h.state.accepts = false;
            await h.pump.OnChange();
            h.state.accepts = true;
            vi.setSystemTime(12_000);
            await h.pump.OnChange();
            expect(h.pushed).toEqual(['f1']);
            expect(h.reports).toEqual([{ frame: 'f1', reason: 'change', changeId: 1 }]);
        });

        it('still paces the captures: changes inside the cadence after a refusal cost one trailing capture', async () => {
            vi.setSystemTime(10_000);
            const h = makeHarness();
            h.state.accepts = false;
            await h.pump.OnChange();
            for (let i = 2; i <= 5; i++) {
                h.state.frame = `f${i}`;
                await h.pump.OnChange();
            }
            expect(h.captures.count).toBe(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(h.captures.count).toBe(2);
            expect(h.refused).toEqual(['f1', 'f5']);
        });
    });

    describe('Refresh (the model can see the channel again)', () => {
        it('pushes the current picture even though it is the one the model was last sent', async () => {
            vi.setSystemTime(10_000);
            const h = makeHarness();
            await h.pump.OnChange();
            vi.setSystemTime(12_000);
            await h.pump.Refresh();
            expect(h.pushed).toEqual(['f1', 'f1']);
            expect(h.reports.map((r) => r.reason)).toEqual(['change', 'change']);
        });

        it('sends the agent edit the model missed while another source had its stream, without a second note', async () => {
            vi.setSystemTime(10_000);
            const h = makeHarness();
            await h.pump.OnChange();
            h.state.accepts = false;
            h.state.frame = 'f2';
            h.state.changeId = 2;
            vi.setSystemTime(12_000);
            await h.pump.Confirm();
            h.state.accepts = true;
            vi.setSystemTime(14_000);
            await h.pump.Refresh();
            expect(h.pushed).toEqual(['f1', 'f2']);
            expect(h.notes).toEqual([]);
        });

        it('respects the cadence: inside it, the picture goes out on the trailing settle', async () => {
            vi.setSystemTime(10_000);
            const h = makeHarness();
            await h.pump.OnChange();
            vi.setSystemTime(10_400);
            await h.pump.Refresh();
            expect(h.pushed).toEqual(['f1']);
            await vi.advanceTimersByTimeAsync(600);
            expect(h.pushed).toEqual(['f1', 'f1']);
            expect(h.reports[1].reason).toBe('settle');
        });

        it('sends nothing while the channel may not show pixels', async () => {
            let permitted = true;
            const h = makeHarness({ IsPermitted: () => permitted });
            vi.setSystemTime(10_000);
            await h.pump.OnChange();
            permitted = false;
            vi.setSystemTime(12_000);
            await h.pump.Refresh();
            expect(h.pushed).toEqual(['f1']);
        });
    });

    it('CancelPending cancels the settle but keeps the dedupe frame; Dispose stops future pushes', async () => {
        vi.setSystemTime(10_000);
        const h = makeHarness();
        await h.pump.OnChange();
        h.state.frame = 'f2';
        await h.pump.OnChange(); // arms settle
        h.pump.CancelPending();
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.pushed).toEqual(['f1']);

        vi.setSystemTime(20_000);
        h.state.frame = 'f1';
        await h.pump.OnChange(); // dedupe frame kept across CancelPending
        expect(h.pushed).toEqual(['f1']);

        h.state.frame = 'f2';
        await h.pump.OnChange(); // pushes f2 at t=20_000
        h.state.frame = 'f3';
        await h.pump.OnChange(); // inside cadence: arms trailing settle
        h.pump.Dispose();
        await vi.advanceTimersByTimeAsync(5000);
        vi.setSystemTime(30_000);
        await h.pump.OnChange();
        expect(h.pushed).toEqual(['f1', 'f2']);
    });

    describe('in-flight capture ordering, cadence pacing, and lifecycle checks', () => {
        function createDeferred<T>() {
            let resolve!: (value: T) => void;
            const promise = new Promise<T>((r) => {
                resolve = r;
            });
            return { promise, resolve };
        }

        it('paces overlapping OnChange calls during an in-flight capture into one trailing settle', async () => {
            vi.setSystemTime(10_000);
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                CaptureFrame: () => {
                    h.captures.count++;
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const first = h.pump.OnChange();
            expect(h.captures.count).toBe(1);

            h.state.frame = 'f2';
            h.state.changeId = 2;
            vi.setSystemTime(10_200);
            const second = h.pump.OnChange();

            // Second change during an active capture must not launch a second concurrent capture.
            expect(h.captures.count).toBe(1);
            await second;

            pending[0].resolve('f1');
            await first;
            expect(h.pushed).toEqual(['f1']);

            // Advancing past the cadence triggers the trailing settle with the latest state.
            await vi.advanceTimersByTimeAsync(1000);
            expect(h.captures.count).toBe(2);
            pending[1].resolve('f2');
            await vi.advanceTimersByTimeAsync(0);
            expect(h.pushed).toEqual(['f1', 'f2']);
            expect(h.reports[1]).toEqual({ frame: 'f2', reason: 'settle', changeId: 2 });
        });

        it('discards an older OnChange capture when Confirm supersedes it and completes first', async () => {
            vi.setSystemTime(10_000);
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                CaptureFrame: () => {
                    h.captures.count++;
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const changePromise = h.pump.OnChange();
            h.state.frame = 'f2';
            h.state.changeId = 2;
            const confirmPromise = h.pump.Confirm();

            expect(pending).toHaveLength(2);
            pending[1].resolve('f2');
            await confirmPromise;
            expect(h.pushed).toEqual(['f2']);
            expect(h.notes).toEqual([2]);

            // Older capture resolves after Confirm and must not overwrite the newer frame.
            pending[0].resolve('f1');
            await changePromise;
            expect(h.pushed).toEqual(['f2']);
            expect(h.reports).toEqual([{ frame: 'f2', reason: 'confirmation', changeId: 2 }]);
        });

        it('discards an older Confirm capture when a newer Confirm supersedes it', async () => {
            vi.setSystemTime(10_000);
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                CaptureFrame: () => {
                    h.captures.count++;
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const firstConfirm = h.pump.Confirm();
            h.state.frame = 'f2';
            h.state.changeId = 2;
            const secondConfirm = h.pump.Confirm();

            pending[1].resolve('f2');
            await secondConfirm;
            pending[0].resolve('f1');
            await firstConfirm;

            expect(h.pushed).toEqual(['f2']);
            expect(h.notes).toEqual([2]);
        });

        it('skips pushing when permission is disabled while CaptureFrame is in flight', async () => {
            vi.setSystemTime(10_000);
            let permitted = true;
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                IsPermitted: () => permitted,
                CaptureFrame: () => {
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const changePromise = h.pump.OnChange();
            permitted = false;
            pending[0].resolve('f1');
            await changePromise;

            permitted = true;
            h.state.changeId = 2;
            const confirmPromise = h.pump.Confirm();
            permitted = false;
            pending[1].resolve('f2');
            await confirmPromise;

            expect(h.pushed).toEqual([]);
            expect(h.reports).toEqual([]);
            expect(h.notes).toEqual([]);
        });

        it('skips pushing when the inbound video track drops while CaptureFrame is in flight', async () => {
            vi.setSystemTime(10_000);
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                CaptureFrame: () => {
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const changePromise = h.pump.OnChange();
            h.state.videoUp = false;
            pending[0].resolve('f1');
            await changePromise;

            expect(h.pushed).toEqual([]);
            expect(h.reports).toEqual([]);
        });

        it('skips pushing in-flight captures and ignores future calls after Dispose', async () => {
            vi.setSystemTime(10_000);
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                CaptureFrame: () => {
                    h.captures.count++;
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const changePromise = h.pump.OnChange();
            h.pump.Dispose();
            pending[0].resolve('f1');
            await changePromise;

            vi.setSystemTime(20_000);
            const afterChange = h.pump.OnChange();
            const afterConfirm = h.pump.Confirm();
            const afterRefresh = h.pump.Refresh();
            expect(h.captures.count).toBe(1);
            await Promise.all([afterChange, afterConfirm, afterRefresh]);
            expect(h.pushed).toEqual([]);
            expect(h.reports).toEqual([]);
            expect(h.notes).toEqual([]);
        });

        it('skips an in-flight Confirm capture and confirmation note when disposed mid-capture', async () => {
            vi.setSystemTime(10_000);
            const deferred = createDeferred<string | null>();
            const h = makeHarness({
                CaptureFrame: () => deferred.promise,
            });

            const confirmPromise = h.pump.Confirm();
            h.pump.Dispose();
            deferred.resolve('f1');
            await confirmPromise;

            expect(h.pushed).toEqual([]);
            expect(h.notes).toEqual([]);
        });

        it('cancels an in-flight capture on CancelPending while allowing subsequent captures', async () => {
            vi.setSystemTime(10_000);
            const pending: Array<ReturnType<typeof createDeferred<string | null>>> = [];
            const h = makeHarness({
                CaptureFrame: () => {
                    h.captures.count++;
                    const d = createDeferred<string | null>();
                    pending.push(d);
                    return d.promise;
                },
            });

            const first = h.pump.OnChange();
            h.pump.CancelPending();
            pending[0].resolve('f1');
            await first;
            expect(h.pushed).toEqual([]);

            h.state.frame = 'f2';
            h.state.changeId = 2;
            const second = h.pump.OnChange();
            expect(h.captures.count).toBe(2);
            pending[1].resolve('f2');
            await second;
            expect(h.pushed).toEqual(['f2']);
        });
    });

    it('a capture that never returns does not stop later changes from being shown', async () => {
        vi.setSystemTime(10_000);
        let calls = 0;
        const h = makeHarness({
            CaptureFrame: () => (++calls === 1 ? new Promise<string | null>(() => undefined) : Promise.resolve('f2')),
        });
        void h.pump.OnChange();
        void h.pump.OnChange(); // arrives while the capture hangs
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.pushed).toEqual(['f2']);
        expect(h.errors).toEqual(['change']);
    });

    it('sends the change frame when the confirmation that replaced its capture gets no frame', async () => {
        vi.setSystemTime(10_000);
        let calls = 0;
        let release!: (v: string) => void;
        const h = makeHarness({
            CaptureFrame: () => {
                calls++;
                if (calls === 1) {
                    return new Promise<string | null>((r) => { release = r; });
                }
                return Promise.resolve(calls === 2 ? null : 'f3');
            },
        });
        const change = h.pump.OnChange();
        await h.pump.Confirm();
        release('f1');
        await change;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(h.pushed).toEqual(['f3']);
        expect(h.notes).toEqual([]);
    });

    it('sends the change frame when the confirmation that cancelled its settle gets no frame', async () => {
        vi.setSystemTime(10_000);
        const frames: Array<string | null> = ['f1', null, 'f3'];
        const h = makeHarness({ CaptureFrame: async () => frames.shift() ?? null });
        await h.pump.OnChange();
        await h.pump.OnChange(); // arms the settle
        await h.pump.Confirm();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(h.pushed).toEqual(['f1', 'f3']);
    });
});
