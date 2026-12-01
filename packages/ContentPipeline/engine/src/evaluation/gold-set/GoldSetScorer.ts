/**
 * @fileoverview Deterministic Gold-Set Extraction Scorer & Wave 0 Baseline Runner (MJ 6997 / Slice 0.5).
 *
 * Computes post-synonym and transitive `Same As` resolved precision, recall, and F1 separately
 * for concepts (canonical identity + type) and edges (resolved source, edge type, resolved target,
 * treating undirected edge types such as `RelatedTo` symmetrically), along with per-document
 * diagnostic diffs, domain breakdowns, baseline snapshot generation, and candidate-vs-baseline
 * comparison helpers.
 *
 * Gold concepts and gold edges are resolved and counted strictly from gold labels BEFORE any
 * candidate synonyms or candidate `Same As` links are evaluated, preventing a candidate from
 * collapsing distinct gold concepts into one class to inflate its score.
 *
 * @module @memberjunction/content-pipeline
 */

import {
    EquivalenceResolver,
    IsSameAsEdgeType,
    NormalizeConceptSurfaceLabel,
    NormalizeEdgeTypeLabel,
    type BuiltEquivalenceIndex,
    type SurfaceNormalizationVersion,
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
    GoldSameAsLink,
    GoldSetCorpus,
    GoldSetDomain,
    GoldSetScoreReport,
    GoldSetScorerOptions,
    MacroPrecisionRecallF1,
    MetricDelta,
    NameMatchedTypeDiffersItem,
    NameMatchedTypeDiffersReport,
    PrecisionRecallF1,
    ResolvedGoldSetScorerOptions,
    Wave0BaselineSnapshot,
} from './GoldSetTypes.js';

/** Semantic version of the deterministic gold-set scorer algorithm (D73: singular/plural + arrow-to-"to" + NameMatchedTypeDiffers). */
export const GOLD_SET_SCORER_VERSION = '1.4.0';

/** Precision rounding factor (4 decimal places = 10_000) for deterministic floating-point stability across runtimes. */
const METRIC_ROUNDING_SCALE = 10_000;

/**
 * Edge types declared undirected (`IsDirected = false`) in `metadata/graph-edge-types/.graph-edge-types.json`.
 * Scored symmetrically regardless of `RequireExactEdgeDirection` so reversed undirected edges are not double-penalized.
 */
const UNDIRECTED_NORMALIZED_EDGE_TYPES: ReadonlySet<string> = new Set([
    NormalizeEdgeTypeLabel('RelatedTo'),
    NormalizeEdgeTypeLabel('SharesConceptWith'),
    NormalizeEdgeTypeLabel('Same As'),
]);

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
 * Evaluates a candidate extraction run against a {@link GoldSetCorpus},
 * resolving gold synonyms and transitive `Same As` equivalence classes from gold labels alone
 * prior to scoring candidate predictions.
 */
