import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StartupManager, IStartupSink } from '../generic/RegisterForStartup';
import { ILocalStorageProvider, IMetadataProvider } from '../generic/interfaces';
import { UserInfo } from '../generic/securityInfo';

// Mock storage provider needed by LocalCacheManager initialization — partial double,
// seam-cast to the interface the consumer expects.
const mockStorageProvider = {
    GetItems: () => Promise.resolve([]),
    SetItems: () => Promise.resolve(),
    RemoveItems: () => Promise.resolve(),
} as unknown as ILocalStorageProvider;

const mockMetadataProvider = {
    LocalStorageProvider: mockStorageProvider,
} as unknown as IMetadataProvider;

describe('StartupManager deferredDelay feature', () => {
    beforeEach(() => {
        StartupManager.Instance.Reset();
        vi.useFakeTimers();
    });

    it('should immediately fire a deferred startup sink if deferredDelay is not set', async () => {
        let called = false;
        const mockSink: IStartupSink = {
            HandleStartup: async () => {
                called = true;
            }
        };

        StartupManager.Instance.Register({
            constructor: class DummyClass implements IStartupSink {
                HandleStartup = mockSink.HandleStartup;
            },
            getInstance: () => mockSink,
            options: { deferred: true }
        });

        // Run startup
        await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider);

        // Immediate check should be true because there is no delay
        expect(called).toBe(true);
    });

    it('should delay the HandleStartup execution by deferredDelay milliseconds', async () => {
        let called = false;
        const mockSink: IStartupSink = {
            HandleStartup: async () => {
                called = true;
            }
        };

        StartupManager.Instance.Register({
            constructor: class DelayClass implements IStartupSink {
                HandleStartup = mockSink.HandleStartup;
            },
            getInstance: () => mockSink,
            options: { deferred: true, deferredDelay: 500 }
        });

        // Run startup
        await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider);

        // Should not have been called yet since delay is 500ms
        expect(called).toBe(false);

        // Advance timers by 200ms - still should not be called
        await vi.advanceTimersByTimeAsync(200);
        expect(called).toBe(false);

        // Advance timers by another 300ms (total 500ms) - should be called now
        await vi.advanceTimersByTimeAsync(300);
        expect(called).toBe(true);
    });

    it('runs and awaits deferred engines immediately when awaitDeferred is true', async () => {
        let finished = false;
        const mockSink: IStartupSink = {
            HandleStartup: async () => {
                await Promise.resolve();
                finished = true;
            }
        };

        StartupManager.Instance.Register({
            constructor: class EagerDeferred implements IStartupSink {
                HandleStartup = mockSink.HandleStartup;
            },
            getInstance: () => mockSink,
            options: { deferred: true, deferredDelay: 15000 }
        });

        await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider, { awaitDeferred: true });

        // Must already have completed without advancing the 15s timer
        expect(finished).toBe(true);
    });

    it('FlushDeferredEngines cancels pending delayed timers, runs them immediately, and awaits completion', async () => {
        let calls = 0;
        let finished = false;
        const mockSink: IStartupSink = {
            HandleStartup: async () => {
                calls++;
                await Promise.resolve();
                finished = true;
            }
        };

        StartupManager.Instance.Register({
            constructor: class FlushableDeferred implements IStartupSink {
                HandleStartup = mockSink.HandleStartup;
            },
            getInstance: () => mockSink,
            options: { deferred: true, deferredDelay: 5000 }
        });

        await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider);
        expect(calls).toBe(0);

        await StartupManager.Instance.FlushDeferredEngines();
        expect(calls).toBe(1);
        expect(finished).toBe(true);

        // Advancing past the original 5s delay must NOT double-run the sink
        await vi.advanceTimersByTimeAsync(6000);
        expect(calls).toBe(1);
    });

    it('Startup without awaitDeferred returns before delayed deferred engines run', async () => {
        let called = false;
        const mockSink: IStartupSink = {
            HandleStartup: async () => {
                called = true;
            }
        };

        StartupManager.Instance.Register({
            constructor: class LazyDeferred implements IStartupSink {
                HandleStartup = mockSink.HandleStartup;
            },
            getInstance: () => mockSink,
            options: { deferred: true, deferredDelay: 5000 }
        });

        const result = await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider);
        expect(result.success).toBe(true);
        expect(called).toBe(false);

        await vi.advanceTimersByTimeAsync(5000);
        expect(called).toBe(true);
    });

    it('Reset clears pending deferred timers so they never fire afterward', async () => {
        let called = false;
        const mockSink: IStartupSink = {
            HandleStartup: async () => {
                called = true;
            }
        };

        StartupManager.Instance.Register({
            constructor: class ResetDeferred implements IStartupSink {
                HandleStartup = mockSink.HandleStartup;
            },
            getInstance: () => mockSink,
            options: { deferred: true, deferredDelay: 5000 }
        });

        await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider);
        expect(called).toBe(false);

        StartupManager.Instance.Reset();
        await vi.advanceTimersByTimeAsync(20000);
        expect(called).toBe(false);
    });

    it('surfaces deferred failures in FlushDeferredEngines and folds fatal awaited failures into Startup result', async () => {
        const boom = new Error('deferred boom');
        const failingSink: IStartupSink = {
            HandleStartup: async () => {
                throw boom;
            }
        };

        class SilentFailDeferred implements IStartupSink {
            HandleStartup = failingSink.HandleStartup;
        }
        StartupManager.Instance.Register({
            constructor: SilentFailDeferred,
            getInstance: () => failingSink,
            options: { deferred: true, deferredDelay: 5000, severity: 'silent' }
        });

        await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider);
        const flushed = await StartupManager.Instance.FlushDeferredEngines();
        expect(flushed).toHaveLength(1);
        expect(flushed[0].className).toBe('SilentFailDeferred');
        expect(flushed[0].success).toBe(false);
        expect(flushed[0].severity).toBe('silent');
        expect(flushed[0].error).toBe(boom);

        StartupManager.Instance.Reset();
        class FatalDeferred implements IStartupSink {
            HandleStartup = failingSink.HandleStartup;
        }
        StartupManager.Instance.Register({
            constructor: FatalDeferred,
            getInstance: () => failingSink,
            options: { deferred: true, deferredDelay: 5000, severity: 'fatal' }
        });

        const fatalRes = await StartupManager.Instance.Startup(true, {} as UserInfo, mockMetadataProvider, { awaitDeferred: true });
        expect(fatalRes.success).toBe(false);
        expect(fatalRes.fatalError).toBe(boom);
        expect(fatalRes.results.some(r => r.className === 'FatalDeferred' && !r.success)).toBe(true);
    });
});
