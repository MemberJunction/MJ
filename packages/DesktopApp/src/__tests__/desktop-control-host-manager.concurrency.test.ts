import { describe, expect, it, vi } from 'vitest';
import type { ControlAuditLogEntry } from '@memberjunction/ai-control-security-core';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import {
    DESKTOP_CONTROL_AUDIT_BUFFER_KEY,
    DesktopControlHostManager,
} from '../control/desktop-control-host-manager.js';
import type {
    DesktopActiveWindowInfo,
    DesktopCursorPoint,
    INativeDesktopInputBackend,
} from '../control/desktop-control-contracts.js';
import {
    FakeBrowserWindow,
    FakeBrowserWindowFactory,
    FakeGlobalShortcutHost,
    FakeScreenHost,
} from './test-fakes.js';

function createDeferred<T = void>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
} {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function createBaseBackend(overrides: Partial<INativeDesktopInputBackend> = {}): INativeDesktopInputBackend {
    const defaultWindow: DesktopActiveWindowInfo = {
        AppName: 'Workspace App',
        BundleId: 'com.example.workspace',
        ProcessName: 'workspace',
        WindowTitle: 'Item 1',
        IsSecureDesktop: false,
        Bounds: { X: 0, Y: 0, Width: 1200, Height: 800 },
    };
    return {
        Platform: 'darwin',
        CheckAccessibilityPermission: vi.fn(async () => true),
        RequestAccessibilityPermission: vi.fn(async () => true),
        GetActiveWindowInfo: vi.fn(async () => defaultWindow),
        GetVisibleWindows: vi.fn(async () => [defaultWindow]),
        GetTargetAtPoint: vi.fn(async () => defaultWindow),
        GetAccessibilityTree: vi.fn(async () => null),
        CaptureScreenSnapshot: vi.fn(async () => 'PNG'),
        GetCursorPosition: vi.fn(async (): Promise<DesktopCursorPoint> => ({ X: 100, Y: 100 })),
        MoveMouse: vi.fn(async () => undefined),
        Click: vi.fn(async () => undefined),
        DoubleClick: vi.fn(async () => undefined),
        Drag: vi.fn(async () => undefined),
        Scroll: vi.fn(async () => undefined),
        TypeText: vi.fn(async () => undefined),
        KeyPress: vi.fn(async () => undefined),
        ...overrides,
    };
}

describe('DesktopControlHostManager concurrency and lifecycle state consistency', () => {
    it('serializes concurrent audit buffer drains without duplicating or dropping entries', async () => {
        const stateStore = new InMemoryDesktopStateStore();
        let sinkOnline = false;
        const firstEmitStarted = createDeferred<void>();
        const releaseFirstEmit = createDeferred<void>();
        const emittedIds: string[] = [];
        let emitCallCount = 0;

        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: createBaseBackend(),
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            StateStore: stateStore,
            AuditSink: {
                Emit: async (entry: ControlAuditLogEntry) => {
                    if (!sinkOnline) {
                        return false;
                    }
                    emitCallCount += 1;
                    if (emitCallCount === 1) {
                        firstEmitStarted.resolve();
                        await releaseFirstEmit.promise;
                    }
                    emittedIds.push(entry.AuditId);
                    return true;
                },
            },
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            // Buffer two audit entries while sink is offline
            await manager.RequestControlLease({
                RequestId: 'req-audit-1',
                SessionId: 'session-a',
                RequesterName: 'user-a',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-audit-1', true);

            const expectedIds = manager.GetAuditLog().map((e) => e.AuditId);
            expect(expectedIds).toHaveLength(2);
            expect(manager.GetStateSnapshot().PendingAuditCount).toBe(2);

            // Bring sink online and trigger two concurrent drains
            sinkOnline = true;
            const flush1 = manager.FlushPendingAuditEntries();
            await firstEmitStarted.promise;
            const flush2 = manager.FlushPendingAuditEntries();

            releaseFirstEmit.resolve();
            const [count1, count2] = await Promise.all([flush1, flush2]);

            expect(emittedIds).toEqual(expectedIds);
            expect(count1 + count2).toBe(expectedIds.length);
            expect(manager.GetStateSnapshot().PendingAuditCount).toBe(0);
            expect(await stateStore.ReadItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY)).toBeNull();
        } finally {
            manager.Dispose();
        }
    });

    it('blocks an in-flight mutating action when UpdateManagedPolicy lowers the active lease ceiling to SeeOnly', async () => {
        const guardStarted = createDeferred<void>();
        const releaseGuard = createDeferred<void>();
        const clickSpy = vi.fn(async () => undefined);

        const backend = createBaseBackend({
            Click: clickSpy,
            GetActiveWindowInfo: vi.fn(async () => {
                guardStarted.resolve();
                await releaseGuard.promise;
                return {
                    AppName: 'Workspace App',
                    BundleId: 'com.example.workspace',
                    WindowTitle: 'Item 1',
                    IsSecureDesktop: false,
                };
            }),
        });

        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            ManagedPolicy: {
                LockedSupportPermissionCeiling: 'ActSupervised',
            },
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.RequestControlLease({
                RequestId: 'req-policy-1',
                SessionId: 'session-a',
                RequesterName: 'user-a',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-policy-1', true);

            const actionPromise = manager.ExecuteAction({ Kind: 'click', X: 120, Y: 140 });
            await guardStarted.promise;

            // Lower the managed policy ceiling while the mutating action is awaiting guard inspection
            await manager.UpdateManagedPolicy({
                LockedSupportPermissionCeiling: 'SeeOnly',
            });
            expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe('active');
            expect(manager.GetStateSnapshot().ActiveLease?.EffectiveLevel).toBe('SeeOnly');

            releaseGuard.resolve();
            const result = await actionPromise;

            expect(result.Allowed).toBe(false);
            expect(result.Executed).toBe(false);
            expect(clickSpy).not.toHaveBeenCalled();
        } finally {
            manager.Dispose();
        }
    });

    it('blocks pointer dispatch when SetSharedDisplayBounds changes between coordinate validation and execution', async () => {
        const hitTestStarted = createDeferred<void>();
        const releaseHitTest = createDeferred<void>();
        const hitTestedPoints: Array<{ X: number; Y: number }> = [];
        const clickSpy = vi.fn(async () => undefined);

        const backend = createBaseBackend({
            Click: clickSpy,
            GetTargetAtPoint: vi.fn(async (x: number, y: number) => {
                hitTestedPoints.push({ X: x, Y: y });
                hitTestStarted.resolve();
                await releaseHitTest.promise;
                return {
                    AppName: 'Workspace App',
                    BundleId: 'com.example.workspace',
                    WindowTitle: 'Item 1',
                    IsSecureDesktop: false,
                };
            }),
        });

        const screenHost = new FakeScreenHost();
        const display1 = screenHost.Displays[0].Bounds;
        const display2 = screenHost.Displays[1].Bounds;

        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: screenHost,
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.SetScreenShareActive(true);
            manager.SetSharedDisplayBounds(display1);
            await manager.RequestControlLease({
                RequestId: 'req-bounds-1',
                SessionId: 'session-a',
                RequesterName: 'user-a',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-bounds-1', true);

            const actionPromise = manager.ExecuteAction({
                Kind: 'click',
                X: 100,
                Y: 120,
                CoordinateSpace: 'shared-display',
            });
            await hitTestStarted.promise;

            // Display 1 coordinates were inspected by the target guard
            expect(hitTestedPoints).toEqual([{ X: 100, Y: 120 }]);

            // Switch shared display bounds to display 2 before dispatch completes
            manager.SetSharedDisplayBounds(display2);

            releaseHitTest.resolve();
            const result = await actionPromise;

            expect(result.Allowed).toBe(false);
            expect(result.Executed).toBe(false);
            expect(clickSpy).not.toHaveBeenCalled();
        } finally {
            manager.Dispose();
        }
    });

    it('blocks pointer dispatch when the shared display is rescaled while the target guard is running', async () => {
        const hitTestStarted = createDeferred<void>();
        const releaseHitTest = createDeferred<void>();
        const clickSpy = vi.fn(async () => undefined);

        const backend = createBaseBackend({
            Click: clickSpy,
            GetTargetAtPoint: vi.fn(async () => {
                hitTestStarted.resolve();
                await releaseHitTest.promise;
                return {
                    AppName: 'Workspace App',
                    BundleId: 'com.example.workspace',
                    WindowTitle: 'Item 1',
                    IsSecureDesktop: false,
                };
            }),
        });
        const screenHost = new FakeScreenHost();
        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: screenHost,
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.SetScreenShareActive(true);
            manager.SetSharedDisplayBounds(screenHost.Displays[0].Bounds);
            await manager.RequestControlLease({
                RequestId: 'req-rescale-1',
                SessionId: 'session-a',
                RequesterName: 'user-a',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-rescale-1', true);

            const actionPromise = manager.ExecuteAction({
                Kind: 'click',
                X: 100,
                Y: 120,
                CoordinateSpace: 'shared-display',
            });
            await hitTestStarted.promise;

            // No display-metrics event reaches the manager, only the live geometry changes
            screenHost.Displays[0] = {
                ...screenHost.Displays[0],
                Bounds: { X: 0, Y: 0, Width: 1280, Height: 720 },
                ScaleFactor: 3,
            };

            releaseHitTest.resolve();
            const result = await actionPromise;

            expect(result.Allowed).toBe(false);
            expect(result.Executed).toBe(false);
            expect(clickSpy).not.toHaveBeenCalled();
        } finally {
            manager.Dispose();
        }
    });

    it('prevents queued overlay sync from creating or showing overlay windows after Dispose', async () => {
        const firstLoadStarted = createDeferred<void>();
        const releaseFirstLoad = createDeferred<void>();
        const createdWindows: FakeBrowserWindow[] = [];
        let loadCallCount = 0;

        class DeferredWindowFactory extends FakeBrowserWindowFactory {
            public override CreateWindow(options: Parameters<FakeBrowserWindowFactory['CreateWindow']>[0]): FakeBrowserWindow {
                const win = super.CreateWindow(options);
                const origLoad = win.LoadURL.bind(win);
                win.LoadURL = async (url: string) => {
                    loadCallCount += 1;
                    if (loadCallCount === 1) {
                        firstLoadStarted.resolve();
                        await releaseFirstLoad.promise;
                    }
                    await origLoad(url);
                };
                createdWindows.push(win);
                return win;
            }
        }

        const winFactory = new DeferredWindowFactory();
        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: createBaseBackend(),
            WindowFactory: winFactory,
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        // Start screen share so an initial overlay sync enters LoadURL
        const sharePromise = manager.SetScreenShareActive(true);
        await firstLoadStarted.promise;

        // Queue a second overlay sync behind the in-flight LoadURL
        await manager.RequestControlLease({
            RequestId: 'req-dispose-1',
            SessionId: 'session-a',
            RequesterName: 'user-a',
            RequesterKind: 'agent',
            RequestedLevel: 'ActSupervised',
        });
        const approvePromise = manager.RespondToConsentRequest('req-dispose-1', true);

        // Dispose while the first overlay sync is still suspended and the second is queued
        manager.Dispose();

        // Allow pending LoadURL and queued overlay sync tasks to settle
        releaseFirstLoad.resolve();
        await Promise.all([sharePromise, approvePromise]);

        expect(manager.BorderWindow).toBeNull();
        expect(manager.HudWindow).toBeNull();
        expect(manager.GetStateSnapshot().OverlayState).toBe('off');
        expect(manager.GetStateSnapshot().ScreenShareActive).toBe(false);
        for (const win of createdWindows) {
            expect(win.IsDestroyed()).toBe(true);
            expect(win.IsVisible()).toBe(false);
        }
    });
});
