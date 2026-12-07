/**
 * @fileoverview The `Graph` stage of the content pipeline (`GraphStage`).
 *
 * Opt-in GraphRAG / Canon overlay after `Segment`, `Tag`, and `Embed`: validates config via
 * `IsGraphBuildingEnabled`, preflights Canon's embedding config (D64), loads chunks & small
 * lookup tables (zero whole-graph scans), selects vector candidates with post-search readability
 * filtering, runs `MatchSectionConcepts`, writes `Status = 'Proposed'` rows, and persists isolated
 * per-item state in `MJ: Content Item Attributes` (Findings 116–155).
 *
 * @module @memberjunction/content-pipeline
 */

import { randomUUID } from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
    IsGraphBuildingEnabled,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    ResolveGraphOverlayTargetGraphIDs,
    ValidateGraphOverlayConfigShape,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDSet } from '@memberjunction/global';
import {
    BasePipelineStage,
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphAuthorityTier,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    GraphTypeDescriptor,
    IGraphModelExtractor,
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
import { WhereEqual } from '../Filters.js';
import { LookupFetchedVector } from '../graph/CanonVectorStore.js';
import {
    BuildGraphSectionInputs,
    LoadChunksForGraphRecord,
    LoadTagsForGraphRecord,
    ResolveExtractionPromptFingerprint,
} from '../graph/GraphStageSectionLoader.js';
import { ManagedPromptConceptSynthesizer } from '../ManagedPromptConceptSynthesizer.js';
import { type ConceptReadabilityMemo, ConceptReadabilityReadError } from './EntityConceptReadabilityReader.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { GroundingTargetReadError, type GroundingCandidateRef } from './EntityGroundingTargetReader.js';
import { CostFromExtractionError, type GraphExtractionCostTracker, ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import {
    ComputeSkippedSectionHash,
    type GraphItemState,
    type GraphSourceConfigSnapshot,
    HasRemainingSectionWithFingerprint,
    IsFatalModelExtractionError,
    NormalizeFatalSectionKey,
    NormalizeSkippedSectionKey,
    PersistGraphItemOutcome,
    type PersistItemOutcomeResult,
} from './GraphStageItemState.js';
import { ResolveLiveExtractionPromptFingerprint } from './GraphStagePromptFingerprint.js';
import { ExecuteMultiTargetExtraction } from './GraphStageMultiTarget.js';
import {
    AugmentPromptFingerprintWithModels,
    CheckUserCanWriteTargetGraph,
    CollectExplicitTargetThresholds,
    FetchSingleTargetChunkVectors,
    LoadSingleTargetItemInputs,
    ResolveGraphModelExtractor,
    ResolveGraphVectorAdapter,
    SectionCacheKey,
    StripEnablementFromTypeConfig,
} from './GraphStageMultiTargetHelpers.js';
import { BuildExecutionSummary, type ExtractionRunState, FailSection, FinalGraphOutcome, NewExtractionRunState } from './GraphStageRunState.js';
import {
    type ICanonVectorPipelineAdapter,
    type SectionRunInputs,
    ValidateAndPersistSection,
} from './GraphStageSectionPersister.js';
import {
    LoadGraphSourceConfiguration,
    ResolveGraphTargetOverlayConfigs,
    SelectLegacyInMemoryCandidates,
    SelectLegacyInMemoryGroundingTargets,
    SelectVectorPromptCandidates,
} from './GraphStageVectorAdapter.js';
import { TAG_STAGE } from './TagStage.js';

void ManagedPromptConceptSynthesizer;
const MIN_GRAPH_POSTGRES_MAJOR = 16; // PostgreSQL 16 introduced pg_input_is_valid() required by Graph ScopeFilter (Finding 170)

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
    /** Newly permanently skipped section hashes (`GraphSkipped:<section>`, Finding 137/139). */
    readonly NewSkippedSectionHashes: Map<string, string>;
    /** Active extraction prompt/model/config fingerprint folded into `GraphSkipped:*` keys (Finding 137). */
    readonly PromptFingerprint: string;
    /** Number of sections for which this item actually attempted model extraction (Finding 163). */
    SectionsAttempted: number;
    /** True when THIS item's own embedding backfill/grounding lookup triggered unknown cost (Finding 163). */
    ItemTriggeredUnknownCost: boolean;
    SkippedOverLimitCount: number;
    LastSkipReason: string | null;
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
    /** Optional check of whether `contextUser` may write concepts/edges to `graphID` (Finding 147/131/420). */
    CanUserWriteGraph?(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<boolean>;
    /** Optional per-run/item tracking scope keyed by `runToken` so concurrent items never clobber each other (Findings 454 & 462). */
    RunWithTrackingScope?<T>(runToken: string, work: () => Promise<T>): Promise<T>;
    /** Optional per-run tracking reset for a specific `runToken` (or standalone default bucket). */
    ResetRunTracking?(runToken?: string): void;
    /** Optional loader for `GraphStage`'s isolated per-item state (`MJ: Content Item Attributes`, finding 116). */
    LoadGraphItemState?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<GraphItemState>;
    /** Optional writer marking `GraphOverlay:State = 'Complete'` and clearing Graph retry attributes (finding 116). */
    SaveGraphItemComplete?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<void>;
    /** Optional writer recording `GraphOverlay:State = 'Retry'` and exponential backoff delay (finding 116). */
    SaveGraphItemRetry?(contentItemID: string, nextRetryCount: number, contextUser: UserInfo, provider: IMetadataProvider): Promise<number>;
    /** Optional writer incrementing persisted `RetryCount` directly from storage, transitioning to `Fatal` past `maxRetries` (Finding 192). */
    IncrementGraphItemRetry?(contentItemID: string, maxRetries: number, detail: string, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<PersistItemOutcomeResult>;
    /** Optional writer marking `GraphOverlay:State = 'Fatal'` with optional reason and clearing Graph retry attributes (findings 116, 140). */
    SaveGraphItemFatal?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider, reason?: string | null, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<void>;
    /** Optional writer marking `GraphOverlay:State = 'Skipped'` with optional reason so permanently skipped items are not endlessly re-selected (findings 139, 147). */
    SaveGraphItemSkipped?(contentItemID: string, reason: string | null | undefined, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<void>;
    /** Required isolated check returning the subset of `conceptIDs` in `graphID` whose status is `'Rejected'` (D68, Finding 178). */
    LoadRejectedConceptIDs(graphID: string, conceptIDs: readonly string[], contextUser: UserInfo, provider: IMetadataProvider): Promise<UUIDSet>;
    /** Required targeted lookup of `'Rejected'` concepts in `graphID` matching any name or synonym in `names` (D68, Findings 171 & 178). */
    LookupRejectedConceptsByNameOrSynonym(graphID: string, names: readonly string[], contextUser: UserInfo, provider: IMetadataProvider): Promise<ExistingGraphConceptSeed[]>;
    /** Optional writer recording `GraphFatal:<sectionKey> = <hash>` attributes (finding 116). */
    SaveFatalSectionHashes?(contentItemID: string, fatalHashes: ReadonlyMap<string, string>, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
    /** Optional writer recording `GraphSkipped:<sectionKey> = <tag>` attributes for permanently skipped sections (finding 139). */
    SaveSkippedSectionHashes?(contentItemID: string, skippedHashes: ReadonlyMap<string, string>, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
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

/** Breakdown of why raw extracted concepts did not result in newly written rows (Finding 1254). */
export interface GraphStageConceptDropReasons {
    ExtractorValidationRejected: number;
    StageValidationRejected: number;
    PolicyNotWritten: number;
    SameNameConflictDedup: number;
    TaxonomyOrBudgetCap: number;
    SectionOrMatcherFailed: number;
}

/** Reconciled concept extraction, binding, persistence, and drop counts for one item or target graph (Finding 1254). */
export interface GraphStageConceptAccounting {
    RawExtractedCount: number;
    SynthesizedCount: number;
    PersistedNewCount: number;
    MatchedExistingCount: number;
    DroppedCount: number;
    DropReasons: GraphStageConceptDropReasons;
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
    ConceptAccounting?: GraphStageConceptAccounting;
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
        const pgProv = context.Provider as IMetadataProvider & { PlatformKey?: string; ServerMajorVersion?: number | null };
        if (pgProv?.PlatformKey === 'postgresql' && typeof pgProv.ServerMajorVersion === 'number' && pgProv.ServerMajorVersion < MIN_GRAPH_POSTGRES_MAJOR) {
            const pgMsg = `graph building needs PostgreSQL 16 or later (connected PostgreSQL major version: ${pgProv.ServerMajorVersion})`;
            context.Log.Error(pgMsg); context.ReportProgress(pgMsg);
            return Outcome.Skipped(pgMsg);
        }

        const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null;
        const { explicitGraphID, typeConfig, sourceConfig } = await LoadGraphSourceConfiguration(sourceID, context);
        const store = this.resolveStore(context);
        // Findings 454 & 462: isolate per-item tracking under a unique run token (never globally
        // resetting another concurrent item's map) and expire/clear ONLY this run's key in finally.
        const runToken = `${record.Identity.RecordID ?? record.Identity.EphemeralID}:${randomUUID()}`;
        const runWork = (): Promise<StageOutcome> =>
            this.runWithStore(record, context, sourceID, explicitGraphID, typeConfig, sourceConfig, store);
        if (store?.RunWithTrackingScope) {
            return await store.RunWithTrackingScope(runToken, runWork);
        }
        try {
            return await runWork();
        } finally {
            store?.ResetRunTracking?.(runToken);
        }
    }

    private async runWithStore(
        record: WorkingRecord,
        context: StageContext,
        sourceID: string | null,
        explicitGraphID: string | null,
        typeConfig: StageContext['Configuration'] | undefined,
        sourceConfig: StageContext['Configuration'] | undefined,
        store: IGraphOverlayStore | null,
    ): Promise<StageOutcome> {

        // Finding 141, 155 & 174: validate persisted ContentSource.Configuration (including raw malformed JSON)
        // via context.Provider rather than global KnowledgeHubMetadataEngine.Instance, logging at one level only.
        let rawSourceConfig: StageContext['Configuration'] | string | undefined = sourceConfig;
        if (!rawSourceConfig && sourceID && context.Provider && 'RunView' in context.Provider && typeof context.Provider.RunView === 'function') {
            const rawRes = await RunView.FromMetadataProvider(context.Provider).RunView<Pick<MJContentSourceEntity, 'ID' | 'Configuration'>>(
                { EntityName: 'MJ: Content Sources', Fields: ['ID', 'Configuration'], ExtraFilter: WhereEqual({ ID: sourceID }), ResultType: 'simple', MaxRows: 1 },
                context.ContextUser,
            );
            if (!rawRes.Success) {
                const readErr = `GraphStage failed to read ContentSource '${sourceID}' Configuration: ${rawRes.ErrorMessage || 'unknown error'}`;
                LogError(readErr); context.Log.Error(readErr); context.ReportProgress(readErr);
                // Finding 183 & 186: persist Retry through PersistGraphItemOutcome so unreadable sources increment RetryCount and transition to Fatal after maxRetries.
                return this.persistRetryOutcome(record, store, context, readErr);
            }
            if (rawRes.Results?.[0]?.Configuration) rawSourceConfig = rawRes.Results[0].Configuration;
        }
        if (rawSourceConfig) {
            const shapeCheck = ValidateGraphOverlayConfigShape(rawSourceConfig);
            if (!shapeCheck.Valid) {
                const invalidMessage = `Invalid/legacy GraphOverlay configuration on ContentSource '${sourceID ?? 'unknown'}' (legacy shapes are not read by Canon): ${shapeCheck.Errors.join(' ')} Migrate to canonical shape: { "GraphOverlay": { "Enabled": true, "GraphID": "<graph-uuid>" } }.`;
                context.Log.Error(invalidMessage); context.ReportProgress(invalidMessage);
                return this.persistTerminalOutcome(record, store, context, Outcome.Fatal(invalidMessage));
            }
        }

        // Finding 141 & 155: ONE canonical enablement decision (`IsGraphBuildingEnabled`); typeConfig never turns graph building on.
        const sanitizedTypeConfig = StripEnablementFromTypeConfig(typeConfig);
        const runOverlayObj = context.Configuration['GraphOverlay'];
        const hasExplicitRunEnabled = typeof runOverlayObj === 'object' && runOverlayObj !== null && !Array.isArray(runOverlayObj) && 'Enabled' in runOverlayObj && (runOverlayObj as Record<string, unknown>)['Enabled'] !== undefined;
        const enabled = hasExplicitRunEnabled ? IsGraphBuildingEnabled(context.Configuration) : IsGraphBuildingEnabled(sourceConfig);

        if (!enabled) {
            if (hasExplicitRunEnabled) return Outcome.Skipped('Graph overlay is disabled by run-level configuration override');
            const sourceOverlay = sourceConfig?.['GraphOverlay'];
            const explicitlyDisabledOnSource = typeof sourceOverlay === 'object' && sourceOverlay !== null && !Array.isArray(sourceOverlay) && (sourceOverlay as Record<string, unknown>)['Enabled'] === false;
            if (!explicitlyDisabledOnSource && (explicitGraphID || sourceOverlay !== undefined)) {
                const graphHint = explicitGraphID?.trim() || '<graph-uuid>';
                context.Log.Warning(`GraphStage: ContentSource '${sourceID ?? 'unknown'}' lacks canonical GraphOverlay.Enabled === true; migrate Configuration to { "GraphOverlay": { "Enabled": true, "GraphID": "${graphHint}" } } to enable graph building.`);
            }
            return this.persistTerminalOutcome(record, store, context, Outcome.Skipped('Graph overlay is disabled for this content source'));
        }

        const mergedConfig = MergeGraphOverlayConfig(explicitGraphID, sanitizedTypeConfig, sourceConfig, context.Configuration);
        mergedConfig.Enabled = true;
        const targetGraphIDs = ResolveGraphOverlayTargetGraphIDs(
            explicitGraphID,
            hasExplicitRunEnabled ? context.Configuration : sourceConfig,
        );
        const primaryGraphID = targetGraphIDs[0] ?? explicitGraphID?.trim() ?? mergedConfig.GraphID?.trim() ?? null;
        if (!primaryGraphID && !(mergedConfig.TargetGraphs && mergedConfig.TargetGraphs.length > 0)) {
            return this.persistTerminalOutcome(record, store, context, Outcome.Skipped('Graph overlay is enabled but no GraphID is configured'));
        }

        // D64: Check Canon's ONE embedding configuration FIRST (before loading chunks or calling any LLM).
        const spendKey = sourceID ?? primaryGraphID ?? '';
        const vectorAdapterOrStop = await ResolveGraphVectorAdapter(record, mergedConfig, store, context, spendKey || undefined);
        if (vectorAdapterOrStop instanceof StageOutcome) {
            return vectorAdapterOrStop;
        }
        const vectorAdapter = vectorAdapterOrStop;

        const authorityTiers = store?.LoadAuthorityTiers
            ? await store.LoadAuthorityTiers(context.ContextUser, context.Provider)
            : [];
        const targetConfigs = await ResolveGraphTargetOverlayConfigs(explicitGraphID, mergedConfig, authorityTiers, store, context);
        if (targetConfigs.length === 0) {
            return this.persistTerminalOutcome(record, store, context, Outcome.Skipped('Graph overlay is enabled but no GraphID is configured'));
        }
        const primaryOverlayConfig: ResolvedGraphOverlayConfig = {
            ...targetConfigs[0],
            TargetGraphs: targetConfigs,
        };

        const extractor = ResolveGraphModelExtractor(primaryOverlayConfig, context.Configuration);
        if (!extractor) {
            return this.persistTerminalOutcome(record, store, context, Outcome.Skipped(`GraphStage skipped: no model-backed extractor resolved for SynthesizerKey '${primaryOverlayConfig.SynthesizerKey}'`));
        }

        const resolution = await extractor.CanResolveModel({ OverlayConfig: primaryOverlayConfig, ContextUser: context.ContextUser, Provider: context.Provider });
        if (!resolution.Resolved) {
            return this.persistTerminalOutcome(record, store, context, Outcome.Skipped(`GraphStage skipped: ${resolution.Reason ?? 'no resolvable AI model or AI configuration'}`));
        }

        const tagNames = await LoadTagsForGraphRecord(record, store, context);
        const chunkTier = targetConfigs.length === 1
            ? { Name: primaryOverlayConfig.AuthorityTier, ID: primaryOverlayConfig.AuthorityTierID }
            : { Name: null, ID: null };
        const chunks = await LoadChunksForGraphRecord(record, sourceID ?? 'unscoped-source', tagNames, chunkTier, store, context);
        if (chunks.length === 0) {
            return this.persistTerminalOutcome(record, store, context, Outcome.Skipped('Content Item has no sections/chunks for graph extraction'));
        }

        const itemState = await this.loadItemState(record, store, context);
        if (itemState instanceof StageOutcome) return itemState;

        const explicitThresholds = CollectExplicitTargetThresholds(mergedConfig);
        if (targetConfigs.length >= 2) {
            return ExecuteMultiTargetExtraction({
                Record: record, Chunks: chunks, TargetConfigs: targetConfigs, ExplicitThresholdByGraphID: explicitThresholds,
                AuthorityTiers: authorityTiers, Store: store, VectorAdapter: vectorAdapter, Extractor: extractor,
                SourceID: sourceID, ItemState: itemState, Context: context,
            });
        }

        return this.executeExtractionOverSections(
            record, chunks, primaryOverlayConfig, authorityTiers, store, vectorAdapter, extractor, sourceID, itemState,
            explicitThresholds.Get(primaryOverlayConfig.GraphID!), context,
        );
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

        const spendKey = sourceID ?? targetGraphID;
        const costTracker = ResolveGraphCostTracker(context.Configuration);
        const costUnknownBeforeItem = Boolean(costTracker.IsCostUnknown?.(spendKey));

        // Finding 147/131: verify the run's user may write concepts/edges to the target graph before extraction.
        const writeCheck = await CheckUserCanWriteTargetGraph(targetGraphID, store, context);
        if (!writeCheck.Allowed) {
            const deniedMessage = writeCheck.Reason ?? `GraphStage denied: user cannot write to target graph '${targetGraphID}'`;
            context.Log.Error(deniedMessage);
            context.ReportProgress(deniedMessage);
            return this.persistTerminalOutcome(record, store, context, Outcome.Fatal(deniedMessage), itemState);
        }

        const loaded = await LoadSingleTargetItemInputs(itemID, record, overlayConfig, authorityTiers, store, vectorAdapter, context);
        if (loaded instanceof StageOutcome) {
            const persisted = await PersistGraphItemOutcome({
                Record: record,
                Store: store,
                Context: context,
                ItemState: itemState,
                NewFatalSectionHashes: new Map(),
                Outcome: loaded,
                FirstError: null,
                HasRemainingWork: true,
            });
            return persisted.TransitionedToFatal ? Outcome.Fatal(persisted.FatalReason ?? loaded.Message ?? 'GraphStage max retries exceeded') : loaded;
        }
        const { Shared: shared, CachedHashes: cachedHashes, LegacyInMemoryConcepts: legacyConcepts } = loaded;
        const basePromptFingerprint = await ResolveExtractionPromptFingerprint(overlayConfig.ExtractionPromptName, context);
        const promptFingerprint = await ResolveLiveExtractionPromptFingerprint(
            basePromptFingerprint,
            overlayConfig.ExtractionPromptName,
            overlayConfig.AIConfigurationID,
            context,
            AugmentPromptFingerprintWithModels,
        );
        const sections = BuildGraphSectionInputs(record, chunks, overlayConfig, promptFingerprint);

        const sectionsForVectorFetch = sections.filter(
            (s) =>
                !s.MediaSkippedOverLimit &&
                itemState.SkippedHashes?.get(NormalizeSkippedSectionKey(s.SectionID)) !==
                    ComputeSkippedSectionHash(s.ContentHash, promptFingerprint, s.MediaContentTag),
        );
        const chunkVectorsOrStop = await FetchSingleTargetChunkVectors(
            itemID,
            sectionsForVectorFetch,
            cachedHashes,
            itemState,
            vectorAdapter,
            record,
            store,
            context,
        );
        if (chunkVectorsOrStop instanceof StageOutcome) {
            return chunkVectorsOrStop;
        }
        const storedChunkVectors = chunkVectorsOrStop;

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
            NewSkippedSectionHashes: new Map<string, string>(),
            PromptFingerprint: promptFingerprint,
            SectionsAttempted: 0,
            ItemTriggeredUnknownCost: false,
            SkippedOverLimitCount: 0,
            LastSkipReason: null,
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
            await PersistGraphItemOutcome({
                Record: record,
                Store: store,
                Context: context,
                ItemState: itemState,
                NewFatalSectionHashes: run.NewFatalSectionHashes,
                NewSkippedSectionHashes: loop.NewSkippedSectionHashes,
                Outcome: interruption,
                FirstError: null,
                HasRemainingWork: false,
            });
            return interruption;
        }
        const accumulatedCostUSD = costTracker.GetSpend(spendKey);
        record.SetExtension(GRAPH_STAGE, 'summary', BuildExecutionSummary(run, targetGraphID, overlayConfig, sections.length, accumulatedCostUSD));
        const allSectionsPermanentlySkipped =
            !firstError &&
            !interruption &&
            loop.SkippedOverLimitCount > 0 &&
            loop.SkippedOverLimitCount >= sections.length &&
            run.PersistedConceptCount === 0 &&
            !run.HashesChanged &&
            run.CachedSectionCount === 0 &&
            run.FailedSections.length === 0 &&
            run.FatalSkippedSectionCount === 0;
        const finalOutcome = firstError
            ? null
            : allSectionsPermanentlySkipped
              ? Outcome.Skipped(
                    `GraphStage skipped ${loop.SkippedOverLimitCount} section(s)${loop.LastSkipReason ? `: ${loop.LastSkipReason}` : ''}`,
                )
              : (interruption ?? FinalGraphOutcome(run, overlayConfig, accumulatedCostUSD, targetGraphID, context));
        const hasRemainingWork =
            lastSectionIdx >= 0 &&
            HasRemainingSectionWithFingerprint(sections, lastSectionIdx, run.NextHashes, itemState, run.NewFatalSectionHashes, loop.NewSkippedSectionHashes, promptFingerprint);
        const itemTriggeredUnknownCost =
            loop.ItemTriggeredUnknownCost || (!costUnknownBeforeItem && (run.CostUnknown || Boolean(costTracker.IsCostUnknown?.(spendKey))));
        const stoppedBeforeExtraction =
            loop.SectionsAttempted === 0 &&
            !itemTriggeredUnknownCost &&
            (run.StoppedAtCostCap || run.CostUnknown) &&
            run.FailedSections.length === 0 &&
            !run.UnavailableReason &&
            !firstError;
        const persisted = await PersistGraphItemOutcome({
            Record: record,
            Store: store,
            Context: context,
            ItemState: itemState,
            NewFatalSectionHashes: run.NewFatalSectionHashes,
            NewSkippedSectionHashes: loop.NewSkippedSectionHashes,
            Outcome: finalOutcome,
            FirstError: firstError,
            HasRemainingWork: hasRemainingWork,
            StoppedAtCostCap: run.StoppedAtCostCap && run.FailedSections.length === 0 && !run.UnavailableReason,
            StoppedBeforeExtraction: stoppedBeforeExtraction,
            MadeProgress: run.HashesChanged || run.PersistedConceptCount > 0,
        });
        if (firstError) {
            throw firstError;
        }
        if (persisted.TransitionedToFatal) {
            return Outcome.Fatal(persisted.FatalReason ?? finalOutcome?.Message ?? 'GraphStage max retries exceeded');
        }
        return finalOutcome!;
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
            // Finding 137 & 139: check MediaSkippedOverLimit & fingerprint-keyed GraphSkipped:* BEFORE MediaLoadError.
            const skipKey = NormalizeSkippedSectionKey(section.SectionID);
            const skipTag = ComputeSkippedSectionHash(section.ContentHash, loop.PromptFingerprint, section.MediaContentTag);
            if (section.MediaSkippedOverLimit || itemState.SkippedHashes?.get(skipKey) === skipTag) {
                loop.SkippedOverLimitCount++;
                loop.LastSkipReason = section.SkipReason ?? loop.LastSkipReason ?? 'Media payload exceeded configured size limit';
                if (itemState.SkippedHashes?.get(skipKey) !== skipTag) {
                    loop.NewSkippedSectionHashes.set(skipKey, skipTag);
                    context.Log.Warning(`GraphStage: permanently skipping oversized section '${section.SectionID}': ${loop.LastSkipReason}`);
                }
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
            const moreToDo = HasRemainingSectionWithFingerprint(
                sections, sectionIdx, cachedHashes, itemState, run.NewFatalSectionHashes, loop.NewSkippedSectionHashes, loop.PromptFingerprint,
            );
            const isCostUnknown = run.CostUnknown || Boolean(costTracker.IsCostUnknown?.(spendKey));
            if (moreToDo && (isCostUnknown || costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD)) {
                if (isCostUnknown) run.CostUnknown = true;
                run.StoppedAtCostCap = !isCostUnknown;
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

        // Finding 142 & 163: stop before calling the extractor if THIS item's own backfill/grounding embedding spend hit unknown cost or cap.
        if (run.CostUnknown || loop.CostTracker.IsCostUnknown?.(loop.SpendKey)) {
            run.CostUnknown = true;
            run.SectionsLeft = true;
            loop.ItemTriggeredUnknownCost = true;
            return 'stop';
        }
        if (loop.CostTracker.GetSpend(loop.SpendKey) >= overlayConfig.MaxCostPerRunUSD) {
            run.StoppedAtCostCap = true;
            run.SectionsLeft = true;
            return 'stop';
        }

        loop.SectionsAttempted++;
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

        // Finding 137 & 162: permanently skip sections whose media type is unsupported by all configured models.
        if (rawResult.MediaUnsupportedPermanent) {
            const skipKey = NormalizeSkippedSectionKey(section.SectionID);
            const skipTag = ComputeSkippedSectionHash(section.ContentHash, loop.PromptFingerprint, section.MediaContentTag);
            const skipReason = rawResult.SkipReason ?? rawResult.UnavailableReason ?? 'Media type is permanently unsupported by all configured extraction models';
            loop.SkippedOverLimitCount++;
            loop.LastSkipReason = skipReason;
            if (loop.ItemState.SkippedHashes?.get(skipKey) !== skipTag) {
                loop.NewSkippedSectionHashes.set(skipKey, skipTag);
                context.Log.Warning(`GraphStage: permanently skipping unsupported media section '${section.SectionID}': ${skipReason}`);
            }
            return 'next';
        }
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
            if (!request.Signal.aborted && IsFatalModelExtractionError(err)) {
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

    private sectionCacheKey(section: GraphExtractionSectionInput): string {
        return SectionCacheKey(section);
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

    private async persistTerminalOutcome(
        record: WorkingRecord, store: IGraphOverlayStore | null, context: StageContext, outcome: StageOutcome,
        itemState: GraphItemState = { State: null, RetryCount: 0, FatalHashes: new Map() },
    ): Promise<StageOutcome> {
        await PersistGraphItemOutcome({ Record: record, Store: store, Context: context, ItemState: itemState, NewFatalSectionHashes: new Map(), Outcome: outcome, FirstError: null, HasRemainingWork: false });
        return outcome;
    }

    private async persistRetryOutcome(
        record: WorkingRecord, store: IGraphOverlayStore | null, context: StageContext, message: string,
        existingItemState?: GraphItemState | null,
    ): Promise<StageOutcome> {
        const retryOutcome = Outcome.Retry(message);
        let itemState: GraphItemState | null;
        if (existingItemState !== undefined) {
            itemState = existingItemState;
        } else if (!context.IsTest && store?.LoadGraphItemState && record.Identity.RecordID) {
            try {
                itemState = await store.LoadGraphItemState(record.Identity.RecordID, context.ContextUser, context.Provider);
            } catch (loadErr) {
                context.Log.Error(
                    `GraphStage could not read Graph item state while persisting retry for '${record.Identity.RecordID}': ${loadErr instanceof Error ? loadErr.message : String(loadErr)}`,
                );
                itemState = null;
            }
        } else {
            itemState = { State: null, RetryCount: 0, FatalHashes: new Map<string, string>() };
        }
        try {
            const persisted = await PersistGraphItemOutcome({ Record: record, Store: store, Context: context, ItemState: itemState, NewFatalSectionHashes: new Map(), Outcome: retryOutcome, FirstError: null, HasRemainingWork: true });
            return persisted.TransitionedToFatal ? Outcome.Fatal(persisted.FatalReason ?? message) : retryOutcome;
        } catch (persistErr) {
            context.Log.Error(`GraphStage could not persist retry outcome for '${record.Identity.RecordID ?? record.Identity.EphemeralID}': ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`);
            return retryOutcome;
        }
    }

    private async loadItemState(record: WorkingRecord, store: IGraphOverlayStore | null, context: StageContext): Promise<GraphItemState | StageOutcome> {
        if (context.IsTest || !store?.LoadGraphItemState || !record.Identity.RecordID) {
            return { State: null, RetryCount: 0, FatalHashes: new Map<string, string>() };
        }
        try {
            return await store.LoadGraphItemState(record.Identity.RecordID, context.ContextUser, context.Provider);
        } catch (err) {
            const message = `GraphStage could not read Graph item state for '${record.Identity.RecordID}': ${err instanceof Error ? err.message : String(err)}`;
            context.Log.Error(message); context.ReportProgress(message);
            return this.persistRetryOutcome(record, store, context, message, null);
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
