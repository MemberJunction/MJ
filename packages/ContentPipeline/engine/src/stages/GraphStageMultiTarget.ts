/**
 * @fileoverview Multi-target extraction & isolated item-state persistence helpers for
 * {@link GraphStage} (Slice 1b.3 / D60 + Finding 116).
 *
 * When a Content Source targets 2+ graphs, {@link ExecuteMultiTargetExtraction} invokes the
 * extraction model strictly ONCE per section, enforces cross-graph reader isolation on the shared
 * prompt candidates (Finding 82 + D60), and fans out validation, semantic concept matching, and
 * persistence independently to each target graph using its own authority tier, taxonomy mode,
 * grounding mode, match threshold, new-concept cap, and hash cache.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    GraphModelExtractionError,
    IGraphModelExtractor,
    Outcome,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    StageOutcome,
    TransientGraphModelExtractionError,
    TransientStageError,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import { LookupFetchedVector } from '../graph/CanonVectorStore.js';
import { BuildGraphSectionInputs, ResolveExtractionPromptFingerprint } from '../graph/GraphStageSectionLoader.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { CostFromExtractionError, type GraphExtractionCostTracker, ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import { PROMPT_CONCEPT_CANDIDATE_CAP_KEY, ResolvePromptConceptCandidateCap } from './GraphPromptCandidates.js';
import type { GraphStageExecutionSummary, IGraphOverlayStore } from './GraphStage.js';
import { type GraphItemState, NormalizeFatalSectionKey } from './GraphStageItemState.js';
import { BuildExecutionSummary, type ExtractionRunState, FailSection, FinalGraphOutcome, NewExtractionRunState } from './GraphStageRunState.js';
import {
    type ICanonVectorPipelineAdapter,
    type SectionRunInputs,
    ValidateAndPersistSection,
} from './GraphStageSectionPersister.js';
import {
    SelectLegacyInMemoryCandidates,
    SelectLegacyInMemoryGroundingTargets,
    SelectVectorPromptCandidates,
} from './GraphStageVectorAdapter.js';

const GRAPH_STAGE_EXTENSION_NS = 'Graph';

/** Parameters for {@link ExecuteMultiTargetExtraction}. */
export interface MultiTargetExtractionParams {
    readonly Record: WorkingRecord;
    readonly Chunks: readonly ContentChunkSeedInput[];
    readonly TargetConfigs: readonly ResolvedGraphOverlayConfig[];
    readonly ExplicitThresholdByGraphID: UUIDMap<number>;
    readonly AuthorityTiers: readonly GraphAuthorityTierDescriptor[];
    readonly Store: IGraphOverlayStore | null;
    readonly VectorAdapter: ICanonVectorPipelineAdapter | null;
    readonly Extractor: IGraphModelExtractor;
    readonly SourceID: string | null;
    readonly ItemState: GraphItemState;
    readonly Context: StageContext;
}

/** Parameters for persisting `GraphStage`'s isolated item state (Finding 116). */
export interface PersistItemOutcomeParams {
    readonly Record: WorkingRecord;
    readonly Store: IGraphOverlayStore | null;
    readonly Context: StageContext;
    readonly ItemState: GraphItemState;
    readonly NewFatalSectionHashes: ReadonlyMap<string, string>;
    readonly Outcome: StageOutcome | null;
    readonly FirstError: Error | null;
    readonly HasRemainingWork: boolean;
}

interface TargetExecutionBucket {
    readonly Config: ResolvedGraphOverlayConfig;
    readonly GraphID: string;
    readonly Shared: SectionRunInputs;
    readonly CachedHashes: Record<string, string>;
    readonly Sections: GraphExtractionSectionInput[];
    readonly Run: ExtractionRunState;
    readonly LegacyInMemoryConcepts?: ExistingGraphConceptSeed[];
    readonly ConceptMatchMinScoreOverride?: number;
}

/**
 * Persists `GraphFatal:<sectionKey>` hashes and `GraphOverlay:State` / `RetryCount` /
 * `RetryDelaySeconds` attributes on `MJ: Content Item Attributes` without touching
 * `ContentItem.RetryCount` or `ContentItem.RetryAfter` (Finding 116).
 */
