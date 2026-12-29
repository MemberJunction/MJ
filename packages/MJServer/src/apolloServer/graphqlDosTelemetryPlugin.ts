/**
 * @fileoverview Opt-in, strictly warn-only Apollo Server plugin for GraphQL DoS telemetry.
 *
 * Measures incoming GraphQL operation characteristics without ever blocking, rejecting,
 * or mutating a request:
 *   - Recursive selection-set depth (fragments supported, cycle-safe, optional introspection exclusion)
 *   - Explicit alias count (cycle-safe)
 *   - Weighted field complexity (memoized O(V+E) even on DAG/diamond fragment bombs)
 *   - Request batch size and serialized UTF-8 payload byte size
 *   - Rolling latency percentiles (P50 / P95 / P99)
 *
 * Enabled via `GRAPHQL_DOS_TELEMETRY_ENABLED=true` (or explicit option `Enabled: true`).
 * See `guides/GRAPHQL_DOS_PROTECTION_RFC.md` for proposed soft/hard ceilings and rollout plan.
 *
 * @module @memberjunction/server
 */

import type { ApolloServerPlugin } from '@apollo/server';
import type { RequestHandler } from 'express';
import { Kind, type DocumentNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import { LogStatus } from '@memberjunction/core';
import type { AppContext } from '../types.js';

/** Default soft query-depth warning threshold (RFC baseline before hard enforcement). */
export const DEFAULT_DOS_SOFT_DEPTH_LIMIT = 12;
/** Default soft alias-count warning threshold (RFC baseline against alias amplification). */
export const DEFAULT_DOS_SOFT_ALIAS_LIMIT = 25;
/** Default soft weighted-complexity warning threshold (RFC baseline). */
export const DEFAULT_DOS_SOFT_COMPLEXITY_LIMIT = 500;
/** Default soft batch-size warning threshold (RFC baseline for array operations). */
export const DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT = 10;
/** Default soft payload-size warning threshold (1 MiB, compared against current 50mb global parser limit). */
export const DEFAULT_DOS_SOFT_PAYLOAD_BYTES_LIMIT = 1024 * 1024;
/** Default rolling latency sample window kept in memory for P50/P95/P99 telemetry. */
export const DEFAULT_DOS_LATENCY_WINDOW_SIZE = 1000;
/** Default per-field weight used when a field has no custom weight configured. */
export const DEFAULT_DOS_FIELD_WEIGHT = 1;

const INTROSPECTION_FIELDS = new Set(['__schema', '__type', '__typename']);

/** Measured metrics for a single incoming GraphQL operation. */
export interface GraphQLDosMetrics {
    OperationName: string;
    Depth: number;
    AliasCount: number;
    Complexity: number;
    BatchSize: number;
    PayloadBytes: number;
    DurationMs?: number;
    ExceededThresholds: string[];
}

/** Rolling summary emitted by {@link GraphQLDosTelemetryTracker}. */
export interface GraphQLDosTelemetrySummary {
    TotalOperations: number;
    WarningCount: number;
    MaxDepth: number;
    MaxAliases: number;
    MaxComplexity: number;
    MaxBatchSize: number;
    MaxPayloadBytes: number;
    P50LatencyMs: number;
    P95LatencyMs: number;
    P99LatencyMs: number;
    SampleCount: number;
}

/** Configuration options for {@link CreateGraphQLDosTelemetryPlugin}. */
export interface GraphQLDosTelemetryOptions {
    Enabled?: boolean;
    SoftDepthLimit?: number;
    SoftAliasLimit?: number;
    SoftComplexityLimit?: number;
    SoftBatchSizeLimit?: number;
    SoftPayloadBytesLimit?: number;
    ExcludeIntrospection?: boolean;
    DefaultFieldWeight?: number;
    FieldWeights?: Record<string, number>;
    WindowSize?: number;
    Tracker?: GraphQLDosTelemetryTracker;
    OnWarning?: (metrics: GraphQLDosMetrics) => void;
}

interface ResolvedTelemetryConfig {
    Enabled: boolean;
    SoftDepthLimit: number;
    SoftAliasLimit: number;
    SoftComplexityLimit: number;
    SoftBatchSizeLimit: number;
    SoftPayloadBytesLimit: number;
    ExcludeIntrospection: boolean;
    DefaultFieldWeight: number;
    FieldWeights: Record<string, number>;
    Tracker: GraphQLDosTelemetryTracker;
    OnWarning: (metrics: GraphQLDosMetrics) => void;
}

function collectFragments(document: DocumentNode): Map<string, FragmentDefinitionNode> {
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const def of document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
            fragments.set(def.name.value, def);
        }
    }
    return fragments;
}

