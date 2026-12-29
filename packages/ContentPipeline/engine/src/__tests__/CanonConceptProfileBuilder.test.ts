import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
    type VisibilityDecision,
} from '@memberjunction/core';
import { GraphEngine, RecordCanonProposal } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME,
    CanonConceptProfileBuilder,
    ComputeConceptProfilePromptRunSummary,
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
const MODEL_ID = '77777777-7777-7777-7777-777777777777';
const PROMPT_RUN_ID = '88888888-8888-8888-8888-888888888888';

const user = { ID: 'user-1', Name: 'Steward' } as UserInfo;
const entityIds: Record<string, string> = {
    'MJ: Graph Concepts': 'ent-concepts',
    'MJ: Content Item Chunks': 'ent-chunks',
};
const provider = {
    EntityByName: (name: string) => (entityIds[name] ? { ID: entityIds[name], Name: name } : undefined),
    RunView: (...args: Parameters<RunView['RunView']>) => RunView.FromMetadataProvider(provider).RunView(...args),
} as unknown as IMetadataProvider;

function mockAIEnginePrompt(): void {
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
        {
            ID: 'prompt-profile-synth',
            Name: CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME,
            Status: 'Active',
        } as never,
    ]);
}

function makePromptRunnerFactory(
    facts: Array<{ statement: string; sourceChunkId: string }>,
    overrides?: { cost?: number | null; promptRunId?: string; modelId?: string },
): () => AIPromptRunner {
    let seq = 0;
    return () =>
        ({
            ExecutePrompt: vi.fn(async () => {
                seq++;
                const runId = overrides?.promptRunId ?? `${PROMPT_RUN_ID.slice(0, -1)}${seq}`;
                const cost = overrides?.cost === undefined ? 0.0025 : overrides.cost;
                return {
                    success: true,
                    result: { facts },
                    promptRun: {
                        ID: runId,
                        ModelID: overrides?.modelId ?? MODEL_ID,
                        Cost: cost,
                        TotalCost: cost,
                        DescendantCost: null,
                    },
                };
            }),
            FlushPendingSaves: vi.fn(async () => undefined),
        }) as unknown as AIPromptRunner;
}

