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
 *      concept the model binds to is never changed and gets no new concept row; only the model's edges
 *      are attached to it (findings 84 and 108).
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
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
import { type ConceptReadabilityMemo, ConceptReadabilityReadError } from './EntityConceptReadabilityReader.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { CostFromExtractionError, type GraphExtractionCostTracker, ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import {
    DEFAULT_MAX_PROMPT_GROUNDING_TARGETS,
    PROMPT_CONCEPT_CANDIDATE_CAP_KEY,
    PROMPT_GROUNDING_TARGET_CAP_KEY,
    RankRelevantConcepts,
    ResolvePromptCap,
    ResolvePromptConceptCandidateCap,
    SelectRelevantGroundingTargets,
} from './GraphPromptCandidates.js';
import { BuildExecutionSummary, type ExtractionRunState, FailSection, FinalGraphOutcome, NewExtractionRunState } from './GraphStageRunState.js';
import { FilterReadableConcepts, type SectionRunInputs, ValidateAndPersistSection } from './GraphStageSectionPersister.js';
import { TAG_STAGE } from './TagStage.js';

void ManagedPromptConceptSynthesizer;

/** Relevant concepts read per section before the readability filter, as a multiple of the cap. */
const CANDIDATE_OVERFETCH_FACTOR = 3; // Leaves room for concepts the readability rule removes

/** What the section loop of one item works with. */
interface SectionLoopInputs {
    readonly Sections: readonly GraphExtractionSectionInput[];
    readonly CachedHashes: Readonly<Record<string, string>>;
    /** The graph's concepts; concepts written in this run are appended. */
    readonly GraphConcepts: ExistingGraphConceptSeed[];
    readonly Shared: SectionRunInputs;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Extractor: IGraphModelExtractor;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly Store: IGraphOverlayStore | null;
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
     * candidates and binding model output. Their text need not be loaded here. Throws when the read
     * fails, which retries the item (finding 109).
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
     * an in-memory store with no readers may return every concept. Throws when a read fails, which fails
     * the section (finding 109). `memo` carries item-wide answers between the sections of one item.
     */
    FilterConceptsReadableByItemReaders?(
        graphID: string,
        isCanonGraph: boolean,
        contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        memo?: ConceptReadabilityMemo,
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

    /**
     * Load the MJ schema/operational targets for grounding edges (`Describes`, `Defines`, `Measures`,
     * `Implements`) that every reader of content may see (finding 105). Each section is offered only the
     * relevant ones. Throws when a read fails, which retries the item.
     */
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

    /** Optional loader for persisted per-section content hashes (zero-schema-change cache). Throws when the read fails (finding 109). */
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

    /**
     * Write a new concept into the target graph, or check an existing one the model bound to (never
     * changing it), and return its record ID. `parentConceptID` is the new concept's parent, already
     * resolved from the concepts offered for the section or written for the same answer (finding 104).
     */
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
        const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
        const loaded = await this.loadItemInputs(itemID, record, overlayConfig, authorityTiers, store, context);
        if (loaded instanceof StageOutcome) {
            return loaded;
        }
        const { GraphConcepts: graphConcepts, Shared: shared, CachedHashes: cachedHashes } = loaded;
        const spendKey = sourceID ?? targetGraphID;
        const costTracker = ResolveGraphCostTracker(context.Configuration);
        const promptFingerprint = await ResolveExtractionPromptFingerprint(overlayConfig.ExtractionPromptName, context);
        const sections = BuildGraphSectionInputs(record, chunks, overlayConfig, promptFingerprint);
        const run = NewExtractionRunState(cachedHashes);
        const loop: SectionLoopInputs = { Sections: sections, CachedHashes: cachedHashes, GraphConcepts: graphConcepts, Shared: shared, OverlayConfig: overlayConfig, Extractor: extractor, CostTracker: costTracker, SpendKey: spendKey, Store: store };

        let interruption: StageOutcome | null = null;
        let firstError: Error | null = null;
        try {
            interruption = await this.extractSections(loop, run, context);
        } catch (err) {
            firstError = err instanceof Error ? err : new Error(String(err));
        }
        // Finding 92: whatever ended the loop, the hashes of the sections that finished are saved. Finding
        // 115: an error saving them is logged and never hides an error the loop threw first.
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
        if (firstError) {
            throw firstError;
        }
        return interruption ?? FinalGraphOutcome(run, overlayConfig, accumulatedCostUSD, targetGraphID, context);
    }

