import { describe, it, expect, vi } from 'vitest';
import { CoalescedCaller, SettleCoalescedBatch } from '../generic/coalescedBatch';

vi.mock('../generic/logging', () => ({ LogWarning: vi.fn() }));

interface Caller extends CoalescedCaller<string> {
    Request: string;
    Outcome: Promise<string>;
}

function makeCaller(request: string): Caller {
    let resolve!: (r: string) => void;
    let reject!: (e: unknown) => void;
    const outcome = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
    return { Request: request, Outcome: outcome, resolve, reject };
}

/** Answers a request alone; the request named 'bad' fails, as it would on the server. */
async function answerAlone(caller: Caller): Promise<string> {
    if (caller.Request === 'bad') {
        throw new Error('bad request');
    }
    return `alone:${caller.Request}`;
}

describe('SettleCoalescedBatch', () => {
    it('settles every caller from the merged run when it succeeds', async () => {
        const callers = [makeCaller('a'), makeCaller('b')];
        const runAlone = vi.fn(answerAlone);

        await SettleCoalescedBatch(callers, async cs => cs.map(c => `merged:${c.Request}`), runAlone, 'test');

        expect(await Promise.all(callers.map(c => c.Outcome))).toEqual(['merged:a', 'merged:b']);
        expect(runAlone).not.toHaveBeenCalled();
    });

    it('a caller callback that throws after a successful merged run is not mistaken for a failed batch', async () => {
        const first = makeCaller('a');
        const brokenCaller: Caller = { ...first, resolve: () => { throw new Error('caller callback broke'); } };
        const runAlone = vi.fn(answerAlone);

        await expect(SettleCoalescedBatch([brokenCaller, makeCaller('b')], async cs => cs.map(c => `merged:${c.Request}`), runAlone, 'test'))
            .rejects.toThrow('caller callback broke');
        expect(runAlone).not.toHaveBeenCalled();
    });

    it('when the merged run throws, runs each caller once alone so only the bad one fails', async () => {
        const callers = [makeCaller('a'), makeCaller('bad'), makeCaller('c')];
        const runAlone = vi.fn(answerAlone);

        await SettleCoalescedBatch(callers, async () => { throw new Error('merged failed'); }, runAlone, 'test');

        const settled = await Promise.allSettled(callers.map(c => c.Outcome));
        expect(settled[0]).toEqual({ status: 'fulfilled', value: 'alone:a' });
        expect(settled[1].status).toBe('rejected');
        expect((settled[1] as PromiseRejectedResult).reason.message).toBe('bad request');
        expect(settled[2]).toEqual({ status: 'fulfilled', value: 'alone:c' });
        expect(runAlone).toHaveBeenCalledTimes(3);
    });

    it('runs a lone caller alone without a merged run, and does not retry its failure', async () => {
        const lone = makeCaller('bad');
        const runMerged = vi.fn(async (cs: Caller[]) => cs.map(() => 'merged'));
        const runAlone = vi.fn(answerAlone);

        await SettleCoalescedBatch([lone], runMerged, runAlone, 'test');

        await expect(lone.Outcome).rejects.toThrow('bad request');
        expect(runMerged).not.toHaveBeenCalled();
        expect(runAlone).toHaveBeenCalledTimes(1);
    });

    it('treats a merged result count that does not match the callers as a merged failure', async () => {
        const callers = [makeCaller('a'), makeCaller('b')];

        await SettleCoalescedBatch(callers, async () => ['only-one'], answerAlone, 'test');

        expect(await Promise.all(callers.map(c => c.Outcome))).toEqual(['alone:a', 'alone:b']);
    });

    it('does nothing for an empty batch', async () => {
        const runMerged = vi.fn(async () => []);
        const runAlone = vi.fn(answerAlone);

        await SettleCoalescedBatch([], runMerged, runAlone, 'test');

        expect(runMerged).not.toHaveBeenCalled();
        expect(runAlone).not.toHaveBeenCalled();
    });
});
