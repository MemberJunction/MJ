/**
 * @fileoverview Deterministic Gold-Set Extraction Scorer & Wave 0 Baseline Runner (MJ 6997 / Slice 0.5).
 *
 * Computes post-synonym and transitive `Same As` resolved precision, recall, and F1 separately
 * for concepts (canonical identity + type) and directed edges (resolved source, edge type, resolved target),
 * along with per-document diagnostic diffs, domain breakdowns, baseline snapshot generation, and
 * candidate-vs-baseline comparison helpers.
 *
 * @module @memberjunction/content-pipeline
 */

import {
    ClusterContentIntoConceptSeeds,
    type ContentChunkSeedInput,
    type GraphAuthorityTierDescriptor,
    type GraphConceptTypeDescriptor,
} from '@memberjunction/content-pipeline-base';
import { DeterministicConceptSynthesizer } from '../../ManagedPromptConceptSynthesizer.js';
import {
    EquivalenceResolver,
    IsSameAsEdgeType,
    NormalizeEdgeTypeLabel,
} from './EquivalenceResolver.js';
import type {
    BaselineComparisonReport,
    CandidateDocumentExtraction,
    CandidateExtractionSet,
    ConceptTypeMismatch,
    DocumentScoreReport,
    DomainScoreSummary,
    EquivalenceCollision,
    ExtractedConcept,
    ExtractedEdge,
    GoldConcept,
    GoldDocumentFixture,
    GoldEdge,
    GoldSetCorpus,
    GoldSetDomain,
    GoldSetScoreReport,
    GoldSetScorerOptions,
    MacroPrecisionRecallF1,
    MetricDelta,
    PrecisionRecallF1,
    ResolvedGoldSetScorerOptions,
    Wave0BaselineSnapshot,
} from './GoldSetTypes.js';

/** Semantic version of the deterministic gold-set scorer algorithm. */
export const GOLD_SET_SCORER_VERSION = '1.0.0';

/** Precision rounding factor (4 decimal places = 10_000) for deterministic floating-point stability across runtimes. */
const METRIC_ROUNDING_SCALE = 10_000;

/** Default concept type descriptors matching seeded `MJ: Graph Concept Types` ranks for deterministic extraction. */
const DEFAULT_CONCEPT_TYPE_DESCRIPTORS: readonly GraphConceptTypeDescriptor[] = [
    { ID: 'gct-policy', Name: 'Policy', Rank: 10 },
    { ID: 'gct-metric', Name: 'Metric', Rank: 20 },
    { ID: 'gct-process', Name: 'Process', Rank: 30 },
    { ID: 'gct-role', Name: 'Role', Rank: 40 },
    { ID: 'gct-domain', Name: 'Domain', Rank: 50 },
    { ID: 'gct-term', Name: 'Term', Rank: 60 },
];

/** Default authority tier descriptors matching seeded `MJ: Graph Authority Tiers` ranks for deterministic extraction. */
const DEFAULT_AUTHORITY_TIER_DESCRIPTORS: readonly GraphAuthorityTierDescriptor[] = [
    { ID: 'gat-bylaws', Name: 'Bylaws', Rank: 100 },
    { ID: 'gat-board', Name: 'BoardPolicy', Rank: 80 },
    { ID: 'gat-sop', Name: 'ExecutiveSOP', Rank: 60 },
    { ID: 'gat-dept', Name: 'DepartmentPractice', Rank: 40 },
    { ID: 'gat-ref', Name: 'Reference', Rank: 20 },
    { ID: 'gat-inferred', Name: 'Inferred', Rank: 10 },
];

/** Rounds a floating-point metric deterministically to 4 decimal places. */
function roundMetric(value: number): number {
    return Math.round(value * METRIC_ROUNDING_SCALE) / METRIC_ROUNDING_SCALE;
}

