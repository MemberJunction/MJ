import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AreConceptSurfaceLabelsEquivalent,
    CompareAgainstBaseline,
    ComputePrecisionRecallF1,
    CreateWave0BaselineSnapshot,
    EquivalenceResolver,
    GOLD_SET_SCORER_VERSION,
    IsSameAsEdgeType,
    NormalizeConceptSurfaceLabel,
    ScoreGoldSetExtraction,
    type CandidateExtractionSet,
    type GoldSetCorpus,
} from '../../../evaluation/gold-set/index.js';

function buildMinimalCorpus(documents: GoldSetCorpus['Documents'], globalSameAs: GoldSetCorpus['GlobalSameAsLinks'] = []): GoldSetCorpus {
    return {
        CorpusName: 'Unit-Test-Corpus',
        Version: '1.0.0',
        Documents: documents,
        GlobalSameAsLinks: globalSameAs,
    };
}

describe('Gold-Set Extraction Scorer (@memberjunction/content-pipeline)', () => {
    describe('ComputePrecisionRecallF1', () => {
        it('returns 1.0 when both gold and predicted sets are empty', () => {
            const metrics = ComputePrecisionRecallF1(0, 0, 0);
            expect(metrics).toEqual({
                TruePositives: 0,
                FalsePositives: 0,
                FalseNegatives: 0,
                GoldCount: 0,
                PredictedCount: 0,
                Precision: 1,
                Recall: 1,
                F1: 1,
            });
        });

        it('returns 0 without dividing by zero when predictions or gold are empty', () => {
            expect(ComputePrecisionRecallF1(0, 0, 3)).toMatchObject({ Precision: 0, Recall: 0, F1: 0 });
            expect(ComputePrecisionRecallF1(0, 4, 0)).toMatchObject({ Precision: 0, Recall: 0, F1: 0 });
        });

        it('computes rounded precision, recall, and F1 for partial overlaps', () => {
            const metrics = ComputePrecisionRecallF1(3, 1, 2);
            expect(metrics.Precision).toBe(0.75);
            expect(metrics.Recall).toBe(0.6);
            expect(metrics.F1).toBe(0.6667);
        });
    });

    describe('EquivalenceResolver', () => {
        it('normalizes casing, ampersands, hyphens, and extra whitespace', () => {
            expect(NormalizeConceptSurfaceLabel('  Open-AR  &  Billing ')).toBe('open ar and billing');
            expect(IsSameAsEdgeType('Same As')).toBe(true);
            expect(IsSameAsEdgeType('sameas')).toBe(true);
            expect(IsSameAsEdgeType('BroaderThan')).toBe(false);
        });

        it('resolves multi-hop and cyclic Same As chains deterministically regardless of input order', () => {
            const buildOrderA = new EquivalenceResolver();
            buildOrderA.AddGoldConcept({
                CanonicalName: 'Membership Grace Period',
                ConceptType: 'Policy',
                Synonyms: ['Dues Grace Window'],
            });
            buildOrderA.AddSameAsLink('Dues Grace Window', 'Grace Extension');
            buildOrderA.AddSameAsLink('Grace Extension', 'Late Renewal Window');
            buildOrderA.AddSameAsLink('Late Renewal Window', 'Dues Grace Window');

            const buildOrderB = new EquivalenceResolver();
            buildOrderB.AddSameAsLink('Late Renewal Window', 'Dues Grace Window');
            buildOrderB.AddSameAsLink('Grace Extension', 'Late Renewal Window');
            buildOrderB.AddSameAsLink('Dues Grace Window', 'Grace Extension');
            buildOrderB.AddGoldConcept({
                CanonicalName: 'Membership Grace Period',
                ConceptType: 'Policy',
                Synonyms: ['Dues Grace Window'],
            });

            const idxA = buildOrderA.BuildIndex('doc-a');
            const idxB = buildOrderB.BuildIndex('doc-a');

            expect(idxA.Resolve('Late Renewal Window').CanonicalKey).toBe('membership grace period');
            expect(idxB.Resolve('Late Renewal Window').CanonicalKey).toBe('membership grace period');
            expect(idxA.Collisions).toHaveLength(0);
        });

        it('emits an EquivalenceCollision warning when transitive Same As merges two distinct gold concepts', () => {
            const resolver = new EquivalenceResolver();
            resolver.AddGoldConcept({ CanonicalName: 'Membership Grace Period', ConceptType: 'Policy', Synonyms: [] });
            resolver.AddGoldConcept({ CanonicalName: 'Board Quorum Requirement', ConceptType: 'Policy', Synonyms: [] });
            resolver.AddSameAsLink('Membership Grace Period', 'Board Quorum Requirement');

            const index = resolver.BuildIndex('doc-collision');
            expect(index.Collisions).toHaveLength(1);
            expect(index.Collisions[0].CollidingGoldConcepts).toEqual([
                'Board Quorum Requirement',
                'Membership Grace Period',
            ]);
            // Lexicographically smallest normalized gold canonical key wins deterministically
            expect(index.Resolve('Membership Grace Period').CanonicalKey).toBe('board quorum requirement');
        });
    });

    describe('ScoreGoldSetExtraction', () => {
        const corpus = buildMinimalCorpus(
            [
                {
                    DocumentID: 'doc-1',
                    Title: 'Doc 1',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-1',
                    ContentSourceName: 'Source 1',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Membership Governance', ConceptType: 'Domain', Synonyms: ['Member Governance'] },
                        { CanonicalName: 'Membership Grace Period', ConceptType: 'Policy', Synonyms: ['Dues Grace Window'] },
                        { CanonicalName: 'Executive Director', ConceptType: 'Role', Synonyms: ['CEO'] },
                    ],
                    Edges: [
                        { SourceName: 'Membership Governance', EdgeTypeName: 'BroaderThan', TargetName: 'Membership Grace Period' },
                        { SourceName: 'Executive Director', EdgeTypeName: 'Governs', TargetName: 'Membership Grace Period' },
                    ],
                },
            ],
            [
                { LeftName: 'Dues Grace Window', RightName: 'Late Renewal Window' },
                { LeftName: 'Late Renewal Window', RightName: 'Grace Extension Period' },
            ],
        );

        it('scores 1.0 when synonyms and transitive Same As chains resolve concepts and edge endpoints', () => {
            const candidate: CandidateExtractionSet = {
                ExtractorName: 'SynonymAndSameAsExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Member Governance', ConceptType: 'Domain' },
                            { Name: 'Grace Extension Period', ConceptType: 'Policy' },
                            { Name: 'CEO', ConceptType: 'Role' },
                        ],
                        Edges: [
                            { SourceName: 'Member Governance', EdgeTypeName: 'BroaderThan', TargetName: 'Grace Extension Period' },
                            { SourceName: 'CEO', EdgeTypeName: 'Governs', TargetName: 'Late Renewal Window' },
                        ],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(corpus, candidate);
            expect(report.MicroConceptMetrics.Precision).toBe(1);
            expect(report.MicroConceptMetrics.Recall).toBe(1);
            expect(report.MicroConceptMetrics.F1).toBe(1);
            expect(report.MicroEdgeMetrics.Precision).toBe(1);
            expect(report.MicroEdgeMetrics.Recall).toBe(1);
            expect(report.MicroEdgeMetrics.F1).toBe(1);
        });

        it('uses candidate Same As edges to bridge unmatched labels to gold concepts and excludes Same As from scored edges', () => {
            const candidate: CandidateExtractionSet = {
                ExtractorName: 'CandidateSameAsBridge',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Membership Governance', ConceptType: 'Domain' },
                            { Name: 'Custom Alias A', ConceptType: 'Policy' },
                            { Name: 'Executive Director', ConceptType: 'Role' },
                        ],
                        Edges: [
                            { SourceName: 'Custom Alias A', EdgeTypeName: 'Same As', TargetName: 'Custom Alias B' },
                            { SourceName: 'Custom Alias B', EdgeTypeName: 'SameAs', TargetName: 'Dues Grace Window' },
                            { SourceName: 'Membership Governance', EdgeTypeName: 'BroaderThan', TargetName: 'Custom Alias A' },
                            { SourceName: 'Executive Director', EdgeTypeName: 'Governs', TargetName: 'Custom Alias B' },
                        ],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(corpus, candidate);
            expect(report.MicroConceptMetrics.F1).toBe(1);
            expect(report.MicroEdgeMetrics.F1).toBe(1);
            expect(report.PerDocument[0].Diagnostics.UnmatchedPredictedEdges).toHaveLength(0);
        });

        it('penalizes edge directionality mismatches by default and supports undirected option', () => {
            const candidate: CandidateExtractionSet = {
                ExtractorName: 'ReversedEdgeExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Membership Governance', ConceptType: 'Domain' },
                            { Name: 'Membership Grace Period', ConceptType: 'Policy' },
                            { Name: 'Executive Director', ConceptType: 'Role' },
                        ],
                        Edges: [
                            { SourceName: 'Membership Grace Period', EdgeTypeName: 'BroaderThan', TargetName: 'Membership Governance' },
                            { SourceName: 'Membership Grace Period', EdgeTypeName: 'Governs', TargetName: 'Executive Director' },
                        ],
                    },
                ],
            };

            const directedReport = ScoreGoldSetExtraction(corpus, candidate);
            expect(directedReport.MicroEdgeMetrics.TruePositives).toBe(0);
            expect(directedReport.MicroEdgeMetrics.FalsePositives).toBe(2);
            expect(directedReport.MicroEdgeMetrics.FalseNegatives).toBe(2);
            expect(directedReport.MicroEdgeMetrics.F1).toBe(0);

            const undirectedReport = ScoreGoldSetExtraction(corpus, candidate, { RequireExactEdgeDirection: false });
            expect(undirectedReport.MicroEdgeMetrics.F1).toBe(1);
        });

        it('penalizes concept type mismatches and surfaces ConceptTypeMismatches diagnostics', () => {
            const candidate: CandidateExtractionSet = {
                ExtractorName: 'WrongTypeExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Membership Governance', ConceptType: 'Domain' },
                            { Name: 'Membership Grace Period', ConceptType: 'Term' },
                            { Name: 'Executive Director', ConceptType: 'Role' },
                        ],
                        Edges: [],
                    },
                ],
            };

            const strictReport = ScoreGoldSetExtraction(corpus, candidate);
            expect(strictReport.MicroConceptMetrics.TruePositives).toBe(2);
            expect(strictReport.MicroConceptMetrics.FalsePositives).toBe(1);
            expect(strictReport.MicroConceptMetrics.FalseNegatives).toBe(1);
            expect(strictReport.PerDocument[0].Diagnostics.ConceptTypeMismatches).toEqual([
                {
                    CanonicalKey: 'membership grace period',
                    GoldConceptType: 'Policy',
                    PredictedConceptType: 'Term',
                    PredictedRawName: 'Membership Grace Period',
                },
            ]);

            const lenientReport = ScoreGoldSetExtraction(corpus, candidate, { MatchTypeOnConcepts: false });
            expect(lenientReport.MicroConceptMetrics.F1).toBe(1);
        });

        it('deduplicates duplicate concept and edge extractions and filters collapsed self-loops', () => {
            const candidate: CandidateExtractionSet = {
                ExtractorName: 'DuplicateAndSelfLoopExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Membership Governance', ConceptType: 'Domain' },
                            { Name: 'Member Governance', ConceptType: 'Domain' },
                            { Name: 'Membership Grace Period', ConceptType: 'Policy' },
                            { Name: 'Dues Grace Window', ConceptType: 'Policy' },
                            { Name: 'Executive Director', ConceptType: 'Role' },
                        ],
                        Edges: [
                            { SourceName: 'Membership Governance', EdgeTypeName: 'BroaderThan', TargetName: 'Membership Grace Period' },
                            { SourceName: 'Member Governance', EdgeTypeName: 'BroaderThan', TargetName: 'Dues Grace Window' },
                            { SourceName: 'Executive Director', EdgeTypeName: 'Governs', TargetName: 'Membership Grace Period' },
                            // Collapses to self-loop after synonym resolution
                            { SourceName: 'Membership Grace Period', EdgeTypeName: 'RelatedTo', TargetName: 'Dues Grace Window' },
                        ],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(corpus, candidate);
            expect(report.MicroConceptMetrics.PredictedCount).toBe(3);
            expect(report.MicroConceptMetrics.F1).toBe(1);
            expect(report.MicroEdgeMetrics.PredictedCount).toBe(2);
            expect(report.MicroEdgeMetrics.F1).toBe(1);
            expect(report.PerDocument[0].Diagnostics.CollapsedSelfLoopEdges).toHaveLength(1);
        });

        it('handles empty candidate extraction gracefully and differentiates micro vs macro averages', () => {
            const twoDocCorpus = buildMinimalCorpus([
                ...corpus.Documents,
                {
                    DocumentID: 'doc-2',
                    Title: 'Doc 2',
                    Domain: 'Finance & Metrics',
                    ContentSourceID: 'src-2',
                    ContentSourceName: 'Source 2',
                    AuthorityTier: 'ExecutiveSOP',
                    Chunks: [],
                    Concepts: [{ CanonicalName: 'ARR', ConceptType: 'Metric', Synonyms: [] }],
                    Edges: [],
                },
            ]);

            const partialCandidate: CandidateExtractionSet = {
                ExtractorName: 'PartialExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [{ Name: 'Membership Governance', ConceptType: 'Domain' }],
                        Edges: [],
                    },
                    // doc-2 omitted intentionally (empty extraction)
                ],
            };

            const report = ScoreGoldSetExtraction(twoDocCorpus, partialCandidate);
            // Micro concept: 1 TP out of 4 gold, 1 predicted -> P=1, R=0.25, F1=0.4
            expect(report.MicroConceptMetrics.Precision).toBe(1);
            expect(report.MicroConceptMetrics.Recall).toBe(0.25);
            expect(report.MicroConceptMetrics.F1).toBe(0.4);
            // Macro concept: doc-1 (P=1, R=0.3333, F1=0.5) and doc-2 (P=0, R=0, F1=0) -> avg P=0.5, R=0.1667, F1=0.25
            expect(report.MacroConceptMetrics.Precision).toBe(0.5);
            expect(report.MacroConceptMetrics.Recall).toBe(0.1667);
            expect(report.MacroConceptMetrics.F1).toBe(0.25);
        });

        it('computes BaselineComparisonReport deltas against a saved baseline snapshot', () => {
            const baseCandidate: CandidateExtractionSet = {
                ExtractorName: 'BaseExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [{ Name: 'Membership Governance', ConceptType: 'Domain' }],
                        Edges: [],
                    },
                ],
            };
            const improvedCandidate: CandidateExtractionSet = {
                ExtractorName: 'ImprovedExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Membership Governance', ConceptType: 'Domain' },
                            { Name: 'Membership Grace Period', ConceptType: 'Policy' },
                            { Name: 'Executive Director', ConceptType: 'Role' },
                        ],
                        Edges: [
                            { SourceName: 'Membership Governance', EdgeTypeName: 'BroaderThan', TargetName: 'Membership Grace Period' },
                        ],
                    },
                ],
            };

            const baselineSnapshot = CreateWave0BaselineSnapshot(ScoreGoldSetExtraction(corpus, baseCandidate));
            const improvedReport = ScoreGoldSetExtraction(corpus, improvedCandidate);
            const diff = CompareAgainstBaseline(improvedReport, baselineSnapshot);

            expect(diff.MicroConceptDelta.F1Delta).toBe(0.5);
            expect(diff.MicroEdgeDelta.F1Delta).toBe(0.6667);
            expect(diff.ImprovedDocuments).toEqual(['doc-1']);
            expect(diff.RegressedDocuments).toHaveLength(0);
        });

        it('records collisions and uses one-to-one matching when a candidate asserts Same As across distinct gold concepts (prevents 1.0 collapse exploit)', () => {
            const adversarialCandidate: CandidateExtractionSet = {
                ExtractorName: 'AdversarialSameAsAllExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [{ Name: 'Membership Governance', ConceptType: 'Domain' }],
                        Edges: [
                            { SourceName: 'Membership Governance', EdgeTypeName: 'Same As', TargetName: 'Membership Grace Period' },
                            { SourceName: 'Membership Grace Period', EdgeTypeName: 'Same As', TargetName: 'Executive Director' },
                        ],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(corpus, adversarialCandidate);
            expect(report.EquivalenceCollisions.length).toBeGreaterThanOrEqual(1);
            expect(report.MicroConceptMetrics.GoldCount).toBe(3); // Gold count is fixed before candidate merging
            // One-to-one matching: 1 predicted concept can match at most 1 gold concept (Membership Governance), never 3
            expect(report.MicroConceptMetrics.TruePositives).toBe(1);
            expect(report.MicroConceptMetrics.FalseNegatives).toBe(2);
            expect(report.MicroConceptMetrics.Recall).toBe(0.3333);
            expect(report.MicroConceptMetrics.F1).toBe(0.5);
            expect(report.MicroEdgeMetrics.F1).toBe(0);
        });

        it('scores undirected edge types (RelatedTo) symmetrically even when RequireExactEdgeDirection is true', () => {
            const relatedCorpus = buildMinimalCorpus([
                {
                    DocumentID: 'doc-undirected',
                    Title: 'Undirected Edge Doc',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-1',
                    ContentSourceName: 'Source 1',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Concept Alpha', ConceptType: 'Policy', Synonyms: [] },
                        { CanonicalName: 'Concept Beta', ConceptType: 'Policy', Synonyms: [] },
                    ],
                    Edges: [
                        { SourceName: 'Concept Alpha', EdgeTypeName: 'RelatedTo', TargetName: 'Concept Beta' },
                    ],
                },
            ]);
            const reversedCandidate: CandidateExtractionSet = {
                ExtractorName: 'ReversedRelatedToExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-undirected',
                        Concepts: [
                            { Name: 'Concept Alpha', ConceptType: 'Policy' },
                            { Name: 'Concept Beta', ConceptType: 'Policy' },
                        ],
                        Edges: [
                            { SourceName: 'Concept Beta', EdgeTypeName: 'RelatedTo', TargetName: 'Concept Alpha' },
                        ],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(relatedCorpus, reversedCandidate, { RequireExactEdgeDirection: true });
            expect(report.MicroEdgeMetrics.TruePositives).toBe(1);
            expect(report.MicroEdgeMetrics.FalsePositives).toBe(0);
            expect(report.MicroEdgeMetrics.FalseNegatives).toBe(0);
            expect(report.MicroEdgeMetrics.F1).toBe(1);
        });

        it('never merges distinct predicted concepts through shared candidate Synonyms (e.g., document tags) (#34)', () => {
            const candidate: CandidateExtractionSet = {
                ExtractorName: 'SharedTagSynonymsExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [
                            { Name: 'Quick Recipe One', ConceptType: 'Process', Synonyms: ['Governance', 'Membership Grace Period'] },
                            { Name: 'Quick Recipe Two', ConceptType: 'Process', Synonyms: ['Governance', 'Executive Director'] },
                            { Name: 'Membership Grace Period', ConceptType: 'Policy', Synonyms: ['Governance'] },
                        ],
                        Edges: [
                            { SourceName: 'Quick Recipe One', EdgeTypeName: 'Governs', TargetName: 'Membership Grace Period' },
                            { SourceName: 'Quick Recipe Two', EdgeTypeName: 'Governs', TargetName: 'Membership Grace Period' },
                        ],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(corpus, candidate);
            // All 3 distinct predicted concepts and both distinct predicted edges must be counted separately
            expect(report.MicroConceptMetrics.PredictedCount).toBe(3);
            expect(report.MicroConceptMetrics.TruePositives).toBe(1);
            expect(report.MicroConceptMetrics.FalsePositives).toBe(2);
            expect(report.MicroEdgeMetrics.PredictedCount).toBe(2);
            expect(report.MicroEdgeMetrics.TruePositives).toBe(0);
            expect(report.MicroEdgeMetrics.FalsePositives).toBe(2);
            expect(report.EquivalenceCollisions).toHaveLength(0);
        });

        it('D73 (v1.4.1): matches singular/plural names, arrows (→, ->) as "to" AND hyphen/space separator, pins 1.3.0/1.4.0/1.4.1 behavior, keeps type & synonym rules strict, and reports non-gating NameMatchedTypeDiffers', () => {
            expect(GOLD_SET_SCORER_VERSION).toBe('1.4.1');

            // 1. Singular/plural spelling equivalence (regular -s, -ies/-y, -sses/-ss, -ches/-ch, -xes/-x, irregulars, -che exception)
            expect(NormalizeConceptSurfaceLabel('Vectorized Entities')).toBe(NormalizeConceptSurfaceLabel('Vectorized Entity'));
            expect(NormalizeConceptSurfaceLabel('Cross-Record Invariants')).toBe(NormalizeConceptSurfaceLabel('Cross-Record Invariant'));
            expect(NormalizeConceptSurfaceLabel('Row-Level Security Filters')).toBe(NormalizeConceptSurfaceLabel('Row-Level Security Filter'));
            expect(NormalizeConceptSurfaceLabel('Derivation Hierarchies')).toBe(NormalizeConceptSurfaceLabel('Derivation Hierarchy'));
            expect(NormalizeConceptSurfaceLabel('Approval Processes')).toBe(NormalizeConceptSurfaceLabel('Approval Process'));
            expect(NormalizeConceptSurfaceLabel('Entity Statuses')).toBe(NormalizeConceptSurfaceLabel('Entity Status'));
            expect(NormalizeConceptSurfaceLabel('Vector Indices')).toBe(NormalizeConceptSurfaceLabel('Vector Index'));
            expect(NormalizeConceptSurfaceLabel('Vector Indexes')).toBe(NormalizeConceptSurfaceLabel('Vector Index'));
            expect(NormalizeConceptSurfaceLabel('Permission Matrices')).toBe(NormalizeConceptSurfaceLabel('Permission Matrix'));
            expect(NormalizeConceptSurfaceLabel('Metadata Caches')).toBe(NormalizeConceptSurfaceLabel('Metadata Cache'));

            // Finding 206: vowel-stem plurals, -ie plurals, -che plurals, -s-stem plurals, and singular -s words left intact
            expect(NormalizeConceptSurfaceLabel('APIs')).toBe(NormalizeConceptSurfaceLabel('API'));
            expect(NormalizeConceptSurfaceLabel('KPIs')).toBe(NormalizeConceptSurfaceLabel('KPI'));
            expect(NormalizeConceptSurfaceLabel('Schemas')).toBe(NormalizeConceptSurfaceLabel('Schema'));
            expect(NormalizeConceptSurfaceLabel('Personas')).toBe(NormalizeConceptSurfaceLabel('Persona'));
            expect(NormalizeConceptSurfaceLabel('Areas')).toBe(NormalizeConceptSurfaceLabel('Area'));
            expect(NormalizeConceptSurfaceLabel('Scenarios')).toBe(NormalizeConceptSurfaceLabel('Scenario'));
            expect(NormalizeConceptSurfaceLabel('Movies')).toBe(NormalizeConceptSurfaceLabel('Movie'));
            expect(NormalizeConceptSurfaceLabel('Headaches')).toBe(NormalizeConceptSurfaceLabel('Headache'));
            expect(NormalizeConceptSurfaceLabel('Gases')).toBe(NormalizeConceptSurfaceLabel('Gas'));
            expect(NormalizeConceptSurfaceLabel('Atlases')).toBe(NormalizeConceptSurfaceLabel('Atlas'));
            expect(NormalizeConceptSurfaceLabel('Lenses')).toBe(NormalizeConceptSurfaceLabel('Lens'));
            expect(NormalizeConceptSurfaceLabel('Canvases')).toBe(NormalizeConceptSurfaceLabel('Canvas'));
            expect(NormalizeConceptSurfaceLabel('Status')).toBe('status');
            expect(NormalizeConceptSurfaceLabel('Analysis')).toBe('analysis');
            expect(NormalizeConceptSurfaceLabel('Class')).toBe('class');
            expect(NormalizeConceptSurfaceLabel('News')).toBe('news');
            expect(NormalizeConceptSurfaceLabel('Lens')).toBe('lens');
            expect(NormalizeConceptSurfaceLabel('Canvas')).toBe('canvas');

            // 2. Arrows (→ and ->) count as the word "to" (with or without surrounding whitespace)
            expect(NormalizeConceptSurfaceLabel('Artifact → Concept Edge Direction Contract')).toBe(
                NormalizeConceptSurfaceLabel('Artifact to Concept Edge Direction Contract'),
            );
            expect(NormalizeConceptSurfaceLabel('Artifact -> Concept Edge Direction Contract')).toBe(
                NormalizeConceptSurfaceLabel('Artifact to Concept Edge Direction Contract'),
            );
            expect(NormalizeConceptSurfaceLabel('Artifact→Concept')).toBe(NormalizeConceptSurfaceLabel('Artifact to Concept'));
            expect(NormalizeConceptSurfaceLabel('Artifact->Concept')).toBe(NormalizeConceptSurfaceLabel('Artifact to Concept'));

            // 3. Non-matches: different words sharing a stem MUST NOT match (no derivational stemming)
            expect(NormalizeConceptSurfaceLabel('Configuration')).not.toBe(NormalizeConceptSurfaceLabel('Configure'));
            expect(NormalizeConceptSurfaceLabel('Configuration')).not.toBe(NormalizeConceptSurfaceLabel('Configured'));
            expect(NormalizeConceptSurfaceLabel('Derivation')).not.toBe(NormalizeConceptSurfaceLabel('Derived'));
            expect(NormalizeConceptSurfaceLabel('Governance')).not.toBe(NormalizeConceptSurfaceLabel('Governs'));
            expect(NormalizeConceptSurfaceLabel('Extraction')).not.toBe(NormalizeConceptSurfaceLabel('Extractor'));
            expect(NormalizeConceptSurfaceLabel('Validation')).not.toBe(NormalizeConceptSurfaceLabel('Validator'));
            expect(NormalizeConceptSurfaceLabel('Caching')).not.toBe(NormalizeConceptSurfaceLabel('Cache'));
            expect(NormalizeConceptSurfaceLabel('Indexing')).not.toBe(NormalizeConceptSurfaceLabel('Index'));
            expect(NormalizeConceptSurfaceLabel('Resolution')).not.toBe(NormalizeConceptSurfaceLabel('Resolver'));

            // 4. End-to-end scoring: strict type requirement still holds, candidate synonyms still do not count,
            //    and NameMatchedTypeDiffers reports name-matched/type-differing concepts without affecting strict TP/recall.
            const d73Corpus = buildMinimalCorpus([
                {
                    DocumentID: 'doc-d73',
                    Title: 'D73 Spelling & Type Diagnostics Doc',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-d73',
                    ContentSourceName: 'Source D73',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Artifact to Concept Edge Direction Contract', ConceptType: 'Policy', Synonyms: [] },
                        { CanonicalName: 'Row-Level Security Filters', ConceptType: 'Policy', Synonyms: [] },
                        { CanonicalName: 'Vectorized Entities', ConceptType: 'Process', Synonyms: [] },
                        { CanonicalName: 'Configuration Cascade', ConceptType: 'Process', Synonyms: [] },
                        { CanonicalName: 'Governance Policy', ConceptType: 'Policy', Synonyms: [] },
                    ],
                    Edges: [],
                },
            ]);
            const d73Candidate: CandidateExtractionSet = {
                ExtractorName: 'D73TestExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-d73',
                        Concepts: [
                            // Matches via Unicode arrow -> "to" (same type -> strict TP)
                            { Name: 'Artifact → Concept Edge Direction Contract', ConceptType: 'Policy' },
                            // Matches via singular/plural (same type -> strict TP)
                            { Name: 'Row-Level Security Filter', ConceptType: 'Policy' },
                            // Matches name via singular/plural, but WRONG type (Term vs Process) -> NOT strict TP, appears in NameMatchedTypeDiffers
                            { Name: 'Vectorized Entity', ConceptType: 'Term' },
                            // Different word sharing a stem ("Configure" vs "Configuration") -> MUST NOT match
                            { Name: 'Configure Cascade', ConceptType: 'Process' },
                            // Unrelated name whose candidate Synonyms mention a gold concept -> candidate synonyms MUST NOT count
                            { Name: 'Unrelated Label', ConceptType: 'Policy', Synonyms: ['Governance Policy'] },
                        ],
                        Edges: [],
                    },
                ],
            };

            const report = ScoreGoldSetExtraction(d73Corpus, d73Candidate);
            expect(report.ScorerVersion).toBe('1.4.1');
            expect(report.MicroConceptMetrics.TruePositives).toBe(2);
            expect(report.MicroConceptMetrics.FalsePositives).toBe(3);
            expect(report.MicroConceptMetrics.FalseNegatives).toBe(3);
            expect(report.MicroConceptMetrics.Recall).toBe(0.4);
            expect(report.NameMatchedTypeDiffers.Count).toBe(1);
            expect(report.NameMatchedTypeDiffers.Items).toEqual([
                {
                    DocumentID: 'doc-d73',
                    GoldCanonicalName: 'Vectorized Entities',
                    CanonicalKey: 'vectorized entity',
                    GoldConceptType: 'Process',
                    PredictedConceptType: 'Term',
                    PredictedRawName: 'Vectorized Entity',
                },
            ]);

            // Findings 209 & 217: Request → Response matches BOTH Request to Response AND Request-Response (and Request Response) in v1.4.1,
            // while non-arrow phrases ("Access to Data" vs "Access Data") stay distinct, and v1.4.0 stays pinned to pre-206/209 rules (Finding 216).
            expect(AreConceptSurfaceLabelsEquivalent('Request → Response', 'Request-Response')).toBe(true);
            expect(AreConceptSurfaceLabelsEquivalent('Request -> Response', 'Request-Response')).toBe(true);
            expect(AreConceptSurfaceLabelsEquivalent('Request → Response', 'Request Response')).toBe(true);
            expect(AreConceptSurfaceLabelsEquivalent('Request → Response', 'Request to Response')).toBe(true);
            expect(AreConceptSurfaceLabelsEquivalent('Access to Data', 'Access Data')).toBe(false);
            // Pinned v1.4.0 keeps pre-206 pluralizer (did not singularize APIs/Schemas) and pre-209 arrow rule:
            expect(NormalizeConceptSurfaceLabel('APIs', '1.4.0')).toBe('apis');
            expect(NormalizeConceptSurfaceLabel('APIs', '1.4.1')).toBe('api');
            expect(AreConceptSurfaceLabelsEquivalent('Request → Response', 'Request-Response', '1.4.0')).toBe(false);
            expect(AreConceptSurfaceLabelsEquivalent('Request → Response', 'Request-Response', '1.3.0')).toBe(true);

            const arrowHyphenCorpus = buildMinimalCorpus([
                {
                    DocumentID: 'doc-arrow-hyphen',
                    Title: 'Arrow vs Hyphen Doc',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-ah',
                    ContentSourceName: 'Source AH',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Request-Response', ConceptType: 'Process', Synonyms: [] },
                    ],
                    Edges: [],
                },
            ]);
            const arrowPredReport = ScoreGoldSetExtraction(arrowHyphenCorpus, {
                ExtractorName: 'ArrowExtractor',
                Documents: [{ DocumentID: 'doc-arrow-hyphen', Concepts: [{ Name: 'Request → Response', ConceptType: 'Process' }], Edges: [] }],
            });
            expect(arrowPredReport.MicroConceptMetrics.TruePositives).toBe(1);
            const reverseArrowCorpus = buildMinimalCorpus([
                {
                    DocumentID: 'doc-arrow-hyphen-rev',
                    Title: 'Arrow Gold Doc',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-ah2',
                    ContentSourceName: 'Source AH2',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [{ CanonicalName: 'Request → Response', ConceptType: 'Process', Synonyms: [] }],
                    Edges: [],
                },
            ]);
            const hyphenPredReport = ScoreGoldSetExtraction(reverseArrowCorpus, {
                ExtractorName: 'HyphenExtractor',
                Documents: [{ DocumentID: 'doc-arrow-hyphen-rev', Concepts: [{ Name: 'Request-Response', ConceptType: 'Process' }], Edges: [] }],
            });
            expect(hyphenPredReport.MicroConceptMetrics.TruePositives).toBe(1);

            // Finding 226: a predicted label with an arrow ('X → Y') must NEVER union two distinct gold concepts ('X to Y' and 'X-Y').
            const twoGoldDistinctCorpus = buildMinimalCorpus([
                {
                    DocumentID: 'doc-no-pred-union',
                    Title: 'Two Distinct Gold Concepts',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-226',
                    ContentSourceName: 'Source 226',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Alpha to Beta', ConceptType: 'Process', Synonyms: [] },
                        { CanonicalName: 'Alpha-Beta', ConceptType: 'Process', Synonyms: [] },
                    ],
                    Edges: [],
                },
            ]);
            const predArrowReport = ScoreGoldSetExtraction(twoGoldDistinctCorpus, {
                ExtractorName: 'ArrowPredictor',
                Documents: [
                    {
                        DocumentID: 'doc-no-pred-union',
                        Concepts: [{ Name: 'Alpha → Beta', ConceptType: 'Process' }],
                        Edges: [],
                    },
                ],
            });
            expect(predArrowReport.EquivalenceCollisions).toHaveLength(0);
            expect(predArrowReport.MicroConceptMetrics.GoldCount).toBe(2);
            expect(predArrowReport.MicroConceptMetrics.TruePositives).toBe(1);
            expect(predArrowReport.MicroConceptMetrics.FalseNegatives).toBe(1);

            // Finding 210: when the same gold key is BOTH strictly matched AND also emitted with a wrong type,
            // it must NOT be double-counted in NameMatchedTypeDiffers.
            const strictPlusMismatchReport = ScoreGoldSetExtraction(d73Corpus, {
                ExtractorName: 'StrictPlusMismatchExtractor',
                Documents: [
                    {
                        DocumentID: 'doc-d73',
                        Concepts: [
                            { Name: 'Vectorized Entities', ConceptType: 'Process' },
                            { Name: 'Vectorized Entity', ConceptType: 'Term' },
                        ],
                        Edges: [],
                    },
                ],
            });
            expect(strictPlusMismatchReport.MicroConceptMetrics.TruePositives).toBe(1);
            expect(strictPlusMismatchReport.NameMatchedTypeDiffers.Count).toBe(0);
            expect(strictPlusMismatchReport.NameMatchedTypeDiffers.Items).toEqual([]);

            // Finding 208: two gold concepts differing only in singular/plural collide loudly instead of silently dropping one.
            const collidingGoldCorpus = buildMinimalCorpus([
                {
                    DocumentID: 'doc-gold-collision',
                    Title: 'Colliding Gold Doc',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-col',
                    ContentSourceName: 'Source Col',
                    AuthorityTier: 'Bylaws',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Vectorized Entity', ConceptType: 'Process', Synonyms: [] },
                        { CanonicalName: 'Vectorized Entities', ConceptType: 'Process', Synonyms: [] },
                    ],
                    Edges: [],
                },
            ]);
            expect(() => ScoreGoldSetExtraction(collidingGoldCorpus, { ExtractorName: 'Empty', Documents: [] })).toThrow(
                'Gold concept collision',
            );
        });
    });

    describe('Type safety & MJ code quality invariants', () => {
        it('contains zero explicit `any` types and zero BaseEntity .Get()/.Set() calls in gold-set modules', () => {
            const evalDir = join(__dirname, '..', '..', '..', 'evaluation', 'gold-set');
            for (const fileName of ['GoldSetTypes.ts', 'EquivalenceResolver.ts', 'GoldSetScorer.ts', 'index.ts']) {
                const source = readFileSync(join(evalDir, fileName), 'utf8');
                expect(source).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
                expect(source).not.toMatch(/\.Get\s*\(|\.Set\s*\(/);
                expect(source).not.toMatch(/as\s+unknown\b/);
            }
        });
    });
});