function measureSelectionDepth(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    excludeIntrospection: boolean,
    memo: Map<string, number>,
    visiting: Set<string>
): number {
    if (!selectionSet || selectionSet.selections.length === 0) {
        return 0;
    }
    let maxChildDepth = 0;
    for (const selection of selectionSet.selections) {
        let candidate = 0;
        if (selection.kind === Kind.FIELD) {
            if (excludeIntrospection && INTROSPECTION_FIELDS.has(selection.name.value)) {
                continue;
            }
            candidate = 1 + measureSelectionDepth(selection.selectionSet, fragments, excludeIntrospection, memo, visiting);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            candidate = measureSelectionDepth(selection.selectionSet, fragments, excludeIntrospection, memo, visiting);
        } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
            const name = selection.name.value;
            if (visiting.has(name)) {
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                candidate = cached;
            } else {
                const fragment = fragments.get(name);
                if (!fragment) {
                    continue;
                }
                visiting.add(name);
                const fragDepth = measureSelectionDepth(fragment.selectionSet, fragments, excludeIntrospection, memo, visiting);
                visiting.delete(name);
                memo.set(name, fragDepth);
                candidate = fragDepth;
            }
        }
        if (candidate > maxChildDepth) {
            maxChildDepth = candidate;
        }
    }
    return maxChildDepth;
}

/**
 * Recursively computes the maximum selection-set depth across all operations in a document.
 * Memoized and cycle-safe so fragment DAGs and cyclic cliques run in O(V+E) time.
 */
export function MeasureDocumentDepth(
    document: DocumentNode,
    options?: { ExcludeIntrospection?: boolean }
): number {
    const excludeIntrospection = options?.ExcludeIntrospection ?? true;
    const fragments = collectFragments(document);
    const memo = new Map<string, number>();
    let maxDepth = 0;
    for (const def of document.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION) {
            const depth = measureSelectionDepth(def.selectionSet, fragments, excludeIntrospection, memo, new Set<string>());
            if (depth > maxDepth) {
                maxDepth = depth;
            }
        }
    }
    return maxDepth;
}

function countSelectionAliases(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    memo: Map<string, number>,
    visiting: Set<string>
): number {
    if (!selectionSet) {
        return 0;
    }
    let total = 0;
    for (const selection of selectionSet.selections) {
        if (selection.kind === Kind.FIELD) {
            if (selection.alias) {
                total += 1;
            }
            total += countSelectionAliases(selection.selectionSet, fragments, memo, visiting);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            total += countSelectionAliases(selection.selectionSet, fragments, memo, visiting);
        } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
            const name = selection.name.value;
            if (visiting.has(name)) {
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                total = saturatingAdd(total, cached);
                continue;
            }
            const fragment = fragments.get(name);
            if (!fragment) {
                continue;
            }
            visiting.add(name);
            const fragAliases = countSelectionAliases(fragment.selectionSet, fragments, memo, visiting);
            visiting.delete(name);
            memo.set(name, fragAliases);
            total = saturatingAdd(total, fragAliases);
        }
    }
    return total;
}

/**
 * Counts explicit field aliases across all operations and referenced fragments.
 * Memoized and cycle-safe so diamond fragment expansions run in linear time.
 */
export function CountDocumentAliases(document: DocumentNode): number {
    const fragments = collectFragments(document);
    const memo = new Map<string, number>();
    let total = 0;
    for (const def of document.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION) {
            total = saturatingAdd(total, countSelectionAliases(def.selectionSet, fragments, memo, new Set<string>()));
        }
    }
    return total;
}