/**
 * Computes Precision, Recall, and F1 from confusion counts.
 *
 * When both gold and predicted sets are empty (`TP=0, FP=0, FN=0`), returns `1` for P/R/F1
 * (vacuously exact empty agreement). When one side is empty and the other is non-empty,
 * returns `0` without dividing by zero.
 */
export function ComputePrecisionRecallF1(
    truePositives: number,
    falsePositives: number,
    falseNegatives: number,
): PrecisionRecallF1 {
    const goldCount = truePositives + falseNegatives;
    const predictedCount = truePositives + falsePositives;

    if (goldCount === 0 && predictedCount === 0) {
        return {
            TruePositives: 0,
            FalsePositives: 0,
            FalseNegatives: 0,
            GoldCount: 0,
            PredictedCount: 0,
            Precision: 1,
            Recall: 1,
            F1: 1,
        };
    }

    const precision = predictedCount === 0 ? 0 : truePositives / predictedCount;
    const recall = goldCount === 0 ? 0 : truePositives / goldCount;
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

    return {
        TruePositives: truePositives,
        FalsePositives: falsePositives,
        FalseNegatives: falseNegatives,
        GoldCount: goldCount,
        PredictedCount: predictedCount,
        Precision: roundMetric(precision),
        Recall: roundMetric(recall),
        F1: roundMetric(f1),
    };
}

/** Resolves optional scorer settings to explicit deterministic defaults. */
export function ResolveGoldSetScorerOptions(
    options: GoldSetScorerOptions = {},
): ResolvedGoldSetScorerOptions {
    return {
        MatchTypeOnConcepts: options.MatchTypeOnConcepts ?? true,
        IncludeSelfLoopsAfterCollapse: options.IncludeSelfLoopsAfterCollapse ?? false,
        RequireExactEdgeDirection: options.RequireExactEdgeDirection ?? true,
        ExcludeSameAsFromScoredEdges: options.ExcludeSameAsFromScoredEdges ?? true,
        ExcludeProvenanceEdgeTypes: [...(options.ExcludeProvenanceEdgeTypes ?? [])].map(
            NormalizeEdgeTypeLabel,
        ),
    };
}

/**
 * Evaluates a candidate extraction run against a hand-labeled {@link GoldSetCorpus},
 * resolving synonyms and transitive `Same As` equivalence classes prior to set comparison.
 */
export function ScoreGoldSetExtraction(
    corpus: GoldSetCorpus,
    candidate: CandidateExtractionSet,
    options: GoldSetScorerOptions = {},
): GoldSetScoreReport {
    const resolvedOptions = ResolveGoldSetScorerOptions(options);
    const candidateByDocID = new Map<string, CandidateDocumentExtraction>();
    for (const docExtraction of candidate.Documents) {
        candidateByDocID.set(docExtraction.DocumentID, docExtraction);
    }

    const perDocument: DocumentScoreReport[] = [];
    const allCollisions: EquivalenceCollision[] = [];

    for (const goldDoc of corpus.Documents) {
        const candDoc = candidateByDocID.get(goldDoc.DocumentID);
        const docReport = scoreSingleDocument(
            goldDoc,
            candDoc,
            corpus.GlobalSameAsLinks ?? [],
            candidate.GlobalSameAsLinks ?? [],
            resolvedOptions,
        );
        perDocument.push(docReport);
        allCollisions.push(...docReport.Diagnostics.EquivalenceCollisions);
    }

    const microConceptMetrics = aggregateMicroMetrics(perDocument.map((d) => d.ConceptMetrics));
    const macroConceptMetrics = aggregateMacroMetrics(perDocument.map((d) => d.ConceptMetrics));
    const microEdgeMetrics = aggregateMicroMetrics(perDocument.map((d) => d.EdgeMetrics));
    const macroEdgeMetrics = aggregateMacroMetrics(perDocument.map((d) => d.EdgeMetrics));
    const domainBreakdown = buildDomainBreakdown(perDocument);

    return {
        ScorerVersion: GOLD_SET_SCORER_VERSION,
        CorpusName: corpus.CorpusName,
        CorpusVersion: corpus.Version,
        ExtractorName: candidate.ExtractorName,
        DocumentCount: perDocument.length,
        Options: resolvedOptions,
        MicroConceptMetrics: microConceptMetrics,
        MacroConceptMetrics: macroConceptMetrics,
        MicroEdgeMetrics: microEdgeMetrics,
        MacroEdgeMetrics: macroEdgeMetrics,
        DomainBreakdown: domainBreakdown,
        PerDocument: perDocument,
        EquivalenceCollisions: allCollisions,
    };
}

