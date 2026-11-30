/**
 * @fileoverview The `Graph` stage of the content pipeline (`GraphStage`).
 *
 * Runs as an opt-in GraphRAG / Canon overlay after `Segment`, `Tag`, and `Embed`:
 *   1. Resolves {@link ResolvedGraphOverlayConfig} from `ContentSource.Configuration` (`GraphOverlay`),
 *      `ContentSourceType.Configuration`, and `context.Configuration`.
 *   2. Resolves a model-backed {@link IGraphModelExtractor} (default `'ManagedPrompt'`; legacy
 *      `'Deterministic'` is mapped to model extraction with zero rule-based fallback). If no AI
 *      configuration / model can resolve, returns `Outcome.Skipped` cleanly with a visible reason
 *      and performs zero graph writes (D58).
 *   3. Collects document sections (`MJ: Content Item Chunks` or record text) and weak metadata hints
 *      (`Title`, `HeadingPath`, `Tags`, `URL`, `FileType`, `AuthorityTier`) without ever promoting
 *      document tags into `Synonyms` (D56).
 *   4. Computes deterministic SHA-256 content hashes per section (covering the prompt's template, the
 *      AI configuration and the taxonomy mode) and skips sections whose hash already matches persisted
 *      state (`MJ: Content Item Attributes`), making zero model calls when nothing changed. A section
 *      whose extraction failed is never recorded, and finished sections are recorded on every exit.
 *   5. Offers the model, per section, only the existing concepts relevant to that section and readable
 *      by every reader of its source ({@link SelectRelevantConcepts}, `FilterConceptsReadableByItemReaders`).
 *   6. Enforces the per-source `MaxCostPerRunUSD` cap, stopping further model calls and reporting the
 *      cap stop explicitly; a call of unknown cost stops the run and says the cap could not be enforced.
 *   7. Persists ONLY model-returned, validated concepts and edges with `Status = 'Proposed'`. An existing
 *      concept the model binds to is never changed; a different definition becomes a separate proposal.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    BaseConceptSynthesizer,
    BasePipelineStage,
    ContentChunkSeedInput,
    ContentSourceGraphOverlayConfig,
    DEFAULT_GRAPH_SYNTHESIZER_KEY,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    FatalStageError,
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
    UnknownAuthorityTierError,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import {
    LEGACY_DETERMINISTIC_CONCEPT_SYNTHESIZER,
    MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
    ManagedPromptConceptSynthesizer,
} from '../ManagedPromptConceptSynthesizer.js';
import {
    BuildGraphSectionInputs,
    LoadChunksForGraphRecord,
    LoadTagsForGraphRecord,
    ResolveExtractionPromptFingerprint,
} from '../graph/GraphStageSectionLoader.js';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    ValidateModelExtractionOutput,
} from '../graph/ModelExtractionOutputValidator.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { PersistSectionResults } from './GraphStageConceptWriter.js';
import { CostFromExtractionError, type GraphExtractionCostTracker, ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import {
    PROMPT_CONCEPT_CANDIDATE_CAP_KEY,
    ResolvePromptConceptCandidateCap,
    SelectRelevantConcepts,
} from './GraphPromptCandidates.js';
import { TAG_STAGE } from './TagStage.js';

void ManagedPromptConceptSynthesizer;

/** Relevant concepts read per section before the readability filter, as a multiple of the cap. */
const CANDIDATE_OVERFETCH_FACTOR = 3; // Leaves room for concepts the readability rule removes

/** Lookups loaded once per item and passed to every section. */
interface SectionRunInputs {
    readonly ConceptTypes: readonly GraphConceptTypeDescriptor[];
    readonly GroundingTargets: readonly SchemaGroundingTarget[];
    readonly EdgeTypeRules: readonly GraphExtractionEdgeTypeRule[];
    readonly AuthorityTiers: readonly GraphAuthorityTierDescriptor[];
}

