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
import { DesktopRealtimeMiniBarController } from '../main/desktop-companion-windows.js';
import { ToggleMiniBarDesktopControl } from '../main/electron-main.js';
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

function build(overrides: Partial<ConstructorParameters<typeof DesktopControlHostManager>[0]> = {}) {
    const screenHost = new FakeScreenHost();
    const manager = new DesktopControlHostManager({
        Platform: 'darwin',
        DesktopControlEnabled: true,
        InputBackend: createBaseBackend(),
        WindowFactory: new FakeBrowserWindowFactory(),
        ScreenHost: screenHost,
        GlobalShortcutHost: new FakeGlobalShortcutHost(),
        TakeoverPollIntervalMs: 60_000,
        ...overrides,
    });
    return { manager, screenHost };
}

function lease(RequestId: string) {
    return { RequestId, SessionId: 's', RequesterName: 'agent', RequesterKind: 'agent' as const, RequestedLevel: 'ActSupervised' as const };
}

/** Starts a click that waits inside the target guard, runs `during`, then finishes it. */
async function clickWith(during: (m: DesktopControlHostManager, s: FakeScreenHost) => Promise<void> | void) {
    const started = createDeferred<void>();
    const release = createDeferred<void>();
    const { manager, screenHost } = build({
        InputBackend: createBaseBackend({
            GetTargetAtPoint: vi.fn(async () => {
                started.resolve();
                await release.promise;
                return { AppName: 'Workspace App', BundleId: 'com.example.workspace', WindowTitle: 'Item 1', IsSecureDesktop: false };
            }),
        }),
    });
    await manager.SetScreenShareActive(true);
    manager.SetSharedDisplayBounds(screenHost.Displays[0].Bounds);
    await manager.RequestControlLease(lease('r1'));
    await manager.RespondToConsentRequest('r1', true);
    const action = manager.ExecuteAction({ Kind: 'click', X: 100, Y: 120, CoordinateSpace: 'shared-display' });
    await started.promise;
    await during(manager, screenHost);
    release.resolve();
    const result = await action;
    manager.Dispose();
    return result;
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
            DesktopControlEnabled: true,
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
            DesktopControlEnabled: true,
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
            DesktopControlEnabled: true,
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
            DesktopControlEnabled: true,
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
            DesktopControlEnabled: true,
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

    it('a picker grant denies the unanswered consent request with an audit entry and then activates', async () => {
        const pendingIds: Array<string | null> = [];
        const { manager, screenHost } = build({
            OnStateChanged: (snapshot) => pendingIds.push(snapshot.PendingLease?.RequestId ?? null),
        });
        await manager.RequestControlLease(lease('r1'));
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(screenHost.Displays[0].Bounds);
        expect(pendingIds.at(-1)).toBe('r1');

        const granted = await manager.GrantQuickControlFromPicker({ SessionId: 'picker-1' });

        expect(granted?.Status).toBe('active');
        expect(pendingIds.at(-1)).toBeNull();
        expect(manager.GetAuditLog().map((e) => e.ActionVerb)).toEqual([
            'requestControlLease',
            'denyControlLease',
            'approveControlLease',
        ]);
        manager.Dispose();
    });

    it('ends a consent request that nobody answers within 2 minutes, with an audit entry, and accepts a new one', async () => {
        vi.useFakeTimers();
        try {
            const pendingIds: Array<string | null> = [];
            const { manager } = build({
                OnStateChanged: (snapshot) => pendingIds.push(snapshot.PendingLease?.RequestId ?? null),
            });
            const unanswered = await manager.RequestControlLease(lease('r1'));
            expect(pendingIds).toEqual(['r1']);

            await vi.advanceTimersByTimeAsync(2 * 60 * 1000);

            expect(pendingIds).toEqual(['r1', null]);
            expect(manager.GetAuditLog().at(-1)).toMatchObject({
                ActionVerb: 'denyControlLease',
                LeaseId: unanswered.LeaseId,
                ActorKind: 'system',
                Outcome: 'denied',
                ErrorCode: 'request_expired',
            });
            expect((await manager.RequestControlLease(lease('r2'))).Status).toBe('pending');
            manager.Dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('writes an audit entry for the active lease that a new approval replaces', async () => {
        const { manager } = build();
        const first = await manager.RequestControlLease(lease('r1'));
        await manager.RespondToConsentRequest('r1', true);
        await manager.RequestControlLease(lease('r2'));

        await manager.RespondToConsentRequest('r2', true);

        const log = manager.GetAuditLog();
        expect(log.map((e) => e.ActionVerb)).toEqual([
            'requestControlLease',
            'approveControlLease',
            'requestControlLease',
            'revokeControlLease',
            'approveControlLease',
        ]);
        expect(log[3]).toMatchObject({ LeaseId: first.LeaseId, ActorKind: 'system', Outcome: 'revoked' });
        manager.Dispose();
    });

    it('two picker grants in the same millisecond both activate', async () => {
        const { manager, screenHost } = build({ Clock: () => 1_000 });
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(screenHost.Displays[0].Bounds);

        const [first, second] = await Promise.all([
            manager.GrantQuickControlFromPicker({ SessionId: 'picker-1' }),
            manager.GrantQuickControlFromPicker({ SessionId: 'picker-2' }),
        ]);

        expect([first?.Status, second?.Status]).toEqual(['active', 'active']);
        expect(manager.GetStateSnapshot().ActiveLease?.SessionId).toBe('picker-2');
        manager.Dispose();
    });

    it('the mini-bar toggle keeps an unanswered consent request and shows control as inactive', async () => {
        const { manager } = build();
        const miniBar = new DesktopRealtimeMiniBarController({
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            DesktopControlEnabled: true,
            OnAction: () => ToggleMiniBarDesktopControl(manager, miniBar),
        });
        await miniBar.UpdateState({ Active: true, Status: 'connected' });
        await manager.RequestControlLease(lease('r1'));

        await miniBar.DispatchAction('toggle-desktop-control');

        expect(manager.GetStateSnapshot().PendingLease?.RequestId).toBe('r1');
        expect(miniBar.CurrentState.DesktopControlActive).toBe(false);
        manager.Dispose();
    });

    it('the mini-bar toggle can ask again in the millisecond in which the user denied it', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(1_000);
        const { manager } = build();
        const miniBar = new DesktopRealtimeMiniBarController({
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            DesktopControlEnabled: true,
            OnAction: () => ToggleMiniBarDesktopControl(manager, miniBar),
        });
        await miniBar.UpdateState({ Active: true, Status: 'connected' });
        await miniBar.DispatchAction('toggle-desktop-control');
        await manager.RespondToConsentRequest(manager.GetStateSnapshot().PendingLease!.RequestId, false);

        await miniBar.DispatchAction('toggle-desktop-control');

        expect(manager.GetStateSnapshot().PendingLease?.Status).toBe('pending');
        manager.Dispose();
        vi.restoreAllMocks();
    });

    it('setting the same shared display bounds does not cancel a running action', async () => {
        const result = await clickWith((m, s) => m.SetSharedDisplayBounds(s.Displays[0].Bounds));
        expect(result).toMatchObject({ Allowed: true, Executed: true });
    });

    it('denying another request does not cancel a running action of the active lease', async () => {
        const result = await clickWith(async (m) => {
            await m.RequestControlLease(lease('r2'));
            await m.RespondToConsentRequest('r2', false);
        });
        expect(result).toMatchObject({ Allowed: true, Executed: true });
    });

    it('stores an audit entry while an earlier Emit has not returned, then sends each entry once in order', async () => {
        const store = new InMemoryDesktopStateStore();
        const firstEmit = createDeferred<boolean>();
        const emitted: string[] = [];
        const { manager } = build({
            StateStore: store,
            AuditSink: {
                Emit: (entry: ControlAuditLogEntry) => {
                    emitted.push(entry.ActionVerb);
                    return emitted.length === 1 ? firstEmit.promise : Promise.resolve(true);
                },
            },
        });
        const requested = manager.RequestControlLease(lease('r1'));
        await vi.waitFor(() => expect(emitted).toHaveLength(1));
        const stopped = manager.EmergencyStop('user-stop');

        await vi.waitFor(async () => {
            const persisted = await store.ReadItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY);
            expect(persisted).toContain('requestControlLease');
            expect(persisted).toContain('revokeControlLease');
        });

        firstEmit.resolve(true);
        await Promise.all([requested, stopped]);
        expect(emitted).toEqual(['requestControlLease', 'revokeControlLease']);
        expect(manager.GetStateSnapshot().PendingAuditCount).toBe(0);
        expect(await store.ReadItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY)).toBeNull();
        manager.Dispose();
    });
});
