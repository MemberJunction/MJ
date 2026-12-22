/**
 * ConversationLiveness — the independent reconciliation trigger (MJ #4222).
 *
 * The defect this class exists to fix is that five separate recovery mechanisms all keyed off
 * the WebSocket `closed` event, and the failure they needed to catch was the one where the
 * socket never closes. These tests pin the two properties that make this supervisor a genuine
 * second layer rather than a sixth copy of the first: it fires on signals that do not require a
 * clean close, and it collapses a burst of them into a single pass.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Subject } from 'rxjs';

/** Drives `GraphQLDataProvider.Instance.SocketReconnected$` from the test. */
const socketReconnected$ = new Subject<void>();

/** Flips `GraphQLDataProvider.Instance` between constructed and not-yet-constructed. */
const providerState = { available: true };

vi.mock('@memberjunction/graphql-dataprovider', () => ({
    GraphQLDataProvider: {
        // Returns undefined rather than throwing when the global store has no entry, which is
        // what makes "provider missing" a silent path rather than a caught one.
        get Instance() {
            return providerState.available
                ? {
                      get SocketReconnected$() {
                          return socketReconnected$.asObservable();
                      },
                  }
                : undefined;
        },
    },
}));

import { ConversationLiveness, RECONCILE_THROTTLE_MS, type ReconciliationReason } from '../streaming/ConversationLiveness';

describe('ConversationLiveness', () => {
    let liveness: ConversationLiveness;
    let seen: ReconciliationReason[];

    beforeEach(() => {
        vi.useFakeTimers();
        providerState.available = true;
        liveness = new ConversationLiveness();
        seen = [];
        liveness.ReconciliationRequired$.subscribe((reason) => seen.push(reason));
    });

    afterEach(() => {
        liveness.Dispose();
        vi.useRealTimers();
    });

    it('fires when the socket reconnects — the signal that survives a socket that never closed', () => {
        liveness.Initialize();
        socketReconnected$.next();
        expect(seen).toEqual(['socket-reconnected']);
    });

    it('fires when the push-status stream re-subscribes', () => {
        const streamReconnected$ = new Subject<void>();
        liveness.Initialize(streamReconnected$.asObservable());
        streamReconnected$.next();
        expect(seen).toEqual(['stream-reconnected']);
    });

    it('fires on tab focus and on the browser coming back online', async () => {
        liveness.Initialize();

        liveness.NotifyTabVisible();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS);
        liveness.NotifyBrowserOnline();

        expect(seen).toEqual(['tab-visible', 'browser-online']);
    });

    it('collapses a lid-open burst into ONE reconciliation', async () => {
        const streamReconnected$ = new Subject<void>();
        liveness.Initialize(streamReconnected$.asObservable());

        // Reopening a laptop produces all four within about a second. Downstream reconciliation
        // is idempotent but expensive — a RunView plus a window refresh and artifact rebuild per
        // repaired message — so four passes would be three too many.
        socketReconnected$.next();
        streamReconnected$.next();
        liveness.NotifyTabVisible();
        liveness.NotifyBrowserOnline();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS * 2);

        expect(seen).toEqual(['socket-reconnected']);
    });

    it('reconciles immediately rather than waiting out the window', () => {
        liveness.Initialize();
        socketReconnected$.next();

        // Leading-edge, not trailing: recovery is user-visible, so the first trigger acts at
        // once and later ones in the window are absorbed. A trailing throttle would add the
        // full window to every recovery for no benefit.
        expect(seen).toEqual(['socket-reconnected']);
    });

    it('fires again for a genuinely separate outage once the window has passed', async () => {
        liveness.Initialize();

        socketReconnected$.next();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS + 1);
        socketReconnected$.next();

        expect(seen).toEqual(['socket-reconnected', 'socket-reconnected']);
    });

    it('does not replay a stale request to a late subscriber', () => {
        liveness.Initialize();
        socketReconnected$.next();

        const late: ReconciliationReason[] = [];
        liveness.ReconciliationRequired$.subscribe((reason) => late.push(reason));

        // A component mounting after an outage already resolved must not be told to reconcile.
        expect(late).toEqual([]);
    });

    it('stops listening after Dispose', () => {
        liveness.Initialize();
        liveness.Dispose();
        socketReconnected$.next();
        expect(seen).toEqual([]);
    });

    it('is safe to initialize twice', () => {
        liveness.Initialize();
        liveness.Initialize();
        socketReconnected$.next();

        // A double-subscribe would emit twice and double every downstream reconciliation.
        expect(seen).toEqual(['socket-reconnected']);
    });

    it('retries the socket signal on a later initialize when the provider was not yet constructed', () => {
        providerState.available = false;
        liveness.Initialize();

        providerState.available = true;
        liveness.Initialize();
        socketReconnected$.next();

        // Marking itself initialized on a missing provider would leave the socket signal
        // unwired for the life of the page, since every later call early-returns.
        expect(seen).toEqual(['socket-reconnected']);
    });

    it('still wires the stream signal while the provider is missing', () => {
        providerState.available = false;
        const streamReconnected$ = new Subject<void>();
        liveness.Initialize(streamReconnected$.asObservable());

        streamReconnected$.next();

        expect(seen).toEqual(['stream-reconnected']);
    });

    it('does not drop socket-reconnected arriving inside the throttle window after tab-visible', async () => {
        liveness.Initialize();

        liveness.NotifyTabVisible();
        socketReconnected$.next();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS);

        expect(seen).toEqual(['tab-visible', 'socket-reconnected']);
    });

    it('does not drop stream-reconnected arriving inside the throttle window after browser-online', async () => {
        const streamReconnected$ = new Subject<void>();
        liveness.Initialize(streamReconnected$.asObservable());

        liveness.NotifyBrowserOnline();
        streamReconnected$.next();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS);

        expect(seen).toEqual(['browser-online', 'stream-reconnected']);
    });

    it('coalesces stream-reconnected and socket-reconnected after tab-visible into one trailing transport reconciliation', async () => {
        const streamReconnected$ = new Subject<void>();
        liveness.Initialize(streamReconnected$.asObservable());

        liveness.NotifyTabVisible();
        streamReconnected$.next();
        socketReconnected$.next();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS * 2);

        expect(seen).toEqual(['tab-visible', 'socket-reconnected']);
    });

    it('does not drop socket-reconnected arriving inside the throttle window after stream-reconnected', async () => {
        const streamReconnected$ = new Subject<void>();
        liveness.Initialize(streamReconnected$.asObservable());

        // Stream re-subscribe can fire while the socket is still dead; the authoritative
        // socket-reconnected signal arriving inside the window must still trigger a trailing pass.
        streamReconnected$.next();
        socketReconnected$.next();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS);

        expect(seen).toEqual(['stream-reconnected', 'socket-reconnected']);
    });

    it('preserves a subsequent socket-reconnected arriving inside a socket-reconnected window as one trailing pass', async () => {
        liveness.Initialize();

        socketReconnected$.next();
        socketReconnected$.next();
        socketReconnected$.next();
        await vi.advanceTimersByTimeAsync(RECONCILE_THROTTLE_MS * 2);

        expect(seen).toEqual(['socket-reconnected', 'socket-reconnected']);
    });
});
