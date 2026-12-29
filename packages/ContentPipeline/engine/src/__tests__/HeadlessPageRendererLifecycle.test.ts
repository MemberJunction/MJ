import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface MockBrowser {
    id: number;
    connected: boolean;
    closed: boolean;
    close: ReturnType<typeof vi.fn>;
    isConnected: () => boolean;
    once: (event: string, listener: () => void) => void;
    emitDisconnected: () => void;
}

type LaunchHandler = (id: number, makeBrowser: (overrides?: Partial<MockBrowser>) => MockBrowser) => Promise<MockBrowser>;

let nextId = 1;
let launched: MockBrowser[] = [];
let launchHandler: LaunchHandler = async (id, makeBrowser) => makeBrowser();

function createMockBrowser(id: number, overrides: Partial<MockBrowser> = {}): MockBrowser {
    let disconnectListener: (() => void) | null = null;
    const browser: MockBrowser = {
        id,
        connected: true,
        closed: false,
        close: vi.fn(async () => {
            browser.connected = false;
            browser.closed = true;
            browser.emitDisconnected();
        }),
        isConnected: () => browser.connected,
        once: (event: string, listener: () => void) => {
            if (event === 'disconnected') {
                disconnectListener = listener;
            }
        },
        emitDisconnected: () => {
            const listener = disconnectListener;
            disconnectListener = null;
            listener?.();
        },
        ...overrides,
    };
    return browser;
}

vi.mock('playwright', () => ({
    chromium: {
        launch: vi.fn(async () => {
            const id = nextId++;
            const browser = await launchHandler(id, (overrides) => createMockBrowser(id, overrides));
            launched.push(browser);
            return browser;
        }),
    },
}));

import { HeadlessPageRenderer } from '../HeadlessPageRenderer.js';

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

beforeEach(() => {
    nextId = 1;
    launched = [];
    launchHandler = async (_id, makeBrowser) => makeBrowser();
});

afterEach(async () => {
    await HeadlessPageRenderer.Shutdown();
});

describe('HeadlessPageRenderer browser singleton lifecycle', () => {
    it('does not let a stale disconnected event from a closing browser clobber a newly launched browser', async () => {
        const b1CloseGate = deferred();
        let b1Ref: MockBrowser | null = null;

        launchHandler = async (id, makeBrowser) => {
            if (id === 1) {
                const b1 = makeBrowser();
                b1.close = vi.fn(async () => {
                    await b1CloseGate.promise;
                    b1.connected = false;
                    b1.closed = true;
                    b1.emitDisconnected();
                });
                b1Ref = b1;
                return b1;
            }
            return makeBrowser();
        };

        // 1. Launch and release Browser 1.
        await HeadlessPageRenderer.WithBrowser(async (b) => {
            expect((b as unknown as MockBrowser).id).toBe(1);
        });

        // 2. Start Shutdown() on Browser 1; its close() is still in flight.
        const shutdown1 = HeadlessPageRenderer.Shutdown();

        // 3. While Browser 1 is closing, a new caller acquires Browser 2.
        const b2WorkGate = deferred();
        const b2Acquired = deferred<MockBrowser>();
        const w2 = HeadlessPageRenderer.WithBrowser(async (b) => {
            const mb = b as unknown as MockBrowser;
            b2Acquired.resolve(mb);
            await b2WorkGate.promise;
        });

        const b2 = await b2Acquired.promise;
        expect(b2.id).toBe(2);

        // 4. Browser 1 finishes closing and fires its stale 'disconnected' event.
        b1CloseGate.resolve();
        await shutdown1;
        expect(b1Ref!.closed).toBe(true);

        // 5. Finish Browser 2's work, then verify Browser 2 is still tracked (reused and closed on Shutdown).
        b2WorkGate.resolve();
        await w2;

        let reusedId = 0;
        await HeadlessPageRenderer.WithBrowser(async (b) => {
            reusedId = (b as unknown as MockBrowser).id;
        });
        expect(reusedId).toBe(2);
        expect(launched).toHaveLength(2);

        await HeadlessPageRenderer.Shutdown();
        expect(b2.close).toHaveBeenCalledTimes(1);
        expect(b2.closed).toBe(true);
    });

    it('does not clobber a replacement browser when concurrent acquire() callers see a disconnected browser', async () => {
        const b1 = createMockBrowser(1);
        const b2 = createMockBrowser(2);
        const b1Deferred = deferred<MockBrowser>();
        let callCount = 0;

        launchHandler = async (id, makeBrowser) => {
            callCount++;
            if (id === 1) {
                return b1Deferred.promise;
            }
            if (id === 2) {
                return b2;
            }
            return makeBrowser();
        };

        // Start first caller; browser 1 resolves already disconnected (e.g. crashed on startup).
        const firstUse = HeadlessPageRenderer.WithBrowser(async () => 'first');
        b1.connected = false;
        b1Deferred.resolve(b1);
        await firstUse;

        // Now two concurrent callers both see disconnected b1 in the singleton slot.
        const [seenA, seenB] = await Promise.all([
            HeadlessPageRenderer.WithBrowser(async (b) => (b as unknown as MockBrowser).id),
            HeadlessPageRenderer.WithBrowser(async (b) => (b as unknown as MockBrowser).id),
        ]);

        expect(seenA).toBe(2);
        expect(seenB).toBe(2);
        expect(callCount).toBe(2);

        await HeadlessPageRenderer.Shutdown();
        expect(b2.closed).toBe(true);
    });

    it('does not clear a newly launched browser when an earlier failed launch rejects', async () => {
        const firstLaunch = deferred<MockBrowser>();
        const firstLaunchStarted = deferred();
        const b2 = createMockBrowser(2);
        let calls = 0;

        launchHandler = async (_id, makeBrowser) => {
            calls++;
            if (calls === 1) {
                firstLaunchStarted.resolve();
                return firstLaunch.promise;
            }
            if (calls === 2) {
                return b2;
            }
            return makeBrowser();
        };

        // W1 initiates launch #1 (pending inside chromium.launch).
        const w1 = HeadlessPageRenderer.WithBrowser(async () => 'w1');
        // Prevent Node unhandled rejection warning before we await w1 below.
        const w1Settled = w1.then(
            () => ({ ok: true as const }),
            (err: unknown) => ({ ok: false as const, err }),
        );
        await firstLaunchStarted.promise;

        // Shutdown clears the singleton slot while launch #1 is still in flight; W2 then launches b2.
        const shutdownDuringLaunch = HeadlessPageRenderer.Shutdown();
        const w2 = HeadlessPageRenderer.WithBrowser(async (b) => (b as unknown as MockBrowser).id);
        await expect(w2).resolves.toBe(2);

        // Now launch #1 rejects; W1's catch block must not clobber b2.
        firstLaunch.reject(new Error('launch boom'));
        await shutdownDuringLaunch;
        const w1Outcome = await w1Settled;
        expect(w1Outcome.ok).toBe(false);

        // b2 must still be tracked and closed by Shutdown().
        await HeadlessPageRenderer.Shutdown();
        expect(b2.closed).toBe(true);
    });
});
