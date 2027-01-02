import { ActionPromptRun, type ActionResult } from '@memberjunction/actions-base';
import type { AgentAction, ExecuteAgentParams, MJAIAgentRunStepEntityExtended } from '@memberjunction/ai-core-plus';
import { LogError } from '@memberjunction/core';
import { IsValidUUID, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import type { AgentRunContext } from '../AgentRunContext';
import { ToPromptRunSummary } from '../setup/promptRunSummaryHydration';

/**
 * Keep the action log on its Actions step. Each directly executed prompt gets the same
 * ParentID / TargetLogID relationship used by the timeline, sub-agent views and usage facts.
 * Call once all parallel Actions steps have taken their step numbers.
 * A Prompt step also grants read access to its run. Never trust action params for this.
 */
export async function RecordActionPrompts(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    actions: readonly { result?: ActionResult; action: AgentAction; stepEntity: MJAIAgentRunStepEntityExtended }[]
): Promise<void> {
    const owner = ctx.AgentRun?.UserID;
    if (!owner || !UUIDsEqual(owner, params.contextUser?.ID) || !actions.some(a => a.result?.PromptRuns?.length)) {
        return;
    }
    const linked = new UUIDSet(ctx.AgentRun.Steps.filter(s => s.StepType === 'Prompt').map(s => s.TargetLogID));
    for (const { result, action, stepEntity } of actions) {
        if (!Array.isArray(result?.PromptRuns)) continue;
        for (const ref of result.PromptRuns) {
            if (!(ref instanceof ActionPromptRun) || typeof ref.ID !== 'string' || !IsValidUUID(ref.ID) || linked.Has(ref.ID) ||
                !UUIDsEqual(ref.ID, ref.Run.ID) || !UUIDsEqual(owner, ref.Run.UserID)) continue;
            try {
                const run = ref.Run;
                const step = await ctx.Hooks.CreateStepEntity({
                    stepType: 'Prompt',
                    stepName: `Prompt from ${action.name}`,
                    contextUser: params.contextUser,
                    parentId: stepEntity.ID,
                    targetId: run.PromptID,
                    targetLogId: run.ID,
                    completed: { success: run.Success, startedAt: run.RunAt, completedAt: run.CompletedAt ?? undefined },
                });
                linked.Add(run.ID);
                step.PromptRunSummary = ToPromptRunSummary(run);
                ctx.Hooks.RecordPromptUsageInTreeBudget(run, undefined, params);
            } catch (error) {
                // A logging failure after an action has executed must never cause its side effects to be retried.
                LogError(`Failed to link prompt run ${ref.ID} to action step ${stepEntity.ID}: ${error}`);
            }
        }
    }
}
