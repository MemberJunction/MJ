/**
 * @fileoverview Validates one section's model output for {@link GraphStage}, checks hidden exact-name
 * collisions via targeted name lookup (never whole-graph load), runs post-extraction semantic
 * concept matching ({@link MatchSectionConcepts}), persists what passed through
 * {@link PersistSectionResults}, and syncs newly written concept vectors into Canon's vector index
 * and `run.InRunConceptVectors`.
 *
 * @module @memberjunction/content-pipeline
 */

import { LogStatus } from '@memberjunction/core';
import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    ExtractionEvidence,
    ExtractSectionConceptsResult,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import {
    FormatConceptNotWrittenReason,
    MatchSectionConcepts,
    type IConceptResolutionModel,
} from '../graph/CanonConceptMatcher.js';
import {
    ResolveCanonicalConceptTypeName,
    type CanonEmbeddingSpend,
    type CanonSingleEmbeddingResult,
    type InRunConceptVectorEntry,
    type ScoredConceptCandidate,
} from '../graph/CanonVectorStore.js';
import {
    CANON_GRAPH_SETTING_KEYS,
    DEFAULT_CONCEPT_MATCH_CONCURRENCY,
    MAX_CONCEPT_MATCH_CONCURRENCY,
    ResolveCanonBoundedIntSetting,
} from '../BoundedConcurrency.js';
import type { CanonVectorSettings } from '../graph/CanonEmbeddingConfig.js';
import { EXTRACTION_CONTENT_ITEM_ALIAS, EXTRACTION_SECTION_ALIAS, ValidateModelExtractionOutput } from '../graph/ModelExtractionOutputValidator.js';
import type { GraphExtractionCostTracker } from './GraphExtractionCostTracker.js';
import type { IGraphOverlayStore } from './GraphStage.js';
import { PersistSectionResults } from './GraphStageConceptWriter.js';
import { type ExtractionRunState, FailSection } from './GraphStageRunState.js';
import { ResolveLayeredGraphStageSetting } from './MultiPassGraphExtractor.js';
import type { MJGraphConceptEntity } from '@memberjunction/core-entities';

interface GraphCommitObserver {
    Dirty: boolean;
}

const activeGraphCommitTails = new UUIDMap<Promise<void>>();
const activeGraphCommitObservers = new UUIDMap<Set<GraphCommitObserver>>();

function registerGraphCommitObserver(graphID: string): GraphCommitObserver {
    const observer: GraphCommitObserver = { Dirty: false };
    let observers = activeGraphCommitObservers.Get(graphID);
    if (!observers) {
        observers = new Set<GraphCommitObserver>();
        activeGraphCommitObservers.Set(graphID, observers);
    }
    observers.add(observer);
    return observer;
}

function unregisterGraphCommitObserver(graphID: string, observer: GraphCommitObserver): void {
    const observers = activeGraphCommitObservers.Get(graphID);
    if (!observers) {
        return;
    }
    observers.delete(observer);
    if (observers.size === 0) {
        activeGraphCommitObservers.Delete(graphID);
    }
}

function markConcurrentObserversDirty(graphID: string, selfObserver: GraphCommitObserver): void {
    const observers = activeGraphCommitObservers.Get(graphID);
    if (!observers) {
        return;
    }
    for (const observer of observers) {
        if (observer !== selfObserver) {
            observer.Dirty = true;
        }
    }
}

/**
 * Serializes section commits within a single process for the same `GraphID` as an optimization
 * (avoiding unnecessary unique-constraint insert failures and overlapping entity transactions);
 * cross-process/worker `UQ_GraphConcept_GraphID_Name` races are handled cleanly in
 * {@link PersistSectionResults}.
 */
async function withGraphCommitLock<T>(graphID: string, work: () => Promise<T>): Promise<T> {
    const previous = activeGraphCommitTails.Get(graphID) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
        releaseCurrent = resolve;
    });
    const nextTail = previous.then(() => current, () => current);
    activeGraphCommitTails.Set(graphID, nextTail);
    await previous.catch(() => undefined);
    try {
        return await work();
    } finally {
        releaseCurrent();
        if (activeGraphCommitTails.Get(graphID) === nextTail) {
            activeGraphCommitTails.Delete(graphID);
        }
    }
}

/**
 * Vector-space adapter used by {@link GraphStage} and {@link ValidateAndPersistSection} to fetch
 * stored chunk vectors, query concept and grounding candidates by vector similarity, run
 * post-extraction semantic concept matching, and sync newly persisted concept vectors.
 */
export interface ICanonVectorPipelineAdapter {
    readonly Settings: CanonVectorSettings;
    FetchChunkVectors(vectorRecordIDs: readonly string[]): Promise<Map<string, number[]>>;
    QueryConceptCandidates(
        graphID: string,
        vector: readonly number[],
        topK: number,
        overfetchFactor: number,
        minScore: number,
        inRunConceptVectors: ReadonlyMap<string, InRunConceptVectorEntry>,
        maxCostPerRunUSD?: number,
    ): Promise<ScoredConceptCandidate[]>;
    QueryGroundingCandidates(
        chunkVector: readonly number[],
        groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
        topK: number,
        overfetchFactor: number,
        minScore: number,
        maxCostPerRunUSD?: number,
    ): Promise<{ Selected: SchemaGroundingTarget[]; DroppedCount: number }>;
    EmbedConceptText(text: string): Promise<number[]>;
    /** Optional spend-reporting variant used by {@link ValidateAndPersistSection} so embedding spend counts toward `MaxCostPerRunUSD` (Finding 142). */
    EmbedConceptTextWithSpend?(text: string): Promise<CanonSingleEmbeddingResult>;
    /** Optional concept-text template renderer backed by `TemplateEngineServer` (Findings 147 & 159). */
    RenderConceptText?(concept: SynthesizedGraphConcept): Promise<string>;
    SyncConceptVector(
        graphID: string,
        concept: ExistingGraphConceptSeed,
        status: MJGraphConceptEntity['Status'],
        existingVector: readonly number[] | null | undefined,
        inRunConceptVectors: Map<string, InRunConceptVectorEntry>,
    ): Promise<number[] | CanonSingleEmbeddingResult>;
    readonly ResolutionModel: IConceptResolutionModel;
}

