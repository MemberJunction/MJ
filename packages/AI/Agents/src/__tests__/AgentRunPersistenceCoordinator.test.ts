import { describe, it, expect, vi, afterEach } from 'vitest';
import type { EntitySaveOptions } from '@memberjunction/core';
import type { MJAIAgentRunEntityExtended, MJAIAgentRunStepEntityExtended } from '@memberjunction/ai-core-plus';
import {
    ActiveAgentRunTreeRegistry,
    AgentRunPersistenceCoordinator,
} from '../AgentRunPersistenceCoordinator';
import { AgentTreeBudgetTracker } from '../AgentTreeBudgetTracker';

interface FakeAgentRun {
    ID: string;
    ParentRunID: string | null;
    Status: string;
    IsSaved: boolean;
    TotalTokensUsed: number;
    TotalPromptTokensUsed: number;
    TotalCompletionTokensUsed: number;
    TotalCacheReadTokensUsed: number;
    TotalCacheWriteTokensUsed: number;
    TotalCost: number;
    LatestResult: { CompleteMessage: string };
    Save: ReturnType<typeof vi.fn>;
}

function createFakeRun(
    id: string,
    opts?: {
        parentRunId?: string | null;
        insertGate?: Promise<void>;
        onSave?: (phase: 'insert' | 'update', run: FakeAgentRun, saveOptions?: EntitySaveOptions) => void;
        revertStatusOnInsert?: boolean;
        delayMs?: number;
        failSave?: boolean;
    },
): FakeAgentRun {
    let callCount = 0;
    const run: FakeAgentRun = {
        ID: id,
        ParentRunID: opts?.parentRunId ?? null,
        Status: 'Running',
        IsSaved: false,
        TotalTokensUsed: 0,
        TotalPromptTokensUsed: 0,
        TotalCompletionTokensUsed: 0,
        TotalCacheReadTokensUsed: 0,
        TotalCacheWriteTokensUsed: 0,
        TotalCost: 0,
        LatestResult: { CompleteMessage: 'simulated save error' },
        Save: vi.fn(async (saveOptions?: EntitySaveOptions) => {
            callCount++;
            const phase: 'insert' | 'update' = saveOptions?.IgnoreDirtyState ? 'update' : 'insert';
            if (phase === 'insert' && opts?.insertGate) {
                await opts.insertGate;
            }
            if (opts?.delayMs && opts.delayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
            }
            if (phase === 'insert' && opts?.revertStatusOnInsert) {
                // Simulates BaseEntity.finalizeSave reloading the inserted 'Running' state
                run.Status = 'Running';
            }
            opts?.onSave?.(phase, run, saveOptions);
            if (opts?.failSave && callCount === 1) {
                return false;
            }
            run.IsSaved = true;
            return true;
        }),
    };
    return run;
}

