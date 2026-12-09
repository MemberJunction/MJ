/**
 * @fileoverview Shared pure helpers for folding `ForEach` / `While` `outputMapping` rules across
 * `scratchpad.*` structured working data and payload objects in index-ordered execution.
 *
 * @module @memberjunction/ai-agents
 */

import {
    type BaseAgentNextStep,
    type ScratchpadOutputMappingEntry,
    SplitLoopOutputMappingByTarget,
} from '@memberjunction/ai-core-plus';
import type { LoopIterationError } from './AgentStepDispatcher';

/** Snapshot/restore hooks used to fold `scratchpad.*` writes atomically per loop iteration. */
export interface ForEachScratchpadFoldHooks {
    ApplyEntries: (output: Record<string, unknown>, entries: ScratchpadOutputMappingEntry[]) => void;
    SnapshotData?: () => Record<string, unknown>;
    RestoreData?: (data: Record<string, unknown>) => void;
}

interface SequentialForEachIterationEntry {
    index: number;
    result?: BaseAgentNextStep;
    error?: LoopIterationError;
    payload?: unknown;
    appliedFolds?: Array<{ output: Record<string, unknown>; mapping: string }>;
}

/**
 * Routes a single `outputMapping` string between `scratchpad.*` entries (applied when
 * `applyScratchpadEntries` is provided) and remaining payload targets (applied via `applyFold`).
 */
export function FoldLoopOutputMapping(
    basePayload: unknown,
    output: Record<string, unknown>,
    mapping: string,
    applyFold: (base: unknown, out: Record<string, unknown>, mapJson: string) => Record<string, unknown>,
    applyScratchpadEntries?: (out: Record<string, unknown>, entries: ScratchpadOutputMappingEntry[]) => void,
): unknown {
    const split = SplitLoopOutputMappingByTarget(mapping);
    if (split.Errors.length > 0 && !mapping.trim().startsWith('{')) {
        return applyFold(basePayload, output, mapping);
    }
    if (split.ScratchpadEntries.length > 0 && applyScratchpadEntries) {
        applyScratchpadEntries(output, split.ScratchpadEntries);
    }
    return split.PayloadMappingJSON ? applyFold(basePayload, output, split.PayloadMappingJSON) : basePayload;
}

/**
 * Folds index-sorted `ForEach` iteration results sequentially into `finalPayload` and
 * `scratchpadHooks`, breaking cleanly on the first error when `!continueOnError` before
 * applying any subsequent iteration's scratchpad or payload writes, and rolling back partial
 * scratchpad writes if a single iteration throws during mapping.
 */
export function FoldForEachResultsSequentially(
    sortedResults: readonly SequentialForEachIterationEntry[],
    initialPayload: unknown,
    continueOnError: boolean,
    applyFold: (base: unknown, out: Record<string, unknown>, mapJson: string) => Record<string, unknown>,
    scratchpadHooks?: ForEachScratchpadFoldHooks,
): { results: BaseAgentNextStep[]; errors: LoopIterationError[]; finalPayload: unknown } {
    let currentPayload = initialPayload;
    const results: BaseAgentNextStep[] = [];
    const errors: LoopIterationError[] = [];

    for (const { index, result, error, payload, appliedFolds } of sortedResults) {
        if (error) {
            errors.push(error);
            if (!continueOnError) break;
            continue;
        }
        if (!result) continue;

        if (appliedFolds && appliedFolds.length > 0) {
            const snapshot = scratchpadHooks?.SnapshotData?.();
            let iterPayload = currentPayload;
            let foldError: string | null = null;
            try {
                for (const fold of appliedFolds) {
                    iterPayload = FoldLoopOutputMapping(
                        iterPayload,
                        fold.output,
                        fold.mapping,
                        applyFold,
                        scratchpadHooks?.ApplyEntries,
                    );
                }
            } catch (err) {
                if (snapshot !== undefined) scratchpadHooks?.RestoreData?.(snapshot);
                foldError = err instanceof Error ? err.message : String(err);
            }
            if (foldError) {
                errors.push({ index, message: foldError });
                if (!continueOnError) break;
                continue;
            }
            results.push(result);
            currentPayload = iterPayload;
        } else {
            results.push(result);
            if (!Array.isArray(appliedFolds) && payload !== undefined && payload !== initialPayload) {
                currentPayload = payload;
            }
        }
    }

    return { results, errors, finalPayload: currentPayload };
}