/** What one item's extraction has done so far. */
interface ExtractionRunState {
    SynthesizedResults: GraphStageExecutionSummary['SynthesizedResults'];
    /** Concept IDs written or bound in this run. */
    PersistedConceptIDs: Set<string>;
    /** Lowercased IDs of concept rows created in this run (from this item, so readable by its readers). */
    CreatedConceptIDs: Set<string>;
    PersistedConceptCount: number;
    PersistedEdgeCount: number;
    CachedSectionCount: number;
    ModelCallCount: number;
    RejectedEntryCount: number;
    RejectionReasons: string[];
    FailedSections: Array<{ SectionID: string; Reasons: string[] }>;
    StoppedAtCostCap: boolean;
    CostUnknown: boolean;
    UnavailableReason: string | null;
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
 *
 * Decouples `GraphStage` from direct `BaseEntity.Get()` / `.Set()` calls and allows deterministic
 * in-memory stores in unit tests and dry runs.
 */
export interface IGraphOverlayStore {
    /**
     * Load the target graph's concepts (names, synonyms, type, tier, status) for choosing prompt
     * candidates and binding model output. Their text need not be loaded here.
     */
    LoadExistingConcepts(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]>;

    /**
     * Of `concepts` (all from `graphID`), the ones every reader of `contentItemID` may already read
     * (finding 82), returned with `Description` and `Specification`. Only these reach the prompt or
     * can be bound to. A store without this method offers no existing concepts at all (fail closed);
     * an in-memory store with no readers may return every concept.
     */
    FilterConceptsReadableByItemReaders?(
        graphID: string,
        isCanonGraph: boolean,
        contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]>;