function saturatingAdd(a: number, b: number): number {
    const sum = a + b;
    return sum >= Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : sum;
}

function estimateSelectionComplexity(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    fieldWeights: Record<string, number>,
    defaultWeight: number,
    memo: Map<string, number>,
    visiting: Set<string>
): number {
    if (!selectionSet) {
        return 0;
    }
    let total = 0;
    for (const selection of selectionSet.selections) {
        if (selection.kind === Kind.FIELD) {
            const weight = fieldWeights[selection.name.value] ?? defaultWeight;
            total = saturatingAdd(total, weight);
            total = saturatingAdd(
                total,
                estimateSelectionComplexity(selection.selectionSet, fragments, fieldWeights, defaultWeight, memo, visiting)
            );
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            total = saturatingAdd(
                total,
                estimateSelectionComplexity(selection.selectionSet, fragments, fieldWeights, defaultWeight, memo, visiting)
            );
        } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
            const name = selection.name.value;
            if (visiting.has(name)) {
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                total = saturatingAdd(total, cached);
                continue;
            }
            const fragment = fragments.get(name);
            if (!fragment) {
                continue;
            }
            visiting.add(name);
            const fragCost = estimateSelectionComplexity(fragment.selectionSet, fragments, fieldWeights, defaultWeight, memo, visiting);
            visiting.delete(name);
            memo.set(name, fragCost);
            total = saturatingAdd(total, fragCost);
        }
    }
    return total;
}

/**
 * Estimates weighted field complexity for a GraphQL document.
 * Memoized and saturated at `Number.MAX_SAFE_INTEGER` to remain O(V+E) against fragment bombs.
 */
export function EstimateDocumentComplexity(
    document: DocumentNode,
    fieldWeights: Record<string, number> = {},
    defaultWeight: number = DEFAULT_DOS_FIELD_WEIGHT
): number {
    const fragments = collectFragments(document);
    const memo = new Map<string, number>();
    let total = 0;
    for (const def of document.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION) {
            total = saturatingAdd(
                total,
                estimateSelectionComplexity(def.selectionSet, fragments, fieldWeights, defaultWeight, memo, new Set<string>())
            );
        }
    }
    return total;
}

/** Returns batch length when the parsed HTTP body is an array; otherwise 1. */
export function MeasureRequestBatchSize(rawBody: unknown): number {
    return Array.isArray(rawBody) ? rawBody.length : 1;
}

/** Returns the UTF-8 byte length of the operation query text plus serialized variables. */
export function MeasurePayloadByteSize(
    query: string | undefined,
    variables: Record<string, unknown> | undefined
): number {
    let bytes = query ? Buffer.byteLength(query, 'utf8') : 0;
    if (variables) {
        try {
            bytes += Buffer.byteLength(JSON.stringify(variables), 'utf8');
        } catch {
            // Unserializable variables must never break warn-only telemetry.
        }
    }
    return bytes;
}

function percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) {
        return 0;
    }
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index];
}

/**
 * In-memory rolling summary tracker for warn-only GraphQL DoS telemetry.
 * Stores a bounded circular window of latency samples to compute P50/P95/P99.
 */
export class GraphQLDosTelemetryTracker {
    private readonly windowSize: number;
    private latencies: number[] = [];
    private writeIndex = 0;
    private totalOperations = 0;
    private warningCount = 0;
    private maxDepth = 0;
    private maxAliases = 0;
    private maxComplexity = 0;
    private maxBatchSize = 0;
    private maxPayloadBytes = 0;

    constructor(windowSize: number = DEFAULT_DOS_LATENCY_WINDOW_SIZE) {
        this.windowSize = Math.max(1, Math.floor(windowSize));
    }

