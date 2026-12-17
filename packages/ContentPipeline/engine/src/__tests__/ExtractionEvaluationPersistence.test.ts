/**
 * @fileoverview Unit tests for Canon Wave 7 Slice 7.1 Extraction Evaluation DB Persistence
 * (Decisions A2, A55, A68, D73).
 */

import { describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BuildExtractionEvalItemRows,
    CompareExtractionEvaluationRuns,
    ComputeExtractionEvalTotalsFromPromptRuns,
    ComputeExtractionPromptHash,
    LoadAndComputeExtractionEvalTotals,
    PersistExtractionEvaluationRun,
} from '../evaluation/gold-set/ExtractionEvaluationPersistence.js';
import { RunRealPipelineExtraction } from '../evaluation/gold-set/RealPipelineExtractionRunner.js';
import type { GoldSetCorpus, GoldSetScoreReport, RealPipelineGoldCorpus } from '../evaluation/gold-set/GoldSetTypes.js';

describe('ExtractionEvaluationPersistence (Slice 7.1 / A68 / A2)', () => {
    it('computes exact deduplicated ModelCallCount and TotalCostUSD when every prompt run has finite cost', () => {
        const totals = ComputeExtractionEvalTotalsFromPromptRuns([
            { ID: 'pr-1', TotalCost: 0.125 },
            { ID: 'PR-1', TotalCost: 0.125 }, // duplicate case-insensitive ID
            { ID: 'pr-2', TotalCost: 0.25 },
            { ID: 'pr-3', TotalCost: 0 },
        ]);
        expect(totals.ModelCallCount).toBe(3);
        expect(totals.CostUnknown).toBe(false);
        expect(totals.TotalCostUSD).toBe(0.375);
        expect(totals.KnownCostUSD).toBe(0.375);
        expect(totals.UnknownCostCallCount).toBe(0);
    });

    it('sets CostUnknown=true and TotalCostUSD=null if ANY prompt run has missing or invalid cost (A2)', () => {
        const totals = ComputeExtractionEvalTotalsFromPromptRuns([
            { ID: 'pr-1', TotalCost: 0.42 },
            { ID: 'pr-2', TotalCost: null },
        ]);
        expect(totals.ModelCallCount).toBe(2);
        expect(totals.CostUnknown).toBe(true);
        expect(totals.TotalCostUSD).toBeNull();
        expect(totals.KnownCostUSD).toBe(0.42);
        expect(totals.UnknownCostCallCount).toBe(1);
    });

    it('projects Found, Missed, Name Matched Type Differs, and Gold Edge rows accurately', () => {
        const corpus: GoldSetCorpus = {
            CorpusName: 'Unit Gold Corpus',
            Version: '1.0',
            Documents: [
                {
                    DocumentID: 'doc-1',
                    Title: 'Doc 1',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'cs-1',
                    ContentSourceName: 'Guides',
                    AuthorityTier: 'ExecutiveSOP',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Access Policy', ConceptType: 'Policy', Synonyms: ['Auth Policy'] },
                        { CanonicalName: 'Approval Pipeline', ConceptType: 'Process', Synonyms: [] },
                        { CanonicalName: 'Audit Trail', ConceptType: 'Term', Synonyms: [] },
                    ],
                    Edges: [
                        { SourceName: 'Access Policy', EdgeTypeName: 'Governs', TargetName: 'Approval Pipeline' },
                        { SourceName: 'Audit Trail', EdgeTypeName: 'Describes', TargetName: 'Access Policy' },
                    ],
                },
            ],
        };

        const report = {
            CorpusName: 'Unit Gold Corpus',
            CorpusVersion: '1.0',
            ScorerVersion: '2.0',
            ExtractorName: 'TestExtractor',
            PerDocument: [
                {
                    DocumentID: 'doc-1',
                    Domain: 'Governance & Policy',
                    Diagnostics: {
                        MatchedConceptKeys: ['access policy'],
                        UnmatchedPredictedConcepts: [],
                        MissedGoldConcepts: [
                            { CanonicalName: 'Approval Pipeline', ConceptType: 'Process', Synonyms: [] },
                            { CanonicalName: 'Audit Trail', ConceptType: 'Term', Synonyms: [] },
                        ],
                        ConceptTypeMismatches: [
                            {
                                CanonicalKey: 'approval pipeline',
                                GoldConceptType: 'Process',
                                PredictedConceptType: 'Policy',
                                PredictedRawName: 'Approval Pipeline',
                            },
                        ],
                        MatchedEdgeKeys: [],
                        UnmatchedPredictedEdges: [],
                        MissedGoldEdges: [
                            { SourceName: 'Audit Trail', EdgeTypeName: 'Describes', TargetName: 'Access Policy' },
                        ],
                    },
                },
            ],
        } as unknown as GoldSetScoreReport;

        const items = BuildExtractionEvalItemRows({
            ScoreReport: report,
            Corpus: corpus,
            PromptRunIDsByDocument: new Map([['doc-1', ['pr-doc-1']]]),
        });

        expect(items).toHaveLength(5);
        const byName = new Map(items.map((i) => [`${i.ItemKind}:${i.ItemName}`, i]));
        expect(byName.get('Gold Concept:Access Policy')?.Outcome).toBe('Found');
        expect(byName.get('Gold Concept:Approval Pipeline')?.Outcome).toBe('Name Matched Type Differs');
        expect(byName.get('Gold Concept:Approval Pipeline')?.MatchedType).toBe('Policy');
        expect(byName.get('Gold Concept:Audit Trail')?.Outcome).toBe('Missed');
        expect(byName.get('Gold Edge:Access Policy')?.Outcome).toBe('Found');
        expect(byName.get('Gold Edge:Audit Trail')?.Outcome).toBe('Missed');
        expect(byName.get('Gold Concept:Access Policy')?.PromptRunID).toBe('pr-doc-1');
    });

    it('computes run-to-run deltas and item regressions/improvements via CompareExtractionEvaluationRuns', () => {
        const hash1 = ComputeExtractionPromptHash('prompt v1');
        const hash2 = ComputeExtractionPromptHash('prompt v2');
        const diff = CompareExtractionEvaluationRuns(
            {
                ID: 'run-2',
                Tier: 'Strong',
                CorpusName: 'Gold',
                CorpusVersion: '1.0',
                PromptHash: hash2,
                ConceptRecall: 0.72,
                ConceptPrecision: 0.81,
                ConceptF1: 0.76,
                EdgeRecall: 0.54,
                EdgePrecision: 0.65,
                EdgeF1: 0.59,
                NameMatchedTypeDiffersCount: 2,
                TotalCostUSD: 4.5,
                CostUnknown: false,
                JudgedPrecision: 0.84,
                JudgedHumanVerified: false,
                CompletedAt: new Date(),
            },
            {
                ID: 'run-1',
                Tier: 'Strong',
                CorpusName: 'Gold',
                CorpusVersion: '1.0',
                PromptHash: hash1,
                ConceptRecall: 0.54,
                ConceptPrecision: 0.75,
                ConceptF1: 0.63,
                EdgeRecall: 0.46,
                EdgePrecision: 0.6,
                EdgeF1: 0.52,
                NameMatchedTypeDiffersCount: 5,
                TotalCostUSD: 5.0,
                CostUnknown: false,
                JudgedPrecision: 0.81,
                JudgedHumanVerified: false,
                CompletedAt: new Date(),
            },
            [
                { DocumentKey: 'd1', ItemKind: 'Gold Concept', ItemName: 'Rule A', ItemType: 'Policy', TargetItemName: null, Outcome: 'Found' },
                { DocumentKey: 'd1', ItemKind: 'Gold Concept', ItemName: 'Rule B', ItemType: 'Policy', TargetItemName: null, Outcome: 'Missed' },
            ],
            [
                { DocumentKey: 'd1', ItemKind: 'Gold Concept', ItemName: 'Rule A', ItemType: 'Policy', TargetItemName: null, Outcome: 'Missed' },
                { DocumentKey: 'd1', ItemKind: 'Gold Concept', ItemName: 'Rule B', ItemType: 'Policy', TargetItemName: null, Outcome: 'Found' },
            ],
        );

        expect(diff.ConceptRecallDelta).toBe(0.18);
        expect(diff.EdgeRecallDelta).toBe(0.08);
        expect(diff.CostDeltaUSD).toBe(-0.5);
        expect(diff.PromptHashChanged).toBe(true);
        expect(diff.NewlyFoundItems).toHaveLength(1);
        expect(diff.RegressedToMissedItems).toHaveLength(1);
    });

    it('rejects PersistExtractionEvaluationRun when PromptHash is missing or blank instead of fabricating one (A68)', async () => {
        const emptyCorpus: GoldSetCorpus = { CorpusName: 'Empty', Version: '1.0', Documents: [] };
        const emptyReport = {
            CorpusName: 'Empty',
            CorpusVersion: '1.0',
            ScorerVersion: '1.4.1',
            ExtractorName: 'TestExtractor',
            DocumentCount: 0,
            MicroConceptMetrics: { TruePositives: 0, FalsePositives: 0, FalseNegatives: 0, GoldCount: 0, PredictedCount: 0, Precision: 1, Recall: 1, F1: 1 },
            MicroEdgeMetrics: { TruePositives: 0, FalsePositives: 0, FalseNegatives: 0, GoldCount: 0, PredictedCount: 0, Precision: 1, Recall: 1, F1: 1 },
            NameMatchedTypeDiffers: { Count: 0, Items: [] },
            PerDocument: [],
        } as unknown as GoldSetScoreReport;
        const user = { ID: '00000000-0000-4000-8000-000000000001' } as unknown as UserInfo;
        const provider = {} as unknown as IMetadataProvider;

        await expect(
            PersistExtractionEvaluationRun(
                {
                    ScoreReport: emptyReport,
                    Corpus: emptyCorpus,
                    Tier: 'Draft',
                    PromptHash: '   ',
                    PromptRunIDs: [],
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/requires a non-empty PromptHash/i);
    });

    it('reads MJ: AI Prompt Runs by ID in LoadAndComputeExtractionEvalTotals and marks missing rows CostUnknown=true (A68/A2)', async () => {
        const user = { ID: '00000000-0000-4000-8000-000000000001' } as unknown as UserInfo;
        const provider = {} as unknown as IMetadataProvider;
        const pr1 = '11111111-1111-4111-8111-111111111111';
        const pr2 = '22222222-2222-4222-8222-222222222222';
        const prMissing = '33333333-3333-4333-8333-333333333333';

        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    { ID: pr1, TotalCost: 0.12 },
                    { ID: pr2, TotalCost: 0.38 },
                ],
            })),
        } as unknown as RunView);

        try {
            const knownTotals = await LoadAndComputeExtractionEvalTotals([pr1, pr1.toUpperCase(), pr2], user, provider);
            expect(knownTotals.ModelCallCount).toBe(2);
            expect(knownTotals.CostUnknown).toBe(false);
            expect(knownTotals.TotalCostUSD).toBe(0.5);
            expect(knownTotals.PromptRunIDs).toEqual([pr1, pr2]);

            const missingTotals = await LoadAndComputeExtractionEvalTotals([pr1, prMissing], user, provider);
            expect(missingTotals.ModelCallCount).toBe(2);
            expect(missingTotals.CostUnknown).toBe(true);
            expect(missingTotals.TotalCostUSD).toBeNull();
            expect(missingTotals.KnownCostUSD).toBe(0.12);
            expect(missingTotals.UnknownCostCallCount).toBe(1);
        } finally {
            rvSpy.mockRestore();
        }
    });

    it('skips auto-persistence when AIConfigurationID does not resolve on a Database provider and throws if PersistEvaluationRun=true explicitly', async () => {
        const user = { ID: '00000000-0000-4000-8000-000000000001' } as unknown as UserInfo;
        const missingConfigId = '99999999-9999-4999-8999-999999999999';
        const getEntitySpy = vi.fn();
        const provider = {
            ProviderType: 'Database',
            Entities: [],
            Applications: [],
            EntityByName: () => undefined,
            GetEntityObject: getEntitySpy,
        } as unknown as IMetadataProvider;

        const cfgSpy = vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue();
        const configsSpy = vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);
        const pmSpy = vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([]);

        const emptyCorpus: RealPipelineGoldCorpus = {
            Version: 'test',
            Description: 'empty test corpus',
            Documents: [],
            GoldSameAsLinks: [],
        };

        try {
            const autoResult = await RunRealPipelineExtraction(emptyCorpus, {
                Provider: provider,
                ContextUser: user,
                AIConfigurationID: missingConfigId,
            });
            expect(autoResult.PersistedEvaluation).toBeUndefined();
            expect(getEntitySpy).not.toHaveBeenCalled();

            await expect(
                RunRealPipelineExtraction(emptyCorpus, {
                    Provider: provider,
                    ContextUser: user,
                    AIConfigurationID: missingConfigId,
                    PersistEvaluationRun: true,
                }),
            ).rejects.toThrow(new RegExp(`AI configuration '${missingConfigId}' does not resolve`, 'i'));
        } finally {
            cfgSpy.mockRestore();
            configsSpy.mockRestore();
            pmSpy.mockRestore();
        }
    });
});
