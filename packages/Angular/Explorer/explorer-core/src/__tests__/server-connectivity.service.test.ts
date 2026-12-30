/**
 * The connectivity warning must clear only on real socket recovery (MJ #4222).
 *
 * An HTTP 200 from /healthcheck says the server process answers requests. It says nothing about
 * whether this browser's WebSocket can carry frames, and the two genuinely diverge: a half-open
 * socket leaves HTTP perfectly healthy while every push is dropped — which is the whole of #4222.
 *
 * The service used to call `isConnected.next(true)` on a successful ping, so the banner cleared
 * while the push channel was still dead, then reappeared when the forced reconnect failed. Observed
 * in manual testing as a banner that flickered on and off instead of steadily warning.
 *
 * A reachable server is now a cue to retry the socket, never evidence that it works.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Hand-rolled emitter rather than an rxjs Subject: vi.hoisted runs before imports, so the factory
// cannot reference one. The service subscribes with a bare callback, which is all this needs.
const { mockForceSocketReconnect, socket } = vi.hoisted(() => {
    const handlers: Array<(state: string) => void> = [];
    return {
        mockForceSocketReconnect: vi.fn(),
        socket: {
            subscribe: (fn: (state: string) => void) => {
                handlers.push(fn);
                return { unsubscribe: () => handlers.splice(handlers.indexOf(fn), 1) };
            },
            emit: (state: string) => handlers.slice().forEach((h) => h(state)),
        },
    };
});

/** How many WebSocket subscriptions the provider currently holds. */
const providerState = { activeSubscriptions: 1 };

vi.mock('@memberjunction/graphql-dataprovider', () => ({
    GraphQLDataProvider: {
        Instance: {
            SocketConnectivity$: socket,
            ForceSocketReconnect: mockForceSocketReconnect,
            get ActiveSubscriptionCount() {
                return providerState.activeSubscriptions;
            },
        },
    },
}));

vi.mock('@memberjunction/core', () => ({ LogError: vi.fn(), LogStatus: vi.fn() }));

import { ServerConnectivityService } from '../lib/services/server-connectivity.service';

const HEALTH_URL = 'http://localhost:14000/healthcheck';

function start() {
    const service = new ServerConnectivityService();
    service.Start(HEALTH_URL);
    return service;
}