    /** Records one observed GraphQL operation and optional duration in milliseconds. */
    public Record(metrics: GraphQLDosMetrics): void {
        this.totalOperations += 1;
        if (metrics.ExceededThresholds.length > 0) {
            this.warningCount += 1;
        }
        this.maxDepth = Math.max(this.maxDepth, metrics.Depth);
        this.maxAliases = Math.max(this.maxAliases, metrics.AliasCount);
        this.maxComplexity = Math.max(this.maxComplexity, metrics.Complexity);
        this.maxBatchSize = Math.max(this.maxBatchSize, metrics.BatchSize);
        this.maxPayloadBytes = Math.max(this.maxPayloadBytes, metrics.PayloadBytes);

        if (metrics.DurationMs !== undefined && Number.isFinite(metrics.DurationMs) && metrics.DurationMs >= 0) {
            if (this.latencies.length < this.windowSize) {
                this.latencies.push(metrics.DurationMs);
            } else {
                this.latencies[this.writeIndex] = metrics.DurationMs;
                this.writeIndex = (this.writeIndex + 1) % this.windowSize;
            }
        }
    }

    /** Returns the current aggregate counts, maxima, and rolling latency percentiles. */
    public GetSummary(): GraphQLDosTelemetrySummary {
        const sorted = [...this.latencies].sort((a, b) => a - b);
        return {
            TotalOperations: this.totalOperations,
            WarningCount: this.warningCount,
            MaxDepth: this.maxDepth,
            MaxAliases: this.maxAliases,
            MaxComplexity: this.maxComplexity,
            MaxBatchSize: this.maxBatchSize,
            MaxPayloadBytes: this.maxPayloadBytes,
            P50LatencyMs: percentile(sorted, 50),
            P95LatencyMs: percentile(sorted, 95),
            P99LatencyMs: percentile(sorted, 99),
            SampleCount: sorted.length,
        };
    }

    /** Clears all recorded counters and latency samples. */
    public Reset(): void {
        this.latencies = [];
        this.writeIndex = 0;
        this.totalOperations = 0;
        this.warningCount = 0;
        this.maxDepth = 0;
        this.maxAliases = 0;
        this.maxComplexity = 0;
        this.maxBatchSize = 0;
        this.maxPayloadBytes = 0;
    }
}

