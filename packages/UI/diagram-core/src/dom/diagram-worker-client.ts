/**
 * L1 browser Web Worker client for cancellable diagram layout & routing jobs (§5.2).
 *
 * Owns an injected Worker factory, structured-clone dispatch, monotonic revision
 * supersession, stale-response disposal, idle worker teardown, and honest
 * deterministic fallback (small sync layout or progressive chunked routing).
 * Never instantiates a Worker on module import.
 */
import {
    ExecuteDiagramLayoutJob,
    ExecuteDiagramRouteBatch,
    ValidateDiagramLayoutJobRequest,
    type DiagramLayoutJobRequest,
    type DiagramLayoutJobResult,
    type DiagramLayoutJobRouteResult,
    type DiagramLayoutWorkerMessage,
    type DiagramLayoutWorkerResponse,
} from '../layout-job.js';
import type { DiagramRect } from '../types.js';

/** Default bounded node threshold for automatic synchronous layout fallback when no worker is available (§5.2). */
export const DEFAULT_MAX_SYNC_FALLBACK_NODES = 120; // Small graphs finish synchronously without blocking the UI frame.
/** Default edge chunk size for progressive route fallback batches (§5.2). */
export const DEFAULT_PROGRESSIVE_ROUTE_BATCH_SIZE = 32; // Keeps each fallback frame slice well under 16ms.
/** Default idle timeout (ms) before terminating an idle layout worker to free resources. */
export const DEFAULT_WORKER_IDLE_TERMINATE_MS = 30_000; // 30s idle cooldown before releasing worker memory.

/** Minimal browser `Worker` surface required by `DiagramLayoutWorkerClient`. */
export interface DiagramLayoutWorkerLike {
    postMessage(message: DiagramLayoutWorkerMessage): void;
    terminate(): void;
    addEventListener(type: 'message', listener: (event: MessageEvent<DiagramLayoutWorkerResponse>) => void): void;
    addEventListener(type: 'error', listener: (event: ErrorEvent | Event) => void): void;
    removeEventListener(type: 'message', listener: (event: MessageEvent<DiagramLayoutWorkerResponse>) => void): void;
    removeEventListener(type: 'error', listener: (event: ErrorEvent | Event) => void): void;
}

/** Factory producing a dedicated module Worker instance (registered by the host app, e.g. MJExplorer). */
export type DiagramLayoutWorkerFactory = () => DiagramLayoutWorkerLike;

let registeredWorkerFactory: DiagramLayoutWorkerFactory | null = null;

/** Registers (or clears) the host application's bundled layout worker factory. */
export function RegisterDiagramLayoutWorkerFactory(factory: DiagramLayoutWorkerFactory | null): void {
    registeredWorkerFactory = factory;
}

/** Returns the currently registered layout worker factory, or `null` when none is registered. */
export function GetRegisteredDiagramLayoutWorkerFactory(): DiagramLayoutWorkerFactory | null {
    return registeredWorkerFactory;
}

/** Typed error raised when a job is superseded by a newer revision, canceled, or rejected as stale. */
export class DiagramLayoutJobCancelledError extends Error {
    public constructor(
        public readonly Code: 'CANCELLED' | 'STALE_REVISION',
        public readonly JobID: string,
        public readonly Revision: number,
        message: string,
    ) {
        super(message);
        this.name = 'DiagramLayoutJobCancelledError';
    }
}

/** Typed error raised when no worker is available and a large layout requires explicit user confirmation (§5.2). */
export class DiagramLayoutFallbackRequiredError extends Error {
    public readonly Code = 'LARGE_SYNC_FALLBACK_REQUIRED';
    public constructor(
        public readonly NodeCount: number,
        public readonly MaxSyncFallbackNodes: number,
    ) {
        super(
            `Layout worker is unavailable and ${NodeCount} nodes exceed the ${MaxSyncFallbackNodes}-node automatic synchronous fallback limit. Confirm explicit synchronous execution to proceed.`,
        );
        this.name = 'DiagramLayoutFallbackRequiredError';
    }
}

