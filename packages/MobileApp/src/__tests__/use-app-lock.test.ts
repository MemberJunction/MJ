import { beforeEach, describe, expect, it, vi } from 'vitest';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

type AppStateStatus = 'active' | 'background' | 'inactive';
type AppStateListener = (next: AppStateStatus) => void;

const harness = vi.hoisted(() => {
    const stateSlots: unknown[] = [];
    const refSlots: Array<{ current: unknown }> = [];
    const callbackSlots: Array<{ fn: unknown; deps: unknown[] | undefined }> = [];
    const effectSlots: Array<{
        deps: unknown[] | undefined;
        cleanup: (() => void) | void;
    }> = [];
    let stateIdx = 0;
    let refIdx = 0;
    let callbackIdx = 0;
    let effectIdx = 0;
    let pendingEffects: Array<() => void> = [];
    let currentRender: (() => void) | null = null;
    let mounted = false;
    let runningEffects = false;
    let renderRequested = false;

    const appState = {
        currentState: 'active' as AppStateStatus,
        listeners: new Set<AppStateListener>(),
    };

    const bio = {
        isAvailable: vi.fn<() => Promise<boolean>>(),
        authenticate: vi.fn<(reason: string) => Promise<boolean>>(),
    };

    const depsChanged = (prev: unknown[] | undefined, next: unknown[] | undefined): boolean => {
        if (!prev || !next || prev.length !== next.length) return true;
        return next.some((v, i) => !Object.is(v, prev[i]));
    };

    const platform = { OS: 'ios' };

    return {
        appState,
        platform,
        bio,
        reset() {
            stateSlots.length = 0;
            refSlots.length = 0;
            callbackSlots.length = 0;
            effectSlots.length = 0;
            pendingEffects = [];
            currentRender = null;
            mounted = false;
            runningEffects = false;
            renderRequested = false;
            appState.currentState = 'active';
            platform.OS = 'ios';
            appState.listeners.clear();
            bio.isAvailable.mockReset();
            bio.authenticate.mockReset();
        },
        runRender<T>(renderFn: () => T): T {
            mounted = true;
            currentRender = () => {
                this.runRender(renderFn);
            };
            stateIdx = 0;
            refIdx = 0;
            callbackIdx = 0;
            effectIdx = 0;
            pendingEffects = [];
            const result = renderFn();
            const toRun = pendingEffects.splice(0);
            runningEffects = true;
            for (const run of toRun) run();
            runningEffects = false;
            if (renderRequested) {
                renderRequested = false;
                currentRender();
            }
            return result;
        },
        unmount() {
            mounted = false;
            for (const slot of effectSlots) {
                if (typeof slot.cleanup === 'function') {
                    slot.cleanup();
                }
            }
            effectSlots.length = 0;
        },
        emitAppState(next: AppStateStatus) {
            appState.currentState = next;
            for (const listener of [...appState.listeners]) {
                listener(next);
            }
        },
        useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) {
                stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
            }
            const setState = (next: T | ((prev: T) => T)) => {
                const prev = stateSlots[idx] as T;
                const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
                if (!Object.is(prev, value)) {
                    stateSlots[idx] = value;
                    if (runningEffects) {
                        renderRequested = true; // React renders again once every effect of this pass has run
                    } else if (mounted && currentRender) {
                        currentRender();
                    }
                }
            };
            return [stateSlots[idx] as T, setState];
        },
        useRef<T>(initial: T): { current: T } {
            const idx = refIdx++;
            if (!(idx in refSlots)) {
                refSlots[idx] = { current: initial };
            }
            return refSlots[idx] as { current: T };
        },
        useCallback<T>(fn: T, deps: unknown[]): T {
            const idx = callbackIdx++;
            const existing = callbackSlots[idx];
            if (!existing || depsChanged(existing.deps, deps)) {
                callbackSlots[idx] = { fn, deps };
            }
            return callbackSlots[idx].fn as T;
        },
        useEffect(effect: () => void | (() => void), deps?: unknown[]): void {
            const idx = effectIdx++;
            const existing = effectSlots[idx];
            if (!existing || depsChanged(existing.deps, deps)) {
                pendingEffects.push(() => {
                    if (existing && typeof existing.cleanup === 'function') {
                        existing.cleanup();
                    }
                    const cleanup = effect();
                    effectSlots[idx] = { deps, cleanup };
                });
            }
        },
    };
});

