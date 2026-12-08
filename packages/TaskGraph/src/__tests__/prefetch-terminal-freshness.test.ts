/**
 * A rollup pass makes its terminal decisions on fresh rows, never on the chunk's bulk read.
 *
 * The bulk prefetch reads a chunk of graphs together, so a graph's rows are as old as the processing
 * of every graph ahead of it. Blocking a step (a full-row save) and settling the parent are final; on
 * a stale snapshot they would decide a step another instance has since retried or re-opened. So when
 * the bulk-read snapshot points at either decision, the graph is re-read on its own first, and the
 * decision follows the fresh rows. A graph with no terminal decision in sight keeps the bulk read.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJTaskDependencyEntity, MJTaskEntity } from '@memberjunction/core-entities';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';
import { BuildTaskGraphParentInputPayload } from '../TaskGraphService';

const TEST_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'Tester', IsActive: true } as UserInfo;
const WORKFLOW_TYPE_ID = '11111111-1111-4111-8111-111111111111';
const STALE_GRAPH = 'AAAAAAAA-0000-4000-8000-000000000001';
const QUIET_GRAPH = 'AAAAAAAA-0000-4000-8000-000000000002';

type MutableTask = MJTaskEntity & { Save: ReturnType<typeof vi.fn> };

function parentRow(id: string): MutableTask {
    const bag = BuildTaskGraphParentInputPayload({
        continuation: 'none', reinvokeDepth: 0, failureSemantics: 'block', submittedByAgentRunID: null, submittedByUserID: TEST_USER.ID,
    });
    return {
        ID: id, TypeID: WORKFLOW_TYPE_ID, ParentID: null, Name: `Workflow ${id}`, Status: 'In Progress', PercentComplete: 0,
        StartedAt: new Date(), CompletedAt: null, UserID: TEST_USER.ID, AgentID: null, AgentRunID: null,
        ConversationDetailID: null, InputPayload: JSON.stringify(bag), Save: vi.fn().mockResolvedValue(true),
    } as unknown as MutableTask;
}

function step(id: string, parentID: string, status: MJTaskEntity['Status']): MutableTask {
    return {
        ID: id, ParentID: parentID, Name: id, Status: status, StepType: 'Action', ActionID: 'act-1', AgentID: null, PromptID: null,
        UserID: null, ClaimedBy: null, ClaimExpiresAt: null, StartedAt: null, CompletedAt: null, PercentComplete: 0,
        ErrorMessage: null, InputPayload: '{}', OutputPayload: null, Configuration: null, ConfigurationObject: null,
        Save: vi.fn().mockResolvedValue(true),
    } as unknown as MutableTask;
}

function edge(taskID: string, dependsOn: string): MJTaskDependencyEntity {
    return {
        ID: `${taskID}-after-${dependsOn}`, TaskID: taskID, DependsOnTaskID: dependsOn, DependencyType: 'Prerequisite',
        Condition: null, ExclusiveGroup: null, Priority: 0, Sequence: 0,
    } as unknown as MJTaskDependencyEntity;
}

interface Scenario {
    /** What the chunk's bulk read returns for the stale graph. */
    StaleSnapshot: MutableTask[];
    /** What the stale graph's own read returns now. */
    FreshRows: MutableTask[];
    Edges: MJTaskDependencyEntity[];
}

