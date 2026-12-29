import { describe, it, expect } from 'vitest';
import { KeyedSerialTaskQueue } from '../KeyedSerialTaskQueue';

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('KeyedSerialTaskQueue', () => {
    it('serializes tasks for the same key in enqueue order', async () => {
        const q = new KeyedSerialTaskQueue();
        const key = {};
        const order: number[] = [];
        q.enqueue(key, async () => { await delay(20); order.push(1); });
        q.enqueue(key, async () => { await delay(5); order.push(2); });
        q.enqueue(key, async () => { order.push(3); });
        await q.flush();
        expect(order).toEqual([1, 2, 3]);
    });

    it('runs tasks for different keys concurrently', async () => {
        const q = new KeyedSerialTaskQueue();
        const order: string[] = [];
        q.enqueue({}, async () => { await delay(30); order.push('slow'); });
        q.enqueue({}, async () => { order.push('fast'); });
        await q.flush();
        // Different keys → concurrent → the fast one finishes first despite enqueuing second.
        expect(order).toEqual(['fast', 'slow']);
    });

    it('is fire-and-forget — a thrown task resolves undefined, never rejects', async () => {
        const q = new KeyedSerialTaskQueue();
        await expect(q.enqueue({}, async () => { throw new Error('boom'); })).resolves.toBeUndefined();
    });

    it('resolves the task value on success and undefined on isOk-falsy', async () => {
        const q = new KeyedSerialTaskQueue();
        await expect(q.enqueue({}, async () => 'val', { isOk: () => true })).resolves.toBe('val');
        await expect(q.enqueue({}, async () => false, { isOk: (v) => v === true })).resolves.toBeUndefined();
    });

    it('flush reports failures (reject OR isOk-falsy) and rejections (threw) + routes to onError', async () => {
        const errors: unknown[] = [];
        const q = new KeyedSerialTaskQueue({ onError: (e) => errors.push(e) });
        q.enqueue({}, async () => 'ok');
        q.enqueue({}, async () => { throw new Error('boom'); });
        q.enqueue({}, async () => false, { isOk: (v) => v === true });
        const res = await q.flush();
        expect(res).toEqual({ failures: 2, rejections: 1 });
        expect(errors.length).toBe(2);
    });

    it('drains on re-flush — a second flush only counts tasks enqueued after the first', async () => {
        const q = new KeyedSerialTaskQueue();
        q.enqueue({}, async () => { throw new Error('a'); });
        expect(await q.flush()).toEqual({ failures: 1, rejections: 1 });
        q.enqueue({}, async () => 'ok');
        expect(await q.flush()).toEqual({ failures: 0, rejections: 0 });
    });

    it('flush with nothing pending resolves to zero counts', async () => {
        const q = new KeyedSerialTaskQueue();
        expect(await q.flush()).toEqual({ failures: 0, rejections: 0 });
    });

    it('a failed task does not break the chain for its key', async () => {
        const q = new KeyedSerialTaskQueue();
        const key = {};
        const order: number[] = [];
        q.enqueue(key, async () => { throw new Error('boom'); });
        q.enqueue(key, async () => { order.push(2); });
        await q.flush();
        expect(order).toEqual([2]);
    });

    it('passes the label to onError', async () => {
        const seen: Array<string | undefined> = [];
        const q = new KeyedSerialTaskQueue({ onError: (_e, label) => seen.push(label) });
        q.enqueue({}, async () => { throw new Error('boom'); }, { label: 'my-task' });
        await q.flush();
        expect(seen).toEqual(['my-task']);
    });

    it('flush awaits tasks enqueued before it began, not ones enqueued after', async () => {
        const q = new KeyedSerialTaskQueue();
        const done: string[] = [];
        q.enqueue({}, async () => { done.push('first'); });        // fast — in the flush snapshot
        const flushed = q.flush();                                  // snapshots only 'first'
        q.enqueue({}, async () => { await delay(30); done.push('second'); }); // slow, after flush began
        await flushed;
        expect(done).toEqual(['first']);        // flush awaited only 'first'; 'second' is still running
        await q.flush();                         // next window awaits 'second'
        expect(done).toEqual(['first', 'second']);
    });

    it('is self-bounding — many settled tasks do not accumulate (flush still awaits in-flight)', async () => {
        const q = new KeyedSerialTaskQueue();
        for (let i = 0; i < 50; i++) {
            q.enqueue({}, async () => { /* resolves immediately */ });
        }
        // All settle; a flush after they've drained reports zero and resolves promptly.
        await delay(5);
        expect(await q.flush()).toEqual({ failures: 0, rejections: 0 });
    });

    // ── opts.after (cross-key dependency gate) ──────────────────────────────

    it('opts.after gates child task until the dependency key settles', async () => {
        const q = new KeyedSerialTaskQueue();
        const parent = {};
        const child = {};
        const order: string[] = [];

        // Parent task takes 30ms.
        q.enqueue(parent, async () => { await delay(30); order.push('parent'); });
        // Child task is instant but depends on parent — must not start until parent settles.
        q.enqueue(child, async () => { order.push('child'); }, { after: parent });

        await q.flush();
        expect(order).toEqual(['parent', 'child']);
    });

    it('opts.after resolves immediately when dependency key has no pending tasks', async () => {
        const q = new KeyedSerialTaskQueue();
        const parent = {};
        const child = {};
        const order: string[] = [];

        // No tasks enqueued on parent — dependency gate is a resolved promise.
        q.enqueue(child, async () => { order.push('child'); }, { after: parent });
        await q.flush();
        expect(order).toEqual(['child']);
    });

    it('opts.after does not block unrelated keys', async () => {
        const q = new KeyedSerialTaskQueue();
        const parent = {};
        const child = {};
        const unrelated = {};
        const order: string[] = [];

        // Parent is slow.
        q.enqueue(parent, async () => { await delay(40); order.push('parent'); });
        // Child waits for parent.
        q.enqueue(child, async () => { order.push('child'); }, { after: parent });
        // Unrelated key has no dependency — runs concurrently with parent.
        q.enqueue(unrelated, async () => { order.push('unrelated'); });

        await q.flush();
        // Unrelated finishes first (instant, no gate), then parent (40ms), then child (after parent).
        expect(order).toEqual(['unrelated', 'parent', 'child']);
    });

    it('opts.after still serializes with same-key prior tasks', async () => {
        const q = new KeyedSerialTaskQueue();
        const parent = {};
        const child = {};
        const order: string[] = [];

        // Parent is slow.
        q.enqueue(parent, async () => { await delay(20); order.push('parent'); });
        // First child task on child key (no dependency).
        q.enqueue(child, async () => { order.push('child-1'); });
        // Second child task on child key depends on parent — waits for BOTH child-1 AND parent.
        q.enqueue(child, async () => { order.push('child-2'); }, { after: parent });

        await q.flush();
        // child-1 runs immediately (no gate), parent takes 20ms, child-2 waits for both.
        expect(order).toEqual(['child-1', 'parent', 'child-2']);
    });

    it('opts.after still works when the dependency task fails', async () => {
        const q = new KeyedSerialTaskQueue();
        const parent = {};
        const child = {};
        const order: string[] = [];

        // Parent throws — chain must not break.
        q.enqueue(parent, async () => { await delay(15); throw new Error('boom'); });
        // Child depends on parent — should still run after parent settles (even on failure).
        q.enqueue(child, async () => { order.push('child'); }, { after: parent });

        await q.flush();
        expect(order).toEqual(['child']);
    });

    describe('Settled (#6014)', () => {
        it('resolves only after the key\'s latest task settles', async () => {
            const q = new KeyedSerialTaskQueue();
            const key = {};
            const order: string[] = [];

            q.Enqueue(key, async () => { await delay(10); order.push('first'); });
            q.Enqueue(key, async () => { await delay(10); order.push('second'); });
            await q.Settled(key);
            order.push('settled');

            expect(order).toEqual(['first', 'second', 'settled']);
        });

        it('resolves at once for a key with no task', async () => {
            const q = new KeyedSerialTaskQueue();
            const other = {};
            q.Enqueue(other, () => delay(50));

            let settled = false;
            void q.Settled({}).then(() => { settled = true; });
            await Promise.resolve();

            expect(settled).toBe(true);
            await q.Flush();
        });

        it('resolves (does not reject) when the key\'s task failed', async () => {
            const q = new KeyedSerialTaskQueue();
            const key = {};
            q.Enqueue(key, async () => { await delay(5); throw new Error('boom'); });

            await expect(q.Settled(key)).resolves.toBeUndefined();
            expect((await q.Flush()).rejections).toBe(1);
        });

        it('is a pure read — it neither enqueues nor delays later tasks', async () => {
            const q = new KeyedSerialTaskQueue();
            const key = {};
            await q.Settled(key);
            expect(await q.Flush()).toEqual({ failures: 0, rejections: 0 });
        });
    });

    describe('Enqueue ready option (#6045)', () => {
        it('does not run the task before `ready` resolves', async () => {
            const q = new KeyedSerialTaskQueue();
            const order: string[] = [];
            let release!: () => void;
            const ready = new Promise<void>((r) => { release = r; });

            void q.Enqueue({}, async () => { order.push('task'); }, { ready });
            await delay(10);
            expect(order).toEqual([]);

            release();
            await q.Flush();
            expect(order).toEqual(['task']);
        });

        it('makes Flush wait for a task still gated on `ready`', async () => {
            const q = new KeyedSerialTaskQueue();
            let release!: () => void;
            const ready = new Promise<void>((r) => { release = r; });
            void q.Enqueue({}, async () => undefined, { ready });

            let flushed = false;
            const flush = q.Flush().then(() => { flushed = true; });
            await delay(10);
            expect(flushed).toBe(false);

            release();
            await flush;
            expect(flushed).toBe(true);
        });

        it('still runs the task when `ready` rejects', async () => {
            const q = new KeyedSerialTaskQueue();
            const order: string[] = [];
            const ready = Promise.reject(new Error('log write failed'));

            void q.Enqueue({}, async () => { order.push('task'); }, { ready });
            await q.Flush();
            expect(order).toEqual(['task']);
        });

        it('keeps per-key order when `ready` rejects before the prior task finishes', async () => {
            const q = new KeyedSerialTaskQueue();
            const key = {};
            const order: string[] = [];

            void q.Enqueue(key, async () => { await delay(20); order.push('prior'); });
            void q.Enqueue(key, async () => { order.push('next'); }, { ready: Promise.reject(new Error('log write failed')) });
            await q.Flush();

            expect(order).toEqual(['prior', 'next']);
        });

        it('holds back only its own key, not other keys', async () => {
            const q = new KeyedSerialTaskQueue();
            const order: string[] = [];
            let release!: () => void;
            const ready = new Promise<void>((r) => { release = r; });

            void q.Enqueue({}, async () => { order.push('gated'); }, { ready });
            void q.Enqueue({}, async () => { order.push('free'); });
            await delay(10);
            expect(order).toEqual(['free']);

            release();
            await q.Flush();
            expect(order).toEqual(['free', 'gated']);
        });
    });

    describe('callback error resilience and Flush epoch isolation', () => {
        it('never rejects Enqueue, Settled, or Flush when opts.isOk throws, and keeps per-key/after ordering', async () => {
            const errors: unknown[] = [];
            const q = new KeyedSerialTaskQueue({ onError: (e) => errors.push(e) });
            const keyA = {};
            const keyB = {};
            const events: string[] = [];

            const first = q.Enqueue(keyA, async () => 'val', {
                label: 'bad-isOk',
                isOk: () => { throw new Error('isOk exploded'); },
            });
            let releaseSlowB!: () => void;
            const slowB = new Promise<void>((r) => { releaseSlowB = r; });
            void q.Enqueue(keyB, async () => {
                events.push('b1-start');
                await slowB;
                events.push('b1-end');
            });
            void q.Enqueue(keyB, async () => {
                events.push('b2-start');
            }, { after: keyA });

            await expect(first).resolves.toBeUndefined();
            await expect(q.Settled(keyA)).resolves.toBeUndefined();
            await delay(10);
            expect(events).toEqual(['b1-start']);

            releaseSlowB();
            const res = await q.Flush();
            expect(res).toEqual({ failures: 1, rejections: 1 });
            expect(events).toEqual(['b1-start', 'b1-end', 'b2-start']);
            expect(errors).toHaveLength(1);
            expect((errors[0] as Error).message).toBe('isOk exploded');
        });

        it('never rejects Flush or breaks { after } serialization when onError throws', async () => {
            const q = new KeyedSerialTaskQueue({
                onError: () => { throw new Error('onError exploded'); },
            });
            const keyA = {};
            const keyB = {};
            const events: string[] = [];

            let releaseSlowB!: () => void;
            const slowB = new Promise<void>((r) => { releaseSlowB = r; });

            void q.Enqueue(keyA, async () => { throw new Error('task failed'); }, { label: 'failing-a' });
            void q.Enqueue(keyB, async () => {
                events.push('b1-start');
                await slowB;
                events.push('b1-end');
            });
            void q.Enqueue(keyB, async () => {
                events.push('b2-start');
            }, { after: keyA });

            await delay(10);
            expect(events).toEqual(['b1-start']);

            releaseSlowB();
            await expect(q.Flush()).resolves.toEqual({ failures: 1, rejections: 1 });
            expect(events).toEqual(['b1-start', 'b1-end', 'b2-start']);
        });

        it('does not let Flush steal or zero failures from tasks enqueued after Flush began', async () => {
            const q = new KeyedSerialTaskQueue();
            let releaseSlow!: () => void;
            const slow = new Promise<void>((r) => { releaseSlow = r; });

            void q.Enqueue({}, async () => { await slow; return 'ok'; });
            const flush1Promise = q.Flush();

            // Enqueued AFTER flush1 began, fails BEFORE slow task settles.
            const postFlushFailure = q.Enqueue({}, async () => { throw new Error('post-flush boom'); });
            await postFlushFailure;

            releaseSlow();
            const flush1Result = await flush1Promise;
            const flush2Result = await q.Flush();

            expect(flush1Result).toEqual({ failures: 0, rejections: 0 });
            expect(flush2Result).toEqual({ failures: 1, rejections: 1 });
        });
    });
});
