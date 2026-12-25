/**
 * Zero-dependency synchronous event stream for L0 `WhiteboardState`.
 *
 * Exposes both:
 *  - `Subscribe(listener): () => void` — canonical zero-RxJS MJ L0 contract (fits React
 *    `useSyncExternalStore`, Svelte runes, and Vanilla DOM directly).
 *  - `subscribe(observerOrNext): { unsubscribe: () => void }` — structural `Subscribable`
 *    compatibility so Angular `Subscription.add(stream.subscribe(...))` works seamlessly
 *    without pulling `rxjs` into pure L0.
 */

export interface WhiteboardUnsubscribable {
    // case-violation-ok-legacy-back-compat: standard Subscribable/RxJS teardown method name
    unsubscribe(): void;
}

export interface WhiteboardObserver<T> {
    // case-violation-ok-legacy-back-compat: standard Observer callback property name
    next?: (value: T) => void;
    // case-violation-ok-legacy-back-compat: standard Observer callback property name
    error?: (err: unknown) => void;
    // case-violation-ok-legacy-back-compat: standard Observer callback property name
    complete?: () => void;
}

export interface WhiteboardSubscribable<T> {
    /** Canonical zero-RxJS subscription returning a cleanup callback. */
    Subscribe(listener: (value: T) => void): () => void;
    /** Subscribable-compatible alias returning `{ unsubscribe() }`. */
    // case-violation-ok-legacy-back-compat: standard Subscribable/RxJS compatibility method
    subscribe(observerOrNext: ((value: T) => void) | Partial<WhiteboardObserver<T>>): WhiteboardUnsubscribable;
}

/**
 * Minimal synchronous multicast emitter replacing `rxjs.Subject` inside pure L0 whiteboard core.
 */
export class WhiteboardEventStream<T> implements WhiteboardSubscribable<T> {
    private readonly listeners = new Set<(value: T) => void>();

    public Subscribe(listener: (value: T) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    // case-violation-ok-legacy-back-compat: standard Subscribable/RxJS compatibility method
    public subscribe(observerOrNext: ((value: T) => void) | Partial<WhiteboardObserver<T>>): WhiteboardUnsubscribable {
        const fn =
            typeof observerOrNext === 'function'
                ? observerOrNext
                : (value: T) => {
                      observerOrNext.next?.(value);
                  };
        const teardown = this.Subscribe(fn);
        return {
            unsubscribe: teardown,
        };
    }

    public Emit(value: T): void {
        if (this.listeners.size === 0) {
            return;
        }
        for (const listener of Array.from(this.listeners)) {
            try {
                listener(value);
            } catch (err) {
                // Isolate throwing subscribers (matching RxJS) so one bad listener never aborts
                // a state mutation or starves downstream listeners such as persistence channels.
                if (typeof console !== 'undefined' && typeof console.error === 'function') {
                    console.error('[WhiteboardEventStream] Subscriber error:', err);
                }
            }
        }
    }

    public AsSubscribable(): WhiteboardSubscribable<T> {
        return {
            Subscribe: (listener) => this.Subscribe(listener),
            subscribe: (observerOrNext) => this.subscribe(observerOrNext),
        };
    }

    public Clear(): void {
        this.listeners.clear();
    }
}