vi.mock('react', () => ({
    useState: harness.useState.bind(harness),
    useRef: harness.useRef.bind(harness),
    useCallback: harness.useCallback.bind(harness),
    useEffect: harness.useEffect.bind(harness),
}));

vi.mock('react-native', () => ({
    AppState: {
        get currentState() {
            return harness.appState.currentState;
        },
        addEventListener: (_event: string, listener: AppStateListener) => {
            harness.appState.listeners.add(listener);
            return {
                remove: () => {
                    harness.appState.listeners.delete(listener);
                },
            };
        },
    },
    Platform: {
        get OS() {
            return harness.platform.OS;
        },
    },
}));

const prefStore = vi.hoisted(() => {
    const map = new Map<string, boolean>();
    return {
        getBoolean: (key: string) => map.get(key),
        set: (key: string, value: boolean) => map.set(key, value),
        clearAll: () => map.clear(),
    };
});

vi.mock('@memberjunction/conversations-runtime', () => ({
    DefaultAgentResolver: {
        SETTING_NAME: 'Conversations.DefaultAgentID',
        LEGACY_USER_SETTING_NAME: 'chat.defaultAgentId',
    },
}));

vi.mock('@/data/preferences', () => ({
    PrefKeys: { faceIdLock: 'prefs.faceIdLock' },
    PrefsStorage: prefStore,
}));

vi.mock('@/auth/biometric', () => ({
    IsBiometricAvailable: () => harness.bio.isAvailable(),
    authenticate: (reason: string) => harness.bio.authenticate(reason),
}));

import { UseAppLock, type AppLock } from '@/auth/useAppLock';

async function flushMicrotasks(turns = 10): Promise<void> {
    for (let i = 0; i < turns; i++) {
        await Promise.resolve();
    }
}

beforeEach(() => {
    harness.reset();
    prefStore.clearAll();
    prefStore.set('prefs.faceIdLock', true);
});

describe('UseAppLock lifecycle state transitions', () => {
    it('stays locked when an in-flight authenticate() resolves after AppState enters background', async () => {
        const authDeferred = deferred<boolean>();
        harness.bio.isAvailable.mockResolvedValue(true);
        harness.bio.authenticate.mockReturnValue(authDeferred.promise);

        let latest!: AppLock;
        harness.runRender(() => {
            latest = UseAppLock();
            return latest;
        });

        await flushMicrotasks();
        expect(latest.State).toBe('authenticating');

        // App moves to background while biometric prompt is still pending.
        harness.emitAppState('background');
        expect(latest.State).toBe('locked');

        // Pre-background prompt resolves true while still in background.
        authDeferred.resolve(true);
        await flushMicrotasks();

        expect(latest.State).toBe('locked');
    });

    it('stays locked when IsBiometricAvailable() resolves false after AppState enters background', async () => {
        const availDeferred = deferred<boolean>();
        harness.bio.isAvailable.mockReturnValue(availDeferred.promise);
        harness.bio.authenticate.mockResolvedValue(true);

        let latest!: AppLock;
        harness.runRender(() => {
            latest = UseAppLock();
            return latest;
        });

        expect(latest.State).toBe('authenticating');

        harness.emitAppState('background');
        expect(latest.State).toBe('locked');

        availDeferred.resolve(false);
        await flushMicrotasks();

        expect(latest.State).toBe('locked');
    });

    it('re-prompts after iOS background -> inactive -> active transition once an in-flight prompt finishes', async () => {
        const firstAuth = deferred<boolean>();
        const secondAuth = deferred<boolean>();
        harness.bio.isAvailable.mockResolvedValue(true);
        harness.bio.authenticate
            .mockReturnValueOnce(firstAuth.promise)
            .mockReturnValueOnce(secondAuth.promise);

        let latest!: AppLock;
        harness.runRender(() => {
            latest = UseAppLock();
            return latest;
        });

        await flushMicrotasks();
        expect(latest.State).toBe('authenticating');
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(1);

        // Background -> inactive -> active while first prompt is still pending.
        harness.emitAppState('background');
        expect(latest.State).toBe('locked');
        harness.emitAppState('inactive');
        harness.emitAppState('active');

        // Stale pre-background prompt finishes: must NOT unlock directly; must start a fresh prompt.
        firstAuth.resolve(true);
        await flushMicrotasks();

        expect(latest.State).toBe('authenticating');
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(2);

        // Completing the fresh prompt unlocks the app.
        secondAuth.resolve(true);
        await flushMicrotasks();
        expect(latest.State).toBe('unlocked');
    });

    it('re-prompts on background -> inactive -> active when no prompt was in flight', async () => {
        harness.bio.isAvailable.mockResolvedValue(true);
        harness.bio.authenticate.mockResolvedValue(true);

        let latest!: AppLock;
        harness.runRender(() => {
            latest = UseAppLock();
            return latest;
        });

        await flushMicrotasks();
        expect(latest.State).toBe('unlocked');
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(1);

        const returnAuth = deferred<boolean>();
        harness.bio.authenticate.mockReturnValueOnce(returnAuth.promise);

        harness.emitAppState('background');
        expect(latest.State).toBe('locked');

        // iOS emits inactive between background and active.
        harness.emitAppState('inactive');
        expect(latest.State).toBe('locked');

        harness.emitAppState('active');
        await flushMicrotasks();
        expect(latest.State).toBe('authenticating');
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(2);

        returnAuth.resolve(true);
        await flushMicrotasks();
        expect(latest.State).toBe('unlocked');
    });

    it('ignores in-flight biometric resolution after unmount', async () => {
        const authDeferred = deferred<boolean>();
        harness.bio.isAvailable.mockResolvedValue(true);
        harness.bio.authenticate.mockReturnValue(authDeferred.promise);

        let latest!: AppLock;
        harness.runRender(() => {
            latest = UseAppLock();
            return latest;
        });

        await flushMicrotasks();
        expect(latest.State).toBe('authenticating');

        harness.unmount();
        authDeferred.resolve(true);
        await flushMicrotasks();

        expect(latest.State).toBe('authenticating');
    });
});

