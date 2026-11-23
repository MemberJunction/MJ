/**
 * What a dispatch pass reads, and where the unsettled-graph rescue runs.
 *
 * The rescue for graphs that reached terminal without settling reads `ID` + the full `InputPayload` of
 * every graph that finished in the last day, so its cost scales with recent throughput. It runs on the
 * reconcile cadence (and in the startup sweep), never on the 5-second pass — and keeps its guarantees:
 * an abandoned settlement is found and handed to the next pass, and a graph this instance is mid-retry
 * on is covered on every pass.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { UUIDMap } from '@memberjunction/global';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';
import { BuildTaskGraphParentInputPayload } from '../TaskGraphService';
import { UNSETTLED_STARTUP_WINDOW_HOURS } from '../settlement-rescue';

const WORKFLOW_TYPE = '11111111-1111-4111-8111-111111111111';
const OPEN_GRAPH = 'AAAAAAAA-0000-4000-8000-000000000001';
const UNSETTLED = 'AAAAAAAA-0000-4000-8000-000000000002';
const DELIVERED = 'AAAAAAAA-0000-4000-8000-000000000003';
const RETRYING = 'AAAAAAAA-0000-4000-8000-000000000004';

type Internals = {
    findActiveGraphIDs(provider: IMetadataProvider, unsettledWindowHours?: number): Promise<string[]>;
    queueUnsettledRescues(provider: IMetadataProvider): Promise<void>;
    reconcileOnce(): Promise<void>;
    retryingSettlement: Map<string, number>;
    pendingSettlementRescues: UUIDMap<string>;
};

function parentPayload(delivered: boolean): string {
    const bag = BuildTaskGraphParentInputPayload({
        continuation: 'none', reinvokeDepth: 0, failureSemantics: 'block', submittedByAgentRunID: null, submittedByUserID: null,
    });
    return JSON.stringify(delivered ? { ...bag, continuationDeliveredAt: new Date().toISOString() } : bag);
}

const TERMINAL_ROWS = [
    { ID: UNSETTLED, InputPayload: parentPayload(false) },
    { ID: DELIVERED, InputPayload: parentPayload(true) },
];

/** Records every query; answers the open-work arms with OPEN_GRAPH and the terminal scan with TERMINAL_ROWS. */
function mockRunView(): { batches: RunViewParams[][]; singles: RunViewParams[] } {
    const batches: RunViewParams[][] = [];
    const singles: RunViewParams[] = [];
    const answer = (q: RunViewParams) => {
        if (q.Fields?.includes('InputPayload')) return { Success: true, Results: TERMINAL_ROWS };
        if (q.Fields?.includes('ParentID')) return { Success: true, Results: [{ ParentID: OPEN_GRAPH }] };
        return { Success: true, Results: [{ ID: OPEN_GRAPH }] };
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunViews: async (qs: RunViewParams[]) => { batches.push(qs); return qs.map(answer); },
        RunView: async (q: RunViewParams) => { singles.push(q); return answer(q); },
    } as unknown as RunView);
    return { batches, singles };
}

function makeDispatcher(): Internals {
    const dispatcher = new TaskGraphDispatcher(
        { CreateProvider: async () => ({}) as IMetadataProvider },
        { RunAgentForTask: vi.fn() },
        { ID: 'u-1' } as UserInfo,
        { InstanceID: 'pass-cost-test' },
    );
    (dispatcher as unknown as { cachedWorkflowTaskTypeID: string }).cachedWorkflowTaskTypeID = WORKFLOW_TYPE;
    return dispatcher as unknown as Internals;
}

const readsPayloads = (q: RunViewParams) => q.Fields?.includes('InputPayload') === true;

describe('TaskGraphDispatcher pass cost', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('a pass reads only open work — no settled graph payloads', async () => {
        const { batches, singles } = mockRunView();
        const ids = await makeDispatcher().findActiveGraphIDs({} as IMetadataProvider);

        expect(ids).toEqual([OPEN_GRAPH]);
        expect(batches).toHaveLength(1);
        expect(batches[0]).toHaveLength(2);
        expect([...batches.flat(), ...singles].some(readsPayloads)).toBe(false);
    });

    it('the startup sweep still includes graphs that reached terminal without settling', async () => {
        const { batches } = mockRunView();
        const ids = await makeDispatcher().findActiveGraphIDs({} as IMetadataProvider, UNSETTLED_STARTUP_WINDOW_HOURS);

        expect(new Set(ids)).toEqual(new Set([OPEN_GRAPH, UNSETTLED]));
        expect(batches[0]).toHaveLength(3);
        expect(batches[0].some(readsPayloads)).toBe(true);
    });

    it('reconcile queues unsettled graphs, and the next pass reviews them exactly once', async () => {
        const { singles } = mockRunView();
        const d = makeDispatcher();
        (d as unknown as { claims: object }).claims = {
            ReleaseExpiredClaims: vi.fn().mockResolvedValue([]),
            FindOrphanedInProgress: vi.fn().mockResolvedValue([]),
        };

        await d.reconcileOnce();
        const scan = singles.filter(readsPayloads);
        expect(scan).toHaveLength(1);
        expect(scan[0].ExtraFilter).toContain('ParentID IS NULL');
        expect(scan[0].ExtraFilter).toContain('__mj_UpdatedAt >=');
        expect([...d.pendingSettlementRescues.Values()]).toEqual([UNSETTLED]);

        expect(new Set(await d.findActiveGraphIDs({} as IMetadataProvider))).toEqual(new Set([OPEN_GRAPH, UNSETTLED]));
        // Consumed: a graph still unsettled is found again by the next reconcile, and one whose
        // settlement failed is carried by retryingSettlement instead.
        expect(await d.findActiveGraphIDs({} as IMetadataProvider)).toEqual([OPEN_GRAPH]);
    });

    it('reviews a graph once per pass even when two sources name it in different casings', async () => {
        mockRunView();
        const d = makeDispatcher();
        d.retryingSettlement.set(OPEN_GRAPH.toLowerCase(), 1);
        expect(await d.findActiveGraphIDs({} as IMetadataProvider)).toEqual([OPEN_GRAPH.toLowerCase()]);
    });

    it('a graph this instance is mid-retry on is reviewed on every pass, without the scan', async () => {
        const { batches, singles } = mockRunView();
        const d = makeDispatcher();
        d.retryingSettlement.set(RETRYING, 3);

        for (let pass = 0; pass < 3; pass++) {
            expect(await d.findActiveGraphIDs({} as IMetadataProvider)).toContain(RETRYING);
        }
        expect([...batches.flat(), ...singles].some(readsPayloads)).toBe(false);
    });

    it('a failed rescue scan queues nothing and does not throw', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({ Success: false, ErrorMessage: 'timeout', Results: [] }),
        } as unknown as RunView);
        const d = makeDispatcher();
        await d.queueUnsettledRescues({} as IMetadataProvider);
        expect(d.pendingSettlementRescues.Size).toBe(0);
    });
});