async function runPass(scenario: Scenario) {
    const quietStep = step('q-1', QUIET_GRAPH, 'Pending');
    const parents = new Map([[STALE_GRAPH, parentRow(STALE_GRAPH)], [QUIET_GRAPH, parentRow(QUIET_GRAPH)]]);
    const perGraphReads: string[] = [];
    const parentLoads: string[] = [];

    const rv = {
        RunViews: vi.fn(async (items: RunViewParams[]) => {
            if (items[0]?.ExtraFilter?.startsWith('ParentID IN (')) {
                return [
                    { Success: true, Results: [...scenario.StaleSnapshot, quietStep] },
                    { Success: true, Results: [...parents.values()] },
                ];
            }
            return items.map(() => ({ Success: true, Results: [] }));
        }),
        RunView: vi.fn(async (q: RunViewParams) => {
            const filter = q.ExtraFilter ?? '';
            if (q.EntityName === 'MJ: Task Dependencies') return { Success: true, Results: scenario.Edges };
            if (q.EntityName === 'MJ: Tasks' && filter === `ParentID='${STALE_GRAPH}'`) {
                perGraphReads.push(STALE_GRAPH);
                return { Success: true, Results: scenario.FreshRows };
            }
            if (q.EntityName === 'MJ: Tasks' && filter === `ParentID='${QUIET_GRAPH}'`) {
                perGraphReads.push(QUIET_GRAPH);
                return { Success: true, Results: [quietStep] };
            }
            return { Success: true, Results: [] };
        }),
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rv as unknown as RunView);

    const provider = {
        GetEntityObject: vi.fn(async () => {
            const holder: Record<string, unknown> = {
                Load: async (id: string) => {
                    parentLoads.push(id);
                    const found = parents.get(id);
                    if (!found) return false;
                    Object.assign(holder, found);
                    return true;
                },
            };
            return holder;
        }),
    } as unknown as IMetadataProvider;

    const dispatcher = new TaskGraphDispatcher(
        { CreateProvider: async () => provider },
        { RunAgentForTask: vi.fn() },
        TEST_USER,
        { InstanceID: 'freshness-test' },
    );
    const internals = dispatcher as unknown as {
        cachedWorkflowTaskTypeID: string;
        saveWithRuntimeAuthority: (entity: MJTaskEntity) => Promise<boolean>;
        propagateAndRollup(provider: IMetadataProvider, graphIDs: readonly string[]): Promise<unknown>;
        claims: Record<string, ReturnType<typeof vi.fn>>;
    };
    internals.cachedWorkflowTaskTypeID = WORKFLOW_TYPE_ID;
    const blockedSaves: Array<{ ID: string; Status: string }> = [];
    internals.saveWithRuntimeAuthority = vi.fn(async (entity: MJTaskEntity) => {
        blockedSaves.push({ ID: entity.ID, Status: entity.Status });
        return true;
    });
    internals.claims.TrySettleParent = vi.fn().mockResolvedValue(true);
    internals.claims.TryUpdateParentProgress = vi.fn().mockResolvedValue(true);
    internals.claims.TryStampParentStart = vi.fn().mockResolvedValue(true);
    internals.claims.TrySkipPending = vi.fn().mockResolvedValue(true);

    await internals.propagateAndRollup(provider, [STALE_GRAPH, QUIET_GRAPH]);
    return { perGraphReads, parentLoads, blockedSaves, settle: internals.claims.TrySettleParent };
}

describe('TaskGraphDispatcher rollup on a bulk-read snapshot', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('does not settle a graph whose snapshot looked finished when a fresh read shows a step re-opened', async () => {
        const result = await runPass({
            StaleSnapshot: [step('s-1', STALE_GRAPH, 'Complete'), step('s-2', STALE_GRAPH, 'Complete')],
            FreshRows: [step('s-1', STALE_GRAPH, 'Complete'), step('s-2', STALE_GRAPH, 'Pending')],
            Edges: [edge('s-2', 's-1')],
        });

        expect(result.perGraphReads).toEqual([STALE_GRAPH]);
        expect(result.parentLoads).toContain(STALE_GRAPH);
        expect(result.settle).not.toHaveBeenCalled();
    });

    it('still settles when the fresh read agrees with the snapshot', async () => {
        const result = await runPass({
            StaleSnapshot: [step('s-1', STALE_GRAPH, 'Complete')],
            FreshRows: [step('s-1', STALE_GRAPH, 'Complete')],
            Edges: [],
        });

        expect(result.perGraphReads).toEqual([STALE_GRAPH]);
        expect(result.settle).toHaveBeenCalledWith(expect.anything(), STALE_GRAPH, 'Complete', 100, TEST_USER);
    });

    it('does not block a step from a snapshot whose failed prerequisite has since been retried', async () => {
        const result = await runPass({
            StaleSnapshot: [step('s-1', STALE_GRAPH, 'Failed'), step('s-2', STALE_GRAPH, 'Pending')],
            FreshRows: [step('s-1', STALE_GRAPH, 'In Progress'), step('s-2', STALE_GRAPH, 'Pending')],
            Edges: [edge('s-2', 's-1')],
        });

        expect(result.perGraphReads).toEqual([STALE_GRAPH]);
        expect(result.blockedSaves.filter((w) => w.Status === 'Blocked')).toEqual([]);
        expect(result.settle).not.toHaveBeenCalled();
    });

    it('blocks from the fresh rows when they still call for it', async () => {
        const result = await runPass({
            StaleSnapshot: [step('s-1', STALE_GRAPH, 'Failed'), step('s-2', STALE_GRAPH, 'Pending')],
            FreshRows: [step('s-1', STALE_GRAPH, 'Failed'), step('s-2', STALE_GRAPH, 'Pending')],
            Edges: [edge('s-2', 's-1')],
        });

        // The graph then settles Blocked and persists its layout through the same save; only the
        // status write is asserted here.
        expect(result.blockedSaves[0]).toEqual({ ID: 's-2', Status: 'Blocked' });
        expect(new Set(result.blockedSaves.filter((w) => w.Status === 'Blocked').map((w) => w.ID))).toEqual(new Set(['s-2']));
        expect(result.perGraphReads).toEqual([STALE_GRAPH]);
    });

    it('keeps the bulk read for a graph with no terminal decision in sight', async () => {
        const result = await runPass({
            StaleSnapshot: [step('s-1', STALE_GRAPH, 'In Progress')],
            FreshRows: [step('s-1', STALE_GRAPH, 'In Progress')],
            Edges: [],
        });

        expect(result.perGraphReads).toEqual([]);
        expect(result.parentLoads).toEqual([]);
    });
});
