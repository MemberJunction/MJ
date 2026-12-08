import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
    type VisibilityDecision,
} from '@memberjunction/core';
import { GraphEngine, RecordCanonProposal } from '@memberjunction/core-entities';
import {
    CanonConceptProfileBuilder,
    FormatChunkCitationToken,
    ValidateGroundedProfileFacts,
} from '../graph/CanonConceptProfileBuilder.js';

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

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        RecordCanonProposal: vi.fn(),
    };
});

const GRAPH_ID = '11111111-1111-1111-1111-111111111111';
const CONCEPT_TOP_ID = '22222222-2222-2222-2222-222222222222';
const CONCEPT_LOW_ID = '33333333-3333-3333-3333-333333333333';
const CHUNK_VISIBLE_ID = '44444444-4444-4444-4444-444444444444';
const CHUNK_HIDDEN_ID = '55555555-5555-5555-5555-555555555555';
const CONTENT_ITEM_ID = '66666666-6666-6666-6666-666666666666';

const user = { ID: 'user-1', Name: 'Steward' } as UserInfo;
const entityIds: Record<string, string> = {
    'MJ: Graph Concepts': 'ent-concepts',
    'MJ: Content Item Chunks': 'ent-chunks',
};
const provider = {
    EntityByName: (name: string) => (entityIds[name] ? { ID: entityIds[name], Name: name } : undefined),
    RunView: (...args: Parameters<RunView['RunView']>) => RunView.FromMetadataProvider(provider).RunView(...args),
} as unknown as IMetadataProvider;

