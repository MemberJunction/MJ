/**
 * @fileoverview Unit tests for Canon Wave 7 Slice 7.1 Extraction Evaluation DB Persistence
 * (Decisions A2, A55, A68, D73).
 */

import { describe, expect, it } from 'vitest';
import {
    BuildExtractionEvalItemRows,
    CompareExtractionEvaluationRuns,
    ComputeExtractionEvalTotalsFromPromptRuns,
    ComputeExtractionPromptHash,
} from '../evaluation/gold-set/ExtractionEvaluationPersistence.js';
import type { GoldSetCorpus, GoldSetScoreReport } from '../evaluation/gold-set/GoldSetTypes.js';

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
});
