/**
 * @fileoverview Production {@link IGraphOverlayStore} implementation backed by MemberJunction
 * entity objects (`MJ: Graph Concepts`, `MJ: Graph Edges`, `MJ: Graph Concept Types`,
 * `MJ: Graph Authority Tiers`, `MJ: Graph Edge Types`) and batched `RunView` queries.
 *
 * Used automatically by {@link GraphStage} when no custom store is injected and `!context.IsTest`.
 *
 * @module @memberjunction/content-pipeline
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { CompositeKey, IMetadataProvider, LogError, LogStatus, RunInEntityTransaction, RunView, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import {
    CanonicalizeUndirectedEdgeEndpoints,
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    GraphEdgeEndpointAllows,
    GraphEngine,
    type GraphEdgeEndpointRule,
    NormalizeGraphEdgeTypeName,
    MJContentItemAttributeEntity,
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
    MJGraphEntity,
    MJGraphTypeEntity,
    RunWithCanonExtractionReadMemo,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, IndexByUUID, NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ExistingGraphConceptSeed,
    ExtractionEvidence,
    FindAuthorityTier,
    GraphAuthorityTier,
    GraphAuthorityTierDescriptor,
    GraphConceptType,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphTypeDescriptor,
    GroundingModeFromGraphTypeValue,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    TaxonomyModeFromGraphTypeValue,
} from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';
import { EvidenceEdgeAttributes } from '../graph/ModelExtractionOutputValidator.js';
import { LoadRejectedConceptIDs, LookupRejectedConceptsByNameOrSynonym } from '../graph/CanonEmbeddingConfig.js';
import { RunWithSuppressedConceptVectorSync } from '../graph/CanonVectorSyncService.js';
import {
    type ConceptReadabilityMemo,
    IsGraphReadableByAllTargetGraphReaders as CheckGraphReadableByAllTargetGraphReaders,
    IsGraphReadableByEveryContentReader as CheckGraphReadableByEveryContentReader,
    LoadConceptsReadableByItemReaders,
} from './EntityConceptReadabilityReader.js';
import {
    FilterGroundingTargetsReadableByEveryContentReader,
    type GroundingCandidateRef,
} from './EntityGroundingTargetReader.js';
import {
    AssertPipelineProposerStatus,
    RecordPipelineConceptProposal,
    RecordPipelineEdgeProposal,
    SaveProposedPipelineEdge,
} from './EntityGraphProposalBridge.js';
import type { GraphStageUpsertStatus, IGraphOverlayStore } from './GraphStage.js';
import {
    type GraphItemState,
    type GraphSourceConfigSnapshot,
    IncrementGraphItemRetry as IncrementGraphItemRetryInAttributes,
    LoadGraphItemState as LoadGraphItemStateFromAttributes,
    type PersistItemOutcomeResult,
    SaveFatalSectionHashes as SaveFatalSectionHashesToAttributes,
    SaveGraphItemComplete as SaveGraphItemCompleteToAttributes,
    SaveGraphItemFatal as SaveGraphItemFatalToAttributes,
    SaveGraphItemRetry as SaveGraphItemRetryToAttributes,
    SaveGraphItemSkipped as SaveGraphItemSkippedToAttributes,
    SaveSkippedSectionHashes as SaveSkippedSectionHashesToAttributes,
} from './GraphStageItemState.js';

/** Candidate edges checked for an existing row per read. */
const EDGE_EXISTS_BATCH_SIZE = 200; // Two IN lists of this size stay well inside statement limits

/** Concept IDs or names batched per `WhereAnyOf` read. */
const CONCEPT_LOOKUP_BATCH_SIZE = 200; // Stays well inside SQL Server and PostgreSQL parameter limits

/** The columns of `UQ_GraphEdge`: one edge of the graph. */
type GraphEdgeKey = Record<'GraphID' | 'EdgeTypeID' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID', string>;

function edgeSignature(key: GraphEdgeKey): string {
    return JSON.stringify([key.GraphID, key.EdgeTypeID, key.SourceEntityID, key.SourceRecordID, key.TargetEntityID, key.TargetRecordID].map((v) => v.trim().toLowerCase()));
}

/** Global store key where `graphInitialProvenanceCheck.ts` registers its token-expiry callback (Finding 462). */
const GLOBAL_KEY_INITIAL_PROV_EXPIRE_FN = '___MJ_EXPIRE_INITIAL_PROVENANCE_TOKEN_FN___';
/** Global store key where `graphInitialProvenanceCheck.ts` registers its first-edge-saved callback (Finding 493). */
const GLOBAL_KEY_INITIAL_PROV_MARK_SAVED_FN = '___MJ_MARK_INITIAL_PROVENANCE_FIRST_EDGE_SAVED_FN___';

function expireInitialProvenanceToken(operationToken: string | null | undefined): void {
    if (!operationToken) {
        return;
    }
    const store = GetGlobalObjectStore();
    const fn = store?.[GLOBAL_KEY_INITIAL_PROV_EXPIRE_FN];
    if (typeof fn === 'function') {
        (fn as (token: string) => void)(operationToken);
    }
}

function markInitialProvenanceFirstEdgeSaved(conceptID: string | null | undefined, user: UserInfo | undefined): void {
    if (!conceptID || !user?.ID) {
        return;
    }
    const store = GetGlobalObjectStore();
    const fn = store?.[GLOBAL_KEY_INITIAL_PROV_MARK_SAVED_FN];
    if (typeof fn === 'function') {
        (fn as (id: string, u: UserInfo) => void)(conceptID, user);
    }
}

interface RunTrackingState {
    readonly ConceptIDByName: Map<string, string>;
    readonly InitialProvenanceTokenByConceptID: UUIDMap<string>;
    RejectedEdgeCount: number;
}

function createRunTrackingState(): RunTrackingState {
    return {
        ConceptIDByName: new Map<string, string>(),
        InitialProvenanceTokenByConceptID: new UUIDMap<string>(),
        RejectedEdgeCount: 0,
    };
}

/**
 * Strongly-typed entity-backed {@link IGraphOverlayStore} for persisting and loading
 * `MJ: Graph Concepts` and `MJ: Graph Edges` during Content Pipeline `GraphStage` runs.
 */
export class EntityGraphOverlayStore implements IGraphOverlayStore {
    private conceptTypesCache: GraphConceptTypeDescriptor[] | null = null;
    private authorityTiersCache: GraphAuthorityTierDescriptor[] | null = null;
    private graphTypeByGraphIDCache = new UUIDMap<GraphTypeDescriptor | null>();
    private graphReadableByGraphIDCache = new UUIDMap<boolean>();
    private graphReadableByTargetsCache = new Map<string, boolean>();
    private allEdgeTypeRows: Array<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'IsDirected' | 'AllowStored'>> = [];
    private edgeTypeRowByID = new UUIDMap<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'IsDirected' | 'AllowStored'>>();
    private edgeTypesByNameByGraphCache = new UUIDMap<Map<string, string>>();
    private edgeTypeRulesByGraphCache = new UUIDMap<GraphExtractionEdgeTypeRule[]>();
    private edgeTypeEndpoints: GraphEdgeEndpointRule[] = [];
    private edgeTypesLoaded = false;
    /** Per-run/item tracking buckets keyed by run token so concurrent items never clobber each other (Finding 454). */
    private readonly runTrackingByToken = new Map<string, RunTrackingState>();
    private readonly activeRunTokenALS = new AsyncLocalStorage<string>();
    private readonly defaultRunState: RunTrackingState = createRunTrackingState();

