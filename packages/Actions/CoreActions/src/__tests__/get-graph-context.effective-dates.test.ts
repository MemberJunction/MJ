/**
 * Unit tests for GetGraphActionDate and GetGraphContextAction `AsOfDate` handling (Slice 2.3 / D16):
 * - Valid AsOfDate selects historical vs current concept and threads Date into ResolveConcepts,
 *   ResolveConceptsSemantic, explicit concept ID seeds, and Subgraph.
 * - Invalid AsOfDate fails closed with Success: false and ResultCode: 'MISSING_PARAMETER'
 *   (never silently falling back to today).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import {
    CanonGraphEngine,
    GraphEngine,
    type ConceptResolution,
    type GraphNodeView,
    type GraphSubgraph,
    type ISemanticConceptSearchProvider,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    GetGraphContextAction,
    type GetGraphContextActionResult,
} from '../custom/data/get-graph-context.action';
import { GetGraphActionDate } from '../custom/data/graph-action-params';

const caller = {
    ID: 'u-1',
    Name: 'Analyst 1',
    UserRoles: [{ UserID: 'u-1', RoleID: 'r-1', Role: 'Analyst' }],
} as UserInfo;

const canonGraph = {
    ID: '11111111-1111-4111-8111-111111111102',
    Name: 'MJ Canon',
    Status: 'Active',
    LoadMode: 'Preload',
} as MJGraphEntity;

const LEGACY_CONCEPT_ID = '77777777-7777-4777-8777-777777777721';
const CURRENT_CONCEPT_ID = '77777777-7777-4777-8777-777777777722';

const legacyNode: GraphNodeView = {
    Key: `k-${LEGACY_CONCEPT_ID}`,
    EntityName: 'MJ: Graph Concepts',
    RecordID: LEGACY_CONCEPT_ID,
    Label: 'Active Member 2024',
    Icon: null,
    Description: '2024 policy',
    EffectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
    EffectiveTo: new Date('2024-12-31T23:59:59.999Z'),
};

const currentNode: GraphNodeView = {
    Key: `k-${CURRENT_CONCEPT_ID}`,
    EntityName: 'MJ: Graph Concepts',
    RecordID: CURRENT_CONCEPT_ID,
    Label: 'Active Member 2025+',
    Icon: null,
    Description: '2025 policy',
    EffectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
};

class TestableGetGraphContextAction extends GetGraphContextAction {
    public async RunForTest(params: RunActionParams): Promise<GetGraphContextActionResult> {
        return this.InternalRunAction(params);
    }
}

function makeActionParams(entries: Array<{ Name: string; Value: unknown }>): RunActionParams {
    return {
        ContextUser: caller,
        Params: entries.map((e) => ({ Name: e.Name, Value: e.Value, Type: 'Input' as const })),
    } as RunActionParams;
}

describe('GetGraphActionDate', () => {
    it('treats absent, null, and blank string as not provided and valid', () => {
        expect(GetGraphActionDate(makeActionParams([]), 'AsOfDate')).toEqual({ Provided: false, Valid: true });
        expect(GetGraphActionDate(makeActionParams([{ Name: 'AsOfDate', Value: null }]), 'AsOfDate')).toEqual({ Provided: false, Valid: true });
        expect(GetGraphActionDate(makeActionParams([{ Name: 'AsOfDate', Value: '   ' }]), 'AsOfDate')).toEqual({ Provided: false, Valid: true });
    });

    it('parses valid ISO date strings, timestamps, and Date objects deterministically (preserving date-only strings)', () => {
        const dateOnly = GetGraphActionDate(makeActionParams([{ Name: 'AsOfDate', Value: '2024-06-15' }]), 'AsOfDate');
        expect(dateOnly.Provided).toBe(true);
        expect(dateOnly.Valid).toBe(true);
        expect(dateOnly.IsDateOnly).toBe(true);
        expect(dateOnly.AsOfValue).toBe('2024-06-15');
        expect(dateOnly.Value?.toISOString()).toBe('2024-06-15T00:00:00.000Z');

        const iso = GetGraphActionDate(makeActionParams([{ Name: 'AsOfDate', Value: '2024-06-15T12:30:00Z' }]), 'AsOfDate');
        expect(iso.Provided).toBe(true);
        expect(iso.Valid).toBe(true);
        expect(iso.IsDateOnly).toBe(false);
        expect(iso.AsOfValue).toBeInstanceOf(Date);
        expect(iso.Value?.toISOString()).toBe('2024-06-15T12:30:00.000Z');

        const rawDate = new Date('2025-02-01T00:00:00.000Z');
        const fromDate = GetGraphActionDate(makeActionParams([{ Name: 'AsOfDate', Value: rawDate }]), 'AsOfDate');
        expect(fromDate.Provided).toBe(true);
        expect(fromDate.Valid).toBe(true);
        expect(fromDate.IsDateOnly).toBe(false);
        expect(fromDate.Value?.getTime()).toBe(rawDate.getTime());
    });

    it('marks invalid strings, non-ISO inputs, impossible dates, NaN Date, and non-date primitives as Provided + invalid', () => {
        for (const bad of ['not-a-date', '1', '2024-06-15T12:00:00', '2024-02-30', new Date('invalid'), 12345, { date: '2024-01-01' }]) {
            const res = GetGraphActionDate(makeActionParams([{ Name: 'AsOfDate', Value: bad }]), 'AsOfDate');
            expect(res).toEqual({ Provided: true, Valid: false });
        }
    });
});

describe('GetGraphContextAction — AsOfDate effective-date filtering', () => {
    let resolveSpy: ReturnType<typeof vi.spyOn>;
    let subgraphSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.restoreAllMocks();
        CanonGraphEngine.RegisterSemanticSearchProvider(null);
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockResolvedValue([canonGraph]);
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((name: string) =>
            name.toLowerCase() === 'mj canon' ? canonGraph : undefined,
        );
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([
            {
                ID: LEGACY_CONCEPT_ID,
                GraphID: canonGraph.ID,
                Name: 'Active Member 2024',
                Status: 'Approved',
                EffectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
                EffectiveTo: new Date('2024-12-31T23:59:59.999Z'),
            },
            {
                ID: CURRENT_CONCEPT_ID,
                GraphID: canonGraph.ID,
                Name: 'Active Member 2025+',
                Status: 'Approved',
                EffectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
                EffectiveTo: null,
            },
        ] as MJGraphConceptEntity[]);

        resolveSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveConcepts').mockImplementation(
            async (_text, _user, options): Promise<ConceptResolution> => {
                const rawAsOf = options?.AsOfDate;
                const is2024 =
                    (typeof rawAsOf === 'string' && rawAsOf.startsWith('2024-')) ||
                    (rawAsOf instanceof Date && rawAsOf.getUTCFullYear() === 2024);
                const chosen = is2024 ? legacyNode : currentNode;
                return {
                    Status: 'Matched',
                    Matches: [{ Node: chosen, Score: 1.0, Kind: 'Exact', GraphName: 'MJ Canon', GraphID: canonGraph.ID }],
                    Candidates: [],
                };
            },
        );

        subgraphSpy = vi.spyOn(GraphEngine.Instance, 'Subgraph').mockImplementation(
            async (_graphName, seeds): Promise<GraphSubgraph> => {
                const nodes = seeds
                    .map((s) => (s.RecordID === LEGACY_CONCEPT_ID ? legacyNode : s.RecordID === CURRENT_CONCEPT_ID ? currentNode : null))
                    .filter((n): n is GraphNodeView => n !== null);
                return { Nodes: nodes, Edges: [] };
            },
        );

        vi.spyOn(GraphEngine.Instance, 'DescribeForPrompt').mockImplementation((sg) =>
            sg.Nodes.map((n) => n.Label).join(', '),
        );
    });

    afterEach(() => {
        CanonGraphEngine.RegisterSemanticSearchProvider(null);
    });

    it('Findings 247 & 249: preserves date-only AsOfDate string through ResolveConcepts/Subgraph and captures one clock instant when omitted', async () => {
        const action = new TestableGetGraphContextAction();

        const past = await action.RunForTest(
            makeActionParams([
                { Name: 'Question', Value: 'Active Member' },
                { Name: 'AsOfDate', Value: '2024-06-15' },
            ]),
        );
        expect(past.Success).toBe(true);
        expect(past.ResultCode).toBe('SUCCESS');
        expect(past.Subgraph?.Nodes.map((n) => n.RecordID)).toEqual([LEGACY_CONCEPT_ID]);
        expect(resolveSpy).toHaveBeenCalledWith(
            'Active Member',
            caller,
            expect.objectContaining({ AsOfDate: '2024-06-15' }),
        );
        expect(subgraphSpy.mock.calls[0][2]).toMatchObject({ AsOfDate: '2024-06-15' });

        const current = await action.RunForTest(
            makeActionParams([{ Name: 'Question', Value: 'Active Member' }]),
        );
        expect(current.Success).toBe(true);
        expect(current.ResultCode).toBe('SUCCESS');
        expect(current.Subgraph?.Nodes.map((n) => n.RecordID)).toEqual([CURRENT_CONCEPT_ID]);
        // Finding 249: single Date instant captured once at entry and shared across ResolveConcepts & Subgraph
        const resolveNow = resolveSpy.mock.calls[1][2]?.AsOfDate;
        const subgraphNow = subgraphSpy.mock.calls[1][2]?.AsOfDate;
        expect(resolveNow).toBeInstanceOf(Date);
        expect(subgraphNow).toBe(resolveNow);
    });

    it('threads date-only AsOfDate into ResolveConceptsSemantic when a semantic search provider is registered', async () => {
        const fakeSemantic: ISemanticConceptSearchProvider = {
            SearchConcepts: vi.fn().mockResolvedValue({ Ok: true, Hits: [] }),
        };
        CanonGraphEngine.RegisterSemanticSearchProvider(fakeSemantic);
        const semanticSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveConceptsSemantic').mockResolvedValue({
            Status: 'Matched',
            Matches: [{ Node: legacyNode, Score: 0.92, Kind: 'Semantic', GraphName: 'MJ Canon', GraphID: canonGraph.ID }],
            Candidates: [],
            CoverageScore: 0.92,
        });

        const action = new TestableGetGraphContextAction();
        const res = await action.RunForTest(
            makeActionParams([
                { Name: 'Question', Value: 'paid member definition' },
                { Name: 'AsOfDate', Value: '2024-06-15' },
            ]),
        );

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(semanticSpy).toHaveBeenCalledWith(
            'paid member definition',
            caller,
            undefined,
            expect.objectContaining({ AsOfDate: '2024-06-15' }),
        );
    });

    it('filters expired explicit concept ID seeds for today and admits them when AsOfDate matches their window', async () => {
        const action = new TestableGetGraphContextAction();

        const todayHidden = await action.RunForTest(
            makeActionParams([{ Name: 'Seeds', Value: [LEGACY_CONCEPT_ID] }]),
        );
        expect(todayHidden.Success).toBe(true);
        expect(todayHidden.ResultCode).toBe('NO_MATCH');
        expect(subgraphSpy).not.toHaveBeenCalled();

        const pastVisible = await action.RunForTest(
            makeActionParams([
                { Name: 'Seeds', Value: [LEGACY_CONCEPT_ID] },
                { Name: 'AsOfDate', Value: '2024-06-15' },
            ]),
        );
        expect(pastVisible.Success).toBe(true);
        expect(pastVisible.ResultCode).toBe('SUCCESS');
        expect(pastVisible.Subgraph?.Nodes.map((n) => n.RecordID)).toEqual([LEGACY_CONCEPT_ID]);
    });

    it('Finding 252: fails closed with INVALID_PARAMETER on invalid AsOfDate and never falls back to today', async () => {
        const action = new TestableGetGraphContextAction();
        for (const bad of ['not-a-date', '1', '2024-06-15T12:00:00', '2024-02-30', new Date('invalid'), 42]) {
            const res = await action.RunForTest(
                makeActionParams([
                    { Name: 'Question', Value: 'Active Member' },
                    { Name: 'AsOfDate', Value: bad },
                ]),
            );
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('INVALID_PARAMETER');
            expect(res.Message).toContain('AsOfDate');
        }
        expect(resolveSpy).not.toHaveBeenCalled();
        expect(subgraphSpy).not.toHaveBeenCalled();
    });
});
