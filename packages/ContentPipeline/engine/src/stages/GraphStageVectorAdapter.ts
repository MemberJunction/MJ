/**
 * @fileoverview Vector-adapter construction and candidate-selection helpers extracted from
 * {@link GraphStage} to keep `GraphStage.ts` focused on stage orchestration and well under the
 * 1000-line file cap.
 *
 * @module @memberjunction/content-pipeline
 */

import { LogError } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ContentSourceGraphOverlayConfig,
    DEFAULT_GRAPH_OVERLAY_MAX_COST_USD,
    ExistingGraphConceptSeed,
    FatalStageError,
    GraphAuthorityTierDescriptor,
    GraphExtractionSectionInput,
    GraphOverlayMetadata,
    ResolvedGraphOverlayConfig,
    ResolveTargetGraphConfigs,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    UnknownAuthorityTierError,
} from '@memberjunction/content-pipeline-base';
import {
    ManagedPromptConceptResolutionModel,
    type IConceptResolutionModel,
} from '../graph/CanonConceptMatcher.js';
import type { CanonEmbeddingConfigResolved } from '../graph/CanonEmbeddingConfig.js';
import {
    BuildConceptTemplateData,
    EmbedSingleTextForCanon,
    FetchStoredVectors,
    QueryConceptCandidatesByVector,
    QueryGroundingCandidatesByVector,
    RenderCanonTemplateText,
    ResolveCanonConceptsEntityDocument,
    ResolveCanonGroundingEntityDocuments,
    ResolveCanonTemplateForEntityDocument,
    SyncConceptVector,
    type CanonEmbeddingSpend,
    type ResolvedCanonEntityDocument,
    type ResolvedCanonTemplate,
} from '../graph/CanonVectorStore.js';
import {
    EnsureCanonConceptsIndexedForGraph,
    EnsureCanonGroundingTargetsIndexed,
} from '../graph/CanonVectorSyncService.js';
import { ResolveGraphCostTracker } from './GraphExtractionCostTracker.js';
import {
    DEFAULT_MAX_PROMPT_GROUNDING_TARGETS,
    PROMPT_CONCEPT_CANDIDATE_CAP_KEY,
    PROMPT_GROUNDING_TARGET_CAP_KEY,
    ResolvePromptCap,
    ResolvePromptConceptCandidateCap,
} from './GraphPromptCandidates.js';
import type { IGraphOverlayStore } from './GraphStage.js';
import type { ExtractionRunState } from './GraphStageRunState.js';
import {
    FilterReadableConcepts,
    type ICanonVectorPipelineAdapter,
} from './GraphStageSectionPersister.js';

/** Returns a caller-injected {@link ICanonVectorPipelineAdapter} from `StageContext.Configuration`, if present. */
export function ResolveInjectedCanonVectorAdapter(
    configuration: StageContext['Configuration'],
): ICanonVectorPipelineAdapter | null {
    const candidate = configuration['CanonVectorAdapter'];
    if (
        candidate &&
        typeof candidate === 'object' &&
        'FetchChunkVectors' in candidate &&
        'QueryConceptCandidates' in candidate &&
        'SyncConceptVector' in candidate
    ) {
        return candidate as ICanonVectorPipelineAdapter;
    }
    return null;
}

/**
 * Returns `true` when D64 Canon embedding configuration is required before `GraphStage` may run.
 * Applies even when a custom `IGraphOverlayStore` is injected (Finding 147), unless an explicit
 * test `CanonVectorAdapter` was injected, `context.IsTest` is true, or legacy in-memory test mode
 * was explicitly opted in.
 */
export function ShouldRequireCanonEmbeddingConfig(
    store: IGraphOverlayStore | null,
    context: StageContext,
): boolean {
    if (ResolveInjectedCanonVectorAdapter(context.Configuration)) {
        return false;
    }
    if (context.Configuration['RequireCanonEmbeddingConfig'] === true) {
        return true;
    }
    if (context.IsTest || context.Configuration['AllowLegacyInMemoryWithoutVectors'] === true) {
        return false;
    }
    return store !== undefined;
}