/** Builds a serializable Wave 0 baseline snapshot from a {@link GoldSetScoreReport}. */
export function CreateWave0BaselineSnapshot(report: GoldSetScoreReport): Wave0BaselineSnapshot {
    return {
        SchemaVersion: 'canon-gold-set-baseline/v1',
        ScorerVersion: report.ScorerVersion,
        CorpusName: report.CorpusName,
        CorpusVersion: report.CorpusVersion,
        ExtractorName: report.ExtractorName,
        DocumentCount: report.DocumentCount,
        Options: report.Options,
        MicroConceptMetrics: report.MicroConceptMetrics,
        MacroConceptMetrics: report.MacroConceptMetrics,
        MicroEdgeMetrics: report.MicroEdgeMetrics,
        MacroEdgeMetrics: report.MacroEdgeMetrics,
        DomainBreakdown: report.DomainBreakdown,
        PerDocumentSummary: report.PerDocument.map((doc) => ({
            DocumentID: doc.DocumentID,
            Domain: doc.Domain,
            ConceptMetrics: doc.ConceptMetrics,
            EdgeMetrics: doc.EdgeMetrics,
        })),
    };
}

/**
 * Compares a candidate {@link GoldSetScoreReport} against a saved {@link Wave0BaselineSnapshot}
 * to surface micro/macro precision, recall, and F1 deltas plus per-document regressions/improvements.
 */
export function CompareAgainstBaseline(
    candidate: GoldSetScoreReport,
    baseline: Wave0BaselineSnapshot,
): BaselineComparisonReport {
    const baseDocByID = new Map(baseline.PerDocumentSummary.map((d) => [d.DocumentID, d]));
    const improvedDocuments: string[] = [];
    const regressedDocuments: string[] = [];
    const unchangedDocuments: string[] = [];

    for (const doc of candidate.PerDocument) {
        const baseDoc = baseDocByID.get(doc.DocumentID);
        if (!baseDoc) {
            continue;
        }
        const candScore = doc.ConceptMetrics.F1 + doc.EdgeMetrics.F1;
        const baseScore = baseDoc.ConceptMetrics.F1 + baseDoc.EdgeMetrics.F1;
        const diff = roundMetric(candScore - baseScore);
        if (diff > 0) {
            improvedDocuments.push(doc.DocumentID);
        } else if (diff < 0) {
            regressedDocuments.push(doc.DocumentID);
        } else {
            unchangedDocuments.push(doc.DocumentID);
        }
    }

    return {
        BaselineExtractorName: baseline.ExtractorName,
        CandidateExtractorName: candidate.ExtractorName,
        MicroConceptDelta: computeMetricDelta(candidate.MicroConceptMetrics, baseline.MicroConceptMetrics),
        MacroConceptDelta: computeMetricDelta(candidate.MacroConceptMetrics, baseline.MacroConceptMetrics),
        MicroEdgeDelta: computeMetricDelta(candidate.MicroEdgeMetrics, baseline.MicroEdgeMetrics),
        MacroEdgeDelta: computeMetricDelta(candidate.MacroEdgeMetrics, baseline.MacroEdgeMetrics),
        ImprovedDocuments: improvedDocuments,
        RegressedDocuments: regressedDocuments,
        UnchangedDocuments: unchangedDocuments,
    };
}

