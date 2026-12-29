/**
 * @fileoverview Multi-target extraction & isolated item-state persistence helpers for
 * {@link GraphStage} (Slice 1b.3 / D60 + Findings 116, 127, 139, 140, 147).
 *
 * When a Content Source targets 2+ graphs, {@link ExecuteMultiTargetExtraction} invokes the
 * extraction model strictly ONCE per section, enforces cross-graph reader isolation on the shared
 * prompt candidates (Finding 82 + D60), verifies target graph existence and user write permission
 * (Finding 131/147), and fans out validation, semantic concept matching, and persistence
 * independently to each target graph using its own authority tier, taxonomy mode, grounding mode,
 * match threshold, new-concept cap, and hash cache.
 *
 * @module @memberjunction/content-pipeline
 */

import { UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionSectionInput,
    IGraphModelExtractor,
    Outcome,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    StageOutcome,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import { LookupFetchedVector } from '../graph/CanonVectorStore.js';
import { BuildGraphSectionInputs, ResolveExtractionPromptFingerprint } from '../graph/GraphStageSectionLoader.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { CostFromExtractionError, type GraphExtractionCostTracker, ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import { PROMPT_CONCEPT_CANDIDATE_CAP_KEY, ResolvePromptConceptCandidateCap } from './GraphPromptCandidates.js';
import type { IGraphOverlayStore } from './GraphStage.js';
import {
    ComputeSkippedSectionHash,
    type GraphItemState,
    type GraphSourceConfigSnapshot,
    IsFatalModelExtractionError,
    NormalizeFatalSectionKey,
    NormalizeSkippedSectionKey,
    PersistGraphItemOutcome,
    type PersistItemOutcomeParams,
    type PersistItemOutcomeResult,
} from './GraphStageItemState.js';
import { ResolveLiveExtractionPromptFingerprint } from './GraphStagePromptFingerprint.js';
import { ApplyExtractionPassesToFingerprint, ResolveGraphExtractionPasses } from './MultiPassGraphExtractor.js';
export { IsFatalModelExtractionError, PersistGraphItemOutcome, type PersistItemOutcomeParams, type PersistItemOutcomeResult };
import {
    AugmentPromptFingerprintWithModels,
    BuildMultiTargetSummary,
    CheckUserCanWriteTargetGraph,
    CombineTargetOutcomes,
    ComputeCombinedSectionHash,
    FilterGroundingForMode,
    MergeEdgeTypeRules,
    PickBroadestGroundingMode,
    SectionCacheKey,
    StripCrossGraphConceptBindings,
} from './GraphStageMultiTargetHelpers.js';
import { BuildExecutionSummary, type ExtractionRunState, FailSection, NewExtractionRunState } from './GraphStageRunState.js';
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
    readonly TypeConfig?: StageContext['Configuration'];
    readonly SourceConfig?: StageContext['Configuration'];
    readonly SourceSnapshot?: GraphSourceConfigSnapshot | null;
    readonly ItemState: GraphItemState;
    readonly Context: StageContext;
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
    readonly MissingGraphReason?: string;
}