/** Progress notification payload emitted during progressive routing or worker updates. */
export interface DiagramLayoutJobProgress {
    JobID: string;
    Revision: number;
    Completed: number;
    Total: number;
}

/** Configuration options for `DiagramLayoutWorkerClient`. */
export interface DiagramWorkerClientOptions {
    /** Optional per-client worker factory (falls back to `GetRegisteredDiagramLayoutWorkerFactory()`). */
    WorkerFactory?: DiagramLayoutWorkerFactory | null;
    /** Maximum node count eligible for automatic synchronous layout fallback (default `120`). */
    MaxSyncFallbackNodes?: number;
    /** Edge chunk size for progressive route-only fallback (default `32`). */
    RouteBatchSize?: number;
    /** Idle duration (ms) before terminating an idle worker (default `30_000`; `0` disables timer). */
    IdleTerminateMs?: number;
    /** Optional progress callback invoked on progressive route batches or worker progress events. */
    OnProgress?: (progress: DiagramLayoutJobProgress) => void;
    /** Optional yield scheduler for progressive fallback batches (defaults to `setTimeout(fn, 0)`). */
    ScheduleBatch?: (fn: () => void) => void;
}

/** Per-invocation options for `DiagramLayoutWorkerClient.RunJob`. */
export interface DiagramRunJobOptions {
    /** Explicitly allow a large synchronous layout when no worker is available (§5.2). */
    AllowLargeSyncFallback?: boolean;
    /** Optional `AbortSignal` to cancel this specific job. */
    Signal?: AbortSignal;
}

interface PendingWorkerJob {
    Request: DiagramLayoutJobRequest;
    AllowLargeSyncFallback: boolean;
    Signal?: AbortSignal;
    Resolve: (result: DiagramLayoutJobResult) => void;
    Reject: (error: unknown) => void;
    AbortCleanup?: () => void;
}

/**
 * Manages cancellable layout and routing jobs over an injected Web Worker with
 * strict revision ordering, stale-response disposal, and honest deterministic fallback.
 *
 * Host controllers should call `CancelAll()` on every document edit and page switch to
 * abort superseded background work immediately, and apply results via
 * `ApplyDiagramLayoutJobResult(currentDoc, result, { ExpectedRevision })` so concurrent
 * edits while a job is in flight are rejected with `DiagramLayoutJobStaleError`.
 */
export class DiagramLayoutWorkerClient {
    private readonly maxSyncFallbackNodes: number;
    private readonly routeBatchSize: number;
    private readonly idleTerminateMs: number;
    private readonly explicitFactory: DiagramLayoutWorkerFactory | null | undefined;
    private readonly onProgress?: (progress: DiagramLayoutJobProgress) => void;
    private readonly scheduleBatch: (fn: () => void) => void;

    private worker: DiagramLayoutWorkerLike | null = null;
    private workerFailed = false;
    private activeJob: PendingWorkerJob | null = null;
    private latestRevision = -1;
    private activeFallbackJobID: string | null = null;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;

    private readonly onWorkerMessageBound = (event: MessageEvent<DiagramLayoutWorkerResponse>): void =>
        this.handleWorkerMessage(event.data);
    private readonly onWorkerErrorBound = (): void => this.handleWorkerError();

    public constructor(options: DiagramWorkerClientOptions = {}) {
        this.explicitFactory = options.WorkerFactory;
        this.maxSyncFallbackNodes = options.MaxSyncFallbackNodes ?? DEFAULT_MAX_SYNC_FALLBACK_NODES;
        this.routeBatchSize = Math.max(1, options.RouteBatchSize ?? DEFAULT_PROGRESSIVE_ROUTE_BATCH_SIZE);
        this.idleTerminateMs = options.IdleTerminateMs ?? DEFAULT_WORKER_IDLE_TERMINATE_MS;
        this.onProgress = options.OnProgress;
        this.scheduleBatch = options.ScheduleBatch ?? ((fn) => setTimeout(fn, 0));
    }

