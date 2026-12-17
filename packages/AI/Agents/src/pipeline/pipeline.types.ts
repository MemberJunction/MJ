/**
 * @fileoverview Core contract for Agent Pipelines — a server-side dataflow the agent authors and
 * the server runs, so intermediate values never enter the LLM context window.
 *
 * The pipe carries a {@link PipeValue} (a JSON value), PowerShell-style, NOT a string: stages bind
 * to object properties instead of re-parsing text. Capabilities (Actions / artifact tools) are
 * effectful async stages behind {@link PipelineInvocable}; pure operators (where/select/sort/…) are
 * synchronous value→value functions; `map`/`let` are control constructs handled by the executor.
 *
 * @module @memberjunction/ai-agents
 */

import type { ActiveRunTaint } from '../ArtifactToolManager';

/** A JSON value — the medium that flows between pipeline stages. */
export type PipeValue = null | boolean | number | string | PipeValue[] | { [key: string]: PipeValue };

/** Which substrate produced a step. DB persistence collapses operator/map/let to 'Transform'. */
export type PipelineProviderKind = 'Action' | 'ArtifactTool' | 'Transform';

/** Pointer from a step back to its underlying log (polymorphic by substrate). */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PipelineStepLogRef {
    providerKind: PipelineProviderKind;
    /** ActionExecutionLog row ID for Action steps; undefined otherwise. */
    actionExecutionLogId?: string;
    /** Truncated text preview of the step's output, for steps with no DB log. */
    preview?: string;
}

/** Result of invoking a single capability stage. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PipelineStepResult {
    output: PipeValue;
    success: boolean;
    error?: string;
    logRef: PipelineStepLogRef;
}

/**
 * A capability stage — an Action or artifact tool. Effectful + async. The executor resolves
 * templating and `pipeInto` into `params` before calling `invoke`; the raw upstream `input` is
 * passed too for providers that want it.
 */
export interface PipelineInvocable {
    readonly toolName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    readonly providerKind: PipelineProviderKind;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Whether this can be a pipeline's first stage (produces data without upstream). */
    readonly isSource: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    invoke(input: PipeValue, params: Record<string, unknown>): Promise<PipelineStepResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/** A pure operator — value in, value out. May throw (executor catches and reports the stage). */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PipelineOperator {
    readonly name: string;
    readonly description: string;
    /** JSON-schema-ish arg description for the tool docs. */
    readonly argsHint: string;
    apply(input: PipeValue, args: unknown): PipeValue;
}

/**
 * Declarative deterministic semantic graph expansion stage (`graphExpand`) in `PipelineExecutor`.
 * Resolves seeds and expands a bounded subgraph via `IGraphExpansionService` with zero LLM calls.
 */
export interface GraphExpandPipelineStage {
    readonly stageType?: 'graphExpand'; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    readonly id?: string; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    /** Named graphs to traverse, e.g. ['MJ Canon'] or ['Member Network'] */
    readonly graphNames: readonly string[]; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    /** JSONPath or template expression extracting seed text or { EntityName, RecordID } pairs from payload/input */
    readonly seedSource: string; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    readonly maxDepth?: 1 | 2 | 3 | 4; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    readonly maxNodes?: number; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    readonly edgeTypeFilter?: readonly string[]; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    /** Target payload key or context variable where the formatted subgraph is written */
    readonly outputKey: string; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
    /**
     * Optional per-stage opt-out (`false`) disabling `CanonContextResolver` for this `graphExpand`
     * stage (Wave 4, Slice 4.3 / Findings 485 & 504). May only turn the resolver OFF; `true` or
     * `undefined` defers to the single host setting `canon.contextResolver.enabled` (default `false`).
     */
    readonly useCanonContextResolver?: boolean; // case-violation-ok-legacy-back-compat: matches PR #6180 WS-4.2 pipeline stage contract
}

/**
 * One stage of a pipeline, exactly one verb key + its args, e.g. `{ "where": "Balance > 0" }`,
 * `{ "tool": "Run View", "with": {...}, "pipeInto": "Body" }`, `{ "map": { "as": "row", "do": [...] } }`,
 * or `{ "graphExpand": { ... } }` / `GraphExpandPipelineStage`.
 */
export interface PipelineStage {
    [verb: string]: unknown;
}

/** Per-stage record emitted by the executor; persisted in the pipeline `Tool` run-step's `OutputData`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PipelineStepRecord {
    index: number;
    toolName: string;
    providerKind: PipelineProviderKind;
    inputSize: number;
    outputSize: number;
    durationMs: number;
    success: boolean;
    error?: string;
    logRef: PipelineStepLogRef;
    /** Non-fatal hint surfaced to the agent (e.g. a stage that filtered a non-empty array to empty). */
    diagnostic?: string;
}

/** Outcome of executing a whole pipeline. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PipelineExecutionResult {
    success: boolean;
    /** The final stage's value — the ONLY thing returned to the LLM. Null when the pipeline failed. */
    finalOutput: PipeValue | null;
    steps: PipelineStepRecord[];
    /** Agent-facing error message when the pipeline failed (never includes a piped value). */
    error?: string;
    /** 0-based index of the failing top-level stage; `steps[failedStepIndex]` is its record. */
    failedStepIndex?: number;
    /** Sum of intermediate output byte sizes that never reached the LLM. */
    contextBytesSaved: number;
    /** Self-correction hint when the pipeline succeeded but a stage zeroed out a non-empty array. */
    diagnostic?: string;
    /** Highest-severity external-data taint observed across invoked capability stages during this pipeline run. */
    Taint?: ActiveRunTaint;
}