describe('CanonConceptProfileBuilder (Wave 6 / Slice 6.2 / Follow-up Slice 2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
        mockAIEnginePrompt();
    });

    it('ComputeConceptProfilePromptRunSummary computes cost, model, and promptRunIds fail-closed (A2)', () => {
        const known = ComputeConceptProfilePromptRunSummary([
            { ID: 'run-1', ModelID: MODEL_ID, Cost: 0.001, TotalCost: 0.0015, DescendantCost: 0.0005 },
            { ID: 'run-2', ModelID: MODEL_ID, Cost: 0.002, TotalCost: 0.002, DescendantCost: null },
        ]);
        expect(known.TotalCostUSD).toBe(0.0035);
        expect(known.HasUnknownCost).toBe(false);
        expect(known.ProposingModelID).toBe(MODEL_ID);
        expect(known.PromptRunIDs).toEqual(['run-1', 'run-2']);

        const unknown = ComputeConceptProfilePromptRunSummary([
            { ID: 'run-3', ModelID: MODEL_ID, Cost: null, TotalCost: 0, DescendantCost: null },
        ]);
        expect(unknown.HasUnknownCost).toBe(true);
        expect(unknown.TotalCostUSD).toBe(0);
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

    it('refuses a Read-only caller lacking per-graph Use permission on non-DryRun writes', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
        const builder = new CanonConceptProfileBuilder();
        await expect(
            builder.BuildProfiles(
                { GraphID: GRAPH_ID, DryRun: false, PromptRunnerFactory: makePromptRunnerFactory([]) },
                user,
                provider,
            ),
        ).rejects.toThrow(/lacks Use permission/i);
    });

    it('ranks most-connected Approved concepts via paged reads, synthesizes through AIPromptRunner, and records promptRunIds', async () => {
        const capturedRunViewParams: RunViewParams[] = [];
        const runViewMock = vi.fn().mockImplementation(async (params: RunViewParams) => {
            capturedRunViewParams.push(params);
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [
                        { ID: CONCEPT_LOW_ID, GraphID: GRAPH_ID, Name: 'Low Degree', Description: null, Specification: null, Status: 'Approved' },
                        { ID: CONCEPT_TOP_ID, GraphID: GRAPH_ID, Name: 'Net Revenue', Description: 'Net revenue metric', Specification: null, Status: 'Approved' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges' && params.ExtraFilter?.includes('SourcedFrom')) {
                return {
                    Success: true,
                    Results: [
                        { ID: 'sf-1', TargetRecordID: CHUNK_VISIBLE_ID },
                        { ID: 'sf-2', TargetRecordID: CHUNK_HIDDEN_ID },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'e-1', SourceEntityID: 'ent-concepts', SourceRecordID: CONCEPT_TOP_ID, TargetEntityID: 'ent-chunks', TargetRecordID: CHUNK_VISIBLE_ID },
                        { ID: 'e-2', SourceEntityID: 'ent-concepts', SourceRecordID: CONCEPT_TOP_ID, TargetEntityID: 'ent-concepts', TargetRecordID: CONCEPT_LOW_ID },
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
                PromptRunnerFactory: makePromptRunnerFactory(
                    [
                        { statement: 'Net Revenue subtracts refunds and discounts from gross billings.', sourceChunkId: CHUNK_VISIBLE_ID },
                        { statement: 'Ungrounded hallucination from hidden chunk.', sourceChunkId: CHUNK_HIDDEN_ID },
                    ],
                    { promptRunId: PROMPT_RUN_ID, cost: 0.004 },
                ),
            },
            user,
            provider,
        );

        // No whole-graph IgnoreMaxRows reads
        expect(capturedRunViewParams.every((p) => p.IgnoreMaxRows !== true)).toBe(true);
        const pages = capturedRunViewParams.filter(p => p.OrderBy === 'ID ASC' && p.MaxRows);
        expect(pages.length).toBeGreaterThan(0);
        expect(pages.every(p => p.SkipTotalRowCount === true)).toBe(true);
        expect(result.EvaluatedConcepts).toBe(1);
        expect(result.CreatedProposals).toBe(1);
        expect(result.TotalCostUSD).toBe(0.004);
        expect(result.PromptRunIDs).toEqual([PROMPT_RUN_ID]);
        const outcome = result.Outcomes[0];
        expect(outcome.ConceptID).toBe(CONCEPT_TOP_ID);
        expect(outcome.VisibleChunkCount).toBe(1);
        expect(outcome.GroundedFacts).toHaveLength(1);
        expect(outcome.DroppedUngroundedFacts).toBe(1);
        expect(outcome.ProposingModelID).toBe(MODEL_ID);
        expect(outcome.PromptRunIDs).toEqual([PROMPT_RUN_ID]);
        expect(outcome.SpecificationDraft).toContain(`[[MJ: Content Item Chunks|${CHUNK_VISIBLE_ID}|Revenue Handbook #1]]`);
        expect(outcome.SpecificationDraft).not.toContain(CHUNK_HIDDEN_ID);
        expect(RecordCanonProposal).toHaveBeenCalledTimes(1);
        const callInput = vi.mocked(RecordCanonProposal).mock.calls[0][0];
        expect(callInput.ProposalType).toBe('Update Concept Profile');
        expect(callInput.ProposingModelID).toBe(MODEL_ID);
        expect(callInput.GeneratorMetadata).toMatchObject({ promptRunIds: [PROMPT_RUN_ID] });
        expect(callInput.ProposedPayload).toMatchObject({ promptRunIds: [PROMPT_RUN_ID] });
        expect(callInput.Sources?.some((s) => s.Kind === 'Record' && s.RecordID === CHUNK_VISIBLE_ID)).toBe(true);
    });

    it('fails the run when a graph edge or chunk RunView returns Success=false', async () => {
        const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: CONCEPT_TOP_ID, GraphID: GRAPH_ID, Name: 'Net Revenue', Description: null, Specification: null, Status: 'Approved' }],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                return { Success: false, ErrorMessage: 'simulated edge read failure', Results: [] };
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
        await expect(
            builder.BuildProfiles({ GraphID: GRAPH_ID, PromptRunnerFactory: makePromptRunnerFactory([]) }, user, provider),
        ).rejects.toThrow(/simulated edge read failure/);
    });

    it('skips creating duplicate Update Concept Profile proposals when one is already open', async () => {
        const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: CONCEPT_TOP_ID, GraphID: GRAPH_ID, Name: 'Net Revenue', Description: null, Specification: null, Status: 'Approved' }],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges' && params.ExtraFilter?.includes('SourcedFrom')) {
                return { Success: true, Results: [{ ID: 'sf-1', TargetRecordID: CHUNK_VISIBLE_ID }] };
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
        const result = await builder.BuildProfiles(
            {
                GraphID: GRAPH_ID,
                PromptRunnerFactory: makePromptRunnerFactory([{ statement: 'Fact A.', sourceChunkId: CHUNK_VISIBLE_ID }]),
            },
            user,
            provider,
        );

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
            if (params.EntityName === 'MJ: Graph Edges' && params.ExtraFilter?.includes('SourcedFrom')) {
                return { Success: true, Results: [{ ID: 'sf-1', TargetRecordID: CHUNK_VISIBLE_ID }] };
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                return { Success: true, Results: [{ ID: CHUNK_VISIBLE_ID, ContentItemID: CONTENT_ITEM_ID, Sequence: 1, Text: 'Grounded fact.' }] };
            }
            if (params.EntityName === 'MJ: Content Items') {
                return { Success: true, Results: [{ ID: CONTENT_ITEM_ID, Name: 'Doc' }] };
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
        const result = await builder.BuildProfiles(
            {
                GraphID: GRAPH_ID,
                MaxConcepts: 2,
                PromptRunnerFactory: makePromptRunnerFactory([
                    { statement: 'Grounded fact.', sourceChunkId: CHUNK_VISIBLE_ID },
                ]),
            },
            user,
            provider,
        );

        expect(result.EvaluatedConcepts).toBe(2);
        expect(result.SkippedDuplicates).toBe(1);
        expect(result.CreatedProposals).toBe(1);
        expect(result.Outcomes.map((o) => o.Status)).toEqual(['SkippedDuplicate', 'Proposed']);
    });
});
