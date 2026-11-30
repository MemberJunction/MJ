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
 *   4. Computes deterministic SHA-256 content hashes per section and skips sections whose hash already
 *      matches persisted state (`MJ: Content Item Attributes` or store cache), making zero model calls
 *      when content is unchanged.
 *   5. Enforces the per-source `MaxCostPerRunUSD` cap, stopping further model calls and reporting the
 *      cap stop explicitly on the run outcome and {@link GraphStageExecutionSummary}.
 *   6. Persists ONLY model-returned, validated concepts and edges with `Status = 'Proposed'` (unless
 *      binding an already-existing `Approved`/`Deprecated` concept, which stays preserved in place).
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentItemChunkEntity,
    MJContentItemTagEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    BaseConceptSynthesizer,
    BasePipelineStage,
    ClassifiedTag,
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
import { WhereEqual } from '../Filters.js';
import {
    LEGACY_DETERMINISTIC_CONCEPT_SYNTHESIZER,
    MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
    ManagedPromptConceptSynthesizer,
} from '../ManagedPromptConceptSynthesizer.js';
import { ValidateModelExtractionOutput } from '../graph/ModelExtractionOutputValidator.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import { TAG_STAGE } from './TagStage.js';

void ManagedPromptConceptSynthesizer;

/** The authority tier a content source resolved to: name and ID, both `null` when the source is unranked. */
interface SourceAuthorityTier {
    readonly Name: GraphAuthorityTier | null;
    readonly ID: string | null;
}

/** Tracks cumulative USD spend per content source across items within a single pipeline run. */
export interface GraphExtractionCostTracker {
    GetSpend(sourceKey: string): number;
    AddSpend(sourceKey: string, deltaUSD: number): number;
}

/** Optional in-memory run spend tracker shared automatically per `context.Configuration` object. */
const RUN_COST_TRACKERS_BY_CONFIG = new WeakMap<Readonly<Record<string, unknown>>, Map<string, number>>();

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
    /** Load existing concepts in the target graph for deduplication and hierarchy resolution. */
    LoadExistingConcepts(
        graphID: string,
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
        Edges: readonly SynthesizedGraphEdge[];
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
    RejectedEntryCount: number;
}