describe('CanonConceptProfileBuilder (Wave 6 / Slice 6.2 / D23)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
    });

    it('ValidateGroundedProfileFacts drops ungrounded and unknown-chunk facts fail-closed', () => {
        const visibleChunks = [
            {
                ChunkID: CHUNK_VISIBLE_ID,
                ContentItemID: CONTENT_ITEM_ID,
                ContentItemName: 'Finance Policy',
                Sequence: 2,
                Text: 'Revenue is recognized at invoice settlement.',
                CitationToken: FormatChunkCitationToken(CHUNK_VISIBLE_ID, 'Finance Policy', 2),
            },
        ];

        const { Grounded, DroppedCount } = ValidateGroundedProfileFacts(
            [
                { Statement: 'Revenue is recognized at invoice settlement.', SourceChunkID: CHUNK_VISIBLE_ID },
                { Statement: 'Fabricated fact pointing to hidden chunk.', SourceChunkID: CHUNK_HIDDEN_ID },
                { Statement: '   ', SourceChunkID: CHUNK_VISIBLE_ID },
                { Statement: 'Missing chunk reference.', SourceChunkID: '' },
            ],
            visibleChunks,
        );

        expect(Grounded).toHaveLength(1);
        expect(DroppedCount).toBe(3);
        expect(Grounded[0].CitationToken).toBe(`[[MJ: Content Item Chunks|${CHUNK_VISIBLE_ID}|Finance Policy #2]]`);
    });

    it('ranks most-connected Approved concepts, links every profile fact to a visible SourcedFrom chunk, and writes through the ledger', async () => {
        const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [
                        { ID: CONCEPT_LOW_ID, GraphID: GRAPH_ID, Name: 'Low Degree', Description: null, Specification: null, Status: 'Approved' },
                        { ID: CONCEPT_TOP_ID, GraphID: GRAPH_ID, Name: 'Net Revenue', Description: 'Net revenue metric', Specification: null, Status: 'Approved' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges' && params.ExtraFilter?.includes("SourcedFrom")) {
                return {
                    Success: true,
                    Results: [
                        { TargetRecordID: CHUNK_VISIBLE_ID },
                        { TargetRecordID: CHUNK_HIDDEN_ID },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                return {
                    Success: true,
                    Results: [
                        { SourceEntityID: 'ent-concepts', SourceRecordID: CONCEPT_TOP_ID, TargetEntityID: 'ent-chunks', TargetRecordID: CHUNK_VISIBLE_ID },
                        { SourceEntityID: 'ent-concepts', SourceRecordID: CONCEPT_TOP_ID, TargetEntityID: 'ent-concepts', TargetRecordID: CONCEPT_LOW_ID },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                return {
                    Success: true,
                    Results: [
                        { ID: CHUNK_VISIBLE_ID, ContentItemID: CONTENT_ITEM_ID, Sequence: 1, Text: 'Net Revenue equals gross billings minus refunds and discounts.' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Content Items') {
                return {
                    Success: true,
                    Results: [{ ID: CONTENT_ITEM_ID, Name: 'Revenue Handbook' }],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({ RunView: runViewMock } as unknown as RunView);
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                const key = FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider);
                map.set(key, {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: r.RecordID === CHUNK_HIDDEN_ID ? 'Hidden' : 'Allowed',
                    Reason: r.RecordID === CHUNK_HIDDEN_ID ? 'Hidden' : 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });
        vi.mocked(RecordCanonProposal).mockResolvedValue({
            Proposal: {} as never,
            ProposalID: 'prop-profile-1',
            SourceIDs: ['src-1', 'src-2'],
            ApprovalRequestID: 'req-profile-1',
            ClaimHash: 'a'.repeat(64),
        });

        const builder = new CanonConceptProfileBuilder();
        const result = await builder.BuildProfiles(
            {
                GraphID: GRAPH_ID,
                MaxConcepts: 1,
                Synthesizer: async ({ Chunks }) => [
                    { Statement: 'Net Revenue subtracts refunds and discounts from gross billings.', SourceChunkID: Chunks[0].ChunkID },
                    { Statement: 'Ungrounded hallucination from hidden chunk.', SourceChunkID: CHUNK_HIDDEN_ID },
                ],
            },
            user,
            provider,
        );

        expect(result.EvaluatedConcepts).toBe(1);
        expect(result.CreatedProposals).toBe(1);
        const outcome = result.Outcomes[0];
        expect(outcome.ConceptID).toBe(CONCEPT_TOP_ID);
        expect(outcome.VisibleChunkCount).toBe(1);
        expect(outcome.GroundedFacts).toHaveLength(1);
        expect(outcome.DroppedUngroundedFacts).toBe(1);
        expect(outcome.SpecificationDraft).toContain(`[[MJ: Content Item Chunks|${CHUNK_VISIBLE_ID}|Revenue Handbook #1]]`);
        expect(outcome.SpecificationDraft).not.toContain(CHUNK_HIDDEN_ID);
        expect(RecordCanonProposal).toHaveBeenCalledTimes(1);
        const callInput = vi.mocked(RecordCanonProposal).mock.calls[0][0];
        expect(callInput.ProposalType).toBe('Update Concept Profile');
        expect(callInput.AppliedGraphConceptID).toBe(CONCEPT_TOP_ID);
        expect(callInput.Sources?.some((s) => s.Kind === 'Record' && s.RecordID === CHUNK_VISIBLE_ID)).toBe(true);
    });

    it('skips creating duplicate Update Concept Profile proposals when one is already open', async () => {
        const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: CONCEPT_TOP_ID, GraphID: GRAPH_ID, Name: 'Net Revenue', Description: null, Specification: null, Status: 'Approved' }],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges' && params.ExtraFilter?.includes("SourcedFrom")) {
                return { Success: true, Results: [{ TargetRecordID: CHUNK_VISIBLE_ID }] };
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                return { Success: true, Results: [{ ID: CHUNK_VISIBLE_ID, ContentItemID: CONTENT_ITEM_ID, Sequence: 1, Text: 'Fact A.' }] };
            }
            if (params.EntityName === 'MJ: Content Items') {
                return { Success: true, Results: [{ ID: CONTENT_ITEM_ID, Name: 'Doc' }] };
            }
            if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                return { Success: true, Results: [{ ID: 'existing-open-prop' }] };
            }
            return { Success: true, Results: [] };
        });

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({ RunView: runViewMock } as unknown as RunView);
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: 'Allowed',
                    Reason: 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });

        const builder = new CanonConceptProfileBuilder();
        const result = await builder.BuildProfiles({ GraphID: GRAPH_ID }, user, provider);

        expect(result.CreatedProposals).toBe(0);
        expect(result.SkippedDuplicates).toBe(1);
        expect(result.Outcomes[0].Status).toBe('SkippedDuplicate');
        expect(RecordCanonProposal).not.toHaveBeenCalled();
    });

    it('ADV-4: skips a D68-rejected concept profile without aborting remaining concepts in the batch', async () => {
        const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [
                        { ID: CONCEPT_TOP_ID, GraphID: GRAPH_ID, Name: 'Net Revenue', Description: null, Specification: null, Status: 'Approved' },
                        { ID: CONCEPT_LOW_ID, GraphID: GRAPH_ID, Name: 'Gross Margin', Description: null, Specification: null, Status: 'Approved' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges' && params.ExtraFilter?.includes("SourcedFrom")) {
                return { Success: true, Results: [{ TargetRecordID: CHUNK_VISIBLE_ID }] };
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                return { Success: true, Results: [{ ID: CHUNK_VISIBLE_ID, ContentItemID: CONTENT_ITEM_ID, Sequence: 1, Text: 'Grounded fact.' }] };
            }
            if (params.EntityName === 'MJ: Content Items') {
                return { Success: true, Results: [{ ID: CONTENT_ITEM_ID, Name: 'Doc' }] };
            }
            if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                // First concept's claim hash is rejected (D68); second concept is clean
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({ RunView: runViewMock } as unknown as RunView);
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: 'Allowed',
                    Reason: 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });

        let callCount = 0;
        vi.mocked(RecordCanonProposal).mockImplementation(async (input) => {
            callCount++;
            if (callCount === 1) {
                throw new Error('D68 duplicate rejection: a proposal with ClaimHash was previously Rejected');
            }
            return {
                ProposalID: 'prop-second',
                ApprovalRequestID: 'req-second',
                ClaimHash: 'h2',
                SourceIDs: [],
                Proposal: { ID: 'prop-second', AppliedGraphConceptID: input.AppliedGraphConceptID } as never,
            };
        });

        const builder = new CanonConceptProfileBuilder();
        const result = await builder.BuildProfiles({ GraphID: GRAPH_ID, MaxConcepts: 2 }, user, provider);

        expect(result.EvaluatedConcepts).toBe(2);
        expect(result.SkippedDuplicates).toBe(1);
        expect(result.CreatedProposals).toBe(1);
        expect(result.Outcomes.map((o) => o.Status)).toEqual(['SkippedDuplicate', 'Proposed']);
    });
});
