/**
 * IT128's teardown purges the PB7–PB12 run trees. Deleting a step loads the record its TargetLogID points
 * at, so a parent's Sub-Agent step deleted after its sub-agent run logged `Error in BaseEntity.Load(MJ: AI
 * Agent Runs, …)` once per sub-agent (PB8, PB9, PB11).
 */
import { describe, it, expect } from 'vitest';
import {
    PurgeBenchmarkRunTree,
    type BenchmarkPurgeEntity,
    type BenchmarkPurgeOps,
    type BenchmarkPurgeStep,
} from '../checks/benchmark-run-purge';

interface FakeRun {
    ParentRunID: string | null;
    Steps: BenchmarkPurgeStep[];
}

/** An in-memory run store whose step delete loads the step's target, as MJAIAgentRunStepEntityExtended does. */
function fakeStore(runs: Record<string, FakeRun>, promptRunIds: string[]) {
    const liveRuns = new Set(Object.keys(runs));
    const livePrompts = new Set(promptRunIds);
    const stepById = new Map<string, BenchmarkPurgeStep>();
    for (const r of Object.values(runs)) for (const s of r.Steps) stepById.set(s.ID, s);
    const liveSteps = new Set(stepById.keys());
    const loadErrors: string[] = [];
    const fkErrors: string[] = [];

    const ops: BenchmarkPurgeOps = {
        ReadSteps: async (runId) => runs[runId].Steps.filter((s) => liveSteps.has(s.ID)),
        ReadExistingPromptRunIds: async (ids) => ids.filter((id) => livePrompts.has(id)),
        Delete: async (entity: BenchmarkPurgeEntity, id: string) => {
            if (entity === 'MJ: AI Agent Run Steps') {
                const step = stepById.get(id)!;
                if (step.StepType === 'Sub-Agent' && step.TargetLogID && !liveRuns.has(step.TargetLogID)) {
                    loadErrors.push(step.TargetLogID);
                }
                liveSteps.delete(id);
            } else if (entity === 'MJ: AI Prompt Runs') {
                livePrompts.delete(id);
            } else {
                const children = Object.entries(runs).filter(([cid, r]) => r.ParentRunID === id && liveRuns.has(cid));
                if (children.length > 0) fkErrors.push(id);
                liveRuns.delete(id);
            }
        },
    };
    return { ops, liveRuns, livePrompts, liveSteps, loadErrors, fkErrors };
}

describe('PurgeBenchmarkRunTree', () => {
    const runs: Record<string, FakeRun> = {
        ROOT: {
            ParentRunID: null,
            Steps: [
                { ID: 'r3', StepType: 'Prompt', TargetLogID: 'P2' },
                { ID: 'r2', StepType: 'Sub-Agent', TargetLogID: 'CHILD' },
                { ID: 'r1', StepType: 'Prompt', TargetLogID: 'P1' },
            ],
        },
        CHILD: {
            ParentRunID: 'ROOT',
            Steps: [{ ID: 'c1', StepType: 'Prompt', TargetLogID: 'P3' }],
        },
    };

    it('deletes a Sub-Agent step while the sub-agent run it loads still exists', async () => {
        const store = fakeStore(runs, ['P1', 'P2', 'P3']);
        await PurgeBenchmarkRunTree('ROOT', store.ops);
        expect(store.loadErrors).toEqual([]);
    });

    it('removes every run, step and prompt run, children before parents', async () => {
        const store = fakeStore(runs, ['P1', 'P2', 'P3']);
        await PurgeBenchmarkRunTree('ROOT', store.ops);
        expect(store.fkErrors).toEqual([]);
        expect([...store.liveRuns, ...store.liveSteps, ...store.livePrompts]).toEqual([]);
    });
});