interface MultiTargetSectionLoopState {
    readonly Buckets: readonly TargetExecutionBucket[];
    readonly AllTargetGraphIDs: readonly string[];
    readonly TargetConfigs: readonly ResolvedGraphOverlayConfig[];
    readonly PrimaryConfig: ResolvedGraphOverlayConfig;
    readonly AuthorityTiers: readonly GraphAuthorityTierDescriptor[];
    readonly Store: IGraphOverlayStore | null;
    readonly VectorAdapter: ICanonVectorPipelineAdapter | null;
    readonly Extractor: IGraphModelExtractor;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly ItemState: GraphItemState;
    readonly StoredChunkVectors: ReadonlyMap<string, number[]>;
    readonly NewFatalSectionHashes: Map<string, string>;
    readonly NewSkippedSectionHashes: Map<string, string>;
    readonly PromptFingerprint: string;
    SectionsAttempted: number;
    ItemTriggeredUnknownCost: boolean;
    SkippedOverLimitCount: number;
    LastSkipReason: string | null;
    SharedModelCallCount: number;
    readonly TypeConfig?: StageContext['Configuration'];
    readonly SourceConfig?: StageContext['Configuration'];
    readonly Context: StageContext;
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
        TypeConfig: typeConfig,
        SourceConfig: sourceConfig,
        SourceSnapshot: sourceSnapshot,
        ItemState: itemState,
        Context: context,
    } = params;
    const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
    const primaryConfig = targetConfigs[0];
    const spendKey = sourceID ?? primaryConfig.GraphID!;
    const costTracker = ResolveGraphCostTracker(context.Configuration);
    const costUnknownBeforeItem = Boolean(costTracker.IsCostUnknown?.(spendKey));

    let buckets: TargetExecutionBucket[];
    let promptFingerprint: string;
    try {
        const baseFingerprint = await ResolveExtractionPromptFingerprint(primaryConfig.ExtractionPromptName, context);
        promptFingerprint = ApplyExtractionPassesToFingerprint(
            await ResolveLiveExtractionPromptFingerprint(
                baseFingerprint,
                primaryConfig.ExtractionPromptName,
                primaryConfig.AIConfigurationID,
                context,
                AugmentPromptFingerprintWithModels,
            ),
            ResolveGraphExtractionPasses(typeConfig, sourceConfig, context.Configuration),
        );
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
        const persisted = await PersistGraphItemOutcome({
            Record: record,
            Store: store,
            Context: context,
            ItemState: itemState,
            NewFatalSectionHashes: new Map(),
            Outcome: retryOutcome,
            FirstError: null,
            HasRemainingWork: true,
            SourceSnapshot: sourceSnapshot,
        });
        return persisted.TransitionedToFatal ? Outcome.Fatal(persisted.FatalReason ?? message) : retryOutcome;
    }

    const sectionCount = buckets[0]?.Sections.length ?? 0;
    const chunkVectorsOrRetry = await fetchMultiTargetChunkVectors(
        itemID,
        buckets,
        sectionCount,
        promptFingerprint,
        itemState,
        vectorAdapter,
        record,
        store,
        sourceSnapshot,
        context,
    );
    if (chunkVectorsOrRetry instanceof StageOutcome) {
        return chunkVectorsOrRetry;
    }

    const loopState: MultiTargetSectionLoopState = {
        Buckets: buckets,
        AllTargetGraphIDs: buckets.map((b) => b.GraphID),
        TargetConfigs: targetConfigs,
        PrimaryConfig: primaryConfig,
        AuthorityTiers: authorityTiers,
        Store: store,
        VectorAdapter: vectorAdapter,
        Extractor: extractor,
        CostTracker: costTracker,
        SpendKey: spendKey,
        ItemState: itemState,
        StoredChunkVectors: chunkVectorsOrRetry,
        NewFatalSectionHashes: new Map<string, string>(),
        NewSkippedSectionHashes: new Map<string, string>(),
        PromptFingerprint: promptFingerprint,
        SectionsAttempted: 0,
        ItemTriggeredUnknownCost: false,
        SkippedOverLimitCount: 0,
        LastSkipReason: null,
        SharedModelCallCount: 0,
        TypeConfig: typeConfig,
        SourceConfig: sourceConfig,
        Context: context,
    };

    let interruption: StageOutcome | null = null;
    let firstError: Error | null = null;
    let stoppedAtIndex = sectionCount;

    try {
        for (let idx = 0; idx < sectionCount; idx++) {
            const step = await processMultiTargetSection(loopState, idx);
            if (step.Kind === 'stop') {
                interruption = step.Interruption;
                stoppedAtIndex = step.StoppedAtIndex;
                break;
            }
        }
    } catch (err) {
        firstError = err instanceof Error ? err : new Error(String(err));
    }

    // Finding 92: persist completed hashes per target graph regardless of how the loop exited.
    firstError = await persistMultiTargetHashes(itemID, buckets, record, store, context, firstError);

    if (interruption?.Status === 'Skipped') {
        await PersistGraphItemOutcome({
            Record: record,
            Store: store,
            Context: context,
            ItemState: itemState,
            NewFatalSectionHashes: loopState.NewFatalSectionHashes,
            NewSkippedSectionHashes: loopState.NewSkippedSectionHashes,
            Outcome: interruption,
            FirstError: null,
            HasRemainingWork: false,
            SourceSnapshot: sourceSnapshot,
        });
        return interruption;
    }

    const accumulatedCostUSD = costTracker.GetSpend(spendKey);
    const targetSummaries = buckets.map((b) => BuildExecutionSummary(b.Run, b.GraphID, b.Config, sectionCount, accumulatedCostUSD));
    const aggregateSummary = BuildMultiTargetSummary(targetSummaries, targetConfigs, loopState.SharedModelCallCount, accumulatedCostUSD);
    record.SetExtension(GRAPH_STAGE_EXTENSION_NS, 'summary', aggregateSummary);

    const hasRemainingWork = stoppedAtIndex < sectionCount && hasRemainingSectionForAnyBucket(
        buckets, stoppedAtIndex - 1, promptFingerprint, itemState.FatalHashes, loopState.NewFatalSectionHashes, itemState.SkippedHashes, loopState.NewSkippedSectionHashes,
    );
    const finalOutcome = firstError
        ? null
        : (interruption ?? CombineTargetOutcomes(buckets, targetSummaries, loopState.SharedModelCallCount, accumulatedCostUSD, context, loopState.SkippedOverLimitCount, loopState.LastSkipReason));

    const itemTriggeredUnknownCost =
        loopState.ItemTriggeredUnknownCost ||
        (!costUnknownBeforeItem && (buckets.some((b) => b.Run.CostUnknown) || Boolean(costTracker.IsCostUnknown?.(spendKey))));
    const stoppedBeforeExtraction =
        loopState.SectionsAttempted === 0 &&
        !itemTriggeredUnknownCost &&
        buckets.some((b) => b.Run.StoppedAtCostCap || b.Run.CostUnknown) &&
        buckets.every((b) => b.Run.FailedSections.length === 0 && !b.Run.UnavailableReason) &&
        !firstError;
    const persisted = await PersistGraphItemOutcome({
        Record: record,
        Store: store,
        Context: context,
        ItemState: itemState,
        NewFatalSectionHashes: loopState.NewFatalSectionHashes,
        NewSkippedSectionHashes: loopState.NewSkippedSectionHashes,
        Outcome: finalOutcome,
        FirstError: firstError,
        HasRemainingWork: hasRemainingWork,
        SourceSnapshot: sourceSnapshot,
        StoppedAtCostCap:
            buckets.some((b) => b.Run.StoppedAtCostCap) &&
            buckets.every((b) => b.Run.FailedSections.length === 0 && !b.Run.UnavailableReason),
        StoppedBeforeExtraction: stoppedBeforeExtraction,
        MadeProgress: buckets.some((b) => b.Run.HashesChanged || b.Run.PersistedConceptCount > 0),
    });

    if (firstError) {
        throw firstError;
    }
    if (persisted.TransitionedToFatal) {
        return Outcome.Fatal(persisted.FatalReason ?? finalOutcome?.Message ?? 'GraphStage max retries exceeded');
    }
    return finalOutcome!;
}