function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) {
        return fallback;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Returns true when `GRAPHQL_DOS_TELEMETRY_ENABLED` is explicitly `'true'` or `'1'`. */
export function IsGraphQLDosTelemetryEnabled(): boolean {
    const raw = process.env.GRAPHQL_DOS_TELEMETRY_ENABLED?.trim().toLowerCase();
    return raw === 'true' || raw === '1';
}

function defaultWarningLogger(metrics: GraphQLDosMetrics): void {
    LogStatus(JSON.stringify({
        ts: new Date().toISOString(),
        event: 'gql.dos.soft_limit_exceeded',
        operationName: metrics.OperationName,
        depth: metrics.Depth,
        aliasCount: metrics.AliasCount,
        complexity: metrics.Complexity,
        batchSize: metrics.BatchSize,
        payloadBytes: metrics.PayloadBytes,
        durationMs: metrics.DurationMs,
        exceededThresholds: metrics.ExceededThresholds,
    }));
}

function resolveTelemetryConfig(options?: GraphQLDosTelemetryOptions): ResolvedTelemetryConfig {
    return {
        Enabled: options?.Enabled ?? IsGraphQLDosTelemetryEnabled(),
        SoftDepthLimit: options?.SoftDepthLimit ?? parsePositiveIntEnv('GRAPHQL_DOS_SOFT_DEPTH_LIMIT', DEFAULT_DOS_SOFT_DEPTH_LIMIT),
        SoftAliasLimit: options?.SoftAliasLimit ?? parsePositiveIntEnv('GRAPHQL_DOS_SOFT_ALIAS_LIMIT', DEFAULT_DOS_SOFT_ALIAS_LIMIT),
        SoftComplexityLimit: options?.SoftComplexityLimit ?? parsePositiveIntEnv('GRAPHQL_DOS_SOFT_COMPLEXITY_LIMIT', DEFAULT_DOS_SOFT_COMPLEXITY_LIMIT),
        SoftBatchSizeLimit: options?.SoftBatchSizeLimit ?? parsePositiveIntEnv('GRAPHQL_DOS_SOFT_BATCH_SIZE_LIMIT', DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT),
        SoftPayloadBytesLimit: options?.SoftPayloadBytesLimit ?? parsePositiveIntEnv('GRAPHQL_DOS_SOFT_PAYLOAD_BYTES_LIMIT', DEFAULT_DOS_SOFT_PAYLOAD_BYTES_LIMIT),
        ExcludeIntrospection: options?.ExcludeIntrospection ?? true,
        DefaultFieldWeight: options?.DefaultFieldWeight ?? DEFAULT_DOS_FIELD_WEIGHT,
        FieldWeights: options?.FieldWeights ?? {},
        Tracker: options?.Tracker ?? new GraphQLDosTelemetryTracker(options?.WindowSize),
        OnWarning: options?.OnWarning ?? defaultWarningLogger,
    };
}

function findExceededThresholds(
    metrics: Omit<GraphQLDosMetrics, 'ExceededThresholds' | 'DurationMs'>,
    config: ResolvedTelemetryConfig
): string[] {
    const exceeded: string[] = [];
    if (metrics.Depth > config.SoftDepthLimit) exceeded.push(`depth>${config.SoftDepthLimit}`);
    if (metrics.AliasCount > config.SoftAliasLimit) exceeded.push(`aliases>${config.SoftAliasLimit}`);
    if (metrics.Complexity > config.SoftComplexityLimit) exceeded.push(`complexity>${config.SoftComplexityLimit}`);
    if (metrics.BatchSize > config.SoftBatchSizeLimit) exceeded.push(`batchSize>${config.SoftBatchSizeLimit}`);
    if (metrics.PayloadBytes > config.SoftPayloadBytesLimit) exceeded.push(`payloadBytes>${config.SoftPayloadBytesLimit}`);
    return exceeded;
}

/**
 * Creates a strictly warn-only Apollo Server plugin that observes GraphQL operation depth,
 * alias count, complexity, batch size, payload size, and rolling latency.
 *
 * GUARANTEE: This plugin NEVER throws, NEVER modifies responses, and NEVER blocks any request.
 */
export function CreateGraphQLDosTelemetryPlugin(
    options?: GraphQLDosTelemetryOptions
): ApolloServerPlugin<AppContext> {
    const config = resolveTelemetryConfig(options);

    return {
        async requestDidStart(requestCtx) {
            if (!config.Enabled) {
                return undefined;
            }
            const startedAt = Date.now();
            const operationName = requestCtx.request.operationName ?? 'anonymous';
            const payloadBytes = MeasurePayloadByteSize(requestCtx.request.query, requestCtx.request.variables);
            const rawBody: unknown = requestCtx.request.http?.body;
            const batchSize = MeasureRequestBatchSize(rawBody);

            let depth = 0;
            let aliasCount = 0;
            let complexity = 0;
            let didAttemptMeasure = false;
            let recorded = false;

            const measureDocument = (doc: DocumentNode | undefined): void => {
                if (!doc) return;
                didAttemptMeasure = true;
                depth = MeasureDocumentDepth(doc, { ExcludeIntrospection: config.ExcludeIntrospection });
                aliasCount = CountDocumentAliases(doc);
                complexity = EstimateDocumentComplexity(doc, config.FieldWeights, config.DefaultFieldWeight);
            };

            const finalize = (doc: DocumentNode | undefined, errors?: ReadonlyArray<unknown>): void => {
                if (recorded) return;
                recorded = true;
                try {
                    const hasValidationOrExecErrors = Boolean(errors && errors.length > 0);
                    if (doc && !didAttemptMeasure && !hasValidationOrExecErrors) {
                        measureDocument(doc);
                    }
                    const durationMs = Math.max(0, Date.now() - startedAt);
                    const base = { OperationName: operationName, Depth: depth, AliasCount: aliasCount, Complexity: complexity, BatchSize: batchSize, PayloadBytes: payloadBytes };
                    const exceededThresholds = findExceededThresholds(base, config);
                    const metrics: GraphQLDosMetrics = { ...base, DurationMs: durationMs, ExceededThresholds: exceededThresholds };
                    config.Tracker.Record(metrics);
                    if (exceededThresholds.length > 0) {
                        config.OnWarning(metrics);
                    }
                } catch {
                    // Telemetry must never interfere with GraphQL request execution.
                }
            };

            return {
                async didResolveOperation(rc) {
                    try {
                        measureDocument(rc.document);
                    } catch {
                        // Telemetry must never interfere with GraphQL request execution.
                    }
                },
                async willSendResponse(rc) {
                    finalize(rc.document, rc.errors);
                },
            };
        },
    };
}

/** Pre-Apollo HTTP batch telemetry recorded before Apollo rejects or splits array bodies. */
export interface GraphQLDosBatchMetrics {
    BatchSize: number;
    PayloadBytes: number;
    ExceededThresholds: string[];
}

/** Configuration options for {@link CreateGraphQLDosBatchMiddleware}. */
export interface GraphQLDosBatchMiddlewareOptions {
    Enabled?: boolean;
    SoftBatchSizeLimit?: number;
    Tracker?: GraphQLDosTelemetryTracker;
    OnWarning?: (metrics: GraphQLDosBatchMetrics) => void;
}

function defaultBatchWarningLogger(metrics: GraphQLDosBatchMetrics): void {
    LogStatus(JSON.stringify({
        ts: new Date().toISOString(),
        event: 'gql.dos.batch_soft_limit_exceeded',
        batchSize: metrics.BatchSize,
        payloadBytes: metrics.PayloadBytes,
        exceededThresholds: metrics.ExceededThresholds,
    }));
}

/**
 * Creates a strictly warn-only Express middleware that measures incoming GraphQL HTTP batch size
 * (`Array.isArray(req.body) ? req.body.length : 1`) before Apollo Server rejects or splits batched
 * array payloads.
 *
 * Note: MJServer currently leaves Apollo's `allowBatchedHttpRequests` at its default (`false`),
 * so batched arrays are rejected by Apollo with HTTP 400 before plugin hooks run. Register this
 * middleware after JSON body parsing and before `expressMiddleware(apolloServer, ...)` to observe
 * both rejected batch attempts and real batches if batching is ever enabled.
 *
 * GUARANTEE: This middleware NEVER throws, NEVER modifies responses, and NEVER blocks any request.
 */
export function CreateGraphQLDosBatchMiddleware(
    options?: GraphQLDosBatchMiddlewareOptions
): RequestHandler {
    const enabled = options?.Enabled ?? IsGraphQLDosTelemetryEnabled();
    const softBatchSizeLimit = options?.SoftBatchSizeLimit
        ?? parsePositiveIntEnv('GRAPHQL_DOS_SOFT_BATCH_SIZE_LIMIT', DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT);
    const onWarning = options?.OnWarning ?? defaultBatchWarningLogger;

    return (req, _res, next) => {
        if (!enabled) {
            next();
            return;
        }
        try {
            const batchSize = MeasureRequestBatchSize(req.body);
            if (batchSize > softBatchSizeLimit) {
                let payloadBytes = 0;
                try {
                    payloadBytes = req.body === undefined ? 0 : Buffer.byteLength(JSON.stringify(req.body), 'utf8');
                } catch {
                    // Unserializable bodies must never break warn-only middleware.
                }
                const metrics: GraphQLDosBatchMetrics = {
                    BatchSize: batchSize,
                    PayloadBytes: payloadBytes,
                    ExceededThresholds: [`batchSize>${softBatchSizeLimit}`],
                };
                options?.Tracker?.Record({
                    OperationName: 'http_batch',
                    Depth: 0,
                    AliasCount: 0,
                    Complexity: 0,
                    BatchSize: batchSize,
                    PayloadBytes: payloadBytes,
                    DurationMs: 0,
                    ExceededThresholds: metrics.ExceededThresholds,
                });
                onWarning(metrics);
            }
        } catch {
            // Telemetry must never interfere with GraphQL request execution.
        }
        next();
    };
}