/** Builds the production {@link ICanonVectorPipelineAdapter} wired to Canon's resolved vector index and cost tracker. */
export function BuildProductionCanonVectorAdapter(
    config: CanonEmbeddingConfigResolved,
    store: IGraphOverlayStore | null,
    context: StageContext,
    spendKey?: string,
    defaultMaxCostPerRunUSD?: number,
): ICanonVectorPipelineAdapter {
    const costTracker = ResolveGraphCostTracker(context.Configuration);
    const fallbackMaxCostUSD = defaultMaxCostPerRunUSD ?? readConfiguredMaxCostPerRunUSD(context.Configuration);
    let conceptsDocPromise: Promise<ResolvedCanonEntityDocument | null> | null = null;
    let conceptsTemplatePromise: Promise<ResolvedCanonTemplate | null> | null = null;
    const groundingDocsByMode = new Map<string, Promise<ResolvedCanonEntityDocument[]>>();
    const conceptSyncByGraphID = new Map<string, Promise<void>>();
    const groundingSyncByMode = new Map<string, Promise<void>>();

    const recordSpend = (key: string, spend: CanonEmbeddingSpend): void => {
        if (spend.CostUnknown) {
            costTracker.MarkCostUnknown?.(key);
            return;
        }
        if (spend.CostUSD > 0) {
            costTracker.AddSpend(key, spend.CostUSD);
        }
    };

    const getConceptsDoc = (): Promise<ResolvedCanonEntityDocument | null> => {
        conceptsDocPromise ??= ResolveCanonConceptsEntityDocument(context.ContextUser, context.Provider);
        return conceptsDocPromise;
    };

    const getConceptsTemplate = async (): Promise<ResolvedCanonTemplate | null> => {
        conceptsTemplatePromise ??= (async () => {
            const doc = await getConceptsDoc();
            return doc ? ResolveCanonTemplateForEntityDocument(doc, context.ContextUser, context.Provider) : null;
        })();
        return conceptsTemplatePromise;
    };

    const getGroundingDocs = (mode: ResolvedGraphOverlayConfig['GroundingMode']): Promise<ResolvedCanonEntityDocument[]> => {
        let pending = groundingDocsByMode.get(mode);
        if (!pending) {
            pending = ResolveCanonGroundingEntityDocuments(mode, context.ContextUser, context.Provider);
            groundingDocsByMode.set(mode, pending);
        }
        return pending;
    };

    const ensureGraphConceptsIndexed = (graphID: string, maxCostPerRunUSD?: number): Promise<void> => {
        const key = NormalizeUUID(graphID);
        let pending = conceptSyncByGraphID.get(key);
        if (!pending) {
            pending = EnsureCanonConceptsIndexedForGraph(
                graphID,
                config,
                context.ContextUser,
                context.Provider,
                context.Signal,
                {
                    CostTracker: costTracker,
                    SpendKey: spendKey ?? graphID,
                    MaxCostPerRunUSD: maxCostPerRunUSD ?? fallbackMaxCostUSD,
                },
            )
                .then(() => undefined)
                .catch((err) => {
                    conceptSyncByGraphID.delete(key);
                    throw err;
                });
            conceptSyncByGraphID.set(key, pending);
        }
        return pending;
    };

    const ensureGroundingTargetsIndexed = (
        mode: ResolvedGraphOverlayConfig['GroundingMode'],
        maxCostPerRunUSD?: number,
    ): Promise<void> => {
        if (mode === 'none') {
            return Promise.resolve();
        }
        let pending = groundingSyncByMode.get(mode);
        if (!pending) {
            pending = EnsureCanonGroundingTargetsIndexed(
                mode,
                config,
                context.ContextUser,
                context.Provider,
                context.Signal,
                {
                    CostTracker: costTracker,
                    SpendKey: spendKey ?? 'canon-grounding-sync',
                    MaxCostPerRunUSD: maxCostPerRunUSD ?? fallbackMaxCostUSD,
                },
            )
                .then(() => undefined)
                .catch((err) => {
                    groundingSyncByMode.delete(mode);
                    throw err;
                });
            groundingSyncByMode.set(mode, pending);
        }
        return pending;
    };

    return {
        Settings: config.Settings,
        ResolutionModel: resolveConceptResolutionModel(context.Configuration),
        FetchChunkVectors: (vectorRecordIDs) =>
            FetchStoredVectors(config.VectorDB, config.IndexName, vectorRecordIDs, config.ProviderConfig),
        QueryConceptCandidates: async (graphID, vector, topK, overfetchFactor, minScore, inRunConceptVectors, maxCostPerRunUSD) => {
            await ensureGraphConceptsIndexed(graphID, maxCostPerRunUSD);
            const conceptsDoc = await getConceptsDoc();
            return QueryConceptCandidatesByVector({
                GraphID: graphID,
                Vector: vector,
                TopK: topK,
                OverfetchFactor: overfetchFactor,
                MinScore: minScore,
                Config: config,
                CanonConceptsDocID: conceptsDoc?.ID ?? null,
                InRunConceptVectors: inRunConceptVectors,
                Store: store,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
            });
        },
        QueryGroundingCandidates: async (chunkVector, groundingMode, topK, overfetchFactor, minScore, maxCostPerRunUSD) => {
            await ensureGroundingTargetsIndexed(groundingMode, maxCostPerRunUSD);
            const groundingDocs = await getGroundingDocs(groundingMode);
            return QueryGroundingCandidatesByVector({
                Vector: chunkVector,
                GroundingMode: groundingMode,
                TopK: topK,
                OverfetchFactor: overfetchFactor,
                MinScore: minScore,
                Config: config,
                GroundingDocuments: groundingDocs,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                LogWarning: (message) => context.Log.Warning(message),
            });
        },
        EmbedConceptText: async (text) => {
            const embedded = await EmbedSingleTextForCanon(text, config, context.ContextUser, context.Provider, context.Signal);
            if (spendKey) {
                recordSpend(spendKey, embedded);
            }
            return embedded.Vector;
        },
        EmbedConceptTextWithSpend: (text) =>
            EmbedSingleTextForCanon(text, config, context.ContextUser, context.Provider, context.Signal),
        RenderConceptText: async (concept: SynthesizedGraphConcept): Promise<string> => {
            const resolvedTemplate = await getConceptsTemplate();
            if (!resolvedTemplate) {
                throw new Error("Canon Graph Concepts Entity Document template is not available in 'MJ: Entity Documents'.");
            }
            return RenderCanonTemplateText(resolvedTemplate, BuildConceptTemplateData(concept), context.ContextUser);
        },
        SyncConceptVector: async (graphID, concept, status, existingVector, inRunConceptVectors) => {
            const conceptsDoc = await getConceptsDoc();
            return SyncConceptVector({
                GraphID: graphID,
                Concept: concept,
                Status: status,
                ExistingVector: existingVector,
                Config: config,
                CanonConceptsDoc: conceptsDoc,
                InRunConceptVectors: inRunConceptVectors,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                Signal: context.Signal,
            });
        },
    };
}