async function fetchMultiTargetChunkVectors(
    itemID: string,
    buckets: readonly TargetExecutionBucket[],
    sectionCount: number,
    promptFingerprint: string,
    itemState: GraphItemState,
    vectorAdapter: ICanonVectorPipelineAdapter | null,
    record: WorkingRecord,
    store: IGraphOverlayStore | null,
    sourceSnapshot: GraphSourceConfigSnapshot | null | undefined,
    context: StageContext,
): Promise<Map<string, number[]> | StageOutcome> {
    if (!vectorAdapter || sectionCount === 0) {
        return new Map<string, number[]>();
    }
    const neededVectorIDs = new Set<string>();
    for (let idx = 0; idx < sectionCount; idx++) {
        const combinedHash = ComputeCombinedSectionHash(buckets, idx);
        const baseSec = buckets[0].Sections[idx];
        if (itemState.FatalHashes.get(NormalizeFatalSectionKey(baseSec.SectionID)) === combinedHash) {
            continue;
        }
        const skipKey = NormalizeSkippedSectionKey(baseSec.SectionID);
        const skipTag = ComputeSkippedSectionHash(combinedHash, promptFingerprint, baseSec.MediaContentTag);
        if (baseSec.MediaSkippedOverLimit || itemState.SkippedHashes?.get(skipKey) === skipTag) {
            continue;
        }
        const needsAny = buckets.some(
            (b) => !b.MissingGraphReason && b.CachedHashes[SectionCacheKey(b.Sections[idx])] !== b.Sections[idx].ContentHash,
        );
        if (needsAny && baseSec.VectorRecordID && baseSec.VectorRecordID.trim().length > 0) {
            neededVectorIDs.add(baseSec.VectorRecordID);
        }
    }
    if (neededVectorIDs.size === 0) {
        return new Map<string, number[]>();
    }
    try {
        return await vectorAdapter.FetchChunkVectors([...neededVectorIDs]);
    } catch (err) {
        const message = `GraphStage could not fetch stored chunk vectors for item '${itemID}': ${err instanceof Error ? err.message : String(err)}`;
        context.Log.Error(message);
        context.ReportProgress(message);
        const retryOutcome = Outcome.Retry(message);
        const persisted = await PersistGraphItemOutcome({
            Record: record,
            Store: store,
            Context: context,
            ItemState: itemState,
            NewFatalSectionHashes: new Map(),
            Outcome: retryOutcome,
            FirstError: null,
            HasRemainingWork: true,
            SourceSnapshot: sourceSnapshot,
        });
        return persisted.TransitionedToFatal ? Outcome.Fatal(persisted.FatalReason ?? message) : retryOutcome;
    }
}