    public get IsDisposed(): boolean {
        return this.disposed;
    }

    public get LatestRevision(): number {
        return this.latestRevision;
    }

    /**
     * Submits a layout or routing job. Supersedes any in-flight job with an older revision,
     * rejects requests older than `LatestRevision`, and falls back deterministically when
     * no worker is available.
     */
    public async RunJob(
        rawRequest: DiagramLayoutJobRequest,
        options: DiagramRunJobOptions = {},
    ): Promise<DiagramLayoutJobResult> {
        if (this.disposed) {
            throw new DiagramLayoutJobCancelledError('CANCELLED', rawRequest.JobID, rawRequest.Revision, 'Worker client is disposed');
        }
        const request = ValidateDiagramLayoutJobRequest(rawRequest);
        if (options.Signal?.aborted) {
            throw new DiagramLayoutJobCancelledError('CANCELLED', request.JobID, request.Revision, 'Job signal was already aborted');
        }
        if (request.Revision < this.latestRevision) {
            throw new DiagramLayoutJobCancelledError(
                'STALE_REVISION',
                request.JobID,
                request.Revision,
                `Rejected stale layout revision ${request.Revision} (latest is ${this.latestRevision}).`,
            );
        }

        // Supersede any existing in-flight worker or progressive fallback job.
        this.cancelActiveJob('Superseded by newer layout job');
        this.latestRevision = request.Revision;
        this.clearIdleTimer();

        const worker = this.acquireWorker();
        if (worker) {
            return this.runOnWorker(worker, request, options);
        }
        return this.runFallback(request, options);
    }

    /** Cancels any active in-flight job without permanently disposing the client. */
    public CancelAll(): void {
        this.cancelActiveJob('Layout job canceled');
    }

