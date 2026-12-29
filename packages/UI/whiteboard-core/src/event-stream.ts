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

interface ListenerEntry<T> {
    Listener: (value: T) => void;
    Active: boolean;
}

/**
 * Minimal synchronous multicast emitter replacing `rxjs.Subject` inside pure L0 whiteboard core.
 * Matches RxJS `Subject` semantics for duplicate listener registrations (each subscription is
 * independent) and mid-emit unsubscribes (a listener unsubscribed during emit is not invoked).
 */
export class WhiteboardEventStream<T> implements WhiteboardSubscribable<T> {
    private readonly entries: ListenerEntry<T>[] = [];

    public Subscribe(listener: (value: T) => void): () => void {
        const entry: ListenerEntry<T> = { Listener: listener, Active: true };
        this.entries.push(entry);
        return () => {
            if (!entry.Active) {
                return;
            }
            entry.Active = false;
            const idx = this.entries.indexOf(entry);
            if (idx >= 0) {
                this.entries.splice(idx, 1);
            }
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
        if (this.entries.length === 0) {
            return;
        }
        const snapshot = this.entries.slice();
        for (const entry of snapshot) {
            if (!entry.Active) {
                continue;
            }
            try {
                entry.Listener(value);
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
        for (const entry of this.entries) {
            entry.Active = false;
        }
        this.entries.length = 0;
    }
}