async function processMultiTargetSection(
    state: MultiTargetSectionLoopState,
    idx: number,
): Promise<{ Kind: 'next' } | { Kind: 'stop'; Interruption: StageOutcome | null; StoppedAtIndex: number }> {
    const { Buckets: buckets, PrimaryConfig: primaryConfig, CostTracker: costTracker, SpendKey: spendKey, Context: context } = state;
    if (context.Signal.aborted) {
        return { Kind: 'stop', Interruption: Outcome.Retry('cancelled during graph concept extraction'), StoppedAtIndex: idx };
    }
    const baseSection = buckets[0].Sections[idx];
    const cacheKey = SectionCacheKey(baseSection);
    const combinedHash = ComputeCombinedSectionHash(buckets, idx);
    const fatalKey = NormalizeFatalSectionKey(baseSection.SectionID);

    if (state.ItemState.FatalHashes.get(fatalKey) === combinedHash) {
        for (const bucket of buckets) {
            bucket.Run.FatalSkippedSectionCount++;
        }
        return { Kind: 'next' };
    }

    // Finding 137 & 139: check MediaSkippedOverLimit & fingerprint-keyed GraphSkipped:* BEFORE MediaLoadError.
    const skipKey = NormalizeSkippedSectionKey(baseSection.SectionID);
    const skipTag = ComputeSkippedSectionHash(combinedHash, state.PromptFingerprint, baseSection.MediaContentTag);
    if (baseSection.MediaSkippedOverLimit || state.ItemState.SkippedHashes?.get(skipKey) === skipTag) {
        state.SkippedOverLimitCount++;
        state.LastSkipReason = baseSection.SkipReason ?? state.LastSkipReason ?? 'Media payload exceeded configured size limit';
        if (state.ItemState.SkippedHashes?.get(skipKey) !== skipTag) {
            state.NewSkippedSectionHashes.set(skipKey, skipTag);
            context.Log.Warning(`GraphStage: permanently skipping oversized section '${baseSection.SectionID}': ${state.LastSkipReason}`);
        }
        return { Kind: 'next' };
    }

    const pendingBuckets: TargetExecutionBucket[] = [];
    for (const bucket of buckets) {
        if (bucket.MissingGraphReason) {
            FailSection(bucket.Run, baseSection.SectionID, [bucket.MissingGraphReason], context);
        } else if (bucket.CachedHashes[cacheKey] === bucket.Sections[idx].ContentHash) {
            bucket.Run.CachedSectionCount++;
        } else {
            pendingBuckets.push(bucket);
        }
    }
    if (pendingBuckets.length === 0) {
        return { Kind: 'next' };
    }

    if (costTracker.IsCostUnknown?.(spendKey)) {
        for (const b of pendingBuckets) {
            b.Run.CostUnknown = true;
            b.Run.SectionsLeft = true;
        }
        return { Kind: 'stop', Interruption: null, StoppedAtIndex: idx };
    }
    if (costTracker.GetSpend(spendKey) >= primaryConfig.MaxCostPerRunUSD) {
        for (const b of pendingBuckets) {
            b.Run.StoppedAtCostCap = true;
            b.Run.SectionsLeft = true;
        }
        return { Kind: 'stop', Interruption: null, StoppedAtIndex: idx };
    }

    if (baseSection.MediaLoadError) {
        for (const b of pendingBuckets) {
            FailSection(b.Run, baseSection.SectionID, [baseSection.MediaLoadError], context);
        }
        return { Kind: 'next' };
    }

    const chunkVector = state.VectorAdapter ? LookupFetchedVector(state.StoredChunkVectors, baseSection.VectorRecordID) : undefined;
    if (state.VectorAdapter && (!baseSection.VectorRecordID || !chunkVector)) {
        for (const b of pendingBuckets) {
            FailSection(
                b.Run,
                baseSection.SectionID,
                ['section chunk has no stored vector in Canon vector index; re-run Embed before Graph extraction'],
                context,
            );
        }
        return { Kind: 'next' };
    }

    const { ActiveBuckets: activeBuckets, CandidatesByGraph: candidatesByGraph } = await selectPerTargetCandidates(
        pendingBuckets,
        idx,
        chunkVector,
        state.VectorAdapter,
        state.Store,
        context,
    );
    if (activeBuckets.length === 0) {
        return { Kind: 'next' };
    }

    // Finding 124 + D60: ONLY concepts readable by every content reader AND every target graph reader
    // (or created earlier in this same item run) may enter the shared extraction prompt.
    const sharedCandidates = await selectCrossGraphSafePromptCandidates(
        baseSection.SectionID,
        activeBuckets,
        state.AllTargetGraphIDs,
        candidatesByGraph,
        state.Store,
        context,
    );

    const broadestGroundingMode = PickBroadestGroundingMode(activeBuckets.map((b) => b.Config.GroundingMode));
    let sharedGroundingTargets: SchemaGroundingTarget[] = [];
    try {
        sharedGroundingTargets = await selectSharedGroundingTargets(
            baseSection,
            chunkVector,
            broadestGroundingMode,
            state.VectorAdapter,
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
        return { Kind: 'next' };
    }

    // Finding 142 & 163: stop before calling the extractor if THIS item's own backfill/grounding embedding spend hit unknown cost or cap.
    if (activeBuckets.some((b) => b.Run.CostUnknown) || costTracker.IsCostUnknown?.(spendKey)) {
        for (const b of activeBuckets) {
            b.Run.CostUnknown = true;
            b.Run.SectionsLeft = true;
        }
        state.ItemTriggeredUnknownCost = true;
        return { Kind: 'stop', Interruption: null, StoppedAtIndex: idx };
    }
    if (costTracker.GetSpend(spendKey) >= primaryConfig.MaxCostPerRunUSD) {
        for (const b of activeBuckets) {
            b.Run.StoppedAtCostCap = true;
            b.Run.SectionsLeft = true;
        }
        return { Kind: 'stop', Interruption: null, StoppedAtIndex: idx };
    }

    const sharedOverlayForPrompt: ResolvedGraphOverlayConfig = {
        ...primaryConfig,
        GroundingMode: broadestGroundingMode,
        TargetGraphs: state.TargetConfigs,
    };

    // STRICTLY ONE extraction model call per section across all target graphs (D60).
    state.SectionsAttempted++;
    const rawResult = await callSharedExtractor(
        state.Extractor,
        {
            GraphID: primaryConfig.GraphID!,
            OverlayConfig: sharedOverlayForPrompt,
            Section: baseSection,
            ExistingConcepts: sharedCandidates,
            ConceptTypes: activeBuckets[0].Shared.ConceptTypes,
            GroundingTargets: sharedGroundingTargets,
            EdgeTypeRules: MergeEdgeTypeRules(activeBuckets.map((b) => b.Shared.EdgeTypeRules)),
            AuthorityTiers: state.AuthorityTiers,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
            ReportProgress: (m) => context.ReportProgress(m),
        },
        activeBuckets,
        costTracker,
        spendKey,
        combinedHash,
        state.NewFatalSectionHashes,
        () => {
            state.SharedModelCallCount++;
        },
    );

    // Finding 137: permanently skip sections whose media type is unsupported by all configured models.
    if (rawResult.MediaUnsupportedPermanent) {
        const reason = rawResult.SkipReason ?? rawResult.UnavailableReason ?? 'Media type is permanently unsupported by all configured extraction models';
        state.SkippedOverLimitCount++;
        state.LastSkipReason = reason;
        if (state.ItemState.SkippedHashes?.get(skipKey) !== skipTag) {
            state.NewSkippedSectionHashes.set(skipKey, skipTag);
            context.Log.Warning(`GraphStage: permanently skipping unsupported media section '${baseSection.SectionID}': ${reason}`);
        }
        return { Kind: 'next' };
    }

    if (!rawResult.ModelResolved) {
        if (rawResult.CostUSD !== undefined) {
            state.SharedModelCallCount++;
        }
        const reason = rawResult.UnavailableReason ?? 'no runnable AI model resolved';
        for (const b of activeBuckets) {
            b.Run.UnavailableReason = reason;
        }
        const totalPersisted = buckets.reduce((sum, b) => sum + b.Run.PersistedConceptCount, 0);
        const interruption =
            state.SharedModelCallCount === 0 && totalPersisted === 0 ? Outcome.Skipped(`GraphStage skipped: ${reason}`) : null;
        return { Kind: 'stop', Interruption: interruption, StoppedAtIndex: idx };
    }
    state.SharedModelCallCount++;
    for (const b of activeBuckets) {
        b.Run.ModelCallCount++;
    }

    // Strip any existing-concept ID bindings so each target resolves strictly against its own graph.
    const neutralResult = StripCrossGraphConceptBindings(rawResult, sharedCandidates);
    await fanOutSectionToTargets(activeBuckets, idx, cacheKey, neutralResult, candidatesByGraph, sharedGroundingTargets, state);

    const hasMore = hasRemainingSectionForAnyBucket(
        buckets,
        idx,
        state.PromptFingerprint,
        state.ItemState.FatalHashes,
        state.NewFatalSectionHashes,
        state.ItemState.SkippedHashes,
        state.NewSkippedSectionHashes,
    );
    const anyUnknownCost = activeBuckets.some((b) => b.Run.CostUnknown) || Boolean(costTracker.IsCostUnknown?.(spendKey));
    if (hasMore && (anyUnknownCost || costTracker.GetSpend(spendKey) >= primaryConfig.MaxCostPerRunUSD)) {
        for (const b of buckets) {
            if (anyUnknownCost) b.Run.CostUnknown = true;
            b.Run.StoppedAtCostCap = !anyUnknownCost;
            b.Run.SectionsLeft = true;
        }
        return { Kind: 'stop', Interruption: null, StoppedAtIndex: idx + 1 };
    }
    return { Kind: 'next' };
}

async function selectPerTargetCandidates(
    pendingBuckets: readonly TargetExecutionBucket[],
    idx: number,
    chunkVector: readonly number[] | undefined,
    vectorAdapter: ICanonVectorPipelineAdapter | null,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<{ ActiveBuckets: TargetExecutionBucket[]; CandidatesByGraph: UUIDMap<ExistingGraphConceptSeed[]> }> {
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
                b.Sections[idx].SectionID,
                [`existing concepts could not be retrieved or checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`],
                context,
            );
        }
    }
    return { ActiveBuckets: activeBuckets, CandidatesByGraph: candidatesByGraph };
}