/** Lookups loaded once per item and passed to every section (small metadata tables only — zero whole-graph loads). */
export interface SectionRunInputs {
    readonly ConceptTypes: readonly GraphConceptTypeDescriptor[];
    readonly EdgeTypeRules: readonly GraphExtractionEdgeTypeRule[];
    readonly AuthorityTiers: readonly GraphAuthorityTierDescriptor[];
    /**
     * Populated ONLY when a non-DB in-memory test store is injected without a vector adapter
     * (never populated on `EntityGraphOverlayStore`).
     */
    readonly LegacyInMemoryGroundingTargets?: readonly SchemaGroundingTarget[];
}

/** One section's model answer and what the model was offered for it. */
export interface SectionAnswer {
    readonly Section: GraphExtractionSectionInput;
    readonly Result: ExtractSectionConceptsResult;
    /** Existing concepts offered for the section (each readable by every reader of its item). */
    readonly Candidates: readonly ExistingGraphConceptSeed[];
    /** Grounding targets offered for the section. */
    readonly GroundingTargets: readonly SchemaGroundingTarget[];
}

/** Optional semantic matching & spend context passed to {@link ValidateAndPersistSection}. */
export interface SectionPersistenceContext {
    readonly VectorAdapter: ICanonVectorPipelineAdapter | null;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    /** Optional per-target minimum similarity threshold override from `GraphOverlayTargetConfig.ConceptMatchThreshold`. */
    readonly ConceptMatchMinScoreOverride?: number;
    /** Optional Content Source Type configuration layer used for source-scoped stage options. */
    readonly TypeConfig?: StageContext['Configuration'];
    /** Optional Content Source configuration layer used for source-scoped stage options. */
    readonly SourceConfig?: StageContext['Configuration'];
    /** Populated ONLY for non-DB legacy in-memory test stores without `LookupConceptsByNames`. */
    readonly LegacyInMemoryConcepts?: ExistingGraphConceptSeed[];
}

/**
 * Finds which of `concepts` every reader of the section's item may read, asking the store only about
 * concepts not yet judged for this item (finding 114). A store without the filter offers nothing (fail
 * closed). A failed read throws (finding 109).
 */
