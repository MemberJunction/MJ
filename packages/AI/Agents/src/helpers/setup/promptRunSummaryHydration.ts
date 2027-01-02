/**
 * @fileoverview Batch-loads lightweight {@link PromptRunSummary} metrics (including the six token
 * rollup columns and `TotalCost`) for prompt-backed agent run steps reloaded from the database
 * (for example, during checkpoint resume), without fetching heavyweight `Messages`/`Result` blobs
 * or exposing partially loaded saveable `MJAIPromptRunEntity` instances.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
    PromptRunSummary,
} from '@memberjunction/ai-core-plus';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, UUIDSet } from '@memberjunction/global';

const PROMPT_RUN_SUMMARY_FIELDS: Array<Extract<keyof PromptRunSummary, string>> = [
    'ID',
    'TokensUsed',
    'TotalCost',
    'TokensUsedRollup',
    'TokensPromptRollup',
    'TokensCompletionRollup',
    'TokensCacheReadRollup',
    'TokensCacheWriteRollup',
    'TokensThinkingRollup',
];

function collectUnloadedPromptSteps(
    rootRun: MJAIAgentRunEntityExtended | null | undefined
): MJAIAgentRunStepEntityExtended[] {
    const collected: MJAIAgentRunStepEntityExtended[] = [];
    const visitedRuns = new UUIDSet();
    const visit = (run: MJAIAgentRunEntityExtended | null | undefined): void => {
        if (!run || (run.ID && visitedRuns.Has(run.ID))) {
            return;
        }
        if (run.ID) {
            visitedRuns.Add(run.ID);
        }
        for (const step of run.Steps ?? []) {
            const isPromptBacked =
                step.StepType === 'Prompt' || step.StepType === 'Compaction' || step.StepType === 'Decision';
            if (isPromptBacked && step.TargetLogID && !step.PromptRun && !step.PromptRunSummary) {
                collected.push(step);
            } else if (step.StepType === 'Sub-Agent' && step.SubAgentRun) {
                visit(step.SubAgentRun);
            }
        }
    };
    visit(rootRun);
    return collected;
}

/**
 * Populates `step.PromptRunSummary` in a single batched `ResultType: 'simple'` query for every
 * `Prompt`, `Compaction`, and `Decision` step in the run tree (including nested `SubAgentRun`
 * steps) that has a `TargetLogID` but no loaded `PromptRun` or `PromptRunSummary`.
 */
export async function HydratePromptRunSummaries(
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    runProvider: IMetadataProvider,
    contextUser: UserInfo | undefined
): Promise<void> {
    const stepsToHydrate = collectUnloadedPromptSteps(agentRun);
    if (stepsToHydrate.length === 0) {
        return;
    }
    const uniqueIds = new UUIDSet(stepsToHydrate.map((step) => step.TargetLogID!));
    const idList = [...uniqueIds].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const rv = RunView.FromMetadataProvider(runProvider);
    const result = await rv.RunView<PromptRunSummary>(
        {
            EntityName: 'MJ: AI Prompt Runs',
            ExtraFilter: `ID IN (${idList})`,
            Fields: PROMPT_RUN_SUMMARY_FIELDS,
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        contextUser
    );
    if (!result?.Success) {
        LogError(
            `Failed to load prompt run summaries while resuming agent run '${agentRun?.ID}': ${result?.ErrorMessage ?? 'unknown error'}`
        );
        return;
    }
    if (!result.Results?.length) {
        return;
    }
    const byId = IndexByUUID(result.Results);
    for (const step of stepsToHydrate) {
        const summary = step.TargetLogID ? byId.Get(step.TargetLogID) : undefined;
        if (summary) {
            step.PromptRunSummary = ToPromptRunSummary(summary);
        }
    }
}

/** Keep only the metrics a step needs. An action's system-written prompt log can contain sensitive messages. */
export function ToPromptRunSummary(summary: PromptRunSummary): PromptRunSummary {
    return {
        ID: summary.ID,
        TokensUsed: summary.TokensUsed ?? null,
        TotalCost: summary.TotalCost ?? null,
        TokensUsedRollup: summary.TokensUsedRollup ?? null,
        TokensPromptRollup: summary.TokensPromptRollup ?? null,
        TokensCompletionRollup: summary.TokensCompletionRollup ?? null,
        TokensCacheReadRollup: summary.TokensCacheReadRollup ?? null,
        TokensCacheWriteRollup: summary.TokensCacheWriteRollup ?? null,
        TokensThinkingRollup: summary.TokensThinkingRollup ?? null,
    };
}
