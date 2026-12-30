/**
 * The reconnection backoff must escalate, hold at its ceiling, and never stop retrying (MJ #4222).
 *
 * Subscribing SUCCEEDS against a dead socket — graphql-ws accepts the request and hands back an
 * iterator that never yields — so re-subscribing is no evidence the transport works. Only a
 * delivered frame proves it, and only a delivered frame clears the backoff. A counter cleared on
 * re-subscribe instead would reset every cycle and pin the delay at its base value.
 *
 * Retries continue for the life of the page. Nothing calls `initialize()` outside `ngOnInit`, so a
 * stream that stopped retrying would stay stopped until a reload, and the 60s ceiling is the only
 * thing bounding the retry rate.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockSubscribe, socketState } = vi.hoisted(() => {
    // A minimal hot observable, enough for the one subscriber the service creates.
    const listeners = new Set<(state: string) => void>();
    return {
        mockSubscribe: vi.fn(),
        socketState: {
            listeners,
            emit: (state: string) => listeners.forEach(l => l(state)),
            subscribe: (next: (state: string) => void) => {
                listeners.add(next);
                return { unsubscribe: () => listeners.delete(next) };
            },
        },
    };
});

vi.mock('@memberjunction/graphql-dataprovider', () => ({
    GraphQLDataProvider: {
        Instance: {
            PushStatusUpdates: () => ({ subscribe: mockSubscribe }),
            SocketConnectivity$: { subscribe: socketState.subscribe },
        },
    },
}));

import { ConversationStreaming } from '../streaming/ConversationStreaming';

type Handlers = { next: (v: unknown) => void; error: (e: unknown) => void; complete: () => void };

function build() {
    const handlers: Handlers[] = [];
    mockSubscribe.mockImplementation((h: Handlers) => {
        handlers.push(h);
        return { unsubscribe: vi.fn() };
    });
    const ctx = { Notification: {}, Tasks: { removeByAgentRunId: vi.fn() } };
    const streaming = new ConversationStreaming(ctx as never);
    const open = streaming as unknown as { reconnectionAttempts: number; initialized: boolean };
    return { streaming, open, handlers };
}

/**
 * Fail each live subscription exactly once, then let its retry timer run. Stops early when the
 * stream opens no replacement, so a stream that gives up is measured as giving up rather than
 * being handed a fresh error it could never have received.
 */
function failCycles(handlers: Handlers[], cycles: number): void {
    for (let errored = 0; errored < cycles && errored < handlers.length; errored++) {
        handlers[errored].error(new Error('dead'));
        vi.advanceTimersByTime(120_000);
    }
}