export async function FilterReadableConcepts(
    section: GraphExtractionSectionInput,
    concepts: readonly ExistingGraphConceptSeed[],
    overlayConfig: ResolvedGraphOverlayConfig,
    run: ExtractionRunState,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ExistingGraphConceptSeed[]> {
    if (concepts.length === 0 || !store?.FilterConceptsReadableByItemReaders) {
        return [];
    }
    const runLocked = run.RunReadabilityLocked ?? (<T>(work: () => Promise<T>): Promise<T> => work());
    return runLocked(async () => {
        const undecided = concepts.filter((c) => !run.ReadableByConceptID.Has(c.ConceptID));
        if (undecided.length > 0) {
            const readable = await store.FilterConceptsReadableByItemReaders!(
                overlayConfig.GraphID!,
                overlayConfig.IsCanon,
                section.ContentItemID,
                undecided,
                context.ContextUser,
                context.Provider,
                run.ReadabilityMemo,
            );
            const readableByID = new UUIDMap<ExistingGraphConceptSeed>(readable.map((c) => [c.ConceptID, c] as const));
            for (const concept of undecided) {
                run.ReadableByConceptID.Set(concept.ConceptID, readableByID.Get(concept.ConceptID) ?? null);
            }
        }
        return concepts.map((c) => run.ReadableByConceptID.Get(c.ConceptID) ?? null).filter((c): c is ExistingGraphConceptSeed => c !== null);
    });
}

/**
 * Reads `GraphRejectUngroundedEvidence` across ordered configuration layers (`typeConfig → sourceConfig → stageConfig`),
 * honoring both `ContentSource.Configuration` (`GraphRejectUngroundedEvidence` or `GraphOverlay.GraphRejectUngroundedEvidence`)
 * and run/stage overrides. When true, a concept or edge whose evidence quote was supplied but cannot be found in the
 * section text is rejected instead of being kept at reduced confidence. Defaults to false, because rejecting lowers
 * recall and a paraphrased quote is not always invented.
 */
export function ResolveRejectUngroundedEvidence(
    ...configurations: Array<StageContext['Configuration'] | undefined>
): boolean {
    return ResolveLayeredGraphStageSetting(
        'GraphRejectUngroundedEvidence',
        false,
        (raw) => {
            if (typeof raw !== 'boolean') {
                throw new Error(`Invalid GraphRejectUngroundedEvidence '${String(raw)}': must be true or false.`);
            }
            return raw;
        },
        ...configurations,
    );
}

/**
 * Validates one section's model output, runs targeted name-collision checks (zero whole-graph load),
 * runs post-extraction semantic concept matching when a vector adapter is active, persists what
 * passed, and syncs newly written concepts into Canon's vector space and `run.InRunConceptVectors`.
 */
export async function ValidateAndPersistSection(
    answer: SectionAnswer,
    shared: SectionRunInputs,
    overlayConfig: ResolvedGraphOverlayConfig,
    run: ExtractionRunState,
    store: IGraphOverlayStore | null,
    context: StageContext,
    persistence: SectionPersistenceContext,
): Promise<boolean> {
    const { Section: section, Result: rawResult, Candidates: candidates } = answer;
    const graphID = overlayConfig.GraphID!;
    // Reuse already-aligned Evidence from the synthesizer across initial validation and any
    // name-collision rebind pass so O(n*m) fuzzy LCS runs at most once per unique quote per section.
    const evidenceCache = new Map<string, ExtractionEvidence>();
    for (const concept of rawResult.Concepts) {
        const preAligned = concept.Citations?.[0]?.Evidence;
        if (preAligned && typeof preAligned.Quote === 'string' && preAligned.Quote.length > 0) {
            evidenceCache.set(preAligned.Quote, preAligned);
        }
    }
    const validate = (bindable: readonly ExistingGraphConceptSeed[]) =>
        ValidateModelExtractionOutput(
            { concepts: rawResult.Concepts, edges: rawResult.Edges },
            {
                GraphID: graphID,
                ContentItemID: section.ContentItemID,
                ContentSourceID: section.ContentSourceID,
                SectionID: section.SectionID,
                SectionAlias: EXTRACTION_SECTION_ALIAS,
                ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                ...(section.MediaChunkRanges && section.MediaChunkRanges.length > 0
                    ? {
                          AllowedChunkIDs: section.MediaChunkRanges.map((r) => r.ChunkID),
                          MediaChunkRanges: section.MediaChunkRanges,
                      }
                    : {}),
                HeadingPath: section.Hints.HeadingPath,
                AuthorityTier: section.Hints.AuthorityTier ?? overlayConfig.AuthorityTier,
                AuthorityTierID: overlayConfig.AuthorityTierID,
                DocumentTags: section.Hints.Tags,
                ExistingConcepts: bindable,
                ConceptTypes: shared.ConceptTypes,
                GroundingTargets: answer.GroundingTargets,
                EdgeTypeRules: shared.EdgeTypeRules,
                SectionText: section.Text,
                SectionTextIsChunkText: !(section.MediaChunkRanges && section.MediaChunkRanges.length > 0),
                RejectUngroundedEvidence: ResolveRejectUngroundedEvidence(
                    persistence.TypeConfig,
                    persistence.SourceConfig,
                    context.Configuration,
                ),
                EvidenceCache: evidenceCache,
            },
        );
    const nameKey = (name: string): string => name.trim().toLowerCase();

    // Re-validate unconditionally so custom extractors are held to the same tag and endpoint rules.
    let bindable: readonly ExistingGraphConceptSeed[] = candidates;
    let validated = validate(bindable);

    // Targeted case-insensitive exact-name lookup AND bidirectional rejected name/synonym lookup (D68, Finding 171).
    const newConcepts = validated.Concepts.filter((c) => !c.ExistingConceptID);
    const {
        RejectedExactIDs: rejectedExactIDs,
        RejectedByTermMap: rejectedByTermMap,
        ActiveMatchedByName: activeMatchedByName,
        ActiveByNameMap: matchedByNameMap,
    } = await loadExactNameAndRejectedTermIndex({
        GraphID: graphID,
        UnresolvedConcepts: newConcepts,
        Run: run,
        Store: store,
        Context: context,
        LegacyInMemoryConcepts: persistence.LegacyInMemoryConcepts,
    });

    const candidateIDs = new UUIDSet(candidates.map((c) => c.ConceptID));
    const collided = validated.Concepts.filter((c) => !c.ExistingConceptID)
        .map((c) => matchedByNameMap.get(nameKey(c.Name)))
        .filter((c): c is ExistingGraphConceptSeed => c !== undefined && !candidateIDs.Has(c.ConceptID));
    if (collided.length > 0) {
        const inRunCollided = collided.filter((c) => run.CreatedConceptIDs.Has(c.ConceptID));
        const dbCollided = collided.filter((c) => !run.CreatedConceptIDs.Has(c.ConceptID));
        const readableExtra = dbCollided.length > 0
            ? await FilterReadableConcepts(section, dbCollided, overlayConfig, run, store, context)
            : [];
        const allReadableExtra = [...inRunCollided, ...readableExtra];
        if (allReadableExtra.length > 0) {
            bindable = [...candidates, ...allReadableExtra];
            validated = validate(bindable);
        }
    }

    // D68 + Finding 171/172: Any candidate whose Name OR any of its own Synonyms matches a Rejected
    // concept's Name OR Synonyms (case-insensitively, regardless of readability) is dropped completely
    // along with ALL touching edges and produces the EXACT same author-visible outcome as a hidden
    // active concept name collision (`concept '<name>': not written` + `RejectedEntryCount++`).
    const findRejectedTermMatch = (c: SynthesizedGraphConcept): ExistingGraphConceptSeed | undefined => {
        const byName = rejectedByTermMap.get(nameKey(c.Name));
        if (byName) return byName;
        for (const syn of c.Synonyms) {
            const bySyn = rejectedByTermMap.get(nameKey(syn));
            if (bySyn) return bySyn;
        }
        return undefined;
    };
    const rejectedExactMatched = validated.Concepts.filter(
        (c) => (!c.ExistingConceptID && findRejectedTermMatch(c) !== undefined) || (c.ExistingConceptID ? rejectedExactIDs.Has(c.ExistingConceptID) : false),
    );
    const blocked = validated.Concepts.filter(
        (c) => !c.ExistingConceptID && findRejectedTermMatch(c) === undefined && matchedByNameMap.has(nameKey(c.Name)),
    );
    const notWrittenPreMatch = [...rejectedExactMatched, ...blocked];
    const excludedSet = new Set<SynthesizedGraphConcept>(notWrittenPreMatch);
    let conceptsToWrite = validated.Concepts.filter((c) => !excludedSet.has(c));
    let edgesToWrite = [...validated.Edges];
    for (const rejConcept of rejectedExactMatched) {
        const rejSeed = findRejectedTermMatch(rejConcept);
        edgesToWrite = dropEdgesTouchingConcept(edgesToWrite, rejConcept.Name, rejSeed?.ConceptID ?? rejConcept.ExistingConceptID);
        LogStatus(
            `[CanonAdmin][D68] section '${section.SectionID}': concept '${rejConcept.Name}' not written (matched rejected concept '${rejSeed?.ConceptID ?? rejConcept.ExistingConceptID ?? 'unknown'}' via name/synonym).`,
        );
    }
    for (const blockedConcept of blocked) {
        edgesToWrite = dropEdgesTouchingConcept(edgesToWrite, blockedConcept.Name);
        LogStatus(
            `[CanonAdmin][D68] section '${section.SectionID}': concept '${blockedConcept.Name}' not written (hidden active concept name collision).`,
        );
    }
    const boundConceptsByID = new Map(bindable.map((c) => [c.ConceptID.toLowerCase(), c]));
    let conceptVectorsByName = new Map<string, number[]>();

    const stageRejectedConceptCount = validated.Rejected.filter((r) => r.Kind === 'concept').length;
    const extractorRejectedConceptCount = countConceptRejectionsFromReasons(rawResult.RejectionReasons);
    run.RawExtractedConceptCount += rawResult.Concepts.length + extractorRejectedConceptCount;
    run.ConceptDropReasons.ExtractorValidationRejected += extractorRejectedConceptCount;
    run.ConceptDropReasons.StageValidationRejected += stageRejectedConceptCount;
    run.ConceptDropReasons.PolicyNotWritten += notWrittenPreMatch.length;

    const reasons = [
        ...(rawResult.RejectionReasons ?? []),
        ...validated.Rejected.map((r) => `${r.Kind} ${r.Summary}: ${r.Reason}`),
        ...notWrittenPreMatch.map((c) => FormatConceptNotWrittenReason(c.Name)),
    ];
    run.RejectedEntryCount += (rawResult.RejectedEntryCount ?? 0) + validated.Rejected.length + notWrittenPreMatch.length;
    if (reasons.length > 0) {
        run.RejectionReasons.push(...reasons.map((r) => `${section.SectionID}: ${r}`));
        context.Log.Warning(`GraphStage rejected ${reasons.length} entr${reasons.length === 1 ? 'y' : 'ies'} in section '${section.SectionID}': ${reasons.join('; ')}`);
    }
    const extractorRejectedAll = rawResult.Concepts.length === 0 && rawResult.Edges.length === 0 && (rawResult.RejectedEntryCount ?? 0) > 0;
    const stageRejectedAll = validated.Concepts.length === 0 && validated.Edges.length === 0 && validated.Rejected.length > 0;
    if (rawResult.ExtractionFailed === true || extractorRejectedAll || stageRejectedAll) {
        run.ConceptDropReasons.SectionOrMatcherFailed += conceptsToWrite.length;
        FailSection(run, section.SectionID, reasons.length > 0 ? reasons : ['the extractor reported the extraction as failed'], context);
        return false;
    }

    const dropsBeforeMatch =
        run.ConceptDropReasons.ExtractorValidationRejected +
        run.ConceptDropReasons.StageValidationRejected +
        run.ConceptDropReasons.PolicyNotWritten +
        run.ConceptDropReasons.SameNameConflictDedup +
        run.ConceptDropReasons.TaxonomyOrBudgetCap +
        run.ConceptDropReasons.SectionOrMatcherFailed;
    const expectedAfterRawDelta = conceptsToWrite.length;
    const baselinePersisted = run.PersistedConceptCount;
    const baselineMatched = run.MatchedExistingConceptCount;

    // Register an active commit observer across async MatchSectionConcepts so any concurrent
    // writer committing to the same GraphID triggers a pre-write exact-name re-check inside the
    // serialized commit lock (zero overhead when writes are sequential, zero UQ_GraphConcept races when concurrent).
    const commitObserver = registerGraphCommitObserver(graphID);
    try {
        // Post-extraction semantic concept matching & deterministic verdict execution (Slice 6.1 §5).
        const vectorAdapter = persistence.VectorAdapter;
        if (vectorAdapter && conceptsToWrite.length > 0) {
            const rawConfiguredConcurrency = context.Configuration['ConceptMatchConcurrency'];
            const overrideConcurrency =
                typeof rawConfiguredConcurrency === 'number' && Number.isFinite(rawConfiguredConcurrency)
                    ? rawConfiguredConcurrency
                    : undefined;
            const conceptMatchConcurrency = await ResolveCanonBoundedIntSetting({
                Key: CANON_GRAPH_SETTING_KEYS.ConceptMatchConcurrency,
                DefaultValue: DEFAULT_CONCEPT_MATCH_CONCURRENCY,
                Min: 1,
                Max: MAX_CONCEPT_MATCH_CONCURRENCY,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                Override: overrideConcurrency,
            });
            const matchResult = await MatchSectionConcepts({
                Section: section,
                Concepts: conceptsToWrite,
                Edges: edgesToWrite,
                OfferedExistingConcepts: bindable,
                OverlayConfig: overlayConfig,
                Run: run,
                Store: store,
                Context: context,
                CostTracker: persistence.CostTracker,
                SpendKey: persistence.SpendKey,
                ConceptMatchTopK: vectorAdapter.Settings.ConceptMatchTopK,
                ConceptMatchMinScore: persistence.ConceptMatchMinScoreOverride ?? vectorAdapter.Settings.ConceptMatchMinScore,
                ConceptMatchOverfetchFactor: vectorAdapter.Settings.PromptConceptOverfetchFactor,
                Concurrency: conceptMatchConcurrency,
                EmbedConceptText: async (text) => {
                    if (vectorAdapter.EmbedConceptTextWithSpend) {
                        const embedded = await vectorAdapter.EmbedConceptTextWithSpend(text);
                        recordEmbeddingSpend(embedded, run, persistence.CostTracker, persistence.SpendKey);
                        return embedded.Vector;
                    }
                    return vectorAdapter.EmbedConceptText(text);
                },
                ConceptTypes: shared.ConceptTypes,
                ...(vectorAdapter.RenderConceptText
                    ? {
                          RenderConceptText: (c: SynthesizedGraphConcept) => {
                              const canonicalType = ResolveCanonicalConceptTypeName(c, shared.ConceptTypes);
                              const normalized =
                                  canonicalType && canonicalType !== c.ConceptType
                                      ? { ...c, ConceptType: canonicalType as SynthesizedGraphConcept['ConceptType'] }
                                      : c;
                              return vectorAdapter.RenderConceptText!(normalized);
                          },
                      }
                    : {}),
                QueryNearestConcepts: (vector, topK, overfetchFactor, minScore) =>
                    vectorAdapter.QueryConceptCandidates(
                        graphID,
                        vector,
                        topK,
                        overfetchFactor,
                        minScore,
                        run.InRunConceptVectors,
                        overlayConfig.MaxCostPerRunUSD,
                    ),
                ResolutionModel: vectorAdapter.ResolutionModel,
            });
            if (matchResult.Notices.length > 0) {
                for (const notice of matchResult.Notices) {
                    context.Log.Info(`GraphStage: section '${section.SectionID}': ${notice}`);
                }
            }
            if (matchResult.Failed) {
                run.ConceptDropReasons.PolicyNotWritten += matchResult.DroppedNotWrittenCount;
                run.ConceptDropReasons.SameNameConflictDedup += matchResult.DroppedSameNameConflictCount;
                run.ConceptDropReasons.SectionOrMatcherFailed += Math.max(
                    0,
                    conceptsToWrite.length - matchResult.DroppedNotWrittenCount - matchResult.DroppedSameNameConflictCount,
                );
                FailSection(run, section.SectionID, matchResult.FailureReasons, context);
                return false;
            }
            run.ConceptDropReasons.PolicyNotWritten += matchResult.DroppedNotWrittenCount;
            run.ConceptDropReasons.SameNameConflictDedup += matchResult.DroppedSameNameConflictCount;
            if (matchResult.RejectedReasons.length > 0) {
                run.RejectedEntryCount += matchResult.RejectedReasons.length;
                run.RejectionReasons.push(...matchResult.RejectedReasons.map((r) => `${section.SectionID}: ${r}`));
                context.Log.Warning(
                    `GraphStage rejected ${matchResult.RejectedReasons.length} entr${matchResult.RejectedReasons.length === 1 ? 'y' : 'ies'} in section '${section.SectionID}': ${matchResult.RejectedReasons.join('; ')}`,
                );
            }
            conceptsToWrite = matchResult.Concepts;
            edgesToWrite = matchResult.Edges;
            conceptVectorsByName = matchResult.ConceptVectorsByName;
            for (const extra of matchResult.ExtraBoundConcepts) {
                boundConceptsByID.set(extra.ConceptID.toLowerCase(), extra);
            }
        }

        const startIdx = run.SynthesizedResults.length;
        const written = await withGraphCommitLock(graphID, async () => {
            if (commitObserver.Dirty) {
                const resolved = await recheckConcurrentNameCollisions({
                    GraphID: graphID,
                    Section: section,
                    OverlayConfig: overlayConfig,
                    Run: run,
                    Store: store,
                    Context: context,
                    LegacyInMemoryConcepts: persistence.LegacyInMemoryConcepts,
                    Concepts: conceptsToWrite,
                    Edges: edgesToWrite,
                    BoundConceptsByID: boundConceptsByID,
                });
                conceptsToWrite = resolved.Concepts;
                edgesToWrite = resolved.Edges;
                run.ConceptDropReasons.PolicyNotWritten += resolved.DroppedNotWrittenCount;
            }
            const res = await PersistSectionResults(
                {
                    GraphID: graphID,
                    Section: section,
                    PromptRunID: rawResult.PromptRunID ?? null,
                    ProposingModelID: rawResult.ProposingModelID ?? null,
                    TaxonomyMode: overlayConfig.ConceptTaxonomyMode,
                    MaxNewConceptsPerRun: overlayConfig.MaxNewConceptsPerRun,
                    IsCanonGraph: overlayConfig.IsCanon,
                    FilterReadable: (seeds) => FilterReadableConcepts(section, seeds, overlayConfig, run, store, context),
                    BoundConceptsByID: boundConceptsByID,
                    SynthesizedResults: run.SynthesizedResults,
                    PersistedConceptIDsThisRun: run.PersistedConceptIDs,
                    Store: store,
                    Context: context,
                },
                conceptsToWrite,
                edgesToWrite,
            );
            markConcurrentObserversDirty(graphID, commitObserver);
            return res;
        });
        if (written.DroppedReasons && written.DroppedReasons.length > 0) {
            run.RejectedEntryCount += written.DroppedReasons.length;
            run.RejectionReasons.push(...written.DroppedReasons.map((r) => `${section.SectionID}: ${r}`));
            run.ConceptDropReasons.PolicyNotWritten += written.DroppedReasons.length;
            context.Log.Warning(
                `GraphStage rejected ${written.DroppedReasons.length} entr${written.DroppedReasons.length === 1 ? 'y' : 'ies'} in section '${section.SectionID}': ${written.DroppedReasons.join('; ')}`,
            );
        }
        run.PersistedConceptCount += written.ConceptCount;
        run.PersistedEdgeCount += written.EdgeCount;
        run.MatchedExistingConceptCount += written.MatchedExistingCount;
        run.ConceptDropReasons.TaxonomyOrBudgetCap += written.DroppedTaxonomyOrBudgetCount;
        run.ConceptDropReasons.PolicyNotWritten += written.SkippedNonPersistModeCount;

        for (let i = startIdx; i < run.SynthesizedResults.length; i++) {
            const created = run.SynthesizedResults[i];
            if (created.Concept.ExistingConceptID) {
                continue;
            }
            run.CreatedConceptIDs.Add(created.ConceptID);
            const createdSeed: ExistingGraphConceptSeed = {
                ConceptID: created.ConceptID,
                Name: created.Concept.Name,
                ConceptType: created.Concept.ConceptType,
                ConceptTypeID: created.Concept.ConceptTypeID,
                Status: created.Status,
                Synonyms: [...created.Concept.Synonyms],
                AuthorityTier: created.Concept.AuthorityTier ?? undefined,
                AuthorityTierID: created.Concept.AuthorityTierID,
                Description: created.Concept.Description,
                Specification: created.Concept.Specification,
            };
            if (vectorAdapter && !context.IsTest) {
                const precomputed = conceptVectorsByName.get(nameKey(created.Concept.Name)) ?? null;
                const syncRes = await vectorAdapter.SyncConceptVector(
                    graphID,
                    createdSeed,
                    created.Status,
                    precomputed,
                    run.InRunConceptVectors,
                );
                if (!Array.isArray(syncRes)) {
                    recordEmbeddingSpend(syncRes, run, persistence.CostTracker, persistence.SpendKey);
                }
            } else if (vectorAdapter) {
                const precomputed = conceptVectorsByName.get(nameKey(created.Concept.Name));
                if (precomputed && precomputed.length > 0) {
                    run.InRunConceptVectors.set(NormalizeUUID(created.ConceptID), { Seed: createdSeed, Vector: precomputed });
                }
            }
            if (persistence.LegacyInMemoryConcepts && !persistence.LegacyInMemoryConcepts.some((c) => nameKey(c.Name) === nameKey(createdSeed.Name))) {
                persistence.LegacyInMemoryConcepts.push(createdSeed);
            }
        }
        return true;
    } catch (err: unknown) {
        const dropsAfter =
            run.ConceptDropReasons.ExtractorValidationRejected +
            run.ConceptDropReasons.StageValidationRejected +
            run.ConceptDropReasons.PolicyNotWritten +
            run.ConceptDropReasons.SameNameConflictDedup +
            run.ConceptDropReasons.TaxonomyOrBudgetCap +
            run.ConceptDropReasons.SectionOrMatcherFailed;
        const accountedDuringMatchAndPersist =
            (run.PersistedConceptCount - baselinePersisted) +
            (run.MatchedExistingConceptCount - baselineMatched) +
            (dropsAfter - dropsBeforeMatch);
        run.ConceptDropReasons.SectionOrMatcherFailed += Math.max(0, expectedAfterRawDelta - accountedDuringMatchAndPersist);
        throw err;
    } finally {
        unregisterGraphCommitObserver(graphID, commitObserver);
    }
}

async function loadExactNameAndRejectedTermIndex(input: {
    readonly GraphID: string;
    readonly UnresolvedConcepts: readonly SynthesizedGraphConcept[];
    readonly Run: ExtractionRunState;
    readonly Store: IGraphOverlayStore | null;
    readonly Context: StageContext;
    readonly LegacyInMemoryConcepts?: readonly ExistingGraphConceptSeed[];
}): Promise<{
    readonly RejectedExactIDs: UUIDSet;
    readonly RejectedByTermMap: Map<string, ExistingGraphConceptSeed>;
    readonly ActiveMatchedByName: ExistingGraphConceptSeed[];
    readonly ActiveByNameMap: Map<string, ExistingGraphConceptSeed>;
}> {
    const normName = (name: string): string => name.trim().toLowerCase();
    const newNames = input.UnresolvedConcepts.map((c) => c.Name);
    const candidateTerms: string[] = [];
    for (const c of input.UnresolvedConcepts) {
        candidateTerms.push(c.Name);
        for (const syn of c.Synonyms) {
            if (syn.trim().length > 0) {
                candidateTerms.push(syn);
            }
        }
    }
    const [matchedByName, rejectedByNameOrSynonym] = await Promise.all([
        lookupExactNameMatches(input.GraphID, newNames, input.Run, input.Store, input.Context, input.LegacyInMemoryConcepts),
        lookupRejectedNameOrSynonymMatches(input.GraphID, candidateTerms, input.Store, input.Context, input.LegacyInMemoryConcepts),
    ]);
    let rejectedExactIDs = new UUIDSet();
    if (matchedByName.length > 0) {
        if (!input.Store) {
            throw new Error('ValidateAndPersistSection requires an IGraphOverlayStore to check rejected concepts');
        }
        rejectedExactIDs = await input.Store.LoadRejectedConceptIDs(
            input.GraphID,
            matchedByName.map((c) => c.ConceptID),
            input.Context.ContextUser,
            input.Context.Provider,
        );
    }
    const rejectedByTermMap = new Map<string, ExistingGraphConceptSeed>();
    const indexRejectedTerms = (seed: ExistingGraphConceptSeed): void => {
        rejectedExactIDs.Add(seed.ConceptID);
        rejectedByTermMap.set(normName(seed.Name), seed);
        for (const syn of seed.Synonyms ?? []) {
            const key = normName(syn);
            if (key.length > 0) {
                rejectedByTermMap.set(key, seed);
            }
        }
    };
    for (const seed of matchedByName) {
        if (rejectedExactIDs.Has(seed.ConceptID)) {
            indexRejectedTerms(seed);
        }
    }
    for (const seed of rejectedByNameOrSynonym) {
        indexRejectedTerms(seed);
    }
    const activeMatchedByName = matchedByName.filter((c) => !rejectedExactIDs.Has(c.ConceptID));
    const activeByNameMap = new Map(activeMatchedByName.map((c) => [normName(c.Name), c]));
    return {
        RejectedExactIDs: rejectedExactIDs,
        RejectedByTermMap: rejectedByTermMap,
        ActiveMatchedByName: activeMatchedByName,
        ActiveByNameMap: activeByNameMap,
    };
}

async function recheckConcurrentNameCollisions(input: {
    readonly GraphID: string;
    readonly Section: GraphExtractionSectionInput;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Run: ExtractionRunState;
    readonly Store: IGraphOverlayStore | null;
    readonly Context: StageContext;
    readonly LegacyInMemoryConcepts?: ExistingGraphConceptSeed[];
    readonly Concepts: readonly SynthesizedGraphConcept[];
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly BoundConceptsByID: Map<string, ExistingGraphConceptSeed>;
}): Promise<{ readonly Concepts: SynthesizedGraphConcept[]; readonly Edges: SynthesizedGraphEdge[]; readonly DroppedNotWrittenCount: number }> {
    const unresolved = input.Concepts.filter((c) => !c.ExistingConceptID);
    if (unresolved.length === 0) {
        return { Concepts: [...input.Concepts], Edges: [...input.Edges], DroppedNotWrittenCount: 0 };
    }
    const normName = (n: string): string => n.trim().toLowerCase();
    const {
        RejectedByTermMap: rejectedTerms,
        ActiveMatchedByName: activeMatches,
        ActiveByNameMap: activeByName,
    } = await loadExactNameAndRejectedTermIndex({
        GraphID: input.GraphID,
        UnresolvedConcepts: unresolved,
        Run: input.Run,
        Store: input.Store,
        Context: input.Context,
        LegacyInMemoryConcepts: input.LegacyInMemoryConcepts,
    });
    const readableSeeds = activeMatches.length > 0
        ? await FilterReadableConcepts(input.Section, activeMatches, input.OverlayConfig, input.Run, input.Store, input.Context)
        : [];
    const readableByName = new Map(readableSeeds.map((s) => [normName(s.Name), s]));

    const nextConcepts: SynthesizedGraphConcept[] = [];
    let nextEdges = [...input.Edges];
    const droppedReasons: string[] = [];

    for (const c of input.Concepts) {
        if (c.ExistingConceptID) {
            nextConcepts.push(c);
            continue;
        }
        const rejHit = rejectedTerms.get(normName(c.Name)) ?? c.Synonyms.map((s) => rejectedTerms.get(normName(s))).find((s) => s !== undefined);
        if (rejHit) {
            nextEdges = dropEdgesTouchingConcept(nextEdges, c.Name, rejHit.ConceptID);
            droppedReasons.push(FormatConceptNotWrittenReason(c.Name));
            continue;
        }
        const readableHit = readableByName.get(normName(c.Name));
        if (readableHit) {
            input.BoundConceptsByID.set(readableHit.ConceptID.toLowerCase(), readableHit);
            nextConcepts.push({ ...c, ExistingConceptID: readableHit.ConceptID, ExistingStatus: readableHit.Status });
            continue;
        }
        if (activeByName.has(normName(c.Name))) {
            nextEdges = dropEdgesTouchingConcept(nextEdges, c.Name);
            droppedReasons.push(FormatConceptNotWrittenReason(c.Name));
            continue;
        }
        nextConcepts.push(c);
    }
    if (droppedReasons.length > 0) {
        input.Run.RejectedEntryCount += droppedReasons.length;
        input.Run.RejectionReasons.push(...droppedReasons.map((r) => `${input.Section.SectionID}: ${r}`));
    }
    return { Concepts: nextConcepts, Edges: nextEdges, DroppedNotWrittenCount: droppedReasons.length };
}

async function lookupExactNameMatches(
    graphID: string,
    newNames: readonly string[],
    run: ExtractionRunState,
    store: IGraphOverlayStore | null,
    context: StageContext,
    legacyInMemoryConcepts?: readonly ExistingGraphConceptSeed[],
): Promise<ExistingGraphConceptSeed[]> {
    if (newNames.length === 0) {
        return [];
    }
    const wanted = new Set(newNames.map((n) => n.trim().toLowerCase()));
    const matches: ExistingGraphConceptSeed[] = [];
    const seen = new UUIDSet();

    for (const entry of run.InRunConceptVectors.values()) {
        if (wanted.has(entry.Seed.Name.trim().toLowerCase()) && !seen.Has(entry.Seed.ConceptID)) {
            matches.push(entry.Seed);
            seen.Add(entry.Seed.ConceptID);
        }
    }

    if (store?.LookupConceptsByNames) {
        const dbMatches = await store.LookupConceptsByNames(graphID, newNames, context.ContextUser, context.Provider);
        for (const seed of dbMatches) {
            if (!seen.Has(seed.ConceptID)) {
                matches.push(seed);
                seen.Add(seed.ConceptID);
            }
        }
        return matches;
    }

    if (legacyInMemoryConcepts) {
        for (const seed of legacyInMemoryConcepts) {
            if (wanted.has(seed.Name.trim().toLowerCase()) && !seen.Has(seed.ConceptID)) {
                matches.push(seed);
                seen.Add(seed.ConceptID);
            }
        }
    }
    return matches;
}

async function lookupRejectedNameOrSynonymMatches(
    graphID: string,
    newNames: readonly string[],
    store: IGraphOverlayStore | null,
    context: StageContext,
    legacyInMemoryConcepts?: readonly ExistingGraphConceptSeed[],
): Promise<ExistingGraphConceptSeed[]> {
    if (newNames.length === 0) {
        return [];
    }
    const wanted = new Set(newNames.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0));
    if (wanted.size === 0) {
        return [];
    }
    const matches: ExistingGraphConceptSeed[] = [];
    const seen = new UUIDSet();

    if (!store) {
        throw new Error('ValidateAndPersistSection requires an IGraphOverlayStore to look up rejected concepts by name or synonym');
    }
    const storeMatches = await store.LookupRejectedConceptsByNameOrSynonym(
        graphID,
        newNames,
        context.ContextUser,
        context.Provider,
    );
    for (const seed of storeMatches) {
        if (!seen.Has(seed.ConceptID)) {
            matches.push(seed);
            seen.Add(seed.ConceptID);
        }
    }

    if (legacyInMemoryConcepts) {
        for (const seed of legacyInMemoryConcepts) {
            if (seed.Status !== 'Rejected' || seen.Has(seed.ConceptID)) {
                continue;
            }
            const nameHit = wanted.has(seed.Name.trim().toLowerCase());
            const synHit = (seed.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()));
            if (nameHit || synHit) {
                matches.push(seed);
                seen.Add(seed.ConceptID);
            }
        }
    }
    return matches;
}