/** Independent per-target fan-out: failure on Graph A never corrupts or blocks Graph B. */
async function fanOutSectionToTargets(
    activeBuckets: readonly TargetExecutionBucket[],
    idx: number,
    cacheKey: string,
    neutralResult: ExtractSectionConceptsResult,
    candidatesByGraph: UUIDMap<ExistingGraphConceptSeed[]>,
    sharedGroundingTargets: readonly SchemaGroundingTarget[],
    state: MultiTargetSectionLoopState,
): Promise<void> {
    for (const b of activeBuckets) {
        const targetCandidates = candidatesByGraph.Get(b.GraphID) ?? [];
        const targetGrounding = FilterGroundingForMode(sharedGroundingTargets, b.Config.GroundingMode);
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
                state.Store,
                state.Context,
                {
                    VectorAdapter: state.VectorAdapter,
                    CostTracker: state.CostTracker,
                    SpendKey: state.SpendKey,
                    ConceptMatchMinScoreOverride: b.ConceptMatchMinScoreOverride,
                    TypeConfig: state.TypeConfig,
                    SourceConfig: state.SourceConfig,
                    LegacyInMemoryConcepts: b.LegacyInMemoryConcepts,
                },
            );
            if (succeeded) {
                b.Run.NextHashes[cacheKey] = b.Sections[idx].ContentHash;
                b.Run.HashesChanged = true;
            }
        } catch (targetErr) {
            const reason = targetErr instanceof Error ? targetErr.message : String(targetErr);
            FailSection(b.Run, b.Sections[idx].SectionID, [`target graph '${b.GraphID}' persistence failed: ${reason}`], state.Context);
        }
    }
}

