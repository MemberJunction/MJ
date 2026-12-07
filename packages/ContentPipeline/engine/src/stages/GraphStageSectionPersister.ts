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
import type { CanonVectorSettings } from '../graph/CanonEmbeddingConfig.js';
import { EXTRACTION_CONTENT_ITEM_ALIAS, EXTRACTION_SECTION_ALIAS, ValidateModelExtractionOutput } from '../graph/ModelExtractionOutputValidator.js';
import type { GraphExtractionCostTracker } from './GraphExtractionCostTracker.js';
import type { IGraphOverlayStore } from './GraphStage.js';
import { PersistSectionResults } from './GraphStageConceptWriter.js';
import { type ExtractionRunState, FailSection } from './GraphStageRunState.js';
import type { MJGraphConceptEntity } from '@memberjunction/core-entities';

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
    const undecided = concepts.filter((c) => !run.ReadableByConceptID.Has(c.ConceptID));
    if (undecided.length > 0) {
        const readable = await store.FilterConceptsReadableByItemReaders(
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
            },
        );
    const nameKey = (name: string): string => name.trim().toLowerCase();

    // Re-validate unconditionally so custom extractors are held to the same tag and endpoint rules.
    let bindable: readonly ExistingGraphConceptSeed[] = candidates;
    let validated = validate(bindable);

    // Targeted case-insensitive exact-name lookup AND bidirectional rejected name/synonym lookup (D68, Finding 171).
    const newConcepts = validated.Concepts.filter((c) => !c.ExistingConceptID);
    const newNames = newConcepts.map((c) => c.Name);
    const candidateTermsForRejectedLookup: string[] = [];
    for (const c of newConcepts) {
        candidateTermsForRejectedLookup.push(c.Name);
        for (const syn of c.Synonyms) {
            if (syn.trim().length > 0) {
                candidateTermsForRejectedLookup.push(syn);
            }
        }
    }
    const matchedByName = await lookupExactNameMatches(graphID, newNames, run, store, context, persistence.LegacyInMemoryConcepts);
    const rejectedByNameOrSynonym = await lookupRejectedNameOrSynonymMatches(
        graphID,
        candidateTermsForRejectedLookup,
        store,
        context,
        persistence.LegacyInMemoryConcepts,
    );
    let rejectedExactIDs = new UUIDSet();
    if (matchedByName.length > 0) {
        if (!store) {
            throw new Error('ValidateAndPersistSection requires an IGraphOverlayStore to check rejected concepts');
        }
        rejectedExactIDs = await store.LoadRejectedConceptIDs(
            graphID,
            matchedByName.map((c) => c.ConceptID),
            context.ContextUser,
            context.Provider,
        );
    }
    const rejectedByTermMap = new Map<string, ExistingGraphConceptSeed>();
    const indexRejectedTerms = (seed: ExistingGraphConceptSeed): void => {
        rejectedExactIDs.Add(seed.ConceptID);
        rejectedByTermMap.set(nameKey(seed.Name), seed);
        for (const syn of seed.Synonyms ?? []) {
            const key = nameKey(syn);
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
    const matchedByNameMap = new Map(activeMatchedByName.map((c) => [nameKey(c.Name), c]));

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

    try {
        // Post-extraction semantic concept matching & deterministic verdict execution (Slice 6.1 §5).
        const vectorAdapter = persistence.VectorAdapter;
        if (vectorAdapter && conceptsToWrite.length > 0) {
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
        const written = await PersistSectionResults(
            {
                GraphID: graphID,
                Section: section,
                PromptRunID: rawResult.PromptRunID ?? null,
                ProposingModelID: rawResult.ProposingModelID ?? null,
                TaxonomyMode: overlayConfig.ConceptTaxonomyMode,
                MaxNewConceptsPerRun: overlayConfig.MaxNewConceptsPerRun,
                BoundConceptsByID: boundConceptsByID,
                SynthesizedResults: run.SynthesizedResults,
                PersistedConceptIDsThisRun: run.PersistedConceptIDs,
                Store: store,
                Context: context,
            },
            conceptsToWrite,
            edgesToWrite,
        );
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
    }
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