describe('ServerConnectivityService', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mockForceSocketReconnect.mockReset();
        providerState.activeSubscriptions = 1;
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('warns when the socket reports disconnected', () => {
        const service = start();
        socket.emit('disconnected');
        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('does NOT clear the warning just because /healthcheck answers', async () => {
        const service = start();
        socket.emit('disconnected');

        await vi.advanceTimersByTimeAsync(31_000); // poll fires, ping succeeds
        await Promise.resolve();

        // HTTP is fine, but nothing has proven the socket carries frames.
        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('clears the warning when HTTP is healthy and nothing is subscribed', async () => {
        // The socket is created lazily by the next subscription, so on a screen that opens none
        // no 'connected' can ever arrive and the warning would be stranded for the session. With
        // nothing subscribed there is also no push to miss, so HTTP health is the whole truth.
        providerState.activeSubscriptions = 0;
        const service = start();
        socket.emit('disconnected');

        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();

        expect(service.IsConnected).toBe(true);
        service.Stop();
    });

    it('keeps warning when HTTP is healthy but a subscription is waiting on frames', async () => {
        providerState.activeSubscriptions = 2;
        const service = start();
        socket.emit('disconnected');

        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();

        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('warns again once a subscription reopens against a socket that is still down', async () => {
        providerState.activeSubscriptions = 0;
        const service = start();
        socket.emit('disconnected');
        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();
        expect(service.IsConnected).toBe(true);

        socket.emit('disconnected');

        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('asks the provider to rebuild the socket when the server answers', async () => {
        const service = start();
        socket.emit('disconnected');

        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();

        expect(mockForceSocketReconnect).toHaveBeenCalled();
        service.Stop();
    });

    it('keeps polling while the socket stays down', async () => {
        const service = start();
        socket.emit('disconnected');

        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();

        expect(mockForceSocketReconnect.mock.calls.length).toBeGreaterThan(1);
        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('clears the warning only when the socket itself reports connected', () => {
        const service = start();
        socket.emit('disconnected');
        expect(service.IsConnected).toBe(false);

        socket.emit('connected');

        expect(service.IsConnected).toBe(true);
        service.Stop();
    });

    it('treats an absent socket as healthy rather than as failure', () => {
        const service = start();
        socket.emit('unknown');
        expect(service.IsConnected).toBe(true);
        service.Stop();
    });

    it('does not treat the socket teardown it caused itself as recovery', async () => {
        // REGRESSION, caught in the browser and missed by every test above: the poll calls
        // ForceSocketReconnect(), which disposes the client and emits 'unknown'. Treating that as
        // healthy let the service clear its own warning on a socket it had just thrown away — the
        // banner vanished 45 seconds into a three-minute outage and never came back.
        const service = start();
        socket.emit('disconnected');

        await vi.advanceTimersByTimeAsync(31_000);
        await Promise.resolve();
        socket.emit('unknown'); // what disposeWSClient() emits

        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('keeps warning across repeated reconnect attempts that never land', async () => {
        const service = start();
        socket.emit('disconnected');

        for (let i = 0; i < 4; i++) {
            await vi.advanceTimersByTimeAsync(31_000);
            await Promise.resolve();
            socket.emit('unknown');
        }

        expect(service.IsConnected).toBe(false);
        service.Stop();
    });

    it('recovers once a real connection lands after the unknown churn', async () => {
        const service = start();
        socket.emit('disconnected');
        socket.emit('unknown');
        expect(service.IsConnected).toBe(false);

        socket.emit('connected');

        expect(service.IsConnected).toBe(true);
        service.Stop();
    });

    describe('DisconnectGraceMs', () => {
        it('defaults to 0 and emits disconnected immediately', () => {
            const service = new ServerConnectivityService();
            expect(service.DisconnectGraceMs).toBe(0);
            const emissions: boolean[] = [];
            service.IsConnected$.subscribe((v) => emissions.push(v));

            service.Start(HEALTH_URL);
            socket.emit('disconnected');

            expect(service.IsConnected).toBe(false);
            expect(emissions).toEqual([true, true, false]);
            service.Stop();
        });

        it('suppresses false when socket reconnects before DisconnectGraceMs elapses', () => {
            const service = new ServerConnectivityService();
            service.DisconnectGraceMs = 5_000;
            const emissions: boolean[] = [];
            service.Start(HEALTH_URL);
            service.IsConnected$.subscribe((v) => emissions.push(v));

            socket.emit('disconnected');
            vi.advanceTimersByTime(4_999);
            socket.emit('connected');
            vi.advanceTimersByTime(10_000);

            expect(service.IsConnected).toBe(true);
            expect(emissions).toEqual([true]);
            service.Stop();
        });

        it('emits false once when disconnect lasts at least DisconnectGraceMs', () => {
            const service = new ServerConnectivityService();
            service.DisconnectGraceMs = 5_000;
            const emissions: boolean[] = [];
            service.Start(HEALTH_URL);
            service.IsConnected$.subscribe((v) => emissions.push(v));

            socket.emit('disconnected');
            vi.advanceTimersByTime(4_999);
            expect(service.IsConnected).toBe(true);

            vi.advanceTimersByTime(1);
            expect(service.IsConnected).toBe(false);
            expect(emissions).toEqual([true, false]);

            vi.advanceTimersByTime(10_000);
            expect(emissions).toEqual([true, false]);
            service.Stop();
        });

        it('does not reset the grace timer on repeated disconnected samples', () => {
            const service = new ServerConnectivityService();
            service.DisconnectGraceMs = 5_000;
            const emissions: boolean[] = [];
            service.Start(HEALTH_URL);
            service.IsConnected$.subscribe((v) => emissions.push(v));

            socket.emit('disconnected');
            vi.advanceTimersByTime(3_000);
            socket.emit('disconnected');
            vi.advanceTimersByTime(1_999);
            expect(service.IsConnected).toBe(true);

            socket.emit('disconnected');
            vi.advanceTimersByTime(1);
            expect(service.IsConnected).toBe(false);
            expect(emissions).toEqual([true, false]);
            service.Stop();
        });

        it('cancels the grace timer on Stop() and ngOnDestroy()', () => {
            const stopService = new ServerConnectivityService();
            stopService.DisconnectGraceMs = 5_000;
            const stopEmissions: boolean[] = [];
            stopService.Start(HEALTH_URL);
            stopService.IsConnected$.subscribe((v) => stopEmissions.push(v));

            socket.emit('disconnected');
            vi.advanceTimersByTime(2_000);
            stopService.Stop();
            vi.advanceTimersByTime(10_000);
            expect(stopEmissions).toEqual([true]);

            const destroyService = new ServerConnectivityService();
            destroyService.DisconnectGraceMs = 5_000;
            const destroyEmissions: boolean[] = [];
            destroyService.Start(HEALTH_URL);
            destroyService.IsConnected$.subscribe((v) => destroyEmissions.push(v));

            socket.emit('disconnected');
            vi.advanceTimersByTime(2_000);
            destroyService.ngOnDestroy();
            vi.advanceTimersByTime(10_000);
            expect(destroyEmissions).toEqual([true]);
        });

        it('cancels the grace timer on HTTP healthy recovery with zero active subscriptions', async () => {
            providerState.activeSubscriptions = 0;
            const service = new ServerConnectivityService();
            service.DisconnectGraceMs = 60_000;
            const emissions: boolean[] = [];
            service.Start(HEALTH_URL);
            service.IsConnected$.subscribe((v) => emissions.push(v));

            socket.emit('disconnected');
            await vi.advanceTimersByTimeAsync(31_000);
            await Promise.resolve();
            await vi.advanceTimersByTimeAsync(60_000);

            expect(service.IsConnected).toBe(true);
            expect(emissions).toEqual([true]);
            service.Stop();
        });

        it('emits recovery immediately after grace period has already emitted false', () => {
            const service = new ServerConnectivityService();
            service.DisconnectGraceMs = 2_000;
            const emissions: boolean[] = [];
            service.Start(HEALTH_URL);
            service.IsConnected$.subscribe((v) => emissions.push(v));

            socket.emit('disconnected');
            vi.advanceTimersByTime(2_000);
            expect(emissions).toEqual([true, false]);

            socket.emit('connected');
            expect(emissions).toEqual([true, false, true]);
            service.Stop();
        });

        it('resumes polling immediately when tab becomes visible during the grace period', async () => {
            const listeners = new Map<string, Array<() => void>>();
            const docMock = {
                hidden: false,
                addEventListener: (event: string, cb: () => void) => {
                    const list = listeners.get(event) ?? [];
                    list.push(cb);
                    listeners.set(event, list);
                },
                removeEventListener: (event: string, cb: () => void) => {
                    const list = listeners.get(event);
                    if (!list) return;
                    const idx = list.indexOf(cb);
                    if (idx >= 0) list.splice(idx, 1);
                },
            };
            vi.stubGlobal('document', docMock);
            const fetchSpy = vi.fn(async () => ({ ok: true }));
            vi.stubGlobal('fetch', fetchSpy);

            const service = new ServerConnectivityService();
            service.DisconnectGraceMs = 60_000;
            service.Start(HEALTH_URL);

            // Drop socket while inside grace period: IsConnected is still true, degraded is true.
            socket.emit('disconnected');
            expect(service.IsConnected).toBe(true);
            expect(fetchSpy).not.toHaveBeenCalled();

            // Hide tab (clears pending poll timer)
            docMock.hidden = true;
            listeners.get('visibilitychange')?.forEach((cb) => cb());

            // Advance past normal poll interval while hidden — no poll should run
            await vi.advanceTimersByTimeAsync(35_000);
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(service.IsConnected).toBe(true);

            // Show tab while still inside the 60s grace period — health check must resume immediately
            docMock.hidden = false;
            listeners.get('visibilitychange')?.forEach((cb) => cb());
            await Promise.resolve();

            expect(fetchSpy).toHaveBeenCalledTimes(1);
            service.Stop();
        });
    });

    describe('in-flight ping staleness and healthy CheckNow guards', () => {
        it('does not tear down a recovered WebSocket or re-arm polling when an in-flight ping resolves after reconnect', async () => {
            let resolveFetch!: (val: { ok: boolean }) => void;
            const fetchSpy = vi.fn(
                () => new Promise<{ ok: boolean }>(resolve => {
                    resolveFetch = resolve;
                })
            );
            vi.stubGlobal('fetch', fetchSpy);

            const service = start();
            socket.emit('disconnected');

            // Advance 30s to start healthcheck ping (fetch stays pending)
            await vi.advanceTimersByTimeAsync(30_000);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            // WebSocket recovers while ping is in flight
            socket.emit('connected');
            expect(service.IsConnected).toBe(true);

            // Now the in-flight ping resolves reachable
            resolveFetch({ ok: true });
            await Promise.resolve();
            await Promise.resolve();

            // Must NOT force-reconnect the recovered healthy socket
            expect(mockForceSocketReconnect).not.toHaveBeenCalled();
            expect(service.IsConnected).toBe(true);

            // Must NOT arm a zombie 30s polling loop while healthy
            await vi.advanceTimersByTimeAsync(90_000);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(mockForceSocketReconnect).not.toHaveBeenCalled();
            service.Stop();
        });

        it('does not resurrect polling or force reconnect when an in-flight ping resolves after Stop() or ngOnDestroy()', async () => {
            let resolveFetch!: (val: { ok: boolean }) => void;
            const fetchSpy = vi.fn(
                () => new Promise<{ ok: boolean }>(resolve => {
                    resolveFetch = resolve;
                })
            );
            vi.stubGlobal('fetch', fetchSpy);

            const service = start();
            socket.emit('disconnected');

            await vi.advanceTimersByTimeAsync(30_000);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            // Stop while ping is still in flight
            service.Stop();

            // Ping resolves unreachable (would previously re-arm scheduleNextPoll)
            resolveFetch({ ok: false });
            await Promise.resolve();
            await Promise.resolve();

            await vi.advanceTimersByTimeAsync(90_000);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(mockForceSocketReconnect).not.toHaveBeenCalled();

            // Also test ngOnDestroy with reachable resolution
            fetchSpy.mockClear();
            const service2 = start();
            socket.emit('disconnected');
            await vi.advanceTimersByTimeAsync(30_000);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            service2.ngOnDestroy();
            resolveFetch({ ok: true });
            await Promise.resolve();
            await Promise.resolve();

            await vi.advanceTimersByTimeAsync(90_000);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(mockForceSocketReconnect).not.toHaveBeenCalled();
        });

        it('CheckNow while healthy does not force socket reconnect or start a poll loop', async () => {
            const fetchSpy = vi.fn(async () => ({ ok: true }));
            vi.stubGlobal('fetch', fetchSpy);

            const service = start();
            socket.emit('connected');

            const connected = await service.CheckNow();
            expect(connected).toBe(true);
            expect(mockForceSocketReconnect).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(90_000);
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(mockForceSocketReconnect).not.toHaveBeenCalled();
            service.Stop();
        });
    });
});