/**
 * Runs MJ's Wave 0 deterministic Canon extraction pipeline (`ClusterContentIntoConceptSeeds` +
 * `DeterministicConceptSynthesizer`) offline across every document in a {@link GoldSetCorpus}
 * to produce a reproducible candidate extraction set for baseline scoring.
 */
export function RunWave0DeterministicExtraction(corpus: GoldSetCorpus): CandidateExtractionSet {
    const synthesizer = new DeterministicConceptSynthesizer();
    const documents: CandidateDocumentExtraction[] = [];

    for (const fixture of corpus.Documents) {
        documents.push(extractSingleFixtureDeterministically(fixture, synthesizer));
    }

    return {
        ExtractorName: 'Wave0-DeterministicConceptSynthesizer',
        Documents: documents,
        GlobalSameAsLinks: [],
    };
}

function extractSingleFixtureDeterministically(
    fixture: GoldDocumentFixture,
    synthesizer: DeterministicConceptSynthesizer,
): CandidateDocumentExtraction {
    const chunks: ContentChunkSeedInput[] = fixture.Chunks.map((chunk) => ({
        ChunkID: chunk.ChunkID,
        ContentItemID: fixture.DocumentID,
        ContentSourceID: fixture.ContentSourceID,
        ContentItemTitle: fixture.Title,
        HeadingPath: chunk.HeadingPath,
        Text: chunk.Text,
        Tags: chunk.Tags,
        AuthorityTier: chunk.AuthorityTier,
        Sequence: chunk.Sequence,
    }));

    const clustering = ClusterContentIntoConceptSeeds(chunks, fixture.ExistingConcepts ?? [], {
        taxonomyMode: 'propose-only',
        conceptMatchThreshold: 0.82,
        groundingTargets: fixture.GroundingTargets ?? [],
        conceptTypes: DEFAULT_CONCEPT_TYPE_DESCRIPTORS,
        authorityTiers: DEFAULT_AUTHORITY_TIER_DESCRIPTORS,
    });

    const targetNameByID = new Map<string, string>();
    for (const target of fixture.GroundingTargets ?? []) {
        targetNameByID.set(target.RecordID, target.Name);
    }
    const existingNameByID = new Map<string, string>();
    for (const existing of fixture.ExistingConcepts ?? []) {
        existingNameByID.set(existing.ConceptID, existing.Name);
    }

    const concepts: ExtractedConcept[] = [];
    const edges: ExtractedEdge[] = [];

    for (const cluster of clustering.Clusters) {
        const result = synthesizer.SynthesizeDeterministically({
            GraphID: 'gold-set-wave0-eval',
            OverlayConfig: {
                EnableGraphOverlay: true,
                GraphID: 'gold-set-wave0-eval',
                TargetGraphType: 'Canon',
                IsCanon: true,
                ConceptTaxonomyMode: 'propose-only',
                AuthorityTier: fixture.AuthorityTier,
                AuthorityTierID: null,
                GroundingMode: 'full-canon',
                ConceptMatchThreshold: 0.82,
                MaxNewConceptsPerRun: null,
                SynthesizerKey: 'Deterministic',
            },
            SeedCluster: cluster,
            AuthorityTiers: DEFAULT_AUTHORITY_TIER_DESCRIPTORS,
            ContextUser: {} as never,
            Provider: {} as never,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
        });

        if (result.Concept) {
            concepts.push({
                Name: result.Concept.Name,
                ConceptType: result.Concept.ConceptType,
                Synonyms: result.Concept.Synonyms,
                Status: 'Proposed',
                Origin: 'Inferred',
            });
        }

        for (const edge of result.Edges) {
            edges.push({
                SourceName: resolveSynthesizedRecordName(edge.SourceRecordID, targetNameByID, existingNameByID),
                EdgeTypeName: edge.EdgeTypeName,
                TargetName: resolveSynthesizedRecordName(edge.TargetRecordID, targetNameByID, existingNameByID),
                Status: edge.EdgeTypeName === 'Contradicts' ? 'Proposed' : 'Proposed',
                Origin: edge.Origin ?? 'Inferred',
            });
        }
    }

    return {
        DocumentID: fixture.DocumentID,
        Concepts: concepts,
        Edges: edges,
        SameAsLinks: [],
    };
}