    /**
     * What every section of the item needs: the graph's concepts, the lookups and the saved section
     * hashes. A failed read (finding 109) or a grounding catalog that cannot be read (finding 105) is
     * logged and returns a Retry before any model call, so nothing is extracted on a partial picture and
     * no hash is saved.
     */
    private async loadItemInputs(
        itemID: string,
        record: WorkingRecord,
        overlayConfig: ResolvedGraphOverlayConfig,
        authorityTiers: readonly GraphAuthorityTierDescriptor[],
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<{ GraphConcepts: ExistingGraphConceptSeed[]; Shared: SectionRunInputs; CachedHashes: Record<string, string> } | StageOutcome> {
        const graphID = overlayConfig.GraphID!;
        try {
            const graphConcepts = store ? [...(await store.LoadExistingConcepts(graphID, context.ContextUser, context.Provider))] : [];
            const conceptTypes = store?.LoadConceptTypes ? await store.LoadConceptTypes(context.ContextUser, context.Provider) : [];
            const groundingTargets =
                store?.LoadGroundingTargets && overlayConfig.GroundingMode !== 'none'
                    ? await store.LoadGroundingTargets(overlayConfig.GroundingMode, context.ContextUser, context.Provider)
                    : [];
            const edgeTypeRules = store?.LoadEdgeTypeRules ? await store.LoadEdgeTypeRules(graphID, context.ContextUser, context.Provider) : [];
            const cachedHashes = await this.loadSectionHashMap(itemID, graphID, record, store, context);
            return {
                GraphConcepts: graphConcepts,
                Shared: { ConceptTypes: conceptTypes, GroundingTargets: groundingTargets, EdgeTypeRules: edgeTypeRules, AuthorityTiers: authorityTiers },
                CachedHashes: cachedHashes,
            };
        } catch (err) {
            const message = `GraphStage could not read what item '${itemID}' needs, so nothing was extracted and it will be retried: ${err instanceof Error ? err.message : String(err)}`;
            context.Log.Error(message);
            context.ReportProgress(message);
            return Outcome.Retry(message);
        }
    }

    /** Extracts each section not already extracted, until the sections run out or something stops the run. */
    private async extractSections(loop: SectionLoopInputs, run: ExtractionRunState, context: StageContext): Promise<StageOutcome | null> {
        const { Sections: sections, CachedHashes: cachedHashes, CostTracker: costTracker, SpendKey: spendKey, OverlayConfig: overlayConfig } = loop;
        for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
            const section = sections[sectionIdx];
            if (context.Signal.aborted) {
                return Outcome.Retry('cancelled during graph concept extraction');
            }
            const cacheKey = this.sectionCacheKey(section);
            if (cachedHashes[cacheKey] === section.ContentHash) {
                run.CachedSectionCount++;
                continue;
            }
            if (costTracker.IsCostUnknown?.(spendKey)) {
                run.CostUnknown = true;
                run.SectionsLeft = true;
                break;
            }
            if (costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD) {
                run.StoppedAtCostCap = true;
                run.SectionsLeft = true;
                break;
            }

            const step = await this.extractOneSection(section, loop, run, context);
            if (step === 'skip-item') {
                return Outcome.Skipped(`GraphStage skipped: ${run.UnavailableReason ?? 'no runnable AI model resolved'}`);
            }
            if (step === 'stop') {
                break;
            }
            const moreToDo = this.hasRemainingUncachedSection(sections, sectionIdx, cachedHashes);
            if (moreToDo && (run.CostUnknown || costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD)) {
                run.StoppedAtCostCap = !run.CostUnknown;
                run.SectionsLeft = true;
                break;
            }
        }
        return null;
    }