describe('UseAppLock on Android, where the credential prompt pauses the app', () => {
    function renderWithPrompt(): { prompt: ReturnType<typeof deferred<boolean>>; lock: () => AppLock } {
        harness.platform.OS = 'android';
        const prompt = deferred<boolean>();
        harness.bio.isAvailable.mockResolvedValue(true);
        harness.bio.authenticate.mockReturnValueOnce(prompt.promise).mockReturnValue(new Promise<boolean>(() => undefined));
        let latest!: AppLock;
        harness.runRender(() => {
            latest = UseAppLock();
            return latest;
        });
        return { prompt, lock: () => latest };
    }

    it.each(['before', 'after'] as const)('unlocks when the prompt succeeds %s the app is active again', async (order) => {
        const { prompt, lock } = renderWithPrompt();
        await flushMicrotasks();
        harness.emitAppState('background');
        expect(lock().State).not.toBe('unlocked');

        if (order === 'after') harness.emitAppState('active');
        prompt.resolve(true);
        await flushMicrotasks();
        if (order === 'before') harness.emitAppState('active');
        await flushMicrotasks();

        expect(lock().State).toBe('unlocked');
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(1);
    });

    it('does not prompt again by itself when the user cancels the prompt', async () => {
        const { prompt, lock } = renderWithPrompt();
        await flushMicrotasks();
        harness.emitAppState('background');
        prompt.resolve(false);
        await flushMicrotasks();
        harness.emitAppState('active');
        await flushMicrotasks();

        expect(lock().State).toBe('locked');
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(1);
    });

    it('stays locked when the app goes to background again after returning from the prompt', async () => {
        const { prompt, lock } = renderWithPrompt();
        await flushMicrotasks();
        harness.emitAppState('background');
        harness.emitAppState('active');
        harness.emitAppState('background');
        prompt.resolve(true);
        await flushMicrotasks();

        expect(lock().State).toBe('locked');
    });

    it('locks and prompts again after a background that follows a successful unlock', async () => {
        const { prompt, lock } = renderWithPrompt();
        await flushMicrotasks();
        harness.emitAppState('background');
        prompt.resolve(true);
        await flushMicrotasks();
        harness.emitAppState('active');
        expect(lock().State).toBe('unlocked');

        harness.emitAppState('background');
        expect(lock().State).toBe('locked');
        harness.emitAppState('active');
        await flushMicrotasks();
        expect(harness.bio.authenticate).toHaveBeenCalledTimes(2);
    });
});