export async function PersistGraphItemOutcome(params: PersistItemOutcomeParams): Promise<void> {
    const { Record: record, Store: store, Context: context, ItemState: itemState } = params;
    const recordID = record.Identity.RecordID;
    if (context.IsTest || !store || !recordID) {
        return;
    }

    if (params.NewFatalSectionHashes.size > 0 && store.SaveFatalSectionHashes) {
        await store.SaveFatalSectionHashes(recordID, params.NewFatalSectionHashes, context.ContextUser, context.Provider);
    }

    if (params.FirstError) {
        if (params.FirstError instanceof TransientStageError) {
            if (!context.Signal.aborted && store.SaveGraphItemRetry) {
                await store.SaveGraphItemRetry(recordID, itemState.RetryCount + 1, context.ContextUser, context.Provider);
            }
            return;
        }
        if (params.HasRemainingWork) {
            if (!context.Signal.aborted && store.SaveGraphItemRetry) {
                await store.SaveGraphItemRetry(recordID, itemState.RetryCount + 1, context.ContextUser, context.Provider);
            }
        } else if (store.SaveGraphItemFatal) {
            await store.SaveGraphItemFatal(recordID, context.ContextUser, context.Provider);
        }
        return;
    }

    const outcome = params.Outcome;
    if (!outcome) {
        return;
    }
    if (outcome.Status === 'Complete' && store.SaveGraphItemComplete) {
        await store.SaveGraphItemComplete(recordID, context.ContextUser, context.Provider);
    } else if (outcome.Status === 'Retry' && !context.Signal.aborted && store.SaveGraphItemRetry) {
        await store.SaveGraphItemRetry(recordID, itemState.RetryCount + 1, context.ContextUser, context.Provider);
    } else if (outcome.Status === 'Failed' && store.SaveGraphItemFatal) {
        await store.SaveGraphItemFatal(recordID, context.ContextUser, context.Provider);
    }
}

/** True when an error thrown by an extractor is a non-transient fatal model error (not transient). */
export function IsFatalModelExtractionError(err: unknown): boolean {
    return err instanceof GraphModelExtractionError && !(err instanceof TransientGraphModelExtractionError);
}

/**
 * Executes single-extraction multi-graph fan-out for a Content Source targeting 2+ graphs (D60).
 * Calls `extractor.ExtractSection` strictly ONCE per uncached section and persists independently
 * per target graph with isolated candidates, authority tiers, taxonomy modes, thresholds, and hashes.
 */