export function ScoreGoldSetExtraction(
    corpus: GoldSetCorpus,
    candidate: CandidateExtractionSet,
    options: GoldSetScorerOptions = {},
): GoldSetScoreReport {
    const resolvedOptions = ResolveGoldSetScorerOptions(options);
    const normalizationVersion: SurfaceNormalizationVersion =
        options.PinnedScorerVersion ??
        (options.LegacyScorerVersion === '1.3.0' ? '1.3.0' : '1.4.0');
    const effectiveScorerVersion =
        options.PinnedScorerVersion ??
        (normalizationVersion === '1.3.0' ? '1.3.0' : GOLD_SET_SCORER_VERSION);
    const candidateByDocID = new Map<string, CandidateDocumentExtraction>();
    for (const docExtraction of candidate.Documents) {
        candidateByDocID.set(docExtraction.DocumentID, docExtraction);
    }

    const perDocument: DocumentScoreReport[] = [];
    const allCollisions: EquivalenceCollision[] = [];
    const allTypeDiffersItems: NameMatchedTypeDiffersItem[] = [];
    const distinctUnmatchedGoldKeysWithTypeDiffers = new Set<string>();

    for (const goldDoc of corpus.Documents) {
        const candDoc = candidateByDocID.get(goldDoc.DocumentID);
        const docReport = scoreSingleDocument(
            goldDoc,
            candDoc,
            corpus.GlobalSameAsLinks ?? [],
            candidate.GlobalSameAsLinks ?? [],
            resolvedOptions,
            normalizationVersion,
        );
        perDocument.push(docReport);
        allCollisions.push(...docReport.Diagnostics.EquivalenceCollisions);
        collectDocumentNameMatchedTypeDiffers(
            goldDoc,
            docReport,
            normalizationVersion,
            allTypeDiffersItems,
            distinctUnmatchedGoldKeysWithTypeDiffers,
        );
    }

    const microConceptMetrics = aggregateMicroMetrics(perDocument.map((d) => d.ConceptMetrics));
    const macroConceptMetrics = aggregateMacroMetrics(perDocument.map((d) => d.ConceptMetrics));
    const microEdgeMetrics = aggregateMicroMetrics(perDocument.map((d) => d.EdgeMetrics));
    const macroEdgeMetrics = aggregateMacroMetrics(perDocument.map((d) => d.EdgeMetrics));
    const domainBreakdown = buildDomainBreakdown(perDocument);
    const nameMatchedTypeDiffers: NameMatchedTypeDiffersReport = {
        Count: distinctUnmatchedGoldKeysWithTypeDiffers.size,
        Items: allTypeDiffersItems,
    };

    return {
        ScorerVersion: effectiveScorerVersion,
        CorpusName: corpus.CorpusName,
        CorpusVersion: corpus.Version,
        ...(corpus.Provenance ? { Provenance: corpus.Provenance } : {}),
        ExtractorName: candidate.ExtractorName,
        DocumentCount: perDocument.length,
        Options: resolvedOptions,
        MicroConceptMetrics: microConceptMetrics,
        MacroConceptMetrics: macroConceptMetrics,
        MicroEdgeMetrics: microEdgeMetrics,
        MacroEdgeMetrics: macroEdgeMetrics,
        NameMatchedTypeDiffers: nameMatchedTypeDiffers,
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
        ...(report.Provenance ? { Provenance: report.Provenance } : {}),
        ExtractorName: report.ExtractorName,
        DocumentCount: report.DocumentCount,
        CollisionCount: report.EquivalenceCollisions.length,
        Options: report.Options,
        MicroConceptMetrics: report.MicroConceptMetrics,
        MacroConceptMetrics: report.MacroConceptMetrics,
        MicroEdgeMetrics: report.MicroEdgeMetrics,
        MacroEdgeMetrics: report.MacroEdgeMetrics,
        NameMatchedTypeDiffers: report.NameMatchedTypeDiffers,
        DomainBreakdown: report.DomainBreakdown,
        EquivalenceCollisions: report.EquivalenceCollisions,
        PerDocumentSummary: report.PerDocument.map((doc) => ({
            DocumentID: doc.DocumentID,
            Domain: doc.Domain,
            ConceptMetrics: doc.ConceptMetrics,
            EdgeMetrics: doc.EdgeMetrics,
            CollisionCount: doc.Diagnostics.EquivalenceCollisions.length,
            EquivalenceCollisions: doc.Diagnostics.EquivalenceCollisions,
            PredictedConcepts: doc.PredictedConcepts,
            PredictedEdges: doc.PredictedEdges,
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

interface CandidateResolutionContext {
    readonly ResolveLabel: (rawLabel: string) => string;
    readonly Collisions: readonly EquivalenceCollision[];
}

function buildGoldEquivalenceIndex(
    goldDoc: GoldDocumentFixture,
    corpusGlobalSameAs: readonly GoldSameAsLink[],
    normalizationVersion: SurfaceNormalizationVersion,
): BuiltEquivalenceIndex {
    const goldResolver = new EquivalenceResolver(normalizationVersion);
    for (const goldConcept of goldDoc.Concepts) {
        goldResolver.AddGoldConcept(goldConcept);
    }
    for (const link of corpusGlobalSameAs) {
        goldResolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const link of goldDoc.SameAsLinks ?? []) {
        goldResolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    return goldResolver.BuildIndex(goldDoc.DocumentID);
}

/**
 * Evaluates candidate synonyms and candidate `Same As` links WITHOUT mutating the gold index.
 *
 * If a candidate component bridges two or more distinct gold canonical keys, an
 * {@link EquivalenceCollision} is emitted and the colliding members are NOT collapsed onto
 * a gold concept (preventing a candidate from scoring 1.0 by asserting `Same As` across every gold concept).
 */
function buildCandidateResolutionContext(
    goldIndex: BuiltEquivalenceIndex,
    goldDoc: GoldDocumentFixture,
    candDoc: CandidateDocumentExtraction | undefined,
    candidateGlobalSameAs: readonly GoldSameAsLink[],
    normalizationVersion: SurfaceNormalizationVersion,
): CandidateResolutionContext {
    const candidateResolver = new EquivalenceResolver(normalizationVersion);
    for (const link of candidateGlobalSameAs) {
        candidateResolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const link of candDoc?.SameAsLinks ?? []) {
        candidateResolver.AddSameAsLink(link.LeftName, link.RightName);
    }
    for (const extConcept of candDoc?.Concepts ?? []) {
        candidateResolver.AddExtractedConcept(extConcept);
    }
    for (const extEdge of candDoc?.Edges ?? []) {
        candidateResolver.AddEdgeIfSameAs(extEdge);
    }

    const candidateIndex = candidateResolver.BuildIndex(goldDoc.DocumentID);
    const goldLabelByKey = new Map<string, string>();
    for (const cls of goldIndex.Classes) {
        if (cls.GoldCanonicalKeys.length > 0) {
            goldLabelByKey.set(cls.CanonicalKey, cls.CanonicalLabel);
        }
    }

    const collisions: EquivalenceCollision[] = [...goldIndex.Collisions];
    const memberToCanonicalKey = new Map<string, string>();

    for (const candClass of candidateIndex.Classes) {
        const touchedGoldKeys = new Set<string>();
        for (const member of candClass.Members) {
            const goldResolved = goldIndex.Resolve(member);
            if (goldResolved.IsGoldKnown) {
                touchedGoldKeys.add(goldResolved.CanonicalKey);
            }
        }

        if (touchedGoldKeys.size > 1) {
            const sortedGoldKeys = Array.from(touchedGoldKeys).sort((a, b) => a.localeCompare(b));
            const collidingLabels = sortedGoldKeys.map((k) => goldLabelByKey.get(k) ?? k);
            collisions.push({
                DocumentID: goldDoc.DocumentID,
                ComponentCanonicalKey: sortedGoldKeys[0],
                CollidingGoldConcepts: collidingLabels,
                MemberLabels: candClass.Members,
                Message:
                    `Candidate equivalence collision in document '${goldDoc.DocumentID}': ` +
                    `candidate Same As / synonyms illegally bridged distinct gold concepts [${collidingLabels.join(', ')}]`,
            });
            // Refuse to map any colliding candidate member to a gold key
            const collisionKey = `__collision__::${candClass.CanonicalKey}`;
            for (const member of candClass.Members) {
                memberToCanonicalKey.set(member, collisionKey);
            }
        } else if (touchedGoldKeys.size === 1) {
            const singleGoldKey = Array.from(touchedGoldKeys)[0];
            for (const member of candClass.Members) {
                memberToCanonicalKey.set(member, singleGoldKey);
            }
        } else {
            for (const member of candClass.Members) {
                memberToCanonicalKey.set(member, candClass.CanonicalKey);
            }
        }
    }

    collisions.sort((a, b) => a.ComponentCanonicalKey.localeCompare(b.ComponentCanonicalKey));

    return {
        Collisions: collisions,
        ResolveLabel: (rawLabel: string): string => {
            const directGold = goldIndex.Resolve(rawLabel);
            if (directGold.IsGoldKnown) {
                return directGold.CanonicalKey;
            }
            const normalized = NormalizeConceptSurfaceLabel(rawLabel, normalizationVersion);
            const fromCandidate = memberToCanonicalKey.get(normalized);
            if (fromCandidate !== undefined && !fromCandidate.startsWith('__collision__::')) {
                return fromCandidate;
            }
            return normalized;
        },
    };
}

interface ConceptScoringResult {
    readonly Metrics: PrecisionRecallF1;
    readonly MatchedConceptKeys: readonly string[];
    readonly MissedGoldConcepts: readonly GoldConcept[];
    readonly UnmatchedPredictedConcepts: readonly ExtractedConcept[];
    readonly TypeMismatches: readonly ConceptTypeMismatch[];
}

function scoreDocumentConcepts(
    goldDoc: GoldDocumentFixture,
    candDoc: CandidateDocumentExtraction | undefined,
    goldIndex: BuiltEquivalenceIndex,
    candidateResolution: CandidateResolutionContext,
    options: ResolvedGoldSetScorerOptions,
): ConceptScoringResult {
    // 1. Resolve & count gold concepts strictly from goldIndex BEFORE candidate predictions
    const goldConceptMap = new Map<string, GoldConcept>();
    const goldTypesByCanonicalKey = new Map<string, Set<string>>();
    for (const gold of goldDoc.Concepts) {
        const resolved = goldIndex.Resolve(gold.CanonicalName);
        const key = buildConceptKey(resolved.CanonicalKey, gold.ConceptType, options.MatchTypeOnConcepts);
        const existingGold = goldConceptMap.get(key);
        if (existingGold) {
            throw new Error(
                `Gold concept collision in document '${goldDoc.DocumentID}': '${gold.CanonicalName}' (${gold.ConceptType}) collides with '${existingGold.CanonicalName}' (${existingGold.ConceptType}) under normalized key '${key}' (Finding 208).`,
            );
        }
        goldConceptMap.set(key, gold);
        let typeSet = goldTypesByCanonicalKey.get(resolved.CanonicalKey);
        if (!typeSet) {
            typeSet = new Set<string>();
            goldTypesByCanonicalKey.set(resolved.CanonicalKey, typeSet);
        }
        typeSet.add(gold.ConceptType);
    }

    // 2. One-to-one concept matching: each predicted concept matches at most one gold concept
    //    and each gold concept matches at most one predicted concept. Collisions are counted and
    //    reported in EquivalenceCollisions rather than zeroing the entire document.
    const predictedConceptMap = new Map<string, ExtractedConcept>();
    const typeMismatches: ConceptTypeMismatch[] = [];
    for (const ext of candDoc?.Concepts ?? []) {
        const resolvedKey = candidateResolution.ResolveLabel(ext.Name);
        const key = buildConceptKey(resolvedKey, ext.ConceptType, options.MatchTypeOnConcepts);
        if (!predictedConceptMap.has(key)) {
            predictedConceptMap.set(key, ext);
        }
        if (options.MatchTypeOnConcepts) {
            const expectedTypes = goldTypesByCanonicalKey.get(resolvedKey);
            if (expectedTypes && !expectedTypes.has(ext.ConceptType)) {
                const firstExpected = Array.from(expectedTypes).sort()[0];
                typeMismatches.push({
                    CanonicalKey: resolvedKey,
                    GoldConceptType: firstExpected as GoldConcept['ConceptType'],
                    PredictedConceptType: ext.ConceptType,
                    PredictedRawName: ext.Name,
                });
            }
        }
    }

    const matchedGoldKeys = new Set<string>();
    const matchedPredictedKeys = new Set<string>();
    for (const [predKey] of predictedConceptMap) {
        if (goldConceptMap.has(predKey) && !matchedGoldKeys.has(predKey)) {
            matchedGoldKeys.add(predKey);
            matchedPredictedKeys.add(predKey);
        }
    }

    const missedGoldConcepts: GoldConcept[] = [];
    for (const [key, gold] of goldConceptMap) {
        if (!matchedGoldKeys.has(key)) {
            missedGoldConcepts.push(gold);
        }
    }
    const unmatchedPredictedConcepts: ExtractedConcept[] = [];
    for (const [key, ext] of predictedConceptMap) {
        if (!matchedPredictedKeys.has(key)) {
            unmatchedPredictedConcepts.push(ext);
        }
    }

    return {
        Metrics: ComputePrecisionRecallF1(
            matchedGoldKeys.size,
            unmatchedPredictedConcepts.length,
            missedGoldConcepts.length,
        ),
        MatchedConceptKeys: Array.from(matchedGoldKeys).sort(),
        MissedGoldConcepts: missedGoldConcepts,
        UnmatchedPredictedConcepts: unmatchedPredictedConcepts,
        TypeMismatches: typeMismatches,
    };
}

interface EdgeScoringResult {
    readonly Metrics: PrecisionRecallF1;
    readonly MatchedEdgeKeys: readonly string[];
    readonly MissedGoldEdges: readonly GoldEdge[];
    readonly UnmatchedPredictedEdges: readonly ExtractedEdge[];
    readonly CollapsedSelfLoopEdges: readonly ExtractedEdge[];
}

function scoreDocumentEdges(
    goldDoc: GoldDocumentFixture,
    candDoc: CandidateDocumentExtraction | undefined,
    goldIndex: BuiltEquivalenceIndex,
    candidateResolution: CandidateResolutionContext,
    options: ResolvedGoldSetScorerOptions,
): EdgeScoringResult {
    const excludedEdgeTypes = new Set(options.ExcludeProvenanceEdgeTypes);
    const goldEdgeMap = new Map<string, GoldEdge>();
    for (const goldEdge of goldDoc.Edges) {
        if (shouldSkipEdge(goldEdge.EdgeTypeName, options, excludedEdgeTypes)) {
            continue;
        }
        const key = buildEdgeKey(
            goldIndex.Resolve(goldEdge.SourceName).CanonicalKey,
            goldEdge.EdgeTypeName,
            goldIndex.Resolve(goldEdge.TargetName).CanonicalKey,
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
        const sourceKey = candidateResolution.ResolveLabel(extEdge.SourceName);
        const targetKey = candidateResolution.ResolveLabel(extEdge.TargetName);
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

    return {
        Metrics: ComputePrecisionRecallF1(
            matchedEdgeKeys.length,
            unmatchedPredictedEdges.length,
            missedGoldEdges.length,
        ),
        MatchedEdgeKeys: matchedEdgeKeys.sort(),
        MissedGoldEdges: missedGoldEdges,
        UnmatchedPredictedEdges: unmatchedPredictedEdges,
        CollapsedSelfLoopEdges: collapsedSelfLoopEdges,
    };
}

function scoreSingleDocument(
    goldDoc: GoldDocumentFixture,
    candDoc: CandidateDocumentExtraction | undefined,
    corpusGlobalSameAs: readonly GoldSameAsLink[],
    candidateGlobalSameAs: readonly GoldSameAsLink[],
    options: ResolvedGoldSetScorerOptions,
    normalizationVersion: SurfaceNormalizationVersion,
): DocumentScoreReport {
    const goldIndex = buildGoldEquivalenceIndex(goldDoc, corpusGlobalSameAs, normalizationVersion);
    const candidateResolution = buildCandidateResolutionContext(
        goldIndex,
        goldDoc,
        candDoc,
        candidateGlobalSameAs,
        normalizationVersion,
    );
    const conceptResult = scoreDocumentConcepts(goldDoc, candDoc, goldIndex, candidateResolution, options);
    const edgeResult = scoreDocumentEdges(goldDoc, candDoc, goldIndex, candidateResolution, options);
    const excludedEdgeTypes = new Set(options.ExcludeProvenanceEdgeTypes);
    const scoredPredictedEdges = (candDoc?.Edges ?? []).filter(
        (e) => !shouldSkipEdge(e.EdgeTypeName, options, excludedEdgeTypes),
    );

    return {
        DocumentID: goldDoc.DocumentID,
        Title: goldDoc.Title,
        Domain: goldDoc.Domain,
        ConceptMetrics: conceptResult.Metrics,
        EdgeMetrics: edgeResult.Metrics,
        PredictedConcepts: [...(candDoc?.Concepts ?? [])],
        PredictedEdges: scoredPredictedEdges,
        EquivalenceClasses: goldIndex.Classes,
        Diagnostics: {
            MatchedConceptKeys: conceptResult.MatchedConceptKeys,
            UnmatchedPredictedConcepts: conceptResult.UnmatchedPredictedConcepts,
            MissedGoldConcepts: conceptResult.MissedGoldConcepts,
            ConceptTypeMismatches: conceptResult.TypeMismatches,
            MatchedEdgeKeys: edgeResult.MatchedEdgeKeys,
            UnmatchedPredictedEdges: edgeResult.UnmatchedPredictedEdges,
            MissedGoldEdges: edgeResult.MissedGoldEdges,
            CollapsedSelfLoopEdges: edgeResult.CollapsedSelfLoopEdges,
            EquivalenceCollisions: candidateResolution.Collisions,
        },
    };
}

function collectDocumentNameMatchedTypeDiffers(
    goldDoc: GoldDocumentFixture,
    docReport: DocumentScoreReport,
    normalizationVersion: SurfaceNormalizationVersion,
    outItems: NameMatchedTypeDiffersItem[],
    distinctUnmatchedGoldKeys: Set<string>,
): void {
    const strictlyMatchedCanonicalKeys = new Set(
        docReport.Diagnostics.MatchedConceptKeys.map((k) => {
            const sep = k.indexOf('::');
            return sep >= 0 ? k.slice(0, sep) : k;
        }),
    );
    const goldCanonicalNameByKey = new Map<string, string>();
    for (const cls of docReport.EquivalenceClasses) {
        if (cls.GoldCanonicalKeys.length > 0) {
            goldCanonicalNameByKey.set(cls.CanonicalKey, cls.CanonicalLabel);
        }
    }
    for (const gold of goldDoc.Concepts) {
        const key = NormalizeConceptSurfaceLabel(gold.CanonicalName, normalizationVersion);
        if (!goldCanonicalNameByKey.has(key)) {
            goldCanonicalNameByKey.set(key, gold.CanonicalName);
        }
    }
    const seenEntries = new Set<string>();
    for (const mismatch of docReport.Diagnostics.ConceptTypeMismatches) {
        if (strictlyMatchedCanonicalKeys.has(mismatch.CanonicalKey)) {
            continue;
        }
        const entryKey = `${goldDoc.DocumentID}::${mismatch.CanonicalKey}::${mismatch.PredictedConceptType}::${mismatch.PredictedRawName}`;
        if (seenEntries.has(entryKey)) {
            continue;
        }
        seenEntries.add(entryKey);
        distinctUnmatchedGoldKeys.add(`${goldDoc.DocumentID}::${mismatch.CanonicalKey}`);
        outItems.push({
            DocumentID: goldDoc.DocumentID,
            GoldCanonicalName: goldCanonicalNameByKey.get(mismatch.CanonicalKey) ?? mismatch.CanonicalKey,
            ...mismatch,
        });
    }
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
    if (requireExactDirection && !UNDIRECTED_NORMALIZED_EDGE_TYPES.has(predKey)) {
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
