/**
 * @fileoverview Pure transformation, hashing, model-fingerprint, permission-check, summary, and
 * outcome-aggregation helpers for {@link GraphStage} and {@link ExecuteMultiTargetExtraction}.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { LogError } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { GetGraphPermissionProvider } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { MultiPassGraphExtractor, ResolveGraphExtractionPasses } from './MultiPassGraphExtractor.js';
import {
    BaseConceptSynthesizer,
    ContentSourceGraphOverlayConfig,
    DEFAULT_GRAPH_SYNTHESIZER_KEY,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsResult,
    FinalizeGraphOverlayConfig,
    GraphAuthorityTierDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    IGraphModelExtractor,
    IsGraphModelExtractor,
    Outcome,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    StageOutcome,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import {
    CanonEmbeddingConfigResolver,
    IsCanonEmbeddingConfigResolved,
    NotifyAdminsCanonEmbeddingUnconfigured,
} from '../graph/CanonEmbeddingConfig.js';
import {
    LEGACY_DETERMINISTIC_CONCEPT_SYNTHESIZER,
    MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
} from '../ManagedPromptConceptSynthesizer.js';
import { EntityGraphOverlayStore } from './EntityGraphOverlayStore.js';
import type {
    GraphStageConceptAccounting,
    GraphStageConceptDropReasons,
    GraphStageExecutionSummary,
    IGraphOverlayStore,
} from './GraphStage.js';
import {
    type GraphItemState,
    NormalizeFatalSectionKey,
    NormalizeSkippedSectionKey,
    PersistGraphItemOutcome,
} from './GraphStageItemState.js';
import { BuildExecutionSummary, type ExtractionRunState, FinalGraphOutcome, NewExtractionRunState } from './GraphStageRunState.js';
import type { ICanonVectorPipelineAdapter, SectionRunInputs } from './GraphStageSectionPersister.js';
import {
    BuildProductionCanonVectorAdapter,
    ResolveInjectedCanonVectorAdapter,
    ShouldRequireCanonEmbeddingConfig,
} from './GraphStageVectorAdapter.js';

/** Minimal bucket shape needed by hashing and outcome helpers. */
export interface MultiTargetBucketLike {
    readonly GraphID: string;
    readonly Config: ResolvedGraphOverlayConfig;
    readonly CachedHashes: Record<string, string>;
    readonly Sections: readonly GraphExtractionSectionInput[];
    readonly Run: ExtractionRunState;
}

/** Result of checking whether `context.ContextUser` may write concepts/edges into a target graph. */
export interface TargetGraphWriteCheckResult {
    readonly Allowed: boolean;
    readonly Reason?: string;
}

/**
 * Augments a prompt template fingerprint with the active `MJ: AI Prompt Models` rows (and tier
 * `MJ: AI Configurations` version) resolved from `AIEngine` so changing model rows or tier
 * bindings invalidates cached section hashes (Finding 127). Returns `baseFingerprint` unchanged
 * when `AIEngine` is not loaded (e.g., lightweight unit tests with injected stub extractors).
 */
export function AugmentPromptFingerprintWithModels(
    baseFingerprint: string,
    promptName: string,
    aiConfigurationID: string | null,
): string {
    const engine = AIEngine.Instance;
    if (!engine.Loaded) {
        return baseFingerprint;
    }
    const targetName = promptName.trim().toLowerCase();
    const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === targetName);
    if (!prompt) {
        return baseFingerprint;
    }

    const allForPrompt =
        engine.PromptModelsByPromptID.get(NormalizeUUID(prompt.ID)) ??
        engine.PromptModels.filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID));
    const active = allForPrompt.filter((pm) => pm.Status === 'Active');
    const scoped = aiConfigurationID
        ? active.filter((pm) => pm.ConfigurationID != null && UUIDsEqual(pm.ConfigurationID, aiConfigurationID))
        : [];
    const effective = scoped.length > 0 ? scoped : active.filter((pm) => pm.ConfigurationID == null);
    const modelRows = (effective.length > 0 ? effective : active)
        .map((pm) => ({
            id: pm.ID.toLowerCase(),
            modelID: pm.ModelID.toLowerCase(),
            vendorID: pm.VendorID?.toLowerCase() ?? null,
            configurationID: pm.ConfigurationID?.toLowerCase() ?? null,
            priority: pm.Priority,
            updatedAt: pm.__mj_UpdatedAt instanceof Date ? pm.__mj_UpdatedAt.toISOString() : String(pm.__mj_UpdatedAt ?? ''),
        }))
        .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

    const configRow = aiConfigurationID
        ? engine.Configurations.find((c) => UUIDsEqual(c.ID, aiConfigurationID))
        : undefined;
    const configUpdatedAt = configRow
        ? configRow.__mj_UpdatedAt instanceof Date
            ? configRow.__mj_UpdatedAt.toISOString()
            : String(configRow.__mj_UpdatedAt ?? '')
        : null;

    const digest = createHash('sha256')
        .update(JSON.stringify({ aiConfigurationID: aiConfigurationID?.toLowerCase() ?? null, configUpdatedAt, modelRows }), 'utf8')
        .digest('hex');
    return `${baseFingerprint}|models:${digest}`;
}