/** Records embedding USD spend or unknown-cost state into `GraphStage`'s per-run cost tracker (Findings 130 & 142). */
function recordEmbeddingSpend(
    spend: CanonEmbeddingSpend,
    run: ExtractionRunState,
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
): void {
    if (spend.CostUnknown) {
        run.CostUnknown = true;
        costTracker.MarkCostUnknown?.(spendKey);
        return;
    }
    if (spend.CostUSD > 0) {
        costTracker.AddSpend(spendKey, spend.CostUSD);
    }
}

function countConceptRejectionsFromReasons(reasons: readonly string[] | undefined): number {
    if (!reasons || reasons.length === 0) return 0;
    let count = 0;
    for (const reason of reasons) {
        if (/^concept\b/i.test(reason.trimStart())) count++;
    }
    return count;
}

/** Drops every edge touching `conceptName` (`concept:<name>`) or `conceptID` (D68 rejected-concept suppression). */
function dropEdgesTouchingConcept(
    edges: readonly SynthesizedGraphEdge[],
    conceptName: string,
    conceptID?: string,
): SynthesizedGraphEdge[] {
    const targetName = conceptName.trim().toLowerCase();
    const isMatch = (endpointID: string): boolean => {
        if (endpointID.startsWith('concept:')) {
            return endpointID.slice('concept:'.length).trim().toLowerCase() === targetName;
        }
        return conceptID ? UUIDsEqual(endpointID, conceptID) : false;
    };
    return edges.filter((edge) => !isMatch(edge.SourceRecordID) && !isMatch(edge.TargetRecordID));
}