function resolveSynthesizedRecordName(
    recordID: string,
    targetNameByID: ReadonlyMap<string, string>,
    existingNameByID: ReadonlyMap<string, string>,
): string {
    if (recordID.startsWith('concept:')) {
        return recordID.slice('concept:'.length);
    }
    return targetNameByID.get(recordID) ?? existingNameByID.get(recordID) ?? recordID;
}

function scoreSingleDocument(
    goldDoc: GoldDocumentFixture,
    candDoc: CandidateDocumentExtraction | undefined,
    corpusGlobalSameAs: readonly { LeftName: string; RightName: string }[],
    candidateGlobalSameAs: readonly { LeftName: string; RightName: string }[],
    options: ResolvedGoldSetScorerOptions,
): DocumentScoreReport {
    const resolver = new EquivalenceResolver();

    for (const goldConcept of goldDoc.Concepts) {
        resolver.AddGoldConcept(goldConcept);
    }
    for (const link of corpusGlobalSameAs) {
        resolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const link of goldDoc.SameAsLinks ?? []) {
        resolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const link of candidateGlobalSameAs) {
        resolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const link of candDoc?.SameAsLinks ?? []) {
        resolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const extConcept of candDoc?.Concepts ?? []) {
        resolver.AddExtractedConcept(extConcept);
    }
    for (const extEdge of candDoc?.Edges ?? []) {
        resolver.AddEdgeIfSameAs(extEdge);
    }

    const index = resolver.BuildIndex(goldDoc.DocumentID);

    // 1. Score Concepts
    const goldConceptMap = new Map<string, GoldConcept>();
    const goldTypesByCanonicalKey = new Map<string, Set<string>>();
    for (const gold of goldDoc.Concepts) {
        const resolved = index.Resolve(gold.CanonicalName);
        const key = buildConceptKey(resolved.CanonicalKey, gold.ConceptType, options.MatchTypeOnConcepts);
        if (!goldConceptMap.has(key)) {
            goldConceptMap.set(key, gold);
        }
        let typeSet = goldTypesByCanonicalKey.get(resolved.CanonicalKey);
        if (!typeSet) {
            typeSet = new Set<string>();
            goldTypesByCanonicalKey.set(resolved.CanonicalKey, typeSet);
        }
        typeSet.add(gold.ConceptType);
    }

    const predictedConceptMap = new Map<string, ExtractedConcept>();
    const typeMismatches: ConceptTypeMismatch[] = [];
    for (const ext of candDoc?.Concepts ?? []) {
        const resolved = index.Resolve(ext.Name);
        const key = buildConceptKey(resolved.CanonicalKey, ext.ConceptType, options.MatchTypeOnConcepts);
        if (!predictedConceptMap.has(key)) {
            predictedConceptMap.set(key, ext);
        }
        if (options.MatchTypeOnConcepts) {
            const expectedTypes = goldTypesByCanonicalKey.get(resolved.CanonicalKey);
            if (expectedTypes && !expectedTypes.has(ext.ConceptType)) {
                const firstExpected = Array.from(expectedTypes).sort()[0];
                typeMismatches.push({
                    CanonicalKey: resolved.CanonicalKey,
                    GoldConceptType: firstExpected as GoldConcept['ConceptType'],
                    PredictedConceptType: ext.ConceptType,
                    PredictedRawName: ext.Name,
                });
            }
        }
    }

    const matchedConceptKeys: string[] = [];
    const missedGoldConcepts: GoldConcept[] = [];
    for (const [key, gold] of goldConceptMap) {
        if (predictedConceptMap.has(key)) {
            matchedConceptKeys.push(key);
        } else {
            missedGoldConcepts.push(gold);
        }
    }
    const unmatchedPredictedConcepts: ExtractedConcept[] = [];
    for (const [key, ext] of predictedConceptMap) {
        if (!goldConceptMap.has(key)) {
            unmatchedPredictedConcepts.push(ext);
        }
    }

    const conceptMetrics = ComputePrecisionRecallF1(
        matchedConceptKeys.length,
        unmatchedPredictedConcepts.length,
        missedGoldConcepts.length,
    );

    // 2. Score Edges
    const excludedEdgeTypes = new Set(options.ExcludeProvenanceEdgeTypes);
    const goldEdgeMap = new Map<string, GoldEdge>();
    for (const goldEdge of goldDoc.Edges) {
        if (shouldSkipEdge(goldEdge.EdgeTypeName, options, excludedEdgeTypes)) {
            continue;
        }
        const key = buildEdgeKey(
            index.Resolve(goldEdge.SourceName).CanonicalKey,
            goldEdge.EdgeTypeName,
            index.Resolve(goldEdge.TargetName).CanonicalKey,
            options.RequireExactEdgeDirection,
        );
        if (!goldEdgeMap.has(key)) {
            goldEdgeMap.set(key, goldEdge);
        }
    }

    const predictedEdgeMap = new Map<string, ExtractedEdge>();
    const collapsedSelfLoopEdges: ExtractedEdge[] = [];
    for (const extEdge of candDoc?.Edges ?? []) {
        if (shouldSkipEdge(extEdge.EdgeTypeName, options, excludedEdgeTypes)) {
            continue;
        }
        const sourceKey = index.Resolve(extEdge.SourceName).CanonicalKey;
        const targetKey = index.Resolve(extEdge.TargetName).CanonicalKey;
        const edgeKey = buildEdgeKey(
            sourceKey,
            extEdge.EdgeTypeName,
            targetKey,
            options.RequireExactEdgeDirection,
        );

        if (
            sourceKey === targetKey &&
            !options.IncludeSelfLoopsAfterCollapse &&
            !goldEdgeMap.has(edgeKey)
        ) {
            collapsedSelfLoopEdges.push(extEdge);
            continue;
        }

        if (!predictedEdgeMap.has(edgeKey)) {
            predictedEdgeMap.set(edgeKey, extEdge);
        }
    }

    const matchedEdgeKeys: string[] = [];
    const missedGoldEdges: GoldEdge[] = [];
    for (const [key, goldEdge] of goldEdgeMap) {
        if (predictedEdgeMap.has(key)) {
            matchedEdgeKeys.push(key);
        } else {
            missedGoldEdges.push(goldEdge);
        }
    }
    const unmatchedPredictedEdges: ExtractedEdge[] = [];
    for (const [key, extEdge] of predictedEdgeMap) {
        if (!goldEdgeMap.has(key)) {
            unmatchedPredictedEdges.push(extEdge);
        }
    }

    const edgeMetrics = ComputePrecisionRecallF1(
        matchedEdgeKeys.length,
        unmatchedPredictedEdges.length,
        missedGoldEdges.length,
    );

    return {
        DocumentID: goldDoc.DocumentID,
        Title: goldDoc.Title,
        Domain: goldDoc.Domain,
        ConceptMetrics: conceptMetrics,
        EdgeMetrics: edgeMetrics,
        EquivalenceClasses: index.Classes,
        Diagnostics: {
            MatchedConceptKeys: matchedConceptKeys.sort(),
            UnmatchedPredictedConcepts: unmatchedPredictedConcepts,
            MissedGoldConcepts: missedGoldConcepts,
            ConceptTypeMismatches: typeMismatches,
            MatchedEdgeKeys: matchedEdgeKeys.sort(),
            UnmatchedPredictedEdges: unmatchedPredictedEdges,
            MissedGoldEdges: missedGoldEdges,
            CollapsedSelfLoopEdges: collapsedSelfLoopEdges,
            EquivalenceCollisions: index.Collisions,
        },
    };
}

