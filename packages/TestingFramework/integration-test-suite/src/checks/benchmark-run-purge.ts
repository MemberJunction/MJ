/**
 * Deletes an agent run tree the performance benchmark created: every run's steps, the prompt runs its
 * steps point at, its sub-agent runs, then the run itself.
 *
 * Order matters. Loading an `MJ: AI Agent Run Steps` row (which a delete does) also loads the record its
 * `TargetLogID` points at, so a parent's Sub-Agent step must be deleted while its sub-agent run still
 * exists; deleting the sub-agent run first made every such step log `Error in BaseEntity.Load(MJ: AI Agent
 * Runs, …)`. A sub-agent run's `ParentRunID` still requires it to go before its parent run.
 */

/** The step columns the purge reads. */
export interface BenchmarkPurgeStep {
    ID: string;
    StepType: string;
    TargetLogID: string | null;
}

/** Entities the purge deletes from. */
export type BenchmarkPurgeEntity = 'MJ: AI Agent Run Steps' | 'MJ: AI Prompt Runs' | 'MJ: AI Agent Runs';

/** The reads and deletes the purge needs, so the order can be tested without a database. */
export interface BenchmarkPurgeOps {
    /** A run's steps, newest first. */
    ReadSteps(runId: string): Promise<BenchmarkPurgeStep[]>;
    /** Which of these prompt run IDs still exist. */
    ReadExistingPromptRunIds(promptRunIds: string[]): Promise<string[]>;
    Delete(entity: BenchmarkPurgeEntity, id: string): Promise<void>;
}

const PROMPT_BEARING_STEP_TYPES = new Set(['Prompt', 'Compaction', 'Tool']);

/** Purges the run tree rooted at `runId`; `visited` (upper-cased IDs) keeps a run from being purged twice. */
export async function PurgeBenchmarkRunTree(runId: string, ops: BenchmarkPurgeOps, visited: Set<string> = new Set<string>()): Promise<void> {
    const norm = runId.toUpperCase();
    if (visited.has(norm)) {
        return;
    }
    visited.add(norm);

    const steps = await ops.ReadSteps(runId);
    const subAgentRunIds = steps.filter((s) => s.StepType === 'Sub-Agent' && s.TargetLogID).map((s) => s.TargetLogID!);
    const promptRunIds = steps.filter((s) => PROMPT_BEARING_STEP_TYPES.has(s.StepType) && s.TargetLogID).map((s) => s.TargetLogID!);

    for (const s of steps) {
        await ops.Delete('MJ: AI Agent Run Steps', s.ID);
    }
    for (const childRunId of subAgentRunIds) {
        await PurgeBenchmarkRunTree(childRunId, ops, visited);
    }
    if (promptRunIds.length > 0) {
        for (const id of await ops.ReadExistingPromptRunIds(promptRunIds)) {
            await ops.Delete('MJ: AI Prompt Runs', id);
        }
    }
    await ops.Delete('MJ: AI Agent Runs', runId);
}