/** Creates an isolated per-run {@link GraphExtractionCostTracker} suitable for `context.Configuration.GraphCostTracker`. */
export function CreateGraphExtractionCostTracker(): GraphExtractionCostTracker {
    const spendBySource = new Map<string, number>();
    return {
        GetSpend: (sourceKey: string): number => spendBySource.get(sourceKey) ?? 0,
        AddSpend: (sourceKey: string, deltaUSD: number): number => {
            const safeDelta = Number.isFinite(deltaUSD) && deltaUSD > 0 ? deltaUSD : 0;
            const next = Number(((spendBySource.get(sourceKey) ?? 0) + safeDelta).toFixed(6));
            spendBySource.set(sourceKey, next);
            return next;
        },
    };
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

        const tagNames = await this.loadTagsForRecord(record, store, context);
        const chunks = await this.loadChunksForRecord(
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
        const existingConcepts = store
            ? await store.LoadExistingConcepts(targetGraphID, context.ContextUser, context.Provider)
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
        const costTracker = this.resolveCostTracker(context.Configuration);

        const sections = this.buildSectionInputs(record, chunks, overlayConfig);
        const synthesizedResults: GraphStageExecutionSummary['SynthesizedResults'] = [];
        let persistedConceptCount = 0;
        let persistedEdgeCount = 0;
        let cachedSectionCount = 0;
        let modelCallCount = 0;
        let rejectedEntryCount = 0;
        let stoppedAtCostCap = false;
        let hashesChanged = false;

        const runtimeExistingConcepts: ExistingGraphConceptSeed[] = [...existingConcepts];
        for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
            const section = sections[sectionIdx];
            if (context.Signal.aborted) {
                return Outcome.Retry('cancelled during graph concept extraction');
            }

            const cacheKey = this.sectionCacheKey(section);
            if (cachedHashes[cacheKey] === section.ContentHash) {
                cachedSectionCount++;
                continue;
            }

            if (costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD) {
                stoppedAtCostCap = true;
                break;
            }

            const extractRequest: ExtractSectionConceptsRequest = {
                GraphID: targetGraphID,
                OverlayConfig: overlayConfig,
                Section: section,
                ExistingConcepts: runtimeExistingConcepts,
                ConceptTypes: conceptTypes,
                GroundingTargets: groundingTargets,
                EdgeTypeRules: edgeTypeRules,
                AuthorityTiers: authorityTiers,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                Signal: context.Signal,
                ReportProgress: (m) => context.ReportProgress(m),
            };

            const rawResult: ExtractSectionConceptsResult = await extractor.ExtractSection(extractRequest);
            if (!rawResult.ModelResolved) {
                if (modelCallCount === 0 && persistedConceptCount === 0) {
                    return Outcome.Skipped(
                        `GraphStage skipped: ${rawResult.UnavailableReason ?? 'no runnable AI model resolved'}`,
                    );
                }
                break;
            }

            modelCallCount++;
            costTracker.AddSpend(spendKey, rawResult.CostUSD ?? 0);

            // Re-validate output unconditionally so even custom/replay extractors enforce tag & endpoint invariants.
            const validated = ValidateModelExtractionOutput(
                { concepts: rawResult.Concepts, edges: rawResult.Edges },
                {
                    GraphID: targetGraphID,
                    ContentItemID: section.ContentItemID,
                    ContentSourceID: section.ContentSourceID,
                    SectionID: section.SectionID,
                    HeadingPath: section.Hints.HeadingPath,
                    AuthorityTier: section.Hints.AuthorityTier ?? overlayConfig.AuthorityTier,
                    AuthorityTierID: overlayConfig.AuthorityTierID,
                    DocumentTags: section.Hints.Tags,
                    ExistingConcepts: runtimeExistingConcepts,
                    ConceptTypes: conceptTypes,
                    GroundingTargets: groundingTargets,
                    EdgeTypeRules: edgeTypeRules,
                },
            );
            rejectedEntryCount += (rawResult.RejectedEntryCount ?? 0) + validated.Rejected.length;

            const startIdx = synthesizedResults.length;
            const persisted = await this.persistSectionResults(
                targetGraphID,
                validated.Concepts,
                validated.Edges,
                rawResult.PromptRunID ?? null,
                overlayConfig.ConceptTaxonomyMode,
                overlayConfig.MaxNewConceptsPerRun,
                synthesizedResults,
                store,
                context,
            );
            persistedConceptCount += persisted.ConceptCount;
            persistedEdgeCount += persisted.EdgeCount;

            for (let i = startIdx; i < synthesizedResults.length; i++) {
                const created = synthesizedResults[i];
                if (!runtimeExistingConcepts.some((c) => c.Name.trim().toLowerCase() === created.Concept.Name.trim().toLowerCase())) {
                    runtimeExistingConcepts.push({
                        ConceptID: created.ConceptID,
                        Name: created.Concept.Name,
                        ConceptType: created.Concept.ConceptType,
                        Status: created.Status,
                        Synonyms: [...created.Concept.Synonyms],
                        AuthorityTier: created.Concept.AuthorityTier,
                    });
                }
            }

            nextHashes[cacheKey] = section.ContentHash;
            hashesChanged = true;

            if (
                costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD &&
                this.hasRemainingUncachedSection(sections, sectionIdx, cachedHashes)
            ) {
                stoppedAtCostCap = true;
                break;
            }
        }

        if (hashesChanged) {
            await this.saveSectionHashMap(itemID, targetGraphID, nextHashes, record, store, context);
        }

        const accumulatedCostUSD = costTracker.GetSpend(spendKey);
        const summary: GraphStageExecutionSummary = {
            GraphID: targetGraphID,
            OverlayConfig: overlayConfig,
            SynthesizedResults: synthesizedResults,
            PersistedConceptCount: persistedConceptCount,
            PersistedEdgeCount: persistedEdgeCount,
            ProcessedSectionCount: sections.length - cachedSectionCount,
            CachedSectionCount: cachedSectionCount,
            ModelCallCount: modelCallCount,
            AccumulatedCostUSD: accumulatedCostUSD,
            CostCapUSD: overlayConfig.MaxCostPerRunUSD,
            StoppedAtCostCap: stoppedAtCostCap,
            RejectedEntryCount: rejectedEntryCount,
        };

        record.SetExtension(GRAPH_STAGE, 'summary', summary);

        if (stoppedAtCostCap) {
            const capMessage =
                `Stopped at per-source cost cap ($${accumulatedCostUSD.toFixed(4)} / $${overlayConfig.MaxCostPerRunUSD.toFixed(4)} USD) ` +
                `after ${modelCallCount} model call(s) (${persistedConceptCount} concept(s), ${persistedEdgeCount} edge(s))`;
            context.ReportProgress(capMessage);
            return Outcome.Complete(capMessage);
        }

        context.ReportProgress(
            `extracted ${synthesizedResults.length} concept(s) into graph '${targetGraphID}' (${modelCallCount} model call(s), ${cachedSectionCount} cached)`,
        );
        return Outcome.Complete(
            `extracted ${synthesizedResults.length} concept(s) (${persistedConceptCount} persisted, ${persistedEdgeCount} edge(s), ${cachedSectionCount} cached section(s))`,
        );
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

    private async persistSectionResults(
        graphID: string,
        concepts: readonly SynthesizedGraphConcept[],
        edges: readonly SynthesizedGraphEdge[],
        promptRunID: string | null,
        conceptTaxonomyMode: ResolvedGraphOverlayConfig['ConceptTaxonomyMode'],
        maxNewConceptsPerRun: number | null,
        synthesizedResults: GraphStageExecutionSummary['SynthesizedResults'],
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<{ ConceptCount: number; EdgeCount: number }> {
        // Canon Rule & Wave 1b invariant: newly extracted concepts and edges always enter as 'Proposed'.
        const proposedStatus: GraphStageUpsertStatus = 'Proposed';
        const resolvedConceptIDByName = new Map<string, string>();
        const conceptsToPersist: Array<{ Concept: SynthesizedGraphConcept; ConceptID: string; SummaryStatus: MJGraphConceptEntity['Status'] }> = [];
        let conceptCount = 0;

        for (const concept of concepts) {
            if (conceptTaxonomyMode === 'constrained' && !concept.ExistingConceptID) {
                continue;
            }
            const existingCount = synthesizedResults.filter((r) => !r.Concept.ExistingConceptID).length;
            if (!concept.ExistingConceptID && maxNewConceptsPerRun != null && existingCount + conceptsToPersist.filter((c) => !c.Concept.ExistingConceptID).length >= maxNewConceptsPerRun) {
                continue;
            }
            const summaryStatus: MJGraphConceptEntity['Status'] = concept.ExistingConceptID
                ? (concept.ExistingStatus ?? proposedStatus)
                : proposedStatus;
            let conceptID =
                concept.ExistingConceptID ??
                `ephemeral-concept:${graphID}:${concept.Name.toLowerCase().replace(/\s+/g, '-')}`;

            if (!context.IsTest && store) {
                conceptID = await store.UpsertConcept(
                    graphID,
                    concept,
                    proposedStatus,
                    context.ContextUser,
                    context.Provider,
                );
                conceptCount++;
            }
            resolvedConceptIDByName.set(concept.Name.trim().toLowerCase(), conceptID);
            conceptsToPersist.push({ Concept: concept, ConceptID: conceptID, SummaryStatus: summaryStatus });
        }

        // Resolve concept:<Name> placeholders and drop any edge referencing a concept skipped by constrained/cap rules.
        const resolvedEdges = edges
            .map((edge) => ({
                ...edge,
                SourceRecordID: this.resolveConceptPlaceholderID(edge.SourceRecordID, resolvedConceptIDByName),
                TargetRecordID: this.resolveConceptPlaceholderID(edge.TargetRecordID, resolvedConceptIDByName),
            }))
            .filter((edge) => !edge.SourceRecordID.startsWith('concept:') && !edge.TargetRecordID.startsWith('concept:'));

        const emittedEdgeIndices = new Set<number>();
        let edgeCount = 0;

        for (const entry of conceptsToPersist) {
            const matchingEdges: SynthesizedGraphEdge[] = [];
            for (let i = 0; i < resolvedEdges.length; i++) {
                if (emittedEdgeIndices.has(i)) {
                    continue;
                }
                const edge = resolvedEdges[i];
                const matchesConcept =
                    edge.SourceRecordID === entry.ConceptID ||
                    edge.TargetRecordID === entry.ConceptID ||
                    edge.SourceRecordID === `concept:${entry.Concept.Name}` ||
                    edge.TargetRecordID === `concept:${entry.Concept.Name}`;
                if (matchesConcept) {
                    emittedEdgeIndices.add(i);
                    matchingEdges.push(edge);
                }
            }

            if (!context.IsTest && store && matchingEdges.length > 0) {
                edgeCount += await store.UpsertEdges(
                    graphID,
                    entry.ConceptID,
                    matchingEdges,
                    proposedStatus,
                    context.ContextUser,
                    context.Provider,
                );
            }

            synthesizedResults.push({
                ConceptID: entry.ConceptID,
                Status: entry.SummaryStatus,
                EdgeStatus: proposedStatus,
                Concept: entry.Concept,
                Edges: matchingEdges,
                PromptRunID: promptRunID,
            });
        }

        // Persist any valid edges referencing only previously existing graph concepts / artifacts.
        const remainingEdges = resolvedEdges.filter((_, idx) => !emittedEdgeIndices.has(idx));
        if (!context.IsTest && store && remainingEdges.length > 0) {
            const anchorConceptID = conceptsToPersist[0]?.ConceptID ?? remainingEdges[0].TargetRecordID;
            edgeCount += await store.UpsertEdges(
                graphID,
                anchorConceptID,
                remainingEdges,
                proposedStatus,
                context.ContextUser,
                context.Provider,
            );
        }

        return { ConceptCount: conceptCount, EdgeCount: edgeCount };
    }

    private resolveConceptPlaceholderID(rawID: string, conceptIDByName: ReadonlyMap<string, string>): string {
        if (!rawID.startsWith('concept:')) {
            return rawID;
        }
        const key = rawID.slice('concept:'.length).trim().toLowerCase();
        return conceptIDByName.get(key) ?? rawID;
    }

    private buildSectionInputs(
        record: WorkingRecord,
        chunks: readonly ContentChunkSeedInput[],
        overlayConfig: ResolvedGraphOverlayConfig,
    ): GraphExtractionSectionInput[] {
        const url = record.Identity.Key || record.GetExtension<string>('Pipeline', 'url') || null;
        const fileType = record.GetExtension<string>('Pipeline', 'fileType') ?? record.GetExtension<string>('Pipeline', 'mimeType') ?? null;

        return chunks.map((chunk, idx) => {
            const hints = {
                Title: chunk.ContentItemTitle ?? '(untitled)',
                HeadingPath: chunk.HeadingPath ?? null,
                Tags: chunk.Tags ?? [],
                URL: url,
                FileType: fileType,
                AuthorityTier: chunk.AuthorityTier ?? overlayConfig.AuthorityTier,
            };
            return {
                SectionID: chunk.ChunkID,
                ContentItemID: chunk.ContentItemID,
                ContentSourceID: chunk.ContentSourceID,
                Text: chunk.Text,
                Hints: hints,
                ContentHash: computeSectionContentHash(
                    overlayConfig.GraphID ?? '',
                    overlayConfig.ExtractionPromptName,
                    overlayConfig.GroundingMode,
                    chunk.Text,
                    hints,
                ),
                Sequence: chunk.Sequence ?? idx,
            };
        });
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
        configuration: Record<string, unknown>,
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

    private resolveCostTracker(configuration: Readonly<Record<string, unknown>>): GraphExtractionCostTracker {
        const injected = configuration['GraphCostTracker'];
        if (
            injected &&
            typeof injected === 'object' &&
            typeof (injected as Partial<GraphExtractionCostTracker>).GetSpend === 'function' &&
            typeof (injected as Partial<GraphExtractionCostTracker>).AddSpend === 'function'
        ) {
            return injected as GraphExtractionCostTracker;
        }

        let map = RUN_COST_TRACKERS_BY_CONFIG.get(configuration);
        if (!map) {
            map = new Map<string, number>();
            RUN_COST_TRACKERS_BY_CONFIG.set(configuration, map);
        }
        return {
            GetSpend: (sourceKey: string): number => map!.get(sourceKey) ?? 0,
            AddSpend: (sourceKey: string, deltaUSD: number): number => {
                const safeDelta = Number.isFinite(deltaUSD) && deltaUSD > 0 ? deltaUSD : 0;
                const next = Number(((map!.get(sourceKey) ?? 0) + safeDelta).toFixed(6));
                map!.set(sourceKey, next);
                return next;
            },
        };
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

    private resolveStore(configuration: Record<string, unknown>, isTest: boolean): IGraphOverlayStore | null {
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
        typeConfig: Record<string, unknown> | undefined;
        sourceConfig: Record<string, unknown> | undefined;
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
                ? (SafeJSONParse<Record<string, unknown>>(sourceType.Configuration) ?? undefined)
                : undefined;
            const parsedConfig = source.Configuration
                ? (SafeJSONParse<Record<string, unknown>>(source.Configuration) ?? undefined)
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

    private async loadChunksForRecord(
        record: WorkingRecord,
        contentSourceID: string,
        tags: readonly string[],
        tier: SourceAuthorityTier,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<ContentChunkSeedInput[]> {
        const tierFields = { AuthorityTier: tier.Name ?? undefined, AuthorityTierID: tier.ID };
        const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
        const itemTitle = (record.Get('Title') as string | null) ?? null;
        const itemDecorator = (record.Get('Decorator') as string | null) ?? itemTitle;

        // 1. Check in-memory child chunk WorkingRecords (populated when chained after SegmentStage)
        const childChunks = record.Children.filter((child) => child.Identity.Entity === 'Content Item Chunk');
        if (childChunks.length > 0) {
            return childChunks
                .map((child, idx) => {
                    const text = (child.Get('Text') as string | null) ?? '';
                    const decorator = (child.Get('Decorator') as string | null) ?? itemDecorator;
                    const cols = child.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
                    const seq = typeof cols?.Sequence === 'number' ? cols.Sequence : idx;
                    const segTitleFromCols =
                        typeof cols?.SegmentTitle === 'string' && cols.SegmentTitle.trim().length > 0
                            ? cols.SegmentTitle.trim()
                            : null;
                    const segTitleFromExt = child.GetExtension<string>('Pipeline', 'segmentTitle');
                    const segmentTitle =
                        segTitleFromCols ??
                        (typeof segTitleFromExt === 'string' && segTitleFromExt.trim().length > 0 ? segTitleFromExt.trim() : null);
                    return {
                        ChunkID: child.Identity.RecordID ?? child.Identity.EphemeralID,
                        ContentItemID: itemID,
                        ContentSourceID: contentSourceID,
                        ContentItemTitle: itemTitle,
                        Text: text,
                        HeadingPath: segmentTitle ?? decorator,
                        Sequence: seq,
                        Tags: tags,
                        ...tierFields,
                    };
                })
                .filter((c) => c.Text.trim().length > 0);
        }

        // 2. Delegate to store if it provides a custom chunk loader
        if (store?.LoadItemChunks && record.Identity.RecordID) {
            return store.LoadItemChunks(
                record.Identity.RecordID,
                contentSourceID,
                itemTitle,
                tags,
                tier.Name,
                context.ContextUser,
                context.Provider,
            );
        }

        // 3. Query persisted MJ: Content Item Chunks via RunView when a RecordID is present
        if (record.Identity.RecordID) {
            const rv = RunView.FromMetadataProvider(context.Provider);
            const res = await rv.RunView<MJContentItemChunkEntity>(
                {
                    EntityName: 'MJ: Content Item Chunks',
                    ExtraFilter: WhereEqual({ ContentItemID: record.Identity.RecordID }),
                    OrderBy: 'Sequence ASC',
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                context.ContextUser,
            );
            if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
                return res.Results.map((row, idx) => ({
                    ChunkID: row.ID,
                    ContentItemID: row.ContentItemID,
                    ContentSourceID: contentSourceID,
                    ContentItemTitle: itemTitle,
                    Text: row.Text,
                    HeadingPath: (row.SegmentTitle && row.SegmentTitle.trim().length > 0 ? row.SegmentTitle.trim() : null) ?? itemDecorator,
                    Sequence: typeof row.Sequence === 'number' ? row.Sequence : idx,
                    Tags: tags,
                    ...tierFields,
                }));
            }
        }

        // 4. Fallback: if the record has extracted Text on it directly, treat it as a single chunk
        const rawText = (record.Get('Text') as string | null) ?? null;
        if (rawText && rawText.trim().length > 0) {
            return [
                {
                    ChunkID: `${itemID}#chunk-0`,
                    ContentItemID: itemID,
                    ContentSourceID: contentSourceID,
                    ContentItemTitle: itemTitle,
                    Text: rawText,
                    HeadingPath: itemDecorator,
                    Sequence: 0,
                    Tags: tags,
                    ...tierFields,
                },
            ];
        }

        return [];
    }

    private async loadTagsForRecord(
        record: WorkingRecord,
        store: IGraphOverlayStore | null,
        context: StageContext,
    ): Promise<string[]> {
        // 1. Check in-memory tags extension placed by TagStage ('Tag', 'tags')
        const extensionTags = record.GetExtension<ClassifiedTag[]>(TAG_STAGE, 'tags');
        if (Array.isArray(extensionTags) && extensionTags.length > 0) {
            return extensionTags.map((t) => t.Name);
        }

        // 2. Delegate to store if it provides a custom tag loader
        if (store?.LoadItemTags && record.Identity.RecordID) {
            return store.LoadItemTags(record.Identity.RecordID, context.ContextUser, context.Provider);
        }

        // 3. Query persisted MJ: Content Item Tags via RunView
        if (record.Identity.RecordID) {
            const rv = RunView.FromMetadataProvider(context.Provider);
            const res = await rv.RunView<MJContentItemTagEntity>(
                {
                    EntityName: 'MJ: Content Item Tags',
                    ExtraFilter: WhereEqual({ ItemID: record.Identity.RecordID }),
                    ResultType: 'simple',
                },
                context.ContextUser,
            );
            if (res.Success && Array.isArray(res.Results)) {
                return res.Results.map((row) => row.Tag);
            }
        }

        return [];
    }
}

function computeSectionContentHash(
    graphID: string,
    promptName: string,
    groundingMode: string,
    text: string,
    hints: GraphExtractionSectionInput['Hints'],
): string {
    const normalizedPayload = JSON.stringify({
        graphID: graphID.trim().toLowerCase(),
        promptName: promptName.trim(),
        groundingMode,
        text: text.trim(),
        title: hints.Title.trim(),
        headingPath: hints.HeadingPath?.trim() ?? null,
        tags: [...hints.Tags].map((t) => t.trim()).sort(),
        url: hints.URL?.trim() ?? null,
        fileType: hints.FileType?.trim() ?? null,
        authorityTier: hints.AuthorityTier ?? null,
    });
    return createHash('sha256').update(normalizedPayload, 'utf8').digest('hex');
}
