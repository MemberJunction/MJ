/**
 * App-lock state machine (P2.4).
 *
 * Owns the "is the app content currently hidden behind a biometric prompt?"
 * decision. Locks on cold start and whenever the app returns from the
 * *background* (not merely `inactive` — the biometric sheet itself makes the
 * app `inactive`, so gating on `background` avoids an unlock→prompt→unlock
 * loop). Enabling the lock mid-session does NOT lock the running app; it takes
 * effect on the next cold start / background return.
 *
 * On Android the device-credential screen can be a separate activity, which
 * reports the app as `background`. The first `background` while a prompt is open
 * is taken as the prompt's own and does not invalidate its result; any other
 * `background` locks the app.
 *
 * Fail-open by design: if the `faceIdLock` preference is on but biometrics are
 * unavailable (e.g. the user removed their enrollment), the gate unlocks rather
 * than trapping the user out.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { useMMKVBoolean } from 'react-native-mmkv';
import { PrefsStorage, PrefKeys } from '@/data/preferences';
import { authenticate, IsBiometricAvailable } from '@/auth/biometric';
import { FormatAppLockPrompt } from '@/auth/app-lock-copy';

/**
 * Lock lifecycle:
 * - `unlocked`       — app content is visible.
 * - `locked`         — content hidden; awaiting a user-initiated unlock.
 * - `authenticating` — a biometric prompt is in flight.
 */
export type AppLockState = 'unlocked' | 'locked' | 'authenticating';

/** The value returned by {@link UseAppLock}. */
export type AppLock = {
    /** Current lock lifecycle state. */
    State: AppLockState;
    /** Re-trigger the biometric prompt (bound to the lock screen's Unlock button). */
    Unlock: () => Promise<void>;
};

/**
 * Hook that manages the biometric app-lock lifecycle. Consumed by
 * {@link AppLockGate}, which renders the lock screen while `state !== 'unlocked'`.
 *
 * @param brandDisplayName Active brand display name used in the biometric prompt.
 * @returns The current lock {@link AppLockState} and an imperative `Unlock()`.
 */
export function UseAppLock(brandDisplayName?: string | null): AppLock {
    const [lockEnabled] = useMMKVBoolean(PrefKeys.faceIdLock, PrefsStorage);
    const [state, setState] = useState<AppLockState>(() => (lockEnabled ? 'locked' : 'unlocked'));

    const appState = useRef<AppStateStatus>(AppState.currentState);
    const authInFlight = useRef(false);
    const bootedRef = useRef(false);
    const lockEpochRef = useRef(0);
    const mountedRef = useRef(true);
    const needsPromptOnActiveRef = useRef(false);
    /** A prompt is open on Android and has not reported a `background` of its own yet. */
    const promptMayPauseAppRef = useRef(false);
    /** The current `background` state comes from the app's own prompt. */
    const pausedByPromptRef = useRef(false);
    const lockEnabledRef = useRef(Boolean(lockEnabled));
    lockEnabledRef.current = Boolean(lockEnabled);
    const unlockReason = FormatAppLockPrompt(brandDisplayName);

    // Track mount lifetime and invalidate any in-flight unlock on unmount.
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            lockEpochRef.current += 1;
        };
    }, []);

    const unlock = useCallback(async () => {
        if (appState.current === 'background') {
            needsPromptOnActiveRef.current = true;
            setState('locked');
            return;
        }
        if (authInFlight.current) return;
        const epoch = lockEpochRef.current;
        authInFlight.current = true;
        needsPromptOnActiveRef.current = false;
        setState('authenticating');
        const isStale = (): boolean =>
            !mountedRef.current ||
            lockEpochRef.current !== epoch ||
            (appState.current === 'background' && !pausedByPromptRef.current);
        try {
            // Fail open: if biometrics vanished, never trap the user.
            const available = await IsBiometricAvailable();
            if (isStale()) return;
            if (!available) {
                setState('unlocked');
                return;
            }
            promptMayPauseAppRef.current = Platform.OS === 'android';
            const ok = await authenticate(unlockReason);
            if (isStale()) return;
            setState(ok ? 'unlocked' : 'locked');
        } finally {
            authInFlight.current = false;
            promptMayPauseAppRef.current = false;
            if (
                mountedRef.current &&
                needsPromptOnActiveRef.current &&
                appState.current === 'active' &&
                lockEnabledRef.current
            ) {
                needsPromptOnActiveRef.current = false;
                void unlock();
            }
        }
    }, [unlockReason]);

    // Cold-start: attempt an unlock exactly once if the lock is enabled.
    useEffect(() => {
        if (bootedRef.current) return;
        bootedRef.current = true;
        if (lockEnabled) void unlock();
    }, [lockEnabled, unlock]);

    // Re-lock on background; re-prompt when returning to the foreground.
    useEffect(() => {
        const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
            appState.current = next;
            pausedByPromptRef.current = next === 'background' && promptMayPauseAppRef.current;
            if (pausedByPromptRef.current) {
                promptMayPauseAppRef.current = false;
                return;
            }
            if (!lockEnabled) return;
            if (next === 'background') {
                lockEpochRef.current += 1;
                needsPromptOnActiveRef.current = true;
                setState('locked');
            } else if (next === 'active' && needsPromptOnActiveRef.current && !authInFlight.current) {
                needsPromptOnActiveRef.current = false;
                void unlock();
            }
        });
        return () => sub.remove();
    }, [lockEnabled, unlock]);

    return { State: state, Unlock: unlock };
}

/** @deprecated Use {@link UseAppLock}. */
export function useAppLock(brandDisplayName?: string | null): AppLock {
    return UseAppLock(brandDisplayName);
}