    /**
     * One section: choose what the model is offered, call it, validate and write. Returns `'stop'` when
     * the model became unavailable mid-run, `'skip-item'` when it was unavailable before anything was
     * done, else `'next'`. A failed readability read fails only this section (finding 109).
     */
    private async extractOneSection(
        section: GraphExtractionSectionInput,
        loop: SectionLoopInputs,
        run: ExtractionRunState,
        context: StageContext,
    ): Promise<'next' | 'stop' | 'skip-item'> {
        const { OverlayConfig: overlayConfig, Store: store, Shared: shared } = loop;
        const sectionText = `${section.Hints.HeadingPath ?? ''}\n${section.Text}`;
        let candidates: ExistingGraphConceptSeed[];
        try {
            candidates = await this.selectPromptCandidates(section, sectionText, loop.GraphConcepts, run, overlayConfig, store, context);
        } catch (err) {
            FailSection(run, section.SectionID, [`existing concepts could not be checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`], context);
            return 'next';
        }
        const groundingCap = ResolvePromptCap(context.Configuration[PROMPT_GROUNDING_TARGET_CAP_KEY], DEFAULT_MAX_PROMPT_GROUNDING_TARGETS);
        const grounding = SelectRelevantGroundingTargets(sectionText, shared.GroundingTargets, groundingCap);
        if (grounding.DroppedCount > 0) {
            context.Log.Info(`GraphStage: section '${section.SectionID}': ${grounding.DroppedCount} relevant grounding target(s) not offered; the cap of ${groundingCap} was reached`);
        }
        const rawResult = await this.callExtractor(loop.Extractor, {
            GraphID: overlayConfig.GraphID!,
            OverlayConfig: overlayConfig,
            Section: section,
            ExistingConcepts: candidates,
            ConceptTypes: shared.ConceptTypes,
            GroundingTargets: grounding.Selected,
            EdgeTypeRules: shared.EdgeTypeRules,
            AuthorityTiers: shared.AuthorityTiers,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
            ReportProgress: (m) => context.ReportProgress(m),
        }, run, loop.CostTracker, loop.SpendKey);

        if (!rawResult.ModelResolved) {
            if (rawResult.CostUSD !== undefined) {
                run.ModelCallCount++; // a call was made before the model turned out unusable
            }
            run.UnavailableReason = rawResult.UnavailableReason ?? 'no runnable AI model resolved';
            return run.ModelCallCount === 0 && run.PersistedConceptCount === 0 ? 'skip-item' : 'stop';
        }
        run.ModelCallCount++;

        let succeeded: boolean;
        try {
            succeeded = await ValidateAndPersistSection(
                { Section: section, Result: rawResult, Candidates: candidates, GroundingTargets: grounding.Selected },
                loop.GraphConcepts,
                shared,
                overlayConfig,
                run,
                store,
                context,
            );
        } catch (err) {
            if (!(err instanceof ConceptReadabilityReadError)) {
                throw err;
            }
            FailSection(run, section.SectionID, [`existing concepts could not be checked for this section's readers: ${err.message}`], context);
            return 'next';
        }
        if (succeeded) {
            run.NextHashes[this.sectionCacheKey(section)] = section.ContentHash;
            run.HashesChanged = true;
        }
        return 'next';
    }

    /**
     * Calls the extractor and adds the call's spend before anything else happens (finding 86). A
     * `null` cost is unknown: never counted as zero, it marks the run as unable to enforce the cap, and so
     * does a resolved call that reports no cost at all (finding 106). When the extractor throws after a
     * call, the cost it attached is added and the section is recorded as failed before the error goes on.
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

    /**
     * The existing concepts offered to the model for one section (findings 82 and 83): the most relevant
     * by name/synonym match against the section, of those every reader of the section's item may read,
     * up to the cap. Concepts written earlier in this run come from this item, so they always qualify.
     * Relevant concepts the cap leaves out are logged (finding 83). A failed readability read throws.
     */
    private async selectPromptCandidates(
        section: GraphExtractionSectionInput,
        sectionText: string,
        graphConcepts: readonly ExistingGraphConceptSeed[],
        run: ExtractionRunState,
        overlayConfig: ResolvedGraphOverlayConfig,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<ExistingGraphConceptSeed[]> {
        const cap = ResolvePromptConceptCandidateCap(context.Configuration[PROMPT_CONCEPT_CANDIDATE_CAP_KEY]);
        const ranked = RankRelevantConcepts(sectionText, graphConcepts);
        const relevant = ranked.slice(0, cap * CANDIDATE_OVERFETCH_FACTOR);
        const isCreated = (c: ExistingGraphConceptSeed): boolean => run.CreatedConceptIDs.Has(c.ConceptID);
        const readable = await FilterReadableConcepts(section, relevant.filter((c) => !isCreated(c)), overlayConfig, run, store, context);
        const readableIDs = new UUIDSet(readable.map((c) => c.ConceptID));
        const readableByID = new Map(readable.map((c) => [c.ConceptID.toLowerCase(), c]));
        const chosen: ExistingGraphConceptSeed[] = [];
        let considered = 0;
        for (const concept of relevant) {
            if (chosen.length >= cap) {
                break;
            }
            considered++;
            const pick = isCreated(concept) ? concept : readableIDs.Has(concept.ConceptID) ? readableByID.get(concept.ConceptID.toLowerCase()) : undefined;
            if (pick) {
                chosen.push(pick);
            }
        }
        const notConsidered = ranked.length - considered;
        if (chosen.length >= cap && notConsidered > 0) {
            context.Log.Info(`GraphStage: section '${section.SectionID}': up to ${notConsidered} more matching concept(s) not offered; the cap of ${cap} was reached`);
        }
        return chosen;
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