/**
 * Checks whether `context.ContextUser` is authorized to write synthesized concepts and edges into
 * `graphID` (Finding 147/131).
 *   1. If `store.CanUserWriteGraph` is implemented (e.g., custom store or unit test), delegates to it.
 *   2. In dry-run (`context.IsTest`) or in-memory test stores (non-`EntityGraphOverlayStore`), allows.
 *   3. On production DB runs, checks `GraphPermissionProvider` (`Execute` action — granted by `'Use'`
 *      or `'Approve'`, denied by `'Read'` or `'None'`). System `Owner` users are allowed unless an
 *      explicit user-direct `'None'` deny row exists; non-`Owner` users must also hold `CanCreate`
 *      on `MJ: Graph Concepts` and `MJ: Graph Edges`.
 */
export async function CheckUserCanWriteTargetGraph(
    graphID: string,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<TargetGraphWriteCheckResult> {
    if (store?.CanUserWriteGraph) {
        const allowed = await store.CanUserWriteGraph(graphID, context.ContextUser, context.Provider);
        return allowed
            ? { Allowed: true }
            : { Allowed: false, Reason: `user '${context.ContextUser.Name || context.ContextUser.ID}' does not have write permission on target graph '${graphID}'` };
    }
    if (context.IsTest || !(store instanceof EntityGraphOverlayStore)) {
        return { Allowed: true };
    }

    try {
        const permProvider = GetGraphPermissionProvider();
        const check = await permProvider.CheckPermission(context.ContextUser, 'Graphs', graphID, 'Execute', context.Provider);
        if (check.MatchedPermission?.Effect === 'Deny') {
            return {
                Allowed: false,
                Reason: check.Reason ?? `user '${context.ContextUser.Name || context.ContextUser.ID}' is explicitly denied write access to target graph '${graphID}'`,
            };
        }
        if (context.ContextUser.Type?.trim() === 'Owner') {
            return { Allowed: true };
        }
        if (!check.Allowed) {
            return {
                Allowed: false,
                Reason: check.Reason ?? `user '${context.ContextUser.Name || context.ContextUser.ID}' lacks 'Use'/'Approve' permission on target graph '${graphID}'`,
            };
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CheckUserCanWriteTargetGraph: permission check failed for target graph '${graphID}'; failing closed: ${msg}`);
        return {
            Allowed: false,
            Reason: `write permission check failed for target graph '${graphID}': ${msg}`,
        };
    }
    for (const entityName of ['MJ: Graph Concepts', 'MJ: Graph Edges']) {
        const entityInfo = context.Provider.EntityByName?.(entityName);
        if (entityInfo && !entityInfo.GetUserPermisions(context.ContextUser).CanCreate) {
            return {
                Allowed: false,
                Reason: `user '${context.ContextUser.Name || context.ContextUser.ID}' lacks create permission on '${entityName}' for target graph '${graphID}'`,
            };
        }
    }
    return { Allowed: true };
}

/** Strips any `Enabled`/`EnableGraphOverlay` flag from a `ContentSourceType.Configuration` layer (Finding 141). */
export function StripEnablementFromTypeConfig(
    typeConfig: StageContext['Configuration'] | undefined,
): StageContext['Configuration'] | undefined {
    if (!typeConfig || typeof typeConfig !== 'object') {
        return undefined;
    }
    const rawOverlay = typeConfig['GraphOverlay'];
    if (!rawOverlay || typeof rawOverlay !== 'object' || Array.isArray(rawOverlay)) {
        return typeConfig;
    }
    const { Enabled: _ignoredEnabled, EnableGraphOverlay: _ignoredLegacy, ...restOverlay } = rawOverlay as Record<string, unknown>;
    return {
        ...typeConfig,
        GraphOverlay: restOverlay,
    };
}

/** Computes the stable skip tag for a section with `MediaSkippedOverLimit === true` (Finding 139). */
export function MediaSkipTagForSection(section: GraphExtractionSectionInput): string {
    return section.MediaContentTag?.trim() || section.ContentHash;
}

/** Resolves the model-backed extractor for `overlayConfig` (legacy `'Deterministic'` maps to `'ManagedPrompt'`). */
export function ResolveGraphModelExtractor(
    overlayConfig: ResolvedGraphOverlayConfig,
    configuration: StageContext['Configuration'],
    sourceConfig?: StageContext['Configuration'],
    typeConfig?: StageContext['Configuration'],
): IGraphModelExtractor | null {
    const extractor = resolveSingleGraphModelExtractor(overlayConfig, configuration);
    const passes = ResolveGraphExtractionPasses(typeConfig, sourceConfig, configuration);
    return extractor && passes > 1 ? new MultiPassGraphExtractor(extractor, passes) : extractor;
}

function resolveSingleGraphModelExtractor(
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
    const resolved =
        BaseConceptSynthesizer.Resolve(effectiveKey) ??
        BaseConceptSynthesizer.Resolve(DEFAULT_GRAPH_SYNTHESIZER_KEY);
    return IsGraphModelExtractor(resolved) ? resolved : null;
}

/** Collects explicit per-target `ConceptMatchThreshold` overrides keyed by graph ID. */
export function CollectExplicitTargetThresholds(merged: ContentSourceGraphOverlayConfig): UUIDMap<number> {
    const map = new UUIDMap<number>();
    for (const t of merged.TargetGraphs ?? []) {
        if (t.GraphID?.trim() && typeof t.ConceptMatchThreshold === 'number' && Number.isFinite(t.ConceptMatchThreshold)) {
            map.Set(t.GraphID.trim(), t.ConceptMatchThreshold);
        }
    }
    return map;
}

/** Resolves Canon's vector adapter or stops cleanly with `Outcome.Fatal` when D64 embedding config is missing. */
export async function ResolveGraphVectorAdapter(
    record: WorkingRecord,
    mergedConfig: ContentSourceGraphOverlayConfig,
    store: IGraphOverlayStore | null,
    context: StageContext,
    spendKey?: string,
): Promise<ICanonVectorPipelineAdapter | null | StageOutcome> {
    const injected = ResolveInjectedCanonVectorAdapter(context.Configuration);
    if (injected) {
        return injected;
    }
    if (!ShouldRequireCanonEmbeddingConfig(store, context)) {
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
            'Graph',
            'summary',
            BuildExecutionSummary(emptyRun, mergedConfig.GraphID ?? '', partialOverlay, 0, 0),
        );
        return Outcome.Fatal(resolved.UserMessage);
    }
    return BuildProductionCanonVectorAdapter(resolved, store, context, spendKey);
}

/** Loads small lookup tables and cached section hashes for single-target extraction (never whole graph). */
export async function LoadSingleTargetItemInputs(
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
        const cachedHashes =
            !context.IsTest && store?.LoadExtractionSectionHashes && record.Identity.RecordID
                ? await store.LoadExtractionSectionHashes(record.Identity.RecordID, graphID, context.ContextUser, context.Provider)
                : (record.GetExtension<Record<string, string>>('Graph', `hashes:${graphID}:${itemID}`) ?? {});

        let legacyConcepts: ExistingGraphConceptSeed[] | undefined;
        let legacyGroundingTargets: SchemaGroundingTarget[] | undefined;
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

/** Batch-fetches stored chunk vectors for uncached, non-fatal, non-over-limit single-target sections. */
export async function FetchSingleTargetChunkVectors(
    itemID: string,
    sections: readonly GraphExtractionSectionInput[],
    cachedHashes: Readonly<Record<string, string>>,
    itemState: GraphItemState,
    vectorAdapter: ICanonVectorPipelineAdapter | null,
    record: WorkingRecord,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<Map<string, number[]> | StageOutcome> {
    if (!vectorAdapter) {
        return new Map<string, number[]>();
    }
    const uncachedVectorIDs = sections
        .filter(
            (s) =>
                !s.MediaSkippedOverLimit &&
                itemState.SkippedHashes?.get(NormalizeSkippedSectionKey(s.SectionID)) !== MediaSkipTagForSection(s) &&
                cachedHashes[SectionCacheKey(s)] !== s.ContentHash &&
                itemState.FatalHashes.get(NormalizeFatalSectionKey(s.SectionID)) !== s.ContentHash,
        )
        .map((s) => s.VectorRecordID)
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    if (uncachedVectorIDs.length === 0) {
        return new Map<string, number[]>();
    }
    try {
        return await vectorAdapter.FetchChunkVectors(uncachedVectorIDs);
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
        });
        return persisted.TransitionedToFatal ? Outcome.Fatal(persisted.FatalReason ?? message) : retryOutcome;
    }
}

export function FilterGroundingForMode(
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

export function PickBroadestGroundingMode(
    modes: readonly ResolvedGraphOverlayConfig['GroundingMode'][],
): ResolvedGraphOverlayConfig['GroundingMode'] {
    if (modes.includes('full-canon')) {
        return 'full-canon';
    }
    if (modes.includes('schema-and-queries')) {
        return 'schema-and-queries';
    }
    return 'none';
}

export function MergeEdgeTypeRules(
    ruleLists: readonly (readonly GraphExtractionEdgeTypeRule[])[],
): GraphExtractionEdgeTypeRule[] {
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
export function StripCrossGraphConceptBindings(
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

export function ComputeCombinedSectionHash(buckets: readonly MultiTargetBucketLike[], idx: number): string {
    const parts = buckets.map((b) => `${b.GraphID.toLowerCase()}:${b.Sections[idx]?.ContentHash ?? ''}`);
    return createHash('sha256').update(parts.join('|'), 'utf8').digest('hex');
}

export function SectionCacheKey(section: GraphExtractionSectionInput): string {
    return `sec-${section.Sequence}:${section.SectionID}`;
}

export function HasRemainingUncachedSection(
    sections: readonly GraphExtractionSectionInput[],
    currentIndex: number,
    cachedHashes: Readonly<Record<string, string>>,
    existingFatal?: ReadonlyMap<string, string>,
    newFatal?: ReadonlyMap<string, string>,
    existingSkipped?: ReadonlyMap<string, string>,
    newSkipped?: ReadonlyMap<string, string>,
): boolean {
    for (let i = currentIndex + 1; i < sections.length; i++) {
        const candidate = sections[i];
        const fatalKey = NormalizeFatalSectionKey(candidate.SectionID);
        if (existingFatal?.get(fatalKey) === candidate.ContentHash || newFatal?.get(fatalKey) === candidate.ContentHash) {
            continue;
        }
        const skipKey = NormalizeSkippedSectionKey(candidate.SectionID);
        const skipTag = MediaSkipTagForSection(candidate);
        if (candidate.MediaSkippedOverLimit || existingSkipped?.get(skipKey) === skipTag || newSkipped?.get(skipKey) === skipTag) {
            continue;
        }
        if (cachedHashes[SectionCacheKey(candidate)] !== candidate.ContentHash) {
            return true;
        }
    }
    return false;
}

export function HasRemainingSectionForAnyBucket(
    buckets: readonly MultiTargetBucketLike[],
    currentIdx: number,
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
        if (existingFatal.get(fatalKey) === combinedHash || newFatal.get(fatalKey) === combinedHash) {
            continue;
        }
        const skipKey = NormalizeSkippedSectionKey(baseSec.SectionID);
        const skipTag = MediaSkipTagForSection(baseSec);
        if (baseSec.MediaSkippedOverLimit || existingSkipped?.get(skipKey) === skipTag || newSkipped?.get(skipKey) === skipTag) {
            continue;
        }
        const cacheKey = SectionCacheKey(baseSec);
        if (buckets.some((b) => b.CachedHashes[cacheKey] !== b.Sections[i].ContentHash)) {
            return true;
        }
    }
    return false;
}

export function BuildMultiTargetSummary(
    targetSummaries: readonly GraphStageExecutionSummary[],
    targetConfigs: readonly ResolvedGraphOverlayConfig[],
    sharedModelCallCount: number,
    accumulatedCostUSD: number,
): GraphStageExecutionSummary {
    const primary = targetSummaries[0];
    const dropReasons: GraphStageConceptDropReasons = {
        ExtractorValidationRejected: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DropReasons.ExtractorValidationRejected ?? 0), 0),
        StageValidationRejected: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DropReasons.StageValidationRejected ?? 0), 0),
        PolicyNotWritten: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DropReasons.PolicyNotWritten ?? 0), 0),
        SameNameConflictDedup: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DropReasons.SameNameConflictDedup ?? 0), 0),
        TaxonomyOrBudgetCap: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DropReasons.TaxonomyOrBudgetCap ?? 0), 0),
        SectionOrMatcherFailed: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DropReasons.SectionOrMatcherFailed ?? 0), 0),
    };
    const conceptAccounting: GraphStageConceptAccounting = {
        RawExtractedCount: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.RawExtractedCount ?? 0), 0),
        SynthesizedCount: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.SynthesizedCount ?? s.SynthesizedResults.length), 0),
        PersistedNewCount: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.PersistedNewCount ?? s.PersistedConceptCount), 0),
        MatchedExistingCount: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.MatchedExistingCount ?? 0), 0),
        DroppedCount: targetSummaries.reduce((sum, s) => sum + (s.ConceptAccounting?.DroppedCount ?? 0), 0),
        DropReasons: dropReasons,
    };

    return {
        GraphID: primary.GraphID,
        OverlayConfig: {
            ...primary.OverlayConfig,
            TargetGraphs: targetConfigs,
        },
        SynthesizedResults: targetSummaries.flatMap((s) => s.SynthesizedResults),
        PersistedConceptCount: targetSummaries.reduce((sum, s) => sum + s.PersistedConceptCount, 0),
        PersistedEdgeCount: targetSummaries.reduce((sum, s) => sum + s.PersistedEdgeCount, 0),
        ConceptAccounting: conceptAccounting,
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

export function CombineTargetOutcomes(
    buckets: readonly MultiTargetBucketLike[],
    targetSummaries: readonly GraphStageExecutionSummary[],
    sharedModelCallCount: number,
    accumulatedCostUSD: number,
    context: StageContext,
    skippedOverLimitCount = 0,
    lastSkipReason?: string | null,
): StageOutcome {
    const outcomes = buckets.map((b) => FinalGraphOutcome(b.Run, b.Config, accumulatedCostUSD, b.GraphID, context));
    const retry = outcomes.find((o) => o.Status === 'Retry');
    if (retry) {
        return retry;
    }
    if (outcomes.every((o) => o.Status === 'Failed')) {
        return outcomes[0];
    }
    const totalSections = buckets[0]?.Sections.length ?? 0;
    const anyCached = buckets.some((b) => b.Run.CachedSectionCount > 0);
    if (skippedOverLimitCount > 0 && skippedOverLimitCount >= totalSections && sharedModelCallCount === 0 && !anyCached) {
        const skipMessage = `GraphStage skipped ${skippedOverLimitCount} over-limit media section(s)${lastSkipReason ? `: ${lastSkipReason}` : ''}`;
        context.ReportProgress(skipMessage);
        return Outcome.Skipped(skipMessage);
    }
    const totalConcepts = targetSummaries.reduce((sum, s) => sum + s.PersistedConceptCount, 0);
    const totalEdges = targetSummaries.reduce((sum, s) => sum + s.PersistedEdgeCount, 0);
    const message = `extracted into ${buckets.length} target graph(s) (${sharedModelCallCount} shared model call(s), ${totalConcepts} persisted concept(s), ${totalEdges} edge(s))`;
    context.ReportProgress(message);
    return Outcome.Complete(message);
}