function buildConceptKey(canonicalKey: string, conceptType: string, includeType: boolean): string {
    return includeType ? `${canonicalKey}::${conceptType.trim().toLowerCase()}` : canonicalKey;
}

function buildEdgeKey(
    sourceKey: string,
    edgeTypeName: string,
    targetKey: string,
    requireExactDirection: boolean,
): string {
    const predKey = NormalizeEdgeTypeLabel(edgeTypeName);
    if (requireExactDirection) {
        return `${sourceKey}::${predKey}::${targetKey}`;
    }
    const [left, right] = [sourceKey, targetKey].sort((a, b) => a.localeCompare(b));
    return `${left}::${predKey}::${right}`;
}

function shouldSkipEdge(
    edgeTypeName: string,
    options: ResolvedGoldSetScorerOptions,
    excludedEdgeTypes: ReadonlySet<string>,
): boolean {
    if (options.ExcludeSameAsFromScoredEdges && IsSameAsEdgeType(edgeTypeName)) {
        return true;
    }
    return excludedEdgeTypes.has(NormalizeEdgeTypeLabel(edgeTypeName));
}

function aggregateMicroMetrics(items: readonly PrecisionRecallF1[]): PrecisionRecallF1 {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const item of items) {
        tp += item.TruePositives;
        fp += item.FalsePositives;
        fn += item.FalseNegatives;
    }
    return ComputePrecisionRecallF1(tp, fp, fn);
}