export async function ExecuteMultiTargetExtraction(params: MultiTargetExtractionParams): Promise<StageOutcome> {
    const {
        Record: record,
        Chunks: chunks,
        TargetConfigs: targetConfigs,
        ExplicitThresholdByGraphID: explicitThresholds,
        AuthorityTiers: authorityTiers,
        Store: store,
        VectorAdapter: vectorAdapter,
        Extractor: extractor,
        SourceID: sourceID,
        ItemState: itemState,
        Context: context,
    } = params;
    const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
    const primaryConfig = targetConfigs[0];
    const spendKey = sourceID ?? primaryConfig.GraphID!;
    const costTracker = ResolveGraphCostTracker(context.Configuration);

    let buckets: TargetExecutionBucket[];
    let promptFingerprint: string;
    try {
        promptFingerprint = await ResolveExtractionPromptFingerprint(primaryConfig.ExtractionPromptName, context);
        buckets = await loadTargetBuckets(
            itemID,
            record,
            chunks,
            targetConfigs,
            explicitThresholds,
            authorityTiers,
            promptFingerprint,
            store,
            vectorAdapter,
            context,
        );
    } catch (err) {
        const message = `GraphStage could not read what item '${itemID}' needs for multi-graph extraction, so nothing was extracted and it will be retried: ${err instanceof Error ? err.message : String(err)}`;
        context.Log.Error(message);
        context.ReportProgress(message);
        const retryOutcome = Outcome.Retry(message);
        await PersistGraphItemOutcome({
            Record: record,
            Store: store,
            Context: context,
            ItemState: itemState,
            NewFatalSectionHashes: new Map(),
            Outcome: retryOutcome,
            FirstError: null,
            HasRemainingWork: true,
        });
        return retryOutcome;
    }

    const sectionCount = buckets[0]?.Sections.length ?? 0;
    let storedChunkVectors = new Map<string, number[]>();
    if (vectorAdapter && sectionCount > 0) {
        const neededVectorIDs = new Set<string>();
        for (let idx = 0; idx < sectionCount; idx++) {
            const combinedHash = computeCombinedSectionHash(buckets, idx);
            const baseSec = buckets[0].Sections[idx];
            if (itemState.FatalHashes.get(NormalizeFatalSectionKey(baseSec.SectionID)) === combinedHash) {
                continue;
            }
            const needsAny = buckets.some((b) => b.CachedHashes[sectionCacheKey(b.Sections[idx])] !== b.Sections[idx].ContentHash);
            if (needsAny && baseSec.VectorRecordID && baseSec.VectorRecordID.trim().length > 0) {
                neededVectorIDs.add(baseSec.VectorRecordID);
            }
        }
        if (neededVectorIDs.size > 0) {
            try {
                storedChunkVectors = await vectorAdapter.FetchChunkVectors([...neededVectorIDs]);
            } catch (err) {
                const message = `GraphStage could not fetch stored chunk vectors for item '${itemID}': ${err instanceof Error ? err.message : String(err)}`;
                context.Log.Error(message);
                context.ReportProgress(message);
                const retryOutcome = Outcome.Retry(message);
                await PersistGraphItemOutcome({
                    Record: record,
                    Store: store,
                    Context: context,
                    ItemState: itemState,
                    NewFatalSectionHashes: new Map(),
                    Outcome: retryOutcome,
                    FirstError: null,
                    HasRemainingWork: true,
                });
                return retryOutcome;
            }
        }
    }

    const newFatalSectionHashes = new Map<string, string>();
    let sharedModelCallCount = 0;
    let interruption: StageOutcome | null = null;
    let firstError: Error | null = null;
    let stoppedAtIndex = sectionCount;

    try {
        for (let idx = 0; idx < sectionCount; idx++) {
            if (context.Signal.aborted) {
                interruption = Outcome.Retry('cancelled during graph concept extraction');
                stoppedAtIndex = idx;
                break;
            }
            const baseSection = buckets[0].Sections[idx];
            const cacheKey = sectionCacheKey(baseSection);
            const combinedHash = computeCombinedSectionHash(buckets, idx);
            const fatalKey = NormalizeFatalSectionKey(baseSection.SectionID);

            if (itemState.FatalHashes.get(fatalKey) === combinedHash) {
                for (const bucket of buckets) {
                    bucket.Run.FatalSkippedSectionCount++;
                }
                continue;
            }

            const pendingBuckets = buckets.filter((b) => b.CachedHashes[cacheKey] !== b.Sections[idx].ContentHash);
            for (const bucket of buckets) {
                if (bucket.CachedHashes[cacheKey] === bucket.Sections[idx].ContentHash) {
                    bucket.Run.CachedSectionCount++;
                }
            }
            if (pendingBuckets.length === 0) {
                continue;
            }

            if (costTracker.IsCostUnknown?.(spendKey)) {
                for (const b of pendingBuckets) {
                    b.Run.CostUnknown = true;
                    b.Run.SectionsLeft = true;
                }
                stoppedAtIndex = idx;
                break;
            }
            if (costTracker.GetSpend(spendKey) >= primaryConfig.MaxCostPerRunUSD) {
                for (const b of pendingBuckets) {
                    b.Run.StoppedAtCostCap = true;
                    b.Run.SectionsLeft = true;
                }
                stoppedAtIndex = idx;
                break;
            }

            const chunkVector = vectorAdapter ? LookupFetchedVector(storedChunkVectors, baseSection.VectorRecordID) : undefined;
            if (vectorAdapter && (!baseSection.VectorRecordID || !chunkVector)) {
                for (const b of pendingBuckets) {
                    FailSection(
                        b.Run,
                        baseSection.SectionID,
                        ['section chunk has no stored vector in Canon vector index; re-run Embed before Graph extraction'],
                        context,
                    );
                }
                continue;
            }

            // Select readable existing candidates independently per target graph (isolated per graph).
            const activeBuckets: TargetExecutionBucket[] = [];
            const candidatesByGraph = new UUIDMap<ExistingGraphConceptSeed[]>();
            for (const b of pendingBuckets) {
                try {
                    const targetCandidates = vectorAdapter
                        ? await SelectVectorPromptCandidates(b.Sections[idx], chunkVector!, vectorAdapter, b.Run, b.Config, store, context)
                        : await SelectLegacyInMemoryCandidates(b.Sections[idx], b.LegacyInMemoryConcepts ?? [], b.Run, b.Config, store, context);
                    candidatesByGraph.Set(b.GraphID, targetCandidates);
                    activeBuckets.push(b);
                } catch (err) {
                    FailSection(
                        b.Run,
                        baseSection.SectionID,
                        [`existing concepts could not be retrieved or checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`],
                        context,
                    );
                }
            }
            if (activeBuckets.length === 0) {
                continue;
            }

            // Finding 82 + D60: ONLY concepts readable by every reader across target graphs (or created
            // in this same item run from this same document) may enter the shared extraction prompt.
            const sharedCandidates = await selectCrossGraphSafePromptCandidates(activeBuckets, candidatesByGraph, store, context);

            const broadestGroundingMode = pickBroadestGroundingMode(activeBuckets.map((b) => b.Config.GroundingMode));
            let sharedGroundingTargets: SchemaGroundingTarget[] = [];
            try {
                sharedGroundingTargets = await selectSharedGroundingTargets(
                    baseSection,
                    chunkVector,
                    broadestGroundingMode,
                    vectorAdapter,
                    activeBuckets,
                    context,
                );
            } catch (err) {
                for (const b of activeBuckets) {
                    FailSection(
                        b.Run,
                        baseSection.SectionID,
                        [`grounding targets could not be read for this section: ${err instanceof Error ? err.message : String(err)}`],
                        context,
                    );
                }
                continue;
            }

            const sharedEdgeRules = mergeEdgeTypeRules(activeBuckets.map((b) => b.Shared.EdgeTypeRules));
            const sharedOverlayForPrompt: ResolvedGraphOverlayConfig = {
                ...primaryConfig,
                GroundingMode: broadestGroundingMode,
                TargetGraphs: targetConfigs,
            };

            // STRICTLY ONE extraction model call per section across all target graphs (D60).
            const rawResult = await callSharedExtractor(
                extractor,
                {
                    GraphID: primaryConfig.GraphID!,
                    OverlayConfig: sharedOverlayForPrompt,
                    Section: baseSection,
                    ExistingConcepts: sharedCandidates,
                    ConceptTypes: activeBuckets[0].Shared.ConceptTypes,
                    GroundingTargets: sharedGroundingTargets,
                    EdgeTypeRules: sharedEdgeRules,
                    AuthorityTiers: authorityTiers,
                    ContextUser: context.ContextUser,
                    Provider: context.Provider,
                    Signal: context.Signal,
                    ReportProgress: (m) => context.ReportProgress(m),
                },
                activeBuckets,
                costTracker,
                spendKey,
                combinedHash,
                newFatalSectionHashes,
                () => {
                    sharedModelCallCount++;
                },
            );

            if (!rawResult.ModelResolved) {
                if (rawResult.CostUSD !== undefined) {
                    sharedModelCallCount++;
                }
                const reason = rawResult.UnavailableReason ?? 'no runnable AI model resolved';
                for (const b of activeBuckets) {
                    b.Run.UnavailableReason = reason;
                }
                const totalPersisted = buckets.reduce((sum, b) => sum + b.Run.PersistedConceptCount, 0);
                if (sharedModelCallCount === 0 && totalPersisted === 0) {
                    interruption = Outcome.Skipped(`GraphStage skipped: ${reason}`);
                }
                stoppedAtIndex = idx;
                break;
            }
            sharedModelCallCount++;
            for (const b of activeBuckets) {
                b.Run.ModelCallCount++;
            }

            // Strip any primary-graph existing-concept IDs so each target binds strictly against its own graph.
            const neutralResult = stripCrossGraphConceptBindings(rawResult, sharedCandidates);

            // Independent per-target fan-out: failure on Graph A never corrupts or blocks Graph B.
            for (const b of activeBuckets) {
                const targetCandidates = candidatesByGraph.Get(b.GraphID) ?? [];
                const targetGrounding = filterGroundingForMode(sharedGroundingTargets, b.Config.GroundingMode);
                try {
                    const succeeded = await ValidateAndPersistSection(
                        {
                            Section: b.Sections[idx],
                            Result: neutralResult,
                            Candidates: targetCandidates,
                            GroundingTargets: targetGrounding,
                        },
                        b.Shared,
                        b.Config,
                        b.Run,
                        store,
                        context,
                        {
                            VectorAdapter: vectorAdapter,
                            CostTracker: costTracker,
                            SpendKey: spendKey,
                            ConceptMatchMinScoreOverride: b.ConceptMatchMinScoreOverride,
                            LegacyInMemoryConcepts: b.LegacyInMemoryConcepts,
                        },
                    );
                    if (succeeded) {
                        b.Run.NextHashes[cacheKey] = b.Sections[idx].ContentHash;
                        b.Run.HashesChanged = true;
                    }
                } catch (targetErr) {
                    const reason = targetErr instanceof Error ? targetErr.message : String(targetErr);
                    FailSection(b.Run, b.Sections[idx].SectionID, [`target graph '${b.GraphID}' persistence failed: ${reason}`], context);
                }
            }

            const hasMore = hasRemainingSectionForAnyBucket(buckets, idx, itemState.FatalHashes, newFatalSectionHashes);
            const anyUnknownCost = activeBuckets.some((b) => b.Run.CostUnknown);
            if (hasMore && (anyUnknownCost || costTracker.GetSpend(spendKey) >= primaryConfig.MaxCostPerRunUSD)) {
                for (const b of buckets) {
                    b.Run.StoppedAtCostCap = !anyUnknownCost;
                    b.Run.SectionsLeft = true;
                }
                stoppedAtIndex = idx + 1;
                break;
            }
        }
    } catch (err) {
        firstError = err instanceof Error ? err : new Error(String(err));
    }

    // Finding 92: persist completed hashes per target graph regardless of how the loop exited.
    for (const b of buckets) {
        if (b.Run.HashesChanged) {
            try {
                await saveTargetSectionHashMap(itemID, b.GraphID, b.Run.NextHashes, record, store, context);
            } catch (saveErr) {
                const message = `GraphStage could not save the section hashes of item '${itemID}' for graph '${b.GraphID}': ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`;
                context.Log.Error(message);
                firstError ??= new Error(message);
            }
        }
    }

    if (interruption?.Status === 'Skipped') {
        return interruption;
    }

    const accumulatedCostUSD = costTracker.GetSpend(spendKey);
    const targetSummaries = buckets.map((b) => BuildExecutionSummary(b.Run, b.GraphID, b.Config, sectionCount, accumulatedCostUSD));
    const aggregateSummary = buildMultiTargetSummary(targetSummaries, targetConfigs, sharedModelCallCount, accumulatedCostUSD);
    record.SetExtension(GRAPH_STAGE_EXTENSION_NS, 'summary', aggregateSummary);

    const hasRemainingWork = stoppedAtIndex < sectionCount && hasRemainingSectionForAnyBucket(buckets, stoppedAtIndex - 1, itemState.FatalHashes, newFatalSectionHashes);
    const finalOutcome = firstError
        ? null
        : (interruption ?? combineTargetOutcomes(buckets, targetSummaries, sharedModelCallCount, accumulatedCostUSD, context));

    await PersistGraphItemOutcome({
        Record: record,
        Store: store,
        Context: context,
        ItemState: itemState,
        NewFatalSectionHashes: newFatalSectionHashes,
        Outcome: finalOutcome,
        FirstError: firstError,
        HasRemainingWork: hasRemainingWork,
    });

    if (firstError) {
        throw firstError;
    }
    return finalOutcome!;
}

