import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ShutdownRegistry, IShutdownable } from '../ShutdownRegistry';

describe('ShutdownRegistry', () => {
    beforeEach(() => {
        ShutdownRegistry.Instance.ResetForTests();
    });

    it('is a singleton via BaseSingleton', () => {
        const a = ShutdownRegistry.Instance;
        const b = ShutdownRegistry.Instance;
        expect(a).toBe(b);
    });

    it('registers items and reports count', () => {
        const reg = ShutdownRegistry.Instance;
        const item: IShutdownable = { Shutdown: () => {} };
        reg.Register(item);
        expect(reg.Count).toBe(1);
        reg.Register(item); // duplicate ignored
        expect(reg.Count).toBe(1);
    });

    it('Unregister returns true on success and false on missing', () => {
        const reg = ShutdownRegistry.Instance;
        const item: IShutdownable = { Shutdown: () => {} };
        expect(reg.Unregister(item)).toBe(false);
        reg.Register(item);
        expect(reg.Unregister(item)).toBe(true);
        expect(reg.Count).toBe(0);
    });

    it('ShutdownAll calls each registered Shutdown exactly once', async () => {
        const reg = ShutdownRegistry.Instance;
        const sa = vi.fn();
        const sb = vi.fn().mockResolvedValue(undefined);
        reg.Register({ Shutdown: sa });
        reg.Register({ Shutdown: sb });
        await reg.ShutdownAll();
        expect(sa).toHaveBeenCalledTimes(1);
        expect(sb).toHaveBeenCalledTimes(1);
        expect(reg.Count).toBe(0);
    });

    it('continues shutdowns even when one throws', async () => {
        const reg = ShutdownRegistry.Instance;
        // Suppress the expected console.error from ShutdownAll
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const sa = vi.fn(() => { throw new Error('boom'); });
        const sb = vi.fn();
        reg.Register({ ShutdownName: 'thrower', Shutdown: sa });
        reg.Register({ Shutdown: sb });
        await reg.ShutdownAll();
        expect(sa).toHaveBeenCalled();
        expect(sb).toHaveBeenCalled();
        expect(errSpy).toHaveBeenCalledWith(
            expect.stringContaining('thrower'),
            expect.any(Error)
        );
        errSpy.mockRestore();
    });

    it('awaits async Shutdown returns', async () => {
        const reg = ShutdownRegistry.Instance;
        let settled = false;
        reg.Register({
            Shutdown: () => new Promise<void>((resolve) => {
                setTimeout(() => { settled = true; resolve(); }, 0);
            }),
        });
        await reg.ShutdownAll();
        expect(settled).toBe(true);
    });

    it('IsShuttingDown flips during ShutdownAll', async () => {
        const reg = ShutdownRegistry.Instance;
        let observedDuringShutdown = false;
        reg.Register({
            Shutdown: () => { observedDuringShutdown = reg.IsShuttingDown; },
        });
        expect(reg.IsShuttingDown).toBe(false);
        await reg.ShutdownAll();
        expect(observedDuringShutdown).toBe(true);
    });

    it('List returns a copy of registered items', () => {
        const reg = ShutdownRegistry.Instance;
        const item: IShutdownable = { Shutdown: () => {} };
        reg.Register(item);
        const list = reg.List();
        expect(list).toEqual([item]);
        list.length = 0; // mutate copy
        expect(reg.Count).toBe(1);
    });

    it('coalesces concurrent ShutdownAll calls and preserves sequential teardown order', async () => {
        const reg = ShutdownRegistry.Instance;
        const order: string[] = [];
        let releaseA!: () => void;
        let aRunning = false;
        let aStarted = false;

        reg.Register({
            ShutdownName: 'A',
            Shutdown: () => {
                if (aStarted) {
                    // Idempotent fast-return when called a second time while first drain is in flight.
                    return;
                }
                aStarted = true;
                aRunning = true;
                order.push('A-start');
                return new Promise<void>((resolve) => {
                    releaseA = () => {
                        aRunning = false;
                        order.push('A-end');
                        resolve();
                    };
                });
            },
        });
        reg.Register({
            ShutdownName: 'B',
            Shutdown: () => {
                expect(aRunning).toBe(false);
                order.push('B');
            },
        });

        let firstResolved = false;
        let secondResolved = false;
        const p1 = reg.ShutdownAll().then(() => { firstResolved = true; });
        const p2 = reg.ShutdownAll().then(() => { secondResolved = true; });

        await Promise.resolve();
        await Promise.resolve();
        expect(order).toEqual(['A-start']);
        expect(firstResolved).toBe(false);
        expect(secondResolved).toBe(false);

        releaseA();
        await Promise.all([p1, p2]);
        expect(firstResolved).toBe(true);
        expect(secondResolved).toBe(true);
        expect(order).toEqual(['A-start', 'A-end', 'B']);
        expect(reg.Count).toBe(0);
    });

    it('drains items registered mid-shutdown instead of dropping them', async () => {
        const reg = ShutdownRegistry.Instance;
        const order: string[] = [];
        const lateShutdown = vi.fn(() => { order.push('late'); });

        reg.Register({
            ShutdownName: 'first',
            Shutdown: async () => {
                order.push('first-start');
                await Promise.resolve();
                reg.Register({ ShutdownName: 'late', Shutdown: lateShutdown });
                order.push('first-end');
            },
        });

        await reg.ShutdownAll();
        expect(lateShutdown).toHaveBeenCalledTimes(1);
        expect(order).toEqual(['first-start', 'first-end', 'late']);
        expect(reg.Count).toBe(0);
    });
});