async function persistMultiTargetHashes(
    itemID: string,
    buckets: readonly TargetExecutionBucket[],
    record: WorkingRecord,
    store: IGraphOverlayStore | null,
    context: StageContext,
    existingError: Error | null,
): Promise<Error | null> {
    let firstError = existingError;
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
    return firstError;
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
        // Finding 131 & 147: verify each target graph exists AND the run's user may write to it.
        let missingGraphReason: string | undefined;
        if (store?.LoadGraphType) {
            const graphType = await store.LoadGraphType(graphID, context.ContextUser, context.Provider);
            if (!graphType) {
                missingGraphReason = `target graph '${graphID}' does not exist in MJ: Graphs`;
                context.Log.Error(`GraphStage: ${missingGraphReason}; skipping writes to it`);
            }
        }
        if (!missingGraphReason) {
            const writeCheck = await CheckUserCanWriteTargetGraph(graphID, store, context);
            if (!writeCheck.Allowed) {
                missingGraphReason = writeCheck.Reason ?? `write permission denied on target graph '${graphID}'`;
                context.Log.Error(`GraphStage: ${missingGraphReason}; skipping writes to it`);
            }
        }

        const edgeTypeRules =
            !missingGraphReason && store?.LoadEdgeTypeRules
                ? await store.LoadEdgeTypeRules(graphID, context.ContextUser, context.Provider)
                : [];
        const cachedHashes = !missingGraphReason ? await loadTargetSectionHashMap(itemID, graphID, record, store, context) : {};

        let legacyConcepts: ExistingGraphConceptSeed[] | undefined;
        let legacyGroundingTargets: SchemaGroundingTarget[] | undefined;
        if (!missingGraphReason && isLegacyInMemory && store) {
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
            ...(missingGraphReason ? { MissingGraphReason: missingGraphReason } : {}),
        });
    }
    return buckets;
}

