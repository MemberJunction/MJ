/**
 * @fileoverview Server operation scope tracking for trusted server-side reads and background work.
 *
 * `@memberjunction/core` runs in browser bundles and defaults to a browser-safe stack tracker.
 * On Node.js servers, `@memberjunction/generic-database-provider` installs
 * `NodeAsyncServerOperationScopeTracker` (backed by `AsyncLocalStorage`) at module load so
 * concurrent requests never leak scope frames across interleaved async execution chains.
 *
 * @module @memberjunction/core
 */

import { BaseSingleton } from '@memberjunction/global';

export const CLIENT_DIRECT_CRUD_BOUNDARY_KEY = '__MJ_CLIENT_DIRECT_CRUD__';

/**
 * The frame {@link ServerOperationScopeManager.RunAsServerWork} enters so background work
 * (scheduler ticks, task-graph passes) detaches from any outer client or action execution scope.
 */
export const SERVER_WORK_OPERATION_KEY = '__MJ_SERVER_WORK__';

/**
 * The frame {@link ServerOperationScopeManager.RunWithUnboundedRead} enters. It grants no write
 * authority and is masked by {@link RunInClientCrudBoundary}; it opts trusted server-side reads
 * out of external client row ceilings when reading as an end user.
 */
export const UNBOUNDED_SERVER_READ_OPERATION_KEY = '__MJ_UNBOUNDED_SERVER_READ__';

export interface ServerOperationScopeFrame {
    readonly operationKey: string;
    readonly source: 'RemotableOperation' | 'ServerEngine' | 'ServerAction' | 'ClientCrudBoundary';
    readonly allowedEntities?: ReadonlyArray<string>;
}

export interface IServerOperationScopeTracker {
    readonly IsAsyncSafe?: boolean;
    RunInScope<T>(frame: ServerOperationScopeFrame, fn: () => T): T;
    RunWithoutAuthority?<T>(fn: () => T): T;
    GetActiveFrames(): ReadonlyArray<ServerOperationScopeFrame>;
}

function isPromiseLike<T>(value: T): value is T & PromiseLike<object | string | number | boolean | null | undefined> {
    return (
        value !== null &&
        value !== undefined &&
        (typeof value === 'object' || typeof value === 'function') &&
        'then' in (value as object) &&
        typeof (value as { then?: Function }).then === 'function'
    );
}

/**
 * Browser-safe default synchronous/single-chain stack tracker used when Node's `AsyncLocalStorage`
 * tracker has not been installed (e.g. Angular browser runtime or lightweight MJCore unit tests).
 */
export class StackServerOperationScopeTracker implements IServerOperationScopeTracker {
    public readonly IsAsyncSafe = false;
    private readonly _stack: ServerOperationScopeFrame[] = [];

    public RunInScope<T>(frame: ServerOperationScopeFrame, fn: () => T): T {
        this._stack.push(frame);
        let asyncPending = false;
        try {
            const out = fn();
            if (isPromiseLike(out)) {
                asyncPending = true;
                const popFrame = (): void => {
                    const idx = this._stack.lastIndexOf(frame);
                    if (idx >= 0) {
                        this._stack.splice(idx, 1);
                    }
                };
                return out.then(
                    (resolved) => {
                        popFrame();
                        return resolved;
                    },
                    (err: Error) => {
                        popFrame();
                        throw err;
                    },
                ) as T;
            }
            return out;
        } finally {
            if (!asyncPending) {
                const idx = this._stack.lastIndexOf(frame);
                if (idx >= 0) {
                    this._stack.splice(idx, 1);
                }
            }
        }
    }

    public RunWithoutAuthority<T>(fn: () => T): T {
        return this.RunInScope(
            {
                operationKey: CLIENT_DIRECT_CRUD_BOUNDARY_KEY,
                source: 'ClientCrudBoundary',
                allowedEntities: [],
            },
            fn,
        );
    }

    public GetActiveFrames(): ReadonlyArray<ServerOperationScopeFrame> {
        return [...this._stack];
    }
}

/**
 * Process-wide singleton managing active server operation scope frames for trusted server reads
 * and background server work boundaries.
 */