    /** Optional loader for active `MJ: Graph Concept Types` (`__mj.GraphConceptType`) to resolve `ConceptTypeID` and rank order. */
    LoadConceptTypes?(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphConceptTypeDescriptor[]>;

    /** Optional loader for active `MJ: Graph Authority Tiers` (`__mj.GraphAuthorityTier`) to resolve `AuthorityTierID` and rank order. */
    LoadAuthorityTiers?(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphAuthorityTierDescriptor[]>;

    /** Optional loader for the target graph's `MJ: Graph Types` row, whose defaults fill in what a source leaves unset. */
    LoadGraphType?(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphTypeDescriptor | null>;

    /** Load candidate MJ schema/operational targets for grounding edges (`Describes`, `Defines`, `Measures`, `Implements`). */
    LoadGroundingTargets?(
        groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SchemaGroundingTarget[]>;

    /** Optional loader for `MJ: Graph Edge Types` + `MJ: Graph Edge Type Endpoints` validation rules. */
    LoadEdgeTypeRules?(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphExtractionEdgeTypeRule[]>;

    /** Optional loader for persisted per-section content hashes (zero-schema-change cache). */
    LoadExtractionSectionHashes?(
        contentItemID: string,
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Record<string, string>>;

    /** Optional writer for persisted per-section content hashes (zero-schema-change cache). */
    SaveExtractionSectionHashes?(
        contentItemID: string,
        graphID: string,
        hashes: Readonly<Record<string, string>>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void>;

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
    LoadItemTags?(
        contentItemID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string[]>;

    /** Upsert a synthesized concept into the target graph and return its persisted record ID. */
    UpsertConcept(
        graphID: string,
        concept: SynthesizedGraphConcept,
        status: GraphStageUpsertStatus,
        contextUser: UserInfo,
        provider: IMetadataProvider,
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
     * Sections whose extraction failed (an unparseable payload, every entry rejected, or the model
     * call threw). Their content hashes are not saved, so the next run extracts them again.
     */
    FailedSections: Array<{ SectionID: string; Reasons: string[] }>;
    /** Non-null when the run stopped early because the model became unavailable mid-run. */
    UnavailableReason?: string | null;
}

/**
 * The `Graph` stage of the content pipeline.
 */
@RegisterClass(BasePipelineStage, GRAPH_STAGE)
export class GraphStage extends BasePipelineStage {
    public readonly Name = GRAPH_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField: string | null = null;

    private static _defaultStore: IGraphOverlayStore | null = null;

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
            Reads: ['Text', 'Title', 'Decorator'],
            Writes: [],
            ReadsExtensions: ['Pipeline.contentSourceID', `${TAG_STAGE}.tags`],
            WritesExtensions: [`${GRAPH_STAGE}.summary`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before graph overlay started');
        }

        const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null;
        const { explicitGraphID, typeConfig, sourceConfig } = await this.resolveSourceConfiguration(sourceID, context);
        const mergedConfig = MergeGraphOverlayConfig(explicitGraphID, typeConfig, sourceConfig, context.Configuration);
        const enabled = mergedConfig.EnableGraphOverlay ?? mergedConfig.GraphID != null;

        if (!enabled) {
            return Outcome.Skipped('Graph overlay is disabled for this content source');
        }
        if (!mergedConfig.GraphID) {
            return Outcome.Skipped('Graph overlay is enabled but no GraphID is configured');
        }

        const store = this.resolveStore(context.Configuration, context.IsTest);
        const authorityTiers = store?.LoadAuthorityTiers
            ? await store.LoadAuthorityTiers(context.ContextUser, context.Provider)
            : [];
        const overlayConfig = await this.finalizeOverlayConfig(mergedConfig, mergedConfig.GraphID, authorityTiers, store, context);

        const extractor = this.resolveModelExtractor(overlayConfig, context.Configuration);
        if (!extractor) {
            return Outcome.Skipped(
                `GraphStage skipped: no model-backed extractor resolved for SynthesizerKey '${overlayConfig.SynthesizerKey}'`,
            );
        }

        const resolution = await extractor.CanResolveModel({
            OverlayConfig: overlayConfig,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
        });
        if (!resolution.Resolved) {
            return Outcome.Skipped(
                `GraphStage skipped: ${resolution.Reason ?? 'no resolvable AI model or AI configuration'}`,
            );
        }

        const tagNames = await LoadTagsForGraphRecord(record, store, context);
        const chunks = await LoadChunksForGraphRecord(
            record,
            sourceID ?? 'unscoped-source',
            tagNames,
            { Name: overlayConfig.AuthorityTier, ID: overlayConfig.AuthorityTierID },
            store,
            context,
        );
        if (chunks.length === 0) {
            return Outcome.Skipped('Content Item has no sections/chunks for graph extraction');
        }

        return this.executeExtractionOverSections(record, chunks, overlayConfig, authorityTiers, store, extractor, sourceID, context);
    }

    private async executeExtractionOverSections(
        record: WorkingRecord,
        chunks: readonly ContentChunkSeedInput[],
        overlayConfig: ResolvedGraphOverlayConfig,
        authorityTiers: readonly GraphAuthorityTierDescriptor[],
        store: IGraphOverlayStore | null,
        extractor: IGraphModelExtractor,
        sourceID: string | null,
        context: StageContext,
    ): Promise<StageOutcome> {
        const targetGraphID = overlayConfig.GraphID!;
        const graphConcepts: ExistingGraphConceptSeed[] = store
            ? [...(await store.LoadExistingConcepts(targetGraphID, context.ContextUser, context.Provider))]
            : [];
        const conceptTypes = store?.LoadConceptTypes
            ? await store.LoadConceptTypes(context.ContextUser, context.Provider)
            : [];
        const groundingTargets =
            store?.LoadGroundingTargets && overlayConfig.GroundingMode !== 'none'
                ? await store.LoadGroundingTargets(overlayConfig.GroundingMode, context.ContextUser, context.Provider)
                : [];
        const edgeTypeRules = store?.LoadEdgeTypeRules
            ? await store.LoadEdgeTypeRules(targetGraphID, context.ContextUser, context.Provider)
            : [];

        const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
        const cachedHashes = await this.loadSectionHashMap(itemID, targetGraphID, record, store, context);
        const nextHashes: Record<string, string> = { ...cachedHashes };
        const spendKey = sourceID ?? targetGraphID;
        const costTracker = ResolveGraphCostTracker(context.Configuration);
        const candidateCap = ResolvePromptConceptCandidateCap(context.Configuration[PROMPT_CONCEPT_CANDIDATE_CAP_KEY]);
        const promptFingerprint = await ResolveExtractionPromptFingerprint(overlayConfig.ExtractionPromptName, context);
        const sections = BuildGraphSectionInputs(record, chunks, overlayConfig, promptFingerprint);
        const shared: SectionRunInputs = { ConceptTypes: conceptTypes, GroundingTargets: groundingTargets, EdgeTypeRules: edgeTypeRules, AuthorityTiers: authorityTiers };
        const run: ExtractionRunState = {
            SynthesizedResults: [],
            PersistedConceptIDs: new Set<string>(),
            CreatedConceptIDs: new Set<string>(),
            PersistedConceptCount: 0,
            PersistedEdgeCount: 0,
            CachedSectionCount: 0,
            ModelCallCount: 0,
            RejectedEntryCount: 0,
            RejectionReasons: [],
            FailedSections: [],
            StoppedAtCostCap: false,
            CostUnknown: false,
            UnavailableReason: null,
        };
        let interruption: StageOutcome | null = null;
        let hashesChanged = false;

        // Finding 92: whatever ends the loop (cancellation, a cap, a throw), the hashes of the sections
        // that finished are saved, so a later run does not pay to extract them again.
        try {
            for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
                const section = sections[sectionIdx];
                if (context.Signal.aborted) {
                    interruption = Outcome.Retry('cancelled during graph concept extraction');
                    break;
                }
                const cacheKey = this.sectionCacheKey(section);
                if (cachedHashes[cacheKey] === section.ContentHash) {
                    run.CachedSectionCount++;
                    continue;
                }
                if (costTracker.IsCostUnknown?.(spendKey)) {
                    run.CostUnknown = true;
                    break;
                }
                if (costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD) {
                    run.StoppedAtCostCap = true;
                    break;
                }

                const candidates = await this.selectPromptCandidates(section, graphConcepts, run.CreatedConceptIDs, candidateCap, overlayConfig, store, context);
                const rawResult = await this.callExtractor(extractor, {
                    GraphID: targetGraphID,
                    OverlayConfig: overlayConfig,
                    Section: section,
                    ExistingConcepts: candidates,
                    ConceptTypes: conceptTypes,
                    GroundingTargets: groundingTargets,
                    EdgeTypeRules: edgeTypeRules,
                    AuthorityTiers: authorityTiers,
                    ContextUser: context.ContextUser,
                    Provider: context.Provider,
                    Signal: context.Signal,
                    ReportProgress: (m) => context.ReportProgress(m),
                }, run, costTracker, spendKey);

                if (!rawResult.ModelResolved) {
                    if (rawResult.CostUSD !== undefined) {
                        run.ModelCallCount++; // a call was made before the model turned out unusable
                    }
                    const reason = rawResult.UnavailableReason ?? 'no runnable AI model resolved';
                    if (run.ModelCallCount === 0 && run.PersistedConceptCount === 0) {
                        return Outcome.Skipped(`GraphStage skipped: ${reason}`);
                    }
                    run.UnavailableReason = reason;
                    break;
                }
                run.ModelCallCount++;

                if (await this.validateAndPersistSection(section, rawResult, candidates, graphConcepts, shared, overlayConfig, run, store, context)) {
                    nextHashes[cacheKey] = section.ContentHash;
                    hashesChanged = true;
                }

                const moreToDo = this.hasRemainingUncachedSection(sections, sectionIdx, cachedHashes);
                if (run.CostUnknown && moreToDo) {
                    break;
                }
                if (costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD && moreToDo) {
                    run.StoppedAtCostCap = true;
                    break;
                }
            }
        } finally {
            if (hashesChanged) {
                await this.saveSectionHashMap(itemID, targetGraphID, nextHashes, record, store, context);
            }
        }

        const accumulatedCostUSD = costTracker.GetSpend(spendKey);
        const summary: GraphStageExecutionSummary = {
            GraphID: targetGraphID,
            OverlayConfig: overlayConfig,
            SynthesizedResults: run.SynthesizedResults,
            PersistedConceptCount: run.PersistedConceptCount,
            PersistedEdgeCount: run.PersistedEdgeCount,
            ProcessedSectionCount: sections.length - run.CachedSectionCount,
            CachedSectionCount: run.CachedSectionCount,
            ModelCallCount: run.ModelCallCount,
            AccumulatedCostUSD: accumulatedCostUSD,
            CostCapUSD: overlayConfig.MaxCostPerRunUSD,
            StoppedAtCostCap: run.StoppedAtCostCap,
            CostUnknown: run.CostUnknown,
            RejectedEntryCount: run.RejectedEntryCount,
            RejectionReasons: run.RejectionReasons,
            FailedSections: run.FailedSections,
            ...(run.UnavailableReason ? { UnavailableReason: run.UnavailableReason } : {}),
        };
        record.SetExtension(GRAPH_STAGE, 'summary', summary);

        return interruption ?? this.finalOutcome(run, overlayConfig, accumulatedCostUSD, targetGraphID, context);
    }

    /** The run's outcome, most serious first: model unavailable, failed sections, unknown cost, cost cap. */
    private finalOutcome(
        run: ExtractionRunState,
        overlayConfig: ResolvedGraphOverlayConfig,
        accumulatedCostUSD: number,
        targetGraphID: string,
        context: StageContext,
    ): StageOutcome {
        const counts = `${run.ModelCallCount} model call(s) (${run.PersistedConceptCount} concept(s), ${run.PersistedEdgeCount} edge(s))`;
        const unknownCostNote = run.CostUnknown
            ? ` A model call's cost was unknown, so the cost cap ($${overlayConfig.MaxCostPerRunUSD.toFixed(4)} USD) could not be enforced; extraction stopped after that call.`
            : '';
        if (run.UnavailableReason) {
            const msg = `GraphStage incomplete: model became unavailable after ${counts}: ${run.UnavailableReason}.${unknownCostNote}`;
            context.Log.Warning(msg);
            context.ReportProgress(msg);
            return Outcome.Retry(msg);
        }
        if (run.FailedSections.length > 0) {
            const first = run.FailedSections[0];
            const msg =
                `GraphStage incomplete: extraction failed for ${run.FailedSections.length} section(s), which will be extracted again ` +
                `(first: '${first.SectionID}': ${first.Reasons.slice(0, 3).join('; ')}) after ${counts}.${unknownCostNote}`;
            context.Log.Warning(msg);
            context.ReportProgress(msg);
            return Outcome.Retry(msg);
        }
        if (run.CostUnknown) {
            const msg = `Cost cap could not be enforced after ${counts}.${unknownCostNote}`;
            context.Log.Warning(msg);
            context.ReportProgress(msg);
            return Outcome.Complete(msg);
        }
        if (run.StoppedAtCostCap) {
            const capMessage =
                `Stopped at per-source cost cap ($${accumulatedCostUSD.toFixed(4)} / $${overlayConfig.MaxCostPerRunUSD.toFixed(4)} USD) ` +
                `after ${counts}`;
            context.ReportProgress(capMessage);
            return Outcome.Complete(capMessage);
        }
        context.ReportProgress(
            `extracted ${run.SynthesizedResults.length} concept(s) into graph '${targetGraphID}' (${run.ModelCallCount} model call(s), ${run.CachedSectionCount} cached)`,
        );
        return Outcome.Complete(
            `extracted ${run.SynthesizedResults.length} concept(s) (${run.PersistedConceptCount} persisted, ${run.PersistedEdgeCount} edge(s), ${run.CachedSectionCount} cached section(s))`,
        );
    }

    /**
     * Calls the extractor and adds the call's spend before anything else happens (finding 86). A
     * `null` cost is unknown: never counted as zero, it marks the run as unable to enforce the cap. When
     * the extractor throws after a call, the cost it attached is added and the section is recorded as
     * failed before the error goes on.
     */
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
            throw err;
        }
        if (result.CostUSD !== undefined) {
            this.recordSpend(result.CostUSD, run, costTracker, spendKey);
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

    /**
     * The existing concepts offered to the model for one section (findings 82 and 83): the most relevant
     * by name/synonym match against the section, of those every reader of the section's item may read,
     * up to `cap`. Concepts written earlier in this run come from this item, so they always qualify.
     */
    private async selectPromptCandidates(
        section: GraphExtractionSectionInput,
        graphConcepts: readonly ExistingGraphConceptSeed[],
        createdConceptIDs: ReadonlySet<string>,
        cap: number,
        overlayConfig: ResolvedGraphOverlayConfig,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<ExistingGraphConceptSeed[]> {
        const relevant = SelectRelevantConcepts(`${section.Hints.HeadingPath ?? ''}\n${section.Text}`, graphConcepts, cap * CANDIDATE_OVERFETCH_FACTOR);
        const isCreated = (c: ExistingGraphConceptSeed): boolean => createdConceptIDs.has(c.ConceptID.toLowerCase());
        const readable = await this.filterReadable(section, relevant.filter((c) => !isCreated(c)), overlayConfig, store, context);
        const readableByID = new Map(readable.map((c) => [c.ConceptID.toLowerCase(), c]));
        const chosen: ExistingGraphConceptSeed[] = [];
        for (const concept of relevant) {
            const pick = isCreated(concept) ? concept : readableByID.get(concept.ConceptID.toLowerCase());
            if (pick) {
                chosen.push(pick);
            }
            if (chosen.length >= cap) {
                break;
            }
        }
        return chosen;
    }

    private async filterReadable(
        section: GraphExtractionSectionInput,
        concepts: readonly ExistingGraphConceptSeed[],
        overlayConfig: ResolvedGraphOverlayConfig,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<ExistingGraphConceptSeed[]> {
        if (concepts.length === 0 || !store?.FilterConceptsReadableByItemReaders) {
            return [];
        }
        return store.FilterConceptsReadableByItemReaders(
            overlayConfig.GraphID!,
            overlayConfig.IsCanon,
            section.ContentItemID,
            concepts,
            context.ContextUser,
            context.Provider,
        );
    }

    /**
     * Validates one section's model output, logs every rejection, and writes what passed. Returns
     * `false` (the section's hash is then not saved) when the payload could not be parsed or every
     * entry was rejected (finding 85). A new concept that would take the name of an existing concept
     * the section's readers may not read is not written (finding 82).
     */
    private async validateAndPersistSection(
        section: GraphExtractionSectionInput,
        rawResult: ExtractSectionConceptsResult,
        candidates: readonly ExistingGraphConceptSeed[],
        graphConcepts: ExistingGraphConceptSeed[],
        shared: SectionRunInputs,
        overlayConfig: ResolvedGraphOverlayConfig,
        run: ExtractionRunState,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<boolean> {
        const validate = (bindable: readonly ExistingGraphConceptSeed[]) =>
            ValidateModelExtractionOutput(
                { concepts: rawResult.Concepts, edges: rawResult.Edges },
                {
                    GraphID: overlayConfig.GraphID!,
                    ContentItemID: section.ContentItemID,
                    ContentSourceID: section.ContentSourceID,
                    SectionID: section.SectionID,
                    SectionAlias: EXTRACTION_SECTION_ALIAS,
                    ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                    HeadingPath: section.Hints.HeadingPath,
                    AuthorityTier: section.Hints.AuthorityTier ?? overlayConfig.AuthorityTier,
                    AuthorityTierID: overlayConfig.AuthorityTierID,
                    DocumentTags: section.Hints.Tags,
                    ExistingConcepts: bindable,
                    ConceptTypes: shared.ConceptTypes,
                    GroundingTargets: shared.GroundingTargets,
                    EdgeTypeRules: shared.EdgeTypeRules,
                },
            );
        const nameKey = (name: string): string => name.trim().toLowerCase();
        const graphByName = new Map(graphConcepts.map((c) => [nameKey(c.Name), c]));

        // Re-validate unconditionally so custom extractors are held to the same tag and endpoint rules.
        let bindable: readonly ExistingGraphConceptSeed[] = candidates;
        let validated = validate(bindable);
        const candidateIDs = new Set(candidates.map((c) => c.ConceptID.toLowerCase()));
        const collided = validated.Concepts.filter((c) => !c.ExistingConceptID)
            .map((c) => graphByName.get(nameKey(c.Name)))
            .filter((c): c is ExistingGraphConceptSeed => c !== undefined && !candidateIDs.has(c.ConceptID.toLowerCase()));
        if (collided.length > 0) {
            const readableExtra = await this.filterReadable(section, collided, overlayConfig, store, context);
            if (readableExtra.length > 0) {
                bindable = [...candidates, ...readableExtra];
                validated = validate(bindable);
            }
        }
        const blocked = validated.Concepts.filter((c) => !c.ExistingConceptID && graphByName.has(nameKey(c.Name)));
        const conceptsToWrite = validated.Concepts.filter((c) => !blocked.includes(c));

        const reasons = [
            ...(rawResult.RejectionReasons ?? []),
            ...validated.Rejected.map((r) => `${r.Kind} ${r.Summary}: ${r.Reason}`),
            ...blocked.map((c) => `concept '${c.Name}': an existing concept this section's readers may not read has that name; not written`),
        ];
        run.RejectedEntryCount += (rawResult.RejectedEntryCount ?? 0) + validated.Rejected.length + blocked.length;
        if (reasons.length > 0) {
            run.RejectionReasons.push(...reasons.map((r) => `${section.SectionID}: ${r}`));
            context.Log.Warning(`GraphStage rejected ${reasons.length} entr${reasons.length === 1 ? 'y' : 'ies'} in section '${section.SectionID}': ${reasons.join('; ')}`);
        }
        const extractorRejectedAll = rawResult.Concepts.length === 0 && rawResult.Edges.length === 0 && (rawResult.RejectedEntryCount ?? 0) > 0;
        const stageRejectedAll = validated.Concepts.length === 0 && validated.Edges.length === 0 && validated.Rejected.length > 0;
        if (rawResult.ExtractionFailed === true || extractorRejectedAll || stageRejectedAll) {
            run.FailedSections.push({ SectionID: section.SectionID, Reasons: reasons.length > 0 ? reasons : ['the extractor reported the extraction as failed'] });
            return false;
        }

        const startIdx = run.SynthesizedResults.length;
        const written = await PersistSectionResults(
            {
                GraphID: overlayConfig.GraphID!,
                Section: section,
                PromptRunID: rawResult.PromptRunID ?? null,
                TaxonomyMode: overlayConfig.ConceptTaxonomyMode,
                MaxNewConceptsPerRun: overlayConfig.MaxNewConceptsPerRun,
                BoundConceptsByID: new Map(bindable.map((c) => [c.ConceptID.toLowerCase(), c])),
                GraphConceptIDByName: new Map(graphConcepts.map((c) => [nameKey(c.Name), c.ConceptID])),
                SynthesizedResults: run.SynthesizedResults,
                PersistedConceptIDsThisRun: run.PersistedConceptIDs,
                Store: store,
                Context: context,
            },
            conceptsToWrite,
            validated.Edges,
        );
        run.PersistedConceptCount += written.ConceptCount;
        run.PersistedEdgeCount += written.EdgeCount;

        for (let i = startIdx; i < run.SynthesizedResults.length; i++) {
            const created = run.SynthesizedResults[i];
            if (created.Concept.ExistingConceptID) {
                continue;
            }
            run.CreatedConceptIDs.add(created.ConceptID.toLowerCase());
            if (!graphByName.has(nameKey(created.Concept.Name))) {
                graphConcepts.push({
                    ConceptID: created.ConceptID,
                    Name: created.Concept.Name,
                    ConceptType: created.Concept.ConceptType,
                    Status: created.Status,
                    Synonyms: [...created.Concept.Synonyms],
                    AuthorityTier: created.Concept.AuthorityTier ?? undefined,
                    Description: created.Concept.Description,
                    Specification: created.Concept.Specification,
                });
            }
        }
        return true;
    }

    private hasRemainingUncachedSection(
        sections: readonly GraphExtractionSectionInput[],
        currentIndex: number,
        cachedHashes: Readonly<Record<string, string>>,
    ): boolean {
        for (let i = currentIndex + 1; i < sections.length; i++) {
            const candidate = sections[i];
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

    /**
     * Fills in the overlay settings the source left unset from the target graph's `MJ: Graph Types` row
     * and the active authority tiers. A source naming a tier that does not exist is a configuration
     * error, so it fails the stage instead of silently ranking the source as something else.
     */
    private async finalizeOverlayConfig(
        merged: ContentSourceGraphOverlayConfig,
        graphID: string,
        authorityTiers: readonly GraphAuthorityTierDescriptor[],
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<ResolvedGraphOverlayConfig> {
        const graphType = store?.LoadGraphType
            ? await store.LoadGraphType(graphID, context.ContextUser, context.Provider)
            : null;
        try {
            return FinalizeGraphOverlayConfig(merged, { GraphType: graphType, AuthorityTiers: authorityTiers });
        } catch (err) {
            if (err instanceof UnknownAuthorityTierError) {
                throw new FatalStageError(err.message);
            }
            throw err;
        }
    }

    private resolveStore(configuration: StageContext['Configuration'], isTest: boolean): IGraphOverlayStore | null {
        const configStore = configuration['GraphOverlayStore'];
        if (configStore && typeof configStore === 'object' && 'UpsertConcept' in configStore) {
            return configStore as IGraphOverlayStore;
        }
        if (GraphStage._defaultStore) {
            return GraphStage._defaultStore;
        }
        if (!isTest) {
            return new EntityGraphOverlayStore();
        }
        return null;
    }

    private async resolveSourceConfiguration(
        contentSourceID: string | null,
        context: StageContext,
    ): Promise<{
        explicitGraphID: string | null;
        typeConfig: StageContext['Configuration'] | undefined;
        sourceConfig: StageContext['Configuration'] | undefined;
    }> {
        if (!contentSourceID) {
            return { explicitGraphID: null, typeConfig: undefined, sourceConfig: undefined };
        }
        try {
            const knowledge = KnowledgeHubMetadataEngine.Instance;
            await knowledge.Config(false, context.ContextUser, context.Provider);
            const source = knowledge.ContentSources.find((c) => UUIDsEqual(c.ID, contentSourceID));
            if (!source) {
                return { explicitGraphID: null, typeConfig: undefined, sourceConfig: undefined };
            }
            const sourceType = source.ContentSourceTypeID
                ? knowledge.GetContentSourceTypeByID(source.ContentSourceTypeID)
                : undefined;
            const parsedTypeConfig = sourceType?.Configuration
                ? (SafeJSONParse<StageContext['Configuration']>(sourceType.Configuration) ?? undefined)
                : undefined;
            const parsedConfig = source.Configuration
                ? (SafeJSONParse<StageContext['Configuration']>(source.Configuration) ?? undefined)
                : undefined;
            return {
                explicitGraphID: source.GraphID ?? null,
                typeConfig: parsedTypeConfig,
                sourceConfig: parsedConfig,
            };
        } catch (err) {
            LogError(
                `GraphStage.resolveSourceConfiguration failed for ContentSourceID '${contentSourceID}': ${err instanceof Error ? err.message : String(err)}`,
            );
            return { explicitGraphID: null, typeConfig: undefined, sourceConfig: undefined };
        }
    }
}