    private currentRunState(): RunTrackingState {
        const token = this.activeRunTokenALS.getStore();
        if (token) {
            let state = this.runTrackingByToken.get(token);
            if (!state) {
                state = createRunTrackingState();
                this.runTrackingByToken.set(token, state);
            }
            return state;
        }
        return this.defaultRunState;
    }

    private expireTokensForState(state: RunTrackingState): void {
        const seenTokens = new Set<string>();
        for (const [, opToken] of state.InitialProvenanceTokenByConceptID) {
            if (!seenTokens.has(opToken)) {
                seenTokens.add(opToken);
                expireInitialProvenanceToken(opToken);
            }
        }
        state.InitialProvenanceTokenByConceptID.Clear();
    }

    /**
     * Executes `work` under an isolated per-run/item tracking bucket keyed by `runToken` (Finding 454).
     * Clears ONLY `runToken`'s tracking bucket and expires ONLY its initial-provenance operation
     * tokens in `finally` (Finding 462), leaving concurrent items on the same store untouched.
     */
    public async RunWithTrackingScope<T>(runToken: string, work: () => Promise<T>): Promise<T> {
        const state = createRunTrackingState();
        this.runTrackingByToken.set(runToken, state);
        try {
            return await RunWithCanonExtractionReadMemo(() => this.activeRunTokenALS.run(runToken, work));
        } finally {
            const finished = this.runTrackingByToken.get(runToken);
            if (finished) {
                this.expireTokensForState(finished);
                finished.ConceptIDByName.clear();
                finished.RejectedEdgeCount = 0;
                this.runTrackingByToken.delete(runToken);
            }
        }
    }

    /**
     * Clears ONLY the specified `runToken`'s (or active run's / standalone default) tracking state
     * and expires its initial-provenance tokens without clobbering concurrent runs (Findings 454 & 462).
     */
    public ResetRunTracking(runToken?: string): void {
        const effectiveToken = runToken ?? this.activeRunTokenALS.getStore();
        if (effectiveToken) {
            const state = this.runTrackingByToken.get(effectiveToken);
            if (state) {
                this.expireTokensForState(state);
                state.ConceptIDByName.clear();
                state.RejectedEdgeCount = 0;
                this.runTrackingByToken.delete(effectiveToken);
            }
            return;
        }
        this.expireTokensForState(this.defaultRunState);
        this.defaultRunState.ConceptIDByName.clear();
        this.defaultRunState.RejectedEdgeCount = 0;
    }