export class ServerOperationScopeManager extends BaseSingleton<ServerOperationScopeManager> {
    private _tracker: IServerOperationScopeTracker = new StackServerOperationScopeTracker();
    private _serverWorkWrappers: Array<<T>(fn: () => T) => T> = [];

    protected constructor() {
        super();
    }

    public static get Instance(): ServerOperationScopeManager {
        return super.getInstance<ServerOperationScopeManager>();
    }

    /**
     * Registers a wrapper applied around every {@link RunAsServerWork} callback (for example,
     * detaching an outer `ActionExecutionContext` `AsyncLocalStorage` scope when a scheduler tick
     * or task-graph pass starts). Duplicate function references are ignored.
     */
    public RegisterServerWorkWrapper(wrapper: <T>(fn: () => T) => T): void {
        if (!this._serverWorkWrappers.includes(wrapper)) {
            this._serverWorkWrappers.push(wrapper);
        }
    }

    public SetTracker(tracker: IServerOperationScopeTracker): void {
        this._tracker = tracker;
    }

    public GetTracker(): IServerOperationScopeTracker {
        return this._tracker;
    }

    /**
     * Marks `fn` as executing inside a direct client-originated CRUD boundary. Any outer server
     * scope frame above this boundary is masked until a nested frame is entered.
     */
    public RunInClientCrudBoundary<T>(fn: () => T): T {
        return this._tracker.RunInScope(
            {
                operationKey: CLIENT_DIRECT_CRUD_BOUNDARY_KEY,
                source: 'ClientCrudBoundary',
                allowedEntities: [],
            },
            fn,
        );
    }

    /**
     * Returns the effective active frames since the innermost {@link RunInClientCrudBoundary}
     * (if any). Frames outside a client CRUD boundary are masked.
     */
    public GetEffectiveAuthorityFrames(): ReadonlyArray<ServerOperationScopeFrame> {
        const all = this._tracker.GetActiveFrames();
        let boundaryIdx = -1;
        for (let i = all.length - 1; i >= 0; i--) {
            if (all[i].operationKey === CLIENT_DIRECT_CRUD_BOUNDARY_KEY || all[i].source === 'ClientCrudBoundary') {
                boundaryIdx = i;
                break;
            }
        }
        return boundaryIdx >= 0 ? all.slice(boundaryIdx + 1) : all;
    }

    public IsInDirectClientCrud(): boolean {
        const all = this._tracker.GetActiveFrames();
        const innermost = all[all.length - 1];
        return innermost?.operationKey === CLIENT_DIRECT_CRUD_BOUNDARY_KEY || innermost?.source === 'ClientCrudBoundary';
    }

    /**
     * Runs `fn` as detached server work, applying any registered server-work wrappers (such as
     * clearing an inherited action execution scope).
     */
    public RunAsServerWork<T>(fn: () => T): T {
        const wrapped = this._serverWorkWrappers.reduceRight<() => T>(
            (next, wrap) => () => wrap(next),
            fn,
        );
        if (!this.IsInDirectClientCrud()) {
            return wrapped();
        }
        return this._tracker.RunInScope({ operationKey: SERVER_WORK_OPERATION_KEY, source: 'ServerEngine', allowedEntities: [] }, wrapped);
    }

    /**
     * Opts trusted server-side code out of client read-limit row ceilings for the duration of `fn`
     * (for example `BaseEngine` startup loads or trusted server scans that must read every matching
     * row for an end user). Grants no write authority and is masked by {@link RunInClientCrudBoundary}.
     */
    public RunWithUnboundedRead<T>(fn: () => T): T {
        return this._tracker.RunInScope(
            { operationKey: UNBOUNDED_SERVER_READ_OPERATION_KEY, source: 'ServerEngine', allowedEntities: [] },
            fn,
        );
    }

    /**
     * True when running inside {@link RunWithUnboundedRead} with no intervening
     * {@link RunInClientCrudBoundary}.
     */
    public IsUnboundedServerRead(): boolean {
        return this.GetEffectiveAuthorityFrames().some(
            (frame) => frame.operationKey === UNBOUNDED_SERVER_READ_OPERATION_KEY,
        );
    }
}