/**
 * Vector-search prompt candidate selection (Slice 6.1 §3.2):
 *   1. Queries Canon's index with the chunk's stored vector + `run.InRunConceptVectors`.
 *   2. Excludes `Deprecated` and rejected concepts (`LoadRejectedConceptIDs`) from extraction reuse.
 *   3. Applies `FilterReadableConcepts` post-search ONLY to the returned DB hits (finding 82).
 *   4. Caps to `PromptConceptTopK` and logs any readable candidates cut past the cap (finding 83).
 */
export async function SelectVectorPromptCandidates(
    section: GraphExtractionSectionInput,
    chunkVector: readonly number[],
    vectorAdapter: ICanonVectorPipelineAdapter,
    run: ExtractionRunState,
    overlayConfig: ResolvedGraphOverlayConfig,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ExistingGraphConceptSeed[]> {
    const cap = vectorAdapter.Settings.PromptConceptTopK;
    if (cap <= 0) {
        return [];
    }
    const graphID = overlayConfig.GraphID!;
    const scored = await vectorAdapter.QueryConceptCandidates(
        graphID,
        chunkVector,
        cap,
        vectorAdapter.Settings.PromptConceptOverfetchFactor,
        vectorAdapter.Settings.PromptConceptMinScore,
        run.InRunConceptVectors,
        overlayConfig.MaxCostPerRunUSD,
    );
    const costTracker = ResolveGraphCostTracker(context.Configuration);
    if (costTracker.IsCostUnknown?.(section.ContentSourceID) || costTracker.IsCostUnknown?.(graphID)) {
        run.CostUnknown = true;
    }
    if (scored.length === 0) {
        return [];
    }

    const scoredConceptIDs = scored.map((s) => s.Seed.ConceptID);
    let rejectedIDs: UUIDSet;
    if (vectorAdapter.LoadRejectedConceptIDs) {
        rejectedIDs = await vectorAdapter.LoadRejectedConceptIDs(graphID, scoredConceptIDs, scored.map((s) => s.Seed));
    } else if (store) {
        rejectedIDs = await store.LoadRejectedConceptIDs(graphID, scoredConceptIDs, context.ContextUser, context.Provider);
    } else {
        throw new Error('SelectVectorPromptCandidates requires an IGraphOverlayStore or vectorAdapter.LoadRejectedConceptIDs');
    }

    const activeScored = scored.filter(
        (s) => s.Seed.Status !== 'Deprecated' && !rejectedIDs.Has(s.Seed.ConceptID),
    );

    const dbSeeds = activeScored
        .filter((s) => !s.FromInRun && !run.CreatedConceptIDs.Has(s.Seed.ConceptID))
        .map((s) => s.Seed);
    const readableDB = dbSeeds.length > 0
        ? await FilterReadableConcepts(section, dbSeeds, overlayConfig, run, store, context)
        : [];
    const readableByID = new Map(readableDB.map((c) => [c.ConceptID.toLowerCase(), c]));

    const allReadable: ExistingGraphConceptSeed[] = [];
    for (const item of activeScored) {
        if (item.FromInRun || run.CreatedConceptIDs.Has(item.Seed.ConceptID)) {
            allReadable.push(item.Seed);
        } else {
            const readable = readableByID.get(item.Seed.ConceptID.toLowerCase());
            if (readable) {
                allReadable.push(readable);
            }
        }
    }

    const chosen = allReadable.slice(0, cap);
    const dropped = allReadable.length - chosen.length;
    if (dropped > 0) {
        context.Log.Info(
            `GraphStage: section '${section.SectionID}': up to ${dropped} more matching concept(s) not offered; the cap of ${cap} was reached`,
        );
    }
    return chosen;
}

/** In-memory test store candidate selection (no lexical word matching; readability + cap only). */
export async function SelectLegacyInMemoryCandidates(
    section: GraphExtractionSectionInput,
    legacyConcepts: readonly ExistingGraphConceptSeed[],
    run: ExtractionRunState,
    overlayConfig: ResolvedGraphOverlayConfig,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ExistingGraphConceptSeed[]> {
    const cap = ResolvePromptConceptCandidateCap(context.Configuration[PROMPT_CONCEPT_CANDIDATE_CAP_KEY]);
    if (cap <= 0 || legacyConcepts.length === 0) {
        return [];
    }
    // D68 + Finding 178: Exclude Rejected concepts strictly through the store (never bypass store to DB).
    if (!store) {
        throw new Error('SelectLegacyInMemoryCandidates requires an IGraphOverlayStore to check rejected concepts');
    }
    const rejectedIDs = await store.LoadRejectedConceptIDs(
        overlayConfig.GraphID ?? '',
        legacyConcepts.map((c) => c.ConceptID),
        context.ContextUser,
        context.Provider,
    );
    const nonRejected = legacyConcepts.filter((c) => !rejectedIDs.Has(c.ConceptID));
    const isCreated = (c: ExistingGraphConceptSeed): boolean => run.CreatedConceptIDs.Has(c.ConceptID);
    const readable = await FilterReadableConcepts(section, nonRejected.filter((c) => !isCreated(c)), overlayConfig, run, store, context);
    const readableByID = new Map(readable.map((c) => [c.ConceptID.toLowerCase(), c]));
    const allReadable: ExistingGraphConceptSeed[] = [];
    for (const c of nonRejected) {
        const pick = isCreated(c) ? c : readableByID.get(c.ConceptID.toLowerCase());
        if (pick) {
            allReadable.push(pick);
        }
    }
    const chosen = allReadable.slice(0, cap);
    const dropped = allReadable.length - chosen.length;
    if (dropped > 0) {
        context.Log.Info(
            `GraphStage: section '${section.SectionID}': up to ${dropped} more matching concept(s) not offered; the cap of ${cap} was reached`,
        );
    }
    return chosen;
}

/** In-memory test store grounding selection (mode + cap only, zero lexical word matching). */
export function SelectLegacyInMemoryGroundingTargets(
    section: GraphExtractionSectionInput,
    targets: readonly SchemaGroundingTarget[],
    groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
    context: StageContext,
): SchemaGroundingTarget[] {
    if (groundingMode === 'none' || targets.length === 0) {
        return [];
    }
    const allowed =
        groundingMode === 'full-canon'
            ? targets
            : targets.filter(
                  (t) =>
                      t.EntityName === 'MJ: Entities' ||
                      t.EntityName === 'MJ: Entity Alternate Base Views' ||
                      t.EntityName === 'MJ: Queries',
              );
    const cap = ResolvePromptCap(context.Configuration[PROMPT_GROUNDING_TARGET_CAP_KEY], DEFAULT_MAX_PROMPT_GROUNDING_TARGETS);
    const selected = allowed.slice(0, cap);
    const dropped = allowed.length - selected.length;
    if (dropped > 0) {
        context.Log.Info(
            `GraphStage: section '${section.SectionID}': ${dropped} relevant grounding target(s) not offered; the cap of ${cap} was reached`,
        );
    }
    return selected;
}

function readConfiguredMaxCostPerRunUSD(configuration: StageContext['Configuration']): number {
    const rawOverlay = configuration['GraphOverlay'];
    if (rawOverlay && typeof rawOverlay === 'object' && !Array.isArray(rawOverlay)) {
        const overlay = rawOverlay as Record<string, unknown>;
        const rawCap = overlay['MaxCostPerRunUSD'] ?? overlay['CostCapUSD'];
        if (typeof rawCap === 'number' && Number.isFinite(rawCap) && rawCap >= 0) {
            return rawCap;
        }
    }
    return DEFAULT_GRAPH_OVERLAY_MAX_COST_USD;
}

function resolveConceptResolutionModel(configuration: StageContext['Configuration']): IConceptResolutionModel {
    const injected = configuration['ConceptResolutionModel'];
    if (injected && typeof injected === 'object' && 'ResolveConcept' in injected) {
        return injected as IConceptResolutionModel;
    }
    return new ManagedPromptConceptResolutionModel();
}

/** Loads `ContentSource.GraphID`, `ContentSourceType.Configuration`, and `ContentSource.Configuration`. */
export async function LoadGraphSourceConfiguration(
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
        LogError(`GraphStage: failed to load ContentSource '${contentSourceID}' configuration: ${err instanceof Error ? err.message : String(err)}`);
        return { explicitGraphID: null, typeConfig: undefined, sourceConfig: undefined };
    }
}

/** Loads per-graph `MJ: Graph Types` metadata and finalizes every target graph config (D60). */
export async function ResolveGraphTargetOverlayConfigs(
    explicitGraphID: string | null,
    merged: ContentSourceGraphOverlayConfig,
    authorityTiers: readonly GraphAuthorityTierDescriptor[],
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ResolvedGraphOverlayConfig[]> {
    const seenGraphIDs = new UUIDSet();
    const candidateGraphIDs: string[] = [];
    const addCandidate = (raw: string | null | undefined): void => {
        const trimmed = raw?.trim();
        if (trimmed && !seenGraphIDs.Has(trimmed)) {
            seenGraphIDs.Add(trimmed);
            candidateGraphIDs.push(trimmed);
        }
    };
    addCandidate(explicitGraphID);
    addCandidate(merged.GraphID);
    for (const t of merged.TargetGraphs ?? []) {
        addCandidate(t.GraphID);
    }

    const metadataByGraphID = new UUIDMap<GraphOverlayMetadata>();
    for (const graphID of candidateGraphIDs) {
        const graphType = store?.LoadGraphType
            ? await store.LoadGraphType(graphID, context.ContextUser, context.Provider)
            : null;
        metadataByGraphID.Set(graphID, { GraphType: graphType, AuthorityTiers: authorityTiers });
    }

    try {
        return ResolveTargetGraphConfigs(explicitGraphID, merged, metadataByGraphID, authorityTiers);
    } catch (err) {
        if (err instanceof UnknownAuthorityTierError) {
            throw new FatalStageError(err.message);
        }
        throw err;
    }
}