function aggregateMacroMetrics(items: readonly PrecisionRecallF1[]): MacroPrecisionRecallF1 {
    if (items.length === 0) {
        return { DocumentCount: 0, Precision: 1, Recall: 1, F1: 1 };
    }
    let pSum = 0;
    let rSum = 0;
    let f1Sum = 0;
    for (const item of items) {
        pSum += item.Precision;
        rSum += item.Recall;
        f1Sum += item.F1;
    }
    return {
        DocumentCount: items.length,
        Precision: roundMetric(pSum / items.length),
        Recall: roundMetric(rSum / items.length),
        F1: roundMetric(f1Sum / items.length),
    };
}

function buildDomainBreakdown(perDocument: readonly DocumentScoreReport[]): DomainScoreSummary[] {
    const byDomain = new Map<GoldSetDomain, DocumentScoreReport[]>();
    for (const doc of perDocument) {
        let list = byDomain.get(doc.Domain);
        if (!list) {
            list = [];
            byDomain.set(doc.Domain, list);
        }
        list.push(doc);
    }

    const summaries: DomainScoreSummary[] = [];
    for (const [domain, docs] of byDomain) {
        summaries.push({
            Domain: domain,
            DocumentCount: docs.length,
            MicroConceptMetrics: aggregateMicroMetrics(docs.map((d) => d.ConceptMetrics)),
            MicroEdgeMetrics: aggregateMicroMetrics(docs.map((d) => d.EdgeMetrics)),
        });
    }
    summaries.sort((a, b) => a.Domain.localeCompare(b.Domain));
    return summaries;
}

function computeMetricDelta(
    candidate: Pick<PrecisionRecallF1, 'Precision' | 'Recall' | 'F1'>,
    baseline: Pick<PrecisionRecallF1, 'Precision' | 'Recall' | 'F1'>,
): MetricDelta {
    return {
        PrecisionDelta: roundMetric(candidate.Precision - baseline.Precision),
        RecallDelta: roundMetric(candidate.Recall - baseline.Recall),
        F1Delta: roundMetric(candidate.F1 - baseline.F1),
    };
}