    /** Idempotently cancels active work, clears timers, and terminates the worker. */
    public Dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.cancelActiveJob('Layout worker client disposed');
        this.terminateWorker();
    }

    private acquireWorker(): DiagramLayoutWorkerLike | null {
        if (this.workerFailed) return null;
        if (this.worker) return this.worker;
        const factory = this.explicitFactory !== undefined ? this.explicitFactory : registeredWorkerFactory;
        if (!factory) return null;
        try {
            const instance = factory();
            instance.addEventListener('message', this.onWorkerMessageBound);
            instance.addEventListener('error', this.onWorkerErrorBound);
            this.worker = instance;
            return instance;
        } catch {
            this.workerFailed = true;
            return null;
        }
    }

    private runOnWorker(
        worker: DiagramLayoutWorkerLike,
        request: DiagramLayoutJobRequest,
        options: DiagramRunJobOptions,
    ): Promise<DiagramLayoutJobResult> {
        return new Promise<DiagramLayoutJobResult>((resolve, reject) => {
            const pending: PendingWorkerJob = {
                Request: request,
                AllowLargeSyncFallback: Boolean(options.AllowLargeSyncFallback),
                Signal: options.Signal,
                Resolve: resolve,
                Reject: reject,
            };
            if (options.Signal) {
                const onAbort = (): void => {
                    if (this.activeJob === pending) {
                        this.cancelActiveJob('Layout job aborted via AbortSignal');
                    }
                };
                options.Signal.addEventListener('abort', onAbort, { once: true });
                pending.AbortCleanup = () => options.Signal?.removeEventListener('abort', onAbort);
            }
            this.activeJob = pending;
            try {
                worker.postMessage({ Type: 'run', Request: request });
            } catch {
                // Worker failed to accept structured-clone message; drop worker and execute fallback.
                pending.AbortCleanup?.();
                this.activeJob = null;
                this.workerFailed = true;
                this.terminateWorker();
                this.runFallback(request, options).then(resolve, reject);
            }
        });
    }

    private handleWorkerMessage(msg: DiagramLayoutWorkerResponse): void {
        if (this.disposed || !msg || typeof msg !== 'object') return;
        const job = this.activeJob;
        if (!job) return;

        if (msg.Type === 'progress') {
            if (msg.JobID === job.Request.JobID && msg.Revision === job.Request.Revision) {
                this.onProgress?.({
                    JobID: msg.JobID,
                    Revision: msg.Revision,
                    Completed: msg.Completed,
                    Total: msg.Total,
                });
            }
            return;
        }

        if (msg.Type === 'result') {
            const res = msg.Result;
            // Dispose stale or mismatched responses silently — never apply obsolete geometry (§5.2).
            if (res.JobID !== job.Request.JobID || res.Revision !== job.Request.Revision || res.Revision < this.latestRevision) {
                return;
            }
            this.activeJob = null;
            job.AbortCleanup?.();
            this.scheduleIdleTermination();
            job.Resolve(res);
            return;
        }

        if (msg.Type === 'error') {
            const err = msg.Error;
            if (err.JobID !== job.Request.JobID || err.Revision !== job.Request.Revision) return;
            this.activeJob = null;
            job.AbortCleanup?.();
            this.scheduleIdleTermination();
            if (err.Code === 'CANCELLED') {
                job.Reject(new DiagramLayoutJobCancelledError('CANCELLED', err.JobID, err.Revision, err.Message));
            } else {
                job.Reject(new Error(err.Message));
            }
        }
    }

    private handleWorkerError(): void {
        const job = this.activeJob;
        this.workerFailed = true;
        this.terminateWorker();
        if (!job) return;
        this.activeJob = null;
        job.AbortCleanup?.();
        if (this.disposed || job.Signal?.aborted || job.Request.Revision < this.latestRevision) {
            job.Reject(
                new DiagramLayoutJobCancelledError(
                    'CANCELLED',
                    job.Request.JobID,
                    job.Request.Revision,
                    'Layout job canceled before fallback execution.',
                ),
            );
            return;
        }
        // Recover deterministically via honest fallback if the worker crashed mid-job.
        this.runFallback(job.Request, {
            AllowLargeSyncFallback: job.AllowLargeSyncFallback,
            Signal: job.Signal,
        }).then(job.Resolve, job.Reject);
    }

    private async runFallback(
        request: DiagramLayoutJobRequest,
        options: DiagramRunJobOptions,
    ): Promise<DiagramLayoutJobResult> {
        if (this.disposed || options.Signal?.aborted) {
            throw new DiagramLayoutJobCancelledError(
                'CANCELLED',
                request.JobID,
                request.Revision,
                'Layout job aborted via AbortSignal.',
            );
        }
        if (request.Kind === 'route') {
            return this.runProgressiveRouteFallback(request, options.Signal);
        }
        if (request.Nodes.length > this.maxSyncFallbackNodes && !options.AllowLargeSyncFallback) {
            throw new DiagramLayoutFallbackRequiredError(request.Nodes.length, this.maxSyncFallbackNodes);
        }
        return ExecuteDiagramLayoutJob(request, 'sync-fallback');
    }

    private waitForNextBatch(signal?: AbortSignal): Promise<void> {
        return new Promise<void>((resolve) => {
            if (!signal) {
                this.scheduleBatch(resolve);
                return;
            }
            let settled = false;
            const finish = (): void => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', finish);
                resolve();
            };
            if (signal.aborted) {
                finish();
                return;
            }
            signal.addEventListener('abort', finish, { once: true });
            this.scheduleBatch(finish);
        });
    }

    private async runProgressiveRouteFallback(
        request: DiagramLayoutJobRequest,
        signal?: AbortSignal,
    ): Promise<DiagramLayoutJobResult> {
        const startMs = Date.now();
        this.activeFallbackJobID = request.JobID;
        const nodePositions: Record<string, { X: number; Y: number }> = {};
        for (const n of request.Nodes) nodePositions[n.ID] = { X: n.Position.X, Y: n.Position.Y };

        const allRoutes: Record<string, DiagramLayoutJobRouteResult> = {};
        let occupiedLabelRects: DiagramRect[] = [];
        let degradedCount = 0;
        const total = request.Edges.length;

        try {
            for (let offset = 0; offset < total; offset += this.routeBatchSize) {
                if (
                    this.disposed ||
                    signal?.aborted ||
                    this.activeFallbackJobID !== request.JobID ||
                    request.Revision < this.latestRevision
                ) {
                    throw new DiagramLayoutJobCancelledError(
                        'CANCELLED',
                        request.JobID,
                        request.Revision,
                        'Progressive route fallback canceled.',
                    );
                }
                const batch = ExecuteDiagramRouteBatch(
                    request,
                    nodePositions,
                    offset,
                    this.routeBatchSize,
                    occupiedLabelRects,
                );
                occupiedLabelRects = batch.OccupiedLabelRects;
                Object.assign(allRoutes, batch.Routes);
                degradedCount += batch.DegradedCount;
                const completed = Math.min(total, offset + this.routeBatchSize);
                this.onProgress?.({ JobID: request.JobID, Revision: request.Revision, Completed: completed, Total: total });
                if (completed < total) {
                    await this.waitForNextBatch(signal);
                }
            }

            if (this.disposed || signal?.aborted || this.activeFallbackJobID !== request.JobID || request.Revision < this.latestRevision) {
                throw new DiagramLayoutJobCancelledError(
                    'CANCELLED',
                    request.JobID,
                    request.Revision,
                    'Progressive route fallback superseded before completion.',
                );
            }
            return {
                JobID: request.JobID,
                Revision: request.Revision,
                DocumentID: request.DocumentID,
                ...(request.DocumentRevision !== undefined ? { DocumentRevision: request.DocumentRevision } : {}),
                PageID: request.PageID,
                ...(request.LayerID !== undefined ? { LayerID: request.LayerID } : {}),
                Kind: request.Kind,
                Direction: request.Direction,
                NodePositions: nodePositions,
                GroupBounds: {},
                Routes: allRoutes,
                Metrics: {
                    ExecutionMode: 'progressive-fallback',
                    DurationMs: Math.max(0, Date.now() - startMs),
                    NodeCount: request.Nodes.length,
                    EdgeCount: request.Edges.length,
                    DegradedRouteCount: degradedCount,
                },
            };
        } finally {
            if (this.activeFallbackJobID === request.JobID) {
                this.activeFallbackJobID = null;
            }
        }
    }

    private cancelActiveJob(reason: string): void {
        this.activeFallbackJobID = null;
        const job = this.activeJob;
        if (!job) return;
        this.activeJob = null;
        job.AbortCleanup?.();
        try {
            this.worker?.postMessage({ Type: 'cancel', JobID: job.Request.JobID });
        } catch {
            // Best-effort cancel message
        }
        job.Reject(new DiagramLayoutJobCancelledError('CANCELLED', job.Request.JobID, job.Request.Revision, reason));
    }

    private scheduleIdleTermination(): void {
        this.clearIdleTimer();
        if (this.idleTerminateMs <= 0 || !this.worker) return;
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            if (!this.activeJob) this.terminateWorker();
        }, this.idleTerminateMs);
    }

    private clearIdleTimer(): void {
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private terminateWorker(): void {
        this.clearIdleTimer();
        if (!this.worker) return;
        const w = this.worker;
        this.worker = null;
        try {
            w.removeEventListener('message', this.onWorkerMessageBound);
            w.removeEventListener('error', this.onWorkerErrorBound);
            w.terminate();
        } catch {
            // Safe teardown
        }
    }
}