describe('ConversationStreaming reconnection backoff', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mockSubscribe.mockReset();
        socketState.listeners.clear();
        // No jitter unless a test asks for it, so delays are exact.
        vi.spyOn(Math, 'random').mockReturnValue(0);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('escalates across cycles when the transport never delivers', () => {
        const { streaming, open, handlers } = build();
        streaming.Initialize();

        // Three failure cycles against a socket that accepts the subscribe but never yields.
        for (let i = 0; i < 3; i++) {
            handlers[handlers.length - 1].error(new Error('dead'));
            vi.advanceTimersByTime(120_000);
        }

        // Before the fix this sat at 1 forever, because re-subscribing cleared it each cycle.
        expect(open.reconnectionAttempts).toBeGreaterThan(1);
    });

    it('clears the backoff only once a frame is actually delivered', () => {
        const { streaming, open, handlers } = build();
        streaming.Initialize();

        handlers[0].error(new Error('dead'));
        vi.advanceTimersByTime(120_000);
        expect(open.reconnectionAttempts).toBeGreaterThan(0);

        handlers[handlers.length - 1].next({ message: JSON.stringify({ type: 'noop' }) });
        expect(open.reconnectionAttempts).toBe(0);
    });

    it('keeps retrying past the point an attempt cap would have stopped it', () => {
        const { streaming, handlers } = build();
        streaming.Initialize();

        // Well past any fixed cap. A stream that stands down opens no further subscription, so
        // `failCycles` runs out of live handlers to fail and the count stops climbing. Nothing in
        // the repo calls initialize() again outside ngOnInit, so that state needs a page reload.
        failCycles(handlers, 25);

        expect(handlers.length).toBe(26);
        expect(streaming.getConnectionStatus()).not.toBe('error');
    });

    it('recovers on the first frame delivered after a long outage', () => {
        const { streaming, open, handlers } = build();
        streaming.Initialize();

        failCycles(handlers, 25);
        handlers[handlers.length - 1].next({ message: JSON.stringify({ type: 'noop' }) });

        expect(open.reconnectionAttempts).toBe(0);
        expect(streaming.getConnectionStatus()).toBe('connected');
    });

    it('clears the backoff when the socket is acknowledged, even if no frame follows', () => {
        // A healthy stream can be quiet for a long time. Waiting for a frame left the counter at
        // its last value, so the next outage started at the 60s ceiling instead of 5s. The
        // server's connection acknowledgement is a real round trip, unlike a bare re-subscribe.
        const { streaming, open, handlers } = build();
        streaming.Initialize();
        failCycles(handlers, 6);
        expect(open.reconnectionAttempts).toBeGreaterThan(0);

        socketState.emit('connected');

        expect(open.reconnectionAttempts).toBe(0);
    });

    it('does not clear the backoff on a socket state that proves nothing', () => {
        const { streaming, open, handlers } = build();
        streaming.Initialize();
        failCycles(handlers, 3);
        const attempts = open.reconnectionAttempts;

        socketState.emit('disconnected');
        socketState.emit('unknown');

        expect(open.reconnectionAttempts).toBe(attempts);
    });

    it('spreads retries so every tab does not reconnect at the same moment', () => {
        // After an MJAPI restart, identical delays make every open tab retry in lockstep.
        vi.spyOn(Math, 'random').mockReturnValue(0.5);
        const { streaming, handlers } = build();
        streaming.Initialize();

        handlers[0].error(new Error('dead'));
        vi.advanceTimersByTime(4_499);
        expect(handlers.length).toBe(1);
        vi.advanceTimersByTime(1);
        expect(handlers.length).toBe(2);
    });

    it('holds the retry delay at the ceiling', () => {
        const { streaming, handlers } = build();
        streaming.Initialize();

        // Escalate past the point where doubling meets the ceiling.
        failCycles(handlers, 6);

        // The ceiling is the only thing bounding the retry rate, so it carries the whole guarantee.
        const before = handlers.length;
        handlers[before - 1].error(new Error('dead'));
        vi.advanceTimersByTime(59_999);
        expect(handlers.length).toBe(before);
        vi.advanceTimersByTime(1);
        expect(handlers.length).toBe(before + 1);
    });

    it('keeps status reconnecting and avoids spurious StreamReconnected$ on synchronous subscribe error', () => {
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const { streaming } = build();
            let reconnectedCount = 0;
            streaming.StreamReconnected$.subscribe(() => {
                reconnectedCount++;
            });

            mockSubscribe
                .mockImplementationOnce((h: Handlers) => {
                    h.error(new Error('sync dead'));
                    return { unsubscribe: vi.fn(), closed: true };
                })
                .mockImplementationOnce(() => ({ unsubscribe: vi.fn(), closed: false }));

            streaming.Initialize();

            expect(streaming.GetConnectionStatus()).toBe('reconnecting');
            expect(reconnectedCount).toBe(0);

            vi.advanceTimersByTime(5_000);

            expect(streaming.GetConnectionStatus()).toBe('connected');
            expect(reconnectedCount).toBe(1);
        } finally {
            consoleSpy.mockRestore();
        }
    });

    it('keeps status reconnecting and emits StreamReconnected$ on recovery after synchronous subscribe complete', () => {
        const { streaming } = build();
        let reconnectedCount = 0;
        streaming.StreamReconnected$.subscribe(() => {
            reconnectedCount++;
        });

        mockSubscribe
            .mockImplementationOnce((h: Handlers) => {
                h.complete();
                return { unsubscribe: vi.fn(), closed: true };
            })
            .mockImplementationOnce(() => ({ unsubscribe: vi.fn(), closed: false }));

        streaming.Initialize();

        expect(streaming.GetConnectionStatus()).toBe('reconnecting');
        expect(reconnectedCount).toBe(0);

        vi.advanceTimersByTime(5_000);

        expect(streaming.GetConnectionStatus()).toBe('connected');
        expect(reconnectedCount).toBe(1);
    });

});
