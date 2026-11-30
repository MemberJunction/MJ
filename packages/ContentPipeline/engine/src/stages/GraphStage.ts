/**
 * @fileoverview The `Graph` stage of the content pipeline (`GraphStage`).
 *
 * Runs as an opt-in GraphRAG / Canon overlay after `Segment`, `Tag`, and `Embed`:
 *   1. Resolves {@link ResolvedGraphOverlayConfig} from `ContentSource.Configuration` (`GraphOverlay`),
 *      `ContentSourceType.Configuration`, and `context.Configuration`.
 *   2. Preflights Canon's ONE configured embedding model and writable vector index (D64). When
 *      unconfigured on a real database, stops immediately with `Outcome.Fatal`, notifies
 *      administrators via `NotificationEngine`, writes zero rows, and makes zero LLM calls — never
 *      falling back to local embeddings or lexical word matching.
 *   3. Resolves a model-backed {@link IGraphModelExtractor} (default `'ManagedPrompt'`; legacy
 *      `'Deterministic'` maps to model extraction with zero rule-based fallback).
 *   4. Loads chunks (including `VectorRecordID`) and small lookup tables only — ZERO whole-graph
 *      concept loads and ZERO full grounding-catalog loads.
 *   5. Batch-fetches stored chunk vectors once per item (never re-embedding chunks). For each
 *      uncached section, selects concept and grounding candidates strictly by vector similarity in
 *      Canon's shared vector space (+ `run.InRunConceptVectors` for in-run visibility), then applies
 *      readability rules post-search ONLY to the returned IDs.
 *   6. Runs post-extraction semantic concept matching (`MatchSectionConcepts`) against Canon's
 *      vector index + `InRunConceptVectors`, executes all 5 model verdicts deterministically, writes
 *      ONLY `Status = 'Proposed'` rows, and syncs newly written concepts into Canon's vector index
 *      + `MJ: Entity Record Documents` + `run.InRunConceptVectors`.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDMap } from '@memberjunction/global';
import {
    BaseConceptSynthesizer,
    BasePipelineStage,
    ContentChunkSeedInput,
    ContentSourceGraphOverlayConfig,
    DEFAULT_GRAPH_SYNTHESIZER_KEY,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    FinalizeGraphOverlayConfig,
    GraphAuthorityTier,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    GraphTypeDescriptor,
    IGraphModelExtractor,
    IsGraphModelExtractor,
    MergeGraphOverlayConfig,
    Outcome,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    StageDeclaration,
    StageOutcome,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import {
    CanonEmbeddingConfigResolver,
    IsCanonEmbeddingConfigResolved,
    NotifyAdminsCanonEmbeddingUnconfigured,
} from '../graph/CanonEmbeddingConfig.js';
import { LookupFetchedVector } from '../graph/CanonVectorStore.js';
import {
    BuildGraphSectionInputs,
    LoadChunksForGraphRecord,
    LoadTagsForGraphRecord,
    ResolveExtractionPromptFingerprint,
} from '../graph/GraphStageSectionLoader.js';
import {
    LEGACY_DETERMINISTIC_CONCEPT_SYNTHESIZER,
    MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
    ManagedPromptConceptSynthesizer,
} from '../ManagedPromptConceptSynthesizer.js';
import { type ConceptReadabilityMemo, ConceptReadabilityReadError } from './EntityConceptReadabilityReader.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { GroundingTargetReadError, type GroundingCandidateRef } from './EntityGroundingTargetReader.js';
import { CostFromExtractionError, type GraphExtractionCostTracker, ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import { type GraphItemState, NormalizeFatalSectionKey } from './GraphStageItemState.js';
import { ExecuteMultiTargetExtraction, IsFatalModelExtractionError, PersistGraphItemOutcome } from './GraphStageMultiTarget.js';
import { BuildExecutionSummary, type ExtractionRunState, FailSection, FinalGraphOutcome, NewExtractionRunState } from './GraphStageRunState.js';
import {
    type ICanonVectorPipelineAdapter,
    type SectionRunInputs,
    ValidateAndPersistSection,
} from './GraphStageSectionPersister.js';
import {
    BuildProductionCanonVectorAdapter,
    LoadGraphSourceConfiguration,
    ResolveGraphTargetOverlayConfigs,
    ResolveInjectedCanonVectorAdapter,
    SelectLegacyInMemoryCandidates,
    SelectLegacyInMemoryGroundingTargets,
    SelectVectorPromptCandidates,
} from './GraphStageVectorAdapter.js';
import { TAG_STAGE } from './TagStage.js';

void ManagedPromptConceptSynthesizer;

/** What the section loop of one item works with. */
interface SectionLoopInputs {
    readonly Sections: readonly GraphExtractionSectionInput[];
    readonly CachedHashes: Readonly<Record<string, string>>;
    readonly Shared: SectionRunInputs;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Extractor: IGraphModelExtractor;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly Store: IGraphOverlayStore | null;
    readonly VectorAdapter: ICanonVectorPipelineAdapter | null;
    readonly StoredChunkVectors: ReadonlyMap<string, number[]>;
    /** Populated ONLY for injected non-DB in-memory test stores without a vector adapter. */
    readonly LegacyInMemoryConcepts?: ExistingGraphConceptSeed[];
    /** Loaded per-item fatal section hashes & retry state (Finding 116). */
    readonly ItemState: GraphItemState;
    /** Optional explicit per-target similarity threshold override. */
    readonly ConceptMatchMinScoreOverride?: number;
}