    /**
     * Checks whether `contextUser` holds per-graph `Use` (or `Approve` / Owner / Admin without
     * direct `'None'` deny) via `GraphEngine.Instance.CanUserUseGraph` with zero bypass, plus
     * `CanCreate` on `MJ: Graph Concepts` and `MJ: Graph Edges` for non-Owner callers (Finding 420 / A36).
     */
    public async CanUserWriteGraph(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, graphID, provider);
        if (!canUse) {
            return false;
        }
        if (contextUser.Type?.trim().toLowerCase() !== 'owner') {
            for (const entityName of ['MJ: Graph Concepts', 'MJ: Graph Edges']) {
                const entityInfo = provider.EntityByName?.(entityName);
                if (
                    entityInfo &&
                    typeof entityInfo.GetUserPermisions === 'function' &&
                    !entityInfo.GetUserPermisions(contextUser).CanCreate
                ) {
                    return false;
                }
            }
        }
        return true;
    }

    private async assertUserCanUseGraph(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        const canUse = await this.CanUserWriteGraph(graphID, contextUser, provider);
        if (!canUse) {
            throw new Error('You do not have permission to write concepts or edges to this graph.');
        }
    }

    /**
     * Synthesized edges this store refused to write because they break the edge-type contract: an
     * edge type with no `MJ: Graph Edge Types` row, an endpoint entity not in metadata, or an endpoint
     * entity the type's `MJ: Graph Edge Type Endpoints` rows do not allow. Each refusal is also logged.
     */
    public get RejectedEdgeCount(): number {
        return this.currentRunState().RejectedEdgeCount;
    }

    /**
     * Hydrates ONLY the given concept IDs in `graphID` (batched `WhereAnyOf('ID', ids)`).
     * Never scans the full graph. Throws on a failed read (finding 109).
     */
    public async LoadConceptsByIDs(
        graphID: string,
        conceptIDs: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]> {
        const uniqueIDs = [...new UUIDSet(conceptIDs)];
        if (uniqueIDs.length === 0) {
            return [];
        }
        return this.loadConceptSeedsByField(graphID, 'ID', uniqueIDs, contextUser, provider, 'LoadConceptsByIDs');
    }

    /**
     * Looks up existing concepts in `graphID` matching ONLY the given concept names case-insensitively
     * on BOTH SQL Server (`LOWER([Name]) IN (...)`) and PostgreSQL (`LOWER("Name") IN (...)`).
     * Never scans the full graph. Throws on a failed read (finding 109, D68).
     */
    public async LookupConceptsByNames(
        graphID: string,
        names: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]> {
        const lowerNames = [...new Set(names.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0))];
        if (lowerNames.length === 0) {
            return [];
        }
        return this.loadConceptSeedsByField(graphID, 'Name', lowerNames, contextUser, provider, 'LookupConceptsByNames');
    }

    /**
     * Targeted batched lookup of `Status = 'Rejected'` concepts in `graphID` whose `Name` OR any
     * entry in `Synonyms` matches any entry in `candidateTerms` (candidate names and synonyms)
     * case-insensitively (D68, Finding 171). Never scans the full graph. Throws on failed DB read.
     */
    public async LookupRejectedConceptsByNameOrSynonym(
        graphID: string,
        candidateTerms: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]> {
        const matches = await LookupRejectedConceptsByNameOrSynonym(graphID, candidateTerms, provider, contextUser);
        return matches.map((m) => ({
            ConceptID: m.ConceptID,
            Name: m.Name,
            ConceptType: 'Term',
            Synonyms: [...m.Synonyms],
            Status: m.Status,
        }));
    }

    private async loadConceptSeedsByField(
        graphID: string,
        field: 'ID' | 'Name',
        values: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        callerName: string,
    ): Promise<ExistingGraphConceptSeed[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const tiers = await this.LoadAuthorityTiers(contextUser, provider);
        const tierNameByID = new Map<string, GraphAuthorityTier>(tiers.map((t) => [t.ID.toLowerCase(), t.Name]));
        const seeds: ExistingGraphConceptSeed[] = [];
        const seen = new UUIDSet();
        const isPostgres = (provider as { PlatformKey?: string }).PlatformKey === 'postgresql';

        for (let i = 0; i < values.length; i += CONCEPT_LOOKUP_BATCH_SIZE) {
            const batch = values.slice(i, i + CONCEPT_LOOKUP_BATCH_SIZE);
            const fieldPredicate =
                field === 'Name'
                    ? `${isPostgres ? 'LOWER("Name")' : 'LOWER([Name])'} IN (${batch.map((v) => `'${EscapeSQLString(v)}'`).join(', ')})`
                    : WhereAnyOf(field, batch);
            const result = await rv.RunView<MJGraphConceptEntity>(
                {
                    EntityName: 'MJ: Graph Concepts',
                    Fields: ['ID', 'Name', 'ConceptType', 'ConceptTypeID', 'Synonyms', 'AuthorityTier', 'AuthorityTierID', 'Status', 'Description', 'Specification'],
                    ExtraFilter: `${WhereEqual({ GraphID: graphID })} AND (${fieldPredicate})`,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!result.Success) {
                const message = `EntityGraphOverlayStore.${callerName} failed for GraphID '${graphID}': ${result.ErrorMessage}`;
                LogError(message);
                throw new Error(message);
            }
            for (const row of result.Results ?? []) {
                if (seen.Has(row.ID)) {
                    continue;
                }
                seen.Add(row.ID);
                const parsedSynonyms = row.Synonyms ? (SafeJSONParse<string[]>(row.Synonyms) ?? []) : [];
                const tierName = (row.AuthorityTierID ? tierNameByID.get(row.AuthorityTierID.toLowerCase()) : undefined) ?? row.AuthorityTier ?? undefined;
                seeds.push({
                    ConceptID: row.ID,
                    Name: row.Name,
                    ConceptType: (row.ConceptType ?? 'Term') as GraphConceptType,
                    ConceptTypeID: row.ConceptTypeID,
                    Synonyms: Array.isArray(parsedSynonyms) ? parsedSynonyms : [],
                    Description: row.Description,
                    Specification: row.Specification,
                    AuthorityTier: tierName,
                    AuthorityTierID: row.AuthorityTierID,
                    Status: row.Status,
                });
            }
        }
        return seeds;
    }

    /**
     * Of `concepts`, the ones every reader of `contentItemID` may already read (finding 82), with their
     * `Description` and `Specification`. Throws when a read fails (finding 109). Caches the graph-level
     * readability answer per `graphID` across items within a run (finding 120).
     */
    public async FilterConceptsReadableByItemReaders(
        graphID: string,
        isCanonGraph: boolean,
        contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        memo?: ConceptReadabilityMemo,
    ): Promise<ExistingGraphConceptSeed[]> {
        const effectiveMemo: ConceptReadabilityMemo = memo ?? {};
        if (effectiveMemo.GraphReadableByEveryContentReader === undefined && this.graphReadableByGraphIDCache.Has(graphID)) {
            effectiveMemo.GraphReadableByEveryContentReader = this.graphReadableByGraphIDCache.Get(graphID);
        }
        const result = await LoadConceptsReadableByItemReaders(
            graphID,
            isCanonGraph,
            contentItemID,
            concepts,
            contextUser,
            provider,
            effectiveMemo,
        );
        if (effectiveMemo.GraphReadableByEveryContentReader !== undefined && !this.graphReadableByGraphIDCache.Has(graphID)) {
            this.graphReadableByGraphIDCache.Set(graphID, effectiveMemo.GraphReadableByEveryContentReader);
        }
        return result;
    }

    /**
     * Cached check of whether every reader of `MJ: Content Items` may read `graphID` (findings 82, 120, D60).
     */
    public async IsGraphReadableByEveryContentReader(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        if (this.graphReadableByGraphIDCache.Has(graphID)) {
            return this.graphReadableByGraphIDCache.Get(graphID) ?? false;
        }
        const readable = await CheckGraphReadableByEveryContentReader(graphID, contextUser, provider);
        this.graphReadableByGraphIDCache.Set(graphID, readable);
        return readable;
    }

    /**
     * Cached check of whether every content reader AND every reader of any graph in `targetGraphIDs`
     * may read `sourceGraphID` with zero deny override (Finding 124, D60). Throws on failed DB read.
     */
    public async IsGraphReadableByAllTargetGraphReaders(
        sourceGraphID: string,
        targetGraphIDs: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const normalizedTargets = [...new UUIDSet(targetGraphIDs)].map((id) => NormalizeUUID(id)).sort();
        const cacheKey = `${NormalizeUUID(sourceGraphID)}::${normalizedTargets.join(',')}`;
        const cached = this.graphReadableByTargetsCache.get(cacheKey);
        if (cached !== undefined) {
            return cached;
        }
        const readable = await CheckGraphReadableByAllTargetGraphReaders(
            sourceGraphID,
            targetGraphIDs,
            contextUser,
            provider,
        );
        this.graphReadableByTargetsCache.set(cacheKey, readable);
        return readable;
    }

    /**
     * The `MJ: Graph Types` row of the graph, with its overlay defaults. Returns `null` when the graph
     * or its type does not exist; throws on a failed database read (finding 117). Cached per `graphID`
     * for the lifetime of this store instance (finding 120).
     */
    public async LoadGraphType(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphTypeDescriptor | null> {
        if (this.graphTypeByGraphIDCache.Has(graphID)) {
            return this.graphTypeByGraphIDCache.Get(graphID) ?? null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const graphResult = await rv.RunView<MJGraphEntity>(
            { EntityName: 'MJ: Graphs', Fields: ['ID', 'GraphTypeID'], ExtraFilter: WhereEqual({ ID: graphID }), ResultType: 'simple', MaxRows: 1 },
            contextUser,
        );
        if (!graphResult.Success) {
            const message = `EntityGraphOverlayStore.LoadGraphType: reading graph '${graphID}' failed: ${graphResult.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        const graphTypeID = graphResult.Results?.[0]?.GraphTypeID;
        if (!graphTypeID) {
            this.graphTypeByGraphIDCache.Set(graphID, null);
            return null;
        }
        const typeResult = await rv.RunView<MJGraphTypeEntity>(
            { EntityName: 'MJ: Graph Types', ExtraFilter: WhereEqual({ ID: graphTypeID }), ResultType: 'simple', MaxRows: 1 },
            contextUser,
        );
        if (!typeResult.Success) {
            const message = `EntityGraphOverlayStore.LoadGraphType: reading graph type '${graphTypeID}' failed: ${typeResult.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        const row = typeResult.Results?.[0];
        if (!row) {
            this.graphTypeByGraphIDCache.Set(graphID, null);
            return null;
        }
        const descriptor: GraphTypeDescriptor = {
            ID: row.ID,
            Name: row.Name,
            Description: row.Description,
            IsCanon: row.IsCanon,
            Rank: row.Rank,
            IconClass: row.IconClass,
            DefaultAuthorityTierID: row.DefaultAuthorityTierID,
            DefaultConceptTaxonomyMode: TaxonomyModeFromGraphTypeValue(row.DefaultConceptTaxonomyMode),
            DefaultGroundingMode: GroundingModeFromGraphTypeValue(row.DefaultGroundingMode),
        };
        this.graphTypeByGraphIDCache.Set(graphID, descriptor);
        return descriptor;
    }

    public async LoadConceptTypes(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphConceptTypeDescriptor[]> {
        if (this.conceptTypesCache) {
            return this.conceptTypesCache;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJGraphConceptTypeEntity>(
            {
                EntityName: 'MJ: Graph Concept Types',
                ExtraFilter: WhereEqual({ Status: 'Active' }),
                OrderBy: 'Rank ASC, Name ASC',
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!result.Success) {
            const message = `EntityGraphOverlayStore.LoadConceptTypes failed: ${result.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        this.conceptTypesCache = (result.Results ?? []).map((row) => ({
            ID: row.ID,
            Name: row.Name as GraphConceptType,
            Description: row.Description,
            Rank: row.Rank,
            IconClass: row.IconClass,
        }));
        return this.conceptTypesCache;
    }

    public async LoadAuthorityTiers(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphAuthorityTierDescriptor[]> {
        if (this.authorityTiersCache) {
            return this.authorityTiersCache;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJGraphAuthorityTierEntity>(
            {
                EntityName: 'MJ: Graph Authority Tiers',
                ExtraFilter: WhereEqual({ Status: 'Active' }),
                OrderBy: 'Rank DESC, Name ASC',
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!result.Success) {
            const message = `EntityGraphOverlayStore.LoadAuthorityTiers failed: ${result.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        this.authorityTiersCache = (result.Results ?? []).map((row) => ({
            ID: row.ID,
            Name: row.Name as GraphAuthorityTier,
            Description: row.Description,
            Rank: row.Rank,
            IconClass: row.IconClass,
        }));
        return this.authorityTiersCache;
    }

    /**
     * Filters ONLY vector-returned grounding candidate IDs to those every reader of content may see
     * (finding 105, Slice 6.1). Never loads the full catalog. Throws {@link GroundingTargetReadError}
     * on a failed read.
     */
    public FilterGroundingTargetsReadableByEveryContentReader(
        candidates: readonly GroundingCandidateRef[],
        groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SchemaGroundingTarget[]> {
        return FilterGroundingTargetsReadableByEveryContentReader(candidates, groundingMode, contextUser, provider);
    }

    /**
     * Writes a new `Proposed` concept, or returns the ID of the existing one the model bound to.
     *
     * Model output never changes an existing row (finding 84): whatever its status or origin, its name,
     * type, tier, text, synonyms and parent stay as they are, and no other concept row is written for it
     * (finding 108); edges are attached to it separately. The existing row must be in `graphID`; one that
     * is not, or that cannot be loaded, fails closed. A new concept's parent is `parentConceptID`, which
     * the caller resolved from the concepts offered for the section or written for the same answer
     * (finding 104); a parent name alone is never looked up.
     */
    public async UpsertConcept(
        graphID: string,
        concept: SynthesizedGraphConcept,
        status: GraphStageUpsertStatus,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        parentConceptID?: string | null,
    ): Promise<string> {
        const entity = await provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', contextUser);

        if (concept.ExistingConceptID) {
            const loaded = await entity.InnerLoad(CompositeKey.FromID(concept.ExistingConceptID)); // first-pk-ok: single PK ID
            if (!loaded) {
                throw new Error(
                    `Could not load existing MJ: Graph Concepts record '${concept.ExistingConceptID}' in graph '${graphID}'.`,
                );
            }
            if (!UUIDsEqual(entity.GraphID, graphID)) {
                throw new Error(
                    `Existing MJ: Graph Concepts record '${concept.ExistingConceptID}' belongs to graph '${entity.GraphID}', not '${graphID}'; refusing to bind to it.`,
                );
            }
            if (this.activeRunTokenALS.getStore()) {
                this.currentRunState().ConceptIDByName.set(`${graphID.toLowerCase()}::${entity.Name.trim().toLowerCase()}`, entity.ID);
            }
            return entity.ID;
        }

        AssertPipelineProposerStatus(status, 'EntityGraphOverlayStore.UpsertConcept');
        await this.assertUserCanUseGraph(graphID, contextUser, provider);

        entity.NewRecord();
        entity.GraphID = graphID;
        entity.Status = 'Proposed';
        // Synthesized from document chunks: the provenance access policy keeps it behind its
        // sources even after they are retracted (an authored concept stays 'Declared').
        entity.Origin = 'Inferred';

        const conceptTypeID = await this.resolveConceptTypeID(concept, contextUser, provider);
        if (!conceptTypeID) {
            throw new Error(`Could not resolve ConceptTypeID for concept '${concept.Name}' (type '${concept.ConceptType}')`);
        }
        const authorityTierID = await this.resolveAuthorityTierID(concept, contextUser, provider);

        entity.Name = concept.Name;
        entity.ConceptTypeID = conceptTypeID;
        entity.AuthorityTierID = authorityTierID;
        entity.Description = concept.Description;
        entity.Specification = concept.Specification;
        entity.Synonyms = concept.Synonyms.length > 0 ? JSON.stringify(concept.Synonyms) : null;

        if (parentConceptID) {
            entity.ParentID = parentConceptID;
        }

        const initialCitationTargets = collectInitialCitationTargets(concept);
        if (initialCitationTargets.length > 0) {
            await this.ensureEdgeTypesLoaded(graphID, contextUser, provider);
        }

        // Finding 142: suppress MJGraphConceptEntityServer's post-save vector sync hook during
        // pipeline persistence so ONLY GraphStageSectionPersister syncs the concept once.
        // Findings 414, 418, 420 & Frozen Test #8: create the brand-new Inferred+Proposed concept,
        // its initial SourcedFrom edge(s), its proposal ledger row(s), and review request(s) inside
        // ONE transaction and ONE GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION frame carrying a fresh
        // server operationToken. If any SourcedFrom save fails, the tx rolls back cleanly so no
        // sourceless concept is left behind.
        const operationToken = randomUUID();
        let initialSourcedFromWritten = 0;
        let txCommitted = false;
        try {
            await RunInEntityTransaction(toTransactableProvider(provider), async () => {
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                        userId: contextUser.ID,
                        operationToken,
                    },
                    async () => {
                        const saved = await RunWithSuppressedConceptVectorSync(() => entity.Save());
                        if (!saved) {
                            throw new Error(
                                `Failed to save MJ: Graph Concepts '${concept.Name}': ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }

                        for (const target of initialCitationTargets) {
                            const sourcedEdge: SynthesizedGraphEdge = {
                                EdgeTypeName: 'SourcedFrom',
                                SourceEntityName: 'MJ: Graph Concepts',
                                SourceRecordID: entity.ID,
                                TargetEntityName: target.TargetEntityName,
                                TargetRecordID: target.TargetRecordID,
                                Weight: 1.0,
                                Confidence: concept.Confidence,
                                Origin: 'Inferred',
                                Description: target.Excerpt || `Initial provenance for concept '${entity.ID}'.`,
                                ...(target.Evidence ? { Attributes: EvidenceEdgeAttributes(target.Evidence) } : {}),
                            };
                            const contract = this.checkEdgeContract(graphID, sourcedEdge, provider);
                            if (typeof contract === 'string') {
                                this.rejectEdge(sourcedEdge, contract);
                                continue;
                            }
                            const edgeEntity = await provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', contextUser);
                            edgeEntity.NewRecord();
                            edgeEntity.GraphID = graphID;
                            edgeEntity.EdgeTypeID = contract.EdgeTypeID;
                            edgeEntity.SourceEntityID = contract.SourceEntityID;
                            edgeEntity.SourceRecordID = entity.ID;
                            edgeEntity.TargetEntityID = contract.TargetEntityID;
                            edgeEntity.TargetRecordID = target.TargetRecordID;
                            edgeEntity.Weight = sourcedEdge.Weight;
                            edgeEntity.Confidence = sourcedEdge.Confidence;
                            edgeEntity.Origin = 'Inferred';
                            edgeEntity.Status = 'Proposed';
                            edgeEntity.Description = sourcedEdge.Description;
                            edgeEntity.Attributes = sourcedEdge.Attributes ? JSON.stringify(sourcedEdge.Attributes) : null;

                            if (!(await edgeEntity.Save())) {
                                const message = `EntityGraphOverlayStore.UpsertConcept failed to save initial SourcedFrom edge: ${edgeEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                                LogError(message);
                                throw new Error(message);
                            }
                            // Finding 493: mark first SourcedFrom edge persisted ONLY after Save() returns true.
                            markInitialProvenanceFirstEdgeSaved(entity.ID, contextUser);
                            await RecordPipelineEdgeProposal(graphID, entity.ID, sourcedEdge, edgeEntity, contextUser, provider);
                            initialSourcedFromWritten++;
                        }

                        await RecordPipelineConceptProposal(graphID, concept, entity, contextUser, provider);
                    },
                );
            });
            txCommitted = true;
        } finally {
            // Findings 462 & 493: expire operationToken immediately once initial SourcedFrom edges are
            // written, on rollback, OR whenever called outside RunWithTrackingScope so direct callers
            // never leak tokens into shared mutable state across concurrent runs.
            const hasTrackingScope = Boolean(this.activeRunTokenALS.getStore());
            if (!txCommitted || initialSourcedFromWritten > 0 || !hasTrackingScope) {
                expireInitialProvenanceToken(operationToken);
            }
        }

        if (this.activeRunTokenALS.getStore()) {
            const runState = this.currentRunState();
            if (initialSourcedFromWritten === 0) {
                runState.InitialProvenanceTokenByConceptID.Set(entity.ID, operationToken);
            }
            runState.ConceptIDByName.set(`${graphID.toLowerCase()}::${entity.Name.trim().toLowerCase()}`, entity.ID);
        }
        return entity.ID;
    }

    public async UpsertEdges(
        graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: GraphStageUpsertStatus,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number> {
        AssertPipelineProposerStatus(status, 'EntityGraphOverlayStore.UpsertEdges');
        await this.assertUserCanUseGraph(graphID, contextUser, provider);
        await this.ensureEdgeTypesLoaded(graphID, contextUser, provider);
        const candidates: Array<{ Edge: SynthesizedGraphEdge; Key: GraphEdgeKey }> = [];
        for (const edge of edges) {
            const contract = this.checkEdgeContract(graphID, edge, provider);
            if (typeof contract === 'string') {
                this.rejectEdge(edge, contract);
                continue;
            }
            const sourceRecordID = this.resolveEndpointRecordID(graphID, edge.SourceRecordID);
            const targetRecordID = this.resolveEndpointRecordID(graphID, edge.TargetRecordID);
            if (!sourceRecordID || !targetRecordID) {
                continue;
            }
            if (UUIDsEqual(contract.SourceEntityID, contract.TargetEntityID) && sourceRecordID.trim().toLowerCase() === targetRecordID.trim().toLowerCase()) {
                this.rejectEdge(edge, 'self-loop edges (identical source and target) are not allowed');
                continue;
            }
            // Canonicalize undirected edges (IsDirected === false) via the shared helper (Finding 571)
            // so reversed duplicates (A<->B vs B<->A) match MJGraphEdgeEntityServer.Save() and deduplicate cleanly.
            const edgeTypeRow = this.edgeTypeRowByID.Get(contract.EdgeTypeID);
            const endpoints =
                edgeTypeRow?.IsDirected === false
                    ? CanonicalizeUndirectedEdgeEndpoints(
                          contract.SourceEntityID,
                          sourceRecordID,
                          contract.TargetEntityID,
                          targetRecordID,
                      )
                    : {
                          SourceEntityID: contract.SourceEntityID,
                          SourceRecordID: sourceRecordID,
                          TargetEntityID: contract.TargetEntityID,
                          TargetRecordID: targetRecordID,
                      };
            const key: GraphEdgeKey = {
                GraphID: graphID,
                EdgeTypeID: contract.EdgeTypeID,
                SourceEntityID: endpoints.SourceEntityID,
                SourceRecordID: endpoints.SourceRecordID,
                TargetEntityID: endpoints.TargetEntityID,
                TargetRecordID: endpoints.TargetRecordID,
            };
            candidates.push({ Edge: edge, Key: key });
        }

        // Finding 420 (A36): write ALL SourcedFrom provenance edges FIRST before any
        // concept-to-concept or concept-to-entity edges so newly created concepts are readable by
        // provenance checks before any dependent edge references them.
        const sourcedFromCandidates = candidates.filter(
            (c) => NormalizeGraphEdgeTypeName(c.Edge.EdgeTypeName) === 'sourcedfrom',
        );
        const otherCandidates = candidates.filter(
            (c) => NormalizeGraphEdgeTypeName(c.Edge.EdgeTypeName) !== 'sourcedfrom',
        );
        const orderedCandidates = [...sourcedFromCandidates, ...otherCandidates];

        // Finding 114 & 118: one read for every candidate edge; a failed read or save throws so
        // the caller never saves the section hash on partial/unwritten edges.
        const existing = await this.loadExistingEdgeSignatures(graphID, orderedCandidates.map((c) => c.Key), contextUser, provider);
        let savedCount = 0;
        for (const { Edge: edge, Key: edgeKey } of orderedCandidates) {
            const signature = edgeSignature(edgeKey);
            if (existing.has(signature)) {
                continue; // finding 92: a re-extracted section never duplicates an edge already in the graph
            }
            existing.add(signature);

            const edgeEntity = await provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', contextUser);
            edgeEntity.NewRecord();
            edgeEntity.GraphID = graphID;
            edgeEntity.EdgeTypeID = edgeKey.EdgeTypeID;
            edgeEntity.SourceEntityID = edgeKey.SourceEntityID;
            edgeEntity.SourceRecordID = edgeKey.SourceRecordID;
            edgeEntity.TargetEntityID = edgeKey.TargetEntityID;
            edgeEntity.TargetRecordID = edgeKey.TargetRecordID;
            edgeEntity.Weight = edge.Weight;
            edgeEntity.Confidence = edge.Confidence;
            edgeEntity.Origin = edge.Origin ?? 'Inferred';
            edgeEntity.Status = 'Proposed';
            edgeEntity.Description = edge.Description;
            edgeEntity.Attributes = edge.Attributes ? JSON.stringify(edge.Attributes) : null;

            await RunInEntityTransaction(toTransactableProvider(provider), async () => {
                const isSourcedFrom = NormalizeGraphEdgeTypeName(edge.EdgeTypeName) === 'sourcedfrom';
                // Finding 453 & 493: retain the concept's operationToken across all SourcedFrom edges
                // inside RunWithTrackingScope (multi-chunk ingestion) and mark first edge saved ONLY
                // after Save() returns true inside the matching authority frame.
                const initialToken =
                    isSourcedFrom && this.activeRunTokenALS.getStore()
                        ? (this.currentRunState().InitialProvenanceTokenByConceptID.Get(edgeKey.SourceRecordID) ?? null)
                        : null;
                const saveAndMark = async (): Promise<boolean> => {
                    const saved = await SaveProposedPipelineEdge(edgeEntity, initialToken, contextUser);
                    if (saved && initialToken) {
                        markInitialProvenanceFirstEdgeSaved(edgeKey.SourceRecordID, contextUser);
                    }
                    return saved;
                };
                const savedEdge = initialToken
                    ? await ServerOperationScopeManager.Instance.RunWithAuthority(
                          {
                              operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                              source: 'ServerEngine',
                              allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                              userId: contextUser.ID,
                              operationToken: initialToken,
                          },
                          saveAndMark,
                      )
                    : await saveAndMark();
                if (!savedEdge) {
                    const message = `EntityGraphOverlayStore.UpsertEdges failed to save '${edge.EdgeTypeName}' edge: ${edgeEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                    LogError(message);
                    throw new Error(message);
                }
                await RecordPipelineEdgeProposal(graphID, conceptID, edge, edgeEntity, contextUser, provider);
            });
            savedCount++;
        }

        return savedCount;
    }

    /**
     * Signatures of the edges among `keys` the graph already has (the columns of `UQ_GraphEdge`), read in
     * one query per batch of endpoints. Throws on a failed read (finding 118) so the section is retried
     * rather than marked done without writing its edges.
     */
    private async loadExistingEdgeSignatures(
        graphID: string,
        keys: readonly GraphEdgeKey[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Set<string>> {
        const signatures = new Set<string>();
        const rv = RunView.FromMetadataProvider(provider);
        for (let i = 0; i < keys.length; i += EDGE_EXISTS_BATCH_SIZE) {
            const batch = keys.slice(i, i + EDGE_EXISTS_BATCH_SIZE);
            const res = await rv.RunView<GraphEdgeKey>(
                {
                    EntityName: 'MJ: Graph Edges',
                    Fields: ['GraphID', 'EdgeTypeID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
                    ExtraFilter: `${WhereEqual({ GraphID: graphID })} AND (${WhereAnyOf('SourceRecordID', batch.map((k) => k.SourceRecordID))}) AND (${WhereAnyOf('TargetRecordID', batch.map((k) => k.TargetRecordID))})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                contextUser,
            );
            if (!res.Success) {
                const message = `EntityGraphOverlayStore: could not check for existing edges, not writing them: ${res.ErrorMessage}`;
                LogError(message);
                throw new Error(message);
            }
            for (const row of res.Results ?? []) {
                signatures.add(edgeSignature(row));
            }
        }
        return signatures;
    }

    /**
     * Checks a synthesized edge against the edge-type contract before anything is written (Canon Rule 2):
     * its type must resolve to an `MJ: Graph Edge Types` row, both endpoint entities must exist, and each
     * endpoint entity must be allowed by the type's `MJ: Graph Edge Type Endpoints` rows. Returns the
     * resolved IDs, or the reason the edge breaks the contract. `MJGraphEdgeEntityServer` checks the same
     * rows on save; checking here keeps a malformed proposal out of the review queue and out of the log
     * of failed saves.
     */
    private checkEdgeContract(
        graphID: string,
        edge: SynthesizedGraphEdge,
        provider: IMetadataProvider,
    ): { EdgeTypeID: string; SourceEntityID: string; TargetEntityID: string } | string {
        const edgeTypeID = this.resolveEdgeTypeID(graphID, edge.EdgeTypeName);
        if (!edgeTypeID) {
            return `edge type '${edge.EdgeTypeName}' has no MJ: Graph Edge Types row`;
        }
        const edgeTypeRow = this.edgeTypeRowByID.Get(edgeTypeID);
        if (edgeTypeRow?.AllowStored === false) {
            return `edge type '${edge.EdgeTypeName}' is provider-only (AllowStored = false) and cannot be persisted`;
        }
        const sourceEntity = provider.EntityByName(edge.SourceEntityName);
        const targetEntity = provider.EntityByName(edge.TargetEntityName);
        if (!sourceEntity || !targetEntity) {
            return `endpoint entity '${!sourceEntity ? edge.SourceEntityName : edge.TargetEntityName}' is not in metadata`;
        }
        if (!GraphEdgeEndpointAllows(this.edgeTypeEndpoints, edgeTypeID, 'Source', sourceEntity.ID)) {
            return `'${edge.SourceEntityName}' is not an allowed Source for '${edge.EdgeTypeName}'`;
        }
        if (!GraphEdgeEndpointAllows(this.edgeTypeEndpoints, edgeTypeID, 'Target', targetEntity.ID)) {
            return `'${edge.TargetEntityName}' is not an allowed Target for '${edge.EdgeTypeName}'`;
        }
        return { EdgeTypeID: edgeTypeID, SourceEntityID: sourceEntity.ID, TargetEntityID: targetEntity.ID };
    }

    /** Counts and logs an edge refused by {@link checkEdgeContract}; nothing is written for it. */
    private rejectEdge(edge: SynthesizedGraphEdge, reason: string): void {
        this.currentRunState().RejectedEdgeCount++;
        LogStatus(
            `EntityGraphOverlayStore: not writing '${edge.EdgeTypeName}' edge ` +
                `${edge.SourceEntityName} '${edge.SourceRecordID}' -> ${edge.TargetEntityName} '${edge.TargetRecordID}': ${reason}.`,
        );
    }

    private async resolveConceptTypeID(
        concept: SynthesizedGraphConcept,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (concept.ConceptTypeID) {
            return concept.ConceptTypeID;
        }
        const types = await this.LoadConceptTypes(contextUser, provider);
        const lower = concept.ConceptType.trim().toLowerCase();
        const matched = types.find((t) => t.Name.trim().toLowerCase() === lower);
        if (matched) {
            return matched.ID;
        }
        return types.find((t) => t.Name.trim().toLowerCase() === 'term')?.ID ?? types[0]?.ID ?? null;
    }

    private async resolveAuthorityTierID(
        concept: SynthesizedGraphConcept,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (concept.AuthorityTierID) {
            return concept.AuthorityTierID;
        }
        if (!concept.AuthorityTier) {
            return null; // unranked
        }
        const tiers = await this.LoadAuthorityTiers(contextUser, provider);
        return FindAuthorityTier(concept.AuthorityTier, tiers)?.ID ?? null;
    }

    /** Load `MJ: Graph Edge Types` and `MJ: Graph Edge Type Endpoints` rules for validation and prompt hints. Cached per `graphID` (finding 120). */
    public async LoadEdgeTypeRules(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphExtractionEdgeTypeRule[]> {
        await this.ensureEdgeTypesLoaded(graphID, contextUser, provider);
        const cached = this.edgeTypeRulesByGraphCache.Get(graphID);
        if (cached) {
            return cached;
        }
        const rules: GraphExtractionEdgeTypeRule[] = [];
        for (const row of this.allEdgeTypeRows) {
            if (row.AllowStored === false) {
                continue; // provider-only / retired edge types cannot be persisted in MJ: Graph Edges
            }
            if (row.GraphID && !UUIDsEqual(row.GraphID, graphID)) {
                continue;
            }
            const allowedSources = this.collectAllowedEndpointNames(row.ID, 'Source', provider);
            const allowedTargets = this.collectAllowedEndpointNames(row.ID, 'Target', provider);
            rules.push({
                EdgeTypeName: row.Name,
                IsDirected: row.IsDirected !== false,
                AllowedSources: allowedSources,
                AllowedTargets: allowedTargets,
            });
        }
        this.edgeTypeRulesByGraphCache.Set(graphID, rules);
        return rules;
    }

    /** Loads `GraphStage`'s isolated per-item state from `MJ: Content Item Attributes` (finding 116). */
    public LoadGraphItemState(
        contentItemID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphItemState> {
        return LoadGraphItemStateFromAttributes(contentItemID, provider, contextUser);
    }

    /** Marks `GraphOverlay:State = 'Complete'`, snapshots source config, and clears Graph retry attributes (findings 116, 127). */
    public SaveGraphItemComplete(
        contentItemID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        sourceSnapshot?: GraphSourceConfigSnapshot | null,
    ): Promise<void> {
        return SaveGraphItemCompleteToAttributes(contentItemID, provider, contextUser, sourceSnapshot);
    }

    /** Marks `GraphOverlay:State = 'Retry'` with exponential backoff and `RetryNotBefore` in `MJ: Content Item Attributes` (findings 116, 144). */
    public SaveGraphItemRetry(contentItemID: string, nextRetryCount: number, contextUser: UserInfo, provider: IMetadataProvider): Promise<number> {
        return SaveGraphItemRetryToAttributes(contentItemID, nextRetryCount, provider, contextUser);
    }

    /** Reads and increments `GraphOverlay:RetryCount` directly in storage, marking `Fatal` past `maxRetries` (Finding 192). */
    public IncrementGraphItemRetry(
        contentItemID: string, maxRetries: number, detail: string, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null,
    ): Promise<PersistItemOutcomeResult> {
        return IncrementGraphItemRetryInAttributes(contentItemID, maxRetries, detail, provider, contextUser, sourceSnapshot);
    }

    /** Marks `GraphOverlay:State = 'Fatal'`, persists `GraphOverlay:FatalReason` + source config snapshot, and clears Graph retry attributes (findings 116, 154). */
    public SaveGraphItemFatal(
        contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider, reason?: string | null, sourceSnapshot?: GraphSourceConfigSnapshot | null,
    ): Promise<void> {
        return SaveGraphItemFatalToAttributes(contentItemID, provider, contextUser, reason, sourceSnapshot);
    }

    /** Marks `GraphOverlay:State = 'Skipped'` with `GraphOverlay:SkipReason` and source config snapshot (findings 139, 147, 155). */
    public SaveGraphItemSkipped(
        contentItemID: string, reason: string | null | undefined, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null,
    ): Promise<void> {
        return SaveGraphItemSkippedToAttributes(contentItemID, reason, provider, contextUser, sourceSnapshot);
    }

    /** Persists `GraphFatal:<sectionKey> = <hash>` attributes so fatal sections are skipped on future runs (finding 116). */
    public SaveFatalSectionHashes(
        contentItemID: string,
        fatalHashes: ReadonlyMap<string, string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        return SaveFatalSectionHashesToAttributes(contentItemID, fatalHashes, provider, contextUser);
    }

    /** Persists `GraphSkipped:<sectionKey> = <tag>` attributes so permanently skipped sections are not retried (findings 137, 139). */
    public SaveSkippedSectionHashes(
        contentItemID: string,
        skippedHashes: ReadonlyMap<string, string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        return SaveSkippedSectionHashesToAttributes(contentItemID, skippedHashes, provider, contextUser);
    }

    /**
     * Reads previously processed section content hashes for `(contentItemID, graphID)` from
     * `MJ: Content Item Attributes` without requiring any schema changes.
     */
    public async LoadExtractionSectionHashes(
        contentItemID: string,
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Record<string, string>> {
        if (!contentItemID || !graphID) {
            return {};
        }
        const attrName = buildGraphHashAttributeName(graphID);
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJContentItemAttributeEntity>(
            {
                EntityName: 'MJ: Content Item Attributes',
                ExtraFilter: WhereEqual({ ContentItemID: contentItemID, Name: attrName }),
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            // Finding 109: an empty map here would pay to extract every section again, so the item is retried.
            const message = `EntityGraphOverlayStore.LoadExtractionSectionHashes failed for ContentItem '${contentItemID}': ${res.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        if (!Array.isArray(res.Results) || res.Results.length === 0) {
            return {};
        }
        const rawValue = res.Results[0]?.Value;
        const parsed = rawValue ? SafeJSONParse<Record<string, string | number | boolean | null>>(rawValue) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            LogError(`EntityGraphOverlayStore.LoadExtractionSectionHashes: the stored hashes of ContentItem '${contentItemID}' are not a JSON object; extracting every section again.`);
            return {};
        }
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v.trim().length > 0) {
                clean[k] = v;
            }
        }
        return clean;
    }

    /**
     * Persists section content hashes for `(contentItemID, graphID)` into `MJ: Content Item Attributes`
     * so subsequent runs over unchanged content detect matching hashes and skip model calls.
     */
    public async SaveExtractionSectionHashes(
        contentItemID: string,
        graphID: string,
        hashes: Readonly<Record<string, string>>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!contentItemID || !graphID) {
            return;
        }
        const attrName = buildGraphHashAttributeName(graphID);
        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<MJContentItemAttributeEntity>(
            {
                EntityName: 'MJ: Content Item Attributes',
                ExtraFilter: WhereEqual({ ContentItemID: contentItemID, Name: attrName }),
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!existingRes.Success) {
            const message = `EntityGraphOverlayStore.SaveExtractionSectionHashes lookup failed for ContentItem '${contentItemID}': ${existingRes.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }

        let entity: MJContentItemAttributeEntity;
        if (Array.isArray(existingRes.Results) && existingRes.Results.length > 0) {
            entity = existingRes.Results[0];
        } else {
            entity = await provider.GetEntityObject<MJContentItemAttributeEntity>('MJ: Content Item Attributes', contextUser);
            entity.NewRecord();
            entity.ContentItemID = contentItemID;
            entity.Name = attrName;
        }
        entity.Value = JSON.stringify(hashes);
        const saved = await entity.Save();
        if (!saved) {
            const message = `EntityGraphOverlayStore.SaveExtractionSectionHashes failed for ContentItem '${contentItemID}': ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(message);
            throw new Error(message);
        }
    }

    private async ensureEdgeTypesLoaded(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!this.edgeTypesLoaded) {
            const rv = RunView.FromMetadataProvider(provider);
            const [types, endpoints] = await rv.RunViews(
                [
                    { EntityName: 'MJ: Graph Edge Types', Fields: ['ID', 'Name', 'GraphID', 'IsDirected', 'AllowStored'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Edge Type Endpoints', Fields: ['EdgeTypeID', 'Side', 'EntityID'], ResultType: 'simple' },
                ],
                contextUser,
            );
            if (!types?.Success) {
                const message = `EntityGraphOverlayStore.ensureEdgeTypesLoaded failed: ${types?.ErrorMessage || 'no result'}`;
                LogError(message);
                throw new Error(message);
            }
            if (!endpoints?.Success) {
                const message = `EntityGraphOverlayStore.ensureEdgeTypesLoaded could not read MJ: Graph Edge Type Endpoints: ${endpoints?.ErrorMessage || 'no result'}`;
                LogError(message);
                throw new Error(message);
            }
            this.allEdgeTypeRows = (types.Results ?? []) as Array<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'IsDirected' | 'AllowStored'>>;
            this.edgeTypeRowByID = IndexByUUID(this.allEdgeTypeRows, (r) => r.ID);
            this.edgeTypeEndpoints = (endpoints.Results ?? []) as GraphEdgeEndpointRule[];
            this.edgeTypesLoaded = true;
        }

        if (!this.edgeTypesByNameByGraphCache.Has(graphID)) {
            const byName = new Map<string, string>();
            for (const row of this.allEdgeTypeRows) {
                if (!row.GraphID || UUIDsEqual(row.GraphID, graphID)) {
                    byName.set(NormalizeGraphEdgeTypeName(row.Name), row.ID);
                }
            }
            this.edgeTypesByNameByGraphCache.Set(graphID, byName);
        }
    }

    private collectAllowedEndpointNames(
        edgeTypeID: string,
        side: 'Source' | 'Target',
        provider: IMetadataProvider,
    ): string[] {
        const entityByID = IndexByUUID(provider.Entities, (e) => e.ID);
        const names: string[] = [];
        const seen = new Set<string>();
        for (const ep of this.edgeTypeEndpoints) {
            if (!UUIDsEqual(ep.EdgeTypeID, edgeTypeID) || ep.Side !== side) {
                continue;
            }
            const entity = entityByID.Get(ep.EntityID);
            if (entity && !seen.has(entity.Name)) {
                seen.add(entity.Name);
                names.push(entity.Name);
            }
        }
        return names;
    }

    private resolveEdgeTypeID(graphID: string, edgeTypeName: string): string | null {
        return this.edgeTypesByNameByGraphCache.Get(graphID)?.get(NormalizeGraphEdgeTypeName(edgeTypeName)) ?? null;
    }

    /** Queries authoritative DB `Status = 'Rejected'` IDs for `conceptIDs` in `graphID` (D68, Findings 176 & 178). */
    public async LoadRejectedConceptIDs(
        graphID: string,
        conceptIDs: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<UUIDSet> {
        return LoadRejectedConceptIDs(graphID, conceptIDs, provider, contextUser);
    }

    private resolveEndpointRecordID(graphID: string, rawID: string): string | null {
        if (!rawID.startsWith('concept:')) {
            return rawID;
        }
        const conceptName = rawID.slice('concept:'.length).trim().toLowerCase();
        return this.currentRunState().ConceptIDByName.get(`${graphID.toLowerCase()}::${conceptName}`) ?? null;
    }
}

type EntityTransactionProvider = NonNullable<Parameters<typeof RunInEntityTransaction>[0]>;

function toTransactableProvider(provider: IMetadataProvider): EntityTransactionProvider | undefined {
    return 'SupportsEntityTransactions' in provider && 'BeginEntityTransaction' in provider
        ? (provider as IMetadataProvider & EntityTransactionProvider)
        : undefined;
}

interface InitialCitationTarget {
    readonly TargetEntityName: 'MJ: Content Item Chunks' | 'MJ: Content Items';
    readonly TargetRecordID: string;
    readonly Excerpt: string;
    /** Checked evidence for the citation; offsets point into a chunk, so it is kept only for chunk targets. */
    readonly Evidence: ExtractionEvidence | null;
}

function collectInitialCitationTargets(concept: SynthesizedGraphConcept): InitialCitationTarget[] {
    const targets: InitialCitationTarget[] = [];
    const seen = new Set<string>();
    for (const citation of concept.Citations ?? []) {
        const chunkID = citation.ChunkID?.trim();
        const itemID = citation.ContentItemID?.trim();
        if (chunkID) {
            const key = `chunk:${chunkID.toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                targets.push({
                    TargetEntityName: 'MJ: Content Item Chunks',
                    TargetRecordID: chunkID,
                    Excerpt: citation.Excerpt ?? '',
                    Evidence: citation.Evidence ?? null,
                });
            }
        } else if (itemID) {
            const key = `item:${itemID.toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                targets.push({ TargetEntityName: 'MJ: Content Items', TargetRecordID: itemID, Excerpt: citation.Excerpt ?? '', Evidence: null });
            }
        }
    }
    return targets;
}

function buildGraphHashAttributeName(graphID: string): string {
    return `GraphHash:${graphID.trim().toLowerCase()}`;
}
