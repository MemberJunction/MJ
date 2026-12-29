import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import type { IMetadataProvider } from '@memberjunction/core';
import { ArtifactPermissionEngine, type ResolvedArtifactPermissions } from '@memberjunction/core-entities';

/**
 * Standard Server-Timing stage identifiers emitted by MJServer HTTP responses.
 * Consumers can inspect `Server-Timing` in browser DevTools Network → Timing or
 * via `PerformanceResourceTiming.serverTiming`.
 */
export type ServerTimingStage = 'auth' | 'rls' | 'sql' | 'serialize' | 'total';

interface ServerTimingEntry {
    durationMs: number;
    description?: string;
}

class ServerTimingCollector {
    private readonly _startedAtMs: number = performance.now();
    private readonly _stages = new Map<string, ServerTimingEntry>();
    private _artifactPermissionMemos = new WeakMap<IMetadataProvider, Map<string, ResolvedArtifactPermissions>>();

    public GetArtifactPermissionMemo(provider: IMetadataProvider): Map<string, ResolvedArtifactPermissions> {
        let memo = this._artifactPermissionMemos.get(provider);
        if (!memo) {
            memo = new Map<string, ResolvedArtifactPermissions>();
            this._artifactPermissionMemos.set(provider, memo);
        }
        return memo;
    }

    public ClearArtifactPermissionMemos(): void {
        this._artifactPermissionMemos = new WeakMap<IMetadataProvider, Map<string, ResolvedArtifactPermissions>>();
    }

    public Record(stage: ServerTimingStage | string, durationMs: number, description?: string): void {
        if (!Number.isFinite(durationMs) || durationMs < 0) {
            return;
        }
        const existing = this._stages.get(stage);
        if (existing) {
            existing.durationMs += durationMs;
            if (description && !existing.description) {
                existing.description = description;
            }
        } else {
            this._stages.set(stage, { durationMs, description });
        }
    }

    public FormatHeaderValue(): string {
        const totalMs = Math.max(0, performance.now() - this._startedAtMs);
        const parts: string[] = [];
        const orderedStages: ServerTimingStage[] = ['auth', 'rls', 'sql', 'serialize'];
        const emitted = new Set<string>();

        for (const stage of orderedStages) {
            const entry = this._stages.get(stage);
            if (entry) {
                parts.push(formatTimingMetric(stage, entry.durationMs, entry.description));
                emitted.add(stage);
            }
        }

        for (const [stage, entry] of this._stages.entries()) {
            if (!emitted.has(stage) && stage !== 'total') {
                parts.push(formatTimingMetric(stage, entry.durationMs, entry.description));
            }
        }

        parts.push(formatTimingMetric('total', totalMs));
        return parts.join(', ');
    }
}

function formatTimingMetric(name: string, durationMs: number, description?: string): string {
    const safeName = name.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const rounded = Math.round(durationMs * 100) / 100;
    if (description) {
        const escapedDesc = description.replace(/["\\]/g, '');
        return `${safeName};dur=${rounded};desc="${escapedDesc}"`;
    }
    return `${safeName};dur=${rounded}`;
}

const serverTimingStorage = new AsyncLocalStorage<ServerTimingCollector>();
let artifactMemoWired = false;

function ensureArtifactPermissionMemoWired(): void {
    if (artifactMemoWired) {
        return;
    }
    artifactMemoWired = true;
    ArtifactPermissionEngine.Instance.SetRequestMemoProvider(
        (provider) => serverTimingStorage.getStore()?.GetArtifactPermissionMemo(provider),
        () => serverTimingStorage.getStore()?.ClearArtifactPermissionMemos(),
    );
}

/**
 * Runs `fn` inside a request-scoped `Server-Timing` AsyncLocalStorage context so nested
 * auth, RLS, SQL, and serialization stages can accumulate timings without passing a handle.
 * Also provides strictly user-keyed, per-provider request-scoped memoization for
 * `ArtifactPermissionEngine`.
 */
export function RunWithServerTiming<T>(fn: () => T): T {
    ensureArtifactPermissionMemoWired();
    return serverTimingStorage.run(new ServerTimingCollector(), fn);
}

/**
 * Records a measured duration (in milliseconds) for a `Server-Timing` stage on the current
 * HTTP request, if one is active. No-op outside an HTTP request context.
 */
export function RecordServerTiming(stage: ServerTimingStage | string, durationMs: number, description?: string): void {
    const collector = serverTimingStorage.getStore();
    if (collector) {
        collector.Record(stage, durationMs, description);
    }
}

/**
 * Measures the execution duration of a synchronous or asynchronous callback and records it
 * under `stage` on the active `Server-Timing` collector.
 */
export async function MeasureServerTiming<T>(
    stage: ServerTimingStage | string,
    fn: () => Promise<T> | T,
    description?: string,
): Promise<T> {
    const collector = serverTimingStorage.getStore();
    if (!collector) {
        return await fn();
    }
    const start = performance.now();
    try {
        return await fn();
    } finally {
        collector.Record(stage, performance.now() - start, description);
    }
}

/**
 * Formats the RFC 9110 / W3C `Server-Timing` header value for the active request,
 * or returns `null` when invoked outside a `RunWithServerTiming` scope.
 */
export function FormatCurrentServerTimingHeader(): string | null {
    const collector = serverTimingStorage.getStore();
    return collector ? collector.FormatHeaderValue() : null;
}