/**
 * Finding 124 (1b.3, D60) cross-graph candidate isolation for the single shared extraction prompt:
 * pre-existing concepts from target graph G enter the shared prompt ONLY when G is explicitly
 * proven readable by every content reader AND every reader of every target graph in `targetGraphIDs`
 * (`store.IsGraphReadableByAllTargetGraphReaders(G, targetGraphIDs) === true`). Fails closed if
 * unimplemented or on any error (logging the error). Concepts created earlier in this SAME item run
 * from the current document remain eligible because every target graph is already ingesting this item.
 */
async function selectCrossGraphSafePromptCandidates(
    sectionID: string,
    activeBuckets: readonly TargetExecutionBucket[],
    targetGraphIDs: readonly string[],
    candidatesByGraph: UUIDMap<ExistingGraphConceptSeed[]>,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ExistingGraphConceptSeed[]> {
    const cap = ResolvePromptConceptCandidateCap(context.Configuration[PROMPT_CONCEPT_CANDIDATE_CAP_KEY]);
    if (cap <= 0) {
        return [];
    }
    const eligible: ExistingGraphConceptSeed[] = [];
    const seenIDs = new UUIDSet();
    for (const bucket of activeBuckets) {
        const candidates = candidatesByGraph.Get(bucket.GraphID) ?? [];
        if (candidates.length === 0) {
            continue;
        }
        let graphReadableByAllTargets = false;
        if (store?.IsGraphReadableByAllTargetGraphReaders) {
            try {
                graphReadableByAllTargets = await store.IsGraphReadableByAllTargetGraphReaders(
                    bucket.GraphID,
                    targetGraphIDs,
                    context.ContextUser,
                    context.Provider,
                );
            } catch (err) {
                const reason = err instanceof Error ? err.message : String(err);
                context.Log.Error(
                    `GraphStage: cross-graph readability check failed for graph '${bucket.GraphID}' on section '${sectionID}'; omitting its pre-existing concepts from the shared prompt: ${reason}`,
                );
                graphReadableByAllTargets = false; // Fail closed: never leak candidates across graphs on permission read error
            }
        }
        for (const candidate of candidates) {
            if (seenIDs.Has(candidate.ConceptID)) {
                continue;
            }
            if (graphReadableByAllTargets || bucket.Run.CreatedConceptIDs.Has(candidate.ConceptID)) {
                seenIDs.Add(candidate.ConceptID);
                eligible.push(candidate);
            }
        }
    }
    const chosen = eligible.slice(0, cap);
    const dropped = eligible.length - chosen.length;
    if (dropped > 0) {
        context.Log.Info(
            `GraphStage: section '${sectionID}': ${dropped} cross-graph eligible concept candidate(s) not offered; the cap of ${cap} was reached`,
        );
    }
    return chosen;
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
        if (!request.Signal.aborted && IsFatalModelExtractionError(err)) {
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

function hasRemainingSectionForAnyBucket(
    buckets: readonly TargetExecutionBucket[],
    currentIdx: number,
    promptFingerprint: string,
    existingFatal: ReadonlyMap<string, string>,
    newFatal: ReadonlyMap<string, string>,
    existingSkipped?: ReadonlyMap<string, string>,
    newSkipped?: ReadonlyMap<string, string>,
): boolean {
    const total = buckets[0]?.Sections.length ?? 0;
    for (let i = Math.max(0, currentIdx + 1); i < total; i++) {
        const baseSec = buckets[0].Sections[i];
        const fatalKey = NormalizeFatalSectionKey(baseSec.SectionID);
        const combinedHash = ComputeCombinedSectionHash(buckets, i);
        if (existingFatal.get(fatalKey) === combinedHash || newFatal.get(fatalKey) === combinedHash) continue;
        const skipKey = NormalizeSkippedSectionKey(baseSec.SectionID);
        const skipTag = ComputeSkippedSectionHash(combinedHash, promptFingerprint, baseSec.MediaContentTag);
        if (baseSec.MediaSkippedOverLimit || existingSkipped?.get(skipKey) === skipTag || newSkipped?.get(skipKey) === skipTag) continue;
        const cacheKey = SectionCacheKey(baseSec);
        if (buckets.some((b) => b.CachedHashes[cacheKey] !== b.Sections[i].ContentHash)) return true;
    }
    return false;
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