describe('AgentRunPersistenceCoordinator', () => {
    const coordinatorsToDispose: AgentRunPersistenceCoordinator[] = [];

    afterEach(() => {
        for (const c of coordinatorsToDispose.splice(0)) {
            c.Dispose();
        }
    });

    it('chains child AIAgentRun INSERT after an in-flight parent INSERT (FK_AIAgentRun_ParentRunID)', async () => {
        const events: string[] = [];
        let releaseParentInsert!: () => void;
        const parentInsertGate = new Promise<void>((resolve) => {
            releaseParentInsert = resolve;
        });

        const rootId = '11111111-1111-1111-1111-111111111111';
        const childId = '22222222-2222-2222-2222-222222222222';

        const parentRun = createFakeRun(rootId, {
            insertGate: parentInsertGate,
            onSave: (phase) => events.push(`parent:${phase}`),
        });
        const childRun = createFakeRun(childId, {
            parentRunId: rootId,
            onSave: (phase) => events.push(`child:${phase}`),
        });

        const rootAcquired = AgentRunPersistenceCoordinator.AcquireForRun();
        coordinatorsToDispose.push(rootAcquired.Coordinator);
        expect(rootAcquired.IsOwner).toBe(true);

        rootAcquired.Coordinator.QueueRunInsert(parentRun as unknown as MJAIAgentRunEntityExtended);

        // Action-started child joins the exact same coordinator by parentRun.ID (even case-variant)
        const childAcquired = AgentRunPersistenceCoordinator.AcquireForRun(rootId.toUpperCase());
        expect(childAcquired.IsOwner).toBe(false);
        expect(childAcquired.Coordinator).toBe(rootAcquired.Coordinator);

        childAcquired.Coordinator.QueueRunInsert(childRun as unknown as MJAIAgentRunEntityExtended, {
            parentRunId: rootId.toUpperCase(),
        });

        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(events).toEqual([]); // Child INSERT cannot fire until parent INSERT lands

        releaseParentInsert();
        const flushResult = await rootAcquired.Coordinator.FlushAll();

        expect(flushResult.RunFailures).toBe(0);
        expect(events).toEqual(['parent:insert', 'child:insert']);
    });

    it('re-applies finalized fields inside QueueRunUpdate after an in-flight INSERT reload (prevents stuck-at-Running)', async () => {
        let releaseInsert!: () => void;
        const insertGate = new Promise<void>((resolve) => {
            releaseInsert = resolve;
        });
        const persistedStatuses: string[] = [];

        const run = createFakeRun('33333333-3333-3333-3333-333333333333', {
            insertGate,
            revertStatusOnInsert: true,
            onSave: (_phase, r) => persistedStatuses.push(r.Status),
        });

        const { Coordinator } = AgentRunPersistenceCoordinator.AcquireForRun();
        coordinatorsToDispose.push(Coordinator);

        Coordinator.QueueRunInsert(run as unknown as MJAIAgentRunEntityExtended);
        // Mutate synchronously in memory while INSERT is still in flight
        run.Status = 'Completed';
        Coordinator.QueueRunUpdate(run as unknown as MJAIAgentRunEntityExtended, (target) => {
            target.Status = 'Completed';
        });

        releaseInsert();
        const flushResult = await Coordinator.FlushAll();

        expect(flushResult.RunFailures).toBe(0);
        expect(persistedStatuses).toEqual(['Running', 'Completed']);
        expect(run.Status).toBe('Completed');
    });

    it('drains root run, child runs, step flushers, and prompt flushers concurrently in FlushAll()', async () => {
        const { Coordinator } = AgentRunPersistenceCoordinator.AcquireForRun();
        coordinatorsToDispose.push(Coordinator);

        const delayMs = 40;
        const rootRun = createFakeRun('44444444-4444-4444-4444-444444444444', { delayMs });
        const childRun = createFakeRun('55555555-5555-5555-5555-555555555555', { delayMs });

        Coordinator.RegisterActiveRun(rootRun as unknown as MJAIAgentRunEntityExtended);
        Coordinator.RegisterActiveRun(childRun as unknown as MJAIAgentRunEntityExtended);

        let stepFlushed = false;
        let promptFlushed = false;

        Coordinator.QueueRunUpdate(rootRun as unknown as MJAIAgentRunEntityExtended, (r) => {
            r.Status = 'Completed';
        });
        Coordinator.QueueRunUpdate(childRun as unknown as MJAIAgentRunEntityExtended, (r) => {
            r.Status = 'Completed';
        });
        Coordinator.RegisterStepFlusher(async () => {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            stepFlushed = true;
            return { failures: 0, rejections: 0 };
        });
        Coordinator.RegisterPromptFlusher(async () => {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            promptFlushed = true;
        });

        const t0 = Date.now();
        const result = await Coordinator.FlushAll();
        const elapsed = Date.now() - t0;

        expect(result.RunFailures).toBe(0);
        expect(result.StepFailures).toBe(0);
        expect(stepFlushed).toBe(true);
        expect(promptFlushed).toBe(true);
        // 4 operations of 40ms each run in parallel => far less than 160ms serial
        expect(elapsed).toBeLessThan(120);
    });

    it('rolls up action-started ParentRunID child totals in CalculateRunTokenStats without double-counting Sub-Agent steps', () => {
        const { Coordinator } = AgentRunPersistenceCoordinator.AcquireForRun();
        coordinatorsToDispose.push(Coordinator);

        const parentId = '66666666-6666-6666-6666-666666666666';
        const subAgentRunId = '77777777-7777-7777-7777-777777777777';
        const actionChild1Id = '88888888-8888-8888-8888-888888888888';
        const actionChild2Id = '99999999-9999-9999-9999-999999999999';

        // Sub-Agent child reported both on Sub-Agent step AND via coordinator (must be counted ONCE)
        Coordinator.RecordChildRunTotals(parentId, subAgentRunId.toUpperCase(), {
            TotalTokens: 500,
            PromptTokens: 400,
            CompletionTokens: 100,
            CacheReadTokens: 50,
            CacheWriteTokens: 10,
            TotalCost: 0.005,
        });
        // Action-started children NOT present in any Sub-Agent step (must be added!)
        Coordinator.RecordChildRunTotals(parentId, actionChild1Id, {
            TotalTokens: 300,
            PromptTokens: 250,
            CompletionTokens: 50,
            CacheReadTokens: 20,
            CacheWriteTokens: 0,
            TotalCost: 0.003,
        });
        Coordinator.RecordChildRunTotals(parentId, actionChild2Id, {
            TotalTokens: 200,
            PromptTokens: 150,
            CompletionTokens: 50,
            CacheReadTokens: 0,
            CacheWriteTokens: 5,
            TotalCost: 0.002,
        });

        const parentRun = {
            ID: parentId,
            Steps: [
                {
                    StepType: 'Prompt',
                    PromptRun: {
                        TokensUsedRollup: 1000,
                        TokensPromptRollup: 800,
                        TokensCompletionRollup: 200,
                        TokensCacheReadRollup: 100,
                        TokensCacheWriteRollup: 0,
                        TotalCost: 0.01,
                    },
                },
                {
                    StepType: 'Sub-Agent',
                    TargetLogID: subAgentRunId.toLowerCase(),
                    SubAgentRun: {
                        ID: subAgentRunId.toLowerCase(),
                        TotalTokensUsed: 500,
                        TotalPromptTokensUsed: 400,
                        TotalCompletionTokensUsed: 100,
                        TotalCacheReadTokensUsed: 50,
                        TotalCacheWriteTokensUsed: 10,
                        TotalCost: 0.005,
                    },
                },
            ] as unknown as MJAIAgentRunStepEntityExtended[],
        } as unknown as MJAIAgentRunEntityExtended;

        const tracker = new AgentTreeBudgetTracker();
        const stats = tracker.CalculateRunTokenStats(parentRun, Coordinator.GetChildRunTotals(parentId));

        // 1000 (prompt) + 500 (sub-agent, counted once) + 300 (action child 1) + 200 (action child 2) = 2000
        expect(stats.TotalTokens).toBe(2000);
        expect(stats.PromptTokens).toBe(1600);
        expect(stats.CompletionTokens).toBe(400);
        expect(stats.CacheReadTokens).toBe(170);
        expect(stats.CacheWriteTokens).toBe(15);
        expect(stats.TotalCost).toBeCloseTo(0.02, 6);
    });

    it('unregisters all owned run IDs from ActiveAgentRunTreeRegistry on Dispose()', () => {
        const rootId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        const childId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

        const { Coordinator } = AgentRunPersistenceCoordinator.AcquireForRun();
        Coordinator.RegisterActiveRun(createFakeRun(rootId) as unknown as MJAIAgentRunEntityExtended);
        Coordinator.RegisterActiveRun(createFakeRun(childId) as unknown as MJAIAgentRunEntityExtended);

        expect(ActiveAgentRunTreeRegistry.Instance.Find(rootId)).toBe(Coordinator);
        expect(ActiveAgentRunTreeRegistry.Instance.Find(childId)).toBe(Coordinator);

        Coordinator.Dispose();

        expect(ActiveAgentRunTreeRegistry.Instance.Find(rootId)).toBeUndefined();
        expect(ActiveAgentRunTreeRegistry.Instance.Find(childId)).toBeUndefined();
    });
});