/** Stage registration key for the Graph overlay stage. */
export const GRAPH_STAGE = 'Graph';

/**
 * Governance lifecycle status shared by synthesized `MJ: Graph Concepts` and `MJ: Graph Edges`,
 * derived directly from the generated entity field types (`MJGraphConceptEntity['Status']` and `MJGraphEdgeEntity['Status']`).
 */
export type GraphStageUpsertStatus = Extract<MJGraphConceptEntity['Status'], MJGraphEdgeEntity['Status']>;

/**
 * Strongly-typed persistence & lookup adapter for `MJ: Graph Concepts` and `MJ: Graph Edges`.
 * Production implementations (`EntityGraphOverlayStore`) perform ONLY targeted ID/name lookups
 * and never load the full graph or full grounding catalog.
 */
export interface IGraphOverlayStore {
    /** Hydrate ONLY the given concept IDs in `graphID` (batched `WhereAnyOf('ID', ids)`). Throws on read error. */
    LoadConceptsByIDs?(graphID: string, conceptIDs: readonly string[], contextUser: UserInfo, provider: IMetadataProvider): Promise<ExistingGraphConceptSeed[]>;
    /** Look up existing concepts in `graphID` matching ONLY the given exact concept names. */
    LookupConceptsByNames?(graphID: string, names: readonly string[], contextUser: UserInfo, provider: IMetadataProvider): Promise<ExistingGraphConceptSeed[]>;
    /** @deprecated Legacy in-memory test store hook only (never called when a vector adapter is active). */
    LoadExistingConcepts?(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<ExistingGraphConceptSeed[]>;
    /** Of `concepts` in `graphID`, the ones every reader of `contentItemID` may already read (finding 82). */
    FilterConceptsReadableByItemReaders?(
        graphID: string,
        isCanonGraph: boolean,
        contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        memo?: ConceptReadabilityMemo,
    ): Promise<ExistingGraphConceptSeed[]>;
    /** Filters ONLY vector-returned grounding candidate IDs to those every content reader may see. */
    FilterGroundingTargetsReadableByEveryContentReader?(
        candidates: readonly GroundingCandidateRef[],
        groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SchemaGroundingTarget[]>;
    /** Optional loader for active `MJ: Graph Concept Types`. */
    LoadConceptTypes?(contextUser: UserInfo, provider: IMetadataProvider): Promise<GraphConceptTypeDescriptor[]>;
    /** Optional loader for active `MJ: Graph Authority Tiers`. */
    LoadAuthorityTiers?(contextUser: UserInfo, provider: IMetadataProvider): Promise<GraphAuthorityTierDescriptor[]>;
    /** Optional loader for the target graph's `MJ: Graph Types` row. */
    LoadGraphType?(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<GraphTypeDescriptor | null>;
    /** @deprecated Legacy in-memory test store hook only. */
    LoadGroundingTargets?(groundingMode: ResolvedGraphOverlayConfig['GroundingMode'], contextUser: UserInfo, provider: IMetadataProvider): Promise<SchemaGroundingTarget[]>;
    /** Optional loader for `MJ: Graph Edge Types` + `MJ: Graph Edge Type Endpoints` rules. */
    LoadEdgeTypeRules?(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<GraphExtractionEdgeTypeRule[]>;
    /** Optional loader for persisted per-section content hashes (zero-schema-change cache). */
    LoadExtractionSectionHashes?(contentItemID: string, graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<Record<string, string>>;
    /** Optional writer for persisted per-section content hashes. */
    SaveExtractionSectionHashes?(contentItemID: string, graphID: string, hashes: Readonly<Record<string, string>>, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
    /** Optional override for loading chunks when not present on `record.Children`. */
    LoadItemChunks?(
        contentItemID: string,
        contentSourceID: string,
        contentItemTitle: string | null,
        tags: readonly string[],
        authorityTier: GraphAuthorityTier | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ContentChunkSeedInput[]>;
    /** Optional override for loading tag names when not present on `record.GetExtension('Tag', 'tags')`. */
    LoadItemTags?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string[]>;
    /** Optional cached check of whether every content reader may read `graphID` (findings 82, 120, D60). */
    IsGraphReadableByEveryContentReader?(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<boolean>;
    /** Optional cached check of whether every content reader AND every target graph reader may read `sourceGraphID` (Finding 124, D60). */
    IsGraphReadableByAllTargetGraphReaders?(sourceGraphID: string, targetGraphIDs: readonly string[], contextUser: UserInfo, provider: IMetadataProvider): Promise<boolean>;
    /** Optional loader for `GraphStage`'s isolated per-item state (`MJ: Content Item Attributes`, finding 116). */
    LoadGraphItemState?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<GraphItemState>;
    /** Optional writer marking `GraphOverlay:State = 'Complete'` and clearing Graph retry attributes (finding 116). */
    SaveGraphItemComplete?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
    /** Optional writer recording `GraphOverlay:State = 'Retry'` and exponential backoff delay (finding 116). */
    SaveGraphItemRetry?(contentItemID: string, nextRetryCount: number, contextUser: UserInfo, provider: IMetadataProvider): Promise<number>;
    /** Optional writer marking `GraphOverlay:State = 'Fatal'` and clearing Graph retry attributes (finding 116). */
    SaveGraphItemFatal?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
    /** Optional writer recording `GraphFatal:<sectionKey> = <hash>` attributes (finding 116). */
    SaveFatalSectionHashes?(contentItemID: string, fatalHashes: ReadonlyMap<string, string>, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
    /** Write a new concept into the target graph, or verify an existing one without modifying it. */
    UpsertConcept(
        graphID: string,
        concept: SynthesizedGraphConcept,
        status: GraphStageUpsertStatus,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        parentConceptID?: string | null,
    ): Promise<string>;
    /** Upsert synthesized edges anchored at the persisted concept ID. */
    UpsertEdges(
        graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: GraphStageUpsertStatus,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number>;
}

/**
 * Summary attached to `record.SetExtension('Graph', 'summary', summary)` after `GraphStage` executes.
 */
export interface GraphStageExecutionSummary {
    GraphID: string;
    OverlayConfig: ResolvedGraphOverlayConfig;
    SynthesizedResults: Array<{
        ConceptID: string;
        Status: MJGraphConceptEntity['Status'];
        EdgeStatus: GraphStageUpsertStatus;
        Concept: SynthesizedGraphConcept;
        Edges: SynthesizedGraphEdge[];
        PromptRunID: string | null;
    }>;
    PersistedConceptCount: number;
    PersistedEdgeCount: number;
    ProcessedSectionCount: number;
    CachedSectionCount: number;
    ModelCallCount: number;
    AccumulatedCostUSD: number;
    CostCapUSD: number;
    StoppedAtCostCap: boolean;
    /**
     * True when a model call's cost was unknown (finding 86): it is never counted as zero, the run
     * stops after that call, and the cost cap could not be enforced.
     */
    CostUnknown: boolean;
    RejectedEntryCount: number;
    /** Why entries were rejected, one line each, prefixed with the section ID (finding 85). */
    RejectionReasons: string[];
    /**
     * Sections whose extraction failed (an unparseable payload, missing chunk vector, malformed
     * matcher verdict, every entry rejected, or the model call threw). Their content hashes are
     * not saved, so the next run extracts them again.
     */
    FailedSections: Array<{ SectionID: string; Reasons: string[] }>;
    /** Non-null when the run stopped early because Canon embedding or the model was unavailable. */
    UnavailableReason?: string | null;
    /** Per-target execution summaries when a Content Source routes to 2+ target graphs (D60). */
    TargetSummaries?: GraphStageExecutionSummary[];
}

/**
 * The `Graph` stage of the content pipeline.
 */
@RegisterClass(BasePipelineStage, GRAPH_STAGE)
export class GraphStage extends BasePipelineStage {
    public readonly Name = GRAPH_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField: string | null = null;

    /**
     * GraphStage owns its own done/retry/fatal state in `MJ: Content Item Attributes` (Finding 116)
     * so `PipelineProcessor` never writes or clears `ContentItem.RetryCount`/`RetryAfter`.
     */
    public override get IsolatesRetryState(): boolean {
        return true;
    }

    private static _defaultStore: IGraphOverlayStore | null = null;

    /**
     * Run-scoped production store cache keyed by provider (Finding 120): reuses one
     * `EntityGraphOverlayStore` across items in a run so lookup catalogs and graph-permission
     * checks are queried once per run instead of once per item.
     */
    private readonly runStoreByProvider = new WeakMap<IMetadataProvider, EntityGraphOverlayStore>();

    /** Register or clear a process-wide default {@link IGraphOverlayStore}. */
    public static SetDefaultStore(store: IGraphOverlayStore | null): void {
        GraphStage._defaultStore = store;
    }

    /** Return the currently registered default {@link IGraphOverlayStore}, if any. */
    public static GetDefaultStore(): IGraphOverlayStore | null {
        return GraphStage._defaultStore;
    }

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text', 'Title', 'Decorator', 'Modality'],
            Writes: [],
            ReadsExtensions: ['Pipeline.contentSourceID', 'Pipeline.fileID', 'Pipeline.mediaBlocks', 'Pipeline.embedContent', `${TAG_STAGE}.tags`],
            WritesExtensions: [`${GRAPH_STAGE}.summary`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before graph overlay started');
        }

        const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null;
        const { explicitGraphID, typeConfig, sourceConfig } = await LoadGraphSourceConfiguration(sourceID, context);
        const mergedConfig = MergeGraphOverlayConfig(explicitGraphID, typeConfig, sourceConfig, context.Configuration);
        const primaryGraphID = explicitGraphID?.trim() || mergedConfig.GraphID?.trim() || null;
        const hasTargetGraphs = Boolean(mergedConfig.TargetGraphs && mergedConfig.TargetGraphs.length > 0);
        const enabled = mergedConfig.EnableGraphOverlay === true;

        if (!enabled) {
            return Outcome.Skipped('Graph overlay is disabled for this content source');
        }
        if (!primaryGraphID && !hasTargetGraphs) {
            return Outcome.Skipped('Graph overlay is enabled but no GraphID is configured');
        }

        const store = this.resolveStore(context);

        // D64: Check Canon's ONE embedding configuration FIRST on production DB runs (before loading
        // chunks or calling any LLM). Zero fallback to local embedding or word matching.
        const vectorAdapterOrStop = await this.resolveVectorAdapter(record, mergedConfig, store, context);
        if (vectorAdapterOrStop instanceof StageOutcome) {
            return vectorAdapterOrStop;
        }
        const vectorAdapter = vectorAdapterOrStop;

        const authorityTiers = store?.LoadAuthorityTiers
            ? await store.LoadAuthorityTiers(context.ContextUser, context.Provider)
            : [];
        const targetConfigs = await ResolveGraphTargetOverlayConfigs(explicitGraphID, mergedConfig, authorityTiers, store, context);
        if (targetConfigs.length === 0) {
            return Outcome.Skipped('Graph overlay is enabled but no GraphID is configured');
        }
        const primaryOverlayConfig: ResolvedGraphOverlayConfig = {
            ...targetConfigs[0],
            TargetGraphs: targetConfigs,
        };

        const extractor = this.resolveModelExtractor(primaryOverlayConfig, context.Configuration);
        if (!extractor) {
            return Outcome.Skipped(
                `GraphStage skipped: no model-backed extractor resolved for SynthesizerKey '${primaryOverlayConfig.SynthesizerKey}'`,
            );
        }

        const resolution = await extractor.CanResolveModel({
            OverlayConfig: primaryOverlayConfig,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
        });
        if (!resolution.Resolved) {
            return Outcome.Skipped(
                `GraphStage skipped: ${resolution.Reason ?? 'no resolvable AI model or AI configuration'}`,
            );
        }

        const tagNames = await LoadTagsForGraphRecord(record, store, context);
        const chunkTier =
            targetConfigs.length === 1
                ? { Name: primaryOverlayConfig.AuthorityTier, ID: primaryOverlayConfig.AuthorityTierID }
                : { Name: null, ID: null };
        const chunks = await LoadChunksForGraphRecord(
            record,
            sourceID ?? 'unscoped-source',
            tagNames,
            chunkTier,
            store,
            context,
        );
        if (chunks.length === 0) {
            return Outcome.Skipped('Content Item has no sections/chunks for graph extraction');
        }

        const itemState = await this.loadItemState(record, store, context);
        if (itemState instanceof StageOutcome) {
            return itemState;
        }

        const explicitThresholds = this.collectExplicitThresholds(mergedConfig);
        if (targetConfigs.length >= 2) {
            return ExecuteMultiTargetExtraction({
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
            });
        }

        return this.executeExtractionOverSections(
            record,
            chunks,
            primaryOverlayConfig,
            authorityTiers,
            store,
            vectorAdapter,
            extractor,
            sourceID,
            itemState,
            explicitThresholds.Get(primaryOverlayConfig.GraphID!),
            context,
        );
    }

    private async resolveVectorAdapter(
        record: WorkingRecord,
        mergedConfig: ContentSourceGraphOverlayConfig,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<ICanonVectorPipelineAdapter | null | StageOutcome> {
        const injected = ResolveInjectedCanonVectorAdapter(context.Configuration);
        if (injected) {
            return injected;
        }

        const requireConfig =
            context.Configuration['RequireCanonEmbeddingConfig'] === true ||
            store instanceof EntityGraphOverlayStore ||
            (store === null && !context.IsTest);

        if (!requireConfig) {
            return null;
        }

        const resolved = await CanonEmbeddingConfigResolver.Resolve(
            context.ContextUser,
            context.Provider,
            context.Configuration,
        );
        if (!IsCanonEmbeddingConfigResolved(resolved)) {
            await NotifyAdminsCanonEmbeddingUnconfigured({
                Failure: resolved,
                GraphID: mergedConfig.GraphID ?? null,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
            });
            context.Log.Error(resolved.UserMessage);
            context.ReportProgress(resolved.UserMessage);
            const partialOverlay = FinalizeGraphOverlayConfig(mergedConfig);
            const emptyRun = NewExtractionRunState({});
            emptyRun.UnavailableReason = resolved.UserMessage;
            record.SetExtension(
                GRAPH_STAGE,
                'summary',
                BuildExecutionSummary(emptyRun, mergedConfig.GraphID ?? '', partialOverlay, 0, 0),
            );
            return Outcome.Fatal(resolved.UserMessage);
        }

        return BuildProductionCanonVectorAdapter(resolved, store, context);
    }

    private async executeExtractionOverSections(
        record: WorkingRecord,
        chunks: readonly ContentChunkSeedInput[],
        overlayConfig: ResolvedGraphOverlayConfig,
        authorityTiers: readonly GraphAuthorityTierDescriptor[],
        store: IGraphOverlayStore | null,
        vectorAdapter: ICanonVectorPipelineAdapter | null,
        extractor: IGraphModelExtractor,
        sourceID: string | null,
        itemState: GraphItemState,
        conceptMatchMinScoreOverride: number | undefined,
        context: StageContext,
    ): Promise<StageOutcome> {
        const targetGraphID = overlayConfig.GraphID!;
        const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
        const loaded = await this.loadItemInputs(itemID, record, overlayConfig, authorityTiers, store, vectorAdapter, context);
        if (loaded instanceof StageOutcome) {
            await PersistGraphItemOutcome({
                Record: record,
                Store: store,
                Context: context,
                ItemState: itemState,
                NewFatalSectionHashes: new Map(),
                Outcome: loaded,
                FirstError: null,
                HasRemainingWork: true,
            });
            return loaded;
        }
        const { Shared: shared, CachedHashes: cachedHashes, LegacyInMemoryConcepts: legacyConcepts } = loaded;
        const spendKey = sourceID ?? targetGraphID;
        const costTracker = ResolveGraphCostTracker(context.Configuration);
        const promptFingerprint = await ResolveExtractionPromptFingerprint(overlayConfig.ExtractionPromptName, context);
        const sections = BuildGraphSectionInputs(record, chunks, overlayConfig, promptFingerprint);

        // Batch-fetch stored chunk vectors ONCE per item for uncached non-fatal sections.
        let storedChunkVectors = new Map<string, number[]>();
        if (vectorAdapter) {
            const uncachedVectorIDs = sections
                .filter(
                    (s) =>
                        cachedHashes[this.sectionCacheKey(s)] !== s.ContentHash &&
                        itemState.FatalHashes.get(NormalizeFatalSectionKey(s.SectionID)) !== s.ContentHash,
                )
                .map((s) => s.VectorRecordID)
                .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
            if (uncachedVectorIDs.length > 0) {
                try {
                    storedChunkVectors = await vectorAdapter.FetchChunkVectors(uncachedVectorIDs);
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

        const run = NewExtractionRunState(cachedHashes);
        const loop: SectionLoopInputs = {
            Sections: sections,
            CachedHashes: cachedHashes,
            Shared: shared,
            OverlayConfig: overlayConfig,
            Extractor: extractor,
            CostTracker: costTracker,
            SpendKey: spendKey,
            Store: store,
            VectorAdapter: vectorAdapter,
            StoredChunkVectors: storedChunkVectors,
            LegacyInMemoryConcepts: legacyConcepts,
            ItemState: itemState,
            ...(conceptMatchMinScoreOverride !== undefined ? { ConceptMatchMinScoreOverride: conceptMatchMinScoreOverride } : {}),
        };

        let interruption: StageOutcome | null = null;
        let firstError: Error | null = null;
        let lastSectionIdx = -1;
        try {
            const result = await this.extractSections(loop, run, context);
            interruption = result.Interruption;
            lastSectionIdx = result.LastIndex;
        } catch (err) {
            firstError = err instanceof Error ? err : new Error(String(err));
            lastSectionIdx = run.FailedSections.length > 0
                ? sections.findIndex((s) => s.SectionID === run.FailedSections[run.FailedSections.length - 1].SectionID)
                : -1;
        }
        // Finding 92: whatever ended the loop, the hashes of the sections that finished are saved.
        if (run.HashesChanged) {
            try {
                await this.saveSectionHashMap(itemID, targetGraphID, run.NextHashes, record, store, context);
            } catch (saveErr) {
                const message = `GraphStage could not save the section hashes of item '${itemID}': ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`;
                context.Log.Error(message);
                firstError ??= new Error(message);
            }
        }
        if (interruption?.Status === 'Skipped') {
            return interruption;
        }
        const accumulatedCostUSD = costTracker.GetSpend(spendKey);
        record.SetExtension(GRAPH_STAGE, 'summary', BuildExecutionSummary(run, targetGraphID, overlayConfig, sections.length, accumulatedCostUSD));
        const finalOutcome = firstError ? null : (interruption ?? FinalGraphOutcome(run, overlayConfig, accumulatedCostUSD, targetGraphID, context));
        const hasRemainingWork = lastSectionIdx >= 0 && this.hasRemainingUncachedSection(sections, lastSectionIdx, run.NextHashes, itemState.FatalHashes, run.NewFatalSectionHashes);
        await PersistGraphItemOutcome({
            Record: record,
            Store: store,
            Context: context,
            ItemState: itemState,
            NewFatalSectionHashes: run.NewFatalSectionHashes,
            Outcome: finalOutcome,
            FirstError: firstError,
            HasRemainingWork: hasRemainingWork,
        });
        if (firstError) {
            throw firstError;
        }
        return finalOutcome!;
    }

    /**
     * Loads ONLY small lookup tables (`ConceptTypes`, `EdgeTypeRules`, `CachedHashes`).
     * Never loads the full graph or full grounding catalog on production stores (Slice 6.1 §7).
     */
    private async loadItemInputs(
        itemID: string,
        record: WorkingRecord,
        overlayConfig: ResolvedGraphOverlayConfig,
        authorityTiers: readonly GraphAuthorityTierDescriptor[],
        store: IGraphOverlayStore | null,
        vectorAdapter: ICanonVectorPipelineAdapter | null,
        context: StageContext,
    ): Promise<{ Shared: SectionRunInputs; CachedHashes: Record<string, string>; LegacyInMemoryConcepts?: ExistingGraphConceptSeed[] } | StageOutcome> {
        const graphID = overlayConfig.GraphID!;
        try {
            const conceptTypes = store?.LoadConceptTypes ? await store.LoadConceptTypes(context.ContextUser, context.Provider) : [];
            const edgeTypeRules = store?.LoadEdgeTypeRules ? await store.LoadEdgeTypeRules(graphID, context.ContextUser, context.Provider) : [];
            const cachedHashes = await this.loadSectionHashMap(itemID, graphID, record, store, context);

            let legacyConcepts: ExistingGraphConceptSeed[] | undefined;
            let legacyGroundingTargets: SchemaGroundingTarget[] | undefined;
            // Only consult deprecated in-memory hooks for injected non-DB test stores with no vector adapter.
            if (!vectorAdapter && store && !(store instanceof EntityGraphOverlayStore)) {
                if (store.LoadExistingConcepts) {
                    legacyConcepts = [...(await store.LoadExistingConcepts(graphID, context.ContextUser, context.Provider))];
                }
                if (store.LoadGroundingTargets && overlayConfig.GroundingMode !== 'none') {
                    legacyGroundingTargets = await store.LoadGroundingTargets(overlayConfig.GroundingMode, context.ContextUser, context.Provider);
                }
            }

            return {
                Shared: {
                    ConceptTypes: conceptTypes,
                    EdgeTypeRules: edgeTypeRules,
                    AuthorityTiers: authorityTiers,
                    ...(legacyGroundingTargets ? { LegacyInMemoryGroundingTargets: legacyGroundingTargets } : {}),
                },
                CachedHashes: cachedHashes,
                ...(legacyConcepts ? { LegacyInMemoryConcepts: legacyConcepts } : {}),
            };
        } catch (err) {
            const message = `GraphStage could not read what item '${itemID}' needs, so nothing was extracted and it will be retried: ${err instanceof Error ? err.message : String(err)}`;
            context.Log.Error(message);
            context.ReportProgress(message);
            return Outcome.Retry(message);
        }
    }

    /** Extracts each section not already extracted or fatally failed, until done or stopped. */
    private async extractSections(
        loop: SectionLoopInputs,
        run: ExtractionRunState,
        context: StageContext,
    ): Promise<{ Interruption: StageOutcome | null; LastIndex: number }> {
        const { Sections: sections, CachedHashes: cachedHashes, CostTracker: costTracker, SpendKey: spendKey, OverlayConfig: overlayConfig, ItemState: itemState } = loop;
        for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
            const section = sections[sectionIdx];
            if (context.Signal.aborted) {
                return { Interruption: Outcome.Retry('cancelled during graph concept extraction'), LastIndex: sectionIdx };
            }
            const fatalKey = NormalizeFatalSectionKey(section.SectionID);
            if (itemState.FatalHashes.get(fatalKey) === section.ContentHash) {
                run.FatalSkippedSectionCount++;
                continue;
            }
            const cacheKey = this.sectionCacheKey(section);
            if (cachedHashes[cacheKey] === section.ContentHash) {
                run.CachedSectionCount++;
                continue;
            }
            if (costTracker.IsCostUnknown?.(spendKey)) {
                run.CostUnknown = true;
                run.SectionsLeft = true;
                return { Interruption: null, LastIndex: sectionIdx };
            }
            if (costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD) {
                run.StoppedAtCostCap = true;
                run.SectionsLeft = true;
                return { Interruption: null, LastIndex: sectionIdx };
            }

            const step = await this.extractOneSection(section, loop, run, context);
            if (step === 'skip-item') {
                return {
                    Interruption: Outcome.Skipped(`GraphStage skipped: ${run.UnavailableReason ?? 'no runnable AI model resolved'}`),
                    LastIndex: sectionIdx,
                };
            }
            if (step === 'stop') {
                return { Interruption: null, LastIndex: sectionIdx };
            }
            const moreToDo = this.hasRemainingUncachedSection(sections, sectionIdx, cachedHashes, itemState.FatalHashes, run.NewFatalSectionHashes);
            if (moreToDo && (run.CostUnknown || costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD)) {
                run.StoppedAtCostCap = !run.CostUnknown;
                run.SectionsLeft = true;
                return { Interruption: null, LastIndex: sectionIdx };
            }
        }
        return { Interruption: null, LastIndex: sections.length - 1 };
    }

    /**
     * One section: retrieve semantic candidates using the stored chunk vector (never re-embedding
     * chunks), apply readability rules post-search, call the extractor, run post-extraction concept
     * matching, validate and persist.
     */
    private async extractOneSection(
        section: GraphExtractionSectionInput,
        loop: SectionLoopInputs,
        run: ExtractionRunState,
        context: StageContext,
    ): Promise<'next' | 'stop' | 'skip-item'> {
        const { OverlayConfig: overlayConfig, Store: store, Shared: shared, VectorAdapter: vectorAdapter } = loop;
        if (section.MediaLoadError) {
            FailSection(run, section.SectionID, [section.MediaLoadError], context);
            return 'next';
        }
        let candidates: ExistingGraphConceptSeed[];
        let groundingSelected: SchemaGroundingTarget[];

        if (vectorAdapter) {
            const chunkVector = LookupFetchedVector(loop.StoredChunkVectors, section.VectorRecordID);
            if (!section.VectorRecordID || !chunkVector) {
                FailSection(
                    run,
                    section.SectionID,
                    ['section chunk has no stored vector in Canon vector index; re-run Embed before Graph extraction'],
                    context,
                );
                return 'next';
            }

            try {
                candidates = await SelectVectorPromptCandidates(section, chunkVector, vectorAdapter, run, overlayConfig, store, context);
            } catch (err) {
                FailSection(run, section.SectionID, [`existing concepts could not be retrieved or checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`], context);
                return 'next';
            }

            try {
                const groundingRes = await vectorAdapter.QueryGroundingCandidates(
                    chunkVector,
                    overlayConfig.GroundingMode,
                    vectorAdapter.Settings.PromptGroundingTopK,
                    vectorAdapter.Settings.PromptGroundingOverfetchFactor,
                    vectorAdapter.Settings.PromptGroundingMinScore,
                );
                groundingSelected = groundingRes.Selected;
                if (groundingRes.DroppedCount > 0) {
                    context.Log.Info(
                        `GraphStage: section '${section.SectionID}': ${groundingRes.DroppedCount} relevant grounding target(s) not offered; the cap of ${vectorAdapter.Settings.PromptGroundingTopK} was reached`,
                    );
                }
            } catch (err) {
                FailSection(run, section.SectionID, [`grounding targets could not be read for this section: ${err instanceof Error ? err.message : String(err)}`], context);
                return 'next';
            }
        } else {
            // Injected non-DB in-memory test store with no vector adapter (zero lexical word matching).
            try {
                candidates = await SelectLegacyInMemoryCandidates(section, loop.LegacyInMemoryConcepts ?? [], run, overlayConfig, store, context);
            } catch (err) {
                FailSection(run, section.SectionID, [`existing concepts could not be checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`], context);
                return 'next';
            }
            groundingSelected = SelectLegacyInMemoryGroundingTargets(
                section,
                shared.LegacyInMemoryGroundingTargets ?? [],
                overlayConfig.GroundingMode,
                context,
            );
        }

        const rawResult = await this.callExtractor(
            loop.Extractor,
            {
                GraphID: overlayConfig.GraphID!,
                OverlayConfig: overlayConfig,
                Section: section,
                ExistingConcepts: candidates,
                ConceptTypes: shared.ConceptTypes,
                GroundingTargets: groundingSelected,
                EdgeTypeRules: shared.EdgeTypeRules,
                AuthorityTiers: shared.AuthorityTiers,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                Signal: context.Signal,
                ReportProgress: (m) => context.ReportProgress(m),
            },
            run,
            loop.CostTracker,
            loop.SpendKey,
        );

        if (!rawResult.ModelResolved) {
            if (rawResult.CostUSD !== undefined) {
                run.ModelCallCount++;
            }
            run.UnavailableReason = rawResult.UnavailableReason ?? 'no runnable AI model resolved';
            return run.ModelCallCount === 0 && run.PersistedConceptCount === 0 ? 'skip-item' : 'stop';
        }
        run.ModelCallCount++;

        let succeeded: boolean;
        try {
            succeeded = await ValidateAndPersistSection(
                { Section: section, Result: rawResult, Candidates: candidates, GroundingTargets: groundingSelected },
                shared,
                overlayConfig,
                run,
                store,
                context,
                {
                    VectorAdapter: vectorAdapter,
                    CostTracker: loop.CostTracker,
                    SpendKey: loop.SpendKey,
                    ...(loop.ConceptMatchMinScoreOverride !== undefined
                        ? { ConceptMatchMinScoreOverride: loop.ConceptMatchMinScoreOverride }
                        : {}),
                    LegacyInMemoryConcepts: loop.LegacyInMemoryConcepts,
                },
            );
        } catch (err) {
            if (err instanceof ConceptReadabilityReadError || err instanceof GroundingTargetReadError) {
                FailSection(run, section.SectionID, [`readability check failed: ${err.message}`], context);
                return 'next';
            }
            throw err;
        }
        if (succeeded) {
            run.NextHashes[this.sectionCacheKey(section)] = section.ContentHash;
            run.HashesChanged = true;
        }
        return 'next';
    }

    private async callExtractor(
        extractor: IGraphModelExtractor,
        request: ExtractSectionConceptsRequest,
        run: ExtractionRunState,
        costTracker: GraphExtractionCostTracker,
        spendKey: string,
    ): Promise<ExtractSectionConceptsResult> {
        let result: ExtractSectionConceptsResult;
        try {
            result = await extractor.ExtractSection(request);
        } catch (err) {
            const cost = err instanceof Error ? CostFromExtractionError(err) : undefined;
            if (cost !== undefined) {
                run.ModelCallCount++;
                this.recordSpend(cost, run, costTracker, spendKey);
            }
            run.FailedSections.push({ SectionID: request.Section.SectionID, Reasons: [err instanceof Error ? err.message : String(err)] });
            if (IsFatalModelExtractionError(err)) {
                run.NewFatalSectionHashes.set(NormalizeFatalSectionKey(request.Section.SectionID), request.Section.ContentHash);
            }
            throw err;
        }
        if (result.CostUSD !== undefined) {
            this.recordSpend(result.CostUSD, run, costTracker, spendKey);
        } else if (result.ModelResolved) {
            this.recordSpend(null, run, costTracker, spendKey);
        }
        return result;
    }

    private recordSpend(cost: number | null, run: ExtractionRunState, costTracker: GraphExtractionCostTracker, spendKey: string): void {
        if (cost === null) {
            run.CostUnknown = true;
            costTracker.MarkCostUnknown?.(spendKey);
            return;
        }
        costTracker.AddSpend(spendKey, cost);
    }

    private hasRemainingUncachedSection(
        sections: readonly GraphExtractionSectionInput[],
        currentIndex: number,
        cachedHashes: Readonly<Record<string, string>>,
        existingFatal?: ReadonlyMap<string, string>,
        newFatal?: ReadonlyMap<string, string>,
    ): boolean {
        for (let i = currentIndex + 1; i < sections.length; i++) {
            const candidate = sections[i];
            const fatalKey = NormalizeFatalSectionKey(candidate.SectionID);
            if (existingFatal?.get(fatalKey) === candidate.ContentHash || newFatal?.get(fatalKey) === candidate.ContentHash) {
                continue;
            }
            if (cachedHashes[this.sectionCacheKey(candidate)] !== candidate.ContentHash) {
                return true;
            }
        }
        return false;
    }

    private sectionCacheKey(section: GraphExtractionSectionInput): string {
        return `sec-${section.Sequence}:${section.SectionID}`;
    }

    private async loadSectionHashMap(
        itemID: string,
        graphID: string,
        record: WorkingRecord,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<Record<string, string>> {
        if (!context.IsTest && store?.LoadExtractionSectionHashes && record.Identity.RecordID) {
            return store.LoadExtractionSectionHashes(record.Identity.RecordID, graphID, context.ContextUser, context.Provider);
        }
        return record.GetExtension<Record<string, string>>(GRAPH_STAGE, `hashes:${graphID}:${itemID}`) ?? {};
    }

    private async saveSectionHashMap(
        itemID: string,
        graphID: string,
        hashes: Readonly<Record<string, string>>,
        record: WorkingRecord,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<void> {
        record.SetExtension(GRAPH_STAGE, `hashes:${graphID}:${itemID}`, { ...hashes });
        if (!context.IsTest && store?.SaveExtractionSectionHashes && record.Identity.RecordID) {
            await store.SaveExtractionSectionHashes(record.Identity.RecordID, graphID, hashes, context.ContextUser, context.Provider);
        }
    }

    private resolveModelExtractor(
        overlayConfig: ResolvedGraphOverlayConfig,
        configuration: StageContext['Configuration'],
    ): IGraphModelExtractor | null {
        const injected = configuration['ModelExtractor'];
        if (IsGraphModelExtractor(injected)) {
            return injected;
        }

        const requestedKey = overlayConfig.SynthesizerKey?.trim();
        const effectiveKey =
            !requestedKey || requestedKey === LEGACY_DETERMINISTIC_CONCEPT_SYNTHESIZER
                ? MANAGED_PROMPT_CONCEPT_SYNTHESIZER
                : requestedKey;

        const resolved = BaseConceptSynthesizer.Resolve(effectiveKey) ??
            BaseConceptSynthesizer.Resolve(DEFAULT_GRAPH_SYNTHESIZER_KEY);
        return IsGraphModelExtractor(resolved) ? resolved : null;
    }

    private collectExplicitThresholds(merged: ContentSourceGraphOverlayConfig): UUIDMap<number> {
        const map = new UUIDMap<number>();
        for (const t of merged.TargetGraphs ?? []) {
            if (t.GraphID?.trim() && typeof t.ConceptMatchThreshold === 'number' && Number.isFinite(t.ConceptMatchThreshold)) {
                map.Set(t.GraphID.trim(), t.ConceptMatchThreshold);
            }
        }
        return map;
    }

    private async loadItemState(
        record: WorkingRecord,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<GraphItemState | StageOutcome> {
        if (context.IsTest || !store?.LoadGraphItemState || !record.Identity.RecordID) {
            return { State: null, RetryCount: 0, FatalHashes: new Map<string, string>() };
        }
        try {
            return await store.LoadGraphItemState(record.Identity.RecordID, context.ContextUser, context.Provider);
        } catch (err) {
            const message = `GraphStage could not read Graph item state for '${record.Identity.RecordID}': ${err instanceof Error ? err.message : String(err)}`;
            context.Log.Error(message);
            context.ReportProgress(message);
            return Outcome.Retry(message);
        }
    }

    private resolveStore(context: StageContext): IGraphOverlayStore | null {
        const configStore = context.Configuration['GraphOverlayStore'];
        if (configStore && typeof configStore === 'object' && 'UpsertConcept' in configStore) {
            return configStore as IGraphOverlayStore;
        }
        if (GraphStage._defaultStore) {
            return GraphStage._defaultStore;
        }
        if (!context.IsTest) {
            let cached = this.runStoreByProvider.get(context.Provider);
            if (!cached) {
                cached = new EntityGraphOverlayStore();
                this.runStoreByProvider.set(context.Provider, cached);
            }
            return cached;
        }
        return null;
    }
}
