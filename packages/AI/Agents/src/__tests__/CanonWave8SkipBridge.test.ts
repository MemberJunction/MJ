/**
 * @fileoverview Unit tests for Canon Wave 8 Slice 8.3 (Decision D40):
 * Skip Client & Skip-Brain Canon Context Resolver Bridge.
 */

import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BuildSkipCanonContextPayload,
    CanonContextResolver,
    FormatSkipCanonStatusLabel,
} from '../index';
import type { CanonContextResult } from '../canon/canon-context-resolver.types';

const caller = { ID: 'u-skip-1', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const provider = {} as unknown as IMetadataProvider;

function baseResolverResult(overrides: Partial<CanonContextResult>): CanonContextResult {
    return {
        PromptText: '',
        Concepts: [],
        ConstraintNotes: [],
        CanonicalBehaviorNotes: [],
        ProvisionalNotes: [],
        EstablishedNotes: [],
        Examples: [],
        EvidenceChunks: [],
        ScopedPromptParts: [],
        RAGResult: null,
        Subgraph: { Nodes: [], Edges: [] },
        Answerability: {
            ResolvedTerms: [],
            AmbiguousTerms: [],
            UnknownTerms: [],
            OpenContradictions: [],
            CoverageScore: 0.9,
        },
        ContextItemIDs: [],
        GapAlertAuditLogIDs: [],
        BudgetStats: {
            TotalItems: 0,
            TotalChars: 0,
            ConceptsIncluded: 0,
            NotesIncluded: 0,
            ExamplesIncluded: 0,
            EvidenceChunksIncluded: 0,
            StructuralNodesIncluded: 0,
            DroppedConcepts: 0,
            DroppedNotes: 0,
            DroppedExamples: 0,
            DroppedChunks: 0,
            DroppedStructuralItems: 0,
            DuplicateConceptsCollapsed: 0,
            ItemsDroppedForBudget: 0,
            CharsLimitHit: false,
            CapsHit: [],
        },
        InstanceConstraintConflicts: [],
        InstanceConflictRequestIDs: [],
        ...overrides,
    };
}

describe('CanonSkipBridge (Wave 8 Slice 8.3 / D40)', () => {
    it('delivers status-labelled Approved, Provisional, and Proposed concepts through CanonContextResolver', async () => {
        const resolver = new CanonContextResolver();
        vi.spyOn(resolver, 'Resolve').mockResolvedValue(
            baseResolverResult({
                Concepts: [
                    {
                        ConceptID: 'c-1',
                        CitationToken: '[[MJ: Graph Concepts|c-1|Net Revenue Retention]]',
                        Name: 'Net Revenue Retention',
                        ConceptType: 'Metric',
                        Status: 'Approved',
                        GraphID: 'g-1',
                        GraphName: 'Finance Canon',
                        Description: 'Retained + expansion revenue / starting ARR.',
                        Specification: null,
                        Synonyms: ['NRR'],
                        AuthorityTier: 'Board Policy',
                        AuthorityRank: 1,
                        Score: 1,
                        VisibilityOutcome: 'Allowed',
                        OriginRoute: 'Seed',
                        EffectiveFrom: null,
                        EffectiveTo: null,
                        IsConstraintPolicy: false,
                    },
                    {
                        ConceptID: 'c-2',
                        CitationToken: '[[MJ: Graph Concepts|c-2|Expansion ARR]]',
                        Name: 'Expansion ARR',
                        ConceptType: 'Metric',
                        Status: 'Provisional',
                        GraphID: 'g-1',
                        GraphName: 'Finance Canon',
                        Description: 'Upsell ARR.',
                        Specification: null,
                        Synonyms: [],
                        AuthorityTier: null,
                        AuthorityRank: 0,
                        Score: 0.9,
                        VisibilityOutcome: 'Allowed',
                        OriginRoute: 'Seed',
                        EffectiveFrom: null,
                        EffectiveTo: null,
                        IsConstraintPolicy: false,
                    },
                    {
                        ConceptID: 'c-3',
                        CitationToken: '[[MJ: Graph Concepts|c-3|Logo Churn]]',
                        Name: 'Logo Churn',
                        ConceptType: 'Metric',
                        Status: 'Proposed',
                        GraphID: 'g-1',
                        GraphName: 'Finance Canon',
                        Description: 'Unapproved candidate definition.',
                        Specification: null,
                        Synonyms: [],
                        AuthorityTier: null,
                        AuthorityRank: 0,
                        Score: 0.85,
                        VisibilityOutcome: 'Allowed',
                        OriginRoute: 'Seed',
                        EffectiveFrom: null,
                        EffectiveTo: null,
                        IsConstraintPolicy: false,
                    },
                ],
            }),
        );

        const payload = await BuildSkipCanonContextPayload(
            { Question: 'How is NRR calculated?', IncludeProposed: true, Resolver: resolver },
            caller,
            provider,
        );
        expect(payload.ResolutionStatus).toBe('Matched');
        expect(payload.Concepts).toHaveLength(3);
        expect(payload.Concepts[0].StatusLabel).toBe('[Approved Canon]');
        expect(payload.Concepts[0].IsApprovedCanon).toBe(true);
        expect(payload.Concepts[1].StatusLabel).toBe('[Provisional Canon — Unratified]');
        expect(payload.Concepts[1].IsApprovedCanon).toBe(false);
        expect(payload.Concepts[2].StatusLabel).toBe('[Proposed — Not Canon]');
        expect(payload.Concepts[2].IsApprovedCanon).toBe(false);
        expect(payload.RenderedPromptNote).toContain('[Approved Canon]');
        expect(payload.RenderedPromptNote).toContain('[Provisional Canon — Unratified]');
        expect(payload.RenderedPromptNote).toContain('[Proposed — Not Canon]');
        expect(FormatSkipCanonStatusLabel('Approved')).toBe('[Approved Canon]');
    });

    it('handles NO_MATCH and AMBIGUOUS_CONCEPT explicitly', async () => {
        const resolver = new CanonContextResolver();
        const spy = vi.spyOn(resolver, 'Resolve');

        spy.mockResolvedValueOnce(baseResolverResult({ Concepts: [] }));
        const noMatch = await BuildSkipCanonContextPayload({ Question: 'Unknown metric xyz', Resolver: resolver }, caller, provider);
        expect(noMatch.ResolutionStatus).toBe('NO_MATCH');
        expect(noMatch.NoMatchGuidance).toContain('Do not fabricate');
        expect(noMatch.RenderedPromptNote).toContain('NO_MATCH');

        spy.mockResolvedValueOnce(
            baseResolverResult({
                Concepts: [],
                Answerability: {
                    ResolvedTerms: [],
                    AmbiguousTerms: [
                        {
                            Term: 'Active Member',
                            Candidates: [
                                {
                                    ConceptID: 'c-a',
                                    ConceptName: 'Active Member',
                                    GraphID: 'g-1',
                                    GraphName: 'Membership Canon',
                                    Status: 'Approved',
                                    Score: 0.9,
                                    CitationToken: '[[MJ: Graph Concepts|c-a|Active Member]]',
                                },
                                {
                                    ConceptID: 'c-b',
                                    ConceptName: 'Active Member',
                                    GraphID: 'g-2',
                                    GraphName: 'Billing Canon',
                                    Status: 'Approved',
                                    Score: 0.9,
                                    CitationToken: '[[MJ: Graph Concepts|c-b|Active Member]]',
                                },
                            ],
                        },
                    ],
                    UnknownTerms: [],
                    OpenContradictions: [],
                    CoverageScore: 0.5,
                },
            }),
        );
        const ambiguous = await BuildSkipCanonContextPayload({ Question: 'What is an Active Member?', Resolver: resolver }, caller, provider);
        expect(ambiguous.ResolutionStatus).toBe('AMBIGUOUS_CONCEPT');
        expect(ambiguous.AmbiguousCandidates).toHaveLength(2);
        expect(ambiguous.DisambiguationPrompt).toContain('Active Member');
        expect(ambiguous.RenderedPromptNote).toContain('AMBIGUOUS_CONCEPT');
        // ADV-11: Ambiguous candidates use explicit D40 status labels, never raw `[Approved]`
        expect(ambiguous.RenderedPromptNote).toContain('[Approved Canon]');
        expect(ambiguous.RenderedPromptNote).not.toContain('[Approved]');
    });
});
