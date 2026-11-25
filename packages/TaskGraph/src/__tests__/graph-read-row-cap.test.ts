/**
 * The dispatcher's graph reads are never capped by the entity's row limit.
 *
 * `MJ: Tasks` and `MJ: Task Dependencies` carry a UserViewMaxRows of 1,000, and a RunView without
 * `IgnoreMaxRows` applies it as an unordered TOP that still reports success. A rollup pass reading a
 * chunk of graphs, or one large graph, would then lose steps or edges at random, and a graph missing
 * a step rolls up as if the step did not exist. The mock below applies the cap exactly as the
 * provider does, so every test here fails if a read forgets the flag.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJTaskDependencyEntity, MJTaskEntity } from '@memberjunction/core-entities';
import type { UUIDMap } from '@memberjunction/global';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';

const WORKFLOW_TYPE = '11111111-1111-4111-8111-111111111111';
const ENTITY_MAX_ROWS = 1000;
const GRAPH_A = 'AAAAAAAA-0000-4000-8000-00000000000A';
const GRAPH_B = 'AAAAAAAA-0000-4000-8000-00000000000B';

interface PrefetchedRows {
    Children: MJTaskEntity[];
    Dependencies: MJTaskDependencyEntity[];
}

type Internals = {
    prefetchGraphRows(provider: IMetadataProvider, parentIDs: readonly string[]): Promise<void>;
    readGraphChildren(rv: RunView, parentTaskID: string): Promise<MJTaskEntity[]>;
    readGraphDependencies(rv: RunView, children: readonly MJTaskEntity[]): Promise<MJTaskDependencyEntity[]>;
    findActiveGraphIDs(provider: IMetadataProvider): Promise<string[]>;
    prefetchedGraphRows: UUIDMap<PrefetchedRows>;
};

function uuid(prefix: string, n: number): string {
    return `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function steps(parentID: string, prefix: string, count: number): MJTaskEntity[] {
    return Array.from({ length: count }, (_, i) => ({ ID: uuid(prefix, i), ParentID: parentID }) as unknown as MJTaskEntity);
}

/** Three prerequisite edges per step: a 500-step slice holds 1,500 edges. */
function edgesOf(tasks: readonly MJTaskEntity[]): MJTaskDependencyEntity[] {
    return tasks.flatMap((t, i) =>
        [1, 2, 3].map((k) => ({ ID: `${t.ID}-dep-${k}`, TaskID: t.ID, DependsOnTaskID: uuid('DDDDDDDD', i * 3 + k) }) as unknown as MJTaskDependencyEntity),
    );
}

/** Answers a read with the rows its filter names, truncated to the entity's cap unless IgnoreMaxRows. */
function capped<T>(q: RunViewParams, rows: T[]): { Success: true; Results: T[] } {
    return { Success: true, Results: q.IgnoreMaxRows ? rows : rows.slice(0, ENTITY_MAX_ROWS) };
}

function idsIn(filter: string): Set<string> {
    return new Set([...filter.matchAll(/'([0-9A-Fa-f-]{36})'/g)].map((m) => m[1]));
}

function mockReads(children: MJTaskEntity[], edges: MJTaskDependencyEntity[], seen: RunViewParams[]): RunView {
    const answer = (q: RunViewParams) => {
        seen.push(q);
        const filter = q.ExtraFilter ?? '';
        if (q.EntityName === 'MJ: Task Dependencies') {
            const ids = idsIn(filter);
            return capped(q, edges.filter((e) => ids.has(e.TaskID)));
        }
        if (filter.startsWith('ParentID IN (')) {
            const ids = idsIn(filter);
            return capped(q, children.filter((c) => ids.has(c.ParentID!)));
        }
        if (filter.startsWith("ParentID='")) {
            const [id] = idsIn(filter);
            return capped(q, children.filter((c) => c.ParentID === id));
        }
        return capped(q, [] as MJTaskEntity[]);
    };
    return {
        RunViews: async (qs: RunViewParams[]) => qs.map(answer),
        RunView: async (q: RunViewParams) => answer(q),
    } as unknown as RunView;
}

function makeDispatcher(): Internals {
    const dispatcher = new TaskGraphDispatcher(
        { CreateProvider: async () => ({}) as IMetadataProvider },
        { RunAgentForTask: vi.fn() },
        { ID: 'u-1' } as UserInfo,
        { InstanceID: 'row-cap-test' },
    );
    (dispatcher as unknown as { cachedWorkflowTaskTypeID: string }).cachedWorkflowTaskTypeID = WORKFLOW_TYPE;
    return dispatcher as unknown as Internals;
}

describe('TaskGraphDispatcher graph reads past the 1,000-row entity cap', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('the bulk prefetch keeps every step and edge of a chunk holding 1,200 steps and 3,600 edges', async () => {
        const children = [...steps(GRAPH_A, 'AAAA0000', 600), ...steps(GRAPH_B, 'BBBB0000', 600)];
        const edges = edgesOf(children);
        const seen: RunViewParams[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(mockReads(children, edges, seen));
        const d = makeDispatcher();

        await d.prefetchGraphRows({} as IMetadataProvider, [GRAPH_A, GRAPH_B]);

        for (const graph of [GRAPH_A, GRAPH_B]) {
            const rows = d.prefetchedGraphRows.Get(graph);
            expect(rows?.Children).toHaveLength(600);
            expect(rows?.Dependencies).toHaveLength(1800);
        }
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((q) => q.IgnoreMaxRows === true)).toBe(true);
    });

    it('a graph read on its own keeps all 1,500 of its steps and their 4,500 edges', async () => {
        const children = steps(GRAPH_A, 'AAAA0000', 1500);
        const edges = edgesOf(children);
        const seen: RunViewParams[] = [];
        const rv = mockReads(children, edges, seen);
        const d = makeDispatcher();

        const read = await d.readGraphChildren(rv, GRAPH_A);
        const deps = await d.readGraphDependencies(rv, read);

        expect(read).toHaveLength(1500);
        expect(deps).toHaveLength(4500);
        expect(seen.every((q) => q.IgnoreMaxRows === true)).toBe(true);
    });

    it('the active-graph sweep reads every arm unbounded, so a backlog of open steps cannot strand graphs', async () => {
        const seen: RunViewParams[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(mockReads([], [], seen));

        await makeDispatcher().findActiveGraphIDs({} as IMetadataProvider);

        expect(seen.length).toBeGreaterThanOrEqual(2);
        expect(seen.every((q) => q.IgnoreMaxRows === true)).toBe(true);
    });
});
