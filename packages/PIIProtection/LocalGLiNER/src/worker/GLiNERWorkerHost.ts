import { Worker } from 'node:worker_threads';
import type {
    GLiNERModelOptions, GLiNERPrediction, GLiNERWorkerCall, GLiNERWorkerRequest, GLiNERWorkerResponse,
} from './WorkerProtocol.js';

// Retain a warm session for five idle minutes to amortize model load across requests.
export const DEFAULT_IDLE_TTL_MS = 5 * 60_000;
// Accommodate a cold model load. Core can impose a lower per-call budget.
const DEFAULT_TIMEOUT_MS = 60_000;
// Match the LocalEmbeddings host's three-strike worker restart policy.
export const MAX_CRASHES = 3;
// Stop repeated native worker restarts within the same one-minute window.
export const CRASH_WINDOW_MS = 60_000;

/** Trusted server configuration. WorkerScriptPath can select a prebuilt worker or test double. */
export interface GLiNERWorkerHostOptions extends GLiNERModelOptions {
    IdleTtlMs?: number;
    TimeoutMs?: number;
    WorkerScriptPath?: string;
}

interface PendingCall {
    Resolve: (predictions: GLiNERPrediction[]) => void;
    Reject: (error: Error) => void;
    Cleanup: () => void;
}

/** One lazy worker per detector. Idle termination releases the model without disabling future use. */
export class GLiNERWorkerHost {
    private readonly pending = new Map<number, PendingCall>();
    private readonly script: string | URL;
    private readonly modelOptions: GLiNERModelOptions;
    private readonly idleTtlMs: number;
    private readonly timeoutMs: number;
    private worker?: Worker;
    private idleTimer?: NodeJS.Timeout;
    private disposed = false;
    private nextID = 1;
    private crashes: number[] = [];

    constructor(options: GLiNERWorkerHostOptions = {}) {
        const { ModelID, Revision, CacheDir, LocalFilesOnly } = options;
        this.modelOptions = { ModelID, Revision, CacheDir, LocalFilesOnly };
        this.script = options.WorkerScriptPath ?? new URL('./gliner-worker.js', import.meta.url);
        this.idleTtlMs = options.IdleTtlMs ?? DEFAULT_IDLE_TTL_MS;
        this.timeoutMs = options.TimeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (!Number.isSafeInteger(this.idleTtlMs) || this.idleTtlMs < 0 ||
            !Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0) {
            throw new RangeError('Invalid GLiNER idle TTL or timeout');
        }
    }

    /** Whether the host currently holds a worker. */
    public get IsRunning(): boolean {
        return this.worker != null;
    }

    /** The circuit reopens for a retry once the crash window has passed. */
    public get IsAvailable(): boolean {
        const now = Date.now();
        this.crashes = this.crashes.filter(time => now - time < CRASH_WINDOW_MS);
        return !this.disposed && this.crashes.length < MAX_CRASHES;
    }

    /** Queue one request with its own timeout and cancellation signal. */
    public async Run(call: GLiNERWorkerCall, signal?: AbortSignal, budgetMs?: number): Promise<GLiNERPrediction[]> {
        if (signal?.aborted) throw this.abortError();
        if (this.disposed) throw new Error('GLiNER worker disposed');
        if (!this.IsAvailable) throw new Error('GLiNER worker crash circuit open');
        const timeout = Math.min(this.timeoutMs, budgetMs ?? this.timeoutMs);
        if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('GLiNER request timed out');
        const worker = this.ensureWorker();
        const id = this.nextID++;
        const request: GLiNERWorkerRequest = { ...call, ID: id };
        clearTimeout(this.idleTimer);
        return new Promise((resolve, reject) => {
            const abort = () => this.cancel(id, this.abortError());
            const timer = setTimeout(() => this.cancel(id, new Error('GLiNER request timed out')), timeout);
            signal?.addEventListener('abort', abort, { once: true });
            this.pending.set(id, {
                Resolve: resolve, Reject: reject,
                Cleanup: () => {
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', abort);
                },
            });
            worker.ref();
            try {
                worker.postMessage(request);
            } catch {
                this.cancel(id, new Error('GLiNER request dispatch failed'));
            }
        });
    }

    /** Permanently stop this host and release all pending requests. */
    public async Dispose(): Promise<void> {
        this.disposed = true;
        this.rejectAll(new Error('GLiNER worker disposed'));
        await this.terminate();
    }

    private ensureWorker(): Worker {
        if (this.worker) return this.worker;
        try {
            const worker = new Worker(this.script, { workerData: this.modelOptions });
            worker.on('message', (response: GLiNERWorkerResponse) => this.respond(worker, response));
            worker.on('error', () => this.died(worker));
            worker.on('exit', () => this.died(worker));
            this.worker = worker;
            return worker;
        } catch {
            this.crashes.push(Date.now());
            throw new Error('GLiNER worker could not start');
        }
    }

    private respond(worker: Worker, response: GLiNERWorkerResponse): void {
        if (this.worker !== worker) return;
        const call = this.take(response?.ID);
        if (!call) return; // Late response to a cancelled request.
        if (response.Ok && Array.isArray(response.Result)) call.Resolve(response.Result);
        else call.Reject(new Error('GLiNER model unavailable or inference failed'));
        if (!this.pending.size) {
            worker.unref();
            this.idleTimer = setTimeout(() => { void this.terminate(); }, this.idleTtlMs);
            this.idleTimer.unref();
        }
    }

    private take(id: number): PendingCall | undefined {
        const call = this.pending.get(id);
        this.pending.delete(id);
        call?.Cleanup();
        return call;
    }

    private cancel(id: number, error: Error): void {
        this.take(id)?.Reject(error);
        // Stop otherwise orphaned native inference, preserving all other in-flight calls.
        if (!this.pending.size) void this.terminate();
    }

    private abortError(): DOMException {
        return new DOMException('GLiNER request aborted', 'AbortError');
    }

    private rejectAll(error: Error): void {
        for (const id of this.pending.keys()) this.take(id)?.Reject(error);
    }

    private died(worker: Worker): void {
        if (this.worker !== worker) return; // An error and exit may report the same crash.
        clearTimeout(this.idleTimer);
        this.worker = undefined;
        this.crashes.push(Date.now());
        this.rejectAll(new Error('GLiNER worker stopped'));
    }

    private async terminate(): Promise<void> {
        clearTimeout(this.idleTimer);
        const worker = this.worker;
        this.worker = undefined;
        await worker?.terminate();
    }
}