async function loadTargetBuckets(
    itemID: string,
    record: WorkingRecord,
    chunks: readonly ContentChunkSeedInput[],
    targetConfigs: readonly ResolvedGraphOverlayConfig[],
    explicitThresholds: UUIDMap<number>,
    authorityTiers: readonly GraphAuthorityTierDescriptor[],
    promptFingerprint: string,
    store: IGraphOverlayStore | null,
    vectorAdapter: ICanonVectorPipelineAdapter | null,
    context: StageContext,
): Promise<TargetExecutionBucket[]> {
    const conceptTypes: GraphConceptTypeDescriptor[] = store?.LoadConceptTypes
        ? await store.LoadConceptTypes(context.ContextUser, context.Provider)
        : [];
    const isLegacyInMemory = !vectorAdapter && store !== null && !(store instanceof EntityGraphOverlayStore);

    const buckets: TargetExecutionBucket[] = [];
    for (const cfg of targetConfigs) {
        const graphID = cfg.GraphID!;
        const edgeTypeRules = store?.LoadEdgeTypeRules
            ? await store.LoadEdgeTypeRules(graphID, context.ContextUser, context.Provider)
            : [];
        const cachedHashes = await loadTargetSectionHashMap(itemID, graphID, record, store, context);

        let legacyConcepts: ExistingGraphConceptSeed[] | undefined;
        let legacyGroundingTargets: SchemaGroundingTarget[] | undefined;
        if (isLegacyInMemory && store) {
            if (store.LoadExistingConcepts) {
                legacyConcepts = [...(await store.LoadExistingConcepts(graphID, context.ContextUser, context.Provider))];
            }
            if (store.LoadGroundingTargets && cfg.GroundingMode !== 'none') {
                legacyGroundingTargets = await store.LoadGroundingTargets(cfg.GroundingMode, context.ContextUser, context.Provider);
            }
        }

        // Stamp each target's own AuthorityTier/ID onto its section inputs (never sharing Graph A's tier with Graph B).
        const targetChunks: ContentChunkSeedInput[] = chunks.map((c) => ({
            ...c,
            AuthorityTier: cfg.AuthorityTier ?? undefined,
            AuthorityTierID: cfg.AuthorityTierID,
        }));
        const sections = BuildGraphSectionInputs(record, targetChunks, cfg, promptFingerprint);

        buckets.push({
            Config: cfg,
            GraphID: graphID,
            Shared: {
                ConceptTypes: conceptTypes,
                EdgeTypeRules: edgeTypeRules,
                AuthorityTiers: authorityTiers,
                ...(legacyGroundingTargets ? { LegacyInMemoryGroundingTargets: legacyGroundingTargets } : {}),
            },
            CachedHashes: cachedHashes,
            Sections: sections,
            Run: NewExtractionRunState(cachedHashes),
            ...(legacyConcepts ? { LegacyInMemoryConcepts: legacyConcepts } : {}),
            ...(explicitThresholds.Has(graphID) ? { ConceptMatchMinScoreOverride: explicitThresholds.Get(graphID) } : {}),
        });
    }
    return buckets;
}

