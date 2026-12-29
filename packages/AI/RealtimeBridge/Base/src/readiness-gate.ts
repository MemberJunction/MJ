/** Readiness lifecycle state for a {@link BridgeReadinessGate}. */
export type BridgeReadinessState = 'pending' | 'ready' | 'failed';

interface BridgeReadinessWaiter {
    readonly Resolve: () => void;
    readonly Reject: (error: Error) => void;
}

function unrefTimerIfSupported(timer: ReturnType<typeof setTimeout>): void {
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
        timer.unref();
    }
}

function readAbortReasonDetail(signal: AbortSignal): string | undefined {
    const { reason } = signal;
    if (typeof reason === 'string') {
        return reason.trim().length > 0 ? reason : undefined;
    }
    if (reason instanceof Error && reason.message.trim().length > 0) {
        return reason.message;
    }
    return undefined;
}

/**
 * Builds an `AbortError` instance for cancelled readiness waits without requiring an external
 * runtime dependency.
 */
export function CreateBridgeAbortError(subject: string, signal?: AbortSignal): Error {
    const detail = signal?.aborted ? readAbortReasonDetail(signal) : undefined;
    const message = detail ? `${subject} readiness wait was cancelled: ${detail}` : `${subject} readiness wait was cancelled`;
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
}

/**
 * Coordinates asynchronous connection/session readiness for Realtime Bridge drivers with
 * per-caller timeout and {@link AbortSignal} cancellation.
 *
 * Each {@link Wait} call owns its own timer and `abort` listener independently and cleans them
 * up deterministically on every settlement path (ready, failure, timeout, or abort).
 */
export class BridgeReadinessGate {
    private state: BridgeReadinessState;
    private failureError: Error | null = null;
    private readonly waiters = new Set<BridgeReadinessWaiter>();

    /**
     * @param subject Human-readable label included in timeout and cancellation error messages.
     * @param initialState Initial readiness state (`'pending'` until connected by default).
     */
    constructor(
        private readonly subject: string = 'Realtime bridge',
        initialState: Exclude<BridgeReadinessState, 'failed'> = 'pending'
    ) {
        this.state = initialState;
    }

    /** Current readiness lifecycle state. */
    public get State(): BridgeReadinessState {
        return this.state;
    }

    /** Whether the bridge is currently ready. */
    public get IsReady(): boolean {
        return this.state === 'ready';
    }

    /** Transitions the gate to `'ready'` and resolves all waiting callers. */
    public MarkReady(): void {
        if (this.state === 'ready') {
            return;
        }
        this.state = 'ready';
        this.failureError = null;
        this.resolveAllWaiters();
    }

    /** Transitions the gate to `'failed'` and rejects all waiting callers. */
    public Fail(error: Error | string): void {
        const normalized = error instanceof Error ? error : new Error(error);
        this.state = 'failed';
        this.failureError = normalized;
        this.rejectAllWaiters(normalized);
    }

    /** Resets the gate back to `'pending'` (for example, on disconnect or before reconnect). */
    public Reset(): void {
        this.state = 'pending';
        this.failureError = null;
    }

    /**
     * Awaits readiness until {@link MarkReady} fires, {@link Fail} is called, `timeoutMs` expires,
     * or `signal` aborts.
     *
     * @param timeoutMs Optional maximum wait duration in milliseconds.
     * @param signal Optional {@link AbortSignal} to cancel waiting early.
     * @returns A promise that resolves when ready or rejects on timeout, abort, or failure.
     */
    public Wait(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        if (signal?.aborted) {
            return Promise.reject(CreateBridgeAbortError(this.subject, signal));
        }
        if (this.state === 'ready') {
            return Promise.resolve();
        }
        if (this.state === 'failed') {
            return Promise.reject(this.failureError ?? new Error(`${this.subject} failed before becoming ready`));
        }
        const immediateRejection = this.validateTimeoutWhilePending(timeoutMs);
        if (immediateRejection) {
            return Promise.reject(immediateRejection);
        }
        return this.awaitPendingReadiness(timeoutMs, signal);
    }

    private validateTimeoutWhilePending(timeoutMs: number | undefined): Error | null {
        if (timeoutMs === undefined) {
            return null;
        }
        if (typeof timeoutMs !== 'number' || Number.isNaN(timeoutMs)) {
            return new RangeError(`${this.subject} WaitForReady timeoutMs must be a valid number`);
        }
        if (timeoutMs <= 0) {
            return new Error(`${this.subject} did not become ready within ${timeoutMs}ms`);
        }
        return null;
    }

    private awaitPendingReadiness(timeoutMs: number | undefined, signal: AbortSignal | undefined): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | null = null;
            let onAbort: (() => void) | null = null;

            const cleanup = (): void => {
                settled = true;
                this.waiters.delete(waiter);
                if (timer !== null) {
                    clearTimeout(timer);
                    timer = null;
                }
                if (signal && onAbort) {
                    signal.removeEventListener('abort', onAbort);
                    onAbort = null;
                }
            };

            const waiter: BridgeReadinessWaiter = {
                Resolve: (): void => {
                    if (settled) return;
                    cleanup();
                    resolve();
                },
                Reject: (err: Error): void => {
                    if (settled) return;
                    cleanup();
                    reject(err);
                },
            };

            this.waiters.add(waiter);

            if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
                timer = setTimeout(() => {
                    waiter.Reject(new Error(`${this.subject} did not become ready within ${timeoutMs}ms`));
                }, timeoutMs);
                unrefTimerIfSupported(timer);
            }

            if (signal) {
                onAbort = (): void => {
                    waiter.Reject(CreateBridgeAbortError(this.subject, signal));
                };
                signal.addEventListener('abort', onAbort, { once: true });
                if (signal.aborted) {
                    onAbort();
                }
            }
        });
    }

    private resolveAllWaiters(): void {
        const snapshot = Array.from(this.waiters);
        for (const waiter of snapshot) {
            waiter.Resolve();
        }
    }

    private rejectAllWaiters(error: Error): void {
        const snapshot = Array.from(this.waiters);
        for (const waiter of snapshot) {
            waiter.Reject(error);
        }
    }
}
