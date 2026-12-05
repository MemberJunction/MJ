import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunView,
    type UserInfo,
    type VisibilityDecision,
} from '@memberjunction/core';
import type { GraphDataProvider } from '../../graph/BaseGraphEdgeProvider';
import type { MJGraphEntity } from '../../generated/entity_subclasses';
import {
    ComputeBoundedEMAEdgeWeight,
    NoteLineageEdgeProvider,
    ProposalLineageEdgeProvider,
} from '../../graph/providers/LineageEdgeProviders';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        ResolveVisibility: vi.fn(),
        RunView: {
            ...actual.RunView,
            FromMetadataProvider: vi.fn(),
        },
    };
});

const GRAPH_ID = '11111111-1111-1111-1111-111111111111';
const NOTE_ID = '22222222-2222-2222-2222-222222222222';
const PROPOSAL_ID = '33333333-3333-3333-3333-333333333333';
const PRIOR_PROPOSAL_ID = '44444444-4444-4444-4444-444444444444';
const CONCEPT_ID = '55555555-5555-5555-5555-555555555555';
const RUN_ID = '66666666-6666-6666-6666-666666666666';

const user = { ID: 'user-1', Name: 'Analyst' } as UserInfo;
const graph = { ID: GRAPH_ID, Name: 'MJ Canon' } as MJGraphEntity;
const entityIdMap: Record<string, string> = {
    'MJ: AI Agent Notes': 'ent-notes',
    'MJ: AI Agent Learning Cycle Proposals': 'ent-proposals',
    'MJ: AI Agent Runs': 'ent-runs',
    'MJ: Graph Concepts': 'ent-concepts',
    'MJ: Graph Edges': 'ent-edges',
    'MJ: AI Skills': 'ent-skills',
};
const provider = {
    EntityByName: (name: string) => (entityIdMap[name] ? { ID: entityIdMap[name], Name: name } : undefined),
    EntityByID: (id: string) => {
        const entry = Object.entries(entityIdMap).find(([, v]) => v === id);
        return entry ? { ID: entry[1], Name: entry[0] } : undefined;
    },
    RunView: vi.fn(),
    RunViews: vi.fn(),
    RunQuery: vi.fn(),
    RunQueries: vi.fn(),
    ExecuteQueryFromSpec: vi.fn(),
    FullTextSearch: vi.fn(),
    SearchEntity: vi.fn(),
    SearchEntities: vi.fn(),
} as unknown as GraphDataProvider;

describe('LineageEdgeProviders & ComputeBoundedEMAEdgeWeight (Wave 6 / Slice 6.3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('computes deterministic bounded EMA edge weights clamped strictly to [min, max]', () => {
        expect(ComputeBoundedEMAEdgeWeight({ CurrentWeight: 0.5, Observation: 1.0, Alpha: 0.2 })).toBe(0.6);
        expect(ComputeBoundedEMAEdgeWeight({ CurrentWeight: 0.1, Observation: 0.0, Alpha: 0.5, MinWeight: 0.05 })).toBe(
            0.075,
        );
        expect(ComputeBoundedEMAEdgeWeight({ CurrentWeight: 0.95, Observation: 5.0, Alpha: 0.5, MaxWeight: 1.0 })).toBe(
            0.975,
        );
        expect(() => ComputeBoundedEMAEdgeWeight({ CurrentWeight: Number.NaN, Observation: 0.5 })).toThrow();
        expect(() => ComputeBoundedEMAEdgeWeight({ CurrentWeight: 0.5, Observation: 0.5, Alpha: 0 })).toThrow();
        expect(() =>
            ComputeBoundedEMAEdgeWeight({ CurrentWeight: 0.5, Observation: 0.5, MinWeight: 0.9, MaxWeight: 0.2 }),
        ).toThrow();
    });

    it('NoteLineageEdgeProvider emits only visible SourcedFrom and Mentions lineage edges', async () => {
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: NOTE_ID,
                        Status: 'Active',
                        OriginProposalID: PROPOSAL_ID,
                        SourceAIAgentRunID: RUN_ID,
                        PrimaryScopeEntityID: 'ent-concepts',
                        PrimaryScopeRecordID: CONCEPT_ID,
                    },
                ],
            }),
        } as unknown as RunView);

        // Make RUN_ID hidden, PROPOSAL_ID and CONCEPT_ID allowed.
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                const key = FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider);
                map.set(key, {
                    Key: key,
                    Ref: r,
                    Outcome: r.RecordID === RUN_ID ? 'Hidden' : 'Allowed',
                    DecidingStep: r.RecordID === RUN_ID ? 'DerivedContent' : 'Allowed',
                    Reason: r.RecordID === RUN_ID ? 'Hidden' : 'Allowed',
                });
            }
            return map;
        });

        const prov = new NoteLineageEdgeProvider();
        const edges = await prov.GetEdges(
            { Nodes: [{ EntityName: 'MJ: AI Agent Notes', RecordID: NOTE_ID }], Direction: 'Both' },
            { Graph: graph, Config: {}, User: user, Provider: provider },
        );

        expect(edges).toHaveLength(2);
        expect(edges.map((e) => `${e.TypeName}:${e.Target.RecordID}`).sort()).toEqual([
            `Mentions:${CONCEPT_ID}`,
            `SourcedFrom:${PROPOSAL_ID}`,
        ]);
        expect(edges.some((e) => e.Target.RecordID === RUN_ID)).toBe(false);
    });

    it('ProposalLineageEdgeProvider emits Supersedes and applied-target SourcedFrom edges honoring visibility', async () => {
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: PROPOSAL_ID,
                        Status: 'Applied',
                        SupersedesProposalID: PRIOR_PROPOSAL_ID,
                        AppliedGraphConceptID: CONCEPT_ID,
                        AppliedGraphEdgeID: null,
                        AppliedNoteID: null,
                        AppliedSkillID: null,
                    },
                ],
            }),
        } as unknown as RunView);

        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                const key = FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider);
                map.set(key, {
                    Key: key,
                    Ref: r,
                    Outcome: 'Allowed',
                    DecidingStep: 'Allowed',
                    Reason: 'Allowed',
                });
            }
            return map;
        });

        const prov = new ProposalLineageEdgeProvider();
        const edges = await prov.GetEdges(
            { Nodes: [{ EntityName: 'MJ: AI Agent Learning Cycle Proposals', RecordID: PROPOSAL_ID }], Direction: 'Both' },
            { Graph: graph, Config: {}, User: user, Provider: provider },
        );

        expect(edges).toHaveLength(2);
        expect(edges.find((e) => e.TypeName === 'Supersedes')?.Target.RecordID).toBe(PRIOR_PROPOSAL_ID);
        expect(edges.find((e) => e.TypeName === 'SourcedFrom')?.Source.RecordID).toBe(CONCEPT_ID);
    });
});