/**
 * Finding 82 + D60 cross-graph candidate isolation for the single shared extraction prompt:
 * pre-existing concepts from target graph G enter the shared prompt ONLY when G is explicitly
 * proven readable by every content reader (`store.IsGraphReadableByEveryContentReader(G) === true`).
 * Concepts created earlier in this SAME item run from the current document are always safe because
 * every target graph is already ingesting this item.
 */
async function selectCrossGraphSafePromptCandidates(
    activeBuckets: readonly TargetExecutionBucket[],
    candidatesByGraph: UUIDMap<ExistingGraphConceptSeed[]>,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ExistingGraphConceptSeed[]> {
    const cap = ResolvePromptConceptCandidateCap(context.Configuration[PROMPT_CONCEPT_CANDIDATE_CAP_KEY]);
    if (cap <= 0) {
        return [];
    }
    const combined: ExistingGraphConceptSeed[] = [];
    const seenIDs = new UUIDSet();
    for (const bucket of activeBuckets) {
        const candidates = candidatesByGraph.Get(bucket.GraphID) ?? [];
        if (candidates.length === 0) {
            continue;
        }
        let graphReadableByAll = false;
        if (store?.IsGraphReadableByEveryContentReader) {
            try {
                graphReadableByAll = await store.IsGraphReadableByEveryContentReader(
                    bucket.GraphID,
                    context.ContextUser,
                    context.Provider,
                );
            } catch {
                graphReadableByAll = false; // Fail closed: never leak candidates across graphs on permission read error
            }
        }
        for (const candidate of candidates) {
            if (seenIDs.Has(candidate.ConceptID)) {
                continue;
            }
            if (graphReadableByAll || bucket.Run.CreatedConceptIDs.Has(candidate.ConceptID)) {
                seenIDs.Add(candidate.ConceptID);
                combined.push(candidate);
                if (combined.length >= cap) {
                    return combined;
                }
            }
        }
    }
    return combined;
}

async function selectSharedGroundingTargets(
    section: GraphExtractionSectionInput,
    chunkVector: readonly number[] | undefined,
    groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
    vectorAdapter: ICanonVectorPipelineAdapter | null,
    activeBuckets: readonly TargetExecutionBucket[],
    context: StageContext,
): Promise<SchemaGroundingTarget[]> {
    if (groundingMode === 'none') {
        return [];
    }
    if (vectorAdapter && chunkVector) {
        const res = await vectorAdapter.QueryGroundingCandidates(
            chunkVector,
            groundingMode,
            vectorAdapter.Settings.PromptGroundingTopK,
            vectorAdapter.Settings.PromptGroundingOverfetchFactor,
            vectorAdapter.Settings.PromptGroundingMinScore,
        );
        return res.Selected;
    }
    const mergedTargets: SchemaGroundingTarget[] = [];
    const seen = new Set<string>();
    for (const b of activeBuckets) {
        for (const t of b.Shared.LegacyInMemoryGroundingTargets ?? []) {
            const key = `${t.EntityName}::${t.RecordID.toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                mergedTargets.push(t);
            }
        }
    }
    return SelectLegacyInMemoryGroundingTargets(section, mergedTargets, groundingMode, context);
}

function filterGroundingForMode(
    targets: readonly SchemaGroundingTarget[],
    mode: ResolvedGraphOverlayConfig['GroundingMode'],
): SchemaGroundingTarget[] {
    if (mode === 'none' || targets.length === 0) {
        return [];
    }
    if (mode === 'full-canon') {
        return [...targets];
    }
    return targets.filter(
        (t) =>
            t.EntityName === 'MJ: Entities' ||
            t.EntityName === 'MJ: Entity Alternate Base Views' ||
            t.EntityName === 'MJ: Queries',
    );
}

function pickBroadestGroundingMode(modes: readonly ResolvedGraphOverlayConfig['GroundingMode'][]): ResolvedGraphOverlayConfig['GroundingMode'] {
    if (modes.includes('full-canon')) {
        return 'full-canon';
    }
    if (modes.includes('schema-and-queries')) {
        return 'schema-and-queries';
    }
    return 'none';
}

function mergeEdgeTypeRules(ruleLists: readonly (readonly GraphExtractionEdgeTypeRule[])[]): GraphExtractionEdgeTypeRule[] {
    const merged: GraphExtractionEdgeTypeRule[] = [];
    const seen = new Set<string>();
    for (const list of ruleLists) {
        for (const rule of list) {
            const key = rule.EdgeTypeName.trim().toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(rule);
            }
        }
    }
    return merged;
}

/**
 * Strips any existing-concept ID bindings attached during the shared extraction call so each target
 * graph resolves concepts and edges strictly against its OWN existing concepts.
 */
function stripCrossGraphConceptBindings(
    result: ExtractSectionConceptsResult,
    sharedCandidates: readonly ExistingGraphConceptSeed[],
): ExtractSectionConceptsResult {
    const nameByConceptID = new UUIDMap<string>();
    for (const c of sharedCandidates) {
        nameByConceptID.Set(c.ConceptID, c.Name);
    }
    for (const c of result.Concepts) {
        if (c.ExistingConceptID) {
            nameByConceptID.Set(c.ExistingConceptID, c.Name);
        }
    }
    const rewriteID = (rawID: string): string => {
        const name = nameByConceptID.Get(rawID);
        return name ? `concept:${name}` : rawID;
    };
    return {
        ...result,
        Concepts: result.Concepts.map((c) => ({
            ...c,
            ExistingConceptID: undefined,
            ExistingStatus: undefined,
        })),
        Edges: result.Edges.map((e) => ({
            ...e,
            SourceRecordID: rewriteID(e.SourceRecordID),
            TargetRecordID: rewriteID(e.TargetRecordID),
        })),
    };
}

async function callSharedExtractor(
    extractor: IGraphModelExtractor,
    request: ExtractSectionConceptsRequest,
    activeBuckets: readonly TargetExecutionBucket[],
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
    combinedHash: string,
    newFatalSectionHashes: Map<string, string>,
    onCallCounted: () => void,
): Promise<ExtractSectionConceptsResult> {
    let result: ExtractSectionConceptsResult;
    try {
        result = await extractor.ExtractSection(request);
    } catch (err) {
        const cost = err instanceof Error ? CostFromExtractionError(err) : undefined;
        if (cost !== undefined) {
            onCallCounted();
            recordMultiTargetSpend(cost, activeBuckets, costTracker, spendKey);
        }
        const reason = err instanceof Error ? err.message : String(err);
        for (const b of activeBuckets) {
            b.Run.FailedSections.push({ SectionID: request.Section.SectionID, Reasons: [reason] });
        }
        if (IsFatalModelExtractionError(err)) {
            newFatalSectionHashes.set(NormalizeFatalSectionKey(request.Section.SectionID), combinedHash);
        }
        throw err;
    }
    if (result.CostUSD !== undefined) {
        recordMultiTargetSpend(result.CostUSD, activeBuckets, costTracker, spendKey);
    } else if (result.ModelResolved) {
        recordMultiTargetSpend(null, activeBuckets, costTracker, spendKey);
    }
    return result;
}

function recordMultiTargetSpend(
    cost: number | null,
    buckets: readonly TargetExecutionBucket[],
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
): void {
    if (cost === null) {
        for (const b of buckets) {
            b.Run.CostUnknown = true;
        }
        costTracker.MarkCostUnknown?.(spendKey);
        return;
    }
    costTracker.AddSpend(spendKey, cost);
}

function computeCombinedSectionHash(buckets: readonly TargetExecutionBucket[], idx: number): string {
    const parts = buckets.map((b) => `${b.GraphID.toLowerCase()}:${b.Sections[idx]?.ContentHash ?? ''}`);
    return createHash('sha256').update(parts.join('|'), 'utf8').digest('hex');
}

function hasRemainingSectionForAnyBucket(
    buckets: readonly TargetExecutionBucket[],
    currentIdx: number,
    existingFatal: ReadonlyMap<string, string>,
    newFatal: ReadonlyMap<string, string>,
): boolean {
    const total = buckets[0]?.Sections.length ?? 0;
    for (let i = Math.max(0, currentIdx + 1); i < total; i++) {
        const baseSec = buckets[0].Sections[i];
        const fatalKey = NormalizeFatalSectionKey(baseSec.SectionID);
        const combinedHash = computeCombinedSectionHash(buckets, i);
        if (existingFatal.get(fatalKey) === combinedHash || newFatal.get(fatalKey) === combinedHash) {
            continue;
        }
        const cacheKey = sectionCacheKey(baseSec);
        if (buckets.some((b) => b.CachedHashes[cacheKey] !== b.Sections[i].ContentHash)) {
            return true;
        }
    }
    return false;
}

function sectionCacheKey(section: GraphExtractionSectionInput): string {
    return `sec-${section.Sequence}:${section.SectionID}`;
}

async function loadTargetSectionHashMap(
    itemID: string,
    graphID: string,
    record: WorkingRecord,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<Record<string, string>> {
    if (!context.IsTest && store?.LoadExtractionSectionHashes && record.Identity.RecordID) {
        return store.LoadExtractionSectionHashes(record.Identity.RecordID, graphID, context.ContextUser, context.Provider);
    }
    return record.GetExtension<Record<string, string>>(GRAPH_STAGE_EXTENSION_NS, `hashes:${graphID}:${itemID}`) ?? {};
}

async function saveTargetSectionHashMap(
    itemID: string,
    graphID: string,
    hashes: Readonly<Record<string, string>>,
    record: WorkingRecord,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<void> {
    record.SetExtension(GRAPH_STAGE_EXTENSION_NS, `hashes:${graphID}:${itemID}`, { ...hashes });
    if (!context.IsTest && store?.SaveExtractionSectionHashes && record.Identity.RecordID) {
        await store.SaveExtractionSectionHashes(record.Identity.RecordID, graphID, hashes, context.ContextUser, context.Provider);
    }
}

function buildMultiTargetSummary(
    targetSummaries: readonly GraphStageExecutionSummary[],
    targetConfigs: readonly ResolvedGraphOverlayConfig[],
    sharedModelCallCount: number,
    accumulatedCostUSD: number,
): GraphStageExecutionSummary {
    const primary = targetSummaries[0];
    return {
        GraphID: primary.GraphID,
        OverlayConfig: {
            ...primary.OverlayConfig,
            TargetGraphs: targetConfigs,
        },
        SynthesizedResults: targetSummaries.flatMap((s) => s.SynthesizedResults),
        PersistedConceptCount: targetSummaries.reduce((sum, s) => sum + s.PersistedConceptCount, 0),
        PersistedEdgeCount: targetSummaries.reduce((sum, s) => sum + s.PersistedEdgeCount, 0),
        ProcessedSectionCount: Math.max(...targetSummaries.map((s) => s.ProcessedSectionCount), 0),
        CachedSectionCount: Math.min(...targetSummaries.map((s) => s.CachedSectionCount)),
        ModelCallCount: sharedModelCallCount,
        AccumulatedCostUSD: accumulatedCostUSD,
        CostCapUSD: primary.CostCapUSD,
        StoppedAtCostCap: targetSummaries.some((s) => s.StoppedAtCostCap),
        CostUnknown: targetSummaries.some((s) => s.CostUnknown),
        RejectedEntryCount: targetSummaries.reduce((sum, s) => sum + s.RejectedEntryCount, 0),
        RejectionReasons: targetSummaries.flatMap((s) => s.RejectionReasons),
        FailedSections: targetSummaries.flatMap((s) => s.FailedSections),
        TargetSummaries: [...targetSummaries],
        ...(primary.UnavailableReason ? { UnavailableReason: primary.UnavailableReason } : {}),
    };
}

function combineTargetOutcomes(
    buckets: readonly TargetExecutionBucket[],
    targetSummaries: readonly GraphStageExecutionSummary[],
    sharedModelCallCount: number,
    accumulatedCostUSD: number,
    context: StageContext,
): StageOutcome {
    const outcomes = buckets.map((b) => FinalGraphOutcome(b.Run, b.Config, accumulatedCostUSD, b.GraphID, context));
    const retry = outcomes.find((o) => o.Status === 'Retry');
    if (retry) {
        return retry;
    }
    if (outcomes.every((o) => o.Status === 'Failed')) {
        return outcomes[0];
    }
    const totalConcepts = targetSummaries.reduce((sum, s) => sum + s.PersistedConceptCount, 0);
    const totalEdges = targetSummaries.reduce((sum, s) => sum + s.PersistedEdgeCount, 0);
    const message = `extracted into ${buckets.length} target graph(s) (${sharedModelCallCount} shared model call(s), ${totalConcepts} persisted concept(s), ${totalEdges} edge(s))`;
    context.ReportProgress(message);
    return Outcome.Complete(message);
}
