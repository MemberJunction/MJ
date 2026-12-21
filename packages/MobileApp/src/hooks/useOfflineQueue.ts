/**
 * React hook exposing the offline mutation queue to UI (P3.2).
 *
 * Surfaces the live pending `count`, a `syncing` flag, and an imperative
 * `SyncNow()` that drains the queue back to MJAPI. The count stays current via the
 * queue's change-subscription, so any enqueue/remove/clear anywhere in the app
 * re-renders subscribers.
 *
 * Auto-reconnect signal (honest limitation): with no NetInfo/expo-network native
 * module available, this hook cannot detect the instant connectivity returns.
 * Instead it replays opportunistically when the app comes to the foreground
 * (`AppState` → `'active'`) — the moment a user is most likely to be back online —
 * and offers the manual `SyncNow()` affordance. It is foreground + manual, not
 * instant reconnect.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { Metadata } from '@memberjunction/core';
import { count as queueCount, subscribe } from '@/data/offline-queue';
import { SyncNow as runSync, type ReplayResult } from '@/data/offline-sync';
import { UseMJ } from '@/providers/mj-provider';

/** The value returned by {@link useOfflineQueue}. */
export type OfflineQueueState = {
    /** Number of mutations currently waiting to sync. */
    Count: number;
    /** True while a replay pass is in flight. */
    Syncing: boolean;
    /** Manually drain the queue; resolves with what synced/failed. */
    SyncNow: () => Promise<ReplayResult>;
};

/**
 * Track the pending offline-queue count and drive replay on foreground / manual sync.
 * Guards replay on `status === 'ready'` so signed-out or booting sessions never replay
 * mutations against a stale or unauthenticated provider.
 * @returns `{ Count, Syncing, SyncNow }` for a badge or settings row to consume.
 */
export function UseOfflineQueue(): OfflineQueueState {
    const { status } = UseMJ();
    const statusRef = useRef(status);
    statusRef.current = status;

    const [count, setCount] = useState<number>(() => queueCount());
    const [syncing, setSyncing] = useState(false);

    // Keep `count` in lockstep with the persisted queue via its change-subscription.
    useEffect(() => {
        setCount(queueCount());
        return subscribe(setCount);
    }, []);

    const SyncNow = useCallback(async (): Promise<ReplayResult> => {
        if (statusRef.current !== 'ready') {
            return { synced: 0, failed: 0 };
        }
        setSyncing(true);
        try {
            const currentUserId = Metadata.Provider?.CurrentUser?.ID;  // global-provider-ok: single-provider mobile client
            return await runSync(currentUserId);
        } finally {
            setSyncing(false);
            setCount(queueCount());
        }
    }, []);

    // Opportunistic replay when the app returns to the foreground (best available
    // reconnect signal without a network-state native module). Never fires unless
    // the provider is authenticated (`status === 'ready'`) and entries exist.
    useEffect(() => {
        const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
            if (next === 'active' && statusRef.current === 'ready' && queueCount() > 0) {
                void SyncNow();
            }
        });
        return () => sub.remove();
    }, [SyncNow]);

    return { Count: count, Syncing: syncing, SyncNow };
}

/** @deprecated Use {@link UseOfflineQueue}. */
export function useOfflineQueue(): OfflineQueueState {
    return UseOfflineQueue();
}

/**
 * Global zero-render runner mounted in `app/_layout.tsx` inside `<MJProviderRoot>`.
 * Automatically replays queued offline edits whenever:
 *   1. the MJ provider transitions to `'ready'` (cold start or reconnect after sign-in), and
 *   2. the app returns to the foreground (`AppState` -> `'active'`).
 */
export function OfflineQueueBoot(): null {
    const { status } = UseMJ();
    const { Count, SyncNow } = UseOfflineQueue();

    useEffect(() => {
        if (status === 'ready' && Count > 0) {
            void SyncNow();
        }
    }, [status, Count, SyncNow]);

    return null;
}
